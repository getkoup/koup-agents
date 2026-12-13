'use client';
import { useMemo, useState } from 'react';
import { errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, EmptyState, ErrorState, InlineError, Input, LoadingBlock, Modal, Notice, Section, Select, Switch, Tag, useToast } from '../ui';
import { accountStatus, displayAccounts, mappingStatus, sourceBadge, squareCoverage, statusBadges, syncEvidence, type Account, type Connection } from './connectionStatus';
import styles from './accessControls.module.css';

function guidance(source: Connection, status: ReturnType<typeof mappingStatus>['status']) {
  switch (status) {
    case 'disabled': return 'The Owner can enable this source. Individual choices are kept.';
    case 'unavailable': return source.id === 'square'
      ? 'Ask the Platform team for Square read access before checking payment coverage.'
      : 'Ask the Platform team to check read access to the synced copy, then check again.';
    case 'unknown': return 'Check again or ask the Platform team to verify source access.';
    case 'readable': return squareCoverage;
    case 'unmapped': return 'Ask the Platform team to verify the client mapping and sync it to the copy.';
    case 'off': case 'partial': return 'Review disabled mappings below. The Owner can enable them in Koup.';
    case 'enabled': return source.id === 'ghl' ? 'GHL freshness is unknown. Check location and date coverage with the Platform team.'
      : 'Check account sync times below and confirm date coverage in the report.';
  }
}

interface Sources { connections: Connection[]; accounts: Account[] }
type Change = { id: string; name: string; enabled: boolean; platform: string; kind: 'connection' | 'account' };
const PAGE_SIZE = 20;

export function Connections() {
  const { session, clients } = useApp();
  const editable = session.user.canKillSwitch && !session.viewingAs;
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => request<Sources>('GET', '/connections'), session.user.id);
  const [pending, setPending] = useState<Change | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [filter, setFilter] = useState('');
  const [client, setClient] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const accounts = useMemo(() => displayAccounts(data?.accounts ?? []), [data?.accounts]);
  if (loading && !data) return <LoadingBlock rows={6} />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void reload()} />;

  const { connections } = data;
  const names = new Map(connections.map((c) => [c.id, c]));
  const query = search.trim().toLowerCase();
  const filtered = accounts.filter((a) => (!client || a.clientId === client) && (!filter || a.platform === filter)
    && `${a.clientName} ${a.name} ${names.get(a.platform)?.name ?? a.platform}`.toLowerCase().includes(query));
  const sources = connections.filter(c => c.id !== 'square');
  const unreadable = sources.some(c => c.accountCount === null);
  const check = async () => {
    setChecking(true);
    await reload();
    setChecking(false);
  };
  const change = async () => {
    if (!editable || !pending || busy) return;
    const base = pending.kind === 'account' ? '/connected-accounts' : '/connections';
    setBusy(true);
    setFailure('');
    try {
      await request('PATCH', `${base}/${encodeURIComponent(pending.id)}`, { body: { enabled: pending.enabled } });
      await reload();
      setPending(null);
      toast('ok', `${pending.name} ${pending.enabled ? 'enabled' : 'disabled'} in Koup`);
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const prompt = (row: Connection | Account, kind: Change['kind']) => {
    setFailure('');
    setPending({ id: row.id, kind, enabled: !row.enabled, platform: 'platform' in row ? row.platform : row.id,
      name: 'clientName' in row ? `${row.name} for ${row.clientName}` : row.name });
  };

  return (
    <div className={`space-y-4 ${styles.touchTargets}`}>
      <Notice icon={editable ? 'info' : 'lock'}>
        {editable ? 'These switches control what Koup can read from the synced copy.' : 'Only the Owner can change which synced records Koup can use.'}
        {' '}Checking again reads the copy. Provider accounts and sync settings stay unchanged. The copy’s age is unknown.
      </Notice>
      <Section title="Synced sources" className="!py-2" actions={<Button variant="ghost" size="sm" busy={checking} disabled={busy} onClick={() => void check()}><Icon name="refresh" size={14} />Check again</Button>}>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
          {connections.map(c => {
            const { status, total, enabled } = mappingStatus(c, accounts);
            const badge = sourceBadge(c, status, checking);
            return (
              <li key={c.id} className="flex items-start gap-3 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[14px] font-medium">{c.name}</h3>
                    <Tag tone={badge.tone} className="!whitespace-normal">{badge.label}</Tag>
                  </div>
                  <p className="mt-1 text-[13px] leading-relaxed text-muted">{c.description}</p>
                  <div className="mt-1.5 text-[12.5px] leading-relaxed">
                    {total > 0 && <a href="#linked-accounts" className="mr-2 underline decoration-line-strong underline-offset-4 hover:decoration-fg"
                      onClick={() => { setFilter(c.id); setClient(''); setSearch(''); setLimit(PAGE_SIZE); }}>
                      {c.enabled ? `${enabled} of ${total} enabled` : `${total} mapped`}
                    </a>}
                    {!checking && guidance(c, status)}
                  </div>
                </div>
                {editable && <Switch checked={c.enabled} label={`Enable ${c.name} in Koup`} onChange={() => prompt(c, 'connection')} disabled={busy || checking} />}
              </li>
            );
          })}
        </ul>
      </Section>
      <div id="linked-accounts" className="scroll-mt-4">
        <Section title="Client mappings" description="Choose a client to check missing accounts and locations. Only mappings Koup can read in the synced copy are shown. Report data for each date needs a separate check. Client and specialist permissions still apply." className="!py-2">
          <div className="mb-3 grid gap-2 @md:grid-cols-2">
            <Select aria-label="Filter by client" value={client} onChange={e => { setClient(e.target.value); setLimit(PAGE_SIZE); }}>
              <option value="">All clients</option>
              {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name}</option>)}
            </Select>
            <Select aria-label="Filter by source" value={filter} onChange={e => { setFilter(e.target.value); setLimit(PAGE_SIZE); }}>
              <option value="">All sources</option>
              {sources.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            <Input className="@md:col-span-2" type="search" aria-label="Search client mappings" placeholder="Search clients, accounts or locations" value={search} onChange={e => { setSearch(e.target.value); setLimit(PAGE_SIZE); }} />
          </div>
          {client && <ul className="mb-3 space-y-1 rounded-xl bg-sunken px-3 py-2 text-[13px]">
            {sources.filter(c => !filter || c.id === filter).map(c => {
              const { status, total, enabled } = mappingStatus(c, accounts, client);
              const badge = sourceBadge(c, status, checking);
              return <li key={c.id}>
                <div className="flex flex-wrap items-center gap-2">
                  {c.name} <Tag tone={badge.tone} className="!whitespace-normal">{badge.label}</Tag>{total > 0 && c.enabled && `${enabled}/${total}`}
                </div>
                {!checking && status !== 'enabled' && <span className="block text-[12.5px] text-muted">{guidance(c, status)}</span>}
              </li>;
            })}
          </ul>}
          <p className="mb-2 text-[12.5px] leading-relaxed text-muted">Sync times appear only for enabled ad accounts within your client and query permissions. A form sync cannot confirm spend.</p>
          {filtered.length === 0 ? (
            <EmptyState icon="link" title={unreadable ? 'Mapping inventory unavailable' : 'No matching mappings'}>
              {unreadable ? 'Check access to the synced copy and try again.' : 'Check the filters or ask the Platform team to verify the mapping.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {filtered.slice(0, limit).map((a) => {
                const parent = names.get(a.platform);
                const status = checking ? 'pending' : accountStatus(a, parent);
                const badge = statusBadges[status];
                const evidence = syncEvidence(a, parent);
                return (
                  <li key={`${a.platform}/${a.clientId}/${a.id}`} className="flex items-center gap-2 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 break-words text-[13.5px] font-medium">{a.clientName}</p>
                        <Tag tone={badge.tone} className="!whitespace-normal">{badge.label}</Tag>
                      </div>
                      <p className="text-[12.5px] text-muted [overflow-wrap:anywhere]">{parent?.name ?? a.platform} · {a.name}</p>
                      {status === 'mapped' && <p className="text-[12.5px] text-muted">
                        {a.platform === 'ghl' ? 'Location mapped' : a.lastSyncedAt !== undefined ? 'Account readable' : 'Account read access unverified'}
                        {' · '}{evidence ? `${evidence.spend ? 'Meta spend' : 'Account'} sync recorded ${evidence.at.slice(0, 16).replace('T', ' ')} UTC` : 'Freshness unknown'}
                      </p>}
                    </div>
                    {editable && <Switch label={`Enable ${a.name} for ${a.clientName}`} checked={a.enabled} disabled={busy || checking || !parent?.enabled} onChange={() => prompt(a, 'account')} />}
                  </li>
                );
              })}
            </ul>
          )}
          {filtered.length > limit && (
            <Button className="mt-3" onClick={() => setLimit((n) => n + PAGE_SIZE)}>Show more · {filtered.length - limit} remaining</Button>
          )}
        </Section>
      </div>
      {pending && (
        <Modal open onClose={() => { if (!busy) setPending(null); }} title={`${pending.enabled ? 'Enable' : 'Disable'} ${pending.name} in Koup?`}
          description={pending.enabled
            ? 'Koup can use readable records for people with matching permissions. Enabling this does not refresh data or fix a missing mapping.'
            : 'Future reads will exclude these records. Earlier written answers remain. Source changes alone do not pause brief schedules.'}
          footer={<><Button variant="ghost" disabled={busy} onClick={() => setPending(null)}>Cancel</Button><Button variant={pending.enabled ? 'primary' : 'danger'} busy={busy} onClick={() => void change()}>{pending.enabled ? 'Enable' : 'Disable'}</Button></>}>
          {!pending.enabled && <p className="text-[13px] leading-relaxed">
            {pending.kind === 'connection' && pending.platform !== 'square' && 'This affects all clients. Individual mapping choices are kept. '}
            {pending.platform === 'ghl' ? 'Even one disabled location blocks direct booking counts, reports that require full GHL coverage, and GHL report details for the affected client.'
              : pending.platform === 'square' ? 'Square payment and refund reports will be unavailable.'
              : pending.platform === 'meta' ? 'Meta reports may be partial. Meta report details, lead quality and booking attribution will be unavailable for affected clients.'
              : 'Ad reports may show partial results. Booking attribution can become unavailable.'}
            {pending.kind === 'account' && ' Authorized queries can still read records from other enabled mappings.'}
          </p>}
          {failure && <InlineError>{failure}</InlineError>}
        </Modal>
      )}
    </div>
  );
}
