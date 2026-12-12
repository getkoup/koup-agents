import { isZone } from '../briefs/format';
import type { AgentId, Client } from '@koup-agents/contracts';

export const COMMANDS = [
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
type CommandResult = { panel: Panel; client?: string } | { href: string; coaching?: string } | { error: string };
type Scope = { clients: Client[]; clientId: string; agentId: AgentId };

function exactClient(text: string, clients: Client[]) {
  const normalized = text.trim().replace(/^["']|["']$/g, '').toLowerCase();
  return clients.find(c => c.name.toLowerCase() === normalized || c.id === normalized || String(c.ordinal) === normalized.replace(/^#/, ''));
}

function mentionedClient(input: string, clients: Client[]) {
  const text = input.toLowerCase();
  const number = text.match(/#\d+\b/)?.[0];
  if (number) return exactClient(number, clients);
  return [...clients].sort((a, b) => b.name.length - a.name.length).find(c => {
    const name = c.name.toLowerCase();
    const start = text.indexOf(name);
    return start >= 0 && !/\w/.test(text[start - 1] ?? '') && !/\w/.test(text[start + name.length] ?? '');
  });
}

const routine = /\b(?:daily|every\s+(?:day|morning|evening|weekday|monday)|weekdays?|mondays?)\b/i;
const scheduleIntent = /\b(?:schedule|send|deliver|show|prepare|create|generate|set up)\b/i;
const clock = /(?:--time\s+|\bat\s+|@)(\d{1,2})(?::(\d{2}))?\s*([ap]m)?\b(?!:)/i;
const unknownClient = 'Choose a client you can access, or use /schedule to pick one.';

function schedule(input: string, scope: Scope, explicit: boolean): CommandResult {
  const query = new URLSearchParams({ new: '1' });
  const selected = scope.clients.find(c => c.id === scope.clientId);
  let client = mentionedClient(input, scope.clients);
  if (explicit) {
    if (/--(?!time\b|tz\b|period\b|repeat\b)\w/i.test(input) ||
        /--(?:repeat|period)\b(?!\s+(?:daily|weekdays?|mondays?)\b)/i.test(input)) {
      return { error: 'Use --time HH:mm, --tz Area/City and --repeat daily, weekdays or monday.' };
    }
    const title = input.split(/\s*--(?:time|tz|repeat|period)\b/i)[0].trim();
    const short = title.split(routine)[0].split(/\bat\s+\d|@\d/i)[0].trim();
    client = exactClient(title, scope.clients) ?? (short ? exactClient(short, scope.clients) : selected);
    if (short && !client) return { error: unknownClient };
  } else {
    if (!client && /#\d+\b/.test(input)) return { error: unknownClient };
    if (!client && /\b(?:this|that|it|my client|me)\b/i.test(input)) client = selected;
  }
  if (client) query.set('client', client.id);
  query.set('days', /\bmondays?\b/i.test(input) ? 'monday' : /\bweekdays?\b/i.test(input) ? 'weekdays' : 'daily');
  const at = input.match(clock) ?? input.match(/\b(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/i);
  if (at) {
    const [, hour, minute = '00', period] = at;
    let h = Number(hour);
    if ((period && (h < 1 || h > 12)) || h > 23 || Number(minute) > 59) return { error: 'Enter a valid time, such as 08:30 or 2 pm.' };
    if (period) h = h % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
    query.set('time', String(h).padStart(2, '0') + ':' + minute);
  } else if (/--time\b/i.test(input)) return { error: 'Use --time HH:mm, for example --time 08:30.' };
  const zone = input.match(/--tz\s+(\S+)/i)?.[1] ?? input.match(/\b(?:[A-Za-z_]+\/[A-Za-z_/+-]+|UTC|IST)\b/i)?.[0];
  if (zone) {
    const timezone = zone.toUpperCase() === 'IST' ? 'Asia/Kolkata' : zone.toUpperCase() === 'UTC' ? 'UTC' : zone;
    if (!isZone(timezone)) return { error: 'Choose an IANA time zone such as America/Denver or Asia/Kolkata.' };
    query.set('zone', timezone);
  } else if (/--tz\b/i.test(input)) return { error: 'Use --tz Area/City, for example --tz America/Denver.' };
  return { href: '/briefs?' + query };
}

/** Commands open views and confirmation forms. No command executes a shell or writes a schedule. */
export function parseCommand(text: string, scope: Scope, terminal = false): CommandResult | null {
  const input = text.trim();
  if (!input.startsWith('/') && !terminal) {
    const requestedBrief = /\b(?:brief(?:ing)?s?|reports?|recap|summary)\b/i.test(input);
    const wantsDelivery = /\b(?:schedule|send|deliver|set up)\b/i.test(input);
    const recurring = routine.test(input);
    const timed = clock.test(input);
    const brief = requestedBrief && (wantsDelivery || timed) && (recurring || /\bschedule\b/i.test(input) && timed);
    const followUp = recurring && timed && (mentionedClient(input, scope.clients) ||
      /\b(?:this|that|it|me)\b|^schedule\s+(?:daily|every)\b/i.test(input));
    return scheduleIntent.test(input) && (brief || followUp) ? schedule(input, scope, false) : null;
  }
  const [, name, rest = ''] = input.match(/^\/?(\S+)(?:\s+([\s\S]*))?$/) ?? [];
  switch (name?.toLowerCase()) {
    case 'brief': {
      const client = rest ? exactClient(rest, scope.clients) : scope.clients.find(c => c.id === scope.clientId);
      if (rest && !client) {
        return { error: 'Choose an accessible client by name or number, or use /brief.' };
      }
      return { panel: 'brief', client: client?.id };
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
