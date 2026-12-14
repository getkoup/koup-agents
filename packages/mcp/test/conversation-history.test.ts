// conversation_history and the answer-evidence hook (build plan 3.2, 3.4). Owner: W2.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { HIDDEN_ANSWER_TEXT } from '@koup-agents/contracts';
import { callFn } from '../src/db';
import { EVIDENCE_TOOLS, evidenceDigest } from '../src/evidence';
import { TOOL_SPECS } from '../src/schemas';
import { runTool } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
const conv = '20000000-0000-4000-8000-000000000001';
const ids = {
  q1: '30000000-0000-4000-8000-000000000001', a1: '30000000-0000-4000-8000-000000000002',
  q2: '30000000-0000-4000-8000-000000000003', a2: '30000000-0000-4000-8000-000000000004',
  q3: '30000000-0000-4000-8000-000000000005',
  c1: '40000000-0000-4000-8000-000000000001', c2: '40000000-0000-4000-8000-000000000002',
  r1: '50000000-0000-4000-8000-000000000001', r2: '50000000-0000-4000-8000-000000000002',
};

beforeAll(async () => {
  f = await reportFixture();
  // Two earlier turns, then the current question answered by the fixture's run token card.
  await f.setup(`
    insert into app.agent_tool values ('analyst','conversation_history');
    insert into app.conversation(id,user_id,title) values ('${conv}',md5('user')::uuid,'Chat');
    insert into app.message(id,conversation_id,role,author_user_id,content,created_at) values
      ('${ids.q1}','${conv}','user',md5('user')::uuid,'Q1 bookings on the 9th?','2025-03-10 10:00Z'),
      ('${ids.q2}','${conv}','user',md5('user')::uuid,'Q2 and for Second?','2025-03-10 10:02Z'),
      ('${ids.q3}','${conv}','user',md5('user')::uuid,'Q3 why?','2025-03-10 10:04Z');
    insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,client_scope,conversation_id,input,interactive,status,created_at) values
      ('${ids.c1}','question','analyst','Q1','user',md5('user')::uuid,'${client}',array['${client}'::uuid],'${conv}',
        '{"messageId":"${ids.q1}"}','true','done','2025-03-10 10:00Z'),
      ('${ids.c2}','question','analyst','Q2','user',md5('user')::uuid,null,array['${client}'::uuid,'${other}'::uuid],'${conv}',
        '{"messageId":"${ids.q2}"}','true','done','2025-03-10 10:02Z');
    update app.card set conversation_id='${conv}', input='{"messageId":"${ids.q3}"}', interactive=true, created_at='2025-03-10 10:04Z'
      where id=md5('card')::uuid;
    insert into app.run(id,card_id,agent_id,hermes_profile,model,status) values
      ('${ids.r1}','${ids.c1}','analyst','test','test','succeeded'),('${ids.r2}','${ids.c2}','analyst','test','test','succeeded');
    insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at) values
      ('${ids.a1}','${conv}','assistant','analyst','${ids.c1}','${ids.r1}','A1 First had 4 bookings.','2025-03-10 10:01Z'),
      ('${ids.a2}','${conv}','assistant','analyst','${ids.c2}','${ids.r2}','A2 Second had 2 bookings.','2025-03-10 10:03Z');
    insert into app.answer_evidence(run_id,card_id,conversation_id,agent_id,client_id,tool,args,period,digest) values
      ('${ids.r1}','${ids.c1}','${conv}','analyst','${client}','report',
        '{"name":"booking_counts","client_id":"${client}","from":"2025-03-09","to":"2025-03-09"}',
        '{"from":"2025-03-09","to":"2025-03-09","timezone":"America/New_York"}','totals.created=4'),
      ('${ids.r2}','${ids.c2}','${conv}','analyst','${other}','report',
        '{"name":"booking_counts","client_id":"${other}","from":"2025-03-09","to":"2025-03-09"}',
        '{"from":"2025-03-09","to":"2025-03-09"}','totals.created=2')`);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

/** Read app tables directly; the runtime role can only call app_mcp functions. */
async function read(sql: string): Promise<any[]> {
  await f.db.exec('set session authorization postgres');
  try { return (await f.db.query(sql)).rows as any[]; } finally { await f.db.exec('set session authorization koup_ai_runtime'); }
}

const history = (args: Record<string, unknown> = {}) =>
  runTool(f.tx, 'conversation_history', TOOL_SPECS.conversation_history.schema.parse(args)) as Promise<{ turns: any[]; more: boolean }>;

test('returns earlier turns oldest first, excluding the current question, with evidence under answers', async () => {
  const { turns, more } = await history();
  expect(more).toBe(false);
  expect(turns.map(t => [t.message_id, t.role])).toEqual([
    [ids.q1, 'user'], [ids.a1, 'assistant'], [ids.q2, 'user'], [ids.a2, 'assistant']]);
  expect(turns[1].text).toBe('A1 First had 4 bookings.');
  expect(turns[1].evidence).toEqual([{ tool: 'report', client_id: client, digest: 'totals.created=4',
    args: { name: 'booking_counts', client_id: client, from: '2025-03-09', to: '2025-03-09' },
    period: { from: '2025-03-09', to: '2025-03-09', timezone: 'America/New_York' } }]);
  // The client's display name stays in the runtime footer; the tool returns ids only.
  for (const t of turns) for (const e of t.evidence ?? []) expect(e).not.toHaveProperty('client_name');
  expect(turns[0]).not.toHaveProperty('evidence');
  expect((await history({ include_evidence: false })).turns.every(t => !('evidence' in t))).toBe(true);
});

test('limit pages back from the newest turn and before_message_id continues from there', async () => {
  const page = await history({ limit: 2 });
  expect(page.more).toBe(true);
  expect(page.turns.map(t => t.message_id)).toEqual([ids.q2, ids.a2]);
  const back = await history({ limit: 2, before_message_id: page.turns[0].message_id });
  expect(back.more).toBe(false);
  expect(back.turns.map(t => t.message_id)).toEqual([ids.q1, ids.a1]);
});

test('invalid limits are refused by the schema and the database', async () => {
  for (const limit of [0, 21, 1.5]) expect(TOOL_SPECS.conversation_history.schema.safeParse({ limit }).success).toBe(false);
  for (const limit of [0, 21]) await expect(callFn(f.tx, 'conversation_history', { limit })).rejects.toThrow(/INVALID/);
  await expect(callFn(f.tx, 'conversation_history', { limit: 'ten' })).rejects.toThrow(/INVALID/);
});

test('a turn touching a client outside the run scope is hidden, text and evidence', async () => {
  const { turns } = await history();
  const second = turns.filter(t => t.message_id === ids.q2 || t.message_id === ids.a2);
  expect(second.map(t => t.text)).toEqual([HIDDEN_ANSWER_TEXT, HIDDEN_ANSWER_TEXT]);
  expect(second[1].evidence).toEqual([]);
  expect(JSON.stringify(turns)).not.toContain('Second had 2');
  expect(JSON.stringify(turns)).not.toContain(other);
});

test('access is rechecked on every call: a revoked report grant hides the answer', async () => {
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}')`);
  try {
    const { turns } = await history();
    expect(turns.find(t => t.message_id === ids.a1)).toMatchObject({ text: HIDDEN_ANSWER_TEXT, evidence: [] });
  } finally {
    await f.setup(`delete from app.specialist_access where user_id=md5('user')::uuid`);
  }
  expect((await history()).turns.find(t => t.message_id === ids.a1).text).toBe('A1 First had 4 bookings.');
});

test('the tool is refused once switched off for the agent', async () => {
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{conversation_history}')`);
  try {
    await expect(history()).rejects.toThrow();
  } finally {
    await f.setup(`delete from app.specialist_access where user_id=md5('user')::uuid`);
  }
});

test('a successful data tool call records evidence for its run; a failed call records nothing', async () => {
  expect([...EVIDENCE_TOOLS].sort()).toEqual(['booking_counts', 'query_data', 'report']);
  const count = async () => Number((await read(`select count(*) as n from app.answer_evidence where run_id=md5('run')::uuid`))[0].n);
  const before = await count();
  const args = { name: 'booking_counts', client_id: client, from: '2025-03-09', to: '2025-03-09' };
  const result = await runTool(f.tx, 'report', TOOL_SPECS.report.schema.parse(args));
  expect(await count()).toBe(before + 1);
  const [row] = await read(`select tool, client_id, conversation_id, args, period, digest from app.answer_evidence
    where run_id=md5('run')::uuid order by created_at desc limit 1`);
  expect(row).toMatchObject({ tool: 'report', client_id: client, conversation_id: conv, args: { name: 'booking_counts', client_id: client },
    period: { from: '2025-03-09', to: '2025-03-09' } });
  expect(row.digest).toBe(evidenceDigest('report', args, result));
  expect(row.digest.length).toBeLessThanOrEqual(1500);
  await expect(runTool(f.tx, 'report', TOOL_SPECS.report.schema.parse({ ...args, client_id: other }))).rejects.toThrow();
  expect(await count()).toBe(before + 1);
  // The history read is not evidence.
  await history();
  expect(await count()).toBe(before + 1);
});

test('query_data evidence records the client named by its client_id filter', async () => {
  await runTool(f.tx, 'query_data', TOOL_SPECS.query_data.schema.parse({
    view: 'ad_daily', columns: ['date'], filters: [{ column: 'client_id', op: 'eq', value: client }] }));
  const [row] = await read(`select tool, client_id from app.answer_evidence where run_id=md5('run')::uuid order by id desc limit 1`);
  expect(row).toEqual({ tool: 'query_data', client_id: client });
  // A read across clients (no client filter) records no single client.
  await runTool(f.tx, 'query_data', TOOL_SPECS.query_data.schema.parse({ view: 'campaigns', columns: ['name'] }));
  const [wide] = await read(`select tool, client_id from app.answer_evidence where run_id=md5('run')::uuid order by id desc limit 1`);
  expect(wide).toEqual({ tool: 'query_data', client_id: null });
});

// Evidence without a single client (a query_data read across clients) may
// hold any client its card could see, so it is bounded by that card's scope:
// the turn is shown only to a run that may see that whole scope. Both
// directions: hidden from a narrower run, shown to the same or a wider one.
// Client reads by non-evidence tools hide a turn like evidence does.
test('clientless evidence is bounded by its card scope; client reads hide a turn like evidence', async () => {
  const t = {
    q4: '30000000-0000-4000-8000-000000000011', a4: '30000000-0000-4000-8000-000000000012',
    q5: '30000000-0000-4000-8000-000000000013', a5: '30000000-0000-4000-8000-000000000014',
    c4: '40000000-0000-4000-8000-000000000011', c5: '40000000-0000-4000-8000-000000000012',
    r4: '50000000-0000-4000-8000-000000000011', r5: '50000000-0000-4000-8000-000000000012',
  };
  const chat = '20000000-0000-4000-8000-000000000002';
  // q4: asked with no client picked (scope: both clients); its answer used a cross-client query_data read.
  // q5: asked with First picked; its answer used the same kind of clientless read.
  await f.setup(`reset session authorization;
    insert into app.conversation(id,user_id,title) values ('${chat}',md5('user')::uuid,'Chat 2');
    insert into app.message(id,conversation_id,role,author_user_id,content,created_at) values
      ('${t.q4}','${chat}','user',md5('user')::uuid,'Q4 which campaigns?','2025-03-11 10:00Z'),
      ('${t.q5}','${chat}','user',md5('user')::uuid,'Q5 and for First?','2025-03-11 10:02Z');
    insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,client_scope,conversation_id,input,interactive,status,created_at) values
      ('${t.c4}','question','analyst','Q4','user',md5('user')::uuid,null,array['${client}'::uuid,'${other}'::uuid],'${chat}',
        '{"messageId":"${t.q4}"}','true','done','2025-03-11 10:00Z'),
      ('${t.c5}','question','analyst','Q5','user',md5('user')::uuid,'${client}',array['${client}'::uuid],'${chat}',
        '{"messageId":"${t.q5}"}','true','done','2025-03-11 10:02Z');
    insert into app.run(id,card_id,agent_id,hermes_profile,model,status) values
      ('${t.r4}','${t.c4}','analyst','test','test','succeeded'),('${t.r5}','${t.c5}','analyst','test','test','succeeded');
    insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at) values
      ('${t.a4}','${chat}','assistant','analyst','${t.c4}','${t.r4}','A4 Second runs Spring DM push (${other}).','2025-03-11 10:01Z'),
      ('${t.a5}','${chat}','assistant','analyst','${t.c5}','${t.r5}','A5 First runs Spring offer.','2025-03-11 10:03Z');
    insert into app.answer_evidence(run_id,card_id,conversation_id,agent_id,client_id,tool,args,digest) values
      ('${t.r4}','${t.c4}','${chat}','analyst',null,'query_data','{"view":"campaigns","columns":["name"]}','rows: 2 rows'),
      ('${t.r5}','${t.c5}','${chat}','analyst',null,'query_data','{"view":"campaigns","columns":["name"]}','rows: 1 rows')`);
  const turns = async (scope: string[] | null) => (await read(`select message_id, content, hidden from
    app_private.conversation_turns(md5('user')::uuid,'${chat}','analyst',null,
      ${scope ? `array[${scope.map(c => `'${c}'::uuid`).join(',')}]` : 'null'},null,false,null,50) order by pos desc`))
    .map(r => [r.message_id, r.hidden]);
  // Scoped to First only: the unpicked turn's clientless read may hold Second's data, so it is hidden;
  // First's own turn, whose clientless read could only see First, is shown.
  expect(await turns([client])).toEqual([[t.q4, true], [t.a4, true], [t.q5, false], [t.a5, false]]);
  expect(JSON.stringify(await read(`select content from app_private.conversation_turns(md5('user')::uuid,'${chat}','analyst',null,
    array['${client}'::uuid],null,false,null,50)`))).not.toContain(other);
  // Scoped to Second only: First's turn is hidden too.
  expect(await turns([other])).toEqual([[t.q4, true], [t.a4, true], [t.q5, true], [t.a5, true]]);
  // Scoped to both, or unscoped with access to both: everything is shown.
  expect(await turns([client, other])).toEqual([[t.q4, false], [t.a4, false], [t.q5, false], [t.a5, false]]);
  expect(await turns(null)).toEqual([[t.q4, false], [t.a4, false], [t.q5, false], [t.a5, false]]);
  // Without the clientless read, the unpicked turn touches no client and stays visible to First.
  await f.setup(`reset session authorization; delete from app.answer_evidence where run_id='${t.r4}'`);
  expect(await turns([client])).toEqual([[t.q4, false], [t.a4, false], [t.q5, false], [t.a5, false]]);
  // A non-evidence read of Second (here describe_data) hides it again, from First but not from Second.
  await f.setup(`reset session authorization;
    insert into app.client_read(run_id,card_id,client_id,tool) values ('${t.r4}','${t.c4}','${other}','describe_data')`);
  expect(await turns([client])).toEqual([[t.q4, true], [t.a4, true], [t.q5, false], [t.a5, false]]);
  expect(await turns([client, other])).toEqual([[t.q4, false], [t.a4, false], [t.q5, false], [t.a5, false]]);
});

test('non-evidence tools that read client data record the client they read', async () => {
  const reads = async () => read(`select tool, client_id from app.client_read where run_id=md5('run')::uuid order by id`);
  const start = (await reads()).length;
  await runTool(f.tx, 'describe_data', TOOL_SPECS.describe_data.schema.parse({ client_id: client }));
  await runTool(f.tx, 'describe_data', TOOL_SPECS.describe_data.schema.parse({}));
  expect((await reads()).slice(start)).toEqual([
    { tool: 'describe_data', client_id: client }, { tool: 'describe_data', client_id: null }]);
  // A refused read records nothing.
  await expect(runTool(f.tx, 'describe_data', TOOL_SPECS.describe_data.schema.parse({ client_id: other }))).rejects.toThrow();
  expect((await reads()).length).toBe(start + 2);
});

test('the digest keeps counts and allowlisted labels, never contact details or free text', () => {
  const digest = evidenceDigest('report', { name: 'ad_breakdown' }, {
    from: '2025-03-09', totals: { bookings: 4, spend: 240.5 }, note: 'Call Jane on 555-0100',
    rows: [{ name: 'Spring Promo', contact_name: 'Jane Doe', email: 'jane@example.com', bookings: 3 }],
  });
  expect(digest).toContain('totals.bookings=4');
  expect(digest).toContain('name=Spring Promo');
  for (const secret of ['Jane', '555-0100', 'example.com']) expect(digest).not.toContain(secret);
});
