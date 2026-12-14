// Learning proposals API (build plan 3.6; W6).
//
// GET  /learning?status          the proposals this person may decide, newest first
// POST /learning/:id/approve     { edited_payload? }: writes the revision; 409 StaleConflict when stale,
//                                400 PromptLintRejection when a prompt change is blocked by lint
// POST /learning/:id/decline     { note? }
// POST /learning/:id/undo        writes the pre-approval version; 409 with a diff when the head moved on
//
// Readers and deciders are the Owner and Admins (members get 403, like the
// knowledge and rules settings); learning.ts narrows each to what they may
// decide (D4). View as sessions are refused by the router.
import { z } from 'zod';
import type { LearningDecisionResponse, LearningListResponse } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { db } from '../db.ts';
import { publish, TOPIC } from '../hub.ts';
import { approveLearning, declineLearning, isLearningStatus, LearningLintError, listLearning, undoLearning, type DecisionResult } from '../learning.ts';
import { bad, HttpError } from '../util.ts';
import { json, type Ctx } from './http.ts';
import { readableClients } from './routes-knowledge.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };
const approveBody = z.object({ edited_payload: z.record(z.string(), z.unknown()).optional() }).strict();
const declineBody = z.object({ note: z.string().trim().max(500).optional() }).strict();
const undoBody = z.object({}).strict();

/** Runs one decision; renders stale, lint and refusals as the contract bodies, and audits a refusal. */
async function decide(c: Ctx, action: string, run: () => Promise<DecisionResult>): Promise<Response> {
  await readableClients(db(), c.user); // Owner or Admin, rechecked in the database
  try {
    const out = await run();
    publish(TOPIC.learning);
    if ('stale' in out) return json(out.stale, 409, NO_STORE);
    return json({ proposal: out.proposal } satisfies LearningDecisionResponse, 200, NO_STORE);
  } catch (e) {
    if (e instanceof LearningLintError) return json(e.body(), 400, NO_STORE);
    if (e instanceof HttpError && e.code === 'forbidden') {
      await audit(db(), { actorKind: 'user', actorUserId: c.user.id, action, targetType: 'learning_proposal',
        targetId: c.params.id?.slice(0, 64) ?? null, outcome: 'denied', details: { reason: e.message } }).catch(() => undefined);
    }
    throw e;
  }
}

export const learningRoutes: Route[] = [
  { method: 'GET', path: '/learning', auth: 'user', async handler(c) {
    await readableClients(db(), c.user);
    const raw = c.url.searchParams.get('status');
    if (raw !== null && !isLearningStatus(raw)) throw bad('status must be pending, approved, declined, stale or undone.');
    const proposals = await listLearning(db(), c.user.id, raw);
    return json({ proposals } satisfies LearningListResponse, 200, NO_STORE);
  }},
  { method: 'POST', path: '/learning/:id/approve', auth: 'user', async handler(c) {
    const b = await c.body(approveBody);
    return decide(c, 'learning_approve', () => db().begin(tx => approveLearning(tx, c.user, c.params.id!, b.edited_payload)));
  }},
  { method: 'POST', path: '/learning/:id/decline', auth: 'user', async handler(c) {
    const b = await c.body(declineBody);
    return decide(c, 'learning_decline', async () => ({ proposal: await db().begin(tx => declineLearning(tx, c.user, c.params.id!, b.note || undefined)) }));
  }},
  { method: 'POST', path: '/learning/:id/undo', auth: 'user', async handler(c) {
    await c.body(undoBody);
    return decide(c, 'learning_undo', () => db().begin(tx => undoLearning(tx, c.user, c.params.id!)));
  }},
];
