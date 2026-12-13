import { createHash } from 'node:crypto';
import type { AccessMatrixRow, ClientCoverage, EffectiveAccess, User } from '@koup-agents/contracts';
import { agentLevels } from './access.ts';
import { withActingUser, type Q, type Tx } from './db.ts';
import { specialistGrants } from './studio.ts';
import { readSource } from './connections.ts';
import { isUuid, notFound } from './util.ts';

// The editor replaces a whole set of grants. Compare the saved snapshot inside
// the write lock, so a stale draft cannot silently restore a revoked client.
export async function accessMatrixRow(q: Q, user: User): Promise<AccessMatrixRow> {
  const clients = await q<{ ordinal: number; client_id: string }[]>`
    select cr.ordinal, cr.client_id from app.user_client_access uca
    join app.client_roster cr on cr.client_id=uca.client_id where uca.user_id=${user.id} order by cr.ordinal`;
  const levels = await agentLevels(q, user.id);
  const version = createHash('sha256').update(JSON.stringify([user, clients, levels])).digest('hex');
  return { user, agentLevels: levels, clientOrdinals: clients.map(c => Number(c.ordinal)), version };
}

type Mapping = Pick<ClientCoverage, 'meta' | 'ghl' | 'attribution'> & { ordinal: number };
type Spend = { ordinal: number; oldest: Date | null };

// A spend connector failure must not hide otherwise eligible booking reports.
// Only the person reading their own grants can see the aggregate spend clock.
async function sourceCoverage(q: Tx, self: boolean) {
  const result = new Map<number, ClientCoverage>();
  const mappings = await readSource('Client coverage', q.savepoint(tx => tx<Mapping[]>`
    select c.ordinal, c.attribution_available as attribution,
      case when c.ghl_complete then 'complete'
           when exists(select from app.source_connection where platform='ghl' and not enabled) then 'disabled'
           else 'incomplete' end as ghl,
      case when c.meta_complete then 'complete'
           when exists(select from app.source_connection where platform='meta' and not enabled) then 'disabled'
           else 'incomplete' end as meta
    from koup_data.clients c`));
  if (!mappings?.length) return result;
  const spend = await readSource('Spend coverage', q.savepoint(tx => tx<Spend[]>`
    select r.ordinal, case when ${self} and count(m.last_synced_at)=count(*) then min(m.last_synced_at) end as oldest
    from koup_data.meta_spend_accounts m join app.client_roster r on r.client_id=m.client_id group by r.ordinal`));
  const clocks = new Map(spend?.map(r => [r.ordinal, r.oldest]));
  for (const { ordinal, ...flags } of mappings) {
    result.set(ordinal, {
      ...flags, metaSpend: spend ? clocks.has(ordinal) : null,
      ...(self && clocks.has(ordinal) ? { oldestSpendSync: clocks.get(ordinal)?.toISOString() ?? null } : {}),
    });
  }
  return result;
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
    const byClient = grants.length && canRead ? await sourceCoverage(q, self) : null;
    return { ...person, directBookingSkill, specialists,
      clients: grants.map(r => ({ ...r, coverage: byClient?.get(r.ordinal) ?? null })) };
  });
}
