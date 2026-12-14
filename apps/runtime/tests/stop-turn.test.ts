import { beforeAll, expect, spyOn, test } from 'bun:test';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import { chatTasks } from '../src/chat-tasks.ts';
import type { Config } from '../src/config.ts';
import { buildContextPack } from '../src/context/pack.ts';
import { setDbForTests, type Q } from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';
import type { Row } from '../src/util.ts';
import { reportFixture } from './report-fixture.ts';

// POST /conversations/:id/cancel through the real router and handler, on an
// isolated in-memory database. Only the dispatcher's cancel call is observed.
const { pg, q, user, other, client } = reportFixture();
const owner = crypto.randomUUID(), previewId = crypto.randomUUID();
const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [], sessionSecret: crypto.randomUUID() } as unknown as Config;
const server = { requestIP: () => null, timeout() {} };
const cookieFor = (principal: string) => COOKIE + '=' + signSession(cfg.sessionSecret, principal);
const app = createApp(cfg, new FakeRunner());
const cancelled: string[] = [];
const realCancel = app.dispatcher.cancelCard.bind(app.dispatcher);
spyOn(app.dispatcher, 'cancelCard').mockImplementation(async (id: string) => { cancelled.push(id); await realCancel(id); });

beforeAll(async () => {
  // The shared adapter lacks postgres.js's json helper, which card events use.
  const json = (v: unknown) => JSON.stringify(v);
  const begin = q.begin.bind(q) as unknown as (fn: (tx: Q) => Promise<unknown>) => Promise<unknown>;
  Object.assign(q, { json, begin: (fn: (tx: Q) => Promise<unknown>) => begin(tx => fn(Object.assign(tx, { json }))) });
  setDbForTests(q);
  await pg.exec('reset role');
  for (const path of ['migrations/0012_support_preview', 'migrations/0013_support_revocation']) {
    await pg.exec(await Bun.file(new URL('../../../packages/db/' + path + '.sql', import.meta.url)).text());
  }
  await pg.exec('grant select on app.support_preview to koup_agents_api');
  await q`insert into app.app_user(id,handle,display_name,role,can_kill_switch) values (${owner},'owner','Owner','owner',true)`;
  await q`insert into app.support_preview(owner_id,user_id,id) values (${owner},${user},${previewId})`;
  await q`insert into app.handoff_rule values ('account_analyst','meta_manager'),('meta_manager','creative_head')`;
  await q`insert into app.agent_tool values ('mother','booking_counts'),('mother','route_to_agent'),
    ('account_analyst','handoff'),('meta_manager','handoff')`;
  await q`insert into app.agent(id,name,kind,access_group,description,sort) values ('account_success','Success','ai','analyst','',5)`;
  await pg.exec('set role koup_agents_api');
});

let tick = Date.UTC(2026, 11, 12);
const at = () => new Date(tick += 1000);

async function conversation(owner_ = user) {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${owner_},'Chat')`;
  return id;
}

async function ask(chat: string, text: string, status = 'queued', actor = user, extra: { attempts?: number; notBefore?: Date } = {}) {
  const message = crypto.randomUUID(), sent = at();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content,created_at)
    values (${message},${chat},'user',${actor},${text},${sent})`;
  const [card] = await q`insert into app.card(kind,status,agent_id,title,origin,acting_user_id,client_id,client_scope,
      conversation_id,input,interactive,created_at,lease_owner,attempts,not_before)
    values ('question',${status},'mother','Fixture','user',${actor},${client},${[client]}::uuid[],${chat},
      ${JSON.stringify({ messageId: message, text })}::jsonb,true,${sent},${status === 'running' ? 'worker' : null},
      ${extra.attempts ?? (status === 'queued' ? 0 : 1)},${extra.notBefore ?? null}) returning *`;
  return card!;
}

// Mirrors route_to_agent (Mother → specialist question) and handoff (AI → AI, outside the chat stream).
async function spawn(parent: Row, agent: string, opts: { notBefore?: Date; kind?: string; conversation?: string | null } = {}) {
  const routed = parent.agent_id === 'mother';
  const kind = opts.kind ?? (routed ? 'question' : 'handoff');
  const input = routed ? { messageId: parent.input.messageId, intent: 'ask', text: 'Check details' } : { brief: 'Check details' };
  await q`update app.card set status='running',lease_owner='worker' where id=${parent.id} and status='queued'`;
  const conv = opts.conversation === undefined ? parent.conversation_id : opts.conversation;
  const [card] = await q`select app_private.spawn_card(${parent.id},${agent},${kind}::app.card_kind,${client},'Check details',
    ${JSON.stringify(input)}::jsonb,${kind === 'follow_up' ? 'follow_up' : routed ? 'user' : 'handoff'}::app.card_origin,
    ${[client]}::uuid[],${routed},${conv},${opts.notBefore ?? null},'agent',${parent.agent_id}) as id`;
  await q`update app.card set created_at=${at()} where id=${card!.id}`;
  return (await q`select * from app.card where id=${card!.id}`)[0]!;
}

// The parent's run ended after handing off; it now only waits for its children.
const release = (card: Row) => q`update app.card set lease_owner=null where id=${card.id}`;
const start = (card: Row) => q`update app.card set status='running',lease_owner='worker',attempts=1 where id=${card.id}`;
const status = async (...cards: Row[]) =>
  Object.fromEntries((await q`select id,status from app.card where id=any(${cards.map(c => c.id)}::uuid[])`).map(r => [r.id, r.status]));

async function stop(chat: string, cookie = cookieFor(user)) {
  cancelled.length = 0;
  const res = await app.handle(new Request(`http://localhost/api/conversations/${chat}/cancel`, { method: 'POST', headers: { cookie } }), server);
  return { status: res.status, body: await res.json() as unknown, cancelled: [...cancelled].sort() };
}

async function call(method: string, path: string, body?: unknown) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: cookieFor(user), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  }), server);
  return { status: res.status, body: await res.json() as Record<string, any> };
}

async function finishedReport(chat: string, text: string) {
  const card = await ask(chat, text, 'done');
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${run},${card.id},'mother','fixture','fixture','succeeded',${at()})`;
  await q`insert into app.message(conversation_id,role,agent_id,run_id,card_id,content,created_at)
    values (${chat},'assistant','mother',${run},${card.id},'Bookings were 4.',${at()})`;
  return { card, run, seq: await bookingRead(card, run) };
}

async function bookingRead(card: Row, run: string) {
  const id = crypto.randomUUID();
  const date = { from: '2026-12-11', to: '2026-12-11', timezone: 'America/Denver' };
  const [s] = await q`insert into app.run_event(run_id,card_id,conversation_id,type,data) values
    (${run},${card.id},${card.conversation_id},'tool.started',${JSON.stringify({ name: 'booking_counts', input: { client_id: client }, toolCallId: id })}::jsonb)
    returning seq`;
  await q`insert into app.run_event(run_id,card_id,conversation_id,type,data) values
    (${run},${card.id},${card.conversation_id},'tool.completed',${JSON.stringify({ name: 'booking_counts', toolCallId: id, isError: false, reportPeriod: date })}::jsonb)`;
  return Number(s!.seq);
}

test('Stop cancels the whole current turn across routing and multi-hop handoffs, and nothing else', async () => {
  const chat = await conversation(), elsewhere = await conversation(), theirs = await conversation(other);
  const history = await finishedReport(chat, 'How many bookings yesterday?');
  const root = await ask(chat, 'How did Mango do yesterday and why did bookings change?');
  const analyst = await spawn(root, 'account_analyst');
  await release(root);
  await start(analyst);
  const meta = await spawn(analyst, 'meta_manager');
  await release(analyst);
  await start(meta);
  const creative = await spawn(meta, 'creative_head');
  // Scheduled checks in the same tree, and a person's task outside the chat stream.
  const later = await spawn(meta, 'account_success', { kind: 'follow_up', notBefore: new Date(Date.now() + 3 * 86400_000), conversation: null });
  const next = await ask(chat, 'Why did bookings fall?');
  const sideChat = await ask(elsewhere, 'Separate chat', 'running');
  const otherUser = await ask(theirs, 'Their question', 'running', other);
  const [scheduled] = await q`insert into app.card(kind,status,agent_id,title,origin,acting_user_id,client_id,client_scope,interactive,not_before)
    values ('handoff','queued','account_success','Morning brief','system',${user},${client},${[client]}::uuid[],false,${new Date(Date.now() + 86400_000)}) returning *`;

  // The cancelled analyst read evidence before Stop. Its run never succeeded.
  const killedRun = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status,started_at)
    values (${killedRun},${analyst.id},'account_analyst','fixture','fixture','running',${at()})`;
  await bookingRead(analyst, killedRun);

  // Parents that handed off show as done in Activity; the active hop shows as running.
  const before = Object.fromEntries((await chatTasks(q, chat, user)).map(t => [t.cardId, t.status]));
  expect([before[root.id], before[analyst.id], before[meta.id], before[creative.id], before[next.id]])
    .toEqual(['done', 'done', 'running', 'queued', 'queued']);

  const res = await stop(chat);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ ok: true });
  expect(res.cancelled).toEqual([root.id, analyst.id, meta.id, creative.id].sort());
  expect(await status(root, analyst, meta, creative, later, next, sideChat, otherUser, scheduled!, history.card)).toEqual({
    [root.id]: 'cancelled', [analyst.id]: 'cancelled', [meta.id]: 'cancelled', [creative.id]: 'cancelled',
    [later.id]: 'queued', [next.id]: 'queued', [sideChat.id]: 'running',
    [otherUser.id]: 'running', [scheduled!.id]: 'queued', [history.card.id]: 'done',
  });
  const events = await q`select card_id,data from app.card_event where type='status' and card_id=any(${res.cancelled}::uuid[])`;
  expect(events.map(e => e.card_id).sort()).toEqual(res.cancelled);
  expect(events.every(e => e.data.to === 'cancelled')).toBe(true);

  // The queue continues: the next question is now the first pending turn and can still be removed explicitly.
  const tasks = await chatTasks(q, chat, user);
  expect(tasks.find(t => t.cardId === next.id)).toMatchObject({ status: 'queued', canRemove: true });
  expect(tasks.filter(t => [root.id, analyst.id, meta.id].includes(t.cardId)).map(t => t.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  // The stopped turn is the previous one: its partial evidence is not offered to the
  // next run. Chat no longer resumes sessions; the next run's context is the pack.
  await q`insert into app.answer_evidence(run_id,card_id,conversation_id,agent_id,client_id,tool,args,digest)
    values (${killedRun},${analyst.id},${chat},'account_analyst',${client},'booking_counts',
      ${JSON.stringify({ client_id: client })}::jsonb,'stopped read: 9 bookings')`;
  const pack = (await buildContextPack(q, next, 'mother')).messages.map(m => m.content).join('\n');
  expect(pack).not.toContain('stopped read');
  expect(pack).toContain('Bookings were 4.');
  expect(pack).not.toContain('Why did bookings fall?');
  expect(history.seq).toBeGreaterThan(0);
  // Unrelated history remains readable.
  const read = await call('GET', `/conversations/${chat}`);
  expect(read.status).toBe(200);
  expect(read.body.messages.map((m: { content: string }) => m.content)).toContain('Bookings were 4.');
  expect(read.body.tasks.find((t: { cardId: string }) => t.cardId === history.card.id)).toMatchObject({ status: 'done' });

  // Explicit removal of a queued question still works and is separate from Stop.
  const extra = await ask(chat, 'Also check leads');
  expect((await call('POST', `/conversations/${chat}/unqueue`, { cardId: extra.id })).status).toBe(200);
  expect(await status(extra, next)).toEqual({ [extra.id]: 'cancelled', [next.id]: 'queued' });

  // A second Stop targets only the following turn, which is now current.
  const again = await stop(chat);
  expect(again.cancelled).toEqual([next.id]);
  expect(await status(later, scheduled!, sideChat, otherUser)).toEqual({
    [later.id]: 'queued', [scheduled!.id]: 'queued', [sideChat.id]: 'running', [otherUser.id]: 'running',
  });
  // Nothing left of mine: Stop is a no-op rather than reaching other work.
  expect((await stop(chat)).cancelled).toEqual([]);
}, 30_000);

test('Stop on a paused retry or queued first question cancels that turn only, and a question asked afterwards is untouched', async () => {
  const chat = await conversation();
  // Waiting to retry after a failed attempt.
  const paused = await ask(chat, 'Bookings yesterday?', 'queued', user, { attempts: 1, notBefore: new Date(Date.now() + 60_000) });
  const queued = await ask(chat, 'And cancellations?');
  expect((await chatTasks(q, chat, user))[0]).toMatchObject({ cardId: paused.id, status: 'queued', canRemove: false });
  expect((await stop(chat)).cancelled).toEqual([paused.id]);
  expect(await status(paused, queued)).toEqual({ [paused.id]: 'cancelled', [queued.id]: 'queued' });

  // A routed specialist that has not started yet belongs to its parent's turn.
  await start(queued);
  const routed = await spawn(queued, 'account_analyst');
  await release(queued);
  const fresh = await ask(chat, 'Unrelated: list my clients');
  expect((await stop(chat)).cancelled).toEqual([queued.id, routed.id].sort());
  expect(await status(queued, routed, fresh)).toEqual({ [queued.id]: 'cancelled', [routed.id]: 'cancelled', [fresh.id]: 'queued' });
}, 30_000);

test('Stop cannot reach another person or be used from an Owner preview', async () => {
  const chat = await conversation();
  const running = await ask(chat, 'How did Mango do yesterday?', 'running');
  const routed = await spawn(running, 'account_analyst');

  // The other account has access to the same client but not to this chat.
  const intruder = await stop(chat, cookieFor(other));
  expect(intruder.status).toBe(404);
  expect(intruder.cancelled).toEqual([]);

  // An Owner viewing as this person sees the workspace read-only.
  const preview = await stop(chat, cookieFor(`${owner}:${user}:${previewId}`));
  expect(preview.status).toBe(403);
  expect(preview.cancelled).toEqual([]);
  // Nor can the Owner stop it from their own account.
  const ownerSelf = await stop(chat, cookieFor(owner));
  expect(ownerSelf.status).toBe(404);
  expect(ownerSelf.cancelled).toEqual([]);

  expect(await status(running, routed)).toEqual({ [running.id]: 'waiting_child', [routed.id]: 'queued' });
  expect((await stop(chat)).cancelled).toEqual([running.id, routed.id].sort());
}, 30_000);
