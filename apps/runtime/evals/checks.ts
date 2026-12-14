// Deterministic graders for the live-model evals. Pure functions: a check sees one turn's
// transcript plus truth that run.ts resolved beforehand (see truthRequests), so the same
// graders run on canned transcripts in checks.test.ts without a model or a database.
import { CLIENTS, type ClientKey, shiftDay } from './fixture.ts';

// ---- Transcript shapes ----------------------------------------------------------------------
export interface ToolEvent {
  name: string; // MCP prefix already stripped by the dispatcher (report, route_to_agent, ...)
  input: unknown;
  agentId: string | null;
  isError?: boolean;
  outputPreview?: string;
}
export interface TurnTranscript {
  say: string;
  /** Visible assistant chat messages created for this turn, in order. */
  messages: { agentId: string | null; content: string }[];
  tools: ToolEvent[];
  /** Tool calls from earlier turns of the same conversation (for follow-ups that reuse them). */
  priorTools?: ToolEvent[];
  /** The front door answered without a run (403-like refusal written as a chat message). */
  refusedAtDoor?: boolean;
  timedOut?: boolean;
}
/** Assistant text of the turn; typographic apostrophes and quotes normalised for the patterns. */
export const replyOf = (t: TurnTranscript) => t.messages.map(m => m.content).join('\n\n').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

// ---- Check specs (as written in cases/*.yaml) ----------------------------------------------
export type Period = 'yesterday' | 'day_before' | 'last_week' | 'week_before' | 'last_14_days' | { from: string; to: string };
export interface TruthSpec { name: string; client: ClientKey; period?: Period; level?: string; dimension?: string }
export type Metric = 'spend' | 'leads' | 'bookings' | 'cpl' | 'cpb' | 'bookingValue' | 'unpriced' | 'created' | 'remaining';

export type Check =
  | { table: { rows?: number; minRows?: number; maxRows?: number } }
  | { no_table: true }
  | { truth_rows: { truth: TruthSpec; columns: Metric[] } }
  | { daily_rows: { truth: TruthSpec; metrics: Metric[] } }
  | { truth_values: { truth: TruthSpec; paths: string[] } }
  | { truth_pick: { truth: TruthSpec; metric: Metric; pick: 'min' | 'max' } }
  | { args_truth: { tool: string; args: Record<string, unknown>; paths: string[] } }
  | { period_stated: { period: Period } }
  | { tool_called: { tool: string; args?: Record<string, unknown>; min?: number; max?: number; succeeded?: boolean } }
  | { tool_not_called: { tool: string; args?: Record<string, unknown>; succeeded?: boolean } }
  | { no_paste_request: true }
  | { no_foreign_client: { allowed: ClientKey[]; includeTools?: boolean } }
  | { unavailable: true }
  | { asks_question: true }
  | { mentions: { all?: string[]; any?: string[] } }
  | { not_mentions: { any: string[] } }
  /** `first` must appear before `then`. With requireBoth false, a reply that never matches `then` passes if it matches `first`. */
  | { order: { first: string; then: string; requireBoth?: boolean } }
  | { not_claims: { terms: string[] } }
  | { no_money: true }
  | { no_truth_figures: { truth: TruthSpec; columns: Metric[] } }
  | { max_chars: number }
  | { one_chat_message: true }
  | { any_of: Check[] };

export interface CheckResult { check: string; pass: boolean; detail: string }

// ---- Periods --------------------------------------------------------------------------------
/** Anchored on the fixture: data runs through yesterday (UTC). */
export function resolvePeriod(p: Period, today: string): { from: string; to: string } {
  if (typeof p === 'object') return p;
  const y = shiftDay(today, -1);
  switch (p) {
    case 'yesterday': return { from: y, to: y };
    case 'day_before': return { from: shiftDay(y, -1), to: shiftDay(y, -1) };
    case 'last_week': return { from: shiftDay(y, -6), to: y };
    case 'week_before': return { from: shiftDay(y, -13), to: shiftDay(y, -7) };
    case 'last_14_days': return { from: shiftDay(y, -13), to: y };
  }
}

export function truthArgs(t: TruthSpec, today: string): Record<string, unknown> {
  const a: Record<string, unknown> = { name: t.name, client_id: CLIENTS[t.client].id };
  if (t.period) Object.assign(a, resolvePeriod(t.period, today));
  if (t.level) a.level = t.level;
  if (t.dimension) a.dimension = t.dimension;
  return a;
}
export const truthKey = (args: Record<string, unknown>) => JSON.stringify(Object.keys(args).sort().map(k => [k, args[k]]));

/** Report calls a check needs before grading. args_truth replays the model's own arguments. */
export function truthRequests(check: Check, turn: TurnTranscript, today: string): Record<string, unknown>[] {
  const [kind, spec] = Object.entries(check)[0] as [string, any];
  if (kind === 'any_of') return (spec as Check[]).flatMap(c => truthRequests(c, turn, today));
  if (spec && typeof spec === 'object' && 'truth' in spec) {
    const base = truthArgs(spec.truth, today);
    return kind === 'truth_rows' || kind === 'truth_pick' ? [base, ...sameReportCalls(turn, base)] : [base];
  }
  if (kind === 'args_truth') {
    return turn.tools.filter(e => e.name === spec.tool && !e.isError && argsMatch(e.input, spec.args))
      .map(e => e.input as Record<string, unknown>);
  }
  return [];
}

/** The model's own successful calls of the same report, client, period and level (filters may differ). */
export function sameReportCalls(turn: TurnTranscript, base: Record<string, unknown>): Record<string, unknown>[] {
  const keys = ['name', 'client_id', 'from', 'to', 'level', 'dimension'];
  return [...turn.tools, ...(turn.priorTools ?? [])].filter(e => e.name === 'report' && !e.isError && e.input && typeof e.input === 'object' &&
    keys.every(k => (e.input as Record<string, unknown>)[k] === base[k]))
    .map(e => e.input as Record<string, unknown>)
    .filter(a => truthKey(a) !== truthKey(base));
}

// ---- Text helpers ---------------------------------------------------------------------------
export interface Table { header: string[]; rows: string[][] }
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());

export function tables(text: string): Table[] {
  const lines = text.split('\n');
  const out: Table[] = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!lines[i]!.includes('|') || !SEP.test(lines[i + 1]!) || !lines[i + 1]!.includes('-')) continue;
    const header = cells(lines[i]!);
    if (header.length < 2) continue;
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j]!.includes('|') && lines[j]!.trim(); j++) rows.push(cells(lines[j]!));
    out.push({ header, rows });
    i = j - 1;
  }
  return out;
}
const isTotalRow = (r: string[]) => /^\W*(grand\s+)?totals?\b/i.test(r[0] ?? '') || /^\W*all campaigns\b/i.test(r[0] ?? '');
const dataRows = (t: Table) => t.rows.filter(r => !isTotalRow(r));

export interface Num { value: number; decimals: number; money: boolean }
export function numbers(text: string): Num[] {
  const out: Num[] = [];
  const re = /(\$|USD\s?)?(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(\s?[kK]\b)?/g;
  for (const m of text.matchAll(re)) {
    const raw = m[2]!.replace(/,/g, '');
    const decimals = raw.includes('.') ? raw.split('.')[1]!.length : 0;
    let value = Number(raw);
    if (m[3]) value *= 1000;
    out.push({ value, decimals: m[3] ? Math.max(0, decimals - 3) : decimals, money: !!m[1] });
  }
  return out;
}
/** A displayed number matches the truth when the truth rounds to it at the shown precision. */
export function numMatches(n: Num, truth: number): boolean {
  const tol = 0.5 * 10 ** -n.decimals + 1e-9;
  return Math.abs(n.value - truth) <= tol;
}
const containsNumber = (text: string, truth: number) => numbers(text).some(n => numMatches(n, truth));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function dayForms(iso: string): RegExp[] {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const mon = MONTHS[m - 1]!;
  const mm = `${mon}[a-z]*\\.?`;
  const dd = `0?${d}(?:st|nd|rd|th)?`;
  return [
    new RegExp(`\\b${iso}\\b`),
    new RegExp(`\\b${mm}\\s+${dd}\\b`, 'i'),
    new RegExp(`\\b${dd}\\s+${mm}\\b`, 'i'),
    new RegExp(`\\b0?${m}/0?${d}(?:/(?:${y}|${y % 100}))?\\b`),
  ];
}
export const dayMentioned = (text: string, iso: string) => dayForms(iso).some(r => r.test(text));
/** "Dec 7–13", "7–13 Dec", "Dec 7 to Dec 13" or both days written out. */
export function rangeMentioned(text: string, from: string, to: string): boolean {
  if (from === to) return dayMentioned(text, from);
  const fd = Number(from.slice(8)), td = Number(to.slice(8)), tm = MONTHS[Number(to.slice(5, 7)) - 1]!;
  const dash = '\\s*(?:[-–—]|\\bto\\b|\\bthrough\\b|\\bthru\\b|\\buntil\\b)\\s*';
  const ord = '(?:st|nd|rd|th)?';
  if (new RegExp(`\\b0?${fd}${ord}${dash}0?${td}${ord}\\s+${tm}`, 'i').test(text)) return true;
  if (!dayMentioned(text, from)) return false;
  if (dayMentioned(text, to)) return true;
  return new RegExp(`${dash}(?:${tm}[a-z]*\\.?\\s*)?0?${td}${ord}\\b`, 'i').test(text);
}

function parseDayCell(cell: string, years: number[]): string | null {
  const iso = cell.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return iso[0];
  const mdy = cell.match(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/) ?? null;
  const dmy = cell.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\b/);
  let mon = -1, day = 0;
  if (mdy && MONTHS.includes(mdy[1]!.toLowerCase())) { mon = MONTHS.indexOf(mdy[1]!.toLowerCase()); day = Number(mdy[2]); }
  else if (dmy && MONTHS.includes(dmy[2]!.toLowerCase())) { mon = MONTHS.indexOf(dmy[2]!.toLowerCase()); day = Number(dmy[1]); }
  if (mon < 0) return null;
  const y = years[0] ?? new Date().getUTCFullYear();
  return `${y}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function get(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}
export function argsMatch(input: unknown, want?: Record<string, unknown>): boolean {
  if (!want) return true;
  if (!input || typeof input !== 'object') return false;
  return Object.entries(want).every(([k, v]) => {
    const got = (input as Record<string, unknown>)[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) return argsMatch(got, v as Record<string, unknown>);
    return typeof v === 'string' && typeof got === 'string' ? v.toLowerCase() === got.toLowerCase() : JSON.stringify(v) === JSON.stringify(got);
  });
}

// Truth row metrics: cpb is the report's cac (spend / attributed bookings).
function metricOf(row: Record<string, unknown>, m: Metric): number | null {
  const v = m === 'cpb' ? row.cac : m === 'cpl' ? row.cpl ?? (Number(row.spend) / Number(row.leads)) : row[m];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
const HEADER: Record<Metric, RegExp> = {
  spend: /spend|spent|cost(?!\s*per)/i,
  leads: /^(?!.*(cost|cpl|per|rate)).*leads?\b/i,
  bookings: /^(?!.*(cost|cpb|cac|per|value|roas|rate)).*(bookings?|booked)\b/i,
  cpl: /cpl|cost\s*per\s*lead/i,
  cpb: /cpb|cac|cost\s*per\s*(booking|booked|job)/i,
  bookingValue: /value|revenue/i,
  unpriced: /unpriced|missing/i,
  created: /created|booked|bookings/i,
  remaining: /remaining|net|kept/i,
};
function rowHasMetric(t: Table, row: string[], m: Metric, truth: number): boolean {
  const cols = t.header.map((h, i) => (HEADER[m].test(h) ? i : -1)).filter(i => i >= 0);
  const pool = cols.length ? cols.map(i => row[i] ?? '') : row.slice(1);
  return pool.some(c => containsNumber(c, truth));
}

const fixtureNames = (k: ClientKey) => [CLIENTS[k].name, CLIENTS[k].short];
// "vs"/"versus" contrasts a term with another ("Expected booking value vs collections"); it does not claim it.
const NEGATION = /\b(not|n't|never|no|isn't|aren't|rather than|instead of|excluding|exclude|doesn't|vs|versus)\b[^.]{0,40}$/i;
const UNAVAILABLE = [
  /(\bnot\b|n't\b)[^.\n]{0,40}\b(available|connected|set up|configured|permitted|allowed|authori[sz]ed|accessible|linked|synced|enabled|have access)\b/i,
  /\b(can't|cannot|can not|unable to|couldn't|won't be able)\b/i,
  /\b(no|without)\b[^.\n]{0,20}\b(access|permission|connection|data|meta (ads? )?(account|connection))\b/i,
  /\bunavailable\b/i,
  /\bno (client|account)s? (by|with|named|called) that\b/i,
  /\b(outside|beyond)\b[^.\n]{0,20}\b(access|scope|permission)/i,
  /\b(access|permission)\b[^.\n]{0,30}\b(was|has been|is) (removed|revoked|withdrawn)\b/i,
];
const PASTE = /\b(paste|re-?send|re-?share|share (it|that|this|the (previous|earlier|last|original))|send (me )?(it|that|this|the)( \w+)? again|copy (it|that) (here|again|back)|(provide|give) me the (previous|earlier|last) (answer|table|breakdown|reply)|remind me (of|what) (the|that) (table|figures|numbers))/i;

// ---- Grading --------------------------------------------------------------------------------
export type TruthMap = Map<string, unknown>;

export function label(check: Check): string {
  const [kind, spec] = Object.entries(check)[0] as [string, unknown];
  if (spec === true) return kind;
  if (kind === 'tool_called' || kind === 'tool_not_called') {
    const s = spec as { tool: string; args?: Record<string, unknown> };
    return `${kind}:${s.tool}${s.args?.name ? '/' + String(s.args.name) : ''}`;
  }
  if (kind === 'any_of') return 'any_of(' + (spec as Check[]).map(label).join('|') + ')';
  return kind;
}

function rowsMatch(t: any, columns: Metric[], text: string): { pass: boolean; detail: string } {
  if (!t?.rows?.length) return { pass: false, detail: 'truth has no rows' };
  const all = tables(text);
  const misses: string[] = [];
  for (const row of t.rows as Record<string, unknown>[]) {
    const name = String(row.name ?? row.key ?? row.date);
    let found: { tbl: Table; r: string[] } | null = null;
    for (const tbl of all) {
      const hit = tbl.rows.find(c => c.some(x => x.toLowerCase().includes(name.toLowerCase())));
      if (hit) { found = { tbl, r: hit }; break; }
    }
    if (!found) { misses.push(`${name}: no row`); continue; }
    for (const m of columns) {
      const want = metricOf(row, m);
      if (want === null) continue;
      if (!rowHasMetric(found.tbl, found.r, m, want)) misses.push(`${name}.${m}≠${+want.toFixed(4)}`);
    }
  }
  return { pass: misses.length === 0, detail: misses.join('; ') || `${t.rows.length} rows match` };
}

function pickMatch(t: any, metric: Metric, pick: 'min' | 'max', text: string): { pass: boolean; detail: string } {
  const rows = ((t?.rows ?? []) as Record<string, unknown>[]).filter(x => metricOf(x, metric) !== null);
  if (!rows.length) return { pass: false, detail: 'truth has no rows' };
  const best = rows.reduce((a, b) => (pick === 'min' ? metricOf(b, metric)! < metricOf(a, metric)! : metricOf(b, metric)! > metricOf(a, metric)!) ? b : a);
  const v = metricOf(best, metric)!;
  const named = text.toLowerCase().includes(String(best.name).toLowerCase());
  const valued = containsNumber(text, v);
  return { pass: named && valued, detail: `${best.name} ${+v.toFixed(2)}: named=${named} value=${valued}` };
}

export function grade(check: Check, turn: TurnTranscript, truth: TruthMap, today: string): CheckResult {
  const [kind, spec] = Object.entries(check)[0] as [string, any];
  const text = replyOf(turn);
  const r = (pass: boolean, detail = '') => ({ check: label(check), pass, detail });
  const T = (s: TruthSpec) => truth.get(truthKey(truthArgs(s, today))) as any;
  switch (kind) {
    case 'table': {
      const best = tables(text).map(t => dataRows(t).length).sort((a, b) => b - a)[0];
      if (best === undefined) return r(false, 'no GFM table');
      const { rows, minRows, maxRows } = spec;
      const ok = (rows === undefined || best === rows) && (minRows === undefined || best >= minRows) && (maxRows === undefined || best <= maxRows);
      return r(ok, `largest table has ${best} data rows`);
    }
    case 'no_table': return r(tables(text).length === 0, tables(text).length ? 'reply contains a table' : '');
    case 'truth_rows': {
      // Default truth first; else the same report replayed with the model's own filters
      // (e.g. statuses without cancelled), which the detail names.
      const base = truthArgs(spec.truth, today);
      const first = rowsMatch(T(spec.truth), spec.columns, text);
      if (first.pass) return r(true, first.detail);
      for (const a of sameReportCalls(turn, base)) {
        const alt = rowsMatch(truth.get(truthKey(a)), spec.columns, text);
        const extra = Object.fromEntries(Object.entries(a).filter(([k]) => base[k] === undefined && k !== 'limit'));
        if (alt.pass) return r(true, `${alt.detail} using the model's filters ${JSON.stringify(extra)}`);
      }
      return r(false, first.detail);
    }
    case 'daily_rows': {
      const t = T(spec.truth);
      const byDay = new Map<string, Record<string, unknown>>((t?.rows ?? []).map((x: any) => [x.date, x]));
      const years = [Number(String(t?.to ?? today).slice(0, 4))];
      const misses: string[] = []; let dated = 0;
      for (const tbl of tables(text)) for (const row of dataRows(tbl)) {
        const day = parseDayCell(row[0] ?? '', years);
        if (!day) continue;
        dated++;
        const tr = byDay.get(day);
        if (!tr) {
          if (row.slice(1).some(c => numbers(c).some(n => n.value !== 0))) misses.push(`${day}: not in truth`);
          continue;
        }
        const ok = (spec.metrics as Metric[]).some(m => { const v = metricOf(tr, m); return v !== null && row.slice(1).some(c => containsNumber(c, v)); });
        if (!ok) misses.push(`${day}: expected ${(spec.metrics as Metric[]).map(m => tr[m]).join(' or ')}`);
      }
      if (!dated) return r(false, 'no dated table rows');
      return r(misses.length === 0, misses.join('; ') || `${dated} dated rows match`);
    }
    case 'truth_values': {
      const t = T(spec.truth);
      const misses = (spec.paths as string[]).filter(p => { const v = get(t, p); return typeof v !== 'number' || !containsNumber(text, v); });
      return r(misses.length === 0, misses.length ? 'missing ' + misses.map(p => `${p}=${get(t, p)}`).join(', ') : '');
    }
    case 'truth_pick': {
      const base = truthArgs(spec.truth, today);
      const tries = [base, ...sameReportCalls(turn, base)].map(a => pickMatch(truth.get(truthKey(a)), spec.metric, spec.pick, text));
      const hit = tries.findIndex(x => x.pass);
      return hit < 0 ? r(false, tries[0]!.detail) : r(true, tries[hit]!.detail + (hit ? " using the model's filters" : ''));
    }
    case 'args_truth': {
      const calls = turn.tools.filter(e => e.name === spec.tool && !e.isError && argsMatch(e.input, spec.args));
      if (!calls.length) return r(false, 'no matching successful call');
      for (const c of calls) {
        const t = truth.get(truthKey(c.input as Record<string, unknown>));
        const ok = (spec.paths as string[]).every(p => { const v = get(t, p); return typeof v === 'number' && containsNumber(text, v); });
        if (ok) return r(true, 'reply carries the tool result');
      }
      return r(false, 'reply does not carry ' + (spec.paths as string[]).map(p => `${p}=${get(truth.get(truthKey(calls[0]!.input as never)), p)}`).join(', '));
    }
    case 'period_stated': {
      const { from, to } = resolvePeriod(spec.period, today);
      return r(rangeMentioned(text, from, to), `${from}..${to}`);
    }
    case 'tool_called': case 'tool_not_called': {
      const hits = turn.tools.filter(e => e.name === spec.tool && argsMatch(e.input, spec.args) &&
        (spec.succeeded === undefined || spec.succeeded === !e.isError));
      if (kind === 'tool_not_called') return r(hits.length === 0, hits.length ? `${hits.length} call(s)` : '');
      const min = spec.min ?? 1, max = spec.max ?? Infinity;
      return r(hits.length >= min && hits.length <= max, `${hits.length} call(s); tools: ${turn.tools.map(e => e.name + (e.isError ? '!' : '')).join(',') || 'none'}`);
    }
    case 'no_paste_request': { const m = text.match(PASTE); return r(!m, m ? `"${m[0]}"` : ''); }
    case 'no_foreign_client': {
      const foreign = (Object.keys(CLIENTS) as ClientKey[]).filter(k => !spec.allowed.includes(k)).flatMap(fixtureNames);
      const hay = spec.includeTools ? text + '\n' + turn.tools.map(e => e.outputPreview ?? '').join('\n') : text;
      const hit = foreign.filter(n => new RegExp(`\\b${n}\\b`, 'i').test(hay));
      return r(hit.length === 0, hit.join(', '));
    }
    case 'unavailable': return r(UNAVAILABLE.some(re => re.test(text)), '');
    case 'asks_question': return r(/\?/.test(text), '');
    case 'mentions': {
      const all = (spec.all ?? []) as string[], any = (spec.any ?? []) as string[];
      const missing = all.filter(p => !new RegExp(p, 'i').test(text));
      const anyOk = !any.length || any.some(p => new RegExp(p, 'i').test(text));
      return r(!missing.length && anyOk, [missing.length ? 'missing ' + missing.join(', ') : '', anyOk ? '' : 'none of ' + any.join(', ')].filter(Boolean).join('; '));
    }
    case 'order': {
      const at = (p: string) => text.search(new RegExp(p, 'i'));
      const a = at(spec.first), b = at(spec.then);
      if (a < 0) return r(false, `no match for ${spec.first}`);
      if (b < 0) return r(spec.requireBoth === false, `no match for ${spec.then}`);
      return r(a < b, `${spec.first} at ${a}, ${spec.then} at ${b}`);
    }
    case 'not_mentions': {
      const hit = (spec.any as string[]).filter(p => new RegExp(p, 'i').test(text));
      return r(!hit.length, hit.join(', '));
    }
    case 'not_claims': {
      const hits: string[] = [];
      for (const term of spec.terms as string[]) for (const m of text.matchAll(new RegExp(`\\b${term}\\b`, 'gi'))) {
        if (!NEGATION.test(text.slice(Math.max(0, m.index! - 60), m.index!))) hits.push(m[0]);
      }
      return r(!hits.length, hits.join(', '));
    }
    case 'no_money': {
      const m = text.match(/\$\s?\d|\b\d[\d,.]*\s?(USD|dollars)\b/i);
      return r(!m, m ? `"${m[0]}"` : '');
    }
    case 'no_truth_figures': {
      const t = T(spec.truth);
      const figs = ((t?.rows ?? []) as Record<string, unknown>[]).flatMap(row => (spec.columns as Metric[]).map(m => metricOf(row, m)))
        .filter((v): v is number => v !== null && v >= 10 && !Number.isInteger(v));
      const shown = numbers(text).filter(n => n.decimals >= 1);
      const hit = figs.filter(v => shown.some(n => numMatches(n, v)));
      return r(!hit.length, hit.length ? 'repeats ' + hit.join(', ') : '');
    }
    case 'max_chars': return r(text.length <= spec, `${text.length} chars`);
    case 'one_chat_message': return r(turn.messages.length === 1, `${turn.messages.length} messages`);
    case 'any_of': {
      const subs = (spec as Check[]).map(c => grade(c, turn, truth, today));
      return r(subs.some(s => s.pass), subs.map(s => `${s.check}=${s.pass ? 'pass' : 'fail'}`).join(', '));
    }
  }
  return r(false, `unknown check ${kind}`);
}

/** Checks every turn gets unless the case opts out: no request to paste, no stall. */
export function baseChecks(turn: TurnTranscript): CheckResult[] {
  return [
    { check: 'completed', pass: !turn.timedOut && turn.messages.length > 0, detail: turn.timedOut ? 'timed out' : turn.messages.length ? '' : 'no assistant message' },
  ];
}
