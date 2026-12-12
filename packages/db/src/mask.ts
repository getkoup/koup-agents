// Shared second masking pass (SPEC 6) on free-text values. The SQL view already masks emails, phones, links and the contact's
// own name; this pass catches what Postgres regexes miss (Unicode spaces inside numbers) and any run of 7+ digits.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /\+?\d[\d\s().-]{6,}\d/gu;
const DIGITS = /\d(?:[\s().-]?\d){6,}/gu;
export function maskDigits(s: string): string {
  return s.replace(EMAIL, '[email]').replace(PHONE, '[phone]').replace(DIGITS, '[number]');
}
