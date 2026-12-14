import type { HermesEvent, Runner, RunnerHandle, RunnerInput, RunnerResult } from './types.ts';

export interface FakeScript {
  /** Called with the prompt and the run input; returns the events to stream (excluding system/result: added automatically). */
  events?: HermesEvent[];
  text?: string;
  delayMs?: number;
  fail?: boolean;
  /** Run arbitrary side effects (e.g. call SQL like the MCP server would) before the result. */
  effect?: (input: RunnerInput) => Promise<void> | void;
}

/** A runner that follows the same event stream shape as Hermes. Used by unit and integration tests. */
export class FakeRunner implements Runner {
  /** Every input, including systemPrompt and prefillMessages, so scripted tests can assert them. */
  calls: RunnerInput[] = [];
  constructor(private script: (input: RunnerInput) => FakeScript = () => ({ text: 'ok' })) {}

  start(input: RunnerInput, onEvent: (e: HermesEvent) => void): RunnerHandle {
    this.calls.push(input);
    const s = this.script(input);
    let cancelled: 'user' | 'kill_switch' | 'lease_lost' | null = null;
    let wake: (() => void) | null = null;
    const started = Date.now();
    const sessionId = input.resumeSessionId ?? `fake-${input.runId.slice(0, 8)}`;
    const result = (async (): Promise<RunnerResult> => {
      onEvent({ type: 'system', subtype: 'init', model: input.model, session_id: sessionId });
      for (const e of s.events ?? []) onEvent(e);
      if (s.effect) await s.effect(input);
      if (s.delayMs) await new Promise<void>((r) => { wake = r; setTimeout(r, s.delayMs); });
      if (cancelled) return { status: 'cancelled', exitCode: 130, text: '', tokens: null, durationMs: Date.now() - started, sessionId, error: `cancelled (${cancelled})` };
      const text = s.text ?? 'ok';
      if (s.fail) {
        onEvent({ type: 'result', session_id: sessionId, exit_code: 1, text: '', error: 'boom' });
        return { status: 'failed', exitCode: 1, text: '', tokens: null, durationMs: Date.now() - started, sessionId, error: 'boom' };
      }
      onEvent({ type: 'text', text });
      const tokens = { input: 10, output: 5, total: 15, cache_read: 0, cache_write: 0 };
      onEvent({ type: 'result', session_id: sessionId, exit_code: 0, text, tokens, duration_ms: Date.now() - started });
      return { status: 'succeeded', exitCode: 0, text, tokens, durationMs: Date.now() - started, sessionId, error: null };
    })();
    return { pid: null, cancel(reason) { cancelled = reason; wake?.(); }, result };
  }
}
