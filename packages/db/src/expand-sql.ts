// Scope macros used by the view definitions (SPEC 4.5): evaluated once as an initplan, pushed down as $1::uuid[].
const S_CLIENTS = '((select app_private.acting_client_ids())::uuid[])';
const sourceIds = (operator: '=' | '<>') =>
  `((select array_agg(i.id) from app_private.connection_inventory i
     where i.client_id = any (${S_CLIENTS}) and i.available and i.platform ${operator} 'ghl')::uuid[])`;
const completeClients = (condition: 'c.bookings' | 'c.meta' | 'c.ads and c.bookings') =>
  `((select array_agg(c.client_id) from app_private.connection_coverage c
     where c.client_id = any (${S_CLIENTS}) and ${condition})::uuid[])`;
export const expandSql = (sqlText: string) => sqlText
  .replace(/^\s*--.*$/gm, '')
  .replaceAll('{{S_CLIENTS}}', S_CLIENTS)
  .replaceAll('{{S_ACCOUNTS}}', sourceIds('<>'))
  .replaceAll('{{S_MAPPINGS}}', sourceIds('='))
  .replaceAll('{{S_BOOKINGS}}', completeClients('c.bookings'))
  .replaceAll('{{S_META}}', completeClients('c.meta'))
  .replaceAll('{{S_ATTRIBUTION}}', completeClients('c.ads and c.bookings'));
