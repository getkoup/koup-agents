'use client';
import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { useAsync } from '@/lib/hooks';
import { Button, ErrorState, Field, Input, InlineError, LoadingBlock, Modal, plainName, Segmented, Tag, Textarea, useToast } from '../ui';
import { studioApi, type AgentDetail, type Suggestion } from './api';
import { appendRule, MAX_INSTRUCTIONS } from './instructions';
import { ReviewChange } from './ReviewChange';

export function ProposalList({ items, showAgent, onReviewed }: { items: Suggestion[]; showAgent?: boolean; onReviewed?: () => void }) {
  const [accept, setAccept] = useState<Suggestion | null>(null);
  const [decline, setDecline] = useState<Suggestion | null>(null);
  if (!items.length) return <p className="border-y border-line py-8 text-center text-[13px] text-faint">{onReviewed ? 'No proposals here. People can suggest a change from My agent.' : 'You haven’t sent any suggestions yet.'}</p>;
  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((s) => (
          <li key={s.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-muted">{showAgent && <><span className="font-medium text-fg">{s.agentName}</span><span className="text-faint">·</span></>}{onReviewed ? plainName(s.person) : 'You'}<span className="text-faint">·</span>{timeAgo(s.createdAt)}</p>
              <p className="mt-1 whitespace-pre-wrap break-words text-[14px] leading-relaxed">{s.text}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
                <Tag tone={s.status === 'accepted' ? 'ok' : 'neutral'}>
                  {s.status === 'accepted' ? 'Accepted' : s.status === 'pending' ? 'Awaiting Owner review' : 'Declined'}
                  {s.version != null && ` in version ${s.version}`}
                </Tag>
                {s.reviewedAt && <span>Reviewed {timeAgo(s.reviewedAt)}</span>}
              </div>
              {s.reviewNote && <p className="mt-1 break-words text-[13px] text-muted">Owner’s note · {s.reviewNote}</p>}
            </div>
            {onReviewed && s.status === 'pending' && <div className="flex shrink-0 gap-2"><Button size="sm" onClick={() => setDecline(s)}>Decline</Button><Button size="sm" variant="primary" onClick={() => setAccept(s)}>Review</Button></div>}
          </li>
        ))}
      </ul>
      {onReviewed && accept && <AcceptProposal suggestion={accept} onClose={() => setAccept(null)} onDone={() => { setAccept(null); onReviewed(); }} />}
      {onReviewed && decline && <DeclineProposal suggestion={decline} onClose={() => setDecline(null)} onDone={() => { setDecline(null); onReviewed(); }} />}
    </>
  );
}

function DeclineProposal({ suggestion, onClose, onDone }: { suggestion: Suggestion; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true); setError(null);
    try { await studioApi.review(suggestion.id, { decision: 'decline', note: note.trim() || undefined }); toast('ok', 'Proposal declined'); onDone(); } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Decline this proposal?" description={`${suggestion.agentName} stays as it is.`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void send()}>Decline</Button></>}>
      <div className="flex flex-col gap-3">
        <Field label="Reason (optional)" hint={`${plainName(suggestion.person)} can see this.`}>{(id) => <Input id={id} data-autofocus value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />}</Field>
        {error && <InlineError>{error}</InlineError>}
      </div>
    </Modal>
  );
}

/** The owner writes the final wording: a proposal never goes into the instructions on its own. */
function AcceptProposal({ suggestion, onClose, onDone }: { suggestion: Suggestion; onClose: () => void; onDone: () => void }) {
  const { data, error, reload } = useAsync(() => studioApi.agent(suggestion.agentId), suggestion.agentId);
  if (!data) return <Modal open onClose={onClose} title={`Improve ${suggestion.agentName}`}>{error ? <ErrorState compact error={error} onRetry={() => void reload()} /> : <LoadingBlock />}</Modal>;
  return <AcceptForm key={data.version} detail={data} suggestion={suggestion} onClose={onClose} onDone={onDone} onStale={() => void reload()} />;
}
function AcceptForm({ detail, suggestion, onClose, onDone, onStale }: { detail: AgentDetail; suggestion: Suggestion; onClose: () => void; onDone: () => void; onStale: () => void }) {
  const toast = useToast();
  const current = detail.config.instructions;
  const [text, setText] = useState(current);
  const [review, setReview] = useState(false);
  const proposed = appendRule(text, suggestion.text);
  if (review) {
    return <ReviewChange title={`Update ${suggestion.agentName}?`} confirmLabel="Accept and save" noteHint="The author can see this note. It also appears in the agent’s history." onClose={() => setReview(false)} onStale={() => { setReview(false); onStale(); }}
      run={({ confirm, note }) => studioApi.review(suggestion.id, { decision: 'accept', version: detail.version, instructions: text, note, confirm })}
      onSaved={(r) => { toast('ok', `${suggestion.agentName} updated to version ${r.version}`); onDone(); }} />;
  }
  return (
    <Modal open wide onClose={onClose} title={`Improve ${suggestion.agentName}`} description="Review the wording for everyone who uses this specialist. Accepting changes only its instructions."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={text.trim() === current.trim()} onClick={() => setReview(true)}>Review change</Button></>}>
      <div className="flex flex-col gap-4">
        <blockquote className="rounded-xl bg-sunken px-3.5 py-3 text-[13.5px] leading-relaxed"><p className="mb-1 text-[12.5px] text-muted">{plainName(suggestion.person)} suggests</p><p className="whitespace-pre-wrap break-words">{suggestion.text}</p></blockquote>
        <Field label="Shared instructions" hint={`${text.length.toLocaleString()} of ${MAX_INSTRUCTIONS.toLocaleString()} characters`}>{(id) => <Textarea id={id} data-autofocus rows={10} maxLength={MAX_INSTRUCTIONS} value={text} onChange={(e) => setText(e.target.value)} />}</Field>
        <div>{proposed === null ? <p className="text-[13px] text-muted">The proposal is already included or would exceed the character limit.</p>
          : <Button size="sm" onClick={() => setText(proposed)}>Add the proposal’s wording</Button>}</div>
      </div>
    </Modal>
  );
}

export function ProposalsInbox({ onReviewed }: { onReviewed: () => void }) {
  const [status, setStatus] = useState<Suggestion['status']>('pending');
  const { data, error, loading, reload } = useAsync(() => studioApi.suggestions({ status }), status);
  return (
    <div>
      <Segmented label="Proposal status" size="sm" className="mb-4" value={status} onChange={setStatus} options={[{ id: 'pending', label: 'To review' }, { id: 'accepted', label: 'Accepted' }, { id: 'declined', label: 'Declined' }]} />
      {error ? <ErrorState compact error={error} onRetry={() => void reload()} /> : loading || !data ? <LoadingBlock /> : <ProposalList items={data.suggestions} showAgent onReviewed={() => { void reload(); onReviewed(); }} />}
    </div>
  );
}
