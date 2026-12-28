// The page around the galaxy: search, reader, arms legend, timeline, path finder, insights, shortcuts.
import { createUniverse, clusterColor } from './universe.js';
import { adjacency, shortestPath } from './graph.js';
import { buildGroups } from './groups.js';
import { renderDiagrams } from './diagram.js';
import { renderStudy } from './study.js';
import { TAB_VIEWS, upcomingItems, todayGroups, whenText, sinceText, recentNotes, schoolPlace, sourceLabel, courseCards, courseItems, currentUnit, courseYears, subjectHue,
  currentSchoolYear, daysFromToday, toolPage } from './tabs.js';
import { parseKeywords, ndjsonReader, chatgptLink, claudeLink, answerBlocks, chatModels, thinks,
  chatMessages, chatKeywordMessages, questionIntent, chatPastePrompt, suggestions, summaryPlain } from './ask.js';

const graph = JSON.parse(document.getElementById('graph').textContent);
const { nodes, edges, clusters } = graph;
const N = nodes.length;
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches || params.has('still');
const storageKey = name => `second-brain:${graph.owner || 'default'}:${name}`;
const store = {
  get(name, fallback) { try { const v = localStorage.getItem(storageKey(name)); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(name, value) { try { localStorage.setItem(storageKey(name), JSON.stringify(value)); } catch { /* storage blocked: not remembered */ } },
};

// ---- icons (drawn here, no external files) ----
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.6-3.6"/>',
  ask: '<path d="M20.5 11.5a8 8 0 0 1-11.7 7.1L3.5 20l1.4-4.9a8 8 0 1 1 15.6-3.6z"/><path d="M12 7.6v.1M12 10v4.4"/>',
  shuffle: '<path d="M3 7h3.2c2.6 0 3.6 2.2 5 5s2.4 5 5 5H21"/><path d="M3 17h3.2c1.3 0 2.1-.5 2.9-1.4M14.9 8.4c.8-.9 1.6-1.4 2.9-1.4H21"/><path d="m18 4 3 3-3 3M18 14l3 3-3 3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  chart: '<path d="M3 20h18"/><path d="M6.5 16v-4M11 16V7M15.5 16v-6M20 16v-9"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.6"/><path d="M12 16.8v.1"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  back: '<path d="m15 6-6 6 6 6"/>',
  forward: '<path d="m9 6 6 6-6 6"/>',
  focus: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="1.8"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
  route: '<circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="6" r="2.4"/><path d="M8.4 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.6"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  reset: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4v4.5H8"/>',
  orbit: '<ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-22 12 12)"/><circle cx="12" cy="12" r="2.4"/>',
  grid: '<circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="8.5"/><path d="M12 2.5v19M2.5 12h19"/>',
  tour: '<ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-22 12 12)"/><path d="M10.2 9.4v5.2l4.3-2.6z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8"/><circle cx="12" cy="12" r="6.4"/>',
  sparkle: '<path d="M12 3.5l1.9 4.7 4.6 1.8-4.6 1.8L12 16.5l-1.9-4.7L5.5 10l4.6-1.8z"/><path d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M3.5 3.5l17 17"/><path d="M10.5 5.6c.5-.1 1-.1 1.5-.1 6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.8M6.7 6.8A15.7 15.7 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.4 9.4 0 0 0 4.9-1.4"/><path d="M10 10a2.8 2.8 0 0 0 4 4"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4.1l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4-.1l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/>',
  words: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  home: '<path d="M3.5 11 12 4l8.5 7"/><path d="M6 9.2V20h4.5v-5.5h3V20H18V9.2"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/>',
  cap: '<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.2c0 1.5 2.5 2.7 5.5 2.7s5.5-1.2 5.5-2.7v-4.2"/><path d="M21.5 9.5v5"/>',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  svg.innerHTML = ICONS[name] || '';
  return svg;
}
document.querySelectorAll('[data-icon]').forEach(el => el.prepend(icon(el.dataset.icon)));
const setIcon = (el, name) => { el.querySelector('svg')?.remove(); el.prepend(icon(name)); };
const make = (tag, props = {}, ...children) => { const el = Object.assign(document.createElement(tag), props); el.append(...children); return el; };

// ---- derived data ----
const near = adjacency(N, edges);
const G = buildGroups(nodes, edges, clusters);   // the solar systems inside each arm
const backlinks = nodes.map(() => []);
nodes.forEach((node, i) => node.links.forEach(j => { if (j !== i && !backlinks[j].includes(i)) backlinks[j].push(i); }));
const parse = html => new DOMParser().parseFromString(html || '', 'text/html').body;
// Plain text for search, without parsing every note into a DOM: the builder's HTML holds only tags and the
// entities Markdown escapes, so stripping tags and decoding those gives the same text, many times faster.
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#'
  ? (() => { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; })()
  : ENTITY[e.toLowerCase()] ?? m);
const plain = nodes.map(node => decode((node.html || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim());
const lowerText = plain.map(t => t.toLowerCase());
const lowerTitle = nodes.map(node => node.title.toLowerCase());
const colorOf = i => clusterColor(clusters, nodes[i].cluster);
const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const monthFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short' });
const fmtDate = t => dateFmt.format(new Date(t));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : /(s|sh|ch|x)$/.test(word) ? 'es' : 's'}`;
const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Notes changed since the last visit pulse gold, and Home lists them. Visits less than two hours apart are one
// sitting, so a reload doesn't reset what counts as new. First visit: nothing pulses.
const previousVisit = store.get('lastVisit', 0);
const lastVisit = previousVisit && Date.now() - previousVisit < 2 * 3600e3 ? store.get('sittingSince', 0) : previousVisit;
store.set('sittingSince', lastVisit);
store.set('lastVisit', Date.now());

// ---- the galaxy ----
let pathFrom = null, activePath = null;
const universe = createUniverse($('stage'), graph, {
  reducedMotion,
  newSince: lastVisit,
  debug: { noDust: params.has('nodust'), noHole: params.has('nohole'), noNotes: params.has('nonotes'), noLinks: params.has('nolinks'), noBloom: params.has('nobloom') },
  camera: params.has('cam') ? Object.fromEntries(['yaw', 'pitch', 'dist'].map((k, i) => [k, Number(params.get('cam').split(',')[i])])) : null,
  onSelect(i, { event } = {}) {
    if (i === null) {
      if (pathFrom !== null) return;
      if (activePath) { clearPath(); return; }
      closeReader();
      return;
    }
    if (pathFrom !== null) { finishPath(i); return; }
    if (event?.shiftKey && current !== null && current !== i) { pathFrom = current; finishPath(i); return; }
    open(i);
  },
  groups: G,
  onClusterClick: k => toggleFocus(k),
  onGroupClick: id => openGroup(id),
  onPlanet(i, k) {
    if (current !== i) open(i);
    jumpTo(`note-section-${k}`);
  },
  onTime: rate => renderTime(rate),
  onTour(on) {
    document.body.classList.toggle('touring', on);
    syncPanels();
    renderTime(universe.timeRate);
    if (on) toast('Tour: any key or click stops it', 2600);
  },
  occluders: () => [...document.querySelectorAll('#legend, #reader, #home, .brand, .search-pill, .top-actions, #controls, #timeline, #tl-caption.shown, #banner, #toast, #where')]
    .filter(el => el.offsetParent !== null && !el.hidden)
    .map(el => { const r = el.getBoundingClientRect(); return { x0: r.left - 6, y0: r.top - 6, x1: r.right + 6, y1: r.bottom + 6 }; }),
  onFps(fps, scale) { if (params.has('debug')) { $('fps').hidden = false; $('fps').textContent = `${fps} fps · bg ${scale.toFixed(2)}`; } },
});
window.__secondBrain = { universe, graph, open };   // handy for debugging in the console

if (!universe.webgl) {
  const box = $('nogl');
  box.hidden = false;
  box.replaceChildren(
    make('h2', { textContent: 'The 3D galaxy can’t start here' }),
    make('p', { textContent: `${universe.error || 'WebGL2 is unavailable.'} You can still search and read every note.` }),
    make('button', { type: 'button', textContent: 'Search notes', onclick: () => openPalette() }),
  );
}

// ---- header ----
$('brand-sub').textContent = `${graph.owner && graph.owner !== 'Second Brain' ? graph.owner + ' · ' : ''}${plural(N, 'note')} · ${plural(edges.length, 'link')}`;

// ---- the navigator: galaxy › arm › subject › group › unit ----
// The map and this panel move together: an arm shows its solar systems, a group shows its notes.
const hidden = new Set();
let focused = null;                                       // the arm in view
let nav = { arm: null, subject: null, group: null, unit: null };
const subjectsOf = k => G.subjects.filter(s => s.cluster === k);
const groupsOf = k => G.groups.filter(g => g.cluster === k);
const subjectMembers = s => s.groups.flatMap(id => G.groups[id].members);
const noteYear = i => new Date(nodes[i].created).getFullYear();
const newestFirst = list => [...list].sort((a, b) => nodes[b].created - nodes[a].created);
function yearSpan(list) {
  if (!list.length) return '';
  let lo = Infinity, hi = -Infinity;
  for (const i of list) { const y = noteYear(i); if (y < lo) lo = y; if (y > hi) hi = y; }
  return lo === hi ? String(lo) : `${lo}–${String(hi).slice(lo.toString().slice(0, 2) === hi.toString().slice(0, 2) ? 2 : 0)}`;
}
const NAV_ROWS = 160;

function go(next, { fly = true } = {}) {
  nav = { arm: null, subject: null, group: null, unit: null, ...next };
  // an arm with one group opens it straight away
  if (nav.arm !== null && nav.group === null && nav.subject === null && groupsOf(nav.arm).length === 1) nav.group = groupsOf(nav.arm)[0].id;
  focused = nav.arm;
  universe.hoverCluster(null);
  if (fly && nav.arm !== null && current !== null) closeReader();
  const k = nav.arm;
  if (k === null) universe.focusScope(null, null, 'groups', { fly });
  else if (nav.unit !== null) universe.focusScope(k, G.groups[nav.group].units[nav.unit].members, 'notes', { fly });
  else if (nav.group !== null) universe.focusScope(k, G.groups[nav.group].members, 'notes', { fly });
  else if (nav.subject !== null) universe.focusScope(k, subjectMembers(subjectsOf(k)[nav.subject]), 'groups', { fly });
  else universe.focusScope(k, null, 'groups', { fly });
  renderNav();
}
function up() {
  if (nav.unit !== null) go({ ...nav, unit: null });
  else if (nav.group !== null) go(groupsOf(nav.arm).length === 1 ? {} : { arm: nav.arm, subject: nav.subject });
  else if (nav.subject !== null) go({ arm: nav.arm });
  else if (nav.arm !== null) go({});
}
const atTop = () => nav.arm === null;
function toggleFocus(k) {
  if (nav.arm === k && nav.subject === null && (nav.group === null || groupsOf(k).length === 1)) go({}); else go({ arm: k });
}
function placeOf(id) {
  const g = G.groups[id];
  const s = subjectsOf(g.cluster).findIndex(x => x.groups.includes(id));
  return { arm: g.cluster, subject: s >= 0 ? s : null, group: id };
}
function openGroup(id) { go(placeOf(id)); }

function navRow({ name, sub, count, color, run, hover, iconName }) {
  const li = make('li');
  li.style.setProperty('--c', color);
  const btn = make('button', { type: 'button', className: 'arm-btn nav-row' },
    iconName ? icon(iconName) : make('span', { className: 'arm-dot' }),
    make('span', { className: 'nav-text' }, make('span', { className: 'arm-name', textContent: name }), sub ? make('span', { className: 'nav-sub', textContent: sub }) : ''),
    count === undefined ? '' : make('span', { className: 'arm-count', textContent: String(count) }));
  btn.title = name;
  btn.addEventListener('click', run);
  if (hover) { btn.addEventListener('mouseenter', () => hover(true)); btn.addEventListener('mouseleave', () => hover(false)); }
  li.append(btn);
  return li;
}
const navHead = text => make('li', { className: 'nav-head', textContent: text });
function noteRow(i) {
  const li = make('li');
  li.style.setProperty('--c', colorOf(i));
  const btn = make('button', { type: 'button', className: 'arm-btn nav-note' + (i === current ? ' on' : '') },
    make('span', { className: 'arm-name', textContent: nodes[i].title }),
    make('span', { className: 'nav-date', textContent: shortDate.format(new Date(nodes[i].created)) }));
  btn.title = nodes[i].title;
  btn.addEventListener('click', () => open(i));
  li.append(btn);
  return li;
}
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
function groupRow(g) {
  return navRow({
    name: g.name, sub: [g.detail, yearSpan(g.members)].filter(Boolean).join(' · '), count: g.members.length,
    color: clusterColor(clusters, g.cluster), run: () => openGroup(g.id),
    hover: on => universe.hoverGroup(on ? g.id : null),
  });
}
function notesByYear(list) {
  const rows = [];
  let year = null, shown = 0;
  for (const i of newestFirst(list)) {
    if (shown >= NAV_ROWS) { rows.push(make('li', { className: 'nav-more', textContent: `${list.length - shown} more · search (/) to find them` })); break; }
    const y = noteYear(i);
    if (y !== year) { year = y; rows.push(navHead(String(y))); }
    rows.push(noteRow(i)); shown++;
  }
  return rows;
}
function renderNav() {
  const list = $('legend-list');
  const top = atTop();
  $('nav-back').hidden = top;
  $('legend').classList.toggle('deep', !top);
  const crumbs = [];
  if (!top) {
    crumbs.push(['Galaxy', () => go({})], [clusters[nav.arm].name, () => go({ arm: nav.arm })]);
    if (nav.subject !== null) crumbs.push([subjectsOf(nav.arm)[nav.subject].name, () => go({ arm: nav.arm, subject: nav.subject })]);
    if (nav.group !== null && groupsOf(nav.arm).length > 1) crumbs.push([G.groups[nav.group].name, () => go({ arm: nav.arm, subject: nav.subject, group: nav.group })]);
    if (nav.unit !== null) crumbs.push([G.groups[nav.group].units[nav.unit].name, null]);
  }
  $('nav-title').textContent = top ? 'Arms' : crumbs[crumbs.length - 1][0];
  $('nav-crumbs').replaceChildren(...crumbs.slice(0, -1).flatMap(([name, run], k) => [
    k ? make('span', { className: 'crumb-sep', textContent: '›' }) : '',
    make('button', { type: 'button', className: 'crumb', textContent: name, onclick: run }),
  ]));
  $('nav-crumbs').hidden = top;
  if (top) { buildLegend(); return; }
  const k = nav.arm, color = clusterColor(clusters, k);
  const rows = [];
  if (nav.group === null && nav.subject === null && subjectsOf(k).length) {
    subjectsOf(k).forEach((s, j) => {
      const members = subjectMembers(s);
      rows.push(navRow({ name: s.name, sub: `${plural(s.groups.length, 'group')} · ${yearSpan(members)}`, count: members.length, color, run: () => go({ arm: k, subject: j }) }));
    });
  } else if (nav.group === null) {
    const ids = nav.subject !== null ? subjectsOf(k)[nav.subject].groups : groupsOf(k).map(g => g.id);
    ids.forEach(id => rows.push(groupRow(G.groups[id])));
  } else if (nav.unit !== null) {
    rows.push(...notesByYear(G.groups[nav.group].units[nav.unit].members));
  } else {
    const g = G.groups[nav.group];
    if (g.kind === 'topic') rows.push(navRow({ name: 'Overview', sub: 'what this topic is about', color, iconName: 'words', run: () => open(g.anchor) }));
    if (g.units.length) {
      rows.push(navHead('Units'));
      g.units.forEach((u, j) => rows.push(navRow({ name: u.name, sub: yearSpan(u.members), count: u.members.length, color, iconName: 'forward', run: () => go({ ...nav, unit: j }) })));
    }
    const notes = g.members.filter(i => i !== g.anchor);
    if (notes.length > 8) {
      rows.push(navHead('Recent'));
      newestFirst(notes).slice(0, 5).forEach(i => rows.push(noteRow(i)));
    }
    rows.push(...notesByYear(notes));
  }
  list.replaceChildren(...rows);
  list.scrollTop = 0;
  $('legend-foot').textContent = 'Esc goes back up · / searches everything';
}

function buildLegend() {
  const list = $('legend-list');
  list.replaceChildren(...clusters.map((cluster, k) => {
    const li = make('li');
    li.style.setProperty('--c', clusterColor(clusters, k));
    li.classList.toggle('off', hidden.has(k));
    const arm = make('button', { type: 'button', className: 'arm-btn', title: `Fly to ${cluster.name}` },
      make('span', { className: 'arm-dot' }), make('span', { className: 'arm-name', textContent: cluster.name }),
      make('span', { className: 'arm-count', textContent: String(cluster.count) }));
    arm.addEventListener('click', () => toggleFocus(k));
    arm.addEventListener('mouseenter', () => { if (focused === null) universe.hoverCluster(k); });
    arm.addEventListener('mouseleave', () => universe.hoverCluster(null));
    const eye = make('button', { type: 'button', className: 'eye-btn', title: 'Hide or show this arm' });
    eye.setAttribute('aria-label', `${hidden.has(k) ? 'Show' : 'Hide'} ${cluster.name}`);
    eye.append(icon(hidden.has(k) ? 'eyeOff' : 'eye'));
    eye.addEventListener('click', () => {
      if (hidden.has(k)) hidden.delete(k); else hidden.add(k);
      li.classList.toggle('off', hidden.has(k));
      setIcon(eye, hidden.has(k) ? 'eyeOff' : 'eye');
      eye.setAttribute('aria-label', `${hidden.has(k) ? 'Show' : 'Hide'} ${cluster.name}`);
      universe.setHidden(hidden);
    });
    li.append(arm, eye);
    return li;
  }));
  $('legend-foot').textContent = `Click an arm to zoom in · grouped by ${graph.method === 'links' ? 'links' : graph.method === 'tags' ? 'tags' : 'folders'}`;
}
$('nav-back').addEventListener('click', up);
buildLegend();
$('legend-toggle').addEventListener('click', () => {
  const collapsed = $('legend').classList.toggle('collapsed');
  $('legend-toggle').setAttribute('aria-expanded', String(!collapsed));
  store.set('legendCollapsed', collapsed);
});
if (store.get('legendCollapsed', innerWidth < 900)) { $('legend').classList.add('collapsed'); $('legend-toggle').setAttribute('aria-expanded', 'false'); }

// ---- reader ----
let current = null;
const visits = [];
let visitAt = -1;
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'SVG', 'MATH', 'IMG', 'VIDEO', 'AUDIO', 'TEMPLATE']);
const KEEP = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'EM', 'STRONG', 'B', 'I', 'A', 'HR', 'BR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'DEL', 'S', 'SUP', 'SUB', 'SPAN']);
const ATTRS = new Set(['href', 'data-page', 'id', 'target', 'rel', 'start', 'colspan', 'rowspan', 'align']);
// Defence in depth: the importer already escapes raw HTML, but only a small set of tags and attributes is ever shown.
function sanitize(root) {
  for (const el of [...root.querySelectorAll('*')]) {
    if (!el.isConnected) continue;
    if (DROP.has(el.tagName.toUpperCase())) { el.remove(); continue; }
    if (!KEEP.has(el.tagName.toUpperCase())) { el.replaceWith(...el.childNodes); continue; }
    for (const attr of [...el.attributes]) if (!ATTRS.has(attr.name)) el.removeAttribute(attr.name);
    if (el.hasAttribute('href') && !/^(https?:|mailto:|#$)/i.test(el.getAttribute('href'))) el.setAttribute('href', '#');
    if (el.tagName === 'A' && el.getAttribute('target') === '_blank') el.setAttribute('rel', 'noopener noreferrer');
    if (el.id) el.id = 'note-' + el.id;
  }
  return root;
}
function linkButton(j, detail) {
  const b = make('button', { type: 'button', className: 'link-item' },
    make('span', { className: 'arm-dot' }), make('span', { textContent: nodes[j].title }));
  b.querySelector('.arm-dot').style.setProperty('--c', colorOf(j));
  if (detail) b.append(make('small', { textContent: detail }));
  b.addEventListener('click', () => open(j));
  return b;
}
function linkSection(el, title, hint, list, detail) {
  el.replaceChildren();
  if (!list.length) return;
  const h = make('h3', { textContent: `${title} · ${list.length}` });
  if (hint) h.append(make('small', { textContent: hint }));
  el.append(h, make('ul', { className: 'link-list' }, ...list.map(j => make('li', {}, linkButton(j, detail?.(j))))));
}
// Notes that mention this note's title without linking to it: easy connections to make.
function unlinkedMentions(i) {
  const title = lowerTitle[i];
  if (title.length < 4) return [];
  const linked = new Set([...nodes[i].links, ...backlinks[i]]);
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(title)}($|[^\\p{L}\\p{N}])`, 'u');
  const out = [];
  for (let j = 0; j < N && out.length < 8; j++) if (j !== i && !linked.has(j) && lowerText[j].includes(title) && re.test(lowerText[j])) out.push(j);
  return out;
}
// A long note goes in one block per section. Off-screen blocks skip style, layout and paint
// (content-visibility), so a chat with hundreds of prompts opens about as fast as a short one; find-in-page and
// jumping to a section still work.
function sectioned(body, split) {
  const frag = document.createDocumentFragment();
  let block = null;
  for (const child of [...body.childNodes]) {
    if (!split) { frag.append(child); continue; }
    if (!block || (child.nodeName === 'H2' && block.childNodes.length)) { block = make('div', { className: 'r-block' }); frag.append(block); }
    block.append(child);
  }
  return frag;
}
// the summary sits just under the title, so it's pointed out where it is rather than scrolled to
function flashSummary() {
  const el = $('r-summary');
  if (el.hidden) return;
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}
function jumpTo(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// A note with many sections (a chat with dozens of prompts) gets a contents list: click a line to jump
// there; past 25 lines there is a filter.
function renderOutline(heads) {
  const box = $('r-outline');
  const sections = heads.filter(h => !h.sub).length;
  if (sections < 6) { box.hidden = true; box.replaceChildren(); return; }
  const items = heads.map(h => {
    const li = make('li', { className: h.sub ? 'sub' : '' });
    li.append(make('button', { type: 'button', textContent: h.text || 'Untitled section', onclick: () => jumpTo(h.id) }));
    return li;
  });
  const details = make('details', { className: 'outline' }, make('summary', { textContent: `Contents · ${plural(sections, 'section')}` }));
  if (heads.length > 25) {
    const filter = make('input', { type: 'search', className: 'outline-filter', placeholder: 'Filter sections…', autocomplete: 'off', spellcheck: false });
    filter.setAttribute('aria-label', 'Filter sections');
    const lower = heads.map(h => h.text.toLowerCase());
    filter.oninput = () => { const q = filter.value.trim().toLowerCase(); items.forEach((li, k) => { li.hidden = !!q && !lower[k].includes(q); }); };
    details.append(filter);
  }
  details.append(make('ol', { className: 'outline-list' }, ...items));
  box.replaceChildren(details);
  box.hidden = false;
}

function renderReader(i) {
  const node = nodes[i];
  const reader = $('reader');
  reader.hidden = false;
  reader.style.setProperty('--c', colorOf(i));
  syncPanels();
  const chip = $('r-cluster');
  chip.textContent = clusters[node.cluster].name;
  chip.style.setProperty('--c', colorOf(i));
  chip.onclick = () => go({ arm: node.cluster });
  $('r-file').textContent = node.path;
  $('r-title').textContent = node.title;
  const meta = [['calendar', `Created ${fmtDate(node.created)}`]];
  if (Math.abs(node.updated - node.created) > 864e5) meta.push(['clock', `Updated ${fmtDate(node.updated)}`]);
  meta.push(['words', plural(node.words, 'word')], ['link', plural(near[i].length, 'connection')]);
  $('r-meta').replaceChildren(...meta.map(([ic, text]) => { const s = make('span', { textContent: text }); const svg = icon(ic); svg.setAttribute('width', '13'); svg.setAttribute('height', '13'); s.prepend(svg); return s; }));
  const tags = [];
  if (node.meta?.ai) tags.push(make('span', { className: 'badge ai', textContent: 'AI-written', title: 'Marked as written by AI in its front matter' }));
  if (node.meta?.source) tags.push(make('span', { className: 'badge source', textContent: `source: ${node.meta.source}` }));
  if (node.meta?.author && !node.meta.ai) tags.push(make('span', { className: 'badge source', textContent: `by ${node.meta.author}` }));
  if (node.meta?.status) tags.push(make('span', { className: 'tag', textContent: node.meta.status }));
  node.tags.forEach(t => tags.push(make('span', { className: 'tag', textContent: `#${t}` })));
  $('r-tags').replaceChildren(...tags);
  renderSummary(i);
  const body = sanitize(parse(node.html));
  body.querySelectorAll('a[data-page]').forEach(a => {
    const j = Number(a.dataset.page);
    if (Number.isInteger(j) && nodes[j]) { a.style.setProperty('--lc', colorOf(j)); a.title = `${nodes[j].title} · ${clusters[nodes[j].cluster].name}`; }
  });
  renderOutline([...body.querySelectorAll('h2[id], h3[id]')].map(h => ({ id: h.id, text: h.textContent.replace(/\s+/g, ' ').trim(), sub: h.tagName === 'H3' })));
  body.querySelectorAll('h2[id^="note-section-"], h3[id^="note-section-"]').forEach(h => {
    const k = Number(h.id.slice('note-section-'.length));
    const b = make('button', { type: 'button', className: 'h-ask', title: 'Ask about this section' }, icon('ask'));
    b.setAttribute('aria-label', 'Ask about this section');
    b.addEventListener('click', () => openAsk({ kind: 'section', i, k, label: h.textContent.trim() }));
    h.append(b);
  });
  alsoIn(i, body);
  renderDiagrams(body);   // mermaid flowcharts (the unit study guides) become drawings
  renderStudy(body);      // practice answers fold away, flashcards become a deck
  $('r-body').replaceChildren(sectioned(body, (node.html || '').length > 120_000));
  if (!plain[i]) $('r-body').replaceChildren(make('p', { className: 'muted', textContent: 'This note is empty.' }));
  const out = [...new Set(node.links)].filter(j => j !== i);
  linkSection($('r-out'), 'Links to', '', out, j => clusters[nodes[j].cluster].name);
  linkSection($('r-in'), 'Linked from', '', backlinks[i], j => clusters[nodes[j].cluster].name);
  linkSection($('r-mentions'), 'Mentioned in', 'not linked yet', unlinkedMentions(i), j => clusters[nodes[j].cluster].name);
  const shown = new Set([i, ...out, ...backlinks[i]]);
  linkSection($('r-similar'), 'Similar', 'by meaning', (node.sim || []).map(([j]) => j).filter(j => nodes[j] && !shown.has(j)).slice(0, 4), j => clusters[nodes[j].cluster].name);
  $('reader-scroll').scrollTop = 0;
  $('r-back').disabled = visitAt <= 0;
  $('r-fwd').disabled = visitAt >= visits.length - 1;
}
$('r-body').addEventListener('click', event => {
  const a = event.target.closest('a');
  if (!a) return;
  if (a.hasAttribute('data-page')) {
    event.preventDefault();
    const j = Number(a.dataset.page);
    if (a.dataset.page !== '' && Number.isInteger(j) && nodes[j]) open(j);
  } else if (a.getAttribute('href') === '#') event.preventDefault();
});

function open(i, { push = true } = {}) {
  if (i === null || !nodes[i]) return;
  if (view !== 'galaxy') showView('galaxy');   // a note opens in the galaxy, from any tab
  clearPath(true);
  current = i;
  // the navigator follows to the note's group, without moving the camera twice
  const place = placeOf(G.groupOf[i]);
  const unitHas = nav.unit !== null && G.groups[nav.group]?.units[nav.unit]?.members.includes(i);
  if (nav.group !== place.group || (nav.unit !== null && !unitHas)) go(place, { fly: false });
  else renderNav();
  if (push && visits[visitAt] !== i) { visits.splice(visitAt + 1); visits.push(i); visitAt = visits.length - 1; }
  universe.setMatches(null);
  universe.select(i);
  renderReader(i);
  rememberRecent(i);
  setHash(i);
}
function applyInset() {
  const panel = !$('reader').hidden ? $('reader') : !$('home').hidden ? $('home') : null;
  if (!panel || uiHidden) { universe.setInset({}); return; }
  universe.setInset(innerWidth > 900 ? { right: panel.offsetWidth + 20 } : { bottom: panel.offsetHeight + 10 });
}
function closeReader() {
  const was = current;
  current = null;
  universe.select(null);
  $('reader').hidden = true;
  if (homeWanted && was !== null) renderHome();
  syncPanels();
  setHash(null);
}
// A chat's summary, at the top of the note: written by the local model, so marked as such, and only as text.
function renderSummary(i) {
  const box = $('r-summary'), s = nodes[i].sum;
  if (!s) { box.hidden = true; box.replaceChildren(); return; }
  const by = `${s.m}${s.t ? ` · ${fmtDate(s.t)}` : ''}`;
  const list = (title, items) => (items.length ? [make('h4', { textContent: title }), make('ul', {}, ...items.map(text => make('li', { textContent: text })))] : []);
  box.replaceChildren(
    make('div', { className: 'sum-head' }, make('span', { className: 'sum-label', textContent: 'Summary' }),
      make('span', { className: 'badge ai', textContent: 'AI', title: `Written by ${s.m} on this computer` }), make('small', { textContent: by })),
    make('p', { textContent: s.g }), ...list('Decided', s.d), ...list('Still open', s.o),
    ...(s.stale ? [make('p', { className: 'sum-stale', textContent: 'The chat changed after this summary was written.' })] : []));
  box.hidden = false;
}
function step(delta) {
  const at = visitAt + delta;
  if (at < 0 || at >= visits.length) return;
  visitAt = at;
  open(visits[at], { push: false });
}
$('r-back').addEventListener('click', () => step(-1));
$('r-fwd').addEventListener('click', () => step(1));
$('r-close').addEventListener('click', closeReader);
$('r-focus').addEventListener('click', () => current !== null && universe.focusNote(current));
$('r-path').addEventListener('click', () => current !== null && startPath(current));

function rememberRecent(i) {
  const recent = [nodes[i].path, ...store.get('recent', []).filter(p => p !== nodes[i].path)].slice(0, 8);
  store.set('recent', recent);
}
const byPath = new Map(nodes.map((node, i) => [node.path, i]));
function setHash(i) {
  try { window.history.replaceState(null, '', i === null ? location.pathname + location.search : `#note=${encodeURIComponent(nodes[i].path)}`); } catch { /* file: URLs in some browsers */ }
}

// ---- path finder ----
function startPath(from) {
  pathFrom = from;
  const banner = $('banner');
  banner.hidden = false;
  banner.textContent = `Pick another note to trace the path from “${nodes[from].title}”. Esc cancels.`;
}
function finishPath(to) {
  const from = pathFrom;
  pathFrom = null;
  $('banner').hidden = true;
  if (from === null || from === to) return;
  const path = shortestPath(near, from, to);
  if (!path) { toast(`“${nodes[from].title}” and “${nodes[to].title}” aren’t connected yet.`); return; }
  activePath = path;
  universe.setMatches(null);
  universe.setPath(path);
  const parts = [];
  path.forEach((j, k) => {
    if (k) parts.push(make('span', { className: 'path-arrow', textContent: '→' }));
    parts.push(make('span', { className: 'path-step', textContent: nodes[j].title }));
  });
  parts.push(make('span', { className: 'path-arrow', textContent: '·' }), document.createTextNode(`${plural(path.length - 1, 'hop')}. Esc clears.`));
  toast(parts, 9000);
}
function clearPath(silent) {
  if (pathFrom !== null) { pathFrom = null; $('banner').hidden = true; }
  if (!activePath) return;
  activePath = null;
  universe.setPath(null);
  if (!silent) hideToast();
}

// ---- toast ----
let toastTimer = 0;
function toast(content, ms = 3400) {
  const el = $('toast');
  el.replaceChildren(...(Array.isArray(content) ? content : [content]));
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { $('toast').hidden = true; }

// ---- search ----
function search(query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const results = [];
  for (let i = 0; i < N; i++) {
    const title = lowerTitle[i], text = lowerText[i], tags = nodes[i].tags.join(' '), folder = nodes[i].folder.toLowerCase();
    let score = 0;
    for (const t of tokens) {
      const at = title.indexOf(t);
      if (at === 0) score += 16;
      else if (at > 0) score += /[\s\-_/(]/.test(title[at - 1]) ? 12 : 8;
      else if (tags.includes(t)) score += 6;
      else if (folder.includes(t)) score += 3;
      else if (text.includes(t)) score += 2 + Math.min(3, text.split(t).length - 1) * 0.4;
      else if (t.length > 2 && subsequence(t, title)) score += 2.5;
      else { score = 0; break; }
    }
    if (!score) continue;
    if (title === tokens.join(' ')) score += 20;
    results.push({ i, score: score + near[i].length * 0.08 });
  }
  return results.sort((a, b) => b.score - a.score);
}
function subsequence(needle, hay) {
  let k = 0;
  for (let c = 0; c < hay.length && k < needle.length; c++) if (hay[c] === needle[k]) k++;
  return k === needle.length;
}
function highlight(text, tokens) {
  const frag = document.createDocumentFragment();
  if (!tokens.length) { frag.append(text); return frag; }
  const re = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi');
  let last = 0;
  for (const m of text.matchAll(re)) {
    frag.append(text.slice(last, m.index), make('mark', { textContent: m[0] }));
    last = m.index + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}
function snippet(i, tokens) {
  const text = plain[i];
  if (!text) return '';
  const lower = lowerText[i];
  let at = -1;
  for (const t of tokens) { const k = lower.indexOf(t); if (k >= 0 && (at < 0 || k < at)) at = k; }
  if (at < 0) return text.slice(0, 140);
  let start = Math.max(0, at - 50);
  if (start) { const space = text.lastIndexOf(' ', start); start = space > at - 80 ? space + 1 : start; }
  return (start ? '…' : '') + text.slice(start, start + 160) + (start + 160 < text.length ? '…' : '');
}

// ---- passages: search inside notes ----
// Every note's opening and each of its sections, split at the section ids the builder gives headings (the
// same split as scripts/passages.mjs), indexed the first time you search. Lines that only point at other
// notes ("Related: …") are left out, so a chat doesn't match on its neighbours' titles.
const NAV_LINE = /<p><em>(?:Related|Branched from|In the Claude project)\b[\s\S]*?<\/em><\/p>/g;
const STOPWORDS = new Set('a an and are as at be but by can do does for from how i if in is it its me my of on or so that the this to was what when where which who why with you your'.split(' '));
const htmlText = html => decode(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
let passages = null;
function passageIndex() {
  if (passages) return passages;
  passages = [];
  passages.byNote = new Map();
  const add = p => { passages.push(p); if (!passages.byNote.has(p.i)) passages.byNote.set(p.i, []); passages.byNote.get(p.i).push(p); };
  nodes.forEach((node, i) => {
    // a chat's summary (from scripts/summarize-notes.mjs) is a passage of its own, ahead of the note's (k = -2)
    // it's searched by its own words, not the "Decided" and "Still open" labels every summary shares
    if (node.sum) add({ i, k: -2, head: 'AI summary', body: summaryPlain(node.sum), lower: [node.sum.g, ...node.sum.d, ...node.sum.o].join(' ').toLowerCase() });
    for (const part of (node.html || '').replace(NAV_LINE, '').split(/(?=<h[23] id="section-\d+">)/)) {
      const m = part.match(/^<h[23] id="section-(\d+)">([\s\S]*?)<\/h[23]>/);
      const body = htmlText(m ? part.slice(m[0].length) : part);
      if (!m && !body) continue;
      const head = m ? htmlText(m[2]) : '';
      add({ i, k: m ? Number(m[1]) : -1, head, body, lower: `${head} ${body}`.toLowerCase() });
    }
  });
  passages.avg = passages.reduce((sum, p) => sum + p.lower.length, 0) / (passages.length || 1);
  return passages;
}
const WORDCHAR = /[\p{L}\p{N}]/u;
function wordStarts(hay, term) {
  let n = 0;
  for (let at = hay.indexOf(term); at >= 0; at = hay.indexOf(term, at + term.length)) if (at === 0 || !WORDCHAR.test(hay[at - 1])) n++;
  return n;
}
// BM25 over passages. A term matches at the start of a word, so "essay" also finds "essays"; passages
// missing some of the words count half as much for each one missing.
function searchPassages(tokens, limit = 12, keep = null) {
  const terms = [...new Set(tokens.filter(t => t.length > 1 && !STOPWORDS.has(t)))];
  if (!terms.length) return [];
  const P = passageIndex(), n = P.length, k1 = 1.2, b = 0.75;
  const tf = terms.map(t => P.map(p => wordStarts(p.lower, t)));
  const idf = tf.map(row => { const df = row.reduce((c, f) => c + (f > 0), 0); return Math.log(1 + (n - df + 0.5) / (df + 0.5)); });
  const out = [];
  for (let p = 0; p < n; p++) {
    if (keep && !keep(P[p])) continue;
    let score = 0, hits = 0;
    for (let j = 0; j < terms.length; j++) {
      const f = tf[j][p];
      if (!f) continue;
      hits++;
      score += idf[j] * f * (k1 + 1) / (f + k1 * (1 - b + b * P[p].lower.length / P.avg));
    }
    if (score) out.push({ pass: P[p], score: score * 0.5 ** (terms.length - hits) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
function passageSnippet(pass, tokens) {
  const text = pass.body, lower = text.toLowerCase();
  let at = -1;
  for (const t of tokens) { const k = lower.indexOf(t); if (k >= 0 && (at < 0 || k < at)) at = k; }
  if (at < 0) return text.slice(0, 170) + (text.length > 170 ? '…' : '');
  let start = Math.max(0, at - 60);
  if (start) { const space = text.lastIndexOf(' ', start); start = space > at - 90 ? space + 1 : start; }
  return (start ? '…' : '') + text.slice(start, start + 190) + (start + 190 < text.length ? '…' : '');
}
function passageItem(pass, tokens) {
  const i = pass.i;
  return {
    title: highlight(nodes[i].title, tokens), color: colorOf(i),
    meta: `${pass.k === -2 ? 'AI summary' : pass.k < 0 ? 'Opening' : `§ ${pass.head.length > 80 ? pass.head.slice(0, 79) + '…' : pass.head}`} · ${monthFmt.format(new Date(nodes[i].updated))}`,
    snippetNode: highlight(passageSnippet(pass, tokens), tokens),
    run() {
      closePalette();
      if (current !== i) open(i);
      if (pass.k === -2) flashSummary();
      else if (pass.k >= 0) jumpTo(`note-section-${pass.k}`);
    },
  };
}

let paletteItems = [], paletteIndex = 0, passageTimer = 0, passageHits = null;
function openPalette(initial = '') {
  $('palette').hidden = false;
  const input = $('palette-input');
  input.value = initial;
  renderPalette();
  requestAnimationFrame(() => { input.focus(); input.select(); });
}
function closePalette(keepMatches = false) {
  $('palette').hidden = true;
  if (!keepMatches) universe.setMatches(null);
}
function paletteRow({ title, meta, snippetNode, color, iconName, run }, k) {
  const li = make('li', { className: 'result' + (k === paletteIndex ? ' active' : '') });
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', String(k === paletteIndex));
  if (color) { const dot = make('span', { className: 'arm-dot' }); dot.style.setProperty('--c', color); li.append(dot); }
  else li.append(make('span', { className: 'icon-wrap' }, icon(iconName || 'sparkle')));
  const main = make('div', { className: 'result-main' });
  const t = make('div', { className: 'result-title' });
  t.append(title);
  main.append(t);
  if (meta) main.append(make('div', { className: 'result-meta', textContent: meta }));
  if (snippetNode) { const s = make('div', { className: 'result-snippet' }); s.append(snippetNode); main.append(s); }
  li.append(main);
  li.addEventListener('mousemove', () => { if (paletteIndex !== k) { paletteIndex = k; markActive(); } });
  li.addEventListener('click', event => run(event.shiftKey));
  return li;
}
function markActive() {
  [...$('palette-results').querySelectorAll('.result')].forEach((el, k) => {
    el.classList.toggle('active', k === paletteIndex);
    el.setAttribute('aria-selected', String(k === paletteIndex));
    if (k === paletteIndex) el.scrollIntoView({ block: 'nearest' });
  });
}
function noteItem(i, tokens) {
  return {
    title: highlight(nodes[i].title, tokens), color: colorOf(i),
    meta: `${clusters[nodes[i].cluster].name} · ${plural(near[i].length, 'link')} · ${monthFmt.format(new Date(nodes[i].updated))}`,
    snippetNode: tokens.length ? highlight(snippet(i, tokens), tokens) : null,
    run(shift) {
      closePalette();
      if (shift && current !== null && current !== i) { pathFrom = current; finishPath(i); } else open(i);
    },
  };
}
function renderPalette() {
  const query = $('palette-input').value.trim();
  const list = $('palette-results');
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  paletteIndex = 0;
  const rows = [];
  if (!query) {
    universe.setMatches(null);
    const recent = store.get('recent', []).map(p => byPath.get(p)).filter(i => i !== undefined).slice(0, 5);
    const actions = [
      { title: 'Surprise me', meta: 'Open a random note', iconName: 'shuffle', run: () => { closePalette(); surprise(); } },
      { title: 'Time-lapse', meta: 'Watch your galaxy form, note by note', iconName: 'clock', run: () => { closePalette(); toggleTimeline(true); play(); } },
      { title: 'Insights', meta: 'Hubs, orphans and recent notes', iconName: 'chart', run: () => { closePalette(); openInsights(); } },
    ];
    paletteItems = [...recent.map(i => noteItem(i, [])), ...actions];
    if (recent.length) rows.push(make('li', { className: 'palette-section', textContent: 'Recent' }));
    paletteItems.forEach((item, k) => {
      if (k === recent.length) rows.push(make('li', { className: 'palette-section', textContent: 'Actions' }));
      rows.push(paletteRow(item, k));
    });
    $('palette-count').textContent = plural(N, 'note');
  } else {
    // notes at once; passages a moment after typing stops (searching every section takes longer)
    const results = search(query);
    const found = passageHits && passageHits.query === query ? passageHits.found : null;
    if (!found) {
      clearTimeout(passageTimer);
      passageTimer = setTimeout(() => {
        if ($('palette-input').value.trim() !== query) return;
        passageHits = { query, found: searchPassages(tokens) };
        renderPalette();
      }, 150);
    }
    const lit = new Map(results.slice(0, 300).map(r => [r.i, r.score]));
    for (const { pass, score } of found || []) if (!lit.has(pass.i)) lit.set(pass.i, score);
    universe.setMatches(lit);
    const notesShown = results.slice(0, found?.length ? 8 : 40).map(r => noteItem(r.i, tokens));
    const passagesShown = (found || []).map(h => passageItem(h.pass, tokens));
    const moreNotes = found?.length ? results.slice(8, 40).map(r => noteItem(r.i, tokens)) : [];
    // a question gets "Ask your brain" first
    const question = /\?\s*$/.test(query) || /^(what|how|when|why|where|who|which|did|do|does|should|is|was|can)\b/i.test(query) && tokens.length >= 3;
    const askItem = question ? [{ title: `Ask your brain: “${query.length > 80 ? query.slice(0, 79) + '…' : query}”`, iconName: 'ask',
      meta: served ? 'Answered by your local model, with sources' : 'Find the sources, then ask ChatGPT or Claude', run: () => { closePalette(); openAsk({ kind: 'all' }, query, true); } }] : [];
    paletteItems = [...askItem, ...notesShown, ...passagesShown, ...moreNotes];
    let k = 0;
    const group = (label, items) => {
      if (!items.length) return;
      if (label) rows.push(make('li', { className: 'palette-section', textContent: label }));
      for (const item of items) rows.push(paletteRow(item, k++));
    };
    group('', askItem);
    group(passagesShown.length && notesShown.length ? 'Notes' : '', notesShown);
    group('Passages', passagesShown);
    group('More notes', moreNotes);
    if (!results.length && found && !found.length) rows.push(make('li', { className: 'result-empty', textContent: `Nothing matches “${query}”.` }));
    else if (!found) rows.push(make('li', { className: 'palette-section', textContent: 'Searching inside notes…' }));
    const counts = [results.length ? `${plural(results.length, 'note')}` : '', found?.length ? `${plural(found.length, 'passage')}` : ''].filter(Boolean);
    $('palette-count').textContent = counts.length ? `${counts.join(' · ')} lit up` : '';
  }
  list.replaceChildren(...rows);
}
$('palette-input').addEventListener('input', renderPalette);
$('palette-input').addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!paletteItems.length) return;
    paletteIndex = (paletteIndex + (event.key === 'ArrowDown' ? 1 : paletteItems.length - 1)) % paletteItems.length;
    markActive();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    paletteItems[paletteIndex]?.run(event.shiftKey);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closePalette();
  }
});
$('palette').addEventListener('pointerdown', event => { if (event.target === $('palette')) closePalette(); });
$('search-open').addEventListener('click', () => openPalette());

function surprise() {
  const recent = new Set(store.get('recent', []));
  const pool = nodes.map((_, i) => i).filter(i => !recent.has(nodes[i].path) && i !== current);
  const list = pool.length ? pool : nodes.map((_, i) => i);
  open(list[Math.floor(Math.random() * list.length)]);
}
$('btn-surprise').addEventListener('click', () => { closeModal(); surprise(); });

// ---- timeline ----
const times = nodes.map(node => node.created);
const tMin = Math.min(...times), tMax = Math.max(...times, tMin + 864e5);
const span = tMax - tMin;
const binCount = Math.max(12, Math.min(72, Math.round(span / 864e5 / (span > 420 * 864e5 ? 30 : 7))));
const bins = new Array(binCount).fill(0);
times.forEach(t => { bins[Math.min(binCount - 1, Math.floor((t - tMin) / span * binCount))]++; });
let cutoff = tMax, playing = false, playFrame = 0;
// The time-lapse moves chat by chat rather than at a fixed speed through the calendar: each note gets the
// same moment on screen, and a share of the real time between notes is kept so quiet months still pass.
const DAY = 864e5;
const byBirth = nodes.map((_, i) => i).sort((a, b) => nodes[a].created - nodes[b].created);
const births = byBirth.map(i => nodes[i].created);
const perDayWeight = 0.35 * N / Math.max(1, span / DAY);
const paceAt = births.map((t, k) => k + perDayWeight * (t - tMin) / DAY);
const paceTotal = paceAt.length ? paceAt[paceAt.length - 1] : 1;
const lapseMs = Math.min(48000, Math.max(12000, N * 42));
const lastBornBy = t => { let lo = 0, hi = births.length - 1, k = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (births[mid] <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; } return k; };
function paceOf(t) {
  const k = lastBornBy(t);
  if (k < 0) return 0;
  if (k >= births.length - 1) return paceTotal;
  const gap = births[k + 1] - births[k];
  return paceAt[k] + (gap > 0 ? (t - births[k]) / gap : 0) * (paceAt[k + 1] - paceAt[k]);
}
function timeAtPace(w) {
  let lo = 0, hi = paceAt.length - 1;
  if (w <= 0 || hi < 1) return tMin;
  if (w >= paceTotal) return tMax;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (paceAt[mid] <= w) lo = mid; else hi = mid; }
  return births[lo] + (w - paceAt[lo]) / Math.max(1e-9, paceAt[hi] - paceAt[lo]) * (births[hi] - births[lo]);
}
const capMonth = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'long' });
let captionTimer = 0;
function showCaption(on) {
  clearTimeout(captionTimer);
  const cap = $('tl-caption');
  if (!on) { cap.classList.remove('shown'); return; }
  const k = lastBornBy(cutoff);
  $('tl-cap-date').textContent = capMonth.format(new Date(cutoff));
  const note = $('tl-cap-note');
  if (k >= 0) {
    const i = byBirth[k];
    note.style.setProperty('--c', colorOf(i));
    note.textContent = nodes[i].title;
  } else note.textContent = '';
  cap.hidden = false;
  cap.classList.add('shown');
  // while you scrub it fades a moment after you stop; during the time-lapse it stays up
  if (!playing) captionTimer = setTimeout(() => cap.classList.remove('shown'), 2600);
}
function armCounts(limit) {
  const counts = clusters.map(c => (limit === null ? c.count : 0));
  if (limit !== null) for (const node of nodes) if (node.created <= limit) counts[node.cluster]++;
  [...$('legend-list').children].forEach((li, k) => { const el = li.querySelector('.arm-count'); if (el) el.textContent = String(counts[k]); });
}
function drawTimeline() {
  const canvas = $('tl-canvas');
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const top = Math.max(...bins, 1);
  const w = width / binCount;
  const grad = ctx.createLinearGradient(0, 0, width, 0);
  grad.addColorStop(0, '#6fb8ff'); grad.addColorStop(0.5, '#a58cff'); grad.addColorStop(1, '#ff8fb8');
  bins.forEach((count, k) => {
    if (!count) return;
    const h = Math.max(3, Math.sqrt(count / top) * (height - 10));
    const end = tMin + (k + 1) / binCount * span;
    ctx.fillStyle = end - span / binCount <= cutoff ? grad : 'rgba(255,255,255,.1)';
    ctx.globalAlpha = end - span / binCount <= cutoff ? 0.9 : 1;
    ctx.beginPath();
    ctx.roundRect(k * w + w * 0.15, height - 4 - h, Math.max(1.5, w * 0.7), h, Math.min(2, w * 0.3));
    ctx.fill();
  });
  ctx.globalAlpha = 1;
  $('tl-cursor').style.left = `${(cutoff - tMin) / span * 100}%`;
  const shown = times.filter(t => t <= cutoff).length;
  $('tl-label').replaceChildren(make('b', { textContent: `Through ${fmtDate(cutoff)}` }), `${shown} of ${plural(N, 'note')}`);
  $('tl-track').setAttribute('aria-valuetext', `${fmtDate(cutoff)}, ${shown} notes`);
}
function setCutoff(t, { caption = true } = {}) {
  cutoff = Math.min(tMax, Math.max(tMin, t));
  universe.setCutoff(cutoff);
  armCounts(cutoff);
  drawTimeline();
  if (caption) showCaption(true);
}
function toggleTimeline(on = $('timeline').hidden) {
  $('timeline').hidden = !on;
  document.body.classList.toggle('timeline-open', on);
  $('btn-timeline').setAttribute('aria-pressed', String(on));
  stopPlay();
  showCaption(false);
  if (on) { cutoff = tMax; universe.setCutoff(tMax); requestAnimationFrame(drawTimeline); }
  else { universe.setCutoff(null); armCounts(null); }
}
let pauseAfter = false;
function stopPlay() {
  const was = playing;
  playing = false;
  cancelAnimationFrame(playFrame);
  setIcon($('tl-play'), 'play');
  $('tl-play').setAttribute('aria-label', 'Play the time-lapse');
  if (was && pauseAfter && universe.timeRate > 0) universe.toggleTime();
  pauseAfter = false;
  if (was) { clearTimeout(captionTimer); captionTimer = setTimeout(() => $('tl-caption').classList.remove('shown'), 2600); }
}
function play() {
  if (playing) { stopPlay(); return; }
  playing = true;
  setIcon($('tl-play'), 'pause');
  $('tl-play').setAttribute('aria-label', 'Pause the time-lapse');
  // from the start: back out to see the whole galaxy, and let it turn while it forms
  if (cutoff >= tMax) {
    setCutoff(tMin);
    resetView();
    if (!reducedMotion && universe.timeRate === 0) { universe.toggleTime(); pauseAfter = true; }
  }
  const from = paceOf(cutoff), duration = lapseMs * (paceTotal - from) / paceTotal;
  const startAt = performance.now();
  const frame = now => {
    const t = Math.min(1, (now - startAt) / Math.max(1, duration));
    setCutoff(timeAtPace(from + (paceTotal - from) * t));
    if (t < 1 && playing) playFrame = requestAnimationFrame(frame); else stopPlay();
  };
  playFrame = requestAnimationFrame(frame);
}
$('tl-play').addEventListener('click', play);
$('tl-close').addEventListener('click', () => toggleTimeline(false));
$('btn-timeline').addEventListener('click', () => toggleTimeline());
{
  const track = $('tl-track');
  const fromEvent = event => { const r = track.getBoundingClientRect(); return tMin + Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)) * span; };
  track.addEventListener('pointerdown', event => { stopPlay(); track.setPointerCapture(event.pointerId); setCutoff(fromEvent(event)); });
  track.addEventListener('pointermove', event => { if (track.hasPointerCapture(event.pointerId)) setCutoff(fromEvent(event)); });
  track.addEventListener('keydown', event => {
    const stepMs = span / binCount;
    if (event.key === 'ArrowLeft') { setCutoff(cutoff - stepMs); event.preventDefault(); }
    if (event.key === 'ArrowRight') { setCutoff(cutoff + stepMs); event.preventDefault(); }
  });
  new ResizeObserver(() => { if (!$('timeline').hidden) drawTimeline(); }).observe(track);
}

// ---- meaning-based links ----
// From the build's similar passages (scripts/embed.mjs with a local model): the end of a section names up to
// two sections elsewhere that discuss the same thing, and Ask widens its sources with them.
const headingCache = new Map();
function sectionHeading(j, k) {
  const key = `${j}#${k}`;
  if (!headingCache.has(key)) {
    const m = k >= 0 && (nodes[j]?.html || '').match(new RegExp(`<h[23] id="section-${k}">([\\s\\S]*?)</h[23]>`));
    headingCache.set(key, m ? decode(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : '');
  }
  return headingCache.get(key);
}
// a target worth naming: the opening of a note, or a section whose heading says something
const namable = (j, k) => {
  if (k < 0) return true;
  const h = sectionHeading(j, k);
  return !/^attached:/i.test(h) && (h.match(/\p{L}{4,}/gu) || []).length >= 2;
};
function alsoIn(i, body) {
  const byK = new Map(nodes[i].ss || []);
  if (!byK.size) return;
  const used = new Set();   // a section that matches many others is named once per note
  for (const h of body.querySelectorAll('h2[id^="note-section-"], h3[id^="note-section-"]')) {
    const targets = (byK.get(Number(h.id.slice('note-section-'.length))) || []).filter(([j, k]) => nodes[j] && !used.has(`${j}#${k}`) && namable(j, k)).slice(0, 2);
    targets.forEach(([j, k]) => used.add(`${j}#${k}`));
    if (!targets.length) continue;
    const line = make('p', { className: 'also' }, make('span', { textContent: 'Also in ' }));
    targets.forEach(([j, k], n) => {
      if (n) line.append(' · ');
      const head = k >= 0 ? sectionHeading(j, k) : '';
      // a link, not a button: a button can't flow inline in a line of text
      const b = make('a', { href: '#', className: 'also-link', textContent: head ? `${nodes[j].title} › ${head.length > 60 ? head.slice(0, 59) + '…' : head}` : nodes[j].title });
      b.style.setProperty('--lc', colorOf(j));
      b.addEventListener('click', event => { event.preventDefault(); open(j); if (k >= 0) jumpTo(`note-section-${k}`); });
      line.append(b);
    });
    let next = h.nextSibling;
    while (next && !(next.nodeType === 1 && /^H[23]$/.test(next.nodeName))) next = next.nextSibling;
    body.insertBefore(line, next);
  }
}
// Ask's sources, widened: the hits first, then the passages that mean the same thing as them, until max
function similarOf(hits, max) {
  const at = new Map(passageIndex().map(p => [`${p.i}#${p.k}`, p]));
  const seen = new Set(hits.map(h => `${h.pass.i}#${h.pass.k}`)), extra = [];
  for (const h of hits) {
    for (const [j, k] of new Map(nodes[h.pass.i].ss || []).get(h.pass.k) || []) {
      const key = `${j}#${k}`, pass = at.get(key);
      if (pass && !seen.has(key)) { seen.add(key); extra.push({ pass, near: true }); }
    }
  }
  return [...hits, ...extra].slice(0, max);
}

// ---- ask your brain ----
// A conversation with your notes. Each question finds its own sources: the passages that match it (within the
// arm, note or section you're asking about), the newest notes for "this week" or "what's still open", and the
// previous question's sources for a follow-up that names nothing new. A local model on this computer answers
// from them, citing them by number, with the conversation so far as context; or the conversation goes on in
// ChatGPT, Claude or the clipboard. The local model is only reachable when the page is opened through
// scripts/serve.mjs ("Open Second Brain"), which passes requests to Ollama; opened as a plain file, the page
// makes no network requests at all. The conversation is kept in this browser between visits.
const served = location.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(location.hostname);
const CHAT_KEEP = 30;
const OPEN_WINDOW = 60 * 864e5;   // "still open" looks at chats from the last two months of your notes
const chat = { scope: { kind: 'all' }, turns: [], abort: null, busy: false, models: null, loaded: false, prompt: '' };
const turnEls = new WeakMap();
const askStatus = (text, warn = false) => { const el = $('ask-status'); el.textContent = text; el.classList.toggle('warn', warn); };
const spanOf = i => { const a = monthFmt.format(new Date(nodes[i].created)), b = monthFmt.format(new Date(nodes[i].updated)); return a === b ? a : `${a} – ${b}`; };
const shorten = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// What a question is about, as a string kept with each question and between visits: notes by path, arms by name.
function scopeKey(s) {
  if (s.kind === 'arm') return `arm:${clusters[s.arm].name}`;
  if (s.kind === 'note') return `note:${nodes[s.i].path}`;
  if (s.kind === 'section') return `section:${s.k}:${nodes[s.i].path}`;
  return 'all';
}
function scopeOf(key) {
  const [kind, ...rest] = String(key || '').split(':');
  const tail = rest.join(':');
  if (kind === 'arm') { const arm = clusters.findIndex(c => c.name === tail); return arm >= 0 ? { kind, arm } : { kind: 'all' }; }
  if (kind === 'note') { const i = byPath.get(tail); return i === undefined ? { kind: 'all' } : { kind, i }; }
  if (kind === 'section') {
    const [k, ...path] = tail.split(':'), i = byPath.get(path.join(':'));
    return i === undefined || !/^\d+$/.test(k) ? { kind: 'all' } : { kind, i, k: Number(k), label: sectionHeading(i, Number(k)) };
  }
  return { kind: 'all' };
}
function scopeName(s) {
  if (s.kind === 'arm') return `your ${clusters[s.arm].name} notes`;
  if (s.kind === 'note') return nodes[s.i].title;
  if (s.kind === 'section') return `${nodes[s.i].title} › ${s.label || 'a section'}`;
  return 'all your notes';
}

function loadChat() {
  if (chat.loaded) return;
  chat.loaded = true;
  const saved = store.get('chat', null);
  if (!saved || !Array.isArray(saved.turns)) return;
  chat.scope = scopeOf(saved.scope);
  chat.turns = saved.turns.slice(-CHAT_KEEP).filter(t => t && t.q).map(t => ({
    q: String(t.q), a: String(t.a || ''), m: t.m ? String(t.m) : null, at: Number(t.at) || 0, scope: String(t.s || 'all'), note: String(t.n || ''), warn: false,
    src: (Array.isArray(t.src) ? t.src : []).map(s => ({ i: byPath.get(s.p) ?? null, p: String(s.p || ''), k: Number(s.k), title: String(s.t || ''), section: String(s.s || ''), date: String(s.d || '') })),
  }));
}
function saveChat() {
  chat.turns = chat.turns.slice(-CHAT_KEEP);
  store.set('chat', {
    scope: scopeKey(chat.scope),
    turns: chat.turns.map(t => ({ q: t.q, a: t.a.slice(0, 8000), m: t.m, at: t.at, s: t.scope, n: t.note,
      src: t.src.map(s => ({ p: s.i !== null && nodes[s.i] ? nodes[s.i].path : s.p, k: s.k, t: s.title, s: s.section, d: s.date })) })),
  });
}
// the questions before this one about the same thing: the context a follow-up is read in
function sameScope(turns, key) {
  const out = [];
  for (let n = turns.length - 1; n >= 0 && turns[n].scope === key; n--) out.unshift(turns[n]);
  return out;
}

function openAsk(scope = null, question = '', run = false) {
  loadChat();
  if (scope) chat.scope = scope;
  else if (!chat.turns.length) chat.scope = { kind: 'all' };
  renderScope();
  renderLog();
  if (question) $('ask-input').value = question;
  $('ask').hidden = false;
  $('ask-input').focus();
  if (served) ensureModels();
  else askStatus('Opened as a file, so your local model isn\'t reachable. Ask finds the sources; continue in ChatGPT or Claude.');
  if (run && question) askNow();
}
// Closing doesn't stop an answer: it finishes and is there when you come back. Focus leaves the hidden box, so
// shortcuts work again straight away.
function closeAsk() {
  $('ask').hidden = true;
  if ($('ask').contains(document.activeElement)) document.activeElement.blur();
}

function renderScope() {
  const sel = $('ask-scope'), s = chat.scope;
  const option = (value, text) => make('option', { value, textContent: shorten(text, 54) });
  const items = [option('all', 'All notes')];
  if (s.kind === 'section') items.push(option(scopeKey(s), `This section: ${s.label || nodes[s.i].title}`));
  const noteI = s.kind === 'note' || s.kind === 'section' ? s.i : current;
  if (noteI !== null) items.push(option(`note:${nodes[noteI].path}`, `This note: ${nodes[noteI].title}`));
  items.push(make('optgroup', { label: 'One arm' }, ...clusters.map(c => option(`arm:${c.name}`, c.name))));
  sel.replaceChildren(...items);
  sel.value = scopeKey(s);
}
$('ask-scope').addEventListener('change', () => {
  chat.scope = scopeOf($('ask-scope').value);
  saveChat();
  renderLog();
  $('ask-input').focus();
});

// the model list, loaded once per visit (again after a failure, in case Ollama has started since)
let modelsLoading = null;
const ensureModels = () => (!served || chat.models ? Promise.resolve() : (modelsLoading ||= loadAskModels().finally(() => { modelsLoading = null; })));
async function loadAskModels() {
  const sel = $('ask-model');
  try {
    const r = await fetch('/ollama/api/tags');
    if (!r.ok) throw new Error(r.status === 502 ? 'Ollama isn\'t running' : `Ollama answered ${r.status}`);
    const { names, pick } = chatModels(await r.json(), store.get('askModel', ''));
    chat.models = names;
    sel.replaceChildren(...names.map(n => make('option', { value: n, textContent: n, selected: n === pick })));
    sel.hidden = !names.length;
    askStatus(names.length ? '' : 'Ollama has no chat model yet. In a terminal: ollama pull qwen3:8b', !names.length);
  } catch (e) {
    chat.models = null;
    sel.hidden = true;
    askStatus(`${e.message}: start Ollama and ask again, or continue in ChatGPT or Claude.`, true);
  }
}

// ---- finding the sources ----
// Words that say when or what kind ("this week", "still open") rather than what about.
const INTENT_WORDS = new Set(('today yesterday week weeks month months lately recently recent days day past last this these open still unfinished ' +
  'unresolved pending next step steps todo todos to-do left loose ends work worked working doing done happened happen anything new did do been ' +
  'decide decided decision decisions chose choose chosen settled summarize summary').split(' '));
const notePassages = i => passageIndex().byNote.get(i) || [];
const sourceText = s => notePassages(s.i).find(p => p.k === s.k)?.body || '';
function asSource(pass) {
  return { i: pass.i, p: nodes[pass.i].path, k: pass.k, title: nodes[pass.i].title, section: pass.k === -2 ? 'AI summary' : pass.k < 0 ? '' : pass.head, date: spanOf(pass.i), text: pass.body };
}
function askSources(question, extra, intent, previous) {
  const s = chat.scope;
  const words = question.toLowerCase().split(/[^\p{L}\p{N}'-]+/u).filter(w => w.length > 1 && !STOPWORDS.has(w));
  const topical = words.filter(w => !INTENT_WORDS.has(w));
  const tokens = [...topical, ...extra.join(' ').toLowerCase().split(/[\s,]+/).filter(w => w && !STOPWORDS.has(w) && !INTENT_WORDS.has(w))];
  const inScope = i => (s.kind === 'arm' ? nodes[i].cluster === s.arm : s.kind === 'note' || s.kind === 'section' ? i === s.i : true);
  // "this week" counts from today; "what's still open" looks at the last two months of your notes
  const since = intent.since ?? (intent.open ? newestUpdate - OPEN_WINDOW : null);
  const inTime = i => since === null || nodes[i].updated >= since;
  let hits;
  if (s.kind === 'section') hits = notePassages(s.i).filter(p => p.k === s.k);
  else if (s.kind === 'note') {
    hits = tokens.length ? searchPassages(tokens, 6, p => p.i === s.i).map(h => h.pass) : [];
    // a note's summary and first passages when nothing in particular matches (or there's little)
    for (const p of notePassages(s.i)) if (hits.length < 6 && !hits.includes(p) && (hits.length < 3 || p.k === -2)) hits.push(p);
  } else if (!tokens.length && (intent.since !== null || intent.open)) {
    // "what did I work on this week?", "what's still open?": the newest notes in that time, by their summaries
    hits = nodes.map((_, i) => i).filter(i => inScope(i) && inTime(i) && (!intent.open || nodes[i].sum?.o?.length))
      .sort((a, b) => nodes[b].updated - nodes[a].updated).slice(0, 10).map(i => notePassages(i)[0]).filter(Boolean);
  } else {
    const perNote = new Map();
    hits = searchPassages(tokens, 60, p => inScope(p.i) && inTime(p.i))
      .filter(h => { const c = perNote.get(h.pass.i) || 0; perNote.set(h.pass.i, c + 1); return c < 2; }).slice(0, 8);
    hits = withNeighbours(hits, 10).filter(h => inScope(h.pass.i) && inTime(h.pass.i)).map(h => h.pass);
    // asking what's open: each note's summary, with its "Still open" list, comes first
    if (intent.open) hits = [...new Set([...hits.map(p => notePassages(p.i)[0]).filter(p => p?.k === -2), ...hits])].slice(0, 10);
  }
  const out = hits.map(asSource);
  // a follow-up that names nothing new ("why?", "and after that?") goes on from the previous sources
  if (out.length < 3) {
    for (const p of previous || []) {
      if (out.length >= 8) break;
      if (p.i === null || !nodes[p.i] || out.some(o => o.i === p.i && o.k === p.k)) continue;
      out.push({ ...p, text: sourceText(p) });
    }
  }
  return out;
}
// meaning-based neighbours (from the build's similar passages) widen the sources
function withNeighbours(hits, max) { return nodes.some(n => n.ss) ? similarOf(hits, max) : hits; }

// ---- the conversation on the page ----
function goToSource(src) {
  if (!src || src.i === null || !nodes[src.i]) return;
  closeAsk();
  if (current !== src.i) open(src.i);
  if (src.k === -2) flashSummary();
  else if (src.k >= 0) jumpTo(`note-section-${src.k}`);
}
function sourceButton(src) {
  const b = make('button', { type: 'button', className: 'ask-source' }, make('span', { className: 'dot' }), make('b', { textContent: src.title }),
    ...(src.section ? [make('span', { textContent: ` › ${shorten(src.section, 70)}` })] : []), make('small', { textContent: src.date ? ` · ${src.date}` : '' }));
  if (src.i !== null && nodes[src.i]) { b.style.setProperty('--c', colorOf(src.i)); b.addEventListener('click', () => goToSource(src)); }
  else { b.disabled = true; b.title = 'No longer in your brain'; }
  return make('li', {}, b);
}
function answerNodes(text, sources) {
  const out = [];
  let list = null;
  for (const block of answerBlocks(text)) {
    const el = make(block.type === 'li' ? 'li' : block.type === 'h' ? 'h4' : 'p');
    for (const part of block.parts) {
      if (part.text !== undefined) el.append(part.text);
      else if (part.bold !== undefined) el.append(make('b', { textContent: part.bold }));
      else {
        const src = sources[part.cite - 1];
        const c = make('button', { type: 'button', className: 'cite', textContent: String(part.cite), title: src ? `${src.title}${src.section ? ` › ${src.section}` : ''}` : 'Not one of the sources' });
        if (src && src.i !== null) c.addEventListener('click', () => goToSource(src)); else c.disabled = true;
        el.append(c);
      }
    }
    if (block.type === 'li') { if (!list) out.push(list = make('ul')); list.append(el); } else { list = null; out.push(el); }
  }
  return out;
}
function fillTurn(el, t, answerOnly = false) {
  el.querySelector('.turn-a').replaceChildren(...answerNodes(t.a, t.src));
  if (answerOnly) return;
  const box = el.querySelector('.turn-src');
  box.hidden = !t.src.length;
  box.querySelector('summary').textContent = `${plural(t.src.length, 'source')}${t.a && t.m ? ` · answered by ${t.m}` : ''}`;
  box.querySelector('ol').replaceChildren(...t.src.map(sourceButton));
  box.open = !t.a && t.src.length > 0;
  const note = el.querySelector('.turn-note');
  note.textContent = t.note;
  note.classList.toggle('warn', !!t.warn);
}
function turnEl(t) {
  const el = make('div', { className: 'turn' },
    make('div', { className: 'turn-q', textContent: t.q }),
    make('div', { className: 'turn-a ask-answer' }),
    make('details', { className: 'turn-src' }, make('summary'), make('ol', { className: 'ask-sources' })),
    make('p', { className: 'turn-note' }));
  turnEls.set(t, el);
  fillTurn(el, t);
  return el;
}
function renderLog() {
  const log = $('ask-log');
  const items = [];
  chat.turns.forEach((t, n) => {
    // a line where the conversation turns to another note, section or arm
    if (n ? t.scope !== chat.turns[n - 1].scope : t.scope !== 'all') items.push(make('div', { className: 'turn-scope', textContent: `About ${scopeName(scopeOf(t.scope))}` }));
    items.push(turnEl(t));
  });
  if (!chat.turns.length) {
    items.push(make('div', { className: 'ask-empty' },
      make('p', { textContent: `Ask about ${scopeName(chat.scope)}. Answers come from your notes and chats, with their sources; follow-up questions keep the conversation in mind.` }),
      make('div', { className: 'chips' }, ...suggestionChips())));
  }
  log.replaceChildren(...items);
  log.scrollTop = log.scrollHeight;
  updateOut();
}
function suggestionChips() {
  const s = chat.scope;
  return suggestions(s.kind === 'note' || s.kind === 'section' ? { note: nodes[s.i].title } : s.kind === 'arm' ? { arm: clusters[s.arm].name } : {}).map(x =>
    make('button', { type: 'button', className: 'chip', textContent: x.run ? x.text : `${x.text.trim()}…`, onclick: () => {
      const input = $('ask-input');
      input.value = x.text;
      if (x.run) askNow(); else { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    } }));
}
// The conversation so far for ChatGPT, Claude or the clipboard: the last question with its sources, and the
// earlier questions and answers about the same thing.
function updateOut() {
  const last = chat.turns.at(-1);
  $('ask-out').hidden = !last;
  if (!last) return;
  const history = sameScope(chat.turns.slice(0, -1), last.scope).map(t => ({ q: t.q, answer: t.a }));
  chat.prompt = chatPastePrompt(history, last.q, last.src.map(s => ({ ...s, text: s.text ?? sourceText(s) })));
  $('ask-chatgpt').href = chatgptLink(chat.prompt);
  $('ask-claude').href = claudeLink(chat.prompt);
}

async function ollamaChat(model, messages, { signal, onText } = {}) {
  const r = await fetch('/ollama/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ model, messages, stream: !!onText, keep_alive: '10m', options: { num_ctx: 8192, temperature: 0.2 }, ...(thinks(model) ? { think: false } : {}) }),
  });
  if (!r.ok) { let why = ''; try { why = (await r.json()).error || ''; } catch { /* not JSON */ } throw new Error(why || (r.status === 502 ? 'Ollama isn\'t running' : `Ollama answered ${r.status}`)); }
  if (!onText) return (await r.json()).message?.content || '';
  const reader = r.body.getReader(), lines = ndjsonReader(), utf8 = new TextDecoder();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    for (const msg of done ? lines.end() : lines.push(utf8.decode(value, { stream: true }))) {
      if (msg.error) throw new Error(msg.error);
      if (msg.message?.content) { text += msg.message.content; onText(text); }
    }
    if (done) return text;
  }
}

async function askNow() {
  const input = $('ask-input'), question = input.value.trim();
  if (!question) { input.focus(); return; }
  if (chat.busy) return;
  loadChat();
  const key = scopeKey(chat.scope);
  const earlier = sameScope(chat.turns, key);
  const t = { q: question, a: '', m: null, at: Date.now(), scope: key, note: 'Finding sources…', warn: false, src: [] };
  chat.turns.push(t);
  input.value = '';
  renderLog();
  const log = $('ask-log');
  // the log follows the answer as it grows, unless you've scrolled up to read something
  const show = (answerOnly = false) => {
    const el = turnEls.get(t), following = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if (el) fillTurn(el, t, answerOnly);
    if (following) log.scrollTop = log.scrollHeight;
  };
  const ctl = chat.abort = new AbortController();
  chat.busy = true;
  $('ask-go').textContent = 'Stop';
  let model = null;
  try {
    await ensureModels();
    model = served && chat.models?.length ? $('ask-model').value : null;
    const intent = questionIntent(question);
    const topical = question.toLowerCase().split(/[^\p{L}\p{N}'-]+/u).some(w => w.length > 1 && !STOPWORDS.has(w) && !INTENT_WORDS.has(w));
    let extra = [];
    // the model picks search words (seeing the conversation, for follow-ups), unless the question is only about
    // a time or what's open, or is about one section
    if (model && chat.scope.kind !== 'section' && (topical || earlier.length || !(intent.since !== null || intent.open))) {
      askStatus('Working out what to search for…');
      try { extra = parseKeywords(await ollamaChat(model, chatKeywordMessages(earlier, question), { signal: ctl.signal })); }
      catch (e) { if (ctl.signal.aborted) throw e; }
    }
    t.src = askSources(question, extra, intent, earlier.at(-1)?.src);
    if (!t.src.length) {
      t.note = intent.since !== null ? `Nothing in ${scopeName(chat.scope)} changed in that time.` : 'Nothing in your notes matches that. Try other words.';
      t.warn = true;
      return;
    }
    if (!model) {
      t.note = served ? 'No local model to answer: continue in ChatGPT or Claude with these sources.' : `${plural(t.src.length, 'source')} found. Continue in ChatGPT or Claude with them.`;
      return;
    }
    store.set('askModel', model);
    t.m = model;
    t.note = '';
    show();
    askStatus(`${model} is answering from ${plural(t.src.length, 'source')}…`);
    t.a = await ollamaChat(model, chatMessages(earlier.map(e => ({ q: e.q, answer: e.a })), question, t.src), { signal: ctl.signal, onText: text => { t.a = text; show(true); } });
    t.note = `Answered by ${model} from your notes. Check the sources before relying on it.`;
  } catch (e) {
    t.note = ctl.signal.aborted ? 'Stopped.' : `${e.message}.`;
    t.warn = !ctl.signal.aborted;
  } finally {
    chat.busy = false;
    if (chat.abort === ctl) chat.abort = null;
    $('ask-go').textContent = 'Ask';
    askStatus('');
    show();
    saveChat();
    updateOut();
  }
}
$('ask-form').addEventListener('submit', event => { event.preventDefault(); if (chat.busy) chat.abort?.abort(); else askNow(); });
$('ask-input').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('ask-form').requestSubmit(); } });
$('ask-model').addEventListener('change', () => store.set('askModel', $('ask-model').value));
$('ask-new').addEventListener('click', () => {
  if (chat.busy) chat.abort?.abort();
  chat.turns = [];
  saveChat();
  renderLog();
  $('ask-input').focus();
});
$('ask-copy').addEventListener('click', async () => {
  const text = chat.prompt;
  try { await navigator.clipboard.writeText(text); toast('Copied the conversation and its sources.'); }
  catch { const t = make('textarea', { value: text }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); toast('Copied the conversation and its sources.'); }
});
$('btn-ask').addEventListener('click', () => openAsk());
$('r-ask').addEventListener('click', () => { if (current !== null) openAsk({ kind: 'note', i: current }); });

// ---- home: what changed, what's still open, what waits in the inbox ----
// Opens beside the galaxy when the page starts (unless you turned that off) and whenever no note is open,
// until you close it; N or the house button brings it back.
const newestUpdate = Math.max(...nodes.map(n => n.updated || n.created || 0));
let homeWanted = false, inboxAt = 0;
const ago = t => {
  const days = Math.floor((Date.now() - t) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? `${days} days ago` : fmtDate(t);
};
function homeItem(i, { text, line, detail, run }) {
  const b = make('button', { type: 'button', className: 'home-item' }, make('span', { className: 'arm-dot' }),
    make('span', { className: 'home-item-text' }, make('b', { textContent: text }), ...(line ? [make('span', { className: 'home-line', textContent: line })] : [])),
    ...(detail ? [make('small', { textContent: detail })] : []));
  b.querySelector('.arm-dot').style.setProperty('--c', colorOf(i));
  b.addEventListener('click', run || (() => open(i)));
  return make('li', {}, b);
}
function homeSection(el, title, ...children) {
  el.replaceChildren(make('h3', { textContent: title }), ...children);
  el.hidden = false;
}
function renderHome() {
  // since your last visit (on a first visit: the newest notes)
  const all = nodes.map((_, i) => i).filter(i => !toolPage(nodes[i])).sort((a, b) => nodes[b].updated - nodes[a].updated);   // not the pages the tools rewrite
  const changed = lastVisit ? all.filter(i => nodes[i].updated > lastVisit) : [];
  const byArm = new Map();
  for (const i of changed) byArm.set(nodes[i].cluster, (byArm.get(nodes[i].cluster) || 0) + 1);
  const busiest = [...byArm].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => clusters[k].name);
  const shown = changed.length ? changed : all;
  const list = make('ul', { className: 'home-list' });
  const fill = n => list.replaceChildren(...shown.slice(0, n).map(i => homeItem(i, { text: nodes[i].title, line: nodes[i].sum?.g, detail: ago(nodes[i].updated) })));
  fill(6);
  const more = shown.length > 6 && changed.length ? make('button', { type: 'button', className: 'home-more', textContent: `Show all ${changed.length}` }) : null;
  more?.addEventListener('click', () => { fill(40); more.remove(); });
  homeSection($('home-new'), changed.length ? `Since your last visit · ${changed.length}` : 'Recently changed',
    ...(changed.length ? [make('p', { className: 'home-lead', textContent: `${plural(changed.length, 'note')} changed since ${fmtDate(lastVisit)}${busiest.length ? `, most in ${busiest.join(' and ')}` : ''}.` })]
      : lastVisit ? [make('p', { className: 'home-lead', textContent: 'Nothing changed since your last visit. The newest notes:' })] : []),
    list, ...(more ? [more] : []));

  // still open: the summaries' open questions from the last two months of chats, newest first
  const summarized = nodes.some(n => n.sum);
  const recent = all.filter(i => nodes[i].updated >= newestUpdate - OPEN_WINDOW && nodes[i].sum && !nodes[i].sum.stale && nodes[i].sum.o.length);
  const open_ = recent.flatMap(i => nodes[i].sum.o.map(text => ({ i, text }))).slice(0, 8);
  homeSection($('home-open'), 'Still open',
    open_.length ? make('ul', { className: 'home-list' }, ...open_.map(({ i, text }) => homeItem(i, {
      text, line: `${nodes[i].title} · ${ago(nodes[i].updated)}`, run: () => { open(i); flashSummary(); } })))
      : make('p', { className: 'home-lead', textContent: summarized ? 'Nothing left open in the last two months of chats.' : 'Once your chats are summarized, the questions they left open show up here.' }));

  const models = [...new Set(nodes.filter(n => n.sum).map(n => n.sum.m))];
  $('home-foot-text').textContent = summarized
    ? `Summaries were written on this computer by ${models.slice(0, 2).join(' and ')}${models.length > 2 ? ' and others' : ''}. Check a chat before relying on its summary.`
    : '';
  $('home-start').checked = store.get('homeOnStart', true);
  loadInbox();
}
// Notes waiting in your inbox (proposed by an assistant or Atlas), read live from the folder when the page is
// opened through "Open Second Brain"; they join your notes only once you accept them into an arm.
async function loadInbox() {
  const box = $('home-inbox');
  if (!served || Date.now() - inboxAt < 15000) return;
  inboxAt = Date.now();
  try {
    const r = await fetch('/inbox', { headers: { 'X-Second-Brain': 'page' } });
    if (!r.ok) { box.hidden = true; return; }
    const waiting = ((await r.json()).notes || []).slice(0, 12);
    if (!waiting.length) { box.hidden = true; return; }
    homeSection(box, `Inbox · ${waiting.length} waiting`,
      make('ul', { className: 'home-list' }, ...waiting.map(w => make('li', {}, make('details', { className: 'inbox-item' },
        make('summary', {}, make('b', { textContent: String(w.title || 'Untitled') }),
          make('small', { textContent: [w.from && `from ${w.from}`, Number.isFinite(Date.parse(w.at)) && ago(Date.parse(w.at))].filter(Boolean).join(' · ') })),
        make('p', { textContent: String(w.preview || '') }))))),
      make('p', { className: 'home-lead', textContent: 'They join your notes once you accept them into an arm.' }));
  } catch { box.hidden = true; }
}
function showHome(on) {
  homeWanted = on;
  if (on && current !== null) { closeReader(); return; }   // closing the reader brings Home back
  if (on) renderHome();
  syncPanels();
}
// The reader and Home share the right side; the galaxy shifts left to make room for whichever is open.
function syncPanels() {
  const home = homeWanted && current === null && !universe.touring;
  $('home').hidden = !home;
  $('btn-home').setAttribute('aria-pressed', String(home));
  document.body.classList.toggle('reader-open', current !== null || home);
  applyInset();
}
$('btn-home').addEventListener('click', () => showHome($('home').hidden));
$('home-close').addEventListener('click', () => showHome(false));
$('home-start').addEventListener('change', () => store.set('homeOnStart', $('home-start').checked));

// ---- tabs: Galaxy, Today, Schoolwork (the rail on the left) ----
// Today and Schoolwork cover the galaxy, which stops drawing while they're open. The upcoming list is the freshest
// one at hand: handed in by the Mac app (window.SB_UPCOMING), asked of the launcher (/upcoming), or built in.
let view = 'galaxy', upcomingAt = 0;
let upcoming = upcomingItems(window.SB_UPCOMING || graph.upcoming);
const noteFor = link => {
  const m = /^\[\[([^\]|#]+)/.exec(String(link || ''));
  if (!m) return undefined;
  const name = m[1].trim();
  return byPath.get(`${name}.md`) ?? byPath.get(name) ?? nodes.findIndex(n => n.title.toLowerCase() === name.split('/').pop().toLowerCase());
};
function showView(next) {
  if (next === 'courses') next = 'schoolwork';   // the tab's old name, in links and the Mac app
  if (!TAB_VIEWS.includes(next)) next = 'galaxy';
  if (next !== 'galaxy' && universe.touring) universe.stopTour();
  view = next;
  document.body.dataset.view = next;
  document.querySelectorAll('.rail-btn').forEach(b => { if (b.dataset.view === next) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('view-today').hidden = next !== 'today';
  $('view-schoolwork').hidden = next !== 'schoolwork';
  universe.setAsleep?.(next !== 'galaxy');
  if (next === 'today') renderToday();
  if (next === 'schoolwork') renderSchool();
  if (next !== 'galaxy') { refreshUpcoming(); $(`view-${next}`).scrollTop = 0; }
}
async function refreshUpcoming() {
  if (!served || window.SB_UPCOMING || Date.now() - upcomingAt < 15000) return;
  upcomingAt = Date.now();
  try {
    const r = await fetch('/upcoming', { headers: { 'X-Second-Brain': 'page' } });
    if (!r.ok) return;
    upcoming = upcomingItems(await r.json());
    if (view === 'today') renderToday(); else if (view === 'schoolwork') renderSchool();
  } catch { /* the built-in list stays */ }
}
document.querySelectorAll('.rail-btn').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));

const KIND_NAMES = { test: 'Test', due: 'Due', task: 'To do', event: 'Event' };
function dueRow(item, now) {
  const at = noteFor(item.source), note = at !== undefined && at >= 0 ? at : null;
  const where = [item.course, note !== null ? `from ${nodes[note].title}` : item.url ? 'Canvas' : ''].filter(Boolean).join(' · ');
  const b = make('button', { type: 'button', className: `due-item kind-${item.kind}`, title: note !== null ? 'Open the note it came from' : item.url ? 'Open it in Canvas' : '' },
    make('span', { className: 'due-kind', textContent: KIND_NAMES[item.kind] }),
    make('span', { className: 'due-text' }, make('b', { textContent: item.title }), ...(where ? [make('small', { textContent: where })] : [])),
    make('span', { className: 'due-when', textContent: whenText(item.date, item.time, now) }));
  if (note !== null) b.addEventListener('click', () => open(note));
  else if (item.url) b.addEventListener('click', () => window.open(item.url, '_blank', 'noopener,noreferrer'));
  else b.disabled = true;
  return make('li', {}, b);
}
function renderToday() {
  const now = new Date();
  $('today-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const synced = Number(window.SB_APP?.syncedAt) || 0;
  $('today-status').textContent = synced ? `Your copy, synced from your PC ${sinceText(synced)}` : '';

  const groups = todayGroups(upcoming, now);
  const due = $('today-due');
  const upNote = nodes.findIndex(n => n.meta?.source === 'upcoming');
  const foot = upNote >= 0 ? [make('button', { type: 'button', className: 'view-link', textContent: 'Open the Upcoming note to tick things off', onclick: () => open(upNote) })] : [];
  if (!groups.length) {
    due.replaceChildren(make('p', { className: 'view-empty', textContent: upcoming.length
      ? 'Nothing due in the next two weeks.'
      : 'Nothing here yet. Due dates and tests show up once the Second Brain app on your PC has read Canvas and your notes.' }), ...foot);
  } else {
    const tests = groups.flatMap(g => g.items).filter(i => i.kind === 'test' && i.n >= 0 && i.n < 7).length;
    const week = groups.filter(g => g.key !== 'later' && g.key !== 'overdue').reduce((n, g) => n + g.items.length, 0);
    due.replaceChildren(
      make('p', { className: 'view-lead', textContent: [`${plural(week, 'thing')} in the next 7 days`, tests && plural(tests, 'test')].filter(Boolean).join(' · ') }),
      ...groups.map(g => make('div', { className: `due-group due-${g.key}` }, make('h3', { textContent: `${g.name} · ${g.items.length}` }),
        make('ul', { className: 'due-list' }, ...g.items.slice(0, g.key === 'later' ? 8 : 40).map(i => dueRow(i, now))))),
      ...foot);
  }

  const fresh = recentNotes(nodes, now.getTime());
  $('today-new').replaceChildren(fresh.length
    ? make('ul', { className: 'home-list' }, ...fresh.map(i => {
      const place = schoolPlace(nodes[i].path);
      return homeItem(i, { text: nodes[i].title, line: [sourceLabel(nodes[i].meta?.source, nodes[i].path), place?.course].filter(Boolean).join(' · ') || nodes[i].sum?.g,
        detail: sinceText(Math.max(nodes[i].updated || 0, nodes[i].created || 0), now.getTime()) });
    }))
    : make('p', { className: 'view-empty', textContent: 'No new notes in the last three days.' }));
}

// ---- Schoolwork: this year's courses, each course's units as the teacher has them, and a page per unit ----
// The unit pages are notes the app on the PC writes (scripts/unit-pages.mjs); this shows them inside the tab. Where you
// were (a course folder, a unit page's path) is remembered, so the tab opens where you left it.
let school = { course: store.get('schoolCourse', null), unit: store.get('schoolUnit', null) };
function schoolGo(course = null, unit = null) {
  school = { course, unit };
  store.set('schoolCourse', course);
  store.set('schoolUnit', unit);
  renderSchool();
  $('view-schoolwork').scrollTop = 0;
}
function schoolBack() {   // Esc: a unit, then its course, then all courses
  if (school.unit) schoolGo(school.course);
  else if (school.course) schoolGo();
  else return false;
  return true;
}
const crumb = (text, run) => run ? make('button', { type: 'button', className: 'crumb', textContent: text, onclick: run }) : make('span', { className: 'crumb here', textContent: text });
function schoolHead(crumbs, title, sub, actions = []) {
  $('school-crumbs').replaceChildren(...crumbs.flatMap((c, k) => k ? [make('span', { className: 'crumb-sep', textContent: '›' }), c] : [c]));
  $('school-crumbs').hidden = !crumbs.length;
  $('school-title').textContent = title;
  $('school-sub').textContent = sub;
  $('school-actions').replaceChildren(...actions);
}
// Share: the launcher runs the same export as the share_notes tool, then shows the file in the folder
async function shareThis(btn, what) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Sharing…';
  try {
    const r = await fetch('/share', { method: 'POST', headers: { 'X-Second-Brain': 'page', 'Content-Type': 'application/json' }, body: JSON.stringify(what) });
    const j = await r.json().catch(() => ({}));
    btn.textContent = r.ok && j.ok ? 'Shared · opened in Shared' : (j.error || 'Sharing needs the Second Brain app on the PC').slice(0, 80);
  } catch { btn.textContent = 'Sharing needs the Second Brain app on the PC'; }
  setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 4000);
}
const shareBtn = what => { const b = actionBtn('Share', () => shareThis(b, what), 'Make an offline copy to send, in the Shared folder'); return b; };
const actionBtn = (text, run, title = '') => make('button', { type: 'button', className: 'view-link', textContent: text, title, onclick: run });
function courseCard(c, now) {
  const next = c.next;
  const b = make('button', { type: 'button', className: 'course-card', title: c.units.length ? `Open ${c.name}: its units and tests` : `Open the ${c.name} page` },
    make('span', { className: 'cc-top' }, make('span', { className: 'cc-subject', textContent: c.subject || 'Course' }),
      make('span', { className: 'cc-count', textContent: [c.units.length && plural(c.units.length, 'unit'), plural(c.notes, 'note')].filter(Boolean).join(' · ') })),
    make('b', { className: 'cc-name', textContent: c.name }),
    make('span', { className: `cc-next${next ? ` kind-${next.kind}` : ' none'}` }, next
      ? `${KIND_NAMES[next.kind]}: ${next.title} · ${whenText(next.date, next.time, now)}` : 'Nothing due'),
    make('span', { className: 'cc-fresh', textContent: [c.fresh && `${c.fresh} new this week`, c.soon > 1 && `${c.soon} due this week`].filter(Boolean).join(' · ') }));
  b.style.setProperty('--h', subjectHue(c.subject));
  b.addEventListener('click', () => (c.units.length || c.i === null ? schoolGo(c.folder) : open(c.i)));
  return b;
}
function renderSchool() {
  const now = new Date(), cards = courseCards(nodes, upcoming, now);
  const course = cards.find(c => c.folder === school.course);
  const unit = course?.units.find(u => nodes[u.i].path === school.unit);
  if (unit) renderUnit(course, unit, now);
  else if (course) renderCourse(course, now);
  else renderCourseList(cards, now);
}
// all courses: this year's as cards, older years folded away
function renderCourseList(cards, now) {
  const years = courseYears(cards, now), thisYear = years.find(y => y.current);
  const list = byPath.get('School/Courses.md');
  schoolHead([], 'Schoolwork', cards.length ? `${plural(thisYear ? thisYear.cards.length : 0, 'course')} this year` : '',
    list !== undefined ? [actionBtn('Open the Courses note', () => open(list))] : []);
  if (!cards.length) {
    $('school-body').replaceChildren(make('p', { className: 'view-empty', textContent: 'No courses yet. They appear once your notes are filed under School › subject › year › course.' }));
    return;
  }
  const past = years.filter(y => !y.current);
  $('school-body').replaceChildren(
    thisYear ? make('div', { className: 'course-grid' }, ...thisYear.cards.map(c => courseCard(c, now)))
      : make('p', { className: 'view-empty', textContent: 'No courses filed under this school year yet.' }),
    ...(past.length ? [make('details', { className: 'course-year past' },
      make('summary', {}, make('h2', { textContent: `Past courses · ${plural(past.reduce((n, y) => n + y.cards.length, 0), 'course')}` })),
      ...past.map(y => make('section', {}, make('h3', { className: 'past-year', textContent: y.year === 'Other' ? 'Other' : y.year.replace('-', '–') }),
        make('div', { className: 'course-grid' }, ...y.cards.map(c => courseCard(c, now))))))] : []));
}
// one course: what's coming up for it, then its units in order
function renderCourse(c, now) {
  const items = courseItems(upcoming, c, now, 30), now_ = currentUnit(c, now);
  schoolHead([crumb('Schoolwork', () => schoolGo()), crumb(c.name)], c.name,
    [c.subject, c.year.replace('-', '–'), c.units.length && plural(c.units.length, 'unit'), plural(c.notes, 'note')].filter(Boolean).join(' · '),
    [...(c.i !== null ? [actionBtn('Open the course page', () => open(c.i))] : []), shareBtn({ subjects: [c.name] })]);
  const unitRow = u => {
    const badges = [];
    if (u.test && daysFromToday(u.test.date, now) >= 0) badges.push(make('span', { className: 'badge test', textContent: `Test ${whenText(u.test.date, '', now)}`, title: u.test.title }));
    if (u === now_) badges.push(make('span', { className: 'badge now', textContent: 'Now' }));
    if (u.guide !== null) badges.push(make('span', { className: 'badge guide', textContent: 'Study guide' }));
    const b = make('button', { type: 'button', className: `unit-row${u === now_ ? ' current' : ''}`, title: `Open ${u.title}` },
      make('span', { className: 'unit-num', textContent: String(u.order || '·') }),
      make('span', { className: 'unit-text' }, make('b', { textContent: u.title }), ...(u.gist ? [make('small', { textContent: u.gist })] : []),
        ...(u.counts ? [make('small', { className: 'unit-counts', textContent: u.counts })] : [])),
      make('span', { className: 'unit-badges' }, ...badges));
    b.addEventListener('click', () => schoolGo(c.folder, nodes[u.i].path));
    return make('li', {}, b);
  };
  $('school-body').replaceChildren(
    make('section', { className: 'today-sec school-sec' }, make('h2', { textContent: 'Coming up' }), items.length
      ? make('ul', { className: 'due-list' }, ...items.map(i => dueRow(i, now)))
      : make('p', { className: 'view-empty', textContent: 'Nothing due in the next 30 days.' })),
    make('section', { className: 'today-sec school-sec' }, make('h2', { textContent: 'Units' }), c.units.length
      ? make('ol', { className: 'unit-list' }, ...c.units.map(unitRow))
      : make('p', { className: 'view-empty', textContent: c.year === currentSchoolYear(now)
        ? 'The units show up here once the Second Brain app on your PC has read this course from Canvas. It checks every half hour.'
        : 'Units are kept for this school year’s courses. Open the course page for its notes.' })));
}
// one unit: its page, which the PC keeps up to date (tests, what to study, what you've learned, notes, Canvas)
function renderUnit(c, u, now) {
  const k = c.units.indexOf(u), prev = c.units[k - 1], next = c.units[k + 1];
  schoolHead([crumb('Schoolwork', () => schoolGo()), crumb(c.name, () => schoolGo(c.folder)), crumb(u.title)], u.title,
    `Unit ${u.order || k + 1} of ${c.units.length} · ${c.name}`, [
      ...(u.guide !== null ? [actionBtn('Open the study guide', () => open(u.guide)), actionBtn('Share the study guide', function () { shareThis(this, { notes: [nodes[u.guide].path] }); })] : []),
      shareBtn({ subjects: [`${c.name} / ${u.name}`] }),
      actionBtn('Open in the galaxy', () => open(u.i), 'Read this unit page beside the galaxy'),
      ...(prev ? [actionBtn(`‹ ${prev.title}`, () => schoolGo(c.folder, nodes[prev.i].path), 'Previous unit')] : []),
      ...(next ? [actionBtn(`${next.title} ›`, () => schoolGo(c.folder, nodes[next.i].path), 'Next unit')] : []),
    ]);
  const body = sanitize(parse(nodes[u.i].html));
  body.querySelector('h1')?.remove();   // the title is in the header
  body.querySelector('p')?.remove();    // and so is the line about the course
  const article = make('article', { className: 'note-body unit-body' });
  article.append(...body.childNodes);
  $('school-body').replaceChildren(article);
}
$('school-body').addEventListener('click', event => {
  const a = event.target.closest('.unit-body a');
  if (!a) return;
  if (a.hasAttribute('data-page')) {
    event.preventDefault();
    const j = Number(a.dataset.page);
    if (a.dataset.page !== '' && Number.isInteger(j) && nodes[j]) open(j);
  } else if (a.getAttribute('href') === '#') event.preventDefault();
});

// ---- activity calendar ----
// A year at a time, one square per day, shaded by how many prompts you sent (the importer's activity lines).
// A brain without those counts the days its notes were created and last edited, in this computer's time zone.
const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const longDayLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const weekdayOf = day => ((day + 4) % 7 + 7) % 7; // 1 Jan 1970 was a Thursday; 0 is Sunday
const yearOf = day => new Date(day * DAY).getUTCFullYear();
const many = (n, word) => plural(n, word).replace(/^\d+/, n.toLocaleString());
let activity = null, actDay = null;
function activityData() {
  if (activity) return activity;
  const days = new Map();
  const add = (day, i, n) => {
    let d = days.get(day);
    if (!d) days.set(day, d = { total: 0, notes: new Map() });
    d.total += n;
    d.notes.set(i, (d.notes.get(i) || 0) + n);
  };
  const prompts = nodes.some(node => node.act?.length);
  const localDay = t => { const d = new Date(t); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY; };
  nodes.forEach((node, i) => {
    if (prompts) { for (let k = 0; k + 1 < (node.act?.length || 0); k += 2) add(node.act[k], i, node.act[k + 1]); return; }
    const a = localDay(node.created), b = localDay(node.updated);
    add(a, i, 1);
    if (b !== a) add(b, i, 1);
  });
  const totals = [...days.values()].map(d => d.total).sort((a, b) => a - b);
  const at = f => totals[Math.min(totals.length - 1, Math.floor(f * totals.length))] ?? 1;
  const keys = [...days.keys()];
  activity = { days, unit: prompts ? 'prompt' : 'note', cuts: [at(0.25), at(0.5), at(0.75)], first: Math.min(...keys), last: Math.max(...keys) };
  return activity;
}
function activityCard() {
  const data = activityData();
  if (!data.days.size) return null;
  if (actDay === null) actDay = data.last;
  const card = make('div', { className: 'card activity' });
  const chats = data.unit === 'prompt' ? 'chat' : 'note';
  const select = (day, focus) => {
    actDay = day;
    for (const cell of card.querySelectorAll('.act-cell[data-day]')) {
      const on = Number(cell.dataset.day) === day;
      cell.classList.toggle('on', on);
      cell.tabIndex = on ? 0 : -1;
      if (on && focus) cell.focus();
    }
    showDay();
  };
  const showDay = () => {
    const d = data.days.get(actDay);
    const panel = card.querySelector('.act-day');
    const ids = d ? [...d.notes].sort((a, b) => b[1] - a[1]).map(([j]) => j) : [];
    panel.replaceChildren(
      make('div', { className: 'act-day-head' }, make('b', { textContent: longDayLabel.format(actDay * DAY) }),
        make('span', { textContent: d ? `${many(d.total, data.unit)}${data.unit === 'prompt' ? ` in ${plural(d.notes.size, chats)}` : ''}` : `No ${data.unit}s that day` })),
      ...(ids.length ? [make('ul', { className: 'link-list' }, ...ids.slice(0, 30).map(j => make('li', {}, linkButton(j, data.unit === 'prompt' ? plural(d.notes.get(j), 'prompt') : clusters[nodes[j].cluster].name))))] : []),
      ...(ids.length > 30 ? [make('p', { textContent: `and ${ids.length - 30} more` })] : []));
  };
  const draw = year => {
    const first = Date.UTC(year, 0, 1) / DAY, last = Date.UTC(year, 11, 31) / DAY, start = first - weekdayOf(first);
    if (yearOf(actDay) !== year) {
      let latest = null;
      for (let day = last; day >= first && latest === null; day--) if (data.days.has(day)) latest = day;
      actDay = latest ?? first;
    }
    const cells = [], months = [];
    // a note counts on the day it was made and the day it was last edited, so for notes the year's total
    // is how many different notes were touched
    const touched = new Set();
    let total = 0, active = 0, run = 0, streak = 0, busiest = null;
    for (let day = start; day <= last; day++) {
      if (day < first) { cells.push(make('span', { className: 'act-cell pad' })); continue; }
      const n = data.days.get(day)?.total || 0;
      if (n && data.unit === 'note') for (const j of data.days.get(day).notes.keys()) touched.add(j);
      if (n) { total += n; active++; streak = Math.max(streak, ++run); if (busiest === null || n > data.days.get(busiest).total) busiest = day; } else run = 0;
      const level = !n ? 0 : n <= data.cuts[0] ? 1 : n <= data.cuts[1] ? 2 : n <= data.cuts[2] ? 3 : 4;
      const label = `${dayLabel.format(day * DAY)}: ${n ? many(n, data.unit) : `no ${data.unit}s`}`;
      const cell = make('button', { type: 'button', className: `act-cell l${level}${day === actDay ? ' on' : ''}`, title: label });
      cell.tabIndex = day === actDay ? 0 : -1;
      cell.setAttribute('aria-label', label);
      cell.dataset.day = String(day);
      cells.push(cell);
      if (new Date(day * DAY).getUTCDate() === 1) {
        const col = Math.floor((day - start) / 7);
        if (!months.length || col - months[months.length - 1].col >= 3) months.push({ col, name: shortMonth.format(day * DAY) });
      }
    }
    const prev = make('button', { type: 'button', className: 'icon-btn sm', title: `${year - 1}` }, icon('back'));
    const next = make('button', { type: 'button', className: 'icon-btn sm', title: `${year + 1}` }, icon('forward'));
    prev.setAttribute('aria-label', `Show ${year - 1}`); next.setAttribute('aria-label', `Show ${year + 1}`);
    prev.disabled = year <= yearOf(data.first); next.disabled = year >= yearOf(data.last);
    prev.addEventListener('click', () => draw(year - 1));
    next.addEventListener('click', () => draw(year + 1));
    const grid = make('div', { className: 'act-grid' }, ...cells);
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', `${year}, one square per day. Arrow keys move between days.`);
    grid.addEventListener('click', event => { const cell = event.target.closest('.act-cell[data-day]'); if (cell) select(Number(cell.dataset.day)); });
    grid.addEventListener('keydown', event => {
      const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
      if (!step) return;
      event.preventDefault();
      select(Math.min(last, Math.max(first, actDay + step)), true);
    });
    const busy = busiest === null ? null : make('button', { type: 'button', className: 'act-busiest', textContent: `${dayLabel.format(busiest * DAY)} (${data.days.get(busiest).total.toLocaleString()})` });
    busy?.addEventListener('click', () => select(busiest, true));
    card.replaceChildren(
      make('div', { className: 'act-head' }, make('h3', { textContent: 'Activity' }), make('div', { className: 'act-years' }, prev, make('b', { textContent: String(year) }), next)),
      make('p', { textContent: data.unit === 'prompt' ? 'How many prompts you sent each day. Pick a day to see its chats.' : 'Notes created or edited each day. Pick a day to see them.' }),
      make('div', { className: 'act-scroll' },
        make('div', { className: 'act-wdays', ariaHidden: 'true' }, ...['', 'Mon', '', 'Wed', '', 'Fri', ''].map(t => make('span', { textContent: t }))),
        make('div', { className: 'act-body' },
          make('div', { className: 'act-months', ariaHidden: 'true' }, ...months.map(m => { const el = make('span', { textContent: m.name }); el.style.setProperty('--col', m.col); return el; })),
          grid)),
      make('div', { className: 'act-summary' },
        active ? `${plural(active, 'active day')} · ${data.unit === 'prompt' ? many(total, 'prompt') : `${many(touched.size, 'note')} created or edited`} · longest streak ${plural(streak, 'day')}` : `No ${data.unit}s in ${year}`,
        ...(busy ? [' · busiest ', busy] : [])),
      make('div', { className: 'act-day' }));
    showDay();
    const scroller = card.querySelector('.act-scroll'), on = card.querySelector('.act-cell.on');
    requestAnimationFrame(() => { if (on) scroller.scrollLeft = Math.max(0, on.offsetLeft - scroller.clientWidth / 2); });
  };
  draw(yearOf(actDay));
  return card;
}

// ---- insights ----
function openInsights() {
  const body = $('insights-body');
  const orphans = nodes.map((_, i) => i).filter(i => !near[i].length);
  const hubs = nodes.map((_, i) => i).filter(i => near[i].length).sort((a, b) => near[b].length - near[a].length).slice(0, 8);
  const recent = nodes.map((_, i) => i).sort((a, b) => nodes[b].updated - nodes[a].updated).slice(0, 8);
  const words = nodes.reduce((s, node) => s + node.words, 0);
  const stat = (value, label) => make('div', { className: 'stat' }, make('b', { textContent: value }), make('span', { textContent: label }));
  const card = (title, hint, ...children) => make('div', { className: 'card' }, make('h3', { textContent: title }), make('p', { textContent: hint }), ...children);
  const noteList = (list, detail) => make('ul', { className: 'link-list' }, ...list.map(j => make('li', {}, linkButton(j, detail(j)))));
  const biggest = Math.max(...clusters.map(c => c.count));
  const armBars = clusters.map((c, k) => {
    const row = make('button', { type: 'button', className: 'bar-row' }, make('span', { textContent: c.name }), make('span', {}, make('div', { className: 'bar' })), make('b', { textContent: String(c.count) }));
    row.style.setProperty('--c', clusterColor(clusters, k));
    row.querySelector('.bar').style.width = `${Math.max(4, c.count / biggest * 100)}%`;
    row.addEventListener('click', () => { closeModal(); go({ arm: k }); });
    return row;
  });
  body.replaceChildren(
    make('div', { className: 'stat-grid' },
      stat(N.toLocaleString(), 'notes'), stat(edges.length.toLocaleString(), 'links'),
      stat((N ? 2 * edges.length / N : 0).toFixed(1), 'links per note'), stat(words.toLocaleString(), 'words')),
    ...[activityCard()].filter(Boolean),
    make('div', { className: 'insight-cols' },
      card('Hubs', 'Your most connected notes: the bright stars with spikes.', noteList(hubs, j => plural(near[j].length, 'link'))),
      card('Recently updated', 'What you’ve been working on.', noteList(recent, j => fmtDate(nodes[j].updated))),
      card('Orphans', orphans.length ? `${plural(orphans.length, 'note')} with no links. Linking them pulls them into the galaxy.` : 'Every note is linked to something. Nice.', noteList(orphans.slice(0, 10), j => clusters[nodes[j].cluster].name)),
      card('Arms', 'Notes per arm. Click one to fly there.', ...armBars)),
  );
  $('insights').hidden = false;
  $('insights').querySelector('[data-close]').focus();
}
function closeModal() { $('insights').hidden = true; $('help').hidden = true; $('settings').hidden = true; if (!$('ask').hidden) closeAsk(); }
$('insights-body').addEventListener('click', event => { if (event.target.closest('.link-item')) closeModal(); });
document.querySelectorAll('.modal-wrap').forEach(wrap => {
  wrap.addEventListener('pointerdown', event => { if (event.target === wrap) closeModal(); });
  wrap.querySelector('[data-close]').addEventListener('click', closeModal);
});
$('btn-insights').addEventListener('click', openInsights);
$('brand').addEventListener('click', openInsights);
$('btn-help').addEventListener('click', () => { $('help').hidden = false; $('help').querySelector('[data-close]').focus(); });
// Settings: the galaxy's orbit (time) and speed, a random note and the cinematic tour
function openSettings() { $('settings').hidden = false; $('settings').querySelector('[data-close]').focus(); }
$('btn-settings').addEventListener('click', openSettings);

// ---- view controls ----
$('c-in').addEventListener('click', () => universe.zoomBy(0.7));
$('c-out').addEventListener('click', () => universe.zoomBy(1.4));
$('c-reset').addEventListener('click', resetView);
function resetView() {
  if (!atTop()) go({}); else universe.resetView();
}
// ---- time, grid, clean view, where you are ----
function renderTime(rate) {
  const running = rate > 0;
  const button = $('c-time');
  button.setAttribute('aria-pressed', String(running));
  button.replaceChildren(icon(running ? 'pause' : 'play'));
  button.title = running ? 'Pause time (Space)' : 'Resume time (Space)';
  button.setAttribute('aria-label', running ? 'Pause time' : 'Resume time');
  const speed = $('c-speed');
  speed.textContent = `${running ? rate : universe.resumeRate}×`;
  speed.classList.toggle('paused', !running);
}
renderTime(universe.timeRate);
$('c-time').addEventListener('click', () => universe.toggleTime());
// Mouse clicks don't leave focus on the view buttons, so Space keeps controlling time.
$('controls').addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
$('set-orbit').addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
$('c-speed').addEventListener('click', event => (event.shiftKey ? universe.slower() : universe.cycleSpeed()));
$('c-speed').addEventListener('contextmenu', event => { event.preventDefault(); universe.slower(); });
function setGrid(on) {
  universe.setGrid(on);
  $('c-grid').setAttribute('aria-pressed', String(on));
}
$('c-grid').addEventListener('click', () => setGrid(!universe.grid));
function startTour() {
  if (!universe.webgl) return;
  closeReader();
  universe.startTour();
}
$('btn-tour').addEventListener('click', () => { closeModal(); startTour(); });
let uiHidden = false;
function toggleUI() {
  uiHidden = !uiHidden;
  document.body.classList.toggle('ui-hidden', uiHidden);
  universe.setLabels(!uiHidden);
  applyInset();
  if (uiHidden) toast('Clean view. Press U to bring the interface back.', 2400);
}
const SCALE_NAMES = { space: 'Deep space', galaxy: 'Galaxy', arm: 'Spiral arm', core: 'Galactic core', hole: 'Black hole', system: 'Star system' };
let whereKey = '';
function renderWhere() {
  const w = universe.where();
  const key = JSON.stringify(w);
  if (key === whereKey) return;
  whereKey = key;
  $('where-scale').textContent = SCALE_NAMES[w.scale] || '';
  const name = $('where-name');
  const dot = k => { const d = make('span', { className: 'arm-dot' }); d.style.setProperty('--c', clusterColor(clusters, k)); return d; };
  if (w.scale === 'system') {
    const planets = Math.min(8, nodes[w.note].sections.length);
    name.replaceChildren(dot(w.cluster), `${nodes[w.note].title}${planets ? ` · ${plural(planets, 'planet')}` : ''}`);
  } else if (w.scale === 'arm') name.replaceChildren(dot(w.cluster), clusters[w.cluster].name);
  else name.textContent = {
    space: 'Click your galaxy to fly back in',
    galaxy: `${plural(N, 'note')} · ${plural(clusters.length, 'arm')}`,
    core: 'Press B to fly to the black hole',
    hole: 'Light from the far side bends around it',
  }[w.scale] || '';
}
if (universe.webgl) { renderWhere(); setInterval(renderWhere, 250); } else $('where').hidden = true;
const QUALITY = ['auto', 'high', 'low'];
let quality = store.get('quality', 'auto');
function setQuality(q) {
  quality = QUALITY.includes(q) ? q : 'auto';
  universe.setQuality(quality);
  $('c-quality').title = `Quality: ${quality[0].toUpperCase() + quality.slice(1)}`;
  store.set('quality', quality);
}
setQuality(quality);
$('c-quality').addEventListener('click', () => {
  setQuality(QUALITY[(QUALITY.indexOf(quality) + 1) % QUALITY.length]);
  toast(`Quality: ${quality === 'auto' ? 'automatic' : quality}`, 1400);
});
$('c-full').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => toast('Full screen isn’t allowed here.'));
});

// ---- keyboard ----
document.addEventListener('keydown', event => {
  const typing = event.target.matches?.('input, textarea, [contenteditable="true"]');
  const modalOpen = !$('insights').hidden || !$('help').hidden || !$('ask').hidden || !$('settings').hidden;
  if ((event.key === 'k' || event.key === 'K') && (event.ctrlKey || event.metaKey)) { event.preventDefault(); openPalette(); return; }
  if (universe.touring) { universe.stopTour(); if (event.key === 'c' || event.key === 'C' || event.key === 'Escape') { event.preventDefault(); return; } }
  if (!typing && !modalOpen && $('palette').hidden && !event.ctrlKey && !event.metaKey && !event.altKey && /^[1-3]$/.test(event.key)) {
    showView(TAB_VIEWS[Number(event.key) - 1]); return;
  }
  if (event.key === 'Escape') {
    if (!$('palette').hidden) { closePalette(); return; }
    if (modalOpen) { closeModal(); return; }
    if (view === 'schoolwork' && schoolBack()) return;
    if (view !== 'galaxy') { showView('galaxy'); return; }
    if (pathFrom !== null || activePath) { clearPath(); return; }
    if (current !== null) { closeReader(); return; }
    if (!$('home').hidden) { showHome(false); return; }
    if (!atTop()) { up(); return; }
    if (!$('timeline').hidden) { toggleTimeline(false); return; }
    return;
  }
  if (typing || modalOpen || !$('palette').hidden || event.ctrlKey || event.metaKey) return;
  if (view !== 'galaxy') {   // the galaxy's own keys wait until it's back in view
    if (event.key === '/') { event.preventDefault(); openPalette(); } else if (event.key === '?') $('help').hidden = false;
    return;
  }
  if (event.altKey && event.key === 'ArrowLeft') { step(-1); event.preventDefault(); return; }
  if (event.altKey && event.key === 'ArrowRight') { step(1); event.preventDefault(); return; }
  if (event.altKey) return;
  const key = event.key;
  if (key === '/') { event.preventDefault(); openPalette(); }
  else if (key === '?') { $('help').hidden = false; }
  else if (key === 't' || key === 'T') toggleTimeline();
  else if (key === 'i' || key === 'I') openInsights();
  else if (key === 'a' || key === 'A') { event.preventDefault(); openAsk(); }
  else if (key === 'n' || key === 'N') showHome($('home').hidden);
  else if (key === 's' || key === 'S') surprise();
  else if (key === 'h' || key === 'H' || key === 'Home') resetView();
  else if (key === 'r' || key === 'R') universe.toggleTime();
  else if (key === '.' || key === '>') universe.faster();
  else if (key === ',' || key === '<') universe.slower();
  else if (key === 'g' || key === 'G') setGrid(!universe.grid);
  else if (key === 'b' || key === 'B') universe.flyToCore();
  else if (key === 'o' || key === 'O') universe.flyOut();
  else if (key === 'u' || key === 'U') toggleUI();
  else if (key === 'c' || key === 'C') startTour();
  else if (key === 'f' || key === 'F') { if (current !== null) universe.focusNote(current); }
  else if (key === 'p' || key === 'P') { if (current !== null) startPath(current); }
  else if (key === '+' || key === '=') universe.zoomBy(0.7);
  else if (key === '-' || key === '_') universe.zoomBy(1.4);
  else if (key === ' ' && !event.target.closest?.('button, [role="slider"]')) {
    event.preventDefault();
    if (!$('timeline').hidden) play(); else universe.toggleTime();
  }
  else if ((key === '[' || key === ']') && current !== null) stepNeighbor(key === ']' ? 1 : -1);
});

// [ and ] walk through the links of the note you started from, one neighbour at a time.
let stepAnchor = null, stepIndex = -1;
function stepNeighbor(delta) {
  if (stepAnchor === null || anchorList(stepAnchor)[stepIndex] !== current) { stepAnchor = current; stepIndex = delta > 0 ? -1 : 0; }
  const list = anchorList(stepAnchor);
  if (!list.length) { toast('This note has no links yet.'); return; }
  stepIndex = (stepIndex + delta + list.length) % list.length;
  open(list[stepIndex]);
  toast(`${stepIndex + 1} of ${list.length} linked to “${nodes[stepAnchor].title}”`, 1600);
}
function anchorList(i) {
  if (i === null) return [];
  return near[i].slice().sort((a, b) => nodes[a].title.localeCompare(nodes[b].title));
}

// ---- start: the galaxy, or a tab named in the address (?view=today) ----
document.body.dataset.view = 'galaxy';
if (TAB_VIEWS.includes(params.get('view')) || params.get('view') === 'courses') showView(params.get('view'));

// ---- deep link (#note=path) ----
// Home opens once the galaxy has drawn itself in, unless the link names a note or you turned it off.
const hashMatch = location.hash.match(/^#note=(.+)$/);
let linked;
try { linked = hashMatch ? byPath.get(decodeURIComponent(hashMatch[1])) : undefined; } catch { linked = undefined; }
if (linked !== undefined) setTimeout(() => open(linked), reducedMotion ? 0 : 4600);
else if (store.get('homeOnStart', true)) setTimeout(() => { if (current === null && !homeWanted) showHome(true); }, reducedMotion ? 0 : 4600);
if (!store.get('seenHelp', false) && !params.has('still')) {
  setTimeout(() => toast('Drag to orbit · scroll to zoom · click a star to read · Space pauses time', 5200), reducedMotion ? 400 : 5600);
  store.set('seenHelp', true);
}
