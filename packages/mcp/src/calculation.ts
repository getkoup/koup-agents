import {
  CALCULATION_SOURCES, calculationName, evaluateCalculation, parseCalculationRule,
  type CalculationFacts, type CalculationRule, type CalculationSource, type NamedCalculation,
} from '@koup-agents/contracts';
import { MetaSpendError, metaReportScope, metaSpendCurrency } from '@koup-agents/db';
import { adBreakdown } from './ad-breakdown';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { squarePayments } from './square';

type Entry = { name: string; source: 'agency' | 'client'; version: number; rule: CalculationRule | null };
type Dates = { from: string; to: string };
export type CalculationArgs = Dates & {
  client_id: string; calculation_name: string; calculation_source: 'agency' | 'client'; calculation_version: number;
};

// Approved effective revisions for one authorized client. Never fall back from
// a malformed definition: it stays listed as unavailable under its own name.
export async function calculationRules(tx: Tx, client_id: string): Promise<Entry[]> {
  const rows: unknown = await callFn(tx, 'calculation_rules', { client_id });
  if (!Array.isArray(rows) || rows.length > 40) throw new ToolError('INVALID', 'Named calculations are unavailable.');
  return rows.flatMap((row: Record<string, unknown>) => {
    const name = calculationName(row?.name);
    const version = row?.version;
    if (!name || name !== row.name || (row.source !== 'agency' && row.source !== 'client') ||
        typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) return [];
    return [{ name, source: row.source, version, rule: parseCalculationRule(row.rule) }];
  });
}

export function usable(entries: Entry[]): NamedCalculation[] {
  return entries.flatMap(e => e.rule ? [{ ...e, rule: e.rule }] : []);
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

async function metaFacts(tx: Tx, client: string, { from, to }: Dates) {
  const scope = await metaReportScope(tx, client, to);
  if (!scope) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  // Windsor spend accounts, owned campaigns and Platform's single row counter.
  const rows = await tx.unsafe<{ source: CalculationSource | null; leads: string; spend: string; currencies: string[] | null }[]>(`
    select p.reported_lead_source as source, sum(p.reported_leads) as leads, sum(p.spend) as spend,
      array_agg(distinct coalesce(upper(btrim(p.currency)),'')) filter(where p.spend<>0) as currencies
    from koup_data.ad_daily p
    join koup_data.meta_spend_accounts s on s.id=p.source_account_id and s.client_id=p.client_id
    join koup_data.campaigns c on c.id=p.campaign_id and c.source_account_id=p.source_account_id and c.client_id=p.client_id
    where p.client_id=$1 and p.date between $2::date and $3::date group by 1`, [client, from, to]);
  let currency: string | null = null;
  try { currency = metaSpendCurrency([...new Set(rows.flatMap(r => r.currencies ?? []))], scope.currency); }
  catch (error) { if (!(error instanceof MetaSpendError)) throw error; }
  const leads = Object.fromEntries(CALCULATION_SOURCES.map(source =>
    [source, num(rows.find(r => r.source === source)?.leads)])) as Record<CalculationSource, number | null>;
  const unknown = rows.some(r => !CALCULATION_SOURCES.includes(r.source as CalculationSource));
  const spend = Math.round(rows.reduce((sum, r) => sum + num(r.spend), 0) * 100) / 100;
  const facts: CalculationFacts = { kind: 'meta', complete: scope.sources.metaComplete && !unknown,
    currency, spend: currency ? spend : null, leads };
  return { facts, scope, timezone: null };
}

async function bookingFacts(tx: Tx, client: string, period: Dates, rule: Extract<CalculationRule, { statuses: unknown }>) {
  const scope = await metaReportScope(tx, client, period.to);
  if (!scope) throw new ToolError('NOT_FOUND', 'Client unavailable.');
  const { statuses } = rule;
  if (rule.metric !== 'booking_value') {
    // The same exact owned campaign totals and unmatched split as ad_breakdown.
    let r;
    try { r = await adBreakdown(tx, { client_id: client, ...period, level: 'campaign', statuses, limit: 1, offset: 0 }); }
    catch (error) {
      if (!(error instanceof MetaSpendError)) throw error;
      const facts: CalculationFacts = { kind: 'bookings', basis: 'exact_meta', statuses, bookings: null, unpriced: null,
        bookingValue: null, unmatched: null, metaComplete: false, currency: null, spend: null };
      return { facts, scope: { ...scope, warning: error.message }, timezone: scope.timezone };
    }
    const facts: CalculationFacts = { kind: 'bookings', basis: 'exact_meta', statuses,
      bookings: r.totals?.bookings ?? null, unpriced: r.totals?.unpriced ?? null, bookingValue: r.totals?.bookingValue ?? null,
      unmatched: r.unmatched?.bookings ?? null, metaComplete: scope.sources.metaComplete, currency: r.currency,
      spend: r.totals?.spend ?? null };
    return { facts, scope, timezone: r.timezone };
  }
  // All selected non-deleted GHL creations on agency days. No Meta requirement.
  const [b] = scope.sources.ghlComplete ? await tx.unsafe<{ n: string; unpriced: string; cents: string }[]>(`
    select count(*) as n, count(*) filter(where booking_value_cents is null) as unpriced,
      coalesce(sum(booking_value_cents),0)::text as cents
    from koup_data.appointments where client_id=$1 and deleted is false and status=any(string_to_array($4,','))
      and created_at>=($2::date::timestamp at time zone $5) and created_at<(($3::date+1)::timestamp at time zone $5)`,
    [client, period.from, period.to, statuses.join(','), scope.timezone]) : [];
  const facts: CalculationFacts = { kind: 'bookings', basis: 'all', statuses,
    bookings: b ? num(b.n) : null, unpriced: b ? num(b.unpriced) : null, bookingValue: b ? Number(b.cents) / 100 : null,
    unmatched: null, metaComplete: false, currency: null, spend: null };
  return { facts, scope, timezone: scope.timezone };
}

async function squareFacts(tx: Tx, client: string, period: Dates) {
  const square = await squarePayments(tx, client, period);
  const rows = 'rows' in square && square.rows
    ? square.rows.map(({ currency, gross, refunded }) => ({ currency, gross, refunded })) : null;
  const facts: CalculationFacts = { kind: 'square', covered: square.status === 'covered', rows };
  return { facts, square: { status: square.status, ...('warning' in square ? { warning: square.warning } : {}) } };
}

// The selected revision is rechecked on every read. A changed head, another
// scope or a different version is refused, never silently substituted.
export async function calculationReport(tx: Tx, a: CalculationArgs) {
  const name = calculationName(a.calculation_name);
  if (!name || name !== a.calculation_name) throw new ToolError('INVALID', 'Use the exact canonical calculation_name from describe_data.');
  const entries = await calculationRules(tx, a.client_id);
  const entry = entries.find(e => e.name === name);
  if (!entry) throw new ToolError('NOT_FOUND', 'No approved calculation by that name for this client. Check describe_data.');
  if (entry.source !== a.calculation_source || entry.version !== a.calculation_version) {
    throw new ToolError('INVALID', 'This calculation has changed since the pinned revision. Read describe_data again and ask before using a different version.');
  }
  const rule = entry.rule;
  if (!rule) throw new ToolError('NOT_FOUND', 'This approved calculation is unavailable. No fallback is used.');
  const period = { from: a.from, to: a.to };
  let coverage: Record<string, unknown>;
  let facts: CalculationFacts;
  let timezone: string | null = null;
  if (rule.metric === 'collections') {
    const read = await squareFacts(tx, a.client_id, period);
    facts = read.facts;
    coverage = { square: read.square };
  } else {
    const read = 'statuses' in rule ? await bookingFacts(tx, a.client_id, period, rule) : await metaFacts(tx, a.client_id, period);
    facts = read.facts;
    timezone = read.timezone;
    const { metaComplete, metaSync, ghlComplete, attributionAvailable } = read.scope.sources;
    coverage = { metaComplete, metaSync, ghlComplete, attributionAvailable, ...(read.scope.warning ? { warning: read.scope.warning } : {}) };
  }
  const { metric, ...filters } = rule;
  const result = evaluateCalculation(rule, facts);
  return {
    from: a.from, to: a.to, name: 'calculation', client_id: a.client_id,
    calculation: { name, source: entry.source, version: entry.version, metric },
    status: result.status, value: result.value, unit: result.unit, formula: result.formula,
    clock: timezone ? result.clock + ' (' + timezone + ')' : result.clock, timezone,
    filters, inputs: result.inputs, exclusions: result.exclusions, coverage,
    basis: 'Approved named calculation, not an official metric. Label it by name and version. Only ready is a full value. partial uses priced bookings only. unpriced, unavailable and zero_denominator are unknown, never zero. No inferred attribution.',
  };
}
