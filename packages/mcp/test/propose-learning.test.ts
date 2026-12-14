// propose_learning (build plan 3.2, 3.6). Owner: W6. The tool records a pending
// proposal and nothing else: the database validates the arguments and the
// payload for each target, keeps the run inside its card's clients, and never
// writes a revision. The approve, decline and undo paths are runtime tests
// (apps/runtime/tests/learning.test.ts).
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { callFn } from '../src/db';
import { TOOL_SPECS } from '../src/schemas';
import { runTool } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
const conv = '21000000-0000-4000-8000-000000000001';
const msg = '31000000-0000-4000-8000-000000000001';
const entry = '61000000-0000-4000-8000-000000000001';
const locked = '61000000-0000-4000-8000-000000000002';
const agencyEntry = '61000000-0000-4000-8000-000000000003';

beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    insert into app.agent_tool values ('analyst','propose_learning');
    insert into app.conversation(id,user_id,title) values ('${conv}',md5('user')::uuid,'Chat');
    insert into app.message(id,conversation_id,role,author_user_id,content) values ('${msg}','${conv}','user',md5('user')::uuid,'No, always do it this way.');
    update app.card set conversation_id='${conv}', input='{"messageId":"${msg}"}', interactive=true where id=md5('card')::uuid;
    insert into app.prompt_revision(target,version,body) values ('analyst',1,'Explain how you got each figure.');
    insert into app.knowledge_revision(entry_id,version,client_id,title,body,tags,kind,origin,locked) values
      ('${entry}',1,'${client}','Opening hours','Open every day.','{}','fact','owner',false),
      ('${locked}',1,'${client}','Locked note','Do not change.','{}','fact','owner',true),
      ('${agencyEntry}',1,null,'Agency note','Agency wide.','{}','fact','owner',false);
    insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,instruction) values
      ('answer.style',null,1,'answer','Agency style','any answer','Be brief.'),
      ('answer.client_style','${client}',3,'answer','Client style','any answer for this client','Use bullet points.')`);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function read(sql: string): Promise<any[]> {
  await f.db.exec('set session authorization postgres');
  try { return (await f.db.query(sql)).rows as any[]; } finally { await f.db.exec('set session authorization koup_ai_runtime'); }
}
const durable = () => read(`select
  (select count(*)::int from app.prompt_revision) p, (select count(*)::int from app.knowledge_revision) k,
  (select count(*)::int from app.business_rule_revision) r`);
const clear = () => read('delete from app.learning_proposal returning id');
const propose = (args: Record<string, unknown>) =>
  runTool(f.tx, 'propose_learning', TOOL_SPECS.propose_learning.schema.parse({ reason: 'The user corrected this.', ...args })) as
    Promise<{ status: string; proposal_id: string; summary: string }>;
const refused = (args: Record<string, unknown>, code: RegExp) =>
  expect(callFn(f.tx, 'propose_learning', { reason: 'The user corrected this.', ...args })).rejects.toThrow(code);

test('each target records one pending proposal with its base version, and no revision', async () => {
  await clear();
  const before = await durable();
  const rule = await propose({ target: 'rule', action: 'update', key: 'answer.client_style', client_id: client,
    payload: { kind: 'answer', title: 'Client style', applies_when: 'any answer for this client', instruction: 'Use a table.' } });
  expect(rule.status).toBe('proposed');
  expect(rule.summary).toContain('Nothing changes until an Owner approves it.');
  const knowledge = await propose({ target: 'knowledge', action: 'update', key: entry, client_id: client,
    payload: { title: 'Opening hours', body: 'Closed on Mondays.', kind: 'fact', tags: [] } });
  const prompt = await propose({ target: 'prompt', action: 'update', key: 'analyst',
    payload: { target: 'analyst', body_patch: { find: 'each figure', replace: 'each figure and its source' } } });
  expect(await durable()).toEqual(before);
  const rows = await read(`select id, target, action, target_key, client_id, base_version, status, proposed_by_agent_id,
    proposed_for_user_id = md5('user')::uuid as for_user, conversation_id, source_message_id, payload from app.learning_proposal order by created_at`);
  expect(rows.map(r => [r.id, r.target, r.base_version, r.status, r.proposed_by_agent_id, r.for_user, r.conversation_id, r.source_message_id])).toEqual([
    [rule.proposal_id, 'rule', 3, 'pending', 'analyst', true, conv, msg],
    [knowledge.proposal_id, 'knowledge', 1, 'pending', 'analyst', true, conv, msg],
    [prompt.proposal_id, 'prompt', 1, 'pending', 'analyst', true, conv, msg],
  ]);
  // The stored prompt payload carries the body the patch produces, for the Owner's review.
  expect(rows[2].payload.body).toBe('Explain how you got each figure and its source.');
});

test('an identical pending proposal is reused, and a run may make at most three', async () => {
  await clear();
  const args = { target: 'rule', action: 'create', client_id: client,
    payload: { kind: 'answer', title: 'Show collections first', applies_when: 'booking value', instruction: 'Show collections before booking value.' } };
  const a = await propose(args);
  expect((await propose(args)).proposal_id).toBe(a.proposal_id);
  await propose({ ...args, payload: { ...args.payload, title: 'Second rule' } });
  await propose({ ...args, payload: { ...args.payload, title: 'Third rule' } });
  await refused({ ...args, payload: { ...args.payload, title: 'Fourth rule' } }, /LIMIT/);
  expect((await read('select count(*)::int n from app.learning_proposal'))[0].n).toBe(3);
  // A rule key is derived from the title when the run gives none.
  expect((await read(`select target_key from app.learning_proposal where id='${a.proposal_id}'`))[0].target_key).toBe('answer.show_collections_first');
});

test('scope: a client outside the card is NOT_FOUND; agency-wide and calculation proposals are allowed (an Owner decides)', async () => {
  await clear();
  const rule = { kind: 'answer', title: 'Other style', applies_when: 'any answer', instruction: 'Be brief.' };
  await refused({ target: 'rule', action: 'create', client_id: other, payload: rule }, /NOT_FOUND/);
  await refused({ target: 'knowledge', action: 'update', key: entry, client_id: other,
    payload: { title: 'x y z', body: 'b', kind: 'fact', tags: [] } }, /NOT_FOUND/);
  expect((await propose({ target: 'rule', action: 'create', payload: rule })).status).toBe('proposed');
  const calc = await propose({ target: 'rule', action: 'create', client_id: client,
    payload: { kind: 'calculation', title: 'confirmed cost per booking', applies_when: 'cost per booking', params: { metric: 'cost_per_booking', statuses: ['confirmed'] } } });
  expect((await read(`select target_key from app.learning_proposal where id='${calc.proposal_id}'`))[0].target_key).toBe('calc.confirmed_cost_per_booking');
  await clear();
});

test('payload validation per target', async () => {
  await clear();
  const before = await durable();
  const ok = { kind: 'answer', title: 'Client style', applies_when: 'any answer for this client', instruction: 'x' };
  // Arguments and payload keys outside the contract.
  await refused({ target: 'rule', action: 'create', client_id: client, payload: ok, version: 9 }, /INVALID/);
  await refused({ target: 'rule', action: 'create', client_id: client, payload: { ...ok, status: 'active' } }, /INVALID/);
  await refused({ target: 'rule', action: 'create', client_id: client, payload: [] }, /INVALID/);
  await refused({ target: 'rule', action: 'create', client_id: client, payload: ok, reason: 'no' }, /INVALID/);
  // Rules.
  await refused({ target: 'rule', action: 'create', client_id: client, key: 'answer.client_style', payload: ok }, /INVALID|exists/);
  await refused({ target: 'rule', action: 'update', client_id: client, key: 'answer.missing', payload: ok }, /NOT_FOUND/);
  await refused({ target: 'rule', action: 'create', client_id: client, payload: { ...ok, kind: 'calculation' } }, /INVALID/);
  await refused({ target: 'rule', action: 'create', client_id: client, payload: { ...ok, params: { metric: 'spend' } } }, /INVALID/);
  await refused({ target: 'rule', action: 'create', client_id: client, key: 'calc.sneaky', payload: ok }, /INVALID/);
  await refused({ target: 'rule', action: 'update', client_id: client, key: 'answer.client_style', payload: { ...ok, kind: 'workflow' } }, /INVALID/);
  // Knowledge: a locked entry, another scope's entry, a create with a key.
  const k = { title: 'Opening hours', body: 'Closed on Mondays.', kind: 'fact', tags: [] };
  await refused({ target: 'knowledge', action: 'update', key: locked, client_id: client, payload: k }, /INVALID|locked/);
  await refused({ target: 'knowledge', action: 'update', key: agencyEntry, client_id: client, payload: k }, /INVALID|NOT_FOUND/);
  await refused({ target: 'knowledge', action: 'create', key: entry, client_id: client, payload: k }, /INVALID/);
  await refused({ target: 'knowledge', action: 'create', client_id: client, payload: { ...k, kind: 'rumour' } }, /INVALID/);
  // Prompts: only an update to '_shared' or the caller's own prompt, agency-wide, with a patch that applies.
  const patch = (body_patch: unknown, key = 'analyst') => ({ target: 'prompt', action: 'update', key, payload: { target: key, body_patch } });
  await refused(patch({ append: 'x' }, 'mother'), /INVALID|ACCESS_DENIED/);
  await refused({ ...patch({ append: 'x' }), client_id: client }, /INVALID/);
  await refused({ ...patch({ append: 'x' }), action: 'create' }, /INVALID/);
  await refused(patch({ find: 'not in the body', replace: 'y' }), /INVALID/);
  await refused(patch({ find: 'e', replace: 'y' }), /INVALID/);
  await refused(patch({ append: 'x'.repeat(2001) }), /INVALID/);
  expect(await durable()).toEqual(before);
  expect((await read('select count(*)::int n from app.learning_proposal'))[0].n).toBe(0);
});

test('outside a chat the tool is refused', async () => {
  await clear();
  await f.setup(`update app.card set conversation_id=null where id=md5('card')::uuid`);
  try {
    await refused({ target: 'rule', action: 'create', client_id: client,
      payload: { kind: 'answer', title: 'Style', applies_when: 'any', instruction: 'x' } }, /only available in a chat/);
  } finally {
    await f.setup(`update app.card set conversation_id='${conv}' where id=md5('card')::uuid`);
  }
});
