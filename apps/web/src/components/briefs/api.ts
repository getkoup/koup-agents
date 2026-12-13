import { request } from '@/lib/api';

// Mirrors apps/runtime/src/briefs.ts.
export type BriefDays = 'daily' | 'weekdays' | 'monday';
export interface Pair { current: number; previous: number }
export interface BriefReportInfo {
  id: string; status: 'running' | 'ready' | 'failed'; trigger: 'schedule' | 'manual'; error: string | null;
  startedAt: string; finishedAt: string | null; unread: boolean;
}
export interface Brief {
  id: string; mine: boolean; recipient: { id: string; name: string }; client: { id: string; name: string };
  days: BriefDays; time: string; timezone: string; periodDays: 7 | 14; includeMeta: boolean; includeSales: boolean;
  status: 'active' | 'paused'; pauseReason: 'user' | 'access' | null; nextRunAt: string | null;
  access: { ok: boolean; meta: boolean; sales: boolean }; lastReport: BriefReportInfo | null; updatedAt: string;
}
export interface Recipient { id: string; name: string; me: boolean; analyst: boolean; meta: boolean; sales: boolean; clients: { id: string; name: string }[] }

export interface Unavailable { state: 'unavailable'; reason: 'access' | 'off' | 'source' | 'error'; message: string }
export type Section<T> = ({ state: 'ready' } & T) | Unavailable;
export interface Breakdown extends Pair { label: string; items: (Pair & { label: string })[] }
export interface BookingsData {
  pricing?: { amountCents:Pair; priced:Pair };
  bookings: Pair; contacts: Pair; cancelled: Pair; byService: Breakdown[]; bySource: Breakdown[];
  byDay: { date: string; bookings: number; previousDate: string; previousBookings: number }[];
}
export interface AdNumbers { spend: Pair; leads: Pair }
export interface AdsData extends AdNumbers {
  partial?: boolean;
  currency: string | null; bookings: Pair | null;
  campaigns: (AdNumbers & { label: string; ads: (AdNumbers & { label: string })[] })[];
}
export interface ReplyStats { contacts: number; reached: number; within5m: number; within1h: number; medianMinutes: number | null }
export interface ResponseData {
  current: ReplyStats; previous: ReplyStats; delayed: { contact: string; createdAt: string; minutes: number | null }[]; delayedTotal: number;
}
export interface BriefContent {
  version: 1; clientName: string; headline: string; unchangedData: boolean;
  period: { from: string; to: string; previousFrom: string; previousTo: string; days: number };
  bookings: Section<BookingsData>; ads: Section<AdsData>; response: Section<ResponseData>;
}
export interface BriefReport extends BriefReportInfo { briefId: string; content: BriefContent | null }

export interface BriefSettings { days: BriefDays; time: string; timezone: string; periodDays: 7 | 14; includeMeta: boolean; includeSales: boolean }
export type BriefCreate = BriefSettings & { recipientId?: string; clientId: string };

export const briefsApi = {
  list: (scope: 'mine' | 'team' = 'mine') => request<{ briefs: Brief[] }>('GET', '/briefs', { query: { scope: scope === 'team' ? 'team' : undefined } }),
  options: () => request<{ recipients: Recipient[] }>('GET', '/briefs/options'),
  get: (id: string) => request<{ brief: Brief; reports: BriefReportInfo[]; reportsPrivate: boolean }>('GET', `/briefs/${id}`),
  report: (id: string) => request<BriefReport>('GET', `/briefs/reports/${id}`),
  create: (b: BriefCreate) => request<Brief>('POST', '/briefs', { body: b }),
  update: (id: string, b: Partial<BriefSettings>) => request<Brief>('PATCH', `/briefs/${id}`, { body: b }),
  pause: (id: string) => request<Brief>('POST', `/briefs/${id}/pause`, { body: {} }),
  resume: (id: string) => request<Brief>('POST', `/briefs/${id}/resume`, { body: {} }),
  run: (id: string) => request<{ report: BriefReportInfo }>('POST', `/briefs/${id}/run`, { body: {} }),
  remove: (id: string) => request<{ ok: true }>('DELETE', `/briefs/${id}`),
};
