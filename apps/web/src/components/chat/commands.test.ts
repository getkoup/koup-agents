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
