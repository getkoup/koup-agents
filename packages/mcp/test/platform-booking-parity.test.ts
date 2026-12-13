import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, reportFixture } from './report-fixture';
import { PLATFORM_BOOKINGS as rows } from './platform-booking-parity.fixture';

// Booking reconciliation against stored fields that pinned Platform parsers produced from synthetic texts
// (provenance and regeneration in the fixture). Agents never parses text: it reads the projected columns
// through its scoped views. Offline PGlite only. This shows what Agents reports for those stored values,
// not that a live Platform database holds them.
const byName = (name: string) => rows.find(r => r.name === name)!;
const sql = (v: string | null) => v === null ? 'null' : `'${v.replaceAll("'", "''")}'`;

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_service,analytics_lead_source,analytics_parse_status,analytics_price_cents) values ` +
    rows.map(({ name, stored: s }) => `(md5(${sql(name)})::uuid,md5('contact')::uuid,md5('ghl')::uuid,'confirmed',
      '2025-03-08 12:00Z',false,${sql(s.analytics_service)},${sql(s.analytics_lead_source)},${sql(s.analytics_parse_status)},
      ${s.analytics_price_cents ?? 'null'})`).join(','));
}, 20_000);
afterAll(async () => { await f?.db.close(); });

async function report(dimension: string) {
  const input = TOOL_SPECS.report.schema.parse({ client_id:client, name:'booking_breakdown', from:'2025-03-08', to:'2025-03-08', dimension });
  return JSON.parse(serialize(await runTool(f.tx, 'report', input)));
}

test('Platform parse effects recorded in the fixture', () => {
  expect(rows.map(r => [r.name, r.status, r.stored.analytics_price_cents])).toEqual([
    ['structured', 'structured', '120000'],
    ['notes fallback, sum price', 'structured', '95000'],
    ['description wins over notes', 'legacy_description', null],
    ['zero price', 'structured', '0'],
    ['missing price', 'invalid_structure', null],
    ['invalid price', 'invalid_structure', null],
    ['duplicate price', 'invalid_structure', null],
    ['priced, missing category', 'invalid_structure', '25000'],
    ['legacy', 'legacy_description', null],
    ['missing description', 'missing_description', null],
    ['non-DM label containing DM', 'structured', '50000'],
  ]);
  // Notes are read only when description is blank. Structured notes behind a legacy description are lost.
  expect(byName('notes fallback, sum price').usedNotes).toBe(true);
  expect(byName('description wins over notes')).toMatchObject({ usedNotes:false, reviewReasons:['legacy_description'] });
  // A duplicate Price parses its first value but stores no price.
  expect(byName('duplicate price')).toMatchObject({ priceCents:'30000', duplicateFields:['price'] });
  expect(byName('invalid price')).toMatchObject({ priceStatus:'invalid', reviewReasons:['invalid_price'] });
  expect(byName('missing price')).toMatchObject({ priceStatus:'missing', reviewReasons:['missing_price'] });
  // Vehicle and deposit are free text, stored as-is. Deposit never changes the price.
  expect(byName('structured').stored).toMatchObject({ analytics_car:'Sedan', analytics_deposit_status:'Paid' });
  expect(byName('notes fallback, sum price').stored.analytics_deposit_status).toBe('Deposit taken');
});

test('booking_breakdown counts priced and unpriced bookings, value and DM labels from the stored fields', async () => {
  const out = await report('source');
  // Priced only when parse status is structured: 1200 + 950 + 0 + 500.
  expect(out).toMatchObject({ total:11, amount:2650, missing:7, dm:5, dmValue:2150, dmMissing:2, unlabeled:3 });
  expect(Object.fromEntries(out.groups.map((g: {key:string;count:number;amount:number;missing:number}) =>
    [g.key, [g.count, g.amount, g.missing]]))).toEqual({
    // Lower-cased trimmed labels. Exact 'dm', 'dm lead', 'direct message' only. 'instagram dm' is not DM.
    'dm':[3,1200,2], 'dm lead':[1,950,0], 'direct message':[1,0,0],
    'google':[1,0,1], 'instagram':[1,0,1], 'instagram dm':[1,500,0], '':[3,0,3],
  });
  // $0 is priced (not missing) and adds nothing. A price stored with invalid_structure is unpriced in Agents.
  expect(byName('priced, missing category').stored.analytics_price_cents).toBe('25000');
  const services = Object.fromEntries((await report('service')).groups.map((g: {key:string;count:number;amount:number;missing:number}) =>
    [g.key, [g.count, g.amount, g.missing]]));
  expect(services).toMatchObject({ 'Ceramic coating':[1,0,0], 'Detail':[1,0,1], 'Full tint':[2,500,1], '':[3,0,3] });
});

test('scoped appointments expose service independently of price and withhold raw booking details', async () => {
  const view = 'appointments';
  const detail = TOOL_SPECS.describe_data.schema.parse({ client_id:client, view });
  const schema = JSON.parse(serialize(await runTool(f.tx, 'describe_data', detail)));
  const fields = schema.views[0].columns.map((c: { name:string }) => c.name);
  const query = (columns: string[]) => runTool(f.tx, 'query_data', TOOL_SPECS.query_data.schema.parse({
    view, columns, filters:[{column:'client_id', op:'eq', value:client}],
  }));

  // Category is queryable. We did not run Platform category matching, so it stays null in this fixture.
  const columns = ['analytics_service', 'analytics_category', 'booking_value_cents'];
  expect(fields).toEqual(expect.arrayContaining(columns));
  const result = JSON.parse(serialize(await query(columns)));
  expect(result.rows).toContainEqual(['Ceramic tint', null, 120000]);
  expect(result.rows).toContainEqual(['Ceramic coating', null, 0]);
  // Detail has a stored 25000 cents but a failed parse. Only the price is withheld.
  expect(result.rows).toContainEqual(['Detail', null, null]);
  for (const field of ['description','notes','analytics_car','analytics_deposit_status','analytics_review_reasons',
    'analytics_parse_status','analytics_price_cents','analytics_category_match_status','analytics_expected_cents',
    'analytics_actual_cents','analytics_missed_cents']) {
    expect(fields).not.toContain(field);
    await expect(query([field])).rejects.toThrow(`Unknown column ${field}`);
  }
});
