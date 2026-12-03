#!/usr/bin/env bash
# One-command install of the HMIS Coaching and Mentorship Tool on Ubuntu 22.04 / 24.04,
# with automatic HTTPS (Caddy + Let's Encrypt).
#
#   sudo bash deploy/install.sh --domain hmis-mentor.example.org --email you@example.org [--demo]
#
# Run it from the unzipped project folder. Before running, point the domain's DNS A record
# at this server's public IP and open ports 80 and 443. Without a domain, use
# <ip-with-dashes>.sslip.io (for example 203-0-113-10.sslip.io) for a pilot.
# Re-running the script upgrades the app and keeps the database.
set -euo pipefail

DOMAIN=""; EMAIL=""; DEMO=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="$2"; shift 2;;
    --email) EMAIL="$2"; shift 2;;
    --demo) DEMO=1; shift;;
    *) echo "Unknown option $1"; exit 1;;
  esac
done
[[ $EUID -eq 0 ]] || { echo "Run with sudo."; exit 1; }
[[ -n "$DOMAIN" ]] || { echo "Give --domain (e.g. --domain hmis-mentor.example.org)"; exit 1; }
[[ -n "$EMAIL" ]] || { echo "Give --email (used by Let's Encrypt for certificate notices)"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
[[ -f "$SRC/server/server.js" ]] || { echo "Run this from inside the unzipped hmis-mentorship folder."; exit 1; }
APP=/opt/hmis-mentorship
DATA=/var/lib/hmis-mentorship
BACKUPS=/var/backups/hmis-mentorship

echo "==> Checking DNS for $DOMAIN"
PUBIP="$(curl -fsS https://api.ipify.org || true)"
DNSIP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
if [[ -n "$PUBIP" && "$DNSIP" != "$PUBIP" ]]; then
  echo "WARNING: $DOMAIN resolves to '${DNSIP:-nothing}', but this server's public IP is $PUBIP."
  echo "HTTPS certificates will fail until the DNS A record points here. Continue anyway? [y/N]"
  read -r ans; [[ "$ans" == "y" ]] || exit 1
fi

echo "==> Installing Node.js 22, Caddy and SQLite"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg debian-keyring debian-archive-keyring apt-transport-https sqlite3 rsync
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".").map(Number).reduce((a,v,i)=>a+v*[1e6,1e3,1][i],0)')" -lt 22013000 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "==> Installing the app to $APP"
id hmis >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin hmis
mkdir -p "$APP" "$DATA" "$BACKUPS"
rsync -a --delete --exclude data --exclude '*.zip' --exclude .git "$SRC/" "$APP/"
chown -R root:root "$APP"; chown -R hmis:hmis "$DATA"; chmod 750 "$DATA"

cat > /etc/hmis-mentorship.env <<ENV
PORT=8080
DB_FILE=$DATA/hmis.db
DHIS2_MODE=$([[ $DEMO -eq 1 ]] && echo mock || echo off)
ENV
chmod 640 /etc/hmis-mentorship.env; chgrp hmis /etc/hmis-mentorship.env

cat > /etc/systemd/system/hmis-mentorship.service <<UNIT
[Unit]
Description=HMIS Coaching and Mentorship Tool
After=network.target

[Service]
User=hmis
WorkingDirectory=$APP
EnvironmentFile=/etc/hmis-mentorship.env
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/server.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/caddy/Caddyfile <<CADDY
{
  email $EMAIL
}
$DOMAIN {
  encode gzip
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Frame-Options "SAMEORIGIN"
    Referrer-Policy "same-origin"
    -Server
  }
  reverse_proxy 127.0.0.1:8080
}
CADDY

cat > /etc/cron.daily/hmis-mentorship-backup <<CRON
#!/bin/sh
sqlite3 $DATA/hmis.db ".backup '$BACKUPS/hmis-\$(date +%F).db'"
find $BACKUPS -name 'hmis-*.db' -mtime +30 -delete
CRON
chmod 755 /etc/cron.daily/hmis-mentorship-backup

if command -v ufw >/dev/null && ufw status | grep -q active; then ufw allow 80/tcp; ufw allow 443/tcp; fi

# The app shell is cached on phones; bump the cache name on every install so devices pick up the new version.
sed -i "s/const CACHE = 'hmis-cm-shell-[^']*'/const CACHE = 'hmis-cm-shell-$(date +%Y%m%d%H%M%S)'/" "$APP/public/sw.js"

echo "==> Starting services"
systemctl daemon-reload
systemctl enable --now hmis-mentorship
systemctl restart hmis-mentorship
systemctl reload caddy || systemctl restart caddy
sleep 2
curl -fsS http://127.0.0.1:8080/api/health >/dev/null && echo "App is running." || { echo "App did not start: journalctl -u hmis-mentorship -n 50"; exit 1; }

ADMIN="sudo -u hmis env DB_FILE=$DATA/hmis.db node --disable-warning=ExperimentalWarning $APP/server/admin.js"
if [[ $DEMO -eq 1 ]]; then
  sudo -u hmis env DB_FILE="$DATA/hmis.db" node --disable-warning=ExperimentalWarning "$APP/server/seed.js"
  echo "Demo data loaded (all accounts use password demo1234). Do not use demo mode for real visits."
elif ! $ADMIN list-users | grep -q national_admin; then
  echo "==> Creating the first DPPI administrator account"
  $ADMIN add-user --username admin --name "DPPI HMIS Administrator" --role national_admin --level National
fi
if [[ $DEMO -eq 0 && -f "$APP/deploy/facilities-dhis2.csv" && "$($ADMIN list-facilities | wc -l)" -eq 0 ]]; then
  echo "==> Loading the facility list from DHIS2 (deploy/facilities-dhis2.csv)"
  $ADMIN import-facilities "$APP/deploy/facilities-dhis2.csv"
fi

echo
echo "Done. Open https://$DOMAIN"
echo "Admin tool: $ADMIN <command>   (add-user, import-facilities, list-users, set-password, disable-user)"
echo "Logs: journalctl -u hmis-mentorship -f      Backups: $BACKUPS (daily, kept 30 days)"
