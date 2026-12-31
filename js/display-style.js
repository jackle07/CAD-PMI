// How the model is drawn: smooth, with edges, see-through or as lines only. One icon for each, beside the show/hide icons in the 3D view. It changes only the picture, never the project or the export.
import * as THREE from 'three';
const KEY = 'cad-pmi-display';
const BIG = 200000; // triangles: larger parts open without edges so that they turn smoothly
const cube = 'M10 2.5l6.5 3.6v7.8L10 17.5l-6.5-3.6V6.1z';
const inner = 'M3.5 6.1L10 9.8l6.5-3.7M10 9.8v7.7';
const back = 'M3.5 13.9L10 10.2l6.5 3.7M10 10.2V2.5';
const svg = (d) => `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const DARK = { color: 0x1e293b, opacity: 0.55 };
const LIGHT = { color: 0xd3dce8, opacity: 0.95 };
// base, picked: how solid ordinary and highlighted faces are; line: the edges; behind: edges at the back of the part; mask: the part hides what is behind it although it is not drawn
const STYLES = [
  ['smooth', 'Smooth', { base: 1, picked: 1 }, svg(`<path d="${cube}" fill="currentColor" fill-opacity=".75" stroke="none"/>`)],
  ['edges', 'Smooth with edges', { base: 1, picked: 1, line: DARK }, svg(`<path d="${cube}" fill="currentColor" fill-opacity=".4"/><path d="${inner}"/>`)],
  ['clear', 'Transparent', { base: 0.2, picked: 0.75, line: { ...LIGHT, opacity: 0.6 } }, svg(`<path d="${cube}" fill="currentColor" fill-opacity=".15"/><path d="${inner}"/><path d="${back}" stroke-opacity=".45" stroke-width="1"/>`)],
  ['wire', 'Wireframe', { base: 0, picked: 0.45, line: LIGHT }, svg(`<path d="${cube}"/><path d="${inner}"/><path d="${back}"/>`)],
  ['faint', 'Hidden lines faint', { base: 0, picked: 0.6, line: LIGHT, behind: 0.22, mask: true }, svg(`<path d="${cube}"/><path d="${inner}"/><path d="${back}" stroke-dasharray="1.6 2" stroke-width="1.1"/>`)],
  ['removed', 'Hidden lines removed', { base: 0, picked: 0.6, line: LIGHT, mask: true }, svg(`<path d="${cube}"/><path d="${inner}"/>`)],
];
export const BASE_ALPHA = 254; // marks an ordinary face in the vertex colors; 255 is a highlighted face, 0 a hidden one

// Where faces meet, from triangles that share corners only inside their own face: a side used by one triangle is a border.
function borders(index, ranges, skip) {
  const out = [];
  const N = 2 ** 26;
  for (const r of ranges) {
    if (skip(r.fid)) continue;
    const keys = new Float64Array((r.endTri - r.startTri) * 3);
    let k = 0;
    for (let t = r.startTri * 3; t < r.endTri * 3; t += 3) for (let i = 0; i < 3; i++) {
      const a = index[t + i]; const b = index[t + ((i + 1) % 3)];
      keys[k++] = a < b ? a * N + b : b * N + a;
    }
    keys.sort();
    for (let i = 0; i < k; i++) {
      if (keys[i] === keys[i + 1]) { while (keys[i] === keys[i + 1]) i++; continue; }
      const a = Math.floor(keys[i] / N); out.push(a, keys[i] - a * N);
    }
  }
  return new Uint32Array(out);
}

// The outline of round faces: sides of triangles where one triangle faces the viewer and the next one does not. The graphics card decides it while the part turns.
function outline(g) {
  const pos = g.getAttribute('position').array; const index = g.index.array;
  const ids = new Map(); const same = new Uint32Array(pos.length / 3); // corners at one place count as one
  for (let i = 0; i < same.length; i++) {
    const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    const old = ids.get(k); if (old === undefined) { ids.set(k, i); same[i] = i; } else same[i] = old;
  }
  const open = new Map(); const P = []; const A = []; const B = [];
  const [a, b, c, n] = [0, 0, 0, 0].map(() => new THREE.Vector3());
  for (let t = 0; t < index.length; t += 3) {
    a.fromArray(pos, index[t] * 3); b.fromArray(pos, index[t + 1] * 3); c.fromArray(pos, index[t + 2] * 3);
    n.copy(b).sub(a).cross(c.sub(a)); if (n.lengthSq() < 1e-16) continue; n.normalize();
    for (let i = 0; i < 3; i++) {
      const u = same[index[t + i]]; const v = same[index[t + ((i + 1) % 3)]]; if (u === v) continue;
      const key = u < v ? u * 2 ** 26 + v : v * 2 ** 26 + u; const m = open.get(key);
      if (!m) { open.set(key, [n.x, n.y, n.z]); continue; }
      open.delete(key); const dot = m[0] * n.x + m[1] * n.y + m[2] * n.z;
      if (dot > 0.99999 || dot < 0.9) continue; // flat, or an edge that is drawn anyway
      for (const q of [u, v]) { P.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); A.push(...m); B.push(n.x, n.y, n.z); }
    }
  }
  const out = new THREE.BufferGeometry();
  for (const [k, list] of [['position', P], ['sideA', A], ['sideB', B]]) out.setAttribute(k, new THREE.Float32BufferAttribute(list, 3));
  return out;
}
const outlineLook = (opt) => {
  const mat = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, ...opt });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = `attribute vec3 sideA;\nattribute vec3 sideB;\n${s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvec3 look = position - cameraPosition;\nif (dot(sideA, look) * dot(sideB, look) > 0.0) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);')}`;
  };
  mat.customProgramCacheKey = () => 'outline';
  return mat;
};

export function createDisplayStyle({ scene, state, host, partGeometry, isHidden }) {
  let chosen = 'edges';
  try { const old = localStorage.getItem(KEY); if (STYLES.some((s) => s[0] === old)) chosen = old; } catch { /* private window */ }
  let now = chosen;
  const uniforms = { uBase: { value: 1 }, uPicked: { value: 1 } };
  let lines = []; let behind = []; let mask = null; let stale = true;

  const bar = document.createElement('div'); bar.className = 'style-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'How the model is drawn');
  bar.innerHTML = STYLES.map(([k, name, , icon]) => `<button type="button" data-style="${k}" title="${name}" aria-label="${name}">${icon}</button>`).join('');
  host.append(bar);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; b.blur(); now = chosen = b.dataset.style;
    try { localStorage.setItem(KEY, chosen); } catch { /* private window */ }
    apply();
  });

  const material = () => {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.18, roughness: 0.48, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    mat.alphaTest = 0.01; // faces that are hidden, or not drawn in this style
    mat.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, uniforms);
      s.fragmentShader = `uniform float uBase;\nuniform float uPicked;\n${s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\nif (vColor.a > 0.5) diffuseColor.a = vColor.a > 0.998 ? uPicked : uBase;')}`;
    };
    return mat;
  };
  const drop = () => {
    for (const l of [...lines, ...behind]) { scene.remove(l); l.geometry.dispose(); l.material.dispose(); }
    lines = []; behind = []; stale = true;
  };
  const dropMask = () => { if (mask) { scene.remove(mask); mask.material.dispose(); } mask = null; }; // its geometry is the model's
  function build(round) {
    const far = { depthFunc: THREE.GreaterDepth };
    const add = (geo, mat) => { const l = new THREE.LineSegments(geo, mat); l.raycast = () => {}; scene.add(l); return l; };
    if (round) { const o = outline(partGeometry()); behind.push(add(o, outlineLook(far))); lines.push(add(o, outlineLook({}))); return; }
    const g = state.meshObj.geometry; let edges;
    if (state.nTris < BIG || !state.triRanges) edges = new THREE.EdgesGeometry(partGeometry(), 24);
    else {
      edges = new THREE.BufferGeometry();
      edges.setAttribute('position', new THREE.BufferAttribute(g.getAttribute('position').array, 3));
      edges.setIndex(new THREE.BufferAttribute(borders(g.index.array, state.triRanges, isHidden), 1));
    }
    const plain = (opt) => new THREE.LineBasicMaterial({ transparent: true, depthWrite: false, ...opt });
    behind = [add(edges, plain(far))]; lines = [add(edges, plain({}))];
    stale = false;
  }
  function apply() {
    for (const b of bar.children) b.setAttribute('aria-pressed', b.dataset.style === now);
    if (!state.meshObj) return;
    const st = STYLES.find((s) => s[0] === now)[2];
    if (st.line && stale) { drop(); build(); }
    if (st.line && st.line !== DARK && lines.length < 2 && state.nTris < BIG) build(true);
    uniforms.uBase.value = st.base; uniforms.uPicked.value = st.picked;
    const mat = state.meshObj.material; const through = st.base < 1;
    if (mat.transparent !== through) { mat.transparent = through; mat.depthWrite = !through; mat.needsUpdate = true; }
    const draw = (l, opacity) => { l.visible = Boolean(opacity); if (opacity) { l.material.color.set(st.line.color); l.material.opacity = opacity; } };
    lines.forEach((l, i) => draw(l, i && st.line === DARK ? 0 : st.line?.opacity)); // the shading shows the outline already
    behind.forEach((l) => draw(l, st.behind));
    if (st.mask && !mask) {
      mask = new THREE.Mesh(state.meshObj.geometry, new THREE.MeshBasicMaterial({ vertexColors: true, alphaTest: 0.5, colorWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      mask.renderOrder = -1; mask.raycast = () => {}; scene.add(mask);
    }
    if (mask) mask.visible = Boolean(st.mask);
  }
  const clear = () => { drop(); dropMask(); };
  apply();
  return { material, clear,
    opened() { clear(); now = chosen === 'edges' && state.nTris >= BIG ? 'smooth' : chosen; apply(); },
    changed() { drop(); apply(); } }; // other faces are hidden now
}
