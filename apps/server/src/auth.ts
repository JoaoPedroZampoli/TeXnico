import { jwtVerify } from "jose";
import { and, eq, getDb, gt, inArray, projectMember, session, type Role } from "@texcollab/db";
import { SESSION_ENDED } from "@texcollab/shared";
import { env } from "./env";

export interface TokenUser {
  userId: string;
  name: string;
  /** Login session that asked for the token. */
  sessionId: string;
}

export class HttpError extends Error {
  /** `reason` is what the realtime client receives when this refuses a connection. */
  constructor(public status: number, message: string, public reason?: string) {
    super(message);
  }
}

/** Which of these login sessions are still valid. */
export async function activeSessions(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await getDb().select({ id: session.id }).from(session).where(and(inArray(session.id, ids), gt(session.expiresAt, new Date())));
  return new Set(rows.map((r) => r.id));
}

/** Verifies a short-lived token minted by the web app (/api/realtime-token), and that its login is still valid. */
export async function verifyToken(token: string | undefined | null): Promise<TokenUser> {
  if (!token) throw new HttpError(401, "Token ausente");
  let user: TokenUser;
  try {
    const { payload } = await jwtVerify(token, env.realtimeSecret, { audience: "texcollab-realtime" });
    if (typeof payload.sub !== "string" || typeof payload.sid !== "string") throw new Error("sub/sid");
    user = { userId: payload.sub, name: String(payload.name ?? "").slice(0, 80), sessionId: payload.sid };
  } catch {
    throw new HttpError(401, "Token inválido ou expirado");
  }
  if (!(await activeSessions([user.sessionId])).size) throw new HttpError(401, "Sua sessão terminou. Entre de novo.", SESSION_ENDED);
  return user;
}

/** Verifies a server-to-server token from the web app (audience "texcollab-internal"), scoped to one project. */
export async function verifyInternalToken(token: string | undefined | null, projectId: string): Promise<void> {
  if (!token) throw new HttpError(401, "Token ausente");
  try {
    const { payload } = await jwtVerify(token, env.realtimeSecret, { audience: "texcollab-internal" });
    if (payload.project !== projectId) throw new Error("project");
  } catch {
    throw new HttpError(401, "Token inválido ou expirado");
  }
}

export async function getRole(projectId: string, userId: string): Promise<Role | null> {
  const rows = await getDb()
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)))
    .limit(1);
  return rows[0]?.role ?? null;
}

export async function requireRole(projectId: string, userId: string, write: boolean): Promise<Role> {
  const role = await getRole(projectId, userId);
  if (!role) throw new HttpError(403, "Você não tem acesso a este projeto");
  if (write && role === "viewer") throw new HttpError(403, "Você tem acesso somente para leitura");
  return role;
}
