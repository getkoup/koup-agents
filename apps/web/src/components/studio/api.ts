import type { AccessGroup, AccessLevel, AgentKind, CardKind, CardStatus } from '@koup-agents/contracts';
import { request } from '@/lib/api';

export type LiveState = 'off' | 'paused' | 'working' | 'queued' | 'waiting' | 'idle';
export interface StudioCounts {
  cards: number; cardsWeek: number; runs: number; runsWeek: number; running: number; queued: number; waiting: number; failedWeek: number;
  succeededWeek: number; unsuccessfulWeek: number; avgSuccessMsWeek: number | null;
}
export interface StudioAgent {
  id: string; name: string; description: string; kind: AgentKind; accessGroup: AccessGroup | null; enabled: boolean; custom: boolean;
  templateId: string | null; templateName: string | null; model: string | null; reasoningEffort: string | null; maxTurns: number; version: number;
  hasInstructions: boolean; pendingSuggestions: number; canChat: boolean; counts: StudioCounts; live: LiveState; lastRunAt: string | null;
}
export interface ToolInfo { tool: string; label: string; description: string }
export interface ToolState extends ToolInfo { on: boolean; locked: boolean; reserved: boolean }
export interface AgentOption { id: string; name: string; kind: AgentKind; enabled: boolean }
export interface Template {
  id: string; name: string; description: string; accessGroup: AccessGroup; model: string | null; coreTools: ToolInfo[]; toolChoices: ToolInfo[]; handoffChoices: AgentOption[];
}
export interface StudioDay { day: string; cards: number; runs: number }
export interface Overview { agents: StudioAgent[]; templates: Template[]; days: StudioDay[]; paused: boolean; pendingSuggestions: number; at: string }
export interface WorkItem {
  /** Null when the card is someone's private chat: only agent, state and timing are shared. */
  cardId: string | null; title: string; private: boolean; kind: CardKind; status: CardStatus; agentId: string; agentName: string; agentKind: AgentKind;
  clientName: string | null; person: string | null; interactive: boolean; progress: string | null; error: string | null; notBefore: string | null;
  createdAt: string; startedAt: string | null; finishedAt: string | null; runStatus: string | null; durationMs: number | null; model: string | null; tokens: number | null;
}
export interface WorkPage { items: WorkItem[]; nextCursor: string | null }
export interface AgentConfig {
  name: string; description: string; instructions: string; enabled: boolean; model: string | null; reasoningEffort: string | null; maxTurns: number; tools: string[]; handoffs: string[];
}
export type ConfigPatch = Partial<AgentConfig>;
export interface Policy { name: boolean; instructions: boolean; enabled: boolean; model: boolean; tools: boolean; handoffs: boolean; reason: string | null }
export interface FieldChange { field: keyof AgentConfig; label: string; before: string; after: string; added?: string[]; removed?: string[] }
export interface Revision {
  id: string; version: number; kind: 'baseline' | 'create' | 'edit' | 'suggestion' | 'revert'; note: string | null; restoredVersion: number | null;
  createdBy: string | null; createdAt: string; changedFields: string[]; changes: FieldChange[]; restorable: boolean;
}
export interface Suggestion {
  id: string; agentId: string; agentName: string; person: string; text: string; status: 'pending' | 'accepted' | 'declined';
  reviewNote: string | null; reviewedBy: string | null; reviewedAt: string | null; version: number | null; createdAt: string;
}
export interface AgentDetail {
  agent: StudioAgent; config: AgentConfig; policy: Policy; version: number; updatedAt: string | null; people: number; models: string[]; tools: ToolState[];
  handoffChoices: AgentOption[]; handsTo: string[]; receivesFrom: { id: string; name: string }[]; revisions: Revision[]; suggestions: Suggestion[]; days: StudioDay[]; active: WorkItem[]; recent: WorkItem[];
}
export interface ChangeResult { saved: boolean; version: number | null; changes: FieldChange[]; warnings: string[]; needsToolApproval: boolean; revisionId: string | null }
export interface DirectoryAgent {
  id: string; name: string; description: string; kind: AgentKind; accessGroup: AccessGroup | null; enabled: boolean; custom: boolean;
  myLevel: AccessLevel; counts: { running: number }; tools: (ToolInfo & { reserved: boolean; allowed: boolean })[]; myHandoffs: string[];
  // Only the admin directory includes the shared configuration.
  templateName?: string | null; model?: string | null; reasoningEffort?: string | null; maxTurns?: number;
  instructions?: string; version?: number; updatedAt?: string | null; handsTo?: string[];
}

const at = (id: string) => encodeURIComponent(id);
export const studioApi = {
  overview: () => request<Overview>('GET', '/studio/overview'),
  work: (query: { state: 'active' | 'recent'; agentId?: string; limit?: number; cursor?: string | null }) => request<WorkPage>('GET', '/studio/work', { query }),
  agent: (id: string) => request<AgentDetail>('GET', `/studio/agents/${at(id)}`),
  create: (body: { templateId: string; name: string; description: string; instructions: string; tools: string[]; handoffs: string[]; toolsApproved: true }) =>
    request<{ id: string }>('POST', '/studio/agents', { body }),
  change: (id: string, body: { version: number; patch: ConfigPatch; note?: string; confirm: boolean; toolsApproved?: boolean }) =>
    request<ChangeResult>('POST', `/studio/agents/${at(id)}/changes`, { body }),
  revert: (id: string, body: { version: number; toVersion: number; note?: string; confirm: boolean }) => request<ChangeResult>('POST', `/studio/agents/${at(id)}/revert`, { body }),
  suggestions: (query: { status?: Suggestion['status']; agentId?: string } = {}) => request<{ suggestions: Suggestion[] }>('GET', '/studio/suggestions', { query }),
  review: (id: string, body: { decision: 'accept'; version: number; instructions: string; note?: string; confirm: boolean } | { decision: 'decline'; note?: string }) =>
    request<ChangeResult>('POST', `/studio/suggestions/${at(id)}/review`, { body }),
  directory: (admin: boolean) => request<{ agents: DirectoryAgent[] }>('GET', admin ? '/studio/directory' : '/agent-capabilities'),
};
