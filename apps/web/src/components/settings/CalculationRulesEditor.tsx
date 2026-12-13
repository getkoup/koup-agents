'use client';
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react';
import type {
  CalculationExample, CalculationHistory, CalculationList, CalculationPreview, CalculationProposal, CalculationResult, Client, EffectiveCalculation,
} from '@koup-agents/contracts';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Checkbox, cx, Input, Modal, Notice, Select, Skeleton, Tag } from '../ui';
import {
  BOOKING_STATUSES, buildRule, CALCULATION_LABELS, CALCULATION_SOURCES, calculationName, calculationRole, changeSummary, CURRENCIES, describeEffective,
  describeRule, EMPTY_FIELDS, fieldsFrom, formatValue, headOf, INPUT_LABEL, LIMITS, listItems, localExample, METRIC_HELP, metricKind, METRICS,
  ownItems, parseCalculationRule, pendingOf, PRESETS, proposalBody, readCalculationRequest, revisionNote, sameRule, scopeEffect, scopeParam, selection, SOURCE_LABEL,
  STATUS_LABEL, STATUS_TEXT, type CalculationRole, type CalculationScope, type RequestSuggestion, type RuleFields,
} from './calculationRules';
import { calcReducer, canConfirm, currentDraft, draftProblem, initialCalc, nameKey, selected, type CalcState } from './calculationState';

type OwnerApi = Pick<typeof api, 'calculationRules' | 'calculationHistory' | 'previewCalculation' | 'publishCalculation' | 'declineCalculation'>;
type MemberApi = Pick<typeof api, 'proposeCalculation'>;

/** Shared editor for chat and Settings. The Owner manages. Other active team
 * members propose. Renders nothing, and fetches nothing, for anyone else or
 * while viewing as someone. */
export function CalculationRulesEditor({ request }: { request?: string }) {
  const { session, clients } = useApp();
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  const role = calculationRole(session);
  if (!role) return null;
  const accessKey = [role, session.user.id, ...permitted.map(c => c.id).sort()].join(':');
  return role === 'owner'
    ? <OwnerCalculations key={accessKey} userId={session.user.id} clients={permitted} request={request} client={api} />
    : <ProposeCalculation key={accessKey} userId={session.user.id} clients={permitted} request={request} client={api} />;
}

/** Closing drops the editor's copy and leaves the composer's local draft alone. */
export function CalculationDialog({ request, role, onClose }: { request: string | null; role: CalculationRole | null; onClose: () => void }) {
  return (
    <Modal wide open={request !== null && role !== null} onClose={onClose} title={role === 'owner' ? 'Named calculation' : 'Propose a calculation'}
      description="Your original note stays in the local chat draft. This editor never sends the note. Only the name, scope and fixed measure you choose are shared.">
      {request !== null && <CalculationRulesEditor request={request || undefined} />}
    </Modal>
  );
}

/* ------------------------------------------------------------------ Shared pieces */

export function CalculationAbout({ role }: { role: CalculationRole }) {
  return (
    <section aria-label="How named calculations are used" className="min-w-0 rounded-xl border border-line px-3.5 py-3 text-[13px] leading-relaxed">
      <p><span className="font-medium">What it does</span> · Saves a name for one fixed measure, such as cost per booking counting only confirmed and showed bookings. {role === 'owner' ? 'You publish each version after a signed synthetic before and after.' : 'The Owner reviews your proposal. Nothing changes until they publish it.'}</p>
      <ul className="mt-1.5 list-disc pl-5 text-[12.5px] text-muted">
        <li>To use it, select the client in chat and ask Mira by name, for example “Show our cost per booking for Mango last week.” Mira reads only the published version that applies to that client and states its name, scope and version.</li>
        <li>Official measures stay as they are. A named calculation is shown next to them, never instead of them, and never changes past reports. Ask again to use a newer version.</li>
        <li>A client version replaces the agency one for that client only. Resetting a client returns it to the agency version.</li>
        <li>Missing data shows no value, never zero. A zero denominator shows no value. Missing booking prices give a partial value and are listed.</li>
        <li>Names use letters and spaces, up to {LIMITS.name} characters. Up to {LIMITS.scope} calculations in each scope. History shows the latest {LIMITS.history} versions.</li>
      </ul>
    </section>
  );
}

export function RequestCard({ text, suggestion, ready, onUse, scopeChosen, onScope }: {
  text: string; suggestion: RequestSuggestion; ready: boolean; onUse: () => void; scopeChosen: CalculationScope | undefined; onScope: (c: Client) => void;
}) {
  const one = suggestion.clients.length === 1 ? suggestion.clients[0] : null;
  return (
    <section aria-label="Your note" className="min-w-0 rounded-xl border border-line bg-sunken/60 px-3.5 py-3">
      <p className="text-[12px] font-medium text-muted">Your note stays in this browser’s chat draft</p>
      <blockquote className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{text}</blockquote>
      {suggestion.clients.length > 1 && <p className="mt-2 text-[12.5px] text-warn">The note names more than one client. Choose one client or the agency below.</p>}
      {one && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-muted">Mentions</span><Tag>#{one.ordinal} · {one.name}</Tag>
          {scopeChosen === one.id ? <span className="text-muted">Applies to this client only.</span>
            : <Button size="sm" variant="ghost" onClick={() => onScope(one)}>Apply to {one.name} only</Button>}
        </div>
      )}
      {suggestion.status === 'suggested' ? (
        <div className="mt-2.5 flex flex-col gap-2">
          <p className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted">Suggested:
            {suggestion.labels.map(l => <Tag key={l} tone="accent">{l}</Tag>)}
            {suggestion.name && <span>named <Tag tone="accent">{suggestion.name}</Tag></span>}
          </p>
          {suggestion.othersUnchanged && <p className="text-[12.5px] text-muted">You asked to keep other clients unchanged. Choose that one client below, not the agency.</p>}
          {suggestion.othersUnchanged && scopeChosen === null && <p className="text-[12.5px] text-warn">The agency is selected. That would change every client without its own version.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!ready} onClick={onUse}>Use these choices</Button>
            {!ready && <span className="text-[12px] text-muted">Choose where this applies first.</span>}
          </div>
        </div>
      ) : (
        <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-warn"><Icon name="info" size={14} className="mt-[2px] shrink-0" />Needs manual choices. {suggestion.reason}</p>
      )}
    </section>
  );
}

export function ScopePicker({ clients, scope, onChange, disabled }: { clients: Client[]; scope: CalculationScope | undefined; onChange: (s: CalculationScope) => void; disabled?: boolean }) {
  const id = useId();
  const client = clients.find(c => c.id === scope);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Applies to</label>
      <Select id={id} disabled={disabled} aria-describedby={id + '-effect'} value={scope === undefined ? '' : scope ?? 'agency'}
        onChange={e => { const v = e.target.value; if (v) onChange(v === 'agency' ? null : v); }}>
        <option value="" disabled>Choose agency or one client</option>
        <option value="agency">Agency · every client without its own version</option>
        {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name} only</option>)}
      </Select>
      <p id={id + '-effect'} className="text-[12px] text-muted">
        {scope === undefined ? 'Nothing is read or changed until you choose.' : `${scopeEffect(scope, client)} Changing this clears the editor.`}
      </p>
    </div>
  );
}

export function Presets({ disabled, onPick }: { disabled?: boolean; onPick: (fields: RuleFields, name: string) => void }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Start from a preset">
      <span className="text-[12.5px] text-muted">Start from</span>
      {PRESETS.map(p => (
        <Button key={p.id} size="sm" variant="ghost" disabled={disabled} onClick={() => onPick(fieldsFrom(p.rule), p.name)}>{p.label}</Button>
      ))}
    </div>
  );
}

export function NameField({ value, canonical, loaded, busy, disabled, onChange, onOpen }: {
  value: string; canonical: string | null; loaded?: boolean; busy?: boolean; disabled?: boolean; onChange: (v: string) => void; onOpen?: () => void;
}) {
  const id = useId();
  const hint = id + '-hint';
  const bad = !!value.trim() && !canonical;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Name</label>
      <div className="flex min-w-0 gap-2">
        <Input id={id} value={value} disabled={disabled} aria-describedby={hint} aria-invalid={bad} autoComplete="off" spellCheck={false} maxLength={LIMITS.name}
          placeholder="our cost per booking" className="min-w-0 flex-1" onChange={e => onChange(e.target.value)}
          onKeyDown={e => { if (onOpen && e.key === 'Enter' && canonical && !loaded) { e.preventDefault(); onOpen(); } }} />
        {onOpen && <Button disabled={disabled || !canonical || loaded} busy={busy} onClick={onOpen}>Open</Button>}
      </div>
      <p id={hint} className={cx('text-[12.5px] [overflow-wrap:anywhere]', bad ? 'text-warn' : 'text-muted')}>
        {!value.trim() ? 'A short local label people can ask Mira for. It is not an official measure.'
          : bad ? `Use 2 to ${LIMITS.name} letters and spaces. Words like official, qualified, verified, system or key aren’t allowed.`
            : onOpen && !loaded ? `Saved as “${canonical}”. Open it to see its versions before you review a change.`
              : `Saved as “${canonical}”.`}
      </p>
    </div>
  );
}

export function RuleFieldsEditor({ fields, disabled, onChange }: { fields: RuleFields; disabled?: boolean; onChange: (f: RuleFields) => void }) {
  const id = useId();
  const kind = fields.metric ? metricKind(fields.metric) : null;
  const help = fields.metric ? METRIC_HELP[fields.metric] : null;
  const built = buildRule(fields);
  const toggle = <T extends string>(list: T[], v: T, on: boolean, order: readonly T[]) => order.filter(x => x === v ? on : list.includes(x));
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-line p-3.5">
      <legend className="px-1 text-[13px] font-medium">Measure</legend>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className="text-[12.5px] text-muted">Fixed measure</label>
        <Select id={id} value={fields.metric} aria-describedby={help ? id + '-help' : undefined}
          onChange={e => onChange({ ...fields, metric: e.target.value as RuleFields['metric'] })}>
          <option value="" disabled>Choose one of {METRICS.length} measures</option>
          {METRICS.map(m => <option key={m} value={m}>{CALCULATION_LABELS[m]}</option>)}
        </Select>
        {help && (
          <div id={id + '-help'} className="text-[12.5px] leading-snug text-muted">
            <p>{help.about}</p>
            <p><span className="font-medium text-fg">Unit</span> · {help.unit}. <span className="font-medium text-fg">Attribution</span> · {help.attribution}</p>
          </div>
        )}
      </div>
      {kind === 'sources' && (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-[12.5px] text-muted">Lead sources to include</legend>
          {CALCULATION_SOURCES.map(src => <Checkbox key={src} label={SOURCE_LABEL[src]} disabled={disabled} checked={fields.sources.includes(src)}
            onChange={on => onChange({ ...fields, sources: toggle(fields.sources, src, on, CALCULATION_SOURCES) })} />)}
        </fieldset>
      )}
      {kind === 'statuses' && (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-[12.5px] text-muted">Booking statuses to include · deleted bookings never count</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {BOOKING_STATUSES.map(st => <Checkbox key={st} label={STATUS_LABEL[st]} disabled={disabled} checked={fields.statuses.includes(st)}
              onChange={on => onChange({ ...fields, statuses: toggle(fields.statuses, st, on, BOOKING_STATUSES) })} />)}
          </div>
        </fieldset>
      )}
      {kind === 'currency' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={id + '-cur'} className="text-[12.5px] text-muted">Square currency</label>
          <Select id={id + '-cur'} value={fields.currency} onChange={e => onChange({ ...fields, currency: e.target.value })}>
            <option value="" disabled>Choose one currency</option>
            {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
          </Select>
        </div>
      )}
      {!built.ok && fields.metric && <p className="text-[12.5px] text-warn" role="status">{built.reason}</p>}
    </fieldset>
  );
}

/** One worked synthetic example from the shared evaluator. */
export function ExampleView({ title, result, reference, effective }: {
  title: string; result: CalculationResult | null; reference?: boolean; effective?: EffectiveCalculation | null;
}) {
  return (
    <div className="min-w-0 flex-1 rounded-lg border border-line bg-surface p-3">
      <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-muted">
        <span>{title}</span>
        {effective !== undefined && <span>· {effective ? `${effective.source === 'client' ? 'Client' : 'Agency'} v${effective.version}` : 'Not defined'}</span>}
        {reference && <Tag tone="warn" title="An unfiltered comparison, never a prior published version">Reference only</Tag>}
      </p>
      {effective && <p className="mb-1 text-[12.5px] [overflow-wrap:anywhere]">{describeRule(effective.rule)}</p>}
      {!result ? <p className="text-[13px] text-muted">{effective === null ? 'No calculation. Mira would only use official measures.' : 'No example.'}</p> : (
        <dl className="flex flex-col gap-1 text-[12.5px] leading-snug">
          <div><dt className="sr-only">Result</dt><dd className="text-[15px] font-medium tabular">{formatValue(result)}</dd></div>
          {result.status !== 'ready' && <div><dt className="sr-only">Status</dt><dd className="text-warn">{STATUS_TEXT[result.status]}</dd></div>}
          <div><dt className="inline font-medium">Formula</dt> <dd className="inline text-muted [overflow-wrap:anywhere]">{result.formula}</dd></div>
          <div><dt className="inline font-medium">Unit</dt> <dd className="inline text-muted">{result.unit}</dd></div>
          <div><dt className="inline font-medium">Clock</dt> <dd className="inline text-muted">{result.clock}</dd></div>
          {Object.keys(result.inputs).length > 0 && <div><dt className="font-medium">Worked inputs</dt><dd>
            <ul className="text-muted">{Object.entries(result.inputs).map(([k, v]) => <li key={k} className="tabular">{INPUT_LABEL[k] ?? k}: {String(v)}</li>)}</ul>
          </dd></div>}
          {result.exclusions.length > 0 && <div><dt className="font-medium">Excluded</dt><dd>
            <ul className="list-disc pl-4 text-muted">{result.exclusions.map((x, i) => <li key={i} className="[overflow-wrap:anywhere]">{x}</li>)}</ul>
          </dd></div>}
        </dl>
      )}
    </div>
  );
}

const SYNTHETIC_NOTE = 'Synthetic example. A fixed sample ledger with $120 USD spend, not any client’s data.';

/* ------------------------------------------------------------------ Member proposals */

export function ProposeCalculation({ userId, clients, request, client }: { userId: string; clients: Client[]; request?: string; client: MemberApi }) {
  const [scope, setScope] = useState<CalculationScope | undefined>(undefined);
  const [name, setName] = useState('');
  const [fields, setFields] = useState<RuleFields>(EMPTY_FIELDS);
  const [state, setState] = useState<null | { kind: 'sending' } | { kind: 'sent'; name: string } | { kind: 'error'; message: string }>(null);
  const sending = useRef(false);
  const suggestion = useMemo(() => request === undefined ? null : readCalculationRequest(request, clients), [request, clients]);
  const key = calculationName(name);
  const built = buildRule(fields);
  const example = localExample(built.ok ? built.rule : null);
  const body = proposalBody(userId, scope, name, fields);
  const ready = !!body;
  const busy = state?.kind === 'sending';
  // Any edit after a reply starts a new, unsent proposal.
  const edit = <T,>(set: (v: T) => void) => (v: T) => { if (busy) return; set(v); setState(null); };

  const submit = async () => {
    if (!body || sending.current) return;
    sending.current = true;
    setState({ kind: 'sending' });
    try {
      await client.proposeCalculation(body);
      setState({ kind: 'sent', name: body.name });
    } catch (e) {
      setState({ kind: 'error', message: e instanceof ApiRequestError && e.status === 403 ? 'You can’t propose for this scope. Choose a client you’re assigned to.' : errorMessage(e) });
    } finally {
      sending.current = false;
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {suggestion && <RequestCard text={request ?? ''} suggestion={suggestion} ready={scope !== undefined && !busy} scopeChosen={scope}
        onScope={c => edit(setScope)(c.id)}
        onUse={() => {
          if (suggestion.status !== 'suggested') return;
          edit(setFields)(fieldsFrom(suggestion.rule, fields));
          if (suggestion.name) setName(suggestion.name);
        }} />}
      <CalculationAbout role="member" />
      <ScopePicker clients={clients} scope={scope} disabled={busy} onChange={s => { edit(setScope)(s); setName(''); setFields(EMPTY_FIELDS); }} />
      {scope !== undefined && <>
        <Presets disabled={busy} onPick={(f, n) => { edit(setFields)(f); setName(n); }} />
        <NameField value={name} canonical={key} disabled={busy} onChange={edit(setName)} />
        <RuleFieldsEditor fields={fields} disabled={busy} onChange={edit(setFields)} />
        {example && (
          <section aria-label="Local example" className="flex min-w-0 flex-col gap-2">
            <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">How it would work <Tag>{SYNTHETIC_NOTE}</Tag></p>
            <ExampleView title="Your proposal" result={example} />
            <p className="text-[12px] text-muted">Checked in this browser. Nothing is sent until you submit.</p>
          </section>
        )}
        {state?.kind === 'sent' && <Notice tone="ok">Sent “{state.name}” to the Owner for review. Nothing changes until they publish it.</Notice>}
        {state?.kind === 'error' && <Notice tone="danger">{state.message}</Notice>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={!ready || state?.kind === 'sent'} busy={busy} onClick={() => void submit()}>Submit for Owner review</Button>
          <span className="min-w-0 text-[12.5px] text-muted [overflow-wrap:anywhere]">
            {!ready ? 'Choose a name and a complete measure first.' : `Sends only “${key}”, ${scope ? 'this client' : 'the agency'} and the measure.`}
          </span>
        </div>
      </>}
    </div>
  );
}

/* ------------------------------------------------------------------ Owner management */

export function OwnerCalculations({ userId, clients, request, client }: { userId: string; clients: Client[]; request?: string; client: OwnerApi }) {
  const [s, dispatch] = useReducer(calcReducer, userId, initialCalc);
  const seq = useRef(0);
  const listSeq = useRef(0);
  const writing = useRef(false);
  const suggestion = useMemo(() => request === undefined ? null : readCalculationRequest(request, clients), [request, clients]);
  const draft = currentDraft(s);
  const key = nameKey(s);
  const isSelected = selected(s);

  const list = useCallback(async (scope: CalculationScope) => {
    const my = ++listSeq.current;
    dispatch({ type: 'list', seq: my });
    try {
      dispatch({ type: 'listed', seq: my, scope, list: await client.calculationRules(userId, scopeParam(scope)) });
    } catch (e) {
      dispatch({ type: 'listFailed', seq: my, message: errorMessage(e) });
    }
  }, [client, userId]);
  useEffect(() => { if (s.scope !== undefined) void list(s.scope); }, [s.scope, list]);

  // The reducer accepts a read only when nothing else is pending and the name is still typed.
  const open = async (name: string | null) => {
    if (!name || s.scope === undefined) return false;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'history', seq: my, name });
    try {
      dispatch({ type: 'loaded', seq: my, history: await client.calculationHistory(selection(userId, s.scope, name)) });
      return true;
    } catch (e) {
      settle(e, my);
      return false;
    }
  };
  const review = async () => {
    if (!draft || writing.current || s.pending) return;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'preview', seq: my });
    try {
      dispatch({ type: 'previewed', seq: my, preview: await client.previewCalculation(draft) });
    } catch (e) {
      settle(e, my);
    }
  };
  const confirm = async () => {
    if (!s.preview || !canConfirm(s) || writing.current) return;
    writing.current = true;
    const my = ++seq.current;
    const scope = s.scope;
    dispatch({ type: 'start', kind: 'publish', seq: my });
    try {
      dispatch({ type: 'published', seq: my, history: await client.publishCalculation({ draft: s.preview.draft, confirmation: s.preview.confirmation, confirm: true }) });
      if (scope !== undefined) void list(scope);
    } catch (e) {
      settle(e, my);
    } finally {
      writing.current = false;
    }
  };
  const decline = async (p: CalculationProposal) => {
    if (writing.current || s.pending || s.scope === undefined) return;
    writing.current = true;
    const my = ++seq.current;
    const scope = s.scope;
    dispatch({ type: 'start', kind: 'decline', seq: my });
    try {
      await client.declineCalculation({ expectedUserId: userId, clientId: scope, name: p.name, proposalId: p.id });
      dispatch({ type: 'declined', seq: my, proposalId: p.id });
      void list(scope);
    } catch (e) {
      settle(e, my);
    } finally {
      writing.current = false;
    }
  };
  const reviewProposal = async (p: CalculationProposal) => {
    if (s.pending) return;
    if (!(isSelected && s.wanted === p.name)) {
      dispatch({ type: 'select', name: p.name });
      // The proposal is selected only after its own history loads.
      if (!(await open(p.name))) return;
    }
    dispatch({ type: 'accept', proposalId: p.id });
  };
  const settle = (e: unknown, my: number) => {
    if (my !== seq.current) return; // A stale reply must not restart a read for an earlier scope or name.
    if (e instanceof ApiRequestError && e.status === 409) {
      dispatch({ type: 'conflict', seq: my });
      if (s.scope !== undefined) void list(s.scope);
      if (s.wanted) void open(s.wanted);
    } else dispatch({ type: 'failed', seq: my, message: e instanceof ApiRequestError && e.status === 403 ? 'Only the signed-in Owner can manage calculations for this scope. Sign in again if you switched accounts.' : errorMessage(e) });
  };

  const locked = s.pending?.kind === 'publish' || s.pending?.kind === 'decline';
  const problem = draftProblem(s);
  const builtNow = buildRule(s.fields);
  const scopeClient = clients.find(c => c.id === s.scope);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {suggestion && <RequestCard text={request ?? ''} suggestion={suggestion} ready={s.scope !== undefined && !locked} scopeChosen={s.scope}
        onScope={c => { ++seq.current; dispatch({ type: 'scope', scope: c.id }); }}
        onUse={() => {
          if (suggestion.status !== 'suggested') return;
          const fields = fieldsFrom(suggestion.rule, s.fields);
          // Fill the fields only. A name is used only when the note gave one explicitly.
          dispatch({ type: 'fill', name: suggestion.name, fields });
          if (suggestion.name) void open(suggestion.name);
        }} />}
      <CalculationAbout role="owner" />
      <ScopePicker clients={clients} scope={s.scope} disabled={locked} onChange={scope => { ++seq.current; dispatch({ type: 'scope', scope }); }} />
      {s.scope === undefined ? (
        <p className="text-[13px] text-muted">Choose the agency or one client before you open or change a calculation.</p>
      ) : (
        <>
          <CalcListView list={s.list} scope={s.scope} loading={s.listing !== null && !s.list} current={isSelected ? s.wanted : null} disabled={locked}
            onRetry={() => void list(s.scope!)} onOpen={name => { dispatch({ type: 'select', name }); void open(name); }} />
          <PendingView list={s.list} disabled={!!s.pending} busy={s.pending?.kind === 'decline'} reviewing={s.change?.kind === 'accept' ? s.change.proposalId : null}
            onReview={p => void reviewProposal(p)} onDecline={p => void decline(p)} />
          <Presets disabled={locked} onPick={(fields, name) => {
            dispatch({ type: 'fill', name, fields });
            void open(name);
          }} />
          <NameField value={s.name} canonical={key} loaded={isSelected} busy={s.pending?.kind === 'history'} disabled={locked}
            onChange={name => {
              if (calculationName(name) !== s.wanted) ++seq.current;
              dispatch({ type: 'name', name });
            }} onOpen={() => void open(key)} />
          {key && s.pending?.kind === 'history' && !s.history && <Skeleton className="h-24" />}
          {isSelected && s.history && (
            <>
              <CalcStatus history={s.history} />
              <RuleFieldsEditor fields={s.fields} disabled={locked || s.change !== null} onChange={fields => dispatch({ type: 'fields', fields })} />
              {s.change && <Notice tone="warn" action={<Button size="sm" variant="ghost" disabled={locked} onClick={() => dispatch({ type: 'discard' })}>Keep editing</Button>}>
                {s.change.kind === 'remove' ? (s.scope ? 'Reviewing a reset to the agency version.' : 'Reviewing removal.')
                  : s.change.kind === 'accept' ? 'Reviewing a team proposal. The server resolves it in the signed example.'
                    : `Reviewing restore of v${s.change.version}.`} Measure edits are paused.
              </Notice>}
              {problem && <Notice tone="warn">{problem}</Notice>}
              {!s.change && s.dirty && builtNow.ok && !s.preview && (
                <section aria-label="Local example" className="flex min-w-0 flex-col gap-2">
                  <p className="text-[12.5px] text-muted">Local check only. Review the change to get the signed before and after.</p>
                  <ExampleView title="Draft" result={localExample(builtNow.rule)} />
                </section>
              )}
            </>
          )}
          {s.notice && <Notice tone={s.notice.tone}>{s.notice.text}</Notice>}
          {s.error && <Notice tone="danger">{s.error}</Notice>}
          {isSelected && s.history && !s.preview && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={!draft || !!s.pending} busy={s.pending?.kind === 'preview'} onClick={() => void review()}>Review change</Button>
              {(s.dirty || s.change !== null) && <Button variant="ghost" disabled={locked} onClick={() => dispatch({ type: 'discard' })}>Discard</Button>}
              {headOf(s.history).rule !== null && s.change?.kind !== 'remove' && (
                <Button variant="ghost" disabled={!!s.pending} onClick={() => dispatch({ type: 'remove' })}>
                  <Icon name={s.scope ? 'refresh' : 'archive'} size={13} />{s.scope ? 'Reset to agency version' : 'Remove for agency'}
                </Button>
              )}
              {draft ? <span className="min-w-0 text-[12.5px] text-muted [overflow-wrap:anywhere]">{changeSummary(draft)}</span>
                : s.dirty && !problem && builtNow.ok && <span className="text-[12.5px] text-muted">This matches the published version.</span>}
            </div>
          )}
          {s.preview && draft && (
            <CalcPreviewView preview={s.preview} reviewed={s.reviewed} busy={locked} canPublish={canConfirm(s)} client={scopeClient}
              onReviewed={value => dispatch({ type: 'reviewed', value })} onConfirm={() => void confirm()} onChange={() => dispatch({ type: 'unreview' })} onCancel={() => dispatch({ type: 'discard' })} />
          )}
          {isSelected && s.history && <CalcHistoryView history={s.history} pending={s.change} disabled={!!s.pending}
            onRestore={version => dispatch({ type: 'restore', version })} />}
        </>
      )}
    </div>
  );
}

export function CalcListView({ list, scope, loading, current, disabled, onOpen, onRetry }: {
  list: CalculationList | null; scope: CalculationScope; loading: boolean; current: string | null; disabled?: boolean; onOpen: (name: string) => void; onRetry: () => void;
}) {
  if (loading) return <Skeleton className="h-20" />;
  if (!list) return <Notice tone="danger" action={<Button size="sm" onClick={onRetry}>Try again</Button>}>Could not load calculations for this scope.</Notice>;
  const items = listItems(list);
  const active = items.filter(i => i.source !== null);
  const removed = items.filter(i => i.source === null);
  const row = (i: CalculationList['items'][number]) => (
    <li key={i.name} className={cx('flex min-w-0 flex-wrap items-center gap-2 py-2 text-[13px]', current === i.name && 'bg-accent-soft/40')}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">“{i.name}”</span>
      {i.source && scope && <Tag tone={i.source === 'client' ? 'accent' : 'neutral'}>{i.source === 'client' ? 'This client' : 'Inherited from agency'}</Tag>}
      <Button size="sm" variant="ghost" disabled={disabled || current === i.name} aria-label={`Open “${i.name}”`} onClick={() => onOpen(i.name)}>Open</Button>
    </li>
  );
  return (
    <section aria-label="Calculations in this scope" className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13.5px] font-medium">Active</h3>
        <span className="tabular text-[12px] text-muted">{ownItems(list, scope).length} of {LIMITS.scope} in this scope</span>
      </div>
      {active.length ? <ul className="divide-y divide-line border-y border-line">{active.map(row)}</ul>
        : <p className="text-[13px] text-muted">No calculations yet. Start from a preset or type a name below.</p>}
      {removed.length > 0 && <>
        <h3 className="mt-1 text-[13.5px] font-medium">Removed or reset</h3>
        <ul className="divide-y divide-line border-y border-line">{removed.map(row)}</ul>
      </>}
    </section>
  );
}

export function PendingView({ list, disabled, busy, reviewing, onReview, onDecline }: {
  list: CalculationList | null; disabled?: boolean; busy?: boolean; reviewing: string | null; onReview: (p: CalculationProposal) => void; onDecline: (p: CalculationProposal) => void;
}) {
  const [declining, setDeclining] = useState<string | null>(null);
  const pending = pendingOf(list);
  if (!pending.length) return null;
  return (
    <section aria-label="Team proposals" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[13.5px] font-medium">Team proposals · {pending.length}</h3>
      <ul className="flex flex-col gap-2">
        {pending.map(p => {
          const rule = parseCalculationRule(p.rule);
          return (
            <li key={p.id} className={cx('min-w-0 rounded-lg border border-line p-2.5 text-[13px]', reviewing === p.id && 'border-accent-line bg-accent-soft/40')}>
              <p className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">“{p.name}”</span>
                <span className="text-[12px] text-muted">{p.author}{p.createdAt ? ` · ${dateTime(p.createdAt)}` : ''}</span>
              </p>
              <p className="mt-1 text-[12.5px] text-muted [overflow-wrap:anywhere]">{rule ? describeRule(rule) : 'Unreadable definition. It can only be declined.'}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {declining === p.id ? <>
                  <span className="text-[12.5px]">Decline this proposal? Nothing is published.</span>
                  <Button size="sm" variant="danger" busy={busy} disabled={disabled} onClick={() => { onDecline(p); setDeclining(null); }}>Confirm decline</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDeclining(null)}>Keep</Button>
                </> : <>
                  <Button size="sm" disabled={disabled || !rule || reviewing === p.id} onClick={() => onReview(p)}>Review to accept</Button>
                  <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setDeclining(p.id)}>Decline</Button>
                </>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function CalcStatus({ history }: { history: CalculationHistory }) {
  const { effective, target } = history;
  const head = headOf(history);
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[13px]" role="status">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted">In use now:</span>
        {effective ? <Tag tone="accent">{effective.source === 'client' ? 'Client' : 'Agency'} v{effective.version}</Tag> : <Tag>None</Tag>}
      </p>
      <p className="text-muted [overflow-wrap:anywhere]">{describeEffective(effective, target.clientId)}</p>
      {target.clientId && <p className="text-[12.5px] text-muted">{head.rule !== null ? `This client has its own version (v${head.version}). Resetting returns it to the agency version.`
        : 'Saving here creates a version for this client only.'}</p>}
    </div>
  );
}

const kindLabel = { publish: 'Confirm and publish', accept: 'Accept and publish', restore: 'Confirm restore', remove: 'Confirm reset' } as const;

export function CalcPreviewView({ preview, client, reviewed, busy, canPublish, onReviewed, onConfirm, onChange, onCancel }: {
  preview: CalculationPreview; client?: Pick<Client, 'name' | 'ordinal'>; reviewed: boolean; busy: boolean; canPublish: boolean;
  onReviewed: (v: boolean) => void; onConfirm: () => void; onChange: () => void; onCancel: () => void;
}) {
  const kind = preview.draft.change.kind;
  const t = preview.draft.target;
  return (
    <section aria-label="Review change" className="flex min-w-0 flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft/40 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 text-[13.5px] font-medium [overflow-wrap:anywhere]">{changeSummary(preview.draft)}</p>
        <Tag>Signed synthetic example, not client data</Tag>
      </div>
      <p className="text-[12.5px] text-muted [overflow-wrap:anywhere]">
        {t.clientId ? (client ? `#${client.ordinal} · ${client.name} only` : 'This client only') : 'Agency'} · agency v{t.agencyVersion}{t.clientId ? ` · client v${t.clientVersion}` : ''}. {scopeEffect(t.clientId, client)}
      </p>
      <p className="text-[12px] text-muted">{SYNTHETIC_NOTE}</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <ExampleView title="Before" result={preview.before.result} reference={preview.before.reference} effective={preview.before.effective} />
        <ExampleView title="After" result={preview.after.result} reference={preview.after.reference} effective={preview.after.effective} />
      </div>
      {preview.before.reference && <p className="text-[12px] text-muted">Before is a reference only: the same measure with every source or status, so you can see what the filter removes. It was never published.</p>}
      <Checkbox checked={reviewed} disabled={busy} onChange={onReviewed} label="I reviewed the before and after" />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onCancel} title="Discard this change">Cancel</Button>
        <Button variant="secondary" disabled={busy} onClick={onChange} title="Keep your edits and close this review">Change</Button>
        <Button variant="primary" disabled={!canPublish} busy={busy} onClick={onConfirm}>{kind === 'remove' && !t.clientId ? 'Confirm removal' : kindLabel[kind]}</Button>
      </div>
    </section>
  );
}

export function CalcHistoryView({ history, pending, disabled, onRestore }: {
  history: CalculationHistory; pending: CalcState['change']; disabled?: boolean; onRestore: (v: number) => void;
}) {
  const head = headOf(history);
  const scope = history.target.clientId;
  const pendingVersion = pending?.kind === 'restore' ? pending.version : null;
  return (
    <section aria-label="Version history" className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[13.5px] font-medium [overflow-wrap:anywhere]">Version history for “{history.target.name}” · {scope ? 'this client' : 'agency'}</h3>
      {history.revisions.length === 0 ? <p className="text-[13px] text-muted">No versions in this scope yet.</p> : (
        <ol className="divide-y divide-line border-y border-line">
          {history.revisions.map(r => {
            const readable = r.rule === null || !!parseCalculationRule(r.rule);
            return (
              <li key={r.version} className={cx('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]', pendingVersion === r.version && 'bg-accent-soft/40')}>
                <span className="tabular w-8 shrink-0 font-medium">v{r.version}</span>
                <span className="min-w-0 flex-1 text-muted [overflow-wrap:anywhere]">{revisionNote(r, scope)}</span>
                <span className="text-[12px] text-faint">{r.author}{r.createdAt ? ` · ${dateTime(r.createdAt)}` : ''}</span>
                {r.version === head.version ? <Tag tone="ok">Current</Tag>
                  : r.rule !== null && readable && <Button size="sm" variant="ghost" aria-label={`Restore v${r.version}`}
                    disabled={disabled || sameRule(r.rule, head.rule) || pendingVersion === r.version} onClick={() => onRestore(r.version)}>Restore</Button>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export type { CalculationExample };
