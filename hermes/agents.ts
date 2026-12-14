// Profile definitions for the AI agents (SPEC section 8). The database row is the source of truth for
// model, reasoning and max turns at run time; these values are only the install-time defaults.
export type Reasoning = 'low' | 'medium' | 'high' | 'xhigh';

export interface ProfileDef {
  agentId: string;
  name: string;
  profile: string;
  model: string;
  reasoning: Reasoning;
  maxTurns: number;
}

export const SCHEDULER_PROFILE = 'koup-scheduler';

export const AGENT_PROFILES: ProfileDef[] = [
  { agentId: 'mother', name: 'Mother', profile: 'koup-mother', model: 'gpt-6.2-sol', reasoning: 'medium', maxTurns: 24 },
  { agentId: 'account_analyst', name: 'Account Analyst', profile: 'koup-analyst', model: 'gpt-6.2-astra', reasoning: 'high', maxTurns: 24 },
  { agentId: 'meta_manager', name: 'Meta Manager', profile: 'koup-meta', model: 'gpt-6.2-sol', reasoning: 'high', maxTurns: 12 },
  { agentId: 'creative_head', name: 'Creative Head', profile: 'koup-creative-head', model: 'gpt-6.2-sol', reasoning: 'medium', maxTurns: 8 },
  { agentId: 'image_ads', name: 'Image Ads AI', profile: 'koup-image-ads', model: 'gpt-6.1-terra', reasoning: 'medium', maxTurns: 6 },
  { agentId: 'qc_agent', name: 'QC Agent', profile: 'koup-qc', model: 'gpt-6-luna', reasoning: 'low', maxTurns: 6 },
  { agentId: 'sales_manager', name: 'Sales Manager', profile: 'koup-sales', model: 'gpt-6.2-sol', reasoning: 'high', maxTurns: 12 },
  { agentId: 'client_liaison', name: 'Client Liaison', profile: 'koup-liaison', model: 'gpt-6-luna', reasoning: 'low', maxTurns: 10 },
  { agentId: 'safety_reviewer', name: 'Safety Reviewer', profile: 'koup-safety-reviewer', model: 'gpt-6.2-astra', reasoning: 'high', maxTurns: 8 },
  { agentId: 'account_success', name: 'Account Success', profile: 'koup-success', model: 'gpt-6.1-terra', reasoning: 'medium', maxTurns: 8 },
];
