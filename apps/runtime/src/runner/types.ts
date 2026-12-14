// The runner contract: a Hermes subprocess, or a fake with the same event stream shape (tests).
import type { PrefillMessage } from '@koup-agents/contracts';

export type { PrefillMessage };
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
  /** Stdin: the user message, or for ticket and daily cards the brief and data block. */
  prompt: string;
  /**
   * Koup's assembled system prompt (build plan 3.3), passed as HERMES_EPHEMERAL_SYSTEM_PROMPT. Never persisted in
   * Hermes sessions. Empty means "not set": the variable is left out, which is today's behaviour.
   */
  systemPrompt: string;
  /**
   * Access-checked conversation history (build plan 3.4), written to <run dir>/prefill.json (0600) and passed as
   * HERMES_PREFILL_MESSAGES_FILE. Empty means "not set": no file and no variable.
   */
  prefillMessages: PrefillMessage[];
  /** Always null for chat cards once W2 lands; ticket and daily cards keep resuming as today. */
  resumeSessionId: string | null;
  /** Goes into the process env only. Never in the prompt, never logged. */
  token: string;
  timeoutMs: number;
  /** `--run-budget <s>`: Hermes asks the model to wrap up at 80%. Null leaves the flag out (off until W3). */
  runBudgetSeconds?: number | null;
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
