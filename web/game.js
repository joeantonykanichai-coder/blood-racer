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

const TRACKS = ['Riverside', 'Hairpin', 'Speedway'], LEVELS = ['Easy', 'Medium', 'Hard'];
const COLORS = ['#ffd21f', '#e8483a', '#3a8ee8', '#b35be0', '#ff8a2a', '#2fd0c0'];
const opt = {track:0, laps:3, skill:1};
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
  if (e.code === 'KeyC') firstPerson = !firstPerson;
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
  inp.f = (down('Space') ? 1 : 0) | (down('ShiftLeft','ShiftRight') ? 2 : 0);
  const pad = navigator.getGamepads && [...navigator.getGamepads()].find(Boolean);
  if (pad) {
    const x = pad.axes[0] || 0, bt = i => pad.buttons[i] ? pad.buttons[i].value : 0;
    if (Math.abs(x) > 0.15) inp.s = x;
    inp.t = Math.max(inp.t, bt(7), bt(0)); inp.b = Math.max(inp.b, bt(6));
    if (bt(3) > 0.5 && !padY) firstPerson = !firstPerson;
    padY = bt(3) > 0.5;
    if (bt(2) > 0.5 || bt(5) > 0.5) inp.f |= 1;
    if (bt(1) > 0.5 || bt(4) > 0.5) inp.f |= 2;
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
const bestKey = () => `bloodracer:${opt.track}:${opt.laps}:${opt.skill}`;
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
  choose('track', [0,1,2], TRACKS); choose('laps', [1,3,5], ['1 lap','3 laps','5 laps']); choose('skill', [0,1,2], LEVELS);
  el('p', `Your best race here: ${fmt(getBest())}`);
  button(el('div', '', 'row'), 'Race', start, 'go');
  el('p', 'Arrows / WASD drive. Space while turning = drift. Shift = boost.');
  el('p', 'Long drifts fill the boost bar and give a kick on release. Cyan pads also boost.');
  el('p', 'C switches between chase and first-person view.');
  el('p', 'Esc pause, R restart, M mute.');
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
  handle = W.racer_new(opt.track, opt.laps, opt.skill);
  if (!handle) { quit(); return; }
  menu.hidden = true; mode = 'race'; acc = 0; saved = false; clearSkids(); keys.clear();
  W.racer_step(handle, 0, 0, 0, 0, 0); W.racer_snapshot(handle, ptr, CAP); snap = mem().slice(0, 104);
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
const prog = gl.createProgram();
gl.attachShader(prog, shader(gl.VERTEX_SHADER, `
attribute vec3 p, c; uniform mat4 vp; uniform vec4 m; varying vec3 col; varying float fog;
void main() {
  vec3 w = vec3(m.x + p.x*m.z - p.z*m.w, p.y, m.y + p.x*m.w + p.z*m.z);
  gl_Position = vp * vec4(w, 1.0);
  col = c; fog = clamp((gl_Position.w - 90.0) / 260.0, 0.0, 1.0);
}`));
gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, `
precision mediump float; varying vec3 col; varying float fog;
void main() { gl_FragColor = vec4(mix(col, vec3(0.62, 0.76, 0.90), fog), 1.0); }`));
gl.linkProgram(prog); gl.useProgram(prog);
const aP = gl.getAttribLocation(prog, 'p'), aC = gl.getAttribLocation(prog, 'c');
const uVP = gl.getUniformLocation(prog, 'vp'), uM = gl.getUniformLocation(prog, 'm');
gl.enableVertexAttribArray(aP); gl.enableVertexAttribArray(aC);
gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.clearColor(0.62, 0.76, 0.90, 1);

const rgb = h => [1,3,5].map(i => parseInt(h.slice(i, i+2), 16)/255);
function quad(a, pa, pb, pc, pd, color) {
  const c = rgb(color);
  for (const p of [pa,pb,pc,pa,pc,pd]) a.push(p[0], p[1], p[2], c[0], c[1], c[2]);
}
function prism(a, x0, x1, y0, y1, z0, z1, top, side, end) {
  quad(a, [x0,y1,z0], [x1,y1,z0], [x1,y1,z1], [x0,y1,z1], top);
  quad(a, [x0,y0,z0], [x1,y0,z0], [x1,y1,z0], [x0,y1,z0], side);
  quad(a, [x0,y0,z1], [x1,y0,z1], [x1,y1,z1], [x0,y1,z1], side);
  quad(a, [x0,y0,z0], [x0,y0,z1], [x0,y1,z1], [x0,y1,z0], end);
  quad(a, [x1,y0,z0], [x1,y0,z1], [x1,y1,z1], [x1,y1,z0], end);
}
function mesh(data) {
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  return {buf, n: data.length/6};
}
function draw(m, x = 0, z = 0, cos = 1, sin = 0) {
  gl.uniform4f(uM, x, z, cos, sin); gl.bindBuffer(gl.ARRAY_BUFFER, m.buf);
  gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 24, 0); gl.vertexAttribPointer(aC, 3, gl.FLOAT, false, 24, 12);
  gl.drawArrays(gl.TRIANGLES, 0, m.n);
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
const cars = [0,1,2,3,4,5].map(i => mesh(models['car'+i]));
// copy a model into the static world; (dx,dz) is where its +x axis points
function put(a, name, x, z, dx = 1, dz = 0, sx = 1, sy = 1, sz = 1, y = 0) {
  const m = models[name];
  for (let i = 0; i < m.length; i += 6) {
    const px = m[i]*sx, pz = m[i+2]*sz;
    a.push(x + px*dx - pz*dz, y + m[i+1]*sy, z + px*dz + pz*dx, m[i+3], m[i+4], m[i+5]);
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
  for (let i = 0; i < n; i += 3) for (const side of [-1, 1]) {
    const k = (i*31 + (side+1)*17) % 97;
    place(['pine','oak','fat','pine'][k%4], i, side, wall + 5 + k%14, 2, k);
    if (k%3 === 0) place(k%2 ? 'bush' : 'rock', (i+1)%n, side, wall + 2.4, 1.2, k);
    if (k%19 === 0) place('tent', (i+2)%n, side, wall + 4, 2);
  }
}

let world = null, worldFor = null;
function buildWorld() {
  if (world) gl.deleteBuffer(world.buf);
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
      const p0 = at(i,s*wall,0), p1 = at(i+1,s*wall,0), ex = p1[0]-p0[0], ez = p1[2]-p0[2], el = Math.hypot(ex, ez);
      // the fence's length runs along its local z, so local x points across it
      if (el > .5) put(a, 'fence', (p0[0]+p1[0])/2, (p0[2]+p1[2])/2, ez/el, -ex/el, 1, 1, el/3.48, .2);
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
  for (const p of track.pads) {
    for (let k = 0; k < 12; k++) {
      const t0 = k*Math.PI/6, t1 = (k+1)*Math.PI/6;
      quad(a, [p[0],.05,p[1]], [p[0]+3*Math.cos(t0),.05,p[1]+3*Math.sin(t0)],
              [p[0]+3*Math.cos(t1),.05,p[1]+3*Math.sin(t1)], [p[0],.05,p[1]], '#20d8e8');
    }
  }
  world = mesh(a);
}

// skid marks live in a fixed ring of quads
const SKIDS = 600, skidData = new Float32Array(36), skidBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, skidBuf); gl.bufferData(gl.ARRAY_BUFFER, SKIDS*144, gl.DYNAMIC_DRAW);
let skidNext = 0, skidCount = 0;
function clearSkids() { skidNext = skidCount = 0; prevWheel.fill(null); }
function addSkid(a, b) {
  let nx = a[1]-b[1], ny = b[0]-a[0]; const l = Math.hypot(nx, ny);
  if (l < .05 || l > 6) return;
  nx *= .9/l; ny *= .9/l;
  const v = [[a[0]+nx,a[1]+ny],[b[0]+nx,b[1]+ny],[b[0]-nx,b[1]-ny],[a[0]+nx,a[1]+ny],[b[0]-nx,b[1]-ny],[a[0]-nx,a[1]-ny]];
  v.forEach((p, i) => skidData.set([p[0], .06, p[1], .17, .17, .19], i*6));
  gl.bindBuffer(gl.ARRAY_BUFFER, skidBuf); gl.bufferSubData(gl.ARRAY_BUFFER, skidNext*144, skidData);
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
  gl.uniformMatrix4fv(uVP, false, vp);
}

let vw = 0, vh = 0, dpr = 1, camYaw = 0, fov = 1.05, firstPerson = false;
function resize() {
  vw = innerWidth; vh = innerHeight;
  const d3 = Math.min(devicePixelRatio || 1, 1.25); dpr = Math.min(devicePixelRatio || 1, 1.5);
  glc.width = Math.round(vw*d3); glc.height = Math.round(vh*d3);
  cv.width = Math.round(vw*dpr); cv.height = Math.round(vh*dpr);
  gl.viewport(0, 0, glc.width, glc.height);
}
addEventListener('resize', resize); resize();
const turnTo = (a, b) => Math.atan2(Math.sin(b-a), Math.cos(b-a));

function scene(dt) {
  if (worldFor !== track) buildWorld();
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (!snap) {
    // menu: slow fly-around of the chosen track
    const cx = (track.minX+track.maxX)/2, cz = (track.minY+track.maxY)/2, r = (track.maxX-track.minX)*.6 + 60, t = performance.now()/9000;
    camera(cx + Math.cos(t)*r, r*.6, cz + Math.sin(t)*r, cx, 0, cz, 1);
    draw(world); return;
  }
  const x = view3[0], z = view3[1], h = view3[2], speed = snap[11];
  // the camera trails the heading a little, so slides are visible
  camYaw += turnTo(camYaw, h) * (1 - Math.exp(-(firstPerson ? 30 : 7)*dt));
  fov += ((1.05 + Math.min(speed,60)*.0045 + (snap[13] ? .12 : 0)) - fov) * (1 - Math.exp(-5*dt));
  const c = Math.cos(camYaw), s = Math.sin(camYaw);
  if (firstPerson) camera(x + c*.3, 1.75, z + s*.3, x + c*20, 1.2, z + s*20, fov);
  else camera(x - c*9.5, 4.6, z - s*9.5, x + c*7, .8, z + s*7, fov);
  draw(world);
  for (let i = 0; i < 6; i++) {
    const o = 8+16*i, cx = i ? snap[o] + (prevSnap[o]-snap[o])*(1-alpha) : x, cz = i ? snap[o+1] + (prevSnap[o+1]-snap[o+1])*(1-alpha) : z;
    const ch = i ? snap[o+2] : h;
    if (snap[o+6] && mode === 'race') {
      const w = [cx - Math.cos(ch)*1.4, cz - Math.sin(ch)*1.4];
      if (prevWheel[i]) addSkid(prevWheel[i], w);
      prevWheel[i] = w;
    } else prevWheel[i] = null;
    if (i === 0 && firstPerson) continue;
    draw(cars[i], cx, cz, Math.cos(ch), Math.sin(ch));
    if (snap[o+5]) draw(flame, cx, cz, Math.cos(ch), Math.sin(ch));
  }
  if (skidCount) draw({buf:skidBuf, n:skidCount*6});
}
function cockpit() {
  const w = vw, h = vh, r = Math.min(w, h)*.2;
  g.fillStyle = COLORS[0]; g.beginPath(); g.moveTo(w*.16, h); g.quadraticCurveTo(w*.3, h*.91, w*.5, h*.9);
  g.quadraticCurveTo(w*.7, h*.91, w*.84, h); g.fill();
  g.save(); g.translate(w/2, h + r*.35); g.rotate(snap[8+15]*1.3);
  g.strokeStyle = '#15181c'; g.lineWidth = r*.17; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke();
  g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.stroke(); g.restore();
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
  text(snap[o+6] ? 'DRIFT!' : 'BOOST (Shift)', vw/2, by - 10, 14, 'center', snap[o+6] ? '#ffb020' : '#fff');
  // minimap
  const size = Math.min(170, vw*0.25), sx = track.maxX-track.minX, sy = track.maxY-track.minY, k = size/Math.max(sx, sy);
  g.save(); g.translate(vw - sx*k - 20, 20); g.scale(k, k); g.translate(-track.minX, -track.minY);
  g.lineWidth = 7/k; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke(track.path);
  g.lineWidth = 2/k; g.strokeStyle = '#ccc'; g.stroke(track.path);
  for (let i = 5; i >= 0; i--) {
    g.fillStyle = COLORS[i]; g.beginPath(); g.arc(snap[8+16*i], snap[9+16*i], (i ? 3.5 : 5)/k, 0, 7); g.fill();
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
      W.racer_snapshot(handle, ptr, CAP); snap.set(mem().subarray(0, 104));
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
  if (snap && firstPerson) cockpit();
  if (snap && mode === 'race') cornerWarning();
  if (snap) { hud(); sound(snap[11], snap[13]); } else sound(0, 0);
}
showMenu();
requestAnimationFrame(frame);
})();
