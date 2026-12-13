import type { TransactionSql } from 'postgres';

export class MetaSpendError extends Error {}

const currencies = new Set(Intl.supportedValuesOf('currency'));

// SQL supplies distinct, normalized currency codes for nonzero spend, including
// an empty code for missing currency. A roster default can only label zero spend.
export function metaSpendCurrency(codes: (string | null)[] | null, fallback: string) {
  if (codes?.some(code => !code || !currencies.has(code))) {
    throw new MetaSpendError('Meta spend has a missing or unrecognized currency. Cannot calculate combined spend or ROAS.');
  }
  if ((codes?.length ?? 0) > 1) throw new MetaSpendError('Cannot combine spend across currencies.');
  return codes?.[0] ?? fallback;
}

type Scope = {
  name: string; currency: string; reporting_timezone: string; meta_complete: boolean;
  ghl_complete: boolean; attribution_available: boolean; accounts: number; unsynced: number; oldest: Date | null;
};

// Only the Windsor performance connector advances spend sync. A lead-form pull
// says nothing about spend. Meta days are already local dates. Without account
// timezones, allow the requested day to finish even in UTC-12 before assuming
// an empty period is zero. A watermark alone cannot prove historical backfill.
export async function metaReportScope(tx: TransactionSql, clientId: string, to?: string) {
  const [row] = await tx<Scope[]>`
    select c.name,c.currency,c.reporting_timezone,c.meta_complete,c.ghl_complete,c.attribution_available,s.*
    from koup_data.clients c cross join (
      select count(*)::int as accounts,count(*) filter(where last_synced_at is null)::int as unsynced,
        min(last_synced_at) as oldest from koup_data.meta_spend_accounts where client_id=${clientId}
    ) s where c.client_id=${clientId}`;
  if (!row) return null;
  const connected = row.meta_complete && row.accounts > 0;
  const behind = to && row.oldest && row.oldest.getTime() < Date.parse(to+'T00:00:00Z') + 36*3_600_000;
  const metaSync = !row.accounts ? 'unavailable' : row.unsynced ? 'unsynced' : behind ? 'behind' : 'synced';
  const sources = {
    visibleMetaAccounts: row.accounts, unsyncedMetaAccounts: row.unsynced, oldestMetaSync: row.oldest, metaSync,
    metaConnectionsComplete: row.meta_complete,
    metaComplete: connected && metaSync === 'synced', ghlComplete: row.ghl_complete,
    attributionAvailable: connected && row.ghl_complete && row.attribution_available,
  };
  const gaps = [];
  if (!row.accounts) gaps.push('No enabled Meta spend connection.');
  else {
    if (!connected) gaps.push('Incomplete Meta connections.');
    if (row.unsynced) gaps.push('At least one Meta spend account has never synced.');
    if (behind) gaps.push('The oldest Meta spend sync does not cover the requested end day.');
  }
  if (!sources.metaComplete) gaps.push('Observed activity only. Missing performance is unknown.');
  if (!sources.attributionAvailable) gaps.push('Booking attribution unavailable. Check ad and GHL connections.');
  return { name:row.name, currency:row.currency, timezone:row.reporting_timezone, sources, warning:gaps.join(' ') || undefined };
}
