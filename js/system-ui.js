// Coordinate systems: the user names a primary, secondary and tertiary datum and puts the zero where they want it.
// Works for studio-ui.js, which owns the project and passes in what is needed (ctx). The arithmetic is in project-model.js.
import * as THREE from 'three';
import { showMenu } from './context-menu.js';
import { SYSTEM_DIR, SYSTEM_ZERO, add, cadValue, construct, dirToFrame, dot, featureById, len, newId, sub, systemById, systemFrame, systemFrom, toFrame, tryFrame, tryGeometry, unit } from './project-model.js';

const AXES = ['+X', '-X', '+Y', '-Y', '+Z', '-Z']; const ROLE = ['Primary', 'Secondary', 'Tertiary']; const COLOR = [0xf87171, 0x4ade80, 0x60a5fa]; const CSS = ['#f87171', '#4ade80', '#60a5fa'];
const HELP = ['The most important one, usually a flat face. It levels the part.', 'Turns the part. Choose a side face or an axis, or a hole.', 'Fixes what is left. With holes as second and third, the line between them turns the part.'];
const AXIS_PX = 44; // length of the axes on the screen
const n3 = (v) => { const s = v.toFixed(3); return Number(s) === 0 ? '0.000' : s; };

export function createSystems(ctx) {
  const { scene, esc, field, button, toast } = ctx; let editing = null; let slot = null; // slot: what the next click on the model fills
  const layer = new THREE.Group(); scene.add(layer);
  const P = () => ctx.project(); const cur = () => (editing && P() ? systemById(P(), editing) : null); const geo = (id) => tryGeometry(P(), id).geometry; const nameOf = (id) => featureById(P(), id)?.name || 'missing';
  const frameOf = (s) => { try { return { frame: systemFrame(P(), s) }; } catch (e) { return { error: e.message }; } };

  // Values that came from the CAD follow the system they are reported in.
  function follow(change) {
    const same = P().characteristics.filter((c) => ['x', 'y', 'z', 'distance'].includes(c.kind) && c.nominal !== '' && (() => { const v = cadValue(P(), c); return v !== null && Math.abs(v - Number(c.nominal)) < 0.0006; })());
    change(); const moved = same.filter((c) => { const v = cadValue(P(), c); if (v === null) return false; const t = String(Number(v.toFixed(3))); if (t === c.nominal) return false; c.nominal = t; return true; });
    moved.forEach((c) => ctx.syncLink(c)); ctx.changed(); if (moved.length) toast(`${moved.length} position or distance value(s) now in this system`, 'ok');
  }
  const made = (op, from, params = {}) => (P().features.find((f) => f.op === op && f.from.join() === from.join()) || construct(P(), { op, from, params })).id;
  const holeLike = (a, g) => ['point', 'circle', 'sphere', 'slot'].includes(g.kind) || (['cylinder', 'cone', 'line'].includes(g.kind) && Math.abs(dot(g.d, a.d)) > 0.9);
  const twoHoles = (s) => { const [a, b, c] = (s.refs || []).map((id) => (id && featureById(P(), id) ? geo(id) : null)); return Boolean(a && b && c && a.kind === 'plane' && holeLike(a, b) && holeLike(a, c)); };
  function build(s) { // axes and zero from the chosen datums
    const ids = s.refs.filter((id) => featureById(P(), id)); if (!ids.length) { Object.assign(s, { spatial: { featureId: '', axis: '+Z' }, planar: { featureId: '', axis: '+X' }, origin: { x: '', y: '', z: '' } }); return; }
    const [a, b, c] = s.refs; const [ga, gb, gc] = s.refs.map((id) => (id ? geo(id) : null)); let list = ids;
    const spot = (id, g) => (['point', 'circle', 'sphere', 'slot'].includes(g.kind) ? id : ga.kind === 'plane' && ['cylinder', 'cone', 'line'].includes(g.kind) && Math.abs(dot(g.d, ga.d)) > 0.9 ? made('intersect', [id, a], { which: '1' }) : null);
    if (s.line && twoHoles(s)) { const [q, r] = [spot(b, gb), spot(c, gc)]; if (q && r && q !== r) list = [a, made('fitline', [q, r]), q]; } // two holes: the line between them gives the direction, the first one the zero
    const f = systemFrom(list, P(), s.name); Object.assign(s, { spatial: f.spatial, planar: f.planar, origin: f.origin });
  }
  const tryBuild = (s) => { try { build(s); } catch (e) { toast(e.message, 'err'); } };
  function create(refs = []) {
    const p = P(); p.systems ||= []; let i = 1; while (p.systems.some((x) => x.name === `System_${i}`)) i++;
    const s = { id: newId(p, 'S'), name: `System_${i}`, refs: [0, 1, 2].map((k) => refs[k] || ''), spatial: { featureId: '', axis: '+Z' }, planar: { featureId: '', axis: '+X' }, origin: { x: '', y: '', z: '' }, shift: [0, 0, 0], rotate: [], turn: 0 };
    p.systems.push(s); editing = s.id; if (refs.length) tryBuild(s); slot = refs.length ? null : 'ref0'; if (frameOf(s).frame) follow(() => { p.system = s.id; }); else ctx.changed();
  }
  function setRef(k, id) {
    const s = cur(); if (id && s.refs.some((x, i) => x === id && i !== k)) { toast('This feature is already one of the datums', 'err'); return; } if (id && k === 0 && !SYSTEM_DIR.includes(geo(id)?.kind)) { toast('The primary datum has to be a plane or an axis', 'err'); return; }
    s.refs[k] = id; slot = id && k < 2 && !s.refs[k + 1] ? `ref${k + 1}` : null;
    follow(() => tryBuild(s));
  }
  // Turns the axes about their zero. The zero stays where it is on the part.
  function rotate(change) {
    const s = cur(); s.rotate ||= []; const was = frameOf(s).frame;
    follow(() => { change(s.rotate); s.rotate = s.rotate.filter((r) => r.deg); if (!s.shift.some(Number)) return; s.shift = [0, 0, 0]; const now = frameOf(s).frame; if (was && now) s.shift = toFrame(now, was.o).map((v) => Math.round(v * 1e4) / 1e4 || 0); });
  }
  const turned = (v) => { const d = ((v % 360) + 360) % 360; return Math.round((d > 180 ? d - 360 : d) * 1e6) / 1e6; };
  function picked(f, hit) { // a click on the model or in the list while something is being chosen
    const s = cur(); if (!s) { slot = null; return; }
    if (slot === 'spot') { if (!hit) return; const { frame, error } = frameOf(s); if (!frame) { toast(error, 'err'); return; } const d = toFrame(frame, hit.p); slot = null; follow(() => { s.shift = d.map((v, k) => Math.round(((Number(s.shift[k]) || 0) + v) * 1e4) / 1e4); }); return; }
    if (!f) return; const g = geo(f.id); if (slot.startsWith('ref')) { setRef(Number(slot[3]), f.id); return; }
    if (!SYSTEM_ZERO.includes(g?.kind)) { toast('This cannot give a zero', 'err'); return; }
    const keys = slot === 'zero' ? ['x', 'y', 'z'] : [slot]; const { frame } = frameOf({ ...s, origin: {}, shift: [0, 0, 0] }); const fits = frame ? keys.filter((k) => { try { systemFrame(P(), { ...s, origin: { [k]: f.id }, shift: [0, 0, 0] }); return true; } catch { return false; } }) : keys;
    if (!fits.length) { toast(`${f.name} cannot give this zero`, 'err'); return; } slot = null; follow(() => { fits.forEach((k) => { s.origin[k] = f.id; }); s.shift = [0, 0, 0]; }); if (fits.length < keys.length) toast(`${f.name} gives the zero of ${fits.join(' and ').toUpperCase()}`, 'ok');
  }

  // ---------------------------------------------------------------- panel
  const list = (kinds, value, none) => { const p = P(); const letter = Object.fromEntries(Object.entries(p.datums).map(([l, d]) => [d.featureId, l])); const l = p.features.filter((f) => f.id === value || kinds.includes(geo(f.id)?.kind)).sort((a, b) => (letter[a.id] || '~').localeCompare(letter[b.id] || '~')); return `<option value="">${none}</option>${l.slice(0, 600).map((f) => `<option value="${f.id}" ${f.id === value ? 'selected' : ''}>${letter[f.id] ? `Datum ${esc(letter[f.id])}: ` : ''}${esc(f.name)}</option>`).join('')}`; };
  const pickButton = (k) => button('sys-pick', slot === k ? 'Click it...' : 'Pick', `data-slot="${k}" title="Then click it on the model"`, slot === k ? 'btn-primary' : '');
  function html() {
    const p = P(); const s = cur(); const used = systemById(p, p.system);
    return `<div class="sys-line"><span>Coordinate system</span>${button('sys-menu', `${esc(used ? used.name : 'CAD system')} ▾`)}</div>${s ? editor(s) : ''}`;
  }
  function choose(id) { const x = systemById(P(), id); const { error } = x ? frameOf(x) : {}; if (error) toast(`This system is not complete: ${error}`, 'err'); follow(() => { P().system = x ? x.id : null; }); }
  function openMenu() {
    const p = P(); const b = document.querySelector('[data-act="sys-menu"]').getBoundingClientRect(); const letters = Object.keys(p.datums).sort().slice(0, 3); const used = systemById(p, p.system);
    showMenu(b.left, b.bottom + 2, [{ label: 'CAD system', checked: !used, run: () => choose(null) }, ...(p.systems || []).map((x) => ({ label: x.name, checked: x === used, run: () => choose(x.id) })), '-',
      used && { label: `Edit ${used.name}`, icon: '✎', run: () => act['sys-edit']({ id: used.id }) }, { label: 'New coordinate system', icon: '+', run: () => act['sys-new']() }, letters.length && { label: `New from datum ${letters.join(', ')}`, run: () => act['sys-datums']() }]);
  }
  function rotateHtml(s) {
    const fit = ctx.pointFit?.(frameOf(s).frame); const all = fit ? fit.on.length + fit.off.length : 0;
    return `<div class="label mt-sm">Rotate</div><div class="mp-tools">${['X', 'Y', 'Z'].map((a, i) => button('sys-rot', `<b style="color:${CSS[i]}">${a}</b> +90°`, `data-axis="${a}" title="Turn the system 90° about its ${a} axis"`)).join('')}</div>
      ${(s.rotate || []).map((r, i) => `<div class="field-row sys-zero"><span class="muted-xs">${i + 1}.</span><select class="select" data-sys="rotaxis${i}" aria-label="Axis of rotation ${i + 1}">${['X', 'Y', 'Z'].map((a) => `<option value="${a}" ${a === r.axis ? 'selected' : ''}>About ${a}</option>`).join('')}</select><input class="input input-xs" type="number" step="any" data-sys="rot${i}" value="${r.deg}" aria-label="Angle of rotation ${i + 1}" title="Counterclockwise when the axis points at you" /><span>°</span>${button('sys-rotdel', '✕', `data-i="${i}" title="Remove this rotation" aria-label="Remove rotation ${i + 1}"`)}</div>`).join('')}
      ${s.rotate?.length > 1 ? '<div class="muted-xs">Done in this order. Each one turns about the axes as they are by then.</div>' : ''}
      ${all ? `<div class="${fit.on.length < all * 0.7 ? 'mp-warn' : 'muted-xs mt-sm'}">${Math.round((100 * fit.on.length) / all)}% of the ZEISS points lie on the CAD. They are shown on the model: green on it, orange off it.</div>` : ''}`;
  }
  function editor(s) {
    const { frame, error } = frameOf(s); const has = s.refs?.some(Boolean); const refs = s.refs || ['', '', ''];
    return `<div class="mp-feature on sys-box"><div class="mp-fields">${field('data-sys="name" maxlength="32"', s.name, 'Name', 'text')}<div class="field-row sys-end">${button('sys-done', 'Done', '', 'btn-primary')}${button('sys-del', 'Delete', '', 'btn-danger')}</div></div>
      ${ROLE.map((t, k) => `<label class="mp-field"><span title="${HELP[k]}">${t} datum</span><span class="field-row"><select class="select" data-sys="ref${k}">${list(k ? SYSTEM_ZERO : SYSTEM_DIR, refs[k], 'None')}</select>${pickButton(`ref${k}`)}</span></label>${slot === `ref${k}` ? `<div class="muted-xs">${HELP[k]}</div>` : ''}`).join('')}
      ${twoHoles(s) ? `<label class="chk-inline"><input type="checkbox" data-sys="line" ${s.line ? 'checked' : ''} /> Turn the part by the line between ${esc(nameOf(refs[1]))} and ${esc(nameOf(refs[2]))}</label><div class="muted-xs">${s.line ? 'The line is in your feature list.' : 'This adds the line, and circles for it if they are needed, to your feature list.'}</div>` : ''}
      ${has && error ? `<div class="mp-warn">${esc(error)}.</div>` : ''}
      ${rotateHtml(s)}
      ${`<div class="label mt-sm">Zero point</div>${['x', 'y', 'z'].map((k, i) => `<div class="field-row sys-zero"><b style="color:${CSS[i]}">${k.toUpperCase()}</b><select class="select" data-sys="zero-${k}" aria-label="Zero of ${k.toUpperCase()}">${list(SYSTEM_ZERO, s.origin?.[k] || '', 'CAD zero')}</select>${pickButton(k)}<input class="input input-xs" type="number" step="any" data-sys="shift${i}" value="${Number(s.shift?.[i]) || 0}" title="Moved by this many mm along ${k.toUpperCase()}" aria-label="Offset ${k.toUpperCase()}" /></div>`).join('')}
        <div class="mp-tools mt-sm">${button('sys-pick', slot === 'zero' ? 'Click the feature...' : 'Zero on a feature', 'data-slot="zero"', slot === 'zero' ? 'btn-primary' : '')}${button('sys-pick', slot === 'spot' ? 'Click the place...' : 'Zero anywhere on the CAD', 'data-slot="spot"', slot === 'spot' ? 'btn-primary' : '')}</div>
        ${!has ? '' : `<details><summary>Directions</summary><div class="mp-fields"><label class="mp-field"><span>${esc(nameOf(s.spatial.featureId))} points to</span><select class="select" data-sys="axis1">${AXES.map((a) => `<option ${a === s.spatial.axis ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
          ${s.planar.featureId ? `<label class="mp-field"><span>${esc(nameOf(s.planar.featureId))} points to</span><select class="select" data-sys="axis2">${AXES.filter((a) => a[1] !== s.spatial.axis[1]).map((a) => `<option ${a === s.planar.axis ? 'selected' : ''}>${a}</option>`).join('')}</select></label>` : ''}${s.turn ? field('data-sys="turn"', s.turn, `Turned around ${s.spatial.axis[1]} by °`) : ''}</div></details>`}
        ${frame ? `<div class="muted-xs">Zero is at CAD ${frame.o.map(n3).join(', ')}.${s.planar.featureId || !has ? '' : ' Without a second direction, X and Y stay as in the CAD.'}</div>` : ''}`}</div>`;
  }
  const act = {
    'sys-menu': openMenu, 'sys-new': () => create(), 'sys-datums': () => create(Object.keys(P().datums).sort().slice(0, 3).map((l) => P().datums[l].featureId)), 'sys-edit': (d) => { const s = systemById(P(), d.id); s.refs ||= [s.spatial.featureId, s.planar.featureId, ''].map((x) => x || ''); editing = d.id; slot = null; ctx.render(); }, 'sys-done': () => { const id = editing; editing = null; slot = null; ctx.render(); ctx.done?.(id); },
    'sys-rot': (d) => rotate((l) => { const last = l[l.length - 1]; if (last?.axis === d.axis) last.deg = turned(last.deg + 90); else l.push({ axis: d.axis, deg: 90 }); }), 'sys-rotdel': (d) => rotate((l) => l.splice(d.i, 1)),
    'sys-pick': (d) => { slot = slot === d.slot ? null : d.slot; ctx.stopTool(); ctx.render(); },
    'sys-del': () => { const s = cur(); const own = P().characteristics.filter((c) => c.system === s.id); if (own.length) { toast(`${own.length} characteristic(s) are reported in it`, 'err'); return; } editing = null; slot = null; ctx.done?.(null); follow(() => { P().systems = P().systems.filter((x) => x !== s); if (P().system === s.id) P().system = null; }); },
  };
  function edited(el) {
    const k = el.dataset.sys; if (!k) return false; const s = cur(); const v = Number(el.value); const num = el.value !== '' && Number.isFinite(v);
    if (!s) return true;
    if (k === 'line') { follow(() => { s.line = el.checked; tryBuild(s); }); return true; }
    if (k === 'name') { const t = el.value.trim(); if (t && !P().systems.some((x) => x !== s && x.name === t)) s.name = t; ctx.changed(); } else if (k.startsWith('ref')) setRef(Number(k[3]), el.value);
    else if (k.startsWith('rotaxis')) rotate((l) => { l[k.slice(7)].axis = el.value; }); else if (k.startsWith('rot')) { if (num) rotate((l) => { l[k.slice(3)].deg = turned(v); }); else ctx.render(); }
    else if (k.startsWith('zero-')) follow(() => { s.origin[k[5]] = el.value; }); else if (k.startsWith('shift')) { if (num) follow(() => { s.shift[k[5]] = v; }); else ctx.render(); } else if (k === 'turn') { if (num) follow(() => { s.turn = v; }); else ctx.render(); }
    else if (k === 'axis1') follow(() => { s.spatial.axis = el.value; if (s.planar.axis[1] === el.value[1]) s.planar.axis = AXES.find((a) => a[1] !== el.value[1] && a[0] === '+'); }); else if (k === 'axis2') follow(() => { s.planar.axis = el.value; });
    return true;
  }

  // ---------------------------------------------------------------- on the model
  function redraw(shown = true) { // while a system is edited it is always shown
    ctx.clear(layer); const p = P(); if (!p || (!shown && !cur())) return; const s = cur() || (p.system ? systemById(p, p.system) : null); const { frame } = s ? frameOf(s) : {}; if (!frame) return; 
    // Small arrows that keep their size on the screen at any zoom, with the letter right at the tip.
    if (cur()) { const fit = ctx.pointFit?.(frame); if (fit) { ctx.draw(layer, fit.on, 0x4ade80, { line: false, size: 5 }); ctx.draw(layer, fit.off, 0xfb923c, { line: false, size: 5 }); } }
    const root = new THREE.Group(); root.position.set(...frame.o); layer.add(root);
    const fit = (renderer, sc, cam) => { const h = renderer.domElement.clientHeight || 1; const px = cam.isPerspectiveCamera ? (2 * Math.abs(root.position.clone().applyMatrix4(cam.matrixWorldInverse).z) * Math.tan((cam.fov * Math.PI) / 360)) / cam.zoom / h : (cam.top - cam.bottom) / cam.zoom / h; const k = px * AXIS_PX; if (Math.abs(root.scale.x - k) > k * 1e-4) { root.scale.setScalar(k); root.updateMatrixWorld(true); } };
    const keep = (x) => { x.renderOrder = 13; x.raycast = () => {}; x.frustumCulled = false; x.onBeforeRender = fit; root.add(x); return x; }; const look = { depthTest: false, transparent: true };
    ['x', 'y', 'z'].forEach((k, i) => {
      const d = new THREE.Vector3(...frame[k]); const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d); const m = () => new THREE.MeshBasicMaterial({ color: COLOR[i], ...look });
      const stem = keep(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.8, 8), m())); stem.quaternion.copy(turn); stem.position.copy(d).multiplyScalar(0.4); const tip = keep(new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.22, 14), m())); tip.quaternion.copy(turn); tip.position.copy(d).multiplyScalar(0.89);
      const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); x.font = '700 46px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineWidth = 9; x.strokeStyle = '#0d1117'; x.strokeText(k.toUpperCase(), 32, 34); x.fillStyle = CSS[i]; x.fillText(k.toUpperCase(), 32, 34);
      const letter = keep(new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), ...look }))); letter.scale.setScalar(0.4); letter.position.copy(d).multiplyScalar(1.2); letter.renderOrder = 14;
    });
    ctx.draw(layer, [frame.o], 0xffffff, { line: false, size: 7 });
  }

  // ---------------------------------------------------------------- nominal values of one feature
  function nominals(f) {
    const p = P(); const g = f.op ? tryGeometry(p, f.id).geometry : f.geometry; if (!g) return ''; const { frame, error } = tryFrame(p); const s = p.system ? systemById(p, p.system) : null; const at = (q) => toFrame(frame, q); const mm = (t, v) => [t, `${n3(v)} mm`]; const deg = (t, v) => [t, `${n3(v)}°`];
    const xyz = (t, q) => `<tr><th>${t}</th>${at(q).map((v) => `<td>${n3(v)}</td>`).join('')}</tr>`; const D = Math.PI / 180; const place = []; const more = []; const { patch } = f.op ? {} : ctx.shape(f) || {};
    if (['cylinder', 'cone'].includes(g.kind)) { place.push(xyz('Middle', g.p), xyz('Start', add(g.p, g.d, g.h0)), xyz('End', add(g.p, g.d, g.h1))); if (g.kind === 'cone') place.push(xyz('Tip', g.apex)); } else if (g.kind === 'line') place.push(xyz('Middle', g.p), xyz('Start', g.a), xyz('End', g.b)); else if (g.kind === 'curve') place.push(xyz('Start', g.pts[0]), xyz('End', g.pts[g.pts.length - 1])); else place.push(xyz(g.kind === 'surface' ? 'Centre' : 'Position', g.p));
    const d = g.d && g.kind !== 'surface' ? unit(dirToFrame(frame, g.d)) : null; const dirs = d ? `<tr><th>${g.kind === 'plane' ? 'Normal' : 'Direction'}</th>${d.map((v) => `<td>${v.toFixed(5).replace(/^-(0\.0+)$/, '$1')}</td>`).join('')}</tr><tr><th>Angle to axis</th>${d.map((v) => `<td>${n3(Math.acos(Math.max(-1, Math.min(1, v))) / D)}°</td>`).join('')}</tr>` : '';
    if (g.r !== undefined && !['cone', 'ellipse'].includes(g.kind)) more.push(mm('Diameter', 2 * g.r), mm('Radius', g.r));
    if (g.kind === 'cone') { const t = Math.tan((g.angle / 2) * D); const w = [g.h0, g.h1].map((h) => 2 * Math.abs(dot(sub(add(g.p, g.d, h), g.apex), g.d)) * t); more.push(deg('Cone angle', g.angle), deg('Half angle', g.angle / 2), mm('Diameter at start', w[0]), mm('Diameter at end', w[1])); }
    if (['cylinder', 'cone'].includes(g.kind)) more.push(mm('Length', g.h1 - g.h0)); if (g.kind === 'line') more.push(mm('Length', len(sub(g.b, g.a)))); if (g.kind === 'slot') more.push(mm('Width', g.width), mm('Length', g.length)); if (g.kind === 'ellipse') more.push(mm('Long diameter', 2 * g.r), mm('Short diameter', 2 * g.r2));
    if (g.kind === 'plane') more.push(mm('Distance from zero', Math.abs(dot(at(g.p), d)))); if (patch) more.push(['Area on the CAD', `${patch.area.toFixed(2)} mm²`]); if (['cylinder', 'cone', 'sphere', 'circle'].includes(g.kind) && g.inner !== undefined) more.push(['Side', g.inner ? 'Inside (hole)' : 'Outside (shaft)']);
    if (['plane', 'cylinder', 'circle', 'sphere', 'line'].includes(g.kind)) more.push([{ plane: 'Flatness', cylinder: 'Cylindricity', line: 'Straightness' }[g.kind] || 'Roundness', '0.000 mm']);
    return `<div class="nominals"><div class="label">Nominal values <span class="muted-xs">in ${esc(s ? s.name : 'the CAD system')}</span></div>${error ? `<div class="mp-warn">The system is not complete: ${esc(error)}. These are CAD values.</div>` : ''}<table><tr><td></td>${['X', 'Y', 'Z'].map((k, i) => `<th style="color:${CSS[i]}">${k}</th>`).join('')}</tr>${place.join('')}${dirs}</table><table>${more.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('')}</table></div>`;
  }
  return { html, act, edited, redraw, nominals, create, picked, slot: () => (cur() ? slot : null), cancel: () => { slot = null; }, close: () => { editing = null; slot = null; }, active: () => (P()?.system ? systemById(P(), P().system) : null), reset: () => { editing = null; slot = null; ctx.clear(layer); } };
}
