'use client';
import { useEffect, useState } from 'react';
import type { ChangeAction, HardLimits, Uuid } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { ACTION_LABEL } from '@/lib/format';
import { useApp } from '../AppProvider';
import { Button, Checkbox, cx, Field, IconButton, InlineError, Input, Notice, Section, Segmented, Switch, useToast } from '../ui';
import { Icon } from '../icons';

const ACTIONS = Object.keys(ACTION_LABEL) as ChangeAction[];
type NumKey = 'humanAbovePctPerDay' | 'blockAbovePctPerDay' | 'accountManagerMaxPct' | 'maxChangesPerClientPerDay' | 'approvalTtlHours' | 'watchdogIntervalMinutes' | 'watchdogWindowHours' | 'watchdogOverspendRatio';
interface NumField { key: NumKey; label: string; hint: string; unit?: string; step?: number }
const CHANGE_FIELDS: NumField[] = [
  { key: 'humanAbovePctPerDay', label: 'A person decides above', unit: '% a day', hint: 'A change bigger than this, counted across today, waits for a person.' },
  { key: 'blockAbovePctPerDay', label: 'Refused above', unit: '% a day', hint: 'Anything bigger is refused outright.' },
  { key: 'accountManagerMaxPct', label: 'Own-client approval limit', unit: '%', hint: 'Larger changes require approval rights for all clients.' },
  { key: 'maxChangesPerClientPerDay', label: 'Changes per client per day', unit: 'max', hint: 'Counts changes applied today.' },
  { key: 'approvalTtlHours', label: 'Approval requests expire after', unit: 'hours', hint: 'Unanswered requests expire.' },
];
const WATCH_FIELDS: NumField[] = [
  { key: 'watchdogIntervalMinutes', label: 'Check every', unit: 'minutes', hint: 'How often applied changes are re-checked.' },
  { key: 'watchdogWindowHours', label: 'Keep watching for', unit: 'hours', hint: 'How long after applying it keeps watching.' },
  { key: 'watchdogOverspendRatio', label: 'Roll back at overspend ratio', unit: '×', step: 0.05, hint: 'Spend above budget × this ratio rolls the change back.' },
];
const ALL_FIELDS = [...CHANGE_FIELDS, ...WATCH_FIELDS];

export function HardLimitsForm({ admin }: { admin: boolean }) {
  const { settings, refreshSettings } = useApp();
  const toast = useToast();
  const limits = settings!.hardLimits;
  const [d, setD] = useState<HardLimits>(limits);
  const [delta, setDelta] = useState<{ cur: string; amount: string }[]>([]);
  const [follow, setFollow] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = (l: HardLimits) => { setD(l); setDelta(Object.entries(l.autoApplyMaxAbsDelta).map(([cur, a]) => ({ cur, amount: String(a) }))); setFollow(l.followUpDays.join(', ')); };
  useEffect(() => reset(limits), [limits]);

  const baseDelta = Object.entries(limits.autoApplyMaxAbsDelta).map(([cur, a]) => ({ cur, amount: String(a) }));
  const dirty = JSON.stringify(d) !== JSON.stringify(limits) || JSON.stringify(delta) !== JSON.stringify(baseDelta) || follow !== limits.followUpDays.join(', ');

  const save = async () => {
    if (!admin || busy) return;
    setErr(null);
    const abs: Record<string, number> = {};
    for (const r of delta) {
      const cur = r.cur.trim(); const n = Number(r.amount);
      if (!cur) { setErr('Every currency row needs a code (or "default").'); return; }
      if (!Number.isFinite(n) || n < 0) { setErr(`"${r.amount}" is not a valid amount for ${cur}.`); return; }
      abs[cur] = n;
    }
    if (!('default' in abs)) { setErr('Keep a "default" row for currencies that are not listed.'); return; }
    const days = follow.split(/[,\s]+/).filter(Boolean).map(Number);
    if (days.length > 6 || days.some((n) => !Number.isInteger(n) || n < 1 || n > 60)) { setErr('Use up to six follow-up days, each between 1 and 60.'); return; }
    for (const f of ALL_FIELDS) if (!Number.isFinite(d[f.key]) || d[f.key] < 0) { setErr(`${f.label} must be a number, zero or more.`); return; }
    if (d.humanAbovePctPerDay > d.blockAbovePctPerDay) { setErr('"A person decides above" cannot be higher than "Refused above".'); return; }
    const autoApplyActions = d.autoApplyActions.filter((a) => d.allowedActions.includes(a));
    setBusy(true);
    try { await api.patchLimits({ ...d, autoApplyMaxAbsDelta: abs, followUpDays: days, autoApplyActions }); await refreshSettings(); toast('ok', 'Hard limits saved'); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const toggle = (key: 'allowedActions' | 'autoApplyActions', a: ChangeAction, on: boolean) => setD((s) => ({ ...s, [key]: on ? [...new Set([...s[key], a])] : s[key].filter((x) => x !== a) }));
  const ro = !admin;

  const numRow = (f: NumField) => (
    <li key={f.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
      <label htmlFor={`hl-${f.key}`} className="min-w-0 flex-1"><span className="block text-[13.5px]">{f.label}</span><span className="block text-[12.5px] text-muted">{f.hint}</span></label>
      <span className="flex items-center gap-2">
        <Input id={`hl-${f.key}`} type="number" min={0} step={f.step ?? 1} disabled={ro} value={Number.isNaN(d[f.key]) ? '' : d[f.key]}
          onChange={(e) => setD({ ...d, [f.key]: e.target.value === '' ? NaN : Number(e.target.value) })} className="!w-24 text-right tabular" />
        <span className="w-14 text-[12.5px] text-muted">{f.unit}</span>
      </span>
    </li>
  );

  return (
    <div className="flex flex-col">
      <h3 className="mb-1 text-[15px] font-semibold">Hard limits</h3>
      <p className="mb-4 max-w-[62ch] text-[13px] leading-relaxed text-muted">
        Changes requested through a client group always need human approval.
        {ro && ' Only the Owner can change these limits.'}
      </p>
      {err && <div className="mb-4"><InlineError>{err}</InlineError></div>}

      <Section title="Size of a change" className="!pt-2">
        <ul className="divide-y divide-line border-y border-line">
          {CHANGE_FIELDS.map(numRow)}
          <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3">
            <label htmlFor="hl-follow" className="min-w-0 flex-1"><span className="block text-[13.5px]">Follow-up checks</span><span className="block text-[12.5px] text-muted">Days after applying, comma separated, like 3, 7.</span></label>
            <span className="flex items-center gap-2"><Input id="hl-follow" disabled={ro} value={follow} onChange={(e) => setFollow(e.target.value)} className="!w-24 text-right" /><span className="w-14 text-[12.5px] text-muted">days</span></span>
          </li>
        </ul>
      </Section>

      <Section title="Applied without a person" description="The largest absolute change an agent may apply on its own, per currency. Larger changes wait for approval.">
        <ul className="flex flex-col gap-2">
          {delta.map((r, i) => (
            <li key={i} className="flex items-center gap-2">
              <Input aria-label="Currency code" disabled={ro || r.cur === 'default'} value={r.cur} onChange={(e) => setDelta((s) => s.map((x, j) => (j === i ? { ...x, cur: e.target.value.toUpperCase() === 'DEFAULT' ? 'default' : e.target.value.toUpperCase() } : x)))} className="!w-28 font-mono" />
              <Input aria-label={`Amount for ${r.cur || 'new currency'}`} type="number" min={0} disabled={ro} value={r.amount} onChange={(e) => setDelta((s) => s.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} className="!w-32 text-right tabular" />
              {!ro && r.cur !== 'default' && <IconButton label={`Remove ${r.cur || 'row'}`} onClick={() => setDelta((s) => s.filter((_, j) => j !== i))}><Icon name="x" size={15} /></IconButton>}
            </li>
          ))}
        </ul>
        {!ro && <Button size="sm" variant="ghost" className="mt-2" onClick={() => setDelta((s) => [...s, { cur: '', amount: '' }])}><Icon name="plus" size={14} />Add currency</Button>}
      </Section>

      <Section title="Actions" description="Which kinds of change agents may propose, and which of those may go through without a person (within the limits above).">
        <ul className="divide-y divide-line border-y border-line">
          <li className="hidden grid-cols-[1fr_88px_150px] gap-3 py-2 text-[12px] text-faint @lg:grid"><span>Action</span><span>Allowed</span><span>Without a person</span></li>
          {ACTIONS.map((a) => {
            const allowed = d.allowedActions.includes(a);
            return (
              <li key={a} className="grid grid-cols-1 gap-2 py-2.5 @lg:grid-cols-[1fr_88px_150px] @lg:items-center @lg:gap-3">
                <span className="text-[13.5px]">{ACTION_LABEL[a]}</span>
                <Checkbox label={<span className="@lg:sr-only">Allowed</span>} checked={allowed} disabled={ro} onChange={(v) => toggle('allowedActions', a, v)} />
                <Checkbox label={<span className="@lg:sr-only">Without a person</span>} checked={d.autoApplyActions.includes(a) && allowed} disabled={ro || !allowed} onChange={(v) => toggle('autoApplyActions', a, v)} />
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title="Watchdog" description="After a change is applied, the watchdog keeps checking spend and rolls the change back if it overspends.">
        <ul className="divide-y divide-line border-y border-line">{WATCH_FIELDS.map(numRow)}</ul>
      </Section>

      <Section title="Second review">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3">
          <span className="text-[13.5px]">A second AI reviews every change<span className="block text-[12.5px] text-muted">The Safety Reviewer checks each change before it is applied or sent for approval.</span></span>
          <Switch checked={d.reviewerRequired} disabled={ro} onChange={(v) => setD({ ...d, reviewerRequired: v })} label="A second AI reviews every change" />
        </div>
      </Section>

      {!ro && (
        <div className={cx('flex flex-wrap items-center gap-2 py-3', dirty && 'sticky bottom-0 -mx-1 border-t border-line bg-bg px-1')}>
          <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()}>Save hard limits</Button>
          <Button variant="ghost" disabled={!dirty} onClick={() => { reset(limits); setErr(null); }}>Discard changes</Button>
          {dirty && <span className="ml-auto text-[12.5px] text-muted">Unsaved changes</span>}
        </div>
      )}
    </div>
  );
}

export function DailyRunForm({ admin }: { admin: boolean }) {
  const { settings, clients, refreshSettings } = useApp();
  const toast = useToast();
  const dr = settings!.dailyRun;
  const [mode, setMode] = useState<'first' | 'list'>(dr.clientIds ? 'list' : 'first');
  const [limit, setLimit] = useState(String(dr.clientLimit));
  const [picked, setPicked] = useState<Set<Uuid>>(new Set(dr.clientIds ?? []));
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ro = !admin;
  const save = async () => {
    if (!admin || busy) return;
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 50) { setErr('Client limit must be a whole number from 1 to 50.'); return; }
    if (mode === 'list' && picked.size === 0) { setErr('Pick at least one client, or switch to "First clients".'); return; }
    setBusy(true); setErr(null);
    try { await api.patchDailyRun({ clientLimit: n, clientIds: mode === 'list' ? [...picked] : null }); await refreshSettings(); toast('ok', 'Daily run settings saved'); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  const shown = clients.filter((c) => !q.trim() || `${c.ordinal} ${c.name}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="flex flex-col">
      {ro && <Notice tone="lock" icon="lock" className="mb-6">Only the Owner can change the daily review.</Notice>}
      {err && <div className="mb-4"><InlineError>{err}</InlineError></div>}
      <Section title="When" className="!pt-0">
        <ul className="divide-y divide-line border-y border-line text-[13.5px]">
          <li className="flex items-center justify-between py-2.5"><span>Time</span><span className="text-muted">{dr.time} every day</span></li>
          <li className="flex items-center justify-between py-2.5"><span>Time zone</span><span className="text-muted">{dr.timezone}</span></li>
        </ul>
        <p className="mt-2 text-[12.5px] text-faint">The time is fixed by the scheduler and cannot be changed here.</p>
      </Section>
      <Section title="Which clients">
        {ro ? <p className="text-[13.5px]">{mode === 'first' ? 'First clients by spend' : 'A chosen list'}</p> : <Segmented size="sm" className="max-w-full flex-wrap" label="Client selection" value={mode} onChange={(v) => { if (!ro) setMode(v); }} options={[{ id: 'first', label: 'First clients by spend' }, { id: 'list', label: 'A chosen list', count: picked.size }]} />}
        {mode === 'first' ? (
          <div className="mt-4 max-w-xs">
            <Field label="How many clients" hint="Ranked by spend, 1 to 50.">{(id) => <Input id={id} type="number" min={1} max={50} disabled={ro} value={limit} onChange={(e) => setLimit(e.target.value)} className="!w-28" />}</Field>
          </div>
        ) : (
          <div className="mt-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Input aria-label="Search clients" placeholder="Search clients" value={q} onChange={(e) => setQ(e.target.value)} className="!max-w-xs" />
              <span className="text-[12.5px] text-muted">{picked.size} chosen</span>
              {!ro && picked.size > 0 && <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>}
            </div>
            <ul className="scroll-y grid max-h-72 gap-x-4 gap-y-2 rounded-xl border border-line p-3 @lg:grid-cols-2">
              {shown.map((c) => (
                <li key={c.id}><Checkbox disabled={ro} checked={picked.has(c.id)} label={<><span className="tabular text-faint">#{c.ordinal}</span> {c.name}</>}
                  onChange={(v) => setPicked((s) => { const n = new Set(s); if (v) n.add(c.id); else n.delete(c.id); return n; })} /></li>
              ))}
              {shown.length === 0 && <li className="text-[13px] text-muted">No client matches “{q}”.</li>}
            </ul>
          </div>
        )}
        <p className="mt-3 text-[12.5px] text-faint">Each client checked uses part of the ChatGPT quota.</p>
      </Section>
      {!ro && <div><Button variant="primary" busy={busy} onClick={() => void save()}>Save daily run</Button></div>}
    </div>
  );
}
