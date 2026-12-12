import { test, expect } from 'bun:test';
import { COOKIE, sse, type SseSink } from '../src/api/http.ts';

function connect(session: string) {
  const abort = new AbortController();
  const request = new Request('http://localhost/api/board/stream', {
    signal: abort.signal, headers: { cookie: COOKIE + '=' + session },
  });
  let cleaned = 0;
  let sender!: SseSink;
  const response = sse(request, sink => {
    sender = sink;
    return () => { cleaned++; };
  });
  return { response, sender, abort, cleanups: () => cleaned };
}

test('older tabs release HTTP slots for page loads without closing other sessions', async () => {
  const other = connect('other');
  const tabs = Array.from({ length: 6 }, () => connect('one'));
  try {
    expect(tabs.map(t => t.sender.closed())).toEqual([true, true, false, false, false, false]);
    expect(other.sender.closed()).toBe(false);
    const body = await tabs[0]!.response.text();
    expect(body).toContain('retry:');
    expect(tabs[0]!.cleanups()).toBe(1);
    tabs[0]!.abort.abort();
    expect(tabs[0]!.cleanups()).toBe(1);
    const current = tabs[5]!;
    current.sender.send(24, 'text.delta', { text: 'new' });
    current.abort.abort();
    expect(await current.response.text()).toContain('id: 24\nevent: text.delta');
  } finally {
    for (const t of [...tabs, other]) t.abort.abort();
  }
});

test('reader cancellation and disconnect release capacity exactly once', async () => {
  const tabs = Array.from({ length: 4 }, () => connect('two'));
  try {
    await tabs[1]!.response.body!.cancel();
    tabs[1]!.abort.abort();
    tabs[2]!.abort.abort();
    tabs.push(connect('two'), connect('two'));
    expect(tabs.map(t => t.sender.closed())).toEqual([false, true, true, false, false, false]);
    expect(tabs[1]!.cleanups()).toBe(1);
  } finally {
    for (const t of tabs) t.abort.abort();
  }
});

test('a disconnect before or during setup leaves no subscription behind', async () => {
  const signal = new AbortController();
  const request = new Request('http://localhost/api/board/stream', { signal: signal.signal });
  let setup = 0, cleaned = 0;
  const open = () => sse(request, async () => {
    setup++;
    await Promise.resolve();
    return () => { cleaned++; };
  });
  const first = open();
  signal.abort();
  const second = open();
  await Promise.all([first.text(), second.text()]);
  expect(setup).toBe(1);
  expect(cleaned).toBe(1);
});
