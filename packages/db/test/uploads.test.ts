import { expect, test } from 'bun:test';
import postgres from 'postgres';
import { env, loadEnv } from '../src/env';
import { appDbName, appDbPort } from '../src/connect';

test('Agent 1 keeps closed verifications out of active attention and pending totals',async()=>{
  loadEnv();
  const db = postgres({
    host:'127.0.0.1',port:appDbPort(),database:appDbName(),username:'koup_agents_api',
    password:env('KOUP_API_DB_PASSWORD'),max:1,connection:{options:'-c default_transaction_read_only=on'},
  });
  try {
    const rows = await db`select app_private.upload_state(stage,active,verification) as status
      from (values (1,'in_queue',true,'not_started'),(2,'in_queue',false,'not_started'),
        (3,'need_attention',true,'retry_scheduled'),(4,'need_attention',false,'verified'),
        (5,'uploaded',true,'verified'),(6,'need_attention',false,'failed'))
      as jobs(idx,stage,active,verification) order by idx`;
    expect(rows.map(row=>row.status)).toEqual(['in_queue','untracked','need_attention','uploaded','uploaded','untracked']);
  } finally { await db.end(); }
});
