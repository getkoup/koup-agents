'use client';
import Link from 'next/link';
import type { Card, CardDetail, CardEvent, SessionInfo } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { agentName, countdown, dateTime, duration, KIND_LABEL, num, ORIGIN_LABEL, STATUS_LABEL, timeAgo } from '@/lib/format';
import { useAsync, useBoardEvents, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { CodeBlock, Disclosure, Dot, ErrorState, Facts, IconButton, Notice, SectionLabel, Skeleton, Tag, cx, plainName, type Tone } from '../ui';
import { Icon } from '../icons';
import { ChangeView } from '../changes/ChangeView';
import { CardActions, canComplete } from './CardActions';
import { StatusText, STATUS_TONE } from './parts';
import { useOpenCard } from './CardDrawer';

const EVENT_TONE: Record<string, Tone> = {
  error: 'danger', lease_lost: 'danger', watchdog: 'warn', retry: 'warn', output: 'ok', finding: 'accent', handoff: 'accent', approval: 'accent', applied_simulated: 'ok',
};
// Daily tickets and shared work can use the same coordinator profile.
function cardAgent(card: Card, session: SessionInfo, id: string | null = card.agentId) {
  if (id === 'mother' && card.kind === 'question' && card.origin === 'user' && card.conversationId &&
      !session.viewingAs && session.user.role !== 'system' && card.actingUserId === session.user.id) {
    return session.persona?.name.trim() || 'My agent';
  }
  return agentName(id);
}

function eventLabel({ type, data }: CardEvent, children: Card[], session: SessionInfo) {
  switch (type) {
    case 'created': return 'Task created';
    case 'claimed': return 'Work started';
    case 'status': {
      const status = data.to;
      return typeof status === 'string' && Object.hasOwn(STATUS_LABEL, status)
        ? STATUS_LABEL[status as Card['status']] : 'Status updated';
    }
    case 'handoff': {
      const child = children.find(c => c.id === data.child_card_id);
      return child ? 'Handed off to ' + cardAgent(child, session) : 'Work handed off';
    }
    case 'progress': return 'Progress updated';
    case 'output': return 'Result recorded';
    case 'note': return 'Note added';
    case 'finding': return 'Finding recorded';
    case 'review': return 'Review recorded';
    case 'watchdog': return 'Monitoring update';
    case 'approval': return data.requested === true ? 'Approval requested' : 'Approval updated';
    case 'applied_simulated': return 'Change simulated';
    case 'follow_up_outcome': return 'Follow-up outcome recorded';
    case 'retry': return 'Retry requested';
    case 'lease_lost': return 'Work interrupted';
    case 'error': return 'An error occurred';
    default: return 'Task updated';
  }
}

// Retain the existing event preview, including its limit on raw payloads.
function eventSummary(e: CardEvent): string {
  const d = e.data;
  const s = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null);
  return s('message') ?? s('summary') ?? s('progress') ?? s('text') ?? s('reason') ?? s('note') ?? s('title') ?? (Object.keys(d).length ? JSON.stringify(d).slice(0, 220) : '');
}

function Section({ title, children, count }: { title: string; children: React.ReactNode; count?: number }) {
  return (
    <section className="border-t border-line pt-4">
      <SectionLabel className="mb-2.5">{title}{count !== undefined && <span className="ml-1.5 normal-case tracking-normal text-faint">{count}</span>}</SectionLabel>
      {children}
    </section>
  );
}

export function CardDetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" role="status" aria-label="Loading card">
      <Skeleton className="h-3.5 w-40" /><Skeleton className="h-7 w-4/5" /><Skeleton className="h-3.5 w-2/3" />
      <div className="mt-4 flex flex-col gap-3">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-4 w-full" />)}</div>
    </div>
  );
}

/** Card details. `inDrawer` makes card links open in the drawer instead of navigating. */
export function CardDetailView({ cardId, inDrawer = false }: { cardId: string; inDrawer?: boolean }) {
  const app = useApp();
  const now = useNow(1000);
  const openCard = useOpenCard();
  const { data, error, loading, reload, set } = useAsync(() => api.card(cardId), cardId);
  useBoardEvents((ev) => {
    if (ev.type === 'board.resumed') void reload();
    if (ev.type === 'card.updated' && (ev.card.id === cardId || ev.card.parentCardId === cardId || ev.card.rootCardId === cardId)) void reload();
    if (ev.type === 'approval.updated' && data?.changeRequest?.id === ev.approval.changeRequestId) void reload();
  });
  if (loading) return <CardDetailSkeleton />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void reload()} compact />;
  return (
    <div className="flex flex-col gap-5">
      <CardContent data={data} session={app.session} now={now} mine={canComplete(data.card, app)}
        openCard={inDrawer ? openCard : undefined}
        actions={<CardActions card={data.card} size="md" withCancel onChanged={(c) => { set((d) => (d ? { ...d, card: c } : d)); void reload(); void app.refreshAgents(); }} />} />
      <div className="flex justify-end"><IconButton size="sm" label="Refresh card" onClick={() => void reload()}><Icon name="refresh" size={14} /></IconButton></div>
    </div>
  );
}

type CardProps = { data: CardDetail; session: SessionInfo; now: number; openCard?: (id: string) => void };

export function CardContent({ data, session, now, openCard, mine, actions }: CardProps & { mine: boolean; actions: React.ReactNode }) {
  const { card, events, children, changeRequest } = data;
  const agent = cardAgent(card, session);
  return (
    <>
      <header>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-muted">
          <StatusText status={card.status} />
          <span className="text-faint">·</span><span>{KIND_LABEL[card.kind]}</span>
          {ORIGIN_LABEL[card.origin] !== KIND_LABEL[card.kind] && <><span className="text-faint">·</span><span>{ORIGIN_LABEL[card.origin]}</span></>}
          {mine && <Tag tone="accent">Yours to do</Tag>}
        </div>
        <h2 className="mt-2 break-words font-display text-[23px] leading-snug text-fg">{card.title}</h2>
        <p className="mt-1.5 break-words text-[13.5px] text-muted">
          {agent}{card.clientName ? <> for <span className="text-fg">{card.clientName}</span></> : ''} · on behalf of {plainName(card.actingUserName)} · {timeAgo(card.createdAt, now)}
        </p>
      </header>

      {actions}
      {card.status === 'waiting_human' && card.kind === 'human_task' && (
        mine ? <Notice tone="accent" icon="hand" title="Waiting on you">Complete this step when the work is done. You can hand it to the next step at the same time.</Notice>
          : <Notice tone="neutral" icon="hand">Waiting on a person. Anyone with Ask + assign on {agent} for this client can complete it.</Notice>
      )}
      {card.lastError && <Notice tone={card.status === 'failed' ? 'danger' : 'warn'}>
        {card.lastError === 'kill_switch' ? 'The kill switch interrupted this task.' : 'An attempt failed. See Technical details for the error.'}
      </Notice>}

      {changeRequest && <Section title="Change request"><ChangeView cr={changeRequest} /></Section>}

      <Section title="Timeline" count={events.length}>
        {events.length === 0 ? <p className="text-[13.5px] text-muted">No events yet.</p> : (
          <ol className="flex flex-col">
            {events.map((e, i) => (
              <li key={e.id} className="relative flex gap-3 pb-3.5 last:pb-0">
                {i < events.length - 1 && <span className="absolute left-[3.5px] top-3 h-full w-px bg-line" aria-hidden="true" />}
                <Dot tone={EVENT_TONE[e.type] ?? 'neutral'} className="relative mt-[6px]" />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <span className="font-medium">{eventLabel(e, children, session)}</span>
                    <span className="text-muted">{e.actorKind === 'agent' ? cardAgent(card, session, e.actorId)
                      : e.actorKind === 'system' ? 'System' : !session.viewingAs && e.actorId === session.user.id ? 'You' : 'Team member'}</span>
                    <span className="ml-auto text-[12px] text-faint">{dateTime(e.createdAt)}</span>
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Disclosure label="Technical details" className="border-t border-line pt-4" meta="Links, runs and raw data">
        <TechnicalDetails data={data} session={session} now={now} openCard={openCard} />
      </Disclosure>
    </>
  );
}

export function TechnicalDetails({ data, session, now, openCard }: CardProps) {
  const { card, events, children, runs, changeRequest } = data;
  const lease = card.leaseExpiresAt ? countdown(card.leaseExpiresAt, now) : null;
  const CardLink = ({ id, children: label, className }: { id: string; children: React.ReactNode; className?: string }) => openCard
    ? <button type="button" className={cx('text-left underline decoration-line-strong underline-offset-[3px] hover:decoration-fg', className)} onClick={() => openCard(id)}>{label}</button>
    : <Link className={cx('underline decoration-line-strong underline-offset-[3px] hover:decoration-fg', className)} href={`/cards/${id}`}>{label}</Link>;

  return (
    <div className="flex flex-col gap-5">
      {card.lastError && <Notice tone="danger" title="Last error">{card.lastError}</Notice>}

      <Section title="Details">
        <Facts rows={[
          ['Agent', cardAgent(card, session)],
          ['Client', card.clientName ?? 'None'],
          ['Acts as', <>{plainName(card.actingUserName)} <span className="text-muted">· {card.clientScope ? `${card.clientScope.length} client${card.clientScope.length === 1 ? '' : 's'} in scope` : 'all of their clients'}</span></>],
          ['Interactive', card.interactive ? 'Yes' : 'No'],
          ['Lease', card.leaseOwner
            ? <span className="inline-flex flex-wrap items-center gap-x-1.5">{card.leaseOwner}{lease && <span className={lease.expired && card.status === 'running' ? 'text-warn' : 'text-muted'}>· {lease.expired ? (card.status === 'running' ? 'lease expired, will be reclaimed' : 'released') : `renews within ${lease.text}`}</span>}</span>
            : <span className="text-muted">Not held</span>],
          ['Attempts', String(card.attempts)],
          ['Created', `${dateTime(card.createdAt)}`],
          ...(card.notBefore ? [['Starts at', dateTime(card.notBefore)] as [string, React.ReactNode]] : []),
          ...(card.finishedAt ? [['Finished', dateTime(card.finishedAt)] as [string, React.ReactNode]] : []),
          ...(card.progress ? [['Progress', card.progress] as [string, React.ReactNode]] : []),
        ]} />
      </Section>

      {(card.parentCardId || card.rootCardId || card.conversationId || children.length > 0) && (
        <Section title="Related" count={children.length || undefined}>
          <div className="flex flex-col gap-1.5 text-[13.5px]">
            {card.parentCardId && <p className="flex items-center gap-2"><Icon name="arrowUp" size={14} className="text-faint" /><span className="text-muted">Parent</span><CardLink id={card.parentCardId}>Open parent card</CardLink></p>}
            {card.rootCardId && card.rootCardId !== card.parentCardId && <p className="flex items-center gap-2"><Icon name="layers" size={14} className="text-faint" /><span className="text-muted">Root</span><CardLink id={card.rootCardId}>Open root card</CardLink></p>}
            {!card.rootCardId && <p className="flex items-center gap-2 text-muted"><Icon name="layers" size={14} className="text-faint" />This is a root card</p>}
            {card.conversationId && <p className="flex items-center gap-2"><Icon name="chat" size={14} className="text-faint" /><span className="text-muted">Chat</span><Link className="underline decoration-line-strong underline-offset-[3px] hover:decoration-fg" href={`/c/${card.conversationId}`}>Open the conversation</Link></p>}
          </div>
          {children.length > 0 && (
            <ul className="mt-3 flex flex-col divide-y divide-line rounded-xl border border-line">
              {children.map((c: Card) => (
                <li key={c.id}>
                  <ChildRow c={c} agent={cardAgent(c, session)} onOpen={openCard ? () => openCard(c.id) : undefined} />
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      <Section title="Runs" count={runs.length}>
        {runs.length === 0 ? <p className="text-[13.5px] text-muted">No model run has happened for this card.</p> : (
          <ul className="flex flex-col divide-y divide-line">
            {runs.map((r) => (
              <li key={r.id} className="flex items-start gap-3 py-2 text-[13px] first:pt-0">
                <Dot tone={r.status === 'succeeded' ? 'ok' : r.status === 'running' || r.status === 'starting' ? 'accent' : r.status === 'cancelled' ? 'lock' : 'danger'} pulse={r.status === 'running'} className="mt-[6px]" />
                <div className="min-w-0 flex-1">
                  <p>{cardAgent(card, session, r.agentId)} <span className="text-muted">· {r.status.replace('_', ' ')}</span></p>
                  <p className="font-mono text-[11.5px] text-faint">{r.model}{r.reasoningEffort ? ` · ${r.reasoningEffort}` : ''}</p>
                  {r.error && <p className="text-[12.5px] text-danger">{r.error}</p>}
                </div>
                <div className="tabular shrink-0 text-right text-[12px] text-muted">
                  <p>{duration(r.durationMs)}</p>{r.tokens && <p className="text-faint">{num(r.tokens.total)} tokens</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <section className="flex flex-col gap-2 border-t border-line pt-4">
        <Disclosure label="Raw timeline">
          <ol className="space-y-2 break-words text-[13px]">
            {events.map(e => <li key={e.id}>
              <p>{dateTime(e.createdAt)} · {e.type} · {e.actorKind === 'agent' ? agentName(e.actorId) : e.actorId ?? e.actorKind}</p>
              <p className="font-mono text-xs text-muted">{eventSummary(e)}</p>
            </li>)}
          </ol>
        </Disclosure>
        <Disclosure label="Input"><CodeBlock value={card.input} /></Disclosure>
        <Disclosure label="Output" defaultOpen={!!card.output && !changeRequest}>{card.output ? <CodeBlock value={card.output} /> : <p className="text-[13px] text-muted">No output yet.</p>}</Disclosure>
      </section>
    </div>
  );
}

function ChildRow({ c, agent, onOpen }: { c: Card; agent: string; onOpen?: () => void }) {
  const inner = (
    <>
      <Dot tone={STATUS_TONE[c.status]} pulse={c.status === 'running'} className="mt-[7px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] text-fg">{c.title}</span>
        <span className="block text-[12px] text-muted">{agent} · {KIND_LABEL[c.kind]}</span>
      </span>
      <Icon name="chevron" size={13} className="mt-1.5 text-faint" />
    </>
  );
  const cls = 'flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-hover/60';
  return onOpen ? <button type="button" className={cls} onClick={onOpen}>{inner}</button> : <Link className={cls} href={`/cards/${c.id}`}>{inner}</Link>;
}
