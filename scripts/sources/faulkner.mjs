// Faulkner County Sheriff's Office calls for service (about the last 10 days).
// The page embeds the calls as a JavaScript object: const items = Object.values({...});
// It shares a dispatch center and call numbers with Conway PD, and Conway's public log repeats
// these calls, so they are kept here and removed from Conway's (see conway.after).
import { fetchText, clean, unixToLocal, geocodeAddresses, FAULKNER } from './common.mjs';
import { addrOf } from './conway.mjs';

const PAGE = 'https://www.fcso.ar.gov/calls-for-service';
const BOX = FAULKNER;
const TOWNS = ['CONWAY', 'GREENBRIER', 'VILONIA', 'MAYFLOWER', 'GUY', 'WOOSTER', 'DAMASCUS', 'ENOLA', 'HOLLAND', 'MOUNT VERNON', 'TWIN GROVES', 'TWIN GROVE', 'MENIFEE', 'NAYLOR', 'BIGELOW', 'QUITMAN', 'ROLAND', 'HAMLET', 'PRESTON'];

export function parse(html) {
  const m = html.match(/const\s+items\s*=\s*Object\.values\((\{[\s\S]*?\})\)\s*;/);
  if (!m) return [];
  let obj;
  try { obj = JSON.parse(m[1]); } catch { return []; }
  const out = [];
  for (const r of Object.values(obj)) {
    const id = String(r.call_number ?? '').trim();
    const t = +r.call_time;
    if (!id || !Number.isFinite(t) || t < 1e9) continue;
    out.push({ id, dt: unixToLocal(t), loc: clean(r.address) || 'Unknown location', type: clean(r.call_type) });
  }
  return out;
}

// "123 MAIN ST GREENBRIER" -> street + town, when the town is written at the end
function split(loc) {
  const s = loc.toUpperCase().replace(/\s+/g, ' ').replace(/,/g, ' ').trim();
  for (const t of TOWNS) if (s.endsWith(' ' + t)) return { street: addrOf(s.slice(0, -t.length - 1)), city: t.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) };
  return { street: addrOf(s), city: '' };
}

export default {
  id: 'faulkner', name: "Faulkner County Sheriff's Office", short: 'Faulkner Co SO', kind: 'County sheriff',
  region: 'Faulkner County', county: 'Faulkner', center: [35.15, -92.35, 10],
  url: PAGE,
  note: "Shares a dispatch center and call numbers with Conway PD, whose public log repeats these calls. They are shown here, under the sheriff, and left out of Conway's.",

  async fetchLatest() { return parse(await fetchText(PAGE, { timeout: 120000 })); },

  keyOf: (c) => (c.loc && c.loc !== 'Unknown location' ? c.loc.toUpperCase().replace(/\s+/g, ' ').trim() : null),

  async geocode(entries) {
    return geocodeAddresses(entries.map(({ key }) => ({ key, ...split(key) })), BOX, { roads: FAULKNER, center: [35.09, -92.44] });
  },
};
