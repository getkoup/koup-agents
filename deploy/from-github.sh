#!/bin/bash
# The only thing the key of GitHub can do on this server (see authorized_keys): bring the files of a new version, and start it.
set -euo pipefail; umask 077
cd /opt/koup-agents
PERSON='^[A-Za-z0-9-]{1,39}(\[bot\])?$'
read -r WORD IMAGE WHO _ <<< "${SSH_ORIGINAL_COMMAND:-}"
# The key for the private store comes over the input, works for minutes and is deleted again.
store() { STORE=$(mktemp -d); trap 'rm -rf "$STORE"' EXIT; DOCKER_CONFIG=$STORE docker login ghcr.io -u "$1" --password-stdin >/dev/null 2>&1; }
case "$WORD" in
  files)
    rm -rf .new; mkdir .new
    tar -xf - -C .new --no-same-owner compose.yml update.sh backup.sh
    mv .new/compose.yml compose.next.yml; chmod 755 .new/*.sh; mv .new/update.sh .new/backup.sh .; rmdir .new ;;
  image)
    # The images of the terminals and of the hidden browser. Terminals that are there keep their old one.
    case "$IMAGE" in sandbox) NAME=koup-agents-sandbox:1 ;; browser) NAME=koup-browser:1 ;; *) echo "Refused."; exit 1 ;; esac
    [[ "$WHO" =~ $PERSON ]] || { echo "Refused."; exit 1; }
    store "$WHO"; DOCKER_CONFIG=$STORE docker pull -q "ghcr.io/getkoup/koup-agents-$IMAGE:latest"
    docker tag "ghcr.io/getkoup/koup-agents-$IMAGE:latest" "$NAME"; echo "$NAME is ready." ;;
  update)
    [[ "$IMAGE" =~ ^ghcr\.io/getkoup/koup-agents-app:[0-9a-f]{40}$ && "$WHO" =~ $PERSON ]] || { echo "Refused."; exit 1; }
    store "$WHO"
    DOCKER_CONFIG=$STORE docker pull -q "$IMAGE"
    ./update.sh "$IMAGE" ;;
  *) echo "Refused."; exit 1 ;;
esac
