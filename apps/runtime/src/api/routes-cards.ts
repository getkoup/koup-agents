import { z } from 'zod';
import type { Card, User } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { getCardDetail, loadCard } from '../cards.ts';
import { db } from '../db.ts';
import { listDailyRuns, runDaily } from '../daily.ts';
import { completeHumanTask, recordFollowUpOutcome } from '../followup.ts';
import { publish, subscribe, TOPIC } from '../hub.ts';
import { CARD_COLUMNS, CARD_FROM, mapCard } from '../mappers.ts';
import { loadChangeRequest, mapChangeRows, type Viewer } from '../changes.ts';
import { getKillSwitch } from '../settings.ts';
import { bad, conflict, dateInTz, forbidden, isUuid, notFound, type Row } from '../util.ts';
import { LiveStream } from './live.ts';
import { visibleIds } from './http.ts';
import type { Route } from './router.ts';

const LANES = ['queued', 'running', 'waiting', 'done'];

async function viewerFor(user: User): Promise<Viewer> {
  const { userClientIds } = await import('../access.ts');
  return { user, clientIds: await userClientIds(db(), user.id) };
}

async function seeCard(user: User, id: string): Promise<Row> {
  if (!isUuid(id)) throw notFound('No such card.');
  const row = await loadCard(db(), id);
  if (!row || !(await db()`select 1 from app.card c where c.id=${id} and app_private.card_visible(${user.id},c)`).length) throw notFound('No such card.');
  return row;
}

/** Owner, ops, or the account manager of that client. */
async function canManageFollowUp(user: User, card: Row): Promise<boolean> {
  if (user.canKillSwitch) return true;
  const [allowed] = await db()`select app_private.tool_allowed(${user.id},'account_success','complete_follow_up') as ok`;
  if (!allowed?.ok) return false;
  if (user.role === 'ops_manager') return true;
  if (user.role !== 'account_manager' || !card.client_id) return false;
  return (await viewerFor(user)).clientIds.includes(card.client_id);
}

const lane = (l: string) => `(case when c.status = 'running' then 'running' when c.status in ('done','failed','cancelled') then 'done'
  when c.status in ('waiting_child','waiting_human') or (c.status = 'queued' and c.not_before is not null and c.not_before > now()) then 'waiting' else 'queued' end) = '${l}'`;

export const cardRoutes: Route[] = [
  { method: 'GET', path: '/cards', auth: 'user', async handler(c) {
    const sp = c.url.searchParams;
    const lanes = sp.get('lane'); const clientId = sp.get('clientId'); const kind = sp.get('kind'); const agentId = sp.get('agentId');
    if (lanes && !LANES.includes(lanes)) throw bad('Unknown lane.');
    if (clientId && !isUuid(clientId)) throw bad('clientId must be a uuid.');
    const limit = Math.min(500, Math.max(1, Number(sp.get('limit') ?? 100) || 100));
    const params: unknown[] = [];
    const where: string[] = [];
    const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
    where.push(`app_private.card_visible(${p(c.user.id)}::uuid,c)`);
    if (sp.get('mine') === '1') where.push(`c.acting_user_id = ${p(c.user.id)}`);
    if (sp.get('live') === '1') where.push("c.status in ('queued','running','waiting_child','waiting_human') and (c.not_before is null or c.not_before <= now())");
    if (lanes) where.push(lane(lanes));
    if (clientId) where.push(`c.client_id = ${p(clientId)}`);
    if (kind) where.push(`c.kind = ${p(kind)}::app.card_kind`);
    if (agentId) where.push(`c.agent_id = ${p(agentId)}`);
    const rows = await db().unsafe(`select ${CARD_COLUMNS} from ${CARD_FROM} ${where.length ? 'where ' + where.join(' and ') : ''} order by c.updated_at desc limit ${limit}`, params as never[]);
    return { cards: rows.map(mapCard) };
  } },

  { method: 'GET', path: '/cards/:id', auth: 'user', async handler(c) {
    await seeCard(c.user, c.params.id!);
    const d = await getCardDetail(db(), c.params.id!, c.user.id);
    if (d?.changeRequest) d.changeRequest = await loadChangeRequest(db(), d.changeRequest.id, await viewerFor(c.user));
    return d;
  } },

  { method: 'POST', path: '/cards/:id/complete', auth: 'user', async handler(c) {
    const body = await c.body(z.object({ note: z.string().max(2000), assets: z.array(z.object({ label: z.string().max(200), url: z.string().url().max(2000) }).strict()).max(20).optional(),
      handoffTo: z.string().optional() }).strict());
    const card = await seeCard(c.user, c.params.id!);
    const q = db();
    const [agent] = await q`select kind, access_group from app.agent where id = ${card.agent_id}`;
    if (card.kind !== 'human_task' || agent?.kind === 'ai') throw bad('Only human tasks can be completed by a person.');
    if (['done', 'failed', 'cancelled'].includes(card.status)) throw conflict('This card is already finished.');
    if (agent?.access_group) {
      if (Number((await q`select app_private.agent_level(${c.user.id},${card.agent_id}) as level`)[0]?.level ?? 0) < 2) throw forbidden('You need assign-level access to this team to complete its tasks.');
    } else if (!c.user.canAdmin) throw forbidden('Only admins can complete this task.');
    await completeHumanTask(card, c.user.id, body.note, body.assets, body.handoffTo);
    return mapCard((await loadCard(q, card.id))!);
  } },

  { method: 'POST', path: '/cards/:id/run-now', auth: 'user', async handler(c) {
    const card = await seeCard(c.user, c.params.id!);
    if (card.kind !== 'follow_up') throw bad('Only follow-up cards can run now.');
    if (!(await canManageFollowUp(c.user, card))) throw forbidden('Only the owner, ops or the account manager of this client can do this.');
    if (card.status !== 'queued') throw conflict('This follow-up is not waiting.');
    const q = db();
    await q`update app.card set not_before = now(), updated_at = now() where id = ${card.id}`;
    publish(TOPIC.card);
    return mapCard((await loadCard(q, card.id))!);
  } },

  { method: 'POST', path: '/cards/:id/follow-up-outcome', auth: 'user', async handler(c) {
    const body = await c.body(z.object({ verdict: z.enum(['helped', 'not_helping', 'inconclusive_no_data']), evidence: z.string().min(1).max(1500), clientMessage: z.string().max(600).optional() }).strict());
    const card = await seeCard(c.user, c.params.id!);
    if (card.kind !== 'follow_up') throw bad('Only follow-up cards take an outcome.');
    if (!(await canManageFollowUp(c.user, card))) throw forbidden('Only the owner, ops or the account manager of this client can do this.');
    await recordFollowUpOutcome(card.id, body.verdict, body.evidence, body.clientMessage ?? null, c.user.id);
    return mapCard((await loadCard(db(), card.id))!);
  } },

  { method: 'POST', path: '/cards/:id/cancel', auth: 'admin', async handler(c, app) {
    const card = await seeCard(c.user, c.params.id!);
    if (['done', 'failed', 'cancelled'].includes(card.status)) throw conflict('This card is already finished.');
    await app.dispatcher.cancelCard(card.id);
    await audit(db(), { actorKind: 'user', actorUserId: c.user.id, action: 'card_create', targetType: 'card', targetId: card.id, clientId: card.client_id, outcome: 'info', details: { cancelled: true } });
    // A cancelled run finishes asynchronously; give the row a moment so the response is accurate.
    for (let i = 0; i < 20; i++) { const r = await loadCard(db(), card.id); if (r && r.status !== 'running') return mapCard(r); await Bun.sleep(100); }
    return mapCard((await loadCard(db(), card.id))!);
  } },

  { method: 'GET', path: '/board/stream', auth: 'user', live: true, async handler(c) {
    const user = c.user;
    const viewer = await viewerFor(user);
    return new LiveStream(async (sink) => {
      let cursor = new Date(Date.now() - 2000);
      const seen = new Map<string, string>();
      const apSeen = new Map<string, string>();
      let killSeen: boolean | null = null;
      let busy = false, dead = false;
      const poll = async () => {
        if (busy || dead) return;
        busy = true;
        try {
          const rows = await db().unsafe(`select ${CARD_COLUMNS} from ${CARD_FROM} where c.updated_at >= $1 and app_private.card_visible($2,c) order by c.updated_at limit 300`, [cursor,user.id]);
          for (const r of rows) {
            const key = new Date(r.updated_at).toISOString();
            if (seen.get(r.id) === key) continue;
            seen.set(r.id, key);
            sink.send(null, 'card.updated', { type: 'card.updated', card: mapCard(r) as Card });
          }
          if (rows.length) cursor = new Date(rows[rows.length - 1]!.updated_at);
          if (seen.size > 2000) { for (const k of [...seen.keys()].slice(0, 1000)) seen.delete(k); }
          const ks = (await getKillSwitch(db()));
          if (killSeen === null || ks.enabled !== killSeen) { if (killSeen !== null) sink.send(null, 'kill_switch', { type: 'kill_switch', killSwitch: ks }); killSeen = ks.enabled; }
        } catch { /* retry on next poll */ } finally { busy = false; }
      };
      // Seed approval state silently so only changes are streamed.
      try { for (const a of await db()`select id, status from app.approval where requested_at > now() - interval '3 days' or decided_at > now() - interval '3 days'`) apSeen.set(a.id, a.status); killSeen = (await getKillSwitch(db())).enabled; } catch { /* ignore */ }
      sink.send(null, 'kill_switch', { type: 'kill_switch', killSwitch: await getKillSwitch(db()) });
      const offs = [subscribe(TOPIC.card, () => void poll()), subscribe(TOPIC.kill, () => void poll()), subscribe(TOPIC.approval, () => void pollApprovals()),
        subscribe(TOPIC.learning, () => void pollLearning())];
      // Learning proposals are inserted by the MCP server (another process), so the count is also polled.
      let learningSeen: number | null = null, learningTick = 0;
      async function pollLearning(): Promise<void> {
        try {
          const { pendingLearningCount } = await import('../learning.ts');
          const pending = await pendingLearningCount(db(), user.id);
          if (pending === learningSeen) return;
          learningSeen = pending;
          sink.send(null, 'learning.pending', { type: 'learning.pending', pending });
        } catch { /* retry */ }
      }
      async function pollApprovals(): Promise<void> {
        try {
          const aps = await db()`select a.*, cr.client_id, u.display_name as decided_by_name from app.approval a join app.change_request cr on cr.id = a.change_request_id left join app.app_user u on u.id = a.decided_by_user_id
                                 where a.requested_at > now() - interval '3 days' or a.decided_at > now() - interval '3 days'`;
          const { mapApproval } = await import('../mappers.ts');
          const { canApprove } = await import('../access.ts');
          for (const a of aps) {
            if (apSeen.get(a.id) === a.status) continue;
            apSeen.set(a.id, a.status);
            if (!(await visibleIds(user)).includes(a.client_id)) continue;
            const can = a.status === 'pending' && canApprove(user, a.required_power, a.client_id, viewer.clientIds);
            sink.send(null, 'approval.updated', { type: 'approval.updated', approval: mapApproval(a, can, a.decided_by_name ?? null) });
          }
        } catch { /* retry */ }
      }
      const t = setInterval(() => { void poll(); void pollApprovals(); if (++learningTick % 5 === 0) void pollLearning(); }, 1000);
      void poll();
      void pollLearning();
      return () => { dead = true; clearInterval(t); offs.forEach((f) => f()); };
    });
  } },

  { method: 'GET', path: '/change-requests', auth: 'user', async handler(c) {
    const sp = c.url.searchParams;
    const status = sp.get('status'); const clientId = sp.get('clientId');
    if (clientId && !isUuid(clientId)) throw bad('clientId must be a uuid.');
    const limit = Math.min(200, Math.max(1, Number(sp.get('limit') ?? 50) || 50));
    const visible = await visibleIds(c.user);
    const q = db();
    const rows = await q`select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id
                         where cr.client_id = any(${visible}::uuid[]) ${status ? q`and cr.status = ${status}::app.change_status` : q``} ${clientId ? q`and cr.client_id = ${clientId}` : q``}
                         order by cr.created_at desc limit ${limit}`;
    return { changeRequests: await mapChangeRows(q, rows, await viewerFor(c.user)) };
  } },

  { method: 'GET', path: '/change-requests/:id', auth: 'user', async handler(c) {
    const id = c.params.id!;
    if (!isUuid(id)) throw notFound('No such change request.');
    const q = db();
    const cr = await loadChangeRequest(q, id, await viewerFor(c.user));
    if (!cr || !(await visibleIds(c.user)).includes(cr.clientId)) throw notFound('No such change request.');
    const { mapWatchdog } = await import('../mappers.ts');
    const wd = await q`select * from app.watchdog_check where change_request_id = ${id} order by id desc limit 100`;
    return { changeRequest: cr, watchdog: wd.reverse().map(mapWatchdog) };
  } },

  { method: 'GET', path: '/approvals', auth: 'user', async handler(c) {
    const status = c.url.searchParams.get('status') ?? 'pending';
    if (!['pending', 'approved', 'rejected', 'expired'].includes(status)) throw bad('Unknown status.');
    const visible = await visibleIds(c.user);
    const q = db();
    const rows = await q`select cr.*, cl.name as client_name from app.approval a join app.change_request cr on cr.id = a.change_request_id join app.client_roster cl on cl.client_id = cr.client_id
                         where a.status = ${status}::app.approval_status and cr.client_id = any(${visible}::uuid[]) order by a.expires_at asc limit 200`;
    const crs = await mapChangeRows(q, rows, await viewerFor(c.user));
    return { approvals: crs.filter((x) => x.approval).map((x) => ({ ...x.approval!, changeRequest: x })) };
  } },
  { method: 'POST', path: '/approvals/:id/approve', auth: 'user', async handler(c, app) {
    const body = await c.body(z.object({ note: z.string().max(1000).optional() }).strict());
    if (!isUuid(c.params.id)) throw notFound('No such approval.');
    await app.gate.decideApproval(c.params.id!, c.user, 'approve', body.note ?? null);
    return approvalOut(c.params.id!, c.user);
  } },
  { method: 'POST', path: '/approvals/:id/reject', auth: 'user', async handler(c, app) {
    const body = await c.body(z.object({ note: z.string().min(1).max(1000) }).strict());
    if (!isUuid(c.params.id)) throw notFound('No such approval.');
    await app.gate.decideApproval(c.params.id!, c.user, 'reject', body.note);
    return approvalOut(c.params.id!, c.user);
  } },

  { method: 'GET', path: '/daily-runs', auth: 'user', async handler(c, app) {
    const date = c.url.searchParams.get('date') ?? dateInTz(app.cfg.timezone);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw bad('date must be YYYY-MM-DD.');
    return { dailyRuns: await listDailyRuns(date, await visibleIds(c.user)) };
  } },
  { method: 'POST', path: '/daily-runs', auth: 'owner', async handler(c, app) {
    const body = await c.body(z.object({ clientIds: z.array(z.string().uuid()).max(50).optional() }).strict());
    const r = await runDaily(app.cfg, 'manual', body.clientIds ?? null, c.user.id);
    return { dailyRuns: (await listDailyRuns(r.date, null)).filter((d) => r.clientIds.includes(d.clientId)) };
  } },

  { method: 'POST', path: '/internal/cron/daily-run', auth: 'cron', async handler(c, app) {
    try { const r = await runDaily(app.cfg, 'cron'); return { created: r.created, skipped: r.skipped }; }
    catch (e) { if ((e as { code?: string }).code === 'kill_switch') return { created: 0, skipped: 0 }; throw e; }
  } },
  { method: 'POST', path: '/internal/cron/watchdog', auth: 'cron', async handler(c, app) { return app.gate.watchdog(); } },
];

async function approvalOut(changeRequestApprovalId: string, user: User) {
  const [a] = await db()`select change_request_id from app.approval where id = ${changeRequestApprovalId}`;
  const cr = await loadChangeRequest(db(), a!.change_request_id, await viewerFor(user));
  return cr!.approval!;
}
