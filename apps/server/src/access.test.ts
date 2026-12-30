import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { Server } from "@hocuspocus/server";
import { and, eq, project, projectMember, schema, session, user, type DB, type Role } from "@texcollab/db";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SignJWT } from "jose";
import * as Y from "yjs";
// The browser side of the same protocol.
import { connectProject, SignedOutError, waitUntilReceived } from "../../web/src/components/editor/connection";

const secret = randomBytes(32).toString("base64");
Object.assign(process.env, { DATABASE_URL: "postgres://unused@127.0.0.1:1/unused", REALTIME_SECRET: secret, DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
(globalThis as { __texcollabDb?: DB }).__texcollabDb = db;
const { accessHooks, refreshAccess } = await import("./access");

let failing = false;
const server = new Server({
  port: 0,
  quiet: true,
  stopOnSignals: false,
  ...accessHooks,
  onAuthenticate: (data) => {
    if (failing) throw { reason: undefined }; // e.g. the database is down
    return accessHooks.onAuthenticate(data);
  },
});
const token = (sid = "s-ana") =>
  new SignJWT({ name: "Ana", sid }).setProtectedHeader({ alg: "HS256" }).setSubject("ana").setAudience("texcollab-realtime").setExpirationTime("5m").sign(new TextEncoder().encode(secret));
const setRole = (role: Role) => db.update(projectMember).set({ role }).where(and(eq(projectMember.projectId, "p"), eq(projectMember.userId, "ana")));

const open: HocuspocusProvider[] = [];
const login = (id: string) => db.insert(session).values({ id, token: id, userId: "ana", expiresAt: new Date(Date.now() + 3600_000) }).onConflictDoNothing();
function connect(getToken: () => Promise<string> = () => token()) {
  const seen = { status: "", synced: false, roles: [] as string[], forgotten: 0 };
  const doc = new Y.Doc();
  const connection = connectProject({
    url: server.webSocketURL, projectId: "p", doc, getToken, retryMs: 20,
    forgetToken: () => void seen.forgotten++,
    onStatus: (s) => void (seen.status = s),
    onSynced: () => void (seen.synced = true),
    onRole: (r) => void seen.roles.push(r),
  });
  open.push(connection.provider);
  return { seen, doc, ...connection };
}
async function until(what: string, ok: () => boolean) {
  for (const end = Date.now() + 5000; !ok(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) assert.fail(`não aconteceu: ${what}`);
}

before(async () => {
  await migrate(drizzle(pg), { migrationsFolder: fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url)) });
  for (const id of ["ana", "bia"]) await db.insert(user).values({ id, name: id, email: `${id}@x.test` });
  await db.insert(project).values({ id: "p", name: "p", ownerId: "bia", ydoc: Buffer.alloc(0) });
  await server.listen();
});
beforeEach(async () => {
  failing = false;
  for (const p of open.splice(0)) p.destroy();
  await db.insert(projectMember).values({ projectId: "p", userId: "ana", role: "editor" }).onConflictDoNothing();
  await setRole("editor");
  await login("s-ana");
});
after(async () => {
  for (const p of open) p.destroy();
  await server.destroy();
  await pg.close();
});

test("quem muda de permissão enquanto está offline fica sabendo ao voltar", async () => {
  const { seen, provider } = connect();
  await until("conectar", () => seen.status === "connected" && seen.roles.length === 1);
  provider.configuration.websocketProvider.disconnect();
  await until("desconectar", () => seen.status === "disconnected");
  await setRole("viewer");
  await provider.configuration.websocketProvider.connect();
  await until("receber a nova permissão", () => seen.roles.length === 2);
  assert.deepEqual(seen.roles, ["editor", "viewer"]);
});

test("falha passageira ao autenticar: tenta de novo e envia o que foi escrito nesse meio-tempo", async () => {
  let calls = 0;
  failing = true;
  // The first token request fails (no network yet), and then the server fails too.
  const { seen, doc } = connect(async () => (++calls === 1 ? Promise.reject(new Error("sem rede")) : token()));
  doc.getText("t").insert(0, "offline");
  await until("falhar algumas vezes", () => seen.forgotten >= 3);
  assert.equal(seen.status, "connecting");
  assert.equal(seen.synced, false);
  failing = false;
  await until("sincronizar", () => seen.status === "connected" && seen.synced);
  await until("salvar o texto", () => server.hocuspocus.documents.get("p")?.getText("t").toString() === "offline");
});

test("sem acesso de verdade: avisa e não insiste", async () => {
  const a = connect();
  await until("conectar", () => a.seen.status === "connected");
  await db.delete(projectMember).where(eq(projectMember.userId, "ana"));
  await refreshAccess(server.hocuspocus, "p");
  await until("perder o acesso com o projeto aberto", () => a.seen.status === "denied");

  let calls = 0;
  const b = connect(() => (calls++, token()));
  await until("ser recusado ao entrar", () => b.seen.status === "denied");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 1);
  assert.deepEqual([a.seen.status, b.seen.status, b.seen.forgotten], ["denied", "denied", 0]);
});

test("quando a sessão termina, o editor aberto é desconectado, e um token antigo não entra", async () => {
  const { seen, doc } = connect();
  await until("conectar", () => seen.status === "connected" && seen.synced);
  await refreshAccess(server.hocuspocus, "p");
  assert.equal(seen.status, "connected");
  await db.delete(session).where(eq(session.id, "s-ana"));
  await refreshAccess(server.hocuspocus, "p");
  doc.getText("t").insert(0, "depois de sair");
  await until("avisar que a sessão terminou", () => seen.status === "signed-out");
  assert.ok(!server.hocuspocus.documents.get("p")?.getText("t").toString().includes("depois de sair"));
});

test("o texto escrito offline é enviado quando a pessoa entra de novo", async () => {
  let sid: string | null = "s-ana";
  const { seen, doc, provider, hasUnsent, reconnect } = connect(() => (sid ? token(sid) : Promise.reject(new SignedOutError())));
  await until("conectar", () => seen.status === "connected" && seen.synced);
  doc.getText("t").insert(0, "antes ");
  await until("enviar", () => !hasUnsent());

  provider.configuration.websocketProvider.disconnect();
  await until("desconectar", () => seen.status === "disconnected");
  doc.getText("t").insert(0, "offline-2 ");
  await db.delete(session).where(eq(session.id, "s-ana"));
  sid = null;
  await provider.configuration.websocketProvider.connect();
  await until("avisar que a sessão terminou", () => seen.status === "signed-out");
  assert.ok(hasUnsent());

  // Back to the tab without having signed in: nothing changes on the screen.
  assert.equal(await reconnect(), false);
  assert.equal(seen.status, "signed-out");

  await login("s-nova-2");
  sid = "s-nova-2";
  // Coming back fires more than one event; both get the answer.
  assert.deepEqual(await Promise.all([reconnect(), reconnect()]), [true, true]);
  await until("enviar o texto", () => seen.status === "connected" && !hasUnsent() && !!server.hocuspocus.documents.get("p")?.getText("t").toString().includes("offline-2 "));
});

test("quem trocou a própria senha em outra aba continua no editor, com a sessão nova", async () => {
  // As in the browser: the token is reused until it is refused.
  const { seen, doc } = connect(() => token(seenForgotten() ? "s-nova" : "s-ana"));
  function seenForgotten() {
    return seen.forgotten > 0;
  }
  await until("conectar", () => seen.status === "connected" && seen.synced);
  await login("s-nova");
  await db.delete(session).where(eq(session.id, "s-ana"));
  await refreshAccess(server.hocuspocus, "p");
  await until("esquecer o token antigo", () => seen.forgotten === 1);
  doc.getText("t").insert(0, "nova ");
  await until("salvar com a sessão nova", () => seen.status === "connected" && !!server.hocuspocus.documents.get("p")?.getText("t").toString().includes("nova "));
});

test("salvar uma versão espera o servidor receber o texto, e avisa se não der", async () => {
  const { seen, doc, provider } = connect();
  await until("conectar", () => seen.status === "connected" && seen.synced);
  doc.getText("t").insert(0, "agora ");
  assert.equal(await waitUntilReceived(provider), true);
  assert.ok(server.hocuspocus.documents.get("p")!.getText("t").toString().includes("agora "));
  provider.configuration.websocketProvider.disconnect();
  await until("desconectar", () => seen.status === "disconnected");
  doc.getText("t").insert(0, "offline ");
  assert.equal(await waitUntilReceived(provider, 200), false);
});
