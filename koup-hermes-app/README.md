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
bun tests/live.ts <logins file> [together data search meta tools models helpers files stop people apps schedule artifacts restart skills]
```

`tests/live.ts` talks to the running app and real Hermes. It uses the ChatGPT login and adds chats, and `people` adds a person called Temp.

## Docker images
Koup needs two images. Build them once on a new computer, from this folder:

```
docker build -t koup-agents-sandbox:1 sandbox
docker build -t koup-browser:1 browser
```

- `koup-agents-sandbox:1` is the container each person's agent works in: Python with data tools, `psql`, `git` and `curl`.
- `koup-browser:1` takes the pictures of artifacts (see Artifacts).
- Package versions are not fixed, so a new build gets newer packages. Do not rebuild on a computer where Koup already runs unless you want that.

## Rules
- All company apps go through `src/proxy.ts`. Access is checked on every call, and every change needs a yes from the person.
- A tool that does not say it is read-only counts as a change.
- Hermes's browser and its own MCP installer stay off because they run outside Docker.
- The ChatGPT login is a copied access token without a refresh token. When it ends, this Hermes needs its own sign-in.

## Models and skills
- The model chooser shows what the ChatGPT login really has. `src/models.ts` asks Hermes every hour and keeps the last good list in `koup/models.json`. If Hermes only has its short built-in list, the last good one stays.
- "/" in the message box shows the skills in the person's Hermes profile, read fresh each time it opens. The app adds a hidden note that tells the agent which skill to open. Hermes itself is not changed.

## Artifacts
- Charts, reports, pages and pictures an agent makes with the koup tool `artifact` (`src/artifacts.ts`). Every edit is a new version. All versions are kept in `koup.db`.
- They belong to the person and stay when the chat is deleted. The owner can open everyone's.
- A page runs in a closed box: it cannot use the person's login or read Koup. It gets the person's colours as CSS variables.
- The agent learns how to make them from the skill `koup-artifacts`, which Koup writes to each profile at start.
- Videos can be attached and played, but the agent cannot watch them.
- Small edits: the agent sends only the text to replace (`changes`) or new numbers for the page's data block (`data`). If a piece does not fit exactly, nothing changes. Each edit is still stored as a full version.
- What a person types into a page is saved by itself (`src/page-helper.ts`, table `artifact_saved`) and shows in every version until they press Reset. If the agent later changes that same starting number, the agent's newer number shows. The agent is told about entries with the person's next message.
- A button in a page can start the agent in the artifact's chat (`koup.ask`) or leave it a note (`koup.tell`). Both need a real click inside the page. Changes in company apps still need the confirm card.
- Pictures: with the action `look` the agent photographs a page in a hidden browser inside Docker (`src/photo.ts`). Build it once: `docker build -t koup-browser:1 browser`. The pictures are in the person's `temp/artifact-pictures` and are deleted when they are older than 24 hours, checked every hour.

## Connection
- Each visible tab keeps one event stream. A hidden tab gives its stream back and catches up when it is shown, because a browser allows only six.
- The server says something every 20 seconds. After 45 seconds of silence the page connects again.
- After a Koup restart, running answers are picked up from Hermes's own event list, which holds the last 1000 events.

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
