// The row of buttons at the bottom right of the 3D view: what is drawn on the model. It changes only the picture, never the project, the program or the export.
const KEY = 'cad-pmi-show';
const svg = (d) => `<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ITEMS = [
  ['paths', 'Measuring paths', svg('<path d="M3 13c3-9 6 5 9-3 1-3 3-4 5-3"/><circle cx="3" cy="13" r="1.6" fill="currentColor"/><circle cx="10" cy="11" r="1.6" fill="currentColor"/><circle cx="17" cy="7" r="1.6" fill="currentColor"/>')],
  ['built', 'Constructed features', svg('<path d="M3 17L17 3"/><path d="M4 5l11 11" stroke-dasharray="2.5 2.5"/><circle cx="9.7" cy="10.4" r="2.2"/>')],
  ['names', 'Names of all features', svg('<path d="M3 6v5l6 6 7-7-6-6H5a2 2 0 0 0-2 2z"/><circle cx="6.8" cy="7.8" r=".9" fill="currentColor"/>')],
  ['callouts', 'PMI callouts', svg('<rect x="6" y="3" width="12" height="6" rx="1"/><path d="M11 3v6M6 6H4l-2 11"/>')],
  ['system', 'Coordinate system on the model', svg('<path d="M7 13V3M7 13h10M7 13l-4 4"/><path d="M5 5l2-2 2 2M15 11l2 2-2 2"/>')],
  ['travel', 'Travel moves of the program', svg('<path d="M3 15h4l3-9h7" stroke-dasharray="2.5 2.5"/><path d="M14.5 3.5L17 6l-2.5 2.5"/>')],
];
export function createShowBar(host, changed) {
  const show = { paths: true, built: true, names: false, system: true, travel: false }; let old = {};
  try { old = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* private window */ }
  for (const k of Object.keys(show)) if (typeof old[k] === 'boolean') show[k] = old[k];
  const box = document.getElementById('chk-pmi'); // the callouts keep their own switch above the view
  if (box && old.callouts === false) { box.checked = false; setTimeout(() => box.dispatchEvent(new Event('change')), 0); }
  const isOn = (k) => (k === 'callouts' ? Boolean(box?.checked) : show[k]);
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...show, callouts: isOn('callouts') })); } catch { /* private window */ } };
  const bar = document.createElement('div'); bar.className = 'show-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Show on the model');
  bar.innerHTML = ITEMS.filter(([k]) => k !== 'callouts' || box).map(([k, , icon]) => `<button type="button" data-show="${k}">${icon}</button>`).join(''); (document.getElementById('view-icons') || host).prepend(bar);
  let why = {}; // buttons that have nothing to show right now, with the reason
  const paint = () => { for (const b of bar.children) { const k = b.dataset.show; const name = ITEMS.find((x) => x[0] === k)[1]; const t = `${name}: ${why[k] || (isOn(k) ? 'shown. Click to hide' : 'hidden. Click to show')}`; b.setAttribute('aria-pressed', isOn(k)); b.classList.toggle('idle', Boolean(why[k])); if (b.title !== t) { b.title = t; b.setAttribute('aria-label', name); } } };
  const set = (k, on) => { show[k] = on; keep(); paint(); changed(); };
  bar.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.show; b.blur(); if (k === 'callouts') box.click(); else set(k, !show[k]); });
  box?.addEventListener('change', () => { keep(); paint(); });
  paint();
  return { show, set, update: (reasons) => { why = reasons; paint(); } };
}
