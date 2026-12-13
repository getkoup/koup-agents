import { afterAll, beforeAll, expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { artifactBoard, artifactRequest, artifactViews, pinArtifact, saveArtifact } from '../src/artifacts';
import { reportHistory } from '../src/report-events';
import type { Q } from '../src/db';

// In-memory PostgreSQL only. Use the actual schema, grants and visibility functions.
const pg = new PGlite();
const q = (async (strings: TemplateStringsArray, ...args: unknown[]) => {
  const sql = strings.reduce((text, part, i) => text + '$' + i + part);
  return (await pg.query(sql, args)).rows;
}) as unknown as Q;
const user = crypto.randomUUID(), other = crypto.randomUUID(), client = crypto.randomUUID();
const chat = crypto.randomUUID(), different = crypto.randomUUID();

beforeAll(async () => {
  for (const path of ['migrations/0001_init','migrations/0002_personal','migrations/0003_studio',
    'migrations/0008_artifacts','repeatable/15_permissions','repeatable/20_private']) {
    await pg.exec(await Bun.file(new URL('../../../packages/db/' + path + '.sql', import.meta.url)).text());
  }
  await pg.exec('create role koup_agents_api; create role koup_ai_runtime;');
  await pg.exec(await Bun.file(new URL('../../../packages/db/repeatable/90_grants.sql', import.meta.url)).text());
  await q`insert into app.app_user(id,handle,display_name,role) values
    (${user},'member','Member','account_manager'),(${other},'other','Other','account_manager')`;
  await q`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Test')`;
  await q`insert into app.agent(id,name,kind,access_group,description,sort)
    values ('account_analyst','Analyst','ai','analyst','',1),('mother','Coordinator','ai','front','',2)`;
  await q`insert into app.handoff_rule values ('mother','account_analyst')`;
  await q`insert into app.agent_tool values ('account_analyst','report')`;
  await q`insert into app.user_agent_access values (${user},'analyst',1),(${other},'analyst',1)`;
  await q`insert into app.user_client_access values (${user},${client}),(${other},${client})`;
  await q`insert into app.conversation(id,user_id,title) values (${chat},${user},'Chat'),(${different},${user},'Another')`;
  await pg.exec('set role koup_agents_api');
}, 20000);

afterAll(async () => { await pg.close(); });

const period = {from:'2026-01-01',to:'2026-01-07'};
async function answer(content: string, opts: {source?: string; failed?: boolean; routed?: boolean;
  report?: 'ok'|'square'|'failed'|'ambiguous'|'wrong dates'|'outside'; handoff?: boolean} = {}) {
  const request = await artifactRequest(q,user,chat,{content,artifactSourceId:opts.source});
  const question = crypto.randomUUID(), message = crypto.randomUUID(), root = crypto.randomUUID(), run = crypto.randomUUID();
  const card = opts.handoff ? crypto.randomUUID() : root;
  const agent = opts.routed || opts.handoff ? 'mother' : 'account_analyst';
  await q`insert into app.message(id,conversation_id,role,author_user_id,content) values (${question},${chat},'user',${user},${content})`;
  await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,input,status)
    values (${root},'question',${agent},'Test','user',${user},${client},${chat},
    ${JSON.stringify({messageId:question,artifact:request?.artifact})}::jsonb,'done')`;
  if (opts.handoff) await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,parent_card_id,root_card_id,status)
    values (${card},'handoff','account_analyst','Test','handoff',${user},${client},${chat},${root},${root},'running')`;
  const sender = opts.routed ? 'mother' : 'account_analyst';
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status) values
    (${run},${card},${sender},'fixture','fixture',${opts.failed?'failed':'succeeded'})`;
  if (opts.routed) await q`insert into app.run_event(run_id,conversation_id,type,data) values (${run},${chat},'route','{}')`;
  if (opts.report) {
    const input = {name:opts.report==='square'?'square_payments':'booking_breakdown',client_id:opts.report==='outside'?other:client};
    const reportPeriod = opts.report==='wrong dates' ? {...period,from:'2026-01-02'} : period;
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${chat},'tool.started',${JSON.stringify({name:'report',input})}::jsonb),
      (${run},${chat},'tool.completed',${JSON.stringify({name:'report',isError:opts.report==='failed',ambiguous:opts.report==='ambiguous',reportPeriod})}::jsonb)`;
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,run_id,card_id,content)
    values (${message},${chat},'assistant',${sender},${run},${card},'| Day | Total |')`;
  return message;
}

test('ordinary tool use stays in chat until explicit promotion, which is scoped and idempotent',async () => {
  const id = await answer('Show me the totals',{report:'ok'});
  expect(await saveArtifact(q,user,chat,id)).toBe(false);
  expect(await artifactBoard(q,user,chat,id)).toEqual({views:[],previewId:id});
  for (const param of ['latest','board',null]) expect(await artifactBoard(q,user,chat,param)).toEqual({views:[]});
  expect((await artifactBoard(q,other,chat,id)).previewId).toBeUndefined();
  expect((await artifactBoard(q,user,different,id)).previewId).toBeUndefined();
  expect(await saveArtifact(q,user,different,id,true)).toBe(false);
  expect(await saveArtifact(q,other,chat,id,true)).toBe(false);
  expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
  await saveArtifact(q,user,chat,id,true);
  expect(await artifactViews(q,user,chat,id)).toHaveLength(1);
  expect(await artifactViews(q,other,chat)).toEqual([]);
  await expect(pinArtifact(q,other,chat,id,true)).rejects.toThrow();
  await expect(artifactRequest(q,user,different,{content:'Refresh this artifact',artifactSourceId:id})).rejects.toThrow();
});

test('routing notices, unsuccessful runs, failed, unscoped or ambiguous reports never enter the board',async () => {
  for (const opts of [{failed:true},{routed:true},{report:'failed'},{report:'ambiguous'},{report:'outside'}] as const) {
    const id = await answer('/artifact totals',opts);
    expect(await saveArtifact(q,user,chat,id)).toBeFalsy();
    expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
  }
});

test('a handoff attaches to the originating question and follow-ups keep the pinned original and its dates',async () => {
  const root = await answer('Make an artifact for bookings',{report:'ok',handoff:true});
  await answer('Ordinary queued question');
  expect(await saveArtifact(q,user,chat,root)).toBe(true);
  await pinArtifact(q,user,chat,root,true);
  const request = await artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:root});
  expect(request?.scope).toEqual([client]);
  expect(request?.text).toContain(period.from);
  await expect(artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:root,clientId:other})).rejects.toThrow();
  const added = await answer('Add KPIs to this artifact',{source:root,report:'ok'});
  expect(await saveArtifact(q,user,chat,added)).toBe(true);
  const wrong = await answer('Refresh this artifact',{source:added,report:'wrong dates'});
  expect(await saveArtifact(q,user,chat,wrong)).toBe(false);
  const fresh = await answer('Refresh this artifact',{source:added,report:'ok'});
  expect(await saveArtifact(q,user,chat,fresh)).toBe(true);
  const group = (await artifactViews(q,user,chat)).filter(v => v.artifactId === root);
  expect(group.map(v => v.messageId)).toEqual([fresh,added,root]);
  expect(group.map(v => v.action)).toEqual(['refresh','add','create']);
  expect(group.every(v => v.pinned && v.reportSeqs.length === 1)).toBe(true);
  await pinArtifact(q,user,chat,root,false);
  expect((await artifactViews(q,user,chat,root))[0]?.pinned).toBe(false);
});

test('a saved payment report can be refreshed but never authorizes booking or advertising details',async () => {
  const id = await answer('/artifact collections',{report:'square'});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  const [root] = await artifactViews(q,user,chat,id);
  const seq = root!.reportSeqs[0]!;
  expect(await reportHistory(q,user,chat,{seq})).toEqual([]);
  const request = await artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:id});
  expect(request?.text).toContain('square_payments');
  expect(request?.text).toContain(period.from);
  const wrong = await answer('Refresh this artifact',{source:id,report:'ok'});
  expect(await saveArtifact(q,user,chat,wrong)).toBe(false);
});

test('multiple successful routed answers share a single artifact for the exact question',async () => {
  const id = await answer('/artifact summary');
  const second = crypto.randomUUID(), card = crypto.randomUUID(), run = crypto.randomUUID();
  await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,input,parent_card_id,root_card_id,status)
    select ${card},'question',c.agent_id,'Next','user',c.acting_user_id,c.client_id,c.conversation_id,
      jsonb_build_object('messageId',c.input->'messageId'),c.id,c.id,'running'
    from app.card c join app.message m on m.card_id=c.id where m.id=${id}`;
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
    values (${run},${card},'account_analyst','fixture','fixture','succeeded')`;
  await q`insert into app.message(id,conversation_id,role,agent_id,run_id,card_id,content)
    values (${second},${chat},'assistant','account_analyst',${run},${card},'More')`;
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  expect(await saveArtifact(q,user,chat,second)).toBe(true);
  const group = (await artifactViews(q,user,chat,second));
  expect(group.map(v => v.artifactId)).toEqual([id,id]);
  expect(group.map(v => v.action)).toEqual(['add','create']);
});

test('revocation denies existing report references, writes and refresh, including for an owner of the chat',async () => {
  const id = await answer('/artifact bookings',{report:'ok'});
  const legacy = await answer('Show bookings',{report:'ok'});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  try {
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    for (const link of [id,legacy]) expect((await artifactBoard(q,user,chat,link)).previewId).toBeUndefined();
    await expect(artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:id})).rejects.toThrow();
    await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
  } finally {
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
  }
  await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
  try {
    expect(await artifactViews(q,user,chat)).toEqual([]);
    expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
    await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
  } finally {
    await q`insert into app.user_client_access values (${user},${client})`;
  }
});
