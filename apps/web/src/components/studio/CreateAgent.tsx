'use client';
import Link from 'next/link';
import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { Button, Checkbox, cx, Field, InlineError, Input, Modal, Notice } from '../ui';
import { Icon } from '../icons';
import { studioApi, type AgentOption, type Template, type ToolInfo } from './api';
import { AgentMark } from './parts';
import { promptEditorHref } from './SharedInstructions';

export const toggled = (list: string[], id: string, on: boolean) => (on ? [...list.filter((x) => x !== id), id] : list.filter((x) => x !== id));

export function ReceiverList({ options, value, onChange, disabled }: { options: AgentOption[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  if (!options.length) return <p className="text-[13px] text-muted">No agent can receive work from here.</p>;
  return (
    <div className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
      {options.map((o) => <Checkbox key={o.id} checked={value.includes(o.id)} disabled={disabled} onChange={(on) => onChange(toggled(value, o.id, on))} label={o.name} description={!o.enabled ? 'Off' : o.kind === 'human' ? 'Person' : undefined} />)}
    </div>
  );
}

export function CreateAgent({ templates, onClose, onCreated }: { templates: Template[]; onClose: () => void; onCreated: (id: string, name: string) => void }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tools, setTools] = useState<string[]>([]);
  const [handoffs, setHandoffs] = useState<string[]>([]);
  const [approved, setApproved] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const template = templates.find((t) => t.id === templateId);
  const choose = (id: string) => { if (id === templateId) return; setTemplateId(id); setTools([]); setHandoffs([]); setApproved(false); };
  const setSkills = (v: string[]) => { setTools(v); setApproved(false); if (!v.includes('handoff')) setHandoffs([]); };
  const nameError = name.trim().length < 3 ? 'Use at least 3 characters.' : null;
  const descriptionError = description.trim().length < 10 ? 'Describe the job in at least 10 characters.' : null;

  const next = () => { setTried(true); if (!nameError && !descriptionError && template) { setStep(2); setError(null); } };
  const create = async () => {
    setBusy(true); setError(null);
    try {
      const { id } = await studioApi.create({ templateId, name: name.trim(), description: description.trim(), instructions: '', tools, handoffs, toolsApproved: true });
      onCreated(id, name.trim());
    } catch (e) { setError(errorMessage(e)); setBusy(false); }
  };

  return (
    <Modal open wide onClose={onClose} title={step === 1 ? 'Create a specialist' : `Skills for ${name.trim()}`}
      description={step === 1 ? 'Start from a specialist that already works safely, then give it its own job.' : `Choose from the skills ${template?.name} may use. Nothing is on until you pick it.`}
      footer={step === 1
        ? <><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={next} disabled={!template}>Choose skills</Button></>
        : <><Button onClick={() => setStep(1)} disabled={busy}>Back</Button><Button variant="primary" busy={busy} disabled={!approved} onClick={() => void create()}>Create agent</Button></>}>
      {step === 1 ? (
        <div className="flex flex-col gap-4">
          {!templates.length && <Notice icon="lock">Every specialist that can be copied is off. Turn one on first.</Notice>}
          <fieldset><legend className="mb-1.5 text-[13px] font-medium">Start from</legend>
            <div className="flex flex-col gap-2">
              {templates.map((t) => (
                <label key={t.id} className={cx('flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/40', t.id === templateId ? 'border-fg bg-surface' : 'border-line hover:bg-hover')}>
                  <input type="radio" name="template" value={t.id} checked={t.id === templateId} onChange={() => choose(t.id)} className="sr-only" />
                  <AgentMark agent={{ id: t.id, kind: 'ai', custom: false, enabled: true }} size={30} />
                  <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-medium">{t.name}</span><span className="block text-[12.5px] leading-snug text-muted">{t.description}</span></span>
                  {t.id === templateId && <Icon name="check" size={15} className="mt-0.5 shrink-0" />}
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Name" error={tried ? nameError : null}>{(id) => <Input id={id} data-autofocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Retention Analyst" />}</Field>
          <Field label="What it does" error={tried ? descriptionError : null} hint="People see this when they choose an agent.">{(id) => <Input id={id} value={description} maxLength={240} onChange={(e) => setDescription(e.target.value)} placeholder="Finds past customers worth contacting again." />}</Field>
          <p className="text-[12.5px] leading-relaxed text-muted">After you create it, write its instructions in <Link href={promptEditorHref()} className="text-fg underline decoration-line-strong underline-offset-4">Prompts</Link>. Until then it follows the shared prompt.</p>
        </div>
      ) : template && (
        <div className="flex flex-col gap-5">
          <section>
            <div className="mb-2.5 flex items-center justify-between gap-2"><h3 className="text-[13px] font-medium">Skills</h3>
              <Button size="sm" variant="ghost" onClick={() => setSkills(tools.length === template.toolChoices.length ? [] : template.toolChoices.map((t) => t.tool))}>{tools.length === template.toolChoices.length ? 'Clear all' : 'Select all'}</Button></div>
            <div className="flex flex-col gap-2.5">{template.toolChoices.map((t: ToolInfo) => <Checkbox key={t.tool} checked={tools.includes(t.tool)} onChange={(on) => setSkills(toggled(tools, t.tool, on))} label={t.label} description={t.description} />)}</div>
            <p className="mt-3 text-[12.5px] text-muted">Always included: {template.coreTools.map((t) => t.label.toLowerCase()).join(', ')}.</p>
          </section>
          {tools.includes('handoff') && <section><h3 className="mb-2.5 text-[13px] font-medium">Can hand work to</h3><ReceiverList options={template.handoffChoices} value={handoffs} onChange={setHandoffs} /></section>}
          <Notice icon="lock">It cannot change ads, approve work, review safety or message clients by itself.</Notice>
          <Checkbox checked={approved} onChange={setApproved} label={tools.length ? `I approve ${tools.length === 1 ? 'this skill' : `these ${tools.length} skills`} for ${name.trim()}` : `I approve creating ${name.trim()} with no extra skills`} description="Only you can use it until you give people access." />
          {error && <InlineError>{error}</InlineError>}
        </div>
      )}
    </Modal>
  );
}
