# Koup Agents project board

Use this board to see what changed, what comes next and how each change was checked. The integration owner updates this file. Each feature branch records its own findings in the linked notes as they become available. Keep customer records, credentials and chat transcripts out of these notes.

## Parallel work in T3 Code

- [Chat data accuracy · Square, bookings and attribution](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:a5d4850fd6bb4404d7cea448513ef339e1e630fde658ce6e46caca8eb132f50c)
- [Agent settings · skills, activity and coaching](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:e7d607aba7d8a0b88c621c4a16a76092081e700fdf6760435e23bd8aaaf2c61d)
- [Chat and artifacts · explicit creation, pins and refresh](t3-thread://v2/3086625d-bb89-4f66-aab5-68e945868546/mcp:launch:263461e0dbf81d770cd2e7bb3394a013d77a9e02a560df9147bdecf2869fde55)

## In progress

| ID | Work | Evidence required for acceptance |
| --- | --- | --- |
| DATA-1 | Trace representative chat requests from the original question through the available tools and data. Resolve missing campaign value and identify Square payment coverage. | Reproducible examples, source and period, separate booking value and payment totals, unpriced and unmatched records, no double counting or cross-client data |
| SET-1 | Make the agent roster, system and custom counts, live instances, capabilities and coaching understandable in Settings. | Clear owner controls, accurate user-specific access, read-only previews, tested edits and history |
| CHAT-1 / CHAT-2 | Explicit creation, promotion, pinning and refresh in a single panel. | Verify ordinary tables stay in chat and successful report references still enforce current grants. |
| DASH-1 | Add dashboards to briefs and chat. | Tested four accounts and a private dashboard on desktop and mobile. Recheck stale sharing and quota fixes, then test the chat command. |

## Next

| ID | Depends on | Deliverable |
| --- | --- | --- |
| DATA-2 | DATA-1 | Help agents discover allowed sources, choose a report, explain gaps and refine a query using the same requested client and dates. Cover follow-ups and partial source coverage. |
| SET-2 | SET-1 | Improve personal and specialist replies with inspectable preferences and reviewed shared changes. No learning step grants permissions. |
| EXT-1 | DATA-1 | Keep new data sources easy to add. Document the smallest tested path for Square, Meta and a future push integration. Keep credentials server-side. |
| QA-2 | Each integrated change | Verify login, conversation continuity, access boundaries, desktop and mobile layouts, and production build. Record independent review, user checks and release decisions. |

## Done

| Baseline | Result |
| --- | --- |
| 128ef2f | Plain chat tables, conditional details and a searchable timeline with one active chart per artifact. 202 tests passed. Desktop, mobile and user click-through confirmed. |
| QA-1 · e8ae039 | Replaced fabricated sessions with the actual sign-in endpoint for four roles. 109 HTTP checks passed with rollback, including private chat, simulated replies, read-only previews and access changes. |

## Integration notes · December 13

- DATA-1 found that the payment tables exist but the configured reporting role cannot read them. Keep the read-only protection. Missing access must be visible in Settings and in responses.
- Follow-ups preserve the original campaign status filter and period in f245b88. A payment summary cannot authorize opening other client records.
- Dashboard development started in 7d453a8 and 01cc035. The initial review found that an old sharing dialog could restore withdrawn access and that hidden layouts used up the quota. The corrections in 1717d11 keep the draft revision and count accessible layouts. Price coverage was added in 46d7b13.
- Keep reviewed work and commits local, as requested. Do not publish, push or deploy.

## Decisions and release notes

- Start with the local Agents application. Platform owns its data definitions. Production sources and the protected copy stay read-only.
- Preserve the distinction between expected booking value, settled payments and actual refunds. Show missing coverage explicitly. No campaign allocation without evidence.
- Keep permissions on the server. Sharing a layout must never grant data access or expose private chat content.
- Use one bounded change and one review at a time per workstream. Keep a local commit for each reversible step. The repository has no configured remote. Record PRs and merge results only when they exist.
