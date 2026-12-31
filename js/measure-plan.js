// Turns the project's features and characteristics into a CMM measuring plan: probing points and
// moves checked against the model, written as DMIS. No browser APIs, so Node can test it.
// Coordinates are the CAD model's. "dir" always points from the stylus tip back to the probe head.
import { parseToleranceStrict, toFloat } from './project-core.js';
import { CHARS, OPS, charName, checkCharacteristic, distanceBetween, featureById, importLinks, tryGeometry } from './project-model.js';
import { dirToFrame, inFrame, systemById, systemFeatures, systemFrame, systemOf, toFrame, usesSystem } from './project-model.js';
import { angleAt, loopsOf, pathLine, pathPoints } from './strategy.js';
import { sphereCentre } from './recognize.js';

export const DEFAULTS = {
  up: '+Z', tipDia: 3, shaftDia: 2, stylusLength: 50, headDia: 20, approach: 3, clearance: 20,
  planePoints: 8, circlePoints: 12, levels: 2, meshTol: 0.3,
};
const HEAD_LENGTH = 100;

// ---------------------------------------------------------------- vectors
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const neg = (a) => [-a[0], -a[1], -a[2]];
const dist = (a, b) => len(sub(a, b));
const perp = (n) => unit(cross(n, Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);

function pointTriangle(p, a, b, c) { // distance; Ericson, Real-Time Collision Detection 5.1.5
  const ab = sub(b, a); const ac = sub(c, a); const ap = sub(p, a);
  const d1 = dot(ab, ap); const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dist(p, a);
  const bp = sub(p, b); const d3 = dot(ab, bp); const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dist(p, b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return dist(p, add(a, ab, d1 / (d1 - d3)));
  const cp = sub(p, c); const d5 = dot(ab, cp); const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dist(p, c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return dist(p, add(a, ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return dist(p, add(b, sub(c, b), (d4 - d3) / (d4 - d3 + d5 - d6)));
  const k = 1 / (va + vb + vc);
  return dist(p, add(add(a, ab, vb * k), ac, vc * k));
}
function segmentSegment(p1, q1, p2, q2) {
  const d1 = sub(q1, p1); const d2 = sub(q2, p2); const r = sub(p1, p2);
  const a = dot(d1, d1); const e = dot(d2, d2); const f = dot(d2, r);
  let s = 0; let t = 0;
  if (a <= 1e-12 && e <= 1e-12) return len(r);
  if (a <= 1e-12) t = clamp01(f / e);
  else {
    const c = dot(d1, r);
    if (e <= 1e-12) s = clamp01(-c / a);
    else {
      const b = dot(d1, d2); const den = a * e - b * b;
      s = den > 1e-12 ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  return dist(add(p1, d1, s), add(p2, d2, t));
}
function crosses(p, q, a, b, c) {
  const n = cross(sub(b, a), sub(c, a));
  const dp = dot(n, sub(p, a)); const dq = dot(n, sub(q, a));
  if (dp * dq > 0 || dp === dq) return false;
  const x = add(p, sub(q, p), dp / (dp - dq));
  return dot(cross(sub(b, a), sub(x, a)), n) >= 0 && dot(cross(sub(c, b), sub(x, b)), n) >= 0 && dot(cross(sub(a, c), sub(x, c)), n) >= 0;
}
export function segmentTriangle(p, q, a, b, c) {
  if (crosses(p, q, a, b, c)) return 0;
  return Math.min(pointTriangle(p, a, b, c), pointTriangle(q, a, b, c),
    segmentSegment(p, q, a, b), segmentSegment(p, q, b, c), segmentSegment(p, q, c, a));
}

// ---------------------------------------------------------------- collision grid over the whole model
export class CollisionGrid {
  constructor(pos, idx) {
    this.pos = pos; this.idx = idx;
    const nt = idx.length / 3;
    this.min = [Infinity, Infinity, Infinity]; this.max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < idx.length; i++) {
      for (let k = 0; k < 3; k++) {
        const v = pos[idx[i] * 3 + k];
        if (v < this.min[k]) this.min[k] = v;
        if (v > this.max[k]) this.max[k] = v;
      }
    }
    const size = sub(this.max, this.min).map((v) => Math.max(v, 0.01));
    this.h = Math.max(Math.cbrt((size[0] * size[1] * size[2]) / Math.min(2e6, Math.max(nt, 64))), Math.max(...size) / 400);
    this.n = size.map((v) => Math.floor(v / this.h) + 1);
    const start = new Uint32Array(this.n[0] * this.n[1] * this.n[2] + 1);
    const visit = (fn) => {
      for (let t = 0; t < nt; t++) {
        const lo = [0, 0, 0]; const hi = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const a = pos[idx[t * 3] * 3 + k]; const b = pos[idx[t * 3 + 1] * 3 + k]; const c = pos[idx[t * 3 + 2] * 3 + k];
          lo[k] = this.cell(Math.min(a, b, c), k); hi[k] = this.cell(Math.max(a, b, c), k);
        }
        for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) fn((z * this.n[1] + y) * this.n[0] + x, t);
      }
    };
    visit((c) => { start[c + 1]++; });
    for (let i = 1; i < start.length; i++) start[i] += start[i - 1];
    const fill = start.slice();
    this.items = new Uint32Array(start[start.length - 1]);
    visit((c, t) => { this.items[fill[c]++] = t; });
    this.start = start;
  }

  cell(v, k) { return Math.max(0, Math.min(this.n[k] - 1, Math.floor((v - this.min[k]) / this.h))); }

  vertex(t, k) { const i = this.idx[t * 3 + k] * 3; return [this.pos[i], this.pos[i + 1], this.pos[i + 2]]; }

  // True when a ball of radius r moving from p to q comes closer than r to the model.
  hits(p, q, r) {
    const parts = Math.max(1, Math.ceil(dist(p, q) / (this.h * 3)));
    const step = sub(q, p);
    for (let i = 0; i < parts; i++) {
      const a = add(p, step, i / parts); const b = add(p, step, (i + 1) / parts);
      const lo = [0, 1, 2].map((k) => Math.min(a[k], b[k]) - r); const hi = [0, 1, 2].map((k) => Math.max(a[k], b[k]) + r);
      if ([0, 1, 2].some((k) => hi[k] < this.min[k] || lo[k] > this.max[k])) continue;
      const cl = lo.map((v, k) => this.cell(v, k)); const ch = hi.map((v, k) => this.cell(v, k));
      for (let z = cl[2]; z <= ch[2]; z++) for (let y = cl[1]; y <= ch[1]; y++) for (let x = cl[0]; x <= ch[0]; x++) {
        const c = (z * this.n[1] + y) * this.n[0] + x;
        for (let j = this.start[c]; j < this.start[c + 1]; j++) {
          const t = this.items[j];
          const [A, B, C] = [this.vertex(t, 0), this.vertex(t, 1), this.vertex(t, 2)];
          let out = false;
          for (let k = 0; k < 3 && !out; k++) out = Math.max(A[k], B[k], C[k]) < lo[k] || Math.min(A[k], B[k], C[k]) > hi[k];
          if (!out && segmentTriangle(a, b, A, B, C) < r) return true;
        }
      }
    }
    return false;
  }
}

// ---------------------------------------------------------------- surface patches
function patchOf(mesh, faceIds) {
  const seen = new Set(); const tris = []; const edges = new Map();
  const key = (p) => p.map((v) => Math.round(v * 500)).join(',');
  for (const f of faceIds) {
    const r = mesh.ranges.get(f);
    if (!r) continue;
    for (let t = r[0]; t < r[1]; t++) {
      const v = [0, 1, 2].map((k) => { const i = mesh.idx[t * 3 + k] * 3; return [mesh.pos[i], mesh.pos[i + 1], mesh.pos[i + 2]]; });
      const n = cross(sub(v[1], v[0]), sub(v[2], v[0]));
      const area = len(n) / 2;
      const ks = v.map(key);
      const id = [...ks].sort().join('|');
      if (area < 1e-9 || seen.has(id)) continue; // duplicated solids give the same triangle twice
      seen.add(id);
      tris.push({ v, n: unit(n), area });
      for (let e = 0; e < 3; e++) {
        const ek = [ks[e], ks[(e + 1) % 3]].sort().join('|');
        const old = edges.get(ek);
        if (old) old.count++; else edges.set(ek, { a: v[e], b: v[(e + 1) % 3], count: 1 });
      }
    }
  }
  return { tris, border: [...edges.values()].filter((e) => e.count === 1), area: tris.reduce((s, t) => s + t.area, 0) };
}
const borderDistance = (patch, p) => patch.border.reduce((m, e) => Math.min(m, segmentSegment(p, p, e.a, e.b)), Infinity);
const patchDistance = (patch, p) => patch.tris.reduce((m, t) => Math.min(m, pointTriangle(p, ...t.v)), Infinity);
function random(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }

function samplePatch(patch, count) {
  const rnd = random(20261); const cum = []; let sum = 0;
  for (const t of patch.tris) { sum += t.area; cum.push(sum); }
  const out = [];
  for (let i = 0; i < count && sum > 0; i++) {
    const target = ((i + rnd()) / count) * sum;
    let lo = 0; let hi = cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < target) lo = m + 1; else hi = m; }
    const t = patch.tris[lo]; let u = rnd(); let w = rnd();
    if (u + w > 1) { u = 1 - u; w = 1 - w; }
    out.push({ p: add(add(t.v[0], sub(t.v[1], t.v[0]), u), sub(t.v[2], t.v[0]), w), n: t.n });
  }
  return out;
}
// Picks well spread items, starting with the one farthest from the middle.
function spread(items, count) {
  if (items.length <= count) return [...items];
  const mid = items.reduce((s, c) => add(s, c.p, 1 / items.length), [0, 0, 0]);
  const first = items.reduce((b, c) => (dist(c.p, mid) > dist(b.p, mid) ? c : b));
  const out = [first]; const d = items.map((c) => dist(c.p, first.p));
  while (out.length < count) {
    const i = d.indexOf(Math.max(...d));
    out.push(items[i]);
    items.forEach((c, j) => { d[j] = Math.min(d[j], dist(c.p, items[i].p)); });
  }
  return out;
}
function nearestOrder(items) {
  const left = [...items]; const out = left.splice(0, 1);
  while (left.length) {
    const last = out[out.length - 1].p; let best = 0;
    left.forEach((c, i) => { if (dist(c.p, last) < dist(left[best].p, last)) best = i; });
    out.push(left.splice(best, 1)[0]);
  }
  return out;
}

// ---------------------------------------------------------------- features from picked faces
const isRound = (f) => f && (f.type === 'cylinder' || f.type === 'cone');

// Splits picked faces into physical features: each hole, plane or surface patch once.
export function splitFeatures(faceIds, faces) {
  const groups = [];
  for (const id of [...new Set(faceIds.map(Number))].sort((a, b) => a - b)) {
    const f = faces[id];
    if (!f) continue;
    if (isRound(f)) {
      const axis = [f.ax, f.ay, f.az]; const at = [f.x, f.y, f.z];
      const g = groups.find((o) => {
        if (o.type !== f.type || Math.abs(dot(o.axis, axis)) < 0.99999) return false;
        const w = sub(at, o.at);
        if (len(cross(w, o.axis)) > 0.02) return false;
        if (f.type === 'cylinder' ? Math.abs(o.dia - f.dia) > 0.002 : Math.abs(o.dia - f.dia) > 0.05) return false;
        const [s0, s1] = dot(o.axis, axis) > 0 ? [f.s0, f.s1] : [-f.s1, -f.s0];
        return s0 - o.s1 <= o.dia / 2 && o.s0 - s1 <= o.dia / 2;
      });
      if (g) {
        const [s0, s1] = dot(g.axis, axis) > 0 ? [f.s0, f.s1] : [-f.s1, -f.s0];
        g.faces.push(id); g.s0 = Math.min(g.s0, s0); g.s1 = Math.max(g.s1, s1);
      } else groups.push({ type: f.type, faces: [id], axis, at, dia: f.dia, s0: f.s0, s1: f.s1 });
    } else if (f.type === 'plane') {
      const n = [f.ax, f.ay, f.az]; const at = [f.x, f.y, f.z];
      const g = groups.find((o) => o.type === 'plane' && Math.abs(dot(o.axis, n)) > 0.99999 && Math.abs(dot(sub(at, o.at), o.axis)) < 0.005);
      if (g) g.faces.push(id); else groups.push({ type: 'plane', faces: [id], axis: n, at });
    } else if (f.type === 'sphere') groups.push({ type: 'sphere', faces: [id], dia: f.dia });
    else groups.push({ type: 'surface', faces: [id] });
  }
  return groups;
}

function shapeRound(g, patch) {
  // Radius along the axis comes from the mesh vertices, which lie on the true surface.
  const s0 = dot(g.at, g.axis); const pts = patch.tris.flatMap((t) => t.v);
  const rows = pts.map((p) => { const s = dot(p, g.axis); return [s, dist(p, add(g.at, g.axis, s - s0))]; });
  const n = rows.length; const ms = rows.reduce((a, r) => a + r[0], 0) / n; const mr = rows.reduce((a, r) => a + r[1], 0) / n;
  const sxx = rows.reduce((a, r) => a + (r[0] - ms) ** 2, 0); const sxy = rows.reduce((a, r) => a + (r[0] - ms) * (r[1] - mr), 0);
  const slope = g.type === 'cone' && sxx > 1e-9 ? sxy / sxx : 0;
  const radiusAt = g.type === 'cone' ? (s) => mr + slope * (s - ms) : () => g.dia / 2;
  const axisAt = (s) => add(g.at, g.axis, s - s0);
  let facing = 0;
  for (const t of patch.tris) {
    const c = t.v.reduce((a, p) => add(a, p, 1 / 3), [0, 0, 0]);
    facing += t.area * dot(t.n, unit(sub(c, axisAt(dot(c, g.axis)))));
  }
  return { slope, radiusAt, axisAt, inner: facing < 0, lo: rows.reduce((m, r) => Math.min(m, r[0]), Infinity), hi: rows.reduce((m, r) => Math.max(m, r[0]), -Infinity) };
}

// ---------------------------------------------------------------- plan
// Constructions that have a DMIS form. The others stay in the project but not in the program.
const IN_DMIS = new Set(['intersect', 'symmetry', 'project', 'fitline', 'fitcircle', 'fitplane', 'fitsphere', 'fitcylinder', 'fitcone', 'parallel', 'perpendicular', 'dropline', 'square', 'tangent', 'axis', 'center', 'coneat', 'conedistance', 'apex',
  'theoretical', 'theoline', 'theoplane', 'theocircle', 'theocylinder', 'theosphere']);
const AXES = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] };
const axisName = (d) => { const e = Object.entries(AXES).find(([, a]) => dot(a, d) > 0.9999); return e ? e[0] : null; };

export const baseKey = (g) => `${g.type}:${g.faces.join(',')}`;

export { pathLine, pathPoints };

// The surface behind a feature, for drawing paths on it.
export function featureShape(mesh, g) {
  const patch = patchOf(mesh, g.faces);
  return patch.tris.length ? { patch, round: isRound(g) ? shapeRound(g, patch) : null } : null;
}

// Nominal geometry of a feature picked on the CAD, for project-model.js.
// type: what to make of the faces. at: { s } circle height, { a, b } line ends, { p, n } point, { pts } curve.
export function measuredGeometry(mesh, g, type = g.type, at = null) {
  if (type === 'point') return { kind: 'point', p: at.p, d: at.n };
  if (type === 'curve') return { kind: 'curve', p: at.pts[0].p, pts: at.pts.map((q) => q.p), closed: Boolean(at.closed) };
  if (type === 'line') return { kind: 'line', p: add(at.a, sub(at.b, at.a), 0.5), d: unit(sub(at.b, at.a)), a: at.a, b: at.b, normal: at.n };
  const shape = featureShape(mesh, g); if (!shape) return null;
  const { patch, round } = shape;
  const center = patch.tris.reduce((s, t) => add(s, t.v.reduce((a, q) => add(a, q, 1 / 3), [0, 0, 0]), t.area / patch.area), [0, 0, 0]);
  const normal = () => unit(patch.tris.reduce((s, t) => add(s, t.n, t.area), [0, 0, 0]));
  if (g.type === 'plane') {
    const n = normal(); const c = add(center, n, dot(sub(g.at, center), n)); // on the exact plane
    return { kind: 'plane', p: c, d: n, size: 2 * patch.tris.reduce((m, t) => Math.max(m, ...t.v.map((q) => dist(q, c))), 0) };
  }
  if (g.type === 'sphere') { const p = sphereCentre(mesh, g.faces); return p && { kind: 'sphere', p, r: g.dia / 2, inner: patch.tris.reduce((s, t) => s + t.area * dot(t.n, unit(sub(t.v[0], p))), 0) < 0 }; }
  if (!round) return { kind: 'surface', p: center, d: patch.tris.length ? patch.tris[0].n : [0, 0, 1] };
  if (type === 'circle') return { kind: 'circle', p: round.axisAt(at.s), d: g.axis, r: round.radiusAt(at.s), inner: round.inner };
  const m = (round.lo + round.hi) / 2; const out = { kind: g.type, p: round.axisAt(m), d: g.axis, r: round.radiusAt(m), h0: round.lo - m, h1: round.hi - m, inner: round.inner };
  if (g.type === 'cylinder') return out;
  const d = round.slope > 0 ? g.axis : neg(g.axis); // from the tip into the cone
  return { ...out, d, h0: round.slope > 0 ? out.h0 : -out.h1, h1: round.slope > 0 ? out.h1 : -out.h0, apex: round.axisAt(m - round.radiusAt(m) / round.slope), angle: (2 * Math.atan(Math.abs(round.slope)) * 180) / Math.PI };
}
// How far around a round feature its faces go: { start, sweep } in degrees.
export function coverOf(g, { patch, round }) {
  const on = new Uint8Array(120); const rnd = samplePatch(patch, 2400); rnd.forEach((q) => { on[Math.floor(angleAt(q.p, g, round) / 3) % 120] = 1; }); const n = on.reduce((s, v) => s + v, 0); if (n > 112) return { start: 0, sweep: 360 };
  let best = { len: 0, end: 0 }; for (let i = 0, run = 0; i < 240; i++) { run = on[i % 120] ? 0 : run + 1; if (run > best.len && run < 120) best = { len: run, end: i }; } // the largest open part
  return { start: (((best.end + 1) % 120) * 3 + 6) % 360, sweep: Math.max(10, 360 - best.len * 3 - 12) };
}
// Paths to start from. They are ordinary paths, so everything about them can be changed.
export function suggestPaths(feature, g, shape, options = {}) {
  const o = { ...DEFAULTS, ...options }; const tip = o.tipDia / 2; const { patch, round } = shape; const more = { patch, geometry: feature.geometry };
  const good = (p) => pathPoints(p, g, round, more).filter((h) => patchDistance(patch, h.p) < 0.35 && borderDistance(patch, h.p) >= Math.min(tip, p.edge || 0) - 1e-6).length;
  if (round) {
    const span = round.hi - round.lo; const m = Math.min(tip + 1, span / 4); const cover = coverOf(g, shape); const levels = feature.type === 'circle' ? 1 : span < 4 * m && span < 3 ? 1 : o.levels;
    return Array.from({ length: levels }, (_, i) => ({ type: 'circle', s: feature.type === 'circle' ? feature.at.s : levels === 1 ? (round.lo + round.hi) / 2 : round.lo + m + ((span - 2 * m) * i) / (levels - 1), ...cover, count: o.circlePoints }));
  }
  if (g.type === 'plane' && feature.type !== 'line') {
    const rounds = loopsOf(patch).map((l) => { const pts = l.pts.slice(1); const c = pts.reduce((s, p) => add(s, p, 1 / pts.length), [0, 0, 0]); const d = pts.map((p) => dist(p, c)); const R = Math.max(...d); return { c, r: R, ok: pts.length > 7 && R - Math.min(...d) < 0.02 * R + 0.05 }; }).sort((a, b) => b.r - a.r);
    if (rounds[0]?.ok) { // a round face or a ring: one circle on it
      const [out, ...rest] = rounds; const hole = rest.find((x) => x.ok && dist(x.c, out.c) < 0.1 * out.r); const p = { type: 'ring', center: out.c, radius: Math.round((hole ? (out.r + hole.r) / 2 : out.r * 0.7) * 100) / 100, start: 0, sweep: 360, count: o.circlePoints }; if (good(p) >= 3) return [p];
    }
    const longest = patch.border.reduce((a, e) => (dist(e.a, e.b) > dist(a.a, a.b) ? e : a), patch.border[0]); const u0 = perp(g.axis); const v0 = cross(g.axis, u0); const e = sub(longest.b, longest.a); const turn = (((Math.atan2(dot(e, v0), dot(e, u0)) * 180) / Math.PI) % 180 + 180) % 180;
    const a = (turn * Math.PI) / 180; const x = add(u0.map((k) => k * Math.cos(a)), v0, Math.sin(a)); const y = cross(g.axis, x); const pts = patch.tris.flatMap((t) => t.v); const lim = (d) => pts.reduce(([l, h], p) => { const k = dot(p, d); return [Math.min(l, k), Math.max(h, k)]; }, [Infinity, -Infinity]);
    const [x0, x1] = lim(x); const [y0, y1] = lim(y); const m = tip + 1; const near = (k) => Math.max(0.5, Math.round(k * 100) / 100); const w = near(x1 - x0 - 2 * m); const h = near(y1 - y0 - 2 * m); const z = dot(g.at, g.axis); const center = add(add(x.map((k) => (k * (x0 + x1)) / 2), y, (y0 + y1) / 2), g.axis, z);
    for (let n = 2; n <= 24; n++) { const long = Math.max(2, Math.min(40, Math.round(n * Math.sqrt(Math.max(w, h) / Math.min(w, h))))); const p = { type: 'grid', center, turn: Math.round(turn * 1000) / 1000, w, h, nu: w >= h ? long : n, nv: w >= h ? n : long, edge: Math.round(Math.min(tip, Math.min(w, h) / 4) * 100) / 100 }; if (good(p) >= o.planePoints) { const off = pathPoints(p, g, round, more).filter((q) => patchDistance(patch, q.p) >= 0.35 || borderDistance(patch, q.p) < p.edge - 1e-6).map((q) => q.i); return [off.length ? { ...p, off } : p]; } }
    return [];
  }
  if (feature.type === 'sphere') { const s = feature.geometry; const mean = patch.tris.reduce((q, t) => add(q, t.v.reduce((b, p) => add(b, p, 1 / 3), [0, 0, 0]), t.area / patch.area), [0, 0, 0]); const out = sub(mean, s.p); const axis = len(out) > s.r * 0.05 ? unit(out) : [0, 0, 1]; return [{ type: 'latitude', axis, lat: 90, start: 0, sweep: 360, count: 1 }, { type: 'latitude', axis, lat: 45, start: 0, sweep: 360, count: 4 }, { type: 'latitude', axis, lat: 10, start: 45, sweep: 360, count: 4 }]; }
  if (feature.type === 'line') return [{ type: 'curve', pts: [feature.at.a, feature.at.b], closed: false, count: 3 }]; if (feature.type === 'slot') return [{ type: 'points', pts: slotPoints(feature.geometry) }]; if (feature.type === 'curve') return [{ type: 'points', pts: feature.at.pts }];
  if (feature.type === 'point') return []; return [{ type: 'points', pts: spread(samplePatch(patch, 300).filter((q) => borderDistance(patch, q.p) > 0.5), o.planePoints).map(({ p, n }) => ({ p, n })) }];
}
export const edgeDistance = (patch, p) => borderDistance(patch, p);

// What the machine would do on one feature: each point with its state, the moves, and why something is left out.
export async function planFeature({ mesh, faces, project, feature, options, grid }) {
  const part = { ...project, features: [feature], paths: project.paths.filter((p) => p.featureId === feature.id), characteristics: [], datums: {}, systems: [], system: null };
  const plan = await buildPlan({ mesh, faces, project: part, whole: project, options, grid }); const f = plan.all[0];
  return { hits: f?.fail ? [] : f.hits, dir: f?.dir, appr: f?.appr, lost: f?.lost || [], fail: f?.fail || (f ? null : 'its faces are not in this model'), path: plan.path, notes: plan.notes.filter((n) => n.level === 'warning' && !/of your path/.test(n.message)).map((n) => n.message) };
}
// The faces of a picked feature as one group for path and mesh work.
export function groupOf(feature, faces) {
  if (feature.type === 'slot') return { type: 'surface', faces: feature.faces };
  const gs = splitFeatures(feature.faces, faces);
  return gs.length > 1 && gs.every((g) => g.type === gs[0].type && g.type === 'surface') ? { type: 'surface', faces: feature.faces } : gs[0];
}

// Adds the balloon links of an older project as features and characteristics. Returns how many were added.
export function importOld(project, links, datums, mesh, faces) {
  return importLinks(project, links, datums, (ids) => splitFeatures(ids, faces), (g, circle) => {
    if (g.type === 'cone' && circle) { // a diameter or position on a cone belongs to one height
      const s = featureShape(mesh, g)?.round; if (!s) return null;
      const want = circle.target ? s.lo + (circle.target / 2 - s.radiusAt(s.lo)) / (s.slope || 1e-9) : (s.lo + s.hi) / 2;
      const at = { s: Math.max(s.lo, Math.min(s.hi, want)) }; return { faces: g.faces, type: 'circle', at, geometry: measuredGeometry(mesh, g, 'circle', at) };
    }
    const geometry = measuredGeometry(mesh, g); return geometry && { faces: g.faces, type: g.type, geometry };
  });
}

// Ten points around a slot at mid height: two on each side, three on each round end.
export function slotPoints(g) {
  const v = cross(g.d, g.u); const R = g.width / 2; const half = (g.length - g.width) / 2; const out = [];
  const put = (k, x, y) => { const n = add(g.u.map((e) => -e * x), v, -y); out.push({ p: add(add(g.p, g.u, k * half), n, -R), n }); };
  for (const k of [1, -1]) { for (const a of [-60, 0, 60]) { const t = (a * Math.PI) / 180; put(k, k * Math.cos(t), k * Math.sin(t)); } for (const h of [0.6, -0.6]) { const y = k; const n = v.map((e) => -e * y); out.push({ p: add(add(g.p, g.u, -k * h * half * (k > 0 ? -1 : 1) * k), n, -R), n }); } }
  return out;
}

export async function buildPlan({ mesh, faces, project, options = {}, onProgress = () => {}, grid: ready = null, whole = project }) { // whole: the full project when only a part of it is planned
  const o = { ...DEFAULTS, ...options };
  const r = o.tipDia / 2; const slack = o.meshTol + 0.05;
  const shaftR = Math.max(0.2, o.shaftDia / 2 - Math.max(0, slack - (r - o.shaftDia / 2)));
  const up = AXES[o.up];
  if (!up) throw new Error('Choose which model axis points up on the machine');
  if (!(o.tipDia > 0 && o.shaftDia > 0 && o.stylusLength > o.tipDia && o.approach > 0 && o.clearance > 0)) throw new Error('Check the stylus and clearance values');
  if (o.shaftDia >= o.tipDia) throw new Error('The stylus shaft must be thinner than the tip');
  if (o.planePoints < 3 || o.circlePoints < 3 || o.levels < 2) throw new Error('Use at least 3 points and 2 levels');
  const notes = [];
  const note = (level, who, message) => notes.push({ level, who, message });
  await onProgress(5, 'Preparing collision check...');
  const grid = ready || new CollisionGrid(mesh.pos, mesh.idx);
  const box = { min: grid.min.map((v) => v - o.clearance), max: grid.max.map((v) => v + o.clearance) };

  // --- what to measure: every feature picked on the CAD, with its own paths
  const datumsOf = (id) => Object.keys(project.datums).filter((l) => project.datums[l].featureId === id).sort();
  const features = [];
  for (const src of project.features.filter((f) => !f.op)) {
    const group = groupOf(src, faces);
    if (!group) { note('error', src.name, 'its faces are not in this model'); continue; }
    const own = project.paths.filter((p) => p.featureId === src.id && (!p.pts || p.pts.length));
    const f = { id: src.id, src, name: src.name, group, type: src.type, own, lost: [], probe: src.probe || {}, datums: datumsOf(src.id), geometry: src.geometry, asCircle: src.type === 'circle' };
    const circular = whole.characteristics.some((c) => c.features.includes(src.id) && ['flatness', 'circularity', 'cylindricity', 'surface_profile'].includes(c.kind));
    if (circular) f.points = 8;
    if (src.type === 'sphere') f.points = 9;
    if (src.type === 'circle') { f.own = own.filter((p) => p.type === 'points' || (p.type === 'circle' && Math.abs(p.s - src.at.s) < 1e-6)); f.at = src.at.s; }
    if (o.explicit && !own.length && !['point', 'curve'].includes(src.type)) { f.noPath = true; f.fail = 'it has no measuring path yet'; }
    if (src.type === 'line' && !own.length) f.own = [{ type: 'curve', pts: [src.at.a, src.at.b], count: 3 }];
    if (src.type === 'point') f.own = [{ type: 'points', pts: [{ p: src.at.p, n: src.at.n }] }];
    if (src.type === 'slot' && !own.length) f.own = [{ type: 'points', pts: slotPoints(src.geometry) }];
    if (src.type === 'curve' && !own.length) f.own = [{ type: 'points', pts: src.at.pts }];
    features.push(f);
  }
  if (!features.length) throw new Error('Make a feature first. Click a face in the Features tab');

  // --- probing points
  const stars = [up, ...Object.values(AXES).filter((a) => Math.abs(dot(a, up)) < 0.5)];
  const dirsFor = (natural) => {
    const out = [...stars];
    for (const n of natural) if (!out.some((d) => dot(d, n) > 0.9986)) out.push(n);
    return out;
  };
  const exitOf = (p, d) => {
    let t = Infinity;
    for (let k = 0; k < 3; k++) if (Math.abs(d[k]) > 1e-9) t = Math.min(t, ((d[k] > 0 ? box.max[k] : box.min[k]) - p[k]) / d[k]);
    return add(p, d, Math.max(0, t));
  };
  const stylusClear = (c, d) => !grid.hits(add(c, d, r), add(c, d, o.stylusLength), shaftR)
    && !grid.hits(add(c, d, o.stylusLength + o.headDia / 2), add(c, d, o.stylusLength + HEAD_LENGTH), o.headDia / 2);
  const hitClear = (h, d, appr) => {
    const contact = add(h.p, h.n, r + slack); const start = add(h.p, h.n, r + appr);
    return dot(h.n, d) > -0.05 && !grid.hits(contact, start, r) && !grid.hits(start, exitOf(start, d), r)
      && stylusClear(contact, d) && stylusClear(start, d);
  };

  const candidates = (f) => {
    const { group: g, patch } = f;
    const margins = [r + 1, r, r / 2, 0.3];
    if (!isRound(g)) {
      const all = samplePatch(patch, 300).map((c) => ({ ...c, edge: borderDistance(patch, c.p) }));
      const need = g.type === 'plane' ? f.points || o.planePoints : f.points || o.planePoints;
      const m = margins.find((x) => all.filter((c) => c.edge >= x).length >= need * 3) ?? 0.3;
      f.appr = o.approach;
      return spread(all.filter((c) => c.edge >= m), 60);
    }
    const s = f.round; const span = s.hi - s.lo;
    const smallest = Math.min(s.radiusAt(s.lo), s.radiusAt(s.hi));
    if (s.inner && smallest < r + slack + 0.3) { f.fail = `the Ø${o.tipDia} tip is too large for this Ø${(smallest * 2).toFixed(2)} hole`; return []; }
    f.appr = s.inner ? Math.min(o.approach, Math.max(slack, (smallest - r) * 0.7)) : o.approach;
    const m = margins.find((x) => span > 2 * x + 0.5) ?? Math.min(0.3, span / 4);
    let levels;
    if (f.asCircle) levels = [f.at];
    else if (span - 2 * m < Math.max(2, o.tipDia / 2)) levels = [(s.lo + s.hi) / 2];
    else levels = Array.from({ length: 9 }, (_, i) => s.lo + m + ((span - 2 * m) * i) / 8);
    const u = perp(g.axis); const v = cross(g.axis, u); const out = [];
    levels.forEach((lv, li) => {
      const R = s.radiusAt(lv);
      for (let i = 0; i < 24; i++) {
        const a = (i * Math.PI) / 12; const rad = add(u.map((x) => x * Math.cos(a)), v, Math.sin(a));
        const p = add(s.axisAt(lv), rad, R);
        if (patchDistance(patch, p) > Math.max(slack, R * 0.02) || borderDistance(patch, p) < Math.min(m, r) * 0.9) continue;
        const grad = unit(add(rad, g.axis, -s.slope));
        out.push({ p, n: s.inner ? neg(grad) : grad, li, a, s: lv });
      }
    });
    return out;
  };

  const ownHits = (f) => {
    const g = f.group; const out = []; const count = { off: 0, edge: 0 }; const more = { patch: f.patch, geometry: f.geometry };
    const only = { circle: Boolean(f.round), helix: Boolean(f.round), genline: Boolean(f.round), latitude: g.type === 'sphere', ring: g.type === 'plane', curve: g.type === 'plane', grid: g.type === 'plane', edge: g.type === 'plane' };
    f.own.forEach((path, li) => {
      if (only[path.type] === false) return;
      for (const h of pathPoints(path, g, f.round, more)) {
        const lose = (why) => { f.lost.push({ path: path.id, i: h.i, why }); if (why in count) count[why]++; };
        if (path.off?.includes(h.i)) { lose('skip'); continue; }
        if (patchDistance(f.patch, h.p) > Math.max(slack, f.round ? f.round.radiusAt(dot(h.p, g.axis)) * 0.02 : f.type === 'sphere' ? f.geometry.r * 0.02 : 0)) { lose('off'); continue; }
        if (path.edge > 0 && borderDistance(f.patch, h.p) < path.edge - 1e-6) { lose('edge'); continue; }
        if (f.normal) h.n = f.normal;
        if (f.round) { const s = dot(h.p, g.axis); h.a = angleAt(h.p, g, f.round) * Math.PI / 180; h.s = path.type === 'circle' ? path.s : s; }
        out.push({ ...h, li, path: path.id });
      }
    });
    if (count.off) note('warning', f.name, `${count.off} point(s) of your path fall off the surface (a gap or an edge) and are left out`);
    if (f.round) {
      const smallest = Math.min(...out.map((h) => f.round.radiusAt(h.s)), Infinity);
      if (f.round.inner && smallest < r + slack + 0.3) f.fail = `the Ø${o.tipDia} tip is too large for this Ø${(smallest * 2).toFixed(2)} hole`;
      f.appr = f.round.inner ? Math.min(o.approach, Math.max(slack, (smallest - r) * 0.7)) : o.approach;
    } else f.appr = f.type === 'slot' ? Math.min(o.approach, Math.max(slack, (f.geometry.width / 2 - r) * 0.7)) : o.approach;
    if (f.probe.approach > 0) f.appr = f.round?.inner || f.type === 'slot' ? Math.min(f.appr, f.probe.approach) : f.probe.approach;
    if (f.type === 'slot' && f.geometry.width / 2 < r + slack + 0.3) f.fail = `the Ø${o.tipDia} tip is too large for this ${f.geometry.width.toFixed(2)} wide slot`;
    return out;
  };

  const choose = (f, pool) => {
    if (f.own.length) return pool;
    if (!f.round) return spread(pool, f.points || o.planePoints);
    const byLevel = new Map();
    pool.forEach((c) => { if (!byLevel.has(c.li)) byLevel.set(c.li, []); byLevel.get(c.li).push(c); });
    const most = Math.max(0, ...[...byLevel.values()].map((v) => v.length));
    const good = [...byLevel.entries()].filter(([, v]) => v.length >= Math.max(3, most * 0.75)).sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    if (!good.length) return [];
    const count = Math.min(good.length, f.asCircle ? 1 : o.levels);
    const used = count === 1 ? [good[Math.floor(good.length / 2)]] : Array.from({ length: count }, (_, i) => good[Math.round((i * (good.length - 1)) / (count - 1))]);
    const per = Math.max(o.circlePoints, f.points || 0);
    return used.flatMap((lv) => {
      for (let i = 0; 24 % per === 0 && i < 24 / per; i++) { // evenly spaced where the surface allows
        const even = lv.filter((c) => Math.round((c.a * 12) / Math.PI) % (24 / per) === i);
        if (even.length === per) return even;
      }
      return spread(lv, per).sort((a, b) => a.a - b.a);
    });
  };
  const enough = (f, hits) => {
    if (['point', 'curve', 'surface'].includes(f.type)) return hits.length > 0;
    if (f.type === 'line') return hits.length > 1 && dist(hits[0].p, hits[hits.length - 1].p) > 1;
    if (f.type === 'sphere') { // four points or more, not all on one circle
      if (hits.length < 4 || collinear(hits)) return false; const [a] = hits; const b = hits.reduce((m, h) => (dist(h.p, a.p) > dist(m.p, a.p) ? h : m)); const across = (h) => cross(sub(b.p, a.p), sub(h.p, a.p)); const c = hits.reduce((m, h) => (len(across(h)) > len(across(m)) ? h : m)); const n = unit(across(c));
      return hits.some((h) => Math.abs(dot(sub(h.p, a.p), n)) > f.geometry.r * 0.05);
    }
    if (f.type === 'slot') return hits.length >= 6;
    if (hits.length < 3) return false;
    if (!f.round) return !f.own.length || !collinear(hits);
    if (f.own.length && new Set(hits.map((h) => Math.round((h.a * 90) / Math.PI))).size < 3) return false; // one line along it cannot give a circle
    const gap = (list) => { const a = list.map((h) => h.a).sort((x, y) => x - y); return Math.max(...a.map((x, i) => (i ? x - a[i - 1] : x + 2 * Math.PI - a[a.length - 1]))); };
    const rings = !f.own.length || f.own.every((p) => p.type === 'circle'); // other paths cover the circle together
    f.gap = ((rings ? Math.max(...[...new Set(hits.map((h) => h.li))].map((l) => gap(hits.filter((h) => h.li === l)))) : gap(hits)) * 180) / Math.PI;
    return true;
  };

  for (const [i, f] of features.entries()) {
    if (i % 3 === 0) await onProgress(10 + Math.round((70 * i) / features.length), `Placing points on feature ${i + 1} of ${features.length}...`);
    if (f.noPath) continue; const g = f.group;
    f.patch = patchOf(mesh, g.faces);
    if (!f.patch.tris.length) { f.fail = 'its faces have no mesh'; continue; }
    if (isRound(g)) f.round = shapeRound(g, f.patch);
    if (g.type === 'plane') f.normal = unit(f.patch.tris.reduce((s, t) => add(s, t.n, t.area), [0, 0, 0]));
    const pool = f.own.length ? ownHits(f) : candidates(f);
    if (f.normal) pool.forEach((h) => { h.n = f.normal; });
    if (f.fail) continue;
    const natural = f.type === 'slot' ? [f.geometry.d, neg(f.geometry.d)] : f.round ? [g.axis, neg(g.axis)] : f.normal ? [f.normal] : [];
    let best = null;
    const asked = f.probe.dir && (AXES[f.probe.dir] || (natural.length ? (f.probe.dir === '-along' ? neg(natural[0]) : natural[0]) : null)); // the stylus direction the user chose
    for (const d of asked ? [asked] : dirsFor(natural.filter((n) => dot(n, up) > -0.02))) {
      const hits = choose(f, pool.filter((h) => hitClear(h, d, f.appr)));
      if (!enough(f, hits)) continue;
      const along = f.round && s0Dir(g.axis, d) > 0.99 ? 2 : 0;
      const score = hits.length + along + (dot(d, up) > 0.99 ? 0.5 : 0) - (f.round ? f.gap / 90 : 0);
      if (!best || score > best.score + 1e-9) best = { d, hits, score, gap: f.gap };
    }
    if (!best) {
      if (f.own.length) { const seen = new Set(pool.filter((h) => hitClear(h, asked || up, f.appr))); pool.forEach((h) => { if (!seen.has(h)) f.lost.push({ path: h.path, i: h.i, why: 'blocked' }); }); }
      const other = asked ? null : [neg(up), ...natural].filter((d) => dot(d, up) <= -0.02).find((d) => enough(f, choose(f, pool.filter((h) => hitClear(h, d, f.appr)))));
      f.fail = other ? `it can only be reached from ${axisName(other) || 'below'}, so it needs another part setup`
        : f.own.length && !['point', 'curve', 'surface', 'line', 'slot'].includes(f.type) && (pool.length < 3 || (!f.round && collinear(pool))) ? 'your path needs at least 3 points that are not in one line'
          : f.round && f.own.length && new Set(pool.map((h) => Math.round((h.a * 90) / Math.PI))).size < 3 ? 'your lines are all on one or two sides of it. Add a circle, or a third line'
         
          : !pool.length || (pool.length < 3 && !f.own.length) ? 'its faces are too small for this stylus tip' : 'no collision-free access was found with this stylus';
      continue;
    }
    f.dir = best.d; f.gap = best.gap; f.hits = best.hits;
    if (f.own.length) { const kept = new Set(best.hits); pool.forEach((h) => { if (!kept.has(h)) f.lost.push({ path: h.path, i: h.i, why: 'blocked' }); }); }
    if (f.own.length && best.hits.length < pool.length) note('warning', f.name, `${pool.length - best.hits.length} point(s) of your path cannot be reached without a collision and are left out`);
    finishFeature(f);
    if (f.normal && dot(f.normal, up) < -0.5) note('warning', f.name, 'this feature is touched from below, so the part needs free space underneath');
  }

  function finishFeature(f) {
    const g = f.group; const n = f.hits.length;
    f.center = f.hits.reduce((s, h) => add(s, h.p, 1 / n), [0, 0, 0]);
    if (f.type === 'line') { f.kind = 'line'; f.axis = f.geometry.d; f.center = f.geometry.p; } else if (['point', 'curve', 'surface'].includes(f.type)) f.kind = f.type === 'point' ? 'point' : 'points';
    else if (f.type === 'slot') { f.kind = 'slot'; f.center = f.geometry.p; f.axis = dot(f.geometry.d, f.dir) < 0 ? neg(f.geometry.d) : f.geometry.d; f.inner = true; } else if (f.type === 'sphere') { f.kind = 'sphere'; f.center = f.geometry.p; f.dia = f.geometry.r * 2; f.inner = f.geometry.inner; } else if (f.normal) { f.kind = 'plane'; f.axis = f.normal; } else if (f.round) {
      const lv = [...new Set(f.hits.map((h) => Number(h.s.toFixed(4))))];
      f.kind = lv.length > 1 && !f.asCircle ? g.type : 'circle';
      if (f.kind === 'circle' && !f.asCircle) note('warning', f.name, `it is measured at one height, so the program treats it as a circle. Add a second circle to measure the ${g.type}`);
      f.axis = dot(g.axis, f.dir) < 0 ? neg(g.axis) : g.axis;
      const mid = lv.reduce((a, b) => a + b, 0) / lv.length;
      f.center = f.round.axisAt(mid); f.cadDia = 2 * f.round.radiusAt(mid); f.dia = f.cadDia; f.inner = f.round.inner;
      if (f.gap > 190) note('warning', f.name, `only ${Math.round(360 - f.gap)}° of the circle can be probed, so the diameter will be less reliable`);
      if (f.own.length && f.own.every((p) => p.type === 'circle') && lv.length > 1 && Math.max(...lv) - Math.min(...lv) < Math.min((f.round.hi - f.round.lo) / 3, f.cadDia / 4)) note('warning', f.name, 'your circles are close together, so the axis direction will be uncertain. Move them farther apart if you can');
      if (f.kind === 'cone') { // DMIS wants the vertex, the axis from the vertex into the cone, and the full angle
        const { slope } = f.round;
        f.center = f.round.axisAt(mid - f.round.radiusAt(mid) / slope); f.axis = slope > 0 ? g.axis : neg(g.axis);
        f.angle = (2 * Math.atan(Math.abs(slope)) * 180) / Math.PI; f.dia = undefined;
      }
    }
    if (f.type === 'slot' && !project.paths.some((p) => p.featureId === f.id)) { const v = cross(f.geometry.d, f.geometry.u); const at = (h) => Math.atan2(dot(sub(h.p, f.center), v), dot(sub(h.p, f.center), f.geometry.u)); f.hits.sort((a, b) => at(a) - at(b)); }
    if (!f.round && !f.own.length) f.hits = nearestOrder(f.hits);
  }

  for (const f of features) {
    if (!f.fail || f.noPath) continue;
    note('error', f.name, `left out because ${f.fail}`);
  }

  const fitted = features.filter((f) => !f.fail && f.src.fit); if (fitted.length) note('warning', null, `the evaluation method of ${fitted.length} feature(s) is written as GEOALG lines. Check after the import that your CMM software took them over${fitted.some((f) => f.src.fit === 'mz') ? ', minimum zone first' : ''}`);
  const bare = features.filter((f) => f.noPath);
  if (bare.length) note('warning', null, `${bare.length} feature(s) have no measuring path and are not measured: ${bare.slice(0, 8).map((f) => f.name).join(', ')}${bare.length > 8 ? ' and more' : ''}`);

  // --- constructed features and characteristics
  const done = (f) => f && !f.fail;
  const byId = new Map(features.map((f) => [f.id, f])); const built = [];
  const entity = (id) => { // the measured or constructed feature, or null when it cannot be had
    if (byId.has(id)) return done(byId.get(id)) ? byId.get(id) : null;
    const src = featureById(project, id); if (!src?.op) return null;
    const { geometry: g, error } = tryGeometry(project, id); const from = error ? [] : src.from.map(entity);
    let f = null; const why = error || (IN_DMIS.has(src.op) ? null : `"${OPS[src.op].label}" cannot be written in DMIS, so make this one in the CMM software`) || (from.some((x) => !x) ? 'one of its features is not measured' : from.some((x) => x.kind === 'points') ? 'a curve or free-form surface cannot be used in the program for this' : null);
    if (why) note('error', src.name, `left out because ${why}`);
    else { f = { id, src, name: src.name, op: src.op, params: src.params, from, kind: g.kind, geometry: g, center: g.p, axis: g.d, dia: g.r === undefined ? undefined : 2 * g.r, angle: g.angle, inner: g.inner, datums: datumsOf(id), hits: [] }; built.push(f); }
    byId.set(id, f || { fail: why }); return f;
  };
  project.features.filter((f) => f.op).forEach((f) => entity(f.id));
  if (built.length) note('warning', null, `${built.length} constructed feature(s) are written as DMIS CONST lines. Check them first after the import, because CMM software differs most there`);
  built.filter((f) => ['axis', 'center', 'tangent'].includes(f.op)).forEach((f) => note('warning', f.name, `"${OPS[f.op].label}" has no single standard form in DMIS, so your CMM software may ask you to make this one again`));
  const systems = []; // what the program has to set up, the base one first
  const useSystem = (sys, who) => {
    const old = systems.find((x) => x.id === sys.id); if (old) return old.fail ? null : old;
    const out = { id: sys.id, name: sys.name, sys, base: sys.id === project.system }; systems.push(out);
    try { out.frame = systemFrame(project, sys); out.before = systemFrame(project, { ...sys, rotate: [], shift: [0, 0, 0] }); out.features = sys.spatial?.featureId ? systemFeatures(sys).map(entity) : []; if (out.features.some((f) => !f)) throw new Error('one of its features is not measured'); if (out.features.some((f) => f.kind === 'points')) throw new Error('a curve or free-form surface cannot carry it'); } catch (e) { out.fail = e.message; note('error', who || `Coordinate system ${sys.name}`, `the coordinate system ${sys.name} is not in the program: ${e.message}`); return null; }
    if (!sys.spatial?.featureId) note('warning', `Coordinate system ${sys.name}`, 'it has no datum features, so its place depends fully on the first alignment on the machine');
    else if (!sys.planar?.featureId) note('warning', `Coordinate system ${sys.name}`, 'it has no feature for the second direction, so the part must be turned the right way by your first alignment'); return out;
  };
  const baseSys = systemById(project, project.system); const base = baseSys ? useSystem(baseSys) : null;
  if (baseSys && !base) throw new Error(`The coordinate system ${baseSys.name} cannot be used: ${systems[0].fail}`);
  const typed = project.characteristics.map((c) => (c.name ? charLabelOf(c.name).toUpperCase() : ''));
  const twice = project.characteristics.filter((c, i) => c.name && typed.indexOf(typed[i]) !== i).map((c) => c.name);
  [...new Set(twice)].slice(0, 20).forEach((n) => note('warning', n, 'is used by more than one characteristic, so the later ones get a number at the end in the program'));
  project.characteristics.filter((c) => c.name && charLabelOf(c.name) !== c.name).slice(0, 20).forEach((c) => note('warning', c.name, `is written as ${charLabelOf(c.name)} in the program, because spaces and special signs can break a DMIS name`));
  const chars = []; const calcs = []; const x4 = (v) => num(v, 4);
  const datumOf = new Map(Object.entries(project.datums).map(([l, d]) => [l, entity(d.featureId)]));
  const datName = datumNames(Object.keys(project.datums)); const long = Object.keys(project.datums).filter((l) => l.length > 1);
  if (long.length) note('warning', null, `datum ${long.join(', ')} has a label of more than one letter. Check after the import that your CMM software took it`);
  for (const c of project.characteristics) {
    const who = charName(c); const bad = checkCharacteristic(project, c);
    const stop = bad.filter((m) => !m.startsWith('the CAD value')); if (stop.length) { note('error', who, `left out: ${stop.join(', ')}`); continue; }
    bad.forEach((m) => note('warning', who, m));
    if (c.kind === 'formula') { calcs.push(c); note('warning', who, `is a calculated value (${c.expr}). DMIS cannot carry it, so type the formula in the CMM software. It is in the CSV file`); continue; }
    const [from, to] = [c.features, CHARS[c.kind].two ? c.features2 : []].map((l) => l.map(entity));
    if ([...from, ...to].some((f) => !f)) { note('error', who, 'left out because one of its features is not measured'); continue; }
    const mySys = usesSystem(c) ? systemOf(project, c) : null; const own = mySys ? useSystem(mySys, who) : null; if (mySys && !own) continue; if (usesSystem(c) && !mySys && base) { note('error', who, `left out because it is in the CAD system while the program runs in ${base.name}. Make a coordinate system for it`); continue; }
    const fr = own?.frame || null; const push = (fs, body, extra = {}) => chars.push({ system: own && !own.base ? own : null, id: chars.length, src: c, who, balloon: c.balloon, code: CHARS[c.kind].code, kind: c.kind, features: fs, body, ...extra });
    if (CHARS[c.kind].gdt) { gdtChars(c, who, from, push); continue; }
    const nom = toFloat(c.nominal); const tol = parseToleranceStrict(c.tolerance); const lim = { nominal: nom, lower: -tol[0], upper: tol[1] };
    const shifted = (cad) => `${x4(nom - cad - tol[0])},${x4(nom - cad + tol[1])}`; // limits around the feature nominal
    for (const f of from) {
      const g = f.geometry;
      if (['diameter', 'radius'].includes(c.kind)) {
        if (!f.dia) { note('error', who, `${f.name} has no diameter`); continue; }
        push([f], c.kind === 'radius' ? `TOL/RAD,${shifted(f.dia / 2)}` : `TOL/DIAM,${shifted(f.dia)}`, lim);
      } else if (c.kind === 'width') push([f], `TOL/WIDTH,SHORT,${shifted(g.width)}`, lim);
      else if (c.kind === 'length') { if (f.kind === 'slot') push([f], `TOL/WIDTH,LONG,${shifted(g.length)}`, lim); else note('error', who, 'left out because DMIS has no plain line length. Use the distance between its end points'); }
      else if (c.kind === 'coneangle') push([f], `TOL/ANGL,${shifted(g.angle)}`, lim);
      else if (['x', 'y', 'z'].includes(c.kind)) push([f], `TOL/CORTOL,${c.kind.toUpperCase()}AXIS,${shifted(toFrame(fr, f.center || g.p)['xyz'.indexOf(c.kind)])}`, lim);
      else {
        const q = to[0];
        if (c.kind === 'angle') { push([f, q], `TOL/ANGLB,${x4(nom)},${x4(-tol[0])},${x4(tol[1])}`, lim); continue; }
        const d = distanceBetween(inFrame(fr, g), inFrame(fr, q.geometry), c.axis);
        if (!d.axis && !d.straight) { note('error', who, 'left out because this distance is neither along an axis of the coordinate system nor point to point. Construct a projected point first'); continue; }
        push([f, q], `TOL/DISTB,NOMINL,${x4(nom)},${x4(-tol[0])},${x4(tol[1])},${d.axis ? `${d.axis}AXIS` : 'PT2PT'}`, lim);
      }
    }
  }

  function gdtChars(c, who, from, push) {
    const g = c.gdt; const { kind } = c; const value = toFloat(g.value); const refs = g.refs.filter(Boolean);
    const missing = refs.filter((l) => !datumOf.get(l)); if (missing.length) { note('error', who, `left out because datum ${missing.join(', ')} is not measured`); return; }
    const mat = { M: 'MMC', L: 'LMC' }[g.mod] || 'RFS'; const v = x4(value); const dat = refs.map((l) => `,DAT(${datName.get(l)})`).join('');
    if (['F', 'T'].includes(g.mod)) note('warning', who, `the (${g.mod}) modifier is not written`);
    const both = `${x4(-value / 2)},${x4(value / 2)}`;
    for (const f of from) {
      const flat = f.kind === 'points'; let body;
      if (kind === 'position') {
        if (!g.dia) { note('error', who, 'left out because only a Ø zone can be written. Tick "Ø zone", or use X, Y or Z position'); return; }
        body = `TOL/POS,${['point', 'sphere'].includes(f.kind) ? '3D' : '2D'},${v},${mat}${dat}`;
      } else if (kind === 'angularity') {
        const a = datumOf.get(refs[0])?.geometry; if (!a?.d) { note('error', who, 'left out because its first datum has no direction'); return; }
        body = `TOL/ANGLR,${x4((Math.acos(Math.min(1, Math.abs(dot(a.d, f.geometry.d)))) * 180) / Math.PI)},${v},${mat}${dat}`;
      } else if (kind === 'surface_profile') body = f.kind === 'plane' ? `TOL/PROFS,${both}${dat}` : `TOL/PROFP,${both}`;
      else if (kind === 'line_profile') body = flat ? `TOL/PROFP,${both}` : `TOL/PROFL,${both}${dat}`;
      else body = { flatness: `TOL/FLAT,${v}`, circularity: `TOL/CIRLTY,${v}`, cylindricity: `TOL/CYLCTY,${v}`, straightness: `TOL/STRGHT,${v}${f.kind === 'cylinder' ? `,${mat}` : ''}`,
        perpendicularity: `TOL/PERP,${v},${mat}${dat}`, parallelism: `TOL/PARLEL,${v},${mat}${dat}`, concentricity: `TOL/CONCEN,${v}${dat}`, coaxiality: `TOL/CONCEN,${v}${dat}`,
        symmetry: `TOL/SYM,${v},${mat}${dat}`, circular_runout: `TOL/CRNOUT,${v}${dat}`, total_runout: `TOL/TRNOUT,${v}${dat}` }[kind];
      if (!CHARS[kind].on.includes(f.kind === 'points' ? f.type : f.kind)) { note('error', who, `left out because ${f.name} is only measured as a ${f.kind}`); continue; }
      if (f.op && ['flatness', 'circularity', 'cylindricity', 'straightness'].includes(kind)) { note('error', who, `left out because ${f.name} is constructed, so it has no form of its own to measure`); continue; }
      if (body.startsWith('TOL/PROFP') && refs.length) note('warning', who, 'the profile is written as single points without its datum references');
      if (mat !== 'RFS' && !body.includes(mat)) note('warning', who, `the (${g.mod}) modifier is not written for this tolerance`);
      const profile = kind.endsWith('profile');
      push([f], body, { nominal: profile ? 0 : null, lower: profile ? -value / 2 : 0, upper: profile ? value / 2 : value, refs, mod: g.mod || '' });
    }
  }

  // --- order and moves
  await onProgress(85, 'Linking points into a safe path...');
  const steps = []; const safeLevel = o.clearance + o.stylusLength + 20;
  const upK = up.findIndex((v) => v !== 0);
  const upAt = (extra) => (up[upK] > 0 ? grid.max[upK] + extra : grid.min[upK] - extra);
  const lifted = (p, extra) => { const q = [...p]; q[upK] = upAt(extra); return q; };
  const side = (p) => { // which face of the clearance box a point lies on
    for (let k = 0; k < 3; k++) { if (Math.abs(p[k] - box.max[k]) < 1e-6) return [k, 1]; if (Math.abs(p[k] - box.min[k]) < 1e-6) return [k, -1]; }
    return [upK, up[upK]];
  };
  const around = (a, b) => {
    const [ka, sa] = side(a); const [kb, sb] = side(b);
    if (ka === kb && sa === sb) return [b];
    if (ka !== kb) { const e = [...b]; e[ka] = a[ka]; return [e, b]; }
    return [lifted(a, o.clearance), lifted(b, o.clearance), b];
  };
  const moveClear = (a, b, d) => {
    if (grid.hits(a, b, r)) return false;
    if (Math.abs(dot(unit(sub(b, a)), d)) > 0.9999) return true;
    const count = Math.min(60, Math.ceil(dist(a, b) / Math.max(1, shaftR * 2)));
    for (let i = 0; i <= count; i++) if (!stylusClear(add(a, sub(b, a), i / Math.max(1, count)), d)) return false;
    return true;
  };
  const connect = (a, b, f) => {
    const d = f.dir;
    if (dist(a, b) < 1e-6) return [];
    const tries = [[b]];
    if (f.round) { // around it at an even distance, so the move is an arc and not a shortcut
      const g = f.group; const [sa, sb] = [a, b].map((p) => dot(p, g.axis)); const w = [sub(a, f.round.axisAt(sa)), sub(b, f.round.axisAt(sb))]; const turn = Math.atan2(dot(cross(w[0], w[1]), g.axis), dot(w[0], w[1])); const n = Math.ceil(Math.abs(turn) / 0.3);
      if (Math.abs(turn) > 0.55 && n < 11) { const arc = Array.from({ length: n - 1 }, (_, i) => { const k = (i + 1) / n; const t = turn * k; const u = unit(w[0]); const v = cross(g.axis, u); const m = len(w[0]) + (len(w[1]) - len(w[0])) * k; return add(add(f.round.axisAt(sa + (sb - sa) * k), u, m * Math.cos(t)), v, m * Math.sin(t)); }); tries.unshift([...arc, b]); }
    }
    if (f.round && f.inner) {
      const on = (p) => f.round.axisAt(dot(p, f.group.axis));
      tries.push([on(a), b], [on(a), on(b), b]);
    }
    for (const h of [5, 15, 40]) tries.push([add(a, d, h), add(b, d, h), b]);
    for (const t of tries) {
      const pts = [a, ...t];
      if (t.every((p, i) => moveClear(pts[i], p, d))) return t;
    }
    const ea = exitOf(a, d); const eb = exitOf(b, d);
    return [ea, ...around(ea, eb), b];
  };
  const measured = features.filter(done);
  const starts = (f) => add(f.hits[0].p, f.hits[0].n, r + f.appr);
  const markFirst = (f) => { if (f.op) f.from.forEach(markFirst); else f.first = true; }; base?.features.forEach(markFirst); // the alignment is set as soon as these are measured
  const order = []; const pending = new Set(measured); let at = null;
  while (pending.size) {
    const rank = (f) => {
      const last = order[order.length - 1]; if (o.order === 'list') return (f.first ? -1e10 : 0) + features.indexOf(f);
      return (f.first ? -1e10 : 0) + (last && dot(last.dir, f.dir) > 0.9999 ? 0 : 1e6) + (at ? dist(at, exitOf(starts(f), f.dir)) : dot(f.dir, up) > 0.99 ? 0 : 1);
    };
    const next = [...pending].reduce((a, b) => (rank(b) < rank(a) ? b : a));
    pending.delete(next); order.push(next); at = exitOf(starts(next), next.dir);
  }
  const sensors = []; let cur = null; let dir = null;
  const go = (p) => { if (!cur || dist(cur, p) > 1e-6) { steps.push({ t: 'goto', p }); cur = p; } };
  for (const f of order) {
    let s = sensors.find((x) => dot(x.dir, f.dir) > 0.9999);
    if (!s) { const nm = axisName(f.dir); s = { dir: f.dir, name: nm ? `STY_${nm[1]}${nm[0] === '+' ? 'P' : 'M'}` : `STY_T${sensors.filter((x) => x.name.startsWith('STY_T')).length + 1}` }; sensors.push(s); }
    f.sensor = s;
    const entry = exitOf(starts(f), f.dir);
    if (dir !== s) {
      if (cur) { go(lifted(cur, o.clearance)); go(lifted(cur, safeLevel)); }
      steps.push({ t: 'sensor', s }); dir = s;
      go(lifted(entry, safeLevel)); go(lifted(entry, o.clearance)); go(entry);
    } else around(cur, entry).forEach(go);
    steps.push({ t: 'begin', f });
    f.hits.forEach((h, i) => {
      const a = add(h.p, h.n, r + f.appr);
      if (i === 0) go(a); else connect(cur, a, f).forEach(go);
      steps.push({ t: 'hit', h, f });
    });
    steps.push({ t: 'end', f });
    go(exitOf(cur, f.dir));
  }
  if (cur) { go(lifted(cur, o.clearance)); go(lifted(cur, safeLevel)); }
  await onProgress(100, 'Done');

  let length = 0; let prev = null; const path = [];
  for (const s of steps) if (s.t === 'goto') { path.push(s.p); if (prev) length += dist(prev, s.p); prev = s.p; }
  return { options: o, base, systems: systems.filter((x) => !x.fail), features: order, all: features, built, chars, calcs, datums: [...datumOf].filter(([, f]) => f).map(([letter, feature]) => ({ letter, dat: datName.get(letter), feature })),
    sensors, steps, path, notes, stats: { features: order.length, constructed: built.length, chars: chars.length, points: order.reduce((n, f) => n + f.hits.length, 0), length } };
}
const collinear = (hits) => { // true when the points cannot define a plane
  const a = hits[0].p; const far = hits.reduce((m, h) => (dist(h.p, a) > dist(m.p, a) ? h : m));
  const line = unit(sub(far.p, a)); return hits.every((h) => len(cross(sub(h.p, a), line)) < 0.5);
};
const s0Dir = (a, d) => Math.abs(dot(a, d));

// ---------------------------------------------------------------- names
export const cleanName = (s) => String(s).toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 32);

// Datum labels in the program. A letter stays as it is, other text becomes capitals, digits and _.
function datumNames(labels) {
  const used = new Set(); const names = new Map();
  for (const l of [...labels].sort((a, b) => a.length - b.length)) {
    const b = cleanName(l).replace(/^(?=\d)/, 'D'); let name = b; let i = 1; while (used.has(name)) name = `${b}_${++i}`; used.add(name); names.set(l, name);
  }
  return names;
}

// A characteristic keeps its name as typed. Only what would break a DMIS label is replaced: anything but letters, digits, _ - and .
export const charLabelOf = (s) => String(s).trim().replace(/[^A-Za-z0-9_.-]+/g, '_');

// CMM names: features in capitals, digits and _. Each is used once.
export function assignNames(plan) {
  const make = (items, nameOf, tidy = cleanName) => {
    const used = new Set(); const names = new Map();
    for (const x of items) {
      const b = tidy(nameOf(x)) || 'ITEM'; let name = b; let i = 1;
      while (used.has(name.toUpperCase())) name = `${tidy === cleanName ? b.slice(0, 28) : b}_${++i}`;
      used.add(name.toUpperCase()); names.set(x, name);
    }
    return names;
  };
  const several = new Map(); plan.chars.forEach((c) => several.set(c.who, (several.get(c.who) || 0) + 1));
  const seen = new Map(); const nth = (c) => { seen.set(c.who, (seen.get(c.who) || 0) + 1); return `${c.who}_${seen.get(c.who)}`; };
  return { features: make([...plan.features, ...plan.built], (f) => f.name), chars: make(plan.chars, (c) => (several.get(c.who) > 1 ? nth(c) : c.who), charLabelOf) };
}

// ---------------------------------------------------------------- DMIS
function num(v, digits) { const s = v.toFixed(digits); return Number(s) === 0 ? (0).toFixed(digits) : s; }
const rawXyz = (p) => p.map((v) => num(v, 4)).join(',');
const rawIjk = (p) => p.map((v) => num(v, 6)).join(',');
const quote = (s) => `'${String(s).replace(/[^\x20-\x7e]/g, '_').replace(/'/g, ' ').slice(0, 60)}'`;
function wrap(line) { // long statements continue on the next line after a $
  if (line.length <= 78 || line.startsWith('$$')) return [line];
  const cut = line.lastIndexOf(',', 76) + 1;
  return [`${line.slice(0, cut)}$`, ...wrap(`  ${line.slice(cut)}`)];
}

const axisBefore = (sys, frame, letter) => { // an axis as it was before the extra turn
  const t = (-sys.turn * Math.PI) / 180; const k = 'XYZ'.indexOf(sys.spatial.axis[1]); const ax = [frame.x, frame.y, frame.z]; const [i, j] = [(k + 1) % 3, (k + 2) % 3]; const q = 'XYZ'.indexOf(letter);
  return q === i ? add(ax[i].map((v) => v * Math.cos(t)), ax[j], Math.sin(t)) : add(ax[j].map((v) => v * Math.cos(t)), ax[i], -Math.sin(t));
};
export function toDmis(plan, names, partName) {
  const fr = plan.base?.frame || null; const xyz = (p) => rawXyz(toFrame(fr, p)); const ijk = (d) => rawIjk(dirToFrame(fr, d));
  const o = plan.options; const out = []; const w = (s) => out.push(...wrap(s));
  const F = (f, i) => (f.kind === 'points' ? `${names.features.get(f)}_P${i + 1}` : names.features.get(f));
  w(`DMISMN/${quote(partName)},04.0`);
  w('$$ Made by CAD PMI Studio. NOT PROVEN ON A MACHINE.');
  const sysName = new Map(); { const used = new Set(['CAD_BASE']); for (const x of plan.systems) { const b = cleanName(x.name).slice(0, 12) || 'SYS'; let n = b; let i = 1; while (used.has(n)) n = `${b.slice(0, 9)}_${++i}`; used.add(n); sysName.set(x, n); } }
  w(plan.base ? `$$ Coordinates are the system ${sysName.get(plan.base)}, in mm.` : '$$ Coordinates are the CAD model system, in mm.');
  w('$$ Set the part alignment to match it first.');
  w('$$ Moves were checked against the part model only, with this stylus:');
  w(`$$ tip D${o.tipDia}, shaft D${o.shaftDia}, length ${o.stylusLength} mm.`);
  w('$$ Fixtures, clamps, table, probe head and machine are NOT checked.');
  w('$$ Replace the stylus definitions below with your qualified styli.');
  w('UNITS/MM,ANGDEC');
  w(`TEXT/MAN,'Align the part to ${plan.base ? sysName.get(plan.base) : 'the CAD system'} before continuing'`);
  w('MODE/PROG,MAN');
  w('PRCOMP/ON');
  for (const s of plan.sensors) w(`S(${s.name})=SNSDEF/PROBE,FIXED,CART,${xyz(s.dir.map((v) => -v * o.stylusLength))},${ijk(s.dir)},${num(o.tipDia, 4)}`);
  w('$$ --- Features');
  for (const f of [...plan.features, ...plan.built]) {
    if (f.kind === 'point') { w(`F(${F(f)})=FEAT/POINT,CART,${xyz(f.center)},${ijk(f.hits[0]?.n || f.axis || [0, 0, 1])}`); continue; }
    if (f.kind === 'line') { const g = f.geometry; w(`F(${F(f)})=FEAT/LINE,BND,CART,${xyz(g.a)},${xyz(g.b)},${ijk(g.normal || perp(g.d))}`); continue; }
    if (f.kind === 'sphere') { w(`F(${F(f)})=FEAT/SPHERE,${f.inner ? 'INNER' : 'OUTER'},CART,${xyz(f.center)},${num(f.dia, 4)}`); continue; }
    if (f.kind === 'slot') { w(`F(${F(f)})=FEAT/CPARLN,INNER,ROUND,CART,${xyz(f.center)},${ijk(f.axis)},${ijk(f.geometry.u)},${num(f.geometry.length, 4)},${num(f.geometry.width, 4)}`); continue; }
    if (f.kind === 'ellipse') { const g = f.geometry; const c = Math.sqrt(g.r ** 2 - g.r2 ** 2); w(`F(${F(f)})=FEAT/ELLIPS,INNER,CART,${xyz(add(g.p, g.u, c))},${xyz(add(g.p, g.u, -c))},MAJOR,${num(2 * g.r, 4)},${ijk(g.d)}`); continue; }
    if (f.kind === 'plane') w(`F(${F(f)})=FEAT/PLANE,CART,${xyz(f.center)},${ijk(f.axis)}`);
    else if (f.kind === 'points') f.hits.forEach((h, i) => w(`F(${F(f, i)})=FEAT/POINT,CART,${xyz(h.p)},${ijk(h.n)}`));
    else if (f.kind === 'cone') w(`F(${F(f)})=FEAT/CONE,${f.inner ? 'INNER' : 'OUTER'},CART,${xyz(f.center)},${ijk(f.axis)},${num(f.angle, 4)}`);
    else w(`F(${F(f)})=FEAT/${f.kind === 'circle' ? 'CIRCLE' : 'CYLNDR'},${f.inner ? 'INNER' : 'OUTER'},CART,${xyz(f.center)},${ijk(f.axis)},${num(f.dia, 4)}`);
  }
  w('$$ --- Characteristics');
  for (const c of plan.chars) w(`T(${names.chars.get(c)})=${c.body}`);
  plan.datums.filter((d) => d.dat !== d.letter).forEach((d) => w(`$$ Datum ${d.dat} is labelled ${d.letter}`));
  w('$$ --- Measuring path');
  // coordinate systems, with DATDEF for a first feature that is not a datum yet
  const letters = new Set(plan.datums.map((d) => d.dat)); const spare = [...'ZYXWVUTSRQPNMLKJHGFEDCBA'].filter((l) => !letters.has(l)); const labels = new Map(plan.datums.map((d) => [d.feature, d.dat]));
  const free = plan.systems.some((x) => !x.base && !x.sys.spatial.featureId); if (free && !plan.base) { w('D(CAD_BASE)=TRANS/XORIG,0.0000'); w('SAVE/D(CAD_BASE)'); }
  const writeFree = (x, D) => { // no datum features: turned and moved from the system the program runs in
    if (x.base) { w(`${D}=TRANS/XORIG,${num(0, 4)}`); w(`SAVE/${D}`); return; }
    const from = plan.base?.frame || { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }; const [X, Y, Z] = ['x', 'y', 'z'].map((k) => dirToFrame(from, x.frame[k])); const deg = 180 / Math.PI;
    const b = -Math.asin(Math.max(-1, Math.min(1, X[2]))); const flat = Math.abs(X[2]) > 1 - 1e-9; const a = flat ? 0 : Math.atan2(X[1], X[0]); const c = flat ? Math.atan2(Y[0] * Math.sign(b), Y[1]) : Math.atan2(Y[2], Z[2]);
    w(`RECALL/D(${plan.base ? sysName.get(plan.base) : 'CAD_BASE'})`); const lines = [['Z', a], ['Y', b], ['X', c]].filter(([, v]) => Math.abs(v * deg) > 5e-5).map(([k, v]) => `ROTATE/${k}AXIS,${num(v * deg, 4)}`);
    const go = sub(x.frame.o, from.o); const move = ['x', 'y', 'z'].map((k) => `${k.toUpperCase()}ORIG,${num(dot(go, x.frame[k]), 4)}`); [...lines, `TRANS/${move.join(',')}`].forEach((l) => w(`${D}=${l}`)); w(`SAVE/${D}`);
  };
  const writeSystem = (x) => {
    const D = `D(${sysName.get(x)})`; const { sys, before: frame } = x; const f = (id) => [...plan.features, ...plan.built].find((q) => q.id === id);
    const way = (q, axis) => `${dot(q.axis, frame['xyz'['XYZ'.indexOf(axis[1])]]) < 0 ? '-' : ''}${axis[1]}DIR`; const a = f(sys.spatial.featureId); const s1 = sys.spatial.axis[1];
    w(`$$ --- Coordinate system ${sysName.get(x)}`);
    if (!sys.spatial.featureId) { writeFree(x, D); return; }
    if (!labels.has(a)) { const l = spare.shift(); labels.set(a, l); w(`DATDEF/FA(${F(a)}),DAT(${l})`); }
    w(`${D}=DATSET/DAT(${labels.get(a)}),${way(a, sys.spatial.axis)}`);
    const b = sys.planar?.featureId && f(sys.planar.featureId); const flat = sys.turn ? null : b;
    if (b) w(`${D}=ROTATE/${s1}AXIS,FA(${F(b)}),${flat ? way(b, sys.planar.axis) : `${dot(b.axis, axisBefore(sys, frame, sys.planar.axis[1])) < 0 ? '-' : ''}${sys.planar.axis[1]}DIR`}`);
    if (sys.turn) w(`${D}=ROTATE/${s1}AXIS,${num(sys.turn, 4)}`);
    const zero = ['x', 'y', 'z'].filter((k) => sys.origin[k]).map((k) => `${k.toUpperCase()}ORIG,FA(${F(f(sys.origin[k]))})`); if (zero.length) w(`${D}=TRANS/${zero.join(',')}`);
    for (const r of sys.rotate || []) if (Number(r.deg)) w(`${D}=ROTATE/${r.axis}AXIS,${num(Number(r.deg), 4)}`);
    const shift = ['X', 'Y', 'Z'].map((k, i) => [k, Number(sys.shift?.[i]) || 0]).filter(([, v]) => v).map(([k, v]) => `${k}ORIG,${num(v, 4)}`); if (shift.length) w(`${D}=TRANS/${shift.join(',')}`);
    w(`SAVE/${D}`);
  };
  const isDone = new Set(); const madeOf = (f) => (f.op ? f.from.every(madeOf) : isDone.has(f)); let baseDone = !plan.base; const written = new Set();
  const writeBuilt = (f) => { if (written.has(f)) return; f.from.filter((x) => x.op).forEach(writeBuilt); written.add(f); construction(f); };
  let appr = null; let index = 0; const chosen = new Set(plan.features.filter((f) => f.src.fit).map((f) => f.kind)); const fitNow = {}; const GEOALG = { ls: 'LSTSQR', mz: 'MINMAX', mi: 'MAXINS', mc: 'MINCIR' };
  for (const s of plan.steps) {
    if (s.t === 'sensor') w(`SNSLCT/S(${s.s.name})`);
    else if (s.t === 'goto') w(`GOTO/${xyz(s.p)}`);
    else if (s.t === 'begin') {
      index = 0;
      if (s.f.appr !== appr) { appr = s.f.appr; w(`SNSET/APPRCH,${num(appr, 4)}`); w(`SNSET/RETRCT,${num(appr, 4)}`); }
      const shape = { plane: 'PLANE', circle: 'CIRCLE', cylinder: 'CYLNDR', cone: 'CONE', line: 'LINE', sphere: 'SPHERE' }[s.f.kind];
      if (chosen.has(s.f.kind)) { const g = GEOALG[s.f.src.fit || 'ls']; if (fitNow[shape] !== g) { fitNow[shape] = g; w(`GEOALG/${shape},${g}`); } } // stays on until the next one, so the others of this kind get least squares
      if (s.f.kind !== 'points') w(`MEAS/${{ plane: 'PLANE', circle: 'CIRCLE', cylinder: 'CYLNDR', cone: 'CONE', line: 'LINE', sphere: 'SPHERE', point: 'POINT', slot: 'CPARLN' }[s.f.kind]},F(${F(s.f)}),${s.f.hits.length}`);
    } else if (s.t === 'hit') {
      if (s.f.kind === 'points') w(`MEAS/POINT,F(${F(s.f, index)}),1`);
      w(`PTMEAS/CART,${xyz(s.h.p)},${ijk(s.h.n)}`);
      if (s.f.kind === 'points') w('ENDMES');
      index++;
    } else if (s.t === 'end') {
      if (s.f.kind !== 'points') w('ENDMES');
      plan.datums.filter((d) => d.feature === s.f && s.f.kind !== 'points').forEach((d) => w(`DATDEF/FA(${F(s.f)}),DAT(${d.dat})`));
      isDone.add(s.f); if (!baseDone && plan.base.features.every(madeOf)) { plan.base.features.filter((f) => f.op).forEach(writeBuilt); writeSystem(plan.base); baseDone = true; }
    }
  }
  function construction(f) {
    const a = f.from.map((x) => `FA(${F(x)})`); const type = { point: 'POINT', line: 'LINE', plane: 'PLANE', circle: 'CIRCLE', sphere: 'SPHERE', cylinder: 'CYLNDR', cone: 'CONE', ellipse: 'ELLIPS' }[f.kind];
    const lineAt = f.from[0] && ['line', 'cylinder', 'cone'].includes(f.from[0].kind) ? 0 : 1; const planeAt = f.from[0]?.kind === 'plane' ? 0 : 1;
    const how = { intersect: `INTOF,${a.join(',')}`, symmetry: `${{ plane: 'MIDPL', line: 'MIDLI', point: 'MIDPT' }[f.kind]},${a.join(',')}`, project: `${{ point: 'PROJPT', line: 'PROJLI' }[f.kind] || 'PROJCT'},${a.join(',')}`,
      fitline: `BF,${a.join(',')}`, fitcircle: `BF,${a.join(',')}`, fitplane: `BF,${a.join(',')}`, fitsphere: `BF,${a.join(',')}`, fitcylinder: `BF,${a.join(',')}`, fitcone: `BF,${a.join(',')}`,
      dropline: `PERPTO,${a[lineAt]},THRU,${a[1 - lineAt]}`, square: `PERPTO,${a[planeAt]},THRU,${a[1 - planeAt]}`, tangent: `TANTO,${a.join(',')}`, conedistance: `CONE,DIST,${num(Number(f.params?.distance ?? 0), 4)},${a[0]}`, parallel: `PARTO,${a[0]},THRU,${a[1]}`, perpendicular: `PERPTO,${a[0]},THRU,${a[1]}`,
      axis: `PROJLI,${a[0]}`, center: `MOVEPT,${a[0]},0,0,0`, coneat: `CONE,DIAM,${num(f.params?.diameter ?? 0, 4)},${a[0]}`, apex: `VERTEX,${a[0]}` }[f.op];
    if (!f.from.length) w(`$$ ${F(f)} is theoretical, from the FEAT line above`); else w(`CONST/${type},F(${F(f)}),${how}`);
    plan.datums.filter((d) => d.feature === f).forEach((d) => w(`DATDEF/FA(${F(f)}),DAT(${d.dat})`));
  }
  if (plan.built.some((f) => !written.has(f))) w('$$ --- Constructed features');
  plan.built.forEach(writeBuilt); plan.systems.filter((x) => !x.base).forEach(writeSystem);
  w('$$ --- Results');
  let now = plan.base; if (plan.base && plan.systems.length > 1) w(`RECALL/D(${sysName.get(plan.base)})`);
  for (const c of [...plan.chars].sort((a, b) => plan.systems.indexOf(a.system) - plan.systems.indexOf(b.system))) {
    if (c.system && c.system !== now) { now = c.system; w(`RECALL/D(${sysName.get(now)})`); }
    const t = `TA(${names.chars.get(c)})`;
    if (c.features[0].kind === 'points') c.features[0].hits.forEach((h, i) => w(`OUTPUT/FA(${F(c.features[0], i)}),${t}`));
    else w(`OUTPUT/${c.features.map((f) => `FA(${F(f)})`).join(',')},${t}`);
  }
  w('ENDFIL');
  return `${out.join('\r\n')}\r\n`;
}

const cell = (v) => {
  let s = String(v ?? '');
  if (/^[=@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from running a cell as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(plan, names) {
  const rows = [['characteristic', 'balloon', 'type', 'feature', 'second_feature', 'nominal', 'lower_tol', 'upper_tol', 'datums', 'modifier', 'x', 'y', 'z', 'i', 'j', 'k', 'diameter', 'points', 'evaluation', 'text_on_drawing']];
  const place = (f) => [...toFrame(plan.base?.frame, f.center).map((v) => num(v, 4)), ...dirToFrame(plan.base?.frame, f.axis || f.hits[0]?.n || [0, 0, 0]).map((v) => num(v, 6)), f.dia ? num(f.dia, 4) : '', f.op ? 'constructed' : f.hits.length, { ls: 'least squares', mz: 'minimum zone', mi: 'largest inscribed', mc: 'smallest circumscribed' }[f.src.fit] || ''];
  for (const c of plan.chars) {
    const f = c.features[0];
    rows.push([names.chars.get(c), c.balloon, c.code, names.features.get(f), names.features.get(c.features[1]), c.nominal, c.lower, c.upper, (c.refs || []).join(' '), c.mod, ...place(f), c.src.text]);
  }
  for (const c of plan.calcs) rows.push([charLabelOf(charName(c)), c.balloon, 'CALC', c.expr, '', c.nominal, ...(parseToleranceStrict(c.tolerance) || ['', '']).map((v, i) => (i || v === '' ? v : -v)), ...Array(12).fill(''), c.text]);
  for (const f of [...plan.features, ...plan.built].filter((x) => !plan.chars.some((c) => c.features.includes(x)))) {
    rows.push(['', '', f.datums.length ? 'DATUM' : 'FEATURE', names.features.get(f), '', '', '', '', f.datums.join(' '), '', ...place(f), '']);
  }
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
