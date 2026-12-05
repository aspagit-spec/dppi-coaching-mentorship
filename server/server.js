// HMIS Coaching & Mentorship — sync / review / reporting server.
// Plain node:http + node:sqlite; no framework so it deploys on a bare Ubuntu VM.
import { DISTRICTS, ensureDefaultFacilities } from './facilities.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from './db.js';
import { fetchFacilityValues, dhis2Status } from './dhis2.js';
import {
  computeScores, submissionIssues, submissionDeadline, piiFieldsOfVisit, effectiveStatus, isOpenAction,
  attendanceTotals, sessionTotals, visitContentHash, staleSignatures, computeExtraVerification,
} from '../shared/engine.js';
import { renderReport } from '../shared/report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const uuid = () => crypto.randomUUID();

// ---------------------------------------------------------------------------
// Passwords & roles
// ---------------------------------------------------------------------------
export function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex') };
}
const NATIONAL = ['national_admin', 'national_mentor', 'national_viewer'];
export const ROLE_LABELS = {
  national_admin: 'National HMIS administrator (DPPI)',
  national_mentor: 'National mentor',
  national_viewer: 'National M&E viewer (aggregate only)',
  mentor: 'District / chiefdom mentor',
  district_reviewer: 'District M&E Officer (DHMT, view only)',
  dppi_reviewer: 'DPPI HMIS Specialist / M&E Specialist (reviewer)',
};

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

export function createApp({ dbFile = process.env.DB_FILE || path.join(ROOT, 'data', 'hmis.db'), holidays } = {}) {
  const db = openDb(dbFile);
  const HOLIDAYS = holidays || JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'holidays.json'), 'utf8')).dates;

  // ---- templates: load every versioned template file; never overwrite one already in use
  const tplCache = new Map();
  for (const f of fs.readdirSync(path.join(ROOT, 'shared', 'templates')).filter((x) => x.endsWith('.json'))) {
    const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'templates', f), 'utf8'));
    const key = `${t.templateId}@${t.version}`;
    const existing = db.prepare('SELECT json FROM templates WHERE key=?').get(key);
    const used = db.prepare('SELECT 1 FROM visits WHERE template_key=? LIMIT 1').get(key);
    if (!existing) db.prepare('INSERT INTO templates(key,template_id,version,status,active,json,loaded_at) VALUES(?,?,?,?,0,?,?)').run(key, t.templateId, t.version, t.status, JSON.stringify(t), now());
    else if (!used && existing.json !== JSON.stringify(t)) db.prepare('UPDATE templates SET json=?, status=? WHERE key=?').run(JSON.stringify(t), t.status, key);
    else if (used) {
      // Items and scoring of a template in use never change; only its label and status (e.g. draft → retired) may.
      const stored = JSON.parse(existing.json);
      if (stored.versionLabel !== t.versionLabel || stored.status !== t.status)
        db.prepare('UPDATE templates SET json=?, status=? WHERE key=?').run(JSON.stringify({ ...stored, versionLabel: t.versionLabel, status: t.status }), t.status, key);
    }
  }
  // New visits use an approved (validated) template: when the active one is not approved, switch to the newest approved version.
  {
    const verNum = (v) => v.split('.').map(Number).reduce((a, n) => a * 1000 + n, 0);
    const approved = db.prepare("SELECT key, version FROM templates WHERE status='approved'").all().sort((a, b) => verNum(b.version) - verNum(a.version));
    const active = db.prepare('SELECT key, status FROM templates WHERE active=1').get();
    const target = active?.status === 'approved' ? null : approved[0]?.key || (!active ? 'HMIS-CM@1.0' : null);
    if (target) tx(db, () => {
      db.prepare('UPDATE templates SET active=0').run(); db.prepare('UPDATE templates SET active=1 WHERE key=?').run(target);
      db.prepare('INSERT INTO audit_log(at,user_id,entity,entity_id,event,detail) VALUES(?,?,?,?,?,?)').run(now(), null, 'template', target, 'activated', JSON.stringify({ reason: 'newest approved template', previous: active?.key || null }));
    });
  }
  const activeKey = () => db.prepare('SELECT key FROM templates WHERE active=1').get()?.key || 'HMIS-CM@1.0';
  const getTemplate = (key) => {
    if (!tplCache.has(key)) {
      const row = db.prepare('SELECT json FROM templates WHERE key=?').get(key);
      if (!row) return null;
      tplCache.set(key, JSON.parse(row.json));
    }
    return tplCache.get(key);
  };
  const templateWithDecisions = (key) => ({ ...getTemplate(key), twgDecisions: db.prepare('SELECT * FROM twg_decisions WHERE template_key=? ORDER BY recorded_at').all(key) });

  // ---- helpers
  const audit = (user, entity, id, event, detail) =>
    db.prepare('INSERT INTO audit_log(at,user_id,entity,entity_id,event,detail) VALUES(?,?,?,?,?,?)').run(now(), user?.id ?? null, entity, id, event, detail ? JSON.stringify(detail) : null);
  const userRow = (r) => r && { ...r, districts: JSON.parse(r.districts), facilities: JSON.parse(r.facilities), pw_hash: undefined, pw_salt: undefined };
  const facility = (id) => db.prepare('SELECT * FROM facilities WHERE id=?').get(id);

  // A DPPI reviewer with no districts covers the whole country; with --districts, only those districts.
  const dppiCovers = (u, f) => u.role === 'dppi_reviewer' && (!u.districts.length || u.districts.includes(f.district));
  const canAccessFacility = (u, f) => !!f && (NATIONAL.includes(u.role) || dppiCovers(u, f) || u.districts.includes(f.district) || (u.role === 'mentor' && u.facilities.includes(f.id)));
  const canEditVisit = (u, f) => ['mentor', 'national_mentor', 'national_admin'].includes(u.role) && canAccessFacility(u, f);
  // Completed visits go to the DPPI HMIS Specialist / M&E Specialist (not the DHMT) for return or final sign-off.
  const canReview = (u, f) => dppiCovers(u, f) || u.role === 'national_admin';
  /** Staff contacts, attendance names and signatures. */
  const canSeeRestricted = (u, v, f) => u.role === 'national_admin' || dppiCovers(u, f) || (u.role === 'district_reviewer' && u.districts.includes(f.district)) ||
    v.created_by === u.id || (u.role === 'mentor' && (u.facilities.includes(f.id) || u.districts.includes(f.district)));
  const facilitiesInScope = (u) => db.prepare('SELECT * FROM facilities ORDER BY district, name').all().filter((f) => canAccessFacility(u, f));

  function redact(data) {
    const d = structuredClone(data);
    if (d.header) { d.header.inChargeName = null; d.header.inChargePhone = null; }
    d.attendance = (d.attendance || []).map((p) => ({ id: p.id, sex: p.sex, cadre: p.cadre, sessions: p.sessions, name: '[restricted]', phone: null, ack: p.ack ? { signedAt: p.ack.signedAt, method: p.ack.method } : null }));
    for (const k of Object.keys(d.signoff || {})) if (d.signoff[k]) d.signoff[k] = { ...d.signoff[k], image: null, contact: null };
    d.redacted = true;
    return d;
  }
  function visitDto(row, user) {
    const f = facility(row.facility_id);
    const data = JSON.parse(row.data);
    const dto = { ...data, id: row.id, facilityId: row.facility_id, templateKey: row.template_key, status: row.status, revision: row.revision,
      submittedAt: row.submitted_at, submissionDue: row.submission_due, approvedAt: row.approved_at, returnedReason: row.returned_reason, createdBy: row.created_by, updatedAt: row.updated_at };
    return canSeeRestricted(user, row, f) ? dto : { ...redact(dto), id: row.id };
  }
  const summary = (r) => ({ id: r.id, facilityId: r.facility_id, visitDate: r.visit_date, visitType: r.visit_type, status: r.status, revision: r.revision,
    overallPct: r.overall_pct, overallRating: r.overall_rating, templateKey: r.template_key, submittedAt: r.submitted_at, submissionDue: r.submission_due,
    approvedAt: r.approved_at, returnedReason: r.returned_reason, createdBy: r.created_by });

  function actionWithHistory(a) {
    const history = db.prepare('SELECT a.*, u.name AS by_name FROM action_updates a LEFT JOIN users u ON u.id=a.by_user WHERE action_id=? ORDER BY at, id').all(a.id);
    return { id: a.id, facilityId: a.facility_id, originVisitId: a.origin_visit_id, itemCode: a.item_code, gap: a.gap, action: a.action, responsible: a.responsible,
      level: a.level, dueDate: a.due_date, resources: a.resources, status: a.status, effectiveStatus: effectiveStatus({ status: a.status, dueDate: a.due_date }, today()),
      createdAt: a.created_at, updatedAt: a.updated_at,
      history: history.map((h) => ({ visitId: h.visit_id, status: h.status, comment: h.comment, at: h.at, by: h.by_name || h.by_user })) };
  }
  function facilityHistory(fid) {
    const visits = db.prepare('SELECT * FROM visits WHERE facility_id=? ORDER BY visit_date DESC, created_at DESC').all(fid).map(summary);
    const openActions = db.prepare("SELECT * FROM actions WHERE facility_id=? AND status NOT IN ('Completed','Dropped') ORDER BY due_date").all(fid).map(actionWithHistory);
    return { visits, openActions };
  }

  // ---------------------------------------------------------------------------
  // Visit upsert — the heart of offline sync. Idempotent per mutationId.
  // ---------------------------------------------------------------------------
  function saveVisit(user, id, body) {
    const { mutationId, baseRevision, visit, intent } = body || {};
    if (!mutationId || !visit) throw new HttpError(400, 'mutationId and visit are required');
    const replay = db.prepare('SELECT response FROM sync_mutations WHERE mutation_id=?').get(mutationId);
    if (replay) return { ...JSON.parse(replay.response), replayed: true };

    const f = facility(visit.facilityId);
    if (!f) throw new HttpError(400, 'Unknown facility');
    if (!canEditVisit(user, f)) throw new HttpError(403, 'You are not assigned to this facility');
    const tpl = getTemplate(visit.templateKey);
    if (!tpl) throw new HttpError(400, `Unknown template ${visit.templateKey}`);

    const existing = db.prepare('SELECT * FROM visits WHERE id=?').get(id);
    if (existing) {
      if (existing.facility_id !== visit.facilityId) throw new HttpError(409, 'Visit belongs to another facility');
      if (!['draft', 'returned'].includes(existing.status))
        throw new HttpError(409, `Visit is ${existing.status} and can no longer be edited`, { conflict: true, server: visitDto(existing, user) });
      if (existing.template_key !== visit.templateKey && existing.status !== 'draft')
        throw new HttpError(409, 'Only a draft visit can move to a new template version');
      if (existing.revision !== baseRevision)
        throw new HttpError(409, 'This visit was changed on another device or by a reviewer', { conflict: true, server: visitDto(existing, user) });
    }
    // Keep only content sections; workflow fields are owned by the server.
    const clean = {
      id, facilityId: visit.facilityId, templateKey: visit.templateKey, previousVisitId: visit.previousVisitId || null,
      header: visit.header || {}, previousActions: visit.previousActions || [], assessment: visit.assessment || {},
      verification: visit.verification || {}, sessions: visit.sessions || [], attendance: visit.attendance || [],
      findings: visit.findings || {}, actions: visit.actions || [], extraIndicators: Array.isArray(visit.extraIndicators) ? visit.extraIndicators : [], signoff: { ...(visit.signoff || {}) },
      dhis2: visit.dhis2 || null, piiAcknowledged: !!visit.piiAcknowledged,
    };
    if (existing) clean.signoff.districtMEO = JSON.parse(existing.data).signoff?.districtMEO ?? null; // only the reviewer sets this
    else delete clean.signoff.districtMEO;
    const scores = computeScores(clean, tpl);
    const pii = piiFieldsOfVisit(clean);

    let status = existing?.status || 'draft', submittedAt = existing?.submitted_at || null;
    const due = submissionDeadline(clean, tpl, HOLIDAYS);
    if (intent === 'submit') {
      const issues = submissionIssues(clean, tpl);
      if (pii.length && !clean.piiAcknowledged) issues.push('Possible patient identifiers in free text — remove them before submitting');
      if (issues.length) throw new HttpError(422, 'Visit is not ready to submit', { issues });
      status = 'submitted';
      submittedAt = visit.submittedAtClient && visit.submittedAtClient <= now() ? visit.submittedAtClient : now();
    }
    const ts = now();
    const revision = (existing?.revision || 0) + 1;
    const response = tx(db, () => {
      if (existing) {
        db.prepare(`UPDATE visits SET template_key=?, data=?, scores=?, overall_pct=?, overall_rating=?, revision=?, status=?, visit_date=?, visit_type=?, previous_visit_id=?,
          submitted_at=?, submission_due=?, returned_reason=CASE WHEN ?='submitted' THEN NULL ELSE returned_reason END, updated_at=? WHERE id=?`)
          .run(clean.templateKey, JSON.stringify(clean), JSON.stringify(scores), scores.overall.pct, scores.overall.rating, revision, status, clean.header.visitDate || null,
            clean.header.visitType || null, clean.previousVisitId, submittedAt, due, status, ts, id);
      } else {
        db.prepare(`INSERT INTO visits(id,facility_id,template_key,status,revision,visit_date,visit_type,previous_visit_id,created_by,data,scores,overall_pct,overall_rating,submitted_at,submission_due,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, f.id, clean.templateKey, status, revision, clean.header.visitDate || null, clean.header.visitType || null, clean.previousVisitId, user.id,
            JSON.stringify(clean), JSON.stringify(scores), scores.overall.pct, scores.overall.rating, submittedAt, due, ts, ts);
      }
      // ---- new actions agreed at this visit (Section I)
      const keep = new Set();
      for (const a of clean.actions) {
        if (!a.id) continue;
        keep.add(a.id);
        const prev = db.prepare('SELECT * FROM actions WHERE id=?').get(a.id);
        if (prev && prev.origin_visit_id !== id) continue; // an action can only be edited from the visit that created it
        if (prev) {
          db.prepare('UPDATE actions SET item_code=?,gap=?,action=?,responsible=?,level=?,due_date=?,resources=?,updated_at=? WHERE id=?')
            .run(a.itemCode || null, a.gap || null, a.action || '', a.responsible || null, a.level || null, a.dueDate || null, a.resources || null, ts, a.id);
        } else {
          db.prepare('INSERT INTO actions(id,facility_id,origin_visit_id,item_code,gap,action,responsible,level,due_date,resources,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(a.id, f.id, id, a.itemCode || null, a.gap || null, a.action || '', a.responsible || null, a.level || null, a.dueDate || null, a.resources || null, a.status || 'Not started', ts, ts);
          db.prepare('INSERT INTO action_updates(id,action_id,visit_id,status,comment,at,by_user) VALUES(?,?,?,?,?,?,?)')
            .run(`${id}:${a.id}:created`, a.id, id, a.status || 'Not started', 'Agreed at visit', clean.header.visitDate || ts, user.id);
        }
      }
      for (const old of db.prepare('SELECT id FROM actions WHERE origin_visit_id=?').all(id)) {
        const followed = db.prepare('SELECT 1 FROM action_updates WHERE action_id=? AND visit_id<>?').get(old.id, id);
        if (!keep.has(old.id) && !followed) {
          db.prepare('DELETE FROM action_updates WHERE action_id=?').run(old.id);
          db.prepare('DELETE FROM actions WHERE id=?').run(old.id);
        }
      }
      // ---- follow-up of earlier actions (Section B): one history entry per action per visit
      for (const u of clean.previousActions) {
        const a = db.prepare('SELECT * FROM actions WHERE id=?').get(u.actionId);
        if (!a || a.facility_id !== f.id || a.origin_visit_id === id) continue;
        if (!u.status) continue;
        db.prepare(`INSERT INTO action_updates(id,action_id,visit_id,status,comment,at,by_user) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET status=excluded.status, comment=excluded.comment, at=excluded.at`)
          .run(`${id}:${a.id}:followup`, a.id, id, u.status, u.comment || null, clean.header.visitDate || ts, user.id);
        db.prepare('UPDATE actions SET status=?, updated_at=? WHERE id=?').run(u.status, ts, a.id);
      }
      const changed = existing ? Object.keys(clean).filter((k) => JSON.stringify(clean[k]) !== JSON.stringify(JSON.parse(existing.data)[k])) : ['created'];
      audit(user, 'visit', id, existing ? 'updated' : 'created', { revision, sections: changed, mutationId });
      for (const role of ['leadMentor', 'facilityInCharge']) {
        const before = existing ? JSON.parse(existing.data).signoff?.[role]?.signedAt : null;
        if (clean.signoff[role]?.signedAt && clean.signoff[role].signedAt !== before) audit(user, 'visit', id, 'signed', { role, name: clean.signoff[role].name, method: clean.signoff[role].method });
      }
      if (intent === 'submit') audit(user, 'visit', id, 'submitted', { submittedAt, due, onTime: submittedAt.slice(0, 10) <= due });
      const resp = { ok: true, id, revision, status, submittedAt, submissionDue: due, overall: scores.overall, piiWarnings: pii };
      db.prepare('INSERT INTO sync_mutations(mutation_id,visit_id,user_id,response,received_at) VALUES(?,?,?,?,?)').run(mutationId, id, user.id, JSON.stringify(resp), ts);
      return resp;
    });
    return response;
  }

  function reviewTransition(user, id, kind, body) {
    const row = db.prepare('SELECT * FROM visits WHERE id=?').get(id);
    if (!row) throw new HttpError(404, 'Visit not found');
    const f = facility(row.facility_id);
    if (!canReview(user, f)) throw new HttpError(403, 'Only the DPPI HMIS Specialist / M&E Specialist can review this visit');
    if (row.status !== 'submitted') throw new HttpError(409, `Visit is ${row.status}; only submitted visits can be reviewed`);
    const data = JSON.parse(row.data);
    const ts = now();
    if (kind === 'return') {
      if (!body?.reason?.trim()) throw new HttpError(400, 'A reason is required when returning a visit');
      tx(db, () => {
        db.prepare("UPDATE visits SET status='returned', returned_reason=?, revision=revision+1, updated_at=? WHERE id=?").run(body.reason, ts, id);
        audit(user, 'visit', id, 'returned', { reason: body.reason });
      });
    } else {
      const s = body?.signature || {};
      if (!s.name || !s.signedAt || !(s.image || s.method === 'acknowledgement')) throw new HttpError(400, 'DPPI HMIS Specialist / M&E Specialist signature or acknowledgement is required');
      data.signoff = { ...(data.signoff || {}), districtMEO: { name: s.name, contact: s.contact || null, method: s.method, image: s.image || null, signedAt: s.signedAt, contentHash: visitContentHash(data), userId: user.id } };
      tx(db, () => {
        db.prepare("UPDATE visits SET status='approved', data=?, approved_at=?, revision=revision+1, updated_at=? WHERE id=?").run(JSON.stringify(data), ts, ts, id);
        audit(user, 'visit', id, 'approved', { role: 'districtMEO', name: s.name, method: s.method });
      });
    }
    return visitDto(db.prepare('SELECT * FROM visits WHERE id=?').get(id), user);
  }

  // ---------------------------------------------------------------------------
  // Dashboards & exports (aggregate only — no staff names or contacts)
  // ---------------------------------------------------------------------------
  function quarterOf(d) { const m = Number(d.slice(5, 7)); return `${d.slice(0, 4)}-Q${Math.ceil(m / 3)}`; }
  function scopedVisits(user, q = {}) {
    return db.prepare('SELECT v.*, f.district, f.name AS facility_name, f.chiefdom FROM visits v JOIN facilities f ON f.id=v.facility_id ORDER BY v.visit_date')
      .all().filter((v) => canAccessFacility(user, { id: v.facility_id, district: v.district }))
      .filter((v) => (!q.district || v.district === q.district) && (!q.status || v.status === q.status));
  }
  // ---- rounds of coaching and mentorship, with targets per district (set by national administrators)
  const roundDto = (r) => r && ({
    id: r.id, name: r.name, startDate: r.start_date, endDate: r.end_date, notes: r.notes || '', updatedAt: r.updated_at,
    targets: Object.fromEntries(db.prepare('SELECT * FROM round_targets WHERE round_id=? ORDER BY district').all(r.id)
      .map((t) => [t.district, { targetFacilities: t.target_facilities, targetMentees: t.target_mentees }])),
  });
  const listRounds = () => db.prepare('SELECT * FROM rounds ORDER BY start_date DESC, name').all().map(roundDto);
  const facilityCounts = () => Object.fromEntries(db.prepare('SELECT district, COUNT(*) n FROM facilities GROUP BY district').all().map((r) => [r.district, r.n]));
  function quarterRange(qs) {
    const m = /^(\d{4})-Q([1-4])$/.exec(qs || '');
    if (!m) throw new HttpError(400, 'Quarter must look like 2026-Q4');
    const y = Number(m[1]), first = (Number(m[2]) - 1) * 3 + 1, last = first + 2;
    const end = new Date(Date.UTC(y, last, 0)).toISOString().slice(0, 10);
    return { start: `${y}-${String(first).padStart(2, '0')}-01`, end };
  }
  function validRound(body) {
    const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
    const name = typeof body?.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > 80) throw new HttpError(400, 'Enter a round name of up to 80 characters');
    if (!isDate(body.startDate) || !isDate(body.endDate)) throw new HttpError(400, 'Enter valid start and end dates');
    if (body.endDate < body.startDate) throw new HttpError(400, 'The end date must be on or after the start date');
    const counts = facilityCounts(), targets = [];
    const num = (v, label, district, max) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `${district}: ${label} must be a whole number of 0 or more`);
      if (max !== undefined && n > max) throw new HttpError(400, `${district}: target of ${n} facilities is more than the ${max} facilities in the district`);
      return n;
    };
    for (const [district, t] of Object.entries(body.targets || {})) {
      if (!DISTRICTS.includes(district)) throw new HttpError(400, `Unknown district "${district}"`);
      const tf = num(t?.targetFacilities, 'target facilities', district, counts[district] || 0), tm = num(t?.targetMentees, 'target staff mentored', district);
      if (tf !== null || tm !== null) targets.push([district, tf, tm]);
    }
    return { name, startDate: body.startDate, endDate: body.endDate, notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '', targets };
  }
  // National administrators and DPPI reviewers set rounds and targets. A DPPI reviewer limited to some districts
  // may only change the targets of those districts in an existing round (not its name, dates or other districts).
  const canSetTargets = (u) => u.role === 'national_admin' || u.role === 'dppi_reviewer';
  const limitedTo = (u) => (u.role === 'dppi_reviewer' && u.districts.length ? u.districts : null);
  function saveRound(user, id, body) {
    if (!canSetTargets(user)) throw new HttpError(403, 'Only national administrators and DPPI reviewers set rounds and targets');
    const limit = limitedTo(user);
    if (limit) {
      if (!id) throw new HttpError(403, 'Reviewers assigned to specific districts can set targets in existing rounds only');
      const old = db.prepare('SELECT * FROM rounds WHERE id=?').get(id);
      if (!old) throw new HttpError(404, 'Round not found');
      const outside = Object.keys(body?.targets || {}).filter((d) => !limit.includes(d));
      if (outside.length) throw new HttpError(403, `You can set targets only for ${limit.join(', ')}`);
      body = { ...body, name: old.name, startDate: old.start_date, endDate: old.end_date, notes: old.notes || '' };
    }
    const r = validRound(body), ts = now();
    const clash = db.prepare('SELECT id FROM rounds WHERE lower(name)=lower(?)').get(r.name);
    if (clash && clash.id !== id) throw new HttpError(409, `A round called "${r.name}" already exists`);
    tx(db, () => {
      if (id) {
        if (!db.prepare('SELECT 1 FROM rounds WHERE id=?').get(id)) throw new HttpError(404, 'Round not found');
        db.prepare('UPDATE rounds SET name=?, start_date=?, end_date=?, notes=?, updated_at=? WHERE id=?').run(r.name, r.startDate, r.endDate, r.notes, ts, id);
        if (limit) db.prepare(`DELETE FROM round_targets WHERE round_id=? AND district IN (${limit.map(() => '?').join(',')})`).run(id, ...limit);
        else db.prepare('DELETE FROM round_targets WHERE round_id=?').run(id);
      } else {
        id = uuid();
        db.prepare('INSERT INTO rounds(id,name,start_date,end_date,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id, r.name, r.startDate, r.endDate, r.notes, user.id, ts, ts);
      }
      for (const [district, tf, tm] of r.targets) db.prepare('INSERT INTO round_targets(round_id,district,target_facilities,target_mentees) VALUES(?,?,?,?)').run(id, district, tf, tm);
      audit(user, 'round', id, body.__existing ? 'updated' : 'created', { name: r.name, startDate: r.startDate, endDate: r.endDate, targets: r.targets.length, districts: limit || 'all' });
    });
    return roundDto(db.prepare('SELECT * FROM rounds WHERE id=?').get(id));
  }

  function dashboard(user, q) {
    let quarter = null, round = null, period;
    if (q.round) {
      round = roundDto(db.prepare('SELECT * FROM rounds WHERE id=?').get(q.round));
      if (!round) throw new HttpError(404, 'Round not found');
      period = { label: `${round.name} (${round.startDate} to ${round.endDate})`, start: round.startDate, end: round.endDate };
    } else {
      quarter = q.quarter || quarterOf(today());
      period = { label: quarter, ...quarterRange(quarter) };
    }
    const facs = facilitiesInScope(user).filter((f) => !q.district || f.district === q.district);
    const visits = scopedVisits(user, q);
    const inQ = visits.filter((v) => v.visit_date && v.visit_date >= period.start && v.visit_date <= period.end && v.status !== 'draft');
    const byDistrict = {};
    for (const f of facs) (byDistrict[f.district] ||= { district: f.district, facilities: 0, visited: new Set(), visits: 0, mentees: 0 }).facilities++;
    for (const v of inQ) if (byDistrict[v.district]) {
      const d = byDistrict[v.district]; d.visited.add(v.facility_id); d.visits++;
      d.mentees += attendanceTotals(JSON.parse(v.data).attendance).total;
    }
    const coverage = Object.values(byDistrict).sort((a, b) => a.district.localeCompare(b.district)).map((d) => {
      const t = round?.targets[d.district] || {};
      const tf = t.targetFacilities ?? null, tm = t.targetMentees ?? null;
      return { district: d.district, facilities: d.facilities, facilitiesVisited: d.visited.size, visits: d.visits, coveragePct: d.facilities ? d.visited.size / d.facilities : null,
        mentees: d.mentees, targetFacilities: tf, targetCoveragePct: tf !== null && d.facilities ? tf / d.facilities : null,
        targetAchievedPct: tf ? d.visited.size / tf : null, targetMentees: tm, menteesAchievedPct: tm ? d.mentees / tm : null };
    });
    const sum = (k) => coverage.reduce((a, c) => a + (c[k] ?? 0), 0);
    const anyT = (k) => coverage.some((c) => c[k] !== null);
    const coverageTotal = coverage.length ? {
      facilities: sum('facilities'), facilitiesVisited: sum('facilitiesVisited'), visits: sum('visits'), mentees: sum('mentees'),
      coveragePct: sum('facilities') ? sum('facilitiesVisited') / sum('facilities') : null,
      targetFacilities: anyT('targetFacilities') ? sum('targetFacilities') : null, targetMentees: anyT('targetMentees') ? sum('targetMentees') : null,
    } : null;
    if (coverageTotal) {
      // achievement counts visited facilities only in districts that have a target
      const withT = coverage.filter((c) => c.targetFacilities !== null), withM = coverage.filter((c) => c.targetMentees !== null);
      coverageTotal.targetCoveragePct = coverageTotal.targetFacilities !== null && coverageTotal.facilities ? coverageTotal.targetFacilities / coverageTotal.facilities : null;
      coverageTotal.targetAchievedPct = coverageTotal.targetFacilities ? withT.reduce((a, c) => a + Math.min(c.facilitiesVisited, c.targetFacilities), 0) / coverageTotal.targetFacilities : null;
      coverageTotal.menteesAchievedPct = coverageTotal.targetMentees ? withM.reduce((a, c) => a + c.mentees, 0) / coverageTotal.targetMentees : null;
    }

    const trends = {};
    for (const v of visits.filter((x) => x.status !== 'draft' && x.overall_pct !== null)) (trends[v.facility_id] ||= { facilityId: v.facility_id, facility: v.facility_name, district: v.district, points: [] }).points.push({ date: v.visit_date, pct: v.overall_pct, rating: v.overall_rating, templateKey: v.template_key });
    const repeat = Object.values(trends).filter((t) => t.points.length > 1).map((t) => ({ ...t, change: t.points.at(-1).pct - t.points[0].pct }));

    const disc = {}, topics = {};
    // Indicators added at visits: grouped by DHIS2 data element when given, otherwise by name (case and spacing ignored).
    const added = {};
    const tally = (d, r) => {
      if (r.status) { d.valid++; if (r.status === 'Accurate') d.accurate++; else if (r.status === 'Under-reported') d.underReported++; else d.overReported++; }
      if (r.bEqualsC) { d.bcCompared++; if (r.bEqualsC === 'Yes') d.bcMatch++; }
    };
    const blank = () => ({ valid: 0, accurate: 0, underReported: 0, overReported: 0, bcCompared: 0, bcMatch: 0, reviewFlags: 0 });
    let mentees = { total: 0, female: 0, male: 0 };
    for (const v of visits.filter((x) => x.status !== 'draft')) {
      const s = JSON.parse(v.scores); const data = JSON.parse(v.data); const tpl = getTemplate(v.template_key);
      for (const r of Object.values(s.verification.rows)) {
        const t = tpl.tracers.find((x) => x.code === r.tracer);
        const d = (disc[r.tracer] ||= { kind: 'tracer', tracer: r.tracer, name: t.name, ...blank() });
        tally(d, r);
      }
      for (const code of new Set(s.verification.flags.map((fl) => fl.code))) disc[code.split('.')[0]].reviewFlags++;
      // recomputed from the record, so visits saved before scores carried added indicators are included too
      const xv = computeExtraVerification(data.extraIndicators, tpl);
      (data.extraIndicators || []).forEach((ind, i) => {
        const name = String(ind.name || '').trim().replace(/\s+/g, ' ');
        const de = String(ind.dataElement || '').trim();
        if (!name && !de) return;
        const key = de ? `de:${de}` : `name:${name.toLowerCase()}`;
        const d = (added[key] ||= { kind: 'added', tracer: 'Added', name, dataElement: de || null, names: {}, facilities: new Set(), visits: 0, ...blank() });
        d.names[name] = (d.names[name] || 0) + 1; d.facilities.add(v.facility_id); d.visits++;
        for (const r of xv.indicators[i].rows) { tally(d, r); if (r.flags.length) d.reviewFlags++; }
      });
      for (const ses of data.sessions || []) {
        const k = ses.topic === 'Other (specify)' ? `Other: ${ses.topicOther || ''}` : ses.topic || '(blank)';
        const t = (topics[k] ||= { topic: k, sessions: 0, mentees: 0 }); t.sessions++; t.mentees += sessionTotals(ses, data.attendance).total;
      }
      const a = attendanceTotals(data.attendance); mentees.total += a.total; mentees.female += a.female; mentees.male += a.male;
    }
    const fids = new Set(facs.map((f) => f.id));
    const overdue = db.prepare("SELECT a.*, f.name AS facility, f.district FROM actions a JOIN facilities f ON f.id=a.facility_id WHERE a.status NOT IN ('Completed','Dropped') AND a.due_date < ? ORDER BY a.due_date")
      .all(today()).filter((a) => fids.has(a.facility_id))
      .map((a) => ({ id: a.id, facility: a.facility, district: a.district, itemCode: a.item_code, action: a.action, level: a.level, dueDate: a.due_date, status: a.status, daysOverdue: Math.round((Date.parse(today()) - Date.parse(a.due_date)) / 864e5) }));
    const timeliness = { onTime: 0, late: 0, pendingOverdue: 0, pendingWithinDeadline: 0 };
    for (const v of visits) {
      if (v.submitted_at) timeliness[v.submitted_at.slice(0, 10) <= v.submission_due ? 'onTime' : 'late']++;
      else if (v.submission_due) timeliness[v.submission_due < today() ? 'pendingOverdue' : 'pendingWithinDeadline']++;
    }
    const workflow = {}; for (const v of visits) workflow[v.status] = (workflow[v.status] || 0) + 1;
    const addedRows = Object.values(added).map(({ names, facilities, ...d }) => ({
      ...d, name: Object.entries(names).sort((a, b) => b[1] - a[1])[0][0] || d.dataElement, otherNames: Object.keys(names).length - 1, facilities: facilities.size,
    })).sort((a, b) => b.facilities - a.facilities || a.name.localeCompare(b.name));
    const total = blank();
    for (const d of [...Object.values(disc), ...addedRows]) for (const k of Object.keys(total)) total[k] += d[k];
    return { quarter, round, period, coverage, coverageTotal, repeatVisitTrends: repeat, discrepancies: Object.values(disc), addedIndicators: addedRows, discrepancyTotal: total, coachingTopics: Object.values(topics).sort((a, b) => b.sessions - a.sessions), mentees, overdueActions: overdue, submissionTimeliness: timeliness, workflow };
  }

  const csvCell = (v) => { let s = v === null || v === undefined ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const toCsv = (rows) => '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  function exportCsv(user, kind, q) {
    const visits = scopedVisits(user, q).filter((v) => v.status !== 'draft' || q.includeDrafts === '1');
    const rows = [];
    if (kind === 'visits') {
      const tplCodes = getTemplate(activeKey()).domains.map((d) => d.code);
      rows.push(['visit_id', 'template', 'status', 'district', 'chiefdom', 'facility', 'mfl_code', 'dhis2_uid', 'visit_date', 'visit_type', 'reporting_months', 'staff_mentored', 'female', 'male', ...tplCodes.map((c) => `${c}_pct`), 'overall_points', 'overall_max', 'overall_pct', 'overall_rating', 'dv_ab_valid', 'dv_ab_accurate', 'dv_bc_compared', 'dv_bc_match', 'submission_due', 'submitted_at', 'approved_at']);
      for (const v of visits) {
        const d = JSON.parse(v.data), s = JSON.parse(v.scores), a = attendanceTotals(d.attendance), sm = s.verificationAll || s.verification.summary;
        rows.push([v.id, v.template_key, v.status, v.district, v.chiefdom, v.facility_name, d.header.mflCode, d.header.dhis2OrgUnit, v.visit_date, v.visit_type, (d.header.reportingMonths || []).join(' '), a.total, a.female, a.male,
          ...tplCodes.map((c) => s.domains.find((x) => x.code === c)?.pct ?? ''), s.overall.points, s.overall.max, s.overall.pct ?? '', s.overall.rating ?? 'Not scored', sm.abValid, sm.abAccurate, sm.bcCompared, sm.bcMatch, v.submission_due, v.submitted_at, v.approved_at]);
      }
    } else if (kind === 'items') {
      rows.push(['visit_id', 'district', 'facility', 'visit_date', 'item_code', 'response', 'points', 'max', 'auto_coverage', 'findings']);
      for (const v of visits) { const d = JSON.parse(v.data), s = JSON.parse(v.scores); for (const [code, it] of Object.entries(s.items)) rows.push([v.id, v.district, v.facility_name, v.visit_date, code, it.response ?? (it.state === 'unscored' ? 'Not scored' : ''), it.points ?? '', it.max ?? '', it.auto?.coverage ?? '', d.assessment?.[code]?.findings ?? '']); }
    } else if (kind === 'verification') {
      rows.push(['visit_id', 'district', 'facility', 'visit_date', 'code', 'month', 'A_recount', 'B_summary', 'C_dhis2', 'C_source', 'vf_a_b', 'vf_a_c', 'b_equals_c', 'status', 'notes', 'reason', 'indicator', 'dhis2_data_element', 'counts_in_C4.5_C7.4']);
      for (const v of visits) {
        const d = JSON.parse(v.data), s = JSON.parse(v.scores);
        for (const r of Object.values(s.verification.rows)) { const raw = d.verification?.[r.code] || {}; rows.push([v.id, v.district, v.facility_name, v.visit_date, r.code, raw.month, r.a, r.b, r.c, raw.cSource?.type || (r.c !== null ? 'manual' : ''), r.vfAB, r.vfAC, r.bEqualsC, r.status, r.notes.join('; '), raw.reason, '', '', 'yes']); }
        (s.extraVerification?.indicators || []).forEach((x, i) => x.rows.forEach((r, j) => { const ind = d.extraIndicators?.[i] || {}, raw = ind.rows?.[j] || {}; rows.push([v.id, v.district, v.facility_name, v.visit_date, r.code, raw.month, r.a, r.b, r.c, raw.cSource?.type || (r.c !== null ? 'manual' : ''), r.vfAB, r.vfAC, r.bEqualsC, r.status, r.notes.join('; '), raw.reason, ind.name, ind.dataElement, 'yes']); }));
      }
    } else if (kind === 'actions') {
      rows.push(['action_id', 'district', 'facility', 'origin_visit_id', 'item_code', 'gap', 'action', 'responsible', 'level', 'due_date', 'status', 'effective_status', 'updates']);
      const fids = new Set(facilitiesInScope(user).filter((f) => !q.district || f.district === q.district).map((f) => f.id));
      for (const a of db.prepare('SELECT a.*, f.name AS facility, f.district FROM actions a JOIN facilities f ON f.id=a.facility_id ORDER BY f.district, f.name, a.due_date').all().filter((x) => fids.has(x.facility_id))) {
        const h = actionWithHistory(a);
        rows.push([a.id, a.district, a.facility, a.origin_visit_id, a.item_code, a.gap, a.action, a.responsible, a.level, a.due_date, a.status, h.effectiveStatus, h.history.map((x) => `${x.at.slice(0, 10)} ${x.status}${x.comment ? ' (' + x.comment + ')' : ''}`).join(' | ')]);
      }
    } else if (kind === 'added-indicators') {
      // One row per indicator-month for indicators added at visits; filter with ?district=
      if (q.district) {
        const known = getTemplate(activeKey()).lists.Districts.values;
        if (!known.includes(q.district)) throw new HttpError(400, `Unknown district "${q.district}"`);
        if (!facilitiesInScope(user).some((f) => f.district === q.district)) throw new HttpError(403, `${q.district} is outside your assigned districts`);
      }
      rows.push(['visit_id', 'visit_status', 'district', 'chiefdom', 'facility', 'dhis2_org_unit', 'visit_date', 'indicator_code', 'indicator_name', 'dhis2_data_element', 'source_register', 'group_key',
        'month', 'A_recount', 'B_summary', 'C_dhis2', 'C_source', 'vf_a_b', 'vf_a_c', 'b_equals_c', 'status', 'review_flags', 'notes', 'reason', 'counts_in_C4.5_C7.4']);
      for (const v of visits) {
        const d = JSON.parse(v.data);
        if (!d.extraIndicators?.length) continue;
        const xv = computeExtraVerification(d.extraIndicators, getTemplate(v.template_key));
        d.extraIndicators.forEach((ind, i) => {
          const name = String(ind.name || '').trim().replace(/\s+/g, ' '), de = String(ind.dataElement || '').trim();
          const key = de ? `de:${de}` : `name:${name.toLowerCase()}`;
          xv.indicators[i].rows.forEach((r, j) => {
            const raw = ind.rows?.[j] || {};
            rows.push([v.id, v.status, v.district, v.chiefdom, v.facility_name, d.header?.dhis2OrgUnit, v.visit_date, r.code.split('.')[0], name, de, ind.source, key,
              raw.month, r.a, r.b, r.c, raw.cSource?.type || (r.c !== null ? 'manual' : ''), r.vfAB, r.vfAC, r.bEqualsC, r.status, r.flags.join(' '), r.notes.join('; '), raw.reason, 'yes']);
          });
        });
      }
    } else if (kind === 'coaching') {
      rows.push(['visit_id', 'district', 'facility', 'visit_date', 'session', 'topic', 'method', 'male', 'female', 'total', 'demonstrated', 'key_issues']);
      for (const v of visits) { const d = JSON.parse(v.data); (d.sessions || []).forEach((s, i) => { const t = sessionTotals(s, d.attendance); rows.push([v.id, v.district, v.facility_name, v.visit_date, i + 1, s.topic === 'Other (specify)' ? `Other: ${s.topicOther || ''}` : s.topic, s.method, t.male, t.female, t.total, s.demonstrated, s.keyIssues]); }); }
    } else if (kind === 'attendance') {
      // restricted: only rows for visits whose contacts the user may see
      rows.push(['visit_id', 'district', 'facility', 'visit_date', 'name', 'cadre', 'sex', 'hmis_role', 'phone', 'sessions', 'acknowledged']);
      let allowed = 0;
      for (const v of visits) {
        if (!canSeeRestricted(user, v, { id: v.facility_id, district: v.district })) continue;
        allowed++;
        const d = JSON.parse(v.data);
        for (const p of (d.attendance || []).filter((x) => x.name)) rows.push([v.id, v.district, v.facility_name, v.visit_date, p.name, p.cadre, p.sex, p.hmisRole, p.phone, (p.sessions || []).map((sid) => d.sessions.findIndex((s) => s.id === sid) + 1).join(' '), p.ack?.signedAt ? 'yes' : 'no']);
      }
      if (!allowed && visits.length) throw new HttpError(403, 'Attendance registers contain staff contact details and are restricted to the visit team, the district M&E Officer and DPPI administrators');
      audit(user, 'export', 'attendance', 'exported', { rows: rows.length - 1, district: q.district || null });
    } else throw new HttpError(404, 'Unknown export');
    audit(user, 'export', kind, 'exported', { rows: rows.length - 1, district: q.district || null });
    return toCsv(rows);
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  function serveStatic(req, res, pathname) {
    let base = path.join(ROOT, 'public'), rel = pathname;
    if (pathname.startsWith('/shared/')) { base = path.join(ROOT, 'shared'); rel = pathname.slice(7); }
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(base, rel));
    if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return false;
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
    return true;
  }
  const readBody = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 15e6) { reject(new HttpError(413, 'Payload too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'Invalid JSON')); } });
  });
  function authenticate(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    if (!m) throw new HttpError(401, 'Sign in required');
    const t = db.prepare('SELECT * FROM auth_tokens WHERE token=?').get(crypto.createHash('sha256').update(m[1]).digest('hex'));
    if (!t || t.expires_at < now()) throw new HttpError(401, 'Session expired — sign in again');
    return userRow(db.prepare('SELECT * FROM users WHERE id=?').get(t.user_id));
  }

  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler, opts });

  route('POST', '/api/login', async (req) => {
    const { username, password } = await readBody(req);
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(String(username || '').trim().toLowerCase());
    if (!u || hashPassword(String(password || ''), u.pw_salt).hash !== u.pw_hash) { audit(null, 'auth', String(username), 'login_failed'); throw new HttpError(401, 'Wrong username or password'); }
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO auth_tokens(token,user_id,expires_at) VALUES(?,?,?)').run(crypto.createHash('sha256').update(token).digest('hex'), u.id, new Date(Date.now() + 30 * 864e5).toISOString());
    audit(u, 'auth', u.id, 'login');
    return { token, user: userRow(u) };
  }, { public: true });

  route('GET', '/api/health', () => ({ ok: true, time: now(), dhis2: dhis2Status() }), { public: true });

  route('GET', '/api/bootstrap', (req, user) => {
    const facs = facilitiesInScope(user);
    const templates = db.prepare('SELECT key, active FROM templates').all();
    const history = {};
    for (const f of facs) history[f.id] = facilityHistory(f.id);
    return {
      user: { ...user, roleLabel: ROLE_LABELS[user.role] }, serverTime: now(), holidays: HOLIDAYS, dhis2: dhis2Status(),
      activeTemplateKey: templates.find((t) => t.active)?.key,
      templates: Object.fromEntries(templates.map((t) => [t.key, templateWithDecisions(t.key)])),
      facilities: facs.map((f) => ({ id: f.id, name: f.name, district: f.district, chiefdom: f.chiefdom, type: f.type, ownership: f.ownership, mflCode: f.mfl_code, dhis2Uid: f.dhis2_uid, lat: f.lat, lng: f.lng })),
      history,
    };
  });

  route('GET', '/api/visits', (req, user, p, q) => scopedVisits(user, q).map((v) => ({ ...summary(v), facility: v.facility_name, district: v.district })));
  route('GET', '/api/visits/:id', (req, user, p) => {
    const row = db.prepare('SELECT * FROM visits WHERE id=?').get(p.id);
    if (!row || !canAccessFacility(user, facility(row.facility_id))) throw new HttpError(404, 'Visit not found');
    return visitDto(row, user);
  });
  route('PUT', '/api/visits/:id', async (req, user, p) => saveVisit(user, p.id, await readBody(req)));
  route('POST', '/api/visits/:id/return', async (req, user, p) => reviewTransition(user, p.id, 'return', await readBody(req)));
  route('POST', '/api/visits/:id/approve', async (req, user, p) => reviewTransition(user, p.id, 'approve', await readBody(req)));
  route('GET', '/api/visits/:id/report', (req, user, p) => {
    const row = db.prepare('SELECT * FROM visits WHERE id=?').get(p.id);
    const f = row && facility(row.facility_id);
    if (!row || !canAccessFacility(user, f)) throw new HttpError(404, 'Visit not found');
    const restricted = canSeeRestricted(user, row, f);
    audit(user, 'visit', p.id, 'report_viewed', { restricted });
    return { html: renderReport(visitDto(row, user), getTemplate(row.template_key), { restricted, holidays: HOLIDAYS, today: today() }) };
  }, { html: true });
  route('GET', '/api/visits/:id/audit', (req, user, p) => {
    const row = db.prepare('SELECT * FROM visits WHERE id=?').get(p.id);
    if (!row || !(canReview(user, facility(row.facility_id)) || row.created_by === user.id)) throw new HttpError(403, 'Not allowed');
    return db.prepare('SELECT a.at, a.event, a.detail, u.name AS user FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE entity_id=? ORDER BY a.id').all(p.id).map((r) => ({ ...r, detail: r.detail && JSON.parse(r.detail) }));
  });
  route('GET', '/api/facilities/:id/history', (req, user, p) => {
    if (!canAccessFacility(user, facility(p.id))) throw new HttpError(404, 'Facility not found');
    return facilityHistory(p.id);
  });
  route('GET', '/api/dashboard', (req, user, p, q) => dashboard(user, q));
  route('GET', '/api/rounds', () => ({ rounds: listRounds(), facilitiesByDistrict: facilityCounts(), districts: DISTRICTS }));
  route('POST', '/api/rounds', async (req, user) => saveRound(user, null, await readBody(req)));
  route('PUT', '/api/rounds/:id', async (req, user, p) => saveRound(user, p.id, { ...(await readBody(req)), __existing: true }));
  route('DELETE', '/api/rounds/:id', (req, user, p) => {
    if (!canSetTargets(user) || limitedTo(user)) throw new HttpError(403, 'Only national administrators and country-wide DPPI reviewers delete rounds');
    const r = db.prepare('SELECT * FROM rounds WHERE id=?').get(p.id);
    if (!r) throw new HttpError(404, 'Round not found');
    tx(db, () => { db.prepare('DELETE FROM rounds WHERE id=?').run(p.id); audit(user, 'round', p.id, 'deleted', { name: r.name }); });
    return { deleted: true };
  });
  route('GET', '/api/export/:kind', (req, user, p, q) => {
    if (user.role === 'national_viewer' && p.kind.replace(/\.csv$/, '') === 'attendance') throw new HttpError(403, 'Attendance export is restricted');
    return exportCsv(user, p.kind.replace(/\.csv$/, ''), q);
  }, { csv: true });
  route('GET', '/api/dhis2/values', async (req, user, p, q) => {
    const f = facility(q.facilityId);
    if (!canAccessFacility(user, f)) throw new HttpError(404, 'Facility not found');
    const months = String(q.months || '').split(',').filter((m) => /^\d{4}-\d{2}$/.test(m));
    const tpl = getTemplate(q.templateKey || activeKey());
    const extra = [...new Set(String(q.extra || '').split(',').map((x) => x.trim()).filter((x) => /^[A-Za-z][A-Za-z0-9]{10}(\.[A-Za-z][A-Za-z0-9]{10})?$/.test(x)))].slice(0, 20);
    const r = await fetchFacilityValues(f, months, tpl, extra);
    if (r.available) {
      tx(db, () => {
        for (const [code, byM] of Object.entries(r.tracers)) for (const [m, v] of Object.entries(byM))
          db.prepare('INSERT OR REPLACE INTO dhis2_values VALUES(?,?,?,?,?,?)').run(f.id, m.replace('-', ''), code, v, r.source, r.fetchedAt);
        for (const [m, v] of Object.entries(r.reportingRates)) db.prepare('INSERT OR REPLACE INTO dhis2_values VALUES(?,?,?,?,?,?)').run(f.id, m.replace('-', ''), 'REPORTING_RATE', v, r.source, r.fetchedAt);
      });
      audit(user, 'dhis2', f.id, 'fetched', { months, source: r.source });
    }
    return r;
  });
  route('GET', '/api/accounts', (req, user) => {
    if (user.role !== 'national_admin') throw new HttpError(403, 'Only national administrators can manage accounts');
    const accounts = db.prepare('SELECT username, name, role, districts FROM users ORDER BY name, username').all()
      .map((account) => ({ ...account, districts: JSON.parse(account.districts) }));
    return { accounts, districts: DISTRICTS };
  });
  route('POST', '/api/accounts', async (req, user) => {
    if (user.role !== 'national_admin') throw new HttpError(403, 'Only national administrators can create accounts');
    const body = await readBody(req);
    const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    const role = body?.role;
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(username)) throw new HttpError(400, 'Enter a username using letters, numbers, dots, underscores or hyphens');
    if (!name || name.length > 120) throw new HttpError(400, 'Enter a name of up to 120 characters');
    if (!['mentor', 'national_mentor', 'dppi_reviewer'].includes(role)) throw new HttpError(400, 'Select a mentor or reviewer role');
    const districts = body.districts ?? [];
    if (!Array.isArray(districts) || districts.some((district) => !DISTRICTS.includes(district))) throw new HttpError(400, 'Select valid districts');
    if (role === 'mentor' && !districts.length) throw new HttpError(400, 'Select at least one district');
    if (role === 'national_mentor' && districts.length) throw new HttpError(400, 'National mentors do not need district assignments');
    const scope = [...new Set(districts)]; // for dppi_reviewer, none selected = all districts
    const password = crypto.randomBytes(12).toString('base64url');
    const { salt, hash } = hashPassword(password);
    const id = uuid();
    tx(db, () => {
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) throw new HttpError(409, 'Username already exists');
      db.prepare('INSERT INTO users(id,username,name,role,level,districts,facilities,pw_salt,pw_hash) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(id, username, name, role, role === 'mentor' ? 'District' : 'National', JSON.stringify(scope), '[]', salt, hash);
      audit(user, 'user', id, 'created', { username, role, districts: scope });
    });
    return { account: { username, name, role, districts: scope }, password };
  });

  route('GET', '/api/templates', (req, user) => db.prepare('SELECT key,status,active,loaded_at FROM templates').all().map((t) => ({ ...t, decisions: db.prepare('SELECT * FROM twg_decisions WHERE template_key=?').all(t.key), visits: db.prepare('SELECT COUNT(*) n FROM visits WHERE template_key=?').get(t.key).n })));
  route('POST', '/api/templates/:key/decisions', async (req, user, p) => {
    if (user.role !== 'national_admin') throw new HttpError(403, 'Only DPPI administrators record TWG decisions');
    if (!getTemplate(decodeURIComponent(p.key))) throw new HttpError(404, 'Unknown template');
    const b = await readBody(req);
    if (!b.topic || !b.decision) throw new HttpError(400, 'topic and decision are required');
    const id = uuid();
    db.prepare('INSERT INTO twg_decisions VALUES(?,?,?,?,?,?,?,?,?)').run(id, decodeURIComponent(p.key), b.topic, b.decision, b.detail || null, b.meetingDate || null, b.reference || null, user.id, now());
    audit(user, 'template', decodeURIComponent(p.key), 'twg_decision', b);
    return { id };
  });
  route('POST', '/api/templates/:key/activate', (req, user, p) => {
    if (user.role !== 'national_admin') throw new HttpError(403, 'Only DPPI administrators change the active template');
    const key = decodeURIComponent(p.key);
    if (!getTemplate(key)) throw new HttpError(404, 'Unknown template');
    tx(db, () => { db.prepare('UPDATE templates SET active=0').run(); db.prepare('UPDATE templates SET active=1 WHERE key=?').run(key); audit(user, 'template', key, 'activated'); });
    return { active: key };
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (status, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      if (!url.pathname.startsWith('/api/')) {
        if (req.method === 'GET' && serveStatic(req, res, url.pathname)) return;
        return send(404, { error: 'Not found' });
      }
      for (const r of routes) {
        const m = r.re.exec(url.pathname);
        if (!m || r.method !== req.method) continue;
        const user = r.opts.public ? null : authenticate(req);
        const out = await r.handler(req, user, m.groups || {}, Object.fromEntries(url.searchParams));
        if (r.opts.csv) return send(200, out, 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="hmis-${m.groups.kind.replace(/\.csv$/, '')}-${today()}.csv"` });
        if (r.opts.html && url.searchParams.get('format') === 'html') return send(200, out.html, 'text/html; charset=utf-8');
        return send(200, out);
      }
      send(404, { error: 'Not found' });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      send(e.status || 500, { error: e.message, ...(e.extra || {}) });
    }
  });
  return { server, db, hashPassword };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { server, db } = createApp();
  ensureDefaultFacilities(db);
  const port = Number(process.env.PORT || 8080);
  server.listen(port, () => console.log(`HMIS mentorship server on http://localhost:${port}  (DHIS2: ${dhis2Status().mode})`));
}
