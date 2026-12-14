// propose_learning tool (build plan 3.2, 3.6).
// Owner: W6. Stub created by W1: every handler throws "not implemented" until
// the owner fills it in. The tool is also switched off in
// app_private.tool_allowed (15_permissions.sql) until then.
import type { Tx } from '../db';
import { ToolError } from '../errors';
import type { ProposeLearningArgs, ProposeLearningResult } from '@koup-agents/contracts';

/** propose_learning: inserts a pending app.learning_proposal. Never writes a revision. */
export async function proposeLearning(_tx: Tx, _args: ProposeLearningArgs): Promise<ProposeLearningResult> {
  throw new ToolError('INVALID', 'not implemented');
}
