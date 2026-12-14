import { afterEach, expect, mock, test } from 'bun:test';
import * as realDb from '../src/db';

// The MCP server's pool has two connections (db.ts, max: 2), and postgres.js makes a transaction wait for a free
// connection. This replaces the pool with a two-slot fake that behaves the same way, then sends two ask_specialist
// calls at once through the server's call path (tools.callTool), as Hermes does with parallel tool calls.

type Fake = { slots: number; waiting: (() => void)[]; held: number; maxHeld: number; started: Set<string> };
// Snapshot the real module first: mock.module rebinds realDb's live bindings, and other test files in this process
// share the mock, so every call outside these tests must reach the real functions.
const real = { ...realDb };
let fake: Fake | null = null;
const FAKE_TX = Symbol('fake tx');

async function fakeWithToken<T>(fn: (tx: realDb.Tx) => Promise<T>): Promise<T> {
  const f = fake;
  if (!f) return real.withToken(fn);
  if (f.held >= f.slots) await new Promise<void>(resolve => f.waiting.push(resolve));
  f.held++;
  f.maxHeld = Math.max(f.maxHeld, f.held);
  try {
    // A real transaction runs its first statement after the connection is taken; yield like the network would.
    await Bun.sleep(1);
    return await fn({ [FAKE_TX]: true } as never);
  } finally {
    f.held--;
    f.waiting.shift()?.();
  }
}

let cards = 0;
async function fakeCallFn(tx: realDb.Tx, name: string, args: unknown): Promise<unknown> {
  const f = fake;
  if (!f || !(tx as never as Record<symbol, unknown>)[FAKE_TX]) return real.callFn(tx, name, args);
  const a = args as { card_id?: string; question?: string };
  if (name === 'ask_specialist_start') {
    const id = `card-${++cards}`;
    f.started.add(id);
    return { status: 'started', card_id: id, agent_name: 'Analyst' };
  }
  if (name === 'ask_specialist_poll') {
    // The child is answered as soon as its card is committed (the dispatcher runs in another process).
    return f.started.has(a.card_id!) ? { status: 'answered', answer: `answer ${a.card_id}`, evidence: [] } : { status: 'running' };
  }
  if (name === 'record_client_read' || name === 'check_tool') return null;
  throw new Error(`unexpected ${name}`);
}

mock.module('../src/db', () => ({ ...real, withToken: fakeWithToken, callFn: fakeCallFn }));
const { callTool } = await import('../src/tools');

afterEach(() => { fake = null; });

test('two ask_specialist calls at once finish on a two-connection pool', async () => {
  fake = { slots: 2, waiting: [], held: 0, maxHeld: 0, started: new Set() };
  const ask = (q: string) => callTool('ask_specialist', { agent_id: 'account_analyst', question: q, wait_seconds: 5 });
  const both = Promise.all([ask('Why did prospecting drop?'), ask('Why did retargeting hold?')]);
  const outcome = await Promise.race([both, Bun.sleep(3000).then(() => 'deadlocked' as const)]);
  expect(outcome).not.toBe('deadlocked');
  expect((outcome as { status: string }[]).map(r => r.status)).toEqual(['answered', 'answered']);
  expect(fake.maxHeld).toBeLessThanOrEqual(2);
});

test('an ask holds no connection while it waits, so other tool calls still get one', async () => {
  fake = { slots: 1, waiting: [], held: 0, maxHeld: 0, started: new Set() };
  const outcome = await Promise.race([
    callTool('ask_specialist', { agent_id: 'account_analyst', question: 'Why?', wait_seconds: 5 }),
    Bun.sleep(3000).then(() => 'deadlocked' as const)]);
  expect(outcome).toMatchObject({ status: 'answered' });
});
