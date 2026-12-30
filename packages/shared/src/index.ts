import * as Y from "yjs";

export * from "./templates";
export * from "./versions";
export * from "./diff";
export * from "./comments";

/**
 * A project is a single Y.Doc with four top-level shared types:
 *  - files:    Y.Map<FileEntry>  — the file tree (folders, text files, binary assets)
 *  - contents: Y.Map<Y.Text>     — the text content of every text file, keyed by file id
 *  - settings: Y.Map<unknown>    — project settings (main file, compiler)
 *  - chat:     Y.Array<ChatMessage>
 *  - comments: Y.Map<Y.Map>          — comment threads anchored to text (see comments.ts)
 *
 * Binary files (images, PDFs…) live in the database; the tree only references them by assetId.
 */

/** Reason the realtime server gives when it refuses or closes a connection because the person has no access. */
export const ACCESS_REVOKED = "access-revoked";
/** Same, when the login behind the connection ended: signed out, password changed or expired. */
export const SESSION_ENDED = "session-ended";

export type FileKind = "folder" | "text" | "binary";

export interface FileEntry {
  id: string;
  name: string;
  parentId: string | null;
  kind: FileKind;
  assetId?: string;
  size?: number;
  mime?: string;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  userId: string;
  name: string;
  color: string;
  text: string;
  at: number;
}

export type Compiler = "pdflatex" | "xelatex" | "lualatex";
export const COMPILERS: Compiler[] = ["pdflatex", "xelatex", "lualatex"];

export interface ProjectSettings {
  mainFileId: string | null;
  compiler: Compiler;
}

export const getFiles = (doc: Y.Doc) => doc.getMap<FileEntry>("files");
export const getContents = (doc: Y.Doc) => doc.getMap<Y.Text>("contents");
export const getSettingsMap = (doc: Y.Doc) => doc.getMap<unknown>("settings");
export const getChat = (doc: Y.Doc) => doc.getArray<ChatMessage>("chat");

export function readSettings(doc: Y.Doc): ProjectSettings {
  const s = getSettingsMap(doc);
  const compiler = s.get("compiler");
  return {
    mainFileId: (s.get("mainFileId") as string | undefined) ?? null,
    compiler: COMPILERS.includes(compiler as Compiler) ? (compiler as Compiler) : "pdflatex",
  };
}

export const newId = () => globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16);

const TEXT_EXTENSIONS = new Set([
  "tex", "bib", "cls", "sty", "bst", "bbx", "cbx", "lbx", "txt", "md", "csv", "tsv", "dat",
  "tikz", "pgf", "def", "cfg", "clo", "dtx", "ins", "ltx", "latexmkrc", "json", "yaml", "yml",
  "asy", "gp", "plt", "py", "r", "m", "lua", "xml", "svg", "ist", "glo", "gls", "nlo", "rnw",
]);

export function isTextFileName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return true; // files like "README" or "Makefile"
  return TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** File names that could be used to execute code during compilation. */
const FORBIDDEN_NAMES = new Set(["latexmkrc", ".latexmkrc"]);

export const MAX_FILE_NAME = 120;

/** Returns an error message (pt-BR) or null when the name is valid. */
export function validateFileName(name: string): string | null {
  const n = name.trim();
  if (!n) return "O nome não pode ficar vazio.";
  if (n.length > MAX_FILE_NAME) return "Nome muito longo.";
  if (n === "." || n === "..") return "Nome inválido.";
  if (/[\/\\\x00-\x1f:*?"<>|]/.test(n)) return 'O nome não pode conter / \\ : * ? " < > |';
  // latexmk runs its tools through a shell, where "`" and "$" are special even inside quotes, and a leading "-" is an option.
  if (/[`$]/.test(n)) return "O nome não pode conter ` nem $.";
  if (n.startsWith("-")) return "O nome não pode começar com -.";
  if (FORBIDDEN_NAMES.has(n.toLowerCase())) return "Esse nome de arquivo não é permitido.";
  return null;
}

type FileMap = Map<string, FileEntry> | Y.Map<FileEntry>;

/**
 * Parent of an entry. Two people moving folders at the same time can put each one inside the other; everybody then
 * sees the one with the smallest id at the root, so nothing disappears from the project.
 */
export function parentOf(files: FileMap, id: string): string | null {
  const parentId = files.get(id)?.parentId ?? null;
  const seen = new Set<string>();
  let smallest = true;
  for (let p = parentId; p !== null && !seen.has(p); p = files.get(p)?.parentId ?? null) {
    if (p === id) return smallest ? null : parentId;
    if (p < id) smallest = false;
    seen.add(p);
  }
  return parentId;
}

/** Full path of a file inside the project, e.g. "chapters/intro.tex". Returns null for orphans. */
export function filePath(files: FileMap, id: string): string | null {
  const parts: string[] = [];
  let cur = files.get(id);
  let curId = id;
  let guard = 0;
  while (cur) {
    parts.unshift(cur.name);
    const parentId = parentOf(files, curId);
    if (parentId === null) return parts.join("/");
    curId = parentId;
    cur = files.get(parentId);
    if (++guard > 64) return null;
  }
  return null;
}

export interface ResolvedFile extends FileEntry {
  path: string;
}

export function listFiles(doc: Y.Doc): ResolvedFile[] {
  const files = getFiles(doc);
  const out: ResolvedFile[] = [];
  files.forEach((entry, id) => {
    const path = filePath(files, id);
    if (path) out.push({ ...entry, parentId: parentOf(files, id), path });
  });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export function findChild(doc: Y.Doc, parentId: string | null, name: string): FileEntry | undefined {
  let found: FileEntry | undefined;
  const files = getFiles(doc);
  files.forEach((f, id) => {
    if (f.name.toLowerCase() === name.toLowerCase() && parentOf(files, id) === parentId) found = f;
  });
  return found;
}

/** Ids of the entry and all of its descendants. */
export function descendantIds(doc: Y.Doc, id: string): string[] {
  const files = getFiles(doc);
  const result = new Set([id]);
  // A Set also visits what is added while looping, and ignores repeats (folders inside each other).
  for (const parent of result) {
    files.forEach((_, child) => {
      if (parentOf(files, child) === parent) result.add(child);
    });
  }
  return [...result];
}

export function createTextFile(doc: Y.Doc, parentId: string | null, name: string, content = ""): FileEntry {
  const entry: FileEntry = { id: newId(), name, parentId, kind: "text", createdAt: Date.now() };
  doc.transact(() => {
    const text = new Y.Text();
    text.insert(0, content);
    getContents(doc).set(entry.id, text);
    getFiles(doc).set(entry.id, entry);
  });
  return entry;
}

export function createFolder(doc: Y.Doc, parentId: string | null, name: string): FileEntry {
  const entry: FileEntry = { id: newId(), name, parentId, kind: "folder", createdAt: Date.now() };
  getFiles(doc).set(entry.id, entry);
  return entry;
}

/**
 * Call before deleting or moving `ids`. When folders are inside each other, the one shown at the root still has one of
 * them stored as its parent: it would disappear, or move along. Stores the parent that people see.
 */
function settleParents(files: Y.Map<FileEntry>, ids: string[]) {
  const settled: FileEntry[] = [];
  files.forEach((f, id) => {
    if (f.parentId === null || !ids.includes(f.parentId)) return;
    const parentId = parentOf(files, id);
    if (parentId !== f.parentId) settled.push({ ...f, parentId });
  });
  for (const f of settled) files.set(f.id, f);
}

export function deleteEntry(doc: Y.Doc, id: string) {
  const ids = descendantIds(doc, id);
  doc.transact(() => {
    const files = getFiles(doc);
    settleParents(files, ids);
    const contents = getContents(doc);
    const settings = getSettingsMap(doc);
    for (const i of ids) {
      files.delete(i);
      contents.delete(i);
      if (settings.get("mainFileId") === i) settings.delete("mainFileId");
    }
  });
}

export function updateEntry(doc: Y.Doc, id: string, patch: Partial<Pick<FileEntry, "name" | "parentId">>) {
  const files = getFiles(doc);
  doc.transact(() => {
    if (patch.parentId !== undefined) settleParents(files, [id]);
    const cur = files.get(id);
    if (cur) files.set(id, { ...cur, ...patch });
  });
}

/** The configured main file, or a sensible fallback (main.tex, then any .tex with \documentclass). */
export function resolveMainFile(doc: Y.Doc): ResolvedFile | null {
  const all = listFiles(doc).filter((f) => f.kind === "text");
  const { mainFileId } = readSettings(doc);
  const configured = all.find((f) => f.id === mainFileId);
  if (configured) return configured;
  const byName = all.find((f) => f.path === "main.tex");
  if (byName) return byName;
  const contents = getContents(doc);
  return (
    all.find((f) => f.path.endsWith(".tex") && /\\documentclass/.test(contents.get(f.id)?.toString() ?? "")) ?? null
  );
}

/** Deterministic user colour from an id. */
export function colorForUser(id: string): { color: string; colorLight: string } {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  return { color: `hsl(${hue} 70% 45%)`, colorLight: `hsl(${hue} 70% 45% / 0.2)` };
}

/** Profile pictures come from Google or GitHub. Any other address could be used to track whoever sees it. */
export function avatarUrl(image: string | null | undefined): string | null {
  return image && /^https:\/\/(lh\d+\.googleusercontent\.com|avatars\.githubusercontent\.com)\//.test(image) ? image : null;
}

/* ---------- chat ---------- */

export const MAX_CHAT_MESSAGES = 500;
export const MAX_CHAT_TEXT = 4000;

/** Appends a chat message, keeping only the most recent MAX_CHAT_MESSAGES. Returns false for an empty message. */
export function appendChatMessage(doc: Y.Doc, author: { id: string; name: string }, rawText: string): boolean {
  const text = rawText.trim().slice(0, MAX_CHAT_TEXT);
  if (!text) return false;
  const chat = getChat(doc);
  doc.transact(() => {
    chat.push([{ id: newId(), userId: author.id, name: author.name, color: colorForUser(author.id).color, text, at: Date.now() }]);
    if (chat.length > MAX_CHAT_MESSAGES) chat.delete(0, chat.length - MAX_CHAT_MESSAGES);
  });
  return true;
}
