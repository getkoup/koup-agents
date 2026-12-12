// Hard limits, in code (SPEC 9.4 steps 2 and 4). Pure: all data comes in through `ctx`, so it is unit-testable.
import type { ChangeAction, ChangeStep, HardLimitEvaluation, HardLimits, StepEvaluation, CardOrigin } from '@koup-agents/contracts';

export interface EntityInfo {
  id: string;
  type: 'ad' | 'ad_set' | 'campaign';
  clientId: string;
  externalId: string | null;
  name: string | null;
  status: string | null;
  dailyBudget: number | null;
}

export interface EvalContext {
  limits: HardLimits;
  origin: CardOrigin;
  currency: string | null;
  clientId: string;
  /** Entities by `${type}:${id}`; absent = not found in this client's scope. */
  entities: Map<string, EntityInfo>;
  /** Value now: simulated state wins over koup_data. Key `${type}:${id}:${field}`. */
  simulated: Map<string, unknown>;
  /** Value before the first change applied today. Key as above. Absent = no change today. */
  baselineToday: Map<string, unknown>;
  changesTodayForClient: number;
  now: Date;
}

export const entityKey = (type: string, id: string) => `${type}:${id}`;
export const fieldKey = (type: string, id: string, field: string) => `${type}:${id}:${field}`;

const STATUS_AFTER: Record<string, string> = { pause_ad: 'PAUSED', pause_ad_set: 'PAUSED', resume_ad: 'ACTIVE', resume_ad_set: 'ACTIVE' };

export function currentBudget(e: EntityInfo, ctx: EvalContext): number | null {
  const sim = ctx.simulated.get(fieldKey(e.type, e.id, 'daily_budget'));
  return typeof sim === 'number' ? sim : e.dailyBudget;
}
export function currentStatus(e: EntityInfo, ctx: EvalContext): unknown {
  return ctx.simulated.has(fieldKey(e.type, e.id, 'status')) ? ctx.simulated.get(fieldKey(e.type, e.id, 'status')) : e.status;
}

function budgetEval(stepIndex: number, e: EntityInfo, ctx: EvalContext, after: number): StepEvaluation {
  const before = currentBudget(e, ctx);
  const base = ctx.baselineToday.get(fieldKey(e.type, e.id, 'daily_budget'));
  const baseline = typeof base === 'number' ? base : before;
  const deltaAbs = before == null ? null : round(after - before);
  const deltaPctToday = baseline == null || baseline === 0 ? null : round(((after - baseline) / baseline) * 100);
  return { stepIndex, entityType: e.type, entityId: e.id, field: 'daily_budget', before, after, deltaAbs, deltaPctToday, currency: ctx.currency };
}
const round = (n: number) => Math.round(n * 100) / 100;

/** Evaluate every step. Never throws on bad input: problems become blockedReasons. */
export function evaluateChange(steps: ChangeStep[], ctx: EvalContext): HardLimitEvaluation {
  const { limits } = ctx;
  const blocked: string[] = [];
  const human: string[] = [];
  const evals: StepEvaluation[] = [];
  const allowed = new Set<string>(limits.allowedActions);
  const auto = new Set<string>(limits.autoApplyActions);

  if (ctx.changesTodayForClient >= limits.maxChangesPerClientPerDay) {
    blocked.push(`client already has ${ctx.changesTodayForClient} changes today (limit ${limits.maxChangesPerClientPerDay})`);
  }
  if (steps.length < 1 || steps.length > 5) blocked.push('a change needs between 1 and 5 steps');

  steps.forEach((s, i) => {
    const tag = `step ${i + 1} (${s.action})`;
    if (!allowed.has(s.action)) blocked.push(`${tag}: action is not allowed`);
    if (!auto.has(s.action) && allowed.has(s.action)) human.push(`${tag}: action needs a person`);

    const ent = ctx.entities.get(entityKey(s.entityType, s.entityId));
    if (!ent || ent.clientId !== ctx.clientId) { blocked.push(`${tag}: ${s.entityType} is not in this client`); return; }

    const p = s.params as Record<string, unknown>;
    switch (s.action as ChangeAction) {
      case 'pause_ad': case 'resume_ad': case 'pause_ad_set': case 'resume_ad_set': {
        const wantType = s.action.endsWith('_ad') ? 'ad' : 'ad_set';
        if (s.entityType !== wantType) { blocked.push(`${tag}: needs an ${wantType}`); return; }
        evals.push({ stepIndex: i, entityType: ent.type, entityId: ent.id, field: 'status', before: currentStatus(ent, ctx), after: STATUS_AFTER[s.action], deltaAbs: null, deltaPctToday: null, currency: null });
        break;
      }
      case 'set_daily_budget': {
        const nb = typeof p.newDailyBudget === 'number' ? p.newDailyBudget : NaN;
        if (s.entityType === 'ad') { blocked.push(`${tag}: budgets live on ad sets or campaigns`); return; }
        if (!Number.isFinite(nb)) { blocked.push(`${tag}: newDailyBudget missing`); return; }
        if (nb <= 0) blocked.push(`${tag}: budget would be zero or negative`);
        evals.push(budgetEval(i, ent, ctx, nb));
        break;
      }
      case 'move_budget': {
        const amount = typeof p.amountDaily === 'number' ? p.amountDaily : NaN;
        const toId = typeof p.toEntityId === 'string' ? p.toEntityId : '';
        const to = ctx.entities.get(entityKey('ad_set', toId));
        if (s.entityType !== 'ad_set') { blocked.push(`${tag}: moves budget between ad sets`); return; }
        if (!to || to.clientId !== ctx.clientId) { blocked.push(`${tag}: target ad set is not in this client`); return; }
        if (!(amount > 0)) { blocked.push(`${tag}: amountDaily must be positive`); return; }
        const fromBefore = currentBudget(ent, ctx);
        const toBefore = currentBudget(to, ctx);
        if (fromBefore == null || toBefore == null) { blocked.push(`${tag}: current budget unknown`); return; }
        if (fromBefore - amount <= 0) blocked.push(`${tag}: source budget would be zero or negative`);
        const a = budgetEval(i, ent, ctx, fromBefore - amount);
        const b = budgetEval(i, to, ctx, toBefore + amount);
        a.deltaAbs = -amount; b.deltaAbs = amount;
        evals.push(a, b);
        break;
      }
      case 'update_location_targeting': {
        if (s.entityType !== 'ad_set') { blocked.push(`${tag}: targeting lives on ad sets`); return; }
        const inc = Array.isArray(p.includeCities) ? (p.includeCities as unknown[]).filter((x) => typeof x === 'string') : [];
        if (inc.length === 0) { blocked.push(`${tag}: includeCities is empty`); return; }
        const before = ctx.simulated.get(fieldKey(ent.type, ent.id, 'targeting')) ?? null;
        evals.push({ stepIndex: i, entityType: ent.type, entityId: ent.id, field: 'targeting', before, after: { includeCities: inc, excludeCities: p.excludeCities ?? [] }, deltaAbs: null, deltaPctToday: null, currency: null });
        break;
      }
    }
  });

  const cur = ctx.currency ?? '';
  const absCap = limits.autoApplyMaxAbsDelta[cur] ?? limits.autoApplyMaxAbsDelta.default ?? 50;
  for (const e of evals) {
    const tag = `step ${e.stepIndex + 1}`;
    if (e.deltaPctToday != null && Math.abs(e.deltaPctToday) > limits.blockAbovePctPerDay) blocked.push(`${tag}: ${e.deltaPctToday}% change today is above the ${limits.blockAbovePctPerDay}% hard limit`);
    if (e.deltaPctToday != null && Math.abs(e.deltaPctToday) > limits.humanAbovePctPerDay) human.push(`${tag}: ${e.deltaPctToday}% change today is above ${limits.humanAbovePctPerDay}%`);
    if (e.field === 'daily_budget' && e.deltaPctToday == null) human.push(`${tag}: no baseline budget to compare with`);
    if (e.deltaAbs != null && Math.abs(e.deltaAbs) > absCap) human.push(`${tag}: ${Math.abs(e.deltaAbs)} ${cur || 'units'} per day is above the ${absCap} auto-apply cap`);
    if (e.field === 'targeting') human.push(`${tag}: targeting change needs a person`);
  }
  if (ctx.origin === 'client_group') human.push('the request started in the client group, so a person must approve');

  return {
    ok: blocked.length === 0,
    blockedReasons: dedupe(blocked),
    humanReasons: dedupe(human),
    steps: evals,
    changesTodayForClient: ctx.changesTodayForClient,
    evaluatedAt: ctx.now.toISOString(),
  };
}

const dedupe = (a: string[]) => [...new Set(a)];

/** The largest |pct| in an evaluation decides who may approve. */
export function requiredPower(ev: HardLimitEvaluation, limits: HardLimits): 'own_clients' | 'all' {
  const max = Math.max(0, ...ev.steps.map((s) => (s.deltaPctToday == null ? 0 : Math.abs(s.deltaPctToday))));
  return max > limits.accountManagerMaxPct ? 'all' : 'own_clients';
}

/** needs_human, combining the code evaluation with the reviewer verdict (SPEC 9.4 step 4). */
export function needsHuman(ev: HardLimitEvaluation, verdict: 'approve' | 'needs_human' | 'reject' | null): boolean {
  return ev.humanReasons.length > 0 || verdict === 'needs_human';
}
