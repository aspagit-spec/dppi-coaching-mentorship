// Facility list import, shared by the admin CLI, the demo seed and server start-up.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const DISTRICTS = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.0.json', import.meta.url))).lists.Districts.values;
// Sierra Leone facility list built from the DHIS2 org unit export (tools/dhis2-orgunits-to-csv.mjs).
export const DEFAULT_FACILITY_CSV = fileURLToPath(new URL('../deploy/facilities-dhis2.csv', import.meta.url));

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

// All-or-nothing upsert. Returns { count, errors }; nothing is written when errors is non-empty.
export function importFacilitiesCsv(db, file) {
  const rows = parseCsv(fs.readFileSync(file, 'utf8'));
  if (!rows.length) return { count: 0, errors: ['the file is empty'] };
  const head = rows.shift().map((h) => h.trim().toLowerCase());
  for (const n of ['id', 'name', 'district'])
    if (!head.includes(n)) return { count: 0, errors: [`CSV must have columns: id,name,district,chiefdom,type,ownership,mfl_code,dhis2_uid,lat,lng (missing "${n}")`] };
  const col = (r, n) => { const i = head.indexOf(n); return i < 0 ? null : (r[i] ?? '').trim() || null; };
  const errors = [];
  const up = db.prepare(`INSERT INTO facilities(id,name,district,chiefdom,type,ownership,mfl_code,dhis2_uid,lat,lng) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,district=excluded.district,chiefdom=excluded.chiefdom,type=excluded.type,ownership=excluded.ownership,
    mfl_code=excluded.mfl_code,dhis2_uid=excluded.dhis2_uid,lat=excluded.lat,lng=excluded.lng`);
  let count = 0;
  db.exec('BEGIN');
  rows.forEach((r, i) => {
    const line = i + 2;
    const id = col(r, 'id'), name = col(r, 'name'), district = col(r, 'district'), uid = col(r, 'dhis2_uid');
    if (!id || !name) return errors.push(`line ${line}: id and name are required`);
    if (!DISTRICTS.includes(district)) return errors.push(`line ${line}: unknown district "${district}"`);
    if (uid && !/^[A-Za-z][A-Za-z0-9]{10}$/.test(uid)) return errors.push(`line ${line}: "${uid}" is not a valid DHIS2 UID`);
    try {
      up.run(id, name, district, col(r, 'chiefdom'), col(r, 'type'), col(r, 'ownership'), col(r, 'mfl_code'), uid,
        col(r, 'lat') ? Number(col(r, 'lat')) : null, col(r, 'lng') ? Number(col(r, 'lng')) : null);
      count++;
    } catch (e) { errors.push(`line ${line}: ${e.message}`); }
  });
  if (errors.length) { db.exec('ROLLBACK'); return { count: 0, errors }; }
  db.exec('COMMIT');
  return { count, errors };
}

// Load the bundled national list when the database has none of its facilities yet (first start).
export function ensureDefaultFacilities(db, log = console.log) {
  if (process.env.LOAD_FACILITIES === 'off' || !fs.existsSync(DEFAULT_FACILITY_CSV)) return 0;
  const firstId = parseCsv(fs.readFileSync(DEFAULT_FACILITY_CSV, 'utf8'))[1]?.[0];
  if (!firstId || db.prepare('SELECT 1 FROM facilities WHERE id=?').get(firstId)) return 0;
  const { count, errors } = importFacilitiesCsv(db, DEFAULT_FACILITY_CSV);
  if (errors.length) { log(`Facility list not loaded: ${errors.slice(0, 5).join('; ')}`); return 0; }
  log(`Loaded ${count} facilities from deploy/facilities-dhis2.csv`);
  return count;
}
