import { test } from 'node:test';
import { deepStrictEqual as equal, rejects } from 'node:assert/strict';
import { openStream } from './sse';
import { api, ApiRequestError } from './api';

// Transport unit tests, no browser or network.
function replace(target: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true });
  return () => {
    if (previous) Object.defineProperty(target, key, previous);
    else Reflect.deleteProperty(target, key);
  };
}

test('background pages release streams and catch up once, ignoring queued frames from replaced connections', async () => {
  let reloads = 0;
  const page = Object.assign(new EventTarget(), { hidden: true, location: { reload: () => reloads++ } });
  let identity: {user: {id:string}; viewingAs?: {id:string}} = { user: { id: 'A' } };
  const timers: (() => void)[] = [];
  const connections: Feed[] = [];
  class Feed extends EventTarget {
    static CLOSED = 2;
    closed = false;
    onopen?: () => void;
    onerror?: () => void;
    readyState = 0;
    constructor(readonly url: string) { super(); connections.push(this); }
    close() { this.closed = true; }
    emit(id: string) {
      this.dispatchEvent(Object.assign(new Event('text.delta'), { lastEventId: id, data: '{"type":"text.delta"}' }));
    }
  }
  const restore = [
    replace(globalThis, 'document', page), replace(globalThis, 'window', page), replace(globalThis, 'EventSource', Feed),
    replace(api, 'session', async () => identity),
    replace(globalThis, 'setTimeout', (fn: () => void) => timers.push(fn)),
  ];
  try {
    const seen: (string | null)[] = [];
    let refreshes = 0;
    const close = openStream(identity, '/test/stream', { after: 8 }, (_, id) => seen.push(id), undefined, () => refreshes++);
    equal(connections.length, 0);
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    page.dispatchEvent(new Event('pageshow'));
    await Promise.resolve();
    equal(connections.length, 1);
    const first = connections[0];
    equal(first.url.endsWith('/test/stream?after=8'), true);
    first.onopen?.();
    first.emit('9');
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    equal(first.closed, true);
    first.emit('10');
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    const next = connections[1];
    equal(next.url.endsWith('/test/stream?after=9'), true);
    next.onopen?.();
    next.emit('10');
    equal(seen, ['9', '10']);
    equal(refreshes, 2);
    // The server rotated a visible stream. Resume from the cursor and refresh
    // snapshots once even when no visibility event occurred.
    next.readyState = Feed.CLOSED;
    next.onerror?.();
    equal(next.closed, true);
    equal(timers.length, 1);
    timers.shift()?.();
    await Promise.resolve();
    const retry = connections[2];
    equal(retry.url.endsWith('/test/stream?after=10'), true);
    retry.onopen?.();
    retry.onopen?.();
    equal(refreshes, 3);
    page.dispatchEvent(new Event('pagehide'));
    equal(retry.closed, true);

    // A different account, or viewing the same person in read-only mode,
    // must get a new shell before any new data is requested.
    for (const scope of [{ user: { id: 'B' } }, { user: { id: 'A' }, viewingAs: { id: 'A' } }]) {
      identity = scope;
      page.dispatchEvent(new Event('pageshow'));
      await Promise.resolve();
      equal(connections.length, 3);
      equal(refreshes, 3);
    }
    equal(reloads, 2);
    identity = { user: { id: 'A' } };
    page.dispatchEvent(new Event('pageshow'));
    close();
    await Promise.resolve();
    equal(connections.length, 3);
  } finally { for (const undo of restore) undo(); }
});

test('a stalled session load reports a retryable timeout, without imposing a deadline on writes', async () => {
  const abort = new AbortController();
  const restore = [
    replace(AbortSignal, 'timeout', () => abort.signal),
    replace(globalThis, 'fetch', async (_: string, init: RequestInit) => {
      if (init.method === 'GET') {
        equal(init.signal, abort.signal);
        abort.abort();
        throw abort.signal.reason;
      }
      equal(init.signal, undefined);
      return new Response('{"ok":true}');
    }),
  ];
  try {
    await rejects(api.session(), (e: unknown) =>
      e instanceof ApiRequestError && e.code === 'network' && e.cause === abort.signal.reason && e.message.includes('too long'));
    equal(await api.signOut(), { ok: true });
  } finally { for (const undo of restore) undo(); }
});

function transport() {
  let reloads = 0;
  const session = { user: { id: 'A' }, livePort: 4410 };
  const page = Object.assign(new EventTarget(), { hidden: false, location: {
    hostname: 'localhost', protocol: 'http:', origin: 'http://localhost:4400', reload: () => reloads++,
  } });
  const sockets: Socket[] = [];
  const feeds: Feed[] = [];
  const timers = new Map<number, { run: () => void; wait: number }>();
  let nextId = 0;
  class Socket {
    closed = false;
    onclose?: () => void;
    onerror?: () => void;
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    constructor(readonly url: string) { sockets.push(this); }
    close() { this.closed = true; this.onclose?.(); }
    emit(id: string | null) {
      this.onmessage?.({ data: JSON.stringify({ id, event: 'text.delta', data: { type: 'text.delta' } }) });
    }
  }
  class Feed extends EventTarget {
    closed = false;
    constructor(readonly url: string, readonly opts: EventSourceInit) { super(); feeds.push(this); }
    close() { this.closed = true; }
  }
  const restore = [
    replace(globalThis, 'window', page), replace(globalThis, 'document', page),
    replace(globalThis, 'WebSocket', Socket), replace(globalThis, 'EventSource', Feed),
    replace(api, 'session', async () => session),
    replace(globalThis, 'setTimeout', (run: () => void, wait: number) => {
      timers.set(++nextId, { run, wait });
      return nextId;
    }),
    replace(globalThis, 'clearTimeout', (id: number) => timers.delete(id)),
  ];
  async function tick(wait: number) {
    equal(timers.size, 1);
    const [id, timer] = [...timers][0];
    equal(timer.wait, wait);
    timers.delete(id);
    timer.run();
    await Promise.resolve();
  }
  return { page, session, sockets, feeds, timers, tick, reloads: () => reloads, restore: () => restore.forEach(undo => undo()) };
}

test('visible local sockets replay only accepted ids, refresh snapshots once, recheck session and release old connections', async () => {
  const t = transport();
  const seen: (string | null)[] = [];
  let refreshed = 0;
  const close = openStream(t.session, '/conversations/c/stream', { after: 7 },
    (_, id) => seen.push(id), undefined, () => refreshed++);
  try {
    const first = t.sockets[0];
    equal(first.url, 'ws://localhost:4410/api/conversations/c/stream?after=7');
    first.onopen?.();
    first.emit('8');
    first.emit(null);
    first.onmessage?.({ data: 'invalid' });
    first.onmessage?.({ data: '{"id":"99","event":"other","data":{"type":"other"}}' });
    first.onerror?.();
    first.onclose?.();
    equal(first.closed, true);
    equal(refreshed, 0);
    t.session.livePort = 5410;
    await t.tick(1200);
    const next = t.sockets[1];
    equal(next.url, 'ws://localhost:5410/api/conversations/c/stream?after=8');
    first.emit('9');
    next.onopen?.();
    next.onopen?.();
    equal(refreshed, 1);
    next.emit('10');
    equal(seen, ['8', null, '10']);
    t.page.hidden = true;
    t.page.dispatchEvent(new Event('visibilitychange'));
    equal(next.closed, true);
    equal(t.timers.size, 0);
    t.page.hidden = false;
    t.page.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    const resumed = t.sockets[2];
    equal(resumed.url.endsWith('?after=10'), true);
    resumed.onopen?.();
    equal(refreshed, 2);
    resumed.onclose?.();
    const undo = replace(api, 'session', async () => ({ ...t.session, viewingAs: { id: 'A' } }));
    try { await t.tick(2400); } finally { undo(); }
    equal(t.reloads(), 1);
    equal(t.sockets.length, 3);
    equal(t.feeds.length, 0);
  } finally { close(); t.restore(); }
});

test('failed session rechecks back off to 30 seconds and blocked handshakes fall back to credentialed SSE', async () => {
  const t = transport();
  const close = openStream(t.session, '/client-groups/group/stream', { after: 'abc' }, () => {});
  try {
    t.sockets[0].onclose?.();
    const undo = replace(api, 'session', async () => { throw new Error('offline'); });
    try {
      for (const wait of [1200, 2400, 4800, 9600, 19200, 30000, 30000]) await t.tick(wait);
      equal(t.sockets.length, 1);
      equal(t.feeds.length, 0);
    } finally { undo(); }
    await t.tick(30000);
    t.sockets[1].onerror?.();
    await t.tick(30000);
    equal(t.feeds.length, 1);
    equal(t.feeds[0].url.endsWith('/client-groups/group/stream?after=abc'), true);
    equal(t.feeds[0].opts.withCredentials, true);
    close();
    equal(t.feeds[0].closed, true);
    equal(t.timers.size, 0);
  } finally { close(); t.restore(); }
});

test('mock, remote, HTTPS, invalid port and unsupported WebSocket sessions stay on SSE', () => {
  const t = transport();
  function check(port?: number) {
    const close = openStream({ user: t.session.user, livePort: port }, '/board/stream', {}, () => {});
    close();
  }
  try {
    check();
    check(65536);
    t.page.location.hostname = 'example.com';
    check(4410);
    t.page.location.hostname = 'localhost';
    t.page.location.protocol = 'https:';
    check(4410);
    t.page.location.protocol = 'http:';
    const undo = replace(globalThis, 'WebSocket', undefined);
    try { check(4410); } finally { undo(); }
    equal(t.sockets.length, 0);
    equal(t.feeds.length, 5);
  } finally { t.restore(); }
});

test('a socket that never opens gives way to the HTTP stream', async () => {
  const t = transport();
  const close = openStream(t.session, '/board/stream', {}, () => {});
  try {
    await t.tick(4500);
    await t.tick(1200);
    await t.tick(4500);
    await t.tick(2400);
    equal(t.sockets.map(s => s.closed), [true,true]);
    equal(t.feeds.length, 1);
  } finally { close(); t.restore(); }
});

test('the pending learning count on the board stream reaches the page over both transports', () => {
  const t = transport();
  const seen: unknown[] = [];
  try {
    const viaFeed = openStream({ user: t.session.user }, '/board/stream', {}, ev => seen.push(ev));
    t.feeds[0].dispatchEvent(Object.assign(new Event('learning.pending'), { lastEventId: '', data: '{"type":"learning.pending","pending":2}' }));
    viaFeed();
    const viaSocket = openStream(t.session, '/board/stream', {}, ev => seen.push(ev));
    t.sockets[0].onmessage?.({ data: JSON.stringify({ id: null, event: 'learning.pending', data: { type: 'learning.pending', pending: 3 } }) });
    viaSocket();
    equal(seen, [{ type: 'learning.pending', pending: 2 }, { type: 'learning.pending', pending: 3 }]);
  } finally { t.restore(); }
});
