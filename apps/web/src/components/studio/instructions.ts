export const MAX_INSTRUCTIONS = 6000;

// A rule is ordinary, editable text in the shared instructions, included in the version diff.
export function appendRule(instructions: string, rule: string): string | null {
  if (instructions.split('\n').some((line) => line.trim() === rule)) return null;
  const separator = instructions && !instructions.endsWith('\n') ? '\n' : '';
  const next = instructions + separator + rule;
  return next.length <= MAX_INSTRUCTIONS ? next : null;
}
