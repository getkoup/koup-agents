import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import type { PreferenceHistory } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { artifactAtDispatch, saveArtifact } from '../src/artifacts';
import { buildContextPack } from '../src/context/pack';
import { clientPreference } from '../src/preferences';
import { chatCoaching } from '../src/coaching';
import { renderTurnContext } from '../src/prompt/turn-context';
import { promptInput } from './prompt-input';
import { FakeRunner } from '../src/runner/fake';
import { evidence, HIDDEN_ANSWER_TEXT, packText } from './pack-helpers';
import { reportFixture } from './report-fixture';

const { pg, q, user, other, client, second, chat, different } = reportFixture();
const owner = crypto.randomUUID();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90 } as unknown as Config;
const app = createApp(cfg, new FakeRunner());

// Support the transaction and nested SQL fragment used by the real message
// endpoint (including its stream cursor lock) against this in-memory fixture.
function query(conn: Transaction | typeof pg) {
  return Object.assign((parts: TemplateStringsArray, ...args: unknown[]) => {
    const render = (params: unknown[]): string => parts.reduce((sql, part, i) => {
      const v = args[i - 1];
      const slot = v && typeof v === 'object' && 'render' in v && typeof v.render === 'function'
        ? v.render(params) : '$' + params.push(v);
      return sql + slot + part;
    });
    return { render, then(resolve: (rows: unknown[]) => void, reject: (err: unknown) => void) {
      const params: unknown[] = [];
      conn.query(render(params), params).then(result => resolve(result.rows), reject);
    } };
  }, { json: JSON.stringify });
}
let restore: () => void;
beforeAll(async () => {
  const sql = Object.assign(query(pg), {
    begin: (fn: (tx: ReturnType<typeof query>) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
  });
  const mock = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  restore = () => mock.mockRestore();
  await q`insert into app.agent_tool values ('mother','ask_specialist')`;
  await q`insert into app.app_user(id,handle,display_name,role,can_kill_switch) values (${owner},'owner','Owner','owner',true)`;
});

afterAll(() => restore?.());

async function call<T = PreferenceHistory>(as: string, path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, as), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  if (method === 'GET' && path.startsWith('/persona') && status === 200) expect(res.headers.get('cache-control')).toContain('no-store');
  return await res.json() as T;
}
const edit = (clientId: string | null, version: number, instructions: string) =>
  ({ instructions, expected: { userId: user, clientId, version } });

const correction = 'Always show DM leads separately.';
const ask = (content: string, clientId: string = client) => call<{cardId:string;userMessage:{id:string}}>(
  user, '/conversations/' + chat + '/messages', 'POST', {content, agentId:'account_analyst', clientId}, 202);

async function delivered(cardId: string, report = false, conversation: string = chat) {
  const run = crypto.randomUUID(), answer = crypto.randomUUID();
  await q`update app.card set status='done',lease_owner=null,lease_expires_at=null where id=${cardId}`;
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
    select ${run},id,agent_id,'fixture','fixture','succeeded' from app.card where id=${cardId}`;
  if (report) {
    const input = {name:'lead_sources',client_id:client,from:'2026-11-12',to:'2026-11-14'};
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${conversation},'tool.started',${JSON.stringify({name:'report',input})}::jsonb),
      (${run},${conversation},'tool.completed','{"name":"report","isError":false,"outputPreview":"DO NOT COPY"}')`;
    await evidence(q,run,'report',input,{from:input.from,to:input.to});
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at)
    select ${answer},${conversation},'assistant',agent_id,id,${run},'Original response',clock_timestamp()
    from app.card where id=${cardId}`;
  return { run, answer };
}

test('queued chat follows the preceding report across a tied clock, reverse UUIDs and clock rollback', async () => {
  await pg.refreshArrayTypes(); // Dispatcher claims bind the fixture's app.agent_kind[] enum.
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${conversation},${user})`;
  const send = (content:string, clientId=client, status=202) => call<{
    cardId:string | null; userMessage:{id:string}; assistantMessage?:{id:string};
  }>(
    user, '/conversations/' + conversation + '/messages', 'POST', {content,agentId:'account_analyst',clientId}, status);
  // Both existing IDs sort after every v4 UUID generated by the message route.
  const original = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  try {
    setSystemTime(new Date('2026-01-01T11:58:00Z'));
    const older = await send('Earlier report');
    await delivered(older.cardId!,true,conversation);
    setSystemTime(new Date('2026-01-01T12:00:00Z'));
    // Old rows may have a later card timestamp than the original message.
    await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
      values (${original},${conversation},'user',${user},'Show leads',now() - interval '1 second')`;
    await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,client_scope,conversation_id,input,interactive,priority)
      values (${original},'question','account_analyst','Leads','user',${user},${client},array[${client}::uuid],
        ${conversation},${JSON.stringify({messageId:original})}::jsonb,true,0)`;
    const queued = await send('Add revenue');
    const claim = () => app.dispatcher['claim'](true, ['ai']);
    expect((await claim())?.id).toBe(original);
    setSystemTime(new Date('2026-01-01T11:59:00Z'));
    const later = await send('Show that again');
    expect(await claim()).toBeNull();
    const {run} = await delivered(original,true,conversation);
    const [report] = await q`select seq from app.run_event where run_id=${run} and type='tool.started'`;
    const next = await claim();
    expect(next?.id).toBe(queued.cardId);
    expect(report).toBeDefined();
    // The queued question sees the answer that arrived after it was asked, with its evidence.
    const seen = await packText(q,next!);
    expect(seen).toContain('Show leads');
    expect(seen).toContain('report lead_sources {client:');
    expect(seen).toContain('from:"2026-11-12", to:"2026-11-14"');
    expect(seen).not.toContain('DO NOT COPY');
    expect(seen).not.toContain('Add revenue');
    await delivered(queued.cardId!,false,conversation);
    expect((await claim())?.id).toBe(later.cardId);
    await delivered(later.cardId!,true,conversation);
    const denied = await send('Show hidden client',other,200);
    expect(denied.cardId).toBeNull();
    const afterDenial = await send('Repeat that');
    const timeline = await call<{messages:{id:string}[]}>(user,'/conversations/' + conversation);
    expect(timeline.messages.slice(-3).map(m=>m.id)).toEqual([
      denied.userMessage.id, denied.assistantMessage!.id, afterDenial.userMessage.id,
    ]);
    const [last] = await q`select * from app.card where id=${afterDenial.cardId}`;
    // The denial is the turn right before the next question; nothing is skipped over it.
    const pack = (await buildContextPack(q,last!,last!.agent_id)).messages;
    expect(pack.at(-2)?.content).toBe('Show hidden client');
    expect(pack.at(-1)?.content).toContain((await q`select content from app.message where id=${denied.assistantMessage!.id}`)[0]!.content);
    const [turns] = await q`select count(distinct created_at)::int as times from app.message
      where conversation_id=${conversation} and role='user'`;
    expect(turns!.times).toBe(6);
    await delivered(afterDenial.cardId!,false,conversation);
  } finally {
    setSystemTime();
  }
});

test('a reply delivered after clock rollback stays after its question and eligible for correction', async () => {
  await pg.refreshArrayTypes();
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${conversation},${user})`;
  const path = '/conversations/' + conversation;
  const send = (content:string, correctionOf?:string) => call<{cardId:string;userMessage:{id:string}}>(
    user, path + '/messages','POST',{content,agentId:'account_analyst',clientId:client,correctionOf},202);
  try {
    setSystemTime(new Date('2026-01-01T12:00:00Z'));
    const previous = await send('Earlier question');
    setSystemTime(new Date('2026-01-01T12:00:02Z'));
    const prior = await delivered(previous.cardId,false,conversation);
    setSystemTime(new Date('2026-01-01T11:59:00Z'));
    const question = await send('Show leads by source');
    const card = await app.dispatcher['claim'](true,['ai']);
    expect(card?.id).toBe(question.cardId);
    const run = crypto.randomUUID();
    await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
      values (${run},${question.cardId},'account_analyst','fixture','fixture','succeeded')`;
    setSystemTime(new Date('2026-01-01T11:59:05Z'));
    await app.dispatcher['finish'](card!,{id:'account_analyst'},run,conversation,{
      status:'succeeded',text:'Lead sources',exitCode:0,tokens:null,durationMs:5000,sessionId:null,error:null,
    },{cardId:question.cardId,interactive:true,code:false,handle:null,cancelReason:null},false);
    const [reply] = await q`select id from app.message where run_id=${run}`;
    const edit = await send('Use a table',reply!.id);
    const [revision] = await q`select * from app.card where id=${edit.cardId}`;
    expect((await chatCoaching(q,revision!))?.revise?.question).toBe('Show leads by source');
    const timeline = await call<{messages:{id:string}[]}>(user,path);
    expect(timeline.messages.map(m=>m.id)).toEqual([
      previous.userMessage.id,prior.answer,question.userMessage.id,reply!.id,edit.userMessage.id,
    ]);
    await delivered(edit.cardId,false,conversation);
  } finally {
    setSystemTime();
  }
});

test('an opening DM preference stays in its own conversation and requires no previous answer', async () => {
  const before = await call(user, '/persona/history');
  const send = (content: string) => call<{cardId:string}>(user, '/conversations/' + different + '/messages',
    'POST', {content, agentId:'account_analyst', clientId:client}, 202);
  const initial = await send(correction);
  await delivered(initial.cardId, false, different);
  const next = await send('How many leads today?');
  const [followUp] = await q`select * from app.card where id=${next.cardId}`;
  expect(await chatCoaching(q,followUp!)).toEqual({correctionId:initial.cardId,preference:correction,revise:undefined});
  expect(await call(user, '/persona/history')).toEqual(before);
  await delivered(next.cardId, false, different);
});

test('typed correction queues a new scoped question with only the delivered source and no automatic save', async () => {
  const before = await call(user, '/persona/history');
  const original = await ask('Show leads for my campaign');
  const { answer } = await delivered(original.cardId, true);
  const { cardId } = await ask(correction);
  const [card] = await q`select * from app.card where id=${cardId}`;
  expect(card).toMatchObject({ status:'queued', client_scope:[client], input:{ correctionOf:answer, text:correction } });
  const coaching = await chatCoaching(q, card!);
  expect(coaching?.revise).toMatchObject({question:'Show leads for my campaign',
    reports:[{name:'lead_sources',client_id:client,from:'2026-11-12',to:'2026-11-14'}]});
  // The correction reaches L5 as the user's own words (inside <user_preferences>) plus the verified references.
  const prompt = renderTurnContext(promptInput(), { cardId, origin: 'user', correctionOf: answer,
    correction: { preference: coaching!.preference, revise: coaching!.revise } });
  expect(prompt).toContain('The user is correcting your answer ' + answer);
  expect(prompt).toContain('Requested correction: ' + correction);
  expect(prompt).toContain('"lead_sources"');
  expect(prompt).not.toContain('DO NOT COPY');
  expect(prompt).not.toContain('Original response');
  expect(await call(user, '/persona/history')).toEqual(before);
  expect(await call<unknown>(user, '/agent-suggestions')).toEqual({suggestions:[]});
  await delivered(cardId);
  const next = await ask('Now yesterday');
  const [followUp] = await q`select * from app.card where id=${next.cardId}`;
  expect(await chatCoaching(q,followUp!)).toEqual({correctionId:cardId,preference:correction,revise:undefined});
  expect(coaching?.correctionId).toBe(cardId);
  for (const override of [{conversation_id:different},{acting_user_id:other},{client_id:second},{client_scope:[client,second]},{kind:'daily_run'}]) {
    expect(await chatCoaching(q,{...followUp,...override})).toBeUndefined();
  }
  const [previous] = await q`select * from app.card where id=${original.cardId}`;
  expect(await chatCoaching(q,previous!)).toBeUndefined();
});

test('a late routing notice targets its delivered child and only successful replies carry a correction forward', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Routed')`;
  const path = '/conversations/' + conversation + '/messages';
  const send = (content: string) => call<{cardId:string}>(user, path, 'POST', {content,agentId:'mother',clientId:client}, 202);
  async function route(root: string) {
    const [child] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
      conversation_id,interactive,input,parent_card_id,root_card_id)
      values ('question','account_analyst','Test','user',${user},${client},array[${client}::uuid],${conversation},true,
      '{"text":"Check the report","intent":"ask"}'::jsonb || jsonb_build_object('messageId',
        (select input->'messageId' from app.card where id=${root})),${root},${root}) returning *`;
    return child!;
  }
  async function notice(root: string) {
    const { run } = await delivered(root,false,conversation);
    await q`insert into app.run_event(run_id,conversation_id,type,data) values (${run},${conversation},'route','{}')`;
  }
  const original = await send('How many leads?');
  const specialist = await route(original.cardId);
  const source = await delivered(specialist.id,true,conversation);
  await notice(original.cardId);
  const turn = await send(correction);
  const [root] = await q`select * from app.card where id=${turn.cardId}`;
  expect(root?.input.correctionOf).toBe(source.answer);
  const reply = await route(turn.cardId);
  await notice(turn.cardId);
  await call(user,path,'POST',{content:correction,clientId:client},404);
  await q`update app.card set status='waiting_child' where id=${turn.cardId}`;
  expect(await chatCoaching(q,reply)).toMatchObject({correctionId:turn.cardId,revise:{question:'How many leads?'}});
  const next = await send('What about yesterday?');
  const [followUp] = await q`select * from app.card where id=${next.cardId}`;
  expect(await chatCoaching(q,followUp!)).toBeUndefined();
  const result = await delivered(reply.id,true,conversation);
  expect(await chatCoaching(q,followUp!)).toMatchObject({correctionId:turn.cardId,preference:correction});
  await q`update app.card set status='done' where id=${turn.cardId}`;
  await q`update app.run set status='failed' where id=${result.run}`;
  expect(await chatCoaching(q,followUp!)).toBeUndefined();
  await q`update app.card set status='cancelled' where id=${reply.id}`;
  expect(await chatCoaching(q,followUp!)).toBeUndefined();
});

test('a routed correction follows the inherited singleton scope and fails closed if access changes', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Inherited scope')`;
  const send = (content:string, body:object = {}) => call<{cardId:string}>(user,
    '/conversations/' + conversation + '/messages','POST',{content,agentId:'account_analyst',clientId:client,...body},202);
  const initial = await send(correction);
  await delivered(initial.cardId,false,conversation);
  const original = await send('Compare lead sources');
  const {answer} = await delivered(original.cardId,true,conversation);
  const current = await send('Use short labels',{agentId:'mother',correctionOf:answer});
  await q`update app.card set status='waiting_child' where id=${current.cardId}`;
  const [child] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_scope,
    conversation_id,interactive,input,parent_card_id,root_card_id)
    select 'question','meta_manager','Test','user',acting_user_id,client_scope,conversation_id,true,
      '{"text":"Check again","intent":"ask"}'::jsonb || jsonb_build_object('messageId',input->'messageId'),
      id,id from app.card where id=${current.cardId} returning *`;
  expect(child).toMatchObject({client_id:null,client_scope:[client]});
  expect(await chatCoaching(q,child!)).toMatchObject({correctionId:current.cardId,preference:'Use short labels',
    revise:{question:'Compare lead sources',reports:[{name:'lead_sources',client_id:client}]}});
  for (const override of [{client_id:second},{client_scope:[client,second]},{client_scope:[second]},{client_scope:null}]) {
    await expect(chatCoaching(q,{...child,...override})).rejects.toThrow('unavailable');
  }
  for (const [agent,tool] of [['account_analyst','report'],['meta_manager','report'],['mother','ask_specialist']] as const) {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},${agent},array[${tool}]::text[])`;
    try {
      await expect(chatCoaching(q,child!)).rejects.toThrow('unavailable');
    } finally {
      await q`delete from app.specialist_access where user_id=${user} and agent_id=${agent}`;
    }
  }
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    await expect(chatCoaching(q,child!)).rejects.toThrow('unavailable');
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
});

test('current and completed all-client corrections match reordered sets but never a subset', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Reordered scopes')`;
  const send = (content:string, correctionOf?:string) => call<{cardId:string}>(user,
    '/conversations/' + conversation + '/messages','POST',{content,agentId:'mother',correctionOf},202);
  const original = await send('Compare all clients');
  const {answer} = await delivered(original.cardId,false,conversation);
  const current = await send('Show percentages',answer);
  const [root] = await q`update app.card set status='waiting_child' where id=${current.cardId} returning *`;
  expect(root!.client_scope).toEqual([client,second]);
  const [child] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_scope,
    conversation_id,interactive,input,parent_card_id,root_card_id)
    values ('question','account_analyst','Test','user',${user},${[second,client]}::uuid[],${conversation},true,
      ${JSON.stringify({text:'Check all',intent:'ask',messageId:root!.input.messageId})}::jsonb,
      ${current.cardId},${current.cardId}) returning *`;
  expect(await chatCoaching(q,child!)).toMatchObject({correctionId:current.cardId,revise:{question:'Compare all clients'}});
  await expect(chatCoaching(q,{...child,client_scope:[client]})).rejects.toThrow('unavailable');
  await delivered(child!.id,false,conversation);
  const next = await send('Compare last week');
  const [followup] = await q`update app.card set client_scope=${[second,client]}::uuid[] where id=${next.cardId} returning *`;
  expect(await chatCoaching(q,followup!)).toEqual({correctionId:current.cardId,preference:'Show percentages'});
  expect(await chatCoaching(q,{...followup,client_scope:[client]})).toBeUndefined();
  expect(await chatCoaching(q,{...followup,client_scope:[second,second]})).toBeUndefined();
});

test('an unselected singleton corrected by an explicitly scoped specialist carries forward only for that client', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'One visible client')`;
  const send = (content:string, body:object = {}) => call<{cardId:string}>(user,
    '/conversations/' + conversation + '/messages','POST',{content,agentId:'mother',...body},202);
  const original = await send('Compare last week');
  // The first question captured one available client with no explicit selection.
  await q`update app.card set client_scope=array[${client}::uuid] where id=${original.cardId}`;
  const {answer} = await delivered(original.cardId,false,conversation);
  const current = await send('Show totals',{correctionOf:answer});
  const [root] = await q`update app.card set status='running' where id=${current.cardId} returning *`;
  expect(root).toMatchObject({client_id:null,client_scope:[client]});
  const [spawned] = await q`select app_private.spawn_card(${current.cardId},'account_analyst','question',${client},
    'Check totals',${JSON.stringify({text:'Check totals',intent:'ask',messageId:root!.input.messageId})}::jsonb,
    'user',array[${client}::uuid],true,${conversation},
    null,'agent','mother') as id`;
  const [child] = await q`select * from app.card where id=${spawned!.id}`;
  expect(await chatCoaching(q,child!)).toMatchObject({correctionId:current.cardId,revise:{question:'Compare last week'}});
  await delivered(child!.id,false,conversation);
  const next = await send('And this week?',{clientId:client});
  const [followup] = await q`select * from app.card where id=${next.cardId}`;
  const preference = {correctionId:current.cardId,preference:'Show totals'};
  expect(await chatCoaching(q,followup!)).toEqual(preference);
  expect(await chatCoaching(q,{...followup,client_id:null})).toEqual(preference);
  for (const change of [{client_id:second},{client_scope:[second]},{client_scope:[client,second]},
    {client_id:null,client_scope:null},{client_id:second,client_scope:[second]}]) {
    expect(await chatCoaching(q,{...followup,...change})).toBeUndefined();
  }
  await q`update app.card set client_id=${second} where id=${child!.id}`;
  expect(await chatCoaching(q,followup!)).toBeUndefined();
});

test('a chat AI handoff rechecks the current correction and never inherits a historical preference', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'AI handoff')`;
  const send = (content:string, correctionOf?:string) => call<{cardId:string}>(user,
    '/conversations/' + conversation + '/messages','POST',{content,clientId:client,agentId:'account_analyst',correctionOf},202);
  const handoff = async (root:string) => {
    await q`update app.card set status='running' where id=${root}`;
    const [spawned] = await q`select app_private.spawn_card(${root},'meta_manager','handoff',${client},'Check sources',
      '{"brief":"Check again"}','handoff',array[${client}::uuid],false,${conversation},null,'agent','account_analyst') as id`;
    return (await q`select * from app.card where id=${spawned!.id}`)[0]!;
  };
  await q`insert into app.agent_tool values ('account_analyst','handoff')`;
  await q`insert into app.handoff_rule values ('account_analyst','meta_manager')`;
  try {
    const original = await send('How many leads?');
    const {answer} = await delivered(original.cardId,true,conversation);
    const current = await send('List source totals',answer);
    const child = await handoff(current.cardId);
    expect(child).toMatchObject({interactive:false,kind:'handoff',origin:'handoff'});
    const coaching = await chatCoaching(q,child);
    expect(coaching).toMatchObject({correctionId:current.cardId,preference:'List source totals',
      revise:{question:'How many leads?',reports:[{name:'lead_sources',client_id:client}]}});
    expect(await clientPreference(q,child)).toBeUndefined();
    await expect(chatCoaching(q,{...child,client_scope:[client,second]})).rejects.toThrow('unavailable');
    expect(await chatCoaching(q,{...child,conversation_id:null})).toBeUndefined();
    expect(await chatCoaching(q,{...child,kind:'human_task'})).toBeUndefined();
    for (const [agent,tool] of [['account_analyst','handoff'],['account_analyst','report'],['meta_manager','report']] as const) {
      await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},${agent},array[${tool}]::text[])`;
      try {
        await expect(chatCoaching(q,child)).rejects.toThrow('unavailable');
      } finally {
        await q`delete from app.specialist_access where user_id=${user} and agent_id=${agent}`;
      }
    }
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    try {
      await expect(chatCoaching(q,child)).rejects.toThrow('unavailable');
    } finally {
      await q`update app.source_connection set enabled=true where platform='ghl'`;
    }
    await delivered(child.id,true,conversation);
    const next = await send('Compare yesterday');
    const [followup] = await q`select * from app.card where id=${next.cardId}`;
    expect(await chatCoaching(q,followup!)).toEqual({correctionId:current.cardId,preference:'List source totals'});
    expect(await chatCoaching(q,await handoff(next.cardId))).toBeUndefined();
    await q`delete from app.handoff_rule where from_agent='account_analyst' and to_agent='meta_manager'`;
    await expect(chatCoaching(q,child)).rejects.toThrow('unavailable');
  } finally {
    await q`delete from app.handoff_rule where from_agent='account_analyst' and to_agent='meta_manager'`;
    await q`delete from app.agent_tool where agent_id='account_analyst' and tool='handoff'`;
  }
});

test('only an unlinked user ask can anchor a correction or receive a historical preference', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Direct questions')`;
  const path = '/conversations/' + conversation;
  const send = (content:string) => call<{cardId:string}>(user,path + '/messages','POST',
    {content,agentId:'meta_manager',clientId:client},202);
  await q`insert into app.specialist_access(user_id,agent_id,level) values (${user},'meta_manager',2)`;
  try {
    const initial = await send(correction);
    await delivered(initial.cardId,false,conversation);
    const next = await send('Compare last month');
    const [direct] = await q`select * from app.card where id=${next.cardId}`;
    const preference = {correctionId:initial.cardId,preference:correction};
    expect(await chatCoaching(q,direct!)).toEqual(preference);
    const {answer} = await delivered(next.cardId,false,conversation);
    const endpoint = path + '/coaching/' + answer;
    await call(user,endpoint);
    for (const extra of [{intent:'assign'}, {source_card_id:initial.cardId}, {routed_from:'mother'}]) {
      const [invalid] = await q`update app.card set input=${JSON.stringify({...direct!.input,...extra})}::jsonb
        where id=${next.cardId} returning *`;
      await expect(chatCoaching(q,invalid!)).rejects.toThrow('unavailable');
      // A stale copy without the markers must not inherit the preference either.
      expect(await chatCoaching(q,direct!)).toBeUndefined();
      await call(user,endpoint,'GET',undefined,404);
    }
    await q`update app.card set input=${JSON.stringify(direct!.input)}::jsonb where id=${next.cardId}`;
    await q`update app.message set card_id=${initial.cardId} where id=${direct!.input.messageId}`;
    await call(user,endpoint,'GET',undefined,404);
    await q`update app.message set card_id=null where id=${direct!.input.messageId}`;
    expect(await chatCoaching(q,direct!)).toEqual(preference);
    await call(user,endpoint);
  } finally {
    await q`delete from app.specialist_access where user_id=${user} and agent_id='meta_manager'`;
  }
});

test('a level 2 Mother assignment reaches Meta and Creative without carrying or supplying chat coaching', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Assigned creative work')`;
  const path = '/conversations/' + conversation;
  const send = (content:string, correctionOf?:string, status=202) => call<{cardId:string}>(user,path + '/messages',
    'POST',{content,agentId:'mother',clientId:client,correctionOf},status);
  async function assign(root:string) {
    const [mother] = await q`update app.card set status='running' where id=${root} returning *`;
    const input = {text:'Plan the campaign',intent:'assign',messageId:mother!.input.messageId,
      source_card_id:root,routed_from:'mother'};
    // route_to_agent can leave the client unselected and inherit the captured scope.
    const [assigned] = await q`select app_private.spawn_card(${root},'meta_manager','question',null,'Plan',
      ${JSON.stringify(input)}::jsonb,'user',array[${client}::uuid],true,${conversation},null,'agent','mother') as id`;
    const [meta] = await q`update app.card set status='running' where id=${assigned!.id} returning *`;
    const [child] = await q`select app_private.spawn_card(${meta!.id},'creative_head','handoff',${client},'Design',
      '{"brief":"Design the campaign"}','handoff',array[${client}::uuid],false,${conversation},null,'agent','meta_manager') as id`;
    const [creative] = await q`select * from app.card where id=${child!.id}`;
    return {meta:meta!,creative:creative!};
  }
  await q`insert into app.specialist_access(user_id,agent_id,level) values (${user},'meta_manager',2)`;
  await q`insert into app.agent_tool values ('meta_manager','handoff')`;
  await q`insert into app.handoff_rule values ('meta_manager','creative_head')`;
  try {
    const initial = await send(correction);
    const source = await delivered(initial.cardId,false,conversation);
    const turn = await send('Plan a new campaign');
    const [mother] = await q`select * from app.card where id=${turn.cardId}`;
    expect((await chatCoaching(q,mother!))?.correctionId).toBe(initial.cardId);
    const {meta,creative} = await assign(turn.cardId);
    expect(creative).toMatchObject({status:'queued',parent_card_id:meta.id,root_card_id:turn.cardId});
    expect(await chatCoaching(q,meta)).toBeUndefined();
    expect(await chatCoaching(q,creative)).toBeUndefined();
    expect(await packText(q,creative)).not.toContain('```evidence');
    await q`update app.specialist_access set level=1 where user_id=${user} and agent_id='meta_manager'`;
    await expect(chatCoaching(q,creative)).rejects.toThrow('unavailable');
    await q`update app.specialist_access set level=2 where user_id=${user} and agent_id='meta_manager'`;
    for (const key of ['source_card_id','routed_from']) {
      await q`update app.card set input=${JSON.stringify(meta.input)}::jsonb - ${key}::text where id=${meta.id}`;
      await expect(chatCoaching(q,creative)).rejects.toThrow('unavailable');
    }
    await q`update app.card set input=${JSON.stringify(meta.input)}::jsonb where id=${meta.id}`;
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'mother','{ask_specialist}')`;
    try {
      await expect(chatCoaching(q,creative)).rejects.toThrow('unavailable');
      // Detach the assignment while keeping the real user message, sender
      // and source ID. Creative still has a valid last handoff from Meta.
      const [detached] = await q`update app.card set parent_card_id=null,root_card_id=null where id=${meta.id} returning *`;
      const [rerooted] = await q`update app.card set root_card_id=${meta.id} where id=${creative.id} returning *`;
      await expect(chatCoaching(q,detached!)).rejects.toThrow('unavailable');
      await expect(chatCoaching(q,rerooted!)).rejects.toThrow('unavailable');
      // Even an ask with every routing marker stripped was created by Mother.
      const [disguised] = await q`update app.card set input=${JSON.stringify(mother!.input)}::jsonb where id=${meta.id} returning *`;
      expect(await chatCoaching(q,disguised!)).toBeUndefined();
      await expect(chatCoaching(q,rerooted!)).rejects.toThrow('unavailable');
    } finally {
      await q`delete from app.specialist_access where user_id=${user} and agent_id='mother'`;
    }
    await q`update app.card set input=${JSON.stringify(meta.input)}::jsonb,parent_card_id=${turn.cardId},
      root_card_id=${turn.cardId} where id=${meta.id}`;
    await q`update app.card set root_card_id=${turn.cardId} where id=${creative.id}`;
    expect(await chatCoaching(q,creative)).toBeUndefined();
    const result = await delivered(creative.id,false,conversation);
    await call(user,path + '/coaching/' + result.answer,'GET',undefined,404);
    await send('Correct the design',result.answer,404);

    // An assignment in an actual correction must fail at either recipient,
    // even with full assignment access and a valid original answer.
    const revision = await send('Use one row per source',source.answer);
    const mixed = await assign(revision.cardId);
    await expect(chatCoaching(q,mixed.meta)).rejects.toThrow('unavailable');
    await expect(chatCoaching(q,mixed.creative)).rejects.toThrow('unavailable');
    // Even if an earlier version delivered this mixed turn, it cannot
    // establish a preference for the next ordinary question.
    await delivered(mixed.creative.id,false,conversation);
    const later = await send('Compare yesterday');
    const [followup] = await q`select * from app.card where id=${later.cardId}`;
    expect(await chatCoaching(q,followup!)).toBeUndefined();
  } finally {
    await q`delete from app.handoff_rule where from_agent='meta_manager' and to_agent='creative_head'`;
    await q`delete from app.agent_tool where agent_id='meta_manager' and tool='handoff'`;
    await q`delete from app.specialist_access where user_id=${user} and agent_id='meta_manager'`;
  }
});

for (const viaMother of [false,true]) {
  test('every correction transfer stays authorized through ' +
      (viaMother ? 'Mother → Analyst → Meta → Creative' : 'Analyst → Meta → Creative'), async () => {
    const conversation = crypto.randomUUID();
    await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Chained transfers')`;
    const path = '/conversations/' + conversation;
    const send = (content:string, agentId:string, correctionOf?:string, status=202) =>
      call<{cardId:string}>(user,path + '/messages','POST',{content,agentId,clientId:client,correctionOf},status);
    async function transfer(parent:string, target:string) {
      const [sender] = await q`update app.card set status='running' where id=${parent} returning *`;
      const route = sender!.agent_id === 'mother';
      const input = route ? {intent:'ask',text:'Check totals',messageId:sender!.input.messageId,
        source_card_id:parent,routed_from:'mother'} : {brief:'Check totals'};
      const [created] = await q`select app_private.spawn_card(${parent},${target},${route ? 'question' : 'handoff'},
        ${client},'Review',${JSON.stringify(input)}::jsonb,${route ? 'user' : 'handoff'},array[${client}::uuid],
        ${route},${conversation},null,'agent',${sender!.agent_id}) as id`;
      return (await q`select * from app.card where id=${created!.id}`)[0]!;
    }
    const first = viaMother ? 'mother' : 'account_analyst';
    const disable = () => q`insert into app.specialist_access(user_id,agent_id,disabled_tools)
      values (${user},${first},${viaMother ? ['ask_specialist'] : ['handoff']}::text[])`;
    const restore = () => q`delete from app.specialist_access where user_id=${user} and agent_id=${first}`;
    await q`insert into app.agent_tool values ('account_analyst','handoff'),('meta_manager','handoff')`;
    await q`insert into app.handoff_rule values ('account_analyst','meta_manager'),('meta_manager','creative_head')`;
    try {
      const original = await send('How many leads?','account_analyst');
      const source = await delivered(original.cardId,true,conversation);
      const current = await send('Group by source',first,source.answer);
      const analyst = viaMother ? (await transfer(current.cardId,'account_analyst')).id : current.cardId;
      const meta = await transfer(analyst,'meta_manager');
      const creative = await transfer(meta.id,'creative_head');
      const verify = () => chatCoaching(q,creative);
      expect(creative.status).toBe('queued');
      expect(await verify()).toMatchObject({correctionId:current.cardId,preference:'Group by source',
        revise:{question:'How many leads?',reports:[{name:'lead_sources',client_id:client}]}});
      await disable();
      // The last edge, its rule and the recipient's report access still pass.
      const [lastEdge] = await q`select app_private.card_access_ok(c) as card,
        app_private.tool_allowed(${user},'meta_manager','handoff') as transfer,
        app_private.tool_allowed(${user},'creative_head','report') as report
        from app.card c where id=${creative.id}`;
      expect(lastEdge).toEqual({card:true,transfer:true,report:true});
      await expect(verify()).rejects.toThrow('unavailable');
      await restore();
      for (const override of [{parent_card_id:analyst},{root_card_id:original.cardId},{agent_id:'meta_manager'},
        {parent_card_id:null,root_card_id:null},{acting_user_id:other},{conversation_id:different}]) {
        await expect(chatCoaching(q,{...creative,...override})).rejects.toThrow('unavailable');
      }
      for (const parent of [null,creative.id,original.cardId]) {
        await q`update app.card set parent_card_id=${parent} where id=${meta.id}`;
        await expect(verify()).rejects.toThrow('unavailable');
      }
      await q`update app.card set parent_card_id=${analyst} where id=${meta.id}`;
      if (viaMother) {
        await q`update app.card set input=jsonb_set(input,'{messageId}',to_jsonb(${source.answer}::text)) where id=${analyst}`;
        await expect(verify()).rejects.toThrow('unavailable');
        await q`update app.card set input=jsonb_set(input,'{messageId}',(select input->'messageId' from app.card
          where id=${current.cardId})) where id=${analyst}`;
      }
      expect((await verify())?.revise?.question).toBe('How many leads?');
      const result = await delivered(creative.id,true,conversation);
      const next = await send('Compare last month','account_analyst');
      const [followup] = await q`select * from app.card where id=${next.cardId}`;
      expect(await chatCoaching(q,followup!)).toEqual({correctionId:current.cardId,preference:'Group by source'});
      const revise = await send('Add percentages','account_analyst',result.answer);
      const [queued] = await q`select * from app.card where id=${revise.cardId}`;
      expect((await chatCoaching(q,queued!))?.revise?.question).toBe('How many leads?');
      await disable();
      expect(await chatCoaching(q,followup!)).toBeUndefined();
      await call(user,path + '/coaching/' + result.answer,'GET',undefined,404);
      await send('Try again','creative_head',result.answer,404);
      await expect(chatCoaching(q,queued!)).rejects.toThrow('unavailable');
      // A later direct correction must not keep an inaccessible routed source
      // alive through the history lookup either.
      await restore();
      await delivered(revise.cardId,true,conversation);
      const later = await send('Compare this week','account_analyst');
      const [laterCard] = await q`select * from app.card where id=${later.cardId}`;
      expect((await chatCoaching(q,laterCard!))?.correctionId).toBe(revise.cardId);
      await disable();
      expect(await chatCoaching(q,laterCard!)).toBeUndefined();
    } finally {
      await restore();
      await q`delete from app.handoff_rule where (from_agent,to_agent) in
        (('account_analyst','meta_manager'),('meta_manager','creative_head'))`;
      await q`delete from app.agent_tool where agent_id in ('account_analyst','meta_manager') and tool='handoff'`;
    }
  });
}

test('a confirmed switch can create an artifact or repeat, never edit a saved view or correct an answer', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Switch')`;
  const path = '/conversations/' + conversation + '/messages';
  const send = (content:string, body:object, status = 202) =>
    call<{cardId:string}>(user, path, 'POST', {content,agentId:'account_analyst',...body}, status);
  const first = await send('/artifact Lead sources for Test', {clientId:client,repeatFromClientId:second});
  const {answer} = await delivered(first.cardId, true, conversation);
  expect(await saveArtifact(q,user,conversation,answer)).toBe(true);
  const switched = {clientId:second,repeatFromClientId:client};
  const repeat = await send('/artifact Same report for Second', switched);
  const [card] = await q`select * from app.card where id=${repeat.cardId}`;
  expect(card).toMatchObject({client_id:second,client_scope:[second],input:{artifact:{action:'create'},text:'Same report for Second'}});
  expect(JSON.stringify(card!.input)).not.toContain(client);
  // Nothing carries across clients: the earlier client's turn is hidden from this one.
  const seen = await packText(q,card!);
  expect(seen).toContain(HIDDEN_ANSWER_TEXT);
  for (const part of ['lead_sources','2026-11-12','Lead sources for Test','Original response']) expect(seen).not.toContain(part);
  await send('Use rows', {clientId:client,repeatFromClientId:second,correctionOf:answer}, 400);
  await send(correction, {clientId:client,repeatFromClientId:second}, 400);
  for (const content of ['Refresh this artifact','Add totals to this artifact']) {
    await send(content, {clientId:client,repeatFromClientId:second,artifactSourceId:answer}, 400);
    const change = await send(content, {clientId:client,artifactSourceId:answer});
    const [edit] = await q`select * from app.card where id=${change.cardId}`;
    expect(edit!.input.text).toBe(content);
    expect(JSON.stringify(edit!.input)).not.toContain('2026-11-12');
    expect(await artifactAtDispatch(q,edit!,undefined)).toContain('2026-11-12');
  }
});

test('a correction checks the receiving specialist, exact scope and resolved period on send and dispatch', async () => {
  const original = await ask('Show last week by source');
  const {answer,run} = await delivered(original.cardId,true);
  const path = '/conversations/' + chat + '/messages';
  const body = {content:'Show totals',correctionOf:answer,agentId:'meta_manager'};
  const turn = await call<{cardId:string}>(user,path,'POST',body,202);
  const [card] = await q`select * from app.card where id=${turn.cardId}`;
  expect((await chatCoaching(q,card!))?.revise?.reports).toHaveLength(1);
  await expect(chatCoaching(q,{...card,client_scope:[client,second]})).rejects.toThrow('unavailable');
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'meta_manager','{report}')`;
  try {
    await call(user,path,'POST',body,404);
    await expect(chatCoaching(q,card!)).rejects.toThrow('unavailable');
  } finally {
    await q`delete from app.specialist_access where user_id=${user} and agent_id='meta_manager'`;
  }
  await q`update app.run_event set data=jsonb_set(data,'{input}',(data->'input')-'from'-'to')
    where run_id=${run} and type='tool.started'`;
  await call(user,path,'POST',body,404);
  await expect(chatCoaching(q,card!)).rejects.toThrow('unavailable');
});

test('a query answer loses both its private pin and correction context on source revocation', async () => {
  const conversation = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${conversation},${user},'Private query')`;
  const path = '/conversations/' + conversation;
  const original = await call<{cardId:string}>(user,path + '/messages','POST',
    {content:'List campaigns',clientId:client,agentId:'account_analyst'},202);
  const {answer,run} = await delivered(original.cardId,false,conversation);
  await q`insert into app.run_event(run_id,conversation_id,type,data) values
    (${run},${conversation},'tool.started','{"name":"query_data","input":{"view":"campaigns"}}')`;
  await call(user,path + '/artifacts','POST',{messageId:answer,pin:true});
  const pins = async () => (await call<{pins:{messageId:string}[]}>(user,'/artifacts/pinned')).pins;
  expect((await pins()).map(p => p.messageId)).toContain(answer);
  const body = {content:'Use plain language',correctionOf:answer};
  await call(user,path + '/messages','POST',{...body,agentId:'meta_manager'},404);
  const turn = await call<{cardId:string}>(user,path + '/messages','POST',body,202);
  const [card] = await q`select * from app.card where id=${turn.cardId}`;
  expect((await chatCoaching(q,card!))?.revise?.question).toBe('List campaigns');
  const selected = {...body,agentId:'meta_manager'};
  await q`insert into app.agent_tool values ('meta_manager','query_data')`;
  try {
    const redirected = await call<{cardId:string}>(user,path + '/messages','POST',selected,202);
    const [recipient] = await q`select * from app.card where id=${redirected.cardId}`;
    expect((await chatCoaching(q,recipient!))?.revise?.question).toBe('List campaigns');
    for (const agent of ['meta_manager','account_analyst']) {
      await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},${agent},'{query_data}')`;
      try {
        await call(user,path + '/messages','POST',selected,404);
        await expect(chatCoaching(q,recipient!)).rejects.toThrow('unavailable');
        if (agent === 'account_analyst') {
          await call(user,path + '/coaching/' + answer,'GET',undefined,404);
          expect(await pins()).toEqual([]);
        } else {
          expect((await chatCoaching(q,card!))?.revise?.question).toBe('List campaigns');
        }
      } finally {
        await q`delete from app.specialist_access where user_id=${user} and agent_id=${agent}`;
      }
    }
  } finally {
    await q`delete from app.agent_tool where agent_id='meta_manager' and tool='query_data'`;
  }
  await q`update app.source_connection set enabled=false where platform='meta'`;
  try {
    expect(await pins()).toEqual([]);
    await call(user,path + '/coaching/' + answer,'GET',undefined,404);
    await call(user,path + '/messages','POST',body,404);
    await expect(chatCoaching(q,card!)).rejects.toThrow('unavailable');
  } finally {
    await q`update app.source_connection set enabled=true where platform='meta'`;
  }
});

test('a follow-up after a correction sees the corrected turn only while its sources are available', async () => {
  const original = await ask('Weekly leads');
  const {answer} = await delivered(original.cardId,true);
  const path = '/conversations/' + chat + '/messages';
  const turn = await call<{cardId:string}>(user,path,'POST',{content:'Add totals',correctionOf:answer},202);
  const [card] = await q`select * from app.card where id=${turn.cardId}`;
  const coaching = await chatCoaching(q,card!);
  await delivered(turn.cardId,true);
  const next = await ask('Now yesterday');
  const [followup] = await q`select * from app.card where id=${next.cardId}`;
  expect((await chatCoaching(q,followup!))?.correctionId).toBe(coaching!.correctionId);
  const seen = async () => packText(q,followup!);
  for (const part of ['Weekly leads','Add totals','Original response','report lead_sources']) expect(await seen()).toContain(part);
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    expect(await seen()).not.toContain('report lead_sources');
    expect(await seen()).toContain(HIDDEN_ANSWER_TEXT);
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
  expect(await seen()).toContain('report lead_sources');
  await delivered(next.cardId);
});

test('answer action checks the exact run, chat, person, client and report grants again at dispatch', async () => {
  const original = await ask('First request');
  const {answer, run} = await delivered(original.cardId, true);
  await delivered((await ask('Newer request',second)).cardId);
  const body = {content:'Use rows per source', correctionOf:answer};
  const meta = '/conversations/' + chat + '/coaching/' + answer;
  expect(await call<unknown>(user,meta)).toEqual({clientId:client});
  const path = '/conversations/' + chat + '/messages';
  await call(other, path, 'POST', body, 404);
  await call(user, '/conversations/' + different + '/messages', 'POST', body, 404);
  await call(user, path, 'POST', {...body,correctionOf:original.userMessage.id}, 404);
  await call(user, path, 'POST', {...body,clientId:second}, 400);
  await call(user, path, 'POST', {...body,artifactSourceId:answer}, 400);
  const { cardId } = await call<{cardId:string}>(user, path, 'POST', body, 202);
  const [card] = await q`select * from app.card where id=${cardId}`;
  expect((await chatCoaching(q,card!))?.revise?.question).toBe('First request');
  const root = await call<{cardId:string}>(user, path, 'POST', {...body,agentId:'mother'}, 202);
  await q`update app.card set status='waiting_child' where id=${root.cardId}`;
  const [child] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,client_scope,
    conversation_id,interactive,input,parent_card_id,root_card_id)
    values ('question','account_analyst','Test','user',${user},${client},array[${client}::uuid],${chat},true,
    '{"text":"Check the original period","intent":"ask"}'::jsonb || jsonb_build_object('messageId',
      (select input->'messageId' from app.card where id=${root.cardId})),${root.cardId},${root.cardId}) returning *`;
  expect(await chatCoaching(q,child!)).toMatchObject({preference:body.content,revise:{question:'First request'}});
  await expect(chatCoaching(q,{...child,input:{intent:'assign'}})).rejects.toThrow('unavailable');
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  await call(user, meta, 'GET', undefined, 404);
  await call(user, path, 'POST', body, 404);
  await expect(chatCoaching(q,card!)).rejects.toThrow('unavailable');
  await expect(chatCoaching(q,child!)).rejects.toThrow('unavailable');
  await q`delete from app.specialist_access where user_id=${user} and agent_id='account_analyst'`;
  await q`update app.run set status='failed' where id=${run}`;
  await call(user, path, 'POST', body, 404);
});

test('persona preserves existing text, protects newer saves and restores into a fresh private version', async () => {
  const original = { name:'Mira', style:'Balanced', instructions:'Keep this private' };
  await q`update app.app_user set persona_instructions=${original.instructions} where id=${user}`;
  const update = { ...original, instructions:'Include dates' };
  expect(await call<typeof update>(user, '/persona', 'PATCH', update)).toEqual(update);
  const history = await call(user, '/persona/history');
  expect(history).toMatchObject({ version:1, persona:update, previous:[{version:0,instructions:original.instructions}] });
  const added = edit(null, 1, 'Always show DM leads separately.');
  expect(await call(user, '/persona', 'PATCH', added)).toMatchObject({ version:2, persona:{instructions:added.instructions} });
  await call(user, '/persona', 'PATCH', added, 409);
  await call(other, '/persona', 'PATCH', edit(null, 2, 'Wrong person'), 403);
  await call(user, '/persona', 'PATCH', { ...added, level:2 }, 400);
  expect(await call(user, '/persona', 'PATCH', edit(null, 2, history.previous[0]!.instructions)))
    .toMatchObject({ version:3, persona:original, previous:[{version:2},{version:1},{version:0}] });
  for (const id of [owner, other]) {
    expect(await call(id, '/persona/history')).toMatchObject({ version:0, persona:{instructions:''}, previous:[] });
  }
  expect(JSON.stringify(await q`select details from app.audit_log where action='persona_update'`)).not.toContain('private');
  expect(await q`select has_table_privilege('koup_ai_runtime','app.preference_revision','select') as allowed`).toMatchObject([{allowed:false}]);
});

test('selected-client instructions follow the person and current grants only, including removal', async () => {
  const text = 'Private to one account';
  const privateEdit = edit(client, 0, text);
  await call(user, '/persona', 'PATCH', privateEdit);
  expect((await call(user, '/persona/history?clientId=' + client)).persona.instructions).toBe(text);
  expect((await call(user, '/persona/history?clientId=' + second)).persona.instructions).toBe('');
  expect((await call(other, '/persona/history?clientId=' + client)).persona.instructions).toBe('');
  await call(other, '/persona/history?clientId=' + second, 'GET', undefined, 404);
  await call(other, '/persona', 'PATCH', { instructions:text, expected:{userId:other, clientId:second, version:0} }, 404);
  const [card] = await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,interactive,status)
    values ('question','account_analyst','Test','user',${user},${client},${chat},true,'done') returning *`;
  expect(await clientPreference(q,card!)).toEqual({version:1, instructions:text});
  for (const overrides of [{client_id:null},{client_id:second},{acting_user_id:other},{conversation_id:different},
    {kind:'handoff'},{kind:'daily_run'},{origin:'system'},{interactive:false},{input:{intent:'assign'}}]) {
    expect(await clientPreference(q,{...card,...overrides})).toBeUndefined();
  }
  await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
  expect(await clientPreference(q,card!)).toBeUndefined();
  await call(user, '/persona/history?clientId=' + client, 'GET', undefined, 404);
  await call(user, '/persona', 'PATCH', edit(client, 1, 'blocked'), 404);
  await q`insert into app.user_client_access values (${user},${client})`;
  expect(await call(user, '/persona', 'PATCH', edit(client, 1, ''))).toMatchObject({ version:2, persona:{instructions:''} });
  expect(await clientPreference(q,card!)).toEqual({version:2, instructions:''});
});

test('a named suggestion is pending, author-scoped and cannot grant tools or be reviewed by its author', async () => {
  const proposal = { agentId:'account_analyst', text:'Keep DM leads separate.' };
  await call(user, '/agent-suggestions', 'POST', {...proposal, tools:['query_data']}, 400);
  await call(user, '/agent-suggestions', 'POST', {...proposal, userId:owner}, 400);
  await call(other, '/agent-suggestions', 'POST', {...proposal, expectedUserId:user}, 403);
  await call(other, '/agent-suggestions?expectedUserId=' + user, 'GET', undefined, 403);
  await call(other, '/agent-suggestions', 'POST', {...proposal, agentId:'meta_manager'}, 403);
  const { suggestion } = await call<{suggestion:{id:string}}>(user, '/agent-suggestions', 'POST', {...proposal,expectedUserId:user});
  expect(suggestion).toMatchObject({ ...proposal, person:'Member', status:'pending', version:null });
  expect(await call(user, '/agent-suggestions?expectedUserId=' + user)).toMatchObject({suggestions:[{id:suggestion.id}]});
  expect(await call<unknown>(other, '/agent-suggestions')).toEqual({suggestions:[]});
  const path = '/studio/suggestions/' + suggestion.id + '/review';
  const decision = {decision:'decline', note:'Need better evidence'};
  await call(user, path, 'POST', decision, 403);
  await call(owner, path, 'POST', decision);
  expect(await call(user, '/agent-suggestions')).toMatchObject({suggestions:[{status:'declined',reviewNote:decision.note}]});
  expect(await q`select instructions,app_private.agent_level(${user},id) as level from app.agent where id='account_analyst'`)
    .toMatchObject([{instructions:'',level:1}]);
});

test('Owner preview, confirmation and restore preserve the specialist grants and the author’s review record', async () => {
  const proposal = { agentId:'meta_manager', text:'Separate messaging campaigns.' };
  const { suggestion } = await call<{suggestion:{id:string}}>(user, '/agent-suggestions', 'POST', proposal);
  const path = '/studio/suggestions/' + suggestion.id + '/review';
  const decision = {decision:'accept', version:0, instructions:'Show DM and forms separately.', note:'Use source labels.'};
  const state = () => q`select instructions, config_version, app_private.agent_level(${user},id) as level,
    array(select tool from app.agent_tool where agent_id=a.id) as tools from app.agent a where id='meta_manager'`;
  const initial = await state();
  await call(owner, path, 'POST', {...decision, tools:['query_data']}, 400);
  expect(await call(owner, path, 'POST', decision)).toMatchObject({saved:false, needsToolApproval:false});
  expect(await state()).toEqual(initial);
  // W4: acceptance writes the reviewed text as the agent's next prompt version; grants, tools and the
  // frozen instructions column stay as they were.
  const head = async () => (await q`select version, body from app.prompt_head where target='meta_manager'`)[0];
  const before = await head();
  expect(await call(owner, path, 'POST', {...decision, confirm:true})).toMatchObject({saved:true, version:1});
  expect([...await state()]).toEqual([{...initial[0],config_version:1}]);
  expect(await head()).toEqual({ version:(before?.version ?? 0) + 1, body:decision.instructions });
  // Restoring is a prompt restore, Owner only.
  if (before) {
    const restore = '/prompts/meta_manager/restore';
    await call(user, restore, 'POST', {version:before.version}, 403);
    expect(await call(owner, restore, 'POST', {version:before.version})).toMatchObject({revision:{restoredVersion:before.version}});
    expect((await head())!.body).toBe(before.body);
  }
  expect([...await state()]).toEqual([{...initial[0],config_version:1}]);
  const { suggestions } = await call<{suggestions:object[]}>(user, '/agent-suggestions');
  expect(suggestions).toContainEqual(expect.objectContaining({id:suggestion.id, version:1, status:'accepted', reviewNote:decision.note}));
});
