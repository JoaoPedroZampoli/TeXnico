/**
 * Sanitizes the `?next=` destination used after signing in, so a crafted link can't send people to another site.
 * Browsers treat "\" like "/" and ignore control characters, so "/\evil.com" and "/<tab>/evil.com" are external too.
 */
export function safeNext(next: unknown, fallback = "/projects"): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//")) return fallback;
  // eslint-disable-next-line no-control-regex
  return /[\\\u0000-\u001f\u007f]/.test(next) ? fallback : next;
}
