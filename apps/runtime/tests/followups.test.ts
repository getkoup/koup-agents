import { beforeAll, expect, test } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { followupContext, repeatReportSource } from '../src/clarification';
import { sessionForRun } from '../src/chat-session';
import { buildPrompt } from '../src/prompt';
import type { Row } from '../src/util';
import { reportFixture } from './report-fixture';

const { pg, q, user, other, client, second, different } = reportFixture();
const period = {from:'2026-12-09',to:'2026-12-11'};
const campaign = {client_id:client,name:'ad_breakdown',level:'campaign' as const,statuses:['confirmed','showed'],limit:15,offset:30};

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','resolve_client'),('mother','route_to_agent'),
    ('account_analyst','resolve_client'),('account_analyst','handoff'),('meta_manager','resolve_client')`;
  await q`insert into app.handoff_rule values ('account_analyst','meta_manager')`;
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

async function ask(chat:string, text:string, agent='mother', scope:string[] | null=[client,second], repeatOf?:string) {
  const message = crypto.randomUUID();
  const sent = nextTime();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${user},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,input,interactive,created_at)
    values ('question',${agent},'Fixture','user',${user},${scope?.length===1 ? scope[0]! : null},${scope}::uuid[],
      ${chat},${JSON.stringify({messageId:message,text,repeatOf})}::jsonb,true,${sent}) returning *`;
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

async function refs(card:Row) {
  return (await followupContext(q,card)).recentReports ?? [];
}

test('a direct booking read carries its resolved clock through a queued investigation while reporting is authorized', async () => {
  const chat = await conversation();
  const prior = await ask(chat,'Bookings yesterday?','mother',[client]);
  const followup = await ask(chat,'Why did they fall?','mother',[client]);
  const run = await answer(prior);
  const date = { from:'2026-12-11', to:'2026-12-11', timezone:'America/Denver' };
  const reportNumber = await tool(run,{ client_id:client },{ reportPeriod:date },'booking_counts');
  const analyst = await child(followup,'account_analyst');
  const expected = [{ reportNumber, name:'booking_counts', client_id:client, ...date }];
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{query_data}')`;
  try {
    expect(await refs(followup)).toEqual(expected);
    expect(await refs(analyst)).toEqual(expected);
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect(await refs(analyst)).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    expect(await refs(followup)).toEqual([]);
    expect(await refs(analyst)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('a cancellation follow-up keeps both verified booking windows through routing and handoff', async () => {
  const chat = await conversation();
  const first = await ask(chat,'How did Mango bookings change yesterday?','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source);
  const question = await ask(chat,'And cancellations?','mother',[client]);
  const analyst = await child(question,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  const input = {name:'booking_counts',client_id:client,compare:'previous_period'};
  const dates = {from:'2025-03-09',to:'2025-03-09',timezone:'America/Denver'};
  const resolved = {...dates,compare:{from:'2025-03-08',to:'2025-03-08'}};
  const reportNumber = await tool(run,input,{reportPeriod:resolved});
  await tool(run,input,{reportPeriod:dates});
  await tool(run,{...input,compare:{}},{reportPeriod:dates});
  await tool(run,input,{reportPeriod:{...dates,from:'2025-03-08',compare:{from:'2025-03-06',to:'2025-03-07'}}});
  await tool(run,{...input,compare:{from:'2025-03-01',to:'2025-03-07'}},{reportPeriod:resolved});
  await tool(run,input,{reportPeriod:{...resolved,compare:{...resolved.compare,from:'2025-03-07'}}});
  await tool(run,{...input,from:'2025-03-10'},{reportPeriod:resolved});
  await tool(run,{...input,timezone:'UTC'},{reportPeriod:resolved});
  await tool(run,input,{reportPeriod:resolved,isError:true});
  const expected = [{...input,...resolved,reportNumber}];
  for (const card of [question,analyst,meta]) expect(await refs(card)).toEqual(expected);
  const prompt = buildPrompt(analyst,{recentReports:expected,clientName:'Mango',clientOrdinal:1,
    actingName:'Test',actingRole:'account_manager',dataAsOf:'2025-02-01'});
  expect(prompt).toContain('repeat both resolved windows');
  expect(prompt).toContain(JSON.stringify(resolved.compare));
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    expect(await refs(question)).toEqual([]);
    await q`delete from app.specialist_access where user_id=${user} and agent_id='mother'`;
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect(await refs(analyst)).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    expect(await refs(question)).toEqual([]);
    expect(await refs(meta)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id in ('mother','account_analyst')`;
  }
});

test('“Which campaigns?” carries the compared Denver windows and DM days with current grants and flags unsupported filters', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Compare Mango DM bookings that were not cancelled, daily in Denver time, for Dec 9–11','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango kept 7 non-cancelled bookings, up from 5.');
  const counts = {name:'booking_counts',client_id:client,...period,timezone:'America/Denver',compare:'previous_period'};
  const resolved = {...period,timezone:'America/Denver',compare:{from:'2026-12-06',to:'2026-12-08'}};
  const expected: Awaited<ReturnType<typeof refs>> = [{name:'booking_counts',client_id:client,...resolved,reportNumber:await tool(run,counts,{reportPeriod:resolved})}];
  for (const day of ['2026-12-09','2026-12-10','2026-12-11']) {
    const dm = {name:'booking_breakdown',client_id:client,dimension:'source' as const,from:day,to:day};
    expected.unshift({...dm,reportNumber:await tool(run,dm,{reportPeriod:{from:day,to:day}})});
  }
  // An everyday message in the same chat gets no business evidence.
  const thanks = await ask(chat,'Thanks!','mother',[client]);
  expect(await refs(thanks)).toEqual([]);
  await q`delete from app.card where id=${thanks.id}`;
  await q`delete from app.message where id=${thanks.input.messageId}`;
  const question = await ask(chat,'Which campaigns?','mother',[client]);
  const analyst = await child(question,'account_analyst');
  const base = {clientName:'Mango',clientOrdinal:1,actingName:'Test',actingRole:'account_manager',dataAsOf:'2026-12-12'};
  const coordinator = buildPrompt(question,{...base,recentReports:await refs(question)});
  expect(coordinator).toContain('Ask account_analyst to run ad_breakdown');
  const carried = await refs(analyst);
  expect(carried).toEqual(expected);
  expect(await refs(question)).toEqual(expected);
  const prompt = buildPrompt(analyst,{...base,recentReports:carried});
  for (const text of [JSON.stringify(carried),'once per dated window','every status except "cancelled"',
    'accepts no timezone, daily grouping or source filter','Meta spend and leads use ad account days',
    'agency days and count only verified campaign matches','which requested clock, daily grouping or filter is unsupported',
    'Never change a clock silently, credit a campaign from a DM label or join sources yourself']) expect(prompt).toContain(text);
  for (const text of ['Ask account_analyst to run','Mango kept']) expect(prompt).not.toContain(text);
  try {
    // A partial grant keeps references only within the remaining permissions.
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data,describe_data}')`;
    await q`update app.source_connection set enabled=false where platform='meta'`;
    for (const card of [question,analyst]) expect(await refs(card)).toEqual(expected);
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{route_to_agent}')`;
    // Without the route the coordinator and its routed Analyst lose the carried windows.
    for (const card of [question,analyst]) expect(await refs(card)).toEqual([]);
    // A revocation removes every carried window and filter.
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user} and agent_id='account_analyst'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id='mother'`;
    for (const card of [question,analyst]) expect(await refs(card)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id in ('mother','account_analyst')`;
  }
});

test('queued question and its specialists inherit only the earlier completed turn, even when its handoff ran later',async()=>{
  const chat = await conversation();
  const old = await ask(chat,'Unrelated earlier report','account_analyst');
  await tool(await answer(old),{...campaign,offset:1});
  const original = await ask(chat,'Compare campaign bookings');
  const queued = await ask(chat,'Add revenue');
  const later = await ask(chat,'Later request','account_analyst');
  const analyst = await child(original,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  await answer(original,'Asking the Analyst');
  await answer(analyst,'Checking with Meta');
  await tool(await answer(meta,'','failed'),{...campaign,offset:2});
  const run = await answer(meta,'Private result must stay in the transcript');
  const reportNumber = await tool(run,{...campaign,extra:'Do not repeat'},{reportPeriod:period,outputPreview:'Private preview'});
  await tool(run,{...campaign,client_id:second});
  await tool(run,{...campaign,limit:1},{isError:true});
  await tool(run,{...campaign,offset:5},{ambiguous:true});
  await tool(await answer(later),{...campaign,offset:3});
  await tool(await answer(await ask(different,'Other chat','account_analyst')),{...campaign,offset:4});
  const expected = [{...campaign,...period,reportNumber}];
  expect(await refs(queued)).toEqual(expected);
  const routed = await child(queued,'account_analyst');
  const handoff = await child(routed,'meta_manager');
  await tool(await answer(routed),{...campaign,offset:6});
  expect(await refs(routed)).toEqual(expected);
  expect(await refs(handoff)).toEqual(expected);
  expect(await refs(await child(queued,'account_analyst',second))).toEqual([]);
  expect(await refs({...queued,acting_user_id:other})).toEqual([]);
  expect(await refs({...queued,client_scope:[]})).toEqual([]);
  expect(await refs({...queued,conversation_id:different})).toEqual([]);
  expect(await refs({...handoff,origin:'daily'})).toEqual([]);
  await q`update app.source_connection set enabled=false where platform='meta'`;
  try {
    expect(await refs(queued)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
  }
});

test('the recipient, report source, enabled tools, user grants and effective scopes must all agree',async()=>{
  const chat = await conversation();
  const original = await ask(chat,'Book appointments','account_analyst',null);
  const run = await answer(original);
  await tool(run,{name:'record_list',entity:'contact',client_id:client});
  await tool(run,{name:'booking_breakdown',dimension:'service',client_id:client});
  await tool(run,{...campaign,client_id:second});
  await tool(run,{...campaign,client_id:other});
  const current = await ask(chat,'Repeat for this client','mother',[client]);
  const limited = await child(current,'account_analyst');
  expect((await refs(current)).map(r=>r.name)).toEqual(['booking_breakdown','record_list']);
  expect((await refs(limited)).map(r=>r.name)).toEqual(['booking_breakdown','record_list']);
  const broken = await child(current,'account_analyst',second);
  expect(await refs(broken)).toEqual([]);
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{query_data}')`;
  try {
    expect((await refs(current)).map(r=>r.name)).toEqual(['booking_breakdown']);
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect(await refs(current)).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    expect(await refs(current)).toEqual([]);
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    expect(await refs(current)).toEqual([]);
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('cancelled, failed, undelivered or denied questions never fall back to an unrelated older report',async()=>{
  const chat = await conversation();
  for (const state of ['failed','cancelled','undelivered','denied'] as const) {
    await tool(await answer(await ask(chat,'Older','account_analyst')),campaign);
    const source = await ask(chat,'Last question','account_analyst');
    if (state==='denied') await q`delete from app.card where id=${source.id}`;
    else await tool(await answer(source,'',state==='undelivered'?'succeeded':state),campaign);
    expect(await refs(await ask(chat,'Add revenue'))).toEqual([]);
  }
});

test('only the five latest validated references survive, preserving resolved defaults and dropping unknown dates',async()=>{
  const chat = await conversation();
  const run = await answer(await ask(chat,'Campaign pages','account_analyst'));
  for (let offset=0;offset<7;offset++) await tool(run,{name:'ad_breakdown',client_id:client,offset});
  await tool(run,{...campaign,offset:10},{});
  await tool(run,{...campaign,level:'private answer text'});
  const reports = await refs(await ask(chat,'Repeat'));
  expect(reports.map(r=>r.offset)).toEqual([6,5,4,3,2]);
  expect(reports[0]).toMatchObject({...period,statuses:[...BOOKING_STATUSES],level:'ad'});
});

const question = 'Compare campaigns, bookings and spend Dec 9–11 for Mangoo.';
const noMatch = {outputPreview:JSON.stringify({result:JSON.stringify({matches:[],reply_if_empty:'Private tool text'})})};

test('a queued correction follows a paraphrased specialist lookup back to its question, even across a handoff',async()=>{
  const chat = await conversation();
  const source = await ask(chat,'Campaign status','account_analyst');
  const wrong = await ask(chat,question);
  const corrected = await ask(chat,'Mango Hand Car Wash.');
  const later = await ask(chat,'Unrelated future request','account_analyst');
  const run = await answer(source);
  const reportNumber = await tool(run,campaign);
  await tool(run,{...campaign,client_id:second},{reportPeriod:{...period,from:'2026-12-04'}});
  await tool(await answer(later),{...campaign,offset:10});
  const lookup = await child(wrong,'account_analyst',null);
  const refusal = await answer(lookup,'I couldn’t find Mangoo in the roster. Which account did you mean?');
  await tool(refusal,{query:'Mangoo'},noMatch,'resolve_client');
  // The routing notice arrives last. Unless tied to the child's run it is irrelevant.
  await answer(wrong,'Asking the Analyst');
  const analyst = await child(corrected,'account_analyst');
  const meta = await child(analyst,'meta_manager');
  for (const card of [corrected,analyst,meta]) {
    const ctx = await followupContext(q,card);
    expect(ctx.clarification).toEqual({request:question,previousPeriod:period});
    expect(ctx.recentReports).toEqual([{...campaign,...period,reportNumber}]);
    const prompt = buildPrompt(card,{...ctx,clientName:null,clientOrdinal:null,dataAsOf:null,
      actingRole:'account_manager',actingName:'Member',replyMode:'chat'});
    expect(prompt).toContain(question);
    expect(prompt).toContain(period.from);
    expect(prompt).toContain('Never infer authorization');
    expect(prompt).not.toContain('Private tool text');
    expect(prompt).not.toContain(second);
  }
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{report}')`;
  try {
    expect(await followupContext(q,corrected)).toEqual({clarification:{request:question},recentReports:[]});
    await q`update app.specialist_access set disabled_tools='{resolve_client}' where user_id=${user}`;
    expect(await followupContext(q,corrected)).toEqual({});
  } finally {
    await q`delete from app.specialist_access where user_id=${user}`;
  }
});

test('a no-match reply with changed punctuation or case needs an empty resolver result',async()=>{
  const chat = await conversation();
  for (const reply of ['No client by that name in your accounts', 'NO CLIENT BY THAT NAME IN YOUR ACCOUNTS.']) {
    const run = await answer(await ask(chat,question),reply);
    const correction = await ask(chat,'Mango Hand Car Wash');
    expect(await followupContext(q,correction)).toEqual({});
    await tool(run,{query:'Mangoo'},noMatch,'resolve_client');
    expect((await followupContext(q,correction)).clarification?.request).toBe(question);
  }
});

test('legacy no-match replies work for a reordered name while a new request or a different scope starts clean',async()=>{
  const chat = await conversation();
  const miss = async () => answer(await ask(chat,question,'mother',[client]),'No client by that name in your accounts.');
  await miss();
  const correction = await ask(chat,'I meant Mango Car Hand Wash','account_analyst');
  expect((await followupContext(q,correction)).clarification?.request).toBe(question);
  await miss();
  expect(await followupContext(q,await ask(chat,'Write a poem'))).toEqual({});
  await miss();
  expect(await followupContext(q,await ask(chat,'Second'))).toEqual({});
  await miss();
  expect(await followupContext(q,await ask(chat,'Mango','mother',[second]))).toEqual({});
  await miss();
  await answer(await ask(chat,'Other question'),'Yes');
  expect(await followupContext(q,await ask(chat,'Mango'))).toEqual({});
});

test('an access denial, a successful match, or a failed or ambiguous attempt cannot reinstate the previous request',async()=>{
  const chat = await conversation();
  for (const state of ['denied','found','later match','error','ambiguous','assignment','failed run','unpaired']) {
    const original = await ask(chat,question);
    const run = await answer(original,'No client by that name in your accounts.',state==='failed run' ? 'failed':'succeeded');
    const output = {outputPreview:JSON.stringify({matches:[{client_id:client}]})};
    const call = await tool(run,{query:'Mangoo'},state==='found' ? output :
      {...noMatch,isError:state==='error',ambiguous:state==='ambiguous'},state==='denied'?'route_to_agent':'resolve_client');
    if (state==='later match') await tool(run,{query:'Mango'},output,'resolve_client');
    if (state==='unpaired') await q`update app.run_event set data=data-'toolCallId' where seq=${call}`;
    const current = await ask(chat,'Mango Hand Car Wash');
    if (state==='assignment') await q`update app.card set input=input||'{"intent":"assign"}'::jsonb where id=${current.id}`;
    expect(await followupContext(q,current)).toEqual({});
  }
});

test('ordinary sessions require the same effective client set, and retry checkpoints belong to just one card',async()=>{
  const chat = await conversation();
  const first = await ask(chat,'First question','account_analyst');
  const session = (card:Row) => sessionForRun(q,card,1);
  const { fingerprint, pendingKey } = await session(first);
  await q`insert into app.agent_session(conversation_id,agent_id,hermes_session_id,access_fingerprint)
    values (${chat},'account_analyst','fixture-session',${fingerprint})`;
  const next = await ask(chat,'Queued question','account_analyst',[second,client]);
  expect((await session(next)).resume).toBe('fixture-session');
  expect((await session({...next,client_scope:[client]})).resume).toBeNull();
  expect((await session({...next,client_id:client})).resume).toBeNull();
  expect((await session({...next,client_scope:null})).resume).toBeNull();
  expect((await session({...next,interactive:false,kind:'daily_run'})).resume).toBeNull();
  const retry = {...first,attempts:2};
  expect((await session(retry)).recovery).toEqual({resumed:false,tools:[]});
  const run = await answer(first,'','failed');
  await q`update app.run set hermes_session_id='fixture-session' where id=${run}`;
  await tool(run,{query:'Mango'}, {}, 'resolve_client');
  await tool(run,{query:'Other'},{ambiguous:true},'resolve_client');
  await tool(run,{},{isError:true},'list_clients');
  await q`update app.agent_session set access_fingerprint=${pendingKey} where conversation_id=${chat}`;
  expect((await session(retry)).recovery).toEqual({resumed:true,tools:['resolve_client']});
  expect((await session({...first,attempts:1,last_error:'kill_switch'})).resume).toBe('fixture-session');
  expect((await session(next)).resume).toBeNull();
  expect((await session({...next,attempts:2})).resume).toBeNull();
  expect((await session({...retry,client_scope:[second]})).resume).toBeNull();
  await tool(run,campaign);
  expect((await session(retry)).resume).toBeNull();
  await q`update app.owner_options set access_revision=access_revision+1`;
  expect((await session(retry)).recovery).toEqual({resumed:false,tools:[]});
});

test('an unavailable source cannot strand dispatch or restore a report through a session or retry',async()=>{
  const chat = await conversation();
  const first = await ask(chat,'Bookings','account_analyst');
  await tool(await answer(first),{name:'booking_breakdown',client_id:client});
  const next = await ask(chat,'Show as a table','account_analyst');
  const { fingerprint, pendingKey } = await sessionForRun(q,next,1);
  await q`insert into app.agent_session(conversation_id,agent_id,hermes_session_id,access_fingerprint)
    values (${chat},'account_analyst','known-session',${fingerprint})`;
  const ready = await sessionForRun(q,next,1);
  expect(ready.resume).toBe('known-session');
  expect(ready.followup?.recentReports).toHaveLength(1);
  await pg.exec('reset role; revoke select on app_private.connection_inventory from koup_agents_api; set role koup_agents_api');
  try {
    await expect(followupContext(q,next)).rejects.toThrow(/permission denied/);
    const fresh = await sessionForRun(q,next,1);
    expect(fresh.resume).toBeNull();
    expect(fresh.followup).toBeUndefined();
    expect(fresh.chatSession).toBe(true);
    await q`update app.agent_session set access_fingerprint=${pendingKey} where conversation_id=${chat}`;
    const retry = await sessionForRun(q,{...next,attempts:2},1);
    expect(retry.resume).toBeNull();
    expect(retry.recovery).toEqual({resumed:false,tools:[]});
  } finally {
    await pg.exec('reset role; grant select on app_private.connection_inventory to koup_agents_api; set role koup_agents_api');
  }
});

test('an ordinary question after bookings needs no source inventory checks', async () => {
  const chat = await conversation();
  const previous = await ask(chat,'Booking count?');
  await tool(await answer(previous),{client_id:client},{reportPeriod:{...period,timezone:'UTC'}},'booking_counts');
  const ordinary = await ask(chat,'What is 2 + 2?');
  let businessQueries = 0;
  const spy = new Proxy(q, {apply(target, receiver, args) {
    const query = Array.isArray(args[0]) ? args[0].join(' ') : '';
    if (/connection_complete|connection_inventory|koup_data|source_connection|app\.run_event e join app\.run r/.test(query)) businessQueries++;
    return Reflect.apply(target, receiver, args);
  }});
  for (const text of ['What is 2 + 2?', 'Now what is 2 + 2?', 'Add 2 and 2', 'Please divide 4 by 2.',
    'Who created Python?', 'What does UTC mean?', 'Convert 9 AM UTC to IST', 'In invalid/calendar?', 'Who created America/Port-au-Prince?']) {
    expect(await followupContext(spy, {...ordinary,input:{...ordinary.input,text}})).toEqual({});
  }
  expect(businessQueries).toBe(0);
  for (const text of ['In UTC?', 'Cancellations?', 'In Asia/Kolkata?', 'Add 2 to that',
    'How many were cancelled?', 'How many were created?', 'Cancelled only?', 'In America/Port-au-Prince?',
    'How many have been deleted?', 'In America/Argentina/Buenos_Aires?']) {
    const refs = await followupContext(spy,{...ordinary,input:{...ordinary.input,text}});
    expect(refs.recentReports).toMatchObject([{name:'booking_counts',client_id:client,...period,timezone:'UTC'}]);
  }
  expect(businessQueries).toBeGreaterThan(0);
});

test('short evidence and confidence follow-ups carry only authorized report references', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Mango bookings Dec 9–11?','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango had 1739 confirmed bookings worth $48,213.');
  const input = {name:'booking_counts',client_id:client,...period,timezone:'UTC'};
  const expected = [{...input,reportNumber:await tool(run,input,{reportPeriod:{...period,timezone:'UTC'}})}];
  const latest = await ask(chat,'Source?','mother',[client]);
  const base = {clientName:'Mango',clientOrdinal:1,actingName:'Test',actingRole:'account_manager',
    dataAsOf:null,replyMode:'chat' as const};
  const guidance = 'If the user asks how sure you are or where a figure came from';
  let inventoryReads = 0;
  const spy = new Proxy(q, {apply(target, receiver, args) {
    const query = Array.isArray(args[0]) ? args[0].join(' ') : '';
    if (/connection_complete|connection_inventory|koup_data|source_connection|app\.run_event e join app\.run r/.test(query)) inventoryReads++;
    return Reflect.apply(target, receiver, args);
  }});
  const as = (text:string) => ({...latest,input:{...latest.input,text}});
  for (const text of ['What is a primary source?', 'How sure are you about the weather?', 'Who created Python?',
    'How sure are you about where the weather forecast came from?', 'Agent, how sure are you about where the weather forecast came from?',
    'How sure are you about where the data came from in a history textbook?',
    'What is 2 + 2?', 'Sources of vitamin D?', 'How was Python created?', 'Where did you get your shoes?',
    'How was pi calculated?', 'Are you sure about Paris being the capital?', 'Source? What is a primary source?']) {
    const context = await followupContext(spy,as(text));
    expect(context).toEqual({});
    const prompt = buildPrompt(as(text),{...base,...context});
    expect(prompt).not.toContain('how sure you are or where a figure came from');
    expect(prompt).not.toContain('Recent authorized report references');
  }
  expect(inventoryReads).toBe(0);
  const originQuestions = ['How sure are you about where the data came from?', 'Agent, how sure are you about where the data came from?'];
  const followups = [...originQuestions, 'Source?', 'Sources?', 'What is your source?', 'Evidence?', 'How sure are you?', 'Are you sure?',
    'How confident are you?', 'Where did you get the figure?', 'Where did those numbers come from?',
    'How was it calculated?', 'How was the total calculated?', 'How did you calculate the figure?', 'How did you count?',
    'How sure are you? Where did you get the figure?'];
  for (const text of followups) {
    const context = await followupContext(spy,as(text));
    expect(context.recentReports, text).toEqual(expected);
    const prompt = buildPrompt(as(text),{...base,...context});
    expect(prompt).toContain(guidance);
    expect(prompt).toContain(JSON.stringify(context.recentReports));
    // Parameters only: never the previous answer's prose, numbers or result payload.
    expect(prompt).not.toMatch(/Mango had|1739 confirmed|\$48,213|Checking with Analyst/);
  }
  expect(inventoryReads).toBeGreaterThan(0);
  const analyst = await child(latest,'account_analyst');
  const routed = await followupContext(q,analyst);
  expect(routed.recentReports).toEqual(expected);
  expect(buildPrompt(analyst,{...base,...routed})).toContain(guidance);
  async function checkRevoked() {
    for (const card of [latest,analyst,...originQuestions.map(as)]) {
      const context = await followupContext(q,card);
      expect(context.recentReports ?? []).toEqual([]);
      const prompt = buildPrompt(card,{...base,...context});
      expect(prompt).not.toContain(guidance);
      expect(prompt).not.toContain('Recent authorized report references');
    }
  }
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    await checkRevoked();
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    await checkRevoked();
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await refs(latest)).toEqual(expected);
});

test('short vehicle, deposit and attribution follow-ups keep only authorized daily and campaign references', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Daily analysis for Mango Dec 9–11 and which campaigns drove bookings?','mother',[client]);
  const source = await child(first,'account_analyst');
  await answer(first,'Checking with Analyst');
  const run = await answer(source,'Mango had 42 bookings worth $9,310 from Spring Promo.');
  const counts = {name:'booking_counts',client_id:client,...period,timezone:'UTC'};
  const campaigns = {name:'ad_breakdown',client_id:client,level:'campaign' as const,...period,
    statuses:BOOKING_STATUSES.filter(status=>status!=='cancelled')};
  const expected = [
    {...campaigns,reportNumber:0},
    {...counts,reportNumber:await tool(run,counts,{reportPeriod:{...period,timezone:'UTC'}})},
  ];
  expected[0]!.reportNumber = await tool(run,campaigns);
  const latest = await ask(chat,'What car models?','mother',[client]);
  const base = {clientName:'Mango',clientOrdinal:1,actingName:'Test',actingRole:'account_manager',
    dataAsOf:null,replyMode:'chat' as const};
  const guidance = 'no vehicle or model, deposit note, first-touch or cross-channel conflict fields';
  let businessQueries = 0;
  const spy = new Proxy(q, {apply(target, receiver, args) {
    const query = Array.isArray(args[0]) ? args[0].join(' ') : '';
    if (/connection_complete|connection_inventory|koup_data|source_connection|app\.run_event e join app\.run r/.test(query)) businessQueries++;
    return Reflect.apply(target, receiver, args);
  }});
  const as = (text:string) => ({...latest,input:{...latest.input,text}});
  for (const text of ['What car models does Toyota make?', 'How do bank deposits work?', 'Which models are best for beginners?',
    'What is first touch attribution?', 'Was there conflicting attribution in the 2020 election?', 'Any deposits at my bank?',
    'What models of car are reliable?']) {
    const context = await followupContext(spy,as(text));
    expect(context).toEqual({});
    const prompt = buildPrompt(as(text),{...base,...context});
    expect(prompt).not.toContain(guidance);
    expect(prompt).not.toContain('Recent authorized report references');
  }
  expect(businessQueries).toBe(0);
  for (const text of ['What car models?', 'Which models?', 'Any vehicle models?', 'Any deposits?', 'Any deposit notes?',
    'Were there any deposits?', 'Was there conflicting attribution?', 'Any attribution conflicts?', 'First touch?',
    'What was the first touch?', 'And any deposits?']) {
    const context = await followupContext(spy,as(text));
    expect(context.recentReports).toEqual(expected);
    const prompt = buildPrompt(as(text),{...base,...context});
    for (const part of [guidance, JSON.stringify(context.recentReports), 'offer an authorized service breakdown or expected booking value',
      'Never guess models from services or notes, treat a deposit as received, or say an exact stored match rules out conflict',
      'across the selected statuses', 'not commission revenue from confirmed or showed bookings']) expect(prompt).toContain(part);
    // Parameters only: never the previous answer's prose, figures or names.
    expect(prompt).not.toMatch(/Mango had|42 bookings|\$9,310|Spring Promo|Checking with Analyst/);
  }
  expect(businessQueries).toBeGreaterThan(0);
  const analyst = await child(as('Any deposits?'),'account_analyst');
  const routed = await followupContext(q,analyst);
  expect(routed.recentReports).toEqual(expected);
  expect(buildPrompt(analyst,{...base,...routed})).toContain(guidance);
  async function checkRevoked() {
    for (const card of [as('Any deposits?'),analyst]) {
      const context = await followupContext(q,card);
      expect(context.recentReports ?? []).toEqual([]);
      const prompt = buildPrompt(card,{...base,...context});
      expect(prompt).not.toContain(guidance);
      expect(prompt).not.toContain('Recent authorized report references');
    }
  }
  try {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
    await checkRevoked();
    await q`delete from app.specialist_access where user_id=${user}`;
    await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
    await checkRevoked();
  } finally {
    await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await refs(as('Was there conflicting attribution?'))).toEqual(expected);
});

test('an interrupted direct booking attempt must fetch new evidence on retry', async () => {
  const chat = await conversation();
  const first = await ask(chat,'Booking count?');
  const {pendingKey} = await sessionForRun(q,first,1);
  const failed = await answer(first,'','failed');
  await q`update app.run set hermes_session_id='old' where id=${failed}`;
  await q`insert into app.agent_session(conversation_id,agent_id,hermes_session_id,access_fingerprint)
    values (${chat},'mother','old',${pendingKey})`;
  const reportPeriod={...period,timezone:'America/Denver'};
  await tool(failed,{client_id:client},{reportPeriod},'booking_counts');
  const retry = await sessionForRun(q,{...first,attempts:2},1);
  expect(retry.resume).toBeNull();
  expect(retry.recovery).toEqual({resumed:false,tools:[]});
  const delivered = await answer(first);
  const [message] = await q`select id from app.message where run_id=${delivered}`;
  const {saveArtifact,artifactViews} = await import('../src/artifacts');
  expect(await saveArtifact(q,user,chat,message!.id,true)).toBe(false);
  const reportNumber = await tool(delivered,{client_id:client},{reportPeriod},'booking_counts');
  expect(await saveArtifact(q,user,chat,message!.id,true)).toBe(true);
  const next = await ask(chat,'Why did that change?');
  expect(await refs(next)).toEqual([{name:'booking_counts',client_id:client,reportNumber,...reportPeriod}]);
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    expect(await refs(next)).toEqual([]);
    expect(await artifactViews(q,user,chat)).toEqual([]);
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
});

test('confirmed repeat waits for the preceding report and carries only verified new-client parameters', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Private previous question with a contact id','mother',[client]);
  const body = { content:'Do the same for Second.', clientId:second, repeatFromClientId:client };
  const repeatOf = await repeatReportSource(q,user,chat,body);
  expect(repeatOf).toBeDefined();
  const next = await ask(chat,body.content,'mother',[second],repeatOf);
  expect(JSON.stringify(next.input)).not.toContain(source.id);
  expect(JSON.stringify(next.input)).not.toContain(client);
  expect(await followupContext(q,next)).toEqual({});
  const future = await ask(chat,'Future report','account_analyst',[client]);
  await tool(await answer(future),{ ...campaign, offset:44 });
  const analyst = await child(source,'account_analyst');
  await answer(source,'Routed');
  const run = await answer(analyst,'Private result');
  await tool(run,{...campaign,raw:'Private secret', update_of:42},{reportPeriod:period,outputPreview:'Private preview'});
  await tool(run,{...campaign,client_id:second});
  await tool(run,{...campaign,offset:1},{ambiguous:true});
  const expected = { repeatReports:[{...campaign,...period,client_id:second}] };
  const recipient = await child(next,'account_analyst',second);
  const handoff = await child(recipient,'meta_manager',second);
  for (const live of [next,recipient,handoff]) {
    const result = await followupContext(q,live);
    expect(result).toEqual(expected);
    const prompt = buildPrompt(live,{...result,clientName:'Second',clientOrdinal:2,dataAsOf:null,
      actingRole:'account_manager',actingName:'Member',replyMode:'chat'});
    expect(prompt).toContain(second);
    expect(prompt).toContain(period.from);
    expect(prompt).not.toContain(client);
    expect(prompt).not.toContain('Private previous question');
    expect(prompt).not.toContain('Private result');
    expect(prompt).not.toContain('Private preview');
  }
  expect(await followupContext(q,await child(next,'account_analyst',client))).toEqual({});
  expect(await followupContext(q,{...next,acting_user_id:other})).toEqual({});
  expect(await followupContext(q,{...next,conversation_id:different})).toEqual({});
});

test('a switched booking report preserves its resolved clock and rechecks both clients and the new recipient', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Bookings yesterday','mother',[client]);
  const clock = {...period,timezone:'America/Denver'};
  await q`insert into app.agent_tool values ('mother','booking_counts') on conflict do nothing`;
  await tool(await answer(source),{client_id:client},{reportPeriod:clock},'booking_counts');
  const body = { content:'Repeat that for #2', clientId:second, repeatFromClientId:client };
  const next = await ask(chat,body.content,'account_analyst',[second],await repeatReportSource(q,user,chat,body));
  const expected = { repeatReports:[{name:'booking_counts',...clock,client_id:second}] };
  expect(await followupContext(q,next)).toEqual(expected);
  for (const id of [client,second]) {
    const [account] = await q`select id from app_private.connection_inventory where platform='ghl' and client_id=${id}`;
    await q`insert into app.source_account_access(account_id,enabled,updated_by) values (${account!.id},false,${user})`;
    try {
      expect(await followupContext(q,next)).toEqual({repeatReports:[]});
    } finally {
      await q`delete from app.source_account_access where account_id=${account!.id}`;
    }
    await q`delete from app.user_client_access where user_id=${user} and client_id=${id}`;
    try {
      expect(await followupContext(q,next)).toEqual({});
    } finally {
      await q`insert into app.user_client_access values (${user},${id})`;
    }
  }
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  try {
    expect(await followupContext(q,next)).toEqual({repeatReports:[]});
  } finally {
    await q`delete from app.specialist_access where user_id=${user}`;
  }
  expect(await followupContext(q,next)).toEqual(expected);
});

test('no cross-client report without a matching confirmed repeat of the last eligible question', async () => {
  const chat = await conversation();
  const source = await ask(chat,'Previous','account_analyst',[client]);
  await tool(await answer(source),campaign);
  const body = { content:'Do the same for Second', clientId:second, repeatFromClientId:client };
  for (const override of [
    { content:'What is 2+2?' }, { content:'Repeat for Hidden Co' }, { content:'"Do the same for Second"' },
    { clientId:other }, { repeatFromClientId:other }, { repeatFromClientId:undefined }, { artifactSourceId:crypto.randomUUID() },
  ]) expect(await repeatReportSource(q,user,chat,{...body,...override})).toBeUndefined();
  expect(await repeatReportSource(q,other,chat,body)).toBeUndefined();
  expect(await repeatReportSource(q,user,different,body)).toBeUndefined();
  const oldBinding = await repeatReportSource(q,user,chat,body);
  expect(oldBinding).toBeDefined();
  expect(await followupContext(q,await ask(chat,body.content,'mother',[second]))).toEqual({});
  const declined = await ask(chat,'Other turn','account_analyst',[client]);
  await answer(declined,'','cancelled');
  expect(await followupContext(q,await ask(chat,body.content,'mother',[second],oldBinding))).toEqual({});
  const multi = await ask(chat,'Across clients','account_analyst');
  await tool(await answer(multi),campaign);
  expect(await repeatReportSource(q,user,chat,body)).toBeUndefined();
});
