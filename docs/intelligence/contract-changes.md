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
