// WebGL2 renderer: one HDR pipeline for sky, galaxy, black hole, stars and links, then bloom and
// tone mapping. Knows nothing about notes; the universe module feeds it buffers and a camera frame.
import {
  FULLSCREEN_VS, BACKGROUND_FS, HOLE_VS, HOLE_FS, COPY_FS, STAR_VS, STAR_FS, LINK_VS, LINK_FS,
  GALAXY_VS, GALAXY_FS, ORBIT_VS, ORBIT_FS, PLANET_VS, PLANET_FS, DOWN_FS, UP_FS, COMPOSITE_FS,
} from './shaders.js';

const BLOOM_LEVELS = 6;

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', {
    antialias: false, alpha: false, depth: false, stencil: false,
    premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  });
  if (!gl) return null;
  const hdr = !!gl.getExtension('EXT_color_buffer_float');
  // Without float targets, store values scaled down into 8-bit and scale back up when reading.
  const STORE = hdr ? 1 : 1 / 8, DECODE = hdr ? 1 : 8;

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw new Error('Shader compile failed: ' + log);
      }
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
    const cache = new Map();
    const u = name => { if (!cache.has(name)) cache.set(name, gl.getUniformLocation(p, name)); return cache.get(name); };
    return { p, u };
  }

  const P = {
    background: program(FULLSCREEN_VS, BACKGROUND_FS),
    hole: program(HOLE_VS, HOLE_FS),
    copy: program(FULLSCREEN_VS, COPY_FS),
    star: program(STAR_VS, STAR_FS),
    link: program(LINK_VS, LINK_FS),
    galaxy: program(GALAXY_VS, GALAXY_FS),
    orbit: program(ORBIT_VS, ORBIT_FS),
    planet: program(PLANET_VS, PLANET_FS),
    down: program(FULLSCREEN_VS, DOWN_FS),
    up: program(FULLSCREEN_VS, UP_FS),
    composite: program(FULLSCREEN_VS, COMPOSITE_FS),
  };

  // ---- render targets ----
  function makeTarget() {
    const tex = gl.createTexture(), fbo = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return { tex, fbo, w: 0, h: 0 };
  }
  function sizeTarget(t, w, h) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    if (t.w === w && t.h === h) return;
    t.w = w; t.h = h;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, hdr ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Render target incomplete');
  }
  const bgTarget = makeTarget(), sceneTarget = makeTarget();
  const mips = Array.from({ length: BLOOM_LEVELS }, makeTarget);
  function bindTarget(t) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null);
    gl.viewport(0, 0, t ? t.w : gl.drawingBufferWidth, t ? t.h : gl.drawingBufferHeight);
  }
  function texture(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.tex); }

  // ---- geometry ----
  const emptyVao = gl.createVertexArray();
  function instanced(layout) {
    // layout: [{buffer, attributes: [[location, size, offsetFloats]], stride}]
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    for (const { buffer, attributes, stride } of layout) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [loc, size, offset] of attributes) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, offset * 4);
        gl.vertexAttribDivisor(loc, 1);
      }
    }
    gl.bindVertexArray(null);
    return vao;
  }
  const buffers = [];
  function buffer(data, usage = gl.STATIC_DRAW) {
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage);
    buffers.push(b);
    return b;
  }
  const scene = { notes: null, stars: null, nebulae: null, links: null, galaxies: null };
  // Stars and nebulae never change state, so they share one constant attribute instead of a buffer.
  const starLayout = (statics, state) => instanced([
    { buffer: statics, stride: 10, attributes: [[0, 3, 0], [1, 3, 3], [2, 4, 6]] },
    ...(state ? [{ buffer: state, stride: 4, attributes: [[3, 4, 0]] }] : []),
  ]);

  function setScene({ notes, stars, nebulae, links, galaxies }) {
    for (const b of buffers.splice(0)) gl.deleteBuffer(b);
    for (const part of Object.values(scene)) if (part) gl.deleteVertexArray(part.vao);
    const noteState = buffer(new Float32Array(Math.max(1, notes.count) * 4), gl.DYNAMIC_DRAW);
    scene.notes = { count: notes.count, state: noteState, vao: starLayout(buffer(notes.statics.length ? notes.statics : new Float32Array(10)), noteState) };
    scene.stars = { count: stars.count, vao: starLayout(buffer(stars.statics.length ? stars.statics : new Float32Array(10))) };
    scene.nebulae = { count: nebulae.count, vao: starLayout(buffer(nebulae.statics.length ? nebulae.statics : new Float32Array(10))) };
    const linkState = buffer(new Float32Array(Math.max(1, links.count) * 4), gl.DYNAMIC_DRAW);
    scene.links = {
      count: links.count, state: linkState,
      vao: instanced([
        { buffer: buffer(links.statics.length ? links.statics : new Float32Array(12)), stride: 12, attributes: [[0, 3, 0], [1, 3, 3], [2, 3, 6], [3, 3, 9]] },
        { buffer: linkState, stride: 4, attributes: [[4, 4, 0]] },
      ]),
    };
    scene.galaxies = {
      count: galaxies.count,
      vao: instanced([{ buffer: buffer(galaxies.statics.length ? galaxies.statics : new Float32Array(12)), stride: 12, attributes: [[0, 3, 0], [1, 3, 3], [2, 3, 6], [3, 3, 9]] }]),
    };
  }
  function updateState(part, data) {
    if (!scene[part] || !scene[part].count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, scene[part].state);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
  }

  // ---- per-frame uniforms ----
  function sceneUniforms(prog, f, targetHeight) {
    const { u } = prog;
    gl.uniform3fv(u('uCamPos'), f.cam.eye);
    gl.uniform3fv(u('uCamRight'), f.cam.right);
    gl.uniform3fv(u('uCamUp'), f.cam.up);
    gl.uniform3fv(u('uCamFwd'), f.cam.fwd);
    gl.uniform1f(u('uTanHalf'), f.cam.tanHalf);
    gl.uniform1f(u('uAspect'), f.cam.aspect);
    gl.uniform1f(u('uTime'), f.time);
    gl.uniform1f(u('uRs'), f.rs);
    gl.uniform1f(u('uPixelAngle'), 2 * f.cam.tanHalf / targetHeight);
    gl.uniform1f(u('uGalaxyGain'), f.galaxyGain);
    gl.uniform1f(u('uSkyGain'), f.skyGain);
    gl.uniform1f(u('uSkyFade'), f.skyFade ?? 1);
    gl.uniform1f(u('uGrid'), f.grid ?? 0);
    gl.uniform4fv(u('uBulgeK'), f.bulge.k);
    gl.uniform2fv(u('uBulgeAmp'), f.bulge.amp);
    gl.uniform1f(u('uBulgeHole'), f.bulge.hole);
    gl.uniform1f(u('uGlowNear'), f.bulge.near);
    gl.uniform1f(u('uPlaneNear'), f.planeNear ?? 0);
    gl.uniform1f(u('uStore'), STORE);
    gl.uniform2fv(u('uShift'), f.cam.shift || [0, 0]);
    gl.uniform2fv(u('uGalRot'), f.galRot);
    gl.uniform1i(u('uArmCount'), f.arms.count);
    gl.uniform4fv(u('uArms'), f.arms.params);
    gl.uniform3fv(u('uArmColors'), f.arms.colors);
  }

  // The lensed region around the hole (impact parameter up to 14 Rs) as an NDC rectangle.
  function holeRect(f) {
    const eye = f.cam.eye, dl = Math.hypot(...eye);
    const reach = 14 * f.rs;
    if (dl < reach * 1.05) return [-1, -1, 1, 1];
    const nh = eye.map(v => -v / dl);
    const alpha = Math.asin(reach / dl) * 1.04;
    const helper = Math.abs(nh[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const norm = a => { const l = Math.hypot(...a); return a.map(v => v / l); };
    const u = norm(cross(nh, helper)), v = cross(nh, u);
    const m = f.cam.viewProj;
    let x0 = 1, y0 = 1, x1 = -1, y1 = -1;
    for (let k = 0; k < 16; k++) {
      const phi = k * Math.PI / 8;
      const d = [0, 1, 2].map(i => nh[i] * Math.cos(alpha) + (u[i] * Math.cos(phi) + v[i] * Math.sin(phi)) * Math.sin(alpha));
      const p = d.map((di, i) => eye[i] + di);
      const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
      if (w <= 0.01) return [-1, -1, 1, 1];
      const x = (m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w;
      const y = (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const clampN = x => Math.max(-1, Math.min(1, x));
    return [clampN(x0 - 0.02), clampN(y0 - 0.02), clampN(x1 + 0.02), clampN(y1 + 0.02)];
  }

  function drawPlanets(f, front) {
    const sys = f.system;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(P.planet.p);
    const { u } = P.planet;
    gl.uniformMatrix4fv(u('uViewProj'), false, f.cam.viewProj);
    gl.uniform3fv(u('uCamPos'), f.cam.eye);
    gl.uniform3fv(u('uCamRight'), f.cam.right);
    gl.uniform3fv(u('uCamUp'), f.cam.up);
    gl.uniform3fv(u('uCamFwd'), f.cam.fwd);
    gl.uniform3fv(u('uSun'), sys.center);
    gl.uniform3fv(u('uSunColor'), sys.sunColor);
    gl.uniform4fv(u('uPlanets'), sys.planets);
    gl.uniform4fv(u('uPlanetLook'), sys.looks);
    gl.uniform4fv(u('uPlanetRing'), sys.rings);
    gl.uniform1f(u('uStore'), STORE);
    gl.uniform1f(u('uFade'), sys.fade);
    gl.uniform1i(u('uHover'), sys.hover ?? -1);
    gl.uniform1i(u('uFront'), front);
    gl.bindVertexArray(emptyVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sys.count);
  }

  const stats = { hdr, width: 0, height: 0, bgScale: 1, holeVisible: false };

  // f: {cam, time, rs, galRot, arms, galaxyGain, skyGain, bgScale, steps, exposure, bloom, dpr, minPx, holeNdc}
  function render(f) {
    if (gl.isContextLost()) return false;
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    sizeTarget(sceneTarget, W, H);
    sizeTarget(bgTarget, W * f.bgScale, H * f.bgScale);
    let mw = W / 2, mh = H / 2;
    for (const t of mips) { sizeTarget(t, mw, mh); mw /= 2; mh /= 2; }
    stats.width = W; stats.height = H; stats.bgScale = f.bgScale;

    gl.bindVertexArray(emptyVao);
    // 1. sky + galaxy
    bindTarget(bgTarget);
    gl.disable(gl.BLEND);
    gl.useProgram(P.background.p);
    sceneUniforms(P.background, f, bgTarget.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 1b. other galaxies, far behind everything (the black-hole pass then lenses or hides them)
    if (scene.galaxies?.count && f.galaxiesGain > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(P.galaxy.p);
      gl.uniformMatrix4fv(P.galaxy.u('uViewProj'), false, f.cam.viewProj);
      gl.uniform3fv(P.galaxy.u('uCamPos'), f.cam.eye);
      gl.uniform1f(P.galaxy.u('uStore'), STORE);
      gl.uniform1f(P.galaxy.u('uGain'), f.galaxiesGain);
      gl.bindVertexArray(scene.galaxies.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, scene.galaxies.count);
      gl.bindVertexArray(emptyVao);
    }
    // 2. black hole region, blended over by its coverage
    const rect = holeRect(f);
    stats.holeVisible = rect[2] > rect[0] && rect[3] > rect[1] && rect[0] < 1 && rect[2] > -1 && rect[1] < 1 && rect[3] > -1;
    if (stats.holeVisible && !f.debug?.noHole) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(P.hole.p);
      sceneUniforms(P.hole, f, bgTarget.h);
      gl.uniform4fv(P.hole.u('uRect'), rect);
      gl.uniform1i(P.hole.u('uSteps'), f.steps);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    // 3. lay the background into the full-resolution scene
    bindTarget(sceneTarget);
    gl.disable(gl.BLEND);
    gl.useProgram(P.copy.p);
    texture(0, bgTarget);
    gl.uniform1i(P.copy.u('uSrc'), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 4. orbits, links, nebulae, stars and notes, added on top; planets blended in front of or behind their star
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const focalPx = (f.cam.height / 2) / f.cam.tanHalf;
    const sys = f.system;
    if (sys && sys.fade > 0.003) {
      gl.useProgram(P.orbit.p);
      const { u } = P.orbit;
      gl.uniformMatrix4fv(u('uViewProj'), false, f.cam.viewProj);
      gl.uniform2f(u('uRes'), W, H);
      gl.uniform1f(u('uDpr'), f.dpr);
      gl.uniform3fv(u('uCenter'), sys.center);
      gl.uniform3fv(u('uAxisU'), sys.axisU);
      gl.uniform3fv(u('uAxisV'), sys.axisV);
      gl.uniform4fv(u('uOrbits'), sys.orbits);
      gl.uniform3fv(u('uColor'), sys.orbitColor);
      gl.uniform1f(u('uStore'), STORE);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 160 * sys.count);
      drawPlanets(f, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
    }
    if (scene.links?.count && !f.debug?.noLinks) {
      gl.useProgram(P.link.p);
      const { u } = P.link;
      gl.uniformMatrix4fv(u('uViewProj'), false, f.cam.viewProj);
      gl.uniform2fv(u('uGalRot'), f.galRot);
      gl.uniform2f(u('uRes'), W, H);
      gl.uniform1f(u('uDpr'), f.dpr);
      gl.uniform3fv(u('uCamPos'), f.cam.eye);
      gl.uniform1f(u('uTime'), f.time);
      gl.uniform1f(u('uRs'), f.rs);
      gl.uniform1f(u('uStore'), STORE);
      gl.uniform1f(u('uBase'), f.linkBase);
      gl.bindVertexArray(scene.links.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 82, scene.links.count);
    }
    gl.useProgram(P.star.p);
    {
      const { u } = P.star;
      gl.uniformMatrix4fv(u('uViewProj'), false, f.cam.viewProj);
      gl.uniform3fv(u('uCamPos'), f.cam.eye);
      gl.uniform3fv(u('uCamUp'), f.cam.up);
      gl.uniform2fv(u('uGalRot'), f.galRot);
      gl.uniform2f(u('uRes'), W, H);
      gl.uniform2fv(u('uHoleNdc'), f.holeNdc);
      gl.uniform1f(u('uRs'), f.rs);
      gl.uniform1f(u('uFocalPx'), focalPx);
      gl.uniform1f(u('uDpr'), f.dpr);
      gl.uniform1f(u('uMinPx'), f.minPx);
      gl.uniform1f(u('uTime'), f.time);
      gl.uniform1f(u('uStore'), STORE);
      gl.uniform1f(u('uHalo'), f.halo ?? 1);
      gl.uniform1f(u('uSunGrow'), f.sunGrow ?? 0);
      gl.uniformMatrix4fv(u('uPrevViewProj'), false, f.prev?.viewProj ?? f.cam.viewProj);
      gl.uniform2fv(u('uPrevGalRot'), f.prev?.galRot ?? f.galRot);
      gl.uniform1f(u('uShutter'), f.prev ? f.shutter ?? 0 : 0);
      const parts = [
        [scene.nebulae, f.nebulaGain, scene.nebulae?.count, f.debug?.noDust],
        [scene.stars, f.starGain, Math.min(scene.stars?.count || 0, f.starCount ?? Infinity), f.debug?.noDust],
        [scene.notes, f.noteGain ?? 1, scene.notes?.count, f.debug?.noNotes],
      ];
      for (const secondary of [false, true]) {
        gl.uniform1i(u('uSecondary'), secondary ? 1 : 0);
        for (const [part, gain, count, skip] of parts) {
          if (!part || !count || skip || !(gain > 0)) continue;
          if (secondary && part !== scene.notes) continue;
          gl.uniform1f(u('uGain'), gain);
          gl.uniform1i(u('uCount'), count);
          gl.uniform1i(u('uSunId'), part === scene.notes ? (f.sunId ?? -1) : -1);
          gl.bindVertexArray(part.vao);
          if (part !== scene.notes) gl.vertexAttrib4f(3, 1, 1, 0, 0);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        }
      }
    }
    if (sys && sys.fade > 0.003) drawPlanets(f, 1);
    gl.bindVertexArray(emptyVao);
    // 5. bloom
    gl.disable(gl.BLEND);
    gl.useProgram(P.down.p);
    gl.uniform1i(P.down.u('uSrc'), 0);
    gl.uniform1f(P.down.u('uDecode'), DECODE);
    gl.uniform1f(P.down.u('uStore'), STORE);
    gl.uniform1f(P.down.u('uThreshold'), f.bloom.threshold);
    gl.uniform1f(P.down.u('uKnee'), f.bloom.knee);
    let source = sceneTarget;
    const levels = Math.min(BLOOM_LEVELS, f.bloom.levels);
    for (let i = 0; i < levels; i++) {
      bindTarget(mips[i]);
      texture(0, source);
      gl.uniform2f(P.down.u('uTexel'), 1 / source.w, 1 / source.h);
      gl.uniform1i(P.down.u('uPrefilter'), i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      source = mips[i];
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(P.up.p);
    gl.uniform1i(P.up.u('uSrc'), 0);
    gl.uniform1f(P.up.u('uDecode'), DECODE);
    gl.uniform1f(P.up.u('uStore'), STORE);
    gl.uniform1f(P.up.u('uWeight'), f.bloom.scatter);
    for (let i = levels - 1; i > 0; i--) {
      bindTarget(mips[i - 1]);
      texture(0, mips[i]);
      gl.uniform2f(P.up.u('uTexel'), 1 / mips[i].w, 1 / mips[i].h);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    // 6. tone map to the screen
    gl.disable(gl.BLEND);
    bindTarget(null);
    gl.useProgram(P.composite.p);
    texture(0, sceneTarget);
    texture(1, mips[0]);
    const { u } = P.composite;
    gl.uniform1i(u('uScene'), 0);
    gl.uniform1i(u('uBloom'), 1);
    gl.uniform1f(u('uDecode'), DECODE);
    gl.uniform1f(u('uExposure'), f.exposure);
    gl.uniform1f(u('uBloomStrength'), f.bloom.strength);
    gl.uniform1f(u('uTime'), f.time);
    gl.uniform1f(u('uVignette'), f.vignette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
    return true;
  }

  function dispose() {
    for (const b of buffers) gl.deleteBuffer(b);
    for (const part of Object.values(scene)) if (part) gl.deleteVertexArray(part.vao);
    gl.deleteVertexArray(emptyVao);
    for (const t of [bgTarget, sceneTarget, ...mips]) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    for (const prog of Object.values(P)) gl.deleteProgram(prog.p);
  }

  return { gl, stats, setScene, updateState, render, dispose };
}
