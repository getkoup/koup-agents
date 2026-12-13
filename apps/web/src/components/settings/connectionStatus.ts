export interface Connection {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  accountCount: number | null;
  accessible?: boolean;
}
export interface Account {
  id: string;
  clientId: string;
  clientName: string;
  platform: string;
  name: string;
  enabled: boolean;
  lastSyncedAt?: string | null;
  metaSpend?: boolean;
}

// Counts describe the mapping inventory, never whether a report period is complete.
export function mappingStatus(source: Connection, accounts: Account[], clientId?: string) {
  const mapped = accounts.filter(a => a.platform === source.id && (!clientId || a.clientId === clientId));
  const enabled = mapped.filter(a => a.enabled).length;
  const status = !source.enabled ? 'disabled'
    : source.accessible === false ? 'unavailable'
    : source.id === 'square' ? (source.accessible === true ? 'readable' : 'unknown')
    : source.accountCount === null ? 'unavailable'
    : !Number.isInteger(source.accountCount) || (!clientId && source.accountCount !== mapped.length) ? 'unknown'
    : !mapped.length ? 'unmapped'
    : !enabled ? 'off'
    : enabled < mapped.length ? 'partial' : 'enabled';
  return { status, enabled, total: mapped.length } as const;
}

export function syncEvidence(account: Account, source?: Connection) {
  if (source?.id !== account.platform || !source.enabled || source.accessible === false || source.accountCount === null || !account.enabled
    || account.platform === 'ghl' || typeof account.lastSyncedAt !== 'string') return null;
  const at = new Date(account.lastSyncedAt);
  if (!Number.isFinite(at.getTime())) return null;
  return { at: at.toISOString(), spend: account.platform === 'meta' && account.metaSpend === true };
}
