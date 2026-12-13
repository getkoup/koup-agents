import { describe, expect, test } from 'bun:test';
import { buildPrompt, type PromptCtx } from '../src/prompt.ts';

// Synthetic, offline checks of the instructions each card actually receives.
const ctx: PromptCtx = {
  actingName: 'Member', actingRole: 'account_manager', clientName: 'Mango', clientOrdinal: 2, dataAsOf: '2026-12-08',
};
const daily = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
const card = (over: Record<string, unknown> = {}) =>
  ({ id: 'c1', kind: 'question', origin: 'user', agent_id: 'mother', client_id: 'mango', input: { text: daily }, ...over });
const instructions = (prompt: string) => prompt.slice(0, prompt.lastIndexOf('\n---\n'));
const count = (s: string, part: string) => s.split(part).length - 1;
const DAILY = 'For a daily analysis';
const SUMMARY = 'If client_summary is permitted and relevant';

describe('daily analysis chat', () => {
  test('Mira routes the investigation once and keeps simple counts and ordinary replies direct', () => {
    const mira = instructions(buildPrompt(card(), { ...ctx, persona: { name: 'Mira', style: 'brief', instructions: '' }, team: ['account_analyst'] }));
    expect(mira).toMatch(/daily analysis[^']*delegate to account_analyst once with the full question, client[^']*change was asked about\. Do not read booking_counts first/);
    expect(mira).toContain('booking_counts directly');
    expect(mira).toContain('without tools or delegation');
    // The Analyst's procedure is not duplicated into the coordinator.
    expect(mira).not.toContain(DAILY);
    expect(mira).not.toContain(SUMMARY);
    // The same instructions apply to any wording: the routing is not keyed to this text.
    const other = instructions(buildPrompt(card({ input: { text: 'do daily analysis' } }), ctx));
    const plain = instructions(buildPrompt(card({ input: { text: 'What is 2 + 2?' } }), ctx));
    expect(other).toBe(plain);
  });

  test('Analyst chat applies the daily procedure once to questions and chat handoffs', () => {
    const question = instructions(buildPrompt(card({ agent_id: 'account_analyst' }), ctx));
    const handoff = instructions(buildPrompt(card({ agent_id: 'account_analyst', kind: 'handoff', origin: 'handoff',
      input: { brief: 'do daily analysis' } }), { ...ctx, replyMode: 'chat' }));
    for (const p of [question, handoff]) {
      expect(count(p, DAILY)).toBe(1);
      expect(count(p, SUMMARY)).toBe(1);
      // Local yesterday comes from booking_counts, not the global ad cutoff, and client_summary gets explicit dates.
      expect(p).toMatch(/booking_counts without dates for client-local yesterday unless an explicit date or clock/);
      expect(p).toMatch(/compare "previous_period" only when a change is requested/);
      expect(p).toMatch(/pass the same resolved from\/to explicitly/);
      expect(p).toMatch(/UTC operational creations, distinct from local booking_counts/);
      expect(p).toContain('Never mix clocks or denominators');
      expect(p).toMatch(/keep the supported part and state the gap/);
      expect(p).toMatch(/recheck access and read fresh campaign evidence/);
      expect(p).toContain('Separate observations from possible causes');
      expect(p).toContain('one useful next step');
      expect(p).toContain('take no action');
      expect(p).toContain('skip the automated daily review workflow');
      expect(p).toMatch(/Do not record findings, create tasks or hand off for action/);
      // The procedure sits with the Analyst's investigation guidance, before the card body.
      expect(p.indexOf('Resolve yesterday on the applicable clock')).toBeLessThan(p.indexOf(DAILY));
    }
  });

  test('Report-only access stays usable: the daily procedure needs no query, record or discovery tool', () => {
    const p = instructions(buildPrompt(card({ agent_id: 'account_analyst' }), ctx));
    const start = p.indexOf(DAILY);
    const block = p.slice(start, p.indexOf('For creative upload status', start));
    expect(block).not.toMatch(/query_data|record_list|describe_data/);
    expect(block).not.toContain('No tool is required');
    expect(block).toContain('Figures require current evidence from a permitted source');
    expect(block).toContain('Discovery and flexible queries are optional');
    expect(p).toContain('If discovery or query access is unavailable, stay with enabled reports');
    expect(p).not.toContain('For other questions use scoped query_data');
  });

  test('“Which campaigns?” keeps the prior scope from authorized references without widening it', () => {
    const p = instructions(buildPrompt(card({ agent_id: 'account_analyst', kind: 'handoff', origin: 'handoff',
      input: { brief: 'Which campaigns?' } }), { ...ctx, replyMode: 'chat',
      recentReports: [{ reportNumber: 4, client_id: 'mango', name: 'booking_counts', from: '2026-12-12', to: '2026-12-12', timezone: 'America/Denver' }] as PromptCtx['recentReports'] }));
    expect(p).toContain('"reportNumber":4');
    expect(p).toContain('"timezone":"America/Denver"');
    expect(p).toContain('A follow-up never adds access, clients, skills or attribution');
    expect(p).toContain('Run ad_breakdown at that level for the same client');
    expect(p).toContain('Never change a clock silently, credit a campaign from a DM label');
  });

  test('artifact questions and revisions retain their own report instructions', () => {
    for (const request of [card(), card({agent_id:'account_analyst'}),
      card({agent_id:'account_analyst',kind:'handoff',origin:'handoff'})]) {
      const p = instructions(buildPrompt(request, {...ctx, replyMode:'artifact'}));
      expect(p).toContain('For a revision use the selected report inputs');
      expect(p).not.toContain('daily analysis');
      expect(p).not.toContain(SUMMARY);
    }
  });

  test('Scheduled, system, non-chat and other specialist cards are unaffected', () => {
    const cases = [
      card({ kind: 'daily_run', origin: 'system', agent_id: 'account_analyst', input: { brief: 'Daily check for 2026-12-12.' } }),
      card({ kind: 'ticket', origin: 'system', input: { text: 'Daily check 2026-12-12 for Mango.' } }),
    ];
    for (const c of cases) {
      const p = buildPrompt(c, { ...ctx, actingRole: 'system', actingName: 'Koup' });
      expect(p).not.toContain(DAILY);
      expect(p).not.toContain('daily analysis');
    }
    // A handoff outside chat (no reply mode) and a system actor in chat get no chat guidance.
    expect(buildPrompt(card({ agent_id: 'account_analyst', kind: 'handoff', origin: 'handoff' }), ctx)).not.toContain(DAILY);
    expect(buildPrompt(card({ agent_id: 'account_analyst', kind: 'handoff', origin: 'system' }), { ...ctx, replyMode: 'chat' })).not.toContain(DAILY);
    expect(buildPrompt(card({ agent_id: 'account_analyst' }), { ...ctx, actingRole: 'system' })).not.toContain(DAILY);
    // Other chat specialists keep their general guidance.
    const meta = buildPrompt(card({ agent_id: 'meta_manager' }), { ...ctx, specialist: 'Meta' });
    expect(meta).not.toContain(DAILY);
    expect(meta).toContain('For other questions use scoped query_data');
  });
});
