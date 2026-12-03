// Convert a DHIS2 organisationUnits export (level 5, with fields id,name,code,path,parent[name],closedDate)
// into the facility CSV that `server/admin.js import-facilities` reads.
//
//   node tools/dhis2-orgunits-to-csv.mjs organisationUnits.json deploy/facilities-dhis2.csv
//
// Export from DHIS2 with:
//   /api/organisationUnits.json?level=5&paging=false&fields=id,name,code,path,closedDate,level,parent[name,id,parent[name,id]]
//
// Kept: open units whose name ends in a facility type in the tool's FacilityType list
// (Hospital, CHC, CHP, MCHP, Clinic). Everything else (communities, outreach teams, ports of entry,
// laboratories, pharmacies, drop-in centres, closed units, test units) is written to *-excluded.csv
// with the reason, so the HMIS Unit can review it and move rows across if needed.
import fs from 'node:fs';

// Sierra Leone DHIS2 level-2 (district) UIDs -> district names used by the tool.
const DISTRICT_BY_UID = {
  zTHjIvPmPI0: 'Bo', ucyuSTA19cP: 'Bombali', iQgaTATK59f: 'Bonthe', pWb43ue4nt8: 'Falaba',
  oWaJJJLCWzI: 'Kailahun', Ba6McOxy6D2: 'Kambia', x4tRoN2ue9w: 'Karene', gheAIXur8EJ: 'Kenema',
  Y7YrGOsu9fp: 'Koinadugu', P7LlNb9MosU: 'Kono', btW1NRETLww: 'Moyamba', RjOUVJDV1Dl: 'Port Loko',
  ywV0ByvR7xW: 'Pujehun', yA18sXAwZJo: 'Tonkolili', knrO5gazmom: 'Western Area Rural', PMLlCzM0mWT: 'Western Area Urban',
};
const TYPE_BY_SUFFIX = { Hospital: 'Hospital (Referral/District)', CHC: 'CHC', CHP: 'CHP', MCHP: 'MCHP', Clinic: 'Clinic' };

const [inFile, outFile = 'deploy/facilities-dhis2.csv'] = process.argv.slice(2);
if (!inFile) { console.error('Usage: node tools/dhis2-orgunits-to-csv.mjs organisationUnits.json [out.csv]'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(inFile, 'utf8'));
const ous = Array.isArray(raw) ? raw : raw.organisationUnits;

const q = (v) => (v == null ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const keep = [], skip = [];
for (const o of ous) {
  const district = DISTRICT_BY_UID[(o.path || '').split('/')[2]];
  const type = TYPE_BY_SUFFIX[o.name.trim().split(/\s+/).pop()];
  const chiefdom = o.parent?.name ?? '';
  const reason = !district ? 'district not recognised'
    : o.closedDate ? `closed ${o.closedDate.slice(0, 10)}`
    : /test/i.test(`${o.name} ${o.code ?? ''}`) ? 'test unit'
    : /duplicate/i.test(o.name) ? 'marked duplicate'
    : !type ? 'not a facility type in the tool (community, outreach team, port of entry, lab, pharmacy, DIC, etc.)'
    : null;
  const row = { id: o.id, name: o.name.trim(), district: district ?? '', chiefdom, type: type ?? '', ownership: '', mfl_code: '', dhis2_uid: o.id, lat: '', lng: '', dhis2_code: o.code ?? '' };
  (reason ? skip : keep).push(reason ? { ...row, reason } : row);
}
const cols = ['id', 'name', 'district', 'chiefdom', 'type', 'ownership', 'mfl_code', 'dhis2_uid', 'lat', 'lng'];
const sort = (a, b) => a.district.localeCompare(b.district) || a.chiefdom.localeCompare(b.chiefdom) || a.name.localeCompare(b.name);
fs.writeFileSync(outFile, [cols.join(','), ...keep.sort(sort).map((r) => cols.map((c) => q(r[c])).join(','))].join('\n') + '\n');
const exFile = outFile.replace(/\.csv$/, '') + '-excluded.csv';
const exCols = [...cols, 'dhis2_code', 'reason'];
fs.writeFileSync(exFile, [exCols.join(','), ...skip.sort(sort).map((r) => exCols.map((c) => q(r[c])).join(','))].join('\n') + '\n');

const by = {};
for (const r of keep) { (by[r.district] ||= {})[r.type] = (by[r.district][r.type] || 0) + 1; }
console.log(`${ous.length} org units read: ${keep.length} facilities written to ${outFile}, ${skip.length} excluded (see ${exFile}).`);
for (const d of Object.keys(by).sort()) console.log(`  ${d.padEnd(20)} ${Object.values(by[d]).reduce((a, b) => a + b, 0)}  ${JSON.stringify(by[d])}`);
