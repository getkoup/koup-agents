'use client';
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import type { Client, EffectiveWorkflow, WorkflowHistory, WorkflowList, WorkflowPreview } from '@koup-agents/contracts';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Checkbox, cx, IconButton, Input, Modal, Notice, Select, Skeleton, Tag, Textarea } from '../ui';
import {
  canManageWorkflows, changeSummary, composeInstructions, describeEffective, headOf, LIMITS, ownItems, parseWorkflowNote, revisionNote, scopeParam,
  selection, SOURCE_LABEL, stepsFrom, testExamples, workflowPhrase, type NoteSuggestion, type WorkflowScope,
} from './chatWorkflows';
import { canConfirm, currentDraft, draftProblem, initialWorkflow, phraseKey, selected, workflowReducer, type WorkflowState } from './workflowState';

type WorkflowApi = Pick<typeof api, 'chatWorkflows' | 'chatWorkflowHistory' | 'previewChatWorkflow' | 'publishChatWorkflow'>;

/** Shared Owner editor for chat and Settings. Renders nothing, and fetches nothing, for anyone else. */
export function ChatWorkflowsEditor({ note }: { note?: string }) {
  const { session, clients } = useApp();
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  if (!canManageWorkflows(session)) return null;
  const accessKey = [session.user.id, ...permitted.map(c => c.id).sort()].join(':');
  return <WorkflowEditor key={accessKey} userId={session.user.id} clients={permitted} note={note} client={api} />;
}

/** Closing the editor drops its copy and leaves the composer's local draft alone. */
export function ChatWorkflowDialog({ note, onClose }: { note: string | null; onClose: () => void }) {
  return (
    <Modal wide open={note !== null} onClose={onClose} title="Chat workflow"
      description="Your original note stays in the local chat draft. This editor never sends the note. Only the phrase and steps you approve are shared.">
      {note !== null && <ChatWorkflowsEditor note={note} />}
    </Modal>
  );
}

export function WorkflowEditor({ userId, clients, note, client }: { userId: string; clients: Client[]; note?: string; client: WorkflowApi }) {
  const [s, dispatch] = useReducer(workflowReducer, userId, initialWorkflow);
  const seq = useRef(0);
  const listSeq = useRef(0);
  const writing = useRef(false);
  const [examples, setExamples] = useState('');
  const suggestion = useMemo(() => note === undefined ? null : parseWorkflowNote(note), [note]);
  const draft = currentDraft(s);
  const key = phraseKey(s);
  const isSelected = selected(s);

  const list = useCallback(async (scope: WorkflowScope) => {
    const my = ++listSeq.current;
    dispatch({ type: 'list', seq: my });
    try {
      dispatch({ type: 'listed', seq: my, scope, list: await client.chatWorkflows(userId, scopeParam(scope)) });
    } catch (e) {
      dispatch({ type: 'listFailed', seq: my, message: errorMessage(e) });
    }
  }, [client, userId]);
  useEffect(() => { if (s.scope !== undefined) void list(s.scope); }, [s.scope, list]);

  // The reducer accepts a read only when nothing else is pending and the phrase is still typed.
  const open = async (phrase: string | null) => {
    if (!phrase || s.scope === undefined) return;
    const scope = s.scope;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'history', seq: my, phrase });
    try {
      dispatch({ type: 'loaded', seq: my, history: await client.chatWorkflowHistory(selection(userId, scope, phrase)) });
    } catch (e) {
      settle(e, my);
    }
  };
  const review = async () => {
    if (!draft || writing.current || s.pending) return;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'preview', seq: my });
    try {
      dispatch({ type: 'previewed', seq: my, preview: await client.previewChatWorkflow(draft) });
    } catch (e) {
      settle(e, my);
    }
  };
  const confirm = async () => {
    if (!s.preview || !canConfirm(s) || writing.current) return;
    writing.current = true;
    const my = ++seq.current;
    const scope = s.scope;
    dispatch({ type: 'start', kind: 'publish', seq: my });
    try {
      dispatch({ type: 'published', seq: my, history: await client.publishChatWorkflow({ draft: s.preview.draft, confirmation: s.preview.confirmation, confirm: true }) });
      if (scope !== undefined) void list(scope);
    } catch (e) {
      settle(e, my);
    } finally {
      writing.current = false;
    }
  };
  const settle = (e: unknown, my: number) => {
    if (my !== seq.current) return; // A stale reply must not restart a read for an earlier scope or phrase.
    if (e instanceof ApiRequestError && e.status === 409) {
      dispatch({ type: 'conflict', seq: my });
      if (s.scope !== undefined) void list(s.scope);
      // Dispatched after the conflict clears the pending slot, so the fresh read is accepted.
      if (s.wanted) void open(s.wanted);
    } else dispatch({ type: 'failed', seq: my, message: errorMessage(e) });
  };

  const locked = s.pending?.kind === 'publish';
  const problem = draftProblem(s);
  const guidance = s.preview ? s.preview.after?.instructions ?? null
    : s.dirty && !s.change ? (() => { const c = composeInstructions(s.steps); return c.ok ? c.instructions : null; })()
      : s.history?.effective?.instructions ?? null;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {suggestion && <NoteCard text={note ?? ''} suggestion={suggestion} ready={s.scope !== undefined && !locked}
        onUse={() => {
          if (suggestion.status !== 'suggested') return;
          dispatch({ type: 'fill', phrase: suggestion.phrase, steps: suggestion.steps });
          void open(suggestion.key);
        }} />}
      <WorkflowAbout />
      <ScopePicker clients={clients} scope={s.scope} disabled={locked} onChange={scope => {
        ++seq.current;
        setExamples('');
        dispatch({ type: 'scope', scope });
      }} />
      {s.scope === undefined ? (
        <p className="text-[13px] text-muted">Choose the agency or one client before you open or change a workflow.</p>
      ) : (
        <>
          <WorkflowListView list={s.list} scope={s.scope} loading={s.listing !== null && !s.list} current={isSelected ? s.wanted : null} disabled={locked}
            onRetry={() => void list(s.scope!)} onOpen={phrase => { dispatch({ type: 'select', phrase }); void open(phrase); }} />
          <PhraseField value={s.phrase} canonical={key} loaded={isSelected} busy={s.pending?.kind === 'history'} disabled={locked}
            onChange={phrase => {
              if (workflowPhrase(phrase) !== s.wanted) ++seq.current;
              dispatch({ type: 'phrase', phrase });
            }} onOpen={() => void open(key)} />
          {key && s.pending?.kind === 'history' && !s.history && <Skeleton className="h-24" />}
          {isSelected && s.history && (
            <>
              <WorkflowStatus history={s.history} />
              <StepsEditor steps={s.steps} disabled={locked || s.change !== null} onChange={steps => dispatch({ type: 'steps', steps })} />
              {s.change && <Notice tone="warn" action={<Button size="sm" variant="ghost" disabled={locked} onClick={() => dispatch({ type: 'discard' })}>Keep editing steps</Button>}>
                {s.change.kind === 'remove' ? 'Reviewing removal. Step edits are paused.' : `Reviewing restore of v${s.change.version}. Step edits are paused.`}
              </Notice>}
              {problem && <Notice tone="warn">{problem}</Notice>}
            </>
          )}
          {s.notice && <Notice tone={s.notice.tone}>{s.notice.text}</Notice>}
          {s.error && <Notice tone="danger">{s.error}</Notice>}
          {isSelected && s.history && !s.preview && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={!draft || !!s.pending} busy={s.pending?.kind === 'preview'} onClick={() => void review()}>Review change</Button>
              {(s.dirty || s.change !== null) && <Button variant="ghost" disabled={locked} onClick={() => dispatch({ type: 'discard' })}>Discard</Button>}
              {headOf(s.history).instructions !== null && s.change?.kind !== 'remove' && (
                <Button variant="ghost" disabled={!!s.pending} onClick={() => dispatch({ type: 'remove' })}>
                  <Icon name="archive" size={13} />{s.scope ? 'Remove client version' : 'Remove for agency'}
                </Button>
              )}
              {draft ? <span className="min-w-0 text-[12.5px] text-muted [overflow-wrap:anywhere]">{changeSummary(draft)}</span>
                : s.dirty && !problem && <span className="text-[12.5px] text-muted">These steps match the published version.</span>}
            </div>
          )}
          {s.preview && draft && (
            <WorkflowPreviewView preview={s.preview} reviewed={s.reviewed} busy={locked} canPublish={canConfirm(s)}
              client={clients.find(c => c.id === s.preview?.draft.target.clientId)}
              onReviewed={value => dispatch({ type: 'reviewed', value })} onConfirm={() => void confirm()} onCancel={() => dispatch({ type: 'discard' })} />
          )}
          {key && isSelected && !problem && (!s.change || s.preview) &&
            <ExamplesView phrase={key} guidance={guidance} value={examples} onChange={setExamples} />}
          {isSelected && s.history && <WorkflowHistoryView history={s.history} pending={s.change} disabled={!!s.pending}
            onRestore={version => dispatch({ type: 'restore', version })} />}
        </>
      )}
    </div>
  );
}

export function NoteCard({ text, suggestion, ready, onUse }: { text: string; suggestion: NoteSuggestion; ready: boolean; onUse: () => void }) {
  return (
    <section aria-label="Your note" className="min-w-0 rounded-xl border border-line bg-sunken/60 px-3.5 py-3">
      <p className="text-[12px] font-medium text-muted">Your note stays in this browser’s chat draft</p>
      <blockquote className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{text}</blockquote>
      {suggestion.status === 'suggested' ? (
        <div className="mt-2.5 flex flex-col gap-2">
          <p className="text-[12.5px] text-muted">Suggested phrase <Tag tone="accent" className="max-w-full [overflow-wrap:anywhere]">{suggestion.key}</Tag></p>
          <ol className="list-decimal pl-5 text-[13px] leading-snug">{suggestion.steps.map((step, i) => <li key={i} className="[overflow-wrap:anywhere]">{step}</li>)}</ol>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!ready} onClick={onUse}>Use this phrase and steps</Button>
            {!ready && <span className="text-[12px] text-muted">Choose where this applies first.</span>}
          </div>
        </div>
      ) : (
        <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-warn"><Icon name="info" size={14} className="mt-[2px] shrink-0" />Needs manual editing. {suggestion.reason}</p>
      )}
    </section>
  );
}

export function WorkflowAbout() {
  return (
    <section aria-label="How workflows are used" className="rounded-xl border border-line px-3.5 py-3 text-[13px] leading-relaxed">
      <p><span className="font-medium">Who uses it</span> · Mira and the Account Analyst use these steps as guidance for a new chat question that matches the phrase.</p>
      <ul className="mt-1.5 list-disc pl-5 text-[12.5px] text-muted">
        <li>The whole question must match. Casing, extra spaces and a final ., ! or ? are ignored. Other punctuation counts.</li>
        <li>Phrase up to {LIMITS.phrase} characters. Up to {LIMITS.steps} steps of {LIMITS.step} characters each, {LIMITS.instructions} total including numbering.</li>
        <li>Up to {LIMITS.scope} workflows in each scope. History shows the latest {LIMITS.history} versions.</li>
        <li>A client workflow replaces the agency one only when that client is selected in chat. Naming a client in the question doesn’t select it.</li>
        <li>Steps never grant access, change calculations or authorize actions. Personal teaching and report defaults stay separate.</li>
      </ul>
    </section>
  );
}

export function ScopePicker({ clients, scope, onChange, disabled }: { clients: Client[]; scope: WorkflowScope | undefined; onChange: (s: WorkflowScope) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Applies to</label>
      {scope !== undefined && <p className="text-[12px] text-muted">Changing scope clears the editor and examples.</p>}
      <Select id={id} disabled={disabled} value={scope === undefined ? '' : scope ?? 'agency'}
        onChange={e => { const v = e.target.value; if (v) onChange(v === 'agency' ? null : v); }}>
        <option value="" disabled>Choose agency or one client</option>
        <option value="agency">Agency · every client without its own version</option>
        {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name} only</option>)}
      </Select>
    </div>
  );
}

export function WorkflowListView({ list, scope, loading, current, disabled, onOpen, onRetry }: {
  list: WorkflowList | null; scope: WorkflowScope; loading: boolean; current: string | null; disabled?: boolean; onOpen: (phrase: string) => void; onRetry: () => void;
}) {
  if (loading) return <Skeleton className="h-20" />;
  if (!list) return <Notice tone="danger" action={<Button size="sm" onClick={onRetry}>Try again</Button>}>Could not load workflows for this scope.</Notice>;
  const active = list.items.filter(i => i.source !== null);
  const removed = list.items.filter(i => i.source === null);
  const row = (i: WorkflowList['items'][number]) => (
    <li key={i.phrase} className={cx('flex min-w-0 flex-wrap items-center gap-2 py-2 text-[13px]', current === i.phrase && 'bg-accent-soft/40')}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">“{i.phrase}”</span>
      {i.source && scope && <Tag tone={i.source === 'client' ? 'accent' : 'neutral'}>{i.source === 'client' ? 'This client' : 'Inherited from agency'}</Tag>}
      <Button size="sm" variant="ghost" disabled={disabled || current === i.phrase} aria-label={`Open “${i.phrase}”`} onClick={() => onOpen(i.phrase)}>Open</Button>
    </li>
  );
  return (
    <section aria-label="Workflows in this scope" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13.5px] font-medium">Active</h3>
        <span className="tabular text-[12px] text-muted">{ownItems(list, scope).length} of {LIMITS.scope} in this scope</span>
      </div>
      {active.length ? <ul className="divide-y divide-line border-y border-line">{active.map(row)}</ul>
        : <p className="text-[13px] text-muted">No active workflows. Type a phrase below to create one.</p>}
      {removed.length > 0 && <>
        <h3 className="mt-1 text-[13.5px] font-medium">Recently removed</h3>
        <ul className="divide-y divide-line border-y border-line">{removed.map(row)}</ul>
      </>}
    </section>
  );
}

export function PhraseField({ value, canonical, loaded, busy, disabled, onChange, onOpen }: {
  value: string; canonical: string | null; loaded: boolean; busy: boolean; disabled?: boolean; onChange: (v: string) => void; onOpen: () => void;
}) {
  const id = useId();
  const hint = id + '-hint';
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Phrase</label>
      <div className="flex min-w-0 gap-2">
        <Input id={id} value={value} disabled={disabled} aria-describedby={hint} aria-invalid={!!value.trim() && !canonical} autoComplete="off" spellCheck={false}
          placeholder="do daily analysis" className="min-w-0 flex-1"
          onChange={e => onChange(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && canonical && !loaded) { e.preventDefault(); onOpen(); } }} />
        <Button disabled={disabled || !canonical || loaded} busy={busy} onClick={onOpen}>Open</Button>
      </div>
      <p id={hint} className={cx('text-[12.5px] [overflow-wrap:anywhere]', value.trim() && !canonical ? 'text-warn' : 'text-muted')}>
        {!value.trim() ? 'The whole question someone types in chat. A different phrase is a different workflow.'
          : !canonical ? `Use a question up to ${LIMITS.phrase} characters with letters or numbers. It cannot start with /.`
            : loaded ? `Matches “${canonical}”. A different phrase is a different workflow.`
              : `Matches “${canonical}”. Open it to see its versions before you review a change.`}
      </p>
    </div>
  );
}

export function WorkflowStatus({ history }: { history: WorkflowHistory }) {
  const { effective, target } = history;
  const head = headOf(history);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]" role="status">
      <span className="text-muted">In use now:</span>
      {effective ? <Tag tone="accent">{SOURCE_LABEL[effective.source]} v{effective.version}</Tag> : <Tag>None</Tag>}
      {target.clientId && (head.instructions !== null
        ? <span className="text-muted">This client has its own version (v{head.version}).</span>
        : <span className="text-muted">{target.agencyVersion && effective?.source === 'agency' ? `This client inherits the agency workflow (v${target.agencyVersion}). Saving steps here creates a client version.` : 'No agency workflow to inherit.'}</span>)}
    </div>
  );
}

export function StepsEditor({ steps, disabled, onChange }: { steps: string[]; disabled?: boolean; onChange: (steps: string[]) => void }) {
  const id = useId();
  const composed = composeInstructions(steps);
  const set = (i: number, v: string) => onChange(steps.map((x, j) => j === i ? v : x));
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-3.5">
      <legend className="px-1 text-[13px] font-medium">Steps</legend>
      <p className="text-[12.5px] text-muted">Plain instructions, in order. No client is chosen here and no data is read until someone asks the phrase.</p>
      <ol className="flex flex-col gap-2.5">
        {steps.map((step, i) => (
          <li key={i} className="flex min-w-0 items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <label htmlFor={`${id}-${i}`} className="text-[12.5px] text-muted">Step {i + 1}</label>
              <Textarea id={`${id}-${i}`} rows={2} value={step} onChange={e => set(i, e.target.value)}
                aria-invalid={step.trim().length > LIMITS.step} className="min-h-[60px] w-full resize-y text-[14px]" />
            </div>
            <IconButton label={`Remove step ${i + 1}`} size="sm" className="mt-6 shrink-0" disabled={disabled || steps.length === 1}
              onClick={() => onChange(steps.filter((_, j) => j !== i))}><Icon name="x" /></IconButton>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={disabled || steps.length >= LIMITS.steps} onClick={() => onChange([...steps, ''])}><Icon name="plus" size={13} />Add step</Button>
        <span className="tabular text-[12px] text-muted">{composed.ok ? composed.instructions.length : 0} of {LIMITS.instructions} characters</span>
      </div>
    </fieldset>
  );
}

const Steps = ({ instructions }: { instructions: string }) => (
  <ol className="list-decimal pl-5 text-[13px] leading-snug">{stepsFrom(instructions).map((l, i) => <li key={i} className="[overflow-wrap:anywhere]">{l}</li>)}</ol>
);
const sideLabel = (e: EffectiveWorkflow | null) => e ? `${SOURCE_LABEL[e.source]} v${e.version}` : 'No workflow';

export function WorkflowPreviewView({ preview, client, reviewed, busy, canPublish, onReviewed, onConfirm, onCancel }: {
  client?: Pick<Client, 'name' | 'ordinal'>;
  preview: WorkflowPreview; reviewed: boolean; busy: boolean; canPublish: boolean;
  onReviewed: (v: boolean) => void; onConfirm: () => void; onCancel: () => void;
}) {
  const side = (title: string, e: EffectiveWorkflow | null) => (
    <div className="min-w-0 flex-1 rounded-lg border border-line bg-surface p-3">
      <p className="mb-1.5 text-[12px] font-medium text-muted">{title} · {sideLabel(e)}</p>
      {e ? <Steps instructions={e.instructions} /> : <p className="text-[13px] text-muted">The question is answered normally.</p>}
    </div>
  );
  const kind = preview.draft.change.kind;
  return (
    <section aria-label="Review change" className="flex min-w-0 flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft/40 p-3.5">
      <p className="text-[13.5px] font-medium [overflow-wrap:anywhere]">{changeSummary(preview.draft)}</p>
      {client && <p className="text-[13px] [overflow-wrap:anywhere]">#{client.ordinal} · {client.name} only</p>}
      <div className="flex flex-col gap-2 sm:flex-row">{side('Before', preview.before)}{side('After', preview.after)}</div>
      <Checkbox checked={reviewed} disabled={busy} onChange={onReviewed} label="I reviewed the before and after" />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!canPublish} busy={busy} onClick={onConfirm}>
          {kind === 'restore' ? 'Confirm restore' : kind === 'remove' ? 'Confirm removal' : 'Confirm and publish'}
        </Button>
      </div>
    </section>
  );
}

export function ExamplesView({ phrase, guidance, value, onChange }: { phrase: string; guidance: string | null; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const results = testExamples(phrase, guidance, value.split('\n'));
  return (
    <section aria-label="Try example questions" className="flex min-w-0 flex-col gap-2">
      <label htmlFor={id} className="text-[13.5px] font-medium">Try example questions</label>
      <p className="text-[12.5px] text-muted">One per line. Checked in this browser with the same exact match as chat. Nothing is sent, saved or answered.</p>
      <Textarea id={id} rows={3} value={value} onChange={e => onChange(e.target.value)} placeholder={`${phrase}\nhow were bookings yesterday?`} className="w-full resize-y text-[14px]" />
      {results.length > 0 && (
        <ul className="flex flex-col gap-2" aria-live="polite">
          {results.map((r, i) => (
            <li key={i} className="min-w-0 rounded-lg border border-line p-2.5 text-[13px]">
              <p className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">“{r.example}”</span>
                {r.guidance ? <Tag tone="accent">Uses this workflow</Tag> : <Tag>{r.matches ? 'No workflow' : 'No match'}</Tag>}
              </p>
              {r.matches ? (r.guidance ? <div className="mt-1.5"><p className="mb-1 text-[12px] text-muted">Guidance Mira and the Account Analyst would get:</p><Steps instructions={r.guidance} /></div>
                : <p className="mt-1 text-[12.5px] text-muted">Matches the phrase, but no workflow would apply. Answered normally.</p>)
                : <p className="mt-1 text-[12.5px] text-muted">This phrase doesn’t apply. Other workflows are checked separately.</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WorkflowHistoryView({ history, pending, disabled, onRestore }: {
  history: WorkflowHistory; pending: WorkflowState['change']; disabled?: boolean; onRestore: (v: number) => void;
}) {
  const head = headOf(history);
  const scope = history.target.clientId;
  const pendingVersion = pending?.kind === 'restore' ? pending.version : null;
  return (
    <section aria-label="Version history" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[13.5px] font-medium [overflow-wrap:anywhere]">Version history for “{history.target.phrase}”</h3>
      {history.revisions.length === 0 ? <p className="text-[13px] text-muted">No versions in this scope yet.</p> : (
        <ol className="divide-y divide-line border-y border-line">
          {history.revisions.map(r => (
            <li key={r.version} className={cx('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]', pendingVersion === r.version && 'bg-accent-soft/40')}>
              <span className="tabular w-8 shrink-0 font-medium">v{r.version}</span>
              <span className="min-w-0 flex-1 text-muted [overflow-wrap:anywhere]">{revisionNote(r, scope)}</span>
              {r.createdAt && <span className="text-[12px] text-faint">{dateTime(r.createdAt)}</span>}
              {r.version === head.version ? <Tag tone="ok">Current</Tag>
                : r.instructions !== null && <Button size="sm" variant="ghost" aria-label={`Restore v${r.version}`}
                  disabled={disabled || r.instructions === head.instructions || pendingVersion === r.version} onClick={() => onRestore(r.version)}>Restore</Button>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export { workflowPhrase };
