# Configuration and template versions

## What is configurable per template version

Everything the HMIS TWG is asked to validate lives in the template file `shared/templates/HMIS-CM-<version>.json`, not in code:

| Setting | Template key | v1.2 value (active) |
|---|---|---|
| Response points | `scoring.responsePoints`, `excludedResponses` | Yes 2, Partial 1, No 0; N/A excluded |
| Rating thresholds | `scoring.ratingThresholds` | Good ≥ 0.80, Fair ≥ 0.50, Poor below 0.50 |
| Accuracy band for the verification factor | `verification.vfAccurateMin` / `vfAccurateMax` | 0.90 to 1.10, inclusive |
| Auto-item rule for C4.5 and C7.4 | `verification.autoItemRules` | Yes at 100%, Partial from 80% |
| Tracer indicators and source registers | `tracers[]` (`code`, `name`, `sourceRegister`, `rows[]`) | DV1 ANC 1st visit, DV2 Penta 3, DV3 Malaria confirmed, DV4 Deliveries, DV6 Maternal deaths, DV7 ANC 1st visit tested for HIV; each with three months (18 indicator-months). DV5 Under-five OPD was removed in v1.2; its code is not reused. |
| DHIS2 mapping per tracer | `tracers[].dhis2.dataElement`, `categoryOptionCombo` | Not yet mapped (null) |
| Items, wording, means of verification | `domains[].items[]` | 38 items, C1.1 to C8.4 (C2.4 removed in v1.1; v1.0 had 39) |
| Dropdown lists | `lists` | Imported from the Lists sheet |
| Submission deadline (to DPPI HMIS / M&E Specialist) | `sopDeadlines.submitToDhmtWorkingDays` | 5 |

Thresholds are written as decimals and compared exactly as fractions against the unrounded score, so 80% means exactly 80%.

Public holidays for the working-day calculation are in `config/holidays.json`. They are server configuration and not tied to a template version.

## Version history

| Version | Status | Changes |
|---|---|---|
| 1.2 (December 2026) | **Approved** — active for new visits | Data verification: DV5 "Under-five OPD new consultations" removed; DV6 "Maternal deaths" (maternity register, maternal death notification forms) and DV7 "ANC 1st visit tested for HIV" (ANC register) added. 18 indicator-months instead of 15. Assessment items unchanged from 1.1. |
| 1.1 (December 2026) | Retired (validated by the HMIS TWG) | C2.4 "Tally sheets used and totals correctly transferred to summary form" removed (tally sheets are not in use). C1.2 now reads "No stock-out of HMIS Tools (Registers, Summary Forms) in the last 3 months". C1 title and the coaching topic "Use of revised registers" no longer mention tally sheets. "Draft" wording removed. |
| 1.0 (December 2026) | Retired | Original standardised workbook (39 items). Visits completed under it keep its items and scores. |

When the server starts and the active template is not approved, it switches new visits to the newest approved version (logged in the audit trail). A visit still in draft on an older version moves to the active one the next time it is opened: answers to removed items (C2.4) and removed indicators (DV5) are dropped, new indicators are added for the visit's reporting months, and any signatures must be given again. Submitted, returned and approved visits keep the version they were completed under.

## How historical visits keep their rules

- Every visit stores its `templateKey`, and scores are always recalculated with that template. A visit completed under v1.0 still scores under v1.0 after v1.1 becomes active.
- When the server starts it loads every file in `shared/templates/`. It refuses to overwrite a stored template that any visit already uses. Changes must go into a new version file.
- Devices download every template version they need, so a draft started under v1.0 can be finished offline after v1.1 is activated.

## Recording TWG decisions

Sign in as a DPPI administrator and open **Templates**. Record each decision against the template version it applies to, with topic, decision (approved, amended, rejected or deferred), detail, meeting date and minutes reference. Decisions travel with the template to every device and are logged in the audit trail. The topics come from the template's `twgValidationItems`:

1. Scoring thresholds (80% and 50%)
2. Tracer-indicator list
3. Source-register names, confirmed against the revised HMIS tools
4. Whether hospitals need an additional ward-level module

## Releasing a new version (for example, v1.1 after the TWG)

1. Update the workbook and save it in `source/`, or copy `HMIS-CM-1.0.json` to `HMIS-CM-1.1.json` and edit it.
2. Set `"version": "1.1"`, the new `versionLabel` and `status: "approved"`. Keep item codes stable. Give new items new codes, and retire items by removing them, never by reusing a code.
3. For a hospital ward-level module, add a domain (for example, `C9`) with `"appliesTo": ["Hospital (Referral/District)"]`. Filtering by facility type is a small client change, listed under next steps in the user guide.
4. Run `node tools/gen_docs.mjs shared/templates/HMIS-CM-1.1.json` to regenerate the mapping and the DHIS2 draft, and add parity scenarios to `tests/fixtures/scenarios.json`.
5. Deploy, then activate v1.1 under **Templates**. New visits use v1.1, and existing visits keep v1.0.

## Regenerating from the workbook

```bash
npm run import-workbook
```

```bash
npm run workbook-recalc
```

The first command rebuilds the v1.0 template from the workbook and checks that there are 39 items, 8 domains, 16 districts and 15 tracer rows. The second refreshes the expected values used by the parity test, using LibreOffice.
