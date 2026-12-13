export const MAX_INSTRUCTIONS = 6000;

const normalizedLines = (text: string) => text.split('\n').map((line) => line.trim()).join('\n');

// A correction from chat may span several lines. Keep the whole draft editable, even when it needs shortening.
export function withCorrection(instructions: string, correction: string) {
  const addition = correction.trim();
  if (!addition || `\n${normalizedLines(instructions)}\n`.includes(`\n${normalizedLines(addition)}\n`)) return instructions;
  const separator = instructions && !instructions.endsWith('\n') ? '\n' : '';
  return instructions + separator + addition;
}

// The shared editor can only insert a rule that fits.
export function appendRule(instructions: string, rule: string): string | null {
  const next = withCorrection(instructions, rule);
  return next !== instructions && next.length <= MAX_INSTRUCTIONS ? next : null;
}
