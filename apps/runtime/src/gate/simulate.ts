// Simulated apply (SPEC 9.4 step 6). Builds the request that WOULD be sent to Meta. There is no HTTP client here: nothing is sent.
import type { ChangeStep, SimulatedRequest, StepEvaluation } from '@koup-agents/contracts';
import { entityKey, type EntityInfo } from './limits.ts';

export const toMinor = (major: number): number => Math.round(major * 100);

export function buildSimulatedRequests(steps: ChangeStep[], entities: Map<string, EntityInfo>, evals: StepEvaluation[], graphVersion: string): SimulatedRequest[] {
  const out: SimulatedRequest[] = [];
  const url = (e: EntityInfo | undefined, fallback: string) => `https://graph.facebook.com/${graphVersion}/${e?.externalId ?? fallback}`;
  steps.forEach((s, i) => {
    const e = entities.get(entityKey(s.entityType, s.entityId));
    const p = s.params as Record<string, unknown>;
    switch (s.action) {
      case 'pause_ad': case 'pause_ad_set':
        out.push({ system: 'meta', method: 'POST', url: url(e, s.entityId), body: { status: 'PAUSED' }, note: `${s.action} (${e?.name ?? s.entityId})` }); break;
      case 'resume_ad': case 'resume_ad_set':
        out.push({ system: 'meta', method: 'POST', url: url(e, s.entityId), body: { status: 'ACTIVE' }, note: `${s.action} (${e?.name ?? s.entityId})` }); break;
      case 'set_daily_budget':
        out.push({ system: 'meta', method: 'POST', url: url(e, s.entityId), body: { daily_budget: toMinor(Number(p.newDailyBudget)) }, note: `set_daily_budget (${e?.name ?? s.entityId})` }); break;
      case 'move_budget': {
        const to = entities.get(entityKey('ad_set', String(p.toEntityId)));
        const after = evals.filter((x) => x.stepIndex === i);
        const fromAfter = after.find((x) => x.entityId === s.entityId)?.after;
        const toAfter = after.find((x) => x.entityId === p.toEntityId)?.after;
        out.push({ system: 'meta', method: 'POST', url: url(e, s.entityId), body: { daily_budget: toMinor(Number(fromAfter)) }, note: `move_budget: reduce ${e?.name ?? s.entityId} by ${p.amountDaily}/day` });
        out.push({ system: 'meta', method: 'POST', url: url(to, String(p.toEntityId)), body: { daily_budget: toMinor(Number(toAfter)) }, note: `move_budget: raise ${to?.name ?? p.toEntityId} by ${p.amountDaily}/day` });
        break;
      }
      case 'update_location_targeting':
        out.push({ system: 'meta', method: 'POST', url: url(e, s.entityId), body: { targeting: JSON.stringify({ geo_locations: { cities: ((p.includeCities as string[]) ?? []).map((name) => ({ name })) } }) }, note: `update_location_targeting (${e?.name ?? s.entityId})` });
        break;
    }
  });
  return out;
}

/** Simulated revert for the watchdog: put the previous values back. */
export function buildRevertRequests(evals: StepEvaluation[], entities: Map<string, EntityInfo>, graphVersion: string): SimulatedRequest[] {
  const out: SimulatedRequest[] = [];
  for (const ev of evals) {
    const e = entities.get(entityKey(ev.entityType, ev.entityId));
    const url = `https://graph.facebook.com/${graphVersion}/${e?.externalId ?? ev.entityId}`;
    if (ev.field === 'daily_budget' && typeof ev.before === 'number') out.push({ system: 'meta', method: 'POST', url, body: { daily_budget: toMinor(ev.before) }, note: `revert: restore ${e?.name ?? ev.entityId} budget` });
    else if (ev.field === 'status' && typeof ev.before === 'string') out.push({ system: 'meta', method: 'POST', url, body: { status: ev.before.toUpperCase() === 'PAUSED' ? 'PAUSED' : 'ACTIVE' }, note: `revert: restore ${e?.name ?? ev.entityId} status` });
  }
  return out;
}
