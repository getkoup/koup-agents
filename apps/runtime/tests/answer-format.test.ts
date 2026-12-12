import { describe, expect, test } from 'bun:test';
import { buildPrompt, type PromptCtx } from '../src/prompt.ts';

const ctx: PromptCtx = {
  actingName: 'Member', actingRole: 'account_manager', clientName: null, clientOrdinal: null, dataAsOf: null,
};
const question = { id: 'q1', kind: 'question', origin: 'user', agent_id: 'mother', input: { text: 'Structure the data' } };

describe('chat answer format', () => {
  test('personal chat keeps routing and preferences alongside follow-up guidance', () => {
    const prompt = buildPrompt(question, { ...ctx, persona: { name: 'Sam', style: 'brief', instructions: 'Use CSV' } });
    expect(prompt).toContain('delegate to account_analyst');
    expect(prompt).toContain('Use CSV');
    expect(prompt).toContain('requested output format');
    expect(prompt).toContain('reformat the previous results');
    expect(prompt).toContain('explicitly asks for a schema');
    expect(prompt.endsWith('---\nStructure the data')).toBe(true);
  });

  test('specialist chat gets a standalone pipe table example even without a persona', () => {
    const prompt = buildPrompt({ ...question, agent_id: 'account_analyst' }, { ...ctx, specialist: 'Analyst' });
    expect(prompt).not.toContain('personal coordinator');
    expect(prompt).toContain('GitHub Flavored Markdown pipe table');
    expect(prompt).toContain('Total row when valid');
    expect(prompt).toContain('Fictional example');
    expect(prompt).toContain([
      '', '', '| Date | Shipping (USD) |', '| --- | ---: |',
      '| 2025-03-01 | 4 |', '| 2025-03-02 | 5 |', '| Total | 9 |', '', '',
    ].join('\n'));
  });

  test('daily runs, internal cards and system questions omit chat formatting', () => {
    for (const card of [
      { ...question, kind: 'daily_run', origin: 'daily' },
      { ...question, kind: 'handoff' },
      { ...question, origin: 'system' },
    ]) {
      expect(buildPrompt(card, ctx)).not.toContain('pipe table');
    }
    expect(buildPrompt(question, { ...ctx, actingRole: 'system' })).not.toContain('pipe table');
  });
});
