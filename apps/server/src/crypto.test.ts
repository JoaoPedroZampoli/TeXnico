import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { createVault, isSealed, parseKey, UnknownKeyError } from "./crypto";

const key = randomBytes(32);
const vault = createVault(key);
const text = Buffer.from("\\section{Segredo} ação");

test("volta ao original, inclusive vazio e grande", () => {
  for (const plain of [text, Buffer.alloc(0), randomBytes(3_000_000)]) {
    const sealed = vault.seal("project", "p1", plain);
    assert.ok(isSealed(sealed) && sealed.subarray(0, 12).equals(vault.currentPrefix));
    assert.ok(Buffer.from(vault.open("project", "p1", sealed)).equals(plain));
  }
});

test("o texto não aparece no resultado, e cada gravação é diferente", () => {
  const a = vault.seal("project", "p1", text);
  assert.ok(!a.includes("Segredo"));
  assert.ok(!a.equals(vault.seal("project", "p1", text)));
});

test("recusa dados alterados, cortados ou de outra linha", () => {
  const sealed = vault.seal("project", "p1", text);
  for (const i of [12, 24, 40, sealed.length - 1]) {
    const bad = Buffer.from(sealed);
    bad[i] ^= 1;
    assert.throws(() => vault.open("project", "p1", bad));
  }
  assert.throws(() => vault.open("project", "p1", sealed.subarray(0, 30)));
  assert.throws(() => vault.open("project", "p2", sealed));
  assert.throws(() => vault.open("asset", "p1", sealed));
});

test("dados antigos, sem criptografia, continuam legíveis", () => {
  assert.equal(vault.open("project", "p1", text), text);
});

test("troca de chave: a anterior ainda abre, e a errada não", () => {
  const sealed = vault.seal("version", "v1", text);
  const rotated = createVault(randomBytes(32), [key]);
  assert.ok(Buffer.from(rotated.open("version", "v1", sealed)).equals(text));
  assert.throws(() => createVault(randomBytes(32)).open("version", "v1", sealed), UnknownKeyError);
});

test("só aceita chaves de 32 bytes em base64", () => {
  assert.ok(parseKey(` ${key.toString("base64")}\r`)?.equals(key));
  for (const bad of ["", "senha", randomBytes(16).toString("base64"), key.toString("hex")]) assert.equal(parseKey(bad), null);
});
