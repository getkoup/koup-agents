import { afterAll, beforeAll, expect, test } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, reportFixture } from './report-fixture';
import fixture from './platform-status-boundary.fixture.json';

/*
 * Selected statuses, unpriced bookings and the Agency-midnight boundary: Agents ad_breakdown (matched + unmatched)
 * against outputs of the pinned Platform Advanced Analytics readers on the same synthetic bookings. Offline PGlite
 * only. This is not a live parity claim. Each scenario's "platform" block was produced by Platform code.
 *
 * Provenance of platform-status-boundary.fixture.json ("platform" of each scenario):
 *   repo      koup-platform, read only, revision 22600e6233ee17575c73b83b0a3eeebb3ee7cc4e
 *   executed  apps/platformWeb/src/modules/agency/features/advancedAnalytics/
 *               server/period.ts  loadAnalyticsPeriod -> metrics.totalBookings, bookingStatuses, expectedCents,
 *                                 revenue.totalPriceReview (blob aaa3972e6c64a7d0b9f87e2e4b32405dde8217ec)
 *               server/stored.ts  bookingCte, bookingCreatedDay, selectedStatusSql, loadBookingPage -> rows
 *                                 (blob 74fa7ec308e1d77a8afbc5bebaba89971f4edd19)
 *               search.ts         parseAnalyticsSearch -> statuses (blob 581f427a2789174cda11dbf19ee8d3df9d8567a3)
 *             with their runtime closure at the same revision: server/scope.ts e2e21136, server/serviceLabels.ts
 *             c1659489, server/metaLeads.ts 248ba7f9, calculations.ts e8a5d392, dashboard/bookingSource.ts 8ec6284d,
 *             dashboard/leadClassification.ts f2489526, salesCommissions/calculations.ts 91a46a99,
 *             packages/agency/src/money.ts eacb940d, appointmentText.ts b7249b08 and package.json, zod 4.4.3.
 *   synthetic platform-status-boundary.reference.ts: minimal DDL typed from packages/database/src/schema, the rows,
 *             and a postgres.js-shaped tag over PGlite. No Platform migration, worker, service, DB or network.
 *   search    view 'sales' (skips page-only reads). Bookings totals do not depend on the view.
 * From the Agents root, with PLATFORM_REPO set to a local Platform checkout and dependencies installed. Run offline
 * in a disposable shell. Bun 1.3.14.
(
set -e
R=22600e6233ee17575c73b83b0a3eeebb3ee7cc4e
T="$PWD/packages/mcp/test"
D=$(mktemp -d); A=apps/platformWeb/src/modules/agency/features
for p in $A/advancedAnalytics/server/{period,stored,scope,serviceLabels,metaLeads}.ts \
    $A/advancedAnalytics/{calculations,search,readModels}.ts $A/dashboard/{bookingSource,leadClassification}.ts \
    $A/salesCommissions/calculations.ts packages/agency/src/{money,appointmentText}.ts packages/agency/package.json; do
  mkdir -p "$D/src/$(dirname "$p")"
  GIT_NO_LAZY_FETCH=1 git -C "${PLATFORM_REPO:?Set PLATFORM_REPO}" show "$R:$p" > "$D/src/$p"
done
mkdir -p "$D/deps" && cd "$D/deps" && echo '{"dependencies":{"zod":"4.4.3"}}' > package.json
unshare -rn bun install --ignore-scripts
mkdir -p node_modules/@koup && ln -s "$D/src/packages/agency" node_modules/@koup/agency && ln -s "$D/deps/node_modules" "$D/src/node_modules"
cd "$T/../../.."
unshare -rn env -i PATH="$PATH" HOME="$D" PLATFORM_SRC="$D/src" FIXTURE="$T/platform-status-boundary.fixture.json" \
  OUT="$D/regenerated.json" bun --no-env-file --no-install "$T/platform-status-boundary.reference.ts"
cmp "$D/regenerated.json" "$T/platform-status-boundary.fixture.json"
)
 */

type Booking = (typeof fixture.bookings)[number];
type Scenario = (typeof fixture.scenarios)[number];
type Amounts = { bookings: number; unpriced: number; bookingValue: number };
const byName = (name: string): Scenario => fixture.scenarios.find(s => s.name === name)!;
const sql = (v: string | null) => v === null ? 'null' : `'${v.replaceAll("'", "''")}'`;
const days = [...new Set(fixture.scenarios.flatMap(s => [s.from, s.to]))];

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const appointments = fixture.bookings.map((b: Booking) => `(md5(${sql(b.key)})::uuid,md5('ghl')::uuid,md5(${sql('contact-' + b.key)})::uuid,
    '${b.status}','${b.created}',${b.deleted},${sql(b.parse)},${b.cents ?? 'null'})`).join(',');
  const matches = fixture.bookings.filter((b: Booking) => b.matched).map((b: Booking) => `('${client}',md5(${sql('contact-' + b.key)})::uuid,
    md5(${sql(b.key)})::uuid,'meta','exact',md5('C')::uuid,md5('S')::uuid,md5('A')::uuid)`).join(',');
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name) values (md5('C')::uuid,md5('meta')::uuid,'Owned');
    insert into src.agency_ad_group(id,campaign_id) values (md5('S')::uuid,md5('C')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('A')::uuid,md5('S')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency)
      values ${days.map(d => `(md5('meta')::uuid,md5('C')::uuid,md5('S')::uuid,md5('A')::uuid,'${d}',10,1,'USD')`).join(',')};
    insert into src.agency_ghl_appointment(id,integration_mapping_id,contact_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents) values ${appointments};
    insert into src.agency_analytics_attribution(client_id,contact_id,appointment_id,source,match_level,campaign_id,ad_group_id,ad_id)
      values ${matches};
  `);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function agents(s: Pick<Scenario, 'from' | 'to'>, statuses?: string[] | null) {
  const input = TOOL_SPECS.report.schema.parse({ client_id: client, name: 'ad_breakdown', level: 'campaign', from: s.from, to: s.to,
    ...(statuses ? { statuses } : {}) });
  const out = JSON.parse(serialize(await runTool(f.tx, 'report', input)));
  const sum = (k: keyof Amounts) => out.totals[k] + out.unmatched[k];
  return { out, all: { bookings: sum('bookings'), unpriced: sum('unpriced'), cents: Math.round(sum('bookingValue') * 100) } };
}
const platformAll = (s: Scenario) => ({ bookings: s.platform.totalBookings, unpriced: s.platform.priceReview, cents: Number(s.platform.expectedCents) });

test('fixture records the Platform reader effects on selection, price and the Agency day', () => {
  const all = byName('all statuses by default').platform;
  expect(all.statuses).toEqual([...BOOKING_STATUSES]);
  // Deleted, the previous local day's last instant and the next local midnight are outside the 2025-03-05 cohort.
  expect(all.rows.map(r => r.key)).not.toContain('deleted');
  expect(all.rows.map(r => r.key)).toEqual(expect.arrayContaining(['local midnight', 'last instant of local day']));
  expect(byName('previous local day').platform.rows.map(r => [r.key, r.bookedDate]))
    .toEqual([['last instant of previous local day', '2025-03-04']]);
  expect(byName('next local day').platform.rows.map(r => [r.key, r.bookedDate])).toEqual([['next local midnight', '2025-03-06']]);
  // Only a structured parse carries a price. A stored price behind another parse status is withheld. $0 is a price.
  const price = Object.fromEntries(all.rows.map(r => [r.key, r.priceCents]));
  expect(price).toMatchObject({ 'price not structured': null, 'legacy, no price': null, 'never parsed': null, 'genuine zero': '0' });
});

test('matched plus unmatched ad_breakdown equals the Platform cohort for all and selected statuses and each day', async () => {
  for (const s of fixture.scenarios.filter(s => s.name !== 'structured without price, isolated')) {
    const { out, all } = await agents(s, s.statuses);
    expect([s.name, out.statuses]).toEqual([s.name, s.platform.statuses]);
    expect([s.name, all]).toEqual([s.name, platformAll(s)]);
    // The exact owned matches are the same bookings Platform shows with match level exact.
    expect([s.name, out.totals.bookings]).toEqual([s.name, s.platform.rows.filter(r => r.matchLevel === 'exact').length]);
  }
});

test('each single selected status reconciles to the Platform per-status count on the Agency day', async () => {
  const s = byName('all statuses by default');
  for (const status of BOOKING_STATUSES) {
    const rows = s.platform.rows.filter(r => r.status === status);
    const { all } = await agents(s, [status]);
    expect([status, all.bookings]).toEqual([status, s.platform.bookingStatuses[status]]);
    expect([status, all.cents]).toEqual([status, rows.reduce((t, r) => t + Number(r.priceCents ?? 0), 0)]);
  }
});

test('reconciling item: a structured booking without a stored price is unpriced in Agents but priced at $0 by Platform', async () => {
  // Isolated on its own day. Platform's page row shows no price, yet its unpriced (price review) count excludes it because
  // that count tests parse status only. Agents counts a missing structured price as unpriced. Neither adds value.
  const s = byName('structured without price, isolated');
  expect(s.platform).toMatchObject({ totalBookings: 1, expectedCents: '0', priceReview: 0 });
  expect(s.platform.rows).toEqual([expect.objectContaining({ key: 'structured without price', priceCents: null })]);
  const { all } = await agents(s, s.statuses);
  expect(all).toEqual({ bookings: 1, unpriced: 1, cents: 0 });
  expect(all.unpriced - s.platform.priceReview).toBe(1);
});
