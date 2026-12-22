#!/bin/bash
# Saves everything of Koup in one file: people, chats, skills, files and sign-ins. Koup goes on working.
# Runs every night and before every new version. Usage: backup.sh [name]
set -euo pipefail; umask 077
cd "$(dirname "$(readlink -f "$0")")"; . ./.env
OUT="${KOUP_BACKUPS:-$(dirname "$KOUP_DATA")/backups}"; mkdir -p "$OUT"
NAME="koup-$(date -u +%Y%m%d-%H%M%S)${1:+-$1}"; WORK=$(mktemp -d "$OUT/.work-XXXXXX"); trap 'rm -rf "$WORK"' EXIT
# A database that is in use cannot simply be copied, so SQLite makes a complete copy of each one.
python3 - "$KOUP_DATA" "$WORK/databases" <<'PY'
import os, sqlite3, sys
root, out = sys.argv[1:]
for folder, names, files in os.walk(root):
    names[:] = [n for n in names if n not in ("cache", "tools", "node_modules", "tmp", "temp")]
    for name in files:
        path = os.path.join(folder, name)
        if os.path.islink(path) or not os.path.isfile(path): continue
        with open(path, "rb") as file:
            if file.read(16) != b"SQLite format 3\0": continue
        to = os.path.join(out, os.path.relpath(path, root)); os.makedirs(os.path.dirname(to), exist_ok=True)
        source, copy = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30), sqlite3.connect(to)
        source.backup(copy); ok = copy.execute("PRAGMA quick_check").fetchone()[0]; copy.close(); source.close()
        if ok != "ok": sys.exit(f"damaged copy of {path}")
PY
(cd "$WORK/databases" && find . -type f | sed 's|^\./||') > "$WORK/list"
awk '{print "./"$0; print "./"$0"-wal"; print "./"$0"-shm"}' "$WORK/list" > "$WORK/skip"
# Files may change while they are read. That is fine (1), anything worse is not.
tar -C "$KOUP_DATA" -cf "$WORK/all.tar" --exclude='./data/cache' --exclude='./data/tools' --exclude='*.sock' --exclude='*.lock' -X "$WORK/skip" . || [ $? -eq 1 ]
tar -C "$WORK/databases" -rf "$WORK/all.tar" .
gzip -c "$WORK/all.tar" > "$OUT/$NAME.part"; gzip -t "$OUT/$NAME.part"; mv "$OUT/$NAME.part" "$OUT/$NAME.tar.gz"
# The last 14 of the nights stay, and the last 14 from before a new version. Many new versions in one day so never push out the nights.
find "$OUT" -maxdepth 1 -name 'koup-*.tar.gz' ! -name '*-before-update.tar.gz' | sort -r | tail -n +15 | xargs -r rm -f
find "$OUT" -maxdepth 1 -name 'koup-*-before-update.tar.gz' | sort -r | tail -n +15 | xargs -r rm -f
echo "$OUT/$NAME.tar.gz"
