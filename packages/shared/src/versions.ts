import * as Y from "yjs";
import { reattachComments } from "./comments";
import { diffSequences } from "./diff";
import {
  COMPILERS,
  MAX_FILE_NAME,
  filePath,
  findChild,
  getContents,
  getFiles,
  getSettingsMap,
  parentOf,
  readSettings,
  type FileEntry,
  type ProjectSettings,
} from "./index";

/** The part of a project that the version history keeps: the file tree, text contents and settings. */
export interface VersionSnapshot {
  files: FileEntry[];
  /** Text content by file id (text files only). */
  contents: Record<string, string>;
  settings: ProjectSettings;
}

export function takeSnapshot(doc: Y.Doc): VersionSnapshot {
  const files: FileEntry[] = [];
  getFiles(doc).forEach((f) => files.push({ ...f }));
  files.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const contents: Record<string, string> = {};
  const texts = getContents(doc);
  for (const f of files) if (f.kind === "text") contents[f.id] = texts.get(f.id)?.toString() ?? "";
  return { files, contents, settings: readSettings(doc) };
}

/** Stable string used to detect whether anything changed between two snapshots. */
export const snapshotKey = (s: VersionSnapshot) => JSON.stringify([s.files, s.contents, s.settings]);

export function snapshotAssetIds(s: VersionSnapshot): string[] {
  return s.files.flatMap((f) => (f.kind === "binary" && f.assetId ? [f.assetId] : []));
}

/** Full path of a file inside a snapshot, or null for orphans. */
export function snapshotPath(s: VersionSnapshot, id: string): string | null {
  return filePath(new Map(s.files.map((f) => [f.id, f])), id);
}

const isHighSurrogate = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Replaces `cur` (at `pos` in `text`) by `next`, keeping their common prefix and suffix untouched. */
function replaceSpan(text: Y.Text, pos: number, cur: string, next: string) {
  let start = 0;
  const max = Math.min(cur.length, next.length);
  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endCur = cur.length;
  let endNext = next.length;
  while (endCur > start && endNext > start && cur.charCodeAt(endCur - 1) === next.charCodeAt(endNext - 1)) {
    endCur--;
    endNext--;
  }
  // Never cut a surrogate pair (emoji, 𝐀…) in half: Yjs would replace each half with U+FFFD.
  if (start > 0 && isHighSurrogate(cur.charCodeAt(start - 1))) start--;
  if (endCur < cur.length && isLowSurrogate(cur.charCodeAt(endCur))) {
    endCur++;
    endNext++;
  }
  if (endCur > start) text.delete(pos + start, endCur - start);
  if (endNext > start) text.insert(pos + start, next.slice(start, endNext));
}

/**
 * Replaces the content of a Y.Text with `next`, touching only what differs: unchanged lines are kept, and changed
 * lines are edited character by character. This preserves other people's cursors and comment anchors.
 */
export function setTextMinimal(text: Y.Text, next: string) {
  const cur = text.toString();
  if (cur === next) return;
  // Lines including their line break, so joining them gives back the exact text.
  const a = cur.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const b = next.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const ops = diffSequences(a, b);
  let pos = 0;
  for (let k = 0; k < ops.length; ) {
    const op = ops[k];
    if (op.type === "same") {
      pos += a[op.ai].length;
      k++;
      continue;
    }
    const dels: string[] = [];
    const adds: string[] = [];
    while (k < ops.length && ops[k].type !== "same") {
      const o = ops[k++];
      if (o.type === "del") dels.push(a[o.ai]);
      else if (o.type === "add") adds.push(b[o.bi]);
    }
    // Pair removed and added lines: edit each pair in place, then delete/insert the rest.
    const paired = Math.min(dels.length, adds.length);
    for (let i = 0; i < paired; i++) {
      replaceSpan(text, pos, dels[i], adds[i]);
      pos += adds[i].length;
    }
    const extraDel = dels.slice(paired).join("");
    if (extraDel) text.delete(pos, extraDel.length);
    const extraAdd = adds.slice(paired).join("");
    if (extraAdd) {
      text.insert(pos, extraAdd);
      pos += extraAdd.length;
    }
  }
}

const sameEntry = (a: FileEntry, b: FileEntry) =>
  a.name === b.name && a.parentId === b.parentId && a.kind === b.kind && a.assetId === b.assetId;

function putText(doc: Y.Doc, id: string, content: string) {
  const contents = getContents(doc);
  const existing = contents.get(id);
  if (existing) setTextMinimal(existing, content);
  else {
    const t = new Y.Text();
    t.insert(0, content);
    contents.set(id, t);
  }
  reattachComments(doc, id);
}

/** `name`, or if another entry of that folder uses it, "name (restaurado).ext", "name (restaurado 2).ext"… */
function freeName(doc: Y.Doc, parentId: string | null, id: string, name: string, isFolder: boolean): string {
  const taken = new Set<string>();
  const files = getFiles(doc);
  files.forEach((f, key) => {
    if (key !== id && parentOf(files, key) === parentId) taken.add(f.name.toLowerCase());
  });
  const dot = isFolder ? -1 : name.lastIndexOf(".");
  // A very long "extension" is just part of the name.
  const ext = dot > 0 && name.length - dot <= 20 ? name.slice(dot) : "";
  const base = name.slice(0, name.length - ext.length);
  let free = name;
  for (let n = 1; taken.has(free.toLowerCase()); n++) {
    const suffix = ` (restaurado${n > 1 ? ` ${n}` : ""})`;
    free = base.slice(0, MAX_FILE_NAME - suffix.length - ext.length).replace(/[\ud800-\udbff]$/, "") + suffix + ext;
  }
  return free;
}

/** Makes the whole project (files, contents, settings) match the snapshot. Chat and comments are kept. */
export function restoreProject(doc: Y.Doc, snap: VersionSnapshot) {
  doc.transact(() => {
    const files = getFiles(doc);
    const contents = getContents(doc);
    const wanted = new Map(snap.files.map((f) => [f.id, f]));
    for (const id of [...files.keys()]) {
      if (!wanted.has(id)) {
        files.delete(id);
        contents.delete(id);
      }
    }
    for (const f of snap.files) {
      const cur = files.get(f.id);
      if (!cur || !sameEntry(cur, f)) files.set(f.id, { ...f });
      if (f.kind === "text") putText(doc, f.id, snap.contents[f.id] ?? "");
      else contents.delete(f.id);
    }
    const settings = getSettingsMap(doc);
    if (snap.settings.mainFileId) settings.set("mainFileId", snap.settings.mainFileId);
    else settings.delete("mainFileId");
    if (COMPILERS.includes(snap.settings.compiler)) settings.set("compiler", snap.settings.compiler);
  });
}

/**
 * Restores one file from the snapshot, recreating missing parent folders. If another file now uses the same
 * name in that folder, the restored one gets a " (restaurado)" suffix. Returns false if the file isn't in the snapshot.
 */
export function restoreFile(doc: Y.Doc, snap: VersionSnapshot, fileId: string): boolean {
  const byId = new Map(snap.files.map((f) => [f.id, f]));
  const entry = byId.get(fileId);
  if (!entry || entry.kind === "folder") return false;
  doc.transact(() => {
    const files = getFiles(doc);
    // A folder can still exist but be inside one that was deleted: nobody sees it, nor what is in it.
    const visible = (id: string | null) => id === null || filePath(files, id) !== null;
    // Recreate ancestors that were deleted since.
    const chain: FileEntry[] = [];
    for (let p = entry.parentId; p !== null && !visible(p); ) {
      const folder = byId.get(p);
      if (!folder) break;
      const above = parentOf(byId, p);
      // Keeps the current name of a folder that still exists.
      chain.unshift({ ...(files.get(p) ?? folder), parentId: above });
      p = above;
    }
    let parentId: string | null = null;
    for (const folder of chain) {
      const fParent: string | null = visible(folder.parentId) ? folder.parentId : parentId;
      const clash = findChild(doc, fParent, folder.name);
      if (clash?.kind === "folder") parentId = clash.id;
      else {
        files.set(folder.id, { ...folder, parentId: fParent, name: freeName(doc, fParent, folder.id, folder.name, true) });
        parentId = folder.id;
      }
    }
    const finalParent = visible(entry.parentId) ? entry.parentId : parentId;
    const cur = files.get(fileId);
    const next: FileEntry = { ...entry, parentId: finalParent, name: freeName(doc, finalParent, fileId, entry.name, false) };
    if (!cur || !sameEntry(cur, next)) files.set(fileId, next);
    if (entry.kind === "text") putText(doc, fileId, snap.contents[fileId] ?? "");
  });
  return true;
}
