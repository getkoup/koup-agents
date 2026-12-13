import { beforeAll, expect, test } from 'bun:test';
import { followupContext } from '../src/clarification';
import { buildPrompt } from '../src/prompt';
import { permittedReports, reportHistory } from '../src/report-events';
import type { Row } from '../src/util';
import { reportFixture } from './report-fixture';

const { pg, q, user, client, second } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const pin = {name:'calculation',client_id:client,...period,calculation_name:'web cpl',calculation_source:'agency' as const,calculation_version:1};
const base = {clientName:'Test',clientOrdinal:1,actingName:'Member',actingRole:'account_manager',dataAsOf:null,replyMode:'chat' as const};
const followup = 'For a follow-up about a recent calculation reference';

// The approved history belongs to the management migration. Create the same
// shape only when absent, so the integrated schema is used when present.
beforeAll(async () => {
  await pg.exec('reset role');
  await pg.exec(`do $$ begin if to_regclass('app.calculation_revision') is null then
    create table app.calculation_revision (client_id uuid null, name text not null, version integer not null, rule jsonb,
      author_id uuid not null, created_at timestamptz not null default clock_timestamp(), restored_version integer null);
  end if; end $$`);
  await q`insert into app.calculation_revision(client_id,name,version,rule,author_id) values
    (null,'web cpl',1,${JSON.stringify({metric:'cost_per_lead',sources:['website']})}::jsonb,${user}),
    (null,'cash',1,${JSON.stringify({metric:'collections',currency:'USD'})}::jsonb,${user})`;
  await q`insert into app.agent_tool values ('mother','route_to_agent'),('mother','resolve_client')`;
  await pg.exec('set role koup_agents_api');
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

const refs = async (card:Row) => (await followupContext(q,card)).recentReports ?? [];

test('a follow-up carries only the exact pinned calculation while it stays effective and authorized', async () => {
  const chat = await conversation();
  const source = await ask(chat,'What is web cpl for Dec 9–11?');
  const run = await answer(source,'Web cpl was $12 per lead for Dec 9–11.');
  const seq = await tool(run,pin);
  const summary = await tool(run,{name:'client_summary',client_id:client,...period});
  // Damaged, freeform or mismatched pins never become references.
  await tool(run,{...pin,calculation_name:'Web CPL'});
  await tool(run,{...pin,calculation_version:'1'});
  await tool(run,{...pin,calculation_source:'platform'});
  await tool(run,{...pin,from:'2026-12-08'});
  await tool(run,{...pin,calculation_version:2},{reportPeriod:period,isError:true});
  const latest = await ask(chat,'Explain that');
  const expected = [{reportNumber:summary,name:'client_summary',client_id:client,...period},{reportNumber:seq,...pin}];
  expect(await refs(latest)).toEqual(expected);
  const context = await followupContext(q,latest);
  const prompt = buildPrompt(latest,{...base,...context});
  expect(prompt).toContain(followup);
  expect(prompt).toContain('Recent authorized report references (context only): ' + JSON.stringify(context.recentReports));
  // Parameters only: never the earlier figure or a rule.
  expect(prompt).not.toMatch(/\$12 per lead|cost_per_lead|"website"/);

  // Saved artifacts, workspace reads and coaching history never pick up a calculation.
  expect((await reportHistory(q,user,chat,{seq,forArtifact:true})).map(r=>r.input.name)).toEqual(['client_summary']);
  expect((await reportHistory(q,user,chat,{runs:[run]})).map(r=>r.input.name)).toEqual(['client_summary']);
  expect((await reportHistory(q,user,chat,{seq})).map(r=>r.input.name)).toEqual(['client_summary']);
  // A pin never follows a switch to another client.
  expect((await permittedReports(q,user,chat,[seq],'account_analyst',second)).size).toBe(0);

  const names = async () => (await refs(latest)).map(r=>r.name);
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

  // A client override, then a reset to agency v2, each make the old pin stale.
  // The follow-up loses only the calculation, never switching versions.
  await pg.exec('reset role');
  try {
    await q`insert into app.calculation_revision(client_id,name,version,rule,author_id) values
      (${client},'web cpl',1,${JSON.stringify({metric:'cost_per_lead',sources:['website','form']})}::jsonb,${user})`;
    await pg.exec('set role koup_agents_api');
    expect(await names()).toEqual(['client_summary']);
    const stale = buildPrompt(latest,{...base,...await followupContext(q,latest)});
    expect(stale).not.toContain(followup);
    await pg.exec('reset role');
    await q`insert into app.calculation_revision(client_id,name,version,rule,author_id) values
      (${client},'web cpl',2,null,${user}),
      (null,'web cpl',2,${JSON.stringify({metric:'cost_per_lead',sources:['website']})}::jsonb,${user})`;
    await pg.exec('set role koup_agents_api');
    expect(await names()).toEqual(['client_summary']);
    // Restoring an inherited agency v1 head brings the exact pin back.
    await pg.exec('reset role');
    await q`delete from app.calculation_revision where client_id=${client} or version=2`;
    await pg.exec('set role koup_agents_api');
    expect(await names()).toEqual(['client_summary','calculation']);
  } finally {
    await pg.exec('reset role');
    await q`delete from app.calculation_revision where client_id=${client} or version=2`;
    await pg.exec('set role koup_agents_api');
  }
});

test('collection pins follow Square access and a confirmed repeat never carries a calculation', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Cash for Dec 9–11?');
  const run = await answer(source,'Cash was $120 for Dec 9–11.');
  const cash = {...pin,calculation_name:'cash'};
  await tool(run,cash);
  const latest = await ask(chat,'Explain that');
  expect((await refs(latest)).map(r=>r.name)).toEqual(['calculation']);
  await pg.exec('reset role');
  await q`update src.agency_square_location set client_id=${second} where id='sample'`;
  await pg.exec('set role koup_agents_api');
  try {
    expect(await refs(latest)).toEqual([]);
  } finally {
    await pg.exec('reset role');
    await q`update src.agency_square_location set client_id=${client} where id='sample'`;
    await pg.exec('set role koup_agents_api');
  }
  expect((await refs(latest)).map(r=>r.name)).toEqual(['calculation']);
});

test('chat guidance discovers a named calculation only on explicit request and respects official metrics', async () => {
  const chat = await conversation();
  const analyst = await ask(chat,'What is web cpl?');
  const mother = await ask(chat,'What is web cpl?','mother');
  const analystPrompt = buildPrompt(analyst,base);
  expect(analystPrompt).toContain('Only when the user explicitly names an approved calculation, find it in describe_data calculations');
  expect(analystPrompt).toContain('When the user asks for an official metric, use the official report.');
  expect(analystPrompt).not.toContain(followup);
  expect(buildPrompt(mother,base)).toContain('route it to account_analyst with that name, the client and explicit dates');
  expect(buildPrompt(analyst,{...base,replyMode:'artifact'})).not.toContain('approved calculation');
  const meta = await ask(chat,'What is web cpl?','meta_manager');
  expect(buildPrompt(meta,base)).not.toContain('approved calculation');
});
