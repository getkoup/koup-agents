import { Resolver } from "node:dns/promises";

/** Mail services almost everyone uses. They need no look-up, and a typing mistake in one of them is found. */
const KNOWN = ["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.co.in", "yahoo.co.uk", "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "zoho.com", "zohomail.com", "zohomail.in", "gmx.com", "gmx.net", "mail.com", "email.com", "fastmail.com", "hey.com", "tutanota.com", "rediffmail.com", "yandex.com"];
/** How many letters are wrong, missing, extra or swapped. */
function apart(a: string, b: string) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    rows[i]![j] = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + Number(a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i]![j] = Math.min(rows[i]![j]!, rows[i - 2]![j - 2]! + 1);
  }
  return rows[a.length]![b.length]!;
}
/** The domain someone probably meant, such as gmail.com for gmial.com. Short names are left out, because too many real ones are close to them. */
export const meant = (domain: string) => KNOWN.includes(domain) ? null : KNOWN.find((known) => known.length >= 8 && apart(domain, known) === 1) ?? null;

const resolver = new Resolver({ timeout: 2500, tries: 2 });
/** Says in plain words what is wrong with an address, or nothing when it looks right. It cannot know whether the mailbox itself exists. */
export async function emailProblem(email: string, look = (domain: string) => resolver.resolveMx(domain)) {
  const [name = "", domain = ""] = email.trim().toLowerCase().split("@"), better = meant(domain);
  if (better) return `Did you mean ${name}@${better}?`;
  if (KNOWN.includes(domain)) return null;
  try { if ((await look(domain)).some((row) => row.exchange && row.exchange !== ".")) return null; }
  // Only a clear "there is none" counts. Without internet the address is accepted.
  catch (error) { if (!["ENOTFOUND", "ENODATA"].includes((error as { code?: string }).code ?? "")) return null; }
  return `${domain} cannot receive emails. Check the address.`;
}
