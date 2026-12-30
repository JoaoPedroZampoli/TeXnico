/** At most `max` calls per key in each window. In memory: enough for a single server. */
export function rateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let nextPrune = 0;
  return (key: string): boolean => {
    const t = now();
    if (t >= nextPrune) {
      for (const [k, h] of hits) if (h.resetAt <= t) hits.delete(k);
      nextPrune = t + windowMs;
    }
    const hit = hits.get(key);
    if (!hit || hit.resetAt <= t) {
      hits.set(key, { count: 1, resetAt: t + windowMs });
      return true;
    }
    return ++hit.count <= max;
  };
}

/** Tasks with the same key run one at a time, in order; different keys do not wait for each other. */
export function createKeyedLock() {
  const last = new Map<string, Promise<unknown>>();
  return async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (last.get(key) ?? Promise.resolve()).then(fn, fn);
    last.set(key, run);
    try {
      return await run;
    } finally {
      if (last.get(key) === run) last.delete(key);
    }
  };
}

/** Runs at most `max` tasks at the same time; the others wait in order. */
export function createSlots(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (running >= max) await new Promise<void>((r) => waiting.push(r));
    else running++;
    try {
      return await fn();
    } finally {
      // The slot goes straight to the next in line, so a newcomer cannot take it meanwhile.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}
