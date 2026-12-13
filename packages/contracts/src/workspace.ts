// Only known components and typed data cross the rendering boundary.
export const UPLOAD_DIMENSIONS = ['stage','variation','offer'] as const;
export const BOOKING_DIMENSIONS = ['source','service','status','day'] as const;
export type UploadDimension = typeof UPLOAD_DIMENSIONS[number];
export type BookingDimension = typeof BOOKING_DIMENSIONS[number];
export interface GroupRow { key: string; count: number; amount: number; missing: number }
// booking_breakdown by day only: DM-labelled counts, structured USD value and unpriced DM bookings per observed UTC day.
export interface BookingDayGroup extends GroupRow { dm: number; dmValue: number; dmMissing: number }
interface Overview {
  client: string; dimension: UploadDimension | BookingDimension;
  groups: GroupRow[]; groupCount: number; total: number; amount: number;
  missing: number; offset: number; nextOffset: number | null;
}
export interface BookingOverview extends Overview {
  name: 'booking_breakdown'; from: string; to: string; dm: number; dmValue: number; dmMissing: number; unlabeled: number;
  groups: (GroupRow & Partial<Pick<BookingDayGroup,'dm'|'dmValue'|'dmMissing'>>)[];
}
export interface UploadOverview extends Overview {
  name: 'creative_uploads'; pending: number; pendingFiles: number; attention: number; uploaded: number;
  production: number; untracked: number;
}
export type ReportOverview = BookingOverview | UploadOverview;
export interface TaskRecord {
  id: string; title: string; stage: string; variation: string | null; category: string | null;
  offer: string | null; files: number; planned: number; created: string; assigned: string | null;
  completed: string | null; upload: string; queued: string | null; due: string | null; priority: string | null;
  uploaded: string | null; verification: string | null; attention: string | null; verified: string | null;
  assets: { name: string | null; status: string | null; upload: string | null }[] | null;
}
export interface BookingRecord {
  id: string; created: string; starts: string | null; service: string | null; source: string | null; status: string;
  value: number | null; category: string | null; calendar: string | null; createdBy: string | null;
  contact: null | { key: string; source: string | null; tags: string[] | null; city: string | null; state: string | null;
    country: string | null; created: string | null; campaign: string | null; ad: string | null };
}
export interface RecordPage<T> { rows: T[]; offset: number; nextOffset: number | null }
export type SourcePage = RecordPage<TaskRecord | BookingRecord>;
