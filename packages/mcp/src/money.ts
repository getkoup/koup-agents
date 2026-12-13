// Versioned definitions for each money measure a report serializes. Each one
// cites the source, currency, clock, status basis and attribution actually
// applied by the code that computes it. Bump a measure's version whenever its
// computation changes. Agents reads Platform's stored price and exact matches.
// It does not parse notes or infer credit, and it does not claim parity with
// Platform reporting rules that it cannot read.
export const MONEY_MANIFEST = 'koup-agents.money@1';

type Measure = {
  version: number; label: string; fields: string[]; source: string; currency: string;
  clock?: string; status?: string; attribution: string; missing?: string; note?: string;
};

const price = 'GHL appointment price stored by Platform (analytics_price_cents) when its parse status is structured. Agents does not parse notes. Vehicle or model, deposit notes and parse-failure details are not read.';
const expected = 'Expected value from prices. Not collected money or total revenue. Never add to Square collected.';
const unpriced = 'Bookings without a structured price add no value and are counted separately.';
const unverified = 'Agents read rules. Parity with Platform reporting is not verified.';
const ghlAgencyDay = 'GHL creation time on Agency-timezone days (timezone).';
const chosen = 'Non-deleted, statuses listed in statuses (default all six, including cancelled).';
const spend: Measure = {
  version: 1, label: 'Meta spend', fields: [], source: 'Windsor facebook connector Meta ad spend.',
  currency: 'The report currency field. Nonzero spend needs one known currency.', clock: 'Meta ad-account reporting days.',
  attribution: 'Owned Meta entity on the performance row.', missing: 'Null when spend coverage is incomplete and nothing was observed.',
};

function defs(measures: Record<string, Measure>) {
  return { manifest: MONEY_MANIFEST, measures };
}

export function bookingBreakdownMoney(byDay: boolean) {
  const fields = ['amount', 'groups[].amount', 'dmValue'];
  if (byDay) fields.push('groups[].dmValue');
  return defs({
    bookingValue: {
      version: 1, label: 'Booking value', fields, source: price, currency: 'USD',
      clock: 'GHL creation time on UTC days.', status: 'Non-deleted, excluding cancelled.',
      attribution: 'None. dmValue uses only DM, DM lead or direct message source labels, not ad matches.',
      missing: unpriced + ' Count: missing. Unpriced DM bookings: dmMissing' + (byDay ? ' and groups[].dmMissing.' : '.'),
      note: expected + ' ' + unverified,
    },
  });
}

export function adMoney(kind: 'ad_breakdown' | 'creative_performance') {
  const ad = kind === 'creative_performance';
  // Separate three limits: winner evidence Agents cannot see, duplicate stored
  // IDs it leaves unallocated, and DM credit it never infers.
  const winner = "Exact means Platform's stored winning owned match at this level. A winner can still have a conflicting signal from another channel. Agents' current projection cannot check that conflict, first touch or full evidence.";
  const exact = (ad
    ? 'exact: Platform exact Meta match on the same client, appointment and contact to one owned campaign, ad set and ad. Conflicting duplicate stored IDs stay unallocated. No inferred DM credit. '
    : 'exact: Platform exact Meta match on the same client, appointment and contact to one campaign and an owned entity at level. Conflicting duplicate stored IDs stay unallocated. No inferred DM credit. ') + winner;
  const target = 'Comparison target: Advanced Analytics structured prices across the selected statuses, not the confirmed or showed sales commission. Live parity is not verified.';
  return defs({
    bookingValue: {
      version: 1, label: 'Booking value', fields: ['totals.bookingValue', 'rows[].bookingValue'], source: price, currency: 'USD',
      clock: ghlAgencyDay, status: chosen, attribution: exact, missing: unpriced + ' Count: unpriced. Null when attribution coverage is incomplete.',
      note: expected + ' ' + target,
    },
    ...(ad ? {} : {
      unmatchedBookingValue: {
        version: 1, label: 'Booking value, unmatched', fields: ['unmatched.bookingValue'], source: price, currency: 'USD',
        clock: ghlAgencyDay, status: chosen,
        attribution: 'unmatched: selected bookings with no exact match at level, including other channels. Never part of attributed totals.',
        missing: unpriced + ' Count: unmatched.unpriced. Null when attribution is unavailable.', note: expected,
      },
    }),
    spend: ad
      ? { ...spend, fields: ['totals.spend', 'rows[].spend'] }
      : { ...spend, fields: ['totals.spend', 'rows[].spend', 'totals.cpl', 'rows[].cpl', 'totals.cac', 'rows[].cac'],
        note: 'cpl divides spend by reported leads. cac divides spend by exactly matched bookings.' },
    bookingRoas: {
      version: 1, label: 'Booking ROAS', fields: ['totals.bookingRoas', 'rows[].bookingRoas'],
      source: 'Booking value divided by Meta spend.', currency: 'Ratio. Requires USD spend.',
      clock: ghlAgencyDay + ' Spend on Meta reporting days.', status: chosen, attribution: 'exact only.',
      missing: 'Null unless spend is positive, USD and complete and attribution is available.', note: 'Uses expected value, not collections.',
    },
  });
}

// Pricing completeness of one booking scope, from counts the report already
// returns. Additive: existing values, counts and ROAS are unchanged.
// unavailable: attribution or bookings unreadable, counts null.
// no_bookings: none observed, so a value of 0 is not a priced $0.
// unpriced: every booking lacks a structured price, so 0 is unknown, not $0.
// partial: value is the subtotal of priced bookings only.
// complete: every booking priced. 0 here is a genuine priced $0.
export type PricingStatus = 'unavailable' | 'no_bookings' | 'unpriced' | 'partial' | 'complete';
export type PricingScope = { status: PricingStatus; bookings: number | null; priced: number | null; unpriced: number | null };

export function pricingScope(bookings: number | null | undefined, unpriced: number | null | undefined): PricingScope {
  if (bookings == null || unpriced == null) return { status: 'unavailable', bookings: null, priced: null, unpriced: null };
  const status = !bookings ? 'no_bookings' : unpriced >= bookings ? 'unpriced' : unpriced ? 'partial' : 'complete';
  return { status, bookings, priced: Math.max(bookings - unpriced, 0), unpriced };
}

const scopeRule = 'status: complete, every booking priced, a full total including a genuine $0. partial, value is the priced subtotal only. unpriced, none priced, value 0 is unknown, not $0. no_bookings, none observed. unavailable, unreadable, counts null.';
const rowRule = (rows: string, value: string, unpriced: string, bookings: string) =>
  ` ${rows} carry no status: a ${value} is a priced subtotal when ${unpriced} is above 0, and unknown, not $0, when ${unpriced} equals ${bookings}.`;

export function bookingPricing(o: { total: number; missing: number; dm: number; dmMissing: number }, byDay: boolean) {
  return {
    ...pricingScope(o.total, o.missing),
    // A subset of the bookings above, never added to them.
    dm: pricingScope(o.dm, o.dmMissing),
    basis: scopeRule + ' Scopes: total with amount and missing, and dm, a subset of the same bookings, with dmValue and dmMissing.' +
      rowRule('Groups', 'group amount', 'missing', 'count') +
      (byDay ? ' Day groups apply the same rule to dmValue with dmMissing and dm.' : ''),
  };
}

type AdTotals = { bookings: number | null; unpriced: number | null; bookingRoas: number | null } | null;
export function adPricing(totals: AdTotals, unmatched?: { bookings: number; unpriced: number } | null) {
  const exact = pricingScope(totals?.bookings, totals?.unpriced);
  return {
    ...exact,
    // The status behind totals.bookingRoas, or null when it is null. partial is a
    // ROAS from priced bookings only. unpriced means 0 is not a known ROAS.
    roas: totals?.bookingRoas == null ? null : exact.status,
    ...(unmatched === undefined ? {} : { unmatched: pricingScope(unmatched?.bookings, unmatched?.unpriced) }),
    basis: scopeRule + ' Scopes: totals, exact matches' + (unmatched === undefined ? '' : ', and unmatched, separate bookings never added to totals') +
      '. roas is the status behind totals.bookingRoas. Only complete or no_bookings is a full ROAS.' +
      rowRule('Rows', 'row bookingValue or bookingRoas', 'unpriced', 'bookings'),
  };
}

export const squareMoney = defs({
  squareCollected: {
    version: 1, label: 'Square collected', fields: ['rows[].netCollected', 'rows[].gross', 'rows[].refunded'],
    source: 'Production Square payments on locations assigned to the client. Sandbox excluded.',
    currency: 'Each row has one currency. Never sum across rows.', clock: 'Each payment and refund on its own location-local creation day.',
    status: 'COMPLETED payments including tax and tips less COMPLETED refunds, including unlinked refunds. Fees not deducted.',
    attribution: 'None. No ad, campaign or booking key.',
    missing: 'Empty rows mean no completed events observed. Not zero when coverage is partial or blocked.',
    note: 'Collected money. Never add to Booking value.',
  },
});
