'use client';

import { useState } from 'react';
import { separatesDmLeads, type Message } from '@koup-agents/contracts';
import { api, errorMessage, request } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Preferences, Suggestion } from '../settings/PersonalAgent';
import { Button, ErrorState, InlineError, LoadingBlock, Modal, Notice, useToast } from '../ui';
import { CoachingFields, CoachingDismiss } from './CoachingFields';
import { answerDraft, visitCoachingTab, type CoachingTab } from './coachingDraft';

type Answer = { message: Message; preview: string; selectedClient: string; question?: string };

export function AnswerCoaching(props: Answer) {
  const [open, setOpen] = useState(false);
  const [unsent, setUnsent] = useState<string>();
  const { message, question } = props;
  if (!message.runId || !message.cardId) return null;
  return <>
    <button type="button" onClick={event => {
      // The shared modal restores the active element, including on Escape.
      event.currentTarget.focus({preventScroll:true});
      setOpen(true);
    }} aria-haspopup="dialog"
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] text-muted hover:bg-hover hover:text-fg">
      <Icon name="sparkle" size={13} />
      {question && separatesDmLeads(question) ? 'Remember privately or suggest to team' : 'Correct answer'}
    </button>
    {open && <CoachingDialog {...props} unsent={unsent} close={text => {
      setUnsent(text);
      setOpen(false);
    }} />}
  </>;
}

function CoachingDialog({ message, preview, question, selectedClient, unsent, close }: Answer & {
  unsent?: string; close: (text?: string) => void;
}) {
  const { clientById, killSwitch } = useApp();
  const toast = useToast();
  const [draft, setDraft] = useState(() => answerDraft(question, unsent));
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { data, error: loadError, reload } = useAsync(() => request<{clientId:string|null}>('GET',
    `/conversations/${message.conversationId}/coaching/${message.id}`), message.id);
  const client = data?.clientId && clientById(data.clientId);
  const mismatch = !!selectedClient && selectedClient !== data?.clientId;
  const sent = !!draft.applied && draft.correction.trim() === draft.applied;
  const dismiss = () => { if (!busy) close(sent ? undefined : draft.correction); };
  const submission = (state: 'saving' | 'saved' | 'failed') => {
    setBusy(state === 'saving');
    if (state === 'saved') setSubmitted(true);
  };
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
      setSubmitted(true);
      toast('ok', 'Correction queued in this chat');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return <Modal open wide title="Correct this answer" onClose={dismiss}
    description="Corrections change how you get an answer. Access, approvals and official metrics stay the same."
    footer={<CoachingDismiss submitted={submitted} busy={busy} onDismiss={dismiss} />}>
    {loadError ? <ErrorState compact error={loadError} onRetry={() => void reload()} /> : !data ? <LoadingBlock /> :
      <fieldset disabled={busy} className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
        <CoachingFields preview={preview} question={question} client={client ? client.name : undefined} tab={draft.tab} choose={choose}
          busy={busy} correction={draft.correction} onChange={correction => { setDraft({...draft,correction}); setError(''); }} />
        <div hidden={draft.tab !== 'chat'} className="space-y-3">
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
          <Preferences teaching={draft.personal} answerClient={data.clientId} onSubmission={submission} />
        </div>}
        {draft.team !== undefined && <div hidden={draft.tab !== 'team'}>
          <Suggestion initial={draft.team} initialAgent={message.agentId} active={draft.tab === 'team'} onSubmission={submission} />
        </div>}
      </fieldset>}
  </Modal>;
}
