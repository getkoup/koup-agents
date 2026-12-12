# NOTES-C: apps/web

## Start
- Mock (no runtime needed): `cd apps/web && bun run dev:mock` (or `KOUP_MOCK=1 bun run start` after `bun run build`). Port 4400. Sidebar shows a "Mock data" badge.
- Real: start the runtime on 127.0.0.1:4410, then `cd apps/web && bun run dev`. Override with `KOUP_RUNTIME_URL` (server proxy) or `NEXT_PUBLIC_RUNTIME_URL` (browser direct).

## Deviations from the spec
- `/api/*` is a route handler (`src/app/api/[...path]/route.ts`), not a Next rewrite. It streams SSE unbuffered and returns a 502-style ApiError when the runtime is down. In mock mode the same handler serves `src/mock`.
- All data is fetched client-side (one shared `/board/stream` in the shell), not in Server Components.
- Contracts are imported type-only through a tsconfig path alias, since `packages/contracts` has no `main`.

## Spec readings and API gaps
- `ClientGroupMessage` has no `cardId`: "cards opened" is derived from `GET /cards?clientId`, filtered by origin `client_group` or kind `client_message`.
- `GET /approvals` takes only `status`: the History tab loads all and filters client-side.
- `GET /access` is admin-only: non-admins see their own row from `SessionInfo`.
- `kill_switch` events are assumed to arrive on `/board/stream`.
- Tool chips are not stored on messages; they are rebuilt from `/stream?after=0` replay.
- Client group list does not refresh its last-message preview live (thread itself is live).

## Verified (mock)
Typecheck and build pass. Chat streams with tool chips and routing; board, approvals (approve), client group (client post, Liaison chain), settings render; kill switch returns 423 on send; no console errors; no horizontal overflow at 390px.
Not verified: real-runtime flows (runtime went down during testing), visual screenshots (preview window was hidden), dark theme by eye.
