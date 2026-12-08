// Server behaviour: idempotent sync, conflicts, workflow, access control, template versions.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/server.js';
import { seed } from '../server/seed.js';

let server, db, BASE;
const tok = {};
before(async () => {
  ({ server, db } = createApp({ dbFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hmis-api-')), 't.db') }));
  seed(db);
  await new Promise((r) => server.listen(0, r));
  BASE = `http://localhost:${server.address().port}`;
  for (const u of ['mentor.bo', 'mentor.kenema', 'dmeo.bo', 'dmeo.kenema', 'dppi', 'viewer', 'admin'])
    tok[u] = (await (await fetch(`${BASE}/api/login`, { method: 'POST', body: JSON.stringify({ username: u, password: 'demo1234' }) })).json()).token;
});
after(() => server.close());
const call = async (u, method, p, body) => { const r = await fetch(BASE + p, { method, headers: { Authorization: `Bearer ${tok[u]}` }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };

const tpl = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.0.json', import.meta.url)));
function fullVisit(id, facilityId = 'fac-001') {
  const assessment = {};
  for (const d of tpl.domains) for (const i of d.items) if (!i.auto) assessment[i.code] = { response: 'Yes' };
  return { id, facilityId, templateKey: 'HMIS-CM@1.0', header: { district: 'Bo', facilityName: 'Hilltop Road CHC', visitDate: '2026-11-24', visitType: 'Initial visit', reportingMonths: ['2026-08', '2026-09', '2026-10'] },
    assessment, verification: { 'DV1.1': { a: '10', b: '10', c: '10' } }, attendance: [{ id: 'p1', name: 'Demo Person', sex: 'Female', phone: '0761', sessions: [] }], sessions: [],
    actions: [{ id: `${id}-a1`, itemCode: 'C5.2', gap: 'Charts', action: 'Update charts monthly by the 10th', responsible: 'In-charge', level: 'Facility', dueDate: '2026-12-10', status: 'Not started' }], signoff: {}, findings: {} };
}

test('upload is idempotent per mutationId and conflicts are detected by revision', async () => {
  const v = fullVisit('11111111-0000-0000-0000-000000000001');
  const a = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'm1', baseRevision: 0, visit: v });
  assert.equal(a.status, 200); assert.equal(a.body.revision, 1);
  const again = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'm1', baseRevision: 0, visit: v });
  assert.equal(again.body.revision, 1); assert.equal(again.body.replayed, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM actions WHERE origin_visit_id=?').get(v.id).n, 1);
  // second device edits on top of revision 1
  const b = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'm2', baseRevision: 1, visit: { ...v, findings: { strengths: ['x'] } } });
  assert.equal(b.body.revision, 2);
  // first device still on revision 1 → conflict, server copy returned
  const c = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'm3', baseRevision: 1, visit: v });
  assert.equal(c.status, 409); assert.equal(c.body.conflict, true); assert.equal(c.body.server.revision, 2);
});

test('submission requires sign-offs; workflow submit → return → resubmit → approve', async () => {
  const v = fullVisit('11111111-0000-0000-0000-000000000002');
  let r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'w1', baseRevision: 0, visit: v, intent: 'submit' });
  assert.equal(r.status, 422); assert.ok(r.body.issues.some((i) => /lead mentor/.test(i)));
  const { visitContentHash } = await import('../shared/engine.js');
  v.signoff = { leadMentor: { name: 'M', method: 'acknowledgement', signedAt: '2026-11-24T10:00:00Z', contentHash: visitContentHash(v) }, facilityInCharge: { name: 'I', method: 'acknowledgement', signedAt: '2026-11-24T10:00:00Z', contentHash: visitContentHash(v) } };
  r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'w2', baseRevision: 0, visit: v, intent: 'submit' });
  assert.equal(r.status, 200); assert.equal(r.body.status, 'submitted'); assert.equal(r.body.submissionDue, '2026-12-01');
  // submitted visit is locked for the mentor
  r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'w3', baseRevision: 1, visit: v });
  assert.equal(r.status, 409);
  // reports go to the DPPI HMIS / M&E Specialist: DHMT officers and mentors cannot review
  assert.equal((await call('dmeo.kenema', 'POST', `/api/visits/${v.id}/return`, { reason: 'x' })).status, 403);
  assert.equal((await call('dmeo.bo', 'POST', `/api/visits/${v.id}/return`, { reason: 'x' })).status, 403);
  assert.equal((await call('dmeo.bo', 'POST', `/api/visits/${v.id}/approve`, { signature: { name: 'D', method: 'acknowledgement', signedAt: new Date().toISOString() } })).status, 403);
  assert.equal((await call('mentor.bo', 'POST', `/api/visits/${v.id}/approve`, {})).status, 403);
  assert.equal((await call('dppi', 'POST', `/api/visits/${v.id}/return`, {})).status, 400);
  r = await call('dppi', 'POST', `/api/visits/${v.id}/return`, { reason: 'Fix DV' });
  assert.equal(r.body.status, 'returned');
  r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'w4', baseRevision: 2, visit: v, intent: 'submit' });
  assert.equal(r.body.status, 'submitted');
  r = await call('dppi', 'POST', `/api/visits/${v.id}/approve`, { signature: { name: 'DPPI Specialist', method: 'acknowledgement', signedAt: new Date().toISOString() } });
  assert.equal(r.body.status, 'approved'); assert.ok(r.body.signoff.districtMEO.signedAt);
  const events = db.prepare('SELECT event FROM audit_log WHERE entity_id=? ORDER BY id').all(v.id).map((e) => e.event);
  for (const e of ['created', 'signed', 'submitted', 'returned', 'approved']) assert.ok(events.includes(e), e);
  // the DHMT officer can still read the visit in their district
  assert.equal((await call('dmeo.bo', 'GET', `/api/visits/${v.id}`)).status, 200);
  // mentor cannot forge the DPPI reviewer signature
  const forged = fullVisit('11111111-0000-0000-0000-000000000003');
  forged.signoff = { districtMEO: { name: 'fake', signedAt: 'x' } };
  await call('mentor.bo', 'PUT', `/api/visits/${forged.id}`, { mutationId: 'f1', baseRevision: 0, visit: forged });
  assert.equal(JSON.parse(db.prepare('SELECT data FROM visits WHERE id=?').get(forged.id).data).signoff.districtMEO, undefined);
});

test('scope: mentors only write to assigned facilities; district users only see their district', async () => {
  const v = fullVisit('11111111-0000-0000-0000-000000000004', 'fac-003'); // Bo facility not assigned to mentor.bo
  assert.equal((await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 's1', baseRevision: 0, visit: v })).status, 403);
  const ke = fullVisit('11111111-0000-0000-0000-000000000005', 'fac-006');
  assert.equal((await call('mentor.kenema', 'PUT', `/api/visits/${ke.id}`, { mutationId: 's2', baseRevision: 0, visit: ke })).status, 200);
  assert.equal((await call('dmeo.bo', 'GET', `/api/visits/${ke.id}`)).status, 404);
  const list = await call('dmeo.bo', 'GET', '/api/visits');
  assert.ok(list.body.every((x) => x.district === 'Bo'));
  const boot = await call('mentor.bo', 'GET', '/api/bootstrap');
  assert.deepEqual(boot.body.facilities.map((f) => f.id).sort(), ['fac-001', 'fac-002', 'fac-005']);
});

test('restricted data is redacted for aggregate viewers', async () => {
  const r = await call('viewer', 'GET', '/api/visits/11111111-0000-0000-0000-000000000001');
  assert.equal(r.status, 200); assert.equal(r.body.redacted, true);
  assert.equal(r.body.attendance[0].name, '[restricted]'); assert.equal(r.body.attendance[0].phone, null);
  assert.equal((await call('viewer', 'GET', '/api/export/attendance.csv')).status, 403);
  assert.equal((await call('viewer', 'POST', '/api/templates/HMIS-CM%401.0/decisions', { topic: 'thresholds', decision: 'approved' })).status, 403);
});

test('TWG decisions are recorded against a template version; used templates are immutable', async () => {
  const r = await call('admin', 'POST', '/api/templates/HMIS-CM%401.0/decisions', { topic: 'hospitalWardModule', decision: 'deferred', detail: 'Pilot in 2 district hospitals first', meetingDate: '2026-12-15' });
  assert.equal(r.status, 200);
  const boot = await call('mentor.bo', 'GET', '/api/bootstrap');
  assert.equal(boot.body.templates['HMIS-CM@1.0'].twgDecisions[0].topic, 'hospitalWardModule');
  // visits store the template key; scores were computed under it
  const row = db.prepare("SELECT template_key, scores FROM visits WHERE id='11111111-0000-0000-0000-000000000001'").get();
  assert.equal(row.template_key, 'HMIS-CM@1.0'); assert.ok(JSON.parse(row.scores).overall);
});

test('CSV exports neutralise spreadsheet formulas', async () => {
  const v = fullVisit('11111111-0000-0000-0000-000000000006');
  v.assessment['C1.1'].findings = '=HYPERLINK("http://x")';
  const { visitContentHash } = await import('../shared/engine.js');
  v.signoff = { leadMentor: { name: 'M', method: 'acknowledgement', signedAt: 'x', contentHash: visitContentHash(v) }, facilityInCharge: { name: 'I', method: 'acknowledgement', signedAt: 'x', contentHash: visitContentHash(v) } };
  await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'csv1', baseRevision: 0, visit: v, intent: 'submit' });
  const r = await fetch(`${BASE}/api/export/items.csv`, { headers: { Authorization: `Bearer ${tok['dmeo.bo']}` } });
  const text = await r.text();
  assert.ok(text.includes(`"'=HYPERLINK(""http://x"")"`));
});

test('district dashboard includes indicators added at visits, grouped by DHIS2 data element or name', async () => {
  const rows = (a, b, c) => ['2026-08', '2026-09', '2026-10'].map((month) => ({ month, a, b, c }));
  const mk = (n, fac, extraIndicators) => ({ ...fullVisit(`22222222-0000-0000-0000-00000000000${n}`, fac), extraIndicators });
  const visits = [
    mk(1, 'fac-001', [{ id: 'x1', name: 'Malaria tested (RDT)', dataElement: 'fbfJHSPpUQD', rows: rows('100', '100', '100') },
      { id: 'x2', name: 'ANC 4th visit', rows: rows('40', '50', '50') }]),
    mk(2, 'fac-002', [{ id: 'x3', name: 'Malaria RDT tests', dataElement: 'fbfJHSPpUQD', rows: rows('10', '0', '0') },
      { id: 'x4', name: '  anc 4TH   visit ', rows: rows('50', '50', '') }]),
  ];
  for (const v of visits) {
    const r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: `dash-${v.id}`, baseRevision: 0, visit: v });
    assert.equal(r.status, 200);
    db.prepare("UPDATE visits SET status='submitted' WHERE id=?").run(v.id); // dashboards count submitted visits only
  }
  const d = (await call('dmeo.bo', 'GET', '/api/dashboard?district=Bo&quarter=2026-Q4')).body;
  const mal = d.addedIndicators.find((x) => x.dataElement === 'fbfJHSPpUQD');
  assert.equal(mal.facilities, 2); assert.equal(mal.visits, 2); assert.equal(mal.otherNames, 1);
  assert.equal(mal.valid, 3); assert.equal(mal.accurate, 3); assert.equal(mal.reviewFlags, 3);
  assert.equal(mal.bcCompared, 6); assert.equal(mal.bcMatch, 6);
  const anc = d.addedIndicators.find((x) => /anc 4th visit/i.test(x.name));
  assert.equal(anc.facilities, 2); assert.equal(anc.valid, 6); assert.equal(anc.accurate, 3); assert.equal(anc.overReported + anc.underReported, 3);
  assert.equal(d.addedIndicators.length, 2);
  const tracerValid = d.discrepancies.reduce((n, x) => n + x.valid, 0);
  assert.equal(d.discrepancyTotal.valid, tracerValid + mal.valid + anc.valid);
  // Kenema reviewer does not see Bo's added indicators
  const k = (await call('dmeo.kenema', 'GET', '/api/dashboard?quarter=2026-Q4')).body;
  assert.equal(k.addedIndicators.length, 0);
});

test('added indicators export: district filter, scope and validation', async () => {
  // uses the two Bo visits with added indicators from the dashboard test above
  const csv = async (u, qs) => { const r = await fetch(`${BASE}/api/export/added-indicators.csv${qs}`, { headers: { Authorization: `Bearer ${tok[u]}` } }); return { status: r.status, lines: (await r.text()).replace(/^﻿/, '').trim().split(/\r\n/) }; };
  const bo = await csv('admin', '?district=Bo');
  assert.equal(bo.status, 200);
  assert.ok(bo.lines[0].startsWith('visit_id,visit_status,district,'));
  assert.equal(bo.lines.length - 1, 12); // 2 visits x 2 indicators x 3 months
  assert.ok(bo.lines.slice(1).every((l) => l.split(',')[2] === 'Bo'));
  assert.ok(bo.lines.some((l) => l.includes('de:fbfJHSPpUQD')) && bo.lines.some((l) => l.includes('name:anc 4th visit')));
  assert.equal((await csv('admin', '?district=Kenema')).lines.length, 1); // header only
  assert.equal((await csv('dmeo.bo', '')).lines.length - 1, 12);
  assert.equal((await csv('dmeo.kenema', '?district=Bo')).status, 403);
  assert.equal((await csv('admin', '?district=Atlantis')).status, 400);
  assert.equal((await csv('dmeo.kenema', '')).lines.length, 1);
});

test('only national admins create mentor accounts and district assignments constrain access', async () => {
  const district = { username: 'New.Mentor', name: 'Test Mentor', role: 'mentor', districts: ['Bo'] };
  assert.equal((await fetch(BASE + '/api/accounts')).status, 401);
  for (const actor of ['mentor.bo', 'dmeo.bo', 'viewer']) {
    assert.equal((await call(actor, 'GET', '/api/accounts')).status, 403);
    assert.equal((await call(actor, 'POST', '/api/accounts', district)).status, 403);
  }
  for (const invalid of [
    { ...district, districts: [] }, { ...district, districts: ['Unknown'] },
    { ...district, role: 'national_admin' }, { ...district, role: 'national_mentor' }, { ...district, role: 'district_reviewer' },
    { ...district, role: 'dppi_reviewer', districts: ['Unknown'] },
  ]) assert.equal((await call('admin', 'POST', '/api/accounts', invalid)).status, 400);

  for (const input of [district, { ...district, username: 'national.new', role: 'national_mentor', districts: [] }]) {
    const created = await call('admin', 'POST', '/api/accounts', input);
    assert.equal(created.status, 200);
    const { account, password } = created.body;
    const login = await fetch(BASE + '/api/login', { method: 'POST', body: JSON.stringify({ username: account.username, password }) });
    assert.equal(login.status, 200);
    tok[account.username] = (await login.json()).token;
    const boot = await call(account.username, 'GET', '/api/bootstrap');
    assert.deepEqual(boot.body.user.districts, input.districts);
    assert.equal(boot.body.facilities.some((f) => f.district !== 'Bo'), input.role === 'national_mentor');
    assert.equal((await call(account.username, 'POST', '/api/accounts', district)).status, 403);
  }

  assert.equal((await call('admin', 'POST', '/api/accounts', { ...district, username: 'new.mentor' })).status, 409);
  const list = await call('admin', 'GET', '/api/accounts');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.accounts.find((a) => a.username === 'new.mentor'), {
    username: 'new.mentor', name: 'Test Mentor', role: 'mentor', districts: ['Bo'],
  });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity='user' AND event='created' AND user_id IS NOT NULL").get().n, 2);
});

test('national admins create DPPI reviewer accounts that can review visits', async () => {
  const created = await call('admin', 'POST', '/api/accounts', { username: 'me.specialist', name: 'M&E Specialist', role: 'dppi_reviewer', districts: [] });
  assert.equal(created.status, 200);
  assert.deepEqual(created.body.account, { username: 'me.specialist', name: 'M&E Specialist', role: 'dppi_reviewer', districts: [] });
  const login = await fetch(BASE + '/api/login', { method: 'POST', body: JSON.stringify({ username: 'me.specialist', password: created.body.password }) });
  assert.equal(login.status, 200);
  tok['me.specialist'] = (await login.json()).token;
  // no districts = whole country, but cannot create visits or accounts
  const boot = await call('me.specialist', 'GET', '/api/bootstrap');
  assert.ok(new Set(boot.body.facilities.map((f) => f.district)).size > 1);
  assert.equal((await call('me.specialist', 'POST', '/api/accounts', { username: 'x', name: 'x', role: 'mentor', districts: ['Bo'] })).status, 403);
  const v = fullVisit('11111111-0000-0000-0000-0000000000a1', 'fac-006');
  assert.equal((await call('me.specialist', 'PUT', `/api/visits/${v.id}`, { mutationId: 'r1', baseRevision: 0, visit: v })).status, 403);
  // a reviewer limited to Kenema cannot see Bo visits
  const ke = await call('admin', 'POST', '/api/accounts', { username: 'ke.specialist', name: 'Kenema Specialist', role: 'dppi_reviewer', districts: ['Kenema'] });
  assert.equal(ke.status, 200);
  tok['ke.specialist'] = (await (await fetch(BASE + '/api/login', { method: 'POST', body: JSON.stringify({ username: 'ke.specialist', password: ke.body.password }) })).json()).token;
  assert.equal((await call('ke.specialist', 'GET', '/api/visits/11111111-0000-0000-0000-000000000001')).status, 404);
  assert.ok((await call('ke.specialist', 'GET', '/api/visits')).body.every((x) => x.district === 'Kenema'));
  const list = (await call('admin', 'GET', '/api/accounts')).body.accounts;
  assert.equal(list.find((a) => a.username === 'me.specialist').role, 'dppi_reviewer');
});

test('the newest validated template (v1.2) is active for new visits; drafts may move template, returned visits may not', async () => {
  const boot = await call('mentor.bo', 'GET', '/api/bootstrap');
  assert.equal(boot.body.activeTemplateKey, 'HMIS-CM@1.2');
  assert.equal(boot.body.templates['HMIS-CM@1.2'].status, 'approved');
  assert.deepEqual(boot.body.templates['HMIS-CM@1.2'].tracers.map((t) => t.code), ['DV1', 'DV2', 'DV3', 'DV4', 'DV6', 'DV7']);
  assert.ok(!/draft/i.test(boot.body.templates['HMIS-CM@1.0'].versionLabel));
  const v = fullVisit('11111111-0000-0000-0000-0000000000b1');
  let r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'u1', baseRevision: 0, visit: v });
  assert.equal(r.status, 200);
  delete v.assessment['C2.4']; v.templateKey = 'HMIS-CM@1.1';
  r = await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'u2', baseRevision: 1, visit: v });
  assert.equal(r.status, 200);
  const row = db.prepare('SELECT template_key, scores FROM visits WHERE id=?').get(v.id);
  assert.equal(row.template_key, 'HMIS-CM@1.1');
  assert.equal(JSON.parse(row.scores).domains.find((d) => d.code === 'C2').max, 6);
  // a returned visit keeps the template it was submitted under
  db.prepare("UPDATE visits SET status='returned' WHERE id=?").run(v.id);
  v.templateKey = 'HMIS-CM@1.0';
  assert.equal((await call('mentor.bo', 'PUT', `/api/visits/${v.id}`, { mutationId: 'u3', baseRevision: 2, visit: v })).status, 409);
});

test('an existing server with draft v1.0 active switches new visits to the newest validated template on start', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hmis-tpl-')), 't.db');
  const first = createApp({ dbFile: file });
  first.db.prepare("UPDATE templates SET active=0").run();
  // as before this release: v1.0 stored as a draft and already used by a visit
  const old = JSON.parse(first.db.prepare("SELECT json FROM templates WHERE key='HMIS-CM@1.0'").get().json);
  first.db.prepare("UPDATE templates SET active=1, status='draft', json=? WHERE key='HMIS-CM@1.0'").run(JSON.stringify({ ...old, status: 'draft', versionLabel: 'Version 1.0 (Draft for validation) — December 2026' }));
  seed(first.db);
  first.db.prepare("INSERT INTO visits(id,facility_id,template_key,status,revision,created_by,data,created_at,updated_at) VALUES('t1','fac-001','HMIS-CM@1.0','approved',1,'u-admin','{}','x','x')").run();
  first.db.close?.();
  const second = createApp({ dbFile: file });
  assert.equal(second.db.prepare('SELECT key FROM templates WHERE active=1').get().key, 'HMIS-CM@1.2');
  assert.equal(second.db.prepare("SELECT status FROM templates WHERE key='HMIS-CM@1.0'").get().status, 'retired');
  const kept = JSON.parse(second.db.prepare("SELECT json FROM templates WHERE key='HMIS-CM@1.0'").get().json);
  assert.equal(kept.versionLabel, 'Version 1.0 — December 2026');
  assert.ok(kept.domains.flatMap((d) => d.items).some((i) => i.code === 'C2.4')); // items of a used template never change
  second.db.close?.();
});

test('rounds and targets: national admins set them (mentors, DHMT and viewers cannot); the dashboard shows coverage against targets', async () => {
  const body = { name: 'Round 1 — 2026-Q4', startDate: '2026-10-01', endDate: '2026-12-31', notes: 'Pilot round',
    targets: { Bo: { targetFacilities: 2, targetMentees: 10 }, Kenema: { targetFacilities: 1, targetMentees: null } } };
  for (const actor of ['mentor.bo', 'dmeo.bo', 'viewer']) assert.equal((await call(actor, 'POST', '/api/rounds', body)).status, 403);
  for (const bad of [{ ...body, name: '' }, { ...body, endDate: '2026-09-01' }, { ...body, startDate: 'soon' },
    { ...body, targets: { Atlantis: { targetFacilities: 1 } } }, { ...body, targets: { Bo: { targetFacilities: -1 } } },
    { ...body, targets: { Bo: { targetFacilities: 1.5 } } }, { ...body, targets: { Bo: { targetFacilities: 99999 } } }])
    assert.equal((await call('admin', 'POST', '/api/rounds', bad)).status, 400);
  const created = await call('admin', 'POST', '/api/rounds', body);
  assert.equal(created.status, 200);
  const id = created.body.id;
  assert.deepEqual(created.body.targets.Bo, { targetFacilities: 2, targetMentees: 10 });
  assert.equal((await call('admin', 'POST', '/api/rounds', { ...body, name: 'round 1 — 2026-q4' })).status, 409);
  // everyone can read rounds to pick one on the dashboard
  const list = await call('mentor.bo', 'GET', '/api/rounds');
  assert.equal(list.status, 200); assert.ok(list.body.rounds.some((r) => r.id === id)); assert.ok(list.body.facilitiesByDistrict.Bo > 0);
  // dashboard for the round: visit counts from completed visits dated in the round, compared with targets
  const d = (await call('dppi', 'GET', `/api/dashboard?round=${id}`)).body;
  assert.equal(d.round.name, 'Round 1 — 2026-Q4'); assert.equal(d.period.start, '2026-10-01');
  const bo = d.coverage.find((c) => c.district === 'Bo');
  const expected = db.prepare("SELECT COUNT(DISTINCT v.facility_id) n FROM visits v JOIN facilities f ON f.id=v.facility_id WHERE f.district='Bo' AND v.status!='draft' AND v.visit_date BETWEEN '2026-10-01' AND '2026-12-31'").get().n;
  assert.ok(expected > 0);
  assert.equal(bo.facilitiesVisited, expected); assert.equal(bo.targetFacilities, 2);
  assert.equal(bo.targetAchievedPct, expected / 2); assert.equal(bo.targetCoveragePct, 2 / bo.facilities);
  assert.equal(bo.targetMentees, 10); assert.equal(bo.menteesAchievedPct, bo.mentees / 10);
  assert.equal(d.coverage.find((c) => c.district === 'Kenema').targetMentees, null);
  assert.equal(d.coverageTotal.targetFacilities, 3);
  // a district user only sees their own district, with its target
  const dk = (await call('dmeo.kenema', 'GET', `/api/dashboard?round=${id}`)).body;
  assert.deepEqual(dk.coverage.map((c) => c.district), ['Kenema']); assert.equal(dk.coverage[0].targetFacilities, 1);
  // edit replaces the targets; quarter view still works without targets
  const edited = await call('admin', 'PUT', `/api/rounds/${id}`, { ...body, targets: { Bo: { targetFacilities: 1 } } });
  assert.equal(edited.status, 200); assert.deepEqual(Object.keys(edited.body.targets), ['Bo']);
  const dq = (await call('admin', 'GET', '/api/dashboard?quarter=2026-Q4')).body;
  assert.equal(dq.round, null); assert.equal(dq.coverage[0].targetFacilities, null);
  assert.equal((await call('admin', 'GET', '/api/dashboard?quarter=Q4')).status, 400);
  assert.equal((await call('mentor.bo', 'DELETE', `/api/rounds/${id}`)).status, 403);
  assert.equal((await call('admin', 'DELETE', `/api/rounds/${id}`)).status, 200);
  assert.equal((await call('admin', 'GET', `/api/dashboard?round=${id}`)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM round_targets WHERE round_id=?').get(id).n, 0);
  const events = db.prepare("SELECT event FROM audit_log WHERE entity='round' AND entity_id=? ORDER BY id").all(id).map((e) => e.event);
  assert.deepEqual(events, ['created', 'updated', 'deleted']);
});

test('DPPI reviewers set targets: country-wide reviewers fully; district-limited reviewers only their districts', async () => {
  // country-wide reviewer: create, edit, delete
  const body = { name: 'Reviewer round', startDate: '2027-01-01', endDate: '2027-03-31', targets: { Bo: { targetFacilities: 2, targetMentees: 9 }, Kenema: { targetFacilities: 1 } } };
  const c = await call('dppi', 'POST', '/api/rounds', body);
  assert.equal(c.status, 200);
  const id = c.body.id;
  assert.equal((await call('dppi', 'PUT', `/api/rounds/${id}`, { ...body, name: 'Reviewer round 1' })).body.name, 'Reviewer round 1');
  // district-limited reviewer (Kenema only)
  const acct = await call('admin', 'POST', '/api/accounts', { username: 'kn.reviewer', name: 'Kenema Reviewer', role: 'dppi_reviewer', districts: ['Kenema'] });
  tok['kn.reviewer'] = (await (await fetch(`${BASE}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'kn.reviewer', password: acct.body.password }) })).json()).token;
  assert.equal((await call('kn.reviewer', 'POST', '/api/rounds', body)).status, 403);
  assert.equal((await call('kn.reviewer', 'PUT', `/api/rounds/${id}`, { targets: { Bo: { targetFacilities: 1 } } })).status, 403);
  const k = await call('kn.reviewer', 'PUT', `/api/rounds/${id}`, { name: 'Renamed', startDate: '2020-01-01', endDate: '2020-01-02', targets: { Kenema: { targetFacilities: 2, targetMentees: 20 } } });
  assert.equal(k.status, 200);
  assert.equal(k.body.name, 'Reviewer round 1'); assert.equal(k.body.startDate, '2027-01-01'); // name and dates unchanged
  assert.deepEqual(k.body.targets.Kenema, { targetFacilities: 2, targetMentees: 20 });
  assert.deepEqual(k.body.targets.Bo, { targetFacilities: 2, targetMentees: 9 }); // other districts kept
  // clearing their own district leaves the others
  const cleared = await call('kn.reviewer', 'PUT', `/api/rounds/${id}`, { targets: {} });
  assert.deepEqual(Object.keys(cleared.body.targets), ['Bo']);
  assert.equal((await call('kn.reviewer', 'DELETE', `/api/rounds/${id}`)).status, 403);
  for (const actor of ['mentor.bo', 'dmeo.bo', 'viewer']) assert.equal((await call(actor, 'PUT', `/api/rounds/${id}`, body)).status, 403);
  assert.equal((await call('dppi', 'DELETE', `/api/rounds/${id}`)).status, 200);
});
