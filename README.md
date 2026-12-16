# Koup

A simple chat app for the agency, built on Hermes. Each person has their own agent, with its own chats, memory, files and schedules.

The whole app is in [`koup-hermes-app/`](koup-hermes-app/). Its [README](koup-hermes-app/README.md) explains how it works, its rules and the Docker images it needs.

Before you build something new, read [AGENTS.md](AGENTS.md). It has the current context, decisions and rules.

## Run

You need Bun, Docker and Hermes 1.0.4. The app and its Hermes run as two services on this computer:

```sh
systemctl --user restart koup-app koup-app-hermes
journalctl --user -u koup-app -f
```

Then open http://localhost:4500.

The app's data is in `~/.local/share/koup-hermes`, not in this repo. The app updates the real Hermes profiles there each time it starts, so do not start a second copy on the same data.

## Test

```sh
cd koup-hermes-app
bun install --frozen-lockfile
bun run typecheck
KOUP_DATA_DIR=$(mktemp -d) bun test tests/unit.test.ts
```

## The old app

The first Koup Agents app (Mira and a team of agents) was dropped on 2026-12-16 and removed from this repo. Its files are still in git history. Commit `80b1ee7` is the last commit on `main` that has them:

```sh
git show 80b1ee7:README.md                # read one file
git worktree add ../koup-old-app 80b1ee7  # open the whole old repo in a separate folder
```

A later version of the old app was never merged into `main`, so it is not in that commit. It is on the branch `t3/full-agent-final`, which on 2026-12-16 existed only on the computer it was built on.
