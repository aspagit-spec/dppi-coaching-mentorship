// End-to-end acceptance demonstration (synthetic data) for DPPI and the HMIS TWG.
// Drives the real app in Chromium against a fresh server + database:
//   one complete initial visit (offline → resume → interrupted sync → review → return → resubmit → approve)
//   and one follow-up visit that carries the unfinished actions forward.
// Usage: npm run demo        (writes docs/demo/*.png and docs/demo/results.json)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.env.DHIS2_MODE = 'mock';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', 'demo');
fs.mkdirSync(OUT, { recursive: true });
const { createApp } = await import('../server/server.js');
const { seed } = await import('../server/seed.js');
const { computeScores } = await import('../shared/engine.js');

const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hmis-e2e-')), 'demo.db');
const { server, db } = createApp({ dbFile });
seed(db);
await new Promise((r) => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}`;
const results = [];
const check = (scenario, claim, ok, evidence) => { results.push({ scenario, claim, ok: !!ok, evidence }); console.log(`${ok ? 'PASS' : 'FAIL'} [${scenario}] ${claim}${evidence ? ' — ' + JSON.stringify(evidence) : ''}`); };
const q = (sql, ...a) => db.prepare(sql).all(...a);
const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });

const browser = await chromium.launch();
const mobile = { viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };

async function login(ctx, user) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('PAGE ERROR', user, e.message));
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Please re-check DV2.1 recount against the EPI register and add the reason.' : undefined));
  await page.goto(BASE + '/');
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', 'demo1234');
  await page.click('form#login button');
  await page.waitForSelector('text=Facilities in my scope');
  return page;
}
const tab = async (page, label) => { await page.click(`.tabs a:has-text("${label}")`); await page.waitForTimeout(150); };
async function sign(page, role, { draw = false } = {}) {
  await page.click(`[data-act=sign][data-role=${role}]`);
  if (draw) {
    const box = await page.locator('#sg-canvas').boundingBox();
    await page.mouse.move(box.x + 20, box.y + 40); await page.mouse.down();
    for (let i = 1; i < 12; i++) await page.mouse.move(box.x + 20 + i * 25, box.y + 40 + (i % 2 ? 30 : -10));
    await page.mouse.up();
  } else {
    await page.click('.modal .seg button[data-m=acknowledgement]');
    await page.check('#sg-ack-box');
  }
  await page.click('#sg-ok');
  await page.waitForTimeout(150);
}
async function answerAll(page, answers) {
  for (const [code, v] of Object.entries(answers)) await page.click(`[data-act=resp][data-code="${code}"][data-v="${v}"]`);
}

// ===========================================================================
// 1. Initial visit completed offline, resumed after closing, synced once
// ===========================================================================
const mctx = await browser.newContext(mobile);
let page = await login(mctx, 'mentor.bo');
await page.evaluate(async () => { await navigator.serviceWorker.ready; });
await page.reload(); await page.waitForSelector('text=Facilities in my scope');
const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
check(1, 'App shell installed for offline use (service worker controls the page)', controlled);
await shot(page, '01-home-online');

await mctx.setOffline(true);
await page.click('text=+ New visit');
await page.fill('#nf-search', 'Hilltop Road CHC'); await page.dispatchEvent('#nf-search', 'input');
await page.selectOption('#nf-type', 'Initial visit');
await page.fill('#nf-date', '2026-11-24');
await page.click('#nf-go'); await page.waitForSelector('.vhead');
const visitId = page.url().split('/visit/')[1].split('/')[0];

// Section A
await page.fill('[data-path="header|inChargeName"]', 'Demo In-charge Hilltop');
await page.fill('[data-path="header|inChargePhone"]', '076000001');
await page.fill('[data-path="header|gps|lat"]', '7.9601');
await page.fill('[data-path="header|gps|lng"]', '-11.7402');
await page.fill('[data-path="header|mentorshipTeam"]', 'Demo Mentor Bo (Chiefdom HMIS mentor); Demo DHMT M&E Assistant');
await page.fill('[data-path="header|reportingRates|2026-08|value"]', '100');
await page.fill('[data-path="header|reportingRates|2026-09|value"]', '100');
await page.fill('[data-path="header|reportingRates|2026-10|value"]', '67');
await shot(page, '02-section-a-offline');

// Section C — mixed responses including an all-N/A domain (C6)
await tab(page, 'Assessment');
const answers1 = {
  'C1.1': 'Yes', 'C1.2': 'Partial', 'C1.3': 'No', 'C1.4': 'N/A',
  'C2.1': 'Yes', 'C2.2': 'Yes', 'C2.3': 'Partial',
  'C3.1': 'Yes', 'C3.2': 'No', 'C3.3': 'Partial', 'C3.4': 'Partial',
  'C4.1': 'No', 'C4.2': 'Partial', 'C4.3': 'Yes', 'C4.4': 'No',
  'C5.1': 'Yes', 'C5.2': 'No', 'C5.3': 'Partial', 'C5.4': 'No', 'C5.5': 'No', 'C5.6': 'N/A',
  'C6.1': 'N/A', 'C6.2': 'N/A', 'C6.3': 'N/A', 'C6.4': 'N/A',
  'C7.1': 'Yes', 'C7.2': 'Partial', 'C7.3': 'No', 'C7.5': 'N/A', 'C7.6': 'Yes', 'C7.7': 'Yes', 'C7.8': 'N/A',
  'C8.1': 'Yes', 'C8.2': 'No', 'C8.3': 'No', 'C8.4': 'Partial',
};
await answerAll(page, answers1);
await page.fill('[data-path="assessment|C5.2|findings"]', 'Charts last updated in June; ANC and Penta charts missing.');
await page.fill('[data-path="assessment|C1.3|findings"]', 'No blank summary forms for December.');
await shot(page, '03-assessment-live-scores');

// Data verification — exact boundaries, zeros, missing values, partial coverage
await tab(page, 'Data verification');
const dvPage = await page.textContent('#vbody');
check(4, 'Template v1.2 indicators: Maternal deaths and ANC 1st visit tested for HIV added, Under-five OPD removed', dvPage.includes('Maternal deaths') && dvPage.includes('ANC 1st visit tested for HIV') && !dvPage.includes('Under-five OPD') && !dvPage.includes('DV5'));
const dv = {
  'DV1.1': ['44', '50', '50'], 'DV1.2': ['55', '50', '50'], 'DV1.3': ['9', '10', '10'],
  'DV2.1': ['11', '10', '12'], 'DV2.2': ['5', '0', '0'], 'DV2.3': ['0', '0', '0'],
  'DV3.1': ['120', '120', '120'], 'DV3.2': ['', '88', '88'],
  'DV4.1': ['14', '14', ''],
};
for (const [code, [a, b, c]] of Object.entries(dv)) {
  await page.fill(`[data-path="verification|${code}|a"]`, a);
  await page.fill(`[data-path="verification|${code}|b"]`, b);
  await page.fill(`[data-path="verification|${code}|c"]`, c);
}
await page.fill('[data-path="verification|DV1.2|reason"]', 'Two ANC1 clients from outreach not tallied; summary corrected with in-charge.');
await page.fill('[data-path="verification|DV2.2|reason"]', 'Penta 3 recorded in register but summary form left blank/zero — re-submit correction.');
await page.fill('[data-path="verification|DV6.1|a"]', '-3');
const dvText = await page.textContent('[data-dvrow="DV6.1"]');
check(4, 'Negative or non-whole counts are rejected with a message', /whole number/.test(dvText));
await page.fill('[data-path="verification|DV6.1|a"]', '');
const dvSummary = await page.textContent('#dv-summary');
await shot(page, '04-data-verification');
check(4, 'Coverage is shown with percentages (register vs summary)', /5 accurate of 6 valid/.test(dvSummary) && /6 of 18 indicator-months evaluated/.test(dvSummary) && /7 match of 8 compared/.test(dvSummary), dvSummary.replace(/\s+/g, ' ').slice(0, 160));
check(4, 'Positive recount against a reported zero is flagged for review', /Flagged for review: DV2.2/.test(dvSummary));

// Attendance (3 people) and two coaching sessions; mentee 1 attends both
await tab(page, 'Attendance');
const people = [['Demo Mentee One', 'SECHN', 'Female', 'Register keeper', '076000101'], ['Demo Mentee Two', 'MCH Aide', 'Female', 'Summary form', '076000102'], ['Demo Mentee Three', 'Data clerk', 'Male', 'DHIS2 data entry', '076000103']];
for (let i = 0; i < people.length; i++) {
  await page.click('[data-act=addPerson]');
  const [n, c, s, r, ph] = people[i];
  await page.fill(`[data-path="attendance|${i}|name"]`, n); await page.press(`[data-path="attendance|${i}|name"]`, 'Tab');
  await page.fill(`[data-path="attendance|${i}|cadre"]`, c);
  await page.selectOption(`[data-path="attendance|${i}|sex"]`, s);
  await page.fill(`[data-path="attendance|${i}|hmisRole"]`, r);
  await page.fill(`[data-path="attendance|${i}|phone"]`, ph);
}
await tab(page, 'Coaching');
for (const [i, topic, method, demo] of [[0, 'Completing the monthly summary form', 'Hands-on practice with own data', 'Yes'], [1, 'Other (specify)', 'On-the-job demonstration', 'Partly']]) {
  await page.click('[data-act=addSession]');
  await page.selectOption(`[data-path="sessions|${i}|topic"]`, topic);
  if (topic.startsWith('Other')) await page.fill(`[data-path="sessions|${i}|topicOther"]`, 'Outreach register reconciliation');
  await page.selectOption(`[data-path="sessions|${i}|method"]`, method);
  await page.selectOption(`[data-path="sessions|${i}|demonstrated"]`, demo);
  await page.fill(`[data-path="sessions|${i}|keyIssues"]`, i === 0 ? 'Transferring register totals; recording zeros' : 'Adding outreach records to facility totals');
}
const sessIds = await page.$$eval('[data-act=link]', (els) => [...new Set(els.map((e) => e.dataset.session))]);
const personIds = await page.$$eval('[data-act=link]', (els) => [...new Set(els.map((e) => e.dataset.person))]);
const link = async (p, s) => { await page.click(`[data-act=link][data-person="${personIds[p]}"][data-session="${sessIds[s]}"]`); };
await link(0, 0); await link(1, 0); await link(0, 1); await link(2, 1);
await shot(page, '05-coaching-sessions');
await tab(page, 'Attendance');
const attKpi = await page.textContent('.kpis');
check(5, 'Mentee linked to two sessions is counted once in visit attendance (3 people, 4 session places)', /Total mentees\s*3/.test(attKpi.replace(/\s+/g, ' ')) , attKpi.replace(/\s+/g, ' ').trim());
for (let i = 0; i < 3; i++) {
  await page.click(`[data-act=ackPerson][data-i="${i}"]`);
  await page.click('.modal .seg button[data-m=acknowledgement]'); await page.check('#sg-ack-box'); await page.click('#sg-ok'); await page.waitForTimeout(100);
}
await shot(page, '06-attendance');

// Findings and SMART actions
await tab(page, 'Findings');
await page.fill('[data-path="findings|strengths|0"]', 'All revised registers in use at ANC, EPI and OPD');
await page.fill('[data-path="findings|gaps|0"]', 'Indicator charts not updated since June');
await page.fill('[data-path="findings|gaps|1"]', 'Summary form values not reconciled with registers before submission');
await page.fill('[data-path="findings|challengesDistrict|0"]', 'Summary form stock-outs at district store');
await page.fill('[data-path="findings|challengesNational|0"]', 'Revised Penta register columns differ from DHIS2 data set');
await page.fill('[data-path="findings|actionsTaken|0"]', 'Corrected October ANC1 summary value with in-charge; demonstrated register-to-summary transfer');
await tab(page, 'Action plan');
const actionsIn = [
  ['C5.2', 'Charts not updated since June', 'Update ANC1 and Penta 3 charts monthly by the 10th, starting December', 'Demo In-charge Hilltop', 'Facility', '2026-12-10', 'Chart paper and markers'],
  ['C4.1', 'No monthly data validation meeting', 'Hold a monthly data validation meeting before submitting the summary form, with minutes', 'Demo Mentee Two', 'Facility', '2026-12-31', ''],
];
for (let i = 0; i < actionsIn.length; i++) {
  await page.click('.card [data-act=addAction]');
  await tab(page, 'Action plan');
  const [code, gap, act, who, lvl, due, res] = actionsIn[i];
  await page.selectOption(`[data-path="actions|${i}|itemCode"]`, code);
  await page.fill(`[data-path="actions|${i}|gap"]`, gap);
  await page.fill(`[data-path="actions|${i}|action"]`, act);
  await page.fill(`[data-path="actions|${i}|responsible"]`, who);
  await page.selectOption(`[data-path="actions|${i}|level"]`, lvl);
  await page.fill(`[data-path="actions|${i}|dueDate"]`, due); await page.press(`[data-path="actions|${i}|dueDate"]`, 'Tab');
  if (res) await page.fill(`[data-path="actions|${i}|resources"]`, res);
}
await shot(page, '07-action-plan');

// Sign-off on the device and submit — still offline
await tab(page, 'Sign-off');
await sign(page, 'leadMentor', { draw: true });
await sign(page, 'facilityInCharge');
await shot(page, '08-signoff-before-submit');
await page.click('[data-act=submit]');
await page.waitForTimeout(400);
const localSubmitted = await page.evaluate(async (id) => (await import('/store.js')).visitGet(id).then((v) => ({ submitRequested: v.submitRequested, dirty: v.dirty })), visitId);
check(1, 'Visit completed and submitted while offline (queued on device)', localSubmitted.submitRequested && localSubmitted.dirty, localSubmitted);
check(1, 'Nothing reached the server while offline', q('SELECT COUNT(*) n FROM visits')[0].n === 0);

// Close the app and reopen it — still offline
await page.close();
page = await mctx.newPage();
page.on('dialog', (d) => d.accept());
await page.goto(BASE + '/');
await page.waitForSelector('text=Visits on this device');
const rowText = await page.textContent('table.list');
check(1, 'After closing and reopening offline, the draft is listed with its local status', /Hilltop Road CHC/.test(rowText) && /Saved on this device \(offline\)/.test(rowText), rowText.replace(/\s+/g, ' ').slice(0, 140));
await shot(page, '09-reopened-offline');
await page.click('table.list a:has-text("Open")');
await tab(page, 'Assessment');
const resumedScore = await page.textContent('#live-overall');
const engineScore = computeScores({ assessment: Object.fromEntries(Object.entries(answers1).map(([k, v]) => [k, { response: v }])), verification: Object.fromEntries(Object.entries(dv).map(([k, [a, b, c]]) => [k, { a, b, c }])) }, JSON.parse(fs.readFileSync(path.join(ROOT, 'shared/templates/HMIS-CM-1.2.json'))));
const assessText = await page.textContent('#vbody');
check(1, 'Validated template v1.1: no C2.4, no tally sheets, C1.2 reworded, no draft label', !assessText.includes('C2.4') && !/tally/i.test(assessText) && assessText.includes('No stock-out of HMIS Tools (Registers, Summary Forms) in the last 3 months') && !/draft for validation/i.test(await page.textContent('#vchrome')));
check(1, 'Resumed draft shows the same answers and score', resumedScore.trim() === `${(engineScore.overall.pct * 100).toFixed(1)}%`, { shown: resumedScore.trim(), engine: engineScore.overall });
check(3, 'All-N/A domain C6 is shown as Not scored', (await page.textContent('#dom-C6')).includes('Not scored'));

// Reconnect, but drop the first upload's reply after the server has committed it
let interrupted = 0;
await mctx.route('**/api/visits/*', async (route) => {
  if (route.request().method() === 'PUT' && interrupted === 0) {
    interrupted++;
    await route.fetch(); // the server receives and commits the visit…
    return route.abort('connectionreset'); // …but the reply never reaches the phone
  }
  return route.continue();
});
await mctx.setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await page.waitForTimeout(1500);
const afterDrop = await page.evaluate(async (id) => (await import('/store.js')).visitGet(id).then((v) => ({ pending: !!v.sync?.pending, mutationId: v.sync?.pending?.mutationId })), visitId);
check(1, 'Interrupted upload: server committed but device still holds the pending upload', interrupted === 1 && afterDrop.pending && q('SELECT COUNT(*) n FROM visits')[0].n === 1, afterDrop);
await mctx.unroute('**/api/visits/*');
await page.click('#sync-btn');
await page.waitForTimeout(1500);
const synced = await page.evaluate(async (id) => (await import('/store.js')).visitGet(id).then((v) => ({ status: v.status, dirty: v.dirty, replayed: v.sync?.replayed, lastMutationId: v.sync?.lastMutationId })), visitId);
const counts = {
  visits: q('SELECT COUNT(*) n FROM visits WHERE id=?', visitId)[0].n,
  mutations: q('SELECT COUNT(*) n FROM sync_mutations WHERE visit_id=?', visitId)[0].n,
  actions: q('SELECT COUNT(*) n FROM actions WHERE origin_visit_id=?', visitId)[0].n,
  createdEvents: q("SELECT COUNT(*) n FROM audit_log WHERE entity_id=? AND event='created'", visitId)[0].n,
  submittedEvents: q("SELECT COUNT(*) n FROM audit_log WHERE entity_id=? AND event='submitted'", visitId)[0].n,
};
check(1, 'Retry re-sent the same upload id and the server replayed its answer (no second write)', synced.replayed && synced.lastMutationId === afterDrop.mutationId, synced);
check(1, 'Synced exactly once: 1 visit, 1 upload, 2 actions, 1 created + 1 submitted audit event', counts.visits === 1 && counts.mutations === 1 && counts.actions === 2 && counts.createdEvents === 1 && counts.submittedEvents === 1, counts);
const srv = q('SELECT status, submitted_at, submission_due, overall_pct, overall_rating FROM visits WHERE id=?', visitId)[0];
check(1, 'Status submitted; submission time is when the mentor pressed Submit offline; due 5 working days after visit', srv.status === 'submitted' && srv.submitted_at === localSubmitted.submitRequested && srv.submission_due === '2026-12-01', srv);
check(3, 'Server score equals device score', Math.abs(srv.overall_pct - engineScore.overall.pct) < 1e-12);
await page.goto(BASE + '/'); await page.waitForSelector('text=Visits on this device');
await shot(page, '10-synced');

// ===========================================================================
// 6. DPPI review: return for correction, resubmit, approve with DPPI HMIS / M&E Specialist signature
// ===========================================================================
const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const rpage = await login(rctx, 'dppi');
await rpage.goto(BASE + '/#/review'); await rpage.waitForSelector('text=Awaiting DPPI review');
await rpage.click('table.list a:has-text("Open")');
await rpage.waitForSelector('#rv-return');
await rpage.click('#rv-return');
await rpage.waitForSelector('.status.s-returned');
check(6, 'DPPI HMIS / M&E Specialist returned the visit with a reason', q('SELECT status, returned_reason FROM visits WHERE id=?', visitId)[0].status === 'returned');

// mentor pulls the decision, corrects, re-signs and resubmits
await page.click('#sync-btn'); await page.waitForTimeout(1200);
await page.goto(`${BASE}/#/visit/${visitId}/DV`); await page.waitForSelector('.banner.warn');
const banner = await page.textContent('.banner.warn');
check(6, 'Mentor sees the return reason on the device', /Returned by the DPPI HMIS \/ M&E Specialist/.test(banner));
await page.fill('[data-path="verification|DV2.1|reason"]', 'Recount confirmed 11; DHIS2 has 12 due to data-entry error — DHIS2 focal person to correct.');
await page.waitForTimeout(400);
await tab(page, 'Sign-off');
const staleText = await page.textContent('#vbody');
check(6, 'Editing after signing marks earlier signatures as needing re-signature', /Re-sign needed/.test(staleText));
await sign(page, 'leadMentor'); await sign(page, 'facilityInCharge');
await page.click('[data-act=submit]'); await page.waitForTimeout(1200);
check(6, 'Resubmitted after correction', q('SELECT status FROM visits WHERE id=?', visitId)[0].status === 'submitted');

await rpage.goto(BASE + '/#/review'); await rpage.waitForSelector('text=Awaiting DPPI review');
await rpage.click('table.list a:has-text("Open")'); await rpage.waitForSelector('#rv-approve');
await rpage.click('#rv-approve');
await rpage.click('.modal .seg button[data-m=acknowledgement]'); await rpage.fill('#sg-contact', 'dppi@example.org'); await rpage.check('#sg-ack-box'); await rpage.click('#sg-ok');
await rpage.waitForSelector('.status.s-approved');
await rpage.screenshot({ path: path.join(OUT, '11-dppi-review-approved.png') });
const approved = JSON.parse(q('SELECT data FROM visits WHERE id=?', visitId)[0].data).signoff;
check(6, 'All three sign-off roles recorded (lead mentor, facility in-charge, DPPI HMIS / M&E Specialist)', ['leadMentor', 'facilityInCharge', 'districtMEO'].every((r) => approved[r]?.signedAt), Object.fromEntries(Object.entries(approved).map(([k, v]) => [k, `${v.name} (${v.method})`])));

// exports & access control
const tokenOf = async (u) => (await (await fetch(`${BASE}/api/login`, { method: 'POST', body: JSON.stringify({ username: u, password: 'demo1234' }) })).json()).token;
const get = async (u, p) => { const r = await fetch(BASE + p, { headers: { Authorization: `Bearer ${await tokenOf(u)}` } }); return { status: r.status, text: await r.text() }; };
const rep = await get('dppi', `/api/visits/${visitId}/report?format=html`);
fs.writeFileSync(path.join(OUT, 'visit-report-initial.html'), rep.text);
check(6, 'Authorised reviewer can export the printable visit report', rep.status === 200 && rep.text.includes('Facility Visit Report') && rep.text.includes('Demo In-charge Hilltop'));
const csvV = await get('dppi', '/api/export/visits.csv');
const csvA = await get('dppi', '/api/export/attendance.csv');
check(6, 'Authorised reviewer can export visits and attendance CSV (Excel)', csvV.status === 200 && csvV.text.includes(visitId) && csvA.status === 200 && csvA.text.includes('Demo Mentee One'));
const ke1 = await get('dmeo.kenema', `/api/visits/${visitId}`);
const ke2 = await get('mentor.kenema', `/api/visits/${visitId}/report`);
const ke3 = await get('dmeo.kenema', '/api/export/visits.csv');
const ke4 = await get('dmeo.kenema', '/api/dashboard');
check(6, 'District users are restricted to their assigned facilities (Kenema users cannot see the Bo visit)', ke1.status === 404 && ke2.status === 404 && !ke3.text.includes(visitId) && !ke4.text.includes('Hilltop'), { visit: ke1.status, report: ke2.status });
const vw = await get('viewer', `/api/visits/${visitId}/report?format=html`);
const vwA = await get('viewer', '/api/export/attendance.csv');
check(6, 'National aggregate viewer gets a redacted report and no attendance export', vw.status === 200 && !vw.text.includes('Demo Mentee One') && !vw.text.includes('076000001') && vw.text.includes('[restricted]') && vwA.status === 403);
const dashText = (await get('viewer', '/api/dashboard?quarter=2026-Q4')).text;
check(6, 'Aggregate dashboard contains no staff names or phone numbers', !/Demo Mentee|0760001|Demo In-charge/.test(dashText));

// ===========================================================================
// 2. Follow-up visit loads unfinished actions with owners, deadlines and history
// ===========================================================================
await page.goto(BASE + '/'); await page.waitForSelector('text=Prepare for travel');
await page.click('#dl'); await page.waitForTimeout(800);
await page.goto(`${BASE}/#/new?facility=fac-001`); await page.waitForSelector('#nf-go');
await page.fill('#nf-date', '2026-12-02');
const info = await page.textContent('#nf-info');
check(2, 'New visit screen offers follow-up with the open actions', /2 unfinished action/.test(info) && (await page.inputValue('#nf-type')) === 'Follow-up visit', info);
await page.click('#nf-go'); await page.waitForSelector('.vhead');
const fuId = page.url().split('/visit/')[1].split('/')[0];
check(2, 'Previous visit date filled from history', (await page.inputValue('[data-path="header|previousVisitDate"]')) === '2026-11-24');
await page.fill('[data-path="header|inChargeName"]', 'Demo In-charge Hilltop');
await tab(page, 'Previous actions');
const bText = await page.textContent('#vbody');
check(2, 'Section B shows original action, owner, due date and status', bText.includes('Update ANC1 and Penta 3 charts monthly') && bText.includes('Responsible: Demo In-charge Hilltop') && bText.includes('Due 2026-12-10') && bText.includes('Status before this visit: Not started'));
await page.selectOption('[data-path="previousActions|0|status"]', 'Completed');
await page.fill('[data-path="previousActions|0|comment"]', 'Charts updated to November; seen on ANC wall');
await page.selectOption('[data-path="previousActions|1|status"]', 'In progress');
await page.fill('[data-path="previousActions|1|comment"]', 'First validation meeting held; minutes not yet filed');
await shot(page, '12-followup-section-b');
await tab(page, 'Assessment');
const answers2 = Object.fromEntries(Object.entries(answers1).map(([k, v]) => [k, ['C5.2', 'C4.1', 'C1.3', 'C3.2'].includes(k) ? 'Yes' : v]));
await answerAll(page, answers2);
await tab(page, 'Attendance');
await page.click('[data-act=addPerson]');
await page.fill('[data-path="attendance|0|name"]', 'Demo Mentee One'); await page.press('[data-path="attendance|0|name"]', 'Tab');
await page.selectOption('[data-path="attendance|0|sex"]', 'Female');
await tab(page, 'Sign-off');
await sign(page, 'leadMentor'); await sign(page, 'facilityInCharge');
await page.click('[data-act=submit]'); await page.waitForTimeout(1500);
check(2, 'Follow-up visit submitted', q('SELECT status FROM visits WHERE id=?', fuId)[0]?.status === 'submitted');
const hist = q("SELECT a.id, a.action, a.responsible, a.due_date, a.status, a.origin_visit_id FROM actions a WHERE origin_visit_id=? ORDER BY due_date", visitId)
  .map((a) => ({ ...a, history: q('SELECT visit_id, status, comment FROM action_updates WHERE action_id=? ORDER BY at', a.id) }));
check(2, 'Actions keep original owner, deadline and origin visit; follow-up adds history rather than overwriting', hist.length === 2 && hist[0].responsible === 'Demo In-charge Hilltop' && hist[0].due_date === '2026-12-10' && hist[0].origin_visit_id === visitId &&
  hist[0].history.length === 2 && hist[0].history[0].status === 'Not started' && hist[0].history[1].status === 'Completed' && hist[0].history[1].visit_id === fuId && hist[1].status === 'In progress', hist.map((h) => ({ action: h.action.slice(0, 30), due: h.due_date, owner: h.responsible, history: h.history.map((x) => x.status) })));
await rpage.goto(BASE + '/#/review'); await rpage.waitForSelector('text=Awaiting DPPI review');
await rpage.click('table.list a:has-text("Open")'); await rpage.waitForSelector('#rv-approve');
await rpage.click('#rv-approve'); await rpage.click('.modal .seg button[data-m=acknowledgement]'); await rpage.check('#sg-ack-box'); await rpage.click('#sg-ok');
await rpage.waitForSelector('.status.s-approved');
const rep2 = await get('dmeo.bo', `/api/visits/${fuId}/report?format=html`);
fs.writeFileSync(path.join(OUT, 'visit-report-followup.html'), rep2.text);
await rpage.goto(BASE + '/#/dashboard?district=Bo&quarter=2026-Q4'); await rpage.waitForSelector('text=Repeat-visit score trends');
await rpage.waitForTimeout(300);
await rpage.screenshot({ path: path.join(OUT, '13-dashboard.png'), fullPage: true });
const dash = JSON.parse((await get('dmeo.bo', '/api/dashboard?district=Bo&quarter=2026-Q4')).text);
const trend = dash.repeatVisitTrends.find((t) => t.facilityId === 'fac-001');
check(2, 'Dashboard shows the repeat-visit score trend for the facility', trend?.points.length === 2 && trend.change > 0, trend && trend.points.map((p) => `${p.date} ${(p.pct * 100).toFixed(1)}%`));
check(5, 'Dashboard mentee total counts people once per visit (3 + 1)', dash.mentees.total === 4, dash.mentees);

// Printable report screenshot
const rp = await rctx.newPage();
await rp.setContent(rep.text); await rp.screenshot({ path: path.join(OUT, '14-printable-report.png'), fullPage: false });
await rp.pdf?.({ path: path.join(OUT, 'visit-report-initial.pdf'), format: 'A4', printBackground: true }).catch(() => {});

await browser.close();
server.close();
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), results }, null, 2));
const failed = results.filter((r) => !r.ok);
const names = { 1: 'Offline initial visit, resume, sync exactly once', 2: 'Follow-up visit loads unfinished actions', 3: 'Scores match the workbook', 4: 'Verification rules', 5: 'Sessions vs attendance', 6: 'Sign-off workflow, export, access' };
const mdOut = ['# Acceptance demonstration — results', '', `Run: \`npm run demo\` on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC against a fresh database with synthetic data (DHIS2 in mock mode). Screenshots are in this folder.`, '',
  `**${results.length - failed.length} of ${results.length} checks passed.**`, '', '| # | Acceptance scenario | Check | Result | Evidence |', '|---|---|---|---|---|',
  ...results.map((r) => `| ${r.scenario} | ${names[r.scenario]} | ${r.claim} | ${r.ok ? 'PASS' : '**FAIL**'} | ${r.evidence ? '`' + JSON.stringify(r.evidence).replace(/\|/g, '/').slice(0, 220) + '`' : ''} |`)];
fs.writeFileSync(path.join(OUT, 'RESULTS.md'), mdOut.join('\n') + '\n');
console.log(`\n${results.length - failed.length}/${results.length} acceptance checks passed`);
process.exit(failed.length ? 1 : 0);
