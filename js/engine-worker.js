import initOpenCascade from '../vendor/opencascade/opencascade.full.js';
import { CadEngine, errorText } from './cad-engine.js';

let engine = null;
let openKey = null;

async function ready(report) {
  if (engine) return engine;
  report(2, 'Starting the CAD engine (first time downloads about 14 MB)...');
  const oc = await initOpenCascade({
    locateFile: (f) => new URL(`../vendor/opencascade/${f}`, import.meta.url).href,
    print: () => {}, printErr: () => {},
  });
  engine = new CadEngine(oc);
  return engine;
}

self.onmessage = async ({ data }) => {
  const { id, cmd, key, file, quality, links, datums } = data;
  const report = (pct, message) => self.postMessage({ id, pct, message });
  try {
    const eng = await ready(report);
    if (openKey !== key) {
      openKey = null;
      eng.read(new Uint8Array(await file.arrayBuffer()), report);
      openKey = key;
    }
    if (cmd === 'load') {
      const { buf, meta } = eng.mesh(quality, report);
      self.postMessage({ id, result: { buf, meta } }, [buf]);
    } else {
      self.postMessage({ id, result: eng.exportAp242(links, datums, report) });
    }
  } catch (e) {
    self.postMessage({ id, error: errorText(e) });
  }
};
