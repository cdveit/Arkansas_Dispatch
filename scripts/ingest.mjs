#!/usr/bin/env node
// Pull the Springdale PD dispatch feed, merge new calls into data/calls.json,
// and geocode any locations not seen before (cached in data/geocache.json).
//
//   node scripts/ingest.mjs
//
// The city's feed only holds roughly the last 24 hours, so this must run at
// least daily (the workflow runs it every 3 hours to be safe).

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { geocode, loadRoads, UA } from './geocode.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');
const FEED = process.env.FEED_URL || 'https://ww2.springdalear.gov/kiosks/pd/dispatch_logs.txt';

// Calls handed to a neighbouring agency carry that city as their Type.
const CITIES = new Set(['FAYETTEVILLE', 'BENTONVILLE', 'ROGERS', 'LOWELL', 'JOHNSON', 'BETHEL HEIGHTS', 'CAVE SPRINGS', 'ELM SPRINGS', 'TONTITOWN', 'SILOAM SPRINGS']);
const cityFor = (type) => {
  const t = type.trim().toUpperCase();
  return CITIES.has(t) ? t.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) : 'Springdale';
};

// "12/11/2026 15:44" -> "2026-12-11T15:44" (local Springdale time, kept as written)
const isoLocal = (s) => {
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}T${m[4].padStart(2, '0')}:${m[5]}` : String(s).trim();
};

async function readJSON(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

async function main() {
  await mkdir(DATA, { recursive: true });
  const callsFile = join(DATA, 'calls.json');
  const cacheFile = join(DATA, 'geocache.json');
  const calls = await readJSON(callsFile, []);
  const cache = await readJSON(cacheFile, {});

  const r = await fetch(FEED, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`Feed HTTP ${r.status}`);
  const feed = JSON.parse(await r.text());
  const rows = (feed.demo || []).map((x) => x.map((v) => String(v ?? '').trim()));
  console.log(`Feed: ${rows.length} rows`);

  const byId = new Map(calls.map((c) => [c.id, c]));
  let added = 0, updated = 0;
  for (const [id, date, loc, type] of rows) {
    if (!id) continue;
    const rec = { id, dt: isoLocal(date), loc, type };
    const old = byId.get(id);
    if (!old) { byId.set(id, rec); added++; }
    else if (old.loc !== loc || old.type !== type || old.dt !== rec.dt) { Object.assign(old, rec); updated++; }
  }

  const all = [...byId.values()];
  const keyOf = (c) => `${c.loc.toUpperCase()}|${cityFor(c.type)}`;
  const todo = [...new Set(all.filter((c) => !(keyOf(c) in cache)).map(keyOf))];
  console.log(`New calls: ${added}, changed: ${updated}, locations to geocode: ${todo.length}`);

  if (todo.length) {
    const roads = await loadRoads();
    console.log(`Road index: ${roads.size} street names`);
    for (const k of todo) {
      const [loc, city] = k.split('|');
      let g = null;
      try { g = await geocode(loc, roads, city); } catch (e) { console.warn('geocode failed', loc, e.message); }
      cache[k] = g ? [+g.lat.toFixed(5), +g.lon.toFixed(5), g.prec] : null;
      console.log(`${g ? g.prec.padEnd(12) : 'NOT FOUND   '} ${loc}`);
    }
  }

  for (const c of all) {
    const g = cache[keyOf(c)];
    c.lat = g ? g[0] : null;
    c.lon = g ? g[1] : null;
    c.prec = g ? g[2] : null;
  }
  all.sort((a, b) => (a.id < b.id ? 1 : -1));

  // One record per line keeps git diffs small.
  await writeFile(callsFile, '[\n' + all.map((c) => JSON.stringify(c)).join(',\n') + '\n]\n');
  await writeFile(cacheFile, '{\n' + Object.keys(cache).sort().map((k) => `${JSON.stringify(k)}: ${JSON.stringify(cache[k])}`).join(',\n') + '\n}\n');
  const located = all.filter((c) => c.lat != null).length;
  await writeFile(join(DATA, 'meta.json'), JSON.stringify({
    updated: new Date().toISOString(), total: all.length, located,
    first: all.at(-1)?.dt ?? null, last: all[0]?.dt ?? null, source: FEED,
  }, null, 2) + '\n');
  console.log(`Total calls: ${all.length} (${located} on the map)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
