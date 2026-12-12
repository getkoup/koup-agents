import { GROUP_LABEL } from '@/lib/format';
import type { StudioAgent } from './api';

type Identity = Pick<StudioAgent, 'id' | 'name' | 'description' | 'templateName' | 'accessGroup' | 'model' | 'kind' | 'custom'>;
export type AgentType = Identity['kind'] | 'system' | 'custom';

export function matchesType(agent: Pick<Identity, 'kind' | 'custom'>, type: AgentType | '') {
  if (!type) return true;
  if (type === 'custom' || type === 'system') return agent.kind === 'ai' && agent.custom === (type === 'custom');
  return agent.kind === type;
}

export function matchesAgent(agent: Identity, search: string) {
  const terms = search.trim().toLowerCase().split(/\s+/);
  const fields = [agent.name, agent.description, agent.id, agent.model, agent.templateName,
    agent.accessGroup && GROUP_LABEL[agent.accessGroup], agent.kind === 'ai' ? (agent.custom ? 'custom ai' : 'system ai') : agent.kind];
  const text = fields.join(' ').toLowerCase();
  return terms.every((term) => text.includes(term));
}

// Human and code roles report running cards in the same field as live AI instances.
export function agentTotals(agents: (Pick<Identity, 'kind' | 'custom'> & { counts: { running: number } })[]) {
  const ai = agents.filter((a) => a.kind === 'ai');
  const custom = ai.filter((a) => a.custom).length;
  return {
    total: ai.length, system: ai.length - custom, custom,
    active: ai.filter((a) => a.counts.running > 0).length,
    instances: ai.reduce((n, a) => n + a.counts.running, 0),
  };
}
