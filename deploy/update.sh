#!/bin/bash
# Puts a new version of Koup live, and goes back by itself when it does not work. Usage: update.sh <image>
set -euo pipefail; umask 077
cd "$(dirname "$(readlink -f "$0")")"
exec 9> .update.lock; flock -n 9 || { echo "Another update is running."; exit 1; }
NEW="${1:?which image?}"; . ./.env; OLD="$KOUP_APP_IMAGE"; APP="$KOUP_NAME-app"; HERMES="$KOUP_NAME-hermes"
say() { echo "$(date -u +%H:%M:%S) $*"; }
set_image() { sed -i "s|^KOUP_APP_IMAGE=.*|KOUP_APP_IMAGE=$1|" .env; }
up() { docker compose up -d "$@" 2>&1 | grep -vE "Running|Waiting" || true; }
healthy() { for _ in $(seq "$2"); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$1" 2>/dev/null)" = healthy ] && return 0; [ "$(docker inspect -f '{{.RestartCount}}' "$1" 2>/dev/null || echo 0)" -gt 2 ] && return 1; sleep 2; done; return 1; }
busy() { docker exec "$APP" bun -e 'import { one } from "./src/db.ts"; console.log(one("SELECT COUNT(*) AS n FROM runs WHERE status IN ('"'running','starting'"')").n)'; }
docker image inspect "$NEW" >/dev/null 2>&1 || docker pull -q "$NEW"
[ -f compose.next.yml ] && { cp compose.yml compose.old.yml; mv compose.next.yml compose.yml; }
back() {
  say "The new version does not work. Going back."
  docker logs --tail 30 "$APP" 2>&1 || true
  [ -f compose.old.yml ] && mv compose.old.yml compose.yml
  set_image "$OLD"; up; healthy "$APP" 60 && say "The old version runs again." || say "The old version does not run either. Please look now."
  exit 1
}
say "Saving a copy first."
COPY=$(./backup.sh before-update) || { say "The copy could not be saved, so nothing was changed."; [ -f compose.old.yml ] && mv compose.old.yml compose.yml; exit 1; }
say "Saved: $COPY"
# Koup can stop at any time: Hermes goes on and Koup picks the answer up again. Hermes itself only stops when no agent works.
tools() { docker run --rm --entrypoint bun -e KOUP_HERMES_ROOT=/tmp/k "$1" scripts/tools-mark.ts; }
MARK=$(tools "$NEW"); RESTART=no
[ "$MARK" = "$(cat .tools-mark 2>/dev/null || true)" ] || RESTART=yes
WANT=$(docker compose config --hash hermes | awk '{print $2}'); HAVE=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$HERMES" 2>/dev/null || true)
[ "$WANT" = "$HAVE" ] || RESTART=yes
if [ $RESTART = yes ] && [ -n "$HAVE" ]; then
  for i in $(seq 90); do N=$(busy || echo 0); [ "$N" = 0 ] && break; [ "$i" = 1 ] && say "Waiting for $N working agents."; sleep 10; done
  [ "${N:-0}" = 0 ] || { say "Agents were busy for 15 minutes. Nothing was changed. Try again later."; [ -f compose.old.yml ] && mv compose.old.yml compose.yml; exit 1; }
fi
say "Starting the new version."; set_image "$NEW"
up --no-deps app; healthy "$APP" 60 || back
if [ $RESTART = yes ]; then
  say "Starting Hermes again, because its tools or settings changed."
  if [ "$WANT" = "$HAVE" ]; then docker restart "$HERMES" >/dev/null; else up --no-deps hermes; fi
  healthy "$HERMES" 120 || back
  echo "$MARK" > .tools-mark
fi
rm -f compose.old.yml
docker image ls "${NEW%:*}" --format '{{.Repository}}:{{.Tag}}' | grep -vxF -e "$NEW" -e "$OLD" | xargs -r docker image rm >/dev/null 2>&1 || true
say "Live: $NEW"
