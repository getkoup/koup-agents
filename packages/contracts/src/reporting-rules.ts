// Presentation defaults for authorized chat reports. Teaching text stays in
// the editor. A published version contains only these three choices.
export const REPORTING_ORDERS = ['as_asked', 'booking_value_first', 'collections_first'] as const;
export interface ReportingRule {
  order: typeof REPORTING_ORDERS[number];
  includeCollections: boolean;
  separateDm: boolean;
}
export const DEFAULT_REPORTING_RULE: Readonly<ReportingRule> = Object.freeze({
  order: 'as_asked', includeCollections: false, separateDm: false,
});

// Version zero is the original empty scope. Restoring it appends a new
// version with a null rule, so a client can resume inheriting agency edits.
export interface ReportingRuleHead {
  version: number;
  rule: ReportingRule | null;
}
export interface ReportingRuleRevision extends ReportingRuleHead {
  createdAt: string;
  restoredVersion: number | null;
}
export interface EffectiveReportingRule {
  source: 'default' | 'agency' | 'client';
  version: number;
  rule: ReportingRule;
}

// Only pass a client head for a single authorized client. A client override
// replaces all three choices, including an explicit false.
export function effectiveReportingRule(agency: ReportingRuleHead, client?: ReportingRuleHead): EffectiveReportingRule {
  if (client?.rule) return { source: 'client', version: client.version, rule: client.rule };
  if (agency.rule) return { source: 'agency', version: agency.version, rule: agency.rule };
  return { source: 'default', version: 0, rule: DEFAULT_REPORTING_RULE };
}

// GET /reporting-rules?expectedUserId=...&scope=agency|<client UUID>
// The server checks both versions on client previews and confirmations,
// including a client with no prior override. Agency edits use clientVersion 0.
export interface ReportingRuleTarget {
  expectedUserId: string;
  clientId: string | null; // null explicitly selects agency
  agencyVersion: number;
  clientVersion: number;
}
export interface ReportingRuleHistory {
  target: ReportingRuleTarget;
  effective: EffectiveReportingRule;
  revisions: ReportingRuleRevision[]; // selected scope only, newest first
}
export interface ReportingRuleDraft {
  target: ReportingRuleTarget;
  change: { kind: 'publish'; rule: ReportingRule } | { kind: 'restore'; version: number };
}

// POST /reporting-rules/preview with a ReportingRuleDraft. Both sets of
// lines describe the same fixed synthetic example and use no client data.
export interface ReportingRulePreview {
  draft: ReportingRuleDraft;
  synthetic: true;
  before: { effective: EffectiveReportingRule; lines: string[] };
  after: { effective: EffectiveReportingRule; lines: string[] };
  confirmation: string;
}
// POST /reporting-rules/publish returns ReportingRuleHistory. Restore goes
// through the same preview and explicit approval, with a server-owned snapshot.
export interface ReportingRuleApproval {
  draft: ReportingRuleDraft;
  confirmation: string;
  confirm: true;
}
