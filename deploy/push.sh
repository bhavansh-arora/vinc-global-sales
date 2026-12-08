#!/usr/bin/env bash
# Deploy from your computer to your server over SSH. Run it from the project folder:
#
#   ./deploy/push.sh user@your-server [--domain sales.vinc-global.com] [--email you@vinc-global.com]
#
# It copies the project (without node_modules, data or .env) to a temporary folder on the
# server and runs deploy/install.sh there with sudo. Run it again to deploy a new version.
# Needs ssh and tar, which macOS, Linux and Git Bash on Windows all have.
set -euo pipefail

TARGET="${1:-}"
if [ -z "$TARGET" ] || [[ "$TARGET" == -* ]]; then
  sed -n '2,8p' "$0"; exit 2
fi
shift

cd "$(dirname "${BASH_SOURCE[0]}")/.."
[ -f server.js ] || { echo "Run this from the project folder." >&2; exit 1; }

REMOTE="/tmp/vinc-sales-release"
ARGS=""
for a in "$@"; do ARGS+=" $(printf '%q' "$a")"; done

echo "==> Copying the project to $TARGET"
COPYFILE_DISABLE=1 tar --exclude=./node_modules --exclude=./data --exclude=./.git --exclude=./.env --exclude=./backups -czf - . \
  | ssh "$TARGET" "rm -rf $REMOTE && mkdir -p $REMOTE && tar -xzf - -C $REMOTE 2>/dev/null"

echo "==> Installing on $TARGET (you may be asked for your sudo password)"
ssh -t "$TARGET" "if [ \"\$(id -u)\" = 0 ]; then bash $REMOTE/deploy/install.sh$ARGS; else sudo bash $REMOTE/deploy/install.sh$ARGS; fi; status=\$?; rm -rf $REMOTE; exit \$status"
