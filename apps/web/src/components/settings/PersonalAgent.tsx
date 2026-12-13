'use client';
import { clearCoaching, readCoaching } from '../chat/coachingDraft';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { Persona } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { ProposalList } from '../studio/Proposals';
import { ChangeList } from '../studio/ReviewChange';
import type { Suggestion as Proposal } from '../studio/api';
import { withCorrection } from '../studio/instructions';
import { canSuggest, proposalFor } from './feedback';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Disclosure, ErrorState, Field, InlineError, Input, LoadingBlock, Notice, Section, Segmented, Select, Tag, Textarea, useToast } from '../ui';

const styles: Persona['style'][] = ['Concise', 'Balanced', 'Detailed'];
const defaultAgent: Persona = { name: 'Personal agent', style: 'Balanced', instructions: '' };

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
        <Preferences initial={session.persona ?? defaultAgent} teaching={!shared && query.has('teach') ? draft : ''} />
      </div>
      <div hidden={view !== 'shared'}>
        <Suggestion initial={shared ? draft : ''} initialAgent={query.get('agent')} active={view === 'shared'} />
      </div>
    </>
  );
}

function Preferences({ initial, teaching }: { initial: Persona; teaching: string }) {
  const { setPersona, isAdmin } = useApp();
  const toast = useToast();
  const [draft, setDraft] = useState<Persona>(() => ({
    ...initial, instructions: withCorrection(initial.instructions, teaching),
  }));
  const [fromChat, setFromChat] = useState(!!teaching);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const dirty = draft.name !== initial.name || draft.style !== initial.style || draft.instructions !== initial.instructions;
  const valid = draft.name.trim() && draft.name.length <= 40 && draft.instructions.length <= 4000;
  const save = async () => {
    if (busy || !valid || !dirty) return;
    setBusy(true);
    setFailure('');
    try {
      const saved = await request<Persona>('PATCH', '/persona', { body: { name: draft.name.trim(), style: draft.style, instructions: draft.instructions.trim() } });
      setPersona(saved);
      setDraft(saved);
      setFromChat(false);
      toast('ok', 'Saved for your future questions');
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-5 pb-6">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4">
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
      </div>
      <Field label="Personal instructions" hint="Use /teach in chat to add a preference. Edit or remove it here. These instructions apply only to your questions." error={draft.instructions.length > 4000 ? 'Shorten your instructions to 4,000 characters.' : null}>
        {(id) => (
          <Textarea id={id} disabled={busy} aria-invalid={draft.instructions.length > 4000} value={draft.instructions} rows={6} maxLength={4000}
            placeholder="Start with changes in bookings. Include the comparison period and flag missing evidence."
            onChange={(e) => { setDraft({ ...draft, instructions: e.target.value }); setFromChat(false); }} />
        )}
      </Field>
      {fromChat && <Notice icon="edit">{draft.instructions !== initial.instructions ? 'Review the correction from chat. It takes effect when you save.' : 'This preference is already saved.'}</Notice>}
      {draft.instructions.trim() !== initial.instructions && (
        <Disclosure label="Compare with saved instructions">
          <ChangeList changes={[{ field: 'instructions', label: 'Personal instructions', before: initial.instructions, after: draft.instructions.trim() }]} />
        </Disclosure>
      )}
      {failure && <InlineError>{failure}</InlineError>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" type="submit" disabled={!valid || !dirty} busy={busy}>Save preferences</Button>
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => { setDraft(initial); setFromChat(false); setFailure(''); }}>Discard</Button>
        <span className="tabular ml-auto text-[12px] text-muted">{draft.instructions.length.toLocaleString()} / 4,000</span>
      </div>
    </form>
  );
}

function Suggestion({ initial, initialAgent, active }: { initial: string; initialAgent: string | null; active: boolean }) {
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
    setFailure('');
    try {
      await request('POST', '/agent-suggestions', { body: proposal });
      setText('');
      setSubmitted((n) => n + 1);
      toast('ok', 'Submitted for Owner review');
    } catch (e) {
      setFailure(errorMessage(e));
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
            <Field label="Proposed change" hint="The Owner sees your name and this text. Leave out client details and personal information." error={tooShort ? 'Use at least 5 characters.' : null}>
              {(id) => <Textarea id={id} disabled={busy} required aria-invalid={tooShort} rows={3} maxLength={1000} value={text} placeholder="Count staffed minutes when checking first replies." onChange={(e) => setText(e.target.value)} />}
            </Field>
            {failure && <InlineError>{failure}</InlineError>}
            <Button type="submit" busy={busy} disabled={!proposal}><Icon name="send" size={14} />Submit for review</Button>
          </form>
        )}
      </Section>
      {active && <MySuggestions key={submitted} />}
    </>
  );
}

function MySuggestions() {
  const { data, error, loading, reload } = useAsync(() => request<{ suggestions: Proposal[] }>('GET', '/agent-suggestions'), 'my-suggestions');
  return (
    <Section title="My suggestions" description="Up to 30 submissions, with pending suggestions first."
      actions={<Button size="sm" disabled={loading} onClick={() => void reload()}>Refresh</Button>}>
      {error ? <ErrorState compact error={error} onRetry={() => void reload()} /> : !data ? <LoadingBlock /> :
        <ProposalList items={data.suggestions} showAgent />}
    </Section>
  );
}
