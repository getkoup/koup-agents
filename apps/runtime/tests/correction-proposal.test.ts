import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOL_SPECS } from '../../../packages/mcp/src/schemas';
import { renderTurnContext } from '../src/prompt/turn-context';
import { promptInput } from './prompt-input';

// W6 replaced the "For next time:" answer line (parsed by the deleted
// src/correction-proposal.ts) with the propose_learning tool: a correction
// becomes a structured, pending learning proposal that an Owner decides
// (learning.test.ts). These tests pin what replaced the parser.
const LESSON = 'Start with the largest change and finish with one action.';

describe('the "For next time:" parser is gone', () => {
  test('no runtime source asks for, or reads, a "For next time:" line', () => {
    const src = join(import.meta.dir, '../src');
    const files = (readdirSync(src, { recursive: true }) as string[]).filter(f => /\.ts$/.test(f));
    expect(files).not.toContain('correction-proposal.ts');
    for (const f of files) expect(readFileSync(join(src, f), 'utf8'), f).not.toMatch(/For next time/i);
  });

  test('propose_learning takes structured args, never free answer text', () => {
    const schema = TOOL_SPECS.propose_learning.schema;
    const args = { target: 'knowledge', action: 'create', payload: { title: 'Qualified lead', body: LESSON, kind: 'definition' }, reason: 'User correction' };
    expect(schema.safeParse(args).success).toBe(true);
    expect(schema.safeParse({ ...args, text: 'For next time: ' + LESSON }).success).toBe(false);
    expect(schema.safeParse({ ...args, target: 'persona' }).success).toBe(false);
    expect(schema.safeParse({ ...args, payload: 'For next time: ' + LESSON }).success).toBe(false);
    expect(schema.safeParse({ ...args, reason: 'no' }).success).toBe(false);
    expect(TOOL_SPECS.propose_learning.description).toContain('Nothing is saved until an Owner approves it');
  });
});

// W4 removed the "For next time:" prompt fragment (it moves to W6 as propose_learning). The turn context
// now names the correction, from card input correctionOf, and nothing else asks for a lesson line.
const LINE = "If the correction states a reusable preference, fact or rule, call propose_learning; for a one-off fix, don't.";

describe('turn context names a correction only on a correction card', () => {
  test('Mira and the Analyst get the propose_learning line for the answer being corrected', () => {
    const answer = crypto.randomUUID();
    for (const [id, role] of [['mother', 'coordinator'], ['account_analyst', 'specialist']] as const) {
      const l5 = renderTurnContext(promptInput({ agent: { id, name: id }, role }), {
        cardId: crypto.randomUUID(), origin: 'user', correctionOf: answer,
        correction: { preference: LESSON, revise: { question: 'How did bookings change?', reports: [] } },
      });
      expect(l5).toContain(`The user is correcting your answer ${answer}. ${LINE}`);
      expect(l5).toContain('Requested correction: ' + LESSON);
      expect(l5).not.toContain('For next time');
    }
  });

  test('never on ordinary answers or a historical chat preference', () => {
    for (const turn of [{}, { chatPreference: LESSON }]) {
      const l5 = renderTurnContext(promptInput(), { cardId: crypto.randomUUID(), origin: 'user', ...turn });
      expect(l5).not.toContain('correcting your answer');
      expect(l5).not.toContain('propose_learning');
      expect(l5).not.toContain('For next time');
    }
  });
});
