// Drawing pages and balloon detection with pdf.js; same rules as the desktop app's pdf_engine.py.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

const asset = (p) => new URL(`../vendor/pdfjs/${p}`, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = asset('pdf.worker.min.mjs');
const MAX_PIXELS = 24e6;
const mul = (m, n) => pdfjs.Util.transform(m, n);

function pathBox(data, m) {
  let [x0, y0, x1, y1, curves, items] = [Infinity, Infinity, -Infinity, -Infinity, 0, 0];
  const pt = (x, y) => {
    const X = m[0] * x + m[2] * y + m[4];
    const Y = m[1] * x + m[3] * y + m[5];
    x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
  };
  const boxes = [];
  const flush = () => { if (items) boxes.push({ x0, y0, x1, y1, curves, items }); [x0, y0, x1, y1, curves, items] = [Infinity, Infinity, -Infinity, -Infinity, 0, 0]; };
  for (let i = 0; i < data.length;) {
    const op = data[i++];
    if (op === 0) { flush(); pt(data[i], data[i + 1]); i += 2; } // move
    else if (op === 1) { pt(data[i], data[i + 1]); i += 2; items++; } // line
    else if (op === 2) { pt(data[i], data[i + 1]); pt(data[i + 2], data[i + 3]); pt(data[i + 4], data[i + 5]); i += 6; items++; curves++; } // cubic
    else if (op === 3) { pt(data[i], data[i + 1]); pt(data[i + 2], data[i + 3]); i += 4; items++; curves++; } // quadratic
  }
  flush();
  return boxes;
}

// GD&T fonts keep their symbols on plain letters (the AutoCAD gdt layout, which other CAD programs also use).
const GDT_LETTERS = { a: '∠', b: '⊥', c: '⏥', d: '⌓', e: '○', f: '∥', g: '⌭', h: '↗', i: '⌯', j: '⌖', k: '⌒', l: 'Ⓛ', m: 'Ⓜ', n: 'Ø', p: 'Ⓟ', r: '◎', t: '⌰', u: '⏤' };
function gdtText(page, item) {
  if (!/[a-u]/.test(item.str)) return item.str;
  let name = '';
  try { name = page.commonObjs.get(item.fontName)?.name || ''; } catch { /* font not loaded */ }
  return /gdt/i.test(name) ? item.str.replace(/[a-u]/g, (c) => GDT_LETTERS[c] || c) : item.str;
}

async function findCircles(page, viewport) {
  const { OPS } = pdfjs;
  const ops = await page.getOperatorList();
  const circles = [];
  const stack = [];
  let m = viewport.transform;
  let paths = 0;
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k];
    const args = ops.argsArray[k];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || viewport.transform;
    else if (fn === OPS.transform) m = mul(m, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(m); if (args[0]) m = mul(m, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) m = stack.pop() || viewport.transform;
    else if (fn === OPS.constructPath) {
      if (++paths > 25000) return null; // very dense sheets: skip circle detection, as the desktop app does
      for (const data of args[1] || []) {
        if (!data || !data.length) continue;
        for (const b of pathBox(data, m)) {
          const w = b.x1 - b.x0;
          const h = b.y1 - b.y0;
          if (w < 10 || h < 10 || w > 180 || h > 180 || w / h < 0.72 || w / h > 1.38) continue;
          if (b.curves || b.items >= 8) circles.push([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, 0.25 * (w + h)]);
        }
      }
    }
  }
  return circles;
}

export class PdfDrawing {
  static async open(name, bytes, scale) {
    const self = new PdfDrawing();
    self.name = name;
    self.scale = scale;
    self.urls = new Map();
    self.task = pdfjs.getDocument({ data: bytes, cMapUrl: asset('cmaps/'), cMapPacked: true,
      standardFontDataUrl: asset('standard_fonts/'), wasmUrl: asset('wasm/'), isEvalSupported: false });
    self.doc = await self.task.promise;
    self.pages = [];
    self.marks = { mine: [], removed: [], covers: [] }; // the user's own balloons, printed ones that no longer count, and white spots over printed ones
    self.index = new Map();
    for (let p = 0; p < self.doc.numPages; p++) await self.scan(p);
    return self;
  }

  async scan(p) {
    const page = await this.doc.getPage(p + 1);
    const vp = page.getViewport({ scale: this.scale });
    const seen = await findCircles(page, vp);
    if (!seen) this.dense = true;
    const circles = seen || [];
    const words = [];
    const found = new Map();
    const { items } = await page.getTextContent();
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const m = mul(vp.transform, it.transform);
      const size = Math.hypot(m[2], m[3]) || 1;
      const len = it.width * this.scale;
      const dir = Math.hypot(m[0], m[1]) || 1;
      const [ux, uy] = [m[0] / dir, m[1] / dir];
      const [nx, ny] = [m[2] / size, m[3] / size];
      words.push({ s: gdtText(page, it), x: m[4], y: m[5], u: [ux, uy], v: [nx, ny], size, len });
      for (const w of it.str.matchAll(/\S+/g)) {
        if (!/^\d+$/.test(w[0])) continue;
        const n = Number(w[0]);
        if (n <= 0 || n > 9999) continue;
        const at = (len * (w.index + w[0].length / 2)) / it.str.length;
        let cx = m[4] + ux * at + nx * size * 0.35;
        let cy = m[5] + uy * at + ny * size * 0.35;
        let r = Math.max(1.25 * size * 1.2, 10);
        let circled = false;
        for (const [x, y, cr] of circles) {
          if (Math.hypot(cx - x, cy - y) <= cr * 0.65 && r <= cr * 1.45) { [cx, cy, r, circled] = [x, y, cr, true]; break; }
        }
        const edge = Math.min(cx, cy, vp.width - cx, vp.height - cy) < 0.035 * Math.max(vp.width, vp.height); // zone numbers in the border
        const e = { n, page: p, cx: +cx.toFixed(1), cy: +cy.toFixed(1), r: +r.toFixed(1), circled, edge };
        if (!found.has(n) || circled || (found.get(n).edge && !edge)) found.set(n, e);
        if (!this.index.has(n) || (circled && !this.index.get(n).circled) || (this.index.get(n).edge && !edge)) this.index.set(n, e);
      }
    }
    this.words ||= [];
    this.words[p] = words;
    this.pages.push({ page: p, width: +vp.width.toFixed(1), height: +vp.height.toFixed(1),
      balloons: [...found.values()].sort((a, b) => a.n - b.n) });
    page.cleanup();
  }

  async pageUrl(p) {
    if (this.urls.has(p)) return this.urls.get(p);
    const page = await this.doc.getPage(p + 1);
    let vp = page.getViewport({ scale: this.scale * 2 });
    const over = (vp.width * vp.height) / MAX_PIXELS;
    if (over > 1) vp = page.getViewport({ scale: (this.scale * 2) / Math.sqrt(over) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp, background: '#fff' }).promise;
    const blob = await new Promise((r) => { canvas.toBlob(r, 'image/jpeg', 0.88); });
    if (!blob) throw new Error('This drawing page is too large to show');
    const url = URL.createObjectURL(blob);
    this.urls.set(p, url);
    return url;
  }

  // A picture of a part [x0, y0, x1, y1] of a page, for reading text that is not stored as text. k: pixels per picture unit.
  async area(p, [x0, y0, x1, y1], k = 5) {
    const page = await this.doc.getPage(p + 1);
    const s = Math.min(k, Math.sqrt(12e6 / ((x1 - x0) * (y1 - y0))));
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((x1 - x0) * s);
    canvas.height = Math.ceil((y1 - y0) * s);
    const viewport = page.getViewport({ scale: this.scale * s, offsetX: -x0 * s, offsetY: -y0 * s });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await page.render({ canvas, canvasContext: ctx, viewport, background: '#fff' }).promise;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    for (const b of this.pages[p].balloons) { // a balloon is not part of the text
      if (!b.circled) continue;
      ctx.beginPath(); ctx.arc((b.cx - x0) * s, (b.cy - y0) * s, b.r * 1.1 * s, 0, 7); ctx.fill();
    }
    return { canvas, k: s };
  }

  // Printed numbers that count as balloons. On a drawing without circles, plain numbers are dimensions and not
  // balloons, unless they run 1, 2, 3... or the drawing was too dense to look for circles.
  printed() {
    const all = [...this.index.values()];
    let run = 0;
    for (let k = 1, hit = 0; k <= 9999 && k - hit < 4 + k * 0.2; k++) { if (this.index.has(k) && !this.index.get(k).edge) { hit++; if (hit >= k * 0.8) run = k; } }
    const keep = this.dense || run >= 8 || all.some((b) => b.circled);
    const off = new Set(this.marks.removed);
    const mine = new Set(this.marks.mine.map((b) => b.n));
    return (b) => keep && !off.has(`${b.page}:${b.n}`) && !mine.has(b.n);
  }

  async toPdf(p, x, y) {
    const page = await this.doc.getPage(p + 1);
    return page.getViewport({ scale: this.scale }).convertToPdfPoint(x, y);
  }

  summary() {
    const ok = this.printed();
    const { mine } = this.marks;
    const pages = this.pages.map((p) => ({ ...p, balloons: [...p.balloons.filter(ok), ...mine.filter((b) => b.page === p.page).map((b) => ({ ...b, mine: true, circled: true }))].sort((a, b) => a.n - b.n) }));
    const all = [...[...this.index.values()].filter(ok), ...mine.map(() => ({ circled: true }))];
    return { pdf_name: this.name, pdf_path: this.name, page_count: this.pages.length, scale: this.scale,
      total_balloons: all.length, circled_balloons: all.filter((b) => b.circled).length, pages, marks: this.marks };
  }

  close() {
    this.urls.forEach((u) => URL.revokeObjectURL(u));
    this.task.destroy();
  }
}
