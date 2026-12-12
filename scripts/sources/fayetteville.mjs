// Fayetteville Police and Fire dispatch log: JSON with coordinates, any date range.
// History reaches back to late December 2024.
import { fetchText, hash } from './common.mjs';
import { geocodeAddresses, NWA, sleep } from './common.mjs';
import { monthsOf, loadMonth } from '../store.mjs';

const API = 'https://maps.fayetteville-ar.gov/DispatchLogs/json/getIncidents.cshtml';
const BOX = { s: 35.95, w: -94.35, n: 36.20, e: -94.00 };
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

function parse(rows) {
  const out = [];
  for (const r of rows) {
    const m = String(r.DispatchTime || '').match(/^(\d{2})-(\d{2})-(\d{4})/);
    const t = String(r.DispatchTime2 || '').match(/^(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m || !t) continue;
    const dt = `${m[3]}-${m[1]}-${m[2]}T${t[1]}:${t[2]}`;
    const loc = String(r.Address || '').trim();
    const type = String(r.CallType || '').trim();
    // No call number is published: build a stable one from time (to the second), type and place.
    const id = `FAY-${m[3].slice(2)}${m[1]}${m[2]}-${t[1]}${t[2]}${t[3] || '00'}-${hash(type + '|' + loc).slice(0, 4)}`;
    const good = Number.isFinite(r.lat) && r.lat > 30 && r.lat < 40 && Number.isFinite(r.lon) && r.lon < -90 && r.lon > -100;
    out.push({ id, dt, loc: loc === '<UNKNOWN>' ? 'Unknown location' : loc, type, city: r.City || '',
      lat: good ? +(+r.lat).toFixed(5) : null, lon: good ? +(+r.lon).toFixed(5) : null, prec: good ? 'block' : null });
  }
  return out;
}

async function range(from, to) {
  return parse(JSON.parse(await fetchText(`${API}/${from}/${to}`, { timeout: 120000 })));
}

export default {
  id: 'fayetteville', name: 'Fayetteville Police and Fire', short: 'Fayetteville PD/FD', kind: 'City police and fire',
  region: 'Fayetteville (Washington County)', county: 'Washington', center: [36.07, -94.16, 12],
  url: 'https://maps.fayetteville-ar.gov/DispatchLogs/',
  note: 'Includes fire and EMS calls (types starting with FD). The city publishes map coordinates, so no geocoding is needed for most calls.',

  async fetchLatest() {
    const now = new Date();
    return range(ymd(new Date(+now - 3 * 864e5)), ymd(new Date(+now + 864e5)));
  },

  async *backfill() {
    const start = new Date(Date.UTC(2024, 11, 1));
    const have = {};
    for (const m of await monthsOf('fayetteville')) have[m] = (await loadMonth('fayetteville', m)).length;
    const thisMonth = ymd(new Date()).slice(0, 7);
    for (let d = start; d < new Date(); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
      const m = ymd(d).slice(0, 7);
      // A past month already holding thousands of calls is complete.
      if (m < thisMonth && (have[m] || 0) > 2000) { console.log(`  ${m}: already stored (${have[m]})`); continue; }
      const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      // The server answers an empty list when asked too often: wait and retry.
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          await sleep(attempt === 1 ? 5000 : 60000 * attempt);
          const calls = await range(ymd(d), ymd(end));
          console.log(`  ${m}: ${calls.length} calls${attempt > 1 ? ` (try ${attempt})` : ''}`);
          if (calls.length || m === thisMonth) { yield calls; break; }
        } catch (e) { console.warn('  month failed', m, e.message); }
      }
    }
  },

  // Only calls without coordinates need geocoding.
  keyOf: (c) => (c.lat == null && c.loc !== 'Unknown location' ? `${c.loc.toUpperCase()}|${c.city || 'FAYETTEVILLE'}` : null),

  async geocode(entries) {
    return geocodeAddresses(entries.map(({ key }) => {
      const [loc, city] = key.split('|');
      const x = loc.split(/\s*\/\s*/);
      return { key, street: x.length === 2 ? `${x[0]} & ${x[1]}` : loc.replace(/^(\d+) BLOCK /, '$1 '), city };
    }), BOX, { roads: NWA, center: [36.07, -94.16] });
  },
};
