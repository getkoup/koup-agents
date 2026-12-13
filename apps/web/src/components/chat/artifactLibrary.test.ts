import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import type { ArtifactView, Message } from '@koup-agents/contracts';
import { accessLost, afterArtifactFailure, artifactLibrary, canPromote, pinChange, pinConfirmation, pinnedLinks, promotionTarget } from './artifactLibrary';
import { timeline } from './timeline';
import { historicalUploads } from './workspaceModel';
import { artifactNavigation, artifactPanelState, availableTabs, closeTab, noTabs, openTab, pinnedTimeline } from './artifacts';
import type { RunView } from './runs';

function answer(id:string,content:string):Message {
  return {id,content,role:'assistant',agentId:'account_analyst',authorUserId:null,cardId:'card'+id,runId:'run'+id,
    conversationId:'chat',createdAt:'2026-01-01T00:00:00Z'};
}
const messages = [
  answer('1','## Ordinary answer'), answer('2','~~~ts\nconst a = 1;\n~~~'),
  answer('3','| Day | Bookings |\n| --- | --- |\n| Monday | 3 |'), answer('4','Bookings rose.'),
  answer('5','An update.'), answer('6','A saved note.'),
];
function run(id:string):RunView {
  return {runId:'run'+id,cardId:'card'+id,agentName:'Analyst',agentId:'account_analyst',status:'done',model:'',seq:Number(id),
    text:'',routes:[],messageId:id,tools:[{key:id,name:'report',seq:Number(id),toolCallId:id,status:'done',
      input:{name:'booking_breakdown',client_id:'c',update_of:id==='5'?4:undefined}}]};
}
const runs = new Map([['4',run('4')],['5',run('5')]]);

test('private search links keep the original chat and pinned message even when a newer revision exists', () => {
  const pin = {conversationId:'chat-one',messageId:'5',conversationTitle:'Weekly numbers',title:'Bookings',
    agentId:'account_analyst',createdAt:messages[4].createdAt};
  const pins = [pin,{...pin,conversationId:'chat-two',messageId:'6',conversationTitle:'Ideas',title:'Notes',agentId:'mother'}];
  const label = (id:string) => id==='mother' ? 'Mira' : 'Analyst';
  equal(pinnedLinks(pins,'',label).shown.map(p=>[p.agent,p.href]),[
    ['Analyst','/c/chat-one?artifact=5'],['Mira','/c/chat-two?artifact=6'],
  ]);
  const crowded = [...Array.from({length:81},(_,i)=>({...pin,messageId:'pin'+i})),pins[1]];
  equal(pinnedLinks(crowded,'',label).more,true);
  equal(pinnedLinks(crowded,'',label,2).shown.length,2);
  for (const term of ['notes',' IDEAS ','Mira']) {
    const result = pinnedLinks(crowded,term,label,2);
    equal(result.shown.map(p=>p.href),['/c/chat-two?artifact=6']);
    equal([result.current,result.more],[0,false]);
  }
  equal(pinnedLinks(crowded,'unknown',label).shown,[]);
  equal(pinChange({...view('6','4'),pinned:true,pinnedMessageId:'5'},true),
    {artifactId:'4',messageId:'6',previousMessageId:'5',pinned:true});
});
function view(id:string, root = id):ArtifactView {
  return {artifactId:root,messageId:id,action:root===id?'create':'add',pinned:false,
    createdAt:'2026-01-01T00:0'+id+':00Z',reportSeqs:runs.has(id)?[Number(id)]:[]};
}

test('Markdown, code, tables, completed reports and update_of alone make no artifacts', () => {
  const board = artifactLibrary(messages,'chat',runs,[],null);
  equal(board.answers.size,0);
  equal(board.timeline,[]);
  equal(board.sources.size,0);
  const saved = artifactLibrary(messages,'chat',runs,[view('4')],null);
  equal(saved.answers.get('4')?.revision,undefined);
  equal(saved.answers.get('4')?.selection?.links.map(l=>l.seq),[4]);
});

test('the booking tab and private pin use the same authorized lead for that revision', () => {
  const summary = 'Dec 9–11 saw 59 bookings created.';
  const lead = summary + ' The number created doubled on the second day before easing back on the third day.';
  const revision = answer('5','**' + lead + '**\n\n| Date | Created | Cancelled |\n| --- | --- | --- |\n| Dec 9 | 13 | 1 |');
  const views = [view('4'),view('5','4')].map(v=>({...v,pinned:true,pinnedMessageId:'5'}));
  const board = artifactLibrary([messages[3],revision],'chat',runs,views,null);
  const pin = {title:lead.slice(0,100),messageId:'5',conversationId:'chat',agentId:'account_analyst',
    conversationTitle:'Weekly totals',createdAt:views[1].createdAt};
  const links = pinnedLinks([pin],'59 bookings',()=>'Analyst');
  equal(links.shown[0].title,summary);
  equal(board.answers.get('5')?.title,summary);
  equal(pinnedTimeline(board.timeline,board.answers)[0].title,summary);
  equal(board.answers.get('5')?.message.content,revision.content);
  equal(pinnedLinks([pin],'Cancelled',()=>'Analyst').shown,[]);
  equal(artifactLibrary([revision],'chat',runs,[],null).answers.size,0);
});

test('pin and unpin confirm only a verified change on the selected view', () => {
  const plain = view('5','4'), selected = {...plain,pinned:true,pinnedMessageId:'5'};
  equal(pinConfirmation(plain,true,[selected]),'Pinned in your private library');
  equal(pinConfirmation(selected,false,[plain]),'Removed from your pinned library');
  equal(pinConfirmation(plain,true,[{...selected,pinnedMessageId:'4'}]),undefined);
  equal(pinConfirmation(selected,false,[selected]),undefined);
  equal(pinConfirmation(selected,false,[]),undefined);
  equal(pinConfirmation(plain,true),undefined);
});

test('only a delivered answer can be promoted and saved text survives without a tool', () => {
  const message = messages[0];
  equal(canPromote(message,run('1')),true);
  for (const status of ['failed','interrupted','running'] as const) equal(canPromote(message,{...run('1'),status}),false);
  equal(canPromote({...message,role:'user'},run('1')),false);
  equal(canPromote(answer('1','No client by that name in your accounts.'),run('1')),false);
  equal(canPromote(answer('1',"You don't have access to the Sales Manager. Ask an admin."),run('1')),false);
  equal(canPromote(message,{...run('1'),routes:[{fromAgentId:'mother',toAgentId:'account_analyst',cardId:'card'}]}),false);
  equal(artifactLibrary(messages,'chat',runs,[view('1')],null).answers.get('1')?.message,message);
  equal(artifactLibrary(messages,'other',runs,[view('1')],null).timeline,[]);
});

test('save follows the last displayed question, excluding routing notices and late replies to earlier turns', () => {
  const question = (id:string):Message => ({...answer(id,id),role:'user',cardId:null,runId:null});
  const q1 = question('q1'), q2 = question('q2');
  const first = {...run('1'),userMessageId:'q1'};
  const second = {...run('2'),userMessageId:'q2'};
  const route = {...run('3'),userMessageId:'q2',
    routes:[{fromAgentId:'mother',toAgentId:'account_analyst',cardId:second.cardId}] as RunView['routes']};
  const select = (messages:Message[], extra:RunView[] = [],open:string|null = null) => {
    const attempts = [first,route,second,...extra];
    const runs = Object.fromEntries(attempts.map(r=>[r.runId,r]));
    return promotionTarget(timeline({messages,runs,order:Object.keys(runs)},[],false),runs,open);
  };
  const late = answer('1','Slow earlier reply'), reply = answer('2','Completed reply');
  const thread = [q1,q2,answer('3','Handed off'),reply,late];
  equal(select(thread),'2');
  equal(select(thread,[],'2'),'2');
  equal(select(thread,[],'1'),undefined);
  equal(select([...thread,answer('4','Another specialist')],[{...run('4'),userMessageId:'q2'}]),undefined);
  equal(select([q1,late,q2]),undefined);
  equal(select([q1,late,q2,answer('3','Handed off')]),undefined);
  equal(select([q1,late,q2,{...reply,cardId:null,runId:null}]),undefined);
  equal(select([q1,late,q2,answer('2','No client by that name in your accounts.')]),undefined);
  for (const status of ['failed','running','interrupted'] as const) {
    equal(select(thread,[{...second,status}]),undefined);
  }
});

test('one board entry and one tab per artifact retain newest-first views and original evidence', () => {
  const views = [view('4'),view('6'),view('5','4')];
  const {answers,timeline} = artifactLibrary(messages,'chat',runs,views,null);
  equal(timeline.map(t => t.history),[['6'],['5','4']]);
  equal(answers.get('4')?.selection?.links.map(l => l.seq),[4]);
  equal(answers.get('4')?.revision,undefined);
  equal(answers.get('5')?.selection?.links.map(l => l.seq),[5]);
  const tabs = openTab(openTab(noTabs,'4',answers),'6',answers);
  equal(openTab(tabs,'5',answers),{ids:['5','6'],active:'5'});
  equal(openTab(tabs,'5',views),{ids:['5','6'],active:'5'});
  const reduced = artifactLibrary(messages,'chat',runs,[{...view('4'),reportSeqs:[]}],null);
  equal(reduced.answers.get('4')?.selection,undefined);
  equal(reduced.sources.get('4')?.tools,[]);
});

test('the Pinned filter describes and opens the selected older reply', () => {
  const views = [view('4'),view('5','4')].map(v=>({...v,pinned:true,pinnedMessageId:'4'}));
  const {answers,timeline} = artifactLibrary(messages,'chat',runs,views,null);
  equal(timeline[0].message.id,'5');
  equal(pinnedTimeline(timeline,answers),[{...answers.get('4'),history:['5','4']}]);
  answers.delete('4');
  equal(pinnedTimeline(timeline,answers),[]);
});

test('earlier links preview eligible originals without promoting or changing the saved board', () => {
  const preview = artifactLibrary(messages,'chat',runs,[view('6')],'3');
  equal(preview.answers.get('3')?.message,messages[2]);
  equal(preview.answers.get('3')?.view,undefined);
  equal(preview.timeline.map(t => t.message.id),['6']);
  for (const link of ['latest','board']) {
    const empty = artifactLibrary(messages,'chat',runs,[],link);
    equal(empty.latest,undefined);
    equal(empty.timeline,[]);
    equal(empty.answers.size,0);
    equal(artifactLibrary(messages,'chat',runs,[view('2')],link).latest?.message.id,'2');
  }
  equal(artifactLibrary(messages,'chat',runs,[],'unknown').answers.size,0);
});


test('historical upload claims never become tab, board or pinned filter titles', () => {
  const prompt:Message = {...answer('q','Show pending uploads for Mango.'),role:'user',runId:null,cardId:null};
  const reply = answer('4','There are no pending uploads for Mango.');
  const source = run('4');
  source.userMessageId = prompt.id;
  source.tools[0].input = {name:'client_summary',client_id:'mango'};
  const pin = {...view('4'),pinned:true,pinnedMessageId:'4'};
  const {answers,timeline} = artifactLibrary([prompt,reply],'chat',new Map([['4',source]]),[pin],null);
  equal(answers.get('4')?.selection?.historical,true);
  equal(answers.get('4')?.title,'Creative uploads');
  equal(timeline.map(item=>item.title),['Creative uploads']);
  equal(pinnedTimeline(timeline,answers).map(item=>item.title),['Creative uploads']);
});

test('only unverified refreshes inherit the original upload warning, and additions use their own evidence', () => {
  const question = (id:string,text:string):Message => ({...answer(id,text),role:'user',runId:null,cardId:null});
  const root = run('4');
  root.userMessageId = 'q';
  root.tools[0].input = {name:'client_summary',client_id:'mango'};
  root.tools.push({...root.tools[0],seq:44,input:{name:'ad_breakdown',client_id:'mango'}});
  const original = [question('q','Did you not check the agent tax manager for Mango?'),answer('4','There is nothing outstanding.')];
  for (const [action,reportName,reply,title] of [
    ['refresh','client_summary','Everything is clear for Mango.','Creative uploads'],
    ['add','creative_uploads','## 3 pending uploads for Mango','3 pending uploads for Mango'],
    ['add','booking_breakdown','## Daily bookings','Daily bookings'],
    ['add','booking_breakdown','There are no pending uploads for Mango.','Creative uploads'],
    ['add','ad_breakdown','Everything is clear for Mango.','Creative uploads'],
  ] as const) {
    const source = run('5');
    source.userMessageId = 'next';
    source.tools[0].input = {name:reportName,client_id:'mango'};
    if (action === 'refresh') source.tools.push({...source.tools[0],seq:55,input:{name:'ad_breakdown',client_id:'mango'}});
    // A replayed tracker call outside the saved references grants no evidence.
    if (reportName === 'booking_breakdown') source.tools.push({...source.tools[0],seq:99,input:{name:'creative_uploads',client_id:'mango'}});
    const prompt = action === 'refresh' ? 'Refresh this artifact' :
      reportName==='ad_breakdown' ? 'Add pending uploads to this artifact' : 'Add details to this artifact';
    const thread = [...original,question('next',prompt),answer('5',reply)];
    const views = [{...view('4'),reportSeqs:[4,44]},{...view('5','4'),action,reportSeqs:action==='refresh'?[5,55]:[5]}]
      .map(v=>({...v,pinned:true,pinnedMessageId:'5'}));
    const {answers,timeline} = artifactLibrary(thread,'chat',new Map([['4',root],['5',source]]),views,null);
    equal(answers.get('4')?.title,'Creative uploads');
    equal(answers.get('5')?.title,title);
    equal(timeline.map(t=>t.title),[title]);
    equal(pinnedTimeline(timeline,answers).map(t=>t.title),[title]);
    equal(answers.get('5')?.message.content,reply);
  }
});

test('a refresh follows the saved booking report, not the historical root or the most recent addition', () => {
  const thread:Message[] = [];
  const sources = new Map<string,RunView>();
  const views:ArtifactView[] = [];
  for (const [id,action,prompt,report,reply] of [
    ['1','create','Show pending uploads for Mango','client_summary','Nothing outstanding.'],
    ['2','add','Add bookings to this artifact','booking_breakdown','11 bookings today'],
    ['3','add','Add pending uploads to this artifact','ad_breakdown','Everything is clear for Mango.'],
    ['4','refresh','Refresh this artifact','booking_breakdown','12 bookings today'],
  ] as const) {
    const source = run(id);
    source.userMessageId = 'q'+id;
    source.tools[0].input = {name:report,client_id:'mango'};
    sources.set(id,source);
    thread.push({...answer('q'+id,prompt),role:'user',runId:null,cardId:null},answer(id,reply));
    views.push({...view(id,'1'),action,reportSeqs:[Number(id)],pinned:true,pinnedMessageId:'4'});
  }
  const verified = views.map(v=>v.messageId==='4' ? {...v,verifiedBookingSource:true as const} : v);
  const {answers,timeline} = artifactLibrary(thread,'chat',sources,verified,null);
  equal(answers.get('4')?.title,'12 bookings today');
  equal(timeline.map(t=>t.title),['12 bookings today']);
  equal(pinnedTimeline(timeline,answers).map(t=>t.title),['12 bookings today']);
  equal(answers.get('3')?.title,'Creative uploads');
  const missing = artifactLibrary(thread,'chat',sources,views.filter(v=>v.messageId!=='2'),null);
  equal(missing.answers.get('4')?.title,'Booking report');
  equal(pinnedTimeline(missing.timeline,missing.answers).map(t=>t.title),['Booking report']);
  sources.get('2')!.tools[0].input = {name:'booking_breakdown',client_id:'other'};
  equal(artifactLibrary(thread,'chat',sources,views,null).answers.get('4')?.title,'Booking report');
});

test('a matching booking sibling cannot validate a refreshed upload conclusion in tabs, board or search', () => {
  const thread:Message[] = [];
  const sources = new Map<string,RunView>();
  const views:ArtifactView[] = [];
  const stale = 'Everything is clear for Mango.';
  for (const [id,action,prompt,reply] of [
    ['1','create','Show pending uploads for Mango','Nothing outstanding.'],
    ['2','add','Add bookings to this artifact','11 bookings today'],
    ['3','add','Add pending uploads to this artifact',stale],
    ['4','refresh','Refresh this artifact',stale],
    ['5','refresh','Refresh this artifact',stale],
    ['6','refresh','Refresh this artifact','12 bookings today'],
  ] as const) {
    const source = run(id);
    source.userMessageId = 'q'+id;
    source.tools[0].input = {name:id==='1'?'client_summary':'booking_breakdown',client_id:'mango'};
    sources.set(id,source);
    thread.push({...answer('q'+id,prompt),role:'user',runId:null,cardId:null},answer(id,reply));
    views.push({...view(id,'1'),action,reportSeqs:[Number(id)]});
    if (action !== 'refresh') continue;
    const check = (snapshot:ArtifactView[],title:string) => {
      const {answers,timeline} = artifactLibrary(thread,'chat',sources,snapshot.map(v=>({...v,pinned:true,pinnedMessageId:id})),null);
      equal(answers.get(id)?.title,title);
      equal(timeline.map(t=>t.title),[title]);
      const pins = pinnedTimeline(timeline,answers);
      equal(pins.map(t=>t.title),[title]);
      equal(pinnedLinks(pins.map(p=>({messageId:id,conversationId:'chat',conversationTitle:'Mango',
        agentId:'account_analyst',createdAt:p.message.createdAt,title:p.title})),'everything is clear',()=> 'Analyst').shown,[]);
    };
    check(views,'Booking report');
    check(views.filter(v=>v.messageId!=='3'),'Booking report');
    if (id==='6') check(views.map(v=>v.messageId===id ? {...v,verifiedBookingSource:true} : v),reply);
  }
});

test('a neutral daily reformat cannot title a promoted answer with an unsupported upload claim', () => {
  const prompt:Message = {...answer('q','Reformat by day'),role:'user',runId:null,cardId:null};
  const daily = run('2');
  daily.userMessageId = prompt.id;
  daily.tools[0].name = 'query_data';
  daily.tools[0].input = {view:'daily_bookings',filters:[{column:'metric_date',op:'between',value:['2026-01-01','2026-01-07']}]};
  const pin = {...view('2'),pinned:true,pinnedMessageId:'2'};
  for (const [reply,title] of [
    ['There are no pending uploads for Mango.','Creative uploads'],
    ['There are **no pending uploads** for Mango.','Creative uploads'],
    ['Mango upload queue: empty','Creative uploads'],
    ['Upload queue: 0 pending for Mango','Creative uploads'],
    ['## Daily bookings\nPrivate details exclude pending uploads.','Daily bookings'],
    ['Campaigns by bookings, not pending uploads','Campaigns by bookings, not pending uploads'],
  ]) {
    const {answers,timeline} = artifactLibrary([prompt,answer('2',reply)],'chat',new Map([['2',daily]]),[pin],null);
    equal(answers.get('2')?.title,title);
    equal(timeline.map(t=>t.title),[title]);
    equal(pinnedTimeline(timeline,answers).map(t=>t.title),[title]);
  }
});

test('older upload inferences stay suppressed inline without entering the board', () => {
  const prompt:Message = {...answer('q','Show pending uploads'),role:'user',runId:null,cardId:null};
  const reply = answer('2','An outdated conclusion.');
  const source = run('2');
  source.userMessageId = prompt.id;
  source.tools[0].input = {name:'client_summary',client_id:'c'};
  const thread = [prompt,{...prompt,id:'next',content:'Change subject'},reply];
  const sources = new Map([[reply.id,source]]);
  equal([...historicalUploads(thread,sources)],[reply.id]);
  equal(artifactLibrary(thread,'chat',sources,[],null).answers.size,0);
  source.tools[0].input = {name:'creative_uploads',client_id:'c'};
  equal(historicalUploads(thread,sources).size,0);
});

test('a refreshed board loses access to revoked tabs and cannot reopen the old saved view as a preview', () => {
  const prior = artifactLibrary(messages,'chat',runs,[view('4')],null);
  const tabs = openTab(noTabs,'4',prior.answers);
  const revoked = artifactLibrary(messages,'chat',runs,[],null);
  equal(availableTabs(tabs,revoked.answers),noTabs);
  equal(revoked.answers.has('4'),false);
  equal(revoked.timeline,[]);
});

test('closing a tab never selects a revoked sibling from the previous board', () => {
  const tabs = {ids:['old','revoked','active'],active:'active'};
  const checked = artifactLibrary(messages,'chat',runs,[view('4')],null);
  const replacement = {ids:['4',...tabs.ids],active:'active'};
  equal(availableTabs(closeTab(replacement,'active'),checked.answers),{ids:['4'],active:'4'});
  equal(availableTabs(closeTab(tabs,'active'),checked.answers),noTabs);
});

test('an unsaved daily reformat keeps the upload safeguard only for the same summary period', () => {
  const summary = run('1'), daily = run('2');
  summary.tools[0].input = {name:'client_summary',client_id:'c',from:'2026-01-01',to:'2026-01-07'};
  const range = ['2026-01-01','2026-01-07'];
  daily.tools[0].name = 'query_data';
  daily.tools[0].input = {view:'daily_bookings',filters:[{column:'metric_date',op:'between',value:range}]};
  const thread:Message[] = [answer('1','Summary'),{...answer('q','Show pending uploads'),role:'user'},answer('2','Old inference')];
  const sources = new Map([['1',summary],['2',daily]]);
  equal([...historicalUploads(thread,sources)],['2']);
  equal(artifactLibrary(thread,'chat',sources,[],null).timeline,[]);
  const saved = artifactLibrary(thread,'chat',sources,[view('2')],'2');
  equal(saved.latest?.title,'Creative uploads');
  equal(saved.answers.get('2')?.message.content.includes('could not verify the upload queue'),true);
  equal(saved.answers.get('2')?.selection,undefined);
  equal(saved.sources.get('2')?.tools,[]);
  equal(thread[2].content,'Old inference');
  range[1] = '2026-01-08';
  equal(historicalUploads(thread,sources).size,0);
  equal(artifactLibrary(thread,'chat',sources,[view('2')],null).latest?.message.content,'Old inference');
});


test('dismissing the panel while checking the last close keeps it dismissed after the response', () => {
  const tabs = closeTab(openTab(noTabs,'4'),'4');
  equal(artifactPanelState('artifacts',tabs,true,new Map()),{tabs,board:true,visible:true,checking:true});
  equal(artifactPanelState(null,tabs,true,new Map()).visible,false);
  equal(artifactPanelState(null,tabs,false,new Map()),{tabs,board:false,visible:false,checking:false});
});

test('an access check cannot navigate after dismissal or replace a newer selection', async () => {
  const navigation = artifactNavigation();
  for (const target of ['board','answer','promotion']) {
    const request = navigation.check(Promise.resolve(target));
    navigation.cancel();
    equal(await request,undefined);
  }
  const first = navigation.check(Promise.resolve('board'));
  const second = navigation.check(Promise.resolve('answer'));
  equal(await Promise.all([first,second]),[undefined,'answer']);
});

test('a delayed URL replacement after close preserves only the newer authorized open', async () => {
  const navigation = artifactNavigation();
  const bare = 'https://example.test/c/chat?card=1#reply';
  const stale = navigation.check(Promise.resolve(view('4')));
  navigation.beginClear(bare);
  navigation.cancel();
  const fresh = Promise.withResolvers<ArtifactView>();
  const pending = navigation.check(fresh.promise);
  equal(navigation.linkChanged(null,bare),true);
  fresh.resolve(view('5'));
  equal(await pending,view('5'));
  equal(await stale,undefined);
  // The replacement is consumed once. A later Back to the same URL is external.
  const next = navigation.check(Promise.resolve(view('6')));
  equal(navigation.linkChanged(null,bare),false);
  equal(await next,undefined);
});

test('Back, Forward and a different destination supersede pending opens even during URL replacement', async () => {
  const bare = 'https://example.test/c/chat';
  for (const target of [bare,bare+'?artifact=5',bare+'?card=other']) {
    const navigation = artifactNavigation();
    navigation.beginClear(bare);
    const pending = navigation.check(Promise.resolve(view('4')));
    if (target === bare) navigation.historyChanged();
    equal(navigation.linkChanged(new URL(target).searchParams.get('artifact'),target),false);
    equal(await pending,undefined);
    const forward = navigation.check(Promise.resolve(view('5')));
    navigation.historyChanged();
    equal(navigation.linkChanged('4',bare+'?artifact=4'),false);
    equal(await forward,undefined);
  }
});

test('a self-issued URL clear cannot undo another close or restore a revoked view', async () => {
  const bare = 'https://example.test/c/chat';
  const navigation = artifactNavigation();
  navigation.beginClear(bare);
  const pending = navigation.check(Promise.resolve(view('4')));
  navigation.cancel();
  navigation.linkChanged(null,bare);
  equal(await pending,undefined);

  navigation.beginClear(bare);
  const response = Promise.withResolvers<ArtifactView[]>();
  const checking = navigation.check(response.promise);
  navigation.linkChanged(null,bare);
  response.resolve(afterArtifactFailure({views:[view('4')],checkingTabs:true},accessLost(403)).views);
  const refreshed = artifactLibrary(messages,'chat',runs,(await checking)!,null);
  equal(availableTabs(openTab(noTabs,'4'),refreshed.answers),noTabs);
});

test('two rapid closes are applied before a replacement is authorized', () => {
  const tabs = {ids:['4','5','6'],active:'6'};
  const fresh = artifactLibrary(messages,'chat',runs,[view('4'),view('5'),view('6')],null);
  const first = closeTab(tabs,'6');
  equal(artifactPanelState('artifacts',first,true,fresh.answers).checking,true);
  const both = closeTab(first,'5');
  equal(artifactPanelState('artifacts',both,true,fresh.answers).checking,true);
  equal(artifactPanelState('artifacts',both,false,fresh.answers),{
    tabs:{ids:['4'],active:'4'},board:false,visible:true,checking:false,
  });
});

test('transient errors retain existing views unless a tab replacement needs authorization', () => {
  const snapshot = {views:[view('4'),view('5')],previewId:'3',checkingTabs:false};
  equal(afterArtifactFailure(snapshot),snapshot);
  equal(afterArtifactFailure({...snapshot,checkingTabs:true}),{views:[],checkingTabs:false});
  for (const status of [401,403,404]) equal(afterArtifactFailure(snapshot,accessLost(status)),{views:[],checkingTabs:false});
  for (const status of [0,429,500]) equal(afterArtifactFailure(snapshot,accessLost(status)),snapshot);
});

test('closing the active tab with its only sibling revoked falls back to the fresh board unless dismissed', () => {
  const tabs = closeTab({ids:['4','5'],active:'5'},'5');
  const fresh = artifactLibrary(messages,'chat',runs,[view('6')],null);
  equal(artifactPanelState('artifacts',tabs,false,fresh.answers),{tabs:noTabs,board:true,visible:true,checking:false});
  equal(artifactPanelState(null,tabs,false,fresh.answers),{tabs:noTabs,board:false,visible:false,checking:false});
});
