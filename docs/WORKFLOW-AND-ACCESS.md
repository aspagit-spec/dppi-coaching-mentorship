# Workflow, roles, audit and privacy

## Visit workflow

```
 draft ──submit──▶ submitted ──approve + DPPI Specialist signature──▶ approved (final)
   ▲                  │
   └──── returned ◀───┘ return with reason
```

| Step | Who | Rules |
|---|---|---|
| Draft | Mentor, on the device | Autosaved locally. Works offline. Syncs as a draft so a mentor can switch devices. |
| Submit | Mentor | Blocked until the required Section A fields are filled, no Section C item is pending, the verification inputs are valid, attendance has at least one mentee, every action is SMART, follow-up statuses are filled, the lead mentor and facility in-charge have signed, the signatures are not out of date, and possible patient identifiers are removed or confirmed. A submission made offline keeps the time the mentor pressed **Complete/Submit**. Added indicators (Data verification) must have a name and valid numbers. |
| Return for correction | DPPI HMIS Specialist / M&E Specialist | A reason is required. The visit becomes editable again, and the mentor sees the reason on the device. |
| Approve (final sign-off) | DPPI HMIS Specialist / M&E Specialist | Adds the DPPI HMIS Specialist / M&E Specialist's signature or digital acknowledgement on the server. Mentors cannot create or forge this signature. |

Completed visits are submitted to the **DPPI HMIS Specialist / M&E Specialist**, not the DHMT. DHMT M&E Officers can still see their district's visits, reports and dashboard, but do not return or approve.

**Submission deadline:** 5 working days after the visit date, excluding weekends and the holidays in `config/holidays.json`. The report and the dashboard show *on time*, *late*, or *overdue and not submitted*.

**Signature integrity:** each signature stores a hash of the visit content it approved. If the visit is edited afterwards, the signature is marked **Re-sign needed** and submission is blocked until the person signs again. Attendance acknowledgements are excluded from this hash.

## Roles and scope

| Capability | Chiefdom or district mentor | National mentor | District M&E Officer (DHMT) | DPPI HMIS / M&E Specialist | National M&E viewer | DPPI admin |
|---|---|---|---|---|---|---|
| Facilities visible | Assigned facilities or districts | All | Own district(s) | All (or assigned districts) | All | All |
| Create and edit visits | ✓ (in scope) | ✓ | — | — | — | ✓ |
| Return or approve | — | — | — (view only) | ✓ | — | ✓ |
| Staff contacts, attendance names, signatures | Visits in scope or created by them | Own visits only | Own district | ✓ (in scope) | ✗ (redacted) | ✓ |
| Dashboards and aggregate CSV | ✓ (scope) | ✓ | ✓ (district) | ✓ | ✓ | ✓ |
| Attendance CSV (restricted) | ✓ (scope) | Own visits | ✓ (district) | ✓ (scope) | ✗ | ✓ |
| Set rounds and coverage targets (Dashboard) | — | — | — | ✓ (district-limited reviewers: targets for their districts only) | — | ✓ |
| See rounds and targets on the Dashboard | ✓ (scope) | ✓ | ✓ (district) | ✓ | ✓ | ✓ |
| Templates and TWG decisions | — | — | — | — | — | ✓ |

A user outside a facility's scope gets "not found" rather than "forbidden", so the API does not reveal which visits exist.

## Audit

`audit_log` records sign-ins (including failed attempts), visit creation, every update (with the sections changed and the upload ID), each signature (role, name and method), submission (on time or late), return (with reason), approval, every report view (noting whether restricted data was shown), every export (with row count), DHIS2 fetches, TWG decisions and template activation. DPPI reviewers see a visit's audit trail on its review page.

## Privacy and patient identifiers

- The tool collects no patient-level data. Free-text fields (findings, verification reasons, session notes, challenges, actions and follow-up comments) are screened on the device and on the server for patterns such as patient name or ID, register numbers, and long numbers or phone numbers. Possible matches must be removed or confirmed before submission.
- Staff contacts, attendance names and phone numbers, and signature images are restricted. They are removed for aggregate viewers and never appear in dashboards or aggregate exports. Every attendance export is logged.
- CSV exports neutralise spreadsheet formula injection.
- Devices keep data in browser storage for the signed-in user. Signing out warns about unsynced visits. A different user cannot sign in on the device until the previous user's unsynced visits are uploaded. Mentors should use a device screen lock, matching item C7.6.
