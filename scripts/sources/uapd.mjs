// University of Arkansas Police daily crime log (Fayetteville campus).
// The current page covers 2025 onward; one page per year reaches back to 2016.
// Locations are free text inside a short narrative, so they are pulled out with patterns
// and many fall back to the campus centre.
import { fetchText, clean, decodeHtml, longDateTime, hash } from './common.mjs';
import { loadRoads, intersect, streetMidpoint, nominatimIn, inside } from '../geocode.mjs';
import { budget, NWA } from './common.mjs';

const BASE = 'https://uapd.uark.edu/reports-and-logs/daily-crime-log/';
const CAMPUS = { s: 36.050, w: -94.195, n: 36.085, e: -94.160 };
const NEAR = { s: 36.03, w: -94.22, n: 36.11, e: -94.13 };
const CENTRE = [36.0687, -94.1748, 'campus'];
const UNKNOWN = 'University of Arkansas campus';

const PLACE = '(?:Building|Hall|Center|Centre|Stadium|Arena|Garage|Library|House|Union|Complex|Apartments|Village|Quad|Field|Park|Commons|Theatre|Theater|Plaza|Annex|Gym|Pavilion|Lab|Laboratory|Museum|Tower|Deck|Station|Court|Courts|Mall)';
const STREET = '(?:Street|Avenue|Road|Drive|Boulevard|Lane|Way|Place|Parkway|St|Ave|Rd|Dr|Blvd)';
const NAME = "[A-Z0-9][\\w'.&-]*(?:\\s+(?:of\\s+|and\\s+|&\\s+)?[A-Z0-9][\\w'.&-]*)*";

// Pull the most specific place out of a narrative. Returns a short label.
export function extractPlace(text) {
  let m = text.match(new RegExp(`\\bon\\s+(${NAME}\\s+${STREET})\\s+(?:(?:north|south|east|west)\\s+of|near|at)\\s+(${NAME}\\s+${STREET})`));
  if (m) return `${m[1]} / ${m[2]}`;
  m = text.match(new RegExp(`\\b(?:at|near)\\s+the\\s+intersection\\s+of\\s+(${NAME}\\s+${STREET})\\s+and\\s+(${NAME}\\s+${STREET})`));
  if (m) return `${m[1]} / ${m[2]}`;
  m = text.match(/\b(?:Parking\s+)?Lot\s+(\d+[A-Z]?)\b/i);
  if (m) return `Lot ${m[1]}`;
  m = text.match(new RegExp(`\\b(${NAME}\\s+${PLACE})\\b`));
  if (m) return m[1].replace(/^(?:The|A|An)\s+/, '');
  m = text.match(new RegExp(`\\b(\\d{2,5}\\s+${NAME}\\s+${STREET})\\b`));
  if (m) return m[1];
  m = text.match(new RegExp(`\\b(?:on|along)\\s+(${NAME}\\s+${STREET})\\b`));
  if (m) return m[1];
  return UNKNOWN;
}

export function parse(html) {
  const out = [];
  const seen = new Map();
  const re = /<strong>\s*(?:[A-Za-z]+day,\s*)?([A-Za-z]+\s+\d{1,2},\s*\d{4})\s+at\s+(\d{1,2}:\d{2})\s*<\/strong>([\s\S]*?)<\/p>/gi;
  for (const m of html.matchAll(re)) {
    const dt = longDateTime(`${m[1]} ${m[2]}`);
    if (!dt) continue;
    const lines = decodeHtml(m[3]).split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const head = lines[0]?.match(/^(?:Case\s*(?:No\.?|#)?\s*)?([\w-]+)\s*,\s*(.+)$/i);
    if (!head) continue;
    const narrative = lines.slice(1).filter((l) => !/^Status:/i.test(l)).join(' ');
    const type = head[2].trim();
    let id = `UA-${head[1]}`;
    const n = (seen.get(id) || 0) + 1;
    seen.set(id, n);
    if (n > 1) id += '-' + hash(type + narrative).slice(0, 4);
    out.push({ id, dt, loc: extractPlace(narrative), type });
  }
  return out;
}

let roads;
async function place(label) {
  if (label === UNKNOWN) return CENTRE;
  if (label.includes(' / ')) {
    roads ??= await loadRoads(NWA).catch(() => null);
    const [a, b] = label.split(' / ');
    const g = roads && intersect(roads, a, b, CENTRE);
    if (g && inside(NEAR, g.lat, g.lon)) return [+g.lat.toFixed(5), +g.lon.toFixed(5), g.prec];
    label = a;
  }
  if (budget.nominatim > 0) {
    budget.nominatim--;
    const q = /^Lot \d/.test(label) ? `${label}, University of Arkansas, Fayetteville` : `${label}, Fayetteville, Arkansas`;
    try {
      const g = await nominatimIn(q, NEAR);
      if (g && g.prec !== 'city') return [+g.lat.toFixed(5), +g.lon.toFixed(5), inside(CAMPUS, g.lat, g.lon) ? 'block' : g.prec];
    } catch { return undefined; }
  } else return undefined; // try again next run
  if (new RegExp(`${STREET}$`).test(label)) {
    roads ??= await loadRoads(NWA).catch(() => null);
    const g = roads && streetMidpoint(roads, label.replace(/^\d+\s+/, ''), CENTRE);
    if (g && inside(NEAR, g.lat, g.lon)) return [+g.lat.toFixed(5), +g.lon.toFixed(5), 'street'];
  }
  return CENTRE;
}

export default {
  id: 'uapd', name: 'University of Arkansas Police', short: 'UA Police', kind: 'Campus police',
  region: 'University of Arkansas, Fayetteville', county: 'Washington', center: [36.068, -94.175, 15],
  url: BASE + 'index.php',
  note: 'A crime log, not a dispatch log: it lists reported offenses. Locations are written as free text (a building, a parking lot, a street), so dots without a clear place sit at the campus centre.',

  async fetchLatest() { return parse(await fetchText(BASE + 'index.php', { timeout: 120000 })); },

  async *backfill() {
    for (let y = 2016; y <= 2024; y++) {
      try {
        const calls = parse(await fetchText(`${BASE}${y}.php`, { timeout: 120000 }));
        console.log(`  ${y}: ${calls.length} entries`);
        yield calls;
      } catch (e) { console.warn('  year failed', y, e.message); }
    }
    yield this.fetchLatest();
  },

  keyOf: (c) => c.loc.toUpperCase(),

  async geocode(entries) {
    const out = {};
    for (const { key, label } of entries) {
      const g = await place(label);
      if (g !== undefined) out[key] = g;
    }
    return out;
  },
};
