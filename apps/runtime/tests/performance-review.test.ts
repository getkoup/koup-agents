import { beforeAll, describe, expect, test } from 'bun:test';
import { followupContext } from '../src/clarification';
import { buildPrompt, type PromptCtx } from '../src/prompt';
import { completedReports, reportHistory, resolvedPeriod } from '../src/report-events';
import type { Row } from '../src/util';
import { reportFixture } from './report-fixture';

// Offline only: in-memory PGlite with the real schema and grants. The report
// itself is absent here, so results are synthetic report evidence.
const { q, user, other, client, second } = reportFixture();
const windows = {from:'2026-12-12',to:'2026-12-12',timezone:'America/Denver',compare:{from:'2026-12-11',to:'2026-12-11'}};
const week = {from:'2026-12-06',to:'2026-12-12',timezone:'America/Denver',compare:{from:'2026-11-29',to:'2026-12-05'}};
const review = (over: object = {}) => ({name:'performance_review',client_id:client,...over});
// The leading fields of a delivered result, followed by sections.
const output = (period: object, rest = ',"timezoneSource":"client","bookings":{"totals":{"created":6}}') =>
  JSON.stringify(period).slice(0,-1) + rest + '}';

beforeAll(async () => {
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','resolve_client'),('mother','route_to_agent'),
    ('account_analyst','resolve_client'),('account_analyst','handoff')`;
  await q`update app.client_roster set name='Mango Hand Car Wash' where client_id=${client}`;
});

describe('resolved review windows', () => {
  test('accept both windows, a named clock and the equal previous period from a full or truncated result', () => {
    expect(resolvedPeriod(output(windows),'review')).toEqual(windows);
    expect(resolvedPeriod(JSON.stringify({result:output(week)}),'review')).toEqual(week);
    // Hermes can cut the preview anywhere after the leading fields.
    expect(resolvedPeriod(output(windows).slice(0,140),'review')).toEqual(windows);
    expect(resolvedPeriod(JSON.stringify({result:output(windows)}).slice(0,160),'review')).toEqual(windows);
  });

  test('reject a missing, custom or unequal baseline, a long span, an offset clock or a cut window', () => {
    const {compare, ...single} = windows;
    for (const period of [
      single,
      {...windows, compare:{from:'2026-12-04',to:'2026-12-04'}},
      {...week, compare:{from:'2026-11-30',to:'2026-12-05'}},
      {from:'2026-12-05',to:'2026-12-12',timezone:'UTC',compare:{from:'2026-11-27',to:'2026-12-04'}},
      {...windows, timezone:'EST'}, {...windows, timezone:'+05:00'},
      {...windows, to:'2026-12-11'}, {...windows, from:'2026-02-30',to:'2026-02-30'},
    ]) {
      expect(resolvedPeriod(output(period),'review')).toBeUndefined();
      expect(resolvedPeriod(output(period).slice(0,140),'review')).toBeUndefined();
    }
    // A preview cut inside the comparison never becomes a single window.
    const text = output(windows);
    expect(resolvedPeriod(text.slice(0,text.indexOf('"compare"')+25),'review')).toBeUndefined();
    expect(resolvedPeriod(text.slice(0,text.indexOf('"compare"')-1),'review')).toBeUndefined();
    // Reordered or nested fields are not the delivered header.
    expect(resolvedPeriod('{"bookings":' + output(windows) + ',"x":"','review')).toBeUndefined();
  });
});

describe('completed review evidence', () => {
  let seq = 0;
  const events = (input: object | undefined, done: object, run = 'r1') => {
    const id = String(++seq);
    return [
      {seq:id, run_id:run, type:'tool.started', allowed:true, data:{name:'report', toolCallId:'t'+id, input}},
      {seq:String(++seq), run_id:run, type:'tool.completed', allowed:true, data:{name:'report', toolCallId:'t'+id, isError:false, ...done}},
    ] as Parameters<typeof completedReports>[0];
  };
  const chat = (e: ReturnType<typeof events>) => completedReports(e,true,true);

  test('a delivered review becomes one aggregate reference with both windows', () => {
    for (const done of [{reportPeriod:windows}, {outputPreview:output(windows).slice(0,140)},
      {reportPeriod:windows, outputPreview:output(windows)}]) {
      const [report] = chat(events(review(),done));
      expect(report?.input).toEqual({name:'performance_review',client_id:client});
      expect(report?.period).toEqual(windows);
    }
    expect(chat(events(review({from:'2026-12-12'}),{reportPeriod:windows}))).toHaveLength(1);
    expect(chat(events(review({to:'2026-12-12',timezone:'america/denver'}),{reportPeriod:windows}))).toHaveLength(1);
    expect(chat(events(review({from:week.from,to:week.to}),{reportPeriod:week}))).toHaveLength(1);
  });

  test('request-only, stale, contradicted, failed, ambiguous or widened evidence is never a reference', () => {
    const cases = [
      events(review({from:'2026-12-12',to:'2026-12-12',timezone:'America/Denver'}),{}),
      events(review(),{outputPreview:'{"error":"unavailable"}'}),
      events(review(),{reportPeriod:{...windows,compare:undefined}, outputPreview:output(windows)}),
      events(review(),{reportPeriod:{...windows,timezone:'Europe/London'}, outputPreview:output(windows)}),
      events(review(),{reportPeriod:windows, isError:true}),
      events(review(),{reportPeriod:windows, ambiguous:true}),
      events(review({from:'2026-12-11'}),{reportPeriod:windows}),
      events(review({from:'2026-12-06',to:'2026-12-12'}),{reportPeriod:windows}),
      events(review({timezone:'UTC'}),{reportPeriod:windows}),
      events(review({compare:'previous_period'}),{reportPeriod:windows}),
      events(review({statuses:['new']}),{reportPeriod:windows}),
      events(review({client_id:undefined}),{reportPeriod:windows}),
      events(undefined,{reportPeriod:windows}),
    ];
    for (const e of cases) expect(chat(e)).toEqual([]);
    const [start,end] = events(review(),{reportPeriod:windows});
    expect(chat([{...start!, allowed:false},end!])).toEqual([]);
    // Overlapping calls without distinct IDs are ambiguous together.
    const [a,b] = events(review(),{reportPeriod:windows}), [c,d] = events(review(),{reportPeriod:windows});
    for (const event of [a,b,c,d]) event!.data.toolCallId = null;
    expect(chat([a!,c!,b!,d!])).toEqual([]);
  });

  test('a review is chat context only, never an artifact, detail or record source', () => {
    const e = events(review(),{reportPeriod:windows});
    expect(completedReports(e)).toEqual([]);
    expect(completedReports(e,true)).toEqual([]);
    // Other reports in the same answer keep their existing behavior.
    const counts = events({name:'booking_counts',client_id:client},{reportPeriod:{...windows,compare:undefined}});
    expect(completedReports([...e,...counts],true,true).map(r => r.input.name)).toEqual(['performance_review','booking_counts']);
    expect(completedReports([...e,...counts],true).map(r => r.input.name)).toEqual(['booking_counts']);
  });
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
  const input = {messageId:parent.input.messageId,intent:'ask',text:'Review Mango yesterday'};
  const [card] = await q`select app_private.spawn_card(${parent.id},'account_analyst','question',
    ${selected},'Review',${JSON.stringify(input)}::jsonb,'user',${[selected]}::uuid[],true,
    ${parent.conversation_id},null,'agent','mother') as id`;
  return (await q`select * from app.card where id=${card!.id}`)[0]!;
}

async function answer(card:Row, reply:string, status='succeeded') {
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${run},${card.id},${card.agent_id},'fixture','fixture',${status},${nextTime()})`;
  await q`update app.card set status='done' where id=${card.id}`;
  if (status === 'succeeded') await q`insert into app.message(conversation_id,role,agent_id,run_id,card_id,content,created_at)
    values (${card.conversation_id},'assistant',${card.agent_id},${run},${card.id},${reply},${nextTime()})`;
  return run;
}

async function tool(run:string, input:object, done:object) {
  const toolCallId = crypto.randomUUID();
  const [start] = await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select r.id,c.id,c.conversation_id,'tool.started',${JSON.stringify({name:'report',input,toolCallId})}::jsonb
    from app.run r join app.card c on c.id=r.card_id where r.id=${run} returning seq`;
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
    select run_id,card_id,conversation_id,'tool.completed',${JSON.stringify({name:'report',toolCallId,isError:false,...done})}::jsonb
    from app.run_event where seq=${start!.seq}`;
  return Number(start!.seq);
}

const refs = async (card:Row) => (await followupContext(q,card)).recentReports ?? [];
const REPLY = 'Mango created 6 bookings yesterday, 2 fewer than the day before.';

async function reviewed(done: object = {reportPeriod:windows, outputPreview:output(windows).slice(0,500)}, status='succeeded') {
  const chat = await conversation();
  const first = await ask(chat,'How did Mango do yesterday, why did bookings change, and what should I do today?');
  const analyst = await route(first);
  await answer(first,'Asking the Analyst');
  const run = await answer(analyst,REPLY,status);
  const reportNumber = await tool(run,review(),done);
  return {chat, run, reportNumber, expected:[{reportNumber,name:'performance_review',client_id:client,...windows}]};
}

describe('“Which campaigns?” after a review', () => {
  test('a changed named calculation drops out without losing the independent review or its comparison', async () => {
    await q`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params,author_id)
      values ('calc.site_leads',1,'calculation','site leads','Only when the user names "site leads"',
        '{"metric":"leads","sources":["website"]}',${user})`;
    const {chat,run,expected} = await reviewed();
    const dates = {from:windows.from,to:windows.to};
    const calculation = {name:'calculation',client_id:client,...dates,
      calculation_name:'site leads',calculation_source:'agency' as const,calculation_version:1};
    const reportNumber = await tool(run,calculation,{reportPeriod:dates});
    // A comparison cannot be attached to a pin, nor a pin to an official report.
    await tool(run,{...calculation,compare:'previous_period'},{reportPeriod:dates});
    await tool(run,calculation,{reportPeriod:windows});
    await tool(run,calculation,{reportPeriod:dates,outputPreview:JSON.stringify(windows.compare)});
    await tool(run,{...calculation,name:'client_summary'},{reportPeriod:dates});
    const question = await ask(chat,'Which campaigns?');
    const analyst = await route(question);
    for (const card of [question,analyst]) {
      expect(await refs(card)).toEqual([{reportNumber,...calculation},...expected]);
    }
    // Coaching sees only the review. Neither report is a saved view.
    expect((await reportHistory(q,user,chat,{runs:[run]})).map(r=>r.input.name)).toEqual(['performance_review']);
    expect(await reportHistory(q,user,chat,{seq:reportNumber,forArtifact:true})).toEqual([]);
    await q`insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,params,author_id)
      values ('calc.site_leads',${client},1,'calculation','site leads','Only when the user names "site leads"',
        '{"metric":"leads","sources":["form"]}',${user})`;
    for (const card of [question,analyst]) expect(await refs(card)).toEqual(expected);
  });

  test('Mira and the routed Analyst receive only the client, clock and both windows', async () => {
    const {chat, expected} = await reviewed();
    const followup = await ask(chat,'Which campaigns?');
    const analyst = await route(followup);
    for (const card of [followup,analyst]) {
      const context = await followupContext(q,card);
      expect(context.recentReports).toEqual(expected);
      const prompt = buildPrompt(card,{...context,replyMode:'chat',actingName:'Member',actingRole:'account_manager',
        clientName:'Mango',clientOrdinal:1,dataAsOf:'2026-12-12'});
      expect(prompt).toContain(JSON.stringify(context.recentReports));
      expect(prompt).toContain('"compare":{"from":"2026-12-11","to":"2026-12-11"}');
      expect(prompt).not.toContain(REPLY);
      expect(prompt).not.toContain('timezoneSource":"client');
    }
    // Other people, clients and conversations never inherit it.
    expect(await refs({...followup,acting_user_id:other})).toEqual([]);
    expect(await refs(await route(followup,second))).toEqual([]);
    expect(await refs({...followup,conversation_id:await conversation()})).toEqual([]);
    // Everyday replies consult no business evidence.
    expect(await refs(await ask(chat,'Thanks!'))).toEqual([]);
  });

  test('undelivered, truncated-before-compare or forged evidence carries nothing', async () => {
    const text = output(windows);
    for (const [done,status] of [
      [{reportPeriod:windows}, 'failed'],
      [{outputPreview:text.slice(0,text.indexOf('"compare"')+20)}, 'succeeded'],
      [{reportPeriod:{...windows,compare:{from:'2026-12-04',to:'2026-12-04'}}}, 'succeeded'],
      [{}, 'succeeded'],
    ] as const) {
      const {chat} = await reviewed(done,status);
      expect(await refs(await ask(chat,'Which campaigns?'))).toEqual([]);
    }
    // A truncated preview with both windows intact still counts.
    const {chat, expected} = await reviewed({outputPreview:text.slice(0,150)});
    expect(await refs(await ask(chat,'Which campaigns?'))).toEqual(expected);
  });

  test('the follow-up rechecks report, route, source and client access each time', async () => {
    const {chat, expected} = await reviewed();
    const followup = await ask(chat,'Which campaigns?');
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
      for (const platform of ['ghl','meta']) {
        await q`update app.source_connection set enabled=false where platform=${platform}`;
        for (const card of [followup,analyst]) expect(await refs(card)).toEqual([]);
        await q`update app.source_connection set enabled=true where platform=${platform}`;
      }
      await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
      for (const card of [followup,analyst]) expect(await refs(card)).toEqual([]);
    } finally {
      await q`update app.source_connection set enabled=true where platform in ('ghl','meta')`;
      await q`delete from app.specialist_access where user_id=${user}`;
      await q`insert into app.user_client_access values (${user},${client}) on conflict do nothing`;
    }
    expect(await refs(followup)).toEqual(expected);
  });

  test('an artifact or record lookup never resolves a review', async () => {
    const {chat, reportNumber} = await reviewed();
    expect(await reportHistory(q,user,chat,{seq:reportNumber,forArtifact:true})).toEqual([]);
    expect(await reportHistory(q,user,chat,{seq:reportNumber})).toEqual([]);
  });
});

describe('performance review prompt guidance', () => {
  const ctx: PromptCtx = {actingName:'Member',actingRole:'account_manager',clientName:'Mango',clientOrdinal:1,dataAsOf:'2026-12-12'};
  const daily = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
  const card = (over: Record<string, unknown> = {}) =>
    ({id:'c1',kind:'question',origin:'user',agent_id:'mother',client_id:client,input:{text:daily},...over});
  const instructions = (prompt: string) => prompt.slice(0, prompt.lastIndexOf('\n---\n'));
  const GUIDE = 'prefer one report performance_review';
  const FOLLOW = 'For a follow-up to a performance_review reference';
  const reference = [{reportNumber:9,name:'performance_review',client_id:client,...windows}] as PromptCtx['recentReports'];
  const count = (s: string, part: string) => s.split(part).length - 1;

  test('Mira delegates once with intent and dates, keeps simple counts direct and has no keyword trigger', () => {
    const mira = instructions(buildPrompt(card(),ctx));
    expect(mira).toMatch(/delegate to account_analyst once with the full question, client, intent, any explicit dates and time zone/);
    expect(mira).toContain('booking_counts directly');
    expect(mira).toContain('without tools or delegation');
    expect(mira).not.toContain(GUIDE);
    expect(mira).not.toContain(FOLLOW);
    expect(mira).toBe(instructions(buildPrompt(card({input:{text:'Which campaigns?'}}),ctx)));
  });

  test('Mira routes a review follow-up with both windows only after a verified review reference', () => {
    const followup = instructions(buildPrompt(card({input:{text:'Which campaigns?'}}),{...ctx,replyMode:'chat',recentReports:reference}));
    expect(count(followup,FOLLOW)).toBe(1);
    expect(followup).toContain('only that client, its timezone and both dated windows (from/to and compare from/to)');
    expect(followup).toContain(JSON.stringify(reference));
    const booking = [{reportNumber:3,name:'booking_counts',client_id:client,from:'2026-12-12',to:'2026-12-12',timezone:'America/Denver'}] as PromptCtx['recentReports'];
    expect(instructions(buildPrompt(card(),{...ctx,replyMode:'chat',recentReports:booking}))).not.toContain(FOLLOW);
    expect(instructions(buildPrompt(card(),{...ctx,replyMode:'artifact',recentReports:reference}))).not.toContain(FOLLOW);
  });

  test('the Analyst gets one bounded review procedure for questions and chat handoffs', () => {
    for (const p of [
      instructions(buildPrompt(card({agent_id:'account_analyst'}),ctx)),
      instructions(buildPrompt(card({agent_id:'account_analyst',kind:'handoff',origin:'handoff',input:{brief:daily}}),{...ctx,replyMode:'chat'})),
      instructions(buildPrompt(card({agent_id:'account_analyst',input:{text:'Which campaigns?'}}),{...ctx,replyMode:'chat',recentReports:reference})),
    ]) {
      expect(count(p,GUIDE)).toBe(1);
      const start = p.indexOf(GUIDE);
      const block = p.slice(start, p.indexOf('For creative upload status', start));
      expect(block).toContain('Do not stitch other reports together');
      expect(block).toContain('No discovery or flexible query is needed');
      expect(block).not.toMatch(/query_data|describe_data|record_list/);
      expect(block).toContain('It adds the equal previous period itself');
      expect(block).toContain('A simple count stays a simple count');
      expect(block).toMatch(/new creations and current cancellations moved remaining/);
      expect(block).toContain('timezoneSource');
      expect(block).toContain('Meta spend and leads use ad account days');
      expect(block).toMatch(/UTC contact days and a bounded outbound search/);
      expect(block).toMatch(/incomplete window, unverified freshness, a zero or missing baseline, automation or the staff proxy as proof/);
      expect(block).toContain('keep the supported sections and name the gap');
      expect(block).toMatch(/observations first, then clearly labelled hypotheses, then one concrete next step/);
      expect(block).toContain('Take no action');
      expect(block).toMatch(/ad_breakdown fresh with level "campaign" for the same client, once for from\/to and once for the compare from\/to/);
      expect(block).toContain('Never guess credit or claim a campaign caused the change');
      expect(block).toContain('Pass timezone only when requested');
      expect(block).toContain('Do not stitch other reports together or retry a denied read through another report');
      expect(block).toContain('no percentage on a zero baseline');
      expect(p).toContain('For a separate booking comparison outside the review, use permitted booking_counts without dates');
    }
  });

  test('scheduled, artifact and other specialist cards are unchanged', () => {
    const system = instructions(buildPrompt(card({agent_id:'account_analyst',origin:'daily'}),{...ctx,actingRole:'system',actingName:'Scheduler'}));
    expect(system).not.toContain('performance_review');
    for (const agent_id of ['meta_manager','creative_head'])
      expect(instructions(buildPrompt(card({agent_id}),{...ctx,replyMode:'chat',recentReports:reference}))).not.toContain(GUIDE);
    for (const agent_id of ['mother','account_analyst']) {
      const p = instructions(buildPrompt(card({agent_id}),{...ctx,replyMode:'artifact'}));
      expect(p).not.toContain(GUIDE);
      expect(p).not.toContain(FOLLOW);
    }
  });
});
