// Springdale Police Department public dispatch log.
// Live: a JSON file with about the last 24 hours, refreshed by the city in batches.
// History: copies of this file (and two older URLs) saved by the Wayback Machine.
import { fetchText, waybackCaptures, waybackRaw, hash, NWA, noteEmpty } from './common.mjs';
import { geocode, loadRoads } from '../geocode.mjs';

const FEED = 'https://ww2.springdalear.gov/kiosks/pd/dispatch_logs.txt';
const OLD_FEEDS = ['springdalear.gov/web_includes/dispatch_logs.txt', 'ww2.springdalear.gov/web_includes/dispatch_logs.txt', 'ww2.springdalear.gov/kiosks/pd/dispatch_logs.txt'];
const CITIES = new Set(['FAYETTEVILLE', 'BENTONVILLE', 'ROGERS', 'LOWELL', 'JOHNSON', 'BETHEL HEIGHTS', 'CAVE SPRINGS', 'ELM SPRINGS', 'TONTITOWN', 'SILOAM SPRINGS']);
const cityFor = (type) => {
  const t = String(type).trim().toUpperCase();
  return CITIES.has(t) ? t.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) : 'Springdale';
};
const pad = (n) => String(n).padStart(2, '0');

// Current format: [number, "12/11/2026 15:44", location, type]
// 2014-2021 format: ["12/23 03:01:15", type, full address, disposition/unit] (no year, no number)
function parseRows(rows, captureTs) {
  const out = [];
  for (const r of rows) {
    const v = r.map((x) => String(x ?? '').trim());
    let m = v[1]?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (v[0] && m) {
      out.push({ id: v[0], dt: `${m[3]}-${pad(m[1])}-${pad(m[2])}T${pad(m[4])}:${m[5]}`, loc: v[2], type: v[3] });
      continue;
    }
    m = v[0]?.match(/^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})/);
    if (m && captureTs) {
      const capY = +captureTs.slice(0, 4), capM = +captureTs.slice(4, 6);
      const year = +m[1] > capM ? capY - 1 : capY; // a December call captured in January
      const dt = `${year}-${pad(m[1])}-${pad(m[2])}T${pad(m[3])}:${m[4]}`;
      out.push({ id: 'SPD-' + dt.replace(/\D/g, '').slice(2) + '-' + hash(v.join('|')).slice(0, 5), dt, loc: v[2], type: v[1] });
    }
  }
  return out.filter((c) => c.loc);
}

export default {
  id: 'springdale', name: 'Springdale Police Department', short: 'Springdale PD', kind: 'City police',
  region: 'Springdale (Washington and Benton counties)', county: 'Washington', center: [36.19, -94.14, 12],
  url: 'https://www.springdalear.gov/o/spd/page/dispatch-logs/',
  note: 'The live log holds about 24 hours. Older days come from Wayback Machine copies, so history before Dec 2026 is patchy.',

  async fetchLatest() {
    const j = JSON.parse(await fetchText(FEED));
    return parseRows(j.demo || []);
  },

  async *backfill() {
    for (const url of OLD_FEEDS) {
      let caps = [];
      try { caps = await waybackCaptures(url); } catch (e) { console.warn('  CDX failed for', url, e.message); continue; }
      console.log(`  ${url}: ${caps.length} archived copies`);
      for (const c of caps) {
        try {
          const text = await waybackRaw(c.ts, c.url);
          let rows = [];
          try { const j = JSON.parse(text); rows = parseRows(j.demo || j.data || (Array.isArray(j) ? j : []), c.ts); } catch { /* not JSON */ }
          if (!rows.length) noteEmpty(c.ts, text);
          yield rows;
        } catch (e) { console.warn('  skip capture', c.ts, e.message); }
      }
    }
  },

  keyOf: (c) => `${c.loc.toUpperCase()}|${cityFor(c.type)}`,

  async geocode(entries) {
    const roads = await loadRoads(NWA);
    const out = {};
    for (const { key } of entries) {
      const [loc, city] = key.split('|');
      let g = null;
      try { g = await geocode(loc, roads, city); } catch (e) { console.warn('  geocode failed', loc, e.message); }
      out[key] = g ? [+g.lat.toFixed(5), +g.lon.toFixed(5), g.prec] : null;
    }
    return out;
  },
};
