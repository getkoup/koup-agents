# Local Koup Agents releases

[Project board](PROJECT_BOARD.md) · [Feature sequence](product-board/program.md) · [Operating guide](product-board/operations.md)

Run these commands from the current Koup Agents checkout. Open as many versions as needed. The active branch, work in progress, local sign-in and services stay in place. The command only reads committed source. It never runs old application code.

| Goal | Command |
| --- | --- |
| List annotated releases with commit, last migration file and notes | `bun run releases` |
| Open an independent copy of the baseline | `bun run releases open v0.1.0` |
| Compare two existing tags | `bun run releases diff VERSION_A VERSION_B` |
| Make a verified Git bundle of a tag and its commit history | `bun run releases backup v0.1.0` |

Open prints a new temporary folder. Use that path for inspection. Each invocation gets a separate directory with tracked files, including the dependency lock and migrations. The folder contains no Git history, uncommitted work or local environment settings. It may be cleared by the operating system. Return to the original directory to keep developing. Always run the helper from a checkout that includes it.

## Version record

| Tag | Commit | What it preserves |
| --- | --- | --- |
| `v0.1.0` | `b31c5a4` | Pre-program baseline, migrations through 0010, reviewed local chat, specialist workflows, saved artifacts, dashboards, settings and product decisions. No claim of live external execution. |
| `v0.1.1` | `9fc0f02` | Release listing, isolated source copies, diff and backup. Two tests with 20 assertions, strict TypeScript and [independent review](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3Ab29f44ce-963c-402a-b66b-b783b3a9e59b) passed. |

## Recovery and limits

Backup writes under the ignored `.run/releases/` directory and verifies the Git bundle locally. Each backup has its own directory. Preserve the bundle on a separate approved backup volume for protection against disk loss. Treat it as private project history. To recover in an empty directory, initialize a new repository and fetch just the local file's tag. Replace BUNDLE_PATH with its absolute path.

```sh
git init
git fetch BUNDLE_PATH refs/tags/v0.1.0:refs/tags/v0.1.0
git switch -c recovered-v0.1.0 v0.1.0
```

Check the tagged commit against the table. Tags and bundles do not restore client records, secrets, Hermes sessions, provider accounts or installed profiles. A repeatable SQL function can change even when a migration filename stays the same. For a historical runtime test use the matching lockfile, a separate database with fixtures, isolated ports, a fresh browser profile and a separate Hermes environment. Keep delivery and timers off. Never point an old migration or seed at the current workspace or the protected copy.

## Releasing a batch

1. Verify the integrated commit and record the independent review and applicable user checks on the board. Include schema and profile dependencies and any external limitations.
2. Fast-forward local main to the accepted target. Give each release a new annotated `vMAJOR.MINOR.PATCH` tag. Never move an existing tag. Keep unreleased work on integration branches.
3. Back up the tag. Confirm the listed SHA and open a fresh copy. Record the version in this guide. For defects, preserve the original tag and make a new corrective release.

## Installed Hermes instructions

Run `bun run hermes:install --check-instructions` from the checkout that will be used. It only lists differences. After confirming the target and backing up custom work, the explicit `--instructions-only` install mode changes existing Koup profiles. It creates a private `SOUL.md.backup-<id>` in each affected profile before writing anything and prints the suffix when it finishes. Check the list again after installation. The command leaves the scheduler, configuration, environment files and existing provider sessions alone.

A source rollback does not change these profiles. For a matching historical instruction set, compare against the backup files first. Restoring an external profile is a separate operation requiring explicit approval. If a write fails, check the affected profiles against the backup set before retrying. Instruction refresh replaces files per profile and is not a transaction across profiles.
