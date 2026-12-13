'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentKind } from '@koup-agents/contracts';
import { duration, KIND_LABEL, num, timeAgo } from '@/lib/format';
import { useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { useOpenCard } from '../cards/CardDrawer';
import { StatusText } from '../cards/parts';
import { Icon } from '../icons';
import { cx, Dot, EmptyState, plainName, Segmented, Skeleton, type Tone } from '../ui';
import { studioName } from './directory';
import type { LiveState, StudioAgent, StudioDay, WorkItem } from './api';

/** The owner, in their own account. Viewing as someone else is always read-only. */
export function useOwner(): boolean {
  const { session } = useApp();
  return session.user.canKillSwitch && !session.viewingAs;
}
export function OwnerOnly() {
  return <EmptyState icon="lock" title="Only the owner can open this">Agent setup and workloads are managed by the owner. You can review agents in Settings.</EmptyState>;
}

/** Refetches when cards move, and on a slow timer for work that is not in your own board stream. */
export function useLiveReload(reload: () => Promise<void> | void, everyMs = 15_000) {
  const fn = useRef(reload);
  fn.current = reload;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useBoardEvents((ev) => {
    if ((ev.type !== 'card.updated' && ev.type !== 'kill_switch' && ev.type !== 'board.resumed') || timer.current) return;
    timer.current = setTimeout(() => { timer.current = null; void fn.current(); }, 1200);
  });
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void fn.current(); }, everyMs);
    return () => { clearInterval(t); if (timer.current) clearTimeout(timer.current); timer.current = null; };
  }, [everyMs]);
}

const AGENT_ICON: Record<string, string> = {
  mother: 'route', account_analyst: 'chart', meta_manager: 'layers', creative_head: 'brush', image_ads: 'sparkle', qc_agent: 'checkCircle',
  sales_manager: 'users', client_liaison: 'chats', safety_check: 'shield', safety_reviewer: 'shield', account_success: 'calendar',
};
export const ROLE_LABEL: Record<AgentKind, string> = { ai: 'System agent', human: 'Person', code: 'Automatic check' };
export const roleLabel = (a: { kind: AgentKind; custom: boolean }) => (a.custom ? 'Custom agent' : ROLE_LABEL[a.kind]);

export function AgentMark({ agent, size = 34 }: { agent: { id: string; kind: AgentKind; custom: boolean; enabled: boolean; templateId?: string | null }; size?: number }) {
  const name = AGENT_ICON[agent.id] ?? AGENT_ICON[agent.templateId ?? ''] ?? (agent.kind === 'human' ? 'user' : agent.kind === 'code' ? 'shield' : 'bot');
  return (
    <span aria-hidden="true" style={{ width: size, height: size }}
      className={cx('inline-flex shrink-0 items-center justify-center rounded-[10px]', !agent.enabled ? 'bg-sunken text-faint' : agent.custom ? 'bg-accent-soft text-accent' : 'bg-active text-fg')}>
      <Icon name={name} size={Math.round(size * 0.5)} />
    </span>
  );
}

const LIVE: Record<LiveState, { label: string; tone: Tone }> = {
  working: { label: 'Working', tone: 'accent' }, queued: { label: 'Queued', tone: 'warn' }, waiting: { label: 'Waiting', tone: 'warn' },
  idle: { label: 'Idle', tone: 'neutral' }, paused: { label: 'Paused', tone: 'danger' }, off: { label: 'Off', tone: 'lock' },
};
export const LIVE_LABEL = (s: LiveState) => LIVE[s].label;
export function LiveText({ agent, className, showInstances = true }: { agent: StudioAgent; className?: string; showInstances?: boolean }) {
  const s = LIVE[agent.live];
  const n = agent.counts.running;
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px]', agent.live === 'working' ? 'text-fg' : 'text-muted', className)}>
      <Dot tone={s.tone} />{s.label}{showInstances && agent.live === 'working' && agent.kind === 'ai' && n > 1 && <span className="tabular text-muted">{n} instances</span>}
    </span>
  );
}

export function Stats({ items, loading }: { items: { label: string; value: number | string; hint?: string; tone?: Tone }[]; loading?: boolean }) {
  return (
    <div className="@container">
      <dl className={cx('grid overflow-hidden rounded-2xl border border-line bg-surface',
        items.length === 3 ? 'grid-cols-3' : 'grid-cols-2 @lg:grid-cols-3',
        items.length === 6 && '@3xl:grid-cols-6', items.length === 5 && '@2xl:grid-cols-5')}>
        {items.map((s) => (
          <div key={s.label} className="-mb-px -mr-px border-b border-r border-line px-4 py-3.5">
            <dt className="text-[12.5px] text-muted">{s.label}</dt>
            <dd className="mt-0.5 font-display text-[26px] leading-tight text-fg">
              {loading ? <Skeleton className="my-1 h-6 w-12" /> : <span className="inline-flex items-center gap-2">{typeof s.value === 'number' ? num(s.value) : s.value}{s.tone && typeof s.value === 'number' && s.value > 0 && <Dot tone={s.tone} />}</span>}
            </dd>
            {s.hint && <dd className="text-[12px] text-faint">{s.hint}</dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}

const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
/** One measure at a time, so there is one axis and one colour. Values are also in a table for screen readers. */
export function DayChart({ days }: { days: StudioDay[] }) {
  const [measure, setMeasure] = useState<'runs' | 'cards'>('runs');
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => d[measure]));
  const shown = hover === null ? null : days[hover];
  const total = days.reduce((n, d) => n + d[measure], 0);
  const noun = measure === 'runs' ? 'runs' : 'cards created';
  return (
    <figure className="rounded-2xl border border-line bg-surface px-4 pb-3 pt-3.5">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px]"><span className="font-medium">Last 14 days</span><span className="tabular text-muted" aria-live="off"> · {shown ? `${dayLabel(shown.day)}: ${num(shown[measure])} ${noun}` : `${num(total)} ${noun}`}</span></span>
        <Segmented label="Measure" size="sm" value={measure} onChange={setMeasure} options={[{ id: 'runs', label: 'Runs' }, { id: 'cards', label: 'Cards' }]} />
      </figcaption>
      <div aria-hidden="true" className="relative mt-3 flex h-[112px] items-stretch border-b border-line-strong" onMouseLeave={() => setHover(null)}>
        <span className="tabular pointer-events-none absolute -top-0.5 left-0 text-[11px] text-faint">{num(max)}</span>
        {days.map((d, i) => (
          <div key={d.day} onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} className={cx('flex flex-1 items-end justify-center rounded-t-md px-px pt-4', hover === i && 'bg-hover')}>
            {d[measure] > 0 && <span className="w-full max-w-[22px] rounded-t-[4px] bg-accent" style={{ height: `${Math.max(3, (d[measure] / max) * 100)}%` }} />}
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="mt-1.5 flex justify-between text-[11.5px] text-faint"><span>{days[0] && dayLabel(days[0].day)}</span><span>Today</span></div>
      <table className="sr-only"><caption>Activity per day</caption><thead><tr><th>Day</th><th>Runs</th><th>Cards created</th></tr></thead>
        <tbody>{days.map((d) => <tr key={d.day}><th scope="row">{dayLabel(d.day)}</th><td>{d.runs}</td><td>{d.cards}</td></tr>)}</tbody></table>
    </figure>
  );
}

export function WorkRow({ item, now, showAgent = true }: { item: WorkItem; now: number; showAgent?: boolean }) {
  const open = useOpenCard();
  const started = item.startedAt ?? item.createdAt;
  const later = item.notBefore && new Date(item.notBefore).getTime() > now;
  const when = item.finishedAt ? timeAgo(item.finishedAt, now)
    : item.status === 'running' ? duration(Math.max(1000, Math.floor((now - new Date(started).getTime()) / 1000) * 1000)).replace('.0s', 's')
      : later ? `from ${new Date(item.notBefore!).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : timeAgo(item.createdAt, now);
  const meta = [showAgent ? studioName({ id: item.agentId, name: item.agentName }) : null, !item.private && KIND_LABEL[item.kind], item.clientName, item.person ? plainName(item.person) : null].filter(Boolean).join(' · ');
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-[13.5px]">
          {item.private && <Icon name="lock" size={12} className="shrink-0 text-faint" />}
          <span className={cx('truncate', item.private && 'text-muted')}>{item.title}</span>
        </span>
        {meta && <span className="truncate text-[12.5px] text-muted">{meta}</span>}
        {!item.private && (item.model || item.tokens != null) && <span className="truncate text-xs text-faint">
          {[item.model, item.tokens != null && `${num(item.tokens)} tokens`].filter(Boolean).join(' · ')}
        </span>}
        {(item.error || (item.status === 'running' && item.progress)) && <span className={cx('line-clamp-1 text-[12.5px]', item.error ? 'text-danger' : 'text-faint')}>{item.error ?? item.progress}</span>}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <StatusText status={item.status} />
        <span className="tabular text-[12px] text-faint">{when}{item.finishedAt && item.durationMs != null ? ` · ran ${duration(item.durationMs)}` : ''}</span>
      </span>
    </>
  );
  const cls = 'flex w-full items-start gap-3 px-2 py-3 text-left';
  return (
    <li>{item.cardId
      ? <button type="button" onClick={() => open(item.cardId!)} aria-label={`Open card: ${item.title}`} className={cx(cls, 'rounded-lg transition-colors hover:bg-hover')}>{body}</button>
      : <div className={cls} title="The subject of a private chat stays with the person who asked.">{body}</div>}</li>
  );
}
export function WorkList({ items, now, empty, showAgent }: { items: WorkItem[] | null; now: number; empty: string; showAgent?: boolean }) {
  if (!items) return <div className="flex flex-col gap-3 py-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>;
  if (!items.length) return <p className="border-y border-line py-8 text-center text-[13px] text-faint">{empty}</p>;
  return <ul className="divide-y divide-line border-y border-line">{items.map((w, i) => <WorkRow key={w.cardId ?? `${w.agentId}-${w.createdAt}-${i}`} item={w} now={now} showAgent={showAgent} />)}</ul>;
}

export function Block({ title, sub, right, children, className }: { title: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('mt-8', className)}>
      <div className="mb-2.5 flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0"><h2 className="text-[15px] font-semibold">{title}</h2>{sub && <p className="mt-0.5 max-w-[64ch] text-[13px] leading-relaxed text-muted">{sub}</p>}</div>{right}
      </div>
      {children}
    </section>
  );
}
