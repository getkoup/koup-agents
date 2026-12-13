import type { AgentId } from '@koup-agents/contracts';

/** A pinned conversation and its queued turns always stay with that agent. */
export function agentChoice(pinned: AgentId | null, requested: AgentId) {
  if (!pinned || pinned === requested) return { agentId: requested };
  return { href: requested === 'mother' ? '/' : '/?agent=' + encodeURIComponent(requested) };
}
