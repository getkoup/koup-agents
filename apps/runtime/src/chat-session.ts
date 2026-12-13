import type { ReportingSession } from './chat-reporting-rules.ts';
import type { WorkflowSession } from './chat-workflow.ts';
import { followupContext } from './clarification.ts';
import type { Q } from './db.ts';
import { log, type Row } from './util.ts';

// Two roster questions can have different captured scopes (for example an
// artifact and a full-roster question). A session contains prior tool results,
// so both compatible history and an in-progress checkpoint need the exact set.
export async function sessionForRun(q: Q, card: Row, configVersion: number,
  context: { preferenceVersion?: number; correctionId?: string; revise?: boolean; reporting?: ReportingSession;
    workflow?: WorkflowSession } = {}) {
  const scope = card.client_scope == null ? null : [...new Set<string>(card.client_scope)].sort();
  const [user] = await q`select display_name, role, persona_name, persona_style, persona_instructions,
    md5(concat_ws(':', access_revision,u.role,u.active,u.can_admin,u.can_kill_switch,u.approval_power,
      persona_name,persona_style,persona_instructions,
      (select string_agg(client_id::text,',' order by client_id) from app.user_client_access where user_id=u.id),
      (select string_agg(access_group::text || level::text,',' order by access_group) from app.user_agent_access where user_id=u.id),
      (select string_agg(x::text,',' order by x.agent_id) from app.specialist_access x where x.user_id=u.id),
      ${JSON.stringify([card.client_id ?? null,scope])}::text, ${configVersion}::int)) as fingerprint
    from app.app_user u cross join app.owner_options where u.id=${card.acting_user_id}`;
  if (!user) throw new Error('Run identity unavailable');
  const fingerprint = String(user.fingerprint)
    + (context.preferenceVersion ? ':preference:' + context.preferenceVersion : '')
    + (context.correctionId ? ':correction:' + context.correctionId : '')
    // A new publication, restore or inheritance change starts a fresh session.
    + (context.reporting?.fingerprint ?? '')
    // A workflow turn is bound to its trigger and effective revision.
    + (context.workflow?.fingerprint ?? '');
  // Workflow turns never resume or save a session. Registration retires
  // earlier pointers. Authorized report references still come from the chat.
  const isolated = !!context.workflow;
  const pendingKey = 'retry:' + card.id + ':' + fingerprint;
  // AI handoffs run in the background pool but still answer in this chat.
  const chatSession = !!card.conversation_id && (card.interactive || card.kind === 'handoff');
  const retry = chatSession && (card.attempts > 1 || card.last_error === 'kill_switch');
  // Optional source checks can fail independently of the local chat database.
  // Resolve them before registering a run. Never bypass a failed check by
  // resuming a session that could contain the very same report.
  let followup: Awaited<ReturnType<typeof followupContext>> | undefined;
  if (chatSession) {
    try {
      followup = context.revise ? {} : await followupContext(q,card);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      log('dispatcher','Follow-up authorization unavailable, starting with a fresh session', {
        cardId:card.id, error:error instanceof Error ? error.name : 'unknown',
        sqlState:typeof code==='string' && /^[A-Z0-9]{5}$/.test(code) ? code : undefined,
      });
    }
  }
  // A completed authorization check can also return no usable references.
  // Do not recover the same evidence from the agent's previous conversation.
  const canResume = followup && followup.recentReports?.length !== 0 && followup.repeatReports?.length !== 0;
  const [saved] = canResume && !isolated ? await q`select hermes_session_id from app.agent_session
    where conversation_id=${card.conversation_id} and agent_id=${card.agent_id}
      and access_fingerprint=${retry ? pendingKey : fingerprint}
      and app_private.conversation_visible(${card.acting_user_id},conversation_id)` : [];
  // A delivered answer must own its own successful report events. Recover
  // non-report checkpoints, but require a new authorized read for report retries.
  const [priorRead] = retry && saved ? await q`select 1 from app.run_event e
    where e.card_id=${card.id} and e.type='tool.started'
      and e.data->>'name' in ('report','booking_counts','query_data') limit 1` : [];
  const resume: string | null = priorRead ? null : saved?.hermes_session_id ?? null;
  const prior = retry && resume ? await q`select e.data->>'name' as name from app.run_event e
    where e.run_id=(select id from app.run where card_id=${card.id} and agent_id=${card.agent_id}
      and hermes_session_id=${resume} order by started_at desc,id desc limit 1)
    and e.card_id=${card.id} and e.conversation_id=${card.conversation_id}
    and e.type='tool.completed' and e.data->'isError'='false'::jsonb
    and coalesce(e.data->'ambiguous','false'::jsonb)='false'::jsonb order by e.seq desc limit 24` : [];
  const recovery = retry ? { resumed: !!resume, tools: prior.reverse().map(r => String(r.name).slice(0,64)) } : undefined;
  return { user, fingerprint, pendingKey, chatSession, followup, recovery, resume, isolated };
}
