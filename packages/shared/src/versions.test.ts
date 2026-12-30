import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import {
  applyCommentOp, createAnchor, createFolder, createTextFile, deleteEntry, getContents, getFiles, listFiles, readThreads, resolveAnchor, restoreFile,
  restoreProject, updateEntry, validateFileName, type VersionSnapshot,
} from "./index";

const snapshot = (doc: Y.Doc): VersionSnapshot => ({
  files: [...getFiles(doc).values()],
  contents: Object.fromEntries([...getContents(doc)].map(([id, t]) => [id, t.toString()])),
  settings: { mainFileId: null, compiler: "pdflatex" },
});
const comment = (doc: Y.Doc, fileId: string, threadId: string, passage: string, from = getContents(doc).get(fileId)!.toString().indexOf(passage)) => {
  const quote = passage.replace(/\s+/g, " ").trim();
  const op = { type: "create" as const, threadId, fileId, ...createAnchor(getContents(doc).get(fileId)!, from, from + passage.length), quote, text: "?" };
  assert.equal(applyCommentOp(doc, op, { id: "ana", name: "Ana", canModerate: true }), null);
};
/** The text each comment points to now, or null when it has no place. */
const places = (doc: Y.Doc) =>
  Object.fromEntries(readThreads(doc).map((t) => {
    const at = resolveAnchor(doc, t);
    return [t.id, at && at.to > at.from ? getContents(doc).get(t.fileId)!.toString().slice(at.from, at.to) : null];
  }));

test("restaurar arquivos de mesmo nome nunca deixa dois com o mesmo caminho", () => {
  const doc = new Y.Doc();
  const long = "x".repeat(116) + ".tex";
  const old = ["intro.tex", "intro.tex", "intro.tex", "LEIA", "LEIA", long, long].map((name) => {
    const { id } = createTextFile(doc, null, name, name);
    const snap = snapshot(doc);
    deleteEntry(doc, id);
    return { id, snap };
  });
  for (const name of ["intro.tex", "LEIA", long]) createTextFile(doc, null, name, "novo");
  for (const { id, snap } of old) assert.ok(restoreFile(doc, snap, id));
  // Again: a file that is already there keeps its name.
  for (const { id, snap } of old) assert.ok(restoreFile(doc, snap, id));
  const names = listFiles(doc).map((f) => f.path);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 10, names.join());
  for (const n of ["intro (restaurado).tex", "intro (restaurado 2).tex", "intro (restaurado 3).tex", "LEIA (restaurado 2)"]) assert.ok(names.includes(n), n);
  for (const n of names) assert.equal(validateFileName(n), null, n);
});

test("o arquivo restaurado sempre aparece, mesmo se a pasta dele ficou dentro de uma que foi excluída", () => {
  const doc = new Y.Doc();
  const outer = createFolder(doc, null, "partes");
  const inner = createFolder(doc, outer.id, "caps");
  const { id } = createTextFile(doc, inner.id, "um.tex", "texto");
  const snap = snapshot(doc);
  // One person deletes the outer folder while another renames the inner one, which survives.
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  deleteEntry(doc, outer.id);
  updateEntry(other, inner.id, { name: "capítulos" });
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
  // Yjs decides which of the two wins; make sure that the test has the case it is about.
  if (!getFiles(doc).has(inner.id)) getFiles(doc).set(inner.id, { ...inner, name: "capítulos" });
  assert.deepEqual(listFiles(doc), []);

  assert.ok(restoreFile(doc, snap, id));
  assert.deepEqual(listFiles(doc).map((f) => f.path), ["partes", "partes/capítulos", "partes/capítulos/um.tex"]);
  assert.equal(getContents(doc).get(id)!.toString(), "texto");
});

test("restaurar um arquivo devolve os comentários ao trecho deles", () => {
  const doc = new Y.Doc();
  const text = "Um $x^2$ (a+b).\n  Duas\n  linhas.\nigual\nigual\n";
  const { id } = createTextFile(doc, null, "cap.tex", text);
  comment(doc, id, "formula-1", "$x^2$ (a+b).");
  comment(doc, id, "linhas-01", "Duas\n  linhas");
  comment(doc, id, "repetido1", "igual");
  const all = { "formula-1": "$x^2$ (a+b).", "linhas-01": "Duas\n  linhas", repetido1: "igual" };
  assert.deepEqual(places(doc), all);
  const snap = snapshot(doc);

  // Only the passage was deleted.
  getContents(doc).get(id)!.delete(0, 16);
  assert.equal(places(doc)["formula-1"], null);
  restoreFile(doc, snap, id);
  assert.deepEqual(places(doc), all);

  // The whole file was deleted. "igual" appears twice: better without a place than in the wrong one.
  for (const restore of [() => restoreFile(doc, snap, id), () => restoreProject(doc, snap)]) {
    deleteEntry(doc, id);
    restore();
    assert.equal(getContents(doc).get(id)!.toString(), text);
    assert.deepEqual(places(doc), { ...all, repetido1: null });
  }
});
