'use client';
import { useMemo, useState } from 'react';
import {
  calculationName, RULE_KINDS, type BusinessRule, type Client, type RuleKind, type RulePreview, type RulesListResponse, type SaveRuleRequest, type Uuid,
} from '@koup-agents/contracts';
import { api } from '@/lib/api';
import { useAsync } from '@/lib/hooks';
import { useApp } from '../AppProvider';
import { studioName } from '../studio/directory';
import { Icon } from '../icons';
import { Button, Checkbox, cx, EmptyState, ErrorState, Field, Input, LoadingBlock, Notice, Segmented, Select, Tag, Textarea, useToast } from '../ui';
import { CalculationExample, CalculationFieldsEditor, CalculationPresets } from './CalculationFields';
import { buildRule, describeCalculation, EMPTY_FIELDS, fieldsFrom, SYNTHETIC_NOTE, syntheticExample, type RuleFields } from './calculationMeasures';
import { DiffView } from './DiffView';
import { canEditRule, intelligenceAccess } from './intelligenceAccess';
import { FailureNotice, ScopeSelect, VersionMeta, type ScopeValue } from './intelligenceParts';
import { attempt, type Failure } from './outcome';

export type RulesApi = Pick<typeof api, 'rules' | 'ruleHistory' | 'saveRule' | 'retireRule' | 'inheritRule' | 'restoreRule' | 'previewRule'>;
export type ListedRule = RulesListResponse['rules'][number];

export const KIND_LABEL: Record<RuleKind, string> = { answer: 'Answer', workflow: 'Workflow', calculation: 'Calculation' };
export const KIND_HELP: Record<RuleKind, string> = {
  answer: 'How agents shape an answer, such as “show collections first” or “break out DM bookings”.',
  workflow: 'The steps agents follow for a kind of question, such as a weekly wrap-up.',
  calculation: 'A named measure built from a fixed calculation. Agents call it by name and never compute it themselves.',
};
/** Same limits as app.business_rule_revision. */
export const RULE_LIMITS = { title: 120, appliesWhen: 400, instruction: 1200 };
export const DEFAULT_AGENTS = ['mother', 'account_analyst'];
const KEY_RE = /^[a-z][a-z0-9_.-]{2,80}$/;

/** A stable key from a title, e.g. "Show collections first" → "answer.show_collections_first". */
export function ruleKeyFrom(kind: RuleKind, title: string): string {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return slug ? `${kind}.${slug}` : '';
}
/** Calculation keys are `calc.` plus the canonical calculation name, so the 0018 name check still applies. */
export function calculationKey(name: string): string | null {
  const n = calculationName(name);
  return n ? `calc.${n.replace(/ /g, '_')}` : null;
}
export const calculationNameOf = (key: string) => key.startsWith('calc.') ? key.slice(5).replace(/_/g, ' ') : key;

export interface RuleForm {
  kind: RuleKind; key: string; title: string; appliesWhen: string; instruction: string; agents: string[]; fields: RuleFields;
}
export const emptyRuleForm = (kind: RuleKind = 'answer'): RuleForm =>
  ({ kind, key: '', title: '', appliesWhen: '', instruction: '', agents: [...DEFAULT_AGENTS], fields: { ...EMPTY_FIELDS } });
export const formFromRule = (r: BusinessRule): RuleForm => ({
  kind: r.kind, key: r.ruleKey, title: r.kind === 'calculation' ? calculationNameOf(r.ruleKey) : r.title, appliesWhen: r.appliesWhen,
  instruction: r.instruction ?? '', agents: [...r.agents], fields: fieldsFrom(r.params),
});

/** The key the form would save under. A fixed key (editing or overriding) never changes. */
export function formKey(f: RuleForm, fixed: string | null): string | null {
  if (fixed) return fixed;
  if (f.kind === 'calculation') return calculationKey(f.title);
  const key = f.key.trim() || ruleKeyFrom(f.kind, f.title);
  return KEY_RE.test(key) ? key : null;
}

export function ruleProblem(f: RuleForm, fixed: string | null): string | null {
  if (f.kind === 'calculation') {
    if (!fixed && !calculationKey(f.title)) return 'Use 2 to 6 plain words for the name. Words like official, qualified, verified, system or key aren’t allowed.';
    const built = buildRule(f.fields);
    if (!built.ok) return built.reason;
  } else {
    if (f.title.trim().length < 3) return 'Add a short title.';
    if (!f.instruction.trim()) return f.kind === 'workflow' ? 'Write the steps.' : 'Write what agents should do.';
    if (f.instruction.length > RULE_LIMITS.instruction) return 'The instruction is too long.';
    if (!formKey(f, fixed)) return 'The key may use lowercase letters, numbers, dots, dashes and underscores.';
  }
  if (f.appliesWhen.trim().length < 3) return 'Say when this applies.';
  if (f.appliesWhen.length > RULE_LIMITS.appliesWhen || f.title.length > RULE_LIMITS.title) return 'This is too long.';
  if (!f.agents.length) return 'Choose at least one agent.';
  return null;
}

/** The save request. Updates send the version they started from; a first client override sends none. */
export function ruleRequest(f: RuleForm, scope: ScopeValue, fixed: string | null, baseVersion: number | null): SaveRuleRequest | null {
  const key = formKey(f, fixed);
  if (!key || ruleProblem(f, fixed)) return null;
  const common = { rule_key: key, client_id: scope, ...(baseVersion !== null ? { base_version: baseVersion } : {}), kind: f.kind,
    applies_when: f.appliesWhen.trim(), agents: [...f.agents] };
  if (f.kind === 'calculation') {
    const built = buildRule(f.fields);
    return built.ok ? { ...common, title: calculationName(f.title) ?? f.title.trim(), params: { ...built.rule } } : null;
  }
  return { ...common, title: f.title.trim(), instruction: f.instruction.trim() };
}

/**
 * Rules for the view: this scope's own rows first, then inherited agency rows, then retired ones.
 * A client row with status 'inherited' (the client went back to the agency default) is not shown
 * and does not override; its version is the base for the next override of that key.
 */
export function arrangeRules(rules: ListedRule[], scope: ScopeValue, kind: RuleKind | 'all') {
  const ofKind = rules.filter(r => kind === 'all' || r.kind === kind);
  const own = ofKind.filter(r => r.clientId === scope);
  const ownKeys = new Set(own.filter(r => r.status !== 'inherited').map(r => r.ruleKey));
  const agencyKeys = new Set(scope ? ofKind.filter(r => r.clientId === null && r.status === 'active').map(r => r.ruleKey) : []);
  const parked = new Map(own.filter(r => r.status === 'inherited').map(r => [r.ruleKey, r.version]));
  return {
    own: own.filter(r => r.status === 'active'),
    inherited: scope ? ofKind.filter(r => r.clientId === null && r.status === 'active') : [],
    retired: own.filter(r => r.status === 'retired'),
    overridden: (key: string) => ownKeys.has(key),
    /** A client row can go back to an active agency rule with the same key. */
    hasAgencyDefault: (key: string) => agencyKeys.has(key),
    /** The inherited client head's version, if the client went back to the agency default. */
    parkedVersion: (key: string) => parked.get(key) ?? null,
  };
}

export function ruleSummary(r: Pick<BusinessRule, 'kind' | 'instruction' | 'params'>): string {
  return r.kind === 'calculation' ? describeCalculation(r.params) : (r.instruction ?? '');
}

/** Owner: every scope and kind. Admin: answer and workflow rules for their clients; the rest read-only. */
export function RulesEditor() {
  const { session, clients, agents } = useApp();
  const access = intelligenceAccess(session);
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  const agentOptions = useMemo(() => agents.filter(a => a.kind === 'ai').map(a => ({ id: a.id, name: studioName(a) })), [agents]);
  if (!access.rules) return null;
  return <RulesPanel client={api} clients={permitted} agents={agentOptions} owner={access.owner}
    canEdit={(clientId, kind) => canEditRule(session, session.clientIds, clientId, kind)} />;
}

export function RulesPanel({ client, clients, agents, owner, canEdit }: {
  client: RulesApi; clients: Client[]; agents: { id: string; name: string }[]; owner: boolean; canEdit: (clientId: Uuid | null, kind: RuleKind) => boolean;
}) {
  const [scope, setScope] = useState<ScopeValue>(null);
  const [kind, setKind] = useState<RuleKind | 'all'>('all');
  const [adding, setAdding] = useState<RuleKind | null>(null);
  const list = useAsync(() => client.rules(scope ? { client_id: scope } : {}), scope ?? 'agency');
  const arranged = list.data ? arrangeRules(list.data.rules, scope, kind) : null;
  const scopeName = scope ? clients.find(c => c.id === scope)?.name ?? 'This client' : 'Agency';
  const addable = RULE_KINDS.filter(k => canEdit(scope, k));
  const refresh = () => void list.reload();
  const counts = (k: RuleKind | 'all') => list.data ? arrangeRules(list.data.rules, scope, k).own.length : undefined;
  return (
    <div className="flex flex-col gap-5">
      <ScopeSelect clients={clients} value={scope} onChange={v => { setScope(v); setAdding(null); }} agencyNote="default for every client"
        describe={scope ? 'This client’s own rules replace agency rules with the same key. Agency rules without an override still apply.'
          : owner ? 'Agency rules apply to every client that has no override.' : 'Agency rules are managed by the Owner. Choose one of your clients to add an override.'} />
      <Segmented<RuleKind | 'all'> label="Rule kind" size="sm" className="max-w-full flex-wrap" value={kind} onChange={setKind}
        options={[{ id: 'all', label: 'All', count: counts('all') }, ...RULE_KINDS.map(k => ({ id: k, label: KIND_LABEL[k], count: counts(k) }))]} />
      {adding ? (
        <RuleEditorForm client={client} clients={clients} agents={agents} scope={scope} rule={null} fixedKey={null} initial={emptyRuleForm(adding)}
          onCancel={() => setAdding(null)} onSaved={() => { setAdding(null); refresh(); }} onReload={refresh} />
      ) : addable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-muted">New rule for {scope ? scopeName : 'the agency'}</span>
          {addable.map(k => <Button key={k} size="sm" onClick={() => setAdding(k)}><Icon name="plus" size={13} />{KIND_LABEL[k]}</Button>)}
        </div>
      )}
      {list.loading && !list.data ? <LoadingBlock rows={5} /> : !arranged ? <ErrorState error={list.error} onRetry={refresh} /> : (
        <>
          <RuleGroup title={scope ? `${scopeName} only` : 'Agency rules'} rules={arranged.own} empty={scope ? 'No overrides for this client. It follows the agency rules below.' : 'No agency rules of this kind yet.'}
            render={r => <RuleRow key={r.ruleKey} rule={r} scope={scope} client={client} clients={clients} agents={agents} editable={canEdit(r.clientId, r.kind)}
              agencyDefault={arranged.hasAgencyDefault(r.ruleKey)} onChanged={refresh} />} />
          {scope && <RuleGroup title="From the agency" rules={arranged.inherited} empty="No agency rules of this kind."
            render={r => <RuleRow key={r.ruleKey} rule={r} scope={scope} client={client} clients={clients} agents={agents} inherited overridden={arranged.overridden(r.ruleKey)}
              parkedVersion={arranged.parkedVersion(r.ruleKey)} editable={canEdit(scope, r.kind)} onChanged={refresh} />} />}
          {arranged.retired.length > 0 && (
            <details className="border-t border-line pt-3">
              <summary className="cursor-pointer text-[13px] text-muted hover:text-fg">{scope ? 'Switched off for this client' : 'Retired'} · {arranged.retired.length}</summary>
              <ul className="mt-2 divide-y divide-line border-y border-line">
                {arranged.retired.map(r => <li key={r.ruleKey}><RuleRow rule={r} scope={scope} client={client} clients={clients} agents={agents} editable={canEdit(r.clientId, r.kind)}
                  agencyDefault={arranged.hasAgencyDefault(r.ruleKey)} onChanged={refresh} /></li>)}
              </ul>
            </details>
          )}
          {!arranged.own.length && !arranged.inherited.length && !arranged.retired.length && !addable.length && (
            <EmptyState icon="layers" title="No rules to show">Rules appear here once the Owner adds them.</EmptyState>
          )}
        </>
      )}
    </div>
  );
}

function RuleGroup({ title, rules, empty, render }: { title: string; rules: ListedRule[]; empty: string; render: (r: ListedRule) => React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-[13.5px] font-medium">{title} <span className="font-normal text-faint">· {rules.length}</span></h3>
      {!rules.length ? <p className="border-y border-line py-5 text-center text-[13px] text-faint">{empty}</p>
        : <ul className="divide-y divide-line border-y border-line">{rules.map(r => <li key={r.ruleKey + (r.clientId ?? '')}>{render(r)}</li>)}</ul>}
    </section>
  );
}

/** The row writes "When" itself, so a clause typed as "When someone asks…" is not shown as "When When…". */
export const whenClause = (appliesWhen: string) => appliesWhen.trim().replace(/^when\s+/i, '');

export function RuleRow({ rule, scope, client, clients, agents, editable, inherited, overridden, agencyDefault, parkedVersion = null, onChanged }: {
  rule: ListedRule; scope: ScopeValue; client: RulesApi; clients: Client[]; agents: { id: string; name: string }[];
  editable: boolean; inherited?: boolean; overridden?: boolean;
  /** A client row whose key has an active agency rule: offer "Use the agency default again". */
  agencyDefault?: boolean;
  /** For an agency row: the version of the client's inherited head, the base for a new override. */
  parkedVersion?: number | null;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [mode, setMode] = useState<'closed' | 'open' | 'edit' | 'override' | 'history'>('closed');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const retired = rule.status === 'retired';
  const name = rule.kind === 'calculation' ? calculationNameOf(rule.ruleKey) : rule.title;
  const retire = async () => {
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.retireRule(rule.ruleKey, { client_id: rule.clientId, base_version: rule.version }));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', rule.clientId ? `“${name}” is off for this client` : `Retired “${name}”`); onChanged();
  };
  const useAgencyDefault = async () => {
    if (!rule.clientId) return;
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.inheritRule(rule.ruleKey, { client_id: rule.clientId!, base_version: rule.version }));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', `This client uses the agency “${name}” again`); onChanged();
  };
  return (
    <div className={cx('py-2.5', inherited && overridden && 'opacity-70')}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
        <button type="button" aria-expanded={mode !== 'closed'} onClick={() => setMode(m => m === 'closed' ? 'open' : 'closed')}
          className="group flex min-w-0 flex-1 basis-[220px] items-start gap-2 text-left">
          <Icon name="chevron" size={13} className={cx('mt-1 shrink-0 text-faint transition-transform', mode !== 'closed' && 'rotate-90')} />
          <span className="min-w-0">
            <span className={cx('block text-[13.5px] font-medium [overflow-wrap:anywhere] group-hover:underline', retired && 'text-muted line-through')}>{name}</span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-muted [overflow-wrap:anywhere]">When {whenClause(rule.appliesWhen)}</span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5">
              <Tag tone={rule.kind === 'calculation' ? 'accent' : 'neutral'}>{KIND_LABEL[rule.kind]}</Tag>
              {inherited && overridden && <Tag tone="warn" title="This client has its own version">Overridden</Tag>}
              {!inherited && rule.clientId && <Tag tone="accent">Client override</Tag>}
              {rule.sourceProposalId && <Tag>From learning</Tag>}
              {rule.migratedFrom && <Tag title="Moved from an earlier settings page">Migrated</Tag>}
              <span className="tabular text-[12px] text-faint">v{rule.version}</span>
            </span>
          </span>
        </button>
        <span className="flex flex-wrap items-center gap-1">
          {editable && !inherited && !retired && <Button size="sm" variant="ghost" onClick={() => setMode('edit')}><Icon name="edit" size={13} />Edit</Button>}
          {editable && inherited && !overridden && <Button size="sm" variant="ghost" onClick={() => setMode('override')}><Icon name="edit" size={13} />Override for this client</Button>}
          {editable && !inherited && !retired && <Button size="sm" variant="ghost" busy={busy} onClick={() => void retire()}><Icon name="archive" size={13} />{rule.clientId ? 'Turn off here' : 'Retire'}</Button>}
          {editable && !inherited && rule.clientId && agencyDefault && <Button size="sm" variant="ghost" busy={busy} onClick={() => void useAgencyDefault()}>
            <Icon name="layers" size={13} />Use the agency default again</Button>}
          {!inherited && <Button size="sm" variant="ghost" aria-expanded={mode === 'history'} onClick={() => setMode(m => m === 'history' ? 'open' : 'history')}>History</Button>}
        </span>
      </div>
      {failure && <div className="mt-2"><FailureNotice failure={failure} what="This rule" onReload={() => { setFailure(null); onChanged(); }} /></div>}
      {mode === 'open' && <RuleBody rule={rule} agents={agents} />}
      {(mode === 'edit' || mode === 'override') && (
        <div className="mt-3">
          <RuleEditorForm client={client} clients={clients} agents={agents} scope={mode === 'override' ? scope : rule.clientId} rule={mode === 'edit' ? rule : null}
            baseVersion={mode === 'override' ? parkedVersion : undefined} fixedKey={rule.ruleKey} initial={formFromRule(rule)} onCancel={() => setMode('open')} onSaved={() => { setMode('open'); onChanged(); }} onReload={onChanged} />
        </div>
      )}
      {mode === 'history' && <div className="mt-3 pl-5"><RuleHistory rule={rule} client={client} editable={editable} onRestored={onChanged} /></div>}
    </div>
  );
}

function RuleBody({ rule, agents }: { rule: BusinessRule; agents: { id: string; name: string }[] }) {
  const names = rule.agents.map(id => agents.find(a => a.id === id)?.name ?? id);
  return (
    <div className="mt-2 flex flex-col gap-2 pl-5 text-[13.5px] leading-relaxed">
      {rule.kind === 'calculation' ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="min-w-0 flex-1"><p className="font-medium">{describeCalculation(rule.params)}</p></div>
          <CalculationExample title="Worked example" note="Synthetic" result={syntheticExample(rule.params)} />
        </div>
      ) : <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{rule.instruction}</p>}
      <p className="text-[12.5px] text-muted">Used by {names.join(', ') || 'no agent'} · key <code className="font-mono text-[12px]">{rule.ruleKey}</code></p>
    </div>
  );
}

export function RuleEditorForm({ client, clients, agents, scope, rule, baseVersion, fixedKey, initial, onCancel, onSaved, onReload }: {
  client: RulesApi; clients: Client[]; agents: { id: string; name: string }[]; scope: ScopeValue; rule: BusinessRule | null;
  /** Overrides rule?.version as the base, e.g. a new override on top of an inherited client head. */
  baseVersion?: number | null; fixedKey: string | null;
  initial: RuleForm; onCancel: () => void; onSaved: (r: BusinessRule) => void;
  /** Loads the latest version as the base for this edit. The text in the form is kept. */
  onReload?: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<RuleForm>(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const set = (p: Partial<RuleForm>) => { setForm(f => ({ ...f, ...p })); setFailure(null); };
  const problem = ruleProblem(form, fixedKey);
  const request = ruleRequest(form, scope, fixedKey, baseVersion ?? rule?.version ?? null);
  const key = formKey(form, fixedKey);
  const calc = form.kind === 'calculation';
  const scopeName = scope ? clients.find(c => c.id === scope)?.name ?? 'this client' : 'the agency';
  const save = async () => {
    if (!request) return;
    setBusy(true); setFailure(null);
    const r = await attempt(() => client.saveRule(request));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', `Saved “${r.value.rule.title}” as version ${r.value.rule.version}`);
    onSaved(r.value.rule);
  };
  const agentChoices = agents.length ? agents : DEFAULT_AGENTS.map(id => ({ id, name: id }));
  return (
    <form className="flex flex-col gap-3.5 rounded-xl border border-line bg-surface p-3.5" onSubmit={e => { e.preventDefault(); void save(); }}
      aria-label={rule ? `Edit ${rule.title}` : `New ${KIND_LABEL[form.kind].toLowerCase()} rule`}>
      <p className="text-[13px] text-muted">
        <span className="font-medium text-fg">{KIND_LABEL[form.kind]} rule for {scopeName}.</span> {KIND_HELP[form.kind]}
        {!rule && fixedKey && ' This override replaces the agency version for this client only.'}
      </p>
      {calc ? (
        <>
          <Field label="Name" hint={fixedKey ? `Saved as “${calculationNameOf(fixedKey)}”. The name cannot change.` : form.title.trim() && !calculationKey(form.title)
            ? 'Use 2 to 6 plain words. Words like official, qualified, verified, system or key aren’t allowed.' : 'A short local label people can ask for. It is not an official measure.'}>
            {(id) => <Input id={id} value={form.title} readOnly={!!fixedKey} maxLength={40} autoComplete="off" spellCheck={false} placeholder="our cost per booking"
              onChange={e => set({ title: e.target.value })} />}
          </Field>
          {!fixedKey && <CalculationPresets disabled={busy} onPick={(fields, name) => set({ fields, title: form.title || name })} />}
          <CalculationFieldsEditor fields={form.fields} disabled={busy} onChange={fields => set({ fields })} />
          <CalculationPreview client={client} clients={clients} scope={scope} fields={form.fields} ruleKey={key} />
        </>
      ) : (
        <Field label="Title">{(id) => <Input id={id} value={form.title} maxLength={RULE_LIMITS.title} placeholder={form.kind === 'workflow' ? 'Weekly wrap-up' : 'Show collections first'}
          onChange={e => set({ title: e.target.value })} />}</Field>
      )}
      <Field label="Applies when" hint="Plain words. Agents read this to decide when the rule is relevant.">
        {(id) => <Input id={id} value={form.appliesWhen} maxLength={RULE_LIMITS.appliesWhen}
          placeholder={calc ? 'someone asks for our cost per booking' : form.kind === 'workflow' ? 'someone asks for a weekly wrap-up' : 'a report shows booking value'}
          onChange={e => set({ appliesWhen: e.target.value })} />}
      </Field>
      {!calc && (
        <Field label={form.kind === 'workflow' ? 'Steps' : 'Instruction'} hint={<span className="tabular">{form.instruction.length.toLocaleString()} of {RULE_LIMITS.instruction.toLocaleString()}</span>}>
          {(id) => <Textarea id={id} rows={form.kind === 'workflow' ? 6 : 3} value={form.instruction} maxLength={RULE_LIMITS.instruction}
            placeholder={form.kind === 'workflow' ? '1. Spend, leads, bookings and collections for the week\n2. Compare with the week before\n3. Flag anything missing' : 'Show Square collections first, then booking value.'}
            onChange={e => set({ instruction: e.target.value })} />}
        </Field>
      )}
      {rule && !calc && form.instruction.trim() !== (rule.instruction ?? '') && (
        <DiffView before={rule.instruction ?? ''} after={form.instruction.trim()} beforeLabel={`v${rule.version}`} afterLabel="Your change" />
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[12.5px] text-muted">Agents that use this rule</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {agentChoices.map(a => <Checkbox key={a.id} label={a.name} checked={form.agents.includes(a.id)} disabled={busy}
            onChange={on => set({ agents: on ? [...form.agents, a.id] : form.agents.filter(x => x !== a.id) })} />)}
        </div>
      </fieldset>
      {!calc && !fixedKey && (
        <Field label="Key" hint={key ? <>Saved as <code className="font-mono">{key}</code>. A client rule with the same key overrides the agency rule.</> : 'Lowercase letters, numbers, dots, dashes and underscores.'}>
          {(id) => <Input id={id} value={form.key} spellCheck={false} autoComplete="off" placeholder={ruleKeyFrom(form.kind, form.title) || 'answer.show_collections_first'}
            onChange={e => set({ key: e.target.value.toLowerCase() })} />}
        </Field>
      )}
      {failure && <FailureNotice failure={failure} what="This rule" onReload={onReload && (() => { setFailure(null); onReload(); })} />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && <span className="mr-auto text-[12.5px] text-muted">{problem}</span>}
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" busy={busy} disabled={!request}>{rule ? 'Save version' : fixedKey ? 'Save override' : 'Add rule'}</Button>
      </div>
    </form>
  );
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The synthetic example always. For one client, POST /rules/preview compares the definition in force for that client
 * today (with this rule's key) with this draft, on the same fixed synthetic ledger. No client data is read.
 */
function CalculationPreview({ client, clients, scope, fields, ruleKey }: { client: RulesApi; clients: Client[]; scope: ScopeValue; fields: RuleFields; ruleKey: string | null }) {
  const built = buildRule(fields);
  const [previewClient, setPreviewClient] = useState<string>(scope ?? '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ key: string; preview: RulePreview } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const key = built.ok ? JSON.stringify([built.rule, previewClient, ruleKey]) : '';
  const run = async () => {
    if (!built.ok || !previewClient) return;
    setBusy(true); setFailure(null);
    // The route echoes the period for the reviewer; the synthetic example does not depend on it.
    const to = isoDay(new Date(Date.now() - 86_400_000)), from = isoDay(new Date(Date.now() - 7 * 86_400_000));
    const r = await attempt(() => client.previewRule({ client_id: previewClient, params: { ...built.rule }, from, to, ...(ruleKey ? { rule_key: ruleKey } : {}) }));
    setBusy(false);
    if (!r.ok) { setFailure(r); return; }
    setResult({ key, preview: r.value.preview });
  };
  const current = result?.key === key ? result.preview : null;
  const name = clients.find(c => c.id === previewClient)?.name ?? 'this client';
  const before = current?.before;
  return (
    <section aria-label="Preview" className="flex flex-col gap-3">
      <CalculationExample title="Worked example" note="Synthetic" result={built.ok ? syntheticExample(built.rule) : null} />
      <p className="text-[12px] text-muted">{SYNTHETIC_NOTE}</p>
      <details className="rounded-xl border border-line px-3 py-2">
        <summary className="cursor-pointer text-[13px] text-muted hover:text-fg">Compare with what one client uses today</summary>
        <div className="mt-3 grid gap-3 @lg:grid-cols-3">
          <Field label="Client">{(id) => (
            <Select id={id} value={previewClient} onChange={e => setPreviewClient(e.target.value)}>
              <option value="" disabled>Choose a client</option>
              {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name}</option>)}
            </Select>
          )}</Field>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!built.ok || !previewClient} busy={busy} onClick={() => void run()}>Compare</Button>
          <span className="text-[12px] text-muted">Same synthetic example on both sides. No client data is read and nothing is saved.</span>
        </div>
        {failure && <div className="mt-2"><FailureNotice failure={failure} what="This preview" /></div>}
        {current && <div className="mt-3 grid gap-3 @lg:grid-cols-2">
          <CalculationExample title={before?.effective ? `In force for ${name} today · v${before.effective.version} (${before.effective.source})`
            : before?.reference ? 'No definition yet · unfiltered reference' : `Nothing in force for ${name} today`} note="Synthetic" result={before?.result ?? null} />
          <CalculationExample title="This draft" note="Synthetic" result={current.after.result} />
        </div>}
      </details>
    </section>
  );
}

function RuleHistory({ rule, client, editable, onRestored }: { rule: BusinessRule; client: RulesApi; editable: boolean; onRestored: () => void }) {
  const toast = useToast();
  const history = useAsync(() => client.ruleHistory(rule.ruleKey, rule.clientId), `${rule.ruleKey}:${rule.clientId ?? ''}:${rule.version}`);
  const [busy, setBusy] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const restore = async (version: number) => {
    setBusy(version); setFailure(null);
    const r = await attempt(() => client.restoreRule(rule.ruleKey, { client_id: rule.clientId, version }));
    setBusy(null);
    if (!r.ok) { setFailure(r); return; }
    toast('ok', `Restored v${version} as version ${r.value.rule.version}`); onRestored();
  };
  if (history.loading && !history.data) return <LoadingBlock rows={2} />;
  if (!history.data) return <ErrorState compact error={history.error} onRetry={() => void history.reload()} />;
  return (
    <div className="flex flex-col gap-2">
      {failure && <FailureNotice failure={failure} what="This rule" onReload={() => { setFailure(null); onRestored(); }} />}
      <ol className="divide-y divide-line border-y border-line">
        {history.data.revisions.map(r => (
          <li key={r.version} className="py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <VersionMeta version={r.version} createdAt={r.createdAt} restoredVersion={r.restoredVersion}
                note={r.status === 'retired' ? 'Retired' : r.title} source={r.sourceProposalId ? 'From learning' : r.migratedFrom ? 'Migrated' : null} />
              {r.version === rule.version ? <Tag tone="ok">Current</Tag> : (
                <span className="flex items-center gap-1">
                  <Button size="sm" variant="ghost" aria-expanded={open === r.version} onClick={() => setOpen(o => o === r.version ? null : r.version)}>{open === r.version ? 'Hide' : 'Compare'}</Button>
                  {editable && r.status === 'active' && <Button size="sm" variant="ghost" busy={busy === r.version} disabled={busy !== null} onClick={() => void restore(r.version)}>Restore</Button>}
                </span>
              )}
            </div>
            {open === r.version && (
              <div className="mt-2"><DiffView before={ruleText(rule)} after={ruleText(r)} beforeLabel={`Current v${rule.version}`} afterLabel={`v${r.version}`} /></div>
            )}
          </li>
        ))}
      </ol>
      {!editable && <Notice icon="lock">You can view this history but not change it.</Notice>}
    </div>
  );
}

/** A plain text form of one revision for comparison. */
export function ruleText(r: BusinessRule): string {
  return [
    `Title: ${r.title}`, `Applies when: ${r.appliesWhen}`, `Status: ${r.status}`, `Agents: ${r.agents.join(', ')}`,
    r.kind === 'calculation' ? `Measure: ${describeCalculation(r.params)}` : `Instruction:\n${r.instruction ?? ''}`,
  ].join('\n');
}
