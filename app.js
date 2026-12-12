{
// ---------- categories ----------
// Dispatch types are free text; group them so the map can be colored by a handful of hues.
const CATS = [
  { id: 'traffic', name: 'Traffic', v: '--c1', re: /traffic|dwi|dui|vehicle|tow|accident|parking|speed|crash|motorist|reckless/i },
  { id: 'disturb', name: 'Disturbance & violence', v: '--c2', re: /disturb|disorder|domestic|fight|assault|harass|noise|fired|shots|firework|weapon|threat|battery|stabb|shoot|robbery|kidnap|rape|sex/i },
  { id: 'crime', name: 'Property, drugs & warrants', v: '--c3', re: /theft|burglar|trespass|graffiti|vandal|drug|narc|warrant|case filed|fraud|forgery|shoplift|stolen|mischief|arson|breaking/i },
  { id: 'welfare', name: 'Welfare & assistance', v: '--c4', re: /welfare|assist|missing|escort|check|mental|suicid|juvenile|runaway|lost|found|medical|overdose|death/i },
  { id: 'alarm', name: '911 hangups, alarms & unknown', v: '--c5', re: /hang ?up|log911|911|alarm|unknown/i },
  { id: 'animal', name: 'Animal control', v: '--c6', re: /^ac\b|animal|dog|cat\b|livestock/i },
  { id: 'agency', name: 'Handed to another agency', v: '--c7', re: /^(fayetteville|bentonville|rogers|lowell|johnson|bethel heights|cave springs|elm springs|tontitown|siloam springs)$/i },
  { id: 'admin', name: 'Fire, EMS, admin & other', v: '--c8', re: /./ },
];
// Fire and EMS calls (Fayetteville's log includes them) go to the last group, before any other rule can claim them.
const FIRE = /^(fd|ems|fire)\b|\bfire\b|smoke|gas (leak|odor)|lift assist|ambulance/i;
const catOf = (type) => (FIRE.test(type) ? CATS[CATS.length - 1] : CATS.find((c) => c.re.test(type.trim())) || CATS[CATS.length - 1]);

const PRECS = { block: 'Block address', intersection: 'Intersection', approx: 'Near intersection', street: 'Street only', city: 'Town centre only', campus: 'Campus centre only' };
const DOWS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Census tract layers. ramp: brown sequential, light -> dark (kept clear of the category hues).
const RAMP = ['#f3e7d9', '#e2c6a4', '#c99a6b', '#a06a3c', '#6b3f1d'];
const DEMO = [
  { k: '', name: 'None' },
  { k: 'hisp', name: 'Hispanic or Latino (%)', pct: true },
  { k: 'white', name: 'White, not Hispanic (%)', pct: true },
  { k: 'black', name: 'Black (%)', pct: true },
  { k: 'asian', name: 'Asian (%)', pct: true },
  { k: 'nhpi', name: 'Pacific Islander (%)', pct: true },
  { k: 'fb', name: 'Born outside the US (%)', pct: true },
  { k: 'inc', name: 'Median household income', money: true },
  { k: 'pov', name: 'Below poverty line (%)', pct: true },
  { k: 'rent', name: 'Renter households (%)', pct: true },
  { k: 'kids', name: 'Under 18 (%)', pct: true },
  { k: 'age', name: 'Median age' },
  { k: 'dens', name: 'People per square mile' },
];

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Resolve a CSS color variable (which may use light-dark()) to a concrete rgb() string for canvas drawing.
let probe;
const css = (v) => {
  if (!probe) { probe = document.createElement('i'); probe.style.display = 'none'; document.body.appendChild(probe); }
  probe.style.color = `var(${v})`;
  return getComputedStyle(probe).color;
};
const fmtN = (n) => n.toLocaleString('en-US');
const fmtDT = (dt) => {
  const d = new Date(dt);
  return isNaN(d) ? dt : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const fmtVal = (d, v) => (v == null || v < 0 ? 'n/a' : d.money ? '$' + fmtN(Math.round(v)) : d.pct ? v.toFixed(1) + '%' : fmtN(Math.round(v * 10) / 10));
const store = {
  get(k, f) { try { const v = localStorage.getItem('sdm:' + k); return v == null ? f : JSON.parse(v); } catch { return f; } },
  set(k, v) { try { localStorage.setItem('sdm:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- state ----------
const S = {
  mode: store.get('mode', 'dots'), from: '', to: '', hours: [0, 23], dows: new Set(),
  cats: new Set(CATS.map((c) => c.id)), types: new Set(), precs: new Set(Object.keys(PRECS)),
  demo: store.get('demo', ''), op: store.get('op', 55), typeFind: '', agencies: null,
};
let calls = [], tracts = null, meta = {}, map, layers = {}, colors = {}, view = [];
let AG = [], agById = {}; // agencies from data/index.json
const loadedMonths = new Set();

function readColors() {
  for (const c of CATS) colors[c.id] = css(c.v) || '#888';
  colors.ink = css('--ink'); colors.bg = css('--bg'); colors.claret = css('--claret'); colors.map = css('--map');
}

// ---------- data ----------
const getJSON = (u, cache = 'default') => fetch(u, { cache }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
async function load() {
  const [idx, t] = await Promise.all([getJSON('data/index.json', 'no-cache'), getJSON('data/tracts.geojson')]);
  return { index: idx || { agencies: [] }, tracts: t };
}

// Each agency's calls are stored one file per month. Load only the months a date range needs.
const monthKey = (d) => d.slice(0, 7);
async function ensureMonths(from, to) {
  const jobs = [];
  for (const a of AG) {
    for (const m of Object.keys(a.months || {})) {
      if ((from && m < monthKey(from)) || (to && m > monthKey(to))) continue;
      const k = a.id + '/' + m;
      if (loadedMonths.has(k)) continue;
      loadedMonths.add(k);
      jobs.push(getJSON(`data/calls/${a.id}/${m}.json?u=${encodeURIComponent(a.updated || '')}`).then((rows) => addRows(a, rows || [])));
    }
  }
  if (!jobs.length) return;
  $('#loading').hidden = false;
  await Promise.all(jobs);
  $('#loading').hidden = true;
  calls.sort((x, y) => y.t - x.t);
}
function addRows(a, rows) {
  for (const [id, dt, loc, type, lat, lon, prec] of rows) {
    const d = new Date(dt);
    calls.push({ id, dt, loc, type, lat, lon, prec, ag: a.id, cat: catOf(type), t: +d, day: dt.slice(0, 10), hour: d.getHours(), dow: d.getDay(),
      hay: `${id} ${loc} ${type} ${a.short}`.toLowerCase() });
  }
}

function prep(d) {
  AG = d.index.agencies.filter((a) => a.total > 0);
  agById = Object.fromEntries(AG.map((a) => [a.id, a]));
  S.agencies = new Set(store.get('agencies', AG.map((a) => a.id)).filter((id) => agById[id]));
  if (!S.agencies.size) S.agencies = new Set(AG.map((a) => a.id));
  meta = { updated: d.index.updated, last: AG.reduce((m, a) => (a.last && a.last > m ? a.last : m), '') };
  tracts = d.tracts;
  if (tracts) for (const f of tracts.features) {
    const p = f.properties, sqmi = areaSqMi(f.geometry);
    p.dens = sqmi > 0 && p.pop != null ? p.pop / sqmi : null;
  }
}

function areaSqMi(g) {
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  let a = 0;
  for (const poly of polys) poly.forEach((ring, i) => {
    let s = 0;
    for (let j = 0; j < ring.length - 1; j++) {
      const [x1, y1] = ring[j], [x2, y2] = ring[j + 1];
      s += (x2 - x1) * Math.PI / 180 * (2 + Math.sin(y1 * Math.PI / 180) + Math.sin(y2 * Math.PI / 180));
    }
    a += (i ? -1 : 1) * Math.abs(s * 6378137 * 6378137 / 2);
  });
  return a / 2589988.11;
}

// ---------- filtering ----------
function filtered(ignore = '') {
  const q = S.q?.trim().toLowerCase();
  return calls.filter((c) =>
    (ignore === 'agency' || S.agencies.has(c.ag)) &&
    (ignore === 'cat' || S.cats.has(c.cat.id)) &&
    (ignore === 'type' || !S.types.size || S.types.has(c.type)) &&
    (!S.from || c.day >= S.from) && (!S.to || c.day <= S.to) &&
    (ignore === 'hour' || inHours(c.hour)) &&
    (ignore === 'dow' || !S.dows.size || S.dows.has(c.dow)) &&
    (ignore === 'prec' || S.precs.has(c.prec || 'street')) &&
    (!q || c.hay.includes(q)));
}
const inHours = (h) => {
  const [a, b] = S.hours;
  return a <= b ? h >= a && h <= b : h >= a || h <= b;
};

// ---------- map ----------
function initMap(d) {
  map = L.map('map', { zoomControl: true, preferCanvas: true, fadeAnimation: false, minZoom: 7, maxZoom: 18 }).setView([36.12, -94.15], 11);
  map.createPane('tracts'); map.getPane('tracts').style.zIndex = 350;
  map.createPane('roads'); map.getPane('roads').style.zIndex = 380; map.getPane('roads').style.pointerEvents = 'none';
  const dark = matchMedia('(prefers-color-scheme: dark)').matches && document.documentElement.dataset.theme !== 'light' || document.documentElement.dataset.theme === 'dark';
  if (d.roads) drawRoads(d.roads);
  else {
    // Basemaps that need no API key. The layer control (top right) switches between them.
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
    const esriAttr = 'Tiles &copy; <a href="https://www.esri.com">Esri</a>';
    const canvas = (v) => L.layerGroup([
      L.tileLayer(esri + `Canvas/World_${v}_Gray_Base/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 16, attribution: esriAttr + ', HERE, Garmin, OpenStreetMap contributors' }),
      L.tileLayer(esri + `Canvas/World_${v}_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: 16 }),
    ]);
    const base = {
      'Light': canvas('Light'),
      'Dark': canvas('Dark'),
      'Streets': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }),
      'Satellite': L.tileLayer(esri + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: esriAttr + ', Maxar, Earthstar Geographics' }),
    };
    const pick = store.get('base', dark ? 'Dark' : 'Streets');
    (base[pick] || base.Light).addTo(map);
    L.control.layers(base, null, { position: 'topright' }).addTo(map);
    map.on('baselayerchange', (e) => store.set('base', e.name));
  }
  layers.renderer = L.canvas({ padding: 0.3, tolerance: 6 });
  layers.points = L.layerGroup().addTo(map);
  if (tracts) {
    layers.tracts = L.geoJSON(tracts, { pane: 'tracts', style: tractStyle, onEachFeature: (f, l) => l.bindTooltip(() => tractTip(f.properties), { sticky: true, className: 'tip' }) });
  }
  map.on('zoomend', () => { if (S.mode !== 'dots') render(); });
}

// Simplified street basemap for hosts that cannot load map tiles.
function drawRoads(roads) {
  const decode = (s) => {
    let x = 0, y = 0;
    return s.split(' ').map((p) => { const [dx, dy] = p.split(',').map(Number); x += dx; y += dy; return [y / 1e4, x / 1e4]; });
  };
  const ink = css('--muted');
  const w = [3, 2, 1];
  const named = [];
  for (const [k, v] of Object.entries(roads)) {
    const [cls, name] = k.split('~');
    for (const s of v.split('|')) {
      const ll = decode(s);
      L.polyline(ll, { pane: 'roads', color: ink, weight: w[+cls], opacity: cls === '2' ? 0.25 : 0.4, interactive: false }).addTo(map);
      if (cls !== '2' && name && ll.length > 6) named.push([name, ll[Math.floor(ll.length / 2)]]);
    }
  }
  const seen = new Set();
  for (const [name, at] of named) {
    if (seen.has(name)) continue; seen.add(name);
    L.marker(at, { pane: 'roads', interactive: false, icon: L.divIcon({ className: 'roadlbl', html: `<span>${esc(name)}</span>`, iconSize: null }) }).addTo(map);
  }
  map.attributionControl.addAttribution('Streets &copy; OpenStreetMap contributors');
}

function groupByPlace(list) {
  const g = new Map();
  for (const c of list) {
    if (c.lat == null) continue;
    const k = c.lat.toFixed(5) + ',' + c.lon.toFixed(5);
    if (!g.has(k)) g.set(k, { lat: c.lat, lon: c.lon, calls: [] });
    g.get(k).calls.push(c);
  }
  for (const p of g.values()) {
    p.calls.sort((a, b) => b.t - a.t);
    const n = {};
    for (const c of p.calls) n[c.cat.id] = (n[c.cat.id] || 0) + 1;
    p.cat = CATS.find((c) => c.id === Object.entries(n).sort((a, b) => b[1] - a[1])[0][0]);
  }
  return [...g.values()];
}

function render() {
  view = filtered();
  layers.points.clearLayers();
  if (layers.heat) { map.removeLayer(layers.heat); layers.heat = null; }
  const places = groupByPlace(view);
  if (S.mode === 'heat') {
    const pts = view.filter((c) => c.lat != null).map((c) => [c.lat, c.lon, 1]);
    layers.heat = L.heatLayer(pts, {
      radius: 22, blur: 18, minOpacity: 0.25, maxZoom: 15,
      gradient: { 0.2: '#fde7a8', 0.45: '#f5a35c', 0.7: '#e0533d', 0.9: '#99113d', 1: '#4d0620' },
    }).addTo(map);
    // invisible hover targets so tooltips still work over the heat
    for (const p of places) addPlace(p, { radius: 7, opacity: 0, fillOpacity: 0 });
  } else if (S.mode === 'hot') {
    const max = Math.max(1, ...places.map((p) => p.calls.length));
    places.sort((a, b) => a.calls.length - b.calls.length);
    for (const p of places) {
      const t = p.calls.length / max;
      addPlace(p, { radius: 5 + Math.sqrt(p.calls.length) * 5, color: colors.bg, weight: 1.5, fillColor: hotColor(t), fillOpacity: 0.8 });
    }
  } else {
    places.sort((a, b) => a.calls.length - b.calls.length);
    for (const p of places) {
      addPlace(p, { radius: 5 + Math.min(10, Math.sqrt(p.calls.length - 1) * 3), color: colors.bg, weight: 2, fillColor: colors[p.cat.id], fillOpacity: 0.9 });
    }
  }
  renderLegend();
  renderSide();
}

function hotColor(t) {
  const stops = ['#fde7a8', '#f5a35c', '#e0533d', '#99113d', '#4d0620'];
  return stops[Math.min(stops.length - 1, Math.floor(t * stops.length))];
}

function addPlace(p, style) {
  const m = L.circleMarker([p.lat, p.lon], { renderer: layers.renderer, ...style });
  m.bindTooltip(() => placeTip(p), { className: 'tip', direction: 'top', offset: [0, -6], opacity: 1 });
  m.bindPopup(() => placePopup(p), { maxWidth: 320 });
  m.place = p;
  layers.points.addLayer(m);
}

function callLine(c) {
  return `<div class="t"><i style="background:${colors[c.cat.id]}"></i>${esc(c.type)}</div>
    <div><span class="k">Number</span> <b>${esc(c.id)}</b></div>
    <div><span class="k">Date</span> ${esc(fmtDT(c.dt))}</div>
    <div><span class="k">Agency</span> ${esc(agById[c.ag]?.short || c.ag)}</div>`;
}
function placeTip(p) {
  const c = p.calls[0];
  const more = p.calls.length - 1;
  return `${callLine(c)}<div><span class="k">Where</span> ${esc(c.loc)}</div>` +
    (more ? `<div style="margin-top:4px;color:var(--muted)">+ ${more} more call${more > 1 ? 's' : ''} here. Click to list.</div>` : '');
}
function placePopup(p) {
  const c = p.calls[0];
  return `<div class="pop"><h3>${esc(c.loc)}</h3>
    <div>${p.calls.length} call${p.calls.length > 1 ? 's' : ''} with current filters${c.prec ? ` · located by ${esc((PRECS[c.prec] || c.prec).toLowerCase())}` : ''}</div>
    <ul>${p.calls.map((x) => `<li><span>${esc(fmtDT(x.dt))}</span><span><b>${esc(x.type)}</b> · ${esc(x.id)} · ${esc(agById[x.ag]?.short || '')}</span></li>`).join('')}</ul></div>`;
}

// ---------- demographics ----------
let breaks = [];
function computeBreaks() {
  const d = DEMO.find((x) => x.k === S.demo);
  if (!d || !d.k || !tracts) return (breaks = []);
  const vals = tracts.features.map((f) => f.properties[d.k]).filter((v) => v != null && v >= 0).sort((a, b) => a - b);
  breaks = [1, 2, 3, 4].map((i) => vals[Math.floor((i / 5) * (vals.length - 1))]);
  breaks.min = vals[0]; breaks.max = vals.at(-1);
}
function tractStyle(f) {
  const v = f.properties[S.demo];
  const has = v != null && v >= 0;
  const idx = has ? breaks.filter((b) => v > b).length : -1;
  return { color: colors.map || '#fff', weight: 1, opacity: 0.9, fillColor: has ? RAMP[idx] : 'transparent', fillOpacity: has ? S.op / 100 : 0 };
}
function tractTip(p) {
  const d = DEMO.find((x) => x.k === S.demo) || DEMO[1];
  const rows = [d, ...DEMO.filter((x) => x.k && x.k !== d.k && ['hisp', 'white', 'inc', 'pov'].includes(x.k))];
  return `<b>${esc(p.name)}</b><div class="k" style="margin-bottom:4px">Population ${p.pop != null ? fmtN(p.pop) : 'n/a'}</div>` +
    rows.map((x) => `<div><span class="k">${esc(x.name)}</span> <b>${esc(fmtVal(x, p[x.k]))}</b></div>`).join('');
}
function renderDemo() {
  computeBreaks();
  const d = DEMO.find((x) => x.k === S.demo);
  if (!layers.tracts) return;
  if (d && d.k) { layers.tracts.setStyle(tractStyle); if (!map.hasLayer(layers.tracts)) layers.tracts.addTo(map); }
  else if (map.hasLayer(layers.tracts)) map.removeLayer(layers.tracts);
  $('#opWrap').hidden = !(d && d.k);
  $('#demoLegend').innerHTML = d && d.k && breaks.length
    ? `<div class="ramp">${RAMP.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
       <div class="ticks"><span>${esc(fmtVal(d, breaks.min))}</span>${breaks.map((b) => `<span>${esc(fmtVal(d, b))}</span>`).join('')}<span>${esc(fmtVal(d, breaks.max))}</span></div>
       <div class="muted" style="margin-top:4px">Each color holds a fifth of the tracts. Hover a tract for details.</div>`
    : '';
}

// ---------- side panel ----------
function renderLegend() {
  const el = $('#legend');
  if (S.mode === 'heat') {
    el.innerHTML = `<b>Call density</b><span>Fewer</span><div class="heat" style="background:linear-gradient(90deg,#fde7a8,#f5a35c,#e0533d,#99113d,#4d0620)"></div><span>More</span>`;
  } else if (S.mode === 'hot') {
    el.innerHTML = `<b>Calls at one spot</b><div class="heat" style="background:linear-gradient(90deg,#fde7a8,#f5a35c,#e0533d,#99113d,#4d0620)"></div><span>Bigger, darker circles had more calls</span>`;
  } else {
    const present = new Set(view.map((c) => c.cat.id));
    el.innerHTML = CATS.filter((c) => present.has(c.id)).map((c) => `<span><i style="background:${colors[c.id]}"></i>${esc(c.name)}</span>`).join('') || '<span>No calls match</span>';
  }
}

function renderSide() {
  const located = view.filter((c) => c.lat != null).length;
  const traffic = view.filter((c) => c.cat.id === 'traffic').length;
  $('#headline').innerHTML = view.length
    ? `<b>${fmtN(view.length)}</b> calls shown${view.length !== located ? ` (${fmtN(located)} mapped)` : ''}. ${Math.round((traffic / view.length) * 100)}% were traffic calls.`
    : 'No calls match these filters.';

  // agencies (counts ignore the agency filter itself)
  const forAg = filtered('agency');
  $('#agencies').innerHTML = AG.map((a) => {
    const n = forAg.filter((x) => x.ag === a.id).length;
    return `<label class="cat"><input type="checkbox" data-ag="${a.id}" ${S.agencies.has(a.id) ? 'checked' : ''}><span>${esc(a.short)}<small class="muted"> ${esc(a.kind || '')}</small></span><span class="n">${fmtN(n)}<button class="zoom" data-zoom="${a.id}" title="Zoom to ${esc(a.short)}" aria-label="Zoom to ${esc(a.short)}">⌖</button></span></label>`;
  }).join('');

  // categories (counts ignore the category filter itself)
  const forCats = filtered('cat');
  $('#cats').innerHTML = CATS.map((c) => {
    const n = forCats.filter((x) => x.cat.id === c.id).length;
    return `<label class="cat"><input type="checkbox" data-cat="${c.id}" ${S.cats.has(c.id) ? 'checked' : ''}><span><i class="sw" style="background:${colors[c.id]}"></i>${esc(c.name)}</span><span class="n">${fmtN(n)}</span></label>`;
  }).join('');

  // types
  const forTypes = filtered('type');
  const tc = {};
  for (const c of forTypes) tc[c.type] = (tc[c.type] || 0) + 1;
  for (const t of S.types) tc[t] ??= 0;
  const f = S.typeFind.toLowerCase();
  $('#types').innerHTML = Object.entries(tc).filter(([t]) => !f || t.toLowerCase().includes(f)).sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `<button data-type="${esc(t)}" aria-pressed="${S.types.has(t)}"><i style="background:${colors[catOf(t).id]}"></i>${esc(t)} <span>${n}</span></button>`).join('') || '<span class="muted">No types</span>';

  // hours histogram
  const forHours = filtered('hour');
  const hc = Array(24).fill(0);
  for (const c of forHours) hc[c.hour]++;
  const hm = Math.max(1, ...hc);
  $('#hours').innerHTML = hc.map((n, h) => `<div data-h="${h}" class="${inHours(h) ? 'on' : ''}" style="height:${Math.max(3, (n / hm) * 100)}%" title="${h}:00 – ${fmtN(n)} calls"></div>`).join('');
  const [a, b] = S.hours;
  $('#hourLbl').textContent = a === 0 && b === 23 ? 'All hours' : `${hr(a)} to ${hr(b + 1)}`;

  // day of week
  const forDow = filtered('dow');
  $('#dows').innerHTML = DOWS.map((d, i) => `<button data-dow="${i}" aria-pressed="${S.dows.has(i)}">${d} <span class="muted">${forDow.filter((c) => c.dow === i).length}</span></button>`).join('');

  // precision
  const forPrec = filtered('prec');
  $('#precs').innerHTML = Object.entries(PRECS).map(([k, name]) => {
    const n = forPrec.filter((c) => (c.prec || 'street') === k).length;
    return n || !S.precs.has(k) ? `<button data-prec="${k}" aria-pressed="${S.precs.has(k)}">${name} <span class="muted">${n}</span></button>` : '';
  }).join('');

  // top types
  const tv = {};
  for (const c of view) tv[c.type] = (tv[c.type] || 0) + 1;
  const top = Object.entries(tv).sort((x, y) => y[1] - x[1]).slice(0, 8);
  const tm = top[0]?.[1] || 1;
  $('#top').innerHTML = top.map(([t, n]) => `<div class="bar" data-type="${esc(t)}"><span>${esc(t)}</span><b>${fmtN(n)}</b><div class="track"><i style="width:${(n / tm) * 100}%;background:${colors[catOf(t).id]}"></i></div></div>`).join('') || '<span class="muted">Nothing to show</span>';

  $('#dateLbl').textContent = S.from || S.to ? `${S.from || 'start'} to ${S.to || 'latest'}` : 'All dates';
}
const hr = (h) => { h %= 24; return h === 0 ? '12 am' : h < 12 ? `${h} am` : h === 12 ? '12 pm' : `${h - 12} pm`; };

// ---------- search ----------
let hits = [], hitIdx = -1;
function runSearch() {
  const q = $('#q').value.trim().toLowerCase();
  S.q = q;
  const ul = $('#results');
  if (!q) { ul.hidden = true; render(); return; }
  const seen = new Set();
  hits = [];
  for (const c of calls) {
    if (!c.hay.includes(q)) continue;
    const key = c.id.toLowerCase().includes(q) ? c.id : c.loc;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push(c);
    if (hits.length >= 12) break;
  }
  hitIdx = -1;
  ul.innerHTML = hits.map((c, i) => `<li role="option" data-i="${i}" aria-selected="false">${esc(c.id.toLowerCase().includes(q) ? c.id + ' · ' + c.type : c.loc)}<small>${esc(c.id.toLowerCase().includes(q) ? c.loc : `${c.type} · ${fmtDT(c.dt)}`)}</small></li>`).join('') || '<li aria-disabled="true">No matches</li>';
  ul.hidden = false;
  render();
}
function pick(i) {
  const c = hits[i];
  if (!c) return;
  $('#results').hidden = true;
  if (c.lat == null) return;
  map.flyTo([c.lat, c.lon], Math.max(map.getZoom(), 16), { duration: 0.6 });
  map.once('moveend', () => {
    layers.points.eachLayer((m) => { if (m.place && m.place.calls.includes(c)) m.openPopup(); });
  });
}

// ---------- events ----------
function bind() {
  document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    S.mode = b.dataset.mode; store.set('mode', S.mode);
    document.querySelectorAll('[data-mode]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    render();
  }));
  document.querySelectorAll('[data-mode]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.mode === S.mode));

  $('#presets').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const days = +b.dataset.days;
    document.querySelectorAll('#presets button').forEach((x) => x.setAttribute('aria-pressed', x === b));
    setPreset(days);
    store.set('days', days);
    refresh();
  });
  for (const id of ['from', 'to']) $('#' + id).addEventListener('change', (e) => {
    S[id] = e.target.value;
    document.querySelectorAll('#presets button').forEach((x) => x.setAttribute('aria-pressed', 'false'));
    refresh();
  });
  $('#agencies').addEventListener('change', (e) => {
    const i = e.target.closest('[data-ag]'); if (!i) return;
    toggle(S.agencies, i.dataset.ag); store.set('agencies', [...S.agencies]); render();
  });
  $('#agencies').addEventListener('click', (e) => {
    const b = e.target.closest('[data-zoom]'); if (!b) return;
    e.preventDefault();
    zoomTo(b.dataset.zoom);
  });
  $('#agAll').addEventListener('click', () => {
    S.agencies = S.agencies.size === AG.length ? new Set() : new Set(AG.map((a) => a.id));
    store.set('agencies', [...S.agencies]); render();
  });

  // hours: click a bar for one hour, drag across bars for a range, click the selected single hour again to reset
  let dragFrom = null;
  const hourAt = (e) => { const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-h]'); return t ? +t.dataset.h : null; };
  $('#hours').addEventListener('pointerdown', (e) => { const h = hourAt(e); if (h == null) return; dragFrom = h; e.preventDefault(); });
  window.addEventListener('pointermove', (e) => {
    if (dragFrom == null) return; const h = hourAt(e); if (h == null) return;
    S.hours = [Math.min(dragFrom, h), Math.max(dragFrom, h)]; render();
  });
  window.addEventListener('pointerup', (e) => {
    if (dragFrom == null) return; const h = hourAt(e) ?? dragFrom;
    if (h === dragFrom) S.hours = S.hours[0] === h && S.hours[1] === h ? [0, 23] : [h, h];
    dragFrom = null; render();
  });

  $('#dows').addEventListener('click', (e) => { const b = e.target.closest('[data-dow]'); if (!b) return; toggle(S.dows, +b.dataset.dow); render(); });
  $('#precs').addEventListener('click', (e) => { const b = e.target.closest('[data-prec]'); if (!b) return; toggle(S.precs, b.dataset.prec); render(); });
  $('#cats').addEventListener('change', (e) => { const i = e.target.closest('[data-cat]'); if (!i) return; toggle(S.cats, i.dataset.cat); render(); });
  $('#catAll').addEventListener('click', () => { S.cats = S.cats.size === CATS.length ? new Set() : new Set(CATS.map((c) => c.id)); render(); });
  $('#types').addEventListener('click', (e) => { const b = e.target.closest('[data-type]'); if (!b) return; toggle(S.types, b.dataset.type); render(); });
  $('#top').addEventListener('click', (e) => { const b = e.target.closest('[data-type]'); if (!b) return; toggle(S.types, b.dataset.type); render(); });
  $('#typeClear').addEventListener('click', () => { S.types.clear(); render(); });
  $('#typeFind').addEventListener('input', (e) => { S.typeFind = e.target.value; renderSide(); });

  $('#demo').innerHTML = DEMO.map((d) => `<option value="${d.k}">${esc(d.name)}</option>`).join('');
  if (!tracts) { $('#demo').disabled = true; $('#demoLegend').textContent = 'Demographic data is not available.'; }
  $('#demo').value = S.demo;
  $('#demo').addEventListener('change', (e) => { S.demo = e.target.value; store.set('demo', S.demo); renderDemo(); });
  $('#op').value = S.op;
  $('#op').addEventListener('input', (e) => { S.op = +e.target.value; store.set('op', S.op); renderDemo(); });

  let tmr;
  $('#q').addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(runSearch, 120); });
  $('#q').addEventListener('keydown', (e) => {
    const lis = [...document.querySelectorAll('#results li[data-i]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!lis.length) return;
      hitIdx = (hitIdx + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length;
      lis.forEach((l, i) => l.setAttribute('aria-selected', i === hitIdx));
    } else if (e.key === 'Enter') { pick(hitIdx < 0 ? 0 : hitIdx); }
    else if (e.key === 'Escape') { $('#results').hidden = true; }
  });
  $('#results').addEventListener('click', (e) => { const li = e.target.closest('[data-i]'); if (li) pick(+li.dataset.i); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.searchwrap')) $('#results').hidden = true; });

  $('#panelToggle').addEventListener('click', () => {
    const p = $('#panel'), c = p.classList.toggle('collapsed');
    $('#panelToggle').textContent = c ? 'Show filters' : 'Hide filters';
    $('#panelToggle').setAttribute('aria-expanded', !c);
    setTimeout(() => map.invalidateSize(), 50);
  });

  // repaint when the viewer switches light/dark
  const repaint = () => { readColors(); render(); renderDemo(); };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);
  new MutationObserver(repaint).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
const toggle = (set, v) => (set.has(v) ? set.delete(v) : set.add(v));
function setPreset(days) {
  document.querySelectorAll('#presets button').forEach((x) => x.setAttribute('aria-pressed', +x.dataset.days === days));
  if (!days) { S.from = S.to = ''; }
  else {
    const last = meta.last ? new Date(meta.last) : new Date();
    S.from = localDay(new Date(+last - days * 864e5)); S.to = '';
  }
  $('#from').value = S.from; $('#to').value = S.to;
}
async function refresh() { await ensureMonths(S.from, S.to); render(); }
function zoomTo(id) {
  const pts = calls.filter((c) => c.ag === id && c.lat != null).map((c) => [c.lat, c.lon]);
  if (pts.length > 3) map.flyToBounds(L.latLngBounds(pts).pad(0.05), { maxZoom: 15, duration: 0.6 });
  else if (agById[id]?.center) map.flyTo(agById[id].center.slice(0, 2), agById[id].center[2] || 12, { duration: 0.6 });
}
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function renderMeta() {
  const total = AG.reduce((s, a) => s + (a.total || 0), 0);
  const first = AG.reduce((m, a) => (a.first && (!m || a.first < m) ? a.first : m), '').slice(0, 10);
  const last = (meta.last || '').slice(0, 10);
  const upd = meta.updated ? new Date(meta.updated).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  $('#meta').textContent = `${fmtN(total)} calls from ${AG.length} agenc${AG.length === 1 ? "y" : "ies"}, ${first || '–'} to ${last || '–'}.` + (upd ? ` Last updated ${upd}.` : '');
  if (first) { $('#from').min = $('#to').min = first; $('#from').max = $('#to').max = last; }
}

// ---------- tabs ----------
const VIEWS = ['map', 'sources', 'about'];
function route() {
  const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'map';
  document.querySelectorAll('[data-view-panel]').forEach((el) => { el.hidden = el.dataset.viewPanel !== v; });
  document.querySelectorAll('.tabs [data-view]').forEach((a) => a.setAttribute('aria-selected', a.dataset.view === v));
  if (v === 'map' && map) setTimeout(() => map.invalidateSize(), 0);
}
window.addEventListener('hashchange', route);

function renderSources(agencies) {
  const fmtD = (dt) => (dt ? new Date(dt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '–');
  $('#agencyTable').innerHTML = `<table class="atable stack"><thead><tr><th>Agency</th><th>Area</th><th class="num">Calls stored</th><th class="num">On the map</th><th>From</th><th>To</th><th>Last checked</th></tr></thead><tbody>` +
    agencies.map((a) => `<tr><td><b>${esc(a.name)}</b><span class="muted">${esc(a.kind || '')}</span> ${a.url ? `<a href="${esc(a.url)}" rel="noopener" target="_blank">Source</a>` : ''}${a.note ? `<div class="muted">${esc(a.note)}</div>` : ''}</td><td>${esc(a.region || '')}</td><td class="num">${fmtN(a.total || 0)}</td><td class="num">${fmtN(a.located || 0)}</td><td>${esc(fmtD(a.first))}</td><td>${esc(fmtD(a.last))}</td><td>${a.updated ? esc(new Date(a.updated).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : '–'}</td></tr>`).join('') +
    '</tbody></table>';
}

// ---------- boot ----------
(async () => {
  try {
    readColors();
    if (matchMedia('(max-width: 760px)').matches) {
      $('#panel').classList.add('collapsed');
      $('#panelToggle').textContent = 'Show filters';
      $('#panelToggle').setAttribute('aria-expanded', 'false');
    }
    const d = await load();
    prep(d);
    initMap(d);
    bind();
    renderMeta();
    renderSources(AG);
    route();
    setPreset(store.get('days', 30));
    await ensureMonths(S.from, S.to);
    render();
    renderDemo();
  } catch (e) {
    console.error(e);
    $('#headline').textContent = 'Could not load the call data.';
  } finally {
    $('#loading').hidden = true;
  }
})();
}
