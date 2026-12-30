// Answers the app's /api/... calls inside the browser, so the site needs no server.
// Opened files stay in this tab's memory. Links and datums are kept in this browser's local storage.
import { GDT_KINDS, calloutText, coaxialFaces, formatLinksCsv, guessGdt, parseCsv, validateLinks, verdict } from './project-core.js';
import { PdfDrawing } from './pdf-engine.js';

const SAMPLE = 'sample-bracket';
const SAMPLE_PROJECT = {
  links: {
    4: { balloon: 4, callout: 'size', dim_type: 'diameter', nominal: '9', tolerance: '+0.2/-0', text_on_drawing: '4x mounting holes Ø9 +0.2/-0', faces: [7, 8, 9, 11], faces2: [], reviewed: true, verdict: 'nominal (9.00–9.20) matches 4/4 round faces' },
    9: { balloon: 9, callout: 'gdt', dim_type: 'diameter', nominal: '', tolerance: '0.1', text_on_drawing: 'Base face flatness 0.1', faces: [5], faces2: [], reviewed: true, verdict: '', gdt: { kind: 'flatness', value: '0.1', dia: false, mod: null, refs: [] } },
  },
  datums: { A: { faces: [5] }, B: { faces: [15] } },
};
const dataUrl = (f) => new URL(`../data/${f}`, import.meta.url).href;
const grab = async (f) => {
  const r = await realFetch(dataUrl(f));
  if (!r.ok) throw new Error(`Could not download ${f}`);
  return r;
};
const realFetch = window.fetch.bind(window);

const S = {
  steps: new Map(), pdfs: new Map(), csvs: new Map(), jobs: new Map(), meshes: new Map(),
  model: null, pdf: null, key: null, links: {}, datums: {}, pmi: {}, prefill: {}, lastExport: null,
};
S.steps.set(`${SAMPLE}.stp`, { name: `${SAMPLE}.stp`, sample: true, size: 0 });
S.pdfs.set(`${SAMPLE}.pdf`, { name: `${SAMPLE}.pdf`, sample: true, size: 0 });

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new ApiError(status, msg); };

// ---------------------------------------------------------------- CAD worker
let worker = null;
let nextId = 1;
const calls = new Map();
function stopWorker(reason) {
  if (worker) worker.terminate();
  worker = null;
  calls.forEach((c) => c.reject(new Error(reason)));
  calls.clear();
}
function engine(msg, onProgress) {
  if (!worker) {
    worker = new Worker(new URL('./engine-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      const c = calls.get(data.id);
      if (!c) return;
      if ('pct' in data) { c.onProgress(data.pct, data.message); return; }
      calls.delete(data.id);
      if (data.error) {
        c.reject(new Error(data.error));
        stopWorker('The CAD engine was restarted'); // a failed engine may hold a lot of memory
      } else c.resolve(data.result);
    };
    worker.onerror = (e) => { e.preventDefault(); stopWorker('The CAD engine stopped. The model may be too large for the browser.'); };
  }
  return new Promise((resolve, reject) => {
    const id = nextId++;
    calls.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, ...msg });
  });
}

// ---------------------------------------------------------------- jobs, as the app polls them
function startJob(run) {
  const id = String(nextId++);
  const job = { id, status: 'running', pct: 0, message: 'Starting...', result: null, error: null };
  const t0 = Date.now();
  S.jobs.set(id, job);
  const tick = (pct, message) => { if (job.status === 'running') Object.assign(job, { pct, message, elapsed_s: (Date.now() - t0) / 1000 }); };
  run(tick).then(
    (result) => { if (job.status === 'running') Object.assign(job, { status: 'done', pct: 100, message: 'Done', result }); },
    (e) => { if (job.status === 'running') Object.assign(job, { status: 'error', error: e.message }); },
  );
  return { job_id: id };
}

// ---------------------------------------------------------------- saved links
const storeKey = (key) => `cad-pmi-links:${key}`;
function readSaved(entry) {
  try {
    const raw = localStorage.getItem(storeKey(entry.key));
    if (raw) { const p = JSON.parse(raw); return { links: p.links || {}, datums: p.datums || {}, pmi: p.pmi || {} }; }
  } catch { /* unreadable storage: start clean */ }
  return entry.sample ? { ...structuredClone(SAMPLE_PROJECT), pmi: {} } : { links: {}, datums: {}, pmi: {} };
}
function save() {
  S.lastExport = null;
  if (!S.key) return;
  try {
    localStorage.setItem(storeKey(S.key), JSON.stringify({ links: S.links, datums: S.datums, pmi: S.pmi }));
  } catch { fail(507, 'This browser could not save your links. Export a CSV before you close the page.'); }
}
const faceMap = () => (S.model ? S.model.meta.faces : null);
function project() {
  const links = {};
  for (const [n, L] of Object.entries(S.links)) links[n] = { ...L, summary: calloutText(L) };
  return { links, datums: S.datums, pmi: S.pmi, prefill_count: Object.keys(S.prefill).length,
    validation: validateLinks(S.links, S.datums, faceMap()), last_export: null };
}

// ---------------------------------------------------------------- models and drawings
function modelSummary() {
  if (!S.model) return null;
  const { faces, ...meta } = S.model.meta;
  return { ...meta, name: S.model.name, path: S.model.name, cached: S.model.cached };
}
async function stepFile(entry) {
  if (!entry.file) entry.file = await (await grab(entry.name)).blob();
  return entry.file;
}
async function loadModel({ path, quality }, tick) {
  const entry = S.steps.get(path) || fail(404, `File not found: ${path}`);
  entry.key ||= entry.sample ? `sample:${entry.name}` : `${entry.name}:${entry.size}`;
  const meshKey = `${entry.key}:${quality}`;
  let mesh = S.meshes.get(meshKey);
  let cached = Boolean(mesh);
  if (!mesh && entry.sample && quality === 'medium') {
    const [bin, meta] = await Promise.all([grab(`${SAMPLE}.mesh.bin`), grab(`${SAMPLE}.meta.json`)]);
    mesh = { buf: await bin.arrayBuffer(), meta: await meta.json() };
    cached = true;
  }
  if (!mesh) {
    mesh = await engine({ cmd: 'load', key: entry.key, file: await stepFile(entry), quality }, tick);
  }
  S.meshes.clear(); // keep one mesh, to limit memory
  S.meshes.set(meshKey, mesh);
  return { entry, mesh, cached };
}
function useModel({ entry, mesh, cached }) {
  S.model = { name: entry.name, entry, meta: mesh.meta, buf: mesh.buf, faceIds: mesh.faceIds, cached };
  S.key = entry.key;
  Object.assign(S, readSaved(entry), { lastExport: null });
  return modelSummary();
}
async function loadPdf({ path, csv_path: csvPath, scale }) {
  const entry = S.pdfs.get(path) || fail(404, `File not found: ${path}`);
  const bytes = entry.sample ? await (await grab(entry.name)).arrayBuffer() : await entry.file.arrayBuffer();
  let pdf;
  try { pdf = await PdfDrawing.open(entry.name, new Uint8Array(bytes), scale || 1.5); } catch (e) {
    fail(400, e?.name === 'PasswordException' ? 'This PDF is password protected' : `Could not open this PDF: ${e.message}`);
  }
  if (S.pdf) S.pdf.close();
  S.pdf = pdf;
  if (csvPath) S.prefill = S.csvs.get(csvPath) || {};
  else S.prefill = entry.sample ? parseCsv(await (await grab(`${SAMPLE}.csv`)).text()) : {};
  return pdf.summary();
}
function keepUpload(body, kind) {
  const file = body.get('file');
  const [store, exts] = { model: [S.steps, ['.stp', '.step']], pdf: [S.pdfs, ['.pdf']], csv: [S.csvs, ['.csv']] }[kind];
  if (!file || !exts.some((x) => file.name.toLowerCase().endsWith(x))) fail(400, `Only ${exts.join(' / ')} files are accepted.`);
  return { file, store };
}
async function exportStep(pmi, tick) {
  const { entry } = S.model;
  const base = entry.name.replace(/\.[^.]+$/, '').replace(/(_PMI)+$/, '');
  const res = await engine({ cmd: 'export', key: entry.key, file: await stepFile(entry), links: S.links, datums: S.datums, faceIds: S.model.faceIds, pmi }, tick);
  S.lastExport = { name: `${base}_PMI.stp`, blob: res.blob };
  return { size_dimensions: res.counts.dims, datums: res.counts.datums, gdt_frames: res.counts.gdt, callouts: res.counts.callouts || 0, views: res.counts.views || 0,
    size_mb: (res.blob.size / 1e6).toFixed(2), notes: res.notes };
}
const ids = (a) => [...new Set((a || []).map(Number))].sort((x, y) => x - y);
const listing = (m) => [...m.values()].map((e) => ({ name: e.name, path: e.name, size_mb: e.sample ? 'Sample ·' : +(e.size / 1e6).toFixed(2), cached: [], has_links: false }));

const routes = [
  ['GET', /^\/api\/meta\/gdt$/, () => ({ kinds: GDT_KINDS.map(([id, label, symbol, datums]) => ({ id, label, symbol, datums })) })],
  ['GET', /^\/api\/workspace$/, () => ({ steps: listing(S.steps), pdfs: listing(S.pdfs), csvs: [], active_model: modelSummary(), active_pdf: S.pdf ? S.pdf.summary() : null })],
  ['POST', /^\/api\/model\/load$/, (_, b) => startJob(async (tick) => useModel(await loadModel(b, tick)))],
  ['POST', /^\/api\/jobs\/(\w+)\/cancel$/, ([id]) => {
    const j = S.jobs.get(id) || fail(404, 'Job not found');
    if (j.status === 'running') { Object.assign(j, { status: 'error', error: 'Cancelled' }); stopWorker('Cancelled'); }
    return { ok: true };
  }],
  ['GET', /^\/api\/jobs\/(\w+)$/, ([id]) => S.jobs.get(id) || fail(404, 'Job not found')],
  ['GET', /^\/api\/model\/face\/(\d+)$/, ([f]) => ({ face_id: Number(f), ...(faceMap()?.[f] || { type: 'unknown', description: `face #${f}` }) })],
  ['POST', /^\/api\/model\/faces$/, (_, b) => ({ faces: Object.fromEntries(b.ids.filter((i) => faceMap()?.[i]).map((i) => [i, faceMap()[i]])) })],
  ['POST', /^\/api\/model\/coaxial$/, (_, b) => {
    const faces = S.model ? coaxialFaces(faceMap(), b.seed_face_id, b.nominal, b.is_radius) : fail(404, 'No STEP model loaded');
    return { seed_face_id: b.seed_face_id, count: faces.length, faces };
  }],
  ['POST', /^\/api\/(model|pdf|csv)\/upload$/, async ([kind], b) => {
    const { file, store } = keepUpload(b, kind);
    store.set(file.name, kind === 'csv' ? parseCsv(await file.text()) : { name: file.name, file, size: file.size });
    if (kind === 'csv') S.prefill = store.get(file.name);
    return { name: file.name, path: file.name };
  }],
  ['POST', /^\/api\/pdf\/load$/, (_, b) => loadPdf(b)],
  ['GET', /^\/api\/pdf\/prefill\/(\d+)$/, ([n]) => (S.prefill[n] ? { found: true, row: S.prefill[n], gdt_guess: guessGdt(S.prefill[n]) } : { found: false })],
  ['POST', /^\/api\/project\/reset$/, () => {
    if (S.pdf) S.pdf.close();
    Object.assign(S, { model: null, pdf: null, key: null, links: {}, datums: {}, pmi: {}, prefill: {}, lastExport: null });
    return { ok: true, project: project() };
  }],
  ['GET', /^\/api\/project$/, project],
  ['GET', /^\/api\/project\/validate$/, () => ({ issues: validateLinks(S.links, S.datums, faceMap()) })],
  ['POST', /^\/api\/project\/link$/, (_, b) => {
    if (!S.model) fail(400, 'Load a STEP model first');
    if (!(b.balloon > 0)) fail(400, 'Invalid balloon number');
    if (!ids(b.faces).length) fail(400, 'Select at least one 3D face');
    const { gdt, ...rest } = b;
    const L = { ...rest, faces: ids(b.faces), faces2: ids(b.faces2), verdict: '' };
    if (b.callout === 'size') L.verdict = verdict(b.dim_type, b.nominal, L.faces.map((f) => faceMap()[f] || {}), b.tolerance);
    if (b.callout === 'gdt' && gdt) L.gdt = gdt;
    S.links[b.balloon] = L;
    save();
    return project();
  }],
  ['DELETE', /^\/api\/project\/link\/(\d+)$/, ([n]) => { delete S.links[n]; save(); return project(); }],
  ['POST', /^\/api\/project\/datum$/, (_, b) => {
    if (!S.model) fail(400, 'Load a STEP model first');
    if (!/^[A-H]$/.test(b.letter)) fail(400, 'Datum letter must be A–H');
    if (!ids(b.faces).length) fail(400, 'Select at least one 3D face for the datum');
    S.datums[b.letter] = { faces: ids(b.faces) };
    save();
    return project();
  }],
  ['DELETE', /^\/api\/project\/datum\/([A-H])$/, ([l]) => { delete S.datums[l]; save(); return project(); }],
  ['POST', /^\/api\/project\/pmi$/, (_, b) => { S.pmi = { items: b.items || {}, views: b.views || [], size: b.size || 1 }; save(); return { ok: true }; }],
  ['POST', /^\/api\/project\/export\/ap242$/, (_, b) => (S.model ? startJob((tick) => exportStep(b?.pmi, tick)) : fail(400, 'Load a STEP model first.'))],
];

window.fetch = async (input, opts = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!url.startsWith('/api/')) return realFetch(input, opts);
  if (url === '/api/model/mesh') {
    return S.model ? new Response(S.model.buf, { headers: { 'Content-Length': String(S.model.buf.byteLength) } }) : new Response('{}', { status: 404 });
  }
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
    for (const [method, re, run] of routes) {
      const m = method === (opts.method || 'GET') && re.exec(url);
      if (m) return json(await run(m.slice(1), body));
    }
    return json({ detail: 'Not available in the web version' }, 404);
  } catch (e) {
    return json({ detail: e.message }, e.status || 500);
  }
};

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export const pageUrl = (p) => S.pdf.pageUrl(p);
export const downloadCsv = () => download('balloon_links.csv', new Blob([`\uFEFF${formatLinksCsv(S.links, S.datums)}`], { type: 'text/csv' }));
export const downloadStep = () => { if (S.lastExport) download(S.lastExport.name, S.lastExport.blob); };
export const samplePaths = { step: `${SAMPLE}.stp`, pdf: `${SAMPLE}.pdf` };
