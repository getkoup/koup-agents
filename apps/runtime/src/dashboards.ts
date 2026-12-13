import { DASHBOARD_FOCUS, DASHBOARD_PERIODS, type Dashboard } from '@koup-agents/contracts';
import { z } from 'zod';
import { audit } from './audit.ts';
import type { Route } from './api/router.ts';
import type { Ctx } from './api/http.ts';
import { briefAccess, dashboardContent } from './briefs.ts';
import { db, type Q } from './db.ts';
import { bad, conflict, forbidden, isUuid, notFound } from './util.ts';

const recipe = z.object({
  clientId: z.string().uuid(),
  focus: z.enum(DASHBOARD_FOCUS),
  period: z.number().refine(v => DASHBOARD_PERIODS.some(days => days === v)),
}).strict();
const sharing = z.object({
  revision: z.number().int().positive(),
  everyone: z.boolean(),
  recipients: z.array(z.string().uuid()).max(200),
}).strict();

function viewer(c: Ctx) {
  if (c.viewer) throw forbidden('Return to your account to use dashboards.');
  return c.user.id;
}
function dashboardId(c: Ctx) {
  if (!isUuid(c.params.id)) throw notFound();
  return c.params.id;
}

// Sharing is an invitation to run the recipe. Both parties need current client and Analyst
// access, and a shared recipe must still belong to an active Owner.
async function visible(q: Q, user: string, id?: string) {
  return q<Dashboard[]>`
    select d.id, d.client_id as "clientId", cr.name as "clientName", d.period_days as period, d.focus,
      d.revision, d.user_id=${user} as mine, d.everyone,
      case when d.user_id=${user} then d.recipients else '{}'::uuid[] end as recipients
    from app.dashboard d
    join app.client_roster cr on cr.client_id=d.client_id
    join app.app_user creator on creator.id=d.user_id and creator.active
    join app.user_client_access own on own.user_id=d.user_id and own.client_id=d.client_id
    join app.user_client_access reader on reader.user_id=${user} and reader.client_id=d.client_id
    where (${id ?? null}::uuid is null or d.id=${id ?? null})
      and app_private.tool_allowed(${user},'account_analyst','report')
      and app_private.tool_allowed(d.user_id,'account_analyst','report')
      and (d.user_id=${user} or (creator.can_kill_switch and (d.everyone or ${user}=any(d.recipients))))
    order by d.updated_at desc,d.id limit 100`;
}

export const dashboardRoutes: Route[] = [
  { method:'GET', path:'/dashboards', auth:'user', async handler(c) {
    return { dashboards: await visible(db(),viewer(c)) };
  } },
  { method:'GET', path:'/dashboards/:id', auth:'user', async handler(c) {
    const user = viewer(c), id = dashboardId(c);
    const [layout] = await visible(db(),user,id);
    if (!layout) throw notFound();
    const content = await dashboardContent(layout,user);
    const [current] = await visible(db(),user,id);
    if (!current) throw notFound();
    return { dashboard:current, content };
  } },
  { method:'POST', path:'/dashboards', auth:'user', async handler(c) {
    const user = viewer(c);
    const { clientId, period, focus } = await c.body(recipe);
    return db().begin(async q => {
      await q`select id from app.app_user where id=${user} for update`;
      const access = await briefAccess(q,user,clientId);
      if (!access.ok || (focus==='ads' && !access.meta) || (focus==='sales' && !access.sales))
        throw forbidden('Choose a client and reporting skills available to you.');
      const [existing] = await q`select id from app.dashboard where user_id=${user} and client_id=${clientId} and period_days=${period} and focus=${focus}`;
      if (existing) return { id:existing.id };
      // A reassignment can leave private layouts the user cannot see or remove.
      const [count] = await q`select count(*)::int as n from app.dashboard d
        join app.user_client_access a on a.user_id=d.user_id and a.client_id=d.client_id where d.user_id=${user}`;
      if (Number(count?.n) >= 50) throw conflict('Remove a dashboard before creating another.');
      const [row] = await q`insert into app.dashboard(user_id,client_id,period_days,focus)
        values(${user},${clientId},${period},${focus}) returning id`;
      await audit(q,{actorKind:'user',actorUserId:user,action:'dashboard_create',targetType:'dashboard',
        targetId:row!.id,clientId,outcome:'allowed',details:{period,focus}});
      return {id:row!.id};
    });
  } },
  { method:'PATCH', path:'/dashboards/:id', auth:'owner', async handler(c) {
    const user = viewer(c), id = dashboardId(c);
    const { everyone, recipients, revision } = await c.body(sharing);
    if (everyone && recipients.length) throw bad('Choose people or everyone.');
    return db().begin(async q => {
      const [d] = await visible(q,user,id);
      if (!d?.mine) throw notFound();
      if (recipients.length) {
        const eligible = await q`select u.id from app.app_user u join app.user_client_access a on a.user_id=u.id
          where a.client_id=${d.clientId} and u.active and u.role<>'system' and u.id<>${user}
            and u.id=any(${recipients}::uuid[]) and app_private.tool_allowed(u.id,'account_analyst','report')`;
        if (eligible.length !== recipients.length) throw bad('Check each person’s client and Analyst access.');
      }
      const [updated] = await q`update app.dashboard set everyone=${everyone}, recipients=${recipients}::uuid[],
        revision=revision+1, updated_at=now() where id=${id} and user_id=${user} and revision=${revision} returning revision`;
      if (!updated) throw conflict('Sharing changed in another tab. Refresh and try again.');
      await audit(q,{actorKind:'user',actorUserId:user,action:'dashboard_share',targetType:'dashboard',
        targetId:id,clientId:d.clientId,outcome:'allowed',details:{everyone,recipients,revision:updated.revision}});
      return {revision:updated.revision};
    });
  } },
  { method:'DELETE', path:'/dashboards/:id', auth:'user', async handler(c) {
    const user = viewer(c), id = dashboardId(c);
    return db().begin(async q=>{
      const [removed] = await q`delete from app.dashboard where user_id=${user} and id=${id} returning client_id`;
      if (!removed) throw notFound();
      await audit(q,{actorKind:'user',actorUserId:user,action:'dashboard_remove',targetType:'dashboard',
        targetId:id,clientId:removed.client_id,outcome:'allowed'});
      return {ok:true};
    });
  } },
];
