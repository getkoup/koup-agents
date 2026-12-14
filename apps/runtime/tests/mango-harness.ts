import { afterAll, beforeAll, expect, spyOn } from 'bun:test';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { AGENT_TOOLS } from '../../../packages/db/src/seed-data.ts';
import { callFn, type Tx } from '../../../packages/mcp/src/db';
import { ToolError, toToolError } from '../../../packages/mcp/src/errors';
import { TOOL_SPECS, type ToolName } from '../../../packages/mcp/src/schemas';
import { runTool, serialize } from '../../../packages/mcp/src/tools';
import { askSpecialist, type DelegationIo } from '../../../packages/mcp/src/tools/delegation';
import { errorPayload } from '../../../packages/mcp/src/unavailable';
import { client as mango, other as second, reportFixture } from '../../../packages/mcp/test/report-fixture';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import type { HermesEvent, PrefillMessage, Runner, RunnerInput, RunnerResult } from '../src/runner/types';

// Offline signed-in Mango harness for the first acceptance scenario
// (docs/product-board/program.md). Real chat API, dispatcher, prompts,
// follow-up context, grants and MCP tool functions on the full schema in PGlite.
// Only the Hermes process is replaced: each tool call runs runTool in its own
// transaction as koup_ai_runtime with the run's token. Each test file calls
// mangoHarness once at top level and plants its own synthetic source rows.

export { mango, second };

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
    // postgres.js savepoints: a failed body rolls back to the savepoint and the transaction goes on.
    savepoint: async (fn: (tx: unknown) => Promise<unknown>) => {
      const name = 'sp_' + Math.random().toString(36).slice(2, 10);
      await conn.query('savepoint ' + name);
      try { const out = await fn(sqlOn(conn)); await conn.query('release savepoint ' + name); return out; }
      catch (e) { await conn.query('rollback to savepoint ' + name); throw e; }
    },
  });
}

export interface Turn {
  input: RunnerInput;
  /** input.systemPrompt: what Hermes would get as HERMES_EPHEMERAL_SYSTEM_PROMPT ('' = not set). */
  systemPrompt: string;
  /** Everything the model reads apart from prefill: the system prompt, then stdin. */
  seen: string;
  /** input.prefillMessages: what Hermes would read from HERMES_PREFILL_MESSAGES_FILE ([] = not set). */
  prefillMessages: PrefillMessage[];
  sessionId: string;
  /** A Hermes tool call: tool_use, the real MCP call, tool_result. */
  tool(name: ToolName, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; json: any }>;
  succeed(text: string): void;
  /** The run ends with an error, as a Hermes crash would. */
  fail(error: string): void;
}

/** The earlier conversation a run received as prefill, as one string (W2: chat never resumes a session). */
export const prefillOf = (turn: Pick<Turn, 'prefillMessages'>) => turn.prefillMessages.map(m => m.content).join('\n');
/** The evidence footer lines in a run's prefill, oldest first. */
export const evidenceIn = (turn: Pick<Turn, 'prefillMessages'>) =>
  prefillOf(turn).split('\n').filter(line => line.startsWith('[evidence] '));

/**
 * Registers beforeAll/afterAll for one test file. `plant` returns SQL run as
 * postgres after the shared Mira and Analyst setup (reports only: query_data
 * disabled) and before switching back to the API role.
 */
export function mangoHarness(plant: (ids: { user: string; mango: string; second: string }) => string) {
  let pg!: PGlite;
  let user!: string;
  let close = async () => {};

  const q = (parts: TemplateStringsArray, ...values: unknown[]) => sqlOn(pg)(parts, ...values) as Promise<any[]>;
  const asPostgres = (sql: string) => pg.exec('reset role; ' + sql + '; set role koup_agents_api;');

  /** Moves ask_specialist's clock forward, so a test can reach its timeout without waiting. */
  const askClock = { skewMs: 0 };
  /** One committed transaction as koup_ai_runtime with the run token, like withToken in the MCP server. */
  const asRuntime = <T>(token: string, fn: (tx: Tx) => Promise<T>) => pg.transaction(async t => {
    await t.query('set session authorization koup_ai_runtime');
    await t.query(`select set_config('app.run_token',$1,true)`, [token]);
    const result = await fn(sqlOn(t) as Tx);
    await t.exec('set session authorization postgres; set role koup_agents_api');
    return result;
  });

  /** What the MCP server does for one call, with the token Hermes would receive in its env. */
  async function callTool(token: string, name: ToolName, args: Record<string, unknown>) {
    try {
      if (name === 'ask_specialist') {
        // ask_specialist commits its child card and polls between transactions, so the dispatcher can run the child
        // while the call waits. PGlite has one connection: each step gets its own short transaction.
        const parsed = await asRuntime(token, async tx => {
          if (!((await callFn(tx, 'my_tools', {})).tools as string[]).includes(name)) {
            throw new ToolError('ACCESS_DENIED', `Tool ${name} is not available to this agent.`);
          }
          const parsed = TOOL_SPECS[name].schema.safeParse(args);
          if (!parsed.success) throw new ToolError('INVALID', parsed.error.issues[0]?.message ?? 'invalid');
          return parsed.data;
        });
        const io: DelegationIo = {
          commit: fn => asRuntime(token, fn), read: fn => asRuntime(token, fn),
          sleep: () => Bun.sleep(5), now: () => Date.now() + askClock.skewMs,
        };
        const text = serialize(await askSpecialist(null as never, parsed as never, io));
        return { isError: false, text, json: JSON.parse(text) };
      }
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
      // The same body the MCP server returns (server.ts): Unavailable for data gaps, plus the legacy error key.
      return { isError: true, text: JSON.stringify(errorPayload(e)), json: { error: { code: e.code } } };
    }
  }

  class ControlledRunner implements Runner {
    turns: Turn[] = [];
    start(input: RunnerInput, onEvent: (e: HermesEvent) => void) {
      const sessionId = input.resumeSessionId ?? 'session-' + input.runId.slice(0, 8);
      let resolve!: (r: RunnerResult) => void;
      const result = new Promise<RunnerResult>(r => { resolve = r; });
      let calls = 0;
      this.turns.push({
        input, sessionId, systemPrompt: input.systemPrompt, seen: input.systemPrompt + '\n\n' + input.prompt, prefillMessages: input.prefillMessages,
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
        fail(error) {
          resolve({ status: 'failed', exitCode: 1, text: '', tokens: null, durationMs: 5, sessionId, error });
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

  beforeAll(async () => {
    const f = await reportFixture();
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
      ${plant({ user, mango, second })};
      set role koup_agents_api;`);
    await pg.refreshArrayTypes();
    const mock = spyOn(database, 'db').mockReturnValue(sqlOn(pg));
    close = async () => { mock.mockRestore(); await pg.close(); };
    // Drive ticks by hand: no timers, no sweep, no subscriptions.
    dispatcher['stopped'] = false;
    dispatcher['lastSweep'] = Number.MAX_SAFE_INTEGER;
  }, 30_000);
  afterAll(async () => { dispatcher['stopped'] = true; await close(); });

  // Reuse one signed session per actor across preview and confirmation.
  const signedAt = Date.now();
  async function call<T>(path: string, body: object | undefined, status: number, actor = user) {
    const res = await app.handle(new Request('http://localhost/api' + path, {
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, actor, signedAt), 'content-type': 'application/json' },
    }), { requestIP: () => null, timeout() {} });
    expect(res.status, path).toBe(status);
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

  /**
   * Mira asks a specialist and stops waiting before it answers: the pending result is the routing stub
   * (a route event, and the specialist's late answer posts in chat). Returns the result and the specialist's turn.
   */
  async function askPending(mira: Turn, args: Record<string, unknown>) {
    const asked = mira.tool('ask_specialist', args);
    const specialist = await next();
    askClock.skewMs = 10 * 60_000;
    let routed;
    try { routed = await asked; } finally { askClock.skewMs = 0; }
    expect(routed).toMatchObject({ isError: false, json: { status: 'pending' } });
    return { routed, specialist };
  }

  return {
    get user() { return user; },
    runner, dispatcher, q, asPostgres, call, until, next, card, done, chat, askClock, askPending,
  };
}
