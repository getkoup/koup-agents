'use client';
import { CREATIVE_RULES } from '@koup-agents/contracts';
import Link from 'next/link';
import { Suspense, useState, type ReactNode } from 'react';
import { ROLE_LABEL } from '@/lib/format';
import { useApp } from '../AppProvider';
import { usePrefs, type ThemePref } from '../Prefs';
import { Icon } from '../icons';
import { Avatar, Button, cx, Facts, Input, plainName, Kbd, modKey, Notice, Section, Skeleton, Tag } from '../ui';
import { OwnAccess, PeopleAccess } from './PeopleAccess';
import { DailyRunForm, HardLimitsForm } from './Limits';
import { AgentsList, AuditTable, KillSwitchPanel } from './Other';
import { PersonalAgent } from './PersonalAgent';
import { Connections } from './Connections';
import { PromptsEditor } from './PromptsEditor';
import { KnowledgeEditor } from './KnowledgeEditor';
import { RulesEditor } from './RulesEditor';
import { LearningInbox } from './LearningInbox';
import { intelligenceAccess } from './intelligenceAccess';
import { AgentDirectory } from '../studio/AgentDirectory';
import { groups, openSection, searchSections, visibleSections, type SectionId } from './navigation';
export type { SectionId } from './navigation';

export function SettingsView({ section: requested, target }: { section?: string; target?: string }) {
  const { session, isAdmin, killSwitch, pendingLearning } = useApp();
  const owner = session.user.canKillSwitch;
  const [search, setSearch] = useState('');
  const visible = visibleSections(isAdmin, owner);
  const results = searchSections(visible, search);
  const { id: active, refused } = openSection(visible, requested);
  // A section is open (on phones, instead of the list) when the URL names one, even one that was refused.
  const opened = !!requested;
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Settings" className={cx('scroll-y w-full shrink-0 border-line px-3 py-6 lg:block lg:w-[222px] lg:border-r lg:py-8', opened ? 'hidden' : 'block')}>
        <h1 className="mb-4 px-3 font-display text-[26px] leading-tight">Settings</h1>
        <div className="relative mx-1 mb-5">
          <Icon name="search" size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <Input type="search" aria-label="Search settings" className="!h-8 !pl-8" placeholder="Search settings" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!results.length && <div className="px-3 text-[13px] text-muted">
          <p role="status">No matching settings</p>
          <Button size="sm" variant="ghost" className="-ml-2.5 mt-1" onClick={() => setSearch('')}>Clear search</Button>
        </div>}
        {groups.map((group) => {
          const items = results.filter((s) => s.group === group);
          if (!items.length) return null;
          return (
            <div key={group} className="mb-5">
              <p className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-[0.08em] text-muted">{group}</p>
              <ul className="space-y-0.5">
                {items.map((s) => {
                  const selected = s.id === active;
                  return (
                    <li key={s.id}>
                      <Link onClick={() => setSearch('')} href={s.id === 'briefs' ? '/briefs' : `/settings/${s.id}`} aria-current={selected ? 'page' : undefined}
                        className={cx('flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13.5px] transition-colors lg:py-[7px]',
                          selected ? 'lg:bg-active lg:font-medium lg:text-fg' : 'text-muted hover:bg-hover hover:text-fg', 'max-lg:text-fg')}>
                        <Icon name={s.icon} size={17} className={cx('shrink-0', selected && 'lg:text-accent')} />
                        <span className="min-w-0 flex-1">
                          {s.label}
                          <span className={cx('block text-[12.5px] text-muted', !search.trim() && 'lg:hidden')}>{s.blurb}</span>
                        </span>
                        {s.id === 'learning' && pendingLearning > 0 && <span className="rounded-full bg-accent/15 px-1.5 text-[11.5px] font-medium tabular-nums text-accent" aria-label={`${pendingLearning} pending`}>{pendingLearning}</span>}
                        {s.id === 'safety' && killSwitch?.enabled && <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-label="Kill switch on" />}
                        {s.id === 'briefs' ? <Icon name="external" size={14} className="text-muted" /> : <Icon name="chevron" size={15} className="text-faint lg:hidden" />}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>
      <div key={active} className={cx('scroll-y min-w-0 flex-1', !opened && 'hidden lg:block')}>
        <div className="@container mx-auto w-full max-w-[880px] px-4 pb-16 pt-5 sm:px-6 lg:pt-8 xl:px-10">
          <Link href="/settings" className="mb-3 inline-flex items-center gap-1 text-[13px] text-muted hover:text-fg lg:hidden"><Icon name="chevronLeft" size={15} />Settings</Link>
          {refused && <Notice tone="lock" icon="lock" className="mb-5">You don’t have access to that page. Showing your account instead.</Notice>}
          <SectionBody id={active} target={target} />
        </div>
      </div>
    </div>
  );
}

function Head({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-5">
      <div className="min-w-[min(100%,240px)] flex-1">
        <h2 className="font-display text-[27px] leading-tight">{title}</h2>
        {sub && <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-muted">{sub}</p>}
      </div>
      {right}
    </header>
  );
}

function SectionBody({ id, target }: { id: SectionId; target?: string }) {
  const { session, isAdmin, settings, killSwitch, mock } = useApp();
  const owner = session.user.canKillSwitch;
  const edit = owner && !session.viewingAs;
  const readOnly = !edit && <Tag tone="lock"><Icon name="lock" size={12} />View only</Tag>;
  const intel = intelligenceAccess(session);
  switch (id) {
    case 'account': return <><Head title="Account" /><AccountSection /></>;
    case 'personal': return (
      <>
        <Head title="My agent" sub="Choose how agents answer your questions or suggest a change for the team. Neither changes anyone’s access." />
        <Suspense fallback={<Skeleton className="h-64" />}><PersonalAgent /></Suspense>
      </>
    );
    case 'briefs': return <Link href="/briefs" className="text-accent underline">Open briefs &amp; schedules</Link>;
    case 'people': return (
      <>
        <Head title={owner || isAdmin ? 'People & access' : 'My access'} sub={owner ? 'Assign clients, specialists and approval rights. View as shows permissions. Reading a chat requires a separate logged action.' : isAdmin ? 'Review agent access and manage which clients each teammate can work with.' : 'Your current client and specialist access.'} />
        <PeopleAccess admin={owner || isAdmin} />
      </>
    );
    case 'prompts': return (
      <>
        <Head title="Prompts" sub="The shared prompt every agent reads, and each agent’s own prompt. Every save is a new version you can compare and restore." right={!intel.prompts || session.viewingAs ? readOnly : undefined} />
        <PromptsEditor initialTarget={target} />
      </>
    );
    case 'knowledge': return (
      <>
        <Head title="Knowledge" sub="Definitions, facts and procedures agents search before they answer. Agency entries apply to every client; client entries add to them." />
        <KnowledgeEditor />
      </>
    );
    case 'rules': return (
      <>
        <Head title="Business rules" sub="How agents shape answers, the steps they follow, and named calculations. A client rule replaces the agency rule with the same key for that client." />
        <RulesEditor />
      </>
    );
    case 'learning': return (
      <>
        <Head title="Learning inbox" sub="When someone corrects an agent, it may propose a change to a prompt, knowledge or a rule. Nothing changes until you approve it, and every approval can be undone." />
        <LearningInbox />
      </>
    );
    case 'connections': return <><Head title="Connections" sub="Apps and client accounts that supply data to Koup." right={readOnly} /><Connections /></>;
    case 'agents': return (
      <>
        <Head title={isAdmin || owner ? 'Agents & skills' : 'My specialists'} sub={edit ? 'Open an agent to review its rules, skills and handoffs. Set individual limits in People & access.' : isAdmin ? 'Review the team setup and see which skills you can use. Only the Owner can change shared settings.' : 'Open an agent to see which skills and handoffs you can use. Client access and approval rules still apply.'} right={readOnly} />
        {edit && (
          <div className="mb-6 grid gap-3 @lg:grid-cols-2">
            <SettingsLink href="/agents" icon="bot" title="Manage agents" description="Create a specialist or change its tools and handoffs" />
            <SettingsLink href="/activity" icon="chart" title="Activity" description="Inspect runs and current workloads" />
            <SettingsLink href="/settings/prompts" icon="edit" title="Prompts" description="Edit shared and per-agent instructions" />
            <SettingsLink href="/settings/rules" icon="layers" title="Business rules" description="Answer, workflow and calculation rules" />
          </div>
        )}
        {!mock ? <AgentDirectory /> : (
          <Section title="Your specialists" className="!pt-0"><AgentsList /></Section>
        )}
      </>
    );
    case 'safety': return (
      <>
        <Head title="Safety & limits" sub="Control which changes require approval and when to stop agent work." right={killSwitch?.enabled ? <Tag tone="danger"><Icon name="power" size={12} />Kill switch on</Tag> : readOnly} />
        <KillSwitchPanel />
        <div className="mt-10">{settings ? <HardLimitsForm admin={edit} /> : <Skeleton className="h-64" />}</div>
      </>
    );
    case 'daily': return <><Head title="Daily review" sub="Choose the clients the Account Analyst should review in the agency’s scheduled run." right={readOnly} />{settings ? <DailyRunForm admin={edit} /> : <Skeleton className="h-48" />}</>;
    case 'audit': return <><Head title="Audit log" sub="Review recent changes, approvals and refused actions." /><AuditTable /></>;
    case 'appearance': return <><Head title="Appearance" sub="Changes apply to this device." /><AppearanceSection /></>;
    case 'keyboard': return <><Head title="Keyboard" sub="Use these shortcuts to move around Koup." /><KeyboardSection /></>;
    case 'about': return <><Head title="About & data status" sub="Check data freshness and the local runtime." /><AboutSection /></>;
  }
}

function SettingsLink({ href, icon, title, description }: { href: string; icon: string; title: string; description: string }) {
  return (
    <Link href={href} className="group flex min-w-0 items-center gap-3 rounded-xl border border-line bg-surface p-3.5 transition-colors hover:border-line-strong hover:bg-hover">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><Icon name={icon} size={18} /></span>
      <span className="min-w-0 flex-1"><span className="block text-[13.5px] font-medium">{title}</span><span className="block text-[12.5px] leading-snug text-muted">{description}</span></span>
      <Icon name="chevron" className="shrink-0 text-muted group-hover:text-fg" size={15} />
    </Link>
  );
}

function AccountSection() {
  const { session, signOut } = useApp();
  const u = session.user;
  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <Avatar name={u.displayName} size={48} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[17px] font-semibold">{plainName(u.displayName)}</p>
          <p className="truncate text-[13px] text-muted">{ROLE_LABEL[u.role]} · <span>@</span>{u.handle}</p>
        </div>
        <Tag tone="accent">{u.canKillSwitch ? 'Owner' : u.canAdmin ? 'Admin' : 'Member'}</Tag>
      </div>
      <div className="mb-2 grid gap-3 @lg:grid-cols-2">
        <SettingsLink href="/settings/personal" icon="sparkle" title={session.persona?.name || 'My agent'} description="Personal instructions and response style" />
        {u.canKillSwitch ? (
          <SettingsLink href="/settings/people" icon="users" title="View as a teammate" description="Inspect another account with its permissions" />
        ) : (
          <SettingsLink href="/briefs" icon="calendar" title="Briefs & schedules" description="Set up your client reports" />
        )}
      </div>
      <Section title="Your access"><OwnAccess /></Section>
      {!session.viewingAs && (
        <div className="flex items-center justify-between gap-3 border-t border-line pt-5">
          <p className="text-[13px] text-muted">End this session on this device.</p>
          <Button variant="secondary" onClick={() => void signOut()}><Icon name="logout" size={15} />Sign out</Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Appearance */
function AppearanceSection() {
  const { session } = useApp();
  const { theme, setTheme, sidebarCollapsed, setSidebarCollapsed } = usePrefs();
  const opts: { id: ThemePref; label: string; icon: string; note: string }[] = [
    { id: 'system', label: 'System', icon: 'monitor', note: 'Follow this device' },
    { id: 'light', label: 'Light', icon: 'sun', note: 'Warm paper' },
    { id: 'dark', label: 'Dark', icon: 'moon', note: 'Warm charcoal' },
  ];
  return (
    <div>
      <Section title="Theme">
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-1 gap-3 @sm:grid-cols-3">
          {opts.map((o) => (
            <button key={o.id} type="button" disabled={!!session.viewingAs} role="radio" aria-checked={theme === o.id} onClick={() => setTheme(o.id)}
              className={cx('flex flex-col overflow-hidden rounded-xl border text-left transition-colors', theme === o.id ? 'border-accent ring-1 ring-accent' : 'border-line hover:border-line-strong')}>
              <ThemeSwatch kind={o.id} />
              <span className="flex items-center gap-2 px-3 py-2.5 text-[13px] font-medium"><Icon name={o.icon} size={14} />{o.label}<span className="ml-auto hidden text-[12px] font-normal text-faint @2xl:inline">{o.note}</span></span>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Sidebar" description={`Use ${modKey()} B to switch between the sidebar and the icon rail.`}>
        <Button variant="secondary" disabled={!!session.viewingAs} onClick={() => setSidebarCollapsed(!sidebarCollapsed)}><Icon name="sidebar" size={15} />{sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}</Button>
      </Section>
    </div>
  );
}
function ThemeSwatch({ kind }: { kind: ThemePref }) {
  const pane = (bg: string, side: string, line: string, fg: string) => (
    <span className="flex h-full flex-1" style={{ background: bg }}>
      <span className="w-1/3 border-r" style={{ background: side, borderColor: line }} />
      <span className="flex flex-1 flex-col gap-1.5 p-2.5">
        <span className="h-1.5 w-2/3 rounded-full" style={{ background: fg, opacity: 0.7 }} />
        <span className="h-1.5 w-1/2 rounded-full" style={{ background: fg, opacity: 0.3 }} />
        <span className="mt-auto h-3 rounded-md border" style={{ borderColor: line }} />
      </span>
    </span>
  );
  const light = pane('#faf9f5', '#f3f1ea', '#e6e2d8', '#2b2a27');
  const dark = pane('#262624', '#1f1e1d', '#3a3936', '#ecebe6');
  return <span aria-hidden="true" className="flex h-20 border-b border-line">{kind === 'light' ? light : kind === 'dark' ? dark : <>{light}{dark}</>}</span>;
}

/* ------------------------------------------------------------------ Keyboard */
function KeyboardSection() {
  const m = modKey();
  const rows: [string, string[]][] = [
    ['New chat', [m, 'Shift', 'O']],
    ['Toggle sidebar', [m, 'B']],
    ['Open settings', [m, ',']],
    ['Focus the message box', ['/']],
    ['Send message', ['Enter']],
    ['New line', ['Shift', 'Enter']],
    ['Stop the answer', ['Esc']],
    ['Close a panel or menu', ['Esc']],
  ];
  return (
    <ul className="divide-y divide-line border-y border-line">
      {rows.map(([label, keys]) => (
        <li key={label} className="flex items-center justify-between gap-3 py-2.5 text-[13.5px]">
          <span>{label}</span>
          <span className="flex items-center gap-1">{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ About */
/** Fixed report definitions. Moved here from the old Reporting rules page; changes to how agents answer live in Business rules. */
function ReportDefinitions() {
  return (
    <div id="report-definitions" className="scroll-mt-6">
      <Section title="How reports count" description="Chat and creative reports use the same Advanced Analytics definitions. Change the dates and booking statuses inside a report.">
        <dl className="divide-y divide-line">
          {CREATIVE_RULES.map(([title, rule]) => <div key={title} className="grid gap-1 py-4 @lg:grid-cols-[150px_1fr] @lg:gap-4">
            <dt className="text-sm font-medium">{title}</dt><dd className="text-sm leading-relaxed text-muted">{rule}</dd>
          </div>)}
          <div className="grid gap-1 py-4 @lg:grid-cols-[150px_1fr] @lg:gap-4">
            <dt className="text-sm font-medium">Agent 1 upload tracker</dt>
            <dd className="text-sm leading-relaxed text-muted">Pending means a completed creative task with an active upload job in the queue. Jobs that need attention, uploaded jobs and tasks without an active job are separate. File counts come from linked assignments. The tracker shows the current snapshot, independent of your advertising dates.</dd>
          </div>
          <div className="grid gap-1 py-4 @lg:grid-cols-[150px_1fr] @lg:gap-4">
            <dt className="text-sm font-medium">Booking sources and contact details</dt>
            <dd className="text-sm leading-relaxed text-muted">The DM card includes bookings labeled DM, DM lead or Direct message, ignoring capitalization. These bookings are included in the total. An empty label stays unlabeled. View opens the matching appointments and permitted GHL contact attributes. Contact references are masked.</dd>
          </div>
          <div className="grid gap-1 py-4 @lg:grid-cols-[150px_1fr] @lg:gap-4">
            <dt className="text-sm font-medium">Why daily bookings can differ</dt>
            <dd className="text-sm leading-relaxed text-muted">The daily client summary counts non-cancelled, non-deleted appointments across sources by UTC creation date. Creative reports count only attributed Meta bookings, including cancellations unless you filter them out.</dd>
          </div>
        </dl>
      </Section>
    </div>
  );
}

function AboutSection() {
  const { mock, health, settings, session, isAdmin } = useApp();
  const yes = (v: boolean | undefined) => (v === undefined ? '…' : v ? 'Connected' : 'Not connected');
  return (
    <div>
      {mock && (
        <Notice tone="warn" icon="info" title="You are using simulated data" className="mb-6">
          The built-in simulation supplies demo agents, runs and sample data.
        </Notice>
      )}
      {(isAdmin || session.user.canKillSwitch) && (
        <div className="mb-5 grid gap-3 @lg:grid-cols-2">
          <SettingsLink href="/settings/connections" icon="link" title="Connections" description="Apps and synced client accounts" />
          <SettingsLink href="/settings/people" icon="users" title="People & access" description="Who can use each client’s data" />
        </div>
      )}
      <Section title="Data and runtime">
        <Facts rows={[
          ['Data source', mock ? 'Simulation' : 'Read-only copy of the agency database'],
          ['Data as of', settings?.dataAsOf ?? health?.dataAsOf ?? '…'],
          ['Database', yes(health?.db)],
          ['Source data', yes(health?.sourceDb)],
          ['Agent runtime', health ? (health.hermes.bin === 'mock' ? 'Simulated' : `${health.hermes.bin}${health.hermes.version ? ` ${health.hermes.version}` : ''}`) : '…'],
          ['Agent profiles', health ? (health.hermes.profilesInstalled.length ? health.hermes.profilesInstalled.join(', ') : 'None installed') : '…'],
          ['Runs now', health ? `${health.runs.running} running, ${health.runs.queued} queued` : '…'],
          ['Signed in as', `${plainName(session.user.displayName)}, ${ROLE_LABEL[session.user.role]}`],
        ]} />
      </Section>
      <ReportDefinitions />
      <Section title="Local workspace" description="How the local environment handles actions and data.">
        <ul className="flex flex-col gap-2 text-[13.5px]">
          {[
            ['Client groups', 'Group messages stay inside Koup.'],
            ['Applying ad changes', 'Koup records approved changes locally.'],
            ['Sign-in', 'This local workspace uses a person picker.'],
            ...(mock ? [['Agent runs', 'Answers and tool calls are scripted.']] : []),
          ].map(([k, v]) => (
            <li key={k} className="flex gap-2.5"><Icon name="dot" size={14} className="mt-1 shrink-0 text-faint" /><span><span className="font-medium">{k}.</span> <span className="text-muted">{v}</span></span></li>
          ))}
        </ul>
      </Section>
      <p className="text-[12.5px] text-faint">Koup Agents · Local workspace.</p>
    </div>
  );
}
