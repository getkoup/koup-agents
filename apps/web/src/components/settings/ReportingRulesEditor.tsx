'use client';
import { useCallback, useEffect, useId, useMemo, useReducer, useRef } from 'react';
import type { Client, ReportingRule, ReportingRuleHistory, ReportingRulePreview, ReportingRuleRevision } from '@koup-agents/contracts';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { Button, Checkbox, cx, Modal, Notice, Segmented, Select, Skeleton, Tag } from '../ui';
import {
  applySuggestion, canManageReportingRules, changeSummary, chooseOrder, headOf, ORDER_LABEL, revisionNote, sameRule, scopeParam, SOURCE_LABEL,
  suggestReportingRule, type RuleScope, type RuleSuggestion,
} from './reportingRules';
import { canConfirm, currentDraft, initialRules, rulesReducer } from './rulesState';

type RulesApi = Pick<typeof api, 'reportingRules' | 'previewReportingRule' | 'publishReportingRule'>;

/** Shared Owner editor for chat and Settings. Renders nothing, and fetches nothing, for anyone else. */
export function ReportingRulesEditor({ teaching }: { teaching?: string }) {
  const { session, clients } = useApp();
  const permitted = useMemo(() => clients.filter(c => session.clientIds.includes(c.id)), [clients, session.clientIds]);
  if (!canManageReportingRules(session)) return null;
  return <RulesEditor key={session.user.id} userId={session.user.id} clients={permitted} teaching={teaching} client={api} />;
}

/** Closing the editor drops its copy and leaves the composer's local draft alone. */
export function ReportingRulesDialog({ teaching, onClose }: { teaching: string | null; onClose: () => void }) {
  return (
    <Modal wide open={teaching !== null} onClose={onClose} title="Reporting defaults"
      description="Your original note stays in the local chat draft. This editor never sends the note. Only the settings you approve are shared.">
      {teaching !== null && <ReportingRulesEditor teaching={teaching} />}
    </Modal>
  );
}

export function RulesEditor({ userId, clients, teaching, client }: { userId: string; clients: Client[]; teaching?: string; client: RulesApi }) {
  const [s, dispatch] = useReducer(rulesReducer, userId, initialRules);
  const seq = useRef(0);
  const writing = useRef(false);
  const draft = currentDraft(s);
  const suggestion = useMemo(() => teaching === undefined ? null : suggestReportingRule(teaching), [teaching]);

  const load = useCallback(async (scope: RuleScope) => {
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'load', seq: my });
    try {
      dispatch({ type: 'loaded', seq: my, history: await client.reportingRules(userId, scopeParam(scope)) });
    } catch (e) {
      dispatch({ type: 'failed', seq: my, message: errorMessage(e) });
    }
  }, [client, userId]);
  useEffect(() => { if (s.scope !== undefined) void load(s.scope); }, [s.scope, load]);

  const review = async () => {
    if (!draft || writing.current || s.pending) return;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'preview', seq: my });
    try {
      dispatch({ type: 'previewed', seq: my, preview: await client.previewReportingRule(draft) });
    } catch (e) {
      settle(e, my);
    }
  };
  const confirm = async () => {
    if (!draft || !s.preview || !canConfirm(s) || writing.current) return;
    writing.current = true;
    const my = ++seq.current;
    dispatch({ type: 'start', kind: 'publish', seq: my });
    try {
      dispatch({ type: 'published', seq: my, history: await client.publishReportingRule({ draft: s.preview.draft, confirmation: s.preview.confirmation, confirm: true }) });
    } catch (e) {
      settle(e, my);
    } finally {
      writing.current = false;
    }
  };
  const settle = (e: unknown, my: number) => {
    if (my !== seq.current) return; // A stale 409 must not restart a load in the previous scope.
    if (e instanceof ApiRequestError && e.status === 409) {
      dispatch({ type: 'conflict', seq: my });
      if (s.scope !== undefined) void load(s.scope);
    } else dispatch({ type: 'failed', seq: my, message: errorMessage(e) });
  };

  const loading = s.scope !== undefined && !s.history && !s.error;
  const locked = s.pending?.kind === 'publish';
  return (
    <div className="flex flex-col gap-5">
      {suggestion && <TeachingSuggestion text={teaching ?? ''} suggestion={suggestion} ready={!!s.history && !locked}
        onUse={() => dispatch({ type: 'edit', rule: applySuggestion(s.rule, suggestion) })} />}
      <ScopePicker clients={clients} scope={s.scope} disabled={locked} onChange={scope => dispatch({ type: 'scope', scope })} />
      {s.scope === undefined ? (
        <p className="text-[13px] text-muted">Choose the agency default or one client before you change anything.</p>
      ) : loading ? <Skeleton className="h-40" /> : !s.history ? (
        <Notice tone="danger" action={<Button size="sm" onClick={() => void load(s.scope!)}>Try again</Button>}>{s.error ?? 'Could not load these settings.'}</Notice>
      ) : (
        <>
          <RuleStatus history={s.history} />
          <RuleControls rule={s.rule} disabled={locked} onChange={rule => dispatch({ type: 'edit', rule })} />
          {s.notice && <Notice tone={s.notice.tone}>{s.notice.text}</Notice>}
          {s.error && <Notice tone="danger">{s.error}</Notice>}
          {!s.preview && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" disabled={!draft || !!s.pending} busy={s.pending?.kind === 'preview'} onClick={() => void review()}>Review change</Button>
              {(s.dirty || s.restore !== null) && <Button variant="ghost" disabled={locked} onClick={() => dispatch({ type: 'discard' })}>Discard</Button>}
              {draft ? <span className="text-[12.5px] text-muted">{changeSummary(draft)}</span>
                : s.dirty && <span className="text-[12.5px] text-muted">These match the published version.</span>}
            </div>
          )}
          {s.preview && draft && (
            <RulePreview preview={s.preview} reviewed={s.reviewed} busy={locked} canPublish={canConfirm(s)}
              onReviewed={value => dispatch({ type: 'reviewed', value })} onConfirm={() => void confirm()} onCancel={() => dispatch({ type: 'discard' })} />
          )}
          <RuleHistory history={s.history} pendingRestore={s.restore} disabled={!!s.pending}
            onRestore={version => dispatch({ type: 'restore', version })} />
        </>
      )}
    </div>
  );
}

export function TeachingSuggestion({ text, suggestion, ready, onUse }: { text: string; suggestion: RuleSuggestion; ready: boolean; onUse: () => void }) {
  return (
    <section aria-label="Your note" className="rounded-xl border border-line bg-sunken/60 px-3.5 py-3">
      <p className="text-[12px] font-medium text-muted">Your note stays in this browser’s chat draft</p>
      <blockquote className="mt-1 whitespace-pre-wrap text-[13.5px] leading-relaxed [overflow-wrap:anywhere]">{text}</blockquote>
      {suggestion.status === 'suggested' ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] text-muted">Suggested:</span>
          {suggestion.labels.map(l => <Tag key={l} tone="accent">{l}</Tag>)}
          <Button size="sm" className="ml-auto" disabled={!ready} onClick={onUse} title={ready ? undefined : 'Choose where this applies first'}>Use these choices</Button>
        </div>
      ) : (
        <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-warn"><Icon name="info" size={14} className="mt-[2px] shrink-0" />Needs manual review. {suggestion.reason}</p>
      )}
    </section>
  );
}

export function ScopePicker({ clients, scope, onChange, disabled }: { clients: Client[]; scope: RuleScope | undefined; onChange: (s: RuleScope) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">Applies to</label>
      <Select id={id} disabled={disabled} value={scope === undefined ? '' : scope ?? 'agency'}
        onChange={e => { const v = e.target.value; if (v) onChange(v === 'agency' ? null : v); }}>
        <option value="" disabled>Choose agency or one client</option>
        <option value="agency">Agency default · all clients without an override</option>
        {clients.map(c => <option key={c.id} value={c.id}>#{c.ordinal} · {c.name} only</option>)}
      </Select>
    </div>
  );
}

export function RuleStatus({ history }: { history: ReportingRuleHistory }) {
  const { effective, target } = history;
  const head = headOf(history);
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]" role="status">
      <span className="text-muted">In use now:</span>
      <Tag tone={effective.source === 'default' ? 'neutral' : 'accent'}>{SOURCE_LABEL[effective.source]}{effective.version ? ` v${effective.version}` : ''}</Tag>
      {target.clientId && (head.rule
        ? <span className="text-muted">This client has its own override (v{head.version}).</span>
        : <span className="text-muted">This client inherits the agency setting{target.agencyVersion ? ` (v${target.agencyVersion})` : ''}.</span>)}
    </div>
  );
}

const ORDERS = (Object.keys(ORDER_LABEL) as ReportingRule['order'][]).map(id => ({ id, label: ORDER_LABEL[id] }));
export function RuleControls({ rule, onChange, disabled }: { rule: ReportingRule; onChange: (r: ReportingRule) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-3.5 rounded-xl border border-line p-3.5">
      <legend className="px-1 text-[13px] font-medium">Report layout</legend>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] text-muted">Lead with</span>
        <Segmented label="Lead with" size="sm" className="max-w-full flex-wrap" options={ORDERS} value={rule.order} onChange={order => onChange(chooseOrder(rule, order))} />
      </div>
      <Checkbox label="Show Square collections separately" disabled={disabled || rule.order === 'collections_first'}
        description={rule.order === 'collections_first' ? 'Required for collections first. Choose another order to turn this off.' : 'Include permitted collections alongside booking value.'}
        checked={rule.includeCollections} onChange={includeCollections => onChange({ ...rule, includeCollections })} />
      <Checkbox label="Break out DM bookings" description="DM bookings still count in the total." disabled={disabled}
        checked={rule.separateDm} onChange={separateDm => onChange({ ...rule, separateDm })} />
    </fieldset>
  );
}

export function RulePreview({ preview, reviewed, busy, canPublish, onReviewed, onConfirm, onCancel }: {
  preview: ReportingRulePreview; reviewed: boolean; busy: boolean; canPublish: boolean;
  onReviewed: (v: boolean) => void; onConfirm: () => void; onCancel: () => void;
}) {
  const side = (title: string, part: ReportingRulePreview['before']) => (
    <div className="min-w-0 flex-1 rounded-lg border border-line bg-surface p-3">
      <p className="mb-1.5 text-[12px] font-medium text-muted">{title} · {SOURCE_LABEL[part.effective.source]}{part.effective.version ? ` v${part.effective.version}` : ''}</p>
      <ul className="flex flex-col gap-1 text-[13px] leading-snug">{part.lines.map((l, i) => <li key={i} className="[overflow-wrap:anywhere]">{l}</li>)}</ul>
    </div>
  );
  return (
    <section aria-label="Review change" className="flex flex-col gap-3 rounded-xl border border-accent-line bg-accent-soft/40 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-[13.5px] font-medium">{changeSummary(preview.draft)}</p>
        <Tag>Synthetic example, not client data</Tag>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">{side('Before', preview.before)}{side('After', preview.after)}</div>
      <Checkbox checked={reviewed} disabled={busy} onChange={onReviewed} label="I reviewed the before and after" />
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" disabled={!canPublish} busy={busy} onClick={onConfirm}>
          {preview.draft.change.kind === 'restore' ? 'Confirm restore' : 'Confirm and publish'}
        </Button>
      </div>
    </section>
  );
}

export function RuleHistory({ history, pendingRestore, disabled, onRestore }: { history: ReportingRuleHistory; pendingRestore: number | null; disabled?: boolean; onRestore: (v: number) => void }) {
  const head = headOf(history);
  const scope = history.target.clientId;
  const restorable = (r: ReportingRuleRevision) => r.version !== head.version && !(r.rule === null ? head.rule === null : sameRule(r.rule, head.rule));
  return (
    <section aria-label="Version history" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13.5px] font-medium">Version history</h3>
        <Button size="sm" variant="ghost" disabled={disabled || head.rule === null || pendingRestore === 0} onClick={() => onRestore(0)}>
          <Icon name="refresh" size={13} />{scope ? 'Reset to v0 · inherit agency' : 'Reset to v0 · neutral'}
        </Button>
      </div>
      {history.revisions.length === 0 ? <p className="text-[13px] text-muted">No versions yet. {revisionNote({ version: 0, rule: null, createdAt: '', restoredVersion: null }, scope)}</p> : (
        <ol className="divide-y divide-line border-y border-line">
          {history.revisions.map(r => (
            <li key={r.version} className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]', pendingRestore === r.version && 'bg-accent-soft/40')}>
              <span className="tabular w-8 shrink-0 font-medium">v{r.version}</span>
              <span className="min-w-0 flex-1 text-muted [overflow-wrap:anywhere]">{revisionNote(r, scope)}</span>
              {r.createdAt && <span className="text-[12px] text-faint">{dateTime(r.createdAt)}</span>}
              {r.version === head.version ? <Tag tone="ok">Current</Tag>
                : r.version > 0 && <Button size="sm" variant="ghost" disabled={disabled || !restorable(r) || pendingRestore === r.version} onClick={() => onRestore(r.version)}>Restore</Button>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
