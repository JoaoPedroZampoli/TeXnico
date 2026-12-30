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
const post = (path: string, body: unknown, ip = `10.0.0.${++visitor}`) =>
  handleAuth(
    new Request(`https://site.test/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://site.test", "X-Forwarded-For": ip },
      body: JSON.stringify(body),
    }),
  );
const link = (mail: { text: string }) => new URL(mail.text.match(/https:\/\/site\.test\S+/)![0]);
/** Makes everything that was counted so far older. */
const hoursLater = (n: number) => pg.query("update rate_limit set last_request = last_request - $1::bigint", [Math.round(n * 3_600_000)]);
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

test("todo link de redefinir a senha funciona, mesmo que o pedido venha de um estranho", async () => {
  for (const redirectTo of [undefined, "/projects"]) {
    inbox.length = 0;
    await hoursLater(1);
    await post("/request-password-reset", { email, redirectTo });
    const res = await handleAuth(new Request(link(inbox[0])));
    const to = new URL(res.headers.get("location")!);
    assert.equal(res.status, 302);
    assert.equal(to.origin + to.pathname, "https://site.test/reset-password");
    assert.equal(to.searchParams.get("token"), link(inbox[0]).pathname.split("/").pop());
  }
});

test("ninguém usa o site para encher a caixa de outra pessoa", async () => {
  const address = "alvo@x.test";
  const signUp = () => post("/sign-up/email", { name: "Alvo", email: address, password: "senha-do-alvo" });
  const signIn = () => post("/sign-in/email", { email: address, password: "senha-do-alvo" });
  const reset = () => post("/request-password-reset", { email: address, redirectTo: "/reset-password" });
  const sentBy = async (action: () => Promise<Response>, times: number) => {
    inbox.length = 0;
    const answers = [];
    for (let i = 0; i < times; i++) answers.push(await action());
    return { sent: inbox.length, last: answers.at(-1)! };
  };
  // Messages refused by the provider do not count.
  refusing = true;
  for (let i = 0; i < 4; i++) assert.equal((await signUp()).status, 503);
  refusing = false;

  // Whether the address has an account stays a secret, so the page answers the same.
  const again = await sentBy(signUp, 6);
  assert.deepEqual([again.sent, again.last.status], [3, 200]);
  const resets = await sentBy(reset, 6);
  assert.deepEqual([resets.sent, resets.last.status], [3, 200]);
  // Who knows the password is told that no other link was sent.
  const confirm = await sentBy(signIn, 6);
  assert.deepEqual([confirm.sent, confirm.last.status, (await confirm.last.json()).code], [3, 403, "EMAIL_LIMIT"]);
  // Several at the same time do not get around it either, and other people are not affected.
  inbox.length = 0;
  await Promise.all(Array.from({ length: 6 }, reset));
  assert.equal(inbox.length, 0);
  assert.equal((await sentBy(() => post("/sign-up/email", { name: "Bia", email: "bia@x.test", password: "senha-da-bia" }), 1)).sent, 1);

  // When the link expires, another one can be sent.
  await hoursLater(1);
  assert.equal((await sentBy(reset, 6)).sent, 3);
  assert.equal((await sentBy(signIn, 1)).sent, 0);
  await hoursLater(23);
  assert.equal((await sentBy(signIn, 1)).sent, 1);
});

test("um mesmo visitante não cria contas sem parar", async () => {
  const status = [];
  for (let i = 0; i < 31; i++) {
    status.push((await post("/sign-up/email", { name: "X", email: `muitos${i}@x.test`, password: "senha-qualquer" }, "10.9.9.9")).status);
  }
  assert.deepEqual([status.slice(0, 30).every((s) => s === 200), status[30]], [true, 429]);
});

test("tentativas de login são contadas no banco, por endereço", async () => {
  const guess = (ip: string) => post("/sign-in/email", { email, password: "senha-errada" }, ip);
  const status = [];
  for (let i = 0; i < 5; i++) status.push((await guess("203.0.113.7")).status);
  assert.deepEqual(status, [401, 401, 401, 429, 429]);
  assert.equal((await guess("203.0.113.8")).status, 401);
  await hoursLater(1);
  assert.equal((await guess("203.0.113.7")).status, 401);
});

test("uma rede com muita gente não fica bloqueada por pedidos espalhados ao longo do dia", async () => {
  for (let i = 0; i < 14; i++) {
    const res = await post("/request-password-reset", { email: "ninguem@x.test", redirectTo: "/reset-password" }, "203.0.113.9");
    assert.equal(res.status, 200, `pedido ${i + 1}`);
    await hoursLater(0.6);
  }
});

test("sem saber o endereço de cada um, uma pessoa não bloqueia o site por uma hora", async () => {
  const ask = () => post("/request-password-reset", { email: "ninguem@x.test" }, "203.0.113.1, 203.0.113.2");
  const status = [];
  for (let i = 0; i < 11; i++) status.push((await ask()).status);
  assert.deepEqual([status[9], status[10]], [200, 429]);
  await hoursLater(1 / 60);
  assert.equal((await ask()).status, 200);
});
