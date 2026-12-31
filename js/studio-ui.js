// Features, Characteristics and Program panels, in the order the user likes: pick or construct features,
// draw measuring paths on them, build characteristics, give them balloon numbers, write the CMM program.
// Shared by the browser version and the laptop version, so it only uses what app.js passes in.
import * as THREE from 'three';
import { LineMaterial } from '../vendor/LineMaterial.js';
import { LineSegments2 } from '../vendor/LineSegments2.js';
import { LineSegmentsGeometry } from '../vendor/LineSegmentsGeometry.js';
import { CollisionGrid, DEFAULTS, assignNames, buildPlan, featureShape, groupOf, importOld, measuredGeometry, splitFeatures, toCsv, toDmis } from './measure-plan.js';
import { KINDS, recognize } from './recognize.js';
import { DATUM_LETTERS, datumLabel, joinTolerance, parseToleranceStrict, splitTolerance, toFloat } from './project-core.js';
import { FORMULA_WORDS } from './formula.js';
import { createSystems } from './system-ui.js';
import { sectionChain, spreadOn } from './section.js';
import { createShowBar } from './show-bar.js';
import { faceFinder, isStraight, pathsFrom, placeOnCad, pointFit, readZmp } from './zeiss-points.js';
import { RECIPES } from './recipes.js';
import { createStrategy, pathTitle } from './strategy-ui.js';
import { PATHS, isClosed, onPatch, pathCount, pathKinds, pathLine, pathPoints } from './strategy.js';
import { ask, askText, closeMenu, showMenu } from './context-menu.js';
import { CHARS, OPS, ORDERED, addFeature, cadValue, charLabel, calloutKey, charName, checkCharacteristic, construct, dependents, featureById, freeName, newCharacteristic, newId, newProject, perp, possibleConstructions, removal, resolveProject, rootFaces, toLink, toFrame, systemFrame, tryFrame, tryGeometry, typeName, cross, add, sub, dot, len } from './project-model.js';

const MESH_TOL = { draft: 1, medium: 0.3, high: 0.1 };
const NEW = { // types of a new feature, and what to click for them
  auto: ['Automatic', 'Click one or more faces. The app sees what they are.'], plane: ['Plane', 'Click a flat face. Add more faces that lie in the same plane.'], cylinder: ['Cylinder', 'Click a hole or a shaft.'], cone: ['Cone', 'Click a cone or a countersink.'],
  sphere: ['Sphere', 'Click a ball face.'], slot: ['Slot', 'Click the two round ends and the two flat sides.'], surface: ['Surface', 'Click one or more faces of any shape.'],
  circle: ['Circle', 'Click a cylinder or cone at the height you want.'], line: ['Line', 'Click two points on a flat face.'], point: ['Point', 'Click any surface.'],
  curve: ['Curve through points', 'Click points along the curve.'], section: ['Section curve', 'Click the CAD where a flat cut should run. You can turn and move the cut afterwards.'],
};
const SPOTS = ['circle', 'line', 'point', 'curve', 'section']; // these go where you click, the others are whole faces
const SETTINGS = [['tipDia', 'Tip Ø'], ['shaftDia', 'Shaft Ø'], ['stylusLength', 'Stylus length'], ['approach', 'Approach'], ['clearance', 'Clearance'],
  ['planePoints', 'Suggested points: plane'], ['circlePoints', 'Points on a circle'], ['levels', 'Suggested circles: cylinder']];
const ICON = { circle: '○', cylinder: '⌭', cone: '△', plane: '▱', sphere: '●', line: '╱', point: '•', curve: '∿', section: '⌇', surface: '◠', slot: '⬭', ellipse: '⬯', hole: '⌭', boss: '⌭', arc: '◜' };
const LONG = 200; // rows shown at once in a list
const MODS = { '': 'None', M: 'Ⓜ Maximum material', L: 'Ⓛ Least material', F: 'Ⓕ Free state', T: 'Ⓣ Tangent plane' };
const CUSTOM = '*'; // the choice that asks for a datum label of your own
const COLOR = { sel: 0xfacc15, path: 0x22d3ee, built: 0xc084fc, ghost: 0xf472b6 };

export function initMeasureUi({ state, scene, camera, renderer, apiJson, toast, zoomToFaces, repaintAllFaces, quality, applyProject, switchTab, remember = false, onChange = () => {}, showOnDrawing = null, showCallout = null, onQuiet = null, onSelectChars = null }) { // onQuiet: hide other things on the model while a path is being edited
  // remember: keep the project in this browser between visits, with save and load buttons in the Program tab. Otherwise the app saves it through saveData and loadData.
  const panel = Object.fromEntries(['features', 'chars', 'program'].map((k) => [k, document.getElementById(`tab-${k}`)]));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  let project = null; let projectId = null; let opening = null;
  let sel = [];                      // chosen feature ids, in the order they were clicked
  let picks = [];                    // clicked faces that are not a feature yet
  let tool = null;                   // { kind, fid } fid is set when it draws an extra path on a feature
  let pts = [];                      // points clicked for the tool
  let csel = [];                     // characteristics chosen together with Ctrl or Shift
  let edit = null;                   // the feature whose settings are open in the list
  let making = null;                 // the Construct page of the New feature box: { was: features that were selected }
  let cur = null; let slot = 1;      // the open characteristic, and which of its features a click fills
  let balloon = null; let prefill = null; // a clicked balloon that has no characteristic yet
  let plan = null; let busy = false; let query = '';
  let found = null; let finding = false; let limit = LONG; // result of the automatic search
  const shapes = new Map(); let meshOf = null; let meshData = null;

  const activeTab = () => Object.keys(panel).find((k) => panel[k].classList.contains('active')) || null;
  const fileId = () => `${state.model.name}:${state.model.n_faces}`;
  const modelId = () => (state.model && state.meshObj ? state.model.uid || fileId() : null);
  let pending; // project data waiting for the next refresh
  const options = () => ({ ...DEFAULTS, ...project.options });
  function mesh() {
    const g = state.meshObj.geometry; if (meshOf === g && meshData) return meshData; meshOf = g;
    return meshData = { pos: g.getAttribute('position').array, idx: g.index.array, ranges: new Map(state.triRanges.map((r) => [r.fid, [r.startTri, r.endTri]])) };
  }
  const info = Object.create(null); // face id -> description from the CAD engine
  async function loadFaces(ids, progress) {
    let want = [...new Set(ids.map(Number))].filter((f) => !info[f]);
    for (const f of want) if (state.faceInfoCache.has(f)) info[f] = state.faceInfoCache.get(f);
    want = want.filter((f) => !info[f]);
    if (want.length > 40) { // many at once where the server can, one by one where it cannot
      try {
        for (let i = 0; i < want.length; i += 2000) {
          const { faces } = await post('/api/model/faces', { ids: want.slice(i, i + 2000) });
          for (const [f, x] of Object.entries(faces)) { state.faceInfoCache.set(Number(f), x); info[f] = x; } await progress?.(Math.min(1, (i + 2000) / want.length));
        }
      } catch { /* an older server */ }
      want = want.filter((f) => !info[f]);
    }
    for (let i = 0; i < want.length; i += 8) {
      await Promise.all(want.slice(i, i + 8).map(async (f) => {
        if (!state.faceInfoCache.has(f)) state.faceInfoCache.set(f, await apiJson(`/api/model/face/${f}`));
        info[f] = state.faceInfoCache.get(f);
      }));
      if (progress && i % 400 === 0) await progress(i / want.length);
    }
  }
  const geo = (id) => tryGeometry(project, id).geometry;
  const groupFor = (f) => groupOf(f, info);
  function shapeOf(group) {
    const k = `${group.type}:${group.faces}`;
    if (!shapes.has(k)) shapes.set(k, featureShape(mesh(), group));
    return shapes.get(k);
  }
  const pathsOf = (id) => project.paths.filter((p) => p.featureId === id);

  // ---------------------------------------------------------------- open, save, and keep the balloon links in step
  function save() {
    if (!remember) return;
    try { localStorage.setItem(`cad-pmi-project:${fileId()}`, JSON.stringify(project)); } catch { toast('This browser could not save the project. Save it to a file to keep it.', 'err'); }
  }
  async function open() {
    const id = modelId(); if (!id || !state.triRanges) return false;
    if (projectId !== id || pending !== undefined) {
      const same = projectId === id; // an undo or a loaded project on the open model keeps the view as it is
      projectId = id; project = newProject(); picks = []; plan = null; balloon = null; found = null; finding = false; zeissOpen = false; stop(); closeMenu();
      if (!same) { zeiss = null; zeissBack = false; strategy.reset(); systems.reset(); sel = []; csel = []; cur = null; edit = null; making = null; limit = LONG; shapes.clear(); Object.keys(info).forEach((k) => delete info[k]); }
      const given = pending; pending = undefined;
      try { const old = given !== undefined ? given : remember ? JSON.parse(localStorage.getItem(`cad-pmi-project:${fileId()}`) || 'null') : null; if (old?.version === 1) project = { ...newProject(), ...structuredClone(old) }; } catch { /* start clean */ }
    }
    const L = Object.values(state.links); const mine = project;
    await loadFaces([...project.features.flatMap((f) => f.faces || []), ...L.flatMap((x) => [...(x.faces || []), ...(x.faces2 || [])]), ...Object.values(state.datums).flatMap((d) => d.faces || [])]);
    if (mine !== project || id !== modelId()) return false;
    const first = !project.features.length;
    if (importOld(project, minus(state.links), minus(state.datums), mesh(), info) && first && remember) importOldPaths();
    save(); return true;
  }
  function importOldPaths() {
    let old = {}; try { old = JSON.parse(localStorage.getItem(`cad-pmi-paths:${fileId()}`) || '{}').paths || {}; } catch { return; }
    for (const [base, list] of Object.entries(old)) {
      const f = project.features.find((x) => !x.op && !x.at && `${x.type}:${x.faces.join(',')}` === base);
      if (f) for (const p of list) project.paths.push({ ...p, id: newId(project, 'P'), name: '', featureId: f.id });
    }
  }
  let queue = Promise.resolve();
  const send = (job) => { queue = queue.then(job).catch((e) => toast(e.message, 'err')); return queue; };
  const post = (url, body) => apiJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const gone = new Set(); // deleted here, but the answer has not come back yet
  const minus = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !gone.has(k)));
  function syncLink(c, oldBalloon = null) { // the balloon link is what the drawing, the PMI views and the CAD export read
    if (oldBalloon && oldBalloon !== c?.balloon) {
      const heir = project.characteristics.find((x) => x.balloon === oldBalloon); // another one with the same number takes over the link
      if (heir && toLink(project, heir).faces.length) syncLink(heir); else remove(String(oldBalloon), `/api/project/link/${oldBalloon}`, state.links);
    }
    if (!c?.balloon || calloutKey(project.characteristics, c)[0] !== 'b') return;
    const L = toLink(project, c); if (!L.faces.length) return;
    send(async () => applyProject(await post('/api/project/link', L)));
  }
  function remove(key, url, from) {
    if (!from[key]) return; gone.add(key);
    send(async () => { try { const p = await apiJson(url, { method: 'DELETE' }); gone.delete(key); applyProject(p); } finally { gone.delete(key); } });
  }
  function setDatum(letter, id) {
    if (id) { project.datums[letter] = { featureId: id }; gone.delete(letter); } else delete project.datums[letter];
    const faces = id ? rootFaces(project, id) : [];
    if (faces.length) send(async () => applyProject(await post('/api/project/datum', { letter, faces })));
    else remove(letter, `/api/project/datum/${encodeURIComponent(letter)}`, state.datums);
  }
  const datumOn = (id) => Object.keys(project.datums).find((l) => project.datums[l].featureId === id) || '';
  const otherOn = (l, id) => project.datums[l] && project.datums[l].featureId !== id && featureById(project, project.datums[l].featureId); // the feature that has this label now
  const datumLabels = (...more) => [...DATUM_LETTERS, ...[...new Set([...Object.keys(project.datums), ...more])].filter((l) => l && !DATUM_LETTERS.includes(l)).sort()];
  const askDatum = (value) => askText('Datum label', 'Letters, digits, spaces and . + - / can be used, up to 20 characters.', value, (t) => datumLabel(t) || { error: 'Use letters, digits, spaces and . + - / only, up to 20 characters. Start and end with a letter or a digit.' });
  // Gives a feature its datum label, or none. References follow a label that was changed, because the feature is still the same datum.
  function labelDatum(id, label) {
    const old = datumOn(id); if (old === label) { render(); return; } const other = label && otherOn(label, id); const free = label && !project.datums[label];
    if (old) setDatum(old, null); if (label) setDatum(label, id);
    const follow = old && free ? project.characteristics.filter((c) => c.gdt?.refs?.includes(old) && !c.gdt.refs.includes(label)) : [];
    follow.forEach((c) => { c.gdt.refs = c.gdt.refs.map((r) => (r === old ? label : r)); syncLink(c); });
    if (other) toast(`Datum ${label} moved here from ${other.name}`); else if (follow.length) toast(`Datum ${old} is now ${label}, also in ${many(follow.length, 'characteristic')}`, 'ok');
    changed();
  }
  async function customDatum(id) { const mine = project; render(); const l = await askDatum(datumOn(id)); if (l && mine === project && featureById(project, id)) labelDatum(id, l); }
  function setRef(c, i, label) { const r = [0, 1, 2].map((k) => c.gdt.refs[k] || ''); r[i] = label; c.gdt.refs = [...new Set(r.filter(Boolean))]; }
  async function customRef(c, i) { const mine = project; render(); const l = await askDatum(c.gdt.refs[i] || ''); if (l && mine === project && project.characteristics.includes(c) && c.gdt) { setRef(c, i, l); syncLink(c); changed(); } }
  const refOptions = (now) => { const all = datumLabels(now); const opt = (l) => `<option value="${esc(l)}" ${l === now ? 'selected' : ''}>${esc(l)}</option>`; const set = all.filter((l) => project.datums[l]);
    return `<option value="">None</option>${set.length ? `<optgroup label="Set on a feature">${set.map(opt).join('')}</optgroup>` : ''}<optgroup label="Not set yet">${all.filter((l) => !project.datums[l]).map(opt).join('')}</optgroup><option value="${CUSTOM}">Custom text...</option>`; };
  const changed = () => { plan = null; save(); onChange(); render(); };

  // ---------------------------------------------------------------- features
  const same = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  function makeFrom(group) { // one feature from a group of CAD faces, or the one that is already there
    const old = project.features.find((f) => !f.op && !f.at && same(f.faces, group.faces)); if (old) return old;
    const geometry = measuredGeometry(mesh(), group); if (!geometry) { toast('These faces have no usable shape', 'err'); return null; }
    return addFeature(project, { type: group.type, kind: group.type, faces: [...group.faces], geometry });
  }
  // The feature that is being made with the New feature button: { items: [features that are not in the list yet], error }
  function draft() {
    const t = tool.type; const items = []; const at = (type, hit, where) => { const g = splitFeatures([hit.fid], info)[0]; return { type, kind: type, faces: [...g.faces], at: where, geometry: measuredGeometry(mesh(), g, type, where) }; };
    try {
      if (SPOTS.includes(t)) {
        const [a, b] = pts; if (!a) return { items };
        if (t === 'circle') items.push(at('circle', a, { s: roundAt(a).s })); if (t === 'point') items.push(at('point', a, { p: a.p, n: a.n })); if (t === 'line' && b) items.push(at('line', a, { a: a.p, b: b.p, n: a.n }));
        if (t === 'curve' && b) items.push({ ...at('curve', a, { pts: pts.map(({ p, n }) => ({ p, n })) }), faces: [...new Set(pts.map((q) => q.fid))] });
        if (t === 'section') { const k = [0, 1, 2].reduce((m, i) => (Math.abs(dot(cutAxis(i), a.n)) < Math.abs(dot(cutAxis(m), a.n)) - 1e-6 ? i : m), 0); const dir = cutAxis(k); const x = cutCurve({ ax: 'XYZ'[k], dir, d: dot(a.p, dir), near: a.p, fid: a.fid, whole: false, count: 20 }); items.push({ type: 'curve', kind: 'curve', ...x, geometry: measuredGeometry(mesh(), null, 'curve', x.at) }); }
        return { items };
      }
      if (!picks.length) return { items }; const one = ['auto', 'slot'].includes(t) ? asSlot(picks) : null; if (t === 'slot' && !one) return { items, error: 'These faces do not make a slot yet' };
      const groups = one ? [one] : t === 'surface' ? [{ type: 'surface', faces: [...picks] }] : splitFeatures(picks, info); const other = groups.find((g) => !['auto', 'slot', g.type].includes(t)); if (other) return { items, error: `This is a ${typeName(other.type).toLowerCase()}, not a ${t}` };
      for (const g of groups) { const old = project.features.find((f) => !f.op && !f.at && same(f.faces, g.faces)); if (old) return { items: [], error: `${old.name} is already in your list` }; const geometry = one ? g.geometry : measuredGeometry(mesh(), g); if (!geometry) return { items: [], error: 'These faces have no usable shape' }; const type = one ? 'slot' : g.type; items.push({ type, kind: type, faces: [...g.faces], geometry }); }
    } catch (e) { return { items: [], error: e.message }; }
    return { items };
  }
  function startNew(type = 'auto') { const keep = activeTab() === 'features' && !SPOTS.includes(type) ? [...picks] : []; stop(); showFeatures(); systems.cancel(); found = null; const was = [...sel]; sel = []; edit = null; picks = keep; tool = { kind: 'new', type, name: '', was }; render(); panel.features.scrollTop = 0; }
  function createNew(again = false) {
    const { items, error } = draft(); if (!items.length) { toast(error || NEW[tool.type][1], 'err'); return; } const { type } = tool; const name = items.length === 1 ? tool.name : '';
    if (name && project.features.some((f) => f.name === name)) { toast('Another feature has that name', 'err'); return; }
    const made = items.map((x) => addFeature(project, name ? { ...x, name } : x));
    for (const f of made) { if (f.type === 'circle') addPath(f.id, { type: 'circle', s: f.at.s, start: 0, sweep: 360, count: options().circlePoints }); if (f.type === 'line') addPath(f.id, { type: 'curve', pts: [f.at.a, f.at.b], closed: false, count: 3 }); }
    stop(); sel = again ? [] : made.map((f) => f.id); edit = !again && made.length === 1 && made[0].at?.section ? made[0].id : null; if (again) tool = { kind: 'new', type, name: '' }; changed(); toast(made.length === 1 ? `${made[0].name} created` : `${made.length} features created`, 'ok');
  }
  // Another step needs a face that is not a feature yet: ask before making one.
  async function featureFor(hit) {
    const g = splitFeatures([hit.fid], info)[0]; const mine = project; const what = `${typeName(g.type).toLowerCase()}${g.dia ? ` Ø${fmt(g.dia)}` : ''}`;
    if (!(await ask(`Create a feature from this ${what}?`, [`This face is not in your feature list yet, and this step needs a feature. It would be added as ${freeName(project, g.type)}.`], 'Create and use it', 'Cancel', 'btn-primary')) || mine !== project) return null; return makeFrom(g);
  }
  // A curve where a flat cut meets the CAD. sec: { ax, dir, d, near, fid, whole, count }
  function cutCurve(sec) {
    const chain = sectionChain(mesh(), sec, sec.near, sec.whole ? null : sec.fid); if (!chain) throw new Error('The cut does not meet the CAD there'); const pts = spreadOn(chain, sec.count);
    return { faces: [...new Set(pts.map((q) => q.fid))], at: { pts: pts.map(({ p, n }) => ({ p, n })), closed: chain.closed, section: { ...sec, length: chain.length } } };
  }
  const cutAxis = (k) => tryFrame(project).frame?.['xyz'[k]] || [0, 1, 2].map((i) => (i === k ? 1 : 0));
  async function editSection(f, key, el) {
    const { length, ...sec } = f.at.section; const v = Number(el.value); const o = tryFrame(project).frame?.o || [0, 0, 0];
    if (key === 'ax') { sec.ax = el.value; sec.dir = cutAxis('XYZ'.indexOf(el.value)); sec.d = dot(sec.near, sec.dir); } else if (key === 'whole') sec.whole = el.value === 'all'; else if (el.value === '' || !Number.isFinite(v)) { render(); return; } else if (key === 'count') sec.count = Math.max(2, Math.min(1000, Math.round(v))); else { const d = v + dot(o, sec.dir); sec.near = add(sec.near, sec.dir, d - sec.d); sec.d = d; }
    try { let x; try { x = cutCurve(sec); } catch (e) { if (sec.whole) throw e; sec.whole = true; x = cutCurve(sec); toast('The cut does not cross that face, so it runs over the whole contour', 'ok'); } await loadFaces(x.faces); Object.assign(f, x, { geometry: measuredGeometry(mesh(), null, 'curve', x.at) }); resync(f.id); changed(); } catch (e) { toast(e.message, 'err'); render(); }
  }
  function saveFaces() { // the user corrected which CAD faces belong to a feature
    const f = featureById(project, tool.fid); const faces = [...tool.faces]; if (!faces.length) { toast('A feature needs at least one face', 'err'); return; }
    const g = asSlot(faces) || groupOf({ type: '', faces }, info); const geometry = g.geometry || (splitFeatures(faces, info).length > 1 && g.type !== 'surface' ? null : measuredGeometry(mesh(), g));
    if (!geometry || g.type !== f.type) { toast(`These faces do not make one ${typeName(f.type).toLowerCase()}`, 'err'); return; }
    const lost = pathsOf(f.id).length && !faces.some((x) => f.faces.includes(x)); f.faces = faces; f.geometry = geometry; delete f.missing; if (lost) project.paths = project.paths.filter((p) => p.featureId !== f.id);
    stop(); resync(f.id); for (const [l, d] of Object.entries(project.datums)) if (d.featureId === f.id) setDatum(l, f.id); changed();
  }
  // Picked faces that make exactly one slot.
  function asSlot(ids) {
    if (ids.length < 4 || ids.length > 40) return null; const m = mesh(); const some = { ...m, ranges: new Map(ids.filter((x) => m.ranges.has(x)).map((x) => [x, m.ranges.get(x)])) };
    const got = recognize(some, info).items; return got.length === 1 && got[0].kind === 'slot' ? got[0] : null;
  }

  // ---------------------------------------------------------------- automatic search
  const passes = (x) => (x.dia === undefined || ((found.min === '' || x.dia >= found.min - 1e-6) && (found.max === '' || x.dia <= found.max + 1e-6))) && (x.kind !== 'plane' || found.area === '' || x.area >= found.area - 1e-6);
  const shownFound = () => found.items.filter((x) => !x.exists && passes(x));
  async function findAll() {
    stop(); picks = []; sel = []; finding = true; render(); const mine = projectId;
    const say = (t) => { const e = document.getElementById('mp-finding'); if (e) e.textContent = t; return new Promise((ok) => { setTimeout(ok, 0); }); };
    try {
      await say('Reading the faces...'); await loadFaces([...mesh().ranges.keys()], (k) => say(`Reading the faces: ${Math.round(k * 100)}%`)); if (mine !== projectId) return;
      await say('Looking for holes, planes, slots and the rest...'); const m = mesh(); const part = state.fixture?.size ? { ...m, ranges: new Map([...m.ranges].filter(([x]) => !state.fixture.has(x))) } : m; const got = recognize(part, info); // a fixture is not measured
      const have = new Map(project.features.filter((f) => !f.op && !f.at).flatMap((f) => f.faces.map((x) => [x, f]))); const areas = got.items.filter((x) => x.kind === 'plane').map((x) => x.area).sort((a, b) => b - a);
      for (const x of got.items) { const f = have.get(x.round?.[0] ?? x.faces[0]); x.exists = f && f.type === x.type ? f.name : null; x.on = x.kind !== 'arc'; }
      found = { ...got, min: '', max: '', area: areas.length > 30 ? Number(areas[29].toPrecision(2)) : '', open: {}, last: null };
      if (!got.items.length) { toast('No holes, planes or other plain shapes were found', 'err'); found = null; }
    } catch (e) { toast(e.message, 'err'); } finally { finding = false; }
    render();
  }
  function addFound() {
    const base = { hole: 'Hole', boss: 'Boss', arc: 'Arc' }; const list = shownFound().filter((x) => x.on); const next = {}; const taken = new Set(project.features.map((f) => f.name)); let bad = 0; const made = new Map();
    for (const x of list) {
      const group = x.geometry ? null : splitFeatures(x.faces, info)[0]; const geometry = x.geometry || measuredGeometry(mesh(), group); if (!geometry) { bad++; continue; }
      const b = base[x.kind] || typeName(x.type); next[b] ||= 1; while (taken.has(`${b}_${next[b]}`)) next[b]++; const name = `${b}_${next[b]++}`; taken.add(name);
      made.set(x, addFeature(project, { type: x.type, kind: x.type, name, faces: [...x.faces], geometry }));
    }
    for (const p of found.patterns.filter((q) => q.circle && q.on)) { // the circle through the centres of a pattern
      const ids = p.items.map((x) => made.get(x)?.id || project.features.find((f) => !f.op && !f.at && f.faces.includes(x.faces[0]))?.id); if (ids.some((x) => !x)) continue;
      const h = p.items[0]; const face = project.features.find((f) => f.type === 'plane' && !f.op && Math.abs(dot(f.geometry.d, h.d)) > 0.99999 && [h.lo, h.hi].some((e) => Math.abs(dot(f.geometry.p, h.d) - e) < 0.02)); // the holes meet this face
      if (!face) { toast(`No hole circle for ${p.text}: add the flat face the holes start from as well`, 'err'); continue; }
      try { const c = construct(project, { op: 'fitcircle', from: ids.map((x) => construct(project, { op: 'intersect', from: [x, face.id], params: { which: '1' } }).id) }); c.name = freeName(project, 'circle', 'Hole_circle'); } catch (e) { toast(e.message, 'err'); }
    }
    found = null; changed(); toast(`${made.size} features added${bad ? `, ${bad} had no usable shape` : ''}`, 'ok');
  }
  function foundHtml() {
    const all = shownFound(); const n = all.filter((x) => x.on).length; const have = found.items.filter((x) => x.exists).length;
    const row = (x) => `<div class="mp-row mp-found" ${found.last === x ? 'id="mp-last"' : ''}><label class="chk-inline mp-grow"><input type="checkbox" data-found="${found.items.indexOf(x)}" ${x.on ? 'checked' : ''} /><span>${x.kind === 'slot' ? `${fmt(x.geometry.length)} x ${fmt(x.geometry.width)}` : x.kind === 'cone' ? `Ø${fmt(x.dmin)} to Ø${fmt(x.dmax)}` : x.dia ? `Ø${fmt(x.dia)}` : `${fmt(x.area)} mm²`}${x.depth ? `, ${fmt(x.depth)} long` : ''}${x.kind === 'arc' ? `, ${Math.round(x.cover)}°` : ''}${x.note ? ` <span class="muted-xs">${esc(x.note)}</span>` : ''}</span></label>${button('zoomfound', 'Show', `data-i="${found.items.indexOf(x)}"`)}</div>`;
    return `<div class="label">Found on the model</div><div class="muted-xs">The ticked ones are highlighted. Click a face on the model to tick or untick it, then add them. You can still change or delete each one afterwards.</div>
      <div class="mp-fields three">${field('data-limit="min" min="0"', found.min, 'Smallest Ø')}${field('data-limit="max" min="0"', found.max, 'Largest Ø')}${field('data-limit="area" min="0"', found.area, 'Planes from mm²')}</div>
      ${Object.entries(KINDS).map(([k, t]) => { const l = all.filter((x) => x.kind === k); if (!l.length) return ''; const c = l.filter((x) => x.on).length; const last = found.last?.kind === k ? l.indexOf(found.last) : -1; const from = Math.max(0, Math.min(last - LONG / 2, l.length - LONG));
    return `<div class="mp-feature"><div class="mp-row"><input type="checkbox" data-foundkind="${k}" ${c === l.length ? 'checked' : ''} /><span class="mp-icon">${ICON[k]}</span><span class="mp-grow" data-act="openfound" data-kind="${k}"><b>${t}</b><span class="muted-xs">${c} of ${l.length} ticked</span></span>${button('openfound', found.open[k] ? 'Hide' : 'List', `data-kind="${k}"`)}</div>${found.open[k] ? l.slice(from, from + LONG).map(row).join('') + (l.length > LONG ? `<div class="muted-xs">${l.length - LONG} more. Use the limits above, or click them on the model.</div>` : '') : ''}</div>`; }).join('')}
      ${found.patterns.length ? `<div class="label mt-sm">Equal holes that belong together</div>${found.patterns.slice(0, LONG).map((p) => `<div class="mp-row"><span class="mp-grow">${esc(p.text)}</span>${p.circle ? `<label class="chk-inline"><input type="checkbox" data-pattern="${p.id}" ${p.on ? 'checked' : ''} /> Make the hole circle</label>` : ''}${button('onlypattern', 'Only these', `data-i="${p.id}"`)}</div>`).join('')}` : ''}
      ${have ? `<div class="muted-xs">${have} more are already in your list.</div>` : ''}${found.skipped ? `<div class="muted-xs">${found.skipped} face(s) have a free or unusual shape. Click them yourself to use them as surfaces.</div>` : ''}
      <div class="field-row mt-sm mp-sticky">${button('addfound', `Add ${n} feature${n === 1 ? '' : 's'}`, n ? '' : 'disabled', 'btn-primary')}${button('closefound', 'Cancel')}</div>`;
  }
  // ---------------------------------------------------------------- measured points from ZEISS CALYPSO
  let zeiss = null; let zeissOpen = false; // the file that was read last, and whether its list is on the screen
  let zGrid = null; let zGridOf = null;
  const Z_MOST = 60; const zWord = { circle: 'circle', ring: 'circle', helix: 'helix', polyline: 'polyline', points: 'single point' };
  function askZmp(then) { // the file window; then(true) when a file was read
    const i = Object.assign(document.createElement('input'), { type: 'file', accept: '.zmp' }); i.id = 'mp-zmp'; i.hidden = true; document.body.append(i);
    i.addEventListener('cancel', () => i.remove()); i.addEventListener('change', async () => { const f = i.files[0]; i.remove(); if (f && await readZeiss(f)) then?.(); }); i.click();
  }
  async function readZeiss(file) {
    const mine = projectId; const say = (t) => { zeissSay = t; const e = document.getElementById('mp-finding'); if (e) e.textContent = t; return new Promise((ok) => { setTimeout(ok, 0); }); };
    finding = 'zeiss'; render();
    try {
      await say('Reading the file...'); const { items, bad } = await readZmp(file, (k) => say(`Reading the points: ${Math.round(k * 100)}%`)); if (mine !== projectId) return false;
      zeiss = { name: file.name, all: items, bad, most: Z_MOST, tol: 1, frameId: 'auto' }; await placeZeiss(say); return mine === projectId && Boolean(zeiss);
    } catch (e) { if (mine === projectId) toast(e.message, 'err'); return false; } finally { finding = false; zeissSay = ''; render(); }
  }
  let zeissSay = '';
  async function placeZeiss(say) { // finds the CAD faces under the points, and what feature they make
    const z = zeiss; const mine = projectId; const m = mesh(); if (zGridOf !== m) { await say('Looking at the model...'); zGrid = new CollisionGrid(m.pos, m.idx); zGridOf = m; }
    const frames = [{ id: '', name: 'CAD system', frame: null }]; for (const x of project.systems || []) { try { frames.push({ id: x.id, name: x.name, frame: systemFrame(project, x) }); } catch { /* not complete */ } }
    const use = z.frameId === 'auto' ? frames : frames.filter((f) => f.id === z.frameId);
    const got = await placeOnCad(z.all, use.length ? use : frames, faceFinder(zGrid, m.ranges), z.tol, (k) => say(`Finding the features on the CAD: ${Math.round(k * 100)}%`)); if (mine !== projectId) return;
    await loadFaces(got.items.flatMap((x) => [...x.hits.keys()]), (k) => say(`Reading the faces: ${Math.round(k * 100)}%`)); if (mine !== projectId) return;
    z.frame = got.frame; z.frames = frames; z.items = got.items.map((x) => ({ ...x, ...zeissFeature(x) })); const taken = new Set(project.features.map((f) => f.name)); z.items.forEach((x) => { x.on = Boolean(x.make) && !taken.has(shortName(x.item.name)); });
  }
  const shortName = (t) => t.replace(/\s+/g, ' ').trim().slice(0, 32);
  function zeissFeature({ item, at, hits, share }) { // { make: a new feature } or { why }
    if (!item.count) return { why: 'no touched points, so CALYPSO worked it out from others' };
    if (share < 0.7) return { why: share ? 'only some of its points lie on this CAD' : 'its points are not on this CAD' };
    const total = [...hits.values()].reduce((a, b) => a + b, 0); const groups = splitFeatures([...hits.keys()], info).map((g) => ({ g, n: g.faces.reduce((s, f) => s + (hits.get(f) || 0), 0) })).sort((a, b) => b.n - a.n); if (!groups.length) return { why: 'its faces have no usable shape' };
    const first = groups[0]; const g = first.n >= 0.75 * total ? first.g : { type: 'surface', faces: [...hits.keys()] }; const shape = shapeOf(g); if (!shape) return { why: 'its faces have no usable shape' };
    const pts = at.paths.flatMap((q) => q.pts); const spot = (q) => { const h = onPatch(shape.patch, q.p); return { p: h.p, n: h.n }; }; let type = g.type; let where = null;
    if (pts.length === 1) { type = 'point'; where = spot(pts[0]); } else if (shape.round && at.paths.length === 1 && at.paths[0].kind === 'circle' && pts.length > 2) { const p = pathsFrom(at, { g, ...shape, more: { patch: shape.patch } }, zeiss.most)[0]; if (p.type === 'circle') { type = 'circle'; where = { s: p.s }; } } else if (g.type === 'plane' && isStraight(pts)) { type = 'line'; const far = (a) => pts.reduce((m, q) => (len(sub(q.p, a.p)) > len(sub(m.p, a.p)) ? q : m)); const [a, b] = [spot(pts[0]), spot(far(pts[0]))]; where = { a: a.p, b: b.p, n: a.n }; }
    const geometry = measuredGeometry(mesh(), g, type, where); if (!geometry) return { why: 'its faces have no usable shape' };
    return { group: g, make: { type, kind: type, faces: [...g.faces], ...(where ? { at: where } : {}), geometry } };
  }
  // Replaces the paths of a feature by the ones in the file.
  function pathsFromZeiss(f, x) {
    if (f.type === 'point') return 1; const g = groupFor(f); const shape = g && shapeOf(g); if (!shape) return 0;
    const list = f.type === 'line' ? [{ type: 'curve', pts: [f.at.a, f.at.b], closed: false, count: Math.min(zeiss.most, x.item.count) }] : pathsFrom(x.at, { g, ...shape, more: { patch: shape.patch, geometry: f.geometry } }, zeiss.most);
    if (f.type === 'circle') { const c = list.find((p) => p.type === 'circle'); if (c) { f.at.s = c.s; f.geometry = measuredGeometry(mesh(), g, 'circle', f.at); resync(f.id); } }
    if (!list.length) return 0; project.paths = project.paths.filter((p) => p.featureId !== f.id); list.forEach((p) => addPath(f.id, p)); return list.length;
  }
  function addZeiss() {
    const list = zeiss.items.filter((x) => x.make && x.on); const used = new Set(); const names = new Set(project.features.map((f) => f.name)); let reused = 0;
    for (const x of list) {
      const { make } = x; let f = !make.at && project.features.find((q) => !q.op && !q.at && !used.has(q.id) && q.type === make.type && !pathsOf(q.id).length && same(q.faces, make.faces)); // a feature that still waits for its path
      if (f) reused++; else { const b = shortName(x.item.name); let name = b; let i = 1; while (names.has(name)) name = `${b.slice(0, 28)}_${++i}`; names.add(name); f = addFeature(project, { ...structuredClone(make), name }); }
      used.add(f.id); pathsFromZeiss(f, x);
    }
    zeissOpen = false; stop(); sel = []; changed(); toast(`${list.length - reused} features created${reused ? `, and paths added to ${reused} that you had` : ''}`, 'ok');
  }
  function zeissHtml() {
    const z = zeiss; const fit = z.items.filter((x) => x.make); const out = z.items.filter((x) => !x.make); const n = fit.filter((x) => x.on).length;
    const what = (x) => { const c = {}; x.item.paths.forEach((q) => { const k = zWord[q.kind]; c[k] = (c[k] || 0) + (q.kind === 'points' ? q.pts.length : 1); }); return `${typeName(x.make.type)}, ${Object.entries(c).map(([k, v]) => `${v} ${k}${v > 1 ? (k === 'helix' ? 'es' : 's') : ''}`).join(', ')}${x.item.paths.every((q) => q.kind === 'points') ? '' : `, ${x.item.count} points`}`; };
    return `<div class="mp-feature on new-box"><b>${esc(z.name)}</b><div class="muted-xs">${fit.length} of ${z.items.length} CALYPSO features lie on this CAD. The app makes the ticked ones, with the measuring paths from the file.</div>
      ${fit.length < z.items.length / 2 ? `<div class="mp-warn">Most points are not on this CAD. The file counts from the base alignment in CALYPSO. If that is not the CAD system, make one with the same zero and axes.<br>${button('zeisssys', 'Set up the coordinate system', '', 'btn-primary')}</div>` : ''}
      <div class="mp-fields"><label class="mp-field"><span>The points count from</span><select class="select" data-zeiss="frame">${z.frames.map((f) => `<option value="${f.id}" ${f.id === z.frame.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></label>${field('data-zeiss="most" min="3" step="1"', z.most, 'Most points on one path')}</div>
      ${fit.length ? `<label class="chk-inline"><input type="checkbox" data-zeiss="all" ${n === fit.length ? 'checked' : ''} /> All</label><div class="st-list z-list">${fit.map((x) => `<div class="mp-row mp-found"><label class="chk-inline mp-grow"><input type="checkbox" data-zeiss="one" data-i="${z.items.indexOf(x)}" ${x.on ? 'checked' : ''} /><span class="mp-icon">${ICON[x.make.type]}</span><span class="mp-grow">${esc(x.item.name)}<br><span class="muted-xs">${what(x)}</span></span></label>${button('zeissshow', 'Show', `data-i="${z.items.indexOf(x)}"`)}</div>`).join('')}</div>` : ''}
      ${out.length || z.bad.length ? `<details><summary>${out.length + z.bad.length} left out</summary>${out.map((x) => `<div class="muted-xs">${esc(x.item.name)}: ${x.why}.</div>`).join('')}${z.bad.map((t) => `<div class="muted-xs">${esc(t)}: its points are not saved as text.</div>`).join('')}</details>` : ''}
      <div class="field-row mt-sm mp-sticky">${button('zeissadd', `Create ${n} feature${n === 1 ? '' : 's'}`, n ? '' : 'disabled', 'btn-primary')}${button('zeissother', 'Other file')}${button('zeissclose', 'Cancel')}</div></div>`;
  }
  function showZeiss(x) { // the touched points on the model
    clear(ghost); for (const q of x.at.paths) { const l = q.pts.filter((_, i) => i % Math.ceil(q.pts.length / 200) === 0).map((a) => add(a.p, a.n, modelSize() * 0.001)); draw(ghost, l, COLOR.ghost, { line: q.kind !== 'points', dots: l.length < 80 || q.kind === 'points' }); }
    zoomToFaces([...x.hits.keys()]);
  }
  async function replaceZeiss() { const say = (t) => { zeissSay = t; const e = document.getElementById('mp-finding'); if (e) e.textContent = t; return new Promise((ok) => { setTimeout(ok, 0); }); }; finding = 'zeiss'; render(); try { await placeZeiss(say); } catch (e) { toast(e.message, 'err'); } finally { finding = false; zeissSay = ''; render(); } }
  let zeissBack = false; let fitNow = {}; // zeissBack: the system is being made for the file, so its list opens again after it
  function zeissFit(frame) { // how the points of the file lie in a system that is being edited
    if (!zeiss || !frame || !zGrid || zGridOf !== mesh()) return null; const key = JSON.stringify(frame); if (fitNow.key !== key || fitNow.of !== zeiss) fitNow = { key, of: zeiss, fit: pointFit(zeiss.all, frame, faceFinder(zGrid, mesh().ranges), zeiss.tol) };
    return fitNow.fit;
  }
  function openZeiss() { stop(); picks = []; found = null; showFeatures(); if (zeiss) { zeissOpen = true; replaceZeiss(); } else askZmp(() => { zeissOpen = true; render(); }); }
  // In the measuring strategy of one feature: the points in the file that lie on it.
  function zeissFor(f, other = false) {
    if (!zeiss || other) { askZmp(() => zeissFor(featureById(project, f.id))); return; } if (!f) return;
    const l = zeiss.items.filter((x) => { if (!x.group || !x.item.count) return false; const total = [...x.hits.values()].reduce((a, b) => a + b, 0); return f.faces.reduce((n, k) => n + (x.hits.get(k) || 0), 0) >= 0.75 * total; }).sort((a, b) => (shortName(b.item.name) === f.name) - (shortName(a.item.name) === f.name));
    const use = async (x) => { const mine = project; if (pathsOf(f.id).length && !(await ask(`Replace the paths of ${f.name}?`, [`Its measuring paths are replaced by those of ${x.item.name} in ${zeiss.name}.`], 'Replace', 'Cancel', 'btn-primary'))) return; if (mine !== project || !featureById(project, f.id)) return; const n = pathsFromZeiss(f, x); if (!n) { toast('These points make no path here', 'err'); return; } strategy.open(f.id, true); toast(`${n} ${n === 1 ? 'path' : 'paths'} built from ${x.item.name}`, 'ok'); };
    const b = document.querySelector('[data-act="st-zeiss"]')?.getBoundingClientRect(); if (l.length === 1) { use(l[0]); return; }
    showMenu(b?.left || 100, (b?.bottom || 100) + 2, [{ head: l.length ? `On ${f.name} in ${zeiss.name}` : `No points of ${zeiss.name} lie on ${f.name}` }, ...l.slice(0, 40).map((x) => ({ label: x.item.name, key: `${x.item.count} points`, run: () => use(x) })), '-', { label: 'Other file...', run: () => zeissFor(f, true) }]);
  }

  const addPath = (featureId, p) => { const base = `${featureById(project, featureId).name}_path_`; let n = pathsOf(featureId).length + 1; while (project.paths.some((x) => x.name === base + n)) n++; const made = { id: newId(project, 'P'), name: base + n, featureId, ...p }; project.paths.push(made); return made; };
  const featureOfFace = (fid) => project.features.find((f) => !f.op && !f.at && f.faces.includes(fid));

  // ---------------------------------------------------------------- drawing in 3D
  const layer = new THREE.Group(); const ghost = new THREE.Group(); const moves = new THREE.Group(); scene.add(layer, ghost, moves); const bar = createShowBar(renderer.domElement.parentElement, () => render()); const { show } = bar;
  const seen = (f) => (f.op ? show.built : !f.at || show.paths); // placed circles, lines and points belong to the measuring paths
  const DOT = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.strokeStyle = '#0b0f14'; x.lineWidth = 8; x.beginPath(); x.arc(32, 32, 26, 0, 7); x.fill(); x.stroke(); return new THREE.CanvasTexture(c); })(); // round points
  const clear = (g) => { for (const c of [...g.children]) { g.remove(c); c.traverse((x) => { x.geometry?.dispose?.(); if (x.material?.map !== DOT) x.material?.map?.dispose(); x.material?.dispose(); }); } };
  function draw(into, list, color, { line = true, dots = true, closed = false, size = 8 } = {}) {
    if (!list.length) return;
    const flat = new Float32Array((closed ? [...list, list[0]] : list).flat());
    const g = () => new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(flat, 3));
    const put = (o) => { o.renderOrder = 10; o.frustumCulled = false; into.add(o); };
    if (line && list.length > 1) put(new THREE.Line(g(), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })));
    if (dots) put(new THREE.Points(g(), new THREE.PointsMaterial({ color, size: size + 1, map: DOT, sizeAttenuation: false, depthTest: false, transparent: true })));
  }
  // A measuring path the way it lies on the part: solid where you can see it, faint behind the part. list and dots are a little off the surface.
  function drawOn(into, list, dots, color, { closed = false, size = 8, width = 2.5 } = {}) {
    const l = closed && list.length > 2 ? [...list, list[0]] : list; const seg = l.slice(1).flatMap((p, i) => [...l[i], ...p]); const r = renderer.domElement.getBoundingClientRect();
    for (const hidden of [true, false]) {
      const look = { color, transparent: true, depthTest: !hidden, depthWrite: false, opacity: hidden ? 0.22 : 1 }; const put = (o) => { o.renderOrder = hidden ? 9 : 10; o.frustumCulled = false; o.raycast = () => {}; into.add(o); };
      if (seg.length) { const g = new LineSegmentsGeometry(); g.setPositions(seg); const m = new LineMaterial({ ...look, linewidth: width }); m.resolution.set(r.width, r.height); put(new LineSegments2(g, m)); }
      if (dots.length) put(new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(dots.flat()), 3)), new THREE.PointsMaterial({ ...look, size, map: DOT, sizeAttenuation: false })));
    }
  }
  const modelSize = () => state.meshObj.geometry.boundingSphere?.radius || 50;
  function outline(g) { // lines that stand for a feature on the screen
    if (g.kind === 'circle') { const u = perp(g.d); const v = cross(g.d, u); return Array.from({ length: 73 }, (_, i) => { const a = (i * Math.PI) / 36; return add(add(g.p, u, g.r * Math.cos(a)), v, g.r * Math.sin(a)); }); }
    if (g.kind === 'line') return [g.a, g.b];
    if (g.kind === 'ellipse') { const v = cross(g.d, g.u); return Array.from({ length: 73 }, (_, i) => { const a = (i * Math.PI) / 36; return add(add(g.p, g.u, g.r * Math.cos(a)), v, g.r2 * Math.sin(a)); }); }
    if (g.kind === 'slot') { const v = cross(g.d, g.u); const k = (g.length - g.width) / 2; const arc = (e) => Array.from({ length: 37 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 36; return add(add(g.p, g.u, e * (k + (g.width / 2) * Math.cos(a))), v, e * (g.width / 2) * Math.sin(a)); }); const l = [...arc(1), ...arc(-1)]; return [...l, l[0]]; }
    if (g.kind === 'plane') { const h = Math.min(g.size || 30, modelSize() * 2) / 2.6; const u = perp(g.d); const v = cross(g.d, u); return [[1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]].map(([a, b]) => add(add(g.p, u, a * h), v, b * h)); }
    if (g.kind === 'cylinder' || g.kind === 'cone') { const e = 0.15 * (g.h1 - g.h0); return [add(g.p, g.d, g.h0 - e), add(g.p, g.d, g.h1 + e)]; }
    if (g.kind === 'curve') return g.closed ? [...g.pts, g.pts[0]] : g.pts;
    return [g.p];
  }
  function label(text, at, color, into = layer) {
    const c = document.createElement('canvas'); const x = c.getContext('2d'); x.font = '600 26px sans-serif'; c.width = Math.ceil(x.measureText(text).width) + 20; c.height = 38;
    x.font = '600 26px sans-serif'; x.fillStyle = 'rgba(13,17,23,.85)'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = color; x.fillText(text, 10, 28);
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false })); const k = 0.017;
    s.scale.set((k * c.width) / c.height, k, 1); s.center.set(-0.05, -0.3); s.position.set(...at); s.renderOrder = 14; into.add(s);
  }
  function drawPath(into, p, f, color) {
    const group = groupFor(f); const shape = group && shapeOf(group); if (!shape || (p.type === 'circle' && !shape.round)) return;
    const more = { patch: shape.patch, geometry: f.geometry, lift: modelSize() / 400 }; const up = (h) => add(h.p, h.n || shape.patch.tris[0].n, more.lift);
    drawOn(into, p.type === 'points' ? [] : pathLine(p, group, shape.round, more), pathPoints(p, group, shape.round, more).filter((h) => !p.off?.includes(h.i)).map(up), color, { closed: isClosed(p) });
  }
  let lit = ''; let wasQuiet = false;
  function highlight(ids) {
    const key = ids.join(','); if (key === lit && ids.every((f) => state.coaxHighlight.has(f)) && !state.picked.size) return;
    lit = key; state.coaxHighlight = new Set(ids); state.picked.clear(); state.pickedTo.clear(); repaintAllFaces();
  }
  const chosen = () => { const c = activeTab() === 'chars' && current(); if (activeTab() === 'program') return strategy.id() ? [strategy.id()] : []; const some = c ? [c] : activeTab() === 'chars' ? project.characteristics.filter((x) => csel.includes(x.id)) : []; return some.length ? [...new Set(some.flatMap((x) => [...x.features, ...x.features2]))] : activeTab() === 'features' ? sel : []; };
  function redraw() {
    showCard(); clear(layer); clear(moves); strategy.off(); if (project && modelId()) systems.redraw(show.system); bar.update({ ...(activeTab() === 'program' && project && modelId() ? { callouts: 'not shown while the Program tab is open' } : {}), ...(project?.system ? {} : { system: 'the CAD system is in use, see the corner' }), ...(plan ? {} : { travel: 'build the measuring program first' }) });
    const quiet = activeTab() === 'program' && Boolean(project && modelId()); if (quiet !== wasQuiet) { wasQuiet = quiet; onQuiet?.(quiet); }
    if (!activeTab() || !project || !modelId()) { if (lit) highlight([]); return; }
    if (found && activeTab() === 'features') { highlight(shownFound().filter((x) => x.on).flatMap((x) => x.faces)); return; }
    clear(ghost); if (tool?.kind === 'new' && activeTab() === 'features') { for (const x of draft().items) if (x.at || x.type === 'slot') draw(ghost, outline(x.geometry), COLOR.ghost, { dots: ['point', 'curve'].includes(x.type), size: 10 }); if (['line', 'curve'].includes(tool.type)) draw(ghost, pts.map((q) => q.p), COLOR.ghost, { line: false, size: 10 }); }
    const on = new Set(chosen());
    highlight([...new Set([...picks, ...[...on].map((id) => featureById(project, id)).filter((f) => f && !f.op && (!f.at || activeTab() === 'program')).flatMap((f) => f.faces)])]);
    if (activeTab() === 'program' && strategy.id()) { strategy.redraw(); strategy.check(); return; }
    if (plan && show.travel) {
      const g = new THREE.BufferGeometry().setFromPoints(plan.path.map((q) => new THREE.Vector3(...q))); const s = modelSize() / 60;
      const l = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.5, dashSize: s, gapSize: s })); l.computeLineDistances(); l.frustumCulled = false; moves.add(l);
    }
    let named = 0; for (const f of project.features) {
      const g = geo(f.id); if (!g || (f.hidden && !on.has(f.id))) continue; const hot = on.has(f.id);
      if (((f.op || f.at) && (hot || seen(f))) || (hot && ['cylinder', 'cone', 'slot'].includes(g.kind))) draw(layer, outline(g), hot ? COLOR.sel : f.op ? COLOR.built : COLOR.path, { dots: g.kind === 'point', size: hot ? 11 : 8 });
      if (show.paths && (hot || !f.at)) for (const p of pathsOf(f.id)) drawPath(layer, p, f, hot ? COLOR.sel : COLOR.path);
      if ((show.names || (hot && on.size <= 12)) && named++ < 300 && !Object.values(project.datums).some((d) => d.featureId === f.id)) label(f.name, g.kind === 'circle' ? add(g.p, perp(g.d), g.r) : g.p, hot ? '#facc15' : '#cbd5e1');
    }
  }

  // ---------------------------------------------------------------- clicks on the model
  const ray = new THREE.Raycaster();
  function pick(e) {
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObject(state.meshObj, false)[0]; if (!hit) return null;
    const range = state.triRanges.find((x) => hit.faceIndex >= x.startTri && hit.faceIndex < x.endTri);
    return range && { fid: range.fid, p: hit.point.toArray(), n: hit.face.normal.toArray() };
  }
  function nearFeature(e) { // a drawn circle, line, point or constructed feature within a few pixels
    const r = renderer.domElement.getBoundingClientRect(); const at = [e.clientX - r.left, e.clientY - r.top]; let best = null;
    const flat = (p) => { const v = new THREE.Vector3(...p).project(camera); return [((v.x + 1) / 2) * r.width, ((1 - v.y) / 2) * r.height]; };
    for (const f of project.features) {
      const g = !f.hidden && (f.op || f.at) && (seen(f) || chosen().includes(f.id)) && geo(f.id); if (!g) continue; const q = outline(g).map(flat);
      for (let i = 0; i < q.length; i++) {
        const a = q[i]; const b = q[i + 1] || a; const d = [b[0] - a[0], b[1] - a[1]]; const k = d[0] ** 2 + d[1] ** 2;
        const t = k ? Math.max(0, Math.min(1, ((at[0] - a[0]) * d[0] + (at[1] - a[1]) * d[1]) / k)) : 0;
        const far = Math.hypot(at[0] - a[0] - t * d[0], at[1] - a[1] - t * d[1]) - (g.kind === 'point' ? 3 : 0); // points first where they overlap
        if (far < 6 && (!best || far < best.far)) best = { far, f };
      }
    }
    return best?.f || null;
  }
  const toggle = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const roundAt = (hit) => { const group = splitFeatures([hit.fid], info)[0]; const s = ['cylinder', 'cone'].includes(group?.type) ? shapeOf(group)?.round : null; return s && { group, s: Math.max(s.lo, Math.min(s.hi, s.lo + Math.round((dot(hit.p, group.axis) - s.lo) * 10) / 10)) }; };
  function click(e) { // true when this panel used the click
    const tab = activeTab(); if (!tab || !project || !state.meshObj) return false;
    clickAt(e, pick(e)).catch((x) => toast(x.message, 'err')); return true;
  }
  async function clickAt(e, hit) {
    if (hit) await loadFaces([hit.fid]);
    if (activeTab() === 'program') { // a click on a feature opens how it is measured
      if (strategy.click(e, hit)) return; const at = nearFeature(e); const f = (at && !at.op ? at : null) || (hit && featureOfFace(hit.fid));
      if (f) { if (f.id !== strategy.id()) strategy.open(f.id); } else if (hit) { strategy.open(null); strategy.askFace(hit.fid); } else strategy.open(null); return;
    }
    if (found && activeTab() === 'features') {
      const x = hit && found.items.find((i) => i.faces.includes(hit.fid)); if (!x) { if (hit) toast('Nothing was found on this face. Close the results and click it to make a feature yourself.', 'err'); return; }
      if (x.exists) { toast(`${x.exists} is already in your list`, 'err'); return; } if (!passes(x)) { toast('The limits you typed leave this one out', 'err'); return; }
      x.on = !x.on; found.open[x.kind] = true; found.last = x; render(); setTimeout(() => document.getElementById('mp-last')?.scrollIntoView({ block: 'nearest' }), 0); return;
    }
    if (activeTab() === 'features' && systems.slot()) { if (systems.slot() === 'spot') { systems.picked(null, hit); return; } const f = nearFeature(e) || (hit && (featureOfFace(hit.fid) || await featureFor(hit))); if (f) systems.picked(f, hit); return; }
    if (tool?.kind === 'build') {
      let f = nearFeature(e) || (hit && featureOfFace(hit.fid)); if (!f && hit) { f = await featureFor(hit); if (!f || tool?.kind !== 'build') return; sel = [...sel, f.id]; if (!tryBuild()) changed(); return; }
      if (f) { sel = toggle(sel, f.id); if (!tryBuild()) render(); } return;
    }
    if (tool) { if (hit) toolClick(hit); return; }
    const near = nearFeature(e); const c = activeTab() === 'chars' ? current() : null;
    if (c) {
      let f = near || (hit && featureOfFace(hit.fid)); if (!f && hit) f = await featureFor(hit); if (c !== current()) return;
      if (f) fill(c, f.id); return;
    }
    if (activeTab() === 'chars') { toast('Press Edit on a characteristic to change its features, or make a new one', 'err'); return; }
    const f = near || (hit && featureOfFace(hit.fid));
    if (f) choose(f.id, e); else if (hit) { picks = toggle(picks, hit.fid); if (!making) sel = []; } else { sel = []; picks = []; }
    render();
  }
  function choose(id, e) { // one click selects one feature; with Ctrl or Shift, or on the Construct page, it is added to the others
    if (e?.ctrlKey || e?.metaKey || e?.shiftKey || making) sel = toggle(sel, id); else { sel = sel.length === 1 && sel[0] === id ? [] : [id]; picks = []; } if (!sel.includes(edit)) edit = null;
  }
  // A new construction is selected. Its settings open when it has numbers or a choice to fill in.
  function chosenNow(c) { making = null; sel = [c.id]; edit = Object.keys(OPS[c.op]?.params || {}).length || c.at?.section ? c.id : null; }
  function fill(c, id) {
    if (CHARS[c.kind].calc) { toast('Add values to the formula from its list', 'err'); return; }
    const key = CHARS[c.kind].two && slot === 2 ? 'features2' : 'features'; const other = key === 'features' ? 'features2' : 'features';
    if (CHARS[c.kind].two) { c[key] = c[key].includes(id) ? [] : [id]; c[other] = c[other].filter((x) => x !== id); if (c[key].length) slot = key === 'features' && !c.features2.length ? 2 : 1; } else c[key] = toggle(c[key], id);
    if (!CHARS[c.kind].gdt && !c.nominal) useCad(c);
    syncLink(c); changed();
  }
  const useCad = (c) => { const v = cadValue(project, c); if (v !== null) c.nominal = String(Number(v.toFixed(3))); };
  function stop() { making = null; zeissOpen = false; if (['faces', 'new'].includes(tool?.kind)) picks = []; tool = null; pts = []; clear(ghost); renderer.domElement.style.cursor = ''; }
  function toolClick(hit) {
    if (tool.kind === 'faces') { tool.faces = toggle(tool.faces, hit.fid); picks = tool.faces; render(); return; }
    const t = tool.type; if (!SPOTS.includes(t)) { picks = toggle(picks, hit.fid); render(); return; }
    if (t === 'circle' && !roundAt(hit)) { toast('Circles go on a cylinder or cone', 'err'); return; } if (t === 'line' && info[hit.fid].type !== 'plane') { toast('This one goes on a flat face', 'err'); return; }
    if (t === 'line' && pts.length === 1) { if (pts[0].fid !== hit.fid) { toast('Stay on the same face', 'err'); return; } if (len(sub(hit.p, pts[0].p)) < 1) return; }
    pts = t === 'curve' || (t === 'line' && pts.length === 1) ? [...pts, hit] : [hit]; render();
  }
  function startBuild(group, i) { // a construction from the list: with enough features chosen it is made now, otherwise the next clicks choose them
    const [name, needs, op, n, want] = RECIPES[group][i]; stop(); if (activeTab() !== 'features') switchTab('features');
    if (n < 0) { chosenNow(construct(project, { op, from: [], params: first(op) })); changed(); return; }
    tool = { kind: 'build', name, needs, op, n, want }; picks = []; if (sel.length !== n && !(n === 0 && sel.length > 1)) sel = []; if (!n || !tryBuild(true)) render();
  }
  const first = (op) => Object.fromEntries(Object.entries(OPS[op].params || {}).map(([k, v]) => [k, v[1]]));
  function tryBuild(quiet = false, now = false) { // true when it was made
    const t = tool; if (!now && (!t.n || sel.length < t.n)) return false; let why = '';
    for (const from of sel.length === 2 ? [sel, [...sel].reverse()] : [sel]) {
      try {
        const g = OPS[t.op].solve(from.map((id) => { const x = tryGeometry(project, id); if (!x.geometry) throw new Error(x.error); return x.geometry; }), first(t.op)); if (!g.p.every(Number.isFinite)) throw new Error('these features do not give a result'); if (t.want && g.kind !== t.want) throw new Error(`these features give a ${typeName(g.kind).toLowerCase()} here, not a ${t.want}`);
        const f = construct(project, { op: t.op, from, params: first(t.op) }); stop(); chosenNow(f); changed(); toast(`${f.name} made`, 'ok'); return true;
      } catch (e) { why ||= e.message; }
    }
    if (quiet) sel = []; else { toast(`Not possible: ${why}`, 'err'); if (!now) sel = sel.slice(0, -1); } return false;
  }
  const recipeItems = (g) => RECIPES[g].map(([name, needs], i) => ({ label: name, key: needs, run: () => startBuild(g, i) }));
  function finish() {
    if (tool?.kind === 'build') { if (sel.length > 1) tryBuild(false, true); else toast(`Choose ${tool.needs} first`, 'err'); return; }
    if (tool?.kind === 'faces') { saveFaces(); return; }
    if (tool?.kind === 'new') createNew();
  }
  let hoverTimer = null;
  renderer.domElement.addEventListener('pointermove', (e) => {
    const wanted = () => (activeTab() === 'program' ? strategy.tool() : tool?.kind === 'new' && !pts.length && tool.type) === 'circle'; if (e.buttons || !activeTab() || !wanted()) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(async () => {
      const hit = state.meshObj && pick(e); if (hit) await loadFaces([hit.fid]); clear(ghost); if (!wanted()) return;
      const at = hit && roundAt(hit); if (!at || (!tool && !featureById(project, strategy.id())?.faces.includes(hit.fid))) return;
      draw(ghost, pathPoints({ type: 'circle', s: at.s, count: 72 }, at.group, shapeOf(at.group).round).map((h) => h.p), COLOR.ghost, { dots: false, closed: true });
    }, state.nTris > 200000 ? 110 : 16);
  });
  window.addEventListener('keydown', (e) => {
    if (!activeTab() || !project || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.target.tagName) || document.querySelector('.modal-backdrop:not(.hidden)')) return;
    if (activeTab() === 'program') { if (strategy.key(e)) e.preventDefault(); return; }
    if (e.key === 'Escape') { if (systems.slot()) systems.cancel(); else if (tool) stop(); else { sel = []; picks = []; csel = []; edit = null; cur = null; making = null; } render(); }
    if (e.key === 'Delete' && !tool && !found) { if (activeTab() === 'features' && sel.length) deleteFeatures([...sel]); else if (activeTab() === 'chars' && (csel.length || cur)) deleteChars(csel.length ? [...csel] : [cur]); }
    if (e.key === 'F2' && activeTab() === 'features' && sel.length) { e.preventDefault(); openFeature(sel[sel.length - 1]); focusOn('[data-fname]'); } else if (e.key === 'F2' && activeTab() === 'chars' && (current() || csel.length === 1)) { e.preventDefault(); if (!current()) openChar(project.characteristics.find((c) => c.id === csel[0])); focusOn('[data-k=name]'); }
    if (e.key === 'Enter') { if (tool) finish(); else if (picks.length && activeTab() === 'features') startNew(); }
  });

  // ---------------------------------------------------------------- program
  async function build() {
    busy = true; stop(); render();
    try {
      const mine = projectId;
      const result = await buildPlan({ mesh: mesh(), faces: info, project, options: { ...options(), explicit: true, meshTol: MESH_TOL[quality()] || 0.3 },
        onProgress: (pct, msg) => { const s = document.getElementById('mp-status'); if (s) s.textContent = `${pct}% · ${msg}`; return new Promise((r) => { setTimeout(r, 0); }); } });
      if (mine === projectId) plan = result;
    } catch (e) { toast(e.message, 'err'); }
    busy = false; render();
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type })); Object.assign(document.createElement('a'), { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const stem = () => state.model.name.replace(/\.[^.]+$/, '');

  // ---------------------------------------------------------------- panels
  const current = () => project?.characteristics.find((c) => c.id === cur) || null;
  const field = (attrs, value, text, type = 'number') => `<label class="mp-field"><span>${esc(text)}</span><input class="input input-xs" type="${type}" ${type === 'number' ? 'step="any"' : 'spellcheck="false"'} value="${esc(value)}" ${attrs} /></label>`;
  const button = (action, text, data = '', cls = '') => `<button class="btn btn-xs ${cls}" data-act="${action}" ${data}>${text}</button>`;
  const fmt = (v) => String(Number(v.toFixed(2)));
  function describe(f) {
    const { geometry: g, error } = f.op ? tryGeometry(project, f.id) : f; if (error) return `<span class="mp-bad">${esc(error)}</span>`;
    const size = { circle: () => `Ø${fmt(g.r * 2)}`, cylinder: () => `Ø${fmt(g.r * 2)}`, sphere: () => `Ø${fmt(g.r * 2)}`, cone: () => `${fmt(g.angle)}°`, slot: () => `${fmt(g.length)} x ${fmt(g.width)}`, ellipse: () => `${fmt(2 * g.r)} x ${fmt(2 * g.r2)}`, line: () => `${fmt(len(sub(g.b, g.a)))} long`, plane: () => '' }[g.kind]?.() || '';
    const at = ['plane', 'surface', 'curve'].includes(g.kind) ? '' : ` at ${toFrame(tryFrame(project).frame, g.p).map(fmt).join(', ')}`;
    return esc(`${size}${at}${f.op ? ` · ${OPS[f.op].label}${f.from.length ? ` of ${f.from.map((id) => featureById(project, id)?.name).join(', ')}` : ''}` : ''}`);
  }
  function featureDetail(f) {
    const list = pathsOf(f.id); const letter = datumOn(f.id);
    const params = Object.entries(f.op ? OPS[f.op].params || {} : {}).map(([k, [text0, first, choices]]) => [k, [`${text0}${project.system && ['x', 'y', 'z', 'i', 'j', 'k', 'axis'].includes(k) ? ' (CAD)' : ''}`, first, choices]]).map(([k, [text, first, choices]]) => (choices ? `<label class="mp-field"><span>${esc(text)}</span><select class="select" data-param="${k}" data-id="${f.id}">${choices.map(([v, t]) => `<option value="${v}" ${v === String(f.params[k] ?? first) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>` : field(`data-param="${k}" data-id="${f.id}"`, f.params[k] ?? first, text))).join('');
    const sec = f.at?.section; const cut = !sec ? '' : `<div class="label mt-sm">Section, ${sec.length.toFixed(1)} mm ${f.at.closed ? 'closed' : 'open'}</div><div class="mp-fields"><label class="mp-field"><span>Cut square to</span><select class="select" data-section="ax" data-id="${f.id}">${['X', 'Y', 'Z'].map((a) => `<option ${a === sec.ax ? 'selected' : ''}>${a}</option>`).join('')}</select></label>${field(`data-section="d" data-id="${f.id}"`, Number((sec.d - dot(tryFrame(project).frame?.o || [0, 0, 0], sec.dir)).toFixed(4)), `At ${sec.ax}`)}<label class="mp-field"><span>Runs over</span><select class="select" data-section="whole" data-id="${f.id}"><option value="face">The clicked face</option><option value="all" ${sec.whole ? 'selected' : ''}>The whole contour</option></select></label>${field(`data-section="count" data-id="${f.id}"`, sec.count, 'Number of points')}</div>`;
    return `${f.missing ? '<div class="mp-warn">Not found when the CAD was updated. The view shows where it was. Use Change its faces to choose its new place, or delete it.</div>' : ''}<div class="mp-fields mt-sm">${field(`data-fname="${f.id}" maxlength="32"`, f.name, 'Name', 'text')}
      <label class="mp-field"><span>Datum</span><select class="select" data-datum="${f.id}"><option value="">Not a datum</option>${datumLabels().map((l) => { const other = otherOn(l, f.id); return `<option value="${esc(l)}" ${l === letter ? 'selected' : ''}>${esc(l)}${other ? ` (now ${esc(other.name)})` : ''}</option>`; }).join('')}<option value="${CUSTOM}">Custom text...</option></select></label>${params}</div>${cut}
      ${f.op ? '<div class="muted-xs">Constructed from other features, so it needs no measuring path.</div>' : `<div class="muted-xs">${list.length ? `Measured with ${list.map((p) => pathTitle(p).toLowerCase()).join(', ')}, ${pointsOf(f)} points.` : ['point', 'curve'].includes(f.type) ? 'Measured where you clicked it.' : 'No measuring path yet, so it is not measured.'}</div>
      <div class="mp-tools mt-sm">${button('strategy', 'Measuring strategy', `data-id="${f.id}"`, 'btn-primary')}</div>`}
      <div class="field-row mt-sm">${button('zoom', 'Zoom to it', `data-id="${f.id}"`)}${!f.op && !f.at ? button('faces', 'Change its faces', `data-id="${f.id}"`) : ''}${['move', 'rotate'].includes(f.op) ? button('repeat', 'Repeat it', `data-id="${f.id}" title="Makes the next copy at the same step"`) : ''}${button('delfeature', 'Delete', `data-id="${f.id}"`, 'btn-danger')}</div>`;
  }
  const pointsOf = (f) => { const g = groupFor(f); const s = g && shapeOf(g); return s ? pathsOf(f.id).reduce((n, p) => n + pathCount(p, g, s.round, { patch: s.patch, geometry: f.geometry }) - (p.off?.length || 0), 0) : 0; };
  const hint = (text, more = '') => `<div class="mp-hint">${text}<div class="field-row mt-sm">${more}${button('stop', tool?.kind === 'circle' || tool?.kind === 'point' ? 'Done' : 'Cancel')}</div></div>`;
  const toolHint = () => { if (!tool) return ''; if (tool.kind === 'build') return hint(`<b>${esc(tool.name)}</b><br>Click ${esc(tool.needs)}, on the model or in the list.${sel.length ? `<br>Chosen: ${sel.map((id) => esc(featureById(project, id)?.name)).join(', ')}` : ''}`, tool.n ? '' : button('finish', `Make it (${sel.length})`, '', 'btn-accent')); if (tool.kind === 'faces') return hint(`<b>${esc(featureById(project, tool.fid)?.name)}</b>: click faces to add them or take them away.`, button('finish', `Use these ${tool.faces.length} face(s)`, '', 'btn-accent')); return ''; };
  const ways = (on) => `<div class="new-ways">${[['pick', 'Pick on the CAD'], ['build', 'Construct'], ['find', 'Find all'], ['zeiss', 'ZEISS file']].map(([k, t]) => button('way', t, `data-way="${k}" aria-pressed="${k === on}"`, k === on ? 'on' : '')).join('')}</div>`;
  function makingHtml() { // the Construct page of the New feature box
    const list = sel.length ? possibleConstructions(project, sel) : [];
    return `<div class="mp-feature on new-box">${ways('build')}<div class="muted-xs">Choose what to make. The app then asks for the features it needs.</div><div class="mp-tools">${Object.keys(RECIPES).map((g) => button('recipes', `${esc(g)} ▾`, `data-group="${g}"`)).join('')}</div>
      ${sel.length ? `<div class="label">From ${sel.length > 3 ? `${sel.length} selected features` : sel.map((id) => esc(featureById(project, id).name)).join(', ')}</div><div class="mp-tools">${list.map((o, i) => button('construct', `${ICON[o.kind]} ${esc(constructLabel(o))}`, `data-i="${i}" title="Makes a ${o.kind}"`)).join('') || '<span class="muted-xs">Nothing can be made from this choice alone.</span>'}</div>` : ''}
      <div class="field-row mt-sm">${button('stop', 'Cancel')}</div></div>`;
  }
  function newHtml() { // the form of the New feature button
    const { items, error } = draft(); const n = items.length; const one = n === 1 ? items[0] : null;
    return `<div class="mp-feature on new-box">${ways('pick')}<div class="mp-fields"><label class="mp-field"><span>Type</span><select class="select" data-new="type">${Object.entries(NEW).map(([k, [t]]) => `<option value="${k}" ${k === tool.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label>${field(`data-new="name" maxlength="32" placeholder="${one ? esc(freeName(project, one.geometry.kind)) : 'Given automatically'}" ${n > 1 ? 'disabled' : ''}`, tool.name, 'Name', 'text')}</div>
      <div class="muted-xs">${NEW[tool.type][1]}</div>${error ? `<div class="mp-warn">${esc(error)}.</div>` : ''}
      ${n ? `<div class="new-items">${items.slice(0, 8).map((x) => `<div><span class="mp-icon">${ICON[x.type]}</span> <b>${typeName(x.type)}</b> ${describe(x)}</div>`).join('')}${n > 8 ? `<div class="muted-xs">and ${n - 8} more</div>` : ''}</div>` : pts.length ? `<div class="muted-xs">${pts.length} point clicked</div>` : ''}
      <div class="field-row mt-sm">${button('newcreate', n > 1 ? `Create ${n} features` : 'Create', n ? '' : 'disabled', 'btn-primary')}${button('newnext', 'Create and next', n ? '' : 'disabled')}${tool.type === 'curve' && pts.length ? button('undo', 'Undo point') : ''}${button('stop', 'Cancel')}</div></div>`;
  }
  const kindsFor = (ids) => { // characteristics that fit the chosen features
    const gs = ids.map(geo); if (!ids.length || gs.some((g) => !g)) return [];
    return Object.keys(CHARS).filter((k) => gs.every((g) => CHARS[k].on.includes(g.kind)) && (!CHARS[k].two || ids.length === 2));
  };
  const constructLabel = (o) => `${OPS[o.op].label} = ${typeName(o.kind).toLowerCase()}${ORDERED.includes(o.op) ? ` (${featureById(project, o.from[0]).name} ${{ project: 'onto', rotate: 'around', mirror: 'across' }[o.op] || '→'} ${featureById(project, o.from[1]).name})` : ''}`;
  function featuresHtml() {
    const match = project.features.filter((f) => `${f.name} ${f.type}`.toLowerCase().includes(query.toLowerCase())); const shown = match.slice(0, limit); for (const id of sel) { const f = featureById(project, id); if (match.includes(f) && !shown.includes(f)) shown.unshift(f); }
    if (finding) return `<div class="mp-hint">${finding === 'zeiss' ? '' : 'Finding features. '}<span id="mp-finding">${finding === 'zeiss' ? esc(zeissSay) : ''}</span></div>`;
    if (zeissOpen && zeiss) return zeissHtml();
    if (found) return foundHtml();
    const form = making ? makingHtml() : tool?.kind === 'new' ? newHtml() : picks.length && tool?.kind !== 'faces' ? `<div class="mp-bar"><b>${picks.length} face${picks.length > 1 ? 's' : ''} selected</b> ${button('newfeature', 'New feature from it', '', 'btn-primary')} ${button('unpick', 'Clear')}</div>` : '';
    return `${making || tool ? '' : `<div class="new-row">${button('newfeature', '+ New feature', '', 'btn-primary')}</div>`}${form}${toolHint()}
      ${systems.html()}
      ${sel.length > 1 && !tool && !making ? `<div class="sel-line"><b>${sel.length} selected</b>${button('rowmenu', 'Actions ▾', `data-id="${sel[0]}"`)}${button('unselect', 'Clear')}</div>` : ''}
      <div class="field-row space-between mt-sm"><span class="label">Features</span>${project.features.length > 8 ? `<input class="input input-xs" id="mp-find" placeholder="Find" value="${esc(query)}" />` : ''}</div>
      <div class="calm-list">${shown.map((f) => { const on = sel.includes(f.id); const open_ = edit === f.id; const letter = Object.keys(project.datums).filter((l) => project.datums[l].featureId === f.id); const used = project.characteristics.filter((c) => c.balloon && [...c.features, ...c.features2].includes(f.id)).map((c) => c.balloon);
    return `<div class="mp-feature ${on ? 'on' : ''} ${open_ ? 'open' : ''} ${f.hidden ? 'mp-off' : ''}"><div class="mp-row" data-sel="${f.id}" title="${describe(f)}"><span class="mp-icon ${f.op ? 'built' : ''}">${ICON[f.type]}</span><b class="mp-grow">${esc(f.name)}</b>${f.missing ? '<span class="badge badge-amber" title="This feature was not found when the CAD was updated. Edit it to choose its faces.">missing</span>' : ''}${letter.map((l) => `<span class="badge">${esc(l)}</span>`).join('')}${used.slice(0, 3).map((n) => `<span class="mp-balloon">${n}</span>`).join('')}${used.length > 3 ? `<span class="muted-xs">+${used.length - 3}</span>` : ''}${rowTools('feature', f.id, open_)}</div>${open_ ? featureDetail(f) : ''}</div>`; }).join('') || `<div class="muted-xs">${project.features.length ? 'Nothing has that name.' : 'No features yet.'}</div>`}</div>${match.length > shown.length ? button('more', `Show more (${match.length - shown.length} left)`) : ''}`;
  }
  // The two small buttons of a row, seen on the row that is selected or under the mouse
  const rowTools = (kind, id, open_) => (tool ? '' : `<span class="row-tools">${button(kind === 'char' ? 'editchar' : 'editfeature', open_ ? 'Close' : 'Edit', `data-id="${id}"`)}${button('rowmenu', '⋯', `data-id="${id}" data-kind="${kind}" aria-label="More" title="More"`)}</span>`);
  const kindOptions = (k) => `<optgroup label="Size and place">${Object.entries(CHARS).filter(([, c]) => !c.gdt).map(([id, c]) => `<option value="${id}" ${id === k ? 'selected' : ''}>${c.symbol} ${c.label}</option>`).join('')}</optgroup><optgroup label="GD&amp;T">${Object.entries(CHARS).filter(([, c]) => c.gdt).map(([id, c]) => `<option value="${id}" ${id === k ? 'selected' : ''}>${c.symbol} ${c.label}</option>`).join('')}</optgroup>`;
  function calcHtml(c, at) {
    const vals = project.features.slice(0, 500).flatMap((f) => { const g = geo(f.id); return !g ? [] : [...(g.p ? ['x', 'y', 'z'] : []), ...(g.r !== undefined ? ['d'] : []), ...(g.kind === 'cone' ? ['a'] : []), ...(g.kind === 'slot' ? ['w', 'l'] : [])].map((k) => `${f.name}.${k}`); });
    return `${field(`${at} data-k="expr" placeholder="(Circle_1.x + Circle_2.x) / 2"`, c.expr || '', 'Formula', 'text')}<select class="select" data-insert="1"><option value="">Add a value to the formula...</option><optgroup label="Characteristics">${project.characteristics.filter((x) => x !== c).map((x) => `<option>${esc(charName(x))}</option>`).join('')}</optgroup><optgroup label="Features">${vals.map((v) => `<option>${esc(v)}</option>`).join('')}</optgroup></select><div class="muted-xs">Use + - * / ^ and ( ), or ${FORMULA_WORDS.join(', ')}. Angles are in degrees.</div>`;
  }
  // Two boxes for one tolerance. While only one is typed, the text is like "+0.2/".
  function tolFields(c) { const t = String(c.tolerance || ''); const k = t.indexOf('/'); return splitTolerance(t) || (k >= 0 ? [t.slice(0, k), t.slice(k + 1)] : ['', '']); }
  function limitsHtml(c) {
    const t = parseToleranceStrict(c.tolerance); const nom = toFloat(c.nominal); if (!t && c.tolerance && !c.tolerance.includes('/')) return `<div class="muted-xs">The tolerance text is "${esc(c.tolerance)}". Type the values above.</div>`;
    if (!t || nom === null) return ''; const unit = ['angle', 'coneangle'].includes(c.kind) ? '°' : ' mm'; const d = Math.max(3, ...[c.nominal, ...splitTolerance(c.tolerance)].map((x) => (/[.,](\d+)$/.exec(String(x).trim())?.[1] || '').length)); const show = (v) => v.toFixed(Math.min(d, 6));
    return `<div class="muted-xs mp-limits">Upper limit <b>${show(nom + t[1])}${unit}</b>, lower limit <b>${show(nom - t[0])}${unit}</b></div>`;
  }
  function charDetail(c) {
    const spec = CHARS[c.kind]; const cad = cadValue(project, c); const g = c.gdt; const at = `data-c="1"`;
    const chips = (key, n, text) => `<div class="mp-slot ${(!spec.two || slot === n) ? 'on' : ''}" data-slot="${n}"><div class="label">${text}</div>${c[key].map((id) => `<span class="mp-chip">${esc(featureById(project, id)?.name || 'missing')}<button data-act="drop" data-key="${key}" data-id="${id}" title="Remove">✕</button></span>`).join('') || '<span class="muted-xs">Click it on the model, or choose from the list</span>'}
      <select class="select mt-sm" data-addto="${key}"><option value="">Add from the list...</option>${project.features.filter((f) => !c[key].includes(f.id) && spec.on.includes(geo(f.id)?.kind)).map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></div>`;
    return `${field(`${at} data-k="name" maxlength="64" placeholder="${esc(charName({ ...c, name: '' }))}"`, c.name, 'Name in the CMM', 'text')}<div class="mp-fields"><label class="mp-field"><span>Type</span><select class="select" ${at} data-k="kind">${kindOptions(c.kind)}</select></label>${field(`${at} data-k="balloon" min="1" step="1"`, c.balloon ?? '', 'Balloon number')}</div>
      ${spec.calc ? calcHtml(c, at) : chips('features', 1, spec.two ? 'From' : 'Feature')}${spec.two ? chips('features2', 2, 'To') : ''}
      ${spec.gdt ? `<div class="mp-fields">${field(`${at} data-g="value"`, g.value, 'Tolerance', 'text')}<label class="mp-field"><span>Modifier</span><select class="select" ${at} data-g="mod">${Object.entries(MODS).map(([m, t]) => `<option value="${m}" ${m === (g.mod || '') ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
        ${['position', 'concentricity', 'coaxiality', 'perpendicularity', 'parallelism', 'angularity', 'straightness'].includes(c.kind) ? `<label class="chk-inline"><input type="checkbox" ${at} data-g="dia" ${g.dia ? 'checked' : ''} /> Ø zone</label>` : ''}
        ${spec.datum !== 'none' ? `<div class="mp-fields three">${[0, 1, 2].map((i) => `<label class="mp-field"><span>Datum ${i + 1}</span><select class="select" ${at} data-ref="${i}">${refOptions(g.refs[i] || '')}</select></label>`).join('')}</div>` : ''}`
    : `<div class="mp-fields three tol-fields">${field(`${at} data-k="nominal"`, c.nominal, 'Nominal', 'text')}${field(`${at} data-tol="0" placeholder="+0.2"`, tolFields(c)[0], 'Upper tolerance', 'text')}${field(`${at} data-tol="1" placeholder="-0.2"`, tolFields(c)[1], 'Lower tolerance', 'text')}</div>${limitsHtml(c)}${cad === null ? '' : `<div class="field-row muted-xs">CAD value ${cad.toFixed(3)} ${button('usecad', 'Use it')}</div>`}
        ${c.kind === 'distance' ? `<label class="mp-field"><span>Measured</span><select class="select" ${at} data-k="axis">${[['auto', 'Straight between them'], ['X', 'Along X'], ['Y', 'Along Y'], ['Z', 'Along Z'], ['3D', 'Point to point']].map(([v, t]) => `<option value="${v}" ${v === c.axis ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}`}
      <details><summary>Drawing text</summary><div class="mp-fields">${field(`${at} data-k="text"`, c.text, 'Drawing text', 'text')}</div></details>
      <div class="field-row space-between mt-sm"><label class="chk-inline"><input type="checkbox" ${at} data-k="reviewed" ${c.reviewed ? 'checked' : ''} /> Reviewed</label><span>${button('copychar', 'Copy')} ${button('delchar', 'Delete', '', 'btn-danger')}</span></div>`;
  }
  // One row like in a CALYPSO report: name, datums, nominal, upper and lower tolerance.
  function reportRow(c, bad, on) {
    const s = CHARS[c.kind]; const name = charName(c); const [up, low] = s.gdt ? [`${c.gdt.dia ? 'Ø' : ''}${c.gdt.value || '?'}${{ M: ' Ⓜ', L: ' Ⓛ', F: ' Ⓕ', T: ' Ⓣ' }[c.gdt.mod] || ''}`, ''] : tolFields(c);
    const on_ = [...c.features, ...c.features2].map((id) => featureById(project, id)?.name).join(', ') || (c.kind === 'formula' ? c.expr || 'no formula yet' : 'no feature yet'); const told = !c.balloon || new RegExp(`B0*${c.balloon}(?!\\d)`, 'i').test(name);
    return `<div class="mp-row cr-row" data-char="${c.id}" title="${esc(`${s.label} on ${on_}`)}"><span class="cr-icon">${s.symbol || s.code}</span><span class="cr-name"><span>${esc(name)}${told ? '' : ` <span class="muted-xs">balloon ${c.balloon}</span>`}</span>${bad.length ? `<span class="cr-todo" title="${esc(bad.join('. '))}">To do</span>` : ''}${rowTools('char', c.id, on)}</span>
      <span class="cr-ref">${s.gdt ? esc(c.gdt.refs.filter(Boolean).join(' | ')) : ''}</span><span class="cr-num">${s.gdt ? '' : esc(c.nominal || '–')}</span><span class="cr-num">${esc(up)}</span><span class="cr-num">${esc(low)}</span></div>`;
  }
  const prefillKind = (p = prefill) => { const kind = p?.gdt?.kind || (/angle/i.test(p?.dim_type) ? 'angle' : /rad/i.test(p?.dim_type) ? 'radius' : /dia|^$/i.test(p?.dim_type ?? '') ? 'diameter' : 'distance'); return CHARS[kind] ? kind : 'diameter'; };
  function prefillText() { // what the drawing or the balloon table says about the clicked balloon
    const p = prefill; const g = p?.gdt; const value = g ? `${CHARS[g.kind]?.symbol || ''} ${g.dia ? 'Ø' : ''}${g.value || ''}${g.mod ? ` (${g.mod})` : ''} ${(g.refs || []).filter(Boolean).join(' ')}` : `${p?.nominal || ''} ${p?.tolerance || ''}`;
    if (!value.trim() && !p?.text_on_drawing) return '<div class="muted-xs">Nothing could be read for it. Choose the type and type the values.</div>';
    return `<div class="muted-xs">${p.source === 'drawing' ? 'Read from the drawing' : 'From the balloon table'}: <b>${esc(value.trim() || p.text_on_drawing)}</b>${value.trim() && p.text_on_drawing ? ` (${esc(p.text_on_drawing)})` : ''}</div>`;
  }
  function charsHtml() {
    const list = [...project.characteristics].sort((a, b) => (a.balloon ?? 1e9) - (b.balloon ?? 1e9)); const open_ = current();
    return `<div class="mp-tools"><select class="select" id="mp-newkind"><option value="">+ New characteristic...</option>${kindOptions('')}</select></div>
      ${balloon ? `<div class="mp-bar"><b>Balloon ${balloon}</b> has no characteristic yet.${prefillText()}<div class="mp-fields"><label class="mp-field"><span>Type</span><select class="select" id="mp-balloonkind">${kindOptions(prefillKind())}</select></label></div><div class="mp-tools">${button('fromballoon', 'Create it', '', 'btn-primary')}${open_ && !open_.balloon ? button('giveballoon', `Give it to ${esc(charName(open_))}`) : ''}${button('noballoon', 'Not now')}</div></div>` : ''}
      ${csel.length > 1 ? `<div class="sel-line"><b>${csel.length} selected</b>${button('rowmenu', 'Actions ▾', `data-id="${csel[0]}" data-kind="char"`)}${button('unselectchars', 'Clear')}</div>` : ''}<div class="char-report"><div class="calm-list">${list.length ? '<div class="cr-row cr-head"><span></span><span class="cr-name">Name</span><span class="cr-ref">Datums</span><span class="cr-num">Nominal</span><span class="cr-num">+Tol</span><span class="cr-num">−Tol</span></div>' : ''}
      ${list.map((c) => { const bad = checkCharacteristic(project, c); const on = c.id === cur; const lit = on || csel.includes(c.id);
    return `<div class="mp-feature ${lit ? 'on' : ''} ${on ? 'open' : ''}" ${on || (lit && csel.length === 1) ? 'id="mp-open"' : ''}>${reportRow(c, bad, on)}
      ${on ? `${bad.length ? `<div class="mp-warn">${esc(bad.join('. '))}.</div>` : ''}${charDetail(c)}` : ''}</div>`; }).join('') || '<div class="muted-xs">No characteristics yet. You can also start from a balloon on the drawing.</div>'}</div></div>`;
  }
  function programHtml() {
    const o = options(); const names = plan && assignNames(plan); const errs = plan?.notes.filter((n) => n.level === 'error').length;
    if (strategy.id()) return strategy.html(); const ready = project.characteristics.filter((c) => !checkCharacteristic(project, c).length).length;
    return `${strategy.listHtml(measureQuery)}<hr class="sep" /><div class="label">Measuring program</div><div>${project.features.length} features, ${ready} of ${project.characteristics.length} characteristics complete.</div>
      <details><summary>Order, stylus and machine settings</summary><label class="mp-field"><span>Order of the features</span><select class="select" data-opt="order"><option value="auto">Shortest way</option><option value="list" ${o.order === 'list' ? 'selected' : ''}>As in the Features list</option></select></label>
        <label class="mp-field"><span>Model axis pointing up</span><select class="select" data-opt="up">${['+X', '-X', '+Y', '-Y', '+Z', '-Z'].map((a) => `<option ${a === o.up ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <div class="mp-fields">${SETTINGS.map(([k, t]) => field(`title="mm" data-opt="${k}" min="0"`, o[k], t)).join('')}</div></details>
      <button class="btn btn-primary mp-build" data-act="build" ${busy ? 'disabled' : ''}>${busy ? 'Building...' : 'Build measuring program'}</button><div id="mp-status" class="muted-xs"></div>
      ${!plan ? '' : `<div class="mp-result"><div><b>${plan.stats.features}</b> measured and <b>${plan.stats.constructed}</b> constructed features, <b>${plan.stats.points}</b> points, <b>${plan.stats.chars}</b> characteristics, ${(plan.stats.length / 1000).toFixed(1)} m of travel</div>
        <div class="mp-warn">Not proven on a machine. ${state.fixture?.size ? 'The part and the fixture in this CAD were checked for collisions, not other clamps, the probe head or the table.' : 'Only the part was checked for collisions, not fixtures, the probe head or the table.'} Simulate it in your CMM software and run it slowly first.</div>
        <label class="chk-inline"><input id="mp-moves" type="checkbox" ${show.travel ? 'checked' : ''} /> Show the travel between features in 3D</label>
        ${plan.notes.length ? `<details ${errs ? 'open' : ''}><summary>${plan.notes.length} thing(s) to check</summary><div class="list-stack">${plan.notes.map((n) => `<div class="list-card issue-${n.level}"><div class="list-card-sub">${n.who ? `<b>${esc(n.who)}</b>: ` : ''}${esc(n.message)}</div></div>`).join('')}</div></details>` : ''}
        <details><summary>Names in the CMM program</summary>${plan.chars.map((c) => `<div class="muted-xs"><b>${esc(names.chars.get(c))}</b>: ${esc(c.features.map((f) => names.features.get(f)).join(', '))}${c.refs?.length ? ` | ${c.refs.join(' ')}` : ''}</div>`).join('')}</details>
        <div class="action-stack"><button data-act="dmis" class="btn btn-accent">Download CMM program (DMIS)</button><button data-act="csv" class="btn">Download names and limits (CSV)</button></div></div>`}${remember ? `<hr class="sep" /><div class="label">Project file</div><div class="muted-xs">Features, paths and characteristics are saved in this browser. Save a file to keep or share them.</div>
      <div class="field-row mt-sm">${button('savefile', 'Save project')}<label class="btn btn-xs">Load project<input id="mp-load" type="file" accept=".json" hidden /></label></div>` : ''}`;
  }
  let measureQuery = '';
  const strategy = createStrategy({
    scene, camera, renderer, state, esc, field, button, draw, clear, drawOn, toast, pick, info, mesh, modelSize, groupFor, shapeOf, pathsOf, addPath, options,
    project: () => project, active: () => activeTab() === 'program' && Boolean(project && modelId()), icon: (t) => ICON[t], frame: () => tryFrame(project).frame, planOptions: () => ({ ...options(), explicit: true, meshTol: MESH_TOL[quality()] || 0.3 }),
    render: () => render(), renderNow: () => { const was = pressing; pressing = false; render(); pressing = was; }, changed: () => changed(), scrollTop: () => { panel.program.scrollTop = 0; }, setQuery: (q) => { measureQuery = q; render(); },
    makeFace: (fid) => makeFrom(splitFeatures([fid], info)[0]),
    pathMoved: (f, p) => { // a circle or line feature is where its path is
      if (f.type === 'circle' && p.type === 'circle') f.at.s = p.s; else if (f.type === 'line' && p.type === 'curve') { [f.at.a] = p.pts; f.at.b = p.pts[p.pts.length - 1]; } else { changed(); return; }
      f.geometry = measuredGeometry(mesh(), groupFor(f), f.type, f.at); resync(f.id); changed();
    },
  });
  const systems = createSystems({ scene, esc, field, button, toast, clear, draw, label, modelSize, project: () => project, changed: () => changed(), render: () => render(), syncLink, stopTool: () => stop(), shape: (f) => { const g = groupFor(f); return g && shapeOf(g); }, pointFit: zeissFit, done: (id) => { if (!zeissBack) return; zeissBack = false; if (id) { zeiss.frameId = id; openZeiss(); } } });
  const card = document.createElement('div'); card.className = 'nominal-card hidden'; renderer.domElement.parentElement.append(card); let folded = false;
  card.addEventListener('click', (e) => { if (e.target.closest('button')) { folded = !folded; showCard(); } });
  function showCard() { // the nominal values of the feature that was chosen last, on the 3D view
    const tab = activeTab(); const id = !project || !modelId() ? null : tab === 'program' ? strategy.id() : tab === 'features' && !found ? sel[sel.length - 1] : null; const f = (id && featureById(project, id)) || (tab === 'features' && tool?.kind === 'new' && (() => { const { items } = draft(); return items.length === 1 ? { ...items[0], id: '', name: tool.name || `New ${typeName(items[0].type).toLowerCase()}` } : null; })()); card.classList.toggle('hidden', !f); if (!f) return;
    card.innerHTML = `<div class="field-row space-between"><b>${esc(f.name)}</b><button class="btn btn-xs" type="button" aria-label="${folded ? 'Show' : 'Hide'} the nominal values">${folded ? '+' : '–'}</button></div>${folded ? '' : systems.nominals(f)}`;
  }
  const HTML = { features: featuresHtml, chars: charsHtml, program: programHtml };

  // A click on a button must not be lost because leaving a text box redraws the panel first.
  let pressing = false; let late = false;
  window.addEventListener('pointerdown', () => { pressing = true; }, true);
  const released = () => setTimeout(() => { pressing = false; if (late) { late = false; render(); } }, 0);
  window.addEventListener('pointerup', released, true); window.addEventListener('pointercancel', released, true);
  let told = ''; let toldIds = ''; // the characteristics that were selected last, so that their callouts are selected too
  function tellChars() {
    const now = cur ? [current()] : csel.map((id) => project.characteristics.find((c) => c.id === id)); const ids = now.map((c) => c.id).join();
    const list = now.map((c) => calloutKey(project.characteristics, c)); const key = list.join(); if (key === told && ids === toldIds) return;
    const other = ids !== toldIds; told = key; toldIds = ids; onSelectChars?.(list, other, [...new Set(now.map((c) => c.balloon))]); // not other: the same ones got another number
  }
  function render() {
    if (pressing) { late = true; return; }
    for (const [k, id] of [['features', 'features-count'], ['characteristics', 'chars-count']]) { const el = document.getElementById(id); if (el) el.textContent = project?.[k].length || 0; }
    const tab = activeTab(); if (!tab) { if (tool) stop(); redraw(); return; }
    const root = panel[tab];
    if (!modelId()) { clear(layer); clear(moves); clear(ghost); root.innerHTML = '<span class="muted-xs">Open a STEP model first</span>'; return; }
    if (!state.triRanges) { root.innerHTML = '<span class="muted-xs">Load the model again to use this panel</span>'; return; }
    if (projectId !== modelId()) return; // still opening
    sel = sel.filter((id) => featureById(project, id)); csel = csel.filter((id) => project.characteristics.some((c) => c.id === id)); if (cur && !current()) cur = null; tellChars();
    const opened = [...root.querySelectorAll('details')].map((d) => d.open); const scroll = root.scrollTop;
    const focus = root.contains(document.activeElement) ? [...root.querySelectorAll('input, select, button')].indexOf(document.activeElement) : -1;
    root.innerHTML = HTML[tab]();
    const now = root.querySelectorAll('details'); if (now.length === opened.length) now.forEach((d, i) => { d.open = opened[i]; });
    root.scrollTop = scroll; if (focus >= 0) root.querySelectorAll('input, select, button')[focus]?.focus({ preventScroll: true });
    renderer.domElement.style.cursor = tool || (tab === 'features' && systems.slot()) || (tab === 'program' && strategy.tool()) ? 'crosshair' : ''; redraw();
  }
  const reveal = () => setTimeout(() => document.getElementById('mp-open')?.scrollIntoView({ block: 'nearest' }), 0);
  function openChar(c) { cur = c?.id || null; csel = []; slot = c?.features.length && CHARS[c.kind].two && !c.features2.length ? 2 : 1; stop(); picks = []; if (activeTab() !== 'chars') switchTab('chars'); render(); reveal(); }
  function showChar(...list) { stop(); picks = []; cur = null; csel = list.map((c) => c.id); if (activeTab() !== 'chars') switchTab('chars'); render(); if (list.length === 1) reveal(); else setTimeout(() => panel.chars.querySelector(`[data-char="${list[0].id}"]`)?.scrollIntoView({ block: 'nearest' }), 0); } // selected, but not open
  function openFeature(id) { if (activeTab() !== 'features') switchTab('features'); stop(); picks = []; sel = [id]; edit = id; render(); setTimeout(() => panel.features.querySelector('.mp-feature.open')?.scrollIntoView({ block: 'nearest' }), 0); }
  const defaults = (kind) => (CHARS[kind].gdt && (CHARS[kind].datum === 'required' || kind === 'position') ? Object.keys(project.datums).sort().slice(0, kind === 'position' ? 3 : 1) : []);
  function createChar(kind, extra = {}) {
    const c = newCharacteristic(project, kind, extra); if (c.gdt && !extra.gdt) c.gdt.refs = defaults(kind);
    if (!c.gdt && !c.nominal) useCad(c); save(); onChange(); syncLink(c); plan = null; openChar(c); return c;
  }

  // Makes the characteristic of the clicked balloon from what is known about it.
  function fromBalloon(extra = {}) {
    const p = prefill; const kind = document.getElementById('mp-balloonkind')?.value || prefillKind(); const g = CHARS[kind].gdt ? p?.gdt : null; const n = balloon; balloon = null;
    return createChar(kind, { ...extra, balloon: n, nominal: p?.nominal || '', tolerance: p?.tolerance || '', text: p?.text_on_drawing || '', ...(g ? { gdt: { value: g.value || '', dia: Boolean(g.dia), mod: g.mod || null, refs: g.refs || [] } } : {}) });
  }
  // Puts values read from the drawing into the characteristic of a balloon. False when it has none yet.
  async function fillBalloon(n) {
    await select(n); const c = project?.characteristics.find((x) => x.balloon === n); if (!c) return false;
    const p = await apiJson(`/api/pdf/prefill/${n}`); const row = p.row || {}; const g = p.gdt_guess; const text = row.text_on_drawing || '';
    if (!text) return true;
    const mine = CHARS[c.kind];
    if (g || row.gdt) { const kind = g && CHARS[g.kind] ? g.kind : mine.gdt ? c.kind : null; if (kind) { c.kind = kind; const v = g || {}; c.gdt = { value: v.value || (/\d*\.?\d+/.exec(row.tolerance || '') || [''])[0], dia: v.dia ?? /Ø/.test(row.tolerance), mod: v.mod || (/\(([MLFT])\)/.exec(text) || [])[1] || null, refs: v.refs || (text.match(/\b[A-HJKNQRU-WYZ]\b(?!\))/g) || []).slice(0, 3) }; if (CHARS[kind].datum === 'none') c.gdt.refs = []; } }
    else if (row.nominal) { if (mine.gdt) c.kind = prefillKind(row); c.nominal = row.nominal; c.tolerance = row.tolerance || ''; }
    if (!CHARS[c.kind].two) c.features2 = [];
    c.text = text; syncLink(c); changed(); return true;
  }
  // Ties a balloon to a feature (id), and makes its characteristic first when there is none. Without an id the user picks it next.
  async function linkBalloon(n, id) {
    await select(n);
    const c = project.characteristics.find((x) => x.balloon === n);
    if (!c) return void fromBalloon(id ? { features: [id] } : { features: [] });
    if (id) { c.features = [...new Set([...c.features, id])]; syncLink(c); plan = null; save(); onChange(); }
    openChar(c);
  }

  // ---------------------------------------------------------------- deleting and copying
  const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`; const names = (l, of) => `${l.slice(0, 4).map(of).join(', ')}${l.length > 4 ? ' and more' : ''}`;
  async function deleteFeatures(ids) {
    const r = removal(project, ids); if (!r.features.length) return; const more = r.features.filter((f) => !ids.includes(f.id)); const lines = [];
    if (more.length) lines.push(`Constructed from ${ids.length > 1 ? 'them' : 'it'}, so also deleted: ${names(more, (f) => f.name)}.`);
    if (r.chars.length) lines.push(`${many(r.chars.length, 'characteristic')} also deleted: ${names(r.chars, charLabel)}.`);
    if (r.shorter.length) lines.push(`${many(r.shorter.length, 'characteristic')} kept on the other features: ${names(r.shorter, charLabel)}.`);
    if (r.datums.length) lines.push(`Datum ${r.datums.join(', ')} will no longer be set.`); if (r.systems.length) lines.push(`Coordinate system deleted: ${names(r.systems, (x) => x.name)}.`);
    const mine = project; if (lines.length && !(await ask(`Delete ${ids.length > 1 ? many(ids.length, 'feature') : featureById(project, ids[0]).name}?`, lines, 'Delete'))) return; if (mine !== project) return;
    const gone = new Set(r.features.map((f) => f.id)); const drop = new Set(r.chars); stop();
    r.datums.forEach((l) => setDatum(l, null));
    project.features = project.features.filter((f) => !gone.has(f.id)); project.paths = project.paths.filter((p) => !gone.has(p.featureId)); project.characteristics = project.characteristics.filter((c) => !drop.has(c));
    r.chars.forEach((c) => { if (c.balloon) syncLink(null, c.balloon); });
    r.shorter.forEach((c) => { c.features = c.features.filter((x) => !gone.has(x)); syncLink(c); });
    if (r.systems.length) { project.systems = project.systems.filter((x) => !r.systems.includes(x)); if (!project.systems.some((x) => x.id === project.system)) project.system = null; }
    sel = sel.filter((x) => !gone.has(x)); changed();
  }
  async function deleteChars(ids) {
    const l = project.characteristics.filter((c) => ids.includes(c.id)); if (!l.length) return; const mine = project;
    if (l.length > 1 && !(await ask(`Delete ${l.length} characteristics?`, [`${names(l, charLabel)}. Their features stay.`], 'Delete'))) return; if (mine !== project) return;
    project.characteristics = project.characteristics.filter((c) => !l.includes(c)); l.forEach((c) => { if (c.balloon) syncLink(null, c.balloon); }); if (ids.includes(cur)) cur = null; csel = []; changed();
  }
  const copyChar = (c) => { const { id, ...x } = structuredClone(c); createChar(c.kind, { ...x, balloon: null, name: '' }); };
  function copyFeature(f) { // the same construction, circle, line or point once more
    const { id, name, hidden, nth, ...x } = structuredClone(f); const made = addFeature(project, { ...x, kind: f.type, name: freeName(project, f.type) });
    for (const p of pathsOf(f.id)) { const { id: q, name: r, featureId, ...rest } = structuredClone(p); addPath(made.id, rest); } sel = [made.id]; changed();
  }
  const focusOn = (q) => setTimeout(() => { const e = document.querySelector(q); const more = e?.closest('details'); if (more) more.open = true; e?.scrollIntoView({ block: 'nearest' }); e?.focus(); e?.select?.(); }, 0);

  // ---------------------------------------------------------------- right-click menus
  const charKinds = (ids) => kindsFor(ids).map((k) => ({ label: CHARS[k].label, icon: CHARS[k].symbol, run: () => { const two = CHARS[k].two; createChar(k, { features: two ? [ids[0]] : [...ids], features2: two ? [ids[1]] : [], balloon: null }); } }));
  function featureItems(ids) {
    const fs = ids.map((id) => featureById(project, id)); const f = fs.length === 1 ? fs[0] : null; const letter = f && datumOn(f.id);
    const used = project.characteristics.filter((c) => [...c.features, ...c.features2].some((x) => ids.includes(x))); const gs = ids.map(geo);
    const fits = project.characteristics.filter((c) => !CHARS[c.kind].calc && !CHARS[c.kind].two && gs.every((g) => g && CHARS[c.kind].on.includes(g.kind)) && ids.some((x) => !c.features.includes(x)));
    const show = (l) => { l.forEach((x) => { delete x.hidden; }); }; const lined = fs.filter((x) => x.op || x.at || pathsOf(x.id).length); const faces = [...new Set(ids.flatMap((id) => rootFaces(project, id)))];
    return [{ head: f ? f.name : `${fs.length} features` },
      f && { label: 'Edit', icon: '⚙', run: () => openFeature(f.id) },
      f && { label: 'Rename', icon: '✎', key: 'F2', run: () => { openFeature(f.id); focusOn('[data-fname]'); } },
      faces.length && { label: 'Zoom to', icon: '⌕', run: () => zoomToFaces(faces) },
      '-',
      { label: 'New characteristic', icon: '⌖', sub: charKinds(ids) },
      fits.length && { label: 'Add to characteristic', sub: fits.slice(0, 40).map((c) => ({ label: `${charLabel(c)} (${charName(c)})`, run: () => { c.features = [...new Set([...c.features, ...ids])]; syncLink(c); plan = null; save(); onChange(); openChar(c); } })) },
      used.length && { label: 'Go to its characteristic', sub: used.slice(0, 40).map((c) => ({ label: charLabel(c), run: () => showChar(c) })) },
      { label: 'Construct from', icon: '✚', sub: possibleConstructions(project, ids).map((o) => ({ label: constructLabel(o), icon: ICON[o.kind], run: () => { chosenNow(construct(project, o)); showFeatures(); changed(); } })) },
      ids.length < 4 && { label: ids.length > 1 ? 'Coordinate system from these' : 'Coordinate system from it', icon: '⊹', run: () => { sel = []; showFeatures(); systems.create(ids); } },
      f && { label: letter ? `Datum ${letter}` : 'Make it a datum', sub: [letter && { label: 'Not a datum', run: () => labelDatum(f.id, '') }, { label: 'Custom text...', run: () => customDatum(f.id) }, '-', ...datumLabels().map((l) => { const other = otherOn(l, f.id); return { label: `Datum ${l}${other ? ` (now ${other.name})` : ''}`, checked: l === letter, run: () => labelDatum(f.id, l) }; })] },
      '-',
      f && !f.op && { label: 'Measuring strategy', icon: '∿', run: () => act.strategy({ id: f.id }) },
      f && !f.op && { label: 'Add a path', sub: pathKinds(f.type).map((k) => ({ label: PATHS[k].label, run: () => act.draw({ id: f.id, kind: k }) })) },
      f && !f.op && !f.at && { label: 'Change its faces', run: () => { select1([f.id]); act.faces({ id: f.id }); } },
      f && (f.op || f.at) && { label: 'Duplicate', icon: '⧉', run: () => { showFeatures(); copyFeature(f); } },
      f && ['move', 'rotate'].includes(f.op) && { label: 'Repeat at the same step', run: () => { showFeatures(); act.repeat({ id: f.id }); } },
      lined.length && { label: lined.every((x) => x.hidden) ? 'Show its lines' : 'Hide its lines', run: () => { if (lined.every((x) => x.hidden)) show(lined); else { lined.forEach((x) => { x.hidden = true; }); sel = sel.filter((x) => !ids.includes(x)); } changed(); } },
      lined.length && { label: 'Show only this', run: () => { project.features.forEach((x) => { if (ids.includes(x.id)) delete x.hidden; else x.hidden = true; }); changed(); } },
      project.features.some((x) => x.hidden) && { label: 'Show all', run: () => { show(project.features); changed(); } },
      '-', { label: fs.length > 1 ? `Delete ${fs.length} features` : 'Delete', icon: '✕', key: 'Del', danger: true, run: () => { deleteFeatures(ids); } }];
  }
  function charItems(ids) {
    const l = project.characteristics.filter((c) => ids.includes(c.id)); const c = l.length === 1 ? l[0] : null; const fs = [...new Set(l.flatMap((x) => [...x.features, ...x.features2]))].filter((x) => featureById(project, x)); const faces = [...new Set(fs.flatMap((x) => rootFaces(project, x)))]; const ok = l.every((x) => x.reviewed !== false);
    const edit = (q) => { if (cur !== c.id || activeTab() !== 'chars') openChar(c); focusOn(q); }; const spec = c && CHARS[c.kind];
    return [{ head: c ? `${charLabel(c)} (${charName(c)})` : `${l.length} characteristics` },
      c && { label: 'Edit', icon: '✎', run: () => { if (cur !== c.id || activeTab() !== 'chars') openChar(c); else reveal(); } },
      c && { label: c.balloon ? 'Change balloon number' : 'Give it a balloon number', icon: '①', run: () => edit('[data-k=balloon]') },
      c && { label: 'Rename', key: 'F2', run: () => edit('[data-k=name]') },
      c && { label: spec.gdt ? 'Change the tolerance' : 'Change nominal and tolerance', run: () => edit(spec.gdt ? '[data-g=value]' : '[data-k=nominal]') },
      c && !spec.gdt && cadValue(project, c) !== null && { label: `Use the CAD value (${cadValue(project, c).toFixed(3)})`, run: () => { useCad(c); syncLink(c); changed(); } },
      '-',
      c?.balloon && showOnDrawing && { label: 'Show on the drawing', icon: '▤', run: () => showOnDrawing(c.balloon) },
      c && showCallout && { label: 'Go to its callout', run: () => showCallout(c) },
      faces.length && { label: 'Zoom to its features', icon: '⌕', run: () => zoomToFaces(faces) },
      fs.length && { label: fs.length > 1 ? 'Select its features' : 'Go to its feature', run: () => select1(fs) },
      '-',
      { label: ok ? 'Mark as not reviewed' : 'Mark as reviewed', icon: ok ? '' : '✓', run: () => { l.forEach((x) => { x.reviewed = !ok; syncLink(x); }); changed(); } },
      c && { label: 'Duplicate', icon: '⧉', run: () => copyChar(c) },
      '-', { label: l.length > 1 ? `Delete ${l.length} characteristics` : 'Delete', icon: '✕', key: 'Del', danger: true, run: () => { deleteChars(l.map((x) => x.id)); } }];
  }
  const showFeatures = () => { if (activeTab() !== 'features') switchTab('features'); };
  function select1(ids) { showFeatures(); stop(); picks = []; sel = [...ids]; render(); setTimeout(() => panel.features.querySelector(`[data-sel="${ids[ids.length - 1]}"]`)?.scrollIntoView({ block: 'nearest' }), 0); }
  const placeItems = () => [{ label: 'New feature', icon: '+', sub: Object.entries(NEW).map(([k, [t]]) => ({ label: t, icon: ICON[k], run: () => startNew(k) })) }];
  const generalItems = () => [...placeItems(), { label: 'Construct', icon: '✚', sub: Object.keys(RECIPES).map((g) => ({ label: g, sub: recipeItems(g) })) }, '-', { label: 'Find features automatically', run: () => { showFeatures(); findAll(); } }, project.features.some((x) => x.hidden) && { label: 'Show all', run: () => { project.features.forEach((x) => { delete x.hidden; }); changed(); } },
    project.features.length && { label: 'Select all features', run: () => select1(project.features.map((f) => f.id)) }, (sel.length || picks.length) && { label: 'Clear the selection', key: 'Esc', run: () => { sel = []; picks = []; render(); } }];
  const newCharItems = () => Object.entries(CHARS).map(([k, c]) => ({ label: c.label, icon: c.symbol, run: () => createChar(k) }));
  function menu(kind, id, x, y) { // also for callouts that other parts of the app draw
    if (!project || projectId !== modelId()) return;
    if (kind === 'feature') { if (!featureById(project, id)) return; const ids = sel.includes(id) ? [...sel] : [id]; if (!sel.includes(id) && activeTab() === 'features' && !tool) { sel = [id]; render(); } showMenu(x, y, featureItems(ids)); }
    if (kind === 'char') { if (!project.characteristics.some((c) => c.id === id)) return; const ids = csel.includes(id) ? [...csel] : [id]; if (!csel.includes(id) && csel.length) { csel = []; render(); } showMenu(x, y, charItems(ids)); }
  }
  async function menuOnModel(e) {
    if (!project || projectId !== modelId() || !state.triRanges) return; const hit = pick(e); if (hit) await loadFaces([hit.fid]);
    if (activeTab() === 'program' && strategy.tool()) { showMenu(e.clientX, e.clientY, [['curve', 'scurve', 'points'].includes(strategy.tool()) && { label: 'Finish', key: 'Enter', run: act['st-finish'] }, { label: 'Undo point', run: act['st-undo'] }, { label: 'Cancel', key: 'Esc', run: act['st-cancel'] }]); return; }
    if (tool) { showMenu(e.clientX, e.clientY, [(['new', 'faces'].includes(tool.kind) || (tool.kind === 'build' && !tool.n)) && { label: tool.kind === 'new' ? 'Create' : 'Finish', key: 'Enter', run: finish }, pts.length && { label: 'Undo point', run: act.undo }, { label: 'Cancel', key: 'Esc', run: act.stop }]); return; }
    const f = nearFeature(e) || (hit && featureOfFace(hit.fid)); if (f) { menu('feature', f.id, e.clientX, e.clientY); return; }
    if (!hit) { showMenu(e.clientX, e.clientY, generalItems()); return; }
    const list = picks.includes(hit.fid) ? [...picks] : [hit.fid]; const groups = splitFeatures(list, info); const slotGroup = asSlot(list);
    const make = () => { const made = slotGroup ? [addFeature(project, { type: 'slot', kind: 'slot', faces: slotGroup.faces, geometry: slotGroup.geometry })] : groups.map(makeFrom).filter(Boolean); picks = []; return made.map((x) => x.id); };
    const title = slotGroup ? 'slot' : groups.length > 1 ? `${groups.length} features` : `${typeName(groups[0].type).toLowerCase()}${groups[0].dia ? ` Ø${fmt(groups[0].dia)}` : ''}`; const type = slotGroup ? 'slot' : groups[0].type;
    showMenu(e.clientX, e.clientY, [{ head: list.length > 1 ? `${list.length} faces` : `Face ${hit.fid}` }, { label: `Create ${title}`, icon: ICON[type], run: () => { const ids = make(); select1(ids); changed(); } },
      (slotGroup || groups.length === 1) && { label: 'Create it with a characteristic', icon: '⌖', sub: Object.keys(CHARS).filter((k) => !CHARS[k].two && CHARS[k].on.includes(type)).map((k) => ({ label: CHARS[k].label, icon: CHARS[k].symbol, run: () => { const ids = make(); createChar(k, { features: ids }); } })) },
      { label: 'Zoom to', icon: '⌕', run: () => zoomToFaces(list) }, '-', ...generalItems()]);
  }
  { // a right-click opens the menu; dragging with the right button still moves the view
    let down = null; const dom = renderer.domElement;
    dom.addEventListener('pointerdown', (e) => { down = e.button === 2 ? [e.clientX, e.clientY] : null; }, true); dom.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointerup', (e) => { const d = down; down = null; if (e.button !== 2 || !d || e.defaultPrevented || Math.hypot(e.clientX - d[0], e.clientY - d[1]) > 4) return; menuOnModel(e).catch((x) => toast(x.message, 'err')); });
  }
  for (const root of Object.values(panel)) {
    root.addEventListener('contextmenu', (e) => {
      if (!project || projectId !== modelId() || e.target.closest('input, textarea')) return; e.preventDefault(); const [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : (() => { const b = e.target.getBoundingClientRect(); return [b.left + 20, b.top + 20]; })();
      const box = e.target.closest('.mp-feature'); const f = box?.querySelector('[data-sel]'); const c = box?.querySelector('[data-char]');
      if (f) menu('feature', f.dataset.sel, x, y); else if (c) menu('char', c.dataset.char, x, y); else if (activeTab() === 'features' && !found && !finding) showMenu(x, y, generalItems());
      else if (activeTab() === 'chars') showMenu(x, y, [{ label: 'New characteristic', icon: '⌖', sub: newCharItems() }, project.characteristics.length && { label: 'Select all', run: () => { csel = project.characteristics.map((q) => q.id); render(); } }, csel.length && { label: 'Clear the selection', run: () => { csel = []; render(); } }]);
    });
  }

  // ---------------------------------------------------------------- actions
  const act = {
    recipes: (d) => { const b = document.querySelector(`[data-act="recipes"][data-group="${d.group}"]`).getBoundingClientRect(); showMenu(b.left, b.bottom + 2, recipeItems(d.group)); },
    way: (d) => {
      const was = making?.was || tool?.was || []; if (d.way === 'find') { stop(); findAll(); return; } if (d.way === 'zeiss') { openZeiss(); return; }
      if (d.way === 'build') { stop(); picks = []; making = { was }; sel = was.filter((id) => featureById(project, id)); render(); } else { sel = making ? [...sel] : was; startNew(); }
    },
    editfeature: (d) => { if (edit === d.id) { edit = null; render(); } else openFeature(d.id); }, editchar: (d) => { if (cur === d.id) showChar(current()); else openChar(project.characteristics.find((c) => c.id === d.id)); },
    rowmenu: (d) => { const b = document.querySelector(`.tab-panel.active [data-act="rowmenu"][data-id="${d.id}"]`).getBoundingClientRect(); menu(d.kind || 'feature', d.id, b.left, b.bottom + 2); },
    newfeature: () => startNew(), newcreate: () => createNew(), newnext: () => createNew(true),
    ...strategy.act, ...systems.act, sysfrom: () => { const ids = [...sel]; sel = []; systems.create(ids); }, strategy: (d) => { stop(); if (activeTab() !== 'program') switchTab('program'); strategy.open(d.id); }, draw: (d) => { act.strategy(d); strategy.start(d.kind); },
    stop: () => { stop(); render(); }, finish, undo: () => { pts.pop(); render(); },
    unpick: () => { picks = []; render(); }, unselect: () => { sel = []; render(); },
    zeisssys: () => { zeissOpen = false; zeissBack = true; clear(ghost); systems.create(); }, zeissadd: addZeiss, zeissclose: () => { zeissOpen = false; clear(ghost); render(); }, zeissother: () => askZmp(), zeissshow: (d) => showZeiss(zeiss.items[d.i]), 'st-zeiss': (d) => zeissFor(featureById(project, d.id)), 'st-zeissall': openZeiss,
    find: () => { findAll(); }, addfound: addFound, closefound: () => { found = null; render(); }, more: () => { limit += 500; render(); },
    openfound: (d) => { found.open[d.kind] = !found.open[d.kind]; found.last = null; render(); },
    zoomfound: (d) => { found.last = found.items[d.i]; zoomToFaces(found.items[d.i].faces); }, onlypattern: (d) => { found.items.forEach((x) => { x.on = false; }); found.patterns[d.i].items.forEach((x) => { x.on = true; }); render(); },
    faces: (d) => { stop(); tool = { kind: 'faces', fid: d.id, faces: [...featureById(project, d.id).faces] }; picks = tool.faces; render(); },
    repeat: (d) => { // 2nd, 3rd... copy: same start, a multiple of the first step
      const f = featureById(project, d.id); const alike = project.features.filter((x) => x.op === f.op && x.from.join() === f.from.join()); const k = Math.max(1, ...alike.map((x) => x.nth || 1)) + 1; const step = f.nth || 1;
      const c = construct(project, { op: f.op, from: f.from, params: Object.fromEntries(Object.entries(f.params).map(([q, v]) => [q, (v / step) * k])) }); c.nth = k; chosenNow(c); changed();
    },
    construct: (d) => { making = null; chosenNow(construct(project, possibleConstructions(project, sel)[d.i])); changed(); },
    newchar: (d) => { const two = CHARS[d.kind].two; createChar(d.kind, { features: two ? [sel[0]] : [...sel], features2: two ? [sel[1]] : [], balloon: null }); },
    zoom: (d) => { const faces = rootFaces(project, d.id); if (faces.length) zoomToFaces(faces); },
    delfeature: (d) => { deleteFeatures(d.id ? [d.id] : [...sel]); }, unselectchars: () => { csel = []; render(); },
    drop: (d) => { const c = current(); c[d.key] = c[d.key].filter((x) => x !== d.id); syncLink(c); changed(); },
    usecad: () => { useCad(current()); syncLink(current()); changed(); },
    copychar: () => { copyChar(current()); },
    delchar: () => { deleteChars(csel.length > 1 ? [...csel] : [cur]); },
    fromballoon: () => fromBalloon(),
    giveballoon: () => { const c = current(); c.balloon = balloon; balloon = null; syncLink(c); changed(); }, noballoon: () => { balloon = null; render(); },
    savefile: () => download(`${stem()}.cadproject.json`, JSON.stringify({ model: fileId(), project }, null, 1), 'application/json'),
    build, dmis: () => download(`${stem()}.dmi`, toDmis(plan, assignNames(plan), stem()), 'text/plain'), csv: () => download(`${stem()}_characteristics.csv`, toCsv(plan, assignNames(plan)), 'text/csv'),
  };
  function edited(el) {
    const d = el.dataset; const n = Number(el.value); const c = current();
    if (strategy.edited(el) || systems.edited(el)) return;
    if (el.id === 'mp-find') { query = el.value; render(); return; }
    if (el.id === 'mp-load') { loadFile(el.files[0]); return; }
    if (d.zeiss) { const z = zeiss; if (d.zeiss === 'all') z.items.forEach((x) => { x.on = Boolean(x.make) && el.checked; }); else if (d.zeiss === 'one') z.items[d.i].on = el.checked; else if (d.zeiss === 'most') { if (n >= 3) z.most = Math.min(2000, Math.round(n)); } else { z.frameId = el.value; replaceZeiss(); return; } render(); return; }
    if (d.found) { found.items[d.found].on = el.checked; render(); return; }
    if (d.foundkind) { shownFound().filter((x) => x.kind === d.foundkind).forEach((x) => { x.on = el.checked; }); render(); return; }
    if (d.limit) { found[d.limit] = el.value === '' || !Number.isFinite(n) ? '' : n; render(); return; }
    if (d.pattern) { found.patterns[d.pattern].on = el.checked; if (el.checked) found.patterns[d.pattern].items.forEach((x) => { x.on = true; }); render(); return; }
    if (d.insert) { if (el.value) { c.expr = `${c.expr || ''}${/[\w)]\s*$/.test(c.expr || '') ? ' + ' : ''}${el.value}`; useCad(c); changed(); } return; }
    if (el.id === 'mp-moves') { bar.set('travel', el.checked); return; }
    if (el.id === 'mp-newkind') { if (el.value) createChar(el.value, balloon ? { balloon } : {}); balloon = null; return; }
    if (d.opt) { project.options[d.opt] = ['up', 'order'].includes(d.opt) ? el.value : n; changed(); return; }
    if (d.fname) { const f = featureById(project, d.fname); const v = el.value.trim(); if (v && !project.features.some((x) => x !== f && x.name === v)) { inFormulas(`${f.name}.`, `${v}.`); f.name = v; } else toast(v ? 'Another feature has that name' : 'A feature needs a name', 'err'); changed(); return; }
    if (d.datum) { if (el.value === CUSTOM) customDatum(d.datum); else labelDatum(d.datum, el.value); return; }
    if (d.new) { if (d.new === 'name') tool.name = el.value.trim(); else { tool.type = el.value; pts = []; if (SPOTS.includes(el.value)) picks = []; } render(); return; }
    if (d.section) { editSection(featureById(project, d.id), d.section, el); return; }
    if (d.param) { if (el.tagName === 'SELECT') featureById(project, d.id).params[d.param] = el.value; else if (el.value !== '' && Number.isFinite(n)) featureById(project, d.id).params[d.param] = n; resync(d.id); changed(); return; }
    if (d.addto) { const old = slot; slot = d.addto === 'features2' ? 2 : 1; if (el.value) fill(c, el.value); else slot = old; return; }
    if (d.c && c) {
      const was = c.balloon; const called = charName(c);
      if (d.g) c.gdt[d.g] = d.g === 'dia' ? el.checked : el.value.trim() || (d.g === 'mod' ? null : '');
      else if (d.ref) { if (el.value === CUSTOM) { customRef(c, Number(d.ref)); return; } setRef(c, Number(d.ref), el.value); }
      else if (d.k === 'kind') { c.kind = el.value; if (CHARS[c.kind].gdt) c.gdt ||= { value: '', dia: c.kind === 'position', mod: null, refs: defaults(c.kind) }; if (CHARS[c.kind].datum === 'none') c.gdt.refs = []; if (!CHARS[c.kind].two) c.features2 = []; else if (c.features.length > 1) { c.features2 = [c.features[1]]; c.features = [c.features[0]]; } if (CHARS[c.kind].calc) { c.expr ??= ''; c.features = []; } slot = 1; }
      else if (d.tol) { const both = splitTolerance(el.value); const now = tolFields(c); now[d.tol] = el.value.trim(); if (now[d.tol] && !both && toFloat(now[d.tol].replace(/\s/g, '').replace(/[−–]/g, '-')) === null) toast('Type a number, like +0.2 or -0.1', 'err'); else c.tolerance = both ? joinTolerance(...both) : joinTolerance(...now); }
      else if (d.k === 'balloon') { c.balloon = Math.round(n) > 0 ? Math.round(n) : null; } // several may share one
      else { c[d.k] = d.k === 'reviewed' ? el.checked : el.value.trim(); if (d.k === 'expr' && !c.nominal) useCad(c); }
      if (charName(c) !== called) inFormulas(called, charName(c));
      syncLink(c, was); changed();
    }
  }
  function inFormulas(from, to) { // a new name follows into the formulas that use it
    const re = new RegExp(`(?<![\\w.])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${from.endsWith('.') ? '' : '(?![\\w.])'}`, 'gi');
    for (const c of project.characteristics) if (c.expr) c.expr = c.expr.replace(re, () => to);
  }
  const resync = (id) => { for (const c of project.characteristics) if ([...c.features, ...c.features2].includes(id)) syncLink(c); };
  async function loadFile(file) { // files from the first version's own Save project button
    try {
      const d = JSON.parse(await file.text()); if (d.project?.version !== 1 || !Array.isArray(d.project.features)) throw new Error('This is not a project file from this app');
      if (d.model !== fileId()) throw new Error(`This file belongs to another model (${String(d.model).split(':')[0]})`);
      project = { ...newProject(), ...d.project }; sel = []; cur = null; await loadFaces(project.features.flatMap((f) => f.faces || []));
      for (const [l, x] of Object.entries(project.datums)) setDatum(l, x.featureId); project.characteristics.forEach((c) => syncLink(c)); changed(); toast('Project loaded', 'ok');
    } catch (e) { toast(e.message, 'err'); }
  }
  let last = { id: '', t: 0 }; const twice = (id) => { const now = performance.now(); const yes = last.id === id && now - last.t < 400; last = { id: yes ? '' : id, t: now }; return yes; }; // the panel is drawn again after each click, so a real dblclick event would be lost
  // A tab opens with its plain list
  document.querySelectorAll('.tab[data-tab]').forEach((t) => t.addEventListener('click', () => { if (t.dataset.tab === 'features') { stop(); systems.close(); sel = []; picks = []; edit = null; } else if (t.dataset.tab === 'chars') { cur = null; csel = []; } else return; render(); }));
  for (const root of Object.values(panel)) {
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (b) { e.stopPropagation(); act[b.dataset.act]?.(b.dataset); return; }
      if (e.target.closest('input, select, label, summary, option')) return;
      const s = e.target.closest('[data-slot]'); if (s) { slot = Number(s.dataset.slot); render(); return; }
      const row = e.target.closest('[data-sel]'); if (row && activeTab() === 'features' && systems.slot() && systems.slot() !== 'spot') { systems.picked(featureById(project, row.dataset.sel), null); return; }
      if (row) {
        const id = row.dataset.sel; if (tool?.kind === 'build') { sel = toggle(sel, id); if (!tryBuild()) render(); return; } if (twice(id) && !tool && !making) { openFeature(id); return; }
        if (e.shiftKey && sel.length) { const rows = [...root.querySelectorAll('[data-sel]')].map((x) => x.dataset.sel); const [a, b] = [rows.indexOf(sel[sel.length - 1]), rows.indexOf(id)].sort((p, q) => p - q); sel = [...new Set([...sel, ...rows.slice(a, b + 1)])]; } else choose(id, e);
        render(); return;
      }
      const c = e.target.closest('[data-char]');
      if (c && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        const id = c.dataset.char; if (!csel.length && cur) csel = [cur]; const rows = [...root.querySelectorAll('[data-char]')].map((x) => x.dataset.char); const last = csel[csel.length - 1];
        if (e.shiftKey && last) { const [a, b] = [rows.indexOf(last), rows.indexOf(id)].sort((p, q) => p - q); csel = [...new Set([...csel, ...rows.slice(a, b + 1)])]; } else csel = toggle(csel, id); render(); return;
      }
      if (c) { const x = project.characteristics.find((q) => q.id === c.dataset.char); if (twice(x.id)) openChar(x); else if (csel.length === 1 && csel[0] === x.id) { csel = []; render(); } else showChar(x); }
    });
    root.addEventListener('change', (e) => edited(e.target));
    root.addEventListener('input', (e) => { if (e.target.dataset.st === 'at') strategy.edited(e.target); });
    new MutationObserver(() => { if (tool && !root.classList.contains('active') && !activeTab()) stop(); }).observe(root, { attributes: true, attributeFilter: ['class'] });
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => { stop(); picks = []; render(); }));

  // Runs after the model, the links or the datums change.
  function refresh() {
    if (!modelId()) { projectId = null; project = null; render(); return Promise.resolve(); }
    opening = (opening || Promise.resolve()).then(open).then((ok) => { if (ok !== false) render(); }).catch((e) => toast(e.message, 'err'));
    return opening;
  }
  async function select(n, open = false) { // a balloon was clicked on the drawing
    await refresh(); if (!project) return;
    const mine = project.characteristics.filter((x) => x.balloon === n); const [c] = mine;
    if (c) { balloon = null; if (open) openChar(c); else showChar(...mine); return; }
    balloon = n; prefill = null;
    try { const p = await apiJson(`/api/pdf/prefill/${n}`); prefill = p?.found ? { ...p.row, gdt: p.gdt_guess } : null; } catch { /* no balloon table */ }
    if (balloon !== n) return; if (activeTab() !== 'chars') switchTab('chars'); render(); panel.chars.scrollTop = 0;
  }
  const lineOf = (p, f) => { const g = groupFor(f); const s = g && shapeOf(g); return s ? pathLine(p, g, s.round, { patch: s.patch, geometry: f.geometry }) : []; };
  // A balloon was renumbered or deleted (to = null) on the drawing. False when there is nothing to change or the number is taken.
  function setBalloon(from, to = null) {
    const mine = project?.characteristics.filter((x) => x.balloon === from) || []; if (!mine.length || (to && project.characteristics.some((x) => x.balloon === to))) return false;
    mine.forEach((c) => { c.balloon = to; }); syncLink(to ? mine[0] : null, from); changed(); return true;
  }
  // Everything made in these panels, as plain JSON. loadData waits for the next refresh and never writes links.
  const saveData = () => (project && projectId === modelId() ? structuredClone(project) : null);
  const loadData = (data) => { pending = data ?? null; };
  const selectChar = async (id) => { await refresh(); const c = project?.characteristics.find((x) => x.id === id); if (c) showChar(c); };
  return { click, refresh, select, selectChar, menu, setBalloon, linkBalloon, fillBalloon, features: () => (project ? project.features.map((f) => ({ id: f.id, name: f.name })) : []), saveData, loadData, loadFile, settled: () => queue, drawing: () => Boolean(tool || (activeTab() === 'program' && strategy.tool())), resolved: () => (project ? resolveProject(project, lineOf) : null) };
}
