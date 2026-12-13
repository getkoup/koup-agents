import { VIEWS } from './catalog';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { queryData, type QueryArgs } from './query';
import { runReport, type ReportArgs } from './reports';
import { SQL_TOOLS, type ToolName } from './schemas';

const MAX_CHARS = 20_000;

export async function runTool(tx: Tx, name: ToolName, args: Record<string, unknown>): Promise<unknown> {
  if (SQL_TOOLS.has(name)) return callFn(tx, name, args);
  await callFn(tx, 'check_tool', { tool: name }); // the agent must hold this tool; raises ACCESS_DENIED otherwise
  switch (name) {
    case 'list_clients': return { clients: await listClients(tx, null) };
    case 'resolve_client': {
      const query = String(args.query).trim();
      if (!query) throw new ToolError('INVALID', 'query must not be empty');
      return { matches: await listClients(tx, query), reply_if_empty: 'No client by that name in your accounts.' };
    }
    case 'describe_data': {
      const only = args.view as string | undefined;
      const views = VIEWS.filter((v) => !only || v.name === only);
      if (only && views.length === 0) throw new ToolError('INVALID', `Unknown view ${only}.`);
      return { sources: {
        agent1: 'Agent 1 Tasks and Upload Tracker. Use report creative_uploads for queue, verification, variations, file counts and tasks. read_board is the agent work queue.',
        windsor: 'Meta campaigns, ad sets, ads, creative copy, daily spend and reported_leads. Use source_accounts to check actual sync times.',
        ghl: 'Contacts, masked messages, appointments, opportunities. Won deal amounts and appointment prices are separate from verified payments.',
        koup: 'Attribution, daily booking goals and the client roster. Use report creative_performance for Advanced Analytics, including ROAS.',
      }, views: views.map((v) => ({ name: v.name, description: v.description, columns: v.columns.map(({ name: n, type, description }) => ({ name: n, type, description })), requires: v.requires })) };
    }
    case 'query_data': return queryData(tx, args as unknown as QueryArgs);
    case 'report': return runReport(tx, args as unknown as ReportArgs);
    default: throw new ToolError('INVALID', `Unknown tool ${name}.`);
  }
}

async function listClients(tx: Tx, query: string | null) {
  const like = query === null ? null : `%${query.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  // "Mango Car Hand Wash" and "Mango Hand Car Wash" should find the same scoped client.
  const words = query?.split(/\s+/u) ?? [];
  const tokens = words.map(word => '%' + word.replace(/[\\%_]/g, m => '\\' + m) + '%');
  const rows = await tx`select client_id, ordinal, name from koup_data.clients
    where (${like}::text is null or name ilike ${like} or slug ilike ${like}
      or (${words.length}::int >= 2 and name ilike all(${tokens}::text[])))
    order by (name ilike ${like}) desc, ordinal ${query === null ? tx`` : tx`limit 5`}`;
  return rows.map((r) => ({ client_id: r.client_id as string, ordinal: Number(r.ordinal), name: r.name as string }));
}

/** Serialises a result at most MAX_CHARS long: trims the longest array and sets truncated: true. */
export function serialize(result: unknown): string {
  let text = JSON.stringify(result);
  if (text.length <= MAX_CHARS || typeof result !== 'object' || result === null) return text;
  const obj = { ...(result as Record<string, unknown>) };
  const key = Object.keys(obj).filter((k) => Array.isArray(obj[k])).sort((a, b) => JSON.stringify(obj[b]).length - JSON.stringify(obj[a]).length)[0];
  if (!key) return text.slice(0, MAX_CHARS);
  let arr = obj[key] as unknown[];
  obj.truncated = true;
  while (arr.length > 0 && (text = JSON.stringify({ ...obj, [key]: arr })).length > MAX_CHARS) arr = arr.slice(0, Math.floor(arr.length * 0.8));
  if (key === 'rows' && Array.isArray(obj.rows)) {
    if (typeof obj.row_count === 'number') obj.row_count = arr.length;
    if (typeof obj.nextOffset === 'number') obj.nextOffset -= obj.rows.length - arr.length;
    else if ((typeof obj.totalAds === 'number' || typeof obj.totalRows === 'number') && typeof obj.offset === 'number') obj.nextOffset = obj.offset + arr.length;
  }
  return JSON.stringify({ ...obj, [key]: arr });
}
