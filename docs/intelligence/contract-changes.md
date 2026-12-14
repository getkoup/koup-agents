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
4. **Calculations.**
   - The rule title is the calculation name.
   - The key is derived from it: `calc.` plus the name with spaces as `_`. Long
     names are cut to 72 characters and given an md5 suffix
     (`app_private.calculation_rule_key`).
   - Head versions are preserved, so pinned `name`, `source` and `version`
     references still resolve.
   - New constraints: `business_rule_revision_calculation_name` (a calculation
     needs a valid name as its title, and the key derived from it) and
     `business_rule_revision_calc_prefix` (other kinds may not use `calc.`).
5. **Workflows.**
   - The key is `workflow.` plus an ASCII slug of the phrase. An md5 suffix is
     added when the slug is not exact or is empty.
   - The title is the phrase, wrapped in “ ” when it is shorter than 3
     characters.
   - `applies_when` is `When the user asks: "<phrase>" or something with the
     same meaning`.
   - Exact-phrase matching and the isolated workflow session are gone.
     Matching is now the model's job, from `applies_when` (W4 renders it).
6. **Pending calculation suggestions.** Undecided `calculation_proposal` rows
   become pending `learning_proposal` rows:
   - target `rule`; action `create`, or `update` with `base_version` when a
     head exists;
   - credited to `account_analyst`, with `proposed_for_user_id` set to the
     person who suggested it;
   - a fixed reason: "Named calculation suggested before the intelligence
     migration; still awaiting a decision."

   Decided proposals are not copied.
7. **Seeded agency rules.** These are added only when no agency row has the
   key:
   - `answer.breakdown_columns` (plan 7.6 text);
   - `daily.marketing_thresholds`
     (`hermes/souls/account_analyst.md` lines 18 and 22, verbatim);
   - `daily.sales_thresholds` (lines 16 and 19, verbatim).
8. **Legacy tables are kept.** The legacy tables and their data are not
   changed, so a rollback is possible. A `do` block at the end of 0021 checks
   that every copied head appears exactly once.

### Migration 0022 (knowledge)

9. **Entry ids and scope.** Ids are `md5('koup-knowledge:<Kn>')::uuid`. Every
   entry is agency-wide, and each is inserted only when its id is absent.
10. **K5 is split into K5 and K5b.** The source text is longer than the
    2000-character body limit:
    - K5 "Performance review windows" covers `prompt.ts:75-77` and
      `discovery.ts:18`;
    - K5b "Which campaigns after a performance review" covers
      `prompt.ts:78`.
11. **Pinned entries.** K1, K2 and K3 are tagged `pinned`.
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
