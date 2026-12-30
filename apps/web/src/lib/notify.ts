import "server-only";
import { SignJWT } from "jose";
import { REALTIME_URL } from "./config";

/**
 * Tells the realtime server that a project's membership changed, so open editors pick up the new role
 * (or lose access) immediately. Failures are only logged: the server also re-checks open projects every minute.
 */
export async function notifyAccessChanged(projectId: string): Promise<void> {
  const secret = process.env.REALTIME_SECRET;
  if (!secret) return;
  // Inside Docker the public URL may not be reachable from the web container; allow an internal one.
  const base = (process.env.REALTIME_INTERNAL_URL || REALTIME_URL).replace(/\/$/, "");
  try {
    const token = await new SignJWT({ project: projectId })
      .setProtectedHeader({ alg: "HS256" })
      .setAudience("texcollab-internal")
      .setIssuedAt()
      .setExpirationTime("1m")
      .sign(new TextEncoder().encode(secret));
    const res = await fetch(`${base}/internal/projects/${encodeURIComponent(projectId)}/access-changed`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) console.warn(`[notify] servidor respondeu ${res.status} ao avisar mudança de acesso`);
  } catch (e) {
    console.warn("[notify] não foi possível avisar o servidor de tempo real:", (e as Error).message);
  }
}
