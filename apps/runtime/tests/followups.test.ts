// Follow-up questions see earlier turns through the access-checked context pack (W2).
// The pack replaced the regex-selected report references, the clarification carry-over,
// the confirmed cross-client repeat and the resumed model session. Every access check
// those paths made is asserted here against the pack instead.
import { beforeAll, expect, test } from 'bun:test';
import type { Row } from '../src/util';
import { evidence, HIDDEN_ANSWER_TEXT, packText } from './pack-helpers';
import { reportFixture } from './report-fixture';

const { pg, q, user, other, client, second, different } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const campaign = {client_id:client,name:'ad_breakdown',level:'campaign' as const,statuses:['confirmed','showed'],limit:15,offset:30};

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','resolve_client'),('mother','route_to_agent'),
    ('account_analyst','resolve_client'),('account_analyst','handoff'),('meta_manager','resolve_client') on conflict do nothing`;
  await q`insert into app.handoff_rule values ('account_analyst','meta_manager') on conflict do nothing`;
  await q`update app.client_roster set name='Mango Hand Car Wash' where client_id=${client}`;
});

async function conversation() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},'Chat')`;
  return id;
}

// PGlite can return the same clock tick for a whole turn, including retries.
let tick = Date.UTC(2026, 11, 12);
const nextTime = () => new Date(tick++);

async function ask(chat:string, text:string, agent='mother', scope:string[] | null=[client,second]) {
  const message = crypto.randomUUID();
  const sent = nextTime();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${user},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question',${agent},'Fixture','user',${user},${scope?.length===1 ? scope[0]! : null},${scope}::uuid[],
      ${chat},${JSON.stringify({messageId:message,text})}::jsonb,true,${sent}) returning *`;
  return card!;
}

// Mirror route_to_agent and handoff, including the absence of messageId on a handoff.
async function child(parent:Row, agent:string, selected:string | null=client) {
  const routed = parent.agent_id==='mother';
  const input = routed ? {messageId:parent.input.messageId,intent:'ask',text:'Check details'} : {brief:'Check details'};
  const [card] = await q`select app_private.spawn_card(${parent.id},${agent},${routed ? 'question':'handoff'},
    ${selected},'Check details',${JSON.stringify(input)}::jsonb,${routed ? 'user':'handoff'},
    ${selected ? [selected] : parent.client_scope}::uuid[],${routed},${parent.conversation_id},null,'agent',${parent.agent_id}) as id`;
  return (await q`select * from app.card where id=${card!.id}`)[0]!;
}

async function answer(card:Row, reply='Done', status:'succeeded'|'failed'|'cancelled'='succeeded') {
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${run},${card.id},${card.agent_id},'fixture','fixture',${status},${nextTime()})`;
  await q`update app.card set status=${status==='succeeded'?'done':status} where id=${card.id}`;
  if (status==='succeeded' && reply) await q`insert into app.message(conversation_id,role,agent_id,run_id,card_id,content,created_at)
    values (${card.conversation_id},'assistant',${card.agent_id},${run},${card.id},${reply},${nextTime()})`;
  return run;
}

/** The earlier answer reaches this card's next run together with its evidence footer. */
async function shown(card:Row, reply:string, ...lines:string[]) {
  const text = await packText(q,card);
  expect(text).toContain(reply);
  expect(text).toContain('```evidence');
  for (const line of lines) expect(text).toContain(line);
}

/** The earlier answer and its evidence never reach this card's next run. */
async function hidden(card:Row, reply:string, ...secrets:string[]) {
  const text = await packText(q,card);
  for (const part of [reply,'```evidence',...secrets]) expect(text).not.toContain(part);
  return text;
}

test('a direct booking read keeps its resolved clock through a queued investigation while reporting is authorized', async () => {
  const chat = await conversation();
  const prior = await ask(chat,'Bookings yesterday?','mother',[client]);
  const followup = await ask(chat,'Why did they fall?','mother',[client]);
  const run = await answer(prior,'Mango had 9 bookings yesterday.');
  const date = { from:'2026-12-11', to:'2026-12-11', timezone:'America/Denver' };
  await evidence(q,run,'booking_counts',{ client_id:client },date);
  const analyst = await child(followup,'account_analyst');
  const clock = 'timezone:"America/Denver"';
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{query_data}')`;
  try {
    await shown(followup,'Mango had 9 bookings',clock,'client:"Mango Hand Car Wash"');
    await shown(analyst,'Mango had 9 bookings',clock);
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect(await hidden(analyst,'Mango had 9 bookings')).toContain(HIDDEN_ANSWER_TEXT);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    await hidden(followup,'Mango had 9 bookings');
    await hidden(analyst,'Mango had 9 bookings');
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('a cancellation follow-up keeps both booking windows through routing and handoff', async () => {
  const chat = await conversation();
  const first = await ask(chat,'How did Mango bookings change yesterday?','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Bookings fell from 6 to 4.');
  const question = await ask(chat,'And cancellations?','mother',[client]);
  const analyst = await child(question,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  const input = {name:'booking_counts',client_id:client,compare:'previous_period'};
  const resolved = {from:'2025-03-09',to:'2025-03-09',timezone:'America/Denver',compare:{from:'2025-03-08',to:'2025-03-08'}};
  await evidence(q,run,'report',input,resolved);
  for (const card of [question,analyst,meta])
    await shown(card,'Bookings fell from 6 to 4.','report booking_counts','compare:{"to":"2025-03-08","from":"2025-03-08"}');
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    await hidden(question,'Bookings fell from 6 to 4.');
    await q`delete from app.specialist_access where user_id=${user} and agent_id='mother'`;
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    await hidden(analyst,'Bookings fell from 6 to 4.');
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    await hidden(question,'Bookings fell from 6 to 4.');
    await hidden(meta,'Bookings fell from 6 to 4.');
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id in ('mother','account_analyst')`;
  }
});

test('“Which campaigns?” sees the compared Denver windows and DM days only with current grants', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Compare Mango DM bookings that were not cancelled, daily in Denver time, for Dec 9–11','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango kept 7 non-cancelled bookings, up from 5.');
  const resolved = {...period,timezone:'America/Denver',compare:{from:'2026-12-06',to:'2026-12-08'}};
  await evidence(q,run,'report',{name:'booking_counts',client_id:client,...period,timezone:'America/Denver',compare:'previous_period'},resolved);
  for (const day of ['2026-12-09','2026-12-10'])
    await evidence(q,run,'report',{name:'booking_breakdown',client_id:client,dimension:'source',from:day,to:day},{from:day,to:day});
  const question = await ask(chat,'Which campaigns?','mother',[client]);
  const analyst = await child(question,'account_analyst');
  const lines = ['report booking_counts','compare:{"to":"2026-12-08","from":"2026-12-06"}',
    'report booking_breakdown','from:"2026-12-10"','dimension:"source"'];
  for (const card of [question,analyst]) await shown(card,'Mango kept 7',...lines);
  try {
    // A partial grant keeps the turn while every source it read is still allowed.
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data,describe_data}')`;
    await q`update app.source_connection set enabled=false where platform='meta'`;
    for (const card of [question,analyst]) await shown(card,'Mango kept 7',...lines);
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    // Without the route the coordinator and its routed Analyst lose the compared windows.
    for (const card of [question,analyst]) await hidden(card,'Mango kept 7');
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user} and agent_id='account_analyst'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id='mother'`;
    for (const card of [question,analyst]) await hidden(card,'Mango kept 7');
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id in ('mother','account_analyst')`;
  }
});

test('a queued question and its specialists see only turns asked before it, even when its handoff answered later',async()=>{
  const chat = await conversation();
  const old = await ask(chat,'Unrelated earlier report','account_analyst');
  await evidence(q,await answer(old,'Earlier campaign table'),'report',{...campaign,offset:1},period);
  const original = await ask(chat,'Compare campaign bookings');
  const queued = await ask(chat,'Add revenue');
  const later = await ask(chat,'Later request','account_analyst');
  const analyst = await child(original,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  await answer(original,'Asking the Analyst');
  await answer(analyst,'Checking with Meta');
  await evidence(q,await answer(meta,'','failed'),'report',{...campaign,offset:2},period);
  const run = await answer(meta,'Meta found 3 campaigns');
  await evidence(q,run,'report',campaign,period);
  await evidence(q,await answer(later,'Later answer'),'report',{...campaign,offset:3},period);
  await evidence(q,await answer(await ask(different,'Other chat','account_analyst'),'Other chat answer'),'report',{...campaign,offset:4},period);
  const before = ['Earlier campaign table','Compare campaign bookings','Meta found 3 campaigns','offset:30,','offset:1,'];
  const after = ['Later request','Later answer','offset:3,','Other chat answer','offset:4,','offset:2,'];
  const text = await packText(q,queued);
  for (const part of before) expect(text).toContain(part);
  for (const part of [...after,'Add revenue']) expect(text).not.toContain(part);
  // The queued question's previous answer arrived after it was asked, and still comes first.
  expect(text.indexOf('Compare campaign bookings')).toBeLessThan(text.indexOf('Meta found 3 campaigns'));
  expect(text.indexOf('Earlier campaign table')).toBeLessThan(text.indexOf('Compare campaign bookings'));
  const routed = await child(queued,'account_analyst');
  const handoff = await child(routed,'meta_manager');
  await evidence(q,await answer(routed,'Routed current answer'),'report',{...campaign,offset:6},period);
  for (const card of [routed,handoff]) {
    const seen = await packText(q,card);
    for (const part of [...before,'Add revenue']) expect(seen).toContain(part);
    for (const part of [...after,'Routed current answer','offset:6,']) expect(seen).not.toContain(part);
  }
  await hidden(await child(queued,'account_analyst',second),'Meta found 3 campaigns');
  expect(await packText(q,{...queued,acting_user_id:other})).toBe('');
  await hidden({...queued,client_scope:[]},'Meta found 3 campaigns');
  expect(await packText(q,{...queued,conversation_id:different})).toBe('');
  await q`update app.source_connection set enabled=false where platform='meta'`;
  try {
    await hidden(queued,'Meta found 3 campaigns');
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
  }
});

test('the recipient, report source, enabled tools, user grants and effective scopes must all agree',async()=>{
  const chat = await conversation();
  const original = await ask(chat,'Book appointments','account_analyst',null);
  const run = await answer(original,'Twelve contacts booked');
  await evidence(q,run,'query_data',{name:'record_list',entity:'contact',client_id:client});
  await evidence(q,run,'report',{name:'booking_breakdown',dimension:'service',client_id:client});
  const current = await ask(chat,'Repeat for this client','mother',[client]);
  const limited = await child(current,'account_analyst');
  for (const card of [current,limited]) await shown(card,'Twelve contacts booked','query_data record_list','report booking_breakdown');
  await hidden(await child(current,'account_analyst',second),'Twelve contacts booked');
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{query_data}')`;
  try {
    // One revoked read hides the whole turn: its prose may quote the contact list.
    await hidden(current,'Twelve contacts booked');
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
    await shown(current,'Twelve contacts booked');
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    await hidden(current,'Twelve contacts booked');
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    await hidden(current,'Twelve contacts booked');
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    await hidden(current,'Twelve contacts booked');
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  // A read for a client outside the question's scope hides the turn as well.
  await evidence(q,run,'report',{...campaign,client_id:second});
  await hidden(current,'Twelve contacts booked');
  await shown(await ask(chat,'Both clients'),'Twelve contacts booked');
});

test('cancelled, failed, undelivered or denied questions show no answer and none of their evidence',async()=>{
  const chat = await conversation();
  let offset = 100;
  for (const state of ['failed','cancelled','undelivered','denied'] as const) {
    await evidence(q,await answer(await ask(chat,'Older','account_analyst'),`Older answer ${state}`),'report',campaign,period);
    const source = await ask(chat,`Last question ${state}`,'account_analyst');
    const mark = `offset:${++offset},`;
    if (state==='denied') await q`delete from app.card where id=${source.id}`;
    else await evidence(q,await answer(source,'',state==='undelivered'?'succeeded':state),'report',{...campaign,offset},period);
    const text = await packText(q,await ask(chat,'Add revenue'));
    expect(text).toContain(`Older answer ${state}`);
    expect(text).toContain(`Last question ${state}`);
    expect(text).not.toContain(mark);
  }
});

test('a correction after a failed client lookup sees the original question but no private tool output',async()=>{
  const chat = await conversation();
  const question = 'Compare campaigns, bookings and spend Dec 9–11 for Mangoo.';
  const source = await ask(chat,'Campaign status','account_analyst');
  const wrong = await ask(chat,question);
  const corrected = await ask(chat,'Mango Hand Car Wash.');
  const run = await answer(source,'Spring Promo led bookings');
  await evidence(q,run,'report',campaign,period);
  const lookup = await child(wrong,'account_analyst',null);
  await answer(lookup,'I couldn’t find Mangoo in the roster. Which account did you mean?');
  await answer(wrong,'Asking the Analyst');
  const analyst = await child(corrected,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  for (const card of [corrected,analyst,meta]) {
    await shown(card,'Spring Promo led bookings',question,'couldn’t find Mangoo');
    // Only the evidence tools are recorded; a resolver's output is never shown.
    expect(await packText(q,card)).not.toContain('resolve_client');
  }
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{report}')`;
  try {
    const text = await hidden(corrected,'Spring Promo led bookings');
    expect(text).toContain(question);
  } finally {
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('evidence and confidence follow-ups see the answer and its source only while authorized', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings Dec 9–11?','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango had 1739 confirmed bookings worth $48,213 from Spring Promo.');
  await evidence(q,run,'report',{name:'booking_counts',client_id:client,...period,timezone:'UTC'},{...period,timezone:'UTC'});
  await evidence(q,run,'report',{name:'ad_breakdown',client_id:client,level:'campaign',...period},period);
  const latest = await ask(chat,'Source?','mother',[client]);
  const analyst = await child(latest,'account_analyst');
  const lines = ['report booking_counts','timezone:"UTC"','report ad_breakdown','level:"campaign"'];
  for (const card of [latest,analyst]) await shown(card,'1739 confirmed',...lines);
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    for (const card of [latest,analyst]) await hidden(card,'1739 confirmed','$48,213','Spring Promo');
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    for (const card of [latest,analyst]) await hidden(card,'1739 confirmed','$48,213','Spring Promo');
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  await shown(latest,'1739 confirmed',...lines);
});

// Artifacts still read the run's tool events; the pack reads the recorded evidence.
async function toolEvents(run:string, card:Row, input:object, reportPeriod:object) {
  const toolCallId = crypto.randomUUID();
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    values (${run},${card.id},${card.conversation_id},'tool.started',${JSON.stringify({name:'booking_counts',input,toolCallId})}::jsonb),
      (${run},${card.id},${card.conversation_id},'tool.completed',${JSON.stringify({name:'booking_counts',toolCallId,isError:false,reportPeriod})}::jsonb)`;
}

test('an interrupted booking attempt shows no evidence until a delivered answer records its own', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Booking count?');
  const failed = await answer(first,'','failed');
  const reportPeriod={...period,timezone:'America/Denver'};
  await toolEvents(failed,first,{client_id:client},reportPeriod);
  await evidence(q,failed,'booking_counts',{client_id:client},reportPeriod,'from the failed run');
  const delivered = await answer(first,'There were 11 bookings.');
  const [message] = await q`select id from app.message where run_id=${delivered}`;
  const {saveArtifact,artifactViews} = await import('../src/artifacts');
  expect(await saveArtifact(q,user,chat,message!.id,true)).toBe(false);
  const next = await ask(chat,'Why did that change?');
  const before = await packText(q,next);
  expect(before).toContain('There were 11 bookings.');
  expect(before).not.toContain('```evidence');
  await toolEvents(delivered,first,{client_id:client},reportPeriod);
  await evidence(q,delivered,'booking_counts',{client_id:client},reportPeriod,'from the delivered run');
  expect(await saveArtifact(q,user,chat,message!.id,true)).toBe(true);
  await shown(next,'There were 11 bookings.','from the delivered run','timezone:"America/Denver"');
  expect(await packText(q,next)).not.toContain('from the failed run');
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    await hidden(next,'There were 11 bookings.');
    expect(await artifactViews(q,user,chat)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
});

test('a question about another client never sees the earlier client’s turn', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Private previous question with a contact id','mother',[client]);
  await evidence(q,await answer(source,'Mango had 5 bookings'),'booking_counts',{client_id:client},{...period,timezone:'UTC'});
  const next = await ask(chat,'Do the same for Second.','account_analyst',[second]);
  const handoff = await child(next,'meta_manager',second);
  for (const card of [next,handoff]) {
    const text = await hidden(card,'Mango had 5 bookings','Private previous question',client,'Mango Hand Car Wash');
    expect(text).toContain(HIDDEN_ANSWER_TEXT);
  }
  expect(await packText(q,{...next,acting_user_id:other})).toBe('');
  expect(await packText(q,{...next,conversation_id:different})).toBe('');
  await shown(await ask(chat,'Back to Mango','mother',[client]),'Mango had 5 bookings');
});

test('the pack does not depend on the API role reading the source inventory', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Bookings','account_analyst');
  await evidence(q,await answer(first,'Bookings by service'),'report',{name:'booking_breakdown',client_id:client});
  const next = await ask(chat,'Show as a table','account_analyst');
  await pg.exec('reset role; revoke select on app_private.connection_inventory from koup_agents_api; set role koup_agents_api');
  try {
    await shown(next,'Bookings by service','report booking_breakdown');
  } finally {
    await pg.exec('reset role; grant select on app_private.connection_inventory to koup_agents_api; set role koup_agents_api');
  }
});
