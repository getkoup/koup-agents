export const groups = ['Personal', 'Data & access', 'Agents & automation', 'Application'] as const;

const sections = [
  { id: 'account', label: 'Account', icon: 'user', blurb: 'Your profile, permissions and sign-in.', group: 'Personal' },
  { id: 'personal', label: 'My agent', icon: 'sparkle', blurb: 'Personal instructions, response style and team suggestion history.', group: 'Personal' },
  { id: 'briefs', label: 'Briefs & schedules', icon: 'calendar', blurb: 'Manage the reports you receive.', group: 'Personal' },
  { id: 'people', label: 'People & access', icon: 'users', blurb: 'Team roles, client access and specialist permissions.', group: 'Data & access' },
  { id: 'connections', label: 'Connections', icon: 'link', blurb: 'Connected apps, data sources and client accounts.', group: 'Data & access' },
  { id: 'about', label: 'About & data status', icon: 'info', blurb: 'Data freshness, how reports count, database and runtime health.', group: 'Data & access' },
  { id: 'audit', label: 'Audit log', icon: 'doc', blurb: 'Recorded changes, approvals and refused actions.', group: 'Data & access' },
  { id: 'agents', label: 'Agents & skills', icon: 'bot', blurb: 'System and custom agents, models, tools and handoffs.', group: 'Agents & automation' },
  { id: 'prompts', label: 'Prompts', icon: 'edit', blurb: 'Shared and per-agent instructions, versions, differences and restore.', group: 'Agents & automation' },
  { id: 'knowledge', label: 'Knowledge', icon: 'bookmark', blurb: 'Business definitions, facts and procedures agents search for, agency-wide or per client.', group: 'Agents & automation' },
  { id: 'rules', label: 'Business rules', icon: 'layers', blurb: 'Answer, workflow and calculation rules with client overrides, history and restore.', group: 'Agents & automation' },
  { id: 'learning', label: 'Learning inbox', icon: 'checkCircle', blurb: 'Changes agents propose after a correction. Approve, edit, decline or undo.', group: 'Agents & automation' },
  { id: 'daily', label: 'Daily review', icon: 'clock', blurb: 'Scheduled client checks by the Account Analyst.', group: 'Agents & automation' },
  { id: 'safety', label: 'Safety & limits', icon: 'shield', blurb: 'Approval rules, spending limits and the kill switch.', group: 'Agents & automation' },
  { id: 'appearance', label: 'Appearance', icon: 'brush', blurb: 'Theme, dark mode and sidebar on this device.', group: 'Application' },
  { id: 'keyboard', label: 'Keyboard', icon: 'keyboard', blurb: 'Keyboard shortcuts for chat and navigation.', group: 'Application' },
] as const;
export type SectionId = (typeof sections)[number]['id'];
type Section = { id: SectionId; group: (typeof groups)[number]; label: string; icon: string; blurb: string };

/** Old links that now live elsewhere. Reporting rules, chat workflows and named calculations became business rules;
 * the report definitions moved to About & data status. */
export const SECTION_ALIASES: Record<string, string> = { metrics: 'about' };

export function visibleSections(admin: boolean, owner: boolean): Section[] {
  return sections.filter(({ id }) => {
    if (id === 'connections' || id === 'daily' || id === 'knowledge' || id === 'rules' || id === 'learning') return admin || owner;
    if (id === 'audit' || id === 'prompts') return owner;
    return true;
  }).map((section) => {
    if (!admin && !owner) {
      if (section.id === 'people') return { ...section, label: 'My access', blurb: 'Your clients, approval rights and specialist permissions.' };
      if (section.id === 'agents') return { ...section, label: 'My specialists', blurb: 'Your agents, skills, handoffs and access levels.' };
    }
    return section;
  });
}

/**
 * The section a settings URL opens. An unknown section, or one this person may not open, falls back to Account
 * and says so (refused), rather than silently showing another page.
 */
export function openSection(visible: Pick<Section, 'id'>[], requested?: string): { id: SectionId; refused: boolean } {
  const wanted = requested ? SECTION_ALIASES[requested] ?? requested : undefined;
  const found = wanted ? visible.find(s => s.id === wanted) : undefined;
  return { id: found?.id ?? 'account', refused: !!wanted && !found };
}

export function searchSections(visible: Section[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return visible.filter((section) => {
    const text = [section.group, section.label, section.blurb].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
