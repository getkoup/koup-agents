import { test } from 'node:test';
import { deepStrictEqual as equal, fail, match, doesNotMatch } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClientPicker } from './Composer';
import { chatScope } from './convMeta';
import { resolveTurn } from './turnScope';

const a = { id:'a', name:'Client A', ordinal:1, currency:null, serviceAreaCities:[] };
const b = { ...a, id:'b', name:'Client B', ordinal:2 };
const roster = [a,b];
const member = { user:{id:'member'}, clientIds:['a','b'] };
const question = 'How many bookings yesterday?';
const picker = (value: string | null) => renderToStaticMarkup(
  <ClientPicker clients={roster} value={value} onChange={() => {}} />);
function tab() {
  const values = new Map<string,string>();
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  return { values, storage };
}

test('the picker distinguishes an unavailable choice from explicit all clients', () => {
  match(picker(null), /Choose scope/);
  doesNotMatch(picker(null), /all my clients/i);
  match(picker(''), /All my clients/);
});

test('first send, correction and reload keep the explicit client for the same Analyst question', async () => {
  const {storage,values} = tab();
  const fresh = chatScope(member, roster, undefined, storage);
  equal(fresh.read(), '');
  fresh.remember(a.id);
  equal(values.size, 0);
  const first = await resolveTurn(question, { clients:fresh.clients, clientId:a.id, agentId:'account_analyst' },
    false, async () => fail('unexpected switch'));
  fresh.remember(first!.clientId, 'chat');
  equal([...values.values()], [a.id]);
  // Applying a correction posts against the original answer without changing the picker.
  const open = () => chatScope(member, roster, 'chat', storage);
  equal(open().read(first!.clientId), a.id);
  const reload = open();
  const id = reload.read();
  equal(id, a.id);
  match(picker(id), /Client A/);
  equal(await resolveTurn(question, {clients:reload.clients, clientId:id!, agentId:'account_analyst'},
    false, async () => fail('unexpected switch')), first);
  equal(chatScope(member,roster,'elsewhere',storage).read(), '');
  equal(chatScope({...member,user:{id:'other'}},roster,'chat',storage).read(), '');
  equal(chatScope(member,roster,'chat',tab().storage).read(), '');
  equal(fresh.read(), '');
});

test('only a confirmed switch replaces the selection and choosing all clears it', async () => {
  const {storage,values} = tab();
  const open = () => chatScope(member, roster, 'chat', storage);
  open().remember(a.id);
  for (const decision of [null, b.id]) {
    const turn = await resolveTurn('Same for Client B', {clients:roster, clientId:open().read()!, agentId:'account_analyst'},
      false, async () => decision);
    if (turn) open().remember(turn.clientId);
    equal(open().read(), decision ?? a.id);
  }
  equal(open().read(''), '');
  open().remember('');
  equal(values.size, 0);
  equal(open().read(), '');
  equal(await resolveTurn('How did Client A do?', {clients:roster,clientId:open().read()!,agentId:'mother'},
    false, async () => fail('unexpected inference')), {clientId:'',action:null});
});

test('both grants and roster are required on reload, on handoff and after a permission change', () => {
  const {storage} = tab();
  chatScope(member,roster,'chat',storage).remember(a.id);
  for (const scope of [chatScope({...member,clientIds:[b.id]},roster,'chat',storage),
    chatScope(member,[b],'chat',storage)]) {
    equal(scope.clients, [b]);
    equal(scope.read(), null);
    equal(scope.read(a.id), null);
    equal(scope.current(a.id), null);
    equal(scope.current(''), '');
    equal(scope.current(b.id), b.id);
  }
});

test('a malformed stored value requires a fresh choice until explicitly cleared', () => {
  const {storage,values} = tab();
  const scope = chatScope(member,roster,'chat',storage);
  scope.remember(a.id);
  const [key] = values.keys();
  for (const invalid of ['', 'Client A', 'unknown']) {
    values.set(key, invalid);
    equal(scope.read(), null);
  }
  scope.remember('');
  equal(scope.read(), '');
});

test('View as and new chats never access storage, unreadable storage requires a choice on reload', () => {
  let calls = 0;
  const disabled = () => { calls++; throw new Error('Storage disabled'); };
  const preview = chatScope({...member,viewingAs:{id:'other',displayName:'Other',previewId:'preview'}},roster,'chat',disabled);
  equal(preview.read(a.id), '');
  preview.remember(b.id);
  const fresh = chatScope(member,roster,undefined,disabled);
  equal(fresh.read(), '');
  fresh.remember(a.id);
  equal(calls, 0);
  const scope = chatScope(member,roster,'chat',disabled);
  equal(scope.read(a.id), a.id);
  equal(scope.read(), null);
  equal(scope.remember(b.id), false);
  equal(scope.remember(''), false);
  equal(scope.current(b.id), b.id);
});
