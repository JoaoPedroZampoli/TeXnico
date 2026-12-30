/**
 * Sanitizes the `?next=` destination used after signing in, so a crafted link can't send people to another site.
 * Browsers treat "\" like "/" and ignore control characters, so "/\evil.com" and "/<tab>/evil.com" are external too.
 * Only plain paths are accepted, all this site uses; Better Auth would refuse to sign in with some others.
 */
export function safeNext(next: unknown, fallback = "/projects"): string {
  return typeof next === "string" && /^\/[\w./-]*$/.test(next) && !next.includes("//") ? next : fallback;
}
