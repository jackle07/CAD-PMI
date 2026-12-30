// Writes features and measuring paths into the STEP file as named curves and points next to the part, so that
// other CAD and CMM software can select them. Circles stay true circles. Every item is one curve set that
// carries the feature's name, on the layer "Features" or "Measuring paths".
import { add as plus, cross, dot, len as norm, perp, sub, unit } from './project-model.js';
import { stepReal, stepText } from './pmi-inject.js';

const real = (v) => stepReal(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(7)));

// A closed path with all points on one circle, as { p, d, r }, or null.
export function circleOf(pts) {
  const list = norm(sub(pts[0], pts.at(-1))) < 1e-6 ? pts.slice(0, -1) : pts;
  if (list.length < 12) return null;
  const p = list.reduce((s, q) => plus(s, q, 1 / list.length), [0, 0, 0]);
  const r = norm(sub(list[0], p));
  if (r < 1e-6) return null;
  const n = cross(sub(list[0], p), sub(list[Math.floor(list.length / 4)], p));
  if (norm(n) < 1e-9) return null;
  const d = unit(n);
  const tol = Math.max(1e-4, r * 1e-5);
  return list.every((q) => Math.abs(norm(sub(q, p)) - r) < tol && Math.abs(dot(sub(q, p), d)) < tol) ? { p, d, r } : null;
}

const corners = (g, half) => { const u = perp(g.d); const v = cross(g.d, u); return [[1, 1], [1, -1], [-1, -1], [-1, 1], [1, 1]].map(([a, b]) => plus(plus(g.p, u, a * half), v, b * half)); };

// pmi: { lines, next }. data: { features, paths } from resolveProject. scale: file length units per millimetre.
export function writeFeatures(pmi, { features, paths }, { root, ctx, scale }) {
  const add = (s) => { pmi.lines.push(`#${pmi.next} = ${s};`); return `#${pmi.next++}`; };
  let label = "''"; // the feature's name, also on each curve, because programs look for it in different places
  const len = (v) => real(v * scale);
  const pt = (p, name = "''") => add(`CARTESIAN_POINT(${name},(${p.map(len).join(',')}))`);
  const dir = (d) => add(`DIRECTION('',(${d.map(real).join(',')}))`);
  const place = (p, d, u = perp(d)) => add(`AXIS2_PLACEMENT_3D('',${pt(p)},${dir(d)},${dir(u)})`);
  const trim = (curve, a, b) => add(`TRIMMED_CURVE(${label},${curve},(PARAMETER_VALUE(${real(a)})),(PARAMETER_VALUE(${real(b)})),.T.,.PARAMETER.)`);
  const arc = (curve, a, b) => add(`TRIMMED_CURVE(${label},${curve},(${pt(a)}),(${pt(b)}),.T.,.CARTESIAN.)`); // by points, because files may use degrees or radians
  const line = (a, b) => { const l = norm(sub(b, a)); return trim(add(`LINE('',${pt(a)},${add(`VECTOR('',${dir(unit(sub(b, a)))},${len(1)})`)})`), 0, l); };
  const circle = (p, d, r) => add(`CIRCLE(${label},${place(p, d)},${len(r)})`);
  const poly = (pts) => (pts.length === 2 ? line(...pts) : add(`POLYLINE(${label},(${pts.map((q) => pt(q)).join(',')}))`));
  const closed = (pts) => (norm(sub(pts[0], pts.at(-1))) < 1e-6 ? pts : [...pts, pts[0]]);
  const shape = {
    circle: (g) => [circle(g.p, g.d, g.r)],
    ellipse: (g) => [add(`ELLIPSE(${label},${place(g.p, g.d, g.u)},${len(g.r)},${len(g.r2)})`)],
    line: (g) => [line(g.a, g.b)],
    plane: (g) => { const c = corners(g, (g.size || 30) / 2.6); return c.slice(1).map((q, i) => line(c[i], q)); },
    cylinder: (g) => [line(plus(g.p, g.d, g.h0), plus(g.p, g.d, g.h1))],
    slot: (g) => {
      const v = cross(g.d, g.u); const k = (g.length - g.width) / 2; const w = g.width / 2;
      const end = (e) => add(`CIRCLE(${label},${place(plus(g.p, g.u, e * k), g.d, v.map((x) => -e * x))},${len(w)})`);
      const at = (a, b) => plus(plus(g.p, g.u, a * k), v, b * w);
      return [arc(end(1), at(1, -1), at(1, 1)), line(at(1, 1), at(-1, 1)), arc(end(-1), at(-1, 1), at(-1, -1)), line(at(-1, -1), at(1, -1))];
    },
    curve: (g) => [poly(g.closed ? closed(g.pts) : g.pts)],
  };
  shape.cone = shape.cylinder;
  const notes = [];
  const set = (name, make) => {
    const [n, l] = [pmi.next, pmi.lines.length];
    label = stepText(name);
    try { return add(`GEOMETRIC_CURVE_SET(${label},(${make().join(',')}))`); } catch (e) {
      pmi.next = n; pmi.lines.length = l; // take back what was half written
      notes.push(`${name}: not added as geometry, ${e.message}`);
      return null;
    }
  };
  const featureSets = features.map((f) => set(f.name, () => (shape[f.geometry.kind] ? shape[f.geometry.kind](f.geometry) : [pt(f.geometry.p, label)]))).filter(Boolean);
  const pathSets = paths.map((p) => set(p.name, () => {
    if (p.polyline.length === 1) return [pt(p.polyline[0], label)];
    const c = p.closed && circleOf(p.polyline);
    return [c ? circle(c.p, c.d, c.r) : poly(p.closed ? closed(p.polyline) : p.polyline)];
  })).filter(Boolean);
  if (featureSets.length + pathSets.length) {
    const rep = add(`GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('Features and measuring paths',(${[place([0, 0, 0], [0, 0, 1], [1, 0, 0]), ...featureSets, ...pathSets].join(',')}),#${ctx})`);
    add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${root},${rep})`);
    if (featureSets.length) add(`PRESENTATION_LAYER_ASSIGNMENT('Features','',(${featureSets.join(',')}))`);
    if (pathSets.length) add(`PRESENTATION_LAYER_ASSIGNMENT('Measuring paths','',(${pathSets.join(',')}))`);
  }
  return { counts: { features: featureSets.length, paths: pathSets.length }, notes };
}
