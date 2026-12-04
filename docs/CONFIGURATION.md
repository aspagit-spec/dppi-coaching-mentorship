# Configuration and template versions

## What is configurable per template version

Everything the HMIS TWG is asked to validate lives in the template file `shared/templates/HMIS-CM-<version>.json`, not in code:

| Setting | Template key | v1.0 value |
|---|---|---|
| Response points | `scoring.responsePoints`, `excludedResponses` | Yes 2, Partial 1, No 0; N/A excluded |
| Rating thresholds | `scoring.ratingThresholds` | Good ≥ 0.80, Fair ≥ 0.50, Poor below 0.50 |
| Accuracy band for the verification factor | `verification.vfAccurateMin` / `vfAccurateMax` | 0.90 to 1.10, inclusive |
| Auto-item rule for C4.5 and C7.4 | `verification.autoItemRules` | Yes at 100%, Partial from 80% |
| Tracer indicators and source registers | `tracers[]` (`code`, `name`, `sourceRegister`, `rows[]`) | DV1 to DV5, each with three months |
| DHIS2 mapping per tracer | `tracers[].dhis2.dataElement`, `categoryOptionCombo` | Not yet mapped (null) |
| Items, wording, means of verification | `domains[].items[]` | 39 items, C1.1 to C8.4 |
| Dropdown lists | `lists` | Imported from the Lists sheet |
| Submission deadline (to DPPI HMIS / M&E Specialist) | `sopDeadlines.submitToDhmtWorkingDays` | 5 |

Thresholds are written as decimals and compared exactly as fractions against the unrounded score, so 80% means exactly 80%.

Public holidays for the working-day calculation are in `config/holidays.json`. They are server configuration and not tied to a template version.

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
