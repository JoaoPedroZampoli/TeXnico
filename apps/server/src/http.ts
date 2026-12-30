import fs from "node:fs";
import express, { type NextFunction, type Request, type Response } from "express";
import JSZip from "jszip";
import type { Hocuspocus } from "@hocuspocus/server";
import { and, asset, eq, getDb, inArray, newAssetId, project, sql } from "./db";
import {
  applyCommentOp,
  restoreFile,
  restoreProject,
  type CommentOp,
  appendChatMessage,
  createTextFile,
  findChild,
  getContents,
  getFiles,
  isTextFileName,
  newId,
  setTextMinimal,
  validateFileName,
  type FileEntry,
} from "@texcollab/shared";
import * as Y from "yjs";
import { refreshAccess } from "./access";
import { HttpError, requireRole, verifyInternalToken, verifyToken, type TokenUser } from "./auth";
import type { Role } from "./db";
import { vault } from "./vault";
import { listVersions, loadVersion, saveVersion, setVersionLabel } from "./versions";
import { createKeyedLock, rateLimiter } from "./limits";
import { compileProject, getBuild, removeWorkspaceIfDeleted, snapshotProject, synctexForward, synctexInverse } from "./compile";
import { env } from "./env";

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", pdf: "application/pdf", eps: "application/postscript", ttf: "font/ttf",
  otf: "font/otf", woff: "font/woff", zip: "application/zip",
};
const mimeFor = (name: string) => MIME[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

type Authed = Request & { user: TokenUser; role: Role };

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
async function storeAsset(projectId: string, name: string, body: Buffer): Promise<string> {
  const [row] = await getDb().select({ ownerId: project.ownerId }).from(project).where(eq(project.id, projectId));
  if (!row) throw new HttpError(404, "Projeto não encontrado");
  return withOwnerLock(row.ownerId, async () => {
    if ((await storageUsed(row.ownerId)) + body.length > env.maxStorageBytes) {
      throw new HttpError(413, `O dono do projeto atingiu o limite de ${env.maxStorageBytes / 1024 / 1024} MB em arquivos enviados.`);
    }
    const id = newAssetId();
    await getDb().insert(asset).values({ id, projectId, data: vault.seal("asset", id, body), mime: mimeFor(name), size: body.length });
    return id;
  });
}

export function createApp(hocuspocus: Hocuspocus) {
  const app = express();
  app.disable("x-powered-by");

  // CORS — the web app lives on a different origin (e.g. Vercel).
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    const origin = req.headers.origin;
    if (origin && (env.webOrigins.includes(origin) || env.webOrigins.includes("*"))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  });

  app.get(["/", "/health"], (_req, res) => {
    res.json({ ok: true, documents: hocuspocus.getDocumentsCount(), connections: hocuspocus.getConnectionsCount() });
  });

  const auth = async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    (req as Authed).user = await verifyToken(header?.startsWith("Bearer ") ? header.slice(7) : null);
    next();
  };
  /** Per-person limit, well above normal use. Goes right after `auth`. */
  const perMinute = (max: number) => {
    const allow = rateLimiter(max, 60_000);
    return (req: Request, _res: Response, next: NextFunction) => {
      if (!allow((req as Authed).user.userId)) throw new HttpError(429, "Muitos pedidos seguidos. Espere um minuto e tente de novo.");
      next();
    };
  };
  const talk = perMinute(60);
  const read = async (req: Request, _res: Response, next: NextFunction) => {
    (req as Authed).role = await requireRole(String(req.params.id), (req as Authed).user.userId, false);
    next();
  };
  const write = async (req: Request, _res: Response, next: NextFunction) => {
    (req as Authed).role = await requireRole(String(req.params.id), (req as Authed).user.userId, true);
    next();
  };

  /** Runs `fn` on the live project document (loading it if nobody has it open), as `userId`. */
  async function withDoc<T>(projectId: string, userId: string, fn: (doc: Y.Doc) => T): Promise<T> {
    const conn = await hocuspocus.openDirectConnection(projectId, { userId, system: true });
    let result: T;
    try {
      await conn.transact((doc) => void (result = fn(doc)));
    } finally {
      await conn.disconnect();
    }
    return result!;
  }

  const json = express.json({ limit: "100kb" });

  /* ---------- internal (called by the web app) ---------- */

  // Membership changed (role, removal, ownership transfer, deletion): apply it to open connections right away.
  app.post("/internal/projects/:id/access-changed", async (req, res) => {
    const projectId = String(req.params.id);
    const header = req.headers.authorization;
    await verifyInternalToken(header?.startsWith("Bearer ") ? header.slice(7) : null, projectId);
    await refreshAccess(hocuspocus, projectId);
    await removeWorkspaceIfDeleted(projectId);
    res.json({ ok: true });
  });

  /* ---------- compile ---------- */

  app.post("/projects/:id/compile", auth, perMinute(30), read, json, async (req, res) => {
    const result = await compileProject(hocuspocus, String(req.params.id), { clean: !!req.body?.clean });
    res.json(result);
  });

  app.get("/projects/:id/builds/:buildId/output.pdf", auth, read, (req, res) => {
    const build = getBuild(String(req.params.id), String(req.params.buildId));
    if (!build) throw new HttpError(404, "Compilação não encontrada — compile novamente.");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, max-age=3600");
    if (req.query.download) res.setHeader("Content-Disposition", 'attachment; filename="output.pdf"');
    fs.createReadStream(build.pdf).pipe(res);
  });

  app.post("/projects/:id/synctex/forward", auth, read, json, async (req, res) => {
    const { buildId, file, line, column } = req.body ?? {};
    const boxes = await synctexForward(String(req.params.id), String(buildId), String(file), Number(line) || 1, Number(column) || 0);
    res.json({ boxes: boxes ?? [] });
  });

  app.post("/projects/:id/synctex/inverse", auth, read, json, async (req, res) => {
    const { buildId, page, x, y } = req.body ?? {};
    const pos = await synctexInverse(String(req.params.id), String(buildId), Number(page), Number(x), Number(y));
    res.json({ position: pos });
  });

  /* ---------- chat ---------- */

  // Viewers have read-only connections, so they post chat messages here; the server writes them to the document.
  app.post("/projects/:id/chat", auth, talk, read, json, async (req, res) => {
    const { userId, name } = (req as Authed).user;
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!text.trim()) throw new HttpError(400, "Mensagem vazia");
    const conn = await hocuspocus.openDirectConnection(String(req.params.id), { system: true });
    try {
      await conn.transact((doc) => void appendChatMessage(doc, { id: userId, name }, text));
    } finally {
      await conn.disconnect();
    }
    res.json({ ok: true });
  });

  /* ---------- comments ---------- */

  // Viewers' connections are read-only, so their comment operations come through here.
  app.post("/projects/:id/comments", auth, talk, read, json, async (req, res) => {
    const { user, role } = req as Authed;
    const op = req.body?.op as CommentOp | undefined;
    if (!op || typeof op !== "object" || typeof op.type !== "string") throw new HttpError(400, "Operação inválida");
    const error = await withDoc(String(req.params.id), user.userId, (doc) =>
      applyCommentOp(doc, op, { id: user.userId, name: user.name, canModerate: role !== "viewer" }),
    );
    if (error) throw new HttpError(400, error);
    res.json({ ok: true });
  });

  /* ---------- version history ---------- */

  app.get("/projects/:id/versions", auth, read, async (req, res) => {
    res.json({ versions: await listVersions(String(req.params.id)) });
  });

  app.get("/projects/:id/versions/:versionId", auth, read, async (req, res) => {
    const snapshot = await loadVersion(String(req.params.id), String(req.params.versionId));
    if (!snapshot) throw new HttpError(404, "Versão não encontrada");
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.json({ snapshot });
  });

  // Save the current state now, optionally with a name.
  app.post("/projects/:id/versions", auth, perMinute(20), write, json, async (req, res) => {
    const projectId = String(req.params.id);
    const { userId } = (req as Authed).user;
    const label = typeof req.body?.label === "string" ? req.body.label : null;
    const conn = await hocuspocus.openDirectConnection(projectId, { userId, system: true });
    let id: string | null;
    try {
      id = await saveVersion(projectId, conn.document!, { kind: "manual", label, authorId: userId });
    } finally {
      await conn.disconnect();
    }
    res.json({ id });
  });

  app.post("/projects/:id/versions/:versionId/label", auth, write, json, async (req, res) => {
    const label = typeof req.body?.label === "string" ? req.body.label : null;
    if (!(await setVersionLabel(String(req.params.id), String(req.params.versionId), label))) {
      throw new HttpError(404, "Versão não encontrada");
    }
    res.json({ ok: true });
  });

  // Restore the whole project, or one file (body.fileId), to a saved version. The current state is saved first.
  app.post("/projects/:id/versions/:versionId/restore", auth, perMinute(20), write, json, async (req, res) => {
    const projectId = String(req.params.id);
    const { userId } = (req as Authed).user;
    const fileId = typeof req.body?.fileId === "string" ? req.body.fileId : null;
    const snap = await loadVersion(projectId, String(req.params.versionId));
    if (!snap) throw new HttpError(404, "Versão não encontrada");
    const conn = await hocuspocus.openDirectConnection(projectId, { userId, system: true });
    try {
      await saveVersion(projectId, conn.document!, { kind: "backup", label: "Antes de restaurar", authorId: userId });
      let ok = true;
      await conn.transact((doc) => {
        if (fileId) ok = restoreFile(doc, snap, fileId);
        else restoreProject(doc, snap);
      });
      if (!ok) throw new HttpError(404, "Esse arquivo não existe nessa versão");
    } finally {
      await conn.disconnect();
    }
    res.json({ ok: true });
  });

  /* ---------- files ---------- */

  app.post(
    "/projects/:id/upload",
    auth,
    perMinute(300),
    write,
    express.raw({ type: () => true, limit: env.maxUploadBytes }),
    async (req, res) => {
      const projectId = String(req.params.id);
      const name = String(req.query.name ?? "").trim();
      const parentId = req.query.parentId ? String(req.query.parentId) : null;
      const err = validateFileName(name);
      if (err) throw new HttpError(400, err);
      const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const isText = isTextFileName(name) && !body.subarray(0, 8000).includes(0);

      const assetId = isText ? undefined : await storeAsset(projectId, name, body);

      const conn = await hocuspocus.openDirectConnection(projectId, { userId: (req as Authed).user.userId, system: true });
      let fileId = "";
      try {
        await conn.transact((doc) => {
          if (parentId && getFiles(doc).get(parentId)?.kind !== "folder") throw new HttpError(400, "Pasta inválida");
          const existing = findChild(doc, parentId, name);
          if (existing?.kind === "folder") throw new HttpError(409, "Já existe uma pasta com esse nome");
          if (isText) {
            // Windows line breaks would count as a change in every line, and the editor only uses "\n".
            const textContent = body.toString("utf8").replace(/\r\n?/g, "\n");
            if (existing?.kind === "text") {
              const t = getContents(doc).get(existing.id);
              // Only what differs, so comments and other people's cursors stay in place.
              if (t) setTextMinimal(t, textContent);
              else {
                const nt = new Y.Text();
                nt.insert(0, textContent);
                getContents(doc).set(existing.id, nt);
              }
              fileId = existing.id;
              return;
            }
            if (existing) getFiles(doc).delete(existing.id);
            fileId = createTextFile(doc, parentId, name, textContent).id;
          } else {
            if (existing?.kind === "text") {
              getFiles(doc).delete(existing.id);
              getContents(doc).delete(existing.id);
            }
            // The replaced file stays: a saved version may use it. collectGarbage() deletes it when none does.
            const entry: FileEntry = {
              id: existing?.kind === "binary" ? existing.id : newId(),
              name,
              parentId,
              kind: "binary",
              assetId,
              size: body.length,
              mime: mimeFor(name),
              createdAt: existing?.createdAt ?? Date.now(),
            };
            getFiles(doc).set(entry.id, entry);
            fileId = entry.id;
          }
        });
      } finally {
        await conn.disconnect();
      }
      res.json({ fileId });
    },
  );

  app.get("/projects/:id/assets/:assetId", auth, read, async (req, res) => {
    const assetId = String(req.params.assetId);
    const rows = await getDb()
      .select({ data: asset.data, mime: asset.mime })
      .from(asset)
      .where(and(eq(asset.id, assetId), eq(asset.projectId, String(req.params.id))))
      .limit(1);
    if (!rows.length) throw new HttpError(404, "Arquivo não encontrado");
    res.setHeader("Content-Type", rows[0].mime);
    res.setHeader("Cache-Control", "private, max-age=86400, immutable");
    res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.send(Buffer.from(vault.open("asset", assetId, rows[0].data)));
  });

  app.get("/projects/:id/download.zip", auth, perMinute(20), read, async (req, res) => {
    const projectId = String(req.params.id);
    const snap = await snapshotProject(hocuspocus, projectId);
    const zip = new JSZip();
    const assetIds = snap.files.filter((f) => f.kind === "binary").map((f) => f.assetId!);
    const assets = new Map<string, Uint8Array>();
    for (const id of assetIds) {
      const rows = await getDb().select({ data: asset.data }).from(asset).where(and(eq(asset.id, id), eq(asset.projectId, projectId))).limit(1);
      if (rows[0]) assets.set(id, vault.open("asset", id, rows[0].data));
    }
    for (const f of snap.files) {
      // Would be extracted outside the chosen folder.
      if (f.path.split(/[\\/]/).includes("..")) continue;
      if (f.kind === "text") zip.file(f.path, f.content ?? "");
      else if (assets.has(f.assetId!)) zip.file(f.path, assets.get(f.assetId!)!);
    }
    const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="projeto.zip"');
    res.send(buf);
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Não encontrado" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message });
    const e = err as { type?: string; status?: number };
    if (e?.type === "entity.too.large") {
      return void res.status(413).json({ error: `Arquivo maior que ${env.maxUploadBytes / 1024 / 1024} MB` });
    }
    console.error(err);
    res.status(500).json({ error: "Erro interno do servidor" });
  });

  return app;
}
