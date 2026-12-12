'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { num } from '@/lib/format';
import { useAsync, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, cx, Dot, ErrorState, FilterPill, Notice, PageTitle, Skeleton, useToast } from '../ui';
import { studioApi, type StudioAgent, type WorkItem } from './api';
import { studioName } from './directory';
import { AgentMark, Block, DayChart, LiveText, OwnerOnly, Stats, useLiveReload, useOwner, WorkList } from './parts';

export function ActivityView() { return <Suspense fallback={null}><ActivityRoute /></Suspense>; }
function ActivityRoute() {
  const owner = useOwner();
  const agentId = useSearchParams().get('agent') ?? '';
  return owner ? <Activity key={agentId} agentId={agentId} /> : <OwnerOnly />;
}

function Activity({ agentId }: { agentId: string }) {
  const { live } = useApp();
  const router = useRouter();
  const toast = useToast();
  const now = useNow(1000);
  const overview = useAsync(() => studioApi.overview(), 'activity');
  const work = useAsync(async () => {
    const [active, recent] = await Promise.all([studioApi.work({ state: 'active', agentId, limit: 50 }), studioApi.work({ state: 'recent', agentId, limit: 25 })]);
    return { active: active.items, recent };
  }, agentId);
  // Older pages keep their own cursor. The live refresh only replaces the first page.
  const [older, setOlder] = useState<{ items: WorkItem[]; cursor: string | null } | null>(null);
  const [more, setMore] = useState(false);
  useLiveReload(async () => { await Promise.all([overview.reload(), work.reload()]); });

  const agents = overview.data?.agents ?? [];
  const shown = agentId ? agents.filter((a) => a.id === agentId) : agents;
  const sum = (f: (a: StudioAgent) => number) => shown.reduce((n, a) => n + f(a), 0);
  const busy = shown.filter((a) => a.counts.running + a.counts.queued + a.counts.waiting > 0).sort((a, b) => b.counts.running - a.counts.running || b.counts.queued - a.counts.queued);
  const first = work.data?.recent;
  const cursor = older ? older.cursor : first?.nextCursor ?? null;
  const seen = new Set((first?.items ?? []).map(keyOf));
  const recent = first ? [...first.items, ...(older?.items ?? []).filter((w) => !seen.has(keyOf(w)))] : null;
  const loadMore = async () => {
    if (!cursor || !first) return;
    setMore(true);
    try {
      const page = await studioApi.work({ state: 'recent', agentId, limit: 25, cursor });
      // Keep the rows already on screen: the first page moves as new work finishes.
      setOlder((o) => ({ items: [...(o?.items ?? first.items), ...page.items], cursor: page.nextCursor }));
    } catch (e) { toast('danger', errorMessage(e)); }
    setMore(false);
  };

  const failed = !overview.data && overview.error != null ? overview.error : !work.data && work.error != null ? work.error : null;
  return (
    <div className="scroll-y h-full min-h-0">
      <div className="mx-auto w-full max-w-[960px] px-4 pb-16 pt-5 sm:px-8 sm:pt-8">
        <PageTitle sub={<span className="inline-flex items-center gap-2"><Dot tone={live ? 'ok' : 'neutral'} />{live ? 'Live' : 'Connecting to live updates'}</span>}
          actions={<FilterPill label="Agent" allLabel="All agents" value={agentId} onChange={(v) => router.replace(v ? `/activity?agent=${encodeURIComponent(v)}` : '/activity', { scroll: false })} options={agents.map((a) => ({ id: a.id, label: studioName(a) }))} />}>Activity</PageTitle>
        {overview.data?.paused && <Notice tone="danger" className="mt-4">The kill switch is on, so no agent is starting work.</Notice>}
        {failed != null ? <ErrorState error={failed} onRetry={() => { void overview.reload(); void work.reload(); }} /> : (
          <>
            {(overview.error != null || work.error != null) && <Notice tone="warn" icon="alert" className="mt-4">Live updates stopped. Showing the last loaded activity.</Notice>}
            <div className="mt-5"><Stats loading={!overview.data} items={[
              { label: 'Running now', value: sum((a) => (a.kind === 'ai' ? a.counts.running : 0)), tone: 'accent' }, { label: 'Queued', value: sum((a) => a.counts.queued) }, { label: 'Waiting', value: sum((a) => a.counts.waiting) },
              { label: 'Runs started · 7d', value: sum((a) => a.counts.runsWeek), hint: `${num(sum((a) => a.counts.runs))} in total` }, { label: 'Failed cards · 7d', value: sum((a) => a.counts.failedWeek), tone: 'danger' },
            ]} /></div>
            {!agentId && <div className="mt-4">{overview.data ? <DayChart days={overview.data.days} /> : <Skeleton className="h-[190px] rounded-2xl" />}</div>}

            {!agentId && busy.length > 0 && (
              <Block title="Workload by agent">
                <ul className="grid gap-2 sm:grid-cols-2">
                  {busy.map((a) => (
                    <li key={a.id}><Link href={`/agents?id=${encodeURIComponent(a.id)}`} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 transition-colors hover:bg-hover">
                      <AgentMark agent={a} size={30} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] font-medium">{studioName(a)}</span><LiveText agent={a} /></span>
                      <span className="tabular shrink-0 text-right text-[12.5px] leading-relaxed text-muted"><span className={cx('block', a.counts.running > 0 && 'text-fg')}>{a.counts.running} running</span>{a.counts.queued} queued</span>
                    </Link></li>
                  ))}
                </ul>
              </Block>
            )}
            <Block title="Active work" sub={work.data && work.data.active.length === 50 ? 'Showing the first 50 cards.' : undefined}><WorkList items={work.data?.active ?? null} now={now} showAgent={!agentId} empty="Nothing in progress." /></Block>
            <Block title="Recent work">
              <WorkList items={recent} now={now} showAgent={!agentId} empty="Nothing finished yet." />
              {cursor && <div className="mt-4 text-center"><Button busy={more} onClick={() => void loadMore()}>Show older work</Button></div>}
            </Block>
          </>
        )}
      </div>
    </div>
  );
}
const keyOf = (w: WorkItem) => w.cardId ?? `${w.agentId}/${w.createdAt}/${w.finishedAt}`;
