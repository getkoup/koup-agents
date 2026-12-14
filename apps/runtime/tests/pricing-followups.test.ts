import { beforeAll, expect, test } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { followupContext } from '../src/clarification';
import { turnRules } from '../src/prompt/bridge';
import { REPORT_REFERENCES_PREFIX } from '../src/prompt/turn-context';
import { turnSeen } from './prompt-input';
import type { Row } from '../src/util';
import { reportFixture } from './report-fixture';

// Synthetic in-memory data only. The real follow-up matcher, report history,
// permission checks and prompt builder run end to end.
const { q, user, client } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const statuses = BOOKING_STATUSES.filter(status => status !== 'cancelled');
// W4: the pricing and provenance guidance of prompt.ts:114-135 is agency
// knowledge now (plan 7.5 K2, K3, K7, K8). The turn carries the access-checked
// report references only, so these tests assert which references reach it.
const REFS = REPORT_REFERENCES_PREFIX;

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','resolve_client'),('mother','route_to_agent'),
    ('account_analyst','resolve_client'),('account_analyst','handoff')`;
});

async function conversation() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},'Chat')`;
  return id;
}

let tick = Date.UTC(2026, 11, 12);
const nextTime = () => new Date(tick++);

async function ask(chat:string, text:string) {
  const message = crypto.randomUUID();
  const sent = nextTime();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${user},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question','mother','Fixture','user',${user},${client},${[client]}::uuid[],
      ${chat},${JSON.stringify({messageId:message,text})}::jsonb,true,${sent}) returning *`;
  return card!;
}

// Mirror route_to_agent: the routed card carries a brief, not the user's words.
async function routed(parent:Row) {
  const input = {messageId:parent.input.messageId,intent:'ask',text:'Check details'};
  const [card] = await q`select app_private.spawn_card(${parent.id},'account_analyst','question',
    ${client},'Check details',${JSON.stringify(input)}::jsonb,'user',
    ${[client]}::uuid[],true,${parent.conversation_id},null,'agent','mother') as id`;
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

async function tool(run:string, input:object, completion:object={reportPeriod:period}, name='report') {
  const toolCallId = crypto.randomUUID();
  const [start] = await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select r.id,c.id,c.conversation_id,'tool.started',${JSON.stringify({name,input,toolCallId})}::jsonb
    from app.run r join app.card c on c.id=r.card_id where r.id=${run} returning seq`;
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select run_id,card_id,conversation_id,'tool.completed',${JSON.stringify({name,toolCallId,isError:false,...completion})}::jsonb
    from app.run_event where seq=${start!.seq}`;
  return Number(start!.seq);
}

// Count only the business evidence and permission reads, not the local chat lookup.
function spy() {
  const counter = {reads:0};
  const wrapped = new Proxy(q, {apply(target, receiver, args) {
    const query = Array.isArray(args[0]) ? args[0].join(' ') : '';
    if (/connection_complete|connection_inventory|koup_data|source_connection|app\.run_event e join app\.run r/.test(query)) counter.reads++;
    return Reflect.apply(target, receiver, args);
  }}) as typeof q;
  return {counter, q:wrapped};
}

const positives = ['How many had a price?', 'How many bookings had a price?', 'How many had prices?', 'How many were priced?',
  'How many were unpriced?', 'How many of them had no price?', "How many didn't have a price?", 'How many were missing a price?',
  'Is that money collected?', 'Is that collected?', 'Was that actually collected?', 'Is that real cash?', 'Has that been collected?',
  'Did we actually collect that?', 'How much is missing?', 'How much value is missing?', 'How much is unpriced?',
  'Price coverage?', "What's the pricing coverage?", 'Is that ROAS partial?', 'Is the ROAS full?', 'Is that the full ROAS?',
  'Is it complete?', 'Is that $0 real?', 'Is it really zero?', 'Is that a real $0?', 'Why is it $0?', 'Why is the value zero?',
  'Agent, how many had a price?', 'And how much is missing?', 'So is that money collected?',
  'How many had a price? Is that money collected?'];
// Ordinary questions without report words never consult business evidence.
const unrelated = ['How many planets are there?', 'How many had a price increase last year?', 'How much is a Tesla?',
  'Price?', 'Prices?', 'Pricing?', 'Collected?', 'Missing?', 'Unpriced?', 'Is Bitcoin real money?',
  'How much is missing from my paycheck?', 'What is price coverage in insurance?', 'Agent, how much is a Tesla?',
  'How many people had a cold?', 'What color is the sky?', 'Was the rent collected?', 'Is zero a number?',
  'How many had a price? Who created Python?', 'Agent?'];

test('pricing follow-ups carry only reauthorized priced report references and scoped guidance', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango campaigns, creatives and DM bookings Dec 9–11?');
  const source = await routed(first);
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango had 42 bookings worth $9,310 from Spring Promo, ROAS 3.1.');
  const campaigns = {name:'ad_breakdown',client_id:client,level:'campaign' as const,...period,statuses};
  const creative = {name:'creative_performance',client_id:client,...period,statuses};
  const dm = {name:'booking_breakdown',client_id:client,dimension:'source' as const,...period};
  const speed = {name:'speed_to_lead',client_id:client,...period};
  const seqs = [await tool(run,campaigns), await tool(run,creative), await tool(run,dm), await tool(run,speed)];
  const all = [{...speed,reportNumber:seqs[3]},{...dm,reportNumber:seqs[2]},{...creative,level:'ad' as const,reportNumber:seqs[1]},
    {...campaigns,reportNumber:seqs[0]}];
  const priced = all.slice(1);
  const latest = await ask(chat,'How many had a price?');
  const as = (text:string) => ({...latest,input:{...latest.input,text}});
  const {counter, q:watched} = spy();

  for (const text of unrelated) {
    const context = await followupContext(watched,as(text));
    expect(context, text).toEqual({});
    expect(turnSeen(context)).not.toContain(REFS);
  }
  expect(counter.reads).toBe(0);

  for (const text of positives) {
    const context = await followupContext(watched,as(text));
    // speed_to_lead is not a money report, so it is not carried.
    expect(context, text).toEqual({recentReports:priced,pricingFollowup:true});
    const prompt = turnSeen(context);
    expect(prompt, text).toContain(REFS + JSON.stringify(context.recentReports));
    expect(prompt).not.toContain('"speed_to_lead"');
    // Parameters only: never the previous answer's prose or figures.
    expect(prompt).not.toMatch(/Mango had|42 bookings|\$9,310|Spring Promo|ROAS 3\.1|Checking with Analyst/);
  }
  expect(counter.reads).toBeGreaterThan(0);

  // Report words outside the pricing matcher keep their existing behavior,
  // but never select pricing guidance or a narrower pricing reference set.
  for (const text of ['Is that money laundering?', 'Is that right?', 'Show it again', 'Why is it lower?']) {
    const context = await followupContext(q,as(text));
    expect(context, text).toEqual({recentReports:all});
    expect(context).not.toHaveProperty('pricingFollowup');
  }

  // The routed Analyst card answers the same user message with its own wording.
  const analyst = await routed(as('Is that money collected?'));
  const analystContext = await followupContext(q,analyst);
  expect(analystContext).toEqual({recentReports:priced,pricingFollowup:true});
  expect(turnSeen(analystContext)).toContain(REFS + JSON.stringify(analystContext.recentReports));

  try {
    // A Meta switch revokes campaign and creative evidence, but not GHL bookings.
    await q`update app.source_connection set enabled=false where platform='meta'`;
    expect(await followupContext(q,as('How much is missing?'))).toEqual({recentReports:[priced[0]],pricingFollowup:true});
    await q`update app.source_connection set enabled=true where platform='meta'`;
    for (const revoke of [
      () => q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`,
      () => q`delete from app.user_client_access where user_id=${user} and client_id=${client}`,
    ]) {
      await revoke();
      for (const card of [as('How many had a price?'), as('Is that ROAS partial?'), analyst]) {
        const context = await followupContext(q,card);
        expect(context.recentReports ?? []).toEqual([]);
        expect(context).not.toHaveProperty('pricingFollowup');
        expect(turnSeen(context)).not.toContain(REFS);
      }
      await q`delete from app.specialist_access where user_id=${user}`;
      await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    }
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await followupContext(q,as('How many had a price?'))).toEqual({recentReports:priced,pricingFollowup:true});
});

test('a direct booking count carries its clock, while a lead-speed report gets no pricing context', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings yesterday?');
  const date = {from:'2026-12-11',to:'2026-12-11',timezone:'America/Denver'};
  const run = await answer(first,'Mango had 12 bookings.');
  const reportNumber = await tool(run,{client_id:client},{reportPeriod:date},'booking_counts');
  const latest = await ask(chat,'How many had a price?');
  const context = await followupContext(q,latest);
  expect(context).toEqual({recentReports:[{reportNumber,name:'booking_counts',client_id:client,...date}],pricingFollowup:true});
  const prompt = turnSeen(context);
  expect(prompt).toContain(REFS + JSON.stringify(context.recentReports));
  expect(prompt).toContain('"timezone":"America/Denver"');

  const other = await conversation();
  const speedQuestion = await ask(other,'Mango lead speed Dec 9–11?');
  const speedSource = await routed(speedQuestion);
  await answer(speedQuestion,'Checking with Analyst');
  const speedRun = await answer(speedSource,'Median 4 minutes.');
  const speed = {name:'speed_to_lead',client_id:client,...period};
  const speedNumber = await tool(speedRun,speed);
  const followup = await ask(other,'How many had a price?');
  const as = (text:string) => ({...followup,input:{...followup.input,text}});
  expect(await followupContext(q,followup)).toEqual({});
  // An explicit reference keeps the existing context without pricing guidance.
  const that = await followupContext(q,as('Is that money collected?'));
  expect(that).toEqual({recentReports:[{...speed,reportNumber:speedNumber}]});
  expect(that).not.toHaveProperty('pricingFollowup');
});

test('evidence follow-ups accept an optional address and other figure words, with negative controls', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings Dec 9–11?');
  const run = await answer(first,'Mango had 1739 bookings.');
  const reportNumber = await tool(run,{client_id:client},{reportPeriod:{...period,timezone:'UTC'}},'booking_counts');
  const expected = [{reportNumber,name:'booking_counts',client_id:client,...period,timezone:'UTC'}];
  const latest = await ask(chat,'Source?');
  const as = (text:string) => ({...latest,input:{...latest.input,text}});
  const {counter, q:watched} = spy();
  for (const text of ['Agent, what is a primary source?', 'How sure are you about where babies come from?',
    'Agent, how sure are you about where the moon came from?', 'How sure are you about where the numbers in the Bible came from?',
    'How sure are you about where the weather data came from?', 'Agent, tell me a joke', 'Agent?',
    'Agent, how sure are you about the weather?']) {
    const context = await followupContext(watched,as(text));
    expect(context, text).toEqual({});
    expect(turnSeen(context)).not.toContain(REFS);
  }
  expect(counter.reads).toBe(0);
  for (const text of ['How sure are you about where the numbers came from?', 'How sure are you about where the data came from?',
    'Agent, how sure are you about where those figures came from?', 'How confident are you about where the total came from?',
    'How certain are you of where your numbers come from?', 'Agent, how sure are you?', 'Agent, where did you get the figure?',
    'Agent, source?', 'Agent, how sure are you? Where did those numbers come from?']) {
    const context = await followupContext(watched,as(text));
    expect(context, text).toEqual({recentReports:expected});
    expect(context).not.toHaveProperty('pricingFollowup');
    expect(turnSeen(context)).toContain(REFS + JSON.stringify(context.recentReports));
  }
  expect(counter.reads).toBeGreaterThan(0);
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{booking_counts}')`;
    const context = await followupContext(q,as('How sure are you about where the numbers came from?'));
    expect(context.recentReports ?? []).toEqual([]);
    expect(turnSeen(context)).not.toContain(REFS);
  } finally {
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('approved collections defaults reach the coordinator and the Analyst as an L3 rule', () => {
  // W4: the reporting-defaults sentences (prompt.ts:140-156) ride the transitional
  // bridge into L3 verbatim until W5 seeds them as agency or client rules.
  const rule = { order: 'booking_value_first' as const, includeCollections: true, separateDm: false };
  const reporting = { source: 'client' as const, version: 3, rule };
  for (const [coordinator, ask] of [[true,'ask account_analyst to include'],[false,'also use']] as const) {
    const [enabled] = turnRules('c1', coordinator, reporting);
    expect(enabled!.clientId).toBe('c1');
    expect(enabled!.instruction).toContain(`unless the user asks otherwise, ${ask} permitted square_payments collections`);
    expect(enabled!.instruction).toContain("The user's explicit request");
    expect(enabled!.instruction).toContain('a simple count stays a simple count');
    expect(enabled!.instruction).toContain('If unavailable or denied');
    const [off] = turnRules('c1', coordinator, { ...reporting, rule: { ...rule, includeCollections: false } });
    expect(off!.instruction).not.toContain('square_payments');
  }
  expect(turnRules('c1', true, { source: 'default', version: 0, rule })).toEqual([]);
});
