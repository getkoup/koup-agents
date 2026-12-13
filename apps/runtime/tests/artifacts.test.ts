import { beforeEach, expect, spyOn, test } from 'bun:test';
import { ARTIFACT_PIN_LIMIT } from '@koup-agents/contracts';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { FakeRunner } from '../src/runner/fake';
import { artifactAtDispatch, artifactBoard, artifactRequest, artifactViews, pinArtifact, saveArtifact } from '../src/artifacts';
import { pinnedArtifacts } from '../src/pinned-artifacts';
import { reportHistory, resolvedPeriod } from '../src/report-events';
import { reportFixture } from './report-fixture';

const { pg, q, user, other, client, different, second } = reportFixture();

// A large timeline from another case must not affect visible rows or query costs.
let chat: string;
beforeEach(async () => {
  if (chat) await q`update app.conversation set archived_at=now() where id=${chat}`;
  chat = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${chat},${user},'Artifact test')`;
});

const period = {from:'2026-01-01',to:'2026-01-07'};
async function answer(content: string, opts: {source?: string; failed?: boolean; routed?: boolean;
  direct?: boolean; timezone?: string; reply?: string; multi?: boolean; reportName?: string; extra?: string;
  compare?: {from:string; to:string};
  report?: 'ok'|'failed'|'ambiguous'|'wrong dates'|'missing dates'|'outside'; handoff?: boolean} = {}) {
  const request = await artifactRequest(q,user,chat,{content,artifactSourceId:opts.source});
  const question = crypto.randomUUID(), message = crypto.randomUUID(), root = crypto.randomUUID(), run = crypto.randomUUID();
  const card = opts.handoff ? crypto.randomUUID() : root;
  const agent = opts.direct || opts.routed || opts.handoff ? 'mother' : 'account_analyst';
  await q`insert into app.message(id,conversation_id,role,author_user_id,content) values (${question},${chat},'user',${user},${content})`;
  await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,input,status)
    values (${root},'question',${agent},'Test','user',${user},${opts.multi ? null : client},${chat},
    ${JSON.stringify({messageId:question,artifact:request?.artifact})}::jsonb,'done')`;
  if (opts.multi) await q`update app.card set client_scope=${[client,second]}::uuid[] where id=${root}`;
  if (opts.handoff) await q`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_id,conversation_id,parent_card_id,root_card_id,status)
    values (${card},'handoff','account_analyst','Test','handoff',${user},${client},${chat},${root},${root},'running')`;
  const sender = opts.direct || opts.routed ? 'mother' : 'account_analyst';
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status) values
    (${run},${card},${sender},'fixture','fixture',${opts.failed?'failed':'succeeded'})`;
  if (opts.routed) await q`insert into app.run_event(run_id,conversation_id,type,data) values (${run},${chat},'route','{}')`;
  const calls = opts.report ? [{name:opts.reportName ?? 'booking_breakdown',client_id:opts.report==='outside'?other:client}] : [];
  if (opts.multi) calls.push({name:'booking_breakdown',client_id:second});
  if (opts.extra) calls.push({name:opts.extra,client_id:client});
  for (const call of calls) {
    const name = opts.direct ? 'booking_counts' : 'report';
    const input = opts.direct ? {client_id:call.client_id} : call.name === 'record_list' ? {...call,entity:'contact'}
      : opts.compare ? {...call,...period,timezone:opts.timezone,compare:opts.compare} : call;
    const reportPeriod = opts.report==='missing dates' ? undefined : opts.report==='wrong dates' ? {...period,from:'2026-01-02'} : {...period,timezone:opts.timezone,compare:opts.compare};
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${chat},'tool.started',${JSON.stringify({name,input})}::jsonb),
      (${run},${chat},'tool.completed',${JSON.stringify({name,isError:opts.report==='failed',ambiguous:opts.report==='ambiguous',reportPeriod})}::jsonb)`;
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,run_id,card_id,content)
    values (${message},${chat},'assistant',${sender},${run},${card},${opts.reply ?? '| Day | Total |'})`;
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

test('the chat shortcut promotes and pins one delivered answer without creating a question or run',async () => {
  const id = await answer('Explain the numbers',{reply:'## Private answer\nOriginal wording'});
  const state = () => q`select m.id,m.content,m.run_id,m.card_id from app.message m
    where m.conversation_id=${chat} order by m.id`;
  const before = await state();
  const cfg = {corsOrigins:[],sessionSecret:crypto.randomUUID()} as unknown as Config;
  const app = createApp(cfg,new FakeRunner());
  const mock = spyOn(database,'db').mockReturnValue(q);
  const path = '/conversations/' + chat;
  async function call(who:string, url:string, status:number, body?:object) {
    const res = await app.handle(new Request('http://localhost/api' + url, {
      method:body ? 'POST' : 'GET', headers:{cookie:COOKIE + '=' + signSession(cfg.sessionSecret,who)},
      body:body && JSON.stringify(body),
    }), {requestIP:()=>null, timeout(){}});
    expect(res.status).toBe(status);
    if (status === 200) expect(res.headers.get('cache-control')).toContain('no-store');
    const text = await res.text();
    if (who !== user) expect(text).not.toContain('Private');
    return JSON.parse(text);
  }
  try {
    await call(user,path + '/messages',400,{content:'Save this as an artifact.'});
    await call(user,path + '/artifacts',400,{messageId:id,conversationId:different});
    await call(other,path + '/artifacts',404,{messageId:id,pin:true});
    await call(user,path + '/artifacts',200,{messageId:id,pin:true});
    await call(user,path + '/artifacts',200,{messageId:id});
    expect(await call(other,'/artifacts/pinned',200)).toEqual({pins:[]});
    await call(other,'/artifacts/pinned?userId=' + user,400);
    await call(user,'/artifacts/pinned?page=-1',400);
    await call(user,'/artifacts/pinned?messageId=' + id,400);
    await call(user,'/artifacts/pinned?search=wording',400);
    expect(await call(user,'/artifacts/pinned',200)).toMatchObject({
      pins:[{messageId:id,conversationId:chat,title:'Private answer'}],
    });
    expect(await state()).toEqual(before);
    expect(await q`select id from app.card where conversation_id=${chat}`).toHaveLength(1);
    expect(await q`select r.id from app.run r join app.card c on c.id=r.card_id where c.conversation_id=${chat}`).toHaveLength(1);
  } finally { mock.mockRestore(); }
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
  const id = await answer('/artifact collections',{report:'ok',reportName:'square_payments'});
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

test('the library opens the pinned revision across private chats and keeps it through refresh failures and successes',async () => {
  const root = await answer('/artifact bookings',{report:'ok',reply:'# Original'});
  await saveArtifact(q,user,chat,root);
  const revision = await answer('Add KPIs to this artifact',{source:root,report:'ok',reply:'## **Bookings**\nPrivate body'});
  await saveArtifact(q,user,chat,revision);
  await pinArtifact(q,user,chat,root,true,revision);
  const wrong = await answer('Refresh this artifact',{source:revision,report:'wrong dates'});
  expect(await saveArtifact(q,user,chat,wrong)).toBe(false);
  const fresh = await answer('Refresh this artifact',{source:revision,report:'ok',reply:'Newer numbers'});
  expect(await saveArtifact(q,user,chat,fresh)).toBe(true);
  const sourceChat = chat;
  chat = different;
  try {
    const note = await answer('Draft an outline',{reply:'A plain snapshot'});
    await saveArtifact(q,user,chat,note,true);
    await pinArtifact(q,user,chat,note,true);
    await expect(pinArtifact(q,user,chat,note,true,revision)).rejects.toThrow();
    await expect(pinArtifact(q,user,sourceChat,root,true,note)).rejects.toThrow();
    expect(await pinnedArtifacts(q,user)).toEqual({pins:[
      {conversationId:different,conversationTitle:'Another',agentId:'account_analyst',
        title:'A plain snapshot',messageId:note,createdAt:expect.any(String)},
      {conversationId:sourceChat,conversationTitle:'Artifact test',agentId:'account_analyst',
        title:'Bookings',messageId:revision,createdAt:expect.any(String)},
    ]});
    expect(await pinnedArtifacts(q,other)).toEqual({pins:[]});
    await expect(pinArtifact(q,other,sourceChat,root,false,revision)).rejects.toThrow();
    await q`update app.conversation set archived_at=now() where id=${different}`;
    expect((await pinnedArtifacts(q,user)).pins.map(p=>p.messageId)).toEqual([revision]);
    await pinArtifact(q,user,sourceChat,root,true,fresh,revision);
    await expect(pinArtifact(q,user,sourceChat,root,false,revision)).rejects.toThrow();
    await expect(pinArtifact(q,user,sourceChat,root,true,root,revision)).rejects.toThrow();
    expect((await pinnedArtifacts(q,user)).pins.map(p=>p.messageId)).toEqual([fresh]);
    await pinArtifact(q,user,sourceChat,root,false,fresh);
    expect((await pinnedArtifacts(q,user)).pins).toEqual([]);
  } finally {
    await q`update app.conversation set archived_at=null where id=${different}`;
    await q`update app.artifact_view set pinned=false,pinned_message_id=null where conversation_id=${different}`;
    chat = sourceChat;
  }
});

test('the Library never indexes an old summary or ad inference, even after a linked refresh',async () => {
  const reports = {report:'ok',reportName:'client_summary',extra:'ad_breakdown'} as const;
  const root = await answer('Did you not check the agent tax manager for Mango?',{
    ...reports,handoff:true,reply:'There is nothing outstanding.\nPrivate details',
  });
  expect(await saveArtifact(q,user,chat,root,true)).toBe(true);
  await pinArtifact(q,user,chat,root,true);
  async function check(id:string) {
    expect(await pinnedArtifacts(q,user)).toEqual({pins:[{
      conversationId:chat,conversationTitle:'Artifact test',messageId:id,agentId:'account_analyst',
      title:'Creative uploads',createdAt:expect.any(String),
    }]});
    expect(await pinnedArtifacts(q,other)).toEqual({pins:[]});
  }
  await check(root);
  const revision = await answer('Refresh this artifact',{...reports,source:root,reply:'Everything is clear for Mango.'});
  expect(await saveArtifact(q,user,chat,revision)).toBe(true);
  await pinArtifact(q,user,chat,root,true,revision,root);
  await check(revision);
  await q`update app.source_connection set enabled=false where platform='meta'`;
  try { expect(await pinnedArtifacts(q,user)).toEqual({pins:[]}); }
  finally { await q`update app.source_connection set enabled=true where platform='meta'`; }
});

test('additions to a historical upload answer use only their own approved report evidence',async () => {
  const root = await answer('Show pending uploads for Mango',{report:'ok',reportName:'client_summary',reply:'Nothing outstanding.'});
  expect(await saveArtifact(q,user,chat,root,true)).toBe(true);
  let previous: string | undefined;
  for (const [topic,reportName,reply,title] of [
    ['pending uploads','creative_uploads','## 3 pending uploads for Mango','3 pending uploads for Mango'],
    ['pending uploads','ad_breakdown','Everything is clear for Mango.','Creative uploads'],
    ['daily bookings','booking_breakdown','## Daily bookings','Daily bookings'],
    ['bookings','booking_breakdown','There are no pending uploads for Mango.','Creative uploads'],
  ] as const) {
    const id = await answer('Add ' + topic + ' to this artifact',{source:root,report:'ok',reportName,reply});
    expect(await saveArtifact(q,user,chat,id)).toBe(true);
    await pinArtifact(q,user,chat,root,true,id,previous);
    expect((await pinnedArtifacts(q,user)).pins.map(p=>[p.messageId,p.title])).toEqual([[id,title]]);
    previous = id;
  }
});

test('a booking refresh uses the selected addition even when a later ad request mentions uploads',async () => {
  const root = await answer('Show pending uploads for Mango',{report:'ok',reportName:'client_summary',reply:'Nothing outstanding.'});
  expect(await saveArtifact(q,user,chat,root,true)).toBe(true);
  const bookings = await answer('Add bookings to this artifact',{source:root,report:'ok',reply:'11 bookings today'});
  expect(await saveArtifact(q,user,chat,bookings)).toBe(true);
  const ads = await answer('Add pending uploads to this artifact',{source:root,report:'ok',reportName:'ad_breakdown',reply:'Everything is clear for Mango.'});
  expect(await saveArtifact(q,user,chat,ads)).toBe(true);
  const refreshed = await answer('Refresh this artifact',{source:bookings,report:'ok',reply:'12 bookings today'});
  expect(await saveArtifact(q,user,chat,refreshed)).toBe(true);
  await pinArtifact(q,user,chat,root,true,refreshed);
  expect((await pinnedArtifacts(q,user)).pins.map(p=>p.title)).toEqual(['12 bookings today']);
  // The refresh keeps its own approved booking report, but an inaccessible
  // predecessor cannot supply a title or evidence.
  await q`update app.card set status='cancelled' where id=(select card_id from app.message where id=${bookings})`;
  expect((await pinnedArtifacts(q,user)).pins.map(p=>p.title)).toEqual(['Booking report']);
});

test('only the selected authorized booking addition can substantiate a chain of refresh titles',async () => {
  const root = await answer('Show pending uploads for Mango',{report:'ok',reportName:'client_summary',reply:'Nothing outstanding.'});
  expect(await saveArtifact(q,user,chat,root,true)).toBe(true);
  const stale = 'Everything is clear for Mango.';
  async function save(source:string,content:string,reply:string,handoff=false) {
    const id = await answer(content,{source,report:'ok',reply,handoff});
    expect(await saveArtifact(q,user,chat,id)).toBe(true);
    return id;
  }
  const bookings = await save(root,'Add bookings to this artifact','11 bookings today',true);
  const uploads = await save(root,'Add pending uploads to this artifact',stale);
  const refresh = (id:string,reply:string) => save(id,'Refresh this artifact',reply);
  const unsupported = await refresh(uploads,stale);
  let previous:string|undefined;
  async function check(id:string,title:string) {
    if (id!==previous) await pinArtifact(q,user,chat,root,true,id,previous);
    previous=id;
    const {pins} = await pinnedArtifacts(q,user);
    expect(pins.map(p=>[p.messageId,p.title])).toEqual([[id,title]]);
    expect(JSON.stringify(pins)).not.toContain(stale);
    const board = await artifactBoard(q,user,chat,id);
    const current = board.views.find(v=>v.messageId===id);
    expect(current).toBeDefined();
    expect(current?.verifiedBookingSource).toBe(title==='Booking report' ? undefined : true);
    expect(JSON.stringify(board)).not.toContain(stale);
  }
  await check(unsupported,'Booking report');
  await check(await refresh(unsupported,stale),'Booking report');
  const first = await refresh(bookings,'12 bookings today');
  const second = await refresh(first,'13 bookings today');
  await check(second,'13 bookings today');
  const claim = await refresh(bookings,'Upload queue: empty');
  await check(await refresh(claim,stale),'Booking report');
  // Identical report inputs on a safe sibling cannot replace missing evidence.
  await q`update app.card set input=input #- '{artifact,sourceId}' where id=(select card_id from app.message where id=${unsupported})`;
  await check(unsupported,'Booking report');
  for (const source of [bookings,first]) {
    await q`update app.card set status='cancelled' where id=(select card_id from app.message where id=${source})`;
    await check(second,'Booking report');
    await q`update app.card set status='done' where id=(select card_id from app.message where id=${source})`;
  }
  await check(second,'13 bookings today');
  await q`update app.handoff_rule set to_agent='meta_manager' where from_agent='mother' and to_agent='account_analyst'`;
  try { await check(second,'Booking report'); }
  finally { await q`update app.handoff_rule set to_agent='account_analyst' where from_agent='mother' and to_agent='meta_manager'`; }
  await check(second,'13 bookings today');
  // A changed period no longer matches even if the original call is still authorized.
  await q`update app.run_event set data=jsonb_set(data,'{reportPeriod,from}','"2026-01-02"')
    where run_id=(select run_id from app.message where id=${bookings}) and type='tool.completed'`;
  await check(second,'Booking report');
});

test('a same-period daily reformat cannot validate uploads or relabel a normal booking answer',async () => {
  await answer('Client summary',{report:'ok',reportName:'client_summary'});
  const input = {view:'daily_bookings',filters:[{column:'metric_date',op:'between',value:[period.from,period.to]}]};
  for (const [prompt,reply] of [
    ['Pending uploads for Mango by day','Nothing outstanding for Mango.'],
    ['Reformat by day','There are **no pending uploads** for Mango.'],
    ['Reformat by day','There are no pending uploads for Mango.'],
    ['Reformat by day','Mango upload queue: empty'],
    ['Reformat by day','Upload queue: 0 pending for Mango'],
    ['Show bookings by day','## Daily bookings\nPrivate details exclude pending uploads.'],
  ] as const) {
    const id = await answer(prompt,{reply});
    await q`insert into app.run_event(run_id,conversation_id,type,data)
      select run_id,conversation_id,'tool.started',${JSON.stringify({name:'query_data',input})}::jsonb from app.message where id=${id}`;
    await q`insert into app.run_event(run_id,conversation_id,type,data)
      select run_id,conversation_id,'tool.completed','{"name":"query_data","isError":false}' from app.message where id=${id}`;
    expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
    await pinArtifact(q,user,chat,id,true);
  }
  const result = await pinnedArtifacts(q,user);
  expect(result.pins.map(p=>p.title)).toEqual(['Daily bookings',...Array(5).fill('Creative uploads')]);
  expect(JSON.stringify(result)).not.toContain('Mango');
});

test('only an authorized tracker report can substantiate an upload title and unrelated ad titles survive',async () => {
  for (const [prompt,reportName,reply] of [
    ['Show pending uploads for Mango','client_summary','There are no pending uploads for Mango.'],
    ['Ads waiting to be uploaded','creative_performance','None left'],
    ['Compare campaigns without the upload queue','ad_breakdown','**Campaign results**'],
    ['Compare campaigns by bookings, not pending uploads','ad_breakdown','Campaigns by bookings, not pending uploads'],
    ['Show pending uploads','creative_uploads','## Pending uploads by team'],
  ] as const) {
    const id = await answer(prompt,{report:'ok',reportName,reply});
    expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
    await pinArtifact(q,user,chat,id,true);
  }
  expect((await pinnedArtifacts(q,user)).pins.map(p=>p.title)).toEqual([
    'Pending uploads by team','Campaigns by bookings, not pending uploads','Campaign results','Creative uploads','Creative uploads',
  ]);
});

test('the bounded library exposes no IDs, counts or continuation for revoked pins',async () => {
  const older = await answer('Earlier answer',{reply:'## **Older match**\nPrivate body'});
  await saveArtifact(q,user,chat,older,true);
  await pinArtifact(q,user,chat,older,true);
  const report = await answer('/artifact numbers',{report:'ok'});
  await saveArtifact(q,user,chat,report);
  await q`with newer as (
    insert into app.message(conversation_id,role,agent_id,run_id,card_id,content)
      select conversation_id,role,agent_id,run_id,card_id,'Sensitive heading' from app.message cross join generate_series(1,81)
      where id=${report} returning id
    ) insert into app.artifact_view(message_id,conversation_id,artifact_id,action,pinned,pinned_message_id,report_seqs)
       select id,${chat},id,'create',true,id,report_seqs from newer cross join app.artifact_view where message_id=${report}`;
  const {pins} = await pinnedArtifacts(q,user);
  expect(pins).toHaveLength(82);
  expect(pins.at(-1)?.messageId).toBe(older);
  await q`update app.source_connection set enabled=false where platform='ghl'`;
  try {
    expect(await pinnedArtifacts(q,user)).toEqual({pins:[pins.at(-1)!]});
  } finally { await q`update app.source_connection set enabled=true where platform='ghl'`; }
},20000);

test('a denied pin reveals neither title nor ID and cannot be overwritten via its still-visible original', async () => {
  const root = await answer('/artifact bookings',{report:'ok'});
  await saveArtifact(q,user,chat,root);
  const id = await answer('Add KPIs to this artifact',{source:root,report:'ok',reportName:'ad_breakdown',reply:'Private title'});
  await saveArtifact(q,user,chat,id);
  await pinArtifact(q,user,chat,root,true,id);
  expect((await pinnedArtifacts(q,user)).pins[0]?.messageId).toBe(id);
  await q`insert into app.source_account_access(account_id,enabled,updated_by)
    select id,false,${user} from app_private.connection_inventory where client_id=${client} and platform='meta'`;
  try {
    expect(await pinnedArtifacts(q,user)).toEqual({pins:[]});
    const board = await artifactBoard(q,user,chat,id);
    expect(board.previewId).toBeUndefined();
    expect(board.views.map(v=>[v.messageId,v.pinned,v.pinnedMessageId])).toEqual([[root,false,undefined]]);
    await expect(pinArtifact(q,user,chat,root,true)).rejects.toThrow();
    await expect(pinArtifact(q,user,chat,root,false,id)).rejects.toThrow();
    await expect(artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:id})).rejects.toThrow();
    await q`delete from app.source_account_access where updated_by=${user}`;
    expect((await pinnedArtifacts(q,user)).pins.map(p=>p.messageId)).toEqual([id]);
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    expect((await pinnedArtifacts(q,user)).pins).toEqual([]);
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
  } finally {
    await q`delete from app.source_account_access where updated_by=${user}`;
    await q`update app.source_connection set enabled=true where platform='ghl'`;
  }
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
  await pinArtifact(q,user,chat,id,true);
  expect((await pinnedArtifacts(q,user)).pins).toHaveLength(1);
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{report}')`;
  try {
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    expect((await pinnedArtifacts(q,user)).pins).toEqual([]);
    for (const link of [id,legacy]) expect((await artifactBoard(q,user,chat,link)).previewId).toBeUndefined();
    await expect(artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:id})).rejects.toThrow();
    await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
  } finally {
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
  }
  await q`delete from app.user_client_access where user_id=${user} and client_id=${client}`;
  try {
    expect(await artifactViews(q,user,chat)).toEqual([]);
    expect((await pinnedArtifacts(q,user)).pins).toEqual([]);
    expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
    await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
  } finally {
    await q`insert into app.user_client_access values (${user},${client})`;
  }
});


test('known routing denials and partial report sets cannot become saved views',async () => {
  for (const reply of ['No client by that name in your accounts.', "You don't have access to the Sales Manager. Ask an admin.",
    'You don’t have access to the Analyst. Ask the Sales Manager or an admin.']) {
    const id = await answer('/artifact totals',{reply});
    expect(await saveArtifact(q,user,chat,id)).toBe(false);
    expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
    expect((await artifactBoard(q,user,chat,id)).previewId).toBeUndefined();
  }
  const mixed = await answer('/artifact totals',{report:'ok',extra:'unknown_report'});
  expect(await saveArtifact(q,user,chat,mixed)).toBe(false);
  expect(await saveArtifact(q,user,chat,mixed,true)).toBe(false);
});

test('a selected text view cannot supply an unrelated client or answer for follow-ups',async () => {
  const id = await answer('/artifact outline');
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  await answer('Unrelated subsequent question');
  for (const content of ['Add detail to this artifact','Refresh this artifact']) {
    await expect(artifactRequest(q,user,chat,{content,artifactSourceId:id,clientId:second})).rejects.toThrow(/connected report/);
  }
});

test('all clients and reports are required for a successful refresh',async () => {
  const id = await answer('/artifact compare',{report:'ok',multi:true});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  const request = {content:'Refresh this artifact',artifactSourceId:id};
  await expect(artifactRequest(q,user,chat,{...request,clientId:client})).rejects.toThrow(/all clients/);
  expect((await artifactRequest(q,user,chat,request))?.scope).toEqual([client,second]);
  const partial = await answer(request.content,{source:id,report:'ok',handoff:true});
  expect(await saveArtifact(q,user,chat,partial)).toBe(false);
  const full = await answer(request.content,{source:id,report:'ok',multi:true});
  expect(await saveArtifact(q,user,chat,full)).toBe(true);
  expect((await artifactViews(q,user,chat,full))[0]?.reportSeqs).toHaveLength(2);
});

for (const reportName of ['record_list','creative_uploads','booking_breakdown','appointment_outcomes','lead_quality',
  'square_payments','client_summary','ad_breakdown','creative_performance']) {
  test(reportName + ' revocation excludes previews, promotion, listing, pin and updates',async () => {
    const id = await answer('/artifact report',{report:'ok',reportName});
    const legacy = await answer('Show the report',{report:'ok',reportName});
    expect(await saveArtifact(q,user,chat,id)).toBe(true);
    expect((await artifactBoard(q,user,chat,legacy)).previewId).toBe(legacy);
    expect((await artifactViews(q,user,chat,id))).toHaveLength(1);
    if (reportName === 'record_list') {
      await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data}')
        on conflict (user_id,agent_id) do update set disabled_tools='{query_data}'`;
    } else if (reportName === 'creative_uploads') {
      await q`update app.user_agent_access set level=0 where user_id=${user} and access_group='meta'`;
      expect((await artifactViews(q,user,chat,id))).toHaveLength(1);
      await q`update app.user_agent_access set level=0 where user_id=${user} and access_group='creative'`;
    } else if (reportName === 'square_payments') {
      await q`update app.optional_source_connection set enabled=false where platform='square'`;
    } else {
      await q`update app.source_connection set enabled=false where platform=${['lead_quality','ad_breakdown'].includes(reportName)?'meta':'ghl'}`;
    }
    try {
      expect((await artifactBoard(q,user,chat,legacy)).previewId).toBeUndefined();
      expect(await saveArtifact(q,user,chat,legacy,true)).toBe(false);
      expect(await artifactViews(q,user,chat,id)).toEqual([]);
      await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
      for (const content of ['Add KPIs to this artifact','Refresh this artifact']) {
        await expect(artifactRequest(q,user,chat,{content,artifactSourceId:id})).rejects.toThrow();
      }
    } finally {
      await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
      await q`update app.user_agent_access set level=1 where user_id=${user} and access_group in ('creative','meta')`;
      await q`update app.source_connection set enabled=true where platform in ('ghl','meta')`;
      await q`update app.optional_source_connection set enabled=true where platform='square'`;
    }
  });
}

test('a text answer based on a flexible query still requires its tool and connected accounts',async () => {
  const id = await answer('List campaigns');
  await q`insert into app.run_event(run_id,conversation_id,type,data)
    select run_id,conversation_id,'tool.started','{"name":"query_data","input":{"view":"campaigns"}}'
    from app.message where id=${id}`;
  expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
  await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'account_analyst','{query_data}')
    on conflict (user_id,agent_id) do update set disabled_tools='{query_data}'`;
  try {
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
    expect(await artifactViews(q,user,chat,id)).toHaveLength(1);
    await q`insert into app.source_account_access(account_id,enabled,updated_by)
      select id,false,${user} from app_private.connection_inventory where client_id=${client} and platform='meta'`;
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
  } finally {
    await q`update app.specialist_access set disabled_tools='{}' where user_id=${user}`;
    await q`delete from app.source_account_access where updated_by=${user}`;
  }
});

test('query pins require positive coverage even when the last source disappears from inventory',async () => {
  const ads = await answer('Campaigns'), bookings = await answer('Appointments');
  for (const [id,view] of [[ads,'campaigns'],[bookings,'appointments']] as const) {
    await q`insert into app.run_event(run_id,conversation_id,type,data)
      select run_id,conversation_id,'tool.started',${JSON.stringify({name:'query_data',input:{view}})}::jsonb
      from app.message where id=${id}`;
    expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
    await pinArtifact(q,user,chat,id,true);
  }
  const pins = async () => (await pinnedArtifacts(q,user)).pins.map(p=>p.messageId);
  expect(await pins()).toEqual([bookings,ads]);
  try {
    await pg.exec('reset role');
    await q`update src.agency_source_account set status='inactive' where client_id=${client}`;
    await pg.exec('set role koup_agents_api');
    expect(await pins()).toEqual([bookings]);
    await expect(pinArtifact(q,user,chat,ads,false)).rejects.toThrow();
    await pg.exec('reset role');
    await q`update src.agency_integration_mapping set provider='disconnected' where client_id=${client}`;
    await pg.exec('set role koup_agents_api');
    expect(await pins()).toEqual([]);
    expect(await saveArtifact(q,user,chat,bookings,true)).toBe(false);
  } finally {
    await pg.exec('reset role');
    await q`update src.agency_source_account set status='active' where client_id=${client}`;
    await q`update src.agency_integration_mapping set provider='ghl' where client_id=${client}`;
    await pg.exec('set role koup_agents_api');
  }
  expect(await pins()).toEqual([bookings,ads]);
});

test('missing references cannot turn a saved report into a text-only snapshot',async () => {
  const id = await answer('/artifact bookings',{report:'ok'});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  await pinArtifact(q,user,chat,id,true);
  await q`update app.artifact_view set report_seqs='{}' where message_id=${id}`;
  expect(await artifactBoard(q,user,chat,id)).toEqual({views:[]});
  expect((await pinnedArtifacts(q,user)).pins).toEqual([]);
});

test('a different live account cannot authorize an explicitly filtered snapshot',async () => {
  const [original] = await q`select id from app_private.connection_inventory where client_id=${client} and platform='meta'`;
  const extra = crypto.randomUUID();
  await pg.exec('reset role');
  await q`insert into src.agency_source_account values (${extra},${client},'facebook','New account','active')`;
  await pg.exec('set role koup_agents_api');
  try {
    for (const [view,column,op,value] of [
      ['campaigns','source_account_id','eq',original!.id],
      ['source_accounts','id','in',[original!.id,extra]],
    ]) {
      const id = await answer('Show the matching account');
      const input = {view,filters:[{column,op,value}]};
      await q`insert into app.run_event(run_id,conversation_id,type,data)
        select run_id,conversation_id,'tool.started',${JSON.stringify({name:'query_data',input})}::jsonb
        from app.message where id=${id}`;
      expect(await saveArtifact(q,user,chat,id,true)).toBe(true);
      await pinArtifact(q,user,chat,id,true);
    }
    expect((await pinnedArtifacts(q,user)).pins).toHaveLength(2);
    await pg.exec('reset role');
    await q`update src.agency_source_account set status='inactive' where id=${original!.id}`;
    await pg.exec('set role koup_agents_api');
    expect(await pinnedArtifacts(q,user)).toEqual({pins:[]});
    expect(await artifactViews(q,user,chat)).toEqual([]);
  } finally {
    await pg.exec('reset role');
    await q`update src.agency_source_account set status='active' where id=${original!.id}`;
    await q`delete from src.agency_source_account where id=${extra}`;
    await pg.exec('set role koup_agents_api');
  }
});

test('only snapshot reports may omit dates, including on add and refresh',async () => {
  const id = await answer('/artifact totals',{report:'missing dates'});
  expect(await saveArtifact(q,user,chat,id)).toBe(false);
  expect(await saveArtifact(q,user,chat,id,true)).toBe(false);
  expect((await artifactBoard(q,user,chat,id)).previewId).toBeUndefined();
  const dated = await answer('/artifact totals',{report:'ok',multi:true});
  expect(await saveArtifact(q,user,chat,dated)).toBe(true);
  await q`update app.run_event set data=data-'reportPeriod' where seq=(
    select max(seq) from app.run_event where run_id=(select run_id from app.message where id=${dated})
    and type='tool.completed')`;
  expect(await artifactViews(q,user,chat,dated)).toEqual([]);
  const hidden = await artifactBoard(q,user,chat,dated);
  expect(hidden.views.some(v=>v.messageId===dated)).toBe(false);
  expect(hidden.previewId).toBeUndefined();
  await expect(pinArtifact(q,user,chat,dated,true)).rejects.toThrow();
  const snapshot = await answer('/artifact uploads',{report:'missing dates',reportName:'creative_uploads'});
  expect(await saveArtifact(q,user,chat,snapshot)).toBe(true);
  expect((await artifactViews(q,user,chat)).some(v=>v.messageId===snapshot)).toBe(true);
  await pinArtifact(q,user,chat,snapshot,true);
  for (const content of ['Add KPIs to this artifact','Refresh this artifact']) {
    await expect(artifactRequest(q,user,chat,{content,artifactSourceId:dated})).rejects.toThrow();
    expect((await artifactRequest(q,user,chat,{content,artifactSourceId:snapshot}))?.scope).toEqual([client]);
  }
});

test('hidden and inactive Agent 1 clients invalidate uploads even with roster and specialist grants',async () => {
  const id = await answer('/artifact uploads',{report:'ok',reportName:'creative_uploads'});
  const legacy = await answer('Uploads',{report:'ok',reportName:'creative_uploads'});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  const [grants] = await q`select has_function_privilege('koup_ai_runtime',
    'app_private.artifact_upload_allowed(uuid,text,uuid)','execute') as direct`;
  expect(grants?.direct).toBe(false);
  for (const hidden of [true,false]) {
    await pg.exec('reset role');
    await q`update src.agent_client_settings set hidden=${hidden} where client_id=${client}`;
    await q`update src.client set status=${hidden ? 'active' : 'inactive'} where id=${client}`;
    await pg.exec('set role koup_agents_api');
    try {
      expect(await artifactViews(q,user,chat,id)).toEqual([]);
      expect((await artifactBoard(q,user,chat,legacy)).previewId).toBeUndefined();
      expect(await saveArtifact(q,user,chat,legacy,true)).toBe(false);
      await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
      await expect(artifactRequest(q,user,chat,{artifactSourceId:id,content:'Refresh this artifact'})).rejects.toThrow();
    } finally {
      await pg.exec('reset role');
      await q`update src.agent_client_settings set hidden=false where client_id=${client}`;
      await q`update src.client set status='active' where id=${client}`;
      await pg.exec('set role koup_agents_api');
    }
  }
});

test('pinning a directly linked older revision keeps it and its original in the returned board',async () => {
  const root = await answer('/artifact total',{report:'ok'});
  expect(await saveArtifact(q,user,chat,root)).toBe(true);
  const revision = await answer('Add KPIs to this artifact',{source:root,report:'ok'});
  expect(await saveArtifact(q,user,chat,revision)).toBe(true);
  const note = await answer('A later answer');
  await q`with newer as (
    insert into app.message(conversation_id,role,agent_id,run_id,card_id,content)
      select conversation_id,role,agent_id,run_id,card_id,'Later' from app.message cross join generate_series(1,400)
      where id=${note} returning id
    ) insert into app.artifact_view(message_id,conversation_id,artifact_id,action)
       select id,${chat},id,'create' from newer`;
  expect((await artifactBoard(q,user,chat,null)).views.some(v => v.messageId === revision)).toBe(false);
  await pinArtifact(q,user,chat,root,true);
  const { views } = await artifactBoard(q,user,chat,revision);
  expect(views.filter(v => v.artifactId === root).map(v => [v.messageId,v.pinned])).toEqual([[revision,true],[root,true]]);
  await q`update app.artifact_view set pinned=true,pinned_message_id=message_id where conversation_id=${chat} and action='create'`;
  const {pins} = await pinnedArtifacts(q,user);
  expect(pins).toHaveLength(ARTIFACT_PIN_LIMIT);
  expect(pins.every(pin=>pin.title==='Later')).toBe(true);
}, 60000);

test('direct booking reads bind the resolved zone and recheck the Analyst and GHL grants, without record access',async () => {
  const timezone = 'America/New_York';
  const direct = {direct:true,report:'ok' as const,timezone};
  await q`insert into app.agent_tool values ('mother','booking_counts')`;
  try {
    const missing = await answer('/artifact totals',{...direct,timezone:undefined});
    expect(await saveArtifact(q,user,chat,missing)).toBe(false);
    const id = await answer('/artifact totals',direct);
    expect(await saveArtifact(q,user,chat,id)).toBe(true);
    const [root] = await artifactViews(q,user,chat,id);
    expect(root!.reportSeqs).toHaveLength(1);
    const seq = root!.reportSeqs[0]!;
    expect(await reportHistory(q,user,chat,{seq})).toEqual([]);
    const request = await artifactRequest(q,user,chat,{content:'Refresh this artifact',artifactSourceId:id});
    const questionId=crypto.randomUUID();
    await q`insert into app.message(id,conversation_id,role,author_user_id,content) values
      (${questionId},${chat},'user',${user},'Refresh this artifact')`;
    const queued={agent_id:'mother',acting_user_id:user, conversation_id:chat, client_id:client, client_scope:[client],
      input:{artifact:request!.artifact, messageId:questionId}};
    expect(await artifactAtDispatch(q,queued,undefined)).toEqual(request?.text);
    expect(request?.text).toContain(timezone);
    expect(request?.text).toContain(period.from);
    const different = await answer('Refresh this artifact',{...direct,source:id,timezone:'UTC'});
    expect(await saveArtifact(q,user,chat,different)).toBe(false);
    const specialist = await answer('Refresh this artifact',{source:id,report:'ok',reportName:'booking_counts',timezone});
    expect(await saveArtifact(q,user,chat,specialist)).toBe(true);
    await q`update app.source_connection set enabled=false where platform='ghl'`;
    await expect(artifactAtDispatch(q,queued,undefined)).rejects.toThrow();
    await expect(artifactAtDispatch(q,queued,queued)).rejects.toThrow();
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`update app.user_agent_access set level=0 where user_id=${user} and access_group='analyst'`;
    expect(await artifactViews(q,user,chat,id)).toEqual([]);
    await expect(pinArtifact(q,user,chat,id,true)).rejects.toThrow();
    await expect(artifactAtDispatch(q,queued,undefined)).rejects.toThrow();
  } finally {
    await q`update app.user_agent_access set level=1 where user_id=${user} and access_group='analyst'`;
    await q`update app.source_connection set enabled=true where platform='ghl'`;
    await q`delete from app.agent_tool where agent_id='mother' and tool='booking_counts'`;
  }
});

test('booking refresh requires the exact explicit comparison as well as the primary window and clock', async () => {
  const compare = {from:'2025-12-01',to:'2025-12-07'};
  const opts = {report:'ok' as const,reportName:'booking_counts',timezone:'America/Denver'};
  const source = await answer('/artifact compare bookings',{...opts,compare});
  expect(await saveArtifact(q,user,chat,source)).toBe(true);
  const content = 'Refresh this artifact';
  const request = await artifactRequest(q,user,chat,{content,artifactSourceId:source});
  expect(request?.text).toContain(JSON.stringify(compare));
  for (const baseline of [undefined,{from:'2025-12-25',to:'2025-12-31'},compare]) {
    const refreshed = await answer(content,{...opts,source,compare:baseline});
    expect(await saveArtifact(q,user,chat,refreshed)).toBe(baseline===compare);
  }
});

test('long booking comparisons keep their clock only from a valid top-level result', () => {
  const header = {...period,timezone:'America/Los_Angeles'};
  const raw = JSON.stringify({...header,rows:'x'.repeat(10000)});
  expect(resolvedPeriod(raw,true)).toEqual(header);
  expect(resolvedPeriod(raw.slice(0,500),true)).toEqual(header);
  expect(resolvedPeriod(JSON.stringify({result:raw}).slice(0,500),true)).toEqual(header);
  for (const value of [period,{...header,timezone:'GMT-7'},{...header,timezone:'Invalid/Time'},{rows:[header]}]) {
    expect(resolvedPeriod(JSON.stringify(value),true)).toBeUndefined();
  }
});

test('artifact updates recheck the actual recipient and exact inherited scope at each dispatch', async () => {
  const id = await answer('/artifact compare',{report:'ok',multi:true});
  expect(await saveArtifact(q,user,chat,id)).toBe(true);
  const content = 'Refresh this artifact';
  const request = await artifactRequest(q,user,chat,{content,artifactSourceId:id});
  const messageId = crypto.randomUUID();
  await q`insert into app.message(id,conversation_id,role,author_user_id,content) values
    (${messageId},${chat},'user',${user},${content})`;
  const root = {agent_id:'mother',acting_user_id:user,conversation_id:chat,client_id:null,client_scope:[client,second],
    input:{artifact:request!.artifact,messageId}};
  const child = {...root,agent_id:'meta_manager',client_scope:[second,client],input:{text:'Refresh both'}};
  await expect(artifactAtDispatch(q,root,undefined)).rejects.toThrow('unavailable');
  await q`insert into app.agent_tool values ('mother','route_to_agent')`;
  try {
    expect(await artifactAtDispatch(q,root,undefined)).toBe(request!.text);
    expect(await artifactAtDispatch(q,child,root)).toBeUndefined();
    for (const override of [{client_id:client},{client_scope:[client]},{client_scope:[second,second]},
      {client_scope:null},{client_scope:[client,second,other]},{agent_id:undefined}]) {
      await expect(artifactAtDispatch(q,{...child,...override},root)).rejects.toThrow('unavailable');
    }
    await q`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${user},'meta_manager','{report}')`;
    try {
      expect(await artifactAtDispatch(q,root,undefined)).toBe(request!.text);
      await expect(artifactAtDispatch(q,child,root)).rejects.toThrow('unavailable');
      await expect(artifactAtDispatch(q,{...root,agent_id:'meta_manager'},undefined)).rejects.toThrow('unavailable');
    } finally {
      await q`delete from app.specialist_access where user_id=${user} and agent_id='meta_manager'`;
    }
  } finally {
    await q`delete from app.agent_tool where agent_id='mother' and tool='route_to_agent'`;
  }
});

test('Mother routes record lists without receiving query access and cannot substitute routing for booking access', async () => {
  await q`insert into app.agent_tool values ('mother','route_to_agent')`;
  try {
    for (const reportName of ['record_list','booking_counts']) {
      const id = await answer('/artifact report',{report:'ok',reportName,timezone:'America/New_York'});
      expect(await saveArtifact(q,user,chat,id)).toBe(true);
      const content = 'Refresh this artifact';
      const request = await artifactRequest(q,user,chat,{content,artifactSourceId:id});
      const messageId = crypto.randomUUID();
      await q`insert into app.message(id,conversation_id,role,author_user_id,content) values
        (${messageId},${chat},'user',${user},${content})`;
      const root = {agent_id:'mother',acting_user_id:user,conversation_id:chat,client_id:client,client_scope:[client],
        input:{artifact:request!.artifact,messageId}};
      const child = {...root,agent_id:'meta_manager',client_id:null,input:{text:'Read again'}};
      if (reportName === 'record_list') {
        expect(await artifactAtDispatch(q,root,undefined)).toBe(request!.text);
        await expect(artifactAtDispatch(q,child,root)).rejects.toThrow('unavailable');
        expect(await artifactAtDispatch(q,{...child,agent_id:'account_analyst'},root)).toBeUndefined();
      } else {
        await expect(artifactAtDispatch(q,root,undefined)).rejects.toThrow('unavailable');
        await q`insert into app.agent_tool values ('mother','booking_counts')`;
        expect(await artifactAtDispatch(q,root,undefined)).toBe(request!.text);
        expect(await artifactAtDispatch(q,child,root)).toBeUndefined();
      }
    }
    const [mother] = await q`select app_private.tool_allowed(${user},'mother','report') as report,
      app_private.tool_allowed(${user},'mother','query_data') as query`;
    expect(mother).toEqual({report:false,query:false});
  } finally {
    await q`delete from app.agent_tool where agent_id='mother' and tool in ('route_to_agent','booking_counts')`;
  }
});

test('a disabled source or account invalidates a queued artifact at root and handoff dispatch', async () => {
  for (const reportName of ['ad_breakdown','creative_performance','client_summary','square_payments']) {
    const source = await answer('/artifact client report',{report:'ok',reportName});
    expect(await saveArtifact(q,user,chat,source)).toBe(true);
    const content = 'Refresh this artifact';
    const request = await artifactRequest(q,user,chat,{content,artifactSourceId:source});
    const messageId=crypto.randomUUID();
    await q`insert into app.message(id,conversation_id,role,author_user_id,content) values
      (${messageId},${chat},'user',${user},${content})`;
    const queued = {agent_id:'account_analyst',acting_user_id:user, conversation_id:chat, client_id:client, client_scope:[client],
      input:{artifact:request!.artifact,messageId}};
    const child = {...queued,agent_id:'account_analyst',input:{brief:'Recheck the report'}};
    const assertBlocked = async () => {
      expect(await artifactViews(q,user,chat,source)).toEqual([]);
      await expect(artifactAtDispatch(q,queued,undefined)).rejects.toThrow();
      await expect(artifactAtDispatch(q,child,queued)).rejects.toThrow();
    };
    const square = reportName === 'square_payments';
    expect(await artifactAtDispatch(q,queued,undefined)).toEqual(request!.text);
    try {
      if (square) await q`update app.optional_source_connection set enabled=false where platform='square'`;
      else await q`update app.source_connection set enabled=false where platform='meta'`;
      await assertBlocked();
    } finally {
      if (square) await q`update app.optional_source_connection set enabled=true where platform='square'`;
      else await q`update app.source_connection set enabled=true where platform='meta'`;
    }
    const [account] = await q`select case when ${square} then md5('seller')::uuid else
      (select id from app_private.connection_inventory where client_id=${client} and platform='meta' limit 1) end as id`;
    try {
      await q`insert into app.source_account_access(account_id,enabled,updated_by) values (${account!.id},false,${user})`;
      await assertBlocked();
    } finally {
      await q`delete from app.source_account_access where account_id=${account!.id}`;
    }
    expect(await artifactAtDispatch(q,queued,undefined)).toEqual(request!.text);
  }
});
