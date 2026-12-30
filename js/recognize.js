// Automatic feature recognition: turns all CAD faces into holes, bosses, planes, cones, spheres and slots.
// Pure logic over face descriptions and the mesh. One pass over the triangles, so large models stay fast.
import { add, cross, dot, len, perp, sub, unit } from './project-model.js';

const BINS = 36; const SAME = 0.99999;
const canon = (d) => { const i = [2, 1, 0].find((k) => Math.abs(d[k]) > 1e-4); return d[i] < 0 ? d.map((v) => -v) : d; };
// A lookup that also finds values which round to the neighbouring cell.
class Near {
  constructor(step) { this.step = step; this.map = new Map(); }
  put(v, item) { const k = v.map((x) => Math.round(x / this.step)).join(','); const l = this.map.get(k); if (l) l.push(item); else this.map.set(k, [item]); }
  find(v, test) {
    const base = v.map((x) => Math.round(x / this.step)); const n = 3 ** v.length;
    for (let i = 0; i < n; i++) { let q = i; const k = base.map((b) => { const o = (q % 3) - 1; q = Math.floor(q / 3); return b + o; }).join(','); const hit = this.map.get(k)?.find(test); if (hit) return hit; }
    return null;
  }
}

function scan(mesh, faceId, visit) {
  const range = mesh.ranges.get(faceId); if (!range) return;
  for (let t = range[0]; t < range[1]; t++) {
    const [a, b, c] = [0, 1, 2].map((k) => { const i = mesh.idx[t * 3 + k] * 3; return [mesh.pos[i], mesh.pos[i + 1], mesh.pos[i + 2]]; });
    const n = cross(sub(b, a), sub(c, a)); const area = len(n) / 2; if (area > 1e-9) visit(a, b, c, n, area);
  }
}

// Centre of a sphere of known radius from its mesh corners, which lie on the true surface.
export function sphereCentre(mesh, faceIds) {
  let n = 0; const m = [0, 0, 0]; const pts = [];
  for (const f of faceIds) scan(mesh, f, (a, b, c) => { for (const p of [a, b, c]) if (pts.length < 4000) { pts.push(p); n++; for (let i = 0; i < 3; i++) m[i] += p[i]; } });
  if (n < 4) return null; const mean = m.map((v) => v / n); const A = [0, 1, 2, 3].map(() => [0, 0, 0, 0, 0]);
  for (const p of pts) { const q = sub(p, mean); const row = [2 * q[0], 2 * q[1], 2 * q[2], 1]; const y = dot(q, q); for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; A[i][4] += row[i] * y; } }
  for (let i = 0; i < 4; i++) {
    let p = i; for (let k = i + 1; k < 4; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k; [A[i], A[p]] = [A[p], A[i]]; if (Math.abs(A[i][i]) < 1e-9) return null;
    for (let k = 0; k < 4; k++) if (k !== i) { const f = A[k][i] / A[i][i]; for (let j = i; j < 5; j++) A[k][j] -= f * A[i][j]; }
  }
  return add(mean, [0, 1, 2].map((i) => A[i][4] / A[i][i]));
}

export const KINDS = { hole: 'Holes', boss: 'Bosses and shafts', slot: 'Slots', cone: 'Cones and countersinks', plane: 'Planes', sphere: 'Spheres', arc: 'Rounded edges and partial cylinders' };
const NAME = { hole: 'Hole', boss: 'Boss', slot: 'Slot', cone: 'Cone', plane: 'Plane', sphere: 'Sphere', arc: 'Arc' };

// Returns { items, patterns, skipped }. An item has { kind, type, faces, dia, name, note, ...shape }.
export function recognize(mesh, faces) {
  const rounds = []; const planes = []; const spheres = []; let skipped = 0;
  const axes = new Near(0.05); const flats = new Near(0.02);
  const ids = [...mesh.ranges.keys()].sort((a, b) => a - b);
  for (const id of ids) {
    const f = faces[id]; if (!f) { skipped++; continue; }
    if (f.type === 'cylinder' || f.type === 'cone') {
      const raw = [f.ax, f.ay, f.az]; const d = canon(raw); const same = dot(raw, d) > 0; const at = [f.x, f.y, f.z]; const o = add(at, d, -dot(at, d)); const [s0, s1] = same ? [f.s0, f.s1] : [-f.s1, -f.s0];
      const tol = f.type === 'cone' ? 0.05 : 0.002;
      const g = axes.find(o, (x) => x.type === f.type && dot(x.d, d) > SAME && len(sub(x.o, o)) < 0.02 && Math.abs(x.dia - f.dia) < tol && s0 - x.s1 <= x.dia / 2 && x.s0 - s1 <= x.dia / 2);
      if (g) { g.faces.push(id); g.s0 = Math.min(g.s0, s0); g.s1 = Math.max(g.s1, s1); } else { const x = { type: f.type, faces: [id], d, o, at, dia: f.dia, dmin: f.dmin, dmax: f.dmax, s0, s1 }; rounds.push(x); axes.put(o, x); }
    } else if (f.type === 'plane') {
      const d = canon([f.ax, f.ay, f.az]); const h = dot([f.x, f.y, f.z], d); const key = [h, d[0], d[1]];
      const g = flats.find(key, (x) => dot(x.d, d) > SAME && Math.abs(x.h - h) < 0.005); if (g) g.faces.push(id); else { const x = { type: 'plane', faces: [id], d, h }; planes.push(x); flats.put(key, x); }
    } else if (f.type === 'sphere') spheres.push({ type: 'sphere', faces: [id], dia: f.dia });
    else skipped++;
  }
  // how much of the circle each round feature covers, and whether material is outside (a hole) or inside
  for (const g of rounds) {
    const u = perp(g.d); const v = cross(g.d, u); const bins = new Uint8Array(BINS); let facing = 0; let area = 0; let sx = 0; let sy = 0; let lo = Infinity; let hi = -Infinity;
    for (const f of g.faces) scan(mesh, f, (a, b, c, n, s) => {
      const m = a.map((x, i) => (x + b[i] + c[i]) / 3); const w = sub(m, g.o); const x = dot(w, u); const y = dot(w, v); const r = Math.hypot(x, y) || 1; facing += (n[0] * (u[0] * x + v[0] * y) + n[1] * (u[1] * x + v[1] * y) + n[2] * (u[2] * x + v[2] * y)) / (2 * r); area += s; sx += (x / r) * s; sy += (y / r) * s;
      const q = [a, b, c].map((p) => { const e = sub(p, g.o); const t = dot(p, g.d); lo = Math.min(lo, t); hi = Math.max(hi, t); return Math.atan2(dot(e, v), dot(e, u)); });
      const k0 = Math.atan2(y, x); const rel = q.map((t) => { let k = t - k0; while (k > Math.PI) k -= 2 * Math.PI; while (k < -Math.PI) k += 2 * Math.PI; return k; }); const from = Math.floor(((k0 + Math.min(...rel)) / (2 * Math.PI)) * BINS + 1e-6); const to = Math.ceil(((k0 + Math.max(...rel)) / (2 * Math.PI)) * BINS - 1e-6);
      for (let k = from; k < Math.max(to, from + 1); k++) bins[((k % BINS) + BINS) % BINS] = 1;
    });
    g.cover = (bins.reduce((s, b) => s + b, 0) * 360) / BINS; g.inner = facing < 0; g.area = area; g.lo = lo; g.hi = hi; g.side = area && Math.hypot(sx, sy) > 1e-9 ? unit(add(u.map((x) => x * sx), v, sy)) : u; g.depth = hi - lo;
  }
  for (const g of planes) { g.area = 0; let c = [0, 0, 0]; for (const f of g.faces) scan(mesh, f, (a, b, e, n, s) => { g.area += s; c = add(c, a.map((x, i) => (x + b[i] + e[i]) / 3), s); }); g.c = g.area ? c.map((x) => x / g.area) : null; }
  const balls = [];
  for (const g of spheres) { g.c = sphereCentre(mesh, g.faces); if (!g.c) { skipped++; continue; } const o = balls.find((x) => Math.abs(x.dia - g.dia) < 0.002 && len(sub(x.c, g.c)) < 0.02); if (o) o.faces.push(...g.faces); else balls.push(g); }

  // slots: two half cylinders that face away from each other, joined by two flat sides
  const items = []; const used = new Set(); const sides = new Near(0.05); for (const p of planes) for (const s of [1, -1]) sides.put([p.h * s], { p, d: p.d.map((v) => v * s), h: p.h * s });
  const halves = rounds.filter((g) => g.type === 'cylinder' && g.inner && g.cover > 150 && g.cover < 215);
  const planeAt = (q, n) => { const h = dot(q, n); return sides.find([h], (x) => dot(x.d, n) > SAME && Math.abs(x.h - h) < 0.02)?.p; };
  const cells = new Map(); halves.forEach((g) => { const k = Math.round(g.dia * 100); for (const j of [k - 1, k, k + 1]) { if (!cells.has(j)) cells.set(j, []); if (j === k) cells.get(j).push(g); } });
  for (const a of halves) {
    if (used.has(a)) continue; const k = Math.round(a.dia * 100); let best = null;
    for (const j of [k - 1, k, k + 1]) for (const b of cells.get(j) || []) {
      if (b === a || used.has(b) || dot(a.d, b.d) < SAME || Math.abs(a.dia - b.dia) > 0.005 || Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) < 0.5 * Math.min(a.depth, b.depth)) continue;
      const w = sub(b.o, a.o); const gap = len(w); if (gap < 0.05 || (best && gap >= best.gap)) continue; const u = unit(w); if (dot(a.side, u) > -0.97 || dot(b.side, u) < 0.97) continue;
      const n = cross(a.d, u); const q = add(a.o, u, gap / 2); const p1 = planeAt(add(q, n, a.dia / 2), n); const p2 = planeAt(add(q, n, -a.dia / 2), n.map((v) => -v)); if (p1 && p2) best = { b, gap, u, p1, p2 };
    }
    if (!best) continue; const { b, gap, u } = best; used.add(a); used.add(b); const lo = Math.max(a.lo, b.lo); const hi = Math.min(a.hi, b.hi);
    const near = (p) => p.faces.filter((f) => { let on = false; const c = add(a.o, u, gap / 2); scan(mesh, f, (x, y, z) => { const m = x.map((v, i) => (v + y[i] + z[i]) / 3); if (Math.abs(dot(sub(m, c), u)) <= gap / 2 + 0.01 && dot(m, a.d) >= lo - 0.01 && dot(m, a.d) <= hi + 0.01) on = true; }); return on; });
    const flat = [...near(best.p1), ...near(best.p2)];
    items.push({ kind: 'slot', type: 'slot', faces: [...a.faces, ...b.faces, ...flat], round: [...a.faces, ...b.faces], flat, dia: a.dia, geometry: { kind: 'slot', p: add(add(a.o, u, gap / 2), a.d, (lo + hi) / 2), d: a.d, u, width: a.dia, length: gap + a.dia, h0: -(hi - lo) / 2, h1: (hi - lo) / 2 } });
  }
  const inSlot = new Set(items.flatMap((s) => s.flat));
  for (const g of rounds) if (!used.has(g)) items.push({ ...g, kind: g.type === 'cone' && g.cover >= 300 ? 'cone' : g.cover < 300 ? 'arc' : g.inner ? 'hole' : 'boss', c: add(g.o, g.d, (g.lo + g.hi) / 2) });
  for (const g of planes) { const f = g.faces.filter((x) => !inSlot.has(x)); if (f.length && g.area) items.push({ ...g, faces: f, kind: 'plane' }); }
  for (const g of balls) items.push({ ...g, kind: 'sphere' });

  // features on one axis belong together: a hole with a counterbore, countersink or step
  const stacks = new Near(0.05); const lists = [];
  for (const g of items.filter((x) => ['hole', 'cone'].includes(x.kind) && x.inner !== false)) { let s = stacks.find(g.o, (x) => dot(x[0].d, g.d) > SAME && len(sub(x[0].o, g.o)) < 0.05 && x.some((y) => g.lo - y.hi < 1 && y.lo - g.hi < 1)); if (!s) { s = []; lists.push(s); stacks.put(g.o, s); } s.push(g); }
  for (const s of lists.filter((x) => x.length > 1)) { s.sort((a, b) => a.dia - b.dia); const text = s.map((g) => `${g.kind === 'cone' ? 'cone ' : ''}Ø${Number(g.dia.toFixed(2))}`).join(' + '); s.forEach((g) => { g.note = `on one axis: ${text}`; }); }

  // equal holes: circle, line or loose pattern
  const patterns = []; const equal = new Map();
  for (const g of items.filter((x) => x.kind === 'hole')) { const k = `${Math.round(g.dia * 100)}|${g.d.map((v) => Math.round(v * 1000)).join()}|${Math.round(g.lo * 10)}|${Math.round(g.hi * 10)}`; if (!equal.has(k)) equal.set(k, []); equal.get(k).push(g); }
  for (const l of equal.values()) {
    if (l.length < 2) continue; const n = l.length; const c = l.reduce((s, g) => add(s, g.o, 1 / n), [0, 0, 0]); const r = l.map((g) => len(sub(g.o, c))); const R = r.reduce((s, v) => s + v, 0) / n; const u = perp(l[0].d); const v = cross(l[0].d, u); let form = 'equal holes'; let extra = {};
    if (n > 2 && R > 0.1 && r.every((x) => Math.abs(x - R) < 0.05)) { const a = l.map((g) => Math.atan2(dot(sub(g.o, c), v), dot(sub(g.o, c), u))).sort((x, y) => x - y); const even = a.every((x, i) => Math.abs((i ? x - a[i - 1] : x + 2 * Math.PI - a[n - 1]) - (2 * Math.PI) / n) < 0.005); form = even ? `on a Ø${(2 * R).toFixed(2)} circle, evenly spaced` : `on a Ø${(2 * R).toFixed(2)} circle`; if (n === 4 && !even) form = `in a rectangle, ${form}`; extra = { circle: 2 * R }; } else if (n > 2) { const e = sub(l.reduce((m, g) => (len(sub(g.o, l[0].o)) > len(sub(m.o, l[0].o)) ? g : m)).o, l[0].o); if (l.every((g) => len(cross(sub(g.o, l[0].o), unit(e))) < 0.05)) form = 'in a row'; }
    const id = patterns.length; l.forEach((g) => { g.pattern = id; }); patterns.push({ id, items: l, text: `${n}x Ø${Number(l[0].dia.toFixed(3))} ${form}`, ...extra });
  }
  const order = Object.keys(KINDS); const count = {};
  items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || (b.area || 0) - (a.area || 0) || a.faces[0] - b.faces[0]);
  for (const g of items) { count[g.kind] = (count[g.kind] || 0) + 1; g.name = `${NAME[g.kind]}_${count[g.kind]}`; }
  return { items, patterns, skipped };
}
