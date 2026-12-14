// Ground truth for the graders: calls the real MCP tool functions (runTool + serialize, as
// apps/runtime/tests/mango-harness.ts does) against the eval database as koup_ai_runtime, with a
// run token issued for the Account Analyst acting for the Owner. Never used against a real database.
import postgres from 'postgres';
import { issueRunToken } from '../../../packages/db/src/index.ts';
import { configure, withToken } from '../../../packages/mcp/src/db.ts';
import { TOOL_SPECS } from '../../../packages/mcp/src/schemas.ts';
import { runTool, serialize } from '../../../packages/mcp/src/tools.ts';
import { evalTarget, USERS } from './fixture.ts';

let ready: Promise<void> | null = null;

async function setup(): Promise<void> {
  const { url, name } = evalTarget();
  const u = new URL(url); u.pathname = '/' + name;
  const su = postgres(u.toString(), { max: 1, onnotice: () => {} });
  try {
    const [card] = await su`insert into app.card (kind,status,agent_id,title,input,origin,acting_user_id,interactive)
      values ('ticket','cancelled','account_analyst','eval truth','{}','user',${USERS.owner.id},false) returning id`;
    const [run] = await su`insert into app.run (card_id,agent_id,hermes_profile,model,status) values (${card!.id},'account_analyst','eval-truth','none','running') returning id`;
    const token = await issueRunToken(su as never, { runId: run!.id, cardId: card!.id, agentId: 'account_analyst', userId: USERS.owner.id, clientScope: null, conversationId: null, ttlSeconds: 6 * 3600 });
    const mcp = process.env.KOUP_MCP_DATABASE_URL;
    if (!mcp || !mcp.includes('/' + name)) throw new Error('KOUP_MCP_DATABASE_URL must point at the eval database.');
    configure(mcp, token);
  } finally { await su.end(); }
}

/** report(args) exactly as the MCP server would answer it for the Analyst acting for the Owner. */
export async function truthReport(args: Record<string, unknown>): Promise<any> {
  ready ??= setup();
  await ready;
  const parsed = TOOL_SPECS.report.schema.parse(args);
  return JSON.parse(serialize(await withToken(tx => runTool(tx, 'report', parsed as Record<string, unknown>))));
}
