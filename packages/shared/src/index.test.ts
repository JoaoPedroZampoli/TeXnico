import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { createFolder, deleteEntry, descendantIds, findChild, getFiles, listFiles, setTextMinimal, updateEntry, validateFileName, type FileEntry } from "./index";

test("recusa nomes que virariam comandos ou opções na compilação", () => {
  for (const name of ["`id`.tex", "$(id).tex", "$HOME.tex", "-shell-escape.tex", " -x.tex", "../a.tex", "..", "latexmkrc", 'a"b.tex']) {
    assert.ok(validateFileName(name), name);
  }
  for (const name of ["main.tex", "Capítulo 1 (final).tex", "R&D 100%.png", "d'água.tex", "a-b_c.bib"]) assert.equal(validateFileName(name), null, name);
});

const folder = (id: string, parentId: string | null): FileEntry => ({ id, name: id, parentId, kind: "folder", createdAt: 0 });
const paths = (doc: Y.Doc) => listFiles(doc).map((f) => f.path);

test("duas pessoas movendo uma pasta para dentro da outra: nada some nem trava", () => {
  const a = new Y.Doc();
  const b = new Y.Doc();
  getFiles(a).set("A", folder("A", null));
  getFiles(a).set("B", folder("B", null));
  getFiles(a).set("C", folder("C", "B"));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  getFiles(a).set("A", folder("A", "B"));
  getFiles(b).set("B", folder("B", "A"));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

  assert.deepEqual(paths(a), ["A", "A/B", "A/B/C"]);
  assert.deepEqual(paths(b), paths(a));
  assert.equal(listFiles(a).find((f) => f.id === "A")!.parentId, null);
  assert.deepEqual(descendantIds(a, "A"), ["A", "B", "C"]);
  assert.deepEqual(descendantIds(a, "B"), ["B", "C"]);

  // The folder shown at the root is found there, so nobody creates another with the same name.
  assert.equal(findChild(a, null, "a")?.id, "A");
  assert.equal(findChild(a, "B", "A"), undefined);

  // Moving or deleting the inner one does not take the outer one along.
  updateEntry(b, "B", { parentId: null });
  assert.deepEqual(paths(b), ["A", "B", "B/C"]);
  createFolder(a, "A", "D");
  deleteEntry(a, "B");
  assert.deepEqual(paths(a), ["A", "A/D"]);
});

test("três pastas uma dentro da outra: mover uma não arrasta a que aparece na raiz", () => {
  const doc = new Y.Doc();
  for (const [id, parent] of [["A", "B"], ["B", "C"], ["C", "A"]]) getFiles(doc).set(id, folder(id, parent));
  assert.deepEqual(paths(doc), ["A", "A/C", "A/C/B"]);
  updateEntry(doc, "C", { parentId: null });
  assert.deepEqual(paths(doc), ["A", "C", "C/B"]);
});

test("trocar só o que mudou nunca parte um emoji ao meio", () => {
  const swap = (from: string, to: string) => {
    const text = new Y.Doc().getText();
    text.insert(0, from);
    setTextMinimal(text, to);
    assert.equal(text.toString(), to, `${from} → ${to}`);
  };
  // Same first half (😀/😁, 𝐀/𝐁) and same second half (😀/🈀).
  for (const [a, b] of [["oi 😁 fim", "oi 😀 fim"], ["$𝐀$", "$𝐁$"], ["x😀y", "x🈀y"], ["😀", "😀😀"], ["😀😁", "😁"], ["😁\n😀", "😀\n😁\n"]]) {
    swap(a, b);
    swap(b, a);
  }
  // Every pair of short texts made of characters that share halves.
  const chars = ["a", "\n", "😀", "😁", "🈀"];
  const texts = [""];
  for (let i = 0; texts[i].length < 5 && texts.length < 156; i++) for (const c of chars) texts.push(texts[i] + c);
  for (const a of texts) for (const b of texts) swap(a, b);
});
