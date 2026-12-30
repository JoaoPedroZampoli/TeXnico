import assert from "node:assert/strict";
import { before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { account, inviteLink, project, projectMember, rateLimit, schema, session, user, verification, type DB } from "@texcollab/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { activeInviteLinks, addInviteLink, addMemberByEmail, changeMemberRole, changeOwner, deleteInviteLink, deleteMember, joinByInvite, roleOf } from "./members";

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const role = (id: string) => roleOf(db, "p", id);
const link = (r: string, by = "dono") => addInviteLink(db, by, "p", r, { id: `l-${r}`, token: `t-${r}` });

before(() => migrate(drizzle(pg), { migrationsFolder: fileURLToPath(new URL("../../../../packages/db/migrations", import.meta.url)) }));
beforeEach(async () => {
  await db.delete(user);
  for (const id of ["dono", "editora", "leitor", "fora"]) await db.insert(user).values({ id, name: id, email: `${id}@x.test` });
  await db.insert(project).values({ id: "p", name: "p", ownerId: "dono" });
  await db.insert(projectMember).values([
    { projectId: "p", userId: "dono", role: "owner" },
    { projectId: "p", userId: "editora", role: "editor" },
    { projectId: "p", userId: "leitor", role: "viewer" },
  ]);
});

test("convidar não muda o papel de quem já participa, nem cria um dono", async () => {
  assert.equal((await addMemberByEmail(db, "editora", "p", "editora@x.test", "owner")).ok, false);
  assert.equal((await addMemberByEmail(db, "editora", "p", "dono@x.test", "viewer")).ok, false);
  assert.equal((await addMemberByEmail(db, "dono", "p", "leitor@x.test", "owner")).ok, false);
  assert.deepEqual([await role("editora"), await role("dono"), await role("leitor")], ["editor", "owner", "viewer"]);
  assert.equal((await addMemberByEmail(db, "editora", "p", " Fora@X.test ", "owner")).ok, true);
  assert.equal(await role("fora"), "viewer");
});

test("um link nunca dá posse, e leitores e estranhos não convidam", async () => {
  await link("owner", "editora");
  await joinByInvite(db, "fora", "t-owner");
  assert.equal(await role("fora"), "viewer");
  for (const who of ["leitor", "ninguem"]) {
    assert.equal((await link("editor", who)).ok, false);
    assert.equal((await addMemberByEmail(db, who, "p", "fora@x.test", "editor")).ok, false);
  }
});

test("quem foi removido ou rebaixado não volta com um link antigo", async () => {
  await link("editor");
  await link("viewer");
  await changeMemberRole(db, "dono", "p", "editora", "viewer");
  assert.equal((await joinByInvite(db, "editora", "t-editor")).ok, false);
  assert.equal(await role("editora"), "viewer");
  assert.equal((await activeInviteLinks(db, "p")).length, 1);
  await deleteMember(db, "dono", "p", "editora");
  assert.equal((await joinByInvite(db, "editora", "t-viewer")).ok, false);
  assert.equal(await role("editora"), null);
});

test("links não expiram, e só o dono os revoga", async () => {
  await link("editor", "editora");
  await db.update(inviteLink).set({ createdAt: new Date("2020-01-01") });
  assert.equal((await joinByInvite(db, "fora", "t-editor")).ok, true);
  for (const who of ["editora", "leitor", "ninguem"]) assert.equal((await deleteInviteLink(db, who, "p", "l-editor")).ok, false);
  assert.equal((await activeInviteLinks(db, "p")).length, 1);
  assert.equal((await deleteInviteLink(db, "dono", "p", "l-editor")).ok, true);
  assert.equal((await joinByInvite(db, "leitor", "t-editor")).ok, false);
  assert.equal(await role("fora"), "editor", "quem já entrou continua no projeto");
});

test("só o dono muda papéis, remove e transfere, e o projeto nunca fica sem dono", async () => {
  for (const who of ["editora", "leitor", "fora"]) {
    assert.equal((await changeMemberRole(db, who, "p", "leitor", "editor")).ok, false);
    assert.equal((await deleteMember(db, who, "p", "dono")).ok, false);
    assert.equal((await changeOwner(db, who, "p", who)).ok, false);
  }
  assert.equal((await changeOwner(db, "dono", "p", "dono")).ok, false);
  assert.equal((await changeOwner(db, "dono", "p", "fora")).ok, false);
  await changeMemberRole(db, "dono", "p", "leitor", "owner");
  assert.deepEqual([await role("dono"), await role("leitor")], ["owner", "viewer"]);
  assert.equal((await changeOwner(db, "dono", "p", "editora")).ok, true);
  assert.deepEqual([await role("dono"), await role("editora")], ["editor", "owner"]);
});

test("tentativas de login são contadas no banco", async () => {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "segredo-apenas-para-este-teste-0123456789",
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification, rateLimit } }),
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: true, storage: "database" },
  });
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++) {
    const res = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://localhost:3000", "X-Forwarded-For": "203.0.113.7" },
        body: JSON.stringify({ email: "dono@x.test", password: "senha-errada" }),
      }),
    );
    statuses.push(res.status);
  }
  assert.equal(statuses[0], 401);
  assert.equal(statuses.at(-1), 429);
  assert.equal((await db.select().from(rateLimit)).length, 1);
});
