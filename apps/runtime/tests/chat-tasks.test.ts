import { expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { chatTasks } from '../src/chat-tasks';
import type { Q } from '../src/db';

test('a timed-out booking read can be retried until the coordinator starts a handoff', async () => {
  const pg = new PGlite();
  const q = (async (parts: TemplateStringsArray, ...args: unknown[]) =>
    (await pg.query(parts.reduce((sql, part, i) => sql + '$' + i + part), args)).rows) as unknown as Q;
  const user = crypto.randomUUID(), chat = crypto.randomUUID(), card = crypto.randomUUID(), message = crypto.randomUUID();
  try {
    for (const file of ['migrations/0001_init','migrations/0002_personal','migrations/0003_studio','repeatable/15_permissions']) {
      await pg.exec(await Bun.file(new URL('../../../packages/db/' + file + '.sql', import.meta.url)).text());
    }
    // The message visibility column from 0019 (W3), which chat tasks read.
    await pg.exec(`alter table app.message add column visibility text not null default 'chat' check (visibility in ('chat','internal'))`);
    await q`insert into app.app_user(id,handle,display_name,role) values (${user},'member','Member','account_manager')`;
    await q`insert into app.agent(id,name,kind,access_group,description,sort) values ('mother','Mira','ai','front','',1)`;
    await q`insert into app.conversation(id,user_id) values (${chat},${user})`;
    await q`insert into app.message(id,conversation_id,role,author_user_id,content)
      values (${message},${chat},'user',${user},'How many bookings yesterday?')`;
    await q`insert into app.card(id,kind,status,agent_id,title,input,origin,acting_user_id,conversation_id,attempts)
      values (${card},'question','failed','mother','Bookings',${JSON.stringify({ messageId:message })}::jsonb,'user',${user},${chat},1)`;
    await q`insert into app.run(card_id,agent_id,hermes_profile,model,status) values (${card},'mother','test','test','timed_out')`;
    await q`insert into app.run_event(card_id,type,data) values
      (${card},'tool.started','{"name":"booking_counts"}'),(${card},'tool.completed','{"name":"booking_counts"}')`;
    expect(await chatTasks(q,chat,user)).toMatchObject([{ cardId:card, canRetry:true }]);
    await q`insert into app.run_event(card_id,type,data) values (${card},'tool.started','{"name":"ask_specialist"}')`;
    expect(await chatTasks(q,chat,user)).toMatchObject([{ cardId:card, canRetry:false }]);
  } finally { await pg.close(); }
}, 20_000);
