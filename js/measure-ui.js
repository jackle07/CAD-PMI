// Paths tab: draw measuring paths on the 3D model, link them to balloons, build the CMM program.
// Shared by the browser version and the laptop version, so it only uses what app.js passes in.
import * as THREE from 'three';
import { DEFAULTS, assignNames, baseKey, buildPlan, charKey, featureKey, featureShape, pathPoints, splitFeatures, toCsv, toDmis } from './measure-plan.js';

const MESH_TOL = { draft: 1, medium: 0.3, high: 0.1 };
const TOOLS = {
  circle: ['Circle', 'Click a colored cylinder or cone at the height you want.'],
  curve: ['Curve', 'Click points along the curve on a plane, then press Finish.'],
  ring: ['Circle on plane', 'Click the centre on the plane, then a second point for the radius.'],
  points: ['Points', 'Click each point on any surface, then press Finish.'],
};
const TYPE_LABEL = { cylinder: 'Cylinder', cone: 'Cone', plane: 'Plane', surface: 'Free-form surface' };
const SETTINGS = [
  ['tipDia', 'Tip Ø'], ['shaftDia', 'Shaft Ø'], ['stylusLength', 'Stylus length'], ['approach', 'Approach'], ['clearance', 'Clearance'],
  ['planePoints', 'Auto points: plane'], ['circlePoints', 'Auto points: circle'], ['levels', 'Auto circles: cylinder'],
];

export function initMeasureUi({ state, scene, camera, renderer, apiJson, toast, zoomToFaces, repaintAllFaces, quality }) {
  const root = document.getElementById('tab-paths');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  let store = null; let storeId = null;   // { paths, names, options } for the open model
  let target = null;                      // 'b:4' or 'd:A'
  let tool = null; let draft = null;      // { base, group, pts }
  let plan = null; let busy = false; let showMoves = true;
  let version = 0;
  const shapes = new Map();

  // ---------------------------------------------------------------- data
  const modelId = () => (state.model ? `${state.model.name}:${state.model.n_faces}` : null);
  function open() {
    if (storeId === modelId() && store) return;
    storeId = modelId(); target = null; plan = null; stop(); shapes.clear();
    store = { paths: {}, names: {}, options: {} };
    try { Object.assign(store, JSON.parse(localStorage.getItem(`cad-pmi-paths:${storeId}`) || '{}')); } catch { /* start clean */ }
  }
  function save() {
    try { localStorage.setItem(`cad-pmi-paths:${storeId}`, JSON.stringify(store)); } catch { toast('This browser could not save the paths. Use "Save paths" to keep them.', 'err'); }
  }
  const changed = () => { plan = null; save(); render(); };
  const options = () => ({ ...DEFAULTS, ...store.options });
  function mesh() {
    if (!state.meshObj || !state.triRanges) return null;
    const g = state.meshObj.geometry;
    return { pos: g.getAttribute('position').array, idx: g.index.array, ranges: new Map(state.triRanges.map((r) => [r.fid, [r.startTri, r.endTri]])) };
  }
  async function faceInfo(ids) {
    const want = [...new Set(ids.map(Number))]; const out = {};
    for (let i = 0; i < want.length; i += 8) {
      await Promise.all(want.slice(i, i + 8).map(async (f) => {
        if (!state.faceInfoCache.has(f)) state.faceInfoCache.set(f, await apiJson(`/api/model/face/${f}`));
        out[f] = state.faceInfoCache.get(f);
      }));
    }
    return out;
  }
  const facesOf = (t) => {
    if (!t) return [];
    if (t[0] === 'd') return state.datums[t.slice(2)]?.faces || [];
    const L = state.links[t.slice(2)];
    return L ? [...(L.faces || []), ...(L.faces2 || [])] : [];
  };
  // The features a balloon needs: its own, and those of the datums it refers to.
  async function groupsOf(t) {
    if (!t) return [];
    const L = t[0] === 'b' ? state.links[t.slice(2)] : null;
    const sets = L ? [['', L.faces || []], ['', L.faces2 || []]] : [[`Datum ${t.slice(2)}`, facesOf(t)]];
    if (L?.callout === 'gdt') for (const r of (L.gdt?.refs || []).filter(Boolean)) if (state.datums[r]) sets.push([`Datum ${r}`, state.datums[r].faces || []]);
    const info = await faceInfo(sets.flatMap(([, f]) => f)); const seen = new Set(); const out = [];
    for (const [label, ids] of sets) for (const g of splitFeatures(ids, info)) if (!seen.has(baseKey(g))) { seen.add(baseKey(g)); out.push({ label, group: g, base: baseKey(g) }); }
    return out;
  }
  function shapeOf(group) {
    const k = baseKey(group);
    if (!shapes.has(k)) shapes.set(k, featureShape(mesh(), group));
    return shapes.get(k);
  }

  // ---------------------------------------------------------------- drawing in 3D
  const layer = new THREE.Group(); const ghost = new THREE.Group(); const moves = new THREE.Group();
  scene.add(layer, ghost, moves);
  const clear = (g) => { for (const c of [...g.children]) { g.remove(c); c.geometry.dispose(); c.material.dispose(); } };
  function draw(into, pts, color, { line = true, dots = true, closed = false, size = 8 } = {}) {
    if (!pts.length) return;
    const flat = new Float32Array((closed ? [...pts, pts[0]] : pts).flat());
    const geo = () => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(flat, 3));
    const add = (o) => { o.renderOrder = 10; o.frustumCulled = false; into.add(o); };
    if (line && pts.length > 1) add(new THREE.Line(geo(), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })));
    if (dots) add(new THREE.Points(geo(), new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false, transparent: true })));
  }
  function drawPath(into, path, group, color) {
    const shape = shapeOf(group); if (!shape) return;
    if (path.type === 'circle') draw(into, pathPoints({ ...path, count: 72 }, group, shape.round).map((h) => h.p), color, { dots: false, closed: (path.sweep ?? 360) >= 360 });
    if (path.type === 'ring') draw(into, pathPoints({ ...path, count: 72 }, group).map((h) => h.p), color, { dots: false, closed: true });
    if (path.type === 'curve') draw(into, path.pts, color, { dots: false, closed: path.closed });
    draw(into, pathPoints(path, group, shape.round).map((h) => h.p), color, { line: false });
  }
  let lit = '';
  function highlight(ids) { // colored faces are the ones a path can be drawn on
    const key = ids.join(',');
    if (key === lit && ids.every((f) => state.coaxHighlight.has(f))) return;
    lit = key; state.coaxHighlight = new Set(ids); repaintAllFaces();
  }
  function redraw(groups) {
    clear(layer); clear(moves);
    if (root.classList.contains('active')) highlight(groups.flatMap((c) => c.group.faces));
    else if (lit) { lit = ''; state.coaxHighlight.clear(); repaintAllFaces(); }
    if (!root.classList.contains('active')) return;
    if (plan && showMoves) {
      draw(moves, plan.path, 0xf59e0b, { dots: false });
      draw(moves, plan.features.flatMap((f) => f.hits.map((h) => h.p)), 0xfde047, { line: false, size: 5 });
    }
    for (const { group, base } of groups) for (const p of store.paths[base] || []) drawPath(layer, p, group, 0x22d3ee);
  }

  // ---------------------------------------------------------------- picking on the model
  const ray = new THREE.Raycaster();
  function pick(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObject(state.meshObj, false)[0];
    if (!hit) return null;
    const range = state.triRanges.find((x) => hit.faceIndex >= x.startTri && hit.faceIndex < x.endTri);
    return range && { fid: range.fid, p: hit.point.toArray(), n: hit.face.normal.toArray() };
  }
  let current = []; // features of the chosen balloon, refreshed by render()
  const ownerOf = (fid) => current.find((c) => c.group.faces.includes(fid));
  const suits = (kind, group) => (kind === 'points' ? true : kind === 'circle' ? ['cylinder', 'cone'].includes(group.type) : group.type === 'plane');
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function circleAt(group, p) {
    const { round } = shapeOf(group); const h = Math.round((dot(p, group.axis) - round.lo) * 10) / 10;
    return { type: 'circle', s: Math.max(round.lo, Math.min(round.hi, round.lo + h)), start: 0, sweep: 360, count: options().circlePoints };
  }
  function stop() { tool = null; draft = null; clear(ghost); renderer.domElement.style.cursor = ''; }
  const addPath = (base, path) => { (store.paths[base] ||= []).push(path); };
  function finish() {
    if (draft?.pts.length) {
      if (tool === 'points') addPath(draft.base, { type: 'points', pts: draft.pts });
      else if (tool === 'curve' && draft.pts.length > 1) addPath(draft.base, { type: 'curve', pts: draft.pts.map((q) => q.p), closed: false, count: 10 });
      else toast('A curve needs at least two points', 'err');
    }
    stop(); changed();
  }
  function showDraft() {
    clear(ghost);
    if (draft) draw(ghost, draft.pts.map((q) => q.p), 0xf472b6, { line: tool === 'curve', size: 9 });
  }
  function click(e) { // true when the click was used for a path
    if (!tool || !root.classList.contains('active')) return false;
    const hit = pick(e); if (!hit) return true;
    const own = ownerOf(hit.fid);
    if (!own) { toast('Click one of the colored faces. Those are linked to this balloon.', 'err'); return true; }
    if (!suits(tool, own.group)) { toast(tool === 'circle' ? 'Circles go on a cylinder or cone' : 'This path goes on a plane', 'err'); return true; }
    if (tool === 'circle') { addPath(own.base, circleAt(own.group, hit.p)); clear(ghost); changed(); return true; }
    if (draft && draft.base !== own.base) { toast('Finish this path before you move to another feature', 'err'); return true; }
    draft ||= { base: own.base, pts: [] };
    draft.pts.push({ p: hit.p, n: hit.n });
    if (tool === 'ring' && draft.pts.length === 2) {
      const [c, q] = draft.pts.map((x) => x.p);
      addPath(own.base, { type: 'ring', center: c, radius: Math.round(gap(c, q) * 10) / 10, count: 12 });
      draft = null; clear(ghost); changed(); return true;
    }
    showDraft(); render();
    return true;
  }
  let hoverTimer = null;
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (tool !== 'circle' || e.buttons || !root.classList.contains('active')) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (tool !== 'circle' || !state.meshObj) return;
      const hit = pick(e); const own = hit && ownerOf(hit.fid);
      clear(ghost);
      if (own && suits('circle', own.group)) drawPath(ghost, circleAt(own.group, hit.p), own.group, 0xf472b6);
    }, state.nTris > 200000 ? 110 : 16);
  });
  window.addEventListener('keydown', (e) => {
    if (!tool || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'Escape') { stop(); render(); }
    if (e.key === 'Enter') finish();
  });

  // ---------------------------------------------------------------- building the program
  async function build() {
    busy = true; stop(); render();
    try {
      const ids = [...Object.values(state.links).flatMap((L) => [...(L.faces || []), ...(L.faces2 || [])]), ...Object.values(state.datums).flatMap((d) => d.faces || [])];
      const status = root.querySelector('#mp-status');
      const result = await buildPlan({
        mesh: mesh(), faces: await faceInfo(ids), links: state.links, datums: state.datums, paths: store.paths,
        options: { ...options(), meshTol: MESH_TOL[quality()] || 0.3 },
        onProgress: (pct, msg) => { if (status) status.textContent = `${pct}% · ${msg}`; return new Promise((r) => { setTimeout(r, 0); }); },
      });
      if (storeId === modelId()) plan = result;
    } catch (e) { toast(e.message, 'err'); }
    busy = false; render();
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const stem = () => state.model.name.replace(/\.[^.]+$/, '');

  // ---------------------------------------------------------------- panel
  const label = (t) => (t[0] === 'd' ? `Datum ${t.slice(2)}` : `Balloon ${t.slice(2)} · ${state.links[t.slice(2)]?.summary || ''}`);
  const field = (attrs, value, text, step = 'any') => `<label class="mp-field"><span>${esc(text)}</span><input class="input input-xs" type="number" step="${step}" value="${esc(value)}" ${attrs} /></label>`;
  function pathRow(c, p, i) {
    const at = `data-base="${esc(c.base)}" data-i="${i}"`; const round = shapeOf(c.group)?.round;
    const fields = {
      circle: () => field(`${at} data-k="h"`, (p.s - round.lo).toFixed(1), `Height (0–${(round.hi - round.lo).toFixed(1)})`, 0.1) + field(`${at} data-k="count"`, p.count, 'Points', 1)
        + field(`${at} data-k="start"`, p.start, 'Start °', 1) + field(`${at} data-k="sweep"`, p.sweep, 'Sweep °', 1),
      ring: () => field(`${at} data-k="radius"`, p.radius, 'Radius', 0.1) + field(`${at} data-k="count"`, p.count, 'Points', 1),
      curve: () => `${field(`${at} data-k="count"`, p.count, 'Points', 1)}<label class="chk-inline"><input type="checkbox" ${p.closed ? 'checked' : ''} ${at} data-k="closed" /> Closed</label>`,
      points: () => `<span class="muted-xs">${p.pts.length} point(s)</span>`,
    }[p.type]();
    const name = { circle: 'Circle', ring: 'Circle on plane', curve: 'Curve', points: 'Points' }[p.type];
    return `<div class="mp-path"><div class="field-row space-between"><b>${name}</b><button class="btn btn-xs btn-danger" title="Delete this path" ${at} data-act="del">✕</button></div><div class="mp-fields">${fields}</div></div>`;
  }
  function featureCard(c, i) {
    const list = store.paths[c.base] || []; const round = shapeOf(c.group)?.round;
    const size = c.group.type === 'cylinder' ? ` Ø${c.group.dia.toFixed(2)}` : c.group.type === 'cone' && round ? ` Ø${(2 * round.radiusAt(round.lo)).toFixed(2)}–${(2 * round.radiusAt(round.hi)).toFixed(2)}` : '';
    const same = current.filter((x) => x !== c && !x.label && x.group.type === c.group.type && Math.abs((x.group.dia || 0) - (c.group.dia || 0)) < 0.05);
    const copy = !c.label && round && list.some((p) => p.type === 'circle') && same.length;
    return `<div class="mp-feature"><div class="field-row space-between"><span class="list-card-title">${esc(c.label ? `${c.label}: ` : '')}${TYPE_LABEL[c.group.type]}${size}</span>
      <span class="field-row">${round ? `<button class="btn btn-xs" data-add="${i}">+ Circle</button>` : ''}<button class="btn btn-xs" data-zoom="${i}">Show</button></span></div>
      ${list.length ? list.map((p, k) => pathRow(c, p, k)).join('') : '<div class="muted-xs">No path drawn, so points are placed automatically</div>'}
      ${copy ? `<button class="btn btn-xs mt-sm" data-copy="${i}">Copy circles to the other ${same.length}</button>` : ''}</div>`;
  }
  function resultHtml() {
    if (!plan) return '';
    const names = assignNames(plan, store.names); const errs = plan.notes.filter((n) => n.level === 'error').length;
    const row = (key, value, text) => `<div class="mp-name"><input class="input" data-name="${esc(key)}" value="${esc(value)}" maxlength="32" spellcheck="false" /><span class="muted-xs">${esc(text)}</span></div>`;
    const lim = (c) => (c.nominal === null ? `tol ${c.upper}` : `${c.nominal} ${c.lower >= 0 ? '+' : ''}${c.lower} / ${c.upper >= 0 ? '+' : ''}${c.upper}`);
    return `<div class="mp-result">
      <div><b>${plan.stats.features}</b> features, <b>${plan.stats.points}</b> points, <b>${plan.stats.chars}</b> characteristics, ${(plan.stats.length / 1000).toFixed(1)} m of travel</div>
      <div class="mp-warn">Not proven on a machine. Only the part was checked for collisions, not fixtures, the probe head or the table. Simulate it in your CMM software and run it slowly first.</div>
      <label class="chk-inline"><input id="mp-moves" type="checkbox" ${showMoves ? 'checked' : ''} /> Show the whole path in 3D</label>
      ${plan.notes.length ? `<details ${errs ? 'open' : ''}><summary>${plan.notes.length} thing(s) to check</summary><div class="list-stack">${plan.notes.map((n) => `<div class="list-card issue-${n.level}"><div class="list-card-sub">${n.balloon ? `Balloon ${n.balloon}: ` : ''}${esc(n.message)}</div></div>`).join('')}</div></details>` : ''}
      <details id="mp-names"><summary>Characteristic names (${plan.chars.length})</summary>${plan.chars.map((c) => row(`c:${charKey(plan, c)}`, names.chars.get(c), `${lim(c)} · ${c.features.map((f) => names.features.get(f)).join(', ')}${c.refs?.length ? ` | ${c.refs.join(' ')}` : ''}`)).join('')}</details>
      <details><summary>Feature names (${plan.features.length})</summary>${plan.features.map((f) => row(`f:${featureKey(f)}`, names.features.get(f), `${f.kind}, ${f.hits.length} points`)).join('')}</details>
      <div class="action-stack"><button id="mp-dmis" class="btn btn-accent">Download CMM program (DMIS)</button><button id="mp-csv" class="btn">Download names and limits (CSV)</button></div></div>`;
  }

  async function render() {
    if (!root.classList.contains('active')) { clear(ghost); redraw([]); return; }
    const mine = ++version;
    if (!state.model || !state.meshObj) { clear(layer); clear(moves); current = []; root.innerHTML = '<span class="muted-xs">Open a STEP model first</span>'; return; }
    if (!state.triRanges) { root.innerHTML = '<span class="muted-xs">Load the model again to use measuring paths</span>'; return; }
    open();
    const targets = [...Object.keys(state.links).map(Number).sort((a, b) => a - b).map((n) => `b:${n}`), ...Object.keys(state.datums).sort().map((l) => `d:${l}`)];
    if (!targets.includes(target)) target = targets.includes(`b:${state.curBalloon}`) ? `b:${state.curBalloon}` : targets[0] || null;
    let groups;
    try { groups = await groupsOf(target); } catch (e) { toast(e.message, 'err'); groups = []; }
    if (mine !== version) return; // a newer render has started
    current = groups;
    const opened = [...root.querySelectorAll('details')].map((d) => d.open); const scroll = root.scrollTop; const o = options();
    if (!targets.length) {
      root.innerHTML = '<span class="muted-xs">Link a balloon to faces in the Callout tab first. Then draw here how to measure it.</span>'; redraw([]); return;
    }
    root.innerHTML = `
      <div class="field"><label class="label" for="mp-target">Measure for</label>
        <select id="mp-target" class="select">${targets.map((t) => `<option value="${t}" ${t === target ? 'selected' : ''}>${esc(label(t))}</option>`).join('')}</select></div>
      <div class="label">Draw a path on the model</div>
      <div class="mp-tools">${Object.entries(TOOLS).map(([k, [text]]) => `<button class="btn btn-xs ${tool === k ? 'btn-primary' : ''}" data-tool="${k}">${text}</button>`).join('')}</div>
      ${tool ? `<div class="mp-hint">${TOOLS[tool][1]}<div class="field-row mt-sm">${['curve', 'points'].includes(tool) ? `<button class="btn btn-xs btn-accent" id="mp-finish">Finish (${draft?.pts.length || 0})</button><button class="btn btn-xs" id="mp-undo">Undo point</button>` : ''}<button class="btn btn-xs" id="mp-cancel">${tool === 'circle' ? 'Done' : 'Cancel'}</button></div></div>` : ''}
      <div class="mt-sm">${current.map(featureCard).join('')}</div>
      <details><summary>Stylus and machine settings (mm)</summary>
        <label class="mp-field"><span>Model axis pointing up</span><select class="select" data-opt="up">${['+X', '-X', '+Y', '-Y', '+Z', '-Z'].map((a) => `<option ${a === o.up ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <div class="mp-fields">${SETTINGS.map(([k, t]) => field(`data-opt="${k}" min="0"`, o[k], t)).join('')}</div>
        <label class="mp-field"><span>Feature name rule</span><input class="input" data-opt="featurePattern" value="${esc(o.featurePattern)}" /></label>
        <label class="mp-field"><span>Characteristic name rule</span><input class="input" data-opt="charPattern" value="${esc(o.charPattern)}" /></label>
        <label class="chk-inline"><input type="checkbox" data-opt="onlyReviewed" ${o.onlyReviewed ? 'checked' : ''} /> Only reviewed balloons</label></details>
      <div class="field-row mt-sm"><button class="btn btn-xs" id="mp-save">Save paths</button><label class="btn btn-xs">Load paths<input id="mp-load" type="file" accept=".json" hidden /></label></div>
      <button id="mp-build" class="btn btn-primary mp-build" ${busy ? 'disabled' : ''}>${busy ? 'Building...' : 'Build measuring program'}</button>
      <div id="mp-status" class="muted-xs"></div>${resultHtml()}`;
    [...root.querySelectorAll('details')].forEach((d, i) => { if (opened[i] !== undefined && opened.length === root.querySelectorAll('details').length) d.open = opened[i]; });
    root.scrollTop = scroll;
    renderer.domElement.style.cursor = tool ? 'crosshair' : '';
    redraw(groups); if (draft) showDraft();
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset;
    if (d.tool) { const next = tool === d.tool ? null : d.tool; stop(); tool = next; render(); }
    else if (d.act === 'del') { store.paths[d.base].splice(Number(d.i), 1); if (!store.paths[d.base].length) delete store.paths[d.base]; changed(); }
    else if (d.add) {
      const c = current[d.add]; const { round } = shapeOf(c.group); const old = (store.paths[c.base] || []).filter((p) => p.type === 'circle').length;
      const part = [0.5, 0.2, 0.8, 0.35, 0.65][old % 5]; // spread along the height, then edit the number
      addPath(c.base, { type: 'circle', s: round.lo + Math.round((round.hi - round.lo) * part * 10) / 10, start: 0, sweep: 360, count: options().circlePoints });
      changed();
    } else if (d.zoom) zoomToFaces(current[d.zoom].group.faces);
    else if (d.copy) {
      const from = current[d.copy]; const a = shapeOf(from.group).round; const circles = store.paths[from.base].filter((p) => p.type === 'circle');
      for (const c of current) {
        if (c === from || c.label || c.group.type !== from.group.type || Math.abs(c.group.dia - from.group.dia) >= 0.05) continue;
        const r = shapeOf(c.group).round; const same = dot(c.group.axis, from.group.axis) >= 0;
        store.paths[c.base] = [...(store.paths[c.base] || []).filter((p) => p.type !== 'circle'),
          ...circles.map((p) => ({ ...p, s: Math.max(r.lo, Math.min(r.hi, same ? r.lo + (p.s - a.lo) : r.hi - (p.s - a.lo))) }))];
      }
      changed();
    } else if (b.id === 'mp-finish') finish();
    else if (b.id === 'mp-undo') { draft?.pts.pop(); if (draft && !draft.pts.length) draft = null; showDraft(); render(); }
    else if (b.id === 'mp-cancel') { stop(); render(); }
    else if (b.id === 'mp-build') build();
    else if (b.id === 'mp-save') download(`${stem()}.paths.json`, JSON.stringify({ model: storeId, ...store }, null, 1), 'application/json');
    else if (b.id === 'mp-dmis') download(`${stem()}.dmi`, toDmis(plan, assignNames(plan, store.names), stem()), 'text/plain');
    else if (b.id === 'mp-csv') download(`${stem()}_characteristics.csv`, toCsv(plan, assignNames(plan, store.names), state.links), 'text/csv');
  });
  root.addEventListener('change', async (e) => {
    const el = e.target; const d = el.dataset;
    if (el.id === 'mp-target') { target = el.value; stop(); await render(); if (current.length) zoomToFaces(current.filter((c) => !c.label).concat(current).slice(0, 1).flatMap((c) => c.group.faces)); return; }
    if (el.id === 'mp-moves') { showMoves = el.checked; redraw(current); return; }
    if (el.id === 'mp-load') {
      try {
        const data = JSON.parse(await el.files[0].text());
        if (!data.paths || data.model !== storeId) throw new Error('This file belongs to a different model');
        store = { paths: data.paths, names: data.names || {}, options: data.options || {} }; changed(); toast('Paths loaded', 'ok');
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
    if (d.name) {
      if (el.value.trim()) store.names[d.name] = el.value.trim(); else delete store.names[d.name];
      const clash = assignNames(plan, store.names).clashes;
      if (clash.length) { delete store.names[d.name]; toast(`${clash[0]} is already used. Names must be different.`, 'err'); }
      save(); render(); return;
    }
    if (d.opt) {
      const v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value.trim();
      if (v === '' || (el.type === 'number' && !(v > 0))) { toast('Enter a value above zero', 'err'); render(); return; }
      store.options[d.opt] = v; changed(); return;
    }
    if (d.k) {
      const p = store.paths[d.base][Number(d.i)]; const v = el.type === 'checkbox' ? el.checked : Number(el.value);
      if (el.type === 'number' && !Number.isFinite(v)) { render(); return; }
      if (d.k === 'h') { const r = shapeOf(current.find((c) => c.base === d.base).group).round; p.s = Math.max(r.lo, Math.min(r.hi, r.lo + v)); }
      else if (d.k === 'count') p.count = Math.max(1, Math.min(200, Math.round(v)));
      else if (d.k === 'sweep') p.sweep = Math.max(1, Math.min(360, v));
      else if (d.k === 'radius') p.radius = Math.max(0.1, v);
      else p[d.k] = v;
      changed();
    }
  });
  new MutationObserver(() => { if (!root.classList.contains('active')) stop(); render(); }).observe(root, { attributes: true, attributeFilter: ['class'] });

  return { click, refresh: () => { plan = null; stop(); render(); }, drawing: () => Boolean(tool) && root.classList.contains('active'), select: (n) => { if (state.links[n]) target = `b:${n}`; if (!tool) render(); } };
}
