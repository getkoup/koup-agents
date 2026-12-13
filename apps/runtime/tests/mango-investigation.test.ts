import { expect, test } from 'bun:test';
import type { WorkflowHistory, WorkflowPreview } from '@koup-agents/contracts';
import { mango, mangoHarness, referencesIn, second } from './mango-harness';

// First acceptance scenario (docs/product-board/program.md), offline. Real chat
// API, dispatcher, prompts, follow-up context, grants and MCP tool functions on
// the full schema in PGlite. Only the Hermes process is replaced: each tool call
// runs runTool in its own transaction as koup_ai_runtime with the run's token.

const h = mangoHarness(() => `
  -- Synthetic GHL rows. America/Denver is UTC-7 in December.
  insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted) values
    (md5('a')::uuid,md5('ghl')::uuid,'new','2026-12-09 17:00Z',false),
    (md5('b')::uuid,md5('ghl')::uuid,'cancelled','2026-12-10 17:00Z',false),
    (md5('c')::uuid,md5('ghl')::uuid,'new','2026-12-12 05:30Z',false),
    (md5('d')::uuid,md5('ghl')::uuid,'new','2026-12-11 18:00Z',true),
    (md5('e')::uuid,md5('ghl')::uuid,'new','2026-12-07 17:00Z',false),
    (md5('f')::uuid,md5('ghl')::uuid,'new','2026-12-09 06:00Z',false)`);
const { runner, dispatcher, q, asPostgres, call, next, card, done, chat } = h;

const QUESTION = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
const PERIOD = { from: '2026-12-09', to: '2026-12-11', timezone: 'America/Denver' };
const BASELINE = { from: '2026-12-06', to: '2026-12-08' };
// A deliberately unsupported figure: it exists only in the prior answer text.
const PRIOR_ANSWER = 'SYNTHETIC PRIOR ANSWER: Mango had 977 bookings from Campaign Zeta.';
// UUID segments contain at least four hex characters, so the planted figure
// can occur inside a card ID but never as a standalone word in one.
const PRIOR_FIGURE = /\b977\b/;

test('the prior figure check ignores UUID fragments and catches a copied number', () => {
  const card = 'card_id: cd4c985a-1227-4159-8a56-8087977c34ab';
  const parent = 'parent_card: 977dfe29-b324-471a-81d6-56279074886e';
  expect(card).not.toMatch(PRIOR_FIGURE);
  expect(parent).not.toMatch(PRIOR_FIGURE);
  for (const leak of [PRIOR_ANSWER, '977', 'Total (977).', '{"bookings":977}', card + ' 977']) {
    expect(leak).toMatch(PRIOR_FIGURE);
  }
});

/** Mira routes to the Analyst, who runs a booking comparison and delivers in chat. */
async function investigate(question = QUESTION, existing?: Awaited<ReturnType<typeof chat>>) {
  const c = existing ?? await chat();
  const parentId = await c.ask(question);
  const mira = await next();
  expect(mira.input.profile).toBe('fixture-mother');
  expect(mira.input.resumeSessionId).toBeNull();
  expect(mira.input.prompt).toContain(`client: Mango Hand Car Wash (#1, ${mango})`);
  const routed = await mira.tool('route_to_agent', { agent_id: 'account_analyst', client_id: mango, intent: 'ask',
    question: `${QUESTION} Use 9–11 December 2026 on America/Denver against the preceding period.` });
  expect(routed).toMatchObject({ isError: false, json: { status: 'routed' } });
  mira.succeed('Asking the Analyst.');

  const analyst = await next();
  const childId = routed.json.card_id as string;
  expect(analyst.input.profile).toBe('fixture-account_analyst');
  expect(await card(childId)).toMatchObject({ parent_card_id: parentId, root_card_id: parentId, client_id: mango, client_scope: [mango] });
  expect(analyst.input.prompt).toContain('9–11 December 2026 on America/Denver');
  // General queries are disabled; the standard report still runs.
  expect((await analyst.tool('query_data', { view: 'appointments' })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
  const report = await analyst.tool('report', { name: 'booking_counts', client_id: mango, ...PERIOD, compare: 'previous_period' });
  expect(report.isError).toBe(false);
  // Computed by the real report from the synthetic rows above, on the Denver clock.
  expect(report.json).toMatchObject({ ...PERIOD, compare: BASELINE,
    totals: { created: 3, cancelled: 1, remaining: 2, deleted: 1 }, baseline: { totals: { created: 2, cancelled: 0, remaining: 2 } } });
  analyst.succeed(PRIOR_ANSWER);
  await done(childId);
  await done(parentId);

  // The dispatcher, not the test, recorded the resolved period on the completed tool event.
  const [started] = await q`select seq from app.run_event where card_id=${childId} and type='tool.started' and data->>'name'='report'`;
  const [completed] = await q`select data from app.run_event where card_id=${childId} and type='tool.completed' and data->>'name'='report'`;
  expect(completed!.data).toMatchObject({ isError: false, reportPeriod: { ...PERIOD, compare: BASELINE } });
  const route = await q`select data from app.run_event where card_id=${parentId} and type='route'`;
  expect(route.map(r => r.data)).toMatchObject([{ fromAgentId: 'mother', toAgentId: 'account_analyst', cardId: childId }]);
  const answers = await q`select agent_id, content from app.message where conversation_id=${c.id}
    and role='assistant' and card_id in (${parentId},${childId}) order by created_at`;
  expect(answers).toEqual([{ agent_id: 'mother', content: 'Asking the Analyst.' }, { agent_id: 'account_analyst', content: PRIOR_ANSWER }]);
  return { ...c, mira, analyst, reportNumber: Number(started!.seq) };
}

const expectedReference = (reportNumber: number) =>
  [{ reportNumber, client_id: mango, name: 'booking_counts', ...PERIOD, compare: BASELINE }];

async function publishWorkflow(phrase: string) {
  const owner = crypto.randomUUID();
  await asPostgres(`insert into app.app_user(id,handle,display_name,role,can_kill_switch)
    values ('${owner}','owner_${owner.slice(0,8)}','Owner','owner',true);
    insert into app.user_client_access values ('${owner}','${mango}')`);
  const { target } = await call<WorkflowHistory>('/chat-workflows/history',
    { expectedUserId: owner, clientId: mango, phrase }, 200, owner);
  const instructions = '1. Compare bookings with the previous period.\n2. Check cancellations.\n3. Suggest one action.';
  const { draft, confirmation } = await call<WorkflowPreview>('/chat-workflows/preview',
    { target, change: { kind: 'publish', instructions } }, 200, owner);
  await call('/chat-workflows/publish', { draft, confirmation, confirm: true }, 200, owner);
  return instructions;
}

test('a published workflow reaches the routed Analyst and leaves only permitted report references on the next question', async () => {
  const instructions = await publishWorkflow('do daily analysis');
  // Both agents already have compatible sessions and a different report in this chat.
  const prior = await investigate();
  const saved = await q`select hermes_session_id as id from app.agent_session where conversation_id=${prior.id}`;
  expect(saved.map(s => s.id).sort()).toEqual([prior.mira.sessionId, prior.analyst.sessionId].sort());
  // Real route_to_agent call. The brief in investigate() does not contain the trigger.
  const c = await investigate('Do daily analysis!', prior);
  expect(c.reportNumber).not.toBe(prior.reportNumber);
  for (const turn of [c.mira, c.analyst]) {
    expect(turn.input.prompt).toContain(JSON.stringify(instructions));
    expect(turn.input.resumeSessionId).toBeNull();
  }
  const follow = await campaignFollowup(c);
  expect(follow.map(t => t.input.resumeSessionId)).toEqual([null, null]);
  for (const turn of follow) {
    expect(turn.input.prompt).not.toContain('<owner_workflow_steps>');
    expect(turn.input.prompt).not.toContain(JSON.stringify(instructions));
    expect(turn.input.prompt).not.toContain(PRIOR_ANSWER);
  }
}, 30_000);

test('Stop during a workflow cannot revive the older report session or promote the late answer', async () => {
  const instructions = await publishWorkflow('prepare my update');
  const c = await investigate();
  const stopped = await c.ask('Prepare my update');
  const workflow = await next();
  expect(workflow.input.prompt).toContain(JSON.stringify(instructions));
  const queued = await c.ask('Which campaigns?');
  await call('/conversations/' + c.id + '/cancel', {}, 200);
  const waiting = next();
  workflow.succeed('Late workflow answer');
  const follow = await waiting;
  follow.succeed('Which period do you mean?');
  await done(queued);
  expect((await card(stopped)).status).toBe('cancelled');
  expect(follow.input.resumeSessionId).toBeNull();
  expect(referencesIn(follow.input.prompt)).toEqual([]);
  expect(follow.input.prompt).not.toContain('Late workflow answer');
  expect(follow.input.prompt).not.toContain('<owner_workflow_steps>');
  expect(follow.input.prompt).toContain('ask for clarification');
}, 30_000);

test('evidence follow-up: Mira receives the routed Analyst report parameters, not the prior answer, and rereads with the same clock', async () => {
  const c = await investigate();
  const id = await c.ask('Agent, how sure are you about where the data came from?');
  const mira = await next();
  expect(await card(id)).toMatchObject({ agent_id: 'mother', client_id: mango, client_scope: [mango] });
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  expect(mira.input.prompt).toContain('If the user asks how sure you are or where a figure came from');
  expect(mira.input.prompt).not.toMatch(PRIOR_FIGURE);
  expect(mira.input.prompt).not.toContain('Campaign Zeta');
  expect(mira.input.prompt).not.toContain('Asking the Analyst.');
  // A fresh, granted single-window read with the carried client, dates and zone.
  const fresh = await mira.tool('booking_counts', { client_id: mango, ...PERIOD });
  expect(fresh.json).toMatchObject({ ...PERIOD, totals: { created: 3, cancelled: 1, remaining: 2 } });
  // The comparison stays with the Analyst.
  expect((await mira.tool('booking_counts', { client_id: mango, ...PERIOD, compare: 'previous_period' })).json)
    .toEqual({ error: { code: 'INVALID' } });
  mira.succeed('GHL booking_counts for Mango, 9–11 Dec on America/Denver.');
  await done(id);
  // Limit: the coordinator resumes its own Hermes session, which in production
  // holds its earlier turn. This runner does not model provider memory.
  expect(mira.input.resumeSessionId).toBe(c.mira.sessionId);
}, 30_000);

async function campaignFollowup(c: Awaited<ReturnType<typeof investigate>>) {
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  const routed = await mira.tool('route_to_agent', { agent_id: 'account_analyst', client_id: mango, intent: 'ask',
    question: `Which campaigns? reportNumber ${c.reportNumber}, same client, dates and America/Denver clock.` });
  expect(routed.json).toMatchObject({ status: 'routed' });
  mira.succeed('Asking the Analyst about campaigns.');

  const analyst = await next();
  const childId = routed.json.card_id as string;
  expect(await card(childId)).toMatchObject({ root_card_id: id, client_id: mango, client_scope: [mango] });
  // The routed specialist gets the same verified parameters from the database, not from Mira's text.
  expect(referencesIn(analyst.input.prompt)).toEqual(expectedReference(c.reportNumber));
  expect(analyst.input.prompt).not.toMatch(PRIOR_FIGURE);
  expect(analyst.input.prompt).toContain('ad_breakdown accepts no timezone');
  const campaigns = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango,
    from: PERIOD.from, to: PERIOD.to });
  expect(campaigns.isError).toBe(false);
  expect(campaigns.json).toMatchObject({ from: PERIOD.from, to: PERIOD.to });
  analyst.succeed('No verified campaign matches in this synthetic data.');
  await done(childId);
  await done(id);
  return [mira, analyst];
}

test('“Which campaigns?” carries the report through a second routing to the Analyst, who reads campaigns fresh', async () => {
  const c = await investigate();
  const follow = await campaignFollowup(c);
  expect(follow.map(t => t.input.resumeSessionId)).toEqual([c.mira.sessionId, c.analyst.sessionId]);
}, 30_000);

test('revoking the Analyst report grant removes the reference, the provenance guidance and the session', async () => {
  const c = await investigate();
  await asPostgres(`update app.specialist_access set disabled_tools='{query_data,report}' where user_id='${h.user}'`);
  try {
    const id = await c.ask('Which campaigns?');
    const mira = await next();
    expect(await card(id)).toMatchObject({ client_id: mango });
    expect(referencesIn(mira.input.prompt)).toEqual([]);
    expect(mira.input.prompt).not.toContain('If the user asks how sure you are');
    expect(mira.input.resumeSessionId).toBeNull();
    // The coordinator's direct read depends on the same grant.
    expect((await mira.tool('booking_counts', { client_id: mango, ...PERIOD })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    mira.succeed('Report access is no longer available.');
    await done(id);
  } finally {
    await asPostgres(`update app.specialist_access set disabled_tools='{query_data}' where user_id='${h.user}'`);
  }
}, 30_000);

test('losing access to Mango hides the investigation chat, so no follow-up can be dispatched with its report', async () => {
  const c = await investigate();
  const count = async () => (await q`select count(*)::int as n from app.card where conversation_id=${c.id}`)[0]!.n as number;
  const cards = await count(), before = runner.turns.length;
  await asPostgres(`delete from app.user_client_access where user_id='${h.user}' and client_id='${mango}'`);
  try {
    for (const body of [{ clientId: mango }, { clientId: second }, {}]) {
      await call(`/conversations/${c.id}/messages`, { content: 'Which campaigns?', ...body }, 404);
    }
    await dispatcher.tick();
    expect(runner.turns.length).toBe(before);
    expect(await count()).toBe(cards);
    // A new chat cannot reach the old conversation's report, and Mango is refused at the front door.
    const fresh = await chat();
    const refused = await call<{ cardId: string | null }>(`/conversations/${fresh.id}/messages`,
      { content: 'Which campaigns?', clientId: mango }, 200);
    expect(refused.cardId).toBeNull();
    await dispatcher.tick();
    expect(runner.turns.length).toBe(before);
  } finally {
    await asPostgres(`insert into app.user_client_access values ('${h.user}','${mango}')`);
  }
  // Control: the same chat with access restored resolves the reference again.
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  mira.succeed('Asking the Analyst about campaigns.');
  await done(id);
}, 30_000);
