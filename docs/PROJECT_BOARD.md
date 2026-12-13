# Koup Agents project board

Use this board to see what changed, what comes next and how each change was checked. The integration owner updates this file. Each feature branch records its own findings in the linked notes as they become available. Keep customer records, credentials and chat transcripts out of these notes.

## In progress

| ID | Work | Evidence required for acceptance |
| --- | --- | --- |
| DATA-1 | Trace representative chat requests from the original question through the available tools and data. Resolve missing campaign value and identify Square payment coverage. | Reproducible examples, source and period, separate booking value and payment totals, unpriced and unmatched records, no double counting or cross-client data |
| SET-1 | Make the agent roster, system and custom counts, live instances, capabilities and coaching understandable in Settings. | Clear owner controls, accurate user-specific access, read-only previews, tested edits and history |
| QA-1 | Establish repeatable local checks for the Owner, an Admin and members with different client scopes. | Sign-in, chat, access changes and negative cases on isolated data, with no provider writes |

## Next

| ID | Depends on | Deliverable |
| --- | --- | --- |
| CHAT-1 | Existing board | Keep ordinary responses and Markdown tables in chat. Create artifacts only on a deliberate request or /artifact. Preserve earlier saved links. |
| CHAT-2 | CHAT-1 | Persist each artifact with its authorized report inputs, views, timeline and pin. Support refresh and adding data without losing the original. |
| DATA-2 | DATA-1 | Help agents discover allowed sources, choose a report, explain gaps and refine a query using the same requested client and dates. Cover follow-ups and partial source coverage. |
| SET-2 | SET-1 | Improve personal and specialist replies with inspectable preferences and reviewed shared changes. No learning step grants permissions. |
| DASH-1 | CHAT-2 | A dashboard for briefs and saved views. Support natural-language creation and owner sharing with workspace members. Recheck access for each reader on every load and refresh. |
| EXT-1 | DATA-1 | Keep new data sources easy to add. Document the smallest tested path for Square, Meta and a future push integration. Keep credentials server-side. |
| QA-2 | Each integrated change | Verify login, conversation continuity, access boundaries, desktop and mobile layouts, and production build. Record independent review, user checks and release decisions. |

## Done

| Baseline | Result |
| --- | --- |
| 128ef2f | Plain chat tables, conditional details and a searchable timeline with one active chart per artifact. 202 tests passed. Desktop, mobile and user click-through confirmed. |

## Decisions and release notes

- Start with the local Agents application. Platform owns its data definitions. Production sources and the protected copy stay read-only.
- Preserve the distinction between expected booking value, settled payments and actual refunds. Show missing coverage explicitly. No campaign allocation without evidence.
- Keep permissions on the server. Sharing a layout must never grant data access or expose private chat content.
- Use one bounded change and one review at a time per workstream. Keep a local commit for each reversible step. The repository has no configured remote. Record PRs and merge results only when they exist.
