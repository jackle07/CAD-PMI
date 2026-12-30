// Browser port of pmi_inject.py: adds GD&T frames to an AP242 STEP file as text.
import { parseToleranceStrict, toFloat } from './project-core.js';

const GT_KINDS = {
  straightness: ['STRAIGHTNESS_TOLERANCE', 'none'], flatness: ['FLATNESS_TOLERANCE', 'none'],
  circularity: ['ROUNDNESS_TOLERANCE', 'none'], cylindricity: ['CYLINDRICITY_TOLERANCE', 'none'],
  position: ['POSITION_TOLERANCE', 'optional'], line_profile: ['LINE_PROFILE_TOLERANCE', 'optional'],
  surface_profile: ['SURFACE_PROFILE_TOLERANCE', 'optional'], angularity: ['ANGULARITY_TOLERANCE', 'required'],
  perpendicularity: ['PERPENDICULARITY_TOLERANCE', 'required'], parallelism: ['PARALLELISM_TOLERANCE', 'required'],
  concentricity: ['CONCENTRICITY_TOLERANCE', 'required'], coaxiality: ['COAXIALITY_TOLERANCE', 'required'],
  symmetry: ['SYMMETRY_TOLERANCE', 'required'], circular_runout: ['CIRCULAR_RUNOUT_TOLERANCE', 'required'],
  total_runout: ['TOTAL_RUNOUT_TOLERANCE', 'required'],
};
const MODIFIERS = {
  M: 'MAXIMUM_MATERIAL_REQUIREMENT', L: 'LEAST_MATERIAL_REQUIREMENT', F: 'FREE_STATE', T: 'TANGENT_PLANE',
};
const ANALYTIC = ['PLANE', 'CYLINDRICAL_SURFACE', 'CONICAL_SURFACE', 'SPHERICAL_SURFACE', 'TOROIDAL_SURFACE'];
const FACE_RE = /^#(\d+)\s*=\s*ADVANCED_FACE\(\s*'[^']*'\s*,\s*\([#\d,\s]*\)\s*,\s*#(\d+)\s*,\s*\.[TF]\.\s*\)\s*;/gm;
const refsOf = (s) => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));

export function stepReal(v) {
  let s = String(Number(v)).toUpperCase();
  if (!s.includes('.')) s = s.includes('E') ? s.replace('E', '.E') : `${s}.`;
  return s;
}

function buildIndex(text) {
  const pos = new Map();
  let maxId = 0;
  for (const m of text.matchAll(/^#(\d+)\s*=/gm)) {
    const id = Number(m[1]);
    pos.set(id, m.index);
    if (id > maxId) maxId = id;
  }
  const body = (id) => {
    const start = pos.get(id);
    if (start === undefined) return '';
    const s = text.slice(start, text.indexOf(';', start));
    return s.slice(s.indexOf('=') + 1).split(/\s+/).filter(Boolean).join(' ');
  };
  return { maxId, body };
}

export function makeSignature(type, radius, vertices) {
  const cls = ANALYTIC.includes(type) ? type : 'FREEFORM';
  const rad = radius !== null && radius !== undefined && (cls === 'CYLINDRICAL_SURFACE' || cls === 'SPHERICAL_SURFACE')
    ? Number(radius).toFixed(3) : '';
  const fix = (c) => { const s = Number(c).toFixed(3); return s === '-0.000' ? '0.000' : s; };
  const verts = [...new Set(vertices.map((v) => v.map(fix).join(',')))].sort();
  return { cls: `${cls}|${rad}`, verts, key: `${cls}|${rad}|${verts.join(';')}` };
}

function scanFaces(text, idx) {
  return [...text.matchAll(FACE_RE)].map((m) => {
    const id = Number(m[1]);
    const sb = idx.body(Number(m[2]));
    const type = sb.split('(')[0].trim();
    const rm = /^(?:CYLINDRICAL_SURFACE|SPHERICAL_SURFACE)\('[^']*',#\d+,([-0-9.E+]+)/.exec(sb);
    const verts = [];
    const bounds = /^ADVANCED_FACE\('[^']*',\(([^)]*)\)/.exec(idx.body(id));
    for (const b of refsOf(bounds ? bounds[1] : '')) {
      const loop = refsOf(idx.body(b))[0];
      if (loop === undefined) continue;
      const lb = idx.body(loop);
      let vids = [];
      if (lb.startsWith('VERTEX_LOOP')) vids = refsOf(lb).slice(0, 1);
      else {
        for (const oe of refsOf(lb.slice(lb.indexOf('(')))) {
          const ec = refsOf(idx.body(oe))[0];
          if (ec !== undefined) vids.push(...refsOf(idx.body(ec)).slice(0, 2));
        }
      }
      for (const v of vids) {
        const cp = refsOf(idx.body(v))[0];
        const c = cp === undefined ? null : /\(([^()]*)\)\s*\)?$/.exec(idx.body(cp));
        if (c) verts.push(c[1].split(','));
      }
    }
    return { id, sig: makeSignature(type, rm ? Number(rm[1]) : null, verts) };
  });
}

const push = (map, key, v) => { const a = map.get(key); if (a) a.push(v); else map.set(key, [v]); };
const isSubset = (small, big) => { const s = new Set(big); return small.every((v) => s.has(v)); };

// Maps model face positions to ADVANCED_FACE ids. Never guesses: a face with no clear match is a problem.
function matchFaces(fileFaces, modelSigs, wanted) {
  const bySig = new Map();
  const modelBySig = new Map();
  const fileByCls = new Map();
  const modelByCls = new Map();
  fileFaces.forEach((f) => { push(bySig, f.sig.key, f.id); push(fileByCls, f.sig.cls, f); });
  modelSigs.forEach((s, p) => { push(modelBySig, s.key, p); push(modelByCls, s.cls, p); });
  const cands = (s) => (fileByCls.get(s.cls) || [])
    .filter((f) => f.sig.verts.length && s.verts.length - f.sig.verts.length <= 2 && isSubset(f.sig.verts, s.verts))
    .map((f) => f.id);
  const mapping = new Map();
  const problems = [];
  for (const p of wanted) {
    const s = modelSigs[p];
    const fids = bySig.get(s.key) || [];
    const mps = modelBySig.get(s.key);
    if (fids.length && fids.length === mps.length) { mapping.set(p, fids[mps.indexOf(p)]); continue; }
    if (fids.length) { problems.push(`face ${p + 1}: ${mps.length} model faces but ${fids.length} file faces share its shape`); continue; }
    const c = cands(s);
    if (c.length === 1) { mapping.set(p, c[0]); continue; }
    if (c.length) {
      const peers = modelByCls.get(s.cls).filter((q) => !bySig.has(modelSigs[q].key) && cands(modelSigs[q]).join() === c.join());
      if (peers.length === c.length) { mapping.set(p, c[peers.indexOf(p)]); continue; }
    }
    problems.push(`face ${p + 1}: ${c.length} candidate faces in the file`);
  }
  return { mapping, problems };
}

export const stepText = (s) => `'${[...String(s)].map((c) => {
  if (c === "'") return "''";
  if (c === '\\') return '\\\\';
  const n = c.codePointAt(0);
  if (n >= 32 && n < 127) return c;
  return [...Array(c.length).keys()].map((i) => `\\X2\\${c.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}\\X0\\`).join('');
}).join('')}'`;

// Writes one feature control frame. ctx: { add, pds, mm, datumIds }, faces: [{ id, rep }].
function writeTolerance({ add, pds, mm, datumIds }, t, faces) {
  if (!GT_KINDS[t.kind]) throw new Error(`unknown tolerance kind ${t.kind}`);
  const [ent, mode] = GT_KINDS[t.kind];
  const refs = (t.datums || []).filter(Boolean);
  if (!Number.isFinite(t.value)) throw new Error(`${t.kind}: tolerance value is not a number`);
  if (mode === 'none' && refs.length) throw new Error(`${t.kind} does not take datum references`);
  if (mode === 'required' && !refs.length) throw new Error(`${t.kind} needs at least one datum reference`);
  for (const r of refs) if (!datumIds[r]) throw new Error(`${t.kind}: datum ${r} is not in the file`);
  const mods = MODIFIERS[t.mod] ? [`.${MODIFIERS[t.mod]}.`] : [];
  const asp = writeAspect(add, pds, faces);
  const mag = add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${stepReal(t.value)}),#${mm})`);
  const name = stepText(t.name || '');
  let gt;
  if (refs.length || mods.length) {
    const parts = [`GEOMETRIC_TOLERANCE(${name},'',#${mag},#${asp})`, `${ent}()`];
    if (refs.length) {
      const comps = refs.map((r) => `#${add(`DATUM_REFERENCE_COMPARTMENT('','',#${pds},.F.,#${datumIds[r]},$)`)}`);
      const ds = add(`DATUM_SYSTEM('','',#${pds},.F.,(${comps.join(',')}))`);
      parts.push(`GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#${ds}))`);
    }
    if (mods.length) parts.push(`GEOMETRIC_TOLERANCE_WITH_MODIFIERS((${mods.join(',')}))`);
    gt = add(`( ${parts.sort().join(' ')} )`);
  } else gt = add(`${ent}(${name},'',#${mag},#${asp})`);
  if (t.dia) {
    const form = add("TOLERANCE_ZONE_FORM('cylindrical or circular')");
    add(`TOLERANCE_ZONE('','',#${pds},.F.,(#${gt}),#${form})`);
  }
  return { id: gt, aspects: [asp] };
}

// Ties a feature to one or more faces of the model.
function writeAspect(add, pds, faces, single = 'SHAPE_ASPECT') {
  const one = (f, type) => {
    const sa = add(`${type}(${stepText(f.name || '')},'',#${pds},.T.)`);
    add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#${sa},#${f.rep},#${f.id})`);
    return sa;
  };
  if (faces.length === 1) return one(faces[0], single);
  const all = add(single === 'DATUM_FEATURE'
    ? `( COMPOSITE_SHAPE_ASPECT() DATUM_FEATURE() SHAPE_ASPECT('','',#${pds},.T.) )` : `COMPOSITE_SHAPE_ASPECT('','',#${pds},.T.)`);
  for (const f of faces) {
    const sa = one(f, 'SHAPE_ASPECT');
    add(`SHAPE_ASPECT_RELATIONSHIP('',$,#${all},#${sa})`);
  }
  return all;
}

// Writes datums, dimensions and tolerances as new entities, starting at number `next`.
// faceOf(i) gives { id, rep } of model face i in the STEP file.
// dims: what a position, distance or angle is measured between, by callout key (dimensionOf in project-model.js).
// root (the part's SHAPE_REPRESENTATION) and scale (file length units per millimetre) are needed for the origin of X, Y and Z positions.
// names: the user's name of each characteristic, by callout key.
export function writePmi({ links, extra = {}, dims = {}, names = {}, datums, faceOf, pds, ctx, root, scale = 1, next }) {
  const lines = [];
  const add = (s) => { lines.push(`#${next} = ${s};`); return next++; };
  const notes = [];
  const counts = { dims: 0, datums: 0, gdt: 0 };
  const written = new Map(); // "b12", "dA" or "cC3" -> { id, aspects }
  const facesOf = (ids) => [...new Map((ids || []).map(faceOf).filter(Boolean).map((f) => [f.id, f])).values()];
  const mm = add('( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )');
  const datumIds = {};
  for (const letter of Object.keys(datums).sort()) {
    const faces = facesOf(datums[letter].faces);
    if (!faces.length) { notes.push(`Datum ${letter}: no usable faces, skipped`); continue; }
    const feature = writeAspect(add, pds, faces, 'DATUM_FEATURE');
    datumIds[letter] = add(`DATUM('','',#${pds},.F.,'${letter}')`);
    add(`SHAPE_ASPECT_RELATIONSHIP('',$,#${feature},#${datumIds[letter]})`);
    written.set(`d${letter}`, { id: feature, aspects: [feature] });
    counts.datums++;
  }
  // A characteristic's name goes where AP242 has room for it: the name of a tolerance or distance, the description of
  // an angle, and an ID on each. IDs must be unique.
  const used = new Set();
  const label = (key, id) => {
    if (!names[key]) return;
    let name = names[key];
    for (let i = 2; used.has(name); i++) name = `${names[key]}_${i}`;
    used.add(name);
    add(`ID_ATTRIBUTE(${stepText(name)},#${id})`);
  };
  // MiCAT Planner shows the name of a distance, so it carries the user's name. The type word the standard asks for there
  // moves to the description. Without a name it stays where it belongs.
  const distance = (key) => (names[key] ? `${stepText(names[key])},'linear distance'` : "'linear distance',$");
  const about = (key) => (names[key] ? stepText(names[key]) : '$');
  let deg = 0;
  const degrees = () => {
    if (!deg) {
      const rad = add('( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )');
      const one = add(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${stepReal(Math.PI / 180)}),#${rad})`);
      deg = add(`( CONVERSION_BASED_UNIT('DEGREE',#${one}) NAMED_UNIT(#${add('DIMENSIONAL_EXPONENTS(0.,0.,0.,0.,0.,0.,0.)')}) PLANE_ANGLE_UNIT() )`);
    }
    return deg;
  };
  const angular = (key, nominal, tolText, entity, aspects) => {
    const unit = degrees();
    const v = add(`( MEASURE_REPRESENTATION_ITEM() MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${stepReal(nominal)}),#${unit}) PLANE_ANGLE_MEASURE_WITH_UNIT() REPRESENTATION_ITEM('nominal value') )`);
    finish(key, v, tolText, entity, aspects, (t) => add(`PLANE_ANGLE_MEASURE_WITH_UNIT(PLANE_ANGLE_MEASURE(${stepReal(t)}),#${unit})`));
  };
  const which = (angle) => `.${angle < 90 ? 'SMALL' : angle > 90 ? 'LARGE' : 'EQUAL'}.`;
  // The direction a dimension is measured in: the x axis of a placement named 'orientation' (recommended practice 5.1.3).
  const orientation = (dir) => {
    const side = Math.abs(dir[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    const z = [dir[1] * side[2] - dir[2] * side[1], dir[2] * side[0] - dir[0] * side[2], dir[0] * side[1] - dir[1] * side[0]];
    const l = Math.hypot(...z);
    const d = (p) => add(`DIRECTION('',(${p.map((x) => stepReal(Math.abs(x) < 1e-12 ? 0 : x)).join(',')}))`);
    return add(`AXIS2_PLACEMENT_3D('orientation',#${add("CARTESIAN_POINT('',(0.,0.,0.))")},#${d(z.map((x) => x / l))},#${d(dir)})`);
  };
  const origins = new Map(); // the zero points of coordinate systems, as supplemental geometry
  const origin = (p) => {
    const k = p.map((x) => x.toFixed(6)).join();
    if (!origins.has(k)) {
      const pt = add(`CARTESIAN_POINT('origin',(${p.map((x) => stepReal(Math.abs(x) < 1e-9 ? 0 : x * scale)).join(',')}))`);
      const rep = add(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION('supplemental geometry',(#${pt}),#${ctx})`);
      add(`CONSTRUCTIVE_GEOMETRY_REPRESENTATION_RELATIONSHIP('supplemental geometry','',#${root},#${rep})`);
      const sa = add(`DERIVED_SHAPE_ASPECT('origin','',#${pds},.F.)`); // readers look for a point only behind a derived aspect
      add(`SHAPE_ASPECT_DERIVING_RELATIONSHIP('','',#${sa},#${add(`SHAPE_ASPECT('part','',#${pds},.T.)`)})`);
      add(`GEOMETRIC_ITEM_SPECIFIC_USAGE('','',#${sa},#${rep},#${pt})`);
      origins.set(k, sa);
    }
    return origins.get(k);
  };
  const dimension = (key, nominal, tolText, entity, aspects, dir = null) => {
    const v = add(`( LENGTH_MEASURE_WITH_UNIT() MEASURE_REPRESENTATION_ITEM() MEASURE_WITH_UNIT(POSITIVE_LENGTH_MEASURE(${stepReal(nominal)}),#${mm}) REPRESENTATION_ITEM('nominal value') )`);
    finish(key, v, tolText, entity, aspects, (t) => add(`LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(${stepReal(t)}),#${mm})`), dir);
  };
  const finish = (key, v, tolText, entity, aspects, limit, dir = null) => {
    const rep = add(`SHAPE_DIMENSION_REPRESENTATION('',(#${v}${dir ? `,#${orientation(dir)}` : ''}),#${ctx})`);
    const dim = add(entity);
    add(`DIMENSIONAL_CHARACTERISTIC_REPRESENTATION(#${dim},#${rep})`);
    const tol = Array.isArray(tolText) ? tolText : parseToleranceStrict(tolText); // [below, above]
    if (tol) {
      const [lo, hi] = [0 - tol[0], tol[1]].map(limit);
      add(`PLUS_MINUS_TOLERANCE(#${add(`TOLERANCE_VALUE(#${lo},#${hi})`)},#${dim})`);
    }
    label(key, dim);
    written.set(key, { id: dim, aspects });
    counts.dims++;
  };
  const all = [...Object.keys(links).map(Number).sort((p, q) => p - q).map((b) => [`b${b}`, `Balloon ${b}`, links[b]]),
    ...Object.entries(extra).map(([id, L]) => [`c${id}`, L.name, L])];
  for (const [key, who, L] of all) {
    const faces = facesOf(L.faces);
    const nominal = toFloat(L.nominal);
    const dim = dims[key];
    const only = (why) => notes.push(`${who}: only the visible callout is in the file, not the value as data${why ? ` (${why})` : ''}`);
    if (!faces.length) notes.push(`${who}: no usable faces, skipped`);
    else if (L.callout === 'gdt') {
      const g = L.gdt || {};
      try {
        written.set(key, writeTolerance({ add, pds, mm, datumIds },
          { kind: g.kind, value: toFloat(g.value) ?? NaN, datums: g.refs, dia: g.dia, mod: g.mod, name: names[key] }, faces));
        label(key, written.get(key).id);
        counts.gdt++;
      } catch (e) { notes.push(`${who}: not exported, ${e.message}`); }
    } else if (L.callout === 'distance') {
      const to = facesOf(L.faces2);
      if (!to.length || nominal === null) { notes.push(`${who}: a distance needs TO faces and a numeric nominal, skipped`); continue; }
      const [p, q] = [writeAspect(add, pds, faces), writeAspect(add, pds, to)];
      dimension(key, nominal, L.tolerance, `DIMENSIONAL_LOCATION(${distance(key)},#${p},#${q})`, [p, q], dim?.fixed ? dim.dir : null);
    } else if (dim?.type === 'cone') {
      if (!(nominal > 0)) { only('type the angle'); continue; }
      const a = writeAspect(add, pds, faces);
      angular(key, nominal, L.tolerance, `ANGULAR_SIZE(#${a},'',${which(nominal)})`, [a]);
    } else if (L.dim_type === 'angle') {
      const sides = dim?.ends ? dim.ends.map((e) => (e.made ? [] : facesOf(e.faces))) : faces.length === 2 ? faces.map((f) => [f]) : [[], []];
      if (!(nominal > 0)) only('type the angle');
      else if (sides.some((s) => !s.length)) only('it uses a constructed feature');
      else {
        const [p, q] = sides.map((s) => writeAspect(add, pds, s));
        angular(key, nominal, L.tolerance, `ANGULAR_LOCATION('',${about(key)},#${p},#${q},${which(nominal)})`, [p, q]);
      }
    } else if (['x', 'y', 'z'].includes(dim?.kind)) { // a distance from the origin, measured along the axis
      if (!nominal) only('STEP cannot hold a distance of 0');
      else if (dim.ends[1].made) only('it uses a constructed feature');
      else {
        const [o, p] = [origin(dim.ends[0].p), writeAspect(add, pds, faces)];
        const tol = nominal < 0 && parseToleranceStrict(L.tolerance); // on the minus side the direction turns round, and so do the limits
        dimension(key, Math.abs(nominal), tol ? [tol[1], tol[0]] : L.tolerance, `DIMENSIONAL_LOCATION(${distance(key)},#${o},#${p})`, [o, p], nominal < 0 ? dim.dir.map((x) => 0 - x) : dim.dir);
      }
    } else if (!['diameter', 'radius'].includes(L.dim_type) || nominal === null) only(nominal === null ? 'type the nominal' : '');
    else {
      const a = writeAspect(add, pds, faces);
      dimension(key, nominal, L.tolerance, `DIMENSIONAL_SIZE(#${a},'${L.dim_type}')`, [a]);
    }
  }
  return { lines, next, notes, counts, written };
}

// specs: [{kind, value, positions, datums, dia, mod}], positions index into modelSigs.
export function injectGdt(text, modelSigs, specs) {
  const idx = buildIndex(text);
  const fileFaces = scanFaces(text, idx);
  const wanted = [...new Set(specs.flatMap((t) => t.positions))].sort((a, b) => a - b);
  const { mapping, problems } = matchFaces(fileFaces, modelSigs, wanted);
  if (problems.length) throw new Error(`${problems.length} GD&T face(s) could not be matched: ${problems.slice(0, 4).join('; ')}`);

  const sdr = /^#\d+\s*=\s*SHAPE_DEFINITION_REPRESENTATION\(\s*#(\d+)\s*,\s*#(\d+)\s*\)/m.exec(text);
  const unit = /^#(\d+)\s*=\s*\(\s*LENGTH_UNIT\(\)\s*NAMED_UNIT\(\*\)\s*SI_UNIT\(\.MILLI\.,\.METRE\.\)\s*\)/m.exec(text);
  if (!sdr) throw new Error('SHAPE_DEFINITION_REPRESENTATION not found in the STEP file');
  if (!unit) throw new Error('millimetre length unit not found in the STEP file');
  const [pds, srep, mm] = [sdr[1], sdr[2], unit[1]];
  const datumIds = {};
  for (const m of text.matchAll(/^#(\d+)\s*=\s*DATUM\('[^']*','[^']*',#\d+,\.[TF]\.,'([^']*)'\)/gm)) datumIds[m[2]] = m[1];

  let next = idx.maxId + 1;
  const lines = [];
  const add = (s) => { lines.push(`#${next} = ${s};`); return next++; };
  for (const t of specs) {
    const faces = [...new Set(t.positions.map((p) => mapping.get(p)))].map((id) => ({ id, rep: srep }));
    writeTolerance({ add, pds, mm, datumIds }, t, faces);
  }
  const end = text.lastIndexOf('ENDSEC;');
  return `${text.slice(0, end)}${lines.join('\n')}\n${text.slice(end)}`;
}
