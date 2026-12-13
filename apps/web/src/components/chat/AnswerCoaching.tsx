'use client';

import { useState } from 'react';
import { separatesDmLeads, type Message } from '@koup-agents/contracts';
import { api, errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Preferences, Suggestion } from '../settings/PersonalAgent';
import { Button, ErrorState, Field, InlineError, LoadingBlock, Modal, Notice, Segmented, Textarea, useToast } from '../ui';
import { answerDraft, visitCoachingTab, type CoachingTab } from './coachingDraft';

type Answer = { message: Message; preview: string; selectedClient: string; question?: string };

export function AnswerCoaching(props: Answer) {
  const [open, setOpen] = useState(false);
  const { message, question } = props;
  if (!message.runId || !message.cardId) return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-fg">
      <Icon name="sparkle" size={13} />
      {question && separatesDmLeads(question) ? 'Remember privately or suggest to team' : 'Correct answer'}
    </button>
    {open && <CoachingDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function CoachingDialog({ message, preview, question, selectedClient, close }: Answer & { close: () => void }) {
  const { clientById, killSwitch } = useApp();
  const toast = useToast();
  const [draft, setDraft] = useState(() => answerDraft(question));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { data, error: loadError, reload } = useAsync(() => request<{clientId:string|null}>('GET',
    `/conversations/${message.conversationId}/coaching/${message.id}`), message.id);
  const client = data?.clientId && clientById(data.clientId);
  const mismatch = !!selectedClient && selectedClient !== data?.clientId;
  const sent = !!draft.applied && draft.correction.trim() === draft.applied;
  const choose = (tab: CoachingTab) => setDraft(current => visitCoachingTab(current, tab));
  const apply = async () => {
    const content = draft.correction.trim();
    if (!data || !content || sent || busy || mismatch || killSwitch?.enabled) return;
    setBusy(true);
    setError('');
    try {
      // Send through the regular queue and stream. Leave the composer, its
      // draft and the original answer untouched.
      const result = await api.sendMessage(message.conversationId, {
        content, correctionOf:message.id, clientId:data.clientId ?? undefined,
      });
      if ('assistantMessage' in result) {
        setError(result.assistantMessage.content);
        return;
      }
      setDraft(current => ({...current, applied:content}));
      toast('ok', 'Correction queued in this chat');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return <Modal open wide title="Correct this answer" onClose={() => { if (!busy) close(); }}
    description="Corrections change how you get an answer. Access, approvals and official metrics stay the same."
    footer={<Button disabled={busy} onClick={close}>Done</Button>}>
    {loadError ? <ErrorState compact error={loadError} onRetry={() => void reload()} /> : !data ? <LoadingBlock /> :
      <div className="space-y-4">
        <blockquote className="line-clamp-2 break-words border-l-2 border-line-strong pl-3 text-[13px] text-muted">
          {preview.slice(0,220)}
        </blockquote>
        <Segmented size="sm" label="Correction scope" value={draft.tab} onChange={choose}
          options={[{id:'chat',label:'Just this chat'},{id:'personal',label:'Private'},{id:'team',label:'Team review'}]} />
        <div hidden={draft.tab !== 'chat'} className="space-y-3">
          <Field label="What should change?" hint={`A new answer will appear in this chat for ${client ? client.name : 'the original scope'}. Nothing is saved for other chats or sent to the team.`}>
            {id => <Textarea id={id} data-autofocus disabled={busy} rows={3} maxLength={1000}
              placeholder="Always show DM leads separately." value={draft.correction}
              onChange={e => { setDraft({...draft, correction:e.target.value}); setError(''); }} />}
          </Field>
          {!draft.correction && <Button size="sm" onClick={() => setDraft({...draft,correction:'Always show DM leads separately.'})}>
            Separate DM leads
          </Button>}
          {mismatch && <Notice>Return to the original client scope to revise this answer.</Notice>}
          {killSwitch?.enabled && <Notice>Sending is paused while the kill switch is on.</Notice>}
          {error && <InlineError>{error}</InlineError>}
          {sent ? <Notice icon="check">Requested in this chat. Save a private preference for future questions or send a separate proposal to the Owner.</Notice> :
            <div><Button variant="primary" busy={busy} disabled={!draft.correction.trim() || mismatch || killSwitch?.enabled}
              onClick={() => void apply()}>Apply in this chat</Button></div>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => choose('personal')}>Review private preference</Button>
            <Button size="sm" disabled={busy} onClick={() => choose('team')}>Draft team suggestion</Button>
          </div>
        </div>
        {draft.personal !== undefined && <div hidden={draft.tab !== 'personal'}>
          <Preferences teaching={draft.personal} answerClient={data.clientId} />
        </div>}
        {draft.team !== undefined && <div hidden={draft.tab !== 'team'}>
          <Suggestion initial={draft.team} initialAgent={message.agentId} active={draft.tab === 'team'} />
        </div>}
      </div>}
  </Modal>;
}
