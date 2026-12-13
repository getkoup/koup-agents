import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import type { ReportingRule, ReportingRuleDraft, ReportingRuleHistory, ReportingRulePreview } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import { reportingSession } from '../src/chat-reporting-rules';
import { sessionForRun } from '../src/chat-session';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { buildPrompt } from '../src/prompt';
import { FakeRunner } from '../src/runner/fake';
import type { RunnerInput } from '../src/runner/types';
import { reportFixture } from './report-fixture';

// Real dispatcher, routes, permission functions and session storage against
// synthetic in-memory PGlite. Only the Hermes process is a fake runner.
const { pg, q, user, client, second } = reportFixture();
const owner = crypto.randomUUID();

// Cards whose prompt carries a marker spawn a child as the MCP route or
// handoff tool would, while the coordinator run is still live.
type Spawn = { kind: 'question' | 'handoff'; client: string | null; scope: string[]; intent?: 'assign' };
const spawns = new Map<string, Spawn>();
const children: string[] = [];
const runner = new FakeRunner((input: RunnerInput) => ({
  text: 'ok',
  effect: async () => {
    const marker = [...spawns.keys()].find(k => input.prompt.includes(k));
    if (!marker) return;
    const spec = spawns.get(marker)!;
    spawns.delete(marker);
    const parent = /card_id: ([0-9a-f-]{36})/.exec(input.prompt)![1]!;
    const [p] = await q`select conversation_id, input from app.card where id=${parent}`;
    const childInput = spec.kind === 'question'
      ? { text: 'Routed question', intent: spec.intent ?? 'ask', routed_from: 'mother', source_card_id: parent, messageId: p!.input.messageId }
      : { brief: 'Explain bookings' };
    await pg.exec('reset role');
    try {
      const [c] = await q`select app_private.spawn_card(${parent}::uuid,'account_analyst',${spec.kind}::app.card_kind,
        ${spec.client}::uuid,'Routed',${JSON.stringify(childInput)}::jsonb,
        ${spec.kind === 'question' ? 'user' : 'handoff'}::app.card_origin,${spec.scope}::uuid[],
        ${spec.kind === 'question'},${p!.conversation_id}::uuid,null,'agent','mother') as id`;
      children.push(c!.id);
    } finally { await pg.exec('set role koup_agents_api'); }
  },
}));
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
  await q`insert into app.agent_tool values ('mother','route_to_agent'),('mother','handoff')`;
  await q`insert into app.app_user(id,handle,display_name,role,can_kill_switch) values (${owner},'owner','Owner','owner',true)`;
  await q`insert into app.user_client_access values (${owner},${client}),(${owner},${second})`;
  await pg.exec('set role koup_agents_api');
  dispatcher['stopped'] = false;
  dispatcher['lastSweep'] = Number.MAX_SAFE_INTEGER;
});
afterAll(() => { dispatcher['stopped'] = true; restore?.(); });

async function asSuperuser<T>(fn: () => Promise<T>) {
  await pg.exec('reset role');
  try { return await fn(); } finally { await pg.exec('set role koup_agents_api'); }
}
// Use the same authenticated review and confirmation sequence as the editor.
// The user whose chat is dispatched is a different, non-Owner account.
async function manage<T>(path: string, body?: unknown, expected = 200): Promise<T> {
  const res = await app.handle(new Request('http://localhost/api/reporting-rules' + path, {
    method: body ? 'POST' : 'GET', headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, owner), 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }), { requestIP: () => null, timeout() {} });
  expect(res.status).toBe(expected);
  return await res.json() as T;
}
async function review(scope: string | null, change: ReportingRuleDraft['change']) {
  const { target } = await manage<ReportingRuleHistory>(`?expectedUserId=${owner}&scope=${scope ?? 'agency'}`);
  return manage<ReportingRulePreview>('/preview', { target, change });
}
const approve = ({ draft, confirmation }: ReportingRulePreview, status = 200) =>
  manage<ReportingRuleHistory>('/publish', { draft, confirmation, confirm: true }, status);
const publish = async (scope: string | null, rule: ReportingRule) => approve(await review(scope, { kind: 'publish', rule }));
const revert = async (scope: string | null, version: number) => approve(await review(scope, { kind: 'restore', version }));

async function newChat() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${id},${user})`;
  return id;
}
async function ask(chat: string, content: string, opts: { agentId?: string; clientId?: string } = {}) {
  const res = await app.handle(new Request('http://localhost/api/conversations/' + chat + '/messages', {
    method: 'POST', headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, user), 'content-type': 'application/json' },
    body: JSON.stringify({ content, ...opts }),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status).toBe(202);
  return (await res.json() as { cardId: string }).cardId;
}
async function until<T>(what: string, read: () => Promise<T | undefined | null | false>): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = await read();
    if (v) return v;
    await dispatcher.tick();
    await Bun.sleep(3);
  }
  throw new Error('timed out waiting for ' + what);
}
const active = () => dispatcher['active'] as Map<string, unknown>;
const done = (card: string) => until(card + ' done', async () =>
  (await q`select status from app.card where id=${card}`)[0]?.status === 'done' && !active().has(card));
/** The prompt and resume decision the dispatcher handed to the runner for a card. */
const runFor = (card: string) => runner.calls.find(c => c.prompt.includes('card_id: ' + card))!;
const saved = async (chat: string, agent: string) => String((await q`select access_fingerprint from app.agent_session
  where conversation_id=${chat} and agent_id=${agent}`)[0]?.access_fingerprint);
const block = (prompt: string) => /Approved reporting defaults \((\w+) v(\d+)\)/.exec(prompt)?.slice(1).join(' v') ?? null;
const chatReportingRule = async (...args: Parameters<typeof reportingSession>) => (await reportingSession(...args))?.guidance;

const agencyRule: ReportingRule = { order: 'booking_value_first', includeCollections: true, separateDm: false };
const clientRule: ReportingRule = { order: 'as_asked', includeCollections: false, separateDm: true };

// One conversation + agent has one session row. Both transitions must resume
// the original ID even though the middle prompt carries no layout instructions.
async function acrossModes(clientId: string, expected: string | null, mode: 'artifact' | 'assign') {
  const chat = await newChat();
  const agentId = mode === 'artifact' ? 'mother' : 'account_analyst';
  const first = await ask(chat, 'Remember the title Orchard.', { agentId, clientId });
  await done(first);
  expect(block(runFor(first).prompt)).toBe(expected);
  const [row] = await q`select hermes_session_id from app.agent_session where conversation_id=${chat} and agent_id=${agentId}`;
  expect(row!.hermes_session_id).toBeTruthy();
  let middle: string;
  if (mode === 'artifact') {
    middle = await ask(chat, '/artifact Use my title for a short plan.', { clientId });
    await done(middle);
    expect(runFor(middle).prompt).toContain('explicitly requested an artifact');
    expect(await q`select from app.artifact_view where conversation_id=${chat}`).toHaveLength(1);
  } else {
    spawns.set('ASSIGN-PLAN', { kind: 'question', intent: 'assign', client: clientId, scope: [clientId] });
    const root = await ask(chat, 'ASSIGN-PLAN Prepare a short plan.', { clientId });
    await done(root);
    middle = children.at(-1)!;
    await done(middle);
    expect((await q`select input from app.card where id=${middle}`)[0]?.input.intent).toBe('assign');
  }
  expect(block(runFor(middle).prompt)).toBeNull();
  const next = await ask(chat, 'What title did I choose?', { agentId, clientId });
  await done(next);
  expect(block(runFor(next).prompt)).toBe(expected);
  expect([runFor(middle).resumeSessionId, runFor(next).resumeSessionId])
    .toEqual([row!.hermes_session_id, row!.hermes_session_id]);
  return middle;
}

test('chat → artifact → chat keeps the same authorized session before any publication', async () => {
  await acrossModes(client, null, 'artifact');
});

test('chat → assigned Analyst → chat keeps the same authorized session before any publication', async () => {
  await q`update app.user_agent_access set level=2 where user_id=${user} and access_group='analyst'`;
  let assigned: string;
  try { assigned = await acrossModes(client, null, 'assign'); }
  finally { await q`update app.user_agent_access set level=1 where user_id=${user} and access_group='analyst'`; }
  const [card] = await q`select * from app.card where id=${assigned}`;
  await expect(reportingSession(q, card!, false)).rejects.toThrow('Cannot verify reporting session access');
});

test('neutral defaults add nothing; first agency publication flows into prompt and session', async () => {
  const chat = await newChat();
  const first = await ask(chat, 'How did bookings do yesterday?', { agentId: 'account_analyst', clientId: client });
  await done(first);
  expect(block(runFor(first).prompt)).toBeNull();
  expect(await saved(chat, 'account_analyst')).toMatch(/^[0-9a-f]{32}$/); // original pre-feature key

  // Unchanged defaults resume the same session.
  const again = await ask(chat, 'And the day before?', { agentId: 'account_analyst', clientId: client });
  await done(again);
  expect(runFor(again).resumeSessionId).not.toBeNull();

  await publish(null, agencyRule);
  const after = await ask(chat, 'Show booking value for last week', { agentId: 'account_analyst', clientId: client });
  await done(after);
  const run = runFor(after);
  expect(block(run.prompt)).toBe('agency v1');
  expect(run.prompt).toContain('show expected booking value first');
  expect(run.prompt).toContain('also use permitted square_payments');
  expect(run.prompt).not.toContain('DM-labelled bookings as a labelled subset');
  expect(run.prompt).toContain('a simple count stays a simple count');
  expect(run.resumeSessionId).toBeNull(); // new version, new session
  expect(await saved(chat, 'account_analyst')).toEndWith(':reporting:agency:1');
});

test('a selected client override replaces every agency choice; roster and other clients inherit agency', async () => {
  await publish(client, clientRule);
  const chat = await newChat();
  const selected = await ask(chat, 'Booking value yesterday?', { agentId: 'account_analyst', clientId: client });
  await done(selected);
  const p = runFor(selected).prompt;
  expect(block(p)).toBe('client v1');
  expect(p).toContain('DM-labelled bookings as a labelled subset');
  // Complete override: the agency's collections and ordering do not merge in.
  expect(p).not.toContain('square_payments collections for the same client');
  expect(p).not.toContain('show expected booking value first');
  expect(await saved(chat, 'account_analyst')).toEndWith(':reporting:client:1');

  const other = await ask(await newChat(), 'Booking value yesterday?', { agentId: 'account_analyst', clientId: second });
  await done(other);
  expect(block(runFor(other).prompt)).toBe('agency v1');

  // Roster (both clients, none selected): agency even if the question names one.
  const roster = await ask(await newChat(), 'Booking value for Test yesterday?', { agentId: 'account_analyst' });
  await done(roster);
  expect(block(runFor(roster).prompt)).toBe('agency v1');
  expect(runFor(roster).prompt).not.toContain('DM-labelled bookings as a labelled subset');

  // Mira (coordinator) asks the Analyst rather than calling Square itself.
  const mira = await ask(await newChat(), 'Booking value yesterday?', { clientId: second });
  await done(mira);
  expect(runFor(mira).prompt).toContain('ask account_analyst to include permitted square_payments');
});

test('routed questions and chat handoffs keep only the preserved single selection', async () => {
  // Selected client, routed with the same client: client rule.
  spawns.set('ROUTE-SELECTED', { kind: 'question', client, scope: [client] });
  const chat = await newChat();
  const parent = await ask(chat, 'ROUTE-SELECTED investigate bookings', { clientId: client });
  await done(parent);
  const routed = children.at(-1)!;
  await done(routed);
  expect(block(runFor(parent).prompt)).toBe('client v1');
  expect(block(runFor(routed).prompt)).toBe('client v1');

  // Selected client, route omits client_id but preserves the single scope.
  spawns.set('ROUTE-SCOPED', { kind: 'question', client: null, scope: [client] });
  const scoped = await ask(await newChat(), 'ROUTE-SCOPED investigate bookings', { clientId: client });
  await done(scoped);
  await done(children.at(-1)!);
  expect(block(runFor(children.at(-1)!).prompt)).toBe('client v1');

  // AI handoff in the same chat.
  spawns.set('HANDOFF-SELECTED', { kind: 'handoff', client, scope: [client] });
  const h = await ask(await newChat(), 'HANDOFF-SELECTED explain bookings', { clientId: client });
  await done(h);
  await done(children.at(-1)!);
  expect(block(runFor(children.at(-1)!).prompt)).toBe('client v1');

  // Roster question; the coordinator picked a client from the prose. Agency only.
  spawns.set('ROUTE-GUESSED', { kind: 'question', client, scope: [client] });
  const guessed = await ask(await newChat(), 'ROUTE-GUESSED how did Test do?');
  await done(guessed);
  await done(children.at(-1)!);
  expect(block(runFor(guessed).prompt)).toBe('agency v1');
  expect(block(runFor(children.at(-1)!).prompt)).toBe('agency v1');
});

test('agency and selected client versions stay continuous across artifacts and assignments', async () => {
  await q`update app.user_agent_access set level=2 where user_id=${user} and access_group='analyst'`;
  try {
    for (const mode of ['artifact', 'assign'] as const) {
      await acrossModes(second, 'agency v1', mode);
      await acrossModes(client, 'client v1', mode);
    }
  } finally { await q`update app.user_agent_access set level=1 where user_id=${user} and access_group='analyst'`; }
});

test('restoring v0 resumes inheritance; agency changes and agency restore reach the client chat', async () => {
  const chat = await newChat();
  const askClient = async () => {
    const card = await ask(chat, 'Booking value yesterday?', { agentId: 'account_analyst', clientId: client });
    await done(card);
    return runFor(card);
  };
  expect(block((await askClient()).prompt)).toBe('client v1');

  await revert(client, 0); // restore client v0 -> v2 with SQL NULL
  const inherited = await askClient();
  expect(block(inherited.prompt)).toBe('agency v1');
  expect(inherited.resumeSessionId).toBeNull();
  expect(await saved(chat, 'account_analyst')).toEndWith(':reporting:agency:1:reset:2');

  await publish(null, { order: 'collections_first', includeCollections: true, separateDm: false });
  const changed = await askClient();
  expect(block(changed.prompt)).toBe('agency v2');
  expect(changed.prompt).toContain('show collections first');
  expect(changed.prompt).toContain('also use permitted square_payments');
  expect(changed.resumeSessionId).toBeNull();

  // Roll the agency back to v1 by appending a copy: a new version, new session.
  await revert(null, 1);
  const rolledBack = await askClient();
  expect(block(rolledBack.prompt)).toBe('agency v3');
  expect(rolledBack.resumeSessionId).toBeNull();

  // Restore the agency to v0: neutral, no defaults in the prompt.
  await revert(null, 0);
  const neutral = await askClient();
  expect(block(neutral.prompt)).toBeNull();
  expect(neutral.resumeSessionId).toBeNull();
  expect(await saved(chat, 'account_analyst')).toEndWith(':reporting:agency:4:reset:2');

  // Publish the client again so later tests have both scopes.
  await publish(null, agencyRule);
  await publish(client, clientRule);
  const [heads] = await q`select max(version) filter (where client_id is null) as agency,
    max(version) filter (where client_id=${client}) as client from app.reporting_rule_revision`;
  expect(heads).toEqual({ agency: 5, client: 3 });
  expect(block((await askClient()).prompt)).toBe('client v3');
});

test('lookup failure requeues without running or resuming; retry keys carry the version', async () => {
  const chat = await newChat();
  const first = await ask(chat, 'Booking value?', { agentId: 'account_analyst', clientId: client });
  await done(first);
  const calls = runner.calls.length;
  await asSuperuser(() => pg.exec('alter table app.reporting_rule_revision rename to reporting_rule_revision_hidden'));
  try {
    // A single-attempt chat question fails visibly: no run, no answer, no resumed session.
    const failed = await ask(chat, 'Booking value now?', { agentId: 'account_analyst', clientId: client });
    await until('failure', async () => (await q`select last_error from app.card where id=${failed}`)[0]?.last_error && !active().has(failed));
    expect((await q`select status, last_error from app.card where id=${failed}`)[0])
      .toEqual({ status: 'failed', last_error: 'Cannot verify the reporting defaults. Try again.' });
    expect(await q`select id from app.run where card_id=${failed}`).toHaveLength(0);
    expect(await q`select id from app.message where card_id=${failed}`).toHaveLength(0);
    // A card with attempts left is requeued and later runs as a retry.
    const card = await ask(chat, 'Booking value again?', { agentId: 'account_analyst', clientId: client });
    await asSuperuser(() => q`update app.card set max_attempts=2 where id=${card}`);
    await until('requeue', async () => (await q`select last_error from app.card where id=${card}`)[0]?.last_error && !active().has(card));
    const [row] = await q`select status, last_error, attempts from app.card where id=${card}`;
    expect(row).toMatchObject({ status: 'queued', last_error: 'Cannot verify the reporting defaults. Try again.', attempts: 1 });
    expect(runner.calls.length).toBe(calls);
    await asSuperuser(() => pg.exec('alter table app.reporting_rule_revision_hidden rename to reporting_rule_revision'));
    await asSuperuser(() => q`update app.card set not_before=null where id=${card}`);
    await done(card);
    const retry = runFor(card);
    expect(block(retry.prompt)).toBe('client v3');
    expect(retry.resumeSessionId).toBeNull(); // retry key differs from the saved success fingerprint
    expect(retry.prompt).toContain('This is a retry of the SAME task');
  } finally {
    const [hidden] = await q`select to_regclass('app.reporting_rule_revision_hidden') as t`;
    if (hidden?.t) await asSuperuser(() => pg.exec('alter table app.reporting_rule_revision_hidden rename to reporting_rule_revision'));
  }
  const [card] = await q`select * from app.card where conversation_id=${chat} order by created_at desc limit 1`;
  const rule = await reportingSession(q, card!, false);
  const session = await sessionForRun(q, { ...card!, attempts: 2 }, 1, { reporting: rule });
  expect(session.pendingKey).toEndWith(':reporting:client:3');
});

test('revoked access, excluded cards and the prompt gate', async () => {
  const chat = await newChat();
  const card = await ask(chat, 'Booking value?', { agentId: 'account_analyst', clientId: client });
  await done(card);
  const [row] = await q`select * from app.card where id=${card}`;
  expect(await chatReportingRule(q, row!, false)).toMatchObject({ source: 'client', version: 3 });

  // Revoked client access: the client's rule is never read.
  await asSuperuser(() => q`delete from app.user_client_access where user_id=${user} and client_id=${client}`);
  try {
    for (const artifact of [false, true]) {
      await expect(reportingSession(q, row!, artifact)).rejects.toThrow('Cannot verify reporting session access');
    }
  } finally {
    await asSuperuser(() => q`insert into app.user_client_access values (${user},${client})`);
  }
  // The stored card decides, not the caller's copy of it.
  expect(await chatReportingRule(q, { ...row!, client_scope: [client, second] }, false)).toMatchObject({ source: 'client' });
  // A stored multi-client scope, even with a client id, gets agency, not the client.
  await asSuperuser(() => q`update app.card set client_scope=${[client, second]}::uuid[] where id=${card}`);
  try {
    expect(await chatReportingRule(q, row!, false)).toMatchObject({ source: 'agency', version: 5 });
  } finally {
    await asSuperuser(() => q`update app.card set client_scope=${[client]}::uuid[] where id=${card}`);
  }

  // Excluded: artifact requests, assignment, unsupported agents, scheduled and system work.
  expect(await chatReportingRule(q, row!, true)).toBeUndefined();
  expect(await chatReportingRule(q, { ...row!, input: { ...row!.input, intent: 'assign' } }, false)).toBeUndefined();
  expect(await chatReportingRule(q, { ...row!, agent_id: 'meta_manager' }, false)).toBeUndefined();
  expect(await chatReportingRule(q, { ...row!, origin: 'daily' }, false)).toBeUndefined();
  expect(await chatReportingRule(q, { ...row!, conversation_id: null }, false)).toBeUndefined();
  const meta = await ask(await newChat(), 'Booking value?', { agentId: 'meta_manager', clientId: client });
  await done(meta);
  expect(block(runFor(meta).prompt)).toBeNull();
  expect(await saved((await q`select conversation_id from app.card where id=${meta}`)[0]!.conversation_id, 'meta_manager'))
    .not.toContain(':reporting:');

  // The prompt shows defaults only for chat answers, never artifacts or system work.
  const reporting = { source: 'agency' as const, version: 7, rule: agencyRule };
  const ctx = { clientName: 'Test', clientOrdinal: 1, actingName: 'Member', actingRole: 'account_manager', dataAsOf: null, reporting };
  expect(block(buildPrompt(row!, { ...ctx, replyMode: 'chat' }))).toBe('agency v7');
  expect(block(buildPrompt(row!, { ...ctx, replyMode: 'artifact' }))).toBeNull();
  expect(block(buildPrompt(row!, { ...ctx, replyMode: undefined }))).toBeNull();
  expect(block(buildPrompt(row!, { ...ctx, actingRole: 'system', replyMode: 'chat' }))).toBeNull();
  expect(block(buildPrompt(row!, { ...ctx, reporting: { source: 'default', version: 0, rule: { ...clientRule, order: 'as_asked', separateDm: false } }, replyMode: 'chat' }))).toBeNull();
});

test('Owner review, publish and undo change the next scoped Mira and routed Analyst prompts together', async () => {
  const chat = await newChat();
  async function investigate(marker: string) {
    spawns.set(marker, { kind: 'question', client: second, scope: [second] });
    const parent = await ask(chat, marker + ' Show this week’s booking value.', { clientId: second });
    await done(parent);
    const child = children.at(-1)!;
    await done(child);
    return [runFor(parent), runFor(child)] as const;
  }
  const proposed: ReportingRule = { order: 'collections_first', includeCollections: true, separateDm: true };
  const preview = await review(second, { kind: 'publish', rule: proposed });
  const baseline = preview.before.effective;
  const prior = await investigate('BEFORE-APPROVAL');
  for (const run of prior) expect(run.prompt).not.toContain('show collections first');
  const published = await approve(preview);
  expect(published.effective).toEqual(preview.after.effective);
  await approve(preview, 409);
  const live = await investigate('AFTER-APPROVAL');
  for (const run of live) {
    expect(run.resumeSessionId).toBeNull();
    expect(block(run.prompt)).toBe('client v1');
    expect(run.prompt).toContain('show collections first');
    expect(run.prompt).toContain('DM-labelled bookings as a labelled subset');
    expect(run.prompt).not.toContain(preview.confirmation);
    expect(run.prompt).not.toContain('USD 600');
  }
  expect(live[0].prompt).toContain('ask account_analyst to include permitted square_payments');
  expect(live[1].prompt).toContain('also use permitted square_payments');
  const other = await ask(await newChat(), 'Show booking value', { clientId: client });
  await done(other);
  expect(runFor(other).prompt).not.toContain('show collections first');
  const reset = await revert(second, 0);
  expect(reset.revisions[0]).toMatchObject({ version: 2, rule: null, restoredVersion: 0 });
  expect(reset.effective).toEqual(baseline);
  const after = await investigate('AFTER-RESTORE');
  for (const [i, run] of after.entries()) {
    expect(run.resumeSessionId).toBeNull();
    expect(block(run.prompt)).toBe(block(prior[i]!.prompt));
    expect(run.prompt).not.toContain('show collections first');
  }
});

test('a publish and reset between attempts cannot revive an older session or its retry checkpoint', async () => {
  const chat = await newChat();
  const card = await ask(chat, '/artifact Draft a plan', { clientId: second });
  await done(card);
  const [row] = await q`select c.*, a.config_version from app.card c join app.agent a on a.id=c.agent_id where c.id=${card}`;
  const retry = async () => sessionForRun(q, { ...row!, attempts: 2 }, row!.config_version,
    { reporting: await reportingSession(q, row!, true) });
  const original = await retry();
  expect(original.resume).toBeNull(); // retry cannot use a completed key
  const [checkpoint] = await q`update app.agent_session set access_fingerprint=${original.pendingKey}
    where conversation_id=${chat} and agent_id='mother' returning hermes_session_id`;
  expect((await retry()).resume).toBe(checkpoint!.hermes_session_id);
  await publish(second, clientRule);
  expect((await retry()).resume).toBeNull();
  await revert(second, 0);
  expect((await retry()).resume).toBeNull(); // same effective agency rule, newer client reset
  await q`update app.agent_session set access_fingerprint=${original.fingerprint}
    where conversation_id=${chat} and agent_id='mother'`;
  const next = await ask(chat, 'Continue my plan', { clientId: second });
  await done(next);
  expect(runFor(next).resumeSessionId).toBeNull();
});
