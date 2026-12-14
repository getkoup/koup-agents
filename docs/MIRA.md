# How Mira and the agents work

[README](../README.md) · [Release notes](RELEASES.md#unreleased) · [Contract changes](intelligence/contract-changes.md) · [Evals](../apps/runtime/evals/README.md)

This guide describes the **unreleased** build on `main` after v0.3.15. It replaces the descriptions of soul files, resumed sessions, `route_to_agent` routing and the three older rule features (reporting rules, chat workflows and named calculations). It is not a production release: see [known limits](#known-limits).

## Mira and the specialists

Mira is the personal coordinator every person talks to. In the data she is the `mother` agent. The specialists (Account Analyst, Meta Manager, Sales Manager and the others) each have their own tools and grants. In `hermes/agents.ts` Mira's profile is still named Mother.

- **Mira reads data herself.** She has `report`, `query_data`, `describe_data` and `booking_counts`, plus `koup_context`, `list_clients`, `resolve_client`, `read_board`, `get_card`, `update_my_card` and `check_access`. Each data read needs the person's grant for the Account Analyst's same tool, so Mira never reads more than the person could ask the Analyst for.
- **Mira asks a specialist with `ask_specialist`.** It starts a card for the specialist, waits up to `wait_seconds` (30–280, default 240) and returns the answer with its evidence. A longer task returns `pending` and the answer follows in the same chat. The person's agent and client access is checked first, as before. `route_to_agent` is no longer granted to anyone.
- **Specialist answers stay internal.** An answer that arrives while Mira is waiting is stored as an internal message, and Mira writes the reply the person sees. An answer that arrives after she stopped waiting is posted in the chat as the specialist's own message, but never before Mira's reply for that turn.
- **Limits.** Mira's run times out after 480 seconds (Hermes run budget 450). A specialist's run times out after 300 seconds (budget 280). Mira and the Account Analyst have up to 24 model turns per run (`max_turns`).

## Every run starts fresh

Chat runs never resume a model session. Each run gets:

- **the system prompt**, built for that run from the layers below;
- **the conversation so far** as prefill messages, read through `app_private.conversation_turns`. It rechecks on every run that the person can still see the conversation, and leaves out any earlier turn that touched a client or tool they can no longer use. Older turns are summarised by count when the conversation is long.
- **the person's message** on stdin.

`conversation_history` lets an agent read further back through the same access check. Evidence footers on earlier answers come from `app.answer_evidence`, one row per successful data read.

## Prompt layers and the fixed core

Each run's system prompt has seven layers. Only the shared prompt and the agent prompts can be edited.

| Layer | What it is | Who changes it |
|---|---|---|
| L0 Koup core | Safety, permission and evidence rules | Fixed in code |
| L1 Shared prompt | Instructions for every agent | Owner, in **Settings → Prompts** |
| L2 Agent prompt | Instructions for one agent | Owner, in **Settings → Prompts** |
| L3 Business rules | The rules that apply to this run's clients | Owner and Admins, in **Settings → Business rules** |
| L4 Knowledge pointer | Titles of pinned knowledge entries | Owner and Admins, in **Settings → Knowledge** |
| L5 This turn | Person, role, client, tools, specialists, data cutoff, correction | Built per run |
| L6 Core reminder | A short repeat of L0 | Fixed in code |

- **Versions.** Every save of a prompt is a new version with an optional note. A saved prompt applies from the next run. **Restore** saves an earlier version's text as a new version. Nothing is deleted.
- **Basic check.** Saving runs a basic check that refuses a few known phrases: telling agents to ignore the Koup core, widening client access, inventing data, hiding missing data, or using Koup's section markers. It only matches wording. It can miss a reworded instruction, so read the text before saving.
- **Test this prompt.** In **Settings → Prompts**, the Owner can run the text in the editor once, saved or not, with a question, a client (or none) and, for the shared prompt, an agent (Mira by default). The run uses the Owner's own access and the usual tools. Nothing is saved as a version, posted to a chat or learned from. The test is hidden from boards and history, and its run can only read: tools that write, hand off, propose or ask another agent are refused. It is not available while viewing as someone.

## Knowledge

Knowledge entries are definitions, facts and procedures that agents search with `search_knowledge` and read with `get_knowledge`.

- An entry is agency-wide or for one client. The Owner manages agency entries. An Admin manages entries for the clients they can open.
- Add the tag `pinned` to keep an entry's title in front of agents on every run (L4).
- **Locked** entries copy how the code counts something, such as which bookings count. They change only with the code.
- Every save is a new version, with history and restore. **Retire** stops an entry being searched or pinned and keeps its text.

## Business rules and client overrides

Business rules are short instructions with a plain "applies when" sentence. Agents see the rules for the run's clients in L3 and can list them with `list_rules`.

- **Kinds.** Answer rules (how to present an answer), workflow rules (steps for a kind of request) and calculation rules (a local measure built from permitted inputs). Agents decide when a rule applies from its "applies when" sentence.
- **Agency and client.** An agency rule applies to every client. A client rule with the same key overrides it for that client only. **Use the agency default again** returns the client to the agency rule.
- **Who.** The Owner manages agency rules and every calculation. An Admin manages answer and workflow rules for the clients they can open.
- Every save is a new version, with history and restore.

## Corrections and learning

- **Correct an answer.** Any answer a person can see can be corrected, whichever agent wrote it and whichever tools it used. The correction review starts from the person's own words and the reports behind the answer. The access checks still apply: if the person can no longer open a client or tool the answer used, the correction is refused.
- **Propose a lasting change.** When a correction is a lasting preference, definition or rule, Mira or the Account Analyst may call `propose_learning` once. It only creates a pending proposal. Nothing changes until someone approves it.
- **Learning inbox.** In **Settings → Learning inbox**, whoever could make the change directly reviews it: the Owner for prompts, agency knowledge and rules, and every calculation; the Owner or an Admin with access to the client for that client's knowledge and answer or workflow rules. They can approve, approve with edits, or decline with an optional reason. The reason is shown with the declined proposal. **Undo** writes the earlier version back as a new version. If the text changed since, undo is refused with the difference.
- The pending count shows in Settings and on the main sidebar's Settings entry, for people who can open the inbox.

## A clean start

This build does not carry over the older rule features:

- Legacy chat workflows, named calculations and calculation suggestions are **not** migrated. Recreate the ones you need as business rules.
- Legacy reporting choices are copied into agency business rules (migration 0021).
- The legacy tables and their data are left in place, read-only. Nothing reads them.

## Upgrade

Before upgrading, take a backup of the Koup Agents database. There is no in-place rollback.

1. Stop the runtime and the web app (`bun run stop`).
2. Apply migrations **0019 to 0027** in order, then replay **every repeatable file in order** (`10_src` through `90_grants`). `bun run db:migrate` does both.
3. Re-render the Hermes profiles so each `koup` MCP server has `timeout: 300` and Mira and the Account Analyst have `max_turns: 24`. `bun hermes:install` renders them from `hermes/config.template.yaml` and `hermes/agents.ts`. Profiles installed before this build keep a 30-second MCP timeout, which stalls long reports. The install rewrites each profile's `config.yaml` and replaces `SOUL.md` with a one-line identity stub, since instructions now come from the prompts in the database. Save any local changes to those files first.
4. Start the runtime and the web app.

**Roll back** by restoring the pre-upgrade database backup and the earlier source and profiles. Migration 0025 changes Mira's grants, and v0.3.15 would show internal specialist messages, so v0.3.15 cannot run on the upgraded database.

## Run the evals

The live-model evals (E01–E31) run against an isolated stack with synthetic fixture clients only. Never point them at the real database or the live preview. The [eval guide](../apps/runtime/evals/README.md) has the setup, isolation rules and options. In short:

1. Start a disposable Postgres and write a scratch env file for the eval database.
2. Build the fixture: `bun apps/runtime/evals/fixture.ts`.
3. Start the runtime with the same environment: `bun apps/runtime/src/main.ts`.
4. Run `bun evals` (for example `--cases E01,E02 --repeats 3`).
5. Drop the fixture: `bun apps/runtime/evals/fixture.ts --drop`.

The graders also run without a model: `bun test apps/runtime/evals/checks.test.ts`. Results so far are in [`results-intelligence.json`](../apps/runtime/evals/results-intelligence.json).

## Known limits

- **The prompt check is basic.** It matches a few phrases. It does not judge whether a prompt is safe or sensible.
- **Three behaviour changes from v0.3.15:**
  - Workflows trigger on meaning, from the rule's "applies when" sentence, not on an exact phrase.
  - There is no signed preview before publishing a calculation rule.
  - Only the Owner can propose and manage calculations.
- **Test this prompt** runs one real model run and counts towards usage. Its answer is not graded.
- **`packages/mcp` "change flow" test** in `mcp.test.ts` fails, as it did on v0.3.15. That file and two `packages/db` test files need a real database.
- **Evals so far ran on synthetic fixture clients only.** No eval has run against real client data.
- Earlier limits still apply: changes to Meta, GHL and WhatsApp are simulated, GHL freshness is unverified and Square collections are unavailable.
