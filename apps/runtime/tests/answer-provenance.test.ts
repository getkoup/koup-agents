import { describe, expect, test } from 'bun:test';
import { buildPrompt, type PromptCtx } from '../src/prompt.ts';

const ctx: PromptCtx = {
  actingName: 'Member', actingRole: 'account_manager', clientName: 'Sample', clientOrdinal: 3, dataAsOf: null,
};
const ask = 'How sure are you? Where did you get the figure?';
const question = { id: 'q1', kind: 'question', origin: 'user', agent_id: 'mother', client_id: 'c1', input: { text: ask } };
const marker = 'how sure you are or where a figure came from';

describe('answer provenance guidance', () => {
  test('coordinator explains the grounded basis and routes instead of reading itself', () => {
    const prompt = buildPrompt(question, ctx);
    expect(prompt).toContain(marker);
    expect(prompt).toMatch(/authorized report and metric or lens[\s\S]*dates and clock[\s\S]*statuses applied[\s\S]*coverage and sync gaps[\s\S]*match basis/);
    expect(prompt).toContain('expected booking value is USD');
    expect(prompt).toContain('unpriced bookings counted apart');
    expect(prompt).toContain('completed production Square payments minus completed refunds, per currency');
    expect(prompt).toContain('Never credit a campaign from a DM label');
    expect(prompt).toContain('instead of giving a confidence score');
    expect(prompt).toMatch(/Never invent links or sources, show raw IDs, cite saved memory as evidence, or read restricted records/);
    expect(prompt).toContain('ask account_analyst to restate it');
    expect(prompt).not.toContain('Re-read only with a granted report');
  });

  test('Analyst handoffs get the same basis and use only granted reports', () => {
    const prompt = buildPrompt({ ...question, kind: 'handoff', origin: 'agent', agent_id: 'account_analyst',
      input: { brief: 'User asks: where did you get that booking value from?' } }, { ...ctx, replyMode: 'chat' });
    expect(prompt).toContain(marker);
    expect(prompt).toContain('Re-read only with a granted report');
    expect(prompt).not.toContain('ask account_analyst to restate');
  });

  test('excluded contexts get no provenance guidance', () => {
    const cases: [Record<string, unknown>, PromptCtx][] = [
      [{ ...question, input: { text: 'How many bookings yesterday?' } }, ctx],
      [{ ...question, input: { text: 'Thanks!' } }, ctx],
      [question, { ...ctx, actingRole: 'system', actingName: 'Scheduler' }],
      [{ ...question, origin: 'schedule' }, ctx],
      [{ ...question, kind: 'handoff', origin: 'agent', agent_id: 'account_analyst' }, ctx],
      [{ ...question, agent_id: 'meta_manager' }, ctx],
    ];
    for (const [card, c] of cases) expect(buildPrompt(card as never, c)).not.toContain(marker);
  });
});
