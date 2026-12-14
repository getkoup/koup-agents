# Koup Agents · Progress evidence

[Start here and find the live issues](../START_HERE.md) · [Release checkpoint](../PROJECT_BOARD.md#current-work) · [Release process](release-process.md) · [Baseline](#baseline-at-63fc9a0)

## Mira intelligence (unreleased)

**Unreleased · not tagged · not production-ready.** Built on `v0.3.15` (`8b0db03`). [How Mira and the agents work](../MIRA.md) describes the build, and the [contract changes](../intelligence/contract-changes.md) list every schema, API and tool change. The [draft release notes](../RELEASES.md#unreleased) cover the upgrade and rollback.

- **What changed.** Mira reads data herself and asks specialists with `ask_specialist`. Chat runs start fresh with an access-checked conversation. Prompts, knowledge and business rules are versioned and edited in Settings. Learning proposals wait for approval and can be undone. Report defaults, shared chat workflows and named calculations are replaced and not carried over.
- **Final fix pass.** Every visible answer can be corrected, including Mira's own data answers. The Owner can test an unsaved prompt draft once, with no revision, chat post, learning or history. A decline reason is shown. Stale notices offer **Load latest**. Lint results read as sentences. A restore says "Restored" once. Seeded prompts read "Starting version.". An unknown or forbidden settings link shows a notice. The Learning count shows on the sidebar's Settings entry. The editor describes the prompt check honestly.
- **Checks in the worktree.** Runtime 400/400 and eval graders 18/18, web 253/253, contracts 6/6, MCP 190/191. The MCP failure is `mcp.test.ts`, which needs a real database; its "change flow" test also fails on `v0.3.15`. Runtime, web, MCP and contracts typechecks pass. All tests used in-process databases and a scripted runner.
- **Live-model evals.** [`results-intelligence.json`](../../apps/runtime/evals/results-intelligence.json) holds the reruns on synthetic fixture clients only. No eval has run against real client data. Test this prompt has not run against a real model.

## Calculation rules

*Released in v0.3.15 and replaced in the [unreleased Mira build](#mira-intelligence-unreleased).*

**13 December 2026 · [#9](https://github.com/getkoup/koup-agents/issues/9) · Building.** Central integration `integration/calculation-rules` started at `5b73ab7`. Prep started at `931da27`, with six contract tests and 87 assertions passing at `91ab649`. Central merges `c473e26` and `e284548` include prep through `cac6248` and preserve the shared Mango test setup.

**Try the [worked example](capabilities.md#teach-a-calculation) with synthetic clients.**

1. As Owner, type “Use website+form CPL for the agency” and choose **Calculation** on the unsent draft. Check the note stays in chat. Alternatively, open **Settings → Reporting rules → Named calculations**. Choose **Agency** and the **Website + form cost per lead** preset. Check the name `website form cpl`.
2. Choose **Review change**. For a new name, Before shows an all-source reference. After uses USD 120 of Meta spend divided by four website and two form leads on Meta account days. Expect **USD 20 per lead**, excluding eight DM leads. A source alone cannot prove qualification. Check the comparison and choose **Confirm and publish**.
3. Select Mango. Ask “Show website form cpl for 1–7 December 2026. Explain the formula, dates and version.” Check the permitted inputs for that period. Preview numbers are synthetic. Ask separately for the official performance review and “Which campaigns?” to check both windows.
4. Open the same name for Mango only. Select website leads alone and review the USD 30 example. Publish, then check another client still inherits the agency version and a saved report is unchanged. Try **Reset to agency version**, then **Restore** in history. Each confirmed change creates a new revision. A member can propose a change but only the Owner can publish it.
5. In a new preview, try **Cost per attributed booking** with **Invalid** as the only status. Expect **No value** for a zero denominator. Leave without publishing.

**Signed-in proof.** The [scripted Analyst journey](../../apps/runtime/tests/mango-investigation.test.ts) starts with a member proposal and signed Owner approval. With USD 240 spend, Mango’s cost per booking moves from USD 60 for four confirmed or showed bookings to USD 120 for two confirmed bookings. The second client stays at USD 30. Reset restores inheritance and rollback creates client v3. The saved official campaign report stays unchanged. After the override, the follow-up keeps the authorized campaign reference and starts a fresh session without the old calculation value.

**Limits.** The [report checks](../../packages/mcp/test/performance-review.test.ts) keep the named result separate from official measures. [Chat history](../../apps/runtime/tests/performance-review.test.ts) keeps the exact client, dates, name, scope and version only while authorized and effective. A changed definition requires a fresh request. Check revoked access, missing inputs and zero denominators before sign-off. Static UI tests and synthetic tools cannot establish browser fit, live answers or source accuracy. [Schema prerequisites](../START_HERE.md#what-matters-next) apply before activation.

## Daily performance review

**13 December 2026 · [v0.3.14](../RELEASES.md#version-record) · [#8 closed and Released](https://github.com/getkoup/koup-agents/issues/8).** At release, local and private GitHub `main` and the annotated tag (object `33a9dc6fb21db998f6e07d648f924bc7acbc881b`) resolved to `5b73ab7de1158318630c10572f03f0e27a4a654b`. Independent review passed.

In the [signed-in Mango journey](../../apps/runtime/tests/performance-review-journey.test.ts), a member with flexible queries disabled asks Mira how yesterday went. Mira routes once. The Analyst reads one [performance review](../../packages/mcp/src/performance-review.ts) and suggests one action without taking it.

Synthetic bookings rose from four creations to five. Cancellations rose from zero to two, leaving three bookings instead of four. Meta leads doubled on account days. All three UTC contacts had outbound activity, but only one had a staff-linked signal. The records cannot establish delivery or the reason for the cancellations.

“Which campaigns?” uses [fresh access checks and both date ranges](../../apps/runtime/tests/performance-review.test.ts). The [report tests](../../packages/mcp/test/performance-review.test.ts) cover seven-day comparisons, missing sources, unfinished periods and zero baselines. The runner scripted the tool choices and wording. [#3](https://github.com/getkoup/koup-agents/issues/3) and [#4](https://github.com/getkoup/koup-agents/issues/4) remain in Testing for live checks.

- **Checks** · 707/707 isolated tests passed (321 runtime, 235 web, 147 MCP, four installer and release), plus five typechecks, both builds and 551 local links.
- **Recovery** · The full-history bundle `.run/releases/v0.3.14-2FpVJd/v0.3.14.bundle` passed strict recovery checks and matched 412/412 tracked paths. No new grants, migration, activation or deployment.

## Correction review

**13 December 2026 · [v0.3.13](../RELEASES.md#version-record) · [#7 closed as completed](https://github.com/getkoup/koup-agents/issues/7).** The project board shows Released. At release, local and private GitHub `main` and the annotated tag (object `0526f62552ae2c577c1f5856f964c287adcb7a67`) resolved to `eb40290f940ca686be3a0267c2f5721ccbff6e5f`. Independent Opus review and the focused recheck passed.

The [walkthrough](../AGENT_SETTINGS.md#correct-an-answer-in-chat) covers private preferences and separate named proposals. The [delivery checks](../../apps/runtime/tests/correction-lesson.test.ts) recheck the original answer, route, recipient, scope and current permissions. The [wording filter](../../apps/runtime/tests/correction-proposal.test.ts) can omit a suggestion but cannot guarantee privacy. Nothing is saved for future chats automatically.

- **Automated checks.** `eb40290` passed 681/681 isolated tests (303 runtime, 235 web, 139 MCP, four installer and release), five typechecks, the production Next build and the in-memory MCP build. Both extracted copies matched all 406 tracked files and modes. The [test-only change](../../apps/runtime/tests/mango-investigation.test.ts) in `bbdbf18` stopped UUID fragments from counting as leaked figures.
- **Signed-in checks.** The [scripted journey](../../apps/runtime/tests/correction-learning.test.ts) and [editor tests](../../apps/web/src/components/chat/coachingReview.test.tsx) cover deliberate private saves and team review. The controlled run used synthetic data for 129 signed requests across 25 turns and 47 proxy checks. A replay covered 44 requests across 14 turns.
- **Fable browser checks.** After T3 frame errors, Fable used isolated headless system Chrome at 1440×900 and 375×812 with touch emulation on the smaller viewport. On `307627d` (Next `zoS0sp0jNTGgZRHvmGowe`), synthetic member and Owner checks passed for corrections, permissions and proposals. Desktop also covered acceptance, restore, View as and keyboard use. Reloading reset the client picker to **All my clients**.
- **Reload recheck.** On `eb40290` (Next `ohU9kTqxpH9jgYqZdxXH8`), Fable verified the [same-tab fix](../../apps/web/src/components/chat/chatScope.test.tsx) as a synthetic member at both sizes. Client A stayed selected after reload and the follow-up used the correction. Client B used its default. An explicit **All my clients** choice persisted, the unsent draft stayed separate and a new chat started clean.
- **Recovery.** The local bundle `.run/releases/v0.3.13-IfxAmM/v0.3.13.bundle` restored 318 commits. The fresh copy passed `git fsck --strict`, had a clean working tree and matched all 406 tracked paths, hashes and modes.
- **Rollout.** The [v0.3.12 prerequisites](#shared-chat-workflows) still apply. Complete migrations through 0017 and replay all repeatables in order, including 30 then 90, before starting runtime or MCP. This release added no migration. Checks used no live model or live data. No activation or deployment accompanied the release.

## Shared chat workflows

**13 December 2026 · [v0.3.12](../RELEASES.md#version-record) · [#6 closed as Released](https://github.com/getkoup/koup-agents/issues/6).** At release, local and private GitHub `main` and the annotated tag (object `b8311b8522615c3c7ec093e7b4fbf76a936d3750`) resolved to `d0fa9da221698f9784cc22597d6ca6da37e1a84e`. Independent review and the stale-session recheck passed. All checks used synthetic data. No live model, activation or deployment.

- [Owner walkthrough](program.md#shared-chat-workflows) and [editor tests](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/web/src/components/settings/chatWorkflows.test.tsx) cover whole-question matching, examples and review. [Signed-in API tests](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/tests/chat-workflows.test.ts) exercise Owner limits, View as, client access and stale approvals.
- [Dispatch tests](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/tests/chat-workflow-dispatch.test.ts) and the [Mango investigation](../../apps/runtime/tests/mango-investigation.test.ts) verify that each dispatch uses the then-current version. Starting a workflow retires Mira’s and the Analyst’s earlier sessions in that chat. Follow-ups start fresh with reauthorized report references. The prompt asks for clarification when scope is unclear.
- **Frozen revision** `d0fa9da` passed 649/649 automated tests, five typechecks, a Next production build, an in-memory MCP build and checks of 515 local links. A separate scripted run passed 304 signed-in requests across 70 turns, three streams, four workflow registrations, eight fresh follow-ups, ten ordinary session continuity checks and eight cross-chat checks.
- **Fable** passed visual and functional checks on `a241d83` (Next `bNP-tCfS3zCm6iV3wDg_-`). Its web and database trees match `d0fa9da`. After the T3 frame failed, Fable used headless Chrome on desktop (1440×900) and with touch emulation (375×812). Checks covered Owner teaching, examples, approval, override, removal, restore, member restrictions and desktop View as. #6 tracks the loss of editor edits on Cancel, focus and client labels on phones.
- **Recovery** from `.run/releases/v0.3.12-6L8zSF/v0.3.12.bundle` verified 306 commits. A fresh copy matched all 400 tracked files.
- **Before starting runtime or MCP**, apply migrations through [0017](../../packages/db/migrations/0017_chat_workflows.sql) and replay the [repeatables](../../packages/db/repeatable) in order, including [30](../../packages/db/repeatable/30_views.sql) then [90](../../packages/db/repeatable/90_grants.sql). The disposable PGlite upgrade from 0016 passed with two repeatable replays. The API can select and insert workflow revisions. MCP has no table access.

## Owner teaching

**13 December 2026 · [v0.3.11](../RELEASES.md#version-record) · [#5 closed as Released](https://github.com/getkoup/koup-agents/issues/5).** At release, local and private GitHub `main` and the annotated tag (object `0f2eb669d433791e7807f4e6f99dd33ef1ae4bf5`) resolved to `b73e79154d49a5406153fcfbef2544231556e2b7`. No activation or deployment accompanied the release.

An active Owner with the kill switch can [review and publish defaults](program.md#product-intent) from a chat draft or [Settings](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/web/src/components/settings/ReportingRulesEditor.tsx). The editor never sends the note. Personal `/teach`, team `/suggest` and chat corrections stay separate.

- [Signed-in API tests](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/tests/reporting-rules.test.ts) cover synthetic USD previews, stale or replayed approvals, client access, View as and history. Choosing collections first also enables the request for Square collections. Existing permissions still apply. A missing source stays unavailable. A genuine zero, a partial subtotal and unpriced bookings remain distinct.
- [Chat tests](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/tests/chat-reporting-rules.test.ts) used in-memory PGlite, the dispatcher and a controlled runner. An explicitly selected client override replaces all agency choices. The independent Opus recheck passed. Authorized sessions continue across artifacts and assignments without adding reporting instructions to those prompts. Changing or restoring an applicable rule invalidates prior session and retry keys.
- **Run 53** passed 607/607 isolated tests (265 runtime, 199 web, 139 MCP, four release and installer), five typechecks, both the Next production and in-memory MCP builds, and 501 local links.
- **Fable 5.2** passed Chrome checks on desktop (1440×900) and mobile emulation (375×812) against an isolated API. Checks covered Owner teaching, synthetic preview, cancel, approval, Settings, fresh scoped Mira and Analyst prompt markers, override, inheritance, restore and member restrictions. View as was checked on desktop. No live provider answers were tested. Minor mobile layout and focus polish is tracked on #5.
- **Recovery** from the complete `.run/releases/v0.3.11-L7W6yb/v0.3.11.bundle` passed the release reviewer’s strict Git integrity check (`git fsck --strict`). A fresh copy recovered 296 commits and matched all 388 tracked paths and modes.
- **Before activation**, keep the prior runtime on databases without [0016](../../packages/db/migrations/0016_reporting_rules.sql). Apply the numbered migrations through 0016 and replay the repeatables in order, including [30 for the sales views](../../packages/db/repeatable/30_views.sql) then [90 for grants](../../packages/db/repeatable/90_grants.sql), before starting either the new runtime or MCP. A missing rules table blocks eligible dispatch. Restoring an old Git revision leaves database history in place.

## Pricing coverage

**13 December 2026 · [v0.3.10](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag (object `407e45e0177e77ecd52bb356220f4d33074b8445`) were verified at `dfceaf7b67b447b5c0f6a7f771066d0f3bd9d6af`. Independent review, 575 isolated tests, five typechecks, Next production and in-memory MCP builds and 490 local links passed. Recovery from `.run/releases/v0.3.10-6u4Yhl/v0.3.10.bundle` passed strict Git integrity checks across 286 commits and matched 376 of 376 files. No activation or deployment. #3 and #4 are in Testing pending live validation.

- [Booking, campaign and creative reports](../../packages/mcp/test/pricing-coverage.test.ts) distinguish unavailable data, no observed bookings, no prices, partial pricing and fully priced bookings including $0. A legacy zero with no prices leaves value and return unknown. Partial return covers priced bookings only. Zero spend leaves the ratio unavailable. DM is a subset and unmatched bookings stay separate.
- [Chat follow-ups](../../apps/runtime/tests/pricing-followups.test.ts) recheck access and carry parameters only. A client-local created count has no prices. A UTC breakdown excluding cancellations answers a different question. Expected booking value and Square receipts stay separate.
- [Cost per booking](../../packages/mcp/test/client-summary-unfinished.test.ts) requires each window to have finished in UTC. The 36-hour Meta cutoff already blocks realistic sync times. A future-dated sync reproduced the gap. The report withholds the unfinished ratio and keeps a valid completed comparison period.

## Sales and booking evidence

**13 December 2026 · [v0.3.9](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag (object `d1fc032adb4f8dc0498851f0a13cf571558cb6de`) were verified at `76f9ce7eadb059f117aefc7855181f3d5a65c060`. Independent review, 561 isolated tests, five typechecks, both builds and 484 local links passed. Recovery from `.run/releases/v0.3.9-ZtS14Z/v0.3.9.bundle` passed strict Git integrity checks and matched 373 of 373 files. No activation or deployment accompanied the release.

The [signed-in Mango test](../../apps/runtime/tests/mango-investigation.test.ts) uses a scripted runner, real dispatcher, scoped tool calls and synthetic data. With flexible queries off, the Denver comparison survives the evidence and campaign follow-ups. Revoking reports removes the reference. Losing Mango access hides the chat. Campaign matching and provider memory are outside this test.

- [Chat](../../packages/mcp/test/speed-to-lead.test.ts) matches contacts within each GHL location. For two locations sharing an external ID, the correct first outbound was automation after 12 minutes. The two-minute staff signal belonged to the other location. The search starts at contact creation and ends at the report’s UTC cutoff, up to three extra days within a 92-day cap.
- [Briefs](../../apps/runtime/tests/brief-response.test.ts) count the first outbound `app` event with a non-null sender from creation up to, but excluding, 72 elapsed hours. Chat uses the same signal for its staff subset. This counts contacts with staff-linked activity. GHL sync time, copy age, authorship, delivery and reading remain unknown. Brief labels can repeat across locations and briefs omit exclusion counts. Scheduling and saved snapshots are unchanged.
- [Selected statuses](../../packages/mcp/test/platform-status-boundary.test.ts) compare matched plus unmatched bookings with [pinned Platform readers](../../packages/mcp/test/platform-status-boundary.reference.ts) on synthetic New York days. All six statuses gave 12 bookings, USD 588 and three unpriced. Confirmed and showed gave six, USD 430 and two unpriced. Around midnight the cohorts agreed. On a separate day, a structured booking with no stored price added no value on either side. Agents counted it as unpriced while Platform excluded it from price review. See the [sync trace and limits](roadmap.md#5-one-definition-for-booking-value-and-collected-money).

**Before activation.** Reapply [30_views.sql](../../packages/db/repeatable/30_views.sql) then [90_grants.sql](../../packages/db/repeatable/90_grants.sql) before either runtime or MCP starts on this version. Two passes on an in-memory v0.3.8 fixture preserved the prior columns and grants. The internal reply key stays outside MCP results. No live upgrade or deployment was performed.

## Platform fixture evidence

**13 December 2026 · [v0.3.8](../RELEASES.md#version-record).** Private GitHub `main` and annotated tag `v0.3.8` (tag object `a2eb96ecdd6559e364a35cfb0a65f68a634d8066`) were verified at `b076e404a4ea571d437402db29cf2b28bc7c907b`. The independent reviewer regenerated both fixtures and passed the release. All 530 isolated tests, five typechecks, both builds and 469 local links passed. Recovery from `.run/releases/v0.3.8-OYBqN8/v0.3.8.bundle` passed full Git integrity checks and matched 366 tracked files. No activation or deployment accompanied it.

For [#4](https://github.com/getkoup/koup-agents/issues/4), the builders ran pure exports from read-only Platform revision `22600e6233ee17575c73b83b0a3eeebb3ee7cc4e` on synthetic inputs and compared the outputs with the fixtures. They inspected how the sync worker stores those fields without running the worker.

- The [booking fixture](../../packages/mcp/test/platform-booking-parity.fixture.ts) records `ghlBookingDescription`, `parseSalesCommissionV2Description` and `parseSalesCommissionV2Price`. The [scoped report](../../packages/mcp/test/platform-booking-parity.test.ts) counted 11 bookings, four priced for USD 2,650 including a zero price, and seven unpriced. An invalid parse kept its service but contributed no value despite stored price cents.
- The [attribution fixture](../../packages/mcp/test/platform-attribution-parity.fixture.json) records `resolveAnalyticsAttribution`. The [campaign test](../../packages/mcp/test/platform-attribution-parity.test.ts) credited three of nine in-scope bookings. One winner had no ad or ad set. Another had a competing Google signal that Agents cannot see. The other client’s booking stayed out.
- The [follow-up checks](../../apps/runtime/tests/followups.test.ts) cover “Agent, how sure are you about where the data came from?” with and without the greeting, unavailable booking details, unrelated questions and revoked access. References carry authorized report parameters only.

The [roadmap](roadmap.md#5-one-definition-for-booking-value-and-collected-money) distinguishes Advanced Analytics booking value from commission and collections. Category matching, commission calculations, live parity, worker execution and model answers remain unverified. Minor #3 follow-ups include more natural source questions, shorter prompts and clarifying what “models” refers to.

## Chat Stop

**13 December 2026 · [v0.3.7](../RELEASES.md#version-record).** Independent review passed. Private GitHub `main` and annotated tag `v0.3.7` (tag object `0b53ea88cee4f485fedcb4d8040dbb0c3f68145c`) were verified at `21a5a96684edb3c024c243b54def8cf679636eaa`. Recovery from `.run/releases/v0.3.7-kjtbKH/v0.3.7.bundle` passed clone integrity checks and matched all 362 tracked files.

All 520 isolated tests passed (228 runtime, 184 web, 104 MCP, 4 release and installer), plus five typechecks, offline Next.js and in-memory MCP builds and 455 local links. [Turn selection](../../apps/runtime/tests/stop-turn.test.ts) and [controlled delivery](../../apps/runtime/tests/stop-delivery.test.ts) covered queued questions, routed work and late success.

**Limits.** An earlier timeout may still trigger an eligible retry. Resuming the same Hermes session ID can retain provider state. Stop leaves already streamed text in the event history. An answer committed before Stop remains visible even if Stop skips the separate optional artifact save. No live model check, activation or deployment accompanied the release.

## Daily analysis

**13 December 2026 · [v0.3.6](../RELEASES.md#version-record).** Independent Opus review passed. Private GitHub `main` and annotated tag `v0.3.6` (tag object `350b124447177465fae029aede1d4717c1c9a01a`) were verified at `2743caab3ab5f5ffd1ef7461c3acea06dd6fa42c`. The full local bundle at `.run/releases/v0.3.6-VBH3vo/v0.3.6.bundle` was verified and recovery matched all 360 tracked files.

The [Mango fixture](../../packages/mcp/test/daily-analysis.test.ts) showed one more creation and one fewer remaining booking on the client’s calendar. UTC remaining bookings were unchanged. The [chat instructions](../../apps/runtime/tests/daily-analysis-prompt.test.ts) distinguish those clocks, require evidence for figures and keep automated reviews separate. All 506 isolated tests passed (214 runtime, 184 web, 104 MCP, 4 release and installer), plus five typechecks, offline Next.js production and in-memory MCP builds and 444 local links. No live source or model checks, activation or deployment accompanied this release.

**Follow-up in [#4](https://github.com/getkoup/koup-agents/issues/4).** The [summary checks](../../packages/mcp/test/reports.test.ts) cover suppression of booking changes on unfinished dates. See [pricing coverage](#pricing-coverage) for the separate cost-per-booking check with a future sync timestamp. Platform parity remains open.

## Daily DM bookings

**13 December 2026 · [v0.3.5](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag were verified at `1b1d0d4d51c19feb89a95118899c00a3b165b9fb`. Independent review passed. The local Git bundle was verified and inspection matched all 358 tracked files and modes.

The [synthetic week](../../packages/mcp/test/daily-dm.test.ts) returned five observed UTC days in one `booking_breakdown` request. Daily rows reconciled to five DM-labelled bookings, $15 in expected USD value and two missing prices. Two absent days stayed unobserved. Pagination preserved the period totals.

All 491 isolated tests passed (208 runtime, 184 web, 95 MCP, 4 release and installer), plus five workspace typechecks, the offline Next.js production build, the in-memory MCP build and 431 local links. No activation, deployment or live model or source verification accompanied this release.

## Answer evidence

**13 December 2026 · [v0.3.4](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag were verified at `70cb1ec38e20646d489fac85ab7d07aadca4c4b5`. Independent Opus review passed and recovery was verified. Both frozen trees matched all 357 tracked files and modes.

- **Follow-ups.** The [history and prompt fixture](../../apps/runtime/tests/followups.test.ts) covered 14 evidence questions including “How sure are you? Where did you get the figure?” Ten unrelated questions triggered no inventory reads. Revoking report or client access removed the references and guidance for both Mira and the Analyst.
- **Checks.** All 482 isolated tests passed (208 runtime, 184 web, 86 MCP, 4 release and installer), along with five typechecks, the offline Next.js production build, the in-memory MCP build and 427 local links. No deployment or live model or source verification accompanied the release.

## Analyst evidence

**13 December 2026 · [v0.3.3](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag were verified at `305217e7241a56b13f08c4beb37a4a78d30dfb41`. Independent Opus review passed and the Git bundle was archived. Both frozen trees matched all 356 tracked files and modes.

- **Scope.** #3 carries booking comparisons into “Which campaigns?” and flags unsupported clocks and filters. #4 adds [versioned money definitions](../../packages/mcp/src/money.ts) and [synthetic reconciliation tests](../../packages/mcp/test/analytics-parity.test.ts). No deployment or live verification accompanied the release. Platform parity remains unverified.
- **Integrated checks.** All 478 isolated tests passed (204 runtime, 184 web, 86 MCP, 4 release and installer), plus five workspace typechecks, offline Next.js and in-memory MCP builds and 425 local links. The focused prompt run covering cancellation filters passed 12 tests with 116 assertions.
- **Focused checks.** Six reconciliation tests passed with 50 assertions at `126a09c`. After the definitions landed, a text check mistook a warning about Square for a collection metric. At `cc65749` the test checks keys, measures and amounts directly. All 25 booking, reconciliation and [money definition](../../packages/mcp/test/money-definitions.test.ts) tests passed with 328 assertions.
- **Source constraint.** Platform `22600e6` defines `agency_ghl_appointment.deleted` as non-null with a default of false. A synthetic null falls outside that contract. Production deletion handling is unchanged.

## Booking comparisons

**13 December 2026 · [v0.3.2](../RELEASES.md#version-record).** Private GitHub `main` and the annotated tag were verified at `27d6de41901bc50cd23ffb6e7bbfa27fe7c87cca`. The local Git bundle includes the complete history. Comparisons are opt-in. Direct booking counts still use one period.

- **Checks.** All 463 synthetic tests passed (201 runtime, 184 web, 74 MCP, 4 installer and release), along with five workspace typechecks, the in-memory MCP build and offline Next.js production build.
- **Follow-up.** Both `Asia/Kathmandu` periods survived a 500-character tool preview and an authorized follow-up. Revoking GHL access, either agent’s report grant or Mother’s routing permission blocked reuse in all four cases.
- **Limits.** No live source or model was used. The release did not activate or deploy a service.

## Analyst discovery

**13 December 2026 · [v0.3.1](../RELEASES.md#version-record) · Permitted Analyst discovery and guidance only.** Private `main` and annotated tag `v0.3.1` were verified at `6147dcb3359bccab46638e7cce9c637de96c1341` (tag object `a7e105879934b5ea802087863c0d884421cb04b6`). Source and Git bundle verified. The inspection copy matched 353/353 blobs and file modes.

- **Independent PASS on `cdb6f79..6147dcb`.** [Recheck permissions and certify the Analyst discovery patch](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3Abffe0d6f-1b42-4584-a880-8792312dd12e). Both findings from `082447e` were confirmed fixed in `b5551ba`. Query-only access hides the booking clock. With Meta and GHL off, report-only access offers `client_summary` for a saved goal with actuals unavailable. Without a goal it omits the summary.
- **Integrated checks.** 457/457 isolated tests passed (198 runtime, 184 web, 71 MCP, 4 release/installer), plus five workspace typechecks, offline Next.js and MCP builds and 416 local links.
- **Tool checks.** In-memory PGlite tests used the actual tool schema, `runTool` and `serialize` for 9 successful round trips and 4 expected denials. Checks covered restricted clocks, goal visibility, DM labels and placement of the Analyst guidance in the prompt.
- **Limits.** This backend patch changed no UI, SOUL instructions, schemas or grants. User smoke testing did not apply. Checks did not cover deployment, existing databases, browser behavior, model answers or end-to-end comparisons.

[#3 stayed open in Building](https://github.com/getkoup/koup-agents/issues/3#issuecomment-7666233742) for previous-period booking comparisons and [follow-ups](program.md#analyst-discovery-checklist). #4 remained in Backlog.

## Batch B at 5984e27

**13 December 2026 · [Local release `v0.3.0`](../RELEASES.md#batch-b-release-notes) · `5984e271192d113b97c289a01576eb40c2125007`.** [Permitted discovery](#analyst-discovery) began after tagging.

| Stage | Evidence at this revision |
| --- | --- |
| Compile and build | Passed all five workspace typechecks and both Next.js and MCP builds with frozen dependencies. |
| Isolated tests | 445/445 passed. 195 runtime, 184 web including cards and 66 selected MCP, Hermes and release tests combined. |
| HTTP integration | 170/170 FakeRunner checks passed, including queues and artifacts. Rollback confirmed. Services were idle after the checks. No provider call. |
| Running | The operator verified `5984e27` in the local test app, matching all 352 tracked files and compiled assets. No deployment. |
| Scoped independent code recheck | PASS on `d14c930..5984e27` for both objections. Unknown or unsupported historical claims stay out of Library titles. Regression tests cover replies and denials following their questions even when the clock moves backwards. |
| Fable visual | Passed for the views checked at 1536×960 and 375×812. The saved answer, four-column booking table, pickers, Settings and Library were readable. See [limits and polish](#fable-qa-and-follow-ups). |
| Fable functional | No blockers found. Cancelling a correction kept the draft. Library reopened the exact pinned revision. Fable checked access explanations, read-only preview and return to Owner, then verified all changes were undone. |
| Final independent Astra review | PASS on `a590032..5984e27`. No blockers. The reviewer accepted Fable’s delegated checks. [Certify and merge the verified v0.3.0 release locally](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3A8b517775-42ab-42bb-8db8-6686249a4943). |
| Merged | The independent reviewer fast-forwarded local `main` to `5984e27` and verified a clean tree. |
| Tagged | Annotated `v0.3.0` at the same commit. The [complete bundle](../RELEASES.md#batch-b-release-notes) was verified. An inspection copy matched 352/352 files and modes. |
| Pushed | No push at tagging. `origin/main` was at `a590032`. Check the [private repository](https://github.com/getkoup/koup-agents) for current branch and tag refs. |

| Feature and earlier integration point | Broader acceptance checks | Boundary to preserve |
| --- | --- | --- |
| [B1 · Chat](../../apps/web/src/components/chat/ClientConfirmation.tsx) · `eefdd4f` | Cancel keeps the draft and selection. Confirm a queued repeat once with the same dates and filters. Check retry, streaming and the picker on a phone. | Offer eligible choices for ambiguous names. Carry no previous client results. Switching a pinned specialist offers a new chat. |
| [B2 · Coaching](../AGENT_SETTINGS.md) · `e7ae6ba` | Correct a specialist answer, cancel without losing the draft, then preview, save and restore a private instruction. | Check account and client scope. A named team suggestion needs Owner review and grants no access. |
| [B3 · Access](../../apps/web/src/components/settings/AccessSummary.tsx) · `8733938` | Compare report, detail and query access with actual permissions. Check mapping states and removal warnings. | Enabled reports work with queries off. Admin group assignment needs delegation. A stale edit cannot restore revoked access or resume a paused brief. |
| [B4 · Library](../ARTIFACTS.md) · `4328c72` | Save without rerunning, reopen the pinned revision from another chat and retain it on refresh failure. Dismiss a link and immediately open another. | The newer view stays open. Old upload estimates never become Library titles. Revocation hides the title and blocks the link. |

**Dependencies and limits.** Local setup previously reached `0015` with [private history](../../packages/db/migrations/0014_private_preferences.sql), [revision pins](../../packages/db/migrations/0015_artifact_pins.sql) and [repeatable 36](../../packages/db/repeatable/36_artifact_access.sql). History shows ten earlier instructions at most. Library checks up to 120 recent pinned views in active chats. Unfiltered historical queries cannot identify every contributing account.

### Fable QA and follow-ups

**Fable tested `5984e27` on the founder’s behalf.** [Verify the exact v0.3.0 candidate as Maya on desktop and phone](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/thread:delegated-task:command%3Amcp%3Ada274655-884b-40b7-bd63-817a9e3988ab%3Adelegate-task%3A48757e2a-3482-4891-a8e6-6d0365a7b10c). The run used synthetic data. For client switching, Fable tested only Cancel on the phone. It preserved the draft and selection. Fable sent no message, applied no correction, opened no private chat and changed no permissions.

**Limits.** Fable reopened the report and loaded its deep link directly. Browser Back/Forward and live preference changes were untested. Some phone Activity and card checks relied on accessibility and page text. Fable inspected the first 20 mappings, left switches untouched and could not observe a disabled source.

**Minor follow-ups for [#1](https://github.com/getkoup/koup-agents/issues/1).**

- **B3 · Square.** Reconcile “Access required” and “Access unverified” across Connections, Account and Access. An enabled switch must still make missing read access clear.
- **B3 with B1 · Label human roles separately.** View as showed 11 because it included three human assignment roles (Creative Team Manager, Video Editors and QC Reviewer) alongside the eight AI specialists in Access and the picker. Review confirmed no extra access. Chat accepts only AI agents, and assignments require a separate grant.
- **B4 · Library time.** Label the event and time zone. Verify the displayed time against that event after pinning.
- **B2 · Correction quote.** Show the quoted table or clearly indicate its omission so the user can identify the answer.
- **B1 and B4 · Phone labels.** At 375 px, make the agent, client and full pin title identifiable even when shortened.

### Earlier Batch B evidence

- `6f4d047` had 405 isolated tests, five typechecks, both builds and 170 rolled-back HTTP checks with FakeRunner. The test runner simulated agent responses.
- `b9edb28` ran locally with 428 isolated tests and 170 rolled-back HTTP checks. Before interruption Fable checked client confirmation at both widths and phone chat. The phone Library flow was unfinished. A test artifact may remain.
- `9b62380` had 429 tests and an independent runtime review pass. Later changes addressed historical upload titles (`d017044`) and delayed link cleanup (`4328c72`).
- `cf5d01d` was 63 commits ahead of `main`. Frozen install, five typechecks, offline Next and MCP builds and 436/436 isolated tests passed (190 runtime, 180 web, 66 selected MCP, release and installer tests). Review blocked release because linked refreshes and reformats could revive misleading upload titles or suppress legitimate titles. No final HTTP or Fable result was recorded for that revision.
- The replacement included [Library title checks](../../apps/runtime/tests/artifacts.test.ts) through `5a2c769` and [chat ordering checks](../../apps/runtime/tests/coaching.test.ts) through `0d3e334`. C1 was reused only for Batch B’s ordering fix.

## Batch A at a590032

**13 December 2026 · `v0.2.0` released locally.** The user delegated the T3 browser checks to Fable and did not personally test this release. The release handoff reported the following results.

| Stage | Status | Evidence or next action |
| --- | --- | --- |
| Compile and build | Passed | Five workspace typechecks, build with frozen dependencies, MCP bundle and production web build. |
| Tests | 334/334 passed | 137 runtime, 131 web and 66 across selected MCP, installer and release tests. Follow-up and privacy checks passed. |
| Fable visual | Passed | On desktop and a 375 px phone the numeric answer was visible. The daily booking table stayed in chat with a source label and no **View** button. |
| Fable functional | Passed | Fable rechecked the direct booking totals, private read-only preview and exit back to Owner on both sizes. |
| Independent review | PASS | The independent Astra reviewer approved the exact candidate. See the [version record](../RELEASES.md#version-record). |
| Merged | Yes | The reviewer merged `a590032` into local `main`. |
| Tagged | Yes | The reviewer created annotated tag `v0.2.0` at the same commit. The source bundle was verified. |
| Running | Unverified at release | See the [Batch B checkpoint](#batch-b-at-5984e27) for the later local test app. |

Local migrations reached `0013`, with updated repeatable SQL and an earlier approved profile refresh. GHL freshness is unverified. Square remains unavailable. See [recovery limits](../RELEASES.md#batch-a-release-notes).

## Earlier Batch A handoff

**13 December 2026 · Before the [final verdict](#batch-a-at-a590032).** No blocker was reported at handoff. Since `8a3c3b3`, `ea96679` adjusted four-column tables for phones and `a590032` refined booking and time zone follow-ups. Earlier results stay with the commits tested.

| Stage | Status at handoff | Owner and next action |
| --- | --- | --- |
| Compile and build | Awaiting evidence | Integrator records build and typecheck results for `a590032`. |
| Tests | Awaiting evidence | Integrator reports the suites run, including valid and invalid time zone follow-ups. |
| Fable visual | Awaiting evidence | Fable checks the numeric answer and all four daily columns on desktop and phone. |
| Fable functional | Awaiting evidence | Fable checks that “How many were cancelled?” keeps the booking dates and that unrelated arithmetic drops the booking context. |
| Independent review | Verdict pending | The Astra release reviewer checks the exact changes, results and any objections. |
| Merged | No | Only that reviewer may merge the approved commit into local `main` after all checks pass. |
| Tagged | No | Tracker records any new local tag and its target. `v0.1.1` points to `9fc0f02`, the local `main` at handoff. |
| Running | Unverified | Integrator identifies the revision actually running locally. |

## Batch B at handoff

These earlier branch results predate the [local release](#batch-b-at-5984e27). The next actions below were recorded at that handoff.

| Feature | Status | Next action |
| --- | --- | --- |
| [B1 · Confirm client switches and keep chat fluid](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:786ed1857ef17e7c1c498ebc5de72b2af6957f7bc16753760210c8a941e22830) | `1864338` independently checked | Integrator verifies that cancelling a switch preserves the draft. |
| [B2 · Apply corrections and choose who remembers](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:7d9fe1996526aa5801a86bb4a2211d4beeaa2cf7f0dade53abc45fc9f644c6c8) | `09ac57e` independently checked | Integrator checks that private edits stay with the right account. |
| [B3 · Explain effective access and synced sources](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:e4586a568020eb6cba0d724ea51eda40b497e19e367d91b125c18829cbd5f0b2) | `d9330fb` independently checked | Integrator checks that a stale edit cannot undo revocation. |
| [B4 · Private pinned artifacts across chats](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:da22907e4e810e87a637677e184cac8a0c12e3fa792a131324a4cc217a657f05) | In progress | B4 owner finishes the change and supplies the exact commit for checking. |

## Baseline at 63fc9a0

**Historical record.** All checkboxes, open questions and candidate assessments below describe the revisions named in each section. See the [current board](../PROJECT_BOARD.md#current-work) before starting work. The [founder choices](README.md#direction-confirmed-by-the-founder) now settle the deletion rule.

**13 December 2026 · `63fc9a0` · All 20 items have open acceptance work.** Only docs changed between the [guide](README.md) revision `e5e8514`, local tag `v0.1.0` at `b31c5a4` and this baseline. The [manifest](../../package.json) says `0.0.0`. A1–E4 are [program identifiers](program.md). See the [delivery record](../PROJECT_BOARD.md) for releases.

Each item starts with local code evidence, followed by what remains against the [roadmap](roadmap.md). Examples are acceptance targets. Observed results appear at the end. Profile instructions alone prove neither enforcement nor installation.

## Program checklist

### Batch 1

- [ ] **A1 · Everyday intelligence.** The [prompt](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/src/prompt.ts) encourages short answers, but [Mother](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/mother.md) starts with context and [lacks a report tool](../../packages/db/src/seed-data.ts). Answer “2 + 2” with 4 without a business read, handoff or artifact. Give Mira one typed, audited booking report subject to Analyst, client, source and skill checks. Route investigations to Analyst.
- [ ] **A2 · Booking facts.** [UTC creation counts](../../packages/db/src/workspace.ts) exclude deletions and cancellations. [Briefs](../../apps/web/src/components/briefs/ReportView.tsx) show cancellations separately. Preserve both. Count distinct creations from local midnight up to the next midnight, with cancellations from that group, remaining total, status timestamp and coverage. Confirm deletion handling.
- [ ] **A3 · Follow-up context.** [Clarification](../../apps/runtime/src/clarification.ts) requires an adjacent, exact Mother refusal. [Successful report history](../../apps/runtime/src/report-events.ts) stops at card creation. Resolve “Mangoo” → “Mango Hand Car Wash” across specialist replies. Bind queued “add revenue” to that completed turn. Retain Dec 9–11, zone, client IDs, campaign level, statuses, page and measures. Exclude later, unrelated or revoked evidence.
- [ ] **A4 · Support privacy.** [View as](../../apps/runtime/src/api/routes-personal.ts) audits entry and exit. The [router](../../apps/runtime/src/api/router.ts) blocks edits but [chat reads](../../apps/runtime/src/api/routes-chat.ts) inherit teammate visibility. Default to layout and permissions. Enforce a separate audited chat selection across lists, search, navigation, links, artifacts and streams. Clear it on exit.

### Batch 2

- [ ] **B1 · Conversation controls.** [ChatView](../../apps/web/src/components/chat/ChatView.tsx) allows specialist changes that [pinned chats reject on send](../../apps/runtime/src/api/routes-chat.ts). Offer a new chat instead. Confirm typed client switches among eligible matches. Preserve drafts, queue order, stop, [retry](../../apps/runtime/src/chat-tasks.ts) and replay.
- [ ] **B2 · Coaching and memory.** [Commands](../../apps/web/src/components/chat/commands.ts) stage preferences and suggestions. [Studio](../../apps/runtime/src/studio.ts) versions shared edits. Private edits replace text. Apply corrections immediately, then offer an editable preview. Show scope, history and available rollback across conversation, person, client and agency boundaries.
- [ ] **B3 · Effective access and connections.** [People](../../apps/runtime/src/api/routes-core.ts), [tool grants](../../packages/db/repeatable/15_permissions.sql) and [connections](../../apps/runtime/src/connections.ts) are separate. Show effective reports, detail, query limits, assignment and approval rights per person and client. Explain blockers, mapping, readability, freshness and revocation impact on chats, jobs and briefs.
- [ ] **B4 · Private saved work.** [Save and pin](../../apps/runtime/src/artifacts.ts) preserve a delivered message in its chat. Resolve “save this” without rerunning, clarify ambiguity and index pins privately across chats. Revalidate exact revisions. “Make that a table” stays inline.

### Batch 3

- [ ] **C1 · Report intelligence.** [Discovery](../../packages/mcp/src/discovery.ts) gates reports and [schemas](../../packages/mcp/src/catalog.ts). [Queries](../../packages/mcp/src/query.ts) use one view and ≤500 rows per page. Prefer named reports, compare periods and reconcile exact and unmatched counts. Catalog relationships, permissions, clocks and coverage. A DM label alone cannot prove a first-ever booking.
- [ ] **C2 · Business rules.** [Lead SQL](../../packages/db/repeatable/30_views.sql) selects DM, website or form once per row. [Ads](../../packages/mcp/src/ad-breakdown.ts) separate unmatched and unpriced bookings, report expected USD value and withhold CPL, CAC and booking ROAS on partial spend. [Square](../../packages/db/repeatable/45_square.sql) separates payments and refunds by currency. Let Owners preview, test, publish and restore versioned formulas, units and client exceptions. Preserve historical references.
- [ ] **C3 · Agent management.** [Studio](../../apps/runtime/src/studio.ts) covers templates, instructions, tools, handoffs, run analytics, feedback and restore. [Assignments](../../apps/runtime/src/api/routes-personal.ts) stay separate. Add managed knowledge, workflow editing and a test playground. Reject skills outside current limits on restore or review.
- [ ] **C4 · Artifacts and components.** [Add and refresh](../../apps/runtime/src/artifacts.ts) preserve revisions with [KPIs and breakdowns](../../apps/web/src/components/chat/ReportBlock.tsx), [tables and CSV](../../apps/web/src/components/chat/AnswerTable.tsx), [bars and trends](../../apps/web/src/components/chat/AnswerChart.tsx). Add Run for yesterday and validated funnel, gallery, timeline, insight and action components. Bind export and [drill-down](../../apps/runtime/src/workspace.ts) to verified rows. Reject ambiguous targets and executable UI.

### Batch 4

- [ ] **D1 · Reusable dashboards.** Chat and briefs prefill a [fixed-client layout](../../packages/db/migrations/0009_dashboards.sql). [Reader-specific comparisons](../../apps/runtime/src/briefs.ts) end at the data cutoff. Add reusable layouts, ordered pages, versioned views, saved sorts and zones. Apply grants before ranking. Clear results on client switch and ignore late responses.
- [ ] **D2 · Collaboration.** [Sharing](../../apps/runtime/src/dashboards.ts) requires the creator to be Owner, rechecks both parties and rejects stale audience revisions. Add creator invitations, explicit page editing, conflicts and revocation. Hide restricted titles, filters and thumbnails even from editors.
- [ ] **D3 · Daily operations.** [Agency tickets](../../apps/runtime/src/daily.ts) and [private briefs](../../apps/runtime/src/briefs.ts) run independently. Surface missed syncs, overdue follow-up, creative and upload delays, goal misses and pending approvals. Link evidence to one card per issue across repeated reviews.
- [ ] **D4 · Specialist analysis.** [Analyst](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/account_analyst.md) can request Meta and Sales [handoffs](../../packages/db/repeatable/40_mcp.sql). Reconcile fatigue, response times, stalled deals and outcomes. Measure impact after changes. Require verified editor → asset → ad → booking IDs. Never attribute by filename.

### Batch 5

- [ ] **E1 · Upload preparation.** [Agent 1](../../packages/db/repeatable/35_uploads.sql) provides a snapshot separate from [local creative work](../../apps/runtime/src/followup.ts). Connect verified tasks through both QC stages. Validate placement, copy, files and assignee. Draft approval cannot authorize upload, activation or budget changes.
- [ ] **E2 · Connector execution.** [Source mappings](../../packages/db/repeatable/25_connections.sql) control reads. [Ad requests](../../apps/runtime/src/gate/simulate.ts) and [group messages](../../apps/runtime/src/api/routes-groups.ts) are simulated. Define shared coverage checks and separate write grants for Meta, GHL workflows, notifications and push. Record intent, deduplication key and receipt. Reconcile uncertain sends before retry. Keep live execution off.
- [ ] **E3 · Reliability.** [Dispatcher](../../apps/runtime/src/dispatcher.ts) orders turns, leases work, checkpoints sessions and bounds retries. [Events](../../apps/runtime/src/events.ts) support replay. Measure first text, completion, failures, handoffs, per-tool cost and accuracy on matched questions. Test concurrent reads, recovery without duplicate effects and session isolation across different client subsets.
- [ ] **E4 · Agency pilots.** [Local sign-in](../../apps/runtime/src/api/routes-core.ts) uses a picker and [Hermes](../../hermes/install.ts) shares one home. Authenticate membership. Isolate DB, source role, secrets, profiles, queues, files, backups, usage and emergency controls. Rehearse restore and deny cross-agency links, streams, jobs and approvals for same-named clients.

## Founder decisions

The [15 confirmed decisions](README.md#direction-confirmed-by-the-founder) appear in guide order. **Open** means the requested behavior is missing. **Partial** indicates an existing subset. **In place** applies only to the stated scope.

| Decision · program | Baseline | Accept | Prevent |
| --- | --- | --- | --- |
| 1. Simple booking count · A1 | Open | Mira reports Mango's count for yesterday in one call, with date, basis and coverage. | No fallback to Meta after Analyst denial. |
| 2. Different named client · B1 | Open | Confirm The Wash, recheck access and carry only the question and filters. | Decline keeps Mango. Ambiguity reveals no hidden client. |
| 3. Evidence missing · C1, D4 | Partial | Return covered bookings and explain missing spend. A covered empty day can show zero. | Never substitute an older day, invent a cause or divide by incomplete totals. |
| 4. Useful answer · B4 | Partial | Meet opens the pinned revision from another chat. Plain text stays a snapshot. | Priya cannot open Meet's private pin, even with Mango access. |
| 5. Relative dates · C4 | Partial | Friday refresh of Monday's “yesterday” repeats Sunday. Run for yesterday creates Thursday's revision. | A failed or incomplete refresh cannot replace Sunday. |
| 6. Correction · B2 | Partial | Separate DM leads now. Offer private memory or an Owner-reviewed suggestion. | Discard leaves preferences unchanged. No automatic team learning. |
| 7. Owner support · A4 | Open | Maya sees layout first, then one audited, read-only chat. | A second chat, old tab or replay after exit reveals no private content. |
| 8. General queries disabled · B3, C1 | In place per specialist | A [standard report](../../packages/mcp/src/reports.ts) still runs with `query_data` disabled. | Block flexible queries and contact lists. Check old detail links and every handoff separately. |
| 9. Admin scope · B3 | In place | Omar can reassign teammates' clients. Group assignments require [Owner delegation](../../apps/runtime/src/api/routes-personal.ts). | Deny self-promotion, changes to the Owner, individual overrides and connection changes. |
| 10. Booking headline · A2 | Partial | Ten created, two now cancelled, eight remaining. | Exclude older bookings cancelled today. Keep cancellation dates and scheduled starts separate. |
| 11. Time zones · A2, C2 | Partial | Label dates in `America/New_York` and UTC side by side, including 23- and 25-hour days. | Never sum overlapping windows or relabel Meta days as agency reporting days. |
| 12. Dashboard preferences · D1, D2 | Open | Remember Meet's booking ranking and campaign page. Share the layout with Priya. | No hidden clients, mixed-currency ranking or silent changes to defaults. |
| 13. Default date rule · D1 | Open | Use the comparison zone requested, then saved zone, then each client's local day. | Ask if unknown. Never infer zone from delivery time or cutoff. |
| 14. Invitations · D2 | Partial | Meet can invite Priya if eligible. Only the Owner can choose everyone eligible. | A stale share dialog cannot restore withdrawn access. |
| 15. Collaboration · D2 | Open | Priya sees the same pages and adds cancellations only after Meet grants editing. | Reject stale or revoked edits and show intervening changes. Editing grants no account access. |

**Unresolved choices** include deletion handling for the new headline, automatic custom exploration and whether shared dashboards allow client switching.

## Operational checks to preserve

Use the [original scenarios](../SPEC.md), [role definitions](../../packages/db/src/seed-data.ts) and [card history](../../apps/runtime/src/cards.ts). Inspect child outcomes even when the parent is done.

| Workflow | Local path and regression check |
| --- | --- |
| Agency review | Trigger the 07:00 [scheduler](../../apps/runtime/src/main.ts) twice. Expect one system-scoped Mother ticket and Analyst child per selected client and local date. A parallel CPL question leaves the audit untouched. Route marketing to Meta and sales issues to Sales. Stop on insufficient evidence. |
| Morning brief | Meet's 09:00 Asia/Kolkata [brief](../../apps/runtime/src/briefs.ts) compares UTC booking periods with optional Meta and Sales sections. Only Meet opens the result. Revoking Sales removes response metrics. Losing client or Analyst access pauses delivery until deliberate resume. No agency ticket or external send. |
| Meta | [Meta Manager](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/meta_manager.md) checks ad and ad-set spend and last spend date before proposing a pause or budget move. Verify the entity, rationale, expected effect and request ID. No new ads or live changes. |
| Agent 1 | Use [current upload state](../../packages/db/src/workspace.ts), never spend. One `in_queue` task with three files counts once. Separate production, active attention, uploaded and untracked. Require a visible active client, specialist report skill and either Meta or Creative Head reporting access. Reject dated snapshot requests. |
| Creative production | Creative Head → human manager → image prompts or video editor → AI QC → human QC → Meta. [QC failure](../../packages/db/repeatable/40_mcp.sql) returns issues to Image Ads. A pass creates a human task. No image generation or publication. |
| Sales and Liaison | Simulated “junk leads” objection → [Liaison](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/client_liaison.md) → [Sales](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/sales_manager.md). [Compare](../../packages/mcp/src/reports.ts) human vs all replies within five minutes, attendance by start date, stale deals and location evidence. Missing location is unknown. Escalate supported marketing findings to Meta. Return client-safe counts only. |
| Safety and watchdog | [Limits](../../apps/runtime/src/gate/limits.ts) → configured review → automatic or human decision → [simulated apply](../../apps/runtime/src/gate/gate.ts). With defaults, 100 → 300/day needs [`all` and client access](../../apps/runtime/src/access.ts). Asha cannot approve. Group requests require a person. The kill switch blocks approval. Overspend can trigger simulated reversal. Missing spend rows yield `no_new_data`. |
| Account Success | [Confirmation](../../packages/db/repeatable/40_mcp.sql) schedules days 3 and 7 by default. [Outcomes](../../packages/db/repeatable/20_private.sql) route improvement to Liaison and poor results to Analyst. Without post-change rows, record `inconclusive_no_data` and stop. |

**Open end-to-end check.** Investigate Mango's last seven days across ads, creatives, leads, bookings, cancellations, Sales and collections. Separate facts, hypotheses, gaps and recommendations. Preserve dates, metrics and grants when previewing the dashboard, morning brief, invitation to Meet and corrective assignments. Cancel before saving or retry only failed steps.

## Evidence and limits

- **261 tests passed at `63fc9a0` with frozen dependencies.** 107 [runtime tests](../../apps/runtime/tests) excluding the live socket suite, 27 MCP tests ([reports](../../packages/mcp/test/reports.test.ts), [creative](../../packages/mcp/test/creative.test.ts), [entities](../../packages/mcp/test/entities.test.ts)) and 127 [web tests](../../apps/web/package.json). Coverage includes [references](../../apps/runtime/tests/workspace.test.ts), [revocation](../../apps/runtime/tests/artifacts.test.ts), [brief redaction](../../apps/runtime/tests/briefs.test.ts), [limits](../../apps/runtime/tests/limits.test.ts) and [skills](../../apps/runtime/tests/studio.test.ts).
- **In-memory observations.** With [PGlite](../../packages/mcp/test/report-fixture.ts) and queries disabled, ten creations with two cancellations returned eight UTC operational bookings. Out-of-scope client, contact list and flexible query calls failed. After a 10:03 UTC report completion, a 10:02 queued card saw zero references and a 10:05 card saw one. Preview listed a synthetic chat title without chat selection.
- **Limits.** No service, persistent DB, profile, provider, browser or live model checks. The [recorded Square probe](../DATA_ACCURACY.md#square-prerequisites-and-checks) lacked source access. Expected prices and won deals cannot establish collections. Verify [Windsor spend](../../packages/db/src/meta-report.ts), GHL freshness and copy age independently.

## Batch 1 candidate at 94532ad

**Candidate only.** This comparison uses committed source and test cases from `63fc9a0..94532ad` on `integration/intelligence-a`. The local tag `v0.1.1` at `9fc0f02` covers release tooling. No Batch 1 release is claimed.

### What changed against the founder decisions

| Item · [decision numbers](#founder-decisions) | Candidate evidence | Remaining acceptance work |
| --- | --- | --- |
| **A1** · 1, 8 | Migration `0011`, [permissions](../../packages/db/repeatable/15_permissions.sql) and [MCP](../../packages/mcp/src/tools.ts) give Mira one direct report, `booking_counts`. In `packages/mcp/test/mother.test.ts`, it works with queries off. Losing Analyst reporting, client scope or a GHL location blocks it. Ask-only access allows investigation but denies assignment. | Check [Mira’s instructions](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/mother.md) against tool history after profile sync. Expect no tools for “2 + 2”, one count after context lookup for “Mango bookings yesterday?” and Analyst routing for “why?”. A denied count must stop without rerouting. |
| **A2** · 10, 11 | `packages/db/src/booking-counts.ts` counts distinct creations by requested or client clock, with labeled agency or UTC fallback. `packages/mcp/test/booking-counts.test.ts` covers 23- and 25-hour days. The Denver fixture for March 9, 2025 has five created, one now cancelled, four remaining and two deletions excluded. The UTC operational series still gives three. | Confirm whether deleted records belong in the headline. Each call takes one zone. Verify the same date in Denver and UTC side by side without summing the overlapping days. |
| **A3** · follow-ups | [Clarification](../../apps/runtime/src/clarification.ts) and [history](../../apps/runtime/src/report-events.ts) follow the preceding question and its delivered replies. `apps/runtime/tests/followups.test.ts` covers a paraphrased “Mangoo” miss, queued “add revenue”, campaign dates, statuses, page and the direct booking clock. It excludes later, foreign and revoked references. Sessions require matching client sets. Retries also require the same card to resume. | Recheck `55ee7ea` in the merge. When a source check fails with an error, `apps/runtime/src/chat-session.ts` starts fresh without references or a saved session. Verify that ordinary replies and retries both avoid stale context. |
| **A4** · 7 | Migration `0012`, `apps/runtime/src/api/routes-support.ts` and `apps/web/src/components/SupportView.tsx` limit preview to permissions, layout and activity counts. The chooser gives IDs and update times only. An audited read returns one five-minute snapshot of up to 200 messages. `apps/runtime/tests/support.test.ts` covers denied second reads, links, streams, revocation and exit. | Check the signed-in flow across tabs. Open one chat, revoke access or exit elsewhere, then revisit the old tab and direct link. Neither should restore text. |

The A3 and A4 fixtures address both [baseline observations](#evidence-and-limits). I did not rerun them against the candidate.

| Other decisions | Status at this target |
| --- | --- |
| 2 · Client switch | The prompt asks for confirmation. B1 still needs an explicit accept or decline flow and pinned specialist handling. |
| 3 · Evidence missing | GHL sync and copy times remain unknown. Read time cannot certify completeness, so empty days return null. Verify that missing Sales evidence leaves supported counts visible without implying a cause. |
| 4, 5 · Save and refresh | [Artifact tests](../../apps/runtime/tests/artifacts.test.ts) check that refresh retains booking dates and zone, rejects a changed zone and hides revoked views. Cross-chat pins and Run for yesterday remain open. |
| 6 · Correction | Name correction applies to the unresolved question. Offering private memory or a reviewed team rule still needs B2. |
| 9 · Admin scope | Admins can change eligible teammates’ clients. Group assignments still require Owner delegation. The integration owner reports B2 and B3 in progress. |
| 12, 13 · Dashboard defaults | [Layouts](../../apps/runtime/src/dashboards.ts) remain fixed to one client. Remembered ranking, attached pages and the saved zone with client-local fallback remain open. A2’s fallback applies to reports only. |
| 14, 15 · Invitations and collaboration | Sharing still requires an Owner who created the dashboard. Other creators cannot invite Priya or grant page editing yet. |

### Operational continuity and verification

- **Agency review and private briefs.** Daily tickets retain UTC operational counts. Mira’s direct tool rejects daily cards. [Brief tests](../../apps/runtime/tests/briefs.test.ts) cover local scheduling and redaction. The [HTTP scenarios](../../apps/runtime/tests/personal.integration.ts) include pausing on Analyst report loss and denying another reader.
- **Meta, Agent 1 and creative QC.** [Prompts](https://github.com/getkoup/koup-agents/blob/v0.3.15/apps/runtime/src/prompt.ts) still route upload questions to a specialist for the undated task snapshot. Check that one queued task with three files counts once and that failed QC returns work to production without publication.
- **Sales and Liaison.** [Shared instructions](https://github.com/getkoup/koup-agents/blob/v0.3.15/hermes/souls/_common.md) retain required findings and handoffs when GHL evidence is incomplete. Check that Sales separates staff replies from automation and returns a client-safe summary to Liaison without inventing a location count.
- **Approvals, watchdog and Account Success.** HTTP scenarios reject a revoked Meta proposal. The full simulated approval, reversal and day 3 and 7 follow-ups still need workflow evidence. The combined Mango investigation and dashboard, brief, sharing and assignment request remains open.

**Integration owner’s evidence at `69f7750`.** The owner reported 132 runtime, 127 web and 64 isolated SQL and release tests passing, along with five typechecks, the MCP build, an isolated web production build and 164 HTTP checks in a rolled-back transaction. The compiled support component passed visual inspection with placeholder data at 1100×725 and 375×812.

**Open at `94532ad`.** Final checks including the source-failure change in `55ee7ea` merged at `94532ad`, installed Hermes instruction sync and user smoke. Runtime prerequisites include migrations `0011` and `0012` plus the updated repeatable SQL. This comparison did not inspect installed state.

## Batch 1 candidate at 8a3c3b3

**13 December 2026 · `integration/intelligence-a` · Rechecks underway.** Source comparison against [founder decisions](#founder-decisions). The integration owner supplied the operational evidence below. The user designated Fable to perform live checks.

| Item · decisions | Evidence and remaining checks |
| --- | --- |
| A1 · 1, 8 | Mira returned 4 with zero tools. Fable found that Markdown rendered `4.` as an empty list. Recheck [the text fix](../../apps/web/src/components/Markdown.tsx). Direct counts require Analyst reporting but work with queries off. Investigations still route to the Analyst. |
| A2 · 3, 10, 11 | The user confirmed the rule in `access-and-data.md` at `8a3c3b3`. Count distinct non-deleted creations by local day, show current cancellations within that group and list deletions separately. Live scope, clock and counts matched the authorized query. Daily rows appeared as bullets. Recheck [uniform lists as tables](../../apps/web/src/components/chat/alignedTables.ts). Side-by-side zones and GHL freshness remain unverified. |
| A3 · 4, 5 | [Follow-ups](../../apps/runtime/src/clarification.ts) distinguish “In UTC?” from standalone arithmetic. Interrupted reports require fresh reads. [Saved reports](../../apps/runtime/src/artifacts.ts) recheck sources at dispatch and handoff. Verify revocation while queued. Run for yesterday remains open. |
| A4 · 7 | Fable checked View as (permissions, no chat titles) and Return to Owner before the coordinator label changed. Opening a chat requires a separate audited read. Migration `0013` revokes previews on authority loss. Recheck “Bookings only” and ensure an old tab cannot restore a revoked chat. |

The approved installer backed up and updated ten existing `SOUL.md` files. The recheck found no differences. Local Agents migrations reached `0013`. PGlite workflow checks passed for creative fixes through human review, reinvestigation and Liaison outcomes. Replaying confirmation left exactly two follow-ups, on days 3 and 7. No live actions were taken.

### Batch 2 branch snapshot

These commits are separate from `8a3c3b3`. The last column lists checks for the combined build.

| Branch · decision | Present on branch | Outstanding check |
| --- | --- | --- |
| `work/b1-conversation` · `1864338` · 2 | Client confirmation, a choice for ambiguous names and a new chat for a different specialist. | Cancel keeps the draft. A confirmed repeat carries authorized filters without prior client evidence. |
| `work/b2-coaching` · `09ac57e` · 6 | Chat corrections, versioned private preferences (`0014`) and named suggestions. | Switching accounts cannot apply a stale draft. Only Owner review changes shared rules. |
| `work/b3-access` · `d9330fb` · 8, 9 | Per-client permissions, source status, removal warnings and stale edit checks. | Admins still need delegation to assign groups. A stale edit cannot restore a revoked client or restart paused briefs. |
| `work/b4-library` · `8c10dd0` · 4, 5 | Save without another run, pin a private revision (`0015`) and recheck source coverage. | A failed refresh preserves the pin. Losing the last source hides its title and blocks its link. |

Decisions 12–15 on reusable dashboards, date defaults, invitations and shared editing remain with D1 and D2.
