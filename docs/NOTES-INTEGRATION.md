# Integration notes (for the design agent)

Functional findings in UI files owned by the design agent. The integration lead no longer edits these files.

## Changes already made in design-owned files

- `apps/web/src/components/Shell.tsx`, line 14 (`Avatar`): initials are now built from the first word of the name, with any `(...)` suffix removed. Before this fix, a seeded name like "Asha (Account manager)" rendered as "A(". Keep this behavior in the redesign: use one letter from the first word and ignore text in parentheses.

## Changes made outside the owned paths (FYI)

- `apps/web/next.config.ts`: added `agentRules: false` and `experimental: { agentUpgrade: false }` so Next 16 stops generating `apps/web/AGENTS.md`. The generated file was deleted.

## API facts on real data that the UI should handle

- Ad and campaign `status` is always `null` in the real source, and ad-set status is `null` for about half of the rows. Show "unknown" or a dash, not "paused".
- Budgets are whole currency units (USD). For example, `15` means 15.00 USD/day. Do not divide by 100.
- `ad_breakdown` rows now include `last_spend_date`, which tells you which ads are effectively live.
- When the kill switch is on, starting work returns error code `kill_switch`. This covers new messages, `POST /daily-runs` and client-group posts. Show the switch's reason instead of a generic error.
- Only the kill-switch holder can toggle it. Everyone else gets 403, and the denied attempt is audited.
- Completing a human task accepts a `note` and an optional `handoffTo`. The note and the original brief are passed to the next agent, so a note of "done" is enough.
- Only someone with the right level for that human task can complete it. A second completion returns 409.
- Approving or rejecting a change returns 403 when the person's approval power does not cover it. For example, `requiredPower: all` lets only Maya and Omar decide. Hide or disable the buttons using the approval data.
- The image ads agent writes image prompts only. No image file exists, so do not show an empty image slot.
