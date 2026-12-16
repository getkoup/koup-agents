# Koup: context for new work

Read this first. `koup-hermes-app/README.md` has the run commands and the details of each part.
Last updated: 2026-12-16.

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
- `/` in the message box starts a skill from the person's Hermes.
- Artifacts: pages, charts and pictures beside the chat, with versions, saved entries, and buttons that talk to the agent.
- At most 3 working chats and 1 scheduled job at a time, per person and per agent. More messages wait and start by themselves.
- Schedules, made by asking in a chat. Results arrive in that same chat.
- Windsor and GHL are company apps inside Koup (`src/windsor-ghl.ts`), read-only. Their keys are in `production-live.env` and reach no agent. The owner ticks the company apps of a new person in "Add person".
- Company apps and personal MCP apps, behind one proxy. Every change in an app needs a yes on a card.
- Agents: made by the owner or an admin and shared with chosen people. Each has its own face, job, apps and tasks, and each task has a shared chat. The code calls them bots.
- Settings for how the agent behaves and what it remembers.
- A Skills page: read, write, edit and switch off skills, with versions. The owner can share a skill with people and agents and push new versions.
- Sharing: any artifact can be shared with single people to view or to edit, also without the agent that made it. They talk about it with their own agent in their own chat.
- For the owner, under Settings: ChatGPT (connect it with a code) and Agent power (the most CPU and RAM each terminal may use, 3 and 3 GB at the start).
- An updating screen while a new version starts. It lies over the open page, so nothing that is being written is lost.
- Suggestions in an artifact: a button prepares the change in the clicker's own chat, and Koup writes into the artifact who did it and when.
- Meta: the owner connects it once, under Settings, Meta. Off by default. Rights for each person and agent (read, upload, edit, turn on, raise and lower budget), a maximum a day, and ad accounts. Every change needs a yes.
- Deleting a person, after typing their name: chats, memory, files and schedules go for good. Artifacts and agents that others use go to the owner.
- Analytics, for the owner (admins see only tokens by person and agent): every upload and change, tokens by person, agent and chat, trends, and the ChatGPT limits.
- Settings: memory, skills, apps, look, password. For the owner also people, company apps and uploads.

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
| Runs, events and what is shown | `src/runs.ts`, `src/live.ts`, `src/transcript.ts` |
| Reading old chats straight from Hermes's database | `src/history.ts` |
| Models and `/` skills | `src/models.ts` |
| Apps, access and confirm cards | `src/proxy.ts`, `src/outbound.ts` |
| Koup's numbers, and a made-up Meta account | `src/koup-data.ts`, `data-guide/`, `src/practice-meta.ts` |
| Windsor and GHL | `src/windsor-ghl.ts` |
| Artifacts | `src/artifacts.ts`, `src/parts.ts`, `src/page-helper.ts`, `src/photo.ts`, `web/artifacts.tsx` |
| Agents (called bots in the code), who may open what | `src/bots.ts`, `web/agents.tsx`, `web/face.tsx` |
| Deleting a person | `src/remove.ts`, `deleteProfile` in `src/hermes.ts` |
| Profile, how it behaves, memory | `src/behave.ts`, `web/you.tsx` |
| Skills, versions and sharing | `src/skills.ts`, `web/skills.tsx` |
| Sharing, suggestions, list of changes | `src/shares.ts`, `artifactLevel` in `src/bots.ts`, `web/share.tsx` |
| Meta rights and budgets, a made-up Meta for tests | `src/meta.ts`, `src/test-meta.ts`, `web/meta.tsx` |
| Analytics | `src/usage.ts`, `web/analytics.tsx` |
| Schedules, files | `src/schedules.ts`, `src/files.ts` |
| The server: ChatGPT sign-in, limits of terminals | `src/chatgpt.ts`, `src/power.ts`, `web/server.tsx` |
| Logo, updating screen | `web/logo.tsx`. The front door has its own copy of both in `deploy/koup-agents.caddy` |
| Running on a server | `deploy/`, `.github/workflows/` |
| Settings pages | `web/settings.tsx` (the frame and Apps), `web/you.tsx`, `web/skills.tsx`, `web/people.tsx`, `web/parts.tsx`, `web/skill-names.ts` |
| Screens, pins, undo, panel widths | `web/main.tsx`, `web/chat.tsx`, `web/ui.tsx`, `web/grip.tsx`, `web/styles.css` |
| Docker images | `sandbox/` (terminal), `browser/` (artifact pictures) |

Messages are in each Hermes profile. People, the chat list, access, cards and artifacts are in `koup.db`. Both are under `~/.local/share/koup-hermes`, outside Git. There is no automatic backup.

## Working with the founder
- Say what you plan in a few simple sentences and get a yes before building, changing or restricting anything.
- Do not add limits nobody asked for. Offer them as an option for later.
- Keep answers short, in plain words, and say honestly what was not tested.
- Keep the app simple. Use what Hermes already has before building something new, and check the installed Hermes 1.0.4 source before saying it lacks something.
- The founder tests first. A pull request and a merge into `main` come only after they say so.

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
- `tests/chat-screen.test.tsx` checks the chat page in a made-up browser (happy-dom).
- `tests/server-pages.test.ts` checks the ChatGPT sign-in, the limits and what tabs hear when Koup stops.
- Never run the installed Hermes with another `HERMES_HOME` for a test: it then starts to rebuild its own parts. Use the container `nousresearch/hermes-agent:v1.0.4`.
- `tests/sharing.test.ts` checks sharing between accounts, suggestions, every right in Meta and Analytics.
- `tests/roles.test.ts` checks the owner, admin and user rights, and deleting a person.
- `tests/live.ts` uses the real app and the real ChatGPT login. Run only the parts you need.
- The live app runs from the folder in `WorkingDirectory` of `koup-app.service`. Check it before you edit: that folder is live after the next restart.

## Known limits and open points
- The ChatGPT login is a copied token that cannot renew itself. It ends around 25 December 2026. Before then it has to be connected again, under Settings, ChatGPT.
- Hermes's own browser and its MCP installer are off, because they run outside Docker.
- Agents were not yet tested with a real scheduled run or real WhatsApp.
- Not tested with the real AI: making a skill by describing it or from a chat, and a shared skill with scripts in the Docker container.
- The founder's own skill `koup-analytics` (in their profile, not in Git) sends questions to the Koup analytics MCP first, and to the database, GHL and Windsor only to verify or when something is missing.
- Terminal containers use fixed DNS servers (`docker_extra_args` in `src/hermes.ts`), because Docker keeps the ones of the Wi-Fi where a container was made.
- Read `client-crm-reporting` with the founder before sharing it: it may hold things only they should see.
- Never tried with the real Meta: whether it takes the token, how it gives the current budget, whether budgets are in cents, and image uploads. Koup blocks a change when it cannot read what it needs. Check the amounts on the card in the first tests.
- The maximum budget counts only daily budgets set through Koup. Changes made in Meta itself are not seen.
- "Meta Ads (practice)" is the old practice app and follows the normal app rules, not the Meta rights.
- Not decided: a full access switch that skips the card.
- An admin knows the first password of people they add, until the person changes it. Only the owner can set a new password.
- An admin decides only about agents they made, and can give them only apps they may use themselves, at most "ask first", and never Meta.
- The agent cannot watch videos.
- Not tested on a real phone: dragging the artifact panel (it is hidden there), the model chooser and the `/` menu.
- In a page with a "done" button, a question can be marked done although the agent was still busy and refused it.
- Not decided: a daily backup, keeping the Koup Data app, turning on Hermes's browser.
