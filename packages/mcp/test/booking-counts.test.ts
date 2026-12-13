import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { BookingCountsReport } from '@koup-agents/contracts';
import { z } from 'zod/v4';
import { TOOL_SPECS, bookingCountsSchema } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    update src.agency_integration_mapping set timezone='America/Denver';
    insert into src.agency_integration_mapping (id,client_id,provider,timezone) values
      (md5('second')::uuid,'${client}','ghl','America/Denver'),
      (md5('foreign')::uuid,'${other}','ghl','Asia/Kolkata');
    insert into src.agency_ghl_appointment (id,integration_mapping_id,status,provider_created_at,deleted,starts_at)
      select md5(id)::uuid,md5(location)::uuid,status::src.agency_appointment_status,stamp::timestamptz,deleted,'2025-04-01'
      from (values
        ('before','ghl','new','2025-03-09 06:59:59.999999Z',false),
        ('start','ghl','new','2025-03-09 07:00Z',false),
        ('cancel','ghl','cancelled','2025-03-09 09:30Z',false),
        ('cancel','ghl','cancelled','2025-03-09 09:30Z',false),
        ('gone','ghl','cancelled','2025-03-09 14:00Z',true),
        ('deleted','ghl','confirmed','2025-03-09 14:00Z',true),
        ('invalid','ghl','invalid','2025-03-09 14:01Z',false),
        ('other','foreign','cancelled','2025-03-09 15:00Z',false),
        ('late','second','noshow','2025-03-10 02:00Z',false),
        ('last','second','showed','2025-03-10 05:59:59.999999Z',false),
        ('end','ghl','cancelled','2025-03-10 06:00Z',false),
        ('only-deletion','ghl','new','2025-03-11 18:00Z',true),
        ('first-midnight','ghl','new','2025-11-02 04:00Z',false),
        ('first-0130','ghl','cancelled','2025-11-02 05:30Z',false),
        ('second-0130','ghl','confirmed','2025-11-02 06:30Z',false),
        ('hour-25','ghl','confirmed','2025-11-03 04:59:59.999999Z',false),
        ('after','ghl','cancelled','2025-11-03 05:00Z',false)
      ) a(id,location,status,stamp,deleted)
  `);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

const request = {name:'booking_counts', client_id:client};
const spring = '2025-03-09';
const observed = {created:5, cancelled:1, remaining:4, deleted:2};
const unknown = {created:null, cancelled:null, remaining:null, deleted:null};
const discover = () => runTool(f.tx, 'describe_data', {client_id:client});

async function report(options: Record<string, unknown> = {}) {
  const args = TOOL_SPECS.report.schema.parse({...request, ...options});
  const text = serialize(await runTool(f.tx, 'report', args));
  expect(text).not.toContain('"truncated"');
  return JSON.parse(text) as BookingCountsReport & {warning:string; basis:string};
}

test('23-hour local day counts distinct creations across locations, separates deletions and uses current status', async () => {
  const result = await report({from:spring});
  expect(result).toMatchObject({
    name:'booking_counts', client:'First', from:spring, to:spring,
    timezone:'America/Denver', timezoneSource:'client', totals:observed,
    coverage:{source:'GHL', locations:2, connectionsComplete:true, status:'unverified', lastSyncAt:null, copyAsOf:null},
  });
  expect(result.rows).toEqual([{date:spring, ...observed}]);
  expect(Number.isFinite(Date.parse(result.coverage.checkedAt))).toBe(true);
  expect(result.warning).toMatch(/sync/i);
  expect(result.basis).toMatch(/deleted/i);
  expect(JSON.stringify(result).slice(0,500)).toStartWith('{"from":"2025-03-09","to":"2025-03-09","timezone":"America/Denver"');
  try {
    await f.setup("update src.agency_ghl_appointment set status='cancelled' where id=md5('start')::uuid");
    expect((await report({to:spring})).totals).toEqual({...observed, cancelled:2, remaining:3});
  } finally {
    await f.setup("update src.agency_ghl_appointment set status='new' where id=md5('start')::uuid");
  }
});

test('dated rows preserve empty days as unknown, zero subsets and exact full-period observed totals', async () => {
  const result = await report({from:'2025-03-07', to:'2025-03-11'});
  expect(result.rows).toEqual([
    {date:'2025-03-07', ...unknown},
    {date:'2025-03-08', created:1, cancelled:0, remaining:1, deleted:0},
    {date:spring, ...observed},
    {date:'2025-03-10', created:1, cancelled:1, remaining:0, deleted:0},
    {date:'2025-03-11', ...unknown, deleted:1},
  ]);
  expect(result.totals).toEqual({created:7, cancelled:2, remaining:5, deleted:3});
  expect((await report({from:'2025-03-11'})).totals).toEqual({...unknown, deleted:1});
  // Neither the ad data date nor complete connection switches certify an empty day.
  for (const date of ['2025-02-01', '2025-03-12']) {
    expect(await report({to:date})).toMatchObject({
      from:date, to:date, totals:unknown, rows:[{date,...unknown}], coverage:{status:'unverified'},
    });
  }
});

test('25-hour day includes both 01:30 instants, the first repeated midnight and IANA aliases', async () => {
  for (const timezone of ['America/New_York','US/Eastern','America/Havana']) {
    const result = await report({from:'2025-11-02', timezone});
    expect(result).toMatchObject({timezone, timezoneSource:'requested', totals:{created:4,cancelled:1,remaining:3,deleted:0}});
  }
  const aliased = await report({to:spring, timezone:'US/Mountain'});
  expect(aliased.totals).toEqual(observed);
  expect((await report({to:spring, timezone:'UTC'})).totals).toEqual({created:4,cancelled:1,remaining:3,deleted:2});
});

test('omitting dates resolves actual yesterday on the requested clock, independent of the ad cutoff', async () => {
  for (const [timezone, hours] of [['Pacific/Kiritimati',14], ['Pacific/Pago_Pago',-11]] as const) {
    const result = await report({timezone});
    const yesterday = new Date(Date.parse(result.coverage.checkedAt) + (hours - 24) * 3_600_000).toISOString().slice(0,10);
    expect(result).toMatchObject({from:yesterday, to:yesterday, timezone, rows:[{date:yesterday}]});
  }
});

test('missing, conflicting and invalid location clocks use a labeled fallback, explicit zones win', async () => {
  try {
    for (const zone of ["'Europe/London'",'null',"'Mars/Olympus'"]) {
      await f.setup(`update src.agency_integration_mapping set timezone=${zone} where id=md5('second')::uuid`);
      const fallback = await report({to:spring});
      expect(fallback).toMatchObject({timezone:'America/New_York', timezoneSource:'agency_fallback'});
      expect(fallback.warning).toMatch(/fallback/);
    }
    await f.setup("update src.agency_integration_mapping set timezone='Mars/Olympus' where id=md5('ghl')::uuid; update src.agency_setting set reporting_timezone='PST' where id=1");
    expect(await report({to:spring})).toMatchObject({timezone:'UTC', timezoneSource:'utc_fallback'});
    expect(await report({to:spring, timezone:'America/Denver'})).toMatchObject({timezoneSource:'requested', totals:observed});
  } finally {
    await f.setup(`update src.agency_integration_mapping set timezone='America/Denver' where client_id='${client}';
      update src.agency_setting set reporting_timezone='America/New_York' where id=1`);
  }
});

test('strict booking inputs, explicit calendar validation and a bounded, untruncated series', async () => {
  const schema = TOOL_SPECS.report.schema;
  const spec = z.toJSONSchema(schema,{io:'input'});
  expect(JSON.stringify(spec)).toContain('booking_counts');
  expect(bookingCountsSchema.safeParse({client_id:client, timezone:'America/Denver'}).success).toBe(true);
  for (const invalid of [
    {timezone:'EST'}, {timezone:'+05:30'}, {timezone:'US/Mountain;'}, {timezone:''}, {timezone:null},
    {statuses:['cancelled']}, {level:'campaign'}, {offset:0}, {limit:1}, {dimension:'day'},
    {task_stage:'all'}, {entity:'contact'}, {stale_days:5}, {update_of:1}, {sql:'select'},
  ]) {
    expect(schema.safeParse({...request, ...invalid}).success).toBe(false);
    expect(bookingCountsSchema.safeParse({client_id:client, ...invalid}).success).toBe(false);
  }
  expect(schema.safeParse({...request, name:'booking_breakdown', timezone:'UTC'}).success).toBe(false);
  await expect(report({timezone:'Mars/Olympus'})).rejects.toThrow(/IANA/);
  await expect(report({from:'2025-02-29'})).rejects.toThrow(/YYYY-MM-DD/);
  await expect(report({from:'2025-03-10', to:spring})).rejects.toThrow(/before/);
  await expect(report({from:'2025-01-01', to:'2025-04-03'})).rejects.toThrow(/92 days/);
  expect((await report({from:'2025-01-01', to:'2025-04-02'})).rows).toHaveLength(92);
});

test('operational booking breakdown and daily summary keep UTC creation dates excluding cancellations and deletions', async () => {
  const scope = {client_id:client, from:spring, to:spring};
  expect(await runTool(f.tx,'report',{...scope, name:'booking_breakdown',dimension:'day'}))
    .toMatchObject({total:3, groups:[{key:spring,count:3}]});
  expect(await runTool(f.tx,'report',{...scope, name:'client_summary'}))
    .toMatchObject({bookings:{actual:3}, by_day:[{date:spring, bookings:3}]});
  expect((await report({from:spring})).totals).toEqual(observed);
});

test('discovery and reads require every GHL location and no Meta or flexible query grant', async () => {
  const checkDenied = async () => {
    expect(await discover()).not.toHaveProperty('reports.booking_counts');
    await expect(report({to:spring, timezone:'UTC'})).rejects.toThrow(/Complete GHL/);
    expect((await f.db.query('select * from koup_data.booking_clocks')).rows).toEqual([]);
  };
  try {
    await f.setup(`update app.source_connection set enabled=false where platform='meta';
      insert into app.specialist_access(user_id,agent_id,disabled_tools) values(md5('user')::uuid,'analyst','{query_data}')
      on conflict(user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
    expect(await discover()).toMatchObject({reports:{booking_counts:expect.any(String)}, views:[]});
    expect((await report({from:spring})).totals).toEqual(observed);
    await f.setup("update app.source_connection set enabled=false where platform='ghl'");
    await checkDenied();
    await f.setup(`update app.source_connection set enabled=true where platform='ghl';
      insert into app.source_account_access(account_id,enabled,updated_by) values(md5('second')::uuid,false,md5('user')::uuid)`);
    await checkDenied();
    await f.setup(`update app.source_account_access set enabled=true;
      update src.agency_integration_mapping set provider='other' where client_id='${client}'`);
    await checkDenied();
  } finally {
    await f.setup(`update app.source_connection set enabled=true;
      update app.source_account_access set enabled=true;
      update app.specialist_access set disabled_tools='{}';
      update src.agency_integration_mapping set provider='ghl' where client_id='${client}'`);
  }
});

test('scope and current client assignment protect both report and clock, without exposing raw mappings', async () => {
  expect((await f.db.query('select client_id from koup_data.booking_clocks')).rows).toEqual([{client_id:client}]);
  await expect(f.db.query('select * from src.agency_integration_mapping')).rejects.toThrow(/permission denied/);
  await expect(runTool(f.tx,'query_data',{view:'booking_clocks'})).rejects.toThrow(/Unknown view/);
  await expect(report({client_id:other, to:spring})).rejects.toThrow(/NOT_FOUND/);
  try {
    await f.setup(`delete from app.user_client_access where client_id='${client}' and user_id=md5('user')::uuid`);
    await expect(discover()).rejects.toThrow(/NOT_FOUND/);
    await expect(report({to:spring})).rejects.toThrow(/NOT_FOUND/);
    expect((await f.db.query('select * from koup_data.booking_clocks')).rows).toEqual([]);
  } finally {
    await f.setup(`insert into app.user_client_access(user_id,client_id) values (md5('user')::uuid,'${client}')`);
  }
});

test('tool revocation, specialist level and revoked token are enforced on subsequent calls', async () => {
  expect(await discover()).toHaveProperty('reports.booking_counts');
  try {
    await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values(md5('user')::uuid,'analyst','{report}')
      on conflict(user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
    expect(await discover()).not.toHaveProperty('reports.booking_counts');
    await expect(report({from:spring})).rejects.toThrow(/ACCESS_DENIED/);
    await f.setup("update app.specialist_access set disabled_tools='{}',level=0");
    await expect(report({from:spring})).rejects.toThrow(/TOKEN_INVALID/);
    await f.setup("update app.specialist_access set level=null; update app.run_token set revoked_at=now()");
    await expect(report({from:spring})).rejects.toThrow(/TOKEN_INVALID/);
    await expect(discover()).rejects.toThrow(/TOKEN_INVALID/);
  } finally {
    await f.setup("update app.specialist_access set disabled_tools='{}',level=null; update app.run_token set revoked_at=null");
  }
});
