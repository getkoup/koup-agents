# Koup on Hermes

A simple chat app for the agency. Each person has their own Hermes profile with its own Docker container, chats, memory, files and schedules.

- App: http://localhost:4500 (service `koup-app`)
- Hermes 1.0.4: 127.0.0.1:4520 (service `koup-app-hermes`, separate from `~/.hermes`)
- Data: `~/.local/share/koup-hermes/` (`koup/` is the app's database and key, `data/` is Hermes)

```
systemctl --user restart koup-app koup-app-hermes
journalctl --user -u koup-app -f
bun run typecheck
KOUP_DATA_DIR=$(mktemp -d) bun test tests/unit.test.ts
bun tests/live.ts <logins file> [together data search meta tools models helpers files stop people apps schedule artifacts restart]
```

`tests/live.ts` talks to the running app and real Hermes. It uses the ChatGPT login and adds chats, and `people` adds a person called Temp.

## Rules
- All company apps go through `src/proxy.ts`. Access is checked on every call, and every change needs a yes from the person.
- A tool that does not say it is read-only counts as a change.
- Hermes's browser and its own MCP installer stay off because they run outside Docker.
- The ChatGPT login is a copied access token without a refresh token. When it ends, this Hermes needs its own sign-in.

## Artifacts
- Charts, reports, pages and pictures an agent makes with the koup tool `artifact` (`src/artifacts.ts`). Every edit is a new version. All versions are kept in `koup.db`.
- They belong to the person and stay when the chat is deleted. The owner can open everyone's.
- A page runs in a closed box: it cannot use the person's login or read Koup. It gets the person's colours as CSS variables.
- The agent learns how to make them from the skill `koup-artifacts`, which Koup writes to each profile at start.
- Videos can be attached and played, but the agent cannot watch them.

## Koup Data
- `src/koup-data.ts` answers read-only questions from the live Koup Platform database. `scripts/add-koup-data.ts` adds it, for the owner only.
- The login is read from `~/.config/koup-agents/production-live.env` and never reaches an agent or a container.
- Only the tables in `data-guide/columns.json` can be used, without personal details. `data-guide/` also holds the rules agents read.
- Check it against the live database: `KOUP_DATA_DIR=$(mktemp -d) LIVE=1 bun test tests/koup-data.test.ts`

## Owner's direct links
- Only the owner's agent gets the live database, GHL and Windsor links. The names are in `OWNER_LINKS` in `src/hermes.ts`; the values are in the owner's Hermes profile `.env`, never in git.
- `scripts/ghl_token.py` is copied to the owner's `/workspace`. It reads a client's current GHL token and never renews one.

## Opening it on a phone
The app listens on the whole Wi-Fi network. Set `KOUP_HOST=127.0.0.1` for this computer only.
