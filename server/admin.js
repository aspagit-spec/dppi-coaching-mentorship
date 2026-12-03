// Administration CLI for a production server (no demo data).
//
//   node server/admin.js add-user --username jkamara --name "J. Kamara" --role mentor --level District --districts Bo [--facilities fac-001,fac-002] [--phone 076...] [--password ...]
//   node server/admin.js set-password --username jkamara [--password ...]
//   node server/admin.js disable-user --username jkamara
//   node server/admin.js list-users
//   node server/admin.js import-facilities facilities.csv
//   node server/admin.js list-facilities
//
// Roles: national_admin, national_mentor, national_viewer, mentor, district_reviewer.
// When --password is omitted a strong random password is generated and printed once.
// Uses DB_FILE (default data/hmis.db), the same database as the server.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createApp, hashPassword, ROLE_LABELS } from './server.js';

const DISTRICTS = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.0.json', import.meta.url))).lists.Districts.values;
const [cmd, ...rest] = process.argv.slice(2);
const args = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) { args[rest[i].slice(2)] = rest[i + 1]; i++; } else positional.push(rest[i]);
}
const fail = (m) => { console.error(`Error: ${m}`); process.exit(1); };
const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);
const genPassword = () => crypto.randomBytes(12).toString('base64url');

const { db } = createApp();

function parseCsv(text) {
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

switch (cmd) {
  case 'add-user': {
    const { username, name, role } = args;
    if (!username || !name || !role) fail('--username, --name and --role are required');
    if (!ROLE_LABELS[role]) fail(`role must be one of: ${Object.keys(ROLE_LABELS).join(', ')}`);
    const districts = list(args.districts), facilities = list(args.facilities);
    for (const d of districts) if (!DISTRICTS.includes(d)) fail(`unknown district "${d}". Use one of: ${DISTRICTS.join(', ')}`);
    for (const f of facilities) if (!db.prepare('SELECT 1 FROM facilities WHERE id=?').get(f)) fail(`unknown facility id "${f}" (import facilities first)`);
    if (role === 'district_reviewer' && !districts.length) fail('a district_reviewer needs --districts');
    if (role === 'mentor' && !districts.length && !facilities.length) fail('a mentor needs --districts and/or --facilities');
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username.toLowerCase())) fail('username already exists');
    const pw = args.password || genPassword();
    if (pw.length < 10) fail('password must be at least 10 characters');
    const { salt, hash } = hashPassword(pw);
    db.prepare('INSERT INTO users(id,username,name,role,level,districts,facilities,phone,pw_salt,pw_hash) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), username.toLowerCase(), name, role, args.level || null, JSON.stringify(districts), JSON.stringify(facilities), args.phone || null, salt, hash);
    db.prepare('INSERT INTO audit_log(at,user_id,entity,entity_id,event,detail) VALUES(?,?,?,?,?,?)').run(new Date().toISOString(), null, 'user', username.toLowerCase(), 'created_by_cli', JSON.stringify({ role, districts, facilities }));
    console.log(`Created ${role} "${username.toLowerCase()}" (${name}).`);
    if (!args.password) console.log(`Initial password: ${pw}\nGive it to the user privately; it is not shown again.`);
    break;
  }
  case 'set-password': {
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(args.username || '').toLowerCase());
    if (!u) fail('no such user');
    const pw = args.password || genPassword();
    if (pw.length < 10) fail('password must be at least 10 characters');
    const { salt, hash } = hashPassword(pw);
    db.prepare('UPDATE users SET pw_salt=?, pw_hash=? WHERE id=?').run(salt, hash, u.id);
    db.prepare('DELETE FROM auth_tokens WHERE user_id=?').run(u.id);
    console.log(`Password changed for ${u.username}; existing sign-ins were ended.`);
    if (!args.password) console.log(`New password: ${pw}`);
    break;
  }
  case 'disable-user': {
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(args.username || '').toLowerCase());
    if (!u) fail('no such user');
    const { salt, hash } = hashPassword(crypto.randomBytes(32).toString('hex'));
    db.prepare('UPDATE users SET pw_salt=?, pw_hash=? WHERE id=?').run(salt, hash, u.id);
    db.prepare('DELETE FROM auth_tokens WHERE user_id=?').run(u.id);
    console.log(`Disabled ${u.username}: password scrambled and sign-ins ended. Their visits and history are kept.`);
    break;
  }
  case 'list-users': {
    for (const u of db.prepare('SELECT username,name,role,districts,facilities FROM users ORDER BY role, username').all())
      console.log(`${u.username.padEnd(20)} ${u.role.padEnd(18)} ${u.name}  districts=${JSON.parse(u.districts).join('|') || '-'} facilities=${JSON.parse(u.facilities).join('|') || '-'}`);
    break;
  }
  case 'import-facilities': {
    const file = positional[0];
    if (!file || !fs.existsSync(file)) fail('give the path of a CSV file');
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    const head = rows.shift().map((h) => h.trim().toLowerCase());
    const need = ['id', 'name', 'district'];
    for (const n of need) if (!head.includes(n)) fail(`CSV must have columns: id,name,district,chiefdom,type,ownership,mfl_code,dhis2_uid,lat,lng (missing "${n}")`);
    const col = (r, n) => { const i = head.indexOf(n); return i < 0 ? null : (r[i] ?? '').trim() || null; };
    const errors = [];
    const up = db.prepare(`INSERT INTO facilities(id,name,district,chiefdom,type,ownership,mfl_code,dhis2_uid,lat,lng) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,district=excluded.district,chiefdom=excluded.chiefdom,type=excluded.type,ownership=excluded.ownership,
      mfl_code=excluded.mfl_code,dhis2_uid=excluded.dhis2_uid,lat=excluded.lat,lng=excluded.lng`);
    let n = 0;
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
        n++;
      } catch (e) { errors.push(`line ${line}: ${e.message}`); }
    });
    if (errors.length) { db.exec('ROLLBACK'); console.error(errors.slice(0, 30).join('\n')); fail(`${errors.length} problem(s); nothing was imported`); }
    db.exec('COMMIT');
    console.log(`Imported or updated ${n} facilities.`);
    break;
  }
  case 'list-facilities': {
    for (const f of db.prepare('SELECT id,name,district,chiefdom,mfl_code,dhis2_uid FROM facilities ORDER BY district,name').all())
      console.log(`${f.id.padEnd(12)} ${f.district.padEnd(18)} ${String(f.chiefdom || '').padEnd(16)} ${f.name}  MFL=${f.mfl_code || '-'} UID=${f.dhis2_uid || '-'}`);
    break;
  }
  default:
    console.log('Commands: add-user, set-password, disable-user, list-users, import-facilities <file.csv>, list-facilities');
    console.log('See the comment at the top of server/admin.js for options.');
}
