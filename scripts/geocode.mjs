// Geocoding helpers for Springdale PD dispatch log locations.
// Works in Node 18+ and in a browser (uses global fetch only).
//
// Two location shapes appear in the feed:
//   "1300 Block W SUNSET AVE A"      -> block address (+ optional unit)
//   "W DON TYSON PKY/CAMBRIDGE ST"   -> intersection of two streets
//
// Block addresses go to the US Census geocoder (then Nominatim as a fallback).
// Intersections are solved locally against OpenStreetMap street geometry
// pulled once per run from Overpass.

export const BBOX = { s: 36.0, w: -94.36, n: 36.42, e: -93.95 }; // Springdale + neighbours (Fayetteville, Rogers, Bentonville)
export const CENTER = [36.1867, -94.1288];
export const UA = 'dispatch-map-ingest/1.0 (open data project)';

const SUFFIX = {
  STREET: 'ST', AVENUE: 'AVE', ROAD: 'RD', DRIVE: 'DR', LANE: 'LN', COURT: 'CT',
  CIRCLE: 'CIR', COVE: 'CV', BOULEVARD: 'BLVD', PARKWAY: 'PKY', PKWY: 'PKY',
  PLACE: 'PL', TERRACE: 'TER', TRAIL: 'TRL', HIGHWAY: 'HWY', EXPRESSWAY: 'EXPY',
  FREEWAY: 'FWY', SQUARE: 'SQ', POINT: 'PT', LOOP: 'LOOP', WAY: 'WAY', ALLEY: 'ALY',
  CROSSING: 'XING', BYPASS: 'BYP', PLAZA: 'PLZ', RUN: 'RUN', PATH: 'PATH', ROW: 'ROW',
};
const DIRS = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW' };
const SUFFIX_ABBR = new Set([...Object.values(SUFFIX), 'AV', 'CRT', 'CIRCLE']);
const DIR_ABBR = new Set(Object.values(DIRS));

// "1300 Block AQ CIR L14" -> { kind:'block', num:1300, street:'AQ CIR' }
// "A ST/B AVE"            -> { kind:'x', a:'A ST', b:'B AVE' }
export function parseLocation(raw) {
  const s = String(raw || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const m = s.match(/^(\d+) BLOCK (.+)$/);
  if (m) return { kind: 'block', num: +m[1], street: stripUnit(m[2]) };
  // Full house-number address (older Springdale logs): "1234 W SUNSET AVE"
  const h = s.match(/^(\d+)\s+([A-Z].+)$/);
  if (h && !s.includes('/')) return { kind: 'block', num: +h[1], street: stripUnit(h[2]) };
  const parts = s.split('/').map((p) => stripUnit(p.trim())).filter(Boolean);
  if (parts.length === 2) return { kind: 'x', a: parts[0], b: parts[1] };
  return { kind: 'street', street: stripUnit(s) };
}

// Drop apartment/unit tokens after the last street-type word: "NAPA VALLEY LN 201" -> "NAPA VALLEY LN"
export function stripUnit(street) {
  street = street.replace(/\s+(APT|UNIT|STE|SUITE|LOT|BLDG|#)\s*\S+$/, '').replace(/\s+#\S+$/, '');
  const t = street.split(' ');
  for (let i = t.length - 1; i > 0; i--) {
    if (SUFFIX_ABBR.has(t[i])) {
      // "HWY 264": the route number belongs to the name
      if (t[i] === 'HWY' && /^\d+[A-Z]?$/.test(t[i + 1] || '')) return t.slice(0, i + 2).join(' ');
      return t.slice(0, i + 1).join(' ');
    }
  }
  // No suffix word (e.g. "HWY 412", "I 49"): keep as is
  return street;
}

// Normalise a street name (dispatch or OSM) to a compact key.
export function streetKey(name) {
  let t = String(name).toUpperCase().replace(/[.'’]/g, '').replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  t = t.map((w) => DIRS[w] || SUFFIX[w] || w);
  return t.join('');
}
// Match keys in three tiers of looseness:
//   [0] exact ("NTHOMPSONST")
//   [1] + without leading direction ("THOMPSONST") and highway refs ("HWY412")
//   [2] + without street type ("THOMPSON")
function keyTiers(name) {
  const t = String(name).toUpperCase().replace(/[.'’]/g, '').replace(/-/g, ' ').split(/\s+/).filter(Boolean)
    .map((w) => DIRS[w] || SUFFIX[w] || w);
  const full = t.join('');
  const noDir = DIR_ABBR.has(t[0]) && t.length > 1 ? t.slice(1) : t;
  const t1 = new Set([full, noDir.join('')]);
  // Highway refs: "HWY 412", "US 412", "AR 265", "I 49" all collapse to HWY<n>
  const hw = noDir.join(' ').match(/^(?:HWY|HIGHWAY|US|AR|STATE HWY|SH|I|INTERSTATE)\s*(\d+[A-Z]?)\b/);
  if (hw) t1.add('HWY' + hw[1]);
  const t2 = new Set(t1);
  if (noDir.length > 1 && SUFFIX_ABBR.has(noDir[noDir.length - 1])) t2.add(noDir.slice(0, -1).join(''));
  return [[full], [...t1], [...t2]];
}
const keyVariants = (name) => keyTiers(name)[2];

// ---------- OpenStreetMap street index (for intersections) ----------

// Street geometry from OpenStreetMap for a box {s,w,n,e}. One download per box per run.
const roadCache = new Map();
export function loadRoads(box = BBOX, fetchImpl = fetch) {
  const k = [box.s, box.w, box.n, box.e].join(',');
  if (!roadCache.has(k)) {
    const p = fetchRoads(box, fetchImpl);
    p.catch(() => roadCache.delete(k)); // a failed download is tried again next time
    roadCache.set(k, p);
  }
  return roadCache.get(k);
}
async function fetchRoads(box, fetchImpl) {
  const { s, w, n, e } = box;
  const q = `[out:json][timeout:180];way["highway"]["highway"!~"footway|cycleway|path|steps|service|track|pedestrian|bridleway|construction|proposed"](${s},${w},${n},${e});out tags geom;`;
  const endpoints = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter'];
  let lastErr;
  for (const [i, url] of endpoints.entries()) {
    try {
      const r = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!r.ok) throw new Error('Overpass HTTP ' + r.status);
      const text = await r.text();
      if (!text.startsWith('{')) throw new Error('Overpass returned an error page: ' + text.slice(0, 200).replace(/\s+/g, ' '));
      return buildRoadIndex(JSON.parse(text).elements || []);
    } catch (err) { lastErr = err; await sleep((i + 1) * 20000); }
  }
  throw lastErr;
}

export function buildRoadIndex(ways) {
  const index = new Map(); // key -> array of [lat,lon] points (all ways with that name)
  const add = (k, pts) => { if (!index.has(k)) index.set(k, []); index.get(k).push(pts); };
  for (const wy of ways) {
    if (!wy.geometry) continue;
    const pts = wy.geometry.map((g) => [g.lat, g.lon]);
    const names = [wy.tags?.name, wy.tags?.alt_name, wy.tags?.old_name, wy.tags?.official_name,
      ...(wy.tags?.ref ? wy.tags.ref.split(';') : [])].filter(Boolean);
    const keys = new Set();
    for (const nm of names) for (const k of keyVariants(nm)) keys.add(k);
    for (const k of keys) add(k, pts);
  }
  return index;
}

function lookupStreet(index, name, tier = 0) {
  const out = [];
  for (const k of keyTiers(name)[tier]) if (index.has(k)) for (const w of index.get(k)) if (!out.includes(w)) out.push(w);
  if (!out.length && tier === 0) return lookupStreet(index, name, 1);
  return out.length ? out : null;
}

const toRad = (d) => (d * Math.PI) / 180;
function meters(a, b) {
  const x = toRad(b[1] - a[1]) * Math.cos(toRad((a[0] + b[0]) / 2));
  const y = toRad(b[0] - a[0]);
  return Math.sqrt(x * x + y * y) * 6371000;
}
// Segment intersection in a local planar approximation.
function segX(p1, p2, p3, p4) {
  const d = (p2[1] - p1[1]) * (p4[0] - p3[0]) - (p2[0] - p1[0]) * (p4[1] - p3[1]);
  if (Math.abs(d) < 1e-14) return null;
  const ua = ((p3[1] - p1[1]) * (p4[0] - p3[0]) - (p3[0] - p1[0]) * (p4[1] - p3[1])) / d;
  const ub = ((p3[1] - p1[1]) * (p2[0] - p1[0]) - (p3[0] - p1[0]) * (p2[1] - p1[1])) / d;
  if (ua < 0 || ua > 1 || ub < 0 || ub > 1) return null;
  return [p1[0] + ua * (p2[0] - p1[0]), p1[1] + ua * (p2[1] - p1[1])];
}

export function intersect(index, a, b, center = CENTER) {
  let approx = null;
  for (const tier of [0, 1, 2]) {
    const A = lookupStreet(index, a, tier), B = lookupStreet(index, b, tier);
    if (!A || !B) continue;
    const g = intersectWays(A, B, center);
    if (g && g.prec === 'intersection') return g;
    if (g && (!approx || g.d < approx.d)) approx = g;
  }
  // The streets never meet in OpenStreetMap (unfinished mapping, private drive):
  // use the point where they come closest, if that is within 1 km.
  if (approx && approx.d < 1000) return { lat: approx.lat, lon: approx.lon, prec: 'approx' };
  return null;
}

function intersectWays(A, B, CENTER) {
  const hits = [];
  for (const la of A) for (const lb of B) {
    for (let i = 0; i < la.length - 1; i++) for (let j = 0; j < lb.length - 1; j++) {
      const p = segX(la[i], la[i + 1], lb[j], lb[j + 1]);
      if (p) hits.push(p);
    }
  }
  if (hits.length) {
    // Divided roads give several near-identical hits: average the cluster nearest the first one.
    // Same street names can exist in neighbouring towns: anchor on the hit nearest Springdale.
    const anchor = hits.reduce((a, b) => (meters(b, CENTER) < meters(a, CENTER) ? b : a));
    const c = hits.filter((h) => meters(h, anchor) < 120);
    return { lat: avg(c, 0), lon: avg(c, 1), prec: 'intersection' };
  }
  // No crossing (T that stops short, mapping gaps): nearest pair of vertices within 150 m
  let best = null;
  for (const la of A) for (const pa of la) for (const lb of B) for (const pb of lb) {
    const d = meters(pa, pb);
    const score = d + meters(pa, CENTER) / 1000;
    if (!best || score < best.score) best = { d, score, p: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2] };
  }
  if (best) return { lat: best.p[0], lon: best.p[1], d: best.d, prec: best.d < 150 ? 'intersection' : 'approx' };
  return null;
}
const avg = (arr, i) => arr.reduce((s, p) => s + p[i], 0) / arr.length;

// Rough fallback: middle vertex of the named street's longest way.
export function streetMidpoint(index, name, CENTER_ = CENTER) {
  const CENTER = CENTER_;
  const L = lookupStreet(index, name);
  if (!L) return null;
  // Prefer the stretch of that street nearest Springdale, then pick its middle vertex.
  const near = (l) => Math.min(...l.map((q) => meters(q, CENTER)));
  const way = L.reduce((a, b) => (near(b) < near(a) ? b : a));
  const p = way[Math.floor(way.length / 2)];
  return { lat: p[0], lon: p[1], prec: 'street' };
}

// ---------- Address geocoders (for "N00 Block STREET") ----------

const inBox = (lat, lon) => lat >= BBOX.s && lat <= BBOX.n && lon >= BBOX.w && lon <= BBOX.e;

export async function censusGeocode(num, street, city = 'Springdale', fetchImpl = fetch) {
  const u = new URL('https://geocoding.geo.census.gov/geocoder/locations/address');
  u.search = new URLSearchParams({ street: `${num} ${street}`, city, state: 'AR', benchmark: 'Public_AR_Current', format: 'json' });
  const r = await fetchImpl(u, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('Census HTTP ' + r.status);
  const j = await r.json();
  const m = j?.result?.addressMatches?.[0];
  if (!m) return null;
  const { x, y } = m.coordinates;
  return inBox(y, x) ? { lat: y, lon: x, prec: 'block' } : null;
}

export async function nominatim(q, fetchImpl = fetch) {
  const u = new URL('https://nominatim.openstreetmap.org/search');
  const { s, w, n, e } = BBOX;
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'us', viewbox: `${w},${n},${e},${s}`, bounded: '1' });
  const r = await fetchImpl(u, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('Nominatim HTTP ' + r.status);
  const j = await r.json();
  if (!j[0]) return null;
  // A bare street match (no house number in OSM) is only street-level accurate.
  const streetOnly = j[0].category === 'highway' || j[0].addresstype === 'road';
  return { lat: +j[0].lat, lon: +j[0].lon, prec: streetOnly ? 'street' : 'block' };
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

// Geocode one raw location string. `roads` is the index from loadRoads().
// `city` defaults to Springdale; calls handed to another agency carry that city as their Type.
export async function geocode(raw, roads, city = 'Springdale', fetchImpl = fetch) {
  const p = parseLocation(raw);
  if (!p) return null;
  if (p.kind === 'x') {
    return intersect(roads, p.a, p.b) || streetMidpoint(roads, p.a) || streetMidpoint(roads, p.b);
  }
  if (p.kind === 'block') {
    // Census wants a real house number; the block start (e.g. 200) is usually valid, 1 past it nearly always is.
    for (const n of [p.num, p.num + 1, p.num + 50]) {
      try { const g = await censusGeocode(n, p.street, city, fetchImpl); if (g) return g; } catch { /* try next */ }
    }
    try {
      await sleep(1100); // Nominatim usage policy: max 1 request/second
      const g = await nominatim(`${p.num} ${p.street}, ${city}, AR`, fetchImpl);
      if (g) return g;
    } catch { /* fall through */ }
    return streetMidpoint(roads, p.street);
  }
  return streetMidpoint(roads, p.street);
}

// ---------- Batch geocoding for full street addresses ----------

// US Census batch geocoder: up to 10,000 addresses per request.
// items: [{ id, street, city, zip }] -> Map(id -> { lat, lon })
export async function censusBatch(items, fetchImpl = fetch) {
  const out = new Map();
  const csvCell = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  for (let i = 0; i < items.length; i += 9000) {
    const chunk = items.slice(i, i + 9000);
    const csv = chunk.map((x) => [x.id, x.street, x.city || '', 'AR', x.zip || ''].map(csvCell).join(',')).join('\n');
    const fd = new FormData();
    fd.append('addressFile', new Blob([csv], { type: 'text/csv' }), 'addresses.csv');
    fd.append('benchmark', 'Public_AR_Current');
    let text = null;
    for (let attempt = 1; attempt <= 3 && text == null; attempt++) {
      try {
        const r = await fetchImpl('https://geocoding.geo.census.gov/geocoder/locations/addressbatch', { method: 'POST', body: fd, headers: { 'User-Agent': UA } });
        if (!r.ok) throw new Error('Census batch HTTP ' + r.status);
        text = await r.text();
      } catch (e) {
        console.warn(`Census batch attempt ${attempt} failed: ${e.message}`);
        await sleep(attempt * 10000);
      }
    }
    if (text == null) continue;
    for (const line of text.split(/\r?\n/)) {
      const cells = parseCsvLine(line);
      if (cells.length < 6 || cells[2] !== 'Match') continue;
      const [lon, lat] = cells[5].split(',').map(Number);
      if (Number.isFinite(lat) && Number.isFinite(lon)) out.set(cells[0], { lat, lon });
    }
  }
  return out;
}

function parseCsvLine(line) {
  const cells = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

// Nominatim free-text search inside a bounding box {s,w,n,e}. Respect 1 request/second.
let lastNominatim = 0;
export async function nominatimIn(q, box, fetchImpl = fetch) {
  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  lastNominatim = Date.now();
  const u = new URL('https://nominatim.openstreetmap.org/search');
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: '1', countrycodes: 'us', viewbox: `${box.w},${box.n},${box.e},${box.s}`, bounded: '1' });
  const r = await fetchImpl(u, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error('Nominatim HTTP ' + r.status);
  const j = await r.json();
  if (!j[0]) return null;
  const streetOnly = j[0].category === 'highway' || j[0].addresstype === 'road';
  const place = ['city', 'town', 'village', 'hamlet', 'county', 'administrative'].includes(j[0].addresstype);
  return { lat: +j[0].lat, lon: +j[0].lon, prec: place ? 'city' : streetOnly ? 'street' : 'block' };
}

export const inside = (box, lat, lon) => lat >= box.s && lat <= box.n && lon >= box.w && lon <= box.e;
