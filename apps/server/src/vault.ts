import { and, asc, asset, eq, getDb, gt, project, projectVersion, sql } from "./db";
import { createVault, KEY_ID_BYTES, MAGIC } from "./crypto";
import { env } from "./env";

export const vault = createVault(env.dataKey, env.previousDataKeys);

const hex = (b: Buffer) => sql`decode(${b.toString("hex")}, 'hex')`;

const TABLES = [
  { kind: "project", table: project, column: project.ydoc, name: "projetos" },
  { kind: "version", table: projectVersion, column: projectVersion.data, name: "versões" },
  { kind: "asset", table: asset, column: asset.data, name: "arquivos" },
] as const;

/** Refuses to run with the wrong key: new data would be written with a key that cannot open the existing data. */
async function checkKeys() {
  const known = vault.keyIds.map((id) => id.toString("hex"));
  for (const { table, column, name } of TABLES) {
    const rows = await getDb()
      .selectDistinct({ keyId: sql<string>`encode(substring(${column} from ${sql.raw(`${MAGIC.length + 1} for ${KEY_ID_BYTES}`)}), 'hex')` })
      .from(table)
      .where(sql`substring(${column} from 1 for ${sql.raw(String(MAGIC.length))}) = ${hex(MAGIC)}`);
    if (rows.some((r) => !known.includes(r.keyId))) {
      throw new Error(
        `DATA_ENCRYPTION_KEY não é a chave que cifrou os ${name} deste banco. Use a chave original ou, se estiver trocando ` +
          "de chave, coloque a antiga em DATA_ENCRYPTION_KEY_PREVIOUS.",
      );
    }
  }
}

/**
 * Encrypts whatever is not yet encrypted with the current key: data from before encryption existed, templates of new
 * projects, and everything written with a previous key. One row at a time, and only if it did not change meanwhile.
 */
async function sealPending() {
  const db = getDb();
  const prefix = vault.currentPrefix;
  for (const { kind, table, column, name } of TABLES) {
    let done = 0;
    for (let last = ""; ; ) {
      const [row] = await db
        .select({ id: table.id, data: column })
        .from(table)
        .where(and(gt(table.id, last), sql`substring(${column} from 1 for ${sql.raw(String(prefix.length))}) <> ${hex(prefix)}`))
        .orderBy(asc(table.id))
        .limit(1);
      if (!row) break;
      last = row.id;
      if (!row.data) continue;
      const sealed = vault.seal(kind, row.id, vault.open(kind, row.id, row.data));
      if (kind === "project") await db.update(project).set({ ydoc: sealed }).where(and(eq(project.id, row.id), eq(project.ydoc, row.data)));
      else if (kind === "asset") await db.update(asset).set({ data: sealed }).where(eq(asset.id, row.id));
      else {
        const [{ hash }] = await db.select({ hash: projectVersion.contentHash }).from(projectVersion).where(eq(projectVersion.id, row.id));
        // Hashes from before encryption are plain SHA-1 (40 characters).
        await db
          .update(projectVersion)
          .set({ data: sealed, ...(hash.length === 40 && { contentHash: vault.contentHash(hash) }) })
          .where(eq(projectVersion.id, row.id));
      }
      done++;
    }
    if (done) console.log(`[cripto] dados cifrados: ${done} ${name}`);
  }
}

export async function prepareVault() {
  await checkKeys();
  await sealPending();
}

/** Current state of a project (Yjs update), or null when the project does not exist or is empty. */
export async function loadProjectState(projectId: string): Promise<{ exists: boolean; state: Uint8Array | null }> {
  const [row] = await getDb().select({ ydoc: project.ydoc }).from(project).where(eq(project.id, projectId)).limit(1);
  return { exists: !!row, state: row?.ydoc ? vault.open("project", projectId, row.ydoc) : null };
}

export async function storeProjectState(projectId: string, state: Uint8Array) {
  await getDb()
    .update(project)
    .set({ ydoc: vault.seal("project", projectId, state), updatedAt: new Date() })
    .where(eq(project.id, projectId));
}
