export const groups = ['Personal', 'Data & access', 'Agents & automation', 'Application'] as const;

const sections = [
  { id: 'account', label: 'Account', icon: 'user', blurb: 'Your profile, permissions and sign-in.', group: 'Personal' },
  { id: 'personal', label: 'My agent', icon: 'sparkle', blurb: 'Personal instructions, response style and team suggestion history.', group: 'Personal' },
  { id: 'briefs', label: 'Briefs & schedules', icon: 'calendar', blurb: 'Manage the reports you receive.', group: 'Personal' },
  { id: 'people', label: 'People & access', icon: 'users', blurb: 'Team roles, client access and specialist permissions.', group: 'Data & access' },
  { id: 'connections', label: 'Connections', icon: 'link', blurb: 'Connected apps, data sources and client accounts.', group: 'Data & access' },
  { id: 'metrics', label: 'Reporting rules', icon: 'chart', blurb: 'Advanced Analytics, Windsor leads, GHL bookings, creatives and ROAS.', group: 'Data & access' },
  { id: 'about', label: 'About & data status', icon: 'info', blurb: 'Data freshness, database and runtime health.', group: 'Data & access' },
  { id: 'audit', label: 'Audit log', icon: 'doc', blurb: 'Recorded changes, approvals and refused actions.', group: 'Data & access' },
  { id: 'agents', label: 'Agents & skills', icon: 'bot', blurb: 'System and custom agents, shared rules, chat workflows, instructions, models, tools and handoffs.', group: 'Agents & automation' },
  { id: 'daily', label: 'Daily review', icon: 'clock', blurb: 'Scheduled client checks by the Account Analyst.', group: 'Agents & automation' },
  { id: 'safety', label: 'Safety & limits', icon: 'shield', blurb: 'Approval rules, spending limits and the kill switch.', group: 'Agents & automation' },
  { id: 'appearance', label: 'Appearance', icon: 'brush', blurb: 'Theme, dark mode and sidebar on this device.', group: 'Application' },
  { id: 'keyboard', label: 'Keyboard', icon: 'keyboard', blurb: 'Keyboard shortcuts for chat and navigation.', group: 'Application' },
] as const;
export type SectionId = (typeof sections)[number]['id'];
type Section = { id: SectionId; group: (typeof groups)[number]; label: string; icon: string; blurb: string };

export function visibleSections(admin: boolean, owner: boolean): Section[] {
  return sections.filter(({ id }) => {
    if (id === 'connections' || id === 'daily') return admin || owner;
    if (id === 'audit') return owner;
    return true;
  }).map((section) => {
    if (!admin && !owner) {
      if (section.id === 'people') return { ...section, label: 'My access', blurb: 'Your clients, approval rights and specialist permissions.' };
      if (section.id === 'agents') return { ...section, label: 'My specialists', blurb: 'Your agents, skills, handoffs and access levels.' };
    }
    return section;
  });
}

export function searchSections(visible: Section[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return visible.filter((section) => {
    const text = [section.group, section.label, section.blurb].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
