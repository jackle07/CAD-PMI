// Answers the app's /api/... calls inside the browser, so the site needs no server.
// Opened files and all work stay in this tab's memory until the user saves a project file.
import { GDT_KINDS, calloutText, coaxialFaces, datumLabel, formatLinksCsv, guessGdt, parseCsv, validateLinks, verdict } from './project-core.js';
import { convertLinks } from './laptop-links.js';
import { BALLOON_COLORS, balloonSize, balloonedPdf, freePlace, joinLines, parseDimension, readAt, readIn, textEdge, textMiddle } from './balloons.js';
import { PdfDrawing } from './pdf-engine.js';

const SAMPLE = 'sample-bracket';
const dataUrl = (f) => new URL(`../data/${f}`, import.meta.url).href;
const grab = async (f) => {
  const r = await realFetch(dataUrl(f));
  if (!r.ok) throw new Error(`Could not download ${f}`);
  return r;
};
const realFetch = window.fetch.bind(window);

const S = {
  steps: new Map(), pdfs: new Map(), csvs: new Map(), jobs: new Map(), meshes: new Map(),
  model: null, pdf: null, pdfEntry: null, links: {}, datums: {}, pmi: {}, prefill: {}, lastExport: null, lastProject: null,
};
S.steps.set(`${SAMPLE}.stp`, { name: `${SAMPLE}.stp`, sample: true, size: 0 });
S.steps.set('example', { name: `${SAMPLE}.stp`, path: 'example', sample: true, example: true, size: 0 }); // the same part, already linked
S.pdfs.set('sample-drawing.pdf', { name: 'sample-drawing.pdf', sample: true, plain: true, size: 0 });
S.pdfs.set(`${SAMPLE}.pdf`, { name: `${SAMPLE}.pdf`, sample: true, size: 0 }); // with balloons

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
  run(tick, job).then(
    (result) => { if (job.status === 'running') Object.assign(job, { status: 'done', pct: 100, message: 'Done', result }); },
    (e) => { if (job.status === 'running') Object.assign(job, { status: 'error', error: e.message }); },
  );
  return { job_id: id };
}

// ---------------------------------------------------------------- the work on the open model
// Nothing is kept in the browser: a refresh starts with the sample again, and work is kept in project files.
function readWork(entry) { // the work stays with its model while the page is open, also when the mesh quality changes
  entry.work ||= entry.example
    ? { links: structuredClone(entry.links.links), datums: structuredClone(entry.links.datums), pmi: {}, measure: null }
    : { links: {}, datums: {}, pmi: {}, measure: null };
  const { links, datums, pmi } = entry.work;
  return { links, datums, pmi };
}
export const work = { unsaved: false, onChange: () => {}, onEdit: () => {} };
function setUnsaved(v) { if (work.unsaved !== v) { work.unsaved = v; work.onChange(v); } }
function save() {
  S.lastExport = null;
  if (S.model) Object.assign(S.model.entry.work, { links: S.links, datums: S.datums, pmi: S.pmi });
  setUnsaved(true);
  work.onEdit();
}
// Features, paths and characteristics of the open model, for studio-ui.js.
export const measureStore = {
  read: () => S.model?.entry.work.measure || null,
  write: (data) => { if (S.model?.entry.work && data) S.model.entry.work.measure = data; },
  changed: () => { setUnsaved(true); work.onEdit(); },
};
const faceMap = () => (S.model ? S.model.meta.faces : null);
function project() {
  const links = {};
  for (const [n, L] of Object.entries(S.links)) links[n] = { ...L, summary: calloutText(L) };
  return { links, datums: S.datums, pmi: S.pmi, marks: S.pdf?.marks || null, drawing: S.pdfEntry?.key || null, prefill_count: Object.keys(S.prefill).length,
    validation: validateLinks(S.links, S.datums, faceMap()), last_export: null };
}

// ---------------------------------------------------------------- models and drawings
function modelSummary() {
  if (!S.model) return null;
  const { faces, ...meta } = S.model.meta;
  return { ...meta, name: S.model.name, path: S.model.entry.path || S.model.name, uid: S.model.entry.key, cached: S.model.cached, fixture: S.model.entry.fixture || [], updated: Boolean(S.model.entry.updated) };
}
async function stepFile(entry) { // or the drawing
  if (!entry.file) entry.file = await (await grab(entry.name)).blob();
  return entry.file;
}
async function loadModel({ path, quality }, tick) {
  const entry = S.steps.get(path) || fail(404, `File not found: ${path}`);
  entry.key ||= `${entry.name}#${nextId++}`;
  const meshKey = `${entry.key}:${quality}`;
  if (entry.example) entry.links ||= await (await grab(`${SAMPLE}.links.json`)).json();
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
  return { entry, mesh, cached, quality };
}
function useModel({ entry, mesh, cached, quality }) {
  S.model = { name: entry.name, entry, quality, meta: mesh.meta, buf: mesh.buf, faceIds: mesh.faceIds, cached };
  Object.assign(S, readWork(entry), { lastExport: null });
  if (!entry.sample && !entry.updated && S.pdfEntry?.sample) { // the sample's drawing and balloon table do not belong to the user's part
    S.pdf?.close();
    Object.assign(S, { pdf: null, pdfEntry: null, prefill: {} });
  }
  return modelSummary();
}
async function loadPdf({ path, csv_path: csvPath, scale }) {
  const entry = S.pdfs.get(path) || fail(404, `File not found: ${path}`);
  const bytes = await (await stepFile(entry)).arrayBuffer();
  let pdf;
  try { pdf = await PdfDrawing.open(entry.name, new Uint8Array(bytes), scale || 1.5); } catch (e) {
    fail(400, e?.name === 'PasswordException' ? 'This PDF is password protected' : `Could not open this PDF: ${e.message}`);
  }
  if (S.pdf) S.pdf.close();
  S.pdf = pdf;
  entry.key ||= `drawing#${nextId++}`;
  S.pdfEntry = entry;
  if (entry.marks) pdf.marks = sameSize({ covers: [], ...entry.marks }, pdf);
  if (!entry.sample && S.model?.entry.sample) Object.assign(S, { model: null, links: {}, datums: {}, pmi: {}, lastExport: null });
  if (entry.prefill) S.prefill = entry.prefill;
  else if (csvPath) S.prefill = S.csvs.get(csvPath) || {};
  else S.prefill = entry.sample && !entry.plain ? parseCsv(await (await grab(`${SAMPLE}.csv`)).text()) : {};
  return pdf.summary();
}
function keepUpload(body, kind) {
  const file = body.get('file');
  const [store, exts] = { model: [S.steps, ['.stp', '.step']], pdf: [S.pdfs, ['.pdf']], csv: [S.csvs, ['.csv']] }[kind];
  if (!file || !exts.some((x) => file.name.toLowerCase().endsWith(x))) fail(400, `Only ${exts.join(' / ')} files are accepted.`);
  return { file, store };
}
// ---------------------------------------------------------------- the user's own balloons on the drawing
const needPdf = () => S.pdf || fail(400, 'Open a drawing first');
function sameSize(marks, pdf) {
  const size = balloonSize(marks, pdf.pages);
  return size ? { ...marks, size, mine: marks.mine.map((b) => ({ ...b, r: size })) } : marks;
}
function setMarks(marks) {
  const list = (Array.isArray(marks?.mine) ? marks.mine : []).filter((b) => b.n > 0 && S.pdf.pages[b.page]);
  S.pdf.marks = sameSize({ size: marks?.size, mine: list, removed: marks?.removed || [], covers: (marks?.covers || []).filter((c) => S.pdf.pages[c.page]), color: BALLOON_COLORS.some(([, c]) => c === marks?.color) ? marks.color : BALLOON_COLORS[0][1] }, S.pdf);
  S.pdfEntry.marks = S.pdf.marks;
}
// The symbol of a tolerance frame is often drawn with lines, so it is read from the picture.
async function withSymbol(pdf, page, read, row) {
  if (!row.gdt || guessGdt(row)) return row;
  try {
    const { size, half, u } = read;
    const [mx, my] = textMiddle(read);
    const at = (a, b) => [mx + a * u[0] - b * u[1], my + a * u[1] + b * u[0]];
    const ends = [at(-half - 3.5 * size, -1.4 * size), at(half + 1.5 * size, 1.4 * size)];
    const [xs, ys] = [0, 1].map((i) => ends.map((e) => e[i]).sort((a, b) => a - b));
    let { canvas } = await pdf.area(page, [xs[0], ys[0], xs[1], ys[1]]);
    if (Math.abs(u[1]) > 0.7) { // text that runs up or down the sheet
      const turned = Object.assign(document.createElement('canvas'), { width: canvas.height, height: canvas.width });
      const c = turned.getContext('2d');
      c.translate(turned.width / 2, turned.height / 2);
      c.rotate(u[1] < 0 ? Math.PI / 2 : -Math.PI / 2);
      c.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
      canvas = turned;
    }
    const symbol = await (await import('./read-picture.js')).readSymbol(canvas);
    return symbol ? parseDimension(`${symbol} ${read.text}`) : row;
  } catch (e) { console.warn('symbol not read', e); return row; }
}
// The dimensions and tolerance frames inside a box on the drawing: from the PDF's text, or read from the picture when there is none.
async function readArea({ page, box }) {
  const pdf = needPdf();
  const printed = pdf.pages[page].balloons.filter((b) => b.circled);
  const words = pdf.words[page].filter((w) => !(/^\s*\d+\s*$/.test(w.s) && printed.some((b) => Math.hypot(w.x - b.cx, w.y - b.cy) < b.r)));
  const items = [];
  for (const { text, row, read } of readIn(words, box)) {
    const [mx, my] = textMiddle(read);
    const [w, h] = [read.half + read.size * 0.2, read.size * 0.6].map((v, i) => [v * Math.abs(read.u[i]), v * Math.abs(read.u[1 - i])]).reduce((a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
    items.push({ text, row: await withSymbol(pdf, page, read, row), box: [mx - w, my - h, mx + w, my + h], size: read.size });
  }
  if (items.length) return { items, from: 'text' };
  const { canvas, k } = await pdf.area(page, box);
  const { readPicture } = await import('./read-picture.js');
  for (const { text, row, sure, box: b } of joinLines(await readPicture(canvas))) {
    const at = [box[0] + b[0] / k, box[1] + b[1] / k, box[0] + b[2] / k, box[1] + b[3] / k];
    items.push({ text, row: sure ? row : { ...row, uncertain: true }, box: at, size: Math.min(at[2] - at[0], at[3] - at[1]) });
  }
  return { items, from: 'picture' };
}
// Puts balloons next to texts that were read from a box. list: [{ n, row, box, size }]
function placeRows({ page, list }) {
  const pdf = needPdf();
  const { width, height } = pdf.pages[page];
  const as = ({ box: [x0, y0, x1, y1] }) => ({ x: x0, y: (y0 + y1) / 2, u: [1, 0], v: [0, -1], len: x1 - x0, size: y1 - y0 });
  const words = [...pdf.words[page], ...list.map(as)];
  for (const { n, row, box, size } of list) {
    const r = balloonSize(pdf.marks, pdf.pages) || Math.max(13, Math.min(60, size ? size * 1.15 : Math.max(width, height) / 130));
    const [mx, my] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
    const { balloons } = pdf.summary().pages[page];
    const side = [box[0] - r * 1.5, box[2] + r * 1.5].map((x) => freePlace(x, my, r * 0.35, { words, balloons, width, height }, r)).sort((a, b) => a[2] - b[2])[0];
    setMarks({ ...pdf.marks, mine: [...pdf.marks.mine, { n, page, cx: side[0], cy: side[1], r, ax: mx, ay: my, row: row || parseDimension('') }] });
  }
  save();
  return pdf.summary();
}
async function placeBalloon({ page, x, y, n }) { // reads the dimension at the clicked point and puts a balloon next to it
  const pdf = needPdf();
  const words = pdf.words[page];
  const read = readAt(words, x, y);
  const row = read ? await withSymbol(pdf, page, read, parseDimension(read.text)) : parseDimension('');
  const size = pdf.pages[page];
  const r = balloonSize(pdf.marks, pdf.pages) || Math.max(13, Math.min(60, read ? read.size * 1.15 : Math.max(size.width, size.height) / 130));
  const seen = pdf.summary().pages[page];
  const [mx, my] = read ? textMiddle(read) : [x, y];
  const [cx, cy] = freePlace(mx, my, r, { words, balloons: seen.balloons, width: size.width, height: size.height });
  const [ax, ay] = read ? textEdge(read, cx, cy) : [x, y];
  setMarks({ ...pdf.marks, mine: [...pdf.marks.mine, { n, page, cx, cy, r, ax, ay, row }] });
  save();
  return pdf.summary();
}
function rowOf(n) {
  const mark = S.pdf?.marks.mine.find((b) => b.n === n);
  return mark && (mark.row?.text_on_drawing || mark.row?.nominal || mark.row?.category) ? mark.row : S.prefill[n] || (mark ? mark.row : null);
}
async function saveBallooned() {
  const pdf = needPdf();
  if (!pdf.marks.mine.length && !pdf.marks.covers.length) fail(400, 'Place a balloon first. Balloons that are printed on the drawing are already in the PDF.');
  const bytes = await (await stepFile(S.pdfEntry)).arrayBuffer();
  const blob = await balloonedPdf(bytes, pdf.marks, (p, x, y) => pdf.toPdf(p, x, y));
  download(`${S.pdfEntry.name.replace(/\.pdf$/i, '')}_ballooned.pdf`, blob);
  return { count: pdf.marks.mine.length };
}
async function exportStep(pmi, tick) {
  const { entry } = S.model;
  const base = entry.name.replace(/\.[^.]+$/, '').replace(/(_PMI)+$/, '');
  const res = await engine({ cmd: 'export', key: entry.key, file: await stepFile(entry), links: S.links, datums: S.datums, faceIds: S.model.faceIds, pmi }, tick);
  S.lastExport = { name: `${base}_PMI.stp`, blob: res.blob };
  return { size_dimensions: res.counts.dims, datums: res.counts.datums, gdt_frames: res.counts.gdt, callouts: res.counts.callouts || 0, views: res.counts.views || 0,
    features: res.counts.features || 0, paths: res.counts.paths || 0,
    size_mb: (res.blob.size / 1e6).toFixed(2), notes: res.notes };
}
// ---------------------------------------------------------------- project files
let fileWorker = null;
function projectFile(msg, tick, job) { // packs or unpacks a project file outside the page's own thread
  fileWorker ||= new Worker(new URL('./project-file.js', import.meta.url), { type: 'module' });
  const w = fileWorker;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const end = (settle, v) => { w.removeEventListener('message', hear); w.removeEventListener('error', lost); clearInterval(watch); settle(v); };
    const stop = (why) => { w.terminate(); if (fileWorker === w) fileWorker = null; end(reject, new Error(why)); };
    const hear = ({ data }) => {
      if (data.id !== id) return;
      if ('pct' in data) tick(data.pct, data.message);
      else if (data.error) end(reject, new Error(data.error));
      else end(resolve, data.result);
    };
    const lost = () => stop('The project file could not be read or written in this browser');
    const watch = setInterval(() => { if (job.status !== 'running') stop('Cancelled'); }, 300);
    w.addEventListener('message', hear);
    w.addEventListener('error', lost);
    w.postMessage({ id, ...msg });
  });
}
async function saveProject({ page }, tick, job) {
  if (!S.model && !S.pdf) fail(400, 'There is nothing to save yet. Open a CAD model or a drawing first.');
  const m = S.model;
  const name = m?.name || S.pdfEntry.name;
  const text = JSON.stringify({ links: S.links, datums: S.datums, pmi: S.pmi, prefill: S.prefill, measure: m?.entry.work.measure || null });
  setUnsaved(false); // a change made while the file is being written counts as unsaved again
  try {
    const blob = await projectFile({ save: {
      ...JSON.parse(text),
      model: m && { name: m.name, fixture: m.entry.fixture, history: m.entry.history, file: await stepFile(m.entry), key: m.entry.key, quality: m.quality, mesh: new Blob([m.buf]), meta: m.meta, faceIds: m.faceIds },
      drawing: S.pdf && { name: S.pdfEntry.name, file: await stepFile(S.pdfEntry), key: S.pdfEntry.key, marks: S.pdf.marks, page: page || 0 },
    } }, tick, job);
    S.lastProject = { name: `${name.replace(/\.[^.]+$/, '')}.cadpmi`, blob };
    return { name: S.lastProject.name, size_mb: (blob.size / 1e6).toFixed(blob.size < 1e7 ? 2 : 0) };
  } catch (e) { setUnsaved(true); throw e; }
}
async function openProject(file, tick, job) { // reads the whole file first, so a bad file changes nothing
  const p = await projectFile({ open: file }, tick, job);
  if (job.status !== 'running') return null; // cancelled
  const keep = (store, item, extra) => {
    const path = `project:${item.name}`;
    store.set(path, { name: item.name, path, file: item.file, size: item.file.size, ...extra });
    return path;
  };
  return () => { // called after the old project is closed
    const out = { step: null, pdf: null, page: p.drawing?.page || 0, quality: p.model?.quality || null };
    if (p.drawing) out.pdf = keep(S.pdfs, p.drawing, { prefill: p.prefill, marks: p.drawing.marks });
    if (p.model) {
      const key = `${p.model.name}#${nextId++}`;
      out.step = keep(S.steps, p.model, { key, updated: true, fixture: p.model.fixture, history: p.model.history, work: { links: p.links, datums: p.datums, pmi: p.pmi, measure: p.measure } });
      if (p.model.mesh) S.meshes.set(`${key}:${p.model.quality}`, p.model.mesh);
    }
    return out;
  };
}
async function importLinks(b) { // replaces the links, datums, features and callout positions of the open model
  if (!S.model) fail(400, 'Open the CAD model first, then load its links');
  const view = b.get('view');
  const got = convertLinks(await b.get('links').text(), { name: view.name, buf: await view.arrayBuffer() }, { buf: S.model.buf, quality: S.model.quality });
  S.links = got.links;
  S.datums = got.datums;
  S.pmi = {};
  S.model.entry.work.measure = null;
  save();
  return { problems: got.problems, faces: got.faces, wanted: got.wanted, project: project() };
}
// ---------------------------------------------------------------- comparing with another version of the CAD
// The other version is read next to the open one. The open model only changes in use(), after the user confirmed.
let other = null;
const TRY = { revision: 'sample-bracket-rev-b.stp', fixture: 'sample-bracket-on-fixture.stp' };
export const cadVersions = {
  tries: TRY,
  about: () => S.model && { name: S.model.name, quality: S.model.quality, trial: Boolean(S.model.entry.sample || S.model.entry.trial), history: S.model.entry.history || [], jumps: ['before', 'after'].filter((k) => S.steps.has(S.model.entry[k])).map((k) => ({ path: S.model.entry[k], name: S.steps.get(S.model.entry[k]).name, newer: k === 'after' })) },
  hasWork: () => { const w = S.model?.entry.work; return Boolean(w && (Object.keys(w.links).length || Object.keys(w.datums).length || w.measure?.features?.length || w.measure?.characteristics?.length)); },
  async read(from, tick) { // from: a file the user chose, or one of the tries
    if (!S.model) fail(400, 'Open the current CAD first');
    const file = from.file || await (await grab(TRY[from.try])).blob(); const name = from.file ? from.file.name : TRY[from.try];
    if (!/\.(stp|step)$/i.test(name)) fail(400, 'Choose a STEP file (.stp or .step)');
    const entry = { name, file, size: file.size, key: `${name}#${nextId++}`, version: true, updated: true, trial: Boolean(from.try) }; const { quality } = S.model;
    const mesh = await engine({ cmd: 'load', key: entry.key, file, quality }, tick); other = { entry, mesh, quality };
    const side = (m, buf) => ({ buf, faces: m.faces, shells: m.shells, quality });
    return { name, unread: mesh.meta.unread_faces || 0, old: side(S.model.meta, S.model.buf), neu: side(mesh.meta, mesh.buf), fixture: S.model.entry.fixture || [], work: structuredClone({ project: S.model.entry.work.measure, links: S.links, datums: S.datums, pmi: S.pmi }) };
  },
  stop() { if (calls.size) stopWorker('Cancelled'); },
  drop() { other = null; },
  use({ project: measure, links, datums, pmi, fixture, place, counts }) { // returns the path to load
    const { entry, mesh, quality } = other; const was = S.model.entry; const path = `version:${nextId++}:${entry.name}`; other = null;
    Object.assign(entry, { path, before: was.path || was.name, fixture, work: { links, datums, pmi, measure }, history: [...(was.history || []), { from: was.name, to: entry.name, date: new Date().toISOString(), place, counts }] });
    if (!was.sample) was.version = true; was.after = path; S.steps.set(entry.before, was); S.steps.set(path, entry); S.meshes.set(`${entry.key}:${quality}`, mesh); setUnsaved(true); return path;
  },
};
let openedProject = null;
const ids = (a) => [...new Set((a || []).map(Number))].sort((x, y) => x - y);
const listing = (m) => [...m.values()].filter((e) => !e.example && !e.version).map((e) => ({ name: e.name, path: e.path || e.name, size_mb: e.sample ? 'Sample ·' : +(e.size / 1e6).toFixed(2), cached: [], has_links: false }));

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
    setUnsaved(true);
    return { name: file.name, path: file.name };
  }],
  ['POST', /^\/api\/pdf\/load$/, (_, b) => loadPdf(b)],
  ['GET', /^\/api\/pdf\/prefill\/(\d+)$/, ([n]) => { const row = rowOf(Number(n)); return row ? { found: Boolean(row.text_on_drawing || row.nominal || row.category), row, gdt_guess: guessGdt(row) } : { found: false }; }],
  ['POST', /^\/api\/pdf\/balloon$/, (_, b) => placeBalloon(b)],
  ['POST', /^\/api\/pdf\/read-area$/, (_, b) => readArea(b)],
  ['POST', /^\/api\/pdf\/balloons$/, (_, b) => placeRows(b)],
  ['POST', /^\/api\/pdf\/marks$/, (_, b) => { needPdf(); setMarks(b); save(); return S.pdf.summary(); }],
  ['POST', /^\/api\/pdf\/ballooned$/, saveBallooned],
  ['POST', /^\/api\/project\/reset$/, () => {
    if (S.pdf) S.pdf.close();
    [...S.steps.values()].forEach((e) => { e.work = null; });
    [...S.pdfs.values()].forEach((e) => { e.marks = null; });
    S.meshes.clear();
    setUnsaved(false);
    Object.assign(S, { model: null, pdf: null, pdfEntry: null, links: {}, datums: {}, pmi: {}, prefill: {}, lastExport: null });
    return { ok: true, project: project() };
  }],
  ['POST', /^\/api\/project\/import-links$/, (_, b) => importLinks(b)],
  ['POST', /^\/api\/project\/save$/, (_, b) => startJob((tick, job) => saveProject(b || {}, tick, job))],
  ['POST', /^\/api\/project\/open$/, (_, b) => startJob(async (tick, job) => { openedProject = await openProject(b.get('file'), tick, job); return {}; })],
  ['POST', /^\/api\/project\/use$/, () => { const use = openedProject || fail(400, 'Open a project file first'); openedProject = null; return use(); }],
  ['GET', /^\/api\/project$/, project],
  ['POST', /^\/api\/project\/restore$/, (_, b) => { // undo and redo
    if (S.model) Object.assign(S, { links: b.links, datums: b.datums, pmi: b.pmi });
    if (S.pdf && b.marks && b.drawing === S.pdfEntry.key) setMarks(b.marks);
    save();
    return { ...project(), pdf: S.pdf ? S.pdf.summary() : null };
  }],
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
    const label = datumLabel(b.letter); if (!label) fail(400, 'A datum label can have letters, digits, spaces and . + - /, up to 20 characters');
    if (!ids(b.faces).length) fail(400, 'Select at least one 3D face for the datum');
    S.datums[label] = { faces: ids(b.faces) };
    save();
    return project();
  }],
  ['DELETE', /^\/api\/project\/datum\/(.+)$/, ([l]) => { delete S.datums[decodeURIComponent(l)]; save(); return project(); }],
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
export const downloadCsv = () => download('balloon_links.csv', new Blob([`\uFEFF${formatLinksCsv(S.links, S.datums, Object.fromEntries((S.pdf?.marks.mine || []).filter((b) => !S.links[b.n]).map((b) => [b.n, b.row])))}`], { type: 'text/csv' }));
export const downloadStep = () => { if (S.lastExport) download(S.lastExport.name, S.lastExport.blob); };
export const downloadProject = () => { if (S.lastProject) download(S.lastProject.name, S.lastProject.blob); S.lastProject = null; };
export const samplePaths = { example: 'example', step: `${SAMPLE}.stp`, plain: 'sample-drawing.pdf', pdf: `${SAMPLE}.pdf` };
