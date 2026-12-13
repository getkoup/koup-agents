import { test, expect } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { periodFor, readAds } from '../src/briefs';
import type { Tx } from '../src/db';

test('dashboard and brief delivery reacts to missing spend connections, stale days and missing spend currencies',async()=>{
  const db = new PGlite();
  const tx = (async (parts:TemplateStringsArray,...args:unknown[]) => {
    const sql = parts.reduce((text,part,i)=>text+'$'+i+part);
    return (await db.query(sql,args)).rows;
  }) as unknown as Tx;
  const report=()=>readAds(tx,'client',periodFor('2026-12-10',7),null);
  try {
    // The scoped source view provides one row per spend connection. A form-only
    // connection never appears there, even if the roster reports Meta enabled.
    await db.exec(`
      create schema koup_data;
      create view koup_data.clients as select 'client' as client_id, 'One' as name, 'USD' as currency,
        'UTC' as reporting_timezone, true as meta_complete, true as ghl_complete, true as attribution_available;
      create table koup_data.meta_spend_accounts(id text, client_id text, last_synced_at timestamptz);
      create table koup_data.ad_daily(client_id text,source_account_id text,date date, campaign_id text,
        ad_id text,currency text, spend numeric,reported_leads int);
      create table koup_data.campaigns(id text,name text,client_id text,source_account_id text);
      create table koup_data.ads(id text,name text,client_id text);
      insert into koup_data.campaigns values ('one','One','client','spend');
      insert into koup_data.ad_daily values ('client','forms','2026-12-10','one','ad','USD',500,700)`);
    expect(await report()).toMatchObject({state:'unavailable',reason:'source'});
    await db.exec("insert into koup_data.meta_spend_accounts values ('spend','client','2026-12-07')");
    expect(await report()).toMatchObject({state:'unavailable',reason:'source'});
    await db.exec("insert into koup_data.ad_daily values ('client','spend','2026-12-10','one','ad','USD',15,4)");
    expect(await report()).toMatchObject({state:'ready',partial:true,spend:{current:15},leads:{current:4}});
    await db.exec("update koup_data.meta_spend_accounts set last_synced_at='2026-12-13'");
    expect(await report()).toMatchObject({state:'ready',partial:false,currency:'USD',spend:{current:15}});
    await db.exec("update koup_data.ad_daily set currency=null where source_account_id='spend'");
    expect(await report()).toMatchObject({state:'unavailable',reason:'source'});
  } finally {
    await db.close();
  }
},30000);
