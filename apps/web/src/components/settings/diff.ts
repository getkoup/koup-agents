/* A small line diff for prompts, knowledge and rule text. Pure and local: the
 * texts never leave the browser. Inputs past MAX_CELLS fall back to a whole
 * replacement so a very long prompt never freezes the page. */
export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

const MAX_CELLS = 4_000_000;

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  // Trim the shared head and tail first; edits are usually local.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const head = a.slice(0, start).map(text => ({ kind: 'same' as const, text }));
  const tail = a.slice(endA).map(text => ({ kind: 'same' as const, text }));
  const x = a.slice(start, endA), y = b.slice(start, endB);
  let middle: DiffLine[];
  if (x.length * y.length > MAX_CELLS) {
    middle = [...x.map(text => ({ kind: 'del' as const, text })), ...y.map(text => ({ kind: 'add' as const, text }))];
  } else {
    // Longest common subsequence, then walk forwards.
    const w = y.length + 1;
    const lcs = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    middle = [];
    let i = 0, j = 0;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { middle.push({ kind: 'same', text: x[i] }); i++; j++; }
      else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) middle.push({ kind: 'del', text: x[i++] });
      else middle.push({ kind: 'add', text: y[j++] });
    }
    while (i < x.length) middle.push({ kind: 'del', text: x[i++] });
    while (j < y.length) middle.push({ kind: 'add', text: y[j++] });
  }
  return [...head, ...middle, ...tail];
}

export const diffCounts = (lines: DiffLine[]) => ({
  added: lines.filter(l => l.kind === 'add').length,
  removed: lines.filter(l => l.kind === 'del').length,
});

/** Collapse long unchanged runs to `context` lines around each change. */
export type DiffRow = DiffLine | { kind: 'gap'; count: number };
export function withContext(lines: DiffLine[], context = 2): DiffRow[] {
  const keep = lines.map(() => false);
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const rows: DiffRow[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) { rows.push({ kind: 'gap', count: skipped }); skipped = 0; }
      rows.push(l);
    } else skipped++;
  });
  if (skipped) rows.push({ kind: 'gap', count: skipped });
  return rows;
}

/* Learning proposals (build plan 3.2). A prompt payload carries a patch; the
 * server stores the full proposed body. These helpers only preview a patch
 * against the text the page has, and say so when it cannot apply. */
export type BodyPatch = { find?: string; replace: string } | { append: string };

export function applyPatch(body: string, patch: BodyPatch): { ok: true; text: string } | { ok: false; reason: string } {
  if ('append' in patch) return { ok: true, text: body ? `${body.replace(/\s+$/, '')}\n\n${patch.append}` : patch.append };
  if (patch.find === undefined || patch.find === '') return { ok: true, text: patch.replace };
  const at = body.indexOf(patch.find);
  if (at < 0) return { ok: false, reason: 'The text this change replaces is no longer in the current prompt.' };
  return { ok: true, text: body.slice(0, at) + patch.replace + body.slice(at + patch.find.length) };
}
