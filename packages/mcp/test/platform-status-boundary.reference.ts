// Regenerates the "platform" output in platform-status-boundary.fixture.json by executing the pinned Platform
// Advanced Analytics readers over the fixture's synthetic bookings in an in-memory PGlite. This file is not a test and
// imports no Platform code statically. Provenance and the offline command are in platform-status-boundary.test.ts.
//
// What runs as Platform: loadAnalyticsPeriod (server/period.ts) and loadBookingPage (server/stored.ts), with
// bookingCte, the Agency-timezone booked day, selectedStatusSql and the outcome aggregates. parseAnalyticsSearch
// (search.ts) parses each scenario's statuses the way the URL does. What is synthetic here: the minimal DDL below,
// whose column types follow packages/database/src/schema at the pinned revision, the rows, and `sql`. `sql` is a
// postgres.js-compatible tagged template over PGlite, the same shape as report-fixture.ts. It nests fragments,
// binds other values as $n and decodes cooked template text like postgres.js. It holds no business rule.
import { PGlite } from '@electric-sql/pglite';

const src = process.env.PLATFORM_SRC!, fixturePath = process.env.FIXTURE!, out = process.env.OUT!;
const aa = `${src}/apps/platformWeb/src/modules/agency/features/advancedAnalytics`;
const { loadAnalyticsPeriod } = await import(`${aa}/server/period.ts`);
const { loadBookingPage } = await import(`${aa}/server/stored.ts`);
const { parseAnalyticsSearch } = await import(`${aa}/search.ts`);

type Booking = { key: string; status: string; created: string; deleted: boolean; parse: string | null; cents: string | null; matched: boolean };
type Scenario = { name: string; from: string; to: string; statuses: string[] | null; platform?: unknown };
const fixture: { timezone: string; bookings: Booking[]; scenarios: Scenario[] } = await Bun.file(fixturePath).json();

const db = new PGlite();
class Fragment {
  constructor(readonly parts: TemplateStringsArray, readonly values: unknown[]) {}
  bind(params: unknown[]): string {
    return this.values.reduce<string>((text, value, i) =>
      text + (value instanceof Fragment ? value.bind(params) : '$' + params.push(value)) + this.parts[i + 1], this.parts[0]!);
  }
  then(resolve: (rows: unknown[]) => void, reject: (error: unknown) => void) {
    const params: unknown[] = [];
    return db.query(this.bind(params), params).then(r => resolve(r.rows), reject);
  }
}
const sql = (parts: TemplateStringsArray, ...values: unknown[]) => new Fragment(parts, values);

const client = '10000000-0000-4000-8000-000000000001';
await db.exec(`
  create type agency_appointment_status as enum ('new','confirmed','showed','cancelled','noshow','invalid');
  create type agency_analytics_source as enum ('google','meta','website','unmatched','returning_customer');
  create type agency_analytics_match_level as enum ('exact','tag','staff_note','none');
  create table agency_setting (id integer primary key, reporting_timezone varchar(100) not null);
  create table agency_integration_mapping (id uuid primary key, client_id uuid, external_location_id varchar(255));
  create table agency_ghl_contact (id uuid primary key, integration_mapping_id uuid not null, external_id varchar(255), full_name text,
    email text, phone_number text, provider_created_at timestamptz, tags text[] not null default '{}', source text,
    attribution_source jsonb, last_attribution_source jsonb);
  create table agency_ghl_calendar (id uuid primary key, integration_mapping_id uuid not null, name varchar(500));
  create table agency_ghl_appointment (id uuid primary key, integration_mapping_id uuid not null, calendar_id uuid, contact_id uuid not null,
    status agency_appointment_status not null, title varchar(500), description text, notes text, assigned_user_external_id varchar(255),
    created_by_user_external_id varchar(255), created_by_source varchar(100), starts_at timestamptz not null,
    provider_created_at timestamptz not null, deleted boolean not null default false, analytics_price_cents bigint,
    analytics_category text, analytics_category_match_status varchar(30), analytics_service text, analytics_car text,
    analytics_deposit_status text, analytics_lead_source text, analytics_parse_status varchar(30),
    analytics_review_reasons text[] not null default '{}');
  create table agency_source_account (id uuid primary key, client_id uuid, platform text);
  create table agency_campaign (id uuid primary key, source_account_id uuid, name text, campaign_type text);
  create table agency_ad_group (id uuid primary key, campaign_id uuid, name text, destination_type text);
  create table agency_ad (id uuid primary key, ad_group_id uuid, name text);
  create table agency_lead (id uuid primary key, source_account_id uuid, form_answers jsonb, occurred_at timestamptz, email text, phone_number text);
  create table agency_analytics_attribution (id uuid primary key default gen_random_uuid(), client_id uuid not null, contact_id uuid not null,
    appointment_id uuid, source agency_analytics_source not null, match_level agency_analytics_match_level not null,
    evidence varchar(255) not null, conflict boolean not null default false,
    conflict_sources agency_analytics_source[] not null default '{}', google_click_id uuid, campaign_id uuid, ad_group_id uuid,
    ad_id uuid, meta_lead_id uuid, keyword_text text, first_source agency_analytics_source, first_campaign_id uuid,
    first_ad_group_id uuid, first_ad_id uuid, first_keyword_text text, first_touch_at timestamptz, advertised_service text);
  create table agency_analytics_campaign_service (campaign_id uuid, client_id uuid, service text);
  create table agency_sales_commission_v2_setting (client_id uuid, attribution_mode text);
  create table agency_salesperson (client_id uuid, external_user_id varchar(255), display_name text, provider_name text);
  create table agency_google_performance_daily (source_account_id uuid, campaign_id uuid, date date, spend numeric, clicks integer);
  create table agency_ad_performance_daily (source_account_id uuid, campaign_id uuid, ad_group_id uuid, ad_id uuid, date date,
    spend numeric, link_clicks integer, meta_lead_forms integer);
  insert into agency_setting values (2,'UTC'),(1,'${fixture.timezone}');
  insert into agency_integration_mapping values (md5('ghl')::uuid,'${client}','loc');
  insert into agency_source_account values (md5('meta')::uuid,'${client}','facebook');
  insert into agency_campaign values (md5('C')::uuid,md5('meta')::uuid,'Owned',null);
  insert into agency_ad_group values (md5('S')::uuid,md5('C')::uuid,'Set',null);
  insert into agency_ad values (md5('A')::uuid,md5('S')::uuid,'Ad');
`);
for (const b of fixture.bookings) {
  await db.query(`insert into agency_ghl_contact(id,integration_mapping_id,external_id,provider_created_at)
    values (md5('contact-'||$1)::uuid,md5('ghl')::uuid,$1,$2)`, [b.key, b.created]);
  await db.query(`insert into agency_ghl_appointment(id,integration_mapping_id,contact_id,status,starts_at,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents,analytics_car)
    values (md5($1)::uuid,md5('ghl')::uuid,md5('contact-'||$1)::uuid,$2::agency_appointment_status,$3,$3,$4,$5,$6::bigint,'Sedan')`,
    [b.key, b.status, b.created, b.deleted, b.parse, b.cents]);
  if (b.matched) await db.query(`insert into agency_analytics_attribution(client_id,contact_id,appointment_id,source,match_level,evidence,
      campaign_id,ad_group_id,ad_id) values ($1,md5('contact-'||$2)::uuid,md5($2)::uuid,'meta','exact','synthetic',md5('C')::uuid,
      md5('S')::uuid,md5('A')::uuid)`, [client, b.key]);
}
const keyOf = new Map(fixture.bookings.map(b => [new Bun.CryptoHasher('md5').update(b.key).digest('hex')
  .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), b.key]));

const capture = { dm: [], form: [] };
for (const s of fixture.scenarios) {
  const search = parseAnalyticsSearch({ clientId: client, from: s.from, to: s.to, view: 'sales',
    ...(s.statuses ? { statuses: s.statuses.join(',') } : {}) }, '2025-03-31');
  const range = { from: s.from, to: s.to };
  const period = await loadAnalyticsPeriod(sql, client, fixture.timezone, range, capture, search);
  const page = await loadBookingPage(sql, client, range, capture, search, { page: 1, limit: 100 });
  s.platform = {
    statuses: search.statuses,
    totalBookings: period.metrics.totalBookings, bookingStatuses: period.metrics.bookingStatuses,
    expectedCents: period.metrics.expectedCents, priceReview: period.revenue.totalPriceReview,
    revenueBookings: period.revenue.bookings, revenueExpectedCents: period.revenue.expectedCents,
    // PGlite decodes int8 as a number. postgres.js returns a string, so the row price is written as one.
    rows: page.rows.map((r: { id: string; status: string; bookedDate: string; priceCents: string | number | null; matchLevel: string }) =>
      ({ key: keyOf.get(r.id), status: r.status, bookedDate: r.bookedDate,
        priceCents: r.priceCents === null ? null : String(r.priceCents), matchLevel: r.matchLevel }))
      .sort((a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key)),
  };
}
await db.close();
await Bun.write(out, JSON.stringify(fixture, null, 1) + '\n');
