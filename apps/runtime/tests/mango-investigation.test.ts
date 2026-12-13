import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import type { WorkflowHistory, WorkflowPreview } from '@koup-agents/contracts';
import { AGENT_TOOLS } from '../../../packages/db/src/seed-data.ts';
import { callFn, type Tx } from '../../../packages/mcp/src/db';
import { ToolError, toToolError } from '../../../packages/mcp/src/errors';
import { TOOL_SPECS, type ToolName } from '../../../packages/mcp/src/schemas';
import { runTool, serialize } from '../../../packages/mcp/src/tools';
import { client as mango, other as second, reportFixture } from '../../../packages/mcp/test/report-fixture';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import type { HermesEvent, Runner, RunnerInput, RunnerResult } from '../src/runner/types';

// First acceptance scenario (docs/product-board/program.md), offline. Real chat
// API, dispatcher, prompts, follow-up context, grants and MCP tool functions on
// the full schema in PGlite. Only the Hermes process is replaced: each tool call
// runs runTool in its own transaction as koup_ai_runtime with the run's token.

let f: Awaited<ReturnType<typeof reportFixture>>;
let pg: PGlite;
let user: string;

/** Tagged SQL for both the runtime (nested fragments, json, begin) and MCP (unsafe). */
class Fragment {
  constructor(private conn: PGlite | Transaction, readonly parts: TemplateStringsArray, readonly values: unknown[]) {}
  bind(params: unknown[]): string {
    return this.values.reduce<string>((sql, v, i) =>
      sql + (v instanceof Fragment ? v.bind(params) : '$' + params.push(v)) + this.parts[i + 1], this.parts[0]!);
  }
  private async run() { const params: unknown[] = []; return (await this.conn.query(this.bind(params), params)).rows; }
  then(ok?: (rows: unknown[]) => unknown, fail?: (e: unknown) => unknown) { return this.run().then(ok, fail); }
  catch(fail: (e: unknown) => unknown) { return this.run().catch(fail); }
}
function sqlOn(conn: PGlite | Transaction): any {
  return Object.assign((parts: TemplateStringsArray, ...values: unknown[]) => new Fragment(conn, parts, values), {
    json: JSON.stringify,
    unsafe: async (text: string, params: unknown[] = []) => (await conn.query(text, params)).rows,
    begin: (fn: (tx: unknown) => Promise<unknown>) => (conn as PGlite).transaction(tx => fn(sqlOn(tx))),
  });
}
const q = (parts: TemplateStringsArray, ...values: unknown[]) => sqlOn(pg)(parts, ...values) as Promise<any[]>;
const asPostgres = (sql: string) => pg.exec('reset role; ' + sql + '; set role koup_agents_api;');

/** What the MCP server does for one call, with the token Hermes would receive in its env. */
async function callTool(token: string, name: ToolName, args: Record<string, unknown>) {
  try {
    // Grants check session_user. A rollback restores the API role; a commit needs the explicit switch back.
    const text = await pg.transaction(async t => {
      await t.query('set session authorization koup_ai_runtime');
      await t.query(`select set_config('app.run_token',$1,true)`, [token]);
      const tx = sqlOn(t) as Tx;
      if (!((await callFn(tx, 'my_tools', {})).tools as string[]).includes(name)) {
        throw new ToolError('ACCESS_DENIED', `Tool ${name} is not available to this agent.`);
      }
      const parsed = TOOL_SPECS[name].schema.safeParse(args);
      if (!parsed.success) throw new ToolError('INVALID', parsed.error.issues[0]?.message ?? 'invalid');
      const result = serialize(await runTool(tx, name, parsed.data as Record<string, unknown>));
      await t.exec('set session authorization postgres; set role koup_agents_api');
      return result;
    });
    return { isError: false, text, json: JSON.parse(text) };
  } catch (err) {
    const e = toToolError(err);
    return { isError: true, text: JSON.stringify({ error: { code: e.code, message: e.message } }), json: { error: { code: e.code } } };
  }
}

interface Turn {
  input: RunnerInput;
  sessionId: string;
  /** A Hermes tool call: tool_use, the real MCP call, tool_result. */
  tool(name: ToolName, args: Record<string, unknown>): ReturnType<typeof callTool>;
  succeed(text: string): void;
}
class ControlledRunner implements Runner {
  turns: Turn[] = [];
  start(input: RunnerInput, onEvent: (e: HermesEvent) => void) {
    const sessionId = input.resumeSessionId ?? 'session-' + input.runId.slice(0, 8);
    let resolve!: (r: RunnerResult) => void;
    const result = new Promise<RunnerResult>(r => { resolve = r; });
    let calls = 0;
    this.turns.push({
      input, sessionId,
      async tool(name, args) {
        const tool_call_id = input.runId.slice(0, 8) + '-' + ++calls;
        onEvent({ type: 'tool_use', name: 'mcp_koup_' + name, input: args, tool_call_id });
        const out = await callTool(input.token, name, args);
        onEvent({ type: 'tool_result', name: 'mcp_koup_' + name, output: out.text, is_error: out.isError, tool_call_id, duration_ms: 1 });
        return out;
      },
      succeed(text) {
        onEvent({ type: 'text', text });
        resolve({ status: 'succeeded', exitCode: 0, text, tokens: null, durationMs: 5, sessionId, error: null });
      },
    });
    onEvent({ type: 'system', subtype: 'init', session_id: sessionId });
    return { pid: null, cancel() {}, result };
  }
}

const runner = new ControlledRunner();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90, maxInteractive: 4, maxParallel: 4,
  runTimeoutMs: 60_000 } as unknown as Config;
const app = createApp(cfg, runner);
const dispatcher = app.dispatcher as unknown as Record<string, unknown> & typeof app.dispatcher;
let restore = () => {};

beforeAll(async () => {
  f = await reportFixture();
  pg = f.db;
  await pg.exec('set session authorization postgres');
  [{ id: user }] = await q`select md5('user')::uuid::text as id` as [{ id: string }];
  const tools = (agent: 'mother' | 'account_analyst') => AGENT_TOOLS[agent].map(tool => `('${agent}','${tool}')`).join(',');
  await pg.exec(`
    select set_config('app.run_token','',false);
    update app.card set status='cancelled'; update app.run_token set revoked_at=now();
    update app.client_roster set name='Mango Hand Car Wash' where client_id='${mango}';
    insert into app.agent(id,name,kind,access_group,description,sort,hermes_profile,model,max_turns) values
      ('mother','Mira','ai','front','Coordinator',2,'fixture-mother','fixture-model',5),
      ('account_analyst','Analyst','ai','analyst','Analyst',3,'fixture-account_analyst','fixture-model',5);
    insert into app.agent_tool values ${tools('mother')}, ${tools('account_analyst')};
    insert into app.handoff_rule values ('mother','account_analyst');
    -- Reports only: flexible queries are disabled for this person.
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values ('${user}','account_analyst','{query_data}');
    -- Synthetic GHL rows. America/Denver is UTC-7 in December.
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted) values
      (md5('a')::uuid,md5('ghl')::uuid,'new','2026-12-09 17:00Z',false),
      (md5('b')::uuid,md5('ghl')::uuid,'cancelled','2026-12-10 17:00Z',false),
      (md5('c')::uuid,md5('ghl')::uuid,'new','2026-12-12 05:30Z',false),
      (md5('d')::uuid,md5('ghl')::uuid,'new','2026-12-11 18:00Z',true),
      (md5('e')::uuid,md5('ghl')::uuid,'new','2026-12-07 17:00Z',false),
      (md5('f')::uuid,md5('ghl')::uuid,'new','2026-12-09 06:00Z',false);
    set role koup_agents_api;`);
  await pg.refreshArrayTypes();
  const mock = spyOn(database, 'db').mockReturnValue(sqlOn(pg));
  restore = () => mock.mockRestore();
  // Drive ticks by hand: no timers, no sweep, no subscriptions.
  dispatcher['stopped'] = false;
  dispatcher['lastSweep'] = Number.MAX_SAFE_INTEGER;
}, 30_000);
afterAll(async () => { dispatcher['stopped'] = true; restore(); await f?.db.close(); });

async function call<T>(path: string, body: object, status: number, actor = user) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, actor), 'content-type': 'application/json' },
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, 'POST ' + path).toBe(status);
  return await res.json() as T;
}
async function until<T>(what: string, read: () => Promise<T | undefined | null | false>): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = await read();
    if (v) return v;
    await dispatcher.tick();
    await Bun.sleep(5);
  }
  throw new Error('timed out waiting for ' + what);
}
const next = () => { const n = runner.turns.length; return until('runner start ' + (n + 1), async () => runner.turns[n]); };
const card = async (id: string) => (await q`select * from app.card where id=${id}`)[0];
const done = (id: string) => until(id + ' done', async () => (await card(id))?.status === 'done');

async function chat() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${id},${user})`;
  const ask = async (content: string, body: { clientId?: string; agentId?: string } = { clientId: mango }) =>
    (await call<{ cardId: string | null }>(`/conversations/${id}/messages`, { content, ...body }, 202)).cardId!;
  return { id, ask };
}

const QUESTION = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
const PERIOD = { from: '2026-12-09', to: '2026-12-11', timezone: 'America/Denver' };
const BASELINE = { from: '2026-12-06', to: '2026-12-08' };
// A deliberately unsupported figure: it exists only in the prior answer text.
const PRIOR_ANSWER = 'SYNTHETIC PRIOR ANSWER: Mango had 977 bookings from Campaign Zeta.';
// UUID segments contain at least four hex characters, so the planted figure
// can occur inside a card ID but never as a standalone word in one.
const PRIOR_FIGURE = /\b977\b/;

test('the prior figure check ignores UUID fragments and catches a copied number', () => {
  const card = 'card_id: cd4c985a-1227-4159-8a56-8087977c34ab';
  const parent = 'parent_card: 977dfe29-b324-471a-81d6-56279074886e';
  expect(card).not.toMatch(PRIOR_FIGURE);
  expect(parent).not.toMatch(PRIOR_FIGURE);
  for (const leak of [PRIOR_ANSWER, '977', 'Total (977).', '{"bookings":977}', card + ' 977']) {
    expect(leak).toMatch(PRIOR_FIGURE);
  }
});

const referencesIn = (prompt: string) => {
  const line = prompt.split('\n').find(l => l.startsWith('Recent authorized report references (context only): '));
  return line ? JSON.parse(line.slice(line.indexOf(': ') + 2)) : [];
};

/** Mira routes to the Analyst, who runs a booking comparison and delivers in chat. */
async function investigate(question = QUESTION, existing?: Awaited<ReturnType<typeof chat>>) {
  const c = existing ?? await chat();
  const parentId = await c.ask(question);
  const mira = await next();
  expect(mira.input.profile).toBe('fixture-mother');
  expect(mira.input.resumeSessionId).toBeNull();
  expect(mira.input.prompt).toContain(`client: Mango Hand Car Wash (#1, ${mango})`);
  const routed = await mira.tool('route_to_agent', { agent_id: 'account_analyst', client_id: mango, intent: 'ask',
    question: `${QUESTION} Use 9–11 December 2026 on America/Denver against the preceding period.` });
  expect(routed).toMatchObject({ isError: false, json: { status: 'routed' } });
  mira.succeed('Asking the Analyst.');

  const analyst = await next();
  const childId = routed.json.card_id as string;
  expect(analyst.input.profile).toBe('fixture-account_analyst');
  expect(await card(childId)).toMatchObject({ parent_card_id: parentId, root_card_id: parentId, client_id: mango, client_scope: [mango] });
  expect(analyst.input.prompt).toContain('9–11 December 2026 on America/Denver');
  // General queries are disabled; the standard report still runs.
  expect((await analyst.tool('query_data', { view: 'appointments' })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
  const report = await analyst.tool('report', { name: 'booking_counts', client_id: mango, ...PERIOD, compare: 'previous_period' });
  expect(report.isError).toBe(false);
  // Computed by the real report from the synthetic rows above, on the Denver clock.
  expect(report.json).toMatchObject({ ...PERIOD, compare: BASELINE,
    totals: { created: 3, cancelled: 1, remaining: 2, deleted: 1 }, baseline: { totals: { created: 2, cancelled: 0, remaining: 2 } } });
  analyst.succeed(PRIOR_ANSWER);
  await done(childId);
  await done(parentId);

  // The dispatcher, not the test, recorded the resolved period on the completed tool event.
  const [started] = await q`select seq from app.run_event where card_id=${childId} and type='tool.started' and data->>'name'='report'`;
  const [completed] = await q`select data from app.run_event where card_id=${childId} and type='tool.completed' and data->>'name'='report'`;
  expect(completed!.data).toMatchObject({ isError: false, reportPeriod: { ...PERIOD, compare: BASELINE } });
  const route = await q`select data from app.run_event where card_id=${parentId} and type='route'`;
  expect(route.map(r => r.data)).toMatchObject([{ fromAgentId: 'mother', toAgentId: 'account_analyst', cardId: childId }]);
  const answers = await q`select agent_id, content from app.message where conversation_id=${c.id}
    and role='assistant' and card_id in (${parentId},${childId}) order by created_at`;
  expect(answers).toEqual([{ agent_id: 'mother', content: 'Asking the Analyst.' }, { agent_id: 'account_analyst', content: PRIOR_ANSWER }]);
  return { ...c, mira, analyst, reportNumber: Number(started!.seq) };
}

const expectedReference = (reportNumber: number) =>
  [{ reportNumber, client_id: mango, name: 'booking_counts', ...PERIOD, compare: BASELINE }];

async function publishWorkflow(phrase: string) {
  const owner = crypto.randomUUID();
  await asPostgres(`insert into app.app_user(id,handle,display_name,role,can_kill_switch)
    values ('${owner}','owner_${owner.slice(0,8)}','Owner','owner',true);
    insert into app.user_client_access values ('${owner}','${mango}')`);
  const { target } = await call<WorkflowHistory>('/chat-workflows/history',
    { expectedUserId: owner, clientId: mango, phrase }, 200, owner);
  const instructions = '1. Compare bookings with the previous period.\n2. Check cancellations.\n3. Suggest one action.';
  const { draft, confirmation } = await call<WorkflowPreview>('/chat-workflows/preview',
    { target, change: { kind: 'publish', instructions } }, 200, owner);
  await call('/chat-workflows/publish', { draft, confirmation, confirm: true }, 200, owner);
  return instructions;
}

test('a published workflow reaches the routed Analyst and leaves only permitted report references on the next question', async () => {
  const instructions = await publishWorkflow('do daily analysis');
  // Both agents already have compatible sessions and a different report in this chat.
  const prior = await investigate();
  const saved = await q`select hermes_session_id as id from app.agent_session where conversation_id=${prior.id}`;
  expect(saved.map(s => s.id).sort()).toEqual([prior.mira.sessionId, prior.analyst.sessionId].sort());
  // Real route_to_agent call. The brief in investigate() does not contain the trigger.
  const c = await investigate('Do daily analysis!', prior);
  expect(c.reportNumber).not.toBe(prior.reportNumber);
  for (const turn of [c.mira, c.analyst]) {
    expect(turn.input.prompt).toContain(JSON.stringify(instructions));
    expect(turn.input.resumeSessionId).toBeNull();
  }
  const follow = await campaignFollowup(c);
  expect(follow.map(t => t.input.resumeSessionId)).toEqual([null, null]);
  for (const turn of follow) {
    expect(turn.input.prompt).not.toContain('<owner_workflow_steps>');
    expect(turn.input.prompt).not.toContain(JSON.stringify(instructions));
    expect(turn.input.prompt).not.toContain(PRIOR_ANSWER);
  }
}, 30_000);

test('Stop during a workflow cannot revive the older report session or promote the late answer', async () => {
  const instructions = await publishWorkflow('prepare my update');
  const c = await investigate();
  const stopped = await c.ask('Prepare my update');
  const workflow = await next();
  expect(workflow.input.prompt).toContain(JSON.stringify(instructions));
  const queued = await c.ask('Which campaigns?');
  await call('/conversations/' + c.id + '/cancel', {}, 200);
  const waiting = next();
  workflow.succeed('Late workflow answer');
  const follow = await waiting;
  follow.succeed('Which period do you mean?');
  await done(queued);
  expect((await card(stopped)).status).toBe('cancelled');
  expect(follow.input.resumeSessionId).toBeNull();
  expect(referencesIn(follow.input.prompt)).toEqual([]);
  expect(follow.input.prompt).not.toContain('Late workflow answer');
  expect(follow.input.prompt).not.toContain('<owner_workflow_steps>');
  expect(follow.input.prompt).toContain('ask for clarification');
}, 30_000);

test('evidence follow-up: Mira receives the routed Analyst report parameters, not the prior answer, and rereads with the same clock', async () => {
  const c = await investigate();
  const id = await c.ask('Agent, how sure are you about where the data came from?');
  const mira = await next();
  expect(await card(id)).toMatchObject({ agent_id: 'mother', client_id: mango, client_scope: [mango] });
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  expect(mira.input.prompt).toContain('If the user asks how sure you are or where a figure came from');
  expect(mira.input.prompt).not.toMatch(PRIOR_FIGURE);
  expect(mira.input.prompt).not.toContain('Campaign Zeta');
  expect(mira.input.prompt).not.toContain('Asking the Analyst.');
  // A fresh, granted single-window read with the carried client, dates and zone.
  const fresh = await mira.tool('booking_counts', { client_id: mango, ...PERIOD });
  expect(fresh.json).toMatchObject({ ...PERIOD, totals: { created: 3, cancelled: 1, remaining: 2 } });
  // The comparison stays with the Analyst.
  expect((await mira.tool('booking_counts', { client_id: mango, ...PERIOD, compare: 'previous_period' })).json)
    .toEqual({ error: { code: 'INVALID' } });
  mira.succeed('GHL booking_counts for Mango, 9–11 Dec on America/Denver.');
  await done(id);
  // Limit: the coordinator resumes its own Hermes session, which in production
  // holds its earlier turn. This runner does not model provider memory.
  expect(mira.input.resumeSessionId).toBe(c.mira.sessionId);
}, 30_000);

async function campaignFollowup(c: Awaited<ReturnType<typeof investigate>>) {
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  const routed = await mira.tool('route_to_agent', { agent_id: 'account_analyst', client_id: mango, intent: 'ask',
    question: `Which campaigns? reportNumber ${c.reportNumber}, same client, dates and America/Denver clock.` });
  expect(routed.json).toMatchObject({ status: 'routed' });
  mira.succeed('Asking the Analyst about campaigns.');

  const analyst = await next();
  const childId = routed.json.card_id as string;
  expect(await card(childId)).toMatchObject({ root_card_id: id, client_id: mango, client_scope: [mango] });
  // The routed specialist gets the same verified parameters from the database, not from Mira's text.
  expect(referencesIn(analyst.input.prompt)).toEqual(expectedReference(c.reportNumber));
  expect(analyst.input.prompt).not.toMatch(PRIOR_FIGURE);
  expect(analyst.input.prompt).toContain('ad_breakdown accepts no timezone');
  const campaigns = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango,
    from: PERIOD.from, to: PERIOD.to });
  expect(campaigns.isError).toBe(false);
  expect(campaigns.json).toMatchObject({ from: PERIOD.from, to: PERIOD.to });
  analyst.succeed('No verified campaign matches in this synthetic data.');
  await done(childId);
  await done(id);
  return [mira, analyst];
}

test('“Which campaigns?” carries the report through a second routing to the Analyst, who reads campaigns fresh', async () => {
  const c = await investigate();
  const follow = await campaignFollowup(c);
  expect(follow.map(t => t.input.resumeSessionId)).toEqual([c.mira.sessionId, c.analyst.sessionId]);
}, 30_000);

test('revoking the Analyst report grant removes the reference, the provenance guidance and the session', async () => {
  const c = await investigate();
  await asPostgres(`update app.specialist_access set disabled_tools='{query_data,report}' where user_id='${user}'`);
  try {
    const id = await c.ask('Which campaigns?');
    const mira = await next();
    expect(await card(id)).toMatchObject({ client_id: mango });
    expect(referencesIn(mira.input.prompt)).toEqual([]);
    expect(mira.input.prompt).not.toContain('If the user asks how sure you are');
    expect(mira.input.resumeSessionId).toBeNull();
    // The coordinator's direct read depends on the same grant.
    expect((await mira.tool('booking_counts', { client_id: mango, ...PERIOD })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    mira.succeed('Report access is no longer available.');
    await done(id);
  } finally {
    await asPostgres(`update app.specialist_access set disabled_tools='{query_data}' where user_id='${user}'`);
  }
}, 30_000);

test('losing access to Mango hides the investigation chat, so no follow-up can be dispatched with its report', async () => {
  const c = await investigate();
  const count = async () => (await q`select count(*)::int as n from app.card where conversation_id=${c.id}`)[0]!.n as number;
  const cards = await count(), before = runner.turns.length;
  await asPostgres(`delete from app.user_client_access where user_id='${user}' and client_id='${mango}'`);
  try {
    for (const body of [{ clientId: mango }, { clientId: second }, {}]) {
      await call(`/conversations/${c.id}/messages`, { content: 'Which campaigns?', ...body }, 404);
    }
    await dispatcher.tick();
    expect(runner.turns.length).toBe(before);
    expect(await count()).toBe(cards);
    // A new chat cannot reach the old conversation's report, and Mango is refused at the front door.
    const fresh = await chat();
    const refused = await call<{ cardId: string | null }>(`/conversations/${fresh.id}/messages`,
      { content: 'Which campaigns?', clientId: mango }, 200);
    expect(refused.cardId).toBeNull();
    await dispatcher.tick();
    expect(runner.turns.length).toBe(before);
  } finally {
    await asPostgres(`insert into app.user_client_access values ('${user}','${mango}')`);
  }
  // Control: the same chat with access restored resolves the reference again.
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expect(referencesIn(mira.input.prompt)).toEqual(expectedReference(c.reportNumber));
  mira.succeed('Asking the Analyst about campaigns.');
  await done(id);
}, 30_000);
