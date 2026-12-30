import os from "node:os";
import path from "node:path";
import { parseKey } from "./crypto";

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[config] variável de ambiente obrigatória ausente: ${name}`);
    process.exit(1);
  }
  return v;
}

function dataKey(name: string, value: string): Buffer {
  const key = parseKey(value);
  if (!key) {
    console.error(`[config] ${name} inválida: gere com \`openssl rand -base64 32\``);
    process.exit(1);
  }
  return key;
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL"),
  realtimeSecret: new TextEncoder().encode(required("REALTIME_SECRET")),
  /** Encrypts projects, versions and uploads in the database. Losing it means losing them. */
  dataKey: dataKey("DATA_ENCRYPTION_KEY", required("DATA_ENCRYPTION_KEY")),
  /** Old keys (comma separated), kept only while rotating. */
  previousDataKeys: (process.env.DATA_ENCRYPTION_KEY_PREVIOUS ?? "")
    .split(",")
    .filter((s) => s.trim())
    .map((s) => dataKey("DATA_ENCRYPTION_KEY_PREVIOUS", s)),
  /** Allowed browser origins (comma separated). */
  webOrigins: (process.env.WEB_ORIGIN ?? "http://localhost:3000").split(",").map((s) => s.trim()).filter(Boolean),
  compileDir: path.resolve(process.env.COMPILE_DIR ?? path.join(os.tmpdir(), "texcollab-compiles")),
  compileTimeoutMs: Number(process.env.COMPILE_TIMEOUT_SECONDS ?? 90) * 1000,
  maxConcurrentCompiles: Number(process.env.MAX_CONCURRENT_COMPILES ?? 2),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 15) * 1024 * 1024,
  /** Uploaded files kept per project owner. */
  maxStorageBytes: Number(process.env.MAX_STORAGE_MB ?? 500) * 1024 * 1024,
  runMigrations: process.env.RUN_MIGRATIONS !== "false",
  /** Minimum time between two automatic versions while people are editing. */
  versionIntervalMs: Number(process.env.VERSION_INTERVAL_MINUTES ?? 10) * 60_000,
  /** Unnamed automatic versions kept per project (named versions and backups are always kept). */
  maxAutoVersions: Number(process.env.MAX_AUTO_VERSIONS ?? 200),
};
