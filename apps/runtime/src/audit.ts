import type { Q } from './db.ts';
import { scrubDeep } from './util.ts';

export interface AuditInput {
  actorKind: 'user' | 'agent' | 'system';
  actorUserId?: string | null;
  agentId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  clientId?: string | null;
  outcome: 'allowed' | 'denied' | 'error' | 'info';
  details?: Record<string, unknown>;
}

export async function audit(q: Q, a: AuditInput): Promise<void> {
  await q`insert into app.audit_log (actor_kind, actor_user_id, agent_id, action, target_type, target_id, client_id, outcome, details)
          values (${a.actorKind}, ${a.actorUserId ?? null}, ${a.agentId ?? null}, ${a.action}, ${a.targetType ?? null}, ${a.targetId ?? null},
                  ${a.clientId ?? null}, ${a.outcome}, ${q.json(scrubDeep(a.details ?? {}) as never)})`;
}
