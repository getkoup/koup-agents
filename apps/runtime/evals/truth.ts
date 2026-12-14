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

/**
 * Every non-deleted booking created in the period (UTC days), whatever its status now: the agency rule
 * answer.bookings_count_all_created. No report returns this for a whole client (ad_breakdown counts campaign-attributed
 * bookings, booking_breakdown leaves cancellations out), so it is read from the fixture's source rows.
 */
async function fixtureCreatedBookings(args: Record<string, unknown>): Promise<any> {
  const { url, name } = evalTarget();
  const u = new URL(url); u.pathname = '/' + name;
  const su = postgres(u.toString(), { max: 1, onnotice: () => {} });
  try {
    const [r] = await su`select count(*)::int as created, count(*) filter (where a.status = 'cancelled')::int as cancelled,
        coalesce(sum(a.analytics_price_cents), 0)::int as cents, count(*) filter (where a.analytics_price_cents is null)::int as unpriced
      from src.agency_ghl_appointment a join src.agency_integration_mapping m on m.id = a.integration_mapping_id
      where m.client_id = ${args.client_id as string} and not a.deleted
        and a.provider_created_at >= ${args.from as string}::date and a.provider_created_at < ${args.to as string}::date + 1`;
    return { ...r, value: r!.cents / 100 };
  } finally { await su.end(); }
}

/** report(args) exactly as the MCP server would answer it for the Analyst acting for the Owner. */
export async function truthReport(args: Record<string, unknown>): Promise<any> {
  if (args.name === 'fixture_created_bookings') return fixtureCreatedBookings(args);
  ready ??= setup();
  await ready;
  const parsed = TOOL_SPECS.report.schema.parse(args);
  return JSON.parse(serialize(await withToken(tx => runTool(tx, 'report', parsed as Record<string, unknown>))));
}
