// Mira intelligence: shared types (build plan section 3; W1). Every workstream
// builds against these shapes. A change needs an integrator decision recorded in
// docs/intelligence/contract-changes.md.
//
// Naming: MCP tool arguments and results, and HTTP request bodies, use
// snake_case exactly as the plan's contract tables write them. HTTP response
// models use camelCase like the rest of this package.

import type { Iso, Uuid } from './index';
import type { CalculationComparison } from './calculations';

// ---- Unavailable results (3.2) -----------------------------------------------------------------------------------

export const BECAUSE_CODES = ['NOT_PERMITTED', 'NOT_FOUND', 'NOT_CONNECTED', 'NO_COVERAGE', 'OUT_OF_RANGE', 'NOT_SUPPORTED', 'PARTIAL', 'LIMIT', 'PAUSED'] as const;
/**
 * Why data is unavailable.
 * NOT_PERMITTED: the user or agent lacks a grant; say so, never work around it.
 * NOT_FOUND: client or entity not in scope.
 * NOT_CONNECTED: source (Meta, GHL, Square) not connected for the client.
 * NO_COVERAGE: connected, but no synced data for the period.
 * OUT_OF_RANGE: e.g. messages > 92 days, review > 7 days.
 * NOT_SUPPORTED: the data model has no such field.
 * PARTIAL: result returned, but part is unknown.
 * LIMIT: row or page limit; narrow the query.
 * PAUSED: kill switch.
 */
export type Because = typeof BECAUSE_CODES[number];

export interface UnavailableBecause { code: Because; message: string; fix?: string; detail?: Record<string, unknown> }
/** A data tool result that could not be produced. `error` is kept for existing callers and tests. */
export interface Unavailable {
  status: 'unavailable';
  because: UnavailableBecause;
  error?: { code: string; message: string };
}
/** One known gap in an otherwise normal (PARTIAL) result. Reports add `gaps: Gap[]` (W5). */
export interface Gap { code: Because; message: string; field?: string }

// ---- Evidence (3.1, 3.4) -----------------------------------------------------------------------------------------

/** A period a tool resolved, as stored in app.answer_evidence.period. */
export interface EvidencePeriod { from: string; to: string; timezone: string; compare?: { from: string; to: string } | string }
/** One successful data tool call behind an answer (app.answer_evidence, without ids). */
export interface Evidence { tool: string; args: Record<string, unknown>; client_id: Uuid | null; period: EvidencePeriod | null; digest: string }
export const EVIDENCE_DIGEST_MAX = 1500;

// ---- Conversation context (3.4) ----------------------------------------------------------------------------------

export interface PrefillMessage { role: 'user' | 'assistant'; content: string }
export interface ContextBudget { chars: number; turns: number }
export const DEFAULT_CONTEXT_BUDGET: ContextBudget = { chars: 24_000, turns: 16 };
export interface ContextPack { messages: PrefillMessage[]; omittedTurns: number; chars: number }
export type MessageVisibility = 'chat' | 'internal';
export const HIDDEN_ANSWER_TEXT = '[earlier answer hidden: no current access]';

/** conversation_history tool. */
export interface ConversationHistoryArgs { before_message_id?: Uuid; limit?: number; include_evidence?: boolean }
export interface ConversationTurn {
  message_id: Uuid; role: 'user' | 'assistant'; agent_id: string | null; at: Iso; text: string; evidence?: Evidence[];
}
export interface ConversationHistoryResult { turns: ConversationTurn[]; more: boolean }

// ---- Prompt assembly (3.3) ---------------------------------------------------------------------------------------

export type PromptRole = 'coordinator' | 'specialist';
export interface PromptInput {
  agent: { id: string; name: string; template_agent_id?: string | null };
  role: PromptRole;
  user: { id: string; name: string; role: string; persona: { name: string; style: string; instructions: string } };
  /** preference_revision head for the active client. */
  clientPreference?: string;
  scope: { activeClientId?: string; clients: Array<{ id: string; name: string; timezone: string }> };
  /** Tool names this run may call (from agent_level / tool_allowed). */
  tools: string[];
  /** Coordinator only: permitted specialists. */
  specialists: Array<{ id: string; name: string; purpose: string }>;
  /** Specialist runs started by ask_specialist. */
  delegated?: { fromAgentId: string; question: string };
  /** Ticket and daily flows keep their brief. */
  card: { kind: string; brief?: unknown; data?: unknown };
  now: { iso: string; timezone: string };
}
export type PromptLayerId = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';
export interface PromptLayer { id: PromptLayerId | string; version?: number; chars: number }
export interface SystemPrompt { text: string; layers: PromptLayer[] }
export const PROMPT_TOTAL_CAP = 48_000;
/**
 * The system prompt travels in one environment variable (HERMES_EPHEMERAL_SYSTEM_PROMPT), and Linux limits one
 * variable to 131,072 bytes including its name, `=` and the terminating NUL. The assembled prompt must also fit
 * this many UTF-8 bytes; the rest is margin.
 */
export const PROMPT_TOTAL_BYTES = 120_000;
export const PROMPT_LAYER_CAPS: Record<PromptLayerId, number> = { L0: 2_500, L1: 12_000, L2: 12_000, L3: 6_000, L4: 1_500, L5: 4_000, L6: 200 };
/** Owner-editable text delimiters. `<` and `>` inside them are escaped. */
export const PROMPT_DELIMITERS = ['owner_prompt', 'agent_prompt', 'business_rules', 'pinned_knowledge', 'user_preferences'] as const;
export const SHARED_PROMPT_TARGET = '_shared';

// ---- Knowledge (3.1, 3.2, 3.6) -----------------------------------------------------------------------------------

export const KNOWLEDGE_KINDS = ['definition', 'fact', 'procedure', 'glossary'] as const;
export type KnowledgeKind = typeof KNOWLEDGE_KINDS[number];
export type RevisionStatus = 'active' | 'retired';
export type Scope = 'agency' | 'client';

/** search_knowledge / get_knowledge tool entry. */
export interface KnowledgeToolEntry {
  id: Uuid; version: number; scope: Scope; client_id?: Uuid; title: string; body: string; kind: KnowledgeKind; tags: string[]; locked: boolean;
}
export interface SearchKnowledgeArgs { query: string; client_id?: Uuid; limit?: number }
export interface SearchKnowledgeResult { entries: KnowledgeToolEntry[] }
export interface GetKnowledgeArgs { id: Uuid }

/** API model of one knowledge revision (head or history row). */
export interface KnowledgeEntry {
  entryId: Uuid; version: number; clientId: Uuid | null; title: string; body: string; tags: string[]; kind: KnowledgeKind;
  status: RevisionStatus; locked: boolean; origin: string; restoredVersion: number | null; authorId: Uuid | null; createdAt: Iso;
}

// ---- Business rules (3.1, 3.2, 3.6) ------------------------------------------------------------------------------

export const RULE_KINDS = ['answer', 'workflow', 'calculation'] as const;
export type RuleKind = typeof RULE_KINDS[number];
/**
 * 'inherited' (client rows only): the client dropped its override and the
 * agency row applies again. 'retired' on a client row means "off for this client".
 */
export type RuleStatus = RevisionStatus | 'inherited';

/** list_rules tool entry. */
export interface RuleToolEntry {
  key: string; kind: RuleKind; scope: Scope; client_id?: Uuid; version: number; title: string; applies_when: string;
  instruction?: string; params?: Record<string, unknown>;
}
export interface ListRulesArgs { client_id?: Uuid; kind?: RuleKind }
export interface ListRulesResult { rules: RuleToolEntry[] }

/** API model of one rule revision. */
export interface BusinessRule {
  ruleKey: string; clientId: Uuid | null; version: number; kind: RuleKind; title: string; appliesWhen: string;
  instruction: string | null; params: Record<string, unknown> | null; agents: string[]; status: RuleStatus;
  restoredVersion: number | null; sourceProposalId: Uuid | null; migratedFrom: Record<string, unknown> | null;
  authorId: Uuid | null; createdAt: Iso;
}

// ---- Delegation (3.5) --------------------------------------------------------------------------------------------

export interface AskSpecialistArgs { agent_id: string; client_id?: Uuid; question: string; wait_seconds?: number }
export interface AskSpecialistAnswered { status: 'answered'; agent_id: string; card_id: Uuid; answer: string; evidence: Evidence[]; gaps: Gap[] }
export interface AskSpecialistPending { status: 'pending'; card_id: Uuid; message: string }
export type AskSpecialistResult = AskSpecialistAnswered | AskSpecialistPending | Unavailable;
export const ASK_SPECIALIST_DEFAULT_WAIT = 240;
/**
 * GET /api/conversations/:id/delegations/:cardId/answer: the full answer of a delegated specialist card, for the
 * person who asked. Tool events keep only 500 characters. 404 when the card is not theirs or no longer allowed.
 */
export interface DelegatedAnswer { cardId: Uuid; agentId: string; answer: string }
export const ASK_SPECIALIST_PENDING_MESSAGE = 'The Analyst is still working; their answer will appear in this chat when ready.';

// ---- Learning (3.2, 3.6) -----------------------------------------------------------------------------------------

export const LEARNING_TARGETS = ['prompt', 'knowledge', 'rule'] as const;
export type LearningTarget = typeof LEARNING_TARGETS[number];
export const LEARNING_ACTIONS = ['create', 'update', 'retire'] as const;
export type LearningAction = typeof LEARNING_ACTIONS[number];
export type LearningStatus = 'pending' | 'approved' | 'declined' | 'stale' | 'undone';

export interface PromptLearningPayload {
  target: string;
  body_patch: { find?: string; replace: string } | { append: string };
}
export type KnowledgeLearningPayload = { title: string; body: string; kind: KnowledgeKind; tags?: string[] } | Record<string, never>;
export interface RuleLearningPayload {
  kind: RuleKind; title: string; applies_when: string; instruction?: string; params?: Record<string, unknown>; agents?: string[];
}
export type LearningPayload = PromptLearningPayload | KnowledgeLearningPayload | RuleLearningPayload;

export interface ProposeLearningArgs {
  target: LearningTarget; action: LearningAction; key?: string; client_id?: Uuid; payload: Record<string, unknown>; reason: string;
}
export type ProposeLearningResult = { status: 'proposed'; proposal_id: Uuid; summary: string } | Unavailable;

/** Where an approved proposal was written. */
export interface AppliedRevision { table: 'prompt_revision' | 'knowledge_revision' | 'business_rule_revision'; key: string; client_id: Uuid | null; version: number }

/** API model of app.learning_proposal. */
export interface LearningProposal {
  id: Uuid; target: LearningTarget; action: LearningAction; targetKey: string | null; clientId: Uuid | null; baseVersion: number | null;
  payload: Record<string, unknown>; reason: string; conversationId: Uuid | null; sourceMessageId: Uuid | null;
  proposedByAgentId: string; proposedForUserId: Uuid; status: LearningStatus; decidedBy: Uuid | null; decidedAt: Iso | null;
  /** The decider's reason for a decline, when they gave one. */
  declineNote: string | null;
  applied: AppliedRevision | null; undoneBy: Uuid | null; undoneAt: Iso | null; createdAt: Iso;
}

// ---- Prompts (API models) ----------------------------------------------------------------------------------------

export interface PromptRevision {
  target: string; version: number; body: string; restoredVersion: number | null; sourceProposalId: Uuid | null;
  note: string | null; authorId: Uuid | null; createdAt: Iso;
}
export interface PromptLintIssue { rule: string; message: string; excerpt?: string }

// ---- HTTP API (3.6). All POST routes require Owner unless noted. -------------------------------------------------

/** 409 body for a stale base_version (prompts, knowledge, rules, learning approve and undo). */
export interface StaleConflict { error: { code: 'conflict'; message: string }; currentVersion: number | null; diff?: string }
/** 400 body when a prompt save or restore is blocked by lint: every blocking issue, so the editor can list them. */
export interface PromptLintRejection { error: { code: 'invalid'; message: string }; lint: PromptLintIssue[] }

// Prompts
/** GET /api/prompts */
export interface PromptsListResponse { prompts: Array<{ target: string; label: string; head: PromptRevision | null; fallbackTarget?: string }> }
/** GET /api/prompts/:target/history */
export interface PromptHistoryResponse { target: string; revisions: PromptRevision[] }
/** POST /api/prompts/:target */
export interface SavePromptRequest { body: string; base_version: number | null; note?: string }
export interface SavePromptResponse { revision: PromptRevision; lint: PromptLintIssue[] }
/** POST /api/prompts/:target/restore */
export interface RestorePromptRequest { version: number }
export type RestorePromptResponse = SavePromptResponse;
/**
 * POST /api/prompts/:target/test: try a draft for one run before saving it. The draft is linted like a save (a
 * blocked draft is a 400 PromptLintRejection and nothing runs). One ordinary run uses it in place of the saved layer,
 * under the Owner's own grants. Nothing is saved as a version, and the run belongs to no conversation. `agent_id` picks
 * the agent for a shared-prompt test (Mira by default); an agent prompt is always tested on that agent.
 */
export interface TestPromptRequest { body: string; question: string; client_id?: Uuid | null; agent_id?: string }
export interface TestPromptStarted { testId: Uuid; agentId: string }
/** GET /api/prompts/tests/:id. Poll until the status is no longer `running`. */
export interface PromptTestResult {
  testId: Uuid; agentId: string; status: 'running' | 'done' | 'failed'; answer: string | null; error: string | null;
}

// Knowledge
/** GET /api/knowledge?client_id&q */
export interface KnowledgeListQuery { client_id?: Uuid; q?: string }
export interface KnowledgeListResponse { entries: KnowledgeEntry[] }
/** GET /api/knowledge/:id/history (history view for restore). */
export interface KnowledgeHistoryResponse { entryId: Uuid; revisions: KnowledgeEntry[] }
/** POST /api/knowledge (create without entry_id, update with entry_id and base_version). */
export interface SaveKnowledgeRequest { entry_id?: Uuid; base_version?: number; client_id?: Uuid | null; title: string; body: string; kind: KnowledgeKind; tags: string[] }
export interface SaveKnowledgeResponse { entry: KnowledgeEntry }
/** POST /api/knowledge/:id/retire */
export interface RetireKnowledgeRequest { base_version?: number }
/** POST /api/knowledge/:id/restore */
export interface RestoreKnowledgeRequest { version: number }

// Rules
/** GET /api/rules?client_id */
export interface RulesListQuery { client_id?: Uuid }
export interface RulesListResponse { rules: Array<BusinessRule & { effective: boolean; overriddenBy?: Uuid }> }
/** GET /api/rules/:key/history?client_id */
export interface RuleHistoryResponse { ruleKey: string; clientId: Uuid | null; revisions: BusinessRule[] }
/** POST /api/rules */
export interface SaveRuleRequest {
  rule_key: string; client_id?: Uuid | null; base_version?: number; kind: RuleKind; title: string; applies_when: string;
  instruction?: string; params?: Record<string, unknown>; agents?: string[];
}
export interface SaveRuleResponse { rule: BusinessRule }
/** POST /api/rules/:key/retire */
export interface RetireRuleRequest { client_id?: Uuid | null; base_version?: number }
/**
 * POST /api/rules/:key/inherit: drop a client's override (active or switched
 * off) so the agency rule applies again. Integration addition (gap 7).
 */
export interface InheritRuleRequest { client_id: Uuid; base_version?: number }
/** POST /api/rules/:key/restore */
export interface RestoreRuleRequest { client_id?: Uuid | null; version: number }
/**
 * POST /api/rules/preview (calculation only, Owner). Evaluates the fixed synthetic ledger only: no client data is read.
 * With rule_key, `before` is the definition in force for client_id today; without it, an illustrative unfiltered
 * baseline. from and to are echoed back for the reviewer.
 */
export interface PreviewRuleRequest { client_id: Uuid; params: Record<string, unknown>; from: string; to: string; rule_key?: string }
export type RulePreview = CalculationComparison & { from: string; to: string };
export interface PreviewRuleResponse { preview: RulePreview }

// Learning
/** GET /api/learning?status */
export interface LearningListQuery { status?: LearningStatus }
export interface LearningListResponse { proposals: LearningProposal[] }
/** POST /api/learning/:id/approve */
export interface ApproveLearningRequest { edited_payload?: Record<string, unknown> }
export interface LearningDecisionResponse { proposal: LearningProposal }
/** POST /api/learning/:id/decline */
export interface DeclineLearningRequest { note?: string }
/** POST /api/learning/:id/undo has no body and returns LearningDecisionResponse. */

// ---- Tool names --------------------------------------------------------------------------------------------------

/** New MCP tools (3.2) and the workstream that owns each handler. */
export const INTELLIGENCE_TOOL_OWNERS = {
  conversation_history: 'W2',
  ask_specialist: 'W3',
  search_knowledge: 'W5',
  get_knowledge: 'W5',
  list_rules: 'W5',
  propose_learning: 'W6',
} as const;
export type IntelligenceTool = keyof typeof INTELLIGENCE_TOOL_OWNERS;
export const INTELLIGENCE_TOOLS = Object.keys(INTELLIGENCE_TOOL_OWNERS) as IntelligenceTool[];
