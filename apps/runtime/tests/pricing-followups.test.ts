import { beforeAll, expect, test } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { turnRules } from '../src/prompt/bridge';
import type { Row } from '../src/util';
import { evidence, HIDDEN_ANSWER_TEXT, packText } from './pack-helpers';
import { reportFixture } from './report-fixture';

// Synthetic in-memory data only. The real context pack, permission checks and
// prompt builder run end to end.
const { q, user, client } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const statuses = BOOKING_STATUSES.filter(status => status !== 'cancelled');
// W4: the pricing and provenance guidance of prompt.ts:114-135 is agency
// knowledge now (plan 7.5 K2, K3, K7, K8). W2: earlier answers reach the next
// run through the access-checked context pack, so these tests assert the pack.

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

// Chat no longer matches follow-up wording or re-resolves report references (W2).
// Every later run gets the earlier answers with their evidence footers, and a turn
// whose evidence no longer passes its grants and sources is hidden.
test('earlier priced answers reach the next run only while their grants and sources pass', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango campaigns and creatives Dec 9–11?');
  const source = await routed(first);
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango had 42 bookings worth $9,310 from Spring Promo, ROAS 3.1.');
  const campaigns = {name:'ad_breakdown',client_id:client,level:'campaign' as const,...period,statuses};
  const creative = {name:'creative_performance',client_id:client,...period,statuses};
  await tool(run,campaigns); await tool(run,creative);
  await evidence(q,run,'report',campaigns,period,'campaigns: 3 rows, bookings: 42, value: 9310, roas: 3.1');
  await evidence(q,run,'report',creative,period,'creatives: 5 rows');
  const second = await ask(chat,'And DM bookings?');
  const dmSource = await routed(second);
  await answer(second,'Checking with Analyst');
  const dmRun = await answer(dmSource,'7 DM bookings, 2 unpriced.');
  const dm = {name:'booking_breakdown',client_id:client,dimension:'source' as const,...period};
  await tool(dmRun,dm);
  await evidence(q,dmRun,'report',dm,period,'rows: 4, unpriced: 2');
  const latest = await ask(chat,'How many had a price?');
  const analyst = await routed(latest);
  const META = 'Mango had 42 bookings worth $9,310';
  const GHL = '7 DM bookings, 2 unpriced.';
  const seen = async (card:Row) => {
    const text = await packText(q,card);
    return {meta:text.includes(META), ghl:text.includes(GHL), text};
  };
  for (const card of [latest,analyst]) {
    const {meta, ghl, text} = await seen(card);
    expect([meta,ghl]).toEqual([true,true]);
    expect(text).toContain('[evidence] report ad_breakdown {client:"Test", from:"2026-12-09", to:"2026-12-11", level:"campaign", statuses:');
    expect(text).toContain('→ campaigns: 3 rows, bookings: 42, value: 9310, roas: 3.1');
    expect(text).toContain('[evidence] report booking_breakdown {client:"Test", from:"2026-12-09", to:"2026-12-11", dimension:"source"} → rows: 4, unpriced: 2');
  }
  try {
    // A Meta switch revokes campaign and creative evidence, but not GHL bookings.
    await q`update app.source_connection set enabled=false where platform='meta'`;
    for (const card of [latest,analyst]) {
      const {meta, ghl, text} = await seen(card);
      expect([meta,ghl]).toEqual([false,true]);
      expect(text).not.toContain('ad_breakdown');
      expect(text).not.toContain('campaigns: 3 rows');
      expect(text).toContain(HIDDEN_ANSWER_TEXT);
    }
    await q`update app.source_connection set enabled=true where platform='meta'`;
    for (const revoke of [
      () => q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`,
      () => q`delete from app.user_client_access where user_id=${user} and client_id=${client}`,
    ]) {
      await revoke();
      for (const card of [latest,analyst]) {
        const {meta, ghl, text} = await seen(card);
        expect([meta,ghl]).toEqual([false,false]);
        expect(text).not.toContain('[evidence]');
        expect(text).not.toMatch(/\$9,310|unpriced: 2/);
      }
      await q`delete from app.specialist_access where user_id=${user}`;
      await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    }
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  const {meta, ghl} = await seen(latest);
  expect([meta,ghl]).toEqual([true,true]);
});

test('a direct booking count carries its clock in the evidence footer', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings yesterday?');
  const date = {from:'2026-12-11',to:'2026-12-11',timezone:'America/Denver'};
  const run = await answer(first,'Mango had 12 bookings.');
  await tool(run,{client_id:client},{reportPeriod:date},'booking_counts');
  await evidence(q,run,'booking_counts',{client_id:client,from:date.from,to:date.to},date,'total: 12');
  const latest = await ask(chat,'How many had a price?');
  const text = await packText(q,latest);
  expect(text).toContain('Mango had 12 bookings.');
  expect(text).toContain('[evidence] booking_counts {client:"Test", from:"2026-12-11", to:"2026-12-11", timezone:"America/Denver"} → total: 12');
});

test('a booking count answer is hidden once Mira loses booking_counts', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings Dec 9–11?');
  const run = await answer(first,'Mango had 1739 bookings.');
  await tool(run,{client_id:client},{reportPeriod:{...period,timezone:'UTC'}},'booking_counts');
  await evidence(q,run,'booking_counts',{client_id:client,...period},{...period,timezone:'UTC'},'total: 1739');
  const latest = await ask(chat,'Source?');
  expect(await packText(q,latest)).toContain('total: 1739');
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{booking_counts}')`;
    const text = await packText(q,latest);
    expect(text).not.toMatch(/1739|\[evidence\]/);
    expect(text).toContain(HIDDEN_ANSWER_TEXT);
  } finally {
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await packText(q,latest)).toContain('total: 1739');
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
