# Koup on Hermes

A simple chat app for the agency. Each person has their own Hermes profile with its own Docker container, chats, memory, files and schedules.

- App: http://localhost:4500 (service `koup-app`)
- Hermes 1.0.4: 127.0.0.1:4520 (service `koup-app-hermes`, separate from `~/.hermes`)
- Data: `~/.local/share/koup-hermes/` (`koup/` is the app's database and key, `data/` is Hermes)

```
systemctl --user restart koup-app koup-app-hermes
journalctl --user -u koup-app -f
bun run typecheck
bun test
KOUP_PORT=4600 bun tests/fake-hermes.ts
bun tests/live.ts <logins file> [together data search meta tools models helpers files stop people apps schedule artifacts restart skills behave share]
```

`tests/live.ts` talks to the running app and real Hermes. It uses the ChatGPT login and adds chats, and `people` adds a person called Temp.

`tests/bots.test.ts` starts its own Koup with empty data and a fake Hermes without AI (`tests/fake-hermes.ts`). Run directly, the fake gives a demo copy to click through, with the people olga, maya and ben (`@koup.test`, password `test-password`). In the demo a message that starts with `slow` makes Hermes answer late, and one that starts with `refuse` fails the first time. `tests/messages.test.ts` checks the same with a busy, full and broken Hermes. `tests/setup.ts` gives every test an empty data folder, so none touches the real data.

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
- An app with its own sign-in either registers Koup on the spot, or opens Koup's public page `/oauth/client.json` to see who Koup is (ElevenLabs does). The second way only works where Koup has an https address.
- A picture for Meta goes in two steps: a link to send the file to (no card, it changes nothing in the account) and saving it in the library (`ads_finalize_upload`, a change like any other). Both need the right Upload.
- Hermes's browser and its own MCP installer stay off because they run outside Docker.
- The ChatGPT login is a copied access token without a refresh token. When it ends, connect ChatGPT again under Settings, ChatGPT (`src/chatgpt.ts` runs Hermes's own sign-in).

## Models and skills
- The model chooser shows what the ChatGPT login really has. `src/models.ts` asks Hermes every hour and keeps the last good list in `koup/models.json`. If Hermes only has its short built-in list, the last good one stays.
- "/" in the message box shows the skills in the person's Hermes profile, read fresh each time it opens. The app adds a hidden note that tells the agent which skill to open. Hermes itself is not changed.

## Agents
- The screens say "Agents". In the code, the tables and the tool they are still called bots.
- An agent is a Hermes profile without a login (`src/bots.ts`). Its name, job and rules are written to the profile's `SOUL.md`. Hermes itself is not changed.
- The owner and admins make agents, and an admin changes only their own (`canManageBot`), on the Agents page or by asking their own agent (tool `bots`), which needs a yes on a card. A person sees only the agents shared with them.
- A chat with an agent is private to the person. The owner can read it but not write in it, and that is logged.
- Each task (a Hermes schedule) has one chat that everyone with the agent sees and can write in. Results arrive there.
- An agent has one memory and one set of files for all its people.
- Artifacts from a task chat are shared with everyone who has the agent. Those from a private chat stay private.
- Each company app has a level per agent: Off, Only read, Changes ask first, Changes by itself. "Ask first" needs a person in the chat, so a task that runs alone cannot make such a change.
- The screens let only who manages the agent change tasks. In a chat this is an instruction to the agent, not a lock.
- Turning an agent off pauses its tasks and keeps everything. There is no delete.
- Each agent has a face (`web/face.tsx`): drawn in code, so there are no picture files.

## How it behaves and memory
- Settings has a style, own rules and what the agent remembers (`src/behave.ts`). The style and rules go into the profile's `SOUL.md`, the memories are Hermes's own memory files.
- A change also counts in chats that are already open: Koup asks Hermes to renew their instructions.

## Skills page
- `src/skills.ts` reads the skill folders in the person's Hermes profile. A new skill goes into `skills/my-skills/`.
- Every change is kept as a version in `koup.db` (table `skill_versions`), also after the skill is deleted.
- Only the owner can share a skill, with everyone or with chosen people and agents. They get a read-only copy in the folder `koup-shared` of their profile, which Hermes reads through its setting `skills.external_dirs`.
- A change stays with the owner until they push it. A push reaches everyone who has the skill, without asking them.
- A receiver can use the skill, turn it off for themselves or make an own copy. An own skill with the same name hides the shared one. The share window says so.
- Off is Hermes's setting `skills.disabled`, per person.

## Chats, pins and Settings
- A chat or artifact can be pinned and renamed. Pins are per person (table `pins` in `koup.db`).
- Deleting a chat or artifact waits 6 seconds in the browser so it can be undone (`removeLater` in `web/ui.tsx`). After that it is really deleted.
- After the last card in a chat got a yes, Koup wakes the bot in that chat and it finishes the work (`goOn` in `src/messages.ts`). After a no it waits.
- "By itself" skips the card. The owner sets it for people and bots, also for Meta (`auto` in `meta_rules`). It covers exactly the rights that are on. An empty maximum budget means no maximum.
- A finished card shrinks to one line, with its details behind a button.
- Settings take the whole window. Their styles all start with `.frame` in `web/styles.css`, so they do not touch the chat screens.
- The owner's Overview warns 14 days before the ChatGPT login ends.

## Artifacts
- Charts, reports, pages and pictures an agent makes with the koup tool `artifact` (`src/artifacts.ts`). Every edit is a new version. All versions are kept in `koup.db`.
- They belong to the person and stay when the chat is deleted. The owner can open everyone's.
- A page runs in a closed box: it cannot use the person's login or read Koup. It gets the person's colours as CSS variables.
- The agent learns how to make them from the skill `koup-artifacts`, which Koup writes to each profile at start.
- Videos can be attached and played, but the agent cannot watch them.
- A page has parts: HTML, styles (`css`), script (`js`) and data (JSON). The agent sends only the part that changes (`src/parts.ts`). They are kept together in one file, so old artifacts work too.
- `rows` changes, adds or removes single rows in the data.
- When only the data changed, an open page gets the new numbers without loading again, if its script draws with `koup.onData`. Other pages load again and go back to the same place.
- Links open as normal browser tabs, outside the closed box.
- Cards show a saved picture (table `artifact_pictures`), made by the same hidden browser the first time someone sees the card. Without a picture the page itself is shown. The browser keeps a version it has loaded and only asks whether it is still right.
- Small edits: the agent sends only the text to replace (`changes`) or new numbers for the page's data block (`data`). If a piece does not fit exactly, nothing changes. Each edit is still stored as a full version.
- What a person types into a page is saved by itself (`src/page-helper.ts`, table `artifact_saved`) and shows in every version until they press Reset. If the agent later changes that same starting number, the agent's newer number shows. The agent is told about entries with the person's next message.
- A button in a page can start the agent in the artifact's chat (`koup.ask`) or leave it a note (`koup.tell`). Both need a real click inside the page. Changes in company apps still need the confirm card.
- Pictures: with the action `look` the agent photographs a page in a hidden browser inside Docker (`src/photo.ts`). Build it once: `docker build -t koup-browser:1 browser`. The pictures are in the person's `temp/artifact-pictures` and are deleted when they are older than 24 hours, checked every hour.

## Pictures
- Bots make and change pictures with Hermes's `image_generate` and the same ChatGPT login (`image_gen` in the profile's settings). It is on for everyone who has the tool "Images".
- Hermes saves them in `cache/generated/images` of the profile. Koup copies them to `/workspace/images` (`keepPictures`), so the bot can use them and the person sees them in the chat, also when the bot forgets to name them.
- After an update that changes what bots are told, `renewSettings` lets open chats hear it.

## Panels and speed
- The menu and the artifact panel can be dragged wider (`web/grip.tsx`). The widths are remembered per browser. A double click puts them back. The chat always keeps 360 pixels, and a phone shows one thing at a time.
- A screen that was open before shows at once and is brought up to date behind it (`useLoad` in `web/ui.tsx`). Logging out empties this.
- A long chat draws its newest 10 messages first and the rest just after. A live answer redraws only itself.

## How much at once
- Each person has 3 working chats, and so has each agent, for everyone who uses it together (`PLACES` in `src/live.ts`). A message over that is saved, says that it waits, and starts by itself.
- Each person and each agent runs 1 scheduled job at a time (`cron.max_parallel_jobs` in the Hermes profile). Scheduled jobs do not use the 3 places.

## Connection
- Each visible tab keeps one event stream. A hidden tab gives its stream back and catches up when it is shown, because a browser allows only six.
- The server says something every 20 seconds. After 45 seconds of silence the page connects again.
- After a Koup restart, running answers are picked up from Hermes's own event list, which holds the last 1000 events.

## Messages are never lost
- A message is saved in `koup.db` (table `runs`, status `starting`) before Hermes is asked. Koup then offers it to Hermes every 2 seconds, always with the same key, so the work is done only once. The key is kept by Hermes for 24 hours.
- If Hermes has no free place, the message waits. If Hermes does not react for 30 minutes or refuses it, the message stays in the chat with "Try again".
- Waiting messages are picked up again after a Koup restart.
- Old chats are read straight from the profile's `state.db`, read-only (`src/history.ts`), so they open while Hermes is busy. If the tables look different than expected, Koup asks Hermes instead. After a Hermes update, compare both ways before trusting it.

## Claude Code and Codex
- A person connects their computer under Settings of their own bot, Apps. Koup gives a one-time code (10 minutes) inside a prompt for Claude Code or Codex, or as a terminal command.
- `helper/koup-helper.mjs` runs on that computer as the service `koup-helper` (systemd, or launchd on a Mac), with its key in `~/.koup`. It only calls Koup, reads session files, and cannot run anything Koup sends.
- Koup saves sessions in `code_sessions` and `code_items`. With saving off, a session is only held in memory while someone looks at it. "Delete" removes what Koup saved, not the files on the computer.
- Keys and passwords are hidden on the computer before sending (`hide`). This works by pattern and is not complete.
- Disconnect in Koup makes the helper remove its key and its service.

## Messages between bots and people
- The tool `messages` (`src/messages.ts`) can `send`, `list` and `answer`. The messages are in the table `bot_messages`.
- Files go along: Koup copies them into the other side's `/workspace/uploads`.
- Groups (`src/groups.ts`): the messages are in `group_messages`. Behind a group each bot has its own hidden chat (`chats.group_id`). It gets what was written since its last turn, and Koup posts its final answer in the group.
- Check-ins (`src/care.ts`): the tables are `care` and `troubles`. A check-in runs in a hidden chat, and only news goes into the bot's chat.
- Bot to bot: the other bot works in a chat of its own, "Messages from ...", one for each pair of bots and person. It is not in the lists. The chat that asked shows "Messaged ...", the person's chat with the other bot shows what was asked and replied, and both can open it. A card of that bot shows in both chats too (`src/places.ts`, table `note_places`). After the last yes or no the bot goes on by itself, and the result comes into the chat that asked. Koup waits 100 seconds inside the call. A later answer starts a message in the chat that asked, also after a restart.
- Bot to person: it shows as new in the person's one chat with that bot. The person answers there, and the bot passes it on.
- A bot reaches only what the person it works for can reach. A bot that waits for an answer cannot be asked by the bot it waits for. There is no maximum.
- Hermes does not tell Koup which chat a tool call came from. It saves the call before it runs it, so Koup looks for the open call in the profile's `state.db` (`openCalls` in `src/history.ts`). For a scheduled run it takes the running job from `cron/executions.db`.

## Koup Database
- The app is called Koup Database (until December 2026 Koup Data, which bots mixed up with the Koup MCP). The tool `apps` tells bots in one line what each app is for (`ABOUT` in `src/proxy.ts`). How to choose between them is in shared skills, not in rules in the code.
- `src/koup-data.ts` answers read-only questions from the live Koup Platform database. `scripts/add-koup-data.ts` adds it, for the owner only. It uses up to 7 connections at once; the login allows 10.
- The login is read from `~/.config/koup-agents/production-live.env` and never reaches an agent or a container.
- Only the tables in `data-guide/columns.json` can be used, without personal details. `data-guide/` also holds the rules agents read.
- Check it against the live database: `KOUP_DATA_DIR=$(mktemp -d) LIVE=1 bun test tests/koup-data.test.ts`

## Owner's direct links
- Only the owner's agent gets the live database, GHL and Windsor links. The names are in `OWNER_LINKS` in `src/hermes.ts`; the values are in the owner's Hermes profile `.env`, never in git.
- `scripts/ghl_token.py` is copied to the owner's `/workspace`. It reads a client's current GHL token and never renews one.

## Opening it on a phone
The app listens on the whole Wi-Fi network. Set `KOUP_HOST=127.0.0.1` for this computer only.
