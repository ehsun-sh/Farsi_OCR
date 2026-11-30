// Runs Bina 0.4 Microscopy (Reza2kn, CC BY-NC 4.0) off the main thread with
// ONNX Runtime Web on the CPU (WASM). Model files are kept in Cache Storage.
import * as ort from './vendor/ort/ort.wasm.min.mjs';
import {MICRO_BASE} from './config.js';

// microscopy.js comes unmodified from the pinned model revision (see scripts/build.mjs).
const library = import(new URL(MICRO_BASE + 'microscopy.js', self.location.href).href);

let ocr = null;
let creating = null;

ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

async function load(url, cacheName) {
  let cache = null;
  try {
    cache = await caches.open(cacheName);
    const hit = await cache.match(url);
    if (hit) {
      const buf = new Uint8Array(await hit.arrayBuffer());
      self.postMessage({kind: 'download', url, loaded: buf.length, total: buf.length, cached: true});
      return buf;
    }
  } catch { cache = null; }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const total = +response.headers.get('content-length') || 0;
  const reader = response.body.getReader();
  const parts = [];
  let loaded = 0, last = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    const now = performance.now();
    if (now - last > 200) { last = now; self.postMessage({kind: 'download', url, loaded, total, cached: false}); }
  }
  const buf = new Uint8Array(loaded);
  let offset = 0;
  for (const p of parts) { buf.set(p, offset); offset += p.length; }
  self.postMessage({kind: 'download', url, loaded, total: loaded, cached: false});
  if (cache) cache.put(url, new Response(buf.slice(), {headers: {'content-type': 'application/octet-stream'}})).catch(() => {});
  return buf;
}

self.onmessage = async ({data: m}) => {
  const reply = (msg) => self.postMessage({...msg, requestId: m.requestId});
  try {
    if (m.type === 'initialize') {
      const t0 = performance.now();
      const {Microscopy} = await library;
      creating ??= Microscopy.create(ort, {
        reader: m.reader,
        executionProviders: ['wasm'],
        load: (name) => load(new URL(name, new URL(m.base, self.location.href)).href, m.cacheName),
      });
      ocr = await creating;
      reply({kind: 'ready', milliseconds: performance.now() - t0, threads: ort.env.wasm.numThreads});
    } else if (m.type === 'run') {
      if (!ocr) throw new Error('Model is not loaded');
      const t0 = performance.now();
      const result = await ocr.run({width: m.width, height: m.height, data: new Uint8ClampedArray(m.data)}, {single: !!m.single});
      reply({kind: 'result', result, milliseconds: performance.now() - t0});
    }
  } catch (error) {
    if (m.type === 'initialize') creating = null;
    reply({kind: 'error', error: String(error && error.message || error)});
  }
};
