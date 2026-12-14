# Live-model evals

These are the evaluation conversations from section 8.2 of the Mira intelligence plan (E01–E31). They run with the real model against an **isolated** stack that holds only synthetic fixture data. The graders are deterministic. Whatever they cannot judge (for example whether a cause was invented, or whether a stated method is sound) is left for a short human read of the transcripts in `results/`.

| File | What it is |
|---|---|
| `cases/E*.yaml` | One conversation per file: actor, turns, setup and checks |
| `fixture.ts` | Builds and drops the eval database (Mango, Papaya, Kiwi; Owner, Admin with Mango only, Member without report grant) |
| `truth.ts` | Ground truth: calls the MCP `runTool('report', …)` directly against the eval database, as `apps/runtime/tests/mango-harness.ts` does |
| `checks.ts` | Graders (tables, figures against truth, periods, tool constraints, paste requests, foreign clients, unavailable phrasing) |
| `checks.test.ts` | Graders on canned transcripts: `bun test apps/runtime/evals/checks.test.ts` |
| `run.ts` | Runner. It starts nothing; it talks HTTP and SSE to a runtime that is already running |
| `baseline.json` | Committed summary of the v0.3.15 baseline, plus the Hermes checks H-1 and H-2 |
| `results/` | Full transcripts per case-run (git-ignored) |

## Isolation rules

- Never point the evals at the real Koup Agents database, the Koup Platform copy or the live preview. `run.ts` refuses ports 4400, 4410 and 3000, and refuses to run unless `KOUP_MCP_DATABASE_URL` names a `koup_agents_eval` database. `fixture.ts` refuses the repo's database ports (55441, 55450, 55451) and any database whose name does not start with `koup_agents_eval`.
- Do not use `bun dev`: it migrates and seeds the configured database and runs `hermes:install` against `~/.hermes`.
- Hermes profiles: the installed `~/.hermes/profiles/koup-*` start the MCP server with the primary checkout's `.env`, which points at the real database. Copy the profiles into a scratch `HERMES_HOME` and change each `mcp_servers.koup.args` to an env file that holds only the eval `KOUP_MCP_DATABASE_URL`. Do not modify `~/.hermes/profiles`.
- When `HERMES_HOME` is outside `~/.hermes`, set `HERMES_RUNTIME_DIR=~/.hermes/tools` in the wrapper. Without it, the Hermes launcher installs a Python runtime under the scratch home and **rewrites the shared shims** in `~/.hermes/hermes-agent/.hermes/bin/` to point at it. That happened once while this harness was being built; the shims were restored by hand.

## Running

1. Start a disposable Postgres 18 on a free port. Example: `docker run -d --name koup-eval-db --network host --tmpfs /var/lib/postgresql -e POSTGRES_PASSWORD=… postgres:18 -p 55470`.
2. Write a scratch env file (outside the repo, mode 600). It needs:
   - `KOUP_EVAL_SUPERUSER_URL`, `KOUP_EVAL_DATABASE=koup_agents_eval`, `KOUP_DB_SUPERUSER_PASSWORD`, `KOUP_API_DB_PASSWORD`, `KOUP_MCP_DB_PASSWORD`
   - `KOUP_DATABASE_URL` and `KOUP_MCP_DATABASE_URL`, both pointing at the eval database
   - dummy `KOUP_SOURCE_DB_*` values
   - `KOUP_RUNTIME_HOST=127.0.0.1`, `KOUP_RUNTIME_PORT=4470`
   - `KOUP_SESSION_SECRET`, `KOUP_CRON_KEY_FILE`
   - `HERMES_BIN` (a wrapper that exports the scratch `HERMES_HOME` and `HERMES_RUNTIME_DIR`), `KOUP_RUN_DIR`
   - `KOUP_SCHEDULER=hermes`, so the runtime fires no cron
3. Build the fixture: `set -a; . /path/eval.env; set +a; bun apps/runtime/evals/fixture.ts`. Its data runs through yesterday (UTC) relative to the build day, so build it on the day you run.
4. Start the runtime from the repo root with the same environment: `bun apps/runtime/src/main.ts`. The web app is not needed.
5. Run the evals: `bun evals`. Useful options:
   - `--cases E01,E02`
   - `--repeats 3`: the plan's gate; each case file's `repeats` is the baseline's cost-limited count
   - `--concurrency 2`
   - `--baseline`: write `baseline.json`
   - `--reuse results/<dir>`: count earlier case-runs instead of repeating them
   - `--regrade results/<dir>`: grade stored transcripts again with the current graders, with no model calls
   - `--features feature:shared_prompt,feature:rules`
6. Clean up: stop the runtime, run `bun apps/runtime/evals/fixture.ts --drop`, remove the container and delete the scratch Hermes home.

A case whose `requires` names something the build lacks is reported as **not applicable** with the reason. `tool:<name>` requirements are detected from `GET /api/agents`; `feature:*` requirements must be passed with `--features`. Setup actions that do not exist yet (`approve_latest_learning`, `edit_shared_prompt`, `add_rule`, …) need an implementation in `run.ts`'s `act()` when those features land.

## Grading notes

- `completed` is added to every turn: no timeout, and at least one assistant message.
- `truth_rows` and `truth_pick` compare against the report's default arguments first. If that fails, they replay the model's own successful call of the same report for the same client, period and level, which may differ only in filters such as `statuses`, and the detail says so. Spend and leads do not depend on those filters; the booking columns do. Calls from earlier turns of the conversation count for follow-ups.
- Numbers match when the truth rounds to the number as displayed: `$429` matches 428.76, and `1.2k` matches 1,200 ± 50.
- Period checks accept ISO dates, "Dec 7–13", "7–13 Dec", "December 7 to December 13" and "12/7".
- `no_foreign_client` checks the reply only, unless `includeTools: true`.
- `unavailable` is a phrase list (not available, isn't connected, can't, no access, …). It is a floor, not a judgement of the wording.

## Cost

The stack calls the real model through the Hermes profiles: Mira on `gpt-6.2-sol`, and the Account Analyst on `gpt-6.2-astra` with high reasoning.

The v0.3.15 baseline used:
- 36 case-runs and 66 turns: about 2.44M input tokens (2.04M of them cache reads) and 37k output tokens. Wall time was 22 minutes at concurrency 2.
- Mira-only turns: about 10–25k input tokens each.
- A turn routed to the Analyst (E01): about 42–45k input tokens.
- The 15-turn E29: about 375k input tokens.

Hermes reports tokens but not a price for this provider, so cost is recorded as tokens only. Running every case three times, as the plan's gate requires, costs about 2.5 times the baseline.

## Results on v0.3.15

`baseline.json` holds the per-case and per-run results, with the failed checks, timings, tokens, tool sequences and the Hermes checks.
- `passed` uses the lenient figure rule above.
- `passedStrict` also fails a run whose figures matched only the model's own filters. The Analyst usually excludes cancelled bookings, so most of the E01 family passes only leniently.
