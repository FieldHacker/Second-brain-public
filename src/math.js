// Small vector, matrix and camera helpers, plus the gravitational-lens projection the GPU uses,
// so picking and labels on the CPU land exactly where the stars are drawn.

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const mix = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const easeOut = t => 1 - Math.pow(1 - t, 3);

export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = a => Math.hypot(a[0], a[1], a[2]);
export const normalize = a => { const l = length(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// sRGB hex -> linear RGB, so colours mix and glow correctly in the HDR buffer.
export function hexToLinear(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map(c => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
}

// Galaxy frame -> world: the whole galaxy turns slowly about +Y. rot = [cos, sin].
export const galaxyToWorld = (p, rot) => [p[0] * rot[0] - p[2] * rot[1], p[1], p[0] * rot[1] + p[2] * rot[0]];
export const worldToGalaxy = (p, rot) => [p[0] * rot[0] + p[2] * rot[1], p[1], -p[0] * rot[1] + p[2] * rot[0]];

// Column-major 4x4 matrices, as WebGL expects.
export function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
export function lookAt(eye, target, up) {
  const z = normalize(sub(eye, target));
  const x = normalize(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}
export function multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    out[c * 4 + r] = s;
  }
  return out;
}

// An orbit camera around `target`. Produces everything the renderer and picking need.
export function cameraFrame(cam, width, height, shift = [0, 0]) {
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const eye = add(cam.target, scale([cp * Math.sin(cam.yaw), sp, cp * Math.cos(cam.yaw)], cam.dist));
  const fwd = normalize(sub(cam.target, eye));
  const right = normalize(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  const aspect = width / Math.max(1, height);
  const fov = cam.fov;
  const view = lookAt(eye, cam.target, [0, 1, 0]);
  const proj = perspective(fov, aspect, 0.05, 600);
  proj[8] = shift[0];   // lens shift: moves the picture left/down by `shift` NDC, to centre it beside a panel
  proj[9] = shift[1];
  return { eye, fwd, right, up, aspect, tanHalf: Math.tan(fov / 2), viewProj: multiply(proj, view), width, height, shift };
}

// World point -> {x, y} in CSS pixels (y down), or null when behind the camera.
export function projectPoint(frame, p) {
  const m = frame.viewProj;
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w <= 0.01) return null;
  return { x: (x / w * 0.5 + 0.5) * frame.width, y: (0.5 - y / w * 0.5) * frame.height, w };
}

// Point-mass lens at the origin with Schwarzschild radius rs. Mirrors the star vertex shader.
// Returns the apparent direction of world point p seen from frame.eye, its magnification,
// and how much the black hole's shadow hides it (occlusion 0 = hidden).
export function lensDirection(frame, p, rs) {
  const rel = sub(p, frame.eye);
  const ds = length(rel);
  const n = scale(rel, 1 / ds);
  const dl = length(frame.eye);
  const nh = scale(frame.eye, -1 / dl);
  const cosb = dot(n, nh);
  if (!(ds > dl && cosb > 0)) return { dir: n, mag: 1, occlusion: 1, distance: ds, lensed: false };
  const beta = Math.acos(clamp(cosb, -1, 1));
  const thE2 = 2 * rs * (ds - dl) / (ds * dl);
  const theta = 0.5 * (beta + Math.sqrt(beta * beta + 4 * thE2));
  const perp = sub(n, scale(nh, cosb));
  const pl = length(perp);
  const axis = pl > 1e-6 ? scale(perp, 1 / pl) : frame.up;
  const dir = add(scale(nh, Math.cos(theta)), scale(axis, Math.sin(theta)));
  const u = beta / Math.sqrt(thE2);
  const mag = Math.min(5, (u * u + 2) / (2 * u * Math.sqrt(u * u + 4) + 1e-4) + 0.5);
  const shadow = 2.598 * rs / dl;
  return { dir, mag, occlusion: smoothstep(shadow, shadow * 1.15, theta), distance: ds, lensed: true };
}

export function projectLensed(frame, p, rs) {
  const lens = lensDirection(frame, p, rs);
  const screen = projectPoint(frame, add(frame.eye, lens.dir));
  return screen && { ...screen, mag: lens.mag, occlusion: lens.occlusion, distance: lens.distance };
}

// Camera ray through a CSS pixel, hitting the galaxy plane y = 0. Returns the hit point or null.
export function rayToPlane(frame, px, py) {
  const nx = (px / frame.width) * 2 - 1 + frame.shift[0], ny = 1 - (py / frame.height) * 2 + frame.shift[1];
  const d = normalize(add(frame.fwd, add(scale(frame.right, nx * frame.tanHalf * frame.aspect), scale(frame.up, ny * frame.tanHalf))));
  if (Math.abs(d[1]) < 1e-5) return null;
  const t = -frame.eye[1] / d[1];
  return t > 0 ? add(frame.eye, scale(d, t)) : null;
}
