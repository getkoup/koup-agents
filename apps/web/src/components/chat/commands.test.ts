import { test } from 'node:test';
import { deepStrictEqual as equal, ok } from 'node:assert/strict';
import type { Client } from '@koup-agents/contracts';
import { stageCoaching, readCoaching, clearCoaching } from './coachingDraft';
import { parseCommand } from './commands';

const client = (id: string, ordinal: number, name: string): Client => ({ id, ordinal, name, currency: null, serviceAreaCities: [] });
const clients = [client('a', 4, 'Harbor Tint'), client('b', 5, 'West Port')];
const parse = (text: string, terminal = false) => parseCommand(text, { clients, clientId: 'b', agentId: 'meta_manager' }, terminal);

function form(text: string) {
  const action = parse(text);
  ok(action && 'href' in action);
  const [path, query] = action.href.split('?');
  equal(path, '/briefs');
  return Object.fromEntries(new URLSearchParams(query));
}

test('chat and terminal share command handling', () => {
  for (const name of ['status', 'agents', 'board', 'settings', 'brief #4', 'schedule Harbor Tint --time 08:30', 'teach Feedback', 'suggest Feedback']) {
    equal(parse(name, true), parse('/' + name));
    equal(parse('/' + name, true), parse('/' + name));
  }
  equal(parse('/status'), { panel: 'status' });
  equal(parse('/agents'), { panel: 'agents' });
  equal(parse('/brief'), { panel: 'brief', client: 'b' });
  equal(parse('/brief #4'), { panel: 'brief', client: 'a' });
  equal(parse('/brief "Harbor Tint"'), { panel: 'brief', client: 'a' });
});

test('preferences and agent suggestions open the correct review form', () => {
  equal(parse('/teach Use 9 am & 5 pm'), { href: '/settings/personal?teach=', coaching: 'Use 9 am & 5 pm' });
  equal(parse('/suggest Compare bookings'), { href: '/settings/personal?suggest=&agent=meta_manager', coaching: 'Compare bookings' });
});

test('schedule prefills the confirmation form by client, time, frequency and zone', () => {
  equal(form('/schedule "Harbor Tint" --time 08:30 --tz America/Denver --repeat weekdays'),
    { new: '1', client: 'a', days: 'weekdays', time: '08:30', zone: 'America/Denver' });
  equal(form('Schedule Harbor Tint daily at 8:30 pm'), { new: '1', client: 'a', days: 'daily', time: '20:30' });
  equal(form('Send me Harbor Tint every weekday at 09:00'), { new: '1', client: 'a', days: 'weekdays', time: '09:00' });
  equal(form('Schedule this client daily brief'), { new: '1', client: 'b', days: 'daily' });
  equal(form('Show me this every Monday at 12:00 AM'), { new: '1', client: 'b', days: 'monday', time: '00:00' });
  equal(form('/schedule #4 daily at 12 pm'), { new: '1', client: 'a', days: 'daily', time: '12:00' });
  equal(form('Set up a daily briefing at 8:15 AM IST for Harbor Tint'),
    { new: '1', client: 'a', days: 'daily', time: '08:15', zone: 'Asia/Kolkata' });
});

test('unrelated messages remain ordinary chat', () => {
  for (const message of ['Schedule an appointment every day at 09:00', 'Give me the daily brief for Harbor Tint', 'What time is the daily report?', 'Hello']) {
    equal(parse(message), null, message);
  }
});

test('save and pin refer to a delivered answer without requesting new work', () => {
  for (const input of ['Save this','save that!','Please save this as an artifact.',
    'Could you save the last answer?', 'Save this report, please.', 'SAVE   IT']) {
    equal(parse(input),{promote:'save'},input);
  }
  for (const input of ['Pin this','Pin that reply','Save and pin this as an artifact']) {
    equal(parse(input),{promote:'pin'},input);
  }
  for (const input of ['Make that a table','Do not save this','Save this for later and send it',
    'How do I save this?', 'What does “pin this” mean?', 'Save this if needed','Save this as a preference',
    'Save this as a PDF', 'Save this or that', 'Pin this client', 'Please explain how to save this']) {
    equal(parse(input),null,input);
  }
  for (const content of ['Save an artifact for bookings','Create this artifact','/artifact Save this','Make this into a dashboard']) {
    equal(parse(content),{artifact:'create',content});
  }
});

test('mistyped clients or scheduling options never silently default to the selected client', () => {
  for (const input of ['/brief #3', '/schedule Nobody --time 08:30', '/schedule Nobody daily at 08:00',
    '/schedule --time 24:00', '/schedule --time 08:99', '/schedule --time 8:7', '/schedule --tz invalid',
    '/schedule --tz', '/schedule --repeat normal', '/schedule --timezone Asia/Kolkata', '/unknown']) {
    const result = parse(input);
    ok(result && 'error' in result, input);
  }
});

test('a draft is scoped to the sender and consumed by the review form', () => {
  const id = stageCoaching('me', 'Personal instruction');
  equal(readCoaching('else', id), '');
  equal(readCoaching('me', 'old-id'), '');
  equal(readCoaching('me', id), 'Personal instruction');
  clearCoaching(id);
  equal(readCoaching('me', id), '');
});

test('only explicit chat requests create an artifact, including terminal commands', () => {
  for (const text of ['Please create an artifact for bookings', 'Build a view of sales', 'Could you make me a dashboard here?',
    'Turn this into an artifact', 'Create a dashboard for Harbor Tint in this chat', '/artifact create a dashboard for Harbor Tint']) {
    equal(parse(text), {artifact:'create', content:text});
  }
  equal(parse('artifact weekly sales',true),{artifact:'create',content:'/artifact weekly sales'});
  for (const text of ['Show me a table', 'What is an artifact?', 'Can I create a view?', 'How do I create an artifact?',
    'Create a view in SQL','Create a dashboard example','Create a dashboard or a table','Create a dashboard if needed',
    'Don’t create an artifact', 'Please do not make a dashboard', 'Create a report without an artifact', 'Create an artifact? No thanks',
    'Explain “create a dashboard for Harbor Tint”', 'Create a dashboard template', 'Add a column', 'Refresh the report']) {
    equal(parse(text),null,text);
  }
  equal(parse('Add KPIs to this artifact'), {artifact:'add',content:'Add KPIs to this artifact'});
  equal(parse('Refresh this artifact'), {artifact:'refresh',content:'Refresh this artifact'});
});

test('a dashboard without a client opens a picker, and an explicit chat view stays in the panel', () => {
  const scope = {clients,clientId:'',agentId:'mother' as const};
  for (const input of ['/dashboard','Add dashboard','Create a dashboard.']) {
    equal(parseCommand(input,scope),{href:'/dashboards?new=1'});
  }
  equal(parseCommand('/dashboard --period 14',scope),{href:'/dashboards?new=1&period=14'});
  equal(parse('Add a dashboard for Harbor Tint'),{href:'/dashboards?new=1&client=a'});
  equal(parse('Create this view'),{artifact:'create',content:'Create this view'});
  equal(parse('Add a column to this table'),null);
});

test('dashboard shortcuts prefill one authorized client and bounded options', () => {
  equal(parse('/dashboard "Harbor Tint"'), {href:'/dashboards?new=1&client=a'});
  equal(parse('dashboard #4 --focus ads --period 7',true), {href:'/dashboards?new=1&client=a&period=7&focus=ads'});
  equal(parse('Create a dashboard for West Port for the last 14 days focused on sales'), {href:'/dashboards?new=1&client=b&period=14&focus=sales'});
  equal(parse('Please create a bookings dashboard for Harbor Tint'), {href:'/dashboards?new=1&client=a&focus=bookings'});
  equal(parse('/dashboard West Port period=1 focus=overview'), {href:'/dashboards?new=1&client=b&period=1&focus=overview'});
  for (const text of ['/artifact','/dashboard Unknown','/dashboard West Port --period 11','/dashboard West Port --focus other',
    'Create a dashboard for Harbor Tint and West Port','Create a dashboard for West']) {
    const result = parse(text);
    ok(result && 'error' in result,text);
  }
  const duplicate = parseCommand('/dashboard West Port',{clients:[...clients,client('c',6,'West Port')],clientId:'a',agentId:'mother'});
  ok(duplicate && 'error' in duplicate);
  const longer = parseCommand('/dashboard West Port for Sales --period 7',
    {clients:[...clients,client('c',6,'West Port for Sales')],clientId:'a',agentId:'mother'});
  equal(longer,{href:'/dashboards?new=1&client=c&period=7'});
  const punctuation = {clients:[client('c',6,'Acme Inc.'),client('d',7,'Acme Inc')],clientId:'a',agentId:'mother'} as const;
  for (const request of ['/dashboard Acme Inc.','Create a dashboard for Acme Inc.',
    'Create a dashboard for Acme Inc.!','/dashboard Acme Inc.?!']) {
    equal(parseCommand(request,{...punctuation,clients:[...punctuation.clients]}),{href:'/dashboards?new=1&client=c'});
  }
  const longerName = [...punctuation.clients,client('e',8,'Acme Inc.!')];
  equal(parseCommand('Create a dashboard for Acme Inc.!?',{...punctuation,clients:longerName}),{href:'/dashboards?new=1&client=e'});
  const invalid = parse('/dashboard !!!');
  ok(invalid && 'error' in invalid);
});

test('dashboard clients keep literal and unmatched apostrophes before unquoting names', () => {
  const roster = [client('a',1,'Builders'),client('b',2,"Builders'"),client('c',3,"'Builders'")];
  const named = (title: string) => parseCommand('/dashboard ' + title,{clients:roster,clientId:'a',agentId:'mother'});
  equal(named("Builders'"),{href:'/dashboards?new=1&client=b'});
  equal(named("'Builders'"),{href:'/dashboards?new=1&client=c'});
  equal(named('"Builders"'),{href:'/dashboards?new=1&client=a'});
  const missing = named("'Builders");
  ok(missing && 'error' in missing);
});
