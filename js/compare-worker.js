// Compares two CAD versions and works out where the user's work goes, off the page's own thread.
import { compare, isStill, moveBy, placeText, prepare, rankPlaces, readMesh } from './compare.js';
import { carry } from './carry.js';

const STATES = ['same', 'outline', 'changed', 'removed', 'added', 'fixture'];
let pre = null; let work = null; let cmp = null; let last = ''; let done = null;

function start({ old, neu, fixture, work: w }) {
  const side = (m) => ({ mesh: readMesh(m.buf), faces: m.faces, shells: m.shells, quality: m.quality }); pre = prepare(side(old), side(neu), fixture); rankPlaces(pre); work = w; cmp = null; last = '';
}
function look(want) {
  const key = JSON.stringify([want.place, want.part, want.fixture]); if (!cmp || key !== last) { cmp = compare(pre, want); last = key; }
  done = carry(pre, cmp, work, want); const list = (map) => { const ids = [...map.keys()]; return { ids: Uint32Array.from(ids), states: Uint8Array.from(ids, (id) => STATES.indexOf(map.get(id).fixture ? 'fixture' : map.get(id).state)) }; }; const top = pre.places[0].score;
  const lost = done.features.filter((f) => f.state === 'missing').map((f) => f.id);
  return { places: pre.places.map((p) => ({ text: placeText(p.T), still: isStill(p.T), like: p.score > top - 0.02 })), place: want.place || 0, T: cmp.T, still: cmp.still, alike: cmp.alike, counts: cmp.counts, changes: cmp.changes, bodies: cmp.bodies, olds: list(cmp.olds), news: list(cmp.news), oldFixture: [...pre.fix],
    features: done.features, chars: done.chars, systems: done.systems, paths: work.project.paths.length, notes: done.notes, lost };
}

self.onmessage = ({ data }) => {
  try {
    if (data.start) { start(data.start); self.postMessage({ id: data.id, result: true }); return; }
    const result = data.finish ? { ...done, fixture: cmp.bodies.filter((b) => b.fixture).flatMap((b) => b.faces), origin: moveBy(cmp.T, [0, 0, 0]), place: placeText(cmp.T), counts: cmp.counts } : look(data.want || {});
    self.postMessage({ id: data.id, result });
  } catch (e) { console.error(e); self.postMessage({ id: data.id, error: e.message }); }
};
