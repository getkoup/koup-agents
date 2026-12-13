# Koup Agents · Product guide

[Start here](../START_HERE.md) · [Plan and acceptance](program.md) · [Delivery evidence](progress.md) · [Interactive examples](index.html)

**Start with the question someone wants to answer.** “What changed yesterday?” should lead to a short, supported answer in chat. A saved view, dashboard or invitation is a separate choice.

## Ten product decisions

**13 December 2026 · Founder direction.** These decisions guide future work. The [release record](../RELEASES.md) and [verification evidence](progress.md) show what has been delivered and tested. The final column gives an example to verify.

| Decision | Expected behavior | Check |
| --- | --- | --- |
| 1. Direct answers | Mira answers within the person’s enabled read permissions. Specialists collaborate when their expertise helps. | A denied read stays denied through a handoff. |
| 2. Trusted calculations | Discover permitted datasets, relationships and definitions. Reuse Platform logic, preserve dates and sources, and explain uncertainty. | Separate estimated booking value from verified collections. Never add overlapping totals. |
| 3. Private preferences | Keep low-risk preferences personal. Confirm significant changes to shared client, specialist or agency knowledge. | Show source, time, scope, review and removal. A private correction cannot change another person’s answers. |
| 4. Skills and workflows | Teach a reusable skill in chat. The workflow says when and how to use it, leaving room to investigate while retaining mandatory checks. | Test, review and version a shared change before use. |
| 5. Owner controls | Chat and Settings use the same authorization, validation and audit trail for behavior, skills, rules and permissions. | A change forbidden in Settings is also forbidden in chat. |
| 6. Human review | Preserve daily work, approvals and safeguards. Future autonomous learning, background extraction, optimization and external execution stay off by default behind separate flags. | A suggestion cannot activate a feature, publish an ad or change a budget. |
| 7. One voice | Mira normally gives one answer. An explicit request can open a visible discussion among specialists. | Mira explains disagreements and reconciles the findings. |
| 8. Responsive chat | Investigations can continue while ordinary chat stays lightweight. Keep separate work distinct from follow-ups. | Show progress, allow cancellation and recover without duplicating work. |
| 9. Source freshness | Prefer synchronized records. Offer live fallback only when available and authorized. | Identify coverage, source age and gaps. Unknown activity cannot be reported as zero. |
| 10. Koup and Hermes | Koup owns permissions, business state, configuration, memory and task history. Hermes handles reasoning and authorized tool calls. | Keep the model configurable without changing access or losing history. Automatic routing can wait. |

## Explore

The [offline board](index.html) illustrates the original discovery pass at `e5e8514` using fictional examples. It needs no server or installation. Its controls never query the app, contact providers or grant access.

| Section | What to try | Related document |
| --- | --- | --- |
| [Priorities](index.html#plan) | Compare what exists, what comes first and what can wait | [Backlog and acceptance examples](roadmap.md) |
| [Chat](index.html#chat) | Follow a quick lookup, investigation, client switch, save or correction | [Chat sequence, cards and Hermes](architecture.md) |
| [Access](index.html#access) | Compare Owner, Admin, Member and Owner preview. Try a restricted query, delayed sync or client reassignment. | [Database permissions and data definitions](access-and-data.md) |
| [System](index.html#system) | Follow a request, source data, chart rendering and recovery | [System diagrams](architecture.md) · [Operator playbook](operations.md) |
| [Dashboard](index.html#dash) | Switch viewer and client, compare booking time zones, explore the four breakdowns and change the sample portfolio ranking. Demo Auto illustrates a late source. | [Dashboard implementation](../DASHBOARDS.md) |
| [Decisions](index.html#decide) | Read agreed defaults and record your answers to the remaining questions | [Implementation order](roadmap.md) |

**Working notes.** Open the file directly to use browser-local draft storage where supported and export decisions as Markdown. Embedded previews keep drafts in the tab and provide text to copy. Export before closing. Neither mode sends your input anywhere or edits project files. Keep personal or client data out of notes, especially on a shared device.

## Direction confirmed by the founder

These 15 earlier choices retain their original order for the [historical acceptance examples](progress.md#founder-decisions). The booking and clock rules include the later clarifications. See [access and data](access-and-data.md) for the permission model.

| Situation | Agreed behavior |
| --- | --- |
| Simple booking count | Mira uses an authorized standard report directly. The Analyst handles investigations. |
| Different named client | Ask before changing the selected client even when both are allowed. |
| Evidence missing | Answer from the supported portion and explain which evidence is unavailable. |
| Useful answer | Keep simple tables inline. Save on request in the chat. Index private pins across chats. Use a revision timeline and one main chart per artifact. Only offer details for exact authorized rows. |
| Relative dates | Refresh the original dates. Keep the last eligible view on failure. Offer a separate Run for yesterday action to roll the date forward. |
| Correction | Apply it now. Offer to remember it privately or propose a reviewed shared rule. |
| Owner support | Show permissions and layout by default. Reading a specific chat requires a separate audited action. |
| General queries disabled | Keep enabled standard reports available. Block flexible record queries. |
| Admin scope | Keep client grants with Admins. Group assignment requires separate Owner delegation. |
| Booking headline | Count distinct non-deleted creations on the selected day. Show current cancellations within that group, remaining bookings and deletions separately. Keep attributed bookings distinct. |
| Time zones | Allow requested time zones and side-by-side comparisons. Always label the date and clock used. |
| Dashboard preferences | Let the user ask the agent to arrange portfolio ranking, attached pages and views. Remember their choices and support direct sharing with a teammate. |
| Default date rule | Use the explicit time zone first, then the saved dashboard zone, then each client’s local day. |
| Invitations | Any creator can invite selected teammates to their own dashboard. Only the Owner may share with everyone eligible. |
| Collaboration | Teammates share the same pages. Editing requires an explicit grant from the creator. |

## What the evidence supports

The original discovery pass at `e5e8514` covered conversation and artifacts, access and settings, reporting and sync, and Hermes operations. These measurements predate the releases.

- **Scope.** Of 32 root chat question cards observed locally, 24 had no single client ID and more than one client in scope. This describes the stored grant scope. It does not establish that the person asked about multiple clients or that every client was queried.
- **Time.** For 18 routed local questions with a successful specialist result, the median elapsed time from root card creation to the last successful specialist question run finishing was 54.1 seconds. The sample includes investigations. This measures neither time to first visible text nor the cost of delegation alone. It motivates a controlled comparison for everyday questions.
- **Source age.** The local Agents cutoff was December 11. The newer cached Platform revision targets 15-minute Windsor and GHL syncs. The older working checkout differs. Neither proves a job ran, the protected copy caught up, or all sources cover December 12. [Evidence and caveats](access-and-data.md).
- **Collections.** The Square switch was enabled and the source read probe failed. Cash collected remains unverified. No provider calls, data refreshes, migrations, permission changes, deployment or live model tests were part of this documentation pass.

## Still open

Decide which comparisons belong on the first screen, when a longer investigation begins, what can become a private draft automatically and which morning workflow to prove first. Test the [proposed scenario](program.md#first-acceptance-scenario) before treating these as settled.

### Existing references

[Application setup](../../README.md) · [Design specification](../SPEC.md) · [Personal agents](../PERSONAL_AGENTS.md) · [Agent skills and coaching](../AGENT_SETTINGS.md) · [Artifacts](../ARTIFACTS.md) · [Connected reports](../CONNECTED_REPORTS.md) · [Reporting accuracy](../DATA_ACCURACY.md) · [Dashboards](../DASHBOARDS.md)
