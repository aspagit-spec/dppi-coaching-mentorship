# Deployment

## Requirements

- A Linux server (for example, Ubuntu 24.04, 2 vCPU, 2 GB RAM) with **Node.js 22.13 or later**. The app has no npm dependencies.
- HTTPS. Browsers only allow the offline service worker, GPS and installing the app on a secure origin, so put the app behind a reverse proxy (nginx or Caddy) with a certificate, for example `hmis-mentor.example.gov.sl`.
- For development only: Python 3 with `openpyxl` and LibreOffice to regenerate the template and parity fixtures, and Playwright with Chromium for `npm run demo`.

## Install

```bash
sudo useradd --system --create-home hmis
```

```bash
sudo -u hmis git clone <repository-url> /opt/hmis-mentorship
```

```bash
cd /opt/hmis-mentorship && sudo -u hmis npm test
```

Load facilities from the MFL into the `facilities` table, and create real user accounts in place of the demo seed. `server/seed.js` shows the format: run it once against an empty database, then adapt the `FACILITIES` and `USERS` arrays or write an import. **Do not run the demo seed in production.**

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | HTTP port (behind the proxy) |
| `DB_FILE` | `data/hmis.db` | SQLite database file |
| `DHIS2_MODE` | `off` | `off`, `mock` or `live` (see DHIS2-INTEGRATION.md) |
| `DHIS2_URL`, `DHIS2_TOKEN`, `DHIS2_REPORTING_DATASET` | — | Live read-only DHIS2 access |

## systemd service

```ini
# /etc/systemd/system/hmis-mentorship.service
[Unit]
Description=HMIS Coaching and Mentorship Tool
After=network.target

[Service]
User=hmis
WorkingDirectory=/opt/hmis-mentorship
Environment=PORT=8080
Environment=DB_FILE=/var/lib/hmis-mentorship/hmis.db
Environment=DHIS2_MODE=off
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo mkdir -p /var/lib/hmis-mentorship && sudo chown hmis /var/lib/hmis-mentorship
```

```bash
sudo systemctl enable --now hmis-mentorship
```

## nginx

```nginx
server {
  listen 443 ssl http2;
  server_name hmis-mentor.example.gov.sl;
  ssl_certificate     /etc/letsencrypt/live/hmis-mentor.example.gov.sl/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/hmis-mentor.example.gov.sl/privkey.pem;
  client_max_body_size 16m;   # visits with signature images
  location / { proxy_pass http://127.0.0.1:8080; proxy_set_header Host $host; }
}
```

## Backups

SQLite runs in WAL mode. Take a consistent online backup daily and copy it off the server:

```bash
sqlite3 /var/lib/hmis-mentorship/hmis.db ".backup '/var/backups/hmis-$(date +%F).db'"
```

## Upgrades

1. `git pull`, then `npm test`.
2. `sudo systemctl restart hmis-mentorship`.
3. When files under `public/` or `shared/` change, increase `CACHE` in `public/sw.js` (for example, `hmis-cm-shell-v2`) so devices pick up the new app shell. Devices update in the background the next time they open the app online, and unsynced drafts in IndexedDB are not affected.

New template versions are added as files and activated in the app. See CONFIGURATION.md.

## Before production (not covered by the prototype)

- User administration screens. Accounts are created by script for now. Single sign-on with the MoHS identity provider could replace passwords.
- Password reset and account lock-out after repeated failed sign-ins. Failed sign-ins are already logged.
- An MFL import job and periodic refresh.
- A penetration test, and a data-protection review of staff contact data.
