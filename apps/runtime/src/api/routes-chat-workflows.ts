import {
  listWorkflows, parseListQuery, previewWorkflow, publishWorkflow, recheckWorkflowOwner, requireOwner,
  workflowApproval, workflowDraft, workflowHistory, workflowSelection,
} from '../chat-workflows.ts';
import { db } from '../db.ts';
import { json } from './http.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };

// Registered through personalRoutes. The router already refuses preview
// sessions on these paths; each handler also requires the current Owner.
// Phrases and instructions travel only in request and response bodies.
export const chatWorkflowRoutes: Route[] = [
  { method:'GET', path:'/chat-workflows', auth:'owner', async handler(c) {
    const { expectedUserId, clientId } = parseListQuery(c.url.searchParams);
    requireOwner(c.user, c.viewer, expectedUserId);
    await recheckWorkflowOwner(db(), c.user.id, clientId);
    return json(await listWorkflows(db(), clientId), 200, NO_STORE);
  }},
  { method:'POST', path:'/chat-workflows/history', auth:'owner', async handler(c) {
    const selection = await c.body(workflowSelection);
    requireOwner(c.user, c.viewer, selection.expectedUserId);
    await recheckWorkflowOwner(db(), c.user.id, selection.clientId);
    return json(await workflowHistory(db(), c.user.id, selection.clientId, selection.phrase), 200, NO_STORE);
  }},
  { method:'POST', path:'/chat-workflows/preview', auth:'owner', async handler(c) {
    const draft = await c.body(workflowDraft);
    requireOwner(c.user, c.viewer, draft.target.expectedUserId);
    return json(await previewWorkflow(db(), c.cfg.sessionSecret, c.user.id, draft), 200, NO_STORE);
  }},
  { method:'POST', path:'/chat-workflows/publish', auth:'owner', async handler(c) {
    const approval = await c.body(workflowApproval);
    requireOwner(c.user, c.viewer, approval.draft.target.expectedUserId);
    const history = await db().begin(tx => publishWorkflow(tx, c.cfg.sessionSecret, c.user.id, approval));
    return json(history, 200, NO_STORE);
  }},
];
