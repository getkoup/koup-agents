import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import type { PreferenceHistory } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { clientPreference } from '../src/preferences';
import { chatCoaching } from '../src/coaching';
import { buildPrompt } from '../src/prompt';
import { FakeRunner } from '../src/runner/fake';
import { reportFixture } from './report-fixture';

const { pg, q, user, other, client, second, chat, different } = reportFixture();
const owner = crypto.randomUUID();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID() } as unknown as Config;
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
  await q`update app.card set status='done' where id=${cardId}`;
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
    select ${run},id,agent_id,'fixture','fixture','succeeded' from app.card where id=${cardId}`;
  if (report) {
    const input = {name:'lead_sources',client_id:client,from:'2026-11-12',to:'2026-11-14'};
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${conversation},'tool.started',${JSON.stringify({name:'report',input})}::jsonb),
      (${run},${conversation},'tool.completed','{"name":"report","isError":false,"outputPreview":"DO NOT COPY"}')`;
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at)
    select ${answer},${conversation},'assistant',agent_id,id,${run},'Original response',clock_timestamp()
    from app.card where id=${cardId}`;
  return { run, answer };
}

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
  const prompt = buildPrompt(card!, {coaching,clientName:'Test',clientOrdinal:1,actingRole:'account_manager',actingName:'Member',dataAsOf:null});
  expect(prompt).toContain('DM messaging conversations separately');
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
      '{"text":"Check the report","intent":"ask"}',${root},${root}) returning *`;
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
    '{"text":"Check the original period","intent":"ask"}',${root.cardId},${root.cardId}) returning *`;
  expect(await chatCoaching(q,child!)).toMatchObject({preference:body.content,revise:{question:'First request'}});
  expect(await chatCoaching(q,{...child,input:{intent:'assign'}})).toBeUndefined();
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
  expect(await call(owner, path, 'POST', {...decision, confirm:true})).toMatchObject({saved:true, version:2});
  expect([...await state()]).toEqual([{...initial[0],instructions:decision.instructions,config_version:2}]);
  const revert = '/studio/agents/meta_manager/revert';
  await call(user, revert, 'POST', {version:2, toVersion:1, confirm:true}, 403);
  expect(await call(owner, revert, 'POST', {version:2, toVersion:1, confirm:true})).toMatchObject({saved:true, version:3});
  expect([...await state()]).toEqual([{...initial[0],config_version:3}]);
  const { suggestions } = await call<{suggestions:object[]}>(user, '/agent-suggestions');
  expect(suggestions).toContainEqual(expect.objectContaining({id:suggestion.id, version:2, status:'accepted', reviewNote:decision.note}));
});
