(async () => {
'use strict';
const cv = document.getElementById('c'), g = cv.getContext('2d'), glc = document.getElementById('gl');
const menu = document.getElementById('menu'), box = document.getElementById('box');
const bytes = window.WASM_B64
  ? Uint8Array.from(atob(window.WASM_B64), c => c.charCodeAt(0))
  : new Uint8Array(await (await fetch('racer.wasm')).arrayBuffer());
const W = (await WebAssembly.instantiate(bytes, {})).instance.exports;
if (W.__wasm_call_ctors) W.__wasm_call_ctors();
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
  if (e.code === 'KeyG') { quality = (quality+1) % 3; resize(); }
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
  el('p', 'Drive through the boxes for items, E uses them. Q hops over oil.');
  el('p', 'Tail a rival closely to slipstream. C switches the view.');
  el('p', 'Esc pause, R restart, M mute, G graphics quality.');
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
  menu.hidden = true; mode = 'race'; acc = 0; saved = false; engineMode = 1; pitTyre = opt.tyre; rings.length = 0; noteTime = 0; clearSkids(); keys.clear();
  W.racer_step(handle, 0, 0, 0, 0, 0); W.racer_snapshot(handle, ptr, CAP); snap = mem().slice(0, 304);
  prevSnap = snap.slice(); camYaw = snap[10];
}
function results() {
  menu.hidden = false; box.textContent = '';
  const place = snap[8+13], time = snap[8+12], old = getBest();
  el('h1', place === 1 ? 'YOU WIN!' : `FINISHED P${place}`);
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
attribute vec3 p, c, n; attribute float k; uniform vec4 m; uniform float lift;
vec3 turn(vec3 q) { return vec3(q.x*m.z - q.z*m.w, q.y, q.x*m.w + q.z*m.z); }
vec3 world() { return turn(p) + vec3(m.x, lift, m.y); }`;

const lit = program(PLACE + `
uniform mat4 vp; varying vec3 col, nor, pos; varying float mat_;
void main() { pos = world(); nor = turn(n); col = c; mat_ = k; gl_Position = vp * vec4(pos, 1.0); }`,
HEAD + NOISE + `
varying vec3 col, nor, pos; varying float mat_;
uniform vec3 eye, lightR, lightU, centre; uniform float radius, shadowOn; uniform sampler2D shadowMap;
float shadowAt(vec2 uv, float d) {
  return step(d, dot(texture2D(shadowMap, uv), vec4(1.0, 1.0/255.0, 1.0/65025.0, 1.0/16581375.0)));
}
float sunlight() {
  if (shadowOn < 0.5) return 1.0;
  vec3 q = pos - centre;
  vec2 uv = vec2(dot(q, lightR), dot(q, lightU)) / radius * 0.5 + 0.5;
  float d = 0.5 - dot(q, SUN) / (2.0*radius) - 0.45/radius;
  // 3x3 filter weighted by the position inside the texel, which gives smooth edges
  vec2 st = uv*2048.0 - 0.5, f = fract(st), base = (floor(st) + 0.5) / 2048.0;
  vec3 wx = vec3(1.0 - f.x, 1.0, f.x), wy = vec3(1.0 - f.y, 1.0, f.y);
  float sum = 0.0;
  for (int x = 0; x < 3; x++) for (int y = 0; y < 3; y++)
    sum += wx[x] * wy[y] * shadowAt(base + vec2(float(x) - 0.5, float(y) - 0.5)/1024.0*0.75, d);
  return sum / 4.0;
}
void main() {
  vec3 view = eye - pos; float dist = length(view); view /= dist;
  float haze = 1.0 - exp(-max(dist - 40.0, 0.0) * 0.0032);
  if (mat_ > 6.5) {          // shield bubble and shockwave ring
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
  if (mat_ > 0.5 && mat_ < 1.5) {          // asphalt: patches, plus grain close up
    base *= 0.82 + 0.26*noise(pos.xz*0.22) + (noise(pos.xz*7.0) - 0.5)*0.3*near + (noise(pos.xz*1.7) - 0.5)*0.12;
  } else if (mat_ > 1.5 && mat_ < 2.5) {   // grass: clumps and dry patches
    float a = noise(pos.xz*0.07), b = noise(pos.xz*0.6);
    base *= mix(vec3(0.70, 0.74, 0.66), vec3(1.02, 0.92, 0.72), a) * (0.85 + 0.3*b) * (1.0 + (noise(pos.xz*5.0) - 0.5)*0.6*near);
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
const sky = program(`attribute vec2 p; varying vec2 q; void main() { q = p; gl_Position = vec4(p, 0.0, 1.0); }`,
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
const U = uni(lit, 'vp','m','lift','eye','lightR','lightU','centre','radius','shadowOn','shadowMap');
const C = uni(caster, 'm','lightR','lightU','centre','radius','sunDir');
const S = uni(sky, 'fwd','right','up','lens');
const skyBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
gl.depthFunc(gl.LEQUAL); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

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
function draw(m, x = 0, z = 0, cos = 1, sin = 0, lift = 0) {
  if (modelAt === U.m) gl.uniform1f(U.lift, lift);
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
for (const [name, b64] of Object.entries(window.MODELS)) {
  const b = Uint8Array.from(atob(b64), c => c.charCodeAt(0)), d = new DataView(b.buffer), a = new Float32Array(b.length/9*6);
  for (let o = 0, i = 0; o < b.length; o += 9, i += 6) {
    for (let k = 0; k < 3; k++) { a[i+k] = d.getInt16(o+2*k, true)/500; a[i+3+k] = b[o+6+k]/255; }
  }
  models[name] = a;
}
const cars = [0,1,2,3,4,5].map(i => { const a = []; put(a, 'car'+i, 0, 0); for (let o = 9; o < a.length; o += STRIDE) a[o] = 3; return mesh(a); });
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
const flame = (() => { const a = []; quad(a, [-2,.45,-.6], [-4.4,.65,0], [-2,.85,.6], [-2,.65,0], '#ff7a18'); return mesh(a); })();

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
    for (let k = 0; k < 12; k++) {
      const t0 = k*Math.PI/6, t1 = (k+1)*Math.PI/6;
      quad(a, [p[0],.05,p[1]], [p[0]+3*Math.cos(t0),.05,p[1]+3*Math.sin(t0)],
              [p[0]+3*Math.cos(t1),.05,p[1]+3*Math.sin(t1)], [p[0],.05,p[1]], '#20d8e8');
    }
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
function camera(ex, ey, ez, tx, ty, tz, fov) {
  let fx = tx-ex, fy = ty-ey, fz = tz-ez; let l = Math.hypot(fx,fy,fz); fx/=l; fy/=l; fz/=l;
  let rx = -fz, rz = fx; l = Math.hypot(rx,rz); rx/=l; rz/=l;
  const ux = -rz*fy, uy = rz*fx - rx*fz, uz = rx*fy;
  const t = 1/Math.tan(fov/2), x = t*vh/vw, near = .3, far = 900, A = (far+near)/(far-near), B = -2*far*near/(far-near);
  const de = -(fx*ex + fy*ey + fz*ez);
  vp.set([x*rx, t*ux, A*fx, fx,  0, t*uy, A*fy, fy,  x*rz, t*uz, A*fz, fz,
          -x*(rx*ex+rz*ez), -t*(ux*ex+uy*ey+uz*ez), A*de + B, de]);
  gl.useProgram(sky); gl.uniform3f(S.fwd, fx, fy, fz); gl.uniform3f(S.right, rx, 0, rz); gl.uniform3f(S.up, ux, uy, uz);
  gl.uniform2f(S.lens, Math.tan(fov/2)*vw/vh, Math.tan(fov/2));
  gl.bindBuffer(gl.ARRAY_BUFFER, skyBuf); for (let i = 1; i < 4; i++) gl.disableVertexAttribArray(i);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.DEPTH_TEST); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.DEPTH_TEST);
  gl.useProgram(lit); gl.uniformMatrix4fv(U.vp, false, vp); gl.uniform3f(U.eye, ex, ey, ez);
  gl.uniform3fv(U.lightR, lr); gl.uniform3fv(U.lightU, lu); gl.uniform3fv(U.centre, centre);
  gl.uniform1f(U.radius, radius); gl.uniform1i(U.shadowMap, 0);
  gl.uniform1f(U.shadowOn, canShadow && quality < 2 ? 1 : 0);
}

let vw = 0, vh = 0, dpr = 1, camYaw = 0, fov = 1.05, firstPerson = false;
let quality = 0, slow = 0, frames = 0;   // 0 = sharpest, 2 = fastest
function resize() {
  vw = innerWidth; vh = innerHeight;
  const d3 = [Math.min(devicePixelRatio || 1, 1.25), 1, .75][quality]; dpr = Math.min(devicePixelRatio || 1, 1.5);
  glc.width = Math.round(vw*d3); glc.height = Math.round(vh*d3);
  cv.width = Math.round(vw*dpr); cv.height = Math.round(vh*dpr);
  gl.viewport(0, 0, glc.width, glc.height);
}
addEventListener('resize', resize); resize();
const turnTo = (a, b) => Math.atan2(Math.sin(b-a), Math.cos(b-a));

// drops resolution (then shadows) if the laptop cannot hold about 45 fps
function watchSpeed(dt) {
  if (mode !== 'race' || quality >= 2) return;
  slow += dt; if (++frames < 120) return;
  if (slow/frames > .022) { quality++; resize(); }
  slow = frames = 0;
}
// tyre smoke: a small fixed pool of puffs drawn on the 2D layer
const puffs = Array.from({length:60}, () => ({life:0, x:0, y:0, z:0}));
let puffNext = 0;
function puff(x, z) {
  const p = puffs[puffNext++ % puffs.length];
  p.life = 1; p.x = x + Math.random() - .5; p.z = z + Math.random() - .5; p.y = .3;
}
function drawSmoke(dt) {
  for (const p of puffs) {
    if (p.life <= 0) continue;
    p.life -= dt*1.6; p.y += dt*1.5;
    const w = vp[3]*p.x + vp[7]*p.y + vp[11]*p.z + vp[15];
    if (w < 3 || p.life <= 0) continue;
    const x = (vp[0]*p.x + vp[4]*p.y + vp[8]*p.z + vp[12])/w, y = (vp[1]*p.x + vp[5]*p.y + vp[9]*p.z + vp[13])/w;
    g.fillStyle = `rgba(225,225,230,${.22*p.life})`; g.beginPath();
    g.arc((x+1)*vw/2, (1-y)*vh/2, Math.min(70, (1.7 - p.life)*vh/w*.8), 0, 7); g.fill();
  }
}

const flat = (pts, color, k) => { const c = rgb(color), a = []; for (const p of pts) a.push(p[0], p[1], p[2], c[0], c[1], c[2], 0, 1, 0, k); return mesh(a); };
const crate = (() => { const a = [], v = (x, y, z) => [x*.9, y*.9, z*.9];
  quad(a, v(-1,1,-1), v(1,1,-1), v(1,1,1), v(-1,1,1), '#ffd21f'); quad(a, v(-1,-1,-1), v(1,-1,-1), v(1,-1,1), v(-1,-1,1), '#ffd21f');
  quad(a, v(-1,-1,-1), v(1,-1,-1), v(1,1,-1), v(-1,1,-1), '#ff4fa0'); quad(a, v(-1,-1,1), v(1,-1,1), v(1,1,1), v(-1,1,1), '#ff4fa0');
  quad(a, v(-1,-1,-1), v(-1,-1,1), v(-1,1,1), v(-1,1,-1), '#20d8e8'); quad(a, v(1,-1,-1), v(1,-1,1), v(1,1,1), v(1,1,-1), '#20d8e8');
  for (let o = 9; o < a.length; o += STRIDE) a[o] = 4;
  return mesh(a); })();
const disc = (r0, r1, y) => { const pts = [];
  for (let i = 0; i < 20; i++) { const a = i*Math.PI/10, b = (i+1)*Math.PI/10, P = (r, t) => [r*Math.cos(t), y, r*Math.sin(t)];
    pts.push(P(r0,a), P(r1,a), P(r1,b), P(r0,a), P(r1,b), P(r0,b)); }
  return pts; };
const oil = flat(disc(0, 2.2, .08), '#000000', 5);
const ring = flat(disc(.86, 1, .6), '#8fe8ff', 7);
const bubble = (() => { const pts = [], P = (i, j) => { const a = i*Math.PI/7, b = j*Math.PI/8;
    return [3*Math.sin(b)*Math.cos(a), .8 + 1.9*Math.cos(b), 2.1*Math.sin(b)*Math.sin(a)]; };
  for (let i = 0; i < 14; i++) for (let j = 0; j < 8; j++) pts.push(P(i,j), P(i+1,j), P(i+1,j+1), P(i,j), P(i+1,j+1), P(i,j+1));
  return flat(pts, '#5fd0ff', 7); })();
const missile = (() => { const a = [], nose = [1.8, 1, 0];
  for (const [y, z, y2, z2, c] of [[1.35,-.35,1.35,.35,'#e8483a'], [1.35,.35,.65,.35,'#ffffff'], [.65,.35,.65,-.35,'#e8483a'], [.65,-.35,1.35,-.35,'#ffffff']]) {
    quad(a, [-1.2,y,z], [.9,y,z], [.9,y2,z2], [-1.2,y2,z2], c); quad(a, [.9,y,z], nose, nose, [.9,y2,z2], '#222222');
  }
  quad(a, [-1.2,.8,0], [-2.8,1,0], [-1.2,1.2,0], [-1.2,1,0], '#ff7a18');
  return mesh(a); })();

const ITEMS = ['', 'ROCKET', 'OIL SLICK', 'SHIELD', 'TURBO', 'SHOCKWAVE'];
const ICON_COLORS = ['', '#ff5a47', '#b9a6ff', '#5fd0ff', '#ffb020', '#8fe8ff'];
const rings = [];
let note = '', noteTime = 0;
const say = (t) => { note = t; noteTime = 1.4; };
function beep(freq, to, len, type = 'square') {
  if (!ac || muted) return;
  const o = ac.createOscillator(), v = ac.createGain(), t = ac.currentTime;
  o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(to, t + len);
  v.gain.setValueAtTime(.08, t); v.gain.exponentialRampToValueAtTime(.001, t + len);
  o.connect(v); v.connect(ac.destination); o.start(t); o.stop(t + len);
}
// compares the last two states to trigger sounds and effects
function events() {
  for (let i = 0; i < 6; i++) {
    const o = 8+30*i, was = prevSnap[o+16], now = snap[o+16];
    if (was === 5 && now === 0) rings.push({car:i, t:0});
    if (i) continue;
    if (!was && now) { say(ITEMS[now] + '  -  press E'); beep(500, 1100, .18); }
    if (was && !now) beep([0,220,160,400,200,120][was], [0,900,80,800,900,40][was], .35, 'sawtooth');
    if (!prevSnap[o+18] && snap[o+18]) { say('SPUN OUT!'); beep(600, 60, .6, 'sawtooth'); }
    if (prevSnap[o+17] > .1 && !snap[o+17]) { say('SHIELD GONE'); beep(900, 300, .2); }
    if (prevSnap[o+19] <= 0 && snap[o+19] > 0) beep(250, 600, .15, 'triangle');
  }
}
const heightOf = o => snap[o+19] > 0 ? Math.sin(snap[o+19]*Math.PI)*2.2 : 0;

function drawItems(dt) {
  const t = performance.now()/1000;
  for (let i = 0; i < 12; i++) {
    const o = 188+3*i;
    if (snap[o+2]) draw(crate, snap[o], snap[o+1], Math.cos(t*2+i), Math.sin(t*2+i), 1.5 + Math.sin(t*3+i)*.25);
  }
  for (let i = 0; i < 8; i++) {
    const o = 272+4*i;
    if (snap[o+3]) { draw(missile, snap[o], snap[o+1], Math.cos(snap[o+2]), Math.sin(snap[o+2])); if (Math.random() < .7) puff(snap[o], snap[o+1]); }
  }
  gl.enable(gl.BLEND); gl.depthMask(false);
  for (let i = 0; i < 16; i++) { const o = 224+3*i; if (snap[o+2]) draw(oil, snap[o], snap[o+1]); }
  for (let i = 0; i < 6; i++) {
    const o = 8+30*i;
    if (snap[o+17] > 0 && !(i === 0 && firstPerson)) draw(bubble, i ? snap[o] : view3[0], i ? snap[o+1] : view3[1], Math.cos(snap[o+2]), Math.sin(snap[o+2]), heightOf(o));
  }
  for (let i = rings.length-1; i >= 0; i--) {
    const r = rings[i], o = 8+30*r.car, size = 2 + r.t*40;
    r.t += dt;
    if (r.t > .4) rings.splice(i, 1); else draw(ring, snap[o], snap[o+1], size, 0);
  }
  gl.disable(gl.BLEND); gl.depthMask(true);
}
function powerHud(dt) {
  const item = snap[8+16], y = firstPerson ? 66 : vh - 100;
  g.fillStyle = 'rgba(0,0,0,.45)'; g.fillRect(vw/2 - 100, y - 24, 200, 34);
  text(item ? `[E] ${ITEMS[item]}` : 'no item', vw/2, y, item ? 18 : 14, 'center', item ? ICON_COLORS[item] : '#bbbbbb');
  if (snap[8+19] < 0) text('SLIPSTREAM', vw/2, vh*.43, 20, 'center', '#8fe8ff');
  if (snap[8+17] > 0) text(`SHIELD ${Math.ceil(snap[8+17])}`, 18, 150, 18, 'left', '#5fd0ff');
  noteTime -= dt;
  if (noteTime > 0 && snap[0]) text(note, vw/2, vh*.3, 28, 'center', '#ffffff');
}

function bar(x, y, w, v, color, label) {
  g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x, y, w, 8);
  g.fillStyle = color; g.fillRect(x, y, w*Math.max(0, Math.min(1, v)), 8);
  text(label, x + w + 8, y + 9, 12);
}
function carPanel() {
  const o = 8, x = 16, y = vh - 138, tyre = snap[o+20], wear = snap[o+21], temp = snap[o+23];
  g.fillStyle = 'rgba(8,10,14,.6)'; g.fillRect(x - 8, y - 26, 236, 156);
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
  const drs = snap[o+25];
  text(drs === 2 ? 'DRS OPEN' : drs === 1 ? 'DRS: press F' : 'DRS', x + 215, y + 95, 13, 'right', drs === 2 ? '#5dff6a' : drs === 1 ? '#ffd21f' : '#777777');
  if (snap[o+26] > 0) text(`PIT STOP ${snap[o+26].toFixed(1)}`, vw/2, vh*.4, 40, 'center', '#ffd21f');
  else if (snap[o+28]) text('PIT LANE - speed limited', vw/2, vh*.4, 20, 'center', '#ffd21f');
  else if (wear > .62 || snap[o+24] > .5) text('BOX BOX - pit lane on the left', vw/2, vh*.14, 20, 'center', '#ff8a5a');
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
    drawWorld(0, 0, 1e9); return;
  }
  const x = view3[0], z = view3[1], h = view3[2], speed = snap[11];
  // the camera trails the heading a little, so slides are visible
  camYaw += turnTo(camYaw, h) * (1 - Math.exp(-(firstPerson ? 30 : 7)*dt));
  fov += ((1.05 + Math.min(speed,60)*.0045 + (snap[13] ? .12 : 0)) - fov) * (1 - Math.exp(-5*dt));
  const c = Math.cos(camYaw), s = Math.sin(camYaw);
  const jump = heightOf(8);
  if (firstPerson) camera(x + c*.3, 1.75 + jump, z + s*.3, x + c*20, 1.2 + jump*.6, z + s*20, fov);
  else camera(x - c*9.5, 4.6, z - s*9.5, x + c*7, .8, z + s*7, fov);
  drawWorld(x + c*150, z + s*150, 420);
  gl.enable(gl.BLEND); gl.depthMask(false);
  if (skidCount) draw({buf:skidBuf, n:skidCount*6});
  for (let i = 0; i < 6; i++) { const o = 8+30*i, ch = snap[o+2]; draw(blob, i ? snap[o] : x, i ? snap[o+1] : z, Math.cos(i ? ch : h), Math.sin(i ? ch : h)); }
  gl.disable(gl.BLEND); gl.depthMask(true);
  for (let i = 0; i < 6; i++) {
    const o = 8+30*i, cx = i ? snap[o] + (prevSnap[o]-snap[o])*(1-alpha) : x, cz = i ? snap[o+1] + (prevSnap[o+1]-snap[o+1])*(1-alpha) : z;
    const ch = i ? snap[o+2] : h;
    if (snap[o+6] && mode === 'race') {
      const w = [cx - Math.cos(ch)*1.4, cz - Math.sin(ch)*1.4];
      if (prevWheel[i]) addSkid(prevWheel[i], w);
      if (dt > 0 && Math.random() < .6) puff(w[0], w[1]);
      prevWheel[i] = w;
    } else prevWheel[i] = null;
    if (i === 0 && firstPerson) continue;
    const turn = ch + snap[o+18]*11, up = heightOf(o);
    draw(cars[i], cx, cz, Math.cos(turn), Math.sin(turn), up);
    if (snap[o+5]) draw(flame, cx, cz, Math.cos(turn), Math.sin(turn), up);
  }
  drawItems(mode === 'race' ? dt : 0);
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
    text((bend > 0 ? '>' : '<').repeat(arrows), vw/2, vh*.2, 54, 'center', arrows === 3 ? '#ff4a3a' : '#ffd21f');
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
    g.fillStyle = COLORS[i]; g.beginPath(); g.arc(snap[8+30*i], snap[9+30*i], (i ? 3.5 : 5)/k, 0, 7); g.fill();
  }
  g.restore();
  if (snap[0] === 0) text(String(Math.ceil(snap[1])), vw/2, vh*0.35, 110, 'center', '#ffd21f');
  else if (snap[2] < 0.9) text('GO!', vw/2, vh*0.35, 110, 'center', '#5dff6a');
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
      W.racer_snapshot(handle, ptr, CAP); snap.set(mem().subarray(0, 304));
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
  if (snap) drawSmoke(mode === 'race' ? dt : 0);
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
