import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { deleteEntry, descendantIds, getFiles, listFiles, validateFileName, type FileEntry } from "./index";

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
  deleteEntry(a, "B");
  assert.ok(!getFiles(a).has("C") && getFiles(a).has("A"));
});
