'use client';
import type { ChangeRequest, ChangeStep, StepEvaluation, WatchdogCheck } from '@koup-agents/contracts';
import { ACTION_LABEL, agentName, CHANGE_STATUS_LABEL, dateTime, display, money, pct } from '@/lib/format';
import { CodeBlock, Disclosure, Dot, Facts, Notice, SectionLabel, Tag, cx, type Tone } from '../ui';
import { Icon } from '../icons';

export const CHANGE_TONE: Record<ChangeRequest['status'], Tone> = {
  submitted: 'neutral', blocked: 'danger', reviewing: 'accent', awaiting_approval: 'warn', approved: 'ok', rejected: 'danger',
  expired: 'lock', applied_simulated: 'ok', confirmed: 'ok', rolled_back_simulated: 'warn',
};
export const RISK_TONE: Record<'low' | 'medium' | 'high', Tone> = { low: 'ok', medium: 'warn', high: 'danger' };

export function ChangeStatusBadge({ status }: { status: ChangeRequest['status'] }) {
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px] text-muted"><Dot tone={CHANGE_TONE[status]} />{CHANGE_STATUS_LABEL[status]}</span>;
}

const ENTITY: Record<ChangeStep['entityType'], string> = { ad: 'ad', ad_set: 'ad set', campaign: 'campaign' };
const nameOf = (s: ChangeStep) => (s.entityName ? `“${s.entityName}”` : `${ENTITY[s.entityType]} ${s.entityId.slice(0, 8)}`);

/** One sentence in plain words for a step. */
export function describeStep(s: ChangeStep, ev?: StepEvaluation, currency?: string | null): string {
  const p = s.params as Record<string, unknown>;
  const cur = ev?.currency ?? currency ?? null;
  switch (s.action) {
    case 'pause_ad': case 'pause_ad_set': return `Pause the ${ENTITY[s.entityType]} ${nameOf(s)}`;
    case 'resume_ad': case 'resume_ad_set': return `Turn the ${ENTITY[s.entityType]} ${nameOf(s)} back on`;
    case 'set_daily_budget': {
      const after = money(p.newDailyBudget as number, cur);
      return ev && typeof ev.before === 'number' ? `${(p.newDailyBudget as number) >= ev.before ? 'Raise' : 'Lower'} the daily budget of ${nameOf(s)} to ${after}/day` : `Set the daily budget of ${nameOf(s)} to ${after}/day`;
    }
    case 'move_budget': return `Move ${money(p.amountDaily as number, cur)}/day from ${nameOf(s)} to ad set ${String(p.toEntityId).slice(0, 8)}`;
    case 'update_location_targeting': {
      const inc = (p.includeCities as string[] | undefined) ?? [], exc = (p.excludeCities as string[] | undefined) ?? [];
      return `Target ${inc.join(', ') || 'no cities'}${exc.length ? `, excluding ${exc.join(', ')}` : ''} on ${nameOf(s)}`;
    }
    default: return `${ACTION_LABEL[s.action]} on ${nameOf(s)}`;
  }
}
export function changeHeadline(cr: ChangeRequest): string {
  if (!cr.steps.length) return 'Empty change';
  const first = describeStep(cr.steps[0], cr.evaluation?.steps.find((e) => e.stepIndex === 0));
  return cr.steps.length > 1 ? `${first}, and ${cr.steps.length - 1} more step${cr.steps.length > 2 ? 's' : ''}` : first;
}

const fmtVal = (v: unknown, field: StepEvaluation['field'], cur: string | null) => {
  if (v == null) return 'unknown';
  if (field === 'daily_budget' && typeof v === 'number') return money(v, cur);
  if (field === 'targeting' && Array.isArray(v)) return v.join(', ') || 'none';
  if (field === 'status' && typeof v === 'string') return v.toLowerCase();
  return display(v);
};

/** Before -> after for each step. */
export function StepsTable({ cr }: { cr: ChangeRequest }) {
  const evs = cr.evaluation?.steps ?? [];
  return (
    <ol className="flex flex-col divide-y divide-line rounded-xl border border-line">
      {cr.steps.map((s, i) => {
        const ev = evs.find((e) => e.stepIndex === i);
        const over = ev?.deltaPctToday != null && Math.abs(ev.deltaPctToday) > 20;
        return (
          <li key={i} className="px-4 py-3">
            <p className="text-[14px] leading-snug text-fg">{describeStep(s, ev)}</p>
            <p className="mt-0.5 text-[12px] text-faint">{ACTION_LABEL[s.action]} · {ENTITY[s.entityType]}{ev ? ` · ${ev.field.replace('_', ' ')}` : ''}</p>
            {ev ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
                <span className="tabular text-muted line-through decoration-faint/60">{fmtVal(ev.before, ev.field, ev.currency)}</span>
                <Icon name="arrowRight" size={13} className="text-faint" />
                <span className="tabular font-medium text-fg">{fmtVal(ev.after, ev.field, ev.currency)}</span>
                {(ev.deltaAbs != null || ev.deltaPctToday != null) && (
                  <span className={cx('tabular ml-auto text-[12.5px]', over ? 'text-warn' : 'text-muted')}>
                    {ev.deltaAbs != null && `${ev.deltaAbs > 0 ? '+' : ''}${money(ev.deltaAbs, ev.currency)}`}{ev.deltaAbs != null && ev.deltaPctToday != null && ' · '}{ev.deltaPctToday != null && `${pct(ev.deltaPctToday)} today`}
                  </span>
                )}
              </div>
            ) : <p className="mt-1.5 text-[12.5px] text-faint">Not evaluated yet</p>}
          </li>
        );
      })}
    </ol>
  );
}

function Block({ label, children, right }: { label: string; children: React.ReactNode; right?: React.ReactNode }) {
  return <section aria-label={label} className="border-t border-line pt-4"><SectionLabel className="mb-2.5" right={right}>{label}</SectionLabel>{children}</section>;
}

/** Evaluation, review and simulated-apply sections. Used in approvals and the card drawer. */
export function ChangeView({ cr, watchdog, showSteps = true, showMeta = true }: { cr: ChangeRequest; watchdog?: WatchdogCheck[]; showSteps?: boolean; showMeta?: boolean }) {
  const ev = cr.evaluation, rv = cr.review;
  return (
    <div className="flex flex-col gap-5">
      {showMeta && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
          <ChangeStatusBadge status={cr.status} />
          <span>Proposed by {agentName(cr.proposedByAgentId)} for {cr.clientName} · {dateTime(cr.createdAt)}</span>
          {cr.origin === 'client_group' && <Tag tone="warn" title="Changes that start in the client group always need a person">From the client group</Tag>}
        </div>
      )}
      {showSteps && <StepsTable cr={cr} />}

      <div className="grid gap-4 sm:grid-cols-2">
        <div><SectionLabel className="mb-1">Why</SectionLabel><p className="text-[14px] leading-relaxed">{cr.rationale}</p></div>
        <div><SectionLabel className="mb-1">Expected effect</SectionLabel><p className="text-[14px] leading-relaxed">{cr.expectedEffect}</p></div>
      </div>

      <Block label="Hard limits">
        {!ev && <p className="text-[13.5px] text-muted">Not evaluated yet.</p>}
        {ev && (
          <div className="flex flex-col gap-2 text-[13.5px]">
            <p className="flex items-center gap-2">
              <Icon name={ev.ok ? 'checkCircle' : 'xCircle'} size={16} className={ev.ok ? 'text-ok' : 'text-danger'} />
              <span className="font-medium">{ev.ok ? 'Within the hard limits' : 'Blocked by a hard limit'}</span>
              <span className="text-muted">· {ev.changesTodayForClient} change{ev.changesTodayForClient === 1 ? '' : 's'} today for this client</span>
            </p>
            {ev.blockedReasons.length > 0 && <ul className="ml-6 list-disc space-y-0.5 text-danger">{ev.blockedReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
            {ev.humanReasons.length > 0 && (
              <div className="ml-6"><p className="text-muted">A person must decide because:</p>
                <ul className="mt-0.5 list-disc space-y-0.5 pl-4">{ev.humanReasons.map((r, i) => <li key={i}>{r}</li>)}</ul></div>
            )}
            {ev.humanReasons.length === 0 && ev.blockedReasons.length === 0 && <p className="ml-6 text-muted">Small enough to apply without a person.</p>}
          </div>
        )}
      </Block>

      <Block label="Reviewer">
        {!rv && <p className="text-[13.5px] text-muted">No review yet.</p>}
        {rv && (
          <div className="flex flex-col gap-2 text-[13.5px]">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{rv.verdict === 'needs_human' ? 'Needs a person' : rv.verdict === 'approve' ? 'Recommends approval' : 'Recommends rejection'}</span>
              <span className="inline-flex items-center gap-1.5 text-muted"><Dot tone={RISK_TONE[rv.risk]} />{rv.risk} risk</span>
              <span className="text-faint">· {dateTime(rv.at)}</span>
            </p>
            {rv.reasons.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-fg/90">{rv.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
          </div>
        )}
      </Block>

      {cr.approval && (
        <Block label="Approval">
          <Facts rows={[
            ['Status', cr.approval.status[0].toUpperCase() + cr.approval.status.slice(1)],
            ['Who can approve', cr.approval.requiredPower === 'all' ? 'Owner or Ops (all clients)' : 'This client’s account manager, Owner or Ops'],
            ['Decided by', cr.approval.decidedByName ? `${cr.approval.decidedByName} · ${dateTime(cr.approval.decidedAt)}` : '–'],
            ['Note', cr.approval.note ?? '–'],
          ]} />
        </Block>
      )}

      {(cr.simulatedRequests || cr.appliedAt) && (
        <Block label="Simulated apply">
          <Notice tone="neutral" icon="info" title="Simulated, nothing was sent to Meta">
            This is the exact request that would have been sent{cr.appliedAt ? `, recorded ${dateTime(cr.appliedAt)}` : ''}.
          </Notice>
          {cr.simulatedRequests?.map((r, i) => (
            <div key={i} className="mt-3">
              <p className="break-all font-mono text-[12px] text-muted"><span className="font-semibold text-fg">{r.method}</span> {r.url}</p>
              <CodeBlock className="mt-1.5" value={r.body} maxH="max-h-48" />
              <p className="mt-1 text-[12px] text-faint">{r.note}</p>
            </div>
          ))}
        </Block>
      )}
      {watchdog && watchdog.length > 0 && (
        <Block label="Watchdog checks">
          <ul className="flex flex-col gap-1 text-[13.5px]">{watchdog.map((w) => (
            <li key={w.id} className="flex items-center gap-2"><Dot tone={w.result === 'ok' ? 'ok' : w.result === 'tripped' ? 'danger' : 'neutral'} /><span>{w.result.replace(/_/g, ' ')}</span><span className="text-faint">{dateTime(w.checkedAt)}</span></li>
          ))}</ul>
        </Block>
      )}
      <div className="flex flex-col gap-2 border-t border-line pt-4">
        <Disclosure label="Exact payload"><CodeBlock value={cr.steps} /></Disclosure>
        {ev && <Disclosure label="Raw hard-limit evaluation"><CodeBlock value={ev} /></Disclosure>}
      </div>
    </div>
  );
}
