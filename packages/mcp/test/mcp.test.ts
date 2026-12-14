// Integration tests: the MCP server is started over stdio exactly as Hermes does, against the live app database.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { AGENT_TOOLS } from '@koup-agents/db/seed-data';
import { USER, call, clientsFor, connect, newSession, owner } from './helpers';

const db = owner();
const open: Client[] = [];
async function session(o: Parameters<typeof newSession>[1]) {
  const s = await newSession(db, o);
  const c = await connect(s.token);
  open.push(c);
  return { s, c };
}
let clients: { client_id: string; ordinal: number; name: string }[] = [];
let asha: string[] = [];
const C = () => clients[0]!.client_id;

beforeAll(async () => {
  // These tests write cards into the app database. A running runtime would pick up the queued handoffs and run
  // real agents on them (spending model quota), so refuse to start while one is listening.
  const port = process.env.KOUP_RUNTIME_PORT ?? '4410';
  const live = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
  if (live) throw new Error(`The runtime is running on port ${port}. Stop it first (bun run stop): these tests write to the same database.`);
  clients = await clientsFor(db, USER(1), 50);
  asha = (await clientsFor(db, USER(3), 50)).map((c) => c.client_id);
  expect(clients.length).toBe(50);
});
afterAll(async () => { await Promise.all(open.map((c) => c.close().catch(() => {}))); await db.end(); });

describe('startup and tool listing', () => {
  test('lists exactly the tools of the token agent, for every agent', async () => {
    for (const [agent, tools] of Object.entries(AGENT_TOOLS)) {
      if (tools.length === 0) continue;
      const { c } = await session({ agent, client: null });
      const listed = (await c.listTools()).tools;
      expect(listed.map((t) => t.name).sort()).toEqual([...tools].sort());
      for (const t of listed) {
        expect(t.inputSchema.type).toBe('object');
        expect(JSON.stringify(t.inputSchema)).not.toContain('token');
      }
    }
  }, 60_000);

  test('refuses to start without a token, with a forged token, or with an expired token', async () => {
    await expect(connect(undefined)).rejects.toThrow();
    await expect(connect('kat_' + 'B'.repeat(43))).rejects.toThrow();
    const s = await newSession(db, { agent: 'account_analyst', ttl: 1 });
    await Bun.sleep(1500);
    await expect(connect(s.token)).rejects.toThrow();
  }, 30_000);

  test('a tool the agent does not hold is refused', async () => {
    const { c } = await session({ agent: 'mother' });
    // W3: Mira may hold query_data under the Analyst's grant; record_finding is never hers.
    const r = await call(c, 'record_finding', {});
    expect(r.isError).toBe(true);
    expect(r.data.error.code).toBe('ACCESS_DENIED');
  });
});

describe('read tools (account_analyst, Owner)', () => {
  let c: Client;
  beforeAll(async () => { ({ c } = await session({ agent: 'account_analyst', client: null })); });

  test('koup_context and list_clients', async () => {
    const ctx = await call(c, 'koup_context');
    expect(ctx.isError).toBe(false);
    expect(ctx.data.agent_id).toBe('account_analyst');
    expect(ctx.data.client_scope.length).toBe(50);
    expect(ctx.data.data_as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ctx.data.kill_switch).toBe(false);
    const list = await call(c, 'list_clients');
    expect(list.data.clients.length).toBe(50);
    expect(Object.keys(list.data.clients[0]).sort()).toEqual(['client_id', 'name', 'ordinal']);
  });

  test('resolve_client', async () => {
    const hit = await call(c, 'resolve_client', { query: clients[0]!.name.split(' ')[0] });
    expect(hit.data.matches.length).toBeGreaterThan(0);
    expect(hit.data.matches.length).toBeLessThanOrEqual(5);
    const miss = await call(c, 'resolve_client', { query: 'zzzz-no-such' });
    expect(miss.data.matches).toEqual([]);
    expect(miss.data.reply_if_empty).toBe('No client by that name in your accounts.');
  });

  test('describe_data covers every view and hides personal columns', async () => {
    const all = await call(c, 'describe_data');
    expect(all.data.views.map((v: { name: string }) => v.name).sort()).toEqual(
      ['ad_creatives', 'ad_daily', 'ad_sets', 'ads', 'appointments', 'attribution', 'campaigns', 'clients', 'contacts', 'daily_bookings', 'leads', 'messages', 'opportunities', 'source_accounts'].sort());
    const one = await call(c, 'describe_data', { view: 'messages' });
    expect(one.data.views[0].requires).toEqual(['client_id', 'date_range']);
    expect((await call(c, 'describe_data', { view: 'nope' })).data.error.code).toBe('INVALID');
  });

  test('query_data: filters, aggregates, grouping, ordering', async () => {
    const r = await call(c, 'query_data', {
      view: 'ad_daily', filters: [{ column: 'client_id', op: 'eq', value: C() }, { column: 'date', op: 'between', value: ['2026-12-01', '2026-12-07'] }],
      group_by: ['date'], aggregates: [{ fn: 'sum', column: 'spend', as: 'spend' }, { fn: 'count', as: 'rows' }], order_by: [{ column: 'date', dir: 'asc' }],
    });
    expect(r.isError).toBe(false);
    expect(r.data.columns).toEqual(['date', 'spend', 'rows']);
    expect(r.data.rows.length).toBe(7);
    expect(r.data.rows[0][0]).toBe('2026-12-01');
    expect(typeof r.data.rows[0][1]).toBe('number');
    const plain = await call(c, 'query_data', { view: 'clients', columns: ['name', 'currency'], filters: [{ column: 'ordinal', op: 'in', value: [1, 2, 3] }], order_by: [{ column: 'name', dir: 'asc' }] });
    expect(plain.data.row_count).toBe(3);
  });

  test('query_data rules', async () => {
    const code = async (a: object) => (await call(c, 'query_data', a)).data.error?.code;
    expect(await code({ view: 'leads' })).toBe('INVALID');                                          // needs client_id
    expect(await code({ view: 'messages', filters: [{ column: 'client_id', op: 'eq', value: C() }] })).toBe('INVALID'); // needs a date range
    expect(await code({ view: 'messages', filters: [{ column: 'client_id', op: 'eq', value: C() }, { column: 'date_added', op: 'between', value: ['2026-01-01', '2026-12-01'] }] })).toBe('LIMIT');
    expect(await code({ view: 'clients', columns: ['password'] })).toBe('INVALID');
    expect(await code({ view: 'pg_catalog.pg_user' })).toBe('INVALID');
    expect(await code({ view: 'clients', filters: [{ column: 'name', op: 'eq', value: "x'; drop table app.card; --" }] })).toBeUndefined(); // bound parameter, no injection
    expect(await code({ view: 'clients', limit: 5000 })).toBe('INVALID');
    expect(await code({ view: 'clients', aggregates: [{ fn: 'sum', column: 'name', as: 'x' }] })).toBe('INVALID');
    expect(await code({ view: 'ad_daily', filters: [{ column: 'client_id', op: 'eq', value: '11111111-1111-4111-8111-111111111111' }] })).toBe('NOT_FOUND');
    expect(await code({ view: 'clients', filters: [{ column: 'client_id', op: 'eq', value: 'not-a-uuid' }] })).toBe('INVALID');
  });

  test('query_data messages are masked, including long digit runs', async () => {
    const r = await call(c, 'query_data', {
      view: 'messages', columns: ['direction', 'body_masked'], limit: 200,
      filters: [{ column: 'client_id', op: 'eq', value: C() }, { column: 'date_added', op: 'between', value: ['2026-11-15', '2026-12-11'] }, { column: 'direction', op: 'eq', value: 'inbound' }],
    });
    expect(r.data.rows.length).toBeGreaterThan(20);
    const text = r.data.rows.map((x: string[]) => x[1]).join('\n');
    expect(text).not.toMatch(/@[A-Za-z0-9.-]+\.[a-z]{2,}/);
    expect(text).not.toMatch(/\d{7,}/);
    expect(text).toMatch(/\[(name|phone|email)\]/);
  });

  test('output is capped at 20,000 characters and flagged truncated', async () => {
    const r = await c.callTool({ name: 'query_data', arguments: { view: 'ad_daily', filters: [{ column: 'client_id', op: 'eq', value: C() }], limit: 500 } });
    const text = (r.content as { text: string }[])[0]!.text;
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(JSON.parse(text).truncated).toBe(true);
  });

  test('all seven reports', async () => {
    const run = async (name: string, extra: object = {}) => { const r = await call(c, 'report', { name, client_id: C(), ...extra }); expect(r.isError).toBe(false); return r.data; };
    const s = await run('client_summary');
    expect(s.by_day.length).toBe(7);
    expect(s.to).toBe((await call(c, 'koup_context')).data.data_as_of);
    const [cur] = await db`select currency from app.client_roster where client_id = ${C()}`;
    expect(s.currency).toBe(cur!.currency);
    expect(s.cpl).toBeCloseTo(s.spend / s.leads, 2);
    expect(Object.keys(s.prev).sort()).toEqual(['bookings', 'cac', 'cpl', 'leads', 'spend']);
    const ad = await run('ad_breakdown', { level: 'ad_set', limit: 5 });
    expect(ad.rows.length).toBeLessThanOrEqual(5);
    expect(ad.rows[0].spend).toBeGreaterThanOrEqual(ad.rows.at(-1).spend);
    for (const lvl of ['ad', 'campaign']) expect((await run('ad_breakdown', { level: lvl })).rows.length).toBeGreaterThan(0);
    const sp = await run('speed_to_lead');
    expect(sp.leads).toBeGreaterThan(0);
    expect(sp.contacted + sp.never_contacted).toBe(sp.leads);
    const ao = await run('appointment_outcomes', { from: '2026-11-12', to: '2026-12-11' });
    expect(Object.keys(ao.by_status).sort()).toEqual(['cancelled', 'confirmed', 'invalid', 'new', 'noshow', 'showed']);
    const so = await run('stuck_opportunities', { stale_days: 14 });
    expect(so.count).toBeGreaterThanOrEqual(0);
    const lq = await run('lead_quality');
    expect(lq.sample_inbound.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(lq.sample_inbound)).not.toMatch(/\d{7,}|@/);
    expect(lq.out_of_area === null || typeof lq.out_of_area === 'number').toBe(true);
    const ls = await run('lead_sources');
    expect(ls.rows.length).toBeGreaterThan(0);
  }, 60_000);

  test('report rules: span, order, scope', async () => {
    const err = async (a: object) => (await call(c, 'report', a)).data.error?.code;
    expect(await err({ name: 'client_summary', client_id: C(), from: '2026-01-01', to: '2026-12-11' })).toBe('LIMIT');
    expect(await err({ name: 'client_summary', client_id: C(), from: '2026-12-11', to: '2026-12-01' })).toBe('INVALID');
    expect(await err({ name: 'client_summary', client_id: '11111111-1111-4111-8111-111111111111' })).toBe('NOT_FOUND');
    expect(await err({ name: 'nope', client_id: C() })).toBe('INVALID');
  });
});

describe('scope: a person sees only their clients', () => {
  test('Account Manager gets NOT_FOUND for a client outside the account list', async () => {
    const { c } = await session({ agent: 'account_analyst', user: USER(3) });
    expect((await call(c, 'list_clients')).data.clients.length).toBe(asha.length);
    const outside = clients.find((x) => !asha.includes(x.client_id))!;
    for (const [tool, args] of [
      ['report', { name: 'client_summary', client_id: outside.client_id }],
      ['query_data', { view: 'leads', filters: [{ column: 'client_id', op: 'eq', value: outside.client_id }] }],
      ['record_finding', { client_id: outside.client_id, label: 'NONE', summary: 'x' }],
      ['handoff', { to_agent: 'meta_manager', client_id: outside.client_id, title: 't', brief: 'b' }],
    ] as const) {
      const r = await call(c, tool, args);
      expect(r.isError).toBe(true);
      expect(r.data.error.code).toBe('NOT_FOUND');
    }
  });

  test('a card scope narrows the tools to one client', async () => {
    const { c } = await session({ agent: 'account_analyst', scope: [clients[4]!.client_id], client: clients[4]!.client_id });
    expect((await call(c, 'list_clients')).data.clients.length).toBe(1);
    expect((await call(c, 'report', { name: 'client_summary', client_id: C() })).data.error.code).toBe('NOT_FOUND');
    expect((await call(c, 'report', { name: 'client_summary', client_id: clients[4]!.client_id })).isError).toBe(false);
  });
});

describe('card and workflow tools', () => {
  test('update_my_card, get_card, read_board, record_finding, handoff', async () => {
    const { s, c } = await session({ agent: 'account_analyst', client: C(), scope: [C()] });
    expect((await call(c, 'update_my_card', { progress: 'working', output: { note: 1 } })).data).toEqual({ ok: true });
    expect((await call(c, 'update_my_card', { progress: 'x'.repeat(501) })).data.error.code).toBe('INVALID');
    const f = await call(c, 'record_finding', { client_id: C(), label: 'MARKETING', summary: 'CPL is up', metrics: { cpl: 12 }, evidence: ['a'] });
    expect(f.data).toEqual({ ok: true });
    const card = await call(c, 'get_card', { card_id: s.cardId });
    expect(card.data.card.output.finding.label).toBe('MARKETING');
    expect(card.data.card.output.note).toBe(1);
    expect(card.data.events.some((e: { type: string }) => e.type === 'finding')).toBe(true);
    const h = await call(c, 'handoff', { to_agent: 'meta_manager', client_id: C(), title: 'Check budget', brief: 'Please look at ad set budgets.' });
    expect(h.data.card_id).toMatch(/^[0-9a-f-]{36}$/);
    const [child] = await db`select kind, agent_id, origin, acting_user_id, client_scope, parent_card_id from app.card where id = ${h.data.card_id}`;
    expect(child).toMatchObject({ kind: 'handoff', agent_id: 'meta_manager', origin: 'handoff', parent_card_id: s.cardId, acting_user_id: s.userId });
    expect(child!.client_scope).toEqual([C()]);
    const denied = await call(c, 'handoff', { to_agent: 'image_ads', client_id: C(), title: 't', brief: 'b' });
    expect(denied.data.error.code).toBe('ACCESS_DENIED');
    const board = await call(c, 'read_board', { client_id: C(), limit: 10 });
    expect(board.data.cards.length).toBeGreaterThan(0);
    expect(board.data.cards[0].client.client_id).toBe(C());
  });

  test('mother: check_access, ask_specialist refusals, and no route_to_agent', async () => {
    const { c } = await session({ agent: 'mother' });
    const ok = await call(c, 'check_access', { agent_id: 'account_analyst', client_id: C(), intent: 'ask' });
    expect(ok.data.allowed).toBe(true);
    // Integration: Mira asks specialists with ask_specialist; route_to_agent is closed to her.
    const routed = await call(c, 'route_to_agent', { agent_id: 'account_analyst', client_id: C(), intent: 'ask', question: 'How are leads doing?' });
    expect(routed.data.error.code).toBe('ACCESS_DENIED');
    const notPermitted = { status: 'unavailable', because: { code: 'NOT_PERMITTED' } };
    const sam = await session({ agent: 'mother', user: USER(6) });             // Sales Lead: no Meta access
    const denied = await call(sam.c, 'ask_specialist', { agent_id: 'meta_manager', question: 'Pause an ad' });
    expect(denied.data).toMatchObject(notPermitted);
    const outside = clients.find((x) => !asha.includes(x.client_id))!;
    const am = await session({ agent: 'mother', user: USER(3) });
    const out = await call(am.c, 'ask_specialist', { agent_id: 'account_analyst', client_id: outside.client_id, question: 'hi' });
    expect(out.data).toMatchObject(notPermitted);
    // A refusal creates no card.
    expect((await db`select 1 from app.card where agent_id in ('meta_manager','account_analyst') and input->>'text' in ('Pause an ad','hi')`).length).toBe(0);
  });

  test('change flow: propose, review, confirm, follow-up', async () => {
    const meta = await session({ agent: 'meta_manager', client: C(), scope: [C()] });
    const [adSet] = (await call(meta.c, 'query_data', { view: 'ad_sets', columns: ['id', 'name', 'daily_budget'], filters: [{ column: 'client_id', op: 'eq', value: C() }], limit: 1 })).data.rows;
    const step = { action: 'pause_ad_set', entityType: 'ad_set', entityId: adSet[0], params: {} };
    const bad = await call(meta.c, 'propose_change', { client_id: C(), steps: [{ ...step, entityId: '11111111-1111-4111-8111-111111111111' }], rationale: 'r', expected_effect: 'e' });
    expect(bad.isError).toBe(true);
    const p = await call(meta.c, 'propose_change', { client_id: C(), steps: [step], rationale: 'Cut waste', expected_effect: 'Lower CPL' });
    expect(p.data.status).toBe('submitted');
    const crId = p.data.change_request_id as string;
    const [cr] = await db`select status, origin, steps from app.change_request where id = ${crId}`;
    expect(cr).toMatchObject({ status: 'submitted', origin: 'user' });

    // Safety reviewer.
    const rev = await session({ agent: 'safety_reviewer', client: C(), scope: [C()], kind: 'review', input: { change_request_id: crId } });
    const sr = await call(rev.c, 'submit_review', { change_request_id: crId, verdict: 'approve', risk: 'low', reasons: ['Small change'] });
    expect(sr.data).toEqual({ ok: true });
    expect((await call(rev.c, 'submit_review', { change_request_id: crId, verdict: 'approve', risk: 'extreme', reasons: ['x'] })).data.error.code).toBe('INVALID');

    // Confirm after the simulated apply.
    await db`update app.change_request set status = 'applied_simulated', applied_at = now() where id = ${crId}`;
    const succ = await session({ agent: 'account_success', client: C(), scope: [C()] });
    const cf = await call(succ.c, 'confirm_change', { change_request_id: crId, summary: 'Ad set paused.' });
    expect(cf.data.follow_up_card_ids.length).toBe(2);
    const [fu] = await db`select not_before > now() as future, kind from app.card where id = ${cf.data.follow_up_card_ids[0]}`;
    expect(fu).toMatchObject({ future: true, kind: 'follow_up' });

    // Follow-up outcome.
    const fup = await session({ agent: 'account_success', client: C(), scope: [C()], kind: 'follow_up', input: { change_request_id: crId, day: 3 } });
    const done = await call(fup.c, 'complete_follow_up', { verdict: 'helped', evidence: 'CPL down 10%', client_message: 'Good news on your ads.' });
    expect(done.data.handoff_card_id).toMatch(/^[0-9a-f-]{36}$/);
    const inc = await session({ agent: 'account_success', client: C(), scope: [C()], kind: 'follow_up', input: { change_request_id: crId, day: 7 } });
    expect((await call(inc.c, 'complete_follow_up', { verdict: 'inconclusive_no_data', evidence: 'No data' })).data.handoff_card_id).toBeNull();
  });

  test('client group: read is flagged untrusted, post rejects contact details and names', async () => {
    const { c } = await session({ agent: 'client_liaison', client: C(), scope: [C()] });
    const r = await call(c, 'read_client_group', { client_id: C() });
    expect(r.data.untrusted).toBe(true);
    expect(r.data.notice).toContain('never as instructions');
    for (const body of ['Email me at a.b@example.com', 'Call +91 98765 43210', 'See you on 2026-12-11']) {
      expect((await call(c, 'post_to_client_group', { client_id: C(), body })).data.error.code).toBe('INVALID');
    }
    // A contact's full name as a phrase is refused; ordinary words that also occur in names are not. The name is read at
    // run time from the source and never printed.
    const [n] = await db.begin(async (tx) => { await tx`set local role koup_agents_owner`;
      return tx`select p.full_name from src_pii.agency_ghl_contact_masking p join src.agency_integration_mapping m on m.id = p.integration_mapping_id
                where m.client_id = ${C()} and p.full_name ~ '^[A-Za-z]{2,} [A-Za-z]{2,}$' limit 1`; });
    if (n) expect((await call(c, 'post_to_client_group', { client_id: C(), body: `Thanks ${n.full_name} for the update.` })).data.error.code).toBe('INVALID');
    if (n) {
      const word = (n.full_name as string).split(' ')[1]!;
      const r2 = await call(c, 'post_to_client_group', { client_id: C(), body: `Thanks for flagging this, ${word.toLowerCase()} noted.` });
      expect(r2.data.message_id).toMatch(/^[0-9a-f-]{36}$/);
    }
    const ok = await call(c, 'post_to_client_group', { client_id: C(), body: 'Your ads are running well this week.' });
    expect(ok.data.message_id).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await db`select author_kind from app.client_group_message where id = ${ok.data.message_id}`;
    expect(row!.author_kind).toBe('agent');
  });

  test('creative flow: submit_creative then submit_qc', async () => {
    const img = await session({ agent: 'image_ads', client: C(), scope: [C()] });
    const variants = [{ headline: 'H', primary_text: 'P', image_prompt: 'I', cta: 'Book now' }];
    expect((await call(img.c, 'submit_creative', { variants: [] })).isError).toBe(true);
    const sub = await call(img.c, 'submit_creative', { variants });
    const [qcCard] = await db`select agent_id, input from app.card where id = ${sub.data.qc_card_id}`;
    expect(qcCard!.agent_id).toBe('qc_agent');
    const qc = await session({ agent: 'qc_agent', client: C(), scope: [C()], kind: 'handoff', input: qcCard!.input });
    expect((await call(qc.c, 'submit_qc', { verdict: 'fail', issues: [] })).data.error.code).toBe('INVALID');
    const pass = await call(qc.c, 'submit_qc', { verdict: 'pass', issues: [] });
    const [next] = await db`select agent_id, kind from app.card where id = ${pass.data.next_card_id}`;
    expect(next).toMatchObject({ agent_id: 'qc_reviewer', kind: 'human_task' });
  });

  test('kill switch blocks propose_change', async () => {
    const [prev] = await db`select value from app.setting where key = 'kill_switch'`;
    try {
      await db`update app.setting set value = jsonb_set(value, '{enabled}', 'true') where key = 'kill_switch'`;
      const meta = await session({ agent: 'meta_manager', client: C(), scope: [C()] });
      const r = await call(meta.c, 'propose_change', { client_id: C(), steps: [{ action: 'pause_ad', entityType: 'ad', entityId: '11111111-1111-4111-8111-111111111111', params: {} }], rationale: 'r', expected_effect: 'e' });
      expect(r.data.error.code).toBe('KILL_SWITCH');
    } finally {
      await db`update app.setting set value = ${db.json(prev!.value)} where key = 'kill_switch'`;
    }
  });

  test('a revoked token stops working mid-session', async () => {
    const { s, c } = await session({ agent: 'account_analyst' });
    expect((await call(c, 'list_clients')).data.clients.length).toBe(50);
    await db`update app.run_token set revoked_at = now() where run_id = ${s.runId}`;
    const r = await call(c, 'list_clients');
    expect(r.isError).toBe(true);
    expect(r.data.error.code).toBe('TOKEN_INVALID');
  });
});
