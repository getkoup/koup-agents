import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import type { AnswerCoachingContext, PreferenceHistory } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import { correctionProposal } from '../src/correction-proposal';
import * as database from '../src/db';
import { clientPreference } from '../src/preferences';
import { FakeRunner } from '../src/runner/fake';
import type { Runner, RunnerInput } from '../src/runner/types';
import * as util from '../src/util';
import { reportFixture } from './report-fixture';

// A synthetic signed-in journey: real chat and correction routes, dispatcher,
// permission functions and in-memory PGlite. Only Hermes is an in-process
// fake that answers from the prompt it receives, as a model would.
const { pg, q, user, other, client, second } = reportFixture();
const owner = crypto.randomUUID();

const LESSON = 'Start with the largest change and finish with one action.';
const PROPOSAL = 'Lead with the largest change. End with one action.';
const ONE_OFF = 'Use the previous day for this answer only.';
const ASKED = '"For next time: "';

// Mira routes the next question to the Analyst, as the MCP route tool would.
let route = false;
const calls: RunnerInput[] = [];
const runner: Runner = { start(input, emit) {
  calls.push(input);
  const coordinator = input.prompt.includes('Specialist: Coordinator');
  const routing = coordinator && route;
  return new FakeRunner(() => ({
    text: routing ? 'Asking the Analyst.' : input.prompt.includes(ASKED) && !input.prompt.includes(ONE_OFF)
      ? 'Bookings rose by 12, led by the spring campaign. Next, raise its budget.\nFor next time: ' + PROPOSAL
      : 'Bookings rose by 12 this week.',
    effect: async () => {
      if (!routing) return;
      route = false;
      const parent = /card_id: ([0-9a-f-]{36})/.exec(input.prompt)![1]!;
      const [p] = await q`select conversation_id, input, client_id, client_scope from app.card where id=${parent}`;
      const child = { text: 'How did bookings change?', intent: 'ask', routed_from: 'mother', source_card_id: parent, messageId: p!.input.messageId };
      emit({type:'tool_use', name:'route_to_agent', input:{agent_id:'account_analyst'}});
      const [routed] = await asSuperuser(() => q`select app_private.spawn_card(${parent}::uuid,'account_analyst','question'::app.card_kind,
        ${p!.client_id}::uuid,'Routed',${JSON.stringify(child)}::jsonb,'user'::app.card_origin,${p!.client_scope}::uuid[],
        true,${p!.conversation_id}::uuid,null,'agent','mother') as card_id`);
      emit({type:'tool_result', name:'route_to_agent', output:{status:'routed',card_id:routed!.card_id}});
    },
  })).start(input, emit);
} };
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90, maxInteractive: 4, maxParallel: 4,
  runTimeoutMs: 60_000 } as unknown as Config;
const app = createApp(cfg, runner);
const dispatcher = app.dispatcher as unknown as Record<string, unknown> & typeof app.dispatcher;

function query(conn: Transaction | typeof pg) {
  return Object.assign((parts: TemplateStringsArray, ...args: unknown[]) => {
    const render = (params: unknown[]): string => parts.reduce((sql, part, i) => {
      const v = args[i - 1];
      const slot = v && typeof v === 'object' && 'render' in v && typeof v.render === 'function'
        ? v.render(params) : '$' + params.push(v);
      return sql + slot + part;
    });
    const run = async () => { const params: unknown[] = []; return (await conn.query(render(params), params)).rows; };
    return { render,
      then: (ok?: (rows: unknown[]) => unknown, fail?: (err: unknown) => unknown) => run().then(ok, fail),
      catch: (fail: (err: unknown) => unknown) => run().catch(fail) };
  }, { json: JSON.stringify });
}
async function asSuperuser<T>(fn: () => Promise<T>) {
  await pg.exec('reset role');
  try { return await fn(); } finally { await pg.exec('set role koup_agents_api'); }
}

let restore: () => void;
beforeAll(async () => {
  const sql = Object.assign(query(pg), {
    begin: (fn: (tx: ReturnType<typeof query>) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
  });
  const mock = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  const logged = spyOn(util, 'log').mockImplementation(() => {});
  restore = () => { mock.mockRestore(); logged.mockRestore(); };
  await pg.refreshArrayTypes();
  await asSuperuser(async () => {
    await q`insert into app.app_user(id,handle,display_name,role,can_kill_switch) values (${owner},'owner','Owner','owner',true)`;
    await q`update app.agent set hermes_profile='fixture-'||id, model='fixture-model', max_turns=5`;
    await q`insert into app.agent_tool values ('mother','route_to_agent')`;
  });
  dispatcher['stopped'] = false;
  dispatcher['lastSweep'] = Number.MAX_SAFE_INTEGER;
});
afterAll(() => { dispatcher['stopped'] = true; restore?.(); });

async function call<T = PreferenceHistory>(as: string, path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, as), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  return await res.json() as T;
}
async function newChat() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${id},${user})`;
  return id;
}
const ask = async (chat: string, content: string, body: { agentId?: string; clientId?: string; correctionOf?: string } = {}) =>
  (await call<{ cardId: string }>(user, '/conversations/' + chat + '/messages', 'POST', { content, ...body }, 202)).cardId;
async function done(card: string) {
  for (let i = 0; i < 300; i++) {
    const [row] = await q`select status from app.card where id=${card}`;
    if (row?.status === 'done' && !(dispatcher['active'] as Map<string, unknown>).has(card)) return;
    await dispatcher.tick();
    await Bun.sleep(3);
  }
  throw new Error('timed out waiting for ' + card);
}
const promptFor = (card: string) => calls.find(c => c.prompt.includes('card_id: ' + card))!.prompt;
const reply = async (card: string) => (await q<{ id: string; content: string }[]>`
  select id, content from app.message where card_id=${card} and role='assistant'`)[0]!;
const children = (root: string) => q<{ id: string }[]>`select id from app.card where root_card_id=${root} order by created_at`;

// Everything a proposal must never change on its own.
const durable = async () => ({
  persona: await call(user, '/persona/history'),
  client: await call(user, '/persona/history?clientId=' + client),
  suggestions: await call<unknown>(user, '/agent-suggestions'),
  agents: await q`select id, instructions, config_version from app.agent order by id`,
});

const reviewAnswer = (chat: string, answer: string, status = 200) =>
  call<AnswerCoachingContext>(user, '/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, status);

test('Analyst: Correct answer → Apply in this chat proposes an inert line, ordinary chat is unchanged', async () => {
  const before = await durable();
  const chat = await newChat();
  const first = await ask(chat, 'How did bookings change?', { agentId: 'account_analyst', clientId: client });
  await done(first);
  expect(promptFor(first)).not.toContain('For next time');
  const original = await reply(first);
  expect(correctionProposal(original.content)).toBeUndefined();
  expect(await reviewAnswer(chat, original.id)).toEqual({clientId:client});

  const fix = await ask(chat, LESSON, { agentId: 'account_analyst', clientId: client, correctionOf: original.id });
  await done(fix);
  const prompt = promptFor(fix);
  expect(prompt).toContain(ASKED);
  expect(prompt).toContain('Omit the line for a one-off fix.');
  const corrected = await reply(fix);
  expect(correctionProposal(corrected.content)).toBe(PROPOSAL);
  expect(await reviewAnswer(chat, corrected.id)).toEqual({ clientId: client, lesson: { correction: LESSON, proposal: PROPOSAL } });

  // A historical follow-up keeps the user's own correction, never the proposal.
  const next = await ask(chat, 'And last week?', { agentId: 'account_analyst', clientId: client });
  await done(next);
  const followup = promptFor(next);
  expect(followup).toContain(JSON.stringify(LESSON));
  expect(followup).not.toContain('For next time');
  expect(followup).not.toContain(PROPOSAL);
  const followupReply = await reply(next);
  expect(correctionProposal(followupReply.content)).toBeUndefined();
  expect(await reviewAnswer(chat, followupReply.id)).toEqual({clientId:client});
  expect(await reviewAnswer(chat, corrected.id)).toEqual({clientId:client, lesson:{correction:LESSON, proposal:PROPOSAL}});

  // An artifact request and an unrelated chat get no marker either.
  const artifact = await ask(chat, '/artifact How did bookings change?', { clientId: client });
  await done(artifact);
  for (const card of [artifact, ...(await children(artifact)).map(c => c.id)]) expect(promptFor(card)).not.toContain('For next time');
  const elsewhere = await ask(await newChat(), 'How did bookings change?', { agentId: 'account_analyst', clientId: client });
  await done(elsewhere);
  expect(promptFor(elsewhere)).not.toContain('For next time');
  expect(promptFor(elsewhere)).not.toContain(LESSON);

  // Inert: nothing was saved, suggested, granted or queued from the line.
  expect(await durable()).toEqual(before);
  expect([...await q`select id from app.card where conversation_id=${chat} and kind<>'question'`]).toEqual([]);
});

test('Mira: a routed correction reaches the authorized Analyst, which alone proposes', async () => {
  const before = await durable();
  const chat = await newChat();
  route = true;
  const root = await ask(chat, 'How did bookings change?', { clientId: client });
  await done(root);
  const [first] = await children(root);
  await done(first!.id);
  const answer = await reply(first!.id);

  route = true;
  const fix = await ask(chat, LESSON, { agentId: 'mother', correctionOf: answer.id });
  await done(fix);
  expect(promptFor(fix)).toContain(ASKED);
  expect(promptFor(fix)).toContain('never to a route or handoff');
  expect(correctionProposal((await reply(fix)).content)).toBeUndefined();
  const [child] = await children(fix);
  await done(child!.id);
  expect(promptFor(child!.id)).toContain(ASKED);
  expect(promptFor(child!.id)).not.toContain('never to a route or handoff');
  const delivered = await reply(child!.id);
  await reviewAnswer(chat, (await reply(fix)).id, 404);
  expect(await reviewAnswer(chat, delivered.id)).toEqual({clientId:client, lesson:{correction:LESSON, proposal:PROPOSAL}});
  expect(await durable()).toEqual(before);
});

test('a one-off Mira correction with no proposal keeps the exact human wording on reload', async () => {
  const before = await durable();
  const chat = await newChat();
  const first = await ask(chat, 'Do daily analysis', {clientId:client});
  await done(first);
  const fix = await ask(chat, ONE_OFF, {correctionOf:(await reply(first)).id, clientId:client});
  await done(fix);
  expect(promptFor(fix)).toContain(ASKED);
  const answer = await reply(fix);
  expect(answer.content).not.toContain('For next time');
  const expected = {clientId:client, lesson:{correction:ONE_OFF}};
  expect(await reviewAnswer(chat, answer.id)).toEqual(expected);
  expect(await reviewAnswer(chat, answer.id)).toEqual(expected);
  expect(await durable()).toEqual(before);
});

test('only an explicit private save applies, in its own scope, and can be restored', async () => {
  const save = (clientId: string | null, version: number, instructions: string) =>
    call(user, '/persona', 'PATCH', { instructions, expected: { userId: user, clientId, version } });
  expect(await save(client, 0, PROPOSAL)).toMatchObject({ version: 1, persona: { instructions: PROPOSAL } });
  const chat = await newChat();
  const here = await ask(chat, 'How did bookings change?', { agentId: 'account_analyst', clientId: client });
  const there = await ask(chat, 'How did bookings change?', { agentId: 'account_analyst', clientId: second });
  await done(here);
  await done(there);
  expect(promptFor(here)).toContain(JSON.stringify(PROPOSAL));
  expect(promptFor(here)).not.toContain('For next time');
  expect(promptFor(there)).not.toContain(PROPOSAL);
  const [card] = await q`select * from app.card where id=${here}`;
  expect(await clientPreference(q, card!)).toEqual({ version: 1, instructions: PROPOSAL });
  expect(await clientPreference(q, { ...card, acting_user_id: other })).toBeUndefined();
  expect((await call(other, '/persona/history?clientId=' + client)).persona.instructions).toBe('');
  expect((await call(user, '/persona/history')).persona.instructions).toBe('');
  expect((await q`select instructions from app.agent where id='account_analyst'`)[0]!.instructions).toBe('');

  // Restore the earlier private version as a fresh revision.
  expect(await save(client, 1, '')).toMatchObject({ version: 2, persona: { instructions: '' }, previous: [{ version: 1 }, { version: 0 }] });
  expect(await clientPreference(q, card!)).toEqual({ version: 2, instructions: '' });
});

test('a named team proposal stays pending until the Owner reviews it, and can be declined or restored', async () => {
  const agent = () => q`select instructions, config_version from app.agent where id='account_analyst'`;
  const initial = await agent();
  const propose = async () => (await call<{ suggestion: { id: string } }>(user, '/agent-suggestions', 'POST',
    { agentId: 'account_analyst', text: PROPOSAL, expectedUserId: user })).suggestion.id;

  const declined = await propose();
  expect(await agent()).toEqual(initial);
  const review = (id: string) => '/studio/suggestions/' + id + '/review';
  await call(user, review(declined), 'POST', { decision: 'decline', note: 'Not now' }, 403);
  await call(owner, review(declined), 'POST', { decision: 'decline', note: 'Not now' });
  expect(await agent()).toEqual(initial);

  const accepted = await propose();
  const decision = { decision: 'accept', version: initial[0]!.config_version, instructions: PROPOSAL, note: 'Agreed' };
  await call(user, review(accepted), 'POST', { ...decision, confirm: true }, 403);
  expect(await call(owner, review(accepted), 'POST', decision)).toMatchObject({ saved: false });
  expect(await agent()).toEqual(initial);
  const saved = await call<{ saved: boolean; version: number }>(owner, review(accepted), 'POST', { ...decision, confirm: true });
  expect(saved.saved).toBe(true);
  expect((await agent())[0]!.instructions).toBe(PROPOSAL);
  expect(await call<{ suggestions: object[] }>(user, '/agent-suggestions')).toMatchObject({ suggestions: expect.arrayContaining([
    expect.objectContaining({ id: declined, status: 'declined' }), expect.objectContaining({ id: accepted, status: 'accepted' }),
  ]) });

  const revert = { version: saved.version, toVersion: saved.version - 1, confirm: true };
  await call(user, '/studio/agents/account_analyst/revert', 'POST', revert, 403);
  expect(await call(owner, '/studio/agents/account_analyst/revert', 'POST', revert)).toMatchObject({ saved: true });
  expect((await agent())[0]!.instructions).toBe(initial[0]!.instructions);
});
