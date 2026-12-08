// HMIS Coaching & Mentorship — offline-first client.
import * as E from '/shared/engine.js';
import { renderReport } from '/shared/report.js';
import { kvGet, kvSet, kvDel, visitAll, visitGet, visitPut, persistStorage, withLock } from './store.js';
import { api, ApiError, NetworkError, syncAll, syncLabel, onSyncChange, downloadBootstrap, startAutoSync, fromServer, contentOf, pushVisit } from './sync.js';
import { esc, $, $$, opts, toast, modal, signatureDialog, download } from './ui.js';

const app = $('#app');
const S = { session: null, boot: null, rec: null, tab: 'A' };
const todayIso = () => new Date().toISOString().slice(0, 10);
const tplOf = (rec) => S.boot?.templates?.[rec.templateKey];
const list = (tpl, name) => tpl.lists[name].values;
const editable = (rec) => ['draft', 'returned'].includes(rec.status || 'draft') && !rec.redacted && rec.sync?.state !== 'conflict';
const canMentor = () => ['mentor', 'national_mentor', 'national_admin'].includes(S.session?.user.role);
export const APP_VERSION = '1.11.0';
const canReview = () => ['dppi_reviewer', 'national_admin'].includes(S.session?.user.role);
const canSetTargets = () => ['dppi_reviewer', 'national_admin'].includes(S.session?.user.role);
const REVIEWER = 'DPPI HMIS Specialist / M&E Specialist';

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function main() {
  if ('serviceWorker' in navigator) {
    // When a new version of the app is installed, save any open work and reload so it takes effect at once.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', async () => {
      if (!hadController || reloading) return;
      reloading = true;
      try { await flushSave(); } catch {}
      location.reload();
    });
    navigator.serviceWorker.register('/sw.js').then((r) => r.update()).catch(() => {});
  }
  persistStorage();
  S.session = await kvGet('session');
  S.boot = await kvGet('bootstrap');
  window.addEventListener('hashchange', route);
  window.addEventListener('online', renderTopbar);
  window.addEventListener('offline', renderTopbar);
  onSyncChange(async () => {
    renderTopbar();
    if (S.rec) {
      const fresh = await visitGet(S.rec.id);
      if (fresh) {
        const statusChanged = fresh.status !== S.rec.status || fresh.sync?.state !== S.rec.sync?.state;
        const sameContent = fresh.localUpdatedAt === S.rec.localUpdatedAt;
        // Update in place: open dialogs and handlers hold a reference to S.rec, and replacing the
        // object would send their changes (e.g. a signature) to a stale copy.
        if (sameContent) { for (const k of Object.keys(S.rec)) if (!(k in fresh)) delete S.rec[k]; Object.assign(S.rec, fresh); }
        else Object.assign(S.rec, { sync: fresh.sync, serverRevision: fresh.serverRevision, status: fresh.status, submittedAt: fresh.submittedAt, submissionDue: fresh.submissionDue });
        renderVisitChrome();
        if (statusChanged && $('#vbody')) renderTab();
      }
    }
    else if (location.hash === '' || location.hash === '#/') renderHome();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushSave(); });
  window.addEventListener('pagehide', flushSave);
  startAutoSync();
  route();
}

function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  const parts = h.split('?')[0].split('/').filter(Boolean);
  const q = Object.fromEntries(new URLSearchParams(h.split('?')[1] || ''));
  if (!S.session) return renderLogin();
  if (parts[0] !== 'visit') S.rec = null;
  renderTopbar();
  if (parts[0] === 'visit' && parts[1]) return openVisit(parts[1], parts[2] || 'A');
  if (parts[0] === 'new') return renderNew(q);
  if (parts[0] === 'review' && parts[1]) return renderReviewOne(parts[1]);
  if (parts[0] === 'review') return renderReviewQueue();
  if (parts[0] === 'dashboard' && parts[1] === 'rounds') return renderRounds(q);
  if (parts[0] === 'dashboard') return renderDashboard(q);
  if (parts[0] === 'accounts') return renderAccounts();
  if (parts[0] === 'admin') return renderAdmin();
  return renderHome();
}

async function renderTopbar() {
  const bar = $('#topbar');
  if (!S.session) { bar.innerHTML = ''; return; }
  const all = await visitAll();
  const pending = all.filter((r) => r.dirty || r.sync?.pending).length;
  const attention = all.filter((r) => ['conflict', 'attention'].includes(r.sync?.state)).length;
  bar.innerHTML = `
    <a href="#/" class="brand"><img src="/icon.svg" alt="" width="28" height="28"><span>HMIS Mentor</span></a>
    <nav>
      ${canReview() ? '<a href="#/review">Review</a>' : ''}
      <a href="#/dashboard">Dashboard</a>
      ${S.session.user.role === 'national_admin' ? '<a href="#/admin">Templates</a> <a href="#/accounts">Users</a>' : ''}
    </nav>
    <span class="net ${navigator.onLine ? 'on' : 'off'}" title="Connection">${navigator.onLine ? 'Online' : 'Offline'}</span>
    <button class="chip ${attention ? 'warn' : pending ? 'pend' : ''}" id="sync-btn" title="Sync now">${attention ? `${attention} need attention` : pending ? `${pending} to sync` : 'All synced'}</button>
    <button class="link" id="logout">${esc(S.session.user.name)} · Sign out</button><span class="ver" title="App version">v${APP_VERSION}</span>`;
  $('#sync-btn').onclick = async () => {
    await flushSave();
    const log = await syncAll();
    if (log.some((l) => l.offline)) toast('Offline — your work is saved on this device and will sync later', 'warn');
    else if (log.some((l) => l.auth)) { toast('Session expired — sign in again to sync', 'warn'); }
    else toast('Sync complete');
    if (navigator.onLine) { try { S.boot = await downloadBootstrap(); } catch {} }
  };
  $('#logout').onclick = async () => {
    if (pending && !confirm(`${pending} visit(s) are not yet synced. They stay on this device, but you must sign in again as the same user to upload them. Sign out?`)) return;
    await kvDel('session'); S.session = null; location.hash = '#/'; route();
  };
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
function renderLogin() {
  $('#topbar').innerHTML = '';
  app.innerHTML = `<section class="card narrow"><img src="/icon.svg" width="56" height="56" alt="">
    <h1>HMIS Coaching and Mentorship</h1><p class="muted">Ministry of Health, Sierra Leone — DPPI / HMIS Unit</p>
    <form id="login"><label>Username<input name="username" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <p class="err" id="lerr"></p><button>Sign in</button></form>
    <p class="muted small">Sign in once while online. After that the tool works offline on this device.</p></section>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const r = await api('/api/login', { method: 'POST', body: Object.fromEntries(fd) });
      const prev = await kvGet('session');
      if (prev && prev.user.id !== r.user.id) {
        const unsynced = (await visitAll()).filter((v) => v.dirty && v.ownerId === prev.user.id);
        if (unsynced.length) { $('#lerr').textContent = `This device holds ${unsynced.length} unsynced visit(s) of ${prev.user.name}. They must sign in and sync first.`; return; }
      }
      S.session = r; await kvSet('session', r);
      S.boot = await downloadBootstrap();
      location.hash = '#/'; route();
    } catch (err) { $('#lerr').textContent = err instanceof NetworkError ? 'No connection — first sign-in needs the network' : err.message; }
  };
}

// ---------------------------------------------------------------------------
// Home: offline readiness, local visits, facilities
// ---------------------------------------------------------------------------
async function renderHome() {
  const b = S.boot;
  const user = S.session.user;
  const local = (await visitAll()).filter((r) => r.ownerId === user.id || !r.ownerId).sort((a, b) => (b.localUpdatedAt || '').localeCompare(a.localUpdatedAt || ''));
  const facById = Object.fromEntries((b?.facilities || []).map((f) => [f.id, f]));
  const activeTpl = b?.templates?.[b.activeTemplateKey];
  app.innerHTML = `
    <section class="card">
      <div class="row-between"><div><h2>Prepare for travel</h2>
        <p class="muted">${b ? `Downloaded ${new Date(b.downloadedAt).toLocaleString()}: ${b.facilities.length} facilities, template <b>${esc(activeTpl?.versionLabel)}</b>, visit history and open actions.` : 'Nothing downloaded yet.'}</p></div>
        <button id="dl" ${navigator.onLine ? '' : 'disabled'}>Download for offline use</button></div>
    </section>
    ${canMentor() ? `<section class="card"><div class="row-between"><h2>Visits on this device</h2><a class="btn" href="#/new">+ New visit</a></div>
      ${local.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Facility</th><th>Date</th><th>Type</th><th>Status</th><th>Sync</th><th></th></tr></thead><tbody>
      ${local.map((r) => { const l = syncLabel(r); return `<tr><td>${esc(r.header?.facilityName)}</td><td>${esc(r.header?.visitDate)}</td><td>${esc(r.header?.visitType)}</td>
        <td><span class="status s-${esc(r.status || 'draft')}">${esc(r.status || 'draft')}</span>${r.submitRequested ? '<div class="small">Submitted on device — waiting to upload</div>' : ''}${r.status === 'returned' ? `<div class="small err">${esc(r.returnedReason)}</div>` : ''}</td>
        <td><span class="sync sync-${l.key}" data-sync="${r.id}">${esc(l.text)}</span></td><td><a href="#/visit/${r.id}/A">Open</a></td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted">No visits yet.</p>'}
    </section>` : ''}
    <section class="card"><h2>Facilities in my scope</h2>
      <input id="fsearch" type="search" placeholder="Search facility, chiefdom, district, MFL code…" aria-label="Search facilities">
      <div class="table-wrap"><table class="list"><thead><tr><th>Facility</th><th class="hide-sm">District / chiefdom</th><th>Last visit</th><th>Score</th><th>Open actions</th><th></th></tr></thead><tbody id="ftable"></tbody></table></div>
    </section>`;
  const drawFacilities = () => {
    const q = $('#fsearch').value.toLowerCase();
    $('#ftable').innerHTML = (b?.facilities || []).filter((f) => !q || `${f.name} ${f.district} ${f.chiefdom} ${f.mflCode} ${f.type}`.toLowerCase().includes(q)).map((f) => {
      const h = b.history[f.id] || { visits: [], openActions: [] };
      const last = h.visits.find((v) => v.status !== 'draft');
      const overdue = h.openActions.filter((a) => E.effectiveStatus(a, todayIso()) === 'Overdue').length;
      return `<tr><td><b>${esc(f.name)}</b><div class="small muted">${esc(f.chiefdom)}, ${esc(f.district)} · ${esc(f.type)}${f.mflCode ? ` · MFL ${esc(f.mflCode)}` : ""}</div></td><td class="hide-sm">${esc(f.district)} / ${esc(f.chiefdom)}</td>
        <td>${last ? esc(last.visitDate) : '—'}</td><td>${last ? `<span class="r-${(last.overallRating || 'none').toLowerCase()}">${E.fmtPct(last.overallPct)}</span>` : '—'}</td>
        <td>${h.openActions.length}${overdue ? ` <span class="badge warn">${overdue} overdue</span>` : ''}</td>
        <td>${canMentor() ? `<a href="#/new?facility=${f.id}">Start visit</a>` : ''}</td></tr>`;
    }).join('');
  };
  $('#fsearch').oninput = drawFacilities;
  drawFacilities();
  $('#dl').onclick = async () => {
    try { S.boot = await downloadBootstrap(); toast('Ready for offline use'); renderHome(); } catch (e) { toast(e.message, 'warn'); }
  };
}

// ---------------------------------------------------------------------------
// New visit
// ---------------------------------------------------------------------------
function defaultMonths(visitDate) {
  const d = new Date(visitDate + 'T00:00:00Z');
  return [3, 2, 1].map((k) => { const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1)); return x.toISOString().slice(0, 7); });
}

function renderNew(q) {
  const b = S.boot;
  if (!b) { app.innerHTML = '<section class="card"><p>Download facilities first (Home → Download for offline use).</p></section>'; return; }
  const tpl = b.templates[b.activeTemplateKey];
  app.innerHTML = `<section class="card narrow"><h2>New mentorship visit</h2>
    <label>Facility<input id="nf-search" type="search" placeholder="Type to search…" list="nf-list" value="${esc(b.facilities.find((f) => f.id === q.facility)?.name || '')}">
    <datalist id="nf-list">${b.facilities.map((f) => `<option value="${esc(f.name)}">${esc(f.district)} · ${esc(f.chiefdom)}${f.mflCode ? ` · ${esc(f.mflCode)}` : ""}</option>`).join('')}</datalist></label>
    <label>Visit type<select id="nf-type">${opts(list(tpl, 'VisitType'), '')}</select></label>
    <label>Visit date<input id="nf-date" type="date" value="${todayIso()}" max="${todayIso()}"></label>
    <p id="nf-info" class="muted"></p><p class="err" id="nf-err"></p>
    <div class="row-end"><a href="#/" class="btn secondary">Cancel</a><button id="nf-go">Start visit</button></div></section>`;
  const fac = () => b.facilities.find((f) => f.name === $('#nf-search').value);
  const info = () => {
    const f = fac(); if (!f) { $('#nf-info').textContent = ''; return; }
    const h = b.history[f.id];
    const last = h.visits.find((v) => v.status !== 'draft');
    $('#nf-info').innerHTML = `${esc(f.district)} · ${esc(f.chiefdom)} · ${esc(f.type)}. ${last ? `Last visit ${esc(last.visitDate)} (${E.fmtPct(last.overallPct)}).` : 'No previous visit on record.'} ${h.openActions.length} unfinished action(s) will be loaded for follow-up.`;
    if (!$('#nf-type').value) $('#nf-type').value = last ? 'Follow-up visit' : 'Initial visit';
  };
  $('#nf-search').oninput = info; info();
  $('#nf-go').onclick = async () => {
    const f = fac(); const type = $('#nf-type').value; const date = $('#nf-date').value;
    if (!f || !type || !date) { $('#nf-err').textContent = 'Choose a facility, visit type and date'; return; }
    const rec = newVisit(f, type, date);
    await visitPut(rec);
    location.hash = `#/visit/${rec.id}/A`;
  };
}

function newVisit(f, type, date) {
  const b = S.boot, tpl = b.templates[b.activeTemplateKey];
  const h = b.history[f.id] || { visits: [], openActions: [] };
  const last = h.visits.find((v) => v.status !== 'draft');
  const months = defaultMonths(date);
  const verification = {};
  for (const t of tpl.tracers) t.rows.forEach((r, i) => { verification[r.code] = { month: months[i] || '', a: '', b: '', c: '', reason: '' }; });
  return {
    id: crypto.randomUUID(), ownerId: S.session.user.id, facilityId: f.id, templateKey: b.activeTemplateKey, previousVisitId: last?.id || null,
    header: { district: f.district, chiefdom: f.chiefdom, facilityName: f.name, facilityType: f.type, ownership: f.ownership, mflCode: f.mflCode, dhis2OrgUnit: f.dhis2Uid,
      visitDate: date, visitType: type, reportingMonths: months, gps: null, inChargeName: '', inChargePhone: '', mentorshipTeam: S.session.user.name, previousVisitDate: last?.visitDate || '', reportingRates: {} },
    extraIndicators: [],
    previousActions: type === 'Initial visit' ? [] : carryActions(h.openActions),
    assessment: {}, verification, sessions: [], attendance: [],
    findings: { strengths: ['', '', ''], gaps: ['', '', ''], challengesFacility: ['', ''], challengesDistrict: ['', ''], challengesNational: ['', ''], actionsTaken: ['', '', ''] },
    actions: [], signoff: {}, status: 'draft', dirty: true, localUpdatedAt: new Date().toISOString(), createdAt: new Date().toISOString(), sync: {},
  };
}
const carryActions = (open) => open.map((a) => ({ actionId: a.id, snapshot: { itemCode: a.itemCode, gap: a.gap, action: a.action, responsible: a.responsible, level: a.level, dueDate: a.dueDate, resources: a.resources, statusBefore: a.status, originVisitId: a.originVisitId, history: a.history }, status: '', comment: '' }));

// ---------------------------------------------------------------------------
// Visit editor
// ---------------------------------------------------------------------------
const TABS = [['A', 'A. Visit'], ['B', 'B. Previous actions'], ['C', 'C–D. Assessment'], ['DV', 'Data verification'], ['E', 'E. Coaching'], ['ATT', 'Attendance'], ['F', 'F–H. Findings'], ['I', 'I. Action plan'], ['J', 'J. Sign-off'], ['R', 'Report']];

async function openVisit(id, tab) {
  if (!S.rec || S.rec.id !== id) {
    await flushSave();
    S.rec = await visitGet(id);
    if (!S.rec && navigator.onLine) { try { const full = await api(`/api/visits/${id}`); S.rec = fromServer(full); await visitPut(S.rec); } catch {} }
  }
  if (!S.rec) { app.innerHTML = '<section class="card">Visit not found on this device.</section>'; return; }
  upgradeDraftTemplate(S.rec);
  S.tab = tab;
  app.innerHTML = `<div id="vchrome"></div><nav class="tabs" role="tablist">${TABS.map(([k, l]) => `<a role="tab" href="#/visit/${id}/${k}" class="${k === tab ? 'on' : ''}" aria-selected="${k === tab}">${l}</a>`).join('')}</nav><div id="vbody"></div>`;
  renderVisitChrome();
  renderTab();
}

/** A visit still in draft (never submitted) on a superseded, unapproved template moves to the active approved one.
 *  Answers to items that no longer exist (e.g. C2.4 in v1.1, DV5 in v1.2) are dropped and new indicators added; submitted, returned and approved visits keep their template. */
function upgradeDraftTemplate(rec) {
  const key = S.boot?.activeTemplateKey, act = S.boot?.templates?.[key], cur = tplOf(rec);
  if (!act || !cur || rec.templateKey === key || cur.status === 'approved' || act.status !== 'approved') return;
  if ((rec.status || 'draft') !== 'draft' || rec.submittedAt || !editable(rec)) return;
  const codes = new Set(act.domains.flatMap((d) => d.items.map((i) => i.code)));
  for (const k of Object.keys(rec.assessment || {})) if (!codes.has(k)) delete rec.assessment[k];
  // data verification: drop indicators no longer in the tool, add the new ones using the visit's reporting months
  const rows = new Set(act.tracers.flatMap((t) => t.rows.map((r) => r.code))), months = rec.header?.reportingMonths || [];
  rec.verification ||= {};
  for (const k of Object.keys(rec.verification)) if (!rows.has(k)) delete rec.verification[k];
  for (const t of act.tracers) t.rows.forEach((r, i) => { rec.verification[r.code] ||= { month: months[i] || '', a: '', b: '', c: '', reason: '' }; });
  rec.templateKey = key;
  markChanged();
  toast(`This draft now uses ${act.versionLabel}. Items and indicators removed from the tool were dropped and new indicators added${Object.values(rec.signoff || {}).some(Boolean) ? '; please sign again' : ''}.`);
}

function renderVisitChrome() {
  const rec = S.rec, el = $('#vchrome');
  if (!rec || !el) return;
  const tpl = tplOf(rec), s = E.computeScores(rec, tpl), l = syncLabel(rec);
  el.innerHTML = `<section class="vhead">
    <div><h2>${esc(rec.header.facilityName)}</h2><div class="muted small">${esc(rec.header.district)} · ${esc(rec.header.visitType)} · ${esc(rec.header.visitDate)} · ${esc(tpl.versionLabel)}</div></div>
    <div class="score r-${(s.overall.rating || 'none').toLowerCase()}" aria-live="polite"><b id="live-overall">${E.fmtPct(s.overall.pct)}</b><span>${s.overall.rating || ''}${s.overall.pending ? ` · ${s.overall.pending} pending` : ''}</span></div>
    <div class="small"><span class="status s-${esc(rec.status || 'draft')}">${esc(rec.status || 'draft')}</span>${rec.submitRequested ? ' <span class="badge">Submitted on device — waiting to upload</span>' : ''} <span class="sync sync-${l.key}">${esc(l.text)}</span></div></section>
    ${rec.status === 'returned' ? `<div class="banner warn">Returned by the DPPI HMIS / M&amp;E Specialist: ${esc(rec.returnedReason)}. Correct and resubmit.</div>` : ''}
    ${rec.redacted ? '<div class="banner">Read-only copy: staff contacts and signatures are restricted for your role.</div>' : ''}
    ${!editable(rec) && !rec.redacted && rec.sync?.state !== 'conflict' ? `<div class="banner">This visit is ${esc(rec.status)} and is read-only.</div>` : ''}
    ${rec.sync?.state === 'conflict' ? conflictBanner(rec) : ''}
    ${rec.sync?.state === 'attention' && rec.sync.issues?.length ? `<div class="banner warn">Server could not accept the submission:<ul>${rec.sync.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>` : ''}`;
  const keep = $('#cf-mine'), take = $('#cf-server');
  if (keep) keep.onclick = () => resolveConflict('mine');
  if (take) take.onclick = () => resolveConflict('server');
}

function conflictBanner(rec) {
  const srv = rec.sync.server || {};
  const diff = ['header', 'previousActions', 'assessment', 'verification', 'sessions', 'attendance', 'findings', 'actions', 'signoff'].filter((k) => JSON.stringify(srv[k] ?? null) !== JSON.stringify(rec[k] ?? null));
  const locked = !['draft', 'returned'].includes(srv.status);
  return `<div class="banner warn"><b>Needs attention:</b> ${esc(rec.sync.message)}. Server copy is revision ${srv.revision} (${esc(srv.status)}).
    Sections that differ: ${diff.map(esc).join(', ') || 'none'}.
    <div class="row-end">${locked ? '' : '<button id="cf-mine">Keep my version (overwrite server)</button>'}<button id="cf-server" class="secondary">Use the server version${locked ? '' : ' (discard my changes)'}</button></div></div>`;
}

async function resolveConflict(which) {
  const rec = S.rec, srv = rec.sync.server;
  if (which === 'server') {
    S.rec = fromServer(srv, rec);
  } else {
    rec.serverRevision = srv.revision; rec.status = srv.status; rec.returnedReason = srv.returnedReason;
    rec.dirty = true; rec.localUpdatedAt = new Date().toISOString(); rec.sync = {};
  }
  await visitPut(S.rec);
  toast(which === 'server' ? 'Server version loaded' : 'Your version will be uploaded');
  syncAll();
  openVisit(S.rec.id, S.tab);
}

// ---- autosave -------------------------------------------------------------
let saveTimer = null, syncTimer = null;
function markChanged() {
  S.unsaved = true;
  S.rec.dirty = true;
  S.rec.localUpdatedAt = new Date().toISOString();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 250);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => navigator.onLine && syncAll(), 4000);
}
async function flushSave() {
  clearTimeout(saveTimer);
  if (!S.rec || !S.unsaved) return;
  S.unsaved = false;
  const rec = S.rec;
  await withLock(async () => {
    const fresh = await visitGet(rec.id);
    if (fresh && !['draft', 'returned'].includes(fresh.status)) return; // submitted elsewhere: never overwrite
    // keep sync metadata written by the background sync, everything else from the editor
    await visitPut({ ...rec, sync: fresh?.sync ?? rec.sync, serverRevision: fresh?.serverRevision ?? rec.serverRevision, status: fresh?.status ?? rec.status, submittedAt: fresh?.submittedAt ?? rec.submittedAt, submissionDue: fresh?.submissionDue ?? rec.submissionDue });
  });
  const ind = $('#saved-ind'); if (ind) ind.textContent = `Saved on this device ${new Date().toLocaleTimeString()}`;
}

const getPath = (obj, path) => path.split('|').reduce((o, k) => o?.[k], obj);
function setPath(obj, path, val) {
  const ks = path.split('|');
  let o = obj;
  ks.slice(0, -1).forEach((k, i) => { if (o[k] === undefined || o[k] === null) o[k] = /^\d+$/.test(ks[i + 1]) ? [] : {}; o = o[k]; });
  o[ks.at(-1)] = val;
}

function bindInputs(root, rerender) {
  root.addEventListener('input', (e) => {
    const t = e.target.closest('[data-path]'); if (!t || !editable(S.rec)) return;
    setPath(S.rec, t.dataset.path, t.type === 'checkbox' ? t.checked : t.value);
    markChanged(); liveUpdate(t);
  });
  root.addEventListener('change', (e) => {
    const t = e.target.closest('[data-path]'); if (!t || !editable(S.rec)) return;
    setPath(S.rec, t.dataset.path, t.type === 'checkbox' ? t.checked : t.value);
    markChanged();
    if (t.dataset.rerender !== undefined || t.tagName === 'SELECT' || t.type === 'checkbox') rerender();
  });
}

function liveUpdate(t) {
  const tpl = tplOf(S.rec);
  const s = E.computeScores(S.rec, tpl);
  const o = $('#live-overall'); if (o) o.textContent = E.fmtPct(s.overall.pct);
  const row = t.closest('[data-dvrow]');
  if (row) {
    const r = s.verification.rows[row.dataset.dvrow];
    $('.vf-ab', row).textContent = E.fmtVF(r.vfAB); $('.vf-ac', row).textContent = E.fmtVF(r.vfAC);
    $('.bc', row).textContent = r.bEqualsC ?? '—';
    const st = $('.st', row); st.textContent = r.status ?? '—'; st.className = `st st-${(r.status || 'none').replace(/\W/g, '')}`;
    $('.notes', row).innerHTML = [...r.errors.map((x) => `<div class="err">${esc(x)}</div>`), ...r.notes.map((n) => `<div class="${n.startsWith('REVIEW') ? 'warn-text' : 'muted'}">${esc(n)}</div>`)].join('');
    const sm = $('#dv-summary'); if (sm) sm.innerHTML = dvSummary(s, tpl);
  }
  const xrow = t.closest('[data-dvx]');
  if (xrow) {
    const [i, j] = xrow.dataset.dvx.split('.').map(Number);
    const r = s.extraVerification.indicators[i]?.rows[j];
    if (r) {
      $('.vf-ab', xrow).textContent = E.fmtVF(r.vfAB); $('.vf-ac', xrow).textContent = E.fmtVF(r.vfAC);
      $('.bc', xrow).textContent = r.bEqualsC ?? '—';
      const st = $('.st', xrow); st.textContent = r.status ?? '—'; st.className = `st st-${(r.status || 'none').replace(/\W/g, '')}`;
      $('.notes', xrow).innerHTML = dvNotes(r);
    }
  }
  const pii = t.dataset.pii !== undefined ? E.piiScan(t.value) : [];
  const pw = t.parentElement?.querySelector('.pii'); if (pw) pw.textContent = pii.length ? `Remove patient identifiers: ${pii.join(', ')}` : '';
}

function renderTab() {
  const rec = S.rec, tpl = tplOf(rec), body = $('#vbody');
  const ro = !editable(rec);
  const R = { A: tabA, B: tabB, C: tabC, DV: tabDV, E: tabE, ATT: tabATT, F: tabF, I: tabI, J: tabJ, R: tabReport }[S.tab] || tabA;
  body.innerHTML = `<fieldset ${ro ? 'disabled' : ''} class="plain">${R(rec, tpl)}</fieldset><p class="small muted" id="saved-ind"></p>`;
  if (!body.__bound) { bindInputs(body, () => { renderTab(); renderVisitChrome(); }); body.__bound = true; }
  body.onclick = (e) => {
    const t = e.target.closest('[data-act]'); if (!t) return;
    ACTIONS[t.dataset.act]?.(t, rec, tpl);
  };
  if (S.tab === 'R') mountReport(rec, tpl);
  if (S.tab === 'J') mountSignoff(rec, tpl);
}
const rerender = () => { markChanged(); renderTab(); renderVisitChrome(); };

const field = (label, path, val, extra = '') => `<label>${esc(label)}<input data-path="${path}" value="${esc(val)}" ${extra}></label>`;
const area = (label, path, val, extra = '') => `<label>${esc(label)}<textarea data-path="${path}" rows="2" ${extra}>${esc(val)}</textarea><span class="pii err small"></span></label>`;
const sel = (label, path, values, val, extra = '') => `<label>${esc(label)}<select data-path="${path}" ${extra}>${opts(values, val)}</select></label>`;

// ---- A. Visit identification ------------------------------------------------
function tabA(rec, tpl) {
  const h = rec.header, att = E.attendanceTotals(rec.attendance);
  const rr = h.reportingRates || {};
  return `<section class="card"><h3>Facility (from the facility directory)</h3><div class="grid">
    ${sel('District', 'header|district', list(tpl, 'Districts'), h.district)}
    ${field('Chiefdom', 'header|chiefdom', h.chiefdom)}
    ${field('Facility name', 'header|facilityName', h.facilityName)}
    ${sel('Facility type', 'header|facilityType', list(tpl, 'FacilityType'), h.facilityType)}
    ${sel('Ownership', 'header|ownership', list(tpl, 'Ownership'), h.ownership)}
    ${field('MFL facility code', 'header|mflCode', h.mflCode)}
    ${field('DHIS2 org unit UID', 'header|dhis2OrgUnit', h.dhis2OrgUnit, 'pattern="[A-Za-z][A-Za-z0-9]{10}" title="11 characters, starting with a letter"')}
    </div></section>
    <section class="card"><h3>Visit</h3><div class="grid">
    ${field('Visit date', 'header|visitDate', h.visitDate, `type="date" max="${todayIso()}" data-rerender`)}
    ${sel('Visit type', 'header|visitType', list(tpl, 'VisitType'), h.visitType, 'data-act-change="type"')}
    ${[0, 1, 2].map((i) => field(`Reporting month ${i + 1} reviewed`, `header|reportingMonths|${i}`, h.reportingMonths?.[i], 'type="month" data-rerender')).join('')}
    ${field('Date of previous mentorship visit', 'header|previousVisitDate', h.previousVisitDate, 'type="date"')}
    <div class="lbl">GPS coordinates<span class="inline">${field('Lat', 'header|gps|lat', h.gps?.lat, 'inputmode="decimal"')}${field('Long', 'header|gps|lng', h.gps?.lng, 'inputmode="decimal"')}<button type="button" data-act="gps" class="secondary">Capture</button></span></div>
    ${field('Facility in-charge (name)', 'header|inChargeName', h.inChargeName, 'autocomplete="off"')}
    ${field('Facility in-charge (phone)', 'header|inChargePhone', h.inChargePhone, 'inputmode="tel" autocomplete="off"')}
    ${area('Mentorship team (names & designations)', 'header|mentorshipTeam', h.mentorshipTeam)}
    <label>No. of staff mentored this visit<output>${att.total} <span class="muted">(from attendance: F ${att.female}, M ${att.male})</span></output></label>
    </div></section>
    <section class="card"><h3>DHIS2 reporting rates <span class="muted small">(evidence for C3.4; type them in or fetch from DHIS2)</span></h3>
    <div class="grid">${(h.reportingMonths || []).filter(Boolean).map((m) => `<label>${esc(m)} reporting rate %<input data-path="header|reportingRates|${m}|value" inputmode="decimal" value="${esc(rr[m]?.value)}"><span class="small muted">${rr[m]?.source ? `Source: ${esc(rr[m].source)}, ${esc(rr[m].fetchedAt)}` : 'Manual entry'}</span></label>`).join('')}</div>
    ${dhis2Button()}</section>`;
}
const dhis2Button = () => S.boot?.dhis2?.mode && S.boot.dhis2.mode !== 'off'
  ? `<button type="button" data-act="dhis2" class="secondary" ${navigator.onLine ? '' : 'disabled'}>Fetch from DHIS2 (read-only)</button> <span class="small muted">${navigator.onLine ? '' : 'Needs a connection — enter values manually.'}</span>`
  : '<p class="small muted">DHIS2 integration not configured on this server — enter values manually.</p>';

// ---- B. Previous action plan ---------------------------------------------------
function tabB(rec, tpl) {
  if (rec.header.visitType === 'Initial visit') return `<section class="card"><h3>B. Follow-up on previous action plan</h3><p>Skipped on an initial visit.</p>
    ${(S.boot.history[rec.facilityId]?.openActions.length) ? `<p class="warn-text">This facility has ${S.boot.history[rec.facilityId].openActions.length} unfinished action(s) on record. Change the visit type to “Follow-up visit” to review them.</p>` : ''}</section>`;
  const st = list(tpl, 'ActionStatus');
  return `<section class="card"><h3>B. Follow-up on previous action plan</h3>
    <p class="muted small">Unfinished actions from earlier visits. Each keeps its original owner, deadline and history; your update is added to the history.</p>
    ${rec.previousActions.length ? '' : '<p>No unfinished actions on record for this facility.</p>'}
    ${rec.previousActions.map((u, i) => { const a = u.snapshot; const late = a.dueDate && a.dueDate < rec.header.visitDate; return `<div class="item">
      <div class="row-between"><b>${esc(a.itemCode || '—')} · ${esc(a.action)}</b><span class="badge ${late ? 'warn' : ''}">Due ${esc(a.dueDate)}${late ? ' (passed)' : ''}</span></div>
      <div class="small">Gap: ${esc(a.gap)} · Responsible: ${esc(a.responsible)} · Level: ${esc(a.level)} · Status before this visit: <b>${esc(a.statusBefore)}</b></div>
      <details class="small"><summary>History (${a.history?.length || 0})</summary><ul>${(a.history || []).map((x) => `<li>${esc(x.at?.slice(0, 10))} — ${esc(x.status)}${x.comment ? `: ${esc(x.comment)}` : ''} <span class="muted">(${esc(x.by)})</span></li>`).join('')}</ul></details>
      <div class="grid">${sel('Status now', `previousActions|${i}|status`, st, u.status)}
      ${area('Comments / reason if not completed', `previousActions|${i}|comment`, u.comment, 'data-pii data-rerender')}</div>
      ${u.status && u.status !== 'Completed' && !u.comment ? '<p class="warn-text small">Give a reason for non-completion.</p>' : ''}</div>`; }).join('')}
    <button type="button" class="secondary" data-act="reloadActions">Reload unfinished actions from latest download</button></section>`;
}

// ---- C–D. Assessment ------------------------------------------------------------
function tabC(rec, tpl) {
  const s = E.computeScores(rec, tpl);
  const responses = list(tpl, 'Response');
  return `<section class="card"><h3>D. Score summary <span class="small muted">(Yes 2 · Partial 1 · No 0 · N/A excluded; ${tpl.scoring.ratingThresholds.map((t) => `${t.rating} ≥ ${Math.round(t.min * 100)}%`).join(', ')})</span></h3>
    <div class="table-wrap"><table class="list"><thead><tr><th>Code</th><th>Domain</th><th>Points</th><th>Max</th><th>Score</th><th>Rating</th></tr></thead><tbody>
    ${s.domains.map((d) => `<tr><td>${d.code}</td><td><a href="#dom-${d.code}">${esc(d.title)}</a>${d.pending ? ` <span class="small muted">${d.pending} pending</span>` : ''}</td><td>${d.points}</td><td>${d.max}</td><td>${E.fmtPct(d.pct)}</td><td class="r-${(d.rating || 'none').toLowerCase()}">${d.rating || 'Not scored'}</td></tr>`).join('')}
    <tr class="total"><td>ALL</td><td>Overall facility HMIS score</td><td>${s.overall.points}</td><td>${s.overall.max}</td><td>${E.fmtPct(s.overall.pct)}</td><td class="r-${(s.overall.rating || 'none').toLowerCase()}">${s.overall.rating || 'Not scored'}</td></tr></tbody></table></div></section>
    ${tpl.domains.map((d) => { const ds = s.domains.find((x) => x.code === d.code); return `<section class="card" id="dom-${d.code}">
      <div class="row-between"><h3>${d.code}. ${esc(d.title)}</h3><span class="score-sm r-${(ds.rating || 'none').toLowerCase()}">${ds.points}/${ds.max} · ${E.fmtPct(ds.pct)} ${ds.rating || ''}</span></div>
      ${d.items.map((it) => { const r = s.items[it.code]; const a = rec.assessment[it.code] || {}; return `<div class="item" id="item-${it.code.replace('.', '-')}">
        <div class="row-between"><div><b>${it.code}</b> ${esc(it.text)}<div class="mov">Means of verification: ${esc(it.meansOfVerification)}</div></div>
        <span class="pts">${r.state === 'scored' ? `${r.points}/${r.max}` : r.state === 'excluded' ? 'N/A' : r.state === 'unscored' ? 'Not scored' : 'Pending'}</span></div>
        ${it.auto ? `<div class="auto">Automatic from Data Verification: <b>${esc(r.response || 'Not scored')}</b> — ${r.auto.denominator ? `${r.auto.numerator} of ${r.auto.denominator} (${E.fmtPct(r.auto.pct)}); ` : ''}${esc(r.auto.coverage)}${r.auto.reason ? `<div class="warn-text">${esc(r.auto.reason)}</div>` : ''}</div>`
          : `<div class="seg" role="radiogroup" aria-label="${it.code} response">${responses.map((v) => `<button type="button" role="radio" aria-checked="${a.response === v}" class="${a.response === v ? 'on' : ''}" data-act="resp" data-code="${it.code}" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div>`}
        ${area('Findings / evidence', `assessment|${it.code}|findings`, a.findings, 'data-pii placeholder="What did you see? No patient names or IDs."')}
        ${(r.response === 'No' || r.response === 'Partial') && !rec.actions.some((x) => x.itemCode === it.code) ? `<button type="button" class="link" data-act="addAction" data-code="${it.code}">+ Add action for ${it.code}</button>` : ''}
      </div>`; }).join('')}</section>`; }).join('')}`;
}

// ---- Data verification ----------------------------------------------------------
function dvSummary(s, tpl) {
  const sm = s.verificationAll, a = s.auto;
  const basis = sm.addedIndicatorMonths ? ` (${sm.tracerIndicatorMonths} tracer + ${sm.addedIndicatorMonths} added)` : '';
  return `<div class="kpis"><div><span>Register vs summary form (A vs B)</span><b>${E.fmtPct(sm.abPct)}</b><small>${sm.abAccurate} accurate of ${sm.abValid} valid · ${sm.abValid} of ${sm.totalIndicatorMonths} indicator-months evaluated${basis}</small><small>C4.5 → <b>${esc(a['C4.5'].response || 'Not scored')}</b></small></div>
    <div><span>Summary form vs DHIS2 (B = C)</span><b>${E.fmtPct(sm.bcPct)}</b><small>${sm.bcMatch} match of ${sm.bcCompared} compared · ${sm.bcCompared} of ${sm.totalIndicatorMonths} indicator-months evaluated${basis}</small><small>C7.4 → <b>${esc(a['C7.4'].response || 'Not scored')}</b></small></div></div>
    ${s.verification.flags.length ? `<p class="warn-text">Flagged for review: ${s.verification.flags.map((f) => esc(f.code)).join(', ')} (positive recount against a reported zero).</p>` : ''}`;
}
function tabDV(rec, tpl) {
  const s = E.computeScores(rec, tpl);
  return `<section class="card"><h3>Data verification — tracer indicators</h3><p class="small muted">${esc(tpl.verification.instructions)}</p>
    <div id="dv-summary">${dvSummary(s, tpl)}</div>${dhis2Button()}</section>
    ${tpl.tracers.map((t) => `<section class="card"><h3>${esc(t.name)}</h3><p class="small muted">Source: ${esc(t.sourceRegister)}</p>
      <div class="table-wrap"><table class="dv"><thead><tr><th>Code</th><th>Month</th><th>A. Register recount</th><th>B. Summary form</th><th>C. DHIS2</th><th>VF A÷B</th><th>VF A÷C</th><th>B = C?</th><th>Accuracy</th><th>Reason for discrepancy / action</th></tr></thead><tbody>
      ${t.rows.map((r) => { const v = rec.verification[r.code] || {}, c = s.verification.rows[r.code]; return `<tr data-dvrow="${r.code}"><td data-label="Code" class="dv-code"><b>${r.code}</b></td>
        <td data-label="Month" class="dv-wide"><input data-path="verification|${r.code}|month" type="month" value="${esc(v.month)}" aria-label="${r.code} month"></td>
        ${[['a', 'A. Recount'], ['b', 'B. Summary'], ['c', 'C. DHIS2']].map(([k, lab]) => `<td data-label="${lab}"><input class="num" data-path="verification|${r.code}|${k}" inputmode="numeric" value="${esc(v[k])}" aria-label="${r.code} ${lab}">${k === 'c' && v.cSource?.type === 'dhis2' ? `<div class="small muted">DHIS2 ${esc(v.cSource.fetchedAt?.slice(0, 16))}</div>` : ''}</td>`).join('')}
        <td data-label="VF A÷B" class="vf-ab">${E.fmtVF(c.vfAB)}</td><td data-label="VF A÷C" class="vf-ac">${E.fmtVF(c.vfAC)}</td><td data-label="B = C?" class="bc">${c.bEqualsC ?? '—'}</td>
        <td data-label="Accuracy (A vs B)" class="dv-wide"><span class="st st-${(c.status || 'none').replace(/\W/g, '')}">${c.status ?? '—'}</span><div class="notes small">${[...c.errors.map((x) => `<div class="err">${esc(x)}</div>`), ...c.notes.map((n) => `<div class="${n.startsWith('REVIEW') ? 'warn-text' : 'muted'}">${esc(n)}</div>`)].join('')}</div></td>
        <td data-label="Reason for discrepancy / action" class="dv-wide"><input data-path="verification|${r.code}|reason" data-pii value="${esc(v.reason)}" aria-label="${r.code} reason"><span class="pii err small"></span></td></tr>`; }).join('')}
      </tbody></table></div></section>`).join('')}
    ${extraIndicatorsCard(rec, tpl, s)}`;
}

const dvNotes = (c) => [...c.errors.map((x) => `<div class="err">${esc(x)}</div>`), ...c.notes.map((n) => `<div class="${n.startsWith('REVIEW') ? 'warn-text' : 'muted'}">${esc(n)}</div>`)].join('');
function extraIndicatorsCard(rec, tpl, s) {
  const list = rec.extraIndicators || [];
  const xs = s.extraVerification;
  return `<section class="card" id="dv-extra"><div class="row-between"><h3>Additional indicators / data elements</h3>${editable(rec) ? '<button type="button" data-act="addIndicator">+ Add indicator</button>' : ''}</div>
    <p class="small muted">Add any other indicator or data element you verified at this facility. The same checks apply (VF, accuracy, B = C). Added indicators <b>are counted</b> in C4.5 and C7.4 together with the tracers, and appear in the report and exports. Enter the DHIS2 data element UID to let <b>Fetch from DHIS2</b> fill column C.</p>
    ${list.length && xs.summary.totalIndicatorMonths ? `<p class="small">Added indicators: register vs summary <b>${E.fmtPct(xs.summary.abPct)}</b> (${xs.summary.abAccurate} of ${xs.summary.abValid}) · summary vs DHIS2 <b>${E.fmtPct(xs.summary.bcPct)}</b> (${xs.summary.bcMatch} of ${xs.summary.bcCompared})</p>` : ''}
    ${list.length ? '' : '<p class="muted">No added indicators.</p>'}
    ${list.map((ind, i) => { const x = xs.indicators[i]; return `<div class="item"><div class="row-between"><b>X${i + 1}. ${esc(ind.name || 'New indicator')}</b>${editable(rec) ? `<button type="button" class="link danger" data-act="delIndicator" data-i="${i}">Remove</button>` : ''}</div>
      <div class="grid">${field('Indicator / data element name', `extraIndicators|${i}|name`, ind.name, 'data-rerender placeholder="e.g. Malaria cases tested (RDT)"')}
      ${field('DHIS2 data element UID (optional)', `extraIndicators|${i}|dataElement`, ind.dataElement, 'placeholder="e.g. fbfJHSPpUQD or UID.categoryOptionComboUID" autocapitalize="off" spellcheck="false"')}
      ${field('Source register', `extraIndicators|${i}|source`, ind.source)}</div>
      <div class="table-wrap"><table class="dv"><thead><tr><th>Code</th><th>Month</th><th>A. Register recount</th><th>B. Summary form</th><th>C. DHIS2</th><th>VF A÷B</th><th>VF A÷C</th><th>B = C?</th><th>Accuracy</th><th>Reason for discrepancy / action</th></tr></thead><tbody>
      ${(ind.rows || []).map((v, j) => { const c = x.rows[j]; const base = `extraIndicators|${i}|rows|${j}`; return `<tr data-dvx="${i}.${j}"><td data-label="Code" class="dv-code"><b>${c.code}</b></td>
        <td data-label="Month" class="dv-wide"><input data-path="${base}|month" type="month" value="${esc(v.month)}" aria-label="${c.code} month"></td>
        ${[['a', 'A. Recount'], ['b', 'B. Summary'], ['c', 'C. DHIS2']].map(([k, lab]) => `<td data-label="${lab}"><input class="num" data-path="${base}|${k}" inputmode="numeric" value="${esc(v[k])}" aria-label="${c.code} ${lab}">${k === 'c' && v.cSource?.type === 'dhis2' ? `<div class="small muted">DHIS2 ${esc(v.cSource.fetchedAt?.slice(0, 16))}</div>` : ''}</td>`).join('')}
        <td data-label="VF A÷B" class="vf-ab">${E.fmtVF(c.vfAB)}</td><td data-label="VF A÷C" class="vf-ac">${E.fmtVF(c.vfAC)}</td><td data-label="B = C?" class="bc">${c.bEqualsC ?? '—'}</td>
        <td data-label="Accuracy (A vs B)" class="dv-wide"><span class="st st-${(c.status || 'none').replace(/\W/g, '')}">${c.status ?? '—'}</span><div class="notes small">${dvNotes(c)}</div></td>
        <td data-label="Reason for discrepancy / action" class="dv-wide"><input data-path="${base}|reason" data-pii value="${esc(v.reason)}" aria-label="${c.code} reason"><span class="pii err small"></span></td></tr>`; }).join('')}
      </tbody></table></div></div>`; }).join('')}</section>`;
}

// ---- E. Coaching sessions ---------------------------------------------------------
function tabE(rec, tpl) {
  const people = rec.attendance.filter((p) => p.name);
  return `<section class="card"><div class="row-between"><h3>E. Coaching and mentorship sessions</h3><button type="button" data-act="addSession">+ Add session</button></div>
    ${rec.sessions.length ? '' : '<p class="muted">No sessions yet.</p>'}
    ${rec.sessions.map((x, i) => { const t = E.sessionTotals(x, rec.attendance); return `<div class="item"><div class="row-between"><b>Session ${i + 1}</b><button type="button" class="link danger" data-act="delSession" data-i="${i}">Remove</button></div>
      <div class="grid">${sel('Topic', `sessions|${i}|topic`, list(tpl, 'Topics'), x.topic)}
      ${x.topic === 'Other (specify)' ? field('Other topic (specify)', `sessions|${i}|topicOther`, x.topicOther) : ''}
      ${sel('Method', `sessions|${i}|method`, list(tpl, 'Method'), x.method)}
      ${sel('Skill demonstrated by mentee', `sessions|${i}|demonstrated`, list(tpl, 'Demonstrated'), x.demonstrated)}</div>
      ${area('Key issues addressed', `sessions|${i}|keyIssues`, x.keyIssues, 'data-pii')}
      <fieldset class="plain"><legend>Mentees in this session ${people.length ? '' : '<span class="muted small">(add people on the Attendance tab to link them)</span>'}</legend>
        ${people.map((p) => `<label class="check"><input type="checkbox" data-act="link" data-person="${p.id}" data-session="${x.id}" ${(p.sessions || []).includes(x.id) ? 'checked' : ''}> ${esc(p.name)} <span class="muted small">${esc(p.sex || '')}</span></label>`).join('')}</fieldset>
      <div class="grid">${t.derived ? `<label>Male<output>${t.male}</output></label><label>Female<output>${t.female}</output></label>`
        : `${field('Male', `sessions|${i}|male`, x.male, 'inputmode="numeric" data-rerender')}${field('Female', `sessions|${i}|female`, x.female, 'inputmode="numeric" data-rerender')}`}
      <label>No. of mentees<output><b>${t.total}</b> ${t.derived ? '<span class="small muted">(from linked attendance)</span>' : ''}</output></label></div></div>`; }).join('')}</section>`;
}

// ---- Attendance -------------------------------------------------------------
function tabATT(rec, tpl) {
  const t = E.attendanceTotals(rec.attendance);
  return `<section class="card"><div class="row-between"><h3>Mentee attendance register</h3><button type="button" data-act="addPerson">+ Add mentee</button></div>
    <div class="kpis"><div><span>Total mentees</span><b>${t.total}</b></div><div><span>Female</span><b>${t.female}</b></div><div><span>Male</span><b>${t.male}</b></div></div>
    ${t.duplicates.length ? `<p class="warn-text">Listed more than once (counted once): ${t.duplicates.map(esc).join(', ')}</p>` : ''}
    ${t.sexMissing ? `<p class="warn-text">${t.sexMissing} mentee(s) without sex recorded.</p>` : ''}
    <p class="small muted">Each person is counted once per visit, however many sessions they attend. Names, phone numbers and signatures are restricted information.</p>
    ${rec.attendance.map((p, i) => `<div class="item"><div class="row-between"><b>${i + 1}. ${esc(p.name || 'New mentee')}</b><button type="button" class="link danger" data-act="delPerson" data-i="${i}">Remove</button></div>
      <div class="grid">${field('Full name', `attendance|${i}|name`, p.name, 'autocomplete="off" data-rerender')}
      ${field('Cadre / designation', `attendance|${i}|cadre`, p.cadre)}
      ${sel('Sex', `attendance|${i}|sex`, list(tpl, 'Sex'), p.sex)}
      ${field('HMIS role (e.g. register keeper, data entry)', `attendance|${i}|hmisRole`, p.hmisRole)}
      ${field('Phone', `attendance|${i}|phone`, p.phone, 'inputmode="tel" autocomplete="off"')}</div>
      <fieldset class="plain"><legend>Topics covered (sessions)</legend>${rec.sessions.map((x, j) => `<label class="check"><input type="checkbox" data-act="link" data-person="${p.id}" data-session="${x.id}" ${(p.sessions || []).includes(x.id) ? 'checked' : ''}> ${j + 1}. ${esc(x.topic === 'Other (specify)' ? x.topicOther : x.topic || '(no topic)')}</label>`).join('') || '<span class="muted small">No sessions yet</span>'}</fieldset>
      <div>${p.ack?.signedAt ? `<span class="badge ok">Signed ${esc(p.ack.method === 'drawn' ? '(signature)' : '(digital acknowledgement)')} ${esc(p.ack.signedAt.slice(0, 16).replace('T', ' '))}</span>` : `<button type="button" class="secondary" data-act="ackPerson" data-i="${i}" ${p.name ? '' : 'disabled'}>Sign / acknowledge attendance</button>`}</div></div>`).join('')}</section>`;
}

// ---- F–H. Findings ------------------------------------------------------------
function tabF(rec) {
  const f = rec.findings;
  const block = (title, key, max) => `<h4>${esc(title)}</h4>${(f[key] || []).map((v, i) => area(`${i + 1}.`, `findings|${key}|${i}`, v, 'data-pii')).join('')}
    ${!max || (f[key] || []).length < max ? `<button type="button" class="link" data-act="addLine" data-key="${key}">+ Add</button>` : ''}`;
  return `<section class="card"><h3>F. Key findings</h3>${block('Strengths observed', 'strengths')}${block('Priority gaps (top 3)', 'gaps', 3)}</section>
    <section class="card"><h3>G. Challenges by level of the health system</h3>${block('Facility-level', 'challengesFacility')}${block('District-level (DHMT)', 'challengesDistrict')}${block('National-level (DPPI / programme escalation)', 'challengesNational')}</section>
    <section class="card"><h3>H. Actions taken during the visit</h3><p class="small muted">On-the-spot corrections, demonstrations, tools supplied.</p>${block('Actions taken', 'actionsTaken')}</section>`;
}

// ---- I. Action plan ------------------------------------------------------------
function tabI(rec, tpl) {
  const codes = tpl.domains.flatMap((d) => d.items.map((i) => i.code));
  const today = todayIso();
  return `<section class="card"><div class="row-between"><h3>I. Agreed action plan (SMART)</h3><button type="button" data-act="addAction">+ Add action</button></div>
    <p class="small muted">Link each action to the assessment item it addresses. Unfinished actions are carried into Section B at the next visit.</p>
    ${rec.actions.map((a, i) => { const issues = E.smartCheck(a); const item = tpl.domains.flatMap((d) => d.items).find((x) => x.code === a.itemCode); return `<div class="item">
      <div class="row-between"><b>Action ${i + 1}</b><span class="badge">${esc(E.effectiveStatus(a, today))}</span><button type="button" class="link danger" data-act="delAction" data-i="${i}">Remove</button></div>
      <div class="grid">${sel('Assessment item code', `actions|${i}|itemCode`, codes, a.itemCode)}<div class="small muted">${esc(item?.text || '')}</div>
      ${area('Gap / issue', `actions|${i}|gap`, a.gap, 'data-pii')}${area('Agreed action', `actions|${i}|action`, a.action, 'data-pii')}
      ${field('Responsible person', `actions|${i}|responsible`, a.responsible)}${sel('Escalation level', `actions|${i}|level`, list(tpl, 'Level'), a.level)}
      ${field('Due date', `actions|${i}|dueDate`, a.dueDate, `type="date" min="${esc(rec.header.visitDate)}" data-rerender`)}${sel('Status', `actions|${i}|status`, list(tpl, 'ActionStatus'), a.status)}
      ${area('Resources / support needed', `actions|${i}|resources`, a.resources)}</div>
      ${issues.length ? `<p class="warn-text small">Not yet SMART: ${issues.map(esc).join('; ')}</p>` : ''}</div>`; }).join('') || '<p class="muted">No actions yet.</p>'}</section>`;
}

// ---- J. Sign-off & submission ---------------------------------------------------
function tabJ(rec, tpl) {
  const so = rec.signoff || {};
  const stale = E.staleSignatures(rec);
  const due = E.submissionDeadline(rec, tpl, S.boot.holidays);
  const issues = E.submissionIssues(rec, tpl);
  const pii = E.piiFieldsOfVisit(rec);
  const role = (key, label, hint) => { const x = so[key]; return `<div class="item"><div class="row-between"><b>${label}</b>
    ${x?.signedAt ? `<span class="badge ${stale.includes(key) ? 'warn' : 'ok'}">${stale.includes(key) ? 'Re-sign needed — edited after signing' : 'Signed'}</span>` : '<span class="badge">Not signed</span>'}</div>
    ${x?.signedAt ? `<div class="small">${[x.name, x.contact].filter(Boolean).map(esc).join(' · ')} · ${esc(x.method === 'drawn' ? 'signature' : 'digital acknowledgement')} · ${esc(x.signedAt.slice(0, 16).replace('T', ' '))}</div>${x.image && !rec.redacted ? `<img class="sig" src="${esc(x.image)}" alt="signature of ${esc(x.name)}">` : ''}` : ''}
    ${hint ? `<p class="small muted">${hint}</p>` : `<button type="button" class="secondary" data-act="sign" data-role="${key}">${x?.signedAt ? 'Sign again' : 'Sign'}</button>`}</div>`; };
  return `<section class="card"><h3>J. Sign-off</h3>
    ${role('leadMentor', 'Lead mentor')}${role('facilityInCharge', 'Facility in-charge')}
    ${role('districtMEO', 'DPPI HMIS Specialist / M&amp;E Specialist', so.districtMEO?.signedAt ? '' : 'Signs in the DPPI review step after submission (can be done remotely).')}</section>
    <section class="card"><h3>Complete / Submit</h3>
    <p>Due within 5 working days of the visit: <b>${esc(due || '—')}</b>${rec.submittedAt ? ` · submitted ${esc(rec.submittedAt.slice(0, 10))} (${rec.submittedAt.slice(0, 10) <= due ? 'on time' : 'late'})` : rec.submitRequested ? ` · submitted on this device ${esc(rec.submitRequested.slice(0, 10))}, waiting to sync` : ''}</p>
    ${pii.length ? `<div class="banner warn">Possible patient identifiers found: ${pii.map((p) => `${esc(p.field)} (${esc(p.why)})`).join('; ')}. Remove them. <label class="check"><input type="checkbox" data-path="piiAcknowledged" ${rec.piiAcknowledged ? 'checked' : ''}> I have checked — these are not patient identifiers</label></div>` : ''}
    ${issues.length ? `<p id="submit-issues"><b>Complete these before submitting</b> (tap one to go there):</p><ul class="issues">${issues.map((i) => `<li><a href="#/visit/${esc(rec.id)}/${issueTab(i)}">${esc(i)}</a></li>`).join('')}</ul>` : '<p class="ok-text">Complete — ready to submit.</p>'}
    ${editable(rec) && !rec.submitRequested ? `<button type="button" data-act="submit" class="${issues.length || (pii.length && !rec.piiAcknowledged) ? 'muted-btn' : ''}">Complete/Submit</button>` : ''}
    <p class="small muted">Works offline: the submission is time-stamped now and uploaded when you are back online.</p></section>`;
}
function mountSignoff() {}
const issueTab = (msg) => /^Section A/.test(msg) ? 'A' : /^Section B/.test(msg) ? 'B' : /^Section C/.test(msg) ? 'C' : /^Data verification/.test(msg) ? 'DV'
  : /^Attendance/.test(msg) ? 'ATT' : /^Action/.test(msg) ? 'I' : 'J';

// ---- Report --------------------------------------------------------------------
function tabReport(rec) {
  return `<section class="card"><div class="row-between"><h3>Facility visit report</h3><span>
    <button type="button" data-act="print">Print / save as PDF</button> <button type="button" class="secondary" data-act="share">Share / download</button></span></div>
    <iframe id="report-frame" title="Visit report" class="report"></iframe></section>`;
}
function mountReport(rec, tpl) {
  const html = renderReport(rec, tpl, { restricted: !rec.redacted, holidays: S.boot.holidays, today: todayIso() });
  $('#report-frame').srcdoc = html;
}

// ---- actions on clicks ------------------------------------------------------------
const ACTIONS = {
  resp(t, rec) { if (!editable(rec)) return; const a = rec.assessment[t.dataset.code] ||= {}; a.response = a.response === t.dataset.v ? null : t.dataset.v; rerender(); },
  addAction(t, rec) { if (!editable(rec)) return; rec.actions.push({ id: crypto.randomUUID(), itemCode: t.dataset.code || '', gap: '', action: '', responsible: '', level: '', dueDate: '', resources: '', status: 'Not started' }); if (S.tab === 'I') rerender(); else { markChanged(); location.hash = `#/visit/${rec.id}/I`; } },
  delAction(t, rec) { if (confirm('Remove this action?')) { rec.actions.splice(+t.dataset.i, 1); rerender(); } },
  addIndicator(t, rec) {
    if (!editable(rec)) return;
    const months = (rec.header.reportingMonths || []).length ? rec.header.reportingMonths : ['', '', ''];
    (rec.extraIndicators ||= []).push({ id: crypto.randomUUID(), name: '', dataElement: '', source: '', rows: [0, 1, 2].map((k) => ({ month: months[k] || '', a: '', b: '', c: '', reason: '' })) });
    rerender();
    setTimeout(() => { const els = $$('#dv-extra [data-path$="|name"]'); const el = els[els.length - 1]; if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); } }, 50);
  },
  delIndicator(t, rec) { if (!editable(rec)) return; const ind = rec.extraIndicators[+t.dataset.i]; if (confirm(`Remove ${ind.name || 'this indicator'} and its values?`)) { rec.extraIndicators.splice(+t.dataset.i, 1); rerender(); } },
  addSession(t, rec) { rec.sessions.push({ id: crypto.randomUUID(), topic: '', topicOther: '', method: '', male: '', female: '', keyIssues: '', demonstrated: '' }); rerender(); },
  delSession(t, rec) { if (!confirm('Remove this session?')) return; const [x] = rec.sessions.splice(+t.dataset.i, 1); rec.attendance.forEach((p) => { p.sessions = (p.sessions || []).filter((s) => s !== x.id); }); rerender(); },
  addPerson(t, rec) { rec.attendance.push({ id: crypto.randomUUID(), name: '', cadre: '', sex: '', hmisRole: '', phone: '', sessions: [], ack: null }); rerender(); },
  delPerson(t, rec) { if (confirm('Remove this mentee?')) { rec.attendance.splice(+t.dataset.i, 1); rerender(); } },
  link(t, rec) {
    if (!editable(rec)) return;
    const p = rec.attendance.find((x) => x.id === t.dataset.person); p.sessions ||= [];
    p.sessions = t.checked ? [...new Set([...p.sessions, t.dataset.session])] : p.sessions.filter((s) => s !== t.dataset.session);
    rerender();
  },
  async ackPerson(t, rec) {
    const p = rec.attendance[+t.dataset.i];
    const r = await signatureDialog({ title: `Attendance — ${p.name}`, name: p.name, showContact: false, ackText: 'I attended this mentorship visit.' });
    const cur = S.rec?.id === rec.id ? S.rec : rec;
    const person = cur.attendance.find((x) => x.id === p.id);
    if (r && person) { person.ack = { method: r.method, image: r.image, signedAt: r.signedAt }; rerender(); }
  },
  addLine(t, rec) { (rec.findings[t.dataset.key] ||= []).push(''); rerender(); },
  gps(t, rec) {
    if (!navigator.geolocation) return toast('GPS not available on this device', 'warn');
    navigator.geolocation.getCurrentPosition((p) => { rec.header.gps = { lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), accuracyM: Math.round(p.coords.accuracy) }; rerender(); }, (e) => toast(`GPS: ${e.message}`, 'warn'), { enableHighAccuracy: true, timeout: 20000 });
  },
  reloadActions(t, rec) {
    const open = S.boot.history[rec.facilityId]?.openActions || [];
    const have = new Set(rec.previousActions.map((u) => u.actionId));
    const add = carryActions(open.filter((a) => !have.has(a.id)));
    rec.previousActions.push(...add); toast(`${add.length} action(s) added`); rerender();
  },
  async dhis2(t, rec, tpl) {
    try {
      const months = [...new Set(Object.values(rec.verification).map((v) => v.month).concat(rec.header.reportingMonths || []).filter(Boolean))];
      const extras = rec.extraIndicators || [];
      extras.forEach((ind) => (ind.rows || []).forEach((row) => row.month && months.push(row.month)));
      const dxs = [...new Set(extras.map((ind) => (ind.dataElement || '').trim()).filter(Boolean))];
      const r = await api(`/api/dhis2/values?facilityId=${rec.facilityId}&months=${[...new Set(months)].join(',')}&templateKey=${encodeURIComponent(rec.templateKey)}&extra=${encodeURIComponent(dxs.join(','))}`);
      if (!r.available) return toast(r.reason, 'warn');
      let n = 0;
      for (const tr of tpl.tracers) for (const row of tr.rows) {
        const v = rec.verification[row.code]; const val = r.tracers[tr.code]?.[v.month];
        if (val !== undefined && val !== null) { v.c = String(val); v.cSource = { type: 'dhis2', source: r.source, fetchedAt: r.fetchedAt }; n++; }
      }
      for (const ind of extras) {
        const byM = r.extras?.[(ind.dataElement || '').trim()];
        if (byM) for (const row of ind.rows || []) { const val = byM[row.month]; if (val !== undefined && val !== null) { row.c = String(val); row.cSource = { type: 'dhis2', source: r.source, fetchedAt: r.fetchedAt }; n++; } }
      }
      for (const [m, val] of Object.entries(r.reportingRates)) { rec.header.reportingRates ||= {}; rec.header.reportingRates[m] = { value: String(val), source: r.source, fetchedAt: r.fetchedAt }; }
      toast(`Fetched ${n} DHIS2 value(s) and ${Object.keys(r.reportingRates).length} reporting rate(s)${r.unmapped?.length ? `; not mapped: ${r.unmapped.join(', ')}` : ''}`);
      rerender();
    } catch (e) { toast(e instanceof NetworkError ? 'No connection — enter DHIS2 values manually' : e.message, 'warn'); }
  },
  async sign(t, rec) {
    const role = t.dataset.role;
    const defaults = role === 'leadMentor' ? { name: S.session.user.name, contact: S.session.user.phone || '' } : { name: rec.header.inChargeName, contact: rec.header.inChargePhone };
    const r = await signatureDialog({ title: role === 'leadMentor' ? 'Lead mentor sign-off' : 'Facility in-charge sign-off', ...defaults });
    if (!r) return;
    const cur = S.rec?.id === rec.id ? S.rec : rec;
    cur.signoff ||= {};
    cur.signoff[role] = { ...r, contentHash: E.visitContentHash(cur), userId: role === 'leadMentor' ? S.session.user.id : null };
    rerender();
  },
  async submit(t, rec, tpl) {
    const issues = E.submissionIssues(rec, tpl);
    const pii = E.piiFieldsOfVisit(rec);
    if (issues.length || (pii.length && !rec.piiAcknowledged)) {
      toast(issues.length ? `Not ready yet: ${issues.length} item(s) to complete — see the list above the button` : 'Remove the possible patient identifiers, or tick the box to confirm they are not identifiers', 'warn');
      ($('#submit-issues') || $('.banner.warn'))?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!confirm(`Complete and submit this visit to the ${REVIEWER} for review? It becomes read-only unless it is returned for correction.`)) return;
    rec.submitRequested = new Date().toISOString();
    markChanged(); await flushSave(); renderTab();
    if (navigator.onLine) {
      try { await pushVisit(rec.id); S.rec = await visitGet(rec.id); toast(S.rec.status === 'submitted' ? `Completed and submitted to the ${REVIEWER}` : 'Saved; see messages'); }
      catch (e) { if (e instanceof NetworkError) toast('Offline — submission will upload when you are online', 'warn'); else toast(e.message, 'warn'); S.rec = await visitGet(rec.id); }
      renderVisitChrome(); renderTab();
    } else toast('Offline — submission saved on this device and will upload automatically', 'warn');
  },
  print() { $('#report-frame').contentWindow.print(); },
  async share(t, rec) {
    const html = $('#report-frame').srcdoc;
    const name = `HMIS-visit-${rec.header.facilityName}-${rec.header.visitDate}.html`.replace(/[^\w.-]+/g, '_');
    const file = new File([html], name, { type: 'text/html' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'HMIS mentorship visit report' }); return; } catch {} }
    download(name, file);
  },
};
// visit type change → load or clear Section B
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-act-change="type"]') && S.rec) {
    if (S.rec.header.visitType !== 'Initial visit' && !S.rec.previousActions.length) S.rec.previousActions = carryActions(S.boot.history[S.rec.facilityId]?.openActions || []);
    if (S.rec.header.visitType === 'Initial visit' && S.rec.previousActions.some((u) => u.status) && !confirm('Discard the previous-action updates you entered?')) { S.rec.header.visitType = 'Follow-up visit'; }
    else if (S.rec.header.visitType === 'Initial visit') S.rec.previousActions = [];
    rerender();
  }
});

// ---------------------------------------------------------------------------
// DPPI review (HMIS Specialist / M&E Specialist)
// ---------------------------------------------------------------------------
async function renderReviewQueue() {
  app.innerHTML = '<section class="card"><h2>DPPI review</h2><p class="muted">Loading…</p></section>';
  try {
    const all = await api('/api/visits');
    const by = (st) => all.filter((v) => v.status === st);
    const row = (v) => `<tr><td>${esc(v.facility)}</td><td>${esc(v.district)}</td><td>${esc(v.visitDate)}</td><td>${esc(v.visitType)}</td><td class="r-${(v.overallRating || 'none').toLowerCase()}">${E.fmtPct(v.overallPct)}</td><td>${esc(v.submittedAt?.slice(0, 10) || '')} ${v.submittedAt ? (v.submittedAt.slice(0, 10) <= v.submissionDue ? '<span class="badge ok">on time</span>' : '<span class="badge warn">late</span>') : `<span class="small muted">due ${esc(v.submissionDue || '')}</span>`}</td><td><a href="#/review/${v.id}">Open</a></td></tr>`;
    const table = (rows) => rows.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Facility</th><th>District</th><th>Visit date</th><th>Type</th><th>Score</th><th>Submitted</th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>` : '<p class="muted">None</p>';
    app.innerHTML = `<section class="card"><h2>Awaiting DPPI review</h2>${table(by('submitted'))}</section>
      <section class="card"><h2>Returned for correction</h2>${table(by('returned'))}</section>
      <section class="card"><h2>Approved (final)</h2>${table(by('approved'))}</section>`;
  } catch (e) { app.innerHTML = `<section class="card"><p class="err">${esc(e instanceof NetworkError ? 'Review needs a connection.' : e.message)}</p></section>`; }
}

async function renderReviewOne(id) {
  try {
    const [v, rep, audit] = await Promise.all([api(`/api/visits/${id}`), api(`/api/visits/${id}/report`), api(`/api/visits/${id}/audit`).catch(() => [])]);
    const stale = E.staleSignatures(v).filter((r) => r !== 'districtMEO');
    app.innerHTML = `<section class="card"><div class="row-between"><div><h2>${esc(v.header.facilityName)} — ${esc(v.header.visitDate)}</h2><span class="status s-${esc(v.status)}">${esc(v.status)}</span></div>
      <span>${v.status === 'submitted' && canReview() ? '<button id="rv-return" class="secondary">Return for correction</button> <button id="rv-approve">Approve &amp; sign</button>' : ''}
      <button id="rv-print" class="secondary">Print</button></span></div>
      ${stale.length ? `<div class="banner warn">Signatures out of date: ${stale.map(esc).join(', ')}</div>` : ''}
      <iframe id="rv-frame" class="report" title="Visit report"></iframe>
      <details><summary>Audit trail (${audit.length})</summary><ul class="small">${audit.map((a) => `<li>${esc(a.at.slice(0, 16).replace('T', ' '))} — ${esc(a.event)} by ${esc(a.user || 'system')} ${a.detail ? `<span class="muted">${esc(JSON.stringify(a.detail))}</span>` : ''}</li>`).join('')}</ul></details></section>`;
    $('#rv-frame').srcdoc = rep.html;
    $('#rv-print').onclick = () => $('#rv-frame').contentWindow.print();
    const ret = $('#rv-return'), apr = $('#rv-approve');
    if (ret) ret.onclick = async () => {
      const reason = prompt('Reason for returning (the mentor will see this):');
      if (!reason) return;
      try { await api(`/api/visits/${id}/return`, { method: 'POST', body: { reason } }); toast('Returned to mentor'); renderReviewOne(id); } catch (e) { toast(e.message, 'warn'); }
    };
    if (apr) apr.onclick = async () => {
      const sig = await signatureDialog({ title: `${REVIEWER} sign-off`, name: S.session.user.name, contact: S.session.user.phone || '' });
      if (!sig) return;
      try { await api(`/api/visits/${id}/approve`, { method: 'POST', body: { signature: sig } }); toast('Approved and signed'); renderReviewOne(id); } catch (e) { toast(e.message, 'warn'); }
    };
  } catch (e) { app.innerHTML = `<section class="card"><p class="err">${esc(e instanceof NetworkError ? 'Review needs a connection.' : e.message)}</p></section>`; }
}

// ---------------------------------------------------------------------------
// Dashboard & exports
// ---------------------------------------------------------------------------
function quarterNow() { const d = new Date(); return `${d.getUTCFullYear()}-Q${Math.ceil((d.getUTCMonth() + 1) / 3)}`; }
const discRow = (label, x) => `<tr><td>${label}</td><td>${x.valid}</td><td>${x.accurate} (${E.fmtPct(x.valid ? x.accurate / x.valid : null)})</td><td>${x.underReported}</td><td>${x.overReported}</td><td>${x.bcMatch} of ${x.bcCompared} (${E.fmtPct(x.bcCompared ? x.bcMatch / x.bcCompared : null)})</td><td>${x.reviewFlags}</td></tr>`;
const n0 = (x) => (x === null || x === undefined ? '—' : x);
/** Coverage for the quarter or the selected round; with a round, targets and achievement per district. */
function coverageTable(d, bar, isAdmin) {
  const r = d.round;
  const row = (label, c, cls = '') => r
    ? `<tr class="${cls}"><td>${label}</td><td>${c.facilities}</td><td>${n0(c.targetFacilities)}${c.targetCoveragePct !== null && c.targetCoveragePct !== undefined ? ` <span class="small muted">(${E.fmtPct(c.targetCoveragePct)})</span>` : ''}</td><td>${c.facilitiesVisited}</td><td>${bar(c.coveragePct)}</td><td>${c.targetAchievedPct === null ? '—' : bar(Math.min(c.targetAchievedPct, 1)) + (c.targetAchievedPct > 1 ? ' ✓' : '')}</td><td>${c.visits}</td><td>${c.mentees} / ${n0(c.targetMentees)}${c.menteesAchievedPct !== null ? ` <span class="small muted">(${E.fmtPct(c.menteesAchievedPct)})</span>` : ''}</td></tr>`
    : `<tr class="${cls}"><td>${label}</td><td>${c.facilities}</td><td>${c.facilitiesVisited}</td><td>${c.visits}</td><td>${bar(c.coveragePct)}</td></tr>`;
  const head = r
    ? '<tr><th>District</th><th>Facilities</th><th>Target facilities (coverage)</th><th>Visited</th><th>Coverage</th><th>Target achieved</th><th>Visits</th><th>Staff mentored / target</th></tr>'
    : '<tr><th>District</th><th>Facilities</th><th>Visited</th><th>Visits</th><th>Coverage</th></tr>';
  const noTargets = r && !d.coverage.some((c) => c.targetFacilities !== null || c.targetMentees !== null);
  return `<h3>Visit coverage — ${esc(r ? r.name : d.quarter)}</h3>${r ? `<p class="small muted">${esc(r.startDate)} to ${esc(r.endDate)}. Completed visits (submitted, returned or approved) with a visit date in the round.${r.notes ? ` ${esc(r.notes)}` : ''}</p>` : ''}
    ${noTargets ? `<p class="warn-text">No targets set for this round yet.${isAdmin ? ` <a href="#/dashboard/rounds?edit=${encodeURIComponent(r.id)}">Set targets</a>` : ''}</p>` : ''}
    <div class="table-wrap"><table class="list pin1"><thead>${head}</thead><tbody>${d.coverage.map((c) => row(esc(c.district), c)).join('')}
    ${d.coverageTotal && d.coverage.length > 1 ? row('<b>Total</b>', d.coverageTotal, 'total') : ''}</tbody></table></div>`;
}

// ---- Rounds and targets (national administrators) ---------------------------
function quarterDates(qs) {
  const m = /^(\d{4})-Q([1-4])$/.exec(qs); const y = Number(m[1]), first = (Number(m[2]) - 1) * 3 + 1;
  return [`${y}-${String(first).padStart(2, '0')}-01`, new Date(Date.UTC(y, first + 2, 0)).toISOString().slice(0, 10)];
}
const nextQuarter = (qs) => { const [y, n] = qs.split('-Q').map(Number); return n === 4 ? `${y + 1}-Q1` : `${y}-Q${n + 1}`; };
async function renderRounds(q) {
  if (!canSetTargets()) { app.innerHTML = '<section class="card"><p>Only national administrators and DPPI reviewers set rounds and targets.</p></section>'; return; }
  const limit = S.session.user.role === 'dppi_reviewer' && S.session.user.districts?.length ? S.session.user.districts : null;
  app.innerHTML = '<section class="card"><h2>Rounds &amp; targets</h2><p role="status">Loading…</p></section>';
  let data;
  try { data = await api('/api/rounds'); } catch (e) { app.innerHTML = `<section class="card"><p class="err">${esc(e instanceof NetworkError ? 'Setting targets needs a connection.' : e.message)}</p></section>`; return; }
  if (!location.hash.startsWith('#/dashboard/rounds')) return;
  const { rounds, facilitiesByDistrict: fc } = data;
  const districts = data.districts.filter((x) => fc[x] && (!limit || limit.includes(x)));
  const cur = rounds.find((r) => r.id === q.edit) || (limit ? rounds[0] || null : null);
  if (limit && !cur) { app.innerHTML = `<section class="card"><h2>Rounds &amp; targets</h2><p>No rounds yet. A national administrator or a country-wide DPPI reviewer creates rounds; you can then set targets for ${esc(limit.join(', '))}.</p><a class="btn secondary" href="#/dashboard">Back to dashboard</a></section>`; return; }
  const qn = quarterNow(), [qs, qe] = quarterDates(qn), [nqs, nqe] = quarterDates(nextQuarter(qn));
  const totalT = (r) => Object.values(r.targets).reduce((a, t) => a + (t.targetFacilities || 0), 0);
  const tv = (d, k) => cur?.targets[d]?.[k] ?? '';
  app.innerHTML = `<section class="card"><div class="row-between"><h2>Rounds &amp; targets</h2><a class="btn secondary" href="#/dashboard${cur ? `?round=${encodeURIComponent(cur.id)}` : ''}">Back to dashboard</a></div>
    <p class="small muted">A round is a period of coaching and mentorship visits (for example one quarter). For each district, set how many facilities should be visited (the coverage target) and how many staff should be mentored. The dashboard compares completed visits in the round with these targets.</p>
    ${rounds.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Round</th><th>From</th><th>To</th><th>Districts with targets</th><th>Target facilities</th><th></th></tr></thead><tbody>
    ${rounds.map((r) => `<tr class="${r.id === cur?.id ? 'subhead' : ''}"><td>${esc(r.name)}</td><td>${esc(r.startDate)}</td><td>${esc(r.endDate)}</td><td>${Object.keys(r.targets).length}</td><td>${totalT(r)}</td>
      <td><a href="#/dashboard/rounds?edit=${encodeURIComponent(r.id)}">Edit</a> · <a href="#/dashboard?round=${encodeURIComponent(r.id)}">View</a>${limit ? '' : ` · <button type="button" class="linklike" data-del="${esc(r.id)}" data-name="${esc(r.name)}">Delete</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No rounds yet.</p>'}
    ${cur && !limit ? '<p><a href="#/dashboard/rounds">+ New round</a></p>' : ''}${limit ? `<p class="small muted">You can set targets for ${esc(limit.join(', '))}. The round's name and dates are set by a national administrator or a country-wide DPPI reviewer.</p>` : ''}</section>
    <section class="card"><h2>${cur ? `Edit ${esc(cur.name)}` : 'New round'}</h2>
    <form id="round-form"><fieldset class="plain" ${limit ? 'disabled' : ''}><div class="grid">
      <label>Round name<input name="name" required maxlength="80" value="${esc(cur?.name || '')}" placeholder="e.g. Round 1 — ${esc(qn)}"></label>
      <label>Start date<input name="startDate" type="date" required value="${esc(cur?.startDate || '')}"></label>
      <label>End date<input name="endDate" type="date" required value="${esc(cur?.endDate || '')}"></label></div>
      <p class="inline small"><button type="button" class="secondary" data-period="${qs},${qe}">This quarter (${esc(qn)})</button> <button type="button" class="secondary" data-period="${nqs},${nqe}">Next quarter (${esc(nextQuarter(qn))})</button></p>
      <label>Notes (optional)<input name="notes" maxlength="500" value="${esc(cur?.notes || '')}"></label></fieldset>
      <h3>Targets by district</h3>
      <div class="inline export-added"><label>Coverage target for every district (%)<input id="all-pct" type="number" min="0" max="100" step="1" inputmode="numeric" size="5"></label>
      <button type="button" class="secondary" id="apply-pct">Apply to all districts</button></div>
      <div class="table-wrap"><table class="list targets pin1"><thead><tr><th>District</th><th>Facilities</th><th>Target facilities</th><th>Coverage target %</th><th>Target staff mentored</th></tr></thead><tbody>
      ${districts.map((d) => `<tr data-d="${esc(d)}"><td>${esc(d)}</td><td>${fc[d]}</td>
        <td><input type="number" min="0" max="${fc[d]}" step="1" inputmode="numeric" data-tf aria-label="${esc(d)} target facilities" value="${esc(tv(d, 'targetFacilities'))}"></td>
        <td><input type="number" min="0" max="100" step="1" inputmode="numeric" data-tp aria-label="${esc(d)} coverage target percent" value="${tv(d, 'targetFacilities') === '' ? '' : Math.round(tv(d, 'targetFacilities') / fc[d] * 100)}"></td>
        <td><input type="number" min="0" step="1" inputmode="numeric" data-tm aria-label="${esc(d)} target staff mentored" value="${esc(tv(d, 'targetMentees'))}"></td></tr>`).join('')}
      <tr class="total"><td>${limit ? 'Total (your districts)' : 'Total'}</td><td>${districts.reduce((a, d) => a + fc[d], 0)}</td><td id="t-tf"></td><td id="t-tp"></td><td id="t-tm"></td></tr></tbody></table></div>
      <p class="small muted">Leave a district blank for no target. Coverage target % and target facilities fill each other in.</p>
      <button>${cur ? 'Save changes' : 'Create round'}</button> <span id="round-err" class="err" role="alert"></span></form></section>`;
  const form = $('#round-form');
  const rows = $$('tr[data-d]', form);
  const totals = () => {
    let tf = 0, tm = 0, any = false, anyM = false, fac = 0;
    for (const tr of rows) {
      const f = $('[data-tf]', tr).value, m = $('[data-tm]', tr).value;
      if (f !== '') { tf += Number(f); any = true; fac += fc[tr.dataset.d]; }
      if (m !== '') { tm += Number(m); anyM = true; }
    }
    const all = districts.reduce((a, d) => a + fc[d], 0);
    $('#t-tf').textContent = any ? tf : '—'; $('#t-tp').textContent = any ? E.fmtPct(tf / all) : '—'; $('#t-tm').textContent = anyM ? tm : '—';
  };
  for (const tr of rows) {
    const n = fc[tr.dataset.d], tf = $('[data-tf]', tr), tp = $('[data-tp]', tr);
    tf.oninput = () => { tp.value = tf.value === '' ? '' : Math.round(Number(tf.value) / n * 100); totals(); };
    tp.oninput = () => { tf.value = tp.value === '' ? '' : Math.min(n, Math.ceil(Number(tp.value) / 100 * n)); totals(); };
    $('[data-tm]', tr).oninput = totals;
  }
  totals();
  $('#apply-pct').onclick = () => {
    const p = $('#all-pct').value; if (p === '') return;
    for (const tr of rows) { const tp = $('[data-tp]', tr); tp.value = p; tp.oninput(); tp.value = p; }
  };
  $$('[data-period]', form).forEach((b) => b.onclick = () => { const [s, e] = b.dataset.period.split(','); form.elements.startDate.value = s; form.elements.endDate.value = e; });
  $$('[data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm(`Delete the round "${b.dataset.name}" and its targets? Visits are not affected.`)) return;
    try { await api(`/api/rounds/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }); toast('Round deleted'); location.hash = '#/dashboard/rounds'; renderRounds({}); } catch (e) { toast(e.message, 'warn'); }
  });
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(form);
    const targets = {};
    for (const tr of rows) {
      const tf = $('[data-tf]', tr).value, tm = $('[data-tm]', tr).value;
      if (tf !== '' || tm !== '') targets[tr.dataset.d] = { targetFacilities: tf === '' ? null : Number(tf), targetMentees: tm === '' ? null : Number(tm) };
    }
    const body = { name: f.get('name'), startDate: f.get('startDate'), endDate: f.get('endDate'), notes: f.get('notes'), targets };
    const btn = form.querySelector('button:not([type])'); btn.disabled = true; $('#round-err').textContent = '';
    try {
      const r = await api(cur ? `/api/rounds/${encodeURIComponent(cur.id)}` : '/api/rounds', { method: cur ? 'PUT' : 'POST', body });
      toast(cur ? 'Round saved' : 'Round created');
      location.hash = `#/dashboard?round=${encodeURIComponent(r.id)}`;
    } catch (e) { $('#round-err').textContent = e instanceof NetworkError ? 'Saving needs a connection.' : e.message; btn.disabled = false; }
  };
}

async function renderDashboard(q) {
  const districts = [...new Set((S.boot?.facilities || []).map((f) => f.district))].sort();
  const quarter = q.quarter || quarterNow();
  const isAdmin = canSetTargets();
  let rounds = [];
  try { rounds = (await api('/api/rounds')).rounds; } catch {}
  if (!location.hash.startsWith('#/dashboard')) return;
  const roundOpts = `<option value="">By quarter</option>${rounds.map((r) => `<option value="${esc(r.id)}" ${r.id === q.round ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}`;
  app.innerHTML = `<section class="card"><div class="row-between"><h2>Dashboard</h2>
    <span class="inline"><label>District<select id="d-dist">${opts(districts, q.district || '', 'All in my scope')}</select></label>
    <label>Round<select id="d-round">${roundOpts}</select></label>
    <label ${q.round ? 'hidden' : ''}>Quarter<input id="d-q" value="${esc(quarter)}" pattern="\\d{4}-Q[1-4]" size="8"></label>
    ${isAdmin ? `<a class="btn secondary" href="#/dashboard/rounds${q.round ? `?edit=${encodeURIComponent(q.round)}` : ''}">Set rounds &amp; targets</a>` : ''}</span></div><div id="dash">Loading…</div></section>`;
  const go = () => {
    const r = $('#d-round').value;
    location.hash = `#/dashboard?district=${encodeURIComponent($('#d-dist').value)}${r ? `&round=${encodeURIComponent(r)}` : `&quarter=${encodeURIComponent($('#d-q').value)}`}`;
  };
  $('#d-dist').onchange = go; $('#d-q').onchange = go; $('#d-round').onchange = go;
  try {
    const d = await api(`/api/dashboard?district=${encodeURIComponent(q.district || '')}${q.round ? `&round=${encodeURIComponent(q.round)}` : `&quarter=${encodeURIComponent(quarter)}`}`);
    const bar = (x) => `<span class="bar"><span style="width:${Math.round((x || 0) * 100)}%"></span></span> ${E.fmtPct(x)}`;
    const qs = `district=${encodeURIComponent(q.district || '')}`;
    $('#dash').innerHTML = `
      ${coverageTable(d, bar, isAdmin)}
      <div class="kpis"><div><span>Mentees reached</span><b>${d.mentees.total}</b><small>F ${d.mentees.female} · M ${d.mentees.male}</small></div>
      <div><span>Submitted on time</span><b>${d.submissionTimeliness.onTime}</b><small>late ${d.submissionTimeliness.late} · overdue unsubmitted ${d.submissionTimeliness.pendingOverdue}</small></div>
      <div><span>Workflow</span><b>${d.workflow.approved || 0} approved</b><small>${d.workflow.submitted || 0} awaiting review · ${d.workflow.returned || 0} returned · ${d.workflow.draft || 0} draft</small></div></div>
      <h3>Repeat-visit score trends</h3>${d.repeatVisitTrends.length ? `<div class="table-wrap"><table class="list"><thead><tr><th>Facility</th><th>District</th><th>Scores over time</th><th>Change</th></tr></thead><tbody>
      ${d.repeatVisitTrends.map((t) => `<tr><td>${esc(t.facility)}</td><td>${esc(t.district)}</td><td>${t.points.map((p) => `${esc(p.date)}: <b class="r-${(p.rating || 'none').toLowerCase()}">${E.fmtPct(p.pct)}</b>`).join(' → ')}</td><td class="${t.change >= 0 ? 'ok-text' : 'err'}">${t.change >= 0 ? '▲' : '▼'} ${(Math.abs(t.change) * 100).toFixed(1)} pts</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No facility has two scored visits yet.</p>'}
      <h3>Data discrepancies by indicator</h3><p class="small muted">Standard tracers and indicators added at visits. Both count towards C4.5 and C7.4. Added indicators are grouped by DHIS2 data element, or by name when no UID was given.</p>
      <div class="table-wrap"><table class="list"><thead><tr><th>Indicator</th><th>Valid A÷B</th><th>Accurate</th><th>Under-reported</th><th>Over-reported</th><th>B = C</th><th>Review flags</th></tr></thead><tbody>
      ${d.discrepancies.map((x) => discRow(`${esc(x.tracer)} ${esc(x.name)}`, x)).join('')}
      ${d.addedIndicators?.length ? `<tr class="subhead"><td colspan="7"><b>Added indicators</b></td></tr>${d.addedIndicators.map((x) => discRow(`${esc(x.name)}<div class="small muted">${x.facilities} facilit${x.facilities === 1 ? 'y' : 'ies'} · ${x.visits} visit${x.visits === 1 ? '' : 's'}${x.dataElement ? ` · DHIS2 ${esc(x.dataElement)}` : ''}${x.otherNames ? ` · also named ${x.otherNames} other way${x.otherNames === 1 ? '' : 's'}` : ''}</div>`, x)).join('')}` : ''}
      ${d.discrepancyTotal ? `<tr class="total">${discRow('<b>All indicators (basis of C4.5 / C7.4)</b>', d.discrepancyTotal).slice(4)}` : ''}</tbody></table></div>
      <h3>Coaching topics</h3><div class="table-wrap"><table class="list"><thead><tr><th>Topic</th><th>Sessions</th><th>Mentee-sessions</th></tr></thead><tbody>${d.coachingTopics.map((t) => `<tr><td>${esc(t.topic)}</td><td>${t.sessions}</td><td>${t.mentees}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">None</td></tr>'}</tbody></table></div>
      <h3>Overdue actions</h3><div class="table-wrap"><table class="list"><thead><tr><th>Facility</th><th>District</th><th>Code</th><th>Action</th><th>Level</th><th>Due</th><th>Days overdue</th></tr></thead><tbody>
      ${d.overdueActions.map((a) => `<tr><td>${esc(a.facility)}</td><td>${esc(a.district)}</td><td>${esc(a.itemCode)}</td><td>${esc(a.action)}</td><td>${esc(a.level)}</td><td>${esc(a.dueDate)}</td><td>${a.daysOverdue}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">None</td></tr>'}</tbody></table></div>
      <h3>Exports (CSV, opens in Excel)</h3><p>${['visits', 'items', 'verification', 'coaching', 'actions'].map((k) => `<button type="button" class="secondary" data-exp="${k}">${k}</button>`).join(' ')}
      ${S.session.user.role !== 'national_viewer' ? '<button type="button" class="secondary" data-exp="attendance">attendance (restricted)</button>' : ''}</p>
      <div class="inline export-added"><label>Added indicators — district<select id="x-dist">${opts(districts, q.district || '', 'All in my scope')}</select></label>
      <button type="button" class="secondary" id="x-added">Export added indicators</button></div>
      <p class="small muted">One row per indicator-month for indicators added at visits (completed visits), with the group used on the dashboard.</p>
      <p class="small muted">Aggregates contain no staff names or contact details. Attendance export is limited to visits you are authorised to see in full, and is logged.</p>`;
    $('#x-added').onclick = async () => {
      const dist = $('#x-dist').value;
      try {
        const r = await api(`/api/export/added-indicators.csv?district=${encodeURIComponent(dist)}`, { raw: true });
        download(`hmis-added-indicators-${(dist || 'all').replace(/\W+/g, '-').toLowerCase()}-${todayIso()}.csv`, await r.blob());
      } catch (e) { toast(e.message, 'warn'); }
    };
    $$('[data-exp]').forEach((b) => b.onclick = async () => {
      try { const r = await api(`/api/export/${b.dataset.exp}.csv?${qs}`, { raw: true }); download(`hmis-${b.dataset.exp}-${todayIso()}.csv`, await r.blob()); } catch (e) { toast(e.message, 'warn'); }
    });
  } catch (e) { $('#dash').innerHTML = `<p class="err">${esc(e instanceof NetworkError ? 'Dashboards need a connection.' : e.message)}</p>`; }
}

// ---------------------------------------------------------------------------
// Template versions & TWG decisions (DPPI administrators)
// ---------------------------------------------------------------------------
async function renderAdmin() {
  try {
    const ts = await api('/api/templates');
    const tpl = S.boot.templates[S.boot.activeTemplateKey];
    app.innerHTML = `<section class="card"><h2>Template versions</h2><div class="table-wrap"><table class="list"><thead><tr><th>Template</th><th>Status</th><th>Active for new visits</th><th>Visits using it</th><th></th></tr></thead><tbody>
      ${ts.map((t) => `<tr><td>${esc(t.key)}</td><td>${esc(t.status)}</td><td>${t.active ? 'Yes' : ''}</td><td>${t.visits}</td><td>${t.active ? '' : `<button class="secondary" data-activate="${esc(t.key)}">Activate</button>`}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">Historical visits always keep the template and scoring rules they were completed under. New versions are added as files in shared/templates/ (see docs/CONFIGURATION.md).</p></section>
      <section class="card"><h2>HMIS TWG decisions</h2>
      ${ts.map((t) => `<h4>${esc(t.key)}</h4><ul>${t.decisions.map((d) => `<li><b>${esc(d.topic)}</b>: ${esc(d.decision)} — ${esc(d.detail || '')} <span class="muted small">${esc(d.meeting_date || '')} ${esc(d.reference || '')}</span></li>`).join('') || '<li class="muted">No decisions recorded</li>'}</ul>`).join('')}
      <form id="twg"><h3>Record a decision</h3><div class="grid">
        <label>Template<select name="key">${opts(ts.map((t) => t.key), S.boot.activeTemplateKey)}</select></label>
        <label>Topic<select name="topic">${opts([...tpl.twgValidationItems.map((i) => i.key), 'other'], '')}</select></label>
        <label>Decision<select name="decision">${opts(['approved', 'amended', 'rejected', 'deferred'], '')}</select></label>
        <label>Meeting date<input name="meetingDate" type="date"></label><label>Reference (minutes)<input name="reference"></label></div>
        <label>Detail<textarea name="detail" rows="2"></textarea></label><button>Record decision</button></form>
</section>`;
    $$('[data-activate]').forEach((b) => b.onclick = async () => { if (confirm(`Use ${b.dataset.activate} for all new visits?`)) { await api(`/api/templates/${encodeURIComponent(b.dataset.activate)}/activate`, { method: 'POST' }); S.boot = await downloadBootstrap(); renderAdmin(); } });
    $('#twg').onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try { await api(`/api/templates/${encodeURIComponent(f.key)}/decisions`, { method: 'POST', body: f }); toast('Decision recorded'); renderAdmin(); } catch (err) { toast(err.message, 'warn'); }
    };
  } catch (e) { app.innerHTML = `<section class="card"><p class="err">${esc(e.message)}</p></section>`; }
}

async function renderAccounts() {
  if (S.session.user.role !== 'national_admin') {
    app.innerHTML = '<section class="card"><p>Only national administrators can manage accounts.</p></section>';
    return;
  }
  app.innerHTML = '<section class="card"><h2>Users</h2><p role="status">Loading accounts…</p></section>';
  try {
    const { accounts, districts } = await api('/api/accounts');
    if (!location.hash.startsWith('#/accounts') || S.session?.user.role !== 'national_admin') return;
    const labels = { mentor: 'District mentor', national_mentor: 'National mentor', national_admin: 'National administrator',
      district_reviewer: 'District M&E Officer (DHMT, view only)', national_viewer: 'National viewer',
      dppi_reviewer: 'DPPI HMIS Specialist / M&E Specialist (reviewer)' };
    app.innerHTML = `<section class="card"><h2>Create account</h2>
      <form id="account-form"><div class="grid">
        <label>Full name<input name="name" required maxlength="120" autocomplete="off"></label>
        <label>Username<input name="username" required maxlength="64" autocomplete="off"></label>
        <label>Role<select name="role"><option value="mentor">District mentor</option><option value="national_mentor">National mentor</option><option value="dppi_reviewer">DPPI HMIS Specialist / M&amp;E Specialist (reviewer)</option></select></label>
      </div>
      <fieldset id="account-districts"><legend>Assigned districts</legend><p id="account-districts-hint" class="small muted" hidden>Reviewers receive completed visits and give the final sign-off. Leave every district unticked to cover all districts.</p><div class="grid checks">
        ${districts.map((district) => `<label class="check"><input type="checkbox" name="districts" value="${esc(district)}"> ${esc(district)}</label>`).join('')}
      </div></fieldset>
      <button>Create account</button>
      <p id="account-error" class="err" role="alert"></p></form>
      <div id="account-result" aria-live="polite"></div></section>
      <section class="card"><h2>Existing accounts</h2><div class="table-wrap"><table class="list">
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Districts</th></tr></thead><tbody id="account-list"></tbody>
      </table></div></section>`;
    const form = $('#account-form');
    const districtFields = $('#account-districts');
    const error = $('#account-error');
    const result = $('#account-result');
    const rows = $('#account-list');
    function showAccounts() {
      rows.innerHTML = accounts.map((account) => `<tr><td>${esc(account.name)}</td><td>${esc(account.username)}</td>
        <td>${esc(labels[account.role] || account.role)}</td><td>${esc(account.districts.join(', ') || (account.role === 'dppi_reviewer' ? 'All districts' : '—'))}</td></tr>`).join('');
    }
    showAccounts();
    form.elements.role.onchange = () => {
      districtFields.hidden = districtFields.disabled = form.elements.role.value === 'national_mentor';
      $('#account-districts-hint').hidden = form.elements.role.value !== 'dppi_reviewer';
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const data = new FormData(form);
      const selected = data.getAll('districts');
      if (data.get('role') === 'mentor' && !selected.length) {
        error.textContent = 'Select at least one district.';
        return;
      }
      const button = form.querySelector('button');
      button.disabled = true;
      error.textContent = '';
      try {
        const { account, password } = await api('/api/accounts', { method: 'POST', body: {
          name: data.get('name'), username: data.get('username'), role: data.get('role'), districts: selected,
        } });
        accounts.push(account);
        showAccounts();
        form.reset();
        form.elements.role.onchange();
        result.innerHTML = `<p>Created <strong>${esc(account.username)}</strong>. Copy the initial password and share it privately with the user.</p>
          <label>Initial password<input readonly value="${esc(password)}"></label>`;
      } catch (err) {
        error.textContent = err instanceof NetworkError ? 'Account creation needs a connection. Reload Users to check whether the account was created before retrying.' : err.message;
      } finally {
        button.disabled = false;
      }
    };
  } catch (err) {
    if (location.hash.startsWith('#/accounts') && S.session) app.innerHTML = `<section class="card"><p class="err">${esc(err instanceof NetworkError ? 'User management needs a connection.' : err.message)}</p></section>`;
  }
}

main();
