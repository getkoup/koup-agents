'use client';
import { useId, useMemo, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { Button, Checkbox, ErrorState, Field, InlineError, Input, LoadingBlock, Notice, Segmented, Select, Tag } from '../ui';
import { Icon } from '../icons';
import { briefsApi, type Brief, type BriefDays, type BriefSettings, type Recipient } from './api';
import { DAYS_LABEL, isTime, localZone, scheduleText, zoneOptions } from './format';

/** Values suggested by a link, for example from chat. `client` may be an id, a name or a roster number. */
export interface Prefill { client?: string; days?: BriefDays; time?: string; timezone?: string }

interface Props { brief?: Brief; prefill?: Prefill; onSaved: (b: Brief) => void; onCancel: () => void }

export function ScheduleForm(props: Props) {
  const options = useAsync(() => briefsApi.options(), 'options');
  if (options.error) return <ErrorState error={options.error} onRetry={() => void options.reload()} compact />;
  if (!options.data) return <LoadingBlock rows={6} className="py-4" />;
  return <Form {...props} recipients={options.data.recipients} />;
}

function Form({ brief, prefill, onSaved, onCancel, recipients }: Props & { recipients: Recipient[] }) {
  const { session, clients } = useApp();
  const titleId = useId();
  const [recipientId, setRecipientId] = useState(brief?.recipient.id ?? session.user.id);
  const recipient = recipients.find((r) => r.id === recipientId);
  const match = (r: Recipient | undefined): string => {
    const want = prefill?.client?.trim().toLowerCase();
    if (!want) return '';
    const ordinal = clients.find((c) => `#${c.ordinal}` === want || String(c.ordinal) === want)?.id;
    return r?.clients.find((c) => c.id === want || c.name.toLowerCase() === want || c.id === ordinal)?.id ?? '';
  };
  const [clientId, setClientId] = useState(() => brief?.client.id ?? match(recipient));
  const [s, setS] = useState<BriefSettings>(() => brief
    ? { days: brief.days, time: brief.time, timezone: brief.timezone, periodDays: brief.periodDays, includeMeta: brief.includeMeta, includeSales: brief.includeSales }
    : { days: prefill?.days ?? 'weekdays', time: prefill?.time ?? '08:00', timezone: prefill?.timezone ?? localZone(), periodDays: 7, includeMeta: true, includeSales: true });
  const patch = (p: Partial<BriefSettings>) => setS((v) => ({ ...v, ...p }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const zones = useMemo(() => zoneOptions(s.timezone), [s.timezone]);

  const client = recipient?.clients.find((c) => c.id === clientId);
  const self = recipientId === session.user.id;
  const who = self ? 'You' : recipient?.name ?? 'This person';
  const ready = !!client && !!recipient?.analyst && isTime(s.time);

  const pickRecipient = (id: string) => {
    const next = recipients.find((r) => r.id === id);
    setRecipientId(id);
    setClientId((c) => (next?.clients.some((x) => x.id === c) ? c : ''));
  };
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true); setError(null);
    try {
      onSaved(brief ? await briefsApi.update(brief.id, s) : await briefsApi.create({ ...s, clientId, ...(self ? {} : { recipientId }) }));
    } catch (e) { setError(e); setBusy(false); }
  };

  return (
    <form aria-labelledby={titleId} className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div>
        <h2 id={titleId} className="font-display text-[24px] leading-tight">{brief ? `Edit the ${brief.client.name} brief` : 'New client brief'}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-muted">A private report, saved in Koup Agents on a schedule. Nothing is emailed or sent to the client.</p>
      </div>

      {!brief && recipients.length > 1 && (
        <Field label="For" hint={self ? undefined : `Runs with ${recipient?.name}'s access. Only ${recipient?.name} can open the reports.`}>
          {(id) => <Select id={id} value={recipientId} onChange={(e) => pickRecipient(e.target.value)}>
            {recipients.map((r) => <option key={r.id} value={r.id}>{r.me ? `${r.name} (you)` : r.name}</option>)}
          </Select>}
        </Field>
      )}
      {recipient && !recipient.analyst && <Notice tone="lock" title={`${who} cannot receive briefs yet`}>Briefs need access to the Account Analyst. Ask an admin.</Notice>}

      {!brief && (
        <Field label="Client" hint={prefill?.client && !clientId ? 'The client from your message is not in this list. Choose one.' : undefined}>
          {(id) => <Select id={id} value={clientId} onChange={(e) => setClientId(e.target.value)} required>
            <option value="" disabled>{recipient?.clients.length ? 'Choose a client' : 'No clients assigned'}</option>
            {recipient?.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>}
        </Field>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Repeat</span>
        <Segmented label="Repeat" value={s.days} onChange={(days) => patch({ days })} options={(Object.keys(DAYS_LABEL) as BriefDays[]).map((id) => ({ id, label: DAYS_LABEL[id] }))} />
      </div>
      <div className="grid grid-cols-1 gap-5 @sm:grid-cols-[130px_1fr]">
        <Field label="Time">{(id) => <Input id={id} type="time" required value={s.time} onChange={(e) => patch({ time: e.target.value.slice(0, 5) })} />}</Field>
        <Field label="Time zone">{(id) => <Select id={id} value={s.timezone} onChange={(e) => patch({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</Select>}</Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Compare</span>
        <Segmented label="Compare" value={String(s.periodDays)} onChange={(v) => patch({ periodDays: v === '14' ? 14 : 7 })}
          options={[{ id: '7', label: '7 days with the 7 before' }, { id: '14', label: '14 with the 14 before' }]} className="max-w-full" size="sm" />
      </div>

      <fieldset className="flex flex-col">
        <legend className="mb-1 text-[13px] font-medium">Included</legend>
        <Evidence title="Bookings" by="Account Analyst" checked required />
        <Evidence title="Ad spend" by="Meta Manager" checked={s.includeMeta} allowed={recipient?.meta} who={who} onChange={(v) => patch({ includeMeta: v })} />
        <Evidence title="Response times" by="Sales Manager" checked={s.includeSales} allowed={recipient?.sales} who={who} onChange={(v) => patch({ includeSales: v })} />
      </fieldset>

      {client && isTime(s.time) && (
        <div className="rounded-xl bg-sunken/70 px-3.5 py-3 text-[13px] leading-relaxed">
          <p className="font-medium">{client.name}. {scheduleText(s)}.</p>
          <p className="text-muted">Every run checks {self ? 'your' : `${recipient?.name}'s`} current access. If access to the client or the Account Analyst is removed, the schedule pauses until someone resumes it.</p>
        </div>
      )}
      {error != null && <InlineError>{errorMessage(error)}</InlineError>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!ready}>{brief ? 'Save changes' : 'Start schedule'}</Button>
      </div>
    </form>
  );
}

function Evidence({ title, by, checked, required, allowed = true, who, onChange }: { title: string; by: string; checked: boolean; required?: boolean; allowed?: boolean; who?: string; onChange?: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
      {required
        ? <span className="flex items-start gap-2.5 text-[13.5px]"><Icon name="check" size={16} className="mt-[2px] text-muted" /><span>{title}<span className="block text-[12.5px] text-muted">{by}</span></span></span>
        : <Checkbox checked={checked && allowed} disabled={!allowed} onChange={(v) => onChange?.(v)} label={title}
            description={allowed ? by : `${who} ${who === 'You' ? 'need' : 'needs'} access to the ${by}`} />}
      {required ? <Tag>Always</Tag> : !allowed ? <Tag tone="lock"><Icon name="lock" size={11} />No access</Tag> : null}
    </div>
  );
}
