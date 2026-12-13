import { BOOKING_STATUSES, type BookingStatus } from './booking-status';
import { CALCULATION_SOURCES, evaluateCalculation, parseCalculationRule, type CalculationResult, type CalculationRule } from './calculations';

export const CALCULATION_SCOPE_LIMIT = 20;
export const CALCULATION_HISTORY_LIMIT = 20;
export const CALCULATION_PENDING_LIMIT = 20;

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

// GET /calculation-rules?expectedUserId=...&scope=agency|<uuid> returns CalculationList.
// All management is Owner-only except POST /calculation-rules/propose.
// Never include draft contents, names or review tokens in URLs.
export interface CalculationSelection { expectedUserId: string; clientId: string | null; name: string }
export interface CalculationTarget extends CalculationSelection { agencyVersion: number; clientVersion: number }
export interface CalculationProposal {
  id: string; name: string; rule: CalculationRule; author: string; createdAt: string;
}
export interface CalculationList {
  items: { name: string; source: 'agency' | 'client' | null }[];
  pending: CalculationProposal[]; // selected scope only
}
// POST /propose with CalculationSuggestion returns { id: string }. Never publishes.
// POST /decline with CalculationDecline returns { declined: true }. Acceptance
// goes through the same signed preview and confirmation as any publication.
export interface CalculationSuggestion extends CalculationSelection { rule: CalculationRule }
export interface CalculationDecline extends CalculationSelection { proposalId: string }

// POST /history with CalculationSelection returns CalculationHistory.
export interface CalculationRevision extends CalculationHead {
  createdAt: string; author: string; restoredVersion: number | null;
}
export interface CalculationHistory {
  target: CalculationTarget;
  effective: EffectiveCalculation | null;
  revisions: CalculationRevision[]; // selected scope, newest first
}

// POST /preview with CalculationDraft returns CalculationPreview. The server
// resolves restores and proposals and signs the exact change and both heads.
// POST /publish with CalculationApproval returns CalculationHistory.
export interface CalculationDraft {
  target: CalculationTarget;
  change: { kind: 'publish'; rule: CalculationRule } | { kind: 'restore'; version: number }
    | { kind: 'remove' } | { kind: 'accept'; proposalId: string };
}
export interface CalculationApproval { draft: CalculationDraft; confirmation: string; confirm: true }
export interface CalculationExample {
  effective: EffectiveCalculation | null;
  result: CalculationResult | null;
  reference: boolean; // illustrative unfiltered comparison, never a prior published version
}
export interface CalculationPreview {
  draft: CalculationDraft; synthetic: true;
  before: CalculationExample; after: CalculationExample; confirmation: string;
}

// Only effective, approved definitions are visible to the scoped report reader.
// app_mcp.calculation_rules({client_id}) returns NamedCalculation[].
// report(name='calculation', client_id, from, to, ...CalculationReference)
// rechecks the selected revision. A changed head requires a new explicit read.
export interface NamedCalculation extends EffectiveCalculation { name: string }
export interface CalculationReference {
  calculation_name: string;
  calculation_source: 'agency' | 'client';
  calculation_version: number;
}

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

export function calculationComparison(before: EffectiveCalculation | null, after: EffectiveCalculation | null):
  Pick<CalculationPreview, 'synthetic' | 'before' | 'after'> {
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
