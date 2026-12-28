// Spiral-galaxy layout. Each cluster is one arm of a logarithmic spiral around the black hole.
// Within an arm, the most connected notes sit nearest the core; a short force pass then pulls
// linked notes together and pushes crowded ones apart, while springs keep the arm's shape.
// Deterministic: the same notes always land in the same places. Runs in the browser (and in tests).

export const GALAXY = { rIn: 4.3, rMax: 12.4, wind: 2.5, thickness: 0.15 };

// mulberry32
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function gauss(rng) {
  let u = 0;
  while (!u) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export const armWidth = r => 0.36 + 0.085 * Math.max(0, r - GALAXY.rIn);

// How much bigger than normal the galaxy is drawn: big vaults need room so stars don't pile up.
export const galaxyExtent = count => Math.min(1.5, Math.max(1, Math.sqrt(count / 500)));

// One arm per cluster (two arms if there is only one cluster). Bigger clusters get longer arms.
export function armsFor(clusters, extent = 1) {
  const single = clusters.length <= 1;
  const count = single ? 2 : clusters.length;
  const biggest = Math.max(1, ...clusters.map(c => c.count));
  return Array.from({ length: count }, (_, k) => {
    const cluster = single ? 0 : k;
    const size = clusters[cluster]?.count || 1;
    const share = Math.sqrt(size / biggest) * (single ? Math.SQRT1_2 : 1);
    return {
      cluster,
      angle: 2 * Math.PI * k / count + 0.4,
      rOut: GALAXY.rIn + (GALAXY.rMax * extent - GALAXY.rIn) * Math.min(1, Math.max(0.42, share)),
    };
  });
}

// A point on an arm at radius r, pushed `offset` across the arm. Returns [x, z, theta].
export function spiralPoint(arm, r, offset = 0) {
  const theta = arm.angle + GALAXY.wind * Math.log(r / GALAXY.rIn);
  const c = Math.cos(theta), s = Math.sin(theta);
  let tx = c - GALAXY.wind * s, tz = s + GALAXY.wind * c;
  const length = Math.hypot(tx, tz);
  tx /= length; tz /= length;
  return [r * c - tz * offset, r * s + tx * offset, theta];
}

// nodes: [{path, cluster, updated}], edges: [[a, b]], clusters: [{name, count}]
// groupOf (optional): a group per note (see groups.js). Each group then gets its own stretch of its arm,
// with a gap before the next, so it reads as one star system; groups come in their id order.
// Returns {positions: Float32Array(n*3), arms, armOf}
export function layoutGalaxy(nodes, edges, clusters, { iterations = 260, groupOf = null } = {}) {
  const n = nodes.length;
  const extent = galaxyExtent(n);
  const arms = armsFor(clusters, extent);
  const degree = new Int32Array(n);
  for (const [a, b] of edges) { degree[a]++; degree[b]++; }
  const armOf = new Int32Array(n);
  const members = arms.map(() => []);
  nodes.forEach((node, i) => {
    const k = clusters.length <= 1 ? hashString(node.path) & 1 : Math.min(arms.length - 1, Math.max(0, node.cluster | 0));
    armOf[i] = k;
    members[k].push(i);
  });

  const pos = new Float32Array(n * 3);
  const anchor = new Float32Array(n * 2);
  members.forEach((list, k) => {
    list.sort((a, b) => (groupOf ? groupOf[a] - groupOf[b] : 0) || degree[b] - degree[a] || nodes[b].updated - nodes[a].updated || (nodes[a].path < nodes[b].path ? -1 : 1));
    const arm = arms[k];
    // crowded arms spread wider and thicker instead of stacking stars on top of each other
    const spread = Math.min(2.8, Math.max(1, Math.sqrt(list.length / 70)));
    // with groups, each one leaves a gap before the next
    const gap = Math.max(1.5, list.length * 0.035);
    const slots = [];
    let at = 0;
    list.forEach((i, rank) => { if (rank && groupOf && groupOf[i] !== groupOf[list[rank - 1]]) at += gap; slots.push(at++); });
    list.forEach((i, rank) => {
      const rng = seeded(hashString(nodes[i].path));
      const t = (slots[rank] + 0.5) / Math.max(1, at);
      const r = GALAXY.rIn + 0.3 + (arm.rOut - GALAXY.rIn - 0.3) * Math.pow(t, 0.9);
      const [x, z] = spiralPoint(arm, r, gauss(rng) * armWidth(r) * 0.5 * spread);
      anchor[2 * i] = x;
      anchor[2 * i + 1] = z;
      pos[3 * i] = x + (rng() - 0.5) * 0.2;
      pos[3 * i + 1] = gauss(rng) * GALAXY.thickness * (0.7 + 0.04 * r) * Math.sqrt(spread);
      pos[3 * i + 2] = z + (rng() - 0.5) * 0.2;
    });
  });

  // Force pass in the galaxy plane (x, z).
  const sameArm = edges.map(([a, b]) => armOf[a] === armOf[b]);
  const fx = new Float32Array(n), fz = new Float32Array(n);
  const reach = Math.max(0.45, 0.95 / Math.sqrt(Math.max(1, n / 400)));
  const key = (gx, gz) => (gx + 512) * 1024 + (gz + 512);
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    for (let i = 0; i < n; i++) {
      fx[i] = (anchor[2 * i] - pos[3 * i]) * 0.09;
      fz[i] = (anchor[2 * i + 1] - pos[3 * i + 2]) * 0.09;
    }
    for (let e = 0; e < edges.length; e++) {
      const [a, b] = edges[e];
      const dx = pos[3 * b] - pos[3 * a], dz = pos[3 * b + 2] - pos[3 * a + 2];
      const d = Math.hypot(dx, dz) || 1e-4;
      const rest = sameArm[e] ? 0.85 : 2.6, k = sameArm[e] ? 0.06 : 0.007;
      const f = k * (d - rest) / d;
      fx[a] += f * dx; fz[a] += f * dz;
      fx[b] -= f * dx; fz[b] -= f * dz;
    }
    const grid = new Map();
    for (let i = 0; i < n; i++) {
      const k = key(Math.floor(pos[3 * i] / reach), Math.floor(pos[3 * i + 2] / reach));
      const list = grid.get(k);
      if (list) list.push(i); else grid.set(k, [i]);
    }
    for (let i = 0; i < n; i++) {
      const gx = Math.floor(pos[3 * i] / reach), gz = Math.floor(pos[3 * i + 2] / reach);
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        const list = grid.get(key(gx + ox, gz + oz));
        if (!list) continue;
        for (const j of list) {
          if (j <= i) continue;
          const dx = pos[3 * j] - pos[3 * i], dz = pos[3 * j + 2] - pos[3 * i + 2];
          const d2 = dx * dx + dz * dz;
          if (d2 >= reach * reach) continue;
          const d = Math.sqrt(d2) || 1e-3;
          const f = 0.12 * (reach - d) / reach / d;
          fx[i] -= f * dx; fz[i] -= f * dz;
          fx[j] += f * dx; fz[j] += f * dz;
        }
      }
    }
    const step = 0.35 + 0.65 * cool;
    for (let i = 0; i < n; i++) {
      let mx = fx[i] * step, mz = fz[i] * step;
      const m = Math.hypot(mx, mz);
      if (m > 0.25) { mx *= 0.25 / m; mz *= 0.25 / m; }
      pos[3 * i] += mx;
      pos[3 * i + 2] += mz;
    }
  }
  // Nothing may sit on the accretion disk.
  const inner = GALAXY.rIn * 0.92;
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(pos[3 * i], pos[3 * i + 2]);
    if (r < inner) { const s = inner / (r || 1); pos[3 * i] *= s; pos[3 * i + 2] *= s; }
  }
  return { positions: pos, arms, armOf, extent };
}

// ---- the rest of the universe: stars, nebulae, other galaxies (decorative, deterministic) ----

// Star populations, so colours can follow real galaxies: old warm bulge and halo, young blue arms.
export const POP = { BULGE: 0, DISK: 1, ARM: 2, HALO: 3, GLOBULAR: 4, GIANT: 5 };
export const STAR_STRIDE = 7;   // x, y, z, size, brightness, population, arm (-1 = none)

export function starField(arms, count, seed = 7) {
  const rng = seeded(seed);
  const out = new Float32Array(count * STAR_STRIDE);
  const lengths = arms.map(arm => arm.rOut - GALAXY.rIn + 5);
  const total = lengths.reduce((a, b) => a + b, 0);
  const pickArm = () => {
    let pick = rng() * total, k = 0;
    while (k < arms.length - 1 && pick > lengths[k]) pick -= lengths[k++];
    return k;
  };
  // star-forming clumps along each arm, and globular clusters out in the halo
  const clumps = arms.map(arm => Array.from({ length: 28 }, () => {
    const r = GALAXY.rIn + (arm.rOut + 3 - GALAXY.rIn) * rng();
    const [x, z] = spiralPoint(arm, r, gauss(rng) * armWidth(r) * 0.45);
    return [x, z, 0.1 + rng() * 0.22];
  }));
  const globulars = Array.from({ length: 34 }, () => {
    const r = 3 + 17 * Math.pow(rng(), 0.8);
    const u = rng() * 2 - 1, a = rng() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    return [r * s * Math.cos(a), r * u * 0.7, r * s * Math.sin(a), 0.03 + 0.035 * rng()];
  });
  for (let p = 0; p < count; p++) {
    const roll = rng();
    let x, y, z, size, bright, pop, arm = -1;
    if (roll < 0.18) {
      // bulge: a flattened ball of old stars that thins out around the black hole
      pop = POP.BULGE;
      // (the same thinning as the bulge's glow: 1 - exp(-r^2 / 2h^2), h = 0.35)
      for (let tries = 0; tries < 24; tries++) {
        x = gauss(rng) * 1.8; y = gauss(rng) * 1.0; z = gauss(rng) * 1.8;
        if (rng() < Math.max(0.02, 1 - Math.exp(-(x * x + y * y + z * z) / 0.245))) break;
      }
      bright = 0.22 + 0.78 * Math.pow(rng(), 5);
      size = 0.8 + rng() * 0.6;
    } else if (roll < 0.45) {
      // thin disk: mixed ages, exponential falloff
      pop = POP.DISK;
      let r = 0;
      for (let tries = 0; tries < 24 && (r < 2 || r > 23); tries++) r = -5.2 * Math.log(1 - rng() * 0.985);
      const a = rng() * Math.PI * 2;
      x = r * Math.cos(a); z = r * Math.sin(a);
      y = gauss(rng) * (0.07 + 0.012 * r);
      bright = 0.12 + 0.6 * Math.pow(rng(), 5);
      size = 0.7 + rng() * 0.6;
    } else if (roll < 0.925) {
      // arms: young stars, a third of them in clumps, a few blue supergiants
      pop = POP.ARM;
      const k = pickArm();
      arm = k;
      if (rng() < 0.33) {
        const c = clumps[k][Math.floor(rng() * clumps[k].length)];
        x = c[0] + gauss(rng) * c[2]; z = c[1] + gauss(rng) * c[2];
      } else {
        const a = arms[k];
        let r = 0;
        for (let tries = 0; tries < 24; tries++) {
          r = GALAXY.rIn * 0.9 + (a.rOut + 5 - GALAXY.rIn * 0.9) * Math.pow(rng(), 1.1);
          if (r <= a.rOut || rng() < Math.exp(-(r - a.rOut) / 2.2)) break;
        }
        [x, z] = spiralPoint(a, r, gauss(rng) * armWidth(r) * 0.7);
      }
      y = gauss(rng) * 0.08;
      bright = 0.2 + 0.8 * Math.pow(rng(), 4);
      size = 0.8 + rng() * 0.8;
      if (rng() < 0.04) { pop = POP.GIANT; bright = 1.2 + 1.5 * rng(); size = 1.6 + rng(); }
    } else if (roll < 0.96) {
      // halo: sparse old stars in a big sphere
      pop = POP.HALO;
      const r = 2 + 24 * Math.pow(rng(), 1.8);
      const u = rng() * 2 - 1, a = rng() * Math.PI * 2, s = Math.sqrt(1 - u * u);
      x = r * s * Math.cos(a); y = r * u * 0.75; z = r * s * Math.sin(a);
      bright = 0.05 + 0.25 * Math.pow(rng(), 4);
      size = 0.6 + rng() * 0.3;
    } else {
      pop = POP.GLOBULAR;
      const g = globulars[Math.floor(rng() * globulars.length)];
      x = g[0] + gauss(rng) * g[3]; y = g[1] + gauss(rng) * g[3]; z = g[2] + gauss(rng) * g[3];
      bright = 0.2 + 0.4 * Math.pow(rng(), 3);
      size = 0.6 + rng() * 0.3;
    }
    const o = p * STAR_STRIDE;
    out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 3] = size; out[o + 4] = bright; out[o + 5] = pop; out[o + 6] = arm;
  }
  return out;
}

// Glowing gas along the arms: pink emission nebulae and blue reflection nebulae.
export const NEBULA_STRIDE = 7;   // x, y, z, radius, brightness, kind (0 emission, 1 reflection), arm
export function nebulaField(arms, count, seed = 13) {
  const rng = seeded(seed);
  const out = new Float32Array(count * NEBULA_STRIDE);
  for (let p = 0; p < count; p++) {
    const k = Math.floor(rng() * arms.length), arm = arms[k];
    const r = GALAXY.rIn + (arm.rOut + 2.5 - GALAXY.rIn) * Math.pow(rng(), 0.9);
    const [x, z] = spiralPoint(arm, r, (0.25 + gauss(rng) * 0.35) * armWidth(r));
    const kind = rng() < 0.72 ? 0 : 1;
    const radius = 0.08 + Math.pow(rng(), 3) * 0.5;
    out.set([x, gauss(rng) * 0.06, z, radius, 0.06 + rng() * 0.08, kind, k], p * NEBULA_STRIDE);
  }
  return out;
}

// Other galaxies, far away in every direction. Fixed in space (they don't turn with ours).
export const GALAXY_STRIDE = 12;  // centre xyz, in-plane axes u and v, radius, type (0 spiral, 1 elliptical, 2 irregular), seed
export function distantGalaxies(count, seed = 29) {
  const rng = seeded(seed);
  const out = new Float32Array(count * GALAXY_STRIDE);
  const norm = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  for (let g = 0; g < count; g++) {
    const u = rng() * 2 - 1, a = rng() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    const dir = [s * Math.cos(a), u, s * Math.sin(a)];
    const dist = 2200 + 3000 * rng();
    const normal = norm([gauss(rng), gauss(rng), gauss(rng)]);
    const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const ax = norm(cross(normal, helper)), ay = cross(normal, ax);
    const type = rng() < 0.62 ? 0 : rng() < 0.7 ? 1 : 2;
    const radius = (type === 1 ? 30 : 40) + 120 * Math.pow(rng(), 3);
    out.set([...dir.map(v => v * dist), ...ax, ...ay, radius, type, rng()], g * GALAXY_STRIDE);
  }
  return out;
}
