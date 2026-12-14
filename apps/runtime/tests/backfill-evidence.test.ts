// Migration 0023 (W2): evidence backfill from tool events and cutover of queued follow-up cards.
import { expect, test } from 'bun:test';
import { reportFixture } from './report-fixture';

const { pg, q, user, client } = reportFixture();
const migration = () => Bun.file(new URL('../../../packages/db/migrations/0023_backfill_evidence.sql', import.meta.url)).text();
const migrate = async () => pg.exec('reset role; ' + await migration() + '; set role koup_agents_api;');

test('backfill pairs successful data tool events, and cancels only queued cards that relied on removed inputs', async () => {
  const chat = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${chat},${user},'Backfill')`;
  const card = async (status: string, input: object) => (await q`insert into app.card(kind,agent_id,title,origin,acting_user_id,
    client_id,client_scope,conversation_id,input,interactive,status)
    values ('question','account_analyst','Fixture','user',${user},${client},array[${client}]::uuid[],${chat},${JSON.stringify(input)}::jsonb,true,${status})
    returning id`)[0]!.id as string;
  const answered = await card('done', { text: 'Bookings?' });
  const run = crypto.randomUUID();
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status) values (${run},${answered},'account_analyst','f','f','succeeded')`;
  const pair = async (name: string, input: unknown, done: object | null, id = crypto.randomUUID()) => {
    await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
      values (${run},${answered},${chat},'tool.started',${JSON.stringify({ name, input, toolCallId: id })}::jsonb)`;
    if (done) await q`insert into app.run_event(run_id,card_id,conversation_id,type,data)
      values (${run},${answered},${chat},'tool.completed',${JSON.stringify({ name, toolCallId: id, ...done })}::jsonb)`;
  };
  const period = { from: '2026-12-09', to: '2026-12-11', timezone: 'UTC' };
  await pair('report', { name: 'booking_counts', client_id: client, from: '2026-12-09' }, { isError: false, reportPeriod: period });
  await pair('booking_counts', { client_id: crypto.randomUUID() }, { isError: false });
  await pair('query_data', { view: 'appointments' }, { isError: true });
  await pair('report', { name: 'ad_breakdown', client_id: client }, { isError: false, ambiguous: true });
  await pair('report', { name: 'lead_sources', client_id: client }, null);
  await pair('resolve_client', { query: 'Mango' }, { isError: false });
  await pair('query_data', 'not an object', { isError: false });
  const repeat = await card('queued', { text: 'Do the same', repeatOf: 'abc' });
  const plain = await card('queued', { text: 'Plain' });
  const running = await card('running', { text: 'Running', repeatOf: 'abc' });

  await migrate();
  const rows = await q`select tool, client_id, args, period, digest from app.answer_evidence where run_id=${run} order by tool`;
  expect([...rows]).toEqual([
    { tool: 'booking_counts', client_id: null, args: { client_id: expect.any(String) }, period: null, digest: '(backfilled: parameters only)' },
    { tool: 'report', client_id: client, args: { name: 'booking_counts', client_id: client, from: '2026-12-09' }, period,
      digest: '(backfilled: parameters only)' },
  ]);
  const status = async (id: string) => (await q`select status, last_error from app.card where id=${id}`)[0];
  expect(await status(repeat)).toEqual({ status: 'cancelled', last_error: 'Cancelled by an update. Please ask again.' });
  expect((await status(plain))!.status).toBe('queued');
  expect((await status(running))!.status).toBe('running');
  expect([...await q`select content from app.message where card_id=${repeat}`]).toEqual([
    { content: 'This question was waiting when Koup was updated and could not continue. Please ask again.' }]);
  expect([...await q`select actor_id, data from app.card_event where card_id=${repeat}`]).toEqual([
    { actor_id: 'migration_0023', data: { to: 'cancelled', reason: 'cutover' } }]);

  // Idempotent: a second run adds nothing.
  await migrate();
  expect(await q`select from app.answer_evidence where run_id=${run}`).toHaveLength(2);
  expect(await q`select from app.message where card_id=${repeat}`).toHaveLength(1);
});
