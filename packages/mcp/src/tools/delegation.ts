// ask_specialist tool (build plan 3.2, 3.5).
// Owner: W3. Stub created by W1: every handler throws "not implemented" until
// the owner fills it in. The tool is also switched off in
// app_private.tool_allowed (15_permissions.sql) until then.
import type { Tx } from '../db';
import { ToolError } from '../errors';
import type { AskSpecialistArgs, AskSpecialistResult } from '@koup-agents/contracts';

/** ask_specialist: start a delegated child card, poll until it settles or wait_seconds passes. */
export async function askSpecialist(_tx: Tx, _args: AskSpecialistArgs): Promise<AskSpecialistResult> {
  throw new ToolError('INVALID', 'not implemented');
}
