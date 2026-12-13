import { useId, type ReactNode } from 'react';
import { Markdown } from '../Markdown';
import { Button, Field, Notice, Segmented, Textarea } from '../ui';
import type { CoachingTab, Lesson, ReviewDraft, ReviewSource } from './coachingDraft';

// An example is only a hint. It never becomes a draft until explicitly chosen.
function exampleFor(question: string, preview: string) {
  const bookings = /\b(?:bookings?|appointments?|cancellations?)\b/i;
  const leads = /\b(?:leads|lead (?:source|count|quality|form)s?)\b/i;
  const topic = bookings.test(question) || leads.test(question) ? question : preview;
  if (leads.test(topic)) return { label:'Separate DM leads', text:'Always show DM leads separately.' };
  if (bookings.test(topic)) return { label:'Separate cancellations', text:'Show new bookings and cancellations separately.' };
  return { label:null, text:'Start with the main result, then explain how you got it.' };
}

type Fields = {
  preview: string; question?: string; client?: string; busy: boolean;
  tab: CoachingTab; choose: (tab: CoachingTab) => void;
  correction: string; onChange: (text: string) => void;
  review?: ReactNode;
};

export function CoachingFields({ preview, question, client, busy, tab, choose, correction, onChange, review }: Fields) {
  const example = exampleFor(question ?? '', preview);
  return <>
    <blockquote className="max-h-24 min-w-0 overflow-auto border-l-2 border-line-strong pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
      <Markdown text={preview} artifact="minimized" />
    </blockquote>
    <Segmented size="sm" label="Correction scope" value={tab} onChange={choose}
      className="w-full max-w-full flex-wrap [&>button]:h-auto [&>button]:min-h-8 [&>button]:whitespace-normal"
      options={[{id:'chat',label:'Just this chat'},{id:'personal',label:'Private'},{id:'team',label:'Team review'}]} />
    {tab === 'chat' && <>
      {review}
      <Field label={review ? 'Correct this answer again (optional)' : 'What should change?'} hint={`A new answer will appear in this chat for ${client || 'the original scope'}. Nothing is saved for other chats or sent to the team.`}>
        {id => <Textarea id={id} data-autofocus disabled={busy} rows={3} maxLength={1000}
          placeholder={example.text} value={correction} onChange={e => onChange(e.target.value)} />}
      </Field>
      {!correction && example.label && <Button size="sm" disabled={busy} onClick={() => onChange(example.text)}>
        {example.label}
      </Button>}
    </>}
  </>;
}

export function CoachingDismiss({ submitted, busy, onDismiss }: {
  submitted: boolean; busy: boolean; onDismiss: () => void;
}) {
  return <Button className="w-full sm:w-auto" type="button" disabled={busy} onClick={onDismiss}>
    {submitted ? 'Done' : 'Cancel'}
  </Button>;
}

type Review = {
  lesson: Lesson; draft: ReviewDraft; client?: string; busy: boolean; blocked?: string;
  kept: { personal: boolean; team: boolean };
  onChoose: (source: ReviewSource) => void; onEdit: (text: string) => void; onUse: (tab: 'personal' | 'team') => void;
};

// Everything here is plain text. The suggestion is never used until chosen,
// and nothing is saved until the user confirms in the private or team editor.
export function ReviewFields({ lesson, draft, client, busy, blocked, kept, onChoose, onEdit, onUse }: Review) {
  const name = useId();
  const ready = !!draft.source && !!draft.text.trim() && !blocked && !busy;
  const option = (source: ReviewSource, label: string, text: string, note?: string) => (
    <label className="flex min-w-0 cursor-pointer items-start gap-2.5 rounded-lg border border-line p-3 has-[:checked]:border-accent-line has-[:checked]:bg-accent-soft/40">
      <input type="radio" name={name} value={source} data-autofocus={source === 'correction' || undefined} className="mt-1 shrink-0" checked={draft.source === source}
        disabled={busy || !!blocked} onChange={() => onChoose(source)} />
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-medium">{label}</span>
        {note && <span className="block text-[12px] text-muted">{note}</span>}
        <span className="mt-1 block whitespace-pre-wrap text-[13px] [overflow-wrap:anywhere]">{text}</span>
      </span>
    </label>
  );
  return <section aria-label="Review for next time" className="min-w-0 space-y-3 rounded-xl border border-line p-3 sm:p-4">
    <div>
      <h3 className="text-[14px] font-medium">Review for next time</h3>
      <p className="text-[12.5px] text-muted">This answer was revised from your correction. Nothing is saved unless you choose to.</p>
    </div>
    <fieldset className="min-w-0 space-y-2">
      <legend className="sr-only">Wording to start from</legend>
      {option('correction', 'Your correction', lesson.correction)}
      {lesson.proposal && option('proposal', 'Suggested wording', lesson.proposal, 'Generated, not checked. Use it only if it says what you meant.')}
    </fieldset>
    {blocked ? <Notice>{blocked}</Notice> : draft.source && <Field label="Wording for next time"
      hint={`Private applies to your own chats${client ? ' for ' + client + ' or all clients' : ''}. Team review sends a proposal with your name to the Owner, who decides.`}>
      {id => <Textarea id={id} disabled={busy} rows={3} maxLength={1000} value={draft.text} onChange={e => onEdit(e.target.value)} />}
    </Field>}
    {!blocked && <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!ready} onClick={() => onUse('personal')}>Review private preference</Button>
      <Button size="sm" disabled={!ready} onClick={() => onUse('team')}>Prepare team proposal</Button>
    </div>}
    {!blocked && (kept.personal || kept.team) && <p className="text-[12px] text-muted">
      Your earlier {kept.personal && kept.team ? 'private and team drafts are' : kept.personal ? 'private draft is' : 'team draft is'} kept as written.
    </p>}
  </section>;
}
