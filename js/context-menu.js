// A right-click menu and a small question box. No app logic here.
// item: { label, icon?, key?, run?, sub?: [items], danger?, checked? } or { head: text } or '-'. Falsy items are skipped.
let open = null;
export function closeMenu() { open?.close(); }

export function showMenu(x, y, items) {
  closeMenu(); const before = document.activeElement; const levels = [];
  const drop = (n) => { while (levels.length > n) levels.pop().remove(); };
  const close = () => { drop(0); open = null; for (const [t, f] of listeners) window.removeEventListener(t, f, true); if (document.activeElement === document.body) before?.focus?.({ preventScroll: true }); };
  const tidy = (list) => list.filter(Boolean).filter((v, i, a) => v !== '-' || (i && i < a.length - 1 && a[i - 1] !== '-' && !a[i - 1].head)).filter((v) => v === '-' || !v.sub || v.sub.filter(Boolean).length);
  function level(list, px, py, parent) {
    const el = document.createElement('div'); el.className = 'ctx-menu'; el.setAttribute('role', 'menu'); el.addEventListener('contextmenu', (e) => e.preventDefault()); const n = levels.length;
    for (const it of tidy(list)) {
      if (it === '-') { el.append(Object.assign(document.createElement('div'), { className: 'ctx-sep' })); continue; }
      if (it.head) { el.append(Object.assign(document.createElement('div'), { className: 'ctx-head', textContent: it.head })); continue; }
      const b = document.createElement('button'); b.type = 'button'; b.className = `ctx-item${it.danger ? ' danger' : ''}`; b.setAttribute('role', 'menuitem');
      for (const [c, t] of [['ctx-icon', it.checked ? '✓' : it.icon || ''], ['ctx-label', it.label], ['ctx-key', it.sub ? '▸' : it.key || '']]) b.append(Object.assign(document.createElement('span'), { className: c, textContent: t }));
      const enter = (focus) => { drop(n + 1); el.querySelectorAll('.open').forEach((o) => o.classList.remove('open')); if (it.sub) { b.classList.add('open'); const r = b.getBoundingClientRect(); const next = level(it.sub, r.right - 3, r.top - 5, r); if (focus) next.querySelector('button')?.focus(); } };
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { b.focus({ preventScroll: true }); enter(); } }); b.addEventListener('click', () => { if (it.sub) { enter(true); return; } close(); it.run(); }); b.enter = enter; el.append(b);
    }
    document.body.append(el); levels.push(el); const w = el.offsetWidth; const h = el.offsetHeight;
    el.style.left = `${Math.max(4, px + w > innerWidth - 4 ? (parent ? parent.left - w + 3 : px - w) : px)}px`; el.style.top = `${Math.max(4, Math.min(py, innerHeight - h - 4))}px`; return el;
  }
  const inside = (t) => levels.some((l) => l.contains(t));
  const listeners = [['pointerdown', (e) => { if (!inside(e.target)) close(); }], ['wheel', (e) => { if (!inside(e.target)) close(); }], ['resize', close], ['blur', (e) => { if (e.target === window) close(); }],
    ['keydown', (e) => {
      const el = levels[levels.length - 1]; const list = [...el.querySelectorAll('button')]; const i = list.indexOf(document.activeElement); const go = { ArrowDown: () => list[(i + 1) % list.length].focus(), ArrowUp: () => list[(i <= 0 ? list.length : i) - 1].focus(), Home: () => list[0].focus(), End: () => list[list.length - 1].focus(),
        ArrowRight: () => { if (list[i]?.lastChild.textContent === '▸') list[i].enter(true); }, ArrowLeft: () => { if (levels.length > 1) { drop(levels.length - 1); levels[levels.length - 1].querySelector('.open')?.focus(); } }, Escape: close, Tab: close }[e.key];
      e.stopPropagation(); if (go) { e.preventDefault(); go(); }
    }]];
  level(items, x, y); for (const [t, f] of listeners) window.addEventListener(t, f, true); levels[0].tabIndex = -1; levels[0].focus({ preventScroll: true }); open = { close };
}

// Resolves to true when the user agrees.
export function ask(title, lines, yes, no = 'Cancel', look = 'btn-danger') {
  return new Promise((ok) => {
    const back = document.createElement('div'); back.className = 'modal-backdrop'; const box = document.createElement('div'); box.className = 'modal modal-small'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-label', title);
    const head = Object.assign(document.createElement('div'), { className: 'modal-header' }); head.append(Object.assign(document.createElement('h3'), { textContent: title })); const body = Object.assign(document.createElement('div'), { className: 'modal-body' });
    for (const l of lines) body.append(Object.assign(document.createElement('p'), { textContent: l })); const row = Object.assign(document.createElement('div'), { className: 'field-row unsaved-actions' });
    const done = (v) => { back.remove(); window.removeEventListener('keydown', key, true); ok(v); }; const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    const b1 = Object.assign(document.createElement('button'), { className: 'btn', textContent: no, type: 'button' }); const b2 = Object.assign(document.createElement('button'), { className: `btn ${look}`, textContent: yes, type: 'button' });
    b1.onclick = () => done(false); b2.onclick = () => done(true); row.append(b1, b2); body.append(row); box.append(head, body); back.append(box); document.body.append(back); window.addEventListener('keydown', key, true); b1.focus();
  });
}

// Asks for one line of text. check(text) returns the text to use, or { error }. Resolves to null when the user cancels.
export function askText(title, hint, value, check, yes = 'OK') {
  return new Promise((ok) => {
    const make = (tag, props) => Object.assign(document.createElement(tag), props); const before = document.activeElement;
    const back = make('div', { className: 'modal-backdrop' }); const box = make('form', { className: 'modal modal-small' }); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', title); box.noValidate = true;
    const head = make('div', { className: 'modal-header' }); head.append(make('h3', { textContent: title })); const body = make('div', { className: 'modal-body' });
    const input = make('input', { className: 'input', type: 'text', value, autocomplete: 'off' }); input.setAttribute('aria-label', title); const note = make('p', { className: 'muted-xs mt-sm', textContent: hint });
    const done = (v) => { back.remove(); window.removeEventListener('keydown', key, true); before?.focus?.({ preventScroll: true }); ok(v); }; const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
    const no = make('button', { className: 'btn', textContent: 'Cancel', type: 'button' }); no.onclick = () => done(null); const row = make('div', { className: 'field-row unsaved-actions' }); row.append(no, make('button', { className: 'btn btn-primary', textContent: yes, type: 'submit' }));
    box.addEventListener('submit', (e) => { e.preventDefault(); const v = check(input.value); if (v?.error) { note.textContent = v.error; note.style.color = 'var(--red)'; input.focus(); } else done(v); });
    body.append(input, note, row); box.append(head, body); back.append(box); document.body.append(back); window.addEventListener('keydown', key, true); input.focus(); input.select();
  });
}
