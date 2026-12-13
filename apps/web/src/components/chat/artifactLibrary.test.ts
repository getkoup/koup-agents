import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import type { ArtifactView, Message } from '@koup-agents/contracts';
import { artifactLibrary, canPromote } from './artifactLibrary';
import { noTabs, openTab } from './artifacts';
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

test('one board entry and one tab per artifact retain newest-first views and original evidence', () => {
  const views = [view('4'),view('6'),view('5','4')];
  const {answers,timeline} = artifactLibrary(messages,'chat',runs,views,null);
  equal(timeline.map(t => t.history),[['6'],['5','4']]);
  equal(answers.get('4')?.selection?.links.map(l => l.seq),[4]);
  equal(answers.get('4')?.revision,undefined);
  equal(answers.get('5')?.selection?.links.map(l => l.seq),[5]);
  const tabs = openTab(openTab(noTabs,'4',answers),'6',answers);
  equal(openTab(tabs,'5',answers),{ids:['5','6'],active:'5'});
  const reduced = artifactLibrary(messages,'chat',runs,[{...view('4'),reportSeqs:[]}],null);
  equal(reduced.answers.get('4')?.selection,undefined);
  equal(reduced.sources.get('4')?.tools,[]);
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
