(async () => {
'use strict';
const cv = document.getElementById('c'), g = cv.getContext('2d'), glc = document.getElementById('gl');
const menu = document.getElementById('menu'), box = document.getElementById('box');
const bytes = window.WASM_B64
  ? Uint8Array.from(atob(window.WASM_B64), c => c.charCodeAt(0))
  : new Uint8Array(await (await fetch('racer.wasm')).arrayBuffer());
const W = (await WebAssembly.instantiate(bytes, {})).instance.exports;
if (W.__wasm_call_ctors) W.__wasm_call_ctors();
// layout of the snapshot written by game.blood
const SNAP_CAR = 37, BOXES_AT = 8 + SNAP_CAR*6, OILS_AT = BOXES_AT + 36, ROCKETS_AT = OILS_AT + 48, SNAP = ROCKETS_AT + 32;
const CAP = 4096, ptr = W.blood_alloc(CAP * 4, 16) >>> 0;
let view = null;
const mem = () => (view && view.buffer === W.memory.buffer) ? view : (view = new Float32Array(W.memory.buffer, ptr, CAP));

const TRACKS = ['Riverside', 'Hairpin', 'Speedway', 'Grand Prix'], LEVELS = ['Easy', 'Medium', 'Hard'];
const COLORS = ['#ffd21f', '#e8483a', '#3a8ee8', '#b35be0', '#ff8a2a', '#2fd0c0'];
const opt = {track:3, laps:3, skill:1, tyre:2, wing:1, items:1};
const TYRES = ['', 'SOFT', 'MEDIUM', 'HARD'], TYRE_COLORS = ['', '#ff4a3a', '#ffd21f', '#f2f2f2'], MODES = ['ECO', 'STANDARD', 'PUSH'];
let engineMode = 1, pitTyre = 2;
let mode = 'menu', handle = 0n, track = null, snap = null, acc = 0, last = 0, prevSnap = null, alpha = 1, muted = false, saved = false;
const view3 = [0,0,0], prevWheel = new Array(6).fill(null);

function loadTrack(id) {
  W.racer_track(id, ptr, CAP);
  const m = mem(), n = m[0], half = m[1], wall = m[2], np = m[3];
  const pts = [], pads = [];
  for (let i = 0; i < n; i++) pts.push([m[8+2*i], m[9+2*i]]);
  for (let i = 0; i < np; i++) pads.push([m[8+2*n+2*i], m[9+2*n+2*i]]);
  const path = new Path2D();
  pts.forEach((p, i) => i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1]));
  path.closePath();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return {pts, pads, path, half, wall, length:m[4],
    minX:Math.min(...xs), maxX:Math.max(...xs), minY:Math.min(...ys), maxY:Math.max(...ys)};
}

/* ---------- input ---------- */
const keys = new Set();
addEventListener('keydown', e => {
  if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if ((e.code === 'Escape' || e.code === 'KeyP') && (mode === 'race' || mode === 'pause')) togglePause();
  if (e.code === 'KeyR' && mode !== 'menu') start();
  if (e.code === 'KeyM') muted = !muted;
  if (/^Digit[123]$/.test(e.code)) engineMode = +e.code.slice(5) - 1;
  if (e.code === 'KeyT') pitTyre = pitTyre % 3 + 1;
  if (e.code === 'KeyC') firstPerson = !firstPerson;
  if (e.code === 'KeyG') { quality = (quality+1) % 4; autoQuality = false; resize(); }
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); if (mode === 'race') togglePause(); });
const down = (...c) => c.some(k => keys.has(k));
const inp = {t:0, b:0, s:0, f:0};
let padY = false;
function readInput() {
  inp.t = down('ArrowUp','KeyW') ? 1 : 0;
  inp.b = down('ArrowDown','KeyS') ? 1 : 0;
  inp.s = (down('ArrowRight','KeyD') ? 1 : 0) - (down('ArrowLeft','KeyA') ? 1 : 0);
  inp.f = (down('Space') ? 1 : 0) | (down('ShiftLeft','ShiftRight') ? 2 : 0) | (down('KeyE') ? 4 : 0) | (down('KeyQ') ? 8 : 0) | (down('KeyF') ? 16 : 0) | (engineMode << 5) | (pitTyre << 7);
  const pad = navigator.getGamepads && [...navigator.getGamepads()].find(Boolean);
  if (pad) {
    const x = pad.axes[0] || 0, bt = i => pad.buttons[i] ? pad.buttons[i].value : 0;
    if (Math.abs(x) > 0.15) inp.s = x;
    inp.t = Math.max(inp.t, bt(7), bt(0)); inp.b = Math.max(inp.b, bt(6));
    if (bt(3) > 0.5 && !padY) firstPerson = !firstPerson;
    padY = bt(3) > 0.5;
    if (bt(2) > 0.5) inp.f |= 1;
    if (bt(1) > 0.5) inp.f |= 2;
    if (bt(5) > 0.5) inp.f |= 4;
    if (bt(4) > 0.5) inp.f |= 8;
    if (bt(12) > 0.5) inp.f |= 16;
  }
}

/* ---------- sound ---------- */
let ac = null, osc = null, gain = null;
function initAudio() {
  if (ac) { ac.resume(); return; }
  try {
    ac = new AudioContext(); osc = ac.createOscillator(); gain = ac.createGain();
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    osc.type = 'sawtooth'; gain.gain.value = 0;
    osc.connect(lp); lp.connect(gain); gain.connect(ac.destination); osc.start();
  } catch (e) { ac = null; }
}
function sound(speed, boost) {
  if (!ac) return;
  const gear = (speed % 16) / 16;
  osc.frequency.setTargetAtTime(55 + speed * 2.2 + gear * 45 + (boost ? 60 : 0), ac.currentTime, 0.04);
  gain.gain.setTargetAtTime(muted || mode !== 'race' ? 0 : 0.035, ac.currentTime, 0.05);
}

/* ---------- menus ---------- */
const bestKey = () => `bloodracer:f1:${opt.track}:${opt.laps}:${opt.skill}:${opt.items}`;
const getBest = () => { try { return +localStorage.getItem(bestKey()) || 0; } catch (e) { return 0; } };
const setBest = v => { try { localStorage.setItem(bestKey(), v); } catch (e) {} };
const fmt = t => t > 0 ? `${Math.floor(t/60)}:${(t%60).toFixed(2).padStart(5,'0')}` : '--';
function button(parent, label, fn, cls) {
  const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
  b.onclick = () => { b.blur(); fn(); }; parent.appendChild(b); return b;
}
const el = (tag, text, cls, parent = box) => {
  const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; parent.appendChild(e); return e;
};
function choose(key, values, labels) {
  const r = el('div', '', 'row');
  values.forEach((v, i) => button(r, labels[i], () => { opt[key] = v; showMenu(); }, opt[key] === v ? 'on' : ''));
}
function showMenu() {
  mode = 'menu'; menu.hidden = false; box.textContent = '';
  el('h1', 'BLOOD RACER');
  choose('track', [0,1,2,3], TRACKS); choose('laps', [1,3,5,10], ['1 lap','3 laps','5 laps','10 laps']); choose('skill', [0,1,2], LEVELS);
  choose('tyre', [1,2,3], ['Soft slicks','Medium slicks','Hard slicks']);
  choose('wing', [0,1,2], ['Low wing','Medium wing','High wing']);
  choose('items', [1,0], ['Power-ups on','Power-ups off']);
  el('p', `Your best race here: ${fmt(getBest())}`);
  button(el('div', '', 'row'), 'Race', start, 'go');
  el('p', 'Arrows / WASD drive. Space while turning = drift. Shift = ERS boost.');
  el('p', 'F opens DRS on straights behind a rival. 1/2/3 set engine mode.');
  el('p', 'Soft tyres grip most but wear fastest. To pit, take the left lane before the start line. T picks the next tyre.');
  el('p', 'Low wing is faster on straights, high wing grips better in corners.');
  el('p', 'Long drifts fill the boost bar and give a kick on release. Cyan pads also boost.');
  el('p', 'Drive through the boxes for items, E uses them (19 to find). Q hops over oil.');
  el('p', 'Tail a rival closely to slipstream. C switches the view.');
  el('p', 'Esc pause, R restart, M mute, G graphics detail (drops by itself if the game slows).');
  track = loadTrack(opt.track);
}
function togglePause() {
  if (mode === 'race') {
    mode = 'pause'; menu.hidden = false; box.textContent = ''; el('h1', 'PAUSED');
    const r = el('div', '', 'row');
    button(r, 'Resume', togglePause, 'go'); button(r, 'Restart', start); button(r, 'Menu', quit);
  } else { mode = 'race'; menu.hidden = true; keys.clear(); }
}
function free() { if (handle) { W.racer_free(handle); handle = 0n; } }
function quit() { free(); snap = null; showMenu(); }
function start() {
  initAudio(); free();
  track = loadTrack(opt.track);
  handle = W.racer_new(opt.track, opt.laps, opt.skill, opt.tyre, opt.wing, opt.items);
  if (!handle) { quit(); return; }
  menu.hidden = true; mode = 'race'; acc = 0; saved = false; shake = 0; pickedAt = -10; for (const p of pool) p.life = 0; engineMode = 1; pitTyre = opt.tyre; rings.length = 0; noteTime = 0; clearSkids(); keys.clear();
  W.racer_step(handle, 0, 0, 0, 0, 0); W.racer_snapshot(handle, ptr, CAP); snap = mem().slice(0, SNAP);
  prevSnap = snap.slice(); camYaw = snap[10];
}
function results() {
  menu.hidden = false; box.textContent = '';
  const place = snap[8+13], time = snap[8+12], old = getBest();
  el('h1', place === 1 ? 'YOU WIN!' : `FINISHED P${place}`, place === 1 ? 'win' : '');
  el('p', `Race ${fmt(time)}   |   Best lap ${fmt(snap[8+11])}`);
  if (!old || time < old) { setBest(time); el('p', 'New record!'); } else el('p', `Record ${fmt(old)}`);
  const r = el('div', '', 'row');
  button(r, 'Race again', start, 'go'); button(r, 'Menu', quit);
}

/* ---------- 3D drawing ---------- */
const gl = glc.getContext('webgl', {antialias:true, alpha:false, powerPreference:'high-performance'});
if (!gl) { document.body.textContent = 'This game needs WebGL. Turn on hardware acceleration in your browser settings.'; return; }
const shader = (type, src) => {
  const o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o);
  if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
  return o;
};
const program = (vs, fs) => {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, vs)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 1, 'c'); gl.bindAttribLocation(p, 2, 'n'); gl.bindAttribLocation(p, 3, 'k');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
};
const HEAD = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;
const NOISE = `
float hash(vec2 q) { q = fract(q * vec2(0.1031, 0.1030)); q += dot(q, q.yx + 33.33); return fract((q.x + q.y) * q.x); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q); f = f*f*(3.0 - 2.0*f);
  return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
}
const vec3 SUN = vec3(0.507, 0.700, 0.502);
const vec3 HAZE = vec3(0.70, 0.79, 0.88);`;
const PLACE = `
attribute vec3 p, c, n; attribute float k; uniform vec4 m, pose; uniform vec3 part; uniform float lift;
vec3 turn(vec3 q) { return vec3(q.x*m.z - q.z*m.w, q.y, q.x*m.w + q.z*m.z); }
// pose = wheel spin, wheel steer, body roll, body pitch
vec3 spun(vec3 q) {
  float a = cos(pose.x), b = sin(pose.x), e = cos(pose.y), f = sin(pose.y);
  q = vec3(q.x*a + q.y*b, q.y*a - q.x*b, q.z);
  return vec3(q.x*e - q.z*f, q.y, q.x*f + q.z*e);
}
vec3 world() {
  vec3 q = spun(p) + part;
  q.y += q.z*pose.z + q.x*pose.w;
  return turn(q) + vec3(m.x, lift, m.y);
}`;

const lit = program(PLACE + `
uniform mat4 vp; varying vec3 col, nor, pos; varying float mat_;
void main() { pos = world(); nor = turn(spun(n)); col = c; mat_ = k; gl_Position = vp * vec4(pos, 1.0); }`,
HEAD + NOISE + `
varying vec3 col, nor, pos; varying float mat_;
uniform vec3 eye, lightR, lightU, centre; uniform float radius, shadowOn, time; uniform sampler2D shadowMap;
float shadowAt(vec2 uv, float d) {
  return step(d, dot(texture2D(shadowMap, uv), vec4(1.0, 1.0/255.0, 1.0/65025.0, 1.0/16581375.0)));
}
float sunlight() {
  if (shadowOn < 0.5) return 1.0;
  vec3 q = pos - centre;
  vec2 uv = vec2(dot(q, lightR), dot(q, lightU)) / radius * 0.5 + 0.5;
  float d = 0.5 - dot(q, SUN) / (2.0*radius) - 0.45/radius;
  // four samples blended by position inside the texel: soft edges at under half the cost of nine
  vec2 st = uv*2048.0 - 0.5, f = fract(st), base = (floor(st) + 0.5) / 2048.0;
  const float T = 1.0/2048.0;
  return mix(mix(shadowAt(base, d), shadowAt(base + vec2(T, 0.0), d), f.x),
             mix(shadowAt(base + vec2(0.0, T), d), shadowAt(base + vec2(T, T), d), f.x), f.y);
}
void main() {
  vec3 view = eye - pos; float dist = length(view); view /= dist;
  float haze = 1.0 - exp(-max(dist - 40.0, 0.0) * 0.0032);
  if (mat_ > 8.5) {          // energy shield: hexagon cells with a travelling shimmer (colour = direction)
    vec2 h = vec2(atan(col.z, col.x)*3.3, col.y*4.6);
    vec2 r = vec2(1.0, 1.732), a = mod(h, r) - r*0.5, b = mod(h - r*0.5, r) - r*0.5;
    vec2 cell = dot(a,a) < dot(b,b) ? a : b;
    cell = abs(cell);
    float edge = smoothstep(0.40, 0.50, max(cell.x, dot(cell, vec2(0.5, 0.866))));
    float rim = 1.0 - abs(dot(normalize(nor), view));
    float wave = pow(0.5 + 0.5*sin(col.y*7.0 - time*7.0), 6.0);
    gl_FragColor = vec4(mix(vec3(0.25, 0.75, 1.0), vec3(0.85, 1.0, 1.0), edge), 0.07 + 0.5*rim*rim + edge*(0.35 + 0.5*wave)); return;
  }
  if (mat_ > 7.5) {          // oil: near black with a wet rainbow sheen
    float s = sin(pos.x*1.9 + sin(pos.z*2.3 + time)*1.7) * sin(pos.z*1.4 - time*0.4);
    vec3 sheen = 0.5 + 0.5*cos(6.283*(s*0.7 + vec3(0.0, 0.33, 0.67)));
    float shine = pow(max(dot(reflect(-view, vec3(0,1,0)), SUN), 0.0), 24.0);
    vec3 oilc = vec3(0.015, 0.012, 0.025) + sheen*0.16*smoothstep(0.1, 0.9, s*s*2.0) + shine*0.8;
    gl_FragColor = vec4(mix(oilc, HAZE, haze), 0.96); return;
  }
  if (mat_ > 6.5) {          // glass item boxes and shockwave
    float rim = 1.0 - abs(dot(normalize(nor), view));
    gl_FragColor = vec4(col, 0.16 + 0.55*rim*rim); return;
  }
  if (mat_ > 5.5) {          // soft contact shadow under a car
    gl_FragColor = vec4(0.0, 0.0, 0.0, 0.5 * (1.0 - smoothstep(0.35, 1.0, length(col.xy)))); return;
  }
  if (mat_ > 4.5) { gl_FragColor = vec4(0.03, 0.03, 0.035, 0.55 * (1.0 - haze)); return; }   // skid mark
  vec3 base = col;
  vec3 N = normalize(nor); if (dot(N, view) < 0.0) N = -N;
  float near = clamp(1.0 - dist/70.0, 0.0, 1.0);
  float fine = clamp((130.0 - dist)/45.0, 0.0, 1.0);
  if (fine > 0.0 && mat_ > 0.5 && mat_ < 1.5) {          // asphalt: patches, plus grain close up
    base *= mix(0.95, 0.82 + 0.26*noise(pos.xz*0.22) + (noise(pos.xz*7.0) - 0.5)*0.3*near + (noise(pos.xz*1.7) - 0.5)*0.12, fine);
  } else if (fine > 0.0 && mat_ > 1.5 && mat_ < 2.5) {   // grass: clumps and dry patches
    float a = noise(pos.xz*0.07), b = noise(pos.xz*0.6);
    base *= mix(vec3(0.86, 0.83, 0.69), mix(vec3(0.70, 0.74, 0.66), vec3(1.02, 0.92, 0.72), a) * (0.85 + 0.3*b) * (1.0 + (noise(pos.xz*5.0) - 0.5)*0.6*near), fine);
  }
  float sun = sunlight() * max(dot(N, SUN), 0.0);
  vec3 ambient = mix(vec3(0.30, 0.27, 0.22), vec3(0.50, 0.58, 0.72), N.y*0.5 + 0.5);
  vec3 rgb = base * (ambient + vec3(0.90, 0.83, 0.70) * sun);
  if (mat_ > 2.5 && mat_ < 3.5) {          // car paint: highlight and sky reflection
    float sat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
    vec3 R = reflect(-view, N);
    float gloss = 0.25 + 0.75*sat;
    rgb += vec3(1.0, 0.95, 0.85) * pow(max(dot(R, SUN), 0.0), 48.0) * gloss * (0.3 + sun);
    rgb = mix(rgb, mix(vec3(0.25, 0.24, 0.22), HAZE, smoothstep(-0.2, 0.5, R.y)), gloss * (0.06 + 0.45*pow(1.0 - max(dot(N, view), 0.0), 3.0)));
  }
  if (mat_ > 3.5) rgb = col * 1.15;        // lights and boost pads glow
  gl_FragColor = vec4(mix(rgb, HAZE, haze), 1.0);
}`);
const caster = program(PLACE + `
uniform vec3 lightR, lightU, centre, sunDir; uniform float radius; varying float depth;
void main() {
  vec3 q = world() - centre;
  depth = 0.5 - dot(q, sunDir) / (2.0*radius);
  gl_Position = vec4(dot(q, lightR)/radius, dot(q, lightU)/radius, depth*2.0 - 1.0, 1.0);
}`, HEAD + `varying float depth;
void main() {
  vec4 e = fract(depth * vec4(1.0, 255.0, 65025.0, 16581375.0));
  gl_FragColor = e - e.yzww * vec4(1.0/255.0, 1.0/255.0, 1.0/255.0, 0.0);
}`);
const sky = program(`attribute vec2 p; varying vec2 q; void main() { q = p; gl_Position = vec4(p, 1.0, 1.0); }`,
HEAD + NOISE + `
varying vec2 q; uniform vec3 fwd, right, up; uniform vec2 lens;
void main() {
  vec3 d = normalize(fwd + right*q.x*lens.x + up*q.y*lens.y);
  float h = max(d.y, 0.0);
  vec3 rgb = mix(HAZE, vec3(0.22, 0.45, 0.80), pow(h, 0.55));
  float s = max(dot(d, SUN), 0.0);
  rgb += vec3(1.0, 0.85, 0.55) * (pow(s, 900.0)*1.4 + pow(s, 12.0)*0.18);
  vec2 cl = d.xz / (h + 0.12) * 1.6;
  float cloud = noise(cl) * 0.55 + noise(cl*2.3) * 0.3 + noise(cl*5.1) * 0.15;
  rgb = mix(rgb, vec3(0.97, 0.97, 0.99), smoothstep(0.52, 0.78, cloud) * smoothstep(0.02, 0.2, h));
  // two ranges of hills round the horizon
  vec2 ring = normalize(d.xz + 1e-4);
  float far = 0.045 + 0.09*noise(ring*3.0) + 0.02*noise(ring*14.0);
  float close = 0.015 + 0.055*noise(ring*5.0 + 9.0) + 0.012*noise(ring*30.0);
  if (d.y < far) rgb = mix(vec3(0.42, 0.54, 0.69), HAZE, 0.25);
  if (d.y < close) rgb = mix(vec3(0.24, 0.36, 0.30), HAZE, 0.45);
  if (d.y < 0.0) rgb = HAZE;
  gl_FragColor = vec4(rgb, 1.0);
}`);
const uni = (p, ...names) => Object.fromEntries(names.map(n => [n, gl.getUniformLocation(p, n)]));
const U = uni(lit, 'vp','m','lift','pose','part','time','eye','lightR','lightU','centre','radius','shadowOn','shadowMap');
const C = uni(caster, 'm','lightR','lightU','centre','radius','sunDir');
const S = uni(sky, 'fwd','right','up','lens');
const skyBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

const STRIDE = 10;   // position 3, colour 3, normal 3, material 1
const rgb = h => [1,3,5].map(i => parseInt(h.slice(i, i+2), 16)/255);
const MATERIAL = {'#4a4d55':1, '#46494f':1, '#4d8a42':2, '#47823d':2, '#3d6b34':2, '#20d8e8':4, '#ff7a18':4};
function quad(a, pa, pb, pc, pd, color) {
  const c = rgb(color), k = MATERIAL[color] || 0;
  for (const p of [pa,pb,pc,pa,pc,pd]) a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0, 1, 0, k);
}
// flat normal per triangle (the shader flips it towards the camera, so winding does not matter)
function normals(a) {
  for (let i = 0; i + 3*STRIDE <= a.length; i += 3*STRIDE) {
    const j = i+STRIDE, l = j+STRIDE;
    const ux = a[j]-a[i], uy = a[j+1]-a[i+1], uz = a[j+2]-a[i+2], vx = a[l]-a[i], vy = a[l+1]-a[i+1], vz = a[l+2]-a[i+2];
    let x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx; const d = Math.hypot(x,y,z) || 1;
    x /= d; y /= d; z /= d;
    // model triangles can face inwards: point the normal up or away from the model centre
    if (y < -0.3) { x = -x; y = -y; z = -z; }
    for (const o of [i, j, l]) { a[o+6] = x; a[o+7] = y; a[o+8] = z; }
  }
}
function attributes() {
  for (const [i, size, off] of [[0,3,0], [1,3,12], [2,3,24], [3,1,36]]) {
    gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, STRIDE*4, off);
  }
}
function mesh(data) {
  normals(data);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  return {buf, n: data.length/STRIDE};
}
let modelAt = U.m;
const STILL = [0,0,0,0], ORIGIN = [0,0,0];
function draw(m, x = 0, z = 0, cos = 1, sin = 0, lift = 0, pose, part) {
  if (modelAt === U.m) {
    gl.uniform1f(U.lift, lift);
    gl.uniform4fv(U.pose, pose || STILL); gl.uniform3fv(U.part, part || ORIGIN);
  }
  gl.uniform4f(modelAt, x, z, cos, sin); gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
  attributes(); gl.drawArrays(gl.TRIANGLES, 0, m.n);
}

// sun shadows: the scenery never moves, so its shadow map is drawn once per track
const SIZE = 2048, sunDir = [0.507, 0.700, 0.502];
const lr = [sunDir[2], 0, -sunDir[0]].map(v => v / Math.hypot(sunDir[0], sunDir[2]));
const lu = [sunDir[1]*lr[2] - sunDir[2]*lr[1], sunDir[2]*lr[0] - sunDir[0]*lr[2], sunDir[0]*lr[1] - sunDir[1]*lr[0]];
const shadowTex = gl.createTexture(), shadowFbo = gl.createFramebuffer(), depthBuf = gl.createRenderbuffer();
gl.bindTexture(gl.TEXTURE_2D, shadowTex);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuf); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, SIZE, SIZE);
gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, shadowTex, 0);
gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuf);
const canShadow = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
gl.bindFramebuffer(gl.FRAMEBUFFER, null);
let centre = [0,0,0], radius = 300;
function castShadows() {
  centre = [(track.minX+track.maxX)/2, 0, (track.minY+track.maxY)/2];
  radius = Math.hypot(track.maxX-track.minX, track.maxY-track.minY)/2 + 45;
  if (!canShadow) return;
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFbo); gl.viewport(0, 0, SIZE, SIZE);
  gl.clearColor(1,1,1,1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(caster); gl.uniform3fv(C.lightR, lr); gl.uniform3fv(C.lightU, lu); gl.uniform3fv(C.centre, centre);
  gl.uniform3fv(C.sunDir, sunDir); gl.uniform1f(C.radius, radius);
  modelAt = C.m; drawWorld(0, 0, 1e9); modelAt = U.m;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, glc.width, glc.height);
  gl.bindTexture(gl.TEXTURE_2D, shadowTex);
}
// CC0 models from models.js: int16 position (x500) and rgb per vertex, unpacked once
const models = {};
function unpack(b64) {
  const b = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), d = new DataView(b.buffer), a = new Float32Array(b.length/9*6);
  for (let o = 0, i = 0; o < b.length; o += 9, i += 6) {
    for (let k = 0; k < 3; k++) { a[i+k] = d.getInt16(o+2*k, true)/500; a[i+3+k] = b[o+6+k]/255; }
  }
  return a;
}
for (const [name, v] of Object.entries(window.MODELS)) if (typeof v === 'string') models[name] = unpack(v);
const painted = data => { const a = [];
  for (let i = 0; i < data.length; i += 6) a.push(data[i], data[i+1], data[i+2], data[i+3], data[i+4], data[i+5], 0, 1, 0, 3);
  return mesh(a); };
const cars = [0,1,2,3,4,5].map(i => painted(models['car'+i]));
const wheels = [0,1,2,3,4,5].map(i => window.MODELS['car'+i+'wheels'].map(w => ({at:w.at, front:w.front, mesh:painted(unpack(w.mesh))})));
const anim = [0,1,2,3,4,5].map(() => ({spin:0, roll:0, pitch:0, speed:0, size:1}));
const blob = (() => { const a = [];
  for (const [u, v] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]) a.push(u*3 - .25, .07, v*1.7 + .1, u, v, 0, 0, 1, 0, 6);
  return mesh(a); })();
// copy a model into the static world; (dx,dz) is where its +x axis points
function put(a, name, x, z, dx = 1, dz = 0, sx = 1, sy = 1, sz = 1, y = 0) {
  const m = models[name];
  for (let i = 0; i < m.length; i += 6) {
    const px = m[i]*sx, pz = m[i+2]*sz;
    a.push(x + px*dx - pz*dz, y + m[i+1]*sy, z + px*dz + pz*dx, m[i+3], m[i+4], m[i+5], 0, 1, 0, 0);
  }
}

function scenery(a, nrm) {
  const P = track.pts, n = P.length, wall = track.wall, used = [];
  // true when a circle of radius r stays off every part of the road and off earlier props
  const free = (x, z, r) => P.every(p => Math.hypot(p[0]-x, p[1]-z) > wall + r) && used.every(u => Math.hypot(u[0]-x, u[1]-z) > u[2] + r);
  const place = (name, i, side, off, r, yaw) => {
    const x = P[i][0] + nrm[i][0]*side*off, z = P[i][1] + nrm[i][1]*side*off;
    if (!free(x, z, r)) return;
    used.push([x, z, r]);
    const [dx, dz] = yaw === undefined ? [-nrm[i][1]*side, nrm[i][0]*side] : [Math.cos(yaw), Math.sin(yaw)];
    put(a, name, x, z, dx, dz);
  };
  // spectator areas along the start straight and at a few points round the lap
  for (const [name, at] of [['paddock',3], ['paddock',n-7], ['paddock',10], ['grove',Math.floor(n*.3)], ['paddock',Math.floor(n*.5)], ['grove',Math.floor(n*.75)]])
    for (const side of [-1, 1]) place(name, at % n, side, wall + 7.5, 6.5);
  for (let i = 0; i < n; i++) {
    const p = P[i], q = P[(i+4)%n], r = P[(i+n-4)%n];
    const bend = Math.atan2((p[0]-r[0])*(q[1]-p[1]) - (p[1]-r[1])*(q[0]-p[0]), (p[0]-r[0])*(q[0]-p[0]) + (p[1]-r[1])*(q[1]-p[1]));
    // barrels mark the outside of sharp bends
    if (Math.abs(bend) > .6 && i%2 === 0) place('barrel', i, bend > 0 ? -1 : 1, wall + 1.2, .6);
  }
  for (let i = 0; i < n; i += n > 400 ? 6 : 3) for (const side of [-1, 1]) {
    const k = (i*31 + (side+1)*17) % 97;
    place(['pine','oak','fat','pine'][k%4], i, side, wall + 5 + k%14, 2, k);
    if (k%3 === 0) place(k%2 ? 'bush' : 'rock', (i+1)%n, side, wall + 2.4, 1.2, k);
    if (k%19 === 0) place('tent', (i+2)%n, side, wall + 4, 2);
  }
}

let world = null, worldFor = null;
function buildWorld() {
  if (world) for (const t of world) gl.deleteBuffer(t.buf);
  worldFor = track;
  const a = [], P = track.pts, n = P.length, half = track.half, wall = track.wall;
  const nrm = P.map((p, i) => {
    const q = P[(i+1)%n], r = P[(i+n-1)%n], dx = q[0]-r[0], dy = q[1]-r[1], l = Math.hypot(dx, dy) || 1;
    return [-dy/l, dx/l];
  });
  const at = (i, off, y) => [P[i%n][0] + nrm[i%n][0]*off, y, P[i%n][1] + nrm[i%n][1]*off];
  const strip = (i, o0, o1, y, c) => quad(a, at(i,o0,y), at(i+1,o0,y), at(i+1,o1,y), at(i,o1,y), c);
  quad(a, [track.minX-400,-.15,track.minY-400], [track.maxX+400,-.15,track.minY-400],
          [track.maxX+400,-.15,track.maxY+400], [track.minX-400,-.15,track.maxY+400], '#3d6b34');
  for (let i = 0; i < n; i++) {
    strip(i, -half, half, 0, i%8 < 4 ? '#4a4d55' : '#46494f');
    for (const s of [-1, 1]) {
      strip(i, s*half, s*(half+1), .02, i%2 ? '#e9e9e9' : '#d8432f');
      strip(i, s*(half+1), s*wall, 0, i%6 < 3 ? '#4d8a42' : '#47823d');
      quad(a, at(i,s*wall,0), at(i+1,s*wall,0), at(i+1,s*wall,.4), at(i,s*wall,.4), i%4 < 2 ? '#d9d5c6' : '#d8432f');
      const span = n > 400 ? 2 : 1, p0 = at(i,s*wall,0), p1 = at(i+span,s*wall,0), ex = p1[0]-p0[0], ez = p1[2]-p0[2], el = Math.hypot(ex, ez);
      // the fence's length runs along its local z, so local x points across it
      if (el > .5 && i % span === 0) put(a, 'fence', (p0[0]+p1[0])/2, (p0[2]+p1[2])/2, ez/el, -ex/el, 1, 1, el/3.48, .2);
    }
    if (i%3 === 0) strip(i, -.18, .18, .03, '#c9ccd2');
  }
  scenery(a, nrm);
  const dx = P[1][0]-P[0][0], dy = P[1][1]-P[0][1], l = Math.hypot(dx, dy), f = [dx/l, dy/l], r = [-f[1], f[0]];
  const sp = (s, o, y) => [P[0][0] + f[0]*s + r[0]*o, y, P[0][1] + f[1]*s + r[1]*o];
  const cell = half*2/10;
  for (let i = 0; i < 10; i++) for (let j = 0; j < 2; j++) {
    const o = -half + i*cell, s0 = (j-1)*cell;
    quad(a, sp(s0,o,.04), sp(s0+cell,o,.04), sp(s0+cell,o+cell,.04), sp(s0,o+cell,.04), (i+j)%2 ? '#ffffff' : '#111111');
  }
  put(a, 'gate', P[0][0], P[0][1], f[0], f[1], 1, 1, (wall+.8)/7);
  const step = track.length/n;
  for (let i = 0; i < n; i++) {
    const along = i*step;
    if (!(along > track.length - 100 || along < 30)) continue;
    strip(i, -(wall - .3), -(half - 2.5), .045, along > track.length - 55 && along < track.length - 30 ? '#d9a514' : '#33363d');
    strip(i, -(half - 2.5), -(half - 2.9), .055, '#ffffff');
  }
  for (const p of track.pads) {
    // boost pad: a dark plate with three glowing arrows pointing the way
    let m = 0;
    for (let q = 1; q < n; q++) if (Math.hypot(P[q][0]-p[0], P[q][1]-p[1]) < Math.hypot(P[m][0]-p[0], P[m][1]-p[1])) m = q;
    const fx = nrm[m][1], fz = -nrm[m][0];
    const at = (u, v, y) => [p[0] + fx*u - fz*v, y, p[1] + fz*u + fx*v];
    quad(a, at(-3.6,-2.4,.04), at(3.6,-2.4,.04), at(3.6,2.4,.04), at(-3.6,2.4,.04), '#14323c');
    for (const u of [-2.6, -.4, 1.8]) for (const side of [-1, 1])
      quad(a, at(u,side*2,.07), at(u+1.6,0,.07), at(u+.7,0,.07), at(u-.9,side*2,.07), '#20d8e8');
  }
  const tiles = new Map();
  for (let i = 0; i < a.length; i += 3*STRIDE) {
    const x = a[i], z = a[i+2], ground = i < 6*STRIDE;
    const key = ground ? 'ground' : `${Math.floor(x/120)},${Math.floor(z/120)}`;
    let tile = tiles.get(key);
    if (!tile) tiles.set(key, tile = {data:[], x:(Math.floor(x/120) + .5)*120, z:(Math.floor(z/120) + .5)*120, ground});
    for (let k = 0; k < 3*STRIDE; k++) tile.data.push(a[i+k]);
  }
  world = [...tiles.values()].map(t => ({...mesh(t.data), x:t.x, z:t.z, ground:t.ground}));
}
function drawWorld(x, z, range) {
  for (const t of world) if (t.ground || Math.hypot(t.x - x, t.z - z) < range) draw(t);
}

// skid marks live in a fixed ring of quads
const SKIDS = 600, skidData = new Float32Array(60), skidBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, skidBuf); gl.bufferData(gl.ARRAY_BUFFER, SKIDS*240, gl.DYNAMIC_DRAW);
let skidNext = 0, skidCount = 0;
function clearSkids() { skidNext = skidCount = 0; prevWheel.fill(null); }
function addSkid(a, b) {
  let nx = a[1]-b[1], ny = b[0]-a[0]; const l = Math.hypot(nx, ny);
  if (l < .05 || l > 6) return;
  nx *= .9/l; ny *= .9/l;
  const v = [[a[0]+nx,a[1]+ny],[b[0]+nx,b[1]+ny],[b[0]-nx,b[1]-ny],[a[0]+nx,a[1]+ny],[b[0]-nx,b[1]-ny],[a[0]-nx,a[1]-ny]];
  v.forEach((p, i) => skidData.set([p[0], .06, p[1], 0, 0, 0, 0, 1, 0, 5], i*10));
  gl.bindBuffer(gl.ARRAY_BUFFER, skidBuf); gl.bufferSubData(gl.ARRAY_BUFFER, skidNext*240, skidData);
  skidNext = (skidNext+1) % SKIDS; skidCount = Math.min(skidCount+1, SKIDS);
}

const vp = new Float32Array(16);
let skyView = null;
function camera(ex, ey, ez, tx, ty, tz, fov) {
  let fx = tx-ex, fy = ty-ey, fz = tz-ez; let l = Math.hypot(fx,fy,fz); fx/=l; fy/=l; fz/=l;
  let rx = -fz, rz = fx; l = Math.hypot(rx,rz); rx/=l; rz/=l;
  const ux = -rz*fy, uy = rz*fx - rx*fz, uz = rx*fy;
  const t = 1/Math.tan(fov/2), x = t*vh/vw, near = .3, far = 900, A = (far+near)/(far-near), B = -2*far*near/(far-near);
  const de = -(fx*ex + fy*ey + fz*ez);
  vp.set([x*rx, t*ux, A*fx, fx,  0, t*uy, A*fy, fy,  x*rz, t*uz, A*fz, fz,
          -x*(rx*ex+rz*ez), -t*(ux*ex+uy*ey+uz*ez), A*de + B, de]);
  skyView = () => { gl.useProgram(sky); gl.uniform3f(S.fwd, fx, fy, fz); gl.uniform3f(S.right, rx, 0, rz); gl.uniform3f(S.up, ux, uy, uz);
  gl.uniform2f(S.lens, Math.tan(fov/2)*vw/vh, Math.tan(fov/2));
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf); for (let i = 1; i < 4; i++) gl.disableVertexAttribArray(i);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.useProgram(lit); };
  gl.useProgram(lit); gl.uniformMatrix4fv(U.vp, false, vp); gl.uniform3f(U.eye, ex, ey, ez);
  gl.uniform3fv(U.lightR, lr); gl.uniform3fv(U.lightU, lu); gl.uniform3fv(U.centre, centre);
  gl.uniform1f(U.radius, radius); gl.uniform1i(U.shadowMap, 0); gl.uniform1f(U.time, performance.now()/1000 % 1000);
  gl.uniform1f(U.shadowOn, canShadow && quality < 3 ? 1 : 0);
}

let vw = 0, vh = 0, dpr = 1, camYaw = 0, fov = 1.05, firstPerson = false;
let quality = 0, slow = 0, frames = 0;   // 0 = sharpest, 3 = fastest
const DRAW_RANGE = [360, 320, 270, 220];
function resize() {
  vw = innerWidth; vh = innerHeight;
  const d3 = [1, .85, .7, .55][quality]; dpr = Math.min(devicePixelRatio || 1, quality ? 1 : 1.25);
  glc.width = Math.round(vw*d3); glc.height = Math.round(vh*d3);
  cv.width = Math.round(vw*dpr); cv.height = Math.round(vh*dpr);
  gl.viewport(0, 0, glc.width, glc.height);
}
addEventListener('resize', resize); resize();
const turnTo = (a, b) => Math.atan2(Math.sin(b-a), Math.cos(b-a));

// drops detail a step whenever the laptop cannot hold about 50 fps; G takes over by hand
let autoQuality = true;
function watchSpeed(dt) {
  if (!autoQuality || mode !== 'race' || quality >= 3) return;
  slow += dt; if (++frames < 60) return;
  if (slow/frames > .020) { quality++; resize(); }
  slow = frames = 0;
}
const flat = (pts, color, k) => { const c = rgb(color), a = []; for (const p of pts) a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0, 1, 0, k); return mesh(a); };
const tri = (a, p, q, r, color, k) => { const c = rgb(color); for (const v of [p,q,r]) a.push(v[0], v[1], v[2], c[0], c[1], c[2], 0, 1, 0, k); };
function slab(a, x0, x1, y0, y1, z0, z1, color, k) {
  const c = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  for (const [i,j,l,m] of [[0,1,2,3],[4,5,6,7],[0,1,5,4],[3,2,6,7],[0,3,7,4],[1,2,6,5]]) { tri(a, c[i], c[j], c[l], color, k); tri(a, c[i], c[l], c[m], color, k); }
}
// item box: a glowing question mark inside a glass cube with bright edges
const mark = (() => { const a = [];
  const bits = [[-.45,-.2,.3,.55], [-.45,.45,.5,.75], [.2,.45,.1,.55], [-.12,.45,-.05,.18], [-.12,.13,-.3,-.05], [-.12,.13,-.7,-.45]];
  for (const [u0,u1,v0,v1] of bits) { slab(a, u0, u1, v0, v1, -.09, .09, '#ffd21f', 4); }
  return mesh(a); })();
const cubeEdges = (() => { const a = [];
  for (const s of [-1, 1]) for (const t of [-1, 1]) {
    slab(a, -1.05, 1.05, s*1.0-.05, s*1.0+.05, t*1.0-.05, t*1.0+.05, '#ffffff', 4);
    slab(a, s*1.0-.05, s*1.0+.05, -1.05, 1.05, t*1.0-.05, t*1.0+.05, '#ffffff', 4);
    slab(a, s*1.0-.05, s*1.0+.05, t*1.0-.05, t*1.0+.05, -1.05, 1.05, '#ffffff', 4);
  }
  return mesh(a); })();
const glass = (() => { const a = []; slab(a, -1, 1, -1, 1, -1, 1, '#38c8ff', 7); return mesh(a); })();
const disc = (r0, r1, y) => { const pts = [];
  for (let i = 0; i < 24; i++) { const a = i*Math.PI/12, b = (i+1)*Math.PI/12, P = (r, t) => [r*Math.cos(t), y, r*Math.sin(t)];
    pts.push(P(r0,a), P(r1,a), P(r1,b), P(r0,a), P(r1,b), P(r0,b)); }
  return pts; };
// oil: an uneven puddle with a few splashed drops
const oil = (() => { const a = [];
  const pool = (cx, cz, r, seed) => {
    const P = i => { const t = i*Math.PI/12, w = r*(1 + .28*Math.sin(i%24*2.1 + seed) + .16*Math.sin(i%24*5.3 + seed*3));
      return [cx + w*Math.cos(t), .08, cz + w*Math.sin(t)]; };
    for (let i = 0; i < 24; i++) tri(a, [cx,.085,cz], P(i), P(i+1), '#000000', 8);
  };
  pool(0, 0, 2.1, 1); pool(2.6, .9, .45, 4); pool(-2.2, -1.6, .6, 7); pool(.6, -2.7, .35, 2); pool(-2.7, 1.1, .3, 9);
  return mesh(a); })();
const ring = flat(disc(.86, 1, .6), '#8fe8ff', 7);
const mine = (() => { const a = []; slab(a, -.8, .8, .05, .5, -.8, .8, '#2a2f36', 3); slab(a, -.45, .45, .5, .8, -.45, .45, '#ff7b3a', 3);
  slab(a, -.15, .15, .8, 1.1, -.15, .15, '#ff2a1a', 4); for (const [x, z] of [[1,0], [-1,0], [0,1], [0,-1]]) slab(a, x-.18, x+.18, .1, .4, z-.18, z+.18, '#c3ccd8', 3); return mesh(a); })();
const spikes = (() => { const a = []; slab(a, -.5, .5, .03, .14, -1.7, 1.7, '#22262c', 3);
  for (let i = 0; i < 12; i++) { const x = i%2 ? .25 : -.25, z = -1.5 + i*.27, tip = [x, .8, z], q = [[x-.18,.12,z-.13], [x+.18,.12,z-.13], [x+.18,.12,z+.13], [x-.18,.12,z+.13]];
    for (let k = 0; k < 4; k++) tri(a, q[k], q[(k+1)%4], tip, '#dfe6ee', 3); }
  return mesh(a); })();
const dome = (() => { const pts = [], P = (i, j) => { const a = i*Math.PI/12, b = j*Math.PI/12; return [Math.sin(b)*Math.cos(a), 3.4*Math.cos(b), Math.sin(b)*Math.sin(a)]; };
  for (let i = 0; i < 24; i++) for (let j = 2; j < 6; j++) pts.push(P(i,j), P(i+1,j), P(i+1,j+1), P(i,j), P(i+1,j+1), P(i,j+1));
  return flat(pts, '#7fdcff', 7); })();
const bubble = (() => { const a = [], U2 = (i, j) => { const t = i*Math.PI/9, b = j*Math.PI/10; return [Math.sin(b)*Math.cos(t), Math.cos(b), Math.sin(b)*Math.sin(t)]; };
  for (let i = 0; i < 18; i++) for (let j = 0; j < 10; j++) for (const d of [U2(i,j), U2(i+1,j), U2(i+1,j+1), U2(i,j), U2(i+1,j+1), U2(i,j+1)])
    a.push(d[0]*3.1, .9 + d[1]*2, d[2]*2.2, d[0], d[1], d[2], d[0], d[1], d[2], 9);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a), gl.STATIC_DRAW);
  return {buf, n:a.length/STRIDE}; })();
// rocket: round body, pointed nose, red band and four fins
const missile = (() => { const a = [], N = 10, P = (x, r, i) => [x, 1 + r*Math.cos(i*2*Math.PI/N), r*Math.sin(i*2*Math.PI/N)];
  const tube = (x0, r0, x1, r1, color) => { for (let i = 0; i < N; i++) { tri(a, P(x0,r0,i), P(x1,r1,i), P(x1,r1,i+1), color, 3); tri(a, P(x0,r0,i), P(x1,r1,i+1), P(x0,r0,i+1), color, 3); } };
  tube(-1.3, .16, -1.1, .32, '#333333'); tube(-1.1, .36, .2, .36, '#eeeeee'); tube(.2, .37, .55, .37, '#e8483a');
  tube(.55, .36, .9, .36, '#eeeeee'); tube(.9, .36, 1.45, .2, '#e8483a'); tube(1.45, .2, 1.75, 0, '#e8483a');
  for (const [dy, dz] of [[1,0], [-1,0], [0,1], [0,-1]]) {
    const at = (x, r) => [x, 1 + dy*r, dz*r];
    tri(a, at(-1.1,.3), at(-.3,.34), at(-1.35,.95), '#e8483a', 3); tri(a, at(-1.1,.3), at(-1.35,.95), at(-1.45,.5), '#b9362b', 3);
  }
  return mesh(a); })();
// exhaust flames: a few lengths that are swapped every frame to flicker
const flames = [1.7, 2.4, 3.1].map(len => { const a = [];
  for (const z of [-.45, .45]) for (const [r, l, color] of [[.3, len, '#ff5a10'], [.16, len*.6, '#ffe9a0']]) {
    const tip = [-2.1 - l, .7, z];
    for (const [dy, dz, ey, ez] of [[r,0,0,r], [0,r,-r,0], [-r,0,0,-r], [0,-r,r,0]]) tri(a, [-2.1, .7+dy, z+dz], [-2.1, .7+ey, z+ez], tip, color, 4);
  }
  return mesh(a); });
// pit crew member: legs, body, helmet and an arm reaching towards +x
const crew = (() => { const a = [];
  slab(a, -.18, .18, 0, .8, -.25, -.05, '#1c2430', 0); slab(a, -.18, .18, 0, .8, .05, .25, '#1c2430', 0);
  slab(a, -.22, .22, .8, 1.5, -.32, .32, '#d8432f', 0); slab(a, -.2, .24, 1.52, 1.95, -.22, .22, '#eeeeee', 3);
  slab(a, .2, .26, 1.62, 1.82, -.18, .18, '#15202c', 3); slab(a, .2, .9, 1.05, 1.22, -.1, .1, '#d8432f', 0); slab(a, .85, 1.1, .95, 1.25, -.13, .13, '#777777', 3);
  return mesh(a); })();

// ---- particles: depth-tested soft points; "add" ones glow
const dots = program(`attribute vec3 p; attribute vec4 c; attribute float k; uniform mat4 vp; uniform float scale; varying vec4 col;
void main() { col = c; gl_Position = vp * vec4(p, 1.0); gl_PointSize = clamp(k*scale/gl_Position.w, 1.0, 96.0); }`,
HEAD + `varying vec4 col; void main() {
  float d = length(gl_PointCoord - 0.5)*2.0; if (d > 1.0) discard;
  gl_FragColor = vec4(col.rgb, col.a * (1.0 - d*d)); }`);
const D = uni(dots, 'vp', 'scale');
const MAXP = 900, pool = Array.from({length:MAXP}, () => ({life:0})), packed = [new Float32Array(MAXP*8), new Float32Array(MAXP*8)];
const dotBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf); gl.bufferData(gl.ARRAY_BUFFER, MAXP*32, gl.DYNAMIC_DRAW);
let nextP = 0;
const rnd = v => (Math.random() - .5)*2*v;
// look: [r, g, b, alpha, size, growth, life, gravity, glow]
const LOOK = {
  smoke:[.82,.82,.85,.35,.9,2.4,.8,-1.2,0], dust:[.45,.36,.2,.6,.6,1.6,.7,3,0], dark:[.18,.18,.2,.5,.8,2.2,1,-2,0],
  fire:[1,.5,.1,.9,.9,-.6,.35,-1,1], blue:[.3,.65,1,.9,.6,-.8,.25,0,1], spark:[1,.8,.3,1,.22,0,.45,18,1],
  shard:[.5,.9,1,1,.35,0,.7,14,1], glint:[1,1,.7,1,.3,-.2,.5,0,1],
  cable:[1,.85,.55,1,.3,0,.14,0,1], bolt:[.9,.95,1,1,.8,-1,.35,0,1],
};
function emit(kind, x, y, z, vx = 0, vy = 0, vz = 0, count = 1, spread = 0, jitter = .2, color) {
  const l = LOOK[kind];
  for (let i = 0; i < count; i++) {
    const p = pool[nextP++ % MAXP], c = color || l;
    p.x = x + rnd(jitter); p.y = y + rnd(jitter); p.z = z + rnd(jitter);
    p.vx = vx + rnd(spread); p.vy = vy + rnd(spread); p.vz = vz + rnd(spread);
    p.max = p.life = l[6]*(.7 + Math.random()*.6); p.size = l[4]; p.grow = l[5]; p.g = l[7]; p.add = l[8];
    p.r = c[0]; p.gr = c[1]; p.b = c[2]; p.a = l[3];
  }
}
const CONFETTI = [[1,.3,.4], [1,.82,.12], [.2,.85,.9], [.45,.9,.4], [.75,.45,1]];
const confetti = (x, y, z, n, spread) => { for (let i = 0; i < n; i++) emit('shard', x, y, z, 0, 4, 0, 1, spread, 1, CONFETTI[i%5]); };
function drawParticles(dt) {
  const count = [0, 0];
  for (const p of pool) {
    if (p.life <= 0) continue;
    p.life -= dt; if (p.life <= 0) continue;
    p.vy -= p.g*dt; p.x += p.vx*dt; p.y += p.vy*dt; p.z += p.vz*dt; p.size = Math.max(.05, p.size + p.grow*dt);
    if (p.y < .05) { p.y = .05; p.vy *= -.35; p.vx *= .8; p.vz *= .8; }
    const t = p.add, i = count[t]++ * 8;
    packed[t].set([p.x, p.y, p.z, p.r, p.gr, p.b, p.a*Math.min(1, p.life/p.max*1.8), p.size], i);
  }
  gl.useProgram(dots); gl.uniformMatrix4fv(D.vp, false, vp); gl.uniform1f(D.scale, glc.height/(2*Math.tan(fov/2)));
  gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf); gl.disableVertexAttribArray(2);
  for (const [i, size, off] of [[0,3,0], [1,4,12], [3,1,28]]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, 32, off); }
  gl.enable(gl.BLEND); gl.depthMask(false);
  for (const t of [0, 1]) {
    if (!count[t]) continue;
    gl.blendFunc(gl.SRC_ALPHA, t ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, packed[t].subarray(0, count[t]*8));
    gl.drawArrays(gl.POINTS, 0, count[t]);
  }
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.BLEND); gl.depthMask(true); gl.useProgram(lit);
}

const ITEMS = ['', 'ROCKET', 'OIL SLICK', 'SHIELD', 'TURBO', 'SHOCKWAVE', 'REPAIR KIT', 'GRAPPLE HOOK', 'GHOST MODE', 'JAMMER',
  'PROXIMITY MINE', 'SPIKE STRIP', 'SUPER GRIP', 'OVERDRIVE', 'BLINK', 'POSITION SWAP', 'LIGHTNING', 'GIANT MODE', 'SCRAMBLER', 'ERS SIPHON'];
const ICON_COLORS = ['', '#ff5a47', '#b9a6ff', '#5fd0ff', '#ffb020', '#8fe8ff', '#5dff6a', '#ffd9a0', '#d7c6ff', '#ff5ad0',
  '#ff7b3a', '#c3ccd8', '#4aa8ff', '#ff3d6e', '#b48cff', '#3dffd0', '#fff06a', '#ff9a4a', '#a6ff3d', '#35e0ff'];
const rings = [];
const ITEM_HINTS = ['', 'press E - fires forward', 'press E - drops behind', 'press E - blocks one hit', 'press E - instant boost', 'press E - blasts cars nearby',
  'press E - fixes wing and tyres', 'press E - reels you to the car ahead', 'press E - drive through everything', 'press E - slows everyone ahead',
  'press E - drops a bomb behind', 'press E - shreds tyres behind', 'press E - 8s of grip, no wear', 'press E - 5s of extra power',
  'press E - jump up the road', 'press E - trade places with the car ahead', 'press E - strikes the leader', 'press E - ram everyone aside',
  'press E - cars ahead lose control', 'press E - steals all boost'];
// banner shown once one of the newer items is fired: [title, small print]
const FIRED = {10:['MINE ARMED'], 11:['SPIKES DOWN'], 12:['SUPER GRIP', 'stick to anything'], 13:['OVERDRIVE', 'full power'], 14:['BLINK!'],
  15:['SWAPPED!', 'if the car ahead was in reach'], 16:['LIGHTNING!', 'the leader is hit'], 17:['GIANT MODE', 'get out of the way'], 18:['SCRAMBLED THEM'], 19:['BOOST STOLEN', 'your battery is full']};
let note = '', noteTime = 0;
const NOTE_TIME = 1.6;
const say = (title, style) => { note = { title, ...style }; noteTime = NOTE_TIME; };
function beep(freq, to, len, type = 'square') {
  if (!ac || muted) return;
  const o = ac.createOscillator(), v = ac.createGain(), t = ac.currentTime;
  o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(to, t + len);
  v.gain.setValueAtTime(.08, t); v.gain.exponentialRampToValueAtTime(.001, t + len);
  o.connect(v); v.connect(ac.destination); o.start(t); o.stop(t + len);
}
let shake = 0, pickedAt = -10;
const jolt = (x, z, power) => { const d = Math.hypot(x - snap[8], z - snap[9]); shake = Math.max(shake, power*Math.max(0, 1 - d/45)); };
// compares the last two states to trigger sounds and effects
function events() {
  for (let i = 0; i < 6; i++) {
    const o = 8+SNAP_CAR*i, x = snap[o], z = snap[o+1], was = prevSnap[o+16], now = snap[o+16];
    if (was === 5 && now === 0) { rings.push({x, z, t:0}); jolt(x, z, 1); emit('glint', x, 1, z, 0, 3, 0, 60, 22, 1); if (i) beep(200, 60, .4, 'sawtooth'); }
    if (was === 4 && now === 0) emit('blue', x, .8, z, 0, 1, 0, 40, 9, .6);
    if (was === 3 && now === 0) emit('shard', x, 1.2, z, 0, 3, 0, 20, 5, 1.5);
    const car = k => [snap[8+SNAP_CAR*k], snap[9+SNAP_CAR*k]];
    if (was === 14 && now === 0) { emit('glint', prevSnap[o], 1, prevSnap[o+1], 0, 3, 0, 40, 7, 1, [.7,.55,1]); emit('glint', x, 1, z, 0, 3, 0, 40, 7, 1, [.7,.55,1]); rings.push({x, z, t:0}); }
    if (was === 15 && now === 0) { for (const [px, pz] of [[x, z], [prevSnap[o], prevSnap[o+1]]]) emit('glint', px, 1, pz, 0, 5, 0, 35, 8, 1, [.25,1,.8]); }
    if (was === 16 && now === 0) for (let k = 0; k < 6; k++) if (k !== i && snap[8+SNAP_CAR*k+18] > prevSnap[8+SNAP_CAR*k+18]) {
      const [tx, tz] = car(k); let bx = tx, bz = tz;           // jagged bolt from the sky
      for (let y = 26; y > 0; y -= .6) { if ((y*10|0) % 24 < 6) { bx = tx + rnd(1.6); bz = tz + rnd(1.6); } emit('bolt', bx, y, bz, 0, 0, 0, 2, 0, .25); }
      jolt(tx, tz, .9); beep(1800, 40, .5, 'sawtooth'); }
    if (was === 19 && now === 0) for (let k = 0; k < 6; k++) if (k !== i) { const [px, pz] = car(k), vx = (x - px)*1.6, vz = (z - pz)*1.6;
      if (Math.hypot(x - px, z - pz) < 80) emit('glint', px, 1.4, pz, vx, 0, vz, 8, 2, .6, [.2,.9,1]); }
    if (prevSnap[o+17] > .1 && !snap[o+17]) emit('shard', x, 1.2, z, 0, 5, 0, 70, 11, 1.5);
    if (!prevSnap[o+18] && snap[o+18]) { emit('dark', x, 1, z, 0, 2, 0, 14, 4, 1); jolt(x, z, .8); }
    if (snap[o+24] > prevSnap[o+24] + .005) { emit('spark', x, .8, z, 0, 5, 0, 30, 9, .8); jolt(x, z, .7); if (!i) beep(150, 50, .2, 'sawtooth'); }
    if (snap[o+27] > prevSnap[o+27]) { confetti(x, 1.5, z, 25, 4); if (!i) { say('GO GO GO!', {color:'#5dff6a', mark:'go', sub:'pit stop complete'}); beep(600, 1200, .25); } }
    if (i) continue;
    if (!was && now) { say(ITEMS[now], {color:ICON_COLORS[now], item:now, sub:ITEM_HINTS[now]}); pickedAt = performance.now()/1000; }
    if (was && !now) beep([0,220,160,400,200,120,500,300,800,90,300,700,400,150,1200,600,80,90,900,200][was], [0,900,80,800,900,40,1300,950,200,700,90,120,1200,900,100,1300,1500,220,100,1400][was], .35, 'sawtooth');
    if (!prevSnap[o+18] && snap[o+18]) { say('SPUN OUT!', {color:'#ff4a3a', mark:'spin', jitter:true}); beep(600, 60, .6, 'sawtooth'); }
    if (prevSnap[o+17] > .1 && !snap[o+17]) { say('SHIELD GONE', {color:'#5fd0ff', item:3, broken:true, jitter:true, sub:'you are exposed'}); beep(900, 300, .2); }
    if (was === 6 && !now) say('REPAIRED', {color:'#5dff6a', item:6, sub:'wing fixed, tyres refreshed'});
    if (was === 7 && !now) say(snap[o+32] ? 'HOOKED!' : 'NO TARGET', {color:'#ffd9a0', item:7});
    if (was === 8 && !now) say('GHOST MODE', {color:'#d7c6ff', item:8, sub:'nothing can touch you'});
    if (was === 9 && !now) say('JAMMER OUT', {color:'#ff5ad0', item:9, sub:'cars ahead are slowed'});
    if (FIRED[was] && !now) say(FIRED[was][0], {color:ICON_COLORS[was], item:was, sub:FIRED[was][1]});
    if (!prevSnap[o+36] && snap[o+36]) { say('SCRAMBLED!', {color:'#a6ff3d', item:18, jitter:true, sub:'steering haywire'}); beep(300, 900, .5, 'sawtooth'); }
    if (!prevSnap[o+31] && snap[o+31]) { say('SIGNAL JAMMED', {color:'#ff5ad0', item:9, jitter:true, sub:'power cut'}); beep(900, 80, .5, 'sawtooth'); }
    if (prevSnap[o+19] <= 0 && snap[o+19] > 0) beep(250, 600, .15, 'triangle');
    if (prevSnap[o+19] > 0 && snap[o+19] <= 0) { emit('dust', x, .2, z, 0, 1, 0, 16, 5, 1.2); anim[0].pitch = -.07; shake = Math.max(shake, .25); }
  }
  for (let i = 0; i < 16; i++) {     // a hazard was driven over
    const o = OILS_AT+3*i, was = prevSnap[o+2];
    if (was && !snap[o+2]) {
      let touched = false;
      for (let k = 0; k < 6; k++) if (Math.hypot(snap[8+SNAP_CAR*k]-snap[o], snap[9+SNAP_CAR*k]-snap[o+1]) < 5) touched = true;
      if (!touched) continue;
      const x = snap[o], z = snap[o+1];
      if (was === 10) { rings.push({x, z, t:0}); jolt(x, z, 1); emit('fire', x, 1, z, 0, 5, 0, 50, 12, 1); emit('dark', x, 1.5, z, 0, 3, 0, 20, 5, 1.5); beep(120, 30, .6, 'sawtooth'); }
      if (was === 11) emit('spark', x, .3, z, 0, 5, 0, 30, 8, 1);
    }
  }
  for (let i = 0; i < 12; i++) {     // item box taken: burst
    const o = BOXES_AT+3*i;
    if (prevSnap[o+2] && !snap[o+2]) { confetti(snap[o], 1.5, snap[o+1], 30, 6); emit('glint', snap[o], 1.5, snap[o+1], 0, 2, 0, 16, 7); jolt(snap[o], snap[o+1], .15);
      if (Math.hypot(snap[o]-snap[8], snap[o+1]-snap[9]) < 6) { beep(700, 1400, .12); setTimeout(() => beep(1000, 1900, .12), 90); } }
  }
  for (let i = 0; i < 8; i++) {      // rocket gone: explosion
    const o = ROCKETS_AT+4*i;
    if (prevSnap[o+3] && !snap[o+3]) {
      const x = prevSnap[o], z = prevSnap[o+1];
      emit('fire', x, 1.2, z, 0, 3, 0, 45, 9, .8); emit('dark', x, 1.5, z, 0, 3, 0, 20, 4, 1); emit('spark', x, 1, z, 0, 7, 0, 40, 14);
      rings.push({x, z, t:0}); jolt(x, z, 1.2); beep(180, 30, .6, 'sawtooth');
    }
  }
}
// per-frame animation of every car: wheels, body lean and the trails it leaves
function animate(i, x, z, h, dt) {
  const o = 8+SNAP_CAR*i, v = snap[o+3], s = anim[i], c = Math.cos(h), sn = Math.sin(h);
  const at = (f, r) => [x + c*f - sn*r, z + sn*f + c*r];
  if (!dt) return;
  s.spin = (s.spin + v*dt/.52) % (2*Math.PI);
  const accel = (v - s.speed)/dt; s.speed = v;
  const ease = 1 - Math.exp(-8*dt);
  s.roll += (snap[o+15]*Math.min(v/45, 1)*(snap[o+6] ? .1 : .065) - s.roll)*ease;
  s.pitch += (Math.max(-.045, Math.min(.04, accel*.0022)) - s.pitch)*ease;
  if (v < 1) return;
  const rate = dt*60;
  for (const side of [-1.15, 1.15]) {
    const [wx, wz] = at(-1.5, side);
    if (snap[o+6] && Math.random() < .5*rate) emit('smoke', wx, .3, wz, 0, 1, 0, 1, 1);
    if (snap[o+8] && v > 8 && Math.random() < .6*rate) emit('dust', wx, .2, wz, -c*3, 3, -sn*3, 1, 3);
  }
  const [ex, ez] = at(-2.5, 0);
  if (snap[o+33] && Math.random() < .8*rate) emit('blue', x - c*1.5, .3, z - sn*1.5, 0, 1, 0, 2, 2, 1.4);
  if (snap[o+34] && Math.random() < rate) emit('fire', x - c*2.2, 1, z - sn*2.2, -c*10, 1, -sn*10, 3, 2, .6);
  if (snap[o+36] && Math.random() < .8*rate) emit('glint', x, 2, z, 0, 0, 0, 2, 5, 1, [.65,1,.25]);
  if (snap[o+30] && Math.random() < .7*rate) emit('glint', x, 1, z, 0, 1, 0, 1, 1, 1.4, [.8,.7,1]);
  if (snap[o+31] && Math.random() < .8*rate) emit('glint', x, 1.6, z, 0, 0, 0, 2, 5, 1, [1,.25,.8]);
  if (snap[o+32]) {                    // grapple line to the hooked car
    const q = 8+SNAP_CAR*(snap[o+32]-1);
    for (let k = 1; k < 24; k++) { const f = k/24; emit('cable', x + (snap[q]-x)*f, 1.1, z + (snap[q+1]-z)*f, 0, 0, 0, 1, 0, .03); }
  }
  if (snap[o+5] && Math.random() < rate) emit('fire', ex, .7, ez, -c*6, 0, -sn*6, 2, 1.5);
  if (snap[o+25] === 2 && Math.random() < .5*rate) emit('glint', ex, 1.3, ez, 0, 0, 0, 1, .5, 1);
  if ((snap[o+23] > .92 || snap[o+24] > .55) && Math.random() < .35*rate) emit('dark', ex, 1, ez, 0, 2, 0, 1, 1);
  for (let j = i+1; j < 6; j++) {    // sparks where two cars touch
    const q = 8+SNAP_CAR*j, d = Math.hypot(snap[q]-x, snap[q+1]-z);
    if (d < 3.3 && Math.random() < .5*rate) emit('spark', (x+snap[q])/2, .7, (z+snap[q+1])/2, 0, 4, 0, 3, 6);
  }
}
const heightOf = o => snap[o+19] > 0 ? Math.sin(snap[o+19]*Math.PI)*2.2 : 0;

function drawItems(dt) {
  const t = performance.now()/1000;
  const boxes = [];
  for (let i = 0; i < 12; i++) {
    const o = BOXES_AT+3*i;
    if (!snap[o+2]) continue;
    const at = [snap[o], snap[o+1], Math.cos(t*1.8+i), Math.sin(t*1.8+i), 1.7 + Math.sin(t*3+i)*.28];
    // the mark always faces the camera so it never reads backwards
    draw(mark, at[0], at[1], -Math.sin(camYaw), Math.cos(camYaw), at[4]); draw(cubeEdges, ...at); boxes.push(at);
    if (dt && Math.random() < .06) emit('glint', snap[o], 1.7, snap[o+1], 0, .8, 0, 1, .4, 1.3);
  }
  for (let i = 0; i < 8; i++) {
    const o = ROCKETS_AT+4*i;
    if (!snap[o+3]) continue;
    const c = Math.cos(snap[o+2]), s = Math.sin(snap[o+2]), x = snap[o], z = snap[o+1];
    draw(missile, x, z, c, s);
    if (dt) { emit('fire', x - c*1.7, 1, z - s*1.7, -c*8, 0, -s*8, 3, 1); emit('smoke', x - c*2.6, 1, z - s*2.6, 0, .6, 0, 1, .8); }
  }
  gl.enable(gl.BLEND); gl.depthMask(false);
  for (let i = 0; i < 16; i++) {
    const o = OILS_AT+3*i, kind = snap[o+2]; if (!kind) continue;
    const x = snap[o], z = snap[o+1], c = Math.cos(i*2.4), s = Math.sin(i*2.4);
    draw(kind === 10 ? mine : kind === 11 ? spikes : oil, x, z, c, s);
    if (kind === 10 && dt && Math.floor(t*5) % 2) emit('bolt', x, 1.25, z, 0, 0, 0, 1, 0, .02, [1,.15,.1]);
  }
  for (const at of boxes) draw(glass, ...at);
  for (let i = 0; i < 6; i++) {
    const o = 8+SNAP_CAR*i, left = snap[o+17];
    // the shield flickers during its last second and a half
    if (left <= 0 || (i === 0 && firstPerson) || (left < 1.5 && Math.floor(t*12) % 2)) continue;
    const pulse = 1 + Math.sin(t*6 + i)*.035, ch = snap[o+2];
    draw(bubble, i ? snap[o] : view3[0], i ? snap[o+1] : view3[1], Math.cos(ch)*pulse, Math.sin(ch)*pulse, heightOf(o));
  }
  for (let i = rings.length-1; i >= 0; i--) {
    const r = rings[i], size = 2 + r.t*38;
    r.t += dt;
    if (r.t > .45) { rings.splice(i, 1); continue; }
    draw(ring, r.x, r.z, size, 0); draw(ring, r.x, r.z, size*.7, 0, .5);
    if (r.t < .25) draw(dome, r.x, r.z, size*.8, 0);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);
}
// drawn icons for the item slot
function icon(kind, x, y, r) {
  g.save(); g.translate(x, y); g.scale(r/20, r/20); g.lineJoin = g.lineCap = 'round';
  const path = (pts, fill) => { g.beginPath(); pts.forEach(([a,b], i) => i ? g.lineTo(a,b) : g.moveTo(a,b)); g.closePath(); g.fillStyle = fill; g.fill(); };
  if (kind === 1) {
    g.rotate(Math.PI/4);
    path([[-4,8], [0,19], [4,8]], '#ff9a1f'); path([[-6,2], [-12,12], [-5,9]], '#e8483a'); path([[6,2], [12,12], [5,9]], '#e8483a');
    path([[-6,9], [-6,-7], [0,-17], [6,-7], [6,9]], '#f2f2f2'); path([[-6,-7], [0,-17], [6,-7]], '#e8483a');
    g.fillStyle = '#38a8ff'; g.beginPath(); g.arc(0, -3, 3, 0, 7); g.fill();
  } else if (kind === 2) {
    g.fillStyle = '#17121f'; g.strokeStyle = '#b9a6ff'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0,-17); g.bezierCurveTo(5,-8, 13,0, 13,6); g.arc(0, 6, 13, 0, Math.PI); g.bezierCurveTo(-13,0, -5,-8, 0,-17); g.fill(); g.stroke();
    g.fillStyle = '#d9ccff'; g.beginPath(); g.ellipse(-5, 6, 2.5, 5, .4, 0, 7); g.fill();
  } else if (kind === 3) {
    path([[0,-17], [15,-11], [13,6], [0,17], [-13,6], [-15,-11]], '#2b8fd6'); path([[0,-11], [9,-7], [8,4], [0,11]], '#8fe0ff');
  } else if (kind === 4) {
    path([[4,-18], [-10,3], [-1,3], [-5,18], [11,-4], [2,-4]], '#ffd21f');
  } else if (kind === 6) {          // spanner
    g.rotate(-Math.PI/4); g.strokeStyle = '#5dff6a'; g.lineWidth = 7;
    g.beginPath(); g.moveTo(0, -4); g.lineTo(0, 16); g.stroke();
    g.beginPath(); g.arc(0, -10, 7, -1.1, Math.PI + 1.1); g.stroke();
  } else if (kind === 7) {          // three-pronged hook on a line
    g.strokeStyle = '#ffd9a0'; g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(-14, 16); g.lineTo(6, -6); g.stroke();
    for (const [a, b, c, d] of [[14,-16, 6,-6], [-3,-17, 8,-16], [17,-5, 16,6]]) { g.beginPath(); g.moveTo(6, -6); g.quadraticCurveTo(a, b, c === 6 ? 14 : c, c === 6 ? -14 : d); g.stroke(); }
  } else if (kind === 8) {          // ghost
    g.fillStyle = '#d7c6ff'; g.beginPath(); g.arc(0, -3, 13, Math.PI, 0); g.lineTo(13, 16); g.lineTo(6.5, 10); g.lineTo(0, 16); g.lineTo(-6.5, 10); g.lineTo(-13, 16); g.closePath(); g.fill();
    g.fillStyle = '#241c3a'; for (const ex of [-5, 5]) { g.beginPath(); g.ellipse(ex, -4, 2.6, 3.6, 0, 0, 7); g.fill(); }
  } else if (kind === 9) {          // broadcast mast struck through
    g.strokeStyle = '#ff5ad0'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(-8, 17); g.lineTo(0, -4); g.lineTo(8, 17); g.stroke();
    for (const rad of [7, 13]) for (const mid of [0, Math.PI]) { g.beginPath(); g.arc(0, -6, rad, mid - .8, mid + .8); g.stroke(); }
    g.strokeStyle = '#fff'; g.beginPath(); g.moveTo(-15, 12); g.lineTo(15, -17); g.stroke();
  } else if (kind >= 10) {
    const color = ICON_COLORS[kind]; g.strokeStyle = g.fillStyle = color; g.lineWidth = 3.5;
    const line = (...p) => { g.beginPath(); for (let i = 0; i < p.length; i += 2) i ? g.lineTo(p[i], p[i+1]) : g.moveTo(p[i], p[i+1]); g.stroke(); };
    const dot = (x, y, r, fill = color) => { g.fillStyle = fill; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
    if (kind === 10) { for (let a = 0; a < 8; a++) line(0, 2, Math.cos(a*.785)*17, 2 + Math.sin(a*.785)*17); dot(0, 2, 11, '#2a2f36'); dot(0, 2, 5); }
    else if (kind === 11) { for (const x of [-12, 0, 12]) path([[x-7,10], [x,-14], [x+7,10]], color); g.fillRect(-19, 10, 38, 6); }
    else if (kind === 12) { g.lineWidth = 6; g.beginPath(); g.arc(0, 0, 13, 0, 7); g.stroke(); dot(0, 0, 4); line(-18,14, -12,18); line(18,14, 12,18); }
    else if (kind === 13) { for (const y of [-12, -1, 10]) line(-12, y+8, 0, y-3, 12, y+8); }
    else if (kind === 14) { dot(-13, 8, 4); dot(-5, 2, 2.5); path([[2,-14], [18,-8], [8,6], [6,-3]], color); line(-1,1, 9,-6); }
    else if (kind === 15) { line(-14,-6, 12,-6); path([[8,-13], [18,-6], [8,1]], color); line(14,8, -12,8); path([[-8,1], [-18,8], [-8,15]], color); }
    else if (kind === 16) { path([[2,-18], [-9,1], [-1,1], [-7,18], [12,-5], [3,-5], [10,-18]], color); }
    else if (kind === 17) { path([[0,-18], [14,-3], [6,-3], [6,6], [-6,6], [-6,-3], [-14,-3]], color); g.fillRect(-14, 11, 28, 6); }
    else if (kind === 18) { g.beginPath(); for (let a = 0; a < 15; a += .3) g.lineTo(Math.cos(a)*a*1.2, Math.sin(a)*a*1.2); g.stroke(); }
    else { g.lineWidth = 3; g.strokeRect(-9, -11, 18, 28); g.fillRect(-4, -16, 8, 5); g.fillRect(-5, 2, 10, 11); line(-17,-4, -11,2); line(17,-4, 11,2); }
  } else {
    g.strokeStyle = '#8fe8ff';
    for (const [rad, w] of [[5,4], [11,3], [17,2]]) { g.lineWidth = w; g.beginPath(); g.arc(0, 0, rad, 0, 7); g.stroke(); }
  }
  g.restore();
}
// streaks at the screen edges while boosting or on DRS
function speedLines() {
  const power = snap[8+5] ? 1 : snap[8+25] === 2 ? .5 : snap[8+3] > 52 ? .4 : 0;
  if (!power) return;
  g.strokeStyle = `rgba(235,245,255,${.35*power})`; g.lineWidth = 2; g.beginPath();
  const R = Math.hypot(vw, vh)/2;
  for (let i = 0; i < 26*power; i++) {
    const a = Math.random()*Math.PI*2, r = R*(.55 + Math.random()*.35), len = R*.18*Math.random();
    g.moveTo(vw/2 + Math.cos(a)*r, vh/2 + Math.sin(a)*r); g.lineTo(vw/2 + Math.cos(a)*(r+len), vh/2 + Math.sin(a)*(r+len));
  }
  g.stroke();
}
// five red lights, then lights out
function startLights(left) {
  const n = Math.min(5, Math.floor((3 - left)/.55) + 1), r = Math.min(22, vw/30), y = vh*.22;
  g.fillStyle = '#111418'; g.fillRect(vw/2 - r*13, y - r*1.7, r*26, r*3.4);
  for (let i = 0; i < 5; i++) {
    const x = vw/2 + (i-2)*r*5;
    g.fillStyle = i < n ? 'rgba(255,40,30,.3)' : 'rgba(0,0,0,0)'; g.beginPath(); g.arc(x, y, r*1.8, 0, 7); g.fill();
    g.fillStyle = i < n ? '#ff2a1a' : '#3a2020'; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
}
const FACE = 'Bahnschrift, "Arial Narrow", "Roboto Condensed", system-ui, sans-serif';
const easeBack = t => 1 + 2.7*Math.pow(t - 1, 3) + 1.7*Math.pow(t - 1, 2);
const clamp01 = v => Math.max(0, Math.min(1, v));
// heavy slanted lettering with a hard drop shadow and a light-to-colour fill
function title(s, x, y, size, color, align = 'center') {
  g.font = `italic 800 ${size}px ${FACE}`; g.textAlign = align; g.textBaseline = 'middle'; g.lineJoin = 'round';
  g.fillStyle = 'rgba(0,0,0,.55)'; g.fillText(s, x + size*.07, y + size*.09);
  g.lineWidth = size*.16; g.strokeStyle = '#0a0c10'; g.strokeText(s, x, y);
  const fill = g.createLinearGradient(0, y - size*.45, 0, y + size*.45);
  fill.addColorStop(0, '#ffffff'); fill.addColorStop(.42, '#ffffff'); fill.addColorStop(.58, color); fill.addColorStop(1, color);
  g.fillStyle = fill; g.fillText(s, x, y);
  g.textBaseline = 'alphabetic';
}
function plate(x, y, w, h, fill) {
  const k = h*.35; g.fillStyle = fill; g.beginPath();
  g.moveTo(x - w/2 + k, y - h/2); g.lineTo(x + w/2 + k, y - h/2); g.lineTo(x + w/2 - k, y + h/2); g.lineTo(x - w/2 - k, y + h/2);
  g.closePath(); g.fill();
}
function badge(kind, x, y, r, color, now) {
  g.save(); g.translate(x, y); g.lineCap = g.lineJoin = 'round'; g.strokeStyle = g.fillStyle = color; g.lineWidth = r*.24;
  if (kind === 'go') for (const d of [-.6, .1, .8]) { g.beginPath(); g.moveTo(d*r - r*.4, -r*.7); g.lineTo(d*r + r*.15, 0); g.lineTo(d*r - r*.4, r*.7); g.stroke(); }
  else if (kind === 'spin') {
    g.rotate(now*9); g.beginPath(); g.arc(0, 0, r*.65, .5, 5.2); g.stroke();
    g.beginPath(); g.moveTo(r*.1, -r*.95); g.lineTo(r*.75, -r*.55); g.lineTo(r*.1, -r*.2); g.fill();
  } else if (kind === 'warn') {
    g.beginPath(); g.moveTo(0, -r*.9); g.lineTo(r, r*.75); g.lineTo(-r, r*.75); g.closePath(); g.fill();
    g.fillStyle = '#101216'; g.fillRect(-r*.11, -r*.35, r*.22, r*.6); g.fillRect(-r*.11, r*.4, r*.22, r*.2);
  } else if (kind === 'radio') {
    for (const k of [.35, .65, .95]) { g.beginPath(); g.arc(-r*.5, r*.4, r*k*1.2, -1.5, -.05); g.stroke(); }
    g.beginPath(); g.arc(-r*.5, r*.4, r*.2, 0, 7); g.fill();
  } else if (kind === 'flag') {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) { g.fillStyle = (i + j) % 2 ? '#101216' : '#ffffff'; g.fillRect(-r + i*r*.5, -r*.75 + j*r*.5, r*.5, r*.5); }
  }
  g.restore();
}
// one banner: pops in, sits, slides off. age and life in seconds
function callout(o, x, y, size, age, life) {
  const now = performance.now()/1000, inT = clamp01(age/.22), outT = clamp01((age - (life - .25))/.25);
  const hasIcon = o.item || o.mark, h = size*1.5;
  g.font = `italic 800 ${size}px ${FACE}`;
  const tw = g.measureText(o.title).width, iw = hasIcon ? size*1.5 : 0, w = tw + iw + size*1.6;
  const fit = Math.min(1, (vw*.92)/(w + h));
  const pop = (1.7 - .7*easeBack(inT))*fit, wobble = o.jitter ? Math.sin(now*70)*Math.max(0, .35 - age)*20 : 0;
  g.save(); g.globalAlpha = inT*(1 - outT); g.translate(x + wobble + outT*outT*90, y); g.scale(pop, pop);
  if (o.broken) {                       // glass flying off
    g.fillStyle = o.color;
    for (let i = 0; i < 18; i++) {
      const a = i*2.4, d = w*.3 + age*(90 + (i % 5)*45), px = Math.cos(a)*d, py = Math.sin(a)*d*.35 + age*age*60, r = 4 + (i % 4)*3;
      g.save(); g.translate(px, py); g.rotate(a + age*(i % 2 ? 7 : -7)); g.globalAlpha = clamp01(1 - age)*.9;
      g.beginPath(); g.moveTo(-r, -r*.4); g.lineTo(r, 0); g.lineTo(-r*.2, r); g.closePath(); g.fill(); g.restore();
    }
  }
  const back = g.createLinearGradient(-w/2, 0, w/2, 0);
  back.addColorStop(0, 'rgba(8,10,14,.35)'); back.addColorStop(.18, 'rgba(8,10,14,.88)'); back.addColorStop(.82, 'rgba(8,10,14,.88)'); back.addColorStop(1, 'rgba(8,10,14,.35)');
  plate(0, 0, w, h, back);
  plate(0, -h/2 - 2, w*.92, 4, o.color); plate(0, h/2 + 2, w*.92, 4, o.color);
  for (const side of [-1, 1]) for (let i = 0; i < 3; i++) {       // slashes racing outwards
    const slide = (1 - inT)*40;
    g.globalAlpha = inT*(1 - outT)*(1 - i*.28);
    plate(side*(w/2 + h*.45 + i*13 + slide), 0, 6, h*.8, o.color);
  }
  g.globalAlpha = inT*(1 - outT);
  const left = -(tw + iw)/2;
  if (hasIcon) {
    const ix = left + size*.6;
    if (o.item) { icon(o.item, ix, 0, size*.55); if (o.broken) { g.strokeStyle = '#0a0c10'; g.lineWidth = 4; g.beginPath();
      g.moveTo(ix + 4, -size*.6); g.lineTo(ix - 5, -size*.1); g.lineTo(ix + 5, size*.1); g.lineTo(ix - 3, size*.6); g.stroke(); } }
    else badge(o.mark, ix, 0, size*.55, o.color, now);
  }
  title(o.title, left + iw + tw/2, size*.05, size, o.color);
  const shine = (age - .18)/.4;          // one glint sweeping across
  if (shine > 0 && shine < 1) { g.globalAlpha = .35*(1 - shine); plate(-w/2 + shine*w, 0, size*.35, h, '#ffffff'); g.globalAlpha = inT*(1 - outT); }
  if (o.sub) {
    g.font = `700 ${Math.max(11, size*.4)}px ${FACE}`;
    const sw = g.measureText(o.sub.toUpperCase()).width + 24, sy = h/2 + size*.42;
    plate(0, sy, sw, size*.58, o.color);
    g.fillStyle = '#0a0c10'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(o.sub.toUpperCase(), 0, sy + 1); g.textBaseline = 'alphabetic';
  }
  g.restore();
}
// a banner that stays up while a condition holds; remembers when it appeared so it can pop in
const since = {};
function standing(key, on, o, x, y, size) {
  if (!on) { delete since[key]; return; }
  const now = performance.now()/1000; since[key] ??= now;
  callout(o, x, y, size, now - since[key], Infinity);
}
const warnY = () => firstPerson ? 118 : Math.max(52, vh*.11);
let pitFull = 0;
function goBurst(age) {
  const x = vw/2, y = vh*.35, size = Math.min(124, vw/6), fade = clamp01((.9 - age)/.3);
  g.save(); g.globalAlpha = fade; g.translate(x, y);
  g.fillStyle = 'rgba(93,255,106,.28)';
  for (let i = 0; i < 16; i++) { g.save(); g.rotate(i*Math.PI/8 + age*.6); g.beginPath(); g.moveTo(size*.5, -3); g.lineTo(size*(1.1 + age*1.6), -10); g.lineTo(size*(1.1 + age*1.6), 10); g.lineTo(size*.5, 3); g.fill(); g.restore(); }
  const k = 2 - easeBack(clamp01(age/.25)); g.scale(k, k);
  title('GO!', 0, 0, size, '#3ee652');
  g.restore();
}

function powerHud(dt) {
  const item = snap[8+16], y = firstPerson ? 66 : vh - 100;
  const age = performance.now()/1000 - pickedAt, rolling = item && age < .8;
  const shown = rolling ? 1 + Math.floor(age*14) % 19 : item, pop = item && age < 1.1 ? 1 + Math.max(0, .35 - Math.abs(age - .85))*1.2 : 1;
  const ix = vw/2 + Math.min(260, vw*.4)/2 + 46, iy = firstPerson ? 46 : vh - 42;
  g.fillStyle = 'rgba(0,0,0,.5)'; g.beginPath(); g.arc(ix, iy, 30*pop, 0, 7); g.fill();
  g.lineWidth = 3; g.strokeStyle = item ? ICON_COLORS[shown] : '#555555'; g.stroke();
  if (item) { icon(shown, ix, iy, 20*pop); if (!rolling) text(`[E] ${ITEMS[item]}`, ix, firstPerson ? iy + 48 : iy - 38, 14, 'center', ICON_COLORS[item]); }
  standing('slip', snap[8+19] < 0 && mode === 'race', {title:'SLIPSTREAM', color:'#8fe8ff', mark:'go'}, vw/2, vh*.43, 20);
  let line = 150;
  for (const [k, name, color] of [[17,'SHIELD','#5fd0ff'], [30,'GHOST','#d7c6ff'], [33,'SUPER GRIP','#4aa8ff'], [34,'OVERDRIVE','#ff3d6e'], [35,'GIANT','#ff9a4a'],
      [31,'JAMMED','#ff5ad0'], [36,'SCRAMBLED','#a6ff3d']])
    if (snap[8+k] > 0) { text(`${name} ${Math.ceil(snap[8+k])}`, 18, line, 17, 'left', color); line += 21; }
  noteTime -= dt;
  if (noteTime > 0 && snap[0]) callout(note, vw/2, vh*.3, 30, NOTE_TIME - noteTime, NOTE_TIME);
}

function bar(x, y, w, v, color, label) {
  g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x, y, w, 8);
  g.fillStyle = color; g.fillRect(x, y, w*Math.max(0, Math.min(1, v)), 8);
  text(label, x + w + 8, y + 9, 12);
}
function carPanel() {
  const o = 8, x = 16, y = vh - 158, tyre = snap[o+20], wear = snap[o+21], temp = snap[o+23];
  g.fillStyle = 'rgba(8,10,14,.6)'; g.fillRect(x - 8, y - 26, 236, 176);
  g.lineWidth = 5; g.strokeStyle = TYRE_COLORS[tyre]; g.beginPath(); g.arc(x + 12, y - 6, 11, 0, 7); g.stroke();
  text(TYRES[tyre], x + 32, y, 15, 'left', TYRE_COLORS[tyre]);
  const kmh = snap[o+3]*3.6, gear = Math.max(1, Math.min(8, Math.floor(kmh/30) + 1));
  text(kmh < 1 ? 'N' : `GEAR ${gear}`, x + 215, y, 15, 'right');
  bar(x, y + 14, 140, 1 - wear, wear < .35 ? '#5dff6a' : wear < .62 ? '#ffd21f' : '#ff4a3a', 'tyre life');
  bar(x, y + 32, 140, snap[o+22], '#6ab7ff', 'fuel');
  bar(x, y + 50, 140, temp, temp < .75 ? '#c9ccd2' : temp < .92 ? '#ffb020' : '#ff4a3a', temp > .92 ? 'OVERHEAT' : 'engine heat');
  bar(x, y + 68, 140, 1 - snap[o+24], snap[o+24] < .3 ? '#c9ccd2' : '#ff4a3a', 'front wing');
  text(`${MODES[snap[o+29]]}  (1/2/3)`, x, y + 95, 13);
  text(`next: ${TYRES[pitTyre]} (T)`, x, y + 113, 13, 'left', TYRE_COLORS[pitTyre]);
  // what the car is actually capable of right now, after tyres, wing, fuel, heat and damage
  const grip = Math.round(snap[5]*100), top = Math.round(snap[6]*162);
  text(`grip ${grip}%`, x, y + 133, 14, 'left', grip >= 95 ? '#5dff6a' : grip >= 70 ? '#ffd21f' : '#ff4a3a');
  text(`top ${top} km/h`, x + 215, y + 133, 14, 'right', top >= 150 ? '#5dff6a' : top >= 130 ? '#ffd21f' : '#ff4a3a');
  const drs = snap[o+25];
  text(drs === 2 ? 'DRS OPEN' : drs === 1 ? 'DRS: press F' : 'DRS', x + 215, y + 95, 13, 'right', drs === 2 ? '#5dff6a' : drs === 1 ? '#ffd21f' : '#777777');
  const stop = snap[o+26], pitX = vw/2, pitY = vh*.42;
  pitFull = stop > 0 ? Math.max(pitFull, stop) : 0;
  standing('stop', stop > 0, {title:`PIT STOP  ${stop.toFixed(1)}`, color:'#ffd21f', mark:'flag'}, pitX, pitY, 38);
  if (stop > 0) {                                   // crew progress
    const w = Math.min(280, vw*.5), done = clamp01(1 - stop/pitFull);
    for (let i = 0; i < 14; i++) plate(pitX - w/2 + (i + .5)*w/14, pitY + 48, w/14 - 4, 10, i < done*14 ? '#ffd21f' : 'rgba(0,0,0,.6)');
  }
  standing('lane', !stop && snap[o+28] > 0, {title:'PIT LANE', sub:'speed limited', color:'#ffd21f', mark:'warn'}, pitX, pitY, 24);
  const free = !stop && !snap[o+28] && mode === 'race' && snap[0] === 1;
  const pulse = .5 + .5*Math.sin(performance.now()/130);
  standing('gone', free && wear >= 1, {title:'TYRES GONE', sub:'pit now - lane on the left', color: pulse > .5 ? '#ff4a3a' : '#ff8a3a', mark:'warn'}, vw/2, warnY(), 24);
  standing('box', free && wear < 1 && (wear > .62 || snap[o+24] > .5), {title:'BOX BOX', sub:'pit lane on the left', color:'#ff8a5a', mark:'radio'}, vw/2, warnY(), 22);
}

let fps = 0, fpsFrames = 0, fpsClock = 0;
function drawFps(now) {
  fpsFrames++;
  if (!fpsClock) fpsClock = now;
  if (now - fpsClock >= 500) { fps = Math.round(fpsFrames*1000/(now - fpsClock)); fpsFrames = 0; fpsClock = now; }
  text(`${fps || '--'} FPS`, vw - 14, 24, 16, 'right', fps >= 50 ? '#5dff6a' : fps >= 30 ? '#ffd21f' : '#ff5a47');
}

function scene(dt) {
  if (worldFor !== track) { buildWorld(); castShadows(); }
  watchSpeed(dt);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  if (!snap) {
    // menu: slow fly-around of the chosen track
    const cx = (track.minX+track.maxX)/2, cz = (track.minY+track.maxY)/2, r = Math.min((track.maxX-track.minX)*.6 + 60, 230), t = performance.now()/9000;
    camera(cx + Math.cos(t)*r, r*.6, cz + Math.sin(t)*r, cx, 0, cz, 1);
    drawWorld(0, 0, 1e9); skyView(); return;
  }
  const x = view3[0], z = view3[1], h = view3[2], speed = snap[11];
  // the camera trails the heading a little, so slides are visible
  camYaw += turnTo(camYaw, h) * (1 - Math.exp(-(firstPerson ? 30 : 7)*dt));
  fov += ((1.05 + Math.min(speed,60)*.0045 + (snap[13] ? .12 : 0)) - fov) * (1 - Math.exp(-5*dt));
  const c = Math.cos(camYaw), s = Math.sin(camYaw);
  const jump = heightOf(8);
  shake *= Math.exp(-5*dt);
  const sx = rnd(shake*.6), sy = rnd(shake*.45);
  if (firstPerson) camera(x + c*.3 - s*sx*.3, 1.75 + jump + sy*.3, z + s*.3 + c*sx*.3, x + c*20 - s*sx, 1.2 + jump*.6 + sy, z + s*20 + c*sx, fov);
  else camera(x - c*9.5 - s*sx, 4.6 + sy, z - s*9.5 + c*sx, x + c*7, .8, z + s*7, fov);
  drawWorld(x + c*150, z + s*150, DRAW_RANGE[quality]);
  skyView();
  gl.enable(gl.BLEND); gl.depthMask(false);
  if (skidCount) draw({buf:skidBuf, n:skidCount*6});
  for (let i = 0; i < 6; i++) { const o = 8+SNAP_CAR*i, ch = snap[o+2]; draw(blob, i ? snap[o] : x, i ? snap[o+1] : z, Math.cos(i ? ch : h), Math.sin(i ? ch : h)); }
  gl.disable(gl.BLEND); gl.depthMask(true);
  const live = mode === 'race' || mode === 'done' ? dt : 0;
  for (let i = 0; i < 6; i++) {
    const o = 8+SNAP_CAR*i, cx = i ? snap[o] + (prevSnap[o]-snap[o])*(1-alpha) : x, cz = i ? snap[o+1] + (prevSnap[o+1]-snap[o+1])*(1-alpha) : z;
    const ch = i ? snap[o+2] : h;
    if (snap[o+6] && mode === 'race') {
      const w = [cx - Math.cos(ch)*1.4, cz - Math.sin(ch)*1.4];
      if (prevWheel[i]) addSkid(prevWheel[i], w);
      prevWheel[i] = w;
    } else prevWheel[i] = null;
    if (i === 0 && firstPerson) { animate(i, cx, cz, ch, live); continue; }
    const turn = ch + snap[o+18]*11, stopped = snap[o+26] > 0;
    animate(i, cx, cz, turn, live);
    const rough = snap[o+8] && snap[o+3] > 8 ? Math.random()*.07 : snap[o+3] > 20 ? Math.random()*.012 : 0;
    const up = heightOf(o) + (stopped ? .3 : 0) + rough, c2 = Math.cos(turn), s2 = Math.sin(turn), s = anim[i];
    const ghost = snap[o+30] > 0;    // see-through while in ghost mode
    if (ghost) { gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, .38); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); }
    // a giant car is the same model, stretched (it grows and shrinks smoothly)
    s.size += ((snap[o+35] > 0 ? 1.75 : 1) - s.size)*Math.min(1, live*8);
    const bc = c2*s.size, bs = s2*s.size;
    draw(cars[i], cx, cz, bc, bs, up, [0, 0, s.roll, s.pitch]);
    for (const w of wheels[i]) draw(w.mesh, cx, cz, bc, bs, up, [s.spin, w.front ? snap[o+15]*.45 : 0, 0, 0], w.at);
    if (ghost) { gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.BLEND); }
    if (snap[o+5]) draw(flames[Math.floor(Math.random()*3)], cx, cz, c2, s2, up, [0, 0, s.roll, s.pitch]);
    if (stopped) {   // crew swarm the car while it is jacked up
      const t = performance.now()/90;
      for (const [f, r] of [[1.4,1], [1.4,-1], [-1.4,1], [-1.4,-1]]) {
        const bob = Math.sin(t + f + r)*.12, px = cx + c2*f - s2*r*(2.3 + bob), pz = cz + s2*f + c2*r*(2.3 + bob);
        draw(crew, px, pz, s2*r, -c2*r, Math.abs(bob)*.4);
        if (Math.random() < .25) emit('spark', cx + c2*f - s2*r*1.3, .5, cz + s2*f + c2*r*1.3, -s2*r*3, 2, c2*r*3, 2, 3);
      }
    }
  }
  drawItems(live);
  drawParticles(live);
  if (mode === 'done' && Math.random() < .5) confetti(x + rnd(12), 9, z + rnd(12), 3, 3);
}
function cockpit() {
  const w = vw, h = vh, r = Math.min(w, h)*.2;
  const paintG = g.createLinearGradient(0, h*.86, 0, h);
  paintG.addColorStop(0, '#ffe680'); paintG.addColorStop(.3, '#f2b90f'); paintG.addColorStop(1, '#8a6400');
  g.fillStyle = paintG; g.beginPath(); g.moveTo(w*.16, h); g.quadraticCurveTo(w*.3, h*.88, w*.5, h*.87);
  g.quadraticCurveTo(w*.7, h*.88, w*.84, h); g.fill();
  const dash = g.createLinearGradient(0, h*.92, 0, h);
  dash.addColorStop(0, '#2c3138'); dash.addColorStop(1, '#0b0d10');
  g.fillStyle = dash; g.beginPath(); g.moveTo(0, h); g.quadraticCurveTo(w*.5, h*.87, w, h); g.fill();
  g.save(); g.translate(w/2, h + r*.3); g.rotate(snap[8+15]*1.3);
  g.lineCap = 'round';
  for (const [c, lw] of [['#08090b', .2], ['#2a2e35', .12], ['#4a505a', .03]]) {
    g.strokeStyle = c; g.lineWidth = r*lw; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke();
  }
  g.strokeStyle = '#1c1f24'; g.lineWidth = r*.16; g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.moveTo(0, 0); g.lineTo(0, r); g.stroke();
  g.fillStyle = '#d8432f'; g.fillRect(-r*.04, -r*1.1, r*.08, r*.2);
  g.restore();
}
// warns about the next sharp bend, since you can no longer see the whole road from above
function cornerWarning() {
  const P = track.pts, n = P.length, step = track.length/n, i = Math.floor(snap[8+14]/step);
  const dir = k => Math.atan2(P[(k+1)%n][1]-P[k%n][1], P[(k+1)%n][0]-P[k%n][0]);
  const reach = Math.round((30 + snap[11]*1.6)/step);
  let bend = 0;
  for (let k = 4; k < reach; k += 2) { const d = turnTo(dir(i+k), dir(i+k+8)); if (Math.abs(d) > Math.abs(bend)) bend = d; }
  if (Math.abs(bend) > .7) {
    const arrows = Math.abs(bend) > 1.6 ? 3 : Math.abs(bend) > 1.1 ? 2 : 1;
    const way = bend > 0 ? 1 : -1, color = arrows === 3 ? '#ff4a3a' : '#ffd21f', step2 = Math.floor(performance.now()/110) % (arrows + 1);
    const y = Math.max(warnY() + 58, vh*.2);
    for (let a = 0; a < arrows; a++) {
      const x = vw/2 + way*(a - (arrows - 1)/2)*30;
      g.save(); g.translate(x, y); g.scale(way, 1); g.globalAlpha = a < step2 ? 1 : .45;
      g.beginPath(); for (const [px, py] of [[-14,-22], [2,-22], [18,0], [2,22], [-14,22], [2,0]]) g.lineTo(px, py);
      g.closePath(); g.lineWidth = 5; g.lineJoin = 'round'; g.strokeStyle = '#0a0c10'; g.stroke(); g.fillStyle = color; g.fill();
      g.restore();
    }
  }
}
function text(s, x, y, size, align = 'left', color = '#fff') {
  g.font = `700 ${size}px system-ui,sans-serif`; g.textAlign = align;
  g.lineWidth = 4; g.strokeStyle = 'rgba(0,0,0,.6)'; g.lineJoin = 'round';
  g.strokeText(s, x, y); g.fillStyle = color; g.fillText(s, x, y);
}
function hud() {
  const o = 8, lap = Math.min(snap[o+9] + 1, snap[3]);
  text(`P${snap[o+13]}/6`, 18, 44, 36);
  text(`Lap ${lap}/${snap[3]}`, 18, 74, 20);
  text(`Time ${fmt(snap[o+10])}`, 18, 100, 16);
  text(`Best ${fmt(snap[o+11])}`, 18, 122, 16);
  text(`${Math.round(snap[o+3]*3.6)} km/h`, vw - 20, vh - 40, 30, 'right');
  const bw = Math.min(260, vw*0.4), bx = (vw - bw)/2, by = firstPerson ? 40 : vh - 36;
  g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(bx-3, by-3, bw+6, 20);
  g.fillStyle = snap[o+5] ? '#ff7a18' : '#20d8e8'; g.fillRect(bx, by, bw*snap[o+4], 14);
  text(snap[o+6] ? 'DRIFT!' : 'ERS (Shift)', vw/2, by - 10, 14, 'center', snap[o+6] ? '#ffb020' : '#fff');
  // minimap
  const size = Math.min(170, vw*0.25), sx = track.maxX-track.minX, sy = track.maxY-track.minY, k = size/Math.max(sx, sy);
  g.save(); g.translate(vw - sx*k - 20, 44); g.scale(k, k); g.translate(-track.minX, -track.minY);
  g.lineWidth = 7/k; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke(track.path);
  g.lineWidth = 2/k; g.strokeStyle = '#ccc'; g.stroke(track.path);
  for (let i = 5; i >= 0; i--) {
    g.fillStyle = COLORS[i]; g.beginPath(); g.arc(snap[8+SNAP_CAR*i], snap[9+SNAP_CAR*i], (i ? 3.5 : 5)/k, 0, 7); g.fill();
  }
  g.restore();
  if (snap[0] === 0) startLights(snap[1]);
  else if (snap[2] < 0.9) goBurst(snap[2]);
}

/* ---------- loop ---------- */
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last)/1000 || 0, 0.1); last = now;
  if (mode === 'race' || mode === 'done') {
    if (mode === 'race') readInput(); else { inp.t = inp.b = inp.s = inp.f = 0; }
    acc = Math.min(acc + dt, 0.1);
    const steps = Math.floor(acc * 120);
    acc -= steps/120;
    if (steps) {
      prevSnap.set(snap);
      W.racer_step(handle, inp.t, inp.b, inp.s, inp.f, steps);
      W.racer_snapshot(handle, ptr, CAP); snap.set(mem().subarray(0, SNAP));
      events();
    }
    // blend the last two states so motion stays even on 120/144 Hz screens
    alpha = Math.min(acc * 120, 1);
    if (snap[0] === 2 && !saved) { saved = true; mode = 'done'; results(); }
  }
  if (snap) {
    view3[0] = prevSnap[8] + (snap[8]-prevSnap[8])*alpha;
    view3[1] = prevSnap[9] + (snap[9]-prevSnap[9])*alpha;
    view3[2] = prevSnap[10] + turnTo(prevSnap[10], snap[10])*alpha;
  }
  scene(dt);
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, vw, vh);
  if (snap) speedLines();
  if (snap && firstPerson) cockpit();
  if (snap && mode === 'race') cornerWarning();
  if (snap) powerHud(mode === 'race' ? dt : 0);
  if (snap) carPanel();
  if (snap) { hud(); sound(snap[11], snap[13]); } else sound(0, 0);
  drawFps(now);
}
showMenu();
requestAnimationFrame(frame);
})();
