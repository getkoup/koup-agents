// The daily run (SPEC 9.5): one ticket per client, one analyst daily_run card under it. Idempotent per (client, day).
import type { DailyRun } from '@koup-agents/contracts';
import { audit } from './audit.ts';
import { createCard } from './cards.ts';
import type { Config } from './config.ts';
import { db } from './db.ts';
import { getDailyRun, getDataAsOf, isKillSwitchOn } from './settings.ts';
import { dateInTz, HttpError, isoReq, type Row } from './util.ts';

/**
 * The daily review procedure (build plan row 45). It rides on stdin with every
 * daily_run card's brief (prompt/assemble.ts), so the job keeps working whatever
 * the Owner writes in the Analyst prompt. The label thresholds are the agency
 * rules daily.marketing_thresholds and daily.sales_thresholds (W5), listed in L3.
 */
export const DAILY_REVIEW_STEPS = [
  'Daily review steps:',
  '1. koup_context, then report client_summary for the client (default period), and report ad_breakdown at level ad.',
  '2. If bookings are below the daily goal, also run report speed_to_lead and report appointment_outcomes.',
  '3. Decide one label: MARKETING, SALES, NONE or DATA_GAP, using the daily threshold rules. If bookings beat the goal by more than 3x, say the goal looks unset and judge on CPL, CAC and the trend instead.',
  '4. Call record_finding with the label, a one-paragraph summary, key metrics and evidence.',
  '5. On MARKETING hand off to meta_manager (name the wasteful ad ids); on SALES hand off to sales_manager, with a short brief and the numbers. Do not hand off on NONE or DATA_GAP.',
].join('\n');

export interface DailyResult { created: number; skipped: number; clientIds: string[]; date: string }

export async function pickDailyClients(cfg: Config, override?: string[] | null): Promise<string[]> {
  const q = db();
  if (override && override.length) {
    const rows = await q`select client_id from app.client_roster where client_id = any(${override}::uuid[]) order by ordinal`;
    return rows.map((r: Row) => r.client_id as string);
  }
  const s = await getDailyRun(q, { clientLimit: cfg.dailyClientLimit, timezone: cfg.timezone });
  const ids = s.clientIds ?? cfg.dailyClientIds;
  if (ids && ids.length) {
    const rows = await q`select client_id from app.client_roster where client_id = any(${ids}::uuid[]) order by ordinal`;
    return rows.map((r: Row) => r.client_id as string);
  }
  const rows = await q`select client_id from app.client_roster order by ordinal limit ${s.clientLimit}`;
  return rows.map((r: Row) => r.client_id as string);
}

export async function runDaily(cfg: Config, triggeredBy: 'cron' | 'manual', override?: string[] | null, actorUserId?: string | null): Promise<DailyResult> {
  const q = db();
  const date = dateInTz(cfg.timezone);
  if (await isKillSwitchOn(q)) throw new HttpError('kill_switch', 'The kill switch is on; no daily run was started.');
  const [sys] = await q`select id from app.app_user where role = 'system' limit 1`;
  if (!sys) throw new HttpError('internal', 'System user is missing; run db:seed.');
  const clients = await pickDailyClients(cfg, override);
  const asOf = await getDataAsOf(q);
  let created = 0, skipped = 0;
  for (const clientId of clients) {
    const made = await q.begin(async (tx) => {
      const [dr] = await tx`insert into app.daily_run (client_id, run_date, triggered_by) values (${clientId}, ${date}, ${triggeredBy}) on conflict (client_id, run_date) do nothing returning id`;
      if (!dr) return false;
      const [cl] = await tx`select name, ordinal from app.client_roster where client_id = ${clientId}`;
      const common = { clientId, origin: 'daily' as const, actingUserId: sys.id as string, clientScope: [clientId], dailyRunId: dr.id as string };
      const ticket = await createCard(tx, {
        ...common, kind: 'ticket', agentId: 'mother', title: `Daily check ${date}: ${cl!.name}`, status: 'waiting_child',
        input: { text: `Daily check ${date} for ${cl!.name}.`, date }, actor: { kind: 'system', id: null },
      });
      await tx`update app.card set started_at = now() where id = ${ticket}`;
      await createCard(tx, {
        ...common, kind: 'daily_run', agentId: 'account_analyst', title: `Daily run ${date}: ${cl!.name}`,
        input: { brief: `Daily check for ${date} (data as of ${asOf ?? 'unknown'}).` }, parentCardId: ticket, rootCardId: ticket, actor: { kind: 'system', id: null },
      });
      await tx`update app.daily_run set ticket_card_id = ${ticket} where id = ${dr.id}`;
      return true;
    });
    if (made) created++; else skipped++;
  }
  await audit(q, { actorKind: actorUserId ? 'user' : 'system', actorUserId: actorUserId ?? null, action: 'card_create', targetType: 'daily_run', targetId: date, outcome: 'info', details: { triggeredBy, created, skipped } });
  return { created, skipped, clientIds: clients, date };
}

export async function listDailyRuns(date: string, clientIds: string[] | null): Promise<DailyRun[]> {
  const q = db();
  const rows = await q`select d.*, cl.name as client_name, c.status as ticket_status from app.daily_run d join app.client_roster cl on cl.client_id = d.client_id
                       left join app.card c on c.id = d.ticket_card_id where d.run_date = ${date} ${clientIds ? q`and d.client_id = any(${clientIds}::uuid[])` : q``} order by cl.ordinal`;
  return rows.map((r: Row) => ({
    id: r.id, clientId: r.client_id, clientName: r.client_name, runDate: typeof r.run_date === 'string' ? r.run_date : isoReq(r.run_date).slice(0, 10),
    triggeredBy: r.triggered_by, ticketCardId: r.ticket_card_id ?? null, ticketStatus: r.ticket_status ?? null,
  }));
}
