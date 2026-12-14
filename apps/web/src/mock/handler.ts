import type { NextRequest } from 'next/server';
import type {
  AccessGroup, AccessLevel, AccessMatrixRow, AgentId, Approval, Card, CardDetail, Conversation, DailyRun, ErrorCode, Health, Lane, Message, SessionInfo, StreamEvent, User, Uuid,
} from '@koup-agents/contracts';
import { DATA_AS_OF, clientId as cid, userId as uidOf, type SeedUser } from './fixtures';
import {
  agentsFor, ahead, approvalFor, audit, canSeeClient, clientById, clientIdsOf, crFor, emitBoard, emitConv, HOUR, laneOf, levelsOf, makeCard, newId, nowIso, settingsOf, sleep, store,
  subscribe, updateCard, userById, type ConvRecord, type Listener,
} from './store';
import { intelligence } from './intelligence';
import { applySimulated, checkAgent, continueChain, findClient, followUpOutcome, intentOf, liaisonReply, NO_CLIENT, openQuestionCard, runQuestion } from './sim';

const STATUS: Record<ErrorCode, number> = { unauthenticated: 401, forbidden: 403, not_found: 404, invalid: 400, conflict: 409, kill_switch: 423, internal: 500 };
class HttpError extends Error { constructor(public code: ErrorCode, message: string) { super(message); } }
const fail = (code: ErrorCode, message: string): never => { throw new HttpError(code, message); };
const json = (data: unknown, status = 200, headers?: HeadersInit) => Response.json(data, { status, headers });

const publicUser = (u: SeedUser): User => ({ id: u.id, handle: u.handle, displayName: u.displayName, role: u.role, approvalPower: u.approvalPower, canKillSwitch: u.canKillSwitch, canAdmin: u.canAdmin, active: u.active });
const sessionInfo = (u: SeedUser): SessionInfo => ({ user: publicUser(u), agentLevels: levelsOf(u), clientIds: clientIdsOf(u) });

function currentUser(req: NextRequest): SeedUser {
  const m = /(?:^|;\s*)ka_session=([^;]+)/.exec(req.headers.get('cookie') ?? '');
  const id = m ? decodeURIComponent(m[1]).split('.')[0] : null;
  const u = id ? userById(id) : undefined;
  if (!u || u.role === 'system') return fail('unauthenticated', 'Sign in first.');
  return u;
}
const requireAdmin = (u: SeedUser) => { if (!u.canAdmin) fail('forbidden', 'Only admins can do that.'); };
async function body<T = Record<string, unknown>>(req: NextRequest): Promise<T> {
  try { return (await req.json()) as T; } catch { return {} as T; }
}
const str = (v: unknown, name: string, max = 20000, required = true): string => {
  if (typeof v !== 'string' || (required && !v.trim())) fail('invalid', `${name} is required.`);
  if ((v as string).length > max) fail('invalid', `${name} is too long (max ${max}).`);
  return v as string;
};
const killCheck = () => { if (store().kill.enabled) fail('kill_switch', 'The kill switch is on.'); };

export async function handleMock(req: NextRequest, path: string[]): Promise<Response> {
  try {
    await sleep(60 + Math.random() * 90);
    return await route(req, path);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, STATUS[e.code]);
    console.error('[mock]', e);
    return json({ error: { code: 'internal', message: 'The mock runtime hit an error.' } }, 500);
  }
}

async function route(req: NextRequest, path: string[]): Promise<Response> {
  const s = store();
  const m = req.method;
  const url = new URL(req.url);
  const q = url.searchParams;
  const [a, b, c, d] = path;
  const p = (n: number) => path.length === n;

  if (a === 'health' && m === 'GET') {
    const h: Health = { ok: true, db: true, sourceDb: true, hermes: { bin: 'mock', version: 'mock', profilesInstalled: s.agents.filter((x) => x.hermesProfile).map((x) => x.hermesProfile!) }, killSwitch: s.kill.enabled,
      runs: { running: [...s.cards.values()].filter((x) => x.status === 'running').length, queued: [...s.cards.values()].filter((x) => x.lane === 'queued').length }, dataAsOf: DATA_AS_OF };
    return json(h);
  }
  if (a === 'users' && b === 'sign-in') return json({ users: s.users.filter((u) => u.active && u.role !== 'system').map(publicUser) });
  if (a === 'session') {
    if (m === 'POST') {
      const { userId } = await body<{ userId?: string }>(req);
      const u = userById(String(userId));
      if (!u || u.role === 'system') fail('invalid', 'Unknown user.');
      audit('sign_in', 'allowed', { userId: u!.id });
      return json(sessionInfo(u!), 200, { 'set-cookie': `ka_session=${u!.id}.mock; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` });
    }
    if (m === 'DELETE') return json({ ok: true }, 200, { 'set-cookie': 'ka_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    return json(sessionInfo(currentUser(req)));
  }

  const user = currentUser(req);

  if (a === 'agents') {
    if (p(1)) return json({ agents: agentsFor(user) });
    if (m === 'PATCH' && b) {
      requireAdmin(user);
      const ag = s.agents.find((x) => x.id === b);
      if (!ag) fail('not_found', 'No such agent.');
      const bd = await body<{ model?: string | null; reasoningEffort?: 'low' | 'medium' | 'high' | 'xhigh' | null; maxTurns?: number; enabled?: boolean }>(req);
      if (bd.maxTurns !== undefined && (!Number.isInteger(bd.maxTurns) || bd.maxTurns < 1 || bd.maxTurns > 40)) fail('invalid', 'maxTurns must be 1 to 40.');
      Object.assign(ag!, Object.fromEntries(Object.entries(bd).filter(([, v]) => v !== undefined)));
      audit('settings_update', 'allowed', { userId: user.id, targetType: 'agent', targetId: String(b), details: bd as Record<string, unknown> });
      return json(agentsFor(user).find((x) => x.id === b));
    }
  }

  if (a === 'clients') {
    if (p(1)) return json({ clients: s.clients.filter((x) => user.canAdmin || clientIdsOf(user).includes(x.id)) });
    if (m === 'PATCH' && b) {
      requireAdmin(user);
      const cl = s.clients.find((x) => x.id === b);
      if (!cl) fail('not_found', 'No such client.');
      const bd = await body<{ serviceAreaCities?: string[] }>(req);
      if (!Array.isArray(bd.serviceAreaCities)) fail('invalid', 'serviceAreaCities must be a list.');
      cl!.serviceAreaCities = bd.serviceAreaCities!.map(String);
      return json(cl);
    }
  }

  if (a === 'prompts' || a === 'knowledge' || a === 'rules' || a === 'learning') {
    return intelligence(user, m, path, q, { fail, json, body: <T,>() => body<T>(req) });
  }
  if (a === 'conversations') return conversations(req, user, path);
  if (a === 'artifacts' && b === 'pinned' && m === 'GET') return json({ pins: [] });
  if (a === 'cards') return cards(req, user, path);
  if (a === 'board' && b === 'stream') return sse(req, 'board', null, (_id, ev) => ev.type !== 'card.updated' || canSeeClient(user, ev.card.clientId), (id) => id);

  if (a === 'change-requests') {
    if (p(1)) {
      const status = q.get('status'), client = q.get('clientId');
      return json({ changeRequests: [...s.crs.values()].filter((x) => canSeeClient(user, x.clientId) && (!status || x.status === status) && (!client || x.clientId === client)).sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, Number(q.get('limit') ?? 50)).map((x) => crFor(x, user)) });
    }
    const cr = s.crs.get(String(b));
    if (!cr || !canSeeClient(user, cr.clientId)) fail('not_found', 'No such change request.');
    return json({ changeRequest: crFor(cr!, user), watchdog: s.watchdog.get(cr!.id) ?? [] });
  }

  if (a === 'approvals') {
    if (p(1) && m === 'GET') {
      const status = q.get('status');
      const list = [...s.approvals.values()].filter((x) => { const cr = s.crs.get(x.changeRequestId)!; return canSeeClient(user, cr.clientId) && (!status || x.status === status); });
      // Auto-expire in the mock.
      return json({ approvals: list.map((x) => ({ ...approvalFor(x, user), changeRequest: crFor(s.crs.get(x.changeRequestId)!, user) })) });
    }
    const ap = s.approvals.get(String(b));
    if (!ap) fail('not_found', 'No such approval.');
    const cr = s.crs.get(ap!.changeRequestId)!;
    if (m === 'POST' && (c === 'approve' || c === 'reject')) {
      killCheck();
      const view = approvalFor(ap!, user);
      if (ap!.status !== 'pending') fail('conflict', `This approval is already ${ap!.status}.`);
      if (new Date(ap!.expiresAt).getTime() < Date.now()) fail('conflict', 'This approval has expired.');
      if (!view.canIDecide) { audit(c, 'denied', { userId: user.id, targetType: 'approval', targetId: ap!.id, clientId: cr.clientId }); fail('forbidden', ap!.requiredPower === 'all' ? 'Only the Owner or Ops can approve a change this large.' : 'You cannot approve changes for this client.'); }
      const { note } = await body<{ note?: string }>(req);
      if (c === 'reject' && !(note ?? '').trim()) fail('invalid', 'A note is required to reject.');
      ap!.status = c === 'approve' ? 'approved' : 'rejected'; ap!.decidedByUserId = user.id; ap!.decidedByName = user.displayName; ap!.decidedAt = nowIso(); ap!.note = note?.trim() || null;
      audit(c, 'allowed', { userId: user.id, targetType: 'approval', targetId: ap!.id, clientId: cr.clientId });
      if (c === 'approve') { await sleep(300); applySimulated(cr); } else { cr.status = 'rejected'; updateCard(cr.cardId, { status: 'cancelled' }, { type: 'approval', actorKind: 'user', actorId: user.handle, data: { message: `Rejected: ${note}` } }); }
      emitBoard({ type: 'approval.updated', approval: approvalFor(ap!, user) });
      return json(approvalFor(ap!, user));
    }
  }

  if (a === 'client-groups') return clientGroups(req, user, path);

  if (a === 'settings') {
    if (p(1) && m === 'GET') return json(settingsOf());
    if (b === 'limits' && m === 'PATCH') {
      requireAdmin(user);
      const bd = await body<Record<string, unknown>>(req);
      const allowed = new Set(Object.keys(s.limits));
      for (const k of Object.keys(bd)) if (!allowed.has(k)) fail('invalid', `Unknown setting ${k}.`);
      Object.assign(s.limits, bd);
      audit('settings_update', 'allowed', { userId: user.id, targetType: 'hard_limits', details: { keys: Object.keys(bd) } });
      return json(settingsOf());
    }
    if (b === 'daily-run' && m === 'PATCH') {
      requireAdmin(user);
      const bd = await body<{ clientLimit?: number; clientIds?: string[] | null }>(req);
      if (bd.clientLimit !== undefined) s.dailyRunSettings.clientLimit = bd.clientLimit;
      if (bd.clientIds !== undefined) s.dailyRunSettings.clientIds = bd.clientIds;
      audit('settings_update', 'allowed', { userId: user.id, targetType: 'daily_run' });
      return json(settingsOf());
    }
    if (b === 'kill-switch' && m === 'POST') {
      if (!user.canKillSwitch) { audit('kill_switch', 'denied', { userId: user.id }); fail('forbidden', 'Only the Owner can use the kill switch.'); }
      const bd = await body<{ enabled?: boolean; reason?: string }>(req);
      s.kill = { enabled: !!bd.enabled, reason: bd.reason ?? null, changedByUserId: user.id, changedAt: nowIso() };
      if (s.kill.enabled) { for (const cr of s.convs.values()) if (cr.active) cr.active.cancelled = true; }
      audit('kill_switch', 'allowed', { userId: user.id, details: { enabled: s.kill.enabled, reason: s.kill.reason } });
      emitBoard({ type: 'kill_switch', killSwitch: s.kill });
      return json(s.kill);
    }
  }

  if (a === 'access') {
    requireAdmin(user);
    if (p(1)) return json({ rows: s.users.map(matrixRow) });
    if (b === 'users' && c && m === 'PUT') {
      const target = userById(c);
      if (!target) fail('not_found', 'No such user.');
      const bd = await body<{ agentLevels?: Record<AccessGroup, AccessLevel>; clientOrdinals?: number[]; role?: SeedUser['role']; approvalPower?: SeedUser['approvalPower']; canAdmin?: boolean }>(req);
      if (!bd.agentLevels || !Array.isArray(bd.clientOrdinals)) fail('invalid', 'agentLevels and clientOrdinals are required.');
      if (bd.clientOrdinals!.some((n) => !Number.isInteger(n) || n < 1 || n > 50)) fail('invalid', 'Client ordinals must be 1 to 50.');
      if (target!.canKillSwitch && (bd.role || bd.approvalPower || bd.canAdmin !== undefined)) fail('forbidden', 'The kill-switch holder cannot be changed here.');
      target!.levels = { ...bd.agentLevels! }; target!.ordinals = [...new Set(bd.clientOrdinals!)].sort((x, y) => x - y);
      if (bd.role) target!.role = bd.role;
      if (bd.approvalPower) target!.approvalPower = bd.approvalPower;
      if (bd.canAdmin !== undefined) target!.canAdmin = bd.canAdmin;
      audit('access_update', 'allowed', { userId: user.id, targetType: 'user', targetId: target!.id });
      return json(matrixRow(target!));
    }
  }
  if (a === 'users' && m === 'POST') {
    requireAdmin(user);
    const bd = await body<{ handle?: string; displayName?: string; role?: SeedUser['role'] }>(req);
    if (!/^[a-z0-9_]{2,32}$/.test(bd.handle ?? '')) fail('invalid', 'Handle must be 2-32 characters: lowercase letters, numbers, underscore.');
    if (s.users.some((x) => x.handle === bd.handle)) fail('conflict', 'That handle is taken.');
    const nu: SeedUser = { id: uidOf(100 + s.users.length), handle: bd.handle!, displayName: str(bd.displayName, 'displayName', 80), role: bd.role ?? 'media_buyer', approvalPower: 'none', canKillSwitch: false, canAdmin: false, active: true,
      levels: { front: 1, analyst: 0, meta: 0, creative: 0, sales: 0, liaison: 0, success: 0 }, ordinals: [] };
    s.users.push(nu);
    audit('access_update', 'allowed', { userId: user.id, targetType: 'user', targetId: nu.id, details: { created: true } });
    return json(publicUser(nu), 201);
  }

  if (a === 'daily-runs') {
    if (m === 'GET') return json({ dailyRuns: s.daily.filter((x) => !q.get('date') || x.runDate === q.get('date')).map(withTicketStatus) });
    if (m === 'POST') {
      requireAdmin(user); killCheck();
      const bd = await body<{ clientIds?: string[] }>(req);
      const today = new Date().toISOString().slice(0, 10);
      const ids = bd.clientIds ?? s.dailyRunSettings.clientIds ?? s.clients.slice(0, s.dailyRunSettings.clientLimit).map((x) => x.id);
      const created: DailyRun[] = [];
      for (const id of ids) {
        const cl = clientById(id); if (!cl || s.daily.some((x) => x.clientId === id && x.runDate === today)) continue;
        const sys = s.users[0];
        const t = makeCard({ kind: 'ticket', status: 'waiting_child', agentId: 'mother', clientId: id, title: `Daily check ${today}`, origin: 'daily', actingUserId: sys.id });
        const dc = makeCard({ kind: 'daily_run', agentId: 'account_analyst', clientId: id, title: `Daily check ${today}: ${cl.name}`, input: { brief: `Daily check for ${today} (data as of ${DATA_AS_OF}).` }, origin: 'daily', actingUserId: sys.id, parent: t });
        const rec: DailyRun = { id: newId(s), clientId: id, clientName: cl.name, runDate: today, triggeredBy: 'manual', ticketCardId: t.id, ticketStatus: 'waiting_child' };
        s.daily.push(rec); created.push(rec);
        void (async () => {
          await sleep(1500 + created.length * 700);
          updateCard(dc.id, { status: 'running', progress: 'Reading client_summary' }, { type: 'claimed', actorKind: 'system', actorId: 'mock-host:4410', data: {} });
          await sleep(4500);
          updateCard(dc.id, { status: 'done', progress: null, output: { finding: { label: 'NONE', summary: 'Within normal range.' } } }, { type: 'finding', actorKind: 'agent', actorId: 'account_analyst', data: { summary: 'NONE: within normal range' } });
          updateCard(t.id, { status: 'done' });
        })();
      }
      audit('card_create', 'allowed', { userId: user.id, targetType: 'daily_run', details: { created: created.length } });
      return json({ dailyRuns: created.map(withTicketStatus) });
    }
  }
  if (a === 'audit') { requireAdmin(user); return json({ entries: s.audit.slice(0, Number(q.get('limit') ?? 100)) }); }

  return fail('not_found', `No such endpoint: ${m} /api/${path.join('/')}`);
}

const withTicketStatus = (r: DailyRun): DailyRun => ({ ...r, ticketStatus: r.ticketCardId ? store().cards.get(r.ticketCardId)?.status ?? null : null });
function matrixRow(u: SeedUser): AccessMatrixRow { return { user: publicUser(u), agentLevels: levelsOf(u), clientOrdinals: [...u.ordinals] }; }

/* ------------ conversations ------------ */
async function conversations(req: NextRequest, user: SeedUser, path: string[]): Promise<Response> {
  const s = store();
  const [, id, sub] = path;
  const m = req.method;
  if (!id) {
    if (m === 'GET') {
      const list = [...s.convs.values()].filter((x) => x.userId === user.id && !x.archived).map((x) => x.conv).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
      return json({ conversations: list.slice(0, Number(new URL(req.url).searchParams.get('limit') ?? 50)) });
    }
    if (m === 'POST') {
      const bd = await body<{ title?: string; pinnedAgentId?: AgentId }>(req);
      const conv: Conversation = { id: newId(s), title: bd.title?.slice(0, 120) || 'New chat', pinnedAgentId: bd.pinnedAgentId ?? null, createdAt: nowIso(), updatedAt: nowIso() };
      s.convs.set(conv.id, { conv, userId: user.id, archived: false, messages: [], active: null });
      return json(conv, 201);
    }
  }
  const rec = s.convs.get(id);
  if (!rec || rec.userId !== user.id) fail('not_found', 'No such conversation.');
  const r = rec as ConvRecord;
  if (sub === 'artifacts' && m === 'GET') return json({ views: [], readOnly: true });
  if (sub === 'tasks' && m === 'GET') return json({ tasks: [] });
  if (!sub) {
    if (m === 'GET') return json({ conversation: r.conv, tasks: [], messages: r.messages.slice(-200), lastSeq: s.seq, activeRunId: r.active?.runId ?? null });
    if (m === 'PATCH') {
      const bd = await body<{ title?: string; pinnedAgentId?: AgentId | null; archived?: boolean }>(req);
      if (bd.title !== undefined) r.conv.title = str(bd.title, 'title', 120);
      if (bd.pinnedAgentId !== undefined) r.conv.pinnedAgentId = bd.pinnedAgentId;
      if (bd.archived !== undefined) r.archived = bd.archived;
      return json(r.conv);
    }
  }
  if (sub === 'messages' && m === 'POST') {
    killCheck();
    if (r.active) fail('conflict', 'An agent is still answering in this conversation.');
    const bd = await body<{ content?: string; agentId?: AgentId; clientId?: Uuid }>(req);
    const content = str(bd.content, 'content', 8000).trim();
    const um: Message = { id: newId(s), conversationId: r.conv.id, role: 'user', agentId: null, authorUserId: user.id, runId: null, cardId: null, content, createdAt: nowIso() };
    r.messages.push(um);
    if (r.conv.title === 'New chat') r.conv.title = content.slice(0, 60);
    r.conv.updatedAt = nowIso();
    emitConv(r.conv.id, { type: 'message.created', message: um });
    const target: AgentId = bd.agentId ?? r.conv.pinnedAgentId ?? 'mother';
    const direct = target !== 'mother';
    if (direct) {
      const intent: 'ask' = 'ask';
      const refusal = checkAgent(user, target, intent) ?? (bd.clientId && !clientIdsOf(user).includes(bd.clientId) ? NO_CLIENT : null) ?? (findClient(user, content, bd.clientId ?? null).denied ? NO_CLIENT : null);
      if (refusal) {
        audit('access_denied', 'denied', { userId: user.id, agentId: target, details: { agentId: target, intent, reason: refusal === NO_CLIENT ? 'client_access' : 'agent_access' } });
        const am: Message = { id: newId(s), conversationId: r.conv.id, role: 'assistant', agentId: null, authorUserId: null, runId: null, cardId: null, content: refusal, createdAt: nowIso() };
        r.messages.push(am);
        emitConv(r.conv.id, { type: 'message.created', message: am });
        return json({ userMessage: um, assistantMessage: am, cardId: null });
      }
    }
    const ask = { conv: r, user, text: content, agentId: target, clientSel: bd.clientId ?? null, userMsg: um };
    const card = openQuestionCard(ask);
    r.active = { runId: 'pending', cancelled: false };
    void (async () => { await sleep(500); r.active = null; await runQuestion(ask, card); })();
    return json({ userMessage: um, cardId: card.id }, 202);
  }
  if (sub === 'cancel' && m === 'POST') {
    if (r.active) r.active.cancelled = true;
    return json({ ok: true });
  }
  if (sub === 'stream' && m === 'GET') {
    const after = Number(req.headers.get('last-event-id') ?? new URL(req.url).searchParams.get('after') ?? 0) || 0;
    const replay = s.runEvents.filter((e) => e.convId === r.conv.id && e.seq > after).slice(0, 500).map((e) => ({ id: String(e.seq), ev: e.ev }));
    return sse(req, `conv:${r.conv.id}`, replay, () => true, (id) => id);
  }
  return fail('not_found', 'No such endpoint.');
}

/* ------------ cards ------------ */
async function cards(req: NextRequest, user: SeedUser, path: string[]): Promise<Response> {
  const s = store();
  const [, id, sub] = path;
  const m = req.method;
  const q = new URL(req.url).searchParams;
  if (!id) {
    const lane = q.get('lane') as Lane | null, client = q.get('clientId'), kind = q.get('kind'), agent = q.get('agentId');
    const list = [...s.cards.values()].filter((c) => canSeeClient(user, c.clientId) && (!lane || c.lane === lane) && (!client || c.clientId === client) && (!kind || c.kind === kind) && (!agent || c.agentId === agent))
      .sort((x, y) => y.createdAt.localeCompare(x.createdAt)).slice(0, Number(q.get('limit') ?? 100));
    return json({ cards: list });
  }
  const card = s.cards.get(id);
  if (!card || !canSeeClient(user, card.clientId)) fail('not_found', 'No such card.');
  const c = card as Card;
  if (!sub && m === 'GET') {
    const detail: CardDetail = {
      card: c, events: s.cardEvents.get(c.id) ?? [], children: [...s.cards.values()].filter((x) => x.parentCardId === c.id), runs: s.runs.get(c.id) ?? [],
      changeRequest: c.changeRequestId ? crFor(s.crs.get(c.changeRequestId)!, user) : null,
    };
    return json(detail);
  }
  if (sub === 'complete' && m === 'POST') {
    const ag = s.agents.find((x) => x.id === c.agentId);
    if (c.kind !== 'human_task' || ['done', 'cancelled', 'failed'].includes(c.status)) fail('conflict', 'This is not an open human task.');
    if (!ag?.accessGroup || user.levels[ag.accessGroup] < 2) { audit('access_denied', 'denied', { userId: user.id, targetType: 'card', targetId: c.id }); fail('forbidden', `You need Ask + assign on ${ag?.name ?? 'this agent'} to complete this task.`); }
    killCheck();
    const bd = await body<{ note?: string; assets?: { label: string; url: string }[]; handoffTo?: AgentId }>(req);
    const note = str(bd.note, 'note', 2000);
    const targets: Partial<Record<AgentId, AgentId[]>> = { creative_team_manager: ['image_ads', 'video_editor'], video_editor: ['qc_agent'], qc_reviewer: ['meta_manager'] };
    if (bd.handoffTo && !(targets[c.agentId] ?? []).includes(bd.handoffTo)) fail('invalid', 'That handoff is not allowed from this step.');
    const done = updateCard(c.id, { status: 'done', output: { note, assets: bd.assets ?? [], completedBy: user.displayName } }, { type: 'output', actorKind: 'user', actorId: user.handle, data: { summary: note.slice(0, 200) } });
    continueChain(done, bd.handoffTo, user, note);
    return json(done);
  }
  if (sub === 'run-now' && m === 'POST') {
    if (c.kind !== 'follow_up') fail('invalid', 'Only follow-ups can run now.');
    if (!followUpAllowed(user, c)) fail('forbidden', 'Only the Owner, Ops or the account manager of this client can do that.');
    killCheck();
    updateCard(c.id, { notBefore: nowIso(), status: 'queued' }, { type: 'status', actorKind: 'user', actorId: user.handle, data: { message: 'Run now requested' } });
    void (async () => { await sleep(1500); updateCard(c.id, { status: 'running', progress: 'Comparing 7 days before and after' }); await sleep(3000);
      updateCard(c.id, { status: 'done', progress: null, output: { verdict: 'inconclusive_no_data', evidence: 'No spend rows after the change date in the static data copy.' } }, { type: 'follow_up_outcome', actorKind: 'agent', actorId: 'account_success', data: { verdict: 'inconclusive_no_data', summary: 'No new data since the change' } }); })();
    return json(s.cards.get(c.id));
  }
  if (sub === 'follow-up-outcome' && m === 'POST') {
    if (c.kind !== 'follow_up') fail('invalid', 'Only follow-ups take an outcome.');
    if (!followUpAllowed(user, c)) fail('forbidden', 'Only the Owner, Ops or the account manager of this client can do that.');
    const bd = await body<{ verdict?: 'helped' | 'not_helping' | 'inconclusive_no_data'; evidence?: string }>(req);
    if (!bd.verdict || !['helped', 'not_helping', 'inconclusive_no_data'].includes(bd.verdict)) fail('invalid', 'verdict is required.');
    followUpOutcome(c, bd.verdict!, str(bd.evidence, 'evidence', 1500), user);
    return json(s.cards.get(c.id));
  }
  if (sub === 'cancel' && m === 'POST') {
    requireAdmin(user);
    return json(updateCard(c.id, { status: 'cancelled', progress: null }, { type: 'status', actorKind: 'user', actorId: user.handle, data: { message: 'Cancelled by an admin' } }));
  }
  return fail('not_found', 'No such endpoint.');
}
const followUpAllowed = (u: SeedUser, c: Card) => u.role === 'owner' || u.role === 'ops_manager' || (u.role === 'account_manager' && !!c.clientId && clientIdsOf(u).includes(c.clientId));

/* ------------ client groups ------------ */
async function clientGroups(req: NextRequest, user: SeedUser, path: string[]): Promise<Response> {
  const s = store();
  if (user.levels.liaison < 1) fail('forbidden', 'You need access to the Client Liaison for client groups.');
  const [, clientId, sub] = path;
  const m = req.method;
  if (!clientId) {
    const mine = s.clients.filter((c) => clientIdsOf(user).includes(c.id));
    return json({ groups: mine.map((client) => ({ client, lastMessage: (s.groups.get(client.id) ?? []).at(-1) ?? null })) });
  }
  const client = clientById(clientId);
  if (!client || !clientIdsOf(user).includes(clientId)) fail('not_found', NO_CLIENT);
  if (sub === 'messages' && m === 'GET') return json({ messages: (s.groups.get(clientId) ?? []).slice(-Number(new URL(req.url).searchParams.get('limit') ?? 100)) });
  if (sub === 'messages' && m === 'POST') {
    const bd = await body<{ body?: string; as?: 'client' | 'staff' }>(req);
    const text = str(bd.body, 'body', 2000).trim();
    if (bd.as !== 'client' && bd.as !== 'staff') fail('invalid', '"as" must be client or staff.');
    const msg = { id: newId(s), clientId, authorKind: bd.as!, authorLabel: bd.as === 'client' ? 'Client' : user.displayName, agentId: null, body: text, createdAt: nowIso() };
    const list = s.groups.get(clientId) ?? []; list.push(msg); s.groups.set(clientId, list);
    audit('client_group_post', 'allowed', { userId: user.id, clientId, details: { as: bd.as } });
    const { emitGroup } = await import('./store');
    emitGroup(clientId, msg);
    if (bd.as === 'client' && !s.kill.enabled) void liaisonReply(clientId, text, user);
    return json(msg, 201);
  }
  if (sub === 'stream') return sse(req, `group:${clientId}`, [], () => true, (id) => id);
  return fail('not_found', 'No such endpoint.');
}

/* ------------ SSE ------------ */
function sse(req: NextRequest, channel: string, replay: { id: string; ev: StreamEvent }[] | null, filter: (id: string | null, ev: StreamEvent) => boolean, idOf: (id: string | null) => string | null): Response {
  const enc = new TextEncoder();
  let unsub: (() => void) | undefined, ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (id: string | null, ev: StreamEvent) => {
        if (!filter(id, ev)) return;
        try { controller.enqueue(enc.encode(`${idOf(id) ? `id: ${idOf(id)}\n` : ''}event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)); } catch { cleanup(); }
      };
      const cleanup = () => { unsub?.(); clearInterval(ping); try { controller.close(); } catch { /* already closed */ } };
      controller.enqueue(enc.encode(': open\n\n'));
      for (const r of replay ?? []) send(r.id, r.ev);
      const l: Listener = (id, ev) => send(id, ev);
      unsub = subscribe(channel, l);
      ping = setInterval(() => { try { controller.enqueue(enc.encode(': ping\n\n')); } catch { cleanup(); } }, 15_000);
      req.signal.addEventListener('abort', cleanup);
    },
    cancel() { unsub?.(); clearInterval(ping); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
export const _unused = { ahead, HOUR, laneOf, cid, intentOf };
