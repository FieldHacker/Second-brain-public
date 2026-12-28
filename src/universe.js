// The living map: builds the universe from the notes, runs the camera and the clock, animation,
// picking and labels, and turns app state (selection, search, path, filters, timeline) into what
// each star, arc and planet shows.
import { createRenderer } from './renderer.js';
import {
  layoutGalaxy, starField, nebulaField, distantGalaxies, spiralPoint, seeded, hashString, GALAXY,
  POP, STAR_STRIDE, NEBULA_STRIDE, GALAXY_STRIDE,
} from './layout.js';
import {
  clamp, mix, smoothstep, easeInOut, hexToLinear, galaxyToWorld, cameraFrame, projectPoint, projectLensed,
  rayToPlane, add, sub, scale, length, cross, normalize,
} from './math.js';

export const PALETTE = ['#5cc8ff', '#b48cff', '#ffb84d', '#ff6f9c', '#4fe3a8', '#7f8cff', '#ff8f5e', '#d7e0ea'];
export const OTHER_COLOR = '#a3afbf';
export const RS = 0.08;                          // the central black hole's Schwarzschild radius
export const TIME_RATES = [0, 1, 4, 16, 64];     // simulation speeds; 0 is paused
const DEFAULT_VIEW = { yaw: 0.62, pitch: 0.52, dist: 25, target: [0, 0, 0] };
const FOV = 40 * Math.PI / 180;
const MIN_DIST = 0.12, MAX_DIST = 700;
const SPIN = 2 * Math.PI / 720;                  // the galaxy's turn per simulated second: once in 12 minutes at 1x
const STAR_COUNT = 200000, NEBULA_COUNT = 420, GALAXY_COUNT = 72;
const STAR_LIGHT = 150000;   // the star count the brightness was tuned for; more stars share the same light
// The bulge's glow: Gaussian widths across and up (world units), the hollow around the hole, brightness.
const BULGE = { bulge: [1.75, 1.0], core: [0.6, 0.42], hole: 0.3, amp: [0.125, 0.45] };
const kOf = sigma => 1 / (2 * sigma * sigma);
const BULGE_K = [kOf(BULGE.bulge[0]), kOf(BULGE.bulge[1]), kOf(BULGE.core[0]), kOf(BULGE.core[1])];

// What the galaxy's own stars look like, by population.
const POP_LOOK = {
  [POP.BULGE]: { colors: ['#ffd29a', '#ffb877', '#ffe1bb'], gain: 0.42 },
  [POP.DISK]: { colors: ['#fff0dc', '#ffdcb2', '#e2e9ff'], gain: 0.5 },
  [POP.ARM]: { colors: ['#d4e1ff', '#aac4ff', '#eef3ff'], gain: 0.6 },
  [POP.HALO]: { colors: ['#ffd9ad', '#ffe6c8'], gain: 0.45 },
  [POP.GLOBULAR]: { colors: ['#ffe0b8', '#fff0d8'], gain: 0.6 },
  [POP.GIANT]: { colors: ['#a9c6ff', '#9dbbff', '#ffb38c'], gain: 0.9 },
};
const NEBULA_LOOK = [['#ff4f7d', '#ff6d9b', '#ff8a7a'], ['#6f9bff', '#8fb3ff']];
// Planets: the inner ones rocky, then gas giants, then ice giants.
const ROCKY = ['#b59a7a', '#8f9298', '#c27b5a', '#a8a08c', '#9c6b4e'];
const GAS = ['#d9b98c', '#e3c9a0', '#c99d76', '#d8c2a8'];
const ICE = ['#8fc4e8', '#7fb0dd', '#a6d4e6'];

export function clusterColor(clusters, k) {
  return clusters[k]?.name === 'Other' ? OTHER_COLOR : PALETTE[k % PALETTE.length];
}

export function createUniverse(container, graph, options = {}) {
  const { onSelect, onHover, onClusterClick, onFps, onRender, reducedMotion = false, newSince = 0 } = options;
  const doc = container.ownerDocument, win = doc.defaultView;
  const { nodes, edges, clusters } = graph;
  const n = nodes.length;

  // ---- DOM ----
  const canvas = doc.createElement('canvas');
  canvas.className = 'universe-gl';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', options.label || 'Your notes as a spiral galaxy. Drag to rotate, scroll to zoom, click a star to open a note.');
  const overlay = doc.createElement('canvas');
  overlay.className = 'universe-labels';
  overlay.setAttribute('aria-hidden', 'true');
  container.append(canvas, overlay);
  const ctx = overlay.getContext('2d');

  // ---- layout and colours ----
  // Solar systems (groups.js): with them the map shows arms first, then an arm's groups, then notes.
  const G = options.groups || null;
  const groupOf = G?.groupOf || null;
  const { positions, arms, extent } = layoutGalaxy(nodes, edges, clusters, { iterations: n > 1500 ? 170 : 260, groupOf });
  // The whole galaxy in view; portrait screens step back so its width still fits.
  const home = () => ({ ...DEFAULT_VIEW, target: [0, 0, 0], dist: DEFAULT_VIEW.dist * Math.pow(extent, 0.75) * Math.pow(Math.max(1, 1.25 * cssH / Math.max(1, cssW)), 0.6) });
  const near = Array.from({ length: n }, () => []);
  edges.forEach(([a, b]) => { near[a].push(b); near[b].push(a); });
  const degree = near.map(list => list.length);
  const maxDegree = Math.max(1, ...degree);
  const hubCut = Math.max(4, [...degree].sort((a, b) => b - a)[Math.max(0, Math.min(Math.floor(n * 0.06), 40) - 1)] || 0);
  const colorHex = nodes.map(node => clusterColor(clusters, node.cluster));
  const colorLin = colorHex.map(hexToLinear);
  const position = i => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
  // links first; length adds up to 3 (about 1 at 2,700 words), so in a vault with few links, like imported
  // chats, the long notes are the ones that get labels
  const importance = degree.map((d, i) => d + Math.min(3, Math.log10(1 + (nodes[i].words || 0) / 300)));
  const rankByImportance = [...nodes.keys()].sort((a, b) => importance[b] - importance[a] || nodes[b].updated - nodes[a].updated);
  const igniteOrder = new Float32Array(n);
  rankByImportance.forEach((i, r) => { igniteOrder[i] = r / Math.max(1, n - 1); });

  // Big vaults: thousands of overlapping halos would wash the sky out, so ordinary stars and arcs
  // get fainter as the count grows while hubs keep their shine.
  const crowd = clamp(Math.sqrt(90 / Math.max(1, n)), 0.2, 1);
  // ...and the whole crowd of notes dims a little more, so it doesn't wash out over the star field
  const noteGain = clamp(0.35 + 0.65 * Math.sqrt(150 / Math.max(1, n)), 0.5, 1);
  // In a crowd, ordinary notes are drawn as small points and only hubs keep a big glow.
  const noteSize = i => {
    const hubness = Math.sqrt(degree[i] / maxDegree);
    return (0.048 + 0.03 * Math.sqrt(degree[i])) * mix(mix(0.32, 1, crowd), 1, hubness * hubness);
  };
  const minPx = mix(1.2, 1.7, crowd);
  const linkCrowd = clamp(Math.sqrt(140 / Math.max(1, edges.length)), 0.12, 1);
  function buildStatics() {
    const notes = new Float32Array(n * 10);
    for (let i = 0; i < n; i++) {
      const hubness = Math.sqrt(degree[i] / maxDegree);
      const size = noteSize(i);
      const bright = (1.05 + 0.75 * hubness) * mix(crowd * 0.45, 1, hubness * hubness);
      const kind = degree[i] >= hubCut ? 2 : 1;
      notes.set([...position(i), ...colorLin[i], size, bright, (hashString(nodes[i].path) % 1000) / 1000, kind], i * 10);
    }
    // the galaxy's own stars
    const raw = starField(arms, STAR_COUNT, 11);
    const stars = new Float32Array(STAR_COUNT * 10);
    const looks = Object.fromEntries(Object.entries(POP_LOOK).map(([k, v]) => [k, { gain: v.gain, colors: v.colors.map(hexToLinear) }]));
    const armTint = arms.map(arm => hexToLinear(clusterColor(clusters, arm.cluster)));
    const rng = seeded(5);
    for (let p = 0; p < STAR_COUNT; p++) {
      const r = p * STAR_STRIDE, o = p * 10;
      const pop = raw[r + 5], arm = raw[r + 6];
      const look = looks[pop];
      const c = look.colors[Math.floor(rng() * look.colors.length)];
      const t = pop === POP.ARM && arm >= 0 ? 0.12 + 0.3 * rng() : 0;
      stars[o] = raw[r]; stars[o + 1] = raw[r + 1]; stars[o + 2] = raw[r + 2];
      for (let k = 0; k < 3; k++) stars[o + 3 + k] = t ? mix(c[k], armTint[arm][k], t) : c[k];
      stars[o + 6] = (pop === POP.BULGE ? 0.0065 : 0.0105) * raw[r + 3];   // bulge stars are a finer grain
      stars[o + 7] = raw[r + 4] * look.gain;
      stars[o + 8] = rng();
      stars[o + 9] = 0;
    }
    // glowing gas along the arms
    const gas = nebulaField(arms, NEBULA_COUNT, 13);
    const nebulae = new Float32Array(NEBULA_COUNT * 10);
    const nebulaColors = NEBULA_LOOK.map(list => list.map(hexToLinear));
    for (let p = 0; p < NEBULA_COUNT; p++) {
      const r = p * NEBULA_STRIDE, o = p * 10;
      const kind = gas[r + 5], list = nebulaColors[kind];
      nebulae.set([gas[r], gas[r + 1], gas[r + 2], ...list[Math.floor(rng() * list.length)], gas[r + 3], gas[r + 4], rng(), 3], o);
    }
    const links = new Float32Array(edges.length * 12);
    edges.forEach(([a, b], e) => links.set([...position(a), ...position(b), ...colorLin[a], ...colorLin[b]], e * 12));
    const galaxies = distantGalaxies(GALAXY_COUNT, 29);
    return {
      notes: { count: n, statics: notes },
      stars: { count: STAR_COUNT, statics: stars },
      nebulae: { count: NEBULA_COUNT, statics: nebulae },
      links: { count: edges.length, statics: links },
      galaxies: { count: galaxies.length / GALAXY_STRIDE, statics: galaxies },
    };
  }
  const statics = buildStatics();

  // ---- renderer (null when WebGL2 is unavailable) ----
  let renderer = null, glError = null;
  function startRenderer() {
    try {
      renderer = createRenderer(canvas);
      if (renderer) renderer.setScene(statics);
      else glError = 'WebGL2 is not available in this browser.';
    } catch (error) {
      renderer = null;
      glError = String(error.message || error);
      console.error(error);
    }
  }
  startRenderer();
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); renderer = null; });
  canvas.addEventListener('webglcontextrestored', () => startRenderer());

  // ---- per-note / per-link animated state ----
  const noteState = new Float32Array(n * 4);           // visible, emphasis, ring, pulse
  const noteTarget = new Float32Array(n * 4);
  const linkState = new Float32Array(edges.length * 4); // visible, emphasis, flow speed, phase
  const linkTarget = new Float32Array(edges.length * 4);
  const linkRng = seeded(91);
  const linkPhase = edges.map(() => linkRng());
  const linkIdleFlow = edges.map(() => (linkRng() < 0.35 * linkCrowd ? 0.06 + 0.08 * linkRng() : 0));
  const born = new Float32Array(n).fill(-1);            // when a note last appeared (timeline "birth" flash)
  for (let i = 0; i < n; i++) noteState.set([0, 1, 0, 0], i * 4);

  const view = {
    selected: null, hovered: null, matches: null, path: null, pathEdges: null,
    hidden: new Set(), focusCluster: null, hoverCluster: null, cutoff: null,
    scope: null, hoverGroup: null,   // scope: {members: Set, mode: 'groups' | 'notes'}
  };
  // Note names and note hovering only once you've zoomed in to a group (or opened, searched or traced something).
  const showNotes = () => !G || view.selected !== null || !!view.matches || !!view.path || view.scope?.mode === 'notes';
  const isNew = nodes.map(node => newSince > 0 && node.updated > newSince);
  let gridOn = false, gridFade = 0, labelsOn = true;

  // ---- camera and clock ----
  const cam = { ...DEFAULT_VIEW, target: [0, 0, 0], fov: FOV };
  let flight = null;                                    // {from, to, start, duration, track}
  const velocity = { yaw: 0, pitch: 0 };
  let galaxyAngle = 0, lastInput = -1e9;
  let rateIndex = reducedMotion ? 0 : 1, resumeIndex = 1, simTime = 0;
  const shift = [0, 0], inset = { right: 0, bottom: 0 };
  let time = 0, last = null, introStart = null, introDone = reducedMotion;
  if (!reducedMotion) Object.assign(cam, { yaw: -0.42, pitch: 0.92, dist: 430 });
  if (options.camera) Object.assign(cam, options.camera);
  const rot = () => [Math.cos(galaxyAngle), Math.sin(galaxyAngle)];
  const worldOf = i => galaxyToWorld(position(i), rot());
  // The camera can keep a point of the galaxy centred while the galaxy turns: a note, or the
  // middle of a path or an arm. {local: point in the galaxy's own frame, note: index or null}
  let follow = null;
  const followPoint = () => galaxyToWorld(follow.local, rot());
  const centroid = list => scale(list.reduce((s, i) => add(s, position(i)), [0, 0, 0]), 1 / Math.max(1, list.length));
  const minDist = () => follow?.note != null ? MIN_DIST : Math.hypot(...cam.target) < 1 ? 0.6 : 0.2;

  function fly({ track = false, ...to }, duration = 1300) {
    const from = { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, target: [...cam.target] };
    const dest = { ...from, ...to, target: to.target ? [...to.target] : from.target };
    dest.yaw = from.yaw + Math.atan2(Math.sin(dest.yaw - from.yaw), Math.cos(dest.yaw - from.yaw));
    if (reducedMotion) { Object.assign(cam, dest); flight = null; return; }
    flight = { from, to: dest, start: performance.now(), duration, track };
  }

  // ---- sizes ----
  let cssW = 1, cssH = 1, dpr = 1;
  function resize() {
    const rect = container.getBoundingClientRect();
    cssW = Math.max(1, rect.width); cssH = Math.max(1, rect.height);
    dpr = Math.min(win.devicePixelRatio || 1, 2);
    for (const c of [canvas, overlay]) {
      const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    }
  }
  const sizeWatch = new win.ResizeObserver(resize);
  sizeWatch.observe(container);
  resize();
  if (reducedMotion && !options.camera) cam.dist = home().dist;

  // ---- quality ----
  let quality = 'auto', bgScale = 0.75, frameAvg = 16;
  const qualitySettings = () => quality === 'high' ? { bgScale: 1, steps: 170, levels: 6, stars: STAR_COUNT }
    : quality === 'low' ? { bgScale: 0.5, steps: 90, levels: 5, stars: Math.round(STAR_COUNT * 0.35) }
    : { bgScale, steps: Math.round(mix(100, 160, (bgScale - 0.5) / 0.5)), levels: 6, stars: Math.round(STAR_COUNT * mix(0.45, 1, (bgScale - 0.5) / 0.5)) };
  function adaptQuality(dt) {
    frameAvg = mix(frameAvg, dt * 1000, 0.05);
    if (quality !== 'auto') return;
    if (frameAvg > 24 && bgScale > 0.5) { bgScale = Math.max(0.5, bgScale - 0.05); frameAvg = 18; }
    else if (frameAvg < 13 && bgScale < 1) { bgScale = Math.min(1, bgScale + 0.025); frameAvg = 16; }
  }

  // ---- the open note's star system: its sections orbit it as planets ----
  const system = {
    note: null, spec: null, fade: 0, count: 0, hover: -1, screen: [],
    planets: new Float32Array(32), looks: new Float32Array(32), orbits: new Float32Array(32), rings: new Float32Array(32),
    center: [0, 0, 0], axisU: [1, 0, 0], axisV: [0, 0, 1], sunColor: [1, 1, 1], orbitColor: [1, 1, 1],
  };
  function systemSpec(i) {
    const node = nodes[i];
    const rng = seeded(hashString(node.path) ^ 0x51a7);
    const titles = (node.sections || []).slice(0, 8);
    const count = titles.length;
    const tilt = 0.1 + 0.32 * rng(), turn = rng() * Math.PI * 2;
    const normal = [Math.sin(tilt) * Math.cos(turn), Math.cos(tilt), Math.sin(tilt) * Math.sin(turn)];
    const U = normalize(cross(normal, [0, 0, 1])), V = cross(normal, U);
    const tint = colorLin[i];
    const kindOf = k => count <= 2 ? k : k < Math.ceil(count * 0.4) ? 0 : k < Math.ceil(count * 0.8) ? 1 : 2;
    const planets = titles.map((title, k) => {
      const h = hashString(`${title}#${k}`);
      const kind = kindOf(k);
      const f = (h % 997) / 997;
      const pick = list => hexToLinear(list[(h >>> 4) % list.length]);
      const color = kind === 0 ? pick(ROCKY) : kind === 1 ? pick(GAS).map((v, c) => mix(v, tint[c], 0.38)) : pick(ICE);
      const a = 0.055 + 0.032 * k;
      // some giants get rings, tilted off the orbit plane
      const ringed = (kind === 1 && (h >>> 6) % 10 < 5) || (kind === 2 && (h >>> 6) % 10 < 3);
      const tiltDir = ((h >>> 3) % 628) / 100, tiltBy = 0.15 + ((h >>> 9) % 35) / 100;
      const sideways = add(scale(U, Math.cos(tiltDir)), scale(V, Math.sin(tiltDir)));
      const ringAxis = normalize(add(scale(normal, Math.cos(tiltBy)), scale(sideways, Math.sin(tiltBy))));
      return {
        title, kind, color, a, seed: ((h >>> 10) % 1000) / 1000, ringAxis, ringOuter: ringed ? 2 + ((h >>> 12) % 50) / 100 : 0,
        radius: kind === 0 ? 0.0045 + 0.0035 * f : kind === 1 ? 0.0095 + 0.006 * f : 0.0075 + 0.003 * f,
        phase: rng() * Math.PI * 2, period: 26 * Math.pow(a / 0.055, 1.5),
      };
    });
    return { count, U, V, planets };
  }
  function updateSystem(dt) {
    const k = reducedMotion ? 1 : 1 - Math.exp(-dt * 4);
    const sel = view.selected;
    // the open note's planets show whenever the camera is close to it, followed or not
    const gap = sel !== null && frame ? length(sub(frame.eye, worldOf(sel))) : Infinity;
    const want = sel !== null && sel === system.note ? 1 - smoothstep(2.3, 4.3, gap) : 0;
    system.fade += (want - system.fade) * k;
    if (sel !== system.note && system.fade < 0.02) {
      system.note = sel;
      system.spec = sel === null ? null : systemSpec(sel);
      system.fade = 0;
    }
    const spec = system.spec;
    system.count = spec && system.fade > 0.003 ? spec.count : 0;
    if (!system.count) return;
    const r = rot();
    const c = worldOf(system.note);
    const U = galaxyToWorld(spec.U, r), V = galaxyToWorld(spec.V, r);
    system.center = c; system.axisU = U; system.axisV = V;
    const tint = colorLin[system.note];
    system.sunColor = tint.map(v => mix(v, 1, 0.55) * 1.15);
    system.orbitColor = tint.map(v => mix(v, 1, 0.5));
    system.planets.fill(0); system.orbits.fill(0); system.rings.fill(0);
    spec.planets.forEach((pl, j) => {
      const phi = pl.phase + simTime * 2 * Math.PI / pl.period;
      const cs = Math.cos(phi) * pl.a, sn = Math.sin(phi) * pl.a;
      system.planets.set([c[0] + U[0] * cs + V[0] * sn, c[1] + U[1] * cs + V[1] * sn, c[2] + U[2] * cs + V[2] * sn, pl.radius], j * 4);
      system.looks.set([...pl.color, pl.kind + pl.seed * 0.999], j * 4);
      system.rings.set([...galaxyToWorld(pl.ringAxis, r), pl.ringOuter], j * 4);
      const wrapped = ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      system.orbits.set([pl.a, 0.55 * system.fade, system.hover === j ? 1 : 0, wrapped], j * 4);
    });
  }

  // ---- state targets from the view ----
  function computeTargets() {
    const sel = view.selected, hov = view.hovered;
    const selNear = sel === null ? null : new Set(near[sel]);
    const hovNear = hov === null ? null : new Set(near[hov]);
    const pathSet = view.path ? new Set(view.path) : null;
    const focus = view.focusCluster ?? view.hoverCluster;
    for (let i = 0; i < n; i++) {
      const c = nodes[i].cluster;
      let visible = view.hidden.has(c) ? 0 : 1;
      if (view.cutoff !== null && nodes[i].created > view.cutoff) visible = 0;
      let emphasis = 1, ring = 0, pulse = isNew[i] ? 0.55 : 0;
      if (pathSet) {
        emphasis = pathSet.has(i) ? 2.2 : 0.14;
        pulse = 0;
        if (i === view.path[0] || i === view.path[view.path.length - 1]) ring = 1;
      } else if (view.matches) {
        const hit = view.matches.has(i);
        emphasis = hit ? 2 : 0.12;
        pulse = hit ? 1 : 0;
        if (sel === i) ring = 1;
      } else if (sel !== null) {
        emphasis = i === sel ? 2.3 : selNear.has(i) ? 1.55 : 0.2;
        if (i === sel) ring = system.note === sel && system.fade > 0.35 ? 0 : 1;
        pulse = 0;
      } else if (hov !== null) {
        emphasis = i === hov ? 2.1 : hovNear.has(i) ? 1.45 : 0.55;
      } else if (view.hoverGroup !== null) {
        emphasis = groupOf[i] === view.hoverGroup ? 2 : view.scope && !view.scope.members.has(i) ? 0.15 : c === focus ? 0.6 : 0.2;
      } else if (view.scope) {
        emphasis = view.scope.members.has(i) ? 1.45 : c === focus ? 0.3 : 0.14;
      } else if (focus !== null) {
        emphasis = c === focus ? 1.35 : 0.22;
      }
      if (hov === i && ring < 0.6 && !(i === system.note && system.fade > 0.35)) ring = 0.6;
      if (born[i] >= 0 && time - born[i] < 1.6) pulse = Math.max(pulse, 1.4);
      noteTarget.set([visible, emphasis, ring, pulse], i * 4);
    }
    edges.forEach(([a, b], e) => {
      const visible = Math.min(noteTarget[a * 4], noteTarget[b * 4]);
      let emphasis = 1, flow = linkIdleFlow[e];
      if (view.pathEdges) {
        const on = view.pathEdges.has(e);
        emphasis = on ? 2.6 : 0.12; flow = on ? 0.55 : 0;
      } else if (view.matches) {
        const both = view.matches.has(a) && view.matches.has(b);
        emphasis = both ? 1.7 : 0.18; flow = both ? 0.3 : 0;
      } else if (sel !== null) {
        const on = a === sel || b === sel;
        emphasis = on ? 2.2 : 0.25; flow = on ? 0.38 : 0;
      } else if (hov !== null) {
        const on = a === hov || b === hov;
        emphasis = on ? 1.9 : 0.6; flow = on ? 0.34 : flow * 0.5;
      } else if (view.hoverGroup !== null) {
        const inside = groupOf[a] === view.hoverGroup && groupOf[b] === view.hoverGroup;
        emphasis = inside ? 1.8 : 0.2; flow = inside ? 0.3 : 0;
      } else if (view.scope) {
        const inside = view.scope.members.has(a) && view.scope.members.has(b);
        emphasis = inside ? 1.5 : 0.15; flow = inside ? 0.18 : 0;
      } else if (focus !== null) {
        const inside = nodes[a].cluster === focus && nodes[b].cluster === focus;
        emphasis = inside ? 1.5 : 0.25; flow = inside ? 0.18 : 0;
      }
      linkTarget.set([visible, emphasis, flow, linkPhase[e]], e * 4);
    });
  }
  computeTargets();

  // Intro ignition: hubs light first, then the rest, then the dust.
  function introVisibility(i) {
    if (introDone || introStart === null) return 1;
    const t = (time - introStart) - 2.4 - igniteOrder[i] * 2.4;
    return clamp(t / 0.6, 0, 1);
  }

  function animateState(dt) {
    const k = 1 - Math.exp(-dt * 7);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      const vis = noteTarget[o] * introVisibility(i);
      noteState[o] += (vis - noteState[o]) * k;
      noteState[o + 1] += (noteTarget[o + 1] - noteState[o + 1]) * k;
      noteState[o + 2] += (noteTarget[o + 2] - noteState[o + 2]) * k;
      noteState[o + 3] += (noteTarget[o + 3] - noteState[o + 3]) * k;
    }
    for (let e = 0; e < edges.length; e++) {
      const o = e * 4, [a, b] = edges[e];
      const vis = Math.min(noteState[a * 4], noteState[b * 4]) * (linkTarget[o] > 0 ? 1 : 0);
      linkState[o] = vis;
      linkState[o + 1] += (linkTarget[o + 1] - linkState[o + 1]) * k;
      linkState[o + 2] = linkTarget[o + 2];
      linkState[o + 3] = linkTarget[o + 3];
    }
  }

  // ---- arms (galaxy shader uniforms) ----
  const armParams = new Float32Array(32), armColors = new Float32Array(24);
  const armLight = arms.map(() => 1);
  const shown = new Float32Array(clusters.length);
  function updateArms(dt) {
    const k = 1 - Math.exp(-dt * 5);
    const focus = view.focusCluster ?? view.hoverCluster;
    shown.fill(0);
    for (let i = 0; i < n; i++) shown[nodes[i].cluster] += noteState[i * 4];
    arms.forEach((arm, a) => {
      const hidden = view.hidden.has(arm.cluster);
      const dim = focus !== null && focus !== arm.cluster ? 0.35 : 1;
      const grown = mix(0.07, 1, Math.pow(Math.min(1, shown[arm.cluster] / Math.max(1, clusters[arm.cluster].count)), 0.6));
      armLight[a] += ((hidden ? 0 : dim * grown) - armLight[a]) * k;
      const share = Math.sqrt((clusters[arm.cluster]?.count || 1) / Math.max(1, ...clusters.map(c => c.count)));
      armParams.set([arm.angle, arm.rOut, (0.75 + 0.35 * share) * armLight[a], focus === arm.cluster ? 1 : 0], a * 4);
      armColors.set(hexToLinear(clusterColor(clusters, arm.cluster)).map((v, i) => mix(v, [0.78, 0.84, 1][i], 0.35) * 0.8), a * 3);
    });
  }

  // ---- projection for picking and labels ----
  let frame = null, prevFrame = null;
  const screen = new Array(n).fill(null);
  function projectAll() {
    for (let i = 0; i < n; i++) {
      if (noteState[i * 4] < 0.05) { screen[i] = null; continue; }
      const p = projectLensed(frame, worldOf(i), RS);
      if (!p || p.occlusion < 0.3 || p.x < -40 || p.y < -40 || p.x > cssW + 40 || p.y > cssH + 40) { screen[i] = null; continue; }
      const focalPx = (cssH / 2) / frame.tanHalf;
      const cap = degree[i] >= hubCut ? 9 : 6.5;
      const r = clamp(noteSize(i) * focalPx / p.distance, minPx, cap) * (1 + 0.45 * noteState[i * 4 + 2]);
      screen[i] = { x: p.x, y: p.y, r, distance: p.distance };
    }
    system.screen = [];
    if (system.count && system.fade > 0.2) {
      const focalPx = (cssH / 2) / frame.tanHalf;
      for (let j = 0; j < system.count; j++) {
        const pos = [system.planets[j * 4], system.planets[j * 4 + 1], system.planets[j * 4 + 2]];
        const p = projectPoint(frame, pos);
        system.screen[j] = p && { x: p.x, y: p.y, r: system.planets[j * 4 + 3] * focalPx / p.w };
      }
    }
  }
  function pickPlanet(x, y) {
    let best = -1, bestD = Infinity;
    system.screen.forEach((s, j) => {
      if (!s) return;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < Math.max(9, s.r * 1.4 + 4) && d < bestD) { bestD = d; best = j; }
    });
    return best;
  }
  // Far out, the galaxy is one object: clicking it flies home.
  function galaxyOnScreen(x, y) {
    const c = projectPoint(frame, [0, 0, 0]);
    if (!c) return false;
    const radius = 24 * ((cssH / 2) / frame.tanHalf) / cam.dist;
    return Math.hypot(c.x - x, c.y - y) < Math.max(30, radius);
  }

  function pick(x, y) {
    if (cam.dist > 80) return null;
    let best = null, bestScore = Infinity;
    for (let i = 0; i < n; i++) {
      const s = screen[i];
      if (!s || noteState[i * 4 + 1] < 0.3) continue;
      const d = Math.hypot(s.x - x, s.y - y);
      const reach = Math.max(10, s.r * 2.4);
      if (d > reach) continue;
      const score = d / reach - noteState[i * 4 + 1] * 0.1;
      if (score < bestScore) { bestScore = score; best = i; }
    }
    return best;
  }
  let groupBoxes = [];
  function pickGroup(x, y) {
    return groupBoxes.find(b => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)?.group ?? null;
  }
  let clusterBoxes = [];
  function pickCluster(x, y) {
    return clusterBoxes.find(b => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)?.cluster ?? null;
  }

  // ---- labels ----
  const FONT = '"Segoe UI Variable Text", "Segoe UI", -apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif';
  function drawLabels() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    const boxes = [];
    const overlaps = b => boxes.some(o => b.x0 < o.x1 && b.x1 > o.x0 && b.y0 < o.y1 && b.y1 > o.y0);
    // UI panels count as taken space, so names never hide underneath them.
    const panels = options.occluders?.() || [];
    boxes.push(...panels);
    const introFade = introDone ? 1 : clamp((time - (introStart ?? 0) - 4.2) / 1.2, 0, 1);
    if (!labelsOn) { clusterBoxes = []; return; }

    // From deep space the galaxy itself gets a name.
    const galaxyFade = smoothstep(65, 120, cam.dist);
    if (galaxyFade > 0.02) {
      const c = projectPoint(frame, [0, 0, 0]);
      if (c) {
        const radius = 20 * ((cssH / 2) / frame.tanHalf) / cam.dist;
        const y = c.y + Math.max(26, radius * 0.62);
        ctx.globalAlpha = galaxyFade;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.shadowColor = 'rgba(0,0,0,.85)';
        ctx.shadowBlur = 8;
        ctx.font = `600 12px ${FONT}`;
        ctx.letterSpacing = '3px';
        ctx.fillStyle = '#eef3ff';
        ctx.fillText('SECOND BRAIN', c.x, y);
        ctx.letterSpacing = '0px';
        ctx.font = `500 11px ${FONT}`;
        ctx.fillStyle = 'rgba(225,232,245,.66)';
        ctx.fillText(`${n} ${n === 1 ? 'note' : 'notes'} · ${clusters.length} ${clusters.length === 1 ? 'arm' : 'arms'}`, c.x, y + 16);
        ctx.textAlign = 'left';
        boxes.push({ x0: c.x - 70, x1: c.x + 70, y0: y - 10, y1: y + 24 });
      }
    }

    // Planet names when you're inside a note's star system.
    if (system.fade > 0.25 && system.spec) {
      system.screen.forEach((s, j) => {
        if (!s) return;
        const title = system.spec.planets[j].title;
        const text = title.length > 34 ? title.slice(0, 32) + '…' : title;
        const hovered = system.hover === j;
        ctx.font = `${hovered ? 600 : 500} ${hovered ? 12 : 11}px ${FONT}`;
        const w = ctx.measureText(text).width;
        const x = s.x + Math.max(4, s.r * 1.3) + 6, y = s.y;
        const box = { x0: x - 3, x1: x + w + 3, y0: y - 8, y1: y + 8 };
        if (box.x1 > cssW - 4 || box.x0 < 4 || box.y0 < 4 || box.y1 > cssH - 4 || overlaps(box)) return;
        boxes.push(box);
        ctx.globalAlpha = clamp((system.fade - 0.25) / 0.5, 0, 1) * (hovered ? 1 : 0.8);
        ctx.textBaseline = 'middle';
        ctx.shadowBlur = 0;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(3,5,14,.75)';
        ctx.strokeText(text, x, y + 0.5);
        ctx.fillStyle = hovered ? '#ffffff' : '#c9d4ea';
        ctx.fillText(text, x, y + 0.5);
      });
    }

    // Arm names at the outer tips.
    clusterBoxes = [];
    const armFade = clamp((cam.dist - 7) / 5, 0, 1) * introFade * (1 - smoothstep(70, 130, cam.dist));
    const rot = [Math.cos(galaxyAngle), Math.sin(galaxyAngle)];
    const seen = new Set();
    if (armFade > 0.02) arms.forEach((arm, a) => {
      if (seen.has(arm.cluster) || armLight[a] < 0.05) return;
      const name = clusters[arm.cluster].name.toUpperCase();
      ctx.font = `600 11px ${FONT}`;
      const w = ctx.measureText(name).width + name.length * 1.6;
      let spot = null;
      for (const reach of [1, 0.82, 0.64, 0.46]) {
        const r = GALAXY.rIn + (arm.rOut + 0.9 - GALAXY.rIn) * reach;
        const [x, z] = spiralPoint(arm, r, 0);
        const p = projectPoint(frame, galaxyToWorld([x, 0, z], rot));
        if (!p) continue;
        const box = { x0: p.x - w / 2 - 8, x1: p.x + w / 2 + 8, y0: p.y - 13, y1: p.y + 20, cluster: arm.cluster };
        if (box.x0 < 0 || box.x1 > cssW || box.y0 < 0 || box.y1 > cssH || overlaps(box)) continue;
        spot = { p, box };
        break;
      }
      if (!spot) return;
      seen.add(arm.cluster);
      const { p, box } = spot;
      boxes.push(box); clusterBoxes.push(box);
      const focused = (view.focusCluster ?? view.hoverCluster) === arm.cluster;
      ctx.globalAlpha = armFade * Math.min(1, armLight[a] + 0.15) * (focused ? 1 : 0.82);
      ctx.letterSpacing = '1.6px';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0,0,0,.85)';
      ctx.shadowBlur = 8;
      ctx.fillStyle = clusterColor(clusters, arm.cluster);
      ctx.fillText(name, p.x, p.y);
      ctx.letterSpacing = '0px';
      ctx.font = `500 10px ${FONT}`;
      ctx.fillStyle = 'rgba(225,232,245,.62)';
      ctx.fillText(`${clusters[arm.cluster].count} notes`, p.x, p.y + 13);
    });
    ctx.textAlign = 'left';
    ctx.letterSpacing = '0px';

    // Solar systems: each group of the arm in view, as a ring with its name.
    groupBoxes = [];
    if (G && view.focusCluster !== null && !showNotes()) drawGroups(boxes, overlaps, introFade);
    if (!showNotes()) { ctx.globalAlpha = 1; ctx.shadowBlur = 0; return; }

    // Note names, most important first, skipping any that would overlap.
    const pathSet = view.path ? new Set(view.path) : null;
    const selNear = view.selected === null ? null : new Set(near[view.selected]);
    const candidates = [];
    for (let i = 0; i < n; i++) {
      const s = screen[i];
      if (!s || noteState[i * 4] < 0.5) continue;
      let priority = -1;
      if (i === view.selected) priority = 1000;
      else if (i === view.hovered) priority = 950;
      else if (pathSet?.has(i)) priority = 900;
      else if (view.matches?.has(i)) priority = 700 + (view.matches.get(i) || 0);
      else if (selNear?.has(i)) priority = 600 + degree[i];
      else if (!pathSet && !view.matches && view.scope?.mode === 'notes' && view.scope.members.has(i)) priority = 300 + importance[i] * 10 - s.distance * 0.5;
      else if (!pathSet && !view.matches && noteState[i * 4 + 1] > 0.5) priority = importance[i] * 10 + (isNew[i] ? 5 : 0) - s.distance * 0.5;
      if (priority > -1) candidates.push([priority, i]);
    }
    candidates.sort((a, b) => b[0] - a[0]);
    const farFade = 1 - smoothstep(45, 85, cam.dist);
    const budget = farFade < 0.02 ? 0 : view.selected !== null || view.matches || view.path ? 60 : Math.round(clamp(6 + 260 / cam.dist, 10, 70));
    let drawn = 0;
    for (const [priority, i] of candidates) {
      if (drawn >= budget) break;
      const s = screen[i];
      const strong = priority >= 600;
      const size = priority >= 950 ? 13 : strong || degree[i] >= hubCut ? 12 : 11;
      ctx.font = `${priority >= 950 ? 600 : 500} ${size}px ${FONT}`;
      const title = nodes[i].title.length > 42 ? nodes[i].title.slice(0, 40) + '…' : nodes[i].title;
      const w = ctx.measureText(title).width;
      const x = s.x + s.r + 7, y = s.y;
      const box = { x0: x - 3, x1: x + w + 3, y0: y - size * 0.75, y1: y + size * 0.75 };
      if (box.x1 > cssW - 4 || box.x0 < 4 || box.y0 < 4 || box.y1 > cssH - 4) continue;
      if (priority < 900 ? overlaps(box) : panels.some(o => box.x0 < o.x1 && box.x1 > o.x0 && box.y0 < o.y1 && box.y1 > o.y0)) continue;
      boxes.push(box);
      drawn++;
      const alpha = (strong ? 1 : clamp(0.45 + 0.55 * noteState[i * 4 + 1], 0.4, 0.92)) * introFade * noteState[i * 4] * farFade;
      ctx.globalAlpha = alpha;
      ctx.textBaseline = 'middle';
      // a dark halo keeps names readable over bright parts of the galaxy
      ctx.shadowBlur = 0;
      ctx.lineJoin = 'round';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(3,5,14,.72)';
      ctx.strokeText(title, x, y + 0.5);
      ctx.shadowColor = 'rgba(0,0,0,.9)';
      ctx.shadowBlur = 6;
      ctx.fillStyle = priority >= 950 ? '#ffffff' : strong ? '#eef3ff' : '#d8e0ee';
      ctx.fillText(title, x, y + 0.5);
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
  }

  function drawGroups(boxes, overlaps, introFade) {
    const fade = introFade * (1 - smoothstep(45, 85, cam.dist));
    if (fade < 0.02) return;
    const color = clusterColor(clusters, view.focusCluster);
    const list = G.groups.filter(g => g.cluster === view.focusCluster && (!view.scope || g.members.some(i => view.scope.members.has(i))));
    const spots = [];
    for (const g of list) {
      let sx = 0, sy = 0, count = 0;
      for (const i of g.members) { const s = screen[i]; if (s) { sx += s.x; sy += s.y; count++; } }
      if (!count) continue;
      sx /= count; sy /= count;
      let spread = 0;
      for (const i of g.members) { const s = screen[i]; if (s) spread += (s.x - sx) ** 2 + (s.y - sy) ** 2; }
      spots.push({ g, x: sx, y: sy, r: clamp(Math.sqrt(spread / count) * 1.35 + 10, 16, Math.min(cssW, cssH) * 0.3) });
    }
    // the hovered one first, then the biggest
    spots.sort((a, b) => (b.g.id === view.hoverGroup) - (a.g.id === view.hoverGroup) || b.g.members.length - a.g.members.length);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const { g, x, y, r } of spots) {
      const hovered = g.id === view.hoverGroup;
      const name = g.name.length > 30 ? g.name.slice(0, 28) + '…' : g.name;
      ctx.font = `600 ${hovered ? 14 : 13}px ${FONT}`;
      const w = Math.max(ctx.measureText(name).width, 60);
      const ly = y - r - 16;
      const box = { x0: x - w / 2 - 6, x1: x + w / 2 + 6, y0: ly - 10, y1: ly + 22, group: g.id };
      if (box.x0 < 4 || box.x1 > cssW - 4 || box.y0 < 4 || box.y1 > cssH - 4 || (!hovered && overlaps(box))) continue;
      boxes.push(box); groupBoxes.push(box);
      // the system's orbit: a faint ring around its stars
      ctx.globalAlpha = fade * (hovered ? 0.75 : 0.32);
      ctx.shadowBlur = 0;
      ctx.lineWidth = hovered ? 1.4 : 1;
      ctx.setLineDash([3, 5]);
      ctx.strokeStyle = color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = fade * (hovered ? 1 : 0.9);
      ctx.shadowColor = 'rgba(0,0,0,.9)';
      ctx.shadowBlur = 8;
      ctx.fillStyle = hovered ? '#ffffff' : '#eef3ff';
      ctx.fillText(name, x, ly);
      ctx.font = `500 10.5px ${FONT}`;
      ctx.fillStyle = color;
      ctx.fillText(`${g.members.length} ${g.members.length === 1 ? 'note' : 'notes'}${g.detail ? ' · ' + g.detail : ''}`, x, ly + 14);
    }
    ctx.textAlign = 'left';
  }

  // ---- input ----
  const pointers = new Map();
  let drag = null, pinch = null;
  const localPoint = event => { const r = canvas.getBoundingClientRect(); return [event.clientX - r.left, event.clientY - r.top]; };
  function interrupt() {
    lastInput = time;
    endTour();
    if (!introDone) { introDone = true; flight = null; }
  }
  canvas.addEventListener('pointerdown', event => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, localPoint(event));
    interrupt();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: cam.dist };
      drag = null;
      return;
    }
    const [x, y] = localPoint(event);
    drag = { x, y, startX: x, startY: y, moved: false, pan: event.button === 2 || event.button === 1 || (event.button === 0 && event.ctrlKey) };
    velocity.yaw = velocity.pitch = 0;
    flight = null;
  });
  canvas.addEventListener('pointermove', event => {
    const [x, y] = localPoint(event);
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, [x, y]);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      cam.dist = clamp(pinch.dist * pinch.distance / Math.max(1, d), minDist(), MAX_DIST);
      return;
    }
    if (drag) {
      const dx = x - drag.x, dy = y - drag.y;
      if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) < 4) return;
      drag.moved = true;
      canvas.classList.add('dragging');
      if (drag.pan) {
        const s = cam.dist * 0.0016;
        const right = [Math.cos(cam.yaw), 0, -Math.sin(cam.yaw)], back = [Math.sin(cam.yaw), 0, Math.cos(cam.yaw)];
        follow = null;
        cam.target = add(cam.target, add(scale(right, -dx * s), scale(back, -dy * s)));
        const r = Math.hypot(cam.target[0], cam.target[2]);
        if (r > 26) cam.target = scale(cam.target, 26 / r);
      } else {
        velocity.yaw = -dx * 0.0052;
        velocity.pitch = dy * 0.0042;
        cam.yaw += velocity.yaw;
        cam.pitch = clamp(cam.pitch + velocity.pitch, 0.04, 1.5);
      }
      drag.x = x; drag.y = y;
      lastInput = time;
      return;
    }
    if (event.pointerType === 'mouse') {
      const planet = pickPlanet(x, y);
      if (planet !== system.hover) system.hover = planet;
      const star = planet < 0 ? pick(x, y) : null;
      // zoomed out, a star stands for its arm or its group: no names of single notes
      const hit = showNotes() ? star : null;
      const level = showNotes() ? 'notes' : view.focusCluster === null ? 'arms' : 'groups';
      const hitGroup = level === 'groups' && planet < 0 ? (star !== null && nodes[star].cluster === view.focusCluster ? groupOf[star] : pickGroup(x, y)) : null;
      const hitCluster = level === 'arms' && star !== null ? nodes[star].cluster : hit === null && hitGroup === null && planet < 0 ? pickCluster(x, y) : null;
      canvas.style.cursor = planet >= 0 || star !== null || hitGroup !== null || hitCluster !== null || (cam.dist > 80 && galaxyOnScreen(x, y)) ? 'pointer' : '';
      if (hit !== view.hovered) { view.hovered = hit; computeTargets(); onHover?.(hit); }
      if (hitGroup !== view.hoverGroup) { view.hoverGroup = hitGroup; computeTargets(); }
      if (hitCluster !== view.hoverCluster && view.focusCluster === null) { view.hoverCluster = hitCluster; computeTargets(); }
    }
  });
  function endPointer(event) {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!drag) return;
    canvas.classList.remove('dragging');
    const wasClick = !drag.moved && event.type === 'pointerup';
    const [x, y] = localPoint(event);
    drag = null;
    if (!wasClick) return;
    const planet = pickPlanet(x, y);
    if (planet >= 0) { options.onPlanet?.(system.note, planet); return; }
    if (cam.dist > 80) { if (galaxyOnScreen(x, y)) { follow = null; fly({ ...home(), pitch: cam.pitch, yaw: cam.yaw }, 3200); } return; }
    const hit = pick(x, y);
    if (!showNotes()) {
      if (view.focusCluster === null) {
        const k = hit !== null ? nodes[hit].cluster : pickCluster(x, y);
        if (k !== null) { onClusterClick?.(k); return; }
      } else {
        const g = hit !== null && nodes[hit].cluster === view.focusCluster ? groupOf[hit] : pickGroup(x, y);
        if (g !== null) { options.onGroupClick?.(g); return; }
        if (hit !== null) { onClusterClick?.(nodes[hit].cluster); return; }
      }
    } else if (hit !== null) { onSelect?.(hit, { event }); return; }
    const cluster = pickCluster(x, y);
    if (cluster !== null) { onClusterClick?.(cluster); return; }
    onSelect?.(null, { event });
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => {
    system.hover = -1;
    if (view.hovered !== null || view.hoverCluster !== null || view.hoverGroup !== null) { view.hovered = null; view.hoverCluster = null; view.hoverGroup = null; computeTargets(); onHover?.(null); }
  });
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('dblclick', event => {
    const [x, y] = localPoint(event);
    if (pick(x, y) !== null) return;
    const hit = rayToPlane(frame, x, y);
    if (hit && Math.hypot(hit[0], hit[2]) < 26) { follow = null; fly({ target: [hit[0], 0, hit[2]], dist: clamp(cam.dist * 0.45, 0.8, 40) }, 900); }
  });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    interrupt();
    flight = null;
    const step = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 400 : event.deltaY;
    const factor = Math.exp(clamp(step, -240, 240) * 0.0016);
    const next = clamp(cam.dist * factor, minDist(), MAX_DIST);
    const [x, y] = localPoint(event);
    if (follow) {
      // zooming in on whatever the camera follows: keep it centred
    } else if (next < cam.dist && frame) {
      const hit = rayToPlane(frame, x, y);
      if (hit && Math.hypot(hit[0], hit[2]) < 26) cam.target = add(cam.target, scale(sub([hit[0], 0, hit[2]], cam.target), (1 - next / cam.dist) * 0.9));
    } else if (next > cam.dist) {
      // pulling back far enough recentres on the galaxy
      cam.target = scale(cam.target, clamp(1 - (next / cam.dist - 1) * 0.6 * smoothstep(6, 40, next), 0, 1));
    }
    cam.dist = next;
  }, { passive: false });

  // ---- main loop ----
  let rafId = 0, destroyed = false, asleep = false, fpsFrames = 0, fpsSince = 0, targetsAt = 0;
  function tick(now) {
    if (destroyed || asleep) return;
    rafId = win.requestAnimationFrame(tick);
    const dt = last === null ? 1 / 60 : clamp((now - last) / 1000, 0, 0.1);
    last = now;
    time += dt;
    if (introStart === null) introStart = time;
    adaptQuality(dt);
    fpsFrames++;
    if (now - fpsSince > 600) { onFps?.(Math.round(fpsFrames * 1000 / (now - fpsSince)), bgScale); fpsFrames = 0; fpsSince = now; }

    // The clock: the galaxy turns and planets orbit at the chosen speed.
    const rate = TIME_RATES[rateIndex];
    simTime += dt * rate;
    galaxyAngle -= dt * rate * SPIN;

    runTour(dt);

    // Intro: fly in from deep space.
    if (!introDone && !flight && introStart !== null && time - introStart < 0.1) fly(home(), 5600);
    if (!introDone && time - introStart > 5.7) introDone = true;

    if (flight) {
      const t = clamp((now - flight.start) / flight.duration, 0, 1);
      const e = easeInOut(t);
      if (flight.track && follow) flight.to.target = followPoint();
      cam.yaw = mix(flight.from.yaw, flight.to.yaw, e);
      cam.pitch = mix(flight.from.pitch, flight.to.pitch, e);
      // distance eases in log space so zooming feels even
      cam.dist = Math.exp(mix(Math.log(flight.from.dist), Math.log(flight.to.dist), e));
      cam.target = flight.from.target.map((v, k) => mix(v, flight.to.target[k], e));
      if (t >= 1) flight = null;
    } else {
      if (follow) cam.target = followPoint();
      if (!drag && (Math.abs(velocity.yaw) > 1e-5 || Math.abs(velocity.pitch) > 1e-5)) {
        cam.yaw += velocity.yaw;
        cam.pitch = clamp(cam.pitch + velocity.pitch, 0.04, 1.5);
        const decay = Math.exp(-dt * 4.5);
        velocity.yaw *= decay; velocity.pitch *= decay;
      }
    }

    if (time - targetsAt > 0.25) { targetsAt = time; computeTargets(); }
    animateState(dt);
    updateArms(dt);
    updateSystem(dt);
    gridFade += ((gridOn ? 1 : 0) - gridFade) * (1 - Math.exp(-dt * 6));
    if (!renderer) { drawLabelsFallback(); return; }
    renderer.updateState('notes', noteState);
    renderer.updateState('links', linkState);
    const ease = reducedMotion ? 1 : 1 - Math.exp(-dt * 5);
    shift[0] += (inset.right / cssW - shift[0]) * ease;
    shift[1] += (-inset.bottom / cssH - shift[1]) * ease;
    frame = cameraFrame(cam, cssW, cssH, [...shift]);
    const hole = projectPoint(frame, [0, 0, 0]);
    const q = qualitySettings();
    const eyeDist = length(frame.eye);
    // Close to the core, the glow right around the camera gives way to the single stars drawn there.
    const glowNear = eyeDist < 9 ? 1 / (2 * Math.pow(0.4 * Math.max(eyeDist, 0.3), 2)) : 0;
    // Streaks need last frame's camera; a jump (a new view set directly, a resize) has none.
    const galRot = rot();
    const continuous = prevFrame && !reducedMotion && prevFrame.w === cssW && prevFrame.h === cssH
      && length(sub(frame.eye, prevFrame.eye)) < 0.5 * Math.min(cam.dist, prevFrame.dist);
    const ok = renderer.render({
      cam: frame, time, rs: RS, galRot,
      prev: continuous ? prevFrame : null, shutter: clamp((1 / 60) / Math.max(dt, 1e-3), 0.3, 3),
      arms: { count: arms.length, params: armParams, colors: armColors },
      galaxyGain: 0.6, skyGain: 0.7, skyFade: 1 - smoothstep(30, 120, eyeDist), grid: gridFade,
      // From inside the bulge its glow would fog the whole sky, so it dims and the stars take over.
      bulge: { k: BULGE_K, amp: BULGE.amp.map(a => a * mix(0.05, 1, smoothstep(1.5, 11, eyeDist))), hole: kOf(BULGE.hole), near: glowNear },
      planeNear: kOf(0.9),
      // fewer stars drawn (lower quality): each a little brighter, but not so much that they turn into blobs
      starGain: mix(0.35, 1, smoothstep(2, 12, eyeDist)) * (STAR_LIGHT / STAR_COUNT) * Math.sqrt(STAR_COUNT / q.stars), starCount: q.stars, nebulaGain: 0.8, galaxiesGain: 0.7,
      exposure: 0.95, vignette: 0.42, linkBase: 0.16 * linkCrowd * mix(1, 0.3, system.fade), halo: crowd * (crowd < 1 ? 0.45 : 1), noteGain,
      bgScale: q.bgScale, steps: q.steps, dpr, minPx,
      bloom: { threshold: 1.1, knee: 0.6, strength: options.debug?.noBloom ? 0 : 0.6, scatter: 0.9, levels: q.levels },
      sunId: system.count ? system.note : -1, sunGrow: system.fade * 0.85,
      system: system.count ? system : null,
      debug: options.debug,
      holeNdc: hole ? [hole.x / cssW * 2 - 1, 1 - hole.y / cssH * 2] : [0, 0],
    });
    prevFrame = { viewProj: Float32Array.from(frame.viewProj), galRot, eye: [...frame.eye], dist: cam.dist, w: cssW, h: cssH };
    if (!ok) return;
    projectAll();
    drawLabels();
    takePhoto();
    onRender?.();
  }
  // ---- cinematic tour: the galaxy, its biggest arms, a star system, the black hole, deep space ----
  let tour = null;   // {steps, i, until, selected, rate}
  function tourSteps() {
    const h = home();
    const steps = [{ to: { ...h, yaw: cam.yaw + 1.1, pitch: 0.62 }, fly: 4200, dwell: 1.2 }];
    const members = k => nodes.map((node, i) => (node.cluster === k ? i : -1)).filter(i => i >= 0);
    const biggest = clusters.map((_, k) => [members(k).length, k]).filter(([m]) => m > 0).sort((a, b) => b[0] - a[0]).slice(0, 3);
    for (const [, k] of biggest) {
      const list = members(k), local = centroid(list);
      const spread = Math.max(...list.map(i => length(sub(position(i), local))));
      steps.push({ follow: { local, note: null }, to: { dist: clamp(spread * 1.3 + 3, 5, 14), pitch: 0.5 }, fly: 3200, dwell: 2.4 });
    }
    const [score, star] = nodes.map((node, i) => [Math.min(8, node.sections?.length || 0) * 1000 + degree[i], i]).sort((a, b) => b[0] - a[0])[0] || [0, -1];
    if (score >= 1000) steps.push({ select: star, follow: { local: position(star), note: star }, to: { dist: 0.9, pitch: 0.38 }, fly: 3600, dwell: 5 });
    steps.push({ select: null, to: { target: [0, 0, 0], dist: 3.1, pitch: 0.09 }, fly: 4000, dwell: 4.5 });
    steps.push({ to: { target: [0, 0, 0], dist: 320, pitch: 0.7 }, fly: 4800, dwell: 1.8 });
    steps.push({ to: h, fly: 4800, dwell: 0 });
    return steps;
  }
  function startStep() {
    const step = tour.steps[tour.i];
    if ('select' in step) { setView({ selected: step.select }); tour.selected = step.select; }
    follow = step.follow ?? null;
    fly(follow ? { ...step.to, target: followPoint(), track: true } : step.to, step.fly);
    tour.until = null;
  }
  function startTour() {
    if (tour || reducedMotion || !renderer) return false;
    introDone = true;
    tour = { steps: tourSteps(), i: 0, until: null, selected: null, rate: rateIndex };
    if (rateIndex === 0) rateIndex = resumeIndex;
    options.onTour?.(true);
    startStep();
    return true;
  }
  function endTour() {
    if (!tour) return;
    const { selected, rate } = tour;
    tour = null;
    if (selected !== null && view.selected === selected) setView({ selected: null });
    if (rate === 0) rateIndex = 0;
    flight = null;
    options.onTour?.(false);
  }
  function runTour(dt) {
    if (!tour || flight) return;
    if (tour.until === null) tour.until = time + tour.steps[tour.i].dwell;
    if (time >= tour.until) {
      tour.i++;
      if (tour.i >= tour.steps.length) endTour(); else startStep();
    } else cam.yaw += dt * 0.05;   // drift slowly while it lingers
  }

  // ---- photos: the next frame, labels included, as a PNG ----
  let photoWaiters = [];
  function takePhoto() {
    if (!photoWaiters.length) return;
    const waiters = photoWaiters;
    photoWaiters = [];
    const out = doc.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const c2 = out.getContext('2d');
    c2.drawImage(canvas, 0, 0);
    if (labelsOn) c2.drawImage(overlay, 0, 0, out.width, out.height);
    out.toBlob(blob => waiters.forEach(done => done(blob)), 'image/png');
  }

  function drawLabelsFallback() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
  }
  rafId = win.requestAnimationFrame(tick);

  // ---- API ----
  function setView(patch) {
    Object.assign(view, patch);
    if ('path' in patch) {
      view.pathEdges = null;
      if (view.path) {
        const key = new Map(edges.map(([a, b], e) => [a + ',' + b, e]));
        view.pathEdges = new Set();
        for (let k = 1; k < view.path.length; k++) {
          const a = Math.min(view.path[k - 1], view.path[k]), b = Math.max(view.path[k - 1], view.path[k]);
          if (key.has(a + ',' + b)) view.pathEdges.add(key.get(a + ',' + b));
        }
      }
    }
    computeTargets();
  }
  // Where the camera is, in words, for the heads-up display.
  function where() {
    const d = cam.dist;
    if (d > 110) return { scale: 'space' };
    if (system.note !== null && system.fade > 0.5) return { scale: 'system', note: system.note, cluster: nodes[system.note].cluster };
    const t = cam.target, rt = Math.hypot(t[0], t[2]);
    if (rt < 2.6 && d < 10) return { scale: d < 4.5 ? 'hole' : 'core' };
    if (d < 16 && n) {
      const local = galaxyToWorld(t, [Math.cos(-galaxyAngle), Math.sin(-galaxyAngle)]);
      let best = 0, bestD = Infinity;
      for (let i = 0; i < n; i++) {
        const dd = (positions[3 * i] - local[0]) ** 2 + (positions[3 * i + 2] - local[2]) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (bestD < 9) return { scale: 'arm', cluster: nodes[best].cluster };
    }
    return { scale: 'galaxy' };
  }
  const setRate = index => {
    rateIndex = clamp(index, 0, TIME_RATES.length - 1);
    if (rateIndex > 0) resumeIndex = rateIndex;
    options.onTime?.(TIME_RATES[rateIndex]);
  };

  return {
    get webgl() { return !!renderer; },
    get error() { return glError; },
    get stats() { return { fps: Math.round(1000 / frameAvg), bgScale, quality, dist: cam.dist, camera: { yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist, target: [...cam.target] }, galaxyAngle, ...(renderer?.stats || {}) }; },
    get autoRotate() { return rateIndex > 0; },
    get timeRate() { return TIME_RATES[rateIndex]; },
    get resumeRate() { return TIME_RATES[resumeIndex]; },
    get grid() { return gridOn; },
    degree, near, colorHex, arms, where,
    select(i, { fly: shouldFly = true } = {}) {
      setView({ selected: i });
      if (i === null) { if (follow?.note != null) follow = null; return; }
      follow = { local: position(i), note: i };
      if (shouldFly) fly({ target: worldOf(i), dist: Math.min(cam.dist, 2.8), pitch: clamp(cam.pitch, 0.3, 0.95), track: true }, 1500);
    },
    focusNote(i) {
      follow = { local: position(i), note: i };
      if (view.selected !== i) setView({ selected: i });
      fly({ target: worldOf(i), dist: 1.05, pitch: clamp(cam.pitch, 0.25, 0.7), track: true }, 1300);
    },
    setMatches(matches) { setView({ matches }); },
    setPath(path) {
      setView({ path });
      if (path?.length) {
        const pts = path.map(worldOf);
        const c = scale(pts.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / pts.length);
        const spread = Math.max(...pts.map(p => length(sub(p, c))));
        follow = { local: centroid(path), note: null };
        fly({ target: [c[0], 0, c[2]], dist: clamp(spread * 2.6 + 4, 6, 30), track: true }, 1300);
      }
    },
    setHidden(hidden) { setView({ hidden: new Set(hidden) }); },
    hoverCluster(k) { setView({ hoverCluster: k }); },
    hoverGroup(g) { setView({ hoverGroup: g }); },
    setInset({ right = 0, bottom = 0 } = {}) { inset.right = right; inset.bottom = bottom; },
    focusCluster(k) { this.focusScope(k); },
    // Zoom to an arm (members null), or to some of its notes: mode 'groups' names the groups among them,
    // 'notes' names the notes. With fly false only the highlighting changes.
    focusScope(k, members = null, mode = 'groups', { fly: shouldFly = true } = {}) {
      setView({ focusCluster: k, scope: k !== null && members ? { members: new Set(members), mode } : null, hoverGroup: null, hoverCluster: null });
      if (!shouldFly) return;
      if (k === null) { follow = null; fly(home(), 1300); return; }
      const list = members?.length ? [...members] : nodes.map((node, i) => node.cluster === k ? i : -1).filter(i => i >= 0);
      if (!list.length) return;
      const pts = list.map(worldOf);
      const c = scale(pts.reduce((s, p) => add(s, p), [0, 0, 0]), 1 / pts.length);
      const spread = Math.max(...pts.map(p => length(sub(p, c))));
      follow = { local: centroid(list), note: null };
      fly({ target: [c[0], 0, c[2]], dist: members ? clamp(spread * 2.6 + 2, 2.4, 26) : clamp(spread * 2.4 + 4, 6, 26), track: true }, 1300);
    },
    get level() { return showNotes() ? 'notes' : view.focusCluster === null ? 'arms' : 'groups'; },
    setCutoff(cutoff) {
      const before = view.cutoff;
      if (cutoff !== null && before !== null) {
        for (let i = 0; i < n; i++) if (nodes[i].created > before && nodes[i].created <= cutoff) born[i] = time;
      }
      setView({ cutoff });
    },
    resetView() { setView({ focusCluster: null, scope: null, hoverGroup: null }); follow = null; fly(home(), 1500); },
    flyToCore() { follow = null; fly({ target: [0, 0, 0], dist: 3.1, pitch: 0.09 }, 2400); },
    flyOut() { follow = null; fly({ target: [0, 0, 0], dist: 300, pitch: 0.75 }, 3200); },
    zoomBy(f) { fly({ dist: clamp(cam.dist * f, minDist(), MAX_DIST), track: !!follow }, 450); },
    setAutoRotate(on) { setRate(on ? resumeIndex : 0); },
    setTimeRate(rate) { setRate(Math.max(0, TIME_RATES.indexOf(rate))); },
    toggleTime() { setRate(rateIndex > 0 ? 0 : resumeIndex); },
    faster() { setRate(rateIndex === 0 ? resumeIndex : rateIndex + 1); },
    slower() { if (rateIndex > 0) setRate(rateIndex - 1); },
    cycleSpeed() { setRate(rateIndex === 0 ? resumeIndex : rateIndex === TIME_RATES.length - 1 ? 1 : rateIndex + 1); },
    setGrid(on) { gridOn = !!on; },
    setLabels(on) { labelsOn = !!on; },
    planetTitle(k) { return system.spec?.planets[k]?.title ?? null; },
    planetScreen: k => system.screen[k] ?? null,
    planetInfo: k => {
      const pl = system.spec?.planets[k];
      return pl ? { title: pl.title, kind: ['rocky', 'gas giant', 'ice giant'][pl.kind], ringed: pl.ringOuter > 0, at: [...system.planets.subarray(k * 4, k * 4 + 3)], radius: pl.radius } : null;
    },
    setCamera({ galaxyAngle: angle, ...c }) { follow = null; flight = null; Object.assign(cam, c, c.target ? { target: [...c.target] } : {}); if (Number.isFinite(angle)) galaxyAngle = angle; },
    startTour, stopTour: endTour,
    get touring() { return !!tour; },
    photo() { return renderer ? new Promise(done => photoWaiters.push(done)) : Promise.resolve(null); },
    setQuality(q) { quality = q; },
    get quality() { return quality; },
    refreshPulses() { computeTargets(); },
    noteScreen: i => screen[i],
    // stop drawing while something covers the galaxy (a tab), and pick up again without a jump in time
    setAsleep(on) {
      on = Boolean(on);
      if (on === asleep || destroyed) return;
      asleep = on;
      if (on) win.cancelAnimationFrame(rafId);
      else { last = null; rafId = win.requestAnimationFrame(tick); }
    },
    get asleep() { return asleep; },
    destroy() {
      destroyed = true;
      win.cancelAnimationFrame(rafId);
      sizeWatch.disconnect();
      renderer?.dispose();
      canvas.remove(); overlay.remove();
    },
  };
}
