// Change-proposal chain with the fake runner, against the real DB. In-process runtime on port 4411.
// Fake agents call the same SQL functions the MCP server wraps (app_mcp.*) using the run token.
import postgres from 'postgres';
import { loadConfig } from '../src/config.ts';
import { createApp } from '../src/app.ts';
import { db } from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';
import { withActingUser } from '@koup-agents/db';

const cfg = { ...loadConfig(), port: 4411, runnerKind: 'fake' as const };
const mcp = postgres(process.env.KOUP_MCP_DATABASE_URL!, { max: 2 });
const call = async (token: string, fn: string, args: unknown) => {
  return mcp.begin(async (tx) => {
    await tx`select set_config('app.run_token', ${token}, true)`;
    const [r] = await tx.unsafe(`select app_mcp.${fn}($1) as r`, [tx.json(args as never)] as never);
    return r!.r as any;
  });
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };

const OPS = '00000000-0000-4000-8000-000000000002';
const ASHA = '00000000-0000-4000-8000-000000000003';
const q = db();
// Find a client with two ad sets that have budgets.
let pick: { clientId: string; a: any; b: any; ad: any } | null = null;
for (const c of await q`select client_id from app.client_roster order by ordinal`) {
  const got = await withActingUser(OPS, [c.client_id], async (tx) => {
    const sets = await tx`select id, name, daily_budget, status from koup_data.ad_sets where client_id = ${c.client_id} and daily_budget is not null and daily_budget > 0 order by daily_budget desc limit 2`;
    const ads = await tx`select id, name, status from koup_data.ads where client_id = ${c.client_id} and status = 'ACTIVE' limit 1`;
    return { sets, ads };
  });
  if (got.sets.length === 2 && got.ads.length === 1) { pick = { clientId: c.client_id, a: got.sets[0], b: got.sets[1], ad: got.ads[0] }; break; }
}
if (!pick) { console.log('no suitable client in fixture'); process.exit(2); }
console.log(`client ${pick.clientId}; ad set A ${pick.a.daily_budget}, B ${pick.b.daily_budget}`);

let proposal: any = null;
let bigBudget = false;
const runner = new FakeRunner((input) => {
  const kind = /kind: (\w+)/.exec(input.prompt)?.[1];
  const profile = input.profile;
  const text = 'done';
  return {
    text,
    effect: async () => {
      if (kind === 'daily_run') return;
      if (kind === 'question' && profile === 'koup-meta') {
        const steps = bigBudget
          ? [{ action: 'set_daily_budget', entityType: 'ad_set', entityId: pick!.a.id, params: { newDailyBudget: Number(pick!.a.daily_budget) * 3 } }]
          : [{ action: 'pause_ad', entityType: 'ad', entityId: pick!.ad.id, params: {} }];
        proposal = await call(input.token, 'propose_change', { client_id: pick!.clientId, steps, rationale: 'acceptance test', expected_effect: 'less waste' });
      }
      if (kind === 'review') {
        const id = /change_request_id[":\s]+([0-9a-f-]{36})/.exec(input.prompt)?.[1];
        await call(input.token, 'submit_review', { change_request_id: id, verdict: 'approve', risk: 'low', reasons: ['looks fine'] });
      }
      if (kind === 'handoff' || (profile === 'koup-success')) {
        const id = /([0-9a-f]{8}-[0-9a-f-]{27})/.exec(input.prompt.split('---')[1] ?? '')?.[1];
        if (id) await call(input.token, 'confirm_change', { change_request_id: id, summary: 'applied as asked' }).catch((e) => console.log('confirm err', e.message));
      }
    },
  };
});
const app = createApp(cfg, runner);
const server = Bun.serve({ hostname: '127.0.0.1', port: 4411, fetch: (r, s) => app.handle(r, s as never) });
app.dispatcher.start();

async function newCard(brief: string): Promise<string> {
  const [{ id }] = await q`insert into app.card (kind, status, agent_id, client_id, title, input, origin, acting_user_id, client_scope, interactive, priority, max_attempts, created_by_user_id)
    values ('question', 'queued', 'meta_manager', ${pick!.clientId}, ${brief}, ${q.json({ text: brief } as never)}, 'user', ${OPS}, array[${pick!.clientId}]::uuid[], true, 0, 1, ${OPS}) returning id`;
  return id;
}
async function waitCr(pred: (s: string) => boolean, ms = 30000): Promise<any> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [cr] = await q`select id, status, needs_human, simulated_requests from app.change_request where id = ${proposal?.change_request_id ?? null}`;
    if (cr && pred(cr.status)) return cr;
    await sleep(400);
  }
  return null;
}

console.log('--- small change: auto path');
await newCard('pause the worst ad');
let cr = await waitCr((s) => ['applied_simulated', 'confirmed', 'blocked', 'awaiting_approval'].includes(s));
ok(cr?.status === 'applied_simulated' || cr?.status === 'confirmed', `small change reached ${cr?.status}`);
ok(Array.isArray(cr?.simulated_requests) && cr.simulated_requests.length > 0, 'simulated Meta requests stored');
cr = await waitCr((s) => s === 'confirmed', 30000);
ok(cr?.status === 'confirmed', `confirmed by success agent (${cr?.status})`);
const fu = await q`select not_before from app.card where kind = 'follow_up' and input ->> 'change_request_id' = ${proposal?.change_request_id ?? ''} order by not_before`;
ok(fu.length === 2, `2 follow-up cards (${fu.length})`);

console.log('--- big change: approval');
bigBudget = true; proposal = null;
await newCard('triple the budget on ad set A');
cr = await waitCr((s) => ['awaiting_approval', 'applied_simulated', 'blocked'].includes(s), 40000);
ok(cr?.status === 'awaiting_approval', `big change waits (${cr?.status})`);
const [ap] = await q`select id, required_power from app.approval where change_request_id = ${proposal.change_request_id}`;
console.log('approval', ap?.required_power);

// Approve through the HTTP handler as Asha, then Omar.
async function session(userId: string) {
  const r = await app.handle(new Request('http://x/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }), { requestIP: () => ({ address: '127.0.0.1' }) } as never);
  return (r.headers.get('set-cookie') ?? '').split(';')[0]!;
}
const post = async (cookie: string, path: string, body: unknown) => {
  const r = await app.handle(new Request(`http://x/api${path}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { requestIP: () => ({ address: '127.0.0.1' }) } as never);
  return { status: r.status, json: await r.json().catch(() => null) as any };
};
const ashaC = await session(ASHA);
const a1 = await post(ashaC, `/approvals/${ap.id}/approve`, {});
ok(a1.status === 403, `Asha cannot approve all-power (${a1.status})`);
const omarC = await session(OPS);
const a2 = await post(omarC, `/approvals/${ap.id}/approve`, { note: 'ok' });
ok(a2.status === 200 && a2.json?.decidedByName, `Omar approves (${a2.status})`);
cr = await waitCr((s) => ['applied_simulated', 'confirmed'].includes(s), 20000);
ok(!!cr, `applied after approval (${cr?.status})`);

console.log('--- kill switch blocks apply');
const mayaC = await session('00000000-0000-4000-8000-000000000001');
bigBudget = false; proposal = null;
await q`update app.setting set value = jsonb_set(value, '{enabled}', 'true') where key = 'kill_switch'`;
const blocked = await post(omarC, `/approvals/${ap.id}/approve`, {});
ok(blocked.status === 423 || blocked.status === 409, `approve under kill switch (${blocked.status})`);
await q`update app.setting set value = jsonb_set(value, '{enabled}', 'false') where key = 'kill_switch'`;
void mayaC;

await app.dispatcher.stop(); server.stop(); await mcp.end();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
