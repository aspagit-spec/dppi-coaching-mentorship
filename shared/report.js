// Printable facility visit report. Pure function → HTML string, used offline on the
// device (print / share) and by the server (GET /api/visits/:id/report).
import { computeScores, attendanceTotals, sessionTotals, fmtPct, fmtVF, submissionDeadline, effectiveStatus } from './engine.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ratingClass = (r) => (r ? `r-${r.toLowerCase()}` : 'r-none');

/**
 * opts.restricted: include staff contacts, attendance names and signatures (authorised viewers only)
 * opts.facility: facility record; opts.today: yyyy-mm-dd
 */
export function renderReport(visit, tpl, opts = {}) {
  const h = visit.header || {};
  const s = computeScores(visit, tpl);
  const att = attendanceTotals(visit.attendance);
  const restricted = !!opts.restricted;
  const today = opts.today || new Date().toISOString().slice(0, 10);
  const due = submissionDeadline(visit, tpl, opts.holidays);
  const red = '<span class="redacted">[restricted]</span>';
  const f = visit.findings || {};
  const list = (arr) => (arr || []).filter(Boolean).map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">None recorded</li>';

  const rowsA = [
    ['District', h.district], ['Chiefdom', h.chiefdom], ['Facility', h.facilityName], ['Facility type', h.facilityType],
    ['Ownership', h.ownership], ['MFL code', h.mflCode], ['DHIS2 org unit UID', h.dhis2OrgUnit],
    ['Visit date', h.visitDate], ['Visit type', h.visitType], ['Reporting months reviewed', (h.reportingMonths || []).join(', ')],
    ['DHIS2 reporting rates', Object.entries(h.reportingRates || {}).filter(([, r]) => r?.value !== '' && r?.value != null).map(([m, r]) => `${m}: ${r.value}%${r.source ? ' (DHIS2)' : ''}`).join(' · ')],
    ['GPS', h.gps ? `${h.gps.lat}, ${h.gps.lng}` : ''], ['Previous visit', h.previousVisitDate],
    ['Facility in-charge', restricted ? `${esc(h.inChargeName)} ${esc(h.inChargePhone)}` : red],
    ['Mentorship team', h.mentorshipTeam], ['No. of staff mentored (from attendance)', `${att.total} (F ${att.female} / M ${att.male})`],
  ];

  const itemRows = tpl.domains.map((d) => {
    const ds = s.domains.find((x) => x.code === d.code);
    return `<tr class="domain"><td>${d.code}</td><td colspan="3">${esc(d.title)}</td><td>${ds.points}/${ds.max}</td><td class="${ratingClass(ds.rating)}">${fmtPct(ds.pct)} ${ds.rating || ''}</td></tr>` +
      d.items.map((it) => {
        const r = s.items[it.code];
        const resp = r.response || (r.state === 'unscored' ? 'Not scored' : 'Pending');
        const extra = r.auto ? `<div class="muted">Auto: ${esc(r.auto.coverage)}${r.auto.reason ? ' — ' + esc(r.auto.reason) : ''}</div>` : '';
        return `<tr><td>${it.code}</td><td>${esc(it.text)}</td><td class="muted">${esc(it.meansOfVerification)}</td><td>${esc(resp)}</td><td>${r.points ?? '—'}/${r.max ?? '—'}</td><td>${esc(visit.assessment?.[it.code]?.findings)}${extra}</td></tr>`;
      }).join('');
  }).join('');

  const dvRows = tpl.tracers.flatMap((t) => t.rows.map((r) => {
    const v = s.verification.rows[r.code];
    const raw = visit.verification?.[r.code] || {};
    const src = raw.cSource?.type === 'dhis2' ? `<div class="muted">C from DHIS2 ${esc(raw.cSource.fetchedAt)}</div>` : '';
    return `<tr><td>${r.code}</td><td>${esc(t.name)}</td><td>${esc(raw.month)}</td><td>${v.a ?? ''}</td><td>${v.b ?? ''}</td><td>${v.c ?? ''}${src}</td><td>${fmtVF(v.vfAB)}</td><td>${fmtVF(v.vfAC)}</td><td>${v.bEqualsC ?? ''}</td><td>${v.status ?? ''}</td><td>${esc(raw.reason)}${v.notes.map((n) => `<div class="muted">${esc(n)}</div>`).join('')}</td></tr>`;
  })).join('');
  const sm = s.verificationAll || s.verification.summary;
  const basis = sm.addedIndicatorMonths ? ` (${sm.tracerIndicatorMonths} tracer + ${sm.addedIndicatorMonths} added)` : '';
  const xs = s.extraVerification || { indicators: [], summary: {} };
  const extraRows = xs.indicators.flatMap((x, i) => {
    const ind = visit.extraIndicators?.[i] || {};
    return x.rows.map((v, j) => {
      const raw = ind.rows?.[j] || {};
      const src = raw.cSource?.type === 'dhis2' ? `<div class="muted">C from DHIS2 ${esc(raw.cSource.fetchedAt)}</div>` : '';
      return `<tr><td>${v.code}</td><td>${esc(ind.name)}${ind.dataElement ? `<div class="muted">DHIS2 ${esc(ind.dataElement)}</div>` : ''}${ind.source ? `<div class="muted">${esc(ind.source)}</div>` : ''}</td><td>${esc(raw.month)}</td><td>${v.a ?? ''}</td><td>${v.b ?? ''}</td><td>${v.c ?? ''}${src}</td><td>${fmtVF(v.vfAB)}</td><td>${fmtVF(v.vfAC)}</td><td>${v.bEqualsC ?? ''}</td><td>${v.status ?? ''}</td><td>${esc(raw.reason)}${v.notes.map((n) => `<div class="muted">${esc(n)}</div>`).join('')}</td></tr>`;
    });
  }).join('');
  const extraSection = xs.indicators.length ? `<h3>Additional indicators / data elements (included in C4.5 and C7.4)</h3>
<table><tr><th>Code</th><th>Indicator</th><th>Month</th><th>A recount</th><th>B summary</th><th>C DHIS2</th><th>VF A÷B</th><th>VF A÷C</th><th>B = C?</th><th>Accuracy (A vs B)</th><th>Reason / action</th></tr>${extraRows}</table>
<p>Register vs summary: <b>${xs.summary.abAccurate}</b> accurate of <b>${xs.summary.abValid}</b> (${fmtPct(xs.summary.abPct)}). Summary vs DHIS2: <b>${xs.summary.bcMatch}</b> match of <b>${xs.summary.bcCompared}</b> (${fmtPct(xs.summary.bcPct)}).</p>` : '';

  const sessions = (visit.sessions || []).map((x, i) => {
    const t = sessionTotals(x, visit.attendance);
    const topic = x.topic === 'Other (specify)' ? `Other: ${x.topicOther || ''}` : x.topic;
    return `<tr><td>${i + 1}</td><td>${esc(topic)}</td><td>${esc(x.method)}</td><td>${t.total}</td><td>${t.male}</td><td>${t.female}</td><td>${esc(x.keyIssues)}</td><td>${esc(x.demonstrated)}</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="muted">No sessions recorded</td></tr>';

  const attendance = restricted
    ? (visit.attendance || []).filter((p) => p.name).map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${esc(p.cadre)}</td><td>${esc(p.sex)}</td><td>${esc(p.hmisRole)}</td><td>${esc(p.phone)}</td><td>${(p.sessions || []).map((sid) => (visit.sessions || []).findIndex((x) => x.id === sid) + 1).filter((n) => n > 0).join(', ')}</td><td>${p.ack?.signedAt ? (p.ack.method === 'drawn' ? `<img class="sig" src="${esc(p.ack.image)}" alt="signature">` : `Acknowledged ${esc(p.ack.signedAt.slice(0, 10))}`) : ''}</td></tr>`).join('')
    : `<tr><td colspan="8" class="muted">Names, phone numbers and signatures are restricted. Totals: ${att.total} (Female ${att.female}, Male ${att.male}).</td></tr>`;

  const prev = (visit.previousActions || []).map((u, i) => `<tr><td>${i + 1}</td><td>${esc(u.snapshot?.itemCode)}</td><td>${esc(u.snapshot?.action)}</td><td>${esc(u.snapshot?.responsible)}</td><td>${esc(u.snapshot?.dueDate)}</td><td>${esc(u.status)}</td><td>${esc(u.comment)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Initial visit — no previous action plan</td></tr>';

  const actions = (visit.actions || []).map((a) => `<tr><td>${esc(a.itemCode)}</td><td>${esc(a.gap)}</td><td>${esc(a.action)}</td><td>${esc(a.responsible)}</td><td>${esc(a.level)}</td><td>${esc(a.dueDate)}</td><td>${esc(effectiveStatus(a, today))}</td><td>${esc(a.resources)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No actions</td></tr>';

  const so = visit.signoff || {};
  const sigRow = (label, x) => `<tr><td>${label}</td><td>${esc(x?.name)}</td><td>${x?.signedAt ? (restricted && x.method === 'drawn' ? `<img class="sig" src="${esc(x.image)}" alt="signature">` : `Signed (${esc(x.method === 'drawn' ? 'signature' : 'digital acknowledgement')})`) : '<em>Not signed</em>'}</td><td>${esc(x?.signedAt?.slice(0, 10))}</td><td>${restricted ? esc(x?.contact) : red}</td></tr>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HMIS mentorship visit report — ${esc(h.facilityName)} ${esc(h.visitDate)}</title>
<style>
body{font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1a1a1a;margin:24px;background:#fff}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:22px 0 6px;border-bottom:2px solid #1d5c3a;color:#1d5c3a;padding-bottom:2px}
.hdr{display:flex;justify-content:space-between;gap:16px;border-bottom:3px solid #1d5c3a;padding-bottom:8px}
table{border-collapse:collapse;width:100%;margin:4px 0}td,th{border:1px solid #c9c9c9;padding:4px 6px;vertical-align:top;text-align:left}
th{background:#eef3ef}tr.domain td{background:#f5f5f5;font-weight:600}.muted{color:#666;font-size:11px}
.r-good{color:#0b6b2f;font-weight:700}.r-fair{color:#8a5a00;font-weight:700}.r-poor{color:#a11a1a;font-weight:700}
.kpi{display:inline-block;border:1px solid #c9c9c9;border-radius:6px;padding:8px 12px;margin:4px 8px 4px 0}
.kpi b{display:block;font-size:20px}.sig{max-height:40px}.redacted{color:#777;font-style:italic}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;background:#eef3ef;border:1px solid #9bb9a6;font-size:11px}
@media print{body{margin:10mm}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body>
<div class="hdr"><div><div class="muted">${esc(tpl.owner)}</div><h1>HMIS Coaching and Mentorship — Facility Visit Report</h1>
<div>${esc(h.facilityName)} · ${esc(h.district)} · ${esc(h.visitDate)} · ${esc(h.visitType)}</div></div>
<div style="text-align:right"><span class="badge">${esc(tpl.versionLabel)}</span><br><span class="muted">Template ${esc(visit.templateKey)} · Status: ${esc(visit.status || 'draft')}</span><br><span class="muted">Visit ID ${esc(visit.id)}</span></div></div>

<div><span class="kpi">Overall score<b class="${ratingClass(s.overall.rating)}">${fmtPct(s.overall.pct)}</b>${s.overall.rating || ''} (${s.overall.points}/${s.overall.max})</span>
<span class="kpi">Data accuracy (A vs B)<b>${fmtPct(sm.abPct)}</b>${sm.abValid} of ${sm.totalIndicatorMonths} indicator-months${basis}</span>
<span class="kpi">Summary = DHIS2<b>${fmtPct(sm.bcPct)}</b>${sm.bcCompared} of ${sm.totalIndicatorMonths} indicator-months${basis}</span>
<span class="kpi">Staff mentored<b>${att.total}</b>F ${att.female} / M ${att.male}</span></div>
${s.overall.pending ? `<p class="muted">${s.overall.pending} item(s) pending — score is provisional.</p>` : ''}

<h2>A. Visit identification</h2><table>${rowsA.map(([k, v]) => `<tr><th style="width:30%">${k}</th><td>${typeof v === 'string' && v.startsWith('<span') ? v : esc(v)}</td></tr>`).join('')}</table>
<h2>B. Follow-up on previous action plan</h2><table><tr><th>#</th><th>Code</th><th>Action agreed at previous visit</th><th>Responsible</th><th>Due</th><th>Status</th><th>Comments / reason</th></tr>${prev}</table>
<h2>C–D. Assessment and score summary</h2>
<table><tr><th>Code</th><th>Domain</th><th>Points</th><th>Max</th><th>Score</th><th>Rating</th></tr>
${s.domains.map((d) => `<tr><td>${d.code}</td><td>${esc(d.title)}${d.pending ? ` <span class="muted">(${d.pending} pending)</span>` : ''}</td><td>${d.points}</td><td>${d.max}</td><td>${fmtPct(d.pct)}</td><td class="${ratingClass(d.rating)}">${d.rating || 'Not scored'}</td></tr>`).join('')}
<tr class="domain"><td>ALL</td><td>Overall facility HMIS score</td><td>${s.overall.points}</td><td>${s.overall.max}</td><td>${fmtPct(s.overall.pct)}</td><td class="${ratingClass(s.overall.rating)}">${s.overall.rating || 'Not scored'}</td></tr></table>
<p class="muted">Yes = 2, Partial = 1, No = 0, N/A excluded. ${tpl.scoring.ratingThresholds.map((t) => `${t.rating} ≥ ${t.min * 100}%`).join(' · ')} (applied to the unrounded score).</p>
<table><tr><th>Code</th><th>Assessment item</th><th>Means of verification</th><th>Response</th><th>Score</th><th>Findings / evidence</th></tr>${itemRows}</table>

<h2>Data verification — tracer indicators</h2>
<table><tr><th>Code</th><th>Tracer</th><th>Month</th><th>A recount</th><th>B summary</th><th>C DHIS2</th><th>VF A÷B</th><th>VF A÷C</th><th>B = C?</th><th>Accuracy (A vs B)</th><th>Reason / action</th></tr>${dvRows}</table>
<p>Register vs summary: <b>${sm.abAccurate}</b> accurate of <b>${sm.abValid}</b> valid comparisons (${fmtPct(sm.abPct)}). Summary vs DHIS2: <b>${sm.bcMatch}</b> match of <b>${sm.bcCompared}</b> (${fmtPct(sm.bcPct)}). Coverage out of ${sm.totalIndicatorMonths} indicator-months${basis}. These figures, tracers and added indicators together, give C4.5 and C7.4.</p>
${extraSection}

<h2>E. Coaching sessions</h2><table><tr><th>#</th><th>Topic</th><th>Method</th><th>Mentees</th><th>Male</th><th>Female</th><th>Key issues addressed</th><th>Skill demonstrated</th></tr>${sessions}</table>
<h2>Attendance register</h2><table><tr><th>#</th><th>Name</th><th>Cadre</th><th>Sex</th><th>HMIS role</th><th>Phone</th><th>Sessions</th><th>Signature</th></tr>${attendance}</table>
<p>Total mentees ${att.total} · Female ${att.female} · Male ${att.male} (each person counted once per visit)</p>

<h2>F. Key findings</h2><b>Strengths</b><ol>${list(f.strengths)}</ol><b>Priority gaps (top 3)</b><ol>${list(f.gaps)}</ol>
<h2>G. Challenges by level</h2><b>Facility</b><ol>${list(f.challengesFacility)}</ol><b>District (DHMT)</b><ol>${list(f.challengesDistrict)}</ol><b>National (DPPI / programme)</b><ol>${list(f.challengesNational)}</ol>
<h2>H. Actions taken during the visit</h2><ol>${list(f.actionsTaken)}</ol>
<h2>I. Agreed action plan</h2><table><tr><th>Code</th><th>Gap</th><th>Agreed action</th><th>Responsible</th><th>Level</th><th>Due</th><th>Status</th><th>Resources / support</th></tr>${actions}</table>
<h2>J. Sign-off</h2><table><tr><th>Role</th><th>Name</th><th>Signature</th><th>Date</th><th>Phone / e-mail</th></tr>
${sigRow('Lead mentor', so.leadMentor)}${sigRow('Facility in-charge', so.facilityInCharge)}${sigRow('DPPI HMIS Specialist / M&amp;E Specialist', so.districtMEO)}</table>
<p>Submission to the DPPI HMIS Specialist / M&amp;E Specialist due by <b>${esc(due || '—')}</b> (5 working days after the visit). ${visit.submittedAt ? `Submitted ${esc(visit.submittedAt.slice(0, 10))} — ${visit.submittedAt.slice(0, 10) <= due ? 'on time' : 'LATE'}.` : 'Not yet submitted.'}</p>
<p class="muted">Generated ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC. Contains no patient identifiers. ${restricted ? 'Contains staff contact details — do not circulate beyond the facility, DHMT and DPPI.' : ''}</p>
</body></html>`;
}
