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

26. **Transactions.** The MCP server runs each tool call in one transaction.
    `askSpecialist` (`packages/mcp/src/tools/delegation.ts`) therefore:
    - starts the child in its own committed transaction (`withToken`), so the
      dispatcher can claim it;
    - polls on the call's own transaction, one statement per second, so that
      transaction never sits idle past `koup_ai_runtime`'s 60 s
      `idle_in_transaction_session_timeout`;
    - detaches in a committed transaction.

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
      plus `evidence` from `app.answer_evidence` for the child card. `gaps` is
      always `[]`.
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
