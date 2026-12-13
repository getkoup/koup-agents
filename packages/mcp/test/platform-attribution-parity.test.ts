import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';
import fixture from './platform-attribution-parity.fixture.json';

/*
 * Offline attribution reconciliation: Platform matcher outputs -> stored projection -> Agents ad_breakdown.
 * Synthetic data only. Not a live or end-to-end parity claim.
 *
 * Provenance of platform-attribution-parity.fixture.json ("output" of each scenario):
 *   repo     koup-platform (read only), revision 22600e6233ee17575c73b83b0a3eeebb3ee7cc4e
 *   file     workers/agencySync/src/analyticsMatching.ts (blob d7834fabd776b0787c020df014d530286ec48451,
 *            sha256 922f944a90d82f7cb694585b533c30fd1630eab6bdc8f818553c2f9365b6151c, no imports: closure is the file)
 *   export   resolveAnalyticsAttribution, with DEFAULT_ANALYTICS_TAG_MAPPINGS as tagMappings
 *   executed in an ephemeral scratch dir with Bun 1.3.14; no worker entrypoint, build, DB or network.
 * Regenerate (from any scratch dir, never checking in Platform source):
 *   git -C <platform> show 22600e6233ee17575c73b83b0a3eeebb3ee7cc4e:workers/agencySync/src/analyticsMatching.ts > m.ts
 *   cp <this dir>/platform-attribution-parity.fixture.json f.json
 *   cat > r.ts <<'EOF'
 *   const { resolveAnalyticsAttribution: r } = await import(process.argv[2]); const p = process.argv[3], f = await Bun.file(p).json();
 *   const d = (v: string | null) => v === null ? null : new Date(v), iso = (c: any) => c && { ...c, at: c.at.toISOString() };
 *   for (const s of f.scenarios) { const o = r({ at: d(s.input.at), contact: { ...s.input.contact, createdAt: d(s.input.contact.createdAt) },
 *     candidates: s.input.candidates.map((c: any) => ({ ...c, at: d(c.at) })), tagMappings: f.tagMappings,
 *     calendarName: null, bookingText: null, staffLeadSource: s.input.staffLeadSource }); s.output = { ...o, winner: iso(o.winner), first: iso(o.first) }; }
 *   await Bun.write(p, JSON.stringify(f, null, 1) + '\n');
 *   EOF
 *   bun r.ts ./m.ts ./f.json && cmp f.json <this dir>/platform-attribution-parity.fixture.json
 *
 * Stored projection: static reading of workers/agencySync/src/analyticsMatchingSync.ts at the same revision
 * (blob 54596d687b7292ca93c6e6e0b16cd5eb3f4b6b73). syncAnalyticsMatches writes one agency_analytics_attribution
 * row per booking with source = match.source, match_level = match.matchLevel, campaign_id / ad_group_id / ad_id
 * = winner?.campaignId / adGroupId / adId ?? null, attributed_at = booking.provider_created_at, plus columns
 * Agents does not mirror (evidence, conflict, conflict_sources, first_*, advertised_service, ...).
 * project() below copies only that field mapping; matching itself is never re-derived here.
 */

type Candidate = { source: string; campaignId: string | null; adGroupId: string | null; adId: string | null };
type Scenario = (typeof fixture.scenarios)[number];
const byKey = (key: string): Scenario => fixture.scenarios.find(s => s.key === key)!;
const ids = (key: string) => ({ appointment: `md5('appt-${key}')::uuid`, contact: `md5('contact-${key}')::uuid` });
const uuid = (v: string | null | undefined) => v ? `'${v}'::uuid` : 'null';
const entity = (suffix: string) => `20000000-0000-4000-8000-${suffix.padStart(12, '0')}`;

function project(s: Scenario) {
  const w = s.output.winner as Candidate | null;
  const owner = s.booking.client === 'other' ? other : client;
  const { appointment, contact } = ids(s.key);
  return `('${owner}',${contact},${appointment},'${s.output.source}','${s.output.matchLevel}',
    ${uuid(w?.campaignId)},${uuid(w?.adGroupId)},${uuid(w?.adId)},'${s.input.at}','${s.input.at}')`;
}

const day = '2025-03-05';
let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const appts = fixture.scenarios.map(s => `(${ids(s.key).appointment},${s.booking.client === 'other' ? "md5('ghl-other')::uuid" : "md5('ghl')::uuid"},
    ${ids(s.key).contact},'${s.booking.status}'::src.agency_appointment_status,'${s.input.at}'::timestamptz,false,'structured',${s.booking.cents ?? 'null'})`);
  await f.setup(`
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('ghl-other')::uuid,'${other}','ghl');
    insert into src.agency_campaign(id,source_account_id,name) values
      ('${entity('c1')}',md5('meta')::uuid,'Campaign one'),('${entity('c2')}',md5('meta')::uuid,'Campaign two'),
      ('${entity('cf')}',md5('other')::uuid,'Other client campaign');
    insert into src.agency_ad_group(id,campaign_id) values ('${entity('51')}','${entity('c1')}'),('${entity('52')}','${entity('c1')}'),
      ('${entity('53')}','${entity('c2')}'),('${entity('5f')}','${entity('cf')}');
    insert into src.agency_ad(id,ad_group_id) values ('${entity('a1')}','${entity('51')}'),('${entity('a2')}','${entity('52')}'),
      ('${entity('a3')}','${entity('53')}'),('${entity('af')}','${entity('5f')}');
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency)
      values (md5('meta')::uuid,'${entity('c1')}','${entity('52')}','${entity('a2')}','${day}',50,1,'USD');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,contact_id,status,provider_created_at,deleted,analytics_parse_status,analytics_price_cents)
      values ${appts.join(',')};
    insert into src.agency_analytics_attribution(client_id,contact_id,appointment_id,source,match_level,campaign_id,ad_group_id,ad_id,subject_at,attributed_at)
      values ${fixture.scenarios.map(project).join(',')};
  `);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function report(args: Record<string, unknown>) {
  const input = TOOL_SPECS.report.schema.parse({ client_id: client, from: day, to: day, name: 'ad_breakdown', ...args });
  return JSON.parse(serialize(await runTool(f.tx, 'report', input)));
}
const out = (key: string) => {
  const { source, matchLevel, conflictSources, winner } = byKey(key).output;
  const w = winner as Candidate | null;
  return { source, matchLevel, conflictSources, winner: w && [w.campaignId, w.adGroupId, w.adId] };
};
const sum = (...keys: string[]) => keys.reduce((a, k) => a + (byKey(k).booking.cents ?? 0), 0) / 100;

test('executed Platform outputs: latest in-window winner, hierarchy, conflicts, tag, staff note and no match', () => {
  expect(out('latest-meta-ad')).toEqual({ source: 'meta', matchLevel: 'exact', conflictSources: ['google'],
    winner: [entity('c1'), entity('52'), entity('a2')] });
  // Same instant and order: meta_lead sorts first, so the meta_ad candidate is the winner.
  expect(out('tie-ad-over-lead')).toEqual({ source: 'meta', matchLevel: 'exact', conflictSources: [],
    winner: [entity('c1'), entity('51'), entity('a1')] });
  // The 100-day-old ad is outside the 90-day lookback; the form lead carries a campaign only.
  expect(out('lead-campaign-only')).toEqual({ source: 'meta', matchLevel: 'exact', conflictSources: [],
    winner: [entity('c2'), null, null] });
  expect(out('google-beats-meta')).toMatchObject({ source: 'google', matchLevel: 'exact', conflictSources: ['meta'] });
  expect(out('ios-google')).toEqual({ source: 'google', matchLevel: 'exact', conflictSources: [], winner: null });
  expect(out('tag-meta-dm')).toEqual({ source: 'meta', matchLevel: 'tag', conflictSources: [], winner: null });
  expect(out('staff-dm')).toEqual({ source: 'meta', matchLevel: 'staff_note', conflictSources: [], winner: null });
  expect(out('future-only')).toEqual({ source: 'unmatched', matchLevel: 'none', conflictSources: [], winner: null });
  expect(out('returning')).toEqual({ source: 'returning_customer', matchLevel: 'none', conflictSources: [], winner: null });
  expect(byKey('other-client').output.winner).toMatchObject({ campaignId: entity('cf') });
});

test('ad_breakdown credits only stored exact Meta winners, at each level, and keeps the rest unmatched', async () => {
  // Credited: latest-meta-ad (C1/S2/A2), tie-ad-over-lead (C1/S1/A1), lead-campaign-only (C2, campaign only, unpriced).
  const unmatched = ['google-beats-meta', 'ios-google', 'tag-meta-dm', 'staff-dm', 'future-only', 'returning'];
  const campaign = await report({ level: 'campaign' });
  expect(campaign.rows.map((r: any) => [r.name, r.bookings, r.unpriced, r.bookingValue]).sort()).toEqual([
    ['Campaign one', 2, 0, sum('latest-meta-ad', 'tie-ad-over-lead')], ['Campaign two', 1, 1, 0]]);
  expect(campaign.unmatched).toEqual({ bookings: unmatched.length, unpriced: 0, bookingValue: sum(...unmatched) });
  for (const level of ['ad_set', 'ad'] as const) {
    const r = await report({ level });
    const child = level === 'ad_set' ? ['52', '51'] : ['a2', 'a1'];
    expect(r.rows.map((x: any) => [x.id, x.bookings, x.bookingValue])).toEqual([
      [entity(child[0]!), 1, sum('latest-meta-ad')], [entity(child[1]!), 1, sum('tie-ad-over-lead')]]);
    // The campaign-only winner has no ad set or ad, so it is unmatched below campaign level.
    expect(r.unmatched).toEqual({ bookings: unmatched.length + 1, unpriced: 1, bookingValue: sum(...unmatched) });
  }
  expect(campaign.basis).toMatch(/exact owned Meta matches only\. No inferred DM credit/);
});

test('status filters apply to the same stored rows', async () => {
  const cancelled = await report({ level: 'campaign', statuses: ['cancelled'] });
  // Campaign one stays listed for its spend, with no cancelled booking.
  expect(cancelled.rows.map((r: any) => [r.name, r.bookings])).toEqual([['Campaign one', 0], ['Campaign two', 1]]);
  expect(cancelled.unmatched).toEqual({ bookings: 0, unpriced: 0, bookingValue: 0 });
  const confirmed = await report({ level: 'ad', statuses: ['confirmed'] });
  expect(confirmed.rows.map((r: any) => [r.id, r.bookings])).toEqual([[entity('a2'), 1]]);
  expect(confirmed.unmatched.bookings).toBe(['google-beats-meta', 'tag-meta-dm', 'returning'].length);
});

test('named differences: source and level filter, unmirrored conflict, and other-client isolation', async () => {
  const asOwner = async <T,>(sql: string) => {
    await f.db.exec('set session authorization postgres');
    try { return (await f.db.query<T>(sql)).rows; } finally { await f.db.exec('set session authorization koup_ai_runtime'); }
  };
  // Reason 1: koup_data.meta_booking_matches keeps only source='meta', match_level='exact' rows with a campaign.
  // Google exact (gclid, iOS) and Meta tag / staff_note rows are stored by Platform but never credited.
  const stored = await asOwner<{ source: string; match_level: string; n: number }>(
    `select source, match_level, count(*)::int as n from src.agency_analytics_attribution where client_id = '${client}'
     group by 1,2 order by 1,2`);
  expect(stored).toEqual([
    { source: 'google', match_level: 'exact', n: 2 }, { source: 'meta', match_level: 'exact', n: 3 },
    { source: 'meta', match_level: 'staff_note', n: 1 }, { source: 'meta', match_level: 'tag', n: 1 },
    { source: 'returning_customer', match_level: 'none', n: 1 }, { source: 'unmatched', match_level: 'none', n: 1 }]);
  // Reason 2: Platform's conflict / conflict_sources / evidence / first_* columns are not mirrored, so the
  // conflicted latest-meta-ad booking is credited in full with no conflict signal in ad_breakdown.
  const columns = (await asOwner<{ column_name: string }>(`select column_name from information_schema.columns
    where table_schema = 'src' and table_name = 'agency_analytics_attribution'`)).map(r => r.column_name);
  expect(columns).toContain('match_level');
  for (const unmirrored of ['conflict', 'conflict_sources', 'evidence', 'first_campaign_id', 'advertised_service']) {
    expect(columns).not.toContain(unmirrored);
  }
  // Agents' own "Conflicts stay unallocated" covers several stored campaigns per booking, not Platform's flag.
  const ad = await report({ level: 'ad' });
  expect(ad.definitions.measures.bookingValue.attribution).toMatch(/Conflicts stay unallocated/);
  for (const row of [ad.totals, ...ad.rows]) expect(Object.keys(row).filter(k => /conflict/i.test(k))).toEqual([]);
  expect(ad.rows.find((r: any) => r.id === entity('a2'))).toMatchObject({ bookings: 1, bookingValue: sum('latest-meta-ad') });
  // Reason 3: the other client's exact winner is stored under its own client_id and campaign; it never reaches this client.
  const campaign = await report({ level: 'campaign' });
  expect(campaign.rows.map((r: any) => r.name)).not.toContain('Other client campaign');
  expect(campaign.totals.bookings + campaign.unmatched.bookings).toBe(fixture.scenarios.length - 1);
  await expect(report({ client_id: other, level: 'campaign' })).rejects.toThrow(/NOT_FOUND|scope|access/i);
});
