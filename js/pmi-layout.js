// Turns linked balloons and datums into drawable PMI callouts: strokes, arrowheads and leader lines.
// The 3D view and the AP242 export both use this output, so the exported callouts match the screen.
// Everything is laid out in a flat view plane: u runs right, v runs up, n points at the viewer.

import { SYMBOLS, arc, textRun } from './pmi-font.js';

export const STANDARD_VIEWS = [
  { id: 'front', name: 'Front', n: [0, 0, 1], up: [0, 1, 0] },
  { id: 'back', name: 'Back', n: [0, 0, -1], up: [0, 1, 0] },
  { id: 'right', name: 'Right', n: [1, 0, 0], up: [0, 1, 0] },
  { id: 'left', name: 'Left', n: [-1, 0, 0], up: [0, 1, 0] },
  { id: 'top', name: 'Top', n: [0, 1, 0], up: [0, 0, -1] },
  { id: 'bottom', name: 'Bottom', n: [0, -1, 0], up: [0, 0, 1] },
];

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
export const frameOf = (view) => ({ n: view.n, v: view.up, u: cross(view.up, view.n) });
export const to2d = (f, p) => [dot(p, f.u), dot(p, f.v)];
export const to3d = (f, depth, [a, b]) => [0, 1, 2].map((i) => f.u[i] * a + f.v[i] * b + f.n[i] * depth);

const moved = (lines, dx, dy) => lines.map((l) => l.map(([a, b]) => [a + dx, b + dy]));
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

// A row of framed or plain cells centred on (0, 0): returns { lines, w, h }
function cells(parts, h, framed) {
  const pad = framed ? 0.55 * h : 0;
  const H = framed ? 2 * h : parts.some((p) => p.stack) ? 1.7 * h : h;
  const lines = [];
  let x = 0;
  const runs = parts.map((p) => {
    if (p.symbol) return { w: h * 1.05, lines: moved((SYMBOLS[p.symbol] || []).map((l) => l.map(([a, b]) => [(a * h * 1.05) / 6, (b * h * 1.05) / 6])), 0, -0.025 * h) };
    const run = textRun(p.text, h);
    if (p.stack) {
      const small = p.stack.map((t) => textRun(t, h * 0.72));
      const w = Math.max(small[0].w, small[1].w);
      const x0 = run.w + 0.35 * h;
      run.lines.push(...moved(small[0].lines, x0 + w - small[0].w, h * 0.62), ...moved(small[1].lines, x0 + w - small[1].w, -h * 0.34));
      run.w = x0 + w;
    }
    if (p.mod) {
      const m = textRun(p.mod, h * 0.62);
      const cx = run.w + 0.95 * h;
      run.lines.push(arc(cx, h / 2, 0.66 * h, 0.66 * h, 0, 360, 20), ...moved(m.lines, cx - m.w / 2, h / 2 - 0.31 * h));
      run.w = cx + 0.66 * h;
    }
    return run;
  });
  const W = runs.reduce((a, r) => a + Math.max(r.w, framed ? h * 0.7 : 0) + 2 * pad, 0);
  for (const r of runs) {
    const cw = Math.max(r.w, framed ? h * 0.7 : 0) + 2 * pad;
    lines.push(...moved(r.lines, x - W / 2 + (cw - r.w) / 2, -h / 2));
    if (framed) lines.push(rect(x - W / 2, -H / 2, x - W / 2 + cw, H / 2));
    x += cw;
  }
  return { lines, w: W, h: H };
}

// ------------------------------------------------------------------ choosing faces, views and leader points
const isRound = (i) => i && (i.type === 'cylinder' || i.type === 'cone');

function axisCount(ids, faces) {
  const axes = [];
  for (const id of ids) {
    const f = faces[id];
    if (!isRound(f)) continue;
    const a = [f.ax, f.ay, f.az];
    const same = axes.some((g) => Math.abs(dot(a, g.a)) > 0.9999
      && Math.hypot(...cross(a, [f.x - g.p[0], f.y - g.p[1], f.z - g.p[2]])) < 0.05);
    if (!same) axes.push({ a, p: [f.x, f.y, f.z] });
  }
  return axes.length;
}

export function describe(key, link, faces) {
  if (key[0] === 'd') return { kind: 'datum', name: `Datum ${key.slice(1)}`, framed: true, parts: [{ text: key.slice(1) }] };
  const who = key[0] === 'b' ? `Balloon ${key.slice(1)}` : link.name;
  if (link.callout === 'gdt') {
    const g = link.gdt || {};
    return { kind: 'gdt', name: `${who} ${(g.kind || '').replace(/_/g, ' ')}`, framed: true, stepType: (g.kind || '').replace(/_/g, ' '),
      parts: [{ symbol: g.kind }, { text: `${g.dia ? 'Ø' : ''}${String(g.value ?? '').replace(',', '.') || '?'}`, mod: g.mod || null },
        ...(g.refs || []).filter(Boolean).map((r) => ({ text: r }))] };
  }
  const clean = (s) => String(s ?? '').replace(/,/g, '.').trim();
  const tol = clean(link.tolerance);
  const limits = /^([+-]?\d*\.?\d+)\s*\/\s*([+-]?\d*\.?\d+)$/.exec(tol);
  const limit = (t) => (Number(t) === 0 ? '0' : /^[+-]/.test(t) ? t : `+${t}`);
  const stack = limits ? [limit(limits[1]), limit(limits[2])] : null; // upper over lower, as ASME Y14.5 writes them
  const body = `${clean(link.nominal) || '?'}${/^±/.test(tol) || stack ? (stack ? '' : tol) : tol && ` ${tol}`}`;
  if (link.callout === 'distance') return { kind: 'distance', name: `${who} distance`, stepType: 'linear dimension', parts: [{ text: body, stack }] };
  const count = axisCount(link.faces, faces);
  const pre = { diameter: 'Ø', radius: 'R' }[link.dim_type] || { x: 'X ', y: 'Y ', z: 'Z ' }[link.kind] || '';
  return { kind: 'size', name: `${who} ${link.dim_type || 'size'}`, stepType: link.dim_type === 'radius' ? 'radial dimension' : link.dim_type === 'diameter' ? 'diameter dimension' : 'linear dimension',
    parts: [{ text: `${count > 1 ? `${count}X ` : ''}${pre}${body}${link.dim_type === 'angle' ? '°' : ''}`, stack }] };
}

// geom: { verts(id) -> [[x,y,z]...], tris(id) -> [[p,q,r]...], normal(id) -> unit vector or null, min, max }
function autoView(d, link, faces, geom, alone) {
  const id = link.faces[0];
  const f = faces[id];
  const pick = (list, score) => list.map((v) => [score(v), v]).sort((a, b) => a[0] - b[0])[0][1];
  if (alone && isRound(f)) { // a datum symbol stands on the surface, so it is shown from the side
    return ['front', 'right', 'top'].map((k) => STANDARD_VIEWS.find((v) => v.id === k))
      .reduce((a, b) => (Math.abs(dot(b.n, [f.ax, f.ay, f.az])) < Math.abs(dot(a.n, [f.ax, f.ay, f.az])) - 0.2 ? b : a));
  }
  if (d.kind !== 'distance' && isRound(f)) {
    const a = [f.ax, f.ay, f.az];
    const best = Math.max(...STANDARD_VIEWS.map((v) => Math.abs(dot(v.n, a))));
    const corners = [geom.min, geom.max];
    return pick(STANDARD_VIEWS.filter((v) => Math.abs(dot(v.n, a)) > best - 1e-6), (v) => {
      const outer = [0, 1, 2].reduce((s, i) => s + Math.max(corners[0][i] * v.n[i], corners[1][i] * v.n[i]), 0);
      return outer - Math.max(...geom.verts(id).map((p) => dot(p, v.n))); // the open end is nearest the outside
    });
  }
  const n = geom.normal(id);
  if (!n) return STANDARD_VIEWS[0];
  return ['front', 'right', 'top'].map((k) => STANDARD_VIEWS.find((v) => v.id === k))
    .reduce((a, b) => (Math.abs(dot(b.n, n)) < Math.abs(dot(a.n, n)) - 0.2 ? b : a));
}

function onFace(p, tris, eps) {
  return tris.some(([a, b, c]) => {
    const e0 = b.map((x, i) => x - a[i]);
    const e1 = c.map((x, i) => x - a[i]);
    const w = p.map((x, i) => x - a[i]);
    const nn = cross(e0, e1);
    const len = Math.hypot(...nn);
    if (len < 1e-12 || Math.abs(dot(w, nn)) / len > eps) return false;
    const s = dot(cross(w, e1), nn) / (len * len);
    const t = dot(cross(e0, w), nn) / (len * len);
    return s >= -1e-4 && t >= -1e-4 && s + t <= 1.0001;
  });
}

// A point on the face, near the viewer and towards direction (du, dv).
function anchorOn(id, frame, geom, du, dv) {
  const verts = geom.verts(id);
  if (!verts.length) return null;
  const depth = (p) => dot(p, frame.n);
  const top = verts.reduce((m, p) => Math.max(m, depth(p)), -Infinity);
  const near = verts.filter((p) => depth(p) > top - geom.diag * 0.002);
  const score = (p) => dot(p, frame.u) * du + dot(p, frame.v) * dv;
  let hi = near[0];
  let lo = near[0];
  for (const p of near) { if (score(p) > score(hi)) hi = p; if (score(p) < score(lo)) lo = p; }
  const mid = hi.map((x, i) => x * 0.72 + lo[i] * 0.28);
  return onFace(mid, geom.tris(id), geom.diag * 1e-4) ? mid : hi;
}

// Points spread over a face: { p, n (out of the material), clear (distance to the nearest edge or hole) }.
function surfacePoints(id, geom) {
  geom.points ||= new Map();
  if (geom.points.has(id)) return geom.points.get(id);
  const tris = geom.tris(id);
  const eps = geom.diag * 1e-6;
  const name = (p) => p.map((x) => Math.round(x / eps)).join();
  const edges = new Map();
  for (const t of tris) for (let i = 0; i < 3; i++) {
    const [a, b] = [t[i], t[(i + 1) % 3]];
    const k = [name(a), name(b)].sort().join('|');
    edges.set(k, edges.has(k) ? null : [a, b]); // an edge used by one triangle only is the face's outline
  }
  let rim = [...edges.values()].filter(Boolean);
  if (rim.length > 600) rim = rim.filter((_, i) => i % Math.ceil(rim.length / 600) === 0);
  const area = (t) => Math.hypot(...cross(t[1].map((x, i) => x - t[0][i]), t[2].map((x, i) => x - t[0][i]))) / 2;
  const big = tris.map((t) => [area(t), t]).sort((a, b) => b[0] - a[0]).slice(0, 160);
  const total = big.reduce((s, [a]) => s + a, 0) || 1;
  const pts = [];
  for (const [a, t] of big) {
    const m = Math.max(1, Math.min(9, Math.round(Math.sqrt((a / total) * 400))));
    const n = unit(cross(t[1].map((x, i) => x - t[0][i]), t[2].map((x, i) => x - t[0][i])));
    for (let i = 0; i < m; i++) for (let j = 0; j < m - i; j++) {
      const [r, s] = [(i + 1 / 3) / m, (j + 1 / 3) / m];
      pts.push({ p: t[0].map((x, k) => x + (t[1][k] - x) * r + (t[2][k] - x) * s), n });
    }
  }
  for (const q of pts) {
    q.clear = Infinity;
    for (const [a, b] of rim) {
      const d = b.map((x, i) => x - a[i]);
      const w = q.p.map((x, i) => x - a[i]);
      const t = Math.max(0, Math.min(1, dot(w, d) / (dot(d, d) || 1)));
      q.clear = Math.min(q.clear, Math.hypot(w[0] - t * d[0], w[1] - t * d[1], w[2] - t * d[2]));
    }
  }
  geom.points.set(id, pts);
  return pts;
}

// A clear place on the face for a symbol of height h, seen in the flat plane of `frame`.
// side: preferred direction in that plane. only: keep to places whose normal lies in the plane.
function placeOn(id, frame, geom, h, side, only = true) {
  const across = [side[0] * frame.u[0] + side[1] * frame.v[0], side[0] * frame.u[1] + side[1] * frame.v[1], side[0] * frame.u[2] + side[1] * frame.v[2]];
  let best = null;
  for (const q of surfacePoints(id, geom)) {
    const off = Math.abs(dot(q.n, frame.n));
    if (only && off > 0.35) continue;
    const s = Math.min(q.clear, 2.5 * h) / h - off * 3 + (0.8 * dot(q.p, across)) / geom.diag + (0.4 * dot(q.p, frame.n)) / geom.diag + 0.6 * dot(q.n, across);
    if (!best || s > best.s) best = { ...q, s };
  }
  return best;
}
const nearestOn = (id, geom, p) => surfacePoints(id, geom).reduce((m, q) => { const d = Math.hypot(...q.p.map((x, i) => x - p[i])); return !m || d < m.d ? { ...q, p, d } : m; }, null);

// The same plane as the view, turned just enough to hold direction n, so a triangle can stand on its surface.
function frameWith(frame, n) {
  const k = dot(frame.n, n);
  if (Math.abs(k) < 1e-6) return frame;
  const m = unit(frame.n.map((x, i) => x - k * n[i]));
  const v = unit(frame.v.map((x, i) => x - dot(frame.v, m) * m[i]));
  return { n: m, v, u: cross(v, m) };
}

// A datum symbol of its own: the triangle stands with its base on the surface, away from edges and holes.
function placeDatum(e, geom, faces, h) {
  const id = e.link.faces[0];
  const f = faces[id];
  const side = [1, 0.3];
  const own = e.set.leaders?.[0];
  const q = (own && nearestOn(id, geom, own)) || placeOn(id, e.frame, geom, h, side) || placeOn(id, e.frame, geom, h, side, false);
  if (!q) return false;
  let { n } = q;
  let bore = null;
  const reach = (d) => [0, 1, 2].reduce((s, i) => s + Math.max((geom.min[i] - q.p[i]) * d[i], (geom.max[i] - q.p[i]) * d[i]), 0); // to the end of the part
  if (f.type === 'cylinder') {
    const a = [f.ax, f.ay, f.az];
    const w = q.p.map((x, i) => x - f.x * (i === 0) - f.y * (i === 1) - f.z * (i === 2));
    const along = dot(w, a);
    const radial = w.map((x, i) => x - along * a[i]);
    const r = Math.hypot(...radial);
    const inward = dot(n, radial) < 0;
    n = unit(radial).map((x) => (inward ? -x : x));
    if (inward) { // from a hole the line leaves along the axis, through the mouth nearest the outside
      const ends = [a, a.map((x) => -x)].map((d) => [reach(d), d]).sort((x, y) => x[0] - y[0]);
      bore = { r, out: ends[0][0], dir: ends[0][1] };
    }
  } else if (f.type === 'plane' && dot(n, [f.ax, f.ay, f.az]) !== 0) {
    const s = Math.sign(dot(n, [f.ax, f.ay, f.az]));
    n = [f.ax * s, f.ay * s, f.az * s];
  }
  e.frame = frameWith(e.frame, n);
  if (Math.hypot(...to2d(e.frame, n)) < 0.99) return false;
  const k = bore ? Math.min(h, bore.r * 0.9) : h;
  const flat = (p, d, l) => p.map((x, i) => x + d[i] * l);
  const at2 = (p) => to2d(e.frame, p);
  const N = to2d(e.frame, n);
  const base = at2(q.p);
  const apex = at2(flat(q.p, n, 0.85 * k));
  const free = reach(n) + 1.2 * h; // beside the part when that is not too far
  let last = flat(q.p, n, bore ? Math.min(1.5 * k, bore.r) : free < geom.diag * (f.type === 'cylinder' ? 0.6 : 0.3) ? Math.max(1.7 * h, free) : 1.7 * h);
  e.path = [apex, at2(last)];
  let way = N;
  if (bore) { last = flat(last, bore.dir, bore.out + 1.5 * h); e.path.push(at2(last)); way = to2d(e.frame, bore.dir); }
  e.tri = [apex, [base[0] - N[1] * 0.55 * k, base[1] + N[0] * 0.55 * k], [base[0] + N[1] * 0.55 * k, base[1] - N[0] * 0.55 * k]];
  e.depth = dot(q.p, e.frame.n);
  e.pts = [q.p];
  e.way = way;
  const end = at2(last);
  const room = Math.abs(way[0]) * e.row.w / 2 + Math.abs(way[1]) * e.row.h / 2 + 0.9 * h;
  e.at = e.set.text || [end[0] + way[0] * room, end[1] + way[1] * room];
  return true;
}
function datumLines(e) {
  const [x, y] = e.at;
  const [w, t] = [e.row.w / 2, e.row.h / 2];
  const end = e.path[e.path.length - 1];
  const touch = [[x - w, y], [x + w, y], [x, y - t], [x, y + t]].reduce((a, b) => (Math.hypot(b[0] - end[0], b[1] - end[1]) < Math.hypot(a[0] - end[0], a[1] - end[1]) ? b : a));
  return { lines: [...moved(e.row.lines, ...e.at), [...e.path, touch]], tris: [e.tri] };
}

// ------------------------------------------------------------------ building each callout
function arrow(tip, from, h) {
  const d = [tip[0] - from[0], tip[1] - from[1]];
  const l = Math.hypot(...d) || 1;
  const [x, y] = [d[0] / l, d[1] / l];
  const b = [tip[0] - x * h * 0.95, tip[1] - y * h * 0.95];
  return { tri: [tip, [b[0] - y * h * 0.2, b[1] + x * h * 0.2], [b[0] + y * h * 0.2, b[1] - x * h * 0.2]], base: b };
}

function withLeaders(row, at, tips, h, datum, below = [], ways = []) {
  const lines = moved(row.lines, ...at);
  const tris = [];
  for (const m of below) { // stacked under this callout, sharing its leader
    const c = [at[0] - row.w / 2 + m.dx, at[1] - m.dy];
    m.at = c;
    m.g = { lines: moved(m.row.lines, ...c), tris: [] };
    if (m.stem) { // datum symbol hangs from the callout above by its triangle
      const [y1, y2] = [c[1] + m.row.h / 2 + m.stem, c[1] + m.row.h / 2];
      m.g.tris.push([[c[0] - 0.5 * h, y1], [c[0] + 0.5 * h, y1], [c[0], y1 - 0.85 * h]]);
      m.g.lines.push([[c[0], y1 - 0.85 * h], [c[0], y2]]);
    }
  }
  for (const [i, tip] of tips.entries()) {
    const side = tip[0] >= at[0] ? 1 : -1;
    const start = [at[0] + side * (row.w / 2 + (datum ? 0 : 0.3 * h)), at[1]];
    const N = ways[i];
    if (N) { // the last piece stands on the surface, so it is clear which face is meant
      const foot = [tip[0] + N[0] * 2.4 * h, tip[1] + N[1] * 2.4 * h];
      const s = foot[0] >= at[0] ? 1 : -1;
      const from = [at[0] + s * (row.w / 2 + 0.3 * h), at[1]];
      const a = arrow(tip, foot, h);
      lines.push(Math.abs(foot[0] - at[0]) < row.w / 2 + 0.6 * h ? [[foot[0], at[1] + Math.sign(foot[1] - at[1] || 1) * row.h / 2], a.base] : [from, [from[0] + s * 0.9 * h, from[1]], foot, a.base]);
      tris.push(a.tri);
      continue;
    }
    const inside = Math.abs(tip[0] - at[0]) < row.w / 2 + 1.2 * h;
    const knee = inside ? [at[0], at[1] + Math.sign(tip[1] - at[1] || 1) * row.h / 2] : [start[0] + side * 0.9 * h, start[1]];
    const a = arrow(tip, knee, h);
    if (datum) {
      const d = [tip[0] - a.base[0], tip[1] - a.base[1]];
      a.tri = [a.base, [tip[0] - d[1] * 0.6, tip[1] + d[0] * 0.6], [tip[0] + d[1] * 0.6, tip[1] - d[0] * 0.6]];
    }
    lines.push(inside ? [knee, a.base] : [start, knee, a.base]);
    tris.push(a.tri);
  }
  return { lines, tris };
}

function distanceLines(row, at, p, q, D, h) {
  const N = [-D[1], D[0]];
  const along = (a, b) => a[0] * b[0] + a[1] * b[1];
  const [s0, s1] = [along(p, D), along(q, D)];
  const t = along(at, N);
  const pt = (s, r) => [D[0] * s + N[0] * r, D[1] * s + N[1] * r];
  const lines = moved(row.lines, ...at);
  for (const [a, s] of [[p, s0], [q, s1]]) {
    const r = along(a, N);
    const dir = Math.sign(t - r) || 1;
    if (Math.abs(t - r) > 0.4 * h) lines.push([pt(s, r + dir * 0.4 * h), pt(s, t + dir * 0.6 * h)]);
  }
  const half = Math.abs(D[0]) * row.w / 2 + Math.abs(D[1]) * row.h / 2 + 0.4 * h;
  const c = along(at, D);
  const [lo, hi] = [Math.min(s0, s1), Math.max(s0, s1)];
  const outside = hi - lo < 2 * half + 3 * h && c > lo && c < hi; // no room between the arrows: text sits over the gap
  const from = outside ? lo - 2 * h : lo;
  const to = outside ? hi + 2 * h : hi;
  const A = arrow(pt(lo, t), pt(outside ? lo - h : hi, t), h);
  const B = arrow(pt(hi, t), pt(outside ? hi + h : lo, t), h);
  if (outside) lines.push([pt(from, t), pt(lo - 0.9 * h, t)], [pt(hi + 0.9 * h, t), pt(to, t)]);
  else {
    const segs = [[Math.min(lo, c), Math.min(c - half, hi)], [Math.max(c + half, lo), Math.max(hi, c)]];
    for (const [a, b] of segs) if (b - a > 1e-9 && b > lo - 1e-9 + (c < lo ? -Infinity : 0)) lines.push([pt(a, t), pt(b, t)]);
  }
  return { lines, tris: [A.tri, B.tri] };
}

export function pmiHeight(geom, pmi) {
  return geom.diag * 0.018 * (pmi.size || 1);
}

export function allViews(pmi) {
  return [...STANDARD_VIEWS, ...(pmi.views || [])];
}

// Returns one entry per callout: { key, head, headAt, name, kind, stepType, view, frame, depth, lines, tris, box, leaders }.
// head is the callout that leads its block (often itself): it carries the leader lines and the position.
// extra holds characteristics that have no balloon number, by their id.
export function buildCallouts({ links, extra = {}, datums, faces, geom, pmi }) {
  const h = pmiHeight(geom, pmi);
  const views = allViews(pmi);
  const entries = [
    ...Object.keys(datums).sort().map((l) => [`d${l}`, datums[l]]),
    ...Object.keys(links).map(Number).sort((a, b) => a - b).map((n) => [`b${n}`, links[n]]),
    ...Object.entries(extra).map(([id, L]) => [`c${id}`, L]),
  ].filter(([, L]) => (L.faces || []).some((f) => faces[f]));
  const place = (L) => [...L.faces].sort((a, b) => a - b).join();
  const uses = new Map();
  for (const [, L] of entries) uses.set(place(L), (uses.get(place(L)) || 0) + 1);
  const list = entries.map(([key, L]) => {
    const link = { ...L, faces: L.faces.filter((f) => faces[f]), faces2: (L.faces2 || []).filter((f) => faces[f]) };
    const d = describe(key, link, faces);
    const set = (pmi.items || {})[key] || {};
    const view = views.find((v) => v.id === set.view) || autoView(d, link, faces, geom, d.kind === 'datum' && uses.get(place(L)) === 1);
    return { key, link, d, set, view, frame: frameOf(view), row: cells(d.parts, h, d.framed) };
  });
  const out = [];
  for (const view of views) {
    const group = list.filter((e) => e.view === view);
    if (!group.length) continue;
    const { frame } = group[0];
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [0, 1, 2].map((i) => ((k >> i) & 1 ? geom.max[i] : geom.min[i])));
    const uv = corners.map((c) => to2d(frame, c));
    const [u0, u1] = [Math.min(...uv.map((p) => p[0])), Math.max(...uv.map((p) => p[0]))];
    const [v0, v1] = [Math.min(...uv.map((p) => p[1])), Math.max(...uv.map((p) => p[1]))];
    const mid = [(u0 + u1) / 2, (v0 + v1) / 2];
    const sides = { 1: [], '-1': [] };
    let [left, below] = [0, 0];
    // Callouts on the same faces form one block: size, then feature control frames, then the datum symbol.
    const blocks = new Map();
    const rank = { size: 0, gdt: 1, datum: 2 };
    for (const e of [...group].sort((a, b) => (rank[a.d.kind] ?? 9) - (rank[b.d.kind] ?? 9))) {
      if (e.d.kind === 'distance' || e.set.hidden) continue;
      const id = [...e.link.faces].sort((a, b) => a - b).join();
      const head = blocks.get(id);
      if (!head) { blocks.set(id, e); e.below = []; e.blockH = e.row.h; e.blockW = e.row.w; continue; }
      e.head = head;
      e.stem = e.d.kind === 'datum' ? 1.9 * h : 0;
      const gap = e.stem || 0.35 * h;
      e.dy = head.blockH - head.row.h / 2 + gap + e.row.h / 2;
      e.dx = e.stem ? 2.2 * h : e.row.w / 2;
      head.blockH += gap + e.row.h;
      head.blockW = Math.max(head.blockW, e.dx + e.row.w / 2);
      head.below.push(e);
    }
    for (const e of group) {
      if (e.head) continue;
      const { link, set, row } = e;
      const D3 = e.d.kind === 'distance' && link.faces2.length ? geom.normal(link.faces[0]) : null;
      const D = D3 && to2d(frame, D3);
      const other = D3 && geom.normal(link.faces2[0]);
      if (D && Math.hypot(...D) > 0.999 && other && Math.abs(dot(D3, other)) > 0.999) {
        const out2 = Math.abs(D[0]) > Math.abs(D[1]) ? [0, -1] : [-1, 0];
        e.pts = [link.faces[0], link.faces2[0]].map((id) => anchorOn(id, frame, geom, ...out2));
        e.D = D;
        e.depth = Math.max(...e.pts.map((p) => dot(p, frame.n)));
        const [p, q] = e.pts.map((x) => to2d(frame, x));
        e.at = set.text || (out2[1] ? [(p[0] + q[0]) / 2, v0 - h * (3 + 2.6 * below++)]
          : [u0 - row.w / 2 - h * 2.5 - left++ * (row.w + h), (p[1] + q[1]) / 2]);
        continue;
      }
      if (e.d.kind === 'datum' && !(e.below || []).length && placeDatum(e, geom, faces, h)) {
        for (let i = 0; i < 12 && !set.text; i++) { // two datums on one spot: the later one stands further out
          const hit = group.find((o) => o !== e && o.path && !o.set.hidden && Math.abs(o.at[0] - e.at[0]) < 2.4 * h && Math.abs(o.at[1] - e.at[1]) < 2.4 * h && group.indexOf(o) < group.indexOf(e));
          if (!hit) break;
          e.at = [e.at[0] + e.way[0] * 2.6 * h, e.at[1] + e.way[1] * 2.6 * h];
        }
        continue;
      }
      const targets = e.d.kind === 'distance' ? [link.faces[0], ...link.faces2.slice(0, 1)] : [link.faces[0]];
      if (set.leaders && set.leaders.length) e.pts = set.leaders;
      else {
        const c = geom.verts(targets[0]).reduce((s, p, _, a) => s + dot(p, frame.u) / a.length, 0);
        const s = (set.text ? set.text[0] > c : c >= mid[0] - 1e-6) ? 1 : -1;
        const w = set.text ? set.text[1] - geom.verts(targets[0]).reduce((x, p, _, a) => x + dot(p, frame.v) / a.length, 0) : 1;
        e.pts = targets.map((id) => {
          const f = faces[id];
          const q = placeOn(id, frame, geom, h, [s, 0.45 * Math.sign(w || 1)]);
          if (q && f.type === 'plane') return Object.assign(q.p.slice(), { way: to2d(frame, q.n) });
          if (q && f.type === 'cylinder' && dot(q.n, q.p.map((x, i) => x - [f.x, f.y, f.z][i])) > 0) return q.p; // outside of a shaft: on its surface, not on its rim
          return anchorOn(id, frame, geom, s, 0.45 * Math.sign(w || 1));
        }).filter(Boolean);
      }
      e.depth = dot(e.pts[0], frame.n);
      e.ways = e.pts.map((p) => p.way);
      e.pts = e.pts.map((p) => [p[0], p[1], p[2]]);
      e.tips = e.pts.map((p) => to2d(frame, p)); // further leaders are projected into the callout's plane
      if (set.text) e.at = set.text;
      else sides[e.tips[0][0] >= mid[0] - 1e-6 ? 1 : -1].push(e);
    }
    for (const s of [1, -1]) {
      const col = sides[s].sort((a, b) => b.tips[0][1] - a.tips[0][1]);
      const tall = (e) => (e.blockH || e.row.h) + (e.d.kind === 'datum' ? 3 : 1.2) * h; // room for a neighbour's leader under a lone datum
      const total = col.reduce((t, e) => t + tall(e), 0);
      let y = Math.max(Math.min(v1 + 3 * h, (col[0]?.tips[0][1] ?? 0) + 3 * h), mid[1] + total / 2);
      for (const e of col) {
        e.at = [s > 0 ? u1 + 4 * h + e.row.w / 2 : u0 - 4 * h - (e.blockW || e.row.w) + e.row.w / 2, y - e.row.h / 2];
        y -= tall(e);
      }
    }
    for (const e of group) {
      if (e.head) continue;
      const { row, at } = e;
      const g = e.D ? distanceLines(row, at, ...e.pts.map((p) => to2d(frame, p)), e.D, h)
        : e.path ? datumLines(e) : withLeaders(row, at, e.tips, h, e.d.kind === 'datum', e.below, e.ways);
      for (const x of [Object.assign(e, { g }), ...(e.below || [])]) out.push(entry(x, e));
    }
  }
  return out;

  function entry(e, head) {
    const { row, at, g, view, frame } = e;
    const m = 0.35 * h;
    return { key: e.key, head: head.key, headAt: head.at, name: e.d.name, kind: e.d.kind, stepType: e.d.stepType || 'datum', view: view.id, frame, depth: head.depth,
      lines: g.lines, tris: g.tris, text: { count: row.lines.length, at }, // the first `count` lines are the lettering, centred on `at`
      box: [at[0] - row.w / 2 - m, at[1] - row.h / 2 - m, at[0] + row.w / 2 + m, at[1] + row.h / 2 + m],
      hidden: Boolean(e.set.hidden), leaders: head.pts };
  }
}

// Saved views to show and export: standard views that hold callouts, then the user's own.
export function pmiViews(callouts, pmi, geom) {
  const shown = callouts.filter((c) => !c.hidden);
  const views = STANDARD_VIEWS.map((v) => ({ ...v, items: shown.filter((c) => c.view === v.id).map((c) => c.key) })).filter((v) => v.items.length);
  for (const v of pmi.views || []) views.push({ ...v, custom: true, items: shown.filter((c) => c.view === v.id || (v.items || []).includes(c.key)).map((c) => c.key) });
  for (const v of views) {
    const f = frameOf(v);
    const pts = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [0, 1, 2].map((i) => ((k >> i) & 1 ? geom.max[i] : geom.min[i])));
    for (const c of shown) if (v.items.includes(c.key)) for (const l of c.lines) for (const p of l) pts.push(to3d(c.frame, c.depth, p));
    const span = (axis) => { let [a, b] = [Infinity, -Infinity]; for (const p of pts) { const x = dot(p, axis); if (x < a) a = x; if (x > b) b = x; } return [a, b]; };
    const [us, vs, ns] = [span(f.u), span(f.v), span(f.n)];
    v.target = to3d(f, (ns[0] + ns[1]) / 2, [(us[0] + us[1]) / 2, (vs[0] + vs[1]) / 2]);
    v.width = (us[1] - us[0]) * 1.08;
    v.height = (vs[1] - vs[0]) * 1.08;
    v.near = ns[1];
  }
  return views;
}
