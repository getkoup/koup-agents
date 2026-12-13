import type { ApprovalPower, EffectiveAccess } from '@koup-agents/contracts';

export const POWER_LABEL: Record<ApprovalPower, string> = {
  none: 'Cannot approve', own_clients: 'Standard approvals', all: 'Standard and elevated approvals',
};

type Specialist = EffectiveAccess['specialists'][number];
function hasSkill(agent: Specialist, tool: string) {
  return agent.kind === 'ai' && agent.level > 0 && agent.skills.some(s => s.tool === tool);
}

// The summary knows the allowed skills, not why a missing skill was withheld.
export function reportSkills(agent: Specialist) {
  const report = hasSkill(agent, 'report');
  const query = hasSkill(agent, 'query_data');
  if (report && query) return 'both';
  if (report) return 'reports';
  if (query) return 'queries';
  return 'neither';
}

// This is an explanation of current grants, never permission to execute a tool.
// Never combine one specialist's report with another specialist's query skill.
export function clientAccess(access: EffectiveAccess, ordinal: number | undefined) {
  const client = access.active ? access.clients.find(c => c.ordinal === ordinal) : undefined;
  const specialists = client ? access.specialists : [];
  const reports = specialists.filter(a => hasSkill(a, 'report'));
  const queries = specialists.filter(a => hasSkill(a, 'query_data'));
  const details = reports.filter(a => hasSkill(a, 'query_data'));
  const coverage = client?.coverage;
  const ghl = coverage?.ghl === 'complete';
  const meta = coverage?.meta === 'complete';
  const directBlocker = !client ? 'client'
    : !reports.some(a => a.id === 'account_analyst') ? 'analyst'
    : !coverage ? 'unknown'
    : !ghl ? 'ghl'
    : !access.directBookingSkill ? 'skill' : null;
  return {
    client, reports, queries, directBlocker,
    bookings: ghl && reports.length > 0,
    leadQuality: ghl && meta && reports.length > 0,
    attribution: ghl && meta && coverage?.attribution === true && coverage.metaSpend === true && reports.length > 0,
    uploadSkill: reports.some(a => a.id === 'meta_manager' || a.id === 'creative_head'),
    contacts: ghl ? details : [],
    adRecords: meta ? details : [],
  } as const;
}
