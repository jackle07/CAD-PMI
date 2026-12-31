// CAD jobs, off the page's own thread. STEP files are cut into small pieces that several part workers read at
// the same time. Files that can't be cut (assemblies) go through one engine as a whole.
import initOpenCascade from '../vendor/opencascade/opencascade.full.js';
import { CadEngine, errorText } from './cad-engine.js';
import { NotSplittable, StepSplitter, mergeMeshes } from './step-split.js';
import { exportPmi } from './step-export.js';

const MAX_BYTES = 1.5e9; // browsers can't hold much more in one block
const PIECE_LIMIT_MS = 90000; // a piece that takes longer is cut smaller, and a single face is left out
const HEAP_LIMIT = 700e6;

let engine = null; // whole-file engine, only for files that can't be cut
let openKey = null;
let wasm = null;

const wasmUrl = new URL('../vendor/opencascade/opencascade.full.wasm', import.meta.url).href;
function compiled() {
  wasm ||= WebAssembly.compileStreaming(fetch(wasmUrl))
    .catch(async () => WebAssembly.compile(await (await fetch(wasmUrl)).arrayBuffer()))
    .catch((e) => { wasm = null; throw e; });
  return wasm;
}

async function wholeEngine(key, bytes, report) {
  if (!engine) {
    const oc = await initOpenCascade({ locateFile: () => wasmUrl, print: () => {}, printErr: () => {} });
    engine = new CadEngine(oc);
  }
  if (openKey !== key) {
    openKey = null;
    engine.read(bytes, report);
    openKey = key;
  }
  return engine;
}

const clock = (s) => (s < 90 ? `${Math.max(5, Math.ceil(s / 5) * 5)} s` : `${Math.ceil(s / 60)} min`);

async function loadPieces(splitter, quality, report) {
  report(4, 'Starting the CAD engine (the first time downloads about 14 MB)...');
  const module = await compiled();
  const queue = splitter.pieces();
  const redo = [];
  const done = [];
  const left = []; // STEP faces that could not be read
  let [facesDone, running] = [0, 0];
  const t0 = performance.now();
  const total = splitter.total;
  const tell = () => {
    const s = (performance.now() - t0) / 1000;
    const eta = facesDone > total * 0.04 && s > 3 ? `, about ${clock((s / facesDone) * (total - facesDone))} left` : '';
    report(5 + (90 * facesDone) / total, `Reading faces: ${facesDone.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}${eta}`);
  };
  tell();
  const size = splitter.bytes.length;
  const memory = navigator.deviceMemory || 8;
  const cores = navigator.hardwareConcurrency || 4;
  const n = Math.max(1, Math.min(Math.ceil(size / 1.5e6), cores - 1, memory >= 8 ? 3 : 2));

  await new Promise((resolve, reject) => {
    const workers = new Set();
    const finish = (err) => { workers.forEach((w) => w.terminate()); if (err) reject(err); else resolve(); };
    const next = () => redo.pop() || queue.next().value;
    const start = () => {
      const w = new Worker(new URL('./part-worker.js', import.meta.url), { type: 'module' });
      let job = null;
      let timer = 0;
      let ready = false;
      workers.add(w);
      const give = () => {
        job = next();
        if (!job) { if (!running) finish(); return; }
        running++;
        timer = setTimeout(() => settle(null, true), PIECE_LIMIT_MS);
        w.postMessage({ bytes: job.bytes, count: job.faces.length, quality }, [job.bytes.buffer]);
        job.bytes = null;
      };
      const settle = (r, broken) => {
        clearTimeout(timer);
        const p = job;
        job = null;
        running--;
        if (r) {
          const ids = p.faces.flatMap((f, k) => Array(r.perFace[k]).fill(f));
          done.push({ ...p, buf: r.buf, meta: r.meta, ids });
          facesDone += p.faces.length;
        } else if (p.faces.length > 1) {
          const mid = p.from + (p.faces.length >> 1);
          redo.push(splitter.cut(p.sh, p.from, mid), splitter.cut(p.sh, mid, p.to));
        } else { left.push(p.faces[0]); facesDone++; }
        tell();
        if (broken || (r && r.heap > HEAP_LIMIT)) { w.terminate(); workers.delete(w); start(); } else give();
        if (redo.length) idle.splice(0).forEach((wake) => wake());
      };
      w.onmessage = ({ data }) => {
        if (data.ready) { ready = true; give(); } else if (!ready) finish(new Error(data.error));
        else settle(data.buf ? data : null, Boolean(data.error));
        if (ready && !job && workers.has(w)) idle.push(give);
      };
      w.onerror = (e) => { e.preventDefault(); if (ready && job) settle(null, true); else if (!ready) finish(new Error('The CAD engine could not start in this browser')); };
      w.postMessage({ module });
    };
    const idle = [];
    for (let i = 0; i < n; i++) start();
  });

  if (!done.length) throw new Error('This STEP file has no usable geometry');
  report(96, 'Putting the model together...');
  const order = new Map(splitter.shells.map((s, i) => [s, i]));
  done.sort((a, b) => order.get(a.sh) - order.get(b.sh) || a.from - b.from);
  const faceIds = Uint32Array.from(done.flatMap((p) => p.ids));
  const { buf, meta } = mergeMeshes(done, quality, ((performance.now() - t0) / 1000).toFixed(1));
  meta.unread_faces = left.length;
  meta.shells = []; // [first face, shell number]
  let first = 1;
  for (const p of done) { const n = order.get(p.sh); if (meta.shells.at(-1)?.[1] !== n) meta.shells.push([first, n]); first += p.meta.n_faces; }
  return { buf, meta, faceIds };
}

self.onmessage = async ({ data }) => {
  const { id, cmd, key, file, quality, links, datums, faceIds, pmi } = data;
  const report = (pct, message) => self.postMessage({ id, pct, message });
  try {
    if (file.size > MAX_BYTES) throw new Error(`This file is ${(file.size / 1e9).toFixed(1)} GB. The web version can open STEP files up to 1.5 GB; use the laptop app for this one.`);
    report(1, `Opening the file (${(file.size / 1e6).toFixed(file.size < 1e7 ? 1 : 0)} MB)...`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!/^\s*ISO-10303-21/.test(new TextDecoder('latin1').decode(bytes.subarray(0, 200)))) throw new Error('This is not a STEP file');
    report(2, 'Finding the faces in the file...');
    let splitter = null;
    try { splitter = new StepSplitter(bytes); } catch (e) { if (!(e instanceof NotSplittable)) throw e; }
    if (splitter) {
      const result = cmd === 'load' ? await loadPieces(splitter, quality, report) : exportPmi(splitter, { links, datums, faceIds, pmi }, report);
      self.postMessage({ id, result }, result.buf ? [result.buf] : []);
      return;
    }
    const mb = file.size / 1e6;
    const eng = await wholeEngine(key, bytes, (pct, m) => report(pct, pct === 10 && mb > 5
      ? `Reading an assembly in one step. The bar stays here for up to ${clock(mb * 2.5)}${mb > 80 ? ', and the browser may run out of memory' : ''}...` : m));
    if (cmd === 'load') {
      const { buf, meta } = eng.mesh(quality, report);
      try { meta.shells = eng.shells(); } catch { /* bodies are then found from the 3D view */ }
      self.postMessage({ id, result: { buf, meta } }, [buf]);
    } else {
      const { text, notes, counts } = eng.exportAp242(links, datums, report);
      if (pmi?.callouts?.length) notes.push('This file is an assembly, so its callouts and views are not visible in the export yet');
      if (pmi?.geometry) notes.push('This file is an assembly, so its features and measuring paths are not in the export yet');
      self.postMessage({ id, result: { blob: new Blob([text], { type: 'application/step' }), notes, counts } });
    }
  } catch (e) {
    self.postMessage({ id, error: errorText(e) });
  }
};
