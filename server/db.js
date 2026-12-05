// SQLite storage (node:sqlite, no native build step). Schema documented in docs/DATA-MODEL.md.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS templates (
  key          TEXT PRIMARY KEY,            -- "HMIS-CM@1.0"; immutable once a visit uses it
  template_id  TEXT NOT NULL,
  version      TEXT NOT NULL,
  status       TEXT NOT NULL,               -- draft | approved | retired
  active       INTEGER NOT NULL DEFAULT 0,  -- template used for NEW visits
  json         TEXT NOT NULL,
  loaded_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS twg_decisions (
  id           TEXT PRIMARY KEY,
  template_key TEXT NOT NULL REFERENCES templates(key),
  topic        TEXT NOT NULL,               -- thresholds | tracers | sourceRegisters | hospitalWardModule | other
  decision     TEXT NOT NULL,               -- approved | rejected | deferred | amended
  detail       TEXT,
  meeting_date TEXT,
  reference    TEXT,
  recorded_by  TEXT NOT NULL,
  recorded_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,
  username     TEXT UNIQUE NOT NULL,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL,               -- national_admin | national_mentor | national_viewer | mentor | dppi_reviewer | district_reviewer
  level        TEXT,                        -- National | District | Chiefdom
  districts    TEXT NOT NULL DEFAULT '[]',  -- JSON array of district names in scope
  facilities   TEXT NOT NULL DEFAULT '[]',  -- JSON array of facility ids assigned (mentors)
  phone        TEXT,
  pw_salt      TEXT NOT NULL,
  pw_hash      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_tokens (
  token        TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  expires_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS facilities (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  district     TEXT NOT NULL,
  chiefdom     TEXT,
  type         TEXT,
  ownership    TEXT,
  mfl_code     TEXT UNIQUE,
  dhis2_uid    TEXT UNIQUE,
  lat          REAL,
  lng          REAL
);
CREATE TABLE IF NOT EXISTS visits (
  id             TEXT PRIMARY KEY,          -- UUID generated on the device (prevents duplicates)
  facility_id    TEXT NOT NULL REFERENCES facilities(id),
  template_key   TEXT NOT NULL REFERENCES templates(key),
  status         TEXT NOT NULL,             -- draft | submitted | returned | approved
  revision       INTEGER NOT NULL,
  visit_date     TEXT,
  visit_type     TEXT,
  previous_visit_id TEXT,
  created_by     TEXT NOT NULL REFERENCES users(id),
  data           TEXT NOT NULL,             -- full visit JSON (sections A–J, verification, attendance)
  scores         TEXT,                      -- server-computed scores under the visit's own template
  overall_pct    REAL,
  overall_rating TEXT,
  submitted_at   TEXT,
  submission_due TEXT,
  approved_at    TEXT,
  returned_reason TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS visits_facility ON visits(facility_id, visit_date);
CREATE TABLE IF NOT EXISTS sync_mutations (    -- idempotency log: one row per client upload attempt id
  mutation_id  TEXT PRIMARY KEY,
  visit_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  response     TEXT NOT NULL,
  received_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS actions (
  id              TEXT PRIMARY KEY,         -- UUID generated on the device
  facility_id     TEXT NOT NULL REFERENCES facilities(id),
  origin_visit_id TEXT NOT NULL REFERENCES visits(id),
  item_code       TEXT,
  gap             TEXT,
  action          TEXT NOT NULL,
  responsible     TEXT,
  level           TEXT,
  due_date        TEXT,
  resources       TEXT,
  status          TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS action_updates (    -- status history; never overwritten
  id          TEXT PRIMARY KEY,             -- deterministic: <visit id>:<action id>:<n>
  action_id   TEXT NOT NULL REFERENCES actions(id),
  visit_id    TEXT NOT NULL,
  status      TEXT NOT NULL,
  comment     TEXT,
  at          TEXT NOT NULL,
  by_user     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dhis2_values (
  facility_id TEXT NOT NULL,
  period      TEXT NOT NULL,                -- yyyyMM
  key         TEXT NOT NULL,                -- tracer code (DV1) or REPORTING_RATE
  value       REAL,
  source      TEXT NOT NULL,
  fetched_at  TEXT NOT NULL,
  PRIMARY KEY (facility_id, period, key)
);
CREATE TABLE IF NOT EXISTS rounds (           -- a round of coaching and mentorship visits, with targets per district
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  start_date  TEXT NOT NULL,
  end_date    TEXT NOT NULL,
  notes       TEXT,
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS round_targets (
  round_id          TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  district          TEXT NOT NULL,
  target_facilities INTEGER,                  -- facilities to visit in the round (coverage target = this ÷ facilities in district)
  target_mentees    INTEGER,                  -- staff to mentor in the round
  PRIMARY KEY (round_id, district)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  user_id     TEXT,
  entity      TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  event       TEXT NOT NULL,
  detail      TEXT
);
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
