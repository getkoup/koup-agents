import { describe, expect, test } from 'bun:test';
import { DAILY_REVIEW_STEPS } from '../src/daily.ts';
import { buildSystemPrompt } from '../src/prompt/assemble.ts';
import { promptInput } from './prompt-input.ts';
import { reportFixture } from './report-fixture.ts';

// Synthetic, offline checks of what each card's model receives (build plan 3.3, W4).
// The old chat wording ("For a daily analysis …") left the prompt: the Analyst's
// behaviour is its seeded prompt (0020), domain facts move to knowledge (W5), and
// the daily job keeps its fixed review steps in code (plan row 45).
const { q } = reportFixture();
const daily = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
const system = { name: 'System (07:00 run)', role: 'system' };
const analyst = { agent: { id: 'account_analyst', name: 'Account Analyst' }, role: 'specialist' as const };

describe('daily analysis', () => {
  test('a daily_run card gets its brief and the fixed review steps on stdin, and the Analyst ticket rules in L2', async () => {
    const brief = 'Daily check for 2026-12-12 (data as of 2026-12-11).';
    const built = await buildSystemPrompt(q, {
      ...promptInput({ ...analyst, user: system, card: { kind: 'daily_run', brief } }),
      input: { brief }, turn: { cardId: 'c1', origin: 'daily', dataAsOf: '2026-12-11' },
    });
    expect(built.stdin).toBe(brief + '\n\n' + DAILY_REVIEW_STEPS);
    expect(DAILY_REVIEW_STEPS).toContain('record_finding');
    expect(DAILY_REVIEW_STEPS).toContain('Do not hand off on NONE or DATA_GAP.');
    expect(built.text).toContain('Tickets (daily_run and handoff cards)');
    expect(built.text).toContain('- Acting as: System (07:00 run) (automated Koup job; no person is reading this live).');
    expect(built.text).not.toContain('\n<user_preferences>\n'); // L0 names the tag; no block for system work
  });

  test('a chat question carries only the user text on stdin, never the daily procedure', async () => {
    for (const agent of [analyst, { agent: { id: 'mother', name: 'Mother' }, role: 'coordinator' as const }]) {
      const built = await buildSystemPrompt(q, { ...promptInput(agent), input: { text: daily }, turn: { cardId: 'c2', origin: 'user' } });
      expect(built.stdin).toBe(daily);
      expect(built.text).not.toContain('Daily review steps:');
    }
  });

  test('Mira sees the specialists she may ask with what each does', async () => {
    const built = await buildSystemPrompt(q, {
      ...promptInput({ agent: { id: 'mother', name: 'Mother' }, role: 'coordinator',
        specialists: [{ id: 'account_analyst', name: 'Account Analyst', purpose: 'Audits a client: bookings, leads, CPL and CAC.' }] }),
      input: { text: daily },
    });
    expect(built.text).toContain('Specialists available to you are listed under "This turn"');
    expect(built.text).toContain('  - account_analyst (Account Analyst): Audits a client: bookings, leads, CPL and CAC.');
  });

  test('report-only access: the turn lists exactly the tools this run may call', async () => {
    const built = await buildSystemPrompt(q, { ...promptInput({ ...analyst, tools: ['report'] }), input: { text: daily } });
    expect(built.text).toContain('- Tools you may call: report.');
    expect(built.text).not.toMatch(/Tools you may call: [^\n]*query_data/);
  });

  test('scheduled tickets and other specialists are unaffected', async () => {
    const ticket = await buildSystemPrompt(q, {
      ...promptInput({ agent: { id: 'mother', name: 'Mother' }, role: 'coordinator', user: system, card: { kind: 'ticket' } }),
      input: { text: 'Daily check 2026-12-12 for Mango.' },
    });
    expect(ticket.stdin).toBe('Daily check 2026-12-12 for Mango.');
    const meta = await buildSystemPrompt(q, { ...promptInput({ agent: { id: 'meta_manager', name: 'Meta Manager' } }), input: { text: daily } });
    expect(meta.text).toContain('You are the Meta Manager.');
    expect(meta.text).not.toContain('Tickets (daily_run and handoff cards)');
    expect(meta.stdin).toBe(daily);
  });
});
