export const BOOKING_STATUSES = ['confirmed', 'showed', 'new', 'cancelled', 'noshow', 'invalid'] as const;
export type BookingStatus = typeof BOOKING_STATUSES[number];
