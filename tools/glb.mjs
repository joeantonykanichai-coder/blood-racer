import {NodeIO} from '@gltf-transform/core';
import {ALL_EXTENSIONS} from '@gltf-transform/extensions';
import {MeshoptDecoder} from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'fs';
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.decoder': MeshoptDecoder});
const srgb = v => Math.round(255 * (v <= 0.0031308 ? v*12.92 : 1.055*Math.pow(v, 1/2.4) - 0.055));
export async function load(file) {
  const doc = await io.read(file), tris = [], images = new Map();
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh(); if (!mesh) continue;
    const M = node.getWorldMatrix();
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION'), uv = prim.getAttribute('TEXCOORD_0'), idx = prim.getIndices();
      const mat = prim.getMaterial(), factor = mat ? mat.getBaseColorFactor() : [1,1,1,1], tex = mat && mat.getBaseColorTexture();
      let img = null;
      if (tex && uv) {
        if (!images.has(tex)) images.set(tex, await sharp(Buffer.from(tex.getImage())).ensureAlpha().raw().toBuffer({resolveWithObject:true}));
        img = images.get(tex);
      }
      const n = idx ? idx.getCount() : pos.getCount();
      for (let i = 0; i < n; i += 3) {
        const ids = [0,1,2].map(k => idx ? idx.getScalar(i+k) : i+k);
        const p = ids.map(v => { const a = pos.getElement(v, []);
          return [0,1,2].map(r => M[r]*a[0] + M[4+r]*a[1] + M[8+r]*a[2] + M[12+r]); });
        let color = [0,1,2].map(c => srgb(factor[c]));
        if (img) {
          const t = [0,0];
          for (const v of ids) { const a = uv.getElement(v, []); t[0] += a[0]/3; t[1] += a[1]/3; }
          const {width:w, height:h} = img.info;
          const x = Math.min(w-1, Math.floor(((t[0]%1)+1)%1*w)), y = Math.min(h-1, Math.floor(((t[1]%1)+1)%1*h));
          color = [0,1,2].map(c => Math.round(img.data[(y*w+x)*4+c] * srgb(factor[c]) / 255));
        }
        tris.push({p, color, node: node.getName()});
      }
    }
  }
  return tris;
}
export function bounds(t) {
  const lo = [1e9,1e9,1e9], hi = [-1e9,-1e9,-1e9];
  for (const {p} of t) for (const v of p) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], v[k]); hi[k] = Math.max(hi[k], v[k]); }
  return {lo, hi, size: hi.map((v,k) => v - lo[k])};
}
