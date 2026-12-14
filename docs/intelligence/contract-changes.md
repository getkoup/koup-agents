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
