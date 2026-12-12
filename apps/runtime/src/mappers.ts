import type { Agent, Approval, Card, CardEvent, ChangeRequest, Client, ClientGroupMessage, Conversation, Message, Run, User, WatchdogCheck, Lane } from '@koup-agents/contracts';
import type { AccessLevel, AgentId } from '@koup-agents/contracts';
import { iso, isoReq, type Row } from './util.ts';

/** Lane computed inline so the runtime does not depend on the helper function. */
export const LANE_SQL = `case
  when c.status = 'running' then 'running'
  when c.status in ('done','failed','cancelled') then 'done'
  when c.status in ('waiting_child','waiting_human') or (c.status = 'queued' and c.not_before is not null and c.not_before > now()) then 'waiting'
  else 'queued' end`;

export const CARD_COLUMNS = `c.*, cl.name as client_name, u.display_name as acting_user_name, ${LANE_SQL} as lane`;
export const CARD_FROM = `app.card c left join app.client_roster cl on cl.client_id = c.client_id join app.app_user u on u.id = c.acting_user_id`;

export function mapUser(r: Row): User {
  return { id: r.id, handle: r.handle, displayName: r.display_name, role: r.role, approvalPower: r.approval_power, canKillSwitch: r.can_kill_switch, canAdmin: r.can_admin, active: r.active };
}

export function mapClient(r: Row): Client {
  return { id: r.client_id, ordinal: Number(r.ordinal), name: r.name, currency: r.currency ?? null, serviceAreaCities: r.service_area_cities ?? [] };
}

export function mapAgent(r: Row, myLevel: AccessLevel, status: { running: number; queued: number; lastRunAt: string | null }): Agent {
  return {
    id: r.id as AgentId, name: r.name, kind: r.kind, accessGroup: r.access_group ?? null, hermesProfile: r.hermes_profile ?? null,
    model: r.model ?? null, reasoningEffort: r.reasoning_effort ?? null, maxTurns: Number(r.max_turns), enabled: r.enabled,
    description: r.description, myLevel, status,
  };
}

export function mapConversation(r: Row): Conversation {
  return { id: r.id, title: r.title, pinnedAgentId: r.pinned_agent_id ?? null, createdAt: isoReq(r.created_at), updatedAt: isoReq(r.updated_at) };
}

export function mapMessage(r: Row): Message {
  return {
    id: r.id, conversationId: r.conversation_id, role: r.role, agentId: r.agent_id ?? null, authorUserId: r.author_user_id ?? null,
    runId: r.run_id ?? null, cardId: r.card_id ?? null, content: r.content, createdAt: isoReq(r.created_at),
  };
}

export function mapCard(r: Row): Card {
  return {
    id: r.id, kind: r.kind, status: r.status, lane: r.lane as Lane, agentId: r.agent_id, clientId: r.client_id ?? null, clientName: r.client_name ?? null,
    title: r.title, input: r.input ?? {}, output: r.output ?? null, progress: r.progress ?? null, origin: r.origin,
    actingUserId: r.acting_user_id, actingUserName: r.acting_user_name ?? '', clientScope: r.client_scope ?? null,
    parentCardId: r.parent_card_id ?? null, rootCardId: r.root_card_id ?? null, conversationId: r.conversation_id ?? null,
    changeRequestId: r.change_request_id ?? null, interactive: r.interactive, notBefore: iso(r.not_before),
    leaseOwner: r.lease_owner ?? null, leaseExpiresAt: iso(r.lease_expires_at), attempts: Number(r.attempts), lastError: r.last_error ?? null,
    createdAt: isoReq(r.created_at), updatedAt: isoReq(r.updated_at), startedAt: iso(r.started_at), finishedAt: iso(r.finished_at),
  };
}

export function mapCardEvent(r: Row): CardEvent {
  return { id: Number(r.id), cardId: r.card_id, type: r.type, actorKind: r.actor_kind, actorId: r.actor_id ?? null, data: r.data ?? {}, createdAt: isoReq(r.created_at) };
}

export function mapRun(r: Row): Run {
  return {
    id: r.id, cardId: r.card_id, agentId: r.agent_id, hermesProfile: r.hermes_profile, model: r.model, reasoningEffort: r.reasoning_effort ?? null,
    status: r.status, exitCode: r.exit_code ?? null, tokens: r.tokens ?? null, durationMs: r.duration_ms ?? null, error: r.error ?? null,
    startedAt: isoReq(r.started_at), finishedAt: iso(r.finished_at),
  };
}

export function mapApproval(r: Row, canIDecide: boolean, decidedByName: string | null): Approval {
  return {
    id: r.id, changeRequestId: r.change_request_id, status: r.status, requiredPower: r.required_power, requestedAt: isoReq(r.requested_at),
    expiresAt: isoReq(r.expires_at), decidedByUserId: r.decided_by_user_id ?? null, decidedByName, decidedAt: iso(r.decided_at), note: r.note ?? null, canIDecide,
  };
}

export function mapChange(r: Row, approval: Approval | null): ChangeRequest {
  return {
    id: r.id, cardId: r.card_id, proposedByAgentId: r.proposed_by_agent_id, actingUserId: r.acting_user_id, clientId: r.client_id,
    clientName: r.client_name ?? '', origin: r.origin, steps: r.steps ?? [], rationale: r.rationale, expectedEffect: r.expected_effect,
    evaluation: r.evaluation ?? null, review: r.review ?? null, needsHuman: r.needs_human ?? null, status: r.status,
    simulatedRequests: r.simulated_requests ?? null, appliedAt: iso(r.applied_at), confirmedAt: iso(r.confirmed_at),
    watchdogUntil: iso(r.watchdog_until), createdAt: isoReq(r.created_at), approval,
  };
}

export function mapWatchdog(r: Row): WatchdogCheck {
  return { id: Number(r.id), changeRequestId: r.change_request_id, checkedAt: isoReq(r.checked_at), result: r.result, data: r.data ?? {} };
}

export function mapGroupMessage(r: Row): ClientGroupMessage {
  return { id: r.id, clientId: r.client_id, authorKind: r.author_kind, authorLabel: r.author_label, agentId: r.agent_id ?? null, body: r.body, createdAt: isoReq(r.created_at) };
}
