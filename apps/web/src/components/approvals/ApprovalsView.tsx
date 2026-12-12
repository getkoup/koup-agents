'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, errorMessage, type ApprovalWithChange } from '@/lib/api';
import { agentName, countdown, dateTime, timeAgo } from '@/lib/format';
import { useAsync, useBoardEvents, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, cx, Dot, EmptyState, ErrorState, IconButton, Notice, Skeleton, Textarea, useNarrow, useToast } from '../ui';
import { Icon } from '../icons';
import { ChangeStatusBadge, ChangeView, RISK_TONE, changeHeadline } from '../changes/ChangeView';
import { useOpenCard } from '../cards/CardDrawer';

export function ApprovalsView({ approvalId }: { approvalId?: string }) {
  const app = useApp();
  const router = useRouter();
  const narrow = useNarrow();
  const now = useNow(1000);
  const { data, error, loading, reload, set } = useAsync(() => api.approvals(), 'all');
  useBoardEvents((ev) => { if (ev.type === 'approval.updated' || ev.type === 'board.resumed') void reload(); });

  const { pending, decided } = useMemo(() => {
    const list = data?.approvals ?? [];
    return {
      pending: list.filter((a) => a.status === 'pending').sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)),
      decided: list.filter((a) => a.status !== 'pending').sort((a, b) => (b.decidedAt ?? b.requestedAt).localeCompare(a.decidedAt ?? a.requestedAt)).slice(0, 100),
    };
  }, [data]);
  const all = [...pending, ...decided];
  const selectedId = approvalId ?? (narrow ? undefined : all[0]?.id);
  const selected = all.find((a) => a.id === selectedId);
  const showList = !narrow || !approvalId;
  const showDetail = !narrow || !!approvalId;

  const patch = (a: ApprovalWithChange) => set((d) => (d ? { approvals: d.approvals.map((x) => (x.id === a.id ? a : x)) } : d));

  return (
    <div className="flex h-full min-h-0">
      {showList && (
        <aside aria-label="Approvals" className="flex min-h-0 w-full flex-col border-line md:w-[360px] md:shrink-0 md:border-r">
          <div className="flex shrink-0 items-end justify-between gap-2 px-5 pb-3 pt-5 md:pt-7">
            <div>
              <h1 className="font-display text-[26px] leading-tight">Approvals</h1>
              <p className="mt-0.5 text-[13px] text-muted">{loading ? ' ' : pending.length ? `${pending.length} waiting for a decision` : 'Nothing waiting'}</p>
            </div>
            <IconButton label="Refresh" onClick={() => void reload()}><Icon name="refresh" size={15} /></IconButton>
          </div>
          <div className="scroll-y min-h-0 flex-1 px-2.5 pb-6">
            {loading && <div className="flex flex-col gap-1 px-2.5">{[0, 1, 2, 3].map((i) => <div key={i} className="flex flex-col gap-2 py-3"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-full" /></div>)}</div>}
            {!loading && error != null && <ErrorState error={error} onRetry={() => void reload()} compact />}
            {!loading && !error && all.length === 0 && (
              <EmptyState icon="shield" title="No approvals yet">When an agent proposes a change that is too large or needs a person, it lands here.</EmptyState>
            )}
            {pending.length > 0 && <ListGroup label="Pending">{pending.map((a) => <Row key={a.id} a={a} now={now} active={a.id === selectedId} />)}</ListGroup>}
            {decided.length > 0 && <ListGroup label="Decided">{decided.map((a) => <Row key={a.id} a={a} now={now} active={a.id === selectedId} />)}</ListGroup>}
          </div>
        </aside>
      )}
      {showDetail && (
        <section aria-label="Approval detail" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {narrow && (
            <div className="flex h-11 shrink-0 items-center px-2">
              <Button variant="ghost" size="sm" onClick={() => router.push('/approvals')}><Icon name="arrowLeft" size={14} />Approvals</Button>
            </div>
          )}
          {loading && !narrow ? <DetailSkeleton /> : selected ? (
            <Detail key={selected.id} a={selected} now={now} onPatch={patch} onReload={() => { void reload(); void app.refreshApprovals(); }} />
          ) : !loading && approvalId ? (
            <EmptyState icon="shield" title="Approval not found">It may belong to a client you cannot see.</EmptyState>
          ) : !loading && all.length > 0 ? null : null}
        </section>
      )}
    </div>
  );
}

function ListGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="mt-2"><h2 className="px-2.5 pb-1 pt-2 text-[12px] font-medium text-faint">{label}</h2><ul className="flex flex-col gap-px">{children}</ul></div>;
}

function Row({ a, now, active }: { a: ApprovalWithChange; now: number; active: boolean }) {
  const cr = a.changeRequest;
  const left = countdown(a.expiresAt, now);
  const risk = cr.review?.risk;
  return (
    <li>
      <Link href={`/approvals/${a.id}`} scroll={false} aria-current={active ? 'true' : undefined}
        className={cx('flex flex-col gap-1 rounded-xl px-3 py-2.5 transition-colors', active ? 'bg-active' : 'hover:bg-hover')}>
        <span className="flex items-center gap-2 text-[12px] text-muted">
          {risk ? <span className="inline-flex items-center gap-1.5" title={`${risk} risk`}><Dot tone={RISK_TONE[risk]} />{risk[0].toUpperCase() + risk.slice(1)} risk</span> : <span className="inline-flex items-center gap-1.5"><Dot tone="neutral" />Not reviewed</span>}
          <span className="text-faint">·</span><span className="truncate">{cr.clientName}</span>
          <span className={cx('tabular ml-auto shrink-0', a.status === 'pending' ? (left.expired ? 'text-danger' : left.soon ? 'text-warn' : 'text-faint') : 'text-faint')}>
            {a.status === 'pending' ? (left.expired ? 'Expired' : left.text) : a.status === 'approved' ? 'Approved' : a.status === 'rejected' ? 'Rejected' : 'Expired'}
          </span>
        </span>
        <span className={cx('line-clamp-2 text-[13.5px] leading-snug', a.status === 'pending' ? 'text-fg' : 'text-muted')}>{changeHeadline(cr)}</span>
        {a.status === 'pending' && !a.canIDecide && <span className="inline-flex items-center gap-1 text-[12px] text-faint"><Icon name="lock" size={11} />Someone else decides</span>}
      </Link>
    </li>
  );
}

function DetailSkeleton() {
  return <div className="mx-auto flex max-w-[760px] flex-col gap-4 px-6 pt-10"><Skeleton className="h-3.5 w-48" /><Skeleton className="h-8 w-4/5" /><Skeleton className="mt-4 h-28 w-full rounded-xl" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></div>;
}

function Detail({ a, now, onPatch, onReload }: { a: ApprovalWithChange; now: number; onPatch: (a: ApprovalWithChange) => void; onReload: () => void }) {
  const app = useApp();
  const toast = useToast();
  const openCard = useOpenCard();
  const cr = a.changeRequest;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const [watchdog, setWatchdog] = useState<Awaited<ReturnType<typeof api.changeRequest>>['watchdog']>([]);
  useEffect(() => { api.changeRequest(cr.id).then((r) => setWatchdog(r.watchdog)).catch(() => setWatchdog([])); }, [cr.id, cr.status]);

  const left = countdown(a.expiresAt, now);
  const killed = !!app.killSwitch?.enabled;
  const decidable = !app.session.viewingAs && a.status === 'pending' && a.canIDecide && !left.expired && !killed;
  const why = app.session.viewingAs ? 'Return to your account to make decisions.' : a.status !== 'pending' ? null : killed ? 'The kill switch is on, so approvals are paused.'
    : left.expired ? 'This request has expired.' : !a.canIDecide
      ? (a.requiredPower === 'all' ? 'This change is large enough that only the Owner or Ops can decide it.' : 'Only this client’s account manager, the Owner or Ops can decide this.') : null;

  const decide = async (kind: 'approve' | 'reject') => {
    if (kind === 'reject' && !note.trim()) { setErr('Add a short reason before rejecting.'); noteRef.current?.focus(); return; }
    setBusy(kind); setErr(null);
    const before = a;
    // Optimistic: show the decision at once, roll back if the server refuses.
    onPatch({ ...a, status: kind === 'approve' ? 'approved' : 'rejected', decidedByName: app.session.user.displayName, decidedAt: new Date().toISOString(), note: note.trim() || null });
    try {
      const res = kind === 'approve' ? await api.approve(a.id, note.trim() || undefined) : await api.reject(a.id, note.trim());
      onPatch({ ...a, ...res, changeRequest: cr });
      toast('ok', kind === 'approve' ? 'Approved. The change was applied as a simulation.' : 'Rejected');
      setNote('');
      onReload();
    } catch (e) {
      onPatch(before);
      setErr(errorMessage(e));
      toast('danger', `Could not ${kind}: ${errorMessage(e)}`);
    }
    setBusy(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-y min-h-0 flex-1">
        <article className="mx-auto max-w-[760px] px-5 pb-10 pt-4 sm:px-8 md:pt-8">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-muted">
            <ChangeStatusBadge status={cr.status} /><span className="text-faint">·</span><span>{cr.clientName}</span>
            {a.status === 'pending' && <><span className="text-faint">·</span><span className={cx('tabular', left.expired ? 'text-danger' : left.soon ? 'text-warn' : '')} title={`Expires ${dateTime(a.expiresAt)}`}>{left.expired ? 'Expired' : `Expires in ${left.text}`}</span></>}
          </div>
          <h2 className="mt-2 font-display text-[26px] leading-snug">{changeHeadline(cr)}</h2>
          <p className="mt-1.5 text-[13.5px] text-muted">
            Proposed by the {agentName(cr.proposedByAgentId)} {timeAgo(cr.createdAt, now)} ·{' '}
            <button type="button" className="underline decoration-line-strong underline-offset-4 hover:text-fg" onClick={() => openCard(cr.cardId)}>Open the card</button>
          </p>
          <div className="mt-6"><ChangeView cr={cr} watchdog={watchdog} showMeta={false} /></div>
        </article>
      </div>

      <footer className="shrink-0 border-t border-line bg-bg">
        <div className="mx-auto max-w-[760px] px-5 py-3 sm:px-8">
          {a.status !== 'pending' ? (
            <p className="flex flex-wrap items-center gap-x-2 text-[13.5px] text-muted">
              <Icon name={a.status === 'approved' ? 'checkCircle' : a.status === 'rejected' ? 'xCircle' : 'clock'} size={16} className={a.status === 'approved' ? 'text-ok' : a.status === 'rejected' ? 'text-danger' : 'text-faint'} />
              {a.status === 'expired' ? `Expired ${dateTime(a.expiresAt)} with no decision.` : <span>{a.status === 'approved' ? 'Approved' : 'Rejected'} by <span className="text-fg">{a.decidedByName ?? 'someone'}</span> · {dateTime(a.decidedAt)}{a.note ? <> · “{a.note}”</> : ''}</span>}
            </p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {why && <Notice tone="lock">{why}</Notice>}
              {err && <Notice tone="danger">{err}</Notice>}
              {decidable && (
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
                  <Textarea ref={noteRef} rows={1} maxLength={1000} value={note} onChange={(e) => { setNote(e.target.value); if (err) setErr(null); }}
                    aria-label="Note" placeholder="Note (required to reject)" className="min-h-9 flex-1 resize-none" />
                  <div className="flex shrink-0 gap-2">
                    <Button variant="secondary" className="flex-1 sm:flex-none" disabled={busy !== null} busy={busy === 'reject'} onClick={() => void decide('reject')}>Reject</Button>
                    <Button variant="primary" className="flex-1 sm:flex-none" disabled={busy !== null} busy={busy === 'approve'} onClick={() => void decide('approve')}><Icon name="check" size={14} />Approve</Button>
                  </div>
                </div>
              )}
              {!decidable && (
                <div className="flex justify-end gap-2"><Button disabled>Reject</Button><Button variant="primary" disabled><Icon name="check" size={14} />Approve</Button></div>
              )}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
