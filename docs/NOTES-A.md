# Notes from workstream A (db, contracts, mcp)

## Run it

```
bun install
bun run db:up
docker compose -f compose.yaml --profile fixture up -d koup-agents-fixture-src   # fixture source, port 55451
bun --filter @koup-agents/db fixture        # loads fake source data once (no root script for it)
bun run db:migrate && bun run db:seed && bun run db:verify-source
bun --filter @koup-agents/db test           # permission tests
bun --filter @koup-agents/mcp test          # MCP tests (start the server over stdio)
```

`.env` is in fixture mode: `KOUP_SOURCE_DB_PORT=55451`, `KOUP_SOURCE_DB_NAME=koup_fixture_source`, `KOUP_SOURCE_DB_USER=fixture_reader`. The switch to the real copy is `.env` only plus `bun run db:verify-source` (see `packages/db/SOURCE_NOTES.md`).
`db:up` starts only `koup-agents-db`. `KOUP_DB_OWNER_PASSWORD` is unused (the owner role is NOLOGIN).

## Readings of the spec

- **Scope function** is keyed by `session_user`: `koup_ai_runtime` uses the run token hash; `koup_agents_api` uses the `app.acting_user` and `app.client_scope` GUCs (set with `withActingUser` from `@koup-agents/db`).
- **Views run as the caller for functions.** `koup_ai_runtime` therefore needs EXECUTE on `app_private.mask_text` (granted in `90_grants.sql`); it still has no access to `app`, `src` or `src_pii`.
- **Leads** = `meta_lead_forms + messaging_conversations` summed over `ad_daily`. **Bookings** = appointments created in the range that are not deleted and not `invalid`. In `ad_breakdown` bookings come from `attribution` rows with an appointment (by `subject_at`). Show rate = showed / (showed + noshow).
- **Reports** use the date range as inclusive days. Default range is `data_as_of - 6 .. data_as_of`. Max 92 days. Message-based reports read messages from the range start to 3 days past its end (capped at 92 days).
- **`query_data`**: `eq client_id` is required for `ad_daily, leads, contacts, messages, appointments, opportunities, attribution`; `messages` also needs `between` on `date_added` (at most 92 days; a date-only upper bound includes that day). `truncated` is true when more rows exist than were returned, or when the 20,000 character cap trimmed rows.
- **Errors**: an out-of-scope client is always `NOT_FOUND`. A tool the agent does not hold is `ACCESS_DENIED`. A revoked or expired token mid-session gives `TOKEN_INVALID`.
- **Masking**: SQL masks emails, phones, links and contact name words; the MCP server also masks any 7+ digit run in `body_masked` (including dates in message text, which the phone regex already turns into `[phone]`). `post_to_client_group` rejects emails, phone-like numbers, ISO dates and any word of 3+ characters that matches a client contact's name.
- **Cards**:
  - `handoff`, `route_to_agent`, `propose_change`, `confirm_change`, `submit_creative` and `submit_qc` move a `running` parent to `waiting_child`.
  - Child card origin is `client_group` when the root origin is `client_group`, otherwise `handoff`. `route_to_agent` children are interactive `question` cards (priority 0) that inherit the parent's origin and conversation. Scope is always `[client_id]`, never wider.
  - `update_my_card` shallow-merges into `card.output`; the runner must not overwrite it. `record_finding` writes `output.finding` plus a `finding` event.
  - `submit_review` writes `change_request.review` and `review` events on the review card and the proposal card. The gate should read the verdict from the `review` column.
  - `app_private.follow_up_outcome` is exposed in TS as `recordFollowUpOutcome` for `POST /cards/:id/follow-up-outcome`.
- **Notifications**: `NOTIFY koup_cards` (payload: card id) on card insert and update; `NOTIFY koup_events` (payload `{seq, conversationId}`) on `run_event` insert.
- **MCP server env**: it reads only `KOUP_MCP_DATABASE_URL` and `KOUP_RUN_TOKEN`. Start: `bun --env-file=<repo>/.env packages/mcp/src/server.ts`. Logs go to stderr (tool, ms, result code only).
- **`@koup-agents/db` exports** `issueRunToken`, `revokeRunToken`, `hashRunToken`, `withActingUser`, `clientIdsForUser`, `agentLevel`, `recordFollowUpOutcome`, `apiDb`, `sql`, plus `./env` and `./seed-data`.
- Fixture currencies: INR for most clients, USD for every third.
