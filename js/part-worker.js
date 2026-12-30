// Reads and meshes one small piece of a large STEP file at a time. Started by engine-worker.js.
import initOpenCascade from '../vendor/opencascade/opencascade.full.js';
import { CadEngine, errorText } from './cad-engine.js';

let engine = null;
let oc = null;

self.onmessage = async ({ data }) => {
  try {
    if (data.module) {
      oc = await initOpenCascade({
        instantiateWasm: (imports, done) => { WebAssembly.instantiate(data.module, imports).then(done); return {}; },
        print: () => {}, printErr: () => {},
      });
      engine = new CadEngine(oc);
      self.postMessage({ ready: true });
      return;
    }
    engine.read(data.bytes);
    const perFace = engine.facesPerShell(data.count);
    if (!perFace && data.count > 1) { self.postMessage({ unclear: true }); return; }
    const { buf, meta } = engine.mesh(data.quality);
    self.postMessage({ buf, meta, perFace: perFace || [meta.n_faces], heap: oc.HEAP8.length }, [buf]);
  } catch (e) {
    self.postMessage({ error: errorText(e) });
  }
};
