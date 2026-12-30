// Measuring paths on a feature: what kinds there are, their points, and the numbers behind them. Pure logic, no page.
// Every path: { id, name, featureId, type, count or step (mm between points), reverse, edge (keep this far from edges), off: [points the user switched off] }, plus
//   circle   { s, start, sweep }            on a cylinder or cone, s = height along its axis
//   helix    { s0, s1, start, turns }       genline { angle, s0, s1 }   straight along a cylinder or cone
//   latitude { lat, start, sweep, axis }    a circle on a sphere, lat in degrees from its equator
//   ring     { center, radius, start, sweep } on a plane
//   curve    { pts, closed }                through points on a plane
//   grid     { center, turn, w, h, nu, nv } rows on a plane, back and forth
//   edge     { dist, loop, start }          along the edge of a plane, dist = distance from it
//   scurve   { pts }                        a free curve that follows any surface
//   points   { pts: [{ p, n }] }            single points
import { add, cross, dot, len, perp, sub, unit } from './project-model.js';

const RAD = Math.PI / 180; const neg = (a) => a.map((v) => -v); const dist = (a, b) => len(sub(a, b));
export const PATHS = {
  circle: { label: 'Circle', on: ['cylinder', 'cone', 'circle'], help: 'Click the feature at the height you want.' },
  helix: { label: 'Helix', on: ['cylinder', 'cone'], help: 'Click where it starts, then where it ends.' },
  genline: { label: 'Line along it', on: ['cylinder', 'cone'], help: 'Click where the line starts, then where it ends.' },
  latitude: { label: 'Circle', on: ['sphere'], help: 'Click the sphere at the height you want.' },
  curve: { label: 'Polyline', on: ['plane', 'line'], help: 'Click the corners of the line, then press Finish.' },
  ring: { label: 'Circle', on: ['plane'], help: 'Click the centre, then a second point for the radius.' },
  grid: { label: 'Grid', on: ['plane'], help: 'Click two opposite corners of the area.' },
  edge: { label: 'Along the edge', on: ['plane'], help: '' },
  scurve: { label: 'Free curve', on: ['cylinder', 'cone', 'sphere', 'surface', 'curve'], help: 'Click points along the curve, then press Finish.' },
  points: { label: 'Points', on: ['cylinder', 'cone', 'sphere', 'plane', 'surface', 'slot', 'curve', 'circle', 'line'], help: 'Click each point, then press Finish.' },
};
export const pathKinds = (type) => Object.keys(PATHS).filter((k) => PATHS[k].on.includes(type));

export function anglesOf(axis) { const u = perp(axis); return [u, cross(axis, u)]; }
export function angleAt(p, g, round) { const [u, v] = anglesOf(g.axis); const w = sub(p, round.axisAt(dot(p, g.axis))); return ((Math.atan2(dot(w, v), dot(w, u)) / RAD) + 360) % 360; }

function pointTri(p, [a, b, c]) { // nearest point of a triangle
  const ab = sub(b, a); const ac = sub(c, a); const ap = sub(p, a); const d1 = dot(ab, ap); const d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b); const d3 = dot(ab, bp); const d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return b; const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c); const d5 = dot(ab, cp); const d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return c; const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, sub(c, b), (d4 - d3) / (d4 - d3 + d5 - d6)); const k = 1 / (va + vb + vc); return add(add(a, ab, vb * k), ac, vc * k);
}
export function onPatch(patch, p) { // the nearest place on the surface and its normal
  let best = null; for (const t of patch.tris) { const q = pointTri(p, t.v); const d = dist(p, q); if (!best || d < best.d - 1e-9) best = { d, p: q, n: t.n }; } return best;
}
export function loopsOf(patch) { // the edges of a patch as closed loops, the longest first
  if (patch.loops) return patch.loops; const key = (p) => p.map((v) => Math.round(v * 500)).join(); const from = new Map();
  for (const e of patch.border) { const k = key(e.a); if (!from.has(k)) from.set(k, []); from.get(k).push(e); }
  const used = new Set(); const loops = [];
  for (const e of patch.border) {
    if (used.has(e)) continue; const pts = [e.a]; let c = e; const first = key(e.a);
    while (c && !used.has(c)) { used.add(c); pts.push(c.b); if (key(c.b) === first) break; c = (from.get(key(c.b)) || []).find((x) => !used.has(x)); }
    loops.push({ pts, length: pts.reduce((s, p, i) => (i ? s + dist(p, pts[i - 1]) : 0), 0) });
  }
  patch.loops = loops.sort((a, b) => b.length - a.length); return patch.loops;
}
function along(pts, closed, n, start = 0) { // n places at equal steps along a line, with the direction there
  const list = closed ? [...pts, pts[0]] : pts; const at = [0]; for (let i = 1; i < list.length; i++) at.push(at[i - 1] + dist(list[i], list[i - 1])); const total = at[at.length - 1];
  return Array.from({ length: n }, (_, i) => { let want = n === 1 ? 0 : (total * i) / (closed ? n : n - 1); if (closed) want = (want + start * total) % total; let k = 1; while (k < list.length - 1 && at[k] < want) k++; return { p: add(list[k - 1], sub(list[k], list[k - 1]), (want - at[k - 1]) / (at[k] - at[k - 1] || 1)), t: sub(list[k], list[k - 1]) }; });
}
const spread = (start, sweep, n) => { const step = sweep >= 360 ? 360 / n : sweep / Math.max(1, n - 1); return Array.from({ length: n }, (_, i) => (start + i * step) * RAD); };

function raw(path, g, shape, more, n) {
  const round = (a, s) => { const [u, v] = anglesOf(g.axis); const rad = add(u.map((x) => x * Math.cos(a)), v, Math.sin(a)); const grad = unit(add(rad, g.axis, -shape.slope)); return { p: add(shape.axisAt(s), rad, shape.radiusAt(s)), n: shape.inner ? neg(grad) : grad, s }; };
  const t = Array.from({ length: n }, (_, i) => (n === 1 ? 0 : i / (n - 1)));
  if (path.type === 'points') return path.pts.map((q) => ({ p: [...q.p], n: q.n ? [...q.n] : undefined }));
  if (path.type === 'circle') return spread(path.start || 0, path.sweep ?? 360, n).map((a) => round(a, path.s));
  if (path.type === 'helix') return t.map((k) => round(((path.start || 0) + 360 * path.turns * k) * RAD, path.s0 + (path.s1 - path.s0) * k));
  if (path.type === 'genline') return t.map((k) => round(path.angle * RAD, path.s0 + (path.s1 - path.s0) * k));
  if (path.type === 'latitude') {
    const c = more.geometry; const d = path.axis; const [u, v] = anglesOf(d); const e = path.lat * RAD;
    return spread(path.start || 0, path.sweep ?? 360, n).map((a) => { const w = add(add(u.map((x) => x * Math.cos(a) * Math.cos(e)), v, Math.sin(a) * Math.cos(e)), d, Math.sin(e)); return { p: add(c.p, w, c.r), n: c.inner ? neg(w) : w }; });
  }
  if (path.type === 'scurve') { const q = along(path.pts.map((x) => x.p || x), false, n).map((x) => x.p); if (!more.patch) return q.map((p) => ({ p })); return q.map((p) => { const h = onPatch(more.patch, p); if (shape) { const s = dot(h.p, g.axis); return round(angleAt(h.p, g, shape) * RAD, s); } return { p: h.p, n: h.n }; }); }
  const flat = (p) => add(p, g.axis, -dot(sub(p, g.at), g.axis)); const [u, v] = anglesOf(g.axis);
  if (path.type === 'ring') return spread(path.start || 0, path.sweep ?? 360, n).map((a) => ({ p: add(add(flat(path.center), u, path.radius * Math.cos(a)), v, path.radius * Math.sin(a)) }));
  if (path.type === 'grid') {
    const [x, y] = gridAxes(path, g); const c = flat(path.center); const out = []; const at = (i, m, w) => (m === 1 ? 0 : (i / (m - 1) - 0.5) * w);
    for (let j = 0; j < path.nv; j++) for (let i = 0; i < path.nu; i++) out.push({ p: add(add(c, x, at(j % 2 ? path.nu - 1 - i : i, path.nu, path.w)), y, at(j, path.nv, path.h)) }); return out;
  }
  if (path.type === 'edge') {
    const loop = more.patch && loopsOf(more.patch)[path.loop || 0]; if (!loop) return [];
    return along(loop.pts.slice(0, -1), true, n, (path.start || 0) / 100).map(({ p, t: e }) => { const side = unit(cross(g.axis, e)); const probe = (k) => onPatch(more.patch, add(p, side, 0.05 * k)).d; return { p: flat(add(p, side, (probe(1) <= probe(-1) ? 1 : -1) * path.dist)) }; });
  }
  const pts = path.pts.map((q) => flat(q.p || q)); if (pts.length < 2) return pts.map((p) => ({ p })); return along(pts, path.closed && pts.length > 2, n).map(({ p }) => ({ p }));
}
export function gridAxes(path, g) { const [u, v] = anglesOf(g.axis); const a = (path.turn || 0) * RAD; return [add(u.map((x) => x * Math.cos(a)), v, Math.sin(a)), add(v.map((x) => x * Math.cos(a)), u, -Math.sin(a))]; }
export const isClosed = (p) => (['circle', 'ring', 'latitude'].includes(p.type) ? (p.sweep ?? 360) >= 360 : p.type === 'edge' || Boolean(p.closed && p.pts?.length > 2));

// The line that stands for a path on the screen and in the CAD export.
// more.lift moves it that far off the surface, so that it can be drawn on a solid model.
export function pathLine(path, g, shape, more = {}) {
  const up = (q) => (more.lift ? add(q.p, q.n || more.patch.tris[0].n, more.lift) : q.p);
  if (path.type === 'points') return path.pts.map(up); if (path.type === 'grid') return raw(path, g, shape, more, 0).map(up);
  if (path.type === 'curve') { const flat = (p) => add(p, g.axis, -dot(sub(p, g.at), g.axis)); return path.pts.map((q) => up({ p: flat(q.p || q) })); }
  const n = { genline: 2, helix: Math.ceil(Math.abs(path.turns || 1) * 48) + 1, edge: 120, scurve: 40 }[path.type] || 72; return raw(path, g, shape, more, n).map(up);
}
export function pathLength(path, g, shape, more = {}) { const l = pathLine(path, g, shape, more); return l.reduce((s, p, i) => (i ? s + dist(p, l[i - 1]) : 0), 0) + (isClosed(path) && l.length > 2 ? dist(l[0], l[l.length - 1]) : 0); }
export function pathCount(path, g, shape, more = {}) {
  if (path.type === 'points') return path.pts.length; if (path.type === 'grid') return path.nu * path.nv; if (!(path.step > 0)) return Math.max(1, Math.round(path.count || 0));
  const k = pathLength(path, g, shape, more) / path.step; return Math.max(1, Math.min(2000, isClosed(path) ? Math.round(k) : Math.floor(k + 1e-6) + 1));
}
// Nominal points in the order they are measured. i is the point's own number, which "off" refers to.
export function pathPoints(path, g, shape, more = {}) {
  const l = raw(path, g, shape, more, pathCount(path, g, shape, more)).map((q, i) => ({ ...q, i })); return path.reverse ? l.reverse() : l;
}
