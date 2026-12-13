import { afterAll, beforeAll, expect, test } from 'bun:test';
import { entityRecords } from '@koup-agents/db';
import { TOOL_SPECS } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

// speed_to_lead through the real schema, runTool and serialize over the scoped views.
// Any outbound (including automation) is counted separately from the Platform
// first_human_at rule: outbound, source exactly 'app' and a non-null sender.
// Synthetic UTC cohort for 2025-03-03..2025-03-04. Expected values are derived by hand.
//   contact      mapping   created (UTC)
const contacts: [string, string, string | null, string][] = [
  ['before',     'ghl',     'c-before',   '2025-03-02 23:59:59.999Z'],
  ['auto',       'ghl',     'c-auto',     '2025-03-03 10:00Z'],
  ['nullsrc',    'ghl',     'c-nullsrc',  '2025-03-03 11:00Z'],
  ['bot',        'ghl',     'c-bot',      '2025-03-03 12:00Z'],
  ['nosender',   'ghl',     'c-nosender', '2025-03-03 13:00Z'],
  ['rep',        'ghl',     'c-rep',      '2025-03-03 14:00Z'],
  ['blankuser',  'ghl',     'c-blank',    '2025-03-03 15:00Z'],
  ['silent',     'ghl',     'c-silent',   '2025-03-04 08:00Z'],
  ['call',       'ghl',     'c-call',     '2025-03-04 09:00Z'],
  // Defensive case for inconsistent copies. The source makes this pair unique within a mapping.
  ['dup-a',      'ghl',     'c-dup',      '2025-03-04 10:00Z'],
  ['dup-b',      'ghl',     'c-dup',      '2025-03-04 11:00Z'],
  ['nokey',      'ghl',     null,         '2025-03-04 12:00Z'],
  ['tardy',      'ghl',     'c-tardy',    '2025-03-04 20:00Z'],
  ['late',       'ghl',     'c-late',     '2025-03-04 23:59:59Z'],
  ['after',      'ghl',     'c-after',    '2025-03-05 00:00Z'],
  ['west',       'ghl',     'shared',     '2025-06-01 10:00Z'],
  ['east',       'second',  'shared',     '2025-06-02 10:00Z'],
  ['blank-key',  'second',  '  ',         '2025-06-03 10:00Z'],
  ['foreign',    'foreign', 'c-silent',   '2025-03-04 08:00Z'],
];
//   contact external id, mapping, direction, type, source, sender, sent (UTC)
const messages: [string, string, string, string, string | null, string | null, string][] = [
  ['c-auto',     'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-03 09:59Z'],        // before creation
  ['c-auto',     'ghl', 'inbound',  'TYPE_SMS',  null,       null,    '2025-03-03 10:00:30Z'],     // inbound
  ['c-auto',     'ghl', 'outbound', 'TYPE_SMS',  'workflow', null,    '2025-03-03 10:01Z'],        // automation, 1 min
  ['c-auto',     'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-03 10:40Z'],        // human, 40 min
  ['c-nullsrc',  'ghl', 'outbound', 'TYPE_SMS',  null,       'u-rep', '2025-03-03 11:02Z'],        // NULL source, 2 min
  ['c-bot',      'ghl', 'outbound', 'TYPE_SMS',  'bot',      'u-bot', '2025-03-03 12:03Z'],        // bot, 3 min
  ['c-bot',      'ghl', 'outbound', 'TYPE_SMS',  'App',      'u-bot', '2025-03-03 12:04Z'],        // not exactly app
  ['c-bot',      'ghl', 'outbound', 'TYPE_SMS',  'api',      'u-bot', '2025-03-03 12:05Z'],
  ['c-bot',      'ghl', 'outbound', 'TYPE_SMS',  'mobile_app','u-bot','2025-03-03 12:06Z'],
  ['c-nosender', 'ghl', 'outbound', 'TYPE_SMS',  'app',      null,    '2025-03-03 13:05Z'],        // app without sender, exactly 5 min
  ['c-rep',      'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-03 15:00Z'],        // later rep text
  ['c-rep',      'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-03 14:05:00.001Z'], // earliest, just over 5 min
  ['c-blank',    'ghl', 'outbound', 'TYPE_SMS',  'app',      '',      '2025-03-03 16:00Z'],        // non-null empty sender, exactly 60 min
  ['c-silent',   'ghl', 'inbound',  'TYPE_SMS',  null,       null,    '2025-03-04 08:05Z'],
  ['c-call',     'ghl', 'outbound', 'TYPE_CALL', 'app',      'u-rep', '2025-03-04 09:10Z'],        // call by a person, 10 min
  ['c-dup',      'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-04 11:30Z'],
  ['c-tardy',    'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-08 00:00Z'],        // first day after the search window
  ['c-late',     'ghl', 'outbound', 'TYPE_SMS',  'app',      'u-rep', '2025-03-07 23:00Z'],        // last searched day
  ['shared',     'ghl',    'outbound', 'TYPE_SMS', 'app',    'u-rep', '2025-06-02 10:02Z'],
  ['shared',     'ghl',    'outbound', 'TYPE_CALL','app',    'u-two', '2025-06-02 10:10Z'],
  ['shared',     'second', 'outbound', 'TYPE_SMS', 'workflow',null,    '2025-06-02 10:12Z'],
  ['  ',         'second', 'outbound', 'TYPE_SMS', 'app',    'u-rep', '2025-06-03 10:02Z'],
  ['c-silent',   'foreign', 'outbound', 'TYPE_SMS', 'app',   'u-other', '2025-03-04 08:01Z'],      // other client
];
const window = {from:'2025-03-03', to:'2025-03-04'};
const secret = ['c-auto','c-rep','c-dup','u-rep','u-two','u-bot','u-other','secret body','Second'];

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const lit = (v: string | null) => v === null ? 'null' : `'${v}'`;
  await f.setup(`
    insert into src.agency_integration_mapping(id,client_id,provider) values
      (md5('second')::uuid,'${client}','ghl'), (md5('foreign')::uuid,'${other}','ghl');
    insert into src.agency_ghl_contact(id,integration_mapping_id,external_id,source,provider_created_at)
      select md5(k)::uuid, md5(m)::uuid, e, 'form', t::timestamptz from (values ${contacts.map(([k,m,e,t]) =>
        `('${k}','${m}',${lit(e)},'${t}')`).join(',')}) v(k,m,e,t);
    insert into src.agency_ghl_analytics_message(id,client_id,integration_mapping_id,contact_external_id,conversation_external_id,
        direction,message_type,source,external_user_id,date_added,status,body)
      select gen_random_uuid(), case when m='foreign' then '${other}'::uuid else '${client}'::uuid end, md5(m)::uuid, e, 'conv-'||e,
        d, ty, s, u, t::timestamptz, 'delivered', 'secret body'
      from (values ${messages.map(([e,m,d,ty,s,u,t]) =>
        `('${e}','${m}','${d}','${ty}',${lit(s)},${lit(u)},'${t}')`).join(',')}) v(e,m,d,ty,s,u,t)`);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

type Out = { from:string; to:string; leads:number; contacted:number; within_5m:number; within_1h:number;
  median_minutes:number|null; never_contacted:number;
  human:{contacted:number; within_5m:number; within_1h:number; median_minutes:number|null}; note:string };
async function report(options: Record<string, unknown> = {}, id = client): Promise<Out> {
  const args = TOOL_SPECS.report.schema.parse({name:'speed_to_lead', client_id:id, ...window, ...options});
  const text = serialize(await runTool(f.tx,'report',args));
  expect(text).not.toContain('"truncated"');
  for (const s of [...secret, other]) expect(text).not.toContain(s);
  expect(text).not.toMatch(/[0-9a-f]{32}/);
  return JSON.parse(text) as Out;
}

const expected = {
  from:'2025-03-03', to:'2025-03-04',
  // auto 1, nullsrc 2, bot 3, nosender 5, rep 5.00002, call 10, blankuser 60, late 4260.02; silent and tardy none.
  leads:10, contacted:8, within_5m:4, within_1h:7, median_minutes:5, never_contacted:2,
  // Platform rule: rep 5.00002, call 10, auto 40, blankuser 60, late 4260.02.
  human:{contacted:5, within_5m:0, within_1h:4, median_minutes:40},
};

test('any outbound includes automation, while human.* requires outbound source app with a sender', async () => {
  const r = await report();
  expect(r).toMatchObject(expected);
  expect(Object.keys(r)).toEqual(['from','to','leads','contacted','within_5m','within_1h','median_minutes','never_contacted','human','note']);
  expect(r.contacted + r.never_contacted).toBe(r.leads);
});

test('note states UTC bounds, the last message day searched, observation window and caveats', async () => {
  const {note} = await report();
  expect(note).toContain('2025-03-03T00:00Z');
  expect(note).toContain('2025-03-05T00:00Z');
  expect(note).toContain('through 2025-03-07');
  expect(note).toContain('Query bounds do not guarantee coverage');
  expect(note).not.toMatch(/observed for at least/);
  expect(note).toContain('human.contacted counts contacts');
  expect(note).toMatch(/automation/i);
  expect(note).toMatch(/source app/i);
  expect(note).toMatch(/delivery/i);
  expect(note).toMatch(/read/i);
  expect(note).toMatch(/sync/i);
  expect(note).toMatch(/never_contacted means no outbound was observed/i);
  // Two same-location duplicates and one contact with no key.
  expect(note).toContain('10 of 13 contacts evaluated, 3 excluded');
});

test('another location outside the cohort cannot supply the first outbound or staff activity', async () => {
  // Only the East creation is eligible. The two earlier West events belong to the previous day's contact.
  expect(await report({from:'2025-06-02', to:'2025-06-02'})).toMatchObject({
    leads:1, contacted:1, within_5m:0, median_minutes:12, human:{contacted:0, median_minutes:null},
  });
});

test('two locations with the same external ID stay separate and two staff sends count once', async () => {
  const both = await report({from:'2025-06-01', to:'2025-06-02'});
  // West first outbound after 1,442 minutes, East after 12. Only West has staff-linked activity.
  expect(both).toMatchObject({leads:2, contacted:2, never_contacted:0, median_minutes:727, within_1h:1,
    human:{contacted:1, within_1h:0, median_minutes:1442}});
  expect(both.note).toContain('2 of 2 contacts evaluated, 0 excluded');
});

test('the private reply key never reaches discovery, flexible queries or contact records', async () => {
  const { rows: keys } = await f.db.query<{internal:string; legacy:string; west:string; east:string}>(`
    select encode(reply_key,'hex') as internal, contact_key as legacy,
           md5('ghl')::uuid as west, md5('second')::uuid as east
    from koup_data.contacts where client_id = '${client}' and contact_key = md5('shared')`);
  expect(keys).toHaveLength(2);
  expect(keys[0].internal).not.toBe(keys[1].internal);
  const period = {from:'2025-06-01', to:'2025-06-02'};
  const outputs = [serialize(await report(period))];
  for (const view of ['contacts','messages']) {
    const detail = serialize(await runTool(f.tx,'describe_data',TOOL_SPECS.describe_data.schema.parse({client_id:client,view})));
    const filters = [{column:'client_id',op:'eq',value:client},
      {column:view === 'messages' ? 'date_added' : 'created_at',op:'between',value:[period.from,period.to]}];
    const query = (columns?:string[]) => runTool(f.tx,'query_data',TOOL_SPECS.query_data.schema.parse({view,filters,columns}));
    const text = serialize(await query());
    outputs.push(detail, text);
    const result = JSON.parse(text);
    expect(result.columns).toEqual(JSON.parse(detail).views[0].columns.map((c:{name:string}) => c.name));
    expect(result.rows).toHaveLength(view === 'messages' ? 3 : 2);
    for (const row of result.rows) expect(row[result.columns.indexOf('contact_key')]).toBe(keys[0].legacy);
    for (const field of ['reply_key','integration_mapping_id','external_id','contact_external_id']) {
      await expect(query([field])).rejects.toThrow(`Unknown column ${field}`);
    }
  }
  const input = TOOL_SPECS.report.schema.parse({name:'record_list',entity:'contact',client_id:client,...period});
  const list = serialize(await runTool(f.tx,'report',input));
  expect(JSON.parse(list).rows).toEqual([{day:period.from,count:1},{day:period.to,count:1}]);
  const records = await entityRecords(f.tx,{clientId:client,entity:'contact',...period,offset:0,limit:10});
  expect(records.rows).toHaveLength(2);
  const wire = [...outputs, list, serialize(records)].join('\n');
  for (const hidden of ['reply_key','integration_mapping_id','shared',keys[0].west,keys[0].east,...keys.map(k=>k.internal)]) {
    expect(wire).not.toContain(hidden);
  }
});

test('a blank key cannot establish a match or a response rate', async () => {
  const none = await report({from:'2025-06-03', to:'2025-06-03'});
  expect(none).toMatchObject({leads:0, contacted:0, median_minutes:null, human:{contacted:0, median_minutes:null}});
  expect(none.note).toContain('0 of 1 contacts evaluated, 1 excluded');
  expect(none.note).toContain('No eligible contacts');
});

test('UTC creation and message window boundaries are half-open', async () => {
  // Only 2025-03-03 creations: auto, nullsrc, bot, nosender, rep, blankuser.
  expect(await report({to:'2025-03-03'})).toMatchObject({
    leads:6, contacted:6, within_5m:4, within_1h:6, never_contacted:0,
    human:{contacted:3, within_5m:0, within_1h:3, median_minutes:40}});
  // A day later the search reaches 2025-03-08 00:00Z: tardy is contacted, the 00:00 creation is not.
  const wider = await report({to:'2025-03-05'});
  expect(wider).toMatchObject({leads:11, contacted:9, never_contacted:2, human:{contacted:6}});
  expect(wider.note).toContain('through 2025-03-08');
});

test('empty cohorts have no measurable response performance', async () => {
  const r = await report({from:'2025-02-01', to:'2025-02-01'});
  expect(r).toMatchObject({leads:0, contacted:0, within_5m:0, within_1h:0, median_minutes:null, never_contacted:0,
    human:{contacted:0, within_5m:0, within_1h:0, median_minutes:null}});
  expect(r.note).toContain('No eligible contacts');
  expect(r.note).toContain('response rates and timing are unavailable');
});

test('future search dates never imply observed time or complete coverage', async () => {
  const r = await report({from:'2099-03-02', to:'2099-03-02'});
  expect(r.note).toContain('through 2099-03-05');
  expect(r.note).toContain('Query bounds do not guarantee coverage');
  expect(r.note).not.toMatch(/observed for at least/);
});

test('the message search is capped at 92 days and does not extend the final day at the cap', async () => {
  const r = await report({from:'2025-01-03', to:'2025-04-04'});
  expect(r).toMatchObject({leads:12, contacted:9});
  expect(r.note).toContain('through 2025-04-04');
  expect(r.note).toContain('before 2025-04-05T00:00Z');
  await expect(report({from:'2025-01-02', to:'2025-04-04'})).rejects.toThrow(/LIMIT|92/);
});

test('report-only access works with flexible queries disabled; disabled GHL, revocation and another client fail closed', async () => {
  try {
    await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}')`);
    await expect(runTool(f.tx,'query_data',{view:'messages'})).rejects.toThrow(/ACCESS_DENIED/);
    expect(await report()).toMatchObject(expected);
    await expect(report({}, other)).rejects.toThrow(/NOT_FOUND/);
    await f.setup("update app.source_connection set enabled=false where platform='ghl'");
    await expect(report()).rejects.toThrow(/GHL/);
    await f.setup(`update app.source_connection set enabled=true;
      insert into app.source_account_access(account_id,enabled,updated_by) values (md5('second')::uuid,false,md5('user')::uuid)`);
    await expect(report()).rejects.toThrow(/GHL/);
    await f.setup(`update app.source_account_access set enabled=true; update app.run_token set revoked_at=now()`);
    await expect(report()).rejects.toThrow(/TOKEN_INVALID/);
  } finally {
    await f.setup(`update app.run_token set revoked_at=null; update app.source_connection set enabled=true;
      update app.source_account_access set enabled=true; delete from app.specialist_access`);
  }
  expect(await report()).toMatchObject(expected);
});
