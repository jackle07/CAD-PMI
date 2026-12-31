// Measured points saved by ZEISS CALYPSO (.zmp), and measuring paths made from them. Pure logic, no page.
// A .zmp file is a zip file with one text file for each feature of the measurement plan:
//   scbada  n 13 1313          how many paths follow
//   scbada  from to type       one path: its first and last point. Types seen: 0 single points, 2 circle around an axis, 3 circle on a plane, 6 helix, 7 polyline
//   x       x y z              centre of the stylus ball
//   kraft   i j k              probing force, from the ball towards the part
//   status/taster  s r         0 when the point is used, and the radius of the ball
// The places are in the base alignment of the measurement plan.
import { add, cross, dot, len, sub, unit } from './project-model.js';
import { angleAt, onPatch, pathPoints } from './strategy.js';
import { unzip } from './zip.js';

const SHAPE = { 2: 'circle', 3: 'ring', 6: 'helix', 7: 'polyline' };
const dist = (a, b) => len(sub(a, b)); const pickEvenly = (l, n) => (l.length <= n ? l : Array.from({ length: n }, (_, i) => l[Math.round((i * (l.length - 1)) / (n - 1))]));

// One feature. A path: { kind, pts: [{ p: touched place, n: direction out of the part }] }
export function parsePoints(name, text) {
  const heads = []; const x = []; const k = []; const r = [];
  for (const line of text.split(/\r?\n/)) {
    const w = line.trim().split(/\s+/); if (!w[0]) continue; const v = w.slice(1).map(Number); if (v.some((q) => !Number.isFinite(q))) return null;
    if (w[0] === 'scbada') heads.push(v); else if (w[0] === 'x') x.push(v); else if (w[0] === 'kraft') k.push(v); else if (w[0] === 'status/taster') r.push(v);
  }
  if (!x.length || k.length !== x.length || r.length !== x.length || x.some((p) => p.length !== 3) || k.some((p) => p.length !== 3) || r.some((p) => p.length !== 2)) return null;
  const parts = heads.slice(1).filter(([a, b]) => a >= 1 && b >= a && b <= x.length); if (!parts.length) parts.push([1, x.length, 0]);
  let off = 0; const singles = []; const paths = [];
  for (const [a, b, type] of parts) {
    const pts = []; for (let i = a - 1; i < b; i++) { const d = len(k[i]); if (r[i][0]) { off++; continue; } if (!(r[i][1] > 0) || d < 1e-6) continue; const f = k[i].map((q) => q / d); pts.push({ p: add(x[i], f, r[i][1]), n: f.map((q) => -q) }); }
    if (!pts.length) continue; if (SHAPE[type]) paths.push({ kind: SHAPE[type], pts }); else singles.push(...pts);
  }
  if (singles.length) paths.push({ kind: 'points', pts: singles });
  return { name, paths, off, tip: 2 * Math.max(...r.map((q) => q[1])), count: paths.reduce((n, p) => n + p.pts.length, 0) };
}

export async function readZmp(file, say = () => {}) {
  if (file.size > 500e6) throw new Error('This file is too large');
  const files = await unzip(file, { damaged: 'This ZEISS points file is damaged or not complete', other: 'This is not a ZEISS points file (.zmp)' }, 'windows-1252');
  const list = [...files].filter(([n]) => !n.endsWith('/') && !n.startsWith('.meta') && !n.includes('/')); const items = []; const bad = []; let done = 0;
  for (const [name, f] of list) {
    if (f.size > 200e6) { bad.push(name); continue; }
    const got = parsePoints(name.trim(), await (await f.open()).text()); if (got) items.push(got); else bad.push(name); done++; if (done % 20 === 0) await say(done / list.length);
  }
  if (!items.length) throw new Error(bad.length ? 'The points in this file are not saved as text. In CALYPSO, choose text instead of binary for measured points in the settings, and save them again' : 'There are no measured points in this file');
  return { items, bad };
}

// Finds the faces that points lie on. grid: CollisionGrid of the model. ranges: face id -> [first triangle, end]
export function faceFinder(grid, ranges) {
  const list = [...ranges].map(([id, [a, b]]) => [a, b, id]).sort((a, b) => a[0] - b[0]);
  const faceOf = (t) => { let lo = 0; let hi = list.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (list[m][0] <= t) lo = m; else hi = m - 1; } return list[lo][2]; };
  return ({ p, n }, tol) => { // the nearest face that looks towards the ball: { fid, d }
    if ([0, 1, 2].some((k) => p[k] + tol < grid.min[k] || p[k] - tol > grid.max[k])) return null;
    const lo = [0, 1, 2].map((k) => grid.cell(p[k] - tol, k)); const hi = [0, 1, 2].map((k) => grid.cell(p[k] + tol, k)); const seen = new Set(); let best = null;
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) {
      const c = (z * grid.n[1] + y) * grid.n[0] + x;
      for (let i = grid.start[c]; i < grid.start[c + 1]; i++) {
        const t = grid.items[i]; if (seen.has(t)) continue; seen.add(t); const v = [0, 1, 2].map((k) => grid.vertex(t, k)); const w = cross(sub(v[1], v[0]), sub(v[2], v[0])); if (len(w) < 1e-12) continue; const m = unit(w);
        const flat = Math.abs(dot(sub(p, v[0]), m)); if (flat > tol || (best && flat >= best.d)) continue; if (Math.abs(dot(m, n)) < 0.7) continue; // the force is measured, so it can lean a little
        const d = onPatch({ tris: [{ v, n: m }] }, p).d; if (d <= tol && (!best || d < best.d)) best = { d, t };
      }
    }
    return best && { fid: faceOf(best.t), d: best.d };
  };
}
const moved = (item, frame) => (!frame ? item : { ...item, paths: item.paths.map((q) => { const turn = (v) => add(add(frame.x.map((c) => c * v[0]), frame.y, v[1]), frame.z, v[2]); return { ...q, pts: q.pts.map((a) => ({ p: add(frame.o, turn(a.p)), n: turn(a.n) })) }; }) });

// Some points of every feature, moved into CAD coordinates, for the 3D view: the ones on the CAD and the others.
export function pointFit(items, frame, find, tol, most = 900) {
  const real = items.filter((x) => x.count); const each = Math.max(2, Math.floor(most / Math.max(1, real.length))); const on = []; const off = [];
  for (const x of pickEvenly(real, most / 2)) for (const q of moved(x, frame).paths.flatMap((k) => pickEvenly(k.pts, Math.max(2, Math.ceil(each / x.paths.length))))) (find(q, tol) ? on : off).push(q.p);
  return { on, off };
}

// Places every feature of the file on the CAD, in the coordinate system that fits most of them.
// frames: [{ id, name, frame }], frame null is the CAD system. Gives each item: at (moved into CAD coordinates), hits: Map(face -> points), share (0 to 1), gap (largest distance)
export async function placeOnCad(items, frames, find, tol, say = () => {}) {
  const look = (item, most) => { const at = item.paths.flatMap((q) => pickEvenly(q.pts, most)); const hits = new Map(); let gap = 0; let n = 0; for (const q of at) { const h = find(q, tol); if (!h) continue; n++; gap = Math.max(gap, h.d); hits.set(h.fid, (hits.get(h.fid) || 0) + 1); } return { hits, gap, share: at.length ? n / at.length : 0 }; };
  const real = items.filter((x) => x.count); let best = null; const some = pickEvenly(real, 60);
  if (frames.length > 1) for (const f of frames) { const score = some.reduce((s, x) => s + (look(moved(x, f.frame), 4).share >= 0.7 ? 1 : 0), 0); if (!best || score > best.score) best = { f, score }; }
  const { f } = best || { f: frames[0] }; const out = []; let i = 0;
  for (const item of items) { const at = moved(item, f.frame); out.push({ item, at, ...look(at, 24) }); if (++i % 10 === 0) await say(i / items.length); }
  return { frame: f, items: out };
}

const near = (path, pts, s, g) => { // both ways, so that no point is lost or added
  const l = pathPoints(path, g, s.round, s.more); return pts.every((q) => l.some((h) => dist(h.p, q.p) < 0.6)) && l.every((h) => pts.some((q) => dist(h.p, q.p) < 0.6)); };
const turnSum = (angles) => { const out = [angles[0]]; for (let i = 1; i < angles.length; i++) { const d = ((angles[i] - angles[i - 1] + 540) % 360) - 180; out.push(out[i - 1] + d); } return out; }; // angles that go on past 360

// Measuring paths for one CAD feature. s: { g: group, round, patch, more }, max: most points on one path
export function pathsFrom(at, s, max) {
  const { g, round, patch } = s; const out = []; const tidy = (v, k = 100) => Math.round(v * k) / k; const limit = (n) => Math.min(max, n); const on = (q) => { const h = onPatch(patch, q.p); return { p: h.p, n: h.n }; };
  for (const { kind, pts } of at.paths) {
    const exact = () => ({ type: 'points', pts: pickEvenly(pts, max).map(on) }); let made = null; const short = pts.length <= max;
    const circle = (angles, one) => { // a circle or arc through these angles, measured in the same direction
      const all = turnSum(angles); const span = Math.abs(all[all.length - 1] - all[0]); const back = all[all.length - 1] < all[0]; const step = span / Math.max(1, pts.length - 1); const full = span + step >= 355; const first = back ? all[all.length - 1] : all[0];
      return { ...one, start: tidy((((back && full ? all[0] + 360 / limit(pts.length) : first) % 360) + 360) % 360) % 360, sweep: full ? 360 : tidy(span), count: limit(pts.length), ...(back ? { reverse: true } : {}) };
    };
    if (round && ['circle', 'helix'].includes(kind) && pts.length > 2) {
      const h = pts.map((q) => dot(q.p, g.axis)); const [lo, hi] = [Math.min(...h), Math.max(...h)]; const keep = (v) => Math.max(round.lo, Math.min(round.hi, v)); const angles = pts.map((q) => angleAt(q.p, g, round));
      if (kind === 'circle' && hi - lo < 0.5) made = circle(angles, { type: 'circle', s: keep(tidy(h.reduce((a, b) => a + b, 0) / h.length, 1000)) });
      else if (kind === 'helix') { const all = turnSum(angles); made = { type: 'helix', s0: keep(tidy(h[0], 1000)), s1: keep(tidy(h[h.length - 1], 1000)), start: tidy(angles[0]) % 360, turns: tidy((all[all.length - 1] - all[0]) / 360, 1000), count: limit(pts.length) }; }
    } else if (g.type === 'plane' && kind === 'ring' && pts.length > 2) {
      const [a, b, c] = [0, 1, 2].map((i) => pts[Math.floor((i * pts.length) / 3)].p); const [u, v] = [sub(b, a), sub(c, a)]; const w = cross(u, v); const ww = dot(w, w);
      if (ww > 1e-9) {
        const center = add(add(a, cross(w, u), dot(v, v) / (2 * ww)), cross(v, w), dot(u, u) / (2 * ww)); const radius = pts.reduce((r, q) => r + dist(q.p, center), 0) / pts.length;
        made = circle(pts.map((q) => angleAt(q.p, g, { axisAt: (h) => add(center, g.axis, h - dot(center, g.axis)) })), { type: 'ring', center, radius: tidy(radius, 1000) });
      }
    }
    if (!made && !short) made = g.type === 'plane' ? { type: 'curve', pts: pickEvenly(pts, 60).map((q) => on(q).p), closed: dist(pts[0].p, pts[pts.length - 1].p) < 1, count: max } : null;
    if (made && short && !near(made, pts.map(on), s, g)) made = null; // touched at uneven steps: keep every place as it was measured
    out.push(made || exact());
  }
  return out;
}

export const isStraight = (pts) => { if (pts.length < 2) return false; const a = pts[0].p; const far = pts.reduce((m, q) => (dist(q.p, a) > dist(m.p, a) ? q : m)); if (dist(far.p, a) < 1e-3) return false; const d = unit(sub(far.p, a)); return pts.every((q) => len(cross(sub(q.p, a), d)) < 0.1); };
