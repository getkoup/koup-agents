import { describe, expect, test } from 'bun:test';
import { KOUP_CORE } from '@koup-agents/contracts';
import { buildSystemPrompt, KNOWLEDGE_POINTER } from '../src/prompt/assemble.ts';
import { renderTurnContext } from '../src/prompt/turn-context.ts';
import { promptInput } from './prompt-input.ts';
import { reportFixture } from './report-fixture.ts';

// W4: the provenance wording of prompt.ts:114-125 moved to locked knowledge
// entries (plan 7.5 K1, K7, K8; seeded by W5). What the prompt still guarantees:
// the evidence rule in the fixed core and the knowledge pointer in L4. Earlier
// answers and their evidence arrive through W2's access-checked context pack.
const { q } = reportFixture();

describe('answer provenance', () => {
  test('every run carries the evidence core rule and the knowledge pointer', async () => {
    for (const agent of [{ id: 'mother', name: 'Mother' }, { id: 'account_analyst', name: 'Account Analyst' }]) {
      const { text } = await buildSystemPrompt(q, { ...promptInput({ agent }), input: { text: 'How sure are you?' } });
      expect(text.startsWith(KOUP_CORE)).toBe(true);
      expect(text).toContain('Never invent, estimate or fill in a figure, name, date or source.');
      expect(text).toContain(KNOWLEDGE_POINTER);
    }
  });

  // W2: earlier report references reach a run only through the access-checked
  // context pack (followups.test.ts), never as an L5 line.
  test('the turn context carries no report references', () => {
    expect(renderTurnContext(promptInput(), { cardId: 'q1', origin: 'user' })).not.toContain('report references');
  });

});
