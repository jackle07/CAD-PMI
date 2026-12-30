// Cuts a large STEP file into small, complete STEP files that hold a few hundred faces each, so the CAD
// engine never needs the whole model in memory and several engines can work at the same time.
// Faces come out in file order, which is also how the CAD engine numbers them for the whole model.

const [HASH, SEMI, QUOTE, SLASH, STAR, EQ, OPEN] = [35, 59, 39, 47, 42, 61, 40];
const latin1 = new TextDecoder('latin1');
const refsOf = (s) => [...s.replace(/'(?:[^']|'')*'/g, "''").matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
export class NotSplittable extends Error {}

function grow(a) { const b = new Uint32Array(a.length * 2); b.set(a); return b; }

export class StepSplitter {
  constructor(bytes) {
    this.bytes = bytes;
    this.notable = []; // statements that describe the product structure
    this.scan();
    this.stamp = new Uint32Array(this.count);
    this.round = 0;
    this.shells = this.findShells();
    this.total = this.shells.reduce((n, s) => n + s.faces.length, 0);
    if (!this.total) throw new NotSplittable('no faces found');
  }

  scan() {
    const b = this.bytes;
    const n = b.length;
    const head = latin1.decode(b.subarray(0, Math.min(n, 65536)));
    const data = /\bDATA\s*(\([^;]*\))?;/.exec(head);
    if (!data) throw new NotSplittable('no data section');
    this.header = head.slice(0, data.index + data[0].length);
    let ids = new Uint32Array(1 << 16);
    let starts = new Uint32Array(1 << 16);
    let ends = new Uint32Array(1 << 16);
    let k = 0;
    let maxId = 0;
    let i = data.index + data[0].length;
    while (i < n) {
      while (i < n && b[i] <= 32) i++;
      if (b[i] === SLASH && b[i + 1] === STAR) { i = this.afterComment(i); continue; }
      const at = i;
      let id = 0;
      if (b[i] === HASH) for (i++; b[i] >= 48 && b[i] <= 57; i++) id = id * 10 + b[i] - 48;
      while (i < n && b[i] !== SEMI) {
        if (b[i] === QUOTE) { i++; while (i < n && b[i] !== QUOTE) i++; i++; } else if (b[i] === SLASH && b[i + 1] === STAR) i = this.afterComment(i);
        else i++;
      }
      i++;
      if (b[at] !== HASH) { if (b[at] === 69 && b[at + 1] === 78) { this.dataEnd = at; break; } continue; } // ENDSEC
      if (k === ids.length) { ids = grow(ids); starts = grow(starts); ends = grow(ends); }
      ids[k] = id; starts[k] = at; ends[k] = i;
      if (id > maxId) maxId = id;
      let t = at;
      while (b[t] !== EQ && t < i) t++;
      t++;
      while (b[t] <= 32) t++;
      const c = b[t];
      if (c === OPEN || (c === 65 && b[t + 1] === 80 && b[t + 2] === 80) || (c === 83 && b[t + 1] === 72) || (c === 78 && b[t + 1] === 69) || (c === 67 && b[t + 1] === 79)) {
        const s = latin1.decode(b.subarray(t, Math.min(i, t + 90)));
        if (/^SHAPE_(DEFINITION_REPRESENTATION|REPRESENTATION_RELATIONSHIP)|^APPLICATION_PROTOCOL|^NEXT_ASSEMBLY|^CONTEXT_DEPENDENT_SHAPE|^\(\s*REPRESENTATION_RELATIONSHIP/.test(s)) this.notable.push(id);
      }
      k++;
    }
    if (!k || !this.dataEnd || maxId > 3e8) throw new NotSplittable('unusual entity numbers');
    this.count = k;
    [this.ids, this.starts, this.ends, this.maxId] = [ids, starts, ends, maxId];
    this.slot = new Uint32Array(maxId + 1); // entity number -> position + 1
    for (let j = 0; j < k; j++) this.slot[ids[j]] = j + 1;
  }

  afterComment(i) {
    const b = this.bytes;
    i += 2;
    while (i < b.length && !(b[i] === STAR && b[i + 1] === SLASH)) i++;
    return i + 2;
  }

  // The text of an entity after "=", with line breaks removed.
  body(id) {
    const j = this.slot[id];
    if (!j) return '';
    const s = latin1.decode(this.bytes.subarray(this.starts[j - 1], this.ends[j - 1] - 1));
    return s.slice(s.indexOf('=') + 1).replace(/[\r\n]+\s*/g, '').trim();
  }

  // Lists the shells of the part in the order the CAD engine visits them.
  findShells() {
    const related = new Map();
    const parts = [];
    for (const id of this.notable) {
      const s = this.body(id);
      if (s.startsWith('APPLICATION_PROTOCOL')) this.protocol = id;
      if (/^(NEXT_ASSEMBLY|CONTEXT_DEPENDENT)/.test(s)) throw new NotSplittable('assembly');
      if (s.startsWith('SHAPE_REPRESENTATION_RELATIONSHIP')) {
        const [a, b] = refsOf(s);
        for (const [x, y] of [[a, b], [b, a]]) related.set(x, [...(related.get(x) || []), y]);
      } else if (s.startsWith('SHAPE_DEFINITION_REPRESENTATION')) {
        const [pds, rep] = refsOf(s);
        const def = this.body(pds);
        if (def.startsWith('PRODUCT_DEFINITION_SHAPE') && /^PRODUCT_DEFINITION(_WITH_ASSOCIATED_DOCUMENTS)?\s*\(/.test(this.body(refsOf(def)[0]))) parts.push({ id, rep, pds });
      }
    }
    if (!parts.length) throw new NotSplittable('no part found');
    const shells = [];
    const seenRep = new Set();
    const seenFace = new Set();
    const addShell = (id, base, flip = false) => {
      const s = this.body(id);
      if (/^ORIENTED_(CLOSED|OPEN)_SHELL/.test(s)) { addShell(refsOf(s)[0], base, flip !== /\.F\.\s*\)$/.test(s)); return; }
      if (!/^(CLOSED|OPEN)_SHELL/.test(s)) throw new NotSplittable('unusual shell');
      const faces = refsOf(s).filter((f) => !seenFace.has(f) && seenFace.add(f));
      if (faces.length) shells.push({ ...base, faces, flip });
    };
    const visit = (rep, part) => {
      if (seenRep.has(rep)) return;
      seenRep.add(rep);
      const s = this.body(rep);
      if (!/^[A-Z_]*SHAPE_REPRESENTATION\s*\(/.test(s)) return;
      const refs = refsOf(s);
      const ctx = refs.pop();
      for (const item of refs) {
        const t = this.body(item);
        if (/^(MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|SHELL_BASED_SURFACE_MODEL)/.test(t)) refsOf(t).forEach((x) => addShell(x, { ctx, sdr: part.id, rep: part.rep, pds: part.pds, home: rep }));
        else if (/^(MAPPED_ITEM|FACETED_BREP|FACE_BASED|\(|TESSELLATED)/.test(t)) throw new NotSplittable('unusual geometry');
      }
      (related.get(rep) || []).forEach((r) => visit(r, part));
    };
    for (const p of parts) visit(p.rep, p);
    return shells;
  }

  // Marks everything `id` needs that is not in this piece yet, and returns its size in bytes.
  collect(id, out, skip) {
    const { bytes: b, slot, starts, ends, stamp, round } = this;
    const stack = [id];
    let size = 0;
    while (stack.length) {
      const j = slot[stack.pop()] - 1;
      if (j < 0 || stamp[j] === round) continue;
      stamp[j] = round;
      if (this.ids[j] === skip) continue;
      out.push(j);
      size += ends[j] - starts[j] + 1;
      let i = starts[j] + 1;
      while (b[i] !== EQ) i++;
      for (; i < ends[j]; i++) {
        if (b[i] === QUOTE) { i++; while (b[i] !== QUOTE) i++; } else if (b[i] === HASH) {
          let r = 0;
          for (i++; b[i] >= 48 && b[i] <= 57; i++) r = r * 10 + b[i] - 48;
          i--;
          if (r <= this.maxId) stack.push(r);
        }
      }
    }
    return size;
  }

  // Yields pieces of about `target` bytes, in face order.
  * pieces(target = 1.5e6, maxFaces = 300) {
    for (const sh of this.shells) for (let at = 0; at < sh.faces.length;) {
      const p = this.cut(sh, at, Math.min(sh.faces.length, at + maxFaces), target);
      yield p;
      at = p.to;
    }
  }

  // Writes faces from..to of a shell as a STEP file of its own, stopping early once it reaches `target` bytes.
  cut(sh, from, to, target = Infinity) {
    this.round++;
    const list = [];
    let size = this.collect(sh.sdr, list, sh.rep) + this.collect(sh.ctx, list);
    let at = from;
    while (at < to && (at === from || size < target)) size += this.collect(sh.faces[at++], list);
    const faces = sh.faces.slice(from, at);
    // One shell per face: the CAD engine reorders connected faces inside a shell, and the order matters here.
    const m = this.maxId + 1;
    const tail = `${faces.map((f, k) => `#${m + 1 + k}=OPEN_SHELL('',(#${f}));\n`).join('')}`
      + `#${m}=SHELL_BASED_SURFACE_MODEL('',(${faces.map((_, k) => `#${m + 1 + k}`).join(',')}));\n`
      + `#${sh.rep}=MANIFOLD_SURFACE_SHAPE_REPRESENTATION('',(#${m}),#${sh.ctx});\nENDSEC;\nEND-ISO-10303-21;\n`;
    const enc = new TextEncoder();
    const head = enc.encode(`${this.header}\n`);
    const foot = enc.encode(tail);
    const bytes = new Uint8Array(head.length + size + foot.length);
    bytes.set(head);
    let o = head.length;
    for (const j of list) {
      bytes.set(this.bytes.subarray(this.starts[j], this.ends[j]), o);
      o += this.ends[j] - this.starts[j];
      bytes[o++] = 10;
    }
    bytes.set(foot, o);
    return { bytes, faces, sh, from, to: at, flip: sh.flip };
  }
}

// Joins the meshes of the pieces, in order, into one mesh in the same layout.
export function mergeMeshes(parts, quality, seconds) {
  let [nv, nt, nr, nf, skipped] = [0, 0, 0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { meta, buf } of parts) {
    nv += meta.n_verts;
    nt += meta.n_tris;
    nr += new DataView(buf).getUint32(16, true);
    nf += meta.n_faces;
    skipped += meta.skipped_faces;
    for (let j = 0; j < 3; j++) { min[j] = Math.min(min[j], meta.bounds.min[j]); max[j] = Math.max(max[j], meta.bounds.max[j]); }
  }
  const size = 24 + nv * 15 + nt * 12 + nr * 20;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([67, 65, 68, 77]);
  [2, nv, nt, nr, 0].forEach((v, k) => dv.setUint32(4 + k * 4, v, true));
  const [oN, oI, oR] = [24 + nv * 12, 24 + nv * 15, 24 + nv * 15 + nt * 12];
  const faces = {};
  let [v0, t0, r0, f0] = [0, 0, 0, 0];
  for (const part of parts) {
    const { meta, buf, flip } = part;
    const src = new Uint8Array(buf);
    const [v, t] = [meta.n_verts, meta.n_tris];
    const r = new DataView(buf).getUint32(16, true);
    out.set(src.subarray(24, 24 + v * 12), 24 + v0 * 12);
    const normals = new Int8Array(buf, 24 + v * 12, v * 3);
    if (flip) for (let j = 0; j < normals.length; j++) normals[j] = -normals[j];
    out.set(src.subarray(24 + v * 12, 24 + v * 15), oN + v0 * 3);
    const idx = new Uint32Array(buf.slice(24 + v * 15, 24 + v * 15 + t * 12));
    for (let j = 0; j < idx.length; j++) idx[j] += v0;
    if (flip) for (let j = 0; j < idx.length; j += 3) [idx[j + 1], idx[j + 2]] = [idx[j + 2], idx[j + 1]];
    out.set(new Uint8Array(idx.buffer), oI + t0 * 12);
    const run = new Uint32Array(buf.slice(24 + v * 15 + t * 12));
    for (let j = 0; j < r * 5; j += 5) { run[j] += f0; run[j + 1] += v0; run[j + 3] += t0; }
    out.set(new Uint8Array(run.buffer), oR + r0 * 20);
    for (const [i, f] of Object.entries(meta.faces)) {
      const id = Number(i) + f0;
      if (f.description === `face #${i}`) f.description = `face #${id}`;
      faces[id] = f;
    }
    v0 += v; t0 += t; r0 += r; f0 += meta.n_faces;
    part.buf = null; // free as we go
  }
  return { buf: out.buffer, meta: { quality, n_faces: nf, n_verts: nv, n_tris: nt, skipped_faces: skipped, mesh_bytes: size,
    bounds: { min, max }, timings: { total_s: seconds }, faces } };
}
