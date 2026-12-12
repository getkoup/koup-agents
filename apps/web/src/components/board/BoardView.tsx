'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentId, Card, CardKind, DailyRun, Lane, Uuid } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { agentName, countdown, KIND_LABEL, LANES, STATUS_LABEL, timeAgo } from '@/lib/format';
import { useBoardEvents, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, Checkbox, cx, Dot, ErrorState, FilterPill, IconButton, InlineError, Modal, PageTitle, Segmented, Skeleton, Tag, useToast, plainName, useLocalState } from '../ui';
import { Icon } from '../icons';
import { CardActions, canComplete, canManageFollowUp } from '../cards/CardActions';
import { STATUS_TONE } from '../cards/parts';
import { useOpenCard } from '../cards/CardDrawer';

type Filters = { clientId: Uuid | ''; agentId: AgentId | ''; kind: CardKind | '' };
const DONE_LIMIT = 50;
const LANE_HINT: Record<Lane, string> = { queued: 'Ready to be picked up', running: 'Holding a lease', waiting: 'On sub-cards, a person or a start time', done: 'Latest 50' };

export function BoardView() {
  const app = useApp();
  const live = app.live;
  const toast = useToast();
  const now = useNow(1000);
  const openCard = useOpenCard();
  const [cards, setCards] = useState<Map<Uuid, Card>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [filters, setFilters] = useLocalState<Filters>('ka_board_filters', { clientId: '', agentId: '', kind: '' });
  const [mineOnly, setMineOnly] = useState(false);
  const [mobileLane, setMobileLane] = useState<Lane>('running');
  const [dailyOpen, setDailyOpen] = useState(false);
  const [daily, setDaily] = useState<DailyRun[] | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  const load = useCallback(async () => {
    setError(null);
    const f = filtersRef.current;
    const q = { ...(f.clientId ? { clientId: f.clientId } : {}), ...(f.agentId ? { agentId: f.agentId } : {}), ...(f.kind ? { kind: f.kind } : {}) };
    try {
      const results = await Promise.all(LANES.map((l) => api.cards({ ...q, lane: l.id, limit: l.id === 'done' ? DONE_LIMIT : 100 })));
      const m = new Map<Uuid, Card>();
      for (const r of results) for (const c of r.cards) m.set(c.id, c);
      setCards(m);
    } catch (e) { setError(e); }
    setLoading(false);
  }, []);
  const loadDaily = useCallback(() => { api.dailyRuns().then((r) => setDaily(r.dailyRuns)).catch(() => setDaily([])); }, []);
  useEffect(() => { void load(); }, [load, filters]);
  useEffect(() => { loadDaily(); }, [loadDaily]);

  useBoardEvents((ev) => {
    if (ev.type === 'board.resumed') { void load(); loadDaily(); return; }
    if (ev.type !== 'card.updated') return;
    const c = ev.card, f = filtersRef.current;
    if ((f.clientId && c.clientId !== f.clientId) || (f.agentId && c.agentId !== f.agentId) || (f.kind && c.kind !== f.kind)) return;
    setCards((prev) => { const m = new Map(prev); m.set(c.id, c); return m; });
    if (c.kind === 'daily_run' || c.origin === 'daily') loadDaily();
  });

  const mineCount = useMemo(() => [...cards.values()].filter((c) => canComplete(c, app)).length, [cards, app]);
  const byLane = useMemo(() => {
    const out: Record<Lane, Card[]> = { queued: [], running: [], waiting: [], done: [] };
    for (const c of cards.values()) if (!mineOnly || canComplete(c, app)) out[c.lane].push(c);
    out.queued.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    out.running.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
    out.waiting.sort((a, b) => (a.notBefore ?? a.updatedAt).localeCompare(b.notBefore ?? b.updatedAt));
    out.done.sort((a, b) => (b.finishedAt ?? b.updatedAt).localeCompare(a.finishedAt ?? a.updatedAt));
    out.done = out.done.slice(0, DONE_LIMIT);
    return out;
  }, [cards, mineOnly, app]);

  const onChanged = (c: Card) => setCards((prev) => { const m = new Map(prev); m.set(c.id, c); return m; });
  const filtered = !!(filters.clientId || filters.agentId || filters.kind || mineOnly);
  const canRunDaily = app.session.user.canKillSwitch && !app.killSwitch?.enabled;
  const dailyReason = !app.session.user.canKillSwitch ? 'Only the Owner can start the daily run.' : app.killSwitch?.enabled ? 'The kill switch is on.' : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-5 sm:px-8 sm:pt-8">
        <PageTitle
          sub={<span className="inline-flex items-center gap-2"><Dot tone={live ? 'ok' : 'neutral'} pulse={live} />{live ? 'Live' : 'Connecting to live updates'}<span className="text-faint">·</span>Everything agents and people are working on</span>}
          actions={<>
            <IconButton label="Refresh" onClick={() => void load()}><Icon name="refresh" size={15} /></IconButton>
            <span title={dailyReason}><Button disabled={!canRunDaily} onClick={() => setDailyOpen(true)}><Icon name="play" size={12} />Run daily now</Button></span>
          </>}>
          Task board
        </PageTitle>

        <div className="mt-5 flex flex-wrap items-center gap-1 border-b border-line pb-3" role="search" aria-label="Board filters">
          <FilterPill label="Client" allLabel="All clients" value={filters.clientId} onChange={(v) => setFilters((f) => ({ ...f, clientId: v }))}
            options={app.clients.map((c) => ({ id: c.id, label: c.name, hint: `#${c.ordinal}` }))} />
          <FilterPill label="Agent" allLabel="All agents" value={filters.agentId} onChange={(v) => setFilters((f) => ({ ...f, agentId: v }))}
            options={app.agents.map((a) => ({ id: a.id, label: a.name }))} />
          <FilterPill label="Type" allLabel="All types" value={filters.kind} onChange={(v) => setFilters((f) => ({ ...f, kind: v }))}
            options={(Object.keys(KIND_LABEL) as CardKind[]).map((k) => ({ id: k, label: KIND_LABEL[k] }))} />
          <button type="button" aria-pressed={mineOnly} onClick={() => setMineOnly((m) => !m)}
            className={cx('inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors', mineOnly ? 'border-accent-line bg-accent-soft text-accent' : 'border-transparent text-muted hover:bg-hover hover:text-fg')}>
            <Icon name="hand" size={14} />Yours to do{mineCount > 0 && <span className="tabular">{mineCount}</span>}
          </button>
          {filtered && <Button size="sm" variant="ghost" onClick={() => { setFilters({ clientId: '', agentId: '', kind: '' }); setMineOnly(false); }}>Clear</Button>}
          <DailyStrip daily={daily} onOpen={openCard} />
        </div>
      </div>

      {error != null ? <ErrorState error={error} onRetry={() => void load()} /> : (
        <>
          <div className="shrink-0 px-4 pt-3 md:hidden">
            <Segmented label="Lane" value={mobileLane} onChange={setMobileLane} size="sm" className="w-full"
              options={LANES.map((l) => ({ id: l.id, label: l.label, count: loading ? undefined : byLane[l.id].length }))} />
          </div>
          <div className="min-h-0 flex-1 px-4 pb-4 sm:px-8 md:grid md:grid-cols-4 md:grid-rows-[minmax(0,1fr)] md:gap-5">
            {LANES.map((l) => (
              <section key={l.id} aria-label={`${l.label} lane`} className={cx('min-h-0 flex-col md:flex', mobileLane === l.id ? 'flex h-full' : 'hidden')}>
                <header className="hidden h-11 shrink-0 items-center gap-2 md:flex" title={LANE_HINT[l.id]}>
                  <h2 className="text-[13px] font-medium">{l.label}</h2>
                  <span className="tabular text-[12.5px] text-faint">{loading ? '' : byLane[l.id].length}</span>
                </header>
                <ul className="scroll-y -mx-1 flex min-h-0 flex-1 flex-col gap-2 px-1 pb-4 pt-3 md:pt-0">
                  {loading && [0, 1, 2].map((i) => <li key={i}><Skeleton className="h-[104px] rounded-xl" /></li>)}
                  {!loading && byLane[l.id].length === 0 && (
                    <li className="rounded-xl border border-dashed border-line px-3 py-8 text-center text-[13px] text-faint">
                      {filtered ? 'No cards match.' : l.id === 'done' ? 'Nothing finished yet.' : `Nothing ${l.label.toLowerCase()}.`}
                    </li>
                  )}
                  {byLane[l.id].map((c) => <BoardCard key={c.id} card={c} now={now} onOpen={() => openCard(c.id)} onChanged={onChanged} />)}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
      <DailyModal open={dailyOpen} onClose={() => setDailyOpen(false)} onStarted={(r) => {
        setDailyOpen(false);
        toast('ok', r.length ? `Daily check started for ${r.length} client${r.length === 1 ? '' : 's'}` : 'Nothing new: today’s daily checks already exist');
        loadDaily(); void load();
      }} />
    </div>
  );
}

function DailyStrip({ daily, onOpen }: { daily: DailyRun[] | null; onOpen: (id: string) => void }) {
  if (!daily || daily.length === 0) return null;
  const done = daily.filter((d) => d.ticketStatus === 'done').length;
  return (
    <div className="ml-auto flex min-w-0 items-center gap-2 text-[12.5px] text-muted" aria-label="Today’s daily checks">
      <Icon name="calendar" size={14} className="shrink-0 text-faint" />
      <span className="shrink-0">Today’s checks <span className="tabular">{done}/{daily.length}</span></span>
      <div className="no-scrollbar flex min-w-0 gap-1 overflow-x-auto">
        {daily.map((d) => (
          <button key={d.id} type="button" disabled={!d.ticketCardId} onClick={() => d.ticketCardId && onOpen(d.ticketCardId)} title={`${d.clientName}: ${d.ticketStatus ? STATUS_LABEL[d.ticketStatus] : 'no ticket'}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-fg disabled:hover:bg-transparent">
            <Dot tone={d.ticketStatus ? STATUS_TONE[d.ticketStatus] : 'neutral'} pulse={d.ticketStatus === 'running'} />
            <span className="max-w-[120px] truncate">{d.clientName}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function BoardCard({ card, now, onOpen, onChanged }: { card: Card; now: number; onOpen: () => void; onChanged: (c: Card) => void }) {
  const app = useApp();
  const lease = card.status === 'running' && card.leaseExpiresAt ? countdown(card.leaseExpiresAt, now) : null;
  const start = card.notBefore && new Date(card.notBefore).getTime() > now ? countdown(card.notBefore, now) : null;
  const mine = canComplete(card, app);
  const needsPerson = card.kind === 'human_task' && !['done', 'failed', 'cancelled'].includes(card.status);
  const showActions = mine || canManageFollowUp(card, app);
  return (
    <li>
      <div role="button" tabIndex={0} data-card={card.id} onClick={onOpen} onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onOpen(); } }}
        aria-label={`Open card: ${card.title}`}
        className={cx('group flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border bg-surface px-3.5 py-3 text-left transition-colors hover:border-line-strong',
          mine ? 'border-accent-line' : 'border-line')}>
        <div className="flex items-center gap-2 text-[12px] text-muted">
          <Dot tone={STATUS_TONE[card.status]} pulse={card.status === 'running'} />
          <span className="truncate">{KIND_LABEL[card.kind]}{card.clientName ? ` · ${card.clientName}` : ''}</span>
          <span className="tabular ml-auto shrink-0 text-faint" title={card.createdAt}>{timeAgo(card.lane === 'done' ? card.finishedAt ?? card.updatedAt : card.createdAt, now).replace(' ago', '')}</span>
        </div>
        <p className="line-clamp-3 text-[14px] leading-snug text-fg">{card.title}</p>
        <p className="truncate text-[12.5px] text-muted" title="The person whose access limits this card">
          {agentName(card.agentId)} <span className="text-faint">· as {plainName(card.actingUserName)}</span>
        </p>
        {card.progress && card.status === 'running' && <p className="shimmer-text truncate text-[12.5px]">{card.progress}</p>}
        {(mine || (needsPerson && !mine) || lease || start || card.status === 'failed' || card.status === 'waiting_child' || card.origin === 'client_group') && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[12px]">
            {mine && <Tag tone="accent"><Icon name="hand" size={11} />Yours to do</Tag>}
            {needsPerson && !mine && <span className="text-muted">Waiting on a person</span>}
            {card.status === 'waiting_child' && <span className="text-muted">On sub-cards</span>}
            {card.origin === 'client_group' && <span className="text-muted">From client group</span>}
            {lease && <span className={cx('inline-flex items-center gap-1', lease.expired ? 'text-warn' : 'text-faint')} title={`Lease held by ${card.leaseOwner ?? 'a worker'}`}><Icon name="clock" size={11} />{lease.expired ? 'Lease lapsed' : `Lease ${lease.text}`}</span>}
            {start && <span className="inline-flex items-center gap-1 text-faint"><Icon name="clock" size={11} />Starts in {start.text}</span>}
            {card.status === 'failed' && <span className="truncate text-danger" title={card.lastError ?? undefined}>Failed{card.lastError ? `: ${card.lastError}` : ''}</span>}
          </div>
        )}
        {showActions && <div className="pt-1"><CardActions card={card} onChanged={onChanged} /></div>}
      </div>
    </li>
  );
}

function DailyModal({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: (r: DailyRun[]) => void }) {
  const app = useApp();
  const [picked, setPicked] = useState<Set<Uuid>>(new Set());
  const [mode, setMode] = useState<'default' | 'pick'>('default');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dr = app.settings?.dailyRun;
  const defaultCount = dr?.clientIds ? dr.clientIds.length : Math.min(dr?.clientLimit ?? 3, app.clients.length || (dr?.clientLimit ?? 3));
  const count = mode === 'pick' ? picked.size : defaultCount;
  const go = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.startDailyRuns(mode === 'pick' && picked.size ? [...picked] : undefined); onStarted(r.dailyRuns); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} title={`Run the daily check for ${count} client${count === 1 ? '' : 's'}?`} wide
      description={<>Each client gets one Daily check ticket with an Account Analyst card acting as System. Every check runs on the ChatGPT subscription and uses its quota. Clients already checked today are skipped.</>}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={count === 0} onClick={() => void go()}>Run for {count} client{count === 1 ? '' : 's'}</Button></>}>
      <div className="flex flex-col gap-3">
        {err && <InlineError>{err}</InlineError>}
        <Segmented label="Which clients" value={mode} onChange={setMode} className="w-full"
          options={[{ id: 'default', label: dr?.clientIds ? `Chosen in settings (${dr.clientIds.length})` : `First ${dr?.clientLimit ?? 3} (settings)` }, { id: 'pick', label: 'Pick clients' }]} />
        {mode === 'pick' && (
          <ul className="scroll-y grid max-h-60 gap-x-3 gap-y-1.5 rounded-xl border border-line p-3 sm:grid-cols-2">
            {app.clients.map((c) => (
              <li key={c.id}>
                <Checkbox checked={picked.has(c.id)} label={<><span className="tabular mr-1.5 text-faint">{c.ordinal}</span>{c.name}</>}
                  onChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(c.id); else n.delete(c.id); return n; })} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
