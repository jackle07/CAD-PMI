// Runs in a worker, because a large CAD would take minutes next to the 3D view.
// The project file (.cadpmi): one file with the CAD, the drawing and all the work done on them.
// It is an ordinary zip file, so the CAD and the drawing can also be taken out without this app:
//   project.json            what is in the file, links, datums, callouts, views, features, paths, characteristics
//   cad/<name>.stp          the STEP file as it was opened
//   drawing/<name>.pdf      the drawing as it was opened
//   view/mesh.bin, meta.json, faces.bin   the 3D view as it was read, so a large model does not have to be read again
import { datumLabel } from './project-core.js';
import { through, unzip } from './zip.js';

const PROJECT_VERSION = 1; // raise it when an older app could not read the file correctly
const APP = 'cad-pmi-studio';
const enc = new TextEncoder();
const NOT_OURS = 'This is not a project file from this app';
const DAMAGED = 'This project file is damaged or not complete';

// A gzip file holds the same compressed data as a zip entry, with the checksum in its last 8 bytes.
const packed = new Map(); // the CAD does not change between two saves, so it is compressed once
async function pack(blob, onBytes, key) {
  if (key && packed.has(key)) { onBytes(blob.size); return packed.get(key); }
  const gz = await through(blob, new CompressionStream('gzip'), onBytes);
  const end = new DataView(await gz.slice(gz.size - 8).arrayBuffer());
  const p = { data: gz.slice(10, gz.size - 8), crc: end.getUint32(0, true), size: blob.size };
  if (key) packed.set(key, p);
  return p;
}

function record(signature, fields) { // little-endian zip record; fields are [bytes, value]
  const out = new DataView(new ArrayBuffer(4 + fields.reduce((t, [n]) => t + n, 0)));
  out.setUint32(0, signature, true);
  let at = 4;
  for (const [n, v] of fields) { if (n === 2) out.setUint16(at, v, true); else out.setUint32(at, v, true); at += n; }
  return out.buffer;
}

async function zip(files, onBytes) { // files: [[name, blob, key of a blob that stays the same]]
  const body = [];
  const list = [];
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  let at = 0;
  let listSize = 0;
  for (const k of packed.keys()) if (!files.some((f) => f[2] === k)) packed.delete(k);
  for (const [name, blob, key] of files) {
    const p = await pack(blob, onBytes, key);
    const n = enc.encode(name);
    const common = [[2, 20], [2, 0x800], [2, 8], [2, time], [2, date], [4, p.crc], [4, p.data.size], [4, p.size], [2, n.length], [2, 0]];
    const head = record(0x04034b50, common);
    const entry = record(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]);
    body.push(head, n, p.data);
    list.push(entry, n);
    at += head.byteLength + n.length + p.data.size;
    listSize += entry.byteLength + n.length;
  }
  if (at + listSize > 4e9) throw new Error('This project is too large for one file');
  const end = record(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, listSize], [4, at], [2, 0]]);
  return new Blob([...body, ...list, end], { type: 'application/octet-stream' });
}


// p: { model: { key, name, file, quality, mesh, meta, faceIds } | null, drawing: { key, name, file, page } | null, prefill, links, datums, pmi, measure }
async function writeProject(p, report = () => {}) {
  const { model: m, drawing: d } = p;
  const about = {
    app: APP, version: PROJECT_VERSION, saved: new Date().toISOString(), units: 'mm',
    model: m && { name: m.name, file: `cad/${m.name}`, quality: m.quality, view: 1, fixture: m.fixture?.length ? m.fixture : undefined, history: m.history },
    drawing: d && { name: d.name, file: `drawing/${d.name}`, page: d.page, marks: d.marks },
    balloon_table: p.prefill, links: p.links, datums: p.datums, pmi: p.pmi, measure: p.measure,
  };
  const files = [['project.json', new Blob([JSON.stringify(about, null, 1)])]];
  if (d) files.push([about.drawing.file, d.file, d.key]);
  if (m) {
    files.push([about.model.file, m.file, m.key], ['view/mesh.bin', m.mesh, `${m.key}:${m.quality}`], ['view/meta.json', new Blob([JSON.stringify(m.meta)])]);
    if (m.faceIds) files.push(['view/faces.bin', new Blob([m.faceIds])]);
  }
  const total = files.reduce((t, [, b]) => t + b.size, 0) || 1;
  let done = 0;
  try {
    return await zip(files, (n) => { done += n; report((99 * done) / total, `Packing the CAD, the drawing and your work (${(total / 1e6).toFixed(total < 1e7 ? 1 : 0)} MB)...`); });
  } catch (e) {
    if (e.name === 'NotReadableError' || e.name === 'NotFoundError') throw new Error('The CAD or drawing file was moved or changed on your computer after you opened it. Put it back, then save again.');
    throw e;
  }
}

const plain = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});

async function readProject(file, report = () => {}) {
  const files = await unzip(file, { damaged: DAMAGED, other: NOT_OURS });
  if (!files.has('project.json')) throw new Error(NOT_OURS);
  let total = 0;
  files.forEach((f) => { total += f.size; });
  let done = 0;
  const open = (name) => {
    if (!files.has(name)) throw new Error(DAMAGED);
    return files.get(name).open((n) => { done += n; report(Math.min(99, (99 * done) / Math.max(1, total)), 'Opening the project...'); });
  };
  try {
    const about = JSON.parse(await (await open('project.json')).text());
    if (about.app !== APP) throw new Error(NOT_OURS);
    if (!(about.version <= PROJECT_VERSION)) throw new Error('This project was saved by a newer version of this app. Reload the page to get the newest version, then try again.');
    const p = { model: null, drawing: null, prefill: plain(about.balloon_table), links: plain(about.links), datums: Object.fromEntries(Object.entries(plain(about.datums)).filter(([l]) => datumLabel(l) === l)), pmi: plain(about.pmi), measure: about.measure || null };
    if (about.drawing) p.drawing = { ...about.drawing, file: await open(about.drawing.file) };
    if (about.model) {
      const list = (v) => (Array.isArray(v) ? v : []);
      p.model = { name: about.model.name, quality: about.model.quality, fixture: list(about.model.fixture).filter(Number.isInteger), history: list(about.model.history), file: await open(about.model.file), mesh: null };
      if (about.model.view === 1 && files.has('view/mesh.bin') && files.has('view/meta.json')) {
        const buf = await (await open('view/mesh.bin')).arrayBuffer();
        const meta = JSON.parse(await (await open('view/meta.json')).text());
        const faceIds = files.has('view/faces.bin') ? new Uint32Array(await (await open('view/faces.bin')).arrayBuffer()) : undefined;
        p.model.mesh = { buf, meta, faceIds };
      }
    }
    return p;
  } catch (e) {
    if (e instanceof TypeError || e instanceof SyntaxError || e instanceof RangeError) throw new Error(DAMAGED);
    throw e;
  }
}

self.onmessage = async ({ data: { id, save, open } }) => {
  const report = (pct, message) => self.postMessage({ id, pct, message });
  try {
    const result = save ? await writeProject(save, report) : await readProject(open, report);
    const mesh = result.model?.mesh;
    self.postMessage({ id, result }, mesh ? [mesh.buf] : []);
  } catch (e) { self.postMessage({ id, error: e.message }); }
};
