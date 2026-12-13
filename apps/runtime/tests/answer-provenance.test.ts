import { describe, expect, test } from 'bun:test';
import { buildPrompt, type PromptCtx } from '../src/prompt.ts';

const ctx: PromptCtx = {
  actingName: 'Member', actingRole: 'account_manager', clientName: 'Sample', clientOrdinal: 3, dataAsOf: null,
  replyMode: 'chat',
};
const withReport: PromptCtx = { ...ctx, recentReports: [
  { reportNumber: 1, name: 'booking_counts', client_id: 'c1', from: '2026-12-09', to: '2026-12-11', timezone: 'UTC' },
] };
const ask = 'How sure are you? Where did you get the figure?';
const question = { id: 'q1', kind: 'question', origin: 'user', agent_id: 'mother', client_id: 'c1', input: { text: ask } };
const marker = 'If the user asks how sure you are or where a figure came from';
const gaps = 'Booking and campaign reports have no vehicle or model, deposit note, first-touch or cross-channel conflict fields.';
const handoff = { ...question, kind: 'handoff', origin: 'handoff', agent_id: 'account_analyst',
  input: { brief: 'Check details' } };

describe('answer provenance guidance', () => {
  test('coordinator distinguishes report inputs from proof and preserves the direct count path', () => {
    const prompt = buildPrompt(question, withReport);
    expect(prompt).toContain(marker);
    expect(prompt).toContain('References describe parameters only. They do not prove values or date coverage.');
    expect(prompt).toContain('Use authorized report results');
    expect(prompt).toMatch(/authorized report and metric or lens[\s\S]*dates and clock[\s\S]*statuses applied[\s\S]*coverage and sync gaps[\s\S]*match basis/);
    expect(prompt).toContain('expected booking value is USD');
    expect(prompt).toContain('unpriced bookings counted apart');
    expect(prompt).toContain('completed production Square payments minus completed refunds, per currency');
    expect(prompt).toContain('Never credit a campaign from a DM label');
    expect(prompt).toContain('instead of giving a confidence score');
    expect(prompt).toMatch(/Never invent links or sources, show raw IDs, cite saved memory as evidence, or read restricted records/);
    expect(prompt).toContain('use granted single-window booking_counts directly');
    expect(prompt).toContain('For other reports, ask account_analyst with the same inputs');
    expect(prompt).toContain('Never substitute another lookup or quote a figure from a revoked report');
    expect(prompt).not.toContain('repeat only a granted report');
    expect(prompt).toContain(gaps);
    expect(prompt).toContain('across the selected statuses, with unpriced bookings counted apart. It is not commission revenue from confirmed or showed bookings.');
    expect(prompt.split(gaps)).toHaveLength(2);
  });

  test('Analyst handoffs get the same basis and use only granted reports', () => {
    const prompt = buildPrompt(handoff, withReport);
    expect(prompt).toContain(marker);
    expect(prompt).toContain('repeat only a granted report with the same inputs');
    expect(prompt).not.toContain('use granted single-window booking_counts directly');
    expect(prompt).not.toContain('For other reports, ask account_analyst');
    expect(prompt).toContain(gaps);
  });

  test('excluded contexts get no provenance guidance', () => {
    const cases: [Record<string, unknown>, PromptCtx][] = [
      [{ ...question, input: { text: 'How many bookings yesterday?' } }, ctx],
      [{ ...question, input: { text: 'Thanks!' } }, ctx],
      [question, ctx],
      [question, { ...ctx, recentReports: [] }],
      [handoff, ctx],
      [question, { ...withReport, actingRole: 'system', actingName: 'Scheduler' }],
      [{ ...question, origin: 'schedule' }, withReport],
      [{ ...handoff, kind: 'daily_run', origin: 'daily' }, withReport],
      [{ ...handoff, origin: 'agent' }, withReport],
      [handoff, { ...withReport, replyMode: undefined }],
      [handoff, { ...withReport, replyMode: 'artifact' }],
      [{ ...question, agent_id: 'meta_manager' }, withReport],
      [{ ...handoff, agent_id: 'meta_manager' }, withReport],
    ];
    for (const [card, c] of cases) {
      const prompt = buildPrompt(card as never, c);
      expect(prompt).not.toContain(marker);
      expect(prompt).not.toContain(gaps);
    }
  });
});
