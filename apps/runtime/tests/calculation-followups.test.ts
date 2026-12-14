import { beforeAll, expect, test } from 'bun:test';
import { buildSystemPrompt } from '../src/prompt/assemble';
import { promptInput, turnSeen } from './prompt-input';
import { permittedReports, reportHistory } from '../src/report-events';
import type { Row } from '../src/util';
import { evidence, HIDDEN_ANSWER_TEXT, packText } from './pack-helpers';
import { reportFixture } from './report-fixture';

const { pg, q, user, client, second } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const pin = {name:'calculation',client_id:client,...period,calculation_name:'web cpl',calculation_source:'agency' as const,calculation_version:1};

// Approved named calculations are business rules of kind 'calculation'.
const approve = (scope:string|null, name:string, version:number, rule:object, restored:number|null = null) =>
  q`insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,params,author_id,restored_version)
    values (app_private.calculation_rule_key(${name}),${scope},${version},'calculation',${name},
      ${`Only when the user names "${name}"`},${JSON.stringify(rule)}::jsonb,${user},${restored})`;

beforeAll(async () => {
  await approve(null,'web cpl',1,{metric:'cost_per_lead',sources:['website']});
  await approve(null,'cash',1,{metric:'collections',currency:'USD'});
  await q`insert into app.agent_tool values ('mother','route_to_agent'),('mother','resolve_client')`;
});

let tick = Date.UTC(2026, 11, 12);
const nextTime = () => new Date(tick++);

async function ask(chat:string, text:string, agent='account_analyst') {
  const message = crypto.randomUUID();
  const sent = nextTime();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${user},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question',${agent},'Fixture','user',${user},${client},${[client]}::uuid[],
      ${chat},${JSON.stringify({messageId:message,text})}::jsonb,true,${sent}) returning *`;
  return card!;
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

async function tool(run:string, input:object, completion:object={reportPeriod:period}) {
  const toolCallId = crypto.randomUUID();
  const [start] = await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select r.id,c.id,c.conversation_id,'tool.started',${JSON.stringify({name:'report',input,toolCallId})}::jsonb
    from app.run r join app.card c on c.id=r.card_id where r.id=${run} returning seq`;
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select run_id,card_id,conversation_id,'tool.completed',${JSON.stringify({name:'report',toolCallId,isError:false,...completion})}::jsonb
    from app.run_event where seq=${start!.seq}`;
  return Number(start!.seq);
}

async function conversation() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},'Chat')`;
  return id;
}

// Chat no longer re-resolves report references for a follow-up (W2). The next run
// gets each earlier answer with its evidence footer, and a turn whose evidence no
// longer passes the same checks (grants, sources, the exact pinned revision) is hidden.
const CALC = 'Web cpl was $12 per lead for Dec 9–11.';
const SUMMARY = 'Test had 40 leads for Dec 9–11.';
const shown = async (card:Row) => {
  const text = await packText(q,card);
  return [[SUMMARY,'client_summary'],[CALC,'calculation']].filter(([answer]) => text.includes(answer!)).map(([,name]) => name);
};

test('a follow-up gets the pinned calculation answer only while it stays effective and authorized', async () => {
  const chat = await conversation();
  const source = await ask(chat,'What is web cpl for Dec 9–11?');
  const run = await answer(source,CALC);
  const seq = await tool(run,pin);
  await evidence(q,run,'report',pin,period,'value: 12, leads: 40, spend: 480');
  const other = await ask(chat,'And the summary?');
  const summaryRun = await answer(other,SUMMARY);
  await tool(summaryRun,{name:'client_summary',client_id:client,...period});
  await evidence(q,summaryRun,'report',{name:'client_summary',client_id:client,...period},period,'leads: 40');
  const latest = await ask(chat,'Explain that');
  const text = await packText(q,latest);
  expect(text).toContain('[evidence] report calculation {client:"Test", from:"2026-12-09", to:"2026-12-11", calculation_name:"web cpl", calculation_source:"agency", calculation_version:1} → value: 12');
  expect(text).toContain('[evidence] report client_summary {client:"Test", from:"2026-12-09", to:"2026-12-11"} → leads: 40');
  // Never a rule's definition.
  expect(text).not.toMatch(/cost_per_lead|"website"/);

  // Saved artifacts, workspace reads and coaching history never pick up a calculation.
  expect((await reportHistory(q,user,chat,{seq,forArtifact:true})).map(r=>r.input.name)).toEqual([]);
  expect((await reportHistory(q,user,chat,{runs:[run]})).map(r=>r.input.name)).toEqual([]);
  expect((await reportHistory(q,user,chat,{runs:[summaryRun]})).map(r=>r.input.name)).toEqual(['client_summary']);
  // A pin never follows a switch to another client.
  expect((await permittedReports(q,user,chat,[seq],'account_analyst',second)).size).toBe(0);

  const names = () => shown(latest);
  expect(await names()).toEqual(['client_summary','calculation']);
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    expect(await names()).toEqual([]);
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`update app.source_connection set enabled=false where platform='meta'`;
    expect(await names()).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='meta'`;
    // GHL is not an input to a lead calculation.
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect(await names()).toContain('calculation');
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    expect(await names()).toEqual([]);
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`update app.source_connection set enabled=true`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await names()).toEqual(['client_summary','calculation']);

  // A client override makes the agency pin stale. Removing the override
  // (the migrated form of a legacy reset) restores the agency head. Rolling agency v2 back creates a *new* v3.
  await approve(client,'web cpl',1,{metric:'cost_per_lead',sources:['website','form']});
  expect(await names()).toEqual(['client_summary']);
  const stale = await packText(q,latest);
  expect(stale).not.toContain('$12 per lead');
  expect(stale).not.toContain('calculation_name');
  expect(stale).toContain(HIDDEN_ANSWER_TEXT);
  await q`delete from app.business_rule_revision where rule_key='calc.web_cpl' and client_id=${client}`;
  expect(await names()).toEqual(['client_summary','calculation']);
  await approve(null,'web cpl',2,{metric:'cost_per_lead',sources:['form']});
  await approve(null,'web cpl',3,{metric:'cost_per_lead',sources:['website']},1);
  expect(await names()).toEqual(['client_summary']);
});

test('a collection calculation answer follows Square access', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Cash for Dec 9–11?');
  const run = await answer(source,'Cash was $120 for Dec 9–11.');
  const cash = {...pin,calculation_name:'cash'};
  await tool(run,cash);
  await evidence(q,run,'report',cash,period,'value: 120');
  const latest = await ask(chat,'Explain that');
  const cashShown = async () => (await packText(q,latest)).includes('Cash was $120');
  expect(await cashShown()).toBe(true);
  await pg.exec('reset role');
  await q`update src.agency_square_location set client_id=${second} where id='sample'`;
  await pg.exec('set role koup_agents_api');
  try {
    expect(await cashShown()).toBe(false);
    expect(await packText(q,latest)).not.toContain('value: 120');
  } finally {
    await pg.exec('reset role');
    await q`update src.agency_square_location set client_id=${client} where id='sample'`;
    await pg.exec('set role koup_agents_api');
  }
  expect(await cashShown()).toBe(true);
});

test('named calculations reach the Analyst and Mira through their prompts, never an inactive agent', async () => {
  // W4: the old per-turn calculation guidance (prompt.ts:104-112) moved to the
  // seeded agent prompts and knowledge; what stays is who is told about them.
  const analyst = (await buildSystemPrompt(q,{...promptInput(),input:{text:'What is web cpl?'}})).text;
  expect(analyst).toContain('Prefer the named reports (see describe_data).');
  expect(analyst).toContain('search_knowledge');
  const meta = (await buildSystemPrompt(q,{...promptInput({agent:{id:'meta_manager',name:'Meta Manager'}}),input:{text:'What is web cpl?'}})).text;
  expect(meta).not.toContain('Prefer the named reports (see describe_data).');
});
