# Notes from workstream B (runtime and Hermes)

Readings of the spec where it was ambiguous. Shared contracts are unchanged.

- Session cookie: the HMAC is computed over the base64url payload string (not the raw `userId.issuedMs`).
- Review detection: the reviewer only writes `change_request.review` (A's `submit_review`). The sweep treats `status = reviewing` with `review is not null` as reviewed. The review card input carries a top-level `change_request_id` (A's SQL requires it).
- Watchdog trips create a `human_task` card for agent `safety_check`; only admins can complete it.
- The claim query never picks `human_task` cards. Future-dated follow-ups (`not_before`) do not block ticket completion.
- A denied message in `POST /conversations/:id/messages` returns 200 with an assistant message and `cardId: null`. No SSE events are emitted for it.
- `POST /cards/:id/follow-up-outcome` accepts an optional `clientMessage`. For `helped` without one, the first 600 chars of `evidence` is used (A's SQL requires a message). It calls A's `recordFollowUpOutcome`.
- `gateway.parked` does NOT block `hermes chat` CLI runs (verified with a 1-turn run). The installer writes it to the 10 agent profiles by default (`--no-park` to skip).
- No Hermes cron jobs exist. `bun hermes/install.ts --with-cron` would create `koup-daily-run` (0 7 * * *) and `koup-watchdog` (*/15). `KOUP_SCHEDULER=internal` makes the runtime fire them itself.
- Models sometimes refuse to list their tool names (SOUL rule); verify MCP visibility through `tool.started` events instead.

Verification scripts (not part of `bun test`):
- `bun apps/runtime/scripts/acceptance.ts [3|2|kill]` against a running runtime (fake runner).
- `bun --env-file=.env apps/runtime/scripts/chain.ts` runs the proposal, review, approval, apply and follow-up chain in-process with a fake runner that calls the real `app_mcp.*` functions. Stop the main runtime first: two dispatchers would share the same queue.
