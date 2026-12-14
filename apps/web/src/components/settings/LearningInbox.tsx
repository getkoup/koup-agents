'use client';
import { useState } from 'react';
import {
  KNOWLEDGE_KINDS, SHARED_PROMPT_TARGET, type BusinessRule, type Client, type KnowledgeEntry, type KnowledgeKind, type LearningProposal,
  type LearningStatus, type PromptsListResponse,
} from '@koup-agents/contracts';
import { api, isForbidden } from '@/lib/api';
import { agentName, dateTime, timeAgo } from '@/lib/format';
import { studioName } from '../studio/directory';
import { useAsync, useBoardEvents } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, EmptyState, ErrorState, Field, Input, LoadingBlock, Notice, Segmented, Select, Tag, Textarea, useToast } from '../ui';
import { describeCalculation } from './calculationMeasures';
import { applyPatch, type BodyPatch } from './diff';
import { DiffView } from './DiffView';
import { intelligenceAccess } from './intelligenceAccess';
import { FailureNotice, parseTags } from './intelligenceParts';
import { KIND_LABEL as KNOWLEDGE_KIND_LABEL } from './KnowledgeEditor';
import { attempt, type Failure } from './outcome';

export type LearningApi = Pick<typeof api, 'learning' | 'approveLearning' | 'declineLearning' | 'undoLearning' | 'prompts' | 'knowledgeHistory' | 'ruleHistory'>;

export const LEARNING_TABS: { id: LearningStatus; label: string; empty: string }[] = [
  { id: 'pending', label: 'Pending', empty: 'Nothing to review. When an agent is corrected it may propose a change here.' },
  { id: 'approved', label: 'Approved', empty: 'No approved changes yet.' },
  { id: 'undone', label: 'Undone', empty: 'No undone changes.' },
  { id: 'declined', label: 'Declined', empty: 'No declined proposals.' },
  { id: 'stale', label: 'Out of date', empty: 'No out-of-date proposals.' },
];
const TARGET_LABEL = { prompt: 'Prompt', knowledge: 'Knowledge', rule: 'Rule' } as const;
const ACTION_LABEL = { create: 'Add', update: 'Change', retire: 'Retire' } as const;

/* ------------------------------------------------------------------ Payload readers (tolerant: payloads are agent-written JSON) */

const str = (v: unknown) => typeof v === 'string' ? v : '';
export function promptPatch(payload: Record<string, unknown>): BodyPatch | null {
  const p = payload.body_patch;
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  if (typeof o.append === 'string') return { append: o.append };
  if (typeof o.replace === 'string') return typeof o.find === 'string' ? { find: o.find, replace: o.replace } : { replace: o.replace };
  return null;
}
export const promptTarget = (p: LearningProposal) => str(p.payload.target) || p.targetKey || SHARED_PROMPT_TARGET;

export function knowledgeText(v: { title?: unknown; kind?: unknown; tags?: unknown; body?: unknown }): string {
  const tags = Array.isArray(v.tags) ? v.tags.filter(t => typeof t === 'string').join(', ') : '';
  return [`Title: ${str(v.title)}`, `Kind: ${str(v.kind)}`, ...(tags ? [`Tags: ${tags}`] : []), '', str(v.body)].join('\n');
}
export function ruleText(v: { title?: unknown; applies_when?: unknown; appliesWhen?: unknown; instruction?: unknown; params?: unknown; kind?: unknown; agents?: unknown }): string {
  const agents = Array.isArray(v.agents) ? v.agents.filter(a => typeof a === 'string').join(', ') : '';
  return [
    `Title: ${str(v.title)}`, `Applies when: ${str(v.applies_when) || str(v.appliesWhen)}`, ...(agents ? [`Agents: ${agents}`] : []),
    v.kind === 'calculation' || v.params ? `Measure: ${describeCalculation(v.params)}` : `Instruction:\n${str(v.instruction)}`,
  ].join('\n');
}

/** What the proposal would change, as before and after text. `problem` explains why it cannot apply as written. */
export interface ProposalPreview { before: string; after: string; problem: string | null }
export function previewProposal(p: LearningProposal, current: string | null): ProposalPreview {
  const before = current ?? '';
  if (p.target === 'prompt') {
    const patch = promptPatch(p.payload);
    if (!patch) return { before, after: before, problem: 'This proposal has no readable text change.' };
    const applied = applyPatch(before, patch);
    return applied.ok ? { before, after: applied.text, problem: null } : { before, after: before, problem: applied.reason };
  }
  if (p.action === 'retire') return { before, after: '', problem: current === null ? 'The current version could not be loaded.' : null };
  const after = p.target === 'knowledge' ? knowledgeText(p.payload) : ruleText(p.payload);
  return { before: p.action === 'create' ? '' : before, after, problem: null };
}

/** The edited payload sent on approve. Only fields the Owner can edit change; everything else is kept as proposed. */
export interface ProposalEdit { replace: string; title: string; body: string; kind: string; tags: string; appliesWhen: string; instruction: string }
export function editFrom(p: LearningProposal): ProposalEdit {
  const patch = p.target === 'prompt' ? promptPatch(p.payload) : null;
  const tags = Array.isArray(p.payload.tags) ? p.payload.tags.filter(t => typeof t === 'string').join(', ') : '';
  return {
    replace: patch ? ('append' in patch ? patch.append : patch.replace) : '',
    title: str(p.payload.title), body: str(p.payload.body), kind: str(p.payload.kind), tags,
    appliesWhen: str(p.payload.applies_when), instruction: str(p.payload.instruction),
  };
}
export function editedPayload(p: LearningProposal, e: ProposalEdit): Record<string, unknown> {
  if (p.target === 'prompt') {
    const patch = promptPatch(p.payload);
    const body_patch = !patch || 'append' in patch ? { append: e.replace } : { ...patch, replace: e.replace };
    return { ...p.payload, target: promptTarget(p), body_patch };
  }
  if (p.target === 'knowledge') return { ...p.payload, title: e.title.trim(), body: e.body.trim(), kind: e.kind, tags: parseTags(e.tags) };
  const out: Record<string, unknown> = { ...p.payload, title: e.title.trim(), applies_when: e.appliesWhen.trim() };
  if (p.payload.kind !== 'calculation') out.instruction = e.instruction.trim();
  return out;
}
export const editable = (p: LearningProposal) => p.status === 'pending' && p.action !== 'retire';

export function proposalTitle(p: LearningProposal, prompts: PromptsListResponse['prompts'] | null): string {
  if (p.target === 'prompt') {
    const target = promptTarget(p);
    const label = target === SHARED_PROMPT_TARGET ? prompts?.find(x => x.target === target)?.label ?? 'Shared prompt' : studioName({ id: target, name: prompts?.find(x => x.target === target)?.label ?? agentName(target) });
    return label;
  }
  return str(p.payload.title) || p.targetKey || 'Untitled';
}

/* ------------------------------------------------------------------ Components */

export function LearningInbox() {
  const { session, clients } = useApp();
  if (!intelligenceAccess(session).learning) return null;
  return <LearningPanel client={api} clients={clients} readOnly={!!session.viewingAs} />;
}

export function LearningPanel({ client, clients, readOnly, initialStatus = 'pending' }: { client: LearningApi; clients: Client[]; readOnly: boolean; initialStatus?: LearningStatus }) {
  const [status, setStatus] = useState<LearningStatus>(initialStatus);
  const list = useAsync(() => client.learning({ status }), status);
  // Prompts are the Owner's; an Admin never gets prompt proposals, so a 403 here just means "no prompts".
  const prompts = useAsync(() => client.prompts().catch(e => { if (isForbidden(e)) return { prompts: [] }; throw e; }), 'prompts');
  // A new proposal or someone else's decision changes the pending count: refresh the list shown.
  useBoardEvents(ev => { if (ev.type === 'learning.pending' || ev.type === 'board.resumed') void list.reload(); });
  const tab = LEARNING_TABS.find(t => t.id === status)!;
  return (
    <div className="flex flex-col gap-5">
      <Segmented<LearningStatus> label="Proposal status" size="sm" className="max-w-full flex-wrap" value={status} onChange={setStatus}
        options={LEARNING_TABS.map(t => ({ id: t.id, label: t.label, count: t.id === status ? list.data?.proposals.length : undefined }))} />
      {readOnly && <Notice icon="lock">View as is read-only. You can see proposals but not decide them.</Notice>}
      {list.loading && !list.data ? <LoadingBlock rows={4} /> : !list.data ? <ErrorState error={list.error} onRetry={() => void list.reload()} /> : !list.data.proposals.length ? (
        <EmptyState icon="checkCircle" title={status === 'pending' ? 'All caught up' : `Nothing ${tab.label.toLowerCase()}`}>{tab.empty}</EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.proposals.map(p => (
            <li key={p.id}>
              <ProposalCard proposal={p} client={client} clients={clients} prompts={prompts.data?.prompts ?? null} readOnly={readOnly}
                onDecided={() => { void list.reload(); void prompts.reload(); }} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The current text a proposal would change, loaded once per card. Null while loading or when it cannot be read. */
function useCurrent(p: LearningProposal, client: LearningApi, prompts: PromptsListResponse['prompts'] | null) {
  const needsFetch = p.target !== 'prompt' && p.action !== 'create' && !!p.targetKey;
  const fetched = useAsync<string | null>(async () => {
    if (!needsFetch || !p.targetKey) return null;
    if (p.target === 'knowledge') {
      const h = await client.knowledgeHistory(p.targetKey);
      const head = latest(h.revisions);
      return head ? knowledgeText(head) : null;
    }
    const h = await client.ruleHistory(p.targetKey, p.clientId);
    const head = latest(h.revisions);
    return head ? ruleText(head) : null;
  }, `${p.id}:${p.status}`);
  if (p.target === 'prompt') {
    if (!prompts) return { text: null, loading: true };
    return { text: prompts.find(x => x.target === promptTarget(p))?.head?.body ?? '', loading: false };
  }
  if (!needsFetch) return { text: '', loading: false };
  return { text: fetched.data ?? null, loading: fetched.loading };
}
const latest = <T extends KnowledgeEntry | BusinessRule>(rows: T[]): T | null => rows.reduce<T | null>((a, r) => !a || r.version > a.version ? r : a, null);

export function ProposalCard({ proposal: p, client, clients, prompts, readOnly, onDecided }: {
  proposal: LearningProposal; client: LearningApi; clients: Client[]; prompts: PromptsListResponse['prompts'] | null; readOnly: boolean; onDecided: () => void;
}) {
  const toast = useToast();
  const current = useCurrent(p, client, prompts);
  const [mode, setMode] = useState<'view' | 'edit' | 'decline'>('view');
  const [edit, setEdit] = useState<ProposalEdit>(() => editFrom(p));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<'approve' | 'decline' | 'undo' | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const clientName = p.clientId ? clients.find(c => c.id === p.clientId)?.name ?? 'One client' : 'Agency';
  const shown = mode === 'edit' ? { ...p, payload: editedPayload(p, edit) } : p;
  const preview = current.text === null && current.loading ? null : previewProposal(shown, current.text);
  const decide = async (kind: 'approve' | 'decline' | 'undo') => {
    setBusy(kind); setFailure(null);
    const r = await attempt(() => kind === 'approve' ? client.approveLearning(p.id, mode === 'edit' ? { edited_payload: editedPayload(p, edit) } : {})
      : kind === 'decline' ? client.declineLearning(p.id, note.trim() ? { note: note.trim() } : {})
        : client.undoLearning(p.id));
    setBusy(null);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', kind === 'approve' ? (r.value.proposal.applied ? `Approved. Saved as version ${r.value.proposal.applied.version}` : 'Approved')
      : kind === 'decline' ? 'Declined' : 'Undone. The earlier version is back');
    onDecided();
  };
  return (
    <article aria-label={`${ACTION_LABEL[p.action]} ${TARGET_LABEL[p.target].toLowerCase()}: ${proposalTitle(p, prompts)}`} className="rounded-xl border border-line bg-surface p-3.5">
      <header className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-[240px]">
          <p className="flex flex-wrap items-center gap-1.5">
            <Tag tone="accent">{ACTION_LABEL[p.action]} {TARGET_LABEL[p.target].toLowerCase()}</Tag>
            <span className="text-[14px] font-medium [overflow-wrap:anywhere]">{proposalTitle(p, prompts)}</span>
          </p>
          <p className="mt-1 text-[12.5px] text-muted">
            {clientName} · proposed by {studioName({ id: p.proposedByAgentId, name: agentName(p.proposedByAgentId) })} · <time dateTime={p.createdAt} title={dateTime(p.createdAt)}>{timeAgo(p.createdAt)}</time>
            {p.targetKey && p.target !== 'prompt' && <> · <code className="font-mono text-[11.5px] [overflow-wrap:anywhere]">{p.targetKey}</code></>}
          </p>
        </div>
        <StatusTag proposal={p} />
      </header>
      <p className="mt-2.5 text-[13.5px] leading-relaxed"><span className="text-muted">Why: </span>{p.reason}</p>
      <div className="mt-3">
        {!preview ? <LoadingBlock rows={2} /> : (
          <>
            {preview.problem && <Notice tone="warn" icon="alert" className="mb-2">{preview.problem}</Notice>}
            {p.action === 'retire' && !preview.problem ? <p className="mb-2 text-[13px] text-muted">Approving retires this {p.target === 'rule' ? 'rule' : 'entry'}. It can be restored from history.</p> : null}
            <DiffView before={preview.before} after={preview.after} beforeLabel={p.action === 'create' ? 'Nothing yet' : 'Current'} afterLabel={mode === 'edit' ? 'Your edit' : 'Proposed'} />
          </>
        )}
      </div>
      {mode === 'edit' && <ProposalEditor proposal={p} value={edit} onChange={setEdit} disabled={!!busy} />}
      {mode === 'decline' && (
        <div className="mt-3">
          <Field label="Note (optional)" hint="Shown with the declined proposal to those who can review it. The agent does not see it.">
            {(id) => <Input id={id} value={note} maxLength={300} onChange={e => setNote(e.target.value)} placeholder="Already covered by the shared prompt" />}
          </Field>
        </div>
      )}
      {failure && <div className="mt-3"><FailureNotice failure={failure} what="This proposal" onReload={() => { setFailure(null); onDecided(); }} /></div>}
      {failure?.kind === 'stale' && <p className="mt-1.5 text-[12.5px] text-muted">Someone changed this {p.target} after the agent proposed it, so the proposal is out of date. Decline it, or make the change by hand in {p.target === 'prompt' ? 'Prompts' : p.target === 'knowledge' ? 'Knowledge' : 'Business rules'}.</p>}
      {!readOnly && <Actions proposal={p} mode={mode} busy={busy} blocked={!!preview?.problem && p.target === 'prompt' && mode !== 'edit'}
        onMode={m => { setMode(m); setFailure(null); if (m === 'view') setEdit(editFrom(p)); }} onDecide={k => void decide(k)} />}
      {p.status !== 'pending' && p.decidedAt && (
        <p className="mt-2.5 text-[12px] text-faint">
          {p.status === 'undone' && p.undoneAt ? `Undone ${dateTime(p.undoneAt)}` : `Decided ${dateTime(p.decidedAt)}`}
          {p.applied && ` · wrote version ${p.applied.version}`}
        </p>
      )}
      {p.status === 'declined' && p.declineNote && (
        <p className="mt-1 text-[13px] [overflow-wrap:anywhere]"><span className="text-muted">Reason for declining: </span>{p.declineNote}</p>
      )}
    </article>
  );
}

function StatusTag({ proposal: p }: { proposal: LearningProposal }) {
  switch (p.status) {
    case 'pending': return <Tag tone="warn">Waiting for you</Tag>;
    case 'approved': return <Tag tone="ok"><Icon name="check" size={12} />Approved</Tag>;
    case 'declined': return <Tag>Declined</Tag>;
    case 'undone': return <Tag>Undone</Tag>;
    case 'stale': return <Tag tone="warn">Out of date</Tag>;
  }
}

function Actions({ proposal: p, mode, busy, blocked, onMode, onDecide }: {
  proposal: LearningProposal; mode: 'view' | 'edit' | 'decline'; busy: 'approve' | 'decline' | 'undo' | null; blocked: boolean;
  onMode: (m: 'view' | 'edit' | 'decline') => void; onDecide: (k: 'approve' | 'decline' | 'undo') => void;
}) {
  if (p.status === 'approved') return (
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto text-[12.5px] text-muted">Undo writes the previous version back as a new version.</span>
      <Button size="sm" busy={busy === 'undo'} onClick={() => onDecide('undo')}><Icon name="refresh" size={13} />Undo</Button>
    </div>
  );
  if (p.status !== 'pending') return null;
  if (mode === 'decline') return (
    <div className="mt-3 flex flex-wrap justify-end gap-2">
      <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onMode('view')}>Cancel</Button>
      <Button size="sm" variant="danger" busy={busy === 'decline'} onClick={() => onDecide('decline')}>Decline</Button>
    </div>
  );
  return (
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      {blocked && <span className="mr-auto text-[12.5px] text-muted">Edit the change so it applies to the current prompt, or decline it.</span>}
      {mode === 'view' && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onMode('decline')}>Decline…</Button>}
      {mode === 'edit'
        ? <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onMode('view')}>Discard edits</Button>
        : editable(p) && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => onMode('edit')}><Icon name="edit" size={13} />Edit</Button>}
      <Button size="sm" variant="primary" busy={busy === 'approve'} disabled={!!busy || blocked} onClick={() => onDecide('approve')}>
        <Icon name="check" size={13} />{mode === 'edit' ? 'Approve with edits' : 'Approve'}
      </Button>
    </div>
  );
}

function ProposalEditor({ proposal: p, value, onChange, disabled }: { proposal: LearningProposal; value: ProposalEdit; onChange: (e: ProposalEdit) => void; disabled: boolean }) {
  const set = (patch: Partial<ProposalEdit>) => onChange({ ...value, ...patch });
  const patch = p.target === 'prompt' ? promptPatch(p.payload) : null;
  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg border border-line bg-sunken p-3">
      {p.target === 'prompt' ? (
        <>
          {patch && 'find' in patch && patch.find && <p className="text-[12.5px] text-muted">Replaces: <q className="[overflow-wrap:anywhere]">{patch.find}</q></p>}
          <Field label={patch && 'append' in patch ? 'Text to add at the end' : 'Replacement text'}>
            {(id) => <Textarea id={id} rows={4} value={value.replace} disabled={disabled} onChange={e => set({ replace: e.target.value })} />}
          </Field>
        </>
      ) : (
        <>
          <Field label="Title">{(id) => <Input id={id} value={value.title} disabled={disabled} maxLength={200} onChange={e => set({ title: e.target.value })} />}</Field>
          {p.target === 'knowledge' ? (
            <>
              <div className="grid gap-3 @lg:grid-cols-2">
                <Field label="Kind">{(id) => (
                  <Select id={id} value={value.kind} disabled={disabled} onChange={e => set({ kind: e.target.value as KnowledgeKind })}>
                    {KNOWLEDGE_KINDS.map(k => <option key={k} value={k}>{KNOWLEDGE_KIND_LABEL[k]}</option>)}
                  </Select>
                )}</Field>
                <Field label="Tags" hint="Separate with commas">{(id) => <Input id={id} value={value.tags} disabled={disabled} onChange={e => set({ tags: e.target.value })} />}</Field>
              </div>
              <Field label="Body">{(id) => <Textarea id={id} rows={5} value={value.body} disabled={disabled} maxLength={8000} onChange={e => set({ body: e.target.value })} />}</Field>
            </>
          ) : (
            <>
              <Field label="Applies when">{(id) => <Input id={id} value={value.appliesWhen} disabled={disabled} maxLength={400} onChange={e => set({ appliesWhen: e.target.value })} />}</Field>
              {p.payload.kind === 'calculation'
                ? <p className="text-[12.5px] text-muted">The measure itself can only be changed in Business rules after approval.</p>
                : <Field label="Instruction">{(id) => <Textarea id={id} rows={3} value={value.instruction} disabled={disabled} maxLength={1200} onChange={e => set({ instruction: e.target.value })} />}</Field>}
            </>
          )}
        </>
      )}
    </div>
  );
}
