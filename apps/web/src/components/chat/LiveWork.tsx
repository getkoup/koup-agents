'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { Card } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { STATUS_LABEL } from '@/lib/format';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { useOpenCard } from '../cards/CardDrawer';
import { Icon } from '../icons';
import { cx, Dot, ErrorState, IconButton, LoadingBlock, SectionLabel, Tag } from '../ui';
import { progressLabel } from './Activity';
import { bookingSourceLabel, directAnswerLabel, type ChatState, type RunView } from './runs';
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

function TaskRow({ card, run, current, history }: { card?: Card; run?: RunView; current?: string; history?: ChatState }) {
  const { label } = useAgentLabels();
  const openCard = useOpenCard();
  const task = card ?? run;
  if (!task) return null;
  const live = task.status === 'running';
  const status = live ? 'In progress' : task.status === 'waiting_child' ? 'Waiting on a specialist'
    : task.status === 'interrupted' ? 'Stopped' : task.status === 'failed' ? 'Couldn’t finish' : STATUS_LABEL[task.status];
  const description = bookingSourceLabel(run) ?? (history && run && directAnswerLabel(history,run));
  const otherChat = card?.conversationId && card.conversationId !== current;
  return (
    <div className="border-b border-line py-2.5 last:border-b-0">
      <button type="button" onClick={() => openCard('id' in task ? task.id : task.cardId)}
        className="group w-full rounded-lg py-1 text-left hover:bg-hover">
        <span className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-medium">{label(task.agentId)}</span>
          <span className={cx('text-xs', live ? 'text-accent' : task.status === 'failed' ? 'text-warn' : 'text-muted')}>{status}</span>
          <Icon name="chevron" className="shrink-0 text-faint group-hover:text-fg" size={13} />
        </span>
        {card && <span className="mt-1 line-clamp-2 break-words text-[12.5px] text-muted">{card.clientName && card.clientName + ' · '}{card.title}</span>}
        {description && <span className="mt-1 block text-xs text-muted">{description}</span>}
        {live && run?.status === 'running' && <span className="mt-1 block text-xs text-muted">{progressLabel(run)}</span>}
      </button>
      {otherChat && <Link href={'/c/' + card.conversationId} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">Open chat <Icon name="arrowRight" size={12} /></Link>}
      {run?.routes.map(route => (
        <button type="button" key={route.cardId} onClick={() => openCard(route.cardId)}
          className="flex items-center gap-1.5 rounded-md py-1 text-left text-xs text-muted hover:text-fg">
          <Icon name="route" size={13} />Asked {label(route.toAgentId)}
        </button>
      ))}
      {run?.error && <details className="text-xs text-muted">
        <summary className="w-fit cursor-pointer hover:text-fg">Error details</summary>
        <p className="mt-1 break-words text-danger">{run.error}</p>
      </details>}
    </div>
  );
}

export function ActivityPanel({ work, chat, conversationId, close }: { work: Work; chat?: ChatState; conversationId?: string; close: () => void }) {
  const { session } = useApp();
  const [limit, setLimit] = useState(8);
  const runs = chat?.order.map(id => chat.runs[id]).reverse() ?? [];
  const cards = new Map(work.cards.map(c => [c.id, c]));
  const current: { run: RunView; card?: Card }[] = [];
  const history: RunView[] = [];
  const seen = new Set<string>();
  // Board state wins during retries. A stream can arrive before its card, or fail after the card leaves the board.
  for (const run of runs) {
    const card = cards.get(run.cardId);
    const latestFailure = run === runs[0] && run.status === 'failed';
    const show = card ? card.status !== 'queued' : run.status === 'running' || latestFailure;
    if (show && !seen.has(run.cardId)) {
      current.push({ run, card });
      cards.delete(run.cardId);
    } else history.push(run);
    seen.add(run.cardId);
  }
  const here: Card[] = [];
  const other: Card[] = [];
  for (const card of cards.values()) {
    if (conversationId && card.conversationId === conversationId) here.push(card);
    else other.push(card);
  }
  const inChat = !!(current.length || here.length);
  const hasTasks = inChat || !!other.length;
  return (
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="layers" className="text-muted" />
        <h2 className="flex-1 text-[14px] font-medium">Agent activity</h2>
        {!work.live && <Tag tone="warn">Reconnecting</Tag>}
        <IconButton label="Minimize activity" size="sm" onClick={close}><Icon name="x" /></IconButton>
      </header>
      <div className="scroll-y min-h-0 flex-1 space-y-4 px-4 py-3">
        {inChat && <section>
          <SectionLabel>This conversation</SectionLabel>
          {current.map(({ run, card }) => <TaskRow key={run.runId} card={card} run={run} current={conversationId} />)}
          {here.map(card => <TaskRow key={card.id} card={card} current={conversationId} />)}
        </section>}
        {work.error ? <ErrorState compact error={work.error} onRetry={work.reload} /> : work.loading ? <LoadingBlock rows={2} /> :
          !hasTasks && <p className="py-6 text-center text-muted">No open tasks.</p>}
        {!!other.length && <section>
          <SectionLabel>{inChat ? 'Other open work' : 'Your open work'}</SectionLabel>
          {other.map(card => <TaskRow key={card.id} card={card} current={conversationId} />)}
        </section>}
        {!!history.length && <details className="border-t border-line pt-3">
          <summary className="cursor-pointer text-muted hover:text-fg">Earlier activity in this chat</summary>
          {history.slice(0, limit).map(run => <TaskRow key={run.runId} run={run}
            history={work.cards.some(card => card.id === run.cardId) ? undefined : chat} />)}
          {history.length > limit && <button type="button" className="py-2 text-xs text-muted hover:underline" onClick={() => setLimit(n => n + 8)}>Show earlier activity</button>}
        </details>}
      </div>
      {session.user.canKillSwitch && !session.viewingAs && <Link href="/agents" className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3 text-muted hover:text-fg">
        <Icon name="chart" size={15} />Agent performance<Icon name="arrowRight" size={14} className="ml-auto" />
      </Link>}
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
          <Dot tone="accent" />{work.running ? work.running + ' running' : active.length + ' queued'} <Icon name="layers" size={15} />
        </button>}
    </aside>
  );
}
