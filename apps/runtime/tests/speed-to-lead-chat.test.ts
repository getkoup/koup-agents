import { beforeAll, describe, expect, test } from 'bun:test';
import { buildSystemPrompt } from '../src/prompt/assemble';
import { promptInput, turnSeen } from './prompt-input';
import type { Row } from '../src/util';
import { evidence, HIDDEN_ANSWER_TEXT, packText } from './pack-helpers';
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

// Chat runs no longer resume a session or re-resolve report references from the
// question's wording (W2). The next run gets the access-checked conversation with an
// evidence footer under each answer, rechecked on every run.
const pack = (card:Row, agent?:string) => packText(q,card,agent);
const ANSWER = '8 of 10 contacts';
const FOOTER = '[evidence] report speed_to_lead {client:"Mango Hand Car Wash", from:"2026-12-12", to:"2026-12-12"';

async function speedAnswer() {
  const chat = await conversation();
  const first = await ask(chat,'How fast did we follow up with Mango’s leads yesterday?');
  const analyst = await route(first);
  await answer(first,'Checking with Analyst');
  const run = await answer(analyst,'Synced outbound activity appeared for 8 of 10 contacts, with a median of 4 minutes.');
  await tool(run,speed,yesterday);
  await evidence(q,run,'report',speed,yesterday,'contacts: 10, contacted: 8, median_minutes: 4');
  return {chat};
}

test('“How many were actual staff?” gets the speed answer and its evidence for Mira and the routed Analyst', async () => {
  const {chat} = await speedAnswer();
  const followup = await ask(chat,'How many were actual staff?');
  const analyst = await route(followup);
  for (const card of [followup,analyst]) {
    const text = await pack(card);
    expect(text).toContain(ANSWER);
    expect(text).toContain(FOOTER);
    expect(text).toContain('→ contacts: 10, contacted: 8, median_minutes: 4');
  }
  // Mira's pack ends before the current question, which goes on stdin. The routed Analyst sees it.
  expect(await pack(followup)).not.toContain('How many were actual staff?');
  expect(await pack(analyst)).toContain('How many were actual staff?');
  // Other people, clients and conversations never inherit it.
  expect(await pack({...followup,acting_user_id:other})).toBe('');
  const elsewhere = await pack(await route(followup,second));
  expect(elsewhere).not.toContain(ANSWER);
  expect(elsewhere).not.toContain('[evidence]');
  expect(elsewhere).toContain(HIDDEN_ANSWER_TEXT);
  expect(await pack({...followup,conversation_id:await conversation()})).toBe('');
});

test('the earlier answer is rechecked for report, route, source and client access each time', async () => {
  const {chat} = await speedAnswer();
  const followup = await ask(chat,'How many were actual staff?');
  const analyst = await route(followup);
  const visible = async (card:Row) => {
    const text = await pack(card);
    if (text.includes(ANSWER) !== text.includes(FOOTER)) throw new Error('answer and evidence must be shown or hidden together');
    return text.includes(ANSWER);
  };
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data,describe_data}')`;
    for (const card of [followup,analyst]) expect(await visible(card)).toBe(true);
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    for (const card of [followup,analyst]) expect(await visible(card)).toBe(false);
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    expect(await visible(followup)).toBe(false);
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    for (const card of [followup,analyst]) expect(await visible(card)).toBe(false);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    // Meta is not a source of this report.
    await q`update app.source_connection set enabled=false where platform='meta'`;
    for (const card of [followup,analyst]) expect(await visible(card)).toBe(true);
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    for (const card of [followup,analyst]) {
      expect(await visible(card)).toBe(false);
      // The whole chat is no longer visible, so nothing of it, not even the client name, is passed on.
      expect(await pack(card)).not.toContain('Mango Hand Car Wash');
    }
  } finally {
    await q`update app.source_connection set enabled=true where platform in ('ghl','meta')`;
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
  }
  expect(await visible(followup)).toBe(true);
});

// W4: the speed-to-lead guidance of prompt.ts:95-100 moved to agency knowledge
// (plan 7.5; W5 seeds it). No user wording may change the instructions.
describe('speed-to-lead prompt guidance', () => {
  const sys = async (id: string, text: string, role: 'coordinator' | 'specialist' = 'specialist') =>
    (await buildSystemPrompt(q,{...promptInput({agent:{id,name:id},role}),input:{text}})).text;

  test('Mira\'s instructions do not depend on the question', async () => {
    const plain = await sys('mother','How fast did we follow up with Mango’s leads yesterday?','coordinator');
    // The guidance itself lives in knowledge. The only mention left is the seeded daily-review
    // sales threshold rule (W5, 0021), which L3 shows by its "applies when", whatever the question.
    expect(plain.replace(/<business_rules>[\s\S]*<\/business_rules>/, '')).not.toContain('speed_to_lead');
    expect(plain).not.toContain('human.contacted');
    expect(plain).toBe(await sys('mother','What is 2 + 2?','coordinator'));
  });

  test('the Analyst is pointed at the named reports and the knowledge store, not at contacts or messages', async () => {
    const p = await sys('account_analyst','How many were actual staff?');
    expect(p).toContain('Prefer the named reports (see describe_data).');
    expect(p).toContain('search_knowledge');
    expect(p).toBe(await sys('account_analyst','What is 2 + 2?'));
  });
});
