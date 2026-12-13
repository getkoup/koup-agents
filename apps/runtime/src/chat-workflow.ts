import { createHash } from 'node:crypto';
import {
  effectiveWorkflow, workflowPhrase, WORKFLOW_INSTRUCTIONS_MAX,
  type EffectiveWorkflow, type WorkflowHead,
} from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { isUuid, type Row } from './util.ts';

const AGENTS = new Set(['mother', 'account_analyst']);
const NONE: WorkflowHead = { version: 0, instructions: null };

// An Owner workflow applies to one turn whose authenticated, ordinary root
// question is exactly the published phrase. It never matches a brief, tool
// output, correction, teaching, assignment, artifact, repeat or system job.
// A matching turn runs in an isolated session that is never resumed or saved,
// so the guidance cannot reach later turns through the conversation session.
export interface WorkflowSession {
  // Binds the run and its retry key to the trigger and effective revision.
  // Contains a digest only, never the question or the instructions.
  fingerprint: string;
  guidance: EffectiveWorkflow;
}

function head(version: number, instructions: string | null): WorkflowHead {
  if (!Number.isInteger(version) || version < 0) throw new Error('Invalid workflow version');
  if (version === 0) return NONE;
  if (instructions !== null && (typeof instructions !== 'string' || !instructions.trim()
    || instructions.length > WORKFLOW_INSTRUCTIONS_MAX)) throw new Error('Invalid workflow revision');
  return { version, instructions };
}

export async function workflowSession(q: Q, card: Row, artifact: boolean): Promise<WorkflowSession | undefined> {
  if (artifact || !AGENTS.has(card.agent_id) || !card.conversation_id || !isUuid(card.id)) return;
  // Direct questions to Mira or the Analyst, and the Analyst's routed asks.
  // Handoffs carry a brief and are never a fresh question.
  if (card.kind !== 'question' || card.origin !== 'user' || card.interactive !== true) return;
  if ((card.input?.intent ?? 'ask') !== 'ask' || card.input?.artifact || card.input?.correctionOf !== undefined) return;
  // The stored cards decide. The route, sender grants, client scope and the
  // user's own message are all rechecked at every dispatch, including retries.
  const [row] = await q<{ client_id: string | null; eligible: boolean; question: string | null }[]>`
    with recursive chain as (
      select c.id, c.parent_card_id, 0 as depth from app.card c where c.id=${card.id}
      union all
      select p.id, p.parent_card_id, chain.depth+1 from chain join app.card p on p.id=chain.parent_card_id
      where chain.depth < 16
    ), route as (
      select k as card, parent.agent_id as sender from chain join app.card k on k.id=chain.id
      left join app.card parent on parent.id=k.parent_card_id
    )
    select case when cardinality(root.client_scope)=1 and root.client_scope[1]=root.client_id
        and not exists(select from route r where (r.card).client_scope is distinct from root.client_scope
          or (r.card).client_id is distinct from root.client_id and (r.card).client_id is not null)
      then root.client_id end as client_id,
      not exists(select from route r where (r.card).kind<>'question' or (r.card).origin<>'user'
        or not (r.card).interactive or coalesce((r.card).input->>'intent','ask')<>'ask'
        or (r.card).input ?| array['artifact','correctionOf','repeatOf']
        or (r.card).input->>'messageId' is distinct from root.input->>'messageId'
        or ((r.card).id<>root.id and ((r.card).agent_id<>'account_analyst'
          or (r.card).input->>'source_card_id' is distinct from (r.card).parent_card_id::text
          or (r.card).input->>'routed_from' is distinct from r.sender))) as eligible,
      m.content as question
    from app.card c join app.card root on root.id=coalesce(c.root_card_id,c.id)
    join app.app_user u on u.id=c.acting_user_id
    -- Only the user's own ordinary message, never an agent or system reply.
    left join app.message m on m.id::text=root.input->>'messageId' and m.conversation_id=root.conversation_id
      and m.author_user_id=root.acting_user_id and m.role='user' and m.agent_id is null
      and m.card_id is null and m.run_id is null and m.content=root.input->>'text'
    where c.id=${card.id} and c.acting_user_id=${card.acting_user_id} and c.conversation_id=${card.conversation_id}
      and c.agent_id=${card.agent_id} and u.active and u.role<>'system'
      and root.conversation_id=c.conversation_id and root.acting_user_id=c.acting_user_id
      and root.parent_card_id is null and root.root_card_id is null
      and root.kind='question' and root.origin='user' and root.interactive
      and root.daily_run_id is null and root.change_request_id is null
      and root.created_by_user_id=root.acting_user_id
      and not (root.input ?| array['source_card_id','routed_from'])
      and exists(select from app.card_event e where e.card_id=root.id and e.type='created'
        and e.actor_kind='user' and e.actor_id=root.acting_user_id::text)
      and app_private.conversation_visible(c.acting_user_id,c.conversation_id)
      and exists(select from chain where chain.id=root.id)
      and not exists(select from route r where (r.card).conversation_id is distinct from c.conversation_id
        or (r.card).acting_user_id<>c.acting_user_id or (r.card).root_card_id is distinct from
          case when (r.card).id=root.id then null else root.id end
        or (r.card).kind not in ('question','handoff') or not app_private.card_access_ok(r.card)
        or ((r.card).id<>root.id and not app_private.tool_allowed(c.acting_user_id,r.sender,
          case when (r.card).kind='question' then 'route_to_agent' else 'handoff' end)))`;
  // A route that is no longer authorized fails closed instead of answering
  // without the check. The reporting check rejects the same routes first.
  if (!row) throw new Error('Cannot verify workflow session access');
  if (!row.eligible || typeof row.question !== 'string') return;
  // Normalize the whole question. A longer message is never cut to fit.
  const phrase = workflowPhrase(row.question);
  if (!phrase) return;

  const [heads] = await q<{ agency_version: number; agency: string | null; client_version: number; client: string | null }[]>`
    select coalesce(a.version,0) as agency_version, a.instructions as agency,
      coalesce(c.version,0) as client_version, c.instructions as client
    from (select 1) one
    left join lateral (select version, instructions from app.chat_workflow_revision
      where client_id is null and phrase=${phrase} order by version desc limit 1) a on true
    left join lateral (select version, instructions from app.chat_workflow_revision
      where ${row.client_id}::uuid is not null and client_id=${row.client_id}::uuid and phrase=${phrase}
        and exists(select from app.user_client_access m
          where m.user_id=${card.acting_user_id} and m.client_id=${row.client_id}::uuid)
      order by version desc limit 1) c on true`;
  if (!heads) throw new Error('Cannot read chat workflows');
  const guidance = effectiveWorkflow(head(heads.agency_version, heads.agency),
    row.client_id ? head(heads.client_version, heads.client) : undefined);
  if (!guidance) return;
  // Scope, both heads and the trigger. The digest is not reversible to text
  // that matters and is never logged.
  const digest = createHash('sha256').update((row.client_id ?? 'agency') + '\0' + phrase).digest('hex').slice(0, 24);
  return {
    fingerprint: `:workflow:${guidance.source}:${heads.agency_version}:${row.client_id ? heads.client_version : 0}:${digest}`,
    guidance,
  };
}
