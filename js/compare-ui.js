// The "Compare CAD" window: the open CAD next to another version of it, what changed, and what happens to the user's work.
// Nothing in the project changes here. "Update the model" hands the result to the app.
import * as THREE from 'three';
import { FreeControls } from './free-controls.js';
import { readMesh } from './compare.js';
import { newProject } from './project-model.js';

const COLOR = { same: 0xa3b0bf, outline: 0xc2b68f, changed: 0xf59e0b, moved: 0xf59e0b, removed: 0xef4444, added: 0x22c55e, fixture: 0x52647a, on: 0x22d3ee };
const STATES = ['same', 'outline', 'changed', 'removed', 'added', 'fixture'];
const KIND = { changed: 'Changed', moved: 'Moved', removed: 'Removed', added: 'New', outline: 'Only the edges', fixture: 'Fixture' };
const WORK = { missing: 'Not found', check: 'Check', changed: 'Changed', moved: 'Moved', outline: 'Edges', same: 'Same' };
const LONG = 200;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const words = (n) => (0xff000000 | ((n & 255) << 16) | (n & 0xff00) | (n >> 16)) >>> 0;

export function createCompareUi({ versions, before, use, toast }) { // before: hands the latest work over; use(path): opens the CAD that was chosen
  const back = document.createElement('div'); back.className = 'modal-backdrop hidden'; back.id = 'modal-compare';
  back.innerHTML = `<div class="cmp-window" role="dialog" aria-modal="true" aria-labelledby="cmp-title">
    <div class="modal-header"><h3 id="cmp-title">Compare CAD</h3><span id="cmp-names" class="muted-xs"></span><button id="cmp-x" class="btn btn-xs" aria-label="Close">✕</button></div>
    <div id="cmp-start" class="cmp-start"></div>
    <div id="cmp-busy" class="cmp-start hidden"><p id="cmp-busy-text" role="status"></p><div class="cmp-bar"><i id="cmp-busy-bar"></i></div><button id="cmp-cancel" class="btn">Cancel</button></div>
    <div id="cmp-main" class="cmp-main hidden">
      <div class="cmp-side"><div id="cmp-top"></div>
        <nav class="tabs"><button class="tab" data-tab="cad"></button><button class="tab" data-tab="work"></button></nav>
        <div id="cmp-list" class="cmp-list"></div></div>
      <div id="cmp-view" class="cmp-view"><div class="cmp-tools"><span class="btn-set"><button class="btn btn-xs" data-mode="side">Side by side</button><button class="btn btn-xs" data-mode="over">On top of each other</button></span>
        <button class="btn btn-xs" data-fit="1">Fit</button><button id="cmp-fixture" class="btn btn-xs"></button></div>
        <span id="cmp-l" class="cmp-name"></span><span id="cmp-r" class="cmp-name"></span><div id="cmp-hint" class="cmp-hint hidden" role="status"></div><div id="cmp-key" class="cmp-key"></div></div>
    </div>
    <div id="cmp-foot" class="cmp-foot hidden"><button id="cmp-csv" class="btn">Save the change list</button><span class="cmp-gap"></span><button id="cmp-close" class="btn">Close, keep the current CAD</button><button id="cmp-go" class="btn btn-primary">Update the model</button></div></div>`;
  document.body.append(back); const $ = (id) => back.querySelector(`#${id}`); const view = $('cmp-view');
  let gl = null; let run = 0; let shown = false; let worker = null; let calls = new Map(); let next = 1;
  let got = null; let res = null; let want = null; let tab = 'cad'; let mode = 'side'; let fixtureOn = true; let sel = null; let picking = null; let full = false; let busy = false;

  // ---------------------------------------------------------------- the comparison runs in its own thread
  const stopWorker = () => { worker?.terminate(); worker = null; calls.forEach((c) => c.no(new Error('Cancelled'))); calls = new Map(); };
  function ask(msg, send = []) {
    if (!worker) { worker = new Worker(new URL('./compare-worker.js', import.meta.url), { type: 'module' }); worker.onmessage = ({ data }) => { const c = calls.get(data.id); calls.delete(data.id); if (data.error) c?.no(new Error(data.error)); else c?.ok(data.result); }; worker.onerror = (e) => { e.preventDefault(); calls.forEach((c) => c.no(new Error('The comparison stopped. The model may be too large for the browser.'))); calls = new Map(); worker = null; }; }
    return new Promise((ok, no) => { const id = next++; calls.set(id, { ok, no }); worker.postMessage({ id, ...msg }, send); });
  }

  // ---------------------------------------------------------------- 3D: one picture, both versions with one camera
  function setup() {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setScissorTest(true); renderer.setClearColor(0, 0); renderer.toneMapping = THREE.ACESFilmicToneMapping; view.prepend(renderer.domElement);
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1e5); const controls = new FreeControls(camera, renderer.domElement, { area: (e) => { const r = renderer.domElement.getBoundingClientRect(); const w = mode === 'side' ? r.width / 2 : r.width; return { left: r.left + (mode === 'side' && e.clientX - r.left >= w ? w : 0), top: r.top, width: w, height: r.height }; } }); const scene = new THREE.Scene(); scene.add(new THREE.AmbientLight(0xdbeafe, 0.75)); const key = new THREE.DirectionalLight(0xffffff, 1.5); const rim = new THREE.DirectionalLight(0xffffff, 0.5); rim.position.set(-0.5, 0.8, -1.5); scene.add(key, rim);
    gl = { renderer, camera, controls, scene, key, sides: null, w: 1, h: 1 }; let down = null;
    new ResizeObserver(() => { if (!shown) return; gl.w = view.clientWidth || 1; gl.h = view.clientHeight || 1; renderer.setSize(gl.w, gl.h); }).observe(view);
    renderer.domElement.addEventListener('pointerdown', (e) => { down = e.button === 0 ? [e.clientX, e.clientY] : null; }); renderer.domElement.addEventListener('pointerup', (e) => { if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) clicked(e); down = null; });
  }
  function build(side) { // the 3D view of one version
    const m = readMesh(side.buf); const nv = m.pos.length / 3; const g = new THREE.BufferGeometry(); const colors = new Uint32Array(nv); g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(side.buf, 24 + nv * 12, nv * 3), 3, true)); g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(colors.buffer), 4, true)); g.setIndex(new THREE.BufferAttribute(m.idx, 1)); g.computeBoundingSphere();
    const mat = () => new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.15, roughness: 0.5, side: THREE.DoubleSide, alphaTest: 0.5 }); const mesh = new THREE.Mesh(g, mat()); const root = new THREE.Group(); root.matrixAutoUpdate = false; root.add(mesh); const tris = [...m.ranges].map(([id, [a, b]]) => [a, b, id]).sort((a, b) => a[0] - b[0]);
    let edges = null; if (m.idx.length < 600000) { edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 24), new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.55 })); root.add(edges); }
    return { m, g, mesh, edges, colors, root, tris, state: new Map(), part: null, faceAt: (t) => tris.find(([a, b]) => t >= a && t < b)?.[2] || 0 };
  }
  function drop() { if (!gl?.sides) return; for (const s of gl.sides) { gl.scene.remove(s.root); s.root.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); } gl.sides = null; }
  const states = ({ ids, states: st }) => new Map([...ids].map((id, i) => [id, STATES[st[i]]])); const subset = (s, ids) => { const n = ids.reduce((t, id) => t + (s.m.ranges.get(id)[1] - s.m.ranges.get(id)[0]) * 3, 0); const idx = new Uint32Array(n); let at = 0; for (const id of ids) { const [a, b] = s.m.ranges.get(id); idx.set(s.m.idx.subarray(a * 3, b * 3), at); at += (b - a) * 3; } return idx; };
  const hidden = (s, id) => !fixtureOn && s.state.get(id) === 'fixture';
  function paint() {
    if (!gl?.sides || !res) return; const [a, b] = gl.sides; const { r, t } = res.T; a.root.matrix.set(...r[0], t[0], ...r[1], t[1], ...r[2], t[2], 0, 0, 0, 1); a.root.matrixWorldNeedsUpdate = true; a.state = states(res.olds); b.state = states(res.news); for (const f of res.oldFixture) if (a.state.get(f) !== 'removed') a.state.set(f, 'fixture'); const on = sel || { old: [], new: [] };
    for (const [s, list] of [[a, new Set(on.old)], [b, new Set(on.new)]]) {
      for (const [id, [v, n]] of s.m.verts) s.colors.fill(hidden(s, id) ? 0 : words(list.has(id) ? COLOR.on : COLOR[s.state.get(id) || 'same']), v, v + n); s.g.getAttribute('color').needsUpdate = true;
      if (s.edges) { const key_ = [...s.m.ranges.keys()].filter((id) => !hidden(s, id)); if (s.edgesOf !== key_.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', s.g.getAttribute('position')); g.setIndex(new THREE.BufferAttribute(subset(s, key_), 1)); s.edges.geometry.dispose(); s.edges.geometry = new THREE.EdgesGeometry(g, 24); s.edgesOf = key_.length; } }
    }
    if (a.ghost) { a.root.remove(a.ghost); a.ghost.geometry.dispose(); a.ghost.material.dispose(); a.ghost = null; } const gone = [...a.state].filter(([id, x]) => ['changed', 'removed'].includes(x) || on.old.includes(id)).map(([id]) => id); // what the old CAD had there, for the picture with both on top of each other
    if (gone.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', a.g.getAttribute('position')); g.setAttribute('normal', a.g.getAttribute('normal')); g.setIndex(new THREE.BufferAttribute(subset(a, gone), 1)); a.ghost = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: COLOR.removed, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false, depthTest: false })); a.ghost.userData.faces = gone; a.root.add(a.ghost); }
  }
  function frame(boxes, close = 1) { const box = new THREE.Box3(); boxes.forEach((b) => box.union(b)); if (box.isEmpty()) return; const s = box.getBoundingSphere(new THREE.Sphere()); const { camera, controls } = gl; const dir = camera.position.clone().sub(controls.target); if (dir.lengthSq() < 1e-9 || close === 1) { dir.set(1, 0.75, 1); camera.up.set(0, 1, 0); } dir.normalize(); const aspect = (mode === 'side' ? gl.w / 2 : gl.w) / gl.h; const f = Math.min(1, aspect); const R = Math.max(s.radius * close, gl.size * 0.06); const d = R / Math.sin(THREE.MathUtils.degToRad(21)) / f * 1.1; controls.target.copy(s.center); camera.position.copy(s.center).addScaledVector(dir, d); camera.near = gl.size * 0.001; camera.far = gl.size * 80; }
  function boxOf(s, ids) { const b = new THREE.Box3(); const p = new THREE.Vector3(); s.root.updateMatrixWorld(true); for (const id of ids) { const r = s.m.verts.get(id); if (!r) continue; const step = Math.max(1, Math.floor(r[1] / 400)); for (let i = r[0]; i < r[0] + r[1]; i += step) b.expandByPoint(p.fromArray(s.m.pos, i * 3).applyMatrix4(s.root.matrix)); } return b; }
  function fit() { if (!gl?.sides) return; gl.w = view.clientWidth || 1; gl.h = view.clientHeight || 1; const all = gl.sides.map((s) => boxOf(s, [...s.m.verts.keys()].filter((id) => !hidden(s, id)))); gl.size = all[1].getBoundingSphere(new THREE.Sphere()).radius || 100; frame(all); }
  function draw() {
    if (!shown) return; requestAnimationFrame(draw); if (!gl?.sides) return; const { renderer, camera, controls, scene, key, sides: [a, b], w, h } = gl; controls.update(); key.position.copy(camera.position).sub(controls.target); const half = Math.floor(w / 2);
    const show = (x, width, old, ghost) => { a.root.visible = old || ghost; a.mesh.visible = old; if (a.edges) a.edges.visible = old; if (a.ghost) a.ghost.visible = ghost; b.root.visible = !old; renderer.setViewport(x, 0, width, h); renderer.setScissor(x, 0, width, h); camera.aspect = width / h; camera.updateProjectionMatrix(); renderer.render(scene, camera); };
    if (mode === 'side') { show(0, half, true, false); show(half, w - half, false, false); } else show(0, w, false, true);
  }
  function hit(e) { // the face under the mouse
    const r = gl.renderer.domElement.getBoundingClientRect(); const [x, y] = [e.clientX - r.left, e.clientY - r.top]; const left = mode === 'side' && x < r.width / 2; const w = mode === 'side' ? r.width / 2 : r.width; const at = new THREE.Vector2((((mode === 'side' && !left ? x - w : x) / w) * 2) - 1, 1 - (y / r.height) * 2); gl.camera.aspect = w / r.height; gl.camera.updateProjectionMatrix(); const ray = new THREE.Raycaster(); ray.setFromCamera(at, gl.camera); const s = gl.sides[left ? 0 : 1]; const first = ray.intersectObject(s.mesh, false).map((q) => ({ q, id: s.faceAt(q.faceIndex) })).find(({ id }) => id && !hidden(s, id));
    if (mode === 'over' && gl.sides[0].ghost && !picking) { const g = ray.intersectObject(gl.sides[0].ghost, false)[0]; if (g && (!first || g.distance < first.q.distance - 1e-3)) { let t = g.faceIndex; for (const id of gl.sides[0].ghost.userData.faces) { const [p, q] = gl.sides[0].m.ranges.get(id); if (t < q - p) return { old: id }; t -= q - p; } } } return first ? (left ? { old: first.id } : { new: first.id }) : null;
  }
  function clicked(e) {
    if (!res || busy) return; const f = hit(e); if (picking) { if (!f?.new) { if (f) hint(`Click the face in the new CAD, on the right, for ${picking.name}`); return; } const ids = alike(f.new); want.picked[picking.id] = ids; const { id } = picking; picking = null; hint(''); look().then(() => { const row = res.features.find((x) => x.id === id); if (row) choose(row, `f${id}`); if (row?.state === 'missing') toast(row.text, 'err'); }); return; }
    if (!f) { choose(null); return; } const key = f.old ? 'old' : 'new'; if (tab === 'work') { const row = res.features.find((x) => !x.built && x[key].includes(f[key])); if (row) { choose(row, `f${row.id}`, false); return; } } const c = res.changes.find((x) => x[key].includes(f[key])); if (c) { tab = 'cad'; choose(c, `c${c.id}`, false); } else choose({ old: f.old ? [f.old] : [], new: f.new ? [f.new] : [] }, '', false);
  }
  function alike(id) { // a hole is often stored as two half cylinders: take the other half along
    const F = got.neu.faces; const a = F[id]; if (!['cylinder', 'cone'].includes(a?.type)) return [id]; const d = [a.ax, a.ay, a.az]; const off = (b) => { const w = [b.x - a.x, b.y - a.y, b.z - a.z]; const k = w[0] * d[0] + w[1] * d[1] + w[2] * d[2]; return Math.hypot(...w.map((v, i) => v - k * d[i])); };
    return Object.keys(F).map(Number).filter((n) => { const b = F[n]; return b.type === a.type && Math.abs(b.dia - a.dia) < 0.002 && Math.abs(b.ax * d[0] + b.ay * d[1] + b.az * d[2]) > 0.99999 && off(b) < 0.002 && (n === id || (b.s0 !== undefined && Math.min(Math.abs(b.s0 - a.s0), Math.abs(b.s0 + a.s1)) < 0.01)); });
  }

  // ---------------------------------------------------------------- the lists
  function choose(row, key = '', zoom = true) { sel = row && { key, old: row.old, new: row.new }; paint(); lists(); if (row && zoom && gl.sides) frame([boxOf(gl.sides[0], row.old), boxOf(gl.sides[1], row.new)], 2.2); if (key) back.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: 'nearest' }); }
  const chip = (cls, text) => `<span class="cmp-chip ${cls}">${text}</span>`; const btn = (act, text, more = '') => `<button class="btn btn-xs" data-act="${act}" ${more}>${text}</button>`;
  const line = (key, cls, word, name, text, more = '') => `<div class="cmp-row ${sel?.key === key ? 'on' : ''}" data-key="${key}" tabindex="0">${chip(cls, word)}<span class="cmp-text"><b>${esc(name)}</b>${text ? `<span>${esc(text)}</span>` : ''}${more}</span></div>`;
  const cut = (l, f) => { const n = full ? l.length : LONG; return l.slice(0, n).map(f).join('') + (l.length > n ? `<div class="cmp-note">${l.length - n} more. ${btn('full', 'Show all')}</div>` : ''); };
  const real = () => res.changes.filter((c) => !['outline', 'fixture'].includes(c.kind)); const touched = () => res.features.filter((f) => !['same', 'outline'].includes(f.state)); const CHAR = (c) => c.state !== 'same';
  function top() {
    const like = res.places.map((p, i) => ({ ...p, i })).filter((p) => p.like || p.i === res.place); const n = real().length; const fixture = res.bodies.filter((b) => b.fixture).length;
    const first = n ? `${many(n, 'change')} on the part` : 'The part is the same'; const extra = fixture ? `. ${many(fixture, 'separate body', 'separate bodies')} seen as fixture` : '';
    $('cmp-top').innerHTML = `<div class="cmp-sum"><b>${first}${extra}</b>${like.length > 1 && !res.places[0].still ? `<label class="cmp-place">The part looks alike in ${like.length} positions. Check that this is the right one. A click on a feature under Your work shows where it goes. <select id="cmp-place" class="select">${like.map((p) => `<option value="${p.i}" ${p.i === res.place ? 'selected' : ''}>${esc(p.text)}</option>`).join('')}</select></label>` : res.still ? '' : `<span>${esc(res.places[res.place].text)}. The current CAD is shown in the new place.</span>`}${like.length > 1 && res.places[0].still ? `<details class="cmp-place" ${res.place ? 'open' : ''}><summary>${res.still ? 'The part is in the same place' : 'Position of the part'}</summary>It looks nearly the same in another position too. <select id="cmp-place" class="select">${like.map((p) => `<option value="${p.i}" ${p.i === res.place ? 'selected' : ''}>${esc(p.text)}</option>`).join('')}</select></details>` : ''}
      ${res.alike < 0.4 ? `<span class="mp-warn">Only ${Math.round(res.alike * 100)}% of the part is the same. Is this the right CAD?</span>` : ''}${got.unread ? `<span class="mp-warn">${many(got.unread, 'face')} of the new CAD could not be read.</span>` : ''}</div>`;
    const [t1, t2] = back.querySelectorAll('.cmp-side .tab'); t1.innerHTML = `CAD changes <span class="badge badge-subtle">${n}</span>`; const w = touched().length + res.chars.filter(CHAR).length; t2.innerHTML = `Your work <span class="badge ${w ? 'badge-amber' : 'badge-subtle'}">${w}</span>`; t1.classList.toggle('active', tab === 'cad'); t2.classList.toggle('active', tab === 'work');
    $('cmp-fixture').classList.toggle('hidden', !fixture && !res.oldFixture.length); $('cmp-fixture').textContent = fixtureOn ? 'Hide fixture' : 'Show fixture'; back.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    $('cmp-l').textContent = mode === 'side' ? `Current: ${got.was}` : `New: ${got.name}, with the current one in red`; $('cmp-r').textContent = `New: ${got.name}`; $('cmp-r').classList.toggle('hidden', mode !== 'side'); view.classList.toggle('side', mode === 'side'); $('cmp-key').innerHTML = [['removed', 'removed'], ['added', 'new'], ['changed', 'changed or moved'], ['outline', 'only edges'], ['fixture', 'fixture']].filter(([k]) => k !== 'fixture' || fixture || res.oldFixture.length).map(([k, t]) => `<span><i style="background:#${COLOR[k].toString(16).padStart(6, '0')}"></i>${t}</span>`).join('');
  }
  function cadList() {
    const swap = (c) => { const b = c.body !== undefined ? res.bodies[c.body] : c.kind === 'added' && res.bodies.length > 1 ? res.bodies.find((x) => x.extra && c.new.some((f) => bodyOf(f) === x.id)) : null; return b ? btn(b.fixture ? 'part' : 'fixture', b.fixture ? 'This belongs to the part' : 'This is fixture', `data-body="${b.id}"`) : ''; };
    const row = (c) => line(`c${c.id}`, c.kind, KIND[c.kind], c.what, `${c.text}${c.sure ? '' : '. Not certain, check it'}`, sel?.key === `c${c.id}` ? swap(c) : ''); const part = real(); const edge = res.changes.filter((c) => c.kind === 'outline'); const fix = res.changes.filter((c) => c.kind === 'fixture'); const group = (name, l) => (l.length ? `<details ${full || l.some((c) => sel?.key === `c${c.id}`) ? 'open' : ''}><summary>${name} (${l.length})</summary>${cut(l, row)}</details>` : '');
    return `${part.length ? cut(part, row) : '<div class="cmp-note">No holes, planes or other surfaces of the part were added, removed, moved or resized.</div>'}${group('Same surface, only its edges changed', edge)}${group('Fixture and other separate bodies', fix)}<div class="cmp-note">Curved free-form faces are compared through the 3D view, so changes smaller than its accuracy are not found there.</div>`;
  }
  let bodyMap = null; const bodyOf = (f) => bodyMap?.get(f);
  function workList() {
    const f = touched(); const c = res.chars.filter(CHAR); const s = res.systems.filter((x) => x.state !== 'same'); const rest = res.features.length - f.length; if (!res.features.length && !res.chars.length) return '<div class="cmp-note">There are no features or characteristics yet, so nothing has to be carried over.</div>';
    const pickable = (x) => !x.built && (x.state === 'missing' || x.state === 'check' || want.picked[x.id]); const feature = (x) => line(`f${x.id}`, x.state, WORK[x.state], x.name, x.text, pickable(x) ? `<span class="cmp-acts">${btn('pick', want.picked[x.id] ? 'Choose another face' : 'Choose its face', `data-id="${x.id}"`)}${want.picked[x.id] ? btn('unpick', 'Undo my choice', `data-id="${x.id}"`) : ''}</span>` : '');
    const char = (x) => line(`k${x.id}`, x.state, WORK[x.state], x.name, x.text, x.state === 'changed' ? `<label class="chk-inline"><input type="checkbox" data-nominal="${x.id}" ${want.nominals.includes(x.id) ? 'checked' : ''} /> Change the nominal from ${esc(x.nominal || 'empty')} to ${Number(x.now.toFixed(3))}</label>` : '');
    const same = res.features.filter((x) => ['same', 'outline'].includes(x.state)); const zero = !res.still && (want.keepZero === false || res.notes.some((n) => n.includes('Old_CAD_zero')));
    return `<div class="cmp-note">${rest ? `${rest} of ${many(res.features.length, 'feature')} stay as they are, with their measuring paths.` : ''} Balloons, datums and callouts move along.</div>
      ${res.lost.length ? `<div class="cmp-box"><b>${many(res.lost.length, 'feature')} not found in the new CAD</b><label class="chk-inline"><input type="radio" name="cmp-lost" value="keep" ${want.dropMissing ? '' : 'checked'} /> Keep, marked as not found</label><label class="chk-inline"><input type="radio" name="cmp-lost" value="drop" ${want.dropMissing ? 'checked' : ''} /> Remove, with the characteristics that need them</label></div>` : ''}
      ${zero ? `<div class="cmp-box"><label class="chk-inline"><input type="checkbox" id="cmp-zero" ${want.keepZero === false ? '' : 'checked'} /> Keep counting X, Y and Z from the zero of the old CAD</label></div>` : ''}
      ${f.length ? `<div class="label">Features</div>${cut(f, feature)}` : ''}${c.length ? `<div class="label">Characteristics</div>${cut(c, char)}` : ''}${s.length ? `<div class="label">Coordinate systems</div>${s.map((x) => line(`s${x.id}`, x.state, WORK[x.state], x.name, x.text)).join('')}` : ''}
      ${same.length ? `<details><summary>Features that stay (${same.length})</summary>${cut(same, feature)}</details>` : ''}`;
  }
  function lists() { top(); const l = $('cmp-list'); const y = l.scrollTop; const open = [...l.querySelectorAll('details')].map((d) => d.open); const was = l.dataset.tab; l.innerHTML = tab === 'cad' ? cadList() : workList(); if (was === tab) { l.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; }); l.scrollTop = y; } l.dataset.tab = tab; }
  const hint = (t) => { $('cmp-hint').textContent = t; $('cmp-hint').classList.toggle('hidden', !t); };

  // ---------------------------------------------------------------- steps
  const page = (name) => { for (const p of ['start', 'busy', 'main']) $(`cmp-${p}`).classList.toggle('hidden', p !== name); $('cmp-foot').classList.toggle('hidden', name !== 'main'); }; const progress = (pct, text) => { $('cmp-busy-text').textContent = text; $('cmp-busy-bar').style.width = `${pct}%`; };
  function start(error = '') {
    const a = versions.about(); $('cmp-names').textContent = ''; page('start'); const when = (d) => { const t = new Date(d); return Number.isNaN(+t) ? '' : t.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };
    $('cmp-start').innerHTML = `<p>Your current CAD is <b>${esc(a.name)}</b>. Choose the other version: a new revision, or the part on its fixture. You see what changed first. Your project stays as it is until you press Update the model.</p>${error ? `<p class="mp-warn">${esc(error)}</p>` : ''}
      <label class="drop-zone" id="cmp-drop"><input id="cmp-file" type="file" accept=".stp,.step" class="visually-hidden" /><span class="drop-title">Choose the new STEP file</span><span class="muted-xs">or drop it here. It stays on your computer.</span></label>
      ${a.trial ? `<p>No file at hand? Try it on the sample part: ${btn('try', 'Revision B', 'data-try="revision"')} ${btn('try', 'Bracket on a fixture', 'data-try="fixture"')}</p>` : ''}
      ${a.jumps.length || a.history.length ? `<div class="cmp-box"><b>CAD updates in this project</b>${a.history.map((h) => `<span>${esc(when(h.date))}: ${esc(h.from)} to ${esc(h.to)}</span>`).join('')}${a.jumps.map((j) => `<span>${btn('jump', j.newer ? `Go to the newer CAD, ${esc(j.name)}` : `Go back to ${esc(j.name)}`, `data-path="${esc(j.path)}"`)} ${j.newer ? '' : 'It opens with your work as it was before the update.'}</span>`).join('')}</div>` : ''}`;
  }
  async function read(from) {
    const mine = ++run; const was = versions.about().name; page('busy'); progress(0, 'Reading the new CAD...');
    try {
      await before(); got = { ...(await versions.read(from, (pct, m) => { if (mine === run) progress(pct * 0.9, m || 'Reading the new CAD...'); })), was }; if (mine !== run) return; got.work.project ||= newProject(); progress(92, 'Comparing the two versions...'); want = { place: 0, part: [], fixture: [], picked: {}, nominals: [], keepZero: true, dropMissing: false }; sel = null; picking = null; full = false; tab = 'cad'; fixtureOn = true; hint('');
      const plain = ({ buf, faces, shells, quality }) => ({ buf, faces, shells, quality }); await ask({ start: { old: plain(got.old), neu: plain(got.neu), fixture: got.fixture, work: got.work } }).catch((e) => { throw e; }); const r = await ask({ want }); if (mine !== run) return; res = r; bodies(); $('cmp-names').textContent = `${got.was} and ${got.name}`; page('main'); if (!gl) setup(); drop(); gl.sides = [build(got.old), build(got.neu)]; gl.sides.forEach((s) => gl.scene.add(s.root)); gl.w = view.clientWidth; gl.h = view.clientHeight; gl.renderer.setSize(gl.w, gl.h); paint(); fit(); lists();
    } catch (e) { if (mine === run) { versions.drop(); start(e.message); } }
  }
  function bodies() { bodyMap = new Map(res.bodies.flatMap((b) => b.faces.map((f) => [f, b.id]))); }
  async function look(refit = false) { busy = true; const mine = run; $('cmp-go').disabled = true; try { const r = await ask({ want }); if (mine !== run) return; res = r; bodies(); if (sel?.key?.[0] === 'c') sel = null; paint(); if (refit) fit(); lists(); } catch (e) { if (mine === run) toast(e.message, 'err'); } finally { if (mine === run) { busy = false; $('cmp-go').disabled = false; } } }
  function open(file = null) { if (!versions.about()) { toast('Open a CAD model first, then compare it with another version', 'err'); return; } shown = true; back.classList.remove('hidden'); requestAnimationFrame(draw); if (file) read({ file }); else { start(); $('cmp-file').focus(); } }
  function close() { run++; shown = false; busy = false; $('cmp-go').disabled = false; back.classList.add('hidden'); versions.stop(); versions.drop(); stopWorker(); drop(); got = null; res = null; picking = null; }
  async function go() { if (busy || !res) return; busy = true; $('cmp-go').disabled = true; const { was, name } = got; const { lost, chars, features } = res; const mine = run; try { await look(); if (mine !== run) return; const result = await ask({ finish: true }); if (mine !== run) return; const path = versions.use(result); close(); await use(path, { was, name, stay: features.filter((f) => f.state !== 'missing').length, lost: want.dropMissing ? 0 : lost.length, check: chars.filter(CHAR).length }); } catch (e) { busy = false; $('cmp-go').disabled = false; toast(e.message, 'err'); } }
  function csv() {
    const q = (v) => { const t = String(v ?? ''); const safe = /^[=+@-]/.test(t) && !/^-?[\d.]+$/.test(t) ? `'${t}` : t; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; }; const rows = [['List', 'State', 'Name', 'What', 'CAD value before', 'CAD value now', 'Balloon'], ...res.changes.map((c) => ['CAD', KIND[c.kind], c.what, c.text, '', '', '']), ...res.features.filter((f) => f.state !== 'same').map((f) => ['Feature', WORK[f.state], f.name, f.text, '', '', '']), ...res.chars.filter(CHAR).map((c) => ['Characteristic', WORK[c.state], c.name, c.text, c.old ?? '', c.now ?? '', c.balloon || ''])];
    const url = URL.createObjectURL(new Blob([`\uFEFF${rows.map((r) => r.map(q).join(',')).join('\r\n')}`], { type: 'text/csv' })); Object.assign(document.createElement('a'), { href: url, download: `${got.name.replace(/\.[^.]+$/, '')}_changes.csv` }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  // ---------------------------------------------------------------- buttons
  const act = {
    try: (d) => read({ try: d.try }), jump: (d) => { close(); use(d.path, null); }, full: () => { full = true; lists(); }, part: (d) => mark('part', 'fixture', d), fixture: (d) => mark('fixture', 'part', d),
    pick: (d) => { const f = res.features.find((x) => x.id === d.id); picking = { id: f.id, name: f.name }; sel = { key: `f${f.id}`, old: f.old, new: [] }; paint(); lists(); hint(`Click the face in the new CAD${mode === 'side' ? ', on the right,' : ''} for ${f.name}. Press Esc to stop.`); }, unpick: (d) => { delete want.picked[d.id]; look(); },
  };
  function mark(to, from, d) { const id = Number(d.body); want[to] = [...new Set([...want[to], id])]; want[from] = want[from].filter((x) => x !== id); look(); }
  function rowClick(key) { const id = key.slice(1); if (key[0] === 'c') choose(res.changes[Number(id)], key); else if (key[0] === 'f') choose(res.features.find((x) => x.id === id), key); else if (key[0] === 'k') { const c = res.chars.find((x) => x.id === id); const l = res.features.filter((x) => c.features.includes(x.id)); choose({ old: l.flatMap((x) => x.old), new: l.flatMap((x) => x.new) }, key); } }
  back.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (b) { const d = b.dataset; if (d.act) act[d.act](d); else if (d.tab) { tab = d.tab; full = false; sel = null; paint(); lists(); } else if (d.mode) { mode = d.mode; lists(); } else if (d.fit) fit(); else if (b.id === 'cmp-fixture') { fixtureOn = !fixtureOn; paint(); lists(); fit(); } else if (['cmp-x', 'cmp-close'].includes(b.id)) close(); else if (b.id === 'cmp-cancel') { run++; versions.stop(); versions.drop(); stopWorker(); start(); } else if (b.id === 'cmp-go') go(); else if (b.id === 'cmp-csv') csv(); return; }
    if (e.target.closest('input, label, select')) return; const row = e.target.closest('[data-key]'); if (row && !picking) rowClick(row.dataset.key);
  });
  back.addEventListener('change', (e) => { const el = e.target; if (el.id === 'cmp-file') { const [file] = el.files; if (file) read({ file }); } else if (el.id === 'cmp-place') { want.place = Number(el.value); want.picked = {}; sel = null; look(true); } else if (el.dataset.nominal) { want.nominals = el.checked ? [...want.nominals, el.dataset.nominal] : want.nominals.filter((x) => x !== el.dataset.nominal); } else if (el.name === 'cmp-lost') want.dropMissing = el.value === 'drop'; else if (el.id === 'cmp-zero') { want.keepZero = el.checked; look(); } });
  back.addEventListener('dragover', (e) => { e.preventDefault(); $('cmp-drop')?.classList.add('dragover'); }); back.addEventListener('dragleave', () => $('cmp-drop')?.classList.remove('dragover')); back.addEventListener('drop', (e) => { e.preventDefault(); $('cmp-drop')?.classList.remove('dragover'); const [file] = e.dataTransfer.files; if (file && !$('cmp-start').classList.contains('hidden')) read({ file }); });
  document.addEventListener('keydown', (e) => { if (!shown) return; if (e.key === 'Escape') { if (picking) { picking = null; hint(''); } else close(); } else if (e.key === 'Enter' && e.target.dataset?.key) rowClick(e.target.dataset.key); });
  return { open, close };
}
