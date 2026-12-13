import {
  REPORTING_ORDERS, effectiveReportingRule, type EffectiveReportingRule, type ReportingRule, type ReportingRuleHead,
} from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { isUuid, type Row } from './util.ts';

const AGENTS = new Set(['mother', 'account_analyst']);
const NONE: ReportingRuleHead = { version: 0, rule: null };

// Only a real user's ask in chat, or its permitted routed question or AI
// handoff, receives reporting defaults. Scheduled, system, assigned and
// artifact work never does. This is a cheap pre-check; the database check
// below is authoritative.
export function reportingRuleEligible(card: Row, artifact: boolean): boolean {
  if (!AGENTS.has(card.agent_id) || !card.conversation_id || !isUuid(card.id) || artifact) return false;
  if ((card.input?.intent ?? 'ask') !== 'ask') return false;
  return card.kind === 'question' && card.origin === 'user' && card.interactive === true
    || card.kind === 'handoff' && card.origin === 'handoff' && card.interactive === false;
}

// Rows come from approved publications only. Anything else is a broken
// invariant and must fail the run, never fall back to a different rule.
function head(value: unknown): ReportingRuleHead {
  if (value == null) return NONE;
  const row = value as { version?: unknown; rule?: unknown };
  if (!Number.isInteger(row.version) || (row.version as number) < 1) throw new Error('Invalid reporting rule version');
  if (row.rule === null) return { version: row.version as number, rule: null };
  const r = row.rule as Partial<ReportingRule> | undefined;
  if (!r || typeof r !== 'object' || Object.keys(r).length !== 3 || !REPORTING_ORDERS.includes(r.order as never) ||
      typeof r.includeCollections !== 'boolean' || typeof r.separateDm !== 'boolean') throw new Error('Invalid reporting rule');
  return { version: row.version as number, rule: { order: r.order!, includeCollections: r.includeCollections, separateDm: r.separateDm } };
}

/**
 * Resolve the approved reporting defaults for an eligible chat card in one
 * statement. Returns undefined when the card is not eligible or the acting
 * user can no longer reach it. A failed lookup throws, so the caller never
 * runs (or resumes a session) without knowing the effective version.
 *
 * Only the root question's explicit single-client selection, carried unchanged
 * by every card on the route, can select a client's override. A roster or a
 * client chosen later by an agent (for example a name in the question) gets
 * the agency rule. Teaching text and history are never read.
 */
export async function chatReportingRule(q: Q, card: Row, artifact: boolean): Promise<EffectiveReportingRule | undefined> {
  if (!reportingRuleEligible(card, artifact)) return;
  const [row] = await q<{ client_id: string | null; agency: unknown; client: unknown }[]>`
    with recursive chain as (
      select c.id, c.parent_card_id, 0 as depth from app.card c where c.id=${card.id}
      union all
      select p.id, p.parent_card_id, chain.depth+1 from chain join app.card p on p.id=chain.parent_card_id
      where chain.depth < 16
    ), route as (
      select k as card, parent.agent_id as sender from chain join app.card k on k.id=chain.id
      left join app.card parent on parent.id=k.parent_card_id
    ), target as (
      select case when cardinality(root.client_scope)=1 and root.client_scope[1]=root.client_id
          and not exists(select from route r where (r.card).client_scope is distinct from root.client_scope
            or (r.card).client_id is distinct from root.client_id and (r.card).client_id is not null)
        then root.client_id end as client_id
      from app.card c join app.card root on root.id=coalesce(c.root_card_id,c.id)
      join app.app_user u on u.id=c.acting_user_id
      where c.id=${card.id} and c.acting_user_id=${card.acting_user_id} and c.conversation_id=${card.conversation_id}
        and c.agent_id=any(${[...AGENTS]}::text[]) and u.active and u.role<>'system'
        and root.conversation_id=c.conversation_id and root.acting_user_id=c.acting_user_id
        and root.parent_card_id is null and root.root_card_id is null
        and root.kind='question' and root.origin='user' and root.interactive
        and root.daily_run_id is null and root.change_request_id is null
        and root.created_by_user_id=root.acting_user_id
        and not (root.input ?| array['source_card_id','routed_from','artifact'])
        and app_private.conversation_visible(c.acting_user_id,c.conversation_id)
        -- The walk must reach the root. Every card on it is an ask the user can
        -- still reach, and every edge used a transfer the sender still holds.
        and exists(select from chain where chain.id=root.id)
        and not exists(select from route r where (r.card).conversation_id is distinct from c.conversation_id
          or (r.card).acting_user_id<>c.acting_user_id or (r.card).root_card_id is distinct from
            case when (r.card).id=root.id then null else root.id end
          or coalesce((r.card).input->>'intent','ask')<>'ask' or (r.card).input ? 'artifact'
          or (r.card).kind not in ('question','handoff') or not app_private.card_access_ok(r.card)
          or ((r.card).id<>root.id and not app_private.tool_allowed(c.acting_user_id,r.sender,
            case when (r.card).kind='question' then 'route_to_agent' else 'handoff' end)))
    )
    select t.client_id,
      (select jsonb_build_object('version',r.version,'rule',r.rule) from app.reporting_rule_revision r
        where r.client_id is null order by r.version desc limit 1) as agency,
      (select jsonb_build_object('version',r.version,'rule',r.rule) from app.reporting_rule_revision r
        where t.client_id is not null and r.client_id=t.client_id
          and exists(select from app.user_client_access m where m.user_id=${card.acting_user_id} and m.client_id=t.client_id)
        order by r.version desc limit 1) as client
    from target t`;
  if (!row) return;
  const agency = head(parseJson(row.agency));
  return effectiveReportingRule(agency, row.client_id ? head(parseJson(row.client)) : undefined);
}

function parseJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

/** Part of the session fingerprint. A published revision never changes. */
export const reportingFingerprint = (rule: EffectiveReportingRule) => `:reporting:${rule.source}:${rule.version}`;
