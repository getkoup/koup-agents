import type { ChatTask, Message } from '@koup-agents/contracts';
import type { ChatState, RunView } from './runs';

export type ChatItem =
  | { kind:'message'; message:Message }
  | { kind:'run'; run:RunView }
  | { kind:'task'; task:ChatTask };

// Order the transcript by the question, not by when the specialist happened to
// finish. The activity inspector retains every attempt, including its full error.
export function timeline(chat: ChatState, tasks: ChatTask[], replaying: boolean, retrying?: string | null): ChatItem[] {
  const byCard = new Map(tasks.map(t => [t.cardId, t]));
  const answered = new Set<string>();
  const latest = new Map<string,RunView>();
  for (const id of chat.order) {
    const run = chat.runs[id];
    latest.set(run.cardId,run);
    if (run.status === 'done') answered.add(run.cardId);
  }
  const groups = new Map<string,ChatItem[]>();
  for (const message of chat.messages) if (message.role === 'user') groups.set(message.id,[]);
  const items: ChatItem[] = [];
  const group = (id?: string) => id ? groups.get(id) ?? items : items;
  for (const message of chat.messages) {
    if (message.role === 'system' && message.cardId && (byCard.has(message.cardId) || latest.has(message.cardId))) continue;
    if (message.role === 'assistant' && message.cardId) answered.add(message.cardId);
    const parent = message.cardId ? byCard.get(message.cardId)?.userMessageId ?? latest.get(message.cardId)?.userMessageId : undefined;
    group(parent).push({kind:'message',message});
  }
  const active = new Set<string>();
  if (!replaying) for (const run of latest.values()) {
    const task = byCard.get(run.cardId);
    if (answered.has(run.cardId) || run.status !== 'running' || run.messageId) continue;
    if (task && task.runId === run.runId && task.status !== 'running') continue;
    active.add(run.cardId);
    group(task?.userMessageId ?? run.userMessageId).push({kind:'run',run});
  }
  for (const task of tasks) {
    if (!groups.has(task.userMessageId) || answered.has(task.cardId) || active.has(task.cardId) || task.status === 'done') continue;
    if (task.status === 'failed' && replaying) continue;
    const pending = task.cardId === retrying;
    group(task.userMessageId).push({kind:'task',task:pending ? {...task,status:'queued',canRetry:false} : task});
  }
  return items.flatMap(item => item.kind === 'message' && item.message.role === 'user'
    ? [item,...group(item.message.id)] : [item]);
}
