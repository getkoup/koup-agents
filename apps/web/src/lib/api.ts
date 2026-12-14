import type {
  Agent, AgentId, AccessGroup, AccessLevel, AccessMatrixRow, Approval, ApprovalPower, AuditEntry, Card, CardDetail, ChatTask, CardKind,
  ChangeRequest, ChangeStatus, Client, ClientGroupMessage, Conversation, DailyRun, DailyRunSettings, ErrorCode, HardLimits, Health, KillSwitch,
  Lane, Message, SessionInfo, Settings, User, UserRole, Uuid, WatchdogCheck, ApprovalStatus,
  ApproveLearningRequest, DeclineLearningRequest, KnowledgeHistoryResponse, KnowledgeListQuery, KnowledgeListResponse, LearningDecisionResponse,
  LearningListQuery, LearningListResponse, PreviewRuleRequest, PreviewRuleResponse, PromptHistoryResponse, PromptsListResponse, RestoreKnowledgeRequest,
  RestorePromptRequest, RestorePromptResponse, InheritRuleRequest, RestoreRuleRequest, RetireKnowledgeRequest, RetireRuleRequest, RuleHistoryResponse, RulesListQuery,
  RulesListResponse, PromptTestResult, TestPromptRequest, TestPromptStarted, SaveKnowledgeRequest, SaveKnowledgeResponse, SavePromptRequest, SavePromptResponse, SaveRuleRequest, SaveRuleResponse, DelegatedAnswer,
} from '@koup-agents/contracts';

/** Empty = same-origin /api (served by our proxy or mock). Set NEXT_PUBLIC_RUNTIME_URL to call the runtime directly. */
export const API_BASE = (process.env.NEXT_PUBLIC_RUNTIME_URL ?? '').replace(/\/$/, '');

export class ApiRequestError extends Error {
  /** The parsed JSON error body, kept for responses that carry more than a message (a 409 StaleConflict, prompt lint issues). */
  public body: unknown = null;
  constructor(public status: number, public code: ErrorCode | 'network', message: string, options?: ErrorOptions & { body?: unknown }) {
    super(message, options);
    if (options?.body !== undefined) this.body = options.body;
    this.name = 'ApiRequestError';
  }
}

type Query = Record<string, string | number | boolean | null | undefined>;

export function apiUrl(path: string, query?: Query): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return `${API_BASE}/api${path}${s ? `?${s}` : ''}`;
}

export async function request<T>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
  let res: Response;
  let text: string;
  // Bound the initial page reads, including time queued for a browser connection.
  // Never abort a write or a live event feed on this deadline.
  const deadline = method === 'GET' ? AbortSignal.timeout(20_000) : undefined;
  try {
    res = await fetch(apiUrl(path, opts.query), {
      method,
      signal: deadline,
      credentials: 'include',
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    });
    text = await res.text();
  } catch (cause) {
    const message = deadline?.aborted ? 'Loading took too long. Try again or close any older Koup tabs.'
      : 'Cannot reach the runtime. Is it running on 127.0.0.1:4410?';
    throw new ApiRequestError(0, 'network', message, { cause });
  }
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  if (!res.ok) {
    const e = (json as { error?: { code?: ErrorCode; message?: string } } | null)?.error;
    const fallback: ErrorCode = res.status === 401 ? 'unauthenticated' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found'
      : res.status === 409 ? 'conflict' : res.status === 423 ? 'kill_switch' : res.status === 400 ? 'invalid' : 'internal';
    throw new ApiRequestError(res.status, e?.code ?? fallback, e?.message ?? (res.status >= 500 ? 'The runtime returned an error.' : `Request failed (${res.status}).`), { body: json });
  }
  return json as T;
}

const get = <T>(path: string, query?: Query) => request<T>('GET', path, { query });
const post = <T>(path: string, body?: unknown) => request<T>('POST', path, { body: body ?? {} });
const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, { body });
const put = <T>(path: string, body: unknown) => request<T>('PUT', path, { body });
const del = <T>(path: string) => request<T>('DELETE', path);

export type ApprovalWithChange = Approval & { changeRequest: ChangeRequest };
export type AccessPut = {
  expectedVersion?: string; agentLevels?: Record<AccessGroup, AccessLevel>; clientOrdinals: number[];
  role?: UserRole; approvalPower?: ApprovalPower; canAdmin?: boolean; active?: boolean;
};
export type SendResult = { userMessage: Message; cardId: Uuid } | { userMessage: Message; assistantMessage: Message; cardId: null };

export const api = {
  health: () => get<Health>('/health'),
  signInUsers: () => get<{ users: User[] }>('/users/sign-in'),
  signIn: (userId: Uuid) => post<SessionInfo>('/session', { userId }),
  session: () => get<SessionInfo>('/session'),
  signOut: () => del<{ ok: true }>('/session'),

  agents: () => get<{ agents: Agent[] }>('/agents'),
  clients: () => get<{ clients: Client[] }>('/clients'),
  patchClient: (id: Uuid, serviceAreaCities: string[]) => patch<Client>(`/clients/${id}`, { serviceAreaCities }),

  conversations: (q?: { limit?: number; before?: string }) => get<{ conversations: Conversation[] }>('/conversations', q),
  createConversation: (b: { title?: string; pinnedAgentId?: AgentId }) => post<Conversation>('/conversations', b),
  conversation: (id: Uuid) => get<{ conversation: Conversation; tasks: ChatTask[]; messages: Message[]; lastSeq: number; activeRunId: Uuid | null }>(`/conversations/${id}`),
  patchConversation: (id: Uuid, b: { title?: string; pinnedAgentId?: AgentId | null; archived?: boolean }) => patch<Conversation>(`/conversations/${id}`, b),
  sendMessage: (id: Uuid, b: { content: string; agentId?: AgentId; clientId?: Uuid; repeatFromClientId?: Uuid; correctionOf?: Uuid; artifactSourceId?: Uuid }) => post<SendResult>(`/conversations/${id}/messages`, b),
  chatTasks: (id: Uuid) => get<{ tasks: ChatTask[] }>(`/conversations/${id}/tasks`),
  retryQuestion: (id: Uuid, cardId: Uuid, runId: Uuid) => post<{ cardId: Uuid }>(`/conversations/${id}/retry`, { cardId, runId }),
  unqueue: (id: Uuid, cardId: Uuid) => post<{ ok: true }>(`/conversations/${id}/unqueue`, { cardId }),
  cancelConversation: (id: Uuid) => post<{ ok: true }>(`/conversations/${id}/cancel`),
  /** The full answer of a delegated specialist card in this chat; the tool event keeps only 500 characters. */
  delegatedAnswer: (id: Uuid, cardId: Uuid) => get<DelegatedAnswer>(`/conversations/${id}/delegations/${cardId}/answer`),

  cards: (q?: { mine?: number; live?: number; lane?: Lane; clientId?: Uuid; kind?: CardKind; agentId?: AgentId; limit?: number }) => get<{ cards: Card[] }>('/cards', q),
  card: (id: Uuid) => get<CardDetail>(`/cards/${id}`),
  completeCard: (id: Uuid, b: { note: string; assets?: { label: string; url: string }[]; handoffTo?: AgentId }) => post<Card>(`/cards/${id}/complete`, b),
  runNow: (id: Uuid) => post<Card>(`/cards/${id}/run-now`),
  followUpOutcome: (id: Uuid, b: { verdict: 'helped' | 'not_helping' | 'inconclusive_no_data'; evidence: string }) => post<Card>(`/cards/${id}/follow-up-outcome`, b),
  cancelCard: (id: Uuid) => post<Card>(`/cards/${id}/cancel`),

  changeRequests: (q?: { status?: ChangeStatus; clientId?: Uuid; limit?: number }) => get<{ changeRequests: ChangeRequest[] }>('/change-requests', q),
  changeRequest: (id: Uuid) => get<{ changeRequest: ChangeRequest; watchdog: WatchdogCheck[] }>(`/change-requests/${id}`),
  approvals: (q?: { status?: ApprovalStatus }) => get<{ approvals: ApprovalWithChange[] }>('/approvals', q),
  approve: (id: Uuid, note?: string) => post<Approval>(`/approvals/${id}/approve`, note ? { note } : {}),
  reject: (id: Uuid, note: string) => post<Approval>(`/approvals/${id}/reject`, { note }),

  clientGroups: () => get<{ groups: { client: Client; lastMessage: ClientGroupMessage | null }[] }>('/client-groups'),
  clientGroupMessages: (clientId: Uuid, limit = 100) => get<{ messages: ClientGroupMessage[] }>(`/client-groups/${clientId}/messages`, { limit }),
  postClientGroup: (clientId: Uuid, b: { body: string; as: 'client' | 'staff' }) => post<ClientGroupMessage>(`/client-groups/${clientId}/messages`, b),

  settings: () => get<Settings>('/settings'),
  patchLimits: (b: Partial<HardLimits>) => patch<Settings>('/settings/limits', b),
  patchDailyRun: (b: { clientLimit?: number; clientIds?: Uuid[] | null }) => patch<Settings>('/settings/daily-run', b),
  killSwitch: (b: { enabled: boolean; reason?: string }) => post<KillSwitch>('/settings/kill-switch', b),
  access: () => get<{ rows: AccessMatrixRow[]; adminCanAssign?: boolean }>('/access'),
  putAccess: (userId: Uuid, b: AccessPut) => put<AccessMatrixRow>(`/access/users/${userId}`, b),
  createUser: (b: { handle: string; displayName: string; role: UserRole }) => post<User>('/users', b),
  dailyRuns: (date?: string) => get<{ dailyRuns: DailyRun[] }>('/daily-runs', { date }),
  startDailyRuns: (clientIds?: Uuid[]) => post<{ dailyRuns: DailyRun[] }>('/daily-runs', clientIds ? { clientIds } : {}),
  audit: (q?: { limit?: number; before?: number }) => get<{ entries: AuditEntry[] }>('/audit', q),

  // Mira intelligence (build plan 3.6; request bodies snake_case, responses camelCase). Keys and bodies travel in POST bodies;
  // only ids, rule keys and prompt targets appear in paths. Every write sends the version it was based on and may return a 409 StaleConflict.
  prompts: () => get<PromptsListResponse>('/prompts'),
  promptHistory: (target: string) => get<PromptHistoryResponse>(`/prompts/${encodeURIComponent(target)}/history`),
  savePrompt: (target: string, b: SavePromptRequest) => post<SavePromptResponse>(`/prompts/${encodeURIComponent(target)}`, b),
  restorePrompt: (target: string, b: RestorePromptRequest) => post<RestorePromptResponse>(`/prompts/${encodeURIComponent(target)}/restore`, b),
  testPrompt: (target: string, b: TestPromptRequest) => post<TestPromptStarted>(`/prompts/${encodeURIComponent(target)}/test`, b),
  promptTest: (id: string) => get<PromptTestResult>(`/prompts/tests/${encodeURIComponent(id)}`),

  knowledge: (q: KnowledgeListQuery = {}) => get<KnowledgeListResponse>('/knowledge', { client_id: q.client_id, q: q.q }),
  knowledgeHistory: (id: Uuid) => get<KnowledgeHistoryResponse>(`/knowledge/${encodeURIComponent(id)}/history`),
  saveKnowledge: (b: SaveKnowledgeRequest) => post<SaveKnowledgeResponse>('/knowledge', b),
  retireKnowledge: (id: Uuid, b: RetireKnowledgeRequest = {}) => post<SaveKnowledgeResponse>(`/knowledge/${encodeURIComponent(id)}/retire`, b),
  restoreKnowledge: (id: Uuid, b: RestoreKnowledgeRequest) => post<SaveKnowledgeResponse>(`/knowledge/${encodeURIComponent(id)}/restore`, b),

  rules: (q: RulesListQuery = {}) => get<RulesListResponse>('/rules', { client_id: q.client_id }),
  ruleHistory: (key: string, clientId: Uuid | null) => get<RuleHistoryResponse>(`/rules/${encodeURIComponent(key)}/history`, { client_id: clientId }),
  saveRule: (b: SaveRuleRequest) => post<SaveRuleResponse>('/rules', b),
  retireRule: (key: string, b: RetireRuleRequest) => post<SaveRuleResponse>(`/rules/${encodeURIComponent(key)}/retire`, b),
  /** "Use the agency default again": drop a client's override so the agency rule applies. */
  inheritRule: (key: string, b: InheritRuleRequest) => post<SaveRuleResponse>(`/rules/${encodeURIComponent(key)}/inherit`, b),
  restoreRule: (key: string, b: RestoreRuleRequest) => post<SaveRuleResponse>(`/rules/${encodeURIComponent(key)}/restore`, b),
  previewRule: (b: PreviewRuleRequest) => post<PreviewRuleResponse>('/rules/preview', b),

  learning: (q: LearningListQuery = {}) => get<LearningListResponse>('/learning', { status: q.status }),
  approveLearning: (id: Uuid, b: ApproveLearningRequest = {}) => post<LearningDecisionResponse>(`/learning/${encodeURIComponent(id)}/approve`, b),
  declineLearning: (id: Uuid, b: DeclineLearningRequest = {}) => post<LearningDecisionResponse>(`/learning/${encodeURIComponent(id)}/decline`, b),
  undoLearning: (id: Uuid) => post<LearningDecisionResponse>(`/learning/${encodeURIComponent(id)}/undo`),
};

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}
export function isAuthError(e: unknown): boolean { return e instanceof ApiRequestError && e.status === 401; }
export function isForbidden(e: unknown): boolean { return e instanceof ApiRequestError && e.status === 403; }

/** The 409 body for a stale base_version (contract StaleConflict), or null for any other error. */
export function staleConflict(e: unknown): { message: string; currentVersion: number | null; diff?: string } | null {
  if (!(e instanceof ApiRequestError) || e.status !== 409) return null;
  const b = (e.body ?? {}) as { currentVersion?: unknown; diff?: unknown };
  return {
    message: e.message,
    currentVersion: typeof b.currentVersion === 'number' ? b.currentVersion : null,
    ...(typeof b.diff === 'string' && b.diff ? { diff: b.diff } : {}),
  };
}

/** Blocking prompt lint issues from a rejected save or restore (contract PromptLintRejection: `{ error, lint: PromptLintIssue[] }`). */
export function lintIssues(e: unknown): { rule: string; message: string; excerpt?: string }[] {
  if (!(e instanceof ApiRequestError)) return [];
  const raw = (e.body as { lint?: unknown } | null)?.lint;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((i: unknown) => {
    const x = i as { rule?: unknown; message?: unknown; excerpt?: unknown };
    return typeof x?.message === 'string'
      ? [{ rule: typeof x.rule === 'string' ? x.rule : 'lint', message: x.message, ...(typeof x.excerpt === 'string' ? { excerpt: x.excerpt } : {}) }]
      : [];
  });
}
