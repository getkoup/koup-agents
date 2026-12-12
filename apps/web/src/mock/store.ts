import type {
  AccessGroup, AccessLevel, Agent, AgentId, Approval, AuditEntry, Card, CardEvent, CardKind, CardOrigin, CardStatus, ChangeRequest, Client, ClientGroupMessage,
  Conversation, DailyRun, HardLimits, KillSwitch, Lane, Message, Run, Settings, StreamEvent, Uuid, WatchdogCheck,
} from '@koup-agents/contracts';
import { AGENT_SEEDS, CLIENTS, DATA_AS_OF, DEFAULT_LIMITS, SEED_USERS, clientId, type SeedUser } from './fixtures';

export type Listener = (id: string | null, ev: StreamEvent, userFilter?: (c: Card) => boolean) => void;
export interface ConvRecord { conv: Conversation; userId: Uuid; archived: boolean; messages: Message[]; active: { runId: Uuid; cancelled: boolean } | null }
export interface RunEventRow { seq: number; convId: Uuid; ev: StreamEvent }
export interface ApprovalRec { approval: Approval; crId: Uuid }

export interface Store {
  users: SeedUser[];
  clients: Client[];
  agents: Omit<Agent, 'myLevel' | 'status'>[];
  limits: HardLimits;
  dailyRunSettings: { clientLimit: number; clientIds: Uuid[] | null };
  kill: KillSwitch;
  cards: Map<Uuid, Card>;
  cardEvents: Map<Uuid, CardEvent[]>;
  runs: Map<Uuid, Run[]>;
  crs: Map<Uuid, ChangeRequest>;
  approvals: Map<Uuid, Approval>;
  watchdog: Map<Uuid, WatchdogCheck[]>;
  convs: Map<Uuid, ConvRecord>;
  runEvents: RunEventRow[];
  groups: Map<Uuid, ClientGroupMessage[]>;
  daily: DailyRun[];
  audit: AuditEntry[];
  seq: number;
  idc: number;
  eventId: number;
  lastRun: Map<string, string>;
  listeners: Map<string, Set<Listener>>;
}

const G = globalThis as unknown as { __koupMock?: Store };
export const nowIso = () => new Date().toISOString();
export const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
export const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
export const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;

export function store(): Store {
  if (!G.__koupMock) G.__koupMock = seed();
  return G.__koupMock;
}
export function newId(s: Store = store()): Uuid {
  s.idc += 1;
  return `a1b2c3d4-${String(s.idc).padStart(4, '0')}-4000-8000-${String(Date.now() % 1e12).padStart(12, '0')}`;
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const clientById = (id: Uuid | null | undefined) => (id ? store().clients.find((c) => c.id === id) ?? null : null);
export const userById = (id: Uuid) => store().users.find((u) => u.id === id);
export const clientIdsOf = (u: SeedUser): Uuid[] => u.ordinals.map(clientId);

/* ---- bus ---- */
export function subscribe(channel: string, l: Listener): () => void {
  const s = store();
  if (!s.listeners.has(channel)) s.listeners.set(channel, new Set());
  s.listeners.get(channel)!.add(l);
  return () => s.listeners.get(channel)?.delete(l);
}
function publish(channel: string, id: string | null, ev: StreamEvent) { for (const l of [...(store().listeners.get(channel) ?? [])]) l(id, ev); }
export function emitConv(convId: Uuid, ev: StreamEvent): number {
  const s = store();
  const seq = ++s.seq;
  s.runEvents.push({ seq, convId, ev });
  publish(`conv:${convId}`, String(seq), ev);
  return seq;
}
export function emitBoard(ev: StreamEvent) { const s = store(); publish('board', String(++s.eventId), ev); }
export function emitGroup(clientId: Uuid, m: ClientGroupMessage) { publish(`group:${clientId}`, m.id, { type: 'client_group.message', message: m }); }

/* ---- audit ---- */
export function audit(action: string, outcome: AuditEntry['outcome'], p: { userId?: Uuid | null; agentId?: string | null; targetType?: string; targetId?: string; clientId?: Uuid | null; details?: Record<string, unknown>; actorKind?: AuditEntry['actorKind'] } = {}) {
  const s = store();
  s.audit.unshift({
    id: s.audit.length ? s.audit[0].id + 1 : 1, at: nowIso(), actorKind: p.actorKind ?? (p.userId ? 'user' : 'system'), actorUserId: p.userId ?? null,
    actorName: p.userId ? userById(p.userId)?.displayName ?? null : null, agentId: p.agentId ?? null, action, targetType: p.targetType ?? null, targetId: p.targetId ?? null,
    clientId: p.clientId ?? null, outcome, details: p.details ?? {},
  });
  s.audit.length = Math.min(s.audit.length, 300);
}

/* ---- cards ---- */
export function laneOf(status: CardStatus, notBefore: string | null): Lane {
  if (status === 'queued') return notBefore && new Date(notBefore).getTime() > Date.now() ? 'waiting' : 'queued';
  if (status === 'waiting_child' || status === 'waiting_human') return 'waiting';
  if (status === 'running') return 'running';
  return 'done';
}
export interface NewCard { kind: CardKind; status?: CardStatus; agentId: AgentId; clientId?: Uuid | null; title: string; input?: Record<string, unknown>; origin: CardOrigin; actingUserId: Uuid; parent?: Card | null; conversationId?: Uuid | null; interactive?: boolean; notBefore?: string | null; progress?: string | null; changeRequestId?: Uuid | null; createdAt?: string }
export function makeCard(p: NewCard, emit = true): Card {
  const s = store();
  const status = p.status ?? 'queued';
  const acting = userById(p.actingUserId)!;
  const c: Card = {
    id: newId(s), kind: p.kind, status, lane: laneOf(status, p.notBefore ?? null), agentId: p.agentId, clientId: p.clientId ?? null, clientName: clientById(p.clientId)?.name ?? null,
    title: p.title, input: p.input ?? {}, output: null, progress: p.progress ?? null, origin: p.origin, actingUserId: acting.id, actingUserName: acting.displayName,
    clientScope: p.clientId ? [p.clientId] : p.parent?.clientScope ?? null, parentCardId: p.parent?.id ?? null, rootCardId: p.parent ? p.parent.rootCardId ?? p.parent.id : null,
    conversationId: p.conversationId ?? null, changeRequestId: p.changeRequestId ?? null, interactive: p.interactive ?? false, notBefore: p.notBefore ?? null,
    leaseOwner: status === 'running' ? 'mock-host:4410' : null, leaseExpiresAt: status === 'running' ? ahead(90_000) : null, attempts: status === 'running' ? 1 : 0, lastError: null,
    createdAt: p.createdAt ?? nowIso(), updatedAt: p.createdAt ?? nowIso(), startedAt: status === 'running' ? nowIso() : null, finishedAt: status === 'done' ? nowIso() : null,
  };
  s.cards.set(c.id, c);
  s.cardEvents.set(c.id, [{ id: 1, cardId: c.id, type: 'created', actorKind: p.origin === 'user' ? 'user' : 'system', actorId: p.origin === 'user' ? acting.handle : null, data: { message: `Created from ${p.origin}` }, createdAt: c.createdAt }]);
  if (emit) emitBoard({ type: 'card.updated', card: c });
  return c;
}
export function updateCard(id: Uuid, patch: Partial<Card>, event?: { type: string; actorKind?: CardEvent['actorKind']; actorId?: string | null; data?: Record<string, unknown> }): Card {
  const s = store();
  const c = s.cards.get(id)!;
  Object.assign(c, patch);
  c.lane = laneOf(c.status, c.notBefore);
  c.updatedAt = nowIso();
  if (c.status === 'running') { c.leaseOwner ??= 'mock-host:4410'; c.leaseExpiresAt = ahead(90_000); c.startedAt ??= nowIso(); }
  else { c.leaseOwner = null; c.leaseExpiresAt = null; }
  if (['done', 'failed', 'cancelled'].includes(c.status)) c.finishedAt ??= nowIso();
  if (event) addEvent(id, event.type, event.actorKind ?? 'system', event.actorId ?? null, event.data ?? {});
  emitBoard({ type: 'card.updated', card: { ...c } });
  return c;
}
export function addEvent(cardId: Uuid, type: string, actorKind: CardEvent['actorKind'], actorId: string | null, data: Record<string, unknown>) {
  const list = store().cardEvents.get(cardId) ?? [];
  list.push({ id: list.length + 1, cardId, type, actorKind, actorId, data, createdAt: nowIso() });
  store().cardEvents.set(cardId, list);
}
export function addRun(card: Card, status: Run['status'], durationMs: number, tokens = 4200): Run {
  const s = store();
  const a = s.agents.find((x) => x.id === card.agentId)!;
  const r: Run = { id: newId(s), cardId: card.id, agentId: card.agentId, hermesProfile: a.hermesProfile ?? '', model: a.model ?? '', reasoningEffort: a.reasoningEffort, status, exitCode: status === 'succeeded' ? 0 : null,
    tokens: { input: Math.round(tokens * 0.8), output: Math.round(tokens * 0.2), total: tokens, cache_read: Math.round(tokens * 0.4), cache_write: 0 }, durationMs, error: null, startedAt: ago(durationMs), finishedAt: status === 'running' ? null : nowIso() };
  s.runs.set(card.id, [...(s.runs.get(card.id) ?? []), r]);
  s.lastRun.set(card.agentId, r.startedAt);
  return r;
}

/* ---- derived shapes ---- */
export function levelsOf(u: SeedUser): Record<AccessGroup, AccessLevel> { return { ...u.levels }; }
export function agentsFor(u: SeedUser): Agent[] {
  const s = store();
  return s.agents.map((a) => {
    const mine = [...s.cards.values()].filter((c) => c.agentId === a.id);
    return { ...a, myLevel: a.accessGroup ? u.levels[a.accessGroup] : 0, status: { running: mine.filter((c) => c.status === 'running').length, queued: mine.filter((c) => c.lane === 'queued').length, lastRunAt: s.lastRun.get(a.id) ?? null } };
  });
}
export function settingsOf(): Settings {
  const s = store();
  return { hardLimits: s.limits, dailyRun: { clientLimit: s.dailyRunSettings.clientLimit, clientIds: s.dailyRunSettings.clientIds, time: '07:00', timezone: 'Asia/Kolkata' }, killSwitch: s.kill, dataAsOf: DATA_AS_OF };
}
export function canSeeClient(u: SeedUser, cid: Uuid | null): boolean { return !cid || u.canAdmin || u.ordinals.map(clientId).includes(cid); }
export function approvalFor(a: Approval, u: SeedUser): Approval {
  const cr = store().crs.get(a.changeRequestId)!;
  const own = u.approvalPower === 'own_clients' && a.requiredPower === 'own_clients' && u.ordinals.map(clientId).includes(cr.clientId);
  return { ...a, canIDecide: a.status === 'pending' && (u.approvalPower === 'all' || own) };
}
export function crFor(cr: ChangeRequest, u: SeedUser): ChangeRequest {
  const ap = [...store().approvals.values()].find((a) => a.changeRequestId === cr.id);
  return { ...cr, approval: ap ? approvalFor(ap, u) : null };
}

/* ---- seed ---- */
function seed(): Store {
  const s: Store = {
    users: SEED_USERS.map((u) => ({ ...u })), clients: CLIENTS.map((c) => ({ ...c })), agents: AGENT_SEEDS.map((a) => ({ ...a })), limits: structuredClone(DEFAULT_LIMITS),
    dailyRunSettings: { clientLimit: 3, clientIds: null }, kill: { enabled: false, reason: null, changedByUserId: null, changedAt: null },
    cards: new Map(), cardEvents: new Map(), runs: new Map(), crs: new Map(), approvals: new Map(), watchdog: new Map(), convs: new Map(), runEvents: [], groups: new Map(),
    daily: [], audit: [], seq: 100, idc: 0, eventId: 0, lastRun: new Map(), listeners: new Map(),
  };
  G.__koupMock = s;
  const sys = SEED_USERS[0].id, asha = SEED_USERS[3].id, ben = SEED_USERS[4].id, maya = SEED_USERS[1].id;
  const c1 = clientId(1), c2 = clientId(2), c3 = clientId(3), c4 = clientId(4);
  const today = new Date().toISOString().slice(0, 10);

  // Daily check for client 1: running analyst card under a waiting ticket.
  const ticket = makeCard({ kind: 'ticket', status: 'waiting_child', agentId: 'mother', clientId: c1, title: `Daily check ${today}`, origin: 'daily', actingUserId: sys, createdAt: ago(9 * MIN) }, false);
  const dr = makeCard({ kind: 'daily_run', status: 'running', agentId: 'account_analyst', clientId: c1, title: `Daily check ${today}: ${CLIENTS[0].name}`, input: { brief: `Daily check for ${today} (data as of ${DATA_AS_OF}).` }, origin: 'daily', actingUserId: sys, parent: ticket, progress: 'Reading ad_breakdown at ad level; bookings are 3 of 6.', createdAt: ago(8 * MIN) }, false);
  updateCardQuiet(dr.id, { startedAt: ago(7 * MIN) });
  const dailyRunRec: DailyRun = { id: newId(s), clientId: c1, clientName: CLIENTS[0].name, runDate: today, triggeredBy: 'cron', ticketCardId: ticket.id, ticketStatus: 'waiting_child' };
  s.daily.push(dailyRunRec);
  addEvent(dr.id, 'claimed', 'system', 'mock-host:4410', { message: 'Claimed by the dispatcher' });
  addEvent(dr.id, 'progress', 'agent', 'account_analyst', { progress: 'Reading ad_breakdown at ad level; bookings are 3 of 6.' });
  addRun(dr, 'running', 7 * MIN, 9100);

  // A person-needed creative task, a queued question, finished and failed cards.
  const brief = makeCard({ kind: 'human_task', status: 'queued', agentId: 'creative_team_manager', clientId: c2, title: `Creative brief: ${CLIENTS[1].name} spring promo`, input: { brief: 'Goal: more consult bookings. Audience: women 30-55 within 15 miles. Angles: before-care tips, limited-time offer, testimonial. Formats: image, video.' }, origin: 'handoff', actingUserId: ben, createdAt: ago(40 * MIN) }, false);
  addEvent(brief.id, 'handoff', 'agent', 'creative_head', { summary: 'Brief written from the 3 best-performing ads.' });
  makeCard({ kind: 'question', status: 'queued', agentId: 'account_analyst', clientId: c3, title: 'Why did CPL jump for Peak Physio?', input: { text: 'Why did CPL jump for Peak Physio this week?' }, origin: 'user', actingUserId: ben, interactive: true, createdAt: ago(20_000) }, false);
  const fin = makeCard({ kind: 'question', status: 'done', agentId: 'account_analyst', clientId: c1, title: `How is ${CLIENTS[0].name} doing this week?`, input: { text: 'How is it going?' }, origin: 'user', actingUserId: asha, interactive: true, createdAt: ago(3 * HOUR) }, false);
  updateCardQuiet(fin.id, { output: { text: 'Bookings 3/6 yesterday; CPL 18.40.' }, finishedAt: ago(3 * HOUR - 40_000), startedAt: ago(3 * HOUR - 5000) });
  addRun(fin, 'succeeded', 35_000, 6100);
  const fail = makeCard({ kind: 'handoff', status: 'failed', agentId: 'sales_manager', clientId: c4, title: `Check speed to lead: ${CLIENTS[3].name}`, input: { brief: 'Verify the client objection about slow replies.' }, origin: 'handoff', actingUserId: sys, createdAt: ago(5 * HOUR) }, false);
  updateCardQuiet(fail.id, { lastError: 'Run timed out after 300 s', attempts: 3, finishedAt: ago(4 * HOUR) });
  addEvent(fail.id, 'error', 'system', null, { message: 'Run timed out after 300 s' });
  addEvent(fail.id, 'retry', 'system', null, { message: 'Retry 2 of 3 scheduled' });
  addRun(fail, 'timed_out', 300_000, 7300);

  // Change request 1: big budget increase, needs Owner or Ops (200% > AM limit).
  const cr1Card = makeCard({ kind: 'change_proposal', status: 'waiting_human', agentId: 'safety_check', clientId: c1, title: `Scale ad set "Whitening - Lookalike" for ${CLIENTS[0].name}`, origin: 'user', actingUserId: maya, createdAt: ago(55 * MIN) }, false);
  const cr1 = addChange({ cardId: cr1Card.id, proposedBy: 'meta_manager', actingUserId: maya, clientId: c1, origin: 'user', status: 'awaiting_approval', rationale: 'The ad set booked 5 consults at 11.20 CPL over 7 days, 40% below the client average. Demand is not capped by audience yet.', expectedEffect: 'About 2 more bookings a day at a similar CPL if the audience holds.',
    steps: [{ action: 'set_daily_budget', entityType: 'ad_set', entityId: 'e0000000-0000-4000-8000-000000000011', entityName: 'Whitening - Lookalike', params: { newDailyBudget: 300 } }],
    evals: [{ before: 100, after: 300, deltaAbs: 200, deltaPct: 200 }], currency: 'USD', humanReasons: ['Change is +200% today, above the 20% per-day limit.', 'Absolute change of 200 USD is above the 50 USD auto-apply limit.', 'Reviewer asked for a person to decide.'], review: { verdict: 'needs_human', risk: 'medium', reasons: ['Numbers match the data: 5 bookings, CPL 11.20 over 7 days.', 'A threefold budget in one day risks Meta learning-phase resets.'] } });
  updateCardQuiet(cr1Card.id, { changeRequestId: cr1.id });
  addApproval(cr1, 'all', 'pending', ago(55 * MIN), ahead(23 * HOUR));
  emitNone();

  // Change request 2: client-group origin targeting fix, own_clients can approve.
  const cr2Card = makeCard({ kind: 'change_proposal', status: 'waiting_human', agentId: 'safety_check', clientId: c3, title: `Tighten location targeting for ${CLIENTS[2].name}`, origin: 'client_group', actingUserId: sys, createdAt: ago(25 * MIN) }, false);
  const cr2 = addChange({ cardId: cr2Card.id, proposedBy: 'meta_manager', actingUserId: sys, clientId: c3, origin: 'client_group', status: 'awaiting_approval', rationale: 'Client reports junk leads. 8 of 30 leads came from outside the service area (Tampa, Brandon, Clearwater).', expectedEffect: 'Fewer out-of-area leads; roughly 25% fewer leads with a higher show rate.',
    steps: [{ action: 'update_location_targeting', entityType: 'ad_set', entityId: 'e0000000-0000-4000-8000-000000000031', entityName: 'Physio - Broad Metro', params: { includeCities: ['Tampa', 'Brandon', 'Clearwater'], excludeCities: ['Orlando', 'Lakeland'] } }],
    evals: [{ before: 'Metro area + 25 mi', after: 'Tampa, Brandon, Clearwater', deltaAbs: null, deltaPct: null, field: 'targeting' }], currency: 'USD', humanReasons: ['Changes that start in a client group always need a person.'], review: { verdict: 'approve', risk: 'low', reasons: ['Out-of-area share of 27% is confirmed by lead_quality.', 'Targeting change is reversible.'] } });
  updateCardQuiet(cr2Card.id, { changeRequestId: cr2.id });
  addApproval(cr2, 'own_clients', 'pending', ago(25 * MIN), ahead(23.5 * HOUR));

  // Change request 3: small, auto-applied earlier today (history).
  const cr3Card = makeCard({ kind: 'change_proposal', status: 'done', agentId: 'safety_check', clientId: c2, title: `Pause ad "Carousel B" for ${CLIENTS[1].name}`, origin: 'daily', actingUserId: sys, createdAt: ago(6 * HOUR) }, false);
  const cr3 = addChange({ cardId: cr3Card.id, proposedBy: 'meta_manager', actingUserId: sys, clientId: c2, origin: 'daily', status: 'applied_simulated', rationale: 'Spent 94 with no bookings, CPL 3.1x the client average.', expectedEffect: 'Saves about 30 a day, with no loss of bookings.',
    steps: [{ action: 'pause_ad', entityType: 'ad', entityId: 'e0000000-0000-4000-8000-000000000021', entityName: 'Carousel B', params: {} }, { action: 'move_budget', entityType: 'ad_set', entityId: 'e0000000-0000-4000-8000-000000000022', entityName: 'Glow - Facials', params: { toEntityId: 'e0000000-0000-4000-8000-000000000023', amountDaily: 15 } }],
    evals: [{ before: 'ACTIVE', after: 'PAUSED', deltaAbs: null, deltaPct: null, field: 'status' }, { before: 60, after: 45, deltaAbs: -15, deltaPct: -25, field: 'daily_budget' }], currency: 'USD', humanReasons: [], review: { verdict: 'approve', risk: 'low', reasons: ['Ad has 94 spend and 0 attributed bookings in the window.'] } });
  cr3.appliedAt = ago(5.5 * HOUR); cr3.watchdogUntil = ahead(42 * HOUR);
  cr3.simulatedRequests = [
    { system: 'meta', method: 'POST', url: 'https://graph.facebook.com/v21.0/23851234567890', body: { status: 'PAUSED' }, note: 'Pause ad "Carousel B". Simulated: not sent.' },
    { system: 'meta', method: 'POST', url: 'https://graph.facebook.com/v21.0/23851234567801', body: { daily_budget: 4500 }, note: 'Lower ad set "Glow - Facials" by 15/day (minor units). Simulated: not sent.' },
    { system: 'meta', method: 'POST', url: 'https://graph.facebook.com/v21.0/23851234567802', body: { daily_budget: 6000 }, note: 'Raise ad set "Glow - Retarget" by 15/day (minor units). Simulated: not sent.' },
  ];
  updateCardQuiet(cr3Card.id, { changeRequestId: cr3.id });
  s.watchdog.set(cr3.id, [{ id: 1, changeRequestId: cr3.id, checkedAt: ago(20 * MIN), result: 'no_new_data', data: {} }]);
  const succ = makeCard({ kind: 'handoff', status: 'waiting_human', agentId: 'account_success', clientId: c2, title: `Confirm change and follow up: ${CLIENTS[1].name}`, input: { change_request_id: cr3.id }, origin: 'handoff', actingUserId: sys, parent: cr3Card, createdAt: ago(5.4 * HOUR) }, false);
  updateCardQuiet(succ.id, { status: 'done', lane: 'done', finishedAt: ago(5.3 * HOUR) });
  makeCard({ kind: 'follow_up', status: 'queued', agentId: 'account_success', clientId: c2, title: `3-day follow-up: ${CLIENTS[1].name} ad pause`, input: { change_request_id: cr3.id, day: 3 }, origin: 'follow_up', actingUserId: sys, parent: succ, notBefore: ahead(2.7 * DAY), createdAt: ago(5.3 * HOUR) }, false);
  makeCard({ kind: 'follow_up', status: 'queued', agentId: 'account_success', clientId: c2, title: `7-day follow-up: ${CLIENTS[1].name} ad pause`, input: { change_request_id: cr3.id, day: 7 }, origin: 'follow_up', actingUserId: sys, parent: succ, notBefore: ahead(6.7 * DAY), createdAt: ago(5.3 * HOUR) }, false);

  // Older decided approval for history.
  const cr4Card = makeCard({ kind: 'change_proposal', status: 'cancelled', agentId: 'safety_check', clientId: c4, title: `Raise budget for ${CLIENTS[3].name}`, origin: 'user', actingUserId: ben, createdAt: ago(30 * HOUR) }, false);
  const cr4 = addChange({ cardId: cr4Card.id, proposedBy: 'meta_manager', actingUserId: ben, clientId: c4, origin: 'user', status: 'rejected', rationale: 'Ad set is at 2 bookings in 7 days; scaling looks premature.', expectedEffect: 'Unclear.',
    steps: [{ action: 'set_daily_budget', entityType: 'ad_set', entityId: 'e0000000-0000-4000-8000-000000000041', entityName: 'Retainer - Search Leads', params: { newDailyBudget: 160 } }],
    evals: [{ before: 80, after: 160, deltaAbs: 80, deltaPct: 100 }], currency: 'USD', humanReasons: ['Change is +100% today, above the 20% per-day limit.'], review: { verdict: 'needs_human', risk: 'medium', reasons: ['Sample size is small (2 bookings).'] } });
  const ap4 = addApproval(cr4, 'own_clients', 'rejected', ago(29 * HOUR), ahead(-5 * HOUR));
  ap4.decidedByUserId = asha; ap4.decidedByName = SEED_USERS[3].displayName; ap4.decidedAt = ago(28 * HOUR); ap4.note = 'Wait for another week of data.';

  // Client group seed.
  s.groups.set(c1, [
    { id: newId(s), clientId: c1, authorKind: 'client', authorLabel: 'Client', agentId: null, body: 'Hi team, how are the campaigns going this week?', createdAt: ago(26 * HOUR) },
    { id: newId(s), clientId: c1, authorKind: 'agent', authorLabel: 'Koup', agentId: 'client_liaison', body: 'Hello! Bookings are up on last week. I have asked the team for the detail and will update you here.', createdAt: ago(26 * HOUR - 50_000) },
  ]);
  s.lastRun.set('mother', ago(12 * MIN)); s.lastRun.set('meta_manager', ago(55 * MIN)); s.lastRun.set('client_liaison', ago(26 * HOUR));
  audit('sign_in', 'allowed', { userId: maya, details: { source: 'seed' } });
  audit('access_denied', 'denied', { userId: SEED_USERS[6].id, details: { agentId: 'meta_manager', intent: 'assign', reason: 'agent_access' } });
  return s;
}
function updateCardQuiet(id: Uuid, patch: Partial<Card>) { const c = G.__koupMock!.cards.get(id)!; Object.assign(c, patch); c.lane = laneOf(c.status, c.notBefore); }
function emitNone() { /* seed emits nothing: no listeners yet */ }

interface AddChange { cardId: Uuid; proposedBy: AgentId; actingUserId: Uuid; clientId: Uuid; origin: CardOrigin; status: ChangeRequest['status']; rationale: string; expectedEffect: string; steps: ChangeRequest['steps']; evals: { before: unknown; after: unknown; deltaAbs: number | null; deltaPct: number | null; field?: 'status' | 'daily_budget' | 'targeting' }[]; currency: string; humanReasons: string[]; review: { verdict: 'approve' | 'needs_human' | 'reject'; risk: 'low' | 'medium' | 'high'; reasons: string[] } }
export function addChange(p: AddChange): ChangeRequest {
  const s = G.__koupMock!;
  const id = newId(s);
  const cr: ChangeRequest = {
    id, cardId: p.cardId, proposedByAgentId: p.proposedBy, actingUserId: p.actingUserId, clientId: p.clientId, clientName: CLIENTS.find((c) => c.id === p.clientId)!.name, origin: p.origin,
    steps: p.steps, rationale: p.rationale, expectedEffect: p.expectedEffect,
    evaluation: { ok: true, blockedReasons: [], humanReasons: p.humanReasons, changesTodayForClient: 0, evaluatedAt: ago(50 * MIN), steps: p.steps.map((st, i) => ({
      stepIndex: i, entityType: st.entityType, entityId: st.entityId, field: p.evals[i].field ?? (st.action.includes('budget') ? 'daily_budget' : st.action === 'update_location_targeting' ? 'targeting' : 'status'),
      before: p.evals[i].before, after: p.evals[i].after, deltaAbs: p.evals[i].deltaAbs, deltaPctToday: p.evals[i].deltaPct, currency: p.currency })) },
    review: { ...p.review, reviewerRunId: newId(s), at: ago(45 * MIN) }, needsHuman: p.humanReasons.length > 0, status: p.status, simulatedRequests: null, appliedAt: null, confirmedAt: null, watchdogUntil: null, createdAt: nowIso(), approval: null,
  };
  s.crs.set(id, cr);
  s.cards.get(p.cardId)!.changeRequestId = id;
  return cr;
}
export function addApproval(cr: ChangeRequest, power: 'own_clients' | 'all', status: Approval['status'], requestedAt: string, expiresAt: string): Approval {
  const a: Approval = { id: newId(), changeRequestId: cr.id, status, requiredPower: power, requestedAt, expiresAt, decidedByUserId: null, decidedByName: null, decidedAt: null, note: null, canIDecide: false };
  store().approvals.set(a.id, a);
  return a;
}
