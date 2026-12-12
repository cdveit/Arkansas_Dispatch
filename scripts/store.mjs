// Storage layout (all static files served by GitHub Pages):
//
//   data/index.json                      agencies, months available and counts
//   data/calls/<agency>/<YYYY-MM>.json   one array per month, one call per line:
//                                        [id, "YYYY-MM-DDTHH:MM", location, type, lat, lon, precision]
//   data/geocache/<agency>.json          location key -> [lat, lon, precision] or null
//
// Keeping a month per file lets the map load only the dates someone is looking at.

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = join(ROOT, 'data');

export async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

export async function loadMonth(agency, month) {
  const rows = await readJSON(join(DATA, 'calls', agency, month + '.json'), []);
  return rows.map(([id, dt, loc, type, lat, lon, prec]) => ({ id, dt, loc, type, lat, lon, prec }));
}

export async function saveMonth(agency, month, calls) {
  const dir = join(DATA, 'calls', agency);
  await mkdir(dir, { recursive: true });
  calls.sort((a, b) => (a.dt < b.dt ? 1 : a.dt > b.dt ? -1 : a.id < b.id ? 1 : -1));
  const rows = calls.map((c) => JSON.stringify([c.id, c.dt, c.loc, c.type, c.lat ?? null, c.lon ?? null, c.prec ?? null]));
  await writeFile(join(dir, month + '.json'), '[\n' + rows.join(',\n') + '\n]\n');
}

export async function monthsOf(agency) {
  try {
    return (await readdir(join(DATA, 'calls', agency))).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).map((f) => f.slice(0, 7)).sort();
  } catch { return []; }
}

// Merge new calls (deduplicated by id) into monthly files. Returns { added, changed }.
export async function mergeCalls(agency, calls) {
  const byMonth = new Map();
  for (const c of calls) {
    const m = c.dt.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(c);
  }
  let added = 0, changed = 0;
  for (const [m, list] of byMonth) {
    const existing = await loadMonth(agency, m);
    const byId = new Map(existing.map((c) => [c.id, c]));
    let dirty = false;
    for (const c of list) {
      const old = byId.get(c.id);
      if (!old) { byId.set(c.id, { ...c }); added++; dirty = true; }
      else if (old.loc !== c.loc || old.type !== c.type || old.dt !== c.dt || (c.lat != null && (old.lat !== c.lat || old.lon !== c.lon))) {
        Object.assign(old, c); changed++; dirty = true;
      }
    }
    if (dirty) await saveMonth(agency, m, [...byId.values()]);
  }
  return { added, changed };
}

// Apply cached coordinates to every stored call of an agency whose location is in `cache`.
export async function applyGeocache(agency, keyOf, cache) {
  for (const m of await monthsOf(agency)) {
    const calls = await loadMonth(agency, m);
    let dirty = false;
    for (const c of calls) {
      const g = cache[keyOf(c)];
      if (g === undefined) continue;
      const [lat, lon, prec] = g || [null, null, null];
      if (c.lat !== lat || c.lon !== lon || c.prec !== prec) { c.lat = lat; c.lon = lon; c.prec = prec; dirty = true; }
    }
    if (dirty) await saveMonth(agency, m, calls);
  }
}

export async function loadCache(agency) {
  return readJSON(join(DATA, 'geocache', agency + '.json'), {});
}
export async function saveCache(agency, cache) {
  await mkdir(join(DATA, 'geocache'), { recursive: true });
  const keys = Object.keys(cache).sort();
  await writeFile(join(DATA, 'geocache', agency + '.json'), '{\n' + keys.map((k) => `${JSON.stringify(k)}: ${JSON.stringify(cache[k])}`).join(',\n') + '\n}\n');
}

// Rebuild data/index.json from the files on disk.
export async function writeIndex(sources) {
  const agencies = [];
  for (const s of sources) {
    const months = {};
    let total = 0, located = 0, first = null, last = null;
    for (const m of await monthsOf(s.id)) {
      const calls = await loadMonth(s.id, m);
      months[m] = calls.length;
      total += calls.length;
      located += calls.filter((c) => c.lat != null).length;
      for (const c of calls) {
        if (!first || c.dt < first) first = c.dt;
        if (!last || c.dt > last) last = c.dt;
      }
    }
    const prev = (await readJSON(join(DATA, 'index.json'), { agencies: [] })).agencies.find((a) => a.id === s.id);
    agencies.push({
      id: s.id, name: s.name, short: s.short, kind: s.kind, region: s.region, county: s.county,
      url: s.url, note: s.note || '', center: s.center, months, total, located, first, last,
      updated: s.touched ? new Date().toISOString() : prev?.updated ?? null,
    });
  }
  await writeFile(join(DATA, 'index.json'), JSON.stringify({ updated: new Date().toISOString(), agencies }, null, 1) + '\n');
}

// Remove calls with these ids from an agency's stored months. Returns how many were removed.
export async function removeIds(agency, ids) {
  let removed = 0;
  for (const m of await monthsOf(agency)) {
    const calls = await loadMonth(agency, m);
    const keep = calls.filter((c) => !ids.has(c.id));
    if (keep.length !== calls.length) { removed += calls.length - keep.length; await saveMonth(agency, m, keep); }
  }
  return removed;
}
