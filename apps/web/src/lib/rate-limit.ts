import "server-only";
import { and, eq, getDb, gt, lt, lte, or, rateLimit, sql } from "@texcollab/db";

/**
 * Counts one more use of `key`, at most `max` per `window` (seconds). Returns when the window ends, or null when there
 * were enough. In the database: on Vercel each instance has its own memory, so counting there would not limit much.
 * The window starts at the first use and its end, kept in lastRequest, does not move.
 */
export async function countOne(key: string, { window, max }: { window: number; max: number }): Promise<number | null> {
  const now = Date.now();
  const ended = lte(rateLimit.lastRequest, now);
  const [row] = await getDb()
    .insert(rateLimit)
    // Not the key again: two first uses at the same time would clash on the id, which "on conflict" does not cover.
    .values({ id: crypto.randomUUID(), key, count: 1, lastRequest: now + window * 1000 })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${ended} then 1 else ${rateLimit.count} + 1 end`,
        lastRequest: sql`case when ${ended} then excluded.last_request else ${rateLimit.lastRequest} end`,
      },
      setWhere: or(ended, lt(rateLimit.count, max)),
    })
    .returning({ count: rateLimit.count, endsAt: rateLimit.lastRequest });
  if (!row) return null;
  // Now and then, forget the windows that ended.
  if (row.count === 1) {
    await getDb().delete(rateLimit).where(lte(rateLimit.lastRequest, now)).catch((e) => console.error("[rate-limit]", e));
  }
  return row.endsAt;
}

/** Gives back a use counted in the window that ends at `endsAt`. */
export async function uncountOne(key: string, endsAt: number) {
  await getDb()
    .update(rateLimit)
    .set({ count: sql`${rateLimit.count} - 1` })
    .where(and(eq(rateLimit.key, key), eq(rateLimit.lastRequest, endsAt), gt(rateLimit.count, 0)));
}
