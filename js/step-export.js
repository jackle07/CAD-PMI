// Adds PMI to the STEP file the user opened, as new entities at its end. The geometry is copied byte for byte.
import { stepText, writePmi } from './pmi-inject.js';
import { writeFeatures } from './feature-export.js';
import { writePresentation } from './pmi-present.js';

const SCHEMA = "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));";

// Millimetres in one length unit of the file.
function unitScale(splitter, ctx) {
  const ids = (s) => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
  const units = /GLOBAL_UNIT_ASSIGNED_CONTEXT\s*\(\s*\(([^)]*)\)/.exec(splitter.body(ctx));
  const body = ids(units ? units[1] : '').map((i) => splitter.body(i)).find((s) => /\bLENGTH_UNIT\b/.test(s)) || '';
  const si = /SI_UNIT\s*\(\s*(?:\.(\w+)\.|\$)\s*,\s*\.METRE\./.exec(body);
  if (si) return { MILLI: 1, CENTI: 10, DECI: 100, MICRO: 0.001 }[si[1]] || 1000;
  if (/CONVERSION_BASED_UNIT/.test(body)) {
    const factor = splitter.body(ids(body.slice(body.indexOf('CONVERSION_BASED_UNIT')))[0]);
    const m = /LENGTH_MEASURE\s*\(\s*([-+0-9.Ee]+)\s*\)\s*,\s*#(\d+)/.exec(factor);
    if (m) return Number(m[1]) * (/\.MILLI\./.test(splitter.body(Number(m[2]))) ? 1 : /\.CENTI\./.test(splitter.body(Number(m[2]))) ? 10 : 1000);
  }
  return 1;
}

// The part's own SHAPE_REPRESENTATION. Curves, supplemental geometry and the solid all hang from it. Some programs,
// such as Open CASCADE, point the product straight at the solid; other CAD systems do not expect more data tied to a
// solid's representation, so such a file gets the plain representation they write themselves, with the solid under it.
function partRoot(splitter, { sdr, rep, pds, ctx }, next) {
  if (/^SHAPE_REPRESENTATION\s*\(/.test(splitter.body(rep))) return { root: rep, next, lines: [], edits: [] };
  const axis = [...splitter.body(rep).matchAll(/#(\d+)/g)].map((m) => Number(m[1])).find((i) => splitter.body(i).startsWith('AXIS2_PLACEMENT_3D'));
  const lines = [];
  const add = (s) => { lines.push(`#${next} = ${s};`); return next++; };
  const at = axis || add(`AXIS2_PLACEMENT_3D('',#${add("CARTESIAN_POINT('',(0.,0.,0.))")},$,$)`);
  const root = add(`SHAPE_REPRESENTATION('',(#${at}),#${ctx})`);
  add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${root},#${rep})`);
  return { root, next, lines, edits: [[sdr, `#${sdr}=SHAPE_DEFINITION_REPRESENTATION(#${pds},#${root});`]] };
}

// The user's feature names on the faces of the part. Programs that list the faces of a file (MiCAT Planner) show a
// number for a face without a name. A face in several features takes the first name.
function nameFaces(splitter, features, faceOf) {
  const names = new Map();
  for (const { name, faces } of features || []) for (const i of faces) { const f = faceOf(i); if (f && name && !names.has(f.id)) names.set(f.id, name); }
  const edits = [];
  for (const [id, name] of names) {
    const s = splitter.body(id);
    if (/^ADVANCED_FACE\s*\(\s*'/.test(s)) edits.push([id, `#${id} = ${s.replace(/'(?:[^']|'')*'/, () => stepText(name))};`]);
  }
  return { names, edits };
}

// faceIds[i - 1] is the STEP entity of model face i. Without it, faces are numbered in file order.
export function exportPmi(splitter, { links, datums, faceIds, pmi: shown }, report = () => {}) {
  report(40, 'Adding the PMI to your STEP file...');
  const homes = new Map(splitter.shells.flatMap((s) => s.faces.map((f) => [f, s.home])));
  const order = faceIds || splitter.shells.flatMap((s) => s.faces);
  const { pds, ctx } = splitter.shells[0];
  const part = partRoot(splitter, splitter.shells[0], splitter.maxId + 1);
  const { root } = part;
  const faceOf = (i) => { const id = order[i - 1]; return id ? { id, rep: homes.get(id) } : null; };
  const named = nameFaces(splitter, shown?.names, faceOf);
  const pmi = writePmi({ links, extra: shown?.extra, dims: shown?.dims, names: shown?.charNames, datums, pds, ctx, root, scale: 1 / unitScale(splitter, ctx), next: part.next,
    faceOf: (i) => { const f = faceOf(i); return f && { ...f, name: named.names.get(f.id) }; } });

  pmi.lines.unshift(...part.lines);

  if (shown?.callouts?.length) {
    report(70, 'Adding visible callouts and PMI views...');
    const { home } = splitter.shells[0];
    Object.assign(pmi.counts, writePresentation(pmi, shown, { srep: home, ctx, scale: 1 / unitScale(splitter, ctx) }));
  }

  if (shown?.geometry) {
    report(85, 'Adding features and measuring paths...');
    const { counts, notes } = writeFeatures(pmi, shown.geometry, { root, ctx, scale: 1 / unitScale(splitter, ctx) });
    Object.assign(pmi.counts, counts);
    pmi.notes.push(...notes);
  }

  const { bytes, header, dataEnd, protocol } = splitter;
  const chunks = [header.replace(/FILE_SCHEMA\s*\([\s\S]*?\)\s*\)\s*;/, SCHEMA)];
  let at = new TextEncoder().encode(header).length;
  if (at !== header.length) { chunks[0] = Uint8Array.from(chunks[0], (c) => c.charCodeAt(0)); at = header.length; } // keep odd characters as they were
  const edits = [...part.edits, ...named.edits];
  if (protocol) {
    const ref = /#(\d+)\s*\)$/.exec(splitter.body(protocol));
    edits.push([protocol, `#${protocol}=APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2014,#${ref[1]});`]);
  }
  for (const [j, text] of edits.map(([id, text]) => [splitter.slot[id] - 1, text]).sort((p, q) => splitter.starts[p[0]] - splitter.starts[q[0]])) {
    chunks.push(bytes.subarray(at, splitter.starts[j]), text);
    at = splitter.ends[j];
  }
  chunks.push(bytes.subarray(at, dataEnd), `${pmi.lines.join('\n')}\n`, bytes.subarray(dataEnd));
  return { blob: new Blob(chunks, { type: 'application/step' }), notes: pmi.notes, counts: pmi.counts };
}
