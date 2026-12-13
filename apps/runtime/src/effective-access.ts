import type { ClientCoverage, EffectiveAccess, User } from '@koup-agents/contracts';
import { withActingUser, type Tx } from './db.ts';
import { specialistGrants } from './studio.ts';
import { isUuid, log, notFound } from './util.ts';

type Coverage = ClientCoverage & { ordinal: number };

// Read only connection flags from the person's scoped views. A grant can outlive
// a source client, and a lead-form mapping alone does not provide Meta spend.
async function sourceCoverage(q: Tx): Promise<Coverage[]> {
  try {
    return await q.savepoint(tx => tx<Coverage[]>`
      select c.ordinal,
        case when c.ghl_complete then 'complete'
             when exists(select from app.source_connection where platform='ghl' and not enabled) then 'disabled'
             else 'incomplete' end as ghl,
        case when c.meta_complete then 'complete'
             when exists(select from app.source_connection where platform='meta' and not enabled) then 'disabled'
             else 'incomplete' end as meta,
        c.client_id in (select client_id from koup_data.meta_spend_accounts) as "metaSpend"
      from koup_data.clients c`);
  } catch (error) {
    // A missing or unreadable copy must not hide local grants or imply zero activity.
    const code = error instanceof Error && 'code' in error ? error.code : null;
    if (typeof code !== 'string' || !/^(42501|42P01|42703|08...|HV...)$/.test(code)) throw error;
    log('access', 'Source coverage unavailable', { code });
    return [];
  }
}

export async function effectiveAccess(viewer: User, userId: string): Promise<EffectiveAccess> {
  const self = viewer.id === userId;
  if (!isUuid(userId) || (!self && !viewer.canAdmin)) throw notFound();
  return withActingUser(userId, null, async q => {
    const [person] = await q<Pick<EffectiveAccess, 'active' | 'approvalPower' | 'manageClients' | 'assignGroups'>[]>`
      select active, approval_power as "approvalPower", active and can_admin as "manageClients",
        active and can_admin and (can_kill_switch or exists(
          select from app.owner_options where singleton and admin_can_assign)) as "assignGroups"
      from app.app_user where id=${userId} and role <> 'system'
        and (${self || viewer.canKillSwitch} or (not can_kill_switch and role <> 'owner'))`;
    if (!person) throw notFound();
    const agents = await specialistGrants(q, userId);
    const specialists = agents.filter(a => a.id !== 'mother');
    const directBookingSkill = agents.some(a => a.id === 'mother' && a.skills.some(s => s.tool === 'booking_counts'));
    const grants = await q<{ ordinal: number; name: string }[]>`
      select r.ordinal, r.name from app.client_roster r
      where r.client_id = any(app_private.acting_client_ids()) order by r.ordinal`;
    const canRead = specialists.some(a => a.skills.some(s => s.tool === 'report' || s.tool === 'query_data'));
    const rows = grants.length && canRead ? await sourceCoverage(q) : [];
    const byClient = new Map(rows.map(({ ordinal, ...flags }) => [ordinal, flags]));
    return { ...person, directBookingSkill, specialists,
      clients: grants.map(r => ({ ...r, coverage: byClient.get(r.ordinal) ?? null })) };
  });
}
