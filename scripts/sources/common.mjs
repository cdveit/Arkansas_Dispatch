// Helpers shared by the source modules.
import { UA, censusBatch, nominatimIn, inside } from '../geocode.mjs';
import { readJSON, DATA } from '../store.mjs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchText(url, { tries = 3, timeout = 60000, ...opts } = {}) {
  let err;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(timeout) });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return await r.text();
    } catch (e) { err = e; if (i < tries) await sleep(i * 5000); }
  }
  throw err;
}

export const decodeHtml = (s) => String(s ?? '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&#039;|&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));

export const clean = (s) => decodeHtml(s).replace(/\s+/g, ' ').trim();
const pad = (n) => String(n).padStart(2, '0');

// "12/11/2026 8:31:00 PM" or "12/11/2026 20:31" -> "2026-12-11T20:31"
export function usDateTime(s) {
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i);
  if (!m) return null;
  let h = +m[4];
  if (m[6]) { const pm = m[6].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return `${m[3]}-${pad(m[1])}-${pad(m[2])}T${pad(h)}:${m[5]}`;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// "December 11, 2026 8:38 pm" -> "2026-12-11T20:38"
export function longDateTime(s) {
  const m = String(s).trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?)?/i);
  if (!m) return null;
  const mo = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  if (!mo) return null;
  let h = +(m[4] ?? 0);
  if (m[6]) { const pm = m[6][0].toLowerCase() === 'p'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return `${m[3]}-${pad(mo)}-${pad(m[2])}T${pad(h)}:${m[5] ?? '00'}`;
}

// Unix seconds -> local Arkansas time "YYYY-MM-DDTHH:MM"
export function unixToLocal(sec) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(sec * 1000)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// Short stable hash for sources that publish no call number.
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36).padStart(7, '0');
}

// ---------- Wayback Machine ----------
// List archived copies of a URL: [{ ts, url }]
export async function waybackCaptures(url) {
  const u = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(url)}&output=json&filter=statuscode:200&collapse=digest`;
  const rows = JSON.parse(await fetchText(u, { tries: 3, timeout: 90000 }));
  return rows.slice(1).map(([, ts, original]) => ({ ts, url: original }));
}
export const waybackRaw = (ts, url) => fetchText(`https://web.archive.org/web/${ts}id_/${url}`, { tries: 3, timeout: 90000 });

// ---------- Address geocoding ----------
// Places (city centroids) shared by all sources.
let places;
async function placeCache() { return (places ??= await readJSON(join(DATA, 'geocache', '_places.json'), {})); }
export async function savePlaces() {
  if (!places) return;
  await mkdir(join(DATA, 'geocache'), { recursive: true });
  await writeFile(join(DATA, 'geocache', '_places.json'), JSON.stringify(places, Object.keys(places).sort(), 1) + '\n');
}
export async function cityCentroid(city, box) {
  const pc = await placeCache();
  const k = city.toUpperCase();
  if (k in pc) return pc[k];
  let g = null;
  try { g = await nominatimIn(`${city}, Arkansas`, box); } catch { /* leave uncached */ return null; }
  pc[k] = g && inside(box, g.lat, g.lon) ? [+g.lat.toFixed(5), +g.lon.toFixed(5), 'city'] : null;
  return pc[k];
}

// Budget for slow one-per-second Nominatim lookups in a single run, shared across sources.
export const budget = { nominatim: +(process.env.NOMINATIM_BUDGET || 400) };

// Geocode full street addresses.
// entries: [{ key, street, city, alt? }]  box: {s,w,n,e}
// Returns { key: [lat, lon, prec] | null } for every entry it could decide on.
// Entries left out (Nominatim budget used up) are retried on the next run.
export async function geocodeAddresses(entries, box, { cityFallback = true } = {}) {
  const out = {};
  if (!entries.length) return out;
  const ok = (g) => g && inside(box, g.lat, g.lon);
  // 1. Census batch with the address as written
  let left = entries;
  const first = await censusBatch(left.map((e, i) => ({ id: String(i), street: e.street, city: e.city })));
  left = left.filter((e, i) => {
    const g = first.get(String(i));
    if (ok(g)) { out[e.key] = [+g.lat.toFixed(5), +g.lon.toFixed(5), 'block']; return false; }
    return true;
  });
  // 2. Census batch with an alternate spelling, when the source gave one
  const withAlt = left.filter((e) => e.alt);
  if (withAlt.length) {
    const second = await censusBatch(withAlt.map((e, i) => ({ id: String(i), street: e.alt, city: e.city })));
    const hit = new Set();
    withAlt.forEach((e, i) => {
      const g = second.get(String(i));
      if (ok(g)) { out[e.key] = [+g.lat.toFixed(5), +g.lon.toFixed(5), 'block']; hit.add(e.key); }
    });
    left = left.filter((e) => !hit.has(e.key));
  }
  console.log(`  Census matched ${entries.length - left.length} of ${entries.length}`);
  // 3. OpenStreetMap, then the city centre
  for (const e of left) {
    if (budget.nominatim <= 0) break;
    budget.nominatim--;
    let g = null;
    try { g = await nominatimIn(`${e.alt || e.street}${e.city ? ', ' + e.city : ''}, Arkansas`, box); } catch { continue; }
    if (ok(g) && g.prec !== 'city') { out[e.key] = [+g.lat.toFixed(5), +g.lon.toFixed(5), g.prec]; continue; }
    out[e.key] = cityFallback && e.city ? await cityCentroid(e.city, box) : null;
  }
  return out;
}
