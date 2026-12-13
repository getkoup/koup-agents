import { exactClients, mentionedClients, unquoted } from './clientMatches';
import { isZone } from '../briefs/format';
import { artifactIntent, artifactPromotion, type ArtifactAction, type AgentId, type Client } from '@koup-agents/contracts';

export const COMMANDS = [
  { name: 'artifact', icon: 'layers', help: 'Save the next answer as an artifact in this chat' },
  { name: 'dashboard', icon: 'chart', help: 'Start a dashboard for a client' },
  { name: 'brief', icon: 'doc', help: 'Open client reports in the side panel' },
  { name: 'schedule', icon: 'calendar', help: 'Choose a client and a delivery time' },
  { name: 'status', icon: 'layers', help: 'Inspect running agents and handoffs' },
  { name: 'agents', icon: 'bot', help: 'See your team and chat directly' },
  { name: 'teach', icon: 'sparkle', help: 'Review a personal preference' },
  { name: 'suggest', icon: 'edit', help: 'Propose a shared change for review' },
  { name: 'board', icon: 'board', help: 'Open the task board' },
  { name: 'settings', icon: 'settings', help: 'Manage your workspace' },
] as const;

export type Panel = 'brief' | 'status' | 'agents';
export type CommandResult = { promote: 'save' | 'pin' } | { artifact: ArtifactAction; content: string } | { panel: Panel; client?: string } | { href: string; coaching?: string } | { error: string; choices?: Client[] };
type Scope = { clients: Client[]; clientId: string; agentId: AgentId };

function ambiguous(choices: Client[]): CommandResult {
  return { error: 'Choose one client by number.', choices };
}

const routine = /\b(?:daily|every\s+(?:day|morning|evening|weekday|monday)|weekdays?|mondays?)\b/i;
const scheduleIntent = /\b(?:schedule|send|deliver|show|prepare|create|generate|set up)\b/i;
const clock = /(?:--time\s+|\bat\s+|@)(\d{1,2})(?::(\d{2}))?\s*([ap]m)?\b(?!:)/i;
const shortClock = /\b(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/i;
const zoneName = /\b(?:[A-Za-z_]+\/[A-Za-z_/+-]+|UTC|IST)\b/i;
const unknownClient = 'Choose a client you can access, or use /schedule to pick one.';

function schedule(input: string, scope: Scope, explicit: boolean): CommandResult {
  const query = new URLSearchParams({ new: '1' });
  const selected = scope.clients.find(c => c.id === scope.clientId);
  let choices: Client[];
  if (explicit) {
    if (/--(?!time\b|tz\b|period\b|repeat\b)\w/i.test(input) ||
        /--(?:repeat|period)\b(?!\s+(?:daily|weekdays?|mondays?)\b)/i.test(input)) {
      return { error: 'Use --time HH:mm, --tz Area/City and --repeat daily, weekdays or monday.' };
    }
    // Consume recognized options wherever they occur. Never discard a name
    // that follows the time or default an unparsed argument to the selection.
    const title = input.replace(/--(?:repeat|period|tz)\s+\S+/gi, ' ').replace(clock, ' ').trim();
    choices = exactClients(title, scope.clients);
    if (!choices.length) {
      const name = title.replace(routine, ' ').replace(shortClock, ' ').replace(zoneName, ' ')
        .trim().replace(/^for\s+/i, '').replace(/\s+/g, ' ');
      if (name) choices = exactClients(name, scope.clients);
      if (name && !choices.length) return { error: unknownClient };
      if (!name && selected) choices = [selected];
    }
  } else {
    choices = mentionedClients(input, scope.clients);
    if (!choices.length && /#\d+\b/.test(unquoted(input))) return { error: unknownClient };
    if (!choices.length && /\b(?:this|that|it|my client|me)\b/i.test(input) && selected) choices = [selected];
  }
  if (choices.length > 1) return ambiguous(choices);
  if (choices.length) query.set('client', choices[0].id);
  query.set('days', /\bmondays?\b/i.test(input) ? 'monday' : /\bweekdays?\b/i.test(input) ? 'weekdays' : 'daily');
  const at = input.match(clock) ?? input.match(shortClock);
  if (at) {
    const [, hour, minute = '00', period] = at;
    let h = Number(hour);
    if ((period && (h < 1 || h > 12)) || h > 23 || Number(minute) > 59) return { error: 'Enter a valid time, such as 08:30 or 2 pm.' };
    if (period) h = h % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
    query.set('time', String(h).padStart(2, '0') + ':' + minute);
  } else if (/--time\b/i.test(input)) return { error: 'Use --time HH:mm, for example --time 08:30.' };
  const zone = input.match(/--tz\s+(\S+)/i)?.[1] ?? input.match(zoneName)?.[0];
  if (zone) {
    const timezone = zone.toUpperCase() === 'IST' ? 'Asia/Kolkata' : zone.toUpperCase() === 'UTC' ? 'UTC' : zone;
    if (!isZone(timezone)) return { error: 'Choose an IANA time zone such as America/Denver or Asia/Kolkata.' };
    query.set('zone', timezone);
  } else if (/--tz\b/i.test(input)) return { error: 'Use --tz Area/City, for example --tz America/Denver.' };
  return { href: '/briefs?' + query };
}

const dashboardHelp = 'Use /dashboard with one accessible client name or number, optionally --period 1, 7, 14 or 30 and --focus bookings, ads, sales or overview.';

function dashboard(input: string, scope: Scope, focus?: string): CommandResult {
  let days: string | undefined;
  let title = input.trim();
  // A period or exclamation mark may be part of a client's actual name.
  // Prefer the longest match before peeling off sentence punctuation.
  while (/[.?!]$/.test(title) && !exactClients(title,scope.clients).length) {
    title = title.slice(0,-1).trimEnd();
  }
  if (input.trim() && !title) return { error: dashboardHelp };
  // Parse only trailing options. Never route a partial name, multiple clients or
  // an unknown client to whichever account happens to be selected in chat.
  const period = /(?:^|\s)(?:--period[= ]|period=|(?:for )?(?:the )?(?:last |past )?)(1|7|14|30)(?: days?)?$/i;
  const subject = /(?:^|\s)(?:--focus[= ]|focus=|focus(?:ed|ing)? on |for |on )(bookings|ads|sales|overview)$/i;
  for (let i=0; i<2; i++) {
    if (exactClients(title,scope.clients).length) break;
    const p = title.match(period);
    const f = title.match(subject);
    if (p && !days && /period| days?$/i.test(p[0])) days = p[1];
    else if (f && !focus) focus = f[1];
    else break;
    title = title.slice(0,(p ?? f)!.index).trim();
  }
  const params = new URLSearchParams({new:'1'});
  if (title || scope.clientId) {
    const matches = title ? exactClients(title,scope.clients) : scope.clients.filter(c => c.id === scope.clientId);
    if (matches.length > 1) return ambiguous(matches);
    if (!matches.length) return { error: dashboardHelp };
    params.set('client',matches[0].id);
  }
  if (days) params.set('period',days);
  if (focus) params.set('focus',focus.toLowerCase());
  return { href:'/dashboards?' + params };
}

/** Commands open views and confirmation forms. No command executes a shell or writes a schedule. */
export function parseCommand(text: string, scope: Scope, terminal = false): CommandResult | null {
  const input = text.trim();
  if (!input.startsWith('/') && !terminal) {
    const promote = artifactPromotion(input);
    if (promote) return { promote };
    const artifact = artifactIntent(input);
    if (artifact) {
      const shortcut = /^(?:(?:can|could|would|will) you )?(?:please[ ,]+)?(?:create|make|build|generate|add)(?: me)? (?:a |a new )?(?:(bookings|ads|sales|overview) )?dashboard(?: for (.+))?[.?!]*$/i.exec(input);
      if (shortcut && !/\b(?:artifact|(?:this|current) (?:chat|conversation)|in chat|here)\b/i.test(input)) {
        return dashboard(shortcut[2] ?? '', scope, shortcut[1]);
      }
      return { artifact, content: input };
    }
    const requestedBrief = /\b(?:brief(?:ing)?s?|reports?|recap|summary)\b/i.test(input);
    const wantsDelivery = /\b(?:schedule|send|deliver|set up)\b/i.test(input);
    const recurring = routine.test(input);
    const timed = clock.test(input);
    const brief = requestedBrief && (wantsDelivery || timed) && (recurring || /\bschedule\b/i.test(input) && timed);
    const followUp = recurring && timed && (mentionedClients(input, scope.clients).length ||
      /\b(?:this|that|it|me)\b|^schedule\s+(?:daily|every)\b/i.test(input));
    return scheduleIntent.test(input) && (brief || followUp) ? schedule(input, scope, false) : null;
  }
  const [, name, rest = ''] = input.match(/^\/?(\S+)(?:\s+([\s\S]*))?$/) ?? [];
  switch (name?.toLowerCase()) {
    case 'artifact': return rest ? { artifact: 'create', content: '/artifact ' + rest } : { error: 'Describe what to create after /artifact.' };
    case 'dashboard': return dashboard(rest, scope);
    case 'brief': {
      const choices = rest ? exactClients(rest, scope.clients) : scope.clients.filter(c => c.id === scope.clientId);
      if (choices.length > 1) return ambiguous(choices);
      if (rest && !choices.length) {
        return { error: 'Choose an accessible client by name or number, or use /brief.' };
      }
      return { panel: 'brief', client: choices[0]?.id };
    }
    case 'schedule': return schedule(rest, scope, true);
    case 'teach': case 'suggest': {
      const command = name.toLowerCase();
      const limit = command === 'suggest' ? 1000 : 4000;
      if (rest.length > limit) return { error: 'Keep the change under ' + limit.toLocaleString() + ' characters.' };
      const query = new URLSearchParams({ [command]: '' });
      if (command === 'suggest') query.set('agent', scope.agentId);
      return { href: '/settings/personal?' + query, coaching: rest };
    }
    case 'status': return { panel: 'status' };
    case 'agents': return { panel: 'agents' };
    case 'board': return { href: '/board' };
    case 'settings': return { href: '/settings' };
    default: return { error: 'Unknown Koup command. Type / to see available commands.' };
  }
}
