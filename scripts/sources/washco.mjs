// Washington County Sheriff's Office calls for service (about the last 3 days).
// History: copies of the page saved by the Wayback Machine (Nov 2024 onward, patchy).
import { fetchText, clean, usDateTime, waybackCaptures, waybackRaw, noteEmpty, geocodeAddresses, NWA } from './common.mjs';

const PAGE = 'https://www.washcosoar.gov/res/CallsForServiceList.aspx';
const BOX = { s: 35.70, w: -94.56, n: 36.30, e: -93.80 };

// Rows of the results table: Date | Call Number | Case Number | Call Type | Location | City
export function parse(html) {
  const start = html.indexOf('gvResults');
  if (start < 0) return [];
  const table = html.slice(start, html.indexOf('</table>', start) + 8);
  const out = [];
  for (const tr of table.split(/<tr[\s>]/i).slice(1)) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => clean(m[1]));
    if (cells.length < 6) continue;
    const dt = usDateTime(cells[0]);
    if (!dt || !cells[1]) continue;
    out.push({ id: 'WCSO-' + cells[1], dt, loc: (cells[4] || 'Unknown location') + (cells[5] ? ', ' + cells[5] : ''), type: cells[3] });
  }
  return out;
}

// "20643 JUSTIN WC 1073" -> street "20643 JUSTIN RD", alt "20643 COUNTY ROAD 1073"
// "53 N I49" (mile marker) and " W DON TYSON PKWY" (no number) fall through to OpenStreetMap.
function addr(loc) {
  const s = loc.toUpperCase().replace(/\s+/g, ' ').trim();
  const wc = s.match(/^(\d+)?\s*(.*?)\s*\bWC\s*(\d+)$/);
  if (wc) {
    const n = wc[1] ? wc[1] + ' ' : '';
    return { street: wc[2] ? `${n}${wc[2]}` : `${n}COUNTY ROAD ${wc[3]}`, alt: `${n}COUNTY ROAD ${wc[3]}` };
  }
  const x = s.split('/');
  if (x.length === 2) return { street: `${x[0].trim()} & ${x[1].trim()}` };
  return { street: s };
}

const title = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export default {
  id: 'washco', name: "Washington County Sheriff's Office", short: 'Washington Co SO', kind: 'County sheriff',
  region: 'Washington County (rural areas and small towns)', county: 'Washington', center: [36.0, -94.2, 10],
  url: PAGE,
  note: 'Rural locations are often county road numbers (WC 1073) or highway mile markers, so many dots are placed at the road or town rather than the exact spot.',

  async fetchLatest() { return parse(await fetchText(PAGE)); },

  async *backfill() {
    let caps = [];
    try { caps = await waybackCaptures('washcosoar.gov/res/CallsForServiceList.aspx'); } catch (e) { console.warn('  CDX failed', e.message); return; }
    console.log(`  ${caps.length} archived copies`);
    for (const c of caps) {
      try { const t = await waybackRaw(c.ts, c.url); const rows = parse(t); if (!rows.length) noteEmpty(c.ts, t.slice(t.indexOf('<body'))); yield rows; } catch (e) { console.warn('  skip capture', c.ts, e.message); }
    }
  },

  keyOf: (c) => (c.loc && !/^Unknown location|OUT OF COUNTY/i.test(c.loc) ? c.loc.toUpperCase().replace(/\s+/g, ' ').trim() : null),

  async geocode(entries) {
    return geocodeAddresses(entries.map(({ key }) => {
      const i = key.lastIndexOf(', ');
      const [loc, city] = i > 0 ? [key.slice(0, i), key.slice(i + 2)] : [key, ''];
      return { key, ...addr(loc), city: city ? title(city) : '' };
    }), BOX, { roads: NWA, center: [36.06, -94.16] });
  },
};
