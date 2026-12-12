'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import type { AuditEntry } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { agentName, dateTime, LEVEL_LABEL, timeAgo } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, CodeBlock, cx, Dot, EmptyState, ErrorState, Field, FilterPill, InlineError, Input, LoadingBlock, Modal, Notice, Select, Switch, Tag, useToast, type Tone } from '../ui';
import { Icon } from '../icons';

/* ------------------------------------------------------------------ Kill switch */
const CONFIRM_WORD = 'STOP';

export function KillSwitchPanel() {
  const { killSwitch, session, setKillSwitch } = useApp();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const on = !!killSwitch?.enabled;
  const can = session.user.canKillSwitch && !session.viewingAs;
  const close = () => { setConfirm(false); setTyped(''); setErr(null); };
  const toggle = async () => {
    if (!can || busy) return;
    setBusy(true); setErr(null);
    try {
      const k = await api.killSwitch({ enabled: !on, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      setKillSwitch(k); close(); setReason('');
      toast(on ? 'ok' : 'danger', on ? 'Kill switch is off. Agents resume.' : 'Kill switch is on. Everything is stopped.');
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const ready = on || typed.trim().toUpperCase() === CONFIRM_WORD;

  return (
    <section aria-labelledby="ks-title" className={cx('rounded-2xl border p-5', on ? 'border-danger/40 bg-danger-soft' : 'border-line')}>
      <div className="flex items-start gap-4">
        <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', on ? 'bg-danger text-white' : 'bg-sunken text-muted')}><Icon name="power" size={18} /></span>
        <div className="min-w-0 flex-1">
          <h3 id="ks-title" className="text-[15px] font-semibold">{on ? 'Kill switch is on. Everything is stopped.' : 'Kill switch is off'}</h3>
          <p className="mt-1 max-w-[62ch] text-[13px] leading-relaxed text-muted">
            While it is on, no task is picked up, running agents are stopped, and nobody can chat, post to client groups or approve changes.
          </p>
          {killSwitch?.changedAt && <p className="mt-2 text-[12.5px] text-faint">Last changed {dateTime(killSwitch.changedAt)}{killSwitch.reason ? ` · “${killSwitch.reason}”` : ''}</p>}
        </div>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        {!can ? (
          <p className="flex items-center gap-2 text-[13px] text-muted"><Icon name="lock" size={14} />Only the Owner can turn the kill switch {on ? 'off' : 'on'}.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[min(100%,220px)] flex-1">
              <Field label="Reason" hint="Shown in the banner and the audit log.">{(id) => <Input id={id} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder={on ? 'What was fixed' : 'Why you are stopping everything'} />}</Field>
            </div>
            <Button variant={on ? 'primary' : 'danger'} onClick={() => setConfirm(true)}><Icon name="power" size={15} />{on ? 'Turn off' : 'Turn on'}</Button>
          </div>
        )}
      </div>

      {can && <KillSwitchHistory />}

      <Modal open={confirm} onClose={close} tone={on ? undefined : 'danger'} title={on ? 'Turn the kill switch off?' : 'Stop every agent now?'}
        description={on ? 'Agents resume picking up queued tasks.' : 'Running agents are stopped and their tasks go back to the queue. Nobody can chat, post to client groups or approve until you turn it off.'}
        footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant={on ? 'primary' : 'danger'} busy={busy} disabled={!ready} onClick={() => void toggle()}>{on ? 'Turn off' : 'Stop everything'}</Button></>}>
        <div className="flex flex-col gap-3">
          {err && <InlineError>{err}</InlineError>}
          {reason.trim() ? <p className="text-[13px]">Reason: “{reason.trim()}”</p> : <p className="text-[13px] text-muted">No reason given.</p>}
          {!on && (
            <Field label={<>Type <span className="font-mono font-semibold">{CONFIRM_WORD}</span> to confirm</>}>
              {(id) => <Input id={id} data-autofocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && ready) void toggle(); }} />}
            </Field>
          )}
        </div>
      </Modal>
    </section>
  );
}

function KillSwitchHistory() {
  const { killSwitch } = useApp();
  const { data, error, loading } = useAsync(() => api.audit({ limit: 200 }), `audit-ks-${killSwitch?.changedAt ?? ''}`);
  const rows = (data?.entries ?? []).filter((e) => e.action.startsWith('kill_switch')).slice(0, 8);
  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="mb-2 text-[12.5px] font-medium text-muted">History</p>
      {loading && !data ? <LoadingBlock rows={2} /> : error ? <p className="text-[13px] text-muted">Could not load the history: {errorMessage(error)}</p> : rows.length === 0 ? (
        <p className="text-[13px] text-faint">It has not been used yet.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((e) => {
            const en = e.details.enabled;
            const reason = typeof e.details.reason === 'string' ? e.details.reason : null;
            return (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                <span className="tabular text-faint">{dateTime(e.at)}</span>
                <span>{e.actorName ?? 'Someone'}</span>
                <span className={e.outcome === 'denied' ? 'text-lock' : 'text-muted'}>{e.outcome === 'denied' ? 'tried and was refused' : en === true ? 'turned it on' : en === false ? 'turned it off' : e.outcome}</span>
                {reason && <span className="text-muted">· “{reason}”</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Agents */
export function AgentsList() {
  const { agents, session } = useApp();
  const assigned = agents.filter(a => a.myLevel > 0 && a.kind === 'ai' && a.enabled);
  return (
    <ul className="divide-y divide-line">
      {assigned.map(a => (
        <li key={a.id} className="flex items-center gap-3 py-3">
          <Icon name={a.id === 'mother' ? 'sparkle' : 'bot'} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{a.id === 'mother' ? session.persona?.name ?? a.name : a.name}</p>
            <p className="mt-1 text-xs text-muted">{a.description}</p>
            <p className="mt-1 text-xs text-faint">{LEVEL_LABEL[a.myLevel]}</p>
          </div>
          {!session.viewingAs && <Link href={'/?agent=' + encodeURIComponent(a.id)} className="rounded-lg border border-line px-3 py-1 text-sm hover:bg-hover">Chat</Link>}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ Audit */
const OUTCOME_TONE: Record<AuditEntry['outcome'], Tone> = { allowed: 'ok', denied: 'lock', error: 'danger', info: 'neutral' };
const OUTCOME_TEXT: Record<AuditEntry['outcome'], string> = { allowed: 'Allowed', denied: 'Refused', error: 'Error', info: 'Info' };

export function AuditTable() {
  const { data, error, loading, reload } = useAsync(() => api.audit({ limit: 100 }), 'audit');
  const [outcome, setOutcome] = useState<AuditEntry['outcome'] | ''>('');
  const [open, setOpen] = useState<number | null>(null);
  const entries = useMemo(() => (data?.entries ?? []).filter((e) => !outcome || e.outcome === outcome), [data, outcome]);
  if (loading && !data) return <LoadingBlock rows={6} />;
  if (error || !data) return <ErrorState error={error} onRetry={() => void reload()} />;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <FilterPill label="Outcome" value={outcome} allLabel="Any outcome" onChange={setOutcome}
          options={(Object.keys(OUTCOME_TEXT) as AuditEntry['outcome'][]).map((o) => ({ id: o, label: OUTCOME_TEXT[o] }))} />
        <span className="text-[12.5px] text-muted">Latest 100</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void reload()}><Icon name="refresh" size={14} />Refresh</Button>
      </div>
      {entries.length === 0 ? <EmptyState icon="doc" title="Nothing to show">{outcome ? 'No entries with this outcome.' : 'Nothing has been audited yet.'}</EmptyState> : (
        <ul className="divide-y divide-line border-y border-line">
          {entries.map((e) => {
            const hasDetails = Object.keys(e.details).length > 0;
            return (
              <li key={e.id}>
                <button type="button" disabled={!hasDetails} aria-expanded={hasDetails ? open === e.id : undefined} onClick={() => setOpen((o) => (o === e.id ? null : e.id))}
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-1 py-2 text-left text-[13px] enabled:hover:bg-hover @xl:grid-cols-[128px_minmax(84px,140px)_minmax(0,1fr)_auto]">
                  <span className="tabular text-[12.5px] text-faint @max-xl:order-3">{dateTime(e.at)}</span>
                  <span className="truncate">{e.actorName ?? (e.agentId ? agentName(e.agentId) : e.actorKind)}</span>
                  <span className="truncate font-mono text-[12px] text-muted @max-xl:order-4">{e.action}</span>
                  <span className="flex items-center gap-1.5 justify-self-end"><Dot tone={OUTCOME_TONE[e.outcome]} /><span className="text-[12.5px] text-muted">{OUTCOME_TEXT[e.outcome]}</span></span>
                </button>
                {open === e.id && hasDetails && <div className="pb-3"><CodeBlock value={e.details} maxH="max-h-56" /></div>}
              </li>
            );
          })}
        </ul>
      )}
      {data.entries.some((e) => e.outcome === 'denied') && !outcome && <Notice tone="neutral" icon="info">Refused attempts are kept so you can see who tried what.</Notice>}
    </div>
  );
}
