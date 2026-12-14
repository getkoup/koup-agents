// Business rules (W5): resolution, versions, stale writes and the D4 access
// rules, through the real router and the real schema. Replaces the legacy
// reporting-rules, chat-workflows and calculation-rules tests: their access
// assertions are kept below for the routes that replace them.
import { expect, test } from 'bun:test';
import type { BusinessRule, RulesListResponse } from '@koup-agents/contracts';
import { rulesForPrompt } from '../src/rules.ts';
import { rulesHarness } from './rules-harness.ts';
import { changesSince, formatChanges } from '../../../scripts/intelligence-changes-since.ts';

const h = rulesHarness();
const { sql, call, owner, admin, member, legacyOwner, holder, outsider, client, second, hidden } = h;

const answer = (over: Record<string, unknown> = {}) => ({
  rule_key: 'test.collections_first', kind: 'answer', title: 'Collections first',
  applies_when: 'an answer shows collections and booking value', instruction: 'Show collections first.', ...over,
});
const save = (actor: string, body: Record<string, unknown>, status = 200) => call<{ rule: BusinessRule }>(actor, '/rules', status, 'POST', body);
const effective = async (clientId: string | null, agent = 'mother') =>
  (await rulesForPrompt(sql as never, clientId, agent)).filter(r => r.ruleKey.startsWith('test.') || r.ruleKey.startsWith('calc.'))
    .map(r => `${r.ruleKey}:${r.clientId ? 'client' : 'agency'}:v${r.version}`);

test('seeded agency defaults are present and reach Mira and the Analyst', async () => {
  const keys = (await rulesForPrompt(sql as never, null, 'account_analyst')).map(r => r.ruleKey);
  expect(keys).toEqual(['answer.bookings_count_all_created', 'answer.breakdown_columns', 'daily.marketing_thresholds', 'daily.sales_thresholds']);
  // 0026: bookings are counted as everything created in the period, cancelled ones included.
  const [created] = (await rulesForPrompt(sql as never, null, 'mother')).filter(r => r.ruleKey === 'answer.bookings_count_all_created');
  expect(created).toMatchObject({ kind: 'answer', clientId: null, version: 1, agents: ['mother', 'account_analyst'],
    appliesWhen: 'a count or breakdown of bookings, including by campaign, ad set or ad' });
  expect(created!.instruction).toContain('omit statuses so all are counted');
  expect(created!.instruction).toContain('Counts every booking created in the period, including ones cancelled later.');
  // reporting.separate_dm is off by default today, so nothing is seeded for it.
  expect(keys).not.toContain('reporting.separate_dm');
  expect(await rulesForPrompt(sql as never, null, 'meta_manager')).toEqual([]);
});

test('agency rule applies, client override wins, a retired client override switches it off for that client only', async () => {
  const agency = (await save(owner, answer())).rule;
  expect(agency).toMatchObject({ ruleKey: 'test.collections_first', clientId: null, version: 1, status: 'active', authorId: owner });
  expect(await effective(null)).toEqual(['test.collections_first:agency:v1']);
  expect(await effective(client)).toEqual(['test.collections_first:agency:v1']);

  const override = (await save(owner, answer({ client_id: client, instruction: 'Show booking value first.' }))).rule;
  expect(override).toMatchObject({ clientId: client, version: 1 });
  expect(await effective(client)).toEqual(['test.collections_first:client:v1']);
  expect(await effective(second)).toEqual(['test.collections_first:agency:v1']);

  const list = await call<RulesListResponse>(owner, `/rules?client_id=${client}`);
  const mine = list.rules.filter(r => r.ruleKey === 'test.collections_first');
  expect(mine.map(r => [r.clientId, r.effective, r.overriddenBy ?? null])).toEqual([[null, false, client], [client, true, null]]);

  const retired = (await call<{ rule: BusinessRule }>(owner, '/rules/test.collections_first/retire', 200, 'POST', { client_id: second })).rule;
  expect(retired).toMatchObject({ clientId: second, version: 1, status: 'retired', instruction: 'Show collections first.' });
  expect(await effective(second)).toEqual([]);
  expect(await effective(client)).toEqual(['test.collections_first:client:v1']);
  expect(await effective(null)).toEqual(['test.collections_first:agency:v1']);
  // The agents list limits who sees a rule.
  await save(owner, answer({ rule_key: 'test.mira_only', title: 'Mira only', agents: ['mother'] }));
  expect((await rulesForPrompt(sql as never, null, 'mother')).map(r => r.ruleKey)).toContain('test.mira_only');
  expect((await rulesForPrompt(sql as never, null, 'account_analyst')).map(r => r.ruleKey)).not.toContain('test.mira_only');
});

test('"Use the agency default again": an inherited client row drops the override and keeps its history', async () => {
  const key = 'test.inherit';
  const body = (over: Record<string, unknown> = {}) => answer({ rule_key: key, title: 'Inherit me', ...over });
  await save(owner, body());
  await save(admin, body({ client_id: client, instruction: 'Client way.' }));
  expect(await effective(client)).toContain(`${key}:client:v1`);

  // Access: the same writers as a client override. Members, other Admins' clients,
  // outsiders and hidden clients are refused; agency scope has nothing to inherit.
  for (const actor of [member, legacyOwner, holder]) await call(actor, `/rules/${key}/inherit`, 403, 'POST', { client_id: client });
  await call(admin, `/rules/${key}/inherit`, 404, 'POST', { client_id: second });
  await call(outsider, `/rules/${key}/inherit`, 404, 'POST', { client_id: client });
  await call(owner, `/rules/${key}/inherit`, 404, 'POST', { client_id: hidden });
  await call(owner, `/rules/${key}/inherit`, 400, 'POST', {});
  await call(owner, `/rules/${key}/inherit`, 404, 'POST', { client_id: second }); // second has no row of its own
  await call(admin, `/rules/${key}/inherit`, 409, 'POST', { client_id: client, base_version: 9 });

  const inherited = (await call<{ rule: BusinessRule }>(admin, `/rules/${key}/inherit`, 200, 'POST', { client_id: client, base_version: 1 })).rule;
  expect(inherited).toMatchObject({ clientId: client, version: 2, status: 'inherited', instruction: 'Client way.' });
  expect(await effective(client)).toContain(`${key}:agency:v1`);
  expect(await effective(client)).not.toContain(`${key}:client:v1`);
  const list = (await call<RulesListResponse>(owner, `/rules?client_id=${client}`)).rules.filter(r => r.ruleKey === key);
  expect(list.map(r => [r.clientId, r.status, r.effective, r.overriddenBy ?? null]))
    .toEqual([[null, 'active', true, null], [client, 'inherited', false, null]]);
  await call(admin, `/rules/${key}/inherit`, 400, 'POST', { client_id: client });

  // The override comes back by restore or by a new save on top of the inherited head.
  await call(admin, `/rules/${key}/restore`, 200, 'POST', { client_id: client, version: 1 });
  expect(await effective(client)).toContain(`${key}:client:v3`);
  // A switched-off client row can also go back to the agency default.
  await call(admin, `/rules/${key}/retire`, 200, 'POST', { client_id: client });
  expect((await effective(client)).filter(r => r.startsWith(key))).toEqual([]);
  await call(admin, `/rules/${key}/inherit`, 200, 'POST', { client_id: client });
  expect(await effective(client)).toContain(`${key}:agency:v1`);
  await save(admin, body({ client_id: client, base_version: 5, instruction: 'Client way again.' }));
  expect(await effective(client)).toContain(`${key}:client:v6`);
  const history = await call(admin, `/rules/${key}/history?client_id=${client}`);
  expect(history.revisions.map((r: BusinessRule) => r.status)).toEqual(['active', 'inherited', 'retired', 'active', 'inherited', 'active']);

  // A client-only rule has no agency row to fall back to.
  await save(admin, answer({ rule_key: 'test.client_only', client_id: client, title: 'Client only' }));
  expect(await call(admin, '/rules/test.client_only/inherit', 400, 'POST', { client_id: client }))
    .toEqual({ error: { code: 'invalid', message: 'There is no agency rule to fall back to. Turn it off here instead.' } });
  // Calculations: the Owner only.
  await save(owner, { rule_key: 'calc.inherit_cpl', kind: 'calculation', title: 'inherit cpl', applies_when: 'Only when the user names "inherit cpl"',
    params: { metric: 'cost_per_lead', sources: ['website'] } });
  await save(owner, { rule_key: 'calc.inherit_cpl', client_id: client, kind: 'calculation', title: 'inherit cpl',
    applies_when: 'Only when the user names "inherit cpl"', params: { metric: 'cost_per_lead', sources: ['form'] } });
  await call(admin, '/rules/calc.inherit_cpl/inherit', 403, 'POST', { client_id: client });
  await call(owner, '/rules/calc.inherit_cpl/inherit', 200, 'POST', { client_id: client });
  // Named calculations read effective_rules too: the client is back on the agency definition.
  expect(await sql`select calc_source, calc_version from app_private.calculation_effective(${client}::uuid) where calc_name='inherit cpl'`)
    .toEqual([{ calc_source: 'agency', calc_version: 1 }]);
  await call(owner, '/rules/calc.inherit_cpl/retire', 200, 'POST', {});
  // The database refuses an inherited agency row.
  expect(sql`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,instruction,status)
    values ('test.bad_inherit',1,'answer','Bad one','whenever','x','inherited')`).rejects.toThrow();
  const audits = await sql`select action from app.audit_log where target_id=${key} and action='rule_inherit'`;
  expect(audits).toHaveLength(2);
});

test('version history, restore as a new version, and a stale base_version returns 409 with the current version', async () => {
  const key = 'test.history';
  await save(owner, answer({ rule_key: key, instruction: 'One.' }));
  await save(owner, answer({ rule_key: key, base_version: 1, instruction: 'Two.' }));
  // Stale: both missing and outdated base versions are refused, nothing is written.
  expect(await call(owner, '/rules', 409, 'POST', answer({ rule_key: key, base_version: 1, instruction: 'Three.' })))
    .toEqual({ error: { code: 'conflict', message: 'This rule changed since you opened it.' }, currentVersion: 2 });
  expect(await call(owner, '/rules', 409, 'POST', answer({ rule_key: key, instruction: 'Three.' })))
    .toMatchObject({ error: { code: 'conflict' }, currentVersion: 2 });
  const restored = (await call<{ rule: BusinessRule }>(owner, `/rules/${key}/restore`, 200, 'POST', { version: 1 })).rule;
  expect(restored).toMatchObject({ version: 3, instruction: 'One.', restoredVersion: 1 });
  const history = await call(owner, `/rules/${key}/history`);
  expect(history.ruleKey).toBe(key);
  expect(history.clientId).toBeNull();
  expect(history.revisions.map((r: BusinessRule) => [r.version, r.instruction])).toEqual([[3, 'One.'], [2, 'Two.'], [1, 'One.']]);
  await call(owner, `/rules/${key}/restore`, 400, 'POST', { version: 3 });
  await call(owner, `/rules/${key}/restore`, 404, 'POST', { version: 9 });
  await call(owner, `/rules/${key}/retire`, 409, 'POST', { base_version: 2 });
  const audits = await sql`select action, target_id, outcome from app.audit_log where target_id=${key} order by id`;
  expect(audits.map(a => a.action)).toEqual(['rule_save', 'rule_save', 'rule_restore']);
});

test('calculation params are validated and the key follows the canonical name', async () => {
  const calc = { rule_key: 'calc.web_cpl', kind: 'calculation', title: 'web cpl', applies_when: 'Only when the user names "web cpl"',
    params: { metric: 'cost_per_lead', sources: ['website', 'form'] } };
  await save(owner, { ...calc, params: { metric: 'nope' } }, 400);
  await save(owner, { ...calc, params: { metric: 'spend', extra: 1 } }, 400);
  await save(owner, { ...calc, title: 'Web CPL' }, 400);
  await save(owner, { ...calc, rule_key: 'calc.other' }, 400);
  await save(owner, { ...answer(), rule_key: 'calc.note' }, 400);
  await save(owner, { ...answer({ rule_key: 'test.no_instruction' }), instruction: undefined }, 400);
  // The same key cannot change kind between scopes.
  await save(owner, answer({ rule_key: 'test.collections_first', client_id: second, kind: 'workflow' }), 400);
  const saved = (await save(owner, calc)).rule;
  expect(saved).toMatchObject({ ruleKey: 'calc.web_cpl', version: 1, params: { metric: 'cost_per_lead', sources: ['website', 'form'] } });
  expect(await effective(client)).toContain('calc.web_cpl:agency:v1');
  // The report reader sees the same name, source and version.
  const [rule] = await sql`select calc_name, calc_source, calc_version from app_private.calculation_effective(${client}::uuid)`;
  expect(rule).toEqual({ calc_name: 'web cpl', calc_source: 'agency', calc_version: 1 });
  // Preview is synthetic: fixed example values, no data read, nothing written.
  const before = await sql`select count(*)::int as n from app.business_rule_revision`;
  const { preview } = await call(owner, '/rules/preview', 200, 'POST',
    { client_id: client, params: { metric: 'spend' }, from: '2026-12-01', to: '2026-12-07', rule_key: 'calc.web_cpl' });
  expect(preview).toMatchObject({ synthetic: true, from: '2026-12-01', to: '2026-12-07',
    before: { effective: { source: 'agency', version: 1 } }, after: { result: { status: 'ready', value: 120 } } });
  expect(await sql`select count(*)::int as n from app.business_rule_revision`).toEqual(before);
  await call(owner, '/rules/preview', 400, 'POST', { client_id: client, params: { metric: 'nope' }, from: '2026-12-01', to: '2026-12-07' });
  await call(owner, '/rules/preview', 400, 'POST', { client_id: client, params: { metric: 'spend' }, from: '2026-12-08', to: '2026-12-07' });
});

test('D4: Owner for agency rules and every calculation; Owner or an Admin with that client for client answer and workflow rules', async () => {
  const flow = (over: Record<string, unknown> = {}) => answer({ rule_key: 'test.flow', kind: 'workflow', title: 'Weekly flow',
    applies_when: 'When the user asks: "weekly recap"', instruction: 'Run the weekly recap.', ...over });
  // Agency: Owner only. Admin, member, an Owner role without the kill switch and a kill-switch holder without the Owner role.
  for (const actor of [admin, member, legacyOwner, holder, outsider]) await save(actor, flow(), 403);
  // Client answer or workflow rules: the Owner, or an Admin with that client.
  const byAdmin = (await save(admin, flow({ client_id: client }))).rule;
  expect(byAdmin).toMatchObject({ clientId: client, authorId: admin, kind: 'workflow' });
  await save(admin, flow({ client_id: second }), 404);
  await save(outsider, flow({ client_id: client }), 404);
  for (const actor of [member, legacyOwner, holder]) await save(actor, flow({ client_id: client, base_version: 1 }), 403);
  await call(admin, '/rules/test.flow/retire', 200, 'POST', { client_id: client });
  await call(admin, '/rules/test.flow/restore', 200, 'POST', { client_id: client, version: 1 });
  await call(admin, '/rules/test.flow/retire', 403, 'POST', {});
  // Calculations: Owner only, in every scope, including preview.
  const calc = { rule_key: 'calc.spend', kind: 'calculation', title: 'spend', applies_when: 'Only when the user names "spend"',
    params: { metric: 'spend' }, client_id: client };
  await save(admin, calc, 403);
  await call(admin, '/rules/preview', 403, 'POST', { client_id: client, params: { metric: 'spend' }, from: '2026-12-01', to: '2026-12-01' });
  await call(admin, '/rules/calc.web_cpl/retire', 403, 'POST', { client_id: client });
  await save(owner, calc);
  // Unknown and unassigned clients are 404 for everyone, the Owner included.
  await save(owner, flow({ client_id: hidden }), 404);
  await save(owner, flow({ client_id: crypto.randomUUID() }), 404);
  await call(owner, '/rules/preview', 404, 'POST', { client_id: hidden, params: { metric: 'spend' }, from: '2026-12-01', to: '2026-12-01' });
  // Reads: the Owner and Admins only, and only their own clients.
  await call(admin, `/rules?client_id=${client}`);
  await call(admin, `/rules?client_id=${second}`, 404);
  await call(owner, `/rules?client_id=${hidden}`, 404);
  await call(owner, `/rules/test.flow/history?client_id=${hidden}`, 404);
  for (const actor of [member, legacyOwner, holder]) {
    await call(actor, '/rules', 403);
    await call(actor, '/rules/test.flow/history', 403);
  }
  // View as never reaches any rule route; signed-out requests are 401.
  const viewAs = await h.viewAs();
  for (const [path, method, body] of [['/rules', 'GET', undefined], ['/rules', 'POST', flow({ client_id: client })],
    ['/rules/test.flow/retire', 'POST', { client_id: client }], ['/rules/test.flow/inherit', 'POST', { client_id: client }], ['/rules/preview', 'POST', { client_id: client, params: { metric: 'spend' }, from: '2026-12-01', to: '2026-12-01' }]] as const) {
    expect((await h.handle(viewAs, path, method, body)).status).toBe(403);
    expect((await h.handle(null, path, method, body)).status).toBe(401);
  }
  await sql`delete from app.support_preview where owner_id=${owner}`;
  // Strict bodies.
  await save(owner, { ...flow(), extra: true }, 400);
  await save(owner, { ...flow(), rule_key: 'Bad Key' }, 400);
});

test('rule storage stays out of reach of the MCP role', async () => {
  const [p] = await sql`select has_table_privilege('koup_ai_runtime','app.business_rule_revision','select') as s,
    has_table_privilege('koup_ai_runtime','app.business_rule_revision','insert') as i`;
  expect(p).toEqual({ s: false, i: false });
});

test('the changes-since script lists only revisions and proposals after the timestamp, read-only', async () => {
  const [{ now }] = await sql`select clock_timestamp() as now`;
  const since = new Date(now).toISOString();
  expect(await sql.begin(tx => changesSince(tx as never, since))).toEqual([]);
  await call(owner, '/rules', 200, 'POST', { rule_key: 'answer.after_cutover', kind: 'answer', title: 'After cutover',
    applies_when: 'When testing the script', instruction: 'Say so.' });
  const changes = await sql.begin(tx => changesSince(tx as never, since));
  expect(changes).toEqual([expect.objectContaining({ table: 'business_rule_revision', key: 'answer.after_cutover', client_id: null,
    version: 1, status: 'active', title: 'After cutover', author_id: owner })]);
  expect(formatChanges(changes)).toContain('business_rule_revision  answer.after_cutover  agency  v1  active  "After cutover"');
  // Everything seeded by 0021/0022 is older than the timestamp.
  expect((await sql.begin(tx => changesSince(tx as never, '2000-01-01T00:00:00Z'))).length).toBeGreaterThan(16);
});
