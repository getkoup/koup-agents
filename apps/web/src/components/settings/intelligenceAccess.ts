import type { SessionInfo, Uuid } from '@koup-agents/contracts';

/* Who may see and change the Mira intelligence settings (build plan 3.6, decision D4).
 * - The Owner manages prompts, learning, agency-wide knowledge and rules, and every calculation.
 * - An Admin may manage knowledge and answer or workflow rules for the clients they can access, and
 *   decides the learning proposals for exactly those (the server lists only what they may decide).
 *   Agency entries and calculations stay visible to them but read-only.
 * - Members see none of these screens.
 * Nobody changes anything while viewing as someone else. The server enforces all of this again. */
export interface IntelligenceAccess {
  owner: boolean;
  admin: boolean;
  /** Viewing as someone: everything is read-only. */
  viewOnly: boolean;
  prompts: boolean;
  learning: boolean;
  knowledge: boolean;
  rules: boolean;
}

type Who = Pick<SessionInfo, 'user' | 'viewingAs'>;

export const isOwner = (s: Who) => s.user.active && s.user.role === 'owner' && s.user.canKillSwitch;
export const isAdmin = (s: Who) => s.user.active && s.user.role !== 'system' && s.user.canAdmin && !isOwner(s);

export function intelligenceAccess(s: Who): IntelligenceAccess {
  const owner = isOwner(s), admin = isAdmin(s);
  return { owner, admin, viewOnly: !!s.viewingAs, prompts: owner, learning: owner || admin, knowledge: owner || admin, rules: owner || admin };
}

/** Write rights for one scope. `clientIds` is the signed-in person's client access. */
export function canEditScope(s: Who, clientIds: readonly Uuid[], clientId: Uuid | null): boolean {
  if (s.viewingAs || !s.user.active) return false;
  if (isOwner(s)) return true;
  return isAdmin(s) && clientId !== null && clientIds.includes(clientId);
}

/** Calculation rules: Owner only, at any scope. Answer and workflow rules follow canEditScope. */
export function canEditRule(s: Who, clientIds: readonly Uuid[], clientId: Uuid | null, kind: string): boolean {
  if (kind === 'calculation') return !s.viewingAs && isOwner(s);
  return canEditScope(s, clientIds, clientId);
}

/** The Learning inbox count shown on the sidebar's Settings entry: only for people who can open the inbox, never while viewing as someone. */
export const settingsBadge = (s: Who, pendingLearning: number): number =>
  intelligenceAccess(s).learning && !s.viewingAs && pendingLearning > 0 ? pendingLearning : 0;
