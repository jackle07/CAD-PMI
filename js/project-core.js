// Browser port of the desktop app's project_store.py: tolerances, checks, CSV.
export const GDT_WORDS = [
  ['total runout', 'total_runout'], ['circular runout', 'circular_runout'], ['runout', 'circular_runout'],
  ['profile of a surface', 'surface_profile'], ['surface profile', 'surface_profile'],
  ['profile of a line', 'line_profile'], ['line profile', 'line_profile'],
  ['perpendicular', 'perpendicularity'], ['parallel', 'parallelism'], ['angular', 'angularity'],
  ['concentric', 'concentricity'], ['coaxial', 'coaxiality'], ['symmetry', 'symmetry'],
  ['symmetric', 'symmetry'], ['cylindric', 'cylindricity'], ['circularity', 'circularity'],
  ['roundness', 'circularity'], ['flatness', 'flatness'], ['straightness', 'straightness'],
  ['position', 'position'],
];

export const GDT_KINDS = [
  ['position', 'Position', '⌖', 'optional'],
  ['flatness', 'Flatness', '⏥', 'none'],
  ['straightness', 'Straightness', '⏤', 'none'],
  ['circularity', 'Circularity', '○', 'none'],
  ['cylindricity', 'Cylindricity', '⌭', 'none'],
  ['perpendicularity', 'Perpendicularity', '⊥', 'required'],
  ['parallelism', 'Parallelism', '∥', 'required'],
  ['angularity', 'Angularity', '∠', 'required'],
  ['line_profile', 'Line Profile', '⌒', 'optional'],
  ['surface_profile', 'Surface Profile', '⌓', 'optional'],
  ['concentricity', 'Concentricity', '◎', 'required'],
  ['coaxiality', 'Coaxiality', '◎', 'required'],
  ['symmetry', 'Symmetry', '⌯', 'required'],
  ['circular_runout', 'Circular Runout', '↗', 'required'],
  ['total_runout', 'Total Runout', '⌰', 'required'],
];
const GDT_REQ = Object.fromEntries(GDT_KINDS.map(([k, , , req]) => [k, req]));

export function toFloat(text) {
  if (text === null || text === undefined) return null;
  const s = String(text).replace(/,/g, '.').trim();
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? Number(s) : null;
}

// The upper and lower tolerance as signed texts, like ['+0.2', '-0.1'], or null. A tolerance is kept as one text: ±0.2, +0.2/-0.1 or +0.05/+0.02.
export function splitTolerance(text) {
  const t = String(text ?? '').replace(/,/g, '.').replace(/[−–]/g, '-'); const num = '(\\d+\\.?\\d*|\\.\\d+)';
  let m = new RegExp(`(?:±|\\+\\s*/\\s*-)\\s*${num}`).exec(t);
  if (m) return [`+${m[1]}`, `-${m[1]}`];
  m = new RegExp(`(?:^|[^\\d.+-])([+-]?)\\s*${num}\\s*/\\s*([+-]?)\\s*${num}(?![\\d.])`).exec(t) || new RegExp(`([+-])\\s*${num}\\s+([+-])\\s*${num}(?![\\d.])`).exec(t);
  if (!m || !(m[1] || m[3])) return null;
  const sign = (s, v, usual) => (Number(v) === 0 ? (usual + v) : (s || usual) + v); const a = sign(m[1], m[2], '+'); const b = sign(m[3], m[4], '-');
  return a[0] === '-' && Number(a) < Number(b) && m[3] === '+' ? [b, a] : [a, b]; // some drawings write the lower one first
}
export function joinTolerance(upper, lower) {
  const clean = (t, usual) => { const s = String(t ?? '').replace(/,/g, '.').replace(/[−–]/g, '-').replace(/\s/g, ''); return !s ? '' : /^[+-]/.test(s) ? s : usual + s; };
  const [u, l] = [clean(upper, '+'), clean(lower, '-')]; if (!u && !l) return '';
  return u[0] === '+' && l[0] === '-' && u.slice(1) === l.slice(1) ? `±${u.slice(1)}` : `${u}/${l}`;
}
// Returns [minus, plus] in mm, or null when there is no numeric tolerance. The limits are nominal - minus and nominal + plus.
export function parseToleranceStrict(text) {
  const [u, l] = (splitTolerance(text) || []).map(Number); return u >= l ? [0 - l, u] : null;
}
const parseTolerance = (text) => parseToleranceStrict(text) || [0.05, 0.05];

// Letters read as datums in a feature control frame. L, M, P, S, T and X mean something else there, and I and O are not used.
const REF_LETTER = /(?:^|\s)([A-HJKNQRU-WYZ])(?=\s|$)/g;
export function guessGdt(row) {
  const text = (row.text_on_drawing || '').replace(/,/g, '.');
  const tol = (row.tolerance || '').replace(/,/g, '.');
  const low = `${text} ${row.category || ''}`.toLowerCase();
  const hit = GDT_WORDS.find(([word]) => low.includes(word));
  if (!hit) return null;
  const src = /[0-9]/.test(tol) ? tol : text;
  const m = /[ØøΦ⌀]?\s*([0-9]*\.?[0-9]+)/.exec(src);
  const value = m ? m[1] : '';
  const mm = /\(([MLFTP])\)/.exec(src) || /\(([MLFTP])\)/.exec(text);
  let after = text;
  if (value) {
    const esc = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const mt = new RegExp(`${esc}[^A-Za-z]*(?:\\([MLFTP]\\))?`).exec(text);
    if (mt) after = text.slice(mt.index + mt[0].length);
  }
  const refs = [];
  for (const r of after.matchAll(REF_LETTER)) if (!refs.includes(r[1])) refs.push(r[1]);
  return { kind: hit[1], value, dia: /[ØøΦ⌀]/.test(src), mod: mm ? mm[1] : null, refs: refs.slice(0, 3) };
}

export const DATUM_LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
// A datum label as it is stored: capitals, like on a drawing. Null when it holds something that the callouts cannot show.
export function datumLabel(text) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  return /^[A-Z0-9](?:[A-Z0-9 .+/-]{0,18}[A-Z0-9])?$/.test(t) ? t : null;
}

export function calloutText(L) {
  if ((L.callout || 'size') === 'gdt' && L.gdt) {
    const g = L.gdt;
    const refs = g.refs && g.refs.length ? ` | ${g.refs.join(' | ')}` : '';
    return `${g.kind.replace(/_/g, ' ')} ${g.dia ? 'Ø' : ''}${g.value}${g.mod ? ` (${g.mod})` : ''}${refs}`;
  }
  if (L.callout === 'distance') return `distance ${L.nominal || ''} ${L.tolerance || ''}`.trim();
  return `size ${L.dim_type || ''} ${L.nominal || ''} ${L.tolerance || ''}`.trim();
}

export function verdict(dimType, nominal, infos, tolText = '') {
  const nom = toFloat(nominal);
  if (nom === null) return 'no numeric nominal to compare';
  const target = (dimType || '').toLowerCase().startsWith('rad') ? nom * 2 : nom;
  const [minus, plus] = parseTolerance(tolText);
  const lo = target - minus;
  const hi = target + plus;
  const round = infos.filter((i) => 'dmin' in i);
  const hits = round.filter((i) => i.dmax >= lo - 0.02 && i.dmin <= hi + 0.02).length;
  if (!round.length) return 'no round faces picked, check by hand';
  if (hits) return `nominal (${lo.toFixed(2)}–${hi.toFixed(2)}) matches ${hits}/${round.length} round faces`;
  return `no picked round face reaches ${lo.toFixed(2)}–${hi.toFixed(2)}`;
}

export function describeFace(i) {
  const t = i.type || '?';
  if (t === 'cylinder' || t === 'cone') {
    const s = Math.abs(i.dmax - i.dmin) < 0.0005
      ? `${t} Ø${i.dia.toFixed(3)}` : `${t} Ø${i.dmin.toFixed(3)}–${i.dmax.toFixed(3)}`;
    return `${s}, len ${i.length.toFixed(2)} mm, ${i.angle.toFixed(0)}°`;
  }
  if (t === 'plane') {
    return `plane, n=(${i.ax.toFixed(2)}, ${i.ay.toFixed(2)}, ${i.az.toFixed(2)}), at (${i.x.toFixed(1)}, ${i.y.toFixed(1)}, ${i.z.toFixed(1)})`;
  }
  if (t === 'sphere') return `sphere Ø${i.dia.toFixed(3)}`;
  if (t === 'torus') return `torus R${i.major.toFixed(2)} / r${i.minor.toFixed(2)}`;
  return 'free-form surface';
}

export function validateLinks(links, datums, faces) {
  const issues = [];
  const add = (level, balloon, message) => issues.push({ level, balloon, message });
  const nums = Object.keys(links).map(Number).sort((a, b) => a - b);
  const letters = Object.keys(datums).sort();
  if (!nums.length && !letters.length) {
    add('warning', null, 'No balloons or datums are linked yet.');
    return issues;
  }
  for (const l of letters) if (!(datums[l].faces || []).length) add('error', null, `Datum ${l} has no assigned faces.`);
  for (const n of nums) {
    const L = links[n];
    if (!(L.faces || []).length) add('error', n, `Balloon ${n}: no faces linked.`);
    if (L.reviewed === false) add('warning', n, `Balloon ${n}: not yet marked reviewed.`);
    const callout = L.callout || 'size';
    if (callout === 'gdt') {
      const g = L.gdt || {};
      const kind = g.kind || '';
      const val = toFloat(g.value);
      if (val === null || val < 0) add('error', n, `Balloon ${n}: GD&T tolerance value is missing or invalid.`);
      const refs = (g.refs || []).filter(Boolean);
      if ((GDT_REQ[kind] || 'none') === 'required' && !refs.length) {
        add('error', n, `Balloon ${n}: ${kind.replace(/_/g, ' ')} requires at least one datum reference.`);
      }
      for (const r of refs) if (!(r in datums)) add('error', n, `Balloon ${n}: references datum '${r}', which is not defined.`);
      if (kind === 'flatness' && g.dia) add('warning', n, `Balloon ${n}: diameter zone (Ø) is unusual for flatness.`);
      if (kind === 'flatness' && faces) {
        const types = [...new Set((L.faces || []).map((f) => (faces[f] || {}).type || '?'))].sort();
        if (types.length && !types.includes('plane')) {
          add('warning', n, `Balloon ${n}: flatness linked to non-planar face(s) (${types.join(', ')}).`);
        }
      }
    } else if (callout === 'distance') {
      if (!(L.faces2 || []).length) add('error', n, `Balloon ${n}: distance callout is missing TO faces.`);
      if (toFloat(L.nominal) === null) add('error', n, `Balloon ${n}: distance nominal is not numeric.`);
    } else {
      if (toFloat(L.nominal) === null) add('warning', n, `Balloon ${n}: nominal is not numeric (will be skipped on AP242 export).`);
      if (!['diameter', 'radius'].includes(L.dim_type)) add('info', n, `Balloon ${n}: size type '${L.dim_type || ''}' is not yet written to AP242.`);
    }
  }
  return issues;
}

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from running a cell as a formula
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// open: balloons that have no link yet, as { number: what was read from the drawing }
export function formatLinksCsv(links, datums, open = {}) {
  const rows = [['balloon', 'callout', 'dim_type', 'nominal', 'tolerance', 'gdt_summary', 'faces', 'faces2',
    'reviewed', 'text_on_drawing', 'check_result']];
  for (const n of [...Object.keys(links), ...Object.keys(open)].map(Number).sort((a, b) => a - b)) {
    const L = links[n];
    if (!L) { const r = open[n] || {}; rows.push([n, r.gdt ? 'gdt' : '', r.dim_type, r.nominal, r.tolerance, '', '', '', 'no', r.text_on_drawing, 'not linked yet']); continue; }
    rows.push([n, L.callout || 'size', L.dim_type, L.nominal, L.tolerance, calloutText(L), (L.faces || []).join(' '),
      (L.faces2 || []).join(' '), L.reviewed === false ? 'no' : 'yes', L.text_on_drawing, L.verdict]);
  }
  for (const l of Object.keys(datums).sort()) {
    rows.push([`DATUM-${l}`, 'datum', '', '', '', `Datum ${l}`, (datums[l].faces || []).join(' '), '', 'yes', `Datum ${l}`, '']);
  }
  return `${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') {
      row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim());
  const out = {};
  for (const r of rows) {
    const o = Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']));
    const b = (o.balloon || '').trim();
    if (/^\d+$/.test(b)) out[Number(b)] = o;
  }
  return out;
}

export function coaxialFaces(faces, seed, nominal, isRadius) {
  const a = faces[seed];
  const round = (b) => b && (b.type === 'cylinder' || b.type === 'cone');
  if (!round(a)) return [];
  const target = nominal !== null && nominal !== undefined ? (isRadius ? nominal * 2 : nominal) : null;
  const found = [];
  for (const [id, b] of Object.entries(faces)) {
    if (!round(b)) continue;
    const dp = a.ax * b.ax + a.ay * b.ay + a.az * b.az;
    if (Math.abs(dp) < 0.99999) continue;
    const w = [b.x - a.x, b.y - a.y, b.z - a.z];
    if (Math.hypot(a.ay * w[2] - a.az * w[1], a.az * w[0] - a.ax * w[2], a.ax * w[1] - a.ay * w[0]) > 0.05) continue;
    const [s0, s1] = dp > 0 ? [b.s0, b.s1] : [-b.s1, -b.s0];
    found.push([s0, s1, Number(id), b]);
  }
  found.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
  const rd = (v, n) => Number(v.toFixed(n));
  return found.map(([s0, s1, id, b]) => ({
    face_id: id, type: b.type, dmin: b.dmin, dmax: b.dmax, dia: b.dia, s0: rd(s0, 2), s1: rd(s1, 2),
    angle: rd(b.angle, 1), length: rd(b.length, 2),
    match: target !== null && b.dmin - 0.5 <= target && target <= b.dmax + 0.5,
    description: b.description || '',
  }));
}
