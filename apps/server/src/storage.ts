import { getFiles } from "@texcollab/shared";
import type * as Y from "yjs";
import { HttpError } from "./auth";
import { and, asset, eq, getDb, lt, newAssetId, notInArray, project, sql } from "./db";
import { env } from "./env";
import { createKeyedLock } from "./limits";
import { vault } from "./vault";
import { serialized, versionAssetIds } from "./versions";

/** Bytes uploaded to all projects of this person, including files kept only by old versions. */
async function storageUsed(ownerId: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: sql<string>`coalesce(sum(${asset.size}), 0)` })
    .from(asset)
    .innerJoin(project, eq(project.id, asset.projectId))
    .where(eq(project.ownerId, ownerId));
  return Number(row.total);
}

/** Uploads to projects of the same owner are measured and stored one at a time, so together they cannot pass the limit. */
const withOwnerLock = createKeyedLock();

/** Stores an uploaded file, encrypted, if it fits in the owner's limit. Returns its id. */
export async function storeAsset(projectId: string, mime: string, body: Buffer): Promise<string> {
  const [row] = await getDb().select({ ownerId: project.ownerId }).from(project).where(eq(project.id, projectId));
  if (!row) throw new HttpError(404, "Projeto não encontrado");
  return withOwnerLock(row.ownerId, async () => {
    if ((await storageUsed(row.ownerId)) + body.length > env.maxStorageBytes) {
      const limit = env.maxStorageBytes / 1024 / 1024;
      throw new HttpError(
        413,
        `O dono do projeto atingiu o limite de ${limit} MB em arquivos enviados. Para liberar espaço, ele pode excluir arquivos e, no histórico, as versões antigas que ainda os guardam.`,
      );
    }
    const id = newAssetId();
    await getDb().insert(asset).values({ id, projectId, data: vault.seal("asset", id, body), mime, size: body.length });
    return id;
  });
}

const lastGc = new Map<string, number>();

/**
 * Deletes uploaded files that are no longer referenced by the project tree nor by any saved version. Files from the
 * last hour stay, because they may still be on their way to the tree. Returns the bytes freed.
 */
export async function collectGarbage(projectId: string, doc: Y.Doc, { force = false } = {}): Promise<number> {
  const now = Date.now();
  if (!force && now - (lastGc.get(projectId) ?? 0) < 10 * 60_000) return 0;
  lastGc.set(projectId, now);
  // Not while a version is being saved: the files it references are only known once it is stored.
  return serialized(projectId, async () => {
    const referenced = await versionAssetIds(projectId);
    getFiles(doc).forEach((f) => f.assetId && referenced.push(f.assetId));
    const conds = [eq(asset.projectId, projectId), lt(asset.createdAt, new Date(now - 60 * 60_000))];
    if (referenced.length) conds.push(notInArray(asset.id, referenced));
    const gone = await getDb().delete(asset).where(and(...conds)).returning({ size: asset.size });
    return gone.reduce((sum, a) => sum + a.size, 0);
  });
}
