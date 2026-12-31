// Balloons the user puts on a drawing: reading the dimension next to a click, and writing the ballooned PDF.
// A balloon: { n, page, cx, cy, r, ax, ay, row }. cx, cy is its middle and ax, ay the dimension it belongs to (kept when it is moved, no line is drawn),
// both in the page's picture units. row holds what was read or typed: text_on_drawing, dim_type, nominal, tolerance.
import { GDT_WORDS } from './project-core.js';

export const BALLOON_COLORS = [['Red', '#c71414'], ['Blue', '#1552c9'], ['Green', '#0b7a3b'], ['Orange', '#c75a00'], ['Purple', '#7a1fb8'], ['Magenta', '#c2127e'], ['Black', '#111111']];

// All balloons have one size: the chosen one, or else the usual size of those already there.
export function balloonSize(marks, pages) {
  if (marks.size > 0) return Math.max(5, Math.min(90, marks.size));
  const middle = (list) => list.map((b) => b.r).sort((a, b) => a - b)[Math.floor(list.length / 2)];
  return middle(marks.mine) || middle(pages.flatMap((p) => p.balloons.filter((b) => b.circled))) || 0;
}
export const numberSize = (n, r) => r * (n > 999 ? 0.68 : n > 99 ? 0.88 : 1.1);

const SYMBOL_KIND = { '⌖': 'position', '⏥': 'flatness', '⏤': 'straightness', '⌭': 'cylindricity', '⊥': 'perpendicularity', '⟂': 'perpendicularity', '∥': 'parallelism', '⫽': 'parallelism', '∠': 'angularity',
  '⌒': 'line profile', '⌓': 'surface profile', '◎': 'concentricity', '⌯': 'symmetry', '↗': 'circular runout', '⌰': 'total runout', '○': 'circularity' };

export function cleanText(s) {
  let t = String(s || '').replace(/%%c/gi, 'Ø').replace(/%%p/gi, '±').replace(/%%d/gi, '°').replace(/[⌀∅Φφø]/g, 'Ø').replace(/\+\s*\/\s*-/g, '±')
    .replace(/[−–]/g, '-').replace(/º/g, '°').replace(/([ⓂⓁⒻⓉⓅ])/g, (c) => ` (${{ 'Ⓜ': 'M', 'Ⓛ': 'L', 'Ⓕ': 'F', 'Ⓣ': 'T', 'Ⓟ': 'P' }[c]}) `);
  for (const [k, v] of Object.entries(SYMBOL_KIND)) t = t.replaceAll(k, ` ${v} `);
  return t.replace(/(\d),(\d)/g, '$1.$2').replace(/\s+/g, ' ').trim();
}

const NUM = '\\d*\\.?\\d+';
// Reads "4X Ø9 +0.2/0" or "Ø0.3 (M) A B C". Leaves a value empty when it is not certain.
export function parseDimension(text) {
  const t = cleanText(text);
  const row = { text_on_drawing: t, dim_type: '', nominal: '', tolerance: '', source: 'drawing' };
  const hit = GDT_WORDS.find(([w]) => t.toLowerCase().includes(w));
  const word = hit && new RegExp(`${hit[0]}\\w*`, 'i').exec(t)[0];
  const bare = word ? t.replace(word, ' ').replace(/\s+/g, ' ').trim() : t;
  const D = word ? '[A-HJKNQRU-WYZ]' : '[A-H]'; // datum letters: all of them only when a GD&T word is there too
  const frame = new RegExp(`^Ø?\\s*(${NUM})\\s*(?:\\(?([MLFT])\\)?)?((?:\\s+${D}){1,3})$`).exec(bare);
  if (word || frame) { // a feature control frame; its symbol is often a drawing and not text
    const v = new RegExp(`Ø?\\s*${NUM}(?:\\s*\\([MLFT]\\))?`).exec(bare);
    if (frame) row.text_on_drawing = `${word ? `${word} ` : ''}${/^Ø/.test(bare) ? 'Ø' : ''}${frame[1]}${frame[2] ? ` (${frame[2]})` : ''}${frame[3].replace(/\s+/g, ' ')}`;
    row.tolerance = frame ? row.text_on_drawing.replace(/(\s+[A-Z])+$/, '').replace(word || '', '').trim() : v ? v[0].trim() : '';
    row.gdt = true;
    return row;
  }
  const m = new RegExp(`(?:^|\\s)(?:(\\d+)\\s*[xX]\\s*)?(S?Ø|S?R)?\\s*(${NUM})\\s*(°)?\\s*(.*)$`).exec(t);
  if (!m) return row;
  const [, , pre, nominal, deg, rest] = m;
  if (!pre && /[A-Za-z]{2}/.test(t.slice(0, m.index))) return row; // part of a sentence
  if (/^[A-Za-z]/.test(rest) && !/^(THRU|MAX|MIN|TYP|REF|DEEP|H\d|h\d)/i.test(rest) && !pre) return row; // part of a sentence
  row.nominal = nominal;
  row.dim_type = deg ? 'angle' : /Ø/.test(pre || '') ? 'diameter' : /R/.test(pre || '') ? 'radius' : 'linear';
  const pm = new RegExp(`^±\\s*(${NUM})`).exec(rest);
  const two = new RegExp(`^([+-]?\\s*${NUM})\\s*/\\s*([+-]?\\s*${NUM})`).exec(rest);
  if (pm) row.tolerance = `±${pm[1]}`;
  else if (two) row.tolerance = two.slice(1).map((s) => s.replace(/\s/g, '')).map((s, i) => (/^[+-]/.test(s) || Number(s) !== 0 ? s : `${i ? '-' : '+'}${s}`)).join('/');
  return row;
}

// The text line at or next to a point. words: { s, x, y, u, v, size, len } with u along the text and v up from it.
export function readAt(words, x, y) {
  const local = (w, px, py) => [(px - w.x) * w.u[0] + (py - w.y) * w.u[1], (px - w.x) * w.v[0] + (py - w.y) * w.v[1]];
  const far = (w) => { const [a, b] = local(w, x, y); return Math.hypot(Math.max(0, -a, a - w.len), Math.max(0, -b, b - w.size * 0.75)); };
  let seed = null;
  let best = Infinity;
  for (const w of words) { const d = far(w); if (d < best && d < Math.max(8, w.size * 2.5)) { best = d; seed = w; } }
  if (!seed) return null;
  // Everything on the same line, also smaller upper and lower limits.
  const on = words.filter((w) => w.u[0] * seed.u[0] + w.u[1] * seed.u[1] > 0.99).map((w) => { const [a, b] = local(seed, w.x, w.y); return { w, a, b, end: a + w.len }; });
  const line = [on.find((o) => o.w === seed)];
  const big = () => Math.max(...line.map((o) => o.w.size));
  for (let grew = true; grew;) {
    grew = false;
    const [lo, hi] = [Math.min(...line.map((o) => o.a)), Math.max(...line.map((o) => o.end))];
    const base = line.reduce((p, q) => (q.w.size > p.w.size ? q : p));
    for (const o of on) {
      if (line.includes(o) || o.a - hi > big() * 1.5 || lo - o.end > big() * 1.5) continue;
      const near = o.w.size < base.w.size * 0.9 || base.w.size < o.w.size * 0.9 ? 0.95 : 0.35;
      if (Math.abs(o.b - base.b) > Math.max(o.w.size, base.w.size) * near) continue;
      line.push(o);
      grew = true;
    }
  }
  line.sort((p, q) => p.a - q.a);
  const base = line.reduce((p, q) => (q.w.size > p.w.size ? q : p));
  let out = '';
  let end = null;
  for (let i = 0; i < line.length; i++) {
    const o = line[i];
    const twin = line[i + 1];
    const gap = end !== null && o.a - end > base.w.size * 0.2 ? ' ' : '';
    if (twin && twin.a < o.end - 0.1 * o.w.size && Math.abs(twin.b - o.b) > 0.4 * o.w.size) { // upper over lower limit
      const [up, down] = o.b > twin.b ? [o, twin] : [twin, o];
      out += ` ${up.w.s.trim()}/${down.w.s.trim()}`;
      end = Math.max(o.end, twin.end);
      i++;
    } else { out += gap + o.w.s.trim(); end = o.end; }
  }
  const middle = line.map((o) => [o.a, o.end]);
  const a = (Math.min(...middle.map((m) => m[0])) + Math.max(...middle.map((m) => m[1]))) / 2;
  return { text: out.trim(), size: base.w.size, half: Math.max(...middle.map((m) => m[1])) - a, at: [seed.x + seed.u[0] * a, seed.y + seed.u[1] * a], u: seed.u, used: line.map((o) => o.w) };
}
const wordMiddle = (w) => [w.x + (w.u[0] * w.len) / 2 + w.v[0] * w.size * 0.35, w.y + (w.u[1] * w.len) / 2 + w.v[1] * w.size * 0.35];

// Every dimension and tolerance frame inside a box [x0, y0, x1, y1], in reading order: [{ text, row, read }].
export function readIn(words, [x0, y0, x1, y1]) {
  let left = words.filter((w) => { const [x, y] = wordMiddle(w); return x > x0 && x < x1 && y > y0 && y < y1; });
  const lines = [];
  while (left.length) {
    const read = readAt(left, ...wordMiddle(left[0]));
    if (!read) { left.shift(); continue; }
    left = left.filter((w) => !read.used.includes(w));
    lines.push(read);
  }
  const down = ({ at, u }) => at[1] * u[0] - at[0] * u[1];
  lines.sort((a, b) => down(a) - down(b) || a.at[0] - b.at[0]);
  return joinLines(lines.map((read) => ({ text: read.text, read })));
}
// Lines that are not a value of their own (THRU, a depth) go with the value above them.
export function joinLines(lines) {
  const list = [];
  for (const l of lines) {
    const row = parseDimension(l.text);
    const own = row.nominal || row.gdt;
    const last = list[list.length - 1];
    if (!own && /^[A-Z]$/.test(l.text.trim()) && lines.length > 1) continue; // a datum letter next to it
    if (!own && last && !last.row.gdt) {
      last.text += ` ${l.text}`;
      last.row = parseDimension(last.text);
      if (l.sure === false) last.sure = false;
    } else list.push({ ...l, row });
  }
  return list;
}

export const textMiddle = ({ at, u, size }) => [at[0] + u[1] * size * 0.35, at[1] - u[0] * size * 0.35];
// Where a line from a balloon to the text should stop, just outside the text.
export function textEdge(read, x, y) {
  const [mx, my] = textMiddle(read);
  const [u, hw, hh] = [read.u, read.half + read.size * 0.2, read.size * 0.6];
  const a = (x - mx) * u[0] + (y - my) * u[1];
  const b = (y - my) * u[0] - (x - mx) * u[1];
  const p = Math.max(-hw, Math.min(hw, a));
  const q = Math.max(-hh, Math.min(hh, b));
  return [mx + p * u[0] - q * u[1], my + p * u[1] + q * u[0]];
}

// A free place for a new balloon near its point.
export function freePlace(ax, ay, step, page, r = step) {
  const { words, balloons, width, height } = page;
  let best = null;
  for (const k of [...(step === r ? [] : [0]), 1.9, 2.6, 3.6, 4.8]) {
    for (let i = 0; i < 12; i++) {
      const t = (-60 - i * 30) * (Math.PI / 180);
      const [x, y] = [ax + k * step * Math.cos(t), ay + k * step * Math.sin(t)];
      if (x < r * 1.2 || y < r * 1.2 || x > width - r * 1.2 || y > height - r * 1.2) continue;
      let bad = k + i * 0.05;
      for (const w of words) {
        const n = Math.max(1, Math.ceil(w.len / r));
        for (let j = 0; j <= n; j++) if (Math.hypot(w.x + (w.u[0] * w.len * j) / n + w.v[0] * w.size * 0.35 - x, w.y + (w.u[1] * w.len * j) / n + w.v[1] * w.size * 0.35 - y) < r + w.size * 0.6) { bad += 10; break; }
      }
      for (const b of balloons) if (Math.hypot(b.cx - x, b.cy - y) < r + b.r + 3) bad += 20;
      if (!best || bad < best[0]) best = [bad, x, y];
    }
  }
  return best ? [best[1], best[2], best[0]] : [ax, ay, 99];
}

// Writes the balloons into a copy of the drawing. covers: white spots over printed balloons. toPdf(page, x, y) gives the point in the PDF's own units.
export async function balloonedPdf(bytes, { mine: balloons, covers, color: hex }, toPdf) {
  const { PDFDocument, StandardFonts, degrees, rgb } = await import('../vendor/pdf-lib/pdf-lib.esm.min.js');
  let doc;
  try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); } catch (e) {
    throw new Error(/encrypt/i.test(e.message) ? 'This PDF is protected, so balloons cannot be written into it. Save an unprotected copy first.' : `This PDF could not be changed: ${e.message}`);
  }
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const color = rgb(...[1, 3, 5].map((i) => parseInt((hex || BALLOON_COLORS[0][1]).slice(i, i + 2), 16) / 255));
  for (const v of covers) { // a printed balloon that was moved or deleted disappears under a white spot
    const [c, e] = await Promise.all([toPdf(v.page, v.cx, v.cy), toPdf(v.page, v.cx + v.r, v.cy)]);
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
    doc.getPage(v.page).drawEllipse({ x: c[0], y: c[1], xScale: r, yScale: r, color: rgb(1, 1, 1) });
  }
  for (const b of balloons) {
    const page = doc.getPage(b.page);
    const [c, e] = await Promise.all([toPdf(b.page, b.cx, b.cy), toPdf(b.page, b.cx + b.r, b.cy)]);
    const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
    const u = [(e[0] - c[0]) / r, (e[1] - c[1]) / r]; // to the right as the page is read, also on turned pages
    page.drawEllipse({ x: c[0], y: c[1], xScale: r, yScale: r, borderWidth: r * 0.11, borderColor: color, color: rgb(1, 1, 1) });
    const s = String(b.n);
    const size = numberSize(b.n, r);
    const w = font.widthOfTextAtSize(s, size) / 2;
    const h = size * 0.36;
    page.drawText(s, { x: c[0] - u[0] * w + u[1] * h, y: c[1] - u[1] * w - u[0] * h, size, font, color, rotate: degrees((Math.atan2(u[1], u[0]) * 180) / Math.PI) });
  }
  return new Blob([await doc.save()], { type: 'application/pdf' });
}
