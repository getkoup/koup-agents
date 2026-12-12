// The runner contract: a Hermes subprocess, or a fake with the same event stream shape (tests).
export interface Tokens { input: number; output: number; total: number; cache_read: number; cache_write: number }

export type HermesEvent =
  | { type: 'system'; subtype: 'init'; model?: string; session_id?: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; name: string; input?: unknown; tool_call_id?: string }
  | { type: 'tool_result'; name: string; output?: unknown; duration_ms?: number; is_error?: boolean; tool_call_id?: string }
  | { type: 'result'; session_id?: string; exit_code?: number; text?: string; tokens?: Partial<Tokens>; duration_ms?: number; error?: string };

export interface RunnerInput {
  runId: string;
  profile: string;
  model: string;
  reasoning: string | null;
  maxTurns: number;
  prompt: string;
  resumeSessionId: string | null;
  /** Goes into the process env only. Never in the prompt, never logged. */
  token: string;
  timeoutMs: number;
}

export type RunStatus = 'succeeded' | 'failed' | 'cancelled' | 'timed_out';

export interface RunnerResult {
  status: RunStatus;
  exitCode: number | null;
  text: string;
  tokens: Tokens | null;
  durationMs: number;
  sessionId: string | null;
  error: string | null;
}

export interface RunnerHandle {
  pid: number | null;
  /** SIGTERM, then SIGKILL after 5 s. */
  cancel(reason: 'user' | 'kill_switch' | 'lease_lost'): void;
  result: Promise<RunnerResult>;
}

export interface Runner {
  start(input: RunnerInput, onEvent: (e: HermesEvent) => void): RunnerHandle;
}
