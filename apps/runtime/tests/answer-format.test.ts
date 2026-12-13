import { describe, expect, test } from 'bun:test';
import { buildPrompt, type PromptCtx } from '../src/prompt.ts';

const ctx: PromptCtx = {
  actingName: 'Member', actingRole: 'account_manager', clientName: null, clientOrdinal: null, dataAsOf: null,
};
const question = { id: 'q1', kind: 'question', origin: 'user', agent_id: 'mother', input: { text: 'Structure the data' } };

describe('chat answer format', () => {
  test('personal questions allow tool-free answers and only the direct booking read, even without saved preferences', () => {
    const personal = buildPrompt({ ...question, input: { text:'What is 2 + 2?' } }, ctx);
    expect(personal).toContain('without tools or delegation');
    expect(personal).not.toContain('resolve from the question');
    const selected = { ...question, client_id:'selected', input:{ text:'How many bookings yesterday?' } };
    const prompt = buildPrompt(selected, { ...ctx, clientName:'Sample', clientOrdinal:3, dataAsOf:'2025-03-01' });
    expect(prompt).toContain('Sample (#3, selected)');
    expect(prompt).toContain('booking_counts directly');
    expect(prompt).toContain('Route source-filtered counts, such as DM, to account_analyst');
    expect(prompt).toContain('Date, Created, Cancelled and Remaining');
    expect(prompt).toContain('recent changes may be missing');
    expect(prompt).toContain('saved GHL booking data');
    expect(prompt).toContain('last sync time is unknown');
    expect(prompt).toContain('delegate to account_analyst');
    expect(prompt).toContain('Route comparison follow-ups');
    expect(prompt).not.toContain('use report ');
    const specialist = buildPrompt({ ...selected, agent_id:'account_analyst' }, ctx);
    expect(specialist).toContain('use report booking_counts');
    expect(specialist).toContain('last sync time is unknown');
    expect(specialist).not.toContain('booking_counts directly');
  });

  test('personal chat keeps routing and preferences alongside follow-up guidance', () => {
    const prompt = buildPrompt(question, { ...ctx, persona: { name: 'Sam', style: 'brief', instructions: 'Use CSV' } });
    expect(prompt).toContain('delegate to account_analyst');
    expect(prompt).toContain('Use CSV');
    expect(prompt).toContain('requested output format');
    expect(prompt).toContain('reformat the previous results');
    expect(prompt).toContain('explicitly asks for a schema');
    expect(prompt.endsWith('---\nStructure the data')).toBe(true);
  });

  test('every chat agent answers conversationally and adds reports only when useful', () => {
    for (const agent_id of ['mother', 'account_analyst', 'meta_manager']) {
      const prompt = buildPrompt({ ...question, agent_id }, ctx);
      expect(prompt).toContain('short, friendly text answer');
      expect(prompt).toContain('conversational takeaway');
      expect(prompt).toContain('without opening anything');
      expect(prompt).toContain('This answer stays in chat');
      expect(prompt).toContain('Put requested figures');
      expect(prompt).not.toContain('explicitly requested an artifact');
      expect(prompt).not.toContain('By default, compare numbers');
    }
  });

  test('Analyst investigations resolve scope and prefer reports before a permitted single-view aggregate', () => {
    const prompt = buildPrompt({ ...question, agent_id:'account_analyst',
      input:{text:'How did Mango do yesterday? Why did bookings change?'} }, ctx);
    expect(prompt).toContain('resolve the named client within scope');
    expect(prompt).toContain('ambiguous or conflicting matches');
    expect(prompt).toContain('describe_data with client_id if granted');
    expect(prompt).toMatch(/Prefer permitted named reports[\s\S]*both describe_data and query_data are granted[\s\S]*typed fields with describe_data using client_id and view[\s\S]*bounded query_data aggregate on that single view/);
    expect(prompt).toContain('yesterday on the applicable clock');
    expect(prompt).toContain('Correlation alone cannot establish a cause');
    expect(prompt).toContain('compare set to "previous_period"');
    expect(prompt).toContain('Use only returned changes');
  });

  test('Analyst chat handoffs preserve report-only access and separate daily DM labels from first-ever history', () => {
    const prompt = buildPrompt({ ...question, agent_id:'account_analyst', kind:'handoff', origin:'handoff',
      client_id:'selected', input:{brief:'Which days had the most first-time bookings from DM?'} },
    { ...ctx, replyMode:'chat', recentReports:[{reportNumber:7,client_id:'selected',name:'booking_breakdown',dimension:'day'}] });
    expect(prompt).toContain('If discovery or query access is unavailable, stay with enabled reports');
    expect(prompt).toContain('Never bypass a denial');
    expect(prompt).not.toContain('For other questions use scoped query_data');
    expect(prompt).toContain('exact from/to, timezone, level, statuses, dimension');
    expect(prompt).toContain('same source definitions on follow-ups and recheck coverage');
    expect(prompt).toContain('"reportNumber":7');
    expect(prompt).not.toContain('equal from and to for one UTC day');
    expect(prompt).toContain('booking_breakdown with dimension "day" and the inclusive from/to once');
    expect(prompt).toContain('For multi-day booking_counts only');
    expect(prompt).not.toContain('For a multi-day booking breakdown');
    expect(prompt).toContain('Show each observed UTC day and its DM-labelled count');
    expect(prompt).toContain('include expected USD and missing prices when relevant');
    expect(prompt).toContain('Cancellations are excluded. Never invent a cancellation split or fill in absent days');
    expect(prompt).toMatch(/dm, dmValue and dmMissing are full-period totals\. Each groups\[\]\.key is a UTC day with its own dm, dmValue and dmMissing\. Absent days are unobserved/);
    expect(prompt).toContain('dmMissing counts DM-labelled bookings without one');
    expect(prompt).toContain('say so instead of relabelling UTC days');
    expect(prompt).toContain('Neither a DM label nor new status proves a first-ever booking');
    expect(prompt).toContain('reliable identity and complete history');
  });

  test('campaign follow-ups to booking reads only appear in chat and name what ad_breakdown cannot carry', () => {
    const text = 'accepts no timezone, daily grouping or source filter';
    expect(buildPrompt(question, ctx)).toContain('Ask account_analyst to run ad_breakdown');
    const handoff = buildPrompt({ ...question, agent_id:'account_analyst', kind:'handoff', origin:'handoff' }, { ...ctx, replyMode:'chat' });
    expect(handoff).toContain('Run ad_breakdown at that level for the same client, once per dated window');
    expect(handoff).toContain(text);
    for (const card of [{ ...question, agent_id:'account_analyst', kind:'daily_run', origin:'daily' },
      { ...question, agent_id:'account_analyst', kind:'handoff', origin:'handoff' }]) expect(buildPrompt(card, ctx)).not.toContain(text);
    expect(buildPrompt(question, { ...ctx, actingRole:'system' })).not.toContain(text);
  });

  test('campaign follow-ups preserve explicit statuses before applying booking report defaults', () => {
    const handoff = { ...question, agent_id:'account_analyst', kind:'handoff', origin:'handoff' };
    for (const prompt of [buildPrompt(question, ctx), buildPrompt(handoff, { ...ctx, replyMode:'chat' })]) {
      expect(prompt).toContain('Preserve explicit statuses first');
      expect(prompt).toContain('only ["cancelled"] for cancellations alone');
      expect(prompt).toContain('every status except "cancelled" for remaining or non-cancelled bookings and for a plain booking_breakdown');
      expect(prompt).toContain('all six only for an unfiltered created count');
      expect(prompt).toContain('deleted bookings, say so without broadening the status filter');
      expect(prompt).toMatch(/Before showing broader figures, .*requested clock, daily grouping or filter is unsupported, including a DM source filter/);
      expect(prompt).not.toContain('otherwise all six');
    }
  });

  test('Analyst investigation steps stay out of other specialists, the coordinator and scheduled work', () => {
    for (const card of [question, { ...question, agent_id:'meta_manager' },
      { ...question, agent_id:'account_analyst', kind:'daily_run', origin:'daily' },
      { ...question, agent_id:'account_analyst', kind:'handoff', origin:'handoff' }]) {
      expect(buildPrompt(card, ctx)).not.toContain('For client investigations');
      expect(buildPrompt(card, ctx)).not.toContain('previous_period');
    }
  });

  test('an explicit request carries through to the specialist without treating the last chat report as its source', () => {
    const handoff = { ...question, kind:'handoff', origin:'handoff', agent_id:'account_analyst' };
    const plain = buildPrompt(handoff, {...ctx, replyMode:'chat'});
    const view = buildPrompt(handoff, {...ctx, replyMode:'artifact'});
    expect(plain).toContain('This answer stays in chat');
    expect(view).toContain('written answer alongside');
    expect(view).toContain('selected report inputs over recent');
    expect(view).not.toContain('This answer stays in chat');
  });

  test('record lists, performance comparisons and booking KPIs use distinct tools', () => {
    for (const agent_id of ['mother', 'account_analyst']) {
      const prompt = buildPrompt({ ...question, agent_id }, ctx);
      expect(prompt).toContain('record_list with the required entity set to one of "contact", "lead", "campaign", "ad_set" or "ad"');
      expect(prompt).toContain('form submissions distinct from Meta reported leads');
      expect(prompt).toContain('ad_breakdown with level "campaign", "ad_set" or "ad"');
      expect(prompt).toMatch(/Markdown table with a Campaign, Ad set or Ad column, exact names/);
      expect(prompt).toMatch(/ID column to distinguish duplicate names/);
      expect(prompt).toContain('Omit unrelated task and upload views');
      expect(prompt).toContain('booking_breakdown');
    }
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
      const prompt = buildPrompt(card, ctx);
      expect(prompt).not.toContain('pipe table');
      expect(prompt).not.toContain('booking_counts');
    }
    expect(buildPrompt(question, { ...ctx, actingRole: 'system' })).not.toContain('pipe table');
  });
});
