'use client';
import { clearCoaching, readCoaching } from '../chat/coachingDraft';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Persona } from '@koup-agents/contracts';
import { errorMessage, request } from '@/lib/api';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Field, InlineError, Input, Notice, Section, Select, Tag, Textarea, useToast } from '../ui';

const styles: Persona['style'][] = ['Concise', 'Balanced', 'Detailed'];
const defaultAgent: Persona = { name: 'Personal agent', style: 'Balanced', instructions: '' };

export function PersonalAgent() {
  const query = useSearchParams();
  const { session } = useApp();
  const id = query.get('draft');
  const draft = session.viewingAs ? '' : readCoaching(session.user.id, id);
  const suggestion = query.has('suggest') ? draft : null;
  const teaching = query.has('teach') ? draft.trim() : '';
  // The forms initialize local state on mount. Back navigation won't replay a correction.
  useEffect(() => { clearCoaching(id); }, [id]);
  if (session.viewingAs) {
    return (
      <Notice icon="lock" title={session.persona?.name ?? 'Personal agent'}>
        Personal instructions and changes are unavailable while viewing another account.
      </Notice>
    );
  }
  return (
    <div key={query.toString()}>
      {suggestion !== null && <Suggestion initial={suggestion} initialAgent={query.get('agent')} />}
      <Preferences initial={session.persona ?? defaultAgent} teaching={teaching} />
      {suggestion === null && <Suggestion initial="" initialAgent={query.get('agent')} />}
    </div>
  );
}

function Preferences({ initial, teaching }: { initial: Persona; teaching: string }) {
  const [draft, setDraft] = useState<Persona>(() => ({
    ...initial, instructions: [initial.instructions, teaching].filter(Boolean).join('\n'),
  }));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const dirty = draft.name !== initial.name || draft.style !== initial.style || draft.instructions !== initial.instructions;
  const valid = draft.name.trim() && draft.name.length <= 40 && draft.instructions.length <= 4000;
  const save = async () => {
    if (busy || !valid || !dirty) return;
    setBusy(true);
    setFailure('');
    try {
      await request('PATCH', '/persona', { body: { name: draft.name.trim(), style: draft.style, instructions: draft.instructions.trim() } });
      window.location.replace('/settings/personal');
    } catch (e) {
      setFailure(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-5 pb-6">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-surface p-4">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><Icon name="sparkle" size={22} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{draft.name.trim() || initial.name}</p>
          <p className="text-[12.5px] text-muted">Coordinates work with your assigned specialists</p>
        </div>
        <Tag tone="lock"><Icon name="lock" size={12} />Personal</Tag>
      </div>
      <div className="grid gap-4 @md:grid-cols-2">
        <Field label="Agent name">
          {(id) => <Input id={id} required maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}
        </Field>
        <Field label="Response style">
          {(id) => <Select id={id} value={draft.style} onChange={(e) => setDraft({ ...draft, style: e.target.value as Persona['style'] })}>
            {styles.map((style) => <option key={style}>{style}</option>)}
          </Select>}
        </Field>
      </div>
      <Field label="Personal instructions" hint="Use /teach in chat to add a correction here. You can edit or remove any instruction." error={draft.instructions.length > 4000 ? 'Shorten your instructions to 4,000 characters.' : null}>
        {(id) => (
          <Textarea id={id} value={draft.instructions} rows={6} maxLength={4000}
            placeholder="Start with changes in bookings. Include the comparison period and flag missing evidence."
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} />
        )}
      </Field>
      {teaching && dirty && <Notice icon="edit">Review the correction from chat. It takes effect when you save.</Notice>}
      {failure && <InlineError>{failure}</InlineError>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" type="submit" disabled={!valid || !dirty} busy={busy}>Save preferences</Button>
        <Button variant="ghost" disabled={!dirty || busy} onClick={() => { setDraft(initial); setFailure(''); }}>Discard</Button>
        <span className="tabular ml-auto text-[12px] text-muted">{draft.instructions.length.toLocaleString()} / 4,000</span>
      </div>
    </form>
  );
}

function Suggestion({ initial, initialAgent }: { initial: string; initialAgent: string | null }) {
  const { agents } = useApp();
  const toast = useToast();
  const choices = agents.filter((a) => a.kind === 'ai' && a.enabled && a.myLevel > 0 && a.accessGroup && a.id !== 'mother');
  const [agentId, setAgentId] = useState(choices.find((a) => a.id === initialAgent)?.id ?? '');
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const valid = text.trim().length > 0 && text.length <= 1000 && choices.some((a) => a.id === agentId);
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setFailure('');
    try {
      await request('POST', '/agent-suggestions', { body: { agentId, text: text.trim() } });
      setText('');
      if (initial || initialAgent) window.history.replaceState(null, '', '/settings/personal');
      toast('ok', 'Submitted for Owner review');
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Suggest a team improvement" description="Describe one change to a shared specialist. The Owner reviews the suggestion before it applies to everyone." className={initial ? 'mb-6 border-b border-line' : 'border-t border-line'}>
      {choices.length === 0 ? (
        <Notice icon="lock">You need an assigned specialist to suggest a team change.</Notice>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-4">
          <Field label="Specialist">
            {(id) => <Select id={id} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">Choose a specialist</option>
              {choices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>}
          </Field>
          <Field label="Proposed change" hint="Only this suggestion is shared for review. Leave out client details and personal information." error={text.length > 1000 ? 'Use up to 1,000 characters.' : null}>
            {(id) => <Textarea id={id} rows={3} maxLength={1000} value={text} placeholder="Count staffed minutes when checking first replies." onChange={(e) => setText(e.target.value)} />}
          </Field>
          {failure && <InlineError>{failure}</InlineError>}
          <Button type="submit" busy={busy} disabled={!valid}><Icon name="send" size={14} />Submit for review</Button>
        </form>
      )}
    </Section>
  );
}
