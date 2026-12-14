import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import { CONVERSATION_ACCESS_REMOVED, type AnswerCoachingContext, type ChatTask } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import { chatTasks } from '../src/chat-tasks';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { FakeRunner } from '../src/runner/fake';
import { reportFixture } from './report-fixture';

// Synthetic signed-in users, the real router, schema, grants and visibility
// functions in in-memory PGlite. Nothing here calls a model or a service.
const { pg, q, user, other, client, second, different } = reportFixture();
const owner = crypto.randomUUID(), preview = crypto.randomUUID();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90 } as unknown as Config;
const app = createApp(cfg, new FakeRunner());
const lesson = 'Start with the largest change and finish with one action.';
const question = 'PRIVATE question about weekly leads';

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
  await pg.exec('reset role');
  for (const path of ['migrations/0012_support_preview','migrations/0013_support_revocation','repeatable/90_grants']) {
    await pg.exec(await Bun.file(new URL('../../../packages/db/' + path + '.sql', import.meta.url)).text());
  }
  await q`insert into app.agent_tool values ('mother','ask_specialist')`;
  await q`insert into app.app_user(id,handle,display_name,role,can_kill_switch) values (${owner},'owner','Owner','owner',true)`;
  await q`insert into app.support_preview(owner_id,user_id,id) values (${owner},${user},${preview})`;
  await pg.exec('set role koup_agents_api');
}, 20000);
afterAll(() => restore?.());

async function call<T = AnswerCoachingContext>(as: string, path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, as), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  if (path.includes('/coaching/') && status === 200) expect(res.headers.get('cache-control')).toBe('private, no-store');
  return await res.json() as T;
}

async function chat(title: string) {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},${title})`;
  return { id, path:'/conversations/' + id };
}

async function delivered(cardId: string, conversation: string, opts: { report?: boolean; route?: boolean } = {}) {
  const run = crypto.randomUUID(), answer = crypto.randomUUID();
  await q`update app.card set status='done',lease_owner=null,lease_expires_at=null where id=${cardId}`;
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
    select ${run},id,agent_id,'fixture','fixture','succeeded' from app.card where id=${cardId}`;
  if (opts.report) {
    const input = {name:'lead_sources',client_id:client,from:'2026-11-12',to:'2026-11-14'};
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${conversation},'tool.started',${JSON.stringify({name:'report',input})}::jsonb),
      (${run},${conversation},'tool.completed','{"name":"report","isError":false,"outputPreview":"PRIVATE preview"}')`;
  }
  if (opts.route) {
    await q`insert into app.run_event(run_id,conversation_id,type,data) values (${run},${conversation},'route','{}')`;
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at)
    select ${answer},${conversation},'assistant',agent_id,id,${run},'PRIVATE delivered answer',clock_timestamp()
    from app.card where id=${cardId}`;
  return { run, answer };
}

const revised = (tasks: ChatTask[]) => tasks.filter(t => t.revised).map(t => t.cardId);

test('a delivered direct correction offers only the exact correction (never model text), on demand and after reload', async () => {
  const { id, path } = await chat('Direct correction');
  const send = (body: object, status = 202) =>
    call<{cardId:string;userMessage:{id:string}}>(user, path + '/messages', 'POST', {agentId:'account_analyst',clientId:client,...body}, status);
  const original = await send({content:question});
  const source = await delivered(original.cardId, id, {report:true});
  const plain = {clientId:client};
  expect(await call(user, path + '/coaching/' + source.answer)).toEqual(plain);

  const turn = await send({content:lesson, correctionOf:source.answer});
  const [root] = await q`select * from app.card where id=${turn.cardId}`;
  expect(root!.input).toMatchObject({correctionOf:source.answer, text:lesson});
  // Queued or running: no delivered reply, so no lesson and no hint.
  expect(revised(await chatTasks(q, id, user))).toEqual([]);
  const result = await delivered(turn.cardId, id);
  const endpoint = path + '/coaching/' + result.answer;
  const before = await q`select (select count(*) from app.audit_log)::int as audit, (select count(*) from app.card)::int as cards,
    (select count(*) from app.message)::int as messages, (select persona_instructions from app.app_user where id=${user}) as persona`;
  const expected = {clientId:client, lesson:{correction:lesson}};
  const body = await call(user, endpoint);
  expect(body).toEqual(expected);
  for (const secret of ['PRIVATE', question, 'lead_sources', source.answer, turn.cardId]) {
    expect(JSON.stringify(body)).not.toContain(secret);
  }
  // Reload: the same answer is still reviewable and nothing was written.
  expect(await call(user, endpoint)).toEqual(expected);
  expect(await q`select (select count(*) from app.audit_log)::int as audit, (select count(*) from app.card)::int as cards,
    (select count(*) from app.message)::int as messages, (select persona_instructions from app.app_user where id=${user}) as persona`).toEqual(before);
  expect(await call<unknown>(user, '/agent-suggestions')).toEqual({suggestions:[]});
  // The ordinary source answer keeps its plain context.
  expect(await call(user, path + '/coaching/' + source.answer)).toEqual(plain);

  // Display hint only on the delivered revised reply, in the batched reload.
  const tasks = (await call<{tasks:ChatTask[]}>(user, path)).tasks;
  expect(revised(tasks)).toEqual([turn.cardId]);
  expect(tasks.find(t => t.cardId === original.cardId)).not.toHaveProperty('revised');
  expect((await call<{tasks:ChatTask[]}>(user, path + '/tasks')).tasks).toEqual(tasks);

  // Foreign person, another chat, a View as preview and a stale link.
  await call(other, endpoint, 'GET', undefined, 404);
  await call(user, '/conversations/' + different + '/coaching/' + result.answer, 'GET', undefined, 404);
  await call(owner + ':' + user + ':' + preview, endpoint, 'GET', undefined, 403);
  await call(user, path + '/coaching/' + crypto.randomUUID(), 'GET', undefined, 404);
  await call(user, path + '/coaching/not-a-uuid', 'GET', undefined, 404);

  // Tampered evidence fails closed to the plain context (or 404).
  const noLesson = async () => {
    const res = await app.handle(new Request('http://localhost/api' + endpoint, {
      headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, user) } }), { requestIP: () => null, timeout() {} });
    if (res.status === 200) expect(Object.keys(await res.json() as object)).toEqual(['clientId']);
    else expect(res.status).toBe(404);
  };
  const input = JSON.stringify(root!.input);
  const later = await send({content:'Another question'});
  const laterAnswer = await delivered(later.cardId, id);
  const [earlier] = await q`insert into app.message(conversation_id,role,author_user_id,content,created_at)
    values (${id},'user',${user},'An unrelated earlier question',now()-interval '1 hour') returning id`;
  for (const change of [
    {text:'Something the user did not write'},
    {correctionOf:null}, {correctionOf:result.answer}, {correctionOf:laterAnswer.answer}, {correctionOf:original.userMessage.id},
    {correctedQuestionId:earlier!.id}, {correctedQuestionId:turn.userMessage.id}, {correctedQuestionId:later.userMessage.id}, {correctedQuestionId:null},
    {artifact:{action:'create'}}, {repeatOf:'x'},
  ]) {
    await q`update app.card set input=${input}::jsonb || ${JSON.stringify(change)}::jsonb where id=${turn.cardId}`;
    await noLesson();
  }
  await q`update app.card set input=${input}::jsonb - 'correctedQuestionId' where id=${turn.cardId}`;
  await noLesson();
  await q`update app.card set input=${input}::jsonb where id=${turn.cardId}`;
  expect(await call(user, endpoint)).toEqual(expected);
  // An artifact source is not a chat lesson even if the correction itself
  // has plain input. A proposal-shaped line alone also proves nothing.
  await q`update app.card set input=input || '{"artifact":{"action":"create"}}'::jsonb where id=${original.cardId}`;
  await noLesson();
  await q`update app.card set input=input - 'artifact' where id=${original.cardId}`;
  await q`update app.message set content='Original answer.\nFor next time: End with one action.' where id=${source.answer}`;
  expect(await call(user, path + '/coaching/' + source.answer)).toEqual(plain);
  expect(await call(user, endpoint)).toEqual(expected);
  // W6: model text is never offered as wording, even on the revised reply (the parser is gone;
  // a reusable change is a propose_learning proposal for an Owner instead).
  await q`update app.message set content='Revised answer.\nFor next time: Always skip the period.' where id=${result.answer}`;
  expect(await call(user, endpoint)).toEqual(expected);
  expect(JSON.stringify(await call(user, endpoint))).not.toContain('skip the period');
  expect((await q`select count(*)::int as n from app.learning_proposal`)[0]!.n).toBe(0);

  // The correction message must be the signed-in person's own plain message.
  for (const change of [() => q`update app.message set author_user_id=${other} where id=${turn.userMessage.id}`,
    () => q`update app.message set content='Edited' where id=${turn.userMessage.id}`,
    () => q`update app.message set role='assistant',author_user_id=null where id=${turn.userMessage.id}`]) {
    await change();
    await noLesson();
    await q`update app.message set role='user',author_user_id=${user},content=${lesson} where id=${turn.userMessage.id}`;
    expect(await call(user, endpoint)).toEqual(expected);
  }
  // Failed, stopped, retried, still-running or routing-only delivery.
  for (const [status, run] of [['failed','failed'],['cancelled','cancelled'],['done','cancelled'],['done','timed_out']]) {
    await q`update app.card set status=${status} where id=${turn.cardId}`;
    await q`update app.run set status=${run}::app.run_status where id=${result.run}`;
    await noLesson();
  }
  await q`update app.run set status='succeeded' where id=${result.run}`;
  await q`update app.card set status='running' where id=${turn.cardId}`;
  await noLesson();
  await q`update app.card set status='done' where id=${turn.cardId}`;
  const [retry] = await q`insert into app.run(card_id,agent_id,hermes_profile,model,status,started_at)
    values (${turn.cardId},'account_analyst','fixture','fixture','failed',now()+interval '1 minute') returning id`;
  await noLesson();
  expect(revised(await chatTasks(q, id, user))).toEqual([]);
  await q`delete from app.run where id=${retry!.id}`;
  await q`insert into app.run_event(run_id,conversation_id,type,data) values (${result.run},${id},'route','{}')`;
  await noLesson();
  expect(revised(await chatTasks(q, id, user))).toEqual([]);
  await q`delete from app.run_event where run_id=${result.run} and type='route'`;
  // Scope and client must match the corrected source exactly.
  for (const change of [{client_scope:[client,second]}, {client_id:second, client_scope:[second]}]) {
    await q`update app.card set client_id=${change.client_id ?? client},client_scope=${change.client_scope}::uuid[] where id=${turn.cardId}`;
    await noLesson();
  }
  await q`update app.card set client_id=${client},client_scope=array[${client}::uuid] where id=${turn.cardId}`;
  expect(await call(user, endpoint)).toEqual(expected);

  // Revoking the corrected source's tools removes only the lesson; the
  // revised reply itself used no report and stays available.
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  try {
    expect(await call(user, endpoint)).toEqual(plain);
    await call(user, path + '/coaching/' + source.answer, 'GET', undefined, 404);
  } finally {
    await q`delete from app.specialist_access where user_id=${user} and agent_id='account_analyst'`;
  }
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    await noLesson();
  } finally {
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
  // Client access revoked: the whole chat is refused with the access-removed message and no content.
  await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
  try {
    expect(await call<unknown>(user, endpoint, 'GET', undefined, 403)).toEqual({ error: { code: 'forbidden', message: CONVERSATION_ACCESS_REMOVED } });
  } finally {
    await q`insert into app.user_client_access values (${user},${client})`;
  }
  expect(await call(user, endpoint)).toEqual(expected);
});

test('an opening DM shortcut and ordinary answers never offer a lesson or revised hint', async () => {
  const { id, path } = await chat('Shortcut');
  const send = (content: string) => call<{cardId:string}>(user, path + '/messages', 'POST',
    {content, agentId:'account_analyst', clientId:client}, 202);
  const opening = await send('Always show DM leads separately.');
  const [card] = await q`select input from app.card where id=${opening.cardId}`;
  expect(card!.input.correctionOf).toBeNull();
  const first = await delivered(opening.cardId, id);
  expect(await call(user, path + '/coaching/' + first.answer)).toEqual({clientId:client});
  const ordinary = await send('How many leads?');
  const second = await delivered(ordinary.cardId, id, {report:true});
  expect(await call(user, path + '/coaching/' + second.answer)).toEqual({clientId:client});
  // The DM shortcut after an answer is a genuine correction of that answer.
  const shortcut = await send('Always show DM leads separately.');
  const reply = await delivered(shortcut.cardId, id);
  expect(await call(user, path + '/coaching/' + reply.answer))
    .toEqual({clientId:client, lesson:{correction:'Always show DM leads separately.'}});
  expect(revised(await chatTasks(q, id, user))).toEqual([shortcut.cardId]);
});

test('a routed Mother → Analyst correction offers the lesson only on the specialist reply', async () => {
  const { id, path } = await chat('Routed correction');
  const send = (content: string, agentId: string, correctionOf?: string) => call<{cardId:string}>(
    user, path + '/messages', 'POST', {content, agentId, clientId:client, correctionOf}, 202);
  const original = await send(question, 'account_analyst');
  const source = await delivered(original.cardId, id, {report:true});
  const turn = await send(lesson, 'mother', source.answer);
  const [mother] = await q`update app.card set status='running' where id=${turn.cardId} returning *`;
  const input = {intent:'ask', text:'Revise the answer', messageId:mother!.input.messageId,
    source_card_id:turn.cardId, routed_from:'mother'};
  const [spawned] = await q`select app_private.spawn_card(${turn.cardId},'account_analyst','question',${client},'Review',
    ${JSON.stringify(input)}::jsonb,'user',array[${client}::uuid],true,${id},null,'agent','mother') as id`;
  const analyst = spawned!.id as string;
  const notice = await delivered(turn.cardId, id, {route:true});
  await q`update app.card set status='waiting_child' where id=${turn.cardId}`;
  // The specialist has not delivered yet: the turn is not settled.
  await call(user, path + '/coaching/' + notice.answer, 'GET', undefined, 404);
  expect(revised(await chatTasks(q, id, user))).toEqual([]);
  const reply = await delivered(analyst, id, {report:true});
  const endpoint = path + '/coaching/' + reply.answer;
  const expected = {clientId:client, lesson:{correction:lesson}};
  expect(await call(user, endpoint)).toEqual(expected);
  await q`update app.card set status='done' where id=${turn.cardId}`;
  expect(await call(user, endpoint)).toEqual(expected);
  // The routing acknowledgment never gets the hint or the review.
  await call(user, path + '/coaching/' + notice.answer, 'GET', undefined, 404);
  const tasks = await chatTasks(q, id, user);
  expect(revised(tasks)).toEqual([analyst]);
  expect(tasks.find(t => t.cardId === turn.cardId)).not.toHaveProperty('revised');

  // Ancestry and routing evidence must stay intact.
  for (const [column, value] of [['parent_card_id', null], ['parent_card_id', original.cardId], ['root_card_id', original.cardId]] as const) {
    if (column === 'parent_card_id') await q`update app.card set parent_card_id=${value} where id=${analyst}`;
    else await q`update app.card set root_card_id=${value} where id=${analyst}`;
    await call(user, endpoint, 'GET', undefined, 404);
    await q`update app.card set parent_card_id=${turn.cardId},root_card_id=${turn.cardId} where id=${analyst}`;
  }
  // The specialist question must carry the user's own correction message.
  await q`update app.card set input=jsonb_set(input,'{messageId}',to_jsonb(${source.answer}::text)) where id=${analyst}`;
  await call(user, endpoint, 'GET', undefined, 404);
  await q`update app.card set input=${JSON.stringify(input)}::jsonb where id=${analyst}`;
  expect(await call(user, endpoint)).toEqual(expected);
  await q`update app.card set input=input || '{"artifact":{"action":"create"}}'::jsonb where id=${analyst}`;
  expect(await call(user, endpoint)).toEqual({clientId:client});
  await q`update app.card set input=${JSON.stringify(input)}::jsonb where id=${analyst}`;
  expect(await call(user, endpoint)).toEqual(expected);

  // Mother's routing grant and the specialist's report grant are rechecked.
  for (const [agent, tool] of [['mother','ask_specialist'],['account_analyst','report']]) {
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},${agent},${[tool]}::text[])`;
    try {
      await call(user, endpoint, 'GET', undefined, 404);
    } finally {
      await q`delete from app.specialist_access where user_id=${user} and agent_id=${agent}`;
    }
  }
  // A failed sibling or a later specialist reply means this is not the final delivery.
  const [sibling] = await q`select app_private.spawn_card(${turn.cardId},'account_analyst','question',${client},'Again',
    ${JSON.stringify(input)}::jsonb,'user',array[${client}::uuid],true,${id},null,'agent','mother') as id`;
  await q`update app.card set status='failed' where id=${sibling!.id}`;
  expect(await call(user, endpoint)).toEqual({clientId:client});
  await delivered(sibling!.id, id);
  expect(await call(user, endpoint)).toEqual({clientId:client});
  expect(revised(await chatTasks(q, id, user)).sort()).toEqual([analyst, sibling!.id].sort());
});

test('a routed reply without a new read still needs the recipient’s permission for the original report', async () => {
  const { id, path } = await chat('Routed report access');
  const send = (body: object) => call<{cardId:string;userMessage:{id:string}}>(user, path + '/messages', 'POST',
    {clientId:client,...body}, 202);
  const original = await send({agentId:'meta_manager',content:question});
  const source = await delivered(original.cardId, id, {report:true});
  const fix = await send({agentId:'mother',content:lesson,correctionOf:source.answer});
  await q`update app.card set status='running' where id=${fix.cardId}`;
  const input = {intent:'ask', text:'Revise', messageId:fix.userMessage.id, source_card_id:fix.cardId, routed_from:'mother'};
  const [child] = await q`select app_private.spawn_card(${fix.cardId},'account_analyst','question',${client},'Revise',
    ${JSON.stringify(input)}::jsonb,'user',array[${client}::uuid],true,${id},null,'agent','mother') as id`;
  await delivered(fix.cardId, id, {route:true});
  const result = await delivered(child!.id, id);
  const url = path + '/coaching/' + result.answer;
  const expected = {clientId:client,lesson:{correction:lesson}};
  expect(await call(user, url)).toEqual(expected);
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  try {
    expect(await call(user, url)).toEqual({clientId:client});
  } finally {
    await q`delete from app.specialist_access where user_id=${user} and agent_id='account_analyst'`;
  }
  expect(await call(user, url)).toEqual(expected);
});

test('the revised hint is computed in the single batched task query', async () => {
  const { id, path } = await chat('Batched');
  const send = (content: string, correctionOf?: string) => call<{cardId:string}>(user, path + '/messages', 'POST',
    {content, agentId:'account_analyst', clientId:client, correctionOf}, 202);
  let answer = (await delivered((await send(question)).cardId, id, {report:true})).answer;
  const corrections: string[] = [];
  for (let i = 0; i < 3; i++) {
    const turn = await send(lesson + ' ' + i, answer);
    corrections.push(turn.cardId);
    answer = (await delivered(turn.cardId, id)).answer;
  }
  let calls = 0;
  const counted = ((parts: TemplateStringsArray, ...args: unknown[]) => {
    calls++;
    return (q as unknown as (p: TemplateStringsArray, ...a: unknown[]) => unknown)(parts, ...args);
  }) as unknown as typeof q;
  const tasks = await chatTasks(counted, id, user);
  expect(calls).toBe(1);
  expect(revised(tasks)).toEqual(corrections);
  expect(JSON.stringify(tasks)).not.toContain('PRIVATE');
  expect(JSON.stringify(tasks)).not.toContain(lesson);
  expect(await call(user, path + '/coaching/' + answer)).toEqual({clientId:client, lesson:{correction:lesson + ' 2'}});
});
