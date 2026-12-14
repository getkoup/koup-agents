# Personal agents in Koup

Open [Koup Agents](http://localhost:4400) on this machine. Sign in as Maya to explore the Owner controls. This local prototype uses a person picker without credentials, so anyone who can reach the app can sign out and select another identity. Keep it on loopback. Platform sign-in and identity provisioning are separate.

## Follow one request

1. In [My agent](http://localhost:4400/settings/personal), give your agent a name, choose a response style and save any instructions.
2. In chat, select a client and ask “Compare recent bookings with last week. Check whether the change came from ads or sales follow-up.”
3. Open Activity beside the conversation. Your personal agent uses the Mother profile to coordinate work. Account Analyst can ask Meta Manager and Sales Manager for evidence when you have access to those specialists. Each handoff creates a card. Inspect progress, tool activity and results while the work runs. You can send a follow-up while the agent works. It stays in the same conversation and waits for the previous turn. Remove a queued question before it starts, or use Stop to stop the current answer. Use New chat to run questions independently.
   - Retry reopens the latest eligible failed task with its original specialist and client scope. A compatible Hermes session lets the agent pick up from completed steps. If the session is unavailable, it can start from the original task. Access is checked again.
   - The transcript shows the current attempt. In Activity, choose **Show earlier runs** to inspect previous failures. Retry is unavailable when another attempt could duplicate an assignment, proposal or message.
4. Use `/teach Show response times first` to review and save a private preference. Use `/suggest Compare like-for-like weekdays` to propose a shared instruction. The Owner reviews shared changes in Agents → Proposals. A shared revision can be restored from the agent’s history.
5. Ask “Schedule a daily brief for this client at 9 am IST” or use `/schedule #1 --time 09:00 --tz Asia/Kolkata --repeat daily` with an accessible client number. Check the preview before saving. Open [Briefs](http://localhost:4400/briefs), choose **Run now**, then open a report and inspect its tables. Use `/brief` for the side panel.

The chat composer and the in-app command terminal support `/agents`, `/status`, `/board`, `/brief`, `/schedule`, `/artifact`, `/dashboard`, `/teach`, `/suggest` and `/settings`. Terminal mode runs Koup commands only. A personal agent keeps saved preferences between chats. Hermes session history is separate for each conversation and specialist. Teaching requires a deliberate save.

## Explore a report

For a quick answer, ask “Compare bookings by day.” The table stays in chat. Choose **Save as artifact** to keep the answer on this conversation’s [artifact board](ARTIFACTS.md). To open a new report directly in the side panel, select a client and ask `/artifact Compare ad spend, leads, bookings and expected booking value for each creative over the last three days`.

Check the dates and booking statuses in the connected report. If delivery is incomplete, cost ratios may be unavailable. The original text stays fixed, while linked details load current data. Pin a view to find it again. **Refresh** and **Add to artifact** can create new views on a connected report’s timeline.

For a layout that follows the latest data, type `/dashboard` and confirm the client, focus and period. The Owner can [share a dashboard](DASHBOARDS.md) with eligible teammates. Each reader’s own permissions apply.

The [data accuracy guide](DATA_ACCURACY.md) explains Windsor leads, GHL bookings and the distinction between expected value and collections. The Owner shapes answers in **Settings → Prompts**, **Settings → Knowledge** and **Settings → Business rules**, and can assign the report, schema discovery and query tools separately in **Settings → Agents & skills**. See [How Mira and the agents work](MIRA.md). Only the scoped data views are queryable. A saved instruction cannot grant access or redefine the shared calculation. Ordered queries and creative reports support paging with `nextOffset`.

Local tabs use WebSockets on the same loopback hostname as the web app when supported. Ordinary API calls share the web proxy. Event streams remain available for other setups. Tabs suspend subscriptions when hidden and check the active identity before resuming.

## Manage access

- **Owner** — Open [People & access](http://localhost:4400/settings/people) to create or deactivate a person, set client grants, assign groups, override specialist levels, restrict specific tools and set approval power. **View as** shows an active teammate’s permissions, workspace layout and activity counts. For support, select **Choose a chat**, match the update time and chat ID, then select **Log access and read chat**. This opens a five-minute snapshot of up to 200 messages from one eligible chat. Personal instructions, live updates, cards and linked reports stay private. **Close chat** ends the read. **Return to Owner** ends the preview. The audit log records preview entry and exit and identifies the chat accessed.
- **Admin** — Review the team excluding the Owner and manage other teammates’ client grants. The Owner can enable group assignment for Admins. Individual overrides, agent configuration and connected accounts stay under Owner control. Access to the client directory for administration does not grant access to client records.
- **Team member** — Chat with assigned specialists, manage personal preferences and schedule reports within current access. Built-in specialists inherit group permissions unless overridden. A custom specialist requires an explicit assignment.

Each specialist uses the requester’s client grants, allowed tools and handoff rules. Removing required access can cancel work, invalidate a pending proposal, hide a conversation and pause a schedule. A conversation can include quotes from previous turns. Koup hides the whole transcript when a scoped turn becomes inaccessible. An all-clients question can cover every client you had then. Choose a single client to keep unrelated client changes separate. Review and resume paused schedules after restoring access.

## Operate the workspace

- [Agents](http://localhost:4400/agents) lists AI specialists, human roles and automated checks. Open a specialist to chat directly, see skills and permitted handoffs, edit shared instructions and review history. Create custom specialists from Account Analyst, Sales Manager or Creative Head. They use the template’s installed Hermes profile.
- [Activity](http://localhost:4400/activity) shows running copies, waiting cards, queued work, recent activity and 14-day totals. Copies count simultaneous runs. They are distinct from saved agent definitions. Private activity belonging to others is labeled **Private work**.
- [Apps & accounts](http://localhost:4400/settings/connections) controls which already-synced sources and individual accounts agents may query. Provisioning a new provider account and managing provider credentials belong to Platform. Switching off a source leaves Platform untouched. Changes to ads, client messages and image generation remain simulated.
- [Briefs](http://localhost:4400/briefs) supports daily, weekday and Monday delivery in the chosen time zone. Reports use UTC date ranges and are delivered inside Koup while the runtime is up. The Owner can manage team schedules. Only the recipient can read a saved report. Personal schedules are separate from the agency daily run.

## Local verification

Use `bun run typecheck` at the workspace root. Run `bun run test` in each of `apps/runtime` and `apps/web` for unit and command logic checks. With an idle local development queue and the seeded database on port 55450, `bun apps/runtime/tests/personal.integration.ts` exercises HTTP permissions, a real masked report query, and concurrent runs with a test runner. It rolls back its writes. It does not verify a live model response.
