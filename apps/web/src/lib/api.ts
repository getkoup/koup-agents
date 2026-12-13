import type {
  Agent, AgentId, AccessGroup, AccessLevel, AccessMatrixRow, Approval, ApprovalPower, AuditEntry, Card, CardDetail, ChatTask, CardKind,
  ChangeRequest, ChangeStatus, Client, ClientGroupMessage, Conversation, DailyRun, DailyRunSettings, ErrorCode, HardLimits, Health, KillSwitch,
  Lane, Message, ReportingRuleApproval, ReportingRuleDraft, ReportingRuleHistory, ReportingRulePreview, SessionInfo, Settings, User, UserRole, Uuid, WatchdogCheck, ApprovalStatus,
  WorkflowApproval, WorkflowDraft, WorkflowHistory, WorkflowList, WorkflowPreview, WorkflowSelection,
  CalculationApproval, CalculationDecline, CalculationDraft, CalculationHistory, CalculationList, CalculationPreview, CalculationSelection, CalculationSuggestion,
} from '@koup-agents/contracts';

/** Empty = same-origin /api (served by our proxy or mock). Set NEXT_PUBLIC_RUNTIME_URL to call the runtime directly. */
export const API_BASE = (process.env.NEXT_PUBLIC_RUNTIME_URL ?? '').replace(/\/$/, '');

export class ApiRequestError extends Error {
  constructor(public status: number, public code: ErrorCode | 'network', message: string, options?: ErrorOptions) {
    super(message, options);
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
    throw new ApiRequestError(res.status, e?.code ?? fallback, e?.message ?? (res.status >= 500 ? 'The runtime returned an error.' : `Request failed (${res.status}).`));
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

  // Owner reporting defaults. Send only structured choices, never teaching text or chat history.
  reportingRules: (expectedUserId: Uuid, scope: 'agency' | Uuid) => get<ReportingRuleHistory>('/reporting-rules', { expectedUserId, scope }),
  previewReportingRule: (draft: ReportingRuleDraft) => post<ReportingRulePreview>('/reporting-rules/preview', draft),
  publishReportingRule: (approval: ReportingRuleApproval) => post<ReportingRuleHistory>('/reporting-rules/publish', approval),

  // Owner chat workflows. Phrases and steps travel only in POST bodies, never in URLs. Never send the chat note or examples.
  chatWorkflows: (expectedUserId: Uuid, scope: 'agency' | Uuid) => get<WorkflowList>('/chat-workflows', { expectedUserId, scope }),
  chatWorkflowHistory: (selection: WorkflowSelection) => post<WorkflowHistory>('/chat-workflows/history', selection),
  previewChatWorkflow: (draft: WorkflowDraft) => post<WorkflowPreview>('/chat-workflows/preview', draft),
  publishChatWorkflow: (approval: WorkflowApproval) => post<WorkflowHistory>('/chat-workflows/publish', approval),

  // Named calculations. Names and rules travel only in POST bodies, never in URLs. Never send the chat note.
  // Owner only, except proposeCalculation, which any active team member may use for a permitted scope.
  calculationRules: (expectedUserId: Uuid, scope: 'agency' | Uuid) => get<CalculationList>('/calculation-rules', { expectedUserId, scope }),
  calculationHistory: (selection: CalculationSelection) => post<CalculationHistory>('/calculation-rules/history', selection),
  previewCalculation: (draft: CalculationDraft) => post<CalculationPreview>('/calculation-rules/preview', draft),
  publishCalculation: (approval: CalculationApproval) => post<CalculationHistory>('/calculation-rules/publish', approval),
  proposeCalculation: (suggestion: CalculationSuggestion) => post<{ id: string }>('/calculation-rules/propose', suggestion),
  declineCalculation: (decline: CalculationDecline) => post<{ declined: true }>('/calculation-rules/decline', decline),
};

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'Something went wrong.';
}
export function isAuthError(e: unknown): boolean { return e instanceof ApiRequestError && e.status === 401; }
export function isForbidden(e: unknown): boolean { return e instanceof ApiRequestError && e.status === 403; }
