// Jacksonville (Pulaski County) Police Department calls for service.
// The city posts one PDF per half month and keeps about the last 30 days. Each PDF is read once;
// the ids of documents already read are kept in data/state/jacksonville.json.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fetchText, geocodeAddresses, usDateTime } from './common.mjs';
import { DATA } from '../store.mjs';
import { UA } from '../geocode.mjs';

const SITE = 'https://www.jacksonvillear.gov';
const PAGE = SITE + '/487/Calls-for-Service';
const BOX = { s: 34.75, w: -92.30, n: 35.00, e: -91.95 };
const STATE = join(DATA, 'state', 'jacksonville.json');
const CITIES = ['NORTH LITTLE ROCK', 'LITTLE ROCK', 'JACKSONVILLE', 'SHERWOOD', 'CABOT', 'GRAVEL RIDGE', 'BAYOU METO'];

async function readState() { try { return JSON.parse(await readFile(STATE, 'utf8')); } catch { return { read: [] }; } }
async function saveState(s) { await mkdir(join(DATA, 'state'), { recursive: true }); await writeFile(STATE, JSON.stringify(s, null, 1) + '\n'); }

// "200B FAWNWOOD DR JACKSONVILLE" -> { loc: "200 Block FAWNWOOD DR", city: "JACKSONVILLE" }
export function splitLocation(raw) {
  let s = raw.toUpperCase().replace(/\s+/g, ' ').trim();
  let city = '';
  for (const c of CITIES) if (s.endsWith(' ' + c)) { city = c; s = s.slice(0, -c.length - 1).trim(); break; }
  s = s.replace(/^(\d+)B\s+/, '$1 Block ');
  return { loc: s || 'Unknown location', city };
}

// Rows: CFS # | Create When | Location | "CallType | Disposition"
export async function parsePdf(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: true, verbosity: 0 }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    const rows = new Map();
    for (const it of tc.items) {
      if (!it.str?.trim()) continue;
      const y = Math.round(it.transform[5]);
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push([it.transform[4], it.str.trim()]);
    }
    for (const cells of rows.values()) {
      cells.sort((a, b) => a[0] - b[0]);
      const id = cells.find(([x, s]) => x < 95 && /^\d{6,12}$/.test(s))?.[1];
      const when = cells.find(([x, s]) => x >= 90 && x < 195 && /^\d{1,2}\/\d{1,2}\/\d{4}/.test(s))?.[1];
      if (!id || !when) continue;
      const loc = cells.filter(([x]) => x >= 195 && x < 440).map(([, s]) => s).join(' ');
      const right = cells.filter(([x]) => x >= 440).map(([, s]) => s).join(' | ');
      const [type, disposition] = right.split(/\s*\|\s*/);
      const dt = usDateTime(when);
      if (!dt) continue;
      out.push({ id: 'JPD-' + id, dt, ...splitLocation(loc), type: (type || 'UNKNOWN').trim(), disposition: (disposition || '').trim() });
    }
  }
  return out;
}

async function newCalls() {
  const html = await fetchText(PAGE);
  const docs = [...new Set([...html.matchAll(/href="(?:https?:\/\/www\.jacksonvillear\.gov)?\/DocumentCenter\/View\/(\d+)[^"]*"[^>]*>([^<]*Calls for Service[^<]*)</gi)].map((m) => m[1]))];
  const state = await readState();
  const out = [];
  for (const id of docs) {
    if (state.read.includes(id)) continue;
    const r = await fetch(`${SITE}/DocumentCenter/View/${id}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(120000) });
    if (!r.ok) { console.warn(`  document ${id}: HTTP ${r.status}`); continue; }
    const calls = await parsePdf(await r.arrayBuffer());
    console.log(`  document ${id}: ${calls.length} calls`);
    if (!calls.length) continue; // try again next run
    out.push(...calls);
    state.read.push(id);
  }
  state.read = state.read.slice(-40);
  await saveState(state);
  return out.map(({ disposition, city, ...c }) => ({ ...c, loc: city && city !== 'JACKSONVILLE' ? `${c.loc}, ${city}` : c.loc }));
}

export default {
  id: 'jacksonville', name: 'Jacksonville Police Department', short: 'Jacksonville PD', kind: 'City police',
  region: 'Jacksonville (Pulaski County)', county: 'Pulaski', center: [34.866, -92.11, 12],
  url: PAGE,
  note: 'Posted as a PDF twice a month, so calls appear up to two weeks late. Only the last 30 days stay online, and the department says some calls are left out on purpose.',

  fetchLatest: newCalls,

  keyOf: (c) => (c.loc && c.loc !== 'Unknown location' ? c.loc.toUpperCase() : null),

  async geocode(entries) {
    return geocodeAddresses(entries.map(({ key }) => {
      const i = key.lastIndexOf(', ');
      const [loc, city] = i > 0 ? [key.slice(0, i), key.slice(i + 2)] : [key, 'Jacksonville'];
      const x = loc.split(/\s*[\/&]\s*/);
      return { key, street: x.length === 2 ? `${x[0]} & ${x[1]}` : loc.replace(/^(\d+) BLOCK /, (m, n) => `${+n || 1} `), city: city.replace(/\b\w+/g, (w) => w[0] + w.slice(1).toLowerCase()) };
    }), BOX, { roads: BOX, center: [34.866, -92.11] });
  },
};
