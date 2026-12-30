import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as Y from "yjs";
import type { Hocuspocus } from "@hocuspocus/server";
import { and, asset, eq, getDb, inArray, project } from "./db";
import {
  getContents,
  listFiles,
  readSettings,
  resolveMainFile,
  validateFileName,
  type Compiler,
} from "@texcollab/shared";
import { HttpError } from "./auth";
import { env } from "./env";
import { createSlots } from "./limits";
import { latexmkArgs, projectEnv, removeSymlinks, run, seedTexCache } from "./sandbox";
import { loadProjectState, vault } from "./vault";
import { parseBibLog, parseLatexLog, type Diagnostic } from "./logparser";

export interface SnapshotFile {
  path: string;
  kind: "text" | "binary";
  content?: string;
  assetId?: string;
}

export interface ProjectSnapshot {
  files: SnapshotFile[];
  mainPath: string | null;
  compiler: Compiler;
}

/** Reads the current project state — from memory if someone is editing it, else from the DB. */
export async function snapshotProject(hocuspocus: Hocuspocus, projectId: string): Promise<ProjectSnapshot> {
  let doc: Y.Doc | undefined = hocuspocus.documents.get(projectId);
  let temporary = false;
  if (!doc) {
    const { exists, state } = await loadProjectState(projectId);
    if (!exists) throw new Error("Projeto não encontrado");
    doc = new Y.Doc();
    temporary = true;
    if (state) Y.applyUpdate(doc, state);
  }
  try {
    const contents = getContents(doc);
    const files: SnapshotFile[] = [];
    for (const f of listFiles(doc)) {
      if (f.kind === "text") files.push({ path: f.path, kind: "text", content: contents.get(f.id)?.toString() ?? "" });
      else if (f.kind === "binary" && f.assetId) files.push({ path: f.path, kind: "binary", assetId: f.assetId });
    }
    return { files, mainPath: resolveMainFile(doc)?.path ?? null, compiler: readSettings(doc).compiler };
  } finally {
    if (temporary) doc.destroy();
  }
}

/* ---------------- concurrency helpers ---------------- */

const projectLocks = new Map<string, Promise<unknown>>();
function withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const prev = projectLocks.get(projectId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  projectLocks.set(projectId, next);
  next.finally(() => {
    if (projectLocks.get(projectId) === next) projectLocks.delete(projectId);
  }).catch(() => {});
  return next;
}

const withSlot = createSlots(env.maxConcurrentCompiles);

/* ---------------- workspace sync ---------------- */

const MANIFEST = ".texcollab-manifest.json";
const projectDir = (projectId: string) => path.join(env.compileDir, "projects", projectId);
const outputDir = (projectId: string) => path.join(env.compileDir, "output", projectId);

function safeJoin(root: string, rel: string): string | null {
  if (rel.split("/").some((seg) => validateFileName(seg) !== null)) return null;
  const full = path.resolve(root, rel);
  return full.startsWith(root + path.sep) ? full : null;
}

/** Writes the project to disk. `skipped` lists files left out because of their names. */
async function syncWorkspace(projectId: string, snapshot: ProjectSnapshot, clean: boolean) {
  const dir = projectDir(projectId);
  if (clean) await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  await removeSymlinks(dir);

  let manifest: Record<string, string> = {};
  try {
    manifest = JSON.parse(await fs.readFile(path.join(dir, MANIFEST), "utf8"));
  } catch {}

  const next: Record<string, string> = {};
  const skipped: string[] = [];
  const needAssets: { full: string; assetId: string }[] = [];

  for (const f of snapshot.files) {
    const full = safeJoin(dir, f.path);
    if (!full) {
      skipped.push(f.path);
      continue;
    }
    const key = f.kind === "text" ? "sha1:" + createHash("sha1").update(f.content ?? "").digest("hex") : "asset:" + f.assetId;
    next[f.path] = key;
    const exists = await fs.stat(full).then(() => true, () => false);
    if (manifest[f.path] === key && exists) continue;
    await fs.mkdir(path.dirname(full), { recursive: true });
    if (f.kind === "text") await fs.writeFile(full, f.content ?? "");
    else needAssets.push({ full, assetId: f.assetId! });
  }

  if (needAssets.length) {
    const ids = [...new Set(needAssets.map((a) => a.assetId))];
    const rows = await getDb().select({ id: asset.id, data: asset.data }).from(asset).where(and(eq(asset.projectId, projectId), inArray(asset.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, vault.open("asset", r.id, r.data)]));
    for (const a of needAssets) {
      const data = byId.get(a.assetId);
      if (data) await fs.writeFile(a.full, data);
    }
  }

  // Remove sources that were deleted/renamed since the last compile.
  for (const old of Object.keys(manifest)) {
    if (next[old]) continue;
    const full = safeJoin(dir, old);
    if (full) await fs.rm(full, { force: true });
  }
  await fs.writeFile(path.join(dir, MANIFEST), JSON.stringify(next));
  return { dir, skipped };
}

/* ---------------- running latexmk ---------------- */

const ENGINE_FLAG: Record<Compiler, string> = { pdflatex: "-pdf", xelatex: "-xelatex", lualatex: "-lualatex" };

export interface CompileResult {
  status: "success" | "error" | "failure";
  buildId: string | null;
  diagnostics: Diagnostic[];
  log: string;
  output: string;
  durationMs: number;
  timedOut: boolean;
  mainPath: string | null;
}

const latestBuild = new Map<string, { buildId: string; pdf: string; workdir: string; mainPath: string }>();

export function getBuild(projectId: string, buildId: string) {
  const b = latestBuild.get(projectId);
  return b && b.buildId === buildId ? b : null;
}

interface QueuedCompile {
  clean: boolean;
  result: Promise<CompileResult>;
}
const MAX_QUEUED = 50;
/** Compilations that have not started yet: at most one per project. */
const queued = new Map<string, QueuedCompile>();

export async function compileProject(hocuspocus: Hocuspocus, projectId: string, opts: { clean?: boolean } = {}): Promise<CompileResult> {
  // Someone already asked for a compilation that has not started: it will include the latest text, so share it.
  const waiting = queued.get(projectId);
  if (waiting) {
    waiting.clean ||= !!opts.clean;
    return waiting.result;
  }
  if (queued.size >= MAX_QUEUED) throw new HttpError(503, "Há muitas compilações na fila. Tente de novo em instantes.");
  const job: QueuedCompile = { clean: !!opts.clean, result: undefined! };
  queued.set(projectId, job);
  job.result = withProjectLock(projectId, () =>
    withSlot(async (): Promise<CompileResult> => {
      queued.delete(projectId);
      const started = Date.now();
      const snapshot = await snapshotProject(hocuspocus, projectId);
      if (!snapshot.mainPath) {
        return {
          status: "failure", buildId: null, log: "", output: "", durationMs: 0, timedOut: false, mainPath: null,
          diagnostics: [{ level: "error", file: null, line: null, message: "Nenhum arquivo principal (.tex com \\documentclass) encontrado. Defina um arquivo principal nas configurações." }],
        };
      }
      const { dir, skipped } = await syncWorkspace(projectId, snapshot, job.clean);
      const badNames = skipped.map((file): Diagnostic => ({
        level: file === snapshot.mainPath ? "error" : "warning", file, line: null,
        message: `"${file}" ficou fora da compilação porque o nome tem algo não permitido. Renomeie o arquivo ou a pasta.`,
      }));
      const mainFull = safeJoin(dir, snapshot.mainPath);
      if (!mainFull) {
        return {
          status: "failure", buildId: null, log: "", output: "", durationMs: 0, timedOut: false,
          mainPath: snapshot.mainPath, diagnostics: badNames,
        };
      }
      const mainDir = path.dirname(mainFull);
      const jobname = path.basename(mainFull).replace(/\.[^.]+$/, "");
      const pdfPath = path.join(mainDir, `${jobname}.pdf`);

      if (snapshot.compiler === "lualatex") await seedTexCache(mainDir);
      const res = await run(
        "latexmk",
        latexmkArgs(ENGINE_FLAG[snapshot.compiler], mainFull),
        dir,
        env.compileTimeoutMs,
        projectEnv(mainDir),
      );
      await removeSymlinks(dir);

      const log = await fs.readFile(path.join(mainDir, `${jobname}.log`), "utf8").catch(() => "");
      const blg = await fs.readFile(path.join(mainDir, `${jobname}.blg`), "utf8").catch(() => "");
      const relMainDir = path.relative(dir, mainDir);
      let diagnostics = parseLatexLog(log, mainDir).map((d) =>
        d.file && relMainDir ? { ...d, file: path.posix.join(relMainDir, d.file) } : d,
      );
      diagnostics = [...badNames, ...diagnostics, ...parseBibLog(blg)];
      if (res.timedOut) {
        diagnostics.unshift({ level: "error", file: null, line: null, message: `A compilação passou do limite de ${env.compileTimeoutMs / 1000}s e foi interrompida.` });
      } else if (res.code === -1) {
        diagnostics.unshift({ level: "error", file: null, line: null, message: "Não foi possível executar o latexmk. O TeX Live está instalado no servidor?" });
      }

      // When nothing changed, latexmk keeps the previous PDF ("All targets are up-to-date"); if TeX hit a
      // fatal error, the last good PDF is kept too — like Overleaf, we still show it alongside the errors.
      const after = await fs.stat(pdfPath).then((s) => s.mtimeMs, () => 0);
      const hasPdf = after > 0;
      let buildId: string | null = null;
      if (hasPdf && !res.timedOut) {
        buildId = randomUUID();
        const out = outputDir(projectId);
        await fs.rm(out, { recursive: true, force: true });
        await fs.mkdir(out, { recursive: true });
        const outPdf = path.join(out, `${buildId}.pdf`);
        await fs.copyFile(pdfPath, outPdf);
        latestBuild.set(projectId, { buildId, pdf: outPdf, workdir: dir, mainPath: snapshot.mainPath });
      }

      const hasErrors = diagnostics.some((d) => d.level === "error") || res.code !== 0;
      return {
        status: !buildId ? "failure" : hasErrors ? "error" : "success",
        buildId,
        diagnostics,
        log: log.slice(-300_000),
        output: res.output.slice(-100_000),
        durationMs: Date.now() - started,
        timedOut: res.timedOut,
        mainPath: snapshot.mainPath,
      };
    }),
  );
  return job.result;
}

/* ---------------- cleanup ---------------- */

/** Deletes the copy of a project that compilations keep on disk (which, unlike the database, is not encrypted). */
function removeWorkspace(projectId: string) {
  return withProjectLock(projectId, async () => {
    latestBuild.delete(projectId);
    await fs.rm(projectDir(projectId), { recursive: true, force: true });
    await fs.rm(outputDir(projectId), { recursive: true, force: true });
  });
}

async function existingProjects(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await getDb().select({ id: project.id }).from(project).where(inArray(project.id, ids));
  return new Set(rows.map((r) => r.id));
}

export async function removeWorkspaceIfDeleted(projectId: string) {
  if (!(await existingProjects([projectId])).has(projectId)) await removeWorkspace(projectId);
}

const IDLE_MS = 7 * 24 * 60 * 60_000;

/** Removes copies of deleted projects and of projects not compiled for a week (the next compilation recreates them). */
export async function sweepWorkspaces() {
  const list = (kind: string) => fs.readdir(path.join(env.compileDir, kind)).catch(() => [] as string[]);
  const ids = [...new Set([...(await list("projects")), ...(await list("output"))])];
  const existing = await existingProjects(ids);
  for (const id of ids) {
    // Without a manifest (the first compilation failed halfway), the folder itself tells when it was used.
    const lastUse = await fs.stat(path.join(projectDir(id), MANIFEST)).catch(() => fs.stat(projectDir(id))).then((s) => s.mtimeMs, () => 0);
    if (!existing.has(id) || Date.now() - lastUse > IDLE_MS) await removeWorkspace(id);
  }
}

/* ---------------- SyncTeX ---------------- */

async function synctex(args: string[], cwd: string) {
  const res = await run("synctex", args, cwd, 10_000);
  if (res.code !== 0) return null;
  return res.output;
}

/** Source position → PDF boxes. */
export async function synctexForward(projectId: string, buildId: string, file: string, line: number, column: number) {
  const b = getBuild(projectId, buildId);
  if (!b) return null;
  const input = safeJoin(b.workdir, file);
  if (!input) return null;
  const mainDir = path.dirname(path.join(b.workdir, b.mainPath));
  const pdf = path.join(mainDir, path.basename(b.mainPath).replace(/\.[^.]+$/, ".pdf"));
  const out = await synctex(["view", "-i", `${line}:${column}:${input}`, "-o", pdf], mainDir);
  if (!out) return null;
  const boxes: { page: number; h: number; v: number; width: number; height: number }[] = [];
  let cur: Record<string, number> = {};
  for (const l of out.split("\n")) {
    const m = /^(Page|h|v|W|H):(.*)$/.exec(l.trim());
    if (!m) continue;
    if (m[1] === "Page" && cur.Page !== undefined) {
      boxes.push({ page: cur.Page, h: cur.h, v: cur.v, width: cur.W, height: cur.H });
      cur = {};
    }
    cur[m[1]] = Number(m[2]);
  }
  if (cur.Page !== undefined) boxes.push({ page: cur.Page, h: cur.h, v: cur.v, width: cur.W, height: cur.H });
  return boxes;
}

/** PDF position → source file/line. */
export async function synctexInverse(projectId: string, buildId: string, page: number, x: number, y: number) {
  const b = getBuild(projectId, buildId);
  if (!b) return null;
  const mainDir = path.dirname(path.join(b.workdir, b.mainPath));
  const pdf = path.join(mainDir, path.basename(b.mainPath).replace(/\.[^.]+$/, ".pdf"));
  const out = await synctex(["edit", "-o", `${page}:${x}:${y}:${pdf}`], mainDir);
  if (!out) return null;
  const input = /^Input:(.*)$/m.exec(out)?.[1];
  const line = Number(/^Line:(\d+)$/m.exec(out)?.[1] ?? NaN);
  if (!input || !Number.isFinite(line)) return null;
  const rel = path.relative(b.workdir, path.resolve(mainDir, input)).split(path.sep).join("/");
  if (rel.startsWith("..")) return null;
  return { file: rel, line };
}
