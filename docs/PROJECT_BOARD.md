# Koup Agents project board

[Start here](START_HERE.md) · [Capability order and checks](product-board/capabilities.md) · [Release process](product-board/release-process.md) · [Evidence log](product-board/progress.md) · [Acceptance catalogue](product-board/program.md)

## Current work

**Unreleased · Mira intelligence.** Prompts, knowledge, business rules, learning and Mira's delegation are built on top of `v0.3.15` and not yet released. See [How Mira and the agents work](MIRA.md) and the [draft release notes](RELEASES.md#unreleased). The snapshot below predates it.

**13 December 2026 · Start of #9.** This is a snapshot. Use the [private GitHub project](https://github.com/orgs/getkoup/projects/3) for live status and the linked issues for assignments and updates.

- **Building** · [#9 Calculation rules](https://github.com/getkoup/koup-agents/issues/9). See the [worked example](product-board/capabilities.md#teach-a-calculation) and [integration checkpoint](product-board/progress.md#calculation-rules).
- **Backlog** · [#10–17 in delivery order](product-board/capabilities.md#specialist-investigations).
- **Testing** · [#3 Permitted discovery](https://github.com/getkoup/koup-agents/issues/3) needs a real model to complete the [daily inquiry and follow-up](product-board/program.md#first-acceptance-scenario). [#4 Reporting parity](https://github.com/getkoup/koup-agents/issues/4) needs live GHL freshness, Square access and comparison with the [deployed Platform calculations](product-board/roadmap.md#5-one-definition-for-booking-value-and-collected-money). [Scripted journeys](product-board/progress.md#sales-and-booking-evidence), [pricing tests](product-board/progress.md#pricing-coverage) and the [audit](../output/pdf/advanced-analytics-reporting-audit.pdf) leave these checks open.
- **Released** · [#1 Batch B](https://github.com/getkoup/koup-agents/issues/1), [#2 Restart guide](https://github.com/getkoup/koup-agents/issues/2), [#5 Display defaults](https://github.com/getkoup/koup-agents/issues/5), [#6 Chat workflows](https://github.com/getkoup/koup-agents/issues/6), [#7 Correction review](https://github.com/getkoup/koup-agents/issues/7) and [#8 Daily performance review](https://github.com/getkoup/koup-agents/issues/8).

## Released source

**13 December 2026.** The last private source release at this checkpoint was [v0.3.14](RELEASES.md#version-record). No activation or deployment accompanied that release.

| Source | Evidence and limits |
| --- | --- |
| [v0.3.14](product-board/progress.md#daily-performance-review) · `5b73ab7` | One bounded investigation and fresh campaign reads for both periods. Signed-in checks used synthetic data and a scripted runner. |
| [v0.3.13](product-board/progress.md#correction-review) · `eb40290` | [Review a revised answer](AGENT_SETTINGS.md#correct-an-answer-in-chat) and choose a private preference, named proposal or neither. Same-tab reload keeps the selected client. |
| [v0.3.12](product-board/progress.md#shared-chat-workflows) · `d0fa9da` | [Teach, test and restore a phrase and steps](product-board/program.md#shared-chat-workflows) for the agency or one client. |
| [v0.3.11](product-board/progress.md#owner-teaching) · `b73e791` | [Preview and restore display defaults](product-board/program.md#product-intent). Minor mobile layout and focus polish recorded on #5. |
| [v0.3.10](product-board/progress.md#pricing-coverage) · `dfceaf7` | Pricing completeness, [scoped follow-ups](../apps/runtime/tests/pricing-followups.test.ts) and unfinished periods. |
| [v0.3.9](product-board/progress.md#sales-and-booking-evidence) · `76f9ce7` | Sales timing, scripted signed-in investigation and selected-status fixtures. |
| [v0.3.8](product-board/progress.md#platform-fixture-evidence) · `b076e40` | Independent review regenerated the two synthetic Platform fixtures. |
| [v0.3.7](product-board/progress.md#chat-stop) · `21a5a96` | Stop prevents late answers from an interrupted investigation. |
| [v0.3.6](product-board/progress.md#daily-analysis) · `2743caa` | Daily guidance and booking coverage passed isolated checks. |
| [v0.3.1](product-board/progress.md#analyst-discovery) · `6147dcb` | Discovery respects report and query permissions. Eligible standard reports come first. |

### Batch B · 13 December 2026

**`v0.3.0` · `5984e27`.** The independent Astra reviewer passed the exact build, fast-forwarded local `main` and created the annotated tag. Batch B covers client switch confirmation and chat continuity, corrections and private preferences, effective access and source status, and private Library pins. It includes the original restart guide from `d6945fa`. This updated checkpoint is outside the tag.

[445/445 isolated tests and 170/170 rollback checks passed](product-board/progress.md#batch-b-at-5984e27). Fable found no blockers on desktop or phone. See [coverage and minor follow-ups](product-board/progress.md#fable-qa-and-follow-ups) and [release backup and recovery](RELEASES.md#batch-b-release-notes).

**Private GitHub handoff.** The [repository](https://github.com/getkoup/koup-agents) had `main` at `dac3bca` and annotated `v0.3.0` at `5984e27`. The coordinator handles [routine pushes and related project updates](product-board/release-process.md#approval-boundary) without repeated confirmation. No deployment accompanied the push.

### Batch A · 13 December 2026

The independent Astra reviewer returned **PASS**, merged the reviewed commit into local `main` and created the annotated tag. The source bundle was verified.

| Feature | What changed |
| --- | --- |
| A1 · Everyday chat | Mira can answer simple questions without a lookup and run an authorized booking count directly. Investigations go to the Analyst. |
| A2 · Bookings | Daily totals count distinct non-deleted creations in the stated time zone. Cancellations come from that same group. Deletions appear separately. The UTC operational series is unchanged. |
| A3 · Follow-ups | Queued questions and corrections retain the relevant client, dates and filters. Access is checked again before reusing evidence. |
| A4 · Owner support | View as starts with permissions and layout. Reading one chat requires a separate audited, read-only action. |

**334/334 tests passed.** All five workspace typechecks, the builds with frozen dependencies, and the follow-up and privacy checks passed. Fable performed the delegated T3 browser checks on desktop and a 375 px phone. The user did not personally test this release. See the [results by stage](product-board/progress.md#batch-a-at-a590032).

**Limits.** GHL freshness remains unverified. Square payment data is unavailable. See [release dependencies and recovery limits](RELEASES.md#batch-a-release-notes).

## Program references

**Product discovery** · [Interactive board](product-board/index.html) · [Guide and founder decisions](product-board/README.md) · [Proposed work and acceptance cases](product-board/roadmap.md)

The guide separates founder decisions from delivery. Interactive examples use sample data from the original discovery pass.

Keep customer records, credentials and chat transcripts out of these notes.

### Batch A work in T3 Code

- [A1 · Mira and direct authorized reports](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:bba3e6f65d7887323d754cc165e2af0ce7508296f3dfaffaadd850ce7af7991a)
- [A2 · Booking counts and time zones](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:90fff491ebef51d92942c680180e3195ff6c9eb4001c499f4eee5e701291e27a)
- [A3 · Conversation memory and queued follow-ups](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:d230d2802840fd880c7163802f4f4903e7e4e41e3555fff969fe9eea4a33c1bc)
- [A4 · Private and audited Owner support](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:d2a9eb1b89c0bb41055a4e5a1f58341141277d4ec4d94585b7a1c2263d8d6334)
- [Progress audit · Requirements and release coverage](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:00bebe6145f08664cf8ba38ef13c260e30b67ee5ce2c2786ecaf5ef105586ff3)

## Earlier work in T3 Code

The sections below preserve the earlier implementation and verification record for the `v0.1.0` baseline at `b31c5a4`. The user check and profile status there apply to that earlier work.

- [Chat data accuracy · Square, bookings and attribution](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:a5d4850fd6bb4404d7cea448513ef339e1e630fde658ce6e46caca8eb132f50c)
- [Agent settings · skills, activity and coaching](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:e7d607aba7d8a0b88c621c4a16a76092081e700fdf6760435e23bd8aaaf2c61d)
- [Chat and artifacts · explicit creation, pins and refresh](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:263461e0dbf81d770cd2e7bb3394a013d77a9e02a560df9147bdecf2869fde55)

## Baseline implementation

| ID | What changed | Checks and decisions |
| --- | --- | --- |
| DATA-1 | [Reporting rules and payment evidence](DATA_ACCURACY.md) | The saved follow-up used an ad-level tool for a campaign question. The revised campaign, ad set and ad paths reconcile on the scoped example. The shared calculation reports unmatched and unpriced bookings separately. |
| DATA-2 | Source discovery and follow-ups | Revisions retain dates, page, statuses and level. Partial spend lacks cost ratios. Lead quality requires both GHL and Meta. Tested revoked grants, unknown currencies, late sync, legitimate empty periods and a 51-stage pipeline. |
| SET-1 | [Agent directory and skills](AGENT_SETTINGS.md) | Checked different visible counts in Owner and member sessions. Live counts reflect active instances. Team-wide counts belong to the Owner. |
| SET-2 | [Personal preferences and shared coaching](AGENT_SETTINGS.md) | Private drafts and reviewed improvements stay separate. A shared change creates a restorable version. Access stays under human control. |
| CHAT-1 | [Ordinary chat and explicit artifacts](ARTIFACTS.md) | A normal table stays in chat. Explicit requests and saved replies enter the board. The user confirmed ordinary tables stayed in chat and a saved pin survived reopening. |
| CHAT-2 | Artifact updates | Connected views retain their report references. Tests cover full refresh, newly revoked grants, source visibility, older links and snapshots without dates. A failed or incomplete refresh leaves the previous view intact. |
| DASH-1 | [Dashboards and sharing](DASHBOARDS.md) | The chat command and a scheduled brief can open the creation form. Private layouts require an Owner action to share. Only eligible workspace viewers can read them. An old sharing draft cannot restore revoked access. Losing client access frees layout quota. |
| EXT-1 | [Connector checklist](DASHBOARDS.md#adding-a-connector) | Reuse scoped, read-only mappings and source checks. Push delivery is a future integration. |
| QA-1 | Four real local sign-in sessions | HTTP checks exercise the actual session routes, a deterministic agent runner, separate conversations, access removal, view-only mode, dashboard recipients and redaction. The test rolls back its database changes. |
| QA-2 | Integration checks | Inspected chat, the artifact board, agent counts and dashboard layouts on desktop and mobile in T3 Code. Rechecked live replay with concurrent subscriptions. See the integration notes below. |

## Open items at the baseline

| Area | Status | Decision |
| --- | --- | --- |
| Square ledger | Source access required | All four mapped tables exist. The source role cannot select the required columns. Keep amounts unavailable until an authorized database owner grants those reads and a reconciliation is possible. |
| Measurement | Partial coverage | An end-day sync can be incomplete. Show observed counts with coverage and withhold ratios. Exact Meta matches omit inferred DM attribution. |
| Team deployment | Local only | The local identity picker was for development. Authenticated identity and deployment review are needed before exposing the app to a team. |
| Model behavior | Verification limit | Automated chat uses a controlled runner and real HTTP and database paths. No paid conversation runs or model training were performed. |

## Integration notes · December 13

- The original baseline `128ef2f` retains normal chat tables and one active chart per artifact. The local changes are isolated in commits. `20f8302` starts this board.
- Dashboard design started in `7d453a8` and `01cc035`. Review fixes in `1717d11` protect withdrawn audiences and correct the quota. `81786de` shares Meta coverage and currency checks between dashboards and briefs.
- Data reporting through `6063215` and agent setup through `b737e31` had separate reviews. `aee7d45` connects the source checks to daily summaries. `5809924` covers source gaps in lead quality and dashboard regressions.
- The baseline used the new migrations and repeatable views with a read-only protected source. Source verification reported Square access warnings. The repository had no remote at that time.

## Baseline verification record

| Area | Observed result |
| --- | --- |
| Application code | `f744c3f` includes the three worktrees, the integrated dashboard, server-side checks for unresolved report dates, the Agent 1 upload warning and the final tab and client-selection fixes. |
| Automated checks | All five packages passed typechecking. 127 web tests, 112 runtime tests and 28 reporting and database tests passed. The Next build generated all 12 static pages. The MCP entry point bundled successfully and all 21 tool schemas serialized. |
| HTTP access | 160 checks passed, including four local sign-ins, isolation, sharing, revocation, queued chat and report refresh. The transaction rolled back. A deterministic runner supplied the answers. |
| Local services | Health and creative report requests succeeded. Eight board subscriptions and a conversation socket stayed connected through the replay check. |
| Visual checks | T3 Code showed the new partial-spend notice on desktop and phone. The temporary private test layout was removed. Closing the final report tab returned to the board. Closing the board returned focus to Artifacts. |
| User check | The user confirmed that a saved pin survived reopening and ordinary tables stayed in chat. |
| Independent review | [Recheck final saved report and panel safeguards](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3Ada316fc7-4296-4043-a1c3-d8e9c00b8963) passed for `5c88895..f744c3f` with no remaining findings. The follow-up guide and board update changes documentation only. |

The baseline checks covered the standalone Agents workspaces. Platform-only Swarm, lint, root check and migration-review scripts were unavailable. The baseline updated repository guidance and left installed profiles intact. The [Batch A setup](RELEASES.md#batch-a-release-notes) came later.

## Baseline check commands

These historical commands are for an authorized local test environment. The upload check needs a configured test database. The reporting and artifact fixtures run in memory.

```sh
bun run typecheck
bun --filter @koup-agents/web test
bun --filter @koup-agents/runtime test
bun test packages/mcp/test/{creative,entities,reports}.test.ts packages/db/test/uploads.test.ts
bun apps/runtime/tests/personal.integration.ts
bun --filter @koup-agents/web build
```

Run the integration script only on the local development database when the workspace is idle. Keep the test runner separate from real provider work. Build the web app while the local Next process is stopped so its assets stay consistent.
