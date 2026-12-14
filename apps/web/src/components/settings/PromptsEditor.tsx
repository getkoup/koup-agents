'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PROMPT_LAYER_CAPS, SHARED_PROMPT_TARGET, type Client, type PromptLintIssue, type PromptRevision, type PromptsListResponse, type PromptTestResult } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Markdown } from '../Markdown';
import { studioName } from '../studio/directory';
import { Button, cx, EmptyState, ErrorState, Field, Input, LoadingBlock, Notice, Select, Tag, Textarea, useToast } from '../ui';
import { DiffView } from './DiffView';
import { intelligenceAccess } from './intelligenceAccess';
import { FailureNotice, LintList, VersionMeta } from './intelligenceParts';
import { attempt, type Failure } from './outcome';

export type PromptsApi = Pick<typeof api, 'prompts' | 'promptHistory' | 'savePrompt' | 'restorePrompt' | 'testPrompt' | 'promptTest'>;
export type PromptEntry = PromptsListResponse['prompts'][number];

/** Shared prompt (L1) and per-agent prompts (L2) share one cap each. */
export const promptCap = (target: string) => target === SHARED_PROMPT_TARGET ? PROMPT_LAYER_CAPS.L1 : PROMPT_LAYER_CAPS.L2;

/** The shared prompt first, then agents in the server's order. */
export function orderPrompts(list: PromptEntry[]): PromptEntry[] {
  return [...list.filter(p => p.target === SHARED_PROMPT_TARGET), ...list.filter(p => p.target !== SHARED_PROMPT_TARGET)];
}

/** The coordinator's template is "Mother" in the data; people know it as their personal coordinator. */
export const promptLabel = (entry: Pick<PromptEntry, 'target' | 'label'>) => studioName({ id: entry.target, name: entry.label });

export function promptStatus(entry: PromptEntry, all: PromptEntry[]): string {
  if (entry.head) return `Version ${entry.head.version}`;
  const fallback = entry.fallbackTarget && all.find(p => p.target === entry.fallbackTarget);
  return fallback ? `No own prompt yet · uses ${promptLabel(fallback)}` : 'No prompt yet';
}

/** What the save check does, said plainly: it matches a few phrases and is not a review of the prompt. */
export const PROMPT_CHECK_HELP = 'Saving runs a basic check that refuses a few known phrases, such as telling agents to ignore Koup’s safety rules, '
  + 'widen client access or make up data. It only matches wording, so it can miss a reworded instruction. Read the text and test it before you save.';

/** Owner only. Renders nothing for anyone else; read-only while viewing as someone. */
export function PromptsEditor({ initialTarget }: { initialTarget?: string }) {
  const { session, clients } = useApp();
  const access = intelligenceAccess(session);
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  if (!access.prompts) return null;
  return <PromptsPanel client={api} editable={!access.viewOnly} initialTarget={initialTarget} clients={permitted} />;
}

export function PromptsPanel({ client, editable, initialTarget, clients = [] }: { client: PromptsApi; editable: boolean; initialTarget?: string; clients?: Client[] }) {
  const list = useAsync(() => client.prompts(), 'prompts');
  const [target, setTarget] = useState(initialTarget || SHARED_PROMPT_TARGET);
  const id = useId();
  if (list.loading && !list.data) return <LoadingBlock rows={6} />;
  if (!list.data) return <ErrorState error={list.error} onRetry={() => void list.reload()} />;
  const prompts = orderPrompts(list.data.prompts);
  if (!prompts.length) return <EmptyState icon="edit" title="No prompts yet">The shared prompt and agent prompts appear here once the runtime has seeded them.</EmptyState>;
  const entry = prompts.find(p => p.target === target) ?? prompts[0];
  return (
    <div className="flex flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium">Prompt</label>
        <Select id={id} value={entry.target} onChange={e => setTarget(e.target.value)}>
          {prompts.map(p => <option key={p.target} value={p.target}>{promptLabel(p)} · {promptStatus(p, prompts)}</option>)}
        </Select>
        <p className="text-[12px] text-muted">
          {entry.target === SHARED_PROMPT_TARGET
            ? 'Applies to every agent, before its own prompt. Koup’s fixed safety rules always come first and cannot be changed here.'
            : 'Applies only to this agent, after the shared prompt. It cannot grant tools, widen client access or relax the evidence rules.'}
        </p>
      </div>
      <PromptDocument key={entry.target} entry={entry} all={prompts} client={client} editable={editable} clients={clients}
        onChanged={(revision) => list.set(prev => prev && ({ prompts: prev.prompts.map(p => p.target === revision.target ? { ...p, head: revision } : p) }))}
        onReload={() => void list.reload()} />
    </div>
  );
}

export function PromptDocument({ entry, all, client, editable, onChanged, onReload, clients = [] }: {
  entry: PromptEntry; all: PromptEntry[]; client: PromptsApi; editable: boolean; onChanged: (r: PromptRevision) => void; onReload: () => void; clients?: Client[];
}) {
  const toast = useToast();
  const head = entry.head;
  // The version this edit started from. It is what the save sends as base_version.
  const [base, setBase] = useState<PromptRevision | null>(head);
  const [draft, setDraft] = useState(head?.body ?? '');
  const [note, setNote] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [warnings, setWarnings] = useState<PromptLintIssue[]>([]);
  const dirty = draft !== (base?.body ?? '');
  const cap = promptCap(entry.target);
  const newer = !!head && head.version !== base?.version;

  // A newer head with no local edits replaces the text; with edits, the person decides.
  useEffect(() => {
    if (!newer || dirty) return;
    setBase(head); setDraft(head?.body ?? ''); setFailure(null);
  }, [newer, dirty, head]);

  const takeLatest = () => { setBase(head); setDraft(head?.body ?? ''); setReviewing(false); setFailure(null); };
  // After a refused save: the latest version becomes the base and the text in the editor is kept, so the review shows the real difference.
  const rebase = () => { setBase(head); setReviewing(false); setFailure(null); };
  const save = async () => {
    setBusy(true); setFailure(null); setWarnings([]);
    const r = await attempt(() => client.savePrompt(entry.target, { body: draft, base_version: base?.version ?? null, ...(note.trim() ? { note: note.trim() } : {}) }));
    setBusy(false);
    if (!r.ok) { setFailure(r); if (r.kind === 'stale') onReload(); return; }
    setBase(r.value.revision); setDraft(r.value.revision.body); setNote(''); setReviewing(false); setWarnings(r.value.lint);
    onChanged(r.value.revision);
    toast('ok', `Saved ${promptLabel(entry)} as version ${r.value.revision.version}`);
  };

  return (
    <div className="flex flex-col gap-5">
      {!head && <Notice icon="info">{promptStatus(entry, all)}.{editable ? ' Your first save becomes version 1.' : ''}</Notice>}
      {newer && dirty && (
        <Notice tone="warn" icon="refresh" title={`Version ${head!.version} was saved while you were editing`}
          action={<Button size="sm" onClick={takeLatest}>Discard mine and load it</Button>}>
          Saving now would be refused. Copy anything you want to keep, then load the latest version.
        </Notice>
      )}
      <Field label={editable ? 'Prompt text' : 'Prompt text (view only)'}
        hint={<span className={cx('tabular', draft.length > cap && 'text-danger')}>{draft.length.toLocaleString()} of {cap.toLocaleString()} characters</span>}>
        {(id) => <Textarea id={id} rows={14} readOnly={!editable || busy} value={draft} spellCheck
          aria-invalid={draft.length > cap || undefined}
          className="font-mono text-[13px]" onChange={e => { setDraft(e.target.value); setReviewing(false); setFailure(null); setWarnings([]); }} />}
      </Field>
      {editable && <p className="-mt-2 text-[12.5px] text-muted">{PROMPT_CHECK_HELP}</p>}
      {failure && <FailureNotice failure={failure} what="This prompt" onReload={rebase} />}
      <LintList issues={warnings} blocking={false} />
      {editable && !reviewing && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!dirty || draft.length > cap || !draft.trim()} onClick={() => setReviewing(true)}>Review change</Button>
          {dirty && <Button variant="ghost" onClick={() => { setDraft(base?.body ?? ''); setFailure(null); }}>Discard</Button>}
          {!dirty && <span className="text-[12.5px] text-muted">Edit the text to make a new version.</span>}
        </div>
      )}
      {editable && reviewing && (
        <section aria-label="Review change" className="flex flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft/40 p-3.5">
          <p className="text-[13.5px] font-medium">Save as version {(base?.version ?? 0) + 1}?</p>
          <DiffView before={base?.body ?? ''} after={draft} beforeLabel={base ? `v${base.version}` : 'Empty'} afterLabel="Your change" />
          <Field label="Note (optional)" hint="Say why, so the next person can follow the history.">
            {(id) => <Input id={id} value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder="Show tables by default" />}
          </Field>
          <p className="text-[12.5px] text-muted">The new version applies from the next message. You can restore any earlier version.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setReviewing(false)}>Keep editing</Button>
            <Button variant="primary" busy={busy} onClick={() => void save()}>Save version</Button>
          </div>
        </section>
      )}
      {editable && <PromptTest entry={entry} all={all} draft={draft} client={client} clients={clients} />}
      <PromptHistory target={entry.target} head={head} client={client} editable={editable && !dirty}
        onRestored={(revision) => { setBase(revision); setDraft(revision.body); onChanged(revision); toast('ok', `Restored as version ${revision.version}`); }}
        onStale={onReload} />
      {editable && dirty && head && <p className="-mt-3 text-[12.5px] text-muted">Save or discard your edit before restoring a version.</p>}
    </div>
  );
}

export function PromptHistory({ target, head, client, editable, onRestored, onStale }: {
  target: string; head: PromptRevision | null; client: PromptsApi; editable: boolean; onRestored: (r: PromptRevision) => void; onStale: () => void;
}) {
  const history = useAsync(() => client.promptHistory(target), `${target}:${head?.version ?? 0}`);
  const [open, setOpen] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const restore = async (version: number) => {
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.restorePrompt(target, { version }));
    setBusy(false); setConfirming(null);
    if (!r.ok) { setFailure(r); if (r.kind === 'stale') { onStale(); void history.reload(); } return; }
    onRestored(r.value.revision);
  };
  return (
    <section aria-label="Version history" className="flex flex-col gap-2">
      <h3 className="text-[13.5px] font-medium">Version history</h3>
      {failure && <FailureNotice failure={failure} what="This prompt" onReload={() => { setFailure(null); onStale(); }} />}
      {history.loading && !history.data ? <LoadingBlock rows={3} /> : !history.data ? <ErrorState compact error={history.error} onRetry={() => void history.reload()} />
        : !history.data.revisions.length ? <p className="border-y border-line py-6 text-center text-[13px] text-faint">No versions yet.</p> : (
          <ol className="divide-y divide-line border-y border-line">
            {history.data.revisions.map(r => {
              const current = r.version === head?.version;
              return (
                <li key={r.version} className="py-2">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <VersionMeta version={r.version} createdAt={r.createdAt} restoredVersion={r.restoredVersion} note={r.note}
                      source={r.sourceProposalId ? 'From learning' : null} />
                    {current ? <Tag tone="ok">Current</Tag> : (
                      <span className="flex items-center gap-1">
                        <Button size="sm" variant="ghost" aria-expanded={open === r.version} onClick={() => setOpen(o => o === r.version ? null : r.version)}>
                          {open === r.version ? 'Hide difference' : 'Compare'}
                        </Button>
                        {editable && (confirming === r.version
                          ? <>
                            <Button size="sm" variant="primary" busy={busy} onClick={() => void restore(r.version)}>Restore v{r.version}</Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
                          </>
                          : <Button size="sm" variant="ghost" disabled={busy || r.body === head?.body} title={r.body === head?.body ? 'Same text as the current version' : undefined}
                            onClick={() => { setConfirming(r.version); setOpen(r.version); }}><Icon name="refresh" size={13} />Restore</Button>)}
                      </span>
                    )}
                  </div>
                  {open === r.version && !current && (
                    <div className="mt-2">
                      <DiffView before={head?.body ?? ''} after={r.body} beforeLabel={head ? `Current v${head.version}` : 'Empty'} afterLabel={`v${r.version}`} />
                      {confirming === r.version && <p className="mt-2 text-[12.5px] text-muted">Restoring saves v{r.version}’s text as a new version. Nothing is deleted.</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
    </section>
  );
}

/** How long the editor keeps asking for a test's answer. Mira's longest run is 480 seconds. */
const TEST_POLL_MS = 2_000;
const TEST_GIVE_UP_MS = 10 * 60_000;

/** The agent a test runs: the agent itself, or for the shared prompt the one the Owner picks (the coordinator first). */
export function testAgents(entry: PromptEntry, all: PromptEntry[]): PromptEntry[] {
  if (entry.target !== SHARED_PROMPT_TARGET) return [entry];
  const agents = all.filter(p => p.target !== SHARED_PROMPT_TARGET);
  return [...agents.filter(p => p.target === 'mother'), ...agents.filter(p => p.target !== 'mother')];
}

/**
 * Test this prompt: runs the text in the editor (saved or not) once, as you, and shows the answer here.
 * Nothing is saved as a version and nothing is posted to a chat.
 */
export function PromptTest({ entry, all, draft, client, clients }: {
  entry: PromptEntry; all: PromptEntry[]; draft: string; client: Pick<PromptsApi, 'testPrompt' | 'promptTest'>; clients: Client[];
}) {
  const agents = testAgents(entry, all);
  const [question, setQuestion] = useState('');
  const [clientId, setClientId] = useState<string>('');
  const [agentId, setAgentId] = useState(agents[0]?.target ?? '');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PromptTestResult | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const ids = { c: useId(), a: useId() };
  const cap = promptCap(entry.target);
  const ready = !!question.trim() && !!draft.trim() && draft.length <= cap && !running;

  const run = async () => {
    setRunning(true); setResult(null); setFailure(null);
    const started = await attempt(() => client.testPrompt(entry.target, {
      body: draft, question: question.trim(), client_id: clientId || null,
      ...(entry.target === SHARED_PROMPT_TARGET && agentId ? { agent_id: agentId } : {}),
    }));
    if (!started.ok) { if (alive.current) { setFailure(started); setRunning(false); } return; }
    const until = Date.now() + TEST_GIVE_UP_MS;
    while (alive.current) {
      await new Promise(r => setTimeout(r, TEST_POLL_MS));
      if (!alive.current) return;
      const r = await attempt(() => client.promptTest(started.value.testId));
      if (!alive.current) return;
      if (!r.ok) { setFailure(r); break; }
      if (r.value.status !== 'running') { setResult(r.value); break; }
      if (Date.now() > until) { setFailure({ ok: false, kind: 'error', message: 'The test is taking too long. Try a shorter question.' }); break; }
    }
    if (alive.current) setRunning(false);
  };

  return (
    <section aria-label="Test this prompt" className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-3.5">
      <div>
        <h3 className="text-[13.5px] font-medium">Test this prompt</h3>
        <p className="text-[12.5px] text-muted">Ask one question with the text above, saved or not. It runs as you, with your access. Nothing is saved, posted to a chat or learned from. The agent can read data but cannot change anything during a test.</p>
      </div>
      <Field label="Question">
        {(id) => <Textarea id={id} rows={2} value={question} maxLength={4000} disabled={running}
          placeholder="How did bookings change last week?" onChange={e => setQuestion(e.target.value)} />}
      </Field>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={ids.c} className="text-[13px] font-medium">Client</label>
          <Select id={ids.c} value={clientId} disabled={running} onChange={e => setClientId(e.target.value)}>
            <option value="">No client</option>
            {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name}</option>)}
          </Select>
        </div>
        {entry.target === SHARED_PROMPT_TARGET && agents.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={ids.a} className="text-[13px] font-medium">Agent</label>
            <Select id={ids.a} value={agentId} disabled={running} onChange={e => setAgentId(e.target.value)}>
              {agents.map(a => <option key={a.target} value={a.target}>{promptLabel(a)}</option>)}
            </Select>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" busy={running} disabled={!ready} onClick={() => void run()}>Run test</Button>
        {running && <span role="status" className="text-[12.5px] text-muted">Running. This can take a few minutes.</span>}
        {!running && !draft.trim() && <span className="text-[12.5px] text-muted">Write a prompt to test it.</span>}
      </div>
      {failure && <FailureNotice failure={failure} what="This prompt" blockingTitle="Not tested. Fix these first." />}
      {result?.status === 'failed' && <Notice tone="danger" title="The test did not finish">{result.error}</Notice>}
      {result?.status === 'done' && (
        <TestAnswer answer={result.answer ?? ''} />
      )}
    </section>
  );
}

// The agent answers in Markdown, as it does in a chat. Show it the same way,
// so a table or bold figure reads as the user would see it.
export function TestAnswer({ answer }: { answer: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-[13px] font-medium">Answer</p>
      <div className="max-h-96 min-w-0 overflow-auto rounded-lg bg-sunken p-3 text-[13px] [overflow-wrap:anywhere]"><Markdown text={answer} /></div>
    </div>
  );
}
