// Moves balloon links and datums saved by the laptop app to the model that is open here.
import { datumLabel } from './project-core.js';
// The two versions number the faces differently, so a face is found again by its place, size and area.
// For that the laptop's 3D view of the same model is needed: <model>.<quality>.webmesh.bin
const MAGIC = 0x4d444143; // CADM
const MESH_TOL = { draft: 1, medium: 0.3, high: 0.1 }; // mm, how far the 3D view may differ from the true shape

// Per face id: box, middle of its area, and area. ids: only these faces, or all.
export function faceShapes(buf, ids = null) {
  const v = new DataView(buf);
  if (buf.byteLength < 24 || v.getUint32(0, true) !== MAGIC) throw new Error('This is not a 3D view file from the laptop app');
  if (v.getUint32(4, true) !== 2) throw new Error('This 3D view file is from an older laptop app. Open the model there once, then choose the file again.');
  const [nv, nt, nr] = [8, 12, 16].map((o) => v.getUint32(o, true));
  if (buf.byteLength < 24 + nv * 15 + nt * 12 + nr * 20) throw new Error('The 3D view file is not complete');
  const pos = new Float32Array(buf, 24, nv * 3);
  const tail = new Uint32Array(buf.slice(24 + nv * 15, 24 + nv * 15 + nt * 12 + nr * 20)); // copied, because it may not start on 4 bytes
  const out = new Map();
  for (let r = 0; r < nr; r++) {
    const [fid, v0, n, t0, m] = tail.subarray(nt * 3 + r * 5, nt * 3 + r * 5 + 5);
    if (ids && !ids.has(fid)) continue;
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = v0 * 3; i < (v0 + n) * 3; i += 3) {
      for (let k = 0; k < 3; k++) { const x = pos[i + k]; if (x < box[k]) box[k] = x; if (x > box[k + 3]) box[k + 3] = x; }
    }
    let area = 0;
    const mid = [0, 0, 0];
    for (let t = t0 * 3; t < (t0 + m) * 3; t += 3) {
      const [a, b, c] = [tail[t] * 3, tail[t + 1] * 3, tail[t + 2] * 3];
      const [ux, uy, uz] = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
      const [wx, wy, wz] = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
      const s = Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
      area += s;
      for (let k = 0; k < 3; k++) mid[k] += (s * (pos[a + k] + pos[b + k] + pos[c + k])) / 3;
    }
    out.set(fid, { box, area, mid: area > 0 ? mid.map((x) => x / area) : box.slice(0, 3) });
  }
  return out;
}

const gap = (a, b) => { // largest difference in place, in mm
  let d = 0;
  for (let k = 0; k < 6; k++) d = Math.max(d, Math.abs(a.box[k] - b.box[k]));
  for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.mid[k] - b.mid[k]));
  return d;
};

// Finds each laptop face in the open model. Returns old id -> new id; a face that is missing or not clear is left out.
export function matchFaces(theirs, ours, tol) {
  const map = new Map();
  const used = new Set();
  for (const [id, a] of [...theirs].sort((x, y) => x[0] - y[0])) {
    const near = [];
    for (const [k, b] of ours) {
      const d = gap(a, b);
      const slack = tol * Math.sqrt(Math.max(a.area, b.area)) * 0.5 + 0.02 * Math.max(a.area, b.area);
      if (d <= tol && Math.abs(a.area - b.area) <= slack) near.push([d + Math.abs(a.area - b.area) / Math.max(1, Math.sqrt(a.area)), k]);
    }
    near.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    if (!near.length) continue;
    // Another face nearly as close: only fine when both lie exactly on each other, as doubled faces do.
    const rivals = near.filter(([d, k]) => k !== near[0][1] && d < near[0][0] * 3 + 0.005);
    if (rivals.some(([, k]) => gap(ours.get(k), ours.get(near[0][1])) > 1e-3)) continue;
    const pick = [near[0], ...rivals].find(([, k]) => !used.has(k)) || near[0];
    used.add(pick[1]);
    map.set(id, pick[1]);
  }
  return map;
}

const isObject = (o) => o && typeof o === 'object' && !Array.isArray(o);

export function parseLaptopLinks(text) { // the same file forms that the laptop app reads
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('This links file cannot be read'); }
  const links = isObject(raw) ? ('links' in raw || 'datums' in raw ? raw.links || {} : raw) : {};
  const out = { links: {}, datums: {}, model: String(raw?.meta?.step_file || '') };
  for (const [k, L] of Object.entries(links)) if (/^\d+$/.test(k) && isObject(L) && Array.isArray(L.faces)) out.links[k] = L;
  for (const [k, d] of Object.entries(isObject(raw?.datums) ? raw.datums : {})) if (datumLabel(k) && Array.isArray(d?.faces) && d.faces.length) out.datums[datumLabel(k)] = d;
  if (!Object.keys(out.links).length && !Object.keys(out.datums).length) throw new Error('There are no balloon links or datums in this file');
  return out;
}

// text: the links file. view: { name, buf } the laptop's 3D view. model: { buf, quality } the open model.
export function convertLinks(text, view, model) {
  const src = parseLaptopLinks(text);
  const wanted = new Set([...Object.values(src.links), ...Object.values(src.datums)].flatMap((x) => [...x.faces, ...(x.faces2 || [])]).map(Number));
  const theirs = faceShapes(view.buf, wanted);
  const q = /\.(draft|medium|high)\.webmesh\.bin$/i.exec(view.name)?.[1].toLowerCase() || 'medium';
  const tol = Math.max(MESH_TOL[q], MESH_TOL[model.quality] || 0.3) * 1.2;
  const map = matchFaces(theirs, faceShapes(model.buf), tol);
  if (!map.size) throw new Error('None of the linked faces are in the open model. Open the same CAD model that the links were made on.');
  const problems = [];
  const move = (who, list) => {
    const old = [...new Set((list || []).map(Number))];
    const now = old.filter((f) => map.has(f)).map((f) => map.get(f));
    if (now.length < old.length) problems.push(`${who}: ${old.length - now.length} of ${old.length} faces not found`);
    return [...new Set(now)].sort((a, b) => a - b);
  };
  const out = { links: {}, datums: {}, problems, faces: map.size, wanted: wanted.size };
  for (const [n, L] of Object.entries(src.links)) {
    const { face_info: _, summary: __, ...rest } = L;
    const faces = move(`Balloon ${n}`, L.faces);
    const faces2 = move(`Balloon ${n}, second side`, L.faces2);
    if (faces.length) out.links[n] = { ...rest, balloon: Number(n), callout: L.callout || 'size', dim_type: L.dim_type || 'diameter', faces, faces2, ...(faces.length + faces2.length < new Set([...L.faces, ...(L.faces2 || [])]).size ? { reviewed: false } : {}) };
  }
  for (const [l, d] of Object.entries(src.datums)) { const faces = move(`Datum ${l}`, d.faces); if (faces.length) out.datums[l] = { faces }; }
  return out;
}
