'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import type { Card } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { duration, STATUS_LABEL } from '@/lib/format';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { useOpenCard } from '../cards/CardDrawer';
import { Icon } from '../icons';
import { cx, Dot, ErrorState, IconButton, LoadingBlock, SectionLabel, Tag } from '../ui';
import { ToolStep } from './Activity';
import { toolLabel, type ChatState, type RunView } from './runs';

import { useAgentLabels } from './useAgentLabels';

function isActive(c: Card) {
  return c.lane !== 'done' && (!c.notBefore || Date.parse(c.notBefore) <= Date.now());
}

/** Initial scope is enforced by the API. Board updates also contain other shared, accessible client work. */
export function useMyWork() {
  const { session, live } = useApp();
  const userId = session.user.id;
  const work = useAsync(async () => {
    const { cards } = await api.cards({ mine: 1, live: 1, limit: 100 });
    return cards.filter(c => c.actingUserId === userId && isActive(c));
  }, userId);

  useBoardEvents((ev) => {
    if (ev.type === 'board.resumed') { void work.reload(); return; }
    if (ev.type !== 'card.updated' || ev.card.actingUserId !== userId) return;
    work.set(prev => {
      const rest = (prev ?? []).filter(c => c.id !== ev.card.id);
      return isActive(ev.card) ? [ev.card, ...rest].slice(0, 100) : rest;
    });
  });
  const cards = (work.data ?? []).filter(c => c.actingUserId === userId);
  const running = cards.filter(c => c.status === 'running').length;
  return { ...work, cards, running, live };
}

type Work = ReturnType<typeof useMyWork>;

function CardRow({ card, current }: { card: Card; current?: string }) {
  const { label } = useAgentLabels();
  const openCard = useOpenCard();
  const otherChat = card.conversationId && card.conversationId !== current;
  return (
    <div className="border-b border-line py-2.5 last:border-b-0">
      <button type="button" onClick={() => openCard(card.id)} className="group w-full rounded-lg py-1 text-left">
        <span className="flex items-center gap-1.5">
          <Dot tone={card.status === 'running' ? 'accent' : 'neutral'} pulse={card.status === 'running'} />
          <span className="min-w-0 flex-1 truncate font-medium">{label(card.agentId)}</span>
          <span className="text-xs text-muted">{STATUS_LABEL[card.status]}</span>
          <Icon name="chevron" className="shrink-0 text-faint group-hover:text-fg" size={13} />
        </span>
        <span className="mt-1 block truncate pl-3 text-[12.5px] text-muted">{card.clientName && card.clientName + ' · '}{card.progress || card.title}</span>
      </button>
      {otherChat && <Link href={'/c/' + card.conversationId} className="ml-3 inline-flex items-center gap-1 text-xs text-accent hover:underline">Open chat <Icon name="arrowRight" size={12} /></Link>}
    </div>
  );
}

function RunRow({ run, active, select, nested }: { run: RunView; active: boolean; select: () => void; nested: boolean }) {
  const { label } = useAgentLabels();
  const openCard = useOpenCard();
  const live = run.status === 'running';
  const tool = run.tools.findLast(t => t.status === 'running');
  const summary = live ? (tool ? toolLabel(tool.name, true, tool.input) : run.text ? 'Writing an answer' : 'Working') :
    [duration(run.durationMs), run.tools.length + (run.tools.length === 1 ? ' step' : ' steps')].join(' · ');
  return (
    <div className={cx('mb-1', nested && 'ml-3 border-l border-line pl-2')}>
      <button type="button" onClick={select} aria-expanded={active}
        className={cx('flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left hover:bg-hover', active && 'bg-sunken')}>
        <span className={cx('grid size-7 shrink-0 place-items-center rounded-lg', live ? 'bg-accent-soft text-accent' : 'bg-bg text-muted')}>
          <Icon name={run.agentId === 'mother' ? 'sparkle' : 'bot'} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{label(run.agentId)}</span>
          <span className="block truncate text-xs text-muted">{summary}</span>
        </span>
        <span className={cx('text-xs capitalize', live ? 'text-accent' : run.status === 'done' ? 'text-ok' : 'text-danger')}>{run.status}</span>
      </button>
      {active && (
        <div className="fade-in mx-1 space-y-2 pb-2 pt-2">
          {run.tools.map(t => <ToolStep key={t.key} tool={t} />)}
          {run.routes.map(route => (
            <button type="button" key={route.cardId} onClick={() => openCard(route.cardId)}
              className="flex items-center gap-1.5 rounded-md text-left text-[12.5px] text-muted hover:text-fg">
              <Icon name="route" size={14} className="shrink-0 text-accent" />{label(route.fromAgentId)} → {label(route.toAgentId)}
            </button>
          ))}
          {run.error && <p className="break-words text-xs text-danger">{run.error}</p>}
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className="min-w-0 flex-1 truncate">{run.model}</span>
            <button type="button" onClick={() => openCard(run.cardId)} className="inline-flex items-center gap-1 hover:text-fg">View task <Icon name="external" size={13} /></button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ActivityPanel({ work, chat, conversationId, close }: { work: Work; chat?: ChatState; conversationId?: string; close: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [older, setOlder] = useState(false);
  const runs = useMemo(() => chat?.order.map(id => chat.runs[id]) ?? [], [chat]);
  const last = new Map(runs.map(run => [run.cardId, run.runId]));
  const current = runs.filter(run => last.get(run.cardId) === run.runId).slice(-8);
  const recent = older ? runs : current;
  const active = picked === '' || recent.some(r => r.runId === picked)
    ? picked : recent.findLast(r => r.status === 'running')?.runId;
  const seen = new Set(runs.map(r => r.cardId));
  const cards = work.cards.filter(c => !seen.has(c.id) || c.status.startsWith('waiting'));
  const targets = new Set(runs.flatMap(r => r.routes.map(x => x.cardId)));
  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="layers" className="text-muted" />
        <h2 className="flex-1 text-[14px] font-medium">Agent activity</h2>
        {!work.live && <Tag tone="warn">Reconnecting</Tag>}
        <IconButton label="Minimize activity" size="sm" onClick={close}><Icon name="x" /></IconButton>
      </header>
      <div className="scroll-y min-h-0 flex-1 px-4 py-3">
        {!!recent.length && (
          <section className="mb-4">
            <SectionLabel>This conversation</SectionLabel>
            {runs.length > current.length && <button type="button" className="mb-2 text-xs text-muted hover:underline" onClick={() => setOlder(!older)}>{older ? 'Show recent runs' : 'Show earlier runs'}</button>}
            {recent.map(r => <RunRow key={r.runId} run={r} nested={targets.has(r.cardId)} active={active === r.runId} select={() => setPicked(active === r.runId ? '' : r.runId)} />)}
          </section>
        )}
        {work.error ? <ErrorState compact error={work.error} onRetry={work.reload} /> : work.loading ? <LoadingBlock rows={2} /> :
          cards.length ? <section>
            <SectionLabel>{recent.length ? 'Other open work' : 'Your open work'}</SectionLabel>
            {cards.map(card => <CardRow key={card.id} card={card} current={conversationId} />)}
          </section> : !recent.length && <p className="py-10 text-center text-muted">No open tasks. Active agents will appear here.</p>}
      </div>
      <Link href="/board" className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3 text-muted hover:text-fg">
        <Icon name="board" size={15} />Open task board<Icon name="arrowRight" size={14} className="ml-auto" />
      </Link>
    </div>
  );
}

/** Compact non-modal inspector for the rest of the application. */
export function LiveWork() {
  const work = useMyWork();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const hide = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role=dialog]')) setOpen(false);
    };
    document.addEventListener('keydown', hide);
    return () => document.removeEventListener('keydown', hide);
  }, [open]);
  const active = work.cards.filter(c => c.status === 'running' || c.status === 'queued');
  if (!active.length && !open) return null;
  return (
    <aside className="absolute bottom-4 right-4 z-30 max-w-[calc(100%-2rem)] rounded-2xl border border-line bg-surface shadow-pop" aria-label="Your agent activity">
      {open ? <div className="h-[min(540px,70dvh)] w-[350px] max-w-full"><ActivityPanel work={work} close={() => setOpen(false)} /></div> :
        <button type="button" onClick={() => setOpen(true)} className="flex items-center gap-2 rounded-2xl px-3.5 py-2.5 text-[13px] hover:bg-hover">
          <Dot pulse tone="accent" />{work.running ? work.running + ' running' : active.length + ' queued'} <Icon name="layers" size={15} />
        </button>}
    </aside>
  );
}
