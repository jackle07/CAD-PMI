// Turns linked balloons into a CMM measuring plan: features, characteristics, probing points and
// moves checked against the model, written as DMIS. No browser APIs, so Node can test it.
// Coordinates are the CAD model's. "dir" always points from the stylus tip back to the probe head.
import { parseToleranceStrict, toFloat } from './project-core.js';

export const DEFAULTS = {
  up: '+Z', tipDia: 3, shaftDia: 2, stylusLength: 50, headDia: 20, approach: 3, clearance: 20,
  planePoints: 6, circlePoints: 6, levels: 2, onlyReviewed: true, meshTol: 0.3,
  featurePattern: 'B{balloon}_{type}', charPattern: 'B{balloon}_{char}',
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

// ---------------------------------------------------------------- features from linked faces
const isRound = (f) => f && (f.type === 'cylinder' || f.type === 'cone');

// Splits a balloon's faces into physical features: each hole, plane or surface patch once.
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
    } else groups.push({ type: 'surface', faces: [id] });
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
const AXES = { '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] };
const axisName = (d) => { const e = Object.entries(AXES).find(([, a]) => dot(a, d) > 0.9999); return e ? e[0] : null; };
const TYPE_CODE = { plane: 'PLN', cone: 'CON', cylinder: 'CYL', circle: 'CIR', point: 'PNT' };
const CHAR_CODE = { diameter: 'DIA', radius: 'RAD', distance: 'DIST', angle: 'ANG', position: 'POS', flatness: 'FLAT',
  straightness: 'STR', circularity: 'RND', cylindricity: 'CYLT', perpendicularity: 'PERP', parallelism: 'PAR', angularity: 'ANGL',
  line_profile: 'LPRF', surface_profile: 'SPRF', concentricity: 'CONC', coaxiality: 'COAX', circular_runout: 'CRUN', total_runout: 'TRUN' };

// paths: { '<feature base>': [path, ...] } holds the measuring paths the user drew. A path is one of
//   { type: 'circle', s, start, sweep, count }  on a cylinder or cone, s = height along its axis
//   { type: 'curve', pts, closed, count }       through clicked points on a plane
//   { type: 'ring', center, radius, count }     a circle drawn on a plane
//   { type: 'points', pts: [{ p, n }] }         single points on any surface
export const baseKey = (g) => `${g.type}:${g.faces.join(',')}`;

export function pathPoints(path, g, shape) { // nominal points in order, before any checks
  const n = Math.max(1, Math.round(path.count || 0));
  if (path.type === 'points') return path.pts.map((q) => ({ p: [...q.p], n: [...q.n] }));
  if (path.type === 'circle') {
    const u = perp(g.axis); const v = cross(g.axis, u); const sweep = path.sweep ?? 360;
    const step = sweep >= 360 ? 360 / n : sweep / Math.max(1, n - 1);
    return Array.from({ length: n }, (_, i) => {
      const a = (((path.start || 0) + i * step) * Math.PI) / 180;
      const rad = add(u.map((x) => x * Math.cos(a)), v, Math.sin(a)); const grad = unit(add(rad, g.axis, -shape.slope));
      return { p: add(shape.axisAt(path.s), rad, shape.radiusAt(path.s)), n: shape.inner ? neg(grad) : grad, s: path.s };
    });
  }
  const flat = (p) => add(p, g.axis, -dot(sub(p, g.at), g.axis));
  if (path.type === 'ring') {
    const u = perp(g.axis); const v = cross(g.axis, u); const c = flat(path.center);
    return Array.from({ length: n }, (_, i) => { const a = (i * 2 * Math.PI) / n; return { p: add(add(c, u, path.radius * Math.cos(a)), v, path.radius * Math.sin(a)) }; });
  }
  const pts = path.pts.map(flat); if (path.closed && pts.length > 2) pts.push(pts[0]);
  if (pts.length < 2) return pts.map((p) => ({ p }));
  const at = [0]; for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + dist(pts[i], pts[i - 1]));
  const total = at[at.length - 1]; const closed = path.closed && path.pts.length > 2;
  return Array.from({ length: n }, (_, i) => {
    const want = n === 1 ? 0 : (total * i) / (closed ? n : n - 1);
    let k = 1; while (k < pts.length - 1 && at[k] < want) k++;
    return { p: add(pts[k - 1], sub(pts[k], pts[k - 1]), (want - at[k - 1]) / (at[k] - at[k - 1] || 1)) };
  });
}

// The surface behind a feature, for drawing paths on it.
export function featureShape(mesh, g) {
  const patch = patchOf(mesh, g.faces);
  return patch.tris.length ? { patch, round: isRound(g) ? shapeRound(g, patch) : null } : null;
}

export async function buildPlan({ mesh, faces, links, datums, paths = {}, options = {}, onProgress = () => {} }) {
  const o = { ...DEFAULTS, ...options };
  const r = o.tipDia / 2; const slack = o.meshTol + 0.05;
  const shaftR = Math.max(0.2, o.shaftDia / 2 - Math.max(0, slack - (r - o.shaftDia / 2)));
  const up = AXES[o.up];
  if (!up) throw new Error('Choose which model axis points up on the machine');
  if (!(o.tipDia > 0 && o.shaftDia > 0 && o.stylusLength > o.tipDia && o.approach > 0 && o.clearance > 0)) throw new Error('Check the stylus and clearance values');
  if (o.shaftDia >= o.tipDia) throw new Error('The stylus shaft must be thinner than the tip');
  if (o.planePoints < 3 || o.circlePoints < 3 || o.levels < 2) throw new Error('Use at least 3 points and 2 levels');
  const notes = [];
  const note = (level, balloon, message) => notes.push({ level, balloon, message });
  await onProgress(5, 'Preparing collision check...');
  const grid = new CollisionGrid(mesh.pos, mesh.idx);
  const box = { min: grid.min.map((v) => v - o.clearance), max: grid.max.map((v) => v + o.clearance) };

  // --- what to measure
  const features = []; const byKey = new Map();
  const want = (group, balloon, opt = {}) => {
    const base = baseKey(group);
    const same = [...byKey.values()].filter((f) => f.base === base);
    let f;
    if (group.type === 'cone') f = same.find((x) => opt.target === undefined || x.target === undefined || Math.abs(x.target - opt.target) < 0.001);
    else f = same.find((x) => Boolean(x.asCircle) === Boolean(opt.asCircle)) || (opt.asCircle ? null : same[0]);
    if (!f) {
      f = { id: features.length, base, group, balloon, ...opt };
      features.push(f); byKey.set(f.id, f);
    } else if (opt.target !== undefined) f.target = opt.target;
    if (opt.points) f.points = Math.max(f.points || 0, opt.points);
    if (opt.perCircle) f.perCircle = true;
    return f;
  };
  const numbers = Object.keys(links).map(Number).sort((a, b) => a - b).filter((b) => {
    if (o.onlyReviewed && links[b].reviewed === false) { note('warning', b, 'not marked reviewed, left out'); return false; }
    if (!(links[b].faces || []).length) { note('error', b, 'no faces linked, left out'); return false; }
    return true;
  });
  const isDia = (L) => ['diameter', 'radius'].includes(L.dim_type) && (L.callout || 'size') === 'size';
  const linked = new Map();
  for (const b of [...numbers.filter((n) => isDia(links[n])), ...numbers.filter((n) => !isDia(links[n]))]) {
    const L = links[b]; const groups = splitFeatures(L.faces, faces); const kind = L.callout === 'gdt' ? L.gdt?.kind : null;
    const opt = {};
    if (isDia(L)) { const nom = toFloat(L.nominal); if (nom !== null) opt.target = L.dim_type === 'radius' ? nom * 2 : nom; }
    if (kind === 'circularity') opt.asCircle = true;
    if (isDia(L) || ['position', 'circularity', 'concentricity', 'coaxiality', 'circular_runout'].includes(kind)) opt.perCircle = true;
    if (['flatness', 'circularity', 'cylindricity', 'surface_profile'].includes(kind)) opt.points = 8;
    linked.set(b, { from: groups.map((g) => want(g, b, opt)), to: splitFeatures(L.faces2 || [], faces).map((g) => want(g, b)) });
  }
  const datumOf = new Map();
  for (const letter of Object.keys(datums).sort()) {
    const fs = splitFeatures(datums[letter].faces || [], faces).map((g) => want(g, null));
    fs.forEach((f) => { f.datums = [...(f.datums || []), letter]; });
    if (fs.length) datumOf.set(letter, fs);
    if (fs.length > 1) note('warning', null, `Datum ${letter} is ${fs.length} separate features. The file uses the first one, so combine them in the CMM software if the drawing needs it`);
  }

  const orphans = Object.keys(paths).filter((k) => paths[k].length && !features.some((f) => f.base === k)).length;
  if (orphans) note('warning', null, `${orphans} drawn feature(s) are not used, because their faces are no longer linked or their balloon is left out`);

  // Your own paths replace the automatic points. A diameter or position on a cone belongs to one
  // height, so there each drawn circle becomes its own circle feature; otherwise they form one cone.
  for (const f of [...features]) {
    f.own = (paths[f.base] || []).filter((p) => p.type !== 'points' || p.pts.length);
    if (!f.own.length || !(f.asCircle || (f.group.type === 'cone' && f.perCircle))) continue;
    const circles = f.own.filter((p) => p.type === 'circle');
    if (!circles.length) { f.own = []; note('warning', f.balloon, 'needs circle paths here, so the automatic circle is used'); continue; }
    const parts = circles.map((c, i) => (i ? { ...f, id: features.length + i - 1, own: [c], part: i } : f));
    f.own = [circles[0]];
    features.push(...parts.slice(1));
    const swap = (list) => list.flatMap((x) => (x === f ? parts : [x]));
    for (const v of linked.values()) { v.from = swap(v.from); v.to = swap(v.to); }
  }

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
    if (g.type === 'plane' || g.type === 'surface') {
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
    if (g.type === 'cone') {
      const lo = s.lo + m; const hi = s.hi - m; let at = (lo + hi) / 2;
      if (f.target !== undefined && Math.abs(s.slope) > 1e-6) at = Math.max(lo, Math.min(hi, s.lo + (f.target / 2 - s.radiusAt(s.lo)) / s.slope));
      levels = [at];
    } else if (f.asCircle || span - 2 * m < Math.max(2, o.tipDia / 2)) levels = [(s.lo + s.hi) / 2];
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
    const g = f.group; const out = []; let off = 0;
    f.own.forEach((path, li) => {
      if (path.type === 'circle' && !f.round) return;
      if (['curve', 'ring'].includes(path.type) && g.type !== 'plane') return;
      for (const h of pathPoints(path, g, f.round)) {
        if (patchDistance(f.patch, h.p) > Math.max(slack, f.round ? f.round.radiusAt(dot(h.p, g.axis)) * 0.02 : 0)) { off++; continue; }
        if (f.normal) h.n = f.normal;
        if (f.round) {
          const s = dot(h.p, g.axis); const rad = sub(h.p, f.round.axisAt(s)); const u = perp(g.axis);
          h.a = Math.atan2(dot(rad, cross(g.axis, u)), dot(rad, u)); h.s = path.type === 'circle' ? path.s : s;
        }
        out.push({ ...h, li });
      }
    });
    if (off) note('warning', f.balloon, `${off} point(s) of your path fall off the surface (a gap or an edge) and are left out`);
    if (f.round) {
      const smallest = Math.min(...out.map((h) => f.round.radiusAt(h.s)), Infinity);
      if (f.round.inner && smallest < r + slack + 0.3) f.fail = `the Ø${o.tipDia} tip is too large for this Ø${(smallest * 2).toFixed(2)} hole`;
      f.appr = f.round.inner ? Math.min(o.approach, Math.max(slack, (smallest - r) * 0.7)) : o.approach;
    } else f.appr = o.approach;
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
    const count = Math.min(good.length, f.group.type === 'cone' || f.asCircle ? 1 : o.levels);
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
    if (f.group.type === 'surface') return hits.length > 0;
    if (hits.length < 3) return false;
    if (!f.round) return !f.own.length || !collinear(hits);
    const gap = (list) => { const a = list.map((h) => h.a).sort((x, y) => x - y); return Math.max(...a.map((x, i) => (i ? x - a[i - 1] : x + 2 * Math.PI - a[a.length - 1]))); };
    f.gap = (Math.max(...[...new Set(hits.map((h) => h.li))].map((l) => gap(hits.filter((h) => h.li === l)))) * 180) / Math.PI;
    return true;
  };

  for (const [i, f] of features.entries()) {
    if (i % 3 === 0) await onProgress(10 + Math.round((70 * i) / features.length), `Placing points on feature ${i + 1} of ${features.length}...`);
    const g = f.group;
    f.patch = patchOf(mesh, g.faces);
    if (!f.patch.tris.length) { f.fail = 'its faces have no mesh'; continue; }
    if (isRound(g)) f.round = shapeRound(g, f.patch);
    if (g.type === 'plane') f.normal = unit(f.patch.tris.reduce((s, t) => add(s, t.n, t.area), [0, 0, 0]));
    const pool = f.own.length ? ownHits(f) : candidates(f);
    if (f.normal) pool.forEach((h) => { h.n = f.normal; });
    if (f.fail) continue;
    const natural = f.round ? [g.axis, neg(g.axis)] : f.normal ? [f.normal] : [];
    let best = null;
    for (const d of dirsFor(natural.filter((n) => dot(n, up) > -0.02))) {
      const hits = choose(f, pool.filter((h) => hitClear(h, d, f.appr)));
      if (!enough(f, hits)) continue;
      const along = f.round && s0Dir(g.axis, d) > 0.99 ? 2 : 0;
      const score = hits.length + along + (dot(d, up) > 0.99 ? 0.5 : 0) - (f.round ? f.gap / 90 : 0);
      if (!best || score > best.score + 1e-9) best = { d, hits, score, gap: f.gap };
    }
    if (!best) {
      const other = [neg(up), ...natural].filter((d) => dot(d, up) <= -0.02).find((d) => enough(f, choose(f, pool.filter((h) => hitClear(h, d, f.appr)))));
      f.fail = other ? `it can only be reached from ${axisName(other) || 'below'}, so it needs another part setup`
        : f.own.length && f.group.type !== 'surface' && (pool.length < 3 || (!f.round && collinear(pool))) ? 'your path needs at least 3 points that are not in one line'
          : pool.length < 3 ? 'its faces are too small for this stylus tip' : 'no collision-free access was found with this stylus';
      continue;
    }
    f.dir = best.d; f.gap = best.gap; f.hits = best.hits;
    if (f.own.length && best.hits.length < pool.length) note('warning', f.balloon, `${pool.length - best.hits.length} point(s) of your path cannot be reached without a collision and are left out`);
    finishFeature(f);
    if (f.hits.some((h) => dot(h.n, up) < -0.5)) note('warning', f.balloon, 'this feature is touched from below, so the part needs free space underneath');
  }

  function finishFeature(f) {
    const g = f.group; const n = f.hits.length;
    f.center = f.hits.reduce((s, h) => add(s, h.p, 1 / n), [0, 0, 0]);
    if (f.normal) { f.kind = 'plane'; f.axis = f.normal; } else if (f.round) {
      const lv = [...new Set(f.hits.map((h) => Number(h.s.toFixed(4))))];
      f.kind = lv.length > 1 ? g.type : 'circle';
      f.axis = dot(g.axis, f.dir) < 0 ? neg(g.axis) : g.axis;
      const mid = lv.reduce((a, b) => a + b, 0) / lv.length;
      f.center = f.round.axisAt(mid); f.cadDia = 2 * f.round.radiusAt(mid); f.dia = f.cadDia; f.inner = f.round.inner;
      if (f.target !== undefined) {
        if (Math.abs(f.target - f.cadDia) <= 0.5) f.dia = f.target;
        if (Math.abs(f.target - f.cadDia) > 0.05) note('warning', f.balloon, `the CAD diameter where it is measured is ${f.cadDia.toFixed(2)}, but the drawing says ${f.target}`);
      }
      if (f.gap > 190 && !f.own.some((p) => p.type === 'points')) note('warning', f.balloon, `only ${Math.round(360 - f.gap)}° of the circle can be probed, so the diameter will be less reliable`);
      if (f.own.length && lv.length > 1 && Math.max(...lv) - Math.min(...lv) < Math.min((f.round.hi - f.round.lo) / 3, f.cadDia / 4)) note('warning', f.balloon, 'your circles are close together, so the axis direction will be uncertain. Move them farther apart if you can');
      if (f.kind === 'cone') { // DMIS wants the vertex, the axis from the vertex into the cone, and the full angle
        const { slope } = f.round;
        f.center = f.round.axisAt(mid - f.round.radiusAt(mid) / slope); f.axis = slope > 0 ? g.axis : neg(g.axis);
        f.angle = (2 * Math.atan(Math.abs(slope)) * 180) / Math.PI; f.dia = undefined;
      }
    } else f.kind = 'point';
    if (!f.round && !f.own.length) f.hits = nearestOrder(f.hits);
  }

  for (const f of features) {
    if (!f.fail) continue;
    const users = [...linked].filter(([, v]) => v.from.includes(f) || v.to.includes(f)).map(([b]) => b);
    const who = (f.datums || []).map((l) => `Datum ${l}`).join(', ');
    note('error', users[0] ?? null, `${who ? `${who}: ` : ''}one feature is left out because ${f.fail}`);
  }

  // --- characteristics
  const chars = [];
  const done = (f) => f && !f.fail;
  const push = (b, code, fs, body, extra = {}) => chars.push({ id: chars.length, balloon: b, code, features: fs, body, ...extra });
  const x4 = (v) => num(v, 4);
  for (const b of numbers) {
    const L = links[b]; const { from, to } = linked.get(b); const ok = from.filter(done);
    if (!ok.length) continue;
    const tol = parseToleranceStrict(L.tolerance); const nom = toFloat(L.nominal);
    if (L.callout === 'gdt') { gdtChars(b, L.gdt || {}, ok); continue; }
    if (nom === null || !tol) { note('error', b, `${nom === null ? 'the nominal' : 'the tolerance'} is not a number I can read, so it is measured without a characteristic`); continue; }
    if (L.callout !== 'distance' && isDia(L)) {
      const rad = L.dim_type === 'radius'; const k = rad ? 2 : 1;
      for (const f of ok) {
        if (!['cylinder', 'circle'].includes(f.kind)) { note('error', b, 'a diameter or radius needs a cylinder or a circle, left out'); continue; }
        const shift = nom - f.dia / k; // keeps the drawing limits when the feature nominal differs
        push(b, rad ? 'RAD' : 'DIA', [f], `TOL/${rad ? 'RAD' : 'DIAM'},${x4(shift - tol[0])},${x4(shift + tol[1])}`, { nominal: nom, lower: -tol[0], upper: tol[1] });
      }
      continue;
    }
    if (L.callout !== 'distance' && L.dim_type === 'angle' && from.length === 1 && ok[0].kind === 'cone') {
      const shift = nom - ok[0].angle;
      if (Math.abs(shift) > 1) note('warning', b, `the CAD cone angle is ${ok[0].angle.toFixed(2)}°, but the drawing says ${nom}°`);
      push(b, 'ANG', ok, `TOL/ANGL,${x4(shift - tol[0])},${x4(shift + tol[1])}`, { nominal: nom, lower: -tol[0], upper: tol[1] });
      continue;
    }
    const pair = L.callout === 'distance' ? [from, to] : [from.slice(0, 1), from.slice(1)];
    if (pair[0].length !== 1 || pair[1].length !== 1) { note('error', b, `a ${L.dim_type === 'angle' ? 'angle' : 'distance'} needs exactly two features, left out`); continue; }
    const [p, q] = [pair[0][0], pair[1][0]];
    if (!done(p) || !done(q)) { note('error', b, 'one of its two features is not measured, left out'); continue; }
    if (p.kind === 'point' || q.kind === 'point') { note('error', b, 'free-form faces cannot be used here, left out'); continue; }
    if (L.callout !== 'distance' && L.dim_type === 'angle') {
      const a = (Math.acos(Math.min(1, Math.abs(dot(p.axis, q.axis)))) * 180) / Math.PI;
      if (Math.abs(a - nom) > 1 && Math.abs(180 - a - nom) > 1) note('warning', b, `the CAD angle is ${a.toFixed(2)}°, but the drawing says ${nom}°`);
      push(b, 'ANG', [p, q], `TOL/ANGLB,${x4(nom)},${x4(-tol[0])},${x4(tol[1])}`, { nominal: nom, lower: -tol[0], upper: tol[1] });
      continue;
    }
    const w = sub(q.center, p.center); let line;
    if (p.kind === 'plane') line = p.axis; else if (q.kind === 'plane') line = q.axis; else line = unit(sub(w, p.axis.map((v) => v * dot(w, p.axis))));
    const cad = Math.abs(dot(w, line)); const axis = 'XYZ'[line.findIndex((v) => Math.abs(v) > 0.99999)];
    if (Math.abs(cad - nom) > Math.max(0.05, tol[0], tol[1])) note('warning', b, `the CAD distance is ${cad.toFixed(3)}, but the drawing says ${nom}`);
    if (!axis) { note('error', b, 'the distance is not along a model axis, which this export does not write yet, left out'); continue; }
    push(b, 'DIST', [p, q], `TOL/DISTB,NOMINL,${x4(nom)},${x4(-tol[0])},${x4(tol[1])},${axis}AXIS`, { nominal: nom, lower: -tol[0], upper: tol[1] });
  }

  function gdtChars(b, g, ok) {
    const value = toFloat(g.value); const kind = g.kind; const refs = (g.refs || []).filter(Boolean);
    if (value === null || value < 0) { note('error', b, 'the GD&T value is not a number, left out'); return; }
    const missing = refs.filter((l) => !datumOf.has(l) || !done(datumOf.get(l)[0]));
    if (missing.length) { note('error', b, `datum ${missing.join(', ')} is not defined or not measured, left out`); return; }
    const mat = { M: 'MMC', L: 'LMC' }[g.mod] || 'RFS';
    if (['F', 'T'].includes(g.mod)) note('warning', b, `the (${g.mod}) modifier is not written`);
    const dat = refs.map((l) => `,DAT(${l})`).join(''); const v = x4(value);
    const round = ['cylinder', 'circle']; const needs = (kinds, body) => ({ kinds, body });
    const spec = {
      flatness: needs(['plane'], `TOL/FLAT,${v}`), circularity: needs(round, `TOL/CIRLTY,${v}`),
      cylindricity: needs(['cylinder'], `TOL/CYLCTY,${v}`), straightness: needs(['cylinder'], `TOL/STRGHT,${v},${mat}`),
      perpendicularity: needs(['plane', 'cylinder', 'cone'], `TOL/PERP,${v},${mat}${dat}`), parallelism: needs(['plane', 'cylinder', 'cone'], `TOL/PARLEL,${v},${mat}${dat}`),
      position: needs(round, `TOL/POS,2D,${v},${mat}${dat}`),
      concentricity: needs(round, `TOL/CONCEN,${v}${dat}`), coaxiality: needs(round, `TOL/CONCEN,${v}${dat}`),
      circular_runout: needs(['cylinder', 'circle', 'plane'], `TOL/CRNOUT,${v}${dat}`), total_runout: needs(['cylinder', 'plane'], `TOL/TRNOUT,${v}${dat}`),
      surface_profile: needs(['plane', 'point'], `TOL/PROFS,${x4(-value / 2)},${x4(value / 2)}${dat}`),
    }[kind];
    if (!spec) { note('error', b, `${String(kind).replace(/_/g, ' ')} is not written to DMIS yet. The feature is still measured`); return; }
    if (!['flatness', 'circularity', 'cylindricity', 'straightness', 'position', 'surface_profile'].includes(kind) && !refs.length) { note('error', b, `${kind.replace(/_/g, ' ')} needs a datum, left out`); return; }
    if (kind === 'position' && !g.dia) { note('error', b, 'only a Ø position zone can be written. Tick "Cylindrical zone" if the drawing shows Ø'); return; }
    if (mat !== 'RFS' && !spec.body.includes(mat)) note('warning', b, `the (${g.mod}) modifier is not written for this tolerance`);
    for (const f of ok) {
      if (!spec.kinds.includes(f.kind)) { note('error', b, `${kind.replace(/_/g, ' ')} cannot be evaluated on a measured ${f.kind}, left out`); continue; }
      const body = f.kind === 'point' ? `TOL/PROFP,${x4(-value / 2)},${x4(value / 2)}` : spec.body;
      if (f.kind === 'point' && refs.length) note('warning', b, 'the profile is written as single points without its datum references');
      push(b, CHAR_CODE[kind], [f], body, { nominal: kind === 'surface_profile' ? 0 : null, lower: kind === 'surface_profile' ? -value / 2 : 0, upper: kind === 'surface_profile' ? value / 2 : value, refs, mod: g.mod || '' });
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
  const order = []; const pending = new Set(measured); let at = null;
  while (pending.size) {
    const rank = (f) => {
      const last = order[order.length - 1];
      return (f.datums ? 0 : 1e9) + (last && dot(last.dir, f.dir) > 0.9999 ? 0 : 1e6) + (at ? dist(at, exitOf(starts(f), f.dir)) : dot(f.dir, up) > 0.99 ? 0 : 1);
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
  return { options: o, features: order, chars, datums: [...datumOf].filter(([, fs]) => done(fs[0])).map(([letter, fs]) => ({ letter, feature: fs[0] })),
    sensors, steps, path, notes, stats: { features: order.length, chars: chars.length, points: order.reduce((n, f) => n + f.hits.length, 0), length } };
}
const collinear = (hits) => { // true when the points cannot define a plane
  const a = hits[0].p; const far = hits.reduce((m, h) => (dist(h.p, a) > dist(m.p, a) ? h : m));
  const line = unit(sub(far.p, a)); return hits.every((h) => len(cross(sub(h.p, a), line)) < 0.5);
};
const s0Dir = (a, d) => Math.abs(dot(a, d));

// ---------------------------------------------------------------- names
export const cleanName = (s) => String(s).toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 32);

// overrides: { 'f:<key>': name, 'c:<key>': name }. Keys stay the same when the plan is rebuilt.
export function assignNames(plan, overrides = {}) {
  const { featurePattern, charPattern } = plan.options;
  const pad = (b) => String(b).padStart(3, '0');
  const make = (items, prefix, keyOf, baseOf) => {
    const bases = items.map((x) => cleanName(baseOf(x))); const used = new Set(); const names = new Map(); const clashes = [];
    const totals = {}; bases.forEach((b) => { totals[b] = (totals[b] || 0) + 1; });
    const fixed = new Map();
    for (const x of items) {
      const v = cleanName(overrides[prefix + keyOf(x)] || '');
      if (v && used.has(v)) clashes.push(v); else if (v) { used.add(v); fixed.set(x, v); }
    }
    const count = {};
    items.forEach((x, i) => {
      if (fixed.has(x)) { names.set(x, fixed.get(x)); return; }
      const b = bases[i] || 'ITEM'; let name;
      do { count[b] = (count[b] || 0) + 1; name = totals[b] > 1 || count[b] > 1 ? `${b.slice(0, 28)}_${count[b]}` : b; } while (used.has(name));
      used.add(name); names.set(x, name);
    });
    return { names, clashes };
  };
  const f = make([...plan.features].sort((a, b) => a.id - b.id), 'f:', featureKey,
    (x) => (x.datums ? `DATUM_${x.datums.join('')}` : featurePattern.replace('{balloon}', pad(x.balloon)).replace('{type}', TYPE_CODE[x.kind])));
  const c = make(plan.chars, 'c:', (x) => charKey(plan, x), (x) => charPattern.replace('{balloon}', pad(x.balloon)).replace('{char}', x.code));
  return { features: f.names, chars: c.names, clashes: [...f.clashes, ...c.clashes] };
}
export const featureKey = (f) => `${f.base}${f.asCircle ? ':c' : ''}${f.group.type === 'cone' ? `:${f.target ?? ''}` : ''}${f.part ? `#${f.part}` : ''}`;
export const charKey = (plan, c) => `${c.balloon}:${c.code}:${c.features.map(featureKey).join('/')}`;

// ---------------------------------------------------------------- DMIS
function num(v, digits) { const s = v.toFixed(digits); return Number(s) === 0 ? (0).toFixed(digits) : s; }
const xyz = (p) => p.map((v) => num(v, 4)).join(',');
const ijk = (p) => p.map((v) => num(v, 6)).join(',');
const quote = (s) => `'${String(s).replace(/[^\x20-\x7e]/g, '_').replace(/'/g, ' ').slice(0, 60)}'`;
function wrap(line) { // long statements continue on the next line after a $
  if (line.length <= 78 || line.startsWith('$$')) return [line];
  const cut = line.lastIndexOf(',', 76) + 1;
  return [`${line.slice(0, cut)}$`, ...wrap(`  ${line.slice(cut)}`)];
}

export function toDmis(plan, names, partName) {
  const o = plan.options; const out = []; const w = (s) => out.push(...wrap(s));
  const F = (f, i) => (f.kind === 'point' ? `${names.features.get(f)}_P${i + 1}` : names.features.get(f));
  w(`DMISMN/${quote(partName)},04.0`);
  w('$$ Made by CAD PMI Studio. NOT PROVEN ON A MACHINE.');
  w('$$ Coordinates are the CAD model system, in mm.');
  w('$$ Set the part alignment to match it first.');
  w('$$ Moves were checked against the part model only, with this stylus:');
  w(`$$ tip D${o.tipDia}, shaft D${o.shaftDia}, length ${o.stylusLength} mm.`);
  w('$$ Fixtures, clamps, table, probe head and machine are NOT checked.');
  w('$$ Replace the stylus definitions below with your qualified styli.');
  w('UNITS/MM,ANGDEC');
  w("TEXT/MAN,'Align the part to the CAD system before continuing'");
  w('MODE/PROG,MAN');
  w('PRCOMP/ON');
  for (const s of plan.sensors) w(`S(${s.name})=SNSDEF/PROBE,FIXED,CART,${xyz(s.dir.map((v) => -v * o.stylusLength))},${ijk(s.dir)},${num(o.tipDia, 4)}`);
  w('$$ --- Features');
  for (const f of plan.features) {
    if (f.kind === 'plane') w(`F(${F(f)})=FEAT/PLANE,CART,${xyz(f.center)},${ijk(f.axis)}`);
    else if (f.kind === 'point') f.hits.forEach((h, i) => w(`F(${F(f, i)})=FEAT/POINT,CART,${xyz(h.p)},${ijk(h.n)}`));
    else if (f.kind === 'cone') w(`F(${F(f)})=FEAT/CONE,${f.inner ? 'INNER' : 'OUTER'},CART,${xyz(f.center)},${ijk(f.axis)},${num(f.angle, 4)}`);
    else w(`F(${F(f)})=FEAT/${f.kind === 'circle' ? 'CIRCLE' : 'CYLNDR'},${f.inner ? 'INNER' : 'OUTER'},CART,${xyz(f.center)},${ijk(f.axis)},${num(f.dia, 4)}`);
  }
  w('$$ --- Characteristics');
  for (const c of plan.chars) w(`T(${names.chars.get(c)})=${c.body}`);
  w('$$ --- Measuring path');
  let appr = null; let index = 0;
  for (const s of plan.steps) {
    if (s.t === 'sensor') w(`SNSLCT/S(${s.s.name})`);
    else if (s.t === 'goto') w(`GOTO/${xyz(s.p)}`);
    else if (s.t === 'begin') {
      index = 0;
      if (s.f.appr !== appr) { appr = s.f.appr; w(`SNSET/APPRCH,${num(appr, 4)}`); w(`SNSET/RETRCT,${num(appr, 4)}`); }
      if (s.f.kind !== 'point') w(`MEAS/${{ plane: 'PLANE', circle: 'CIRCLE', cylinder: 'CYLNDR', cone: 'CONE' }[s.f.kind]},F(${F(s.f)}),${s.f.hits.length}`);
    } else if (s.t === 'hit') {
      if (s.f.kind === 'point') w(`MEAS/POINT,F(${F(s.f, index)}),1`);
      w(`PTMEAS/CART,${xyz(s.h.p)},${ijk(s.h.n)}`);
      if (s.f.kind === 'point') w('ENDMES');
      index++;
    } else if (s.t === 'end') {
      if (s.f.kind !== 'point') w('ENDMES');
      plan.datums.filter((d) => d.feature === s.f && s.f.kind !== 'point').forEach((d) => w(`DATDEF/FA(${F(s.f)}),DAT(${d.letter})`));
    }
  }
  w('$$ --- Results');
  for (const c of plan.chars) {
    const t = `TA(${names.chars.get(c)})`;
    if (c.features[0].kind === 'point') c.features[0].hits.forEach((h, i) => w(`OUTPUT/FA(${F(c.features[0], i)}),${t}`));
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
export function toCsv(plan, names, links = {}) {
  const rows = [['characteristic', 'balloon', 'type', 'feature', 'second_feature', 'nominal', 'lower_tol', 'upper_tol', 'datums', 'modifier', 'x', 'y', 'z', 'i', 'j', 'k', 'diameter', 'points', 'text_on_drawing']];
  const place = (f) => [...f.center.map((v) => num(v, 4)), ...(f.axis || f.hits[0].n).map((v) => num(v, 6)), f.dia ? num(f.dia, 4) : '', f.hits.length];
  for (const c of plan.chars) {
    const f = c.features[0];
    rows.push([names.chars.get(c), c.balloon, c.code, names.features.get(f), names.features.get(c.features[1]), c.nominal, c.lower, c.upper,
      (c.refs || []).join(' '), c.mod, ...place(f), links[c.balloon]?.text_on_drawing || links[c.balloon]?.text]);
  }
  for (const f of plan.features.filter((x) => !plan.chars.some((c) => c.features.includes(x)))) {
    rows.push(['', f.balloon, f.datums ? 'DATUM' : 'FEATURE', names.features.get(f), '', '', '', '', (f.datums || []).join(' '), '', ...place(f), '']);
  }
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
