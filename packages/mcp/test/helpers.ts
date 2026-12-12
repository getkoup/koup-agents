import postgres from 'postgres';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { issueRunToken } from '@koup-agents/db';
import { env, loadEnv, repoRoot } from '@koup-agents/db/env';

loadEnv();
export const USER = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

export function owner() {
  return postgres({ host: '127.0.0.1', port: Number(env('KOUP_DB_PORT', '55450')), database: 'koup_agents', username: 'postgres', password: env('KOUP_DB_SUPERUSER_PASSWORD'), max: 2, onnotice: () => {} });
}

export interface Session { token: string; runId: string; cardId: string; agentId: string; userId: string }

/** A card plus run plus token for an agent (test fixtures are created as the database superuser). */
export async function newSession(db: ReturnType<typeof owner>, o: { agent: string; user?: string; client?: string | null; scope?: string[] | null; ttl?: number; kind?: string; input?: object }): Promise<Session> {
  const user = o.user ?? USER(1);
  const [card] = await db`insert into app.card (kind, status, agent_id, client_id, title, input, origin, acting_user_id, client_scope, interactive, started_at)
    values (${o.kind ?? 'ticket'}::app.card_kind, 'running', ${o.agent}, ${o.client ?? null}, 'test card', ${db.json((o.input ?? {}) as never)}, 'user', ${user}, ${o.scope ?? null}::uuid[], false, now()) returning id`;
  const [run] = await db`insert into app.run (card_id, agent_id, hermes_profile, model, status) values (${card!.id}, ${o.agent}, 'koup-test', 'test', 'running') returning id`;
  const token = await issueRunToken(db as never, { runId: run!.id, cardId: card!.id, agentId: o.agent, userId: user, clientScope: o.scope ?? null, conversationId: null, ttlSeconds: o.ttl ?? 600 });
  return { token, runId: run!.id, cardId: card!.id, agentId: o.agent, userId: user };
}

export async function clientsFor(db: ReturnType<typeof owner>, user: string, n = 3): Promise<{ client_id: string; ordinal: number; name: string }[]> {
  return db`select r.client_id, r.ordinal, r.name from app.user_client_access u join app.client_roster r using (client_id) where u.user_id = ${user} order by r.ordinal limit ${n}`;
}

export function mcpUrl(): string { return env('KOUP_MCP_DATABASE_URL'); }

/** Starts the MCP server over stdio with only the two env vars the spec allows. */
export async function connect(token: string | undefined, url = mcpUrl()): Promise<Client> {
  const e: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', KOUP_MCP_DATABASE_URL: url };
  if (token !== undefined) e.KOUP_RUN_TOKEN = token;
  const transport = new StdioClientTransport({ command: process.execPath, args: [`${repoRoot}/packages/mcp/src/server.ts`], env: e, stderr: 'pipe' });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return client;
}

export async function call(c: Client, name: string, args: object = {}): Promise<{ isError: boolean; data: any }> {
  const r = await c.callTool({ name, arguments: args as Record<string, unknown> });
  const text = (r.content as { type: string; text: string }[])[0]!.text;
  return { isError: Boolean(r.isError), data: JSON.parse(text) };
}
