'use client';
import { useState } from 'react';
import { errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Dot, EmptyState, ErrorState, InlineError, Input, LoadingBlock, Modal, Notice, Section, Select, Switch, Tag, useToast } from '../ui';

interface Connection {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  mode: string;
  accountCount: number | null;
  accessible?: boolean;
}
interface Account {
  id: string;
  clientId: string;
  clientName: string;
  platform: string;
  name: string;
  enabled: boolean;
}
interface Sources { connections: Connection[]; accounts: Account[] }
type Change = { id: string; name: string; enabled: boolean; kind: 'connection' | 'account' };
const PAGE_SIZE = 20;

export function Connections() {
  const { session } = useApp();
  const editable = session.user.canKillSwitch && !session.viewingAs;
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => request<Sources>('GET', '/connections'), 'connections');
  const [pending, setPending] = useState<Change | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  if (loading && !data) return <LoadingBlock rows={6} />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void reload()} />;

  const { connections, accounts } = data;
  const names = new Map(connections.map((c) => [c.id, c]));
  const query = search.trim().toLowerCase();
  const filtered = accounts.filter((a) => (!filter || a.platform === filter)
    && `${a.clientName} ${a.name} ${names.get(a.platform)?.name ?? a.platform}`.toLowerCase().includes(query));
  const active = accounts.filter((a) => a.enabled && names.get(a.platform)?.enabled).length;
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
    setPending({ id: row.id, kind, name: row.name, enabled: !row.enabled });
  };

  return (
    <div className="space-y-4">
      <Notice icon={editable ? 'info' : 'lock'}>
        {editable ? 'Link or unlink synced data in Koup. Your provider accounts and credentials stay unchanged.' : 'Only the Owner can change connections. Client permissions are managed in People & access.'}
      </Notice>
      <Section title="Connected apps" className="!py-2" actions={<Button variant="ghost" size="sm" onClick={() => void reload()}><Icon name="refresh" size={14} />Refresh</Button>}>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
          {connections.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-3 py-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sunken text-muted"><Icon name={c.id === 'ghl' ? 'group' : 'chart'} size={19} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[14px] font-medium">{c.name}</h3>
                  <Tag>{c.mode}</Tag>
                </div>
                <p className="mt-1 text-[13px] leading-relaxed text-muted">{c.description}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-muted">
                  <span className="flex items-center gap-1.5"><Dot tone={!c.enabled ? 'neutral' : c.accessible === false ? 'warn' : 'ok'} />
                    {!c.enabled ? 'Disabled' : c.accessible === false ? 'Source access required' : 'Enabled'}
                  </span>
                  {c.accountCount === null ? (c.accessible === false
                    ? 'The reporting connection cannot read these records yet.' : 'Access follows each client’s location mapping.') : c.accountCount > 0 ? (
                    <a href="#linked-accounts" className="text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg" onClick={() => { setFilter(c.id); setSearch(''); setLimit(PAGE_SIZE); }}>
                      {c.accountCount} synced {c.accountCount === 1 ? 'account' : 'accounts'}
                    </a>
                  ) : 'No synced accounts'}
                </div>
              </div>
              {editable && <Switch checked={c.enabled} label={`Enable ${c.name}`} onChange={() => prompt(c, 'connection')} disabled={busy} />}
            </li>
          ))}
        </ul>
      </Section>
      <div id="linked-accounts" className="scroll-mt-4">
        <Section title="Client accounts" description={`${active} of ${accounts.length} accounts available to agents with client access.`} className="!py-2">
          <div className="mb-3 grid gap-2 @md:grid-cols-[1fr_170px]">
            <Input type="search" aria-label="Search client accounts" placeholder="Search clients or accounts" value={search} onChange={(e) => { setSearch(e.target.value); setLimit(PAGE_SIZE); }} />
            <Select aria-label="Filter by app" value={filter} onChange={(e) => { setFilter(e.target.value); setLimit(PAGE_SIZE); }}>
              <option value="">All apps</option>
              {connections.filter(c=>c.accountCount!==null).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          {filtered.length === 0 ? (
            <EmptyState icon="link" title={accounts.length ? 'No matching accounts' : 'No accounts synced'}>
              {accounts.length ? 'Try a different app or search term.' : 'Accounts will appear here after the source is synced.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {filtered.slice(0, limit).map((a) => {
                const parent = names.get(a.platform);
                const status = !parent?.enabled ? 'App off' : a.enabled ? 'Linked' : 'Unlinked';
                return (
                  <li key={a.id} className="flex items-center gap-3 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13.5px] font-medium">{a.clientName}</p>
                      <p className="text-[12.5px] text-muted [overflow-wrap:anywhere]">{parent?.name ?? a.platform} · {a.name}</p>
                    </div>
                    <Tag tone={a.enabled && parent?.enabled ? 'ok' : 'neutral'}>{status}</Tag>
                    {editable && <Switch label={`Link ${a.name} for ${a.clientName}`} checked={a.enabled} disabled={busy || !parent?.enabled} onChange={() => prompt(a, 'account')} />}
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
        <Modal open onClose={() => { if (!busy) setPending(null); }} title={`${pending.enabled ? 'Connect' : 'Disconnect'} ${pending.name}?`}
          description={pending.enabled
            ? 'This allows Koup to use readable records for people with matching client and agent permissions. It cannot grant missing source access.'
            : pending.kind === 'connection'
              ? 'Agents will lose access to all accounts from this app. Individual account choices are kept for reconnection.'
              : 'Koup will stop using this account for future requests. The provider account stays intact.'}
          footer={<><Button variant="ghost" disabled={busy} onClick={() => setPending(null)}>Cancel</Button><Button variant={pending.enabled ? 'primary' : 'danger'} busy={busy} onClick={() => void change()}>{pending.enabled ? 'Connect' : 'Disconnect'}</Button></>}>
          {failure && <InlineError>{failure}</InlineError>}
        </Modal>
      )}
    </div>
  );
}
