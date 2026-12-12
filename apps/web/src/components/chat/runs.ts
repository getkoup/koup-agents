import { matchingToolCalls, type AgentId, type Message, type StreamEvent, type Uuid } from '@koup-agents/contracts';

export interface ToolView { seq?: number; key: string; toolCallId: string | null; name: string; input: unknown; status: 'running' | 'done' | 'error' | 'interrupted'; durationMs?: number; outputPreview?: string; ambiguous?: boolean }
export interface RouteView { fromAgentId: AgentId; toAgentId: AgentId; cardId: Uuid }
export interface RunView {
  userMessageId?: Uuid; resuming?: boolean;
  runId: Uuid; cardId: Uuid; agentId: AgentId; agentName: string; model: string; seq: number;
  text: string; tools: ToolView[]; routes: RouteView[];
  status: 'running' | 'done' | 'failed' | 'interrupted'; messageId: Uuid | null; error?: string; durationMs?: number;
  tokens?: { total: number } | null;
}
export interface ChatState { messages: Message[]; runs: Record<Uuid, RunView>; order: Uuid[] }
export const emptyChat: ChatState = { messages: [], runs: {}, order: [] };

const TOOL_LABEL: Record<string, [string, string]> = {
  koup_context: ['Checking context', 'Checked context'],
  list_clients: ['Listing clients', 'Listed clients'],
  resolve_client: ['Finding the client', 'Found the client'],
  describe_data: ['Reading the data schema', 'Read the data schema'],
  query_data: ['Querying data', 'Queried data'],
  report: ['Building a report', 'Built a report'],
  read_board: ['Reading the task board', 'Read the task board'],
  get_card: ['Reading a card', 'Read a card'],
  update_my_card: ['Updating progress', 'Updated progress'],
  record_finding: ['Recording a finding', 'Recorded a finding'],
  handoff: ['Handing off', 'Handed off'],
  propose_change: ['Proposing a change', 'Proposed a change'],
  read_client_group: ['Reading the client group', 'Read the client group'],
  post_to_client_group: ['Posting to the client group', 'Posted to the client group'],
  route_to_agent: ['Routing the question', 'Routed the question'],
  check_access: ['Checking access', 'Checked access'],
  submit_review: ['Submitting a review', 'Submitted a review'],
  confirm_change: ['Confirming the change', 'Confirmed the change'],
  complete_follow_up: ['Recording the follow-up', 'Recorded the follow-up'],
  submit_creative: ['Submitting creative', 'Submitted creative'],
  submit_qc: ['Submitting QC', 'Submitted QC'],
};
export function toolLabel(name: string, running: boolean, input?: unknown): string {
  const [a, b] = TOOL_LABEL[name] ?? [`Running ${name}`, `Ran ${name}`];
  if (name === 'query_data' && input && typeof input === 'object' && 'view' in input && typeof input.view === 'string') {
    return (running ? 'Querying ' : 'Queried ') + input.view.replaceAll('_', ' ') + (running ? '…' : '');
  }
  const detail = name === 'report' && input && typeof input === 'object' && 'name' in input ? ` (${String((input as { name: unknown }).name).replace(/_/g, ' ')})` : '';
  return (running ? `${a}${detail}…` : `${b}${detail}`);
}

// Cancelled or interrupted streams don't always emit a completion for each tool.
function finishTools(run: RunView): ToolView[] {
  return run.tools.map(t => t.status === 'running' ? { ...t, status: 'interrupted' } : t);
}

export function applyEvent(state: ChatState, ev: StreamEvent, seq: number): ChatState {
  switch (ev.type) {
    case 'message.created': {
      if (state.messages.some((m) => m.id === ev.message.id)) return state;
      const messages = [...state.messages.filter(m => !(ev.message.role === 'user' && m.id.startsWith('tmp-') && m.content === ev.message.content)), ev.message].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const runs = { ...state.runs };
      if (ev.message.runId && runs[ev.message.runId]) runs[ev.message.runId] = { ...runs[ev.message.runId], messageId: ev.message.id, status: runs[ev.message.runId].status === 'running' ? 'done' : runs[ev.message.runId].status };
      return { ...state, messages, runs };
    }
    case 'run.started': {
      if (state.runs[ev.runId]) return state;
      const run: RunView = { userMessageId: ev.userMessageId, resuming: ev.resuming, runId: ev.runId, cardId: ev.cardId, agentId: ev.agentId, agentName: ev.agentName, model: ev.model, seq, text: '', tools: [], routes: [], status: 'running', messageId: null };
      return { ...state, runs: { ...state.runs, [ev.runId]: run }, order: [...state.order, ev.runId] };
    }
    case 'text.delta': return patchRun(state, ev.runId, (r) => ({ ...r, text: r.text + ev.text }));
    case 'tool.started':
      return patchRun(state, ev.runId, (r) => ({ ...r, tools: [...r.tools, { seq, key: `${ev.toolCallId ?? ev.name}:${r.tools.length}`, toolCallId: ev.toolCallId, name: ev.name, input: ev.input, status: 'running' }] }));
    case 'tool.completed':
      return patchRun(state, ev.runId, (r) => {
        const matches = matchingToolCalls(r.tools, ev.name, ev.toolCallId);
        const idx = matches.length ? r.tools.indexOf(matches[0]) : -1;
        if (idx < 0) return { ...r, tools: [...r.tools, { key: `${ev.name}:${r.tools.length}`, toolCallId: ev.toolCallId, name: ev.name, input: undefined, status: ev.isError ? 'error' : 'done', durationMs: ev.durationMs, outputPreview: ev.outputPreview }] };
        const tools = matches.length > 1
          ? r.tools.map(t => matches.includes(t) ? { ...t, ambiguous: true } : t)
          : r.tools.slice();
        const ambiguous = !!(ev.ambiguous || tools[idx].ambiguous);
        tools[idx] = { ...tools[idx], ...(ambiguous ? { ambiguous: true } : {}), status: ambiguous ? 'interrupted' : ev.isError ? 'error' : 'done', durationMs: ev.durationMs, outputPreview: ambiguous ? undefined : ev.outputPreview };
        return { ...r, tools };
      });
    case 'route': return patchRun(state, ev.runId, (r) => ({ ...r, routes: [...r.routes, { fromAgentId: ev.fromAgentId, toAgentId: ev.toAgentId, cardId: ev.cardId }] }));
    case 'run.completed': return patchRun(state, ev.runId, (r) => ({ ...r, status: 'done', tools: finishTools(r), messageId: ev.messageId ?? r.messageId, durationMs: ev.durationMs, tokens: ev.tokens }));
    case 'run.failed': return patchRun(state, ev.runId, (r) => ({ ...r, status: 'failed', tools: finishTools(r), error: ev.error }));
    default: return state;
  }
}
function patchRun(state: ChatState, runId: Uuid, f: (r: RunView) => RunView): ChatState {
  const r = state.runs[runId];
  if (!r) return state;
  return { ...state, runs: { ...state.runs, [runId]: f(r) } };
}
/** Several specialists can be active for a single question when the tab reconnects. */
export function settleReplay(state: ChatState, active: ReadonlySet<Uuid>, lastSeq: number): ChatState {
  let changed = false;
  const runs = { ...state.runs };
  for (const id of state.order) {
    const r = runs[id];
    if (r.status === 'running' && r.seq <= lastSeq && !active.has(id)) { runs[id] = { ...r, status: 'interrupted', tools: finishTools(r) }; changed = true; }
  }
  return changed ? { ...state, runs } : state;
}
export const isLive = (s: ChatState) => s.order.some((id) => s.runs[id].status === 'running');
