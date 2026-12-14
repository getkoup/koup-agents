// Delegated specialist runs started by ask_specialist (build plan 3.5). Owner: W3.
//
// W1 STUBS: nothing is delegated yet, so every card finishes and is limited as
// before. W3 fills these in and wires slot lending in the dispatcher.
import type { Config } from './config.ts';
import type { Q } from './db.ts';
import type { Row } from './util.ts';

export interface DelegatedFinish { agentId: string; runId: string; conversationId: string | null }

/**
 * Called inside the reply transaction of a successful run, before the chat message is written. Returns true when the
 * card was a delegated child whose answer was stored as an internal message (visibility 'internal', agent_id,
 * card_id): the dispatcher then writes no chat bubble but still commits the run and settles the card. Returns false
 * for every other card (today's path). A child that finishes after its parent has finished returns false so its
 * answer is posted as a normal chat bubble.
 */
export async function finishDelegated(_tx: Q, _card: Row, _text: string, _ctx: DelegatedFinish): Promise<boolean> {
  return false;
}

export interface RunLimits { timeoutMs: number; runBudgetSeconds: number | null }

/**
 * Per-agent run timeout and Hermes --run-budget (build plan 3.5 step 6). Today: the agent's own timeout_ms or
 * KOUP_RUN_TIMEOUT_MS, then any per-agent override in cfg.agentRunTimeoutMs (empty by default), and no run budget.
 * W3 sets the mother override (KOUP_MOTHER_RUN_TIMEOUT_MS, 480 s) and turns the budget on (450 s / 280 s).
 */
export function runLimits(cfg: Pick<Config, 'runTimeoutMs'> & Partial<Pick<Config, 'agentRunTimeoutMs'>>, agent: Row): RunLimits {
  const override = cfg.agentRunTimeoutMs?.[String(agent.id)];
  const timeoutMs = Number(agent.timeout_ms) || override || cfg.runTimeoutMs;
  return { timeoutMs, runBudgetSeconds: null };
}
