import { describeData } from './discovery';
import { recordEvidence } from './evidence';
import { callFn, withToken, type Tx } from './db';
import { ToolError } from './errors';
import { queryData, type QueryArgs } from './query';
import { reportArgsUsed, runReport, type ReportArgs } from './reports';
import { SQL_TOOLS, TOOL_SPECS, type ToolName } from './schemas';
import { conversationHistory } from './tools/conversation';
import { askSpecialist } from './tools/delegation';
import { getKnowledge, listRules, searchKnowledge } from './tools/knowledge';
import { proposeLearning } from './tools/learning';
import { withLegacyError } from './unavailable';

const MAX_CHARS = 20_000;

/**
 * One MCP tool call as the server runs it: one transaction (withToken), except ask_specialist, which waits for
 * another agent and so must not hold a connection while it waits (see serverIo in tools/delegation.ts). It records
 * no evidence or client read of its own; the specialist's run records those.
 */
export async function callTool(name: ToolName, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'ask_specialist') return askSpecialist(args as unknown as Parameters<typeof askSpecialist>[0]);
  return withToken((tx) => runTool(tx, name, args));
}

export async function runTool(tx: Tx, name: ToolName, args: Record<string, unknown>): Promise<unknown> {
  const result = SQL_TOOLS.has(name) ? await callFn(tx, name, args) : await runReadTool(tx, name, args);
  // W2: evidence hook. A report records the arguments it used (an ignored timezone is not part of its period).
  if (!SQL_TOOLS.has(name)) await recordEvidence(tx, name, name === 'report' ? reportArgsUsed(args) : args, result);
  await recordClientRead(tx, name, args, result);
  return result;
}

/**
 * Tools that return client data but are not evidence tools. Each successful call records which client it read
 * (app_mcp.record_client_read), so an earlier turn that read a client is hidden from a later run that may not see
 * it (conversation_turns), exactly as evidence is. null means the read spanned the run's scope.
 */
export const CLIENT_READ_TOOLS: ReadonlySet<string> = new Set([
  'describe_data', 'read_board', 'get_card', 'read_client_group', 'search_knowledge', 'get_knowledge', 'list_rules']);
// Without client_id these read agency entries only, so there is nothing to record.
const AGENCY_ONLY_WITHOUT_CLIENT = new Set(['search_knowledge', 'list_rules']);

async function recordClientRead(tx: Tx, name: string, args: Record<string, unknown>, result: unknown): Promise<void> {
  if (!CLIENT_READ_TOOLS.has(name) || !result || typeof result !== 'object' || 'status' in result && (result as { status?: unknown }).status === 'unavailable') return;
  const r = result as { client_id?: unknown; card?: { client?: { client_id?: unknown } | null } };
  const client = typeof args.client_id === 'string' ? args.client_id
    : name === 'get_card' ? r.card?.client?.client_id
    : name === 'get_knowledge' ? r.client_id : undefined;
  if (typeof client !== 'string') {
    if (AGENCY_ONLY_WITHOUT_CLIENT.has(name)) return;
    // get_card of an unassigned card and get_knowledge of an agency entry read no client.
    if (name === 'get_card' || name === 'get_knowledge') return;
  }
  await callFn(tx, 'record_client_read', { tool: name, ...(typeof client === 'string' ? { client_id: client } : {}) });
}

async function runReadTool(tx: Tx, name: ToolName, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'booking_counts') {
    const input = TOOL_SPECS.booking_counts.schema.safeParse(args);
    if (!input.success) throw new ToolError('INVALID', 'Use client_id and optional from, to and timezone only.');
    await callFn(tx, 'check_tool', { tool: name, client_id: input.data.client_id });
    return runReport(tx, { ...input.data, name: 'booking_counts' });
  }
  await callFn(tx, 'check_tool', { tool: name }); // the agent must hold this tool; raises ACCESS_DENIED otherwise
  switch (name) {
    case 'list_clients': return { clients: await listClients(tx, null) };
    case 'resolve_client': {
      const query = String(args.query).trim();
      if (!query) throw new ToolError('INVALID', 'query must not be empty');
      return { matches: await listClients(tx, query), reply_if_empty: 'No client by that name in your accounts.' };
    }
    case 'describe_data': return describeData(tx, args);
    case 'query_data': return queryData(tx, args as unknown as QueryArgs);
    case 'report': return runReport(tx, args as unknown as ReportArgs);
    // Mira intelligence tools: handlers live in src/tools/*.ts, one file per owner.
    case 'conversation_history': return conversationHistory(tx, args);
    case 'ask_specialist': throw new ToolError('INVALID', 'ask_specialist runs outside a tool transaction (callTool).');
    case 'search_knowledge': return searchKnowledge(tx, args as unknown as Parameters<typeof searchKnowledge>[1]);
    case 'get_knowledge': return getKnowledge(tx, args as unknown as Parameters<typeof getKnowledge>[1]);
    case 'list_rules': return listRules(tx, args);
    case 'propose_learning': return proposeLearning(tx, args as unknown as Parameters<typeof proposeLearning>[1]);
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
/** An Unavailable result also carries the legacy { error } key when its code has one (unavailable.ts). */
export function serialize(value: unknown): string {
  const result = withLegacyError(value);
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
