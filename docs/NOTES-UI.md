# UI notes (from the design agent)

These are gaps between the redesigned web UI and the current API. The UI works around each one. None of these items needs an API change today, but each would remove a workaround.

## Missing from the API

1. **No way to delete a conversation.** The sidebar and `/chats` use `PATCH /conversations/:id {archived: true}` and label the action "Archive". A real delete would need `DELETE /conversations/:id`.
2. **No "last answering agent" on `Conversation`.** The sidebar shows which agent answered each chat. The UI keeps a map from conversation id to agent in `localStorage` (`ka_conv_agent`), filled from `run.started` events. That map is local to one browser. A `lastAgentId` field on `Conversation` would replace it.
3. **No regenerate for a message.** "Try again" sends the last user prompt again as a new message. A `POST /conversations/:id/messages/:mid/retry` endpoint would avoid the duplicate user message.
4. **`ClientGroupMessage` has no `cardId`.** The group thread finds cards that belong to it with `origin === 'client_group'` or `kind === 'client_message'` and the matching client, then places them by time. A `cardId` on the message (or a `messageId` on the card) would make the link exact.
5. **`Agent` has no tools list.** Settings → Agents shows the role, model, limits and status, but cannot list each agent's tools. An `Agent.tools: string[]` field would fill this in.
6. **Approvals filter only by `status`.** The inbox loads all approvals and sorts them on the client: pending first, by expiry. If the list grows, a server-side filter (client, risk) and pagination would be needed.
7. **Kill-switch history comes from the audit log.** It is read from `/audit` entries with `action = 'kill_switch'`, which only admins can read. Non-admins see only the current state and the last change.
8. **A 401 on first visit is expected.** The app checks `/session` and shows "choose who you are" when it gets a 401. The browser logs that 401 as a console error, and nothing can suppress it. A `GET /session` that returns `200 {session: null}` would remove the error.

## Behaviour notes

- `/login` remains for deep links (`/login?next=...`). Normal use never shows it, because the app renders the person chooser inline whenever the session is missing.
- `/cards/:id` still works as a page. Everywhere else, clicking a card adds `?card=<id>` to the current URL and opens the side panel. Back closes the panel.
- `/approvals/:id` and `/settings/:section` can be bookmarked.
- Preferences live in `localStorage`:
  - `ka_theme`: `system`, `light` or `dark`
  - `ka_sidebar`
  - `ka_board_filters`
  - `ka_draft:<conversation>`: drafts per conversation
  - `ka_conv_agent`
