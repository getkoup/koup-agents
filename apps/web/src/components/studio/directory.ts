import { GROUP_LABEL, num } from '@/lib/format';
import type { DirectoryAgent, StudioCounts } from './api';

type Identity = Pick<DirectoryAgent, 'id' | 'name' | 'description' | 'templateName' | 'accessGroup' | 'model' | 'kind' | 'custom'>;
export type AgentType = Identity['kind'] | 'system' | 'custom';

export function matchesType(agent: Pick<Identity, 'kind' | 'custom'>, type: AgentType | '') {
  if (!type) return true;
  if (type === 'custom' || type === 'system') return agent.kind === 'ai' && agent.custom === (type === 'custom');
  return agent.kind === type;
}

// Every personal agent uses the same coordinator. Its totals cover the whole team.
export function studioName(agent: Pick<Identity, 'id' | 'name'>) {
  return agent.id === 'mother' ? 'Personal coordinator' : agent.name;
}

export function successRate(counts: Pick<StudioCounts, 'succeededWeek' | 'unsuccessfulWeek'>) {
  const finished = counts.succeededWeek + counts.unsuccessfulWeek;
  return finished ? `${num(100 * counts.succeededWeek / finished, 1)}%` : '—';
}

export function matchesAgent(agent: Identity & { tools?: { label: string }[] }, search: string) {
  if (!search.trim()) return true;
  const terms = search.trim().toLowerCase().split(/\s+/);
  const fields = [studioName(agent), agent.name, agent.description, agent.id, agent.model, agent.templateName, agent.tools?.map((t) => t.label).join(' '),
    agent.accessGroup && GROUP_LABEL[agent.accessGroup], agent.kind === 'ai' ? (agent.custom ? 'custom ai' : 'system ai') : agent.kind];
  const text = fields.join(' ').toLowerCase();
  return terms.every((term) => text.includes(term));
}

type Assignment = Pick<DirectoryAgent, 'id' | 'name' | 'kind' | 'enabled' | 'accessGroup' | 'myLevel'>;

// The directory can observe a grant or revocation before the shared chat and suggestions roster does.
export function sameAssignments(directory: Assignment[], roster: Assignment[]) {
  const usable = (a: Assignment) => a.kind === 'ai' && a.enabled && a.accessGroup && a.myLevel > 0;
  const current = new Map(roster.filter(usable).map((a) => [a.id, a]));
  const available = directory.filter(usable);
  return available.length === current.size && available.every((a) => {
    const other = current.get(a.id);
    return other?.myLevel === a.myLevel && other.name === a.name && other.accessGroup === a.accessGroup;
  });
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
