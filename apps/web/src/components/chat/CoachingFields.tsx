import { Markdown } from '../Markdown';
import { Button, Field, Segmented, Textarea } from '../ui';
import type { CoachingTab } from './coachingDraft';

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
};

export function CoachingFields({ preview, question, client, busy, tab, choose, correction, onChange }: Fields) {
  const example = exampleFor(question ?? '', preview);
  return <>
    <blockquote className="max-h-24 min-w-0 overflow-auto border-l-2 border-line-strong pl-3 text-[13px] text-muted [overflow-wrap:anywhere]">
      <Markdown text={preview} artifact="minimized" />
    </blockquote>
    <Segmented size="sm" label="Correction scope" value={tab} onChange={choose}
      className="w-full max-w-full flex-wrap [&>button]:h-auto [&>button]:min-h-8 [&>button]:whitespace-normal"
      options={[{id:'chat',label:'Just this chat'},{id:'personal',label:'Private'},{id:'team',label:'Team review'}]} />
    {tab === 'chat' && <>
      <Field label="What should change?" hint={`A new answer will appear in this chat for ${client || 'the original scope'}. Nothing is saved for other chats or sent to the team.`}>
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
