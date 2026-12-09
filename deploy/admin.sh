#!/usr/bin/env bash
# Create an admin, or reset an admin's password, on a server set up by deploy/install.sh.
# The password is typed at the prompt and never appears on the command line.
#   sudo bash deploy/admin.sh --id admin                       # the only admin logs in as "admin"
#   sudo bash deploy/admin.sh --email you@vinc-global.com      # reset that admin's password
#   sudo bash deploy/admin.sh --email new@vinc-global.com --name "New Admin" --id ops
#   sudo bash deploy/admin.sh --list                            # who the admins are and how they log in
#   sudo bash deploy/admin.sh --check                           # test a login and password
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/vinc-sales}"
APP_USER="vinc-sales"
[ "$(id -u)" = 0 ] || { echo "Run this as root: sudo bash deploy/admin.sh $*" >&2; exit 1; }
[ -f "$APP_DIR/.env" ] && [ -x "$APP_DIR/runtime/bin/node" ] || { echo "No install found in $APP_DIR. Run deploy/install.sh first." >&2; exit 1; }
[ $# -gt 0 ] || { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
cd "$APP_DIR/app"
set -a; . "$APP_DIR/.env"; set +a
exec runuser -u "$APP_USER" -- env HOME="$APP_DIR/.home" PATH="$APP_DIR/runtime/bin:/usr/bin:/bin" \
  "$APP_DIR/runtime/bin/node" scripts/create-admin.js "$@" </dev/tty
