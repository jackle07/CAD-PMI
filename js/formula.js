// Calculated characteristics: a small formula reader. It never runs text as code.
// Names are characteristics (B003_DIST) or feature values (Circle_1.x, .y, .z, .d, .r). Angles are in degrees.
const RAD = Math.PI / 180;
const FN = { sqrt: Math.sqrt, abs: Math.abs, sin: (v) => Math.sin(v * RAD), cos: (v) => Math.cos(v * RAD), tan: (v) => Math.tan(v * RAD), asin: (v) => Math.asin(v) / RAD, acos: (v) => Math.acos(v) / RAD, atan: (v) => Math.atan(v) / RAD };
const LIST = { atan2: (a) => Math.atan2(a[0], a[1]) / RAD, max: (a) => Math.max(...a), min: (a) => Math.min(...a), sum: (a) => a.reduce((s, v) => s + v, 0), avg: (a) => a.reduce((s, v) => s + v, 0) / a.length, range: (a) => Math.max(...a) - Math.min(...a) };
export const FORMULA_WORDS = [...Object.keys(FN), ...Object.keys(LIST)];

export function evaluate(text, valueOf) {
  const src = String(text ?? ''); const re = /\s*(?:(\d+\.?\d*(?:e[-+]?\d+)?|\.\d+)|([A-Za-z_]\w*(?:\.[A-Za-z]+)?)|(.))/gy; const tok = [];
  let m; while (re.lastIndex < src.trimEnd().length && (m = re.exec(src))) tok.push(m[1] ? { n: Number(m[1]) } : m[2] ? { id: m[2] } : { c: m[3] });
  let i = 0; let depth = 0; const at = (c) => tok[i]?.c === c; const eat = (c) => { if (!at(c)) throw new Error(tok[i] ? `"${tok[i].c ?? tok[i].id ?? tok[i].n}" is not expected here` : `the formula ends too early${c === ')' ? ', a ) is missing' : ''}`); i++; };
  const sum = () => { let v = product(); while (at('+') || at('-')) { const c = tok[i++].c; const w = product(); v = c === '+' ? v + w : v - w; } return v; };
  const product = () => { let v = sign(); while (at('*') || at('/')) { const c = tok[i++].c; const w = sign(); if (c === '/' && w === 0) throw new Error('it divides by zero'); v = c === '*' ? v * w : v / w; } return v; };
  const sign = () => { if (at('-')) { i++; return -sign(); } if (at('+')) { i++; return sign(); } const v = atom(); if (at('^')) { i++; return v ** sign(); } return v; };
  const atom = () => {
    if (++depth > 500) throw new Error('the formula is too long');
    const t = tok[i]; if (!t) throw new Error('the formula ends too early'); if (t.n !== undefined) { i++; return t.n; }
    if (at('(')) { i++; const v = sum(); eat(')'); return v; }
    if (!t.id) throw new Error(`"${t.c}" is not expected here`); i++; const f = t.id.toLowerCase();
    if (at('(')) {
      if (!Object.hasOwn(FN, f) && !Object.hasOwn(LIST, f)) throw new Error(`there is no function "${t.id}"`);
      i++; const a = [sum()]; while (at(',') || at(';')) { i++; a.push(sum()); } eat(')');
      if (Object.hasOwn(FN, f) && a.length !== 1) throw new Error(`${f} takes one value`); if (f === 'atan2' && a.length !== 2) throw new Error('atan2 takes two values'); return Object.hasOwn(FN, f) ? FN[f](a[0]) : LIST[f](a);
    }
    if (f === 'pi') return Math.PI; const v = valueOf(t.id); if (v === null || v === undefined || Number.isNaN(v)) throw new Error(`"${t.id}" has no value`); return v;
  };
  if (!tok.length) throw new Error('type a formula'); const v = sum(); if (i < tok.length) eat('\0'); if (!Number.isFinite(v)) throw new Error('the result is not a number'); return v;
}
