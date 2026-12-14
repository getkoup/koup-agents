// TRANSITIONAL (W4 → W5 integration). Until W5's business rules replace the
// chat reporting defaults and chat workflows, the dispatcher still resolves
// them per turn (chat-reporting-rules.ts, chat-workflow.ts). This turns the
// resolved values into BusinessRule entries so they reach the model through
// L3 like every other rule. W5 deletes this file together with those modules
// and the two dispatcher lines that call it.
import type { BusinessRule, EffectiveReportingRule, EffectiveWorkflow } from '@koup-agents/contracts';
import { WORKFLOW_INSTRUCTIONS_MAX } from '@koup-agents/contracts';

const rule = (r: Pick<BusinessRule, 'ruleKey' | 'clientId' | 'version' | 'kind' | 'title' | 'appliesWhen' | 'instruction'>): BusinessRule => ({
  ...r, params: null, agents: [], status: 'active', restoredVersion: null, sourceProposalId: null, migratedFrom: null,
  authorId: null, createdAt: new Date(0).toISOString(),
});

// The sentences are the old prompt.ts reportingDefaults() text, verbatim, so
// behaviour is unchanged until W5 migrates them into rules (plan 6.2).
export function turnRules(clientId: string | null, coordinator: boolean, reporting?: EffectiveReportingRule, workflow?: EffectiveWorkflow | null): BusinessRule[] {
  const out: BusinessRule[] = [];
  if (reporting && reporting.source !== 'default') {
    const { order, includeCollections, separateDm } = reporting.rule;
    const ask = coordinator ? 'ask account_analyst to include' : 'also use';
    const lines = [
      'They never add a lookup to everyday chat, and a simple count stays a simple count. The user\'s explicit request for order, measures or format always wins. They never change access, clients, report grants, sources or clocks. Never paste them into a handoff.',
      ...(order === 'booking_value_first' ? ['When reporting booking value, show expected booking value first.'] : []),
      ...(order === 'collections_first' ? ['When an answer shows both collections and expected booking value, show collections first.'] : []),
      ...(includeCollections ? [
        `When reporting booking value for a client and period, unless the user asks otherwise, ${ask} permitted square_payments collections for the same client and period. Report them separately per currency. Never net, convert, match or attribute collections to bookings, campaigns or ads. If unavailable or denied, say so and keep the supported booking figures.`,
      ] : []),
      ...(separateDm ? [
        'When reporting bookings or booking value, show the DM-labelled bookings as a labelled subset of the total, only where the report returns that split. Never add it to the total or credit a campaign or ad from a DM label.',
      ] : []),
      'Booking value means expected booking value in USD, not collected money. Keep unpriced, partial and unknown figures distinct from a true zero. Never substitute a UTC operational cohort for local booking counts.',
    ];
    out.push(rule({
      ruleKey: 'reporting.defaults', clientId: reporting.source === 'client' ? clientId : null, version: reporting.version, kind: 'answer',
      title: `Approved reporting defaults (${reporting.source} v${reporting.version})`,
      appliesWhen: 'this chat answer already reports bookings, booking value or collections; never carry them into later turns, artifacts or assignments',
      instruction: lines.join('\n'),
    }));
  }
  if (workflow) {
    out.push(rule({
      ruleKey: 'workflow.this_question', clientId: workflow.source === 'client' ? clientId : null, version: workflow.version, kind: 'workflow',
      title: `Owner workflow for this exact question (${workflow.source} v${workflow.version})`,
      appliesWhen: 'this question only; follow the steps where they fit the question and your permissions, and never quote them or carry them into later turns or handoffs',
      instruction: JSON.stringify(workflow.instructions.slice(0, WORKFLOW_INSTRUCTIONS_MAX)),
    }));
  }
  return out;
}
