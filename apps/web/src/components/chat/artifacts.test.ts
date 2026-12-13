import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import type { Message } from '@koup-agents/contracts';
import { answerArtifacts, artifactTimeline, availableTabs, creativeEvents, closedArtifactHref, closeTab, noTabs, openTab } from './artifacts';
import { applyEvent, emptyChat } from './runs';

function answer(id: string, content = 'Answer'): Message {
  return {
    id, content, conversationId: 'chat', role: 'assistant', agentId: 'account_analyst',
    runId: 'run-' + id, cardId: 'card-' + id, authorUserId: null, createdAt: '2026-10-01T10:00:00Z',
  };
}

test('only assistant answers in this conversation can be opened', () => {
  const messages: Message[] = [
    { ...answer('user'), role: 'user' }, { ...answer('system'), role: 'system' },
    { ...answer('refusal'), runId: null, cardId: null }, answer('empty', '  \n'),
    { ...answer('other'), conversationId: 'another' },
    { ...answer('card'), runId: null }, { ...answer('run'), cardId: null },
  ];
  equal([...answerArtifacts(messages, 'chat').keys()], ['card', 'run']);
  equal(answerArtifacts(messages).size, 0);
});

test('saved replies and new message events share one catalog without partial or replayed duplicates', () => {
  const saved = { ...emptyChat, messages: [answer('saved')] };
  const started = applyEvent(saved, {
    type: 'run.started', runId: 'run-new', cardId: 'card-new', agentId: 'account_analyst', agentName: 'Analyst', model: 'test',
  }, 1);
  const live = applyEvent(started, { type: 'text.delta', runId: 'run-new', text: 'Partial' }, 2);
  equal([...answerArtifacts(live.messages, 'chat').keys()], ['saved']);
  const event = { type: 'message.created' as const, message: answer('new', 'Final') };
  const replayed = applyEvent(applyEvent(live, event, 3), event, 4);
  const answers = answerArtifacts(replayed.messages, 'chat');
  equal([...answers.keys()], ['saved', 'new']);
  equal(answers.get('new')?.message.content, 'Final');
});

test('titles distinguish formatted replies, reports and literal code without rewriting content', () => {
  const messages = [
    answer('md', '## **Weekly review**\n\n- Good results'),
    answer('table', '| Date | Leads |\n| :--- | ---: |\n| Mon | 4 |'),
    answer('aligned', 'Client  Leads\nA  2\nB  3'),
    answer('code', '~~~html\n<script>alert(1)</script>\n| a | b |\n| --- | --- |\n~~~'),
  ];
  const artifacts = [...answerArtifacts(messages, 'chat').values()];
  equal(artifacts.map(a => [a.kind, a.title]), [
    ['Answer', 'Weekly review'], ['Report', 'Date · Leads'], ['Report', 'Client · Leads'], ['Code', 'html code'],
  ]);
  equal(artifacts.map(a => a.message), messages);
});

test('repeated report headings remain distinguishable even when tab labels are truncated', () => {
  const answers = answerArtifacts([answer('a', '# Monthly report'), answer('b', '# Monthly report')], 'chat');
  equal(answers.get('a')?.title, 'Monthly report');
  equal(answers.get('b')?.title, '2 · Monthly report');
});

test('opening, reselecting and closing tabs keeps order and picks the adjacent answer', () => {
  const tabs = openTab(openTab(openTab(noTabs, 'one'), 'two'), 'three');
  const selected = openTab(tabs, 'two');
  equal(selected, { ids: ['one', 'two', 'three'], active: 'two' });
  equal(closeTab(selected, 'one'), { ids: ['two', 'three'], active: 'two' });
  const right = closeTab(selected, 'two');
  equal(right, { ids: ['one', 'three'], active: 'three' });
  const left = closeTab(right, 'three');
  equal(left, { ids: ['one'], active: 'one' });
  equal(closeTab(left, 'one'), noTabs);
  equal(openTab(left, 'two'), { ids: ['one', 'two'], active: 'two' });
});

test('tabs cannot retain answers missing from the current conversation snapshot', () => {
  const tabs = openTab(openTab(noTabs, 'one'), 'two');
  const answers = answerArtifacts([answer('one'), answer('new')], 'chat');
  equal(availableTabs(tabs, answers), { ids: ['one'], active: 'one' });
  equal(availableTabs(tabs, new Map()), noTabs);
});

test('dismissing a linked revision preserves other parameters, the hash and neighboring tabs', () => {
  const link = 'https://example.test/c/chat?card=selected&artifact=revision&tag=a&tag=b#reply';
  const opened = {param:'revision',group:'root'};
  const bare = '/c/chat?card=selected&tag=a&tag=b#reply';
  equal(closedArtifactHref(link,'chat',opened),bare);
  equal(closedArtifactHref(link,'chat',opened,'root'),bare);
  equal(closedArtifactHref(link,'chat',opened,'sibling'),undefined);
  equal(closeTab({ids:['revision','sibling'],active:'revision'},'revision'),{ids:['sibling'],active:'sibling'});
  equal(closedArtifactHref('https://example.test/c/chat?artifact=latest','chat',{param:'latest',group:'root'},'root'),'/c/chat');
  equal(closedArtifactHref('https://example.test/c/chat?artifact=board','chat',{param:'board'}),'/c/chat');
});

test('a stale dismissal cannot alter a newer link or the history entry reached by Back', () => {
  const opened = {param:'revision',group:'root'};
  for (const path of ['/c/chat','/c/chat?artifact=newer','/c/another?artifact=revision','/library']) {
    equal(closedArtifactHref('https://example.test' + path,'chat',opened),undefined);
  }
});

test('select only completed creative tools and merge pages without dropping other clients', () => {
  const started = applyEvent(emptyChat, {
    type:'run.started', runId:'a', agentId:'account_analyst', cardId:'c', agentName:'Analyst', model:'test',
  },1);
  let chat = started;
  for (const [i, client] of ['first','first','other','failed'].entries()) {
    const tool = {runId:'a',toolCallId:String(i),name:'report'};
    chat = applyEvent(chat,{...tool,type:'tool.started',input:{name:'creative_performance',client_id:client,offset:i*25}},i*2+2);
    chat = applyEvent(chat,{...tool,type:'tool.completed',durationMs:10,isError:i===3,outputPreview:''},i*2+3);
  }
  equal(creativeEvents(chat.runs.a), []);
  equal(creativeEvents({...chat.runs.a,status:'done'}).map(x => x.seq), [2,6]);
});

test('overlapping calls with missing result IDs never offer speculative creative links', () => {
  let state = applyEvent(emptyChat, {
    type:'run.started', runId:'a', agentId:'account_analyst', cardId:'c', agentName:'Analyst', model:'test',
  },1);
  const base = {runId:'a', name:'report'};
  for (const [i,id] of ['A','B'].entries()) {
    state = applyEvent(state,{...base,type:'tool.started',toolCallId:id,input:{name:'creative_performance',client_id:id}},2+i);
  }
  const finish = {...base,type:'tool.completed' as const, durationMs:10, outputPreview:'unverified',toolCallId:null,isError:false};
  state = applyEvent(state,finish,4);
  state = applyEvent(state,{...finish,isError:true},5);
  equal(creativeEvents({...state.runs.a,status:'done'}), []);
  equal(state.runs.a.tools.map(t=>t.status),['interrupted','interrupted']);
});

test('the board orders this chat by creation time, breaking ties by the later message', () => {
  const answers = answerArtifacts([
    answer('first'), { ...answer('newest'), createdAt: '2026-10-01T16:15:00+05:30' },
    answer('second'), { ...answer('other'), conversationId: 'different' },
  ], 'chat');
  equal(artifactTimeline(answers).map(a => a.message.id), ['newest', 'second', 'first']);
  equal([...answers.keys()], ['first', 'newest', 'second']);
});

test('a long takeaway uses the campaign table and period for a searchable title', () => {
  const content = 'Sample · Dec 5–11: The following seven active campaigns recorded a combined spend of $17,855.81.\n\n' +
    '| Campaign | Leads | Bookings | Spend |\n| --- | --- | --- | --- |\n| A | 7 | 4 | 100 |';
  const item = answerArtifacts([answer('a', content)], 'chat').get('a')!;
  equal(item.title, 'Sample · Dec 5–11 · Campaign · Leads · Bookings');
  equal(item.message.content, content);
});
