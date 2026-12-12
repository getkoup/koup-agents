// The safety gate: the `safety_check` code agent, run on each change_proposal card (SPEC 9.4).
// Order: kill switch -> hard limits -> independent reviewer run -> (auto | approval) -> simulated apply -> follow-up hand-off.
import type { ChangeStep, HardLimitEvaluation, HardLimits, ReviewVerdict, StepEvaluation, SimulatedRequest, User } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { canApprove, userClientIds } from '../access.ts';
import { cardEvent, createCard, loadCard } from '../cards.ts';
import type { Config } from '../config.ts';
import { db, withActingUser, type Q } from '../db.ts';
import { publish, TOPIC } from '../hub.ts';
import { getHardLimits, isKillSwitchOn } from '../settings.ts';
import { conflict, dateInTz, forbidden, HttpError, log, notFound, type Row } from '../util.ts';
import { entityKey, evaluateChange, fieldKey, needsHuman, requiredPower, type EntityInfo, type EvalContext } from './limits.ts';
import { buildRevertRequests, buildSimulatedRequests } from './simulate.ts';

type EntityType = 'ad' | 'ad_set' | 'campaign';

function collectEntityRefs(steps: ChangeStep[]): { type: EntityType; id: string }[] {
  const seen = new Map<string, { type: EntityType; id: string }>();
  for (const s of steps) {
    seen.set(entityKey(s.entityType, s.entityId), { type: s.entityType, id: s.entityId });
    const p = s.params as Record<string, unknown>;
    if (s.action === 'move_budget' && typeof p.toEntityId === 'string') seen.set(entityKey('ad_set', p.toEntityId), { type: 'ad_set', id: p.toEntityId });
  }
  return [...seen.values()];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Read entities through the scoped views, as the acting user restricted to the client. */
export async function loadEntities(actingUserId: string, clientId: string, steps: ChangeStep[]): Promise<Map<string, EntityInfo>> {
  const refs = collectEntityRefs(steps).filter((r) => UUID.test(r.id));
  const out = new Map<string, EntityInfo>();
  if (refs.length === 0) return out;
  await withActingUser(actingUserId, [clientId], async (tx) => {
    const ids = (t: EntityType) => refs.filter((r) => r.type === t).map((r) => r.id);
    const num = (v: unknown) => (v == null ? null : Number(v));
    if (ids('ad').length) {
      for (const r of await tx`select id, client_id, external_id, name, status from koup_data.ads where id = any(${ids('ad')}::uuid[])`)
        out.set(entityKey('ad', r.id), { id: r.id, type: 'ad', clientId: r.client_id, externalId: r.external_id, name: r.name, status: r.status, dailyBudget: null });
    }
    if (ids('ad_set').length) {
      for (const r of await tx`select id, client_id, external_id, name, status, daily_budget from koup_data.ad_sets where id = any(${ids('ad_set')}::uuid[])`)
        out.set(entityKey('ad_set', r.id), { id: r.id, type: 'ad_set', clientId: r.client_id, externalId: r.external_id, name: r.name, status: r.status, dailyBudget: num(r.daily_budget) });
    }
    if (ids('campaign').length) {
      for (const r of await tx`select id, client_id, external_id, name, status, daily_budget from koup_data.campaigns where id = any(${ids('campaign')}::uuid[])`)
        out.set(entityKey('campaign', r.id), { id: r.id, type: 'campaign', clientId: r.client_id, externalId: r.external_id, name: r.name, status: r.status, dailyBudget: num(r.daily_budget) });
    }
  });
  return out;
}

async function buildContext(cr: Row, cfg: Config, limits: HardLimits, steps: ChangeStep[], selfId: string | null): Promise<EvalContext> {
  const q = db();
  const entities = await loadEntities(cr.acting_user_id, cr.client_id, steps);
  const refs = [...entities.values()];
  const simulated = new Map<string, unknown>();
  if (refs.length) {
    const rows = await q`select entity_type, entity_id, field, value from app.simulated_entity_state where entity_id = any(${refs.map((e) => e.id)}::uuid[])`;
    for (const r of rows) simulated.set(fieldKey(r.entity_type, r.entity_id, r.field), r.value);
  }
  const today = dateInTz(cfg.timezone);
  const appliedToday = await q`
    select id, evaluation, applied_at from app.change_request
    where client_id = ${cr.client_id} and applied_at is not null and status in ('applied_simulated','confirmed','rolled_back_simulated')
      and applied_at >= (${today}::date)::timestamp at time zone ${cfg.timezone} order by applied_at asc`;
  const baselineToday = new Map<string, unknown>();
  for (const a of appliedToday) {
    for (const se of ((a.evaluation as HardLimitEvaluation | null)?.steps ?? [])) {
      const k = fieldKey(se.entityType, se.entityId, se.field);
      if (!baselineToday.has(k) && se.before !== undefined) baselineToday.set(k, se.before);
    }
  }
  const [client] = await q`select currency from app.client_roster where client_id = ${cr.client_id}`;
  return {
    limits, origin: cr.origin, currency: client?.currency ?? null, clientId: cr.client_id, entities, simulated, baselineToday,
    changesTodayForClient: appliedToday.filter((a: Row) => a.id !== selfId).length, now: new Date(),
  };
}

export class SafetyGate {
  constructor(private cfg: Config) {}

  private async loadCr(id: string): Promise<Row | null> {
    const [r] = await db()`select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id where cr.id = ${id}`;
    return r ?? null;
  }

  async evaluate(cr: Row): Promise<{ evaluation: HardLimitEvaluation; ctx: EvalContext; limits: HardLimits }> {
    const limits = await getHardLimits(db());
    const steps = (cr.steps ?? []) as ChangeStep[];
    const ctx = await buildContext(cr, this.cfg, limits, steps, cr.id);
    return { evaluation: evaluateChange(steps, ctx), ctx, limits };
  }

  /** Run on the claimed change_proposal card. Never throws for business outcomes; those become card output. */
  async processProposal(card: Row): Promise<void> {
    const q = db();
    const crId: string | null = card.change_request_id;
    const cr = crId ? await this.loadCr(crId) : (await q`select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id where cr.card_id = ${card.id}`)[0];
    if (!cr) { await this.finishCard(card.id, 'failed', { error: 'change request not found' }); return; }
    if (cr.status !== 'submitted') {
      // Already handled (e.g. a retry after a lease loss): put the card where the state machine is.
      const to = cr.status === 'reviewing' ? 'waiting_child' : ['awaiting_approval', 'approved'].includes(cr.status) ? 'waiting_human' : null;
      if (to) await q`update app.card set status = ${to}, lease_owner = null, lease_expires_at = null, updated_at = now() where id = ${card.id} and status = 'running'`;
      else await this.finishCard(card.id, 'done', { status: cr.status });
      return;
    }

    if (await isKillSwitchOn(q)) { await this.block(cr, card.id, ['kill switch is on']); return; }

    const { evaluation, limits } = await this.evaluate(cr);
    await q`update app.change_request set evaluation = ${q.json(evaluation as never)}, updated_at = now() where id = ${cr.id}`;
    if (!evaluation.ok) { await this.block(cr, card.id, evaluation.blockedReasons, evaluation); return; }

    if (limits.reviewerRequired) {
      await q.begin(async (tx) => {
        await this.checkProposal(tx, card.id, true);
        await tx`update app.change_request set status = 'reviewing', updated_at = now() where id = ${cr.id} and status = 'submitted'`;
        await createCard(tx, {
          kind: 'review', agentId: 'safety_reviewer', clientId: cr.client_id, title: `Review change for ${cr.client_name}`.slice(0, 160),
          input: {
            change_request_id: cr.id,
            brief: `Review change request ${cr.id}. Verify the entities and numbers yourself, then call submit_review.`,
            data: { change_request_id: cr.id, rationale: cr.rationale, expected_effect: cr.expected_effect, steps: cr.steps, evaluation, origin: cr.origin },
          },
          origin: card.origin === 'client_group' ? 'client_group' : 'handoff', actingUserId: card.acting_user_id, clientScope: card.client_scope,
          parentCardId: card.id, rootCardId: card.root_card_id ?? card.id, interactive: false, changeRequestId: cr.id,
          actor: { kind: 'agent', id: 'safety_check' },
        });
        await tx`update app.card set status = 'waiting_child', lease_owner = null, lease_expires_at = null, progress = 'Waiting for the independent review', updated_at = now() where id = ${card.id}`;
        await cardEvent(tx, card.id, 'status', 'agent', 'safety_check', { to: 'waiting_child', reason: 'review requested' });
      });
      publish(TOPIC.card);
      return;
    }
    await this.decide(cr, card, evaluation, limits, null);
  }

  /** Sweep hook: reviewed change requests continue through the gate. */
  async continueReviewed(): Promise<number> {
    const q = db();
    const rows = await q`
      select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id
      where cr.status = 'reviewing' and (cr.review is not null or exists (
        select 1 from app.card rc where rc.parent_card_id = cr.card_id and rc.kind = 'review' and rc.status in ('done','failed','cancelled')))`;
    let n = 0;
    for (const cr of rows) {
      try { await this.continueOne(cr); n++; } catch (e) { log('gate', `continue failed for ${cr.id}: ${(e as Error).message}`); }
    }
    return n;
  }

  private async continueOne(cr: Row): Promise<void> {
    const q = db();
    const card = await loadCard(q, cr.card_id);
    if (!card || card.status === 'cancelled') return;
    await this.checkProposal(q, card.id);
    if (await isKillSwitchOn(q)) return; // wait; sweep retries after the switch is off
    const { evaluation, limits } = await this.evaluate(cr);
    await q`update app.change_request set evaluation = ${q.json(evaluation as never)} where id = ${cr.id}`;
    if (!evaluation.ok) { await this.block(cr, card.id, evaluation.blockedReasons, evaluation); return; }
    const review = (cr.review ?? null) as ReviewVerdict | null;
    if (!review) evaluation.humanReasons.push('the independent review did not return a verdict');
    await this.decide(cr, card, evaluation, limits, review?.verdict ?? 'needs_human');
  }

  private async decide(cr: Row, card: Row, evaluation: HardLimitEvaluation, limits: HardLimits, verdict: 'approve' | 'needs_human' | 'reject' | null): Promise<void> {
    const q = db();
    if (verdict === 'reject') {
      await q`update app.change_request set status = 'rejected', needs_human = false, evaluation = ${q.json(evaluation as never)}, updated_at = now() where id = ${cr.id}`;
      await this.finishCard(card.id, 'done', { status: 'rejected', reason: 'rejected by the independent review', review: cr.review ?? null });
      await audit(q, { actorKind: 'agent', agentId: 'safety_check', action: 'reject', targetType: 'change_request', targetId: cr.id, clientId: cr.client_id, outcome: 'info', details: { by: 'reviewer' } });
      return;
    }
    if (needsHuman(evaluation, verdict)) {
      const power = requiredPower(evaluation, limits);
      await q.begin(async (tx) => {
        await this.checkProposal(tx, card.id, true);
        await tx`insert into app.approval (change_request_id, status, required_power, expires_at)
                 values (${cr.id}, 'pending', ${power}, now() + make_interval(hours => ${limits.approvalTtlHours}))
                 on conflict (change_request_id) do nothing`;
        await tx`update app.change_request set status = 'awaiting_approval', needs_human = true, evaluation = ${tx.json(evaluation as never)}, updated_at = now() where id = ${cr.id}`;
        await tx`update app.card set status = 'waiting_human', lease_owner = null, lease_expires_at = null, progress = 'Waiting for approval', updated_at = now() where id = ${card.id}`;
        await cardEvent(tx, card.id, 'approval', 'agent', 'safety_check', { requested: true, requiredPower: power, reasons: evaluation.humanReasons });
      });
      publish(TOPIC.approval); publish(TOPIC.card);
      return;
    }
    await q`update app.change_request set needs_human = false where id = ${cr.id}`;
    await this.applySimulated(cr, card, evaluation, null);
  }

  private async block(cr: Row, cardId: string, reasons: string[], evaluation?: HardLimitEvaluation): Promise<void> {
    const q = db();
    await q`update app.change_request set status = 'blocked', needs_human = false, ${evaluation ? q`evaluation = ${q.json(evaluation as never)},` : q``} updated_at = now() where id = ${cr.id}`;
    await this.finishCard(cardId, 'done', { status: 'blocked', reasons });
    await audit(q, { actorKind: 'agent', agentId: 'safety_check', action: 'change_blocked', targetType: 'change_request', targetId: cr.id, clientId: cr.client_id, outcome: 'denied', details: { reasons } });
  }

  async finishCard(cardId: string, status: 'done' | 'failed', output: Record<string, unknown>): Promise<void> {
    const q = db();
    const [finished] = await q`update app.card set status = ${status}, output = coalesce(output, '{}'::jsonb) || ${q.json(output as never)}, lease_owner = null, lease_expires_at = null,
                   finished_at = now(), progress = null, updated_at = now() where id = ${cardId} and status <> 'cancelled' returning id`;
    if (!finished) return;
    await cardEvent(q, cardId, 'status', 'agent', 'safety_check', { to: status, ...output });
    publish(TOPIC.card);
  }

  private async checkProposal(q: Q, id: string, lock = false) {
    const [valid] = await q`select 1 from app.card c where c.id=${id} and c.kind='change_proposal'
      and c.status in ('running','waiting_child','waiting_human') and app_private.card_access_ok(c)
      ${lock ? q`for update` : q``}`;
    if (!valid) throw conflict('The proposal was cancelled or its requester no longer has permission.');
  }

  /** Simulated apply (SPEC 9.4 step 6): nothing is sent anywhere. */
  async applySimulated(cr: Row, card: Row, evaluation: HardLimitEvaluation, approverId: string | null): Promise<void> {
    const q = db();
    if (await isKillSwitchOn(q)) throw new HttpError('kill_switch', 'The kill switch is on; nothing is applied.');
    await this.checkProposal(q, card.id);
    const limits = await getHardLimits(q);
    const steps = cr.steps as ChangeStep[];
    const entities = await loadEntities(cr.acting_user_id, cr.client_id, steps);
    const requests: SimulatedRequest[] = buildSimulatedRequests(steps, entities, evaluation.steps, this.cfg.metaGraphVersion);
    let applied = false;
    await q.begin(async (tx) => {
      await this.checkProposal(tx, card.id, true);
      const [u] = await tx`update app.change_request set status = 'applied_simulated', applied_at = now(), evaluation = ${tx.json(evaluation as never)},
                                  simulated_requests = ${tx.json(requests as never)}, watchdog_until = now() + make_interval(hours => ${limits.watchdogWindowHours}), updated_at = now()
                           where id = ${cr.id} and status in ('submitted','reviewing','approved') returning id`;
      if (!u) return; // someone else applied it
      applied = true;
      for (const e of evaluation.steps) {
        await tx`insert into app.simulated_entity_state (entity_type, entity_id, field, value, change_request_id)
                 values (${e.entityType}, ${e.entityId}, ${e.field}, ${tx.json(e.after as never)}, ${cr.id})
                 on conflict (entity_type, entity_id, field) do update set value = excluded.value, change_request_id = excluded.change_request_id, applied_at = now()`;
      }
      await audit(tx, { actorKind: approverId ? 'user' : 'agent', actorUserId: approverId, agentId: approverId ? null : 'safety_check', action: 'apply_simulated',
        targetType: 'change_request', targetId: cr.id, clientId: cr.client_id, outcome: 'allowed', details: { requests: requests.length, approvedBy: approverId } });
      await cardEvent(tx, card.id, 'applied_simulated', 'agent', 'safety_check', { changeRequestId: cr.id, requests: requests.length });
      await createCard(tx, {
        kind: 'handoff', agentId: 'account_success', clientId: cr.client_id, title: `Confirm applied change for ${cr.client_name}`.slice(0, 160),
        input: { brief: `A change was applied (simulated). Call confirm_change for change request ${cr.id} with a one-paragraph summary.`, data: { change_request_id: cr.id } },
        origin: card.origin === 'client_group' ? 'client_group' : 'handoff', actingUserId: card.acting_user_id, clientScope: card.client_scope,
        parentCardId: card.id, rootCardId: card.root_card_id ?? card.id, changeRequestId: cr.id, actor: { kind: 'agent', id: 'safety_check' },
      });
    });
    if (applied) await this.finishCard(card.id, 'done', { status: 'applied_simulated', changeRequestId: cr.id });
    publish(TOPIC.card); publish(TOPIC.approval);
  }

  // ---- approvals ----------------------------------------------------------------------------------------------------

  async decideApproval(approvalId: string, user: User, decision: 'approve' | 'reject', note: string | null): Promise<void> {
    const q = db();
    const [ap] = await q`select * from app.approval where id = ${approvalId}`;
    if (!ap) throw notFound('Approval not found.');
    const cr = await this.loadCr(ap.change_request_id);
    if (!cr) throw notFound('Change request not found.');
    const mine = await userClientIds(q, user.id);
    if (!canApprove(user, ap.required_power, cr.client_id, mine)) throw forbidden('You cannot decide this approval.');
    if (decision === 'approve' && (await isKillSwitchOn(q))) throw new HttpError('kill_switch', 'The kill switch is on.');
    if (ap.status !== 'pending') throw conflict(`This approval is already ${ap.status}.`);
    if (new Date(ap.expires_at) <= new Date()) { await this.expireDue(); throw conflict('This approval has expired.'); }
    const card = await loadCard(q, cr.card_id);
    if (!card) throw notFound('Proposal card not found.');

    await this.checkProposal(q, card.id);
    if (decision === 'reject') {
      await q.begin(async (tx) => {
        await this.checkProposal(tx, card.id, true);
        const [u] = await tx`update app.approval set status = 'rejected', decided_by_user_id = ${user.id}, decided_at = now(), note = ${note} where id = ${approvalId} and status = 'pending' returning id`;
        if (!u) throw conflict('This approval was already decided.');
        await tx`update app.change_request set status = 'rejected', updated_at = now() where id = ${cr.id}`;
        await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'reject', targetType: 'approval', targetId: approvalId, clientId: cr.client_id, outcome: 'allowed', details: { note } });
      });
      await this.finishCard(cr.card_id, 'done', { status: 'rejected', decidedBy: user.displayName });
      publish(TOPIC.approval);
      return;
    }

    // Approve: hard limits are re-checked at approval time; blocked now means 409.
    const { evaluation } = await this.evaluate(cr);
    if (!evaluation.ok) throw conflict(`Blocked by hard limits now: ${evaluation.blockedReasons.join('; ')}`);
    await q.begin(async (tx) => {
      await this.checkProposal(tx, card.id, true);
      const [u] = await tx`update app.approval set status = 'approved', decided_by_user_id = ${user.id}, decided_at = now(), note = ${note} where id = ${approvalId} and status = 'pending' returning id`;
      if (!u) throw conflict('This approval was already decided.');
      await tx`update app.change_request set status = 'approved', updated_at = now() where id = ${cr.id}`;
      await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'approve', targetType: 'approval', targetId: approvalId, clientId: cr.client_id, outcome: 'allowed', details: { note, requiredPower: ap.required_power } });
    });
    await this.applySimulated(cr, card, evaluation, user.id);
    publish(TOPIC.approval);
  }

  /** Pending approvals past expires_at become expired, and so do their change requests. Returns how many. */
  async expireDue(): Promise<number> {
    const q = db();
    const rows = await q`update app.approval set status = 'expired' where status = 'pending' and expires_at < now() returning change_request_id`;
    for (const r of rows) {
      const [cr] = await q`update app.change_request set status = 'expired', updated_at = now() where id = ${r.change_request_id} and status = 'awaiting_approval' returning card_id`;
      if (cr) await this.finishCard(cr.card_id, 'done', { status: 'expired' });
    }
    if (rows.length) publish(TOPIC.approval);
    return rows.length;
  }

  // ---- watchdog (SPEC 9.4 step 7) -------------------------------------------------------------------------------------

  async watchdog(): Promise<{ checked: number; tripped: number }> {
    const q = db();
    const kill = await isKillSwitchOn(q);
    const limits = await getHardLimits(q);
    const rows = await q`select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id
                         where cr.status in ('applied_simulated','confirmed') and cr.watchdog_until > now() and cr.applied_at is not null`;
    let tripped = 0;
    for (const cr of rows) {
      if (kill) { await q`insert into app.watchdog_check (change_request_id, result, data) values (${cr.id}, 'skipped_kill_switch', '{}'::jsonb)`; continue; }
      const evals = ((cr.evaluation as HardLimitEvaluation | null)?.steps ?? []).filter((s: StepEvaluation) => s.field === 'daily_budget' && typeof s.after === 'number');
      if (evals.length === 0) { await q`insert into app.watchdog_check (change_request_id, result, data) values (${cr.id}, 'ok', ${q.json({ note: 'no budget steps to watch' })})`; continue; }
      const appliedDate = dateInTz(this.cfg.timezone, new Date(cr.applied_at));
      const findings: Record<string, unknown>[] = [];
      let anyRows = false; let trip = false;
      await withActingUser(cr.acting_user_id, [cr.client_id], async (tx) => {
        for (const e of evals) {
          const col = e.entityType === 'ad_set' ? 'ad_set_id' : e.entityType === 'campaign' ? 'campaign_id' : 'ad_id';
          const days = await tx.unsafe(`select date::text as date, sum(spend)::float8 as spend from koup_data.ad_daily where client_id = $1 and ${col} = $2 and date >= $3::date group by date order by date`, [cr.client_id, e.entityId, appliedDate]);
          if (days.length) anyRows = true;
          const cap = (e.after as number) * limits.watchdogOverspendRatio;
          const over = days.filter((d: Row) => Number(d.spend) > cap);
          findings.push({ entityId: e.entityId, budget: e.after, cap, days: days.length, overspendDays: over.map((d: Row) => ({ date: d.date, spend: d.spend })) });
          if (over.length) trip = true;
        }
      });
      if (!anyRows) { await q`insert into app.watchdog_check (change_request_id, result, data) values (${cr.id}, 'no_new_data', ${q.json({ findings } as never)})`; continue; }
      if (!trip) { await q`insert into app.watchdog_check (change_request_id, result, data) values (${cr.id}, 'ok', ${q.json({ findings } as never)})`; continue; }
      tripped++;
      await this.trip(cr, evals, findings);
    }
    return { checked: rows.length, tripped };
  }

  private async trip(cr: Row, evals: StepEvaluation[], findings: Record<string, unknown>[]): Promise<void> {
    const q = db();
    const entities = await loadEntities(cr.acting_user_id, cr.client_id, cr.steps as ChangeStep[]);
    const revert = buildRevertRequests((cr.evaluation as HardLimitEvaluation).steps, entities, this.cfg.metaGraphVersion);
    await q.begin(async (tx) => {
      await tx`insert into app.watchdog_check (change_request_id, result, data) values (${cr.id}, 'tripped', ${tx.json({ findings, revert } as never)})`;
      await tx`update app.change_request set status = 'rolled_back_simulated', simulated_requests = ${tx.json([...((cr.simulated_requests ?? []) as SimulatedRequest[]), ...revert] as never)}, updated_at = now() where id = ${cr.id}`;
      for (const s of (cr.evaluation as HardLimitEvaluation).steps) {
        if (s.before === null || s.before === undefined) continue;
        await tx`insert into app.simulated_entity_state (entity_type, entity_id, field, value, change_request_id) values (${s.entityType}, ${s.entityId}, ${s.field}, ${tx.json(s.before as never)}, ${cr.id})
                 on conflict (entity_type, entity_id, field) do update set value = excluded.value, change_request_id = excluded.change_request_id, applied_at = now()`;
      }
      await audit(tx, { actorKind: 'system', action: 'watchdog_trip', targetType: 'change_request', targetId: cr.id, clientId: cr.client_id, outcome: 'info', details: { findings } });
      // Human-only task for ops. safety_check has no access group, so only admins can complete it.
      await createCard(tx, {
        kind: 'human_task', agentId: 'safety_check', clientId: cr.client_id, title: `Watchdog tripped for ${cr.client_name}`.slice(0, 160),
        input: { brief: 'The watchdog saw spend above the new budget limit. A simulated revert was recorded. Please review the account.', data: { change_request_id: cr.id, findings } },
        origin: 'system', actingUserId: cr.acting_user_id, clientScope: [cr.client_id], parentCardId: cr.card_id, changeRequestId: cr.id, actor: { kind: 'system', id: null },
      });
    });
  }
}
