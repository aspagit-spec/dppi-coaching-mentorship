# Data model

The authoritative schema is `server/db.js` (SQLite through `node:sqlite`). The same model maps directly to PostgreSQL if DPPI prefers a server database: replace `TEXT` JSON columns with `JSONB`.

## Tables

| Table | Purpose | Key points |
|---|---|---|
| `templates` | Versioned form definitions (`HMIS-CM@1.0`) | Full JSON stored. A template that any visit uses is never overwritten. `active` marks the version used for new visits. |
| `twg_decisions` | HMIS TWG approval decisions per template version | Topic (thresholds, tracers, source registers, hospital ward module, other), decision, detail, meeting date, minutes reference, recorder |
| `rounds` | Rounds of coaching and mentorship | `name` (unique), `start_date`, `end_date`, `notes`. Set by national administrators and DPPI reviewers; every change is audited. |
| `round_targets` | Targets per round and district | `target_facilities` (coverage target = this ÷ facilities in the district), `target_mentees`. Blank = no target. Deleted with the round. |
| `users` | Accounts and scope | `role`, `level` (National, District or Chiefdom), `districts[]`, `facilities[]`. Passwords are hashed with scrypt. |
| `auth_tokens` | Sign-in sessions | Only SHA-256 hashes of tokens are stored; tokens expire after 30 days so mentors can work offline between sign-ins. |
| `facilities` | Facility directory | `mfl_code` and `dhis2_uid` are separate unique columns. Loaded from the MFL. |
| `visits` | One row per mentorship visit | `id` is a UUID created on the device. `template_key` fixes the rules the visit was completed under. Holds `revision` for conflict detection, `status` for the workflow, the full visit JSON in `data`, server-computed `scores`, `submission_due` and `submitted_at`. |
| `sync_mutations` | Idempotency log | One row per upload attempt ID. A retried upload returns the stored response instead of being applied again. |
| `actions` | Agreed SMART actions (Section I) | UUID from the device, `origin_visit_id`, item code, owner, due date and current status |
| `action_updates` | Status history of each action | Append-only, one row per action per visit (`<visit>:<action>:created` or `:followup`). Original owners and deadlines are never changed by follow-up. |
| `dhis2_values` | Cache of values fetched from DHIS2 | Facility, period, key, value, source and fetch time |
| `audit_log` | Audit trail | Sign-in, create and update (with the sections changed), signatures, submit, return, approve, report views (restricted or not), exports, DHIS2 fetches, TWG decisions, template activation |

## Visit record (JSON in `visits.data` and in IndexedDB on the device)

```jsonc
{
  "id": "uuid", "facilityId": "fac-001", "templateKey": "HMIS-CM@1.0", "previousVisitId": "uuid|null",
  "header": { "district": "", "chiefdom": "", "facilityName": "", "facilityType": "", "ownership": "",
              "mflCode": "", "dhis2OrgUnit": "", "visitDate": "yyyy-mm-dd", "visitType": "",
              "reportingMonths": ["yyyy-mm", "yyyy-mm", "yyyy-mm"], "gps": { "lat": "", "lng": "", "accuracyM": 0 },
              "inChargeName": "", "inChargePhone": "", "mentorshipTeam": "", "previousVisitDate": "",
              "reportingRates": { "yyyy-mm": { "value": "95", "source": "DHIS2 …", "fetchedAt": "iso" } } },
  "previousActions": [ { "actionId": "uuid", "snapshot": { "itemCode": "C5.2", "action": "", "responsible": "", "dueDate": "", "history": [] },
                         "status": "Completed", "comment": "" } ],
  "assessment":   { "C1.1": { "response": "Yes|Partial|No|N/A", "findings": "" } },
  "verification": { "DV1.1": { "month": "yyyy-mm", "a": "46", "b": "50", "c": "50", "cSource": { "type": "dhis2", "fetchedAt": "" }, "reason": "" } },
  "extraIndicators": [ { "id": "uuid", "name": "Malaria cases tested (RDT)", "dataElement": "DHIS2 UID or UID.COC (optional)", "source": "OPD register", "rows": [ { "month": "yyyy-mm", "a": "", "b": "", "c": "", "cSource": null, "reason": "" } ] } ],
  "sessions":     [ { "id": "uuid", "topic": "", "topicOther": "", "method": "", "male": "", "female": "", "keyIssues": "", "demonstrated": "Yes|Partly|No" } ],
  "attendance":   [ { "id": "uuid", "name": "", "cadre": "", "sex": "Male|Female", "hmisRole": "", "phone": "", "sessions": ["session uuid"],
                      "ack": { "method": "drawn|acknowledgement", "image": "data:image/png…", "signedAt": "iso" } } ],
  "findings": { "strengths": [], "gaps": [], "challengesFacility": [], "challengesDistrict": [], "challengesNational": [], "actionsTaken": [] },
  "actions":  [ { "id": "uuid", "itemCode": "C5.2", "gap": "", "action": "", "responsible": "", "level": "", "dueDate": "", "resources": "", "status": "Not started" } ],
  "signoff":  { "leadMentor": { "name": "", "contact": "", "method": "", "image": null, "signedAt": "", "contentHash": "" },
                "facilityInCharge": { }, "districtMEO": { } }
}
```

Counts are stored as the text the mentor typed, so an explicit `"0"` stays different from a blank `""`. The engine parses them and rejects anything that is not a whole number of 0 or more.

Calculated values (item, domain and overall scores, verification factors and auto items) are never typed in. The engine recalculates them from the record under the visit's own template, on the device and on the server.

## Device storage (IndexedDB `hmis-mentorship`)

- `kv`: `session` (token and user), `bootstrap` (facilities, templates, history and open actions, plus download time), `lastSyncAttempt`
- `visits`: the visit record plus `ownerId`, `status`, `serverRevision`, `dirty`, `localUpdatedAt`, `submitRequested`, and `sync` (`state`, `pending` = `{mutationId, baseRevision, snapshot}`, `server` copy on conflict)
