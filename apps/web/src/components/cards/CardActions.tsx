'use client';
import { useState } from 'react';
import type { AgentId, Card } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { agentName, HANDOFF_TARGETS } from '@/lib/format';
import { useApp } from '../AppProvider';
import { Button, Field, InlineError, Input, Modal, Segmented, Select, Textarea, useToast } from '../ui';
import { Icon } from '../icons';

const TERMINAL = ['done', 'failed', 'cancelled'];
type App = ReturnType<typeof useApp>;

/** A human step (creative chain etc.) this signed-in person can complete: "yours to do". */
export function canComplete(card: Card, app: App): boolean {
  if (card.kind !== 'human_task' || TERMINAL.includes(card.status)) return false;
  return !app.session.viewingAs && app.agentById(card.agentId)?.myLevel === 2 &&
    (!card.clientId || app.session.clientIds.includes(card.clientId));
}
export function canManageFollowUp(card: Card, app: App): boolean {
  if (card.kind !== 'follow_up' || TERMINAL.includes(card.status)) return false;
  const u = app.session.user;
  if (app.session.viewingAs || app.agentById('account_success')?.myLevel !== 2) return false;
  if (u.canKillSwitch || u.role === 'ops_manager') return true;
  return u.role === 'account_manager' && !!card.clientId && app.session.clientIds.includes(card.clientId);
}
export function canCancel(card: Card, app: App): boolean {
  return !app.session.viewingAs && app.session.user.canAdmin && !TERMINAL.includes(card.status);
}

/** Buttons for the actions the signed-in person may take on a card. onChanged receives the updated card. */
export function CardActions({ card, onChanged, size = 'sm', withCancel = false }: { card: Card; onChanged: (c: Card) => void; size?: 'sm' | 'md'; withCancel?: boolean }) {
  const app = useApp();
  const toast = useToast();
  const [modal, setModal] = useState<'complete' | 'outcome' | 'cancel' | null>(null);
  const [busy, setBusy] = useState(false);
  const complete = canComplete(card, app);
  const follow = canManageFollowUp(card, app);
  const cancel = withCancel && canCancel(card, app);
  const runNowOk = follow && card.notBefore && new Date(card.notBefore).getTime() > Date.now();
  if (!complete && !follow && !cancel) return null;

  const runNow = async () => {
    setBusy(true);
    try { onChanged(await api.runNow(card.id)); toast('ok', 'Follow-up queued to run now'); } catch (e) { toast('danger', errorMessage(e)); }
    setBusy(false);
  };
  const doCancel = async () => {
    setBusy(true);
    try { onChanged(await api.cancelCard(card.id)); toast('ok', 'Card cancelled'); setModal(null); } catch (e) { toast('danger', errorMessage(e)); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      {complete && <Button size={size} variant="primary" onClick={() => setModal('complete')}><Icon name="check" size={13} />Complete</Button>}
      {runNowOk && <Button size={size} busy={busy} onClick={() => void runNow()}><Icon name="play" size={12} />Run now</Button>}
      {follow && <Button size={size} onClick={() => setModal('outcome')}>Record outcome</Button>}
      {cancel && <Button size={size} variant="ghost" onClick={() => setModal('cancel')}>Cancel card</Button>}
      <CompleteModal card={card} open={modal === 'complete'} onClose={() => setModal(null)} onDone={(c) => { setModal(null); onChanged(c); }} />
      <OutcomeModal card={card} open={modal === 'outcome'} onClose={() => setModal(null)} onDone={(c) => { setModal(null); onChanged(c); }} />
      <Modal open={modal === 'cancel'} onClose={() => setModal(null)} title="Cancel this card?"
        description={<>“{card.title}” stops here. Sub-cards that already started keep their own state. This is recorded in the audit log.</>}
        footer={<><Button onClick={() => setModal(null)}>Keep it</Button><Button variant="danger" busy={busy} onClick={() => void doCancel()}>Cancel card</Button></>} />
    </div>
  );
}

function CompleteModal({ card, open, onClose, onDone }: { card: Card; open: boolean; onClose: () => void; onDone: (c: Card) => void }) {
  const toast = useToast();
  const targets = HANDOFF_TARGETS[card.agentId] ?? [];
  const [note, setNote] = useState('');
  const [handoff, setHandoff] = useState<AgentId | ''>('');
  const [assets, setAssets] = useState<{ label: string; url: string }[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!note.trim()) { setErr('Write a short note about what you did.'); return; }
    const bad = assets.find((a) => a.url && !/^https?:\/\//i.test(a.url));
    if (bad) { setErr(`“${bad.url}” is not a link. Use http:// or https://.`); return; }
    setBusy(true); setErr(null);
    try {
      const c = await api.completeCard(card.id, { note: note.trim(), assets: assets.filter((a) => a.url.trim()).map((a) => ({ label: a.label.trim() || a.url.trim(), url: a.url.trim() })), ...(handoff ? { handoffTo: handoff } : {}) });
      toast('ok', handoff ? `Completed and handed to ${agentName(handoff)}` : 'Task completed');
      setNote(''); setAssets([]); setHandoff('');
      onDone(c);
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} title="Complete this step" wide
      description={<>{card.title}. Assigned to {agentName(card.agentId)}{card.clientName ? ` for ${card.clientName}` : ''}, acting for {card.actingUserName}.</>}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void submit()}>Complete</Button></>}>
      <div className="flex flex-col gap-4">
        {err && <InlineError>{err}</InlineError>}
        <Field label="What was done">{(id) => <Textarea id={id} data-autofocus rows={4} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you did, and anything the next step needs." />}</Field>
        <div className="flex flex-col gap-2">
          <span className="text-[13px] font-medium">Links to assets <span className="font-normal text-muted">(optional)</span></span>
          {assets.map((a, i) => (
            <div key={i} className="flex gap-1.5">
              <Input aria-label="Asset label" placeholder="Label" value={a.label} onChange={(e) => setAssets((s) => s.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} className="!w-32 shrink-0" />
              <Input aria-label="Asset URL" placeholder="https://" value={a.url} onChange={(e) => setAssets((s) => s.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
              <Button variant="ghost" aria-label="Remove asset" onClick={() => setAssets((s) => s.filter((_, j) => j !== i))}><Icon name="x" size={14} /></Button>
            </div>
          ))}
          {assets.length < 8 && <Button size="sm" variant="ghost" className="self-start !px-1.5" onClick={() => setAssets((s) => [...s, { label: '', url: '' }])}><Icon name="plus" size={13} />Add a link</Button>}
        </div>
        <Field label="Hand off to" hint={targets.length ? 'Optional. The next card keeps the same client and acting person.' : 'This step has no handoff target.'}>
          {(id) => (
            <Select id={id} value={handoff} disabled={!targets.length} onChange={(e) => setHandoff(e.target.value as AgentId | '')}>
              <option value="">No handoff, just finish</option>
              {targets.map((t) => <option key={t} value={t}>{agentName(t)}</option>)}
            </Select>
          )}
        </Field>
      </div>
    </Modal>
  );
}

type Verdict = 'helped' | 'not_helping' | 'inconclusive_no_data';
function OutcomeModal({ card, open, onClose, onDone }: { card: Card; open: boolean; onClose: () => void; onDone: (c: Card) => void }) {
  const toast = useToast();
  const [verdict, setVerdict] = useState<Verdict>('inconclusive_no_data');
  const [evidence, setEvidence] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!evidence.trim()) { setErr('Add the evidence you based this on.'); return; }
    setBusy(true); setErr(null);
    try { const c = await api.followUpOutcome(card.id, { verdict, evidence: evidence.trim() }); toast('ok', 'Outcome recorded'); setEvidence(''); onDone(c); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} title="Record the outcome"
      description={<>{card.title}. “Helped” asks the Client Liaison to tell the client. “Not helping” opens an Account Analyst card.</>}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" busy={busy} onClick={() => void submit()}>Record</Button></>}>
      <div className="flex flex-col gap-4">
        {err && <InlineError>{err}</InlineError>}
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Outcome</span>
          <Segmented label="Outcome" value={verdict} onChange={setVerdict} className="w-full"
            options={[{ id: 'helped', label: 'Helped' }, { id: 'not_helping', label: 'Not helping' }, { id: 'inconclusive_no_data', label: 'No new data' }]} />
        </div>
        <Field label="Evidence">{(id) => <Textarea id={id} data-autofocus rows={4} maxLength={1500} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="Numbers or observations after the change." />}</Field>
      </div>
    </Modal>
  );
}
