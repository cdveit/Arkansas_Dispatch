#!/usr/bin/env node
// Pull every agency's public log, merge new calls into data/calls/<agency>/<month>.json,
// geocode locations not seen before (cached per agency), and rebuild data/index.json.
//
//   node scripts/ingest.mjs                       all sources, latest calls
//   node scripts/ingest.mjs --only fayetteville   one or more sources (comma separated)
//   node scripts/ingest.mjs --backfill            also pull history (archives, older pages)
//   node scripts/ingest.mjs --no-geocode          skip geocoding
//
// Most logs only hold the last day or few days, so this runs every 3 hours.

import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DATA, readJSON, mergeCalls, monthsOf, loadMonth, loadCache, saveCache, applyGeocache, writeIndex, removeIds } from './store.mjs';
import { savePlaces, budget } from './sources/common.mjs';
import springdale from './sources/springdale.mjs';
import fayetteville from './sources/fayetteville.mjs';
import washco from './sources/washco.mjs';
import conway from './sources/conway.mjs';
import faulkner from './sources/faulkner.mjs';
import uapd from './sources/uapd.mjs';
import jacksonville from './sources/jacksonville.mjs';
import arkadelphia from './sources/arkadelphia.mjs';

// Order matters: Conway skips (and removes) calls already stored for the Faulkner County Sheriff.
export const SOURCES = [springdale, fayetteville, washco, uapd, faulkner, conway, jacksonville, arkadelphia];

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const only = (opt('--only') || process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);
const backfill = flag('--backfill') || process.env.BACKFILL === 'true';
const doGeocode = !flag('--no-geocode');

async function idsOf(agency) {
  const ids = new Set();
  for (const m of await monthsOf(agency)) for (const c of await loadMonth(agency, m)) ids.add(c.id);
  return ids;
}

// One-time move from the single-agency layout (data/calls.json + data/geocache.json).
async function migrate() {
  const old = await readJSON(join(DATA, 'calls.json'), null);
  if (!old) return;
  const r = await mergeCalls('springdale', old.map(({ id, dt, loc, type, lat, lon, prec }) => ({ id, dt, loc, type, lat, lon, prec })));
  const cache = { ...(await readJSON(join(DATA, 'geocache.json'), {})), ...(await loadCache('springdale')) };
  await saveCache('springdale', cache);
  for (const f of ['calls.json', 'geocache.json', 'meta.json']) await rm(join(DATA, f), { force: true });
  console.log(`Migrated ${old.length} Springdale calls (${r.added} new) to the monthly layout`);
}

async function geocodeSource(s) {
  const cache = await loadCache(s.id);
  const todo = new Map();
  for (const m of await monthsOf(s.id)) {
    for (const c of await loadMonth(s.id, m)) {
      const k = s.keyOf(c);
      if (k != null && !(k in cache) && !todo.has(k)) todo.set(k, { key: k, label: c.loc });
    }
  }
  if (todo.size) {
    console.log(`  geocoding ${todo.size} new locations`);
    const got = await s.geocode([...todo.values()]);
    let found = 0;
    for (const [k, v] of Object.entries(got)) { cache[k] = v; if (v) found++; }
    console.log(`  placed ${found}, not found ${Object.keys(got).length - found}, left for next run ${todo.size - Object.keys(got).length}`);
    await saveCache(s.id, cache);
  }
  await applyGeocache(s.id, s.keyOf, cache);
}

async function main() {
  await migrate();
  const run = SOURCES.filter((s) => !only.length || only.includes(s.id));
  const summary = [];
  for (const s of run) {
    console.log(`\n== ${s.name}${backfill && s.backfill ? ' (with history)' : ''}`);
    const t0 = Date.now();
    let added = 0, changed = 0, fetched = 0, error = null;
    try {
      const skip = new Set();
      for (const a of s.after || []) for (const id of await idsOf(a)) skip.add(id);
      if (skip.size) { const n = await removeIds(s.id, skip); if (n) console.log(`  removed ${n} calls already listed under ${s.after.join(', ')}`); }
      const batches = backfill && s.backfill ? s.backfill() : null;
      const take = async (calls) => {
        calls = (await calls).filter((c) => c.dt && !skip.has(c.id));
        fetched += calls.length;
        const r = await mergeCalls(s.id, calls);
        added += r.added; changed += r.changed;
      };
      if (batches) for await (const b of batches) await take(b);
      if (!backfill || !s.backfill || s.id !== 'uapd') await take(s.fetchLatest());
      s.touched = true;
      console.log(`  fetched ${fetched}, new ${added}, changed ${changed}`);
    } catch (e) {
      error = e.message;
      console.error(`  FAILED: ${e.message}`);
    }
    if (doGeocode) {
      try { await geocodeSource(s); } catch (e) { console.error(`  geocoding failed: ${e.message}`); }
    }
    summary.push({ source: s.id, fetched, added, changed, error, seconds: Math.round((Date.now() - t0) / 1000) });
  }
  await savePlaces();
  await writeIndex(SOURCES);
  console.log('\nSummary');
  console.table(summary);
  console.log(`Nominatim lookups left in budget: ${budget.nominatim}`);
  if (summary.length && summary.every((r) => r.error)) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
