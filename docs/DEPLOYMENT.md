# Deployment

## What you need

- An **Ubuntu 22.04 or 24.04 server** with a public IP address (2 vCPU, 2 GB RAM and 20 GB disk is enough for national use). Any cloud provider or a MoHS/government data-centre VM works.
- A **domain name** whose DNS **A record** points to the server, for example `hmis-mentor.health.gov.sl`. For a short pilot without a domain you can use the free `sslip.io` name for the server's IP: for IP `203.0.113.10`, use `203-0-113-10.sslip.io`.
- **Ports 80 and 443 open** to the internet (in the cloud provider's firewall or security group). Port 80 is needed for the certificate check.
- An e-mail address for certificate expiry notices.

HTTPS is required: phones only allow offline use, GPS and "Install app" on a secure site. The install script sets this up automatically with Caddy and a free Let's Encrypt certificate, which renews itself.

## Install (one command)

1. Copy the project to the server and unzip it:

   ```bash
   scp hmis-mentorship.zip ubuntu@SERVER_IP:~
   ```

   ```bash
   ssh ubuntu@SERVER_IP
   ```

   ```bash
   sudo apt-get install -y unzip && unzip hmis-mentorship.zip -d hmis-mentorship && cd hmis-mentorship
   ```

2. Run the installer:

   ```bash
   sudo bash deploy/install.sh --domain hmis-mentor.health.gov.sl --email hmis@example.org
   ```

   Add `--demo` to load the synthetic demonstration accounts and facilities instead (all passwords `demo1234`). Use demo mode only for training or the TWG demonstration, never for real visits.

3. Without `--demo`, the script creates the first DPPI administrator, **`admin`**, and prints its password **once**. Write it down.

4. Open `https://<your domain>` and sign in.

The script installs Node.js 22, Caddy and SQLite; copies the app to `/opt/hmis-mentorship`; keeps the database in `/var/lib/hmis-mentorship`; runs the app as a locked-down `hmis` system service; adds security headers; and takes a daily database backup to `/var/backups/hmis-mentorship` (kept 30 days).

## Load facilities and create accounts

All administration is done on the server with the admin tool. The installer prints the exact command; it is:

```bash
sudo -u hmis env DB_FILE=/var/lib/hmis-mentorship/hmis.db node --disable-warning=ExperimentalWarning /opt/hmis-mentorship/server/admin.js <command>
```

Below, `ADMIN` stands for that command.

**Facilities.** The package includes `deploy/facilities-dhis2.csv`: **1,725 open health facilities** (hospitals, CHCs, CHPs, MCHPs and clinics in all 16 districts) taken from the DHIS2 organisation-unit export. It is loaded automatically: the server loads it on start-up if those facilities are not in the database yet (including an existing demo database), and every run of the installer re-imports it, so corrections in a new package are applied. To load it by hand: `ADMIN import-facilities` (no file name), or `npm run load-facilities` on a development copy. Set `LOAD_FACILITIES=off` in `/etc/hmis-mentorship.env` to stop the automatic load. Facility IDs are the DHIS2 org unit UIDs, so DHIS2 values link directly; the chiefdom column holds the DHIS2 level-4 unit (chiefdom, or zone/city in the councils).

The 555 units left out are listed with the reason in `deploy/facilities-dhis2-excluded.csv`: community and outreach-team units, ports of entry, laboratories, pharmacies, drop-in centres, CCC/CTC sites, hospices, closed and test units. To mentor any of them, copy the row into a CSV, set `type` to one of `Hospital (Referral/District)`, `CHC`, `CHP`, `MCHP` or `Clinic`, delete the last two columns and import it.

To refresh from a newer DHIS2 export (for example `/api/organisationUnits.json?level=5&paging=false&fields=id,name,code,path,closedDate,level,parent[name,id,parent[name,id]]`):

```bash
node tools/dhis2-orgunits-to-csv.mjs organisationUnits.json deploy/facilities-dhis2.csv
```

Ownership, MFL codes and coordinates are not in that export; add them as columns if you have them.

You can also build your own list. Export the facility list from the MFL (or DHIS2) into a CSV with these columns. `deploy/facilities-template.csv` is an example.

| Column | Required | Notes |
|---|---|---|
| `id` | yes | Your stable facility code |
| `name` | yes | |
| `district` | yes | Must match a district in the template list, for example `Western Area Urban` |
| `chiefdom`, `type`, `ownership`, `mfl_code` | no | |
| `dhis2_uid` | no | 11-character DHIS2 org unit UID; needed for DHIS2 values |
| `lat`, `lng` | no | |

```bash
ADMIN import-facilities /path/to/facilities.csv
```

The import is all-or-nothing: if any row has a problem, nothing is imported and the problems are listed. Re-running it updates existing facilities.

**Accounts.** After creating the first national administrator with the CLI, sign in and open **Users** to create national and district mentor accounts and **DPPI HMIS Specialist / M&E Specialist (reviewer)** accounts. Select the assigned districts for a district mentor. For a reviewer, leave every district unticked to cover the whole country, or tick the districts they cover. The initial password is shown once and should be shared privately. Use the CLI for the other roles.

| Role | Use | Scope |
|---|---|---|
| `national_admin` | DPPI HMIS Unit; template activation | All |
| `national_mentor` | National mentors | All facilities |
| `national_viewer` | Read-only national oversight | All, without staff contact details |
| `mentor` | District mentors | `--districts` and/or `--facilities` |
| `dppi_reviewer` | DPPI HMIS Specialist / M&E Specialist: receives completed visits; returns or approves (final sign-off) | optional `--districts` (none = all districts) |
| `district_reviewer` | District M&E Officer (DHMT): views own district's visits, reports and dashboard; cannot return or approve | `--districts` |

```bash
ADMIN add-user --username fsesay --name "Fatmata Sesay" --role mentor --level District --districts Bo --phone 076000000
```

```bash
ADMIN add-user --username hmis.specialist --name "DPPI HMIS Specialist" --role dppi_reviewer --level National
ADMIN add-user --username dmeo.bo --name "Bo DMEO" --role district_reviewer --level District --districts Bo
```

Other commands: `list-users`, `list-facilities`, `set-password --username X` (ends the person's sign-ins and prints a new password), and `disable-user --username X` (blocks the account and keeps their visits).

## DHIS2 (optional)

Edit `/etc/hmis-mentorship.env`, then restart:

```ini
DHIS2_MODE=live
DHIS2_URL=https://dhis2.example.gov.sl
DHIS2_TOKEN=<personal access token of a read-only DHIS2 user>
DHIS2_REPORTING_DATASET=<data set UID>
```

```bash
sudo systemctl restart hmis-mentorship
```

The app only reads from DHIS2. See DHIS2-INTEGRATION.md.

## Day-to-day operation

| Task | Command |
|---|---|
| Check the app is running | `systemctl status hmis-mentorship` |
| Live logs | `journalctl -u hmis-mentorship -f` |
| Certificate and proxy logs | `journalctl -u caddy -f` |
| Restart | `sudo systemctl restart hmis-mentorship` |
| Backup now | `sudo /etc/cron.daily/hmis-mentorship-backup` |

Copy the backups off the server regularly (for example, to MoHS storage). To restore, stop the service, copy a backup over `/var/lib/hmis-mentorship/hmis.db` (owned by `hmis`) and start it again.

## Upgrades

Unzip the new version on the server and run the same install command again. It replaces the app files, keeps the database and accounts, and gives the phone app shell a new cache name so devices pick up the new version the next time they open it online. Unsynced drafts on phones are not affected.

New tool versions (templates) are added as files and activated in the app. See CONFIGURATION.md.

## Troubleshooting

| Problem | Likely cause |
|---|---|
| Browser shows a certificate error | DNS does not point at the server yet, or port 80/443 is closed. Check `journalctl -u caddy`. Let's Encrypt limits repeated failures, so fix DNS before retrying many times. |
| "App did not start" during install | `journalctl -u hmis-mentorship -n 50` |
| Phones still show the old version | Close and reopen the app while online; it updates in the background. |

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | 8080 | HTTP port behind Caddy |
| `DB_FILE` | `data/hmis.db` | SQLite database file |
| `DHIS2_MODE` | `off` | `off`, `mock` or `live` |
| `DHIS2_URL`, `DHIS2_TOKEN`, `DHIS2_REPORTING_DATASET` | — | Live read-only DHIS2 access |

## Using nginx or another proxy instead

The app is a plain HTTP service on `127.0.0.1:8080`. Any HTTPS reverse proxy works; with nginx, set `client_max_body_size 16m` (visits carry signature images) and pass the `Host` header.

## Before national roll-out (not covered by the prototype)

- Account administration screens and self-service password reset; or single sign-on with the MoHS identity provider.
- Account lock-out after repeated failed sign-ins (failed sign-ins are already logged).
- A scheduled MFL refresh in place of the CSV import.
- A penetration test, and a data-protection review of staff contact data.
