// STEP reading, meshing and AP242 export on OpenCascade WebAssembly. Runs in a worker (and in Node for tests).
import { describeFace, parseToleranceStrict, toFloat } from './project-core.js';
import { injectGdt, makeSignature } from './pmi-inject.js';

export const QUALITY = { draft: [1.0, 0.45], medium: [0.3, 0.2], high: [0.1, 0.1] };
const DEG = 180 / Math.PI;

export class CadEngine {
  constructor(oc) {
    this.oc = oc;
    this.shape = null;
    // Creating a writer first registers the STEP parameters; 5 is AP242DIS, as in the desktop app.
    new oc.STEPCAFControl_Writer_1().delete();
    if (!oc.Interface_Static.SetIVal('write.step.schema', 5)) throw new Error('AP242 is not available in this build');
  }

  progress() { return new this.oc.Message_ProgressRange_1(); }

  face(i) { return this.oc.TopoDS.Face_1(this.map.FindKey(i)); }

  read(bytes, report = () => {}) {
    const { oc } = this;
    if (this.map) { this.map.delete(); this.shape.delete(); this.map = null; this.shape = null; }
    this.t0 = Date.now();
    report(10, 'Reading STEP file...');
    oc.FS.writeFile('/in.stp', bytes);
    const reader = new oc.STEPControl_Reader_1();
    try {
      if (reader.ReadFile('/in.stp') !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new Error('Could not read this STEP file');
      report(35, 'Building solid geometry...');
      reader.TransferRoots(this.progress());
      this.shape = reader.OneShape();
    } finally {
      reader.delete();
      oc.FS.unlink('/in.stp');
    }
    if (this.shape.IsNull()) throw new Error('This STEP file has no usable geometry');
    this.map = new oc.TopTools_IndexedMapOfShape_1();
    oc.TopExp.MapShapes_1(this.shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, this.map);
    if (!this.map.Extent()) throw new Error('This STEP file has no faces');
  }

  // For a piece cut by step-split.js: how many model faces each STEP face became, or null if unclear.
  facesPerShell(expected) {
    const { oc } = this;
    if (this.map.Extent() === expected) return Array(expected).fill(1);
    const counts = [];
    for (const it = new oc.TopoDS_Iterator_2(this.shape, true, true); it.More(); it.Next()) {
      const m = new oc.TopTools_IndexedMapOfShape_1();
      oc.TopExp.MapShapes_1(it.Value(), oc.TopAbs_ShapeEnum.TopAbs_FACE, m);
      counts.push(m.Extent());
      m.delete();
    }
    return counts.length === expected && counts.reduce((a, b) => a + b, 0) === this.map.Extent() ? counts : null;
  }

  // Which shell each face belongs to, as [first face, shell number] runs. Used to tell separate bodies apart.
  shells() {
    const { oc } = this;
    const shellOf = new Map();
    let n = 0;
    const ex = new oc.TopExp_Explorer_2(this.shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next(), n++) {
      const m = new oc.TopTools_IndexedMapOfShape_1();
      oc.TopExp.MapShapes_1(ex.Current(), oc.TopAbs_ShapeEnum.TopAbs_FACE, m);
      for (let i = 1; i <= m.Extent(); i++) { const k = this.map.FindIndex(m.FindKey(i)); if (k && !shellOf.has(k)) shellOf.set(k, n); }
      m.delete();
    }
    ex.delete();
    const runs = [];
    for (let i = 1; i <= this.map.Extent(); i++) { const s = shellOf.get(i) ?? n++; if (!runs.length || runs[runs.length - 1][1] !== s) runs.push([i, s]); }
    return runs;
  }

  faceInfo(face) {
    const { oc } = this;
    const T = oc.GeomAbs_SurfaceType;
    const s = new oc.BRepAdaptor_Surface_2(face, true);
    const t = s.GetType();
    const [u0, u1, v0, v1] = [s.FirstUParameter(), s.LastUParameter(), s.FirstVParameter(), s.LastVParameter()];
    const place = (g) => {
      const ax = g.Axis();
      const [l, d] = [ax.Location(), ax.Direction()];
      return { x: l.X(), y: l.Y(), z: l.Z(), ax: d.X(), ay: d.Y(), az: d.Z() };
    };
    const along = (p) => p.x * p.ax + p.y * p.ay + p.z * p.az;
    let info = { type: 'freeform' };
    if (t === T.GeomAbs_Cylinder) {
      const c = s.Cylinder();
      const p = place(c);
      const dia = 2 * c.Radius();
      const sb = along(p);
      info = { type: 'cylinder', dia, dmin: dia, dmax: dia, s0: sb + Math.min(v0, v1), s1: sb + Math.max(v0, v1),
        length: Math.abs(v1 - v0), angle: (u1 - u0) * DEG, ...p };
    } else if (t === T.GeomAbs_Cone) {
      const c = s.Cone();
      const p = place(c);
      const [r0, sa] = [c.RefRadius(), c.SemiAngle()];
      const r = (v) => r0 + v * Math.sin(sa);
      const sb = along(p);
      const ends = [sb + v0 * Math.cos(sa), sb + v1 * Math.cos(sa)];
      const dias = [2 * Math.abs(Math.min(r(v0), r(v1))), 2 * Math.abs(Math.max(r(v0), r(v1)))];
      info = { type: 'cone', dia: 2 * Math.abs(r((v0 + v1) / 2)), s0: Math.min(...ends), s1: Math.max(...ends),
        dmin: dias[0], dmax: dias[1], length: Math.abs(v1 - v0) * Math.abs(Math.cos(sa)), angle: (u1 - u0) * DEG,
        draft: sa * DEG, ...p };
    } else if (t === T.GeomAbs_Plane) info = { type: 'plane', ...place(s.Plane()) };
    else if (t === T.GeomAbs_Sphere) info = { type: 'sphere', dia: 2 * s.Sphere().Radius() };
    else if (t === T.GeomAbs_Torus) { const k = s.Torus(); info = { type: 'torus', major: k.MajorRadius(), minor: k.MinorRadius() }; }
    s.delete();
    info.description = describeFace(info);
    return info;
  }

  triangles(face) {
    const { oc } = this;
    const loc = new oc.TopLoc_Location_1();
    const h = oc.BRep_Tool.Triangulation(face, loc, 0);
    try {
      if (h.IsNull()) return null;
      const tri = h.get();
      const nv = tri.NbNodes();
      const nt = tri.NbTriangles();
      if (!nt) return null;
      const trsf = loc.IsIdentity() ? null : loc.Transformation();
      const pos = new Float32Array(nv * 3);
      for (let i = 0; i < nv; i++) {
        const p = tri.Node(i + 1);
        if (trsf) p.Transform(trsf);
        pos.set([p.X(), p.Y(), p.Z()], i * 3);
        p.delete();
      }
      const flip = face.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
      const idx = new Uint32Array(nt * 3);
      const nrm = new Float64Array(nv * 3);
      for (let i = 0; i < nt; i++) {
        const k = tri.Triangle(i + 1);
        const a = k.Value(1) - 1;
        const b = k.Value(flip ? 3 : 2) - 1;
        const c = k.Value(flip ? 2 : 3) - 1;
        k.delete();
        idx.set([a, b, c], i * 3);
        const e = [0, 1, 2].map((j) => pos[b * 3 + j] - pos[a * 3 + j]);
        const f = [0, 1, 2].map((j) => pos[c * 3 + j] - pos[a * 3 + j]);
        const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
        for (const v of [a, b, c]) for (let j = 0; j < 3; j++) nrm[v * 3 + j] += n[j];
      }
      const n8 = new Int8Array(nv * 3);
      for (let i = 0; i < nv; i++) {
        const len = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]) || 1;
        for (let j = 0; j < 3; j++) n8[i * 3 + j] = Math.round((nrm[i * 3 + j] / len) * 127);
      }
      return { pos, n8, idx, nv, nt };
    } finally {
      h.delete();
      loc.delete();
    }
  }

  // Returns the same CADM v2 mesh layout and face metadata as the desktop server.
  mesh(quality, report = () => {}) {
    const t0 = Date.now();
    const [lin, ang] = QUALITY[quality] || QUALITY.medium;
    report(55, 'Meshing geometry...');
    new this.oc.BRepMesh_IncrementalMesh_2(this.shape, lin, false, ang, false).delete();
    const n = this.map.Extent();
    const parts = [];
    const faces = {};
    let [nv, nt, skipped] = [0, 0, 0];
    for (let i = 1; i <= n; i++) {
      if (i % 200 === 0 || i === n) report(70 + Math.round((25 * i) / n), `Extracting faces ${i} / ${n}...`);
      const face = this.face(i);
      const t = this.triangles(face);
      faces[i] = { type: 'freeform', description: `face #${i}` };
      if (t) {
        try { faces[i] = this.faceInfo(face); } catch { /* keep the generic entry */ }
        parts.push({ i, vOff: nv, tOff: nt, ...t });
        nv += t.nv;
        nt += t.nt;
      } else skipped++;
      face.delete();
    }
    const size = 24 + nv * 12 + nv * 3 + nt * 12 + parts.length * 20;
    const buf = new ArrayBuffer(size);
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    u8.set([67, 65, 68, 77]); // "CADM"
    [2, nv, nt, parts.length, 0].forEach((v, k) => dv.setUint32(4 + k * 4, v, true));
    const oN = 24 + nv * 12;
    const oI = oN + nv * 3;
    const oR = oI + nt * 12;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    parts.forEach((p, k) => {
      u8.set(new Uint8Array(p.pos.buffer), 24 + p.vOff * 12);
      u8.set(new Uint8Array(p.n8.buffer), oN + p.vOff * 3);
      for (let j = 0; j < p.idx.length; j++) p.idx[j] += p.vOff;
      u8.set(new Uint8Array(p.idx.buffer), oI + p.tOff * 12);
      [p.i, p.vOff, p.nv, p.tOff, p.nt].forEach((v, j) => dv.setUint32(oR + k * 20 + j * 4, v, true));
      for (let j = 0; j < p.pos.length; j++) {
        if (p.pos[j] < min[j % 3]) min[j % 3] = p.pos[j];
        if (p.pos[j] > max[j % 3]) max[j % 3] = p.pos[j];
      }
    });
    const total = ((Date.now() - (this.t0 || t0)) / 1000).toFixed(1);
    this.t0 = null;
    return { buf, meta: { quality, n_faces: n, n_verts: nv, n_tris: nt, skipped_faces: skipped, mesh_bytes: size,
      bounds: { min, max }, timings: { total_s: total }, faces } };
  }

  modelSignature(face) {
    const { oc } = this;
    const T = oc.GeomAbs_SurfaceType;
    const s = new oc.BRepAdaptor_Surface_2(face, true);
    const t = s.GetType();
    let [type, radius] = ['FREEFORM', null];
    if (t === T.GeomAbs_Plane) type = 'PLANE';
    else if (t === T.GeomAbs_Cylinder) [type, radius] = ['CYLINDRICAL_SURFACE', s.Cylinder().Radius()];
    else if (t === T.GeomAbs_Cone) type = 'CONICAL_SURFACE';
    else if (t === T.GeomAbs_Sphere) [type, radius] = ['SPHERICAL_SURFACE', s.Sphere().Radius()];
    else if (t === T.GeomAbs_Torus) type = 'TOROIDAL_SURFACE';
    s.delete();
    const pts = [];
    const ex = new oc.TopExp_Explorer_2(face, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next()) {
      const p = oc.BRep_Tool.Pnt(oc.TopoDS.Vertex_1(ex.Current()));
      pts.push([p.X(), p.Y(), p.Z()]);
      p.delete();
    }
    ex.delete();
    return makeSignature(type, radius, pts);
  }

  exportAp242(links, datums, report = () => {}) {
    const { oc } = this;
    const X = oc.XCAFDimTolObjects_DimensionType;
    report(20, 'Building AP242 document...');
    const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString_2('MDTV-XCAF', true));
    const hDoc = new oc.Handle_TDocStd_Document_2(doc);
    oc.XCAFApp_Application.GetApplication().get().InitDocument(new oc.Handle_CDM_Document_2(doc));
    const main = doc.Main();
    const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(main).get();
    const dimTol = oc.XCAFDoc_DocumentTool.DimTolTool(main).get();
    const root = shapeTool.AddShape(this.shape, false, false);
    const n = this.map.Extent();
    const valid = (ids) => (ids || []).map(Number).filter((i) => i >= 1 && i <= n);
    const labels = new Map();
    const seq = (ids) => {
      const q = new oc.TDF_LabelSequence_1();
      for (const i of ids) {
        if (!labels.has(i)) labels.set(i, shapeTool.AddSubShape_1(root, this.map.FindKey(i)));
        q.Append_1(labels.get(i));
      }
      return q;
    };
    const notes = [];
    const counts = { dims: 0, datums: 0, gdt: 0 };
    for (const letter of Object.keys(datums).sort()) {
      const fs = valid(datums[letter].faces);
      if (!fs.length) { notes.push(`Datum ${letter}: no usable faces, skipped`); continue; }
      const label = dimTol.AddDatum_2();
      const obj = new oc.XCAFDimTolObjects_DatumObject_1();
      obj.SetName(new oc.Handle_TCollection_HAsciiString_2(new oc.TCollection_HAsciiString_2(letter)));
      oc.XCAFDoc_Datum.Set_2(label).get().SetObject(new oc.Handle_XCAFDimTolObjects_DatumObject_2(obj));
      dimTol.SetDatum_1(seq(fs), label);
      counts.datums++;
    }
    const gdt = [];
    const addDim = (type, value, tolText, from, to) => {
      const label = dimTol.AddDimension();
      const obj = new oc.XCAFDimTolObjects_DimensionObject_1();
      obj.SetType(type);
      obj.SetValue(value);
      const tol = parseToleranceStrict(tolText);
      if (tol) { obj.SetLowerTolValue(-tol[0]); obj.SetUpperTolValue(tol[1]); }
      oc.XCAFDoc_Dimension.Set(label).get().SetObject(new oc.Handle_XCAFDimTolObjects_DimensionObject_2(obj));
      dimTol.SetDimension_1(seq(from), seq(to), label);
      counts.dims++;
    };
    for (const b of Object.keys(links).map(Number).sort((p, q) => p - q)) {
      const L = links[b];
      const fs = valid(L.faces);
      const nom = toFloat(L.nominal);
      if (!fs.length) notes.push(`Balloon ${b}: no usable faces, skipped`);
      else if (L.callout === 'gdt') gdt.push({ b, fs, g: L.gdt || {} });
      else if (L.callout === 'distance') {
        const to = valid(L.faces2);
        if (!to.length || nom === null) notes.push(`Balloon ${b}: a distance needs TO faces and a numeric nominal, skipped`);
        else addDim(X.XCAFDimTolObjects_DimensionType_Location_LinearDistance, nom, L.tolerance, fs, to);
      } else if (!['diameter', 'radius'].includes(L.dim_type) || nom === null) {
        notes.push(`Balloon ${b}: this size type is not exported`);
      } else {
        addDim(L.dim_type === 'diameter' ? X.XCAFDimTolObjects_DimensionType_Size_Diameter
          : X.XCAFDimTolObjects_DimensionType_Size_Radius, nom, L.tolerance, fs, []);
      }
    }
    report(50, 'Writing AP242 STEP file...');
    const w = new oc.STEPCAFControl_Writer_1();
    w.SetDimTolMode(true);
    w.SetColorMode(true);
    w.SetNameMode(true);
    if (!w.Transfer_1(hDoc, oc.STEPControl_StepModelType.STEPControl_AsIs, null, this.progress())) throw new Error('OpenCascade could not prepare the export');
    if (w.Write('/out.stp') !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new Error('OpenCascade could not write the export');
    w.delete();
    let text = new TextDecoder('latin1').decode(oc.FS.readFile('/out.stp'));
    oc.FS.unlink('/out.stp');
    if (gdt.length) {
      report(75, `Adding ${gdt.length} GD&T frame(s)...`);
      try {
        // STEP writes faces in explorer order, which decides ties between identical-looking faces.
        const order = [];
        const at = new Map();
        const ex = new oc.TopExp_Explorer_2(this.shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
        for (; ex.More(); ex.Next()) {
          const i = this.map.FindIndex(ex.Current());
          if (i && !at.has(i)) { at.set(i, order.length); order.push(i); }
        }
        ex.delete();
        const sigs = order.map((i) => this.modelSignature(this.face(i)));
        text = injectGdt(text, sigs, gdt.map(({ fs, g }) => ({
          kind: g.kind, value: toFloat(g.value) ?? NaN, positions: fs.map((i) => at.get(i)), datums: g.refs, dia: g.dia, mod: g.mod,
        })));
        counts.gdt = gdt.length;
      } catch (e) {
        notes.push(`GD&T frames were NOT exported (${gdt.length}): ${errorText(e)}`);
      }
    }
    return { text, notes, counts };
  }
}

export function errorText(e) {
  if (typeof e === 'number') return 'the CAD engine could not process this geometry';
  const m = String(e?.message ?? e);
  return /memory|Aborted|OOM|allocation/i.test(m) ? 'the browser ran out of memory; this model is too large for the web version' : m;
}
