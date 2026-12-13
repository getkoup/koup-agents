import { z } from 'zod';
import type { Ctx } from './api/http.ts';
import type { Route } from './api/router.ts';
import { audit } from './audit.ts';
import { db, type Q } from './db.ts';
import { forbidden, isUuid, notFound } from './util.ts';

const sources = {
  meta: { name: 'Meta Ads', description: 'Campaigns, creative, ad delivery and lead forms.' },
  google: { name: 'Google Ads', description: 'Google campaign and ad performance in the synced copy.' },
  ghl: { name: 'GoHighLevel', description: 'Mapped locations, bookings, opportunities and masked conversations.' },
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

async function inventory() {
  const q = db();
  const [states, rows, payments] = await Promise.all([
    q<{ platform: Platform; enabled: boolean }[]>`select platform, enabled from app.source_connection`,
    q<Account[]>`
      select id, name, client_id as "clientId", client_name as "clientName", platform, linked as enabled
      from app_private.connection_inventory order by client_name, platform, name, id`,
    q<{ platform: keyof typeof optionalSources; enabled: boolean; accessible:boolean }[]>`
      select platform, enabled, app_private.square_accessible() as accessible
      from app.optional_source_connection where platform='square'`,
  ]);
  const accounts = Array.from(rows);
  const connections = (Object.keys(sources) as Platform[]).map((id) => ({
    id, ...sources[id], enabled: states.find((state) => state.platform === id)?.enabled === true,
    mode: 'Read-only', accountCount: accounts.filter((account) => account.platform === id).length,
  })).filter((source) => source.id !== 'other_ads' || source.accountCount > 0);
  const optional = payments.map(row => ({
    id:row.platform, ...optionalSources[row.platform], enabled:row.enabled, mode:'Read-only',
    accountCount:null, accessible:row.accessible,
  }));
  return { connections:[...connections,...optional], accounts };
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
