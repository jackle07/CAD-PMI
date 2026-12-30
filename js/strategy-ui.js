// The measuring strategy of one feature: its list of paths, with handles on the model, exact numbers and a live preview.
// Works for studio-ui.js, which owns the project and passes in what is needed (ctx).
import * as THREE from 'three';
import { CollisionGrid, DEFAULTS, coverOf, edgeDistance, planFeature, suggestPaths } from './measure-plan.js';
import { PATHS, angleAt, anglesOf, gridAxes, isClosed, loopsOf, onPatch, pathCount, pathKinds, pathLine, pathPoints } from './strategy.js';
import { add, dot, featureById, len, sub, unit } from './project-model.js';

const STATE = { ok: 0x4ade80, off: 0xef4444, edge: 0xfb923c, blocked: 0xd946ef, skip: 0x6b7280, wait: 0x22d3ee };
const WHY = { off: 'off the face', edge: 'too close to an edge', blocked: 'not reachable without a collision', skip: 'switched off by you' };
const FITS = [['ls', 'Least squares'], ['mz', 'Minimum zone'], ['mi', 'Largest inscribed'], ['mc', 'Smallest circumscribed']]; const fitsFor = (t) => (['circle', 'cylinder', 'sphere'].includes(t) ? FITS : ['plane', 'line', 'cone'].includes(t) ? FITS.slice(0, 2) : []);
const DIRS = [['', 'Automatic'], ['along', 'Along the feature'], ['-along', 'Along it, other way'], ['+Z', '+Z'], ['-Z', '-Z'], ['+X', '+X'], ['-X', '-X'], ['+Y', '+Y'], ['-Y', '-Y']];
const TWO = ['helix', 'genline', 'ring', 'grid']; const FREE = ['curve', 'scurve', 'points'];
const round1 = (v) => Math.round(v * 10) / 10; const deg = (v) => Math.round((((v % 360) + 360) % 360) * 10) / 10;
export const pathTitle = (p) => PATHS[p.type]?.label || p.type;

export function createStrategy(ctx) {
  const { scene, camera, renderer, esc, field, button, draw, drawOn, clear, toast } = ctx;
  let fid = null; let pid = null; let tool = null; let clicks = []; let at = 0; let preview = null; let timer = null; let asked = 0; let drag = null; let playing = 0; let probing = false; let newFace = null;
  let grid = null; let gridOf = null;
  const layer = new THREE.Group(); const probe = new THREE.Group(); scene.add(layer, probe);
  const P = () => ctx.project(); const feature = () => (fid && P() ? featureById(P(), fid) : null); const paths = () => ctx.pathsOf(fid); const path = () => paths().find((p) => p.id === pid) || null;
  const setup = (f) => { const g = ctx.groupFor(f); const shape = g && ctx.shapeOf(g); return shape ? { g, round: shape.round, patch: shape.patch, more: { patch: shape.patch, geometry: f.geometry } } : null; };
  const kindsFor = (f) => pathKinds(f.type).filter((k) => !(f.type === 'circle' && k === 'circle' && paths().some((p) => p.type === 'circle')) && !(f.type === 'line' && k === 'curve'));
  const base = (f) => { const s = setup(f); return s?.round ? Math.min(s.round.lo, s.round.hi) : 0; };

  // ---------------------------------------------------------------- the check of the chosen feature
  function collision() { const m = ctx.mesh(); if (gridOf !== m) { grid = new CollisionGrid(m.pos, m.idx); gridOf = m; } return grid; }
  const keyOf = (f) => JSON.stringify([f.id, f.faces, f.at, f.probe, ctx.options(), paths()]);
  function check() {
    const f = feature(); if (!f || drag) return; const key = keyOf(f); if (preview?.key === key) return; clearTimeout(timer); const mine = ++asked;
    timer = setTimeout(async () => {
      if (!feature() || mine !== asked) return; const s = document.getElementById('st-state'); if (s) s.textContent = 'Checking the points...'; await new Promise((ok) => { setTimeout(ok, 0); });
      try { const r = await planFeature({ mesh: ctx.mesh(), faces: ctx.info, project: P(), feature: f, options: ctx.planOptions(), grid: collision() }); if (mine !== asked || feature() !== f) return; preview = { key, ...r, by: new Map(r.lost.map((l) => [`${l.path}:${l.i}`, l.why])) }; } catch (e) { if (mine !== asked) return; preview = { key, hits: [], lost: [], by: new Map(), path: [], notes: [], fail: e.message }; }
      at = Math.min(at, Math.max(0, preview.hits.length - 1)); ctx.render();
    }, 180);
  }
  const fresh = () => { const f = feature(); return preview && f && preview.key === keyOf(f) ? preview : null; };

  // ---------------------------------------------------------------- drawing
  function redraw() {
    clear(layer); clearProbe(); const f = feature(); if (!f || !ctx.active()) return; const s = setup(f); if (!s) return; const now = fresh(); const lift = ctx.modelSize() / 400;
    for (const saved of paths()) {
      const p = drag?.path.id === saved.id ? drag.path : saved; const hot = p.id === pid; let pts; let line; try { pts = pathPoints(p, s.g, s.round, s.more); line = p.type === 'points' ? [] : pathLine(p, s.g, s.round, { ...s.more, lift }); } catch { continue; }
      drawOn(layer, line, [], hot ? 0xfacc15 : 0x22d3ee, { closed: isClosed(p), width: hot ? 3 : 2 });
      const groups = {}; for (const q of pts) (groups[p.off?.includes(q.i) ? 'skip' : now && !drag ? now.by.get(`${p.id}:${q.i}`) || (now.fail ? 'wait' : 'ok') : 'wait'] ||= []).push(add(q.p, q.n || s.patch.tris[0].n, lift));
      for (const [k, l] of Object.entries(groups)) drawOn(layer, [], l, STATE[k], { size: hot ? 11 : 8 });
      if (hot && pts.length > 1) arrow(pts[0].p, line.length > 1 ? line[p.type === 'curve' || p.type === 'grid' ? 1 : p.reverse ? line.length - 2 : 1] : pts[1].p);
      if (hot && !tool) draw(layer, handles(p, f, s).map((h) => h.p), 0xffffff, { line: false, size: 13 });
    }
    if (clicks.length) draw(layer, clicks.map((q) => q.p), 0xf472b6, { line: tool !== 'points', size: 10 });
    if (now && !drag && !tool && now.hits.length) { if (!paths().length) drawOn(layer, [], now.hits.map((h) => add(h.p, h.n, lift)), STATE.ok, { size: 8 }); if (probing) placeProbe(now.hits[at], now.dir, now.appr); }
  }
  function arrow(a, b) { // shows where the path starts and which way it goes
    const d = sub(b, a); const l = len(d); if (l < 1e-6) return; const n = Math.max(2, ctx.modelSize() / 45); const o = new THREE.ArrowHelper(new THREE.Vector3(...unit(d)), new THREE.Vector3(...a), Math.min(l, n * 2.4), 0xfacc15, n, n * 0.6);
    o.traverse((x) => { x.renderOrder = 11; if (x.material) { x.material.depthTest = false; x.material.transparent = true; } }); layer.add(o);
  }
  function clearProbe() { for (const c of [...probe.children]) { probe.remove(c); c.geometry.dispose(); c.material.dispose(); } }
  function showProbe(centre, dir) { // the stylus tip and shaft at this place
    clearProbe(); const o = { ...DEFAULTS, ...ctx.options() }; const mat = (c, a) => new THREE.MeshPhongMaterial({ color: c, transparent: true, opacity: a }); const d = new THREE.Vector3(...dir); const put = (g, m, k) => { const x = new THREE.Mesh(g, m); x.position.set(...add(centre, dir, k)); x.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d); probe.add(x); };
    put(new THREE.SphereGeometry(o.tipDia / 2, 20, 14), mat(0xef4444, 0.95), 0); put(new THREE.CylinderGeometry(o.shaftDia / 2, o.shaftDia / 2, o.stylusLength, 14), mat(0xcbd5e1, 0.75), o.stylusLength / 2); put(new THREE.CylinderGeometry(o.headDia / 2, o.headDia / 2, 12, 20), mat(0x94a3b8, 0.35), o.stylusLength + o.headDia / 2 + 6);
  }
  function placeProbe(h, dir, appr) { if (!h || playing) return; const r = (ctx.options().tipDia || DEFAULTS.tipDia) / 2; const c = add(h.p, h.n, r); draw(layer, [add(c, h.n, appr || 0), c], 0xf59e0b, { dots: false }); showProbe(c, dir); }
  function play() {
    const now = fresh(); if (!now?.path.length) return; if (playing) { cancelAnimationFrame(playing); playing = 0; ctx.render(); return; } const l = now.path; const s = [0]; for (let i = 1; i < l.length; i++) s.push(s[i - 1] + len(sub(l[i], l[i - 1])));
    const total = s[s.length - 1]; const time = Math.max(4000, Math.min(16000, now.hits.length * 450)); const t0 = performance.now(); let k = 1; const mine = fid; draw(layer, l, 0xf59e0b, { dots: false });
    const step = (t) => { const want = Math.max(0, ((t - t0) / time) * total); if (want >= total || fid !== mine || !ctx.active() || fresh() !== now) { playing = 0; ctx.render(); return; } while (k < l.length - 1 && s[k] < want) k++; showProbe(add(l[k - 1], sub(l[k], l[k - 1]), (want - s[k - 1]) / (s[k] - s[k - 1] || 1)), now.dir); playing = requestAnimationFrame(step); }; playing = requestAnimationFrame(step); ctx.render();
  }

  // ---------------------------------------------------------------- handles on the chosen path
  const clampS = (s, r) => Math.max(r.lo, Math.min(r.hi, r.lo + round1(s - r.lo)));
  function handles(p, f, s) {
    const { g, round, patch } = s; const first = () => pathPoints({ ...p, count: 2, step: 0, reverse: false }, g, round, s.more); const h = (hit) => dot(hit.p, g.axis);
    if (p.type === 'circle') return [{ p: first()[0].p, move: (q, hit) => { q.s = clampS(h(hit), round); q.start = deg(angleAt(hit.p, g, round)); } }];
    if (p.type === 'helix') { const l = first(); return [{ p: l[0].p, move: (q, hit) => { q.s0 = clampS(h(hit), round); q.start = deg(angleAt(hit.p, g, round)); } }, { p: l[1].p, move: (q, hit) => { q.s1 = clampS(h(hit), round); } }]; }
    if (p.type === 'genline') { const l = first(); return ['s0', 's1'].map((k, i) => ({ p: l[i].p, move: (q, hit) => { q[k] = clampS(h(hit), round); q.angle = deg(angleAt(hit.p, g, round)); } })); }
    if (p.type === 'latitude') return [{ p: pathPoints({ ...p, count: 1, step: 0 }, g, round, s.more)[0].p, move: (q, hit) => Object.assign(q, onSphere(hit.p, f, p.axis)) }];
    if (p.type === 'ring') return [{ p: p.center, move: (q, hit) => { q.center = hit.p; } }, { p: first()[0].p, move: (q, hit) => { q.radius = Math.max(0.2, round1(len(sub(hit.p, q.center)))); } }];
    if (p.type === 'grid') { const [x, y] = gridAxes(p, g); const corner = (a, b) => add(add(p.center, x, (a * p.w) / 2), y, (b * p.h) / 2); return [{ p: p.center, move: (q, hit) => { q.center = hit.p; } }, ...[[1, 1], [-1, -1]].map(([a, b]) => ({ p: corner(a, b), move: (q, hit) => { const o = corner(-a, -b); const w = sub(hit.p, o); q.w = Math.max(0.5, round1(Math.abs(dot(w, x)))); q.h = Math.max(0.5, round1(Math.abs(dot(w, y)))); q.center = add(add(o, x, (a * q.w) / 2), y, (b * q.h) / 2); } }))]; }
    if (p.type === 'edge') return [{ p: first()[0].p, move: (q, hit) => { q.dist = Math.max(0.1, round1(edgeDistance(patch, hit.p))); } }];
    return (p.pts || []).slice(0, 300).map((q, i) => ({ p: q.p || q, move: (x, hit) => { x.pts[i] = p.type === 'curve' ? hit.p : { p: hit.p, n: hit.n }; } }));
  }
  function onSphere(p, f, axis) { const w = unit(sub(p, f.geometry.p)); const [u, v] = anglesOf(axis); return { lat: Math.round((Math.asin(Math.max(-1, Math.min(1, dot(w, axis)))) * 1800) / Math.PI) / 10, start: deg((Math.atan2(dot(w, v), dot(w, u)) * 180) / Math.PI) }; }
  const screen = (p) => { const r = renderer.domElement.getBoundingClientRect(); const v = new THREE.Vector3(...p).project(camera); return [((v.x + 1) / 2) * r.width + r.left, ((1 - v.y) / 2) * r.height + r.top]; };
  const nearestAt = (e, list, max) => { let best = null; list.forEach((x) => { const [a, b] = screen(x.p); const d = Math.hypot(a - e.clientX, b - e.clientY); if (d < max && (!best || d < best.d)) best = { d, x }; }); return best?.x || null; };
  const host = renderer.domElement.parentElement; // before the camera controls see the press
  host.addEventListener('pointerdown', (e) => {
    if (e.target !== renderer.domElement || e.button || tool || !ctx.active()) return; const f = feature(); const p = path(); const s = f && p && setup(f); if (!s) return; const h = nearestAt(e, handles(p, f, s), 11); if (!h) return;
    e.stopPropagation(); e.preventDefault(); drag = { h, path: structuredClone(p), start: [e.clientX, e.clientY], moved: false }; renderer.domElement.style.cursor = 'grabbing';
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!drag) return; e.stopPropagation(); if (Math.hypot(e.clientX - drag.start[0], e.clientY - drag.start[1]) > 2) drag.moved = true; if (!drag.moved) return;
    if (drag.next) { drag.next = e; return; } const mine = drag; drag.next = e; // at most one look at the model for each picture
    requestAnimationFrame(() => { if (drag !== mine) return; const hit = ctx.pick(mine.next); mine.next = null; const f = feature(); if (!hit || !f?.faces.includes(hit.fid)) return; mine.h.move(mine.path, hit); redraw(); });
  }, true);
  window.addEventListener('pointerup', (e) => {
    if (!drag) return; e.stopPropagation(); const d = drag; drag = null; renderer.domElement.style.cursor = ''; const f = feature(); const p = path(); if (!f || !p) return;
    if (d.moved) { delete d.path.off; Object.assign(p, d.path); if (!d.path.off) delete p.off; ctx.pathMoved(f, p); return; } togglePoint(e); // a press without moving switches the point under it
  }, true);
  function togglePoint(e) {
    const f = feature(); const p = path(); const s = f && p && setup(f); if (!s) return false; const q = nearestAt(e, pathPoints(p, s.g, s.round, s.more), 9); if (!q) return false;
    p.off = p.off?.includes(q.i) ? p.off.filter((i) => i !== q.i) : [...(p.off || []), q.i]; if (!p.off.length) delete p.off; ctx.changed(); return true;
  }

  // ---------------------------------------------------------------- adding paths
  function put(f, p) { const made = ctx.addPath(f.id, p); pid = made.id; clicks = []; ctx.changed(); return made; }
  const count = (f, k) => ({ circle: ctx.options().circlePoints, helix: 24, genline: 5, latitude: 6, ring: 12, curve: 10, scurve: 10, edge: 20 }[k]);
  function start(kind) {
    const f = feature(); const s = setup(f); clicks = []; if (!s) return; if (kind === 'edge') { tool = null; put(f, { type: 'edge', dist: Math.max(1, round1(ctx.options().tipDia / 2 + 1)), loop: 0, start: 0, count: count(f, 'edge') }); return; }
    tool = tool === kind ? null : kind; ctx.render();
  }
  function click(e, hit) { // true when the strategy used the click
    const f = feature(); if (!f) return false;
    if (!tool) { if (togglePoint(e)) return true; const s = setup(f); const q = s && nearestAt(e, paths().flatMap((p) => pathPoints(p, s.g, s.round, s.more).map((x) => ({ p: x.p, id: p.id }))), 9); if (q) { pid = q.id; ctx.render(); return true; } return false; }
    if (!hit) return true; if (!f.faces.includes(hit.fid)) { toast(`Click on ${f.name}`, 'err'); return true; } const s = setup(f); const { g, round } = s; const h = round && clampS(dot(hit.p, g.axis), round);
    if (tool === 'circle') { put(f, { type: 'circle', s: f.type === 'circle' ? f.at.s : h, ...coverOf(g, s), count: count(f, 'circle') }); return true; }
    if (tool === 'latitude') { const c = suggestPaths(f, g, s, ctx.options())[0].axis; put(f, { type: 'latitude', axis: c, ...onSphere(hit.p, f, c), sweep: 360, count: count(f, 'latitude') }); return true; }
    clicks.push(hit); if (!TWO.includes(tool) || clicks.length < 2) { ctx.render(); return true; }
    const [p, q] = clicks; const h0 = round && clampS(dot(p.p, g.axis), round); const a0 = round && deg(angleAt(p.p, g, round));
    if (tool === 'helix') put(f, { type: 'helix', s0: h0, s1: h, start: a0, turns: Math.max(1, Math.min(20, Math.round(Math.abs(h - h0) / Math.max(3, round.radiusAt(h) / 2)))), count: count(f, 'helix') });
    if (tool === 'genline') put(f, { type: 'genline', angle: a0, s0: h0, s1: Math.abs(h - h0) < 0.2 ? clampS(h0 + 1, round) : h, count: count(f, 'genline') });
    if (tool === 'ring') put(f, { type: 'ring', center: p.p, radius: Math.max(0.2, round1(len(sub(q.p, p.p)))), start: 0, sweep: 360, count: count(f, 'ring') });
    if (tool === 'grid') { const turn = suggestPaths(f, g, s, ctx.options())[0]?.turn || 0; const [x, y] = gridAxes({ turn }, g); const w = sub(q.p, p.p); const W = Math.max(0.5, round1(Math.abs(dot(w, x)))); const H = Math.max(0.5, round1(Math.abs(dot(w, y)))); put(f, { type: 'grid', center: add(p.p, w, 0.5), turn, w: W, h: H, nu: W >= H ? 5 : 3, nv: W >= H ? 3 : 5 }); }
    return true;
  }
  function finish() {
    const f = feature(); if (!f || !FREE.includes(tool)) return; const l = clicks.map(({ p, n }) => ({ p, n })); if (l.length < (tool === 'points' ? 1 : 2)) { toast(tool === 'points' ? 'Click at least one point' : 'A line needs at least two points', 'err'); return; }
    const kind = tool; tool = null; put(f, kind === 'points' ? { type: 'points', pts: l } : { type: kind, pts: kind === 'curve' ? l.map((q) => q.p) : l, ...(kind === 'curve' ? { closed: false } : {}), count: Math.max(count(f, kind), l.length) });
  }

  // ---------------------------------------------------------------- the panel
  const twins = (f) => P().features.filter((x) => x !== f && !x.op && x.type === f.type && ['cylinder', 'cone', 'sphere'].includes(f.type) && Math.abs(x.geometry.r - f.geometry.r) < 0.03 && (f.type === 'sphere' || Math.abs((x.geometry.h1 - x.geometry.h0) - (f.geometry.h1 - f.geometry.h0)) < 0.05));
  const xyzOf = (p) => { const fr = ctx.frame(); if (!fr) return p; const w = sub(p, fr.o); return [dot(w, fr.x), dot(w, fr.y), dot(w, fr.z)]; }; const back = (q) => { const fr = ctx.frame(); return fr ? add(add(add(fr.o, fr.x, q[0]), fr.y, q[1]), fr.z, q[2]) : q; };
  const at3 = (key, p) => `<div class="mp-fields three">${xyzOf(p).map((v, i) => field(`data-st="${key}" data-i="${i}"`, Number(v.toFixed(3)), 'XYZ'[i])).join('')}</div>`;
  function fieldsOf(p, f, s) {
    const n = (k, t, v = p[k]) => field(`data-st="${k}"`, typeof v === 'number' ? Number(v.toFixed(3)) : v ?? '', t); const z = base(f); const top = s.round ? (s.round.hi - s.round.lo).toFixed(1) : 0; const angles = n('start', 'Start angle °', p.start || 0) + n('sweep', 'Angle range °', p.sweep ?? 360); let own = '';
    if (p.type === 'circle') own = (f.type === 'circle' ? n('h', `Height (0 to ${top})`, p.s - z) : n('h', `Height (0 to ${top})`, p.s - z)) + angles;
    if (p.type === 'helix') own = n('h0', `Start height (0 to ${top})`, p.s0 - z) + n('h1', 'End height', p.s1 - z) + n('start', 'Start angle °', p.start || 0) + n('turns', 'Turns');
    if (p.type === 'genline') own = n('h0', `Start height (0 to ${top})`, p.s0 - z) + n('h1', 'End height', p.s1 - z) + n('angle', 'At angle °');
    if (p.type === 'latitude') own = n('lat', 'Height angle ° (-90 to 90)') + angles;
    if (p.type === 'ring') own = n('radius', 'Radius') + angles; if (p.type === 'edge') own = n('dist', 'Distance from the edge') + n('start', 'Starts at % of the edge', p.start || 0) + n('loop', `Which edge (1 to ${loops(s)})`, (p.loop || 0) + 1);
    if (p.type === 'grid') own = n('w', 'Length') + n('h', 'Width') + n('nu', 'Points along') + n('nv', 'Rows') + n('turn', 'Turned by °', p.turn || 0);
    const how = ['points', 'grid'].includes(p.type) ? '' : `<label class="mp-field"><span>Points by</span><select class="select" data-st="by"><option value="count">Number</option><option value="step" ${p.step > 0 ? 'selected' : ''}>Distance apart</option></select></label>${p.step > 0 ? n('step', 'Distance apart (mm)') : n('count', 'Number of points')}`;
    const list = p.pts && `<details><summary>Exact places (${p.pts.length})</summary>${p.pts.slice(0, 60).map((q, i) => `<div class="field-row">${at3(`pt${i}`, q.p || q)}${button('st-droppt', '✕', `data-i="${i}" title="Remove"`)}</div>`).join('')}</details>`;
    return `<div class="mp-fields">${field('data-st="name"', p.name || '', 'Name', 'text')}${own}${how}${p.type === 'points' ? '' : n('edge', 'Keep from edges (mm)', p.edge || 0)}</div>${['ring', 'grid'].includes(p.type) ? `<div class="muted-xs">Centre</div>${at3('center', p.center)}` : ''}${list || ''}
      <div class="mp-tools">${p.type === 'curve' && p.pts.length > 2 ? `<label class="chk-inline"><input type="checkbox" data-st="closed" ${p.closed ? 'checked' : ''} /> Closed</label>` : ''}${p.type === 'points' ? '' : `<label class="chk-inline"><input type="checkbox" data-st="reverse" ${p.reverse ? 'checked' : ''} /> Other direction</label>`}${p.off?.length ? button('st-alloff', `Switch ${p.off.length} point(s) back on`) : ''}</div>`;
  }
  const loops = (s) => loopsOf(s.patch).length || 1;
  function html() {
    const f = feature(); if (!f) return ''; const s = setup(f); const list = paths(); const now = fresh(); const total = s ? list.reduce((n, p) => n + pathCount(p, s.g, s.round, s.more), 0) : 0; const alike = list.length ? twins(f) : []; const T = tool && PATHS[tool]; const why = {}; now?.lost.forEach((l) => { why[l.why] = (why[l.why] || 0) + 1; });
    const rows = list.map((p, i) => { const on = p.id === pid; const lost = now ? now.lost.filter((l) => l.path === p.id && l.why !== 'skip').length : 0;
      return `<div class="mp-feature st-path ${on ? 'on' : ''}" data-stpath="${p.id}"><div class="mp-row" data-act="st-open" data-id="${p.id}"><span class="st-no">${i + 1}</span><span class="mp-grow"><b>${esc(p.name || pathTitle(p))}</b><span class="muted-xs">${esc(pathTitle(p))}, ${s ? pathCount(p, s.g, s.round, s.more) : '?'} points${lost ? `, <span class="mp-bad">${lost} not possible</span>` : ''}</span></span>${button('st-up', '↑', `data-id="${p.id}" title="Measure earlier" ${i ? '' : 'disabled'}`)}${button('st-down', '↓', `data-id="${p.id}" title="Measure later" ${i < list.length - 1 ? '' : 'disabled'}`)}${button('st-del', '✕', `data-id="${p.id}" title="Delete"`, 'btn-danger')}</div>${on && s ? fieldsOf(p, f, s) : ''}</div>`; }).join('');
    const say = !list.length ? (['point', 'curve'].includes(f.type) ? 'Measured where you clicked it. Add a path to measure it somewhere else.' : 'No path yet, so this feature is not measured. Add a path below, or start from the suggested ones and change them.') : `${now ? now.hits.length : '...'} of ${total} points will be measured.`;
    return `<div class="field-row space-between"><button class="btn btn-xs" data-act="st-close">← All features</button><b>${esc(f.name)}</b></div>
      <div class="label mt-sm">Measuring strategy</div><div class="muted-xs" id="st-state">${now ? say : 'Checking the points...'}</div>
      ${now?.fail && list.length ? `<div class="mp-warn">Not possible yet: ${esc(now.fail)}.</div>` : ''}${Object.keys(why).length ? `<div class="mp-warn">${Object.entries(why).map(([k, n]) => `<span class="st-dot" style="background:#${STATE[k].toString(16).padStart(6, '0')}"></span>${n} ${WHY[k]}`).join('<br>')}</div>` : ''}${now?.notes.length ? `<div class="muted-xs">${now.notes.map(esc).join('. ')}.</div>` : ''}
      ${rows}
      <div class="label mt-sm">Add a path</div><div class="mp-tools">${kindsFor(f).map((k) => button('st-add', PATHS[k].label, `data-kind="${k}"`, tool === k ? 'btn-primary' : '')).join('')}</div>
      ${T ? `<div class="mp-hint">${T.help}<div class="field-row mt-sm">${FREE.includes(tool) ? button('st-finish', `Finish (${clicks.length})`, '', 'btn-accent') + button('st-undo', 'Undo point') : ''}${button('st-cancel', 'Done')}</div></div>` : ''}
      <div class="mp-tools">${f.type === 'point' ? '' : button('st-suggest', list.length ? 'Replace with suggested paths' : 'Start from suggested paths', '', list.length ? '' : 'btn-accent')}${alike.length ? button('st-twins', `Copy to ${alike.length} equal ${alike.length === 1 ? 'feature' : 'features'}`) : ''}</div>
      ${list.length ? '<div class="muted-xs">Drag the white dots on the model to move the chosen path. Click a point to switch it off or on.</div>' : ''}
      <div class="label mt-sm">Probe</div><div class="mp-fields"><label class="mp-field"><span>Stylus comes from</span><select class="select" data-st="dir">${DIRS.map(([v, t]) => `<option value="${v}" ${v === (f.probe?.dir || '') ? 'selected' : ''}>${t}</option>`).join('')}</select></label>${field('data-st="approach" min="0" placeholder="Automatic"', f.probe?.approach || '', 'Approach (mm)')}${fitsFor(f.type).length ? `<label class="mp-field"><span>Evaluation</span><select class="select" data-st="fit"><option value="">As set in the CMM software</option>${fitsFor(f.type).map(([v, t]) => `<option value="${v}" ${v === f.fit ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}</div>
      ${now?.hits.length ? `<div class="field-row">${button('st-play', playing ? '■ Stop' : '▶ Play the moves')}<input type="range" min="0" max="${now.hits.length - 1}" value="${at}" data-st="at" aria-label="Point" /><span class="muted-xs" id="st-at">${at + 1} of ${now.hits.length}</span></div>` : ''}`;
  }
  function listHtml(query) { // every measured feature with a word on how it is measured
    const all = P().features.filter((f) => !f.op); const none = bare(); const l = all.filter((f) => f.name.toLowerCase().includes(query.toLowerCase()));
    return `<div class="label">Measuring strategy</div><div class="muted-xs">Click a feature on the model or in this list to decide where it is measured.</div>${newFace ? `<div class="mp-bar">This face is not a feature yet. ${button('st-make', 'Make it one', '', 'btn-primary')}</div>` : ''}
      ${none.length ? `<div class="mp-tools">${button('st-suggestall', `Suggest paths for the ${none.length} without one`)}</div>` : ''}
      ${all.length > 8 ? `<input class="input input-xs" id="st-find" placeholder="Find" value="${esc(query)}" />` : ''}
      <div class="st-list">${l.slice(0, 200).map((f) => { const n = ctx.pathsOf(f.id).length; return `<div class="mp-row" data-act="st-feature" data-id="${f.id}"><span class="mp-icon">${ctx.icon(f.type)}</span><span class="mp-grow">${esc(f.name)}</span><span class="muted-xs">${n ? `${n} path${n > 1 ? 's' : ''}` : ['point', 'curve'].includes(f.type) ? 'where clicked' : '<span class="st-none">no path</span>'}</span></div>`; }).join('') || '<div class="muted-xs">No features yet. Make them in the Features tab.</div>'}${l.length > 200 ? `<div class="muted-xs">${l.length - 200} more. Use Find.</div>` : ''}</div>
      <label class="mp-field"><span>Order of the features</span><select class="select" data-opt="order"><option value="auto">Shortest way</option><option value="list" ${P().options.order === 'list' ? 'selected' : ''}>As in the Features list</option></select></label>`;
  }

  const bare = () => P().features.filter((f) => !f.op && !['point', 'curve'].includes(f.type) && !ctx.pathsOf(f.id).length);
  const move = (id, d) => { const l = P().paths; const mine = l.filter((p) => p.featureId === fid); const i = mine.findIndex((p) => p.id === id); const o = mine[i + d]; if (!o) return; const [a, b] = [l.indexOf(mine[i]), l.indexOf(o)]; [l[a], l[b]] = [l[b], l[a]]; ctx.changed(); };
  const act = {
    'st-close': () => open(null), 'st-feature': (d) => open(d.id), 'st-open': (d) => { pid = pid === d.id ? null : d.id; tool = null; clicks = []; ctx.render(); }, 'st-up': (d) => move(d.id, -1), 'st-down': (d) => move(d.id, 1),
    'st-del': (d) => { P().paths = P().paths.filter((p) => p.id !== d.id); if (pid === d.id) pid = null; ctx.changed(); }, 'st-add': (d) => start(d.kind), 'st-finish': finish, 'st-undo': () => { clicks.pop(); ctx.render(); }, 'st-cancel': () => { tool = null; clicks = []; ctx.render(); },
    'st-suggest': () => { const f = feature(); const s = setup(f); const l = suggestPaths(f, s.g, s, ctx.options()); if (!l.length) { toast('No path fits here with this stylus', 'err'); return; } P().paths = P().paths.filter((p) => p.featureId !== fid); let first = null; l.forEach((p) => { const { id } = ctx.addPath(fid, p); first ||= id; }); pid = first; tool = null; ctx.changed(); },
    'st-suggestall': () => { const missed = []; for (const f of bare()) { const s = setup(f); const l = s ? suggestPaths(f, s.g, s, ctx.options()) : []; if (!l.length) missed.push(f.name); l.forEach((p) => ctx.addPath(f.id, p)); } ctx.changed(); toast(missed.length ? `No path fits with this stylus on ${missed.slice(0, 4).join(', ')}${missed.length > 4 ? ' and more' : ''}` : 'Every feature has a path now. Click one to change it.', missed.length ? 'err' : 'ok'); },
    'st-twins': () => { const f = feature(); const n = twins(f); n.forEach((x) => copyTo(f, x)); ctx.changed(); toast(`Copied to ${n.map((x) => x.name).slice(0, 4).join(', ')}${n.length > 4 ? ' and more' : ''}`, 'ok'); },
    'st-droppt': (d) => { const p = path(); p.pts.splice(Number(d.i), 1); delete p.off; if (!p.pts.length) { P().paths = P().paths.filter((x) => x !== p); pid = null; } ctx.changed(); }, 'st-alloff': () => { delete path().off; ctx.changed(); }, 'st-play': play, 'st-make': () => { const x = newFace; newFace = null; const f = ctx.makeFace(x); if (f) open(f.id, true); },
  };
  function copyTo(f, x) { // the same paths on an equal feature, measured from its own end
    const a = setup(f); const b = setup(x); if (!a || !b) return; const pid0 = new Set(ctx.pathsOf(x.id).map((p) => p.id)); P().paths = P().paths.filter((p) => !pid0.has(p.id)); if (f.probe) x.probe = { ...f.probe }; else delete x.probe; if (f.fit) x.fit = f.fit; else delete x.fit;
    const same = a.round && dot(a.g.axis, b.g.axis) >= 0; const shift = (s) => { const k = s - a.round.lo; return Math.min(b.round.hi, Math.max(b.round.lo, same || Math.abs(dot(a.g.axis, b.g.axis)) < 0.999 ? b.round.lo + k : b.round.hi - k)); }; const d = sub(x.geometry.p, f.geometry.p);
    for (const p of paths()) { const { id, name, featureId, ...q } = structuredClone(p); for (const k of ['s', 's0', 's1']) if (q[k] !== undefined) q[k] = shift(q[k]); if (q.pts) q.pts = q.pts.map((e) => (e.p ? { ...e, p: add(e.p, d) } : add(e, d))); ctx.addPath(x.id, q); }
  }
  const NUM = { count: [1, 2000, 1], sweep: [1, 360], turns: [0.1, 200], radius: [0.1, 1e5], dist: [0.05, 1e4], w: [0.1, 1e5], h: [0.1, 1e5], nu: [1, 200, 1], nv: [1, 200, 1], lat: [-90, 90], step: [0.1, 1e4], edge: [0, 1e4] };
  function edited(el) { // true when the field belongs to the strategy
    if (el.id === 'st-find') { ctx.setQuery(el.value); return true; } const k = el.dataset.st; if (!k) return false; const f = feature(); const p = path(); const v = Number(el.value); const s = setup(f);
    if (k === 'at') { at = v; probing = true; const o = document.getElementById('st-at'); if (o) o.textContent = `${at + 1} of ${fresh()?.hits.length || 0}`; redraw(); return true; }
    if (k === 'dir' || k === 'approach') { f.probe = { ...f.probe, [k]: k === 'dir' ? el.value : Math.max(0, v) || 0 }; if (!f.probe.dir) delete f.probe.dir; if (!f.probe.approach) delete f.probe.approach; if (!Object.keys(f.probe).length) delete f.probe; ctx.changed(); return true; }
    if (k === 'fit') { if (el.value) f.fit = el.value; else delete f.fit; ctx.changed(); return true; }
    if (!p) return true; if (k === 'name') p.name = el.value.trim(); else if (k === 'closed' || k === 'reverse') p[k] = el.checked;
    else if (k === 'by') { if (el.value === 'step') p.step = 5; else delete p.step; delete p.off; }
    else if (el.value === '' || !Number.isFinite(v)) { ctx.render(); return true; }
    else if (k === 'center' || k.startsWith('pt')) { const i = Number(k.slice(2)); const old = k === 'center' ? p.center : p.pts[i].p || p.pts[i]; const q = xyzOf(old); q[el.dataset.i] = v; const to = back(q); if (k === 'center') p.center = to; else if (p.pts[i].p) { const on = onPatch(s.patch, to); p.pts[i] = { p: to, n: on.d < 0.5 ? on.n : p.pts[i].n }; } else p.pts[i] = to; }
    else if (['h', 'h0', 'h1'].includes(k) && s.round) p[{ h: 's', h0: 's0', h1: 's1' }[k]] = Math.max(s.round.lo, Math.min(s.round.hi, s.round.lo + v));
    else if (k === 'loop') p.loop = Math.max(0, Math.min(loops(s) - 1, Math.round(v) - 1)); else { const [lo, hi, whole] = NUM[k] || [-1e6, 1e6]; const x = Math.max(lo, Math.min(hi, v)); p[k] = whole ? Math.round(x) : x; if (['count', 'nu', 'nv', 'step'].includes(k)) delete p.off; }
    ctx.pathMoved(f, p); return true;
  }
  function open(id, changed = false) { fid = id; pid = null; tool = null; clicks = []; at = 0; probing = false; preview = null; newFace = null; if (playing) cancelAnimationFrame(playing); playing = 0; if (id) pid = paths()[0]?.id || null; if (changed) ctx.changed(); else ctx.render(); if (id) ctx.scrollTop(); }
  function key(e) { // true when the key was used
    if (!feature()) return false; if (e.key === 'Escape') { if (tool) act['st-cancel'](); else if (pid) { pid = null; ctx.render(); } else open(null); return true; } if (e.key === 'Enter' && tool) { finish(); return true; } if (e.key === 'Delete' && pid) { act['st-del']({ id: pid }); return true; } return false;
  }
  return { html, listHtml, act, edited, open, start, click, redraw, check, key, copyTo, twins, id: () => (feature() ? fid : null), setPath: (id) => { pid = id; tool = null; ctx.render(); }, askFace: (x) => { newFace = x; ctx.render(); }, tool: () => tool, hasPath: () => Boolean(path()), collision, off: () => { clear(layer); clearProbe(); }, reset: () => { fid = null; pid = null; tool = null; preview = null; newFace = null; } };
}
