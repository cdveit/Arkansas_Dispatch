// Arkadelphia Police Department and Clark County Sheriff's Office, from The Arkadelphian's weekly
// "Dispatch Desk" column (a local newspaper's summary of police reports, July 2021 onward).
//
// This is a secondary source written as prose. Only three facts are kept from each item: the day
// (and time, when given), a short offense label, and the place. Names and the newspaper's wording
// are never stored.
import { fetchText, clean, geocodeAddresses, cityCentroid } from './common.mjs';

const API = 'https://arkadelphian.com/wp-json/wp/v2/posts';
const BOX = { s: 33.85, w: -93.45, n: 34.30, e: -92.85 }; // Clark County
const CITY_UNKNOWN = 'Arkadelphia (place not given)';
const COUNTY_UNKNOWN = 'Clark County (place not given)';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

// First match wins. Labels are generic so no reporting text is copied.
const TYPES = [
  [/911 hang ?-?up/i, '911 hangup'],
  [/welfare check/i, 'Welfare check'],
  [/\bDWI\b|driving while intoxicated/i, 'DWI'],
  [/burglar|breaking or entering|breaking and entering/i, 'Burglary'],
  [/robbery/i, 'Robbery'],
  [/shoplift/i, 'Shoplifting'],
  [/theft|stole|stolen/i, 'Theft'],
  [/fraud|forg|counterfeit|scam/i, 'Fraud'],
  [/vandal|criminal mischief|damag/i, 'Vandalism'],
  [/domestic/i, 'Domestic disturbance'],
  [/sexual|rape|indecent/i, 'Sex offense'],
  [/shot|shooting|gunfire|firearm|weapon|knife|stabb/i, 'Weapons'],
  [/battery|assault|struck|attack|punch|hit (him|her)/i, 'Assault or battery'],
  [/terroristic|threat|harass/i, 'Threats or harassment'],
  [/drug|marijuana|meth|cocaine|paraphernalia|controlled substance/i, 'Drugs'],
  [/warrant/i, 'Warrant arrest'],
  [/trespass/i, 'Trespassing'],
  [/dog|cat\b|animal|pit bull|livestock|cattle|cow|horse/i, 'Animal complaint'],
  [/crash|collision|accident|wreck/i, 'Vehicle crash'],
  [/traffic stop|speeding|license|careless|reckless|fleeing/i, 'Traffic'],
  [/missing|runaway/i, 'Missing person or runaway'],
  [/death|deceased|body/i, 'Death investigation'],
  [/overdose|medical/i, 'Medical assist'],
  [/disturb|fight|argument|disorderly|loud|noise|intoxicat/i, 'Disturbance'],
  [/suspicious/i, 'Suspicious activity'],
];
export function typeOf(text) {
  const label = text.match(/^(?:Felony incident(?: still)? under investigation|Juvenile report|Incident|Report)\s*:\s*([^,.;]{3,60})/i);
  const hay = label ? label[1] : text;
  for (const [re, t] of TYPES) if (re.test(hay)) return t;
  if (label) return label[1].trim().replace(/^\w/, (c) => c.toUpperCase());
  for (const [re, t] of TYPES) if (re.test(text)) return t;
  return 'Other incident';
}

const SUFFIX = "(?:Street|St\\.?|Road|Rd\\.?|Avenue|Ave\\.?|Drive|Dr\\.?|Lane|Ln\\.?|Boulevard|Blvd\\.?|Circle|Cir\\.?|Court|Ct\\.?|Place|Pl\\.?|Way|Trail|Parkway|Pkwy\\.?|Loop|Cove|Terrace)";
const WORD = "(?:[NSEW]\\.?\\s)?(?:\\d+(?:st|nd|rd|th)|[A-Z][\\w'.-]*)(?:\\s(?:[A-Z][\\w'.-]*|\\d+(?:st|nd|rd|th)))*";
const PLACE_WORDS = '(?:Apartments|Apts\\.?|Inn|Motel|Hotel|School|University|College|Park|Church|Store|Market|Center|Hospital|Restaurant|Station|Bank|Lodge|Plaza|Mall|Hall|Courts|Village|Manor|Estates|Dollar General|Walmart|Supercenter)';

// Pull the most specific place out of an item. Never returns a person's name: only house numbers
// with street names, street names followed by "man/woman/resident...", "N block of", highways, or
// names ending in a place word (Apartments, School, Walmart...).
export function placeOf(text) {
  let m = text.match(new RegExp(`\\b(\\d{1,5})\\s+block\\s+of\\s+(${WORD}\\s${SUFFIX})`, 'i'));
  if (m) return `${m[1]} Block ${m[2]}`;
  m = text.match(new RegExp(`\\b(\\d{1,5}\\s${WORD}\\s${SUFFIX})(?=[\\s,.;)]|$)`));
  if (m) return m[1];
  m = text.match(/\b((?:Highway|Hwy\.?|Interstate|I-)\s?\d+[A-Z]?)\b/);
  const hwy = m && m[1];
  m = text.match(new RegExp(`\\b(?:An?|The)\\s(${WORD}\\s(?:Street|Road|Avenue|Drive|Lane|Boulevard|Circle|Court|Place|Way|Trail|Loop|Cove|Terrace))\\s(?:man|woman|resident|couple|business|home|homeowner|residence|teen|juvenile|boy|girl|family|apartment|property)`));
  if (m) return m[1];
  m = text.match(new RegExp(`\\b((?:[A-Z][\\w'&.-]+\\s){0,4}${PLACE_WORDS})\\b`));
  if (m && !/^(The|A|An)\s/.test(m[1])) return m[1];
  if (m) return m[1].replace(/^(The|A|An)\s/, '');
  if (hwy) return hwy;
  return null;
}

function paragraphs(html) {
  return String(html).replace(/\s+/g, ' ')
    .split(/<\/(?:p|h\d|li|div)>|<br\s*\/?>/i)
    .map((s) => clean(s)).filter(Boolean);
}

export function parsePost(post) {
  const posted = new Date(post.date);
  const out = [];
  let agency = 'APD', day = null, time = null, n = 0;
  for (const p of paragraphs(post.content?.rendered || '')) {
    if (/^The following incidents/i.test(p)) continue;
    if (/^Arkadelphia Police Department$/i.test(p)) { agency = 'APD'; continue; }
    if (/^Clark County Sheriff/i.test(p) && p.length < 40) { agency = 'CCSO'; continue; }
    const d = p.match(/^(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),?\s+([A-Za-z]{3,5})\.?\s+(\d{1,2})$/i);
    if (d) {
      const mo = MONTHS[d[1].toLowerCase().slice(0, d[1].toLowerCase() === 'sept' ? 4 : 3)];
      if (mo) {
        let y = posted.getFullYear();
        if (mo > posted.getMonth() + 1 + 1) y--; // a December day in a January column
        day = `${y}-${pad(mo)}-${pad(d[2])}`;
        time = null;
      }
      continue;
    }
    const t = p.match(/^(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?$/i);
    if (t) {
      let h = +t[1] % 12;
      if (t[3].toLowerCase() === 'p') h += 12;
      time = `${pad(h)}:${t[2]}`;
      continue;
    }
    if (!day || p.length < 12) continue;
    n++;
    const place = placeOf(p);
    out.push({
      id: `ARK-${post.id}-${agency}-${n}`,
      dt: `${day}T${time || '12:00'}`,
      loc: place ? (agency === 'CCSO' ? `${place}, Clark County` : place) : agency === 'CCSO' ? COUNTY_UNKNOWN : CITY_UNKNOWN,
      type: `${typeOf(p)} (${agency === 'CCSO' ? 'Clark Co SO' : 'Arkadelphia PD'})`,
    });
    time = null;
  }
  return out;
}

async function page(n, perPage) {
  const u = `${API}?search=${encodeURIComponent('Dispatch Desk')}&per_page=${perPage}&page=${n}&_fields=id,date,title,content&orderby=date&order=desc`;
  const text = await fetchText(u, { timeout: 120000 });
  return JSON.parse(text).filter((p) => /^Dispatch Desk/i.test(clean(p.title?.rendered)));
}

export default {
  id: 'arkadelphia', name: 'Arkadelphia PD and Clark County Sheriff (via The Arkadelphian)', short: 'Arkadelphia / Clark Co', kind: 'Newspaper summary',
  region: 'Arkadelphia and Clark County', county: 'Clark', center: [34.12, -93.07, 13],
  url: 'https://arkadelphian.com/?s=Dispatch+Desk',
  note: "Not an official log: a weekly newspaper column summarizing selected police reports, so it is incomplete. Only the date, a general offense label and the place are kept. Many items name no place and sit at the town or county centre. Times are often not given (shown as noon).",

  async fetchLatest() {
    return (await page(1, 4)).flatMap(parsePost);
  },

  async *backfill() {
    for (let n = 1; n <= 20; n++) {
      let posts;
      try { posts = await page(n, 50); } catch (e) { if (/HTTP 400/.test(e.message)) break; console.warn('  page failed', n, e.message); continue; }
      if (!posts.length) break;
      const calls = posts.flatMap(parsePost);
      console.log(`  page ${n}: ${posts.length} columns, ${calls.length} items`);
      yield calls;
    }
  },

  keyOf: (c) => c.loc.toUpperCase(),

  async geocode(entries) {
    const out = {};
    const real = [];
    for (const { key } of entries) {
      if (key === CITY_UNKNOWN.toUpperCase()) out[key] = await cityCentroid('Arkadelphia', BOX);
      else if (key === COUNTY_UNKNOWN.toUpperCase()) out[key] = [34.05, -93.17, 'city'];
      else real.push(key);
    }
    Object.assign(out, await geocodeAddresses(real.map((key) => {
      const county = key.endsWith(', CLARK COUNTY');
      const loc = key.replace(/, CLARK COUNTY$/, '');
      return { key, street: loc.replace(/^(\d+) BLOCK /, '$1 '), city: county ? '' : 'Arkadelphia' };
    }), BOX, { roads: BOX, center: [34.12, -93.07] }));
    return out;
  },
};
