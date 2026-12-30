// Adds PMI to the STEP file the user opened, as new entities at its end. The geometry is copied byte for byte.
import { writePmi } from './pmi-inject.js';

const SCHEMA = "FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));";

// faceIds[i - 1] is the STEP entity of model face i. Without it, faces are numbered in file order.
export function exportPmi(splitter, { links, datums, faceIds }, report = () => {}) {
  report(40, 'Adding the PMI to your STEP file...');
  const homes = new Map(splitter.shells.flatMap((s) => s.faces.map((f) => [f, s.home])));
  const order = faceIds || splitter.shells.flatMap((s) => s.faces);
  const { pds, ctx } = splitter.shells[0];
  const pmi = writePmi({ links, datums, pds, ctx, next: splitter.maxId + 1,
    faceOf: (i) => { const id = order[i - 1]; return id ? { id, rep: homes.get(id) } : null; } });

  const { bytes, header, dataEnd, protocol } = splitter;
  const chunks = [header.replace(/FILE_SCHEMA\s*\([\s\S]*?\)\s*\)\s*;/, SCHEMA)];
  let at = new TextEncoder().encode(header).length;
  if (at !== header.length) { chunks[0] = Uint8Array.from(chunks[0], (c) => c.charCodeAt(0)); at = header.length; } // keep odd characters as they were
  if (protocol) {
    const j = splitter.slot[protocol] - 1;
    const ref = /#(\d+)\s*\)$/.exec(splitter.body(protocol));
    chunks.push(bytes.subarray(at, splitter.starts[j]),
      `#${protocol}=APPLICATION_PROTOCOL_DEFINITION('international standard','ap242_managed_model_based_3d_engineering',2014,#${ref[1]});`);
    at = splitter.ends[j];
  }
  chunks.push(bytes.subarray(at, dataEnd), `${pmi.lines.join('\n')}\n`, bytes.subarray(dataEnd));
  return { blob: new Blob(chunks, { type: 'application/step' }), notes: pmi.notes, counts: pmi.counts };
}
