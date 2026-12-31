// Shows the PMI callouts on the 3D model: drawing, selecting, moving, leader lines and PMI views.
import * as THREE from 'three';
import { LineMaterial } from '../vendor/LineMaterial.js';
import { LineSegments2 } from '../vendor/LineSegments2.js';
import { LineSegmentsGeometry } from '../vendor/LineSegmentsGeometry.js';
import { allViews, buildCallouts, pmiViews, to2d, to3d } from './pmi-layout.js';

const COLOR = 0x38bdf8;
const PICKED = 0xfbbf24;
const SLANT = 0.3; // below this a callout is seen too much from the side to be read
const emptyPmi = () => ({ items: {}, views: [], size: 1 });

// Reads face corners, triangles and normals from the displayed mesh.
function meshGeometry(state) {
  const g = state.meshObj.geometry;
  const pos = g.getAttribute('position').array;
  const idx = g.getIndex()?.array;
  const box = g.boundingBox;
  const tri = new Map((state.triRanges || []).map((r) => [r.fid, r]));
  const at = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  const nor = g.getAttribute('normal')?.array;
  const cache = new Map();
  const open = new Map();
  const verts = (id) => {
    if (!cache.has(id)) {
      const all = (state.faceVertexRanges.get(id) || []).flatMap(([s, n]) => Array.from({ length: n }, (_, k) => at(s + k)));
      cache.set(id, all);
    }
    return cache.get(id);
  };
  return {
    min: box.min.toArray(), max: box.max.toArray(), diag: box.min.distanceTo(box.max) || 1, verts,
    tris(id) {
      const r = tri.get(id);
      const out = [];
      if (r && idx) for (let t = r.startTri; t < Math.min(r.endTri, r.startTri + 4000); t++) out.push([at(idx[t * 3]), at(idx[t * 3 + 1]), at(idx[t * 3 + 2])]);
      return out;
    },
    // Whether a hole or shaft ends towards n on a face that looks that way, so that its end can be seen from there.
    opens(id, n) {
      const key = `${id}:${n}`;
      if (open.has(key) || !nor) return open.get(key) ?? true;
      const along = (p) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
      const own = verts(id);
      const top = own.reduce((m, p) => (!m || along(p) > along(m) ? p : m), null);
      let yes = false;
      const eps = box.min.distanceTo(box.max) * 1e-6;
      for (let i = 0; top && i < pos.length && !yes; i += 3) {
        yes = Math.abs(pos[i] - top[0]) < eps && Math.abs(pos[i + 1] - top[1]) < eps && Math.abs(pos[i + 2] - top[2]) < eps && nor[i] * n[0] + nor[i + 1] * n[1] + nor[i + 2] * n[2] > 0.7;
      }
      open.set(key, yes);
      return yes;
    },
    normal(id) {
      const f = state.pmiFaces[id];
      return f && f.type === 'plane' ? [f.ax, f.ay, f.az] : null;
    },
  };
}

function toSegment(p, a, b) {
  const d = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1] || 1)));
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]);
}

export function createPmiView({ state, scene, camera, controls, dom, $, hitAt, fetchFaces, save, toast, onSelect, flyTo, busy }) {
  let pmi = emptyPmi();
  let geom = null;
  let geomFor = null;
  let callouts = [];
  let views = [];
  let active = 'all'; // 'all', 'sel' (only what is selected, set by selecting) or a view id
  let want = []; // keys that were selected, also when their callout is not there yet
  let chosen = new Set(); // the selected callouts
  let picked = null; // the callout that can be edited, when one is selected
  let mode = null; // 'place' or 'add' while waiting for a click on a face
  let drag = null;
  let extra = {}; // characteristics without a balloon number
  let dims = {}; // what each dimension is measured between, by callout key
  const pick = (keys) => {
    want = keys;
    chosen = new Set(keys.filter((k) => callouts.some((c) => c.key === k)));
    picked = chosen.size === 1 ? [...chosen][0] : null;
  };
  // Selecting shows only what is selected. Clearing the selection brings back what was shown before.
  let before = 'all';
  const select = (keys) => {
    pick(keys);
    if (keys.length && active !== 'sel') { before = active; active = 'sel'; }
    settle();
  };
  const settle = () => {
    const known = (id) => id === 'all' || views.some((v) => v.id === id);
    if (active === 'sel' ? !want.length : !known(active)) active = known(before) && active === 'sel' ? before : 'all';
  };
  const visible = (c) => {
    if (c.hidden) return false;
    if (chosen.has(c.key) || active === 'all') return true; // what is selected shows in every view
    return active !== 'sel' && views.find((v) => v.id === active).items.includes(c.key);
  };
  const linkOf = (key) => ({ d: state.datums, b: state.links, c: extra })[key[0]][key.slice(1)];
  const group = new THREE.Group();
  scene.add(group);

  let quiet = false; // hidden for a moment, while a measuring path is edited
  function clearGroup() {
    for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); o.material.dispose(); }
  }

  // The lettering is turned over when it is looked at from behind, so it always reads the right way.
  const eye = new THREE.Vector3();
  const facing = (c) => {
    const d = eye.copy(camera.position).sub(camera.isOrthographicCamera ? controls.target : eye2.set(...to3d(c.frame, c.depth, c.text.at))).normalize();
    return d.x * c.frame.n[0] + d.y * c.frame.n[1] + d.z * c.frame.n[2];
  };
  const eye2 = new THREE.Vector3();
  let turned = '';
  const sides = () => callouts.map((c) => { const k = facing(c); return Math.abs(k) < 0.09 ? 'e' : `${k < 0 ? 'b' : 'f'}${Math.abs(k) < SLANT ? 's' : ''}`; }).join('');
  controls.addEventListener('change', () => { if (!callouts.length || sides() === turned) return; draw(); if (active === 'sel') renderBar(); });

  function draw() {
    clearGroup();
    turned = sides();
    const on = $('chk-pmi').checked && !quiet;
    const shown = on ? callouts.filter((c) => visible(c) && (chosen.has(c.key) || Math.abs(facing(c)) >= 0.09)) : []; // seen edge on it is only a line
    for (const isPicked of [false, true]) {
      const list = shown.filter((c) => chosen.has(c.key) === isPicked);
      if (!list.length) continue;
      const seg = [];
      const tri = [];
      const plates = [];
      for (const c of list) {
        const [x0, y0, x1, y1] = c.box;
        for (const p of [[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]]) plates.push(...to3d(c.frame, c.depth, p));
        const back = facing(c) < 0;
        c.lines.forEach((l, k) => {
          const pts = back && k < c.text.count ? l.map(([a, b]) => [2 * c.text.at[0] - a, b]) : l;
          for (let i = 1; i < pts.length; i++) seg.push(...to3d(c.frame, c.depth, pts[i - 1]), ...to3d(c.frame, c.depth, pts[i]));
        });
        // The leader belongs to the first line of a block. A line shown without it borrows the leader.
        const lead = c.head !== c.key && !shown.some((x) => x.key === c.head) && callouts.find((x) => x.key === c.head);
        for (const l of lead ? lead.lines.slice(lead.text.count) : []) {
          const side = Math.sign(l[0][0] - lead.text.at[0]);
          const dx = side * ((c.box[2] - c.box[0]) - (lead.box[2] - lead.box[0])) / 2 + c.text.at[0] - lead.text.at[0];
          const pts = l.map((q) => (Math.abs(q[1] - lead.text.at[1]) < 1e-6 ? [q[0] + dx, c.text.at[1]] : q)); // it starts at this line instead
          for (let i = 1; i < pts.length; i++) seg.push(...to3d(c.frame, c.depth, pts[i - 1]), ...to3d(c.frame, c.depth, pts[i]));
        }
        for (const t of lead ? lead.tris : []) for (const p of t) tri.push(...to3d(c.frame, c.depth, p));
        for (const t of c.tris) for (const p of t) tri.push(...to3d(c.frame, c.depth, p));
      }
      const color = isPicked ? PICKED : COLOR;
      // A dark plate behind the lettering keeps it readable on light parts.
      const plate = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(plates, 3)),
        new THREE.MeshBasicMaterial({ color: 0x0d1117, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      plate.renderOrder = 4;
      plate.frustumCulled = false;
      group.add(plate);
      const lg = new LineSegmentsGeometry().setPositions(seg);
      const tg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(tri, 3));
      // Hidden where the part is in front. Only the selected callout shows faintly through it.
      for (const hiddenPass of isPicked ? [true, false] : [false]) {
        const opt = { color, transparent: true, opacity: hiddenPass ? 0.28 : 1, depthTest: !hiddenPass, depthWrite: false, toneMapped: false };
        const line = new LineSegments2(hiddenPass ? lg.clone() : lg, new LineMaterial({ ...opt, linewidth: isPicked ? 2 : 1.5 }));
        const fill = new THREE.Mesh(hiddenPass ? tg.clone() : tg, new THREE.MeshBasicMaterial({ ...opt, side: THREE.DoubleSide }));
        line.renderOrder = fill.renderOrder = hiddenPass ? 5 : 6;
        line.frustumCulled = fill.frustumCulled = false;
        group.add(line, fill);
      }
    }
  }

  function renderBar() {
    const bar = $('pmi-views');
    bar.replaceChildren();
    const button = (id, label, title) => {
      const b = document.createElement('button');
      b.className = `btn btn-xs${active === id ? ' active' : ''}`;
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', () => show(id));
      bar.append(b);
    };
    button('all', `All ${callouts.filter((c) => !c.hidden).length}`, 'Show all PMI again');
    if (want.length) button('sel', chosen.size > 1 ? `Selected ${chosen.size}` : 'Selected', 'Show only the PMI of the selected balloon or characteristic');
    for (const v of views) button(v.id, `${v.name} ${v.items.length}`, `Turn to this view and show its ${v.items.length} callout(s)`);
    if (active === 'sel') {
      const now = callouts.filter((c) => chosen.has(c.key));
      const note = !now.length ? 'No PMI for this one yet' : now.every((c) => c.hidden) ? 'Its PMI is hidden' : '';
      if (note) { const s = document.createElement('span'); s.className = 'muted-xs'; s.textContent = note; bar.append(s); }
      // Seen from the side a callout cannot be read, so offer the view it was made for.
      const flat = now.length === 1 && !note && Math.abs(facing(now[0])) < SLANT && allViews(pmi).find((v) => v.id === now[0].view);
      if (flat) {
        const b = document.createElement('button');
        b.className = 'btn btn-xs';
        b.textContent = `Turn to ${flat.name}`;
        b.title = 'This PMI is seen from the side. Turn the part so that it can be read';
        b.addEventListener('click', () => flyTo(views.find((v) => v.id === flat.id) || flat));
        bar.append(b);
      }
    }
    $('pmi-bar').classList.toggle('hidden', !state.meshObj);
    $('btn-pmi-del-view').classList.toggle('hidden', !(pmi.views || []).some((v) => v.id === active));
    const hidden = callouts.filter((c) => c.hidden).length;
    $('btn-pmi-unhide').classList.toggle('hidden', !hidden);
    $('btn-pmi-unhide').textContent = `Show ${hidden} hidden`;

    const c = callouts.find((x) => x.key === picked);
    $('pmi-edit').classList.toggle('hidden', !c || c.hidden || !$('chk-pmi').checked);
    if (!c) return;
    $('pmi-edit-name').textContent = c.name;
    const sel = $('sel-pmi-view');
    sel.replaceChildren(...allViews(pmi).map((v) => new Option(v.name, v.id, false, v.id === c.view)));
    $('pmi-hint').textContent = mode ? 'Click a face in the 3D view' : c.dim ? 'Drag it to slide the dimension line' : 'Drag the callout to move it';
    for (const id of ['btn-pmi-place', 'btn-pmi-add']) $(id).classList.toggle('hidden', Boolean(c.dim)); // a dimension has no leader
    $('btn-pmi-place').classList.toggle('active', mode === 'place');
    $('btn-pmi-add').classList.toggle('active', mode === 'add');
  }

  function layout() {
    if (!geom) { callouts = []; views = []; } else {
      callouts = buildCallouts({ links: state.links, extra, dims, datums: state.datums, faces: state.pmiFaces, geom, pmi });
      views = pmiViews(callouts, pmi, geom);
    }
    pick(want);
    settle();
  }
  function redraw() { layout(); draw(); renderBar(); }

  // Call after links, datums or the model change.
  async function refresh(saved) {
    if (saved) pmi = { ...emptyPmi(), ...structuredClone(saved) };
    const ids = new Set([...Object.values(state.links), ...Object.values(extra), ...Object.values(state.datums)].flatMap((l) => [...(l.faces || []), ...(l.faces2 || [])]));
    const mesh = state.meshObj;
    if (!mesh) { geom = null; geomFor = null; state.pmiFaces = {}; redraw(); return; }
    if (geomFor !== mesh) { state.pmiFaces = {}; geom = null; want = []; }
    const missing = [...ids].filter((i) => !state.pmiFaces[i]);
    const got = missing.length ? await fetchFaces(missing) : {};
    if (state.meshObj !== mesh) return; // another model was opened meanwhile
    Object.assign(state.pmiFaces, got);
    if (geomFor !== mesh) { geom = meshGeometry(state); geomFor = mesh; }
    redraw();
  }

  function show(id) {
    active = id;
    const v = views.find((x) => x.id === id);
    if (v) flyTo(v);
    draw();
    renderBar();
  }

  const item = (key) => (pmi.items[key] ||= {});
  function commit() { redraw(); save(pmi); }

  function pointOnPlane(e, frame, depth) {
    const r = dom.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const p = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(...frame.n), -depth), new THREE.Vector3());
    return p && { uv: to2d(frame, p.toArray()), dist: p.distanceTo(camera.position) };
  }

  function calloutAt(e) {
    if (!$('chk-pmi').checked || quiet || busy()) return null;
    let best = null;
    for (const c of callouts) {
      if (!visible(c)) continue;
      const hit = pointOnPlane(e, c.frame, c.depth);
      if (!hit) continue;
      const [x, y] = hit.uv;
      const onLine = () => c.dim && c.lines.slice(c.text.count).some((l) => l.some((q, i) => i && toSegment(hit.uv, l[i - 1], q) < c.grab)); // a dimension can also be taken by its lines
      if ((x < c.box[0] || x > c.box[2] || y < c.box[1] || y > c.box[3]) && !onLine()) continue;
      if (!best || hit.dist < best.dist) best = { c, uv: hit.uv, dist: hit.dist };
    }
    return best;
  }

  // These run before the camera controls and the face picking. Handled events stop here.
  dom.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (mode) { drag = { wait: [e.clientX, e.clientY] }; return; }
    const hit = calloutAt(e);
    if (!hit) return;
    e.stopImmediatePropagation();
    dom.setPointerCapture(e.pointerId);
    controls.enabled = false;
    drag = { key: hit.c.key, head: hit.c.head, view: hit.c.view, frame: hit.c.frame, depth: hit.c.depth, from: hit.uv, at: hit.c.headAt, moved: false, start: [e.clientX, e.clientY] };
  }, true);

  dom.addEventListener('pointermove', (e) => {
    if (drag?.key) {
      e.stopImmediatePropagation();
      if (!drag.moved && Math.hypot(e.clientX - drag.start[0], e.clientY - drag.start[1]) < 4) return;
      const p = pointOnPlane(e, drag.frame, drag.depth);
      if (!p) return;
      drag.moved = true;
      if (picked !== drag.key) pick([drag.key]);
      item(drag.head).view ||= drag.view; // the position belongs to this view
      item(drag.head).text = [drag.at[0] + p.uv[0] - drag.from[0], drag.at[1] + p.uv[1] - drag.from[1]];
      layout();
      draw();
    } else if (!e.buttons && !busy()) dom.style.cursor = mode ? 'crosshair' : calloutAt(e) ? 'move' : '';
  }, true);

  const release = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.wait) {
      if (e.type === 'pointercancel' || Math.hypot(e.clientX - d.wait[0], e.clientY - d.wait[1]) > 4) return; // the view was turned
      const hit = hitAt(e.clientX, e.clientY);
      state.skipPick = true; // the camera controls still need this event, the face picking must not act on it
      if (!hit) return;
      const c = callouts.find((x) => x.key === picked);
      if (!c) { mode = null; return; }
      const link = linkOf(picked);
      if (![...(link.faces || []), ...(link.faces2 || [])].includes(hit.face)) { toast('That face is not linked to this callout. Click one of its faces.', 'err'); return; }
      const points = mode === 'add' ? [...c.leaders] : [];
      item(c.head).leaders = [...points, hit.point];
      item(c.head).view ||= c.view;
      item(c.head).text ||= c.headAt;
      mode = null;
      commit();
      return;
    }
    e.stopImmediatePropagation();
    controls.enabled = true;
    if (d.moved) commit();
    else {
      select([d.key]);
      draw();
      renderBar();
      onSelect(d.key);
    }
  };
  dom.addEventListener('pointerup', release, true);
  dom.addEventListener('pointercancel', release, true);

  const setMode = (m) => { mode = mode === m ? null : m; renderBar(); };
  $('btn-pmi-place').addEventListener('click', () => setMode('place'));
  $('btn-pmi-add').addEventListener('click', () => setMode('add'));
  $('btn-pmi-reset').addEventListener('click', () => { delete pmi.items[callouts.find((c) => c.key === picked)?.head]; delete pmi.items[picked]; mode = null; commit(); });
  $('btn-pmi-hide').addEventListener('click', () => { item(picked).hidden = true; select([]); commit(); });
  $('btn-pmi-unhide').addEventListener('click', () => { Object.values(pmi.items).forEach((i) => delete i.hidden); commit(); });
  $('sel-pmi-view').addEventListener('change', (e) => {
    const it = item(picked);
    it.view = e.target.value;
    delete it.text; // positions belong to the old view's plane
    if (active === 'sel') { commit(); const v = views.find((x) => x.id === it.view); if (v) flyTo(v); return; }
    active = it.view;
    commit();
    show(it.view);
  });
  $('chk-pmi').addEventListener('change', () => { mode = null; draw(); renderBar(); });
  const scale = (k) => { pmi.size = Math.min(4, Math.max(0.3, (pmi.size || 1) * k)); commit(); };
  $('btn-pmi-smaller').addEventListener('click', () => scale(1 / 1.2));
  $('btn-pmi-larger').addEventListener('click', () => scale(1.2));

  $('btn-pmi-save-view').addEventListener('click', () => {
    if (!geom) return;
    $('pmi-view-form').classList.remove('hidden');
    $('inp-pmi-view').value = `View ${pmi.views.length + 1}`;
    $('inp-pmi-view').select();
  });
  $('pmi-view-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('inp-pmi-view').value.trim().slice(0, 40);
    if (!name) return;
    const round = (v) => v.toArray().map((x) => Number(x.toFixed(9)));
    const n = camera.position.clone().sub(controls.target).normalize();
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    up.addScaledVector(n, -up.dot(n)).normalize();
    const now = views.find((v) => v.id === active);
    const id = `v${Date.now().toString(36)}`;
    pmi.views.push({ id, name, n: round(n), up: round(up), items: (now ? now.items : callouts.filter((c) => !c.hidden && (active !== 'sel' || !chosen.size || chosen.has(c.key))).map((c) => c.key)) });
    $('pmi-view-form').classList.add('hidden');
    active = id;
    commit();
  });
  $('btn-pmi-view-cancel').addEventListener('click', () => $('pmi-view-form').classList.add('hidden'));
  $('btn-pmi-del-view').addEventListener('click', () => {
    pmi.views = pmi.views.filter((v) => v.id !== active);
    for (const it of Object.values(pmi.items)) if (it.view === active) { delete it.view; delete it.text; }
    active = 'all';
    commit();
  });

  return {
    refresh,
    setQuiet(on) { quiet = on; draw(); },
    // 'Selected' stays on when the part is turned to another side.
    showView(id) { if (active === 'sel') { const v = views.find((x) => x.id === id); before = v ? id : 'all'; if (v) flyTo(v); return; } if (views.some((v) => v.id === id)) show(id); else { active = 'all'; draw(); renderBar(); } },
    setExtra(links, measured = {}) { if (JSON.stringify([links, measured]) === JSON.stringify([extra, dims])) return null; extra = links; dims = measured; return refresh(); },
    select(...keys) { select(keys); mode = null; draw(); renderBar(); },
    // What the AP242 export needs, as plain data.
    exportData: () => ({ callouts: callouts.filter((c) => !c.hidden), views, extra, dims }),
    debug: () => ({ callouts, views, pmi }),
  };
}
