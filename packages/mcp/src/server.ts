#!/usr/bin/env bun
// Koup Agents MCP server (stdio). Reads only KOUP_MCP_DATABASE_URL and KOUP_RUN_TOKEN. SPEC section 6.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod/v4';
import { callFn, closeDb, configure, withToken } from './db';
import { ToolError, toToolError } from './errors';
import { TOOL_SPECS, isToolName, type ToolName } from './schemas';
import { runTool, serialize } from './tools';
import { errorPayload } from './unavailable';

const url = process.env.KOUP_MCP_DATABASE_URL;
const token = process.env.KOUP_RUN_TOKEN;
const log = (msg: string) => process.stderr.write(`[koup-mcp] ${msg}\n`);

if (!url || !token) {
  log('KOUP_MCP_DATABASE_URL and KOUP_RUN_TOKEN are required');
  process.exit(1);
}
configure(url, token);

let allowed: ToolName[];
try {
  const who = await withToken((tx) => callFn(tx, 'whoami', {}));
  const mine = await withToken((tx) => callFn(tx, 'my_tools', {}));
  allowed = (mine.tools as string[]).filter(isToolName);
  log(`ready agent=${who.agentId} tools=${allowed.length}`);
} catch (err) {
  log(`startup failed: ${toToolError(err).code}`);
  await closeDb();
  process.exit(1);
}

const server = new Server({ name: 'koup', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: allowed.map((name) => ({
    name,
    description: TOOL_SPECS[name].description,
    inputSchema: z.toJSONSchema(TOOL_SPECS[name].schema, { io: 'input' }) as { type: 'object'; [k: string]: unknown },
  })),
}));

// Data-gap codes become { status:'unavailable', because, error }; INVALID and TOKEN_INVALID stay { error }.
const fail = (e: ToolError) => ({ isError: true, content: [{ type: 'text' as const, text: JSON.stringify(errorPayload(e)) }] });

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const started = Date.now();
  let code = 'ok';
  try {
    if (!isToolName(name) || !allowed.includes(name)) throw new ToolError('ACCESS_DENIED', `Tool ${name} is not available to this agent.`);
    const parsed = TOOL_SPECS[name].schema.safeParse(req.params.arguments ?? {});
    if (!parsed.success) throw new ToolError('INVALID', parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
    const result = await withToken((tx) => runTool(tx, name, parsed.data as Record<string, unknown>));
    return { content: [{ type: 'text' as const, text: serialize(result) }] };
  } catch (err) {
    const e = toToolError(err);
    code = e.code;
    if (e.cause && e.code === 'INVALID' && e.message === 'The request could not be completed.') log(`internal ${(e.cause as { code?: string }).code ?? 'error'}`);
    return fail(e);
  } finally {
    log(`tool=${String(name)} ms=${Date.now() - started} result=${code}`);
  }
});

await server.connect(new StdioServerTransport());
process.on('SIGTERM', () => void closeDb().then(() => process.exit(0)));
process.stdin.on('close', () => void closeDb().then(() => process.exit(0)));
