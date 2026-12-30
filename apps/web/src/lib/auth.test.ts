import assert from "node:assert/strict";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { schema, type DB } from "@texcollab/db";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

// A public site that can send e-mail to anyone. The messages stay here.
Object.assign(process.env, {
  NODE_ENV: "production", BETTER_AUTH_URL: "https://site.test", BETTER_AUTH_SECRET: "segredo-de-teste-0123456789-abcdefgh", TRUSTED_ORIGINS: "",
  RESEND_API_KEY: "chave-falsa", EMAIL_FROM: "TeXnico <a@site.test>", GITHUB_CLIENT_ID: "", GOOGLE_CLIENT_ID: "",
});
/** The e-mail provider refuses everything. */
let refusing = false;
const inbox: { subject: string; text: string }[] = [];
globalThis.fetch = (async (url: string, init: RequestInit) => {
  assert.equal(url, "https://api.resend.com/emails");
  if (refusing) return new Response("quota", { status: 429 });
  inbox.push(JSON.parse(String(init.body)));
  return Response.json({ id: "1" });
}) as typeof fetch;
const pg = new PGlite();
(globalThis as { __texcollabDb?: DB }).__texcollabDb = drizzle(pg, { schema }) as unknown as DB;
const { handleAuth } = await import("./auth");

let visitor = 0;
/** Each request comes from another address, so the rate limit stays out of the way. */
const post = (path: string, body: unknown) =>
  handleAuth(
    new Request(`https://site.test/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://site.test", "X-Forwarded-For": `10.0.0.${++visitor}` },
      body: JSON.stringify(body),
    }),
  );
const link = (mail: { text: string }) => new URL(mail.text.match(/https:\/\/site\.test\S+/)![0]);
const email = "ana@x.test";

const NAME = "conta bloqueada, veja https://golpe.example";

before(() => migrate(drizzle(pg), { migrationsFolder: fileURLToPath(new URL("../../../../packages/db/migrations", import.meta.url)) }));

test("cadastro com confirmação: todo “enviamos um link” tem um e-mail, e o convite não se perde", async () => {
  const signUp = (password: string) => post("/sign-up/email", { name: "Ana", email, password, callbackURL: "/invite/abc" });
  const signIn = (password: string) => post("/sign-in/email", { email, password, callbackURL: "/invite/abc" });

  assert.equal((await signUp("primeira-senha")).status, 200);
  assert.equal(link(inbox[0]).searchParams.get("callbackURL"), "/invite/abc");

  // Not confirmed yet: signing in sends another link, to the same place.
  assert.equal((await signIn("primeira-senha")).status, 403);
  assert.equal(inbox.length, 2);
  assert.equal(link(inbox[1]).searchParams.get("callbackURL"), "/invite/abc");

  // Signing up again looks the same on the page, and the e-mail explains.
  assert.equal((await signUp("segunda-senha")).status, 200);
  assert.equal(inbox.length, 3);
  assert.match(inbox[2].subject, /já tem uma conta/);
  assert.equal(link(inbox[2]).pathname + link(inbox[2]).search, "/login?next=%2Finvite%2Fabc");
  assert.equal((await signIn("segunda-senha")).status, 401);
});

test("escolher a senha pelo link do e-mail também confirma o endereço", async () => {
  inbox.length = 0;
  assert.equal((await post("/request-password-reset", { email, redirectTo: "/reset-password" })).status, 200);
  const token = link(inbox[0]).pathname.split("/").pop();
  assert.equal((await post("/reset-password", { newPassword: "terceira-senha", token })).status, 200);
  assert.equal((await post("/sign-in/email", { email, password: "terceira-senha" })).status, 200);
  assert.equal(inbox.length, 1);
});

test("o nome de quem não confirmou o endereço não vai nos e-mails", async () => {
  inbox.length = 0;
  const signUp = () => post("/sign-up/email", { name: NAME, email: "vitima@x.test", password: "senha-qualquer" });
  await signUp();
  await signUp();
  await post("/request-password-reset", { email: "vitima@x.test", redirectTo: "/reset-password" });
  assert.equal(inbox.length, 3);
  assert.ok(!JSON.stringify(inbox).includes("golpe"));
  // The person who confirmed is still greeted by name.
  await post("/request-password-reset", { email, redirectTo: "/reset-password" });
  assert.match(inbox[3].text, /Olá, Ana!/);
});

test("quando o e-mail não sai, a página não diz que saiu", async () => {
  refusing = true;
  const signUp = (address: string) => post("/sign-up/email", { name: "Caio", email: address, password: "senha-do-caio" });
  for (const address of ["caio@x.test", email]) {
    const res = await signUp(address);
    assert.deepEqual([res.status, (await res.json()).code], [503, "EMAIL_NOT_SENT"], address);
  }
  assert.equal((await post("/sign-in/email", { email: "caio@x.test", password: "senha-do-caio" })).status, 503);
  assert.equal((await post("/sign-in/email", { email: "caio@x.test", password: "senha-errada" })).status, 401);
  // Whether the address has an account stays a secret.
  for (const path of ["/request-password-reset", "/send-verification-email"]) {
    const answers = await Promise.all(["caio@x.test", "ninguem@x.test"].map(async (e) => {
      const res = await post(path, { email: e });
      return [res.status, await res.text()];
    }));
    assert.deepEqual(answers[0], answers[1], path);
  }
  refusing = false;
  inbox.length = 0;
  assert.equal((await post("/sign-in/email", { email: "caio@x.test", password: "senha-do-caio" })).status, 403);
  assert.equal(inbox.length, 1);
});
