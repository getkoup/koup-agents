import { z } from 'zod';
import type { AccessGroup, AccessLevel, Agent, Client, HardLimits, Health, Settings, User } from '@koup-agents/contracts';
import { agentLevels, GROUPS, userClientIds, allClientIds } from '../access.ts';
import { audit } from '../audit.ts';
import { db } from '../db.ts';
import { mapAgent, mapClient, mapUser } from '../mappers.ts';
import { getSettings, getHardLimits, getDailyRun, getKillSwitch, getDataAsOf, putSetting } from '../settings.ts';
import { bad, conflict, forbidden, isUuid, notFound, type Row } from '../util.ts';
import { adminCanAssign, clearCookie, json, sessionCookie, sessionInfo, signSession, visibleIds } from './http.ts';
import { endPreview } from './routes-support.ts';
import type { Route } from './router.ts';
import { publish, TOPIC } from '../hub.ts';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';


let hermesVersion: { bin: string; v: string | null; at: number } | undefined;
let probe: { bin: string; result: Promise<string | null> } | undefined;
async function getHermesVersion(bin: string): Promise<string | null> {
  if (hermesVersion?.bin === bin && Date.now() - hermesVersion.at < (hermesVersion.v ? 300_000 : 10_000)) return hermesVersion.v;
  if (probe?.bin === bin) return probe.result;
  // Several tabs can reopen at once. Start just one version process for all of them.
  const result = (async () => {
    try {
      const p = Bun.spawn([bin, '--version'], { stdout: 'pipe', stderr: 'ignore', timeout: 14_000 });
      const [out, exit] = await Promise.all([new Response(p.stdout).text(), p.exited]);
      return exit === 0 ? out.split('\n')[0]?.trim() || null : null;
    } catch { return null; }
  })();
  probe = { bin, result };
  const v = await result;
  if (probe?.result === result) {
    probe = undefined;
    hermesVersion = { bin, v, at: Date.now() };
  }
  return v;
}

const limitsPatch = z.object({
  humanAbovePctPerDay: z.number().min(0).max(1000),
  autoApplyMaxAbsDelta: z.record(z.string().min(1).max(12), z.number().min(0)),
  blockAbovePctPerDay: z.number().min(0).max(10000),
  accountManagerMaxPct: z.number().min(0).max(10000),
  maxChangesPerClientPerDay: z.number().int().min(0).max(100),
  allowedActions: z.array(z.enum(['pause_ad', 'resume_ad', 'pause_ad_set', 'resume_ad_set', 'set_daily_budget', 'move_budget', 'update_location_targeting'])),
  autoApplyActions: z.array(z.enum(['pause_ad', 'resume_ad', 'pause_ad_set', 'resume_ad_set', 'set_daily_budget', 'move_budget', 'update_location_targeting'])),
  reviewerRequired: z.boolean(),
  approvalTtlHours: z.number().min(0.1).max(720),
  watchdogIntervalMinutes: z.number().min(1).max(1440),
  watchdogWindowHours: z.number().min(1).max(720),
  watchdogOverspendRatio: z.number().min(1).max(10),
  followUpDays: z.array(z.number().int().min(1).max(60)).max(6),
}).partial().strict();

async function loadAgents(userId: string): Promise<Agent[]> {
  const q = db();
  const rows = await q`select a.*, app_private.agent_level(${userId},a.id) as effective_level,
      (select count(*)::int from app.card c where c.agent_id = a.id and c.status = 'running') as running,
      (select count(*)::int from app.card c where c.agent_id = a.id and c.status = 'queued' and (c.not_before is null or c.not_before <= now())) as queued,
      (select max(r.started_at) from app.run r where r.agent_id = a.id) as last_run_at
    from app.agent a order by a.sort`;
  return rows.map((r: Row) => mapAgent(r, Number(r.effective_level) as AccessLevel, {
    running: Number(r.running), queued: Number(r.queued), lastRunAt: r.last_run_at ? new Date(r.last_run_at).toISOString() : null }));
}

export const coreRoutes: Route[] = [
  { method: 'GET', path: '/health', auth: 'public', async handler(c, app) {
    const q = db();
    let dbOk = false, sourceOk = false, killOn = false, dataAsOf: string | null = null;
    try { await q`select 1`; dbOk = true; killOn = (await getKillSwitch(q)).enabled; dataAsOf = await getDataAsOf(q); } catch { dbOk = false; }
    if (dbOk) {
      try {
        const [sys] = await q`select id from app.app_user where role = 'system' limit 1`;
        const { withActingUser } = await import('../db.ts');
        if (sys) await withActingUser(sys.id, null, async (tx) => { await tx`select 1 from koup_data.clients limit 1`; });
        sourceOk = !!sys;
      } catch { sourceOk = false; }
    }
    const dir = join(app.cfg.hermesHome, 'profiles');
    const profiles = existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith('koup-')).sort() : [];
    const version = await getHermesVersion(app.cfg.hermesBin);
    let running = 0, queued = 0;
    if (dbOk) {
      const [r] = await q`select count(*) filter (where status = 'running')::int as running, count(*) filter (where status = 'queued' and (not_before is null or not_before <= now()))::int as queued from app.card`;
      running = Number(r!.running); queued = Number(r!.queued);
    }
    const h: Health = { ok: dbOk && sourceOk && !!version, db: dbOk, sourceDb: sourceOk, hermes: { bin: app.cfg.hermesBin, version, profilesInstalled: profiles }, killSwitch: killOn, runs: { running, queued }, dataAsOf };
    return h;
  } },

  { method: 'GET', path: '/users/sign-in', auth: 'public', async handler(c) {
    const rows = await db()`select * from app.app_user where active and role <> 'system'
      and (${!c.user || c.user.canKillSwitch} or id=${c.user?.id ?? null}) order by created_at, handle`;
    return { users: rows.map(mapUser) };
  } },

  { method: 'POST', path: '/session', auth: 'public', async handler(c, app) {
    const { userId } = await c.body(z.object({ userId: z.string().uuid() }).strict());
    if (c.user && c.user.id !== userId) throw forbidden('Sign out first, or use the Owner’s read-only view.');
    const [r] = await db()`select * from app.app_user where id = ${userId} and active and role <> 'system'`;
    if (!r) throw notFound('No such person.');
    const user = mapUser(r);
    c.setCookie = `${'ka_session'}=${signSession(app.cfg.sessionSecret, user.id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 24 * 3600}`;
    await audit(db(), { actorKind: 'user', actorUserId: user.id, action: 'sign_in', outcome: 'allowed' });
    return sessionInfo(c.cfg, user);
  } },
  { method: 'GET', path: '/session', auth: 'user', async handler(c) { return sessionInfo(c.cfg, c.user, c.previewId); } },
  { method: 'DELETE', path: '/session', auth: 'user', async handler(c) {
    if (c.viewer) await endPreview(c);
    c.setCookie = clearCookie();
    return { ok: true };
  } },

  { method: 'GET', path: '/agents', auth: 'user', async handler(c) { return { agents: await loadAgents(c.user.id) }; } },
  { method: 'GET', path: '/clients', auth: 'user', async handler(c) {
    const ids = c.user.canAdmin ? await allClientIds(db()) : await visibleIds(c.user);
    const rows = await db()`select * from app.client_roster where client_id = any(${ids}::uuid[]) order by ordinal`;
    return { clients: rows.map(mapClient) as Client[] };
  } },
  { method: 'PATCH', path: '/clients/:id', auth: 'owner', async handler(c) {
    const body = await c.body(z.object({ serviceAreaCities: z.array(z.string().trim().min(1).max(80)).max(50) }).strict());
    if (!isUuid(c.params.id)) throw notFound('No such client.');
    const [r] = await db()`update app.client_roster set service_area_cities = ${body.serviceAreaCities} where client_id = ${c.params.id} returning *`;
    if (!r) throw notFound('No such client.');
    await audit(db(), { actorKind: 'user', actorUserId: c.user.id, action: 'settings_update', targetType: 'client', targetId: c.params.id, clientId: c.params.id, outcome: 'allowed', details: { serviceAreaCities: body.serviceAreaCities } });
    return mapClient(r);
  } },

  { method: 'GET', path: '/settings', auth: 'user', async handler(c, app) {
    return getSettings(db(), { clientLimit: app.cfg.dailyClientLimit, timezone: app.cfg.timezone }) as Promise<Settings>;
  } },
  { method: 'PATCH', path: '/settings/limits', auth: 'owner', async handler(c, app) {
    const patch = await c.body(limitsPatch);
    const q = db();
    const cur = await getHardLimits(q);
    const next: HardLimits = { ...cur, ...patch, autoApplyMaxAbsDelta: patch.autoApplyMaxAbsDelta ? { default: cur.autoApplyMaxAbsDelta.default ?? 50, ...patch.autoApplyMaxAbsDelta } : cur.autoApplyMaxAbsDelta } as HardLimits;
    await putSetting(q, 'hard_limits', next, c.user.id);
    await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'settings_update', targetType: 'hard_limits', outcome: 'allowed', details: patch });
    return getSettings(q, { clientLimit: app.cfg.dailyClientLimit, timezone: app.cfg.timezone });
  } },
  { method: 'PATCH', path: '/settings/daily-run', auth: 'owner', async handler(c, app) {
    const body = await c.body(z.object({ clientLimit: z.number().int().min(1).max(50).optional(), clientIds: z.array(z.string().uuid()).max(50).nullable().optional() }).strict());
    const q = db();
    if (body.clientIds) {
      const rows = await q`select client_id from app.client_roster where client_id = any(${body.clientIds}::uuid[])`;
      if (rows.length !== new Set(body.clientIds).size) throw bad('Some clients are not on the roster.');
    }
    const cur = await getDailyRun(q, { clientLimit: app.cfg.dailyClientLimit, timezone: app.cfg.timezone });
    const next = { ...cur, ...(body.clientLimit !== undefined ? { clientLimit: body.clientLimit } : {}), ...(body.clientIds !== undefined ? { clientIds: body.clientIds } : {}), time: '07:00' };
    await putSetting(q, 'daily_run', next, c.user.id);
    await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'settings_update', targetType: 'daily_run', outcome: 'allowed', details: body });
    return getSettings(q, { clientLimit: app.cfg.dailyClientLimit, timezone: app.cfg.timezone });
  } },
  { method: 'POST', path: '/settings/kill-switch', auth: 'kill', async handler(c) {
    const body = await c.body(z.object({ enabled: z.boolean(), reason: z.string().max(500).optional() }).strict());
    const q = db();
    const ks = { enabled: body.enabled, reason: body.enabled ? (body.reason ?? null) : null, changedByUserId: c.user.id, changedAt: new Date().toISOString() };
    await putSetting(q, 'kill_switch', ks, c.user.id);
    await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'kill_switch', outcome: 'allowed', details: { enabled: body.enabled, reason: body.reason ?? null } });
    publish(TOPIC.kill, ks);
    return ks;
  } },

  { method: 'GET', path: '/access', auth: 'admin', async handler(c) {
    const q = db();
    const users = await q`select * from app.app_user where role <> 'system' and (${c.user.canKillSwitch} or (not can_kill_switch and role <> 'owner')) order by created_at, handle limit 500`;
    const rows = [];
    for (const u of users) {
      const ord = await q`select cr.ordinal from app.user_client_access uca join app.client_roster cr on cr.client_id = uca.client_id where uca.user_id = ${u.id} order by cr.ordinal`;
      rows.push({ user: mapUser(u), agentLevels: await agentLevels(q, u.id), clientOrdinals: ord.map((o: Row) => Number(o.ordinal)) });
    }
    return { rows, adminCanAssign: await adminCanAssign(q) };
  } },
  { method: 'PUT', path: '/access/users/:userId', auth: 'admin', async handler(c) {
    const level = z.union([z.literal(0), z.literal(1), z.literal(2)]);
    const body = await c.body(z.object({
      agentLevels: z.object(Object.fromEntries(GROUPS.map((g) => [g, level])) as Record<AccessGroup, typeof level>).strict().optional(),
      clientOrdinals: z.array(z.number().int().min(1).max(50)).max(50),
      role: z.enum(['ops_manager', 'account_manager', 'media_buyer', 'creative_lead', 'sales_lead']).optional(),
      approvalPower: z.enum(['none', 'own_clients', 'all']).optional(),
      canAdmin: z.boolean().optional(),
      active: z.boolean().optional(),
    }).strict());
    const userId = c.params.userId!;
    if (!isUuid(userId)) throw notFound('No such person.');
    const q = db();
    const [u] = await q`select * from app.app_user where id = ${userId} and role <> 'system'`;
    if (!u) throw notFound('No such person.');
    if (u.can_kill_switch || u.role === 'owner') throw forbidden('Owner access is protected.');
    if (!c.user.canKillSwitch) {
      if (u.id === c.user.id || body.role || body.approvalPower || body.canAdmin !== undefined || body.active !== undefined)
        throw forbidden('Admins can only change access for other teammates.');
      if (body.agentLevels && !await adminCanAssign(q)) throw forbidden('Specialist assignment is reserved for the Owner.');
    }
    await q.begin(async (tx) => {
      if (body.agentLevels) for (const g of GROUPS) {
        await tx`insert into app.user_agent_access (user_id, access_group, level) values (${userId}, ${g}, ${body.agentLevels[g]})
                 on conflict (user_id, access_group) do update set level = excluded.level`;
      }
      await tx`delete from app.user_client_access where user_id = ${userId}`;
      if (body.clientOrdinals.length) {
        await tx`insert into app.user_client_access (user_id, client_id) select ${userId}, client_id from app.client_roster where ordinal = any(${body.clientOrdinals}::int[])`;
      }
      if (body.role || body.approvalPower || body.canAdmin !== undefined || body.active !== undefined) {
        await tx`update app.app_user set role = coalesce(${body.role ?? null}::app.user_role, role), approval_power = coalesce(${body.approvalPower ?? null}::app.approval_power, approval_power),
                 can_admin = coalesce(${body.canAdmin ?? null}, can_admin), active = coalesce(${body.active ?? null}, active) where id = ${userId}`;
      }
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'access_update', targetType: 'user', targetId: userId, outcome: 'allowed', details: { agentLevels: body.agentLevels, clientOrdinals: body.clientOrdinals, role: body.role, approvalPower: body.approvalPower, canAdmin: body.canAdmin, active: body.active } });
    });
    const [nu] = await q`select * from app.app_user where id = ${userId}`;
    const ord = await q`select cr.ordinal from app.user_client_access uca join app.client_roster cr on cr.client_id = uca.client_id where uca.user_id = ${userId} order by cr.ordinal`;
    return { user: mapUser(nu!), agentLevels: await agentLevels(q, userId), clientOrdinals: ord.map((o: Row) => Number(o.ordinal)) };
  } },
  { method: 'POST', path: '/users', auth: 'owner', async handler(c) {
    const body = await c.body(z.object({ handle: z.string().regex(/^[a-z0-9_]{2,32}$/), displayName: z.string().trim().min(1).max(80),
      role: z.enum(['ops_manager', 'account_manager', 'media_buyer', 'creative_lead', 'sales_lead']) }).strict());
    const q = db();
    const [dup] = await q`select 1 as x from app.app_user where handle = ${body.handle}`;
    if (dup) throw conflict('That handle is taken.');
    const [u] = await q`insert into app.app_user (id, handle, display_name, role) values (gen_random_uuid(), ${body.handle}, ${body.displayName}, ${body.role}) returning *`;
    await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'access_update', targetType: 'user', targetId: u!.id, outcome: 'allowed', details: { created: body.handle, role: body.role } });
    return mapUser(u!) as User;
  } },

  { method: 'GET', path: '/audit', auth: 'owner', async handler(c) {
    const limit = Math.min(500, Math.max(1, Number(c.url.searchParams.get('limit') ?? 100) || 100));
    const before = c.url.searchParams.get('before');
    const q = db();
    const rows = await q`select a.*, u.display_name as actor_name from app.audit_log a left join app.app_user u on u.id = a.actor_user_id
                         ${before && /^\d+$/.test(before) ? q`where a.id < ${before}` : q``} order by a.id desc limit ${limit}`;
    return { entries: rows.map((r: Row) => ({
      id: Number(r.id), at: new Date(r.at).toISOString(), actorKind: r.actor_kind, actorUserId: r.actor_user_id ?? null, actorName: r.actor_name ?? null, agentId: r.agent_id ?? null,
      action: r.action, targetType: r.target_type ?? null, targetId: r.target_id ?? null, clientId: r.client_id ?? null, outcome: r.outcome, details: r.details ?? {} })) };
  } },
];

export { userClientIds };
