// Browser QA: "Correct answer" refused every answer in which Mira called the
// report tool herself ("This answer is unavailable for correction"). Coaching
// counted her report calls, but the report history reader only read
// booking_counts for the coordinator, so the two never matched. Any answer the
// person can see must be correctable whichever agent wrote it and whichever
// tools it used, with the same access checks as before.
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import type { Transaction } from '@electric-sql/pglite';
import { createApp } from '../src/app';
import { COOKIE, signSession } from '../src/api/http';
import type { Config } from '../src/config';
import * as database from '../src/db';
import { chatCoaching } from '../src/coaching';
import { saveArtifact } from '../src/artifacts';
import { FakeRunner } from '../src/runner/fake';
import { evidence } from './pack-helpers';
import { reportFixture } from './report-fixture';

const { pg, q, user, client } = reportFixture();
const cfg = { corsOrigins: [], sessionSecret: crypto.randomUUID(), leaseSeconds: 90 } as unknown as Config;
const app = createApp(cfg, new FakeRunner());

function query(conn: Transaction | typeof pg) {
  return Object.assign((parts: TemplateStringsArray, ...args: unknown[]) => {
    const render = (params: unknown[]): string => parts.reduce((sql, part, i) => {
      const v = args[i - 1];
      const slot = v && typeof v === 'object' && 'render' in v && typeof v.render === 'function'
        ? v.render(params) : '$' + params.push(v);
      return sql + slot + part;
    });
    return { render, then(resolve: (rows: unknown[]) => void, reject: (err: unknown) => void) {
      const params: unknown[] = [];
      conn.query(render(params), params).then(result => resolve(result.rows), reject);
    } };
  }, { json: JSON.stringify });
}
let restore: () => void;
beforeAll(async () => {
  const sql = Object.assign(query(pg), {
    begin: (fn: (tx: ReturnType<typeof query>) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
  });
  const mock = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  restore = () => mock.mockRestore();
  // Mira's chat tools after W3 and the integration (seed-data.ts, 0024, 0025).
  await q`insert into app.agent_tool values ('account_analyst','describe_data')`;
  await q`insert into app.agent_tool values ('mother','report'),('mother','query_data'),('mother','describe_data'),
    ('mother','ask_specialist'),('mother','conversation_history'),('mother','search_knowledge'),('mother','list_rules')`;
});
afterAll(() => restore?.());

async function call<T>(path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request('http://localhost/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, user), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  return await res.json() as T;
}

const leads = {name:'lead_sources',client_id:client,from:'2026-11-12',to:'2026-11-14'};
type Call = { name: string; input: object; ok?: boolean; record?: boolean };

// One delivered Mira answer: her own run, with the tool calls she made.
async function miraAnswer(conversation: string, calls: Call[]) {
  const sent = await call<{cardId:string}>('/conversations/' + conversation + '/messages', 'POST',
    {content:'How many leads by source?',agentId:'mother',clientId:client}, 202);
  const run = crypto.randomUUID(), answer = crypto.randomUUID();
  await q`update app.card set status='done',lease_owner=null,lease_expires_at=null where id=${sent.cardId}`;
  await q`insert into app.run(id,card_id,agent_id,hermes_profile,model,status)
    values (${run},${sent.cardId},'mother','fixture','fixture','succeeded')`;
  for (const c of calls) {
    const ok = c.ok ?? true;
    await q`insert into app.run_event(run_id,conversation_id,type,data) values
      (${run},${conversation},'tool.started',${JSON.stringify({name:c.name,input:c.input})}::jsonb),
      (${run},${conversation},'tool.completed',${JSON.stringify({name:c.name,isError:!ok,outputPreview:'x',
        ...(c.name === 'report' && ok ? {reportPeriod:{from:'2026-11-12',to:'2026-11-14'}} : {})})}::jsonb)`;
    if (ok && (c.record ?? ['report','booking_counts','query_data'].includes(c.name))) await evidence(q,run,c.name,c.input);
  }
  await q`insert into app.message(id,conversation_id,role,agent_id,card_id,run_id,content,created_at)
    values (${answer},${conversation},'assistant','mother',${sent.cardId},${run},'Mira answer',clock_timestamp())`;
  return { card: sent.cardId, answer };
}

async function newChat() {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id,title) values (${id},${user},'Mira')`;
  return id;
}

test('an answer where Mira called report herself can be corrected, and the correction carries her report', async () => {
  const chat = await newChat();
  const { answer } = await miraAnswer(chat, [{name:'report',input:leads}]);
  expect(await call<{clientId:string}>('/conversations/' + chat + '/coaching/' + answer)).toEqual({clientId:client});
  const { cardId } = await call<{cardId:string}>('/conversations/' + chat + '/messages', 'POST',
    {content:'Split it by week',agentId:'mother',clientId:client,correctionOf:answer}, 202);
  const [card] = await q`select * from app.card where id=${cardId}`;
  const coaching = await chatCoaching(q, card!);
  expect(coaching?.revise).toMatchObject({question:'How many leads by source?', reports:[{name:'lead_sources',client_id:client}]});
  // Save as artifact reads the same report history, so her answer can be saved too.
  expect(await saveArtifact(q, user, chat, answer, true)).toBe(true);
});

test('Mira answers built from any mix of her tools stay correctable', async () => {
  const mixes: Call[][] = [
    // A rejected call she retried: a failed call carries no figures.
    [{name:'report',input:{...leads,bogus:true},ok:false},{name:'report',input:leads}],
    [{name:'describe_data',input:{view:'campaigns'}},{name:'query_data',input:{view:'campaigns',client_id:client}}],
    [{name:'ask_specialist',input:{agent_id:'account_analyst',question:'Leads?'}}],
    [{name:'conversation_history',input:{}},{name:'search_knowledge',input:{query:'leads'}},{name:'list_rules',input:{}}],
    // A recorded read that cannot become a reusable reference (a review whose windows were not recorded).
    [{name:'report',input:{name:'performance_review',client_id:client,from:'2026-11-12',to:'2026-11-14'}}],
  ];
  for (const calls of mixes) {
    const chat = await newChat();
    const { answer } = await miraAnswer(chat, calls);
    const res = await app.handle(new Request('http://localhost/api/conversations/' + chat + '/coaching/' + answer, {
      headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, user) } }), { requestIP: () => null, timeout() {} });
    expect({calls, status:res.status, body:await res.json()}).toEqual({calls, status:200, body:{clientId:client}});
  }
});

test('access checks still refuse correction of a Mira answer', async () => {
  // A successful read with no recorded evidence cannot be traced, so it fails closed.
  let chat = await newChat();
  let { answer } = await miraAnswer(chat, [{name:'report',input:{name:'calculation',client_id:client},record:false}]);
  await call('/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, 404);

  // The Analyst's report grant is what lets Mira run report: revoke it and the answer is refused.
  chat = await newChat();
  ({ answer } = await miraAnswer(chat, [{name:'report',input:leads}]));
  await call('/conversations/' + chat + '/coaching/' + answer);
  await q`delete from app.agent_tool where agent_id='account_analyst' and tool='report'`;
  try {
    await call('/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, 404);
  } finally {
    await q`insert into app.agent_tool values ('account_analyst','report')`;
  }

  // A tool Mira no longer has.
  chat = await newChat();
  ({ answer } = await miraAnswer(chat, [{name:'search_knowledge',input:{query:'leads'}}]));
  await q`delete from app.agent_tool where agent_id='mother' and tool='search_knowledge'`;
  try {
    await call('/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, 404);
  } finally {
    await q`insert into app.agent_tool values ('mother','search_knowledge')`;
  }

  // Query data the Analyst may no longer read.
  chat = await newChat();
  ({ answer } = await miraAnswer(chat, [{name:'query_data',input:{view:'campaigns',client_id:client}}]));
  await q`delete from app.agent_tool where agent_id='account_analyst' and tool='query_data'`;
  try {
    await call('/conversations/' + chat + '/coaching/' + answer, 'GET', undefined, 404);
  } finally {
    await q`insert into app.agent_tool values ('account_analyst','query_data')`;
  }
});
