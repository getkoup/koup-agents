import type { ErrorCode } from '@koup-agents/contracts';

export type Row = Record<string, any>;

// route_to_agent may omit client_id while carrying the exact parent scope.
// A missing scope is unconstrained, so it cannot match a captured client set.
export function matchesClientScope(card: Row, expected: string[] | null) {
  if (expected == null || card.client_scope == null) {
    return expected === null && card.client_scope === null && card.client_id == null;
  }
  const clients = new Set(expected);
  const actual = new Set<string>(card.client_scope);
  return (card.client_id == null || (clients.size === 1 && clients.has(card.client_id))) &&
    clients.size === actual.size && [...clients].every(id => actual.has(id));
}

const STATUS: Record<ErrorCode, number> = {
  invalid: 400, unauthenticated: 401, forbidden: 403, not_found: 404, conflict: 409, kill_switch: 423, internal: 500,
};

export class HttpError extends Error {
  constructor(public code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
  get status(): number { return STATUS[this.code]; }
}

export const bad = (m: string) => new HttpError('invalid', m);
export const forbidden = (m = 'Not allowed.') => new HttpError('forbidden', m);
export const notFound = (m = 'Not found.') => new HttpError('not_found', m);
export const conflict = (m: string) => new HttpError('conflict', m);

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s);

export const iso = (d: unknown): string | null => (d == null ? null : d instanceof Date ? d.toISOString() : new Date(String(d)).toISOString());
export const isoReq = (d: unknown): string => iso(d) ?? new Date(0).toISOString();

export const DENY_CLIENT = 'No client by that name in your accounts.';

/** Scrub run tokens from any text before it is stored or streamed. */
export function scrub(text: string): string {
  return text.replace(/kat_[A-Za-z0-9_-]{20,}/g, 'kat_[redacted]');
}
export function scrubDeep<T>(v: T): T {
  if (typeof v === 'string') return scrub(v) as unknown as T;
  if (Array.isArray(v)) return v.map(scrubDeep) as unknown as T;
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubDeep(x);
    return o as T;
  }
  return v;
}

/** Calendar date (YYYY-MM-DD) of an instant in a timezone. */
export function dateInTz(tz: string, at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function log(scope: string, msg: string, extra?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} [${scope}] ${msg}${extra ? ' ' + scrub(JSON.stringify(extra)) : ''}`;
  console.log(line);
}
