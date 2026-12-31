(async () => {
'use strict';
const cv = document.getElementById('c'), g = cv.getContext('2d', {alpha:false});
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
let mode = 'menu', handle = 0n, track = null, snap = null, acc = 0, last = 0, camX = 0, camY = 0, zoom = 8, muted = false, saved = false;
const skids = [], prevWheel = new Array(6).fill(null);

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
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); if (mode === 'race') togglePause(); });
const down = (...c) => c.some(k => keys.has(k));
const inp = {t:0, b:0, s:0, f:0};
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
  menu.hidden = true; mode = 'race'; acc = 0; saved = false; skids.length = 0; prevWheel.fill(null); keys.clear();
  W.racer_step(handle, 0, 0, 0, 0, 0); W.racer_snapshot(handle, ptr, CAP); snap = mem().slice(0, 104);
  camX = snap[8]; camY = snap[9];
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

/* ---------- drawing ---------- */
let vw = 0, vh = 0, dpr = 1;
function resize() {
  dpr = Math.min(devicePixelRatio || 1, 1.5); vw = innerWidth; vh = innerHeight;
  cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr);
}
addEventListener('resize', resize); resize();

function drawTrack() {
  g.lineJoin = 'round'; g.lineCap = 'round';
  const stroke = (w, c) => { g.lineWidth = w; g.strokeStyle = c; g.stroke(track.path); };
  stroke(track.wall*2 + 1.6, '#c9c4b4');
  stroke(track.wall*2, '#3f7a3a');
  stroke(track.half*2 + 1.8, '#e9e9e9');
  g.setLineDash([4,4]); stroke(track.half*2 + 1.8, '#d8432f'); g.setLineDash([]);
  stroke(track.half*2, '#4a4d55');
  g.setLineDash([3,9]); stroke(0.35, '#8a8e98'); g.setLineDash([]);
  const a = track.pts[0], b = track.pts[1], h = Math.atan2(b[1]-a[1], b[0]-a[0]);
  g.save(); g.translate(a[0], a[1]); g.rotate(h);
  const n = 10, s = track.half*2/n;
  for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
    g.fillStyle = (i+j) % 2 ? '#fff' : '#111'; g.fillRect(j*s - s, -track.half + i*s, s, s);
  }
  g.restore();
  g.fillStyle = '#20d8e8';
  for (const p of track.pads) { g.beginPath(); g.arc(p[0], p[1], 3, 0, 7); g.fill(); }
}
function drawCars() {
  for (let i = 5; i >= 0; i--) {
    const o = 8 + 16*i, x = snap[o], y = snap[o+1], h = snap[o+2];
    g.save(); g.translate(x, y); g.rotate(h);
    g.fillStyle = 'rgba(0,0,0,.3)'; g.fillRect(-1.9, -0.8, 4.2, 2.3);
    if (snap[o+5]) { g.fillStyle = '#ff7a18'; g.beginPath(); g.moveTo(-2,-.7); g.lineTo(-4.5 - Math.random(), 0); g.lineTo(-2,.7); g.fill(); }
    g.fillStyle = '#111';
    g.fillRect(-1.7,-1.35,1.1,.55); g.fillRect(-1.7,.8,1.1,.55); g.fillRect(.7,-1.35,1.1,.55); g.fillRect(.7,.8,1.1,.55);
    g.fillStyle = COLORS[i]; g.fillRect(-2,-1.05,4.2,2.1);
    g.fillStyle = '#1b2430'; g.fillRect(.1,-.75,1,1.5);
    if (i === 0) { g.fillStyle = '#111'; g.fillRect(-1.6,-.2,1.4,.4); }
    g.restore();
    if (snap[o+6]) {
      const wx = x - Math.cos(h)*1.4, wy = y - Math.sin(h)*1.4;
      if (prevWheel[i]) skids.push(prevWheel[i][0], prevWheel[i][1], wx, wy);
      prevWheel[i] = [wx, wy];
    } else prevWheel[i] = null;
  }
  if (skids.length > 2400) skids.splice(0, skids.length - 2400);
}
function drawSkids() {
  g.lineWidth = 1.7; g.strokeStyle = 'rgba(10,10,10,.28)'; g.lineCap = 'butt'; g.beginPath();
  for (let i = 0; i < skids.length; i += 4) { g.moveTo(skids[i], skids[i+1]); g.lineTo(skids[i+2], skids[i+3]); }
  g.stroke();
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
  const bw = Math.min(260, vw*0.4), bx = (vw - bw)/2, by = vh - 36;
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
    acc += dt;
    const steps = Math.min(Math.floor(acc * 120), 12);
    acc = Math.min(acc - steps/120, 1/60);
    if (steps) {
      W.racer_step(handle, inp.t, inp.b, inp.s, inp.f, steps);
      W.racer_snapshot(handle, ptr, CAP); snap.set(mem().subarray(0, 104));
    }
    if (snap[0] === 2 && !saved) { saved = true; mode = 'done'; results(); }
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#2c5a2c'; g.fillRect(0, 0, vw, vh);
  const base = Math.min(vw, vh);
  if (snap) {
    const speed = snap[11], h = snap[10], ease = 1 - Math.exp(-6*dt);
    const tz = base / (80 + speed*1.1);
    zoom += (tz - zoom) * ease * 0.5;
    const lead = speed * 0.5;
    camX += (snap[8] + Math.cos(h)*lead - camX) * ease;
    camY += (snap[9] + Math.sin(h)*lead - camY) * ease;
  } else {
    camX = (track.minX+track.maxX)/2; camY = (track.minY+track.maxY)/2;
    zoom = base / (Math.max(track.maxX-track.minX, track.maxY-track.minY) + 60);
  }
  g.translate(vw/2, vh/2); g.scale(zoom, zoom); g.translate(-camX, -camY);
  drawTrack();
  if (snap) { drawSkids(); drawCars(); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (snap) { hud(); sound(snap[11], snap[13]); } else sound(0, 0);
}
showMenu();
requestAnimationFrame(frame);
})();
