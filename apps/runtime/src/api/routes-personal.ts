import { z } from 'zod';
import { db } from '../db.ts';
import { audit } from '../audit.ts';
import { bad, forbidden, isUuid, notFound } from '../util.ts';
import type { Route } from './router.ts';
import { sessionCookie, signSession } from './http.ts';

async function grantTarget(userId: string, isOwner: boolean) {
  if (!isUuid(userId)) throw notFound();
  const [target] = await db()`select (can_kill_switch or role='owner') as can_kill_switch from app.app_user where id=${userId} and role <> 'system'`;
  if (!target || (!isOwner && target.can_kill_switch)) throw notFound();
  return target;
}

export const personalRoutes: Route[] = [
  { method:'POST', path:'/view-as', auth:'owner', async handler(c, app) {
    const {userId} = await c.body(z.object({ userId:z.string().uuid() }).strict());
    const [target] = await db()`select id from app.app_user where id=${userId} and active and not can_kill_switch and role <> 'system'`;
    if (!target) throw notFound('Choose an active teammate.');
    await audit(db(), { actorKind:'user', actorUserId:c.user.id, action:'view_as_start', targetType:'user', targetId:userId, outcome:'allowed' });
    c.setCookie = sessionCookie(signSession(app.cfg.sessionSecret, c.user.id+':'+userId));
    return {ok:true};
  }},
  { method:'DELETE', path:'/view-as', auth:'user', async handler(c, app) {
    if (!c.viewer?.canKillSwitch) throw forbidden();
    await audit(db(), {actorKind:'user', actorUserId:c.viewer.id, action:'view_as_end', targetType:'user', targetId:c.user.id, outcome:'allowed'});
    c.setCookie = sessionCookie(signSession(app.cfg.sessionSecret, c.viewer.id));
    return {ok:true};
  }},
  { method:'PATCH', path:'/persona', auth:'user', async handler(c) {
    const body = await c.body(z.object({name:z.string().trim().min(1).max(40),style:z.enum(['Balanced','Detailed','Concise']),instructions:z.string().trim().max(4000)}).strict());
    await db()`update app.app_user set persona_name=${body.name},persona_style=${body.style},persona_instructions=${body.instructions} where id=${c.user.id}`;
    await audit(db(), {actorKind:'user',actorUserId:c.user.id,action:'persona_update',targetType:'user',targetId:c.user.id,outcome:'allowed'});
    return body;
  }},
  { method:'PUT', path:'/admin-assign', auth:'owner', async handler(c) {
    const body = await c.body(z.object({enabled:z.boolean()}).strict());
    await db()`update app.owner_options set admin_can_assign=${body.enabled} where singleton`;
    await audit(db(), {actorKind:'user',actorUserId:c.user.id,action:'access_update',targetType:'admin_assign',outcome:'allowed',details:body});
    return body;
  }},
  { method:'GET', path:'/user-agents/:userId', auth:'admin', async handler(c) {
    const id = c.params.userId!;
    await grantTarget(id, c.user.canKillSwitch);
    const agents = await db()`select a.id,a.name, app_private.agent_level(${id},a.id) as level,
      x.level as "configuredLevel", x.level is null as inherited, coalesce(x.disabled_tools,'{}') as "disabledTools",
      array(select tool from app.agent_tool where agent_id=a.id order by tool) as tools
      from app.agent a left join app.specialist_access x on x.agent_id=a.id and x.user_id=${id}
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
];
