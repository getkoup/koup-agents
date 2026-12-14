import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import type { AnswerCoachingContext, PreferenceHistory } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { clientPreference } from '../src/preferences';
import { FakeRunner } from '../src/runner/fake';
import type { Runner, RunnerInput } from '../src/runner/types';
import * as util from '../src/util';
import { reportFixture } from './report-fixture';

// A synthetic signed-in journey: real chat and correction routes, dispatcher,
// permission functions and in-memory PGlite. Only Hermes is an in-process
// fake that answers from the prompt it receives, as a model would.
//
// W6: a correction is learned only through propose_learning and an Owner's
// approval (learning.test.ts). The old "For next time:" line is no longer
// asked for or parsed: this fake model still writes one after a correction,
// and the tests prove that text stays inert (no coaching suggestion, no
// proposal, no saved change).
const { pg, q, user, other, client, second } = reportFixture();
const owner = crypto.randomUUID();

const LESSON = 'Start with the largest change and finish with one action.';
// What an old-style model reply still appends; nothing may pick it up.
const PROPOSAL = 'Lead with the largest change. End with one action.';
const ONE_OFF = 'Use the previous day for this answer only.';
// L5 tells the agent it is being corrected (build plan W6 wording, rendered by W4).
const ASKED = 'The user is correcting your answer ';

// Mira routes the next question to the Analyst, as the MCP route tool would.
let route = false;
const calls: RunnerInput[] = [];
const runner: Runner = { start(input, emit) {
  calls.push(input);
  // Only the coordinator's turn context lists specialists.
  const coordinator = input.systemPrompt.includes('- Specialists you may ask');
  const routing = coordinator && route;
  return new FakeRunner(() => ({
    text: routing ? 'The Analyst is still working; the answer will appear in this chat.' : input.systemPrompt.includes(ASKED) && !input.prompt.includes(ONE_OFF)
      ? 'Bookings rose by 12, led by the spring campaign. Next, raise its budget.\nFor next time: ' + PROPOSAL
      : 'Bookings rose by 12 this week.',
    effect: async () => {
      if (!routing) return;
      route = false;
      const parent = /card_id: ([0-9a-f-]{36})/.exec(input.systemPrompt)![1]!;
      const [p] = await q`select conversation_id, input, client_id, client_scope from app.card where id=${parent}`;
      // What ask_specialist_start writes for a wait that ends pending (51_delegation.sql).
      const child = { text: 'How did bookings change?', intent: 'ask', delegated: true, from_agent: 'mother', source_card_id: parent, messageId: p!.input.messageId };
      emit({type:'tool_use', name:'ask_specialist', input:{agent_id:'account_analyst'}});
      const [routed] = await asSuperuser(() => q`select app_private.spawn_card(${parent}::uuid,'account_analyst','question'::app.card_kind,
        ${p!.client_id}::uuid,'Routed',${JSON.stringify(child)}::jsonb,'user'::app.card_origin,${p!.client_scope}::uuid[],
        true,${p!.conversation_id}::uuid,null,'agent','mother') as card_id`);
      emit({type:'tool_result', name:'ask_specialist', output:{status:'pending',card_id:routed!.card_id}});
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
    await q`insert into app.agent_tool values ('mother','ask_specialist')`;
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
/** Everything the model read for a card apart from prefill: the system prompt, then stdin. */
const promptFor = (card: string) => { const c = calls.find(c => c.systemPrompt.includes('card_id: ' + card))!; return c.systemPrompt + '\n\n' + c.prompt; };
const reply = async (card: string) => (await q<{ id: string; content: string }[]>`
  select id, content from app.message where card_id=${card} and role='assistant'`)[0]!;
const children = (root: string) => q<{ id: string }[]>`select id from app.card where root_card_id=${root} order by created_at`;

// Everything model text must never change on its own.
const durable = async () => ({
  persona: await call(user, '/persona/history'),
  client: await call(user, '/persona/history?clientId=' + client),
  suggestions: await call<unknown>(user, '/agent-suggestions'),
  agents: await q`select id, instructions, config_version from app.agent order by id`,
  learning: await q`select id, status from app.learning_proposal order by id`,
  prompts: await q`select target, version from app.prompt_head order by target`,
  knowledge: await q`select entry_id, version from app.knowledge_head order by entry_id`,
  rules: await q`select rule_key, client_key, version from app.business_rule_head order by rule_key, client_key`,
});

const reviewAnswer = (chat: string, answer: string, status = 200) =>
  call<AnswerCoachingContext>(user, '/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, status);

test('Analyst: Correct answer → Apply in this chat asks for propose_learning; a model-written line stays inert', async () => {
  const before = await durable();
  const chat = await newChat();
  const first = await ask(chat, 'How did bookings change?', { agentId: 'account_analyst', clientId: client });
  await done(first);
  expect(promptFor(first)).not.toContain('For next time');
  const original = await reply(first);
  expect(original.content).not.toContain('For next time');
  expect(await reviewAnswer(chat, original.id)).toEqual({clientId:client});

  const fix = await ask(chat, LESSON, { agentId: 'account_analyst', clientId: client, correctionOf: original.id });
  await done(fix);
  const prompt = promptFor(fix);
  expect(prompt).toContain(ASKED + original.id);
  expect(prompt).toContain("If the correction states a reusable preference, fact or rule, call propose_learning; for a one-off fix, don't.");
  expect(prompt).toContain('Requested correction: ' + LESSON);
  expect(prompt).not.toContain('For next time');
  const corrected = await reply(fix);
  // The model still wrote the old line; the review offers only the user's own words.
  expect(corrected.content).toContain('For next time: ' + PROPOSAL);
  expect(await reviewAnswer(chat, corrected.id)).toEqual({ clientId: client, lesson: { correction: LESSON } });

  // A historical follow-up keeps the user's own correction, never the proposal.
  const next = await ask(chat, 'And last week?', { agentId: 'account_analyst', clientId: client });
  await done(next);
  const followup = promptFor(next);
  expect(followup).toContain('For this chat only: ' + LESSON);
  expect(followup).not.toContain(ASKED);
  expect(followup).not.toContain('For next time');
  expect(followup).not.toContain(PROPOSAL);
  const followupReply = await reply(next);
  expect(followupReply.content).not.toContain('For next time');
  expect(await reviewAnswer(chat, followupReply.id)).toEqual({clientId:client});
  expect(await reviewAnswer(chat, corrected.id)).toEqual({clientId:client, lesson:{correction:LESSON}});

  // An artifact request and an unrelated chat get no marker either.
  const artifact = await ask(chat, '/artifact How did bookings change?', { clientId: client });
  await done(artifact);
  for (const card of [artifact, ...(await children(artifact)).map(c => c.id)]) expect(promptFor(card)).not.toContain('For next time');
  const elsewhere = await ask(await newChat(), 'How did bookings change?', { agentId: 'account_analyst', clientId: client });
  await done(elsewhere);
  expect(promptFor(elsewhere)).not.toContain('For next time');
  expect(promptFor(elsewhere)).not.toContain(LESSON);

  // Inert: nothing was saved, suggested, proposed, granted or queued from the line.
  expect(await durable()).toEqual(before);
  expect([...await q`select id from app.card where conversation_id=${chat} and kind<>'question'`]).toEqual([]);
});

test('Mira: a routed correction reaches the authorized Analyst with the correction line; its text proposes nothing', async () => {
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
  expect(promptFor(fix)).toContain(ASKED + answer.id);
  expect((await reply(fix)).content).not.toContain('For next time');
  const [child] = await children(fix);
  await done(child!.id);
  expect(promptFor(child!.id)).toContain(ASKED + answer.id);
  expect(promptFor(child!.id)).toContain('Requested correction: ' + LESSON);
  const delivered = await reply(child!.id);
  await reviewAnswer(chat, (await reply(fix)).id, 404);
  expect(delivered.content).toContain('For next time: ' + PROPOSAL);
  expect(await reviewAnswer(chat, delivered.id)).toEqual({clientId:client, lesson:{correction:LESSON}});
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
  expect(promptFor(here)).toContain('For Test only: ' + PROPOSAL);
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
  // W4: an accepted proposal becomes a new version of the agent's prompt; restore is a prompt restore.
  const agent = async () => {
    const [a] = await q`select instructions, config_version from app.agent where id='account_analyst'`;
    const [p] = await q`select version, body from app.prompt_head where target='account_analyst'`;
    return { instructions: a!.instructions as string, config_version: a!.config_version as number, prompt: p! };
  };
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
  const edited = initial.prompt.body + '\n- ' + PROPOSAL;
  const decision = { decision: 'accept', version: initial.config_version, instructions: edited, note: 'Agreed' };
  await call(user, review(accepted), 'POST', { ...decision, confirm: true }, 403);
  expect(await call(owner, review(accepted), 'POST', decision)).toMatchObject({ saved: false, changes: [{ field: 'prompt' }] });
  expect(await agent()).toEqual(initial);
  const saved = await call<{ saved: boolean; version: number }>(owner, review(accepted), 'POST', { ...decision, confirm: true });
  expect(saved.saved).toBe(true);
  const after = await agent();
  expect(after.prompt).toEqual({ version: initial.prompt.version + 1, body: edited });
  // The frozen legacy column is untouched.
  expect(after.instructions).toBe(initial.instructions);
  expect(await call<{ suggestions: object[] }>(user, '/agent-suggestions')).toMatchObject({ suggestions: expect.arrayContaining([
    expect.objectContaining({ id: declined, status: 'declined' }), expect.objectContaining({ id: accepted, status: 'accepted' }),
  ]) });

  const restore = { version: initial.prompt.version };
  await call(user, '/prompts/account_analyst/restore', 'POST', restore, 403);
  expect(await call(owner, '/prompts/account_analyst/restore', 'POST', restore)).toMatchObject({ revision: { restoredVersion: initial.prompt.version } });
  expect((await agent()).prompt.body).toBe(initial.prompt.body);
});
