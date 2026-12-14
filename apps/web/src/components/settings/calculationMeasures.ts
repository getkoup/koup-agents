/* Calculation rule fields, ported from the retired CalculationRulesEditor
 * (calculationRules.ts) so the business-rules form keeps the same measures,
 * labels and synthetic example. The chat-text request reader was not ported:
 * rules are written in this form or proposed by an agent, never parsed from chat.
 * Only `calculations.ts` and `booking-status.ts` are imported; both stay in contracts. */
import {
  BOOKING_STATUSES, CALCULATION_LABELS, CALCULATION_SOURCES, calculationCurrency, evaluateCalculation, parseCalculationRule,
  type BookingStatus, type CalculationResult, type CalculationRule, type CalculationSource,
} from '@koup-agents/contracts';

export type Metric = CalculationRule['metric'];
export const METRICS = Object.keys(CALCULATION_LABELS) as Metric[];
export type MetricKind = 'sources' | 'statuses' | 'currency' | 'none';
export const metricKind = (m: Metric): MetricKind =>
  m === 'leads' || m === 'cost_per_lead' ? 'sources' : m === 'spend' ? 'none' : m === 'collections' ? 'currency' : 'statuses';

export const SOURCE_LABEL: Record<CalculationSource, string> = { dm: 'DM conversations', website: 'Website leads', form: 'Instant forms' };
export const STATUS_LABEL: Record<BookingStatus, string> = {
  confirmed: 'Confirmed', showed: 'Showed', new: 'New', cancelled: 'Cancelled', noshow: 'No-show', invalid: 'Invalid',
};

/** Plain explanations that match the shared evaluator. They grant nothing. */
export const METRIC_HELP: Record<Metric, { unit: string; about: string; attribution: string }> = {
  leads: { unit: 'Leads', about: 'Adds the Meta-reported leads in the sources you tick. Each ad counts in one source only.', attribution: 'Meta reporting. No GHL matching.' },
  cost_per_lead: { unit: 'Account currency per lead', about: 'All Meta spend divided by the leads in the sources you tick. Spend is never split by source.', attribution: 'Meta reporting. No GHL matching.' },
  spend: { unit: 'Account currency', about: 'Total Meta spend for the client in the period.', attribution: 'Meta reporting.' },
  attributed_bookings: { unit: 'Bookings', about: 'GHL bookings in the statuses you tick that exactly match one of the client’s own Meta campaigns.', attribution: 'Exact Meta campaign match only. Unmatched bookings are counted separately and never credited.' },
  cost_per_booking: { unit: 'Account currency per booking', about: 'Meta spend divided by exactly attributed bookings in the statuses you tick.', attribution: 'Exact Meta match only. Unmatched bookings are excluded and counted separately.' },
  booking_value: { unit: 'USD', about: 'Expected value from structured GHL prices on every booking in the statuses you tick.', attribution: 'All selected GHL bookings, attributed or not. Payments and won deals are separate.' },
  booking_roas: { unit: 'Ratio (×)', about: 'Expected USD value of exactly attributed bookings divided by USD Meta spend.', attribution: 'Exact Meta match only. No ratio when spend is not in USD.' },
  collections: { unit: 'Chosen currency', about: 'Completed Square payments minus completed refunds in one currency. Can be negative.', attribution: 'Square only. Not booking value. No fee deduction.' },
};

export const STATUS_TEXT: Record<CalculationResult['status'], string> = {
  ready: 'Value shown',
  partial: 'Partial value. Some bookings have no structured price and are left out.',
  unavailable: 'No value. Data is missing or incomplete, so nothing is shown instead of zero.',
  zero_denominator: 'No value. The denominator is zero.',
  unpriced: 'No value. None of the bookings has a structured price.',
  no_bookings: 'No value. There are no bookings to value.',
  incompatible_currency: 'No value. Spend is not in USD.',
};

export const INPUT_LABEL: Record<string, string> = {
  dm: 'DM leads', website: 'Website leads', form: 'Instant form leads', spend: 'Meta spend', bookings: 'Bookings',
  unpriced: 'Bookings without a price', bookingValueUSD: 'Booking value (USD)', gross: 'Completed payments', refunded: 'Completed refunds',
};

/** Supported ISO codes the shared parser accepts. */
export const CURRENCIES: string[] = Intl.supportedValuesOf('currency').filter(calculationCurrency);

/* Choices survive switching measure, so a mis-click never loses ticks. */
export interface RuleFields { metric: Metric | ''; sources: CalculationSource[]; statuses: BookingStatus[]; currency: string }
export const EMPTY_FIELDS: RuleFields = { metric: '', sources: [], statuses: [], currency: '' };

export function fieldsFrom(rule: unknown, base: RuleFields = EMPTY_FIELDS): RuleFields {
  const r = parseCalculationRule(rule);
  if (!r) return { ...base, sources: [...base.sources], statuses: [...base.statuses] };
  return {
    metric: r.metric,
    sources: 'sources' in r ? [...r.sources] : [...base.sources],
    statuses: 'statuses' in r ? [...r.statuses] : [...base.statuses],
    currency: 'currency' in r ? r.currency : base.currency,
  };
}

export type Built = { ok: true; rule: CalculationRule } | { ok: false; reason: string };
/** The canonical rule for the chosen fields, or why it is not ready. */
export function buildRule(f: RuleFields): Built {
  if (!f.metric) return { ok: false, reason: 'Choose a measure.' };
  const kind = metricKind(f.metric);
  const raw = kind === 'sources' ? { metric: f.metric, sources: f.sources }
    : kind === 'statuses' ? { metric: f.metric, statuses: f.statuses }
      : kind === 'currency' ? { metric: f.metric, currency: f.currency } : { metric: f.metric };
  const rule = parseCalculationRule(raw);
  if (rule) return { ok: true, rule };
  return { ok: false, reason: kind === 'sources' ? 'Tick at least one lead source.' : kind === 'statuses' ? 'Tick at least one booking status.' : 'Choose a supported currency.' };
}

export function describeCalculation(rule: unknown): string {
  const r = parseCalculationRule(rule);
  if (!r) return 'Unreadable definition';
  const label = CALCULATION_LABELS[r.metric];
  if ('sources' in r) return `${label} · ${r.sources.map(s => SOURCE_LABEL[s]).join(' + ')}`;
  if ('statuses' in r) return `${label} · ${r.statuses.map(s => STATUS_LABEL[s]).join(', ')}`;
  if ('currency' in r) return `${label} · ${r.currency}`;
  return label;
}

export function formatValue(r: Pick<CalculationResult, 'value' | 'unit'>): string {
  if (r.value === null) return 'No value';
  if (typeof r.value === 'string') return `${r.value} ${r.unit}`;
  if (r.unit === '×') return `${r.value.toFixed(2)}×`;
  if (r.unit === 'leads' || r.unit === 'bookings') return `${r.value} ${r.unit}`;
  return `${r.value.toFixed(2)} ${r.unit}`;
}

export interface Preset { id: string; label: string; name: string; rule: CalculationRule }
export const PRESETS: Preset[] = [
  { id: 'cpb', label: 'Confirmed + showed cost per booking', name: 'confirmed showed cpb', rule: { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] } },
  { id: 'cpl', label: 'Website + form cost per lead', name: 'website form cpl', rule: { metric: 'cost_per_lead', sources: ['website', 'form'] } },
];

/* Fixed synthetic ledger, the same one the retired calculation review used
 * (contracts calculation-review.ts calculationExample). Never reads client data. */
const sample: Record<BookingStatus, { exact: (number | null)[]; unmatched: (number | null)[] }> = {
  confirmed: { exact: [100, null], unmatched: [30] },
  showed: { exact: [200, 0], unmatched: [] },
  new: { exact: [40], unmatched: [null] },
  cancelled: { exact: [60], unmatched: [] },
  noshow: { exact: [null], unmatched: [] },
  invalid: { exact: [], unmatched: [null] },
};
const ads = { currency: 'USD', spend: 120 };
export const SYNTHETIC_NOTE = 'Synthetic example. A fixed sample ledger with $120 USD spend, not any client’s data.';

export function syntheticExample(definition: unknown): CalculationResult | null {
  const rule = parseCalculationRule(definition);
  if (!rule) return null;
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

/** A server preview (POST /api/rules/preview) is shown only when it has the evaluator's result shape. */
export function asCalculationResult(v: unknown): CalculationResult | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Partial<CalculationResult>;
  return typeof r.formula === 'string' && typeof r.unit === 'string' && typeof r.status === 'string' && r.status in STATUS_TEXT
    && r.inputs !== null && typeof r.inputs === 'object' && Array.isArray(r.exclusions) && (r.value === null || typeof r.value === 'number' || typeof r.value === 'string')
    && typeof r.clock === 'string' ? r as CalculationResult : null;
}

export { BOOKING_STATUSES, CALCULATION_LABELS, CALCULATION_SOURCES, parseCalculationRule };
