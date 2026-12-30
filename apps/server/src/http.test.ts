import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus } from "@hocuspocus/server";
import { asset, eq, project, projectMember, schema, user, type DB } from "@texcollab/db";
import { createAnchor, createProjectDoc, findChild, getContents, getFiles, resolveAnchor } from "@texcollab/shared";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SignJWT } from "jose";
import JSZip from "jszip";

const compileDir = await fs.mkdtemp(path.join(os.tmpdir(), "texnico-http-test-"));
const secret = randomBytes(32).toString("base64");
Object.assign(process.env, {
  DATABASE_URL: "postgres://unused@127.0.0.1:1/unused", REALTIME_SECRET: secret, COMPILE_DIR: compileDir,
  DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"), DATA_ENCRYPTION_KEY_PREVIOUS: "", MAX_STORAGE_MB: "1",
});
const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
(globalThis as { __texcollabDb?: DB }).__texcollabDb = db;
const { createApp } = await import("./http");
const { loadProjectState, storeProjectState } = await import("./vault");
const { sweepWorkspaces } = await import("./compile");
const { unloadHooks } = await import("./unload");

const hocuspocus = new Hocuspocus({
  quiet: true,
  ...unloadHooks,
  extensions: [
    new Database({
      fetch: async ({ documentName }) => (await loadProjectState(documentName)).state,
      store: ({ documentName, state }) => storeProjectState(documentName, state),
    }),
  ],
});
const server = createApp(hocuspocus).listen(0);
const sign = (audience: string, claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setAudience(audience).setExpirationTime("5m").sign(new TextEncoder().encode(secret));

async function call(userId: string, url: string, init: RequestInit = {}) {
  const token = await sign("texcollab-realtime", { sub: userId, name: userId });
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url}`, { ...init, headers: { Authorization: `Bearer ${token}` } });
}
const upload = (userId: string, projectId: string, name: string, body: Buffer) =>
  call(userId, `/projects/${projectId}/upload?name=${encodeURIComponent(name)}`, { method: "POST", body: new Uint8Array(body) });
const zipOf = async (projectId: string) => JSZip.loadAsync(await (await call("ana", `/projects/${projectId}/download.zip`)).arrayBuffer());

before(async () => {
  await migrate(drizzle(pg), { migrationsFolder: fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url)) });
  for (const id of ["ana", "bia", "caio"]) await db.insert(user).values({ id, name: id, email: `${id}@x.test` });
  for (const [id, ownerId] of [["p1", "ana"], ["p2", "bia"], ["p3", "ana"]]) {
    await db.insert(project).values({ id, name: id, ownerId, ydoc: createProjectDoc("blank", id) });
    await db.insert(projectMember).values({ projectId: id, userId: ownerId, role: "owner" });
  }
  await db.insert(projectMember).values({ projectId: "p1", userId: "caio", role: "viewer" });
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await pg.close();
  await fs.rm(compileDir, { recursive: true, force: true });
});

test("só participantes entram, leitores não enviam arquivos, e o token não vale na URL", async () => {
  assert.equal((await call("bia", "/projects/p1/versions")).status, 403);
  assert.equal((await call("caio", "/projects/p1/versions")).status, 200);
  assert.equal((await upload("caio", "p1", "a.png", Buffer.from([0]))).status, 403);
  const token = await sign("texcollab-realtime", { sub: "ana", name: "ana" });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/projects/p1/versions?token=${token}`);
  assert.equal(res.status, 401);
});

test("restaurar uma versão traz de volta a imagem que foi substituída", async () => {
  const [v1, v2] = [Buffer.from([0, 1, 1]), Buffer.from([0, 2, 2])];
  assert.equal((await upload("ana", "p1", "fig.png", v1)).status, 200);
  const { id } = await (await call("ana", "/projects/p1/versions", { method: "POST" })).json();
  assert.equal((await upload("ana", "p1", "fig.png", v2)).status, 200);
  assert.deepEqual(await (await zipOf("p1")).file("fig.png")!.async("nodebuffer"), v2);
  assert.equal((await call("ana", `/projects/p1/versions/${id}/restore`, { method: "POST" })).status, 200);
  assert.deepEqual(await (await zipOf("p1")).file("fig.png")!.async("nodebuffer"), v1);
});

test("um projeto não alcança arquivos de outro, nem pelo .zip nem pela compilação", async () => {
  assert.equal((await upload("bia", "p2", "segredo.png", Buffer.from([0, 9]))).status, 200);
  const [{ id: assetId }] = await db.select({ id: asset.id }).from(asset).where(eq(asset.projectId, "p2"));
  const conn = await hocuspocus.openDirectConnection("p1", {});
  await conn.transact((doc) => {
    getFiles(doc).set("x", { id: "x", name: "roubado.png", parentId: null, kind: "binary", assetId, createdAt: 0 });
    getFiles(doc).set("y", { id: "y", name: "`id`.tex", parentId: null, kind: "text", createdAt: 0 });
  });
  await conn.disconnect();
  assert.equal((await zipOf("p1")).file("roubado.png"), null);

  const res = await (await call("ana", "/projects/p1/compile", { method: "POST" })).json();
  assert.ok(res.diagnostics.some((d: { file: string }) => d.file === "`id`.tex"), "avisa sobre o nome recusado");
  const files = await fs.readdir(path.join(compileDir, "projects", "p1"));
  assert.ok(files.includes("fig.png") && !files.includes("roubado.png") && !files.includes("`id`.tex"), files.join());
});

test("limite de espaço por dono, somando todos os projetos dele", async () => {
  const big = Buffer.alloc(700_000);
  assert.equal((await upload("ana", "p1", "g1.png", big)).status, 200);
  assert.equal((await upload("ana", "p3", "g2.png", big)).status, 413);
  assert.equal((await upload("bia", "p2", "g3.png", big)).status, 200);
});

test("vários envios ao mesmo tempo não passam do limite de espaço", async () => {
  // Bia has used about 700 kB of 1 MB, so 3 more files of 100 kB fit.
  // Slow writes, as in a real database: without a lock, every upload would read the total before any is stored.
  const query = pg.query;
  pg.query = async function (this: PGlite, ...args: Parameters<typeof query>) {
    if (args[0].startsWith('insert into "asset"')) await new Promise((r) => setTimeout(r, 100));
    return query.apply(this, args);
  } as typeof query;
  const all = await Promise.all(Array.from({ length: 8 }, (_, i) => upload("bia", "p2", `junto${i}.png`, Buffer.alloc(100_000))));
  pg.query = query;
  assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 200, 413, 413, 413, 413, 413]);
});

test("reenviar um .tex mantém os comentários presos ao trecho", async () => {
  const send = (text: string) => upload("bia", "p2", "texto.tex", Buffer.from(text));
  assert.equal((await send("um\ndois\ntrês\n")).status, 200);
  const conn = await hocuspocus.openDirectConnection("p2", {});
  try {
    const doc = conn.document!;
    const fileId = findChild(doc, null, "texto.tex")!.id;
    const text = getContents(doc).get(fileId)!;
    const anchor = { fileId, ...createAnchor(text, 3, 7) };
    // The same file saved on Windows, with a new first line and another line changed.
    assert.equal((await send("zero\r\num\r\ndois\r\ntrês!\r\n")).status, 200);
    assert.equal(text.toString(), "zero\num\ndois\ntrês!\n");
    const at = resolveAnchor(doc, anchor)!;
    assert.equal(text.toString().slice(at.from, at.to), "dois");
  } finally {
    await conn.disconnect();
  }
});

test("reabrir um projeto logo depois de fechar não cria duas cópias dele na memória", async () => {
  for (let i = 0; i < 30; i++) {
    await (await hocuspocus.openDirectConnection("p2", {})).disconnect();
    const conn = await hocuspocus.openDirectConnection("p2", {});
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(hocuspocus.documents.get("p2"), conn.document, `tentativa ${i}`);
    await conn.disconnect();
  }
});

test("a cópia em disco some quando o projeto é excluído", async () => {
  const exists = (id: string) => fs.stat(path.join(compileDir, "projects", id)).then(() => true, () => false);
  await call("ana", "/projects/p3/compile", { method: "POST" });
  assert.ok((await exists("p1")) && (await exists("p3")));
  await db.delete(project).where(eq(project.id, "p3"));
  const token = await sign("texcollab-internal", { project: "p3" });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/projects/p3/access-changed`;
  assert.equal((await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status, 200);
  assert.ok((await exists("p1")) && !(await exists("p3")));
  // A copy without a manifest (the first compilation failed halfway) also expires.
  const half = path.join(compileDir, "projects", "p2");
  await fs.mkdir(half, { recursive: true });
  await sweepWorkspaces();
  assert.ok(await exists("p2"));
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  await fs.utimes(half, old, old);
  await sweepWorkspaces();
  assert.ok(!(await exists("p2")));
  // Deleting an account deletes its projects without a notification; the periodic sweep handles those.
  await db.delete(user).where(eq(user.id, "ana"));
  await sweepWorkspaces();
  assert.ok(!(await exists("p1")));
});

test("compilações demais em um minuto são recusadas", async () => {
  const all = await Promise.all(Array.from({ length: 31 }, () => call("caio", "/projects/nenhum/compile", { method: "POST" })));
  assert.equal(all.filter((r) => r.status === 429).length, 1);
});
