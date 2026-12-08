# HMIS Coaching and Mentorship Tool — digital version

Ministry of Health, Sierra Leone — Directorate of Policy, Planning and Information (DPPI), HMIS Unit.

An offline-capable, mobile-friendly web application (installable PWA) for national, district and chiefdom HMIS mentors to prepare for a facility visit, assess HMIS practices, verify reported data, document coaching, agree corrective actions, and share the signed visit report with the facility and the DHMT. It implements **Version 1.2, December 2026** of the tool, validated by the HMIS TWG. It is the standardised workbook (kept in `source/` as the functional specification) with item C2.4 and tally sheets removed, C1.2 reworded to "No stock-out of HMIS Tools (Registers, Summary Forms) in the last 3 months", and data verification on six indicators: ANC 1st visit, Penta 3, malaria cases confirmed, deliveries, maternal deaths, and ANC 1st visit tested for HIV.

## Quick start (demo with synthetic data)

Requires Node.js 22.13 or later. There are no npm dependencies to install for the app itself.

```bash
npm run seed
```

```bash
DHIS2_MODE=mock npm start
```

The server also loads the national list of 1,725 health facilities (from the DHIS2 org unit export, `deploy/facilities-dhis2.csv`) the first time it starts. National and district accounts see them; the demo mentors are assigned only the demo facilities.

Open http://localhost:8080 and sign in with one of the demo accounts (password `demo1234`):

| Username | Role | Scope |
|---|---|---|
| `mentor.bo` | Chiefdom mentor | 3 assigned facilities in Bo |
| `mentor.kenema` | District mentor | All Kenema facilities |
| `dppi` | DPPI HMIS Specialist / M&E Specialist (reviewer: return or approve) | All districts |
| `dmeo.bo` | District M&E Officer (DHMT, view only) | Bo district |
| `dmeo.kenema` | District M&E Officer (DHMT, view only) | Kenema district |
| `natmentor` | National mentor | All facilities |
| `viewer` | National M&E viewer | Aggregates and redacted reports only |
| `admin` | DPPI administrator | Everything, plus templates and TWG decisions |

All facilities, people and phone numbers in the demo are fictional.

## Tests and acceptance demonstration

```bash
npm test
```

Runs 24 tests: workbook parity (the app's scores compared with the workbook's own formulas, recalculated by LibreOffice, for six boundary scenarios), the calculation rules, and server behaviour (idempotent sync, conflicts, workflow, access control).

```bash
npm run demo
```

Drives the real app in headless Chromium through one complete initial visit and one follow-up visit, covering all six acceptance scenarios. It writes screenshots, the two visit reports, and [`docs/demo/RESULTS.md`](docs/demo/RESULTS.md) (32 checks).

## What is where

| Path | Contents |
|---|---|
| `source/` | The workbook (functional specification) |
| `shared/templates/HMIS-CM-1.2.json` | Active, validated template: 38 items, 6 data-verification indicators, wording, means of verification, lists, thresholds |
| `shared/templates/HMIS-CM-1.1.json` | Retired (5 indicators incl. Under-five OPD); kept so earlier visits keep their scores |
| `shared/templates/HMIS-CM-1.0.json` | Original template generated from the workbook (39 items); retired, kept so earlier visits keep their scores |
| `shared/engine.js` | Calculation engine, used unchanged on the phone and on the server |
| `shared/report.js` | Printable facility visit report |
| `public/` | Offline PWA (IndexedDB storage, service worker, sync outbox) |
| `server/` | Sync, review and reporting server (Node `http` + SQLite), read-only DHIS2 adapter |
| `tools/` | Workbook importer, LibreOffice recalculation, mapping and DHIS2 metadata generator |
| `dhis2/` | Draft DHIS2 event-program metadata generated from the template |
| `docs/` | Documentation (below) |

## Documentation

- [Workbook-to-field mapping](docs/MAPPING.md): every sheet, cell and item code mapped to its digital field, options, validation, calculation and report output
- [Data model](docs/DATA-MODEL.md): database schema and the visit record
- [Configuration and template versions](docs/CONFIGURATION.md): thresholds, tracers, registers, TWG decisions, adding v1.1
- [Workflow, roles and privacy](docs/WORKFLOW-AND-ACCESS.md)
- [DHIS2 and MFL integration](docs/DHIS2-INTEGRATION.md), including options for DHIS2 Events or the Supervision app
- [Deployment](docs/DEPLOYMENT.md)
- Server install with HTTPS: `sudo bash deploy/install.sh --domain <domain> --email <email>` (see the deployment guide); accounts and facilities via `server/admin.js`
- [Guide for mentors and DPPI reviewers](docs/USER-GUIDE.md)
- [Acceptance results](docs/demo/RESULTS.md)
