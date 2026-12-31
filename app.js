import * as THREE from 'three';
import { FreeControls } from './js/free-controls.js';
import { createAxes, initLayout } from './js/layout.js';
import { showMenu } from './js/context-menu.js';
import { BALLOON_COLORS, balloonSize, numberSize, parseDimension } from './js/balloons.js';
import { calloutKey } from './js/project-model.js';
import { initMeasureUi } from './js/studio-ui.js';
import { cadVersions, downloadCsv, downloadProject, downloadStep, measureStore, pageUrl, samplePaths, work } from './js/browser-api.js';
import { createPmiView } from './js/pmi-view.js';
import { createCompareUi } from './js/compare-ui.js';

// ------------------------------------------------------------------ App State
const state = {
  gdtKinds: [],
  model: null,
  pdf: null,
  pdfPage: 0,
  pdfZoom: 1,
  pdfPanX: 0,
  pdfPanY: 0,
  links: {},
  datums: {},
  validation: [],
  curBalloon: null,
  picked: new Set(),
  pickedTo: new Set(),
  hoverFace: 0,
  coaxFaces: [],
  coaxHighlight: new Set(),
  fixture: new Set(),          // faces that are not part of the part: a fixture, clamps
  fixtureHidden: false,
  meshObj: null,
  edgeObj: null,
  meshVersion: 1,
  nTris: 0,
  faceVertexRanges: new Map(), // face_id -> array of [startVert, count]
  triRanges: null,             // sorted array of {fid, startTri, endTri} for CADM v2 binary search
  faceIdsArr: null,            // CADM v1 only
  faceInfoCache: new Map(),    // face_id -> metadata JSON (zero repeat API hits!)
  paintedFaces: new Set(),     // tracks non-base faces for O(dirty) repainting!
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('toast-box').appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function setStatus(msg) {
  $('status-pill').textContent = msg;
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j.detail) detail = j.detail;
    } catch {}
    throw new Error(detail);
  }
  return res.json();
}

let activeJobId = null;
let progressTick = null;
let progressStartMs = 0;

function fmtElapsed(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function showProgress(title, pct, msg, showCancel = false) {
  $('progress-overlay').classList.remove('hidden');
  $('progress-title').textContent = title;
  const clamped = Math.max(0, Math.min(100, pct));
  $('progress-fill').style.width = `${clamped}%`;
  $('progress-pct').textContent = `${Math.round(clamped)}%`;
  $('progress-msg').textContent = msg;
  $('btn-cancel-job').classList.toggle('hidden', !showCancel);
  if (!progressTick) {
    progressStartMs = Date.now();
    $('progress-elapsed').textContent = '00:00';
    progressTick = setInterval(() => {
      $('progress-elapsed').textContent = fmtElapsed((Date.now() - progressStartMs) / 1000);
    }, 500);
  }
}

function hideProgress() {
  $('progress-overlay').classList.add('hidden');
  $('btn-cancel-job').classList.add('hidden');
  activeJobId = null;
  if (progressTick) {
    clearInterval(progressTick);
    progressTick = null;
  }
}

$('btn-cancel-job').addEventListener('click', async () => {
  if (!activeJobId) return;
  try {
    await apiJson(`/api/jobs/${activeJobId}/cancel`, { method: 'POST' });
    toast('Cancelled loading', 'info');
  } catch {}
});

async function pollJob(jobId, title) {
  activeJobId = jobId;
  progressStartMs = Date.now();
  while (true) {
    const j = await apiJson(`/api/jobs/${jobId}`);
    showProgress(title, j.pct || 0, j.message || 'Working...', true);
    if (typeof j.elapsed_s === 'number') {
      $('progress-elapsed').textContent = fmtElapsed(j.elapsed_s);
    }
    if (j.status === 'done') {
      hideProgress();
      return j.result;
    }
    if (j.status === 'error') {
      hideProgress();
      throw new Error(j.error || 'Job failed');
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

// ------------------------------------------------------------------ Three.js Viewport
const vpEl = $('viewport-3d');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
vpEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100000);
const controls = new FreeControls(camera, renderer.domElement); // no fixed upright axis
controls.enableDamping = true;
controls.dampingFactor = 0.2;

// Crisp 3-point CAD lighting
scene.add(new THREE.AmbientLight(0xdbeafe, 0.65));
const keyLight = new THREE.DirectionalLight(0xffffff, 1.35);
keyLight.position.set(1, 1.2, 1.5);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
fillLight.position.set(-1.2, -0.4, 0.8);
scene.add(fillLight);
const rimLight = new THREE.DirectionalLight(0xffffff, 0.45);
rimLight.position.set(-0.5, 0.8, -1.5);
scene.add(rimLight);

const raycaster = new THREE.Raycaster();
const mouseNdc = new THREE.Vector2();

function resize3D() {
  const w = vpEl.clientWidth || 1;
  const h = vpEl.clientHeight || 1;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
new ResizeObserver(resize3D).observe(vpEl);
resize3D();

let camAnim = null;

function cancelCameraAnim() {
  camAnim = null;
}
controls.addEventListener('start', cancelCameraAnim);

function animate() {
  requestAnimationFrame(animate);
  if (camAnim) {
    const t = Math.min(1, (performance.now() - camAnim.startMs) / camAnim.durationMs);
    const e = 1 - Math.pow(1 - t, 3); // ease-out cubic
    camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, e);
    controls.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, e);
    if (t >= 1) camAnim = null;
  }
  controls.update();
  // Keep key light softly relative to camera for consistent CAD readability
  keyLight.position.copy(camera.position).add(new THREE.Vector3(0.4, 0.6, 0.5).multiplyScalar(camera.position.length() * 0.35));
  axes.update();
  renderer.render(scene, camera);
}
const axes = createAxes(vpEl, camera);
axes.set(null);
animate();
initLayout({ workspace: document.querySelector('.workspace'), resetButton: $('btn-reset-windows'),
  panes: { pdf: document.querySelector('.pane-pdf'), cad: document.querySelector('.pane-3d'), side: document.querySelector('.pane-inspector') } });

const COL_BASE = [0.64, 0.69, 0.75];
const COL_FIXTURE = [0.34, 0.41, 0.5];
const COL_HOVER = [0.13, 0.83, 0.93];
const COL_PICK = [0.94, 0.27, 0.27];
const COL_TO = [0.08, 0.78, 0.72];
const COL_COAX = [0.96, 0.62, 0.04];

function buildFaceRanges(faceIds) {
  const ranges = new Map();
  if (!faceIds.length) return ranges;
  let cur = faceIds[0];
  let start = 0;
  for (let i = 1; i <= faceIds.length; i++) {
    if (i === faceIds.length || faceIds[i] !== cur) {
      let arr = ranges.get(cur);
      if (!arr) { arr = []; ranges.set(cur, arr); }
      arr.push([start, i - start]);
      if (i < faceIds.length) {
        cur = faceIds[i];
        start = i;
      }
    }
  }
  return ranges;
}

// One vertex color as four bytes in a single number (red first in memory).
const colorWord = (rgb) => (0xff000000 | (Math.round(rgb[2] * 255) << 16) | (Math.round(rgb[1] * 255) << 8) | Math.round(rgb[0] * 255)) >>> 0;

function paintFace(faceId, rgb, isBase = false) {
  if (!state.meshObj) return;
  const ranges = state.faceVertexRanges.get(faceId);
  if (!ranges) return;
  const colAttr = state.meshObj.geometry.getAttribute('color');
  const word = isHidden(faceId) ? 0 : colorWord(rgb); // see-through vertices are not drawn
  for (const [start, count] of ranges) {
    state.colorWords.fill(word, start, start + count);
    colAttr.addUpdateRange(start * 4, count * 4); // send only this face to the graphics card, not the whole part
  }
  colAttr.needsUpdate = true;
  if (isBase) state.paintedFaces.delete(faceId);
  else state.paintedFaces.add(faceId);
}

const isHidden = (fid) => state.fixtureHidden && state.fixture.has(fid);
const baseColor = (fid) => (state.fixture.has(fid) ? COL_FIXTURE : COL_BASE);

function faceColorFor(fid) {
  if (state.picked.has(fid)) return COL_PICK;
  if (state.pickedTo.has(fid)) return COL_TO;
  if (fid === state.hoverFace) return COL_HOVER;
  if (state.coaxHighlight.has(fid)) return COL_COAX;
  return null;
}

function refreshFaceColor(fid) {
  if (!fid) return;
  const c = faceColorFor(fid);
  paintFace(fid, c || baseColor(fid), !c);
}

function repaintAllFaces() {
  if (!state.meshObj) return;
  // O(dirty) repaint: reset only previously colored faces, then paint active sets!
  const toUpdate = new Set(state.paintedFaces);
  state.picked.forEach((f) => toUpdate.add(f));
  state.pickedTo.forEach((f) => toUpdate.add(f));
  state.coaxHighlight.forEach((f) => toUpdate.add(f));
  if (state.hoverFace) toUpdate.add(state.hoverFace);
  toUpdate.forEach((fid) => refreshFaceColor(fid));
}

function lookupFaceByTriIndex(triIdx) {
  if (state.triRanges) {
    let lo = 0;
    let hi = state.triRanges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = state.triRanges[mid];
      if (triIdx < r.startTri) hi = mid - 1;
      else if (triIdx >= r.endTri) lo = mid + 1;
      else return r.fid;
    }
    return 0;
  }
  if (state.faceIdsArr) {
    return state.faceIdsArr[triIdx * 3] || 0;
  }
  return 0;
}

async function fetchWithProgress(url, title) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to fetch mesh binary');
  const total = parseInt(res.headers.get('Content-Length') || '0', 10);
  if (!res.body || !total) return res.arrayBuffer();
  const reader = res.body.getReader();
  const out = new Uint8Array(total);
  let loaded = 0;
  let lastPct = -1;
  showProgress(title, 0, `Downloading 0 / ${(total / 1e6).toFixed(1)} MB...`);
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out.set(value, loaded);
    loaded += value.byteLength;
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    if (pct >= lastPct + 2 || loaded === total) {
      lastPct = pct;
      showProgress(title, pct, `Downloading ${(loaded / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB...`);
    }
  }
  hideProgress();
  return out.buffer;
}

async function loadMeshBinary() {
  const t0 = performance.now();
  const buf = await fetchWithProgress('/api/model/mesh', 'Downloading 3D Mesh');
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'CADM') throw new Error(`Invalid mesh header: ${magic}`);
  const ver = view.getUint32(4, true);
  const nVerts = view.getUint32(8, true);
  const nTris = view.getUint32(12, true);

  const geom = new THREE.BufferGeometry();
  state.meshVersion = ver;
  state.nTris = nTris;
  state.faceInfoCache.clear();
  state.paintedFaces.clear();

  if (ver === 2) {
    const nRanges = view.getUint32(16, true);
    let off = 24;
    const pos = new Float32Array(buf, off, nVerts * 3);
    off += nVerts * 3 * 4;
    const nrmI8 = new Int8Array(buf, off, nVerts * 3);
    off += nVerts * 3;
    // Align to 4 bytes if needed (header=24, pos=multiple of 4, nrmI8 may need pad in raw, packed tightly in Python)
    const idxBytes = new Uint8Array(buf, off, nTris * 3 * 4);
    const idx = new Uint32Array(idxBytes.slice().buffer);
    off += nTris * 3 * 4;
    const rngBytes = new Uint8Array(buf, off, nRanges * 5 * 4);
    const rng = new Uint32Array(rngBytes.slice().buffer);

    const fvRanges = new Map();
    const triRanges = new Array(nRanges);
    for (let i = 0; i < nRanges; i++) {
      const fid = rng[i * 5];
      const vOff = rng[i * 5 + 1];
      const nv = rng[i * 5 + 2];
      const tOff = rng[i * 5 + 3];
      const nt = rng[i * 5 + 4];
      fvRanges.set(fid, [[vOff, nv]]);
      triRanges[i] = { fid, startTri: tOff, endTri: tOff + nt };
    }
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(nrmI8, 3, true));
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    state.faceVertexRanges = fvRanges;
    state.triRanges = triRanges;
    state.faceIdsArr = null;
  } else {
    let off = 16;
    const pos = new Float32Array(buf, off, nVerts * 3);
    off += nVerts * 3 * 4;
    const nrm = new Float32Array(buf, off, nVerts * 3);
    off += nVerts * 3 * 4;
    const fids = new Uint32Array(buf, off, nVerts);
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    state.faceIdsArr = fids;
    state.triRanges = null;
    state.faceVertexRanges = buildFaceRanges(fids);
  }

  state.colorWords = new Uint32Array(nVerts).fill(colorWord(COL_BASE));
  geom.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(state.colorWords.buffer), 4, true));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();

  if (state.meshObj) {
    scene.remove(state.meshObj);
    state.meshObj.geometry.dispose();
    state.meshObj.material.dispose();
  }
  if (state.edgeObj) {
    scene.remove(state.edgeObj);
    state.edgeObj.geometry.dispose();
    state.edgeObj.material.dispose();
  }

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    metalness: 0.18,
    roughness: 0.48,
    side: THREE.DoubleSide,
  });
  mat.alphaTest = 0.5; // for faces that are hidden
  state.meshObj = new THREE.Mesh(geom, mat);
  state.meshObj.raycast = function raycast(caster, out) { // clicks go through hidden faces
    if (!state.fixtureHidden) { THREE.Mesh.prototype.raycast.call(this, caster, out); return; }
    const all = [];
    THREE.Mesh.prototype.raycast.call(this, caster, all);
    out.push(...all.filter((h) => !isHidden(lookupFaceByTriIndex(h.faceIndex))));
  };
  state.fixture = new Set(state.model.fixture);
  state.fixtureHidden = false;
  scene.add(state.meshObj);

  // Crisp crease edges (skip on massive meshes to stay buttery smooth)
  if (nTris < 200000) {
    const em = new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.55 });
    state.edgeObj = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 24), em);
    state.edgeObj.visible = $('chk-edges').checked;
    scene.add(state.edgeObj);
  } else {
    state.edgeObj = null;
  }

  showFixture(true);
  $('cad-empty').classList.add('hidden');
  fitModel('iso');

  const dt = ((performance.now() - t0) / 1000).toFixed(2);
  const meta = state.model;
  $('model-name-label').textContent = `· ${meta.name}`;
  $('hud-meta').classList.remove('hidden');
  $('hud-meta').textContent =
    `${meta.n_faces.toLocaleString()} faces · ${meta.n_tris.toLocaleString()} tris · ` +
    `${(buf.byteLength / 1e6).toFixed(1)} MB (v${ver}) · ` +
    `${meta.cached ? 'cached' : `meshed in ${meta.timings?.total_s || '?'}s`} · ${dt}s`;
}

// The faces of the part, or all of them, as a geometry with the same corners.
function partGeometry() {
  const g = state.meshObj.geometry;
  if (!state.fixtureHidden || !state.triRanges) return g;
  const all = g.index.array;
  const idx = [];
  for (const r of state.triRanges) if (!state.fixture.has(r.fid)) for (let i = r.startTri * 3; i < r.endTri * 3; i++) idx.push(all[i]);
  const part = new THREE.BufferGeometry();
  part.setAttribute('position', g.getAttribute('position'));
  part.setIndex(idx);
  return part;
}
function showFixture(on) {
  const change = state.fixtureHidden === on;
  state.fixtureHidden = !on;
  for (const f of state.fixture) refreshFaceColor(f);
  state.meshObj.geometry.getAttribute('color').clearUpdateRanges(); // send all at once
  if (change && state.edgeObj) {
    state.edgeObj.geometry.dispose();
    state.edgeObj.geometry = new THREE.EdgesGeometry(partGeometry(), 24);
  }
  $('btn-fixture').classList.toggle('hidden', !state.fixture.size);
  $('btn-fixture').textContent = on ? 'Hide fixture' : 'Show fixture';
}
$('btn-fixture').addEventListener('click', () => showFixture(state.fixtureHidden));

// view: a name, or { n, up, target, width, height } to frame a PMI view.
function fitModel(view = 'iso') {
  if (!state.meshObj) return;
  let sphere = state.meshObj.geometry.boundingSphere;
  if (state.fixtureHidden) {
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    const pos = state.meshObj.geometry.getAttribute('position');
    for (const [fid, list] of state.faceVertexRanges) if (!state.fixture.has(fid)) for (const [start, n] of list) for (let i = start; i < start + n; i++) box.expandByPoint(p.fromBufferAttribute(pos, i));
    if (!box.isEmpty()) sphere = box.getBoundingSphere(new THREE.Sphere());
  }
  const c = view.target ? new THREE.Vector3(...view.target) : sphere.center.clone();
  const r = Math.max(sphere.radius, 1);
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(camera.aspect, 0.2));
  const minFov = Math.min(vFov, hFov);
  const dist = view.target // room for the part and its callouts, plus the depth in front of the target
    ? Math.max(view.height / 2 / Math.tan(vFov / 2), view.width / 2 / Math.tan(hFov / 2)) * 1.08 + Math.max(0, view.near - c.dot(new THREE.Vector3(...view.n)))
    : (r / Math.sin(minFov / 2)) * 1.18;
  const dirs = {
    iso: new THREE.Vector3(1, 0.75, 1).normalize(),
    front: new THREE.Vector3(0, 0, 1),
    top: new THREE.Vector3(0, 1, 0),
    right: new THREE.Vector3(1, 0, 0),
  };
  const d = view.n ? new THREE.Vector3(...view.n) : dirs[view] || dirs.iso;
  camera.near = Math.max(r * 0.001, 0.01);
  camera.far = r * 80;
  cancelCameraAnim();
  controls.stop();
  camera.up.set(...(view.up || (view === 'top' ? [0, 0, -1] : [0, 1, 0]))); // upright again
  camera.position.copy(c).addScaledVector(d, dist);
  controls.target.copy(c);
  camera.updateProjectionMatrix();
  controls.update();
}

function zoomToFaces(faceIds, instant = false) {
  if (!state.meshObj || !faceIds || !faceIds.length) return;
  const posAttr = state.meshObj.geometry.getAttribute('position');
  const nrmAttr = state.meshObj.geometry.getAttribute('normal');
  const pos = posAttr.array;
  const box = new THREE.Box3();
  const avgN = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const tmpN = new THREE.Vector3();
  let count = 0;

  for (const rawId of faceIds) {
    const fid = Number(rawId);
    const ranges = state.faceVertexRanges.get(fid);
    if (!ranges) continue;
    for (const [start, n] of ranges) {
      for (let i = start; i < start + n; i++) {
        tmp.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        box.expandByPoint(tmp);
        if (nrmAttr) {
          tmpN.fromBufferAttribute(nrmAttr, i);
          avgN.add(tmpN);
        }
        count++;
      }
    }
  }
  if (!count || box.isEmpty()) return;

  const sphere = new THREE.Sphere();
  box.getBoundingSphere(sphere);
  const center = sphere.center;
  const modelR = state.meshObj.geometry.boundingSphere?.radius || 100;
  // Keep comfortable framing so tiny holes don't put camera inside the casting
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(camera.aspect, 0.2));
  const minFov = Math.min(vFov, hFov);
  const idealDist = (Math.max(sphere.radius, modelR * 0.03) / Math.sin(minFov / 2)) * 1.85;
  const dist = Math.max(idealDist, modelR * 0.14);

  // Start from current viewing direction; if the feature clearly faces away, swing to the front side
  let dir = camera.position.clone().sub(controls.target).normalize();
  if (avgN.lengthSq() > 1e-6) {
    avgN.normalize();
    if (avgN.length() > 0.7 && dir.dot(avgN) < -0.15) {
      dir = avgN.clone().add(new THREE.Vector3(0.25, 0.2, 0.25)).normalize();
    }
  }

  const toPos = center.clone().addScaledVector(dir, dist);
  camera.near = Math.max(modelR * 0.0005, 0.01);
  camera.far = modelR * 80;
  camera.updateProjectionMatrix();

  if (instant) {
    cancelCameraAnim();
    camera.position.copy(toPos);
    controls.target.copy(center);
    controls.update();
  } else {
    controls.stop();
    camAnim = {
      fromPos: camera.position.clone(),
      toPos,
      fromTarget: controls.target.clone(),
      toTarget: center.clone(),
      startMs: performance.now(),
      durationMs: 420,
    };
  }
}

function hitAt(clientX, clientY) {
  if (!state.meshObj) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  mouseNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  mouseNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouseNdc, camera);
  const hits = raycaster.intersectObject(state.meshObj, false);
  if (!hits.length) return null;
  return { face: lookupFaceByTriIndex(hits[0].faceIndex), point: hits[0].point.toArray() };
}
const pickFaceAt = (x, y) => hitAt(x, y)?.face || 0;

// PMI callouts on the model. Created here so that it sees clicks before the face picking below.
const pmiView = createPmiView({
  state, scene, camera, controls, dom: renderer.domElement, $, hitAt, toast,
  fetchFaces: async (ids) => (await apiJson('/api/model/faces', { method: 'POST', body: JSON.stringify({ ids }) })).faces,
  save: (pmi) => apiJson('/api/project/pmi', { method: 'POST', body: JSON.stringify(pmi) }).catch((e) => toast(e.message, 'err')),
  onSelect: (key) => { // a callout belongs to one characteristic, also when others share its balloon
    const list = characteristics();
    const n = Number(key.slice(1));
    if (key[0] === 'b' && list.filter((c) => c.balloon === n).length < 2) selectBalloon(n, true, false);
    else if (key[0] !== 'd') measureUi.selectChar(list.find((c) => calloutKey(list, c) === key)?.id);
    else { switchTab('features'); measureUi.refresh(); } },
  flyTo: (v) => fitModel(v),
  busy: () => measureUi.drawing(), // clicks belong to the measuring path being drawn
});

let pointerDownPos = null;
let hoverTimer = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 0) pointerDownPos = [e.clientX, e.clientY];
});

renderer.domElement.addEventListener('pointermove', (e) => {
  if (!state.meshObj) return;
  if (e.buttons !== 0) return; // don't raycast while orbiting
  const delay = state.nTris > 200000 ? 110 : 16;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(async () => {
    const fid = pickFaceAt(e.clientX, e.clientY);
    if (fid === state.hoverFace) return;
    const prev = state.hoverFace;
    state.hoverFace = fid;
    if (prev) refreshFaceColor(prev);
    if (fid) {
      refreshFaceColor(fid);
      try {
        let info = state.faceInfoCache.get(fid);
        if (!info) {
          info = await apiJson(`/api/model/face/${fid}`);
          state.faceInfoCache.set(fid, info);
        }
        $('hud-hover').classList.remove('hidden');
        $('hud-hover').textContent = `Face #${fid} · ${info.description || info.type}`;
      } catch {}
    } else {
      $('hud-hover').classList.add('hidden');
    }
  }, delay);
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (state.skipPick) { state.skipPick = false; pointerDownPos = null; return; }
  if (e.button !== 0 || !pointerDownPos || !state.meshObj) return;
  const dx = e.clientX - pointerDownPos[0];
  const dy = e.clientY - pointerDownPos[1];
  pointerDownPos = null;
  if (Math.hypot(dx, dy) > 4) return; // user orbited
  if (measureUi.click(e)) return; // drawing a measuring path
  const fid = pickFaceAt(e.clientX, e.clientY);
  if (!fid) return;
  const targetSet = $('chk-pick-to').checked ? state.pickedTo : state.picked;
  if (targetSet.has(fid)) targetSet.delete(fid);
  else targetSet.add(fid);
  refreshFaceColor(fid);
  renderPickedChips();
});

document.querySelectorAll('[data-view]').forEach((btn) =>
  btn.addEventListener('click', () => { fitModel(btn.dataset.view); pmiView.showView(btn.dataset.view); })
);
$('btn-3d-fit').addEventListener('click', () => fitModel('iso'));
$('chk-edges').addEventListener('change', (e) => {
  if (state.edgeObj) state.edgeObj.visible = e.target.checked;
});

// ------------------------------------------------------------------ PDF Viewer
const pdfVp = $('pdf-viewport');
const pdfStage = $('pdf-stage');
const pdfImg = $('pdf-img');

function applyPdfTransform() {
  pdfStage.style.transform = `translate(${state.pdfPanX}px, ${state.pdfPanY}px) scale(${state.pdfZoom})`;
}

function fitPdf() {
  if (!state.pdf) return;
  const meta = state.pdf.pages[state.pdfPage];
  if (!meta) return;
  const vw = pdfVp.clientWidth || 400;
  const vh = pdfVp.clientHeight || 400;
  state.pdfZoom = Math.min(vw / meta.width, vh / meta.height) * 0.94;
  state.pdfPanX = (vw - meta.width * state.pdfZoom) / 2;
  state.pdfPanY = (vh - meta.height * state.pdfZoom) / 2;
  pdfUserMoved = false;
  applyPdfTransform();
}

let pdfUserMoved = false;
new ResizeObserver(() => {
  if (state.pdf && !pdfUserMoved) fitPdf();
}).observe(pdfVp);

function centerOnBalloon(b) {
  if (!b) return;
  const vw = pdfVp.clientWidth;
  const vh = pdfVp.clientHeight;
  // Close enough to read the text beside the balloon, but never zoomed out by it.
  const meta = state.pdf.pages[state.pdfPage];
  const whole = Math.min(vw / meta.width, vh / meta.height);
  const near = Math.min(5, Math.max(whole * 2, Math.min(whole * 12, 18 / b.r)));
  state.pdfZoom = Math.max(state.pdfZoom, near);
  pdfUserMoved = true; // a changed window size must not zoom out again
  state.pdfPanX = vw / 2 - b.cx * state.pdfZoom;
  state.pdfPanY = vh / 2 - b.cy * state.pdfZoom;
  applyPdfTransform();
}

async function showPdfPage(pageNum, centerBalloonObj = null) {
  if (!state.pdf) return;
  state.pdfPage = Math.max(0, Math.min(state.pdf.page_count - 1, pageNum));
  const meta = state.pdf.pages[state.pdfPage];
  $('pdf-page-label').textContent = `${state.pdfPage + 1} / ${state.pdf.page_count}`;
  pdfImg.width = meta.width;
  pdfImg.height = meta.height;
  $('pdf-empty').classList.add('hidden');
  pdfStage.classList.remove('hidden');
  renderPdfOverlays();
  if (centerBalloonObj) centerOnBalloon(centerBalloonObj);
  else fitPdf();
  const shown = state.pdfPage;
  pdfImg.removeAttribute('src');
  const src = await pageUrl(shown);
  if (state.pdf && state.pdfPage === shown) pdfImg.src = src;
}

function renderPdfOverlays() {
  const box = $('pdf-overlays');
  box.innerHTML = '';
  if (!state.pdf) { $('balloon-bar').classList.add('hidden'); return; }
  const meta = state.pdf.pages[state.pdfPage];
  if (!meta) return;
  const { color } = state.pdf.marks;
  $('sel-balloon-color').value = color || BALLOON_COLORS[0][1];
  box.style.setProperty('--balloon', $('sel-balloon-color').value);
  for (const c of state.pdf.marks.covers) {
    if (c.page !== state.pdfPage) continue;
    const spot = document.createElement('div');
    spot.className = 'balloon-cover';
    Object.assign(spot.style, { left: `${c.cx}px`, top: `${c.cy}px`, width: `${c.r * 2}px`, height: `${c.r * 2}px` });
    box.append(spot);
  }
  const onlyCircled = $('chk-circled-only').checked;
  for (const b of meta.balloons) {
    if (onlyCircled && !b.circled) continue;
    const el = document.createElement('div');
    el.className = 'balloon-hit';
    el.title = `Balloon ${b.n}. Drag to move it, right-click for more.`;
    if (b.circled) el.classList.add('circled');
    if (b.mine) drawOwnBalloon(el, b); else dragBalloon(el, b, 'cx', 'cy');
    el.dataset.n = b.n;
    if (b.row?.uncertain && !characteristics().some((c) => c.balloon === b.n)) el.classList.add('unsure');
    const L = state.links[String(b.n)];
    if (L) el.classList.add(L.reviewed === false ? 'linked-unreviewed' : 'linked-reviewed');
    if (b.n === state.curBalloon) el.classList.add('selected');
    el.style.left = `${b.cx}px`;
    el.style.top = `${b.cy}px`;
    el.style.width = `${b.r * 2}px`;
    el.style.height = `${b.r * 2}px`;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dragged) { dragged = false; return; }
      selectBalloon(b.n, false);
    });
    box.appendChild(el);
  }
  showBalloonBar();
}

let pdfDragging = false;
let pdfDragStart = [0, 0, 0, 0];
pdfVp.addEventListener('pointerdown', (e) => {
  if (e.button === 2) return; // the right button draws a box or opens the menu
  if (e.target.classList.contains('balloon-hit') || e.target.closest('.balloon-bar') || e.target.closest('button, a, input, label, .empty-state')) return;
  pdfDragging = true;
  pdfDragStart = [e.clientX, e.clientY, state.pdfPanX, state.pdfPanY];
  pdfVp.setPointerCapture(e.pointerId);
});
pdfVp.addEventListener('pointermove', (e) => {
  if (!pdfDragging) return;
  pdfUserMoved = true;
  state.pdfPanX = pdfDragStart[2] + (e.clientX - pdfDragStart[0]);
  state.pdfPanY = pdfDragStart[3] + (e.clientY - pdfDragStart[1]);
  applyPdfTransform();
});
pdfVp.addEventListener('pointerup', () => { pdfDragging = false; });
pdfVp.addEventListener('wheel', (e) => {
  e.preventDefault();
  pdfUserMoved = true;
  const rect = pdfVp.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const factor = e.deltaY < 0 ? 1.15 : 0.87;
  const newZoom = Math.max(0.1, Math.min(5, state.pdfZoom * factor));
  const k = newZoom / state.pdfZoom;
  state.pdfPanX = mx - (mx - state.pdfPanX) * k;
  state.pdfPanY = my - (my - state.pdfPanY) * k;
  state.pdfZoom = newZoom;
  applyPdfTransform();
}, { passive: false });

$('btn-pdf-prev').addEventListener('click', () => showPdfPage(state.pdfPage - 1));
$('btn-pdf-next').addEventListener('click', () => showPdfPage(state.pdfPage + 1));
$('btn-pdf-fit').addEventListener('click', fitPdf);
$('chk-circled-only').addEventListener('change', renderPdfOverlays);
$('btn-go-balloon').addEventListener('click', () => {
  const n = parseInt($('inp-go-balloon').value, 10);
  if (n > 0) selectBalloon(n, true);
});
$('inp-go-balloon').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('btn-go-balloon').click();
});

// ------------------------------------------------------------------ The user's own balloons on the drawing
let dragged = false;
const markOf = (n) => state.pdf?.marks?.mine.find((b) => b.n === n);
const pdfPoint = (e) => { const r = pdfVp.getBoundingClientRect(); return [(e.clientX - r.left - state.pdfPanX) / state.pdfZoom, (e.clientY - r.top - state.pdfPanY) / state.pdfZoom]; };

function drawOwnBalloon(el, b) {
  el.classList.add('own');
  el.textContent = b.n;
  el.style.fontSize = `${numberSize(b.n, b.r)}px`;
  dragBalloon(el, b, 'cx', 'cy');
}
function dragBalloon(el, b, kx, ky) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const [x0, y0] = pdfPoint(e);
    const from = [b[kx], b[ky]];
    let mark = markOf(b.n);
    let moved = false;
    const move = (ev) => {
      const [x, y] = pdfPoint(ev);
      if (!moved && Math.hypot(x - x0, y - y0) * state.pdfZoom < 4) return;
      moved = true;
      if (!mark) mark = takeOver(b);
      mark[kx] = b[kx] = from[0] + x - x0;
      mark[ky] = b[ky] = from[1] + y - y0;
      renderPdfOverlays();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (!moved) return;
      dragged = true;
      setTimeout(() => { dragged = false; }, 0);
      sendMarks(state.pdf.marks);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
}
// Makes a printed balloon the user's own: the printed one is covered with a white spot and drawn again.
function takeOver(b) {
  const { marks } = state.pdf;
  const { n, page, cx, cy } = b;
  const old = b.r;
  const r = balloonSize(marks, state.pdf.pages) || old;
  const mark = { n, page, cx, cy, r, ax: cx, ay: cy, row: null };
  marks.mine.push(mark);
  marks.removed.push(`${page}:${n}`);
  if (b.circled) marks.covers.push({ page, cx, cy, r: old * 1.1 });
  const shown = state.pdf.pages[page].balloons;
  shown[shown.indexOf(b)] = Object.assign(b, { r, mine: true, circled: true, ax: cx, ay: cy });
  return mark;
}
$('sel-balloon-color').replaceChildren(...BALLOON_COLORS.map(([name, c]) => new Option(name, c)));
// Printed balloons are drawn again, so that a new color or size holds for every balloon on every page.
function takeOverAll() {
  for (const p of state.pdf.pages) for (const b of [...p.balloons]) if (b.circled && !markOf(b.n)) takeOver(b);
}
function resizeBalloons(k) {
  if (!state.pdf) return;
  const { marks, pages } = state.pdf;
  const size = balloonSize(marks, pages);
  if (!size) { toast('Place a balloon first', 'info'); return; }
  takeOverAll();
  marks.size = balloonSize({ size: size * k, mine: [] }, pages);
  sendMarks(marks);
}
$('btn-balloon-smaller').addEventListener('click', () => resizeBalloons(1 / 1.15));
$('btn-balloon-larger').addEventListener('click', () => resizeBalloons(1.15));
$('sel-balloon-color').addEventListener('change', (e) => {
  if (!state.pdf) return;
  takeOverAll();
  state.pdf.marks.color = e.target.value;
  sendMarks(state.pdf.marks);
});
async function sendMarks(marks) {
  try {
    state.pdf = await apiJson('/api/pdf/marks', { method: 'POST', body: JSON.stringify(marks) });
    renderPdfOverlays();
  } catch (e) { toast(e.message, 'err'); }
}
const characteristics = () => measureUi.saveData?.()?.characteristics || [];
const printedNumbers = () => state.pdf.pages.flatMap((p) => p.balloons.map((b) => b.n));
function nextNumber(there = new Set(printedNumbers())) { // first a characteristic that has a number but no balloon yet, then one after the highest
  const waiting = [...characteristics().map((c) => c.balloon), ...Object.keys(state.links).map(Number)].filter((n) => n > 0 && !there.has(n));
  return waiting.length ? Math.min(...waiting) : Math.max(0, ...there) + 1;
}
let hintTimer = null;
function hint(text, ms = 0) {
  clearTimeout(hintTimer);
  $('balloon-hint').textContent = text;
  $('balloon-hint').classList.toggle('hidden', !text);
  if (ms) hintTimer = setTimeout(() => hint(''), ms);
}
// The box: drag with the right button, or press Select area and drag once with the left. Its text goes into a new
// balloon, or into balloon `into` when the box was asked for from there.
let boxTool = null;
function armBox(into = null) {
  if (!state.pdf) { toast('Open a drawing first', 'err'); return; }
  closePick();
  boxTool = { into };
  pdfVp.classList.add('boxing');
  $('btn-balloon').classList.add('active');
  hint(into ? `Drag a box around the text of balloon ${into}. Esc cancels.` : 'Drag a box around a dimension or a tolerance frame. Esc cancels.');
}
function dropBox() {
  if (!boxTool) return;
  boxTool = null;
  pdfVp.classList.remove('boxing');
  $('btn-balloon').classList.remove('active');
  hint('');
}
$('btn-balloon').addEventListener('click', () => (boxTool ? dropBox() : armBox()));
$('btn-balloon-read').addEventListener('click', () => armBox(state.curBalloon));
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  dropBox();
  closePick();
});
let areaBox = null; // shown until its text has been used
function drawArea(box) {
  areaBox?.remove();
  areaBox = null;
  if (!box) return;
  areaBox = Object.assign(document.createElement('div'), { className: 'area-box' });
  areaBox.style.borderWidth = `${2 / state.pdfZoom}px`;
  Object.assign(areaBox.style, { left: `${box[0]}px`, top: `${box[1]}px`, width: `${box[2] - box[0]}px`, height: `${box[3] - box[1]}px` });
  pdfStage.append(areaBox);
}
function rightMenu(target, clientX, clientY, [x, y]) {
  const hit = target.closest?.('.balloon-hit');
  if (hit) { balloonMenu(Number(hit.dataset.n), clientX, clientY); return; }
  const page = state.pdf.pages[state.pdfPage];
  if (x < 0 || y < 0 || x > page.width || y > page.height) return;
  showMenu(clientX, clientY, [{ label: 'Add balloon here', run: () => addBalloon(state.pdfPage, x, y) }, { label: 'Read text from a box', run: () => armBox() }]);
}
let rightDone = 0;
let rightHeld = false;
pdfVp.addEventListener('pointerdown', (e) => {
  const right = e.button === 2;
  if (!state.pdf || (!right && !(boxTool && e.button === 0)) || e.target.closest('.balloon-bar, .empty-state')) return;
  e.stopPropagation();
  e.preventDefault();
  rightHeld = right;
  const { target } = e;
  const from = pdfPoint(e);
  const [cx, cy] = [e.clientX, e.clientY];
  const page = state.pdf.pages[state.pdfPage];
  let box = null;
  const move = (ev) => {
    if (!box && Math.hypot(ev.clientX - cx, ev.clientY - cy) < 6) return;
    if (!box) closePick();
    const to = pdfPoint(ev);
    const [xs, ys] = [0, 1].map((i) => [from[i], to[i]].map((v) => Math.max(0, Math.min([page.width, page.height][i], v))).sort((a, b) => a - b));
    box = [xs[0], ys[0], xs[1], ys[1]];
    drawArea(box);
  };
  const end = (ev) => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', end, true);
    rightHeld = false;
    if (right) rightDone = performance.now();
    const big = box && box[2] - box[0] > 3 && box[3] - box[1] > 3;
    if (ev.type === 'pointercancel' || (box && !big)) { drawArea(null); return; }
    if (big) { const into = boxTool?.into || null; dropBox(); readBox(page.page, box, into); return; }
    if (right) { dropBox(); rightMenu(target, cx, cy, from); }
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
}, true);
pdfVp.addEventListener('contextmenu', (e) => {
  if (!state.pdf || e.target.closest('.balloon-bar')) return;
  e.preventDefault();
  if (rightHeld || performance.now() - rightDone < 500) return; // the mouse button is handled above; this is for touch and the keyboard
  rightMenu(e.target, e.clientX, e.clientY, pdfPoint(e));
});
// The text as it looks on the drawing, with the symbol of a tolerance frame.
function shownText(row, text) {
  const k = state.gdtKinds.find((x) => x.id === kindIn(row));
  return `${k ? `${k.symbol} ` : ''}${(k ? row.text_on_drawing.replace(kindWords(), '') : row.text_on_drawing || text).trim()}`;
}
let reading = 0;
async function readBox(page, box, into) {
  const id = ++reading;
  const slow = setTimeout(() => hint('Reading the text in the box...'), 250);
  try {
    const { items } = await apiJson('/api/pdf/read-area', { method: 'POST', body: JSON.stringify({ page, box }) });
    if (id !== reading) return;
    if (items.length > 1) { choose(page, box, items, into); return; }
    if (into) {
      if (items.length) await fillFrom(into, items[0].row);
      else toast('No text could be read in the box', 'info');
    } else await addFrom(page, items.length ? items : [{ row: null, box }]);
    drawArea(null);
  } catch (err) { toast(err.message, 'err'); drawArea(null); } finally { clearTimeout(slow); if (id === reading) hint(''); }
}
function closePick() {
  if ($('area-pick').classList.contains('hidden')) return;
  $('area-pick').classList.add('hidden');
  drawArea(null);
  if (state.pdf) showBalloonBar();
}
// More than one text in the box: the user says which ones get a balloon.
function choose(page, box, items, into) {
  const form = $('area-pick');
  const make = (tag, props, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };
  const ticks = items.map((it, i) => make('input', { type: into ? 'radio' : 'checkbox', name: 'area-item', checked: into ? i === 0 : Boolean(it.row.nominal || it.row.gdt) }));
  const add = make('button', { type: 'submit', className: 'btn btn-sm btn-primary' });
  const count = () => { const n = ticks.filter((t) => t.checked).length; add.disabled = !n; add.textContent = into ? `Use for balloon ${into}` : n === 1 ? 'Add 1 balloon' : `Add ${n} balloons`; };
  ticks.forEach((t) => t.addEventListener('change', count));
  form.replaceChildren(make('b', {}, into ? `Which text belongs to balloon ${into}?` : `${items.length} texts in the box. Each one gets its own balloon.`),
    ...items.map((it, i) => make('label', { className: 'area-item' }, ticks[i], shownText(it.row, it.text), ...(it.row.uncertain ? [make('small', {}, 'not sure')] : []))),
    make('span', { className: 'btn-set' }, add, make('button', { type: 'button', className: 'btn btn-sm', textContent: 'Cancel', onclick: closePick })));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const picked = items.filter((_, i) => ticks[i].checked);
    closePick();
    try { if (into) await fillFrom(into, picked[0].row); else await addFrom(page, picked); } catch (err) { toast(err.message, 'err'); }
  };
  count();
  $('balloon-bar').classList.add('hidden');
  form.classList.remove('hidden');
  add.focus({ preventScroll: true });
}
async function addFrom(page, items) {
  await measureUi.settled?.();
  const there = new Set(printedNumbers());
  const list = items.map((it) => { const n = nextNumber(there); there.add(n); return { n, row: it.row, box: it.box, size: it.size }; });
  state.pdf = await apiJson('/api/pdf/balloons', { method: 'POST', body: JSON.stringify({ page, list }) });
  renderPdfOverlays();
  await selectBalloon(list[0].n, false);
  if (list.length > 1) toast(`Added balloons ${list.map((l) => l.n).join(', ').replace(/, (\d+)$/, ' and $1')}`, 'ok');
}
async function fillFrom(n, row) { // into a balloon that is already there
  if (!markOf(n)) takeOver(state.pdf.pages[state.pdfPage].balloons.find((b) => b.n === n));
  const mark = markOf(n);
  mark.row = row;
  mark.kind = kindIn(row) || (row.gdt ? mark.kind : '');
  if (row.gdt && mark.kind) row.category = mark.kind.replace(/_/g, ' ');
  await sendMarks(state.pdf.marks);
  await measureUi.fillBalloon(n);
  await selectBalloon(n, false, false);
}
async function addBalloon(page, x, y) {
  try {
    await measureUi.settled?.();
    const n = nextNumber();
    state.pdf = await apiJson('/api/pdf/balloon', { method: 'POST', body: JSON.stringify({ page, x, y, n }) });
    await selectBalloon(n, false);
  } catch (err) { toast(err.message, 'err'); }
}

let sizeTypes = null;
function showBalloonBar() {
  const n = state.curBalloon;
  const seen = state.pdf?.pages[state.pdfPage]?.balloons.find((b) => b.n === n);
  $('balloon-bar').classList.toggle('hidden', !seen);
  if (!seen) return;
  sizeTypes ||= [['', 'Choose...'], ['diameter', 'Ø Diameter'], ['radius', 'R Radius'], ['linear', '↔ Distance'], ['angle', '∡ Angle']];
  const sel = $('sel-balloon-type');
  if (!sel.options.length) sel.replaceChildren(...sizeTypes.map(([v, t]) => new Option(t, v)), ...state.gdtKinds.map((k) => new Option(`${k.symbol} ${k.label}`, k.id)));
  const mark = markOf(n);
  const has = Boolean(state.links[n]) || characteristics().some((c) => c.balloon === n);
  $('inp-balloon-n').value = n;
  document.querySelectorAll('.balloon-own').forEach((el) => el.classList.toggle('hidden', !mark || has));
  $('btn-balloon-delete').textContent = mark || seen.circled ? 'Delete balloon' : 'Not a balloon';
  if (mark) {
    $('inp-balloon-text').value = mark.row?.text_on_drawing || '';
    sel.value = mark.kind || kindIn(mark.row) || mark.row?.dim_type || '';
  }
  const unsure = Boolean(mark?.row?.uncertain) && !has;
  $('balloon-note').classList.toggle('unsure', unsure);
  $('btn-balloon-sure').classList.toggle('hidden', !unsure);
  $('balloon-note').textContent = !mark ? 'Printed on the drawing. Drag it to move it.' : has ? 'Its values are in the Characteristics tab.' : unsure ? 'Read from the picture and not certain. Compare it with the drawing.' : mark.row?.text_on_drawing ? mark.row.gdt && !mark.kind && !/[a-z]{5}/i.test(mark.row.text_on_drawing) ? 'The symbol could not be read. Choose the type.' : 'Read from the drawing. Check it.' : 'No text could be read here. Press Read from a box and drag around it, or type it.';
}
async function editMark(change) {
  const n = state.curBalloon;
  const mark = markOf(n);
  if (!mark) return;
  change(mark);
  await sendMarks(state.pdf.marks);
  await selectBalloon(n, false, false);
}
const kindIn = (row) => state.gdtKinds.find((k) => (row?.text_on_drawing || '').toLowerCase().includes(k.id.replace(/_/g, ' ')))?.id || '';
const kindWords = () => new RegExp(`\\b(${state.gdtKinds.map((k) => k.id.replace(/_/g, ' ')).join('|')})\\b`, 'ig');
$('inp-balloon-text').addEventListener('change', (e) => editMark((m) => {
  const { kind } = m;
  m.row = parseDimension(e.target.value);
  m.kind = kindIn(m.row);
  if (!m.kind && state.gdtKinds.some((k) => k.id === kind) && (m.row.gdt || !m.row.nominal || /^Ø?\s*[\d.]+$/.test(m.row.text_on_drawing))) { // the type was chosen first, and only the value typed
    m.row = { ...parseDimension(`${kind.replace(/_/g, ' ')} ${m.row.text_on_drawing}`), category: kind.replace(/_/g, ' ') };
    m.kind = kind;
  }
}));
$('btn-balloon-sure').addEventListener('click', () => editMark((m) => { delete m.row.uncertain; }));
$('sel-balloon-type').addEventListener('change', (e) => editMark((m) => {
  const v = e.target.value;
  const text = (m.row?.text_on_drawing || '').replace(kindWords(), '').trim();
  const gdt = state.gdtKinds.some((k) => k.id === v);
  m.kind = gdt ? v : '';
  m.row = parseDimension(gdt && text ? `${v.replace(/_/g, ' ')} ${text}` : text);
  if (gdt) Object.assign(m.row, { gdt: true, category: v.replace(/_/g, ' ') });
  if (!gdt && v) { m.row.dim_type = v; delete m.row.gdt; }
}));
// Changes a balloon's number everywhere: drawing, link, callout and characteristic. to = null takes it away.
async function changeBalloon(from, to) {
  const copy = JSON.parse(await workCopy());
  const c = copy.measure?.characteristics.find((x) => x.balloon === from);
  const taken = to && (printedNumbers().includes(to) || copy.links[to] || copy.measure?.characteristics.some((x) => x.balloon === to));
  if (taken) throw new Error(`Balloon ${to} is already used`);
  for (const x of copy.measure?.characteristics || []) if (x.balloon === from) x.balloon = to;
  if (copy.links[from]) { if (to) copy.links[to] = { ...copy.links[from], balloon: to }; delete copy.links[from]; }
  const spot = copy.pmi.items?.[`b${from}`];
  if (spot) { copy.pmi.items[to ? `b${to}` : `c${c?.id}`] = spot; delete copy.pmi.items[`b${from}`]; }
  let mark = copy.marks.mine.find((b) => b.n === from);
  if (!mark) { // printed on the drawing
    const b = state.pdf.pages[state.pdfPage].balloons.find((x) => x.n === from);
    copy.marks.removed.push(`${b.page}:${from}`);
    if (b.circled) copy.marks.covers.push({ page: b.page, cx: b.cx, cy: b.cy, r: b.r * 1.1 });
    const known = await apiJson(`/api/pdf/prefill/${from}`);
    mark = { n: from, page: b.page, cx: b.cx, cy: b.cy, r: b.r, ax: b.cx, ay: b.cy, row: known.row || null };
    copy.marks.mine.push(mark);
  }
  if (to) mark.n = to;
  else copy.marks.mine = copy.marks.mine.filter((b) => b !== mark);
  state.curBalloon = to;
  await useCopy(copy);
  return c;
}
$('inp-balloon-n').addEventListener('change', async (e) => {
  const from = state.curBalloon;
  const to = Number(e.target.value);
  if (to === from) return;
  try {
    if (!Number.isInteger(to) || to < 1 || to > 9999) throw new Error('Type a whole number from 1 to 9999');
    await changeBalloon(from, to);
    await selectBalloon(to, false, false);
  } catch (err) { toast(err.message, 'err'); state.curBalloon = from; showBalloonBar(); }
});
const focusOn = (el) => { el?.focus(); el?.select?.(); };
async function deleteBalloon(n) {
  try {
    const c = await changeBalloon(n, null);
    toast(`Balloon ${n} deleted.${c ? ' Its characteristic is kept without a number.' : ''} Undo brings it back.`, 'info');
  } catch (err) { toast(err.message, 'err'); }
}
$('btn-balloon-delete').addEventListener('click', () => deleteBalloon(state.curBalloon));
// The right-click menu of a balloon on the drawing.
async function balloonMenu(n, x, y) {
  await selectBalloon(n, false, false);
  const c = characteristics().find((k) => k.balloon === n);
  const linked = (state.links[n]?.faces || []).length > 0;
  const pick = async (id) => { try { await measureUi.linkBalloon(n, id); if (!id) toast('Now click the feature on the CAD', 'info'); } catch (e) { toast(e.message, 'err'); } };
  const list = measureUi.features?.() || [];
  showMenu(x, y, [{ head: `Balloon ${n}` },
    linked && { label: 'Show on the CAD', run: () => { selectBalloon(n, false, true); pmiView.showView('all'); pmiView.select(...calloutsOf(n)); } },
    state.model && { label: 'Link to a feature', sub: [{ label: 'Click it on the CAD', run: () => pick(null) }, list.length && '-', ...list.slice(0, 40).map((f) => ({ label: f.name, checked: Boolean(c?.features.includes(f.id)), run: () => pick(f.id) }))] },
    { label: 'Edit value', run: async () => {
      if (c) { await measureUi.select(n, true); setTimeout(() => focusOn(document.querySelector('#tab-chars #mp-open :is([data-k=nominal], [data-g=value])')), 80); return; } // the panel is drawn once the mouse button is up
      if (!markOf(n)) { takeOver(state.pdf.pages[state.pdfPage].balloons.find((b) => b.n === n)); await sendMarks(state.pdf.marks); }
      focusOn($('inp-balloon-text'));
    } },
    { label: 'Read its text from a box', run: () => armBox(n) },
    { label: 'Change number', run: () => focusOn($('inp-balloon-n')) },
    '-', { label: 'Delete balloon', danger: true, run: () => deleteBalloon(n) }]);
}
$('btn-balloon-close').addEventListener('click', () => { state.curBalloon = null; renderPdfOverlays(); });
$('balloon-bar').addEventListener('submit', (e) => { e.preventDefault(); document.activeElement?.blur(); });
$('btn-ballooned').addEventListener('click', async () => {
  try {
    const { count } = await apiJson('/api/pdf/ballooned', { method: 'POST' });
    toast(`Downloaded the drawing with ${count} balloon${count === 1 ? '' : 's'}`, 'ok');
  } catch (e) { toast(e.message, 'err'); }
});

// ------------------------------------------------------------------ Balloon / Inspector
function switchTab(name) {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

function updateCalloutVisibility() {
  const mode = $('sel-callout').value;
  $('grp-size').classList.toggle('hidden', mode === 'gdt');
  $('grp-dim-type').classList.toggle('hidden', mode === 'distance');
  $('grp-gdt').classList.toggle('hidden', mode !== 'gdt');
  $('grp-to-faces').classList.toggle('hidden', mode !== 'distance');
  renderFcfPreview();
}

function renderFcfPreview() {
  const box = $('fcf-preview');
  const k = state.gdtKinds.find((x) => x.id === $('sel-gdt-kind').value);
  const sym = k ? k.symbol : '⌖';
  const dia = $('chk-gdt-dia').checked ? '⌀' : '';
  const val = $('ed-gdt-val').value || '?';
  const mod = $('sel-gdt-mod').value;
  const modSym = { M: 'Ⓜ', L: 'Ⓛ', F: 'Ⓕ', T: 'Ⓣ' }[mod] || '';
  const cells = [sym, `${dia}${val} ${modSym}`.trim()];
  ['sel-ref1', 'sel-ref2', 'sel-ref3'].forEach((id) => {
    const v = $(id).value;
    if (v) cells.push(v);
  });
  box.innerHTML = cells.map((c) => `<span class="fcf-cell">${esc(c)}</span>`).join('');
}

['sel-callout', 'sel-gdt-kind', 'ed-gdt-val', 'sel-gdt-mod', 'chk-gdt-dia', 'sel-ref1', 'sel-ref2', 'sel-ref3'].forEach((id) => {
  $(id).addEventListener('change', updateCalloutVisibility);
  $(id).addEventListener('input', renderFcfPreview);
});

function refreshDatumSelects() {
  const opts = ['<option value="">—</option>']
    .concat(Object.keys(state.datums).sort().map((k) => `<option value="${k}">${k}</option>`))
    .join('');
  ['sel-ref1', 'sel-ref2', 'sel-ref3'].forEach((id) => {
    const cur = $(id).value;
    $(id).innerHTML = opts;
    $(id).value = cur;
  });
}

function renderPickedChips() {
  $('picked-count').textContent = state.picked.size;
  const pbox = $('picked-chips');
  if (!state.picked.size) {
    pbox.innerHTML = '<span class="muted-xs">Click faces in the 3D view</span>';
  } else {
    pbox.innerHTML = '';
    [...state.picked].sort((a, b) => a - b).forEach((fid) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.innerHTML = `#${fid} <button title="Remove">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.picked.delete(fid);
        refreshFaceColor(fid);
        renderPickedChips();
      });
      pbox.appendChild(chip);
    });
  }

  $('to-count').textContent = state.pickedTo.size;
  const tbox = $('to-chips');
  if (!state.pickedTo.size) {
    tbox.innerHTML = '<span class="muted-xs">Toggle "Pick TO" above and click faces</span>';
  } else {
    tbox.innerHTML = '';
    [...state.pickedTo].sort((a, b) => a - b).forEach((fid) => {
      const chip = document.createElement('span');
      chip.className = 'chip to-chip';
      chip.innerHTML = `#${fid} <button title="Remove">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        state.pickedTo.delete(fid);
        refreshFaceColor(fid);
        renderPickedChips();
      });
      tbox.appendChild(chip);
    });
  }
}

$('btn-zoom-picks').addEventListener('click', () => {
  const all = [...state.picked, ...state.pickedTo];
  if (!all.length) return toast('Pick or select a linked face first', 'info');
  zoomToFaces(all);
});

$('btn-clear-picks').addEventListener('click', () => {
  state.picked.clear();
  state.coaxHighlight.clear();
  repaintAllFaces();
  renderPickedChips();
});
$('btn-clear-to').addEventListener('click', () => {
  state.pickedTo.clear();
  repaintAllFaces();
  renderPickedChips();
});

// Turns the drawing to a balloon and marks it.
const balloonOnDrawing = (n) => state.pdf?.pages.flatMap((p) => p.balloons.map((b) => ({ page: p.page, b }))).find((x) => x.b.n === n);
async function showBalloon(n) {
  const at = balloonOnDrawing(n);
  if (!at) return;
  state.curBalloon = n;
  $('inp-go-balloon').value = n;
  if (at.page !== state.pdfPage) await showPdfPage(at.page, at.b);
  else { centerOnBalloon(at.b); renderPdfOverlays(); }
}

let fromBalloon = null; // the balloon the user clicked last. Its characteristic, also a new one, must not move the drawing under the mouse
// The callouts of a balloon: one for every characteristic with its number.
function calloutsOf(n) {
  const list = characteristics();
  const keys = list.filter((c) => c.balloon === n).map((c) => calloutKey(list, c));
  return keys.length ? keys : [`b${n}`];
}
async function selectBalloon(n, center = false, zoom = true) {
  state.curBalloon = n;
  $('cur-balloon-badge').textContent = `#${n}`;
  $('inp-go-balloon').value = n;
  pmiView.select(...calloutsOf(n));
  state.coaxHighlight.clear();
  $('coax-list').classList.add('hidden');
  $('btn-add-coax-match').classList.add('hidden');

  // Switch PDF page if balloon lives on another page
  if (state.pdf) {
    let found = null;
    for (const p of state.pdf.pages) {
      const b = p.balloons.find((x) => x.n === n);
      if (b) { found = { page: p.page, b }; break; }
    }
    if (found) {
      if (found.page !== state.pdfPage) await showPdfPage(found.page, found.b);
      else if (center) centerOnBalloon(found.b);
    }
  }

  const existing = state.links[String(n)];
  state.picked.clear();
  state.pickedTo.clear();
  if (existing) {
    (existing.faces || []).forEach((f) => state.picked.add(Number(f)));
    (existing.faces2 || []).forEach((f) => state.pickedTo.add(Number(f)));
    $('sel-callout').value = existing.callout || 'size';
    $('sel-dim-type').value = existing.dim_type || 'diameter';
    $('ed-nominal').value = existing.nominal || '';
    $('ed-tol').value = existing.tolerance || '';
    $('ed-drawing-text').value = existing.text_on_drawing || '';
    $('chk-reviewed').checked = existing.reviewed !== false;
    if (existing.gdt) {
      $('sel-gdt-kind').value = existing.gdt.kind || 'position';
      $('ed-gdt-val').value = existing.gdt.value || '';
      $('chk-gdt-dia').checked = !!existing.gdt.dia;
      $('sel-gdt-mod').value = existing.gdt.mod || '';
      const refs = existing.gdt.refs || [];
      $('sel-ref1').value = refs[0] || '';
      $('sel-ref2').value = refs[1] || '';
      $('sel-ref3').value = refs[2] || '';
    }
  } else {
    // Try prefill from balloon_table.csv
    try {
      const pf = await apiJson(`/api/pdf/prefill/${n}`);
      if (pf.found) {
        const r = pf.row;
        $('ed-drawing-text').value = r.text_on_drawing || '';
        $('ed-nominal').value = r.nominal || '';
        $('ed-tol').value = r.tolerance || '';
        $('sel-dim-type').value = (r.dim_type || 'diameter').toLowerCase().includes('rad') ? 'radius' : 'diameter';
        if (pf.gdt_guess) {
          $('sel-callout').value = 'gdt';
          $('sel-gdt-kind').value = pf.gdt_guess.kind;
          $('ed-gdt-val').value = pf.gdt_guess.value || '';
          $('chk-gdt-dia').checked = !!pf.gdt_guess.dia;
          $('sel-gdt-mod').value = pf.gdt_guess.mod || '';
          const refs = pf.gdt_guess.refs || [];
          $('sel-ref1').value = refs[0] || '';
          $('sel-ref2').value = refs[1] || '';
          $('sel-ref3').value = refs[2] || '';
        } else {
          $('sel-callout').value = 'size';
        }
      }
    } catch {}
    $('chk-reviewed').checked = true;
  }

  updateCalloutVisibility();
  renderPickedChips();
  repaintAllFaces();
  renderPdfOverlays();
  if (zoom && existing && (state.picked.size || state.pickedTo.size)) {
    zoomToFaces([...state.picked, ...state.pickedTo]);
  }
  fromBalloon = n;
  await measureUi.select(n);
}

// Coaxial finder
$('btn-find-coax').addEventListener('click', async () => {
  if (!state.model) return toast('Load a STEP model first', 'err');
  const first = [...state.picked][0];
  if (!first) return toast('Pick a cylinder or cone face first', 'err');
  const nomRaw = parseFloat($('ed-nominal').value.replace(',', '.'));
  const res = await apiJson('/api/model/coaxial', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      seed_face_id: first,
      nominal: Number.isFinite(nomRaw) ? nomRaw : null,
      is_radius: $('sel-dim-type').value === 'radius',
    }),
  });
  state.coaxFaces = res.faces;
  state.coaxHighlight = new Set(res.faces.filter((f) => f.match).map((f) => f.face_id));
  repaintAllFaces();
  const list = $('coax-list');
  list.classList.remove('hidden');
  const matches = res.faces.filter((f) => f.match);
  $('btn-add-coax-match').classList.toggle('hidden', matches.length === 0);
  list.innerHTML = res.faces.length
    ? ''
    : '<span class="muted-xs">No coaxial round faces found</span>';
  res.faces.forEach((f) => {
    const row = document.createElement('div');
    row.className = `coax-item ${f.match ? 'match' : ''}`;
    row.innerHTML = `<span>#${f.face_id} Ø${f.dmin.toFixed(2)}${f.dmax - f.dmin > 0.01 ? '–' + f.dmax.toFixed(2) : ''} (${f.angle}°)</span><span>${f.match ? '★ match' : '+ add'}</span>`;
    row.addEventListener('click', () => {
      state.picked.add(f.face_id);
      refreshFaceColor(f.face_id);
      renderPickedChips();
    });
    list.appendChild(row);
  });
  toast(`Found ${res.faces.length} coaxial faces (${matches.length} matching nominal)`, 'ok');
});

$('btn-add-coax-match').addEventListener('click', () => {
  state.coaxFaces.filter((f) => f.match).forEach((f) => state.picked.add(f.face_id));
  repaintAllFaces();
  renderPickedChips();
});

// Save / delete link & datums
async function saveLink(reviewedOverride = null) {
  if (!state.curBalloon) return toast('Select a balloon first', 'err');
  if (!state.picked.size) return toast('Pick at least one 3D face', 'err');
  const mode = $('sel-callout').value;
  const payload = {
    balloon: state.curBalloon,
    callout: mode,
    dim_type: $('sel-dim-type').value,
    nominal: $('ed-nominal').value.trim(),
    tolerance: $('ed-tol').value.trim(),
    text_on_drawing: $('ed-drawing-text').value.trim(),
    faces: [...state.picked],
    faces2: [...state.pickedTo],
    reviewed: reviewedOverride !== null ? reviewedOverride : $('chk-reviewed').checked,
  };
  if (mode === 'gdt') {
    payload.gdt = {
      kind: $('sel-gdt-kind').value,
      value: $('ed-gdt-val').value.trim(),
      dia: $('chk-gdt-dia').checked,
      mod: $('sel-gdt-mod').value || null,
      refs: ['sel-ref1', 'sel-ref2', 'sel-ref3'].map((id) => $(id).value).filter(Boolean),
    };
  }
  const proj = await apiJson('/api/project/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  applyProject(proj);
  toast(`Linked balloon #${state.curBalloon}`, 'ok');
}

$('btn-link').addEventListener('click', () => saveLink().catch((e) => toast(e.message, 'err')));
$('btn-approve-next').addEventListener('click', async () => {
  try {
    await saveLink(true);
    if (!state.pdf) return;
    const all = state.pdf.pages.flatMap((p) => p.balloons.map((b) => b.n)).sort((a, b) => a - b);
    const next = all.find((n) => n > state.curBalloon && !state.links[String(n)])
      || all.find((n) => !state.links[String(n)]);
    if (next) selectBalloon(next, true);
    else toast('All balloons linked!', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
});

$('btn-unlink').addEventListener('click', async () => {
  if (!state.curBalloon) return;
  const proj = await apiJson(`/api/project/link/${state.curBalloon}`, { method: 'DELETE' });
  applyProject(proj);
  state.picked.clear();
  state.pickedTo.clear();
  renderPickedChips();
  repaintAllFaces();
  toast(`Unlinked balloon #${state.curBalloon}`);
});

$('btn-define-datum').addEventListener('click', async () => {
  if (!state.picked.size) return toast('Pick 3D face(s) for the datum first', 'err');
  try {
    const letter = $('sel-datum-letter').value;
    const proj = await apiJson('/api/project/datum', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ letter, faces: [...state.picked] }),
    });
    applyProject(proj);
    toast(`Datum ${letter} set (${state.picked.size} faces)`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
});

function applyProject(proj) {
  state.links = proj.links || {};
  state.datums = proj.datums || {};
  state.validation = proj.validation || [];
  $('links-count').textContent = Object.keys(state.links).length;
  $('datums-count').textContent = Object.keys(state.datums).length;
  const errs = state.validation.filter((i) => i.level === 'error').length;
  const vb = $('val-badge');
  vb.textContent = errs || state.validation.length;
  vb.classList.toggle('hidden', state.validation.length === 0);
  vb.style.background = errs ? 'var(--red)' : 'var(--amber)';

  refreshDatumSelects();
  renderLinksList();
  renderDatumsList();
  renderValidationList();
  renderPdfOverlays();
  pmiView.refresh(proj.pmi).catch((e) => toast(e.message, 'err'));
  measureUi.refresh().then(showUnballooned);
}

// Characteristics without a balloon number, or that share one, get a callout on the model too.
let extraTimer = 0;
function showUnballooned() {
  clearTimeout(extraTimer);
  extraTimer = setTimeout(() => {
    const list = measureUi.resolved()?.characteristics || [];
    pmiView.setExtra(Object.fromEntries(list.filter((c) => calloutKey(list, c)[0] === 'c' && c.complete && c.faces.length)
      .map(({ dim, ...c }) => [c.id, c])), Object.fromEntries(list.filter((c) => c.dim).map((c) => [calloutKey(list, c), c.dim])))
      ?.catch((e) => toast(e.message, 'err'));
  }, 120);
}
function renderLinksList() {
  const q = ($('ed-links-filter').value || '').toLowerCase();
  const box = $('links-table');
  box.innerHTML = '';
  const keys = Object.keys(state.links).sort((a, b) => Number(a) - Number(b));
  if (!keys.length) {
    box.innerHTML = '<span class="muted-xs">No linked balloons yet</span>';
    return;
  }
  keys.forEach((k) => {
    const L = state.links[k];
    const txt = `${k} ${L.summary || ''} ${L.text_on_drawing || ''}`.toLowerCase();
    if (q && !txt.includes(q)) return;
    const card = document.createElement('div');
    card.className = 'list-card';
    card.innerHTML = `
      <div>
        <div class="list-card-title">#${esc(k)} · ${esc(L.summary || L.callout)}</div>
        <div class="list-card-sub">${(L.faces || []).length} face(s)${L.verdict ? ' · ' + esc(L.verdict) : ''}</div>
      </div>
      <span class="badge ${L.reviewed === false ? 'badge-amber' : 'badge-green'}">${L.reviewed === false ? 'Draft' : 'OK'}</span>
    `;
    card.addEventListener('click', () => {
      selectBalloon(Number(k), true);
    });
    box.appendChild(card);
  });
}
$('ed-links-filter').addEventListener('input', renderLinksList);

function renderDatumsList() {
  const box = $('datums-list');
  box.innerHTML = '';
  const letters = Object.keys(state.datums).sort();
  if (!letters.length) {
    box.innerHTML = '<span class="muted-xs">No datums defined</span>';
    return;
  }
  letters.forEach((letter) => {
    const d = state.datums[letter];
    const card = document.createElement('div');
    card.className = 'list-card';
    card.innerHTML = `
      <div>
        <div class="list-card-title">Datum ${letter}</div>
        <div class="list-card-sub">Faces: ${(d.faces || []).join(', ')}</div>
      </div>
      <button class="btn btn-xs btn-danger">✕</button>
    `;
    card.addEventListener('click', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      state.picked = new Set((d.faces || []).map(Number));
      repaintAllFaces();
      renderPickedChips();
      zoomToFaces([...state.picked]);
    });
    card.querySelector('button').addEventListener('click', async () => {
      const proj = await apiJson(`/api/project/datum/${letter}`, { method: 'DELETE' });
      applyProject(proj);
      toast(`Removed Datum ${letter}`);
    });
    box.appendChild(card);
  });
}

function renderValidationList() {
  const box = $('validate-list');
  box.innerHTML = '';
  if (!state.validation.length) {
    box.innerHTML = '<div class="list-card issue-info"><div class="list-card-title">✓ All PMI checks passed</div></div>';
    return;
  }
  state.validation.forEach((iss) => {
    const card = document.createElement('div');
    card.className = `list-card issue-${iss.level}`;
    card.innerHTML = `<div><div class="list-card-title">${iss.level.toUpperCase()}</div><div class="list-card-sub">${esc(iss.message)}</div></div>`;
    if (iss.balloon) {
      card.addEventListener('click', () => {
        selectBalloon(Number(iss.balloon), true);
      });
    }
    box.appendChild(card);
  });
}

$('btn-validate').addEventListener('click', async () => {
  const res = await apiJson('/api/project/validate');
  state.validation = res.issues;
  renderValidationList();
  switchTab('validate');
});
$('btn-rerun-validate').addEventListener('click', () => $('btn-validate').click());

// ------------------------------------------------------------------ New Project / Clear Workspace
const stagedFiles = { step: null, pdf: null, csv: null };

function clearModelView() {
  if (state.meshObj) {
    scene.remove(state.meshObj);
    state.meshObj.geometry.dispose();
    state.meshObj.material.dispose();
    state.meshObj = null;
  }
  if (state.edgeObj) {
    scene.remove(state.edgeObj);
    state.edgeObj.geometry.dispose();
    state.edgeObj.material.dispose();
    state.edgeObj = null;
  }
  state.model = null;
  state.fixture = new Set();
  $('btn-fixture').classList.add('hidden');
  state.faceIdsArr = null;
  state.faceVertexRanges = new Map();
  state.picked.clear();
  state.pickedTo.clear();
  state.hoverFace = 0;
  state.coaxFaces = [];
  state.coaxHighlight.clear();
  pmiView.refresh({});
  $('cad-empty').classList.remove('hidden');
  $('hud-hover').classList.add('hidden');
  $('hud-meta').classList.add('hidden');
  $('model-name-label').textContent = '';
}

function clearPdfView() {
  state.pdf = null;
  dropBox();
  closePick();
  reading += 1;
  hint('');
  $('balloon-bar').classList.add('hidden');
  state.pdfPage = 0;
  pdfUserMoved = false;
  pdfImg.removeAttribute('src');
  $('pdf-overlays').innerHTML = '';
  pdfStage.classList.add('hidden');
  $('pdf-empty').classList.remove('hidden');
  $('pdf-page-label').textContent = '—';
}

function resetClientWorkspace() {
  clearModelView();
  clearPdfView();
  state.curBalloon = null;
  $('cur-balloon-badge').textContent = 'None';
  $('inp-go-balloon').value = '';
  $('ed-drawing-text').value = '';
  $('ed-nominal').value = '';
  $('ed-tol').value = '';
  $('ed-gdt-val').value = '';
  $('coax-list').classList.add('hidden');
  $('btn-add-coax-match').classList.add('hidden');
  renderPickedChips();
}

function resetStagedNewModal() {
  stagedFiles.step = null;
  stagedFiles.pdf = null;
  stagedFiles.csv = null;
  $('inp-project-name').value = '';
  $('new-inp-step').value = '';
  $('new-inp-pdf').value = '';
  $('new-inp-csv').value = '';
  ['drop-step', 'drop-pdf', 'drop-csv'].forEach((id) => $(id).classList.remove('has-file', 'dragover'));
  $('new-step-status').textContent = 'Drag & drop .stp / .step or click to browse';
  $('new-pdf-status').textContent = 'Drag & drop .pdf or click to browse';
  $('new-csv-status').textContent = 'Drag & drop .csv prefill or click to browse';
}

function bindDropZone(zoneId, inputId, statusId, key, validExts) {
  const zone = $(zoneId);
  const input = $(inputId);
  const setFile = (f) => {
    if (!f) return;
    if (openedElsewhere(f)) return;
    const ok = validExts.some((ext) => f.name.toLowerCase().endsWith(ext));
    if (!ok) return toast(`Expected ${validExts.join(' / ')} file`, 'err');
    stagedFiles[key] = f;
    zone.classList.add('has-file');
    $(statusId).textContent = `${f.name} (${(f.size / 1e6).toFixed(2)} MB)`;
  };
  input.addEventListener('change', (e) => setFile(e.target.files[0]));
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    setFile(e.dataTransfer.files[0]);
  });
}

bindDropZone('drop-step', 'new-inp-step', 'new-step-status', 'step', ['.stp', '.step']);
bindDropZone('drop-pdf', 'new-inp-pdf', 'new-pdf-status', 'pdf', ['.pdf']);
bindDropZone('drop-csv', 'new-inp-csv', 'new-csv-status', 'csv', ['.csv']);

async function clearProject(projectName = '') {
  const res = await apiJson('/api/project/reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clear_model: true,
      clear_pdf: true,
      clear_links: true,
      project_name: projectName,
    }),
  });
  resetClientWorkspace();
  applyProject(res.project);
  setStatus(projectName ? `Project: ${projectName}` : 'Ready (empty)');
}

$('btn-new-project').addEventListener('click', () => {
  resetStagedNewModal();
  $('modal-new-project').classList.remove('hidden');
});
$('btn-close-new-modal').addEventListener('click', () => $('modal-new-project').classList.add('hidden'));
$('btn-cancel-new').addEventListener('click', () => $('modal-new-project').classList.add('hidden'));

$('btn-clear-workspace').addEventListener('click', async () => {
  if (!(await mayDiscard())) return;
  try {
    const name = $('inp-project-name').value.trim();
    $('modal-new-project').classList.add('hidden');
    await clearProject(name);
    toast(name ? `Cleared workspace for "${name}"` : 'Workspace cleared', 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
});

$('btn-create-project').addEventListener('click', async () => {
  if (!(await mayDiscard())) return;
  const name = $('inp-project-name').value.trim();
  const hasAny = stagedFiles.step || stagedFiles.pdf || stagedFiles.csv;
  $('modal-new-project').classList.add('hidden');
  try {
    await clearProject(name);
    let csvPath = null;
    if (stagedFiles.csv) {
      showProgress('Importing balloon table...', 15, stagedFiles.csv.name);
      const fd = new FormData();
      fd.append('file', stagedFiles.csv);
      const up = await apiJson('/api/csv/upload', { method: 'POST', body: fd });
      csvPath = up.path;
      hideProgress();
    }
    if (stagedFiles.pdf) {
      showProgress('Uploading PDF drawing...', 30, stagedFiles.pdf.name);
      const fd = new FormData();
      fd.append('file', stagedFiles.pdf);
      const up = await apiJson('/api/pdf/upload', { method: 'POST', body: fd });
      hideProgress();
      await loadPdf(up.path, csvPath);
    }
    if (stagedFiles.step) {
      showProgress('Uploading STEP model...', 55, stagedFiles.step.name);
      const fd = new FormData();
      fd.append('file', stagedFiles.step);
      const up = await apiJson('/api/model/upload', { method: 'POST', body: fd });
      hideProgress();
      await loadStep(up.path);
    }
    if (!hasAny) {
      toast('Started empty project — import CAD/PDF anytime', 'ok');
    } else if (name) {
      setStatus(`${name} · Ready`);
    }
  } catch (e) {
    hideProgress();
    toast(e.message, 'err');
  }
});

// ------------------------------------------------------------------ Open / Upload Modal
async function refreshWorkspaceModal() {
  const ws = await apiJson('/api/workspace');
  const stepBox = $('list-steps');
  stepBox.innerHTML = ws.steps.length ? '' : '<span class="muted-xs">No STEP files found</span>';
  ws.steps.forEach((s) => {
    const row = document.createElement('div');
    row.className = 'file-row';
    const cachedBadge = s.cached.length ? `<span class="badge badge-green">cached: ${s.cached.join(',')}</span>` : '';
    const linksBadge = s.has_links ? '<span class="badge badge-subtle">links</span>' : '';
    row.innerHTML = `<div><div class="file-name">${esc(s.name)}</div><div class="muted-xs">${s.size_mb} ${typeof s.size_mb === 'number' ? 'MB' : 'made-up demo part'} ${cachedBadge} ${linksBadge}</div></div><button class="btn btn-xs btn-primary">Load</button>`;
    row.addEventListener('click', () => loadStep(s.path));
    stepBox.appendChild(row);
  });

  const pdfBox = $('list-pdfs');
  pdfBox.innerHTML = ws.pdfs.length ? '' : '<span class="muted-xs">No PDF files found</span>';
  ws.pdfs.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'file-row';
    row.innerHTML = `<div><div class="file-name">${esc(p.name)}</div><div class="muted-xs">${p.size_mb} ${typeof p.size_mb === 'number' ? 'MB' : 'made-up demo drawing'}</div></div><button class="btn btn-xs">Open</button>`;
    row.addEventListener('click', () => loadPdf(p.path));
    pdfBox.appendChild(row);
  });
}

async function loadStep(path, quiet = false) {
  $('modal-files').classList.add('hidden');
  const quality = $('sel-quality').value;
  try {
    setStatus(`Loading ${path.split(/[\\/:]/).pop()}...`);
    await keepMeasure();
    const { job_id } = await apiJson('/api/model/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, quality }),
    });
    const info = await pollJob(job_id, 'Loading STEP Model');
    state.model = info;
    state.picked.clear();
    state.pickedTo.clear();
    state.coaxHighlight.clear();
    await loadMeshBinary();
    if (state.pdf && !(await apiJson('/api/workspace')).active_pdf) clearPdfView(); // the sample's drawing went away with the sample
    const proj = await apiJson('/api/project');
    measureUi.loadData?.(measureStore.read());
    applyProject(proj);
    renderPickedChips();
    await startUndo();
    setStatus(`${info.name} (${info.n_faces} faces${info.cached ? ', cached' : ''})`);
    if (!quiet) toast(`Loaded ${info.name} in ${info.cached ? 'cache' : `${info.timings?.total_s}s`}`, 'ok');
    if (info.unread_faces) toast(`${info.unread_faces} faces could not be read and are missing from the view`, 'err');
  } catch (e) {
    hideProgress();
    setStatus('Load failed');
    toast(e.message, 'err');
  }
}

async function loadPdf(path, csvPath = null, page = 0) {
  $('modal-files').classList.add('hidden');
  try {
    setStatus(`Loading PDF...`);
    const body = { path, scale: 1.5 };
    if (csvPath) body.csv_path = csvPath;
    const pdf = await apiJson('/api/pdf/load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    state.pdf = pdf;
    if (state.model && !(await apiJson('/api/workspace')).active_model) { // likewise the sample's model
      clearModelView();
      applyProject(await apiJson('/api/project'));
    }
    await showPdfPage(page);
    if (undoLog.uid === state.model?.uid) undoLog.now = await workCopy(); else await startUndo(); // steps before this drawing stay
    setStatus(`${pdf.pdf_name} (${pdf.total_balloons} balloons, ${pdf.circled_balloons} circled)`);
    toast(`Loaded PDF: ${pdf.page_count} page(s), ${pdf.total_balloons} balloons`, 'ok');
  } catch (e) {
    toast(e.message, 'err');
  }
}

$('btn-open-modal').addEventListener('click', () => {
  $('modal-files').classList.remove('hidden');
  refreshWorkspaceModal().catch((e) => toast(e.message, 'err'));
});
document.querySelectorAll('[data-open-modal]').forEach((b) =>
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    $('btn-open-modal').click();
  })
);
$('btn-close-modal').addEventListener('click', () => $('modal-files').classList.add('hidden'));

// A project or links file chosen in a CAD or drawing box is still opened the right way.
const isProjectFile = (f) => /\.cadpmi$/i.test(f.name) || /\.links\.json$/i.test(f.name);
function openedElsewhere(f) {
  if (!isProjectFile(f)) return false;
  $('modal-files').classList.add('hidden');
  $('modal-new-project').classList.add('hidden');
  openProject(f);
  return true;
}
$('inp-upload-step').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (openedElsewhere(f)) return;
  const how = await sameOrOther(f);
  if (how === 'cancel') return;
  if (how === 'compare') { compareUi.open(f); return; }
  const fd = new FormData();
  fd.append('file', f);
  try {
    showProgress('Uploading STEP...', 40, f.name);
    const up = await apiJson('/api/model/upload', { method: 'POST', body: fd });
    hideProgress();
    await loadStep(up.path);
  } catch (err) {
    hideProgress();
    toast(err.message, 'err');
  }
});

$('inp-upload-pdf').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (openedElsewhere(f)) return;
  const fd = new FormData();
  fd.append('file', f);
  try {
    showProgress('Uploading PDF...', 50, f.name);
    const up = await apiJson('/api/pdf/upload', { method: 'POST', body: fd });
    hideProgress();
    await loadPdf(up.path);
  } catch (err) {
    hideProgress();
    toast(err.message, 'err');
  }
});

$('sel-quality').addEventListener('change', () => {
  if (state.model) loadStep(state.model.path);
});

// Exports
$('btn-export-csv').addEventListener('click', () => {
  downloadCsv();
});

$('btn-export-ap242').addEventListener('click', () => {
  if (!state.model) return toast('Load a STEP model first', 'err');
  const r = measureUi.resolved();
  $('export-counts').textContent = r ? `Now ${r.features.length} feature(s) and ${r.paths.length} path(s).` : '';
  $('modal-export').classList.remove('hidden');
  $('btn-export-go').focus();
});
$('btn-export-cancel').addEventListener('click', () => $('modal-export').classList.add('hidden'));
$('modal-export').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('modal-export').classList.add('hidden'); });
$('form-export').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('modal-export').classList.add('hidden');
  try {
    await measureUi.settled?.();
    const pmi = pmiView.exportData();
    const resolved = measureUi.resolved();
    // Points, lines, circles and sections only touch their faces, so they do not name them.
    pmi.names = (resolved?.features || []).filter((f) => !f.constructed && !['point', 'line', 'circle', 'curve', 'section'].includes(f.type)).map(({ name, faces }) => ({ name, faces }));
    pmi.charNames = Object.fromEntries((resolved?.characteristics || []).map((c, _, list) => [calloutKey(list, c), c.name]));
    const all = new FormData($('form-export')).get('export-kind') === 'all' && resolved;
    if (all) pmi.geometry = { features: all.features, paths: all.paths };
    const { job_id } = await apiJson('/api/project/export/ap242', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ only_reviewed: false, pmi }),
    });
    const res = await pollJob(job_id, 'Exporting AP242 STEP');
    toast(`Exported ${res.size_dimensions} dims, ${res.datums} datums, ${res.gdt_frames} GD&T, ${res.callouts} visible callouts, ${res.views} views${all ? `, ${res.features} features, ${res.paths} paths` : ''} (${res.size_mb} MB)`, 'ok');
    res.notes.forEach((n) => toast(n, 'err'));
    downloadStep();
  } catch (e) {
    hideProgress();
    toast(e.message, 'err');
  }
});

// ------------------------------------------------------------------ Measuring paths
const measureUi = initMeasureUi({
  state, scene, camera, renderer, apiJson, toast, zoomToFaces, repaintAllFaces, applyProject, switchTab, quality: () => $('sel-quality').value,
  onChange: () => { measureStore.changed(); showUnballooned(); showSystem(); if (state.pdf) showBalloonBar(); },
  showOnDrawing: (n) => selectBalloon(n, true, false),
  onQuiet: (on) => pmiView.setQuiet(on),
  onSelectChars: (keys, other, balloons) => {
    pmiView.select(...keys);
    const n = balloons.length === 1 ? balloons[0] : null;
    const known = n === fromBalloon;
    fromBalloon = null;
    if (n && other && !known) showBalloon(n).catch((e) => toast(e.message, 'err'));
  },
  showCallout: (c) => { pmiView.showView('all'); pmiView.select(calloutKey(characteristics(), c)); },
});

// ------------------------------------------------------------------ Compare with another version of the CAD
const compareUi = createCompareUi({
  versions: cadVersions, before: keepMeasure, toast,
  use: async (path, done) => { // opens the other version, with the work that was taken along
    const uid = state.model?.uid;
    await loadStep(path, Boolean(done));
    if (!done || state.model?.uid === uid) return;
    const say = [done.stay && `${done.stay} feature${done.stay === 1 ? '' : 's'} taken along`, done.lost && `${done.lost} not found and marked in the list`, done.check && `${done.check} characteristic${done.check === 1 ? '' : 's'} to check`].filter(Boolean).join(', ');
    toast(`Updated to ${done.name}${say ? `: ${say}` : ''}`, done.lost || done.check ? 'info' : 'ok');
  },
});
$('btn-compare').addEventListener('click', () => { if (!activeJobId) compareUi.open(); });
async function sameOrOther(file) { // asked when a CAD file is opened while there is work on another one
  await keepMeasure();
  if (!state.model || !cadVersions.hasWork()) return 'other';
  $('modal-files').classList.add('hidden');
  $('newcad-old').textContent = state.model.name;
  $('newcad-new').textContent = file.name;
  return new Promise((resolve) => {
    const box = $('modal-newcad');
    const answer = (kind) => { box.classList.add('hidden'); document.removeEventListener('keydown', onKey); resolve(kind); };
    const onKey = (e) => { if (e.key === 'Escape') answer('cancel'); };
    document.addEventListener('keydown', onKey);
    for (const kind of ['compare', 'other', 'cancel']) $(`btn-newcad-${kind}`).onclick = () => answer(kind);
    box.classList.remove('hidden');
    $('btn-newcad-compare').focus();
  });
}

// The axes in the corner follow the coordinate system in use.
function showSystem() { axes.set(measureUi.resolved?.()?.systems?.find((s) => s.active && s.frame) || null); }

// ------------------------------------------------------------------ Save and load a project file
// Hands the features, paths and characteristics to the open model, so that they are saved or kept with it.
async function keepMeasure() {
  await measureUi.settled?.();
  measureStore.write(measureUi.saveData?.() || null);
}
// ------------------------------------------------------------------ Undo and redo
// Keeps copies of all work on the open model: links, datums, callouts, features, paths and characteristics.
const undoLog = { uid: null, past: [], now: null, future: [], timer: 0, busy: false };
async function workCopy() {
  await measureUi.settled?.();
  const { links, datums, pmi, marks, drawing } = await apiJson('/api/project');
  const measure = measureUi.saveData?.() || null;
  if (!measure && state.model) return null; // the model is still opening
  for (const L of Object.values(links)) delete L.summary;
  return JSON.stringify({ links, datums, pmi, marks, drawing, measure });
}
function showUndo() {
  $('btn-undo').disabled = !undoLog.past.length;
  $('btn-redo').disabled = !undoLog.future.length;
}
async function useCopy({ measure, ...rest }) {
  const proj = await apiJson('/api/project/restore', { method: 'POST', body: JSON.stringify(rest) });
  if (proj.pdf) state.pdf = proj.pdf;
  if (state.model) measureUi.loadData(measure);
  applyProject(proj);
  await measureUi.refresh();
  showUnballooned();
  showSystem();
}
async function startUndo() { // after a model is opened
  Object.assign(undoLog, { uid: state.model?.uid, past: [], now: null, future: [] });
  showUndo();
  await measureUi.refresh();
  const uid = undoLog.uid;
  const copy = await workCopy();
  if (undoLog.uid === uid) undoLog.now ??= copy;
}
async function noteEdit() {
  clearTimeout(undoLog.timer);
  undoLog.timer = 0;
  if (undoLog.busy || undoLog.uid !== state.model?.uid) return;
  const copy = await workCopy();
  if (undoLog.busy || !copy || copy === undoLog.now || undoLog.uid !== state.model?.uid) return;
  if (undoLog.now) undoLog.past.push(undoLog.now);
  undoLog.now = copy;
  undoLog.future = [];
  let size = 0; // at most 100 steps and about 100 MB
  const from = undoLog.past.findLastIndex((c) => (size += c.length) > 5e7);
  undoLog.past.splice(0, Math.max(from + 1, undoLog.past.length - 100));
  showUndo();
}
work.onEdit = () => { clearTimeout(undoLog.timer); undoLog.timer = setTimeout(noteEdit, 150); };
async function stepUndo(from, to) {
  if (undoLog.busy) return;
  if (undoLog.timer) await noteEdit(); // the last edit is not in the list yet
  if (!undoLog[from].length || undoLog.uid !== state.model?.uid) return;
  undoLog.busy = true;
  try {
    const copy = undoLog[from].pop();
    undoLog[to].push(undoLog.now);
    await useCopy(JSON.parse(copy));
    clearTimeout(undoLog.timer);
    undoLog.timer = 0;
    undoLog.now = (await workCopy()) || copy;
  } catch (e) { toast(e.message, 'err'); }
  undoLog.busy = false;
  showUndo();
}
const undo = () => stepUndo('past', 'future');
const redo = () => stepUndo('future', 'past');
$('btn-undo').addEventListener('click', undo);
$('btn-redo').addEventListener('click', redo);
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || !['z', 'y'].includes(e.key.toLowerCase())) return;
  if (e.target.matches?.('textarea, input:not([type=checkbox]):not([type=radio]):not([type=file])')) return; // undo typing instead
  if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
  e.preventDefault();
  if (e.key.toLowerCase() === 'y' || e.shiftKey) redo(); else undo();
});

work.onChange = (unsaved) => $('unsaved-dot').classList.toggle('hidden', !unsaved);

async function saveProject() {
  if (activeJobId) return false;
  try {
    await keepMeasure();
    const { job_id } = await apiJson('/api/project/save', { method: 'POST', body: JSON.stringify({ page: state.pdfPage }) });
    const res = await pollJob(job_id, 'Saving Project');
    downloadProject();
    toast(`Saved ${res.name} (${res.size_mb} MB) to your downloads`, 'ok');
    return true;
  } catch (e) {
    hideProgress();
    toast(e.message, 'err');
    return false;
  }
}

function mayDiscard() { // asks when there is unsaved work; true means go on
  if (!work.unsaved) return Promise.resolve(true);
  return new Promise((resolve) => {
    const box = $('modal-unsaved');
    const answer = async (kind) => {
      box.classList.add('hidden');
      document.removeEventListener('keydown', onKey);
      resolve(kind === 'save' ? await saveProject() : kind === 'drop');
    };
    const onKey = (e) => { if (e.key === 'Escape') answer('cancel'); };
    document.addEventListener('keydown', onKey);
    for (const kind of ['save', 'drop', 'cancel']) $(`btn-unsaved-${kind}`).onclick = () => answer(kind);
    box.classList.remove('hidden');
    $('btn-unsaved-save').focus();
  });
}

async function openProject(file) {
  if (/\.links\.json$/i.test(file.name)) { openLinksDialog(file); return; }
  if (/\.json$/i.test(file.name) && measureUi.loadFile) { await measureUi.loadFile(file); return; }
  if (!(await mayDiscard())) return;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const { job_id } = await apiJson('/api/project/open', { method: 'POST', body: fd });
    await pollJob(job_id, 'Loading Project');
    await clearProject(); // only now, so a damaged file leaves the open work alone
    const p = await apiJson('/api/project/use', { method: 'POST' });
    if (p.quality) $('sel-quality').value = p.quality;
    if (p.pdf) await loadPdf(p.pdf, null, p.page);
    if (p.step) await loadStep(p.step);
    if ((!p.step || state.model) && (!p.pdf || state.pdf)) setStatus(`${file.name} · Ready`);
  } catch (e) {
    hideProgress();
    toast(e.message, 'err');
  }
}

// ------------------------------------------------------------------ Links from the laptop app
function openLinksDialog(file = null) {
  if (!state.model) return toast('Open the CAD model first, then load its links', 'err');
  $('modal-files').classList.add('hidden');
  $('form-links').reset();
  $('links-report').classList.add('hidden');
  if (file) { const t = new DataTransfer(); t.items.add(file); $('inp-links-json').files = t.files; }
  $('modal-links').classList.remove('hidden');
}
function linksReport(lines) {
  $('links-report').replaceChildren(...lines.map((t) => Object.assign(document.createElement('div'), { textContent: t })));
  $('links-report').classList.remove('hidden');
}
$('btn-open-links').addEventListener('click', () => openLinksDialog());
$('btn-links-cancel').addEventListener('click', () => $('modal-links').classList.add('hidden'));
$('modal-links').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('modal-links').classList.add('hidden'); });
$('form-links').addEventListener('submit', async (e) => {
  e.preventDefault();
  const [links, view] = [$('inp-links-json').files[0], $('inp-links-view').files[0]];
  if (!links || !view) return linksReport(['Choose both files first.']);
  if (!(await mayDiscard())) return;
  try {
    await measureUi.settled?.();
    const fd = new FormData();
    fd.append('links', links);
    fd.append('view', view);
    const res = await apiJson('/api/project/import-links', { method: 'POST', body: fd });
    measureUi.loadData?.(null);
    applyProject(res.project);
    await measureUi.refresh();
    const done = `Loaded ${Object.keys(res.project.links).length} balloon links and ${Object.keys(res.project.datums).length} datums. ${res.faces} of ${res.wanted} linked faces were found.`;
    if (res.problems.length) linksReport([done, 'Check these and pick the missing faces again:', ...res.problems]);
    else { $('modal-links').classList.add('hidden'); toast(done, 'ok'); }
  } catch (err) {
    linksReport([err.message]);
  }
});

$('btn-open-example').addEventListener('click', async () => {
  $('modal-files').classList.add('hidden');
  if (!(await mayDiscard())) return;
  try {
    await clearProject();
    await loadPdf(samplePaths.pdf);
    await loadStep(samplePaths.example);
  } catch (e) { toast(e.message, 'err'); }
});
$('btn-open-project').addEventListener('click', () => { $('modal-files').classList.add('hidden'); $('inp-load-project').click(); });
$('btn-save-project').addEventListener('click', saveProject);
$('inp-load-project').addEventListener('change', (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openProject(f);
});
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 's') return;
  e.preventDefault();
  document.activeElement?.blur(); // takes over a value that is still being typed
  if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
  saveProject();
});
window.addEventListener('beforeunload', (e) => { if (work.unsaved) { e.preventDefault(); e.returnValue = ''; } });

// ------------------------------------------------------------------ Boot
async function boot() {
  const gdtMeta = await apiJson('/api/meta/gdt');
  state.gdtKinds = gdtMeta.kinds;
  $('sel-gdt-kind').innerHTML = gdtMeta.kinds
    .map((k) => `<option value="${k.id}">${k.symbol} ${k.label}</option>`)
    .join('');
  updateCalloutVisibility();

  const ws = await apiJson('/api/workspace');
  if (ws.active_model) {
    state.model = ws.active_model;
    await loadMeshBinary();
  }
  if (ws.active_pdf) {
    state.pdf = ws.active_pdf;
    await showPdfPage(0);
  }
  const proj = await apiJson('/api/project');
  applyProject(proj);
  const done = new URLSearchParams(location.search).has('example');
  await loadPdf(done ? samplePaths.pdf : samplePaths.plain);
  await loadStep(done ? samplePaths.example : samplePaths.step); // the sample opens empty, with a drawing without balloons
}

boot().catch((e) => toast(`Init error: ${e.message}`, 'err'));
