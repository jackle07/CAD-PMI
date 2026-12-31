// Compares two versions of a CAD model, for example a new revision, or the part alone and later on its fixture.
// Pure logic over the 3D view and the face descriptions of both, so it runs in a worker and in Node.
// Everything is compared in the place of the new CAD: when the part sits somewhere else there, the old one is moved onto it first.
import { add, cross, dot, len, perp, sub, unit } from './project-model.js';
import { recognize, sphereCentre } from './recognize.js';

export const SAME = 0.002; // mm. Surfaces closer than this are the same surface
const OUTLINE = 0.01; // mm, for edges of faces
const DEG = 180 / Math.PI;
const ID = { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
export const VIEW_TOL = { draft: 1, medium: 0.3, high: 0.1 }; // how far the 3D view may be from the true shape of a curved face

// ---------------------------------------------------------------- the 3D view and movements
export function readMesh(buf) {
  const v = new DataView(buf); if (v.getUint32(0, true) !== 0x4d444143 || v.getUint32(4, true) !== 2) throw new Error('This 3D view cannot be read');
  const [nv, nt, nr] = [8, 12, 16].map((o) => v.getUint32(o, true)); const tail = new Uint32Array(buf.slice(24 + nv * 15, 24 + nv * 15 + nt * 12 + nr * 20));
  const ranges = new Map(); const verts = new Map();
  for (let r = nt * 3; r < tail.length; r += 5) { ranges.set(tail[r], [tail[r + 3], tail[r + 3] + tail[r + 4]]); verts.set(tail[r], [tail[r + 1], tail[r + 2]]); }
  return { pos: new Float32Array(buf, 24, nv * 3), idx: tail.subarray(0, nt * 3), ranges, verts };
}
export const isStill = (T) => !T || T === ID || (T.r.every((row, i) => row.every((x, j) => Math.abs(x - (i === j ? 1 : 0)) < 1e-9)) && len(T.t) < 1e-9);
export const turnBy = (T, d) => T.r.map((row) => dot(row, d));
export const moveBy = (T, p) => add(turnBy(T, p), T.t);
export const angleOfTurn = (T) => Math.acos(Math.max(-1, Math.min(1, (T.r[0][0] + T.r[1][1] + T.r[2][2] - 1) / 2))) * DEG;
export function moveMesh(m, T) {
  if (isStill(T)) return m; const pos = new Float32Array(m.pos.length); const [a, b, c] = T.r; const [x0, y0, z0] = T.t;
  for (let i = 0; i < pos.length; i += 3) { const [x, y, z] = [m.pos[i], m.pos[i + 1], m.pos[i + 2]]; pos[i] = a[0] * x + a[1] * y + a[2] * z + x0; pos[i + 1] = b[0] * x + b[1] * y + b[2] * z + y0; pos[i + 2] = c[0] * x + c[1] * y + c[2] * z + z0; }
  return { ...m, pos };
}
export function moveFaces(faces, T) {
  if (isStill(T)) return faces; const out = {};
  for (const [id, f] of Object.entries(faces)) {
    if (f.x === undefined) { out[id] = f; continue; }
    const p = [f.x, f.y, f.z]; const d = [f.ax, f.ay, f.az]; const q = moveBy(T, p); const e = turnBy(T, d); const k = dot(q, e) - dot(p, d);
    out[id] = { ...f, x: q[0], y: q[1], z: q[2], ax: e[0], ay: e[1], az: e[2], ...(f.s0 === undefined ? {} : { s0: f.s0 + k, s1: f.s1 + k }) };
  }
  return out;
}

// ---------------------------------------------------------------- one face as numbers that can be compared
const canon = (d) => { const i = [2, 1, 0].find((k) => Math.abs(d[k]) > 1e-4); return d[i] < 0 ? d.map((v) => -v) : d; };
function shapesOf(mesh, faces) {
  const { pos, idx } = mesh; const out = new Map();
  for (const [id, [t0, t1]] of mesh.ranges) {
    const [v0, n] = mesh.verts.get(id); const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]; let area = 0; const mid = [0, 0, 0]; const nor = [0, 0, 0];
    for (let i = v0 * 3; i < (v0 + n) * 3; i += 3) for (let k = 0; k < 3; k++) { const x = pos[i + k]; if (x < box[k]) box[k] = x; if (x > box[k + 3]) box[k + 3] = x; }
    for (let t = t0 * 3; t < t1 * 3; t += 3) {
      const [a, b, c] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3]; const [ux, uy, uz] = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]]; const [wx, wy, wz] = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
      const n0 = uy * wz - uz * wy; const n1 = uz * wx - ux * wz; const n2 = ux * wy - uy * wx; const s = Math.hypot(n0, n1, n2) / 2; area += s; nor[0] += n0 / 2; nor[1] += n1 / 2; nor[2] += n2 / 2;
      for (let k = 0; k < 3; k++) mid[k] += (s * (pos[a + k] + pos[b + k] + pos[c + k])) / 3;
    }
    const f = faces[id] || { type: 'freeform' }; const s = { id, type: f.type, box, area, mid: area > 0 ? mid.map((x) => x / area) : box.slice(0, 3), size: Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]), nv: n, v0 };
    if (f.x !== undefined) {
      const raw = [f.ax, f.ay, f.az]; const p = [f.x, f.y, f.z];
      if (f.type === 'plane') Object.assign(s, { d: raw, h: dot(p, raw), out: area > 0 ? Math.sign(dot(nor, raw)) || 1 : 1 });
      else {
        Object.assign(s, { d: raw, o: add(p, raw, -dot(p, raw)), r: f.dia / 2, s0: f.s0, s1: f.s1, tan: f.type === 'cone' ? Math.tan((f.draft || 0) / DEG) : 0 });
        let face = 0; for (let t = t0 * 3; t < t1 * 3; t += 3 * Math.max(1, Math.floor((t1 - t0) / 12))) { const [a, b, c] = [0, 1, 2].map((k) => { const i = idx[t + k] * 3; return [pos[i], pos[i + 1], pos[i + 2]]; }); const m = add(add(a, b), c).map((x) => x / 3); const w = sub(m, s.o); face += dot(cross(sub(b, a), sub(c, a)), sub(w, raw.map((x) => x * dot(w, raw)))); }
        s.inner = face < 0;
      }
    } else if (f.type === 'sphere') { const c = sphereCentre(mesh, [id]); if (c) Object.assign(s, { c, r: f.dia / 2 }); else s.type = 'freeform'; } else if (f.type === 'torus') s.torus = [f.major, f.minor];
    out.set(id, s);
  }
  return out;
}
const boxGap = (a, b) => { let d = 0; for (let k = 0; k < 6; k++) d = Math.max(d, Math.abs(a[k] - b[k])); return d; };
const boxesMeet = (a, b, by) => [0, 1, 2].every((k) => a[k] <= b[k + 3] + by && b[k] <= a[k + 3] + by);
const gapTo = (p, box) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, box[k] - p[k], p[k] - box[k + 3])));
const axisPoint = (s, h) => add(s.o, s.d, h);
// The largest distance between the full surfaces of two faces, over the length of the first. Infinity when it cannot be known from numbers.
function surfaceGap(a, b) {
  if (a.type !== b.type) return Infinity;
  if (a.type === 'plane') { const e = dot(a.d, b.d) < 0 ? -1 : 1; const p = add(a.mid, a.d, a.h - dot(a.mid, a.d)); return Math.abs(dot(p, b.d) - b.h) + (len(sub(a.d, b.d.map((v) => v * e))) * a.size) / 2; }
  if (a.type === 'sphere') return len(sub(a.c, b.c)) + Math.abs(a.r - b.r);
  if (a.type === 'cylinder' || a.type === 'cone') {
    let g = 0; if (a.inner !== b.inner) return Infinity;
    for (const h of [a.s0, a.s1]) { const p = axisPoint(a, h); const w = sub(p, b.o); const k = dot(w, b.d); const ra = a.r + a.tan * (h - (a.s0 + a.s1) / 2); const rb = b.r + b.tan * (k - (b.s0 + b.s1) / 2); g = Math.max(g, len(sub(w, b.d.map((v) => v * k))) + Math.abs(ra - rb)); }
    return g;
  }
  return Infinity;
}
function vertexGap(A, a, B, b) { // the same corners in the same order: the shape is untouched
  if (a.nv !== b.nv) return Infinity; let g = 0; const [i0, j0] = [a.v0 * 3, b.v0 * 3];
  for (let i = 0; i < a.nv * 3; i++) { const d = Math.abs(A.pos[i0 + i] - B.pos[j0 + i]); if (d > g) { g = d; if (g > 1) return g; } } return g;
}
function pointTriangle(p, a, b, c) { // squared distance
  const ab = sub(b, a); const ac = sub(c, a); const q = (w) => dot(w, w); const ap = sub(p, a); const d1 = dot(ab, ap); const d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return q(ap);
  const bp = sub(p, b); const d3 = dot(ab, bp); const d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return q(bp); const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return q(sub(ap, ab.map((x) => (x * d1) / (d1 - d3 || 1))));
  const cp = sub(p, c); const d5 = dot(ab, cp); const d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return q(cp); const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return q(sub(ap, ac.map((x) => (x * d2) / (d2 - d6 || 1))));
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return q(sub(bp, sub(c, b).map((x) => (x * (d4 - d3)) / (d4 - d3 + d5 - d6 || 1)))); const k = 1 / (va + vb + vc); return q(sub(ap, add(ab.map((x) => x * vb * k), ac, vc * k)));
}
function deviation(A, a, B, faces) { // how far the corners of a face are from other faces
  const tris = faces.flatMap((id) => { const [t0, t1] = B.ranges.get(id); return Array.from({ length: Math.min(t1 - t0, 3000) }, (_, i) => [0, 1, 2].map((k) => { const v = B.idx[(t0 + i) * 3 + k] * 3; return [B.pos[v], B.pos[v + 1], B.pos[v + 2]]; })); });
  let worst = 0; const step = Math.max(1, Math.floor(a.nv / 60));
  for (let i = 0; i < a.nv; i += step) { const v = (a.v0 + i) * 3; const p = [A.pos[v], A.pos[v + 1], A.pos[v + 2]]; let d = Infinity; for (const t of tris) { d = Math.min(d, pointTriangle(p, ...t)); if (d < worst) break; } worst = Math.max(worst, d); }
  return Math.sqrt(worst);
}

class Grid { // finds faces near a place
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  put(p, x) { const k = p.map((v) => Math.floor(v / this.cell)).join(); const l = this.map.get(k); if (l) l.push(x); else this.map.set(k, [x]); }
  * near(p) { const [a, b, c] = p.map((v) => Math.floor(v / this.cell)); for (let x = -1; x < 2; x++) for (let y = -1; y < 2; y++) for (let z = -1; z < 2; z++) { const l = this.map.get(`${a + x},${b + y},${c + z}`); if (l) yield* l; } }
}

// ---------------------------------------------------------------- separate bodies, and which faces touch
// shells: [[first face, shell number], ...] from the CAD engine when it knows them. Loose surfaces are joined where they share corners.
export function bodiesOf(mesh, shells = null) {
  const parent = new Map(); const root = (x) => { let r = x; while (parent.get(r) !== r) r = parent.get(r); while (parent.get(x) !== r) { const n = parent.get(x); parent.set(x, r); x = n; } return r; }; const join = (a, b) => { const [x, y] = [root(a), root(b)]; if (x !== y) parent.set(Math.max(x, y), Math.min(x, y)); };
  const ids = [...mesh.ranges.keys()].sort((a, b) => a - b); ids.forEach((id) => parent.set(id, id)); const shellOf = new Map();
  if (shells?.length) { let k = 0; for (const id of ids) { while (k + 1 < shells.length && shells[k + 1][0] <= id) k++; shellOf.set(id, shells[k][1]); } const first = new Map(); for (const id of ids) { const s = shellOf.get(id); if (first.has(s)) join(id, first.get(s)); else first.set(s, id); } }
  const at = new Map(); const near = new Map(ids.map((id) => [id, new Map()])); // corners in the same place
  for (const id of ids) {
    const [v0, n] = mesh.verts.get(id); const mine = new Set();
    for (let i = v0 * 3; i < (v0 + n) * 3; i += 3) { const k = `${Math.round(mesh.pos[i] * 200)},${Math.round(mesh.pos[i + 1] * 200)},${Math.round(mesh.pos[i + 2] * 200)}`; if (mine.has(k)) continue; mine.add(k); const l = at.get(k); if (!l) { at.set(k, [id]); continue; } for (const o of l) { near.get(o).set(id, (near.get(o).get(id) || 0) + 1); near.get(id).set(o, (near.get(id).get(o) || 0) + 1); } l.push(id); }
  }
  const touch = new Map(); for (const [id, l] of near) touch.set(id, new Set([...l].filter(([, n]) => n > 1).map(([o]) => o)));
  if (shells?.length) { // closed shells stay separate even where they touch, open ones are pieces of one surface
    const open = new Set(); for (const [id, s] of shellOf) { if (open.has(s)) continue; if (!touch.get(id).size) open.add(s); } const count = new Map(); shellOf.forEach((s) => count.set(s, (count.get(s) || 0) + 1));
    for (const [id, l] of touch) for (const o of l) { const [s, q] = [shellOf.get(id), shellOf.get(o)]; if (s !== q && (count.get(s) === 1 || count.get(q) === 1 || open.has(s) || open.has(q))) join(id, o); else if (s !== q) l.delete(o); }
  } else for (const [id, l] of touch) for (const o of l) join(id, o);
  const bodies = new Map(); for (const id of ids) { const r = root(id); if (!bodies.has(r)) bodies.set(r, []); bodies.get(r).push(id); }
  return { bodies: [...bodies.values()], touch };
}

// ---------------------------------------------------------------- where the part sits in the new CAD
const frame = (a, b, c) => { const x = unit(sub(b, a)); const w = sub(c, a); const z = unit(cross(x, w)); return [x, cross(z, x), z]; };
function fromTriples(p, q) { // the movement that takes three points to three others
  const [e, f] = [frame(...p), frame(...q)]; const r = [0, 1, 2].map((i) => [0, 1, 2].map((j) => f[0][i] * e[0][j] + f[1][i] * e[1][j] + f[2][i] * e[2][j])); const c = (l) => add(add(l[0], l[1]), l[2]).map((x) => x / 3); const T = { r, t: [0, 0, 0] }; T.t = sub(c(q), turnBy(T, c(p))); return T;
}
function solve(A, b) { // small linear system; directions that nothing fixes stay at zero
  const n = b.length; const m = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) { let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k; [m[i], m[p]] = [m[p], m[i]]; if (Math.abs(m[i][i]) < 1e-14) return Array(n).fill(0); for (let k = 0; k < n; k++) if (k !== i) { const f = m[k][i] / m[i][i]; for (let j = i; j <= n; j++) m[k][j] -= f * m[i][j]; } }
  return m.map((r, i) => r[n] / r[i]);
}
function rotation(w) { const a = len(w); if (a < 1e-15) return ID.r; const k = w.map((x) => x / a); const [c, s] = [Math.cos(a), Math.sin(a)]; return [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? c : 0) + (1 - c) * k[i] * k[j] + s * (i === j ? 0 : (j === (i + 1) % 3 ? -1 : 1) * k[3 - i - j]))); }
const compose = (r, T) => ({ r: [0, 1, 2].map((i) => [0, 1, 2].map((j) => r[i][0] * T.r[0][j] + r[i][1] * T.r[1][j] + r[i][2] * T.r[2][j])), t: r.map((row) => dot(row, T.t)) });
// Makes a movement exact: planes and axes are known to all digits, the middles of faces only roughly.
function refine(T, pairs) {
  let now = T; const scale = Math.max(1, ...pairs.map(([a]) => len(a.mid)));
  for (let round = 0; round < 4; round++) {
    const A = Array.from({ length: 6 }, () => Array(6).fill(0)); const b = Array(6).fill(0); const row = (w, t, e, k) => { const v = [...w, ...t]; for (let i = 0; i < 6; i++) { for (let j = 0; j < 6; j++) A[i][j] += k * v[i] * v[j]; b[i] += k * v[i] * e; } };
    for (const [p, q] of pairs) {
      const m = moveBy(now, p.mid); const soft = p.d ? 1e-8 : 1e-4; for (let i = 0; i < 3; i++) { const e = [0, 0, 0]; e[i] = 1; row(cross(m, e), e, q.mid[i] - m[i], soft); }
      if (!p.d) continue; let d = turnBy(now, p.d); const flip = dot(d, q.d) < 0; if (flip) d = d.map((x) => -x);
      for (let i = 0; i < 3; i++) { const e = [0, 0, 0]; e[i] = 1; row(cross(d, e), [0, 0, 0], q.d[i] - d[i], scale * scale); }
      if (p.type === 'plane') { const x = moveBy(now, add(p.mid, p.d, p.h - dot(p.mid, p.d))); row(cross(x, q.d), q.d, q.h - dot(x, q.d), 1); } else { const x = moveBy(now, axisPoint(p, (p.s0 + p.s1) / 2)); const u = perp(q.d); for (const e of [u, cross(q.d, u)]) row(cross(x, e), e, dot(sub(q.o, x), e), 1); }
    }
    const s = solve(A, b); const R = rotation(s.slice(0, 3)); now = compose(R, now); now.t = add(now.t, s.slice(3));
  }
  return now;
}
// Movements that put the old faces on the new ones, best first: [{ T, score }]. score: the share of old faces that lie on an equal new face.
export function findPlaces(olds, news, diag) {
  const near = new Grid(Math.max(0.5, diag / 200)); for (const n of news) near.put(n.mid, n); const tol = 0.06;
  const alike = (a, b) => a.type === b.type && Math.abs(a.area - b.area) <= 0.004 * a.area + 0.02 && (a.r === undefined || Math.abs(a.r - b.r) < 0.003) && (a.inner === undefined || a.inner === b.inner);
  const big = [...olds].sort((a, b) => b.area - a.area); const test = big.length <= 400 ? big : [...big.slice(0, 150), ...big.filter((_, i) => i >= 150 && i % Math.ceil((big.length - 150) / 250) === 0)];
  const hits = (T, list, keep = null) => { let n = 0; for (const a of list) { const m = moveBy(T, a.mid); let ok = null; for (const b of near.near(m)) if (alike(a, b) && len(sub(m, b.mid)) < tol && (!a.d || Math.abs(dot(turnBy(T, a.d), b.d)) > 0.9999)) { ok = b; break; } if (ok) { n++; keep?.push([a, ok]); } } return n / list.length; };
  const found = [{ T: ID, score: hits(ID, test) }];
  const byType = new Map(); for (const n of news) { const k = `${n.type}|${Math.round(Math.log(n.area + 0.01) * 40)}`; if (!byType.has(k)) byType.set(k, []); byType.get(k).push(n); }
  const cand = (a) => { const k = Math.round(Math.log(a.area + 0.01) * 40); return [k - 1, k, k + 1].flatMap((x) => byType.get(`${a.type}|${x}`) || []).filter((b) => alike(a, b)); };
  const known = test.map((a) => ({ a, c: cand(a) })).filter((x) => x.c.length).sort((x, y) => x.c.length - y.c.length || y.a.area - x.a.area); const seen = new Set(); const quick = test.slice(0, 40);
  const search = (rare, most, enough = 2) => { let tries = 0; let work = 0;
  for (let i = 0; i < rare.length && tries < 20000; i++) for (let j = i + 1; j < rare.length && tries < 20000; j++) for (let k = j + 1; k < rare.length && tries < 20000; k++) {
    if (work > most || found.some((f) => f.score > enough)) return;
    const p = [rare[i], rare[j], rare[k]]; const m = p.map((x) => x.a.mid); const d = [len(sub(m[0], m[1])), len(sub(m[1], m[2])), len(sub(m[0], m[2]))]; if (Math.min(...d) < diag * 0.01 || len(cross(sub(m[1], m[0]), sub(m[2], m[0]))) < diag * diag * 2e-3) continue;
    work += p[0].c.length * p[1].c.length; for (const x of p[0].c) for (const y of p[1].c) { if (x === y || Math.abs(len(sub(x.mid, y.mid)) - d[0]) > tol) continue; for (const z of p[2].c) {
      if (z === x || z === y || Math.abs(len(sub(y.mid, z.mid)) - d[1]) > tol || Math.abs(len(sub(x.mid, z.mid)) - d[2]) > tol || ++tries > 20000) continue;
      const T = fromTriples(m, [x.mid, y.mid, z.mid]); const key = [...T.r.flat().map((v) => Math.round(v * 200)), ...T.t.map((v) => Math.round(v * 5))].join(); if (seen.has(key)) continue; seen.add(key);
      if (hits(T, quick) < 0.12) continue; const pairs = []; const rough = hits(T, test, pairs); if (rough < 0.15 || pairs.length < 3) continue;
      const exact = refine(T, pairs); const score = hits(exact, test); if (score >= rough - 1e-9) found.push({ T: exact, score }); else found.push({ T, score: rough });
    } }
  }
  };
  search(known.filter((x) => x.c.length <= 12).slice(0, 14), Infinity);
  if (!found.some((f) => f.score > 0.3)) search(known.filter((x) => x.c.length <= 4000).filter((_, i, l) => i % Math.max(1, Math.floor(l.length / 14)) === 0).slice(0, 14), 6e7, 0.5); // a part with only repeated shapes: their distances tell the place
  const own = len(add(big.reduce((s, a) => add(s, a.mid), [0, 0, 0]).map((v) => v / big.length), [0, 0, 0])); const travel = (T) => angleOfTurn(T) * 10 + len(T.t) / Math.max(1, own, diag);
  found.sort((a, b) => b.score - a.score || travel(a.T) - travel(b.T)); const out = [];
  for (const f of found) if (!out.some((o) => Math.max(...o.T.r.flat().map((v, i) => Math.abs(v - f.T.r.flat()[i]))) < 2e-3 && len(sub(o.T.t, f.T.t)) < 0.05)) out.push(f);
  const top = out[0].score; const ties = out.filter((f) => f.score > top - 0.02).sort((a, b) => travel(a.T) - travel(b.T)); const rest = out.filter((f) => !ties.includes(f)); const list = [...ties.slice(0, 6), ...rest.filter((f) => f.score > 0.3).slice(0, 2)];
  const still = out.find((f) => isStill(f.T)); if (still.score >= 0.5 * top && list[0] !== still) return [still, ...list.filter((f) => f !== still)]; if (!list.includes(still)) list.push(still); return list;
}

// ---------------------------------------------------------------- the comparison
const num = (v, d = 3) => { const s = Number(v.toFixed(d)); return String(Object.is(s, -0) ? 0 : s); };
export const vecText = (d) => ['X', 'Y', 'Z'].map((k, i) => (Math.abs(d[i]) >= 0.0005 ? `${k} ${d[i] > 0 ? '+' : ''}${num(d[i])}` : '')).filter(Boolean).join(', ');

// old, neu: { mesh, faces, shells, quality }. fixture: old faces that belong to a fixture.
export function prepare(old, neu, fixture = []) {
  const fix = new Set(fixture); const A = shapesOf(old.mesh, old.faces); const B = shapesOf(neu.mesh, neu.faces); const part = [...A.values()].filter((s) => !fix.has(s.id) && s.area > 0); const box = part.reduce((b, s) => [0, 1, 2, 3, 4, 5].map((k) => (k < 3 ? Math.min(b[k], s.box[k]) : Math.max(b[k], s.box[k]))), [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  const diag = Math.hypot(box[3] - box[0], box[4] - box[1], box[5] - box[2]) || 1;
  return { old, neu, fix, B, diag, places: part.length ? findPlaces(part, [...B.values()].filter((s) => s.area > 0), diag) : [{ T: ID, score: 0 }], bodies: bodiesOf(neu.mesh, neu.shells), touchA: bodiesOf(old.mesh, old.shells).touch };
}

// choice: { place: index into places, part: [body numbers that belong to the part], fixture: [body numbers that do not] }
// Returns { T, olds: Map(face -> { state, to, sure, by, dev }), news: Map(face -> { state, from }), bodies, changes, counts }.
// state of an old face: same, outline (same surface, other edges), changed, removed. Of a new face also: added, fixture.
export function compare(pre, choice = {}) {
  const { old, neu, fix, B, diag } = pre; const { T } = pre.places[choice.place || 0]; const mesh = moveMesh(old.mesh, T); const faces = moveFaces(old.faces, T); const A = shapesOf(mesh, faces);
  const olds = new Map(); const taken = new Map(); const view = Math.max(VIEW_TOL[old.quality] || 0.3, VIEW_TOL[neu.quality] || 0.3); const put = (a, list, x) => { olds.set(a, { to: list, sure: true, ...x }); for (const n of list) { if (!taken.has(n)) taken.set(n, { from: [], state: x.state }); taken.get(n).from.push(a); } };

  // 1. faces that did not change at all
  const near = new Grid(Math.max(0.5, diag / 200)); for (const n of B.values()) near.put(n.mid, n);
  for (const a of A.values()) {
    let best = null;
    for (const b of near.near(a.mid)) {
      if (taken.has(b.id) || a.type !== b.type || boxGap(a.box, b.box) > OUTLINE || Math.abs(a.area - b.area) > 1e-3 * a.area + 0.01) continue; const v = vertexGap(mesh, a, neu.mesh, b); const g = Math.min(v, surfaceGap(a, b)); if (g > 0.005 && !(v <= 0.005)) continue; if (!best || g < best.g) best = { b, g }; if (g < 1e-5) break;
    }
    if (best) put(a.id, [best.b.id], { state: 'same' });
  }
  // 2. the same surface, but cut into other faces or with other edges
  const oldLeft = () => [...A.values()].filter((a) => !olds.has(a.id)); const newLeft = () => [...B.values()].filter((b) => !taken.has(b.id));
  const joinUp = (o, n, meets) => { // groups of old and new faces that belong together
    const seen = new Set(); const out = []; const cell = new Grid(Math.max(1, diag / 8)); const wide = []; for (const b of n) { if (b.size > diag / 8) wide.push(b); else cell.put(b.mid, b); } const cellA = new Grid(Math.max(1, diag / 8)); const wideA = []; for (const a of o) { if (a.size > diag / 8) wideA.push(a); else cellA.put(a.mid, a); }
    const mates = (x, small, big, all) => (x.size > diag / 8 ? all : [...small.near(x.mid), ...big]);
    for (const a of o) { if (seen.has(a)) continue; seen.add(a); const g = { o: [a], n: [] }; for (let i = 0, j = 0; i < g.o.length || j < g.n.length;) { if (i < g.o.length) { const x = g.o[i++]; for (const b of mates(x, cell, wide, n)) if (!seen.has(b) && meets(x, b)) { seen.add(b); g.n.push(b); } } else { const y = g.n[j++]; for (const x of mates(y, cellA, wideA, o)) if (!seen.has(x) && meets(x, y)) { seen.add(x); g.o.push(x); } } } if (g.n.length) out.push(g); }
    return out;
  };
  const total = (l) => ({ area: l.reduce((s, x) => s + x.area, 0), box: l.reduce((b, s) => [0, 1, 2, 3, 4, 5].map((k) => (k < 3 ? Math.min(b[k], s.box[k]) : Math.max(b[k], s.box[k]))), [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]) });
  for (const { o, n } of joinUp(oldLeft(), newLeft(), (a, b) => a.type === b.type && (a.out === undefined || a.out * (dot(a.d, b.d) < 0 ? -1 : 1) === b.out) && surfaceGap(a, b) <= SAME && boxesMeet(a.box, b.box, 0.001))) {
    // Another CAD system, or a face cut in two, gives other corners along round edges, so the box and the area are only roughly equal then.
    const [x, y] = [total(o), total(n)]; const again = o.length !== n.length || o.some((a, i) => a.nv !== n[i].nv); const ends = (l) => { const e = l[0].d; const p = l.map((q) => (dot(q.d, e) > 0 ? [axisPoint(q, q.s0), axisPoint(q, q.s1)] : [axisPoint(q, q.s1), axisPoint(q, q.s0)]).map((w) => dot(w, o[0].d) * 1)); return [Math.min(...p.flat()), Math.max(...p.flat())]; };
    const rough = again ? Math.min(view, 0.006 * Math.max(...[0, 1, 2].map((k) => x.box[k + 3] - x.box[k]))) : OUTLINE; const long = o[0].s0 === undefined || (([a, b], [c, d]) => Math.max(Math.abs(a - c), Math.abs(b - d)) <= OUTLINE)(ends(o), ends(n));
    const state = long && boxGap(x.box, y.box) <= Math.max(OUTLINE, rough) && Math.abs(x.area - y.area) <= (again ? 0.01 : 2e-3) * x.area + 0.02 ? 'same' : 'outline';
    for (const a of o) { const mine = n.length > 1 ? n.filter((b) => boxesMeet(a.box, b.box, -Math.min(0.01, a.size / 100)) || o.length === 1) : n; put(a.id, (mine.length ? mine : n).map((b) => b.id), { state, recut: state === 'same' }); }
  }
  // Bodies of the new CAD without any face of the old part are not the part: a fixture, clamps, another component.
  const met = [...taken.values()].some((t) => t.from.length); // otherwise it is another part, not a fixture
  const bodies = pre.bodies.bodies.map((list, id) => {
    const from = list.flatMap((f) => taken.get(f)?.from || []); const known = from.filter((f) => !fix.has(f)).length; const wasFixture = from.length > 0 && !known; const box = total(list.map((f) => B.get(f)));
    return { id, faces: list, box: box.box, area: box.area, extra: !known, fixture: choice.part?.includes(id) ? false : choice.fixture?.includes(id) || wasFixture || (met && !known) };
  });
  const foreign = new Set(bodies.filter((b) => b.fixture).flatMap((b) => b.faces)); const oldFixture = (id) => fix.has(id);
  // 3. faces that changed size or place. Neighbours that are still there say most about which face became which.
  const toNew = (id) => olds.get(id)?.to || [];
  const pairCost = (a, b) => {
    if (a.type !== b.type || (a.inner !== undefined && a.inner !== b.inner)) return Infinity; let tilt = 0; if (a.d && a.type !== 'freeform') { const c = Math.min(1, Math.abs(dot(a.d, b.d))); tilt = Math.acos(c) * DEG; if (tilt > 25) return Infinity; if (a.type === 'plane' && a.out * (dot(a.d, b.d) < 0 ? -1 : 1) !== b.out) return Infinity; }
    const apart = len(sub(a.mid, b.mid)); const size = Math.max(a.size, b.size, 0.01); const mine = [...(pre.touchA.get(a.id) || [])].flatMap(toNew); const theirs = pre.bodies.touch.get(b.id) || new Set(); const both = new Set(mine.filter((x) => theirs.has(x))).size; const link = mine.length || theirs.size ? both / Math.max(new Set(mine).size, theirs.size, 1) : 0;
    const grow = Math.abs(Math.log((a.area + 0.01) / (b.area + 0.01))); const round = a.r !== undefined ? Math.abs(a.r - b.r) / Math.max(a.r, b.r) : 0; const across = a.d && a.type !== 'plane' ? len(cross(sub(b.mid, a.mid), a.d)) / size : 0;
    return (0.9 * apart) / (0.6 * size + 0.04 * diag) + 0.5 * grow + 2 * round + tilt / 15 + 0.4 * Math.min(1, across) + 0.8 * (1 - link) + (a.type === 'freeform' ? 0.2 : 0);
  };
  const [o3, n3] = [oldLeft().filter((a) => !oldFixture(a.id)), newLeft().filter((b) => !foreign.has(b.id))]; const pairs = []; const many = o3.length * n3.length > 3e6; const loose = new Grid(diag / 12); if (many) n3.forEach((b) => loose.put(b.mid, b));
  for (const a of o3) for (const b of many ? loose.near(a.mid) : n3) { const c = pairCost(a, b); if (c < 2.1) pairs.push({ a, b, c }); }
  pairs.sort((x, y) => x.c - y.c || x.a.id - y.a.id); const second = new Map(); for (const p of pairs) for (const k of [`a${p.a.id}`, `b${p.b.id}`]) { if (!second.has(k)) second.set(k, []); if (second.get(k).length < 3) second.get(k).push(p); }
  for (const p of pairs) {
    if (olds.has(p.a.id) || taken.has(p.b.id)) continue; const rival = [...second.get(`a${p.a.id}`), ...second.get(`b${p.b.id}`)].some((q) => q !== p && q.c < p.c + 0.25 && (q.a === p.a ? !taken.has(q.b.id) : !olds.has(q.a.id)));
    const { a, b } = p; const x = { state: 'changed', sure: !rival && p.c < 1.6 };
    if (a.type === 'plane') { const e = dot(a.d, b.d) < 0 ? -1 : 1; const d = b.d.map((v) => v * e); const q = add(a.mid, a.d, a.h - dot(a.mid, a.d)); const k = b.h * e - dot(q, d); x.by = d.map((v) => v * k); x.tilt = Math.acos(Math.min(1, dot(a.d, d))) * DEG; } else if (a.type === 'cylinder' || a.type === 'cone') {
      const m = axisPoint(a, (a.s0 + a.s1) / 2); const w = sub(b.o, m); x.by = sub(w, b.d.map((v) => v * dot(w, b.d))); x.tilt = Math.acos(Math.min(1, Math.abs(dot(a.d, b.d)))) * DEG;
    } else if (a.type === 'sphere') x.by = sub(b.c, a.c); else { x.dev = deviation(mesh, a, neu.mesh, [b.id]); x.faint = x.dev <= view; }
    put(a.id, [b.id], x);
  }
  for (const a of A.keys()) if (!olds.has(a)) olds.set(a, { state: 'removed', to: [], sure: true });
  const news = new Map(); for (const n of B.keys()) { const t = taken.get(n); news.set(n, { state: t ? t.state : foreign.has(n) ? 'fixture' : 'added', from: t?.from || [], fixture: foreign.has(n) }); }
  const out = { T, still: isStill(T), olds, news, bodies, moved: { mesh, faces }, shapes: { A, B } }; out.changes = describe(pre, out); out.counts = {}; for (const c of out.changes) out.counts[c.kind] = (out.counts[c.kind] || 0) + 1;
  const part = [...A.keys()].filter((id) => !fix.has(id)); const areaOf = (l) => l.reduce((s, id) => s + A.get(id).area, 0); out.alike = areaOf(part.filter((id) => ['same', 'outline'].includes(olds.get(id).state))) / (areaOf(part) || 1);
  return out;
}

// ---------------------------------------------------------------- the changes in words, one per hole, plane, slot and so on
const WHAT = { hole: 'Hole', boss: 'Boss', slot: 'Slot', cone: 'Cone', plane: 'Plane', sphere: 'Sphere', arc: 'Rounded edge' };
export const whatIs = (it) => `${WHAT[it.kind] || 'Curved face'}${it.dia ? ` Ø${num(it.dia)}` : ''}`;
function itemsOf(mesh, faces, only) {
  const ranges = new Map([...mesh.ranges].filter(([id]) => only.has(id))); if (!ranges.size) return []; const { items } = recognize({ ...mesh, ranges }, faces); const seen = new Set(items.flatMap((x) => x.faces));
  return [...items, ...[...ranges.keys()].filter((id) => !seen.has(id)).map((id) => ({ kind: 'curved', faces: [id] }))];
}
export function sizeChange(a, b) { // of two items or shapes with the same form
  const out = []; if (a.dia !== undefined && b.dia !== undefined && Math.abs(a.dia - b.dia) >= SAME) out.push(`Ø${num(a.dia)} is now Ø${num(b.dia)}`);
  const [w, v] = [a.geometry, b.geometry]; if (w?.kind === 'slot' && v?.kind === 'slot' && Math.abs(w.length - v.length) >= 0.01) out.push(`length ${num(w.length)} is now ${num(v.length)}`); return out;
}
function describe(pre, { olds, news, moved, bodies, shapes }) {
  const out = []; const { neu } = pre; const dirty = new Set([...olds].filter(([, x]) => x.state !== 'same').map(([id]) => id)); const partOld = itemsOf(moved.mesh, moved.faces, new Set([...moved.mesh.ranges.keys()].filter((id) => !pre.fix.has(id)))); const { A, B } = shapes;
  const done = new Set();
  for (const it of partOld) {
    const f = it.faces.filter((id) => dirty.has(id)); if (!f.length) continue; const st = f.map((id) => olds.get(id)); const to = [...new Set(it.faces.flatMap((id) => olds.get(id).to))]; const ch = st.filter((x) => x.state === 'changed'); const base = { old: it.faces, new: to, what: whatIs(it), sure: st.every((x) => x.sure) };
    if (st.every((x) => x.state === 'removed') && f.length === it.faces.length) { out.push({ ...base, kind: 'removed', text: 'Removed' }); continue; }
    if (!ch.length) { const lost = st.filter((x) => x.state === 'removed').length; if (lost) out.push({ ...base, kind: 'changed', text: `${lost} of its ${it.faces.length} faces are gone` }); else { const [x, y] = [A.get(f[0]), B.get(olds.get(f[0]).to[0])]; const more = x.s0 !== undefined && f.length === 1 && olds.get(f[0]).to.length === 1 && Math.abs(x.s1 - x.s0 - (y.s1 - y.s0)) > OUTLINE ? `Length ${num(x.s1 - x.s0)} is now ${num(y.s1 - y.s0)}` : 'Same surface, its edges changed'; out.push({ ...base, kind: 'outline', text: more }); } continue; }
    to.forEach((n) => done.add(n)); const now = itemsOf(neu.mesh, neu.faces, new Set(to)); const text = now.length === 1 ? sizeChange(it, now[0]) : []; const size = text.length > 0;
    const main = ch.reduce((m, x) => (len(x.by || [0, 0, 0]) > len(m.by || [0, 0, 0]) ? x : m)); const by = it.kind === 'slot' && now[0]?.geometry ? sub(now[0].geometry.p, it.geometry.p) : main.by; if (by && len(by) >= SAME) text.push(`Moved ${num(len(by))} mm (${vecText(by)})`); if (main.tilt > 0.005) text.push(`Tilted ${num(main.tilt)}°`);
    if (main.dev !== undefined) text.push(main.faint ? `Shape may have changed, by less than ${num(Math.max(main.dev, 0.01), 2)} mm` : `Shape changed by up to ${num(main.dev, 2)} mm`); if (!text.length) text.push('Its shape changed'); out.push({ ...base, kind: size || !by ? 'changed' : 'moved', text: text.join('. '), by: by || null });
  }
  const fresh = new Set([...news].filter(([, x]) => x.state === 'added').map(([id]) => id)); for (const it of itemsOf(neu.mesh, neu.faces, fresh)) out.push({ kind: 'added', old: [], new: it.faces, what: whatIs(it), text: 'New', sure: true });
  const gone = [...olds].filter(([id, x]) => pre.fix.has(id) && x.state === 'removed').map(([id]) => id); if (gone.length) out.push({ kind: 'removed', fixture: true, old: gone, new: [], what: 'Fixture', text: `${gone.length} faces of the old fixture are not in the new CAD`, sure: true });
  for (const b of bodies.filter((x) => x.fixture && x.faces.some((f) => !news.get(f).from.length))) { const s = [0, 1, 2].map((k) => num(b.box[k + 3] - b.box[k], 1)).join(' × '); out.push({ kind: 'fixture', body: b.id, old: [], new: b.faces, what: `Separate body, ${b.faces.length} face${b.faces.length > 1 ? 's' : ''}`, text: `${s} mm`, sure: true }); }
  const order = ['changed', 'moved', 'removed', 'added', 'outline', 'fixture']; const area = (c) => (c.old.length ? c.old.map((f) => A.get(f)?.area || 0) : c.new.map((f) => B.get(f)?.area || 0)).reduce((s, v) => s + v, 0);
  return out.map((c) => ({ ...c, area: area(c) })).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.area - a.area).map((c, i) => ({ ...c, id: i }));
}

// When the part looks alike in several positions, the one with the most unchanged area goes first.
export function rankPlaces(pre) {
  const top = pre.places[0].score; const ties = pre.places.filter((p) => p.score > top - 0.02); if (ties.length < 2 || isStill(pre.places[0].T)) return;
  const alike = new Map(ties.map((p) => [p, compare(pre, { place: pre.places.indexOf(p) }).alike])); const best = Math.max(...alike.values()); ties.sort((a, b) => (alike.get(b) > best - 0.005) - (alike.get(a) > best - 0.005)); pre.places = [...ties, ...pre.places.filter((p) => !ties.includes(p))];
}
export function placeText(T) {
  if (isStill(T)) return 'Same place as before'; const a = angleOfTurn(T); let turn = '';
  if (a > 1e-4) { const { r } = T; let ax = [r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]]; if (len(ax) < 1e-6) { const k = [0, 1, 2].reduce((m, i) => (r[i][i] > r[m][m] ? i : m), 0); ax = [0, 1, 2].map((i) => r[i][k] + (i === k ? 1 : 0)); } ax = unit(ax); const k = [0, 1, 2].find((i) => Math.abs(ax[i]) > 0.99999); turn = k === undefined ? `Turned ${num(a, 2)}°` : `Turned ${ax[k] < 0 && a < 179.999 ? '-' : ''}${num(a, 2)}° about ${'XYZ'[k]}`; }
  const by = len(T.t) > 0.0005 ? `${turn ? 'zero m' : 'M'}oved ${vecText(T.t)}` : ''; return [turn, by].filter(Boolean).join(', ');
}
