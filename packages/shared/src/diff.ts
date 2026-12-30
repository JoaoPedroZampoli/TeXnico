/** Line-based diff for the version history view. */

export interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
  /** 1-based line number in the old / new text. */
  oldNo?: number;
  newNo?: number;
}

/** Above this many cells, the changed middle block is shown as a plain replacement instead of an exact diff. */
const MAX_CELLS = 4_000_000;

export type SeqOp = { type: "same"; ai: number; bi: number } | { type: "del"; ai: number } | { type: "add"; bi: number };

/** Diff of two sequences of strings (LCS after trimming the common prefix and suffix). */
export function diffSequences(a: string[], b: string[]): SeqOp[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const out: SeqOp[] = [];
  for (let i = 0; i < pre; i++) out.push({ type: "same", ai: i, bi: i });
  const n = a.length - pre - suf;
  const m = b.length - pre - suf;
  if (n * m > MAX_CELLS) {
    for (let i = 0; i < n; i++) out.push({ type: "del", ai: pre + i });
    for (let j = 0; j < m; j++) out.push({ type: "add", bi: pre + j });
  } else if (n || m) {
    // LCS table, filled from the end so the walk below goes forward.
    const w = m + 1;
    const lcs = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = a[pre + i] === b[pre + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[pre + i] === b[pre + j]) {
        out.push({ type: "same", ai: pre + i, bi: pre + j });
        i++;
        j++;
      } else if (i < n && (j >= m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
        // Removals before additions, like `git diff`.
        out.push({ type: "del", ai: pre + i });
        i++;
      } else {
        out.push({ type: "add", bi: pre + j });
        j++;
      }
    }
  }
  for (let k = 0; k < suf; k++) out.push({ type: "same", ai: a.length - suf + k, bi: b.length - suf + k });
  return out;
}

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  return diffSequences(a, b).map((op) =>
    op.type === "same"
      ? { type: "same", text: a[op.ai], oldNo: op.ai + 1, newNo: op.bi + 1 }
      : op.type === "del"
        ? { type: "del", text: a[op.ai], oldNo: op.ai + 1 }
        : { type: "add", text: b[op.bi], newNo: op.bi + 1 },
  );
}

export function diffStats(lines: DiffLine[]) {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.type === "add") added++;
    else if (l.type === "del") removed++;
  }
  return { added, removed };
}

export type DiffChunk = { type: "lines"; lines: DiffLine[] } | { type: "skip"; count: number };

/** Groups a diff into visible hunks (changes plus `context` lines around them) and collapsed unchanged runs. */
export function diffHunks(lines: DiffLine[], context = 3): DiffChunk[] {
  const keep = new Uint8Array(lines.length);
  lines.forEach((l, i) => {
    if (l.type === "same") return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = 1;
  });
  const chunks: DiffChunk[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const visible = keep[i] === 1;
    while (i < lines.length && (keep[i] === 1) === visible) i++;
    chunks.push(visible ? { type: "lines", lines: lines.slice(start, i) } : { type: "skip", count: i - start });
  }
  return chunks;
}
