// Reads dimensions and tolerance frames from the picture of a drawing, for scans and drawings whose text is only lines.
// Everything runs in the browser: glyphs are compared with drawn samples, and Tesseract gives a second opinion on doubtful text.
import { GLYPHS, SYMBOLS } from './pmi-font.js';

const N = 20; // glyphs are compared as N x N pictures
const CHARS = '0123456789ABCDEFGHIKLMNPRSTUVWXYZØ±+/()';
const FONTS = ['Arial', 'Arial Narrow', 'Verdana', 'Times New Roman', 'Courier New', 'Century Gothic', 'Consolas', 'sans-serif'];
const MARK = { position: '⌖', flatness: '⏥', straightness: '⏤', circularity: '○', cylindricity: '⌭', perpendicularity: '⊥', parallelism: '∥', angularity: '∠', line_profile: '⌒', surface_profile: '⌓', concentricity: '◎', symmetry: '⌯', circular_runout: '↗', total_runout: '⌰' };

const surface = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h)); const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); return [c, x]; };

// Black and white picture: { w, h, d } with 1 for ink, split at the best grey level (Otsu).
function inkOf(canvas, smooth = 0) {
  const { width: w, height: h } = canvas;
  const [soft, x] = surface(w, h);
  if (smooth) x.filter = `blur(${smooth}px)`; // grain of a scan
  x.drawImage(canvas, 0, 0);
  const px = x.getImageData(0, 0, soft.width, soft.height).data;
  const grey = new Uint8Array(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < grey.length; i++) { grey[i] = (px[i * 4] * 3 + px[i * 4 + 1] * 6 + px[i * 4 + 2]) / 10; hist[grey[i]]++; }
  const sum = hist.reduce((s, n, i) => s + n * i, 0);
  let [n0, s0, best, cut] = [0, 0, -1, 128];
  for (let t = 0; t < 255; t++) {
    n0 += hist[t]; s0 += t * hist[t];
    const n1 = grey.length - n0;
    if (!n0 || !n1) continue;
    const v = n0 * n1 * (s0 / n0 - (sum - s0) / n1) ** 2;
    if (v > best) { best = v; cut = t; }
  }
  cut = Math.min(200, Math.max(cut, 70));
  return { w, h, d: grey.map((g) => (g <= cut ? 1 : 0)) };
}
const cropInk = (m, x0, y0, x1, y1) => {
  const [a, b, c, e] = [Math.max(0, Math.round(x0)), Math.max(0, Math.round(y0)), Math.min(m.w, Math.round(x1)), Math.min(m.h, Math.round(y1))];
  const r = { w: Math.max(1, c - a), h: Math.max(1, e - b), d: null, x: a, y: b };
  r.d = new Uint8Array(r.w * r.h);
  for (let y = 0; y < e - b; y++) for (let x = 0; x < c - a; x++) r.d[y * r.w + x] = m.d[(y + b) * m.w + x + a];
  return r;
};

// Connected pieces of ink: { x0, y0, x1, y1, w, h, px: indexes }
function pieces(m) {
  const seen = new Uint8Array(m.d.length);
  const out = [];
  for (let s = 0; s < m.d.length; s++) {
    if (!m.d[s] || seen[s]) continue;
    const px = [s];
    seen[s] = 1;
    let [x0, y0, x1, y1] = [m.w, m.h, 0, 0];
    for (let k = 0; k < px.length; k++) {
      const x = px[k] % m.w;
      const y = (px[k] - x) / m.w;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let j = Math.max(0, y - 1); j <= Math.min(m.h - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(m.w - 1, x + 1); i++) { const q = j * m.w + i; if (m.d[q] && !seen[q]) { seen[q] = 1; px.push(q); } }
    }
    out.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, w: x1 + 1 - x0, h: y1 + 1 - y0, px });
  }
  return out;
}

// ------------------------------------------------------------------ comparing glyphs
function feature(m, px, b) {
  const size = Math.max(b.w, b.h);
  const [ox, oy] = [b.x0 - (size - b.w) / 2, b.y0 - (size - b.h) / 2];
  const f = new Float32Array(N * N);
  const k = (N - 2) / size;
  for (const q of px) { // spread every pixel over the cells around it
    const X = ((q % m.w) + 0.5 - ox) * k + 0.5;
    const Y = (Math.floor(q / m.w) + 0.5 - oy) * k + 0.5;
    const [i, j] = [Math.floor(X), Math.floor(Y)];
    for (const [a, wa] of [[i, 1 - (X - i)], [i + 1, X - i]]) for (const [c, wc] of [[j, 1 - (Y - j)], [j + 1, Y - j]]) if (a >= 0 && c >= 0 && a < N && c < N) f[c * N + a] += wa * wc;
  }
  const g = new Float32Array(N * N);
  let len = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (x + i >= 0 && y + j >= 0 && x + i < N && y + j < N) s += f[(y + j) * N + x + i] * (i || j ? (i && j ? 1 : 2) : 4);
    g[y * N + x] = Math.sqrt(s); // thick and thin strokes come closer together
    len += s;
  }
  len = Math.sqrt(len) || 1;
  return { g: g.map((v) => v / len), ar: Math.log(b.w / b.h) };
}
let samples = null;
function learn() {
  if (samples) return samples;
  samples = [];
  const add = (c, canvas) => {
    const m = inkOf(canvas);
    const all = pieces(m);
    if (!all.length) return;
    const b = joined(all);
    samples.push({ c, ...feature(m, b.px, b) });
  };
  for (const font of FONTS) for (const bold of ['', 'bold ']) for (const c of CHARS) {
    const [cv, x] = surface(90, 90);
    x.fillStyle = '#000'; x.font = `${bold}60px ${font === 'sans-serif' ? font : `"${font}", sans-serif`}`; x.textBaseline = 'middle'; x.textAlign = 'center';
    x.fillText(c, 45, 45);
    add(c, cv);
  }
  const strokes = (c, lines, wide) => { for (const w of [4, 7, 10]) for (const sx of [1, 0.75]) {
    const [cv, x] = surface(110, 110);
    x.lineWidth = w; x.lineCap = x.lineJoin = 'round';
    for (const l of lines) { x.beginPath(); l.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo'](20 + a * 10 * (wide ? 1 : sx), 85 - b * 10)); x.stroke(); }
    add(c, cv);
  } };
  for (const c of `${CHARS}↧⌴`) if (GLYPHS[c]) strokes(c, GLYPHS[c][1]);
  strokes('∥', [[[1.6, 0], [1.6, 6]], [[4.4, 0], [4.4, 6]]], true);
  strokes('Ø', [Array.from({ length: 25 }, (_, i) => [3 + 2.3 * Math.cos(i * Math.PI / 12), 3 + 2.3 * Math.sin(i * Math.PI / 12)]), [[0.8, 0], [5.2, 6]]], true);
  for (const [k, lines] of Object.entries(SYMBOLS)) if (MARK[k]) strokes(MARK[k], lines, true);
  return samples;
}
const joined = (list) => { const b = { x0: Math.min(...list.map((p) => p.x0)), y0: Math.min(...list.map((p) => p.y0)), x1: Math.max(...list.map((p) => p.x1)), y1: Math.max(...list.map((p) => p.y1)), px: list.flatMap((p) => p.px) }; b.w = b.x1 - b.x0; b.h = b.y1 - b.y0; b.parts = list; return b; };
// The best fitting character out of `allowed`, with how well it fits and how far the runner-up is.
function match(m, b, allowed) {
  const f = feature(m, b.px, b);
  const best = new Map();
  for (const s of learn()) {
    if (!allowed.includes(s.c)) continue;
    let dot = 0;
    for (let i = 0; i < f.g.length; i++) dot += f.g[i] * s.g[i];
    const v = dot - 0.12 * Math.abs(f.ar - s.ar);
    if (!(best.get(s.c) >= v)) best.set(s.c, v);
  }
  const [a, c] = [...best].sort((p, q) => q[1] - p[1]);
  return { c: a[0], fit: a[1], lead: a[1] - (c?.[1] ?? 0) };
}

// ------------------------------------------------------------------ lines of text
const DIGITS = '0123456789';
const LETTERS = 'ABCDEFGHIKLMNPRSTUVWXYZ';
const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

// Joins pieces that belong to one character, such as the bar under a plus.
function glyphs(list) {
  const out = [];
  for (const p of [...list].sort((a, b) => a.x0 - b.x0)) {
    const o = out.find((g) => overlap(g.x0, g.x1, p.x0, p.x1) > 0.6 * Math.min(g.w, p.w) && overlap(g.y0, g.y1, p.y0, p.y1) > -0.45 * Math.max(g.h, p.h));
    if (o) out[out.indexOf(o)] = joined([...o.parts, p]); else out.push(joined([p]));
  }
  return out.sort((a, b) => a.x0 - b.x0);
}
function readRun(m, list, H, base, extra = '') { // -> { text, sure, fits }
  let text = '';
  let end = null;
  let worst = 1;
  let doubt = false;
  const gs = glyphs(list);
  for (const g of gs) {
    const gap = end !== null && g.x0 - end > 0.42 * H;
    if (gap) text += ' ';
    end = g.x1;
    const inner = g.parts.length > 1 && g.parts.find((p) => g.parts.some((o) => o !== p && o.x0 < p.x0 && o.y0 < p.y0 && o.x1 > p.x1 && o.y1 > p.y1 && o.w / o.h > 0.75 && o.w / o.h < 1.3 && p.h > 0.3 * o.h));
    if (inner) { // a letter in a circle
      const l = match(m, inner, 'MLPFTS');
      text += `${gap ? '' : ' '}(${l.c}) `;
      worst = Math.min(worst, l.fit);
      continue;
    }
    const low = g.y1 > base - 0.3 * H;
    if (g.h < 0.3 * H && g.w < 0.36 * H) { if (!low && g.w > 1.5 * g.h) text += '-'; else if (low) text += '.'; else if (g.h > 0.1 * H) doubt = true; continue; }
    if (g.h < 0.24 * H) { text += '-'; continue; }
    if (g.h < 0.62 * H && g.y1 < base - 0.35 * H && g.w / g.h > 0.7 && g.w / g.h < 1.4) { const k = match(m, g, `+0${extra}`); if (k.c === '0') { text += '°'; continue; } }
    const k = match(m, g, `${CHARS}↧⌴${extra}`);
    if (k.fit < 0.62) { if (gs.length === 1 || g === gs[0] || g === gs[gs.length - 1]) { end = null; continue; } doubt = true; } // the end of a line, not a character
    text += k.c;
    worst = Math.min(worst, k.fit);
    if (k.fit < 0.8 || k.lead < 0.012) doubt = true;
  }
  text = text.replace(/\s+/g, ' ').replace(/(\d) ?\. ?(?=\d)/g, '$1.').replace(/^ ?- | - ?$/g, '').replace(/^ ?\. ?(?=[A-ZØ])/, '').trim();
  // Letters that look like digits, judged by their neighbours.
  text = text.replace(/(?<=[\d.+±Ø-])[DB](?=[\d.]|$)/g, (c) => ({ D: '0', B: '8' }[c])).replace(/(?<=[\d.])S(?=\d|$)/g, '5').replace(/(?<=\d|\.)[IL](?=\d|\.|$)/g, '1').replace(/\+-|\+\/-/g, '±');
  return { text, fit: worst, sure: !doubt };
}

let reader = null;
async function tesseract() {
  reader ||= (async () => {
    const at = (f) => new URL(`../vendor/tesseract/${f}`, import.meta.url).href;
    const { default: T } = await import('../vendor/tesseract/tesseract.esm.min.js');
    const w = await T.createWorker('eng', 1, { workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').replace(/\/$/, ''), workerBlobURL: false, cacheMethod: 'none' });
    await w.setParameters({ tessedit_pageseg_mode: '7' });
    return w;
  })();
  reader.catch(() => { reader = null; });
  return reader;
}
async function second(m, b) { // what Tesseract reads in the part b of the picture
  try {
    const k = 44 / b.h;
    const [src, x] = surface(b.w, b.h);
    const img = x.getImageData(0, 0, src.width, src.height);
    for (const q of b.px) { const i = ((Math.floor(q / m.w) - b.y0) * src.width + (q % m.w) - b.x0) * 4; img.data[i] = img.data[i + 1] = img.data[i + 2] = 0; }
    x.putImageData(img, 0, 0);
    const [cv, y] = surface(b.w * k + 40, 84);
    y.drawImage(src, 20, 20, b.w * k, 44);
    const { data } = await (await tesseract()).recognize(cv);
    return data.text.trim();
  } catch { return ''; }
}
const bare = (s) => s.toUpperCase().replace(/O/g, '0').replace(/[^0-9A-Z]/g, '');
async function readChecked(m, list, H, base) {
  const r = readRun(m, list, H, base);
  if (r.sure || !r.text) return r;
  const plain = list.filter((p) => p.h < 1.4 * H);
  const t = plain.length ? await second(m, joined(plain)) : '';
  const letters = (r.text.match(/[A-Z]/g) || []).length;
  if (letters > 3 && letters > r.text.length / 2 && /^[A-Za-z .,-]{3,}$/.test(t)) return { ...r, text: t.toUpperCase(), sure: true }; // words
  if (t && bare(t) === bare(r.text.replace(/[Ø±°↧⌴]/g, ''))) return { ...r, sure: true };
  return r;
}

// Upper and lower limits set in small figures over each other.
function splitStack(list, H, base) {
  const mid = base - H / 2;
  const small = list.filter((p) => p.h < 0.86 * H && p.h > 0.3 * H && p.w < 1.2 * H);
  const up = small.filter((p) => (p.y0 + p.y1) / 2 < mid - 0.17 * H);
  const down = small.filter((p) => (p.y0 + p.y1) / 2 > mid + 0.2 * H && p.y1 > base - 0.1 * H);
  if (!up.length || !down.length) return null;
  const x0 = Math.min(...up.concat(down).map((p) => p.x0)) - 0.1 * H;
  const x1 = Math.max(...up.concat(down).map((p) => p.x1)) + 0.1 * H;
  const inside = list.filter((p) => (p.x0 + p.x1) / 2 > x0 - 0.45 * H * (p.h < 0.3 * H) && (p.x0 + p.x1) / 2 < x1);
  if (inside.some((p) => p.h > 0.9 * H)) return null;
  const cut = (Math.max(...up.map((p) => p.y1)) + Math.min(...down.map((p) => p.y0))) / 2;
  if (Math.min(...down.map((p) => p.y0)) < Math.max(...up.map((p) => p.y1)) - 0.12 * H) return null;
  const at = (f) => inside.filter((p) => f((p.y0 + p.y1) / 2));
  return { x0, before: list.filter((p) => !inside.includes(p) && p.x0 < x0), up: at((y) => y < cut), down: at((y) => y >= cut), after: list.filter((p) => !inside.includes(p) && p.x0 >= x0) };
}
async function readLine(m, list, H, base) {
  const s = splitStack(list, H, base);
  if (!s) return readChecked(m, list, H, base);
  const run = async (l) => { if (!l.length) return { text: '', sure: true, fit: 1 }; const h = Math.max(...l.map((p) => p.h)); return readChecked(m, l, h, Math.max(...l.map((p) => p.y1))); };
  const [a, u, d, z] = [s.before.length ? await readChecked(m, s.before, H, base) : { text: '', sure: true, fit: 1 }, await run(s.up), await run(s.down), s.after.length ? await readChecked(m, s.after, H, base) : { text: '', sure: true, fit: 1 }];
  return { text: `${a.text} ${u.text}/${d.text} ${z.text}`.replace(/\s+/g, ' ').trim(), sure: a.sure && u.sure && d.sure && z.sure, fit: Math.min(a.fit, u.fit, d.fit, z.fit) };
}

// ------------------------------------------------------------------ tolerance frames
// Boxes drawn with straight lines: { x0, y0, x1, y1, cols: [x...], t }
function frames(m) {
  const near = (x, y) => m.d[y * m.w + x] || (y > 0 && m.d[(y - 1) * m.w + x]) || (y < m.h - 1 && m.d[(y + 1) * m.w + x]);
  const runs = [];
  for (let y = 0; y < m.h; y++) for (let x = 0, s = -1, last = 0; x <= m.w; x++) {
    const on = x < m.w && near(x, y);
    if (on) { if (s < 0) s = x; last = x; } else if (s >= 0 && (x - last > 5 || x === m.w)) { if (last - s > 30) runs.push({ y, x0: s, x1: last + 1 }); s = -1; } // small gaps are grain
  }
  const lines = [];
  for (const r of runs) {
    const same = lines.filter((o) => r.y - o.y1 <= 2 && overlap(o.x0, o.x1, r.x0, r.x1) > -4 && !(r.x0 >= o.x0 && r.x1 <= o.x1 && r.x1 - r.x0 < 0.6 * (o.x1 - o.x0))); // a slightly turned line climbs row by row
    const l = { y0: Math.min(r.y, ...same.map((o) => o.y0)), y1: r.y, x0: Math.min(r.x0, ...same.map((o) => o.x0)), x1: Math.max(r.x1, ...same.map((o) => o.x1)) };
    for (const o of same) lines.splice(lines.indexOf(o), 1);
    lines.push(l);
  }
  const thin = lines.filter((l) => l.y1 - l.y0 < 12 + 0.02 * (l.x1 - l.x0)).sort((p, q) => p.y0 - q.y0);
  const inked = (x, a, b) => { let n = 0; for (let y = a; y < b; y++) if (m.d[y * m.w + x] || (x > 0 && m.d[y * m.w + x - 1]) || (x < m.w - 1 && m.d[y * m.w + x + 1])) n++; return n / (b - a); };
  const out = [];
  for (const a of thin) {
    // The next line below with the same ends; a longer line, such as one with a leader on it, counts for the part that fits.
    const under = thin.filter((b) => b.y0 > a.y1 + 18 && b.y0 - a.y1 < 260 && overlap(a.x0, a.x1, b.x0, b.x1) > 30).sort((p, q) => p.y0 - q.y0);
    for (const b of under) {
      const [x0, x1] = [Math.max(a.x0, b.x0), Math.min(a.x1, b.x1)];
      const [top, bottom] = [a.y1 + 1, b.y0];
      const cols = [];
      for (let x = Math.max(0, x0 - 3); x < Math.min(m.w, x1 + 3); x++) if (inked(x, top, bottom) > 0.88) { const l = cols[cols.length - 1]; if (l && x - l.x1 <= 2) l.x1 = x; else cols.push({ x0: x, x1: x }); }
      if (cols.length < 2 || cols[cols.length - 1].x1 - cols[0].x0 < 0.8 * (bottom - top)) continue;
      const box = { x0: cols[0].x0, x1: cols[cols.length - 1].x1, y0: a.y0, y1: b.y1, top, bottom, cols };
      const corner = (x, y) => { for (let j = y - 4; j <= y + 4; j++) for (let i = x - 4; i <= x + 4; i++) if (i >= 0 && j >= 0 && i < m.w && j < m.h && m.d[j * m.w + i]) return true; return false; };
      if (![[box.x0, a.y1], [box.x1, a.y1], [box.x0, b.y0], [box.x1, b.y0]].every(([x, y]) => corner(x, y))) continue; // round characters have no corners
      if (!out.some((o) => overlap(o.x0, o.x1, box.x0, box.x1) > 5 && overlap(o.y0, o.y1, box.y0, box.y1) > 12)) out.push(box);
      break;
    }
  }
  return out;
}
async function readFrame(m, f) {
  const cells = [];
  for (let i = 1; i < f.cols.length; i++) {
    const [a, b] = [f.cols[i - 1].x1 + 2, f.cols[i].x0 - 1];
    if (b - a > 6) cells.push(cropInk(m, a, f.top + 2, b, f.bottom - 2));
  }
  const parts = cells.map((c) => ({ c, list: pieces(c).filter((p) => p.px.length > 12 && !((p.x0 === 0 || p.x1 === c.w) && p.w < 5) && !((p.y0 === 0 || p.y1 === c.h) && p.h < 5)) })).filter((p) => p.list.length);
  if (!parts.length) return null;
  if (parts.length === 1) { // a round character is not a box with something in it
    const { c, list } = parts[0];
    parts[0].list = list.filter((p) => p.x0 > 0 && p.y0 > 0 && p.x1 < c.w && p.y1 < c.h);
    if (!parts[0].list.some((p) => p.h > 0.3 * c.h)) return null;
  }
  const high = (p) => Math.max(...p.list.map((q) => q.h));
  const row = f.bottom - f.top;
  if (parts.length === 1) { // a datum letter or a basic dimension
    const [p] = parts;
    const r = await readChecked(p.c, p.list, high(p), Math.max(...p.list.map((q) => q.y1)));
    return { ...r, basic: true };
  }
  const first = joined(parts[0].list);
  const mark = match(parts[0].c, first, Object.values(MARK).join(''));
  const out = [];
  let sure = mark.fit > 0.8 && mark.lead > 0.01;
  let fit = mark.fit;
  for (const [i, p] of parts.slice(1).entries()) {
    const main = p.list.filter((q) => q.h > 0.25 * row);
    const H = i === 0 ? Math.max(...main.map((q) => (q.w / q.h > 1.6 ? 0 : q.h)), 8) : high(p);
    const digits = main.filter((q) => q.h < 0.95 * H);
    const h = i === 0 && digits.length ? Math.max(...digits.map((q) => q.h)) : H;
    if (i > 0 && glyphs(p.list).length === 1) { const g = joined(p.list); const k = match(p.c, g, LETTERS); out.push(k.c); fit = Math.min(fit, k.fit); if (k.fit < 0.8) sure = false; continue; }
    const base = Math.max(...(digits.length ? digits : main.length ? main : p.list).map((q) => q.y1));
    const r = await readChecked(p.c, p.list, h, base);
    out.push(r.text);
    sure = sure && r.sure;
    fit = Math.min(fit, r.fit);
  }
  return { text: `${mark.c} ${out.join(' ')}`.replace(/\s+/g, ' '), sure, fit, mark: mark.fit > 0.72 ? mark.c : '' };
}

// ------------------------------------------------------------------ the whole area
// Takes long thin straight lines out of the picture. H is the height of the lettering.
function eraseLines(m, H) {
  const thin = Math.max(4, 0.2 * H);
  const wipe = [];
  const scan = (outer, inner, at, long) => {
    for (let a = 0; a < outer; a++) for (let b = 0, s = -1; b <= inner; b++) {
      const on = b < inner && m.d[at(a, b)];
      if (on && s < 0) s = b;
      if (on || s < 0) continue;
      if (b - s > long) for (let k = s; k < b; k++) {
        let t = 1;
        for (let j = a - 1; j >= 0 && t <= thin && m.d[at(j, k)]; j--) t++;
        for (let j = a + 1; j < outer && t <= thin && m.d[at(j, k)]; j++) t++;
        if (t <= thin) wipe.push(at(a, k));
      }
      s = -1;
    }
  };
  scan(m.h, m.w, (y, x) => y * m.w + x, 1.05 * H);
  scan(m.w, m.h, (x, y) => y * m.w + x, 1.5 * H);
  for (const q of wipe) m.d[q] = 0;
  return wipe.length > 0;
}
async function readUpright(canvas) {
  const m = inkOf(canvas, 1.6);
  const items = [];
  const boxes = frames(m);
  const rest = { ...m, d: m.d.slice() };
  for (const f of boxes) {
    const r = await readFrame(m, f);
    if (!r) continue;
    if (r.basic && !/\d/.test(r.text)) r.letter = true;
    items.push({ ...r, frame: !r.basic, box: [f.x0, f.y0, f.x1, f.y1] });
    for (let y = Math.max(0, f.y0 - 2); y < Math.min(m.h, f.y1 + 3); y++) rest.d.fill(0, y * m.w + Math.max(0, f.x0 - 2), y * m.w + Math.min(m.w, f.x1 + 3));
  }
  let list = pieces(rest).filter((p) => p.px.length > 20);
  const heights = () => list.filter((p) => p.h > 14 && p.w / p.h < 1.7 && p.w / p.h > 0.12 && p.px.length / (p.w * p.h) > 0.08).map((p) => p.h).sort((a, b) => a - b);
  let tall = heights();
  if (tall.length) { // leaders and dimension lines that touch a character are cut off it
    const H = tall[Math.floor(tall.length * 0.75)];
    if (eraseLines(rest, H)) { list = pieces(rest).filter((p) => p.px.length > 20); tall = heights(); }
  }
  if (tall.length) {
    const H = tall[Math.floor(tall.length * 0.75)];
    const rings = list.filter((p) => p.h > 1.25 * H && p.w / p.h > 0.85 && p.w / p.h < 1.18 && p.px.length < 0.3 * p.w * p.h); // printed balloons
    list = list.filter((p) => !rings.some((r) => r === p || (p.x0 > r.x0 && p.x1 < r.x1 && p.y0 > r.y0 && p.y1 < r.y1)));
    const cut = (p) => (p.x0 <= 1 || p.y0 <= 1 || p.x1 >= m.w - 1 || p.y1 >= m.h - 1);
    list = list.filter((p) => p.h < 1.7 * H && p.w < 3 * H && !(p.h < 0.24 * H && p.w > 1.15 * H) && !(cut(p) && (p.h < 0.8 * H || p.w < 0.15 * H || p.h > 1.2 * H)));
    const rows = [];
    for (const p of list.filter((q) => q.h > 0.62 * H).sort((a, b) => b.h - a.h)) {
      const r = rows.find((o) => overlap(o.y0, o.y1, p.y0, p.y1) > (p.h < 0.86 * H ? 0.25 : 0.5) * Math.min(p.h, o.y1 - o.y0));
      if (r) r.list.push(p); else rows.push({ y0: p.y0, y1: p.y1, list: [p] });
    }
    for (const p of list.filter((q) => q.h <= 0.62 * H)) {
      const c = (p.y0 + p.y1) / 2;
      const r = rows.map((o) => [Math.max(0, o.y0 - c, c - o.y1), o]).sort((a, b) => a[0] - b[0])[0];
      if (r && r[0] < 0.45 * H) r[1].list.push(p);
    }
    for (const r of rows) {
      const sorted = r.list.sort((a, b) => a.x0 - b.x0);
      const groups = [[]];
      let end = null;
      for (const p of sorted) { if (end !== null && p.x0 - end > 2.4 * H) groups.push([]); groups[groups.length - 1].push(p); end = Math.max(end ?? 0, p.x1); }
      for (const g of groups) {
        const tallest = Math.max(...g.filter((p) => p.w / p.h > 0.3).map((p) => p.h), 0);
        const big = g.filter((p) => p.h > 0.86 * tallest && (p.w / p.h > 0.3 || p.h < 1.05 * tallest));
        if (!big.length || tallest < 0.62 * H) continue;
        const h = big.map((p) => p.h).sort((a, b) => a - b)[Math.floor(big.length / 2)];
        const base = big.map((p) => p.y1).sort((a, b) => a - b)[Math.floor(big.length / 2)];
        const t = await readLine(m, g, h, base);
        const b = joined(g);
        if (/\d/.test(t.text)) t.text = t.text.replace(/^(?:[I|]\s+)+|(?:\s+[I|])+$/g, ''); // a piece of an extension line
        if (t.text) items.push({ ...t, box: [b.x0, b.y0, b.x1, b.y1] });
      }
    }
  }
  const real = items.filter((i) => i.frame || /\d/.test(i.text) || (i.text.length > 2 && !i.letter));
  return (real.length ? real : items).sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
}
const good = (items) => items.reduce((s, i) => s + (/\d/.test(i.text) ? 1 : 0.2) * (i.sure ? 1.5 : 1) * Math.max(0, i.fit - 0.5), 0) / Math.sqrt(items.length || 1);

// canvas: the picture of the area. Returns the texts found, top to bottom: { text, sure, frame, box } with box in the canvas's pixels.
export async function readPicture(canvas) {
  const { width: w, height: h } = canvas;
  const up = await readUpright(canvas);
  if (h < w * 1.25 && good(up) > 0.35) return up;
  const turned = [];
  for (const dir of h >= w ? [1, -1] : []) { // text that runs up or down the sheet
    const [cv, x] = surface(h, w);
    x.translate(h / 2, w / 2); x.rotate((dir * Math.PI) / 2); x.drawImage(canvas, -w / 2, -h / 2);
    const items = await readUpright(cv);
    const back = ([a, b, c, d]) => (dir === 1 ? [b, h - c, d, h - a] : [w - d, a, w - b, c]);
    turned.push(items.map((i) => ({ ...i, box: back(i.box), turned: true })));
  }
  return [up, ...turned].sort((a, b) => good(b) - good(a))[0];
}
// Only the symbol of a tolerance frame, for drawings where the symbol is drawn and the rest is text.
export async function readSymbol(canvas) {
  const m = inkOf(canvas, 1.6);
  for (const f of frames(m)) if (f.cols.length > 2) { const r = await readFrame(m, f); if (r?.mark) return r.mark; }
  return '';
}
