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

// Square can be readable without covering the client's locations or dates.
// People & access has no source probe, so it must use the unverified state.
export const squareCoverage = 'Square read access is required. Check location and date coverage separately in a payment report.';

export const statusBadges = {
  enabled: { label: 'All mappings enabled', tone: 'ok' },
  mapped: { label: 'Mapping enabled', tone: 'ok' },
  readable: { label: 'Source readable', tone: 'ok' },
  partial: { label: 'Some mappings disabled', tone: 'warn' },
  incomplete: { label: 'Missing or disabled mapping', tone: 'warn' },
  unmapped: { label: 'No mapping', tone: 'warn' },
  pending: { label: 'Checking…', tone: 'warn' },
  unknown: { label: 'Status unknown', tone: 'neutral' },
  unverified: { label: 'Access unverified', tone: 'neutral' },
  unavailable: { label: 'Unavailable', tone: 'danger' },
  required: { label: 'Access required', tone: 'danger' },
  disabled: { label: 'Source disabled', tone: 'lock' },
  off: { label: 'All mappings disabled', tone: 'lock' },
  excluded: { label: 'Mapping disabled', tone: 'lock' },
} as const;

export function sourceBadge(source: Connection, status: ReturnType<typeof mappingStatus>['status'], checking: boolean) {
  if (checking) return statusBadges.pending;
  if (source.id === 'square') {
    if (status === 'unavailable') return statusBadges.required;
    if (status === 'unknown') return statusBadges.unverified;
  }
  return statusBadges[status];
}

export function accountStatus(account: Account, parent?: Connection) {
  if (parent?.id !== account.platform) return 'unknown';
  if (!parent.enabled) return 'disabled';
  if (!account.enabled) return 'excluded';
  if (parent.accessible === false || parent.accountCount === null) return 'unavailable';
  return 'mapped';
}

// The inventory's legacy "Location · …" is an external ID suffix, not a name.
// Number unlabeled rows within each client before search and pagination.
export function displayAccounts(accounts: Account[]): Account[] {
  const unnamed = accounts.filter(a => a.platform === 'ghl' && (!a.name?.trim() || /^\s*location\s*·/i.test(a.name)));
  if (!unnamed.length) return accounts;
  const counts = new Map<string, number>();
  const labels = new Map<Account, string>();
  for (const account of unnamed.sort((a, b) => a.id.localeCompare(b.id))) {
    const number = (counts.get(account.clientId) ?? 0) + 1;
    counts.set(account.clientId, number);
    labels.set(account, `Unnamed location ${number}`);
  }
  return accounts.map(a => labels.has(a) ? { ...a, name: labels.get(a)! } : a);
}
