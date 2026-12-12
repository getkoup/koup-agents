import type { Approval, ChangeRequest, User } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { canApprove } from './access.ts';
import { mapApproval, mapChange } from './mappers.ts';
import type { Row } from './util.ts';

export interface Viewer { user: User; clientIds: string[] }

export async function loadApproval(q: Q, changeRequestId: string, viewer: Viewer | null, clientId: string): Promise<Approval | null> {
  const [a] = await q`select a.*, u.display_name as decided_by_name from app.approval a left join app.app_user u on u.id = a.decided_by_user_id
                      where a.change_request_id = ${changeRequestId}`;
  if (!a) return null;
  const can = !!viewer && a.status === 'pending' && canApprove(viewer.user, a.required_power, clientId, viewer.clientIds);
  return mapApproval(a, can, a.decided_by_name ?? null);
}

export async function loadChangeRequest(q: Q, id: string, viewer: Viewer | null): Promise<ChangeRequest | null> {
  const [r] = await q`select cr.*, cl.name as client_name from app.change_request cr join app.client_roster cl on cl.client_id = cr.client_id where cr.id = ${id}`;
  if (!r) return null;
  return mapChange(r, await loadApproval(q, id, viewer, r.client_id));
}

export async function mapChangeRows(q: Q, rows: Row[], viewer: Viewer | null): Promise<ChangeRequest[]> {
  const out: ChangeRequest[] = [];
  for (const r of rows) out.push(mapChange(r, await loadApproval(q, r.id, viewer, r.client_id)));
  return out;
}
