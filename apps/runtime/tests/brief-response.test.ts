import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { client, other, reportFixture } from '../../../packages/mcp/test/report-fixture';
import { periodFor, readResponse } from '../src/briefs';

// The scheduled reader runs as the recipient over the real scoped views in memory.
// Current UTC dates are March 3–9, previous February 24–March 2.
const period = periodFor('2025-03-09', 7);
const label = (key: string) => createHash('md5').update(key).digest('hex').slice(0, 8);
let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`insert into src.agency_integration_mapping(id,client_id,provider)
    values (md5('east')::uuid,'${client}','ghl'), (md5('foreign')::uuid,'${other}','ghl')`);
}, 20_000);
afterAll(async () => { await f?.db.close(); });
beforeEach(async () => { await f.db.exec('begin'); });
afterEach(async () => { await f.db.exec('rollback'); });

async function read(contacts: string, messages: string) {
  await f.setup(`
    insert into src.agency_ghl_contact(id,integration_mapping_id,external_id,provider_created_at)
      select gen_random_uuid(),md5(location)::uuid,external,created::timestamptz
      from (values ${contacts}) as c(location,external,created);
    insert into src.agency_ghl_analytics_message(id,client_id,integration_mapping_id,contact_external_id,
        direction,source,external_user_id,date_added,body)
      select gen_random_uuid(),case when location='foreign' then '${other}'::uuid else '${client}'::uuid end,
             md5(location)::uuid,external,direction,source,sender,sent::timestamptz,'private message'
      from (values ${messages}) as m(location,external,direction,source,sender,sent)`);
  await f.db.exec(`set session authorization koup_agents_api;
    set local time zone 'America/New_York';
    select set_config('app.acting_user',md5('user')::uuid::text,true),
           set_config('app.client_scope','{${client}}',true)`);
  return readResponse(f.tx, client, period);
}

test('only the first outbound app event with a sender counts in either period', async () => {
  const r = await read(`
    ('ghl','previous','2025-03-02 23:59Z'),
    ('ghl','later','2025-03-03 00:00Z'),
    ('ghl','automated','2025-03-04 09:00Z')`, `
    ('ghl','previous','outbound','bot','robot','2025-03-03 00:00Z'),
    ('ghl','previous','outbound','app','rep','2025-03-03 00:04Z'),
    ('ghl','later','outbound','app','rep','2025-03-02 23:59Z'),
    ('ghl','later','inbound','app','rep','2025-03-03 00:00Z'),
    ('ghl','later','outbound','workflow','robot','2025-03-03 00:01Z'),
    ('ghl','later','outbound','app',null,'2025-03-03 00:02Z'),
    ('ghl','later','outbound','app','rep','2025-03-03 02:00Z'),
    ('ghl','later','outbound','app','rep','2025-03-03 01:30Z'),
    ('ghl','automated','outbound',null,'robot','2025-03-04 09:01Z'),
    ('ghl','automated','outbound','api','robot','2025-03-04 09:02Z'),
    ('ghl','automated','outbound','APP','robot','2025-03-04 09:03Z')`);
  expect(r).toEqual({
    current:{contacts:2, reached:1, within5m:0, within1h:0, medianMinutes:90},
    previous:{contacts:1, reached:1, within5m:1, within1h:1, medianMinutes:5},
    delayedTotal:2, delayed:[
      {contact:label('automated'), createdAt:'2025-03-04T09:00:00.000Z', minutes:null},
      {contact:label('later'), createdAt:'2025-03-03T00:00:00.000Z', minutes:90},
    ],
  });
});

test('same external IDs at separate locations neither share replies nor merge into one contact', async () => {
  const r = await read(`
    ('ghl','outside','2025-02-23 23:59Z'),
    ('east','outside','2025-03-06 10:00Z'),
    ('ghl','shared','2025-03-07 10:00Z'),
    ('east','shared','2025-03-07 10:00Z'),
    ('foreign','shared','2025-03-07 10:00Z')`, `
    ('ghl','outside','outbound','app','rep','2025-03-06 10:01Z'),
    ('foreign','shared','outbound','app','rep','2025-03-07 10:02Z'),
    ('ghl','shared','outbound','app','rep','2025-03-07 11:00Z')`);
  expect(r.current).toEqual({contacts:3, reached:1, within5m:0, within1h:1, medianMinutes:60});
  expect(r.previous.contacts).toBe(0);
  expect(r.delayed).toEqual([
    {contact:label('outside'), createdAt:'2025-03-06T10:00:00.000Z', minutes:null},
    {contact:label('shared'), createdAt:'2025-03-07T10:00:00.000Z', minutes:null},
  ]);
  expect((await readResponse(f.tx, other, period)).current.contacts).toBe(0);
});

test('missing and ambiguous identities within one location cannot receive credit or inflate totals', async () => {
  const r = await read(`
    ('ghl',null,'2025-03-03 10:00Z'),
    ('ghl','  ','2025-03-04 10:00Z'),
    ('ghl','ambiguous','2025-03-05 10:00Z'),
    ('ghl','ambiguous','2025-03-05 11:00Z')`, `
    ('ghl','ambiguous','outbound','app','rep','2025-03-05 11:02Z'),
    ('ghl','  ','outbound','app','rep','2025-03-04 10:05Z')`);
  expect(r.current).toEqual({contacts:0, reached:0, within5m:0, within1h:0, medianMinutes:null});
  expect(r.delayed).toEqual([]);
});

test('the brief uses a half-open 72 hours per contact across daylight saving and UTC date edges', async () => {
  const r = await read(`
    ('ghl','start','2025-02-24 00:00Z'),
    ('ghl','cutoff','2025-03-03 00:00Z'),
    ('ghl','spring','2025-03-08 12:00Z'),
    ('ghl','last','2025-03-09 23:59Z'),
    ('ghl','after','2025-03-10 00:00Z')`, `
    ('ghl','start','outbound','app','','2025-02-24 00:00Z'),
    ('ghl','cutoff','outbound','app','rep','2025-03-06 00:00Z'),
    ('ghl','spring','outbound','app','rep','2025-03-11 11:59Z'),
    ('ghl','last','outbound','app','rep','2025-03-12 23:58Z')`);
  expect(r.previous).toMatchObject({contacts:1, reached:1, medianMinutes:0});
  expect(r.current).toMatchObject({contacts:3, reached:2, medianMinutes:4319});
  expect(r.delayed[0]).toEqual({contact:label('cutoff'), createdAt:'2025-03-03T00:00:00.000Z', minutes:null});
});
