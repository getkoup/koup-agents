import { describe, expect, test } from 'bun:test';
import { signSession, verifySession } from '../src/api/http.ts';
import { stdinFor } from '../src/prompt/assemble.ts';
import { DAILY_REVIEW_STEPS } from '../src/daily.ts';
import { renderTurnContext } from '../src/prompt/turn-context.ts';
import { promptInput } from './prompt-input.ts';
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
  test('turn context has the card facts and stdin only the user text, never a token', () => {
    const input = promptInput({
      user: { name: 'Ben (Media Buyer)', role: 'media_buyer' },
      scope: { activeClientId: 'cl1', clients: [{ id: 'cl1', name: 'Acme', timezone: 'America/Denver' }] },
    });
    const card = { kind: 'question', brief: undefined, data: { a: 1 } };
    const l5 = renderTurnContext({ ...input, card }, { cardId: 'c1', origin: 'user', parentCardId: null, dataAsOf: '2026-11-30' });
    expect(l5).toContain('- card_id: c1, kind question, origin user.');
    expect(l5).toContain('- Active client: Acme (id cl1, timezone America/Denver).');
    expect(l5).toContain('- User: Ben (Media Buyer) (media_buyer).');
    expect(l5).toContain('- Data as of: 2026-11-30.');
    expect(l5).not.toContain('parent card');
    const stdin = stdinFor({ text: 'why did CPL jump?', data: { a: 1 } }, card);
    expect(stdin).toBe('why did CPL jump?\n\n{"a":1}');
    expect(l5 + stdin).not.toContain('kat_');
  });
  test('daily and no client', () => {
    const input = promptInput({ user: { name: 'System (07:00 run)', role: 'system' }, card: { kind: 'daily_run', brief: 'Daily check' } });
    const l5 = renderTurnContext(input, { cardId: 'c2', origin: 'daily', dataAsOf: null });
    expect(l5).toContain('- Active client: none selected. Ask which client if the request needs one.');
    expect(l5).toContain('- Acting as: System (07:00 run) (automated Koup job; no person is reading this live).');
    expect(l5).toContain('- Data as of: unknown.');
    expect(l5).not.toContain('<user_preferences>');
    expect(stdinFor({ brief: 'Daily check' }, input.card)).toBe('Daily check\n\n' + DAILY_REVIEW_STEPS);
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
