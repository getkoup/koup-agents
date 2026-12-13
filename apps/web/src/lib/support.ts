import type { SessionInfo, SupportChats, SupportPreview } from '@koup-agents/contracts';
import { request } from './api';

export async function checkPreview(generation: number, choosing: boolean) {
  const [access, choices] = await Promise.all([
    request<SupportPreview>('GET', '/view-as'),
    choosing ? request<SupportChats>('GET', '/view-as/chats') : null,
  ]);
  return { generation, access, choices };
}

// Only the check for this visible page can restore a snapshot. A changed
// identity or sidebar permission requires a fresh shell, even for the same user.
export function previewStatus(
  original: SessionInfo, generation: number, check: Awaited<ReturnType<typeof checkPreview>> | null,
) {
  if (!check || check.generation !== generation) return 'pending';
  const id = original.viewingAs?.previewId;
  const { access, choices } = check;
  if (!id || access.previewId !== id || (choices && choices.previewId !== id) ||
    access.user.id !== original.user.id || access.user.displayName !== original.user.displayName ||
    access.canReadGroups !== (original.agentLevels.liaison > 0)) return 'changed';
  return 'current';
}
