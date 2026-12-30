// The three windows (drawing, 3D model, side panel): change their width, undock them into floating windows, dock them again.
// The arrangement is kept in this browser between visits. It holds sizes only, nothing about the part.
const KEY = 'cadpmi.windows';
const NAMES = { pdf: 'drawing', cad: '3D model', side: 'side panel' };
const MIN = { pdf: 240, cad: 260, side: 290 };
const START = () => ({ order: ['pdf', 'cad', 'side'], w: { pdf: 34, cad: 46.6, side: 19.4 }, float: {} });

export function initLayout({ workspace, panes, resetButton }) {
  const ids = Object.keys(NAMES);
  let lay = START();
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && ids.every((k) => s.order.includes(k) && s.w[k] > 0)) lay = { order: s.order.filter((k) => ids.includes(k)), w: s.w, float: s.float || {} };
  } catch { /* start with the normal arrangement */ }
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(lay)); } catch { /* private window */ } };
  const docked = () => lay.order.filter((k) => !lay.float[k]);
  const clamp = (v, a, b) => Math.max(a, Math.min(Math.max(a, b), v));
  let top = 20;

  const splitters = [0, 1].map((i) => {
    const el = document.createElement('div');
    el.className = 'splitter';
    el.tabIndex = 0;
    el.setAttribute('role', 'separator');
    el.setAttribute('aria-orientation', 'vertical');
    el.setAttribute('aria-label', 'Change the width of the windows');
    el.title = 'Drag to change the width. Double-click for the normal widths.';
    workspace.append(el);
    const shift = (dx) => {
      const list = docked();
      const [a, b] = [list[i], list[i + 1]];
      const [wa, wb] = [panes[a].offsetWidth, panes[b].offsetWidth];
      const na = clamp(wa + dx, MIN[a], wa + wb - MIN[b]);
      const px = Object.fromEntries(list.map((k) => [k, panes[k].offsetWidth]));
      px[a] = na;
      px[b] = wa + wb - na;
      Object.assign(lay.w, px); // widths in pixels work as shares too
      for (const k of ids) if (!list.includes(k)) lay.w[k] = lay.w[k] > 100 ? lay.w[k] : (lay.w[k] / 100) * workspace.offsetWidth;
      show();
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      let x = e.clientX;
      track(el, e, (ev) => { const before = el.getBoundingClientRect().left; shift(ev.clientX - x); x += el.getBoundingClientRect().left - before; }, keep);
    });
    el.addEventListener('dblclick', () => { lay.w = START().w; show(); keep(); });
    el.addEventListener('keydown', (e) => { const d = { ArrowLeft: -20, ArrowRight: 20 }[e.key]; if (d) { e.preventDefault(); shift(d); keep(); } });
    return el;
  });
  const drop = document.createElement('div');
  drop.className = 'dock-drop hidden';
  workspace.append(drop);

  function track(el, e, move, done) {
    el.setPointerCapture(e.pointerId);
    document.body.classList.add('arranging');
    const end = () => {
      el.removeEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel']) el.removeEventListener(t, end);
      document.body.classList.remove('arranging');
      done();
    };
    el.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, end);
  }

  const buttons = {};
  for (const k of ids) {
    const pane = panes[k];
    const head = pane.querySelector('.pane-header');
    const b = document.createElement('button');
    b.className = 'btn btn-xs btn-dock';
    b.type = 'button';
    buttons[k] = b;
    head.append(b);
    b.addEventListener('click', () => (lay.float[k] ? dock(k) : undock(k)));
    pane.addEventListener('pointerdown', () => { if (lay.float[k]) pane.style.zIndex = ++top > 45 ? (top = 21) : top; }, true);
    head.addEventListener('pointerdown', (e) => { // drag by the title bar
      if (e.button !== 0 || e.target.closest('button, input, select, label')) return;
      e.preventDefault();
      const from = pane.getBoundingClientRect();
      const [x0, y0] = [e.clientX, e.clientY];
      let side = null;
      const wasFloating = Boolean(lay.float[k]);
      track(head, e, (ev) => {
        if (!lay.float[k]) {
          if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 12) return;
          undock(k, { x: from.left, y: from.top, w: Math.min(from.width, 720), h: Math.min(from.height, 520) });
        }
        const f = lay.float[k];
        f.x = clamp((wasFloating ? from.left : Math.max(from.left, x0 - f.w + 40)) + ev.clientX - x0, 80 - f.w, innerWidth - 80);
        f.y = clamp(from.top + ev.clientY - y0, 0, innerHeight - 36);
        const r = workspace.getBoundingClientRect();
        side = ev.clientX < r.left + 28 ? 'left' : ev.clientX > r.right - 28 ? 'right' : null;
        drop.className = `dock-drop ${side || 'hidden'}`;
        show();
      }, () => { drop.className = 'dock-drop hidden'; if (side) dock(k, side); keep(); });
    });
    for (const edge of ['e', 's', 'se', 'w', 'sw']) {
      const grip = document.createElement('div');
      grip.className = `float-grip ${edge}`;
      pane.append(grip);
      grip.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !lay.float[k]) return;
        e.preventDefault();
        const f = { ...lay.float[k] };
        track(grip, e, (ev) => {
          const [dx, dy] = [ev.clientX - e.clientX, ev.clientY - e.clientY];
          const g = lay.float[k];
          if (edge.includes('e')) g.w = clamp(f.w + dx, MIN[k], innerWidth);
          if (edge.includes('s')) g.h = clamp(f.h + dy, 160, innerHeight);
          if (edge.includes('w')) { g.w = clamp(f.w - dx, MIN[k], innerWidth); g.x = f.x + f.w - g.w; }
          show();
        }, keep);
      });
    }
  }

  function undock(k, at) {
    const r = panes[k].getBoundingClientRect();
    lay.float[k] = at || { x: r.left + 30, y: r.top + 30, w: Math.min(r.width, 720), h: Math.min(r.height - 60, 640) };
    panes[k].style.zIndex = ++top;
    show();
    keep();
  }
  function dock(k, side) {
    delete lay.float[k];
    if (side) { lay.order = lay.order.filter((x) => x !== k); lay.order[side === 'left' ? 'unshift' : 'push'](k); }
    show();
    keep();
  }

  function show() {
    const list = docked();
    for (const k of ids) {
      const f = lay.float[k];
      const { style, classList } = panes[k];
      classList.toggle('floating', Boolean(f));
      style.order = f ? '' : list.indexOf(k) * 2;
      style.flex = f ? '' : `${lay.w[k]} 1 0`;
      style.minWidth = f ? '' : `${MIN[k]}px`;
      for (const [p, v] of [['left', 'x'], ['top', 'y'], ['width', 'w'], ['height', 'h']]) style[p] = f ? `${f[v]}px` : '';
      if (!f) style.zIndex = '';
      buttons[k].textContent = f ? 'Dock' : '⧉';
      buttons[k].title = f ? `Put the ${NAMES[k]} back in its place` : `Undock the ${NAMES[k]} into its own window`;
      buttons[k].setAttribute('aria-label', buttons[k].title);
    }
    splitters.forEach((el, i) => { el.style.order = i * 2 + 1; el.classList.toggle('hidden', i > list.length - 2); });
    resetButton.classList.toggle('hidden', JSON.stringify(lay) === JSON.stringify(START()));
  }
  function fit() { // floating windows stay reachable on a smaller screen
    for (const f of Object.values(lay.float)) { f.w = Math.min(f.w, innerWidth); f.h = Math.min(f.h, innerHeight - 46); f.x = clamp(f.x, 80 - f.w, innerWidth - 80); f.y = clamp(f.y, 0, innerHeight - 60); }
    show();
  }
  addEventListener('resize', fit);
  resetButton.addEventListener('click', () => { lay = START(); show(); keep(); });
  fit();
}

// The axes in the corner of the 3D view. Colours: X red, Y green, Z blue.
export function createAxes(host, camera) {
  const S = 92;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'axes');
  svg.setAttribute('viewBox', `0 0 ${S} ${S}`);
  svg.setAttribute('role', 'img');
  const make = (tag, attrs, into) => { const e = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); into.append(e); return e; };
  const parts = [['X', '#f87171'], ['Y', '#4ade80'], ['Z', '#60a5fa']].map(([t, color]) => {
    const g = make('g', {}, svg);
    const line = make('line', { stroke: color, 'stroke-width': 2.5, 'stroke-linecap': 'round', x1: S / 2, y1: S / 2 }, g);
    const head = make('polygon', { fill: color }, g);
    const text = make('text', { fill: color, 'font-size': 13, 'font-weight': 700, 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g);
    text.textContent = t;
    return { g, line, head, text };
  });
  const name = document.createElement('div');
  name.className = 'axes-name';
  const box = document.createElement('div');
  box.className = 'axes-box';
  box.append(svg, name);
  host.append(box);
  let frame = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
  let last = '';
  let dirty = true;
  return {
    set(system) { // null: the CAD's own axes
      frame = system?.frame || { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
      name.textContent = system?.name || 'CAD';
      svg.setAttribute('aria-label', `Axes of ${system ? system.name : 'the CAD'}`);
      dirty = true;
    },
    update() {
      const e = camera.matrixWorld.elements;
      const key = [0, 1, 2, 4, 5, 6].map((i) => e[i].toFixed(4)).join();
      if (key === last && !dirty) return;
      last = key;
      dirty = false;
      const ends = ['x', 'y', 'z'].map((k, i) => {
        const a = frame[k];
        const along = (o) => a[0] * e[o] + a[1] * e[o + 1] + a[2] * e[o + 2];
        return { i, x: along(0), y: -along(4), z: along(8) };
      });
      for (const { i, x, y } of ends.sort((p, q) => p.z - q.z)) { // the axis nearest the viewer is drawn last
        const { g, line, head, text } = parts[i];
        const l = Math.hypot(x, y);
        const [u, v] = l > 1e-6 ? [x / l, y / l] : [0, 0];
        const c = S / 2;
        const at = (r, s = 0) => [c + x * r - v * s, c + y * r + u * s];
        const [tx, ty] = at(30);
        line.setAttribute('x2', tx);
        line.setAttribute('y2', ty);
        const k = Math.min(1, l * 2);
        const b = [tx - u * 7 * k, ty - v * 7 * k];
        head.setAttribute('points', [[tx + u * 2, ty + v * 2], [b[0] - v * 3.5, b[1] + u * 3.5], [b[0] + v * 3.5, b[1] - u * 3.5]].map((p) => p.map((n) => n.toFixed(1)).join()).join(' '));
        text.setAttribute('x', c + x * 30 + u * 9);
        text.setAttribute('y', c + y * 30 + v * 9);
        svg.append(g);
      }
    },
  };
}
