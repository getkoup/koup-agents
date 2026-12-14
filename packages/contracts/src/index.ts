import type { BookingStatus } from './booking-status';
export type UserRole = 'system' | 'owner' | 'ops_manager' | 'account_manager' | 'media_buyer' | 'creative_lead' | 'sales_lead';
export type ApprovalPower = 'none' | 'own_clients' | 'all';
export type AccessGroup = 'front' | 'analyst' | 'meta' | 'creative' | 'sales' | 'liaison' | 'success';
export type AccessLevel = 0 | 1 | 2;
export const DASHBOARD_PERIODS = [1, 7, 14, 30] as const;
export const DASHBOARD_FOCUS = ['overview', 'bookings', 'ads', 'sales'] as const;
export interface Dashboard {
  id: string;
  clientId: string;
  clientName: string;
  period: typeof DASHBOARD_PERIODS[number];
  focus: typeof DASHBOARD_FOCUS[number];
  revision: number;
  mine: boolean;
  everyone: boolean;
  recipients: string[];
}
export type AgentId = `custom_${string}` | 'mother' | 'account_analyst' | 'meta_manager' | 'creative_head' | 'creative_team_manager' | 'image_ads' | 'video_editor'
  | 'qc_agent' | 'qc_reviewer' | 'sales_manager' | 'client_liaison' | 'safety_check' | 'safety_reviewer' | 'account_success';
export type AgentKind = 'ai' | 'human' | 'code';
export type CardKind = 'ticket' | 'daily_run' | 'question' | 'client_message' | 'handoff' | 'change_proposal' | 'review' | 'follow_up' | 'human_task';
export type CardStatus = 'queued' | 'running' | 'waiting_child' | 'waiting_human' | 'done' | 'failed' | 'cancelled';
export type CardOrigin = 'daily' | 'user' | 'client_group' | 'handoff' | 'follow_up' | 'system';
export type Lane = 'queued' | 'running' | 'waiting' | 'done';
export type ChangeStatus = 'submitted' | 'blocked' | 'reviewing' | 'awaiting_approval' | 'approved' | 'rejected' | 'expired' | 'applied_simulated' | 'confirmed' | 'rolled_back_simulated';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export type FindingLabel = 'MARKETING' | 'SALES' | 'NONE' | 'DATA_GAP';
export type ChangeAction = 'pause_ad' | 'resume_ad' | 'pause_ad_set' | 'resume_ad_set' | 'set_daily_budget' | 'move_budget' | 'update_location_targeting';
export type ErrorCode = 'unauthenticated' | 'forbidden' | 'not_found' | 'invalid' | 'conflict' | 'kill_switch' | 'internal';
export type Iso = string;   // ISO-8601 timestamp
export type Uuid = string;

export interface ApiError { error: { code: ErrorCode; message: string } }

export interface User { id: Uuid; handle: string; displayName: string; role: UserRole; approvalPower: ApprovalPower; canKillSwitch: boolean; canAdmin: boolean; active: boolean }
export interface Persona { name: string; instructions: string; style: 'Concise' | 'Balanced' | 'Detailed' }
export interface PreferenceHistory {
  userId: Uuid;
  clientId: Uuid | null;
  version: number;
  persona: Persona;
  previous: { version: number; instructions: string; createdAt: Iso }[];
}

// Read on demand for one answer. The lesson is only what the signed-in user
// actually wrote; an agent's suggested change is a learning proposal (W6).
export interface AnswerCoachingContext {
  clientId: Uuid | null;
  lesson?: { correction: string };
}

// Only an explicit, standalone correction is a shortcut. Questions, quoted
// text and commands use their usual paths and never imply a durable save.
export function separatesDmLeads(text: string) {
  return /^(?:please\s+)?always\s+(?:(?:show|list|report|count)\s+dm\s+leads\s+separately|separate\s+dm\s+leads)[.!]?$/i.test(text.trim());
}
export interface SessionInfo {
  livePort?: number;
  persona?: Persona;
  adminCanAssign?: boolean;
  viewingAs?: { id: Uuid; displayName: string; previewId: Uuid };
  user: User; agentLevels: Record<AccessGroup, AccessLevel>; clientIds: Uuid[] }
export interface SupportRead { id: Uuid; expiresAt: Iso }
export interface SupportPreview {
  previewId: Uuid;
  user: User;
  canReadGroups: boolean;
  clients: string[];
  specialists: { name: string; level: AccessLevel; enabled: boolean; reports: boolean; bookings: boolean; queries: boolean }[];
  activity: { running: number; waiting: number };
  read: SupportRead | null;
}
export interface SupportChats { previewId: Uuid; chats: { id: Uuid; updatedAt: Iso }[] }
export interface SupportTranscript extends SupportRead {
  messages: { role: 'user' | 'assistant'; content: string; createdAt: Iso }[];
}
export interface Client { id: Uuid; ordinal: number; name: string; currency: string | null; serviceAreaCities: string[] }
export interface Agent {
  id: AgentId; name: string; kind: AgentKind; accessGroup: AccessGroup | null; hermesProfile: string | null;
  model: string | null; reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | null; maxTurns: number; enabled: boolean;
  description: string; myLevel: AccessLevel; status: { running: number; queued: number; lastRunAt: Iso | null };
}
export interface Conversation { id: Uuid; title: string; pinnedAgentId: AgentId | null; createdAt: Iso; updatedAt: Iso }
/**
 * 403 for the person's own conversation after they lost access to a client it
 * used. No content of the conversation is returned. Anyone else's
 * conversation is 404 "No such conversation.".
 */
export const CONVERSATION_ACCESS_REMOVED = 'Your access to this client was removed, so this conversation can no longer be continued.';
export interface ChatTask {
  cardId: Uuid; userMessageId: Uuid; agentId: AgentId;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  runId: Uuid | null; attempts: number; retryAt: Iso | null;
  canRetry: boolean; canRemove: boolean;
  // Display hint only. The coaching endpoint rechecks eligibility on open.
  revised?: true;
}
export interface Message { id: Uuid; conversationId: Uuid; role: 'user' | 'assistant' | 'system'; agentId: AgentId | null; authorUserId: Uuid | null; runId: Uuid | null; cardId: Uuid | null; content: string; createdAt: Iso }

export interface Card {
  id: Uuid; kind: CardKind; status: CardStatus; lane: Lane; agentId: AgentId; clientId: Uuid | null; clientName: string | null;
  title: string; input: Record<string, unknown>; output: Record<string, unknown> | null; progress: string | null; origin: CardOrigin;
  actingUserId: Uuid; actingUserName: string; clientScope: Uuid[] | null; parentCardId: Uuid | null; rootCardId: Uuid | null;
  conversationId: Uuid | null; changeRequestId: Uuid | null; interactive: boolean; notBefore: Iso | null;
  leaseOwner: string | null; leaseExpiresAt: Iso | null; attempts: number; lastError: string | null;
  createdAt: Iso; updatedAt: Iso; startedAt: Iso | null; finishedAt: Iso | null;
}
export interface CardEvent { id: number; cardId: Uuid; type: string; actorKind: 'agent' | 'user' | 'system'; actorId: string | null; data: Record<string, unknown>; createdAt: Iso }
export interface Run {
  id: Uuid; cardId: Uuid; agentId: AgentId; hermesProfile: string; model: string; reasoningEffort: string | null;
  status: 'starting' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'; exitCode: number | null;
  tokens: { input: number; output: number; total: number; cache_read: number; cache_write: number } | null;
  durationMs: number | null; error: string | null; startedAt: Iso; finishedAt: Iso | null;
}
export interface CardDetail { card: Card; events: CardEvent[]; children: Card[]; runs: Run[]; changeRequest: ChangeRequest | null }

export interface ChangeStep {
  action: ChangeAction;
  entityType: 'ad' | 'ad_set' | 'campaign';
  entityId: Uuid;                 // koup_data id; move_budget: the "from" ad set
  entityName?: string;
  params:
    | Record<string, never>                                   // pause_*/resume_*
    | { newDailyBudget: number }                              // set_daily_budget (account currency, major units)
    | { toEntityId: Uuid; amountDaily: number }               // move_budget (ad_set -> ad_set)
    | { includeCities: string[]; excludeCities?: string[] };  // update_location_targeting (ad_set)
}
export interface StepEvaluation {
  stepIndex: number; entityType: 'ad' | 'ad_set' | 'campaign'; entityId: Uuid; field: 'status' | 'daily_budget' | 'targeting';
  before: unknown; after: unknown; deltaAbs: number | null; deltaPctToday: number | null; currency: string | null;
}
export interface HardLimitEvaluation { ok: boolean; blockedReasons: string[]; humanReasons: string[]; steps: StepEvaluation[]; changesTodayForClient: number; evaluatedAt: Iso }
export interface ReviewVerdict { verdict: 'approve' | 'needs_human' | 'reject'; risk: 'low' | 'medium' | 'high'; reasons: string[]; reviewerRunId: Uuid; at: Iso }
export interface SimulatedRequest { system: 'meta'; method: 'POST'; url: string; body: Record<string, string | number>; note: string }
export interface Approval {
  id: Uuid; changeRequestId: Uuid; status: ApprovalStatus; requiredPower: 'own_clients' | 'all'; requestedAt: Iso; expiresAt: Iso;
  decidedByUserId: Uuid | null; decidedByName: string | null; decidedAt: Iso | null; note: string | null; canIDecide: boolean;
}
export interface ChangeRequest {
  id: Uuid; cardId: Uuid; proposedByAgentId: AgentId; actingUserId: Uuid; clientId: Uuid; clientName: string; origin: CardOrigin;
  steps: ChangeStep[]; rationale: string; expectedEffect: string; evaluation: HardLimitEvaluation | null; review: ReviewVerdict | null;
  needsHuman: boolean | null; status: ChangeStatus; simulatedRequests: SimulatedRequest[] | null;
  appliedAt: Iso | null; confirmedAt: Iso | null; watchdogUntil: Iso | null; createdAt: Iso; approval: Approval | null;
}
export interface WatchdogCheck { id: number; changeRequestId: Uuid; checkedAt: Iso; result: 'ok' | 'no_new_data' | 'tripped' | 'skipped_kill_switch'; data: Record<string, unknown> }
export interface ClientGroupMessage { id: Uuid; clientId: Uuid; authorKind: 'client' | 'agent' | 'staff'; authorLabel: string; agentId: AgentId | null; body: string; createdAt: Iso }

export interface HardLimits {
  humanAbovePctPerDay: number; autoApplyMaxAbsDelta: Record<string, number>; blockAbovePctPerDay: number; accountManagerMaxPct: number;
  maxChangesPerClientPerDay: number; allowedActions: ChangeAction[]; autoApplyActions: ChangeAction[]; reviewerRequired: boolean;
  approvalTtlHours: number; watchdogIntervalMinutes: number; watchdogWindowHours: number; watchdogOverspendRatio: number; followUpDays: number[];
}
export interface DailyRunSettings { clientLimit: number; clientIds: Uuid[] | null; time: '07:00'; timezone: string }
export interface KillSwitch { enabled: boolean; reason: string | null; changedByUserId: Uuid | null; changedAt: Iso | null }
export interface Settings { hardLimits: HardLimits; dailyRun: DailyRunSettings; killSwitch: KillSwitch; dataAsOf: string }
export interface AccessMatrixRow {
  user: User;
  agentLevels: Record<AccessGroup, AccessLevel>;
  clientOrdinals: number[];
  version?: string;
}
export interface ClientCoverage {
  ghl: 'complete' | 'incomplete' | 'disabled';
  meta: 'complete' | 'incomplete' | 'disabled';
  metaSpend: boolean | null;
  attribution: boolean;
  /** Self only. Null if any enabled spend account lacks a sync time. */
  oldestSpendSync?: Iso | null;
}
export interface EffectiveAccess {
  active: boolean;
  approvalPower: ApprovalPower;
  manageClients: boolean;
  assignGroups: boolean;
  directBookingSkill: boolean;
  clients: { ordinal: number; name: string; coverage: ClientCoverage | null }[];
  specialists: { id: string; name: string; kind: AgentKind; level: AccessLevel; skills: { tool: string; label: string }[] }[];
}
export interface DailyRun { id: Uuid; clientId: Uuid; clientName: string; runDate: string; triggeredBy: 'cron' | 'manual'; ticketCardId: Uuid | null; ticketStatus: CardStatus | null }
export interface AuditEntry { id: number; at: Iso; actorKind: 'user' | 'agent' | 'system'; actorUserId: Uuid | null; actorName: string | null; agentId: string | null; action: string; targetType: string | null; targetId: string | null; clientId: Uuid | null; outcome: 'allowed' | 'denied' | 'error' | 'info'; details: Record<string, unknown> }
export interface Health { ok: boolean; db: boolean; sourceDb: boolean; hermes: { bin: string; version: string | null; profilesInstalled: string[] }; killSwitch: boolean; runs: { running: number; queued: number }; dataAsOf: string | null }

/** SSE events. `id:` = run_event.seq (conversation/board) or message id (client group). */
export type StreamEvent =
  | { type: 'message.created'; message: Message }
  | { type: 'run.started'; userMessageId?: Uuid; resuming?: boolean; runId: Uuid; cardId: Uuid; agentId: AgentId; agentName: string; model: string }
  | { type: 'text.delta'; runId: Uuid; text: string }
  | { type: 'tool.started'; runId: Uuid; toolCallId: string | null; name: string; input: unknown }
  | { type: 'tool.completed'; runId: Uuid; toolCallId: string | null; name: string; isError: boolean; durationMs: number; outputPreview: string; ambiguous?: boolean; reportPeriod?: {from:string; to:string; timezone?:string; compare?:{from:string; to:string}} }
  | { type: 'route'; runId: Uuid; fromAgentId: AgentId; toAgentId: AgentId; cardId: Uuid }
  | { type: 'run.completed'; artifactSaved?: boolean; runId: Uuid; messageId: Uuid | null; tokens: Run['tokens']; durationMs: number }
  | { type: 'run.failed'; runId: Uuid; error: string }
  /** Which prompt layers and versions a run used (build plan 3.3). Character counts only, never prompt text. */
  | { type: 'prompt.layers'; runId: Uuid; layers: Array<{ id: string; version?: number; chars: number }> }
  | { type: 'card.updated'; card: Card }
  | { type: 'approval.updated'; approval: Approval }
  /** Pending learning proposals this person may decide (W6). Sent when the stream opens and whenever the count changes. */
  | { type: 'learning.pending'; pending: number }
  | { type: 'client_group.message'; message: ClientGroupMessage }
  | { type: 'kill_switch'; killSwitch: KillSwitch };

export * from './booking-status';
/** These reports cannot be interpreted from a partial list of GHL locations. */
export const GHL_REPORTS: readonly string[] = ['booking_counts','booking_breakdown','lead_sources','speed_to_lead','appointment_outcomes','stuck_opportunities','lead_quality'];

/** Observed GHL appointments by creation day. No observed cohort is unknown without sync evidence. */
export interface BookingCounts {
  created: number | null;
  cancelled: number | null;
  remaining: number | null;
  deleted: number | null;
}
export interface BookingCountsReport {
  from: string;
  to: string;
  timezone: string;
  timezoneSource: 'requested' | 'client' | 'agency_fallback' | 'utc_fallback';
  name: 'booking_counts';
  client: string;
  totals: BookingCounts;
  coverage: {
    source: 'GHL';
    locations: number;
    connectionsComplete: true;
    status: 'unverified';
    checkedAt: string;
    lastSyncAt: null;
    copyAsOf: null;
  };
  rows: (BookingCounts & { date: string })[];
}
export interface CreativeMetrics {
  spend: number;
  leads: number;
  bookings: number | null;
  unpriced: number | null;
  bookingValue: number | null;
  bookingRoas: number | null;
}
export interface CreativeReport {
  client: string;
  from: string;
  to: string;
  currency: string;
  timezone: string;
  statuses: BookingStatus[];
  sources: { metaComplete: boolean; ghlComplete: boolean; attributionAvailable: boolean };
  warning?: string;
  totalAds: number;
  totals: CreativeMetrics;
  rows: (CreativeMetrics & { adId: string; ad: string; headline: string | null })[];
  nextOffset: number | null;
}

/** Display definitions for the Advanced Analytics report. No client-supplied SQL. */
export const CREATIVE_RULES = [
  ['Spend', 'Windsor reports spend by Meta ad and reporting day. Ads with spend, leads or attributed bookings are included.'],
  ['Leads', 'DM campaigns count messaging conversations. Website destinations count website leads. Other campaigns count instant form submissions. Each ad uses one counter.'],
  ['Bookings', 'GHL appointments count on the day they were created in the agency time zone. Exclude deleted appointments and require an exact match to the client’s Meta ad, ad set and campaign. All six statuses count by default.'],
  ['Booking value', 'Only structured GHL prices contribute to expected value in USD. Missing prices are flagged. Payments and won deals are separate measures.'],
  ['Booking ROAS', 'Expected booking value divided by ad spend. No ratio is shown for zero spend, unavailable attribution or non-USD spend.'],
] as const;

/** Region/City names and UTC only. Intl also accepts offsets and abbreviations, which do not follow daylight saving. */
export function isTimeZone(tz: string): boolean {
  if (tz !== 'UTC' && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/.test(tz)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; }
}

export function reportPeriod(from: string | undefined, to: string): { from: string; to: string } | 'invalid' | 'reversed' | 'limit' {
  const day = 86_400_000;
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0,10) === value;
  if (!valid(to)) return 'invalid';
  const start = from ?? new Date(Date.parse(to) - 6 * day).toISOString().slice(0,10);
  if (!valid(start) || start.startsWith('0000')) return 'invalid';
  if (start > to) return 'reversed';
  if (Date.parse(to) - Date.parse(start) >= 92 * day) return 'limit';
  return { from: start, to };
}

// Shift validated calendar labels, never local instants. The booking reader
// resolves each local midnight independently, including across DST changes.
export function previousBookingPeriod(period: {from:string; to:string}) {
  const first = Date.parse(period.from);
  const end = first - 86_400_000;
  const start = end - (Date.parse(period.to) - first);
  if (start < Date.parse('0001-01-01')) return;
  return {from:new Date(start).toISOString().slice(0,10), to:new Date(end).toISOString().slice(0,10)};
}

export { matchingToolCalls } from './tool-calls';

export * from './workspace';
export * from './entities';
export * from './artifacts';
export * from './calculations';
export * from './intelligence';
export * from './prompt/core';
