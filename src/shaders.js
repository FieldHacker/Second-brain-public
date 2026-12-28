// GLSL for the Second Brain galaxy. Units: world units; the black hole sits at the origin with
// Schwarzschild radius uRs; the galaxy (and the accretion disk) lie in the plane y = 0.
// The ray-marched black hole is adapted from Second Brain Black Hole 0.1.3's accretion.js (MIT, williamwasen).

const HEADER = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

const NOISE = `
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float hash13(vec3 p3){p3=fract(p3*.1031);p3+=dot(p3,p3.zyx+31.32);return fract((p3.x+p3.y)*p3.z);}
vec3 hash33(vec3 p3){p3=fract(p3*vec3(.1031,.1030,.0973));p3+=dot(p3,p3.yxz+33.33);return fract((p3.xxy+p3.yxx)*p3.zyx);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x),mix(hash12(i+vec2(0,1)),hash12(i+vec2(1,1)),f.x),f.y);}
float fbm2(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*vnoise(p);p=p*2.03+vec2(17.1,9.7);a*=.5;}return s;}
float vnoise3(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(mix(hash13(i),hash13(i+vec3(1,0,0)),f.x),mix(hash13(i+vec3(0,1,0)),hash13(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash13(i+vec3(0,0,1)),hash13(i+vec3(1,0,1)),f.x),mix(hash13(i+vec3(0,1,1)),hash13(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fbm3(vec3 p){return .5*vnoise3(p)+.25*vnoise3(p*2.03+7.1)+.125*vnoise3(p*4.07-3.8)+.0625*vnoise3(p*8.1+1.3);}
`;

// Shared by the background and black-hole passes.
const SCENE = `
uniform vec3 uCamPos, uCamRight, uCamUp, uCamFwd;
uniform float uTanHalf, uAspect, uTime, uRs, uPixelAngle, uGalaxyGain, uStore, uSkyGain, uSkyFade, uGrid;
uniform vec2 uShift;
uniform vec2 uGalRot;
uniform int uArmCount;
uniform vec4 uArms[8];      // x: base angle, y: outer radius, z: brightness, w: highlight
uniform vec3 uArmColors[8];
uniform vec4 uBulgeK;       // 1/(2 sigma^2) across and up: bulge (xy), core (zw)
uniform vec2 uBulgeAmp;     // glow per unit length at the centre: bulge, core
uniform float uBulgeHole;   // 1/(2 h^2): the stars thin out right around the black hole
uniform float uGlowNear;    // 1/(2 L^2): close to the camera the glow gives way to single stars (0 = off)
uniform float uPlaneNear;   // the same for the disk's glow, which near the camera is drawn as stars
const float R_IN = 4.3;
const float WIND = 2.5;
const float INV_PITCH = 0.3714;   // 1/sqrt(1+WIND^2): angular offset -> distance across the arm
const float PI = 3.14159265;
const vec3 BULGE_COL = vec3(1., .66, .38);
const vec3 CORE_COL = vec3(1., .84, .62);

vec3 rayDir(vec2 ndc){ ndc += uShift; return normalize(uCamFwd + ndc.x*uTanHalf*uAspect*uCamRight + ndc.y*uTanHalf*uCamUp); }
vec2 toGalaxy(vec2 xz){ return vec2(xz.x*uGalRot.x + xz.y*uGalRot.y, -xz.x*uGalRot.y + xz.y*uGalRot.x); }

float erfApprox(float x){
  float a = abs(x), t = 1./(1. + .3275911*a);
  float poly = (((((1.061405429*t - 1.453152027)*t) + 1.421413741)*t - .284496736)*t + .254829592)*t;
  return sign(x)*(1. - poly*exp(-a*a));
}

// The bulge is a sum of flattened Gaussians, so the light along any straight piece of a ray has a
// closed form. kn adds a Gaussian fade around the camera (tc = the camera's distance to o).
float gaussLine(vec3 o, vec3 d, float t0, float t1, vec2 k, float kn, float tc){
  float a = k.x*(d.x*d.x + d.z*d.z) + k.y*d.y*d.y + kn;
  float b = k.x*(o.x*d.x + o.z*d.z) + k.y*o.y*d.y + kn*tc;
  float c = k.x*(o.x*o.x + o.z*o.z) + k.y*o.y*o.y + kn*tc*tc;
  float m = c - b*b/a;
  if (m > 40.) return 0.;
  float s = sqrt(a), u = b/a;
  return exp(-m)*.8862269*(erfApprox(s*(t1 + u)) - erfApprox(s*(t0 + u)))/s;
}
float gaussPart(vec3 o, vec3 d, float t0, float t1, vec2 k, float tc){
  vec2 kh = k + uBulgeHole;
  float v = gaussLine(o, d, t0, t1, k, 0., tc) - gaussLine(o, d, t0, t1, kh, 0., tc);
  if (uGlowNear > 0.) v -= gaussLine(o, d, t0, t1, k, uGlowNear, tc) - gaussLine(o, d, t0, t1, kh, uGlowNear, tc);
  return max(v, 0.);
}
vec3 bulgeLight(vec3 o, vec3 d, float t0, float t1, float tc){
  if (t1 <= t0) return vec3(0);
  return BULGE_COL*uBulgeAmp.x*gaussPart(o, d, t0, t1, uBulgeK.xy, tc)
       + CORE_COL*uBulgeAmp.y*gaussPart(o, d, t0, t1, uBulgeK.zw, tc);
}
// The same glow at one point (for the curved rays near the black hole). dist: from the camera.
vec3 bulgeAt(vec3 p, float dist){
  float r2 = dot(p.xz, p.xz);
  float hole = 1. - exp(-uBulgeHole*(r2 + p.y*p.y));
  float near = uGlowNear > 0. ? 1. - exp(-uGlowNear*dist*dist) : 1.;
  return (BULGE_COL*uBulgeAmp.x*exp(-(uBulgeK.x*r2 + uBulgeK.y*p.y*p.y))
        + CORE_COL*uBulgeAmp.y*exp(-(uBulgeK.z*r2 + uBulgeK.w*p.y*p.y)))*hole*near;
}

// Light emitted by the galaxy where a ray crosses its plane (q in the galaxy's own frame).
vec3 galaxyEmission(vec2 q, out float dust){
  float r = length(q);
  dust = 0.;
  if (r > 30.) return vec3(0);
  float theta = atan(q.y, q.x);
  float lr = log(max(r, .3) / R_IN);
  float clump = fbm2(q*.42 + vec2(3.1, uTime*.003));
  float grain = fbm2(q*1.9 + 11.3);
  vec3 col = vec3(0);
  for (int k = 0; k < 8; k++) {
    if (k >= uArmCount) break;
    vec4 arm = uArms[k];
    float d = theta - arm.x - WIND*lr;
    d -= 6.2831853*floor((d + PI)/6.2831853);
    float across = d*r*INV_PITCH;
    float w = .3 + .065*max(0., r - R_IN);
    float x = across/w;
    float radial = smoothstep(R_IN*.8, R_IN*1.1, r)*(1. - smoothstep(arm.y - .6, arm.y + 5.5, r));
    float body = exp(-x*x)*radial;
    float knots = pow(smoothstep(.5, .9, grain), 2.5)*exp(-pow((across - .25*w)/(.5*w), 2.))*radial;
    float lane = exp(-pow((across + .7*w)/(.3*w), 2.))*radial;
    float lift = 1. + arm.w*1.6;
    col += uArmColors[k]*(body*(.12 + 1.5*clump*clump) + knots*1.1)*arm.z*lift;
    dust += lane*(.45 + clump);
  }
  float disk = exp(-max(r - R_IN, 0.)/4.6)*smoothstep(2.4, 4.8, r)*(.45 + .8*clump)*(1. - smoothstep(22., 30., r));
  float ring = exp(-pow((r - 4.1)/.7, 2.))*(.4 + .7*grain);
  col += vec3(.5, .58, .85)*disk*.075 + vec3(1., .68, .38)*ring*.1;
  dust += exp(-pow((r - 4.9)/1.2, 2.))*(.35 + .9*clump)*smoothstep(.35, .7, grain + .25);
  col /= 1. + dust*.9;
  return col*uGalaxyGain;
}

// Distant sky: three layers of stars plus a faint band and nebulae. d is a unit direction.
vec3 starLayer(vec3 d, float scale, float density, float bright){
  vec3 p = d*scale;
  vec3 cell = floor(p);
  vec3 h = hash33(cell);
  if (h.x > density) return vec3(0);
  vec3 star = normalize(cell + .25 + .5*hash33(cell + 17.31));
  vec3 off = d - star;
  float dist2 = dot(off, off);
  float sigma = uPixelAngle*.6;
  float m = pow(h.y, 7.);
  float b = bright*(.05 + 5.*m)*exp(-dist2/(2.*sigma*sigma));
  vec3 tint = mix(vec3(1., .74, .52), vec3(.66, .8, 1.), h.z);
  float twinkle = .82 + .18*sin(uTime*(1.1 + 2.7*h.z) + h.y*53.);
  return tint*b*twinkle;
}
// Faint, tiny far-off galaxies: what's left of the sky out between the galaxies.
vec3 deepField(vec3 d){
  vec3 p = d*110.;
  vec3 cell = floor(p);
  vec3 h = hash33(cell);
  if (h.x > .22) return vec3(0);
  vec3 c = normalize(cell + .5 + .6*(hash33(cell + 3.7) - .5));
  vec3 off = d - c;
  vec3 a = normalize(cross(c, hash33(cell + 9.1) - .5)), b = cross(c, a);
  float size = .0005 + .002*h.y*h.y;
  float flat_ = .3 + .7*fract(h.z*13.7);
  float e = pow(dot(off, a)/size, 2.) + pow(dot(off, b)/(size*flat_), 2.);
  float bright = exp(-e*1.6)*(.015 + .05*h.z*h.z);
  return mix(vec3(1., .74, .52), vec3(.68, .78, 1.), fract(h.y*7.3))*bright;
}
vec3 sky(vec3 d){
  vec3 deep = deepField(d)*uSkyGain*mix(1., .2, uSkyFade);
  if (uSkyFade < .002) return deep;
  vec3 col = starLayer(d, 150., .045, 1.3) + starLayer(d, 290., .03, .6) + starLayer(d, 520., .022, .3);
  vec3 bandN = normalize(vec3(.32, .86, -.4));
  float lat = dot(d, bandN);
  float band = exp(-lat*lat/.03);
  float cloud = fbm3(d*3.1 + 2.);
  float wisps = fbm3(d*8.5 - 4.);
  vec3 tone = mix(vec3(.22, .26, .52), vec3(.5, .3, .45), fbm3(d*1.3 + 9.));
  col += tone*band*(.25 + cloud*cloud*1.6)*(.6 + .6*wisps)*.05;
  float neb = pow(fbm3(d*2.2 + 31.), 3.);
  col += mix(vec3(.12, .25, .45), vec3(.4, .12, .3), fbm3(d*1.7 - 13.))*neb*.06;
  return col*uSkyGain*uSkyFade + deep;
}

// A polar reference grid in the galaxy plane (fixed in space, so you can see the galaxy turn).
// Line widths come from how much the plane's radius and angle change across one pixel.
vec2 gGridFw = vec2(1.);
void gridFootprint(vec3 rd){
  float t = abs(uCamPos.y/(abs(rd.y) > 1e-5 ? rd.y : 1e-5));
  vec3 h = uCamPos + rd*t;
  float a = atan(h.z, h.x), a2 = atan(-h.z, -h.x);
  gGridFw = vec2(fwidth(length(h.xz)), min(fwidth(a), fwidth(a2)));
}
vec3 gridLight(vec3 p){
  float r = length(p.xz);
  if (r > 26.) return vec3(0);
  float fr = max(gGridFw.x, 1e-5), fa = max(gGridFw.y, 1e-6);
  float dr = abs(fract(r*.5 + .5) - .5)*2.;
  float ring = 1. - smoothstep(.45, 1.15, dr/fr);
  float major = abs(fract(r*.125 + .5) - .5)*8. < 1.01 ? 1. : 0.;
  float a = atan(p.z, p.x);
  float da = abs(fract(a/(PI/6.) + .5) - .5)*(PI/6.);
  float spoke = (1. - smoothstep(.45, 1.15, da/fa))*smoothstep(1.5, 3., r);
  float fade = (1. - smoothstep(19., 26., r))*(1. - smoothstep(.12, .35, fr*.5));
  return vec3(.35, .55, 1.)*max(ring*(.55 + .45*major), spoke*.6)*fade*.1*uGrid;
}

void planeHit(vec3 p, vec3 rd, float dist, inout vec3 col, inout float T){
  float dust;
  vec3 e = galaxyEmission(toGalaxy(p.xz), dust);
  float column = min(1./max(abs(rd.y), 1e-3), 5.);
  col += T*e*column*.35*(1. - exp(-uPlaneNear*dist*dist));
  if (uGrid > 0.) col += T*gridLight(p);
  T *= exp(-dust*column*.4);
}

// A straight piece of a ray: bulge glow in front of the plane, the plane, then the glow behind it.
void segment(vec3 ro, vec3 rd, float t0, float t1, float tc, inout vec3 col, inout float T){
  float tp = abs(rd.y) > 1e-6 ? -ro.y/rd.y : -1.;
  if (tp > t0 && tp < t1) {
    col += T*bulgeLight(ro, rd, t0, tp, tc);
    planeHit(ro + rd*tp, rd, tc + tp, col, T);
    col += T*bulgeLight(ro, rd, tp, t1, tc);
  } else col += T*bulgeLight(ro, rd, t0, t1, tc);
}
`;

export const FULLSCREEN_VS = HEADER + `
out vec2 vUV; out vec2 vNdc;
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUV = p; vNdc = p*2. - 1.;
  gl_Position = vec4(p*2. - 1., 0., 1.);
}`;

// Background: sky + galaxy, with weak-field lensing (all bending happens at closest approach).
export const BACKGROUND_FS = HEADER + NOISE + SCENE + `
in vec2 vNdc; out vec4 outColor;
void main(){
  vec3 rd = rayDir(vNdc);
  gridFootprint(rd);
  vec3 ro = uCamPos;
  vec3 col = vec3(0); float T = 1.;
  float tc = -dot(ro, rd);              // distance to the ray's closest approach (negative: behind us)
  vec3 pc = ro + rd*tc;
  float b = length(pc);
  // The black-hole pass covers everything that comes within 10 Rs ahead of us completely.
  if (tc > 0. && b < 10.*uRs) { outColor = vec4(0., 0., 0., 1.); return; }
  // Weak-field bending, applied in one go: only the part still ahead of the camera, so it fades
  // smoothly to nothing for rays whose closest approach is far behind (no seam where tc = 0).
  float x = uRs/max(b, 1e-4);
  float a = min(2.*x + 2.945*x*x, 2.5)*.5*(1. + tc/sqrt(tc*tc + b*b));
  float tb = max(tc, 0.);
  segment(ro, rd, 0., tb, 0., col, T);
  vec3 nd = b > 1e-4 ? normalize(rd*cos(a) - (pc/b)*sin(a)) : rd;
  segment(ro + rd*tb, nd, 0., 1e9, tb, col, T);
  outColor = vec4((col + T*sky(nd))*uStore, 1.);
}`;

export const HOLE_VS = HEADER + `
uniform vec4 uRect;   // ndc x0, y0, x1, y1 covering the lensed region
out vec2 vNdc;
void main(){
  vec2 c = vec2((gl_VertexID & 1) == 0 ? 0. : 1., gl_VertexID < 2 ? 0. : 1.);
  vNdc = mix(uRect.xy, uRect.zw, c);
  gl_Position = vec4(vNdc, 0., 1.);
}`;

// The black hole: null rays integrated through a Schwarzschild-like potential (in units of Rs),
// crossing the accretion disk and the galaxy plane. Rays that fall in are captured (the shadow).
export const HOLE_FS = HEADER + NOISE + SCENE + `
in vec2 vNdc; out vec4 outColor;
uniform int uSteps;
const float B_MAX = 14.;
const float B_FADE = 10.;
const float RSPH = 26.;

vec3 acceleration(vec3 p, float h2){ float r2 = dot(p, p); return -1.5*h2*p/(r2*r2*sqrt(r2)); }

// Accretion plasma (positions in Rs). Approaching side is Doppler-boosted.
vec3 plasma(vec3 p, vec3 direction, out float density){
  float x = p.x, y = -p.z, r = length(vec2(x, y));
  float window = smoothstep(2.85, 3.5, r)*(1. - smoothstep(7., 11.8, r));
  if (window < .0001) { density = 0.; return vec3(0); }
  float a = atan(y, x);
  float omega = .31*pow(3.4/r, 1.5);
  float phase = a - uTime*omega;
  float drift = r + uTime*.018;
  vec3 q = vec3(cos(phase), sin(phase), drift*.30);
  float flow = .56*vnoise3(q*vec3(4., 4., 5.) + vec3(0, 0, uTime*.065)) + .28*vnoise3(q*vec3(8.1, 8.1, 10.) + 7.1) + .16*vnoise3(q*16.3 - 3.8);
  vec3 qd = vec3(cos(phase)*13., sin(phase)*13., drift*2.7) + flow*2.7 + uTime*.038;
  float detail = .56*vnoise3(qd) + .28*vnoise3(qd*2.03 + 7.1) + .16*vnoise3(qd*4.07 - 3.8);
  vec3 qf = vec3(cos(phase)*5., sin(phase)*5., drift*3.8) + vec3(flow*2., flow*2., flow*4.);
  float filament = .56*vnoise3(qf) + .28*vnoise3(qf*2.03 + 7.1) + .16*vnoise3(qf*4.07 - 3.8);
  float lanes = pow(smoothstep(.24, .80, filament), 3.);
  float knots = pow(smoothstep(.25, .88, detail), 2.);
  float energy = (.10 + lanes*2.2 + knots*2.8)*(.30 + 1.1*flow);
  energy *= .28 + 1.55*vnoise3(vec3(cos(phase)*2.2, sin(phase)*2.2, uTime*.13));
  float falloff = pow(3.8/r, 3.);
  density = window*(.22 + energy*.55);
  vec3 velocity = normalize(vec3(p.z, 0., -p.x))*sqrt(.5/max(r - 1., 1.));
  float doppler = clamp(1./(1. + dot(velocity, direction)), .62, 1.7);
  float heat = clamp(.85 - (r - 3.)*.075 + knots*.25, 0., 1.);
  vec3 tint = mix(vec3(1., .27, .055), vec3(1., .80, .49), heat);
  tint = mix(tint, vec3(1., .95, .82), smoothstep(.72, 1., heat)*.62);
  return tint*(1.8*falloff*energy*window*pow(doppler, 2.3));
}

void main(){
  vec3 rd = rayDir(vNdc);
  gridFootprint(rd);
  vec3 origin = uCamPos/uRs;
  float closest = -dot(origin, rd);
  float b2 = max(0., dot(origin, origin) - closest*closest);
  float b = sqrt(b2);
  if (b > B_MAX || closest < 0.) discard;
  float coverage = 1. - smoothstep(B_FADE, B_MAX, b);
  vec3 col = vec3(0); float T = 1.;
  vec3 p;
  float travelled = 0.;   // world distance along the ray so far
  if (dot(origin, origin) > RSPH*RSPH) {
    float tEnter = closest - sqrt(max(0., RSPH*RSPH - b2));
    segment(uCamPos, rd, 0., tEnter*uRs, 0., col, T);
    p = origin + rd*tEnter;
    travelled = tEnter*uRs;
  } else p = origin;
  vec3 radial = normalize(p);
  float vr = dot(rd, radial);
  float r0 = length(p);
  vec3 velocity = rd - radial*vr + radial*sign(vr)*sqrt(max(1e-4, vr*vr + b2/(r0*r0*r0)));
  bool captured = false;
  for (int i = 0; i < 220; i++) {
    if (i >= uSteps) break;
    float r = length(p);
    if (r < 1.015) { captured = true; break; }
    if (r > RSPH + .5 && dot(p, velocity) > 0.) break;
    float ds = clamp(r*.105, .055, 1.6);
    vec3 a = acceleration(p, b2);
    vec3 next = p + velocity*ds + .5*a*ds*ds;
    vec3 nextV = velocity + .5*(a + acceleration(next, b2))*ds;
    float stepLen = length(next - p)*uRs;
    col += T*bulgeAt((p + next)*.5*uRs, travelled + stepLen*.5)*stepLen;
    travelled += stepLen;
    float h0 = p.y, h1 = next.y;
    float across = clamp(h0/(abs(h0 - h1) < 1e-5 ? 1e-5 : h0 - h1), 0., 1.);
    vec3 s = mix(p, next, across);
    float diskR = length(s.xz);
    float thickness = .075 + .009*diskR;
    if (diskR < 13.5 && (min(abs(h0), abs(h1)) < thickness*3. || h0*h1 < 0.)) {
      float density;
      vec3 light = plasma(s, normalize(velocity), density);
      float dh = abs(h1 - h0);
      float column = dh > 1e-4
        ? abs(erfApprox(h1/thickness) - erfApprox(h0/thickness))*.8862269*length(next - p)/dh
        : exp(-pow((h0 + h1)*.5/thickness, 2.))*length(next - p)/thickness;
      float optical = column*.22;
      col += T*light*optical;
      T *= exp(-density*optical*.65);
    }
    if (h0*h1 < 0. && diskR > 12.) planeHit(s*uRs, normalize(velocity), travelled, col, T);
    p = next; velocity = nextV;
  }
  if (!captured) {
    vec3 out_ = normalize(velocity);
    segment(p*uRs, out_, 1e-4, 1e9, travelled, col, T);
    col += T*sky(out_);
  }
  outColor = vec4(col*coverage*uStore, coverage);
}`;

// Copies one target into another (bilinear), used to lay the background under the stars.
export const COPY_FS = HEADER + `
in vec2 vUV; out vec4 outColor; uniform sampler2D uSrc;
void main(){ outColor = vec4(texture(uSrc, vUV).rgb, 1.); }`;

// Stars: the galaxy's own stars, nebulae and notes. Point-mass lensing in the vertex shader
// (primary image for everything, secondary image for notes).
export const STAR_VS = HEADER + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aColor;
layout(location=2) in vec4 aParams;   // size (world), brightness, seed, kind (0 star, 1 note, 2 hub, 3 nebula)
layout(location=3) in vec4 aState;    // visible, emphasis, ring, pulse
uniform mat4 uViewProj;
uniform vec3 uCamPos, uCamUp;
uniform vec2 uGalRot, uRes, uHoleNdc;
uniform float uRs, uFocalPx, uDpr, uMinPx, uGain, uSunGrow;
uniform int uSunId, uCount;
uniform bool uSecondary;
uniform mat4 uPrevViewProj;   // last frame's camera, for motion streaks
uniform vec2 uPrevGalRot;
uniform float uShutter;       // 0 = no streaks
out vec2 vUV; out vec3 vColor; out float vIntensity; out float vKind; out vec4 vState; out float vSeed; out float vSeg; out float vSun;
void main(){
  gl_Position = vec4(2., 2., 2., 1.);
  if (aState.x < .003 || gl_InstanceID >= uCount) return;
  vec2 c = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.);
  float kind = aParams.w;
  bool note = kind > .5 && kind < 2.5;
  vec3 world = vec3(aPos.x*uGalRot.x - aPos.z*uGalRot.y, aPos.y, aPos.x*uGalRot.y + aPos.z*uGalRot.x);
  vec3 rel = world - uCamPos; float ds = length(rel); vec3 n = rel/ds;
  float dl = length(uCamPos); vec3 nh = -uCamPos/dl;
  float cosb = dot(n, nh);
  bool lensed = ds > dl && cosb > 0.;
  if (uSecondary && (!lensed || !note)) return;
  vec3 dir = n; float mag = 1., occl = 1.; vec2 stretch = vec2(1.);
  if (lensed) {
    float beta = acos(clamp(cosb, -1., 1.));
    float thE2 = 2.*uRs*(ds - dl)/(ds*dl);
    float root = sqrt(beta*beta + 4.*thE2);
    float th = uSecondary ? .5*(beta - root) : .5*(beta + root);
    vec3 perp = n - nh*cosb; float pl = length(perp);
    vec3 axis = pl > 1e-6 ? perp/pl : uCamUp;
    dir = nh*cos(th) + axis*sin(th);
    float u = beta/sqrt(thE2);
    float base = (u*u + 2.)/(2.*u*sqrt(u*u + 4.) + 1e-4);
    mag = uSecondary ? max(base - .5, 0.) : base + .5;
    float tang = abs(th)/max(beta, 1e-4);
    stretch = vec2(clamp(mag/max(tang, 1e-3), .3, 2.5), clamp(tang, .3, 4.5));
    mag = min(mag, 5.);
    float shadow = 2.598*uRs/dl;
    occl = smoothstep(shadow, shadow*1.15, abs(th));
    if (uSecondary && mag*occl < .03) return;
  }
  vec4 clip = uViewProj*vec4(uCamPos + dir, 1.);
  if (clip.w <= 0.) return;
  vec2 center = clip.xy/clip.w;
  float trueRadius = aParams.x*uFocalPx/ds;   // CSS pixels
  float px, extent, intensity = aParams.y;
  if (kind > 2.5) {
    // nebula: an extended glow drawn at its real size; it thins out as you fly into it
    px = min(trueRadius, 1.2*uRes.y/uDpr);
    extent = 1.;
    intensity *= smoothstep(aParams.x*.5, aParams.x*2.5, ds);
  } else {
    float lo = note ? uMinPx : .8;
    float cap = kind > 1.5 ? 9. : (note ? 6.5 : 1.8);
    if (gl_InstanceID == uSunId) cap = mix(cap, 26., uSunGrow);
    px = clamp(trueRadius, lo, cap);
    // Too small to see as a disc: keep the star's total light rather than its size, so the
    // galaxy seen from far away doesn't pile up into a white blob.
    if (trueRadius < lo) intensity *= max(trueRadius*trueRadius/(lo*lo), note ? .12 : 0.);
    extent = kind > 1.5 ? 10. : (note ? 5.5 : 3.);
  }
  px *= uDpr*(1. + .45*aState.z);
  vec2 radialDir = normalize((center - uHoleNdc)*uRes + vec2(1e-5, 0.));
  vec2 tangDir = vec2(-radialDir.y, radialDir.x);
  vec2 offset = lensed ? radialDir*c.x*stretch.x + tangDir*c.y*stretch.y : c;
  // Motion streaks: a star that moved across the screen since the last frame is drawn as a short
  // capsule back along its path, like a camera with an open shutter (only the galaxy's own stars).
  float seg = 0.;
  if (kind < .5 && uShutter > 0. && !(lensed && max(stretch.x, stretch.y) > 1.15)) {
    vec3 prevWorld = vec3(aPos.x*uPrevGalRot.x - aPos.z*uPrevGalRot.y, aPos.y, aPos.x*uPrevGalRot.y + aPos.z*uPrevGalRot.x);
    vec4 pc = uPrevViewProj*vec4(prevWorld, 1.), cc = uViewProj*vec4(world, 1.);
    if (pc.w > 0. && cc.w > 0.) {
      vec2 moved = (cc.xy/cc.w - pc.xy/pc.w)*uRes*.5*uShutter;
      float len = min(length(moved), 90.*uDpr);
      if (len > .75) {
        vec2 axis = moved/length(moved), perp = vec2(-axis.y, axis.x);
        seg = .5*len/(px*extent);
        offset = axis*(c.x*(seg + 1.) - seg) + perp*c.y;
      }
    }
  }
  gl_Position = vec4(center + offset*px*extent*2./uRes, 0., 1.);
  vUV = seg > 0. ? vec2(c.x*(seg + 1.), c.y)*extent : c*extent;
  vSeg = seg*extent;
  vColor = aColor;
  float e = aState.y;
  float emphasis = e < 1. ? mix(.12, 1., e) : 1. + (e - 1.)*.42;
  vIntensity = intensity*mag*occl*aState.x*emphasis*uGain/(1. + .9*seg*extent);
  vKind = lensed && kind > 1.5 && kind < 2.5 ? 1. : kind;
  vState = aState;
  vSeed = aParams.z;
  vSun = gl_InstanceID == uSunId ? uSunGrow : 0.;
}`;

export const STAR_FS = HEADER + NOISE + `
in vec2 vUV; in vec3 vColor; in float vIntensity; in float vKind; in vec4 vState; in float vSeed; in float vSeg; in float vSun;
uniform float uTime, uStore, uHalo;
out vec4 outColor;
void main(){
  float r2 = dot(vUV, vUV);
  float r = sqrt(r2);
  vec3 col;
  if (vKind < .5) {
    float along = max(abs(vUV.x) - vSeg, 0.);
    float core = exp(-(along*along + vUV.y*vUV.y)*1.8);
    col = mix(vColor, vec3(1.), .3)*core*1.4;
  } else if (vKind > 2.5) {
    if (r > 1.) discard;
    vec2 q = vUV*2.1 + vSeed*41.;
    float n = fbm2(q);
    float wisp = fbm2(q*2.4 + vec2(5.2, 1.7) + n*1.8);
    float shape = 1. - smoothstep(.15, 1., r + (n - .5)*.75);
    col = vColor*shape*shape*(.25 + 1.6*wisp*wisp)*(.55 + .9*n);
  } else {
    float core = exp(-r2*1.9);
    float halo = exp(-r*1.05)*.5*mix(uHalo, 1., clamp(vState.y - 1., 0., 1.));
    col = vColor*(core*2.4 + halo) + vec3(1.)*core*core*1.6;
    if (vKind > 1.5) {
      float s = 0.;
      for (int i = 0; i < 3; i++) {
        float a = float(i)*1.0471976 + 1.5708;
        vec2 d = vec2(cos(a), sin(a));
        float along = abs(dot(vUV, d)), off = abs(dot(vUV, vec2(-d.y, d.x)));
        s += exp(-off*off*16.)*exp(-along*.38);
      }
      s += .45*exp(-vUV.y*vUV.y*22.)*exp(-abs(vUV.x)*.75);
      col += mix(vColor, vec3(1.), .55)*s*.5*(1. - .85*vSun);   // a star seen up close as a sun loses its spikes
    }
    if (vState.z > .01) {
      float ring = exp(-pow((r - 2.4)/.15, 2.));
      col += mix(vColor, vec3(1.), .55)*ring*vState.z*1.05;
    }
    if (vState.w > .01) {
      float ph = fract(uTime*.55 + vSeed);
      float pulse = exp(-pow((r - mix(1.4, 5., ph))/.22, 2.))*(1. - ph);
      col += vColor*pulse*vState.w*1.4;
    }
  }
  col *= vIntensity;
  if (max(col.r, max(col.g, col.b)) < .0015) discard;
  outColor = vec4(col*uStore, 1.);
}`;

// Other galaxies, far off in every direction: flat discs for spirals, camera-facing ellipses for
// ellipticals, clumpy patches for irregulars. Drawn behind everything, unlensed.
export const GALAXY_VS = HEADER + `
layout(location=0) in vec3 aCenter;
layout(location=1) in vec3 aU;
layout(location=2) in vec3 aV;
layout(location=3) in vec3 aParams;   // radius, type (0 spiral, 1 elliptical, 2 irregular), seed
uniform mat4 uViewProj;
uniform vec3 uCamPos;
out vec2 vUV; out vec3 vParams; out float vFace;
void main(){
  vec2 c = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.)*1.3;
  vec3 u = aU, v = aV;
  vec3 toCam = normalize(uCamPos - aCenter);
  if (aParams.y > .5 && aParams.y < 1.5) {
    vec3 helper = abs(toCam.y) < .95 ? vec3(0., 1., 0.) : vec3(1., 0., 0.);
    vec3 a = normalize(cross(helper, toCam)), b = cross(toCam, a);
    float ang = aParams.z*6.2831853, q = .5 + .45*fract(aParams.z*7.31);
    u = a*cos(ang) + b*sin(ang);
    v = (-a*sin(ang) + b*cos(ang))*q;
  }
  vec4 clip = uViewProj*vec4(aCenter + (u*c.x + v*c.y)*aParams.x, 1.);
  gl_Position = vec4(clip.xy, 0., clip.w);
  vUV = c; vParams = aParams;
  vFace = abs(dot(toCam, normalize(cross(aU, aV))));
}`;

export const GALAXY_FS = HEADER + NOISE + `
in vec2 vUV; in vec3 vParams; in float vFace;
uniform float uStore, uGain;
out vec4 outColor;
void main(){
  float r = length(vUV);
  if (r > 1.3) discard;
  float type = vParams.y, seed = vParams.z;
  vec3 col;
  if (type < .5) {
    float a = atan(vUV.y, vUV.x);
    float wind = 2.6 + 2.2*seed;
    float spiral = pow(.5 + .5*cos(2.*(a - wind*log(max(r, .04))) + seed*20.), 2.5);
    float clumps = fbm2(vUV*6. + seed*31.);
    float disk = exp(-r*3.4)*(1. - smoothstep(.85, 1.3, r));
    float bulge = exp(-r*r*70.);
    col = mix(vec3(.5, .62, 1.), vec3(1., .78, .62), exp(-r*4.))*disk*(.22 + 1.3*spiral*clumps);
    col += vec3(1., .82, .6)*bulge*(.9 + .7*(1. - vFace));
  } else if (type < 1.5) {
    col = vec3(1., .8, .58)*exp(-pow(r*3.6, .8))*1.3;
  } else {
    float n = fbm2(vUV*3.2 + seed*17.);
    float m = fbm2(vUV*7. - seed*9.);
    col = vec3(.62, .72, 1.)*exp(-r*2.6)*pow(n, 2.)*2.2 + vec3(1., .55, .75)*pow(max(m - .55, 0.), 2.)*exp(-r*2.)*6.;
  }
  col *= uGain*(1. - smoothstep(.75, 1.28, r));
  if (max(col.r, max(col.g, col.b)) < .0004) discard;
  outColor = vec4(col*uStore, 1.);
}`;

// Orbits of the open note's planets: thin rings, one instance per ring segment.
export const ORBIT_VS = HEADER + `
uniform mat4 uViewProj;
uniform vec2 uRes;
uniform float uDpr;
uniform vec3 uCenter, uAxisU, uAxisV;
uniform vec4 uOrbits[8];   // radius, brightness, highlight, phase of the planet
const float SEG = 160.;
out float vSide; out float vHalf; out float vAlpha; out float vTrail;
void main(){
  gl_Position = vec4(2., 2., 2., 1.);
  int ring = gl_InstanceID/int(SEG);
  float k = float(gl_InstanceID - ring*int(SEG));
  vec4 o = uOrbits[ring];
  if (o.y < .002) return;
  float a0 = 6.2831853*k/SEG, a1 = 6.2831853*(k + 1.)/SEG;
  vec3 p0 = uCenter + (uAxisU*cos(a0) + uAxisV*sin(a0))*o.x;
  vec3 p1 = uCenter + (uAxisU*cos(a1) + uAxisV*sin(a1))*o.x;
  vec4 c0 = uViewProj*vec4(p0, 1.), c1 = uViewProj*vec4(p1, 1.);
  if (c0.w < .002 || c1.w < .002) return;
  vec2 s0 = c0.xy/c0.w, s1 = c1.xy/c1.w;
  vec2 tangent = normalize((s1 - s0)*uRes + vec2(1e-6, 0.));
  vec2 normal = vec2(-tangent.y, tangent.x);
  float side = (gl_VertexID & 1) == 0 ? -1. : 1.;
  float lineHalf = mix(.45, .9, o.z)*uDpr;
  float half_ = lineHalf + 1.;
  vec2 s = gl_VertexID < 2 ? s0 : s1;
  gl_Position = vec4(s + normal*side*half_*2./uRes, 0., 1.);
  vSide = side*half_; vHalf = lineHalf;
  // brighter just behind the planet, like a trail
  float behind = mod(o.w - (gl_VertexID < 2 ? a0 : a1), 6.2831853);
  vTrail = exp(-behind*1.4);
  vAlpha = o.y*mix(1., 1.8, o.z);
}`;

export const ORBIT_FS = HEADER + `
in float vSide; in float vHalf; in float vAlpha; in float vTrail;
uniform vec3 uColor;
uniform float uStore;
out vec4 outColor;
void main(){
  float edge = clamp(vHalf + .5 - abs(vSide), 0., 1.);
  outColor = vec4(uColor*vAlpha*edge*(.35 + 1.4*vTrail)*uStore, 1.);
}`;

// Planets: lit spheres with procedural surfaces, blended over what's behind them.
export const PLANET_VS = HEADER + `
uniform mat4 uViewProj;
uniform vec3 uCamPos, uCamRight, uCamUp, uSun;
uniform vec4 uPlanets[8];   // world xyz, radius
uniform vec4 uPlanetRing[8]; // ring axis, outer radius in planet radii (0 = no ring)
uniform int uFront;          // 1: planets nearer than their star; 0: those behind it
out vec2 vUV; flat out int vId;
void main(){
  gl_Position = vec4(2., 2., 2., 1.);
  vec4 pl = uPlanets[gl_InstanceID];
  if (pl.w <= 0.) return;
  vec3 rel = pl.xyz - uCamPos, sunRel = uSun - uCamPos;
  bool front = dot(rel, rel) < dot(sunRel, sunRel);
  if (front != (uFront == 1)) return;
  float reach = uPlanetRing[gl_InstanceID].w > 0. ? uPlanetRing[gl_InstanceID].w + .1 : 1.35;
  vec2 c = vec2((gl_VertexID & 1) == 0 ? -1. : 1., gl_VertexID < 2 ? -1. : 1.)*reach;
  vec4 center = uViewProj*vec4(pl.xyz, 1.);
  if (center.w < pl.w*2.) return;
  vec4 clip = uViewProj*vec4(pl.xyz + (uCamRight*c.x + uCamUp*c.y)*pl.w, 1.);
  gl_Position = vec4(clip.xy, 0., clip.w);
  vUV = c; vId = gl_InstanceID;
}`;

export const PLANET_FS = HEADER + NOISE + `
in vec2 vUV; flat in int vId;
uniform vec4 uPlanets[8];
uniform vec4 uPlanetLook[8];   // surface colour, kind (0 rocky, 1 gas giant, 2 ice giant) + seed
uniform vec4 uPlanetRing[8];
uniform vec3 uCamRight, uCamUp, uCamFwd, uSun, uSunColor;
uniform float uStore, uFade;
uniform int uHover;
out vec4 outColor;
void main(){
  float r2 = dot(vUV, vUV);
  vec4 look = uPlanetLook[vId];
  float kind = floor(look.w), seed = fract(look.w);
  vec3 center = uPlanets[vId].xyz;
  vec3 L = normalize(uSun - center);
  float r = sqrt(r2);
  vec3 col; float alpha;
  if (r2 < 1.) {
    vec3 n = normalize(uCamRight*vUV.x + uCamUp*vUV.y - uCamFwd*sqrt(1. - r2));
    float lambert = max(dot(n, L), 0.);
    vec3 surface;
    if (kind < .5) {
      float land = fbm3(n*2.6 + seed*19.);
      float crater = fbm3(n*9. - seed*7.);
      surface = look.rgb*(.55 + .7*land)*(.8 + .35*crater);
    } else if (kind < 1.5) {
      float lat = n.y + .12*(fbm3(n*3. + seed*13.) - .5);
      float bands = .5 + .5*sin(lat*(14. + 10.*seed) + seed*40.);
      float storm = smoothstep(.62, .75, fbm3(n*4.5 + seed*5.));
      surface = mix(look.rgb*.75, mix(look.rgb, vec3(1., .95, .88), .35), bands) + vec3(.25, .1, .05)*storm;
    } else {
      float bands = .5 + .5*sin((n.y + .05*fbm3(n*2. + seed*3.))*8.);
      surface = look.rgb*(.8 + .25*bands);
    }
    float terminator = smoothstep(-.05, .25, dot(n, L));
    col = surface*uSunColor*(lambert*1.25*terminator + .015);
    float rim = pow(1. - sqrt(1. - r2), 3.)*max(dot(normalize(n + L*.6), L), 0.);
    col += mix(look.rgb, vec3(.6, .75, 1.), .5)*rim*.9*uSunColor;
    alpha = 1. - smoothstep(.97, 1., r);
  } else {
    float glow = exp(-(r - 1.)*14.);
    vec2 l2 = vec2(dot(L, uCamRight), dot(L, uCamUp));
    float lit = clamp(.5 + .6*dot(normalize(vUV), l2), 0., 1.);
    col = mix(look.rgb, vec3(.6, .75, 1.), .6)*glow*lit*.6*uSunColor;
    alpha = glow*lit*.5;
  }
  // Rings: where this pixel's view ray crosses the ring plane, unless the planet is in front.
  vec4 ringInfo = uPlanetRing[vId];
  if (ringInfo.w > 0.) {
    vec3 P0 = uCamRight*vUV.x + uCamUp*vUV.y;
    vec3 N = ringInfo.xyz;
    float facing = dot(uCamFwd, N);
    if (abs(facing) > 1e-3) {
      float t = -dot(P0, N)/facing;
      vec3 H = P0 + uCamFwd*t;
      float rho = length(H), inner = 1.32, outer = ringInfo.w;
      bool behindPlanet = r2 < 1. && t > -sqrt(max(1. - r2, 0.));
      if (rho > inner && rho < outer && !behindPlanet) {
        float x = (rho - inner)/(outer - inner);
        float bands = fbm2(vec2(x*16., seed*9.));
        float gap = 1. - .85*exp(-pow((x - .63)/.025, 2.));
        float a = (.18 + .62*bands*bands)*smoothstep(0., .06, x)*(1. - smoothstep(.9, 1., x))*gap;
        vec3 v = -H;
        float proj = dot(v, L);
        float shade = proj > 0. && dot(v, v) - proj*proj < 1. ? .12 : 1.;
        vec3 rc = mix(look.rgb, vec3(.93, .87, .76), .55)*uSunColor*(abs(dot(N, L))*.95 + .1)*shade;
        col = rc*a + col*(1. - a);
        alpha = a + alpha*(1. - a);
      }
    }
  }
  if (vId == uHover) {
    float ring = exp(-pow((r - 1.22)/.04, 2.));
    col += vec3(.75, .85, 1.)*ring*.8; alpha = max(alpha, ring*.8);
  }
  outColor = vec4(col*uFade*uStore, alpha*uFade);
}`;

// Links: quadratic arcs pulled toward the core and lifted off the disk, with travelling light.
export const LINK_VS = HEADER + `
layout(location=0) in vec3 aA;
layout(location=1) in vec3 aB;
layout(location=2) in vec3 aColA;
layout(location=3) in vec3 aColB;
layout(location=4) in vec4 aState;   // visible, emphasis, flow speed, phase
uniform mat4 uViewProj;
uniform vec2 uGalRot, uRes;
uniform float uDpr;
const float SEG = 40.;
out float vT; out float vSide; out vec3 vColor; out vec4 vState; out vec3 vWorld;
vec3 toWorld(vec3 p){ return vec3(p.x*uGalRot.x - p.z*uGalRot.y, p.y, p.x*uGalRot.y + p.z*uGalRot.x); }
vec3 bez(vec3 a, vec3 c, vec3 b, float t){ float u = 1. - t; return u*u*a + 2.*u*t*c + t*t*b; }
void main(){
  gl_Position = vec4(2., 2., 2., 1.);
  if (aState.x < .003) return;
  float t = float(gl_VertexID/2)/SEG;
  float side = (gl_VertexID & 1) == 0 ? -1. : 1.;
  vec3 a = toWorld(aA), b = toWorld(aB);
  float len = length(b - a);
  vec3 ctrl = (a + b)*.5*.8 + vec3(0., .12 + .14*len, 0.);
  vec3 p = bez(a, ctrl, b, t);
  vec4 c = uViewProj*vec4(p, 1.);
  vec4 c0 = uViewProj*vec4(bez(a, ctrl, b, max(t - .015, 0.)), 1.);
  vec4 c1 = uViewProj*vec4(bez(a, ctrl, b, min(t + .015, 1.)), 1.);
  if (c.w <= .02 || c0.w <= .02 || c1.w <= .02) return;
  vec2 s = c.xy/c.w;
  vec2 tangent = normalize((c1.xy/c1.w - c0.xy/c0.w)*uRes + vec2(1e-6, 0.));
  vec2 normal = vec2(-tangent.y, tangent.x);
  float width = mix(.9, 2.6, clamp(aState.y - 1., 0., 1.))*uDpr;
  float half_ = width*.5 + 1.;
  gl_Position = vec4(s + normal*side*half_*2./uRes, 0., 1.);
  vT = t; vSide = side*half_/max(width*.5, .5);
  vColor = mix(aColA, aColB, t); vState = aState; vWorld = p;
}`;

export const LINK_FS = HEADER + `
in float vT; in float vSide; in vec3 vColor; in vec4 vState; in vec3 vWorld;
uniform vec3 uCamPos;
uniform float uTime, uRs, uStore, uBase;
out vec4 outColor;
void main(){
  float edge = 1. - smoothstep(1., 1.6, abs(vSide));
  vec3 rel = vWorld - uCamPos; float ds = length(rel); float dl = length(uCamPos);
  if (ds > dl) {
    float ang = acos(clamp(dot(rel/ds, -uCamPos/dl), -1., 1.));
    if (ang < 2.598*uRs/dl*1.06) discard;
  }
  float ends = smoothstep(0., .05, vT)*smoothstep(1., .95, vT);
  float base = uBase*vState.y;
  float packet = 0.;
  if (vState.z > 0.) {
    float head = fract(uTime*vState.z + vState.w);
    float d = vT - head;
    packet = d < 0. ? exp(d*16.) : exp(-d*140.);
    packet *= min(vState.y, 1.8)*.85;
  }
  float a = (base + packet)*edge*ends*vState.x;
  if (a < .001) discard;
  outColor = vec4(vColor*a*uStore, 1.);
}`;

// Bloom: 13-tap downsample with a soft threshold on the first pass, tent upsample.
export const DOWN_FS = HEADER + `
in vec2 vUV; out vec4 outColor;
uniform sampler2D uSrc; uniform vec2 uTexel; uniform bool uPrefilter; uniform float uThreshold, uKnee, uDecode, uStore;
vec3 tap(vec2 o){ return texture(uSrc, vUV + uTexel*o).rgb*uDecode; }
void main(){
  vec3 a = tap(vec2(-2,-2)), b = tap(vec2(0,-2)), c = tap(vec2(2,-2));
  vec3 d = tap(vec2(-1,-1)), e = tap(vec2(1,-1));
  vec3 f = tap(vec2(-2,0)), g = tap(vec2(0,0)), h = tap(vec2(2,0));
  vec3 i = tap(vec2(-1,1)), j = tap(vec2(1,1));
  vec3 k = tap(vec2(-2,2)), l = tap(vec2(0,2)), m = tap(vec2(2,2));
  vec3 col = (d + e + i + j)*.125 + (a + b + f + g)*.03125 + (b + c + g + h)*.03125 + (f + g + k + l)*.03125 + (g + h + l + m)*.03125;
  if (uPrefilter) {
    float br = max(col.r, max(col.g, col.b));
    float soft = clamp(br - uThreshold + uKnee, 0., 2.*uKnee);
    soft = soft*soft/(4.*uKnee + 1e-4);
    col *= max(soft, br - uThreshold)/max(br, 1e-4);
  }
  outColor = vec4(col*uStore, 1.);
}`;

export const UP_FS = HEADER + `
in vec2 vUV; out vec4 outColor;
uniform sampler2D uSrc; uniform vec2 uTexel; uniform float uDecode, uStore, uWeight;
vec3 tap(vec2 o){ return texture(uSrc, vUV + uTexel*o).rgb*uDecode; }
void main(){
  vec3 col = tap(vec2(-1,-1)) + 2.*tap(vec2(0,-1)) + tap(vec2(1,-1))
           + 2.*tap(vec2(-1,0)) + 4.*tap(vec2(0,0)) + 2.*tap(vec2(1,0))
           + tap(vec2(-1,1)) + 2.*tap(vec2(0,1)) + tap(vec2(1,1));
  outColor = vec4(col/16.*uWeight*uStore, 1.);
}`;

export const COMPOSITE_FS = HEADER + `
in vec2 vUV; out vec4 outColor;
uniform sampler2D uScene, uBloom;
uniform float uDecode, uExposure, uBloomStrength, uTime, uVignette;
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
vec3 aces(vec3 x){ const float a = 2.51, b = .03, c = 2.43, d = .59, e = .14; return clamp((x*(a*x + b))/(x*(c*x + d) + e), 0., 1.); }
void main(){
  vec2 dc = vUV - .5;
  float r2 = dot(dc, dc);
  vec2 ca = dc*r2*.005;
  vec3 scene = vec3(texture(uScene, vUV - ca).r, texture(uScene, vUV).g, texture(uScene, vUV + ca).b)*uDecode;
  vec3 bloom = texture(uBloom, vUV).rgb*uDecode;
  vec3 col = (scene + bloom*uBloomStrength)*uExposure;
  col = aces(col);
  col *= 1. - uVignette*smoothstep(.12, .62, r2);
  col = pow(col, vec3(1./2.2));
  col += (hash12(gl_FragCoord.xy + fract(uTime*7.3)*113.) - .5)*.014;
  outColor = vec4(col, 1.);
}`;
