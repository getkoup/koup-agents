import { artifactIntent, matchingToolCalls, type AgentId, type Message, type StreamEvent, type Uuid } from '@koup-agents/contracts';

export interface ToolView { reportPeriod?: {from:string;to:string}; seq?: number; key: string; toolCallId: string | null; name: string; input: unknown; status: 'running' | 'done' | 'error' | 'interrupted'; durationMs?: number; outputPreview?: string; ambiguous?: boolean }
export interface RouteView { fromAgentId: AgentId; toAgentId: AgentId; cardId: Uuid }
export interface RunView {
  userMessageId?: Uuid; resuming?: boolean;
  lastTextSeq?: number; delivery?: { id: Uuid; seq: number }; directMessageId?: Uuid;
  runId: Uuid; cardId: Uuid; agentId: AgentId; agentName: string; model: string; seq: number;
  text: string; tools: ToolView[]; routes: RouteView[];
  status: 'running' | 'done' | 'failed' | 'interrupted'; messageId: Uuid | null; error?: string; durationMs?: number;
  tokens?: { total: number } | null;
}
export interface ChatState { messages: Message[]; runs: Record<Uuid, RunView>; order: Uuid[] }
export const emptyChat: ChatState = { messages: [], runs: {}, order: [] };

export function bookingSourceLabel(run?: RunView) {
  if (run?.status === 'done' && run.tools.some(t =>
    t.name === 'booking_counts' && t.status === 'done' && !t.ambiguous && t.reportPeriod)) {
    return 'Read GHL booking data';
  }
}

// A delivered message alone can mark a run done. Only describe a complete,
// tool-free turn, never a routed specialist or another attempt at the question.
export function directAnswerLabel(chat: ChatState, run: RunView) {
  if (!run.directMessageId || run.messageId !== run.directMessageId || !run.userMessageId ||
      run.status !== 'done' || run.error || run.resuming || run.tools.length || run.routes.length) return;
  const question = chat.messages.find(m => m.id === run.userMessageId);
  const answer = chat.messages.find(m => m.id === run.directMessageId);
  if (question?.role !== 'user' || !question.authorUserId || !question.content.trim() || artifactIntent(question.content) ||
      answer?.role !== 'assistant' || answer.conversationId !== question.conversationId ||
      answer.runId !== run.runId || answer.cardId !== run.cardId || answer.agentId !== run.agentId ||
      !answer.content.trim() || answer.content.trim() === '(no answer)' || answer.content.trim() !== run.text.trim()) return;
  if (chat.order.some(id => id !== run.runId && (chat.runs[id].userMessageId === run.userMessageId ||
      chat.runs[id].routes.some(route => route.cardId === run.cardId)))) return;
  return 'Answered directly';
}

// Cancelled or interrupted streams don't always emit a completion for each tool.
function finishTools(run: RunView): ToolView[] {
  return run.tools.map(t => t.status === 'running' ? { ...t, status: 'interrupted' } : t);
}

export function applyEvent(state: ChatState, ev: StreamEvent, seq: number): ChatState {
  switch (ev.type) {
    case 'message.created': {
      // During replay the transcript already contains the saved answer. Keep
      // its stream receipt even when the message itself is deduplicated.
      const m = ev.message;
      if (m.role === 'assistant' && m.runId && state.runs[m.runId]?.lastTextSeq === seq - 1) {
        state = patchRun(state,m.runId,r => ({...r,delivery:{id:m.id,seq}}));
      }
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
    case 'text.delta': return patchRun(state, ev.runId, (r) => ({ ...r, text: r.text + ev.text,
      lastTextSeq: seq === (r.lastTextSeq ?? r.seq) + 1 ? seq : undefined }));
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
        tools[idx] = { ...tools[idx], ...(ambiguous ? { ambiguous: true } : {}), status: ambiguous ? 'interrupted' : ev.isError ? 'error' : 'done', durationMs: ev.durationMs, reportPeriod: ambiguous || ev.isError ? undefined : ev.reportPeriod, outputPreview: ambiguous ? undefined : ev.outputPreview };
        return { ...r, tools };
      });
    case 'route': return patchRun(state, ev.runId, (r) => ({ ...r, routes: [...r.routes, { fromAgentId: ev.fromAgentId, toAgentId: ev.toAgentId, cardId: ev.cardId }] }));
    case 'run.completed': return patchRun(state, ev.runId, (r) => ({ ...r, status: 'done', tools: finishTools(r),
      // A gap could hide a tool call, even if it was just another chat's event.
      directMessageId: r.delivery && r.delivery.seq === seq - 1 && r.delivery.id === ev.messageId &&
        ev.artifactSaved === undefined && r.status !== 'interrupted' && r.status !== 'failed' ? ev.messageId : undefined,
      messageId: ev.messageId ?? r.messageId, durationMs: ev.durationMs, tokens: ev.tokens }));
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
