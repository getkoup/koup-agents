// Static seed content from docs/SPEC.md sections 4.8 and 8 (agents, tools, handoff rules, users, default settings).
import type { AccessGroup, AgentId, AgentKind, UserRole, ApprovalPower } from '@koup-agents/contracts';

export const GROUPS: AccessGroup[] = ['front', 'analyst', 'meta', 'creative', 'sales', 'liaison', 'success'];

export interface AgentSeed {
  id: AgentId; name: string; kind: AgentKind; group: AccessGroup | null; profile: string | null;
  model: string | null; reasoning: 'low' | 'medium' | 'high' | 'xhigh' | null; maxTurns: number; description: string;
}

export const AGENTS: AgentSeed[] = [
  { id: 'mother', name: 'Mother', kind: 'ai', group: 'front', profile: 'koup-mother', model: 'gpt-6.2-sol', reasoning: 'medium', maxTurns: 24, description: 'Answers everyday questions, checks permitted booking counts and routes specialist work.' },
  { id: 'account_analyst', name: 'Account Analyst', kind: 'ai', group: 'analyst', profile: 'koup-analyst', model: 'gpt-6.2-astra', reasoning: 'high', maxTurns: 24, description: 'Audits a client: bookings, leads, CPL and CAC. Labels the cause as marketing or sales.' },
  { id: 'meta_manager', name: 'Meta Manager', kind: 'ai', group: 'meta', profile: 'koup-meta', model: 'gpt-6.2-sol', reasoning: 'high', maxTurns: 12, description: 'Plans Meta ad changes (pause, budget, targeting) as proposals. Applying is simulated.' },
  { id: 'creative_head', name: 'Creative Head', kind: 'ai', group: 'creative', profile: 'koup-creative-head', model: 'gpt-6.2-sol', reasoning: 'medium', maxTurns: 8, description: 'Writes creative briefs for the creative team.' },
  { id: 'creative_team_manager', name: 'Creative Team Manager', kind: 'human', group: 'creative', profile: null, model: null, reasoning: null, maxTurns: 12, description: 'Person who assigns creative work to image and video producers.' },
  { id: 'image_ads', name: 'Image Ads AI', kind: 'ai', group: 'creative', profile: 'koup-image-ads', model: 'gpt-6.1-terra', reasoning: 'medium', maxTurns: 6, description: 'Drafts 3 to 5 image ad variants (copy plus an image prompt).' },
  { id: 'video_editor', name: 'Video Editors', kind: 'human', group: 'creative', profile: null, model: null, reasoning: null, maxTurns: 12, description: 'People who produce video ads.' },
  { id: 'qc_agent', name: 'QC Agent', kind: 'ai', group: 'creative', profile: 'koup-qc', model: 'gpt-6-luna', reasoning: 'low', maxTurns: 6, description: 'Checks creative variants for policy risk, brand fit and CTA.' },
  { id: 'qc_reviewer', name: 'QC Reviewer', kind: 'human', group: 'creative', profile: null, model: null, reasoning: null, maxTurns: 12, description: 'Person who signs off creative after the QC agent passes it.' },
  { id: 'sales_manager', name: 'Sales Manager', kind: 'ai', group: 'sales', profile: 'koup-sales', model: 'gpt-6.2-sol', reasoning: 'high', maxTurns: 12, description: 'Audits follow-up speed, show rate, stuck opportunities and lead quality.' },
  { id: 'client_liaison', name: 'Client Liaison', kind: 'ai', group: 'liaison', profile: 'koup-liaison', model: 'gpt-6-luna', reasoning: 'low', maxTurns: 10, description: 'Talks to clients in their group, acknowledges messages and posts client-safe updates.' },
  { id: 'safety_check', name: 'Safety Check Manager', kind: 'code', group: null, profile: null, model: null, reasoning: null, maxTurns: 12, description: 'Code gate: hard limits, review, approval and simulated apply for every change.' },
  { id: 'safety_reviewer', name: 'Safety Reviewer', kind: 'ai', group: null, profile: 'koup-safety-reviewer', model: 'gpt-6.2-astra', reasoning: 'high', maxTurns: 8, description: 'Independent second look at a proposed change using the data.' },
  { id: 'account_success', name: 'Account Success', kind: 'ai', group: 'success', profile: 'koup-success', model: 'gpt-6.1-terra', reasoning: 'medium', maxTurns: 8, description: 'Confirms applied changes and runs the 3 and 7 day follow-ups.' },
];

const READ = ['koup_context', 'list_clients', 'resolve_client', 'describe_data', 'query_data', 'report', 'read_board', 'get_card', 'update_my_card'];
export const AGENT_TOOLS: Record<string, string[]> = {
  // Mira reads data under the Analyst's grants (15_permissions.sql) and asks specialists with ask_specialist.
  // ask_specialist is also the coordinator's routing grant (coaching, report events, evidence). route_to_agent is gone:
  // no non-chat flow runs Mira (the daily ticket only waits for its Analyst child), so chat was its only use.
  mother: ['koup_context', 'list_clients', 'resolve_client', 'booking_counts', 'describe_data', 'query_data', 'report', 'read_board', 'get_card', 'update_my_card', 'check_access', 'ask_specialist', 'conversation_history', 'search_knowledge', 'get_knowledge', 'list_rules', 'propose_learning'],
  account_analyst: [...READ, 'record_finding', 'handoff', 'conversation_history', 'search_knowledge', 'get_knowledge', 'list_rules', 'propose_learning'],
  meta_manager: [...READ, 'propose_change', 'handoff'],
  sales_manager: [...READ, 'record_finding', 'handoff'],
  creative_head: [...READ, 'handoff'],
  image_ads: ['koup_context', 'get_card', 'update_my_card', 'submit_creative'],
  qc_agent: ['koup_context', 'get_card', 'update_my_card', 'submit_qc'],
  client_liaison: ['koup_context', 'resolve_client', 'read_board', 'get_card', 'update_my_card', 'read_client_group', 'post_to_client_group', 'handoff'],
  safety_reviewer: ['koup_context', 'get_card', 'query_data', 'report', 'submit_review'],
  account_success: [...READ, 'confirm_change', 'complete_follow_up', 'handoff'],
};

/**
 * Mira intelligence tools (build plan 3.2) that are declared but not yet active. Not seeded into app.agent_tool and
 * not offered in Studio. When an owner switches a tool on, it moves the tool from here into AGENT_TOOLS and deletes
 * its line from the gate in app_private.tool_allowed (15_permissions.sql). The gate also refuses these tools if a
 * row exists, so a stray grant cannot expose a stub. Every intelligence tool is active now (W6 switched on
 * propose_learning last), so the list is empty.
 */
export const PENDING_AGENT_TOOLS: Record<string, string[]> = {};

export const HANDOFF_RULES: [AgentId, AgentId][] = [
  ['account_analyst', 'meta_manager'], ['account_analyst', 'sales_manager'],
  ['meta_manager', 'creative_head'], ['meta_manager', 'client_liaison'],
  ['sales_manager', 'meta_manager'], ['sales_manager', 'client_liaison'],
  ['client_liaison', 'sales_manager'],
  ['creative_head', 'creative_team_manager'],
  ['creative_team_manager', 'image_ads'], ['creative_team_manager', 'video_editor'],
  ['video_editor', 'qc_agent'],
  ['qc_reviewer', 'meta_manager'],
  ['account_success', 'client_liaison'], ['account_success', 'account_analyst'],
];

export interface UserSeed {
  n: number; handle: string; displayName: string; role: UserRole; levels: (0 | 1 | 2)[]; ordinals: [number, number];
  approvalPower: ApprovalPower; kill: boolean; admin: boolean;
}
export const userId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const USERS: UserSeed[] = [
  { n: 0, handle: 'system', displayName: 'System (07:00 run)', role: 'system', levels: [2, 2, 2, 2, 2, 2, 2], ordinals: [1, 50], approvalPower: 'none', kill: false, admin: false },
  { n: 1, handle: 'owner', displayName: 'Maya (Owner)', role: 'owner', levels: [2, 2, 2, 2, 2, 2, 2], ordinals: [1, 50], approvalPower: 'all', kill: true, admin: true },
  { n: 2, handle: 'ops', displayName: 'Omar (Ops Manager)', role: 'ops_manager', levels: [2, 2, 2, 2, 2, 2, 2], ordinals: [1, 50], approvalPower: 'all', kill: false, admin: true },
  { n: 3, handle: 'am', displayName: 'Asha (Account Manager)', role: 'account_manager', levels: [2, 2, 2, 1, 2, 2, 2], ordinals: [1, 10], approvalPower: 'own_clients', kill: false, admin: false },
  { n: 4, handle: 'buyer', displayName: 'Ben (Media Buyer)', role: 'media_buyer', levels: [2, 1, 2, 2, 0, 0, 0], ordinals: [1, 20], approvalPower: 'none', kill: false, admin: false },
  { n: 5, handle: 'creative', displayName: 'Chloe (Creative Lead)', role: 'creative_lead', levels: [2, 0, 1, 2, 0, 0, 0], ordinals: [1, 50], approvalPower: 'none', kill: false, admin: false },
  { n: 6, handle: 'sales', displayName: 'Sam (Sales Lead)', role: 'sales_lead', levels: [2, 1, 0, 0, 2, 2, 0], ordinals: [11, 25], approvalPower: 'none', kill: false, admin: false },
];

export function defaultSettings(daily: { clientLimit: number; clientIds: string[] | null; timezone: string }) {
  return {
    hard_limits: {
      humanAbovePctPerDay: 20,
      autoApplyMaxAbsDelta: { default: 50, INR: 4000, USD: 50 },
      blockAbovePctPerDay: 300,
      accountManagerMaxPct: 100,
      maxChangesPerClientPerDay: 5,
      allowedActions: ['pause_ad', 'resume_ad', 'pause_ad_set', 'resume_ad_set', 'set_daily_budget', 'move_budget', 'update_location_targeting'],
      autoApplyActions: ['pause_ad', 'pause_ad_set', 'set_daily_budget', 'move_budget'],
      reviewerRequired: true,
      approvalTtlHours: 24,
      watchdogIntervalMinutes: 15,
      watchdogWindowHours: 48,
      watchdogOverspendRatio: 1.25,
      followUpDays: [3, 7],
    },
    daily_run: { clientLimit: daily.clientLimit, clientIds: daily.clientIds, time: '07:00', timezone: daily.timezone },
    kill_switch: { enabled: false, reason: null, changedByUserId: null, changedAt: null },
  };
}
