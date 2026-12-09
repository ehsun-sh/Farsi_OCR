// Runs Ketab OCR (iw4p, Apache-2.0) off the main thread with ONNX Runtime Web
// on the CPU (WASM). Model files are kept in Cache Storage.
import * as ort from './vendor/ort/ort.wasm.min.mjs';
import {KetabOCR} from './ketab-runner.js';
import {loadCached} from './model-fetch.js';

let ocr = null;
let creating = null;

ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

self.onmessage = async ({data: m}) => {
  const reply = (msg) => self.postMessage({...msg, requestId: m.requestId});
  try {
    if (m.type === 'initialize') {
      const t0 = performance.now();
      creating ??= KetabOCR.create(ort, {
        reader: m.reader,
        lines: m.lines,
        load: (name) => loadCached(new URL(name, new URL(m.base, self.location.href)).href, m.cacheName),
      });
      ocr = await creating;
      reply({kind: 'ready', milliseconds: performance.now() - t0, threads: ort.env.wasm.numThreads});
    } else if (m.type === 'run') {
      if (!ocr) throw new Error('Model is not loaded');
      const t0 = performance.now();
      const result = await ocr.run({width: m.width, height: m.height, data: new Uint8ClampedArray(m.data)});
      reply({kind: 'result', result, milliseconds: performance.now() - t0});
    }
  } catch (error) {
    if (m.type === 'initialize') creating = null;
    reply({kind: 'error', error: String(error && error.message || error)});
  }
};
