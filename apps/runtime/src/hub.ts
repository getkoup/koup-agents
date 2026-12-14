// In-process pub/sub used to wake SSE streams and the dispatcher without waiting for the next poll.
type Fn = (payload: unknown) => void;
const subs = new Map<string, Set<Fn>>();

export function subscribe(topic: string, fn: Fn): () => void {
  let set = subs.get(topic);
  if (!set) subs.set(topic, (set = new Set()));
  set.add(fn);
  return () => { set!.delete(fn); };
}
export function publish(topic: string, payload: unknown = null): void {
  for (const fn of [...(subs.get(topic) ?? [])]) {
    try { fn(payload); } catch { /* a bad subscriber must not break others */ }
  }
}
export const TOPIC = { runEvent: 'run_event', card: 'card', kill: 'kill', approval: 'approval', group: 'group', learning: 'learning' } as const;
