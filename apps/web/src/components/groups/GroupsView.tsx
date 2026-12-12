'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Card, Client, ClientGroupMessage, Uuid } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { openStream, type StreamState } from '@/lib/sse';
import { agentName, clock, dateTime, STATUS_LABEL, timeAgo } from '@/lib/format';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { cx, Dot, EmptyState, ErrorState, Notice, Segmented, Skeleton, Spinner } from '../ui';
import { Icon } from '../icons';
import { STATUS_TONE } from '../cards/parts';
import { useOpenCard } from '../cards/CardDrawer';
import { WorkingMark } from '../chat/Activity';

const isGroupCard = (c: Card) => c.origin === 'client_group' || c.kind === 'client_message';

export function GroupsView({ clientId }: { clientId?: Uuid }) {
  const app = useApp();
  const locked = app.session.agentLevels.liaison < 1;
  const { data, error, loading, reload } = useAsync(() => (locked ? Promise.resolve({ groups: [] }) : api.clientGroups()), `${locked}`);
  const [filter, setFilter] = useState('');
  useBoardEvents(ev => { if (ev.type === 'board.resumed' && !locked) void reload(); });

  if (locked) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <EmptyState icon="lock" title="Client groups are not available to you">
          They belong to the Client Liaison, and your Liaison access is none, so you cannot read or post in them. An admin can change this in Settings.
        </EmptyState>
      </div>
    );
  }
  const f = filter.trim().toLowerCase();
  const groups = (data?.groups ?? []).filter((g) => !f || g.client.name.toLowerCase().includes(f) || String(g.client.ordinal) === f.replace('#', ''));
  const selected = clientId ? data?.groups.find((g) => g.client.id === clientId)?.client ?? app.clientById(clientId) : undefined;

  return (
    <div className="flex h-full min-h-0">
      <aside className={cx('flex w-full shrink-0 flex-col border-line md:w-[320px] md:border-r', clientId && 'hidden md:flex')} aria-label="Client groups">
        <div className="shrink-0 px-5 pb-3 pt-5 md:pt-7">
          <h1 className="font-display text-[26px] leading-tight">Client groups</h1>
          <p className="mt-0.5 text-[13px] text-muted">Simulated WhatsApp groups</p>
          <div className="mt-3 flex h-9 items-center gap-2 rounded-lg bg-sunken px-2.5">
            <Icon name="search" size={14} className="text-faint" />
            <input aria-label="Find a client" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find a client" className="h-full w-full bg-transparent text-[13.5px] outline-none placeholder:text-faint" />
          </div>
        </div>
        <div className="scroll-y min-h-0 flex-1 px-2.5 pb-4">
          {loading && <div className="flex flex-col gap-1 px-2.5">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="flex flex-col gap-1.5 py-2.5"><Skeleton className="h-3.5 w-40" /><Skeleton className="h-3 w-56" /></div>)}</div>}
          {!loading && error != null && <ErrorState error={error} onRetry={() => void reload()} compact />}
          {!loading && !error && groups.length === 0 && <p className="px-3 py-6 text-center text-[13px] text-muted">{filter ? 'No client matches.' : 'No clients are assigned to you.'}</p>}
          <ul className="flex flex-col gap-px">
            {groups.map(({ client, lastMessage }) => (
              <li key={client.id}>
                <Link href={`/client-groups/${client.id}`} aria-current={client.id === clientId ? 'page' : undefined}
                  className={cx('flex flex-col gap-0.5 rounded-xl px-3 py-2.5 transition-colors', client.id === clientId ? 'bg-active' : 'hover:bg-hover')}>
                  <span className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13.5px] text-fg">{client.name}</span>
                    {lastMessage && <span className="shrink-0 text-[11.5px] text-faint">{timeAgo(lastMessage.createdAt).replace(' ago', '')}</span>}
                  </span>
                  <span className="truncate text-[12.5px] text-muted">{lastMessage ? `${lastMessage.authorKind === 'client' ? 'Client' : lastMessage.authorLabel}: ${lastMessage.body}` : 'No messages yet'}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <section className={cx('min-w-0 flex-1', !clientId && 'hidden md:block')} aria-label="Client group thread">
        {clientId ? (selected ? <Thread client={selected} key={clientId} onPosted={() => void reload()} />
          : loading ? <div className="p-8"><Skeleton className="h-5 w-48" /></div> : <ErrorState error={new Error('That client is not in your list.')} />)
          : (
            <div className="flex h-full items-center justify-center px-6">
              <EmptyState icon="group" title="Pick a client group">See client conversations, staff notes and related tasks.</EmptyState>
            </div>
          )}
      </section>
    </div>
  );
}

type Item = { t: 'msg'; at: string; m: ClientGroupMessage } | { t: 'card'; at: string; c: Card };

function Thread({ client, onPosted }: { client: Client; onPosted: () => void }) {
  const app = useApp();
  const openCard = useOpenCard();
  const [messages, setMessages] = useState<ClientGroupMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [stream, setStream] = useState<StreamState>('connecting');
  const [cards, setCards] = useState<Map<Uuid, Card>>(new Map());
  const [as, setAs] = useState<'client' | 'staff'>(app.session.user.canKillSwitch ? 'client' : 'staff');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendErr, setSendErr] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  const add = useCallback((m: ClientGroupMessage) => setMessages((prev) => {
    if (prev.some((x) => x.id === m.id)) return prev;
    const tmp = prev.findIndex((x) => x.id.startsWith('tmp-') && x.body === m.body && x.authorKind === m.authorKind);
    const next = tmp >= 0 ? prev.map((x, i) => (i === tmp ? m : x)) : [...prev, m];
    return next.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-300);
  }), []);
  const loadCards = useCallback(() => api.cards({ clientId: client.id, limit: 100 }).then((r) => setCards(new Map(r.cards.filter(isGroupCard).map((c) => [c.id, c])))).catch(() => {}), [client.id]);

  useEffect(() => {
    let closed = false, close: (() => void) | undefined;
    api.clientGroupMessages(client.id, 100).then((r) => {
      if (closed) return;
      setMessages(r.messages); setLoading(false);
      close = openStream(app.session, `/client-groups/${client.id}/stream`, { after: r.messages.at(-1)?.id }, (ev) => {
        if (ev.type === 'client_group.message' && ev.message.clientId === client.id) add(ev.message);
      }, setStream, () => {
        // A previously empty thread has no cursor to replay from.
        void api.clientGroupMessages(client.id, 100).then(latest => {
          if (!closed) { setError(null); latest.messages.forEach(add); }
        }).catch(e => { if (!closed) setError(e); });
      });
    }).catch((e) => { if (!closed) { setError(e); setLoading(false); } });
    void loadCards();
    return () => { closed = true; close?.(); };
  }, [app.session, client.id, add, loadCards]);

  useBoardEvents((ev) => {
    if (ev.type === 'board.resumed') void loadCards();
    if (ev.type === 'card.updated' && ev.card.clientId === client.id && isGroupCard(ev.card)) setCards((p) => new Map(p).set(ev.card.id, ev.card));
  });

  // Messages and "card opened" rows, interleaved by time.
  const items = useMemo<Item[]>(() => {
    const firstAt = messages[0]?.createdAt;
    const cardItems: Item[] = [...cards.values()].filter((c) => !firstAt || c.createdAt >= firstAt).map((c) => ({ t: 'card', at: c.createdAt, c }));
    return [...messages.map((m): Item => ({ t: 'msg', at: m.createdAt, m })), ...cardItems].sort((a, b) => a.at.localeCompare(b.at));
  }, [messages, cards]);
  const liaisonBusy = [...cards.values()].some((c) => c.kind === 'client_message' && ['queued', 'running'].includes(c.status));
  const killed = !!app.killSwitch?.enabled;

  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [items.length, loading, liaisonBusy]);
  useEffect(() => { const el = ta.current; if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; } }, [text]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true); setSendErr(null);
    const tmp: ClientGroupMessage = { id: `tmp-${Date.now()}`, clientId: client.id, authorKind: as, authorLabel: as === 'client' ? 'Client' : app.session.user.displayName, agentId: null, body, createdAt: new Date().toISOString() };
    setMessages((p) => [...p, tmp]); setText('');
    try {
      add(await api.postClientGroup(client.id, { body, as }));
      onPosted();
      if (as === 'client') setTimeout(() => void loadCards(), 600);
    } catch (e) {
      setMessages((p) => p.filter((m) => m.id !== tmp.id)); setText(body);
      setSendErr(errorMessage(e));
    }
    setSending(false);
    ta.current?.focus();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3 sm:px-5">
        <Link href="/client-groups" className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg md:hidden" aria-label="Back to client groups"><Icon name="arrowLeft" size={16} /></Link>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14.5px] font-medium">{client.name}</h2>
          <p className="truncate text-[12px] text-muted">Client, Client Liaison and staff{stream !== 'open' && !loading ? ` · ${stream === 'closed' ? 'live updates lost' : 'reconnecting…'}` : ''}</p>
        </div>
      </header>
      <div className="shrink-0 border-b border-line bg-sunken/60 px-4 py-1.5 text-center text-[12px] text-muted">
        <Icon name="info" size={12} className="mr-1 inline align-[-2px]" />Simulated group. Nothing here is sent to WhatsApp.
      </div>
      <div ref={scroller} className="scroll-y min-h-0 flex-1" role="log" aria-live="polite" aria-label="Group messages">
        <div className="mx-auto flex max-w-[720px] flex-col gap-3 px-4 py-6 sm:px-6">
          {loading && <div className="flex flex-col gap-3"><Skeleton className="h-12 w-2/3 rounded-2xl" /><Skeleton className="ml-auto h-16 w-1/2 rounded-2xl" /><Skeleton className="h-10 w-1/3 rounded-2xl" /></div>}
          {error != null && <ErrorState error={error} compact />}
          {!loading && !error && messages.length === 0 && <EmptyState icon="group" title="No messages yet">Messages and related tasks will appear here.</EmptyState>}
          {items.map((it, i) => it.t === 'msg'
            ? <Bubble key={it.m.id} m={it.m} grouped={i > 0 && items[i - 1].t === 'msg' && (items[i - 1] as { m: ClientGroupMessage }).m.authorKind === it.m.authorKind} />
            : <CardRow key={`card-${it.c.id}`} c={it.c} onOpen={() => openCard(it.c.id)} />)}
          {liaisonBusy && <p className="flex items-center gap-2 text-[13px] text-muted" role="status"><WorkingMark /><span className="shimmer-text">Client Liaison is working on it…</span></p>}
        </div>
      </div>
      {app.session.viewingAs || app.session.agentLevels.liaison < 2 ? <div className="border-t border-line p-4 text-center text-sm text-muted">Read-only group</div> : <footer className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-4">
        <div className="mx-auto max-w-[720px]">
          {sendErr && <Notice tone="danger" className="mb-2">{sendErr}</Notice>}
          {killed && as === 'client' && <Notice tone="danger" className="mb-2">The kill switch is on. Agents will not reply.</Notice>}
          <div className="rounded-[20px] border border-line-strong bg-surface shadow-composer focus-within:border-faint">
            <textarea ref={ta} rows={1} value={text} maxLength={2000} aria-label={as === 'staff' ? 'Staff note' : 'Message as the client'}
              placeholder={as === 'staff' ? 'Write a staff note. No agent is triggered.' : `Write as ${client.name}…`}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
              className="block max-h-[180px] min-h-[52px] w-full resize-none bg-transparent px-4 pb-1 pt-3.5 text-[15px] leading-relaxed outline-none placeholder:text-faint focus-visible:outline-none" />
            <div className="flex items-center gap-2 px-2 pb-2">
              {app.session.user.canKillSwitch && <Segmented size="sm" label="Post as" value={as} onChange={setAs} options={[{ id: 'client', label: 'As the client' }, { id: 'staff', label: 'Staff note' }]} />}
              <button type="button" onClick={() => void send()} disabled={!text.trim() || sending} aria-label="Send"
                className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg hover:bg-accent-hover disabled:bg-active disabled:text-faint">
                {sending ? <Spinner size={14} /> : <Icon name="arrowUp" size={16} strokeWidth={2.1} />}
              </button>
            </div>
          </div>
        </div>
      </footer>}
    </div>
  );
}

function Bubble({ m, grouped }: { m: ClientGroupMessage; grouped: boolean }) {
  const client = m.authorKind === 'client';
  const staff = m.authorKind === 'staff';
  const pending = m.id.startsWith('tmp-');
  return (
    <div className={cx('flex flex-col', client ? 'items-start' : 'items-end', grouped ? '-mt-1.5' : 'mt-1')}>
      {!grouped && (
        <span className="mb-1 px-1 text-[12px] text-muted">
          {client ? 'Client' : m.agentId ? agentName(m.agentId) : m.authorLabel}{staff && <span className="text-faint"> · staff note</span>}
        </span>
      )}
      <div title={dateTime(m.createdAt)} className={cx('max-w-[82%] whitespace-pre-wrap break-words rounded-[18px] px-4 py-2.5 text-[14.5px] leading-relaxed', pending && 'opacity-70',
        client ? 'border border-line bg-surface' : staff ? 'border border-dashed border-line-strong bg-transparent text-fg/90' : 'bg-bubble')}>
        {m.body}
        <span className="ml-2 inline-block translate-y-[2px] text-[11px] text-faint">{clock(m.createdAt)}</span>
      </div>
    </div>
  );
}

function CardRow({ c, onOpen }: { c: Card; onOpen: () => void }) {
  return (
    <div className="flex items-center gap-3 py-1 text-[12.5px] text-muted">
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
      <button type="button" onClick={onOpen} data-card={c.id} aria-label={`Open card: ${c.title}`}
        className="inline-flex max-w-[80%] items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-hover hover:text-fg">
        <Dot tone={STATUS_TONE[c.status]} pulse={c.status === 'running'} />
        <span className="truncate">{agentName(c.agentId)} opened “{c.title}”</span>
        <span className="shrink-0 text-faint">· {STATUS_LABEL[c.status].toLowerCase()}</span>
      </button>
      <span className="h-px flex-1 bg-line" aria-hidden="true" />
    </div>
  );
}
