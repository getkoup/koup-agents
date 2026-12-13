import type { Agent, Persona } from '@koup-agents/contracts';

// Preserve deliberate edits after a conflict. Retrying must not revert
// unrelated fields changed in a different tab.
export function reconcilePreference(initial: Persona, draft: Persona, latest: Persona): Persona {
  return {
    name: draft.name.trim() === initial.name ? latest.name : draft.name,
    style: draft.style === initial.style ? latest.style : draft.style,
    instructions: draft.instructions.trim() === initial.instructions ? latest.instructions : draft.instructions,
  };
}

type Specialist = Pick<Agent, 'id' | 'kind' | 'enabled' | 'myLevel' | 'accessGroup'>;
export function canSuggest(agent: Specialist) {
  return agent.kind === 'ai' && agent.enabled && agent.myLevel > 0 && !!agent.accessGroup && agent.id !== 'mother';
}

// Recheck a preselected or previously selected agent after a grant change. Only deliberate text is shared.
export function proposalFor(agents: Specialist[], agentId: string, input: string) {
  const text = input.trim();
  if (text.length < 5 || text.length > 1000 || !agents.some((a) => a.id === agentId && canSuggest(a))) return null;
  return { agentId, text };
}
