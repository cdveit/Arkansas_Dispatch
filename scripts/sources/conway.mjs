// Conway Police Department calls for service: month to date, all rows in the page HTML.
import { fetchText, clean, longDateTime, waybackCaptures, waybackRaw, noteEmpty, geocodeAddresses, FAULKNER } from './common.mjs';

const PAGE = 'https://conwayarkansas.gov/calls-for-service/';
export const CONWAY_BOX = { s: 35.0, w: -92.55, n: 35.2, e: -92.30 };

// Columns: Call Number | Case Number | Address | Call Time | Incident Type
export function parse(html) {
  const start = html.indexOf('cwygov-call-records');
  if (start < 0) return [];
  const table = html.slice(start, html.indexOf('</table>', start));
  const out = [];
  for (const tr of table.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => clean(m[1]));
    if (cells.length < 5) continue;
    const dt = longDateTime(cells[3]);
    if (!dt || !cells[0]) continue;
    out.push({ id: cells[0], dt, loc: cells[2] || 'Unknown location', type: cells[4] });
  }
  return out;
}

export const addrOf = (loc) => {
  const s = loc.toUpperCase().replace(/\s+/g, ' ').trim();
  const x = s.split(/\s*[\/&]\s*/);
  return x.length === 2 ? `${x[0]} & ${x[1]}` : s.replace(/^(\d+) BLOCK /, '$1 ');
};

export default {
  id: 'conway', name: 'Conway Police Department', short: 'Conway PD', kind: 'City police',
  region: 'Conway (Faulkner County)', county: 'Faulkner', center: [35.09, -92.44, 12],
  url: PAGE,
  note: "The page lists the current month only; earlier months come from Wayback Machine copies where they exist. The city's log also carries Faulkner County Sheriff calls (same dispatch center and call numbers); those are shown under the sheriff instead.",
  after: ['faulkner'],

  async fetchLatest() { return parse(await fetchText(PAGE, { timeout: 120000 })); },

  async *backfill() {
    let caps = [];
    try { caps = await waybackCaptures('conwayarkansas.gov/calls-for-service/'); } catch (e) { console.warn('  CDX failed', e.message); return; }
    console.log(`  ${caps.length} archived copies`);
    for (const c of caps) {
      try { const t = await waybackRaw(c.ts, c.url); const rows = parse(t); if (!rows.length) noteEmpty(c.ts, t.slice(t.indexOf('<body'))); yield rows; } catch (e) { console.warn('  skip capture', c.ts, e.message); }
    }
  },

  keyOf: (c) => (c.loc && c.loc !== 'Unknown location' ? c.loc.toUpperCase().replace(/\s+/g, ' ').trim() : null),

  async geocode(entries) {
    return geocodeAddresses(entries.map(({ key }) => ({ key, street: addrOf(key), city: 'Conway' })), FAULKNER, { roads: FAULKNER, center: [35.09, -92.44] });
  },
};
