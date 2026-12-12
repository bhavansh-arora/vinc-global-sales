#!/usr/bin/env bash
# Set up the mailbox partners send school emails from (SMTP), and the copy filed in its Sent folder (IMAP),
# on a server set up by deploy/install.sh. The password is typed at a hidden prompt and kept only in
# /opt/vinc-sales/.env (readable by root only); it never appears on the command line or in the repo.
#   sudo bash deploy/mail.sh                        # defaults: info@vinc-global.com via one.com
#   sudo bash deploy/mail.sh --test you@example.com # also send a test email afterwards
#   sudo bash deploy/mail.sh --check                # only check the saved settings
set -euo pipefail
APP_DIR="${APP_DIR:-/opt/vinc-sales}"
APP_USER="vinc-sales"
SERVICE="vinc-sales"
ENV_FILE="$APP_DIR/.env"
[ "$(id -u)" = 0 ] || { echo "Run this as root: sudo bash deploy/mail.sh $*" >&2; exit 1; }
[ -f "$ENV_FILE" ] && [ -x "$APP_DIR/runtime/bin/node" ] || { echo "No install found in $APP_DIR. Run deploy/install.sh first." >&2; exit 1; }

TEST_TO=""; CHECK_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --test) TEST_TO="${2:-}"; shift 2 ;;
    --check) CHECK_ONLY=1; shift ;;
    *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
  esac
done

current() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 | sed "s/^'\(.*\)'$/\1/"; }
check() {
  echo "Checking the mailbox…"
  (cd "$APP_DIR/app" && set -a && . "$ENV_FILE" && set +a && runuser -u "$APP_USER" -- env HOME="$APP_DIR/.home" PATH="$APP_DIR/runtime/bin:/usr/bin:/bin" \
    "$APP_DIR/runtime/bin/node" scripts/mail-check.js ${TEST_TO:+--send "$TEST_TO"})
}
if [ "$CHECK_ONLY" = 1 ]; then check; exit $?; fi

ask() { local prompt="$1" def="$2" v; read -rp "    $prompt [$def]: " v </dev/tty || true; echo "${v:-$def}"; }
echo "Mailbox for emails to schools (press Enter to keep the value in brackets)."
def() { local v; v="$(current "$1")"; echo "${v:-$2}"; }
SMTP_HOST="$(ask 'Outgoing (SMTP) server' "$(def SMTP_HOST send.one.com)")"
SMTP_PORT="$(ask 'SMTP port' "$(def SMTP_PORT 587)")"
SMTP_USER="$(ask 'Mailbox (login and From address)' "$(def SMTP_USER info@vinc-global.com)")"
IMAP_HOST="$(ask 'Incoming (IMAP) server, for the Sent copy' "$(def IMAP_HOST imap.one.com)")"
case "$SMTP_PORT" in ''|*[!0-9]*) echo "The port must be a number." >&2; exit 1 ;; esac

# Drain anything pasted ahead of the prompt, then read the password without echo.
while read -r -t 0.3 -n 4096 _ </dev/tty; do :; done 2>/dev/null || true
read -rsp "    Password for $SMTP_USER: " SMTP_PASS </dev/tty; echo
[ -n "$SMTP_PASS" ] || { echo "No password typed; nothing changed." >&2; exit 1; }
case "$SMTP_PASS" in *"'"*|*$'\n'*) echo "Passwords with a single quote (') can't be stored in the settings file. Change the mailbox password and try again." >&2; exit 1 ;; esac

TMP="$(mktemp "$APP_DIR/.env.XXXXXX")"
grep -v -E '^(SMTP_HOST|SMTP_PORT|SMTP_USER|SMTP_PASS|IMAP_HOST|IMAP_PORT|MAIL_FROM_NAME|MAIL_TRANSPORT)=' "$ENV_FILE" | sed -e '/^# Mailbox for emails to schools/d' > "$TMP"
{
  echo "# Mailbox for emails to schools (deploy/mail.sh)"
  echo "SMTP_HOST=$SMTP_HOST"
  echo "SMTP_PORT=$SMTP_PORT"
  echo "SMTP_USER=$SMTP_USER"
  echo "SMTP_PASS='$SMTP_PASS'"
  echo "IMAP_HOST=$IMAP_HOST"
  echo "IMAP_PORT=993"
  echo "MAIL_FROM_NAME=VINC Global"
} >> "$TMP"
chmod 600 "$TMP"; chown root:root "$TMP"; mv "$TMP" "$ENV_FILE"
unset SMTP_PASS
echo "Saved in $ENV_FILE."

check || { echo "The settings are saved, but the login didn't work. Check the password and run this again." >&2; }
systemctl restart "$SERVICE"
echo "Restarted $SERVICE. Admin → Settings shows the email status and has a test button."
