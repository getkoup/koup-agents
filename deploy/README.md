# Koup on a server

Live at https://agents.getkoup.com, on the server of Koup Platform (`koup-platform-production`, AWS Lightsail).

## What runs
| Container | What it is |
|---|---|
| `koup-agents-app` | The Koup app (`Dockerfile`). Caddy reaches it as `koup-agents-web:4500` in the network `koup-edge`. |
| `koup-agents-hermes` | Hermes 1.0.4 as its makers publish it, for all profiles. Only Koup's own network reaches it. |
| `hermes-…` | One terminal for each person or agent. Hermes starts them with the image `koup-agents-sandbox:1`. |
| `koup-photo-…` | The hidden browser for pictures of artifacts, for a few seconds (`koup-browser:1`). |

Koup runs commands of Hermes with `hermes-command`, which goes into the container of Hermes.

## Where it is on the server
`/opt/koup-agents/` has `compose.yml`, `update.sh`, `backup.sh` and:
- `.env`: `KOUP_NAME`, `KOUP_APP_IMAGE`, `KOUP_DATA`, `KOUP_SECRETS`, `KOUP_PUBLIC_URL`, `DOCKER_GID`. No secret is in it.
- `data/`: all data. `data/koup` is Koup's, `data/data` is Hermes's. The path is the same inside the containers, because Docker mounts the folders of the terminals from outside.
- `secrets/production-live.env`: the read-only login of the Koup Platform database.
- `backups/`: the last 14 nights, and the last 14 from before a new version.

The folders belong to the user 1000. `data/data/config.yaml` comes from `hermes-config.yaml`, and `data/data/.env` has `API_SERVER_ENABLED=true` and a random `API_SERVER_KEY`.

## A new version
A merge into `main` runs `.github/workflows/deploy.yml` when the repository variable `KOUP_DEPLOY` is `on`: tests, pack, then `update.sh` on the server. `update.sh`:
1. saves a backup,
2. waits until no agent works, but only when Hermes has to start again (its settings or Koup's tools changed),
3. swaps the container. People see the updating screen for a few seconds, and answers go on,
4. goes back to the old version by itself when the new one does not become healthy. The data is not changed back; use the backup for that.

The key of GitHub (`KOUP_SSH_KEY` in the environment `production`) can only run `from-github.sh`, nothing else. A change in `from-github.sh`, `firewall.sh` or the front door is not deployed by itself.

## The front door
`koup-agents.caddy` is added to the Caddyfile of Koup Platform, with `KOUP_HOST` replaced by the address. Run `caddy validate` before `caddy reload`. Never replace the whole file: on the server it also has the landing pages, which the copy in the platform's repository may not have.

## Before the first real start
- `firewall.sh` keeps the terminals and Hermes away from AWS's internal address, the server itself and its private network. `koup-agents-firewall.service` runs it at every start of Docker. Only the database port (5432) of the private network stays open.
- The old Koup must be stopped before its data is used on the server. Two copies on one data folder, or two copies of the same schedules, must never run.
- Apps that were joined through a login page are tied to the old address and need Connect again.
- ChatGPT is connected in Koup, under Settings, ChatGPT. Do not copy the old sign-in.
