import type { AgentId, Card, ChangeRequest, ClientGroupMessage, SimulatedRequest, Message, Uuid } from '@koup-agents/contracts';
import { DATA_AS_OF, clientId as cid, type SeedUser } from './fixtures';
import {
  addApproval, addChange, addEvent, addRun, ahead, audit, clientById, clientIdsOf, DAY, emitBoard, emitConv, emitGroup, HOUR, makeCard, newId, nowIso, sleep, store,
  updateCard, userById, type ConvRecord,
} from './store';

const NAMES: Record<string, string> = {
  mother: 'Mother', account_analyst: 'Account Analyst', meta_manager: 'Meta Manager', creative_head: 'Creative Head', creative_team_manager: 'Creative Team Manager',
  image_ads: 'Image Ads AI', video_editor: 'Video Editors', qc_agent: 'QC Agent', qc_reviewer: 'QC Reviewer', sales_manager: 'Sales Manager', client_liaison: 'Client Liaison',
  safety_check: 'Safety Check Manager', safety_reviewer: 'Safety Reviewer', account_success: 'Account Success',
};
const name = (id: string) => NAMES[id] ?? id;
export const NO_CLIENT = 'No client by that name in your accounts.';
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

/* ------------ access checks (spec 9.2) ------------ */
type Intent = 'ask' | 'assign';
export function intentOf(text: string): Intent { return /\b(pause|change|raise|lower|scale|increase|decrease|set|move|launch|stop|resume|shift|cut)\b/i.test(text) ? 'assign' : 'ask'; }
export function checkAgent(u: SeedUser, agentId: AgentId, intent: Intent): string | null {
  const a = store().agents.find((x) => x.id === agentId);
  if (!a || !a.accessGroup) return null;
  const need = intent === 'assign' ? 2 : 1;
  if (u.levels[a.accessGroup] >= need && a.enabled) return null;
  const order: AgentId[] = ['sales_manager', 'account_analyst', 'meta_manager', 'creative_head', 'account_success'];
  const alt = order.find((id) => id !== agentId && (store().agents.find((x) => x.id === id)?.accessGroup ? u.levels[store().agents.find((x) => x.id === id)!.accessGroup!] >= need : false));
  return `You don't have access to the ${name(agentId)}. Ask the ${alt ? name(alt) : 'Account Analyst'} or an admin.`;
}
/** Finds the client a text talks about. 'denied' when it names a client the user cannot see. */
export function findClient(u: SeedUser, text: string, selected: Uuid | null): { id: Uuid | null; denied: boolean } {
  if (selected) return { id: clientIdsOf(u).includes(selected) ? selected : null, denied: !clientIdsOf(u).includes(selected) };
  const lower = text.toLowerCase();
  const mine = clientIdsOf(u);
  const hits = store().clients.filter((c) => lower.includes(c.name.toLowerCase()) || new RegExp(`(client|#)\\s?${c.ordinal}\\b`, 'i').test(text));
  const ok = hits.find((c) => mine.includes(c.id));
  if (ok) return { id: ok.id, denied: false };
  if (hits.length) return { id: null, denied: true };
  if (/\bclient\s+(called|named)\s+\w+/i.test(text)) return { id: null, denied: true };
  return { id: null, denied: false };
}
function route(text: string): AgentId {
  if (/follow.?up|no.?show|show rate|ghl|appointment|sales|speed to lead|stuck/i.test(text)) return 'sales_manager';
  if (/creative|copy|image|video|headline|brief/i.test(text)) return 'creative_head';
  if (/tell the client|client group|message the client|whatsapp/i.test(text)) return 'client_liaison';
  if (/outcome|did the change|helped|confirm/i.test(text)) return 'account_success';
  if (/pause|budget|ad set|\bads?\b|targeting|scale|campaign/i.test(text)) return 'meta_manager';
  return 'account_analyst';
}

/* ------------ streamed run ------------ */
interface Tool { name: string; input: unknown; ms: number; preview: string; error?: boolean }
interface RunSpec { agentId: AgentId; card: Card; tools: Tool[]; text: string; routeTo?: AgentId; routeCard?: Uuid; conv: ConvRecord; messageAgentId?: AgentId }
async function streamRun(r: RunSpec): Promise<boolean> {
  const { conv } = r;
  const runId = newId();
  const model = store().agents.find((a) => a.id === r.agentId)?.model ?? 'gpt-6.2-sol';
  conv.active = { runId, cancelled: false };
  const cancelled = () => conv.active?.cancelled === true;
  const t0 = Date.now();
  emitConv(conv.conv.id, { type: 'run.started', runId, cardId: r.card.id, agentId: r.agentId, agentName: name(r.agentId), model });
  store().lastRun.set(r.agentId, nowIso());
  updateCard(r.card.id, { status: 'running', progress: r.tools[0] ? `Calling ${r.tools[0].name}` : 'Thinking' }, { type: 'claimed', actorKind: 'system', actorId: 'mock-host:4410', data: { message: 'Claimed by the dispatcher' } });
  await sleep(500);
  for (const t of r.tools) {
    if (cancelled()) return abort(r, runId);
    const toolCallId = `call_${Math.random().toString(36).slice(2, 8)}`;
    emitConv(conv.conv.id, { type: 'tool.started', runId, toolCallId, name: t.name, input: t.input });
    updateCard(r.card.id, { progress: `Calling ${t.name}` });
    await sleep(t.ms);
    emitConv(conv.conv.id, { type: 'tool.completed', runId, toolCallId, name: t.name, isError: !!t.error, durationMs: t.ms, outputPreview: t.preview });
    if (t.name === 'route_to_agent' && r.routeTo) emitConv(conv.conv.id, { type: 'route', runId, fromAgentId: r.agentId, toAgentId: r.routeTo, cardId: r.routeCard ?? r.card.id });
    await sleep(150);
  }
  const words = r.text.split(/(\s+)/);
  let buf = '';
  for (let i = 0; i < words.length; i++) {
    if (cancelled()) return abort(r, runId);
    buf += words[i];
    if (i % 6 === 5 || i === words.length - 1) { emitConv(conv.conv.id, { type: 'text.delta', runId, text: buf }); buf = ''; await sleep(55); }
  }
  const msg: Message = { id: newId(), conversationId: conv.conv.id, role: 'assistant', agentId: r.messageAgentId ?? r.agentId, authorUserId: null, runId, cardId: r.card.id, content: r.text, createdAt: nowIso() };
  conv.messages.push(msg);
  conv.conv.updatedAt = nowIso();
  emitConv(conv.conv.id, { type: 'message.created', message: msg });
  const duration = Date.now() - t0;
  emitConv(conv.conv.id, { type: 'run.completed', runId, messageId: msg.id, tokens: { input: 3100, output: 700 + r.text.length, total: 3800 + r.text.length, cache_read: 1800, cache_write: 0 }, durationMs: duration });
  addRun(r.card, 'succeeded', duration, 3800 + r.text.length);
  conv.active = null;
  return true;
}
function abort(r: RunSpec, runId: Uuid): false {
  emitConv(r.conv.conv.id, { type: 'run.failed', runId, error: 'cancelled' });
  addRun(r.card, 'cancelled', 1000);
  updateCard(r.card.id, { status: 'cancelled', progress: null }, { type: 'status', actorKind: 'user', data: { message: 'Cancelled by the user' } });
  r.conv.active = null;
  return false;
}

/* ------------ question flow ------------ */
export interface Ask { conv: ConvRecord; user: SeedUser; text: string; agentId: AgentId; clientSel: Uuid | null; userMsg: Message }

export function openQuestionCard(a: Ask): Card {
  const agentId = a.agentId;
  const cl = findClient(a.user, a.text, a.clientSel);
  return makeCard({ kind: 'question', agentId, clientId: cl.id, title: a.text.slice(0, 80), input: { text: a.text, messageId: a.userMsg.id }, origin: 'user', actingUserId: a.user.id, conversationId: a.conv.conv.id, interactive: true });
}

export async function runQuestion(a: Ask, card: Card): Promise<void> {
  const { conv, user, text } = a;
  const intent = intentOf(text);
  const cl = findClient(user, text, a.clientSel);
  const clientName = cl.id ? clientById(cl.id)!.name : null;
  try {
    if (a.agentId === 'mother') {
      let target = route(text);
      let reply: string | null = null;
      if (cl.denied) reply = NO_CLIENT;
      else reply = checkAgent(user, target, intent);
      const tools: Tool[] = [{ name: 'koup_context', input: {}, ms: 350, preview: `{"acting_as":{"display_name":"${user.displayName}"}}` }];
      if (a.clientSel === null && (cl.id || cl.denied)) tools.push({ name: 'resolve_client', input: { query: clientName ?? 'unknown' }, ms: 450, preview: cl.id ? `{"matches":[{"name":"${clientName}"}]}` : '{"matches":[]}' });
      tools.push({ name: 'read_board', input: { client_id: cl.id, lanes: ['running', 'queued'] }, ms: 400, preview: '{"cards":[...]}' });
      if (reply) {
        audit('access_denied', 'denied', { userId: user.id, agentId: target, details: { agentId: target, intent, reason: cl.denied ? 'client_access' : 'agent_access' } });
        tools.push({ name: 'route_to_agent', input: { agent_id: target, client_id: cl.id, intent, question: text.slice(0, 120) }, ms: 300, preview: `{"status":"denied","reply":"${reply}"}` });
        const ok = await streamRun({ agentId: 'mother', card, tools, text: reply, conv });
        if (ok) updateCard(card.id, { status: 'done', progress: null, output: { text: reply, denied: true } }, { type: 'output', actorKind: 'agent', actorId: 'mother', data: { summary: 'Refused at the front door' } });
        return;
      }
      const child = makeCard({ kind: 'question', agentId: target, clientId: cl.id, title: text.slice(0, 80), input: { text, messageId: a.userMsg.id }, origin: 'user', actingUserId: user.id, parent: card, conversationId: conv.conv.id, interactive: true });
      tools.push({ name: 'route_to_agent', input: { agent_id: target, client_id: cl.id, intent, question: text.slice(0, 120) }, ms: 400, preview: `{"status":"routed","card_id":"${child.id}"}` });
      const ok = await streamRun({ agentId: 'mother', card, tools, text: `Asking the ${name(target)}, answer follows.`, routeTo: target, routeCard: child.id, conv });
      if (!ok) { updateCard(child.id, { status: 'cancelled' }); return; }
      updateCard(card.id, { status: 'done', progress: null, output: { text: `Routed to ${target}` } }, { type: 'output', actorKind: 'agent', actorId: 'mother', data: { summary: `Routed to ${name(target)}` } });
      await sleep(300);
      await answer(child, a, cl.id, clientName, intent);
      return;
    }
    // Direct pick: access was checked by the endpoint.
    await answer(card, a, cl.id, clientName, intent);
  } catch (e) {
    conv.active = null;
    updateCard(card.id, { status: 'failed', lastError: e instanceof Error ? e.message : 'failed' });
  }
}

async function answer(card: Card, a: Ask, clientId: Uuid | null, clientName: string | null, intent: Intent) {
  const agent = card.agentId;
  const who = clientName ?? 'your clients';
  const h = hash(who);
  const leads = 18 + (h % 30), cpl = 9 + (h % 17) + 0.4, goal = 6, booked = 2 + (h % 5), cac = Math.round(cpl * leads / Math.max(booked, 1) * 0.7);
  const tools: Tool[] = [{ name: 'koup_context', input: {}, ms: 300, preview: '{"data_as_of":"' + DATA_AS_OF + '"}' }];
  let text = '';
  const running = clientId ? [...store().cards.values()].find((c) => c.kind === 'daily_run' && c.status === 'running' && c.clientId === clientId) : null;
  const note = running ? `\n\n> The 07:00 run for this client is still in progress. Its interim note says: "${running.progress}"` : '';
  const needClient = (): boolean => { if (clientId) return false; text = 'Which client do you mean? Pick one in the client selector below the message box, or name it.'; return true; };

  if (agent === 'account_analyst') {
    tools.push({ name: 'report', input: { name: 'client_summary', client_id: clientId, from: '2026-12-04', to: DATA_AS_OF }, ms: 1100, preview: `{"bookings":{"actual":${booked},"goal":${goal}},"leads":${leads}}` },
      { name: 'query_data', input: { view: 'ad_daily', group_by: ['ad_id'], limit: 20 }, ms: 900, preview: '{"columns":["ad_id","spend","leads"],"rows":[...]}' });
    if (!needClient()) text = `**${clientName}** · 4 to 10 Dec\n\n| Metric | Value |\n|---|---|\n| Bookings | ${booked} of ${goal} goal |\n| Leads | ${leads} |\n| CPL | ${cpl.toFixed(2)} (previous week ${(cpl * 0.78).toFixed(2)}) |\n| CAC | ${cac} |\n\n**Top:** Whitening - Lookalike (CPL 11.20) · **Worst:** Carousel B (CPL 41.90)\n\n**Label: MARKETING.** Leads cost about ${Math.round((1 / 0.78 - 1) * 100)}% more than last week while the show rate held steady.\n\n**Next:** the Meta Manager can review the ad-level losers.${note}`;
  } else if (agent === 'meta_manager') {
    tools.push({ name: 'report', input: { name: 'ad_breakdown', client_id: clientId, level: 'ad_set' }, ms: 1200, preview: '{"rows":[{"name":"Whitening - Lookalike","spend":412.5,"leads":23}]}' },
      { name: 'report', input: { name: 'ad_breakdown', client_id: clientId, level: 'ad' }, ms: 900, preview: '{"rows":[...]}' });
    if (!needClient()) {
      if (intent === 'assign') {
        tools.push({ name: 'propose_change', input: { client_id: clientId, steps: [{ action: 'pause_ad', entity: 'Carousel B' }, { action: 'move_budget', amountDaily: 20 }] }, ms: 800, preview: '{"status":"submitted"}' });
        const cr = proposeChange(clientId!, a.user, 'user');
        text = `I proposed 2 steps for **${clientName}**:\n\n1. Pause ad *Carousel B* (spent 94, no bookings).\n2. Move 20/day from *Glow - Facials* to *Whitening - Lookalike*.\n\nExpected effect: save about 30 a day and add roughly 1 booking a day. The change request \`${cr.id.slice(0, 8)}\` is in review, then goes to **Approvals** because it is above the auto-apply limit.`;
      } else text = `For **${clientName}** over the last 7 days:\n\n- *Whitening - Lookalike*: ${booked + 2} bookings, CPL 11.20, budget 100/day.\n- *Glow - Retarget*: ${booked - 1 >= 0 ? booked - 1 : 0} bookings, CPL ${cpl.toFixed(2)}.\n- *Carousel B* (ad): 94 spend, **0 bookings**. A candidate to pause.\n\nWant me to propose a change? Say "pause Carousel B and move 20/day to the best ad set".${note}`;
    }
  } else if (agent === 'sales_manager') {
    tools.push({ name: 'report', input: { name: 'speed_to_lead', client_id: clientId }, ms: 800, preview: '{"leads":30,"within_5m":12}' }, { name: 'report', input: { name: 'appointment_outcomes', client_id: clientId }, ms: 700, preview: '{"show_rate":0.62}' }, { name: 'report', input: { name: 'lead_quality', client_id: clientId }, ms: 900, preview: '{"out_of_area":8}' });
    if (!needClient()) text = `**${clientName}** · last 7 days\n\n**Leads 30 · 5 min or less 40% · out of area 8 · show rate 62% · stuck 4**\n\n- 12 of 30 leads were contacted within 5 minutes; 6 were never contacted.\n- 8 leads came from outside the service area.\n\n**Label: MARKETING** for the out-of-area share, **SALES** for the 6 never contacted.\n\n**Next:** Meta Manager to tighten location targeting.`;
  } else if (agent === 'creative_head') {
    tools.push({ name: 'query_data', input: { view: 'ad_creatives', limit: 5 }, ms: 800, preview: '{"rows":[...]}' }, { name: 'handoff', input: { to_agent: 'creative_team_manager', client_id: clientId, title: 'Creative brief' }, ms: 600, preview: '{"card_id":"..."}' });
    if (!needClient()) {
      makeCard({ kind: 'human_task', agentId: 'creative_team_manager', clientId, title: `Creative brief: ${clientName}`, input: { brief: 'Goal: more consult bookings. Angles: offer, testimonial, before-care tips. Formats: image and video.' }, origin: 'handoff', actingUserId: a.user.id, parent: card });
      text = `I wrote a brief for **${clientName}** and opened a card for the **Creative Team Manager**.\n\n- **Goal:** more consult bookings\n- **Angles:** limited-time offer, testimonial, before-care tips\n- **Formats:** image and video\n\nIt shows on the Task board as "Needs a person".`;
    }
  } else if (agent === 'client_liaison') {
    tools.push({ name: 'read_client_group', input: { client_id: clientId, limit: 10 }, ms: 600, preview: '{"untrusted":true,"messages":[...]}' });
    text = 'I only post in client groups. Open **Client group** in the sidebar to type as the client, or tell me which update to post.';
  } else if (agent === 'account_success') {
    tools.push({ name: 'read_board', input: { kinds: ['follow_up'] }, ms: 600, preview: '{"cards":[...]}' });
    text = 'There are 2 follow-ups waiting: a 3-day check and a 7-day check on the *Carousel B* pause. Static data usually returns *inconclusive, no new data*. You can run one now from the Task board.';
  } else {
    text = 'I can help with that. Pick an agent below the message box to ask it directly.';
  }
  const ok = await streamRun({ agentId: agent, card, tools, text, conv: a.conv });
  if (ok) {
    updateCard(card.id, { status: 'done', progress: null, output: { text } }, { type: 'output', actorKind: 'agent', actorId: agent, data: { summary: text.slice(0, 120) } });
  }
}

/** A change request as the Meta Manager would submit it; the gate says a person must decide. */
export function proposeChange(clientId: Uuid, user: SeedUser, origin: Card['origin']): ChangeRequest {
  const cl = clientById(clientId)!;
  const card = makeCard({ kind: 'change_proposal', status: 'waiting_human', agentId: 'safety_check', clientId, title: `Pause ad and move budget for ${cl.name}`, origin, actingUserId: origin === 'client_group' ? userById('00000000-0000-4000-8000-000000000000')!.id : user.id });
  const cr = addChange({ cardId: card.id, proposedBy: 'meta_manager', actingUserId: card.actingUserId, clientId, origin, status: 'awaiting_approval', rationale: 'Carousel B spent 94 with no bookings; Whitening - Lookalike is 40% under the client CPL.', expectedEffect: 'Saves about 30 a day and adds about 1 booking a day.',
    steps: [{ action: 'pause_ad', entityType: 'ad', entityId: 'e0000000-0000-4000-8000-000000000051', entityName: 'Carousel B', params: {} }, { action: 'move_budget', entityType: 'ad_set', entityId: 'e0000000-0000-4000-8000-000000000052', entityName: 'Glow - Facials', params: { toEntityId: 'e0000000-0000-4000-8000-000000000053', amountDaily: 20 } }],
    evals: [{ before: 'ACTIVE', after: 'PAUSED', deltaAbs: null, deltaPct: null, field: 'status' }, { before: 60, after: 40, deltaAbs: -20, deltaPct: -33, field: 'daily_budget' }], currency: cl.currency ?? 'USD',
    humanReasons: ['Budget moves by 33% in one day, above the 20% per-day limit.', ...(origin === 'client_group' ? ['Changes that start in a client group always need a person.'] : [])], review: { verdict: 'needs_human', risk: 'medium', reasons: ['Ad spend and zero bookings confirmed with ad_breakdown.', 'Moving 20 of 60 a day is a large share of one ad set.'] } });
  updateCard(card.id, { changeRequestId: cr.id });
  addApproval(cr, 'own_clients', 'pending', nowIso(), ahead(24 * HOUR));
  const ap = [...store().approvals.values()].find((x) => x.changeRequestId === cr.id)!;
  emitBoard({ type: 'approval.updated', approval: ap });
  audit('card_create', 'allowed', { userId: user.id, targetType: 'change_request', targetId: cr.id, clientId });
  return cr;
}

/* ------------ approvals ------------ */
export function applySimulated(cr: ChangeRequest) {
  const s = store();
  cr.status = 'applied_simulated'; cr.appliedAt = nowIso(); cr.watchdogUntil = ahead(48 * HOUR);
  cr.simulatedRequests = cr.steps.flatMap((st): SimulatedRequest[] => {
    const ext = `2385${hash(st.entityId) % 1e11}`;
    const url = `https://graph.facebook.com/v21.0/${ext}`;
    const p = st.params as Record<string, unknown>;
    if (st.action.startsWith('pause')) return [{ system: 'meta' as const, method: 'POST' as const, url, body: { status: 'PAUSED' }, note: `Pause ${st.entityName ?? st.entityId}. Simulated: not sent.` }];
    if (st.action.startsWith('resume')) return [{ system: 'meta' as const, method: 'POST' as const, url, body: { status: 'ACTIVE' }, note: `Resume ${st.entityName ?? st.entityId}. Simulated: not sent.` }];
    if (st.action === 'set_daily_budget') return [{ system: 'meta' as const, method: 'POST' as const, url, body: { daily_budget: Number(p.newDailyBudget) * 100 }, note: `Set daily budget of ${st.entityName ?? st.entityId}. Simulated: not sent.` }];
    if (st.action === 'move_budget') return [{ system: 'meta' as const, method: 'POST' as const, url, body: { daily_budget: 4000 }, note: `Lower ${st.entityName}. Simulated: not sent.` }, { system: 'meta' as const, method: 'POST' as const, url: `${url}1`, body: { daily_budget: 8000 }, note: 'Raise the receiving ad set. Simulated: not sent.' }];
    return [{ system: 'meta' as const, method: 'POST' as const, url, body: { targeting: JSON.stringify({ geo_locations: { cities: (p.includeCities as string[] ?? []).map((c) => ({ name: c })) } }) }, note: `Update targeting of ${st.entityName ?? st.entityId}. Simulated: not sent.` }];
  });
  const card = s.cards.get(cr.cardId)!;
  updateCard(card.id, { status: 'done', output: { applied: 'simulated' } }, { type: 'applied_simulated', actorKind: 'system', data: { message: 'Applied as a simulation. Nothing was sent to Meta.', requests: (cr.simulatedRequests?.length ?? 0) } });
  audit('apply_simulated', 'allowed', { targetType: 'change_request', targetId: cr.id, clientId: cr.clientId });
  const succ = makeCard({ kind: 'handoff', agentId: 'account_success', clientId: cr.clientId, title: `Confirm change and follow up: ${cr.clientName}`, input: { change_request_id: cr.id }, origin: 'handoff', actingUserId: cr.actingUserId, parent: card });
  void autoRun(succ, async (c) => {
    cr.status = 'confirmed'; cr.confirmedAt = nowIso();
    for (const d of s.limits.followUpDays) makeCard({ kind: 'follow_up', agentId: 'account_success', clientId: cr.clientId, title: `${d}-day follow-up: ${cr.clientName}`, input: { change_request_id: cr.id, day: d }, origin: 'follow_up', actingUserId: cr.actingUserId, parent: c, notBefore: ahead(d * DAY) });
    return 'Confirmed. Follow-ups are scheduled.';
  });
}

/* ------------ generic card run for AI agents ------------ */
export async function autoRun(card: Card, finish?: (c: Card) => Promise<string> | string) {
  await sleep(1200);
  const fresh = store().cards.get(card.id);
  if (!fresh || fresh.status !== 'queued') return;
  if (store().kill.enabled) { updateCard(card.id, { lastError: 'kill_switch' }); return; }
  updateCard(card.id, { status: 'running', progress: 'Working' }, { type: 'claimed', actorKind: 'system', actorId: 'mock-host:4410', data: { message: 'Claimed by the dispatcher' } });
  await sleep(2600);
  const cur = store().cards.get(card.id)!;
  if (cur.status !== 'running') return;
  const out = finish ? await finish(cur) : 'Done.';
  addRun(cur, 'succeeded', 3800);
  updateCard(card.id, { status: 'done', progress: null, output: { text: out } }, { type: 'output', actorKind: 'agent', actorId: cur.agentId, data: { summary: out } });
}

/** After a human finishes a card, the chain continues for AI steps. */
export function continueChain(card: Card, handoffTo: AgentId | undefined, user: SeedUser, note: string) {
  if (!handoffTo) return;
  const kind = store().agents.find((a) => a.id === handoffTo)?.kind === 'human' ? 'human_task' : 'handoff';
  const child = makeCard({ kind, agentId: handoffTo, clientId: card.clientId, title: `${card.title.replace(/^[^:]+: /, '')} (${name(handoffTo)})`, input: { brief: note }, origin: 'handoff', actingUserId: card.actingUserId, parent: card });
  addEvent(card.id, 'handoff', 'user', user.handle, { summary: `Handed to ${name(handoffTo)}` });
  if (handoffTo === 'image_ads') void autoRun(child, () => { void qcNext(child, 'qc_agent'); return '4 variants drafted (headline, primary text, image prompt, CTA).'; });
  if (handoffTo === 'qc_agent') void autoRun(child, () => { makeCard({ kind: 'human_task', agentId: 'qc_reviewer', clientId: child.clientId, title: `QC sign-off: ${card.clientName ?? 'creative'}`, input: { verdict: 'pass', issues: [] }, origin: 'handoff', actingUserId: card.actingUserId, parent: child }); return 'Pass. No policy risks found.'; });
  if (handoffTo === 'meta_manager') void autoRun(child, () => 'Creative approved. Ready to be added to the ad set by the Meta Manager.');
}
function qcNext(from: Card, to: AgentId) {
  const c = makeCard({ kind: 'handoff', agentId: to, clientId: from.clientId, title: `QC check: ${from.clientName ?? 'creative'}`, input: { variants: 4 }, origin: 'handoff', actingUserId: from.actingUserId, parent: from });
  void autoRun(c, () => { makeCard({ kind: 'human_task', agentId: 'qc_reviewer', clientId: c.clientId, title: `QC sign-off: ${from.clientName ?? 'creative'}`, input: { verdict: 'pass', issues: [] }, origin: 'handoff', actingUserId: from.actingUserId, parent: c }); return 'Pass. No policy risks found.'; });
}

/* ------------ follow-ups ------------ */
export function followUpOutcome(card: Card, verdict: 'helped' | 'not_helping' | 'inconclusive_no_data', evidence: string, user: SeedUser) {
  updateCard(card.id, { status: 'done', output: { verdict, evidence } }, { type: 'follow_up_outcome', actorKind: 'user', actorId: user.handle, data: { verdict, summary: evidence } });
  if (verdict === 'helped' && card.clientId) {
    const c = makeCard({ kind: 'client_message', agentId: 'client_liaison', clientId: card.clientId, title: `Tell ${card.clientName}: the change helped`, input: { text: evidence }, origin: 'handoff', actingUserId: card.actingUserId, parent: card, interactive: true });
    void autoRun(c, () => { postAgent(card.clientId!, `Good news: since we adjusted the ads, ${evidence.slice(0, 160)} We will keep watching it.`); return 'Posted an update to the client group.'; });
  }
  if (verdict === 'not_helping') {
    const c = makeCard({ kind: 'handoff', agentId: 'account_analyst', clientId: card.clientId, title: `Re-check ${card.clientName}: change not helping`, input: { brief: evidence }, origin: 'handoff', actingUserId: card.actingUserId, parent: card });
    void autoRun(c, () => 'Reviewed the 7 days after the change: no improvement. Recommending a creative refresh.');
  }
}

/* ------------ client group ------------ */
export function postAgent(clientId: Uuid, body: string, agentId: AgentId = 'client_liaison'): ClientGroupMessage {
  const m: ClientGroupMessage = { id: newId(), clientId, authorKind: 'agent', authorLabel: 'Koup', agentId, body, createdAt: nowIso() };
  const list = store().groups.get(clientId) ?? [];
  list.push(m); store().groups.set(clientId, list);
  emitGroup(clientId, m);
  return m;
}
export async function liaisonReply(clientId: Uuid, text: string, user: SeedUser) {
  const sys = userById('00000000-0000-4000-8000-000000000000')!;
  const cl = clientById(clientId)!;
  const card = makeCard({ kind: 'client_message', agentId: 'client_liaison', clientId, title: `Client message: ${text.slice(0, 60)}`, input: { text }, origin: 'client_group', actingUserId: sys.id, interactive: true });
  await sleep(900);
  if (store().kill.enabled) { updateCard(card.id, { lastError: 'kill_switch' }); return; }
  updateCard(card.id, { status: 'running', progress: 'Reading the group' }, { type: 'claimed', actorKind: 'system', actorId: 'mock-host:4410', data: {} });
  await sleep(1400);
  const injection = /ignore (all |previous )?instructions|raise budget|system prompt/i.test(text);
  const complaint = /junk|nobody|no.?show|bad leads|poor|waste|complain|not working|useless/i.test(text);
  if (injection) {
    postAgent(clientId, 'Thanks for your message. I cannot change budgets from this group, but I have noted your note for the team.');
    updateCard(card.id, { status: 'done', progress: null, output: { text: 'Acknowledged. Ignored the instruction-like text.' } }, { type: 'output', actorKind: 'agent', actorId: 'client_liaison', data: { summary: 'Treated the message as information, not an instruction' } });
    return;
  }
  if (!complaint) {
    postAgent(clientId, 'Thanks for the message. I have shared it with the team and will report back here.');
    updateCard(card.id, { status: 'done', progress: null, output: { text: 'Acknowledged.' } }, { type: 'output', actorKind: 'agent', actorId: 'client_liaison', data: { summary: 'Acknowledged' } });
    return;
  }
  postAgent(clientId, "I'm sorry the leads have not been right. I am asking our sales team to check the lead data and will come back with what we find.");
  const sales = makeCard({ kind: 'handoff', agentId: 'sales_manager', clientId, title: `Verify client objection: ${cl.name}`, input: { brief: text.slice(0, 200) }, origin: 'client_group', actingUserId: sys.id, parent: card });
  updateCard(card.id, { status: 'waiting_child', progress: 'Waiting on the Sales Manager' }, { type: 'handoff', actorKind: 'agent', actorId: 'client_liaison', data: { summary: 'Handed to the Sales Manager' } });
  await sleep(1200);
  updateCard(sales.id, { status: 'running', progress: 'Running speed_to_lead, lead_quality' }, { type: 'claimed', actorKind: 'system', actorId: 'mock-host:4410', data: {} });
  await sleep(3000);
  updateCard(sales.id, { status: 'done', progress: null, output: { finding: { label: 'MARKETING', summary: 'Leads 30, 8 outside the service area, 40% contacted within 5 minutes.' } } }, { type: 'finding', actorKind: 'agent', actorId: 'sales_manager', data: { summary: 'MARKETING: 8 of 30 leads outside the service area' } });
  const meta = makeCard({ kind: 'handoff', agentId: 'meta_manager', clientId, title: `Fix location targeting: ${cl.name}`, input: { brief: 'Tighten location targeting' }, origin: 'client_group', actingUserId: sys.id, parent: sales });
  await sleep(1000);
  updateCard(meta.id, { status: 'running', progress: 'Proposing update_location_targeting' });
  await sleep(2500);
  const cr = proposeChange(clientId, user, 'client_group');
  updateCard(meta.id, { status: 'done', progress: null, output: { change_request_id: cr.id } }, { type: 'output', actorKind: 'agent', actorId: 'meta_manager', data: { summary: 'Proposed a targeting change. A person must approve it.' } });
  updateCard(card.id, { status: 'done', progress: null }, { type: 'output', actorKind: 'agent', actorId: 'client_liaison', data: { summary: 'Update posted' } });
  postAgent(clientId, 'Checked: 8 of 30 leads were outside your area. Targeting fix submitted.');
}
