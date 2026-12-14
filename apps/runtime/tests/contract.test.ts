// Mira intelligence shared contract (build plan 3, W1): schema on PGlite, tool
// specs, the unavailable mapping, the runner's env and prefill file, and the
// stubs that keep today's behaviour until each workstream fills them in.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTELLIGENCE_TOOLS, KOUP_CORE, KOUP_CORE_REMINDER, PROMPT_LAYER_CAPS } from '@koup-agents/contracts';
import { AGENT_TOOLS, PENDING_AGENT_TOOLS } from '../../../packages/db/src/seed-data.ts';
import { callFn } from '../../../packages/mcp/src/db';
import { ToolError, toToolError } from '../../../packages/mcp/src/errors';
import { SQL_TOOLS, TOOL_SPECS } from '../../../packages/mcp/src/schemas';
import { runTool, serialize } from '../../../packages/mcp/src/tools';
import { conversationHistory } from '../../../packages/mcp/src/tools/conversation';
import { proposeLearning } from '../../../packages/mcp/src/tools/learning';
import { errorPayload, unavailable } from '../../../packages/mcp/src/unavailable';
import { client, other, reportFixture } from '../../../packages/mcp/test/report-fixture';
import type { Config } from '../src/config';
import { buildContextPack } from '../src/context/pack';
import { finishDelegated, runLimits } from '../src/delegation';
import { FakeRunner } from '../src/runner/fake';
import { HermesRunner, hermesArgs, PREFILL_FILE } from '../src/runner/hermes';
import type { RunnerInput } from '../src/runner/types';

const W5_TOOLS: readonly string[] = ['search_knowledge', 'get_knowledge', 'list_rules'];

describe('migration 0019 on PGlite', () => {
  let f: Awaited<ReturnType<typeof reportFixture>>;
  const asPostgres = async (sql: string) => {
    await f.db.exec('set session authorization postgres');
    try { await f.db.exec(sql); } finally { await f.db.exec('set session authorization koup_ai_runtime'); }
  };
  const rows = async (sql: string, params: unknown[] = []) => {
    await f.db.exec('set session authorization postgres');
    try { return (await f.db.query(sql, params)).rows as Record<string, unknown>[]; }
    finally { await f.db.exec('set session authorization koup_ai_runtime'); }
  };

  beforeAll(async () => { f = await reportFixture(); }, 30_000);
  afterAll(async () => { await f?.db.close(); });

  test('every migration and repeatable file applies, including 0019 and the empty 50–53 files', async () => {
    const tables = await rows(`select c.relname, c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='app' and c.relname = any($1) order by c.relname`, [[
      'prompt_revision', 'prompt_head', 'knowledge_revision', 'knowledge_head', 'business_rule_revision', 'business_rule_head',
      'learning_proposal', 'answer_evidence']]);
    expect(tables.map(t => `${t.relname}:${t.relkind}`)).toEqual([
      'answer_evidence:r', 'business_rule_head:v', 'business_rule_revision:r', 'knowledge_head:v', 'knowledge_revision:r',
      'learning_proposal:r', 'prompt_head:v', 'prompt_revision:r']);
    const [col] = await rows(`select column_default, is_nullable from information_schema.columns
      where table_schema='app' and table_name='message' and column_name='visibility'`);
    expect(col).toEqual({ column_default: "'chat'::text", is_nullable: 'NO' });
  });

  test('heads, knowledge search and effective rules (agency default, client override, retired override)', async () => {
    // These checks cover 0019 on an empty store; W5 seeds knowledge (0022) and agency rules (0021).
    await asPostgres(`
      -- 0020 seeds the real prompts, so the head view is checked on test-only targets.
      delete from app.knowledge_revision; delete from app.business_rule_revision where migrated_from ? 'seed';
      insert into app.prompt_revision(target,version,body) values ('zz_shared',1,'one'),('zz_shared',2,'two'),('zz_mother',1,'m');
      insert into app.knowledge_revision(entry_id,version,title,body,tags,kind,origin)
        values (md5('k')::uuid,1,'DM lead','A lead that starts in a direct message.','{pinned,leads}','definition','seed');
      insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,instruction) values
        ('reporting.order',null,1,'answer','Order','when reporting','Collections first.'),
        ('reporting.separate_dm',null,1,'answer','DM leads','when reporting bookings','Separate DM leads.'),
        ('reporting.order','${client}',1,'answer','Order','when reporting','Booking value first.'),
        ('reporting.separate_dm','${other}',1,'answer','DM leads','when reporting bookings','Separate DM leads.'),
        ('reporting.separate_dm','${other}',2,'answer','DM leads','when reporting bookings','Separate DM leads.');
      update app.business_rule_revision set status='retired' where client_id='${other}' and version=2`);
    expect(await rows(`select target, version, body from app.prompt_head where target like 'zz_%' order by target`))
      .toEqual([{ target: 'zz_mother', version: 1, body: 'm' }, { target: 'zz_shared', version: 2, body: 'two' }]);
    expect(await rows(`select title from app.knowledge_head where search @@ websearch_to_tsquery('english','direct message')`))
      .toEqual([{ title: 'DM lead' }]);
    const effective = async (c: string | null) => (await rows(
      `select rule_key, client_id, instruction from app_private.effective_rules($1)`, [c]))
      .map(r => `${r.rule_key}:${r.client_id ? 'client' : 'agency'}:${r.instruction}`);
    expect(await effective(null)).toEqual(['reporting.order:agency:Collections first.', 'reporting.separate_dm:agency:Separate DM leads.']);
    expect(await effective(client)).toEqual(['reporting.order:client:Booking value first.', 'reporting.separate_dm:agency:Separate DM leads.']);
    expect(await effective(other)).toEqual(['reporting.order:agency:Collections first.']);
  });

  test('calculation rules must carry valid params; other kinds need an instruction', async () => {
    await expect(asPostgres(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params)
      values ('calc.bad',1,'calculation','Bad','Only when named','{"metric":"nope"}')`)).rejects.toThrow();
    await expect(asPostgres(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when)
      values ('workflow.x',1,'workflow','Flow','When asked')`)).rejects.toThrow();
    await asPostgres(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params)
      values ('calc.spend',1,'calculation','spend','Only when named','{"metric":"spend"}')`);
    // W5 (0021): a calculation's title is its canonical name and fixes its key.
    await expect(asPostgres(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params)
      values ('calc.other',1,'calculation','spend','Only when named','{"metric":"spend"}')`)).rejects.toThrow();
    await expect(asPostgres(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,instruction)
      values ('calc.note',1,'answer','Note','When asked','Say so.')`)).rejects.toThrow();
  });

  test('grants: the API has DML on the new tables, the MCP role has no direct access', async () => {
    const privileges = await rows(`select t, has_table_privilege('koup_agents_api', t, 'insert') as api_insert,
        has_table_privilege('koup_agents_api', t, 'update') as api_update,
        has_table_privilege('koup_ai_runtime', t, 'select') as mcp_select
      from unnest(array['app.prompt_revision','app.knowledge_revision','app.business_rule_revision','app.learning_proposal',
        'app.answer_evidence','app.prompt_head']) t`);
    for (const p of privileges) expect(p).toMatchObject({ api_insert: true, api_update: true, mcp_select: false });
  });

  test('a stray agent_tool row cannot switch on a stub tool before its owner does', async () => {
    // W5's knowledge and rule tools are live; the gate still holds for the rest.
    const gated = INTELLIGENCE_TOOLS.filter(tool => !W5_TOOLS.includes(tool));
    await asPostgres(`insert into app.agent_tool select 'analyst', unnest('{${gated.join(',')}}'::text[])`);
    await f.db.exec('set session authorization koup_ai_runtime');
    const mine = (await callFn(f.tx, 'my_tools', {})).tools as string[];
    // W2 removed the gate on conversation_history and W6 on propose_learning (an ordinary grant now; it can
    // only insert a pending proposal). The W3 coordinator gate still holds for ask_specialist.
    for (const tool of INTELLIGENCE_TOOLS) {
      if (tool === 'conversation_history' || tool === 'propose_learning') expect(mine).toContain(tool);
      else expect(mine).not.toContain(tool);
    }
    expect(mine).toContain('report');
    // The MCP call path then reports a missing grant (no agent_tool row) as NOT_PERMITTED.
    const err = toToolError(await runTool(f.tx, 'search_knowledge', { query: 'leads', limit: 5 }).then(() => null, e => e));
    expect(err.code).toBe('ACCESS_DENIED');
    expect(errorPayload(err)).toMatchObject({ status: 'unavailable', because: { code: 'NOT_PERMITTED' }, error: { code: 'ACCESS_DENIED' } });
    // W3: ask_specialist is live, but a stray row still cannot give it to anyone except the coordinator.
    const ask = toToolError(await runTool(f.tx, 'ask_specialist', { agent_id: 'account_analyst', question: 'Why?' }).then(() => null, e => e));
    expect(ask.code).toBe('ACCESS_DENIED');
  });

  test('no stub handlers remain; propose_learning outside a chat is refused and writes nothing', async () => {
    await asPostgres(`insert into app.agent_tool values ('analyst','propose_learning') on conflict do nothing`);
    // This fixture card has no conversation: a daily or ticket run cannot propose.
    const e = await proposeLearning(f.tx, { target: 'knowledge', action: 'create', payload: { title: 'Qualified lead', body: 'x', kind: 'definition' }, reason: 'because' })
      .then(() => null, x => x);
    expect(toToolError(e)).toMatchObject({ code: 'INVALID', message: expect.stringContaining('only available in a chat') });
    expect(e?.message).not.toContain('not implemented');
    // conversation_history is implemented by W2 (53_context.sql). This card has no conversation.
    expect(await conversationHistory(f.tx, {})).toEqual({ turns: [], more: false });
  });
});

describe('MCP tool specs', () => {
  test('TOOL_SPECS declare the new tools with the contract arguments', () => {
    for (const name of INTELLIGENCE_TOOLS) {
      expect(Object.keys(TOOL_SPECS)).toContain(name);
      expect(SQL_TOOLS.has(name)).toBe(false);
    }
    expect(TOOL_SPECS.conversation_history.schema.parse({})).toEqual({ limit: 10, include_evidence: true });
    expect(TOOL_SPECS.conversation_history.schema.safeParse({ limit: 21 }).success).toBe(false);
    expect(TOOL_SPECS.search_knowledge.schema.parse({ query: 'dm lead' })).toEqual({ query: 'dm lead', limit: 5 });
    expect(TOOL_SPECS.search_knowledge.schema.safeParse({ query: 'x' }).success).toBe(false);
    expect(TOOL_SPECS.search_knowledge.schema.safeParse({ query: 'leads', limit: 9 }).success).toBe(false);
    expect(TOOL_SPECS.get_knowledge.schema.safeParse({ id: 'nope' }).success).toBe(false);
    expect(TOOL_SPECS.list_rules.schema.safeParse({ kind: 'calculation' }).success).toBe(true);
    expect(TOOL_SPECS.list_rules.schema.safeParse({ kind: 'other' }).success).toBe(false);
    expect(TOOL_SPECS.ask_specialist.schema.parse({ agent_id: 'account_analyst', question: 'Why?' }).wait_seconds).toBe(240);
    expect(TOOL_SPECS.ask_specialist.schema.safeParse({ agent_id: 'account_analyst', question: 'Why?', wait_seconds: 281 }).success).toBe(false);
    expect(TOOL_SPECS.ask_specialist.schema.safeParse({ agent_id: 'account_analyst', question: 'Why?', wait_seconds: 29 }).success).toBe(false);
    expect(TOOL_SPECS.propose_learning.schema.safeParse({ target: 'rule', action: 'create', payload: {}, reason: 'ok' }).success).toBe(false);
    expect(TOOL_SPECS.propose_learning.schema.safeParse({ target: 'rule', action: 'create', payload: {}, reason: 'Owner said so' }).success).toBe(true);
  });

  test('every intelligence tool is granted to Mira and the Analyst only; ask_specialist to Mira only', () => {
    for (const [agent, tools] of Object.entries(AGENT_TOOLS)) for (const tool of INTELLIGENCE_TOOLS) {
      const expected = tool === 'ask_specialist' ? agent === 'mother' : agent === 'mother' || agent === 'account_analyst';
      expect(tools.includes(tool), `${agent} ${tool}`).toBe(expected);
    }
    // W6 switched on propose_learning, the last pending tool.
    expect(PENDING_AGENT_TOOLS).toEqual({});
  });
});

describe('unavailable mapping', () => {
  test.each([
    ['ACCESS_DENIED', 'NOT_PERMITTED'], ['NOT_FOUND', 'NOT_FOUND'], ['LIMIT', 'LIMIT'], ['KILL_SWITCH', 'PAUSED'],
  ] as const)('%s becomes unavailable because %s and keeps the error key', (code, because) => {
    expect(errorPayload(new ToolError(code, 'msg'))).toEqual({ status: 'unavailable', because: { code: because, message: 'msg' }, error: { code, message: 'msg' } });
  });
  test.each(['INVALID', 'TOKEN_INVALID'] as const)('%s stays a plain error', code => {
    expect(errorPayload(new ToolError(code, 'msg'))).toEqual({ error: { code, message: 'msg' } });
  });
  test('serialize adds the legacy error key to a returned Unavailable only when the code has one', () => {
    expect(JSON.parse(serialize(unavailable('NOT_PERMITTED', 'No report grant.', { fix: 'Ask an Owner.' })))).toEqual({
      status: 'unavailable', because: { code: 'NOT_PERMITTED', message: 'No report grant.', fix: 'Ask an Owner.' },
      error: { code: 'ACCESS_DENIED', message: 'No report grant.' } });
    expect(JSON.parse(serialize({ status: 'unavailable', because: { code: 'PAUSED', message: 'Paused.' } })).error)
      .toEqual({ code: 'KILL_SWITCH', message: 'Paused.' });
    expect(JSON.parse(serialize(unavailable('NOT_CONNECTED', 'Square is not connected.')))).toEqual({
      status: 'unavailable', because: { code: 'NOT_CONNECTED', message: 'Square is not connected.' } });
    expect(serialize({ rows: [1] })).toBe('{"rows":[1]}');
  });
});

describe('runner contract', () => {
  const base: RunnerInput = {
    runId: '11111111-2222-4333-8444-555555555555', profile: 'koup-mother', model: 'm', reasoning: null, maxTurns: 6,
    prompt: 'How did Mango do?', systemPrompt: '', prefillMessages: [], resumeSessionId: null, token: 'secret-token', timeoutMs: 10_000,
  };
  let dir = '';
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'koup-contract-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  /** A spawn that records what Hermes would see (including the prefill file while it exists) and prints one result line. */
  function fakeSpawn() {
    const seen: { cmd: string[]; cwd: string; env: Record<string, string>; stdin: string; prefill: string | null; mode: number | null }[] = [];
    const spawn = (cmd: string[], opts: { cwd: string; env: Record<string, string> }) => {
      const record = { cmd, cwd: opts.cwd, env: opts.env, stdin: '', prefill: null as string | null, mode: null as number | null };
      seen.push(record);
      const file = opts.env.HERMES_PREFILL_MESSAGES_FILE;
      const ready = file ? Promise.all([Bun.file(file).text(), stat(file)]).then(([text, s]) => { record.prefill = text; record.mode = s.mode & 0o777; }) : Promise.resolve();
      const line = JSON.stringify({ type: 'result', session_id: 's1', exit_code: 0, text: 'done' }) + '\n';
      const proc = {
        pid: 4242, killed: false, kill() {},
        stdin: { write(t: string) { record.stdin += t; }, end: async () => {} },
        stdout: new ReadableStream<Uint8Array>({ async start(c) { await ready; c.enqueue(new TextEncoder().encode(line)); c.close(); } }),
        stderr: new ReadableStream<Uint8Array>({ start(c) { c.close(); } }),
        exited: ready.then(() => 0),
      };
      return proc as never;
    };
    return { seen, spawn };
  }

  test('passes the system prompt and the prefill file through the env; env is otherwise unchanged', async () => {
    const { seen, spawn } = fakeSpawn();
    const runner = new HermesRunner({ runDir: dir, hermesBin: '/nonexistent/hermes' } as Config, spawn);
    const prefillMessages = [{ role: 'user' as const, content: 'Campaign breakdown for Mango' }, { role: 'assistant' as const, content: '| Campaign | Spend |' }];
    const result = await runner.start({ ...base, systemPrompt: 'Koup core rules …', prefillMessages, runBudgetSeconds: 450 }, () => {}).result;
    expect(result).toMatchObject({ status: 'succeeded', text: 'done', sessionId: 's1' });
    const [s] = seen;
    const cwd = join(dir, base.runId);
    expect(s!.cwd).toBe(cwd);
    expect(Object.keys(s!.env).sort()).toEqual(['HERMES_EPHEMERAL_SYSTEM_PROMPT', 'HERMES_PREFILL_MESSAGES_FILE', 'HOME', 'KOUP_RUN_TOKEN', 'LANG', 'PATH']);
    expect(s!.env.HERMES_EPHEMERAL_SYSTEM_PROMPT).toBe('Koup core rules …');
    expect(s!.env.HERMES_PREFILL_MESSAGES_FILE).toBe(join(cwd, PREFILL_FILE));
    expect(s!.env.KOUP_RUN_TOKEN).toBe('secret-token');
    expect(JSON.parse(s!.prefill!)).toEqual(prefillMessages);
    expect(s!.mode).toBe(0o600);
    expect(s!.stdin).toBe('How did Mango do?');
    expect(s!.cmd.slice(s!.cmd.indexOf('--run-budget'), s!.cmd.indexOf('--run-budget') + 2)).toEqual(['--run-budget', '450']);
    // The run dir, prefill file included, is deleted after the run.
    expect(await Bun.file(join(cwd, PREFILL_FILE)).exists()).toBe(false);
  });

  test('empty prompt and prefill (the W1 stubs) leave the command and env exactly as before', async () => {
    const { seen, spawn } = fakeSpawn();
    const runner = new HermesRunner({ runDir: dir, hermesBin: '/nonexistent/hermes' } as Config, spawn);
    await runner.start({ ...base, resumeSessionId: 'abc' }, () => {}).result;
    expect(Object.keys(seen[0]!.env).sort()).toEqual(['HOME', 'KOUP_RUN_TOKEN', 'LANG', 'PATH']);
    expect(seen[0]!.cmd.slice(1)).toEqual(['-p', 'koup-mother', 'chat', '--query-file', '-', '--format', 'stream-json', '--source', 'tool', '-t', 'koup',
      '--max-turns', '6', '-m', 'm', '--resume', 'abc']);
    expect(hermesArgs({ ...base, runBudgetSeconds: null })).not.toContain('--run-budget');
  });

  test('the fake runner records both fields', async () => {
    const fake = new FakeRunner();
    await fake.start({ ...base, systemPrompt: 'S', prefillMessages: [{ role: 'user', content: 'u' }] }, () => {}).result;
    expect(fake.calls[0]).toMatchObject({ systemPrompt: 'S', prefillMessages: [{ role: 'user', content: 'u' }] });
  });
});

describe('W1 stubs keep today’s behaviour', () => {
  test('the core prompt layers fit their caps', () => {
    expect(KOUP_CORE.length).toBeLessThanOrEqual(PROMPT_LAYER_CAPS.L0);
    expect(KOUP_CORE_REMINDER.length).toBeLessThanOrEqual(PROMPT_LAYER_CAPS.L6);
    expect(KOUP_CORE.startsWith('Koup core rules (fixed;')).toBe(true);
  });

  // buildSystemPrompt is real since W4: tests/prompt-assembly.test.ts covers it against the database.
  test('the other stubs are inert', async () => {
    const q = (() => { throw new Error('stubs must not query'); }) as never;
    const card = { id: 'c', kind: 'question', input: { text: 'How did Mango do yesterday?' }, interactive: true };
    expect(await buildContextPack(q, card, 'mother')).toEqual({ messages: [], omittedTurns: 0, chars: 0 });
    expect(await finishDelegated(q, card, 'text', { agentId: 'mother', runId: 'r', conversationId: null })).toBe(false);
    // W3 filled runLimits in (build plan 3.5 timeout table): mother 480 s / 450 s budget, specialists 300 s / 280 s.
    expect(runLimits({ runTimeoutMs: 300_000, agentRunTimeoutMs: { mother: 480_000 } }, { id: 'mother', timeout_ms: 300_000 }))
      .toEqual({ timeoutMs: 480_000, runBudgetSeconds: 450 });
    expect(runLimits({ runTimeoutMs: 300_000, agentRunTimeoutMs: { mother: 480_000 } }, { id: 'account_analyst', timeout_ms: 300_000 }))
      .toEqual({ timeoutMs: 300_000, runBudgetSeconds: 280 });
    expect(runLimits({ runTimeoutMs: 300_000, agentRunTimeoutMs: {} }, { id: 'mother', timeout_ms: 100_000 })).toEqual({ timeoutMs: 100_000, runBudgetSeconds: 80 });
  });
});
