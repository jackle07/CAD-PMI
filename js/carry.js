// Takes the work on one CAD over to another version of it: features, measuring paths, constructions, coordinate systems,
// characteristics, balloon links, datums and callout positions. Uses the result of compare.js. Pure logic, no page.
import { add, calloutKey, cadValue, charName, checkCharacteristic, cross, dot, featureById, geometryOf, len, newId, removal, rootFaces, sub, systemFrame, systemOf, toLink, tryGeometry, unit, usesSystem } from './project-model.js';
import { featureShape, groupOf, measuredGeometry, splitFeatures } from './measure-plan.js';
import { angleAt, anglesOf, gridAxes, loopsOf, onPatch, pathPoints } from './strategy.js';
import { STANDARD_VIEWS } from './pmi-layout.js';
import { sectionChain, spreadOn } from './section.js';
import { recognize } from './recognize.js';
import { angleOfTurn, isStill, moveBy, turnBy, vecText } from './compare.js';

const NEAR = 1e-3; const RAD = Math.PI / 180; const num = (v, d = 3) => String(Number(v.toFixed(d)) || 0); const neg = (d) => d.map((v) => -v);
const wide = (a, b) => ((a - b + 540) % 360) - 180; // difference of two angles

function moveGeometry(g, T) { const out = { ...g, p: moveBy(T, g.p) }; for (const k of ['d', 'u', 'normal']) if (g[k]) out[k] = turnBy(T, g[k]); for (const k of ['a', 'b', 'apex']) if (g[k]) out[k] = moveBy(T, g[k]); if (g.pts) out.pts = g.pts.map((p) => moveBy(T, p)); return out; }
// How far two shapes of the same kind are apart. The middle of a plane or the ends of a hole may differ, they are not measured.
function apart(a, b) {
  if (a.kind !== b.kind) return Infinity; let g = 0; const w = sub(b.p, a.p); if (a.d && a.kind !== 'point' && a.kind !== 'surface') g = Math.max(g, len(cross(a.d, b.d)) * 10); for (const k of ['r', 'r2', 'angle', 'length', 'width']) if (a[k] !== undefined && b[k] !== undefined) g = Math.max(g, Math.abs(a[k] - b[k]));
  if (a.kind === 'plane') return Math.max(g, Math.abs(dot(w, a.d))); if (['line', 'cylinder', 'cone'].includes(a.kind)) return Math.max(g, len(sub(w, a.d.map((v) => v * dot(w, a.d)))), a.apex ? len(sub(a.apex, b.apex)) / 20 : 0); return Math.max(g, len(w));
}
const sameWay = (a, b) => !a.d || !b.d || dot(a.d, b.d) > 0;

// ---------------------------------------------------------------- one path
// A and B: { g, round, patch, geometry } before and after. P moves a place, V turns a direction, moved: the surface is not where it was, so points are put back on it.
export function carryPath(path, A, B, P, V, moved = false) {
  const p = structuredClone(path); const flip = A.g.axis && B.g.axis && dot(V(A.g.axis), B.g.axis) < 0; const { round } = B; const spin = (d, axis) => { const [u, v] = anglesOf(axis); return (Math.atan2(dot(d, v), dot(d, u)) / RAD + 360) % 360; };
  const ang = (a) => { const [u, v] = anglesOf(A.g.axis); return spin(V(add(u.map((x) => x * Math.cos(a * RAD)), v, Math.sin(a * RAD))), B.g.axis); }; const tidy = (v) => (Math.abs(v - Math.round(v * 1e4) / 1e4) < 1e-6 ? Math.round(v * 1e4) / 1e4 : v) || 0;
  const height = (s) => { const h = dot(P(A.round.axisAt(s)), B.g.axis); const m = Math.min(0.5, (round.hi - round.lo) / 4); const [lo, hi] = s < A.round.lo + m || s > A.round.hi - m ? [round.lo, round.hi] : [round.lo + m, round.hi - m]; return tidy(Math.max(lo, Math.min(hi, h))); };
  const from = () => { const sweep = p.sweep ?? 360; return tidy(ang((p.start || 0) + (flip && sweep < 360 ? sweep : 0))); }; const place = (q) => { const w = P(q.p || q); if (!moved) return q.p ? { ...q, p: w, ...(q.n ? { n: V(q.n) } : {}) } : w; const h = onPatch(B.patch, w); return q.p ? { ...q, p: h.p, ...(q.n ? { n: h.n } : {}) } : h.p; };
  if (p.type === 'circle' && A.round && round) { p.s = height(p.s); p.start = from(); } else if (p.type === 'helix') { p.s0 = height(p.s0); p.s1 = height(p.s1); p.start = tidy(ang(p.start || 0)); if (flip) p.turns = -p.turns; } else if (p.type === 'genline') { p.s0 = height(p.s0); p.s1 = height(p.s1); p.angle = tidy(ang(p.angle)); } else if (p.type === 'latitude') { const [u, v] = anglesOf(p.axis); const a = (p.start || 0) * RAD; const d = V(add(u.map((x) => x * Math.cos(a)), v, Math.sin(a))); p.axis = V(p.axis); p.start = tidy(spin(d, p.axis)); } else if (p.type === 'ring') { p.center = P(p.center); p.start = from(); } else if (p.type === 'grid') { p.center = P(p.center); p.turn = tidy(spin(V(gridAxes(p, A.g)[0]), B.g.axis)); } else if (p.type === 'edge') {
    const old = loopsOf(A.patch)[p.loop || 0]; const now = loopsOf(B.patch); if (old && now.length) {
      const some = old.pts.filter((_, i) => i % Math.ceil(old.pts.length / 24) === 0).map(P); const far = (l) => some.reduce((s, q) => s + Math.min(...l.pts.map((w) => len(sub(w, q)))), 0) + Math.abs(l.length - old.length) * 0.2; p.loop = now.reduce((m, l, i) => (far(l) < far(now[m]) - 1e-9 ? i : m), 0); const l = now[p.loop];
      const start = P(placeOn(old.pts, old.length * (((p.start || 0) / 100) % 1))); let best = { d: Infinity, at: 0 }; let run = 0; for (let i = 1; i < l.pts.length; i++) { const [a, b] = [l.pts[i - 1], l.pts[i]]; const e = sub(b, a); const k = Math.max(0, Math.min(1, dot(sub(start, a), e) / (dot(e, e) || 1))); const d = len(sub(start, add(a, e, k))); if (d < best.d) best = { d, at: run + len(e) * k }; run += len(e); } p.start = tidy((100 * best.at) / (l.length || 1)) % 100;
    }
  } else if (p.pts) p.pts = p.pts.map(place);
  if (p.off?.length && A.points && !['points'].includes(p.type)) { // points that were switched off are found again by their place
    const was = A.points(path); const now = B.points(p); p.off = [...new Set(p.off.map((i) => { const o = was.find((q) => q.i === i); if (!o) return null; const w = P(o.p); let best = null; for (const q of now) { const d = len(sub(q.p, w)); if (!best || d < best.d) best = { d, i: q.i }; } return best && best.d < 1.5 ? best.i : null; }).filter((i) => i !== null))].sort((a, b) => a - b); if (!p.off.length) delete p.off;
  }
  return p;
}
function placeOn(pts, want) { let run = 0; for (let i = 1; i < pts.length; i++) { const d = len(sub(pts[i], pts[i - 1])); if (run + d >= want) return add(pts[i - 1], sub(pts[i], pts[i - 1]), (want - run) / (d || 1)); run += d; } return pts[0]; }

// ---------------------------------------------------------------- features that lie on the CAD
function side(mesh, faces, f, ids, geometry) {
  const group = f.type === 'curve' ? { type: 'surface', faces: ids } : groupOf({ type: f.type, faces: ids }, faces); if (!group) return null; const shape = featureShape(mesh, group); if (!shape) return null; const more = { patch: shape.patch, geometry };
  return { g: group, round: shape.round, patch: shape.patch, base: measuredGeometry(mesh, group), points: (p) => pathPoints(p, group, shape.round, more), split: f.type === 'surface' || f.type === 'slot' || f.type === 'curve' ? 1 : splitFeatures(ids, faces).length };
}
function shiftOf(a, b, A, B) { // how the surface itself moved, seen after the part was put in place
  if (!a || !b || a.kind !== b.kind) return [0, 0, 0]; const w = sub(b.p, a.p);
  if (a.kind === 'plane') return a.d.map((v) => v * dot(w, a.d)); if (a.kind === 'sphere') return w;
  if (['cylinder', 'cone'].includes(a.kind)) { const along = dot(w, a.d); const across = sub(w, a.d.map((v) => v * along)); const same = Math.abs(a.h1 - a.h0 - (b.h1 - b.h0)) < 0.01; return same && Math.abs(along) > 0.002 ? w : across; }
  return Math.abs(A.patch.area - B.patch.area) < 0.01 * A.patch.area ? w : [0, 0, 0];
}

const RANK = ['same', 'outline', 'moved', 'changed', 'check', 'missing'];
const worse = (a, b) => (RANK.indexOf(a) > RANK.indexOf(b) ? a : b);

function carryFeature(f, x) { // x: { pre, cmp, faceMap, picked, T, S }
  const { pre, cmp, T } = x; const old = pre.old; const neu = pre.neu; const picked = x.picked[f.id]; const states = f.faces.map((id) => cmp.olds.get(id)).filter(Boolean); const faces = [...new Set(f.faces.flatMap((id) => x.faceMap(id)))].sort((a, b) => a - b); const flat = moveGeometry(f.geometry, T); const text = [];
  const missing = (why) => ({ feature: { ...f, faces: [], geometry: flat, missing: true, ...(f.at ? { at: moveAt(f.at, (p) => moveBy(T, p), (d) => turnBy(T, d)) } : {}) }, state: 'missing', text: why, paths: (l) => l.map((p) => ({ path: p, kept: true })) });
  if (!faces.length) return missing(f.faces.length ? (f.faces.length > 1 ? 'Its faces are not in the new CAD' : 'Its face is not in the new CAD') : 'It had no face before either');
  const A = side(old.mesh, old.faces, f, f.faces, f.geometry); if (!A) return missing('Its old faces could not be read'); let use = faces; let B = side(neu.mesh, neu.faces, f, use, f.geometry); if (!B) return missing('The new faces have no usable shape');
  const wanted = A.g.type; if (B.g.type !== wanted) return missing(`The new face is a ${B.g.type}, this is a ${wanted}`); let state = 'same';
  if (B.split > 1 && A.split < 2) { use = [...B.g.faces]; B = side(neu.mesh, neu.faces, f, use, f.geometry); state = 'check'; text.push('It is more than one surface now, the first one is used'); }
  const inPlace = A.base && moveGeometry(A.base, T); if (B.base && inPlace && !sameWay(inPlace, B.base)) { const b = B.base; if (b.kind !== 'plane') { b.d = neg(b.d); if (b.h0 !== undefined) [b.h0, b.h1] = [-b.h1, -b.h0]; } }
  const by = f.type === 'curve' ? [0, 0, 0] : shiftOf(inPlace, B.base, A, B); const far = len(by) >= 0.002; const kept = !picked && !far && states.every((s) => s.state === 'same'); const moved = !kept && (far || states.some((s) => s.state !== 'same') || Boolean(picked));
  const P = (p) => { const q = moveBy(T, p); return far ? add(q, by) : q; }; const V = (d) => turnBy(T, d); const out = { ...f, faces: use }; delete out.missing; const s0 = A.round;
  if (f.at) {
    const at = moveAt(f.at, P, V); let gap = 0; const snap = (q, n) => { if (!moved) return { p: q, n }; const h = onPatch(B.patch, q); gap = Math.max(gap, len(sub(h.p, q))); return { p: h.p, n: h.n }; };
    if (f.type === 'circle' && s0 && B.round) { const h = dot(P(s0.axisAt(f.at.s)), B.g.axis); at.s = Math.max(B.round.lo, Math.min(B.round.hi, h)); gap = Math.abs(at.s - h); } else if (f.type === 'point') Object.assign(at, snap(at.p, at.n)); else if (f.type === 'line') { at.a = snap(at.a).p; const e = snap(at.b, at.n); at.b = e.p; at.n = e.n || at.n; } else if (at.section && moved) {
      try { const chain = sectionChain(neu.mesh, at.section, at.section.near, at.section.whole ? null : x.faceMap(f.at.section.fid)[0] ?? null); if (!chain) throw new Error(); const pts = spreadOn(chain, at.section.count); at.pts = pts.map(({ p, n }) => ({ p, n })); at.closed = chain.closed; at.section.length = chain.length; out.faces = [...new Set(pts.map((q) => q.fid))]; } catch { state = 'check'; text.push('The cut does not meet its face any more'); at.pts = at.pts.map((q) => snap(q.p, q.n)); }
    } else if (at.pts) at.pts = at.pts.map((q) => snap(q.p, q.n));
    if (at.section) at.section.fid = x.faceMap(f.at.section.fid)[0] ?? out.faces[0]; if (gap > 0.05) { state = 'check'; text.push(`Its place was ${num(gap, 2)} mm off the new surface, so it was put back on it`); } out.at = at;
  }
  if (f.type === 'slot') { const it = x.slot(use); if (!it) return missing('The new faces do not make a slot'); out.geometry = it.geometry; if (!sameWay(flat, it.geometry)) { out.geometry = { ...it.geometry, d: neg(it.geometry.d) }; [out.geometry.h0, out.geometry.h1] = [-it.geometry.h1, -it.geometry.h0]; } if (dot(flat.u, out.geometry.u) < 0) out.geometry.u = neg(out.geometry.u); } else if (f.type === A.g.type || !f.at) out.geometry = B.base; else { out.geometry = measuredGeometry(neu.mesh, B.g, f.type, out.at); if (out.geometry?.d && !sameWay(flat, out.geometry) && f.type === 'circle') out.geometry.d = neg(out.geometry.d); }
  if (!out.geometry) return missing('The new faces have no usable shape');
  const g = out.geometry; const w = flat; const was = [];
  if (w.r !== undefined && Math.abs(w.r - g.r) >= 0.001) was.push(`Ø${num(2 * w.r)} is now Ø${num(2 * g.r)}`); for (const [k, t, u] of [['angle', 'Angle', '°'], ['length', 'Length', ''], ['width', 'Width', '']]) if (w[k] !== undefined && Math.abs(w[k] - g[k]) >= 0.005) was.push(`${t} ${num(w[k])}${u} is now ${num(g[k])}${u}`);
  const d = f.type === 'slot' ? sub(g.p, w.p) : by; if (len(d) >= 0.002) was.push(`Moved ${num(len(d))} mm (${vecText(d)})`); const turn = w.d && g.d && !['surface', 'point'].includes(g.kind) ? (Math.asin(Math.min(1, len(cross(w.d, g.d)))) / RAD) : 0; if (turn > 0.005) was.push(`Tilted ${num(turn)}°`);
  if (was.length) state = worse(state, was.some((t) => /is now/.test(t)) ? 'changed' : 'moved'); text.unshift(...was);
  if (!picked) { const gone = states.filter((s) => s.state === 'removed').length; if (gone) { state = 'check'; text.push(`${gone} of its ${f.faces.length} faces are gone`); } if (states.some((s) => !s.sure)) { state = 'check'; text.push('Not certain that this is the same feature'); } const ch = states.find((s) => s.dev !== undefined); if (ch) { state = worse(state, ch.faint ? 'check' : 'changed'); text.push(ch.faint ? 'Its curved shape may have changed slightly' : `Its shape changed by up to ${num(ch.dev, 2)} mm`); } const spot = f.at && !f.at.section; if (!spot && state === 'same' && states.some((s) => s.state === 'outline')) { state = 'outline'; text.push('Same surface, its edges changed'); } if (!spot && state === 'same' && states.some((s) => s.state === 'changed')) { state = 'outline'; text.push('Its edges changed'); } } else text.push('Face chosen by you');
  const after = { ...B, points: (p) => pathPoints(p, B.g, B.round, { patch: B.patch, geometry: out.geometry }) }; const off = (S, p, geo) => { const skip = new Set(p.off || []); return S.points(p).filter((q) => !skip.has(q.i) && onPatch(S.patch, q.p).d > 0.35).length; };
  return { feature: out, state, text: text.join('. '), paths: (l) => l.map((p) => { try { const path = carryPath(p, A, after, P, V, moved); const lost = moved || state !== 'same' ? off(after, path) : 0; const before = lost ? off(A, p) : 0; return { path, lost: lost > before ? lost : 0, count: after.points(path).length }; } catch { return { path: p, broken: true }; } }) };
}
function moveAt(at, P, V) {
  const out = structuredClone(at); if (at.p) out.p = P(at.p); if (at.n) out.n = V(at.n); if (at.a) out.a = P(at.a); if (at.b) out.b = P(at.b); if (at.pts) out.pts = at.pts.map((q) => ({ ...q, p: P(q.p), n: q.n && V(q.n) }));
  if (at.section) { const s = at.section; const near = s.dir.map((v) => v * s.d); out.section.dir = V(s.dir); out.section.near = P(s.near); out.section.d = dot(P(near), out.section.dir); } return out;
}

// ---------------------------------------------------------------- constructions and coordinate systems that lean on the CAD axes
const FREE = { theoretical: [], theoline: ['i', 'j', 'k'], theoplane: ['i', 'j', 'k'], theocircle: ['i', 'j', 'k'], theocylinder: ['i', 'j', 'k'], theosphere: [] };
const xyz = (p, k) => k.map((n) => Number(p[n]) || 0); const tidyNum = (v) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
function fixConstructed(project, f, T, want) { // project: everything it is built from is already in the new place. Returns false when it cannot be made to agree
  const set = (keys, v) => keys.forEach((k, i) => { f.params[k] = tidyNum(v[i]); });
  if (FREE[f.op]) { set(['x', 'y', 'z'], moveBy(T, xyz(f.params, ['x', 'y', 'z']))); if (FREE[f.op].length) set(['i', 'j', 'k'], turnBy(T, xyz(f.params, ['i', 'j', 'k']))); } else if (f.op === 'move') set(['x', 'y', 'z'], turnBy(T, xyz(f.params, ['x', 'y', 'z'])));
  const good = () => { const g = tryGeometry(project, f.id).geometry; return g && want && apart(want, g) < 0.005; }; if (!want || good()) return true;
  const p0 = { ...f.params }; const tries = [{}]; if ('which' in p0) for (const w of ['1', '2', '3', '4']) tries.push({ which: w }); if ('end' in p0) tries.push({ end: '1' }, { end: '2' }); if (f.op === 'along') { const l = tryGeometry(project, f.from[0]).geometry; if (l) tries.push({ distance: len(sub(l.b, l.a)) - p0.distance }); } if (p0.axis) for (const axis of ['X', 'Y', 'Z']) for (const s of ['min', 'max']) tries.push({ axis, side: s });
  for (const s of [1, -1]) for (const t of tries) { f.params = { ...p0, ...t }; if (s < 0) { let any = false; for (const k of ['distance', 'angle']) if (typeof p0[k] === 'number') { f.params[k] = -p0[k]; any = true; } if (!any) continue; } if (good()) return true; } f.params = p0; return false;
}
const frameGap = (a, b) => Math.max(len(sub(a.o, b.o)), ...['x', 'y', 'z'].map((k) => len(sub(a[k], b[k])) * 10)); const moveFrame = (f, T) => ({ o: moveBy(T, f.o), x: turnBy(T, f.x), y: turnBy(T, f.y), z: turnBy(T, f.z) });
function stepsTo(base, want) { // the turns about X, then Y, then Z that take one frame to another
  const m = ['x', 'y', 'z'].map((i) => ['x', 'y', 'z'].map((j) => dot(base[i], want[j]))); const b = Math.asin(Math.max(-1, Math.min(1, m[0][2]))); let a; let c; if (Math.abs(m[0][2]) < 0.9999999) { a = Math.atan2(-m[1][2], m[2][2]); c = Math.atan2(-m[0][1], m[0][0]); } else { a = Math.atan2(m[2][1], m[1][1]); c = 0; }
  return [['X', a], ['Y', b], ['Z', c]].map(([axis, r]) => ({ axis, deg: tidyNum(r / RAD) })).filter((r) => Math.abs(r.deg) > 1e-6);
}
function fixSystem(project, s, want) { // true when it follows by itself, 'set' when turns and shifts were written into it
  const get = () => { try { return systemFrame(project, s); } catch { return null; } }; const now = get(); if (now && frameGap(now, want) < 0.005) return true; const keep = structuredClone(s);
  s.rotate = []; s.shift = [0, 0, 0]; const base = get(); if (!base) { Object.assign(s, keep); return false; } s.rotate = stepsTo(base, want); const turned = get(); const w = sub(want.o, turned.o); s.shift = ['x', 'y', 'z'].map((k) => tidyNum(dot(w, want[k]))); const end = get(); if (end && frameGap(end, want) < 0.01) return 'set'; Object.assign(s, keep); return false;
}

// ---------------------------------------------------------------- everything
// work: { project, links, datums, pmi }. want: { picked: { featureId: [new faces] }, nominals: [characteristic ids], keepZero, dropMissing }
export function carry(pre, cmp, work, want = {}) {
  const slot = (ids) => { const { items } = recognize({ ...pre.neu.mesh, ranges: new Map(ids.map((id) => [id, pre.neu.mesh.ranges.get(id)])) }, pre.neu.faces); return items.length === 1 && items[0].kind === 'slot' ? items[0] : null; };
  const { T, still } = cmp; const from = work.project; const project = structuredClone(from); const picked = want.picked || {}; const byFace = new Map(); for (const [id, list] of Object.entries(picked)) for (const f of featureById(from, id)?.faces || []) byFace.set(f, list);
  const faceMap = (id) => byFace.get(Number(id)) || cmp.olds.get(Number(id))?.to || []; const notes = []; const features = []; const paths = []; const x = { pre, cmp, T, faceMap, picked, slot };

  // first the part as it was, only in its new place: constructions and systems are corrected there
  const rigid = structuredClone(from); if (!still) { rigid.features.forEach((f) => { if (!f.op) f.geometry = moveGeometry(f.geometry, T); }); const done = new Set(); const visit = (id) => { const f = featureById(rigid, id); if (!f?.op || done.has(id)) return; done.add(id); f.from.forEach(visit); const g = tryGeometry(from, id).geometry; if (!fixConstructed(rigid, f, T, g && moveGeometry(g, T))) f.unsure = true; }; rigid.features.forEach((f) => visit(f.id)); }
  for (const f of project.features) if (f.op) { const r = featureById(rigid, f.id); if (r.params) f.params = structuredClone(r.params); }
  const frames = new Map(); const sysText = new Map();
  (project.systems || []).forEach((s, i) => { let was = null; try { was = systemFrame(from, from.systems[i]); } catch { /* it was not complete */ } if (!was) return; frames.set(s.id, moveFrame(was, T)); if (still) return; const r = fixSystem(rigid, s, moveFrame(was, T)); if (r === 'set') sysText.set(s.id, 'It used the CAD axes, so its rotation and shift were set to keep it on the part'); else if (!r) sysText.set(s.id, 'It could not be kept on the part'); });

  // then every picked feature goes to its faces in the new CAD
  project.features = project.features.map((f) => {
    if (f.op) return f; const r = carryFeature(f, x); features.push({ id: f.id, name: f.name, type: f.type, state: r.state, text: r.text, old: f.faces, new: r.feature.faces });
    const mine = from.paths.filter((p) => p.featureId === f.id); r.paths(mine).forEach((q, i) => paths.push({ id: mine[i].id, featureId: f.id, ...q })); return r.feature;
  });
  const carried = new Map(paths.map((p) => [p.id, p.path])); project.paths = project.paths.map((p) => carried.get(p.id) || p);
  for (const p of paths) if (p.lost || p.broken) { const f = features.find((q) => q.id === p.featureId); f.state = worse(f.state, 'check'); f.text = [f.text, p.broken ? 'A measuring path could not be moved' : `${p.lost} of ${p.count} path points are off the new surface`].filter(Boolean).join('. '); }
  const stateOf = new Map(features.map((f) => [f.id, f.state]));
  const builtState = (id) => { if (stateOf.has(id)) return stateOf.get(id); stateOf.set(id, 'same'); const f = featureById(project, id); if (!f) return 'missing'; const parents = f.from.map(builtState); const w = tryGeometry(from, id).geometry; const { geometry: g, error } = tryGeometry(project, id); const lost = parents.includes('missing'); const r = lost || error ? 'missing' : featureById(rigid, id).unsure ? 'check' : w && apart(moveGeometry(w, T), g) < 0.002 ? 'same' : 'moved'; stateOf.set(id, r); return r; };
  for (const f of project.features) if (f.op) { const state = builtState(f.id); const err = tryGeometry(project, f.id).error; features.push({ id: f.id, name: f.name, type: f.type, built: true, state, old: rootFaces(from, f.id), new: rootFaces(project, f.id), text: { same: '', missing: err ? `It cannot be built: ${err}` : 'A feature it is built from is missing', check: 'It leans on the CAD axes, check it', moved: 'Follows the features it is built from' }[state] || '' }); }

  // positions that were counted from the zero of the old CAD
  const onCad = (c) => usesSystem(c) && !systemOf(from, c); if (!still && want.keepZero !== false && from.characteristics.some(onCad)) {
    let n = 1; let name = 'Old_CAD_zero'; while ((project.systems || []).some((s) => s.name === name)) name = `Old_CAD_zero_${++n}`; const s = { id: newId(project, 'S'), name, refs: ['', '', ''], spatial: { featureId: '', axis: '+Z' }, planar: { featureId: '', axis: '+X' }, origin: { x: '', y: '', z: '' }, shift: [0, 0, 0], rotate: [], turn: 0 };
    if (fixSystem(project, s, moveFrame({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, T))) { (project.systems ||= []).push(s); if (!systemOf(from, null)) project.system = s.id; for (const c of project.characteristics) if (c.system === 'cad') c.system = s.id; notes.push(`X, Y and Z are still counted from the zero of the old CAD, with the new coordinate system ${name}.`); }
  }
  const systems = (from.systems || []).map((s) => { const now = project.systems.find((q) => q.id === s.id); let g = null; try { g = systemFrame(project, now); } catch { /* shown below */ } const was = frames.get(s.id); const state = !was ? 'same' : !g ? 'missing' : sysText.has(s.id) ? 'check' : frameGap(was, g) < 0.002 ? 'same' : 'moved'; return { id: s.id, name: s.name, state, text: sysText.get(s.id) || (state === 'missing' ? 'A feature it uses is missing' : state === 'moved' ? 'Follows its features' : '') }; });

  // characteristics: what the CAD says before and after
  const chars = from.characteristics.map((c, i) => {
    const n = project.characteristics[i]; const [a, b] = [cadValue(from, c), cadValue(project, n)]; const ids = [...c.features, ...c.features2]; const st = ids.map((id) => stateOf.get(id) || 'missing').reduce(worse, 'same'); const fresh = checkCharacteristic(project, n).filter((m) => !m.startsWith('the CAD value') && !checkCharacteristic(from, c).includes(m)); const gone = ids.some((id) => stateOf.get(id) === 'missing');
    let state = 'same'; let text = ''; if (gone) { state = 'missing'; text = c.features.length > 1 && c.features.some((id) => stateOf.get(id) !== 'missing') ? 'One of its features is missing' : 'Its feature is missing'; } else if (fresh.length) { state = 'check'; text = fresh[0]; } else if (a !== null && b !== null && Math.abs(a - b) >= NEAR) { state = 'changed'; text = `CAD value ${num(a)} is now ${num(b)}`; } else if (a === null && ['changed', 'moved', 'check'].includes(st)) { state = 'check'; text = 'Its feature changed'; } else if (st === 'check') { state = 'check'; text = 'Its feature needs a look'; }
    const row = { id: c.id, name: charName(c), balloon: c.balloon, kind: c.kind, state, text, old: a, now: b, nominal: c.nominal, features: ids }; if (state !== 'same') n.reviewed = false; if (state === 'changed' && want.nominals?.includes(c.id)) { n.nominal = num(b); row.set = true; } return row;
  });

  const lostIds = project.features.filter((f) => f.missing).map((f) => f.id); if (want.dropMissing && lostIds.length) {
    const r = removal(project, lostIds); const gone = new Set(r.features.map((f) => f.id)); r.shorter.forEach((c) => { c.features = c.features.filter((id) => !gone.has(id)); }); project.features = project.features.filter((f) => !gone.has(f.id)); project.paths = project.paths.filter((p) => !gone.has(p.featureId)); project.characteristics = project.characteristics.filter((c) => !r.chars.includes(c)); r.datums.forEach((l) => delete project.datums[l]);
    project.systems = (project.systems || []).filter((s) => !r.systems.includes(s)); if (project.system && project.system !== 'cad' && !project.systems.some((s) => s.id === project.system)) project.system = null; for (const c of project.characteristics) if (c.system && c.system !== 'cad' && !project.systems.some((s) => s.id === c.system)) delete c.system;
  }

  // links, datums and callouts are kept by balloon number, letter and characteristic
  const list = project.characteristics; const links = {}; const spread = (l) => [...new Set((l || []).flatMap(faceMap))].sort((a, b) => a - b);
  for (const [n, L] of Object.entries(work.links || {})) { const c = list.find((q) => q.balloon === Number(n)); const had = from.characteristics.some((q) => q.balloon === Number(n)); if (had && !c) continue; const next = c ? { ...L, ...toLink(project, c) } : { ...L, faces: spread(L.faces), faces2: spread(L.faces2) }; delete next.summary; delete next.face_info; if (next.faces.length) links[n] = next; }
  const datums = {}; for (const [l, d] of Object.entries(work.datums || {})) { const id = project.datums[l]?.featureId; if (!id && from.datums[l]) continue; const faces = id ? rootFaces(project, id) : spread(d.faces); if (faces.length) datums[l] = { ...d, faces }; }
  const keys = { ...Object.fromEntries(Object.entries(work.links || {}).map(([k, L]) => [`b${k}`, L])), ...Object.fromEntries(Object.entries(work.datums || {}).map(([k, d]) => [`d${k}`, d])) }; from.characteristics.forEach((c) => { const k = calloutKey(from.characteristics, c); keys[k] ||= toLink(from, c); });
  return { project, links, datums, pmi: carryPmi(work.pmi, T, still, (k) => keys[k] && [...(keys[k].faces || []), ...(keys[k].faces2 || [])].every((f) => !byFace.has(f) && ['same', 'outline'].includes(cmp.olds.get(f)?.state))), features, chars, systems, paths: paths.map(({ id, featureId, lost, broken, count }) => ({ id, featureId, lost: lost || 0, broken: Boolean(broken), count })), notes };
}
function carryPmi(pmi, T, still, untouched) {
  const out = structuredClone(pmi || {}); if (!out.items) return out; const turned = !still && angleOfTurn(T) > 1e-4; const views = [...STANDARD_VIEWS, ...(pmi.views || [])];
  if (!still) out.views = (out.views || []).map((v) => ({ ...v, n: turnBy(T, v.n), up: turnBy(T, v.up) }));
  for (const [k, it] of Object.entries(out.items)) {
    const ok = untouched(k); if (!ok) { delete it.leaders; delete it.text; } if (still) continue; if (it.leaders) it.leaders = it.leaders.map((p) => moveBy(T, p)); const v = views.find((q) => q.id === it.view); const own = v && !STANDARD_VIEWS.includes(v);
    if (turned && !own) { delete it.text; delete it.view; } else if (it.text && v) { const n = unit(turnBy(T, v.n)); const up = turnBy(T, v.up); const e = unit(sub(up, n.map((q) => q * dot(up, n)))); const u = cross(e, n); it.text = [it.text[0] + dot(T.t, u), it.text[1] + dot(T.t, e)]; }
  }
  return out;
}
