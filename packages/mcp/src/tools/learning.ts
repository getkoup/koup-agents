// propose_learning tool (build plan 3.2, 3.6; W6).
// The SQL function (52_learning.sql) checks the run token, the tool grant and
// the client scope, validates the payload for its target, records the head
// version it was written against and inserts one pending app.learning_proposal.
// It never writes a revision: only an Owner's approval does (runtime
// apps/runtime/src/learning.ts). An out-of-scope client or a missing entry or
// rule raises NOT_FOUND, which the server returns as an Unavailable result.
import { callFn, type Tx } from '../db';
import type { ProposeLearningArgs, ProposeLearningResult } from '@koup-agents/contracts';

/** propose_learning: inserts a pending app.learning_proposal. Never writes a revision. */
export async function proposeLearning(tx: Tx, args: ProposeLearningArgs): Promise<ProposeLearningResult> {
  return callFn(tx, 'propose_learning', args);
}
