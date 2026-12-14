// Answer evidence (build plan 3.1, 3.4). Owner: W2.
//
// After each successful data tool call, runTool records one app.answer_evidence
// row through app_mcp.record_evidence (53_context.sql), in the same
// transaction as the call. The row holds the arguments, the resolved period and
// a short digest of the result. The digest carries counts, totals, a few top
// rows and the period. It never carries contact names, contact details,
// message text or other free text: only numbers, booleans and string values
// under an allowlist of non-personal keys (campaign and ad names, levels,
// statuses, sources, dates and the like).
import { EVIDENCE_DIGEST_MAX } from '@koup-agents/contracts';
import { callFn, type Tx } from './db';

/** Data tools whose successful results are evidence for an answer. */
export const EVIDENCE_TOOLS: ReadonlySet<string> = new Set(['report', 'booking_counts', 'query_data']);

const ARGS_MAX = 2_000;
const TOP_ROWS = 3;
const MAX_FIELDS = 24;

// Personal or free-text keys are never copied, even when their value is a number.
const DENY = /contact|email|phone|mobile|address|message|body|text|note|comment|reply|snippet|preview|first_?name|last_?name|full_?name|customer|person|owner|assignee|user|instructions|basis|warning|reason|sql|query/i;
// String values are copied only under these keys.
const ALLOW_STRING = /^(campaign|campaign_?name|ad_?set|ad_?set_?name|ad|ad_?name|level|status|statuses|source|service|stage|task_?stage|dimension|day|date|week|month|from|to|timezone|currency|metric|label|platform|channel|entity|variation|offer|key|view|kind|figure|period|available)$/i;
// A bare "name" is an entity name only in reports whose rows are campaigns, ad sets, ads or creatives.
const NAMED_ROW_REPORTS = new Set(['ad_breakdown', 'creative_performance', 'creative_uploads', 'calculation']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function stringAllowed(key: string, value: string, namedRows: boolean): boolean {
  if (DENY.test(key) || UUID.test(value) || value.length > 80) return false;
  return ALLOW_STRING.test(key) || (namedRows && key === 'name');
}

function fmtNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** key=value pairs of one object: numbers, booleans, nulls and allowlisted strings; one level of nesting. */
function fields(o: Obj, namedRows: boolean, prefix = '', depth = 0): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (out.length >= MAX_FIELDS) break;
    if (DENY.test(k) || /(^|_)ids?$|Id$/.test(k)) continue;
    const key = prefix + k;
    if (typeof v === 'number') out.push(`${key}=${fmtNumber(v)}`);
    else if (typeof v === 'boolean') out.push(`${key}=${v}`);
    else if (v === null) out.push(`${key}=unknown`);
    else if (typeof v === 'string') { if (stringAllowed(k, v, namedRows)) out.push(`${key}=${v}`); }
    else if (Array.isArray(v)) {
      if (v.every(x => typeof x === 'string') && ALLOW_STRING.test(k) && v.length <= 8) out.push(`${key}=${v.filter(x => stringAllowed(k, x as string, false)).join('|')}`);
      else if (depth === 0) out.push(`${key}: ${v.length} rows`);
    } else if (isObj(v) && depth === 0) out.push(...fields(v, namedRows, key + '.', 1));
  }
  return out;
}

/**
 * A compact summary of a data tool result, at most EVIDENCE_DIGEST_MAX characters.
 * Top-level scalars and totals first, then the size and first rows of each list.
 */
export function evidenceDigest(tool: string, args: Obj, result: unknown): string {
  try {
    if (!isObj(result)) return Array.isArray(result) ? `${result.length} rows` : 'result';
    const reportName = tool === 'report' ? String(args.name ?? '') : tool;
    const namedRows = NAMED_ROW_REPORTS.has(reportName);
    const head = fields(Object.fromEntries(Object.entries(result).filter(([, v]) => !Array.isArray(v))), false);
    const lists: string[] = [];
    for (const [k, v] of Object.entries(result)) {
      if (!Array.isArray(v) || DENY.test(k)) continue;
      const rows = v.filter(isObj).slice(0, TOP_ROWS).map(r => '{' + fields(r, namedRows, '', 1).slice(0, 10).join(', ') + '}');
      lists.push(`${k}: ${v.length} rows${rows.length ? ' ' + rows.join(' ') : ''}`);
    }
    const text = [...head, ...lists].join('; ');
    return text.length > EVIDENCE_DIGEST_MAX ? text.slice(0, EVIDENCE_DIGEST_MAX - 1) + '…' : text || 'empty result';
  } catch {
    return 'digest unavailable';
  }
}

/** The period a result resolved: its own from/to/timezone/compare headers, else the arguments. */
export function evidencePeriod(args: Obj, result: unknown): Obj | null {
  const r = isObj(result) ? result : {};
  const from = typeof r.from === 'string' ? r.from : typeof args.from === 'string' ? args.from : null;
  const to = typeof r.to === 'string' ? r.to : typeof args.to === 'string' ? args.to : from;
  if (!from || !to) return null;
  const timezone = typeof r.timezone === 'string' ? r.timezone : typeof args.timezone === 'string' ? args.timezone : null;
  const c = isObj(r.compare) ? r.compare : isObj(args.compare) ? args.compare : null;
  const compare = c && typeof c.from === 'string' && typeof c.to === 'string' ? { from: c.from, to: c.to }
    : typeof args.compare === 'string' ? args.compare : undefined;
  return { from, to, timezone, ...(compare ? { compare } : {}) };
}

function isUnavailable(result: unknown): boolean {
  return isObj(result) && (result.status === 'unavailable' || 'error' in result);
}

/**
 * The evidence hook in runTool. Only successful results of data tools are recorded. A failed write
 * fails the tool call: an answer must never carry figures the access recheck cannot see.
 */
export async function recordEvidence(tx: Tx, tool: string, args: Obj, result: unknown): Promise<void> {
  if (!EVIDENCE_TOOLS.has(tool) || isUnavailable(result)) return;
  let stored: Obj = args;
  if (JSON.stringify(args).length > ARGS_MAX) {
    // query_data filters can be long; keep the identifying keys only, and the
    // client_id filter that names the client (record_evidence reads it).
    const { client_id, name, view, from, to, timezone, level, entity, dimension } = args;
    const clientFilter = Array.isArray(args.filters)
      ? args.filters.filter(f => isObj(f) && f.column === 'client_id' && f.op === 'eq').slice(0, 1) : [];
    stored = Object.fromEntries(Object.entries({ client_id, name, view, from, to, timezone, level, entity, dimension,
      filters: clientFilter.length ? clientFilter : undefined, truncated: true })
      .filter(([, v]) => v !== undefined));
  }
  await callFn(tx, 'record_evidence', { tool, args: stored, period: evidencePeriod(args, result), digest: evidenceDigest(tool, args, result) });
}
