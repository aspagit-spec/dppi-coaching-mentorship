// Administration CLI for a production server (no demo data).
//
//   node server/admin.js add-user --username jkamara --name "J. Kamara" --role mentor --level District --districts Bo [--facilities fac-001,fac-002] [--phone 076...] [--password ...]
//   node server/admin.js set-password --username jkamara [--password ...]
//   node server/admin.js disable-user --username jkamara
//   node server/admin.js check-login --username jkamara --password ...
//   node server/admin.js list-users
//   node server/admin.js import-facilities [facilities.csv]   (default: the bundled DHIS2 list, deploy/facilities-dhis2.csv)
//   node server/admin.js list-facilities
//
// Roles: national_admin, national_mentor, national_viewer, mentor, dppi_reviewer, district_reviewer.
// dppi_reviewer = DPPI HMIS Specialist / M&E Specialist: reviews and gives final sign-off on completed visits
// (all districts, or only --districts if given). district_reviewer = DHMT M&E Officer, view only.
// When --password is omitted a strong random password is generated and printed once.
// Uses DB_FILE (default data/hmis.db), the same database as the server.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createApp, hashPassword, ROLE_LABELS } from './server.js';
import { DISTRICTS, DEFAULT_FACILITY_CSV, importFacilitiesCsv } from './facilities.js';
const [cmd, ...rest] = process.argv.slice(2);
const args = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) { args[rest[i].slice(2)] = rest[i + 1]; i++; } else positional.push(rest[i]);
}
const fail = (m) => { console.error(`Error: ${m}`); process.exit(1); };
const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);
const genPassword = () => crypto.randomBytes(12).toString('base64url');

const DB_PATH = process.env.DB_FILE || fileURLToPath(new URL('../data/hmis.db', import.meta.url));
const { db } = createApp({ dbFile: DB_PATH });
if (cmd) console.log(`Database: ${DB_PATH}`);

// Windows Command Prompt keeps quotes as part of the value: --password 'Abc@123' would store the quotes too.
if (args.password && /^(['"]).*\1$/.test(args.password) && args.password.length > 2) {
  args.password = args.password.slice(1, -1);
  console.log('Note: removed the quotes around the password (they are not part of it).');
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
  case 'check-login': {
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(args.username || '').trim().toLowerCase());
    if (!u) fail(`no user "${args.username}" in this database. Existing users: ${db.prepare('SELECT username FROM users').all().map((x) => x.username).join(', ') || 'none'}`);
    if (hashPassword(String(args.password || ''), u.pw_salt).hash !== u.pw_hash) fail(`user "${u.username}" exists (${u.role}) but that password does not match. Reset it with set-password.`);
    console.log(`OK: "${u.username}" (${u.role}) can sign in with that password.`);
    break;
  }
  case 'list-users': {
    for (const u of db.prepare('SELECT username,name,role,districts,facilities FROM users ORDER BY role, username').all())
      console.log(`${u.username.padEnd(20)} ${u.role.padEnd(18)} ${u.name}  districts=${JSON.parse(u.districts).join('|') || '-'} facilities=${JSON.parse(u.facilities).join('|') || '-'}`);
    break;
  }
  case 'import-facilities': {
    const file = positional[0] || DEFAULT_FACILITY_CSV;
    if (!fs.existsSync(file)) fail(`file not found: ${file}`);
    const { count, errors } = importFacilitiesCsv(db, file);
    if (errors.length) { console.error(errors.slice(0, 30).join('\n')); fail(`${errors.length} problem(s); nothing was imported`); }
    console.log(`Imported or updated ${count} facilities from ${file}.`);
    break;
  }
  case 'list-facilities': {
    for (const f of db.prepare('SELECT id,name,district,chiefdom,mfl_code,dhis2_uid FROM facilities ORDER BY district,name').all())
      console.log(`${f.id.padEnd(12)} ${f.district.padEnd(18)} ${String(f.chiefdom || '').padEnd(16)} ${f.name}  MFL=${f.mfl_code || '-'} UID=${f.dhis2_uid || '-'}`);
    break;
  }
  default:
    console.log('Commands: add-user, set-password, check-login, disable-user, list-users, import-facilities [file.csv], list-facilities');
    console.log('See the comment at the top of server/admin.js for options.');
}
