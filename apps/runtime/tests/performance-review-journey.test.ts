import { expect, test } from 'bun:test';
import { HIDDEN_ANSWER_TEXT } from '@koup-agents/contracts';
import { evidenceIn, mango, mangoHarness, prefillOf, second } from './mango-harness';

// #8 first acceptance scenario (docs/product-board/program.md), offline, end to end.
// A signed-in member asks Mira “How did Mango do yesterday, why did bookings change,
// and what should I do today?” and then “Which campaigns?”. The real chat API,
// dispatcher, prompts, run tokens, grants, TOOL_SPECS and runTool + serialize run on
// synthetic PGlite. Only Hermes is scripted: the runner decides which tools to call,
// so model choices and the wording of answers stay unverified. Answers are scripted
// and never used as evidence. Every figure asserted below is read back from a real
// tool result or a run event written by the dispatcher.
//
// Agreed contract (#8): report({name:'performance_review', client_id, from?, to?, timezone?})
// under the existing Analyst report grant. No dates means yesterday on the booking clock
// and an automatic equal preceding period.
//
// Local days are converted by PostgreSQL. If Denver is about to roll over,
// plant the fixture one zone west so midnight cannot move the comparison.
// Clocks:  bookings  client-local creation day                 (booking_counts semantics)
//          Meta      ad account days                           (ad_daily.date)
//          sales     GHL contacts created on the UTC day       (speed_to_lead semantics)
//          campaigns ad_breakdown: Meta account days, agency (New York) days for bookings
const anchor = new Date();
const denverHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Denver', hour: '2-digit' }).format(anchor);
const ZONE = denverHour === '23' ? 'America/Los_Angeles' : 'America/Denver';
const DAY = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(anchor);
const Y = shift(today, -1);   // local yesterday
const P = shift(today, -2);   // the automatic equal preceding period
const local = (date: string, time: string) => `('${date} ${time}'::timestamp at time zone '${ZONE}')`;

// Planted conflicting signals, derived by hand:
//   bookings  P: 4 created, 0 cancelled, 4 remaining.  Y: 5 created, 2 cancelled, 3 remaining, 1 deleted.
//             More bookings were created, but cancellations rose and fewer remain.
//   Meta      P: spend 100, leads 6.  Y: spend 127.65, leads 12. Leads doubled while remaining bookings fell.
//   sales     P: 2 leads, both answered by staff.  Y: 3 leads, automation answered all three within
//             5 minutes, but only one got a staff-linked reply. Automation hides the staff gap.
//   key   day  local time  status       deleted
const bookings: [string, string, string, string, boolean][] = [
  ['p1', P, '09:00', 'confirmed', false],
  ['p2', P, '11:00', 'confirmed', false],
  ['p3', P, '13:00', 'showed',    false],
  ['p4', P, '15:00', 'new',       false],
  ['y1', Y, '09:00', 'confirmed', false],
  ['y2', Y, '10:00', 'cancelled', false],
  ['y3', Y, '12:00', 'cancelled', false],
  ['y4', Y, '14:00', 'new',       false],
  ['y5', Y, '16:00', 'confirmed', true],
  // Local evening, already the next UTC day. Counts on the local clock only.
  ['y6', Y, '23:30', 'new',       false],
];
//   campaign ad set ad  day  spend  Meta lead forms
const spend: [string, string, string, string, number, number][] = [
  ['C', 'S', 'A', P, 80, 4], ['D', 'S2', 'A2', P, 20, 2],
  ['C', 'S', 'A', Y, 90, 9], ['D', 'S2', 'A2', Y, 37.65, 3],
];
//   contact  created (UTC)    outbound replies: [minutes after creation, source, sender]
const contacts: [string, string, [number, string, string | null][]][] = [
  ['s-p1', `${P} 16:00Z`, [[3, 'app', 'u-rep']]],
  ['s-p2', `${P} 17:00Z`, [[20, 'app', 'u-rep']]],
  ['s-y1', `${Y} 16:00Z`, [[1, 'workflow', null]]],
  ['s-y2', `${Y} 17:00Z`, [[1, 'workflow', null]]],
  ['s-y3', `${Y} 18:00Z`, [[2, 'workflow', null], [180, 'app', 'u-rep']]],
];
const SPEND_Y = '127.65';

const h = mangoHarness(() => `
  update src.agency_integration_mapping set timezone='${ZONE}' where id=md5('ghl')::uuid;
  update src.agency_source_account set last_synced_at=now() where id=md5('meta')::uuid;
  insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted) values
    ${bookings.map(([key, day, time, status, deleted]) =>
      `(md5('${key}')::uuid,md5('ghl')::uuid,'${status}',${local(day, time)},${deleted})`).join(',\n    ')};
  insert into src.agency_campaign(id,source_account_id,name) values
    (md5('C')::uuid,md5('meta')::uuid,'Mango prospecting'),(md5('D')::uuid,md5('meta')::uuid,'Mango retargeting');
  insert into src.agency_ad_group(id,campaign_id) values (md5('S')::uuid,md5('C')::uuid),(md5('S2')::uuid,md5('D')::uuid);
  insert into src.agency_ad(id,ad_group_id) values (md5('A')::uuid,md5('S')::uuid),(md5('A2')::uuid,md5('S2')::uuid);
  insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency) values
    ${spend.map(([c, s, a, day, usd, leads]) =>
      `(md5('meta')::uuid,md5('${c}')::uuid,md5('${s}')::uuid,md5('${a}')::uuid,'${day}',${usd},${leads},'USD')`).join(',\n    ')};
  insert into src.agency_ghl_contact(id,integration_mapping_id,external_id,source,provider_created_at) values
    ${contacts.map(([key, created]) => `(md5('${key}')::uuid,md5('ghl')::uuid,'${key}','form','${created}')`).join(',\n    ')};
  insert into src.agency_ghl_analytics_message(id,client_id,integration_mapping_id,contact_external_id,conversation_external_id,
      direction,message_type,source,external_user_id,date_added,status,body) values
    ${contacts.flatMap(([key, created, replies]) => replies.map(([minutes, source, sender]) =>
      `(gen_random_uuid(),'${mango}',md5('ghl')::uuid,'${key}','conv-${key}','outbound','TYPE_SMS','${source}',` +
      `${sender ? `'${sender}'` : 'null'},'${created}'::timestamptz + interval '${minutes} minutes','delivered','synthetic')`)).join(',\n    ')}`);
const { q, asPostgres, next, card, done, chat, askPending } = h;

const QUESTION = 'How did Mango do yesterday, why did bookings change, and what should I do today?';
const PERIOD = { from: Y, to: Y, timezone: ZONE, compare: { from: P, to: P } };
// A distinct sentence lets us detect replay without mistaking a UUID for a figure.
const STEP = 'Check which leads still need a staff reply today.';

// The planted figures that a correct performance_review must return.
const BOOKINGS = {
  totals: { created: 5, cancelled: 2, remaining: 3, deleted: 1 },
  baseline: { totals: { created: 4, cancelled: 0, remaining: 4, deleted: 0 } },
  changes: {
    created: { delta: 1, percent: 25 },
    cancelled: { delta: 2, percent: null },   // zero baseline: no percentage
    remaining: { delta: -1, percent: -25 },
  },
};
const META = { current: { spend: 127.65, leads: 12 }, previous: { spend: 100, leads: 6 } };
const SALES = {
  current: { leads: 3, contacted: 3, within_5m: 3, human: { contacted: 1 } },
  previous: { leads: 2, contacted: 2, within_5m: 1, human: { contacted: 2 } },
};

const runEvents = (cardId: string, type: string, name: string) =>
  q`select seq, data from app.run_event where card_id=${cardId} and type=${type} and data->>'name'=${name} order by seq`;

/** Mira routes the question once; the Analyst reads one performance_review with query_data disabled. */
async function investigate(probeDeniedCalls = false) {
  const c = await chat();
  const parentId = await c.ask(QUESTION);
  const mira = await next();
  expect(mira.input.profile).toBe('fixture-mother');
  expect(mira.seen).toContain(`- Active client: Mango Hand Car Wash (id ${mango}, timezone `);
  expect(evidenceIn(mira)).toEqual([]);
  // Run deliberate denials only in the access test. The happy path is one route and one report.
  if (probeDeniedCalls) {
    // W3: Mira reads data under the person's Analyst grants, never wider. query_data is disabled on the Analyst here,
    // so it is disabled for Mira too, and a client without a grant stays hidden.
    expect((await mira.tool('query_data', { view: 'appointments' })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    expect((await mira.tool('report', { name: 'performance_review', client_id: second })).json)
      .toEqual({ error: { code: 'NOT_FOUND' } });
  }
  // The brief carries no dates. The Analyst's report resolves “yesterday” itself.
  const { routed, specialist: analyst } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango, question: QUESTION });
  mira.succeed('Asking the Analyst.');

  const childId = routed.json.card_id as string;
  expect(analyst.input.profile).toBe('fixture-account_analyst');
  expect(analyst.seen).toContain(QUESTION);
  expect(await card(childId)).toMatchObject({ parent_card_id: parentId, root_card_id: parentId, client_id: mango, client_scope: [mango] });
  if (probeDeniedCalls) {
    expect((await analyst.tool('query_data', { view: 'appointments' })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    expect((await analyst.tool('report', { name: 'performance_review', client_id: second })).json)
      .toEqual({ error: { code: 'NOT_FOUND' } });
    // ad_breakdown never takes compare. timezone it accepts and ignores, naming its own clock (eval E04).
    expect((await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: Y, to: Y, compare: { from: P, to: P } })).json)
      .toEqual({ error: { code: 'INVALID' } });
    const zoned = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: Y, to: Y, timezone: ZONE });
    const plain = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: Y, to: Y });
    expect(zoned.isError).toBe(false);
    const { clockNote, ...figures } = zoned.json;
    expect(clockNote).toContain('ad_breakdown has a fixed clock');
    expect(figures).toEqual(plain.json);
  }
  const review = await analyst.tool('report', { name: 'performance_review', client_id: mango });
  expect(review.isError, review.text).toBe(false);
  // Script the delivery from the real read. Assert the facts independently against the ledger below.
  const { bookings: b, sales, meta } = review.json;
  const answer = [
    `Mango on ${Y} vs ${P} (${ZONE}): ${b.totals.created} created vs ${b.baseline.totals.created}, ` +
      `${b.totals.cancelled} now cancelled vs ${b.baseline.totals.cancelled}, leaving ${b.totals.remaining} vs ${b.baseline.totals.remaining}.`,
    meta.available ? `Observed Meta account-day spend was USD ${meta.current.spend} with ${meta.current.leads} leads.` : 'Meta unavailable.',
    `Of ${sales.current.leads} UTC contacts, ${sales.current.contacted} had outbound activity including automation and ` +
      `${sales.current.human.contacted} had a staff-linked signal. The window is open and GHL freshness is unknown.`,
    'A follow-up gap is possible. The cause is unverified.', STEP,
  ].join(' ');
  analyst.succeed(answer);
  await done(childId);
  await done(parentId);

  const replies = await q`select content from app.message where conversation_id=${c.id} and card_id=${childId}
    and role='assistant' and agent_id='account_analyst'`;
  expect(replies).toEqual([{content:answer}]);
  expect(answer).toContain('5 created vs 4, 2 now cancelled vs 0, leaving 3 vs 4');
  expect(answer.endsWith(STEP)).toBe(true);

  // Routed exactly once, recorded by the dispatcher.
  const route = await q`select data from app.run_event where card_id=${parentId} and type='route'`;
  expect(route.map(r => r.data)).toMatchObject([{ fromAgentId: 'mother', toAgentId: 'account_analyst', cardId: childId }]);
  const starts = await runEvents(childId, 'tool.started', 'report')
    .then(rows => rows.filter(r => r.data.input?.name === 'performance_review' && r.data.input?.client_id === mango));
  expect(starts).toHaveLength(1);
  const [started] = starts;
  expect(started!.data.input).toEqual({ name: 'performance_review', client_id: mango });
  return { ...c, parentId, childId, mira, analyst, review: review.json, reportNumber: Number(started!.seq) };
}

/** The next run sees the review answer with the evidence line the MCP hook recorded for it. */
function expectReview(turn: Parameters<typeof prefillOf>[0]) {
  expect(prefillOf(turn)).toContain(STEP);
  const lines = evidenceIn(turn);
  expect(lines.some(l => l.startsWith(`[evidence] report performance_review {client:"Mango Hand Car Wash", from:"${Y}", to:"${Y}", timezone:"${ZONE}"`))).toBe(true);
}

test('the synthetic client clock and the database agree on local yesterday', async () => {
  const [{ day }] = await q`select to_char((statement_timestamp() at time zone ${ZONE})::date - 1,'YYYY-MM-DD') as day` as [{ day: string }];
  expect(day).toBe(Y);
  expect(shift(Y, -1)).toBe(P);
});

test('yesterday’s performance review: resolved dates and zone, conflicting signals and a fresh two-window campaign follow-up', async () => {
  const c = await investigate();
  const review = c.review;

  // 1. Resolved client, calendar day, client time zone and automatic comparison come first.
  expect(Object.keys(review).slice(0, 4)).toEqual(['from', 'to', 'timezone', 'compare']);
  expect(review).toMatchObject({ ...PERIOD, timezoneSource: 'client' });

  // 2. Conflicting planted evidence, each on its own clock.
  expect(review.bookings).toMatchObject({ available: true, ...BOOKINGS });
  expect(review.meta).toMatchObject({ available: true, ...META });
  expect(review.sales).toMatchObject({ available: true, ...SALES });
  // Automation reached every lead fast; staff did not.
  expect(review.sales.followUpWindowClosed).toBe(false);
  expect(review.sales.current.contacted - review.sales.current.human.contacted).toBe(2);

  // 3. The dispatcher, not the test, recorded the resolved period on the completed event.
  const [completed] = await runEvents(c.childId, 'tool.completed', 'report')
    .then(rows => rows.filter(r => r.data.isError === false));
  expect(completed!.data.reportPeriod).toEqual(PERIOD);

  // 4. “Which campaigns?” sees the earlier answer with its checked evidence as prefill, never in the prompt.
  const id = await c.ask('Which campaigns?');
  const mira = await next();
  expect(await card(id)).toMatchObject({ agent_id: 'mother', client_id: mango, client_scope: [mango] });
  expectReview(mira);
  const { routed, specialist: analyst } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango,
    question: `Which campaigns? reportNumber ${c.reportNumber}, same client and dates.` });
  mira.succeed('Asking the Analyst about campaigns.');

  const childId = routed.json.card_id as string;
  expect(await card(childId)).toMatchObject({ root_card_id: id, client_id: mango, client_scope: [mango] });
  expectReview(analyst);
  // The ad_breakdown clock wording moved to knowledge (plan 7.5 K9); the seeded Analyst prompt names the report.
  expect(analyst.seen).toContain('For a breakdown by campaign, ad set or ad use report ad_breakdown at that level');
  for (const turn of [mira, analyst]) {
    expect(turn.seen).not.toContain(STEP);
    expect(turn.seen).not.toContain(SPEND_Y);
    expect(turn.seen).not.toContain('s-y3');
  }
  // Fresh, authorized reads: one per dated window of the comparison, from the carried dates.
  const campaigns = async (day: string) => {
    const out = await analyst.tool('report', { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: day, to: day });
    expect(out.isError).toBe(false);
    expect(out.json).toMatchObject({ level: 'campaign', from: day, to: day, timezone: 'America/New_York' });
    // No matches were planted. The late local creation is on the next agency day.
    expect(out.json.totals.bookings).toBe(0);
    expect(out.json.unmatched.bookings).toBe(4);
    return out.json.rows.map((r: Record<string, unknown>) => ({ name: r.name, spend: r.spend, leads: r.leads }));
  };
  expect(await campaigns(Y)).toEqual([
    { name: 'Mango prospecting', spend: 90, leads: 9 }, { name: 'Mango retargeting', spend: 37.65, leads: 3 }]);
  expect(await campaigns(P)).toEqual([
    { name: 'Mango prospecting', spend: 80, leads: 4 }, { name: 'Mango retargeting', spend: 20, leads: 2 }]);
  analyst.succeed('Prospecting led with nine Meta leads vs four on account days. All four bookings on each agency day were unmatched.');
  await done(childId);
  await done(id);

  const windows = (await runEvents(childId, 'tool.completed', 'report'))
    .filter(r => r.data.isError === false).map(r => r.data.reportPeriod);
  expect(windows).toEqual([{ from: Y, to: Y }, { from: P, to: P }]);
  const inputs = (await runEvents(childId, 'tool.started', 'report')).map(r => r.data.input);
  expect(inputs).toEqual([
    { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: Y, to: Y },
    { name: 'ad_breakdown', level: 'campaign', client_id: mango, from: P, to: P }]);
  const tools = await q`select data->>'name' as name from app.run_event
    where conversation_id=${c.id} and type='tool.started' order by seq`;
  expect(tools.map(row => row.name)).toEqual(['ask_specialist', 'report', 'ask_specialist', 'report', 'report']);
}, 30_000);

test('negative controls: ordinary chat and a simple count stay with Mira, without routing or a performance review', async () => {
  const c = await chat();
  const hello = await c.ask('Thanks, that is all for now.');
  const plain = await next();
  expect(plain.input.profile).toBe('fixture-mother');
  expect(evidenceIn(plain)).toEqual([]);
  plain.succeed('You are welcome.');
  await done(hello);

  const count = await c.ask('How many bookings did Mango have yesterday?');
  const mira = await next();
  // A narrow count reads Mira's own single-window booking tool on the same clock.
  const direct = await mira.tool('booking_counts', { client_id: mango });
  expect(direct.json).toMatchObject({ from: Y, to: Y, timezone: ZONE, timezoneSource: 'client',
    totals: { created: 5, cancelled: 2, remaining: 3, deleted: 1 } });
  expect(direct.json).not.toHaveProperty('meta');
  expect(direct.json).not.toHaveProperty('compare');
  mira.succeed('Scripted count answer.');
  await done(count);

  const events = await q`select type, data from app.run_event where conversation_id=${c.id}`;
  expect(events.filter(e => e.type === 'route')).toEqual([]);
  expect(events.filter(e => e.type === 'tool.started').map(e => e.data.name)).toEqual(['booking_counts']);
  const cards = await q`select agent_id, parent_card_id from app.card where conversation_id=${c.id}`;
  expect(cards).toEqual([{ agent_id: 'mother', parent_card_id: null }, { agent_id: 'mother', parent_card_id: null }]);
}, 30_000);

test('revoking the Analyst report grant hides the performance review answer and blocks a reread', async () => {
  const c = await investigate(true);
  await asPostgres(`update app.specialist_access set disabled_tools='{query_data,report}' where user_id='${h.user}'`);
  try {
    const id = await c.ask('Which campaigns?');
    const mira = await next();
    expect(await card(id)).toMatchObject({ client_id: mango });
    expect(evidenceIn(mira)).toEqual([]);
    expect(prefillOf(mira)).not.toContain(STEP);
    expect(prefillOf(mira)).toContain(HIDDEN_ANSWER_TEXT);
    expect(mira.input.resumeSessionId).toBeNull();
    expect(mira.seen).not.toContain(STEP);
    expect((await mira.tool('booking_counts', { client_id: mango })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    expect((await mira.tool('report', { name: 'performance_review', client_id: mango })).json).toEqual({ error: { code: 'ACCESS_DENIED' } });
    mira.succeed('Report access is no longer available.');
    await done(id);
  } finally {
    await asPostgres(`update app.specialist_access set disabled_tools='{query_data}' where user_id='${h.user}'`);
  }
}, 30_000);

test('a missing Meta source leaves bookings and sales and withholds Meta facts instead of reporting zero', async () => {
  // Remove the only Meta spend account. This is a missing source, not a grant change.
  await asPostgres(`delete from src.agency_source_account where id=md5('meta')::uuid`);
  try {
    const { review, analyst } = await investigate();
    expect(review).toMatchObject({ ...PERIOD, timezoneSource: 'client' });
    expect(review.bookings).toMatchObject({ available: true, ...BOOKINGS });
    expect(review.sales).toMatchObject({ available: true, ...SALES });
    expect(review.meta.available).toBe(false);
    expect(review.meta.current ?? null).toBeNull();
    expect(review.meta.previous ?? null).toBeNull();
    expect(JSON.stringify(review)).not.toContain(SPEND_Y);
    expect(analyst.seen).not.toContain(SPEND_Y);
  } finally {
    await asPostgres(`insert into src.agency_source_account(id,client_id,platform,status,data_provider,connector,last_synced_at)
      values (md5('meta')::uuid,'${mango}','facebook','active','windsor','facebook',now())`);
  }
}, 30_000);
