import { afterAll, beforeAll, expect, test } from 'bun:test';
import { bookingRecords } from '@koup-agents/db';
import type { BookingOverview } from '@koup-agents/contracts';
import { TOOL_SPECS } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

// Multi-day DM bookings from one ordinary booking_breakdown request per page.
// Synthetic UTC ledger for the week 2025-03-03..2025-03-09. Expected values are derived by hand.
//   key            created (UTC)                  status      deleted parse        cents  label
const ledger: [string,string,string,boolean,string,number|null,string|null][] = [
  ['before',      '2025-03-02 23:59:59.999999Z', 'confirmed', false, 'structured', 9900, 'DM'],
  ['midnight',    '2025-03-03 00:00Z',           'new',       false, 'structured', 1000, 'DM'],
  ['lead-zero',   '2025-03-04 10:00Z',           'confirmed', false, 'structured', 0,    ' dm lead '],
  ['review',      '2025-03-04 11:00Z',           'showed',    false, 'review',     2500, 'DM'],
  ['website',     '2025-03-04 12:00Z',           'confirmed', false, 'structured', 4000, 'Website'],
  ['plural',      '2025-03-04 13:00Z',           'confirmed', false, 'structured', 100,  'DMs'],
  ['hyphen',      '2025-03-04 14:00Z',           'noshow',    false, 'structured', 300,  'dm-lead'],
  ['cancelled',   '2025-03-06 09:00Z',           'cancelled', false, 'structured', 7000, 'DM'],
  ['deleted',     '2025-03-06 10:00Z',           'confirmed', true,  'structured', 8000, 'DM'],
  ['web-unpriced','2025-03-06 11:00Z',           'confirmed', false, 'structured', null, 'Website'],
  ['unlabeled',   '2025-03-06 12:00Z',           'confirmed', false, 'structured', 700,  null],
  ['dm-unpriced', '2025-03-07 08:00Z',           'confirmed', false, 'structured', null, 'DIRECT MESSAGE'],
  ['last',        '2025-03-09 23:59:59.999999Z', 'new',       false, 'structured', 500,  'Direct Message '],
  ['after',       '2025-03-10 00:00Z',           'new',       false, 'structured', 600,  'DM'],
];
const week = {from:'2025-03-03', to:'2025-03-09'};
// 2025-03-05 and 2025-03-08 hold no bookings and must stay absent, never zero rows.
const days = [
  {key:'2025-03-03', count:1, amount:10, missing:0, dm:1, dmValue:10, dmMissing:0},
  {key:'2025-03-04', count:5, amount:44, missing:1, dm:2, dmValue:0,  dmMissing:1},
  {key:'2025-03-06', count:2, amount:7,  missing:1, dm:0, dmValue:0,  dmMissing:0},
  {key:'2025-03-07', count:1, amount:0,  missing:1, dm:1, dmValue:0,  dmMissing:1},
  {key:'2025-03-09', count:1, amount:5,  missing:0, dm:1, dmValue:5,  dmMissing:0},
];
const periodTotals = {total:10, amount:66, missing:3, dm:5, dmValue:15, dmMissing:2, unlabeled:1};
const totals = {...periodTotals, groupCount:5};

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const rows = ledger.map(([key,created,status,deleted,parse,cents,label]) =>
    `(md5('${key}')::uuid,md5('ghl')::uuid,'${status}','${created}'::timestamptz,${deleted},'${parse}',${cents ?? 'null'},${label===null ? 'null' : `'${label}'`})`);
  await f.setup(`
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('foreign')::uuid,'${other}','ghl');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents,analytics_lead_source)
      select id,mapping,status::src.agency_appointment_status,created,deleted,parse,price,label
      from (values ${rows.join(',\n')},
        (md5('foreign-dm')::uuid,md5('foreign')::uuid,'confirmed','2025-03-06 13:00Z'::timestamptz,false,'structured',5500,'DM')
      ) v(id,mapping,status,created,deleted,parse,price,label)`);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

type Out = BookingOverview & {basis:string};
async function report(options: Record<string, unknown> = {}): Promise<Out> {
  const args = TOOL_SPECS.report.schema.parse({client_id:client, name:'booking_breakdown', ...week, ...options});
  const text = serialize(await runTool(f.tx,'report',args));
  expect(text).not.toContain('"truncated"');
  expect(text).not.toContain(other);
  return JSON.parse(text) as Out;
}
const sorted = (o: object) => Object.keys(o).sort();
const counted = async <T>(run: () => Promise<T>) => {
  const query = f.db.query.bind(f.db);
  let n = 0;
  f.db.query = ((...a: Parameters<typeof query>) => { n++; return query(...a); }) as typeof f.db.query;
  try { return {result: await run(), statements: n}; } finally { f.db.query = query; }
};

test('one ordinary week request returns every observed UTC day with DM fields and full-period totals', async () => {
  const {result, statements} = await counted(() => report({dimension:'day'}));
  expect(result).toMatchObject({name:'booking_breakdown', client:'First', dimension:'day', ...week, ...totals, offset:0, nextOffset:null});
  expect(result.groups).toEqual(days);
  // Absent days are not invented, and the day key stays the UTC day.
  expect(result.groups.map(g => g.key)).not.toContain('2025-03-05');
  expect(result.groups.map(g => g.key)).not.toContain('2025-03-08');
  // Day groups reconcile exactly with the top-level totals.
  for (const k of ['count','amount','missing','dm','dmValue','dmMissing'] as const)
    expect(result.groups.reduce((s,g) => s+g[k]!,0)).toBe(k==='count' ? result.total : result[k]);
  // One request, no per-day reads: the week costs the same statements as a single day.
  const single = await counted(() => report({dimension:'day', from:'2025-03-04', to:'2025-03-04'}));
  expect(statements).toBe(single.statements);
  expect(single.result).toMatchObject({total:5, dm:2, dmValue:0, dmMissing:1, groups:[days[1]]});
  expect(result.basis).toMatch(/UTC/);
});

test('UTC midnight boundaries are half-open and match per-day requests', async () => {
  for (const g of days) {
    const one = await report({dimension:'day', from:g.key, to:g.key});
    expect(one).toMatchObject({total:g.count, amount:g.amount, missing:g.missing, dm:g.dm, dmValue:g.dmValue, dmMissing:g.dmMissing, groups:[g]});
  }
  expect((await report({dimension:'day', from:'2025-03-02', to:'2025-03-02'})).groups).toEqual([
    {key:'2025-03-02', count:1, amount:99, missing:0, dm:1, dmValue:99, dmMissing:0}]);
  expect((await report({dimension:'day', from:'2025-03-10', to:'2025-03-10'})).groups).toEqual([
    {key:'2025-03-10', count:1, amount:6, missing:0, dm:1, dmValue:6, dmMissing:0}]);
  // An empty day is absent with zero totals, not a zero-valued group.
  expect(await report({dimension:'day', from:'2025-03-05', to:'2025-03-05'})).toMatchObject({
    total:0, dm:0, dmValue:0, dmMissing:0, groups:[], groupCount:0, nextOffset:null});
});

test('missing price differs from a structured zero price, and only normalized DM labels count', async () => {
  const day = (await report({dimension:'day'})).groups.find(g => g.key==='2025-03-04')!;
  // ' dm lead ' with 0 cents is priced at zero; 'DM' under review is unpriced; 'DMs' and 'dm-lead' are not DM.
  expect(day).toEqual({key:'2025-03-04', count:5, amount:44, missing:1, dm:2, dmValue:0, dmMissing:1});
  const source = await report({dimension:'source'});
  expect(source).toMatchObject(periodTotals);
  const keys = source.groups.map(g => g.key);
  expect(keys).toEqual(expect.arrayContaining(['dm','dm lead','direct message','dms','dm-lead','website','']));
  // Non-day group shapes are unchanged.
  for (const dimension of ['source','status','service'] as const) {
    const r = await report({dimension});
    expect(r).toMatchObject(periodTotals);
    for (const g of r.groups) expect(sorted(g)).toEqual(['amount','count','key','missing']);
  }
  expect((await report({dimension:'status'})).groups.map(g => g.key)).not.toContain('cancelled');
});

test('deleted, cancelled and another client never count, and statuses stay rejected', async () => {
  const r = await report({dimension:'day'});
  expect(r.groups.find(g => g.key==='2025-03-06')).toEqual(days[2]);
  await expect(report({dimension:'day', statuses:['confirmed']})).rejects.toThrow(/INVALID|Group bookings/);
  await expect(report({dimension:'week'})).rejects.toThrow();
});

test('paging keeps full-period totals and walks every observed day once', async () => {
  const seen: typeof days = [];
  let offset: number | null = 0;
  let pages = 0;
  while (offset !== null) {
    const page: Out = await report({dimension:'day', limit:2, offset});
    expect(page).toMatchObject({...totals, offset});
    seen.push(...page.groups as typeof days);
    offset = page.nextOffset;
    pages++;
  }
  expect(pages).toBe(3);
  expect(seen).toEqual(days);
});

test('detail eligibility for a day key matches the day group', async () => {
  const a = {clientId:client, ...week, dimension:'day' as const, offset:0, limit:20};
  for (const g of days) {
    const page = await bookingRecords(f.tx as never, {...a, key:g.key});
    expect(page.rows).toHaveLength(g.count);
    expect(page.rows.filter(r => r.value===null)).toHaveLength(g.missing);
  }
});

test('creative upload groups and plain outputs carry no DM fields', async () => {
  await f.setup(`insert into app.agent(id,name,kind,access_group,description,sort) values ('meta_manager','Meta','ai','analyst','Test',2);
    insert into app.agent_tool values ('meta_manager','report');
    insert into src.agent_task(id,client_id,title,stage,video_count,created_at)
      values (md5('sample-task')::uuid,'${client}','Sample creative','done',1,'2025-03-04 12:00Z')`);
  const uploads = JSON.parse(serialize(await runTool(f.tx,'report',
    TOOL_SPECS.report.schema.parse({client_id:client, name:'creative_uploads'})))) as {groups:object[]};
  expect(uploads).not.toHaveProperty('dmMissing');
  expect(uploads.groups).toHaveLength(1);
  for (const g of uploads.groups) expect(sorted(g)).toEqual(['amount','count','key','missing']);
});

test('out-of-scope client, revoked client access and revoked token are refused; flexible queries off still permits the report', async () => {
  await expect(report({dimension:'day', client_id:other})).rejects.toThrow(/NOT_FOUND/);
  try {
    await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}')
      on conflict(user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
    expect((await report({dimension:'day'})).groups).toEqual(days);
    await expect(runTool(f.tx,'query_data',{view:'appointments'})).rejects.toThrow(/ACCESS_DENIED|Query access/);
    await f.setup(`delete from app.user_client_access where client_id='${client}' and user_id=md5('user')::uuid`);
    await expect(report({dimension:'day'})).rejects.toThrow(/NOT_FOUND/);
    await f.setup(`insert into app.user_client_access(user_id,client_id) values (md5('user')::uuid,'${client}');
      update app.run_token set revoked_at=now()`);
    await expect(report({dimension:'day'})).rejects.toThrow(/TOKEN_INVALID/);
  } finally {
    await f.setup(`update app.run_token set revoked_at=null; update app.specialist_access set disabled_tools='{}';
      insert into app.user_client_access(user_id,client_id) values (md5('user')::uuid,'${client}') on conflict do nothing`);
  }
  expect((await report({dimension:'day'})).groups).toEqual(days);
});
