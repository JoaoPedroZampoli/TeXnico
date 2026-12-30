import { createHash, randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type * as Y from "yjs";
import {
  getContents,
  getFiles,
  getSettingsMap,
  snapshotAssetIds,
  snapshotKey,
  takeSnapshot,
  type VersionSnapshot,
} from "@texcollab/shared";
import { and, desc, eq, getDb, inArray, isNull, lte, projectVersion, sql, user, type VersionKind } from "./db";
import { env } from "./env";
import { vault } from "./vault";

interface Tracker {
  /** When the last version was saved (ms). */
  lastAt: number;
  lastHash: string | null;
  /** Contents whose latest version was deleted by the owner: they must not come back by themselves. */
  dismissed: Set<string>;
  /** Users who changed the project since the last version. */
  authors: Set<string>;
}

const trackers = new Map<string, Promise<Tracker>>();

function tracker(projectId: string): Promise<Tracker> {
  let t = trackers.get(projectId);
  if (!t) {
    t = getDb()
      .select({ createdAt: projectVersion.createdAt, hash: projectVersion.contentHash })
      .from(projectVersion)
      .where(eq(projectVersion.projectId, projectId))
      .orderBy(desc(projectVersion.createdAt))
      .limit(1)
      .then((rows) => ({ lastAt: rows[0]?.createdAt.getTime() ?? 0, lastHash: rows[0]?.hash ?? null, dismissed: new Set<string>(), authors: new Set<string>() }));
    t.catch(() => trackers.delete(projectId));
    trackers.set(projectId, t);
  }
  return t;
}

function noteAuthor(projectId: string, userId: string | undefined) {
  if (!userId) return;
  tracker(projectId)
    .then((t) => t.authors.add(userId))
    .catch(() => {});
}

/**
 * Credits whoever changes files, text or settings (not chat or comments) in the next version.
 * Hocuspocus marks transactions with { source: "connection", connection } or { source: "local", context }.
 */
export function trackAuthors(projectId: string, doc: Y.Doc) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tracked = new Set<Y.AbstractType<any>>([getFiles(doc), getContents(doc), getSettingsMap(doc)]);
  doc.on("afterTransaction", (tr: Y.Transaction) => {
    const origin = tr.origin as { connection?: { context?: { userId?: string } }; context?: { userId?: string } } | null;
    const userId = origin?.connection?.context?.userId ?? origin?.context?.userId;
    if (!userId || !tr.changed.size) return;
    for (const type of tr.changed.keys()) {
      let root = type;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      while (root._item && root._item.parent) root = root._item.parent as Y.AbstractType<any>;
      if (tracked.has(root)) return noteAuthor(projectId, userId);
    }
  });
}

const locks = new Map<string, Promise<unknown>>();
/** Runs one task at a time per project. */
export function serialized<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const next = (locks.get(projectId) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(projectId, next);
  next.finally(() => locks.get(projectId) === next && locks.delete(projectId)).catch(() => {});
  return next;
}

/**
 * Saves a version of the project.
 *  - auto: only if `env.versionIntervalMs` passed since the last one (or `final`, when everyone left), and something changed.
 *  - manual/backup: always, unless nothing changed since the last version and no label is given.
 * Returns the id of the new version, or of the last one when nothing changed.
 */
export function saveVersion(projectId: string, doc: Y.Doc, opts: SaveOptions): Promise<string | null> {
  return serialized(projectId, () => saveNow(projectId, doc, opts));
}

interface SaveOptions {
  kind: VersionKind;
  label?: string | null;
  final?: boolean;
  authorId?: string;
}

/** saveVersion() for who already holds the project's lock. */
async function saveNow(projectId: string, doc: Y.Doc, opts: SaveOptions): Promise<string | null> {
  const t = await tracker(projectId);
  const now = Date.now();
  if (opts.kind === "auto" && !opts.final && now - t.lastAt < env.versionIntervalMs) return null;

  const snap = takeSnapshot(doc);
  const key = snapshotKey(snap);
  const hash = vault.contentHash(createHash("sha1").update(key).digest("hex"));
  if (opts.kind === "auto" && t.dismissed.has(hash)) return null;
  // Nothing changed: reuse the last version, unless someone is explicitly naming this point in time.
  if (hash === t.lastHash && (opts.kind !== "manual" || !opts.label)) {
    if (opts.kind !== "auto") {
      const [last] = await getDb()
        .select({ id: projectVersion.id })
        .from(projectVersion)
        .where(eq(projectVersion.projectId, projectId))
        .orderBy(desc(projectVersion.createdAt))
        .limit(1);
      return last?.id ?? null;
    }
    return null;
  }

  if (opts.authorId) t.authors.add(opts.authorId);
  const data = gzipSync(Buffer.from(JSON.stringify(snap)));
  const id = randomUUID().replace(/-/g, "");
  await getDb().insert(projectVersion).values({
    id,
    projectId,
    kind: opts.kind,
    label: opts.label?.trim().slice(0, 120) || null,
    authorIds: [...t.authors],
    assetIds: snapshotAssetIds(snap),
    contentHash: hash,
    data: vault.seal("version", id, data),
    size: data.length,
  });
  t.lastAt = now;
  t.lastHash = hash;
  t.dismissed.clear();
  t.authors.clear();
  await prune(projectId);
  return id;
}

/**
 * Saves the current state and then calls `apply` with the chosen version. All in one go: if the version were deleted
 * halfway, so would the files that only it was keeping. Returns false if the version does not exist.
 */
export function restoreVersion(
  projectId: string,
  versionId: string,
  doc: Y.Doc,
  authorId: string,
  apply: (snap: VersionSnapshot) => Promise<void>,
): Promise<boolean> {
  return serialized(projectId, async () => {
    const snap = await loadVersion(projectId, versionId);
    if (!snap) return false;
    await saveNow(projectId, doc, { kind: "backup", label: "Antes de restaurar", authorId });
    await apply(snap);
    return true;
  });
}

/** Logs a failed version save, except when the project was deleted meanwhile (foreign key violation). */
export function reportVersionError(e: unknown) {
  const err = e as { cause?: { code?: string; message?: string }; code?: string; message?: string };
  if (err?.cause?.code === "23503" || err?.code === "23503") return;
  console.error("[versions]", err?.cause?.message ?? err?.message ?? e);
}

/** Keeps at most env.maxAutoVersions unnamed automatic versions per project. */
async function prune(projectId: string) {
  const old = await getDb()
    .select({ id: projectVersion.id })
    .from(projectVersion)
    .where(and(eq(projectVersion.projectId, projectId), eq(projectVersion.kind, "auto"), isNull(projectVersion.label)))
    .orderBy(desc(projectVersion.createdAt))
    .offset(env.maxAutoVersions);
  if (old.length) await getDb().delete(projectVersion).where(inArray(projectVersion.id, old.map((r) => r.id)));
}

export async function listVersions(projectId: string) {
  const rows = await getDb()
    .select({
      id: projectVersion.id,
      kind: projectVersion.kind,
      label: projectVersion.label,
      authorIds: projectVersion.authorIds,
      size: projectVersion.size,
      createdAt: projectVersion.createdAt,
    })
    .from(projectVersion)
    .where(eq(projectVersion.projectId, projectId))
    .orderBy(desc(projectVersion.createdAt))
    .limit(500);
  const ids = [...new Set(rows.flatMap((r) => r.authorIds))];
  const users = ids.length ? await getDb().select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids)) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    size: r.size,
    createdAt: r.createdAt.getTime(),
    authors: r.authorIds.map((id) => ({ id, name: names.get(id) ?? "Alguém que saiu do projeto" })),
  }));
}

export async function loadVersion(projectId: string, versionId: string): Promise<VersionSnapshot | null> {
  const [row] = await getDb()
    .select({ data: projectVersion.data })
    .from(projectVersion)
    .where(and(eq(projectVersion.projectId, projectId), eq(projectVersion.id, versionId)))
    .limit(1);
  return row ? (JSON.parse(gunzipSync(vault.open("version", versionId, row.data)).toString("utf8")) as VersionSnapshot) : null;
}

export async function setVersionLabel(projectId: string, versionId: string, label: string | null) {
  const res = await getDb()
    .update(projectVersion)
    .set({ label: label?.trim().slice(0, 120) || null })
    .where(and(eq(projectVersion.projectId, projectId), eq(projectVersion.id, versionId)))
    .returning({ id: projectVersion.id });
  return res.length > 0;
}

/** Deletes a version, and with `older` also every version before it. Returns how many were deleted. */
export function deleteVersions(projectId: string, versionId: string, older: boolean): Promise<number> {
  return serialized(projectId, async () => {
    const inProject = eq(projectVersion.projectId, projectId);
    const t = await tracker(projectId);
    // Compared inside the database, which stores microseconds; a JavaScript date would be earlier than the version itself.
    const target = getDb().select({ at: projectVersion.createdAt }).from(projectVersion).where(and(inProject, eq(projectVersion.id, versionId)));
    const which = older ? lte(projectVersion.createdAt, sql`(${target})`) : eq(projectVersion.id, versionId);
    const gone = await getDb().delete(projectVersion).where(and(inProject, which)).returning({ id: projectVersion.id });
    // "Nothing changed since the last version" must now refer to the last one that still exists.
    const [last] = await getDb()
      .select({ hash: projectVersion.contentHash })
      .from(projectVersion)
      .where(inProject)
      .orderBy(desc(projectVersion.createdAt))
      .limit(1);
    if (last?.hash !== t.lastHash) {
      if (t.lastHash) t.dismissed.add(t.lastHash);
      t.lastHash = last?.hash ?? null;
    }
    return gone.length;
  });
}

/** Asset ids still referenced by some version of the project (kept by garbage collection). */
export async function versionAssetIds(projectId: string): Promise<string[]> {
  const rows = await getDb()
    .selectDistinct({ id: sql<string>`unnest(${projectVersion.assetIds})` })
    .from(projectVersion)
    .where(eq(projectVersion.projectId, projectId));
  return rows.map((r) => r.id);
}
