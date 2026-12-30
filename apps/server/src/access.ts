import type { connectedPayload, Hocuspocus, onAuthenticatePayload } from "@hocuspocus/server";
import { ACCESS_REVOKED } from "@texcollab/shared";
import { getRole, verifyToken } from "./auth";
import { eq, getDb, projectMember, type Role } from "./db";

/** Stateless message with the client's role in the project, sent on every connection and when it changes. `role: null` means access was revoked. */
export interface AccessMessage {
  type: "access";
  role: Role | null;
}

/** Close code used when a member loses access, so the client can tell it apart from a network drop. */
export const ACCESS_REVOKED_CLOSE = { code: 4403, reason: ACCESS_REVOKED };

const send = (connection: { sendStateless(payload: string): void }, message: AccessMessage) => connection.sendStateless(JSON.stringify(message));

export const accessHooks = {
  async onAuthenticate({ token, documentName, connectionConfig }: onAuthenticatePayload) {
    const user = await verifyToken(token);
    const role = await getRole(documentName, user.userId);
    // The client gives up only on this reason; any other failure here is retried.
    if (!role) throw { reason: ACCESS_REVOKED };
    connectionConfig.readOnly = role === "viewer";
    return { userId: user.userId, name: user.name, role };
  },

  /** The role may have changed while the client was offline. */
  async connected({ connection }: connectedPayload) {
    send(connection, { type: "access", role: (connection.context as { role: Role }).role });
  },
};

/**
 * Re-reads project membership and applies it to every open connection of the project:
 * changes read-only mode on the fly, tells each client its new role, and disconnects people who were removed.
 */
export async function refreshAccess(hocuspocus: Hocuspocus, projectId: string): Promise<void> {
  const document = hocuspocus.documents.get(projectId);
  if (!document) return;
  const connections = document.getConnections();
  if (!connections.length) return;

  const rows = await getDb()
    .select({ userId: projectMember.userId, role: projectMember.role })
    .from(projectMember)
    .where(eq(projectMember.projectId, projectId));
  const roles = new Map(rows.map((r) => [r.userId, r.role]));

  for (const connection of connections) {
    const ctx = connection.context as { userId?: string; role?: Role } | undefined;
    if (!ctx?.userId) continue;
    const role = roles.get(ctx.userId) ?? null;
    if (role === ctx.role) continue;
    ctx.role = role ?? undefined;
    send(connection, { type: "access", role });
    if (role) {
      connection.readOnly = role === "viewer";
    } else {
      connection.readOnly = true;
      connection.close(ACCESS_REVOKED_CLOSE);
    }
  }
}

/** Safety net in case a notification from the web app is lost: re-checks every open project periodically. */
export function startAccessSweep(hocuspocus: Hocuspocus, intervalMs = 60_000) {
  const timer = setInterval(async () => {
    for (const projectId of hocuspocus.documents.keys()) {
      await refreshAccess(hocuspocus, projectId).catch((e) => console.error("[access]", e));
    }
  }, intervalMs);
  timer.unref();
}
