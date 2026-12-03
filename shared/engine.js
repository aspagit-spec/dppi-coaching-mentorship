// HMIS Coaching & Mentorship — shared calculation engine.
// Runs unchanged in the browser (offline) and on the server / in tests, so a score
// shown on the mentor's phone is the same number the server stores and reports.
//
// All threshold comparisons are done with exact integer cross-multiplication on the
// unrounded ratio (points/max, A/B), so boundary cases such as exactly 50 %, 80 %,
// VF = 0.90 and VF = 1.10 are classified exactly as the workbook intends, without
// floating-point surprises (e.g. 0.99/1.1 = 0.8999999999999999 in IEEE doubles).

const SCALE = 1_000_000; // thresholds are configured as decimals; compared as rationals

const scaled = (t) => Math.round(Number(t) * SCALE);
// true when n/d >= t, exactly, for non-negative integers n and d>0
const ratioGte = (n, d, t) => n * SCALE >= scaled(t) * d;
const ratioLte = (n, d, t) => n * SCALE <= scaled(t) * d;
const ratioGt = (n, d, t) => n * SCALE > scaled(t) * d;
const ratioLt = (n, d, t) => n * SCALE < scaled(t) * d;

export const isBlank = (v) => v === null || v === undefined || v === '';

/** Parse a count entered by a mentor. Distinguishes explicit 0 from missing. */
export function parseCount(raw) {
  if (isBlank(raw)) return { value: null, error: null };
  const s = String(raw).trim();
  if (s === '') return { value: null, error: null };
  if (!/^\d+$/.test(s)) return { value: null, error: 'Enter a whole number of 0 or more' };
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return { value: null, error: 'Number too large' };
  return { value: n, error: null };
}

/** Rating for points/max using the template's thresholds (ordered high → low). */
export function rating(points, max, tpl) {
  if (!max) return null;
  for (const th of tpl.scoring.ratingThresholds) {
    if (ratioGte(points, max, th.min)) return th.rating;
  }
  return tpl.scoring.ratingThresholds.at(-1).rating;
}

export function itemPoints(response, tpl) {
  if (isBlank(response)) return { state: 'pending', points: null, max: null };
  if (tpl.scoring.excludedResponses.includes(response)) return { state: 'excluded', points: null, max: null };
  const p = tpl.scoring.responsePoints[response];
  if (p === undefined) return { state: 'invalid', points: null, max: null };
  return { state: 'scored', points: p, max: tpl.scoring.maxPointsPerItem };
}

// ---------------------------------------------------------------------------
// Data verification
// ---------------------------------------------------------------------------

function classifyVF(a, b, tpl) {
  const v = tpl.verification;
  if (ratioGt(a, b, v.vfAccurateMax)) return v.statusLabels.above; // A/B > 1.10 → under-reported
  if (ratioLt(a, b, v.vfAccurateMin)) return v.statusLabels.below; // A/B < 0.90 → over-reported
  return v.statusLabels.accurate;
}

/**
 * rows: { "DV1.1": { month, a, b, c, reason }, ... } (a/b/c: integer | null)
 * Returns per-row results plus summary counts mirroring Data Verification!K24:K29.
 */
/** One indicator-month: A recount, B summary form, C DHIS2 (workbook Data Verification columns E–K). */
export function verifyRow(raw, tpl, code) {
  raw = raw || {};
  const a = parseCount(raw.a).value, b = parseCount(raw.b).value, c = parseCount(raw.c).value;
  const errors = ['a', 'b', 'c'].filter((k) => parseCount(raw[k]).error).map((k) => `${k.toUpperCase()}: ${parseCount(raw[k]).error}`);
  const out = { code, a, b, c, vfAB: null, vfAC: null, bEqualsC: null, status: null, notes: [], errors, flags: [] };
  // VF A÷B — workbook H: IF(OR(E="",F="",F=0),"",E/F)
  if (a !== null && b !== null && b > 0) {
    out.vfAB = a / b;
    out.status = classifyVF(a, b, tpl);
  } else if (a !== null && b === 0) {
    out.notes.push(a > 0 ? 'REVIEW: register recount is positive but summary form reports zero (no VF — zero denominator)' : 'Recount and summary form both zero (no VF — zero denominator)');
    if (a > 0) out.flags.push('positive_vs_zero_summary');
  } else if (a === null && b !== null) {
    out.notes.push('Register recount missing');
  } else if (a !== null && b === null) {
    out.notes.push('Summary form value missing');
  }
  // VF A÷C — workbook I
  if (a !== null && c !== null && c > 0) out.vfAC = a / c;
  else if (a !== null && a > 0 && c === 0) {
    out.notes.push('REVIEW: register recount is positive but DHIS2 reports zero');
    out.flags.push('positive_vs_zero_dhis2');
  }
  // B = C? — workbook J: IF(OR(F="",G=""),"",IF(F=G,"Yes","No")) — runs when both present, incl. 0 = 0
  if (b !== null && c !== null) out.bEqualsC = b === c ? 'Yes' : 'No';
  return out;
}

function summarise(rowList, tpl) {
  let abValid = 0, abAccurate = 0, bcCompared = 0, bcMatch = 0;
  for (const r of rowList) {
    if (r.vfAB !== null) { abValid++; if (r.status === tpl.verification.statusLabels.accurate) abAccurate++; }
    if (r.bEqualsC !== null) { bcCompared++; if (r.bEqualsC === 'Yes') bcMatch++; }
  }
  return { totalIndicatorMonths: rowList.length, abValid, abAccurate, abPct: abValid ? abAccurate / abValid : null,
    bcCompared, bcMatch, bcPct: bcCompared ? bcMatch / bcCompared : null };
}

/** The template's tracer indicators — these feed C4.5 and C7.4. */
export function computeVerification(rowsInput, tpl) {
  const rows = {};
  const flags = [];
  for (const tr of tpl.tracers) {
    for (const r of tr.rows) {
      const { flags: f, ...out } = verifyRow(rowsInput?.[r.code], tpl, r.code);
      out.tracer = tr.code;
      for (const type of f) flags.push({ code: r.code, type });
      rows[r.code] = out;
    }
  }
  return { rows, flags, summary: summarise(Object.values(rows), tpl) };
}

/** Indicators / data elements added by the mentor for this visit. Reported separately; not part of C4.5 / C7.4. */
export function computeExtraVerification(extras, tpl) {
  const indicators = (extras || []).map((ind, i) => {
    const rows = (ind.rows || []).map((raw, j) => verifyRow(raw, tpl, `X${i + 1}.${j + 1}`));
    return { id: ind.id, code: `X${i + 1}`, name: ind.name || '', rows, summary: summarise(rows, tpl) };
  });
  return { indicators, summary: summarise(indicators.flatMap((x) => x.rows), tpl) };
}

function autoResponse(numer, denom, tpl) {
  if (!denom) return null;
  const r = tpl.verification.autoItemRules;
  if (ratioGte(numer, denom, r.yesAt)) return 'Yes';
  if (ratioGte(numer, denom, r.partialMin)) return 'Partial';
  return 'No';
}

/** C4.5 and C7.4 automatic responses with coverage. `summary` defaults to the template tracers only;
 *  computeScores passes the combined summary (tracers + indicators added at the visit). */
export function computeAutoItems(verif, tpl, summary = verif.summary) {
  const s = summary;
  const out = {};
  for (const [code, cfg] of Object.entries(tpl.verification.autoItems)) {
    const [n, d] = cfg.basis === 'verification_accuracy' ? [s.abAccurate, s.abValid] : [s.bcMatch, s.bcCompared];
    const resp = autoResponse(n, d, tpl);
    const what = cfg.basis === 'verification_accuracy' ? 'register-vs-summary comparisons' : 'summary-vs-DHIS2 comparisons';
    out[code] = {
      response: resp,
      numerator: n,
      denominator: d,
      pct: d ? n / d : null,
      coverage: `${d} of ${s.totalIndicatorMonths} indicator-months evaluated`,
      reason: resp ? null : `Not scored: no valid ${what} on the Data Verification page`,
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Assessment scores (Section C → Section D)
// ---------------------------------------------------------------------------

export function computeScores(visit, tpl) {
  const verif = computeVerification(visit.verification, tpl);
  const extra = computeExtraVerification(visit.extraIndicators, tpl);
  // C4.5 / C7.4 are scored on every verified indicator-month: template tracers plus added indicators.
  const combined = summarise([...Object.values(verif.rows), ...extra.indicators.flatMap((x) => x.rows)], tpl);
  combined.tracerIndicatorMonths = verif.summary.totalIndicatorMonths;
  combined.addedIndicatorMonths = extra.summary.totalIndicatorMonths;
  const auto = computeAutoItems(verif, tpl, combined);
  const items = {};
  const domains = [];
  let P = 0, M = 0, pendingAll = 0;
  for (const d of tpl.domains) {
    let p = 0, m = 0, pending = 0, excluded = 0, answered = 0;
    for (const it of d.items) {
      const response = it.auto ? auto[it.code].response : (visit.assessment?.[it.code]?.response ?? null);
      const r = itemPoints(response, tpl);
      if (it.auto && !response) r.state = 'unscored';
      items[it.code] = { ...r, response, auto: it.auto ? auto[it.code] : null };
      if (r.state === 'scored') { p += r.points; m += r.max; answered++; }
      else if (r.state === 'excluded') { excluded++; answered++; }
      else if (r.state === 'pending') pending++;
    }
    P += p; M += m; pendingAll += pending;
    domains.push({ code: d.code, title: d.title, points: p, max: m, pct: m ? p / m : null, rating: rating(p, m, tpl), pending, excluded, answered, itemCount: d.items.length });
  }
  return {
    items,
    domains,
    overall: { points: P, max: M, pct: M ? P / M : null, rating: rating(P, M, tpl), pending: pendingAll },
    verification: verif,
    extraVerification: extra,
    verificationAll: combined,
    auto,
  };
}

export const fmtPct = (x) => (x === null || x === undefined ? 'Not scored' : `${(Math.round(x * 1000) / 10).toFixed(1)}%`);
export const fmtVF = (x) => (x === null || x === undefined ? '—' : x.toFixed(2));

// ---------------------------------------------------------------------------
// Attendance and coaching sessions
// ---------------------------------------------------------------------------

export const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');

/** Number mentored = people on the attendance register, each counted once per visit. */
export function attendanceTotals(attendance = []) {
  const people = attendance.filter((p) => !isBlank(p.name));
  const seen = new Map();
  const duplicates = [];
  for (const p of people) {
    const k = normName(p.name) + '|' + String(p.phone || '').replace(/\D/g, '');
    if (seen.has(k)) duplicates.push(p.name); else seen.set(k, p);
  }
  const unique = [...seen.values()];
  return {
    total: unique.length,
    female: unique.filter((p) => p.sex === 'Female').length,
    male: unique.filter((p) => p.sex === 'Male').length,
    sexMissing: unique.filter((p) => p.sex !== 'Female' && p.sex !== 'Male').length,
    duplicates,
  };
}

/** Session total = male + female. When mentees are linked, counts come from the register. */
export function sessionTotals(session, attendance = []) {
  const linked = attendance.filter((p) => (p.sessions || []).includes(session.id) && !isBlank(p.name));
  if (linked.length) {
    const male = linked.filter((p) => p.sex === 'Male').length, female = linked.filter((p) => p.sex === 'Female').length;
    return { male, female, total: male + female, linked: linked.length, derived: true };
  }
  const male = parseCount(session.male).value ?? 0, female = parseCount(session.female).value ?? 0;
  return { male, female, total: male + female, linked: 0, derived: false, empty: male + female === 0 };
}

// ---------------------------------------------------------------------------
// Dates, actions, deadlines
// ---------------------------------------------------------------------------

export function addWorkingDays(isoDate, n, holidays = []) {
  const d = new Date(isoDate + 'T00:00:00Z');
  let added = 0;
  while (added < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    const iso = d.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !holidays.includes(iso)) added++;
  }
  return d.toISOString().slice(0, 10);
}

export function submissionDeadline(visit, tpl, holidays = []) {
  const d = visit.header?.visitDate ?? visit.visitDate;
  if (!d) return null;
  return addWorkingDays(d, tpl.sopDeadlines?.submitToDhmtWorkingDays ?? 5, holidays);
}

const CLOSED = ['Completed', 'Dropped'];
export const isOpenAction = (a) => !CLOSED.includes(a.status);

/** Displayed status: an open action past its due date is shown as Overdue. */
export function effectiveStatus(action, today) {
  if (!isOpenAction(action)) return action.status;
  if (action.dueDate && action.dueDate < today) return 'Overdue';
  return action.status || 'Not started';
}

export function smartCheck(a) {
  const issues = [];
  if (isBlank(a.itemCode)) issues.push('Link to an assessment item code (e.g. C5.2)');
  if (isBlank(a.gap)) issues.push('Describe the gap');
  if (isBlank(a.action) || String(a.action).trim().length < 10) issues.push('State a specific action');
  if (isBlank(a.responsible)) issues.push('Name a responsible person');
  if (isBlank(a.dueDate)) issues.push('Set a due date');
  if (isBlank(a.level)) issues.push('Choose an escalation level');
  return issues;
}

// ---------------------------------------------------------------------------
// Privacy: keep patient identifiers out of findings, evidence and reports
// ---------------------------------------------------------------------------
const PII_PATTERNS = [
  [/\b(patient|client|mother|child)\s*(name|id|no\.?|number)\b/i, 'mentions a patient name/ID'],
  [/\b(mrn|opd\s*no|anc\s*no|reg(istration)?\s*no)\.?\s*[:#]?\s*\d+/i, 'looks like a register/record number'],
  [/\b\d{7,}\b/, 'contains a long number (possible ID or phone)'],
  [/\b(0|\+?232)\s?\d{2}\s?\d{3}\s?\d{3}\b/, 'contains a phone number'],
];
export function piiScan(text) {
  if (isBlank(text)) return [];
  return PII_PATTERNS.filter(([re]) => re.test(String(text))).map(([, why]) => why);
}

/** Free-text fields that must not contain patient identifiers. */
export function piiFieldsOfVisit(v) {
  const out = [];
  for (const [code, a] of Object.entries(v.assessment || {})) if (a.findings) out.push([`Findings ${code}`, a.findings]);
  for (const [code, r] of Object.entries(v.verification || {})) if (r.reason) out.push([`Verification ${code}`, r.reason]);
  (v.extraIndicators || []).forEach((ind, i) => (ind.rows || []).forEach((r, j) => r.reason && out.push([`Verification X${i + 1}.${j + 1}`, r.reason])));
  const f = v.findings || {};
  for (const k of ['strengths', 'gaps', 'challengesFacility', 'challengesDistrict', 'challengesNational', 'actionsTaken'])
    (f[k] || []).forEach((t, i) => t && out.push([`${k} ${i + 1}`, t]));
  (v.sessions || []).forEach((s, i) => s.keyIssues && out.push([`Session ${i + 1} key issues`, s.keyIssues]));
  return out.flatMap(([label, text]) => piiScan(text).map((why) => ({ field: label, why })));
}

// ---------------------------------------------------------------------------
// Completeness check before submission
// ---------------------------------------------------------------------------
export function submissionIssues(visit, tpl) {
  const issues = [];
  const req = tpl.sections.visitFields.filter((f) => f.required);
  for (const f of req) if (isBlank(visit.header?.[f.key])) issues.push(`Section A: ${f.label} is required`);
  const s = computeScores(visit, tpl);
  if (s.overall.pending) issues.push(`Section C: ${s.overall.pending} assessment item(s) still pending`);
  for (const [code, r] of Object.entries(s.verification.rows)) if (r.errors.length) issues.push(`Data verification ${code}: ${r.errors.join('; ')}`);
  (visit.extraIndicators || []).forEach((ind, i) => {
    const x = s.extraVerification.indicators[i];
    if (isBlank(ind.name)) issues.push(`Data verification X${i + 1}: give the added indicator a name, or remove it`);
    for (const r of x.rows) if (r.errors.length) issues.push(`Data verification ${r.code} (${ind.name || 'added indicator'}): ${r.errors.join('; ')}`);
  });
  if (attendanceTotals(visit.attendance).total === 0) issues.push('Attendance: no mentees recorded');
  const so = visit.signoff || {};
  if (!so.leadMentor?.signedAt) issues.push('Section J: lead mentor has not signed');
  if (!so.facilityInCharge?.signedAt) issues.push('Section J: facility in-charge has not signed');
  for (const role of staleSignatures(visit).filter((r) => r !== 'districtMEO')) issues.push(`Section J: ${{ leadMentor: 'lead mentor', facilityInCharge: 'facility in-charge' }[role] || role} signature is out of date — the visit was edited after signing; please sign again`);
  (visit.actions || []).forEach((a, i) => smartCheck(a).forEach((m) => issues.push(`Action ${i + 1}: ${m}`)));
  if (visit.header?.visitType && visit.header.visitType !== 'Initial visit') {
    for (const u of visit.previousActions || []) if (!u.status) issues.push(`Section B: status missing for "${u.snapshot?.action || u.actionId}"`);
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Signature integrity: each signature records a hash of the visit content it
// approved; editing the visit afterwards makes the signature "stale".
// ---------------------------------------------------------------------------
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export function visitContentHash(visit) {
  const { header, previousActions, assessment, verification, sessions, attendance, findings, actions, extraIndicators } = visit;
  // attendance acknowledgements are excluded so mentee sign-in does not invalidate other signatures
  const att = (attendance || []).map(({ ack, ...p }) => p);
  const content = { header: header || {}, previousActions: previousActions || [], assessment: assessment || {}, verification: verification || {},
    sessions: sessions || [], attendance: att, findings: findings || {}, actions: actions || [] };
  // only when present, so signatures made before this field existed stay valid
  if (extraIndicators?.length) content.extraIndicators = extraIndicators;
  const s = stable(content);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
export function staleSignatures(visit) {
  const h = visitContentHash(visit);
  return Object.entries(visit.signoff || {}).filter(([, x]) => x?.signedAt && x.contentHash !== h).map(([role]) => role);
}
