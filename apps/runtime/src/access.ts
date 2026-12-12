import type { AccessGroup, AccessLevel, AgentId, User } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { audit } from './audit.ts';
import { DENY_CLIENT, type Row } from './util.ts';
import { mapUser } from './mappers.ts';

export const GROUPS: AccessGroup[] = ['front', 'analyst', 'meta', 'creative', 'sales', 'liaison', 'success'];

export async function loadUser(q: Q, id: string): Promise<User | null> {
  const [r] = await q`select * from app.app_user where id = ${id}`;
  return r ? mapUser(r) : null;
}

export async function agentLevels(q: Q, userId: string): Promise<Record<AccessGroup, AccessLevel>> {
  const rows = await q`select access_group, level from app.user_agent_access where user_id = ${userId}`;
  const out = Object.fromEntries(GROUPS.map((g) => [g, 0])) as Record<AccessGroup, AccessLevel>;
  for (const r of rows) out[r.access_group as AccessGroup] = Number(r.level) as AccessLevel;
  return out;
}

export async function userClientIds(q: Q, userId: string): Promise<string[]> {
  const rows = await q`select uca.client_id from app.user_client_access uca join app.client_roster cr on cr.client_id = uca.client_id
                       where uca.user_id = ${userId} order by cr.ordinal`;
  return rows.map((r: Row) => r.client_id as string);
}

export async function allClientIds(q: Q): Promise<string[]> {
  const rows = await q`select client_id from app.client_roster order by ordinal`;
  return rows.map((r: Row) => r.client_id as string);
}

/** Clients a user may see in lists: a management role alone never grants data. */
export async function visibleClientIds(q: Q, user: User): Promise<string[]> {
  return userClientIds(q, user.id);
}

export type Intent = 'ask' | 'assign';
export type DoorResult = { allowed: true } | { allowed: false; reason: 'agent_access' | 'client_access'; reply: string };

/**
 * Front-door checks (SPEC 9.2). Check 1: level for the target's group (>=1 ask, 2 assign). Check 2: the client must be one
 * of the user's clients (and within `scope` when given). Hidden and non-existent clients get the same reply.
 * A denial writes an access_denied audit row and creates no card.
 */
export async function checkFrontDoor(
  q: Q,
  p: { userId: string; agentId: string; clientId?: string | null; intent: Intent; scope?: string[] | null; via?: string },
): Promise<DoorResult> {
  const [agent] = await q`select id, name, access_group, kind, enabled from app.agent where id = ${p.agentId}`;
  const needed = p.intent === 'assign' ? 2 : 1;
  const deny = async (reason: 'agent_access' | 'client_access', reply: string): Promise<DoorResult> => {
    await audit(q, { actorKind: 'user', actorUserId: p.userId, action: 'access_denied', targetType: 'agent', targetId: p.agentId,
      outcome: 'denied', details: { agentId: p.agentId, intent: p.intent, reason, via: p.via ?? 'api' } });
    return { allowed: false, reason, reply };
  };

  if (!agent || !agent.access_group || !agent.enabled) {
    return deny('agent_access', `You don't have access to the ${agent?.name ?? 'agent'}. Ask an admin.`);
  }
  const [grant] = await q`select app_private.agent_level(${p.userId},${p.agentId}) as level`;
  const level = Number(grant?.level ?? 0);
  if (level < needed) {
    const alts = await q`select a.name, a.access_group from app.agent a
                         where a.kind = 'ai' and a.enabled and a.access_group is not null and a.access_group <> 'front' and a.id <> ${p.agentId} and app_private.agent_level(${p.userId},a.id)=2 order by a.sort limit 1`;
    const alt = alts[0];
    const reply = alt
      ? `You don't have access to the ${agent.name}. Ask the ${alt.name} or an admin.`
      : `You don't have access to the ${agent.name}. Ask an admin.`;
    return deny('agent_access', reply);
  }
  if (p.clientId) {
    const mine = await userClientIds(q, p.userId);
    const ok = mine.includes(p.clientId) && (!p.scope || p.scope.includes(p.clientId));
    if (!ok) return deny('client_access', DENY_CLIENT);
  }
  return { allowed: true };
}

export function canApprove(user: Pick<User, 'approvalPower' | 'active'>, requiredPower: 'own_clients' | 'all', clientId: string, myClientIds: string[]): boolean {
  if (!user.active || !myClientIds.includes(clientId)) return false;
  if (user.approvalPower === 'all') return true;
  return user.approvalPower === 'own_clients' && requiredPower === 'own_clients' && myClientIds.includes(clientId);
}

export type { AgentId };
