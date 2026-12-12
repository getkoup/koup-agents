import type { Brief, BriefDays, BriefSettings } from './api';

export const DAYS_LABEL: Record<BriefDays, string> = { daily: 'Every day', weekdays: 'Weekdays', monday: 'Mondays' };
export const isDays = (v: string | null): v is BriefDays => v === 'daily' || v === 'weekdays' || v === 'monday';
export const isTime = (v: string | null): v is string => !!v && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export function isZone(v: string | null): v is string {
  if (!v || (v !== 'UTC' && !v.includes('/'))) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return true; } catch { return false; }
}
export const localZone = (): string => {
  const z = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isZone(z) ? z : 'UTC';
};
export function zoneOptions(current: string): string[] {
  const all = Intl.supportedValuesOf('timeZone').filter(isZone);
  return [...new Set([current, localZone(), 'UTC', ...all])];
}
export const zoneName = (z: string): string => z.split('/').pop()!.replace(/_/g, ' ');

export const scheduleText = (b: Pick<BriefSettings, 'days' | 'time' | 'timezone'>): string => `${DAYS_LABEL[b.days]} at ${b.time}, ${zoneName(b.timezone)} time`;

/** A moment on the schedule's own clock, so it matches the time that was chosen. */
export const inZone = (iso: string, timeZone: string): string =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });

export function briefState(b: Brief): { tone: 'ok' | 'neutral' | 'lock'; label: string; line: string } {
  if (b.status === 'paused') {
    return b.pauseReason === 'access'
      ? { tone: 'lock', label: 'Paused', line: 'Paused because access changed' }
      : { tone: 'neutral', label: 'Paused', line: 'Paused until someone resumes it' };
  }
  return { tone: 'ok', label: 'Active', line: b.nextRunAt ? `Next ${inZone(b.nextRunAt, b.timezone)}` : 'Active' };
}

const day = (date: string, o: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', ...o });
export const shortDay = (date: string) => day(date, { month: 'short', day: 'numeric' });
export const weekDay = (date: string) => day(date, { weekday: 'short', month: 'short', day: 'numeric' });
export const range = (from: string, to: string) => `${shortDay(from)} to ${shortDay(to)}`;

export const count = (n: number) => n.toLocaleString();
export function cash(n: number | null, currency: string | null): string {
  if (n === null) return '-';
  const digits = Math.abs(n) >= 1000 ? 0 : 2;
  if (!currency) return n.toLocaleString(undefined, { maximumFractionDigits: digits });
  try {
    return n.toLocaleString(undefined, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
  } catch { return `${currency} ${n.toLocaleString(undefined, { maximumFractionDigits: digits })}`; }
}
export function wait(minutes: number | null): string {
  if (minutes === null) return '-';
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const h = Math.floor(minutes / 60), m = Math.round(minutes % 60);
  if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
export const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);
