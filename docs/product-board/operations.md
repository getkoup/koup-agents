# Operating Koup Agents

[Guide index](README.md) · [Current architecture](architecture.md) · [Data definitions](access-and-data.md) · [Planned work](roadmap.md)

This is an operator reference for the local prototype. The triage steps are recommendations. There is no automatic incident commander, remote deployment or external delivery service in this project. Do not collect tokens, raw prompts, customer contact data or credentials in this board.

## Incident triage

```mermaid
flowchart TD
    Symptom[Unexpected result or missing answer] --> Risk{Wrong person or unsafe action?}
    Risk -->|Yes| Hold[Stop affected work and involve Owner]
    Hold --> Audit[Check grants, events, actions and recipients]
    Risk -->|No| Status{Work exists?}
    Status -->|Active| Watch[Reconnect and follow original turn]
    Status -->|Failed| Effect{Any possible side effect?}
    Effect -->|Yes or unknown| Audit
    Effect -->|No| Retry[Use eligible retry and verify once]
    Status -->|Done| Data[Check child outcome, source, clock and filters]
    Status -->|No| Entry[Check identity, permissions and service health]
```

| Symptom | First checks | Safe next move and proof of recovery |
| --- | --- | --- |
| Wrong client or private content | Confirm effective user, preview mode, selected client, affected time and run. Preserve only sanitized identifiers in restricted incident records. | Stop the affected turn. Owner checks grants and audit. For broad risk, consider the emergency switch and isolate access separately. Verify former links, streams, artifact details and future work can no longer return restricted data before restoring service. |
| Chat seems stuck | Check [health](http://localhost:4400/api/health), [Activity](http://localhost:4400/activity) if authorized, active child and queued turns. Is a retry already scheduled? | Reopen the same chat and verify the latest persisted reply. A dropped stream is not proof of a failed run. Confirm the answer belongs under its original question. |
| Agent failed before responding | Check the run state, profile, provider sign-in, tool readiness and whether any work escaped the current card. | Use Retry only when available. Verify the original turn finishes once. Check child cards before repeating a request manually. |
| Runtime restarted | Identify the existing runtime and queue first. Startup checks dead local owners. Expired leases and stale credentials are reconciled. | Have the operator restore a single runtime if needed. Verify recovered card, attempts, final reply and outstanding children. Never reseed the database as incident recovery. |
| Numbers disagree | Compare client, exact dates, source clock, creation versus start, statuses, attribution level, missing prices, sync health and copy age. | Reconcile the smallest agreed date slice with the same definitions. Withhold unsupported ratios. A partial source cannot prove zero. See [reporting guide](access-and-data.md). |
| Data enabled, no result | Check current role, client mapping, skill, source toggle, account choice and upstream grant separately. | Ask the operator responsible for the missing layer. Show eligible sections only. For Square, verify the read probe and reconcile one permitted currency and location before relying on totals. |
| Saved artifact vanished | Check who owns the chat, whether this is a legacy preview, changed grants, report period, linked tool evidence and session expiry. | Return to the board with the correct identity. Never restore a revoked tab from cache. A failed refresh must leave the previous authorized version intact. |
| Brief or daily review missing | Distinguish personal schedule from agency job. Check timezone, recipient grants, paused state, scheduler mode, job registration, cutoff and emergency switch. | Resume a paused brief deliberately after access returns. Confirm one scheduled result in the intended user’s workspace, with the expected dates. |
| Possible duplicate action | Look for an existing handoff, change request, approval, group message or delivery receipt. | Reconcile before another attempt. Completion of a parent alone is insufficient. Current external actions are simulated. Future real sends need provider reconciliation and an idempotency key. |

**Close an incident** by recording affected scope, first and last observed time with timezone, safe symptoms, responsible operator, containment, root cause, evidence of restored access and one preventive test. Keep customer details, full chat text, tokens and raw logs out of shared planning files.

## Runtime reference

| Component | Current design and limits |
| --- | --- |
| Web | Local Next app on 4400. API calls use the local proxy. Loopback WebSocket is used where supported, with server-sent events available. [Web transport](../../apps/web/src/lib/sse.ts) and [live server](../../apps/runtime/src/api/live.ts). |
| Runtime | Bun on 4410. [Health](../../apps/runtime/src/api/routes-core.ts) checks the database, one scoped source read and Hermes version. A green result cannot attest to model authentication, a successful report, every source or a running scheduler. |
| Database | Agents application DB on 55450. The local read-only source copy is separate on 55441. [Compose](../../compose.yaml) also describes an optional fixture. No change to the protected source belongs in recovery. |
| AI capacity | [Defaults](../../apps/runtime/src/config.ts) allow two interactive and three background AI runs. A single chat orders turns. Independent chats can proceed when capacity permits. A 300-second timeout, 90-second lease and periodic heartbeat are separate controls. Verify effective config before diagnosing a timeout. |
| Recovery | [Dispatcher](../../apps/runtime/src/dispatcher.ts) can back off eligible failures by 30 seconds times attempts. Direct interactive work normally begins with one attempt. Some routed children have up to three. [Chat retry](../../apps/runtime/src/chat-tasks.ts) requires the latest eligible failure, current access, no active work and no sign that replay could duplicate work. These safeguards are specific to chat. |
| Agency schedule | [Internal timers](../../apps/runtime/src/main.ts) or separately registered [Hermes jobs](../../hermes/install.ts) can trigger the daily run and spend watchdog. Defaults are 07:00 in the configured timezone and every 15 minutes. Choose one scheduler. A generated script alone is no proof that cron is registered. |
| Personal schedule | Runtime checks [briefs](../../apps/runtime/src/briefs.ts) at startup and every 30 seconds. Delivery time follows the recipient schedule. Operational report days use UTC. |
| Emergency controls | [Safety gate](../../apps/runtime/src/gate/gate.ts) records hard-limit evaluations, review and approval outcomes, simulated changes and watchdog state. The emergency switch can interrupt or pause work. It is not a rollback, complete data lock or guarantee that queued work was deleted. Inspect work before resuming. |

## Deployment path for another agency

**Today** the identity picker is a local convenience. The workspace has shared settings, a seeded roster, a system identity and installed Hermes profiles. [Local startup](../../scripts/dev.ts) can migrate, seed and install profiles. It is unsuitable as a production restart procedure. The current MCP launcher refers to the repository environment file. Scope the service configuration before handling separate agencies.

**Recommended first pilot**

1. Gate access behind authenticated membership. Resolve the agency from the server session before any user, client or report lookup. Decide how it maps to Platform identities. Never accept a role or agency selection as proof.
2. Provision one isolated deployment per pilot agency. Separate application databases, restricted upstream readers, Hermes homes under distinct OS or container identities, provider configuration, queues, temporary files, backups, audit and emergency controls. Setting one environment variable alone is insufficient.
3. Package a pinned web build, runtime, Hermes CLI, versioned profiles and Koup tool server. Give each process the minimum required configuration. Provision and migrate once. Run without seeding. Start with external writes disabled. Register one scheduling authority and expose health, source age, queue delay and failure counts.
4. Rehearse a restore on disposable data. Test two agencies with the same client name and a user who belongs to both. Switching workspace must recheck membership, discard stale page state, close prior streams and prevent reuse of previous sessions. Test direct URLs, reports, jobs, pins, audit, exports and approval attempts across agencies.
5. Only consider shared hosting after verified isolation. Agency ID belongs in composite keys, query scope, caches, sessions, stream subscriptions, worker leases and audit. Each tenant needs quotas, retention, backup, erasure and support-access policy.

### Adding a new connector

**Read path** — Platform owns authentication and client mapping. Decide canonical IDs, timezone, units, duplicate rules, backfill and last successful sync per mapped account. Expose minimum fields in the protected read path. Add a scoped masked view or a named report, permission and discovery rules, owner controls, coverage labels and evidence hooks. Test denied, disabled, missing, partial, stale, complete-zero, duplicate and revoked access cases.

**Future delivery path** — Validate the destination and permission at delivery time. Keep writes separate from analytics reads. Persist an intent, stable deduplication key and receipt. If a provider cannot confirm a send, reconcile before retry. Share a permission-checked link by default. No push connector is active in this local review.
