#!/usr/bin/env node
// Build data/tracts.geojson: Census tracts for every county with an agency on the map with ACS 5-year
// demographics, taken from Esri's public Living Atlas ACS layers (which mirror
// the Census Bureau's latest ACS release and need no API key).
//
//   node scripts/demographics.mjs
//
// Re-run once a year after the December ACS release (the workflow does this monthly).

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services';
// Counties with agencies on the map: Washington (143), Benton (007), Faulkner (045), Pulaski (119), Clark (019)
const COUNTIES = (process.env.COUNTIES || '05143,05007,05045,05119,05019').split(',');
const WHERE = COUNTIES.map((c) => `GEOID LIKE '${c}%'`).join(' OR ');
const UA = 'dispatch-map-ingest/1.0 (open data project)';

// layer -> { outField: sourceField }
const SOURCES = {
  ACS_Highlights_Population_Housing_Basics_Boundaries: {
    pop: 'B01001_001E', age: 'B01002_001E', inc: 'B19049_001E', home: 'B25077_001E',
    white: 'B03002_calc_pctNHWhiteE', black: 'B03002_calc_pctBlackE', asian: 'B03002_calc_pctAsianE',
    nhpi: 'B03002_calc_pctNHOPIE', hisp: 'B03002_calc_pctHispLatE', fb: 'B05003_calc_pctFBE',
    own: 'B25003_calc_pctOwnE', kids: 'B01001_calc_pctLT18E',
  },
  ACS_Poverty_by_Age_Boundaries: { pov: 'B17020_calc_pctPovE' },
};

// The service returns at most a few dozen tracts with geometry per request: page through them.
async function query(service, fields, withGeometry) {
  const out = { features: [] };
  const seen = new Set();
  const idOf = (f) => (f.properties || f.attributes).GEOID;
  for (let offset = 0, page = 0; page < 30; page++) {
    const j = await queryPage(service, fields, withGeometry, offset);
    const got = (j.features || []).filter((f) => !seen.has(idOf(f)));
    if (!got.length) break;
    for (const f of got) seen.add(idOf(f));
    out.features.push(...got);
    offset += got.length;
  }
  return out;
}

async function queryPage(service, fields, withGeometry, offset) {
  const q = new URLSearchParams({
    resultOffset: String(offset), orderByFields: 'GEOID',
    where: WHERE,
    outFields: ['GEOID', 'NAME', ...fields].join(','), returnGeometry: String(withGeometry), outSR: '4326',
    maxAllowableOffset: '0.0002', geometryPrecision: '5', f: withGeometry ? 'geojson' : 'json', 
  });
  // Esri's service sometimes times out (HTTP 504): retry a few times with backoff.
  let err;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(`${BASE}/${service}/FeatureServer/2/query?${q}`, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`${service} HTTP ${r.status}`);
      const j = await r.json();
      if (j.error) throw new Error(`${service}: ${j.error.message}`);
      return j;
    } catch (e) {
      err = e;
      console.warn(`Attempt ${attempt} failed: ${e.message}`);
      await new Promise((res) => setTimeout(res, attempt * 15000));
    }
  }
  throw err;
}

async function main() {
  const [mainSvc, ...rest] = Object.keys(SOURCES);
  const gj = await query(mainSvc, Object.values(SOURCES[mainSvc]), true);
  const byId = new Map();
  for (const f of gj.features) {
    const p = f.properties, o = { id: p.GEOID, name: p.NAME };
    for (const [k, src] of Object.entries(SOURCES[mainSvc])) o[k] = p[src];
    f.properties = o;
    byId.set(o.id, o);
  }
  for (const svc of rest) {
    const j = await query(svc, Object.values(SOURCES[svc]), false);
    for (const f of j.features) {
      const o = byId.get(f.attributes.GEOID);
      if (o) for (const [k, src] of Object.entries(SOURCES[svc])) o[k] = f.attributes[src];
    }
  }
  for (const o of byId.values()) {
    o.rent = o.own == null ? null : +(100 - o.own).toFixed(1);
    delete o.own;
  }
  await mkdir(join(ROOT, 'data'), { recursive: true });
  const out = { type: 'FeatureCollection', source: 'US Census Bureau ACS 5-year estimates via Esri Living Atlas', updated: new Date().toISOString().slice(0, 10), features: gj.features.map((f) => ({ type: 'Feature', properties: f.properties, geometry: f.geometry })) };
  await writeFile(join(ROOT, 'data', 'tracts.geojson'), JSON.stringify(out));
  console.log(`Wrote ${out.features.length} tracts`);
}

main().catch((e) => { console.error(e); process.exit(1); });
