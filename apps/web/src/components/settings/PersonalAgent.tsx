'use client';
import { clearCoaching, readCoaching } from '../chat/coachingDraft';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { Persona, PreferenceHistory } from '@koup-agents/contracts';
import { ApiRequestError, errorMessage, request } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { ProposalList } from '../studio/Proposals';
import { ChangeList } from '../studio/ReviewChange';
import type { Suggestion as Proposal } from '../studio/api';
import { withCorrection } from '../studio/instructions';
import { canSuggest, proposalFor, reconcilePreference } from './feedback';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Disclosure, ErrorState, Field, InlineError, Input, LoadingBlock, Notice, Section, Segmented, Select, Tag, Textarea, useToast } from '../ui';

const styles: Persona['style'][] = ['Concise', 'Balanced', 'Detailed'];

export function PersonalAgent() {
  const query = useSearchParams();
  const { session } = useApp();
  if (session.viewingAs) {
    return (
      <Notice icon="lock" title={session.persona?.name ?? 'Personal agent'}>
        Personal instructions and changes are unavailable while viewing another account.
      </Notice>
    );
  }
  return <Coaching key={`${session.user.id}:${query.toString()}`} />;
}

function Coaching() {
  const { session } = useApp();
  const query = useSearchParams();
  const id = query.get('draft');
  const shared = query.has('suggest');
  const [view, setView] = useState<'personal' | 'shared'>(shared ? 'shared' : 'personal');
  // Keep the two forms mounted so saving one cannot discard an unsent draft in the other.
  const [draft] = useState(() => readCoaching(session.user.id, id));
  useEffect(() => { clearCoaching(id); }, [id]);
  return (
    <>
      <Segmented size="sm" label="Who should this help?" className="mb-5" value={view} onChange={setView}
        options={[{ id: 'personal', label: 'My preferences' }, { id: 'shared', label: 'Team suggestions' }]} />
      <div hidden={view !== 'personal'}>
        <Preferences teaching={!shared && query.has('teach') ? draft : ''} />
      </div>
      <div hidden={view !== 'shared'}>
        <Suggestion initial={shared ? draft : ''} initialAgent={query.get('agent')} active={view === 'shared'} />
      </div>
    </>
  );
}

type CoachingEditor = { onSubmission?: (state: 'saving' | 'saved' | 'failed') => void };

// Each visited scope keeps its own edit, including unsaved /teach wording.
export function Preferences({ teaching, answerClient, onSubmission }: CoachingEditor & { teaching: string; answerClient?: string | null }) {
  const { session, clients } = useApp();
  const [scope, setScope] = useState(answerClient ?? '');
  const [visited, setVisited] = useState([scope]);
  const choices = clients.filter(c => session.clientIds.includes(c.id) && (answerClient === undefined || c.id === answerClient));
  if (session.viewingAs) return null;
  return <>
    <Field label="Private scope" hint="Only your questions in this workspace. Client instructions take priority when that client is selected.">
      {id => <Select id={id} value={scope} onChange={e => {
        const next = e.target.value;
        setScope(next);
        if (!visited.includes(next)) setVisited([...visited, next]);
      }}>
        <option value="">All my chats</option>
        {choices.map(c => <option key={c.id} value={c.id}>{c.name} only</option>)}
        {scope && !choices.some(c => c.id === scope) && <option disabled value={scope}>Client unavailable</option>}
      </Select>}
    </Field>
    {visited.map(id => <div key={id} hidden={scope !== id} className="mt-4">
      {id && !choices.some(c => c.id === id) ? <Notice>Choose an available scope.</Notice> :
        <PreferenceScope clientId={id || null} teaching={teaching} profile={!id && answerClient === undefined} onSubmission={onSubmission} />}
    </div>)}
  </>;
}

function PreferenceScope({ clientId, ...editor }: CoachingEditor & { clientId: string | null; teaching: string; profile: boolean }) {
  const { session } = useApp();
  const { data, error, reload, set } = useAsync(() =>
    request<PreferenceHistory>('GET', '/persona/history', {query:{clientId}}), clientId ?? 'default');
  if (error) return <ErrorState compact error={error} onRetry={() => void reload()} />;
  if (!data) return <LoadingBlock />;
  if (data.userId !== session.user.id || data.clientId !== clientId) return <InlineError>Account changed. Reopen preferences.</InlineError>;
  return <PreferenceForm {...editor} history={data} onSave={saved => set(() => saved)} />;
}

function PreferenceForm({ history, teaching, profile, onSave, onSubmission }: CoachingEditor & {
  history: PreferenceHistory; teaching: string; profile: boolean; onSave: (saved: PreferenceHistory) => void;
}) {
  const { setPersona, isAdmin, clientById } = useApp();
  const { persona:initial, userId, clientId, version } = history;
  const scope = clientId ? clientById(clientId)?.name ?? 'this client' : 'all your chats';
  const toast = useToast();
  const [draft, setDraft] = useState<Persona>(() => ({
    ...initial, instructions: withCorrection(initial.instructions, teaching),
  }));
  const [fromChat, setFromChat] = useState(!!teaching);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [feedback, setFeedback] = useState('');
  const nameChanged = profile && draft.name.trim() !== initial.name;
  const styleChanged = profile && draft.style !== initial.style;
  const instructionsChanged = draft.instructions.trim() !== initial.instructions;
  const dirty = nameChanged || styleChanged || instructionsChanged;
  const valid = draft.name.trim() && draft.name.length <= 40 && draft.instructions.length <= 4000;
  const save = async () => {
    if (busy || !valid || !dirty) return;
    setBusy(true);
    onSubmission?.('saving');
    setFailure('');
    setFeedback('');
    try {
      const saved = await request<PreferenceHistory>('PATCH', '/persona', { body: {
        expected:{ userId, clientId, version }, instructions:draft.instructions.trim(),
        ...(profile && {name:draft.name.trim(), style:draft.style}),
      } });
      onSave(saved);
      onSubmission?.('saved');
      // Updating the app session restarts chat replay. Inline saves only
      // change instructions, fetched afresh on opening either editor.
      if (profile) setPersona(saved.persona);
      setDraft(saved.persona);
      setFromChat(false);
      const message = !saved.persona.instructions && initial.instructions
        ? 'Removed from future questions for ' + scope : 'Saved privately for ' + scope;
      setFeedback(message);
      toast('ok', message);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 409) {
        try {
          const latest = await request<PreferenceHistory>('GET', '/persona/history', {query:{clientId}});
          if (latest.userId !== userId || latest.clientId !== clientId) throw new Error('Account changed. Reopen preferences.');
          setDraft(reconcilePreference(initial, draft, latest.persona));
          onSave(latest);
          setFailure('Another tab saved changes. Your draft is intact. Compare with the latest version before saving.');
        } catch (error) { setFailure(errorMessage(error)); }
      } else setFailure(errorMessage(e));
      onSubmission?.('failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-5 pb-6">
      {profile && <><div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><Icon name="sparkle" size={22} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{draft.name.trim() || initial.name}</p>
          <p className="text-[12.5px] text-muted">Coordinates your questions. <Link href="/settings/agents" className="text-accent underline">{isAdmin ? 'See agents and skills' : 'See your specialists'}</Link></p>
        </div>
        <Tag tone="lock"><Icon name="lock" size={12} />Personal</Tag>
      </div>
      <div className="grid gap-4 @md:grid-cols-2">
        <Field label="Agent name" error={!draft.name.trim() ? 'Enter a name.' : null}>
          {(id) => <Input id={id} disabled={busy} required aria-invalid={!draft.name.trim()} maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
        </Field>
        <Field label="Response style">
          {(id) => <Select id={id} disabled={busy} value={draft.style} onChange={(e) => setDraft({ ...draft, style: e.target.value as Persona['style'] })}>
            {styles.map((style) => <option key={style}>{style}</option>)}
          </Select>}
        </Field>
      </div></>}
      <Field label="Personal instructions" hint="Edit or remove any line before saving. Earlier versions stay in your private history." error={draft.instructions.length > 4000 ? 'Shorten your instructions to 4,000 characters.' : null}>
        {(id) => (
          <Textarea id={id} disabled={busy} aria-invalid={draft.instructions.length > 4000} value={draft.instructions} rows={profile ? 6 : 4} maxLength={4000}
            placeholder="Start with changes in bookings. Include the comparison period and flag missing evidence."
            onChange={(e) => { setDraft({ ...draft, instructions: e.target.value }); setFromChat(false); }} />
        )}
      </Field>
      {fromChat && <Notice icon="edit">{draft.instructions !== initial.instructions ? 'Review the correction from chat. It takes effect when you save.' : 'This preference is already saved.'}</Notice>}
      {dirty && (
        <Disclosure label="Compare with saved preferences">
          {nameChanged && <p className="text-sm">Agent name · {initial.name} → {draft.name.trim()}</p>}
          {styleChanged && <p className="text-sm">Response style · {initial.style} → {draft.style}</p>}
          {instructionsChanged && <ChangeList changes={[{ field: 'instructions', label: 'Personal instructions', before: initial.instructions, after: draft.instructions.trim() }]} />}
        </Disclosure>
      )}
      {failure && <InlineError>{failure}</InlineError>}
      {!dirty && feedback && <p role="status" className="text-sm text-muted">{feedback}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" type="submit" disabled={!valid || !dirty} busy={busy}>{!draft.instructions.trim() && initial.instructions ? 'Remove instructions' : 'Save privately'}</Button>
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => { setDraft(initial); setFromChat(false); setFailure(''); setFeedback(''); }}>Discard</Button>
        {!!draft.instructions && <Button variant="ghost" disabled={busy} onClick={() => { setDraft({...draft,instructions:''}); setFromChat(false); }}>Clear text</Button>}
        <span className="tabular ml-auto text-[12px] text-muted">{draft.instructions.length.toLocaleString()} / 4,000</span>
      </div>
      {!!history.previous.length && <Disclosure label="Private instruction history" meta={' · v' + version}>
        <p className="mb-2 text-[13px] text-muted">Up to 10 previous versions for {scope}. Preview a version, then save to restore its instructions.</p>
        <ul className="divide-y divide-line">
          {history.previous.map(item => <li key={item.version} className="py-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-xs text-muted">{item.version ? 'v' + item.version + ' · ' + dateTime(item.createdAt) : 'Original instructions'}</span>
              <Button size="sm" disabled={busy || item.instructions === draft.instructions} onClick={() => {
                setDraft({...draft,instructions:item.instructions}); setFromChat(false); setFeedback('');
              }}>Preview restore</Button>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-[13px]">{item.instructions || 'No instructions'}</p>
          </li>)}
        </ul>
      </Disclosure>}
    </form>
  );
}

export function Suggestion({ initial, initialAgent, active, onSubmission }: CoachingEditor & {
  initial: string; initialAgent: string | null; active: boolean;
}) {
  const { agents, session, refreshAgents } = useApp();
  useEffect(() => { if (active) void refreshAgents(); }, [active, refreshAgents]);
  const [submitted, setSubmitted] = useState(0);
  const toast = useToast();
  const choices = agents.filter(canSuggest);
  const [agentId, setAgentId] = useState(initialAgent ?? '');
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const proposal = proposalFor(agents, agentId, text);
  const tooShort = text !== '' && text.trim().length < 5;
  const submit = async () => {
    if (!proposal || busy) return;
    setBusy(true);
    onSubmission?.('saving');
    setFailure('');
    try {
      await request('POST', '/agent-suggestions', { body: {...proposal, expectedUserId:session.user.id} });
      setText('');
      setSubmitted((n) => n + 1);
      onSubmission?.('saved');
      toast('ok', 'Submitted for Owner review');
    } catch (e) {
      setFailure(errorMessage(e));
      onSubmission?.('failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Section title="Suggest a team improvement" description="Use /suggest in chat or write a proposal here. The Owner reviews it before changing shared instructions."
        actions={session.user.canKillSwitch && <Link className="text-[13px] text-accent hover:underline" href="/agents?view=proposals">Review team proposals</Link>}>
        {choices.length === 0 ? (
          <Notice icon="lock">You need an assigned specialist to suggest a team change.</Notice>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-4">
            <Field label="Specialist">
              {(id) => <Select id={id} disabled={busy} value={choices.some((a) => a.id === agentId) ? agentId : ''} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">Choose a specialist</option>
                {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>}
            </Field>
            <Field label="Proposed change" hint={`The Owner sees ${session.user.displayName} and this text. Leave out client details and personal information.`} error={tooShort ? 'Use at least 5 characters.' : null}>
              {(id) => <Textarea id={id} disabled={busy} required aria-invalid={tooShort} rows={3} maxLength={1000} value={text} placeholder="Count staffed minutes when checking first replies." onChange={(e) => setText(e.target.value)} />}
            </Field>
            {failure && <InlineError>{failure}</InlineError>}
            <Button type="submit" busy={busy} disabled={!proposal}><Icon name="send" size={14} />Submit for review</Button>
          </form>
        )}
      </Section>
      {active && <MySuggestions key={submitted} userId={session.user.id} />}
    </>
  );
}

function MySuggestions({ userId }: { userId: string }) {
  const { data, error, loading, reload } = useAsync(() => request<{ suggestions: Proposal[] }>(
    'GET', '/agent-suggestions', {query:{expectedUserId:userId}}), userId);
  return (
    <Section title="My suggestions" description="Up to 30 submissions, pending first. The Owner can restore a shared version in the specialist’s version history."
      actions={<Button size="sm" disabled={loading} onClick={() => void reload()}>Refresh</Button>}>
      {error ? <ErrorState compact error={error} onRetry={() => void reload()} /> : !data ? <LoadingBlock /> :
        <ProposalList items={data.suggestions} showAgent />}
    </Section>
  );
}
