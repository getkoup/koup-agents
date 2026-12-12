// Spec section 11 scenarios that need no UI. Run against a runtime started with KOUP_RUNNER=fake (or real).
// Usage: bun apps/runtime/scripts/acceptance.ts [scenario...]
const BASE = process.env.KOUP_RUNTIME_URL ?? 'http://127.0.0.1:4410';
const U = { owner: '1', ops: '2', am: '3', buyer: '4', creative: '5', sales: '6' } as const;
const uid = (n: string) => `00000000-0000-4000-8000-00000000000${n}`;

class Client {
  cookie = '';
  constructor(readonly who: keyof typeof U) {}
  async init() {
    const r = await fetch(`${BASE}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: uid(U[this.who]) }) });
    this.cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
    return this;
  }
  async req(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await fetch(`${BASE}/api${path}`, { method, headers: { cookie: this.cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text();
    return { status: r.status, json: t ? JSON.parse(t) : null };
  }
}
let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) fails++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | false>, ms = 20000): Promise<T | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); }
  return null;
}

const want = new Set(process.argv.slice(2));
const run = (n: string) => want.size === 0 || want.has(n);

const sam = await new Client('sales').init();
const omar = await new Client('ops').init();
const asha = await new Client('am').init();
const maya = await new Client('owner').init();
const ben = await new Client('buyer').init();
const all = (await omar.req('GET', '/clients')).json.clients as { id: string; name: string; ordinal: number }[];
const mine = new Set(((await sam.req('GET', '/clients')).json.clients as { id: string }[]).map((c) => c.id));
const denied = all.find((c) => !mine.has(c.id))!;
const allowed = all.find((c) => mine.has(c.id))!;

if (run('3')) {
  console.log('--- 3 access denied');
  const before = (await omar.req('GET', '/cards?limit=500')).json.cards.length;
  const conv = (await sam.req('POST', '/conversations', {})).json;
  const m1 = await sam.req('POST', `/conversations/${conv.id}/messages`, { content: `how is ${denied.name} doing?`, clientId: denied.id });
  ok(m1.status === 200 && m1.json.assistantMessage?.content === 'No client by that name in your accounts.', `denied client -> exact reply (${m1.status})`);
  const m2 = await sam.req('POST', `/conversations/${conv.id}/messages`, { content: 'how is Zzyzx Imaginary Plumbing doing?', clientId: uid('9').replace(/0$/, '9') });
  ok(m2.status === 200 && m2.json.assistantMessage?.content === 'No client by that name in your accounts.', `made-up client -> same reply (${m2.status})`);
  const m3 = await sam.req('POST', `/conversations/${conv.id}/messages`, { content: 'pause ads', agentId: 'meta_manager', clientId: allowed.id });
  ok(m3.status === 200 && /Sales Manager|admin/i.test(m3.json.assistantMessage?.content ?? ''), `meta direct refused: ${m3.json?.assistantMessage?.content?.slice(0, 80)}`);
  const agents = (await sam.req('GET', '/agents')).json.agents as { id: string; myLevel: number }[];
  ok((agents.find((a) => a.id === 'meta_manager')?.myLevel ?? 9) === 0, 'meta myLevel 0 for Sam');
  const after = (await omar.req('GET', '/cards?limit=500')).json.cards.length;
  ok(after === before, `no cards created (${before} -> ${after})`);
  const audit = (await omar.req('GET', '/audit?limit=50')).json.entries as { action: string }[];
  ok(audit.some((a) => a.action === 'access_denied'), 'audit has access_denied');
}

if (run('2')) {
  console.log('--- 2 question parallel to daily run');
  const c = all[0]!;
  const dr = await omar.req('POST', '/daily-runs', { clientIds: [c.id] });
  ok(dr.status === 200 || dr.status === 201, `daily run created (${dr.status})`);
  const conv = (await omar.req('POST', '/conversations', {})).json;
  const q = await omar.req('POST', `/conversations/${conv.id}/messages`, { content: `why did ${c.name}'s CPL jump?`, clientId: c.id });
  ok(q.status === 202, `question accepted (${q.status})`);
  const done = await until(async () => { const r = await omar.req('GET', `/conversations/${conv.id}`); return r.json.messages.some((m: any) => m.role === 'assistant') ? r.json : null; }, 30000);
  ok(!!done, 'assistant message arrived');
  const cards = (await omar.req('GET', `/cards?clientId=${c.id}&limit=100`)).json.cards as any[];
  console.log(cards.map((x) => `${x.kind}/${x.agentId}/${x.status}`).join('  '));
}

if (run('kill')) {
  console.log('--- kill switch');
  const ban = await asha.req('POST', '/settings/kill-switch', { enabled: true, reason: 'x' });
  ok(ban.status === 403, `non-holder 403 (${ban.status})`);
  const on = await maya.req('POST', '/settings/kill-switch', { enabled: true, reason: 'acceptance' });
  ok(on.status === 200, `kill on (${on.status})`);
  const conv = (await ben.req('POST', '/conversations', {})).json;
  const m = await ben.req('POST', `/conversations/${conv.id}/messages`, { content: 'hi' });
  ok(m.status === 423, `message blocked 423 (${m.status})`);
  const off = await maya.req('POST', '/settings/kill-switch', { enabled: false });
  ok(off.status === 200, 'kill off');
}
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
