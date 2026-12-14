// W2 harness check: through the real chat API, dispatcher and MCP tools, a second chat
// turn gets the first answer and its evidence footer as prefill, and no chat run resumes
// a model session. Only Hermes is scripted (mango-harness.ts).
import { expect, test } from 'bun:test';
import { evidenceIn, mango, mangoHarness, prefillOf } from './mango-harness';

const h = mangoHarness(() => `
  insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted) values
    (md5('w2a')::uuid,md5('ghl')::uuid,'new','2026-12-09 17:00Z',false),
    (md5('w2b')::uuid,md5('ghl')::uuid,'cancelled','2026-12-10 17:00Z',false)`);
const { runner, q, next, done, chat } = h;

const PERIOD = { from: '2026-12-09', to: '2026-12-11', timezone: 'America/Denver' };

test('the second turn gets the first answer and its evidence footer as prefill; no chat run resumes a session', async () => {
  const c = await chat();
  const first = await c.ask('How many Mango bookings 9–11 December?', { clientId: mango, agentId: 'account_analyst' });
  const one = await next();
  expect(one.prefillMessages).toEqual([]);
  const read = await one.tool('report', { name: 'booking_counts', client_id: mango, ...PERIOD });
  expect(read.isError, read.text).toBe(false);
  one.succeed('FIRST ANSWER: Mango created 2 bookings, 1 cancelled.');
  await done(first);
  // The MCP hook recorded the read against the answering run.
  const [recorded] = await q`select tool, args->>'name' as name, client_id, period from app.answer_evidence where card_id=${first}`;
  expect(recorded).toMatchObject({ tool: 'report', name: 'booking_counts', client_id: mango, period: { from: PERIOD.from, to: PERIOD.to } });

  const second = await c.ask('Why were any cancelled?', { clientId: mango, agentId: 'account_analyst' });
  const two = await next();
  const text = prefillOf(two);
  expect(two.prefillMessages[0]).toEqual({ role: 'user', content: 'How many Mango bookings 9–11 December?' });
  expect(two.prefillMessages.at(-1)!.role).toBe('assistant');
  expect(text).toContain('FIRST ANSWER: Mango created 2 bookings, 1 cancelled.');
  expect(text).not.toContain('Why were any cancelled?');
  const lines = evidenceIn(two);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith('[evidence] report booking_counts {client:"Mango Hand Car Wash", from:"2026-12-09", to:"2026-12-11", timezone:"America/Denver"}');
  expect(lines[0]).not.toContain(mango);
  // The earlier answer is prefill only, never pasted into the prompt.
  expect(two.input.prompt).not.toContain('FIRST ANSWER');
  two.succeed('Second answer.');
  await done(second);

  expect(runner.turns.map(t => t.input.resumeSessionId)).toEqual(runner.turns.map(() => null));
  expect(await q`select from app.agent_session where conversation_id=${c.id}`).toHaveLength(0);
}, 30_000);
