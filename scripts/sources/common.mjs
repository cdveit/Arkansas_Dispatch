// Helpers shared by the source modules.
import { UA, censusBatch, nominatimIn, inside, loadRoads, intersect, streetMidpoint, stripUnit } from '../geocode.mjs';
import { readJSON, DATA } from '../store.mjs';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

// Street-geometry boxes, shared so each is downloaded once per run.
export const NWA = { s: 35.70, w: -94.56, n: 36.50, e: -93.80 };      // Washington and Benton counties
export const FAULKNER = { s: 34.95, w: -92.70, n: 35.45, e: -92.10 }; // Faulkner County

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchText(url, { tries = 3, timeout = 60000, ...opts } = {}) {
  let err;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(timeout) });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return await r.text();
    } catch (e) {
      err = e;
      if (e.cause) err = new Error(`${e.message} (${e.cause.code || e.cause.message}) for ${url}`);
      if (i < tries) await sleep(i * 5000);
    }
  }
  throw err;
}

export const decodeHtml = (s) => String(s ?? '')
  .replace(/<br\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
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
// The archive rate-limits cloud machines (HTTP 429): pause between copies and back off hard when refused.
export async function waybackRaw(ts, url) {
  let err;
  for (let i = 0; i < 5; i++) {
    await sleep(i ? 90000 * i : 15000);
    try { return await fetchText(`https://web.archive.org/web/${ts}id_/${url}`, { tries: 1, timeout: 90000 }); }
    catch (e) { err = e; if (!/429|fetch failed|aborted|timeout/i.test(e.message)) break; }
  }
  throw err;
}
// Log what an archived copy looked like when nothing could be read from it.
export function noteEmpty(ts, text) {
  console.log(`  copy ${ts}: no calls read; starts with: ${String(text).replace(/\s+/g, ' ').slice(0, 300)}`);
}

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

// Geocode street addresses and intersections.
// entries: [{ key, street, city, alt? }]  street is "123 MAIN ST" or "A ST & B AVE"
// box: {s,w,n,e}; roads: box for OpenStreetMap street geometry; center: [lat, lon] to prefer when names repeat
// Returns { key: [lat, lon, prec] | null } for every entry it could decide on.
export async function geocodeAddresses(entries, box, { cityFallback = true, roads: roadBox = null, center = null } = {}) {
  const out = {};
  if (!entries.length) return out;
  const ok = (g) => g && inside(box, g.lat, g.lon);
  const put = (k, g, prec) => { out[k] = [+g.lat.toFixed(5), +g.lon.toFixed(5), prec || g.prec]; };
  const ctr = center || [(box.s + box.n) / 2, (box.w + box.e) / 2];
  let roads = null;
  const getRoads = async () => {
    if (!roadBox) return null;
    if (roads === null) { try { roads = await loadRoads(roadBox); } catch (e) { console.warn('  street data unavailable:', e.message); roads = false; } }
    return roads || null;
  };
  const isX = (e) => / & /.test(e.street);
  // 1. Intersections, from street geometry
  let left = [];
  for (const e of entries) {
    if (!isX(e)) { left.push(e); continue; }
    const idx = await getRoads();
    const [a, b] = e.street.split(' & ').map((x) => stripUnit(x.trim()));
    const g = idx && intersect(idx, a, b, ctr);
    if (ok(g)) put(e.key, g); else left.push(e);
  }
  // 2. Census batch with the address as written, then with an alternate spelling
  const addr = left.filter((e) => !isX(e) && /^\d/.test(e.street));
  const first = await censusBatch(addr.map((e, i) => ({ id: String(i), street: e.street, city: e.city })));
  addr.forEach((e, i) => { const g = first.get(String(i)); if (ok(g)) put(e.key, g, 'block'); });
  const withAlt = addr.filter((e) => e.alt && !(e.key in out));
  if (withAlt.length) {
    const second = await censusBatch(withAlt.map((e, i) => ({ id: String(i), street: e.alt, city: e.city })));
    withAlt.forEach((e, i) => { const g = second.get(String(i)); if (ok(g)) put(e.key, g, 'block'); });
  }
  left = left.filter((e) => !(e.key in out));
  console.log(`  matched ${entries.length - left.length} of ${entries.length} by intersection or Census address`);
  // 3. OpenStreetMap search while the budget lasts, then the street itself, then the town centre
  for (const e of left) {
    if (budget.nominatim > 0) {
      budget.nominatim--;
      let g = null;
      try { g = await nominatimIn(`${(e.alt || e.street).replace(' & ', ' and ')}${e.city ? ', ' + e.city : ''}, Arkansas`, box); } catch { /* fall through */ }
      if (ok(g) && g.prec !== 'city') { put(e.key, g); continue; }
    }
    const idx = await getRoads();
    if (idx) {
      const name = isX(e) ? e.street.split(' & ')[0] : e.street.replace(/^\d+\s+/, '');
      const g = streetMidpoint(idx, stripUnit(name), ctr) || (e.alt && streetMidpoint(idx, stripUnit(e.alt.replace(/^\d+\s+/, '')), ctr));
      if (ok(g)) { put(e.key, g, 'street'); continue; }
    }
    out[e.key] = cityFallback && e.city ? await cityCentroid(e.city, box) : null;
  }
  return out;
}
