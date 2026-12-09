// The OCR models the site can run, behind one small interface, for the
// benchmark page (benchmark.js):
//
//   const model = WEB_MODELS[id].create();
//   await model.load(onStatus);        // download / read from cache and start the model
//   const text = await model.read(blob); // one page image -> plain text
//   model.close();
//
// To benchmark a new web model, add an entry here (and the same model in the
// desktop app's cli.py if it runs there too). It reads pages exactly the way
// the main page (app.js) does.
import {APPROX_DOWNLOAD_MB, BINA_CACHE_NAME, BINA_CANDIDATE_SHA256, BINA_SOURCE_STEP, PROMPTS,
  MICRO_BASE, MICRO_CACHE_NAME, MICRO_DOWNLOAD_MB, MICRO_READER,
  KETAB_BASE, KETAB_CACHE_NAME, KETAB_DOWNLOAD_MB, KETAB_LINES, KETAB_READER} from './config.js';
import {BinaClient, LayoutClient, PageModelClient, modelResolveBase} from './bina-client.js';

const fa = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_IMAGE_WIDTH = 1600; // Koochik: same limit as app.js

async function imageToCanvas(blob, maxWidth = Infinity) {
  const bitmap = await createImageBitmap(blob, {imageOrientation: 'from-image'});
  let {width, height} = bitmap;
  const scale = Math.min(1, maxWidth / width, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)));
  width = Math.max(1, Math.round(width * scale));
  height = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', {alpha: false});
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return canvas;
}

const canvasToPng = (canvas) => new Promise((resolve, reject) => canvas.toBlob(
  (blob) => blob ? blob.arrayBuffer().then(resolve, reject) : reject(new Error('Could not encode PNG')), 'image/png'));

// Microscopy and Ketab: whole pages in a CPU (WASM) worker.
function pageModel(spec) {
  let client = null;
  return {
    async load(onStatus = () => {}) {
      const downloads = new Map();
      client = new PageModelClient({
        worker: spec.worker,
        onDownload: (m) => {
          downloads.set(m.url, m);
          let loaded = 0;
          for (const d of downloads.values()) loaded += d.loaded;
          onStatus(`دانلود یا خواندن مدل: ${fa(Math.round(loaded / 1e6))} از حدود ${fa(spec.downloadMB)} مگابایت`);
        },
      });
      const ready = await client.initialize(spec.init);
      return {threads: ready.threads};
    },
    async read(blob) {
      const canvas = await imageToCanvas(blob);
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      canvas.width = canvas.height = 0;
      return (await client.run(pixels)).text;
    },
    close() { client?.close(); },
  };
}

// Koochik: WebGPU; each page is cut into blocks (layout-worker.js) that are read one by one.
function koochikModel() {
  let client = null, layout = null;
  return {
    async load(onStatus = () => {}) {
      if (!navigator.gpu || !await navigator.gpu.requestAdapter().catch(() => null)) {
        throw new Error('این مرورگر WebGPU ندارد؛ مدل Koochik بدون WebGPU اجرا نمی‌شود.');
      }
      const downloads = new Map();
      client = new BinaClient({
        resolveBase: await modelResolveBase(),
        onDownload: (m) => {
          downloads.set(m.url, m);
          let loaded = 0;
          for (const d of downloads.values()) loaded += d.loaded;
          onStatus(`دانلود یا خواندن مدل: ${fa(Math.round(loaded / 1e6))} از حدود ${fa(APPROX_DOWNLOAD_MB)} مگابایت`);
        },
      });
      const ready = await client.initialize();
      if (ready.source_step !== BINA_SOURCE_STEP || ready.candidate_sha256 !== BINA_CANDIDATE_SHA256) {
        throw new Error('نسخهٔ مدل با نسخهٔ مورد انتظار یکی نیست');
      }
      layout = new LayoutClient();
      const adapter = await navigator.gpu.requestAdapter();
      const info = adapter?.info || {};
      return {gpu: [info.vendor, info.architecture, info.description].filter(Boolean).join(' ')};
    },
    async read(blob) {
      const png = await canvasToPng(await imageToCanvas(blob, MAX_IMAGE_WIDTH));
      const {regions} = await layout.partition(png);
      const texts = [];
      for (const region of regions) {
        const result = await client.transcribe(region.png, PROMPTS.text);
        texts.push(result.selected.ocr_prediction);
      }
      return texts.filter(Boolean).join('\n');
    },
    close() { client?.close(); layout?.worker.terminate(); },
  };
}

export const WEB_MODELS = {
  microscopy: {
    label: 'Bina 0.4 Microscopy', device: 'CPU (WASM)', downloadMB: MICRO_DOWNLOAD_MB,
    cache: {name: MICRO_CACHE_NAME, marker: MICRO_READER},
    create: () => pageModel({
      worker: './microscopy-worker.js', downloadMB: MICRO_DOWNLOAD_MB,
      init: {base: MICRO_BASE, reader: MICRO_READER, cacheName: MICRO_CACHE_NAME},
    }),
  },
  ketab: {
    label: 'Ketab OCR', device: 'CPU (WASM)', downloadMB: KETAB_DOWNLOAD_MB,
    cache: {name: KETAB_CACHE_NAME, marker: KETAB_READER},
    create: () => pageModel({
      worker: './ketab-worker.js', downloadMB: KETAB_DOWNLOAD_MB,
      init: {base: KETAB_BASE, reader: KETAB_READER, lines: KETAB_LINES, cacheName: KETAB_CACHE_NAME},
    }),
  },
  koochik: {
    label: 'Bina 0.4 Koochik', device: 'WebGPU', downloadMB: APPROX_DOWNLOAD_MB, needsWebGPU: true,
    cache: {name: BINA_CACHE_NAME, marker: 'decoder.int4.onnx.data'},
    create: koochikModel,
  },
};

// True when the model's files are already in this browser's Cache Storage
// (loading it then needs no download).
export async function isModelCached(id) {
  const {name, marker} = WEB_MODELS[id]?.cache || {};
  try {
    if (!name || !(await caches.has(name))) return false;
    return (await (await caches.open(name)).keys()).some((r) => r.url.includes(marker));
  } catch { return false; }
}

// Whether this browser can give us a WebGPU adapter.
export async function hasWebGPU() {
  try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; }
}

// Labels for models that only run in the desktop app (or were removed from the site).
export const MODEL_LABELS = Object.fromEntries(Object.entries(WEB_MODELS).map(([id, m]) => [id, m.label]));
