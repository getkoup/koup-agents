// Known coverage gaps in an otherwise normal result (plan 3.2, W5). Reports
// already compute these statuses; this only restates them as gaps[] so the
// agent can say what is missing, why and what would fix it. It never changes
// a figure, and adds nothing when the result is complete.
import type { Because, Gap } from '@koup-agents/contracts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const PRICING: Record<string, [Because, string] | undefined> = {
  unavailable: ['NO_COVERAGE', 'Booking counts are unavailable, so booking value is unknown.'],
  unpriced: ['PARTIAL', 'No booking has a structured price. Booking value is unknown, not $0.'],
  partial: ['PARTIAL', 'Some bookings have no structured price. Booking value is a priced subtotal only.'],
};

const SQUARE: Record<string, Because | undefined> = {
  disabled: 'NOT_CONNECTED', disabled_connections: 'NOT_CONNECTED', unassigned: 'NOT_CONNECTED',
  source_access_required: 'NO_COVERAGE', source_schema_unavailable: 'NO_COVERAGE', invalid_location_timezone: 'NO_COVERAGE',
  partial: 'PARTIAL',
};

const CALCULATION: Record<string, [Because, string] | undefined> = {
  partial: ['PARTIAL', 'The calculation used only part of its inputs. Treat the value as partial.'],
  unpriced: ['PARTIAL', 'No booking in the calculation has a structured price. The value is unknown, not 0.'],
  unavailable: ['NO_COVERAGE', 'The inputs this calculation needs are not available for the period.'],
};

function pricing(gaps: Gap[], value: unknown, field: string) {
  if (!isObj(value) || typeof value.status !== 'string') return;
  const hit = PRICING[value.status];
  if (hit) gaps.push({ code: hit[0], message: hit[1], field });
}

function connections(gaps: Gap[], value: unknown, field: string) {
  if (!isObj(value)) return;
  if (value.metaComplete === false) gaps.push({ code: 'NOT_CONNECTED', field: field + '.metaComplete',
    message: 'The Meta connection is missing or incomplete. Spend and reported leads may be missing.' });
  if (value.ghlComplete === false) gaps.push({ code: 'NOT_CONNECTED', field: field + '.ghlComplete',
    message: 'The GHL connection is missing or incomplete. Bookings are unavailable.' });
}

function square(gaps: Gap[], value: unknown, field?: string) {
  if (!isObj(value) || typeof value.status !== 'string') return;
  const code = SQUARE[value.status];
  if (code) gaps.push({ code, message: typeof value.warning === 'string' ? value.warning : 'Square coverage is incomplete.',
    ...(field ? { field } : {}) });
}

/** Gaps for one report or describe_data result. `report` is the report name, if any. */
export function resultGaps(result: unknown, report?: string): Gap[] {
  if (!isObj(result)) return [];
  const gaps: Gap[] = [];
  pricing(gaps, result.pricing, 'pricing');
  if (isObj(result.pricing)) {
    pricing(gaps, result.pricing.dm, 'pricing.dm');
    pricing(gaps, result.pricing.unmatched, 'pricing.unmatched');
  }
  connections(gaps, result.sources, 'sources');
  connections(gaps, result.coverage, 'coverage');
  if (report === 'square_payments') square(gaps, result);
  square(gaps, result.square, 'square');
  if (isObj(result.coverage)) square(gaps, result.coverage.square, 'coverage.square');
  // client_summary: observed booking days.
  if (isObj(result.bookings) && result.bookings.coverage === 'partial') gaps.push({ code: 'PARTIAL', field: 'bookings',
    message: 'Some days in the period have no observed bookings. The booking figure is a subtotal of observed days only.' });
  if (isObj(result.bookings) && result.bookings.coverage === 'unknown') gaps.push({ code: 'NO_COVERAGE', field: 'bookings',
    message: 'No day in the period has observed bookings. The booking figure is unknown, not zero.' });
  // performance_review: sections that could not be produced.
  for (const section of ['bookings', 'meta', 'sales']) {
    const s = result[section];
    if (isObj(s) && s.available === false) gaps.push({ code: 'NOT_CONNECTED', field: section,
      message: typeof s.reason === 'string' ? s.reason : `The ${section} section is unavailable.` });
  }
  if (report === 'calculation' && typeof result.status === 'string') {
    const hit = CALCULATION[result.status];
    if (hit) gaps.push({ code: hit[0], message: hit[1], field: 'value' });
  }
  // One gap per field and code.
  const seen = new Set<string>();
  return gaps.filter(g => { const k = g.code + ':' + (g.field ?? ''); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Trailing keys whose position other code and tests pin (rows and the money
// definitions stay last). gaps goes just before them, after the figures.
const TRAILING = new Set(['pricing', 'basis', 'definitions', 'rows']);

/** Adds gaps[] only when there is one, so complete results are unchanged. */
export function withGaps<T>(result: T, report?: string): T {
  const gaps = resultGaps(result, report);
  if (!gaps.length || !isObj(result) || 'gaps' in result) return result;
  const keys = Object.keys(result);
  let tail = keys.length;
  while (tail > 0 && TRAILING.has(keys[tail - 1]!)) tail--;
  const out: Obj = {};
  keys.forEach((k, i) => { if (i === tail) out.gaps = gaps; out[k] = result[k]; });
  if (tail === keys.length) out.gaps = gaps;
  return out as T;
}
