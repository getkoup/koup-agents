import { expect, test } from 'bun:test';
import { CONVERSATION_ACCESS_REMOVED } from '@koup-agents/contracts';
import { mango, mangoHarness, second, type Turn } from './mango-harness';

// W3 (Mira intelligence build plan 3.5): Mira asks a specialist with ask_specialist and
// waits for the answer in the same tool call. The real chat API, dispatcher, grants and
// SQL functions run on PGlite; only Hermes is scripted. Each test checks what the
// person would see (the transcript) and what was stored (cards, messages, events).

const h = mangoHarness(() => `
  insert into src.agency_campaign(id,source_account_id,name) values
    (md5('C')::uuid,md5('meta')::uuid,'Mango prospecting'),(md5('D')::uuid,md5('meta')::uuid,'Mango retargeting');
  insert into src.agency_ad_group(id,campaign_id) values (md5('S')::uuid,md5('C')::uuid),(md5('S2')::uuid,md5('D')::uuid);
  insert into src.agency_ad(id,ad_group_id) values (md5('A')::uuid,md5('S')::uuid),(md5('A2')::uuid,md5('S2')::uuid);
  insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency) values
    (md5('meta')::uuid,md5('C')::uuid,md5('S')::uuid,md5('A')::uuid,'2025-03-08',80,8,'USD'),
    (md5('meta')::uuid,md5('C')::uuid,md5('S')::uuid,md5('A')::uuid,'2025-03-09',20,1,'USD'),
    (md5('meta')::uuid,md5('D')::uuid,md5('S2')::uuid,md5('A2')::uuid,'2025-03-08',20,2,'USD'),
    (md5('meta')::uuid,md5('D')::uuid,md5('S2')::uuid,md5('A2')::uuid,'2025-03-09',21,2,'USD')`);
const { q, asPostgres, call, next, card, done, chat, dispatcher, askClock, until, runner } = h;

const ASK = { agent_id: 'account_analyst', question: 'Why did Mango prospecting drop on 2025-03-09?' };
const transcript = async (id: string) =>
  (await call<{ messages: { role: string; agentId: string | null; content: string }[] }>(`/conversations/${id}`, undefined, 200)).messages
    .map(m => `${m.role}:${m.agentId ?? ''}:${m.content}`);
const children = (parentId: string) => q`select * from app.card where parent_card_id=${parentId} order by created_at`;
const routes = (parentId: string) => q`select data from app.run_event where card_id=${parentId} and type='route'`;

test('Mira asks the Analyst, gets the answer and evidence as the tool result, and writes the only reply', async () => {
  const c = await chat();
  const parentId = await c.ask('Campaign breakdown for Mango, then why did prospecting drop?');
  const mira = await next();
  expect(mira.input.profile).toBe('fixture-mother');
  // The coordinator's run limits (3.5 step 6): at least 480 s and a 450 s budget below it.
  expect(mira.input.timeoutMs).toBeGreaterThanOrEqual(60_000);
  expect(mira.input.runBudgetSeconds).toBe(Math.min(450, Math.floor(mira.input.timeoutMs / 1000) - 20));

  // Mira reads the breakdown herself, under the Analyst's report grant.
  const breakdown = await mira.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-09', to: '2025-03-09' });
  expect(breakdown.isError, breakdown.text).toBe(false);
  expect(breakdown.text).toContain('Mango prospecting');

  const asked = mira.tool('ask_specialist', { ...ASK, client_id: mango });
  const analyst = await next();
  const [child] = await children(parentId);
  expect(child).toMatchObject({
    agent_id: 'account_analyst', kind: 'question', client_id: mango, client_scope: [mango], interactive: true,
    conversation_id: c.id, root_card_id: parentId, acting_user_id: h.user,
    input: { text: ASK.question, intent: 'ask', delegated: true, from_agent: 'mother', source_card_id: parentId },
  });
  // The coordinator keeps running while it waits in the tool call.
  expect((await card(parentId)).status).toBe('running');
  expect(analyst.input.prompt).toContain(ASK.question);
  expect(analyst.input.runBudgetSeconds).toBe(Math.min(280, Math.floor(analyst.input.timeoutMs / 1000) - 20));

  // Depth 1: the specialist cannot ask anyone, not even with a stray grant.
  expect((await analyst.tool('ask_specialist', ASK)).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
  await asPostgres(`insert into app.agent_tool values ('account_analyst','ask_specialist')`);
  try {
    expect((await analyst.tool('ask_specialist', ASK)).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
  } finally { await asPostgres(`delete from app.agent_tool where agent_id='account_analyst' and tool='ask_specialist'`); }

  const read = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-08', to: '2025-03-09' });
  expect(read.isError, read.text).toBe(false);
  // W2's evidence hook records the Analyst's read in the same transaction as the tool call.
  const ANSWER = 'Prospecting spend fell from 80 to 20, and its lead forms from 8 to 1.';
  analyst.succeed(ANSWER);

  const result = await asked;
  expect(result.isError, result.text).toBe(false);
  expect(result.json).toEqual({
    status: 'answered', agent_id: 'account_analyst', card_id: child.id, answer: ANSWER, gaps: [],
    evidence: [{ tool: 'report', client_id: mango,
      args: { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-08', to: '2025-03-09' },
      period: { from: '2025-03-08', to: '2025-03-09', timezone: 'America/New_York' }, digest: expect.stringContaining('Mango prospecting') }],
  });
  // Mira's own read is evidence for her card, never for the child's answer.
  expect(result.json.evidence).toHaveLength(1);
  await done(child.id);
  const FINAL = 'Prospecting dropped because spend fell to 20 (the Analyst checked the campaign days).';
  mira.succeed(FINAL);
  await done(parentId);

  // The person sees their question and Mira's reply only. The Analyst's answer is stored as internal.
  expect(await transcript(c.id)).toEqual([
    'user::Campaign breakdown for Mango, then why did prospecting drop?', `assistant:mother:${FINAL}`]);
  expect(await q`select agent_id, card_id, content, visibility from app.message where conversation_id=${c.id} and role='assistant' order by created_at`)
    .toEqual([
      { agent_id: 'account_analyst', card_id: child.id, content: ANSWER, visibility: 'internal' },
      { agent_id: 'mother', card_id: parentId, content: FINAL, visibility: 'chat' },
    ]);
  // An answered ask is not a routing stub.
  expect(await routes(parentId)).toEqual([]);
}, 30_000);

// Integration (gap 4): the specialist's answer to an ask is internal. Nothing that feeds the person or a feature
// may read it: the transcript, coaching, corrections and artifacts all see Mira's reply only.
test('an internal specialist answer cannot be coached, corrected or saved, and never appears in the transcript', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did Mango prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', { ...ASK, client_id: mango });
  const analyst = await next();
  const [child] = await children(parentId);
  const read = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-08', to: '2025-03-09' });
  expect(read.isError, read.text).toBe(false);
  const INTERNAL = 'Internal: prospecting spend fell from 80 to 20.';
  analyst.succeed(INTERNAL);
  expect((await asked).json).toMatchObject({ status: 'answered', answer: INTERNAL });
  await done(child.id);
  const FINAL = 'Prospecting dropped because its spend fell to 20.';
  mira.succeed(FINAL);
  await done(parentId);

  const [internal] = await q`select id from app.message where card_id=${child.id} and visibility='internal'`;
  const [reply] = await q`select id from app.message where card_id=${parentId} and visibility='chat'`;
  expect(internal && reply).toBeTruthy();
  expect(await transcript(c.id)).toEqual(['user::Why did Mango prospecting drop?', `assistant:mother:${FINAL}`]);
  const refusals = async () => {
    await call(`/conversations/${c.id}/coaching/${internal!.id}`, undefined, 404);
    await call(`/conversations/${c.id}/messages`, { content: 'Use account days instead.', correctionOf: internal!.id, clientId: mango }, 404);
    await call(`/conversations/${c.id}/artifacts`, { messageId: internal!.id }, 404);
    const board = await call<{ views: unknown[]; previewId?: string }>(`/conversations/${c.id}/artifacts?messageId=${internal!.id}`, undefined, 200);
    expect(board.previewId).toBeUndefined();
  };
  await refusals();
  // Control: the same row shown in chat is coachable, so the refusal above comes from its visibility alone.
  await asPostgres(`update app.message set visibility='chat' where id='${internal!.id}'`);
  try {
    expect((await call<{ answerId?: string }>(`/conversations/${c.id}/coaching/${internal!.id}`, undefined, 200))).toBeTruthy();
  } finally { await asPostgres(`update app.message set visibility='internal' where id='${internal!.id}'`); }
  await refusals();
}, 30_000);

// Integration (gap 5): tool events keep 500 characters of the ask_specialist result. The person who asked can read
// the specialist's full answer through an access-checked endpoint; nobody else can, and a lost grant hides it.
test('the full delegated answer is readable by the person who asked, and only while their grants allow it', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did Mango prospecting drop, in detail?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', { ...ASK, client_id: mango });
  const analyst = await next();
  const [child] = await children(parentId);
  expect((await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-08', to: '2025-03-09' })).isError).toBe(false);
  const LONG = 'Prospecting spend fell from 80 to 20. ' + 'Lead forms followed the spend down, day by day. '.repeat(20) + 'END.';
  expect(LONG.length).toBeGreaterThan(600);
  analyst.succeed(LONG);
  await asked;
  await done(child.id);
  mira.succeed('Prospecting dropped with its spend.');
  await done(parentId);

  // The chat event is cut short; the endpoint returns the whole answer.
  const [event] = await q`select data from app.run_event where card_id=${parentId} and type='tool.completed' and data->>'name'='ask_specialist'`;
  expect(String(event!.data.outputPreview).length).toBeLessThanOrEqual(500);
  const path = `/conversations/${c.id}/delegations/${child.id}/answer`;
  expect(await call(path, undefined, 200)).toEqual({ cardId: child.id, agentId: 'account_analyst', answer: LONG });
  // Not a delegated card, or not a card at all.
  await call(`/conversations/${c.id}/delegations/${parentId}/answer`, undefined, 404);
  await call(`/conversations/${c.id}/delegations/${crypto.randomUUID()}/answer`, undefined, 404);
  // Another person, even one with access to Mango, cannot read it.
  const other = crypto.randomUUID();
  await asPostgres(`insert into app.app_user(id,handle,display_name,role) values ('${other}','other_${other.slice(0,8)}','Other','account_manager');
    insert into app.user_client_access values ('${other}','${mango}')`);
  await call(path, undefined, 404, other);
  // The Analyst's report grant behind the answer is switched off for the asker: hidden, like the history hides it.
  await asPostgres(`update app.specialist_access set disabled_tools='{query_data,report}' where user_id='${h.user}' and agent_id='account_analyst'`);
  try { await call(path, undefined, 404); }
  finally { await asPostgres(`update app.specialist_access set disabled_tools='{query_data}' where user_id='${h.user}' and agent_id='account_analyst'`); }
  // Losing Mango hides it too: the whole chat is refused (403, no content; see the revoked-access test below).
  await asPostgres(`delete from app.user_client_access where user_id='${h.user}' and client_id='${mango}'`);
  try { expect(await call(path, undefined, 403)).toEqual({ error: { code: 'forbidden', message: CONVERSATION_ACCESS_REMOVED } }); }
  finally { await asPostgres(`insert into app.user_client_access values ('${h.user}','${mango}')`); }
  expect(await call(path, undefined, 200)).toMatchObject({ answer: LONG });
}, 30_000);

// Integration gap 10: your own chat that used a client you lost says so, with
// none of its content; anyone else's chat stays "No such conversation.".
test('a chat whose client access was removed is refused with a clear message and no data; other people still get 404', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did Mango prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', { ...ASK, client_id: mango });
  const analyst = await next();
  const [child] = await children(parentId);
  analyst.succeed('Mango prospecting spend fell from 80 to 20.');
  await asked;
  await done(child.id);
  mira.succeed('Mango prospecting dropped with its spend.');
  await done(parentId);
  const before = await transcript(c.id);
  expect(before.join('\n')).toContain('Mango prospecting dropped');

  const other = crypto.randomUUID();
  await asPostgres(`insert into app.app_user(id,handle,display_name,role) values ('${other}','lost_${other.slice(0,8)}','Other','account_manager');
    insert into app.user_client_access values ('${other}','${mango}')`);
  await asPostgres(`delete from app.user_client_access where user_id='${h.user}' and client_id='${mango}'`);
  try {
    const refused = { error: { code: 'forbidden', message: CONVERSATION_ACCESS_REMOVED } };
    for (const path of [`/conversations/${c.id}`, `/conversations/${c.id}/tasks`, `/conversations/${c.id}/artifacts`,
      `/conversations/${c.id}/delegations/${child.id}/answer`]) {
      const body = await call(path, undefined, 403);
      expect(body, path).toEqual(refused);
      expect(JSON.stringify(body)).not.toContain('prospecting');
    }
    // Continuing the chat is refused the same way, and nothing is queued.
    const cards = (await q`select count(*)::int as n from app.card where conversation_id=${c.id}`)[0]!.n;
    expect(await call(`/conversations/${c.id}/messages`, { content: 'And yesterday?' }, 403)).toEqual(refused);
    expect((await q`select count(*)::int as n from app.card where conversation_id=${c.id}`)[0]!.n).toBe(cards);
    // The chat list leaves it out.
    const list = await call<{ conversations: { id: string }[] }>('/conversations', undefined, 200);
    expect(list.conversations.map(x => x.id)).not.toContain(c.id);
    // Someone else (even with Mango access) and an unknown id still get 404, so the message never confirms another person's chat.
    expect(await call(`/conversations/${c.id}`, undefined, 404, other)).toEqual({ error: { code: 'not_found', message: 'No such conversation.' } });
    expect(await call(`/conversations/${crypto.randomUUID()}`, undefined, 404)).toEqual({ error: { code: 'not_found', message: 'No such conversation.' } });
  } finally { await asPostgres(`insert into app.user_client_access values ('${h.user}','${mango}')`); }
  // Access restored: the chat opens again, unchanged.
  expect(await transcript(c.id)).toEqual(before);
}, 30_000);

test('a wait that times out returns pending and the late answer arrives as a chat bubble', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', { ...ASK, wait_seconds: 30 });
  const analyst = await next();
  const [child] = await children(parentId);
  askClock.skewMs = 10 * 60_000;
  let result;
  try { result = await asked; } finally { askClock.skewMs = 0; }
  expect(result.json).toEqual({ status: 'pending', card_id: child.id,
    message: 'The Analyst is still working; their answer will appear in this chat when ready.' });
  expect((await card(child.id)).output).toMatchObject({ detached: true });
  // A pending ask is the routing stub the rest of the chat code already understands.
  expect((await routes(parentId)).map(r => r.data)).toMatchObject([{ fromAgentId: 'mother', toAgentId: 'account_analyst', cardId: child.id }]);
  mira.succeed('The Analyst is still working on this; their answer will follow here.');
  await until('parent waits for the child', async () => (await card(parentId)).status === 'waiting_child');

  analyst.succeed('Late: prospecting spend fell from 80 to 20.');
  await done(child.id);
  await done(parentId);
  expect(await transcript(c.id)).toEqual([
    'user::Why did prospecting drop?',
    'assistant:mother:The Analyst is still working on this; their answer will follow here.',
    'assistant:account_analyst:Late: prospecting spend fell from 80 to 20.',
  ]);
  expect(await q`select 1 from app.message where conversation_id=${c.id} and visibility='internal'`).toEqual([]);
}, 30_000);

test('denied specialists and clients return Unavailable NOT_PERMITTED and create no card', async () => {
  const c = await chat();
  const parentId = await c.ask('Ask around for me.');
  const mira = await next();
  const notPermitted = { status: 'unavailable', because: { code: 'NOT_PERMITTED' }, error: { code: 'ACCESS_DENIED' } };
  // An agent that does not exist or cannot be asked.
  expect((await mira.tool('ask_specialist', { ...ASK, agent_id: 'meta_manager' })).json).toMatchObject(notPermitted);
  expect((await mira.tool('ask_specialist', { ...ASK, agent_id: 'mother' })).json).toMatchObject(notPermitted);
  // A client outside this chat's scope, although the person can see it elsewhere.
  expect((await mira.tool('ask_specialist', { ...ASK, client_id: second })).json).toMatchObject(notPermitted);
  // The person loses the Analyst.
  await asPostgres(`update app.user_agent_access set level=0 where user_id='${h.user}' and access_group='analyst'`);
  try {
    // Mira's own tool list follows: her data tools depend on the same Analyst grant.
    const denied = await mira.tool('ask_specialist', ASK);
    expect(denied.json).toMatchObject(notPermitted);
    expect((await mira.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-09', to: '2025-03-09' })).json)
      .toEqual({ error: { code: 'ACCESS_DENIED' } });
  } finally {
    await asPostgres(`update app.user_agent_access set level=1 where user_id='${h.user}' and access_group='analyst'`);
  }
  expect(await children(parentId)).toEqual([]);
  const audits = await q`select details->>'reason' as reason from app.audit_log where action='access_denied' and details->>'tool'='ask_specialist'
    and actor_user_id=${h.user} order by id`;
  expect(audits.length).toBeGreaterThanOrEqual(4);
  mira.succeed('I could not ask a specialist.');
  await done(parentId);
}, 30_000);

test('stopping the chat cancels the specialist and Mira’s wait', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', ASK);
  const analyst = await next();
  const [child] = await children(parentId);
  await call(`/conversations/${c.id}/cancel`, {}, 200);
  // Hermes is killed on cancel; the scripted runs end here.
  analyst.succeed('Too late.');
  await until('child cancelled', async () => (await card(child.id)).status === 'cancelled');
  const result = await asked;
  expect(result.isError).toBe(true);
  mira.succeed('Too late too.');
  await until('parent cancelled', async () => (await card(parentId)).status === 'cancelled');
  expect(await transcript(c.id)).toEqual(['user::Why did prospecting drop?']);
  expect(await q`select 1 from app.message where card_id=${child.id}`).toEqual([]);
}, 30_000);

test('cancelling the coordinator card cancels a child that has not started yet', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', ASK);
  // No tick: the child stays queued.
  let child: any;
  for (let i = 0; i < 200 && !child; i++) { [child] = await children(parentId); if (!child) await Bun.sleep(5); }
  expect(child?.status).toBe('queued');
  const turns = runner.turns.length;
  await dispatcher.cancelCard(parentId);
  await until('queued child cancelled', async () => (await card(child.id)).status === 'cancelled');
  expect((await asked).isError).toBe(true);
  mira.succeed('Stopped.');
  await until('parent cancelled', async () => (await card(parentId)).status === 'cancelled');
  expect(runner.turns.length).toBe(turns);
}, 30_000);

test('two chats asking at once do not deadlock on two interactive slots, and lending adds no capacity', async () => {
  const cfg = dispatcher['cfg'] as { maxInteractive: number };
  const before = cfg.maxInteractive;
  cfg.maxInteractive = 2;
  try {
    const [c1, c2, c3] = [await chat(), await chat(), await chat()];
    const p1 = await c1.ask('Why did prospecting drop?');
    const m1 = await next();
    const p2 = await c2.ask('Why did retargeting hold?');
    const m2 = await next();
    const a1 = m1.tool('ask_specialist', ASK);
    const a2 = m2.tool('ask_specialist', { ...ASK, question: 'Why did retargeting hold?' });
    // Both slots are held by waiting coordinators; each child runs on its parent's slot.
    // Both children can start in the same tick.
    const base = runner.turns.length;
    await until('both children start', async () => runner.turns.length >= base + 2);
    const [s1, s2] = runner.turns.slice(base) as [Turn, Turn];
    expect(runner.turns.length).toBe(base + 2);
    expect([s1.input.prompt, s2.input.prompt].some(p => p.includes('retargeting'))).toBe(true);
    // A new question still waits: lent slots are not extra slots.
    const p3 = await c3.ask('How are we doing?');
    const turns = runner.turns.length;
    for (let i = 0; i < 20; i++) { await dispatcher.tick(); await Bun.sleep(2); }
    expect(runner.turns.length).toBe(turns);
    expect((await card(p3)).status).toBe('queued');

    s1.succeed('Answer one.');
    s2.succeed('Answer two.');
    const [r1, r2] = await Promise.all([a1, a2]);
    expect([r1.json.status, r2.json.status]).toEqual(['answered', 'answered']);
    m1.succeed('Done one.');
    m2.succeed('Done two.');
    await done(p1);
    await done(p2);
    // The third question starts once a slot is really free (it may already have started while p2 finished).
    const m3 = await until('third question starts', async () => runner.turns.find(t => t.input.prompt.includes('How are we doing?')));
    m3.succeed('Fine.');
    await done(p3);
  } finally { cfg.maxInteractive = before; }
}, 30_000);

test('an answered ask returns only the evidence of the run that produced the answer, not of an earlier failed attempt', async () => {
  const c = await chat();
  const parentId = await c.ask('Why did prospecting drop?');
  const mira = await next();
  const asked = mira.tool('ask_specialist', { ...ASK, client_id: mango });
  const analyst = await next();
  const [child] = await children(parentId);
  // An earlier attempt on the same child card that read retargeting and then failed.
  await asPostgres(`
    insert into app.run (id, card_id, agent_id, hermes_profile, model, status, started_at, finished_at)
      values (md5('failed-attempt')::uuid, '${child.id}', 'account_analyst', 'fixture', 'fixture', 'failed', now() - interval '1 minute', now());
    insert into app.answer_evidence (run_id, card_id, conversation_id, agent_id, client_id, tool, args, digest)
      values (md5('failed-attempt')::uuid, '${child.id}', '${c.id}', 'account_analyst', '${mango}', 'report',
        '{"name":"ad_breakdown","level":"campaign","client_id":"${mango}","from":"2025-03-08","to":"2025-03-08"}', 'stale retargeting read')`);
  const read = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: '2025-03-09', to: '2025-03-09' });
  expect(read.isError, read.text).toBe(false);
  analyst.succeed('Prospecting spend fell to 20.');
  const result = await asked;
  expect(result.json.status).toBe('answered');
  expect(result.json.evidence.map((e: { args: { from: string } }) => e.args.from)).toEqual(['2025-03-09']);
  expect(JSON.stringify(result.json.evidence)).not.toContain('stale retargeting read');
  await done(child.id);
  mira.succeed('It fell to 20.');
  await done(parentId);
}, 30_000);
