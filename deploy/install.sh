#!/usr/bin/env bash
# Install or update the VINC Sales Partner Portal on a Linux server that also hosts other sites.
#
#   sudo bash deploy/install.sh [--domain sales.vinc-global.com] [--email you@vinc-global.com] [--port 3100]
#
# Run it from an unpacked copy of the project (deploy/push.sh does that for you). It only adds
# its own things and leaves other sites alone:
#   - a system user "vinc-sales" and the folder /opt/vinc-sales (code, data, its own Node.js)
#   - one systemd service, vinc-sales, listening on 127.0.0.1 only (or on the Docker bridge when Caddy runs in Docker), on a free port
#   - one site for the domain in nginx, Caddy or Apache, checked before reloading and removed
#     again if the check fails, plus an HTTPS certificate through certbot where it is installed
#   - a nightly database backup in /etc/cron.d/vinc-sales
# Running it again deploys the new code, keeps the data and settings, and rolls back if the
# new version does not start.
set -euo pipefail

DOMAIN="sales.vinc-global.com"
EMAIL=""
PORT=""
APP_DIR="/opt/vinc-sales"
APP_USER="vinc-sales"
SERVICE="vinc-sales"
MARK="# Managed by the VINC Sales Partner Portal installer (deploy/install.sh)."

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --dir) APP_DIR="$2"; shift 2 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$APP_DIR/.env"
NODE="$APP_DIR/runtime/bin/node"
NPM="$APP_DIR/runtime/bin/npm"
TTY=0; [ -t 0 ] && [ -t 1 ] && TTY=1

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '\033[33m !  %s\033[0m\n' "$*"; }
die()  { printf '\033[31m x  %s\033[0m\n' "$*" >&2; exit 1; }
as_app() { runuser -u "$APP_USER" -- env HOME="$APP_DIR/.home" PATH="$APP_DIR/runtime/bin:/usr/bin:/bin" "$@"; }
# Run a command as the app user, in the app folder, with the app's settings loaded.
in_app() {
  # shellcheck source=/dev/null
  (cd "$APP_DIR/app" && set -a && . "$ENV_FILE" && set +a && as_app "$@")
}

[ "$(id -u)" = 0 ] || die "Run this as root: sudo bash deploy/install.sh"
[ -f "$SRC/server.js" ] && [ -f "$SRC/package-lock.json" ] || die "Run this from the project folder (server.js not found next to deploy/)."
command -v systemctl >/dev/null && [ -d /run/systemd/system ] || die "This server does not use systemd; set the app up by hand (see README)."
[[ "$DOMAIN" =~ ^[a-z0-9.-]+$ ]] || die "That domain doesn't look right: $DOMAIN"
for c in curl tar sha256sum runuser ss; do command -v "$c" >/dev/null || die "Missing the '$c' command."; done

# ---------------------------------------------------------------------------------------------
say "Checking for hosting panels"
for p in /usr/local/cpanel /usr/local/psa /home/clp /usr/local/hestia /usr/local/vesta /www/server/panel /usr/local/CyberCP; do
  if [ -d "$p" ]; then
    PANEL="$p"
    warn "A hosting control panel is installed ($p). The app will be set up, but add the website"
    warn "for $DOMAIN in the panel yourself, as a reverse proxy to the address printed at the end."
    break
  fi
done
info "${PANEL:-No control panel found.}"

# ---------------------------------------------------------------------------------------------
say "System user and folders"
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$APP_DIR" --no-create-home --shell /usr/sbin/nologin "$APP_USER"
  info "Created user $APP_USER"
fi
mkdir -p "$APP_DIR/data" "$APP_DIR/runtime" "$APP_DIR/.home"
chown root:root "$APP_DIR"; chmod 755 "$APP_DIR"
chown "$APP_USER:$APP_USER" "$APP_DIR/data" "$APP_DIR/.home"   # .home holds npm's cache while installing
chmod 750 "$APP_DIR/data"
info "$APP_DIR"

# ---------------------------------------------------------------------------------------------
say "Node.js (a private copy, so other sites' Node versions are never touched)"
if [ -x "$NODE" ] && "$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  info "Using $("$NODE" -v) in $APP_DIR/runtime"
else
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) die "Unsupported CPU: $(uname -m)" ;; esac
  BASE="https://nodejs.org/dist/latest-v22.x"
  SUMS="$(curl -fsSL "$BASE/SHASUMS256.txt")"
  FILE="$(printf '%s\n' "$SUMS" | awk -v a="linux-$ARCH.tar.gz" '$2 ~ a"$" {print $2; exit}')"
  [ -n "$FILE" ] || die "Could not find a Node.js 22 download for linux-$ARCH."
  TMP="$(mktemp -d)"
  curl -fsSL -o "$TMP/$FILE" "$BASE/$FILE"
  (cd "$TMP" && printf '%s\n' "$SUMS" | grep " $FILE\$" | sha256sum -c --quiet -) || die "The Node.js download failed its checksum."
  rm -rf "$APP_DIR/runtime"; mkdir -p "$APP_DIR/runtime"
  tar -xzf "$TMP/$FILE" -C "$APP_DIR/runtime" --strip-components=1
  rm -rf "$TMP"
  info "Installed $("$NODE" -v) in $APP_DIR/runtime"
fi

# ---------------------------------------------------------------------------------------------
say "Settings ($ENV_FILE)"
port_used() { [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]; }
if [ -f "$ENV_FILE" ]; then
  PORT="$(sed -n 's/^PORT=//p' "$ENV_FILE" | tail -1)"
  info "Keeping the existing settings (port $PORT)."
else
  if [ -z "$PORT" ]; then
    for p in $(seq 3100 3199); do port_used "$p" || { PORT="$p"; break; }; done
    [ -n "$PORT" ] || die "No free port between 3100 and 3199; pass one with --port."
  elif port_used "$PORT"; then
    die "Port $PORT is already in use by something else."
  fi
  umask 077
  cat > "$ENV_FILE" <<EOF
$MARK
NODE_ENV=production
HOST=127.0.0.1
PORT=$PORT
TRUST_PROXY=1
PUBLIC_URL=https://$DOMAIN
DATA_DIR=$APP_DIR/data
SESSION_DAYS=14
# Encrypts PAN and bank account numbers. Keep a copy somewhere safe: without it they cannot be read.
DATA_KEY=$("$NODE" -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
EOF
  umask 022
  chmod 600 "$ENV_FILE"; chown root:root "$ENV_FILE"
  NEW_KEY=1
  info "Created, with port $PORT and a new encryption key."
fi
APP_HOST="$(sed -n 's/^HOST=//p' "$ENV_FILE" | tail -1)"; APP_HOST="${APP_HOST:-127.0.0.1}"
CHECK_HOST="$APP_HOST"; [ "$APP_HOST" = "0.0.0.0" ] && CHECK_HOST=127.0.0.1

# ---------------------------------------------------------------------------------------------
say "Installing the new version"
STAGE="$APP_DIR/app.new"
rm -rf "$STAGE"; mkdir -p "$STAGE"
tar -C "$SRC" --exclude=./node_modules --exclude=./data --exclude=./.git --exclude=./.env -cf - . | tar -C "$STAGE" -xf -
chown -R "$APP_USER:$APP_USER" "$STAGE"
(cd "$STAGE" && as_app "$NPM" ci --omit=dev --no-audit --no-fund --loglevel=error) \
  || die "Installing dependencies failed. If better-sqlite3 could not be built, install build tools (Debian/Ubuntu: apt install -y build-essential python3) and run this again."
chown -R root:root "$STAGE"; chmod -R go-w "$STAGE"
info "Dependencies installed."

UNIT="/etc/systemd/system/$SERVICE.service"
cat > "$UNIT" <<EOF
$MARK
[Unit]
Description=VINC Sales Partner Portal ($DOMAIN)
# After Docker, in case the app listens on the Docker bridge for a Caddy container.
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR/app
EnvironmentFile=$ENV_FILE
ExecStart=$NODE server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true
ReadWritePaths=$APP_DIR/data

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload

healthy() {
  for _ in $(seq 1 20); do
    "$NODE" -e "fetch('http://$CHECK_HOST:$PORT/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" && return 0
    sleep 1
  done
  return 1
}

[ -d "$APP_DIR/app" ] && { rm -rf "$APP_DIR/app.old"; mv "$APP_DIR/app" "$APP_DIR/app.old"; }
mv "$STAGE" "$APP_DIR/app"
systemctl enable --quiet "$SERVICE"
systemctl restart "$SERVICE"
if healthy; then
  info "Running on $APP_HOST:$PORT"
else
  journalctl -u "$SERVICE" -n 30 --no-pager || true
  if [ -d "$APP_DIR/app.old" ]; then
    warn "The new version did not start. Going back to the previous one."
    rm -rf "$APP_DIR/app.failed"; mv "$APP_DIR/app" "$APP_DIR/app.failed"; mv "$APP_DIR/app.old" "$APP_DIR/app"
    systemctl restart "$SERVICE"
    healthy && die "Rolled back; the previous version is running. The failed one is in $APP_DIR/app.failed." \
            || die "Rolled back, but the previous version did not start either. Check: journalctl -u $SERVICE"
  fi
  die "The app did not start. Check: journalctl -u $SERVICE"
fi

# ---------------------------------------------------------------------------------------------
say "Nightly backup"
cat > /etc/cron.d/vinc-sales <<EOF
$MARK
# Copies the database to $APP_DIR/data/backups at 02:23 and keeps 14 days.
# Copy data/ (database backups and uploads) and the DATA_KEY off this server too.
SHELL=/bin/bash
23 2 * * * root set -a; . $ENV_FILE; set +a; cd $APP_DIR/app && runuser -u $APP_USER -- $NODE scripts/backup.js >/dev/null && find $APP_DIR/data/backups -name 'vinc-sales-*.db' -mtime +14 -delete
EOF
chmod 644 /etc/cron.d/vinc-sales
info "/etc/cron.d/vinc-sales"

# ---------------------------------------------------------------------------------------------
say "Website for $DOMAIN"
WEB="none"
if [ -n "${PANEL:-}" ]; then WEB="panel"
elif systemctl is-active --quiet nginx; then WEB="nginx"
elif systemctl is-active --quiet caddy; then WEB="caddy"
elif systemctl is-active --quiet apache2; then WEB="apache2"
elif systemctl is-active --quiet httpd; then WEB="httpd"
fi
CADDY_CT=""
if [ "$WEB" = none ] && command -v docker >/dev/null && docker ps >/dev/null 2>&1; then
  CADDY_CT="$(docker ps --format '{{.Names}} {{.Image}} {{.Ports}}' | awk '$2 ~ /caddy/ && /:(80|443)->/ {print $1; exit}')"
  [ -n "$CADDY_CT" ] && WEB="docker-caddy"
fi
info "Web server: $WEB${CADDY_CT:+ (container $CADDY_CT)}"

dns_ok() { getent ahosts "$DOMAIN" >/dev/null 2>&1; }
CERT_DONE=0
get_cert() { # $1 = certbot plugin (nginx | apache)
  if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ] && grep -q "ssl_certificate\|SSLCertificateFile" "$2" 2>/dev/null; then
    info "HTTPS certificate already in place."; CERT_DONE=1; return
  fi
  if ! command -v certbot >/dev/null; then
    warn "certbot is not installed, so HTTPS is not set up yet. Install it, then run:"
    warn "  certbot --$1 -d $DOMAIN"; return
  fi
  if ! dns_ok; then
    warn "$DOMAIN does not resolve yet. Add a DNS A record pointing to this server, then run:"
    warn "  certbot --$1 -d $DOMAIN --redirect"; return
  fi
  local who=(--register-unsafely-without-email)
  if [ -n "$EMAIL" ]; then who=(-m "$EMAIL");
  elif [ -d /etc/letsencrypt/accounts ] && [ -n "$(ls -A /etc/letsencrypt/accounts 2>/dev/null)" ]; then who=();
  elif [ "$TTY" = 1 ]; then read -rp "    Email for Let's Encrypt expiry notices (Enter to skip): " EMAIL; [ -n "$EMAIL" ] && who=(-m "$EMAIL"); fi
  if certbot "--$1" -d "$DOMAIN" --non-interactive --agree-tos --redirect ${who[@]+"${who[@]}"}; then
    CERT_DONE=1; info "HTTPS certificate issued."
  else
    warn "certbot could not get a certificate. Check DNS for $DOMAIN, then run: certbot --$1 -d $DOMAIN --redirect"
  fi
}

case "$WEB" in
  nginx)
    if [ -d /etc/nginx/sites-available ] && grep -rqs "sites-enabled" /etc/nginx/nginx.conf; then
      CONF="/etc/nginx/sites-available/$DOMAIN"; LINK="/etc/nginx/sites-enabled/$DOMAIN"
    else
      CONF="/etc/nginx/conf.d/$DOMAIN.conf"; LINK=""
    fi
    if [ -f "$CONF" ] && ! grep -qF "$MARK" "$CONF"; then
      warn "$CONF already exists and was not written by this installer, so it is left as it is."
      warn "Make it proxy to http://127.0.0.1:$PORT."
    elif [ -f "$CONF" ]; then
      sed -i -E "s#proxy_pass http://127\.0\.0\.1:[0-9]+;#proxy_pass http://127.0.0.1:$PORT;#" "$CONF"
      nginx -t -q && systemctl reload nginx
      info "Site already configured: $CONF"
    elif nginx -T 2>/dev/null | grep -Eq "server_name[^;]*[[:space:]]$DOMAIN([[:space:];]|$)"; then
      warn "Another nginx site already answers for $DOMAIN. Point it at http://127.0.0.1:$PORT."
    else
      # Listen on IPv6 only if other sites already do (a commented-out line doesn't count).
      V6=""; nginx -T 2>/dev/null | grep -Eq "^[[:space:]]*listen[[:space:]]+\[::\]:80" && V6="    listen [::]:80;"
      cat > "$CONF" <<EOF
$MARK
server {
    listen 80;
$V6
    server_name $DOMAIN;
    client_max_body_size 210m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
EOF
      [ -n "$LINK" ] && ln -sf "$CONF" "$LINK"
      if nginx -t -q 2>/dev/null; then
        systemctl reload nginx
        info "Added $CONF"
      else
        nginx -t || true
        rm -f "$CONF"; [ -n "$LINK" ] && rm -f "$LINK"
        die "nginx rejected the new site, so it was removed again and nothing was reloaded."
      fi
    fi
    [ -f "$CONF" ] && grep -qF "$MARK" "$CONF" && get_cert nginx "$CONF"
    ;;
  caddy)
    CF="/etc/caddy/Caddyfile"
    if grep -Eq "(^|[[:space:],])$DOMAIN([[:space:],{]|$)" "$CF"; then
      if grep -qF "$MARK" "$CF"; then
        sed -i -E "/^${DOMAIN//./\\.} \\{/,/^\\}/ s#reverse_proxy 127\.0\.0\.1:[0-9]+#reverse_proxy 127.0.0.1:$PORT#" "$CF"
        caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1 && systemctl reload caddy
        info "Site already configured in $CF"
      else
        warn "$CF already has a site for $DOMAIN. Point it at 127.0.0.1:$PORT."
      fi
    else
      cp "$CF" "$CF.before-vinc-sales"
      cat >> "$CF" <<EOF

$MARK
$DOMAIN {
	encode zstd gzip
	request_body {
		max_size 210MB
	}
	reverse_proxy 127.0.0.1:$PORT
}
EOF
      if caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1; then
        systemctl reload caddy; CERT_DONE=1
        info "Added $DOMAIN to $CF. Caddy gets the HTTPS certificate by itself once DNS points here."
      else
        mv "$CF.before-vinc-sales" "$CF"
        die "Caddy rejected the new site, so $CF was restored and nothing was reloaded."
      fi
    fi
    ;;
  docker-caddy)
    # Inside a container 127.0.0.1 is the container itself, so the app listens on the Docker
    # bridge address instead (reachable from this server and its containers, not from outside)
    # and the site goes into the Caddyfile the container reads.
    BRIDGE_IP="$(ip -4 -o addr show dev docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1)"
    [ -n "$BRIDGE_IP" ] || BRIDGE_IP="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}' "$CADDY_CT" | awk '{print $1}')"
    # The config file inside the container: --config from its command, else the image's default.
    CCF="$(docker inspect -f '{{range .Config.Entrypoint}}{{.}} {{end}}{{range .Config.Cmd}}{{.}} {{end}}' "$CADDY_CT" \
      | awk '{for (i = 1; i <= NF; i++) { if ($i == "--config") { print $(i+1); exit } if ($i ~ /^--config=/) { sub(/^--config=/, "", $i); print $i; exit } } }')"
    CCF="${CCF:-/etc/caddy/Caddyfile}"
    # The same file on this server, found through the container's mounts.
    HCF=""
    while IFS='|' read -r src dst; do
      [ -n "$dst" ] || continue
      if [ "$dst" = "$CCF" ]; then HCF="$src"; break; fi
      if [ "${CCF#"$dst"/}" != "$CCF" ]; then HCF="$src/${CCF#"$dst"/}"; fi
    done < <(docker inspect -f '{{range .Mounts}}{{.Source}}|{{.Destination}}{{"\n"}}{{end}}' "$CADDY_CT")

    if [ -z "$BRIDGE_IP" ] || [ -z "$HCF" ] || [ ! -f "$HCF" ] || [[ "$CCF" == *.json ]]; then
      warn "Could not find the Caddyfile that $CADDY_CT uses on this server, so the site was not added."
      warn "Set HOST in $ENV_FILE to the Docker bridge address (ip addr show docker0), restart with"
      warn "systemctl restart $SERVICE, and add a site for $DOMAIN with: reverse_proxy <that address>:$PORT"
    else
      info "Caddyfile: $HCF (in the container: $CCF)"
      if [ "$APP_HOST" != "$BRIDGE_IP" ]; then
        OLD_HOST="$APP_HOST"
        sed -i "s/^HOST=.*/HOST=$BRIDGE_IP/" "$ENV_FILE"
        APP_HOST="$BRIDGE_IP"; CHECK_HOST="$BRIDGE_IP"
        systemctl restart "$SERVICE"
        if ! healthy; then
          sed -i "s/^HOST=.*/HOST=$OLD_HOST/" "$ENV_FILE"; systemctl restart "$SERVICE"
          die "The app did not start on $BRIDGE_IP:$PORT, so it was put back on $OLD_HOST:$PORT."
        fi
        info "The app now listens on $BRIDGE_IP:$PORT, where Caddy's container can reach it."
      fi
      if docker exec "$CADDY_CT" sh -c 'command -v wget' >/dev/null 2>&1; then
        if docker exec "$CADDY_CT" wget -q -O /dev/null -T 5 "http://$BRIDGE_IP:$PORT/healthz" >/dev/null 2>&1; then
          info "Checked: Caddy's container reaches the app."
        else
          warn "Caddy's container cannot reach $BRIDGE_IP:$PORT; a firewall is probably blocking it."
          if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
            warn "  ufw is on. Allow Docker to reach the app with:"
            warn "  ufw allow from 172.16.0.0/12 to $BRIDGE_IP port $PORT proto tcp"
          fi
        fi
      fi

      # Edit with cat > and >> rather than sed -i or mv: a Caddyfile bind-mounted into the
      # container must stay the same file, or the container keeps seeing the old one.
      BK="$APP_DIR/Caddyfile.before-vinc-sales"
      cp "$HCF" "$BK"
      CHANGED=1
      if grep -Eq "(^|[[:space:],])$DOMAIN([[:space:],{]|$)" "$HCF"; then
        if grep -qF "$MARK" "$HCF"; then
          sed -E "/^${DOMAIN//./\\.} \\{/,/^\\}/ s#reverse_proxy [^ ]+:[0-9]+#reverse_proxy $BRIDGE_IP:$PORT#" "$BK" > "$BK.new"
          if cmp -s "$BK" "$BK.new"; then CHANGED=0; else cat "$BK.new" > "$HCF"; fi
          rm -f "$BK.new"
        else
          CHANGED=0
          warn "$HCF already has a site for $DOMAIN that this installer did not write. Point it at $BRIDGE_IP:$PORT."
        fi
      else
        cat >> "$HCF" <<EOF

$MARK
$DOMAIN {
	encode zstd gzip
	request_body {
		max_size 210MB
	}
	reverse_proxy $BRIDGE_IP:$PORT
}
EOF
      fi
      if grep -qF "$MARK" "$HCF" && ! docker exec "$CADDY_CT" grep -qF "$DOMAIN" "$CCF" 2>/dev/null; then
        # The file was replaced on this server after the container started, so the container still
        # reads the old copy. Only a restart of the container mounts the current one.
        CHANGED=0; STALE=1
        warn "$CADDY_CT still sees an older copy of $HCF (the file was replaced after it started)."
        warn "Check what a restart would switch on:  docker exec $CADDY_CT cat $CCF | diff - $HCF"
        warn "If only the $DOMAIN block differs, run:  docker restart $CADDY_CT"
      fi
      if [ "$CHANGED" = 1 ]; then
        if ! OUT="$(docker exec "$CADDY_CT" caddy validate --config "$CCF" --adapter caddyfile 2>&1)"; then
          cat "$BK" > "$HCF"
          printf '%s\n' "$OUT" | tail -n 6 >&2
          die "Caddy rejected the new site, so $HCF was put back as it was. Nothing was reloaded."
        fi
        if ! OUT="$(docker exec "$CADDY_CT" caddy reload --config "$CCF" --adapter caddyfile 2>&1)"; then
          cat "$BK" > "$HCF"
          printf '%s\n' "$OUT" | tail -n 6 >&2
          die "Caddy could not reload, so $HCF was put back as it was. Your other sites are unchanged."
        fi
        info "Added $DOMAIN to $HCF and reloaded Caddy. Your other sites keep running as before."
      elif [ -z "${STALE:-}" ]; then
        info "Site already in $HCF."
      fi
      [ -z "${STALE:-}" ] && CERT_DONE=1
      if ! dns_ok; then
        warn "$DOMAIN does not resolve yet. Add the DNS A record; Caddy gets the HTTPS certificate as soon as it does."
      fi
    fi
    ;;
  apache2|httpd)
    if [ "$WEB" = apache2 ]; then CONF="/etc/apache2/sites-available/$DOMAIN.conf"; else CONF="/etc/httpd/conf.d/$DOMAIN.conf"; fi
    if [ -f "$CONF" ] && ! grep -qF "$MARK" "$CONF"; then
      warn "$CONF already exists and was not written by this installer. Make it proxy to http://127.0.0.1:$PORT/."
    elif [ -f "$CONF" ]; then
      for f in "$CONF" "${CONF%.conf}-le-ssl.conf"; do [ -f "$f" ] && sed -i -E "s#http://127\.0\.0\.1:[0-9]+/#http://127.0.0.1:$PORT/#g" "$f"; done
      apachectl -t >/dev/null 2>&1 && systemctl reload "$WEB"
      info "Site already configured: $CONF"
    else
      [ "$WEB" = apache2 ] && a2enmod -q proxy proxy_http headers >/dev/null
      if command -v getenforce >/dev/null && [ "$(getenforce)" = Enforcing ] && ! getsebool httpd_can_network_connect 2>/dev/null | grep -q "on$"; then
        warn "SELinux blocks Apache from reaching the app. Allow it with: setsebool -P httpd_can_network_connect 1"
      fi
      cat > "$CONF" <<EOF
$MARK
<VirtualHost *:80>
    ServerName $DOMAIN
    ProxyPreserveHost On
    ProxyPass / http://127.0.0.1:$PORT/
    ProxyPassReverse / http://127.0.0.1:$PORT/
    RequestHeader set X-Forwarded-Proto "expr=%{REQUEST_SCHEME}"
    LimitRequestBody 220200960
</VirtualHost>
EOF
      [ "$WEB" = apache2 ] && a2ensite -q "$DOMAIN" >/dev/null
      if apachectl -t >/dev/null 2>&1; then
        systemctl reload "$WEB"; info "Added $CONF"
      else
        apachectl -t || true
        [ "$WEB" = apache2 ] && a2dissite -q "$DOMAIN" >/dev/null
        rm -f "$CONF"
        die "Apache rejected the new site, so it was removed again and nothing was reloaded."
      fi
    fi
    [ -f "$CONF" ] && grep -qF "$MARK" "$CONF" && get_cert apache "$CONF"
    ;;
  panel) ;;
  *)
    warn "No running nginx, Caddy or Apache was found."
    LISTENERS="$(ss -Hltnp '( sport = :80 or sport = :443 )' 2>/dev/null | awk '{print $4, $6}' | sort -u)"
    if [ -n "$LISTENERS" ]; then
      info "Ports 80 and 443 are served by:"
      printf '      %s\n' "$LISTENERS"
    else
      warn "Nothing is listening on ports 80 or 443."
    fi
    if command -v docker >/dev/null && docker ps >/dev/null 2>&1; then
      CONTAINERS="$(docker ps --format '{{.Names}} ({{.Image}}) {{.Ports}}' | grep -E ':(80|443)->' || true)"
      [ -n "$CONTAINERS" ] && { info "Docker containers on ports 80 and 443:"; printf '      %s\n' "$CONTAINERS"; }
    fi
    warn "Point $DOMAIN at http://$APP_HOST:$PORT in whatever serves your other sites."
    ;;
esac

# ---------------------------------------------------------------------------------------------
say "Admin account"
ADMINS="$(in_app "$NODE" -e \
  "console.log(require('./src/db').prepare(\"SELECT COUNT(*) c FROM users WHERE role = 'admin'\").get().c)")"
if [ "$ADMINS" != "0" ]; then
  info "$ADMINS admin account(s) exist."
elif [ "$TTY" = 1 ]; then
  # Drop anything typed while the install ran (an Enter pressed while waiting), so it isn't
  # taken as the answer.
  while read -r -t 0.3 -n 4096 _ </dev/tty; do :; done 2>/dev/null || true
  AEMAIL=""
  for _ in 1 2 3; do
    read -rp "    Email for the first admin: " AEMAIL </dev/tty || true
    [[ "$AEMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] && break
    warn "Please enter an email address, like name@vinc-global.com."; AEMAIL=""
  done
  if [ -n "$AEMAIL" ]; then
    read -rp "    Name: " ANAME </dev/tty || true
    in_app "$NODE" scripts/create-admin.js --email "$AEMAIL" --name "${ANAME:-VINC Admin}" </dev/tty \
      || warn "No admin created. Run this installer again to try once more."
  else
    warn "No admin created. Run this installer again to try once more."
  fi
else
  warn "No admin yet. Run this installer again from a terminal to create one."
fi

# ---------------------------------------------------------------------------------------------
rm -rf "$APP_DIR/app.old" "$APP_DIR/app.failed"
SCHEME="http"; [ "$CERT_DONE" = 1 ] && SCHEME="https"
say "Done"
info "Site:      $SCHEME://$DOMAIN"
info "App:       $APP_HOST:$PORT (service $SERVICE; logs: journalctl -u $SERVICE -f)"
info "Data:      $APP_DIR/data (back it up off this server with the key below)"
info "Settings:  $ENV_FILE"
if [ "${NEW_KEY:-0}" = 1 ]; then
  warn "A new encryption key was created in $ENV_FILE (DATA_KEY)."
  warn "Copy it into your password manager now. Without it, stored PAN and bank numbers cannot be read."
fi
