// Synthetic demo data: fictional facilities and users. NO real people or patient data.
// Usage: npm run seed            (creates data/hmis.db)
//        DB_FILE=/path npm run seed
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp, hashPassword } from './server.js';
import { ensureDefaultFacilities } from './facilities.js';

export const DEMO_PASSWORD = 'demo1234';

const uid = (s) => { const h = crypto.createHash('sha1').update(s).digest('base64').replace(/[^A-Za-z0-9]/g, ''); return 'D' + h.slice(0, 10); };

export const FACILITIES = [
  ['Bo', 'Kakua', 'Hilltop Road CHC', 'CHC', 'Government'],
  ['Bo', 'Kakua', 'Riverbend CHP', 'CHP', 'Government'],
  ['Bo', 'Badjia', 'Palm Grove MCHP', 'MCHP', 'Government'],
  ['Bo', 'Tikonko', 'St. Demo Mission Clinic', 'Clinic', 'Mission/FBO'],
  ['Bo', 'Kakua', 'Bo Demo District Hospital', 'Hospital (Referral/District)', 'Government'],
  ['Kenema', 'Nongowa', 'Eastgate CHC', 'CHC', 'Government'],
  ['Kenema', 'Lower Bambara', 'Cocoa Hill MCHP', 'MCHP', 'Government'],
  ['Kenema', 'Dama', 'Forest Edge CHP', 'CHP', 'NGO'],
  ['Port Loko', 'Maforki', 'Harbour View CHC', 'CHC', 'Government'],
  ['Port Loko', 'Koya', 'Savannah MCHP', 'MCHP', 'Private'],
].map(([district, chiefdom, name, type, ownership], i) => ({
  id: `fac-${String(i + 1).padStart(3, '0')}`, district, chiefdom, name, type, ownership,
  mfl_code: `DEMO-${district.slice(0, 2).toUpperCase()}-${String(i + 1).padStart(4, '0')}`, dhis2_uid: uid('fac' + i),
  lat: 7.9 + i * 0.05, lng: -11.7 + i * 0.04,
}));

export const USERS = [
  ['u-admin', 'admin', 'Demo DPPI Administrator', 'national_admin', 'National', [], []],
  ['u-natmentor', 'natmentor', 'Demo National Mentor', 'national_mentor', 'National', [], []],
  ['u-viewer', 'viewer', 'Demo National M&E Analyst', 'national_viewer', 'National', [], []],
  ['u-mentor-bo', 'mentor.bo', 'Demo Mentor Bo (Kakua)', 'mentor', 'Chiefdom', [], ['fac-001', 'fac-002', 'fac-005']],
  ['u-mentor-ke', 'mentor.kenema', 'Demo Mentor Kenema', 'mentor', 'District', ['Kenema'], []],
  ['u-dppi', 'dppi', 'Demo DPPI HMIS Specialist', 'dppi_reviewer', 'National', [], []],
  ['u-dmeo-bo', 'dmeo.bo', 'Demo District M&E Officer Bo', 'district_reviewer', 'District', ['Bo'], []],
  ['u-dmeo-ke', 'dmeo.kenema', 'Demo District M&E Officer Kenema', 'district_reviewer', 'District', ['Kenema'], []],
];

export function seed(db) {
  for (const f of FACILITIES)
    db.prepare('INSERT OR IGNORE INTO facilities(id,name,district,chiefdom,type,ownership,mfl_code,dhis2_uid,lat,lng) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(f.id, f.name, f.district, f.chiefdom, f.type, f.ownership, f.mfl_code, f.dhis2_uid, f.lat, f.lng);
  for (const [id, username, name, role, level, districts, facilities] of USERS) {
    const { salt, hash } = hashPassword(DEMO_PASSWORD);
    db.prepare('INSERT OR IGNORE INTO users(id,username,name,role,level,districts,facilities,pw_salt,pw_hash) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, username, name, role, level, JSON.stringify(districts), JSON.stringify(facilities), salt, hash);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { db } = createApp();
  seed(db);
  ensureDefaultFacilities(db);
  console.log(`Seeded ${FACILITIES.length} synthetic facilities and ${USERS.length} demo users (password: ${DEMO_PASSWORD}).`);
}
