import { describe, expect, test } from 'bun:test';
import { KOUP_CORE } from '@koup-agents/contracts';
import { buildSystemPrompt, KNOWLEDGE_POINTER } from '../src/prompt/assemble.ts';
import { renderTurnContext } from '../src/prompt/turn-context.ts';
import { promptInput } from './prompt-input.ts';
import { reportFixture } from './report-fixture.ts';

// W4: the provenance wording of prompt.ts:114-125 moved to locked knowledge
// entries (plan 7.5 K1, K7, K8; seeded by W5). What the prompt still guarantees:
// the evidence rule in the fixed core, the knowledge pointer in L4, and the
// access-checked report references in L5 only when there are some.
const { q } = reportFixture();
const refs = [{ reportNumber: 1, name: 'booking_counts', client_id: 'c1', from: '2026-12-09', to: '2026-12-11', timezone: 'UTC' }];

describe('answer provenance', () => {
  test('every run carries the evidence core rule and the knowledge pointer', async () => {
    for (const agent of [{ id: 'mother', name: 'Mother' }, { id: 'account_analyst', name: 'Account Analyst' }]) {
      const { text } = await buildSystemPrompt(q, { ...promptInput({ agent }), input: { text: 'How sure are you?' } });
      expect(text.startsWith(KOUP_CORE)).toBe(true);
      expect(text).toContain('Never invent, estimate or fill in a figure, name, date or source.');
      expect(text).toContain(KNOWLEDGE_POINTER);
    }
  });

  test('report references appear only when the turn has authorized ones', () => {
    const withRefs = renderTurnContext(promptInput(), { cardId: 'q1', origin: 'user', recentReports: refs });
    expect(withRefs).toContain('- Recent authorized report references (context only): ' + JSON.stringify(refs));
    for (const turn of [{}, { recentReports: [] }]) {
      expect(renderTurnContext(promptInput(), { cardId: 'q1', origin: 'user', ...turn })).not.toContain('Recent authorized report references');
    }
  });

  test('references are bounded: whole entries are dropped, never cut mid-JSON', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...refs[0], reportNumber: i }));
    const line = renderTurnContext(promptInput(), { cardId: 'q1', origin: 'user', recentReports: many })
      .split('\n').find(l => l.startsWith('- Recent authorized report references'))!;
    const parsed = JSON.parse(line.slice(line.indexOf(': ') + 2));
    expect(parsed.length).toBeGreaterThan(0);
    expect(parsed.length).toBeLessThan(40);
    expect(parsed[0].reportNumber).toBe(0);
  });
});
