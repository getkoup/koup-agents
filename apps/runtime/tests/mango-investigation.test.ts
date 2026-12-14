import { expect, test } from 'bun:test';
import { KNOWLEDGE_POINTER } from '../src/prompt/assemble';
import type { BookingStatus, CalculationRule, NamedCalculation, RulePreview } from '@koup-agents/contracts';
import { CONVERSATION_ACCESS_REMOVED, HIDDEN_ANSWER_TEXT } from '@koup-agents/contracts';
import { evidenceIn, mango, mangoHarness, prefillOf, second } from './mango-harness';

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
const { runner, dispatcher, q, asPostgres, call, next, card, done, chat, askPending } = h;
/** Mira's reply when the Analyst is still working; the Analyst's answer follows in the chat. */
const ASKING = 'Asking the Analyst; the answer will follow here.';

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
  expect(mira.seen).toContain(`- Active client: Mango Hand Car Wash (id ${mango}, timezone `);
  const { routed, specialist: analyst } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango,
    question: `${QUESTION} Use 9–11 December 2026 on America/Denver against the preceding period.` });
  mira.succeed(ASKING);

  const childId = routed.json.card_id as string;
  expect(analyst.input.profile).toBe('fixture-account_analyst');
  expect(await card(childId)).toMatchObject({ parent_card_id: parentId, root_card_id: parentId, client_id: mango, client_scope: [mango] });
  expect(analyst.seen).toContain('9–11 December 2026 on America/Denver');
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
  expect(answers).toEqual([{ agent_id: 'mother', content: ASKING }, { agent_id: 'account_analyst', content: PRIOR_ANSWER }]);
  return { ...c, mira, analyst, reportNumber: Number(started!.seq) };
}

/** The footer line the MCP evidence hook's record of the Analyst's comparison becomes in the next prefill. */
const COMPARISON = '[evidence] report booking_counts {client:"Mango Hand Car Wash", from:"2026-12-09", to:"2026-12-11", '
  + 'timezone:"America/Denver", compare:{"to":"2026-12-08","from":"2026-12-06"}} → ';
/** A later run sees the earlier investigation: the question, both answers and the comparison's evidence. */
function expectInvestigation(turn: Parameters<typeof prefillOf>[0]) {
  const text = prefillOf(turn);
  for (const part of [QUESTION, ASKING, PRIOR_ANSWER]) expect(text).toContain(part);
  const lines = evidenceIn(turn);
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every(l => l.startsWith(COMPARISON))).toBe(true);
}

/**
 * An Owner publishes a client workflow through the real rules API (a member is refused). The rule reaches
 * L3 for every Mango turn of Mira and the Analyst; the model applies it by its "applies when", so the test
 * returns the exact L3 lines and removes the rule afterwards.
 */
async function publishWorkflow(phrase: string) {
  const owner = crypto.randomUUID();
  await asPostgres(`insert into app.app_user(id,handle,display_name,role,can_kill_switch)
    values ('${owner}','owner_${owner.slice(0,8)}','Owner','owner',true);
    insert into app.user_client_access values ('${owner}','${mango}')`);
  const instructions = '1. Compare bookings with the previous period.\n2. Check cancellations.\n3. Suggest one action.';
  const key = 'workflow.' + phrase.replace(/ /g, '_');
  const appliesWhen = `When the user asks: "${phrase}" or something with the same meaning`;
  const rule = { rule_key: key, client_id: mango, kind: 'workflow', title: phrase, applies_when: appliesWhen, instruction: instructions };
  await call('/rules', rule, 403); // A member cannot publish a workflow.
  await call('/rules', rule, 200, owner);
  return {
    head: `- ${phrase} [${key}, workflow, this client]. Applies when: ${appliesWhen}`,
    steps: '  ' + instructions.replace(/\n/g, '\n  '),
    remove: () => asPostgres(`delete from app.business_rule_revision where rule_key='${key}'`),
  };
}

// W5 moved workflows into business rules: a published workflow is an L3 rule for its client, shown with its
// "applies when" on every turn (Mira and the routed Analyst), never pasted in as forced steps for one question.
test('a published workflow reaches the routed Analyst and the next question sees the conversation, not a forced workflow', async () => {
  const workflow = await publishWorkflow('do daily analysis');
  try {
    // The chat already has a different report.
    const prior = await investigate();
    // Chat never stores a model session.
    expect(await q`select from app.agent_session where conversation_id=${prior.id}`).toHaveLength(0);
    // Real ask_specialist call. The brief in investigate() does not contain the trigger.
    const c = await investigate('Do daily analysis!', prior);
    expect(c.reportNumber).not.toBe(prior.reportNumber);
    for (const turn of [c.mira, c.analyst]) {
      const rules = turn.seen.slice(turn.seen.indexOf('<business_rules>'), turn.seen.indexOf('</business_rules>'));
      expect(rules).toContain(workflow.head + '\n' + workflow.steps);
      expect(turn.input.resumeSessionId).toBeNull();
    }
    const follow = await campaignFollowup(c);
    expect(follow.map(t => t.input.resumeSessionId)).toEqual([null, null]);
    for (const turn of follow) {
      // The rule is still offered by its "applies when"; nothing tells the model this question triggered it.
      expect(turn.seen).toContain(workflow.head);
      expect(turn.seen).not.toContain('Owner workflow for this exact question');
      expect(turn.seen).not.toContain('<owner_workflow_steps>');
      expect(turn.seen).not.toContain(PRIOR_ANSWER);
    }
    expect(prefillOf(follow[0]!)).toContain('Do daily analysis!');
  } finally { await workflow.remove(); }
}, 30_000);

test('Stop during a workflow cannot revive the older report session or promote the late answer', async () => {
  const workflow = await publishWorkflow('prepare my update');
  try {
    const c = await investigate();
    const stopped = await c.ask('Prepare my update');
    const running = await next();
    expect(running.seen).toContain(workflow.head + '\n' + workflow.steps);
    const queued = await c.ask('Which campaigns?');
    await call('/conversations/' + c.id + '/cancel', {}, 200);
    const waiting = next();
    running.succeed('Late workflow answer');
    const follow = await waiting;
    follow.succeed('Which period do you mean?');
    await done(queued);
    expect((await card(stopped)).status).toBe('cancelled');
    expect(follow.input.resumeSessionId).toBeNull();
    // The stopped workflow's late answer never reaches the next run, in the prompt or the prefill.
    expect(follow.seen).not.toContain('Late workflow answer');
    expect(prefillOf(follow)).not.toContain('Late workflow answer');
    expectInvestigation(follow);
    expect(follow.seen).not.toContain('Owner workflow for this exact question');
    // The clarification behaviour now comes from the seeded coordinator prompt (0020, plan 7.3).
    expect(follow.seen).toContain("If you can't tell which client or period the user means and the conversation doesn't settle it, ask one short question.");
  } finally { await workflow.remove(); }
}, 30_000);

test('evidence follow-up: Mira sees the routed Analyst answer with its evidence and rereads with the same clock', async () => {
  const c = await investigate();
  const id = await c.ask('Agent, how sure are you about where the data came from?');
  const mira = await next();
  expect(await card(id)).toMatchObject({ agent_id: 'mother', client_id: mango, client_scope: [mango] });
  expectInvestigation(mira);
  // Provenance guidance moved to the knowledge store (plan 7.5 K8); L4 points the agent at it.
  expect(mira.seen).toContain(KNOWLEDGE_POINTER);
  // The earlier answer arrives as prefill, never pasted into the prompt.
  expect(mira.seen).not.toMatch(PRIOR_FIGURE);
  expect(mira.seen).not.toContain('Campaign Zeta');
  expect(mira.seen).not.toContain(ASKING);
  // A fresh, granted single-window read with the carried client, dates and zone.
  const fresh = await mira.tool('booking_counts', { client_id: mango, ...PERIOD });
  expect(fresh.json).toMatchObject({ ...PERIOD, totals: { created: 3, cancelled: 1, remaining: 2 } });
  // The comparison stays with the Analyst.
  expect((await mira.tool('booking_counts', { client_id: mango, ...PERIOD, compare: 'previous_period' })).json)
    .toEqual({ error: { code: 'INVALID' } });
  mira.succeed('GHL booking_counts for Mango, 9–11 Dec on America/Denver.');
  await done(id);
  expect(mira.input.resumeSessionId).toBeNull();
}, 30_000);

async function campaignFollowup(c: Awaited<ReturnType<typeof investigate>>) {
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expectInvestigation(mira);
  const { routed, specialist: analyst } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango,
    question: `Which campaigns? reportNumber ${c.reportNumber}, same client, dates and America/Denver clock.` });
  mira.succeed('Asking the Analyst about campaigns.');

  const childId = routed.json.card_id as string;
  expect(await card(childId)).toMatchObject({ root_card_id: id, client_id: mango, client_scope: [mango] });
  // The routed specialist gets the same checked evidence from the database, not from Mira's text.
  expectInvestigation(analyst);
  expect(prefillOf(analyst)).toContain('Which campaigns?');
  expect(analyst.seen).not.toMatch(PRIOR_FIGURE);
  // The ad_breakdown clock wording moved to knowledge (plan 7.5 K9); the seeded Analyst prompt names the report.
  expect(analyst.seen).toContain('For a breakdown by campaign, ad set or ad use report ad_breakdown at that level');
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
  expect(follow.map(t => t.input.resumeSessionId)).toEqual([null, null]);
}, 30_000);

test('revoking the Analyst report grant hides the earlier answer and its evidence', async () => {
  const c = await investigate();
  await asPostgres(`update app.specialist_access set disabled_tools='{query_data,report}' where user_id='${h.user}'`);
  try {
    const id = await c.ask('Which campaigns?');
    const mira = await next();
    expect(await card(id)).toMatchObject({ client_id: mango });
    expect(evidenceIn(mira)).toEqual([]);
    expect(prefillOf(mira)).not.toContain(PRIOR_ANSWER);
    expect(prefillOf(mira)).toContain(HIDDEN_ANSWER_TEXT);
    expect(mira.seen).not.toContain('If the user asks how sure you are');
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
      // The person's own chat: refused with the access-removed message and no content (integration gap 10).
      expect(await call(`/conversations/${c.id}/messages`, { content: 'Which campaigns?', ...body }, 403))
        .toEqual({ error: { code: 'forbidden', message: CONVERSATION_ACCESS_REMOVED } });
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
  // Control: the same chat with access restored shows the investigation again.
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expectInvestigation(mira);
  mira.succeed('Asking the Analyst about campaigns.');
  await done(id);
}, 30_000);

test('signed approval changes a fresh Analyst read for one client without changing a saved report', async () => {
  const owner = crypto.randomUUID(), name = 'cost per booking';
  const period = { from:'2025-02-17', to:'2025-02-23' };
  const both: BookingStatus[] = ['confirmed', 'showed'];
  // A small aggregate control, independent of the Owner's built-in preview.
  // Each campaign has only one day of spend. Every appointment has its own contact.
  await asPostgres(`
    insert into app.app_user(id,handle,display_name,role,can_kill_switch)
      values ('${owner}','calc_owner','Calculation Owner','owner',true);
    insert into app.user_client_access values ('${owner}','${mango}'),('${owner}','${second}');
    insert into src.agency_integration_mapping(id,client_id,provider)
      values (md5('second ghl')::uuid,'${second}','ghl');
    insert into src.agency_campaign(id,source_account_id,name)
      values (md5('a camp')::uuid,md5('meta')::uuid,'A'),(md5('b camp')::uuid,md5('other')::uuid,'B');
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,date,spend,currency)
      select source_account_id,id,'2025-02-17',case name when 'A' then 240 else 90 end,'USD' from src.agency_campaign
      where id in (md5('a camp')::uuid,md5('b camp')::uuid);
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted)
      select md5('visit'||n)::uuid,md5('contact'||n)::uuid,md5(case when n<=4 then 'ghl' else 'second ghl' end)::uuid,
        case when n in (3,4,7) then 'showed' else 'confirmed' end::src.agency_appointment_status,'2025-02-17 17:00Z',false from generate_series(1,7) n;
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id)
      select m.client_id,a.id,a.contact_id,'meta','exact',md5(case when m.client_id='${mango}' then 'a camp' else 'b camp' end)::uuid
      from src.agency_ghl_appointment a join src.agency_integration_mapping m on m.id=a.integration_mapping_id
      where a.provider_created_at='2025-02-17 17:00Z';
  `);
  const key = 'calc.cost_per_booking';
  async function approve(clientId: string | null, rule: CalculationRule, expected: number, baseVersion?: number) {
    const p = await call<{preview:RulePreview}>('/rules/preview',
      {client_id:clientId ?? mango, params:rule, ...period, rule_key:key}, 200, owner);
    expect(p.preview.synthetic).toBe(true);
    expect(p.preview.after.result?.value).toBe(expected);
    const body = { rule_key:key, client_id:clientId, kind:'calculation', title:name, applies_when:`Only when the user names "${name}"`,
      params:rule, ...(baseVersion ? {base_version:baseVersion} : {}) };
    await call('/rules/preview',{client_id:mango, params:rule, ...period},403); // Only the Owner previews calculations.
    await call('/rules',body,403); // The member cannot approve a calculation.
    await call('/rules',body,200,owner);
  }
  const analyst = async (clientId:string, question:string) => {
    const c = await chat();
    const id = await c.ask(question, {clientId, agentId:'account_analyst'});
    const turn = await next();
    expect(turn.input.profile).toBe('fixture-account_analyst');
    return { c, turn, async finish(text:string) {
      turn.succeed(text);
      await done(id);
      const [answer] = await q`select id from app.message where role='assistant' and card_id=${id}`;
      return answer!.id as string;
    } };
  };
  const official = await analyst(mango, 'Save the official campaign totals for February 17–23');
  const original = await official.turn.tool('report',{name:'ad_breakdown',client_id:mango,level:'campaign',statuses:both,...period});
  expect(original.json.totals).toMatchObject({bookings:4,spend:240,cac:60});
  const messageId = await official.finish('Campaign cost per booking $' + original.json.totals.cac);
  const savedPath = '/conversations/'+official.c.id+'/artifacts';
  const saved = await call<{views:{pinned:boolean}[]}>(savedPath,{messageId,pin:true},200);
  expect(saved.views[0]?.pinned).toBe(true);
  const snapshot = async (id:string) => (await call<{messages:unknown[]}>('/conversations/'+id,undefined,200)).messages;
  const prior = await snapshot(official.c.id);

  await approve(null,{metric:'cost_per_booking',statuses:both},30);
  async function read(client_id:string, source:'agency' | 'client', version:number, value:number, mixed=false) {
    const a = await analyst(client_id,'Show our approved cost per booking for February 17–23');
    const visible = await a.turn.tool('describe_data',{client_id});
    const r = visible.json.calculations.find((v:Pick<NamedCalculation, 'name'>) => v.name === name);
    expect(r).toEqual({name,source,version});
    const request = {name:'calculation',client_id,...period,calculation_name:r.name,
      calculation_source:r.source,calculation_version:r.version};
    // A still-authorized official report in the same answer must not
    // let an obsolete calculation back in via a saved model session.
    if (mixed) expect((await a.turn.tool('report',{name:'ad_breakdown',client_id,level:'campaign',...period})).isError).toBe(false);
    const result = await a.turn.tool('report',request);
    expect(result.json).toMatchObject({status:'ready',value,calculation:{...r,metric:'cost_per_booking'},
      filters:{statuses:source==='client' ? ['confirmed'] : both}, timezone:'America/New_York',
      inputs:client_id===second ? {spend:90,bookings:3} : {spend:240,bookings:240/value}});
    if (source==='client') {
      expect((await a.turn.tool('report',{...request,calculation_source:'agency'})).json.error.code).toBe('INVALID');
      expect((await a.turn.tool('report',{...request,client_id:second})).json.error.code).toBe('NOT_FOUND');
    }
    await a.finish(name+' '+source+' v'+version+' was $'+result.json.value);
    return a.c;
  }
  const originalChat = await read(mango,'agency',1,60,true);
  const originalAnswer = await snapshot(originalChat.id);
  expect(originalAnswer).toContainEqual(expect.objectContaining({content:'cost per booking agency v1 was $60'}));
  await read(second,'agency',1,30);
  await approve(mango,{metric:'cost_per_booking',statuses:['confirmed']},60);
  await read(mango,'client',1,120);
  await read(second,'agency',1,30);
  expect(await snapshot(originalChat.id)).toEqual(originalAnswer);
  await call('/conversations/'+originalChat.id,undefined,404,owner);
  const same = await originalChat.ask('Explain that.',{clientId:mango,agentId:'account_analyst'});
  const changed = await next();
  // The answer used a calculation version that no longer applies: the whole turn is hidden.
  expect(evidenceIn(changed)).toEqual([]);
  expect(prefillOf(changed)).not.toContain('$60');
  expect(prefillOf(changed)).toContain(HIDDEN_ANSWER_TEXT);
  expect(changed.input.resumeSessionId).toBeNull();
  expect(changed.seen).not.toContain('$60');
  changed.succeed('The calculation changed. Would you like a new read?');
  await done(same);
  // Removing the client override ("Use the agency default again") puts
  // Mango back on the agency calculation, as the old {kind:'remove'} did.
  await call('/rules/'+key+'/inherit',{client_id:mango, base_version:1},403);
  await call('/rules/'+key+'/inherit',{client_id:mango, base_version:1},200,owner);
  await read(mango,'agency',1,60);
  await read(second,'agency',1,30);
  // Restoring the override makes it the client's definition again, as a new version.
  await call('/rules/'+key+'/restore',{client_id:mango, version:1},403);
  await call('/rules/'+key+'/restore',{client_id:mango, version:1},200,owner);
  await read(mango,'client',3,120);
  // Turning the rule off for Mango switches the calculation off for that
  // client only (neither the agency nor the client version applies).
  await call('/rules/'+key+'/retire',{client_id:mango, base_version:3},403);
  await call('/rules/'+key+'/retire',{client_id:mango, base_version:3},200,owner);
  const hidden = await analyst(mango,'Which calculations are approved?');
  const listed = (await hidden.turn.tool('describe_data',{client_id:mango})).json.calculations ?? [];
  expect(listed.some((v:Pick<NamedCalculation, 'name'>) => v.name === name)).toBe(false);
  await hidden.finish('None.');
  await read(second,'agency',1,30);
  await call('/rules/'+key+'/restore',{client_id:mango, version:3},200,owner);
  await read(mango,'client',5,120);

  // Opening a saved answer uses its original report references. It never
  // dispatches a replacement run or changes the result under the new rule.
  const turns = runner.turns.length;
  expect(await call(savedPath+'?messageId='+messageId,undefined,200)).toEqual(saved);
  expect(await snapshot(official.c.id)).toEqual(prior);
  expect(runner.turns).toHaveLength(turns);
  await call(savedPath,undefined,404,owner);
}, 30_000);
