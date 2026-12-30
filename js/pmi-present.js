// Writes visible PMI into an AP242 STEP file: tessellated callouts with leader lines, their links to the
// dimensions, tolerances, datums and faces, and saved views. Structure follows the MBx-IF recommended
// practices for PMI (v4.1, sections 8.2, 9.3 and 9.4).
import { frameOf, to3d } from './pmi-layout.js';
import { stepReal } from './pmi-inject.js';

const stepText = (s) => `'${[...String(s)].map((c) => {
  if (c === "'") return "''";
  if (c === '\\') return '\\\\';
  const n = c.codePointAt(0);
  if (n >= 32 && n < 127) return c;
  return [...Array(c.length).keys()].map((i) => `\\X2\\${c.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')}\\X0\\`).join('');
}).join('')}'`;
const num = (v) => stepReal(Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6)));

// pmi: the result of writePmi; new entities are added to pmi.lines. scale: file length units per millimetre.
export function writePresentation(pmi, { callouts, views }, { srep, ctx, scale }) {
  const add = (s) => { pmi.lines.push(`#${pmi.next} = ${s};`); return `#${pmi.next++}`; };
  const memo = new Map();
  const once = (s) => { if (!memo.has(s)) memo.set(s, add(s)); return memo.get(s); };
  const len = (v) => num(v * scale);
  const pt = (p) => once(`CARTESIAN_POINT('',(${p.map(len).join(',')}))`);
  const dir = (p) => once(`DIRECTION('',(${p.map(num).join(',')}))`);
  const place = (o, z, x) => once(`AXIS2_PLACEMENT_3D('',${pt(o)},${dir(z)},${dir(x)})`);

  const colour = once("COLOUR_RGB('',0.05,0.25,0.65)");
  const font = once("DRAUGHTING_PRE_DEFINED_CURVE_FONT('continuous')");
  const curve = once(`CURVE_STYLE('',${font},POSITIVE_LENGTH_MEASURE(${len(0.25)}),${colour})`);
  const fill = once(`FILL_AREA_STYLE('',(${once(`FILL_AREA_STYLE_COLOUR('',${colour})`)}))`);
  const surface = once(`SURFACE_STYLE_USAGE(.BOTH.,${once(`SURFACE_SIDE_STYLE('',(${once(`SURFACE_STYLE_FILL_AREA(${fill})`)}))`)})`);
  const style = add(`PRESENTATION_STYLE_ASSIGNMENT((${curve},${surface}))`);
  const planeStyle = add(`PRESENTATION_STYLE_ASSIGNMENT((${fill}))`);

  const ids = new Map();
  const planes = [];
  const geomSets = [];
  for (const c of callouts) {
    const type = stepText(c.stepType);
    const name = stepText(c.name);
    const coords = (pts) => add(`COORDINATES_LIST(${type},${pts.length},(${pts.map((p) => `(${len(p[0])},${len(p[1])},0.)`).join(',')}))`);
    let k = 1;
    const strokes = c.lines.filter((l) => l.length > 1);
    const curves = add(`TESSELLATED_CURVE_SET(${type},${coords(strokes.flat())},(${strokes.map((l) => `(${l.map(() => k++).join(',')})`).join(',')}))`);
    const parts = [curves];
    if (c.tris.length) {
      const flat = c.tris.map(([a, b, d]) => ((b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]) < 0 ? [a, d, b] : [a, b, d]));
      parts.push(add(`COMPLEX_TRIANGULATED_SURFACE_SET(${type},${coords(flat.flat())},${flat.length * 3},((0.,0.,1.)),(),(),(${flat.map((_, i) => `(${i * 3 + 1},${i * 3 + 2},${i * 3 + 3})`).join(',')}))`));
    }
    const at = place(to3d(c.frame, c.depth, [0, 0]), c.frame.n, c.frame.u);
    const set = add(`( GEOMETRIC_REPRESENTATION_ITEM() REPOSITIONED_TESSELLATED_ITEM(${at}) REPRESENTATION_ITEM(${type}) TESSELLATED_GEOMETRIC_SET((${parts.join(',')})) TESSELLATED_ITEM() )`);
    geomSets.push(set);
    const tao = add(`TESSELLATED_ANNOTATION_OCCURRENCE(${name},(${style}),${set})`);
    const callout = add(`DRAUGHTING_CALLOUT(${name},(${tao}))`);
    ids.set(c.key, callout);
    planes.push(add(`ANNOTATION_PLANE(${name},(${planeStyle}),${add(`PLANE(${name},${at})`)},(${callout}))`));
  }
  if (!ids.size) return { callouts: 0, views: 0 };

  const model = add(`DRAUGHTING_MODEL('',(${planes.join(',')}),#${ctx})`);
  // Carries the length unit for the callout coordinates, which are plain numbers in the file.
  const tess = add(`TESSELLATED_SHAPE_REPRESENTATION('',(${geomSets.join(',')}),#${ctx})`);
  add(`SHAPE_REPRESENTATION_RELATIONSHIP('','',#${srep},${tess})`);
  for (const [key, callout] of ids) {
    const s = pmi.written.get(key);
    if (!s) continue;
    for (const a of s.aspects) add(`DRAUGHTING_MODEL_ITEM_ASSOCIATION('','',#${a},${model},${callout})`);
    add(`DRAUGHTING_MODEL_ITEM_ASSOCIATION('PMI representation to presentation link','',#${s.id},${model},${callout})`);
  }

  const base = place([0, 0, 0], [0, 0, 1], [1, 0, 0]);
  const map = add(`REPRESENTATION_MAP(${base},#${srep})`);
  let nViews = 0;
  for (const v of views) {
    const shown = v.items.map((k) => ids.get(k)).filter(Boolean);
    const f = frameOf(v);
    const back = Math.max(v.width, v.height) * 1.5;
    const eye = v.target.map((x, i) => x + f.n[i] * back);
    const name = stepText(v.name);
    // View coordinates look into the scene: z from the camera to the part, y up, so x points left.
    const vrs = add(`AXIS2_PLACEMENT_3D('',${pt(eye)},${dir(f.n.map((x) => -x))},${dir(f.u.map((x) => -x))})`);
    const box = add(`PLANAR_BOX(${name},${len(v.width)},${len(v.height)},${place([-v.width / 2, -v.height / 2, back], [0, 0, 1], [1, 0, 0])})`);
    const vol = add(`VIEW_VOLUME(.PARALLEL.,${pt([0, 0, 0])},${len(back)},0.,.F.,0.,.F.,.F.,${box})`);
    const cam = add(`CAMERA_MODEL_D3(${name},${vrs},${vol})`);
    const part = add(`MAPPED_ITEM('',${map},${base})`);
    const dm = add(`( CHARACTERIZED_OBJECT(*,*) CHARACTERIZED_REPRESENTATION() DRAUGHTING_MODEL() REPRESENTATION(${name},(${[cam, part, ...shown].join(',')}),#${ctx}) )`);
    add(`MECHANICAL_DESIGN_AND_DRAUGHTING_RELATIONSHIP('','',${dm},${model})`);
    nViews++;
  }
  return { callouts: ids.size, views: nViews };
}
