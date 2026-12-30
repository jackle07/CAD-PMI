// Turns linked balloons and datums into drawable PMI callouts: strokes, arrowheads and leader lines.
// The 3D view and the AP242 export both use this output, so the exported callouts match the screen.
// Everything is laid out in a flat view plane: u runs right, v runs up, n points at the viewer.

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

// ------------------------------------------------------------------ stroke font (cap height 6 units)
const arc = (cx, cy, rx, ry, a0, a1, n = 10) => Array.from({ length: n + 1 }, (_, i) => {
  const t = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
  return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
});
const P = (s) => s.split('|').map((l) => l.trim().split(' ').map((p) => p.split(',').map(Number)));
const GLYPHS = {
  0: [4, [[...arc(2, 4, 2, 2, 0, 180), ...arc(2, 2, 2, 2, 180, 360), [4, 4]]]],
  1: [2.4, P('0,4.6 1.6,6 1.6,0')],
  2: [4, [[...arc(2, 4.2, 2, 1.8, 165, -35), [0, 0], [4, 0]]]],
  3: [4, [[...arc(1.9, 4.5, 1.8, 1.5, 155, -90), ...arc(1.9, 1.6, 2.1, 1.6, 90, -155)]]],
  4: [4, P('3,0 3,6 0,1.8 4,1.8')],
  5: [4, [[[3.7, 6], [0.5, 6], [0.2, 3.2], ...arc(1.9, 1.95, 2.1, 1.95, 130, -150)]]],
  6: [4, [[[3.3, 6], [0.9, 3.6], ...arc(2, 1.9, 2, 1.9, 150, 510, 18)]]],
  7: [4, P('0,6 4,6 1.4,0')],
  8: [4, [arc(2, 4.55, 1.7, 1.45, 0, 360, 16), arc(2, 1.55, 2, 1.55, 0, 360, 16)]],
  9: [4, [[[0.7, 0], [3.1, 2.4], ...arc(2, 4.1, 2, 1.9, -30, 330, 18)]]],
  A: [4, P('0,0 2,6 4,0|0.7,2 3.3,2')],
  B: [4, [[[0, 0], [0, 6], [2.2, 6], ...arc(2.2, 4.6, 1.5, 1.4, 90, -90), [0, 3.2]], [[2.2, 3.2], ...arc(2.2, 1.6, 1.8, 1.6, 90, -90), [0, 0]]]],
  C: [4, [arc(2.3, 3, 2.3, 3, 48, 312, 16)]],
  D: [4, [[[0, 0], [0, 6], [1.4, 6], ...arc(1.4, 3, 2.6, 3, 90, -90), [0, 0]]]],
  E: [3.6, P('3.6,0 0,0 0,6 3.6,6|0,3.1 2.8,3.1')],
  F: [3.6, P('0,0 0,6 3.6,6|0,3.1 2.8,3.1')],
  G: [4, [[...arc(2.2, 3, 2.2, 3, 48, 340, 16), [4.2, 2.8], [2.6, 2.8]]]],
  H: [4, P('0,0 0,6|4,0 4,6|0,3.1 4,3.1')],
  L: [3.4, P('0,6 0,0 3.4,0')],
  M: [4.4, P('0,0 0,6 2.2,2 4.4,6 4.4,0')],
  P: [3.8, [[[0, 0], [0, 6], [2.1, 6], ...arc(2.1, 4.4, 1.7, 1.6, 90, -90), [0, 2.8]]]],
  R: [4, [[[0, 0], [0, 6], [2.1, 6], ...arc(2.1, 4.5, 1.7, 1.5, 90, -90), [0, 3]], [[2, 3], [4, 0]]]],
  T: [4, P('0,6 4,6|2,6 2,0')],
  X: [3.6, P('0,0 3.6,4.6|0,4.6 3.6,0')],
  '.': [0.8, P('0.2,0 0.6,0 0.6,0.5 0.2,0.5 0.2,0')],
  '+': [3.4, P('0,3 3.4,3|1.7,1.3 1.7,4.7')],
  '-': [3, P('0,3 3,3')],
  '/': [3, P('0,-0.4 3,6.4')],
  '±': [3.4, P('0,3.6 3.4,3.6|1.7,1.9 1.7,5.3|0,1 3.4,1')],
  'Ø': [4.6, [arc(2.3, 3, 2.3, 2.3, 0, 360, 20), [[0.3, 0], [4.3, 6]]]],
  '°': [1.8, [arc(0.9, 5.1, 0.9, 0.9, 0, 360, 12)]],
  '?': [3.4, [[...arc(1.7, 4.5, 1.7, 1.5, 170, -60), [1.7, 2.6], [1.7, 1.7]], [[1.7, 0.5], [1.7, 0]]]],
  ' ': [1.8, []],
};
const GAP = 1.3;

// GD&T symbols, centred in a 6 x 6 box
const SYMBOLS = {
  position: [arc(3, 3, 1.9, 1.9, 0, 360, 20), ...P('0.2,3 5.8,3|3,0.2 3,5.8')],
  flatness: P('0,1.2 1.6,4.8 6,4.8 4.4,1.2 0,1.2'),
  straightness: P('0,3 6,3'),
  circularity: [arc(3, 3, 2.6, 2.6, 0, 360, 22)],
  cylindricity: [arc(3, 3, 1.8, 1.8, 0, 360, 20), ...P('-0.1,0.4 2.5,5.6|3.5,0.4 6.1,5.6')],
  perpendicularity: P('0.2,0.4 5.8,0.4|3,0.4 3,5.6'),
  parallelism: P('0.4,0.4 3,5.6|3,0.4 5.6,5.6'),
  angularity: P('5.6,5 0.2,0.6 5.8,0.6'),
  line_profile: [arc(3, 1.4, 2.8, 3.2, 0, 180, 16)],
  surface_profile: [[...arc(3, 1.4, 2.8, 3.2, 0, 180, 16), [5.8, 1.4]]],
  concentricity: [arc(3, 3, 2.7, 2.7, 0, 360, 22), arc(3, 3, 1.4, 1.4, 0, 360, 16)],
  coaxiality: [arc(3, 3, 2.7, 2.7, 0, 360, 22), arc(3, 3, 1.4, 1.4, 0, 360, 16)],
  symmetry: P('1.2,4.6 4.8,4.6|0,3 6,3|1.2,1.4 4.8,1.4'),
  circular_runout: P('1,0.6 5,5.6|3.5,4.9 5,5.6 4.8,3.9'),
  total_runout: P('0.2,0.6 3.4,0.6|0.2,0.6 3,5.2|1.6,4.5 3,5.2 2.8,3.5|3.4,0.6 6.2,5.2|4.8,4.5 6.2,5.2 6,3.5'),
};

function textRun(str, h) {
  const s = h / 6;
  const lines = [];
  let x = 0;
  for (const ch of str) {
    const [w, strokes] = GLYPHS[ch] || GLYPHS[ch.toUpperCase()] || GLYPHS['?'];
    for (const l of strokes) lines.push(l.map(([a, b]) => [(x + a) * s, b * s]));
    x += w + GAP;
  }
  return { w: Math.max(0, x - GAP) * s, lines };
}
const moved = (lines, dx, dy) => lines.map((l) => l.map(([a, b]) => [a + dx, b + dy]));
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];

// A row of framed or plain cells centred on (0, 0): returns { lines, w, h }
function cells(parts, h, framed) {
  const pad = framed ? 0.55 * h : 0;
  const H = framed ? 2 * h : h;
  const lines = [];
  let x = 0;
  const runs = parts.map((p) => {
    if (p.symbol) return { w: h * 1.05, lines: moved((SYMBOLS[p.symbol] || []).map((l) => l.map(([a, b]) => [(a * h * 1.05) / 6, (b * h * 1.05) / 6])), 0, -0.025 * h) };
    const run = textRun(p.text, h);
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
  const n = key.slice(1);
  if (link.callout === 'gdt') {
    const g = link.gdt || {};
    return { kind: 'gdt', name: `Balloon ${n} ${(g.kind || '').replace(/_/g, ' ')}`, framed: true, stepType: (g.kind || '').replace(/_/g, ' '),
      parts: [{ symbol: g.kind }, { text: `${g.dia ? 'Ø' : ''}${String(g.value ?? '').replace(',', '.') || '?'}`, mod: g.mod || null },
        ...(g.refs || []).filter(Boolean).map((r) => ({ text: r }))] };
  }
  const clean = (s) => String(s ?? '').replace(/,/g, '.').trim();
  const tol = clean(link.tolerance);
  const body = `${clean(link.nominal) || '?'}${/^±/.test(tol) ? tol : tol && ` ${tol}`}`;
  if (link.callout === 'distance') return { kind: 'distance', name: `Balloon ${n} distance`, stepType: 'linear dimension', parts: [{ text: body }] };
  const count = axisCount(link.faces, faces);
  const pre = { diameter: 'Ø', radius: 'R' }[link.dim_type] || '';
  return { kind: 'size', name: `Balloon ${n} ${link.dim_type || 'size'}`, stepType: link.dim_type === 'radius' ? 'radial dimension' : link.dim_type === 'diameter' ? 'diameter dimension' : 'linear dimension',
    parts: [{ text: `${count > 1 ? `${count}X ` : ''}${pre}${body}${link.dim_type === 'angle' ? '°' : ''}` }] };
}

// geom: { verts(id) -> [[x,y,z]...], tris(id) -> [[p,q,r]...], normal(id) -> unit vector or null, min, max }
function autoView(d, link, faces, geom) {
  const id = link.faces[0];
  const f = faces[id];
  const pick = (list, score) => list.map((v) => [score(v), v]).sort((a, b) => a[0] - b[0])[0][1];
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

// ------------------------------------------------------------------ building each callout
function arrow(tip, from, h) {
  const d = [tip[0] - from[0], tip[1] - from[1]];
  const l = Math.hypot(...d) || 1;
  const [x, y] = [d[0] / l, d[1] / l];
  const b = [tip[0] - x * h * 0.95, tip[1] - y * h * 0.95];
  return { tri: [tip, [b[0] - y * h * 0.2, b[1] + x * h * 0.2], [b[0] + y * h * 0.2, b[1] - x * h * 0.2]], base: b };
}

function withLeaders(row, at, tips, h, datum) {
  const lines = moved(row.lines, ...at);
  const tris = [];
  for (const tip of tips) {
    const side = tip[0] >= at[0] ? 1 : -1;
    const start = [at[0] + side * (row.w / 2 + (datum ? 0 : 0.3 * h)), at[1]];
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

// Returns one entry per callout: { key, name, kind, stepType, view, frame, depth, lines, tris, box, at, leaders }.
export function buildCallouts({ links, datums, faces, geom, pmi }) {
  const h = pmiHeight(geom, pmi);
  const views = allViews(pmi);
  const entries = [
    ...Object.keys(datums).sort().map((l) => [`d${l}`, datums[l]]),
    ...Object.keys(links).map(Number).sort((a, b) => a - b).map((n) => [`b${n}`, links[n]]),
  ].filter(([, L]) => (L.faces || []).some((f) => faces[f]));
  const list = entries.map(([key, L]) => {
    const link = { ...L, faces: L.faces.filter((f) => faces[f]), faces2: (L.faces2 || []).filter((f) => faces[f]) };
    const d = describe(key, link, faces);
    const set = (pmi.items || {})[key] || {};
    const view = views.find((v) => v.id === set.view) || autoView(d, link, faces, geom);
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
    for (const e of group) {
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
      const targets = e.d.kind === 'distance' ? [link.faces[0], ...link.faces2.slice(0, 1)] : [link.faces[0]];
      if (set.leaders && set.leaders.length) e.pts = set.leaders;
      else {
        const c = geom.verts(targets[0]).reduce((s, p, _, a) => s + dot(p, frame.u) / a.length, 0);
        const s = (set.text ? set.text[0] > c : c >= mid[0] - 1e-6) ? 1 : -1;
        const w = set.text ? set.text[1] - geom.verts(targets[0]).reduce((x, p, _, a) => x + dot(p, frame.v) / a.length, 0) : 1;
        e.pts = targets.map((id) => anchorOn(id, frame, geom, s, 0.45 * Math.sign(w || 1))).filter(Boolean);
      }
      e.depth = dot(e.pts[0], frame.n);
      e.tips = e.pts.map((p) => to2d(frame, p)); // further leaders are projected into the callout's plane
      if (set.text) e.at = set.text;
      else sides[e.tips[0][0] >= mid[0] - 1e-6 ? 1 : -1].push(e);
    }
    for (const s of [1, -1]) {
      const col = sides[s].sort((a, b) => b.tips[0][1] - a.tips[0][1]);
      const total = col.reduce((t, e) => t + e.row.h + h, 0);
      let y = Math.max(Math.min(v1 + 3 * h, (col[0]?.tips[0][1] ?? 0) + 3 * h), mid[1] + total / 2);
      for (const e of col) {
        e.at = [s > 0 ? u1 + 4 * h + e.row.w / 2 : u0 - 4 * h - e.row.w / 2, y - e.row.h / 2];
        y -= e.row.h + h;
      }
    }
    for (const e of group) {
      const { row, at } = e;
      const g = e.D ? distanceLines(row, at, ...e.pts.map((p) => to2d(frame, p)), e.D, h)
        : withLeaders(row, at, e.tips, h, e.d.kind === 'datum');
      const m = 0.35 * h;
      out.push({ key: e.key, name: e.d.name, kind: e.d.kind, stepType: e.d.stepType || 'datum', view: view.id, frame, depth: e.depth,
        lines: g.lines, tris: g.tris, at, box: [at[0] - row.w / 2 - m, at[1] - row.h / 2 - m, at[0] + row.w / 2 + m, at[1] + row.h / 2 + m],
        hidden: Boolean(e.set.hidden), leaders: e.pts });
    }
  }
  return out;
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
