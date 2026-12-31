// The measuring project: features, constructions, measuring paths, datums and characteristics.
// Pure logic with no page access, so it can be tested in Node and shared by both versions.
import { parseToleranceStrict, splitTolerance, toFloat, GDT_KINDS } from './project-core.js';
import { evaluate } from './formula.js';

export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.hypot(...a);
export const unit = (a) => { const l = len(a); if (l < 1e-12) throw new Error('the features are in the same place'); return a.map((v) => v / l); };
const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
const mean = (pts) => pts.reduce((s, p) => add(s, p, 1 / pts.length), [0, 0, 0]);
const foot = (p, l) => add(l.p, l.d, dot(sub(p, l.p), l.d)); // nearest point on a line
const drop = (p, pl) => add(p, pl.d, -dot(sub(p, pl.p), pl.d)); // nearest point on a plane
export const perp = (n) => unit(cross(n, Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
const DEG = 180 / Math.PI;
const PARALLEL = 0.999999;

// ---------------------------------------------------------------- what a feature can act as
// geometry: point{p} line{p,d,a,b} circle{p,d,r,inner} plane{p,d,size} cylinder{p,d,r,h0,h1,inner}
//           cone{p,d,angle,r,h0,h1,apex,inner} sphere{p,r,inner} curve{pts,closed} surface{p,d}
//           ellipse{p,d,u,r,r2} slot{p,d,u,length,width,h0,h1}  u = direction of the long side
const pointOf = (g) => (['point', 'circle', 'sphere', 'ellipse', 'slot'].includes(g.kind) ? g.p : null);
const axisOf = (g) => (['line', 'cylinder', 'cone'].includes(g.kind) ? { p: g.p, d: g.d } : null);
const planeOf = (g) => (g.kind === 'plane' ? { p: g.p, d: g.d, size: g.size } : null);
const dirOf = (g) => (['plane', 'line', 'cylinder', 'cone', 'circle', 'ellipse', 'slot'].includes(g.kind) ? g.d : null);
const lineThrough = (p, d, half = 15) => ({ kind: 'line', p, d, a: add(p, d, -half), b: add(p, d, half) });
const planeAt = (p, d, size = 30) => ({ kind: 'plane', p, d, size });

function linePlane(l, pl) {
  const k = dot(l.d, pl.d);
  if (Math.abs(k) < 1e-6) throw new Error('the axis is parallel to the plane, so they do not meet');
  return add(l.p, l.d, dot(sub(pl.p, l.p), pl.d) / k);
}
function planePlane(a, b, near) {
  if (Math.abs(dot(a.d, b.d)) > PARALLEL) throw new Error('the planes are parallel, so they do not meet');
  const d = unit(cross(a.d, b.d)); const c = dot(a.d, b.d);
  const [ha, hb] = [dot(a.p, a.d), dot(b.p, b.d)]; const k = 1 - c * c;
  const on = add(a.d.map((v) => (v * (ha - hb * c)) / k), b.d, (hb - ha * c) / k);
  return { p: foot(near, { p: on, d }), d };
}
function between(a, b) { // nearest points of two lines
  if (Math.abs(dot(a.d, b.d)) > PARALLEL) throw new Error('the axes are parallel, so they do not meet');
  const w = sub(a.p, b.p); const c = dot(a.d, b.d); const k = 1 - c * c;
  const s = (c * dot(b.d, w) - dot(a.d, w)) / k; const t = (dot(b.d, w) - c * dot(a.d, w)) / k;
  return [add(a.p, a.d, s), add(b.p, b.d, t)];
}
// Eigenvector of the scatter matrix: 'max' gives the best-fit line direction, 'min' the plane normal.
function scatterAxis(pts, which) {
  const c = mean(pts); const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) { const q = sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i][j] += q[i] * q[j]; }
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 40; sweep++) for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) { // Jacobi rotations
    if (Math.abs(m[i][j]) < 1e-14) continue;
    const t = 0.5 * Math.atan2(2 * m[i][j], m[j][j] - m[i][i]); const [s, k] = [Math.sin(t), Math.cos(t)];
    for (let n = 0; n < 3; n++) { const [x, y] = [m[n][i], m[n][j]]; m[n][i] = k * x - s * y; m[n][j] = s * x + k * y; }
    for (let n = 0; n < 3; n++) { const [x, y] = [m[i][n], m[j][n]]; m[i][n] = k * x - s * y; m[j][n] = s * x + k * y; }
    for (let n = 0; n < 3; n++) { const [x, y] = [v[n][i], v[n][j]]; v[n][i] = k * x - s * y; v[n][j] = s * x + k * y; }
  }
  const e = [0, 1, 2].sort((a, b) => m[a][a] - m[b][b]); const pick = which === 'max' ? e[2] : e[0];
  return { c, d: unit(v.map((row) => row[pick])), spread: e.map((i) => m[i][i]) };
}
const fitPlane = (pts) => {
  const s = scatterAxis(pts, 'min');
  if (s.spread[1] < 1e-6 * Math.max(1, s.spread[2])) throw new Error('the points are in one line, so they do not define a plane');
  return { p: s.c, d: up(s.d) };
};
const up = (d) => { const i = d.findIndex((v) => Math.abs(v) > 1e-6); const big = [2, 1, 0].find((k) => Math.abs(d[k]) > 0.5) ?? i; return d[big] < 0 ? d.map((v) => -v) : d; };
function solveSphereOrCircle(rows, rhs) { // least squares by the normal equations
  const n = rows[0].length; const a = Array.from({ length: n }, (_, i) => [...Array.from({ length: n }, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0)), rows.reduce((s, r, k) => s + r[i] * rhs[k], 0)]);
  for (let i = 0; i < n; i++) {
    const p = a.slice(i).reduce((b, _, k) => (Math.abs(a[i + k][i]) > Math.abs(a[b][i]) ? i + k : b), i);
    [a[i], a[p]] = [a[p], a[i]];
    if (Math.abs(a[i][i]) < 1e-9) throw new Error('the points do not define this shape');
    for (let k = 0; k < n; k++) if (k !== i) { const f = a[k][i] / a[i][i]; for (let j = i; j <= n; j++) a[k][j] -= f * a[i][j]; }
  }
  return a.map((r, i) => r[n] / r[i]);
}

// ---------------------------------------------------------------- constructions
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const pointsOf = (gs) => { const p = gs.map(pointOf); need(p.every(Boolean), 'this uses points, circles, spheres or slots'); return p; };
const round = (g) => (g.kind === 'cone' ? { ...g } : null);
const coneRadius = (g, h) => Math.abs(h) * Math.tan((g.angle / 2) / DEG); // h = distance from the apex

const flip = (d, like) => (dot(d, like) < 0 ? d.map((v) => -v) : d);
const isCoaxial = (a, b) => Math.abs(dot(a.d, b.d)) > PARALLEL && len(sub(b.p, foot(b.p, a))) < 1e-3;
const pickOf = (list, which) => { need(list.length, 'they do not meet'); const q = list[Math.max(0, Math.min(list.length, Number(which) || 1) - 1)]; return q; };
const turn = (v, k, deg) => { const a = deg / DEG; const c = Math.cos(a); const s = Math.sin(a); return add(add(v.map((x) => x * c), cross(k, v), s), k, dot(k, v) * (1 - c)); };
// Applies a movement to a whole feature: P moves points, D turns directions.
function moved(g, P, D) {
  const out = { ...g, p: P(g.p) };
  for (const k of ['d', 'u', 'normal']) if (g[k]) out[k] = D(g[k]);
  for (const k of ['a', 'b', 'apex']) if (g[k]) out[k] = P(g[k]);
  if (g.pts) out.pts = g.pts.map(P);
  return out;
}
function flatPair(a, b) { // plane shared by two circles, with circle centres in it
  need(a.kind === 'circle' && b.kind === 'circle', 'this needs two circles'); need(Math.abs(dot(a.d, b.d)) > PARALLEL && Math.abs(dot(sub(b.p, a.p), a.d)) < 0.01, 'the circles are not in one plane. Project one first');
  const w = sub(b.p, a.p); const gap = len(w); need(gap > 1e-6, 'the circles have the same centre'); const u = unit(w); return { u, v: cross(a.d, u), gap };
}
const throughLines = (a, b) => { // plane that holds two lines
  const n = Math.abs(dot(a.d, b.d)) > PARALLEL ? cross(a.d, sub(b.p, a.p)) : cross(a.d, b.d); return planeAt(mid(a.p, b.p), unit(n));
};
const SOLUTION = (n) => ['Solution', '1', Array.from({ length: n }, (_, i) => [String(i + 1), String(i + 1)])];
const XYZ = (p) => [p.x, p.y, p.z]; const IJK = (p) => unit([p.i, p.j, p.k]);
const AT = { x: ['X', 0], y: ['Y', 0], z: ['Z', 0] }; const TO = { i: ['I', 0], j: ['J', 0], k: ['K', 1] };

// count: [min, max] inputs. params: numbers the user types. solve gives the nominal geometry.
export const OPS = {
  intersect: { label: 'Intersection', count: [2, 3], params: { which: SOLUTION(2) }, solve: (gs, { which } = {}) => {
    const planes = gs.map(planeOf);
    if (gs.length === 3) { need(planes.every(Boolean), 'an intersection of three needs three planes'); return { kind: 'point', p: linePlane(planePlane(planes[0], planes[1], planes[0].p), planes[2]) }; }
    const [a, b] = gs;
    if (planes[0] && planes[1]) { const l = planePlane(planes[0], planes[1], mid(a.p, b.p)); return lineThrough(l.p, l.d); }
    const [pl, o] = planes[0] ? [a, b] : [b, a];
    if (planeOf(pl)) {
      if (o.kind === 'circle') { // two points where the plane cuts the circle
        const l = planePlane(pl, { p: o.p, d: o.d }, o.p); const h = len(sub(l.p, o.p)); need(h < o.r - 1e-6, 'the plane does not cut the circle');
        const t = Math.sqrt(o.r ** 2 - h ** 2); return { kind: 'point', p: pickOf([add(l.p, l.d, t), add(l.p, l.d, -t)], which) };
      }
      if (o.kind === 'sphere') {
        const c = drop(o.p, pl); const h = len(sub(c, o.p)); need(h < o.r - 1e-6, 'the plane does not cut the sphere');
        return { kind: 'circle', p: c, d: pl.d, r: Math.sqrt(o.r ** 2 - h ** 2) };
      }
      const ax = axisOf(o); need(ax, 'choose a plane with a plane, an axis, a cylinder, a cone or a sphere');
      const p = linePlane(ax, pl);
      if (o.kind !== 'line' && Math.abs(dot(ax.d, pl.d)) > PARALLEL) {
        const r = o.kind === 'cylinder' ? o.r : coneRadius(o, dot(sub(p, o.apex), o.d)); need(r > 1e-6, 'the plane passes through the tip of the cone');
        return { kind: 'circle', p, d: ax.d, r, inner: o.inner };
      }
      if (o.kind === 'cylinder') { const k = Math.abs(dot(ax.d, pl.d)); return { kind: 'ellipse', p, d: pl.d, u: unit(sub(ax.d, pl.d.map((v) => v * dot(ax.d, pl.d)))), r: o.r / k, r2: o.r }; }
      return { kind: 'point', p };
    }
    if (a.kind === 'circle' && b.kind === 'circle') {
      const { u, v, gap } = flatPair(a, b); const x = (gap ** 2 + a.r ** 2 - b.r ** 2) / (2 * gap); const y2 = a.r ** 2 - x ** 2; need(y2 > -1e-9, 'the circles do not meet');
      const y = Math.sqrt(Math.max(0, y2)); return { kind: 'point', p: pickOf([y, -y].map((k) => add(add(a.p, u, x), v, k)), which) };
    }
    const solids = [a, b].filter((g) => ['cylinder', 'cone'].includes(g.kind));
    if (solids.length === 2 && isCoaxial(a, b) && solids.some((g) => g.kind === 'cone')) { // the edge between two coaxial features
      const [k, o] = a.kind === 'cone' ? [a, b] : [b, a]; const t = Math.tan((k.angle / 2) / DEG); let h;
      if (o.kind === 'cylinder') h = o.r / t;
      else { const s = dot(sub(o.apex, k.apex), k.d); const e = dot(k.d, o.d) > 0 ? 1 : -1; const q = Math.tan((o.angle / 2) / DEG); need(Math.abs(t - e * q) > 1e-9, 'the cones do not meet'); h = (-e * q * s) / (t - e * q); need(h > 1e-9 && e * (h - s) > 1e-9, 'the cones do not meet'); }
      return { kind: 'circle', p: add(k.apex, k.d, h), d: k.d, r: h * t, inner: k.inner };
    }
    const curved = [a, b].find((g) => ['sphere', 'circle'].includes(g.kind)) || (solids.length === 1 && [a, b].some((g) => g.kind === 'line') ? solids[0] : null); const other = curved === a ? b : a;
    if (curved && axisOf(other)) { // a line through a sphere, a circle or a cylinder wall: two points
      const l = axisOf(other); let o = curved.p; let d = l.d; let p0 = l.p;
      if (curved.kind === 'circle') need(Math.abs(dot(l.d, curved.d)) < 1e-6 && Math.abs(dot(sub(l.p, curved.p), curved.d)) < 0.01, 'the line is not in the plane of the circle');
      need(curved.kind !== 'cone', 'a line with a cone is not available, use the cone with a plane');
      if (curved.kind === 'cylinder') { const f = (v) => sub(v, curved.d.map((x) => x * dot(v, curved.d))); d = f(l.d); p0 = f(l.p); o = f(curved.p); need(len(d) > 1e-6, 'the line is parallel to the cylinder'); }
      const w = sub(p0, o); const A = dot(d, d); const B = dot(w, d); const Q = B * B - A * (dot(w, w) - curved.r ** 2); need(Q >= -1e-9, 'the line misses it');
      const e = Math.sqrt(Math.max(0, Q)); return { kind: 'point', p: pickOf([(-B + e) / A, (-B - e) / A].map((t) => add(l.p, l.d, t)), which) };
    }
    const [m, n] = [axisOf(a), axisOf(b)]; need(m && n, 'these two features have no intersection here');
    const [p, q] = between(m, n); return { kind: 'point', p: mid(p, q), gap: len(sub(p, q)) };
  } },
  symmetry: { label: 'Symmetry (middle)', count: [2, 2], solve: ([a, b]) => {
    const [pa, pb] = [planeOf(a), planeOf(b)];
    if (pa && pb) {
      const s = dot(pa.d, pb.d) < 0 ? -1 : 1; const size = Math.max(pa.size || 30, pb.size || 30);
      if (Math.abs(dot(pa.d, pb.d)) > PARALLEL) return planeAt(mid(pa.p, drop(pa.p, pb)), pa.d, size);
      const l = planePlane(pa, pb, mid(pa.p, pb.p)); return planeAt(l.p, unit(add(pa.d, pb.d, s)), size);
    }
    const [p, q] = [pointOf(a), pointOf(b)];
    if (p && q) return { kind: 'point', p: mid(p, q) };
    const [m, n] = [axisOf(a), axisOf(b)]; need(m && n, 'choose two planes, two axes or two points');
    if (Math.abs(dot(m.d, n.d)) > PARALLEL) return lineThrough(mid(m.p, foot(m.p, n)), m.d);
    const [x, y] = between(m, n); return lineThrough(mid(x, y), unit(add(m.d, n.d, dot(m.d, n.d) < 0 ? -1 : 1)));
  } },
  project: { label: 'Projection', count: [2, 2], solve: ([a, b]) => { // the first feature onto the second
    const pl = planeOf(b); const p = pointOf(a);
    if (pl) {
      if (a.kind === 'circle' && Math.abs(dot(a.d, pl.d)) > PARALLEL) return { ...a, p: drop(a.p, pl) };
      if (p) return { kind: 'point', p: drop(p, pl) };
      const ax = axisOf(a); need(ax, 'choose a point, circle or axis, then a plane or an axis');
      if (Math.abs(dot(ax.d, pl.d)) > PARALLEL) return { kind: 'point', p: linePlane(ax, pl) };
      return lineThrough(drop(ax.p, pl), unit(sub(ax.d, pl.d.map((v) => v * dot(ax.d, pl.d)))));
    }
    const ax = axisOf(b); need(ax && p, 'choose a point, circle or axis, then a plane or an axis');
    return { kind: 'point', p: foot(p, ax) };
  } },
  fitline: { label: 'Best-fit line', count: [2, 99], solve: (gs) => {
    const pts = pointsOf(gs); const s = scatterAxis(pts, 'max'); need(s.spread[2] > 1e-9, 'the points are in the same place');
    const t = pts.map((p) => dot(sub(p, s.c), s.d)); const d = s.d; return { kind: 'line', p: s.c, d, a: add(s.c, d, Math.min(...t)), b: add(s.c, d, Math.max(...t)) };
  } },
  fitcircle: { label: 'Best-fit circle', count: [3, 99], solve: (gs) => { // for example a bolt circle
    const pts = pointsOf(gs); const pl = fitPlane(pts); const u = perp(pl.d); const v = cross(pl.d, u);
    const xy = pts.map((p) => [dot(sub(p, pl.p), u), dot(sub(p, pl.p), v)]);
    const [x, y, k] = solveSphereOrCircle(xy.map((q) => [2 * q[0], 2 * q[1], 1]), xy.map((q) => q[0] ** 2 + q[1] ** 2));
    return { kind: 'circle', p: add(add(pl.p, u, x), v, y), d: pl.d, r: Math.sqrt(k + x * x + y * y) };
  } },
  fitplane: { label: 'Best-fit plane', count: [3, 99], solve: (gs) => { const pts = pointsOf(gs); const pl = fitPlane(pts); return planeAt(pl.p, pl.d, 2 * Math.max(...pts.map((p) => len(sub(p, pl.p))))); } },
  fitsphere: { label: 'Best-fit sphere', count: [4, 99], solve: (gs) => {
    const pts = pointsOf(gs); const c = mean(pts); const q = pts.map((p) => sub(p, c));
    const [x, y, z, k] = solveSphereOrCircle(q.map((p) => [...p.map((v) => 2 * v), 1]), q.map((p) => dot(p, p)));
    return { kind: 'sphere', p: add(c, [x, y, z]), r: Math.sqrt(k + x * x + y * y + z * z) };
  } },
  parallel: { label: 'Parallel through', count: [2, 2], solve: ([a, b]) => { // same direction as the first, through the second
    const p = pointOf(b); need(p, 'choose a plane or axis, then a point, circle or sphere');
    if (planeOf(a)) return planeAt(p, a.d, a.size); const ax = axisOf(a); need(ax, 'choose a plane or axis, then a point, circle or sphere'); return lineThrough(p, ax.d);
  } },
  perpendicular: { label: 'Perpendicular through', count: [2, 2], solve: ([a, b]) => {
    const p = pointOf(b); need(p, 'choose a plane or axis, then a point, circle or sphere');
    if (planeOf(a)) return lineThrough(p, a.d); const ax = axisOf(a); need(ax, 'choose a plane or axis, then a point, circle or sphere'); return planeAt(p, ax.d);
  } },
  average: { label: 'Average', count: [2, 99], solve: (gs) => { // the mean of features of one kind
    const k = gs[0].kind; need(gs.every((g) => g.kind === k) && !['curve', 'surface', 'slot', 'ellipse'].includes(k), 'choose features of the same kind'); const p = mean(gs.map((g) => g.p)); const out = { ...gs[0], p };
    if (gs[0].d) { need(gs.every((g) => Math.abs(dot(g.d, gs[0].d)) > 0.5), 'their directions are too different'); out.d = unit(gs.reduce((s, g) => add(s, flip(g.d, gs[0].d)), [0, 0, 0])); }
    for (const f of ['r', 'angle', 'size', 'h0', 'h1']) if (gs.every((g) => g[f] !== undefined)) out[f] = gs.reduce((s, g) => s + g[f], 0) / gs.length;
    if (k === 'line') return { kind: 'line', p, d: out.d, a: add(p, out.d, -len(sub(gs[0].b, gs[0].a)) / 2), b: add(p, out.d, len(sub(gs[0].b, gs[0].a)) / 2) };
    if (k === 'plane') return planeAt(p, out.d, out.size); if (k === 'cone') out.apex = add(p, out.d, -out.r / Math.tan((out.angle / 2) / DEG)); return out;
  } },
  fitcylinder: { label: 'Cylinder from circles', count: [2, 99], solve: (gs) => {
    need(gs.every((g) => g.kind === 'circle'), 'choose circles on the same axis'); const l = OPS.fitline.solve(gs); const d = flip(l.d, gs[0].d); need(dot(d, gs[0].d) > 0.9, 'the circles are not on one axis');
    const t = gs.map((g) => dot(sub(g.p, l.p), d)); const r = gs.reduce((s, g) => s + g.r, 0) / gs.length; need(gs.every((g) => Math.abs(g.r - r) < 0.02 * r + 0.05), 'the circles have different diameters. Make a cone instead');
    return { kind: 'cylinder', p: l.p, d, r, h0: Math.min(...t), h1: Math.max(...t), inner: gs[0].inner };
  } },
  fitcone: { label: 'Cone from circles', count: [2, 99], solve: (gs) => {
    need(gs.every((g) => g.kind === 'circle'), 'choose circles on the same axis'); const l = OPS.fitline.solve(gs); let { d } = l; need(Math.abs(dot(d, gs[0].d)) > 0.9, 'the circles are not on one axis');
    let t = gs.map((g) => dot(sub(g.p, l.p), d)); const r = gs.reduce((s, g) => s + g.r, 0) / gs.length; let k = gs.reduce((s, g, i) => s + t[i] * (g.r - r), 0) / t.reduce((s, v) => s + v * v, 0);
    need(Math.abs(k) > 1e-6, 'the circles have the same diameter. Make a cylinder instead'); if (k < 0) { d = d.map((v) => -v); t = t.map((v) => -v); k = -k; }
    return { kind: 'cone', p: l.p, d, r, angle: 2 * Math.atan(k) * DEG, apex: add(l.p, d, -r / k), h0: Math.min(...t), h1: Math.max(...t), inner: gs[0].inner };
  } },
  twolines: { label: 'Plane through two axes', count: [2, 2], solve: ([a, b]) => { const [m, n] = [axisOf(a), axisOf(b)]; need(m && n, 'choose two lines or axes'); return throughLines(m, n); } },
  pointline: { label: 'Plane through point and axis', count: [2, 2], solve: ([a, b]) => { const p = pointOf(a) || pointOf(b); const l = axisOf(a) || axisOf(b); need(p && l, 'choose a point and an axis'); return planeAt(p, unit(cross(l.d, sub(p, l.p)))); } },
  square: { label: 'Plane through axis, square to plane', count: [2, 2], solve: ([a, b]) => { const pl = planeOf(a) || planeOf(b); const l = axisOf(a) || axisOf(b); need(pl && l, 'choose an axis and a plane'); return planeAt(l.p, unit(cross(l.d, pl.d)), pl.size); } },
  tilt: { label: 'Plane at an angle', count: [2, 2], params: { angle: ['Angle °', 45] }, solve: ([a, b], { angle }) => { const pl = planeOf(a) || planeOf(b); const l = axisOf(a) || axisOf(b); need(pl && l, 'choose a plane and an axis to turn it around'); return planeAt(l.p, unit(turn(pl.d, l.d, angle)), pl.size); } },
  dropline: { label: 'Perpendicular from point to axis', count: [2, 2], solve: ([a, b]) => { const p = pointOf(a) || pointOf(b); const l = axisOf(a) || axisOf(b); need(p && l, 'choose a point and an axis'); const q = foot(p, l); return { kind: 'line', p: mid(p, q), d: unit(sub(q, p)), a: p, b: q }; } },
  tangent: { label: 'Tangent line', count: [2, 2], params: { which: SOLUTION(4) }, solve: ([a, b], { which }) => { // point and circle: 2 solutions; two circles: 2 outer, then 2 inner
    const ps = [a, b].find((g) => g.kind === 'point'); let c = [a, b].filter((g) => g.kind === 'circle'); need(c.length === 2 || (ps && c.length === 1), 'choose two circles, or a point and a circle');
    if (ps) c = [{ kind: 'circle', p: ps.p, d: c[0].d, r: 0 }, c[0]]; const { u, v, gap } = flatPair(c[0], c[1]); const out = [];
    for (const [e, n] of ps ? [[1, 1], [1, -1]] : [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { // n·w = r at both circles, e flips the second side
      const k = (c[0].r - e * c[1].r) / gap; if (Math.abs(k) >= 1) continue; const w = add(u.map((x) => x * k), v, n * Math.sqrt(1 - k * k));
      const p = add(c[0].p, w, c[0].r); const q = add(c[1].p, w, e * c[1].r); if (len(sub(q, p)) > 1e-9) out.push({ kind: 'line', p: mid(p, q), d: unit(sub(q, p)), a: p, b: q });
    }
    need(out.length, 'there is no tangent, one is inside the other'); return pickOf(out, which);
  } },
  tangentcircle: { label: 'Circle fitted between two lines', count: [2, 2], params: { diameter: ['Diameter', 10], which: SOLUTION(4) }, solve: ([a, b], { diameter, which }) => {
    const [m, n] = [a, b].map((g) => (g.kind === 'line' ? g : null)); need(m && n, 'choose two lines in one plane'); need(diameter > 0, 'the diameter must be more than zero'); const [p, q] = between(m, n); need(len(sub(p, q)) < 0.01, 'the lines are not in one plane');
    const x = mid(p, q); const e = flip(n.d, m.d); const half = Math.acos(Math.min(1, dot(m.d, e))) / 2; const u = unit(add(m.d, e)); const v = unit(sub(m.d, e)); const r = diameter / 2;
    return { kind: 'circle', p: pickOf([[u, 1, half], [u, -1, half], [v, 1, Math.PI / 2 - half], [v, -1, Math.PI / 2 - half]].map(([w, k, h]) => add(x, w, (k * r) / Math.sin(h))), which), d: unit(cross(m.d, e)), r };
  } },
  conesphere: { label: 'Ball in cone', count: [1, 1], params: { diameter: ['Ball diameter', 10] }, solve: ([a], { diameter }) => { need(round(a), 'this needs a cone'); need(diameter > 0, 'the diameter must be more than zero'); return { kind: 'sphere', p: add(a.apex, a.d, diameter / 2 / Math.sin((a.angle / 2) / DEG)), r: diameter / 2 }; } },
  conedistance: { label: 'Cone at distance from tip', count: [1, 1], params: { distance: ['Distance', 20] }, solve: ([a], { distance }) => { need(round(a), 'this needs a cone'); need(distance > 0, 'the distance must be more than zero'); return { kind: 'circle', p: add(a.apex, a.d, distance), d: a.d, r: coneRadius(a, distance), inner: a.inner }; } },
  endcircle: { label: 'End circle', count: [1, 1], params: { end: ['End', '1', [['1', 'First end'], ['2', 'Second end']]] }, solve: ([a], { end }) => {
    need(['cylinder', 'cone'].includes(a.kind) && a.h1 !== undefined, 'this needs a cylinder or cone'); const p = add(a.p, a.d, Number(end) === 2 ? a.h1 : a.h0); return { kind: 'circle', p, d: a.d, r: a.kind === 'cone' ? coneRadius(a, dot(sub(p, a.apex), a.d)) : a.r, inner: a.inner };
  } },
  along: { label: 'Point along line', count: [1, 1], params: { distance: ['From the start', 10] }, solve: ([a], { distance }) => { need(a.kind === 'line', 'this needs a line'); return { kind: 'point', p: add(a.a, unit(sub(a.b, a.a)), distance) }; } },
  extreme: { label: 'Lowest or highest', count: [2, 99], params: { axis: ['By', 'Z', [['X', 'X'], ['Y', 'Y'], ['Z', 'Z'], ['r', 'Diameter']]], side: ['Take', 'max', [['max', 'Highest'], ['min', 'Lowest']]] }, solve: (gs, { axis, side }) => {
    const v = gs.map((g) => (axis === 'r' ? g.r : g.p['XYZ'.indexOf(axis)])); need(v.every((x) => x !== undefined), 'not all of them have a diameter'); return { ...gs[v.indexOf(side === 'min' ? Math.min(...v) : Math.max(...v))] };
  } },
  move: { label: 'Move', count: [1, 1], params: { x: ['Move X', 0], y: ['Move Y', 0], z: ['Move Z', 0] }, solve: ([a], p) => moved(a, (q) => add(q, XYZ(p)), (d) => d) },
  rotate: { label: 'Turn around axis', count: [2, 2], params: { angle: ['Angle °', 90] }, solve: ([a, b], { angle }) => { const l = axisOf(b) || (b.kind === 'circle' ? b : null); need(l, 'choose a feature, then the axis or circle to turn it around'); return moved(a, (q) => add(l.p, turn(sub(q, l.p), l.d, angle)), (d) => turn(d, l.d, angle)); } },
  mirror: { label: 'Mirror', count: [2, 2], solve: ([a, b]) => { const pl = planeOf(b); need(pl, 'choose a feature, then a plane'); return moved(a, (q) => add(q, pl.d, -2 * dot(sub(q, pl.p), pl.d)), (d) => add(d, pl.d, -2 * dot(d, pl.d))); } },
  offset: { label: 'Offset plane', count: [1, 1], params: { distance: ['Offset', 10] }, solve: ([a], { distance }) => { need(planeOf(a), 'an offset needs a plane'); return planeAt(add(a.p, a.d, distance), a.d, a.size); } },
  axis: { label: 'Axis', count: [1, 1], solve: ([a]) => { const x = ['cylinder', 'cone', 'circle', 'ellipse', 'slot'].includes(a.kind) ? a : null; need(x, 'an axis comes from a cylinder, cone or circle'); return a.h1 === undefined ? lineThrough(a.p, a.d) : { kind: 'line', p: a.p, d: a.d, a: add(a.p, a.d, a.h0), b: add(a.p, a.d, a.h1) }; } },
  center: { label: 'Centre point', count: [1, 1], solve: ([a]) => { need(['circle', 'sphere', 'ellipse', 'slot', 'curve', 'surface', 'plane'].includes(a.kind), 'this has no centre'); return { kind: 'point', p: a.p }; } },
  coneat: { label: 'Cone at diameter', count: [1, 1], params: { diameter: ['Diameter', 20] }, solve: ([a], { diameter }) => {
    need(round(a), 'this needs a cone'); need(diameter > 0, 'the diameter must be more than zero');
    return { kind: 'circle', p: add(a.apex, a.d, diameter / 2 / Math.tan((a.angle / 2) / DEG)), d: a.d, r: diameter / 2, inner: a.inner };
  } },
  apex: { label: 'Cone tip', count: [1, 1], solve: ([a]) => { need(round(a), 'this needs a cone'); return { kind: 'point', p: a.apex }; } },
  theoretical: { label: 'Theoretical point', count: [0, 0], params: AT, solve: (_, p) => ({ kind: 'point', p: XYZ(p) }) },
  theoline: { label: 'Theoretical line', count: [0, 0], params: { ...AT, ...TO, length: ['Length', 30] }, solve: (_, p) => lineThrough(XYZ(p), IJK(p), p.length / 2) },
  theoplane: { label: 'Theoretical plane', count: [0, 0], params: { ...AT, ...TO }, solve: (_, p) => planeAt(XYZ(p), IJK(p)) },
  theocircle: { label: 'Theoretical circle', count: [0, 0], params: { ...AT, ...TO, diameter: ['Diameter', 10] }, solve: (_, p) => { need(p.diameter > 0, 'the diameter must be more than zero'); return { kind: 'circle', p: XYZ(p), d: IJK(p), r: p.diameter / 2 }; } },
  theocylinder: { label: 'Theoretical cylinder', count: [0, 0], params: { ...AT, ...TO, diameter: ['Diameter', 10], length: ['Length', 20] }, solve: (_, p) => { need(p.diameter > 0 && p.length > 0, 'the sizes must be more than zero'); return { kind: 'cylinder', p: XYZ(p), d: IJK(p), r: p.diameter / 2, h0: -p.length / 2, h1: p.length / 2 }; } },
  theosphere: { label: 'Theoretical sphere', count: [0, 0], params: { ...AT, diameter: ['Diameter', 10] }, solve: (_, p) => { need(p.diameter > 0, 'the diameter must be more than zero'); return { kind: 'sphere', p: XYZ(p), r: p.diameter / 2 }; } },
};

export const isMeasured = (f) => !f.op;
export const featureById = (project, id) => project.features.find((f) => f.id === id);

// Nominal geometry of a feature. Constructed features are solved again from their parents each time.
export function geometryOf(project, id, busy = new Set()) {
  const f = featureById(project, id);
  if (!f) throw new Error('one of its features no longer exists');
  if (!f.op) return f.geometry;
  if (busy.has(id)) throw new Error('it depends on itself');
  busy.add(id);
  const g = OPS[f.op].solve(f.from.map((x) => geometryOf(project, x, new Set(busy))), f.params || {});
  return g;
}
export const tryGeometry = (project, id) => { try { return { geometry: geometryOf(project, id) }; } catch (e) { return { error: e.message }; } };

export const ORDERED = ['project', 'parallel', 'perpendicular', 'rotate', 'mirror'];
// Every construction that works for the chosen features, in both orders where the order matters.
export function possibleConstructions(project, ids) {
  const gs = ids.map((id) => tryGeometry(project, id).geometry); const out = [];
  if (gs.some((g) => !g)) return out;
  for (const [op, o] of Object.entries(OPS)) {
    if (ids.length < o.count[0] || ids.length > o.count[1]) continue;
    const params = Object.fromEntries(Object.entries(o.params || {}).map(([k, v]) => [k, v[1]]));
    const orders = ORDERED.includes(op) && ids.length === 2 ? [[0, 1], [1, 0]] : [ids.map((_, i) => i)];
    for (const order of orders) { try { const g = o.solve(order.map((i) => gs[i]), params); if (g.p.every(Number.isFinite)) out.push({ op, from: order.map((i) => ids[i]), kind: g.kind, params }); } catch { /* not for these features */ } }
  }
  return out;
}

export function dependents(project, id) {
  return [...project.features.filter((f) => f.from?.includes(id)).map((f) => f.name),
    ...project.characteristics.filter((c) => [...c.features, ...c.features2].includes(id)).map((c) => charLabel(c)),
    ...Object.entries(project.datums).filter(([, d]) => d.featureId === id).map(([l]) => `Datum ${l}`), ...(project.systems || []).filter((x) => systemFeatures(x).includes(id)).map((x) => `coordinate system ${x.name}`)];
}
// Everything that has to go or change when these features are deleted. Characteristics on several features only lose the deleted ones.
export function removal(project, ids) {
  const gone = new Set(ids); let n; do { n = gone.size; for (const f of project.features) if (f.from?.some((x) => gone.has(x))) gone.add(f.id); } while (gone.size > n);
  const chars = []; const shorter = [];
  for (const c of project.characteristics) {
    const all = [...c.features, ...c.features2]; if (!all.some((x) => gone.has(x))) continue;
    if (!CHARS[c.kind].two && c.features.some((x) => !gone.has(x))) shorter.push(c); else chars.push(c);
  }
  return { features: project.features.filter((f) => gone.has(f.id)), chars, shorter, datums: Object.keys(project.datums).filter((l) => gone.has(project.datums[l].featureId)), systems: (project.systems || []).filter((x) => systemFeatures(x).some((f) => gone.has(f))) };
}
export function rootFaces(project, id) { // the CAD faces behind a feature, also through constructions
  const f = featureById(project, id); if (!f) return [];
  return [...new Set(f.op ? f.from.flatMap((x) => rootFaces(project, x)) : f.faces)];
}

// ---------------------------------------------------------------- coordinate systems
// The way CMM software sets a base alignment: one feature gives the first direction, a second one turns the part around it,
// and each of X, Y and Z gets its zero from a feature. Geometry is always stored in the CAD system; a frame converts it.
// system: { id, name, spatial: { featureId, axis: '+Z' }, planar: { featureId, axis: '+X' }, origin: { x, y, z: featureId or '' }, rotate: [{ axis: 'X', deg }], shift: [x, y, z], turn }
// rotate turns the axes about their own zero, one step after the other. shift then moves the zero along the turned axes. Without a first feature it starts from the CAD axes.
const unitAxis = (k) => [0, 1, 2].map((i) => (i === k ? 1 : 0)); const axisIndex = (a) => 'XYZ'.indexOf(a[1]); const axisSign = (a) => (a[0] === '-' ? -1 : 1);
export const SYSTEM_DIR = ['plane', 'line', 'cylinder', 'cone', 'circle', 'slot']; export const SYSTEM_ZERO = ['plane', 'line', 'cylinder', 'cone', 'point', 'circle', 'sphere', 'slot', 'ellipse'];
const zeroOf = (g, k) => { // n and p of the plane n.x = n.p that this geometry fixes along the direction k; null when it does not fix it
  if (g.kind === 'plane') return Math.abs(dot(g.d, k)) > 0.1 ? { n: g.d, p: g.p } : null;
  if (['line', 'cylinder', 'cone'].includes(g.kind)) { const n = sub(k, g.d.map((v) => v * dot(g.d, k))); return len(n) > 0.1 ? { n: unit(n), p: g.p } : null; }
  return { n: k, p: g.p };
};
// Turns the axes in place by deg around their axis k, counterclockwise when it points at you.
const turnAxes = (ax, k, deg) => { const t = deg / DEG; const [i, j] = [(k + 1) % 3, (k + 2) % 3]; const [a, b] = [ax[i], ax[j]]; ax[i] = add(a.map((v) => v * Math.cos(t)), b, Math.sin(t)); ax[j] = add(b.map((v) => v * Math.cos(t)), a, -Math.sin(t)); };
function systemAxes(sys, g) { // from the first and second feature
  const d1 = dirOf(g(sys.spatial.featureId)); need(d1, 'the first direction needs a plane or an axis');
  const k1 = axisIndex(sys.spatial.axis); const ax = []; ax[k1] = d1.map((v) => v * axisSign(sys.spatial.axis));
  let k2; let d2;
  if (sys.planar?.featureId) {
    k2 = axisIndex(sys.planar.axis); d2 = dirOf(g(sys.planar.featureId)); need(d2, 'the second direction needs a plane or an axis'); d2 = d2.map((v) => v * axisSign(sys.planar.axis));
    need(k2 !== k1, 'the two directions are set to the same axis');
  } else { k2 = [0, 1, 2].filter((k) => k !== k1).sort((a, b) => Math.abs(ax[k1][a]) - Math.abs(ax[k1][b]))[0]; d2 = unitAxis(k2); }
  const flat = sub(d2, ax[k1].map((v) => v * dot(d2, ax[k1]))); need(len(flat) > 0.05, 'the second feature points the same way as the first. Choose one that crosses it, for example a line through two holes');
  ax[k2] = unit(flat); const k3 = 3 - k1 - k2; ax[k3] = cross(ax[(k3 + 1) % 3], ax[(k3 + 2) % 3]);
  if (sys.turn) turnAxes(ax, k1, sys.turn); return ax;
}
export function systemFrame(project, sys) { // { o, x, y, z } in CAD coordinates; throws a plain message when it is not complete
  const g = (id) => { const f = featureById(project, id); need(f, 'one of its features no longer exists'); return geometryOf(project, id); };
  const ax = sys.spatial?.featureId ? systemAxes(sys, g) : [0, 1, 2].map(unitAxis);
  const rows = [0, 1, 2].map((k) => { const id = sys.origin?.['xyz'[k]]; if (!id) return { n: ax[k], p: [0, 0, 0] }; const z = zeroOf(g(id), ax[k]); need(z, `${featureById(project, id).name} runs along ${'XYZ'[k]}, so it cannot give the zero of ${'XYZ'[k]}`); return z; });
  const [a, b, c] = rows.map((q) => q.n); const v = rows.map((q) => dot(q.n, q.p)); const det = dot(a, cross(b, c)); need(Math.abs(det) > 1e-3, 'the zero features do not fix one point');
  let o = [0, 1, 2].map((i) => (v[0] * cross(b, c)[i] + v[1] * cross(c, a)[i] + v[2] * cross(a, b)[i]) / det);
  for (const r of sys.rotate || []) turnAxes(ax, 'XYZ'.indexOf(r.axis), Number(r.deg) || 0);
  (sys.shift || []).forEach((e, k) => { o = add(o, ax[k], Number(e) || 0); });
  return { o, x: ax[0], y: ax[1], z: ax[2] };
}
export const toFrame = (f, p) => { if (!f) return p; const w = sub(p, f.o); return [dot(w, f.x), dot(w, f.y), dot(w, f.z)]; };
export const dirToFrame = (f, d) => (f ? [dot(d, f.x), dot(d, f.y), dot(d, f.z)] : d);
export const systemById = (project, id) => (project.systems || []).find((x) => x.id === id) || null;
// The system a characteristic is reported in: its own choice, or the project's. null is the CAD system.
export const systemOf = (project, c) => { const id = c?.system || project.system; return id && id !== 'cad' ? systemById(project, id) : null; };
export const frameOf = (project, c) => { const s = systemOf(project, c); return s ? systemFrame(project, s) : null; };
export const tryFrame = (project, c) => { try { return { frame: frameOf(project, c) }; } catch (e) { return { frame: null, error: e.message }; } };
const nearest = (d) => { const k = [0, 1, 2].reduce((m, i) => (Math.abs(d[i]) > Math.abs(d[m]) ? i : m), 0); return { k, axis: `${d[k] < 0 ? '-' : '+'}${'XYZ'[k]}` }; };
// A system from features in order of importance, as datums A, B and C work. The axes stay close to the CAD axes.
export function systemFrom(ids, project, name) {
  const gs = ids.map((id) => ({ id, g: geometryOf(project, id) })); const first = gs[0]; const d1 = dirOf(first.g); need(d1, 'the first one must be a plane or an axis'); const a1 = nearest(d1);
  const second = gs.slice(1).find((x) => dirOf(x.g) && Math.abs(dot(dirOf(x.g), d1)) < 0.9); let planar = { featureId: '', axis: '+X' };
  if (second) { const q = dirOf(second.g); const flat = sub(q, d1.map((v) => v * dot(q, d1))); flat[a1.k] = 0; planar = { featureId: second.id, axis: nearest(flat).axis }; } else planar.axis = a1.k === 0 ? '+Y' : '+X';
  const sys = { id: '', name, spatial: { featureId: first.id, axis: a1.axis }, planar, origin: { x: '', y: '', z: '' }, shift: [0, 0, 0], turn: 0 }; const f = systemFrame(project, sys);
  for (const k of ['x', 'y', 'z']) { const hit = gs.find((x) => { const z = SYSTEM_ZERO.includes(x.g.kind) && zeroOf(x.g, f[k]); return z && Math.abs(dot(z.n, f[k])) > 0.7; }); sys.origin[k] = hit?.id || ''; }
  systemFrame(project, sys); return sys;
}
export const systemFeatures = (sys) => [...new Set([sys.spatial?.featureId, sys.planar?.featureId, ...Object.values(sys.origin || {})].filter(Boolean))];

// ---------------------------------------------------------------- characteristics
const ROUND = ['circle', 'cylinder', 'sphere'];
const ANY_DIR = ['plane', 'line', 'cylinder', 'cone', 'circle', 'slot'];
const PLACE = ['point', 'circle', 'sphere', 'cylinder', 'cone', 'line', 'plane', 'slot', 'ellipse'];
// on: geometry it can be built on. two: needs a second feature. datum: 'none' | 'optional' | 'required'.
export const CHARS = {
  diameter: { label: 'Diameter', symbol: 'Ø', code: 'DIA', on: ROUND },
  radius: { label: 'Radius', symbol: 'R', code: 'RAD', on: ROUND },
  distance: { label: 'Distance', symbol: '↔', code: 'DIST', on: PLACE, two: true },
  angle: { label: 'Angle between', symbol: '∡', code: 'ANG', on: ANY_DIR, two: true },
  coneangle: { label: 'Cone angle', symbol: '∠', code: 'CANG', on: ['cone'] },
  width: { label: 'Slot width', symbol: '⇔', code: 'WID', on: ['slot'] },
  length: { label: 'Length', symbol: '⟷', code: 'LEN', on: ['slot', 'line'] },
  x: { label: 'X position', symbol: '', code: 'X', on: PLACE.filter((k) => k !== 'cone') },
  y: { label: 'Y position', symbol: '', code: 'Y', on: PLACE.filter((k) => k !== 'cone') },
  z: { label: 'Z position', symbol: '', code: 'Z', on: PLACE.filter((k) => k !== 'cone') },
};
CHARS.formula = { label: 'Calculated value', symbol: 'ƒ', code: 'CALC', on: [], calc: true };
const GDT_ON = {
  position: [['circle', 'cylinder', 'sphere', 'point', 'slot'], 'POS'], flatness: [['plane'], 'FLAT'], straightness: [['line', 'cylinder'], 'STR'],
  circularity: [['circle', 'cylinder', 'sphere'], 'RND'], cylindricity: [['cylinder'], 'CYLT'], perpendicularity: [['plane', 'line', 'cylinder', 'cone'], 'PERP'],
  parallelism: [['plane', 'line', 'cylinder', 'cone'], 'PAR'], angularity: [['plane', 'line', 'cylinder', 'cone'], 'ANGL'],
  line_profile: [['curve', 'line'], 'LPRF'], surface_profile: [['plane', 'surface', 'curve', 'point'], 'SPRF'],
  concentricity: [['circle', 'cylinder', 'sphere'], 'CONC'], coaxiality: [['cylinder', 'circle', 'cone', 'line'], 'COAX'], symmetry: [['plane', 'line', 'point', 'slot'], 'SYM'],
  circular_runout: [['circle', 'cylinder', 'plane'], 'CRUN'], total_runout: [['cylinder', 'plane'], 'TRUN'],
};
for (const [k, label, symbol, datum] of GDT_KINDS) CHARS[k] = { label, symbol, datum, gdt: true, on: GDT_ON[k][0], code: GDT_ON[k][1] };

export const newProject = () => ({ version: 1, next: 1, features: [], paths: [], datums: {}, characteristics: [], options: {}, systems: [], system: null });
export const newId = (project, prefix) => `${prefix}${project.next++}`;
const TYPE_NAME = { circle: 'Circle', cylinder: 'Cylinder', cone: 'Cone', plane: 'Plane', sphere: 'Sphere', slot: 'Slot', ellipse: 'Ellipse', line: 'Line', point: 'Point', curve: 'Curve', surface: 'Surface' };
export const typeName = (k) => TYPE_NAME[k] || k;
export function freeName(project, kind, base = typeName(kind)) {
  const used = new Set(project.features.map((f) => f.name)); let i = 1; while (used.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}
export function addFeature(project, f) {
  const out = { id: newId(project, 'F'), name: freeName(project, f.geometry?.kind || f.kind), ...f }; delete out.kind;
  project.features.push(out); return out;
}
export function construct(project, { op, from, params }) {
  const g = OPS[op].solve(from.map((id) => geometryOf(project, id)), params || {});
  return addFeature(project, { type: g.kind, kind: g.kind, op, from: [...from], params: { ...params } });
}
export const newCharacteristic = (project, kind, extra = {}) => {
  const c = { id: newId(project, 'C'), kind, name: '', balloon: null, features: [], features2: [], nominal: '', tolerance: '', axis: 'auto', text: '', reviewed: true, ...(CHARS[kind].calc ? { expr: '' } : {}),
    gdt: CHARS[kind].gdt ? { value: '', dia: ['position', 'concentricity', 'coaxiality'].includes(kind), mod: null, refs: [] } : null, ...extra };
  project.characteristics.push(c); return c;
};
export const charName = (c) => c.name || (c.balloon ? `B${String(c.balloon).padStart(3, '0')}_${CHARS[c.kind].code}` : `${CHARS[c.kind].code}_${c.id.slice(1)}`);
// Several characteristics can share a balloon. The first one holds the balloon's link, so its callout is called b<number>;
// the others have callouts of their own, like characteristics without a balloon.
export const calloutKey = (list, c) => (c.balloon && list.find((x) => x.balloon === c.balloon).id === c.id ? `b${c.balloon}` : `c${c.id}`);
export const charLabel = (c) => `${c.balloon ? `Balloon ${c.balloon} · ` : ''}${CHARS[c.kind].label}`;

// Distance between two features the way it is dimensioned: along a plane normal, square to an axis, or point to point.
export function distanceBetween(a, b, axis = 'auto') {
  const w = sub(b.p, a.p); const k = 'XYZ'.indexOf(axis);
  if (k >= 0) return { value: Math.abs(w[k]), axis, dir: [0, 1, 2].map((i) => (i === k ? 1 : 0)) };
  let dir;
  if (axis === '3D') dir = null;
  else if (a.kind === 'plane') dir = a.d; else if (b.kind === 'plane') dir = b.d;
  else { const l = axisOf(a) || axisOf(b); if (l) { const q = sub(w, l.d.map((v) => v * dot(w, l.d))); dir = len(q) > 1e-9 ? unit(q) : null; } }
  if (!dir) dir = len(w) > 1e-9 ? unit(w) : [1, 0, 0];
  const i = dir.findIndex((v) => Math.abs(v) > 0.99999);
  return { value: Math.abs(dot(w, dir)), axis: i >= 0 ? 'XYZ'[i] : null, dir, straight: Math.abs(Math.abs(dot(w, dir)) - len(w)) < 1e-3 };
}
export const inFrame = (f, g) => (f && g.p ? { ...g, p: toFrame(f, g.p), ...(g.d ? { d: dirToFrame(f, g.d) } : {}) } : g);
export const usesSystem = (c) => ['x', 'y', 'z', 'formula'].includes(c.kind) || (c.kind === 'distance' && ['X', 'Y', 'Z'].includes(c.axis));
const angleOf = (a, b) => { // drawings usually give the angle between a plane and an axis from the surface
  const c = Math.min(1, Math.abs(dot(dirOf(a), dirOf(b)))); const t = Math.acos(c) * DEG;
  return (a.kind === 'plane') !== (b.kind === 'plane') ? 90 - t : t;
};
function formulaValue(project, c, busy = new Set()) {
  if (busy.has(c.id)) throw new Error('the formula uses itself'); const next = new Set(busy).add(c.id);
  return evaluate(c.expr, (name) => {
    const own = project.characteristics.find((x) => charName(x).toLowerCase() === name.toLowerCase()); const cut = own ? -1 : name.lastIndexOf('.'); const [head, part] = cut < 0 ? [name] : [name.slice(0, cut), name.slice(cut + 1)];
    if (part) { const f = project.features.find((x) => x.name.toLowerCase() === head.toLowerCase()); const g = f && tryGeometry(project, f.id).geometry; if (!g) throw new Error(`there is no feature "${head}"`); const at = g.p && toFrame(frameOf(project, c), g.p); return { x: at?.[0], y: at?.[1], z: at?.[2], r: g.r, d: g.r === undefined ? undefined : 2 * g.r, a: g.angle, w: g.width, l: g.length }[part.toLowerCase()]; }
    const o = own; if (!o) throw new Error(`there is no characteristic "${name}"`);
    if (o.kind === 'formula') return formulaValue(project, o, next); return CHARS[o.kind].gdt ? 0 : cadValue(project, o, next); // a perfect part has no form or position error
  }, [...project.characteristics.map(charName), ...project.features.map((f) => f.name)]);
}
// The value in the CAD model, or null for form and position tolerances.
export function cadValue(project, c, busy = new Set()) {
  if (c.kind === 'formula') { try { return formulaValue(project, c, busy); } catch { return null; } }
  const [a, b] = [c.features[0], c.features2[0]].map((id) => (id ? tryGeometry(project, id).geometry : null));
  if (!a) return null;
  if (c.kind === 'diameter') return a.r === undefined ? null : a.r * 2;
  if (c.kind === 'radius') return a.r ?? null;
  if (c.kind === 'coneangle') return a.angle ?? null;
  if (c.kind === 'width') return a.width ?? null;
  if (c.kind === 'length') return a.kind === 'line' ? len(sub(a.b, a.a)) : a.length ?? null;
  const { frame, error } = tryFrame(project, c); if (error && usesSystem(c)) return null;
  if (['x', 'y', 'z'].includes(c.kind)) return a.p ? toFrame(frame, a.p)['xyz'.indexOf(c.kind)] : null;
  if (!b || !a.p || !b.p) return null;
  if (c.kind === 'distance') return distanceBetween(inFrame(frame, a), inFrame(frame, b), c.axis).value;
  if (c.kind === 'angle') return dirOf(a) && dirOf(b) ? angleOf(a, b) : null;
  return null;
}
// What a dimension on the model needs to be drawn, in CAD coordinates. ends: { p, d, kind, faces }, dir: the measured direction.
export function dimensionOf(project, c) {
  const end = (id) => { const g = id && tryGeometry(project, id).geometry; return g ? { kind: g.kind, p: g.p, d: dirOf(g), faces: rootFaces(project, id), made: Boolean(featureById(project, id).op) } : null; };
  const a = end(c.features[0]);
  if (!a) return null;
  const { frame, error } = tryFrame(project, c);
  if (error && usesSystem(c)) return null;
  const axis = (k) => (frame ? frame['xyz'[k]] : [0, 1, 2].map((i) => (i === k ? 1 : 0)));
  const spot = (p) => ({ kind: 'point', p, d: null, faces: [] });
  if (['x', 'y', 'z'].includes(c.kind)) return a.p ? { type: 'linear', kind: c.kind, ends: [spot(frame ? frame.o : [0, 0, 0]), a], dir: axis('xyz'.indexOf(c.kind)) } : null;
  if (c.kind === 'coneangle') return { type: 'cone', kind: c.kind };
  if (c.kind === 'length') { const g = tryGeometry(project, c.features[0]).geometry; return g.kind === 'line' && g.a && g.b ? { type: 'linear', kind: c.kind, ends: [spot(g.a), spot(g.b)], dir: unit(sub(g.b, g.a)) } : null; }
  const b = end(c.features2[0]);
  if (!b || !a.p || !b.p) return null;
  if (c.kind === 'angle') return a.d && b.d ? { type: 'angle', kind: c.kind, ends: [a, b] } : null;
  if (c.kind !== 'distance') return null;
  const k = 'XYZ'.indexOf(c.axis);
  return { type: 'linear', kind: c.kind, ends: [a, b], fixed: k >= 0, dir: k >= 0 ? axis(k) : distanceBetween(tryGeometry(project, c.features[0]).geometry, tryGeometry(project, c.features2[0]).geometry, c.axis).dir };
}
const drawable = (project, c) => { try { return dimensionOf(project, c); } catch { return null; } };
export function checkCharacteristic(project, c) { // plain messages; empty when it is complete
  const out = []; const spec = CHARS[c.kind]; const all = [...c.features, ...(spec.two ? c.features2 : [])];
  if (usesSystem(c)) { const { error } = tryFrame(project, c); if (error) out.push(`the coordinate system ${systemOf(project, c).name} is not complete: ${error}`); else if (c.system && c.system !== 'cad' && !systemById(project, c.system)) out.push('its coordinate system no longer exists'); }
  if (spec.calc) { try { formulaValue(project, c); } catch (e) { out.push(e.message); } } else if (!c.features.length) out.push('choose a feature');
  if (spec.two && !c.features2.length) out.push('choose the second feature');
  for (const id of all) {
    const f = featureById(project, id); const { geometry: g, error } = tryGeometry(project, id);
    if (!f || error) out.push(`${f?.name || 'a feature'}: ${error || 'it no longer exists'}`);
    else if (!spec.on.includes(g.kind)) out.push(`${spec.label.toLowerCase()} cannot use ${f.name}, which is a ${g.kind}`);
  }
  if (spec.gdt) {
    const v = toFloat(c.gdt.value); if (v === null || v < 0) out.push('type the tolerance');
    const refs = c.gdt.refs.filter(Boolean);
    if (spec.datum === 'required' && !refs.length) out.push('choose a datum');
    for (const r of refs) if (!project.datums[r]) out.push(`Datum ${r} is not set on a feature yet`);
  } else {
    const nom = toFloat(c.nominal); const tol = parseToleranceStrict(c.tolerance);
    if (nom === null) out.push('type the nominal'); if (!tol) out.push(splitTolerance(c.tolerance) ? 'the upper tolerance is below the lower one' : 'type the upper and lower tolerance');
    const cad = cadValue(project, c);
    if (nom !== null && cad !== null && !out.length && Math.abs(cad - nom) > Math.max(0.05, ...(tol || [0]).map(Math.abs))) out.push(`the CAD value is ${cad.toFixed(3)}, but the nominal is ${nom}`);
  }
  return out;
}

// ---------------------------------------------------------------- balloon links, old and new
export function toLink(project, c) { // the per-balloon form that the PMI views, the export and older files use
  const f = [...new Set(c.features.flatMap((id) => rootFaces(project, id)))]; const f2 = [...new Set(c.features2.flatMap((id) => rootFaces(project, id)))];
  const base = { balloon: c.balloon, nominal: String(c.nominal ?? ''), tolerance: c.tolerance || '', text_on_drawing: c.text || '', reviewed: c.reviewed !== false, faces: f, faces2: [], dim_type: 'diameter' };
  if (CHARS[c.kind].gdt) return { ...base, callout: 'gdt', tolerance: c.tolerance || `${c.gdt.dia ? 'Ø' : ''}${c.gdt.value}${c.gdt.mod ? ` (${c.gdt.mod})` : ''}`, gdt: { kind: c.kind, ...c.gdt, refs: c.gdt.refs.filter(Boolean) } };
  if (c.kind === 'distance') return { ...base, callout: 'distance', dim_type: 'linear', faces2: f2 };
  if (c.kind === 'angle') return { ...base, callout: 'size', dim_type: 'angle', faces: [...new Set([...f, ...f2])] };
  if (c.kind === 'coneangle') return { ...base, callout: 'size', dim_type: 'angle' };
  return { ...base, callout: 'size', dim_type: ['diameter', 'radius'].includes(c.kind) ? c.kind : 'linear' };
}
// kindOf reads an old link. split and make come from the caller, which has the mesh.
// split(faceIds) -> groups; make(group, circle) -> { faces, type, geometry }, circle = { target } when a cone is measured at one height
export function importLinks(project, links, datums, split, make) {
  const byKey = new Map(project.features.filter((f) => !f.op && (!f.at || f.type === 'circle')).map((f) => [`${f.type === 'circle' ? 'cone' : f.type}:${[...f.faces].sort((a, b) => a - b)}:${f.type === 'circle' ? '1' : ''}`, f]));
  const want = (faces, name, circle) => split(faces).map((g) => {
    const key = `${g.type}:${[...g.faces].sort((a, b) => a - b)}:${circle && g.type === 'cone' ? '1' : ''}`; let f = byKey.get(key);
    if (!f) { const made = make(g, circle); if (!made) return null; f = addFeature(project, name ? { ...made, name } : made); byKey.set(key, f); }
    return f.id;
  }).filter(Boolean);
  let added = 0;
  for (const letter of Object.keys(datums).sort()) {
    if (project.datums[letter]) continue;
    const [id] = want(datums[letter].faces || []); if (id) { project.datums[letter] = { featureId: id }; added++; }
  }
  const size = (n) => ((links[n].callout || 'size') === 'size' ? 0 : 1);
  for (const n of Object.keys(links).map(Number).sort((a, b) => size(a) - size(b) || a - b)) {
    if (project.characteristics.some((c) => c.balloon === n)) continue;
    const L = links[n]; const nom = toFloat(L.nominal); const gdt = L.callout === 'gdt' ? L.gdt?.kind : null;
    const single = gdt ? ['position', 'circularity', 'concentricity', 'coaxiality', 'circular_runout'].includes(gdt) : ['diameter', 'radius'].includes(L.dim_type) && (L.callout || 'size') === 'size';
    const target = !gdt && nom ? nom * (L.dim_type === 'radius' ? 2 : 1) : null;
    let a = want(L.faces || [], null, single ? { target } : null); let b = want(L.faces2 || []);
    let kind = L.callout === 'gdt' ? L.gdt?.kind : L.callout === 'distance' ? 'distance' : L.dim_type;
    if (kind === 'linear') kind = 'distance';
    if (kind === 'angle' && a.length === 1 && featureById(project, a[0]).type === 'cone') kind = 'coneangle';
    if (['angle', 'distance'].includes(kind) && !b.length && a.length === 2) [a, b] = [[a[0]], [a[1]]];
    if (!CHARS[kind] || CHARS[kind].calc) continue;
    newCharacteristic(project, kind, { balloon: n, features: a, features2: b, nominal: L.nominal || '', tolerance: L.tolerance || '', text: L.text_on_drawing || L.text || '', reviewed: L.reviewed !== false,
      ...(CHARS[kind].gdt ? { gdt: { value: String(L.gdt.value ?? ''), dia: Boolean(L.gdt.dia), mod: L.gdt.mod || null, refs: (L.gdt.refs || []).filter(Boolean) } } : {}) });
    added++;
  }
  project.characteristics.sort((a, b) => (a.balloon ?? 1e9) - (b.balloon ?? 1e9));
  return added;
}

// One flat view for the PMI views and the CAD export. pathLine(path, feature) -> [[x, y, z], ...]
export function resolveProject(project, pathLine = () => []) {
  const ok = (id) => !tryGeometry(project, id).error;
  const systems = (project.systems || []).map((x) => { try { return { id: x.id, name: x.name, active: x.id === project.system, frame: systemFrame(project, x) }; } catch { return null; } }).filter(Boolean);
  return {
    systems,
    characteristics: project.characteristics.map((c) => ({ id: c.id, kind: c.kind, name: charName(c), complete: !checkCharacteristic(project, c).filter((m) => !m.startsWith('the CAD value')).length, ...toLink(project, c), features: c.features, features2: c.features2, dim: drawable(project, c) })),
    datums: Object.fromEntries(Object.entries(project.datums).filter(([, d]) => ok(d.featureId)).map(([l, d]) => [l, { featureId: d.featureId, faces: rootFaces(project, d.featureId) }])),
    features: project.features.filter((f) => ok(f.id)).map((f) => ({ id: f.id, name: f.name, type: f.type, constructed: Boolean(f.op), faces: rootFaces(project, f.id), geometry: geometryOf(project, f.id) })),
    paths: project.paths.map((p) => { const f = featureById(project, p.featureId); return f && { id: p.id, name: p.name, featureId: p.featureId, polyline: pathLine(p, f), closed: ['circle', 'ring', 'latitude'].includes(p.type) ? (p.sweep ?? 360) >= 360 : p.type === 'edge' || Boolean(p.closed) }; }).filter((p) => p && p.polyline.length),
  };
}
