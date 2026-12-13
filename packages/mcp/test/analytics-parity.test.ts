import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

// Reconciliation of the current Agents readers against the rules in
// docs/DATA_ACCURACY.md and roadmap section 5, on one synthetic ledger.
// Agency timezone is America/New_York (UTC-5 on 2025-03-05).
//   UTC day 2025-03-05     = [03-05 00:00Z, 03-06 00:00Z)
//   Agency day 2025-03-05  = [03-05 05:00Z, 03-06 05:00Z)
// Expected values below are derived by hand from the rules, not read back from the code.

type Row = { key:string; status:string; created:string; deleted:boolean; parse:string; cents:number|null; label:string };
const ledger: Row[] = [
  // key        status       created (UTC)            deleted parse         cents  label
  {key:'exact-ad',  status:'confirmed', created:'2025-03-05 12:00Z', deleted:false, parse:'structured', cents:10000, label:'DM'},
  {key:'campaign',  status:'confirmed', created:'2025-03-05 13:00Z', deleted:false, parse:'review',     cents:5000,  label:'Website'},
  {key:'utc-only',  status:'new',       created:'2025-03-05 02:00Z', deleted:false, parse:'structured', cents:2000,  label:'DM'},
  {key:'agency-only',status:'showed',   created:'2025-03-06 02:00Z', deleted:false, parse:'structured', cents:3000,  label:''},
  {key:'cancelled', status:'cancelled', created:'2025-03-05 14:00Z', deleted:false, parse:'structured', cents:7000,  label:'DM'},
  {key:'deleted',   status:'confirmed', created:'2025-03-05 15:00Z', deleted:true,  parse:'structured', cents:9000,  label:'DM'},
  {key:'duplicate', status:'confirmed', created:'2025-03-05 16:00Z', deleted:false, parse:'structured', cents:4000,  label:'Website'},
  {key:'ambiguous', status:'confirmed', created:'2025-03-05 17:00Z', deleted:false, parse:'structured', cents:1100,  label:'Website'},
  {key:'set-conflict',status:'noshow',  created:'2025-03-05 18:00Z', deleted:false, parse:'structured', cents:1300,  label:'Website'},
  {key:'inferred',  status:'confirmed', created:'2025-03-05 19:00Z', deleted:false, parse:'structured', cents:1700,  label:'DM lead'},
  {key:'wrong-contact',status:'confirmed',created:'2025-03-05 20:00Z',deleted:false, parse:'structured', cents:1900,  label:''},
  {key:'foreign-ad',status:'confirmed', created:'2025-03-05 21:00Z', deleted:false, parse:'structured', cents:2300,  label:''},
  {key:'no-price',  status:'new',       created:'2025-03-05 22:00Z', deleted:false, parse:'structured', cents:null,  label:''},
];
// Attribution rows: (appointment, match level, campaign, ad set, ad, contact override)
const matches: [string,string,string,string|null,string|null,string?][] = [
  ['exact-ad','exact','C','S','A'],
  ['campaign','exact','C',null,null],
  ['cancelled','exact','C','S','A'],
  ['deleted','exact','C','S','A'],
  ['duplicate','exact','C','S','A'], ['duplicate','exact','C','S','A'],
  ['ambiguous','exact','C',null,null], ['ambiguous','exact','D',null,null],
  ['set-conflict','exact','C','S',null], ['set-conflict','exact','C','S2',null],
  ['inferred','inferred','C','S','A'],
  ['wrong-contact','exact','C','S','A','stranger'],
  ['foreign-ad','exact','F',null,null],
];

const day = '2025-03-05';
const cents = (...keys: string[]) => keys.reduce((s,k)=>s+(ledger.find(r=>r.key===k)!.cents ?? 0),0);
const dollars = (...keys: string[]) => cents(...keys)/100;

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const appts = ledger.map(r => `(md5('${r.key}')::uuid,md5('contact-${r.key}')::uuid,'${r.status}','${r.created}'::timestamptz,${r.deleted},
    '${r.parse}',${r.cents ?? 'null'},'${r.label}')`).join(',\n');
  const attribution = matches.map(([a,level,c,s,ad,contact]) => `('${client}',md5('contact-${contact ?? a}')::uuid,md5('${a}')::uuid,
    'meta','${level}',md5('${c}')::uuid,${s ? `md5('${s}')::uuid` : 'null'},${ad ? `md5('${ad}')::uuid` : 'null'})`).join(',\n');
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name) values
      (md5('C')::uuid,md5('meta')::uuid,'Owned'),(md5('D')::uuid,md5('meta')::uuid,'Second owned'),
      (md5('F')::uuid,md5('other')::uuid,'Foreign');
    insert into src.agency_ad_group(id,campaign_id) values (md5('S')::uuid,md5('C')::uuid),(md5('S2')::uuid,md5('C')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('A')::uuid,md5('S')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency)
      values (md5('meta')::uuid,md5('C')::uuid,md5('S')::uuid,md5('A')::uuid,'${day}',50,2,'USD');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,contact_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents,analytics_lead_source)
      select id,md5('ghl')::uuid,contact,status::src.agency_appointment_status,created,deleted,parse,price,label
      from (values ${appts}) v(id,contact,status,created,deleted,parse,price,label);
    insert into src.agency_analytics_attribution(client_id,contact_id,appointment_id,source,match_level,campaign_id,ad_group_id,ad_id)
      values ${attribution};
    insert into src.agency_square_connection values (md5('seller')::uuid,'production','active'),(md5('sandbox')::uuid,'sandbox','active');
    insert into src.agency_square_location values
      ('loc','${client}',md5('seller')::uuid,1,'America/New_York','2025-02-01','2025-02-01','2025-03-11'),
      ('sbx','${client}',md5('sandbox')::uuid,1,'America/New_York','2025-02-01','2025-02-01','2025-03-11');
    insert into src.agency_square_payment values
      ('loc','2025-03-05 12:30Z','COMPLETED','USD',10000),
      ('loc','2025-03-05 13:30Z','COMPLETED','CAD',4500),
      ('loc','2025-03-06 02:00Z','COMPLETED','USD',3000),
      ('loc','2025-03-05 03:00Z','COMPLETED','USD',777),
      ('loc','2025-03-05 14:00Z','FAILED','USD',8888),
      ('sbx','2025-03-05 12:00Z','COMPLETED','USD',99999);
    insert into src.agency_square_refund values ('loc','2025-03-05 18:00Z','COMPLETED','USD',2500);
  `);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function report(args: Record<string,unknown>) {
  const input = TOOL_SPECS.report.schema.parse({client_id:client, from:day, to:day, ...args});
  return JSON.parse(serialize(await runTool(f.tx,'report',input)));
}
const adBreakdown = (level: 'campaign'|'ad_set'|'ad', extra: Record<string,unknown> = {}) =>
  report({name:'ad_breakdown', level, ...extra});

// Agency day, all six statuses, deleted excluded.
const agencyDay = ['exact-ad','campaign','agency-only','cancelled','duplicate','ambiguous','set-conflict',
  'inferred','wrong-contact','foreign-ad','no-price'];
// UTC day, deleted and cancelled excluded.
const utcDay = ['exact-ad','campaign','utc-only','duplicate','ambiguous','set-conflict','inferred','wrong-contact',
  'foreign-ad','no-price'];
const unpriced = (keys: string[]) => keys.filter(k => { const r = ledger.find(x=>x.key===k)!; return r.parse!=='structured' || r.cents===null; });
const priced = (keys: string[]) => keys.filter(k => !unpriced([k]).length);

test('priced and unpriced bookings: only structured prices add value, and unpriced bookings are counted, never zero-valued silently', async () => {
  const ops = await report({name:'booking_breakdown', dimension:'status'});
  expect(ops).toMatchObject({total:utcDay.length, missing:unpriced(utcDay).length, amount:dollars(...priced(utcDay))});
  expect(unpriced(utcDay).sort()).toEqual(['campaign','no-price']);
  const campaign = await adBreakdown('campaign');
  const all = [...campaign.rows.flatMap((r: {bookings:number})=>[r.bookings]), campaign.unmatched.bookings].reduce((a,b)=>a+b,0);
  expect(all).toBe(agencyDay.length);
  expect(campaign.totals.unpriced + campaign.unmatched.unpriced).toBe(unpriced(agencyDay).length);
  expect(campaign.totals.bookingValue + campaign.unmatched.bookingValue).toBe(dollars(...priced(agencyDay)));
  expect(campaign.bookingCurrency).toBe('USD');
  expect(campaign.basis).toMatch(/unpriced/);
  expect(campaign.basis).not.toMatch(/revenue/i);
});

test('UTC operational day and Agency-timezone day select different bookings from the same ledger', async () => {
  const ops = await report({name:'booking_breakdown', dimension:'day'});
  expect(ops.groups).toEqual([{key:day, count:utcDay.length, amount:dollars(...priced(utcDay)), missing:unpriced(utcDay).length,
    dm:3, dmValue:dollars('exact-ad','utc-only','inferred'), dmMissing:0}]);
  expect(ops.basis).toMatch(/UTC/);
  // DM labels are a label count on the UTC series only, never an inferred credit.
  expect(ops.dm).toBe(utcDay.filter(k=>['dm','dm lead'].includes(ledger.find(r=>r.key===k)!.label.toLowerCase())).length);
  const campaign = await adBreakdown('campaign');
  expect(campaign.timezone).toBe('America/New_York');
  expect(campaign.totals.bookings + campaign.unmatched.bookings).toBe(agencyDay.length);
  // Each clock reconciles to booking_counts on the same clock.
  const utc = await report({name:'booking_counts', timezone:'UTC'});
  expect(utc.totals).toEqual({created:utcDay.length+1, cancelled:1, remaining:utcDay.length, deleted:1});
  const agency = await report({name:'booking_counts', timezone:'America/New_York'});
  expect(agency.totals).toEqual({created:agencyDay.length, cancelled:1, remaining:agencyDay.length-1, deleted:1});
  // Named reconciling items between the two clocks.
  expect(utcDay.filter(k=>!agencyDay.includes(k))).toEqual(['utc-only']);
  expect(agencyDay.filter(k=>!utcDay.includes(k))).toEqual(['agency-only','cancelled']);
  // The neighbouring UTC day holds the late-evening Agency booking.
  expect((await report({name:'booking_breakdown', dimension:'day', from:'2025-03-06', to:'2025-03-06'})).total).toBe(1);
});

test('cancelled bookings: ad_breakdown includes them by default and on request, booking_breakdown never does; deleted are always out', async () => {
  const all = await adBreakdown('ad');
  const ad = all.rows.find((r: {id:string}) => r.id);
  // Ad A: exact-ad, cancelled and the de-duplicated duplicate. Deleted and inferred are excluded.
  expect(all.rows).toHaveLength(1);
  expect(ad).toMatchObject({bookings:3, unpriced:0, bookingValue:dollars('exact-ad','cancelled','duplicate'), spend:50});
  expect(ad.bookingRoas).toBe(cents('exact-ad','cancelled','duplicate')/100/50);
  const onlyCancelled = await adBreakdown('ad', {statuses:['cancelled']});
  expect(onlyCancelled.totals).toMatchObject({bookings:1, bookingValue:dollars('cancelled')});
  expect(onlyCancelled.unmatched).toEqual({bookings:0, unpriced:0, bookingValue:0});
  const withoutCancelled = await adBreakdown('ad', {statuses:['new','confirmed','showed','noshow','invalid']});
  expect(withoutCancelled.totals).toMatchObject({bookings:2, bookingValue:dollars('exact-ad','duplicate')});
  const status = await report({name:'booking_breakdown', dimension:'status'});
  expect(status.groups.map((g: {key:string})=>g.key)).not.toContain('cancelled');
  // Deleted is excluded from every status filter.
  const confirmed = await adBreakdown('campaign', {statuses:['confirmed']});
  const confirmedKeys = agencyDay.filter(k => ledger.find(r=>r.key===k)!.status==='confirmed');
  expect(confirmed.totals.bookings + confirmed.unmatched.bookings).toBe(confirmedKeys.length);
});

test('exact ad-level matches vs unattributed bookings at each hierarchy level', async () => {
  // Campaign C owns: exact-ad, campaign (no child), cancelled, duplicate, set-conflict.
  const atCampaign = ['exact-ad','campaign','cancelled','duplicate','set-conflict'];
  const atSet = ['exact-ad','cancelled','duplicate'];
  const atAd = ['exact-ad','cancelled','duplicate'];
  for (const [level, keys] of [['campaign',atCampaign],['ad_set',atSet],['ad',atAd]] as const) {
    const r = await adBreakdown(level);
    const rest = agencyDay.filter(k=>!keys.includes(k));
    expect(r.totals).toMatchObject({bookings:keys.length, unpriced:unpriced(keys).length, bookingValue:dollars(...priced(keys))});
    expect(r.unmatched).toEqual({bookings:rest.length, unpriced:unpriced(rest).length, bookingValue:dollars(...priced(rest))});
  }
  const campaign = await adBreakdown('campaign');
  expect(campaign.rows).toHaveLength(1);
  expect(campaign.rows[0]).toMatchObject({name:'Owned', bookings:atCampaign.length, unpriced:1});
  // Non-exact (inferred) and contact-mismatched matches stay unattributed; there is no DM credit.
  expect(campaign.basis).toMatch(/No inferred DM credit/);
});

test('ambiguous, duplicate, foreign and contact-mismatched matches do not create attribution', async () => {
  // A booking matched exactly to two owned campaigns is not split or double counted.
  const campaign = await adBreakdown('campaign');
  expect(campaign.rows.map((r: {name:string})=>r.name)).toEqual(['Owned']);
  expect(campaign.rows.find((r: {name:string})=>r.name==='Second owned')).toBeUndefined();
  // The duplicate exact row counts once: campaign total equals distinct matched bookings.
  expect(campaign.totals.bookings).toBe(5);
  // A match to another client's campaign is not owned and is unmatched, not hidden.
  expect(campaign.unmatched.bookings).toBe(agencyDay.length - 5);
});

test('Square collections are grouped by currency, local day and production only, and stay separate from booking value', async () => {
  const before = await adBreakdown('campaign');
  const square = await report({name:'square_payments'});
  expect(square).toMatchObject({from:day, to:day, status:'covered'});
  // NY-local day: 12:30Z USD and 13:30Z CAD and 2025-03-06 02:00Z (21:00 local) USD; 03:00Z is the previous local day.
  expect(square.rows).toEqual([
    {currency:'CAD', payments:1, refunds:0, gross:'45.00', refunded:'0.00', netCollected:'45.00'},
    {currency:'USD', payments:2, refunds:1, gross:'130.00', refunded:'25.00', netCollected:'105.00'},
  ]);
  for (const row of square.rows) {
    expect(Object.keys(row).sort()).toEqual(['currency','gross','netCollected','payments','refunded','refunds']);
  }
  expect(square.basis).toMatch(/No ad, campaign or booking link/);
  await expect(report({name:'square_payments', level:'campaign'})).rejects.toThrow(/ad_breakdown/);
  await expect(report({name:'square_payments', statuses:['confirmed']})).rejects.toThrow(/status filters/);
  // Booking value is not altered by collections and never includes Square amounts.
  const after = await adBreakdown('campaign');
  expect(after.totals).toEqual(before.totals);
  expect(after.unmatched).toEqual(before.unmatched);
  expect(after.rows).toEqual(before.rows);
  expect(after.totals.bookingValue + after.unmatched.bookingValue).toBe(dollars(...priced(agencyDay)));
  // Definitions can warn about Square in prose. Check actual metric keys and measures.
  const collectionMetrics = new Set(['netCollected','gross','refunded','payments','refunds','squareCollected']);
  function collectionKeys(value: unknown): string[] {
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, child]) => collectionMetrics.has(key) ? [key] : collectionKeys(child));
  }
  const { definitions, ...values } = after;
  expect(collectionKeys(values)).toEqual([]);
  expect(Object.keys(definitions.measures).sort()).toEqual(['bookingRoas','bookingValue','spend','unmatchedBookingValue']);
  await expect(report({name:'square_payments', client_id:other})).rejects.toThrow(/NOT_FOUND/);
});
