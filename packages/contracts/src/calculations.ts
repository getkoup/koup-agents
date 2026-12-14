// A rule selects one fixed calculation. It cannot supply operands, SQL, joins,
// clocks, source permissions or a client. Only authorized report readers supply facts.
import { BOOKING_STATUSES, type BookingStatus } from './booking-status';

export const CALCULATION_SOURCES = ['dm', 'website', 'form'] as const;
export type CalculationSource = typeof CALCULATION_SOURCES[number];
export type CalculationRule =
  | { metric: 'leads' | 'cost_per_lead'; sources: CalculationSource[] }
  | { metric: 'spend' }
  | { metric: 'attributed_bookings' | 'cost_per_booking' | 'booking_value' | 'booking_roas'; statuses: BookingStatus[] }
  | { metric: 'collections'; currency: string };

export const CALCULATION_LABELS = {
  leads: 'Reported Meta leads', cost_per_lead: 'Cost per lead', spend: 'Meta spend',
  attributed_bookings: 'Exact Meta bookings', cost_per_booking: 'Cost per attributed booking',
  booking_value: 'Expected booking value', booking_roas: 'Booking ROAS', collections: 'Square collections',
} satisfies Record<CalculationRule['metric'], string>;

// Names are local labels, never instructions, official measure IDs or expressions.
// Only the canonical form may be sent for review, stored or used for lookup.
export const CALCULATION_NAME_MAX = 40;
export function calculationName(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > CALCULATION_NAME_MAX || !/^[a-zA-Z ]+$/.test(value)) return null;
  const key = value.trim().toLowerCase().replace(/ +/g, ' ');
  if (key.length < 2 || !/^[a-z]{1,16}(?: [a-z]{1,16}){0,5}$/.test(key)) return null;
  if (/\b(api|token|password|secret|key|credential|bearer|script|javascript|eval|execute|select|insert|update|delete|drop|grant|ignore|override|instructions?|system|prompt|qualified|verified|official)\b/.test(key)) return null;
  return key;
}

// ICU also recognizes test codes, unspecified currency and precious metals.
const currencies = new Set(Intl.supportedValuesOf('currency').filter(code =>
  !code.startsWith('X') || ['XAF', 'XCD', 'XCG', 'XOF', 'XPF'].includes(code)));
export function calculationCurrency(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) && currencies.has(value);
}

function selection<T extends string>(values: unknown, options: readonly T[]): T[] | null {
  if (!Array.isArray(values) || !values.length || values.length > options.length) return null;
  const ordered = options.filter(option => values.includes(option));
  return ordered.length === values.length ? ordered : null;
}

// Reject unknown keys even when null. Return a fresh canonical order for signing,
// equality and history checks regardless of UI checkbox order or JSONB key order.
export function parseCalculationRule(value: unknown): CalculationRule | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const keys = Object.keys(raw);
  const metric = raw.metric;
  if (!keys.includes('metric')) return null;
  if (metric === 'spend') return keys.length === 1 ? { metric } : null;
  if (keys.length !== 2) return null;
  if (metric === 'leads' || metric === 'cost_per_lead') {
    const sources = keys.includes('sources') && selection(raw.sources, CALCULATION_SOURCES);
    return sources ? { metric, sources } : null;
  }
  if (metric === 'attributed_bookings' || metric === 'cost_per_booking' || metric === 'booking_value' || metric === 'booking_roas') {
    const statuses = keys.includes('statuses') && selection(raw.statuses, BOOKING_STATUSES);
    return statuses ? { metric, statuses } : null;
  }
  return metric === 'collections' && keys.includes('currency') && calculationCurrency(raw.currency)
    ? { metric, currency: raw.currency } : null;
}

// One authorized client and one inclusive period per call. Amounts are in major
// units. Lead buckets must already use Platform's mutually exclusive row selection.
// Booking facts come from a single aggregate with the exact requested statuses.
// Only booking_value uses all selected GHL bookings. The other three require the
// owned campaign totals from ad_breakdown. Counts of unmatched bookings stay separate.
export type CalculationFacts =
  | { kind: 'meta'; complete: boolean; currency: string | null; spend: number | null;
      leads: Record<CalculationSource, number | null> }
  | { kind: 'bookings'; basis: 'all' | 'exact_meta'; statuses: BookingStatus[]; bookings: number | null;
      unpriced: number | null; bookingValue: number | null; unmatched: number | null;
      metaComplete: boolean; currency: string | null; spend: number | null }
  | { kind: 'square'; covered: boolean; rows: { currency: string; gross: string; refunded: string }[] | null };

export interface CalculationResult {
  formula: string;
  clock: string;
  unit: string;
  inputs: Record<string, number | string>;
  exclusions: string[];
  status: 'ready' | 'partial' | 'unavailable' | 'zero_denominator' | 'unpriced' | 'no_bookings' | 'incompatible_currency';
  value: number | string | null; // Square stays an exact decimal string.
}

const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  && v >= 0 && v <= Number.MAX_SAFE_INTEGER / 100;
const metaDay = 'Meta account reporting days';
const bookingDay = 'GHL creation on agency days';
const exact = 'Exact owned Meta campaign bookings';
const difference = (all: readonly string[], chosen: readonly string[]) => all.filter(v => !chosen.includes(v));

// Preserve the ledger's currency precision, including refunds exceeding payments.
function squareNet(gross: string, refunded: string, currency: string): string | null {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits!;
  const decimal = digits ? new RegExp('^[0-9]{1,24}[.][0-9]{' + digits + '}$') : /^[0-9]{1,24}$/;
  if (typeof gross !== 'string' || typeof refunded !== 'string' || !decimal.test(gross) || !decimal.test(refunded)) return null;
  const net = BigInt(gross.replace('.', '')) - BigInt(refunded.replace('.', ''));
  if (!digits) return net.toString();
  const s = (net < 0n ? -net : net).toString().padStart(digits + 1, '0');
  return (net < 0n ? '-' : '') + s.slice(0, -digits) + '.' + s.slice(-digits);
}

export function evaluateCalculation(definition: CalculationRule, facts: CalculationFacts): CalculationResult {
  const rule = parseCalculationRule(definition);
  if (!rule) throw new TypeError('Unsupported calculation.');
  const inputs: CalculationResult['inputs'] = {};
  const exclusions: string[] = [];
  function result(formula: string, clock: string, unit: string) {
    return (status: CalculationResult['status'], value: CalculationResult['value'] = null): CalculationResult =>
      ({ formula, clock, unit, inputs, exclusions, status, value });
  }
  if (rule.metric === 'collections') {
    const done = result('Completed Square payments minus completed refunds', 'Square location-local event days', rule.currency);
    exclusions.push('One currency only. No booking value or fee deduction.');
    if (facts.kind !== 'square' || facts.covered !== true || !facts.rows || facts.rows.length > 20) return done('unavailable');
    const rows = facts.rows.filter(row => row.currency === rule.currency);
    if (rows.length !== 1) return done('unavailable');
    const { gross, refunded } = rows[0];
    const net = squareNet(gross, refunded, rule.currency);
    if (net === null) return done('unavailable');
    Object.assign(inputs, { gross, refunded });
    return done('ready', net);
  }

  const money = facts.kind !== 'square' && calculationCurrency(facts.currency) ? facts.currency : null;
  const spend = facts.kind !== 'square' && money && amount(facts.spend) ? facts.spend : null;
  if (rule.metric === 'spend') {
    const done = result('Total Meta spend', metaDay, money ?? 'account currency');
    if (facts.kind !== 'meta' || facts.complete !== true || spend === null) return done('unavailable');
    inputs.spend = spend;
    return done('ready', spend);
  }
  if ('sources' in rule) {
    const cost = rule.metric === 'cost_per_lead';
    const selected = 'reported leads (' + rule.sources.join(' + ') + ')';
    const done = result(cost ? 'All Meta spend ÷ ' + selected : selected, metaDay,
      cost ? (money ?? 'account currency') + ' per lead' : 'leads');
    const omitted = difference(CALCULATION_SOURCES, rule.sources);
    if (omitted.length) exclusions.push('Excluded lead sources: ' + omitted.join(', ') + '.');
    if (facts.kind !== 'meta' || facts.complete !== true || (cost && spend === null)) return done('unavailable');
    let leads = 0;
    for (const source of rule.sources) {
      const n = facts.leads[source];
      if (!count(n) || !count(leads + n)) return done('unavailable');
      inputs[source] = n;
      leads += n;
    }
    if (!cost) return done('ready', leads);
    inputs.spend = spend!;
    return leads ? done('ready', spend! / leads) : done('zero_denominator');
  }

  const all = rule.metric === 'booking_value';
  const cost = rule.metric === 'cost_per_booking';
  const roas = rule.metric === 'booking_roas';
  const formula = all ? 'Expected USD value of selected bookings' : cost ? 'Meta spend ÷ ' + exact
    : roas ? 'Expected USD value of exact Meta bookings ÷ USD Meta spend' : exact;
  const done = result(formula + ' (' + rule.statuses.join(', ') + ')',
    cost || roas ? metaDay + ' and ' + bookingDay : bookingDay,
    all ? 'USD' : cost ? (money ?? 'account currency') + ' per booking' : roas ? '×' : 'bookings');
  const omitted = difference(BOOKING_STATUSES, rule.statuses);
  exclusions.push('Deleted bookings' + (omitted.length ? ' and statuses ' + omitted.join(', ') : '') + ' excluded.');
  if (facts.kind !== 'bookings' || facts.basis !== (all ? 'all' : 'exact_meta') ||
      selection(facts.statuses, BOOKING_STATUSES)?.join() !== rule.statuses.join() || !count(facts.bookings)) {
    return done('unavailable');
  }
  if (!all) {
    if (!count(facts.unmatched)) return done('unavailable');
    exclusions.push(facts.unmatched + ' unmatched bookings excluded. No inferred credit.');
  }
  inputs.bookings = facts.bookings;
  if (cost || roas) {
    if (facts.metaComplete !== true || spend === null) return done('unavailable');
    if (roas && money !== 'USD') return done('incompatible_currency');
    inputs.spend = spend;
  }
  if (rule.metric === 'attributed_bookings') return done('ready', facts.bookings);
  if (cost) return facts.bookings ? done('ready', spend! / facts.bookings) : done('zero_denominator');
  if (!facts.bookings) return done('no_bookings');
  if (!count(facts.unpriced) || facts.unpriced > facts.bookings) return done('unavailable');
  inputs.unpriced = facts.unpriced;
  if (facts.unpriced) exclusions.push(facts.unpriced + ' bookings without a structured price excluded from value.');
  if (facts.unpriced === facts.bookings) return done('unpriced');
  if (!amount(facts.bookingValue)) return done('unavailable');
  inputs.bookingValueUSD = facts.bookingValue;
  if (roas && !spend) return done('zero_denominator');
  const value = roas ? facts.bookingValue / spend! : facts.bookingValue;
  if (!Number.isFinite(value)) return done('unavailable');
  return done(facts.unpriced ? 'partial' : 'ready', value);
}

// ---- Business-rule calculations (W5) ------------------------------------------------------------------------------
// Moved from the retired calculation-review.ts: the rules API preview (POST /rules/preview) and the
// MCP calculation reader still use these. The old /calculation-rules review flow and its types are gone.

// Version zero means absent. A null rule is a removal, including a client's
// reset to inheritance. Never fall back from a malformed approved definition.
export interface CalculationHead { version: number; rule: CalculationRule | null }
export interface EffectiveCalculation { source: 'agency' | 'client'; version: number; rule: CalculationRule }
export function effectiveCalculation(agency: CalculationHead, client?: CalculationHead): EffectiveCalculation | null {
  const override = client && client.rule !== null;
  const head = override ? client : agency;
  const rule = parseCalculationRule(head.rule);
  if (!rule || !Number.isSafeInteger(head.version) || head.version < 1) return null;
  return { source: override ? 'client' : 'agency', version: head.version, rule };
}

/** One side of a rule preview: the definition and its result on the fixed synthetic ledger. */
export interface CalculationExample {
  effective: EffectiveCalculation | null;
  result: CalculationResult | null;
  reference: boolean; // illustrative unfiltered comparison, never a prior published version
}
/** The synthetic before/after comparison a calculation preview shows. */
export interface CalculationComparison { synthetic: true; before: CalculationExample; after: CalculationExample }
// Only effective, approved definitions are visible to the scoped report reader.
// app_mcp.calculation_rules({client_id}) returns NamedCalculation[].
export interface NamedCalculation extends EffectiveCalculation { name: string }

// Fixed synthetic ledger. Values are independent of every user's data.
// One priced entry and one missing entry for confirmed, plus a genuine zero.
const sample: Record<BookingStatus, { exact: (number | null)[]; unmatched: (number | null)[] }> = {
  confirmed: { exact: [100, null], unmatched: [30] },
  showed: { exact: [200, 0], unmatched: [] },
  new: { exact: [40], unmatched: [null] },
  cancelled: { exact: [60], unmatched: [] },
  noshow: { exact: [null], unmatched: [] },
  invalid: { exact: [], unmatched: [null] },
};
const ads = { currency: 'USD', spend: 120 };
export function calculationExample(definition: CalculationRule): CalculationResult {
  const rule = parseCalculationRule(definition);
  if (!rule) throw new TypeError('Unsupported calculation.');
  if (rule.metric === 'collections') {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency: rule.currency }).resolvedOptions().maximumFractionDigits!;
    return evaluateCalculation(rule, { kind: 'square', covered: true,
      rows: [{ currency: rule.currency, gross: (90).toFixed(digits), refunded: (15).toFixed(digits) }] });
  }
  if (!('statuses' in rule)) {
    return evaluateCalculation(rule, { kind: 'meta', complete: true, ...ads, leads: { dm: 8, website: 4, form: 2 } });
  }
  const all = rule.metric === 'booking_value';
  const unmatched = rule.statuses.flatMap(status => sample[status].unmatched);
  const prices = rule.statuses.flatMap(status => sample[status].exact).concat(all ? unmatched : []);
  return evaluateCalculation(rule, {
    kind: 'bookings', basis: all ? 'all' : 'exact_meta', statuses: rule.statuses, metaComplete: true, ...ads,
    bookings: prices.length, unpriced: prices.filter(p => p === null).length,
    bookingValue: prices.reduce<number>((sum, p) => sum + (p ?? 0), 0), unmatched: all ? null : unmatched.length,
  });
}

export function calculationComparison(before: EffectiveCalculation | null, after: EffectiveCalculation | null): CalculationComparison {
  const rule = after?.rule;
  const baseline = rule && ('sources' in rule ? { ...rule, sources: [...CALCULATION_SOURCES] }
    : 'statuses' in rule ? { ...rule, statuses: [...BOOKING_STATUSES] } : undefined);
  const previous = before?.rule ?? baseline;
  return {
    synthetic: true,
    before: { effective: before, result: previous ? calculationExample(previous) : null, reference: !before && !!baseline },
    after: { effective: after, result: rule ? calculationExample(rule) : null, reference: false },
  };
}
