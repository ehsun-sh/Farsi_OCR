// The one list of OCR models the site offers. The main page (app.js: model
// cards, notes, settings, cache manager) and the benchmark page (ocr-models.js,
// benchmark.js) are both built from it, so a new web model is one entry here
// (plus its worker and its files in scripts/build.mjs).
//
// Fields:
//   id, label (shown in English), short (chips, file names), use (Persian: what it is good for)
//   recommended: shown first with a «پیشنهادی» badge
//   downloadMB: approximate first download; cache: {name, marker} in Cache Storage
//   runtime: 'cpu' (ONNX Runtime WASM) or 'webgpu'
//   kind: 'page' (whole page in a worker: worker, init, rateKey) or 'koochik' (block-by-block, WebGPU)
//   capabilities: {markdown, pdfWidth}: which options in «تنظیمات» apply
//   license: {name, url, commercial}; source: model page
//   note: longer Persian description under the cards
import {APPROX_DOWNLOAD_MB, BINA_CACHE_NAME,
  MICRO_BASE, MICRO_CACHE_NAME, MICRO_DOWNLOAD_MB, MICRO_READER,
  KETAB_BASE, KETAB_CACHE_NAME, KETAB_DOWNLOAD_MB, KETAB_LINES, KETAB_READER} from './config.js';

export const MODELS = [
  {
    id: 'microscopy', label: 'Bina 0.4 Microscopy', short: 'Microscopy', recommended: true,
    use: 'عمومی و سریع',
    downloadMB: MICRO_DOWNLOAD_MB, cache: {name: MICRO_CACHE_NAME, marker: MICRO_READER},
    runtime: 'cpu', kind: 'page',
    worker: './microscopy-worker.js',
    init: {base: MICRO_BASE, reader: MICRO_READER, cacheName: MICRO_CACHE_NAME},
    rateKey: 'farsi-ocr:sec-per-page-microscopy',
    capabilities: {markdown: false, pdfWidth: false},
    license: {name: 'CC BY-NC 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', commercial: false},
    source: 'https://huggingface.co/Reza2kn/Bina-0.4-Microscopy',
    note: 'مدل سبک بینا: روی CPU همین مرورگر اجرا می‌شود و کارت گرافیک لازم نیست. هر صفحه معمولاً چند ثانیه طول می‌کشد.',
  },
  {
    id: 'ketab', label: 'Ketab OCR', short: 'Ketab OCR',
    use: 'کتاب و شعر چاپی',
    downloadMB: KETAB_DOWNLOAD_MB, cache: {name: KETAB_CACHE_NAME, marker: KETAB_READER},
    runtime: 'cpu', kind: 'page',
    worker: './ketab-worker.js',
    init: {base: KETAB_BASE, reader: KETAB_READER, lines: KETAB_LINES, cacheName: KETAB_CACHE_NAME},
    rateKey: 'farsi-ocr:sec-per-page-ketab',
    capabilities: {markdown: false, pdfWidth: false},
    license: {name: 'Apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0', commercial: true},
    source: 'https://github.com/iw4p/ketab-ocr',
    note: 'ساختهٔ iw4p، مخصوص کتاب‌های چاپی: روی CPU اجرا می‌شود. متن را همان‌طور که چاپ شده می‌خواند (با نیم‌فاصله و اعراب) و بیت‌های شعر را دو مصراع در یک خط می‌گذارد.',
  },
  {
    id: 'koochik', label: 'Bina 0.4 Koochik', short: 'Koochik',
    use: 'ساختار، تیتر و جدول',
    downloadMB: APPROX_DOWNLOAD_MB, cache: {name: BINA_CACHE_NAME, marker: 'decoder.int4.onnx.data'},
    runtime: 'webgpu', kind: 'koochik',
    rateKey: 'farsi-ocr:sec-per-patch',
    capabilities: {markdown: true, pdfWidth: true},
    license: {name: 'OpenMDW-1.1', url: 'bina/LICENSE', commercial: true},
    source: 'https://huggingface.co/Reza2kn/Bina-0.4-Koochik',
    note: 'مدل بزرگ بینا: از Hugging Face دانلود می‌شود و به WebGPU (کارت گرافیک) نیاز دارد. کندتر است ولی حالت Markdown (عنوان و جدول) هم دارد.',
  },
];

export const MODEL_BY_ID = Object.fromEntries(MODELS.map((m) => [m.id, m]));
export const DEFAULT_MODEL = (MODELS.find((m) => m.recommended) || MODELS[0]).id;

const faDigits = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
export const sizeLabel = (m) => `حدود ${faDigits(m.downloadMB)} مگابایت`;
export const hardwareLabel = (m) => m.runtime === 'webgpu' ? 'نیازمند WebGPU' : 'بدون کارت گرافیک / CPU';
export const deviceLabel = (m) => m.runtime === 'webgpu' ? 'WebGPU' : 'CPU (WASM)';
export const licenseLabel = (m) => m.license.commercial ? m.license.name : `${m.license.name} — فقط غیرتجاری`;

// True when the model's files are already in this browser's Cache Storage
// (loading it then needs no download).
export async function isModelCached(id) {
  const {name, marker} = MODEL_BY_ID[id]?.cache || {};
  try {
    if (!name || !(await caches.has(name))) return false;
    return (await (await caches.open(name)).keys()).some((r) => r.url.includes(marker));
  } catch { return false; }
}

// Removes a model's files from Cache Storage.
export async function deleteModelCache(id) {
  const name = MODEL_BY_ID[id]?.cache?.name;
  if (name) await caches.delete(name).catch(() => {});
}
