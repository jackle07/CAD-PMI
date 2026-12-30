// The measuring project: features, constructions, measuring paths, datums and characteristics.
// Pure logic with no page access, so it can be tested in Node and shared by both versions.
import { parseToleranceStrict, toFloat, GDT_KINDS } from './project-core.js';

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
const pointOf = (g) => (['point', 'circle', 'sphere'].includes(g.kind) ? g.p : null);
const axisOf = (g) => (['line', 'cylinder', 'cone'].includes(g.kind) ? { p: g.p, d: g.d } : null);
const planeOf = (g) => (g.kind === 'plane' ? { p: g.p, d: g.d, size: g.size } : null);
const dirOf = (g) => (['plane', 'line', 'cylinder', 'cone', 'circle'].includes(g.kind) ? g.d : null);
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
const pointsOf = (gs) => { const p = gs.map(pointOf); need(p.every(Boolean), 'this uses points, circles or spheres'); return p; };
const round = (g) => (g.kind === 'cone' ? { ...g } : null);
const coneRadius = (g, h) => Math.abs(h) * Math.tan((g.angle / 2) / DEG); // h = distance from the apex

// count: [min, max] inputs. params: numbers the user types. solve gives the nominal geometry.
export const OPS = {
  intersect: { label: 'Intersection', count: [2, 3], solve: (gs) => {
    const planes = gs.map(planeOf);
    if (gs.length === 3) { need(planes.every(Boolean), 'an intersection of three needs three planes'); return { kind: 'point', p: linePlane(planePlane(planes[0], planes[1], planes[0].p), planes[2]) }; }
    const [a, b] = gs;
    if (planes[0] && planes[1]) { const l = planePlane(planes[0], planes[1], mid(a.p, b.p)); return lineThrough(l.p, l.d); }
    const [pl, o] = planes[0] ? [a, b] : [b, a];
    if (planeOf(pl)) {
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
      return { kind: 'point', p };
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
  offset: { label: 'Offset plane', count: [1, 1], params: { distance: ['Offset', 10] }, solve: ([a], { distance }) => { need(planeOf(a), 'an offset needs a plane'); return planeAt(add(a.p, a.d, distance), a.d, a.size); } },
  axis: { label: 'Axis', count: [1, 1], solve: ([a]) => { const x = ['cylinder', 'cone', 'circle'].includes(a.kind) ? a : null; need(x, 'an axis comes from a cylinder, cone or circle'); return a.h1 === undefined ? lineThrough(a.p, a.d) : { kind: 'line', p: a.p, d: a.d, a: add(a.p, a.d, a.h0), b: add(a.p, a.d, a.h1) }; } },
  center: { label: 'Centre point', count: [1, 1], solve: ([a]) => { need(['circle', 'sphere'].includes(a.kind), 'a centre comes from a circle or sphere'); return { kind: 'point', p: a.p }; } },
  coneat: { label: 'Cone at diameter', count: [1, 1], params: { diameter: ['Diameter', 20] }, solve: ([a], { diameter }) => {
    need(round(a), 'this needs a cone'); need(diameter > 0, 'the diameter must be more than zero');
    return { kind: 'circle', p: add(a.apex, a.d, diameter / 2 / Math.tan((a.angle / 2) / DEG)), d: a.d, r: diameter / 2, inner: a.inner };
  } },
  apex: { label: 'Cone tip', count: [1, 1], solve: ([a]) => { need(round(a), 'this needs a cone'); return { kind: 'point', p: a.apex }; } },
  theoretical: { label: 'Point from numbers', count: [0, 0], params: { x: ['X', 0], y: ['Y', 0], z: ['Z', 0] }, solve: (_, { x, y, z }) => ({ kind: 'point', p: [x, y, z] }) },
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

// Every construction that works for the chosen features, in both orders where the order matters.
export function possibleConstructions(project, ids) {
  const gs = ids.map((id) => tryGeometry(project, id).geometry); const out = [];
  if (gs.some((g) => !g)) return out;
  for (const [op, o] of Object.entries(OPS)) {
    if (ids.length < o.count[0] || ids.length > o.count[1]) continue;
    const params = Object.fromEntries(Object.entries(o.params || {}).map(([k, v]) => [k, v[1]]));
    const orders = ['project', 'parallel', 'perpendicular'].includes(op) ? [[0, 1], [1, 0]] : [ids.map((_, i) => i)];
    for (const order of orders) { try { const g = o.solve(order.map((i) => gs[i]), params); if (g.p.every(Number.isFinite)) out.push({ op, from: order.map((i) => ids[i]), kind: g.kind, params }); } catch { /* not for these features */ } }
  }
  return out;
}

export function dependents(project, id) {
  return [...project.features.filter((f) => f.from?.includes(id)).map((f) => f.name),
    ...project.characteristics.filter((c) => [...c.features, ...c.features2].includes(id)).map((c) => charLabel(c)),
    ...Object.entries(project.datums).filter(([, d]) => d.featureId === id).map(([l]) => `Datum ${l}`)];
}
export function rootFaces(project, id) { // the CAD faces behind a feature, also through constructions
  const f = featureById(project, id); if (!f) return [];
  return [...new Set(f.op ? f.from.flatMap((x) => rootFaces(project, x)) : f.faces)];
}

// ---------------------------------------------------------------- characteristics
const ROUND = ['circle', 'cylinder', 'sphere'];
const ANY_DIR = ['plane', 'line', 'cylinder', 'cone', 'circle'];
const PLACE = ['point', 'circle', 'sphere', 'cylinder', 'cone', 'line', 'plane'];
// on: geometry it can be built on. two: needs a second feature. datum: 'none' | 'optional' | 'required'.
export const CHARS = {
  diameter: { label: 'Diameter', symbol: 'Ø', code: 'DIA', on: ROUND },
  radius: { label: 'Radius', symbol: 'R', code: 'RAD', on: ROUND },
  distance: { label: 'Distance', symbol: '↔', code: 'DIST', on: PLACE, two: true },
  angle: { label: 'Angle between', symbol: '∡', code: 'ANG', on: ANY_DIR, two: true },
  coneangle: { label: 'Cone angle', symbol: '∠', code: 'CANG', on: ['cone'] },
  x: { label: 'X position', symbol: 'X', code: 'X', on: ['point', 'circle', 'sphere', 'plane', 'line', 'cylinder'] },
  y: { label: 'Y position', symbol: 'Y', code: 'Y', on: ['point', 'circle', 'sphere', 'plane', 'line', 'cylinder'] },
  z: { label: 'Z position', symbol: 'Z', code: 'Z', on: ['point', 'circle', 'sphere', 'plane', 'line', 'cylinder'] },
};
const GDT_ON = {
  position: [['circle', 'cylinder', 'sphere', 'point'], 'POS'], flatness: [['plane'], 'FLAT'], straightness: [['line', 'cylinder'], 'STR'],
  circularity: [['circle', 'cylinder', 'sphere'], 'RND'], cylindricity: [['cylinder'], 'CYLT'], perpendicularity: [['plane', 'line', 'cylinder', 'cone'], 'PERP'],
  parallelism: [['plane', 'line', 'cylinder', 'cone'], 'PAR'], angularity: [['plane', 'line', 'cylinder', 'cone'], 'ANGL'],
  line_profile: [['curve', 'line'], 'LPRF'], surface_profile: [['plane', 'surface', 'curve', 'point'], 'SPRF'],
  concentricity: [['circle', 'cylinder', 'sphere'], 'CONC'], coaxiality: [['cylinder', 'circle', 'cone', 'line'], 'COAX'], symmetry: [['plane', 'line', 'point'], 'SYM'],
  circular_runout: [['circle', 'cylinder', 'plane'], 'CRUN'], total_runout: [['cylinder', 'plane'], 'TRUN'],
};
for (const [k, label, symbol, datum] of GDT_KINDS) CHARS[k] = { label, symbol, datum, gdt: true, on: GDT_ON[k][0], code: GDT_ON[k][1] };

export const newProject = () => ({ version: 1, next: 1, features: [], paths: [], datums: {}, characteristics: [], options: {} });
export const newId = (project, prefix) => `${prefix}${project.next++}`;
const TYPE_NAME = { circle: 'Circle', cylinder: 'Cylinder', cone: 'Cone', plane: 'Plane', sphere: 'Sphere', line: 'Line', point: 'Point', curve: 'Curve', surface: 'Surface' };
export const typeName = (k) => TYPE_NAME[k] || k;
export function freeName(project, kind) {
  let i = 1; while (project.features.some((f) => f.name === `${typeName(kind)}_${i}`)) i++;
  return `${typeName(kind)}_${i}`;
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
  const c = { id: newId(project, 'C'), kind, name: '', balloon: null, features: [], features2: [], nominal: '', tolerance: '', axis: 'auto', text: '', reviewed: true,
    gdt: CHARS[kind].gdt ? { value: '', dia: ['position', 'concentricity', 'coaxiality'].includes(kind), mod: null, refs: [] } : null, ...extra };
  project.characteristics.push(c); return c;
};
export const charName = (c) => c.name || (c.balloon ? `B${String(c.balloon).padStart(3, '0')}_${CHARS[c.kind].code}` : `${CHARS[c.kind].code}_${c.id.slice(1)}`);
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
const angleOf = (a, b) => { // drawings usually give the angle between a plane and an axis from the surface
  const c = Math.min(1, Math.abs(dot(dirOf(a), dirOf(b)))); const t = Math.acos(c) * DEG;
  return (a.kind === 'plane') !== (b.kind === 'plane') ? 90 - t : t;
};
// The value in the CAD model, or null for form and position tolerances.
export function cadValue(project, c) {
  const [a, b] = [c.features[0], c.features2[0]].map((id) => (id ? tryGeometry(project, id).geometry : null));
  if (!a) return null;
  if (c.kind === 'diameter') return a.r === undefined ? null : a.r * 2;
  if (c.kind === 'radius') return a.r ?? null;
  if (c.kind === 'coneangle') return a.angle ?? null;
  if ('xyz'.includes(c.kind)) return a.p?.['xyz'.indexOf(c.kind)] ?? null;
  if (!b || !a.p || !b.p) return null;
  if (c.kind === 'distance') return distanceBetween(a, b, c.axis).value;
  if (c.kind === 'angle') return dirOf(a) && dirOf(b) ? angleOf(a, b) : null;
  return null;
}
export function checkCharacteristic(project, c) { // plain messages; empty when it is complete
  const out = []; const spec = CHARS[c.kind]; const all = [...c.features, ...(spec.two ? c.features2 : [])];
  if (!c.features.length) out.push('choose a feature');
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
    if (nom === null) out.push('type the nominal'); if (!tol) out.push('type the tolerance, like ±0.2 or +0.2/-0');
    const cad = cadValue(project, c);
    if (nom !== null && cad !== null && !out.length && Math.abs(cad - nom) > Math.max(0.05, ...(tol || [0]))) out.push(`the CAD value is ${cad.toFixed(3)}, but the nominal is ${nom}`);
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
    if (!CHARS[kind]) continue;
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
  return {
    characteristics: project.characteristics.map((c) => ({ id: c.id, name: charName(c), complete: !checkCharacteristic(project, c).filter((m) => !m.startsWith('the CAD value')).length, ...toLink(project, c), features: c.features, features2: c.features2 })),
    datums: Object.fromEntries(Object.entries(project.datums).filter(([, d]) => ok(d.featureId)).map(([l, d]) => [l, { featureId: d.featureId, faces: rootFaces(project, d.featureId) }])),
    features: project.features.filter((f) => ok(f.id)).map((f) => ({ id: f.id, name: f.name, type: f.type, constructed: Boolean(f.op), faces: rootFaces(project, f.id), geometry: geometryOf(project, f.id) })),
    paths: project.paths.map((p) => { const f = featureById(project, p.featureId); return f && { id: p.id, name: p.name, featureId: p.featureId, polyline: pathLine(p, f), closed: p.type === 'ring' || (p.type === 'circle' && (p.sweep ?? 360) >= 360) || Boolean(p.closed) }; }).filter((p) => p && p.polyline.length),
  };
}
