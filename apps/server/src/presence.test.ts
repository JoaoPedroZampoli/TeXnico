import assert from "node:assert/strict";
import { test } from "node:test";
import { avatarUrl } from "@texcollab/shared";
import { authenticatePresence } from "./presence";

test("a presença usa a identidade de quem está conectado, não a que o navegador diz", () => {
  const states = new Map<number, Record<string, unknown>>([
    [1, { fileId: "f", cursor: { a: 1 }, user: { id: "dono", name: "Dono", color: "red;position:fixed;inset:0", colorLight: "url(//x.test)" } }],
    [2, {}],
  ]);
  authenticatePresence(states, { userId: "bia", name: "Bia" });
  for (const state of states.values()) {
    const u = state.user as Record<string, string>;
    assert.deepEqual([u.id, u.name], ["bia", "Bia"]);
    assert.match(u.color + u.colorLight, /^(hsl\([\d% ./]+\)){2}$/);
  }
  assert.equal(states.get(1)!.fileId, "f");
  assert.deepEqual(states.get(1)!.cursor, { a: 1 });
});

test("fotos só vêm do Google e do GitHub", () => {
  assert.ok(avatarUrl("https://lh3.googleusercontent.com/a/x") && avatarUrl("https://avatars.githubusercontent.com/u/1?v=4"));
  for (const bad of ["https://espiao.test/x.png", "http://lh3.googleusercontent.com/a", "https://lh3.googleusercontent.com.x.test/a", "javascript:1", "", null]) {
    assert.equal(avatarUrl(bad), null);
  }
});
