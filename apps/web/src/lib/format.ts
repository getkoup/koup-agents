import type { AccessGroup, AccessLevel, AgentId, CardKind, CardOrigin, CardStatus, ChangeAction, ChangeStatus, Lane, UserRole } from '@koup-agents/contracts';

export const AGENT_NAMES: Record<AgentId, string> = {
  mother: 'Mother', account_analyst: 'Account Analyst', meta_manager: 'Meta Manager', creative_head: 'Creative Head',
  creative_team_manager: 'Creative Team Manager', image_ads: 'Image Ads AI', video_editor: 'Video Editors', qc_agent: 'QC Agent',
  qc_reviewer: 'QC Reviewer', sales_manager: 'Sales Manager', client_liaison: 'Client Liaison', safety_check: 'Safety Check Manager',
  safety_reviewer: 'Safety Reviewer', account_success: 'Account Success',
};
export const agentName = (id: string | null | undefined) => (id ? AGENT_NAMES[id as AgentId] ?? id : 'Unknown');

export const GROUPS: AccessGroup[] = ['front', 'analyst', 'meta', 'creative', 'sales', 'liaison', 'success'];
export const GROUP_LABEL: Record<AccessGroup, string> = {
  front: 'Front door', analyst: 'Analyst', meta: 'Meta', creative: 'Creative', sales: 'Sales', liaison: 'Liaison', success: 'Success',
};
export const LEVEL_LABEL: Record<AccessLevel, string> = { 0: 'None', 1: 'Ask only', 2: 'Ask + assign' };
export const ROLE_LABEL: Record<UserRole, string> = {
  system: 'System', owner: 'Owner', ops_manager: 'Ops Manager', account_manager: 'Account Manager', media_buyer: 'Media Buyer',
  creative_lead: 'Creative Lead', sales_lead: 'Sales Lead',
};
export const ROLES: UserRole[] = ['owner', 'ops_manager', 'account_manager', 'media_buyer', 'creative_lead', 'sales_lead'];
export const KIND_LABEL: Record<CardKind, string> = {
  ticket: 'Ticket', daily_run: 'Daily run', question: 'Question', client_message: 'Client message', handoff: 'Handoff',
  change_proposal: 'Change proposal', review: 'Review', follow_up: 'Follow-up', human_task: 'Human task',
};
export const STATUS_LABEL: Record<CardStatus, string> = {
  queued: 'Queued', running: 'Running', waiting_child: 'Waiting on sub-cards', waiting_human: 'Waiting on a person', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
};
export const ORIGIN_LABEL: Record<CardOrigin, string> = { daily: 'Daily run', user: 'Chat', client_group: 'Client group', handoff: 'Handoff', follow_up: 'Follow-up', system: 'System' };
export const LANES: { id: Lane; label: string; hint: string }[] = [
  { id: 'queued', label: 'Queued', hint: 'Ready to be picked up' },
  { id: 'running', label: 'Running', hint: 'Holding a lease' },
  { id: 'waiting', label: 'Waiting', hint: 'On sub-cards, a person or a start time' },
  { id: 'done', label: 'Done', hint: 'Latest 50 finished' },
];
export const CHANGE_STATUS_LABEL: Record<ChangeStatus, string> = {
  submitted: 'Submitted', blocked: 'Blocked by hard limit', reviewing: 'In review', awaiting_approval: 'Awaiting approval', approved: 'Approved',
  rejected: 'Rejected', expired: 'Expired', applied_simulated: 'Applied (simulated)', confirmed: 'Confirmed', rolled_back_simulated: 'Rolled back (simulated)',
};
export const ACTION_LABEL: Record<ChangeAction, string> = {
  pause_ad: 'Pause ad', resume_ad: 'Resume ad', pause_ad_set: 'Pause ad set', resume_ad_set: 'Resume ad set',
  set_daily_budget: 'Set daily budget', move_budget: 'Move budget', update_location_targeting: 'Update location targeting',
};
export const MODELS = [
  'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna',
  'gpt-6.2-sol-900k', 'gpt-6.2-astra-900k', 'gpt-6.1-terra-900k', 'gpt-6.1-sol-900k', 'gpt-6-astra-900k', 'gpt-6-sol-900k', 'gpt-6-luna-900k', 'gpt-5.6-luna-900k',
];

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
/** "in 3h 12m" / "expired" for a future instant. */
export function countdown(iso: string | null | undefined, now = Date.now()): { text: string; expired: boolean; soon: boolean } {
  if (!iso) return { text: '-', expired: false, soon: false };
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return { text: 'expired', expired: true, soon: false };
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const text = h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`;
  return { text, expired: false, soon: ms < 3600_000 };
}
export function duration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}
export function num(n: number | null | undefined, digits = 0): string {
  if (n == null || Number.isNaN(n)) return '-';
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}
export function money(n: number | null | undefined, currency?: string | null): string {
  if (n == null) return '-';
  const v = n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return currency ? `${currency} ${v}` : v;
}
export function pct(n: number | null | undefined): string {
  if (n == null) return '-';
  return `${n > 0 ? '+' : ''}${n.toFixed(Math.abs(n) < 10 ? 1 : 0)}%`;
}
export function display(v: unknown): string {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

/** "1-10, 15" -> [1..10, 15]. Returns an error string for bad input. */
export function parseRanges(input: string): { ok: true; values: number[] } | { ok: false; error: string } {
  const out = new Set<number>();
  const parts = input.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const m = /^(\d{1,2})(?:\s*[-:]\s*(\d{1,2}))?$/.exec(part);
    if (!m) return { ok: false, error: `"${part}" is not a number or range.` };
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > 50 || a > b) return { ok: false, error: `"${part}" must be within 1-50, low to high.` };
    for (let i = a; i <= b; i++) out.add(i);
  }
  return { ok: true, values: [...out].sort((x, y) => x - y) };
}
export function formatRanges(values: number[]): string {
  const v = [...new Set(values)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < v.length; ) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++;
    parts.push(j > i ? `${v[i]}-${v[j]}` : `${v[i]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/** Who a human or agent may hand a finished card to (SPEC section 8). */
export const HANDOFF_TARGETS: Partial<Record<AgentId, AgentId[]>> = {
  creative_team_manager: ['image_ads', 'video_editor'],
  video_editor: ['qc_agent'],
  qc_reviewer: ['meta_manager'],
};
