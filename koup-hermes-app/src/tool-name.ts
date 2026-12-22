/** The name of a tool as people read it. Hermes writes GMAIL_CREATE_EMAIL_DRAFT, which is "create email draft" in Gmail. */
export function toolName(tool: string, app = "") {
  if (!/^[A-Z][A-Z0-9_]+$/.test(tool)) return tool.replaceAll("_", " ");
  const [first = "", ...rest] = tool.split("_"), same = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  let from = 0, start = "";
  for (const [index, part] of [first, ...rest].entries()) { start += part.toLowerCase(); if (start === same(app)) { from = index + 1; break; } }
  const words = [first, ...rest].slice(from);
  return (words.length ? words : [first, ...rest]).join(" ").toLowerCase();
}
