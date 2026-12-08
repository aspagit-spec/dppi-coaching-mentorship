# Acceptance demonstration — results

Run: `npm run demo` on 2026-12-08 17:26 UTC against a fresh database with synthetic data (DHIS2 in mock mode). Screenshots are in this folder.

**34 of 34 checks passed.**

| # | Acceptance scenario | Check | Result | Evidence |
|---|---|---|---|---|
| 1 | Offline initial visit, resume, sync exactly once | App shell installed for offline use (service worker controls the page) | PASS |  |
| 4 | Verification rules | Template v1.2 indicators: Maternal deaths and ANC 1st visit tested for HIV added, Under-five OPD removed | PASS |  |
| 4 | Verification rules | Negative or non-whole counts are rejected with a message | PASS |  |
| 4 | Verification rules | Coverage is shown with percentages (register vs summary) | PASS | `"Register vs summary form (A vs B)83.3%5 accurate of 6 valid · 6 of 18 indicator-months evaluatedC4.5 → Partial Summary form vs DHIS2 (B = C)87.5%7 match of 8 co"` |
| 4 | Verification rules | Positive recount against a reported zero is flagged for review | PASS |  |
| 5 | Sessions vs attendance | Mentee linked to two sessions is counted once in visit attendance (3 people, 4 session places) | PASS | `"Total mentees3Female2Male1"` |
| 1 | Offline initial visit, resume, sync exactly once | Visit completed and submitted while offline (queued on device) | PASS | `{"submitRequested":"2026-12-08T17:25:50.344Z","dirty":true}` |
| 1 | Offline initial visit, resume, sync exactly once | Nothing reached the server while offline | PASS |  |
| 1 | Offline initial visit, resume, sync exactly once | After closing and reopening offline, the draft is listed with its local status | PASS | `"FacilityDateTypeStatusSync Hilltop Road CHC2026-11-24Initial visit draftSubmitted on device — waiting to upload Saved on this device (offlin"` |
| 1 | Offline initial visit, resume, sync exactly once | Validated template v1.1: no C2.4, no tally sheets, C1.2 reworded, no draft label | PASS |  |
| 1 | Offline initial visit, resume, sync exactly once | Resumed draft shows the same answers and score | PASS | `{"shown":"50.0%","engine":{"points":30,"max":60,"pct":0.5,"rating":"Fair","pending":0}}` |
| 3 | Scores match the workbook | All-N/A domain C6 is shown as Not scored | PASS |  |
| 1 | Offline initial visit, resume, sync exactly once | Interrupted upload: server committed but device still holds the pending upload | PASS | `{"pending":true,"mutationId":"88cf85be-5d7d-43a0-b21f-478c62240c80"}` |
| 1 | Offline initial visit, resume, sync exactly once | Retry re-sent the same upload id and the server replayed its answer (no second write) | PASS | `{"status":"submitted","dirty":false,"replayed":true,"lastMutationId":"88cf85be-5d7d-43a0-b21f-478c62240c80"}` |
| 1 | Offline initial visit, resume, sync exactly once | Synced exactly once: 1 visit, 1 upload, 2 actions, 1 created + 1 submitted audit event | PASS | `{"visits":1,"mutations":1,"actions":2,"createdEvents":1,"submittedEvents":1}` |
| 1 | Offline initial visit, resume, sync exactly once | Status submitted; submission time is when the mentor pressed Submit offline; due 5 working days after visit | PASS | `{"status":"submitted","submitted_at":"2026-12-08T17:25:50.344Z","submission_due":"2026-12-01","overall_pct":0.5,"overall_rating":"Fair"}` |
| 3 | Scores match the workbook | Server score equals device score | PASS |  |
| 6 | Sign-off workflow, export, access | DPPI HMIS / M&E Specialist returned the visit with a reason | PASS |  |
| 6 | Sign-off workflow, export, access | Mentor sees the return reason on the device | PASS |  |
| 6 | Sign-off workflow, export, access | Editing after signing marks earlier signatures as needing re-signature | PASS |  |
| 6 | Sign-off workflow, export, access | Resubmitted after correction | PASS |  |
| 6 | Sign-off workflow, export, access | All three sign-off roles recorded (lead mentor, facility in-charge, DPPI HMIS / M&E Specialist) | PASS | `{"leadMentor":"Demo Mentor Bo (Kakua) (acknowledgement)","facilityInCharge":"Demo In-charge Hilltop (acknowledgement)","districtMEO":"Demo DPPI HMIS Specialist (acknowledgement)"}` |
| 6 | Sign-off workflow, export, access | Authorised reviewer can export the printable visit report | PASS |  |
| 6 | Sign-off workflow, export, access | Authorised reviewer can export visits and attendance CSV (Excel) | PASS |  |
| 6 | Sign-off workflow, export, access | District users are restricted to their assigned facilities (Kenema users cannot see the Bo visit) | PASS | `{"visit":404,"report":404}` |
| 6 | Sign-off workflow, export, access | National aggregate viewer gets a redacted report and no attendance export | PASS |  |
| 6 | Sign-off workflow, export, access | Aggregate dashboard contains no staff names or phone numbers | PASS |  |
| 2 | Follow-up visit loads unfinished actions | New visit screen offers follow-up with the open actions | PASS | `"Bo · Kakua · CHC. Last visit 2026-11-24 (50.0%). 2 unfinished action(s) will be loaded for follow-up."` |
| 2 | Follow-up visit loads unfinished actions | Previous visit date filled from history | PASS |  |
| 2 | Follow-up visit loads unfinished actions | Section B shows original action, owner, due date and status | PASS |  |
| 2 | Follow-up visit loads unfinished actions | Follow-up visit submitted | PASS |  |
| 2 | Follow-up visit loads unfinished actions | Actions keep original owner, deadline and origin visit; follow-up adds history rather than overwriting | PASS | `[{"action":"Update ANC1 and Penta 3 charts","due":"2026-12-10","owner":"Demo In-charge Hilltop","history":["Not started","Completed"]},{"action":"Hold a monthly data validation","due":"2026-12-31","owner":"Demo Mentee Tw` |
| 2 | Follow-up visit loads unfinished actions | Dashboard shows the repeat-visit score trend for the facility | PASS | `["2026-11-24 50.0%","2026-12-02 64.3%"]` |
| 5 | Sessions vs attendance | Dashboard mentee total counts people once per visit (3 + 1) | PASS | `{"total":4,"female":3,"male":1}` |
