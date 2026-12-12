'use client';
import { useCallback, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, EmptyState, ErrorState, Notice, Segmented, Skeleton, useNarrow } from '../ui';
import { Icon } from '../icons';
import { briefsApi } from './api';
import { BriefDetail } from './BriefDetail';
import { BriefList } from './BriefList';
import { isDays, isTime, isZone } from './format';
import { ScheduleForm, type Prefill } from './ScheduleForm';

/** /briefs. The URL holds the state: ?brief=<id>, or ?new=1 with client, time, zone and days filled in by chat. */
export function BriefsView() {
  const app = useApp();
  const router = useRouter();
  const params = useSearchParams();
  const narrow = useNarrow();
  const owner = app.session.user.canKillSwitch;
  const readOnly = !!app.session.viewingAs;
  const [scope, setScope] = useState<'mine' | 'team'>('mine');
  const { data, error, reload } = useAsync(() => briefsApi.list(scope), scope);
  const refresh = useCallback(() => { void reload(); }, [reload]);

  const creating = params.get('new') === '1' && !readOnly;
  const wanted = params.get('client')?.trim();
  const briefs = data?.briefs ?? [];
  const forClient = wanted ? briefs.find((b) => b.client.id === wanted || b.client.name.toLowerCase() === wanted.toLowerCase()) : undefined;
  const selectedId = creating ? undefined : params.get('brief') ?? forClient?.id ?? (narrow ? undefined : briefs[0]?.id);
  const detail = creating || !!selectedId;

  const time = params.get('time'), zone = params.get('zone'), days = params.get('days');
  const prefill: Prefill = { client: wanted, time: isTime(time) ? time : undefined, timezone: isZone(zone) ? zone : undefined, days: isDays(days) ? days : undefined };
  const go = (query: string) => router.push(`/briefs${query}`, { scroll: false });

  return (
    <div className="flex h-full min-h-0">
      {(!narrow || !detail) && (
        <aside aria-label="Briefs" className="flex min-h-0 w-full flex-col border-line md:w-[340px] md:shrink-0 md:border-r">
          <div className="flex shrink-0 items-end justify-between gap-2 px-5 pb-3 pt-5 md:pt-7">
            <div className="min-w-0">
              <h1 className="font-display text-[26px] leading-tight">Briefs</h1>
              <p className="mt-0.5 text-[13px] text-muted">Client reports on your schedule</p>
            </div>
            {!readOnly && <Button size="sm" variant="primary" onClick={() => go('?new=1')}><Icon name="plus" size={13} />New</Button>}
          </div>
          {owner && <div className="shrink-0 px-5 pb-2"><Segmented size="sm" label="Whose briefs" value={scope} onChange={setScope} options={[{ id: 'mine', label: 'Mine' }, { id: 'team', label: 'Everyone' }]} /></div>}
          <div className="scroll-y min-h-0 flex-1 px-2.5 pb-6">
            {app.killSwitch?.enabled && <Notice tone="warn" icon="alert" className="mx-2.5 mb-3 mt-1">The kill switch is on. No brief runs until it is turned off.</Notice>}
            {error && !data ? <ErrorState error={error} onRetry={refresh} compact />
              : !data ? <div className="flex flex-col gap-1 px-2.5">{[0, 1, 2].map((i) => <div key={i} className="flex flex-col gap-2 py-3"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-full" /></div>)}</div>
              : briefs.length ? <BriefList briefs={briefs} selectedId={selectedId} showPeople={scope === 'team'} onSelect={(b) => go(`?brief=${b.id}`)} />
              : narrow && <Empty onNew={readOnly ? undefined : () => go('?new=1')} />}
          </div>
        </aside>
      )}
      {(!narrow || detail) && (
        <section aria-label={creating ? 'New brief' : 'Brief'} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {narrow && <div className="flex h-11 shrink-0 items-center px-2"><Button variant="ghost" size="sm" onClick={() => go('')}><Icon name="arrowLeft" size={14} />Briefs</Button></div>}
          <div className="scroll-y min-h-0 flex-1">
            <div className={`@container mx-auto w-full px-5 pb-16 pt-4 md:pt-7 ${creating ? 'max-w-[560px]' : 'max-w-[860px]'}`}>
              {creating ? (
                <ScheduleForm key={params.toString()} prefill={prefill} onCancel={() => go('')}
                  onSaved={(b) => { if (!b.mine && scope === 'mine') setScope('team'); else refresh(); router.replace(`/briefs?brief=${b.id}`, { scroll: false }); }} />
              ) : selectedId ? (
                <BriefDetail key={selectedId} id={selectedId} reportId={params.get('report') ?? undefined} onChanged={refresh} onDeleted={() => { refresh(); router.replace('/briefs', { scroll: false }); }} />
              ) : data && <Empty onNew={readOnly ? undefined : () => go('?new=1')} />}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

const Empty = ({ onNew }: { onNew?: () => void }) => (
  <EmptyState icon="calendar" title="No briefs yet" action={onNew && <Button variant="primary" size="sm" onClick={onNew}>New brief</Button>}>
    Pick a client and a time. Each brief compares the latest days with the days before and is saved here for you.
  </EmptyState>
);
