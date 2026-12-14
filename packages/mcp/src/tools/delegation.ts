// ask_specialist tool (build plan 3.2, 3.5). Owner: W3.
//
// Mira asks a specialist and waits for the answer in the same tool call:
//   1. ask_specialist_start creates the delegated child card in its OWN committed
//      transaction, so the dispatcher can see and claim it;
//   2. ask_specialist_poll is read every second until the child's internal answer
//      is stored, the child ends, the caller's card is cancelled or wait_seconds pass;
//   3. on timeout the child is detached (its later answer goes to the chat) and the
//      tool returns status pending.
// Authorization lives in SQL (51_delegation.sql) and reuses route_to_agent's checks.
import {
  ASK_SPECIALIST_DEFAULT_WAIT, ASK_SPECIALIST_PENDING_MESSAGE,
  type AskSpecialistArgs, type AskSpecialistResult, type Evidence,
} from '@koup-agents/contracts';
import { callFn, withToken, type Tx } from '../db';
import { ToolError } from '../errors';
import { isUnavailable } from '../unavailable';

/** How the handler reaches the database between polls. Tests replace it; the server uses serverIo. */
export interface DelegationIo {
  /** Runs fn in its own transaction with the run token and commits it. */
  commit<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Runs one read. It may share the caller's transaction, which then stays active instead of idle. */
  read<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export const POLL_MS = 1000;

/**
 * The MCP server runs every tool inside one transaction (withToken). The child card must be committed before the
 * dispatcher can claim it, so the start and the final detach use their own transaction. The polls reuse the call's
 * transaction: each poll is a fresh statement under READ COMMITTED, and the transaction never sits idle long enough
 * to hit koup_ai_runtime's idle_in_transaction_session_timeout.
 */
export function serverIo(tx: Tx): DelegationIo {
  return {
    commit: fn => withToken(fn),
    read: fn => fn(tx),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };
}

interface Started { status: 'started'; card_id: string; agent_name: string }
interface Poll { status: 'answered' | 'running' | 'failed' | 'cancelled'; answer?: string; evidence?: Evidence[]; message?: string; parent?: boolean }

/** ask_specialist: start a delegated child card, poll until it settles or wait_seconds passes. */
export async function askSpecialist(tx: Tx, args: AskSpecialistArgs, io: DelegationIo = serverIo(tx)): Promise<AskSpecialistResult> {
  const wait = (args.wait_seconds ?? ASK_SPECIALIST_DEFAULT_WAIT) * 1000;
  const started = await io.commit(t => callFn(t, 'ask_specialist_start', {
    agent_id: args.agent_id, question: args.question, ...(args.client_id ? { client_id: args.client_id } : {}),
  })) as Started | AskSpecialistResult;
  if (isUnavailable(started)) return started;
  if ((started as Started).status !== 'started') throw new ToolError('INVALID', 'The specialist could not be asked.');
  const { card_id: cardId, agent_name: name } = started as Started;
  const deadline = io.now() + wait;
  const settle = (p: Poll): AskSpecialistResult | null => {
    if (p.status === 'answered') {
      return { status: 'answered', agent_id: args.agent_id, card_id: cardId, answer: p.answer ?? '', evidence: p.evidence ?? [], gaps: [] };
    }
    if (p.parent) throw new ToolError('INVALID', 'This question was stopped.');
    if (p.status === 'failed' || p.status === 'cancelled') {
      throw new ToolError('INVALID', `The ${name} could not answer (${p.status}): ${p.message ?? 'no answer'}`);
    }
    return null;
  };
  for (;;) {
    const done = settle(await io.read(t => callFn(t, 'ask_specialist_poll', { card_id: cardId })) as Poll);
    if (done) return done;
    if (io.now() >= deadline) break;
    await io.sleep(POLL_MS);
  }
  // Detach atomically: either the answer was stored just now, or the child will post it to the chat itself.
  const last = settle(await io.commit(t => callFn(t, 'ask_specialist_poll', { card_id: cardId, detach: true })) as Poll);
  if (last) return last;
  return { status: 'pending', card_id: cardId, message: ASK_SPECIALIST_PENDING_MESSAGE.replace('The Analyst', `The ${name}`) };
}
