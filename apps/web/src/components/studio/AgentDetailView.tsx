'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { dateTime, duration, GROUP_LABEL, num, timeAgo } from '@/lib/format';
import { useAsync, useNow } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Checkbox, Disclosure, ErrorState, Facts, Field, Input, LoadingBlock, Modal, Notice, plainName, Segmented, Select, Switch, Tag, useToast } from '../ui';
import { studioApi, type AgentConfig, type AgentDetail, type ConfigPatch, type Revision } from './api';
import { ReceiverList, toggled } from './CreateAgent';
import { studioName, successRate } from './directory';
import { AgentMark, Block, DayChart, LiveText, roleLabel, Stats, useLiveReload, WorkList } from './parts';
import { SharedInstructions } from './SharedInstructions';
import { ProposalList } from './Proposals';
import { ChangeList, ReviewChange } from './ReviewChange';

type Tab = 'overview' | 'setup' | 'skills' | 'general' | 'history' | 'proposals';
const same = (a: unknown, b: unknown) => (Array.isArray(a) && Array.isArray(b) ? [...a].sort().join() === [...b].sort().join() : a === b);
const EFFORT_LABEL: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Highest' };

export function AgentDetailView({ id, section, onBack, onChanged }: { id: string; section: string | null; onBack: () => void; onChanged: () => void }) {
  const { refreshAgents } = useApp();
  const toast = useToast();
  const now = useNow(1000);
  const { data, error, loading, reload } = useAsync(() => studioApi.agent(id), id);
  useLiveReload(reload);
  const [tab, setTab] = useState<Tab>(section === 'setup' || section === 'history' ? section : 'overview');
  const [draft, setDraft] = useState<ConfigPatch>({});
  const [reviewing, setReviewing] = useState(false);
  const [restore, setRestore] = useState<Revision | null>(null);
  const [leaving, setLeaving] = useState(false);

  // The draft holds only what differs, so a background refresh never overwrites typing and never sends an untouched field.
  const patch = useMemo(() => {
    if (!data) return {};
    return Object.fromEntries(Object.entries(draft).filter(([k, v]) => !same(v, data.config[k as keyof AgentConfig]))) as ConfigPatch;
  }, [draft, data]);
  const dirty = Object.keys(patch).length;
  useEffect(() => {
    if (!dirty) return;
    const stop = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);
  const refresh = () => { void reload(); void refreshAgents(); onChanged(); };

  if (!data) return <div className="mx-auto w-full max-w-[860px] px-4 pt-6 sm:px-8"><Back onClick={onBack} />{loading ? <LoadingBlock className="mt-8" rows={6} /> : <ErrorState error={error} onRetry={() => void reload()} />}</div>;
  const { agent, policy } = data;
  const config: AgentConfig = { ...data.config, ...patch };
  const set = (p: ConfigPatch) => setDraft((d) => ({ ...d, ...p }));
  const pending = data.suggestions.filter((s) => s.status === 'pending').length;
  const sections: { id: Tab; label: string; count?: number }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'setup', label: policy.instructions ? 'Rules & instructions' : 'Setup' },
  ];
  if (agent.kind === 'ai' && (data.tools.length || policy.handoffs)) sections.push({ id: 'skills', label: policy.handoffs ? 'Skills & handoffs' : 'Skills' });
  if (policy.name || policy.enabled || policy.model) sections.push({ id: 'general', label: 'Model & setup' });
  sections.push({ id: 'history', label: 'History' }, { id: 'proposals', label: 'Proposals', count: pending || undefined });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="scroll-y min-h-0 flex-1">
        <div className="mx-auto w-full max-w-[860px] px-4 pb-16 pt-5 sm:px-8 sm:pt-7">
          <Back onClick={() => (dirty ? setLeaving(true) : onBack())} />
          <header className="mt-4 flex flex-wrap items-start gap-4">
            <AgentMark agent={agent} size={46} />
            <div className="min-w-0 flex-1 basis-[240px]">
              <h1 className="break-words font-display text-[28px] leading-tight">{studioName(agent)}</h1>
              <p className="mt-1 text-[13.5px] leading-relaxed text-muted">{agent.id === 'mother' ? `${agent.name} coordinates requests for all personal agents. These totals include the whole team. Other people’s questions stay private.` : agent.description}</p>
              <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1"><LiveText agent={agent} /><span className="text-[12.5px] text-muted">{roleLabel(agent)}{agent.templateName && ` from ${agent.templateName}`}</span>
                {data.version > 0 && <Tag>Version {data.version}</Tag>}
              </p>
            </div>
            {agent.canChat && <Link href={`/?agent=${encodeURIComponent(agent.id)}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-ink px-3 text-[13.5px] font-medium text-ink-fg hover:opacity-90"><Icon name="chat" size={14} />Chat</Link>}
          </header>
          <Segmented<Tab> className="mt-6 max-w-full flex-wrap" label="Agent sections" value={tab} onChange={setTab} options={sections} />
          {error != null && <Notice tone="warn" className="mt-4" icon="alert">Live updates stopped. Showing the last loaded details.</Notice>}

          {tab === 'overview' && <Overview data={data} now={now} />}
          {tab === 'setup' && (
            <div className="mt-6">
              {policy.reason && <Notice icon="lock">{policy.reason}</Notice>}
              {policy.instructions && (
                <Block className={policy.reason ? '!mt-5' : '!mt-0'} title="Rules & instructions"
                  sub="These instructions apply to new runs for everyone. They cannot grant skills, expand client access or override safety checks.">
                  <SharedInstructions value={config.instructions} onChange={(instructions) => set({ instructions })} />
                </Block>
              )}
            </div>
          )}
          {tab === 'skills' && <Skills data={data} config={config} set={set} />}
          {tab === 'general' && <General data={data} config={config} set={set} />}
          {tab === 'history' && (
            <Block title="Version history" sub="Up to 30 recent versions. Restoring adds a new version and keeps the earlier ones." className="!mt-6">
              {!data.revisions.length && <p className="border-y border-line py-8 text-center text-[13px] text-faint">{policy.reason ?? 'No changes yet. Your first edit starts the history.'}</p>}
              <ul className="divide-y divide-line border-y border-line empty:hidden">
                {data.revisions.map((r) => <RevisionRow key={r.id} r={r} now={now} current={r.version === data.version} canRestore={policy.instructions && !dirty} onRestore={() => setRestore(r)} />)}
              </ul>
              {dirty > 0 && data.revisions.length > 1 && <p className="mt-2 text-[12.5px] text-muted">Save or discard your edits before restoring a version.</p>}
            </Block>
          )}
          {tab === 'proposals' && (
            <Block title="Team proposals" sub="Suggested by people who use this agent. You decide what becomes part of its instructions." className="!mt-6">
              <ProposalList items={data.suggestions} onReviewed={refresh} />
            </Block>
          )}
        </div>
      </div>

      {dirty > 0 && (
        <div role="region" aria-label="Unsaved changes" className="shrink-0 border-t border-line bg-surface px-4 py-2.5 sm:px-8">
          <div className="mx-auto flex max-w-[860px] flex-wrap items-center justify-end gap-2">
            <span className="flex-1 whitespace-nowrap text-[13px] text-muted">{dirty} unsaved {dirty === 1 ? 'change' : 'changes'}</span>
            <Button variant="ghost" onClick={() => setDraft({})}>Discard</Button>
            <Button variant="primary" onClick={() => setReviewing(true)}>Review changes</Button>
          </div>
        </div>
      )}
      {reviewing && (
        <ReviewChange title={`Update ${agent.name}?`} confirmLabel="Save changes" onClose={() => setReviewing(false)} onStale={() => { setReviewing(false); void reload(); }}
          run={(o) => studioApi.change(id, { version: data.version, patch, ...o })}
          onSaved={(r) => { setReviewing(false); setDraft({}); toast('ok', `Saved as version ${r.version}`); refresh(); }} />
      )}
      {restore && (
        <ReviewChange title={`Restore version ${restore.version}?`} confirmLabel="Restore version" onClose={() => setRestore(null)} onStale={() => { setRestore(null); void reload(); }}
          run={({ confirm, note }) => studioApi.revert(id, { version: data.version, toVersion: restore.version, confirm, note })}
          onSaved={(r) => { setRestore(null); toast('ok', `Restored as version ${r.version}`); refresh(); }} />
      )}
      <Modal open={leaving} onClose={() => setLeaving(false)} title="Discard your changes?" description={`Your edits to ${agent.name} have not been saved.`}
        footer={<><Button onClick={() => setLeaving(false)}>Keep editing</Button><Button variant="danger" onClick={onBack}>Discard</Button></>} />
    </div>
  );
}

function Back({ onClick }: { onClick: () => void }) { return <Button variant="ghost" size="sm" className="-ml-2.5" onClick={onClick}><Icon name="arrowLeft" size={14} />All agents</Button>; }

function Overview({ data, now }: { data: AgentDetail; now: number }) {
  const { agent, config } = data;
  const c = agent.counts;
  const ai = agent.kind === 'ai';
  return (
    <div className="mt-6">
      <Stats items={[
        { label: ai ? 'Running now' : 'In progress', value: c.running, tone: 'accent' }, { label: 'Queued', value: c.queued }, { label: 'Waiting', value: c.waiting, hint: 'On others or a start time' },
        ...(ai ? [{ label: 'Runs', value: c.runs, hint: `${num(c.runsWeek)} in the last 7 days` }] : []), { label: 'Cards created', value: c.cards, hint: `${num(c.cardsWeek)} in the last 7 days` }, { label: 'Failed cards', value: c.failedWeek, hint: 'Last 7 days', tone: 'danger' },
      ]} />
      {ai && <Block title="Run performance" sub="Last 7 days by finish time. Each retry counts separately. Cancelled runs are excluded.">
        <Stats items={[
          { label: 'Finished runs', value: c.succeededWeek + c.unsuccessfulWeek },
          { label: 'Success rate', value: successRate(c) },
          { label: 'Succeeded', value: c.succeededWeek },
          { label: 'Failed', value: c.unsuccessfulWeek, hint: 'Includes timeouts', tone: 'danger' },
          { label: 'Average time', value: c.avgSuccessMsWeek == null ? '—' : duration(c.avgSuccessMsWeek), hint: 'Successful runs' },
        ]} />
      </Block>}
      <Block title="Active work"><WorkList items={data.active} now={now} showAgent={false} empty={agent.enabled ? 'Nothing in progress.' : 'This agent is off.'} /></Block>
      <Block title="Recent work" right={<Link href={`/activity?agent=${encodeURIComponent(agent.id)}`} className="text-[13px] text-muted hover:text-fg">See all activity</Link>}><WorkList items={data.recent} now={now} showAgent={false} empty="Nothing finished yet." /></Block>
      {ai && <div className="mt-6"><DayChart days={data.days} /></div>}
      <Block title="Details">
        <Facts rows={[
          ['Hands work to', agent.id === 'mother' ? 'Specialists the requester can access' : data.handsTo.join(', ') || 'Nobody'],
          ['Receives from', data.receivesFrom.map((r) => r.name).join(', ') || 'Nobody directly'],
          ...(agent.accessGroup ? [['People with access', <span key="p">{data.people} <Link href="/settings/people" className="text-muted underline decoration-line-strong underline-offset-2 hover:text-fg">Manage access</Link></span>] as [string, React.ReactNode], ['Team', GROUP_LABEL[agent.accessGroup]] as [string, React.ReactNode]] : []),
          ...(ai ? [['Model', `${config.model ?? 'Not set'}${config.reasoningEffort ? `, ${(EFFORT_LABEL[config.reasoningEffort] ?? config.reasoningEffort).toLowerCase()} effort` : ''}`] as [string, React.ReactNode], ['Last run', timeAgo(agent.lastRunAt, now)] as [string, React.ReactNode]] : []),
        ]} />
      </Block>
    </div>
  );
}

type EditorProps = { data: AgentDetail; config: AgentConfig; set: (p: ConfigPatch) => void };

function Skills({ data, config, set }: EditorProps) {
  const { policy } = data;
  const optional = data.tools.filter((t) => policy.tools && !t.locked);
  const fixed = data.tools.filter((t) => t.locked || !policy.tools);
  const handoff = optional.find((t) => t.tool === 'handoff');
  const choices = optional.filter((t) => t !== handoff || !policy.handoffs);
  const canHandOff = config.tools.includes('handoff');
  const setSkill = (tool: string, on: boolean) => set({
    tools: toggled(config.tools, tool, on),
    ...(tool === 'handoff' && !on && policy.handoffs ? { handoffs: [] } : {}),
  });
  return (
    <div className="mt-6">
      {policy.reason && <Notice icon="lock" className="mb-5">{policy.reason}</Notice>}
      {policy.handoffs && (
        <Block className="!mt-0" title="Handoffs" right={<Tag>{config.handoffs.length} selected</Tag>}
          sub={data.agent.id === 'client_liaison' ? 'Only incoming client messages can trigger these handoffs.' : 'The person asking must also have access to the receiving agent.'}>
          <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
            {handoff && <div className="flex items-center justify-between gap-3">
              <span className="text-[13.5px] font-medium">{handoff.label}</span>
              <Switch label={handoff.label} checked={canHandOff} onChange={(on) => setSkill('handoff', on)} />
            </div>}
            {canHandOff && <div className={handoff ? 'mt-3 border-t border-line pt-3' : undefined}>
              <ReceiverList options={data.handoffChoices} value={config.handoffs} onChange={(handoffs) => set({ handoffs })} />
            </div>}
            {canHandOff && !config.handoffs.length && data.handoffChoices.length > 0 &&
              <p className="mt-3 text-[12.5px] text-muted">Select a recipient to let this agent pass work to others.</p>}
            {!canHandOff && data.config.handoffs.length > 0 && <p className="mt-2 text-[12.5px] text-warn">Saving will remove all selected recipients.</p>}
          </div>
        </Block>
      )}
      {choices.length > 0 && (
        <Block title="Skills" className={policy.handoffs ? undefined : '!mt-0'}
          right={<Tag>{choices.filter((t) => config.tools.includes(t.tool)).length} of {choices.length} on</Tag>}
          sub="Turning off a skill removes it for everyone. You’ll review and approve new skills before saving.">
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface px-4">
            {choices.map((t) => <li key={t.tool} className="py-3"><Checkbox checked={config.tools.includes(t.tool)} onChange={(on) => setSkill(t.tool, on)} label={t.label} description={t.description} /></li>)}
          </ul>
        </Block>
      )}
      {fixed.length > 0 && (
        <Disclosure className={optional.length ? 'mt-4' : ''} label="Built-in functions" meta={fixed.length} defaultOpen={!optional.length}>
          <ul className="flex flex-col gap-2.5 rounded-xl bg-sunken/60 px-3.5 py-3">{fixed.map((t) => <li key={t.tool} className="flex items-start gap-2.5 text-[13.5px]"><Icon name="lock" size={13} className="mt-[3px] shrink-0 text-faint" /><span className="min-w-0">{t.label}<span className="block text-[12.5px] text-muted">{t.description}</span></span></li>)}</ul>
        </Disclosure>
      )}
    </div>
  );
}

function General({ data, config, set }: EditorProps) {
  const { policy } = data;
  return (
    <div className="mt-6">
      {policy.reason && <Notice icon="lock">{policy.reason}</Notice>}
      {policy.enabled && (
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-line bg-surface px-4 py-3.5">
          <div><p className="text-[13.5px] font-medium">Available to the team</p><p className="text-[12.5px] text-muted">{config.enabled ? 'People with access can use it.' : 'Off for everyone. Turning it off also cancels its active work.'}</p></div>
          <Switch label="Available to the team" checked={config.enabled} onChange={(enabled) => set({ enabled })} />
        </div>
      )}
      {policy.name && (
        <Block title="Identity">
          <div className="flex flex-col gap-4">
            <Field label="Name" error={config.name.trim().length < 3 ? 'Use at least 3 characters.' : null}>{(id) => <Input id={id} value={config.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} />}</Field>
            <Field label="What it does" error={config.description.trim().length < 10 ? 'Use at least 10 characters.' : null}>{(id) => <Input id={id} value={config.description} maxLength={240} onChange={(e) => set({ description: e.target.value })} />}</Field>
          </div>
        </Block>
      )}
      {policy.model && (
        <Block title="Model and limits">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Model">{(id) => <Select id={id} value={config.model ?? ''} onChange={(e) => set({ model: e.target.value })}>{!config.model && <option value="" disabled>Choose</option>}{config.model && !data.models.includes(config.model) && <option value={config.model}>{config.model}</option>}{data.models.map((m) => <option key={m}>{m}</option>)}</Select>}</Field>
            <Field label="Thinking effort">{(id) => <Select id={id} value={config.reasoningEffort ?? ''} onChange={(e) => set({ reasoningEffort: e.target.value })}>{!config.reasoningEffort && <option value="" disabled>Choose</option>}{Object.entries(EFFORT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
            <Field label="Turn limit" hint="1 to 40 steps per run">{(id) => <Input id={id} type="number" inputMode="numeric" min={1} max={40} value={config.maxTurns || ''} onChange={(e) => set({ maxTurns: Math.trunc(Number(e.target.value)) })} />}</Field>
          </div>
        </Block>
      )}
    </div>
  );
}

const REVISION_LABEL: Record<Revision['kind'], string> = { baseline: 'Earlier settings', create: 'Created', edit: 'Edited', suggestion: 'Accepted a proposal', revert: 'Restored' };
function RevisionRow({ r, now, current, canRestore, onRestore }: { r: Revision; now: number; current: boolean; canRestore: boolean; onRestore: () => void }) {
  return (
    <li className="py-4">
      <div className="flex items-start gap-3">
        <span className="tabular mt-px w-8 shrink-0 text-[13px] text-faint">v{r.version}</span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 text-[13.5px]">{r.kind === 'revert' ? `Restored version ${r.restoredVersion}` : REVISION_LABEL[r.kind]}{current && <Tag tone="ok">Current</Tag>}</p>
          <p className="text-[12.5px] text-muted" title={dateTime(r.createdAt)}>{r.createdBy ? `${plainName(r.createdBy)} · ` : ''}{timeAgo(r.createdAt, now)}{r.changedFields.length ? ` · ${r.changedFields.join(', ')}` : ''}</p>
          {r.note && <p className="mt-1 break-words text-[13px]">{r.note}</p>}
          {r.changes.length > 0 && <Disclosure className="mt-1.5" label="See what changed"><ChangeList changes={r.changes} /></Disclosure>}
        </div>
        {!current && r.restorable && <Button size="sm" disabled={!canRestore} onClick={onRestore}>Restore</Button>}
      </div>
    </li>
  );
}
