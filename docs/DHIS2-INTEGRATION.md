# MFL and DHIS2 integration

## Facility linkage

Each facility in the directory has a **Master Facility List (MFL) code** and a **DHIS2 organisation-unit UID**, stored in separate unique columns. Visits copy both into Section A, so every visit, CSV row and report can be joined to the MFL and to DHIS2. To load the real facility list, import an MFL extract (CSV with name, district, chiefdom, type, ownership, MFL code, DHIS2 UID and GPS) into the `facilities` table. The demo `server/seed.js` shows the columns.

## Current integration: read-only

Integration is off by default (`DHIS2_MODE=off`). Mentors always type reporting rates and tracer values by hand, so a visit can go ahead offline or before any mapping exists.

When DPPI authorises mappings:

```bash
export DHIS2_MODE=live
export DHIS2_URL=https://<dhis2-host>/
export DHIS2_TOKEN=<personal access token for a read-only service account>
export DHIS2_REPORTING_DATASET=<UID of the monthly HMIS summary data set>
```

Then fill `tracers[].dhis2.dataElement` (and `categoryOptionCombo` where needed) in a new template version.

- **What is fetched:** for one facility and the reviewed months, the tracer values (`/api/analytics?dimension=dx:…&dimension=pe:…&filter=ou:<UID>`) and the data-set reporting rate (`<dataset>.REPORTING_RATE`).
- **Read-only:** the adapter (`server/dhis2.js`) only sends GET requests. The service account should have data-read access only.
- **Provenance:** every fetched value keeps its source and fetch time, both on the visit (`verification[code].cSource`, `header.reportingRates[month]`) and in the `dhis2_values` cache. The report shows when a C value came from DHIS2.
- **Missing values:** a month with no DHIS2 value stays blank rather than becoming zero, so the B = C comparison is not distorted. Unmapped tracers are listed after each fetch.
- **Mock mode:** `DHIS2_MODE=mock` returns predictable synthetic values for training and demos.

Mentors can fetch while they still have a connection, before travelling, from Section A or the Data Verification page. They can also overwrite any fetched value by hand.

## Options for implementing in DHIS2 itself

The workbook was designed to be DHIS2-ready: stable item codes and fixed option lists. `dhis2/hmis-cm-event-program.draft.json` is generated from the template. It contains 7 option sets, 134 data elements (38 responses and 38 findings, 54 indicator A/B/C values for the 6 v1.2 indicators, and visit fields) and a single-stage event program with one section per domain. It is a starting point for TWG discussion and has not been imported into a DHIS2 instance.

### Option A — DHIS2 event program (Capture or Android Capture)

| Requirement | Fit | Gap and mitigation |
|---|---|---|
| 38 items (v1.1) with wording and means of verification | Good | Put the means of verification in the data element description or form name. A custom form may be needed for the side-by-side layout. |
| Item, domain and overall scores; ratings | Partial | Use program rules to calculate item points, and hidden data elements or program indicators for domain and overall scores. Excluding N/A from the denominator needs one rule per domain. Rule expressions are hard to maintain across template versions. |
| Data verification (VF, B = C, C4.5 and C7.4 from coverage) | Partial | Possible with program rules (`d2:` functions). Treating explicit zero and blank differently, and the exact boundaries, need careful testing. Counting coverage across 15 rows in rules is verbose. |
| Repeating sessions and attendance (count a person once) | **Weak** | Event programs have no repeating groups. Either cap the number of sessions and mentees with numbered data elements, or model a tracker program with mentees and sessions as separate stages or entities. Linking one mentee to several sessions is awkward. |
| Action plan carried forward with history | **Weak** | Needs a tracker program (facility or action as the tracked entity) so actions can be reopened at the next visit. Original owner and deadline are attributes, and each follow-up is an event. Showing unfinished actions in the next visit's form needs a custom app or widget. |
| Three-role sign-off with signature images | **Weak** | No built-in signature capture. Use an image or file data element, or a Yes/No acknowledgement plus the user and timestamp from event audit. The District M&E Officer's final approval can use the DHIS2 **program-stage approval** or a separate approval stage. |
| Offline capture | Good (Android Capture) | The Android app syncs with idempotent event UIDs. The web Capture app works offline only partially. |
| Return for correction and final sign-off workflow | Partial | No native draft, return and approve workflow for events. Use event status (ACTIVE or COMPLETED) with a reviewer stage, or the data-approval workflow. |
| Restricted staff contacts | Partial | Use sharing settings on data elements or stages, or keep contacts out of DHIS2. |
| 5-working-day deadline | Partial | Program indicator from event date and completed date. Working days and holidays need custom logic. |

### Option B — DHIS2 Supervision app (eRDQA / DQR routine supervision checklist)

The Supervision app already handles scheduling, assigning supervisors, offline checklist capture on a tracker program, and action follow-up for supervision visits. Moving to it means:

- configuring the 38 items as a checklist stage, with the data verification as an eRDQA-style stage;
- keeping the score and coverage calculations in program rules (same limits as Option A);
- coaching sessions and per-mentee attendance (with signatures and the count-once rule) have no direct equivalent and would be simplified to counts;
- the printable facility report and three-role sign-off would need a custom report or a small companion app.

### Recommended path

1. **Now:** use this application for capture, scoring, actions and sign-off, with read-only DHIS2 integration for reporting rates and tracer values. It covers the offline, repeating-group, action-tracking and sign-off needs that DHIS2 events handle poorly.
2. **Next:** push approved visit summaries to DHIS2 so they appear on national dashboards next to routine data. This would be one aggregate data set or event per approved visit, carrying the domain scores, overall score, VF summary, mentees and overdue actions. It needs a write-enabled service account and a TWG decision, and the existing `templateKey` and item codes make the mapping one-to-one.
3. **Later:** if DPPI standardises on the Supervision app, migrate using the draft metadata and the gap list above. Visit history can be exported from this tool as CSV keyed by MFL code and DHIS2 UID.
