# Koup Agents releases

[Project board](PROJECT_BOARD.md) · [Release process](product-board/release-process.md) · [Feature sequence](product-board/program.md) · [Operating guide](product-board/operations.md)

## Unreleased

**Draft · not tagged · not production-ready.** The Mira intelligence build on top of `v0.3.15`. No version number, tag, activation or deployment. [How Mira and the agents work](MIRA.md) is the full description.

- **Mira.** Mira reads data with her own tools and asks specialists with `ask_specialist`, which waits for the answer and keeps it internal. `route_to_agent` is no longer granted. Every chat run starts fresh with the access-checked conversation as context. No model session is resumed.
- **Prompts.** Seven prompt layers around a fixed Koup core. The Owner edits the shared and agent prompts in **Settings → Prompts**, with versions, restore, a basic phrase check and **Test this prompt**, which runs a draft once without saving it, posting to a chat or learning from it.
- **Knowledge and business rules.** Versioned definitions and rules for the agency or one client, with client overrides and restore. They replace reporting rules, shared chat workflows and named calculations.
- **Learning.** After a correction, Mira or the Account Analyst may propose one lasting change. It waits in **Settings → Learning inbox** for approval, editing or a decline with a reason, and can be undone. The pending count shows on the sidebar's Settings entry.
- **Corrections.** Every visible answer can be corrected, including Mira's own data answers. The access checks still apply.
- **Clean start.** Legacy chat workflows and named calculations are not carried over. Legacy reporting choices become agency business rules. The legacy tables stay in place, unused.
- **Upgrade.** Back up the database. Apply migrations `0019`–`0027`, then replay every repeatable file in order (`bun run db:migrate`). Re-render the Hermes profiles (`bun hermes:install`) so the MCP timeout is 300 seconds and Mira and the Account Analyst have 24 turns. See [Upgrade](MIRA.md#upgrade).
- **Rollback.** Restore the pre-upgrade backup. In-place rollback to `v0.3.15` is not supported.
- **Known limits.** The prompt check only matches phrases. Workflow rules apply by meaning, not an exact phrase. Calculations have no signed preview before publishing, and only the Owner can propose them. The `mcp.test.ts` "change flow" test fails as it did on `v0.3.15`. Evals have run on synthetic fixture clients only. See [Known limits](MIRA.md#known-limits).

## Batch B release notes

**13 December 2026 · `v0.3.0` · `a590032..5984e27`.** Independent Astra review passed all 73 commits and 98 changed files. The reviewer fast-forwarded local `main` to `5984e271192d113b97c289a01576eb40c2125007`, verified a clean tree and created annotated tag `v0.3.0`. [Final review evidence](product-board/progress.md#batch-b-at-5984e27) includes the delegated smoke checks. [Certify and merge the verified v0.3.0 release locally](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3A8b517775-42ab-42bb-8db8-6686249a4943).

- **Scope.** Client switching and chat continuity, corrections and private preferences, effective access and source status, and private Library pins. The tagged source includes the original restart guide and reporting audit. These release notes and the updated handoff came later.
- **Checks.** Five typechecks, frozen Next.js and MCP builds, 445/445 isolated tests and 170/170 rollback-only HTTP checks passed. Fable found no blockers during [desktop and phone checks](product-board/progress.md#fable-qa-and-follow-ups). GHL freshness remains unknown and Square collections unavailable.
- **Backup.** The reviewer verified complete Git history in `.run/releases/v0.3.0-2zSEjQ/v0.3.0.bundle` in the release checkout. An independent inspection copy matched all 352 tracked files and their Git modes.
- **Recovery.** Local development had migrations `0014` and `0015` and repeatable SQL `36`. Returning to `v0.2.0` restores source only. It leaves the database, SQL functions, installed profiles and running services unchanged. See [recovery limits](#recovery-and-limits).
- **Private push.** The test app ran `5984e27` locally. By the [13 December handoff](START_HERE.md), private GitHub `main` included later documentation at `dac3bca` and annotated `v0.3.0` still pointed to `5984e27`. No deployment accompanied the push. Check the [repository refs](https://github.com/getkoup/koup-agents) and [live board](https://github.com/orgs/getkoup/projects/3) for current status.

## Batch A release notes

**13 December 2026 · `v0.2.0` · `9fc0f02..a590032`.** After a PASS, the independent Astra reviewer merged the exact candidate into local `main` and created the annotated tag at `a5900325be72bdde500c6c4d096863e5276490a8`. The source bundle was verified. The [approved private push](PROJECT_BOARD.md#released-source) included the three tags through `v0.2.0`. The [local test app](product-board/progress.md#earlier-batch-b-evidence) was observed separately.

- **Changes.** Direct authorized booking counts, local calendar days, follow-ups that retain permitted context and a separate audited chat read for Owner support. See the [project board](PROJECT_BOARD.md).
- **Checks.** All 334 tests passed across runtime (137), web (131) and selected MCP, installer and release tests (66 combined). All five workspaces passed typechecking. The MCP and production web builds with frozen dependencies passed, as did follow-up and privacy checks. Fable completed the delegated desktop and phone checks. The user did not personally test this release. See [detailed results](product-board/progress.md#batch-a-at-a590032).
- **Local setup.** The Agents database reached migrations `0011`–`0013` with updated repeatable SQL. Existing Hermes instructions were refreshed earlier using the approved backup process. GHL freshness remains unverified and Square remains unavailable.
- **Recovery limits.** The bundle restores tagged source and history only. Returning to `v0.1.1` does not undo migrations, restore earlier SQL functions, roll back installed profiles or switch running processes. Database recovery requires a separate compatible backup. Profile recovery requires the matching instruction backups and explicit approval. Verify the running revision separately.

## Inspect a release

Run these commands from a Koup Agents checkout with the release helper (`v0.1.1` or later). Open as many versions as needed. The active branch, work in progress, local sign-in and services stay in place. The helper reads committed source without running old application code.

| Goal | Command |
| --- | --- |
| List annotated releases with commit, last migration file and notes | `bun run releases` |
| Open an independent copy of Batch A | `bun run releases open v0.2.0` |
| Compare Batch A with the preceding release | `bun run releases diff v0.1.1 v0.2.0` |
| Make a verified Git bundle of Batch A and its commit history | `bun run releases backup v0.2.0` |

Open prints a new temporary folder. Use that path for inspection. Each invocation gets a separate directory with tracked files, including the dependency lock and migrations. The folder contains no Git history, uncommitted work or local environment settings. It may be cleared by the operating system. Return to the original directory to keep developing. Always run the helper from a checkout that includes it.

## Version record

| Tag | Commit | What it preserves |
| --- | --- | --- |
| `v0.1.0` | `b31c5a4` | Pre-program baseline, migrations through 0010, reviewed local chat, specialist workflows, saved artifacts, dashboards, settings and product decisions. No claim of live external execution. |
| `v0.1.1` | `9fc0f02` | Release listing, isolated source copies, diff and backup. Two tests with 20 assertions, strict TypeScript and [independent review](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3Ab29f44ce-963c-402a-b66b-b783b3a9e59b) passed. |
| `v0.2.0` | `a590032` | Batch A through migration `0013`. [Review the final A build and merge the verified version locally](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3A8ee9c6f0-fadd-4e6e-9ec6-59873c6f4b54) passed. |
| `v0.3.0` | `5984e27` | [Batch B](#batch-b-release-notes) through migration `0015` and repeatable SQL `36`. Local tag and verified bundle. |
| `v0.3.1` | `6147dcb` | 13 December 2026 · [Permitted Analyst discovery and guidance](product-board/progress.md#analyst-discovery). Private push and Git bundle verified. No UI, SOUL, schema or grant changes. |
| `v0.3.2` | `27d6de4` | 13 December 2026 · [Opt-in booking comparisons](product-board/progress.md#booking-comparisons). Direct counts unchanged. Private push and complete-history Git bundle verified. |
| `v0.3.3` | `305217e` | 13 December 2026 · [Campaign follow-ups and versioned money definitions](product-board/progress.md#analyst-evidence). Independent Opus review passed. Private push verified and Git bundle archived. |
| `v0.3.4` | `70cb1ec` | 13 December 2026 · [Answer sources and confidence](product-board/progress.md#answer-evidence). Independent Opus review passed. Private push and recovery verified. |
| `v0.3.5` | `1b1d0d4` | 13 December 2026 · [Daily DM bookings by UTC day](product-board/progress.md#daily-dm-bookings). Independent review passed. Private push and local Git bundle verified. |
| `v0.3.6` | `2743caa` | 13 December 2026 · [Daily analysis and booking coverage](product-board/progress.md#daily-analysis). Independent Opus review passed. Private push, full Git bundle and recovery verified. |
| `v0.3.7` | `21a5a96` | 13 December 2026 · [Stop a chat investigation](product-board/progress.md#chat-stop). Independent review passed. Private push and recovery from the full Git bundle verified. |
| `v0.3.8` | `b076e40` | 13 December 2026 · [Platform fixtures and evidence follow-ups](product-board/progress.md#platform-fixture-evidence). Independent review, fixture regeneration, private push and bundle recovery passed. |
| `v0.3.9` | `76f9ce7` | 13 December 2026 · [Sales timing and booking evidence](product-board/progress.md#sales-and-booking-evidence). Independent review, private push and bundle recovery passed. |
| `v0.3.10` | `dfceaf7` | 13 December 2026 · [Pricing coverage and follow-ups](product-board/progress.md#pricing-coverage). Independent review, private push and full recovery passed. |
| `v0.3.11` | `b73e791` | 13 December 2026 · [Owner reporting defaults, preview and restore](product-board/progress.md#owner-teaching). Independent continuity recheck, isolated Chrome checks, private push and full recovery passed. No activation or deployment. |
| `v0.3.12` | `d0fa9da` | 13 December 2026 · [Shared chat workflows](product-board/progress.md#shared-chat-workflows). Independent review and session recheck, private push and bundle recovery passed. No activation or deployment. |
| `v0.3.13` | `eb40290` | 13 December 2026 · [Review a corrected answer](product-board/progress.md#correction-review). Independent review, 681 isolated tests and the same-tab reload recheck passed. Private push and full recovery verified. No activation or deployment. |
| `v0.3.14` | `5b73ab7` | 13 December 2026 · [Daily performance review](product-board/progress.md#daily-performance-review). Independent review, signed-in scripted journey and 707 isolated tests passed. Private push and recovery verified. No activation or deployment. |

**Rollout from v0.3.9 onward.** Reapply [30_views.sql](../packages/db/repeatable/30_views.sql) then [90_grants.sql](../packages/db/repeatable/90_grants.sql) before activating either runtime or MCP. Both readers need the internal `reply_key` on contacts and messages. See [verification and limits](product-board/progress.md#sales-and-booking-evidence).

**Rollout for v0.3.11.** Keep the prior runtime until numbered migrations through [0016](../packages/db/migrations/0016_reporting_rules.sql) are in place. Then replay all repeatables in order, including 30 and 90, before activating either the new runtime or MCP.

**Rollout for the unreleased build.** See [Upgrade](MIRA.md#upgrade). The steps for v0.3.11 to v0.3.15 describe the earlier rule features, which this build replaces.

**Rollout for v0.3.12 through v0.3.14.** Correction review and daily performance review added no migration. Keep the prior compatible build until migrations through [0017](../packages/db/migrations/0017_chat_workflows.sql) and all [repeatables](../packages/db/repeatable) have run in order, including 30 then 90. Complete this before starting either runtime or MCP. Even an ordinary question can require a workflow lookup.

## Recovery and limits

Backup writes under the ignored `.run/releases/` directory and verifies the Git bundle locally. Each backup has its own directory. Preserve the bundle on a separate approved backup volume for protection against disk loss. Treat it as private project history. To recover Batch A in an empty directory, initialize a new repository and fetch just the local file's tag. Replace BUNDLE_PATH with the absolute path to the verified `v0.2.0` bundle.

```sh
git init
git fetch BUNDLE_PATH refs/tags/v0.2.0:refs/tags/v0.2.0
git switch -c recovered-v0.2.0 v0.2.0
git rev-parse HEAD
```

Check the tagged commit against the table. Tags and bundles do not restore client records, secrets, Hermes sessions, provider accounts or installed profiles. A repeatable SQL function can change even when a migration filename stays the same. For a historical runtime test use the matching lockfile, a separate database with fixtures, isolated ports, a fresh browser profile and a separate Hermes environment. Keep delivery and timers off. Never point an old migration or seed at the current workspace or the protected copy.

## Releasing a batch

1. Follow the [release process](product-board/release-process.md). Record the integrated commit, automated results, applicable Fable checks and independent verdict. Include schema and profile dependencies and any external limitations.
2. Only the independent release reviewer may fast-forward local `main` to the exact reviewed commit after all checks pass. Give each release a new annotated `vMAJOR.MINOR.PATCH` tag. Never move an existing tag. Keep unreleased work on integration branches.
3. Back up the tag. Confirm the listed SHA and open a fresh copy. Record the version in this guide. For defects, preserve the original tag and make a new corrective release.
4. The coordinator handles [routine non-force pushes](product-board/release-process.md#approval-boundary) of reviewed `main` and new version tags to private `getkoup/koup-agents`, plus related status, evidence and closure updates, without repeated confirmation.

## Installed Hermes instructions

From the unreleased build on, `SOUL.md` is a one-line identity stub. Each agent's instructions are versioned prompts in the database, assembled for every run. The commands below still compare and refresh that stub.

Run `bun run hermes:install --check-instructions` from the checkout that will be used. It only lists differences. After confirming the target and backing up custom work, the explicit `--instructions-only` install mode changes existing Koup profiles. It creates a private `SOUL.md.backup-<id>` in each affected profile before writing anything and prints the suffix when it finishes. Check the list again after installation. The command leaves the scheduler, configuration, environment files and existing provider sessions alone.

A source rollback does not change these profiles. For a matching historical instruction set, compare against the backup files first. Restoring an external profile is a separate operation requiring explicit approval. If a write fails, check the affected profiles against the backup set before retrying. Instruction refresh replaces files per profile and is not a transaction across profiles.
