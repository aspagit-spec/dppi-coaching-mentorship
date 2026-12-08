// Unit tests for the calculation rules in the development prompt (section 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as E from '../shared/engine.js';

const tpl = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.0.json', import.meta.url)));
const v = (rows) => E.computeVerification(rows, tpl);

test('template preserves all 39 items, 8 domains, 15 tracer rows and the workbook lists', () => {
  const items = tpl.domains.flatMap((d) => d.items);
  assert.equal(tpl.domains.length, 8);
  assert.equal(items.length, 39);
  assert.equal(new Set(items.map((i) => i.code)).size, 39);
  assert.ok(items.every((i) => i.text && i.meansOfVerification));
  assert.deepEqual(tpl.tracers.flatMap((t) => t.rows.map((r) => r.code)), ['DV1.1', 'DV1.2', 'DV1.3', 'DV2.1', 'DV2.2', 'DV2.3', 'DV3.1', 'DV3.2', 'DV3.3', 'DV4.1', 'DV4.2', 'DV4.3', 'DV5.1', 'DV5.2', 'DV5.3']);
  assert.equal(tpl.lists.Districts.values.length, 16);
  for (const l of ['FacilityType', 'Ownership', 'VisitType', 'Response', 'Topics', 'Method', 'Demonstrated', 'Sex', 'ActionStatus', 'Level']) assert.ok(tpl.lists[l].values.length >= 2, l);
  assert.equal(items.find((i) => i.code === 'C4.5').auto, 'verification_accuracy');
  assert.equal(items.find((i) => i.code === 'C7.4').auto, 'verification_dhis2_match');
});

test('item points: Yes 2, Partial 1, No 0, N/A excluded, blank pending', () => {
  assert.deepEqual(E.itemPoints('Yes', tpl), { state: 'scored', points: 2, max: 2 });
  assert.deepEqual(E.itemPoints('Partial', tpl), { state: 'scored', points: 1, max: 2 });
  assert.deepEqual(E.itemPoints('No', tpl), { state: 'scored', points: 0, max: 2 });
  assert.equal(E.itemPoints('N/A', tpl).state, 'excluded');
  assert.equal(E.itemPoints('', tpl).state, 'pending');
});

test('ratings on the unrounded score with exact boundaries', () => {
  assert.equal(E.rating(8, 10, tpl), 'Good');   // exactly 80 %
  assert.equal(E.rating(79, 100, tpl), 'Fair');
  assert.equal(E.rating(799999, 1000000, tpl), 'Fair'); // 79.9999 % displays as 80.0 % but is Fair
  assert.equal(E.rating(1, 2, tpl), 'Fair');    // exactly 50 %
  assert.equal(E.rating(49, 100, tpl), 'Poor');
  assert.equal(E.rating(0, 0, tpl), null);      // zero denominator → Not scored
  assert.equal(E.fmtPct(null), 'Not scored');
});

test('VF boundaries 0.90 and 1.10 are accurate, including float-unfriendly ratios', () => {
  const r = v({ 'DV1.1': { a: 9, b: 10 }, 'DV1.2': { a: 11, b: 10 }, 'DV1.3': { a: 99, b: 110 }, 'DV2.1': { a: 121, b: 110 }, 'DV2.2': { a: 89, b: 100 }, 'DV2.3': { a: 111, b: 100 } }).rows;
  assert.equal(r['DV1.1'].status, 'Accurate');
  assert.equal(r['DV1.2'].status, 'Accurate');
  assert.equal(r['DV1.3'].status, 'Accurate'); // 99/110 = 0.8999999999999999 in floating point
  assert.equal(r['DV2.1'].status, 'Accurate');
  assert.equal(r['DV2.2'].status, 'Over-reported');
  assert.equal(r['DV2.3'].status, 'Under-reported');
});

test('missing vs zero values and denominator rules', () => {
  const x = v({ 'DV1.1': { a: '', b: '50', c: '50' }, 'DV1.2': { a: '0', b: '0', c: '0' }, 'DV1.3': { a: '5', b: '0', c: '0' }, 'DV2.1': { a: '0', b: '10', c: '' } });
  const r = x.rows;
  assert.equal(r['DV1.1'].a, null); assert.equal(r['DV1.1'].vfAB, null); assert.equal(r['DV1.1'].bEqualsC, 'Yes');
  assert.equal(r['DV1.2'].a, 0); assert.equal(r['DV1.2'].vfAB, null); assert.equal(r['DV1.2'].bEqualsC, 'Yes'); // 0 = 0 still compared
  assert.equal(r['DV1.3'].vfAB, null); assert.ok(r['DV1.3'].notes[0].startsWith('REVIEW'));
  assert.deepEqual(x.flags.map((f) => f.code), ['DV1.3', 'DV1.3']);
  assert.equal(r['DV2.1'].vfAB, 0); assert.equal(r['DV2.1'].status, 'Over-reported'); assert.equal(r['DV2.1'].bEqualsC, null);
  assert.equal(x.summary.abValid, 1); assert.equal(x.summary.bcCompared, 3);
});

test('invalid counts are rejected but not treated as zero', () => {
  for (const bad of ['-1', '2.5', 'abc', '1e3']) { const p = E.parseCount(bad); assert.equal(p.value, null); assert.ok(p.error, bad); }
  assert.deepEqual(E.parseCount('0'), { value: 0, error: null });
  assert.deepEqual(E.parseCount(' 12 '), { value: 12, error: null });
});

test('C4.5 / C7.4 automatic items: thresholds, coverage and unscored reason', () => {
  const none = E.computeAutoItems(v({}), tpl);
  assert.equal(none['C4.5'].response, null); assert.match(none['C4.5'].reason, /Not scored/); assert.equal(none['C4.5'].coverage, '0 of 15 indicator-months evaluated');
  const rows = {}; ['DV1.1', 'DV1.2', 'DV1.3', 'DV2.1', 'DV2.2'].forEach((c, i) => { rows[c] = { a: 10, b: i === 0 ? 20 : 10, c: 10 }; });
  const a = E.computeAutoItems(v(rows), tpl);
  assert.equal(a['C4.5'].response, 'Partial'); // 4/5 = exactly 80 %
  assert.equal(a['C4.5'].coverage, '5 of 15 indicator-months evaluated');
  assert.equal(a['C7.4'].response, 'Partial'); // B=C 4/5
  rows['DV2.3'] = { a: 1, b: 2, c: 3 };
  const b = E.computeAutoItems(v(rows), tpl);
  assert.equal(b['C4.5'].response, 'No'); // 4/6
  const all = E.computeAutoItems(v({ 'DV1.1': { a: 5, b: 5, c: 5 } }), tpl);
  assert.equal(all['C4.5'].response, 'Yes'); assert.equal(all['C7.4'].response, 'Yes');
});

test('attendance counts each person once; sessions derive counts from linked mentees', () => {
  const att = [
    { id: 'p1', name: 'Ann Demo', sex: 'Female', phone: '1', sessions: ['s1', 's2'] },
    { id: 'p2', name: 'Bob Demo', sex: 'Male', phone: '2', sessions: ['s1'] },
    { id: 'p3', name: 'ann  demo', sex: 'Female', phone: '1', sessions: [] }, // duplicate entry
  ];
  const t = E.attendanceTotals(att);
  assert.equal(t.total, 2); assert.equal(t.female, 1); assert.equal(t.male, 1); assert.equal(t.duplicates.length, 1);
  assert.deepEqual(E.sessionTotals({ id: 's1' }, att), { male: 1, female: 1, total: 2, linked: 2, derived: true });
  assert.equal(E.sessionTotals({ id: 's9', male: '3', female: '4' }, att).total, 7);
});

test('5-working-day deadline skips weekends and configured holidays', () => {
  assert.equal(E.addWorkingDays('2026-11-24', 5), '2026-12-01');
  assert.equal(E.addWorkingDays('2026-12-21', 5, ['2026-12-25', '2026-12-26']), '2026-12-29');
});

test('overdue status and SMART check', () => {
  assert.equal(E.effectiveStatus({ status: 'In progress', dueDate: '2026-01-01' }, '2026-02-01'), 'Overdue');
  assert.equal(E.effectiveStatus({ status: 'Completed', dueDate: '2026-01-01' }, '2026-02-01'), 'Completed');
  assert.ok(E.smartCheck({}).length >= 5);
});

test('patient identifier screening', () => {
  assert.ok(E.piiScan('Patient name Fatmata seen in register').length);
  assert.ok(E.piiScan('ANC no. 123456 missing').length);
  assert.equal(E.piiScan('Charts not updated since June').length, 0);
});

test('signatures go stale when content changes after signing', () => {
  const visit = { header: { visitDate: '2026-11-24' }, assessment: { 'C1.1': { response: 'Yes' } }, signoff: {} };
  visit.signoff.leadMentor = { signedAt: 'x', contentHash: E.visitContentHash(visit) };
  assert.deepEqual(E.staleSignatures(visit), []);
  visit.assessment['C1.1'].response = 'No';
  assert.deepEqual(E.staleSignatures(visit), ['leadMentor']);
});

test('added indicators: same VF rules, and counted in C4.5 / C7.4 together with the tracers', () => {
  const base = { header: {}, verification: { 'DV1.1': { a: '45', b: '50', c: '50' } } };
  const withExtra = { ...base, extraIndicators: [{ id: 'x', name: 'Malaria tested', rows: [
    { month: '2026-09', a: '100', b: '100', c: '90' }, { month: '2026-10', a: '80', b: '100', c: '' }, { month: '2026-11', a: '5', b: '0', c: '0' }] }] };
  const s0 = E.computeScores(base, tpl), s1 = E.computeScores(withExtra, tpl);
  // tracer-only figures are unchanged (workbook parity) ...
  assert.deepEqual(s1.verification.summary, s0.verification.summary);
  // ... without added indicators the combined basis is the tracer basis
  assert.equal(s0.verificationAll.abValid, s0.verification.summary.abValid);
  assert.equal(s0.auto['C4.5'].response, 'Yes'); // 1 of 1 accurate (VF 0.90)
  assert.equal(s0.auto['C7.4'].response, 'Yes'); // 1 of 1 B = C
  // ... with them, C4.5 = 2 accurate of 3 valid, C7.4 = 2 match of 3 compared
  assert.deepEqual([s1.auto['C4.5'].numerator, s1.auto['C4.5'].denominator, s1.auto['C4.5'].response], [2, 3, 'No']);
  assert.deepEqual([s1.auto['C7.4'].numerator, s1.auto['C7.4'].denominator, s1.auto['C7.4'].response], [2, 3, 'No']);
  assert.equal(s1.verificationAll.totalIndicatorMonths, 18);
  assert.equal(s1.verificationAll.addedIndicatorMonths, 3);
  assert.notEqual(s1.overall.pct, s0.overall.pct);
  const x = s1.extraVerification.indicators[0];
  assert.equal(x.code, 'X1');
  assert.equal(x.rows[0].status, tpl.verification.statusLabels.accurate);
  assert.equal(x.rows[0].bEqualsC, 'No');
  assert.equal(x.rows[1].status, E.computeVerification({ 'DV1.1': { a: '80', b: '100' } }, tpl).rows['DV1.1'].status);
  assert.deepEqual(x.rows[2].flags, ['positive_vs_zero_summary', 'positive_vs_zero_dhis2']);
  assert.equal(s1.extraVerification.summary.abValid, 2);
});

test('added indicators: a name is required, bad numbers block submission, empty list keeps old signatures valid', () => {
  const v = { header: {}, extraIndicators: [{ id: 'x', name: '', rows: [{ month: '2026-09', a: 'abc', b: '', c: '' }] }] };
  const issues = E.submissionIssues(v, tpl);
  assert.ok(issues.some((i) => i.startsWith('Data verification X1: give the added indicator a name')));
  assert.ok(issues.some((i) => i.startsWith('Data verification X1.1')));
  const plain = { header: { facilityName: 'A' } };
  assert.equal(E.visitContentHash({ ...plain, extraIndicators: [] }), E.visitContentHash(plain));
  assert.notEqual(E.visitContentHash({ ...plain, extraIndicators: [{ name: 'n', rows: [] }] }), E.visitContentHash(plain));
});

test('template v1.1 (validated): C2.4 and tally sheets removed, C1.2 reworded, item codes otherwise unchanged', () => {
  const t11 = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.1.json', import.meta.url)));
  assert.equal(t11.status, 'retired'); // superseded by v1.2
  const raw = JSON.stringify(t11).toLowerCase();
  assert.ok(!raw.includes('tally') && !raw.includes('draft'));
  const items = t11.domains.flatMap((d) => d.items);
  assert.equal(items.length, 38);
  assert.ok(!items.some((i) => i.code === 'C2.4'));
  assert.equal(items.find((i) => i.code === 'C1.2').text, 'No stock-out of HMIS Tools (Registers, Summary Forms) in the last 3 months');
  assert.deepEqual(items.map((i) => i.code), tpl.domains.flatMap((d) => d.items).map((i) => i.code).filter((c) => c !== 'C2.4'));
  // C2 is scored out of 3 items: an old C2.4 answer is ignored
  const s = E.computeScores({ assessment: { 'C2.1': { response: 'Yes' }, 'C2.2': { response: 'Yes' }, 'C2.3': { response: 'Yes' }, 'C2.4': { response: 'No' } } }, t11);
  const c2 = s.domains.find((d) => d.code === 'C2');
  assert.equal(c2.max, 6); assert.equal(c2.pct, 1);
});

test('template v1.2: data verification has DV1–DV4, DV6 Maternal deaths and DV7 ANC 1st visit tested for HIV; DV5 removed', () => {
  const t12 = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.2.json', import.meta.url)));
  assert.equal(t12.status, 'approved');
  assert.deepEqual(t12.tracers.map((t) => [t.code, t.name]), [['DV1', 'ANC 1st visit'], ['DV2', 'Penta 3 given to children < 1 year'],
    ['DV3', 'Malaria cases confirmed (RDT/microscopy)'], ['DV4', 'Deliveries in facility'], ['DV6', 'Maternal deaths'], ['DV7', 'ANC 1st visit tested for HIV']]);
  assert.ok(t12.tracers.every((t) => t.rows.length === 3));
  assert.equal(t12.domains.flatMap((d) => d.items).length, 38);
  // 18 indicator-months; a DV5 row from an older draft is ignored
  const rows = {};
  for (const t of t12.tracers) t.rows.forEach((r) => { rows[r.code] = { month: '2026-09', a: 10, b: 10, c: 10 }; });
  rows['DV5.1'] = { month: '2026-09', a: 1, b: 50, c: 50 };
  rows['DV6.1'] = { month: '2026-09', a: 0, b: 0, c: 0 }; // maternal deaths often zero: not a valid A÷B comparison
  const sm = E.computeVerification(rows, t12).summary;
  assert.equal(sm.totalIndicatorMonths, 18);
  assert.equal(sm.abValid, 17); assert.equal(sm.abAccurate, 17);
  assert.equal(sm.bcCompared, 18); assert.equal(sm.bcMatch, 18);
});
