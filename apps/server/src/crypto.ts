import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encryption at rest for what people write and upload: the database only ever sees ciphertext, and only this server
 * has the key (the website does not need it). AES-256-GCM, one random nonce per write.
 *
 * Layout: magic (8) | key id (4) | nonce (12) | tag (16) | ciphertext
 */

/** The leading zero byte keeps this from matching any Yjs document, gzip data or ordinary uploaded file. */
export const MAGIC = Buffer.from("\0TXNENC1", "latin1");
export const KEY_ID_BYTES = 4;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + KEY_ID_BYTES + NONCE_BYTES + TAG_BYTES;

export type SealedKind = "project" | "asset" | "version";

interface Key {
  id: Buffer;
  encryption: Buffer;
  hashing: Buffer;
}

export class UnknownKeyError extends Error {}

function deriveKey(secret: Buffer): Key {
  const derive = (info: string) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), info, 32));
  const id = createHash("sha256").update(derive("texnico key id")).digest().subarray(0, KEY_ID_BYTES);
  return { id, encryption: derive("texnico data"), hashing: derive("texnico content hash") };
}

/** Parses a key generated with `openssl rand -base64 32`; null when it is anything else. */
export function parseKey(value: string): Buffer | null {
  const text = value.trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) return null;
  return Buffer.from(text, "base64");
}

export type Vault = ReturnType<typeof createVault>;

/** `previous` keys only decrypt; everything new is written with `current`. */
export function createVault(current: Buffer, previous: Buffer[] = []) {
  const active = deriveKey(current);
  const keys = [active, ...previous.map(deriveKey)];
  // Ties the ciphertext to its row, so it cannot be moved to another project inside the database.
  const context = (kind: SealedKind, id: string) => Buffer.from(`${kind}:${id}`);

  return {
    /** What data written with the current key starts with. */
    currentPrefix: Buffer.concat([MAGIC, active.id]),
    keyIds: keys.map((k) => k.id),

    seal(kind: SealedKind, id: string, plain: Uint8Array): Buffer {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv("aes-256-gcm", active.encryption, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(context(kind, id));
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([MAGIC, active.id, nonce, cipher.getAuthTag(), body]);
    },

    /** Returns data without the header as is: it was stored before encryption existed, or is a new project's template. */
    open(kind: SealedKind, id: string, stored: Uint8Array): Uint8Array {
      const data = Buffer.from(stored.buffer, stored.byteOffset, stored.byteLength);
      if (!isSealed(data)) return stored;
      if (data.length < HEADER_BYTES) throw new Error(`Dados cifrados incompletos (${kind} ${id})`);
      let at = MAGIC.length;
      const take = (n: number) => data.subarray(at, (at += n));
      const keyId = take(KEY_ID_BYTES);
      const nonce = take(NONCE_BYTES);
      const tag = take(TAG_BYTES);
      const key = keys.find((k) => k.id.equals(keyId));
      if (!key) throw new UnknownKeyError(`Sem a chave que cifrou estes dados (${kind} ${id})`);
      const decipher = createDecipheriv("aes-256-gcm", key.encryption, nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(context(kind, id));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data.subarray(at)), decipher.final()]);
    },

    /** Keyed, so the stored hash cannot be used to check guesses about the content. */
    contentHash: (sha1: string) => createHmac("sha256", active.hashing).update(sha1).digest("hex"),
  };
}

export const isSealed = (data: Uint8Array) => data.length >= MAGIC.length && MAGIC.equals(data.subarray(0, MAGIC.length));
