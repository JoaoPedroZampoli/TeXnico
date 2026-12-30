import { colorForUser } from "@texcollab/shared";

/**
 * Presence (cursor, name, colour) is written by each person's browser and shown to everybody else. This replaces the
 * identity with the authenticated one, so nobody can pose as someone else or put arbitrary CSS in the cursor colour.
 */
export function authenticatePresence(states: Map<number, Record<string, unknown>>, who: { userId?: string; name?: string }) {
  if (!who.userId) return;
  for (const [clientId, state] of states) {
    const { image } = (state.user ?? {}) as { image?: unknown };
    states.set(clientId, {
      ...state,
      user: { id: who.userId, name: who.name ?? "", image: typeof image === "string" ? image.slice(0, 500) : null, ...colorForUser(who.userId) },
    });
  }
}
