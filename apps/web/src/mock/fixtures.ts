import type { AccessGroup, AccessLevel, Agent, AgentId, ApprovalPower, Client, HardLimits, User, UserRole } from '@koup-agents/contracts';

export const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const userId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const clientId = (ord: number) => uid('c0a00000', ord);

export const DATA_AS_OF = '2026-12-10';

export interface SeedUser extends User { levels: Record<AccessGroup, AccessLevel>; ordinals: number[] }
const L = (a: number[]): Record<AccessGroup, AccessLevel> => ({ front: a[0], analyst: a[1], meta: a[2], creative: a[3], sales: a[4], liaison: a[5], success: a[6] } as Record<AccessGroup, AccessLevel>);
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const U = (n: number, handle: string, displayName: string, role: UserRole, levels: number[], ordinals: number[], approvalPower: ApprovalPower, kill: boolean, admin: boolean): SeedUser =>
  ({ id: userId(n), handle, displayName, role, approvalPower, canKillSwitch: kill, canAdmin: admin, active: true, levels: L(levels), ordinals });

export const SEED_USERS: SeedUser[] = [
  U(0, 'system', 'System (07:00 run)', 'system', [2, 2, 2, 2, 2, 2, 2], range(1, 50), 'none', false, false),
  U(1, 'owner', 'Maya (Owner)', 'owner', [2, 2, 2, 2, 2, 2, 2], range(1, 50), 'all', true, true),
  U(2, 'ops', 'Omar (Ops Manager)', 'ops_manager', [2, 2, 2, 2, 2, 2, 2], range(1, 50), 'all', false, true),
  U(3, 'am', 'Asha (Account Manager)', 'account_manager', [2, 2, 2, 1, 2, 2, 2], range(1, 10), 'own_clients', false, false),
  U(4, 'buyer', 'Ben (Media Buyer)', 'media_buyer', [2, 1, 2, 2, 0, 0, 0], range(1, 20), 'none', false, false),
  U(5, 'creative', 'Chloe (Creative Lead)', 'creative_lead', [2, 0, 1, 2, 0, 0, 0], range(1, 50), 'none', false, false),
  U(6, 'sales', 'Sam (Sales Lead)', 'sales_lead', [2, 1, 0, 0, 2, 2, 0], range(11, 25), 'none', false, false),
];

const CLIENT_NAMES = [
  'Bright Smile Dental', 'Glow Med Spa', 'Peak Physio', 'Harbor Law Group', 'Evergreen Landscaping', 'Northside Chiropractic', 'Lumen Skin Clinic', 'Atlas Roofing',
  'Willow Pediatrics', 'Summit Fitness', 'Copperline Plumbing', 'Maple Vision Care', 'Riverbend Realty', 'Orchid Wellness', 'Pioneer Auto Repair', 'Bayview Orthodontics',
  'Sterling Tax Advisors', 'Aurora Hair Studio', 'Granite HVAC', 'Juniper Veterinary', 'Cedar Hill Dental', 'Blue Harbor Cosmetics', 'Redwood Solar', 'Meadow Yoga',
  'Iron Gate Security', 'Lakeshore Dermatology', 'Fable Bakery', 'Quartz Realty', 'Beacon Immigration Law', 'Sage Counseling', 'Vista Eye Surgery', 'Trailhead Outfitters',
  'Maverick Moving', 'Cobalt IT Services', 'Silverline Dental', 'Harvest Nutrition', 'Oakridge Pools', 'Starlight Events', 'Ember Grill', 'Prism Photography',
  'Tidal Surf School', 'Keystone Insurance', 'Nova Laser Clinic', 'Palm Court Spa', 'Birch Family Dental', 'Alpine Windows', 'Crescent Dentistry', 'Zenith Auto Glass',
  'Lotus Ayurveda', 'Foxglove Florists',
];
export const CLIENTS: Client[] = CLIENT_NAMES.map((name, i) => ({
  id: clientId(i + 1), ordinal: i + 1, name, currency: i % 7 === 3 ? 'INR' : 'USD',
  serviceAreaCities: [['Austin', 'Round Rock', 'Cedar Park'], ['Denver', 'Aurora', 'Lakewood'], ['Tampa', 'Brandon', 'Clearwater']][i % 3],
}));

export const DEFAULT_LIMITS: HardLimits = {
  humanAbovePctPerDay: 20, autoApplyMaxAbsDelta: { default: 50, INR: 4000, USD: 50 }, blockAbovePctPerDay: 300, accountManagerMaxPct: 100,
  maxChangesPerClientPerDay: 5,
  allowedActions: ['pause_ad', 'resume_ad', 'pause_ad_set', 'resume_ad_set', 'set_daily_budget', 'move_budget', 'update_location_targeting'],
  autoApplyActions: ['pause_ad', 'pause_ad_set', 'set_daily_budget', 'move_budget'],
  reviewerRequired: true, approvalTtlHours: 24, watchdogIntervalMinutes: 15, watchdogWindowHours: 48, watchdogOverspendRatio: 1.25, followUpDays: [3, 7],
};

type AgentSeed = Omit<Agent, 'myLevel' | 'status'>;
export const AGENT_SEEDS: AgentSeed[] = [
  { id: 'mother', name: 'Mother', kind: 'ai', accessGroup: 'front', hermesProfile: 'koup-mother', model: 'gpt-6.2-sol', reasoningEffort: 'medium', maxTurns: 6, enabled: true, description: 'The front door. Checks your access, finds the right agent and routes your question.' },
  { id: 'account_analyst', name: 'Account Analyst', kind: 'ai', accessGroup: 'analyst', hermesProfile: 'koup-analyst', model: 'gpt-6.2-astra', reasoningEffort: 'high', maxTurns: 14, enabled: true, description: 'Explains performance: spend, leads, bookings, cost per lead, and what is dragging them.' },
  { id: 'meta_manager', name: 'Meta Manager', kind: 'ai', accessGroup: 'meta', hermesProfile: 'koup-meta', model: 'gpt-6.2-sol', reasoningEffort: 'high', maxTurns: 12, enabled: true, description: 'Reviews ads and ad sets, and proposes pauses, budget moves and targeting fixes.' },
  { id: 'creative_head', name: 'Creative Head', kind: 'ai', accessGroup: 'creative', hermesProfile: 'koup-creative-head', model: 'gpt-6.2-sol', reasoningEffort: 'medium', maxTurns: 8, enabled: true, description: 'Writes creative briefs from the best-performing ads.' },
  { id: 'creative_team_manager', name: 'Creative Team Manager', kind: 'human', accessGroup: 'creative', hermesProfile: null, model: null, reasoningEffort: null, maxTurns: 12, enabled: true, description: 'A person who turns the brief into image or video work.' },
  { id: 'image_ads', name: 'Image Ads AI', kind: 'ai', accessGroup: 'creative', hermesProfile: 'koup-image-ads', model: 'gpt-6.1-terra', reasoningEffort: 'medium', maxTurns: 6, enabled: true, description: 'Drafts three to five image ad variants. No image is generated.' },
  { id: 'video_editor', name: 'Video Editors', kind: 'human', accessGroup: 'creative', hermesProfile: null, model: null, reasoningEffort: null, maxTurns: 12, enabled: true, description: 'People who cut video creative.' },
  { id: 'qc_agent', name: 'QC Agent', kind: 'ai', accessGroup: 'creative', hermesProfile: 'koup-qc', model: 'gpt-6-luna', reasoningEffort: 'low', maxTurns: 6, enabled: true, description: 'Checks creative for policy risk, brand fit and call to action.' },
  { id: 'qc_reviewer', name: 'QC Reviewer', kind: 'human', accessGroup: 'creative', hermesProfile: null, model: null, reasoningEffort: null, maxTurns: 12, enabled: true, description: 'A person who signs off creative after QC passes.' },
  { id: 'sales_manager', name: 'Sales Manager', kind: 'ai', accessGroup: 'sales', hermesProfile: 'koup-sales', model: 'gpt-6.2-sol', reasoningEffort: 'high', maxTurns: 12, enabled: true, description: 'Checks speed to lead, show rate and stuck opportunities.' },
  { id: 'client_liaison', name: 'Client Liaison', kind: 'ai', accessGroup: 'liaison', hermesProfile: 'koup-liaison', model: 'gpt-6-luna', reasoningEffort: 'low', maxTurns: 6, enabled: true, description: 'Talks to clients in their group. Acknowledges, hands off, reports back.' },
  { id: 'safety_check', name: 'Safety Check Manager', kind: 'code', accessGroup: null, hermesProfile: null, model: null, reasoningEffort: null, maxTurns: 12, enabled: true, description: 'Code that enforces hard limits on every proposed change.' },
  { id: 'safety_reviewer', name: 'Safety Reviewer', kind: 'ai', accessGroup: null, hermesProfile: 'koup-safety-reviewer', model: 'gpt-6.2-astra', reasoningEffort: 'high', maxTurns: 8, enabled: true, description: 'A second AI that independently checks a change against the data.' },
  { id: 'account_success', name: 'Account Success', kind: 'ai', accessGroup: 'success', hermesProfile: 'koup-success', model: 'gpt-6.1-terra', reasoningEffort: 'medium', maxTurns: 8, enabled: true, description: 'Confirms applied changes and checks whether they helped.' },
];
export const AGENT_IDS = AGENT_SEEDS.map((a) => a.id) as AgentId[];
