import { db } from '../db.ts';
import {
  parseHistoryQuery, previewReportingRule, publishReportingRule, recheckReportingOwner, reportingRuleApproval,
  reportingRuleDraft, reportingRuleHistory, requireOwner,
} from '../reporting-rules.ts';
import { json } from './http.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };

// Registered through personalRoutes. The router already refuses preview
// sessions on these paths; each handler also requires the current Owner.
export const reportingRuleRoutes: Route[] = [
  { method:'GET', path:'/reporting-rules', auth:'owner', async handler(c) {
    const { expectedUserId, clientId } = parseHistoryQuery(c.url.searchParams);
    requireOwner(c.user, c.viewer, expectedUserId);
    await recheckReportingOwner(db(), c.user.id, clientId);
    return json(await reportingRuleHistory(db(), c.user.id, clientId), 200, NO_STORE);
  }},
  { method:'POST', path:'/reporting-rules/preview', auth:'owner', async handler(c) {
    const draft = await c.body(reportingRuleDraft);
    requireOwner(c.user, c.viewer, draft.target.expectedUserId);
    return json(await previewReportingRule(db(), c.cfg.sessionSecret, c.user.id, draft), 200, NO_STORE);
  }},
  { method:'POST', path:'/reporting-rules/publish', auth:'owner', async handler(c) {
    const approval = await c.body(reportingRuleApproval);
    requireOwner(c.user, c.viewer, approval.draft.target.expectedUserId);
    const history = await db().begin(tx => publishReportingRule(tx, c.cfg.sessionSecret, c.user.id, approval));
    return json(history, 200, NO_STORE);
  }},
];
