import {
  calculationApproval, calculationDecline, calculationDraft, calculationHistory, calculationSelection,
  calculationSuggestion, declineCalculation, listCalculations, parseListQuery, previewCalculation,
  proposeCalculation, publishCalculation, recheckCalculationOwner, requireMember, requireOwner, sessionBinding,
} from '../calculation-rules.ts';
import { db } from '../db.ts';
import { COOKIE, json, readCookie } from './http.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };

// Registered through personalRoutes. The router already refuses View as
// sessions on these paths; each handler also checks the current account.
// Everything is Owner-only except /propose, which any active team member may
// use for agency or one of their own clients. Names, rules and review tokens
// travel only in request and response bodies.
export const calculationRuleRoutes: Route[] = [
  { method:'GET', path:'/calculation-rules', auth:'owner', async handler(c) {
    const { expectedUserId, clientId } = parseListQuery(c.url.searchParams);
    requireOwner(c.user, c.viewer, expectedUserId);
    await recheckCalculationOwner(db(), c.user.id, clientId);
    return json(await listCalculations(db(), clientId), 200, NO_STORE);
  }},
  { method:'POST', path:'/calculation-rules/history', auth:'owner', async handler(c) {
    const selection = await c.body(calculationSelection);
    requireOwner(c.user, c.viewer, selection.expectedUserId);
    await recheckCalculationOwner(db(), c.user.id, selection.clientId);
    return json(await calculationHistory(db(), c.user.id, selection.clientId, selection.name), 200, NO_STORE);
  }},
  { method:'POST', path:'/calculation-rules/preview', auth:'owner', async handler(c) {
    const draft = await c.body(calculationDraft);
    requireOwner(c.user, c.viewer, draft.target.expectedUserId);
    const session = sessionBinding(readCookie(c.req, COOKIE));
    return json(await previewCalculation(db(), c.cfg.sessionSecret, c.user.id, session, draft), 200, NO_STORE);
  }},
  { method:'POST', path:'/calculation-rules/publish', auth:'owner', async handler(c) {
    const approval = await c.body(calculationApproval);
    requireOwner(c.user, c.viewer, approval.draft.target.expectedUserId);
    const session = sessionBinding(readCookie(c.req, COOKIE));
    const history = await db().begin(tx => publishCalculation(tx, c.cfg.sessionSecret, c.user.id, session, approval));
    return json(history, 200, NO_STORE);
  }},
  { method:'POST', path:'/calculation-rules/propose', auth:'user', async handler(c) {
    const suggestion = await c.body(calculationSuggestion);
    requireMember(c.user, c.viewer, suggestion.expectedUserId);
    return json(await db().begin(tx => proposeCalculation(tx, c.user.id, suggestion)), 200, NO_STORE);
  }},
  { method:'POST', path:'/calculation-rules/decline', auth:'owner', async handler(c) {
    const decline = await c.body(calculationDecline);
    requireOwner(c.user, c.viewer, decline.expectedUserId);
    return json(await db().begin(tx => declineCalculation(tx, c.user.id, decline)), 200, NO_STORE);
  }},
];
