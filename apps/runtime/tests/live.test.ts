import { expect, spyOn, test } from 'bun:test';
import { createApp } from '../src/app.ts';
import { guardSubscription, COOKIE, signSession, type SseSink } from '../src/api/http.ts';
import { LiveStream, liveSockets } from '../src/api/live.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';

const origin = 'http://127.0.0.1:4400';
const userId = '00000000-0000-4000-8000-000000000001';
const conversation = '00000000-0000-4000-8000-000000000002';
const owner = '00000000-0000-4000-8000-000000000003';
const client = '00000000-0000-4000-8000-000000000004';
const path = '/api/conversations/' + conversation + '/stream?after=7';

// The real router and stream producers, with only the SQL boundary replaced.
function fixture() {
  const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
  const cookie = COOKIE + '=' + signSession(cfg.sessionSecret, userId);
  const query = async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = parts.join('?');
    if (sql.includes('select * from app.app_user') && args[0] === userId) return [{ id: userId, role: 'member', active: true }];
    if (sql.includes('select * from app.app_user') && args[0] === owner) return [{ id: owner, active: true, can_kill_switch: true }];
    if (sql.includes('app_private.agent_level') && args[0] === userId) return [{ level: 1, readable: true }];
    if (sql.includes('from app.user_client_access') && args[0] === userId) return [{ client_id: client }];
    if (sql.includes('from app.conversation where') && args[0] === conversation && args[1] === userId) return [{ id: conversation }];
    if (sql.includes('from app.run_event') && args[0] === conversation && args[1] === 7 && args[2] === userId) {
      return [{ seq: 8, type: 'text.delta', data: { type: 'text.delta', text: 'ok' } }];
    }
    return [];
  };
  const mock = spyOn(database, 'db').mockReturnValue(Object.assign(query, { json: String }) as unknown as database.Sql);
  return { app: createApp(cfg, new FakeRunner()), cookie, restore: () => mock.mockRestore() };
}

test('only authenticated, authorized, local read streams with an exact allowed origin can upgrade', async () => {
  const { app, cookie, restore } = fixture();
  let upgrades = 0;
  const server = { requestIP: () => null, timeout() {}, upgrade() { upgrades++; return false; } };
  const request = async (pathname: string, headers: Record<string, string>, method = 'GET') =>
    (await app.handle(new Request('http://localhost' + pathname, { method, headers: { upgrade: 'websocket', ...headers } }), server))?.status;
  try {
    expect(await request(path, { cookie })).toBe(403);
    expect(await request(path, { cookie, origin: origin + '.example.com' })).toBe(403);
    expect(await request(path, { origin })).toBe(401);
    expect(await request(path, { origin, cookie: COOKIE + '=bad' })).toBe(401);
    expect(await request('/api/session', { origin, cookie })).toBe(403);
    expect(await request('/api/session', { origin, cookie }, 'POST')).toBe(403);
    expect(await request(path.replace(conversation, userId), { origin, cookie })).toBe(404);
    expect(await request('/api/client-groups/' + userId + '/stream', { origin, cookie })).toBe(404);
    const ownerCookie = COOKIE + '=' + signSession(app.cfg.sessionSecret, owner);
    expect(await request('/api/client-groups/' + client + '/stream', { origin, cookie: ownerCookie })).toBe(403);
    app.cfg.host = '0.0.0.0';
    expect(await request(path, { origin, cookie })).toBe(403);
    expect(upgrades).toBe(0);
    app.cfg.host = '127.0.0.1';
    expect(await request(path, { origin, cookie })).toBe(400);
    expect(upgrades).toBe(1);
    // A viewer uses the target's access on all three routes. The fake server
    // declines the final handshake, so no producers can run during these checks.
    const viewing = COOKIE + '=' + signSession(app.cfg.sessionSecret, owner + ':' + userId);
    for (const route of [path, '/api/board/stream', '/api/client-groups/' + client + '/stream']) {
      expect(await request(route, { origin, cookie: viewing })).toBe(400);
    }
    expect(upgrades).toBe(4);
  } finally { restore(); }
});

test('session reads and sign-in advertise only the local runtime port, and HTTP still streams SSE', async () => {
  const { app, cookie, restore } = fixture();
  const server = { requestIP: () => null, timeout() {} };
  const session = async (method: string) => {
    const res = await app.handle(new Request('http://localhost/api/session', {
      method, headers: { cookie }, body: method === 'POST' ? JSON.stringify({ userId }) : undefined,
    }), server);
    expect(res.status).toBe(200);
    return (await res.json() as { livePort?: number }).livePort;
  };
  try {
    app.cfg.port = 5410;
    expect(await session('GET')).toBe(5410);
    expect(await session('POST')).toBe(5410);
    app.cfg.host = '0.0.0.0';
    expect(await session('GET')).toBeUndefined();
    expect(await session('POST')).toBeUndefined();
    const res = await app.handle(new Request('http://localhost' + path, { headers: { cookie } }), server);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    await res.body!.cancel();
  } finally { restore(); }
});

test('eight local sockets replay the same cursor without rotating, and reject client messages', async () => {
  const { app, cookie, restore } = fixture();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, websocket: liveSockets, fetch: app.handle });
  const sockets: WebSocket[] = [];
  try {
    const frames = await Promise.all(Array.from({ length: 8 }, () => new Promise<unknown>((resolve, reject) => {
      const ws = new WebSocket('ws://127.0.0.1:' + server.port + path, { headers: { origin, cookie } });
      sockets.push(ws);
      ws.onmessage = e => resolve(JSON.parse(String(e.data)));
      ws.onerror = () => reject(new Error('Upgrade failed'));
      ws.onclose = () => reject(new Error('Closed before replay'));
    })));
    for (const frame of frames) expect(frame).toEqual({ id: '8', event: 'text.delta', data: { type: 'text.delta', text: 'ok' } });
    expect(server.pendingWebSockets).toBe(8);
    const first = sockets[0]!;
    const closed = new Promise<number>(resolve => { first.onclose = e => resolve(e.code); });
    first.send('write');
    expect(await closed).toBe(1008);
  } finally {
    await Promise.all(sockets.map(ws => new Promise<void>(resolve => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.onclose = () => resolve();
      ws.close();
    })));
    // Bun 1.3.14 counts a server-initiated policy close as pending even
    // after both close handlers run. Stop listening without awaiting that counter.
    void server.stop(true);
    restore();
  }
});

test('dropped frames force replay, and close during async setup cleans up exactly once', async () => {
  let sink!: SseSink;
  let cleanups = 0;
  const codes: number[] = [];
  const stream = new LiveStream(async s => {
    sink = s;
    await Promise.resolve();
    return () => { cleanups++; };
  });
  const results = [-1, 0];
  const opening = stream.start(() => results.shift()!, code => codes.push(code));
  sink.send(1, 'text.delta', {});
  expect(sink.closed()).toBe(false);
  sink.send(2, 'text.delta', {});
  expect(sink.closed()).toBe(true);
  stream.stop();
  await opening;
  expect(codes).toEqual([1013]);
  expect(cleanups).toBe(1);
  const broken = new LiveStream(async () => { throw new Error('setup failed'); });
  await broken.start(() => 1, code => codes.push(code));
  expect(codes).toEqual([1013, 1011]);
});

test('streams stop and release subscriptions on expiry or loss of viewer privileges', async () => {
  for (const expired of [true,false]) {
    let cleared = 0;
    let closed = 0;
    const setup = guardSubscription(() => () => { cleared++; }, Date.now() + (expired ? 20 : 5000), async () => expired, 5);
    const stream = new LiveStream(setup);
    const code = await new Promise<number>(resolve => {
      void stream.start(() => 1, reason => { closed++; resolve(reason); });
    });
    expect(code).toBe(1008);
    expect(stream.closed).toBe(true);
    expect(cleared).toBe(1);
    expect(closed).toBe(1);
  }
});
