// Read-only DHIS2 adapter. Only GET requests are ever issued.
//
// Modes (env DHIS2_MODE):
//   off  (default) — no integration; mentors type values manually.
//   mock           — deterministic synthetic values for demos and training.
//   live           — calls DHIS2 Web API with DHIS2_URL + DHIS2_TOKEN (personal access token),
//                    using the dataElement / categoryOptionCombo mappings in the template's
//                    tracers[].dhis2 and DHIS2_REPORTING_DATASET for reporting rates.
// Every value returned carries its source and fetch time; the server caches them in dhis2_values.

const MODE = process.env.DHIS2_MODE || 'off';

export const dhis2Status = () => ({
  mode: MODE,
  url: MODE === 'live' ? process.env.DHIS2_URL : null,
  readOnly: true,
});

const periodOf = (m) => m.replace('-', ''); // 2026-09 → 202609

function hash(str) {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

async function getJson(path) {
  const url = new URL(path, process.env.DHIS2_URL.replace(/\/?$/, '/'));
  const res = await fetch(url, { headers: { Authorization: `ApiToken ${process.env.DHIS2_TOKEN}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`DHIS2 ${res.status} for ${url.pathname}`);
  return res.json();
}

/**
 * Fetch tracer values and reporting rates for one facility and set of months.
 * extra: additional data elements (UID or UID.categoryOptionCombo) added by the mentor; returned in `extras`.
 * Returns { tracers: { DV1: { '2026-09': value } }, extras: { uid: { '2026-09': value } }, reportingRates: { '2026-09': pct }, source, fetchedAt, unmapped: [] }
 */
export async function fetchFacilityValues(facility, months, tpl, extra = []) {
  const fetchedAt = new Date().toISOString();
  if (MODE === 'off') return { available: false, reason: 'DHIS2 integration is not configured (DHIS2_MODE=off). Enter values manually.' };
  if (!facility.dhis2_uid) return { available: false, reason: 'Facility has no DHIS2 org unit UID in the facility directory.' };
  const out = { available: true, source: MODE === 'mock' ? 'DHIS2 (synthetic demo data)' : `DHIS2 analytics ${process.env.DHIS2_URL}`, fetchedAt, tracers: {}, extras: {}, reportingRates: {}, unmapped: [] };

  if (MODE === 'mock') {
    for (const t of tpl.tracers) {
      out.tracers[t.code] = {};
      for (const m of months) out.tracers[t.code][m] = 5 + (hash(facility.dhis2_uid + t.code + m) % 60);
    }
    for (const m of months) out.reportingRates[m] = 70 + (hash(facility.dhis2_uid + m) % 31);
    for (const dx of extra) { out.extras[dx] = {}; for (const m of months) out.extras[dx][m] = 5 + (hash(facility.dhis2_uid + dx + m) % 60); }
    return out;
  }

  // live
  const pe = months.map(periodOf).join(';');
  const mapped = tpl.tracers.filter((t) => t.dhis2?.dataElement);
  out.unmapped = tpl.tracers.filter((t) => !t.dhis2?.dataElement).map((t) => t.code);
  if (mapped.length) {
    const dx = mapped.map((t) => (t.dhis2.categoryOptionCombo ? `${t.dhis2.dataElement}.${t.dhis2.categoryOptionCombo}` : t.dhis2.dataElement)).join(';');
    const a = await getJson(`api/analytics?dimension=dx:${dx}&dimension=pe:${pe}&filter=ou:${facility.dhis2_uid}&skipMeta=true`);
    const iDx = a.headers.findIndex((h) => h.name === 'dx'), iPe = a.headers.findIndex((h) => h.name === 'pe'), iV = a.headers.findIndex((h) => h.name === 'value');
    for (const t of mapped) out.tracers[t.code] = {};
    for (const row of a.rows) {
      const t = mapped.find((x) => row[iDx].startsWith(x.dhis2.dataElement));
      const m = `${row[iPe].slice(0, 4)}-${row[iPe].slice(4)}`;
      if (t) out.tracers[t.code][m] = Number(row[iV]);
    }
  }
  if (extra.length) {
    const a = await getJson(`api/analytics?dimension=dx:${extra.join(';')}&dimension=pe:${pe}&filter=ou:${facility.dhis2_uid}&skipMeta=true`);
    const iDx = a.headers.findIndex((h) => h.name === 'dx'), iPe = a.headers.findIndex((h) => h.name === 'pe'), iV = a.headers.findIndex((h) => h.name === 'value');
    for (const dx of extra) out.extras[dx] = {};
    for (const row of a.rows) if (out.extras[row[iDx]]) out.extras[row[iDx]][`${row[iPe].slice(0, 4)}-${row[iPe].slice(4)}`] = Number(row[iV]);
  }
    if (process.env.DHIS2_REPORTING_DATASET) {
    const r = await getJson(`api/analytics?dimension=dx:${process.env.DHIS2_REPORTING_DATASET}.REPORTING_RATE&dimension=pe:${pe}&filter=ou:${facility.dhis2_uid}&skipMeta=true`);
    const iPe = r.headers.findIndex((h) => h.name === 'pe'), iV = r.headers.findIndex((h) => h.name === 'value');
    for (const row of r.rows) out.reportingRates[`${row[iPe].slice(0, 4)}-${row[iPe].slice(4)}`] = Number(row[iV]);
  }
  return out;
}
