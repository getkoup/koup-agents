import { z } from 'zod';
import { db } from '../db.ts';
import { audit } from '../audit.ts';
import { preferenceEdit, preferenceHistory, savePreference } from '../preferences.ts';
import { bad, forbidden, isUuid, notFound } from '../util.ts';
import { effectiveAccess } from '../effective-access.ts';
import { json } from './http.ts';
import { calculationRuleRoutes } from './routes-calculation-rules.ts';
import { chatWorkflowRoutes } from './routes-chat-workflows.ts';
import { reportingRuleRoutes } from './routes-reporting-rules.ts';
import type { Route } from './router.ts';

async function grantTarget(userId: string, isOwner: boolean) {
  if (!isUuid(userId)) throw notFound();
  const [target] = await db()`select (can_kill_switch or role='owner') as can_kill_switch from app.app_user where id=${userId} and role <> 'system'`;
  if (!target || (!isOwner && target.can_kill_switch)) throw notFound();
  return target;
}

export const personalRoutes: Route[] = [
  { method:'GET', path:'/persona/history', auth:'user', async handler(c) {
    const clientId = c.url.searchParams.get('clientId');
    if (clientId !== null && !isUuid(clientId)) throw bad('Choose an available client.');
    return Response.json(await preferenceHistory(db(), c.user.id, clientId), {
      headers: { 'cache-control': 'private, no-store' },
    });
  }},
  { method:'PATCH', path:'/persona', auth:'user', async handler(c) {
    const body = await c.body(preferenceEdit);
    return db().begin(tx => savePreference(tx, c.user.id, body));
  }},
  { method:'PUT', path:'/admin-assign', auth:'owner', async handler(c) {
    const body = await c.body(z.object({enabled:z.boolean()}).strict());
    await db()`update app.owner_options set admin_can_assign=${body.enabled} where singleton`;
    await audit(db(), {actorKind:'user',actorUserId:c.user.id,action:'access_update',targetType:'admin_assign',outcome:'allowed',details:body});
    return body;
  }},
  { method:'GET', path:'/access/effective/:userId', auth:'user', async handler(c) {
    return json(await effectiveAccess(c.user, c.params.userId!), 200, { 'cache-control': 'private, no-store' });
  }},
  { method:'GET', path:'/user-agents/:userId', auth:'admin', async handler(c) {
    const id = c.params.userId!;
    await grantTarget(id, c.user.canKillSwitch);
    const agents = await db()`select a.id,a.name,a.enabled, app_private.agent_level(${id},a.id) as level,
      case when left(a.id,7)='custom_' then 0 else coalesce(g.level,0) end as "defaultLevel",
      x.level as "configuredLevel", x.level is null as inherited, coalesce(x.disabled_tools,'{}') as "disabledTools",
      array(select tool from app.agent_tool where agent_id=a.id order by tool) as tools
      from app.agent a left join app.specialist_access x on x.agent_id=a.id and x.user_id=${id}
      left join app.user_agent_access g on g.access_group=a.access_group and g.user_id=${id}
      where a.access_group is not null and a.id <> 'mother' order by a.sort`;
    return {agents};
  }},
  { method:'PUT', path:'/user-agents/:userId', auth:'owner', async handler(c) {
    const id = c.params.userId!;
    if ((await grantTarget(id,true)).can_kill_switch) throw forbidden('Owner access is always full.');
    const body = await c.body(z.object({agentId:z.string().min(1).max(64),level:z.number().int().min(0).max(2).nullable(),disabledTools:z.array(z.string().max(70)).max(100)}).strict());
    await db().begin(async tx => {
      const [agent] = await tx`select id from app.agent where id=${body.agentId} and access_group is not null and id <> 'mother' for update`;
      if (!agent) throw notFound();
      const current = await tx`select tool from app.agent_tool where agent_id=${body.agentId}
          union select unnest(disabled_tools) from app.specialist_access where user_id=${id} and agent_id=${body.agentId}`;
      const tools = new Set(current.map(t=>t.tool));
      if (body.disabledTools.some(t=>!tools.has(t))) throw bad('Unknown specialist skill.');
      await tx`insert into app.specialist_access(user_id,agent_id,level,disabled_tools)
        values (${id},${agent.id},${body.level},${body.disabledTools}::text[])
        on conflict(user_id,agent_id) do update set level=excluded.level, disabled_tools=excluded.disabled_tools`;
      await audit(tx, {actorKind:'user',actorUserId:c.user.id,action:'access_update',targetType:'user',targetId:id,outcome:'allowed',details:body});
    });
    return {ok:true};
  }},
  ...reportingRuleRoutes,
  ...chatWorkflowRoutes,
  ...calculationRuleRoutes,
];
