# Chat artifacts

## Save and update an answer

- Ask `/artifact Compare bookings by day`, “Create an artifact for bookings” or “Make a dashboard in this chat”. The request goes through normal chat, including access checks, queueing and cancellation. A successful answer opens in the existing panel.
- Choose **Save as artifact** on a delivered answer, or type “Save this” after a single completed reply. “Pin this” also puts it in your private library. Neither shortcut posts another question or starts another run. If several specialists replied or a different view is open, choose the answer directly. Markdown, code, tables and report calls alone stay in chat.
- **Artifacts** lists one entry per artifact in this conversation, ordered by the newest saved view. Search by title or agent, or select **Pinned** to see the exact views you pinned.
- Choose **Pin** on any saved view. Open **Pinned library** in the sidebar to search across your active chats by title, chat or agent. A result opens that revision in its original conversation. Each artifact has one pin. Choose **Move pin here** to switch versions. Adding a view or refreshing leaves your pin where you put it, even if the refresh fails.
- Open a view with a connected report and use **Add to artifact**, or ask “Add KPIs to this artifact” with that view open. **Refresh** asks the agent to read the same connected reports again. It uses the original dates and filters. Clear any single-client selection to refresh a comparison. A partial result stays in chat. Current-snapshot reports use the latest data and keep filters such as the number of stale days. Each action sends an ordinary chat request. Check the answer in chat if the agent cannot verify a new view.
- The timeline lists the newest view first. Selecting an earlier view restores that answer and its report references. Each tab shows one view at a time, with a single chart selection across its tables. The original Markdown stays fixed. Connected details recheck access when read and can change as the underlying data changes.

The parser favors direct creation requests. Use `/artifact` to remove ambiguity. Questions about creating a dashboard, negated requests and instructions to format a table do not create a saved item. Only a selected saved view with verified report references can receive a follow-up. Text and code without connected reports can be saved and pinned. A report's `update_of` alone cannot modify one.

## How a chat answer becomes a view

| Request | What Koup saves | Where to change the UI |
| --- | --- | --- |
| “Show bookings by day” | An ordinary chat answer. Even a report with several tables stays in the conversation. | [Markdown](../apps/web/src/components/Markdown.tsx) renders plain tables for chat and streamed text. |
| “Save as artifact” or `/artifact Show bookings by day` | A reference to the delivered answer and its verified reports, scoped to this chat. | [ArtifactPanel](../apps/web/src/components/chat/ArtifactPanel.tsx) renders the answer. [AnswerTable](../apps/web/src/components/chat/AnswerTable.tsx) supplies the chart and table controls. |
| “Refresh this artifact” | Another view with matching report inputs. The original stays on the timeline. | [ArtifactBoard](../apps/web/src/components/chat/ArtifactBoard.tsx) lists saved views. [ReportBlock](../apps/web/src/components/chat/ReportBlock.tsx) resolves linked details. |
| `/dashboard` | A separate layout after confirmation. Each reader loads fresh data within their access. | [Dashboards and connectors](DASHBOARDS.md) explains sharing and the brief components. |

The agent supplies a written answer and requests named [reports](../packages/mcp/src/reports.ts). Koup chooses the components. A table cell can point to an authorized record only when the [row resolver](../apps/web/src/components/chat/rowTargets.ts) can identify a single scope. Never use a number in generated text as permission to retrieve a record.

## Dashboard handoff

`/dashboard "Example Client" --period 7 --focus bookings` and “Create a dashboard for Example Client for the last 7 days focused on bookings” open the Dashboard creation form. The destination is `/dashboards?new=1&client=<client-id>&period=7&focus=bookings`. Period and focus are optional. Period accepts 1, 7, 14 or 30 days. Focus accepts bookings, ads, sales or overview. Match one accessible client by name, ordinal or ID. The Dashboard owner supplies the form and sharing controls.

For an **existing saved view**, the private link is `/c/<conversation-id>?artifact=<message-id>`. Use the selected assistant message ID, including for an earlier revision. Dashboard creation currently starts from a chat request, the dashboard form or a scheduled brief. If you add a shortcut from an existing artifact, follow these steps.

1. On the server call [artifactViews](../apps/runtime/src/artifacts.ts) with the effective user, conversation ID and selected message ID. Require an exact `messageId` match. The returned group can also contain the original. The `artifactId` is the original answer's message ID.
2. Read that view's `reportSeqs`. These are successful report start event numbers in its run. Resolve them with [reportHistory](../apps/runtime/src/report-events.ts) using the same user and conversation and `{seq, forArtifact: true}`. Require a matching sequence for each selected report. Summary reports such as Square payments cannot authorize record details. An empty list supplies no dashboard data. Never take report inputs or executable code from the URL, model output or Markdown.
3. Copy only supported layout settings and validated report parameters into the Dashboard owner's layout. Check every reader's client, feature, agent, source and tool grants on load and refresh. A private link grants no access. Keep chat text, titles, tool previews, private identifiers and prior report results out of shared layouts.

## Persistence and compatibility

[Migration 0008](../packages/db/migrations/0008_artifacts.sql) adds the artifact table. [Migration 0015](../packages/db/migrations/0015_artifact_pins.sql) records which saved message to reopen. Existing pins identified only a group, so they point to its original answer. Apply both migrations and [the artifact access helpers](../packages/db/repeatable/36_artifact_access.sql) through the coordinated local migration process before running this version. The existing API role receives application table grants through [the repeatable grants](../packages/db/repeatable/90_grants.sql). The MCP role has no direct access. Older clients see the group pin and cannot move it without identifying the previously selected revision.

No historical chats are rewritten. A direct link to an earlier unsaved answer opens a preview with **Save as artifact** after the server checks the conversation, run and report grants. An inaccessible saved view cannot fall back to a preview. `?artifact=board` and `?artifact=latest` show saved views only. Both show an empty board until someone saves an artifact. The board loads the most recent 400 views and their originals. The optional query parameter `messageId` also resolves a directly linked older view, including after pinning. A view stores references to the existing message and approved tool events, plus its action, creation time and pin state. The mock web runtime has no persistent artifact storage.

[Chat routes](../apps/runtime/src/api/routes-chat.ts) expose GET, POST and PATCH at `/conversations/:id/artifacts`. POST accepts `messageId` for promotion and optional `pin: true` for an atomic save and pin. PATCH accepts the original `artifactId`, a boolean `pinned`, and the selected `messageId`. Supply `previousMessageId` to move a pin. The server rejects stale replacements and rechecks the selected and original views. A follow-up uses the existing messages endpoint with `artifactSourceId` and an explicit add or refresh request. Routing notices, standard access refusals, failed runs and unresolved or unsupported report calls cannot supply a saved report. New views never replace the original.

The [private library](../apps/runtime/src/pinned-artifacts.ts) at `GET /artifacts/pinned` excludes archived chats and blocks Owner preview. It checks the 120 most recently saved pinned views across visible conversations and returns only authorized summaries. The browser searches this list before splitting it into pages of 40. Search terms stay local. The library returns a short title and link metadata. It never returns the answer body, report inputs or counts of inaccessible pins. Older views remain available in their original chats while access permits.

Each fetch rechecks the person, chat, client, specialist, tools and report sources, including record permissions and upload visibility. Flexible queries require current coverage for the relevant sources across the original card scope. Explicit account filters using `eq` or `in` also require each named account to remain available. For unfiltered queries, the stored evidence cannot identify every account that supplied a historical row. An unknown view or missing scope fails closed. A revoked view stays saved and cannot be opened or used as an update source while access is missing.

## Verification

Run `bun test tests/artifacts.test.ts tests/support.test.ts` from [the runtime](../apps/runtime) for the isolated in-memory PostgreSQL fixtures. They load application tables, permission functions, migrations and API role grants without connecting to running services. Run `bun run test` from [the web app](../apps/web) for command, timeline, chart and legacy-link coverage. Use `bun run typecheck` from the repository root and `bun run build` from the web app.

After integration, verify ordinary chat and saved links on desktop and mobile. Check promotion, pin and reopen, routing, add, refresh and returning to the original. Confirm that losing client access prevents reopening and that read-only previews have no write controls.
