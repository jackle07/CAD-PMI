// A curve where a plane cuts the CAD: the mesh is cut, the pieces are joined, and points are spread evenly along it. No page logic.
import { add, dot, len, sub, unit } from './project-model.js';

const dist = (a, b) => len(sub(a, b));
// cut: { dir, d } is the plane dir.x = d. near: the clicked place. only: a face id to stay on that face, or null for the whole contour.
export function sectionChain(mesh, { dir, d }, near, only = null) {
  const { pos, idx, ranges } = mesh; const segs = []; const V = (t, k) => { const i = idx[t * 3 + k] * 3; return [pos[i], pos[i + 1], pos[i + 2]]; };
  for (const [fid, [from, to]] of ranges) {
    if (only !== null && fid !== only) continue;
    for (let t = from; t < to; t++) {
      const v = [V(t, 0), V(t, 1), V(t, 2)]; const h = v.map((p) => { const e = dot(p, dir) - d; return Math.abs(e) < 1e-7 ? 1e-7 : e; }); // never exactly on the plane, so each triangle gives one piece or none
      if ((h[0] > 0) === (h[1] > 0) && (h[1] > 0) === (h[2] > 0)) continue; const q = [];
      for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) if ((h[i] > 0) !== (h[j] > 0)) { const [a, b] = h[i] > 0 ? [i, j] : [j, i]; q.push(add(v[a], sub(v[b], v[a]), h[a] / (h[a] - h[b]))); }
      const a = sub(v[1], v[0]); const b = sub(v[2], v[0]); const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; if (dist(q[0], q[1]) > 0.002 && len(n) > 1e-12) segs.push({ a: q[0], b: q[1], n: unit(n), fid });
    }
  }
  if (!segs.length) return null;
  const cell = 0.005; const cells = new Map(); const keyOf = (p) => p.map((v) => Math.floor(v / cell)); // ends within a few micrometres are the same place
  segs.forEach((s) => ['a', 'b'].forEach((e) => { const k = keyOf(s[e]).join(); if (!cells.has(k)) cells.set(k, []); cells.get(k).push({ s, e }); }));
  const used = new Set(); const next = (p, dirIn) => { const c = keyOf(p); let best = null; for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++) for (const it of cells.get([c[0] + x, c[1] + y, c[2] + z].join()) || []) { const g = dist(it.s[it.e], p); if (used.has(it.s) || g > cell) continue; const o = it.s[it.e === 'a' ? 'b' : 'a']; const w = sub(o, p); const score = g - (dot(w, dirIn) / (len(w) || 1)) * 1e-4; if (!best || score < best.score) best = { ...it, o, score }; } return best; };
  const gap = (s) => { const w = sub(s.b, s.a); const t = Math.max(0, Math.min(1, dot(sub(near, s.a), w) / dot(w, w))); return dist(near, add(s.a, w, t)); };
  let first = segs[0]; let g0 = Infinity; for (const s of segs) { const g = gap(s); if (g < g0) { g0 = g; first = s; } }
  used.add(first); const list = [{ a: first.a, b: first.b, n: first.n, fid: first.fid }];
  for (const end of [true, false]) for (;;) { const last = end ? list[list.length - 1] : list[0]; const p = end ? last.b : last.a; const it = next(p, unit(end ? sub(last.b, last.a) : sub(last.a, last.b))); if (!it) break; used.add(it.s); if (end) list.push({ a: p, b: it.o, n: it.s.n, fid: it.s.fid }); else list.unshift({ a: it.o, b: p, n: it.s.n, fid: it.s.fid }); }
  const closed = list.length > 2 && dist(list[0].a, list[list.length - 1].b) < cell * 2; const total = list.reduce((s, e) => s + dist(e.a, e.b), 0); return { list, closed, length: total };
}
// count points at even steps, never on an end. The normal turns smoothly across the small flat pieces of a rounded face, but not across a sharp edge.
export function spreadOn({ list, closed, length }, count) {
  const at = [0]; list.forEach((e) => at.push(at[at.length - 1] + dist(e.a, e.b))); const out = []; let k = 0;
  for (let i = 0; i < count; i++) {
    const want = ((i + 0.5) * length) / count; while (k < list.length - 1 && at[k + 1] < want) k++; const e = list[k]; const l = at[k + 1] - at[k]; const t = (want - at[k]) / l; const j = t < 0.5 ? k - 1 : k + 1; const o = list[closed ? (j + list.length) % list.length : j]; let { n } = e;
    if (o && dot(o.n, n) > 0.94 && o.fid === e.fid) { const m = dist(o.a, o.b); const w = Math.abs(t - 0.5) * l; n = unit(add(n.map((v) => v * (1 - w / (l + m) * 2)), o.n, (w / (l + m)) * 2)); }
    out.push({ p: add(e.a, sub(e.b, e.a), t), n, fid: e.fid });
  }
  return out;
}
