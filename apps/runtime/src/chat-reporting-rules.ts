import {
  effectiveReportingRule, type EffectiveReportingRule, type ReportingRuleHead,
} from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { reportingRuleSchema } from './reporting-rules.ts';
import { isUuid, type Row } from './util.ts';

const AGENTS = new Set(['mother', 'account_analyst']);
const NONE: ReportingRuleHead = { version: 0, rule: null };

// The conversation has a single session per agent. Its revision must stay
// consistent across chat, artifacts and assignments. Only ordinary asks may
// receive the choices themselves, including through a permitted handoff.
export interface ReportingSession {
  fingerprint: string;
  guidance?: EffectiveReportingRule;
}

function head(version: number, rule: unknown): ReportingRuleHead {
  if (version === 0) return NONE;
  return { version, rule: rule === null ? null : reportingRuleSchema.parse(rule) };
}

export async function reportingSession(q: Q, card: Row, artifact: boolean): Promise<ReportingSession | undefined> {
  if (!AGENTS.has(card.agent_id) || !card.conversation_id || !isUuid(card.id)) return;
  const question = card.kind === 'question' && card.origin === 'user' && card.interactive === true;
  const handoff = card.kind === 'handoff' && card.origin === 'handoff' && card.interactive === false;
  if (!question && !handoff) return;
  const ask = !artifact && (card.input?.intent ?? 'ask') === 'ask';
  // Only an explicit selection preserved all the way from the user's
  // question may use the client revision. A later choice by Mira cannot.
  const [row] = await q<{
    eligible: boolean; agency_version: number; client_version: number; overridden: boolean;
    agency: unknown; client: unknown;
  }[]>`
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
        then root.client_id end as client_id,
        ${ask} and not exists(select from route r where (r.card).input ? 'artifact'
          or coalesce((r.card).input->>'intent','ask')<>'ask') as eligible
      from app.card c join app.card root on root.id=coalesce(c.root_card_id,c.id)
      join app.app_user u on u.id=c.acting_user_id
      where c.id=${card.id} and c.acting_user_id=${card.acting_user_id} and c.conversation_id=${card.conversation_id}
        and c.agent_id=${card.agent_id} and u.active and u.role<>'system'
        and root.conversation_id=c.conversation_id and root.acting_user_id=c.acting_user_id
        and root.parent_card_id is null and root.root_card_id is null
        and root.kind='question' and root.origin='user' and root.interactive
        and root.daily_run_id is null and root.change_request_id is null
        and root.created_by_user_id=root.acting_user_id
        and not (root.input ?| array['source_card_id','routed_from'])
        and coalesce(root.input->>'intent','ask')='ask'
        and app_private.conversation_visible(c.acting_user_id,c.conversation_id)
        -- Require the whole authorized route, including level two for
        -- assignments and the sender's transfer permission at every step.
        and exists(select from chain where chain.id=root.id)
        and not exists(select from route r where (r.card).conversation_id is distinct from c.conversation_id
          or (r.card).acting_user_id<>c.acting_user_id or (r.card).root_card_id is distinct from
            case when (r.card).id=root.id then null else root.id end
          or (coalesce((r.card).input->>'intent','ask')<>'ask' and not
            ((r.card).kind='question' and (r.card).parent_card_id=root.id and (r.card).input->>'intent'='assign'))
          or (r.card).kind not in ('question','handoff') or not app_private.card_access_ok(r.card)
          or ((r.card).id<>root.id and not app_private.tool_allowed(c.acting_user_id,r.sender,
            case when (r.card).kind='question' then 'route_to_agent' else 'handoff' end)))
    )
    select t.eligible, coalesce(a.version,0) as agency_version, coalesce(c.version,0) as client_version,
      c.rule is not null as overridden,
      case when t.eligible then a.rule end as agency, case when t.eligible then c.rule end as client
    from target t
    left join lateral (select version, rule from app.reporting_rule_revision
      where client_id is null order by version desc limit 1) a on true
    left join lateral (select version, rule from app.reporting_rule_revision
      where client_id=t.client_id and exists(select from app.user_client_access m
        where m.user_id=${card.acting_user_id} and m.client_id=t.client_id)
      order by version desc limit 1) c on true`;
  // An inaccessible route must never fall through to a pre-feature session.
  if (!row) throw new Error('Cannot verify reporting session access');

  // Keep the original key until the first publication. A reset is a new
  // revision even when it returns to neutral or inherits the same agency rule.
  const { agency_version: agency, client_version: client } = row;
  if (![agency, client].every(v => Number.isInteger(v) && v >= 0)) throw new Error('Invalid reporting rule version');
  const fingerprint = row.overridden ? `:reporting:client:${client}`
    : (agency ? `:reporting:agency:${agency}` : '') + (client ? `:reset:${client}` : '');
  if (!row.eligible) return { fingerprint };
  return { fingerprint, guidance: effectiveReportingRule(head(agency, row.agency), head(client, row.client)) };
}
