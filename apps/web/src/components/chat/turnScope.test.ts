import { test } from 'node:test';
import { deepStrictEqual as equal, fail, ok } from 'node:assert/strict';
import type { Client } from '@koup-agents/contracts';
import { resolveTurn, type ClientQuestion } from './turnScope';
import { pendingDraft, submitDraft } from './convMeta';
import { searchClients } from './clientMatches';

const client = (id: string, ordinal: number, name: string): Client => ({ id, name, ordinal, currency: null, serviceAreaCities: [] });
const mango = client('mango', 1, 'Mango');
const wash = client('wash', 2, 'The Wash');
const duplicate = client('another', 3, 'THE WASH');
const scope = { agentId: 'meta_manager' as const, clientId: mango.id, clients: [mango, wash, client('short', 4, 'Wash')] };
const noPrompt = async () => fail('Unexpected switch prompt');

test('saving an existing answer keeps the scope and a new artifact still confirms a switch', async () => {
  const named = {...scope, clients:[...scope.clients,client('report',5,'Report')]};
  equal(await resolveTurn('Pin the report', named, false, noPrompt),
    {clientId:mango.id, action:{promote:'pin'}});
  equal(await resolveTurn('Save this as an artifact', scope, false, noPrompt),
    {clientId:mango.id, action:{promote:'save'}});
  const content = '/artifact Same report for The Wash';
  equal(await resolveTurn(content, scope, false, async q => {
    equal(q.alternatives,[wash]);
    return wash.id;
  }), {clientId:wash.id, action:{artifact:'create',content}});
});

test('keyboard search only selects a single nonempty client match', () => {
  const list = [mango, wash, duplicate];
  equal(searchClients(list, 'wasH'), { list: [wash, duplicate], unique: undefined });
  equal(searchClients(list, '#3').unique, duplicate);
  equal(searchClients(list, 'Mango').unique, mango);
  equal(searchClients([wash], ' ').unique, undefined);
  equal(searchClients(list, 'missing').unique, undefined);
});

test('Mango to The Wash waits before posting and Cancel keeps the new chat draft and selection', async () => {
  const original = 'Do the same for The Wash';
  let text = original, clientId = mango.id, resolved = false;
  const edits: string[] = [];
  const draft = { draftKey: 'example:new:mother', text, posting: { current: null },
    setText(value: string) { text = value; edits.push(value); } };
  const decision = Promise.withResolvers<string | null>();
  const prompts: ClientQuestion[] = [];
  const sending = submitDraft(draft, text, async onPost => {
    const turn = await resolveTurn(text, { ...scope, agentId: 'mother', clientId }, false, question => {
      prompts.push(question);
      return decision.promise;
    });
    resolved = true;
    if (!turn) return false;
    onPost();
    clientId = turn.clientId;
    fail('Cancelled turn reached the conversation request');
  });
  await Promise.resolve();
  equal(prompts, [{ current: mango, alternatives: [wash], command: false }]);
  equal([resolved, text, clientId, edits], [false, original, mango.id, []]);
  decision.resolve(null);
  await sending;
  equal([resolved, text, clientId, edits], [true, original, mango.id, []]);
});

test('a named client pauses an ordinary or queued turn until an explicit choice', async () => {
  const message = 'Do the same for The Wash.';
  for (const id of [wash.id, mango.id, null]) {
    let prompts = 0;
    const result = await resolveTurn(message, scope, false, async question => {
      prompts++;
      equal(question, { current: mango, alternatives: [wash], command: false });
      return id;
    });
    equal(prompts, 1);
    equal(result, id ? { action: null, clientId: id } : null);
    equal(scope.clientId, mango.id);
  }
});

test('ordinary names use full words and ignore quoted examples, code, and blockquotes', async () => {
  for (const text of ['Mango’s leads', 'The washer', 'The “wrong” Washroom', 'Carwash',
    'Explain “Do the same for The Wash”', 'Copy “The Wash’s” text', 'Copy "The Wash" and "#2"',
    "What’s in 'The Wash'?", "It isn't 'The Wash' or '#2'.", '‘The Wash’', 'Use `The Wash` in a title',
    '> The Wash\nHow is Mango?', 'No access to Hidden Co', 'Compare #1 results', 'hello']) {
    equal(await resolveTurn(text, scope, false, noPrompt), { clientId: mango.id, action: null }, text);
  }
  for (const text of ['What is THE WASH’s spend?', 'Check #2', 'The-Wash', 'The  Wash and The Wash',
    'Do the same for The Wash', 'Explain “Mango” for The Wash', 'The Wash after “The Wash”']) {
    equal(await resolveTurn(text, scope, false, async q => {
      equal(q.alternatives, [wash], text);
      return wash.id;
    }), { clientId: wash.id, action: null }, text);
  }
});

test('duplicate names and multiple mentions only offer assigned matches, never a first-match default', async () => {
  const clients = [...scope.clients, duplicate];
  for (const text of ['The Wash', '/brief The Wash', '/schedule "The Wash" --time 08:00',
    '/dashboard The Wash --focus ads', 'Send me a daily brief for The Wash']) {
    const choose = async (q: ClientQuestion) => {
      equal(q.alternatives, [wash, duplicate]);
      return duplicate.id;
    };
    const result = await resolveTurn(text, { ...scope, clients }, false, choose);
    equal(result?.clientId, duplicate.id, text);
    const action = result?.action;
    if (text.startsWith('/brief')) equal(action, { panel: 'brief', client: duplicate.id });
    else if (text !== 'The Wash') ok(action && 'href' in action && action.href.includes('client=another'), text);
    equal(await resolveTurn(text, { ...scope, clients }, false, async () => null), null);
  }
  const more = client('auto', 7, 'Auto');
  equal(await resolveTurn('Compare The Wash and Auto', { ...scope, clients: [...scope.clients, more] }, false, async q => {
    equal(q.alternatives, [wash, more]);
    return null;
  }), null);
  for (const input of ['/schedule The Wash', '/brief The Wash', '/dashboard The Wash']) {
    const result = await resolveTurn(input, { ...scope, clients, clientId: '' }, false, noPrompt);
    ok(result?.action && 'error' in result.action);
  }
});

test('command confirmation binds the actual destination and keeps filters in chat or terminal', async () => {
  for (const id of [mango.id, wash.id]) {
    for (const terminal of [true, false]) {
      const run = (input: string) => resolveTurn((terminal ? '' : '/') + input, scope, terminal, async () => id);
      equal(await run('brief #2'), { clientId: id, action: { panel: 'brief', client: id } });
      equal(await run('dashboard "The Wash" --focus ads --period 7'),
        { clientId: id, action: { href: '/dashboards?new=1&client=' + id + '&period=7&focus=ads' } });
      equal(await run('schedule The Wash --time 09:30 --repeat weekdays'),
        { clientId: id, action: { href: '/briefs?new=1&client=' + id + '&days=weekdays&time=09%3A30' } });
      equal(await run('artifact Compare The Wash bookings'),
        { clientId: id, action: { artifact: 'create', content: '/artifact Compare The Wash bookings' } });
    }
    equal(await resolveTurn('Schedule The Wash daily at 8am', scope, false, async () => id),
      { clientId: id, action: { href: '/briefs?new=1&client=' + id + '&days=daily&time=08%3A00' } });
    equal(await resolveTurn('Create a dashboard for The Wash', scope, false, async () => id),
      { clientId: id, action: { href: '/dashboards?new=1&client=' + id } });
  }
});

test('no silent scope changes for stale selections, unknown commands, coaching or all-clients chat', async () => {
  equal(await resolveTurn('The Wash', { ...scope, clientId: '' }, false, noPrompt), { action: null, clientId: '' });
  for (const text of ['/teach Say The Wash first', '/suggest Ask The Wash', '/status', '/artifact Explain “The Wash”']) {
    equal((await resolveTurn(text, scope, false, noPrompt))?.clientId, mango.id);
  }
  for (const result of [
    await resolveTurn('The Wash', scope, false, async () => 'unassigned'),
    await resolveTurn('The Wash', { ...scope, clientId: 'removed' }, false, noPrompt),
    await resolveTurn('/brief Hidden', scope, false, noPrompt),
    await resolveTurn('/schedule #55', scope, false, noPrompt),
  ]) {
    ok(result?.action && 'error' in result.action);
    ok(!JSON.stringify(result.action).includes('Hidden'));
  }
});

test('schedule names after options still require a choice and conflicting tails fail closed', async () => {
  for (const text of ['/schedule daily at 8 for The Wash', 'schedule --time 08:00 The Wash']) {
    equal(await resolveTurn(text, scope, !text.startsWith('/'), async () => wash.id),
      { clientId: wash.id, action: { href: '/briefs?new=1&client=wash&days=daily&time=08%3A00' } });
  }
  for (const text of ['/schedule Mango daily for The Wash', '/schedule --time 08:00 Unknown']) {
    const result = await resolveTurn(text, scope, false, noPrompt);
    ok(result?.action && 'error' in result.action);
  }
});

test('unaccepted draft retains the original spacing and subsequent typing', () => {
  equal(pendingDraft(' The Wash? ', ''), ' The Wash? ');
  equal(pendingDraft(' The Wash? ', 'next line'), ' The Wash? \nnext line');
});
