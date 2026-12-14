// Evidence footers for earlier answers in the context pack (build plan 3.4, W2).
// The rows come from app_private.conversation_turns, which has already dropped
// evidence for hidden turns. Here they are only formatted, never rechecked.

export interface EvidenceRow {
  tool: string;
  args: Record<string, unknown> | null;
  client_id: string | null;
  client_name?: string | null;
  period: Record<string, unknown> | null;
  digest: string;
}

export const EVIDENCE_LINES = 5;
export const EVIDENCE_LINE_MAX = 300;
const SKIP = new Set(['client_id', 'name', 'from', 'to', 'timezone', 'compare', 'period']);

const cut = (text: string, max: number) => (text.length <= max ? text : text.slice(0, max - 1) + '…');
const value = (v: unknown) => cut(typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v) ?? 'null', 80);

export function evidenceLine(e: EvidenceRow): string {
  const args = e.args && typeof e.args === 'object' ? e.args : {};
  const period = e.period && typeof e.period === 'object' ? e.period : {};
  const parts: string[] = [];
  if (e.client_name) parts.push(`client:${JSON.stringify(e.client_name)}`);
  const from = period.from ?? args.from;
  const to = period.to ?? args.to;
  if (from !== undefined && from !== null) parts.push(`from:${value(from)}`);
  if (to !== undefined && to !== null) parts.push(`to:${value(to)}`);
  // The clock the figures were read with, so a fresh read can use the same one.
  const timezone = period.timezone ?? args.timezone, compare = period.compare ?? args.compare;
  if (typeof timezone === 'string') parts.push(`timezone:${value(timezone)}`);
  if (compare && typeof compare === 'object') parts.push(`compare:${value(compare)}`);
  for (const [k, v] of Object.entries(args)) {
    if (SKIP.has(k) || v === undefined || v === null) continue;
    parts.push(`${k}:${value(v)}`);
  }
  const name = typeof args.name === 'string' ? ' ' + args.name : '';
  const digest = String(e.digest ?? '').replace(/\s+/g, ' ').trim();
  return cut(`[evidence] ${e.tool}${name} {${parts.join(', ')}} → ${digest || 'no digest'}`, EVIDENCE_LINE_MAX);
}

/** A fenced footer of at most five lines, or '' when the answer used no recorded evidence. */
export function evidenceFooter(rows: EvidenceRow[] | null | undefined): string {
  if (!rows?.length) return '';
  const lines = rows.length <= EVIDENCE_LINES
    ? rows.map(evidenceLine)
    : [...rows.slice(0, EVIDENCE_LINES - 1).map(evidenceLine),
       `[evidence] ${rows.length - EVIDENCE_LINES + 1} more tool results; call conversation_history for them.`];
  return '```evidence\n' + lines.join('\n') + '\n```';
}
