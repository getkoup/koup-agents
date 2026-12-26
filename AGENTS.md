# Koup: context for new work

Read this first. `koup-hermes-app/README.md` has the run commands and the details of each part.
Last updated: 2026-12-23.

## What it is
A simple chat app for one agency, built on Hermes 1.0.4. It should feel like ChatGPT, with the agency's own data and tools behind it.

- Each person has their own Hermes profile: chats, memory, skills, schedules and files, plus a Docker container for the terminal.
- Hermes itself is not changed. Everything Koup adds goes through its settings, its API, or Koup's own MCP server.
- There are three roles. The one **Owner** sees and does everything, and alone makes someone an admin. An **Admin** adds and deletes people, makes agents and sees token use, but no chats, company apps or Meta. A **User** sees only their own things.
- An admin must not learn who the owner is: they see the owner as "Admin", and deleting that account only says "Something went wrong". So never write "the owner" in a text that people or agents see.
- It runs on one computer and its Wi-Fi network. It is ready to move to the AWS server of Koup Platform, in containers: see `deploy/README.md`.

## What works today
- Chat with live answers that survive a lost connection or a Koup restart. Photos, videos and files can be attached (25 MB each).
- A model chooser with the real models of the ChatGPT login, and a thinking choice (low, medium, high).
- One chat with every bot. The left side shows the person's own bot, then the shared ones. A message written while a bot works waits and starts by itself. Starting over keeps the old chat under Other chats. The screens say "bot" everywhere.
- `/` in the message box starts a skill from the person's Hermes.
- Artifacts: pages, charts and pictures beside the chat, with versions, saved entries, and buttons that talk to the agent.
- At most 3 working chats and 1 scheduled job at a time, per person and per agent. More messages wait and start by themselves.
- Schedules, made by asking in a chat. Results arrive in that same chat.
- Windsor and GHL are company apps inside Koup (`src/windsor-ghl.ts`), read-only. Their keys are in `production-live.env` and reach no agent. The owner ticks the company apps of a new person in "Add person".
- Connect apps: the apps of Hermes's own list with one click, through its makers (Nous). Each person, each bot and the company has a separate free Nous account in `koup/connections`, outside the agents' profiles. Every change asks for a yes, also in a personal app, unless a bot is set to "by itself". Other apps can be added by link.
- Company apps and personal MCP apps, behind one proxy. A change needs a yes on a card, unless the owner chose "By itself" for that person or agent.
- Agents: made by the owner or an admin and shared with chosen people. Each has its own face, job, apps and tasks, and each task has a shared chat. The code calls them bots.
- Messages: a bot can ask another bot, or write to a person, and the answer comes back into the chat that asked. Everyone can use it, but a bot only reaches the bots and people that the person has access to. Files can go along.
- Groups: people and shared bots in one chat. A bot answers when someone names it (`@Name`, `@all`), and can name another bot. Every person in the group must have access to every bot in it. Stop ends all work of the bots there. After 10 messages between bots without a person they pause, and anyone in the group can say "Go on".
- Check-ins: a bot wakes up by itself (every hour for a new shared bot, off for the others, a setting of each bot), looks after its job and only writes when there is news. When its own work fails, it tries to repair it and otherwise tells the people who manage it.
- Settings for how the agent behaves and what it remembers.
- A Skills page: read, write, edit and switch off skills, with versions. The owner can share a skill with people and agents and push new versions.
- Sharing: any artifact can be shared with single people to view or to edit, also without the agent that made it. They talk about it with their own agent in their own chat.
- For the owner, under Koup settings, System: ChatGPT (connect it with a code) and Agent power (the most CPU and RAM each terminal may use, 3 and 3 GB at the start).
- An updating screen while a new version starts. It lies over the open page, so nothing that is being written is lost.
- Suggestions in an artifact: a button prepares the change in the clicker's own chat, and Koup writes into the artifact who did it and when.
- Meta: the owner connects it once, under Settings, Meta. Off by default. Rights for each person and agent (read, upload, edit, turn on, raise and lower budget), a maximum a day, and ad accounts. Changes need a yes, unless "By itself" is on.
- Deleting a person, after typing their name: chats, memory, files and schedules go for good. Artifacts and agents that others use go to the owner.
- Analytics, for the owner (admins see only tokens by person and agent): every upload and change, tokens by person, agent and chat, trends, and the ChatGPT limits.
- Settings are a window over the chat, so the list of bots stays visible. Settings of a bot: general, instructions, apps, skills, memory, people. Koup settings: general (account and look), and for the owner people, company apps, Meta ads and system. Routines are beside the chat.
- Connect apps is its own window: a list of checked apps to connect with one click, what is connected, and adding one by its link. Slack, HubSpot, Asana, Box and Google are not in it, because Koup must first be registered with them. No sign-in was tried with a real account.
- Pictures: bots make and change pictures with the ChatGPT login, and they show in the chat.
- Claude Code and Codex: a person connects their own computer under Apps, and sees its running and past sessions at the side. Only that person sees them, not even the owner.

## How a message travels
1. `web/chat.tsx` sends it to `src/server.ts`.
2. `src/runs.ts` saves the message first, offers it to the person's Hermes profile until it is taken, and follows the run's events.
3. The browser gets the steps and text over one event stream (`src/live.ts`).
4. When the agent needs an app or an artifact, Hermes calls Koup's MCP server, `/mcp` in `src/proxy.ts`.
5. The finished messages stay in Hermes. `src/transcript.ts` turns them into what the person sees.

## Where things are
| Part | Files in `koup-hermes-app/` |
|---|---|
| Routes, login, checks on input | `src/server.ts` |
| Settings and fixed values | `src/config.ts` |
| Database tables | `src/db.ts` |
| Hermes profiles, their settings and API calls | `src/hermes.ts`, `src/people.ts` |
| Messages between bots and people | `src/messages.ts`, and `openCalls` in `src/history.ts` (which chat a tool call came from) |
| Group chats | `src/groups.ts`, `web/group.tsx` |
| Files named in a text, for the server and the screens | `src/files-in.ts` |
| Text that is not sent yet (one draft for each chat), and `Safe`, which keeps a broken part from taking the page away | `web/ui.tsx` |
| Where cards and words of bots that ask each other show | `src/places.ts` |
| Check-ins and failed work | `src/care.ts` |
| Claude Code and Codex on a person's computer | `src/computers.ts`, `helper/koup-helper.mjs` (what runs on that computer), `web/sessions.tsx` |
| Runs, events and what is shown | `src/runs.ts`, `src/live.ts`, `src/transcript.ts` |
| Reading old chats straight from Hermes's database | `src/history.ts` |
| Models and `/` skills | `src/models.ts` |
| Apps, access and confirm cards | `src/proxy.ts`, `src/outbound.ts` |
| The apps Hermes connects (Notion, Gmail and so on) | `src/hermes-apps.ts`, `src/hermes-apps.py`, `web/connect.tsx`, `web/sign-in.ts`, `web/app-list.ts` |
| Koup's numbers, and a made-up Meta account | `src/koup-data.ts`, `data-guide/`, `src/practice-meta.ts` |
| Windsor and GHL | `src/windsor-ghl.ts` |
| Artifacts | `src/artifacts.ts`, `src/parts.ts`, `src/page-helper.ts`, `src/photo.ts`, `web/artifacts.tsx` |
| Agents (called bots in the code), who may open what, their furry faces | `src/bots.ts`, `web/agents.tsx`, `web/face.tsx`, `web/fur.ts` |
| Deleting a person | `src/remove.ts`, `deleteProfile` in `src/hermes.ts` |
| Profile, how it behaves, memory | `src/behave.ts`, `web/you.tsx` |
| Skills, versions and sharing | `src/skills.ts`, `web/skills.tsx` |
| Sharing, suggestions, list of changes | `src/shares.ts`, `artifactLevel` in `src/bots.ts`, `web/share.tsx` |
| Meta rights and budgets, a made-up Meta for tests | `src/meta.ts`, `src/test-meta.ts`, `web/meta.tsx` |
| Analytics | `src/usage.ts`, `web/analytics.tsx` |
| The list of bots, the one chat, details beside it, settings of a bot | `src/overview.ts`, `openMain` and `sendOrWait` in `src/runs.ts`, `web/side.tsx`, `web/bot.tsx`, `web/bot-settings.tsx` |
| Schedules, files | `src/schedules.ts`, `src/files.ts` |
| The server: ChatGPT sign-in, limits of terminals | `src/chatgpt.ts`, `src/power.ts`, `web/server.tsx` |
| Logo, updating screen | `web/logo.tsx`. The front door has its own copy of both in `deploy/koup-agents.caddy` |
| Running on a server | `deploy/`, `.github/workflows/` |
| Connect apps, its list of apps | `web/connect.tsx`, `web/app-list.ts` |
| Settings pages | `SetWindow` in `web/parts.tsx` (the window), `web/settings.tsx`, `web/you.tsx`, `web/skills.tsx`, `web/people.tsx`, `web/parts.tsx`, `web/skill-names.ts` |
| Screens, pins, undo, panel widths | `web/main.tsx`, `web/chat.tsx`, `web/ui.tsx`, `web/grip.tsx`, `web/styles.css` |
| Docker images | `sandbox/` (terminal), `browser/` (artifact pictures) |

Messages are in each Hermes profile. People, the chat list, access, cards and artifacts are in `koup.db`. Both are under `~/.local/share/koup-hermes`, outside Git. The live server saves a copy every night and before every new version (`deploy/backup.sh`), on the same machine. A local copy is not saved by itself.

## Working with the founder
- Say what you plan in a few simple sentences and get a yes before building, changing or restricting anything.
- Do not add limits nobody asked for. Offer them as an option for later.
- Keep answers short, in plain words, and say honestly what was not tested.
- Keep the app simple. Use what Hermes already has before building something new, and check the installed Hermes 1.0.4 source before saying it lacks something.
- The founder tests first. A pull request and a merge into `main` come only after they say so.
- Behaviour of bots goes into code and tools. Do not add strict rules to their instructions.

## Safety rules
- Never print, log or commit secrets: tokens, keys, passwords, connection strings.
- Production data is read-only.
- Never use or renew a GHL refresh token. Each works once, so using it breaks Koup Platform's sync. Read only the current access token.
- Real Meta is not connected. Koup connects under its own name, never as another app. Connecting it, or making any change there, needs the owner's clear yes.
- Never stop, change or remove the container `koup-platform-production-copy`, its volume, or any other Koup Platform service.
- Do not touch the separate personal Hermes in `~/.hermes`.
- Do not make up data or claim a cause without evidence.

## Building and testing
- Never start a second copy on the real data: start-up rewrites the real profiles. For a test copy set `KOUP_HERMES_ROOT` to an empty temp folder, and also `KOUP_PORT`, `KOUP_HOST=127.0.0.1`, `KOUP_HERMES_URL` (a fake) and `KOUP_LIVE_ENV=/nonexistent`.
- Before every commit run `bun run typecheck` and the unit tests. For a screen change, also look at it in a browser at computer and phone size.
- Before restarting `koup-app`, check that nobody is waiting for an answer: no row in `runs` has the status `running` or `starting`.
- Changes in `web/` or `src/` need a restart of `koup-app`. If a Koup tool's description or input changes, restart `koup-app-hermes` afterwards too.
- `tests/bots.test.ts` checks agents, skills and access against a fake Hermes, and `tests/messages.test.ts` checks that no message is lost when Hermes is busy, full or broken. `tests/fake-hermes.ts` also gives a demo copy (see the README).
- `tests/groups.test.ts` checks group chats, `tests/care.test.ts` checks check-ins and repairs.
- `tests/chat-screen.test.tsx` checks the chat page in a made-up browser (happy-dom).
- `tests/server-pages.test.ts` checks the ChatGPT sign-in, the limits and what tabs hear when Koup stops.
- Never run the installed Hermes with another `HERMES_HOME` for a test: it then starts to rebuild its own parts. Use the container `nousresearch/hermes-agent:v1.0.4`.
- `tests/connect.test.ts` checks the app connections with a stand-in. A test copy makes real sign-ins only when it is started with `KOUP_CONNECT_ROOT` set to the folder of the installed Hermes.
- `tests/between.test.ts` checks messages between bots and people, and that a card comes in the chat that asked for it.
- `tests/sharing.test.ts` checks sharing between accounts, suggestions, every right in Meta and Analytics.
- `tests/roles.test.ts` checks the owner, admin and user rights, and deleting a person.
- `tests/main-chat.test.ts` checks the one chat, messages that wait, starting over, and who sees what.
- `tests/computers.test.ts` checks the Claude Code and Codex connection with the real helper and made-up sessions.
- `tests/live.ts` uses the real app and the real ChatGPT login. Run only the parts you need.
- The live app runs from the folder in `WorkingDirectory` of `koup-app.service`. Check it before you edit: that folder is live after the next restart.

## Known limits and open points
- A person who answers a message of a bot has to do it in the chat with the bot that wrote.
- In a group a person can reach a bot that is not shared with them, by asking another bot there. The founder said that this is fine: everyone works for the same company.
- Koup finds the chat of a tool call in Hermes's own `state.db` and `cron/executions.db`. Check this after a Hermes update.
- The free Nous accounts end after 14 days without use, so Koup checks each connection once a day. Whether that check counts as use is not proven. If an account ends, the app shows "Needs a sign-in".
- Files cannot be sent to an app that Hermes connects.
- The ChatGPT login is a copied token that cannot renew itself. It ends around 25 December 2026. Before then it has to be connected again, under Koup settings, System.
- Hermes's own browser and its MCP installer are off, because they run outside Docker.
- Real scheduled runs, messages, groups and a check-in started by hand were tested on 22 December 2026. On 23 December: check-ins at their own time, a WhatsApp message to the Test group, 3 people with 12 chats at once on the real AI (120 people on the fake), and `backup.sh` and `update.sh` in a practice copy, not on the server.
- Through the T3 Code app a chat can list, start, read, write to and stop local Claude and Codex sessions. It cannot approve their permission questions: T3 Code does not allow that.
- Claude Code and Codex in Koup is step 1 of 3: connect, see running and past sessions, save, delete. Still to build: Yes/No questions and results in the chat, then writing from Koup and access for agents. Not tried: a Mac, the prompt pasted into a real Claude Code or Codex, and the background service on a real login. Hiding keys in sessions works by pattern, so an unusual key can get through.
- A bot can be switched off, but not deleted.
- Not tested with the real AI: making a skill by describing it or from a chat, and a shared skill with scripts in the Docker container.
- The founder's own skill `koup-analytics` (in their profile, not in Git) sends questions to the Koup analytics MCP first, and to the database, GHL and Windsor only to verify or when something is missing.
- Terminal containers use fixed DNS servers (`docker_extra_args` in `src/hermes.ts`), because Docker keeps the ones of the Wi-Fi where a container was made.
- Read `client-crm-reporting` with the founder before sharing it: it may hold things only they should see.
- Never tried with the real Meta: whether it takes the token, how it gives the current budget, whether budgets are in cents, and image uploads. Koup blocks a change when it cannot read what it needs. Check the amounts on the card in the first tests.
- The maximum budget counts only daily budgets set through Koup. Changes made in Meta itself are not seen.
- "Meta Ads (practice)" is the old practice app and follows the normal app rules, not the Meta rights.
- An admin knows the first password of people they add, until the person changes it. An admin can set a new password for a user, only the owner for an admin.
- An admin decides only about agents they made, and can give them only apps they may use themselves, at most "ask first", and never Meta.
- The agent cannot watch videos.
- Not tested on a real phone: dragging the artifact panel (it is hidden there), the model chooser and the `/` menu.
- In a page with a "done" button, a question can be marked done although the agent was still busy and refused it.
- Not decided: a second place for the backups, keeping the Koup Data app, turning on Hermes's browser.
