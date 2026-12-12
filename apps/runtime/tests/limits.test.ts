import { describe, expect, test } from 'bun:test';
import type { ChangeStep } from '@koup-agents/contracts';
import { DEFAULT_LIMITS } from '../src/settings.ts';
import { entityKey, evaluateChange, fieldKey, needsHuman, requiredPower, type EntityInfo, type EvalContext } from '../src/gate/limits.ts';
import { buildRevertRequests, buildSimulatedRequests } from '../src/gate/simulate.ts';

const CLIENT = 'c0000000-0000-4000-8000-000000000001';
const AS1 = 'a0000000-0000-4000-8000-000000000001';
const AS2 = 'a0000000-0000-4000-8000-000000000002';
const AD1 = 'd0000000-0000-4000-8000-000000000001';
const ent = (type: EntityInfo['type'], id: string, budget: number | null, status = 'ACTIVE'): EntityInfo => ({ id, type, clientId: CLIENT, externalId: `ext_${id.slice(-2)}`, name: `${type} ${id.slice(-2)}`, status, dailyBudget: budget });

function ctx(over: Partial<EvalContext> = {}): EvalContext {
  const entities = new Map<string, EntityInfo>();
  for (const e of [ent('ad_set', AS1, 100), ent('ad_set', AS2, 100), ent('ad', AD1, null)]) entities.set(entityKey(e.type, e.id), e);
  return { limits: DEFAULT_LIMITS, origin: 'handoff', currency: 'INR', clientId: CLIENT, entities, simulated: new Map(), baselineToday: new Map(), changesTodayForClient: 0, now: new Date('2026-12-12T10:00:00Z'), ...over };
}
const setBudget = (id: string, v: number): ChangeStep => ({ action: 'set_daily_budget', entityType: 'ad_set', entityId: id, params: { newDailyBudget: v } });
const pause = (id: string): ChangeStep => ({ action: 'pause_ad', entityType: 'ad', entityId: id, params: {} });

describe('hard limits', () => {
  test('a pause is small and auto-applies', () => {
    const ev = evaluateChange([pause(AD1)], ctx());
    expect(ev.ok).toBe(true);
    expect(needsHuman(ev, 'approve')).toBe(false);
    expect(ev.steps[0]).toMatchObject({ field: 'status', after: 'PAUSED' });
  });

  test('+10% on 100 is within the auto-apply limit', () => {
    const ev = evaluateChange([setBudget(AS1, 110)], ctx());
    expect(ev.ok).toBe(true);
    expect(ev.steps[0]).toMatchObject({ before: 100, after: 110, deltaAbs: 10, deltaPctToday: 10 });
    expect(needsHuman(ev, 'approve')).toBe(false);
  });

  test('+50% needs a human; own_clients can approve up to accountManagerMaxPct', () => {
    const ev = evaluateChange([setBudget(AS1, 150)], ctx());
    expect(ev.ok).toBe(true);
    expect(needsHuman(ev, 'approve')).toBe(true);
    expect(requiredPower(ev, DEFAULT_LIMITS)).toBe('own_clients');
  });

  test('100 -> 300 needs a human and requires "all"', () => {
    const ev = evaluateChange([setBudget(AS1, 300)], ctx());
    expect(ev.ok).toBe(true);
    expect(ev.steps[0]!.deltaPctToday).toBe(200);
    expect(requiredPower(ev, DEFAULT_LIMITS)).toBe('all');
  });

  test('above blockAbovePctPerDay is blocked', () => {
    const ev = evaluateChange([setBudget(AS1, 500)], ctx());
    expect(ev.ok).toBe(false);
    expect(ev.blockedReasons.join()).toContain('hard limit');
  });

  test('absolute cap per currency forces a human even at a low percentage', () => {
    const big = ent('ad_set', AS1, 100000);
    const c = ctx(); c.entities.set(entityKey('ad_set', AS1), big);
    const ev = evaluateChange([setBudget(AS1, 105000)], c); // +5% but 5000 INR > 4000 cap
    expect(ev.ok).toBe(true);
    expect(ev.humanReasons.join()).toContain('auto-apply cap');
  });

  test('cumulative change today uses the first-applied baseline', () => {
    const c = ctx({ baselineToday: new Map([[fieldKey('ad_set', AS1, 'daily_budget'), 100]]), simulated: new Map([[fieldKey('ad_set', AS1, 'daily_budget'), 115]]) });
    const ev = evaluateChange([setBudget(AS1, 130)], c);
    expect(ev.steps[0]).toMatchObject({ before: 115, after: 130, deltaPctToday: 30 });
    expect(needsHuman(ev, 'approve')).toBe(true);
  });

  test('simulated state wins over the data row for "before"', () => {
    const ev = evaluateChange([setBudget(AS1, 60)], ctx({ simulated: new Map([[fieldKey('ad_set', AS1, 'daily_budget'), 50]]) }));
    expect(ev.steps[0]!.before).toBe(50);
  });

  test('budget <= 0, unknown entity, disallowed action and the daily change cap block', () => {
    expect(evaluateChange([setBudget(AS1, 0)], ctx()).ok).toBe(false);
    expect(evaluateChange([setBudget('a0000000-0000-4000-8000-0000000000ff', 10)], ctx()).blockedReasons.join()).toContain('not in this client');
    expect(evaluateChange([pause(AD1)], ctx({ limits: { ...DEFAULT_LIMITS, allowedActions: ['set_daily_budget'] } })).ok).toBe(false);
    expect(evaluateChange([pause(AD1)], ctx({ changesTodayForClient: 5 })).ok).toBe(false);
  });

  test('an entity of another client is blocked', () => {
    const c = ctx(); c.entities.set(entityKey('ad_set', AS1), { ...ent('ad_set', AS1, 100), clientId: 'c0000000-0000-4000-8000-000000000002' });
    expect(evaluateChange([setBudget(AS1, 105)], c).ok).toBe(false);
  });

  test('client_group origin always needs a human', () => {
    const ev = evaluateChange([pause(AD1)], ctx({ origin: 'client_group' }));
    expect(ev.ok).toBe(true);
    expect(needsHuman(ev, 'approve')).toBe(true);
  });

  test('a needs_human verdict forces a human, a non-auto action too', () => {
    expect(needsHuman(evaluateChange([pause(AD1)], ctx()), 'needs_human')).toBe(true);
    const ev = evaluateChange([{ action: 'resume_ad', entityType: 'ad', entityId: AD1, params: {} }], ctx());
    expect(needsHuman(ev, 'approve')).toBe(true);
  });

  test('move_budget evaluates both ad sets and builds two requests', () => {
    const steps: ChangeStep[] = [{ action: 'move_budget', entityType: 'ad_set', entityId: AS1, params: { toEntityId: AS2, amountDaily: 10 } }];
    const c = ctx();
    const ev = evaluateChange(steps, c);
    expect(ev.ok).toBe(true);
    expect(ev.steps.map((s) => [s.entityId, s.after])).toEqual([[AS1, 90], [AS2, 110]]);
    const reqs = buildSimulatedRequests(steps, c.entities, ev.steps, 'v21.0');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]).toMatchObject({ system: 'meta', method: 'POST', url: `https://graph.facebook.com/v21.0/ext_01`, body: { daily_budget: 9000 } });
    expect(reqs[1]!.body).toEqual({ daily_budget: 11000 });
    const revert = buildRevertRequests(ev.steps, c.entities, 'v21.0');
    expect(revert.map((r) => r.body)).toEqual([{ daily_budget: 10000 }, { daily_budget: 10000 }]);
  });

  test('targeting is JSON in the body and always needs a human', () => {
    const steps: ChangeStep[] = [{ action: 'update_location_targeting', entityType: 'ad_set', entityId: AS1, params: { includeCities: ['Pune', 'Mumbai'] } }];
    const c = ctx();
    const ev = evaluateChange(steps, c);
    expect(needsHuman(ev, 'approve')).toBe(true);
    const [r] = buildSimulatedRequests(steps, c.entities, ev.steps, 'v21.0');
    expect(JSON.parse(r!.body.targeting as string)).toEqual({ geo_locations: { cities: [{ name: 'Pune' }, { name: 'Mumbai' }] } });
  });
});
