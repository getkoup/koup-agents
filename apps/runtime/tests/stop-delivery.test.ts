import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import type { HermesEvent, Runner, RunnerHandle, RunnerInput, RunnerResult } from '../src/runner/types';
import { reportFixture } from './report-fixture';

// Stop must win over a late successful exit of the same chat run. Real
// dispatcher, real routes and schema in in-memory PGlite; only the Hermes
// process is replaced by a runner whose exit the test controls.
const { pg, q, user, client } = reportFixture();

type Reason = 'user' | 'kill_switch' | 'lease_lost';
interface Pending {
  input: RunnerInput;
  cancelled: Reason | null;
  /** The process exits 0 with this answer, whether or not SIGTERM arrived. */
  succeed(text: string): void;
  /** The process honours SIGTERM. */
  honour(): void;
}

class ControlledRunner implements Runner {
  calls: Pending[] = [];
  /** Runs inside start(), before the dispatcher receives the handle. */
  onStart: ((p: Pending) => void) | null = null;
  start(input: RunnerInput, onEvent: (e: HermesEvent) => void): RunnerHandle {
    const sessionId = input.resumeSessionId ?? 'session-' + input.runId.slice(0, 8);
    let resolve!: (r: RunnerResult) => void;
    const result = new Promise<RunnerResult>(r => { resolve = r; });
    const p: Pending = {
      input, cancelled: null,
      succeed(text) {
        onEvent({ type: 'text', text });
        resolve({ status: 'succeeded', exitCode: 0, text, tokens: null, durationMs: 5, sessionId, error: null });
      },
      honour() {
        resolve({ status: 'cancelled', exitCode: 130, text: '', tokens: null, durationMs: 5, sessionId, error: 'cancelled (' + p.cancelled + ')' });
      },
    };
    this.calls.push(p);
    onEvent({ type: 'system', subtype: 'init', session_id: sessionId });
    const hook = this.onStart; this.onStart = null;
    hook?.(p);
    return { pid: null, cancel(reason) { p.cancelled ??= reason; }, result };
  }
}

const runner = new ControlledRunner();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90, maxInteractive: 4, maxParallel: 4,
  runTimeoutMs: 60_000 } as unknown as Config;
const app = createApp(cfg, runner);
const dispatcher = app.dispatcher as unknown as Record<string, unknown> & typeof app.dispatcher;

// Nested SQL fragments, as used by the event writer and message ordering.
let beforeReplyCommit: (() => Promise<void>) | undefined;
let afterClaim: (() => Promise<void>) | undefined;
function query(conn: Transaction | typeof pg) {
  return Object.assign((parts: TemplateStringsArray, ...args: unknown[]) => {
    const render = (params: unknown[]): string => parts.reduce((sql, part, i) => {
      const v = args[i - 1];
      const slot = v && typeof v === 'object' && 'render' in v && typeof v.render === 'function'
        ? v.render(params) : '$' + params.push(v);
      return sql + slot + part;
    });
    const run = async () => {
      const params: unknown[] = [];
      const sql = render(params);
      const { rows } = await conn.query(sql, params);
      if (afterClaim && sql.includes('insert into app.card_event') && params.includes('claimed')) {
        const stop = afterClaim;
        afterClaim = undefined;
        await stop();
      }
      if (beforeReplyCommit && sql.includes('insert into app.message') && sql.includes("'assistant'")) {
        const stop = beforeReplyCommit;
        beforeReplyCommit = undefined;
        await stop();
      }
      return rows;
    };
    return { render,
      then: (ok?: (rows: unknown[]) => unknown, fail?: (err: unknown) => unknown) => run().then(ok, fail),
      catch: (fail: (err: unknown) => unknown) => run().catch(fail) };
  }, { json: JSON.stringify });
}

let restore: () => void;
beforeAll(async () => {
  const sql = Object.assign(query(pg), {
    begin: (fn: (tx: ReturnType<typeof query>) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
  });
  const mock = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  restore = () => mock.mockRestore();
  await pg.refreshArrayTypes();
  await pg.exec('reset role');
  await q`update app.agent set hermes_profile='fixture-'||id, model='fixture-model', max_turns=5`;
  await q`insert into app.agent_tool values ('mother','ask_specialist')`;
  await pg.exec('set role koup_agents_api');
  // Drive ticks by hand: no timers, no sweep, no subscriptions.
  dispatcher['stopped'] = false;
  dispatcher['lastSweep'] = Number.MAX_SAFE_INTEGER;
});
afterAll(() => { dispatcher['stopped'] = true; restore?.(); });

async function call<T>(path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, user), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  return await res.json() as T;
}

async function chat() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${id},${user})`;
  const path = '/conversations/' + id;
  return {
    id,
    ask: async (content: string, agentId?: string) =>
      (await call<{ cardId: string }>(path + '/messages', 'POST', { content, clientId: client, ...(agentId && { agentId }) }, 202)).cardId,
    stop: () => call<{ ok: boolean }>(path + '/cancel', 'POST', {}),
  };
}

async function until<T>(what: string, read: () => Promise<T | undefined | null | false>): Promise<T> {
  for (let i = 0; i < 200; i++) {
    const v = await read();
    if (v) return v;
    await dispatcher.tick();
    await Bun.sleep(5);
  }
  throw new Error('timed out waiting for ' + what);
}
const started = (count: number) => until('runner start ' + count, async () => runner.calls[count - 1]);
const status = async (cardId: string) => (await q`select status from app.card where id=${cardId}`)[0]?.status as string;
const active = () => dispatcher['active'] as Map<string, unknown>;
const settled = (cardId: string, want: string) => until(cardId + ' ' + want, async () =>
  (await status(cardId)) === want && !active().has(cardId));

async function outcome(cardId: string) {
  const [card] = await q`select status, output, lease_owner from app.card where id=${cardId}`;
  const answers = await q`select content from app.message where card_id=${cardId} and role='assistant'`;
  const runs = await q`select id, status from app.run where card_id=${cardId} order by started_at`;
  const events = await q`select type from app.run_event where card_id=${cardId} order by seq`;
  const tokens = await q`select count(*)::int as live from app.run_token where card_id=${cardId} and revoked_at is null`;
  return { status: card!.status, output: card!.output?.text ?? null, lease: card!.lease_owner,
    answers: answers.map(a => a.content), runs: runs.map(r => r.status), events: events.map(e => e.type),
    liveTokens: tokens[0]!.live };
}
/** Chat never stores or resumes a model session (W2): the next run gets the delivered answers as prefill. */
const sessions = async (conversationId: string) =>
  (await q`select from app.agent_session where conversation_id=${conversationId}`).length;
const prefill = (input: { prefillMessages?: { content: string }[] }) => (input.prefillMessages ?? []).map(m => m.content).join('\n');
const killSwitch = (enabled: boolean) => q`insert into app.setting(key,value) values ('kill_switch',${JSON.stringify({ enabled })}::jsonb)
  on conflict (key) do update set value=excluded.value`;

const STOPPED = { status: 'cancelled', output: null, lease: null, answers: [], runs: ['cancelled'], liveTokens: 0 };

test('control: an unstopped report delivers, records completion and reaches the next question as prefill', async () => {
  const c = await chat();
  const first = await c.ask('How did bookings do yesterday?', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  run.succeed('Bookings rose.');
  await settled(first, 'done');
  expect(await outcome(first)).toMatchObject({ status: 'done', output: 'Bookings rose.', answers: ['Bookings rose.'],
    runs: ['succeeded'], liveTokens: 0 });
  expect((await outcome(first)).events).toEqual(expect.arrayContaining(['message.created', 'run.completed']));
  expect(await sessions(c.id)).toBe(0);

  const next = await c.ask('Unrelated: which campaign spent most?', 'account_analyst');
  const second = await started(runner.calls.length + 1);
  expect(second.input.resumeSessionId).toBeNull();
  expect(prefill(second.input)).toContain('How did bookings do yesterday?');
  expect(prefill(second.input)).toContain('Bookings rose.');
  second.succeed('Campaign A.');
  await settled(next, 'done');
  expect((await outcome(next)).answers).toEqual(['Campaign A.']);
});

test('Stop during a report: a late successful exit posts nothing, reuses no session and records no completion', async () => {
  const c = await chat();
  const slow = await c.ask('Why did bookings change?', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  const keep = await c.ask('Unrelated: how many leads today?', 'account_analyst');
  expect(await status(keep)).toBe('queued');
  await c.stop();
  expect(run.cancelled).toBe('user');
  // The provider finished the answer before SIGTERM took effect.
  run.succeed('LATE answer after Stop');
  await settled(slow, 'cancelled');
  const stopped = await outcome(slow);
  expect(stopped).toMatchObject(STOPPED);
  expect(stopped.events).not.toContain('message.created');
  expect(stopped.events).not.toContain('run.completed');
  expect(await sessions(c.id)).toBe(0);

  // The unrelated question keeps its place and starts fresh.
  const next = await until('next question', async () => runner.calls.find(r => r.input.prompt.includes('how many leads today')));
  expect(next.input.resumeSessionId).toBeNull();
  expect(prefill(next.input)).not.toContain('LATE answer after Stop');
  next.succeed('Twelve leads.');
  await settled(keep, 'done');
  expect((await outcome(keep)).answers).toEqual(['Twelve leads.']);
  const messages = await q`select content from app.message where conversation_id=${c.id} and role='assistant'`;
  expect(messages.map(m => m.content)).toEqual(['Twelve leads.']);
});

test('Stop that lands as the process exits successfully still wins before delivery', async () => {
  const c = await chat();
  const slow = await c.ask('Trace the cancellations', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  // Exit 0 and Stop in the same turn of the event loop, before the dispatcher resumes.
  run.succeed('LATE answer racing Stop');
  await app.dispatcher.cancelCard(slow);
  await settled(slow, 'cancelled');
  expect(await outcome(slow)).toMatchObject(STOPPED);
  expect(await sessions(c.id)).toBe(0);
});

test('Stop while the runner is still being started: the pending run is cancelled and cannot deliver', async () => {
  const c = await chat();
  const slowId = await c.ask('Pending start report', 'account_analyst');
  // Stop arrives after the claim, before the dispatcher holds the runner handle.
  runner.onStart = () => { void app.dispatcher.cancelCard(slowId); };
  const run = await started(runner.calls.length + 1);
  expect(run.cancelled).toBe('user');
  run.succeed('LATE answer from a pending start');
  await settled(slowId, 'cancelled');
  expect(await outcome(slowId)).toMatchObject(STOPPED);

  // A runner that honours SIGTERM ends the same way.
  const other = await c.ask('Honour the stop', 'account_analyst');
  const honoured = await started(runner.calls.length + 1);
  await c.stop();
  honoured.honour();
  await settled(other, 'cancelled');
  expect(await outcome(other)).toMatchObject(STOPPED);
});

test('Stop before the reply commits also prevents successful session promotion and artifact delivery', async () => {
  const c = await chat();
  const card = await c.ask('/artifact Show my booking analysis', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  expect(run.input.systemPrompt).toContain('- The user asked for this answer to be saved as an artifact.');
  // The insert has executed but the reply is not committed or visible yet.
  beforeReplyCommit = () => app.dispatcher.cancelCard(card);
  run.succeed('LATE artifact reply');
  await until('delivery decision', async () => !active().has(card));
  expect(run.cancelled).toBe('user');
  const stopped = await outcome(card);
  expect(stopped).toMatchObject(STOPPED);
  expect(stopped.events).not.toContain('message.created');
  expect(stopped.events).not.toContain('run.completed');
  expect(await sessions(c.id)).toBe(0);
  expect(await q`select message_id from app.artifact_view where conversation_id=${c.id}`).toHaveLength(0);
});

test('Stop after a claim but before local registration leaves the queued successor in place', async () => {
  const c = await chat();
  const card = await c.ask('Stop me during the claim', 'account_analyst');
  const keep = await c.ask('Keep the second question', 'account_analyst');
  const index = runner.calls.length;
  afterClaim = async () => { await c.stop(); };
  const next = await started(index + 1);
  next.succeed('Answer to the second question');
  await until('first claim released', async () => !active().has(card));
  expect(next.input.prompt).toContain('Keep the second question');
  await settled(keep, 'done');
  expect(await outcome(card)).toMatchObject({...STOPPED,runs:[]});
  expect((await outcome(keep)).answers).toEqual(['Answer to the second question']);
});

test('a late local result respects Stop already recorded by the no-handle path', async () => {
  const c = await chat();
  const card = await c.ask('Stale booking investigation', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  // Same fixture, separate dispatcher with no local handle for this card.
  await createApp(cfg, runner).dispatcher.cancelCard(card);
  expect(await status(card)).toBe('cancelled');
  run.succeed('LATE answer for an already cancelled card');
  await until('late exit', async () => !active().has(card));
  expect(await outcome(card)).toMatchObject(STOPPED);
  expect(await sessions(c.id)).toBe(0);
  expect(await q`select id from app.card_event where card_id=${card} and type='status' and data->>'to'='cancelled'`).toHaveLength(1);
});

test('Stop cancels a still-running coordinator and its queued child without completing the parent', async () => {
  const c = await chat();
  const parent = await c.ask('Investigate these bookings');
  const mother = await started(runner.calls.length + 1);
  await pg.exec('reset role');
  const [child] = await q`select app_private.spawn_card(${parent}::uuid,'account_analyst','question',${client}::uuid,'Routed report',
    '{"text":"Explain bookings","intent":"ask"}'::jsonb,'user',array[${client}::uuid],true,${c.id}::uuid,null,'agent','mother') as id`;
  await pg.exec('set role koup_agents_api');
  const keep = await c.ask('Unrelated question');
  await c.stop();
  mother.succeed('LATE coordinator reply');
  await until('coordinator exit', async () => !active().has(parent));
  await app.dispatcher.settleWaiting();
  const next = await until('unrelated question', async () => runner.calls.find(r => r.input.prompt.includes('Unrelated question')));
  next.succeed('Kept answer');
  await settled(keep, 'done');
  expect((await outcome(keep)).answers).toEqual(['Kept answer']);
  expect(await status(child!.id)).toBe('cancelled');
  expect(await outcome(parent)).toMatchObject(STOPPED);
});

test('routed specialist: Stop suppresses its late answer, keeps the delivered handoff reply and the next question', async () => {
  const c = await chat();
  const parent = await c.ask('Route this to the analyst');
  const mother = await started(runner.calls.length + 1);
  expect(mother.input.profile).toBe('fixture-mother');
  // What route_to_agent does on the MCP side.
  await pg.exec('reset role');
  const [child] = await q`select app_private.spawn_card(${parent}::uuid,'account_analyst','handoff',${client}::uuid,'Routed report',
    '{"brief":"Explain bookings"}'::jsonb,'user',array[${client}::uuid],false,${c.id}::uuid,null,'agent','mother') as id`;
  await pg.exec('set role koup_agents_api');
  const childId = child!.id as string;
  mother.succeed('Asking the analyst.');
  const specialist = await started(runner.calls.length + 1);
  expect(specialist.input.profile).toBe('fixture-account_analyst');
  expect(await outcome(parent)).toMatchObject({ answers: ['Asking the analyst.'], runs: ['succeeded'] });
  const keep = await c.ask('Unrelated: show yesterday\'s spend', 'account_analyst');
  expect(await status(keep)).toBe('queued');

  await c.stop();
  expect(specialist.cancelled).toBe('user');
  specialist.succeed('LATE specialist answer after Stop');
  await settled(childId, 'cancelled');
  expect(await outcome(childId)).toMatchObject(STOPPED);
  expect(await sessions(c.id)).toBe(0);
  // The coordinator's delivered reply stays.
  expect((await outcome(parent)).answers).toEqual(['Asking the analyst.']);
  expect(await status(parent)).toBe('cancelled');

  const next = await until('next question', async () => runner.calls.find(r => r.input.prompt.includes('yesterday\'s spend')));
  expect(next.input.resumeSessionId).toBeNull();
  next.succeed('Spend was flat.');
  await settled(keep, 'done');
  const messages = await q`select content from app.message where conversation_id=${c.id} and role='assistant' order by created_at`;
  expect(messages.map(m => m.content)).toEqual(['Asking the analyst.', 'Spend was flat.']);
});

test('control: an unstopped routed specialist still answers in the chat and completes the turn', async () => {
  const c = await chat();
  const parent = await c.ask('Route this to the analyst again');
  const mother = await started(runner.calls.length + 1);
  await pg.exec('reset role');
  const [child] = await q`select app_private.spawn_card(${parent}::uuid,'account_analyst','handoff',${client}::uuid,'Routed report',
    '{"brief":"Explain bookings"}'::jsonb,'user',array[${client}::uuid],false,${c.id}::uuid,null,'agent','mother') as id`;
  await pg.exec('set role koup_agents_api');
  mother.succeed('Asking the analyst.');
  const specialist = await started(runner.calls.length + 1);
  specialist.succeed('Bookings fell on Tuesday.');
  await settled(child!.id as string, 'done');
  await until('parent done', async () => (await status(parent)) === 'done');
  expect((await outcome(child!.id as string)).answers).toEqual(['Bookings fell on Tuesday.']);
  const next = await c.ask('Unrelated: and leads?', 'account_analyst');
  const follow = await started(runner.calls.length + 1);
  expect(follow.input.resumeSessionId).toBeNull();
  expect(prefill(follow.input)).toContain('Bookings fell on Tuesday.');
  follow.succeed('Leads were steady.');
  await settled(next, 'done');
  expect((await outcome(next)).answers).toEqual(['Leads were steady.']);
});

test('control: the kill switch still requeues an interrupted chat run, which then delivers', async () => {
  const c = await chat();
  const card = await c.ask('Kill switch report', 'account_analyst');
  const run = await started(runner.calls.length + 1);
  await killSwitch(true);
  try {
    await until('kill switch cancel', async () => run.cancelled === 'kill_switch');
    run.honour();
    await settled(card, 'queued');
  } finally {
    await killSwitch(false);
  }
  const again = await started(runner.calls.length + 1);
  expect(again.input.prompt).toContain('Kill switch report');
  again.succeed('Delivered after resume.');
  await settled(card, 'done');
  expect(again.input.resumeSessionId).toBeNull();
  // The requeued question is not part of its own prefill.
  expect(prefill(again.input)).not.toContain('Kill switch report');
  expect(await outcome(card)).toMatchObject({ answers: ['Delivered after resume.'], runs: ['cancelled', 'succeeded'] });
  expect(await sessions(c.id)).toBe(0);
});
