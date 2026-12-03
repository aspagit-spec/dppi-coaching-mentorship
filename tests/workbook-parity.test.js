// Acceptance 3 & 4: the app's engine reproduces the workbook's own formulas, as
// recalculated by LibreOffice from the original .xlsx (tests/fixtures/workbook-expected.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeScores } from '../shared/engine.js';

const tpl = JSON.parse(fs.readFileSync(new URL('../shared/templates/HMIS-CM-1.0.json', import.meta.url)));
const { scenarios } = JSON.parse(fs.readFileSync(new URL('./fixtures/scenarios.json', import.meta.url)));
const { results } = JSON.parse(fs.readFileSync(new URL('./fixtures/workbook-expected.json', import.meta.url)));
const close = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-12);
const blank = (v) => (v === '' || v === undefined ? null : v);

scenarios.forEach((sc, i) => {
  test(`workbook parity: ${sc.name}`, () => {
    const exp = results[i];
    const visit = {
      assessment: Object.fromEntries(Object.entries(sc.assessment).map(([k, v]) => [k, { response: v }])),
      verification: sc.verification,
    };
    const s = computeScores(visit, tpl);
    for (const [code, e] of Object.entries(exp.items)) {
      const got = s.items[code];
      assert.equal(got.response, blank(e.response), `${code} response`);
      assert.equal(got.points, blank(e.score), `${code} score`);
      assert.equal(got.max, blank(e.max), `${code} max`);
    }
    for (const d of s.domains) {
      const e = exp.domains[d.code];
      assert.equal(d.points, e.points, `${d.code} points`);
      assert.equal(d.max, e.max, `${d.code} max`);
      assert.ok(close(d.pct, blank(e.pct)), `${d.code} pct ${d.pct} vs ${e.pct}`);
      assert.equal(d.rating, blank(e.rating), `${d.code} rating`);
    }
    const eo = exp.domains.ALL;
    assert.equal(s.overall.points, eo.points);
    assert.equal(s.overall.max, eo.max);
    assert.ok(close(s.overall.pct, blank(eo.pct)), `overall pct ${s.overall.pct} vs ${eo.pct}`);
    assert.equal(s.overall.rating, blank(eo.rating), 'overall rating');
    for (const [code, e] of Object.entries(exp.dv)) {
      const r = s.verification.rows[code];
      assert.ok(close(r.vfAB, blank(e.vfAB)), `${code} VF A/B`);
      assert.ok(close(r.vfAC, blank(e.vfAC)), `${code} VF A/C`);
      assert.equal(r.bEqualsC, blank(e.bEqualsC), `${code} B=C`);
      assert.equal(r.status, blank(e.status), `${code} status`);
    }
    const sm = s.verification.summary, es = exp.summary;
    assert.equal(sm.abValid, es.abValid); assert.equal(sm.abAccurate, es.abAccurate);
    assert.equal(sm.bcCompared, es.bcCompared); assert.equal(sm.bcMatch, es.bcMatch);
    assert.ok(close(sm.abPct, blank(es.abPct))); assert.ok(close(sm.bcPct, blank(es.bcPct)));
  });
});
