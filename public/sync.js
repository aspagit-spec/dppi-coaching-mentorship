// API client + offline outbox.
//
// Exactly-once upload: every upload attempt is frozen as `sync.pending`
// ({ mutationId, baseRevision, snapshot }) and stored in IndexedDB BEFORE it is
// sent. If the connection drops — before the server receives it, or after the
// server committed but before the reply arrived — the same mutationId and the
// same snapshot are re-sent; the server recognises the mutationId and replays
// its original answer instead of applying it twice. Visits and actions carry
// device-generated UUIDs, so a retry can never create a second visit or action.
import { kvGet, kvSet, visitAll, visitGet, visitPut, withLock } from './store.js';

export class ApiError extends Error {
  constructor(status, body) { super(body?.error || `HTTP ${status}`); this.status = status; this.body = body; }
}
export class NetworkError extends Error {}

export async function api(path, { method = 'GET', body, raw } = {}) {
  const session = await kvGet('session');
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new NetworkError('No connection to the server');
  }
  if (raw && res.ok) return res;
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const CONTENT_KEYS = ['facilityId', 'templateKey', 'previousVisitId', 'header', 'previousActions', 'assessment', 'verification', 'extraIndicators', 'sessions', 'attendance', 'findings', 'actions', 'signoff', 'dhis2', 'piiAcknowledged'];
export const contentOf = (rec) => Object.fromEntries(CONTENT_KEYS.map((k) => [k, structuredClone(rec[k] ?? null)]));

/** Human-readable sync state for a local visit record. */
export function syncLabel(rec) {
  const s = rec.sync || {};
  if (s.state === 'conflict') return { key: 'attention', text: 'Needs attention — edited elsewhere' };
  if (s.state === 'attention') return { key: 'attention', text: `Needs attention — ${s.message || 'see details'}` };
  if (rec.dirty && s.pending) return { key: 'pending', text: 'Pending sync' };
  if (rec.dirty) return { key: 'local', text: navigator.onLine ? 'Saved on this device — syncing soon' : 'Saved on this device (offline)' };
  return { key: 'synced', text: `Synced${s.lastSyncedAt ? ' ' + new Date(s.lastSyncedAt).toLocaleString() : ''}` };
}

let running = null;
const listeners = new Set();
export const onSyncChange = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => { try { fn(); } catch {} });

export async function syncAll() {
  if (running) return running;
  running = (async () => {
    const log = [];
    try {
      const all = await visitAll();
      for (const rec of all) {
        if (rec.sync?.state === 'conflict') continue;
        if (!rec.dirty && !rec.sync?.pending) continue;
        try { log.push(await pushVisit(rec.id)); } catch (e) {
          if (e instanceof NetworkError) { log.push({ id: rec.id, offline: true }); break; }
          if (e instanceof ApiError && e.status === 401) { log.push({ id: rec.id, auth: true }); break; }
          log.push({ id: rec.id, error: e.message });
        }
      }
      try { await pullUpdates(); } catch {}
      await kvSet('lastSyncAttempt', new Date().toISOString());
    } finally { running = null; emit(); }
    return log;
  })();
  return running;
}

export async function pushVisit(id) {
  let rec = await withLock(() => preparePending(id));
  emit();
  return sendPending(id, rec);
}

async function preparePending(id) {
  const rec = await visitGet(id);
  rec.sync ||= {};
  if (!rec.sync.pending) {
    rec.sync.pending = {
      mutationId: crypto.randomUUID(),
      baseRevision: rec.serverRevision || 0,
      snapshot: contentOf(rec),
      snapshotOf: rec.localUpdatedAt,
      intent: rec.submitRequested ? 'submit' : null,
      submittedAtClient: rec.submitRequested || null,
    };
    await visitPut(rec);
  }
  return rec;
}

async function sendPending(id, rec) {
  const p = rec.sync.pending;
  let resp;
  try {
    resp = await api(`/api/visits/${encodeURIComponent(id)}`, { method: 'PUT', body: { mutationId: p.mutationId, baseRevision: p.baseRevision, intent: p.intent, visit: { ...p.snapshot, submittedAtClient: p.submittedAtClient } } });
  } catch (e) {
    if (e instanceof ApiError && e.status !== 401) await withLock(async () => {
      rec = await visitGet(id);
      rec.sync.pending = null;
      if (e.status === 409 && e.body?.conflict) {
        rec.sync.state = 'conflict';
        rec.sync.server = e.body.server;
        rec.sync.message = e.body.error;
      } else if (e.status === 422) {
        rec.submitRequested = null;
        rec.sync.state = 'attention';
        rec.sync.message = 'not ready to submit';
        rec.sync.issues = e.body?.issues || [];
      } else {
        rec.sync.state = 'attention';
        rec.sync.message = e.message;
      }
      await visitPut(rec);
    });
    emit();
    throw e;
  }
  await withLock(async () => {
  rec = await visitGet(id); // re-read: the mentor may have kept typing while we uploaded
  rec.serverRevision = resp.revision;
  rec.status = resp.status;
  rec.submittedAt = resp.submittedAt;
  rec.submissionDue = resp.submissionDue;
  rec.piiWarnings = resp.piiWarnings;
  rec.dirty = rec.localUpdatedAt !== p.snapshotOf;
  if (p.intent === 'submit') rec.submitRequested = null;
  rec.sync = { state: 'ok', lastSyncedAt: new Date().toISOString(), lastMutationId: p.mutationId, replayed: !!resp.replayed, pending: null };
  await visitPut(rec);
  });
  emit();
  return { id, revision: resp.revision, replayed: !!resp.replayed };
}

/** Bring down reviewer decisions (returned / approved) for visits held on this device. */
export async function pullUpdates() {
  const local = (await visitAll()).filter((r) => r.serverRevision);
  if (!local.length) return;
  const server = await api('/api/visits?includeDrafts=1');
  const byId = new Map(server.map((s) => [s.id, s]));
  for (const rec of local) {
    const s = byId.get(rec.id);
    if (!s || s.revision <= rec.serverRevision) continue;
    if (rec.dirty || rec.sync?.pending) continue; // the next push will surface a conflict
    const full = await api(`/api/visits/${rec.id}`);
    await withLock(async () => {
      const cur = await visitGet(rec.id);
      if (!cur.dirty && !cur.sync?.pending) await visitPut(fromServer(full, cur));
    });
  }
  emit();
}

export function fromServer(full, prev = {}) {
  return {
    ...prev, ...contentOf(full), id: full.id, status: full.status, serverRevision: full.revision, submittedAt: full.submittedAt,
    submissionDue: full.submissionDue, approvedAt: full.approvedAt, returnedReason: full.returnedReason, redacted: !!full.redacted,
    dirty: false, localUpdatedAt: prev.localUpdatedAt || new Date().toISOString(),
    sync: { state: 'ok', lastSyncedAt: new Date().toISOString(), pending: null },
  };
}

/** Prepare for travel: facilities, active template and visit history for offline use. */
export async function downloadBootstrap() {
  const b = await api('/api/bootstrap');
  b.downloadedAt = new Date().toISOString();
  await kvSet('bootstrap', b);
  return b;
}

export function startAutoSync() {
  window.addEventListener('online', () => syncAll());
  setInterval(() => { if (navigator.onLine) syncAll(); }, 30000);
}
