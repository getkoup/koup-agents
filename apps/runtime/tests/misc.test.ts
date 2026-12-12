import { describe, expect, test } from 'bun:test';
import { signSession, verifySession } from '../src/api/http.ts';
import { buildPrompt } from '../src/prompt.ts';
import { normalizeTokens, parseHermesLine } from '../src/runner/hermes.ts';
import { dateInTz, scrub } from '../src/util.ts';

describe('session cookie', () => {
  const u = '00000000-0000-4000-8000-000000000001';
  test('round trip, tamper, expiry', () => {
    const c = signSession('secret', u, 1_000_000);
    expect(verifySession('secret', c, 1_000_500)).toBe(u);
    expect(verifySession('other', c, 1_000_500)).toBeNull();
    expect(verifySession('secret', c.slice(0, -2) + 'xx', 1_000_500)).toBeNull();
    expect(verifySession('secret', c, 1_000_000 + 8 * 24 * 3600 * 1000)).toBeNull();
    expect(verifySession('', c)).toBeNull();
  });
});

describe('hermes stream parsing', () => {
  test('known events', () => {
    expect(parseHermesLine('{"type":"system","subtype":"init","model":"m","session_id":"s1","timestamp":1}')).toMatchObject({ type: 'system', session_id: 's1' });
    expect(parseHermesLine('{"type":"text","text":"hi"}')).toEqual({ type: 'text', text: 'hi' });
    expect(parseHermesLine('{"type":"tool_use","name":"mcp__koup__report","input":{}}')).toMatchObject({ type: 'tool_use' });
    expect(parseHermesLine('{"type":"result","exit_code":0,"text":"x"}')).toMatchObject({ type: 'result' });
  });
  test('noise is ignored', () => {
    expect(parseHermesLine('session_id: abc')).toBeNull();
    expect(parseHermesLine('{"type":"weird"}')).toBeNull();
    expect(parseHermesLine('{bad json')).toBeNull();
  });
  test('tokens', () => {
    expect(normalizeTokens({ input: 3, output: 4 })).toEqual({ input: 3, output: 4, total: 7, cache_read: 0, cache_write: 0 });
    expect(normalizeTokens(undefined)).toBeNull();
  });
});

describe('prompt', () => {
  test('has the card header and never a token', () => {
    const p = buildPrompt({ id: 'c1', kind: 'question', origin: 'user', client_id: 'cl1', parent_card_id: null, input: { text: 'why did CPL jump?', data: { a: 1 } } },
      { clientName: 'Acme', clientOrdinal: 3, actingName: 'Ben (Media Buyer)', actingRole: 'media_buyer', dataAsOf: '2026-11-30' });
    expect(p).toContain('[KOUP CARD]');
    expect(p).toContain('client: Acme (#3, cl1)');
    expect(p).toContain('acting_as: Ben (Media Buyer) (media_buyer)');
    expect(p).toContain('parent_card: none');
    expect(p).toContain('why did CPL jump?');
    expect(p).not.toContain('kat_');
  });
  test('daily and no client', () => {
    const p = buildPrompt({ id: 'c2', kind: 'daily_run', origin: 'daily', client_id: null, input: { brief: 'Daily check' } },
      { clientName: null, clientOrdinal: null, actingName: 'System (07:00 run)', actingRole: 'system', dataAsOf: null });
    expect(p).toContain('client: none (resolve from the question)');
    expect(p).toContain('acting_as: System (07:00 run)\n');
  });
});

describe('util', () => {
  test('scrub hides tokens', () => {
    expect(scrub('x kat_' + 'A'.repeat(43) + ' y')).toBe('x kat_[redacted] y');
  });
  test('dateInTz', () => {
    expect(dateInTz('Asia/Kolkata', new Date('2026-12-12T20:00:00Z'))).toBe('2026-12-13');
    expect(dateInTz('UTC', new Date('2026-12-12T20:00:00Z'))).toBe('2026-12-12');
  });
});
