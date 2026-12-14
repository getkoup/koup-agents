// Explicit local integration check. All writes roll back. No daemon or provider runs.
import assert from 'node:assert/strict';
import { emitRunEvent } from '../src/events.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { db, setDbForTests, type Sql } from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';
import { renderTurnContext } from '../src/prompt/turn-context.ts';
import { promptInput } from './prompt-input.ts';
import type { ChatTask } from '@koup-agents/contracts';
import { withActingUser } from '@koup-agents/db';

const cfg = { ...loadConfig(), sessionSecret: crypto.randomUUID() };
const url = new URL(process.env.KOUP_DATABASE_URL!);
assert(['localhost','127.0.0.1'].includes(url.hostname) && url.port === '55450' && url.pathname === '/koup_agents', 'Local Koup Agents development database required');
const pool = db();
const rollback = new Error('finished');
let checks = 0;
try {
  // A delayed message transaction and an independent run stream must not
  // publish in reverse sequence order. Both writers roll back.
  const conversationId = crypto.randomUUID();
  const event = {type:'text.delta' as const,runId:crypto.randomUUID(),text:'Ordering probe'};
  const writer = Promise.withResolvers<number>();
  let pending: Promise<void> | undefined;
  let firstSeq = 0;
  let secondSeq = 0;
  const rollbackOnly = (error:unknown) => { if (error !== rollback) throw error; };
  await pool.begin(async first => {
    firstSeq = await emitRunEvent(first,event,{conversationId});
    pending = pool.begin(async second => {
      await second`set local statement_timeout='5s'`;
      const [worker] = await second`select pg_backend_pid() as pid`;
      writer.resolve(Number(worker!.pid));
      secondSeq = await emitRunEvent(second,event,{conversationId});
      throw rollback;
    }).then(()=>{},rollbackOnly);
    const pid = await writer.promise;
    let ordered = false;
    for (let i=0;i<100 && !secondSeq;i++) {
      const [wait] = await first`select pg_backend_pid()=any(pg_blocking_pids(${pid}::int)) as ordered`;
      if (wait?.ordered) { ordered = true; break; }
      await Bun.sleep(10);
    }
    assert(ordered,'A later event must wait for an uncommitted message in the same chat');
    throw rollback;
  }).then(()=>{},rollbackOnly);
  await pending;
  assert(secondSeq>firstSeq);
  await pool.begin(async tx => {
    setDbForTests(new Proxy(tx, {get(target, prop) {
      return prop === 'begin' ? target.savepoint.bind(target) : Reflect.get(target, prop);
    }}) as unknown as Sql);
    let failOnce = true;
    let firstBooking = true;
    let failChild = true;
    let delegated = '';
    let handoff = '';
    const runner = new FakeRunner(input => {
      if (input.prompt.endsWith('New bookings yesterday?')) {
        const fail = firstBooking;
        firstBooking = false;
        const name = 'mcp__koup__booking_counts';
        const reply = {from:'2026-12-11',to:'2026-12-11',timezone:'America/Denver',totals:{created:3,cancelled:1}};
        return {fail,text:'Three new bookings. One has since been cancelled.',events:[
          {type:'tool_use',name,input:{client_id:client}},
          {type:'tool_result',name,output:JSON.stringify(reply),is_error:false},
        ]};
      }
      if (input.prompt.endsWith('Booking example') || input.prompt.includes('Selected report inputs:')) {
        const period={from:'2026-12-05',to:'2026-12-11'};
        const report={name:'booking_breakdown',dimension:'source',client_id:client,...period};
        return {text:'| Source | Bookings |\n| --- | ---: |\n| Example | 3 |',events:[
          {type:'tool_use',name:'report',input:report},
          {type:'tool_result',name:'report',output:JSON.stringify({...period,total:3}),is_error:false},
        ]};
      }
      if (input.prompt.endsWith('Test recovery') && failOnce) {
        failOnce = false;
        return { fail:true, events:[
          {type:'tool_use',name:'resolve_client',input:{query:'Example'}},
          {type:'tool_result',name:'resolve_client',output:'{}',is_error:false},
        ] };
      }
      if (input.prompt.endsWith('Delegate recovery')) return { effect:async () => {
        const [child] = await tx`select app_private.spawn_card(c.id, 'account_analyst', 'question',
            c.client_id,'Synthetic delegated question',c.input || '{"text":"Simulated lookup"}'::jsonb,
            c.origin,c.client_scope,true,c.conversation_id,null,'agent','mother') as id
          from app.card c join app.run r on c.id=r.card_id where r.id=${input.runId}`;
        delegated = child!.id as string;
      } };
      if (input.prompt.endsWith('Simulated lookup') && failChild) {
        failChild = false;
        return {fail:true};
      }
      if (input.prompt.endsWith('Start without provider')) throw Error('Synthetic startup failure');
      if (input.prompt.endsWith('Ask Sales for evidence')) return { effect:async () => {
        // Mirror app_mcp.handoff's background AI card. Only the root has a messageId.
        const [child] = await tx`select app_private.spawn_card(c.id,'sales_manager','handoff',
            c.client_id,'Check sales','{"brief":"Inspect lead responses"}'::jsonb,app_private.child_origin(c.id),
            array[c.client_id],false,c.conversation_id,null,'agent','account_analyst') as id
          from app.card c join app.run r on c.id=r.card_id where r.id=${input.runId}`;
        handoff = child!.id as string;
      } };
      if (input.prompt.endsWith('Inspect lead responses')) return {delayMs:1600};
      if (input.prompt.endsWith('Attempted write')) return { fail:true,events:[{type:'tool_use',name:'handoff'}] };
      if (input.prompt.endsWith('Slow question')) return { delayMs:450 };
      return {text:'ok'};
    });
    const app = createApp(cfg, runner);
    const [owner] = await tx`select id from app.app_user where active and can_kill_switch`;
    const [admin] = await tx`select id from app.app_user where active and can_admin and not can_kill_switch and role<>'system'`;
    const [member] = await tx`select u.id, c.client_id from app.app_user u join app.user_client_access c on u.id=c.user_id
      where active and not can_admin and role <> 'system' and app_private.tool_allowed(u.id,'account_analyst','report') limit 1`;
    assert(owner && admin && member,'Requires local Owner, Admin and member with Analyst access.');
    const me = member.id as string;
    const boss = owner.id as string;
    const manager = admin.id as string;
    const client = member.client_id as string;
    const sessions = new Map<string,string>();
    async function call(as:string, path:string, method='GET', body?:object, code=200) {
      const res = await app.handle(new Request('http://127.0.0.1/api'+path, {
        method, headers:{cookie:sessions.get(as) ?? as,'content-type':'application/json'},
        body:body ? JSON.stringify(body) : undefined,
      }),{requestIP:()=>null,timeout:()=>{}});
      const data = await res.json() as Record<string, unknown>;
      assert.equal(res.status,code,method+' '+path.split('/')[1]+' returned '+res.status+' expected '+code+(res.status===400?' '+JSON.stringify(data.error):''));
      checks++;
      return {data, cookie:res.headers.get('set-cookie')?.split(';')[0]};
    }
    // Use the same local sign-in flow as the web app, with a separate cookie per account.
    const [otherMember] = await tx`select id from app.app_user where active and role <> 'system' and not can_admin
      and not app_private.tool_allowed(id,'account_analyst','report') limit 1`;
    assert(otherMember, 'Requires another member without reporting access.');
    const restricted = String(otherMember.id);
    await call('', '/session', 'GET', undefined, 401);
    const roster = (await call('', '/users/sign-in')).data.users as {id:string}[];
    for (const userId of [boss,manager,me,restricted]) {
      assert(roster.some(user=>user.id===userId));
      const signed = await call('', '/session', 'POST', {userId});
      assert(signed.cookie && signed.cookie.startsWith('ka_session=') && signed.cookie.length > 11);
      sessions.set(userId,signed.cookie);
      assert.equal(((await call(userId,'/session')).data.user as {id:string}).id,userId);
    }
    await call(me,'/session','POST',{userId:boss},403);
    await call(restricted,'/studio/overview','GET',undefined,403);
    for (const path of ['/agents','/access','/cards?live=1&mine=1','/connections','/studio/overview','/studio/work','/studio/agents/account_analyst','/studio/directory','/briefs','/briefs/options','/user-agents/'+me]) await call(boss,path);
    const list=await call(manager,'/access');
    assert(!JSON.stringify(list.data).includes(boss));
    await call(manager,'/access/users/'+boss,'PUT',{clientOrdinals:[]},403);
    await call(manager,'/access/users/'+manager,'PUT',{clientOrdinals:[]},403);
    await call(manager,'/access/users/'+me,'PUT',{clientOrdinals:[],canAdmin:true},403);
    await call(manager,'/connections/meta','PATCH',{enabled:false},403);
    await call(manager,'/connections/square','PATCH',{enabled:false},403);
    const connectionList = async () => (await call(boss,'/connections')).data.connections as {id:string;enabled:boolean;accessible?:boolean;accountCount:number|null}[];
    const square = (await connectionList()).find(c=>c.id==='square');
    assert(square && typeof square.accessible==='boolean' && square.accountCount===null);
    await call(boss,'/connections/square','PATCH',{enabled:!square.enabled});
    assert.equal((await connectionList()).find(c=>c.id==='square')?.enabled,!square.enabled);
    await call(boss,'/connections/square','PATCH',{enabled:square.enabled});
    await call(boss,'/connections/constructor','PATCH',{enabled:true},404);
    await call(manager,'/studio/overview','GET',undefined,403);
    await call(me,'/view-as','POST',{userId:manager},403);
    const preview=await call(boss,'/view-as','POST',{userId:me});
    assert(preview.cookie);
    const viewing = (await call(preview.cookie,'/session')).data.viewingAs as {previewId:string};
    assert(viewing.previewId);
    await call(preview.cookie,'/view-as');
    await call(preview.cookie,'/conversations','GET',undefined,403);
    await call(preview.cookie,'/cards','GET',undefined,403);
    await call(preview.cookie,'/conversations','POST',{},403);
    await call(preview.cookie,'/session','POST',{userId:boss},403);
    await call(preview.cookie,'/persona','PATCH',{},403);
    await call(preview.cookie,'/dashboards','GET',undefined,403);
    const recipe = {clientId:client,period:7,focus:'bookings'};
    // Old layouts remain private after reassignment and cannot exhaust the active quota.
    const inactive=await tx`insert into app.dashboard(user_id,client_id,focus,period_days)
      select ${me},r.client_id,f,p from app.client_roster r
      cross join unnest(array['bookings','ads','sales','overview']) f cross join unnest(array[1,7,14,30]) p
      where not exists (select from app.user_client_access a where a.client_id=r.client_id and a.user_id=${me})
      limit 50 on conflict do nothing returning id`;
    assert.equal(inactive.length,50);
    await call(me,'/dashboards','POST',recipe);
    await call(me,'/dashboards/'+inactive[0]!.id,'GET',undefined,404);
    await call(restricted,'/dashboards','POST',recipe,403);
    await call(me,'/dashboards','POST',{...recipe,everyone:true},400);
    await call(me,'/dashboards','POST',{...recipe,period:500},400);
    const board = await call(boss,'/dashboards','POST',recipe);
    const boardPath = '/dashboards/'+board.data.id;
    assert.equal((await call(boss,'/dashboards','POST',recipe)).data.id,board.data.id);
    await call(me,boardPath,'GET',undefined,404);
    const teamShare = {revision:1,everyone:true,recipients:[]};
    await call(manager,boardPath,'PATCH',teamShare,403);
    await call(boss,boardPath,'PATCH',{...teamShare,recipients:[me]},400);
    await call(boss,boardPath,'PATCH',{revision:1,everyone:false,recipients:[restricted]},400);
    await call(boss,boardPath,'PATCH',{revision:1,everyone:false,recipients:[me]});
    const shared = await call(me,boardPath);
    const sharedReport = shared.data.content as {period:{days:number};ads:{reason:string};response:{reason:string}};
    assert.equal(sharedReport.period.days,7);
    assert.equal(sharedReport.ads.reason,'off');
    assert.equal(sharedReport.response.reason,'off');
    assert.deepEqual((shared.data.dashboard as {recipients:string[]}).recipients,[]);
    await call(manager,boardPath,'GET',undefined,404);
    await call(boss,boardPath,'PATCH',teamShare,409);
    await call(boss,boardPath,'PATCH',{...teamShare,revision:2});
    await call(manager,boardPath);
    const overview = await call(boss,'/dashboards','POST',{...recipe,focus:'overview'});
    const fullPath = '/dashboards/'+overview.data.id;
    const ownerOverview = (await call(boss,fullPath)).data.content as {ads:{state:string;reason?:string;partial?:boolean}};
    if (ownerOverview.ads.state === 'ready') assert.equal(typeof ownerOverview.ads.partial,'boolean');
    else assert.equal(ownerOverview.ads.reason,'source');
    await call(boss,fullPath,'PATCH',teamShare);
    for (const agentId of ['meta_manager','sales_manager']) {
      await call(boss,'/user-agents/'+me,'PUT',{agentId,level:1,disabledTools:['report']});
    }
    const redacted = (await call(me,fullPath)).data.content as {ads:unknown;response:unknown;bookings:{state:string}};
    assert.equal(redacted.bookings.state,'ready');
    for(const section of [redacted.ads,redacted.response]) {
      assert.deepEqual(Object.keys(section as object).sort(),['message','reason','state']);
      assert.equal((section as {reason:string}).reason,'access');
    }
    await call(restricted,boardPath,'GET',undefined,404);
    assert(JSON.stringify((await call(me,'/dashboards')).data).includes(String(board.data.id)));
    await call(me,boardPath,'DELETE',undefined,404);
    const restored=await call(preview.cookie,'/view-as','DELETE',{previewId:viewing.previewId});
    await call(preview.cookie,'/session','GET',undefined,401);
    assert(restored.cookie);
    await call(restored.cookie,'/studio/overview');
    const persona={name:'Alba',style:'Concise' as const,instructions:'Focus on new bookings'};
    await call(me,'/persona','PATCH',persona);
    assert.deepEqual((await call(me,'/session')).data.persona,persona);
    const turn=(kind:string)=>renderTurnContext(promptInput({agent:{id:'mother',name:'Mother'},role:'coordinator',card:{kind},user:{persona}}));
    assert(turn('question').includes(persona.instructions));
    assert(!turn('daily_run').includes(persona.instructions));
    const custom = await call(boss,'/studio/agents','POST',{name:'Test Researcher',templateId:'account_analyst',description:'Checks channel performance',instructions:'Review bookings.',tools:['report'],toolsApproved:true});
    assert.equal((await tx`select app_private.agent_level(${me},${custom.data.id as string}) as level`)[0]?.level,0);
    const conv = await call(me,'/conversations','POST',{pinnedAgentId:'account_analyst'});
    const messages = '/conversations/'+conv.data.id+'/messages';
    await call(me,messages,'POST',{content:'Test',agentId:'mother'},400);
    const card = await call(me,messages,'POST',{content:'Test private question',clientId:client},202);
    for (const otherUser of [restricted,manager,boss]) {
      await call(otherUser,'/conversations/'+conv.data.id,'GET',undefined,404);
      await call(otherUser,messages,'POST',{content:'Cross-account message'},404);
    }
    const limitedChat = await call(restricted,'/conversations','POST',{});
    const denied = await call(restricted,'/conversations/'+limitedChat.data.id+'/messages','POST',
      {content:'Check the booking report',agentId:'account_analyst',clientId:client});
    assert.equal(denied.data.cardId,null,'Unavailable specialist should not be queued.');
    const signedOut = await call(restricted,'/session','DELETE');
    assert(signedOut.cookie==='ka_session=');
    await call(signedOut.cookie,'/conversations','GET',undefined,401);
    await call(manager,'/cards/'+card.data.cardId,'GET',undefined,404);
    await call(me,'/cards/'+card.data.cardId);
    const brief = await call(me,'/briefs','POST',{clientId:client,days:'daily',time:'05:57',timezone:'Asia/Kolkata'});
    const grant={agentId:'account_analyst',level:1,disabledTools:['report']};
    await call(boss,'/user-agents/'+me,'PUT',grant);
    const [row] = await tx`select status, app_private.tool_allowed(${me},'account_analyst','report') as allowed from app.brief where id=${brief.data.id as string}`;
    assert(row?.status==='paused' && row.allowed===false);
    await call(boss,'/user-agents/'+me,'PUT',{...grant,level:0});
    assert.equal((await tx`select status from app.card where id=${card.data.cardId as string}`)[0]?.status,'cancelled');
    assert.equal(await withActingUser(me,[],async q=>(await q`select * from koup_data.clients limit 1`).length),0);
    assert.equal(await withActingUser(me,[client],async q=>(await q`select * from koup_data.clients limit 2`).length),1);
    const schedule = await call(boss,'/briefs','POST',{clientId:client,days:'monday',time:'06:17',timezone:'Asia/Kolkata'});
    const run = await call(boss,'/briefs/'+schedule.data.id+'/run','POST');
    const reportId=(run.data.report as {id:string}).id;
    for (let attempt=0; attempt<1200; attempt++) {
      const [r] = await tx`select status,content->'bookings'->>'state' as bookings,content->'ads'->>'state' as ads,
        content->'response'->>'state' as response from app.brief_report where id=${reportId}`;
      if (r?.status!=='running') {
        assert.equal(r?.status,'ready');
        console.log('Brief evidence:',r.bookings,r.ads,r.response);
        break;
      }
      await Bun.sleep(100);
    }
    await call(boss,'/briefs/reports/'+reportId);
    await call(me,'/briefs/reports/'+reportId,'GET',undefined,404);

    // Exercise the gate while access is current and after a pending request is revoked.
    const meta = {agentId:'meta_manager',level:2,disabledTools:[]};
    await call(boss,'/user-agents/'+me,'PUT',meta);
    const changeId = crypto.randomUUID();
    const [proposal] = await tx`insert into app.card (kind,status,agent_id,client_id,title,origin,acting_user_id,client_scope,change_request_id)
      values ('change_proposal','waiting_human','safety_check',${client},'Test approval','user',${me},array[${client}::uuid],${changeId}) returning id`;
    await tx`insert into app.change_request (id,card_id,proposed_by_card_id,proposed_by_agent_id,acting_user_id,client_id,origin,steps,rationale,expected_effect,status)
      values (${changeId},${proposal!.id},${card.data.cardId as string},'meta_manager',${me},${client},'user','[]','Test','Test','awaiting_approval')`;
    const [approval] = await tx`insert into app.approval (change_request_id,required_power,expires_at)
      values (${changeId},'all',now()+interval '1 hour') returning id`;
    const proposalLive = async () => (await tx`select app_private.card_access_ok(c) as valid from app.card c where c.id=${proposal!.id}`)[0]?.valid;
    assert.equal(await proposalLive(),true);
    await tx`update app.specialist_access set disabled_tools=array['propose_change'] where user_id=${me} and agent_id='meta_manager'`;
    assert.equal(await proposalLive(),false);
    await call(boss,'/approvals/'+approval!.id+'/approve','POST',{},409);
    await call(boss,'/user-agents/'+me,'PUT',{...meta,disabledTools:['propose_change']});
    await call(boss,'/approvals/'+approval!.id+'/approve','POST',{},409);
    const [blocked]=await tx`select c.status,a.status as decision,cr.applied_at from app.card c join app.change_request cr on cr.card_id=c.id
      join app.approval a on a.change_request_id=cr.id where c.id=${proposal!.id}`;
    assert(blocked?.status==='cancelled' && blocked.decision==='expired' && !blocked.applied_at);

    // Old messages, event replay, board detail and titles must all disappear together.
    await call(boss,'/user-agents/'+me,'PUT',{...grant,disabledTools:[]});
    await call(me,'/conversations/'+conv.data.id);
    await call(manager,'/access/users/'+me,'PUT',{clientOrdinals:[]});
    await call(me,boardPath,'GET',undefined,404);
    assert(!JSON.stringify((await call(me,'/dashboards')).data).includes(String(board.data.id)));
    await call(boss,boardPath,'PATCH',{revision:3,everyone:false,recipients:[]});
    const latest = (await call(boss,boardPath)).data.dashboard as {revision:number};
    assert.equal(latest.revision,4);
    await call(boss,boardPath,'PATCH',{...teamShare,revision:3},409);
    await call(manager,boardPath,'GET',undefined,404);
    await call(boss,boardPath,'DELETE');
    await call(boss,boardPath,'GET',undefined,404);
    await call(me,'/conversations/'+conv.data.id,'GET',undefined,404);
    await call(me,'/conversations/'+conv.data.id+'/stream','GET',undefined,404);
    await call(me,'/cards/'+card.data.cardId,'GET',undefined,404);
    assert(!JSON.stringify((await call(me,'/conversations')).data).includes(conv.data.id as string));
    await call(boss,'/user-agents/'+me,'PUT',{...grant,level:0});
    await tx`update app.app_user set active=false where id=${me}`;
    const access = (await call(boss,'/user-agents/'+me)).data.agents as {id:string,level:number,configuredLevel:number}[];
    const suspended=access.find(a=>a.id==='meta_manager');
    assert(suspended?.level===0 && suspended.configuredLevel===2);
    await tx`update app.app_user set active=true where id=${me}`;

    // Do not touch other live work, even inside the rollback-only test.
    const [active]=await tx`select count(*)::int as total from app.card where status='running'
       or (status='queued' and (not_before is null or not_before<=now()))`;
    assert.equal(active?.total,0,'Run this check with an idle queue');
    const personal = await call(me,'/conversations','POST',{});
    const testMessage = await call(me,'/conversations/'+personal.data.id+'/messages','POST',{content:'Test my personal preferences'},202);
    const customChat = await call(boss,'/conversations','POST',{pinnedAgentId:custom.data.id});
    const other = await call(boss,'/conversations/'+customChat.data.id+'/messages','POST',{content:'Test my custom agent'},202);
    app.dispatcher.start();
    try {
      for(let i=0;i<80;i++){
        const [tasks] = await tx`select count(*)::int as done from app.card where status='done' and id in (${testMessage.data.cardId as string},${other.data.cardId as string})`;
        if(tasks?.done===2 && !app.dispatcher.running) break;
        await Bun.sleep(100);
      }
      assert.equal(runner.calls.length,2);
      assert(runner.calls.some(c=>c.profile==='koup-mother' && c.prompt.includes(persona.instructions) && !c.prompt.includes('account_analyst (Account Analyst,')));
      assert(runner.calls.some(c=>c.profile==='koup-analyst' && c.prompt.includes('Review bookings.') && !c.prompt.includes(persona.instructions)));
      const [completed] = await tx`select count(*)::int as done from app.card where status='done' and id in (${testMessage.data.cardId as string},${other.data.cardId as string})`;
      assert.equal(completed?.done,2);
      const adminChat = await call(manager,'/conversations','POST',{});
      const adminPath = '/conversations/'+adminChat.data.id;
      const adminTurn = await call(manager,adminPath+'/messages','POST',{content:'My client summary',clientId:client},202);
      await waitFor(String(adminTurn.data.cardId),'done');
      const replies = (await call(manager,adminPath)).data.messages as {role:string;content:string}[];
      assert(replies.some(message=>message.role==='assistant' && message.content==='ok'));
      await call(me,adminPath,'GET',undefined,404);

      const direct = '/conversations/'+(await call(boss,'/conversations','POST',{})).data.id;
      const directAsk = async (content:string,agentId?:string) => String((await call(boss,direct+'/messages','POST',{content,clientId:client,agentId},202)).data.cardId);
      const interrupted = await directAsk('/artifact New bookings yesterday?');
      await waitFor(interrupted,'failed');
      const interruptedRun = runner.calls.at(-1)!.runId;
      await call(boss,direct+'/retry','POST',{cardId:interrupted,runId:interruptedRun});
      await waitFor(interrupted,'done');
      assert(!runner.calls.at(-1)!.resumeSessionId);
      const connected = (await call(boss,direct+'/artifacts')).data.views as {messageId:string;reportSeqs:number[]}[];
      assert.equal(connected[0]?.reportSeqs.length,1);
      const investigation = await directAsk('Why did they fall?', 'account_analyst');
      await waitFor(investigation,'done');
      assert(runner.calls.at(-1)!.prompt.includes('America/Denver'));
      const arithmetic = await directAsk('What is 2 + 2?');
      await waitFor(arithmetic,'done');
      assert(!runner.calls.at(-1)!.prompt.includes('Recent authorized report references'));
      const [read] = await tx`select e.seq from app.run_event e where e.card_id=${interrupted} and e.run_id<>${interruptedRun}
        and e.type='tool.started' and e.data->>'name'='booking_counts'`;
      assert.equal(connected[0]!.reportSeqs[0],Number(read!.seq));

      const retryChat = await call(boss,'/conversations','POST',{pinnedAgentId:'account_analyst'});
      const path='/conversations/'+retryChat.data.id;
      const ask = async (content:string) => {
        const reply = await call(boss,path+'/messages','POST',{content,clientId:client},202);
        return reply.data.cardId as string;
      };
      async function waitFor(id:string, status:string) {
        for(let attempt=0;attempt<120;attempt++){
          const [row]=await tx`select status from app.card where id=${id}`;
          if(row?.status===status) return;
          await Bun.sleep(50);
        }
        assert.fail('Expected chat task to become '+status);
      }
      const failed = await ask('Test recovery');
      await waitFor(failed,'failed');
      const first = runner.calls.find(c=>c.prompt.endsWith('Test recovery'))!;
      const payload = {cardId:failed,runId:first.runId};
      const status = await call(boss,path+'/tasks');
      assert((status.data.tasks as ChatTask[]).find(t=>t.cardId===failed)?.canRetry);
      await call(manager,path+'/retry','POST',payload,404);
      await call(boss,path+'/retry','POST',{cardId:failed,runId:crypto.randomUUID()},404);
      await call(boss,path+'/retry','POST',payload);
      await waitFor(failed,'done');
      const second = runner.calls.filter(c=>c.prompt.endsWith('Test recovery'))[1]!;
      assert.equal(second.resumeSessionId,'fake-'+first.runId.slice(0,8));
      assert(second.prompt.includes('Successful tools on the prior attempt: ["resolve_client"]'));
      const snapshot = await call(boss,path);
      assert.equal((snapshot.data.messages as unknown[]).length,2,'One question and one final answer');
      assert.equal((snapshot.data.tasks as ChatTask[])[0]?.attempts,2);
      await call(boss,path+'/retry','POST',payload,404);
      const slow = await ask('Slow question');
      await waitFor(slow,'running');
      const next = await ask('Queued follow-up');
      const discard = await ask('Remove this');
      await call(boss,path+'/unqueue','POST',{cardId:discard});
      await waitFor(discard,'cancelled');
      await waitFor(next,'queued');
      await waitFor(slow,'done');
      await waitFor(next,'done');
      assert.equal(runner.calls.at(-1)?.resumeSessionId,second.resumeSessionId);
      assert(!runner.calls.some(c=>c.prompt.endsWith('Remove this')));
      // Cancelling the active question must not discard a later turn.
      const stop = await ask('Slow question');
      await waitFor(stop,'running');
      const keep = await ask('Keep this one');
      await call(boss,path+'/cancel','POST',{});
      await waitFor(stop,'cancelled');
      await waitFor(keep,'done');

      // A delegated card's automatic backoff holds its original position.
      const delegatedChat = await call(boss,'/conversations','POST',{});
      const delegatedPath = '/conversations/'+delegatedChat.data.id;
      await call(boss,delegatedPath+'/messages','POST',{content:'Delegate recovery',clientId:client},202);
      for(let i=0; i<120 && !delegated; i++) await Bun.sleep(50);
      assert(delegated);
      for(let i=0; i<120; i++) {
        const [backoff] = await tx`select not_before from app.card where id=${delegated}`;
        if (backoff?.not_before) break;
        await Bun.sleep(50);
      }
      const duringBackoff = await call(boss,delegatedPath+'/tasks');
      const auto = (duringBackoff.data.tasks as ChatTask[]).find(t=>t.cardId===delegated);
      assert(auto?.retryAt && auto.status==='queued' && !auto.canRetry && !auto.canRemove);
      const later=await call(boss,delegatedPath+'/messages','POST',{content:'After recovery',clientId:client},202);
      await app.dispatcher.tick();
      await waitFor(later.data.cardId as string,'queued');
      await tx`update app.card set not_before=null where id=${delegated}`;
      await waitFor(delegated,'done');
      await waitFor(later.data.cardId as string,'done');
      const attempts = runner.calls.filter(c=>c.prompt.endsWith('Simulated lookup'));
      assert.equal(attempts.length,2);
      assert.equal(attempts[1]!.resumeSessionId,'fake-'+attempts[0]!.runId.slice(0,8));

      const lookup = await ask('Ask Sales for evidence');
      for(let i=0; i<120 && !handoff; i++) await Bun.sleep(50);
      assert(handoff);
      await waitFor(handoff,'running');
      const afterSales = await ask('After Sales');
      await app.dispatcher.tick();
      const handoffTasks = (await call(boss,path+'/tasks')).data.tasks as ChatTask[];
      const parent = handoffTasks.find(t=>t.cardId===lookup);
      const sales = handoffTasks.find(t=>t.cardId===handoff);
      assert(parent && sales && sales.userMessageId===parent.userMessageId && sales.status==='running');
      assert.equal(handoffTasks.find(t=>t.cardId===afterSales)?.status,'queued');
      await call(boss,path+'/cancel','POST',{});
      await waitFor(handoff,'cancelled');
      await waitFor(afterSales,'done');

      const startup = await ask('Start without provider');
      await waitFor(startup,'failed');
      const records = await tx`select type from app.run_event where card_id=${startup} order by seq`;
      assert.deepEqual(records.map(row=>row.type),['run.started','run.failed']);
      const unsafe=await ask('Attempted write');
      await waitFor(unsafe,'failed');
      await call(boss,path+'/retry','POST',{cardId:unsafe,runId:runner.calls.at(-1)!.runId},409);
      // An interrupted worker must release its lease without repeating a write.
      await tx`update app.card set status='running',lease_owner='old',lease_expires_at=now()-interval '1 minute',
        max_attempts=3 where id=${unsafe}`;
      await app.dispatcher.sweep();
      await waitFor(unsafe,'failed');
      // The table and report are identical. Only the explicit request may create an artifact.
      const artifacts = path+'/artifacts';
      const views = async () => (await call(boss,artifacts)).data.views as {
        messageId:string;artifactId:string;reportSeqs:number[];pinned:boolean;action:string;
      }[];
      await waitFor(await ask('Booking example'),'done');
      assert.equal((await views()).length,0);
      await waitFor(await ask('/artifact Booking example'),'done');
      assert.deepEqual(runner.calls.filter(c=>c.prompt.endsWith('Booking example'))
        .map(c=>c.prompt.includes('explicitly requested an artifact')), [false,true]);
      const saved = await views();
      assert.equal(saved.length,1);
      const root=saved[0]!;
      assert.equal(root.reportSeqs.length,1);
      assert.equal(root.artifactId,root.messageId);
      await call(manager,artifacts,'GET',undefined,404);
      const pin = {artifactId:root.artifactId,pinned:true};
      await call(manager,artifacts,'PATCH',pin,404);
      await call(boss,artifacts,'PATCH',pin);
      for (const content of ['Refresh this artifact','Add a comparison to this artifact']) {
        const update=await call(boss,path+'/messages','POST',{content,artifactSourceId:root.messageId},202);
        await waitFor(String(update.data.cardId),'done');
      }
      const history = await views();
      assert.deepEqual(history.map(v=>v.action),['add','refresh','create']);
      assert(history.every(v=>v.pinned && v.artifactId===root.artifactId && v.reportSeqs.length===1));
    } finally { await app.dispatcher.stop(); }
    throw rollback;
  });
} catch(e) { if (e!==rollback) throw e; }
finally { setDbForTests(pool); await pool.end(); }
console.log(checks+' HTTP checks passed, database changes rolled back.');
