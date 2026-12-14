# Koup Agents (prototype)

**[START HERE · Resume work on Koup Agents](docs/START_HERE.md)** for current priorities, ownership, checks and release boundaries. The setup commands below change local state.

An agency agent team that runs on local Hermes profiles. It reads a masked, read-only view of the Koup production copy. Workspace changes persist locally. External changes to Meta, GHL and WhatsApp are simulated.

Start with the [personal agents and Owner guide](docs/PERSONAL_AGENTS.md). [How Mira and the agents work](docs/MIRA.md) describes the current build: Mira's tools and delegation, prompt layers, knowledge, business rules, learning, the upgrade steps and the known limits. It is unreleased; see the [draft release notes](docs/RELEASES.md#unreleased). The [original specification](docs/SPEC.md) covers the underlying agency workflows.

The [dashboard and connector guide](docs/DASHBOARDS.md) explains how a saved view queries data for each reader.

Read the [artifact guide](docs/ARTIFACTS.md), [agent setup guide](docs/AGENT_SETTINGS.md) and [data accuracy guide](docs/DATA_ACCURACY.md) for the main user flows and data limitations. The [connected reports diagram](docs/CONNECTED_REPORTS.md#how-it-works) traces a question through the specialist, permissions and UI components.

## Start

```sh
cp .env.example .env && chmod 600 .env   # fill in the blanks (see SPEC section 3)
bun install
bun run dev --detach   # or `bun run dev` to stay in the foreground
```

`bun run dev` runs these steps in order:

1. Start the `koup-agents-db` container.
2. Migrate and seed the database.
3. Install the Hermes profiles (idempotent, `koup-*` profiles only).
4. Start the runtime on `127.0.0.1:4410`.
5. Start the web app on `http://localhost:4400`.

With `--detach`, both processes keep running after the terminal closes. Logs go to `.run/runtime.log` and `.run/web.log`. Check `http://localhost:4400/api/health`.

## Stop

`bun run stop` stops the runtime and the web app, including any agent runs in progress. The database container keeps running.

## Use it

- Choose a local identity at sign-in. Maya can open **Settings → People & access → View as** to preview a teammate's workspace in read-only mode. Use **Sign out** to change the signed-in identity.
- **Briefs** manages personal schedules. **Settings → Daily review** controls the separate agency run. Automatic agency runs depend on the configured scheduler.
- Maya can stop agent work in **Settings → Safety & limits**.
- The Owner edits the shared and agent prompts in **Settings → Prompts**, and can test a draft once before saving it. **Settings → Knowledge** and **Settings → Business rules** hold definitions and rules for the agency or one client. **Settings → Learning inbox** lists changes agents propose after a correction; nothing changes until someone approves it. See [How Mira and the agents work](docs/MIRA.md).

## Upgrade from v0.3.15

Back up the database first. Then stop the stack, run `bun run db:migrate` (migrations 0019–0027, then every repeatable file in order) and re-render the Hermes profiles with `bun hermes:install`, so the MCP timeout is 300 seconds and Mira and the Account Analyst get 24 turns. To roll back, restore the backup. Legacy chat workflows and named calculations are not carried over. See [Upgrade](docs/MIRA.md#upgrade) and [A clean start](docs/MIRA.md#a-clean-start).

## What is simulated

- **Changes:** pausing ads and changing budgets or targeting never reach Meta. An approved change is recorded as `applied_simulated` with the exact request that would have been sent. The simulated state is shown in place of the live value.
- **Client groups:** posts to WhatsApp and GHL client groups are stored in the app only.
- **Images:** the creative agents write image prompts. No image is generated.

## Real-data limits

- Ad and campaign status are not synced from the source. Agents use spend and the last spend date instead.
- Live targeting is not synced, so agents cannot propose targeting changes from real data.
- Masking removes phones, emails and contact names from message text. Other people's names in free text may still appear.

## Tests

- Runtime tests: `bun test` in `apps/runtime`.
- Web tests: `bun run test` in `apps/web`.
- Live-model evals run on an isolated stack with synthetic clients. See the [eval guide](apps/runtime/evals/README.md). The graders run without a model: `bun test apps/runtime/evals/checks.test.ts`.
- MCP tests write to the app database. Run `bun test` in `packages/mcp` only while the runtime is stopped, because a running runtime would run real agents on the test cards. The tests refuse to start if the runtime is up. The "change flow" test in `mcp.test.ts` fails, as it did on v0.3.15.

## Known limits

The prompt check is a basic phrase check. Workflow rules apply by meaning, not an exact phrase. Calculations have no signed preview before publishing, and only the Owner can propose them. Evals have run on synthetic fixture clients only. See [Known limits](docs/MIRA.md#known-limits).

## Requirements

- Bun 1.3.14 and Docker.
- Hermes 0.21.5 at `~/.hermes`, signed in with the `openai-codex` provider.
- The protected copy `koup-platform-production-copy` running on `127.0.0.1:55441`, plus a read-only credential for it (SPEC section 4.3).
