import { beforeAll, describe, expect, test } from 'bun:test';
import { followupContext } from '../src/clarification';
import { buildPrompt, type PromptCtx } from '../src/prompt';
import type { Row } from '../src/util';
import { reportFixture } from './report-fixture';

// Offline only: in-memory PGlite with the real schema and grants, synthetic report events.
const { q, user, other, client, second } = reportFixture();
const yesterday = {from:'2026-12-12',to:'2026-12-12'};
const speed = {name:'speed_to_lead',client_id:client,...yesterday};

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','resolve_client'),('mother','route_to_agent'),
    ('account_analyst','resolve_client'),('account_analyst','handoff')`;
  await q`update app.client_roster set name='Mango Hand Car Wash' where client_id=${client}`;
});

let tick = Date.UTC(2026, 11, 13);
const nextTime = () => new Date(tick++);

async function conversation() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},'Chat')`;
  return id;
}

async function ask(chat:string, text:string, scope=[client]) {
  const message = crypto.randomUUID();
  const sent = nextTime();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${user},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question','mother','Fixture','user',${user},${scope.length===1 ? scope[0]! : null},${scope}::uuid[],
      ${chat},${JSON.stringify({messageId:message,text})}::jsonb,true,${sent}) returning *`;
  return card!;
}

async function route(parent:Row, selected=client) {
  const input = {messageId:parent.input.messageId,intent:'ask',text:'Check follow-up speed'};
  const [card] = await q`select app_private.spawn_card(${parent.id},'account_analyst','question',
    ${selected},'Check details',${JSON.stringify(input)}::jsonb,'user',${[selected]}::uuid[],true,
    ${parent.conversation_id},null,'agent','mother') as id`;
  return (await q`select * from app.card where id=${card!.id}`)[0]!;
}

async function answer(card:Row, reply:string) {
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${run},${card.id},${card.agent_id},'fixture','fixture','succeeded',${nextTime()})`;
  await q`update app.card set status='done' where id=${card.id}`;
  await q`insert into app.message(conversation_id,role,agent_id,run_id,card_id,content,created_at)
    values (${card.conversation_id},'assistant',${card.agent_id},${run},${card.id},${reply},${nextTime()})`;
  return run;
}

async function tool(run:string, input:object, reportPeriod:object, name='report') {
  const toolCallId = crypto.randomUUID();
  const [start] = await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select r.id,c.id,c.conversation_id,'tool.started',${JSON.stringify({name,input,toolCallId})}::jsonb
    from app.run r join app.card c on c.id=r.card_id where r.id=${run} returning seq`;
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select run_id,card_id,conversation_id,'tool.completed',${JSON.stringify({name,toolCallId,isError:false,reportPeriod})}::jsonb
    from app.run_event where seq=${start!.seq}`;
  return Number(start!.seq);
}

const refs = async (card:Row) => (await followupContext(q,card)).recentReports ?? [];

// Ask a message, check its context, then remove it so the next one still follows the report.
async function probe(chat:string, text:string) {
  const card = await ask(chat,text);
  try { return await refs(card); }
  finally {
    await q`delete from app.card where id=${card.id}`;
    await q`delete from app.message where id=${card.input.messageId}`;
  }
}

async function speedAnswer() {
  const chat = await conversation();
  const first = await ask(chat,'How fast did we follow up with Mango’s leads yesterday?');
  const analyst = await route(first);
  await answer(first,'Checking with Analyst');
  const run = await answer(analyst,'Synced outbound activity appeared for 8 of 10 contacts, with a median of 4 minutes.');
  const reportNumber = await tool(run,speed,yesterday);
  return {chat, expected:[{...speed,reportNumber}]};
}

test('“How many were actual staff?” carries the validated speed_to_lead client and UTC day to Mira and the Analyst', async () => {
  const {chat, expected} = await speedAnswer();
  for (const text of ['Actual staff only','How many were by automation?','How many were never contacted?','Real humans?'])
    expect(await probe(chat,text)).toEqual(expected);
  const followup = await ask(chat,'How many were actual staff?');
  const analyst = await route(followup);
  for (const card of [followup,analyst]) {
    const context = await followupContext(q,card);
    expect(context.recentReports).toEqual(expected);
    const prompt = buildPrompt(card,{...context,replyMode:'chat',actingName:'Member',actingRole:'account_manager',
      clientName:'Mango',clientOrdinal:1,dataAsOf:yesterday.to});
    expect(prompt).toContain('use human.contacted, the number of contacts with at least one staff-linked outbound activity');
    expect(prompt).toContain('Never count employees or messages');
    expect(prompt).toContain('State the exclusions and UTC search cutoff');
    expect(prompt).toContain('Coverage and sync are unknown');
    expect(prompt).toContain('no eligible contacts and no measurable performance');
    expect(prompt).not.toContain('8 of 10 contacts');
  }
  // Other people, clients and conversations never inherit it.
  expect(await refs({...followup,acting_user_id:other})).toEqual([]);
  expect(await refs(await route(followup,second))).toEqual([]);
  expect(await refs({...followup,conversation_id:await conversation()})).toEqual([]);
});

test('everyday and nearby unrelated questions after a speed answer consult no business evidence', async () => {
  const {chat} = await speedAnswer();
  for (const text of ['Thanks!','What is 2 + 2?','How many staff should we hire for a second location?',
    'What does automation mean?','Are humans better than bots at sales?','Write a staff rota for Saturday'])
    expect(await probe(chat,text)).toEqual([]);
});

test('the staff modifier carries nothing after a different report', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings yesterday?');
  const run = await answer(first,'Mango created 6 bookings yesterday.');
  await tool(run,{client_id:client},{...yesterday,timezone:'America/Denver'},'booking_counts');
  expect(await probe(chat,'How many were actual staff?')).toEqual([]);
  // An explicit reference still follows the existing rule.
  expect((await probe(chat,'How many of those were cancelled?')).map(r => r.name)).toEqual(['booking_counts']);
});

test('the follow-up rechecks report, route, source and client access each time', async () => {
  const {chat, expected} = await speedAnswer();
  const followup = await ask(chat,'How many were actual staff?');
  const analyst = await route(followup);
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data,describe_data}')`;
    for (const card of [followup,analyst]) expect(await refs(card)).toEqual(expected);
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    for (const card of [followup,analyst]) expect(await refs(card)).toEqual([]);
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    expect(await refs(followup)).toEqual([]);
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    for (const card of [followup,analyst]) expect(await refs(card)).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    // Meta is not a source of this report.
    await q`update app.source_connection set enabled=false where platform='meta'`;
    for (const card of [followup,analyst]) expect(await refs(card)).toEqual(expected);
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    for (const card of [followup,analyst]) expect(await refs(card)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform in ('ghl','meta')`;
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
  }
  expect(await refs(followup)).toEqual(expected);
});

describe('speed-to-lead prompt guidance', () => {
  const ctx: PromptCtx = {actingName:'Member',actingRole:'account_manager',clientName:'Mango',clientOrdinal:1,dataAsOf:'2026-12-12'};
  const card = (over: Record<string, unknown> = {}) =>
    ({id:'c1',kind:'question',origin:'user',agent_id:'mother',client_id:client,input:{text:'How many were actual staff?'},...over});
  const instructions = (prompt: string) => prompt.slice(0, prompt.lastIndexOf('\n---\n'));
  const GUIDE = 'report speed_to_lead with the client and explicit from/to';
  const reference = [{...speed,reportNumber:7}];

  test('Mira gets it only after a verified speed_to_lead reference and routes the fresh read', () => {
    const plain = instructions(buildPrompt(card({input:{text:'How fast did we follow up with Mango’s leads yesterday?'}}),ctx));
    expect(plain).not.toContain('speed_to_lead');
    expect(plain).toBe(instructions(buildPrompt(card({input:{text:'What is 2 + 2?'}}),ctx)));
    const booking = instructions(buildPrompt(card(),{...ctx,recentReports:[{name:'booking_counts',client_id:client,...yesterday,reportNumber:3}]}));
    expect(booking).not.toContain(GUIDE);
    const followup = instructions(buildPrompt(card(),{...ctx,replyMode:'chat',recentReports:reference}));
    expect(followup.split(GUIDE).length - 1).toBe(1);
    expect(followup).toContain('ask account_analyst for report speed_to_lead');
    expect(followup).toContain(JSON.stringify(reference));
  });

  test('the Analyst gets one copy, separating any outbound activity from the staff proxy', () => {
    for (const p of [
      instructions(buildPrompt(card({agent_id:'account_analyst'}),ctx)),
      instructions(buildPrompt(card({agent_id:'account_analyst'}),{...ctx,replyMode:'chat',recentReports:reference})),
      instructions(buildPrompt(card({agent_id:'account_analyst',kind:'handoff',origin:'handoff',input:{brief:'Speed'}}),{...ctx,replyMode:'chat'})),
    ]) {
      expect(p.split(GUIDE).length - 1).toBe(1);
      const start = p.indexOf(GUIDE);
      const block = p.slice(start, p.indexOf('read fresh with current access', start));
      expect(block).toContain('UTC creation day, so label yesterday as that UTC date');
      expect(block).toContain('any synced outbound activity, automation included');
      expect(block).toContain('timing proxy requires outbound source app and a non-null sender. It cannot prove a person sent it');
      expect(block).toContain('query bounds only');
      expect(block).toContain('no outgoing activity observed in that window');
      expect(block).toContain('Never say a lead was never contacted, received or read a message, or that timing caused a booking change');
      expect(block).toContain('Never read individual contacts or messages');
      expect(block).not.toMatch(/record_list|query_data|describe_data/);
    }
  });

  test('scheduled and other specialist cards are unchanged', () => {
    const system = instructions(buildPrompt(card({agent_id:'account_analyst',origin:'daily'}),{...ctx,actingRole:'system',actingName:'Scheduler'}));
    expect(system).not.toContain(GUIDE);
    const meta = instructions(buildPrompt(card({agent_id:'meta_manager'}),{...ctx,replyMode:'chat',recentReports:reference}));
    expect(meta).not.toContain(GUIDE);
    for (const agent_id of ['mother','account_analyst']) {
      expect(instructions(buildPrompt(card({agent_id}),{...ctx,replyMode:'artifact',recentReports:reference}))).not.toContain(GUIDE);
    }
  });
});
