import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { forgetRealtimeToken, getRealtimeToken, setTokenOwner } from "../components/editor/realtime";
import { safeNext } from "./safe-next";

/** Requests waiting for an answer, as if the site were slow. */
let pending: ((name: string) => void)[] = [];
let count = 0;
globalThis.fetch = (() => {
  count++;
  return new Promise((resolve) => pending.push((name) => resolve(Response.json({ token: name, expiresAt: Date.now() + 3600_000 }))));
}) as typeof fetch;
const ask = (answer: string) => {
  const token = getRealtimeToken();
  pending.shift()?.(answer);
  return token;
};
beforeEach(() => {
  pending = [];
  count = 0;
});

test("o token do editor é da pessoa que está conectada agora", async () => {
  setTokenOwner({ id: "ana", name: "Ana" });
  assert.equal(await ask("ana"), "ana");
  setTokenOwner({ id: "ana", name: "Ana" });
  assert.equal(await ask("outro"), "ana");
  assert.equal(count, 1, "reaproveita o token da mesma pessoa");

  setTokenOwner({ id: "ana", name: "Ana Lima" });
  assert.equal(await ask("ana lima"), "ana lima");
  setTokenOwner({ id: "bia", name: "Bia" });
  assert.equal(await ask("bia"), "bia");
});

test("um pedido feito antes de trocar de conta não vale para a conta nova", async () => {
  setTokenOwner({ id: "ana", name: "Ana" });
  forgetRealtimeToken();
  const old = getRealtimeToken();
  setTokenOwner({ id: "bia", name: "Bia" });
  const mine = getRealtimeToken();
  pending[0]("ana");
  await old;
  const same = getRealtimeToken();
  pending[1]("bia");
  assert.deepEqual([await mine, await same, await getRealtimeToken()], ["bia", "bia", "bia"]);
  assert.equal(count, 2);
});

test("depois de entrar, só volta para páginas do próprio site", () => {
  for (const ok of ["/projects", "/project/aB_3-x", "/invite/a-b_c", "/account", "/"]) assert.equal(safeNext(ok), ok);
  for (const bad of ["//evil.com", "/\\evil.com", "/\t/evil.com", "https://evil.com", "/a//evil.com", "javascript:x", "", null, ["/a"]]) assert.equal(safeNext(bad), "/projects");
});
