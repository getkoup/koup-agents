'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { duration, num, timeAgo } from '@/lib/format';
import { useAsync, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, cx, EmptyState, ErrorState, FilterPill, Input, Notice, PageTitle, Segmented, Skeleton, Tag, useToast } from '../ui';
import { AgentDetailView } from './AgentDetailView';
import { studioApi, type LiveState, type StudioAgent } from './api';
import { CreateAgent } from './CreateAgent';
import { agentTotals, matchesAgent, matchesType, studioName, successRate, type AgentType } from './directory';
import { AgentMark, LIVE_LABEL, LiveText, OwnerOnly, roleLabel, Stats, useLiveReload, useOwner } from './parts';
import { ProposalsInbox } from './Proposals';

export function AgentsView() { return <Suspense fallback={null}><AgentsRoute /></Suspense>; }

function AgentsRoute() {
  const owner = useOwner();
  const params = useSearchParams();
  if (!owner) return <OwnerOnly />;
  return <Agents id={params.get('id')} setup={params.get('section') === 'setup'} view={params.get('view') === 'proposals' ? 'proposals' : 'agents'} />;
}

const KINDS: { id: AgentType; label: string }[] = [{ id: 'ai', label: 'AI agents' }, { id: 'system', label: 'System agents' }, { id: 'custom', label: 'Custom agents' }, { id: 'human', label: 'People' }, { id: 'code', label: 'Automatic checks' }];
const STATES: LiveState[] = ['working', 'queued', 'waiting', 'idle', 'paused', 'off'];

function Agents({ id, setup, view }: { id: string | null; setup: boolean; view: 'agents' | 'proposals' }) {
  const { refreshAgents } = useApp();
  const router = useRouter();
  const toast = useToast();
  const { data, error, loading, reload } = useAsync(() => studioApi.overview(), 'overview');
  useLiveReload(reload);
  const now = useNow(5000);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<AgentType | ''>('');
  const [state, setState] = useState<LiveState | ''>('');
  const [creating, setCreating] = useState(false);

  if (id) return <AgentDetailView key={id} id={id} openSetup={setup} onBack={() => router.push('/agents', { scroll: false })} onChanged={() => void reload()} />;

  const all = data?.agents ?? [];
  const totals = agentTotals(all);
  const list = all.filter((a) => matchesType(a, kind) && (!state || a.live === state) && matchesAgent(a, search));
  const sum = (f: (a: StudioAgent) => number) => all.reduce((n, a) => n + f(a), 0);
  const filtered = !!(search.trim() || kind || state);

  return (
    <div className="scroll-y h-full min-h-0">
      <div className="mx-auto w-full @container max-w-[1120px] px-4 pb-16 pt-5 sm:px-8 sm:pt-8">
        <PageTitle sub="Open an agent to see performance and recent work, or manage its rules and skills."
          actions={<><Link href="/activity" className="text-[13px] text-muted hover:text-fg">All activity</Link><Button variant="primary" disabled={!data} onClick={() => setCreating(true)}><Icon name="plus" size={14} />Create agent</Button></>}>Agents</PageTitle>
        {data?.paused && <Notice tone="danger" className="mt-4">The kill switch is on, so no agent is starting work.</Notice>}
        {error != null && data && <Notice tone="warn" icon="alert" className="mt-4">Live updates stopped. Showing the last loaded numbers.</Notice>}
        <div className="mt-5">
          <Segmented label="View" value={view} onChange={(v) => router.replace(v === 'proposals' ? '/agents?view=proposals' : '/agents', { scroll: false })}
            options={[{ id: 'agents', label: 'All agents' }, { id: 'proposals', label: 'Proposals', count: data?.pendingSuggestions || undefined }]} />
        </div>

        {view === 'proposals' ? <div className="mt-5 max-w-[760px]"><ProposalsInbox onReviewed={() => void reload()} /></div> : !data && !loading ? <ErrorState error={error} onRetry={() => void reload()} /> : (
          <>
            <div className="mt-5"><Stats loading={!data} items={[
              { label: 'AI agents', value: totals.total, hint: data ? `${totals.system} system · ${totals.custom} custom` : undefined },
              { label: 'Running now', value: totals.instances, hint: data ? (totals.active ? `Across ${totals.active} ${totals.active === 1 ? 'agent' : 'agents'}` : 'No active runs') : undefined, tone: 'accent' },
              { label: 'Queued', value: sum((a) => a.counts.queued) }, { label: 'Waiting', value: sum((a) => a.counts.waiting) },
              { label: 'Runs', value: sum((a) => a.counts.runs), hint: `${num(sum((a) => a.counts.runsWeek))} in the last 7 days` }, { label: 'Cards created', value: sum((a) => a.counts.cards), hint: `${num(sum((a) => a.counts.cardsWeek))} in the last 7 days` },
            ]} /></div>

            <div className="mt-6 flex flex-wrap items-center gap-1 border-b border-line pb-3" role="search" aria-label="Agent filters">
              <div className="relative mr-1 w-full sm:w-[264px]"><Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" /><Input type="search" aria-label="Find an agent" placeholder="Search agents, teams or models" className="!h-8 !pl-8" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
              <FilterPill label="Type" allLabel="All types" value={kind} onChange={setKind} options={KINDS.map((k) => ({ ...k, hint: num(all.filter((a) => matchesType(a, k.id)).length) }))} />
              <FilterPill label="Status" allLabel="Any status" value={state} onChange={setState} options={STATES.map((s) => ({ id: s, label: LIVE_LABEL(s) }))} />
              {filtered && <Button size="sm" variant="ghost" onClick={() => { setSearch(''); setKind(''); setState(''); }}>Clear</Button>}
              {data && <span role="status" className="tabular ml-auto text-[12.5px] text-muted">{filtered && `${num(list.length)} of `}{num(all.length)} roles</span>}
            </div>

            {!data ? <div className="flex flex-col gap-3 pt-4">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
              : !list.length ? <EmptyState icon="search" title="No agents match">Try another name or clear the filters.</EmptyState> : (
                <>
                  <div aria-hidden="true" className={cx(GRID, 'hidden py-2 text-[12px] text-faint @4xl:grid')}><span>Agent</span><span>Status</span><span className="text-right">Running</span><span className="text-right">Queued</span><span className="text-right">Runs</span><span className="text-right">Cards</span><span className="text-right">Last run</span><span /></div>
                  <ul className="divide-y divide-line border-line @4xl:border-y">{list.map((a) => <AgentRow key={a.id} a={a} now={now} />)}</ul>
                </>
              )}
          </>
        )}
      </div>
      {creating && data && <CreateAgent templates={data.templates} onClose={() => setCreating(false)} onCreated={(newId, name) => {
        setCreating(false); toast('ok', `${name} is ready. Only you can use it until you give people access.`); void reload(); void refreshAgents(); router.push(`/agents?id=${encodeURIComponent(newId)}`);
      }} />}
    </div>
  );
}

const GRID = 'grid-cols-[minmax(0,1fr)_94px_58px_54px_54px_54px_72px_128px] items-center gap-x-3 px-2';
function AgentRow({ a, now }: { a: StudioAgent; now: number }) {
  const c = a.counts;
  const name = studioName(a);
  const cell = (label: string, value: string | number, strong?: boolean) => (
    <span className={cx('tabular text-[13px] @4xl:text-right', strong ? 'font-medium text-accent' : value === 0 || value === '0' ? 'text-faint' : 'text-fg')}><span className="mr-1 text-muted @4xl:sr-only">{label}</span>{value}</span>
  );
  return (
    <li className={cx('relative flex flex-col gap-2.5 rounded-lg py-3.5 transition-colors hover:bg-hover @4xl:grid', GRID)}>
      <div className="flex min-w-0 items-center gap-3 self-stretch">
        <AgentMark agent={a} />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Link href={`/agents?id=${encodeURIComponent(a.id)}`} className="truncate text-[14px] font-medium after:absolute after:inset-0">{name}</Link>
            <Tag>{a.kind === 'ai' ? (a.custom ? 'Custom' : 'System') : roleLabel(a)}</Tag>
            {a.pendingSuggestions > 0 && <Tag tone="accent">{a.pendingSuggestions} {a.pendingSuggestions === 1 ? 'proposal' : 'proposals'}</Tag>}
          </p>
          <p className="truncate text-[12.5px] text-muted">{a.id === 'mother' ? `${a.name} · Coordinates requests for the whole team` : a.description}</p>
          {a.kind === 'ai' && c.succeededWeek + c.unsuccessfulWeek > 0 && (
            <p className="mt-0.5 text-xs text-muted">Last 7 days · {successRate(c)} succeeded{c.avgSuccessMsWeek != null && ` · ${duration(c.avgSuccessMsWeek)} per successful run`}</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 self-stretch pl-[46px] @4xl:contents">
        <LiveText agent={a} showInstances={false} />
        {cell(a.kind === 'ai' ? 'Instances' : 'In progress', num(c.running), c.running > 0)}{cell('Queued', num(c.queued))}{cell('Runs', a.kind === 'ai' ? num(c.runs) : '–')}{cell('Cards', num(c.cards))}
        <span className="hidden text-right text-[12.5px] text-muted @4xl:block">{a.kind === 'ai' ? timeAgo(a.lastRunAt, now) : '–'}</span>
      </div>
      {a.kind === 'ai' && <div className="relative z-10 flex w-fit items-center justify-end gap-1 self-start @4xl:self-center pl-[46px] @4xl:justify-self-end @4xl:pl-0">
        <Link href={`/agents?id=${encodeURIComponent(a.id)}&section=setup`} aria-label={`Setup for ${name}`} className="inline-flex h-7 items-center rounded-lg border border-line px-2 text-[13px] font-medium hover:bg-active">Setup</Link>
        {a.canChat && <Link href={`/?agent=${encodeURIComponent(a.id)}`} aria-label={`Chat with ${name}`} className="relative z-10 inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted hover:bg-active hover:text-fg"><Icon name="chat" size={13} />Chat</Link>}
      </div>}
    </li>
  );
}
