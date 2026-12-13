import { z } from 'zod';
import { json, type Ctx } from './api/http.ts';
import type { Route } from './api/router.ts';
import { audit } from './audit.ts';
import { db, withActingUser, type Q } from './db.ts';
import { forbidden, isUuid, log, notFound } from './util.ts';

const sources = {
  meta: { name: 'Meta Ads', description: 'Campaigns, creative, ad delivery and lead forms.' },
  google: { name: 'Google Ads', description: 'Google campaign and ad performance in the synced copy.' },
  ghl: { name: 'GoHighLevel (GHL)', description: 'Mapped locations, bookings, opportunities and masked conversations.' },
  other_ads: { name: 'Other ad platforms', description: 'Additional ad accounts assigned to clients on the roster.' },
};
// Optional sources have their own coverage checks. A shared payment login is never an ad account.
const optionalSources = {
  square: { name:'Square', description:'Completed payments and refunds for mapped client locations.' },
};
type Platform = keyof typeof sources;
type Account = { id: string; name: string; clientId: string; clientName: string; platform: Platform; enabled: boolean };
const update = z.object({ enabled: z.boolean() }).strict();

/** Checks coverage only. Call after authorizing the recipient's client and specialist access. */
export async function availableSources(q: Q, clientId: string): Promise<{ meta: boolean; ghl: boolean }> {
  const [row] = await q<{ meta: boolean; ghl: boolean }[]>`
    select app_private.connection_complete(${clientId}, 'meta') as meta,
           app_private.connection_complete(${clientId}, 'ghl') as ghl`;
  return { meta: row?.meta === true, ghl: row?.ghl === true };
}

// A missing or unreadable copy must not hide local controls or imply an empty source.
// Keep other errors visible, and never log provider details from a foreign table error.
export async function readSource<T>(name: string, read: Promise<T>): Promise<T | null> {
  try { return await read; }
  catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : null;
    if (typeof code !== 'string' || !/^(42501|42P01|42703|(08|HV)[A-Z0-9]{3})$/.test(code)) throw error;
    log('connections', name + ' unavailable', { code });
    return null;
  }
}

// Management inventory is broader than data access. Only expose account sync
// times from the viewer's enabled, queryable accounts. GHL has no such clock.
async function syncTimes(userId: string) {
  type Sync = { id: string; client_id: string; last_synced_at: Date | null; spend: boolean };
  const rows = await readSource('Account sync times', withActingUser(userId, null, async tx =>
    tx<Sync[]>`select a.id, a.client_id, a.last_synced_at, m.id is not null as spend
      from koup_data.source_accounts a
      left join koup_data.meta_spend_accounts m on m.id=a.id and m.client_id=a.client_id
      where exists(select from app.agent s where s.access_group is not null and s.kind='ai' and s.id<>'mother'
        and app_private.tool_allowed(${userId},s.id,'query_data'))
      order by a.client_id, a.id limit 5000`));
  return new Map(rows?.map(r => [r.client_id + '/' + r.id, r]));
}

async function inventory(c: Ctx) {
  const q = db();
  const [states, rows, payments, square, times] = await Promise.all([
    q<{ platform: Platform; enabled: boolean }[]>`select platform, enabled from app.source_connection`,
    readSource('Account mappings', q<Account[]>`
      select id, name, client_id as "clientId", client_name as "clientName", platform, linked as enabled
      from app_private.connection_inventory order by client_name, platform, name, id`),
    q<{ platform: keyof typeof optionalSources; enabled: boolean }[]>`
      select platform, enabled from app.optional_source_connection where platform='square'`,
    readSource('Square', q<{ accessible: boolean }[]>`select app_private.square_accessible() as accessible`),
    syncTimes(c.user.id),
  ]);
  const accounts = (rows ?? []).map(account => {
    const sync = account.platform !== 'ghl' && account.enabled && states.some(s => s.platform === account.platform && s.enabled)
      && times.get(account.clientId + '/' + account.id);
    return sync ? { ...account, lastSyncedAt: sync.last_synced_at, metaSpend: sync.spend } : account;
  });
  const connections = (Object.keys(sources) as Platform[]).map((id) => ({
    id, ...sources[id], enabled: states.find((state) => state.platform === id)?.enabled === true,
    mode: 'Read-only', accountCount: rows ? accounts.filter(account => account.platform === id).length : null,
  })).filter(source => source.id !== 'other_ads' || source.accountCount !== 0);
  const optional = payments.map(row => ({
    id: row.platform, ...optionalSources[row.platform], enabled: row.enabled, mode: 'Read-only',
    accountCount: null, accessible: square?.[0]?.accessible ?? false,
  }));
  return json({ connections: [...connections, ...optional], accounts }, 200, { 'cache-control': 'private, no-store' });
}

async function ownerOnly(c: Ctx) {
  if (!c.user.canKillSwitch) throw forbidden('Only the Owner can manage connected accounts.');
  return c.body(update);
}

export const connectionRoutes: Route[] = [
  { method: 'GET', path: '/connections', auth: 'admin', handler: inventory },
  { method: 'PATCH', path: '/connections/:id', auth: 'admin', async handler(c) {
    const { enabled } = await ownerOnly(c);
    const id = c.params.id!;
    const optional = Object.hasOwn(optionalSources, id);
    if (!optional && !Object.hasOwn(sources, id)) throw notFound('Unknown connection.');
    await db().begin(async (tx) => {
      const table = optional ? tx`app.optional_source_connection` : tx`app.source_connection`;
      const [changed] = await tx`update ${table}
        set enabled = ${enabled}, updated_by = ${c.user.id}, updated_at = now()
        where platform = ${id} returning platform`;
      if (!changed) throw notFound('Unknown connection.');
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'settings_update', targetType: 'connection',
        targetId: id, outcome: 'allowed', details: { enabled } });
    });
    return { id, enabled };
  } },
  { method: 'PATCH', path: '/connected-accounts/:id', auth: 'admin', async handler(c) {
    const { enabled } = await ownerOnly(c);
    const id = c.params.id;
    if (!isUuid(id)) throw notFound('Unknown account.');
    await db().begin(async (tx) => {
      const accounts = await tx<{ client_id: string; platform: Platform }[]>`
        select client_id, platform from app_private.connection_inventory where id = ${id} limit 2`;
      if (accounts.length !== 1) throw notFound('Unknown account.');
      await tx`insert into app.source_account_access (account_id, enabled, updated_by)
        values (${id}, ${enabled}, ${c.user.id})
        on conflict (account_id) do update set enabled = excluded.enabled,
        updated_by = excluded.updated_by, updated_at = now()`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'settings_update', targetType: 'connected_account',
        targetId: id, clientId: accounts[0]!.client_id, outcome: 'allowed', details: { enabled, platform: accounts[0]!.platform } });
    });
    return { id, enabled };
  } },
];
