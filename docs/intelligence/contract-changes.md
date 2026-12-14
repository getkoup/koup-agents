# Mira intelligence: contract changes

Changes to the shared contract in section 3 of the build plan
(`output/plan/mira-intelligence-build-plan.md`). Where the plan and the code
disagreed, the code wins and the choice is recorded here. Each workstream adds
its own entries below the W1 list.

The plan puts this file at `output/plan/contract-changes.md`. It lives in
`docs/intelligence/` because the workstreams are told to record their changes
here, and `output/` is not tracked in the worktrees.

## W1 (shared foundation)

### Schema (`packages/db/migrations/0019_intelligence_schema.sql`)

1. **Immutable tags helper.** `knowledge_revision.search` is a generated
   column. `array_to_string` is only `STABLE`, so it cannot be used there. The
   column therefore uses a new helper, `app_private.knowledge_tags_text(text[])`,
   which is `IMMUTABLE`. The search vector itself is the same as in the plan:
   title weighted A, then tags, then body.
2. **Extra foreign key.** `business_rule_revision.source_proposal_id` now
   references `learning_proposal(id) on delete set null`, matching
   `prompt_revision`. The plan declared this FK only for prompts.
3. **Named indexes.** The plan's indexes are given names:
   `knowledge_revision_search_idx`, `learning_proposal_status_idx`,
   `answer_evidence_conversation_idx` and `answer_evidence_card_idx`.
4. **`effective_rules` lives in 0019.** `app_private.effective_rules(p_client uuid)`
   is implemented in the migration, not left as a stub. It returns:
   - the client's active head rows;
   - plus every active agency head row whose `rule_key` has no client head row.

   A retired client head therefore switches the rule off for that client.
   Passing `null` returns the agency rules only. W5 may move it into
   `50_knowledge.sql` if it needs to change it.
5. **No new `agent_id`/`card_id` columns on `app.message`.** These columns
   already exist in `0001_init.sql`. Only `visibility` is added.
6. **Grants.** The DML grants to `koup_agents_api` and the revokes from
   `koup_ai_runtime` are in `repeatable/90_grants.sql`. They sit inside a
   `DO` block guarded by `to_regclass(...) is not null`. The guard is needed
   because the runtime test fixture replays `90_grants.sql` without 0019.
7. **Placeholder repeatables.** `repeatable/50_knowledge.sql` (W5),
   `51_delegation.sql` (W3), `52_learning.sql` (W6) and `53_context.sql` (W2)
   each contain a header naming their owner and the functions they will hold.
   Each also contains a single `select 1;`, so the migrator never sends an empty
   query.

### Tool permissions (seed data and gate)

8. **The new tools are not in `AGENT_TOOLS` yet.** They are listed in
   `PENDING_AGENT_TOOLS` in `packages/db/src/seed-data.ts`:
   - `mother`: all six tools;
   - `account_analyst`: every tool except `ask_specialist`.

   Adding them to `AGENT_TOOLS` would seed `agent_tool` rows. It would also
   change Studio and the exact-equality assertions in `mother.test.ts` and
   `mcp.test.ts` before any handler exists.
9. **Gate in `app_private.tool_allowed`.** The function in
   `repeatable/15_permissions.sql` now has one gate line per workstream, each
   on its own line under a comment naming the workstream:
   `and p_tool <> 'conversation_history'`, and so on. Because the lines are
   separate, parallel merges do not conflict. The gate keeps a stub tool hidden
   from `my_tools` and makes the MCP call path reject it with `ACCESS_DENIED`
   (shown as `NOT_PERMITTED`), even if an `agent_tool` row is added by hand.

   To switch a tool on, its owning workstream:
   - deletes its gate line;
   - moves the tool from `PENDING_AGENT_TOOLS` into `AGENT_TOOLS`;
   - updates the tests that assert the exact tool lists.

### MCP (`packages/mcp`)

10. **The legacy `error` key is kept.** For the four mapped codes, `errorPayload`
    (in `src/unavailable.ts`) returns this shape:
    `{ status: 'unavailable', because: { code, message }, error: { code, message } }`.

    The codes map as follows: `ACCESS_DENIED` → `NOT_PERMITTED`,
    `NOT_FOUND` → `NOT_FOUND`, `LIMIT` → `LIMIT`, `KILL_SWITCH` → `PAUSED`.

    `INVALID` and `TOKEN_INVALID` keep the plain `{ error }` shape. Thrown
    errors still set `isError: true` on the MCP result.

    A handler can also return an `Unavailable` value instead of throwing.
    `serialize` then adds the legacy `error` key when the `because` code has a
    legacy equivalent, and those results are not flagged `isError`. The codes
    with no legacy equivalent (`NOT_CONNECTED`, `NO_COVERAGE`, `OUT_OF_RANGE`,
    `NOT_SUPPORTED`, `PARTIAL`) get no `error` key.
11. **Dispatch split.** `runTool` now:
    1. sends SQL tools straight to `callFn`;
    2. otherwise calls `runReadTool`, which holds the old body: `check_tool`
       followed by a switch;
    3. returns the result.

    The marker `// W2: evidence hook` sits between steps 2 and 3, so W2 can
    record evidence from any non-SQL tool result.
12. **Stub handlers.** The handlers in `src/tools/{conversation,delegation,knowledge,learning}.ts`
    throw `ToolError('INVALID', 'not implemented')`. Because of the gate, no
    agent can reach them through `my_tools` or the MCP call path.

### Runtime (`apps/runtime`)

13. **`RunnerInput` fields and empty values.** `RunnerInput.systemPrompt` and
    `RunnerInput.prefillMessages` are required. An empty value means "not set":
    - with an empty `systemPrompt`, `HERMES_EPHEMERAL_SYSTEM_PROMPT` is not set;
    - with no prefill messages, no file is written and
      `HERMES_PREFILL_MESSAGES_FILE` is not set.

    `runBudgetSeconds` is optional. Null, absent or 0 means no `--run-budget`
    flag. As a result, the Hermes command line and env are byte-identical to
    before while the stubs return empty values.

    The prefill file is `<runDir>/<runId>/prefill.json`, written with mode 0600
    and removed along with the run dir. `HermesRunner` now accepts an injectable
    `spawn` as its second constructor argument, which is what the tests use.
14. **`buildSystemPrompt` input and output.** `buildSystemPrompt(q, input)` takes
    `AssembleInput`, which is `PromptInput` plus an optional
    `legacy: { card, ctx }`. It returns `AssembledPrompt`, which is
    `SystemPrompt` plus `stdin`. In W1 it returns
    `{ text: '', layers: [], stdin: buildPrompt(card, ctx) }`, so the stdin
    prompt is exactly what it was. W4 decides what goes on stdin once the
    system prompt carries the layers.

    The dispatcher fills `PromptInput` minimally, and W4 fills it properly:
    - `tools: []`;
    - specialist `purpose: ''`;
    - `scope.clients` holds only the active client, with the agency timezone.

    The `prompt.layers` run event is left to W4.
15. **`finishDelegated` signature.** The plan's `finishDelegated(card, text)`
    became `finishDelegated(tx, card, text, { agentId, runId, conversationId })`.
    It runs inside the reply transaction in `Dispatcher.finish`:
    - when it returns `true`, no chat message is inserted;
    - the artifact save and the `message.created` event are skipped.

    In W1 it returns `false`.
16. **Run limits.** `runLimits(cfg, agent)` returns
    `{ timeoutMs, runBudgetSeconds }`. Timeout precedence is:
    1. `agent.timeout_ms` (the existing column);
    2. `cfg.agentRunTimeoutMs[agent.id]` (a new config map, `{}` by default);
    3. `cfg.runTimeoutMs`.

    `runBudgetSeconds` is `null` until W3.
17. **Context pack failure.** `buildContextPack` runs before the run is
    registered. If it throws, the card goes through `failOrRetry` with the
    message "Cannot verify the conversation history. Try again." In W1 it
    returns an empty pack.
18. **Extra stubs.** These exist so that no workstream has to edit another's
    file:
    - `pinnedKnowledgeForPrompt(q, clientId, limit = 10)` in `src/knowledge.ts`
      (owned by W5, used by W4);
    - `writePromptRevision` in `src/prompt/revisions.ts` (W4).
19. **The W3 slot-lending helper is not stubbed.** Its shape depends on how W3
    restructures the dispatcher's slot accounting.
20. **The Mango harness.** Each `Turn` gains `systemPrompt` and
    `prefillMessages`. Tool errors in the transcript `text` now use
    `errorPayload`; `json` keeps `{ error: { code } }`.

### Contracts (`packages/contracts`)

21. **Naming convention.** MCP argument shapes and HTTP request bodies use
    snake_case. API response models (`KnowledgeEntry`, `BusinessRule`,
    `PromptRevision`, `LearningProposal`) use camelCase, matching the existing
    contracts.
22. **Core prompt text.** `KOUP_CORE` (L0) and `KOUP_CORE_REMINDER` (L6) are
    in `src/prompt/core.ts`. The L0 text is verbatim from plan 7.1. The new
    contract test checks both against their caps.

## W4 (versioned prompts)

Where the plan and the code disagreed, W4 trusted the code and made the
smallest change that works. Each item below names what changed.

### Schema and seed (`packages/db/migrations/0020_seed_prompts.sql`)

1. **The prompt target check is wider.** 0019 allowed
   `^[a-z][a-z0-9_]{1,40}$`, but custom agent ids are `custom_` plus up to
   56 characters (63 in all). 0020 replaces the check with `target = '_shared' or target ~
   '^[a-z][a-z0-9_]{1,62}$'`.
2. **The shared prompt names no agency.** Plan 7.2 has `{agency name}`. No
   setting holds an agency name, so the seed says "a marketing agency".
3. **The shared prompt adds a Privacy section.** It keeps the masking and
   untrusted-text lines from `_common.md`. They protect data and are not
   covered by core rule 7.
4. **The Analyst prompt adds a "Tickets" section.** It covers labels,
   `record_finding` and the handoff steps from `account_analyst.md`, so the
   daily_run and handoff tickets keep working (plan row 45).
5. **Owner additions.** Each built-in agent gets v2 = v1 + `## Agency
   additions` + its non-empty `app.agent.instructions`. A custom agent with
   instructions gets v1 = its template's v1 + the same section. The column
   itself is not cleared.

### Runtime (`apps/runtime`)

6. **Routes are mounted in `app.ts`.** `router.ts` has no route table, so
   `api/routes-prompts.ts` is mounted with one line in `createApp`.
   - The routes are Owner only and refuse View as sessions. A denial is
     audited (`target_type 'prompt'`).
   - A save is audited as `prompt_save` and a restore as `prompt_restore`,
     with versions and sizes only, never prompt text.
   - A stale save returns 409 with `StaleConflict`, plus `head` so the editor
     can diff.
   - Blocking lint returns 400 with `lint: PromptLintIssue[]`. Every lint class
     blocks, so `SavePromptResponse.lint` is always `[]`.
   - An unknown target, or an id that is not an AI agent, returns 404.
7. **`AssembleInput` extends `PromptInput`** with three fields:
   - `input`: the card input; stdin is built from its text, brief and data;
   - `turn: TurnFacts`: card id, origin, parent, data as of, `correctionOf`,
     retry, artifact;
   - `turnRules`.

   `buildSystemPrompt` returns `{ text, layers, stdin }`.
8. **Card facts are in L5.** They appear as `- card_id: …, kind …, origin
   …`. The MCP tools and the Mango harness read the card id from there.
9. **Placeholders.** `{persona name}` and `{agent name}` in prompt bodies are
   filled per run. The user's persona name is used, or the agent name for
   system work.
10. **L5 bounds.**
    - Each preference is clipped to 1,200 characters (600 in compact mode).
    - Report references list whole entries only, up to 1,200 characters.
    - Preferences (persona, client, correction, chat-only) are rendered only
      for `question` cards from people. The old prompt did the same.
11. **Transitional bridges.** Each is marked in code and removed by its owner:
    - **W2.** `TurnFacts.recentReports`, `repeatReports` and `clarification`
      carry the data the old prompt carried: access-checked report
      references, client switch and failed lookup.
      `followupContext().pricingFollowup` still narrows the references but no
      longer adds wording.
    - **W6.** `TurnFacts.correction` and `chatPreference` render in L5 and
      `<user_preferences>`.
    - **W5.** `prompt/bridge.ts` `turnRules()` turns the effective reporting
      default and the owner workflow into L3 rules:
      - `reporting.defaults` keeps the old sentences verbatim;
      - `workflow.this_question` has its instructions JSON-quoted and capped
        at 1,200 characters.
12. **`correctionOf` falls back to the root card's input**, so a routed
    specialist card sees the correction too.
13. **Prompt build and failure.**
    - The prompt is built before the session is saved and the run is
      registered.
    - Any failure goes through `failOrRetry`. `PromptTooLarge` is final (no
      retry), with code `PROMPT_TOO_LARGE`.
    - The plan says the total cap cannot be exceeded. It can: escaping turns
      each `<` into 6 characters. The test seeds such a body past lint.
    - The total is also capped at `PROMPT_TOTAL_BYTES` (120,000 UTF-8
      bytes). The prompt goes in one environment variable,
      `HERMES_EPHEMERAL_SYSTEM_PROMPT`, and Linux allows 131,072 bytes per
      variable including its name; 48,000 characters can be up to 144,000
      bytes. Trimming (L3 titles, L4 without titles, no L4) applies to either
      limit.
14. **L3 in full text is all or nothing.** If full text is over the 6,000
    cap, L3 falls back to titles. Titles mode drops the tail and adds "…
    N more rules; call list_rules".
15. **Daily steps.**
    - `daily.ts` exports `DAILY_REVIEW_STEPS`. Its labels refer to "the daily
      threshold rules".
    - `stdinFor` appends the steps to daily_run stdin.
    - The stored brief is unchanged, so the web mocks need no change.
16. **`prompt.layers` run event.**
    - The dispatcher emits it after `run.started` with ids, versions and
      character counts only.
    - `StreamEvent` in `packages/contracts/src/index.ts` gains the variant.
      This is a shared contracts edit. The web reducer ignores unknown types.
17. **Studio.**
    - `Policy.instructions` is always `false`. Editing it returns "Instructions
      moved into the agent prompt. Edit it under Prompts."
    - A new `Policy.prompt` says whether the agent has an editable prompt.
      Who may send a team proposal now depends on `prompt`.
    - Reverting an agent never restores old instructions; it names them in
      `skipped`.
    - Accepting a team proposal (`/studio/suggestions/:id/review`) writes a
      new prompt revision with the reviewed body. `instructions` in the
      request now means the full new prompt body. It also records an
      `agent_revision` of kind `suggestion` with `changed_fields =
      ['prompt']`, because `agent_suggestion.revision_id` must reference one.
      The agent's settings do not change, but `config_version` goes up.
    - Creating a custom agent writes its instructions as prompt v1 (template +
      `## Agency additions`). The legacy column stays empty.
18. **Fixtures.**
    - `tests/report-fixture.ts` (runtime) now applies 0019 and 0020.
    - `contract.test.ts` uses `zz_` prompt targets because 0020 seeds
      `_shared` and `mother`.

### Hermes (`hermes/`)

19. **SOUL.md is the fixed stub** from plan 3.3. `syncInstructions` and
    `--check-instructions` / `--instructions-only` are unchanged. The souls
    directory is deleted.
20. **Profile rendering moved out of `install.ts`.** It is now in
    `hermes/profile-files.ts`, because `install.ts` runs the installer when
    imported. The test renders every profile into a temp directory.
21. **`config.template.yaml` changes.**
    - It gains `platform_hints.cli.replace` and MCP `timeout: 300`.
    - `max_turns` was already templated from `hermes/agents.ts`
      (`agent.max_turns: {{maxTurns}}`), so nothing was added.
    - `_config_version` stays 49.
    - Installed profiles change only when someone runs `bun hermes:install`,
      which W4 did not run.

## W2 (shared conversation memory)

### Database (`packages/db/repeatable/53_context.sql`, migration 0023)

1. **One reader for the pack and the tool.**
   `app_private.conversation_turns(p_user, p_conversation, p_agent, p_via,
   p_scope, p_anchor, p_include_anchor, p_before, p_limit)` returns
   `(pos, message_id, role, agent_id, at, content, hidden, evidence)`, with
   `pos = 1` for the newest row. The runtime pack and `conversation_history`
   both read through it, so they apply the same access rules.
   - `p_via` is the agent of the turn's root card, Mira for a routed question.
     Evidence must be allowed for both `p_agent` and `p_via`. This keeps the
     old rule that a routed Analyst loses a reference when Mira loses
     `route_to_agent`.
   - `p_anchor` is the message the card answers
     (`app_private.card_anchor_message`): the card's own `input.messageId`, or
     its root's. Rows from the anchor's turn onwards are excluded. A child
     card (`p_include_anchor`) also sees the anchor question itself.
   - The limit is 1 to 500 and defaults to 200.
2. **Turn order, not message time.** Rows sort by
   `(turn_at, rank, created_at, id)`. `turn_at` is the time of the turn's
   question, and `rank` puts the question before its answers. A queued
   question's previous answer is timestamped after it (`nextMessageTime`), so a
   plain time cutoff would drop that answer.
3. **Hiding is per turn, including the user's own text.** A whole turn becomes
   `HIDDEN_ANSWER_TEXT` with no evidence when any of these is true:
   - any card in the turn names a client outside the user's current access
     intersected with the card's scope;
   - any evidence in the turn has such a client;
   - any evidence fails `app_private.evidence_allowed`;
   - any `app.client_read` row in the turn's card family names such a client;
   - any evidence or client read with no client comes from a card whose scope
     the later run cannot fully see (`app_private.scope_exceeds`). A clientless
     read may hold data from any client its card could see, so it shows only
     to a run allowed every client of that card's scope; a card with a null
     scope (all of the asker's clients) shows its clientless reads only to an
     unscoped run.

   `query_data` evidence takes its client from a `client_id = <uuid>` filter
   when the args name no top-level `client_id`, and 0023 backfills the same
   way. Every other tool that reads client data (`describe_data`,
   `read_board`, `get_card`, `read_client_group`, `search_knowledge`,
   `get_knowledge`, `list_rules`) records the client it read in
   `app.client_read` through `app_mcp.record_client_read`. A turn that only
   restates earlier history without a read is still judged by its card and
   reads alone.

   A question can name the client, so the question is hidden too. One revoked
   read hides the whole turn, because its prose may quote that read.
   If client access is removed entirely, `conversation_visible` fails and the
   pack is empty, as the old follow-up code did.
4. **`app_private.evidence_allowed`** mirrors the old `permittedReports`
   recheck:
   - the author agent may still call the tool (`tool_allowed`);
   - the recipient's grant: Mira needs `booking_counts` or `route_to_agent`,
     and `route_to_agent` for a comparison; other agents need `report`, plus
     `query_data` for `record_list`;
   - the sources the report reads: GHL/Meta completeness, disabled source
     connections, unlinked inventory, Square, calculation references and
     upload access.

   A calculation version that no longer applies therefore hides its whole
   turn, not only the calculation reference.
5. **Evidence per answer.** An assistant message carries:
   - evidence recorded by its own run (`run_id` match, so an earlier failed
     attempt's reads never attach to a later answer);
   - evidence from child cards whose run succeeded and that posted no visible
     answer of their own (one level).
6. **`app_mcp.record_evidence(args jsonb)`** follows the existing
   `app_mcp.*(args jsonb)` pattern. The run token comes from the session
   setting.
   - It accepts only `report`, `booking_counts` and `query_data`, rechecks the
     tool and the client, and caps args at 4000 characters (keeping a
     `client_id` filter) and the digest at 1500.
7. **`app_mcp.conversation_history`** validates `limit` (1–20, default 10),
   `include_evidence` and `before_message_id`.
   - It returns `{ turns: [], more: false }` for a card with no conversation.
   - Turns come oldest first, with text cut to 4000 characters.
   - Evidence omits `client_name`; the name is used only in the runtime
     footer.
8. **Grants.** Only the single `conversation_history` line was removed from the
   gate in `15_permissions.sql`. The `-- W2 (conversation memory):` comment
   line stays. Seed data grants the tool to `mother` and `account_analyst`
   only.
9. **Migration 0023.**
   - Backfills `answer_evidence` from paired `tool.started` and successful,
     unambiguous `tool.completed` events for the three evidence tools. The
     digest is `'(backfilled: parameters only)'`. A `client_id` is kept only if
     it is a roster client. It is idempotent.
   - Cancels queued cards whose input has `repeatOf`, `followup` or `workflow`
     (plan line 888).
     - Each cancelled card gets the `card_event` actor `migration_0023`.
     - When the card has a conversation, it also gets the chat message "This
       question was waiting when Koup was updated and could not continue.
       Please ask again."
     - Only `repeatOf` is written by today's code; the other two keys match
       nothing.

### MCP (`packages/mcp`)

10. **Evidence tools and digest.**
    - `EVIDENCE_TOOLS` is `report`, `booking_counts` and `query_data`.
    - `evidenceDigest` is generic, not per report. It keeps numbers, booleans
      and allowlisted labels (top-level scalars, totals, the first three rows
      of each list) and never contact details or free text.
    - Error and unavailable results are not recorded.
11. **A failed evidence write fails the tool call.** It runs in the same
    transaction, so the model never sees a figure that a later turn could not
    trace.

### Runtime (`apps/runtime`)

12. **Pack size.** The pack reads up to 200 messages. Each message is cut to
    6000 characters, with a pointer to `conversation_history`. Then the
    `ContextBudget` applies:
    - the first turn is kept if it fits;
    - the newest turns are kept while they fit;
    - one user/assistant note ("N earlier turns omitted; call
      conversation_history for them." / "Noted.") goes where turns were
      dropped. That is after the kept first turn, not at the end.
13. **Shape.** Consecutive messages of one role are merged. The pack always
    starts with a user message and ends with an assistant message. It adds the
    placeholders `(earlier conversation)` or `(no answer was recorded for this
    message)` where needed.
14. **Footer format.**
    - A fenced block:
      ```` ```evidence ```` …`[evidence] tool[ name] {client:"Name",
      from, to, timezone, compare, other args} → digest` … ```` ``` ````.
    - Each line is at most 300 characters.
    - At most five lines; the fifth becomes "N more tool results; call
      conversation_history for them."
    - Client ids are never shown.
15. **Only chat runs get a pack.** A chat run is `conversation_id` and
    (`interactive` or `kind='handoff'`), the dispatcher's existing
    `chatSession` test. Other cards get an empty pack, as before.
16. **Retries.** `recovery` is `{ resumed: false, tools: [] }` for every
    chat retry and kill-switch requeue. The prompt still says it is a retry.
17. **No sessions.** `app.agent_session` is no longer read or written. Rows
    from before the cutover stay, but nothing reads them. Workflow runs are no
    longer isolated; they get the pack like any chat run (plan table row 8).
18. **`routes-chat.ts`.** `repeatReportSource` and `input.repeatOf` are
    removed. The `repeatFromClientId` body field and its client check stay,
    because `apps/web` still sends it (W7).
19. **`clarification.ts`** keeps only the `Clarification` and `Report` types,
    `reportReference` and `recentReports`. Those are still used by
    `coaching.ts`, `prompt.ts` and `tests/workspace.test.ts`. The follow-up regexes, `followupContext`
    and `repeatReportSource` are deleted. `prompt.ts` needed no change; its
    `recentReports`, `repeatReports` and `clarification` inputs are now never
    set by the dispatcher, and are left for W4 to remove.
20. **Test fixture.** `apps/runtime/tests/report-fixture.ts` now also applies
    migrations 0019 and 0023 and repeatable `53_context.sql`.
    `tests/mango-harness.ts` replaces `referencesIn(prompt)` with `prefillOf`
    and `evidenceIn`.

## W3 (Mira as orchestrator: data tools and `ask_specialist`)

### Authorization

23. **Mira's data tools use the Analyst's grant for the same tool.** In
    `app_private.tool_allowed` (`repeatable/15_permissions.sql`), `report`,
    `describe_data` and `query_data` for `mother` require
    `tool_allowed(user, 'account_analyst', <same tool>)`. Mira's own
    `agent_tool` row is still needed as well. If the person has `query_data`
    disabled on the Analyst, Mira loses it too. Client scope, run-token scope
    and source checks are the same SQL functions the Analyst goes through.
    `booking_counts` is unchanged (it still needs the Analyst's `report`), and
    it stays in Mira's tools: report events and `mother.test.ts` depend on it.
24. **The W3 gate line restricts the tool to the coordinator.** I replaced it
    with `and (p_tool<>'ask_specialist' or a.id='mother')`, so a stray
    `agent_tool` row cannot give a specialist `ask_specialist`. The SQL
    function enforces depth 1 a second time.
25. **`ask_specialist` authorization reuses `route_to_agent`'s.**
    `app_mcp.ask_specialist_start` (`repeatable/51_delegation.sql`) checks, in
    order:
    - the caller is `mother`, its card is not itself delegated, and the card
      belongs to a chat;
    - fewer than four delegated children already exist for this card
      (otherwise `LIMIT`);
    - the target is an enabled AI specialist with an access group and is not
      `mother`;
    - `app_private.access_check(token, agent, client, 'ask')`, the same check
      `route_to_agent` uses;
    - `app_private.card_access_ok` on the child card as it would be created,
      the same check the dispatcher applies before it runs a card.

    Every denial returns `Unavailable` with `NOT_PERMITTED` and writes an
    `access_denied` audit row. This covers an unknown agent, an agent the
    person cannot use, a client outside the chat's scope and a missing client
    grant. Denials are not split into `NOT_FOUND`, because the plan's test
    list expects `NOT_PERMITTED` for both the agent and the client case.

### Delegation mechanics

26. **Transactions.** The MCP server runs each tool call in one transaction,
    except `ask_specialist` (`tools.callTool`), which holds no connection
    while it waits. `askSpecialist` (`packages/mcp/src/tools/delegation.ts`):
    - starts the child in its own committed transaction (`withToken`), so the
      dispatcher can claim it;
    - polls once per second, each poll its own short transaction;
    - detaches in a committed transaction.

    Holding the call's transaction for the wait would let two parallel asks
    take both connections of the server's pool (`db.ts`, max 2) while each
    waits for a third to commit its start: a deadlock until the run times
    out. `test/ask-specialist-pool.test.ts` sends two asks at once through
    `callTool` on a two-slot pool.

    The I/O is injectable (`DelegationIo`) so that the PGlite harness can drive
    it.
27. **The parent keeps running.** `spawn_card` parks the parent in
    `waiting_child`. `ask_specialist_start` puts it straight back to
    `running`, because Mira keeps working in the same run. If Mira finishes
    while a child is still pending, the existing `finish` path parks her card
    in `waiting_child` and `settleWaiting` completes it later.
28. **Internal answer.** The dispatcher calls `finishDelegated` inside the
    reply transaction. It stores the child's answer as an `app.message` with
    `visibility='internal'` only when all of these hold:
    - the child is delegated and not detached;
    - the parent's run (`input.parent_run_id`) is still `starting` or
      `running`;
    - the parent card is `running`;
    - the parent has not replied yet.

    Otherwise the answer is posted as a normal chat bubble. The child row lock
    makes this exclusive with the detach in `ask_specialist_poll`.
29. **Results.**
    - `answered` returns the internal message (or the child's `output.text`),
      plus `evidence` from `app.answer_evidence` for the child card, limited
      to the run that produced the answer (the internal message's `run_id`, or
      the card's latest succeeded run for the `output.text` fallback). `gaps`
      is always `[]`.
    - `pending` uses `ASK_SPECIALIST_PENDING_MESSAGE` with the specialist's
      name in place of "The Analyst".
    - A child that failed or was cancelled, or a cancelled parent, throws
      `ToolError('INVALID', …)`, which the model sees as a tool error.
30. **The `route` run event is written only for `pending`.** Coaching,
    artifacts, chat tasks and corrections read a `route` event as "this run's
    reply is a routing stub". An answered ask is not a stub: Mira's reply is
    the real answer.
31. **Parent cancel.** `Dispatcher.cancelCard` also cancels the delegated
    children of the card. For a running card it signals the run first and
    cancels the children without waiting, because Stop must never wait on the
    database while a reply transaction is open. For a card that is not running,
    it cancels the children after updating the card. The chat Stop route
    already cancels every card in the turn.
32. **Slot lending (`apps/runtime/src/delegation.ts`, `Dispatcher.fill`).**
    - A new loop runs before the interactive loop. It claims queued delegated
      children whose parent is an interactive AI card running in this process
      that is not lending yet (`lenders`). It claims them even when the
      interactive pool is full.
    - The child's `Active` entry records `lentBy = parent`.
    - `runningCounts` skips any parent whose slot is lent (`borrowed`), so the
      parent and child together take one slot.
    - Each parent lends one slot at a time.

    Lent slots are not extra capacity. A new question still waits for a real
    slot, which the test checks.
33. **Timeouts.** Every `app.agent` row has a non-null `timeout_ms` (default
    300000), so W1's "agent first, override second" order would never apply
    the mother override. `cfg.agentRunTimeoutMs.mother`
    (`KOUP_MOTHER_RUN_TIMEOUT_MS`, default 480000) is therefore a minimum.
    The `--run-budget` is 450 s for `mother` and 280 s for specialists. It is
    always at least 20 s below the timeout and at least 1 s.
34. **Transcript filters.** `GET /conversations/:id` (`routes-chat.ts`) and
    the support preview's chat list (`routes-support.ts`) now return
    `visibility='chat'` messages only. Other readers of `app.message` with
    `role='assistant'` do not filter on visibility yet: coaching, artifacts,
    chat tasks and `resolveCorrection`. An internal answer is never the last
    assistant message of a finished turn, because Mira replies after it. A
    reader that takes "any assistant message on a card" could still see it,
    though. W2 and W7 should add the filter wherever they touch these readers.

### Seed data and migrations

35. **Seed (`seed-data.ts`).**
    - `mother` gains `describe_data`, `query_data`, `report` and
      `ask_specialist`. `ask_specialist` leaves `PENDING_AGENT_TOOLS.mother`.
      The other pending tools are untouched.
    - `route_to_agent` stays: coaching, report events, chat workflows,
      reporting rules and clarification use it as the coordinator's routing
      grant. `daily.ts` creates the mother ticket as `waiting_child` and never
      runs her.
    - `maxTurns` is 24 for `mother` (was 6) and `account_analyst` (was 14).
      The same numbers are in `hermes/agents.ts`.
36. **Migration `0024_mother_orchestrator.sql`.** The seed skips existing
    agents, so upgrades need it (the same approach as 0011). It inserts the
    four `mother` tool rows (`on conflict do nothing`) and moves `max_turns`
    only while it is still the old default. 0019–0023 are reserved for other
    owners. The integrator may renumber it.
37. **Hermes MCP timeout (W4's file).** `hermes/config.template.yaml` needs
    `timeout: 300` on the koup MCP server (today `timeout: 30`). Otherwise
    Hermes abandons `ask_specialist` after 30 s. I did not edit it, because W4
    owns the file.

### Tests

38. `tests/report-fixture.ts` (runtime) loads 0019, and `tests/support.test.ts`
    adds the `visibility` column. Both fixtures predate the column that the
    transcript filters now read.
39. **Updated assertions.**
    - `contract.test.ts`: `ask_specialist` is no longer a stub or pending. The
      stray-row test now also checks that a specialist cannot call it.
      `runLimits` asserts the real timeout table.
    - `mother.test.ts`: the "stray grant" tests now show that Mira's data tools
      need the Analyst grant for the same tool as well as her own row. The
      upgrade simulation runs 0024. Invariant 5 is added.
    - `performance-review-journey.test.ts`: Mira's report is no longer denied.
      Her `query_data` is denied because it is disabled on the Analyst, a
      client without a grant is `NOT_FOUND`, and her report is denied once the
      Analyst grant is revoked.
40. **A client without a grant is `NOT_FOUND` for Mira's `report`, not
    `NOT_PERMITTED`.** The plan asks for `NOT_PERMITTED`. The report functions
    already answer `NOT_FOUND` for a client outside the person's grants or the
    run's scope, so that existence is not revealed. Invariant 5 needs Mira's
    result to be identical to the Analyst's, so Mira keeps `NOT_FOUND`.
    `ask_specialist` denials are `NOT_PERMITTED`, as planned.
41. **Kept rather than removed.** These stay because other code depends on
    them (see 23 and 35):
    - the mother `booking_counts` path in `tool_allowed`;
    - `route_to_agent` in mother's tools.

    Nothing in `finish` special-cases "answer follows". The only remaining
    uses are the web mock (`apps/web/src/mock/sim.ts`, owned by W7) and
    `hermes/souls/mother.md` (W4).

## W5 (knowledge store and business rules)

### Migration 0021 (rules)

1. **Reporting choices become three answer rules.** The keys are
   `reporting.order`, `reporting.include_collections` and
   `reporting.separate_dm`.
   - `reporting.order` is one key. Its instruction is the text for the chosen
     ordering, so a client that chose `as_asked` over an agency ordering
     retires the key.
   - An agency head writes rows only for the choices that are on.
   - A client head writes all three keys: active when on, retired when off.
     A legacy client rule replaced all three agency choices, so a retired
     client row keeps that choice off.
   - Null heads (reset to inherit, or no rule) are not copied.
   - `params` keeps the legacy rule object and `migrated_from` names the
     source row.
   - The instruction text is today's prompt text (`prompt.ts:146-153`, in the
     Analyst's wording).
2. **`reporting.separate_dm` is not seeded.** The plan's table points to
   `contracts/index.ts:55`, but that line is the "always separate DM leads"
   shortcut regex. The default is `DEFAULT_REPORTING_RULE.separateDm = false`
   in `contracts/reporting-rules.ts:10`, so today the default is off.
3. **No "reset to inherit" in the new model.** A legacy null client head (inherit)
   is simply not copied, so the client inherits the agency rule. In business rules a
   retired client head switches the rule off for that client (W1's
   `effective_rules`). To go back to inheriting, the client rows would have to
   be removed. Neither the API nor the UI offers that.
4. **Calculations (new store only).**
   - The rule title is the calculation name. A calculation title may be 2
     characters, as `calculation_name_valid` allows; other titles need 3
     (`business_rule_revision_title_check`).
   - The key is derived from it: `calc.` plus the name with spaces as `_`. Long
     names are cut to 72 characters and given an md5 suffix
     (`app_private.calculation_rule_key`).
   - New constraints: `business_rule_revision_calculation_name` (a calculation
     needs a valid name as its title, and the key derived from it) and
     `business_rule_revision_calc_prefix` (other kinds may not use `calc.`).
5. **Clean start for workflows, calculations and calculation suggestions.**
   The plan (section 6) copies them. The product owner decided this release is
   a clean start instead: there is no production data to protect. 0021 copies
   no `chat_workflow_revision`, `calculation_revision` or undecided
   `calculation_proposal` row; those stores start from the seeded defaults.
   The review had found that copying broke on legal legacy data (2-letter
   calculation names, phrases differing only by space versus underscore) and
   restarted version numbers. A calculation reference pinned before the
   upgrade (in `run_event` or backfilled `answer_evidence`) never resolves to
   a rule created later under the same name, source and version:
   `calculation_reference_allowed(client, input, at)` only accepts a revision
   created no later than the reference, and `evidence_allowed` passes the
   evidence's `created_at`.
   - Workflow rules are written in the new store. Exact-phrase matching and
     the isolated workflow session are gone; matching is the model's job, from
     `applies_when` (W4 renders it).
6. *(Removed: pending calculation suggestions are no longer copied, see 5.)*
7. **Seeded agency rules.** These are added only when no agency row has the
   key:
   - `answer.breakdown_columns` (plan 7.6 text);
   - `daily.marketing_thresholds`
     (`hermes/souls/account_analyst.md` lines 18 and 22, verbatim);
   - `daily.sales_thresholds` (lines 16 and 19, verbatim).
8. **Legacy tables are kept, read-only.** The legacy tables and their data are
   not changed, so the old data can still be looked at. A `do` block at the
   end of 0021 checks that every copied reporting head appears exactly once.
   This release is a clean start: legacy workflows, calculations and
   calculation suggestions are not carried over.
   Rolling back to v0.3.15 means restoring the pre-upgrade database backup;
   the plan's section 6.4 in-place rollback is not supported (0025 changes
   Mira's grants, and v0.3.15 would show internal specialist messages).

### Migration 0022 (knowledge)

9. **Entry ids and scope.** Ids are `md5('koup-knowledge:<Kn>')::uuid`. Every
   entry is agency-wide, and each is inserted only when its id is absent.
10. **K5 is split into K5 and K5b.** The source text is longer than the
    2000-character body limit:
    - K5 "Performance review windows" covers `prompt.ts:75-77` and
      `discovery.ts:18`;
    - K5b "Which campaigns after a performance review" covers
      `prompt.ts:78`.
11. **Pinned entries.** K1, K2 and K3 are tagged `pinned`. Their titles go
    into L4 inside `<pinned_knowledge>`, escaped like the other delimited
    blocks; `pinned_knowledge` joins `PROMPT_DELIMITERS` and core rule 7.
    Titles drop from the end, never mid-block, to keep L4 within 1,500.
    - Untrusted text outside a delimiter: L5 escapes `<` and `>` in user,
      persona, client and specialist names, specialist descriptions and the
      delegated question, and core rule 7 names them as data.
    - Saves of active rules and knowledge entries are linted
      (`lintRule`, `lintKnowledge` in `prompt/lint.ts`) in
      `writeRuleRevision` and `writeKnowledgeRevision`, so every route and a
      later learning approval through them is covered. Rules get every prompt
      check. Knowledge gets the delimiter, core, access and gap checks, not
      `invent_data`, because "make up" is ordinary prose in reference text.
      Retiring or inheriting is not linted. Every seeded rule and entry
      passes (knowledge.test.ts).
12. **Unlocked entries.** K14 (daily thresholds) and K15 (glossary) are
    unlocked. K15 is new text and ends "Owner to confirm these definitions."
13. **Template branches.** Branches in the source templates are resolved as
    the Analyst sees them.

### SQL and MCP tools

14. **`get_knowledge` returns null at the SQL level.** The function returns
    null for a missing, retired or out-of-scope id, so the transaction is not
    aborted. The handler turns that into Unavailable `NOT_FOUND`, with the fix
    "Use search_knowledge to find the entry id."
15. **`search_knowledge` matching.** It falls back to a title-substring or
    exact-tag match when full-text search finds nothing (for example, "CPL").
    The `limit` is 1 to 8, default 5.
16. **`list_rules` agent filter.** It filters by `agents @> {calling agent}`;
    retired heads are never returned.
17. **`calculation_effective` reads business rules.** In `46_calculations.sql`
    it now reads `effective_rules(client)` where `kind='calculation'`.
    `calculation_rules` and `calculation_reference_allowed` are unchanged.
18. **The tools are live.** The W5 gate line is removed from
    `15_permissions.sql`. `search_knowledge`, `get_knowledge` and `list_rules`
    moved to `AGENT_TOOLS` for `mother` and `account_analyst` in
    `seed-data.ts`.
19. **`gaps[]`.**
    - `runReport` adds `gaps` only when it finds one, so complete results are
      unchanged. It covers:
      - pricing `unavailable`, `unpriced` and `partial`, including `pricing.dm`
        and `pricing.unmatched`;
      - `metaComplete` and `ghlComplete` false in `sources` or `coverage`;
      - Square status;
      - `client_summary` booking coverage `partial` or `unknown`;
      - `performance_review` sections with `available:false`;
      - calculation status `partial`, `unpriced` or `unavailable`.
    - The key is placed just before the pinned trailing keys (`pricing`,
      `basis`, `rows`, `definitions`), so the existing key-order tests are
      unchanged.
    - `describe_data` adds `gaps` from `coverage`.

### HTTP

20. **Where the routes are mounted.** `router.ts` holds no route list, so the
    routes are mounted in `routes-personal.ts` next to the legacy ones they
    replace.
21. **Who can read and write.**
    - Reads (`GET /knowledge`, `/rules` and their history) are for the Owner
      and Admins only; other users get 403. Admins see only clients in their
      own `user_client_access`.
    - Writes follow D4 and are rechecked in the database. A client the user
      cannot access gives 404.
    - Locked knowledge entries give 403 on save, retire and restore.
    - The legacy routes allowed only the current Owner; D4 supersedes that.
22. **`POST /rules/preview`.**
    - Owner only.
    - The body also accepts an optional `rule_key`. When it is given,
      `before` is that rule's current effective calculation for the client.
    - The result is synthetic, like the legacy preview, and reads no client
      data: `{ preview: { synthetic, before, after, from, to } }`.
23. **`POST /rules/:key/retire` on a client with no row.** It creates a
    retired client override, which switches an agency rule off for that
    client.
24. **Stale writes.** A stale `base_version` gives 409
    `{ error: { code: 'conflict', message }, currentVersion }`.
25. **Audit actions.** Writes are audited as `knowledge_save`,
    `knowledge_retire`, `knowledge_restore`, `rule_save`, `rule_retire` and
    `rule_restore`.

### Left for other workstreams

26. **Contracts files are kept.** `packages/contracts/src/chat-workflows.ts`,
    `reporting-rules.ts` and `calculation-review.ts` stay because `apps/web`
    (W7) and `prompt.ts` (W4) still import them, and `rules.ts` uses
    `calculationComparison`. Delete them once W7 and W4 stop importing them.
27. **Rules are not in prompts yet.** The dispatcher no longer builds
    `reporting` or `workflow` session context. The session fingerprint no
    longer covers rules, and no rule text reaches prompts until W4 renders
    `rulesForPrompt` (L3) and adds rule versions to the fingerprint.
    - Two Mango scenario tests are `test.skip`ped until W4 lands:
      "a published workflow reaches the routed Analyst" and "Stop during a
      workflow".
28. **The migration fidelity test is in `apps/runtime/tests`.** It is
    `migrate-rules.test.ts`, because PGlite is a dev dependency of runtime and
    mcp only. Adding it to `packages/db` would change the lockfile.
29. **The changes-since script.** `scripts/intelligence-changes-since.ts
    <ISO timestamp> [--json]` runs one READ ONLY transaction as
    `koup_agents_api`. It is tested on PGlite only.

## W7 (web UI)

Where the plan and the code disagreed, the web UI follows the code. These are
the choices and assumptions the UI makes. Server workstreams should either
match them or tell W7.

### Assumed shapes not in `intelligence.ts`

1. **Blocking prompt lint.** A rejected prompt save or learning approval is
   read as HTTP 400 with `{ error: { code, message }, lint: PromptLintIssue[] }`.
   The UI shows each issue's `message`, `excerpt` and `rule`. Any other 400 is
   shown as a plain error. See `lintIssues` in `apps/web/src/lib/api.ts`.
2. **Retire responses.** `POST /knowledge/:id/retire` is assumed to return
   `SaveKnowledgeResponse` (`{ entry }`), and `POST /rules/:key/retire` to
   return `SaveRuleResponse` (`{ rule }`). The UI only uses them to confirm and
   then reloads the list.
3. **First version of a prompt.** `SavePromptRequest.base_version` is `null`
   when the target has no head yet. For rules, a new rule and a client's first
   override omit `base_version`.
4. **Preview result.** `PreviewRuleResponse.preview` is shown as a
   calculation result when it has the `CalculationResult` shape (directly or
   under `after`). Otherwise the JSON is shown as is.
5. **409 bodies.** The UI reads `currentVersion` and an optional `diff` string
   from every 409 (`StaleConflict`). It never retries a stale write by itself.

### Keys and names

6. **Calculation rule keys** are `calc.` plus the canonical
   `calculationName()` with spaces replaced by `_`, for example
   `calc.our_cost_per_booking`. This satisfies the 0019 `rule_key` check and
   keeps the 0018 name rules (2 to 6 plain words, reserved words refused). The
   rule `title` is the canonical name. The name cannot change after the first
   save.
7. **Answer and workflow rule keys** default to `<kind>.<slug of title>` and
   can be typed by hand. They must match `^[a-z][a-z0-9_.-]{2,80}$`.
8. **Agents on a new rule** default to `['mother', 'account_analyst']`, the
   0019 default.

### Permissions in the UI (the server enforces these again)

9. Prompts and the Learning inbox: visible to the Owner only.
10. Knowledge and Business rules: visible to the Owner and Admins. An Admin can
    change entries and answer or workflow rules only for clients they can
    access. Agency entries, agency rules and every calculation are read-only to
    them. Members do not see these sections.
11. While viewing as someone else, everything is read-only.

### Screens moved or removed

12. **Settings › Reporting rules (`/settings/metrics`) is gone.** Old links
    land on About & data status (`SECTION_ALIASES`). Its fixed report
    definitions (creative rules, upload tracker, booking sources, why daily
    bookings differ) moved there under "How reports count"
    (`/settings/about#report-definitions`).
13. **Chat workflows and named calculations editors are gone,** including the
    composer shortcuts and their dialogs. Both are business rules now.
14. **Studio instructions are read-only.** The agent page shows the current
    instructions with a link to `/settings/prompts?target=<agent id>`. Create
    agent sends `instructions: ''`; the person writes the prompt afterwards in
    Prompts. The Studio "Team proposals" flow is unchanged and still writes the
    agent config, not `prompt_revision`.
15. **Calculation helpers.** The measure fields, presets and the synthetic
    worked example were ported into `apps/web` (`calculationMeasures.ts`,
    `CalculationFields.tsx`), so the web app no longer imports anything from
    `calculation-review.ts`, `reporting-rules.ts` or `chat-workflows.ts`. The
    request-text parsers were not ported.

### Gaps

16. **Truncated delegation answers.** `tool.completed.outputPreview` is cut to
    500 characters (`dispatcher.ts`). The "Asked the Analyst" step parses what
    is there, marks a cut answer with "…" and links to the child task (from
    `card_id` in the result, or the matching `route` event). Showing the whole
    internal answer needs either a longer preview for `ask_specialist` or a
    read of the internal message.
17. **No "inherit the agency rule again" action.** Retiring a client override
    switches that rule off for the client (0019 `effective_rules`). There is no
    request that deletes an override so the agency rule applies again. The UI
    labels the action "Turn off here".
18. **Knowledge entry for a learning update.** For knowledge and rule
    proposals with `action: 'update'`, the UI loads the current version through
    the history route (`targetKey` as the entry id or rule key) to show the
    difference.

## Integration (all workstreams merged)

Changes made while integrating W0–W7 on `t3/mira-intelligence-integration`.
Migrations 0019–0024 are unchanged; everything new is in
`packages/db/migrations/0025_intelligence_integration.sql`.

### Business rules reach the prompt by one path

- Prompt layer L3 is `rulesForPrompt` (W5) only. The `turnRules` /
  `reporting.defaults` bridge is gone; nothing in `apps/` or `packages/mcp`
  reads `reporting_rule_revision`, `chat_workflow_revision` or
  `calculation_revision` (only `apps/runtime/tests/migrate-rules.test.ts`,
  which checks that 0021 leaves those tables untouched). A workflow rule applies
  by its own "Applies when"; there is no per-question workflow match. L4 is
  `pinnedKnowledgeForPrompt`.
- `dispatch()` no longer takes `recentReports`, `repeatReports` or
  `clarification`.

### Client rules on "All my clients" (eval E17)

- With one active client, L3 is unchanged: `rulesForPrompt(clientId)`.
- Without one (the chat's "All my clients", or a delegated child that carries
  the parent's multi-client scope), L3 also carries the client heads that
  differ from the agency rules (`clientOverridesForPrompt` in `rules.ts`):
  active client rules, and retired client heads that switch an active agency
  rule off. Only clients in the run's scope (`card.client_scope`) that the
  acting user can still see (`user_client_access`), and only rules whose
  agents include the agent or its template.
- They sit in the same escaped `<business_rules>` block, after the agency
  rules, grouped per client (`Client <name> (client_id <id>):`) and labelled
  `<name> only`. Full text is used while the client part fits
  `CLIENT_RULES_FULL_MAX` (half of the L3 cap, 3,000 characters) and the whole
  layer fits the L3 cap (6,000). Otherwise a compact index (client, rule keys
  and titles) of at most `CLIENT_RULES_INDEX_MAX` (1,500 characters) tells the
  model to call `list_rules` with that client's id before answering about it;
  clients that do not fit are dropped whole, and the index then says to call
  `list_rules` for any client. Agency rules fall back to titles before the
  index is ever cut.
- `evals/run.ts`: a turn may set `new_conversation: true`, and
  approve/undo of a rule proposal is checked against `/rules` (effective
  after approval, not effective after undo). E20 now proves the rule applied
  before the undo and stopped applying after it.

### Report arguments and `timezone` (eval E04)

- `report` takes `timezone` for every report. Only `booking_counts` and
  `performance_review` use it. Every other report ignores it (it is not part
  of the recorded evidence either) and its result starts with `clockNote`,
  naming the clock its figures use (`REPORT_CLOCKS` in `packages/mcp/src/schemas.ts`).
  An invalid zone is still rejected. No report's figures change.
- `REPORT_ARGUMENTS` lists the arguments each report takes. Every INVALID
  error of a report, from the schema (MCP server) or from the report's own
  checks, ends with which given arguments that report does not take and the
  full list it accepts.

### Mira delegates with `ask_specialist` only

- Mira's chat tools: `report`, `describe_data`, `query_data`,
  `ask_specialist`, `conversation_history`, `search_knowledge`,
  `get_knowledge`, `list_rules`. `route_to_agent` is no longer granted to
  anyone (0025 removes Mira's row; the 15_permissions gate refuses it for
  Mira even with a stray grant). Kept, unused by any agent: the SQL function,
  its MCP schema, the studio reserved-tool entry and the web Activity label,
  because old events still name it.
- 0025 renames `route_to_agent` to `ask_specialist` in Mira's
  `specialist_access.disabled_tools`, so a person who had switched Mira's
  routing off keeps it off. `ask_specialist` is the routing grant the
  coaching, report-event and `evidence_allowed` checks use.
- 0025 grants `conversation_history`, `search_knowledge`, `get_knowledge` and
  `list_rules` to Mira and the Account Analyst on upgraded databases (the seed
  skips existing agents). Only `propose_learning` is still pending.
- A pending `ask_specialist` (the wait timed out) still writes a `route`
  event, and the specialist's later answer posts as a visible chat message.

### Internal specialist answers stay internal

Every reader of assistant `app.message` that feeds people or features filters
`visibility = 'chat'`: coaching (source, correction lessons, delivered
replies), chat-task revision hints, artifact boards, previews and saves, and
pinned artifacts. Unfiltered on purpose: run-state checks (`repeatable()`,
lease recovery) and the delegation parent check.

### Full delegated answer

`GET /api/conversations/:id/delegations/:cardId/answer` → `DelegatedAnswer
{ cardId, agentId, answer }`. Only the person who asked, in their own
conversation, for a finished delegated child task, while every evidence row of
that answer is still allowed for them (client access and
`evidence_allowed`). Anything else is 404 "This answer is not available.".
The web "Show the full answer" button in `DelegationStep` uses it. Closes W7
gap 16.

### Rules preview and lint shapes

- `PreviewRuleRequest` gains optional `rule_key`. `PreviewRuleResponse` is
  `{ preview: RulePreview }` where `RulePreview = CalculationComparison &
  { from, to }` (`synthetic: true`, `before` = the definition in force for
  that client today or null, `after` = the draft).
- A prompt save refused by the linter returns `PromptLintRejection
  { error: { code: 'invalid', message }, lint: PromptLintIssue[] }` (400).
- The prompts 409 stale body is `{ error, currentVersion, head }` (no diff).

### Legacy contract files removed

`packages/contracts/src/reporting-rules.ts`, `chat-workflows.ts` and
`calculation-review.ts` are deleted. What is still used (`CalculationHead`,
`EffectiveCalculation`, `effectiveCalculation`, `NamedCalculation`,
`CalculationExample`, `calculationExample`, `CalculationComparison`,
`calculationComparison` and the synthetic ledger) moved to
`calculations.ts`.

### "Use the agency default again" (closes W7 gap 17)

- `app.business_rule_revision.status` accepts `'inherited'`, for client rows
  only (check constraint). `RuleStatus = RevisionStatus | 'inherited'` is
  `BusinessRule.status`.
- `app_private.effective_rules` (replaced in 0025): an inherited client head
  is not an override, so the active agency row applies again. A retired client
  head still means "off for this client". `listRules` lists the inherited head
  with `effective: false` and does not set `overriddenBy` on the agency row.
- `POST /api/rules/:key/inherit` `InheritRuleRequest { client_id,
  base_version? }` → `SaveRuleResponse`. Same writers as a client override
  (Owner, or an Admin with that client; calculations Owner only). 404 when the
  client has no row for the key; 400 when it already inherits or there is no
  agency row; 409 stale as for every rule write. Audited as `rule_inherit`.
  Restore and save work on top of an inherited head (save sends its version as
  `base_version`).
- Web: "Use the agency default again" next to "Turn off here" on a client's
  own rows (active or switched off) whose key has an active agency rule.

### Source-data facts and the cancelled-bookings rule (migration 0026)

`packages/db/migrations/0026_integration_seeds.sql`:

- Eight locked agency knowledge entries (`md5('koup-knowledge:D1'..'D8')`)
  that the old prompts carried and 0020/0022 did not, each copied verbatim
  from f6c7e12 with `origin` naming the files and lines: whole-dollar money,
  ad/ad-set/campaign status sync, booking clocks with cancellations and
  default goals (plus "booking_counts has no prices"), booking tables, totals
  and freshness wording, location from `area_answer`, quoting the speed-to-lead
  `human` figures, Meta lead signals by source, and breakdown levels, pages
  and totals. D1, D2, D3 and D5 are tagged `pinned`, so seven titles now
  reach prompt layer L4.
- Agency answer rule `answer.bookings_count_all_created` (Owner-editable,
  Mira and the Analyst; founder decision of 2026-12-14): bookings are counted
  as every booking created in the period, whatever its status now, as Koup
  Platform advanced analytics does. Breakdowns omit `statuses`, note "Counts
  every booking created in the period, including ones cancelled later." under
  the table, and leave cancelled bookings out only when asked. Report maths
  is unchanged.

- 0022's K5b ("Which campaigns after a performance review") no longer says
  to keep the review's status meaning ("all except cancelled for remaining").
  It now says to omit statuses so every created booking counts, including ones
  cancelled later, to say so, and when the user was looking at remaining
  bookings to say how the campaign figures differ; cancelled bookings are left
  out only when the user asks. A test checks that no seeded prompt, knowledge
  entry or rule tells the model to drop cancelled bookings by default.

### Revoked client access on your own chat

Every `/api/conversations/:id/...` route that resolves the conversation
returns 403 `{ error: { code: 'forbidden', message:
CONVERSATION_ACCESS_REMOVED } }` when the conversation is the caller's own
but a card in it needs client access they no longer have. No content is
returned and no message can be sent. Anyone else's (or an unknown)
conversation stays 404 "No such conversation.". The constant is exported
from `@koup-agents/contracts`; the web chat shows it, and keeps the generic
"does not exist, or belongs to someone else" text for every other refusal.
Tests that previously expected 404 after the owner lost client access
(`mango-investigation`, `correction-lesson`, the delegated-answer test) now
expect this 403 body.

### Late specialist answers wait for Mira's run (invariant 7)

A delegated specialist that finishes after Mira's `ask_specialist` wait returned
`pending`, while her run is still active, no longer posts a chat bubble straight
away. `finishDelegated` stores the answer as an `internal` message and marks the
child card `output.held_for_parent = true`. `releaseHeld` then turns it into a
`chat` message, timed after anything Mira wrote, and emits `message.created`:

- in Mira's reply transaction, right after her run is closed;
- after any other end of her run (failed or cancelled);
- in the dispatcher sweep, for runs that ended by lease expiry.

The hold covers Mira's whole card, not only the run she asked from (eval fix):
the answer is held while any run of her card is starting or running, and while
her card is `running` or `queued` (a failed run waiting to retry). Her reply
transaction releases it after her answer; otherwise the end-of-run release and
the sweep post it once her card has settled (done, failed or cancelled).

A child that finishes after Mira's card has settled posts directly, as before. No
schema change; the transcript and the SSE stream look as they did, only later.
`apps/runtime/tests/intelligence-invariants.test.ts` covers the answered, pending,
failed-parent and queued-to-retry cases (the last one also with her retry run
active and a sweep in between).

## W6 (learning from corrections)

Choices made where the plan and the code disagreed, or where the plan said nothing.

### `propose_learning` (repeatable `52_learning.sql`, migration `0027_learning.sql`)

- **Switched on.** It is now on for `mother` and `account_analyst`:
  - migration 0027 adds the `agent_tool` rows;
  - `seed-data.ts` lists the tool in `AGENT_TOOLS`;
  - `PENDING_AGENT_TOOLS` is now `{}`;
  - the gate line in `15_permissions.sql` is gone.
- **Chat only.** A run whose card has no `conversation_id` gets `INVALID` ("only available in a chat, after a user correction"). The row stores `conversation_id`, `source_message_id` (the card's anchor message), `proposed_by_agent_id` (the run's agent) and `proposed_for_user_id` (the acting user).
- **At most three per run.** Each agent may make at most 3 proposals per conversation since its run started. A fourth gets `LIMIT`. An identical pending proposal (same target, action, key, client and payload) is reused and returns the same `proposal_id`.
- **Scope.** `client_id` goes through `require_client`, so a client outside the card gives `NOT_FOUND`. Leaving `client_id` out means agency-wide. The tool allows agency-wide proposals; only an Owner can approve them.
- **Prompt targets:**
  - `action` must be `update`, with no `client_id`;
  - `key` must equal `payload.target` and be `_shared` or the caller's own agent id;
  - the head must exist.
- **`body_patch` forms:**
  - `{append}` (1–2000 characters);
  - `{find, replace}`, where `find` must occur exactly once;
  - `{replace}` without `find`, which replaces the whole body (up to 12000 characters).
- **Stored prompt payload.** It is `{target, body_patch, body}`, where `body` is the result at proposal time, so the Owner can review it. At approve the server ignores the stored `body` and applies `body_patch` to the current head again.
- **Knowledge targets.** `create` takes no key. `update` and `retire` take the entry id. The entry must be active, unlocked and in the same scope as `client_id`. The payload is `{title, body, kind, tags}`, or `{}` for retire.
- **Rule targets:**
  - The payload is `{kind, title, applies_when, instruction | params, agents?}`, or `{}` for retire.
  - A calculation needs a valid name and `params`, and its key is always `calc.<name>`.
  - Other kinds need an `instruction` and cannot use the `calc.` prefix. Their key is derived from the title when none is given.
  - The kind must match the same key in other scopes.
  - A client scope may propose switching off an agency rule it has no row for.
- **`base_version`.** It is the head version at proposal time, or null for a create.

### Approve, decline and undo (`apps/runtime/src/learning.ts`, `api/routes-learning.ts`)

- **Who decides (D4).**
  - Owner only: prompt targets, agency-wide (`client_id` null) targets, and every calculation. A calculation counts whether it is the original payload, the edited payload, or the head of a rule being retired.
  - Client-scoped knowledge and answer/workflow rules: the Owner or an Admin with access to the client. An Admin without that access gets 404.
  - Refusals are audited (`outcome: 'denied'`).
- **Who sees what.** `GET /api/learning` lists only what the caller may decide:
  - the Owner sees agency-wide proposals and those for clients they can access;
  - an Admin sees client-scoped knowledge and non-calculation rule proposals for their clients;
  - members get 403, like the knowledge and rules settings.

  The web therefore shows the Learning inbox to Admins too (`intelligenceAccess.learning = owner || admin`), and the navigation shows a pending count.
- **Already decided.** Approving or declining a proposal that is no longer pending returns **400**, not 409, because the web treats every 409 as stale. Approving twice writes nothing.
- **Stale.** A head that moved from `base_version` returns 409 `StaleConflict`. The proposal is marked `stale` in the same committed transaction, and nothing else is written. The writer runs inside a savepoint, so a stale error raised mid-write still commits the mark. A stale proposal can be declined, but not approved.
- **Lint.** A prompt that fails lint returns 400 `PromptLintRejection` with every issue, and the proposal stays pending. This applies to both the proposed patch and an `edited_payload`.
- **Decline note.** The note is kept only in the audit log (`details.note`). There is no column for it.
- **Edited payloads.** On approve, the proposal's `payload` is overwritten with the payload that was actually applied (the edited one, if any). `applied` is `{table, key, client_id, version}`.
- **Revision provenance.** Prompt and rule revisions carry `source_proposal_id`. Knowledge has no such column, so its revisions use `origin = 'learning:<proposal id>'`.
- **Undo.**
  - It writes a new revision equal to the version before approval: for prompts, with `restored_version` set.
  - If the proposal created a knowledge entry, undo retires it.
  - If it created a client rule, undo returns the client to the agency rule (`inherited`) when there is one; otherwise it retires the rule.
  - If the head moved since the approval, undo returns 409 with a line `diff` (`-` lines are the approved version, `+` lines the current head), and nothing is written.
- **Live count.** The board stream sends a new `StreamEvent`, `{ type: 'learning.pending', pending }`. It goes out when the stream opens, after any decision (hub topic `learning`, published after commit), and every 5 ticks. The count is per viewer: it uses the same "may decide" filter as the list.

### Correction path

- **Removed.** The "For next time:" reply parser (`apps/runtime/src/correction-proposal.ts`) and the old prompt fragment that asked for that line are gone. `AnswerCoachingContext.lesson` is now `{ correction }`, without `proposal`. The coaching review starts from the user's own correction and no longer offers "Suggested wording".
- **Kept.** These stay because they are person-authored and private, not agent proposals:
  - the per-chat correction (`TurnFacts.correction`) and private persona preferences;
  - Studio team suggestions (`/agent-suggestions`, where an Owner reviews and writes a prompt revision).

  Durable changes from the agent go only through `propose_learning` and the Learning inbox.

### Legacy calculation proposals (scope change)

The product is being reset rather than carried over. Migration 0021 no longer copies legacy calculation proposals into `learning_proposal`, and W6 has no code path for migrated rows: an earlier `migrated_from` tolerance in approve was removed. Every W6 test assumes `learning_proposal` is empty after upgrade.

### Evals

`evals/run.ts` now implements the actions `approve_latest_learning` and `undo_latest_learning`, both `{as}`. They take the newest proposal in `/learning?status=pending` or `?status=approved` respectively. E17–E20 detect the tool from `/agents` and so become applicable. `baseline.json` still records them as not applicable, because it is the v0.3.15 baseline. The same scenarios run as scripted harness tests in `apps/runtime/tests/learning.test.ts`.

## Final fix pass

### Answers in which Mira read reports herself are correctable

Coaching (`apps/runtime/src/coaching.ts`), Save as artifact and the report readers (`apps/runtime/src/report-events.ts`) used to assume that only the Analyst calls `report` and only Mira calls `booking_counts`. Mira now calls `report`, `query_data` and `describe_data` herself (under the Analyst's grant), so her own data answers were refused with 404. The readers now go by the tool each event names, not by the agent that ran it, and each event keeps its own `tool_allowed` check. Coaching compares the referenceable reads with the successful calls and with `app.answer_evidence`, so a failed call or a read that has nothing to reference (search, rules, history) no longer blocks a correction. A read with no evidence at all, or one the person can no longer open, still refuses. Tests: `apps/runtime/tests/mira-own-answers.test.ts`.

### Test this prompt

- **Routes** (Owner only; refused and audited in View as, like the other prompt routes):
  - `POST /api/prompts/:target/test` with `TestPromptRequest { body, question, client_id?, agent_id? }` returns 202 `TestPromptStarted { testId, agentId }`. The body is linted like a save; blocking issues return 400 `PromptLintRejection` ("This prompt cannot be tested: …") and nothing runs. A shared-prompt test runs Mira unless `agent_id` names another AI agent the Owner can use; an agent prompt runs that agent. `client_id` must be a client the Owner can open; without one the run has the Owner's usual client scope. Audit action `prompt_test`, with sizes only.
  - `GET /api/prompts/tests/:id` returns `PromptTestResult { testId, agentId, status: 'running' | 'done' | 'failed', answer, error }`, for the Owner who started it only.
- **How it runs.** The test is an ordinary card (`kind 'question'`, no conversation, no parent) that the dispatcher runs with the usual runner, run token, tools and limits. Its `input.prompt_test { target, body }` makes `buildSystemPrompt` (`draft`) put the body in place of the saved shared (L1) or agent (L2) layer for that run only. The `prompt.layers` event carries no version for the drafted layer, and never its text. The dispatcher honours the draft only on a card an active Owner created through the route (checked against the `created` card event), and refuses any other card that carries the key without running it. The draft text is removed from the card once the result has been read after the run ends.
- **Isolation.**
  - No prompt revision is written.
  - With no conversation, nothing reaches a chat, the context pack, `conversation_history`, coaching or another turn. `propose_learning` and `ask_specialist` are chat only.
  - `app_private.prompt_test_card` (repeatable `15_permissions.sql`) hides the card from `card_visible`, so it is on no board or card read, the Owner's included. Studio's work list skips it.
  - `require_tool` (repeatable `20_private.sql`) lets a test's run use read tools only.
  - Run counts and usage still include the run, because it is a real model run.
- Tests: `apps/runtime/tests/prompt-test.test.ts`.

### Smaller changes

- A prompt restore no longer writes the note "Restored version N."; the history shows the "Restored vN" tag from `restoredVersion`. Older notes with that exact text are hidden next to the tag.
- Seeded prompt notes (migration 0020, edited in place) read "Starting version."
- A declined learning proposal keeps the decider's note in `app.learning_proposal.decline_note` (migration 0019, edited in place). `LearningProposal.declineNote` returns it to those who may see the proposal.
- Web only, no contract change:
  - Every stale notice in the prompt, rule and knowledge editors offers **Load latest**. The prompt editor keeps the draft on the latest version.
  - Lint results show a plain sentence instead of the rule code.
  - A settings link to an unknown or forbidden section shows "You don’t have access to that page. Showing your account instead."
  - The sidebar's Settings entry shows the Learning inbox pending count to people who can review it, except in View as.
  - The prompt editor says the check only matches known phrases.
