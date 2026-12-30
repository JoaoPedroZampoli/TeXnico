import fs from "node:fs/promises";
import { Server } from "@hocuspocus/server";
import { Database } from "@hocuspocus/extension-database";
import { runMigrations } from "@texcollab/db/migrate";
import { getFiles } from "@texcollab/shared";
import * as Y from "yjs";
import { and, asset, eq, getDb, lt, notInArray, type Role } from "./db";
import { getRole, verifyToken } from "./auth";
import { startAccessSweep } from "./access";
import { sweepWorkspaces } from "./compile";
import { env } from "./env";
import { createApp } from "./http";
import { authenticatePresence } from "./presence";
import { loadProjectState, prepareVault, storeProjectState } from "./vault";
import { reportVersionError, saveVersion, trackAuthors, versionAssetIds } from "./versions";

if (env.runMigrations) {
  await runMigrations(env.databaseUrl);
  console.log("[db] migrações aplicadas");
}
await prepareVault();
await fs.mkdir(env.compileDir, { recursive: true });

const lastGc = new Map<string, number>();

/** Deletes uploaded files that are no longer referenced by the project tree nor by any saved version. */
async function collectGarbage(projectId: string, doc: Y.Doc) {
  const now = Date.now();
  if (now - (lastGc.get(projectId) ?? 0) < 10 * 60_000) return;
  lastGc.set(projectId, now);
  const referenced: string[] = [];
  getFiles(doc).forEach((f) => f.assetId && referenced.push(f.assetId));
  referenced.push(...(await versionAssetIds(projectId)));
  const conds = [eq(asset.projectId, projectId), lt(asset.createdAt, new Date(now - 60 * 60_000))];
  if (referenced.length) conds.push(notInArray(asset.id, referenced));
  await getDb().delete(asset).where(and(...conds));
}

interface Ctx {
  userId?: string;
  name?: string;
  /** Role at connection time; kept up to date by refreshAccess(). */
  role?: Role;
  system?: boolean;
}

const server = new Server<Ctx>({
  port: env.port,
  address: "0.0.0.0",
  quiet: true,
  debounce: 2000,
  maxDebounce: 10000,
  websocketOptions: { maxPayload: 20 * 1024 * 1024 },

  async onAuthenticate({ token, documentName, connectionConfig }) {
    const user = await verifyToken(token);
    const role = await getRole(documentName, user.userId);
    if (!role) throw new Error("forbidden");
    connectionConfig.readOnly = role === "viewer";
    return { userId: user.userId, name: user.name, role };
  },

  async beforeHandleAwareness({ states, context }) {
    if (context) authenticatePresence(states, context);
  },

  async afterLoadDocument({ documentName, document }) {
    trackAuthors(documentName, document);
  },

  // Last person left: save a version of how they left the project (skipped if nothing changed).
  async onDisconnect({ documentName, document, clientsCount }) {
    if (clientsCount > 0) return;
    saveVersion(documentName, document, { kind: "auto", final: true }).catch(reportVersionError);
  },

  // Plain HTTP requests are handled by the Express app.
  async onRequest({ request, response }) {
    app(request, response);
    throw null; // stop Hocuspocus from writing its default response
  },

  extensions: [
    new Database({
      async fetch({ documentName }) {
        return (await loadProjectState(documentName)).state;
      },
      async store({ documentName, state, document }) {
        await storeProjectState(documentName, state);
        saveVersion(documentName, document, { kind: "auto" }).catch(reportVersionError);
        collectGarbage(documentName, document).catch((e) => console.error("[gc]", e));
      },
    }),
  ],
});

const app = createApp(server.hocuspocus);
startAccessSweep(server.hocuspocus);
const sweep = () => sweepWorkspaces().catch((e) => console.error("[limpeza]", e));
sweep();
setInterval(sweep, 60 * 60_000).unref();

await server.listen();
console.log(`[server] ouvindo em http://0.0.0.0:${env.port} (origens permitidas: ${env.webOrigins.join(", ")})`);
