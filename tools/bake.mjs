// Turns CC0 GLB models into web/models.js (flat vertex-coloured triangles).
// Usage: node bake.mjs <netforge library/lowpoly> <Starter-Kit-Racing/models> <out.js>
import {load, bounds} from './glb.mjs';
import fs from 'fs';
const [L, K, OUT] = process.argv.slice(2);
const hex = h => [1,3,5].map(i => parseInt(h.slice(i, i+2), 16));
const sat = c => { const M = Math.max(...c), m = Math.min(...c); return M ? (M-m)/M : 0; };
const hue = c => { const M = Math.max(...c), d = M - Math.min(...c); if (!d) return 0;
  const [r,g,b] = c; return 60 * (M === r ? ((g-b)/d+6)%6 : M === g ? (b-r)/d+2 : (r-g)/d+4); };
const area = p => { const u = p[1].map((v,k) => v-p[0][k]), w = p[2].map((v,k) => v-p[0][k]);
  const n = [u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]]; const l = Math.hypot(...n) || 1;
  return {a: l/2, n: n.map(v => v/l)}; };

// repaint the body: the most widespread strong colour becomes the team colour
function paint(tris, to) {
  const bins = new Map();
  for (const t of tris) if (sat(t.color) > .45 && Math.max(...t.color) > 90) {
    const k = Math.round(hue(t.color)/20) % 18; bins.set(k, (bins.get(k) || 0) + area(t.p).a);
  }
  const best = [...bins].sort((a,b) => b[1]-a[1])[0]?.[0];
  const target = hex(to);
  return tris.map(t => {
    if (best === undefined || sat(t.color) <= .45 || Math.round(hue(t.color)/20) % 18 !== best) return t;
    const k = Math.min(1.1, .25 + .75 * Math.max(...t.color)/230);
    return {...t, color: target.map(v => Math.min(255, v*k))};
  });
}
const out = {};
async function bake(name, file, {height, length, sx, keep, color} = {}) {
  let t = await load(file);
  // models face +z; the game's forward is +x
  t = t.map(({p, color, node}) => ({color, node, p: p.map(([x,y,z]) => [z, y, -x])}));
  if (keep) t = t.filter(keep);
  if (color) t = paint(t, color);
  const b = bounds(t), s = length ? length/b.size[0] : height ? height/b.size[1] : 1;
  const mid = [(b.lo[0]+b.hi[0])/2, b.lo[1], (b.lo[2]+b.hi[2])/2], scale = [s, s, s];
  if (sx) { scale[2] = sx/b.size[2]; }
  // natural colours for foliage (teal in the pack) and rocks (tan)
  if (['pine','oak','fat','bush','grove'].includes(name)) t = t.map(f => {
    const h = hue(f.color); return h > 140 && h < 200 && sat(f.color) > .25
      ? {p: f.p, color: [.30*f.color[1], .55*f.color[1], .20*f.color[1]]} : f;
  });
  if (name === 'rock') t = t.map(f => { const v = (f.color[0] + f.color[1] + f.color[2])/3 * .72; return {p: f.p, color: [v, v, v*1.04]}; });
  const buf = Buffer.alloc(t.length*3*9); let o = 0;
  for (const {p, color} of t) {
    const q = p.map(v => v.map((c,k) => (c - (keep && k === 1 ? 0 : mid[k])) * scale[k]));
    const n = area(q).n, light = 1;   // the game lights the models itself
    for (const v of q) {
      for (const c of v) { buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(c*500))), o); o += 2; }
      for (const c of color) buf[o++] = Math.max(0, Math.min(255, Math.round(c*light)));
    }
  }
  out[name] = buf.toString('base64');
  console.log(name, t.length, 'triangles');
}
// cars are split so the game can lean the body and spin and steer each wheel
async function bakeCar(name, file, color) {
  let t = (await load(file)).map(f => ({...f, p: f.p.map(([x,y,z]) => [z, y, -x])}));
  t = paint(t, color);
  const b = bounds(t), s = 4.4/b.size[0], mid = [(b.lo[0]+b.hi[0])/2, b.lo[1], (b.lo[2]+b.hi[2])/2];
  const move = p => p.map(v => v.map((c,k) => (c - mid[k])*s));
  const pack = (tris, origin) => {
    const buf = Buffer.alloc(tris.length*27); let o = 0;
    for (const {p, color} of tris) for (const v of p) {
      v.forEach((c,k) => { buf.writeInt16LE(Math.round((c - origin[k])*500), o); o += 2; });
      for (const c of color) buf[o++] = Math.max(0, Math.min(255, Math.round(c)));
    }
    return buf.toString('base64');
  };
  const all = t.map(f => ({...f, p: move(f.p)})), wheels = all.filter(f => f.node.startsWith('wheel'));
  out[name] = pack(all.filter(f => !f.node.startsWith('wheel')), [0,0,0]);
  out[name+'wheels'] = [...new Set(wheels.map(f => f.node))].map(node => {
    const part = wheels.filter(f => f.node === node), c = bounds(part);
    const at = c.lo.map((v,k) => (v + c.hi[k])/2);
    return {at: at.map(v => +v.toFixed(3)), front: node.includes('front'), mesh: pack(part, at)};
  });
  console.log(name, all.length, 'triangles', out[name+'wheels'].length, 'wheels');
}
const lp = n => `${L}/${n}.glb`, kn = n => `${K}/${n}.glb`;
const cars = [['race_car','#ffd21f'], ['race_car_future','#e8483a'], ['race_car','#3a8ee8'],
              ['sedan_sports','#b35be0'], ['race_car_future','#ff8a2a'], ['hatchback_sports','#2fd0c0']];
for (const [i, [m, color]] of cars.entries()) await bakeCar('car'+i, lp(m), color);
await bake('pine', lp('tree_pine'), {height: 7.5});
await bake('oak', lp('tree_oak'), {height: 6});
await bake('fat', lp('tree_fat'), {height: 5.5});
await bake('bush', lp('bush'), {height: 1.1});
await bake('rock', lp('rock_large'), {height: 1.4});
await bake('barrel', lp('barrel'), {height: 1.3});
await bake('fence', lp('fence'), {height: 1.2, sx: undefined});
await bake('tent', lp('tent'), {height: 3});
await bake('paddock', kn('decoration-tents'));
await bake('grove', kn('decoration-forest'));
// only the arch of the finish tile; the game draws its own road
await bake('gate', kn('track-finish'), {keep: t => Math.max(...t.p.map(v => v[1])) > 1});
fs.writeFileSync(OUT, `window.MODELS=${JSON.stringify(out)};\n`);
