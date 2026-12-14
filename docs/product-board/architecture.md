# From a chat message to a trusted answer

[Board](index.html) · [Guide index](README.md) · [Access and reporting](access-and-data.md) · [Operations](operations.md)

**Architecture overview.** The diagrams originated at `e5e8514`. See the [release record](../RELEASES.md) for version boundaries. “Mira” is the default personal name. The coordinating agent in code is `mother`. A person has private preferences and scoped sessions with shared specialists. This does not start a permanent process per user.

## 1. What happens when Meet asks for Mango bookings?

```mermaid
sequenceDiagram
    actor Meet
    participant UI as Next chat
    participant App as Bun runtime
    participant DB as Agents PostgreSQL
    participant H as Hermes CLI
    participant T as Koup MCP tools
    Meet->>UI: Ask about Mango
    UI->>App: Message with optional agent and client
    App->>DB: Check session, chat, client and ask level
    alt Denied
        App-->>UI: Safe explanation, no agent run
    else Allowed
        App->>DB: Save message and queue scoped question
        App->>DB: Claim, recheck, issue short-lived run token
        App->>H: Start profile and send prompt on stdin
        H->>T: Resolve client, read data or ask the Analyst
        T->>DB: Check person, route and target access
        DB-->>App: Child card in original turn
        App->>H: Start a fresh Analyst run with its own token
        H->>T: Request authorized booking breakdown
        T->>DB: Validate tool, scope and source, read masked views
        DB-->>T: Results and coverage
        T-->>H: Structured result
        H-->>App: JSON lines with tool events and answer
        App->>DB: Persist events, answer and run outcome
        App-->>UI: Deliver ordered events and final answer
        UI-->>Meet: Explanation and plain table
    end
```

This is the delegated path. In the current build Mira reads most data herself under the person's Analyst grants and asks a specialist with `ask_specialist`, which waits for the answer and keeps it internal. A direct specialist chat can skip the coordinator. See [How Mira and the agents work](../MIRA.md).

### Where to look when a turn goes wrong

| Stage | What it owns | Source |
| --- | --- | --- |
| Compose | In-app commands, client picker, explicit artifact intent, drafts, active and queued tasks | [ChatView](../../apps/web/src/components/chat/ChatView.tsx), [Composer](../../apps/web/src/components/chat/Composer.tsx), [commands](../../apps/web/src/components/chat/commands.ts) |
| Accept | Session and preview policy, chat lock, pinned target, access and outstanding-turn limit of eight. An ordinary question with no selected client can capture all current grants. | [Router](../../apps/runtime/src/api/router.ts), [chat API](../../apps/runtime/src/api/routes-chat.ts) |
| Dispatch | Checks current eligibility, orders turns, leases work, creates a run, binds a short-lived credential and chooses profile, model and context | [Dispatcher](../../apps/runtime/src/dispatcher.ts), [database helpers](../../packages/db/src/index.ts) |
| Execute | One CLI child per AI attempt in its own working directory. Input arrives over stdin, JSON lines report initialization, text, tool use, results and final status. | [Hermes adapter](../../apps/runtime/src/runner/hermes.ts), [prompt assembly](../../apps/runtime/src/prompt/assemble.ts), [conversation context](../../apps/runtime/src/context/pack.ts) |
| Use tools | Model Context Protocol (MCP) exposes named tools. Argument schemas, run authorization, current grants and scoped data readers bound what a call can return. | [MCP server](../../packages/mcp/src/server.ts), [schemas](../../packages/mcp/src/schemas.ts), [transactions](../../packages/mcp/src/db.ts) |
| Save and reconnect | Events persist in sequence. Loopback can use WebSockets, with server-sent events available. Reconnect rechecks identity and replays from a cursor. A transport reconnect does not launch another model run. | [Events](../../apps/runtime/src/events.ts), [live endpoint](../../apps/runtime/src/api/live.ts), [web transport](../../apps/web/src/lib/sse.ts) |

A user message creates a question card when accepted for work. A card can have several attempts and several child cards. A **run** is one AI attempt. A Hermes **session** lasts one run; chat runs never resume one. A **view** is a saved artifact revision. Use these units separately when reading Activity.

## 2. What does Hermes know?

- [Profile installation](../../hermes/install.ts) defines the built-in AI roles and a scheduler profile. [Shared configuration](../../hermes/config.template.yaml) disables Hermes memory and tool search and selects the Koup toolset. Editing a repository profile template does not prove an already installed profile changed. No profiles were installed for this review.
- A coordinated request combines the task, person, role, selected client, data cutoff, instructions, allowed team, applicable preferences and bounded evidence. The run credential stays outside the prompt. The system prompt is assembled per run from the [prompt layers](../MIRA.md#prompt-layers-and-the-fixed-core); `SOUL.md` in each profile is a one-line stub. Mira handles ordinary and data questions and asks specialists with `ask_specialist`.
- Every chat run starts fresh. [The conversation context](../../apps/runtime/src/context/pack.ts) is read through `app_private.conversation_turns`, which rechecks access on every run. `app.agent_session` is no longer used. Retry checkpoints belong to a specific card.
- [Clarification](../../apps/runtime/src/clarification.ts) looks up the preceding question and delivered replies, including queued follow-ups. It can attach the unresolved request after a verified lookup miss and up to five authorized report references carrying selected parameters.
- [Tool authorization](../../packages/db/repeatable/40_mcp.sql) distinguishes interactive routing and a specialist handoff. AI handoffs can answer within the original conversation from the background pool. Human tasks live outside the chat. Recommendations, a proposal, an approval and successful execution are separate outcomes.

## 3. How work moves outside chat

```mermaid
flowchart TD
    A[Daily ticket per selected client] --> B[Account Analyst]
    B --> C[Meta Manager]
    B --> D[Sales Manager]
    W[Simulated client message] --> L[Client Liaison] --> D
    D -->|Marketing evidence| C
    C --> E[Creative Head]
    E --> F[Human creative manager]
    F --> G[Image Ads AI or human video editor]
    G --> H[AI QC then human QC]
    H -->|Needs changes| G
    H -->|Accepted creative| C
    C --> I[Change proposal]
    I --> J{Limits, review and approval}
    J -->|Blocked or declined| X[Keep state and record decision]
    J -->|Allowed| K[Simulated change]
    K --> M[Spend watchdog]
    K --> N[Account Success confirms]
    N --> O[Follow-up on configured days]
    O -->|Improved| L
    O -->|Poor| B
    O -->|Inconclusive| P[Record evidence gap]
```

This diagram describes available paths. Actual use depends on configured tools, permitted handoffs, scope and current work. Daily work can be limited to a subset of clients. The scheduler creates tickets under the coordinator and queues Analyst work. Simulated inbound work and daily work have a system identity scoped to the client. Human tasks target roles. The system does not prove a named employee performed an external task. An approved creative does not authorize a budget change. A completed parent can have failed children.

[Agent definitions](../../packages/db/src/seed-data.ts) · [Daily jobs](../../apps/runtime/src/daily.ts) · [Safety and approvals](../../apps/runtime/src/gate/gate.ts) · [Follow-ups](../../apps/runtime/src/followup.ts) · [Card settlement](../../apps/runtime/src/cards.ts)

## 4. How the chart gets drawn

```mermaid
flowchart LR
    A[Delivered answer] --> B[Markdown in chat]
    A -->|Explicit save or creation| C[Artifact metadata]
    R[Successful report event] --> V[Validate run, call, period and scope]
    V --> C
    C --> P[Selected artifact view]
    P --> T[Table]
    T --> G[Bars or trend]
    T -->|Unambiguous linked row| D[Authorized records modal]
    P -->|Refresh or add| E[New verified view]
    E --> P
    Q[Dashboard form or brief] --> U[Saved layout]
    U --> Z[Recompute for current reader]
```

1. [Markdown](../../apps/web/src/components/Markdown.tsx) renders ordinary chat tables. [Aligned text recovery](../../apps/web/src/components/chat/alignedTables.ts) handles certain older answers. An ordinary table does not open a board or require a View column.
2. [Artifact intent](../../packages/contracts/src/artifacts.ts) and [runtime validation](../../apps/runtime/src/artifacts.ts) decide when to save. The original answer stays in the message table. An explicit save can keep text alone. A report reference requires paired, successful events with a valid original period when the report is dated. [Report history](../../apps/runtime/src/report-events.ts) revalidates saved references.
3. [Board](../../apps/web/src/components/chat/ArtifactBoard.tsx) groups versions by original artifact. [Panel](../../apps/web/src/components/chat/ArtifactPanel.tsx) renders a selected revision. [ReportBlock](../../apps/web/src/components/chat/ReportBlock.tsx) and [CreativeExplorer](../../apps/web/src/components/chat/CreativeExplorer.tsx) select supported views. Koup owns the components. Model output cannot introduce arbitrary executable UI.
4. [Table model](../../apps/web/src/components/chat/reportData.ts), [AnswerTable](../../apps/web/src/components/chat/AnswerTable.tsx) and [AnswerChart](../../apps/web/src/components/chat/AnswerChart.tsx) select labels and metrics, separate rollups and plot one active chart per artifact. A plotted point reflects supplied values. Missing data and zero require different labels.
5. [Row resolution](../../apps/web/src/components/chat/rowTargets.ts) checks the available dimensions. An ad row should open that ad. A booking detail should match the right period, client and supported grouping. An ambiguous row gets no broad record lookup. [Workspace API](../../apps/runtime/src/workspace.ts) verifies the conversation and evidence before returning bounded masked rows.
6. A saved answer is historical. Connected records can change after a sync. A [dashboard](../../apps/runtime/src/dashboards.ts) stores a recipe and recomputes for its reader. [Scheduled briefs](../../apps/runtime/src/briefs.ts) save private dated results. Conversion of any arbitrary artifact into a live dashboard is future work.

For examples of field mapping, see [Connected reports](../CONNECTED_REPORTS.md). For stale results, disconnects and mistaken access, see the [operating guide](operations.md).
