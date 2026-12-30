import type { Hocuspocus } from "@hocuspocus/server";
import { getFiles } from "@texcollab/shared";
import * as Y from "yjs";
import { HttpError } from "./auth";
import { and, asset, eq, getDb, inArray, lt, newAssetId, project, sql } from "./db";
import { env } from "./env";
import { createKeyedLock } from "./limits";
import { loadProjectState, vault } from "./vault";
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

/** Stored files that are not in the project tree yet: nothing refers to them, but they are not garbage. */
const arriving = new Set<string>();

/**
 * Stores an uploaded file, encrypted, if it fits in the owner's limit, and calls `place` to put it in the project tree.
 * If that fails, the file is deleted again. The project must stay open in `hocuspocus` meanwhile (see currentTree()).
 */
export async function storeAsset(
  hocuspocus: Hocuspocus,
  projectId: string,
  mime: string,
  body: Buffer,
  place: (assetId: string) => Promise<void>,
): Promise<void> {
  const [row] = await getDb().select({ ownerId: project.ownerId }).from(project).where(eq(project.id, projectId));
  if (!row) throw new HttpError(404, "Projeto não encontrado");
  const id = newAssetId();
  arriving.add(id);
  try {
    await withOwnerLock(row.ownerId, async () => {
      if (!(await makeRoom(hocuspocus, row.ownerId, projectId, body.length))) {
        const limit = env.maxStorageBytes / 1024 / 1024;
        throw new HttpError(
          413,
          `O dono do projeto atingiu o limite de ${limit} MB em arquivos enviados. Para liberar espaço, ele pode excluir arquivos e, no histórico, as versões antigas que ainda os guardam.`,
        );
      }
      await getDb().insert(asset).values({ id, projectId, data: vault.seal("asset", id, body), mime, size: body.length });
    });
    try {
      await place(id);
    } catch (e) {
      await getDb().delete(asset).where(eq(asset.id, id));
      throw e;
    }
  } finally {
    arriving.delete(id);
  }
}

/** When cleaning up was last not enough for each owner, so that sending many files does not repeat it for each one. */
const lastFull = new Map<string, number>();

/** Whether `size` more bytes fit in the owner's limit, deleting what their projects no longer use if necessary. */
async function makeRoom(hocuspocus: Hocuspocus, ownerId: string, projectId: string, size: number): Promise<boolean> {
  const fits = async () => (await storageUsed(ownerId)) + size <= env.maxStorageBytes;
  if (await fits()) return true;
  if (size > env.maxStorageBytes || Date.now() - (lastFull.get(ownerId) ?? 0) < 3000) return false;
  const rows = await getDb()
    .selectDistinct({ id: asset.projectId })
    .from(asset)
    .innerJoin(project, eq(project.id, asset.projectId))
    .where(eq(project.ownerId, ownerId));
  // This project first: it is the most likely one to have just been cleaned up.
  for (const id of [projectId, ...rows.map((r) => r.id).filter((id) => id !== projectId)]) {
    const freed = await collectGarbage(id, () => currentTree(hocuspocus, id), { force: true }).catch((e) => {
      console.error("[gc]", e);
      return 0;
    });
    if (freed && (await fits())) return true;
  }
  lastFull.set(ownerId, Date.now());
  return false;
}

/**
 * The project as it is now, without opening it (which would count as an edit). A project that is not open has
 * everything in the database, because it is only closed after being stored.
 */
export async function currentTree(hocuspocus: Hocuspocus, projectId: string): Promise<Y.Doc | null> {
  const open = hocuspocus.documents.get(projectId);
  if (open) return open;
  const { state } = await loadProjectState(projectId);
  if (!state) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

const lastGc = new Map<string, number>();

/**
 * Deletes uploaded files that are no longer referenced by the project tree nor by any saved version. Returns the bytes
 * freed. By itself it runs every 10 minutes at most and leaves the files of the last hour; `force` does it right away.
 */
export async function collectGarbage(
  projectId: string,
  tree: () => Y.Doc | null | Promise<Y.Doc | null>,
  { force = false } = {},
): Promise<number> {
  const now = Date.now();
  if (!force && now - (lastGc.get(projectId) ?? 0) < 10 * 60_000) return 0;
  lastGc.set(projectId, now);
  // Not while a version is being saved: the files it references are only known once it is stored.
  return serialized(projectId, async () => {
    // Listed before looking at the tree: whatever is stored from here on is not a candidate.
    const stored = await getDb()
      .select({ id: asset.id })
      .from(asset)
      .where(and(eq(asset.projectId, projectId), force ? undefined : lt(asset.createdAt, new Date(now - 60 * 60_000))));
    if (!stored.length) return 0;
    const used = new Set(await versionAssetIds(projectId));
    const doc = await tree();
    if (!doc) return 0;
    getFiles(doc).forEach((f) => f.assetId && used.add(f.assetId));
    const unused = stored.map((a) => a.id).filter((id) => !used.has(id) && !arriving.has(id));
    if (!unused.length) return 0;
    const gone = await getDb().delete(asset).where(inArray(asset.id, unused)).returning({ size: asset.size });
    return gone.reduce((sum, a) => sum + a.size, 0);
  });
}
