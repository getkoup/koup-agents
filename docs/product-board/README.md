# Koup Agents · Product guide

[Open the interactive product board](index.html) · [Product backlog](roadmap.md) · [Existing delivery record](../PROJECT_BOARD.md)

**Start with the question someone wants to answer.** Mira should be able to handle ordinary conversation, run a permitted report for a straightforward number, and ask the Analyst to investigate when the user wants an explanation. The same access rules follow the request into every report, record, artifact and dashboard.

This directory describes the local application at `e5e8514` and the design decisions made on **13 December 2026**. The board is standalone documentation. Its chat and dashboard examples are fictional, and the controls illustrate proposed behavior. They never change permissions, call providers or query the app.

## Explore

Open `index.html` directly in a browser. No server or installation is required. Pick a section from the top navigation.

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

These are product requirements. Some require changes to the application. The Access page describes current capabilities.

| Situation | Agreed behavior |
| --- | --- |
| Simple booking count | Mira uses an authorized standard report directly. The Analyst handles investigations. |
| Different named client | Ask before changing the selected client even when both are allowed. |
| Evidence missing | Answer from the supported portion and explain which evidence is unavailable. |
| Useful answer | Save inside the chat. Make pinned items available in a private library across chats. |
| Relative dates | Refresh the original dates. Offer a separate Run for yesterday action to roll the date forward. |
| Correction | Apply it now. Offer to remember it privately or propose a reviewed shared rule. |
| Owner support | Show permissions and layout by default. Reading a specific chat requires a separate audited action. |
| General queries disabled | Keep enabled standard reports available. Block flexible record queries. |
| Admin scope | Keep client grants with Admins. Group assignment requires separate Owner delegation. |
| Booking headline | Count every booking created during the selected day. Show cancellations within that group separately. |
| Time zones | Allow requested time zones and side-by-side comparisons. Always label the date and clock used. |
| Dashboard preferences | Let the user ask the agent to arrange portfolio ranking, attached pages and views. Remember their choices and support direct sharing with a teammate. |
| Default date rule | Use the saved dashboard time zone if present. Otherwise use each client’s local day. |
| Invitations | Any creator can invite selected teammates to their own dashboard. Only the Owner may share with everyone eligible. |
| Collaboration | Teammates share the same pages. Editing requires an explicit grant from the creator. |

## What the evidence supports

Four independent Astra reviews covered conversation and artifacts, access and settings, reporting and sync, and Hermes operations. I checked the owning source and aggregate local development records. This was a discovery pass. Existing implementation test results belong to the [delivery record](../PROJECT_BOARD.md).

- **Scope.** Of 32 root chat question cards observed locally, 24 had no single client ID and more than one client in scope. This describes the stored grant scope. It does not establish that the person asked about multiple clients or that every client was queried.
- **Time.** For 18 routed local questions with a successful specialist result, the median elapsed time from root card creation to the last successful specialist question run finishing was 54.1 seconds. The sample includes investigations. This measures neither time to first visible text nor the cost of delegation alone. It motivates a controlled comparison for everyday questions.
- **Source age.** The local Agents cutoff was December 11. The newer cached Platform revision targets 15-minute Windsor and GHL syncs. The older working checkout differs. Neither proves a job ran, the protected copy caught up, or all sources cover December 12. [Evidence and caveats](access-and-data.md).
- **Collections.** The Square switch was enabled and the source read probe failed. Cash collected remains unverified. No provider calls, data refreshes, migrations, permission changes, deployment or live model tests were part of this documentation pass.

## Maintain the board

1. Start in the owning code. Link the implementation, record the local revision and distinguish observed behavior from proposed behavior.
2. Update the relevant guide and the corresponding section in `index.html`. Its embedded data includes the use cases, role matrix, system flows, sample clients and interview questions. Use invented examples. Preserve question order for saved drafts or change the storage version when moving choices.
3. Update the agreed table only after confirmation. Keep notes about a future feature separate from implementation status. When the feature ships, record its verification, limitations and reversal path in [the project board](../PROJECT_BOARD.md).
4. Check all relative links, the diagrams and both desktop and phone layouts. The source diagrams use Mermaid. The offline board provides an accessible text path without requiring a Mermaid plug-in.

### Existing references

[Application setup](../../README.md) · [Design specification](../SPEC.md) · [Personal agents](../PERSONAL_AGENTS.md) · [Agent skills and coaching](../AGENT_SETTINGS.md) · [Artifacts](../ARTIFACTS.md) · [Connected reports](../CONNECTED_REPORTS.md) · [Reporting accuracy](../DATA_ACCURACY.md) · [Dashboards](../DASHBOARDS.md)
