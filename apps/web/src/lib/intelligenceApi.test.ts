import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { api, ApiRequestError, lintIssues, staleConflict } from './api';
import { failure } from '../components/settings/outcome';

/* All values are synthetic. Fetch is mocked; nothing reaches a runtime or database. */
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const ENTRY = '00000000-0000-4000-8000-0000000000e1';
const PROPOSAL = '00000000-0000-4000-8000-0000000000f1';

type Call = { method: string; url: string; body: unknown };
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function mockFetch(status = 200, reply: unknown = {}) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(reply), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

test('every intelligence route uses the documented path, method and snake_case body', async () => {
  const calls = mockFetch();
  await api.prompts();
  await api.promptHistory('_shared');
  await api.savePrompt('account_analyst', { body: 'Be brief.', base_version: 3, note: 'tone' });
  await api.restorePrompt('_shared', { version: 2 });
  await api.knowledge({ client_id: CLIENT, q: 'show rate' });
  await api.knowledge();
  await api.knowledgeHistory(ENTRY);
  await api.saveKnowledge({ entry_id: ENTRY, base_version: 4, client_id: CLIENT, title: 'Show rate', body: 'Showed ÷ booked.', kind: 'definition', tags: ['bookings'] });
  await api.retireKnowledge(ENTRY, { base_version: 4 });
  await api.restoreKnowledge(ENTRY, { version: 2 });
  await api.rules({ client_id: CLIENT });
  await api.ruleHistory('answer.collections_first', null);
  await api.ruleHistory('answer.collections_first', CLIENT);
  await api.saveRule({ rule_key: 'calc.cost_per_booking', client_id: null, kind: 'calculation', title: 'cost per booking', applies_when: 'asked', params: { metric: 'cost_per_booking' } });
  await api.retireRule('answer.collections_first', { client_id: CLIENT, base_version: 2 });
  await api.restoreRule('answer.collections_first', { client_id: null, version: 1 });
  await api.previewRule({ client_id: CLIENT, params: { metric: 'collections' }, from: '2026-12-01', to: '2026-12-07', rule_key: 'calc.collections' });
  await api.learning({ status: 'pending' });
  await api.approveLearning(PROPOSAL, { edited_payload: { title: 'x' } });
  await api.approveLearning(PROPOSAL);
  await api.declineLearning(PROPOSAL, { note: 'covered' });
  await api.undoLearning(PROPOSAL);
  await api.inheritRule('answer.collections_first', { client_id: CLIENT, base_version: 3 });
  deepStrictEqual(calls.map(c => `${c.method} ${c.url}`), [
    'GET /api/prompts',
    'GET /api/prompts/_shared/history',
    'POST /api/prompts/account_analyst',
    'POST /api/prompts/_shared/restore',
    `GET /api/knowledge?client_id=${CLIENT}&q=show+rate`,
    'GET /api/knowledge',
    `GET /api/knowledge/${ENTRY}/history`,
    'POST /api/knowledge',
    `POST /api/knowledge/${ENTRY}/retire`,
    `POST /api/knowledge/${ENTRY}/restore`,
    `GET /api/rules?client_id=${CLIENT}`,
    'GET /api/rules/answer.collections_first/history',
    `GET /api/rules/answer.collections_first/history?client_id=${CLIENT}`,
    'POST /api/rules',
    'POST /api/rules/answer.collections_first/retire',
    'POST /api/rules/answer.collections_first/restore',
    'POST /api/rules/preview',
    'GET /api/learning?status=pending',
    `POST /api/learning/${PROPOSAL}/approve`,
    `POST /api/learning/${PROPOSAL}/approve`,
    `POST /api/learning/${PROPOSAL}/decline`,
    `POST /api/learning/${PROPOSAL}/undo`,
    'POST /api/rules/answer.collections_first/inherit',
  ]);
  deepStrictEqual(calls[2].body, { body: 'Be brief.', base_version: 3, note: 'tone' });
  deepStrictEqual(calls[3].body, { version: 2 });
  deepStrictEqual(calls[7].body, { entry_id: ENTRY, base_version: 4, client_id: CLIENT, title: 'Show rate', body: 'Showed ÷ booked.', kind: 'definition', tags: ['bookings'] });
  deepStrictEqual(calls[14].body, { client_id: CLIENT, base_version: 2 });
  deepStrictEqual(calls[15].body, { client_id: null, version: 1 });
  deepStrictEqual(calls[18].body, { edited_payload: { title: 'x' } });
  deepStrictEqual(calls[19].body, {});
  deepStrictEqual(calls[20].body, { note: 'covered' });
  deepStrictEqual(calls[21].body, {});
  deepStrictEqual(calls[22].body, { client_id: CLIENT, base_version: 3 });
});

test('a stale 409 keeps the current version and server diff', async () => {
  mockFetch(409, { error: { code: 'conflict', message: 'Someone saved a newer version.' }, currentVersion: 7, diff: '- old\n+ new' });
  const e = await api.savePrompt('_shared', { body: 'x', base_version: 5 }).catch((x: unknown) => x);
  ok(e instanceof ApiRequestError);
  deepStrictEqual(staleConflict(e), { message: 'Someone saved a newer version.', currentVersion: 7, diff: '- old\n+ new' });
  const f = failure(e);
  strictEqual(f.kind, 'stale');
  if (f.kind === 'stale') strictEqual(f.conflict.currentVersion, 7);
});

test('a 409 without a diff and other errors are read safely', async () => {
  mockFetch(409, { error: { code: 'conflict', message: 'Changed.' }, currentVersion: null });
  const e = await api.undoLearning(PROPOSAL).catch((x: unknown) => x);
  deepStrictEqual(staleConflict(e), { message: 'Changed.', currentVersion: null });
  mockFetch(403, { error: { code: 'forbidden', message: 'Only the Owner can change prompts.' } });
  const forbidden = failure(await api.savePrompt('_shared', { body: 'x', base_version: 1 }).catch((x: unknown) => x));
  deepStrictEqual(forbidden, { ok: false, kind: 'forbidden', message: 'Only the Owner can change prompts.' });
  strictEqual(staleConflict(new Error('x')), null);
});

test('blocking prompt lint comes back with its reasons', async () => {
  mockFetch(400, { error: { code: 'invalid', message: 'The prompt has blocking issues.' }, lint: [
    { rule: 'tool_grant', message: 'Prompts cannot grant tools.', excerpt: 'you may use update_budget' },
    { message: 'Missing rule name falls back.' },
    { rule: 'bad' },
  ] });
  const e = await api.savePrompt('_shared', { body: 'x', base_version: 1 }).catch((x: unknown) => x);
  deepStrictEqual(lintIssues(e), [
    { rule: 'tool_grant', message: 'Prompts cannot grant tools.', excerpt: 'you may use update_budget' },
    { rule: 'lint', message: 'Missing rule name falls back.' },
  ]);
  const f = failure(e);
  strictEqual(f.kind, 'lint');
});

test('the full delegated answer is read from the chat it belongs to', async () => {
  const CHAT = '00000000-0000-4000-8000-0000000000a1';
  const CARD = '00000000-0000-4000-8000-0000000000d1';
  const calls = mockFetch(200, { cardId: CARD, agentId: 'account_analyst', answer: 'Whole answer.' });
  deepStrictEqual(await api.delegatedAnswer(CHAT, CARD), { cardId: CARD, agentId: 'account_analyst', answer: 'Whole answer.' });
  deepStrictEqual(calls.map(c => `${c.method} ${c.url}`), [`GET /api/conversations/${CHAT}/delegations/${CARD}/answer`]);
});
