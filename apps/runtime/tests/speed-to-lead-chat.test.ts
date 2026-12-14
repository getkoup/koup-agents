import { beforeAll, describe, expect, test } from 'bun:test';
import { followupContext } from '../src/clarification';
import { buildSystemPrompt } from '../src/prompt/assemble';
import { REPORT_REFERENCES_PREFIX } from '../src/prompt/turn-context';
import { promptInput, turnSeen } from './prompt-input';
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
    // W4: the human-figure wording (prompt.ts:95-100) is knowledge now; the turn carries the reference only.
    const prompt = turnSeen(context);
    expect(prompt).toContain(REPORT_REFERENCES_PREFIX + JSON.stringify(context.recentReports));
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

// W4: the speed-to-lead guidance of prompt.ts:95-100 moved to agency knowledge
// (plan 7.5; W5 seeds it). No user wording may change the instructions.
describe('speed-to-lead prompt guidance', () => {
  const sys = async (id: string, text: string, role: 'coordinator' | 'specialist' = 'specialist') =>
    (await buildSystemPrompt(q,{...promptInput({agent:{id,name:id},role}),input:{text}})).text;

  test('Mira\'s instructions do not depend on the question', async () => {
    const plain = await sys('mother','How fast did we follow up with Mango’s leads yesterday?','coordinator');
    expect(plain).not.toContain('speed_to_lead');
    expect(plain).toBe(await sys('mother','What is 2 + 2?','coordinator'));
  });

  test('the Analyst is pointed at the named reports and the knowledge store, not at contacts or messages', async () => {
    const p = await sys('account_analyst','How many were actual staff?');
    expect(p).toContain('Prefer the named reports (see describe_data).');
    expect(p).toContain('search_knowledge');
    expect(p).toBe(await sys('account_analyst','What is 2 + 2?'));
  });
});
