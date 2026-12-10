import {APPROX_DOWNLOAD_MB, BINA_CANDIDATE_SHA256, BINA_SOURCE_STEP, PROMPTS} from './config.js';
import {DEFAULT_MODEL, MODELS, MODEL_BY_ID, deleteModelCache, hardwareLabel, isModelCached, licenseLabel, sizeLabel} from './models.js';
import {BinaClient, LayoutClient, PageModelClient, modelResolveBase} from './bina-client.js';
import {baseName, toDocx, toEpub, toMarkdown, toPdf, toText} from './exporters.js';
import {DEFAULT_FONT, FONTS, FONT_BY_ID, cssFamily, fontBytes, loadFontFace} from './fonts.js';
import {defaultSettings, fromDocs, plainText} from './richdoc.js';

const $ = (id) => document.getElementById(id);
const fa = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const mb = (bytes) => fa(Math.round(bytes / 1e6));
const faSec = (ms) => fa((ms / 1000).toFixed(1)).replace('.', '٫');
const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_IMAGE_WIDTH = 1600; // wider images are slow and the model shrinks them to 1664 anyway

const state = {
  client: null,        // BinaClient (Koochik) once loaded
  loading: null,       // Promise while Koochik loads
  pageClients: {},     // PageModelClient per page model ('microscopy', 'ketab') once loaded
  pageLoading: {},     // Promise per page model while it loads
  layout: null,
  files: [],           // {id, file, isPdf, pageCount, status}
  docs: [],            // results, see exporters.js
  running: false,
  stopping: false,
  gpuOk: false,
  gpuBanner: false,    // the WebGPU check found a problem worth showing (Koochik only)
  cached: {},          // model -> true when its files are already in Cache Storage
};

// Which model runs comes from the model catalog (models.js). 'page' models
// (Microscopy, Ketab) read whole pages in a CPU worker; Koochik reads blocks on WebGPU.
const MODEL_KEY = 'farsi-ocr:model';
const currentModel = () => document.querySelector('input[name=model]:checked')?.value || DEFAULT_MODEL;
const isPageModel = (model) => MODEL_BY_ID[model]?.kind === 'page';
// Size, hardware, cache state and license are on the model cards; the note only adds what they don't say.
const modelNote = (model) => MODEL_BY_ID[model].note || '';
const capable = (key) => MODELS.filter((m) => m.capabilities[key]);
const modelLoaded = () => isPageModel(currentModel()) ? !!state.pageClients[currentModel()] : !!state.client;
const modelBusy = () => !!(state.loading || Object.values(state.pageLoading).some(Boolean));
const modelUsable = () => MODEL_BY_ID[currentModel()].runtime !== 'webgpu' || state.gpuOk;
// The start button may load a model only from the browser cache: a model that
// still has to be downloaded is loaded only by the explicit «بارگذاری مدل» click.
const modelReadyToRun = () => modelLoaded() || !!state.cached[currentModel()];
const modelDownloadMB = (model) => MODEL_BY_ID[model].downloadMB;
const modelName = (model) => MODEL_BY_ID[model]?.short || model;
const isLoaded = (model) => isPageModel(model) ? !!state.pageClients[model] : !!state.client;
const DONE = 'انجام شد ✓';

// ---------------------------------------------------------------------------
// WebGPU check

async function checkWebGPU() {
  const banner = $('gpu-banner');
  const show = (title, body, error = true) => {
    banner.className = 'banner' + (error ? ' error' : '');
    banner.innerHTML = `<h3>${title}</h3>${body}`;
    banner.hidden = false;
  };
  if (!window.isSecureContext) {
    show('این صفحه باید با HTTPS باز شود',
      '<p>WebGPU فقط روی HTTPS (یا localhost) کار می‌کند. نشانی را با <span dir="ltr">https://</span> باز کنید.</p>');
    return false;
  }
  if (!('gpu' in navigator)) {
    show('مرورگر شما از WebGPU پشتیبانی نمی‌کند',
      '<p>این برنامه مدل را روی کارت گرافیک خود شما اجرا می‌کند و برای این کار به WebGPU نیاز دارد.</p>' +
      '<p>لطفاً نسخهٔ جدید <b>Chrome</b> یا <b>Edge</b> را روی کامپیوتر (ویندوز، مک یا لینوکس) باز کنید. ' +
      'Firefox و Safari و بیشتر مرورگرهای موبایل فعلاً پشتیبانی کاملی ندارند.</p>' +
      '<p class="small">اجرای بدون کارت گرافیک (WASM) برای این مدل در دسترس نیست، چون نسخهٔ مرورگری بینا فقط برای WebGPU ساخته و آزموده شده است.</p>');
    return false;
  }
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'}); } catch {}
  if (!adapter) {
    show('WebGPU روشن است ولی کارت گرافیکی پیدا نشد',
      '<p>ممکن است درایور کارت گرافیک قدیمی باشد یا شتاب‌دهی سخت‌افزاری مرورگر خاموش باشد.</p>' +
      '<p>در Chrome به <span dir="ltr">chrome://settings/system</span> بروید و «Use graphics acceleration when available» را روشن کنید، ' +
      'درایور گرافیک را به‌روز کنید و مرورگر را دوباره باز کنید. وضعیت را در <span dir="ltr">chrome://gpu</span> ببینید.</p>');
    return false;
  }
  showGpuInfo(adapter);
  if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
    show('روی موبایل ممکن است کار نکند',
      `<p>مدل حدود ${fa(APPROX_DOWNLOAD_MB)} مگابایت است و به حافظهٔ گرافیکی زیادی نیاز دارد. اگر صفحه بسته شد یا خطا داد، از کامپیوتر استفاده کنید.</p>`, false);
  }
  return true;
}

// Shows which graphics card the browser gave us. On Windows, Chrome ignores the
// "high-performance" request and the OS decides, which on laptops is often the
// slower integrated GPU.
function showGpuInfo(adapter) {
  const info = adapter.info || {};
  const name = [info.vendor, info.architecture, info.description].filter(Boolean).join(' · ') || 'نامشخص';
  const el = $('gpu-info');
  el.hidden = false;
  const integrated = /intel|qualcomm|arm|apple/i.test(info.vendor || '') || info.isFallbackAdapter;
  const windows = /Windows/i.test(navigator.userAgent);
  let tip = '';
  if (integrated && windows) {
    tip = ' — به نظر کارت گرافیک داخلی (کم‌سرعت‌تر) است. اگر کامپیوترتان کارت گرافیک جدا (NVIDIA یا AMD) دارد، در ویندوز به ' +
      '<b>Settings ← System ← Display ← Graphics</b> بروید، Chrome (یا Edge) را انتخاب و «<b>High performance</b>» را بزنید، بعد مرورگر را کامل ببندید و دوباره باز کنید.';
  } else if (integrated) {
    tip = ' — کارت گرافیک داخلی؛ سرعت ممکن است محدود باشد.';
  }
  el.innerHTML = `کارت گرافیک: <b dir="ltr">${name.replace(/[<>&]/g, '')}</b>${tip}`;
}

const modelIsCached = isModelCached;

// ---------------------------------------------------------------------------
// Model loading

function setBar(el, fraction) {
  el.hidden = false;
  el.classList.toggle('indeterminate', fraction == null);
  el.querySelector('.bar').style.width = fraction == null ? '' : `${Math.min(100, Math.max(0, fraction * 100)).toFixed(1)}%`;
}

const STAGES = {
  'loading vision': 'آماده‌سازی بخش بینایی مدل…',
  'loading neck': 'آماده‌سازی بخش میانی مدل…',
  'loading prefill': 'آماده‌سازی رمزگشا…',
  'loading decode': 'آماده‌سازی رمزگشا…',
  'decoder cache control passed': 'آزمایش اولیهٔ مدل انجام شد…',
};

function loadModel() {
  return isPageModel(currentModel()) ? loadPageModel(currentModel()) : loadKoochik();
}

function loadPageModel(model) {
  const spec = MODEL_BY_ID[model];
  if (state.pageClients[model]) return Promise.resolve(state.pageClients[model]);
  if (state.pageLoading[model]) return state.pageLoading[model];
  const status = $('model-status'), bar = $('model-progress');
  status.classList.remove('error');
  $('clear-cache').disabled = true;
  $('model-state').textContent = 'در حال بارگذاری';
  status.textContent = 'در حال آماده‌سازی…';
  setBar(bar, null);
  const downloads = new Map();
  const client = new PageModelClient({
    worker: spec.worker,
    onDownload: (m) => {
      downloads.set(m.url, m);
      let loaded = 0, total = 0, cached = true;
      for (const d of downloads.values()) { loaded += d.loaded; total += d.total || d.loaded; cached &&= d.cached; }
      setBar(bar, loaded / Math.max(total, spec.downloadMB * 1e6));
      status.textContent = cached ? 'خواندن مدل از حافظهٔ مرورگر…' : `دانلود مدل: ${mb(loaded)} از حدود ${fa(spec.downloadMB)} مگابایت`;
    },
  });
  state.pageLoading[model] = client.initialize(spec.init).then((ready) => {
    state.pageClients[model] = client;
    state.cached[model] = true;
    renderModelCards();
    status.textContent = `مدل آماده است (${faSec(ready.milliseconds)} ثانیه). حالا فایل‌ها را اضافه کنید.`;
    bar.hidden = true;
    showModelState();
    return client;
  }).catch((error) => {
    client.close();
    $('model-state').textContent = 'خطا';
    status.classList.add('error');
    status.textContent = 'بارگذاری مدل ناموفق بود: ' + friendlyError(error);
    bar.hidden = true;
    throw error;
  }).finally(() => {
    state.pageLoading[model] = null;
    $('clear-cache').disabled = false;
    updateButtons();
    refreshCacheState();
  });
  updateButtons();
  return state.pageLoading[model];
}

// Chip and button text for the selected model.
function showModelState() {
  const ready = modelLoaded();
  $('model-state').textContent = ready ? 'آماده' : 'آماده نشده';
  $('model-state').classList.toggle('ok', ready);
  $('load-model').textContent = ready ? 'مدل بارگذاری شد' : 'بارگذاری مدل';
}

function loadKoochik() {
  if (state.client) return Promise.resolve(state.client);
  if (state.loading) return state.loading;
  const status = $('model-status'), bar = $('model-progress');
  status.classList.remove('error');
  $('load-model').disabled = true;
  $('clear-cache').disabled = true;
  $('model-state').textContent = 'در حال بارگذاری';
  status.textContent = 'در حال آماده‌سازی…';
  setBar(bar, null);

  const downloads = new Map();
  let fromCache = 0;
  let client = null;
  state.loading = modelResolveBase().then((resolveBase) => {
    client = new BinaClient({
      resolveBase,
      onDownload: (m) => {
        downloads.set(m.url, m);
        if (m.cached) fromCache++;
        let loaded = 0, total = 0;
        for (const d of downloads.values()) { loaded += d.loaded; total += d.total || d.loaded; }
        const expected = Math.max(total, APPROX_DOWNLOAD_MB * 1e6);
        setBar(bar, loaded / expected);
        status.textContent = fromCache && fromCache === downloads.size
          ? `خواندن مدل از حافظهٔ مرورگر… ${mb(loaded)} مگابایت`
          : `دانلود مدل: ${mb(loaded)} از حدود ${fa(APPROX_DOWNLOAD_MB)} مگابایت`;
      },
      onProgress: (m) => {
        const text = STAGES[m.stage];
        if (text) { status.textContent = text; setBar(bar, null); }
      },
    });

    return client.initialize();
  }).then((ready) => {
    if (ready.source_step !== BINA_SOURCE_STEP || ready.candidate_sha256 !== BINA_CANDIDATE_SHA256) {
      throw new Error('نسخهٔ مدل با نسخهٔ مورد انتظار یکی نیست');
    }
    state.client = client;
    state.cached.koochik = true;
    renderModelCards();
    status.textContent = `مدل آماده است (${faSec(ready.timing.totalMilliseconds)} ثانیه). حالا فایل‌ها را اضافه کنید.`;
    bar.hidden = true;
    showModelState();
    return client;
  }).catch((error) => {
    client?.close();
    $('model-state').textContent = 'خطا';
    status.classList.add('error');
    status.textContent = 'بارگذاری مدل ناموفق بود: ' + friendlyError(error);
    bar.hidden = true;
    throw error;
  }).finally(() => {
    state.loading = null;
    $('clear-cache').disabled = false;
    updateButtons();
    refreshCacheState();
  });
  return state.loading;
}

function friendlyError(error) {
  const msg = String(error && error.message || error);
  if (/device lost|Device was lost/i.test(msg)) return 'ارتباط با کارت گرافیک قطع شد (احتمالاً حافظهٔ گرافیکی کافی نیست). صفحه را دوباره باز کنید. — ' + msg;
  if (/QuotaExceeded|quota/i.test(msg)) return 'فضای کافی در مرورگر نیست. — ' + msg;
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return 'اتصال اینترنت یا دسترسی به Hugging Face برقرار نشد. — ' + msg;
  if (/WebGPU/i.test(msg)) return 'WebGPU در دسترس نیست. — ' + msg;
  return msg;
}

// ---------------------------------------------------------------------------
// Files

let nextFileId = 1;
const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isImageFile = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name);

function addFiles(list) {
  const rejected = [];
  for (const file of list) {
    if (isPdfFile(file) || isImageFile(file)) {
      const isPdf = isPdfFile(file);
      // images get a thumbnail and a 90° rotate button; rotation is applied before OCR
      state.files.push({id: nextFileId++, file, isPdf, pageCount: null, status: '', rotation: 0, thumb: isPdf ? null : URL.createObjectURL(file)});
    } else rejected.push(file.name);
  }
  if (rejected.length) $('run-status').textContent = 'این فایل‌ها پشتیبانی نمی‌شوند: ' + rejected.join('، ');
  renderFiles();
  for (const f of state.files) if (f.isPdf && f.pageCount == null) countPages(f);
}

async function countPages(entry) {
  try {
    const pdf = await openPdf(entry.file);
    entry.pageCount = pdf.numPages;
    closePdf(pdf);
  } catch {
    entry.pageCount = 0;
    entry.status = 'PDF خوانده نشد';
  }
  renderFiles();
}

function renderFiles() {
  const ul = $('file-list');
  ul.replaceChildren(...state.files.map((f) => {
    const li = document.createElement('li');
    const name = Object.assign(document.createElement('span'), {className: 'name', textContent: f.file.name, title: f.file.name});
    const meta = document.createElement('span');
    meta.className = 'meta';
    const kind = f.isPdf ? (f.pageCount ? `PDF، ${fa(f.pageCount)} صفحه` : 'PDF') : 'تصویر';
    meta.textContent = f.status ? `${kind} · ${f.status}` : kind;
    const remove = Object.assign(document.createElement('button'), {className: 'remove', textContent: '✕', title: 'حذف', disabled: state.running});
    remove.setAttribute('aria-label', 'حذف ' + f.file.name);
    remove.onclick = () => { dropFiles([f]); renderFiles(); };
    if (f.thumb) {
      const thumb = Object.assign(document.createElement('span'), {className: 'thumb'});
      const img = Object.assign(document.createElement('img'), {src: f.thumb, alt: ''});
      img.style.transform = `rotate(${f.rotation}deg)`;
      thumb.append(img);
      const rotate = Object.assign(document.createElement('button'),
        {className: 'rotate', textContent: '↻', title: 'چرخش ۹۰ درجه در جهت عقربه‌های ساعت', disabled: state.running});
      rotate.setAttribute('aria-label', `چرخش ${f.file.name} (الان ${fa(f.rotation)} درجه)`);
      rotate.onclick = () => { f.rotation = (f.rotation + 90) % 360; renderFiles(); };
      li.append(thumb, name, meta, rotate, remove);
    } else li.append(name, meta, remove);
    return li;
  }));
  $('clear-files').hidden = !state.files.length;
  updateButtons();
}

function dropFiles(list) {
  for (const f of list) if (f.thumb) URL.revokeObjectURL(f.thumb);
  state.files = state.files.filter((x) => !list.includes(x));
}

function updateButtons() {
  const needsLoad = modelUsable() && !modelReadyToRun();
  $('start').disabled = state.running || !modelUsable() || needsLoad || !state.files.length;
  const hint = $('start-hint');
  hint.hidden = state.running || !needsLoad;
  if (!hint.hidden) {
    hint.textContent = modelBusy()
      ? 'صبر کنید تا بارگذاری مدل در بخش ۱ تمام شود.'
      : `ابتدا در بخش ۱ مدل را بارگذاری کنید (بار اول حدود ${fa(modelDownloadMB(currentModel()))} مگابایت دانلود می‌شود).`;
  }
  $('clear-files').disabled = state.running;
  $('keep-wrap').hidden = !state.docs.length;
  $('keep-results').disabled = state.running;
  document.querySelectorAll('.doc-remove, .doc-save').forEach((b) => { b.disabled = state.running; });
  $('stop').disabled = !state.running;
  $('load-model').disabled = !modelUsable() || modelLoaded() || modelBusy();
  const locked = state.running || modelBusy();
  document.querySelectorAll('input[name=model]').forEach((r) => { r.disabled = locked; });
  const caps = MODEL_BY_ID[currentModel()].capabilities;
  $('mode').disabled = !caps.markdown;
  $('pdf-width').disabled = !caps.pdfWidth;
  $('clear-all-cache').disabled = locked;
  $('file-input').disabled = state.running;
  $('camera-input').disabled = state.running;
}

// ---------------------------------------------------------------------------
// Turning inputs into PNG pages

let pdfjsPromise = null;
function pdfjs() {
  pdfjsPromise ??= import('./vendor/pdfjs/pdf.min.mjs').then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    return lib;
  });
  return pdfjsPromise;
}

async function openPdf(file) {
  const lib = await pdfjs();
  const base = new URL('./vendor/pdfjs/', import.meta.url).href;
  return lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: base + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
  }).promise;
}

function closePdf(pdf) {
  pdf.loadingTask?.destroy?.().catch?.(() => {});
}

function canvasToPng(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(
    (blob) => blob ? blob.arrayBuffer().then(resolve, reject) : reject(new Error('Could not encode PNG')), 'image/png'));
}

function whiteCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', {alpha: false});
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  return {canvas, ctx};
}

// rotation: 0, 90, 180 or 270 degrees clockwise (the ↻ button in the file list).
async function imageToCanvas(file, maxWidth = Infinity, rotation = 0) {
  const bitmap = await createImageBitmap(file, {imageOrientation: 'from-image'});
  const turned = rotation % 180 !== 0;
  const srcW = bitmap.width, srcH = bitmap.height;
  const outW0 = turned ? srcH : srcW;
  const scale = Math.min(1, maxWidth / outW0, Math.sqrt(MAX_IMAGE_PIXELS / (srcW * srcH)));
  const width = Math.max(1, Math.round(srcW * scale)), height = Math.max(1, Math.round(srcH * scale));
  const {canvas, ctx} = turned ? whiteCanvas(height, width) : whiteCanvas(width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.drawImage(bitmap, -width / 2, -height / 2, width, height);
  bitmap.close();
  return canvas;
}


// targetWidth in pixels, or {dpi} (Microscopy and Ketab read PDFs at 200 dpi).
async function pdfPageToCanvas(pdf, number, targetWidth) {
  const page = await pdf.getPage(number);
  const unit = page.getViewport({scale: 1});
  let scale = Math.min(4, typeof targetWidth === 'object' ? targetWidth.dpi / 72 : targetWidth / unit.width);
  if (unit.width * unit.height * scale * scale > MAX_IMAGE_PIXELS) scale = Math.sqrt(MAX_IMAGE_PIXELS / (unit.width * unit.height));
  if (unit.height * scale > 4000) scale = 4000 / unit.height; // very tall pages
  const viewport = page.getViewport({scale});
  const {canvas, ctx} = whiteCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({canvas, canvasContext: ctx, viewport, background: '#ffffff'}).promise;
  page.cleanup();
  return canvas;
}


// A light JPEG of a rendered PDF page, shown beside its text for proofreading.
// Its object URL is revoked when the result is removed (revokePreviews).
const PREVIEW_WIDTH = 1100;
async function previewUrl(canvas) {
  const scale = Math.min(1, PREVIEW_WIDTH / canvas.width);
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(canvas.width * scale));
  small.height = Math.max(1, Math.round(canvas.height * scale));
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const blob = await new Promise((resolve) => small.toBlob(resolve, 'image/jpeg', 0.82));
  small.width = small.height = 0;
  return blob ? URL.createObjectURL(blob) : null;
}
const revokePreviews = (pages) => { for (const p of pages) if (p.previewUrl) { URL.revokeObjectURL(p.previewUrl); p.previewUrl = null; } };
const canvasPixels = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);

function parsePages(spec, count) {
  spec = spec.trim().replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[،,]/g, ',');
  if (!spec) return Array.from({length: count}, (_, i) => i + 1);
  const set = new Set();
  for (const part of spec.split(',')) {
    const m = /^\s*(\d+)\s*(?:[-–]\s*(\d+)?\s*)?$/.exec(part);
    if (!m) throw new Error(`بازهٔ صفحه نامعتبر است: «${part.trim()}»`);
    const a = +m[1], b = m[2] ? +m[2] : (part.includes('-') || part.includes('–') ? count : a);
    for (let p = Math.max(1, a); p <= Math.min(count, b); p++) set.add(p);
  }
  if (!set.size) throw new Error('هیچ صفحه‌ای در این بازه نیست');
  return [...set].sort((x, y) => x - y);
}

// ---------------------------------------------------------------------------
// Progress and time estimate
//
// Work is measured in image patches (what the model actually processes).
// Seconds-per-patch starts from a typical value and is replaced by the real
// speed of this computer as soon as the first block is done.

const DEFAULT_SECONDS_PER_PATCH = 8 / 1300;

function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${fa(Math.max(5, Math.ceil(sec / 5) * 5))} ثانیه`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${fa(min)} دقیقه`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${fa(h)} ساعت و ${fa(m)} دقیقه` : `${fa(h)} ساعت`;
}

class Progress {
  // Work is counted in patches (Koochik) or pages (Microscopy, key/defaultRate set).
  constructor(totalPages, key = 'farsi-ocr:sec-per-patch', defaultRate = DEFAULT_SECONDS_PER_PATCH) {
    this.key = key;
    this.defaultRate = defaultRate;
    this.totalPages = totalPages;
    this.laidOutPages = 0;
    this.knownPatches = 0;    // patches of pages already split into blocks
    this.donePatches = 0;     // patches of finished blocks
    this.doneSeconds = 0;     // time spent on finished blocks
    this.current = 0;         // fraction of the current block done
    this.currentPatches = 0;
  }
  addPage(regions) {
    this.laidOutPages++;
    this.knownPatches += regions.reduce((n, r) => n + (r.patches || 0), 0);
  }
  get totalPatches() {
    const perPage = this.laidOutPages ? this.knownPatches / this.laidOutPages : 0;
    return Math.max(1, this.knownPatches + (this.totalPages - this.laidOutPages) * perPage);
  }
  get measured() { return this.donePatches > 0; }
  get rate() {
    if (this.measured) return this.doneSeconds / this.donePatches;
    // speed remembered from an earlier run on this computer
    try { const saved = +localStorage.getItem(this.key); if (saved > 0) return saved; } catch {}
    return this.defaultRate;
  }
  saveRate() {
    try { if (this.measured) localStorage.setItem(this.key, String(this.rate)); } catch {}
  }
  get fraction() {
    return Math.min(1, (this.donePatches + this.current * this.currentPatches) / this.totalPatches);
  }
  get remainingSeconds() {
    return (this.totalPatches - this.donePatches - this.current * this.currentPatches) * this.rate;
  }
}

// How far a block is, from the worker's progress messages.
function blockFraction(m) {
  if (m.stage === 'vision') return 0.05;
  if (m.stage === 'neck' || m.stage === 'prefill') return 0.25;
  if (m.stage === 'decode') return 0.3 + 0.65 * (1 - Math.exp(-(m.tokens || 0) / 120));
  return 0;
}

function showEta(progress) {
  const el = $('run-eta');
  el.hidden = false;
  const pct = `<span class="pct">${fa(Math.floor(progress.fraction * 100))}٪</span>`;
  if (!progress.laidOutPages) { el.innerHTML = `${pct} — در حال تخمین زمان…`; return; }
  const left = fmtDuration(progress.remainingSeconds);
  const slow = progress.remainingSeconds > 180
    ? ' <a class="small" href="#download">کند است؟ برنامهٔ کامپیوتر سریع‌تر است</a>' : '';
  el.innerHTML = `${pct} — ${progress.measured ? 'حدود' : 'تخمین اولیه: حدود'} ${left} مانده${slow}`;
}

// ---------------------------------------------------------------------------
// Running OCR

async function run() {
  if (state.running) return;
  const status = $('run-status'), bar = $('run-progress');
  const model = currentModel();
  // Never start a download from here: only a loaded or cached model may run.
  if (!modelLoaded() && !(await modelIsCached(model))) {
    state.cached[model] = false;
    updateButtons();
    return;
  }
  state.running = true;
  state.stopping = false;
  for (const f of state.files) if (f.status.startsWith(DONE)) f.status = '';
  renderFiles();
  status.classList.remove('error');
  const runDocs = [];
  const mode = isPageModel(model) ? 'text' : $('mode').value;
  const prompt = PROMPTS[mode];
  const pdfWidth = +$('pdf-width').value;
  const started = performance.now();

  try {
    const client = await loadModel();
    if (model === 'koochik') state.layout ??= new LayoutClient();

    // Plan the work first so progress is meaningful.
    const jobs = [];
    for (const entry of state.files) {
      if (entry.isPdf) {
        const pdf = await openPdf(entry.file);
        const pages = parsePages($('pages').value, pdf.numPages);
        jobs.push({entry, pdf, pages});
      } else jobs.push({entry, pdf: null, pages: [1]});
    }
    const totalPages = jobs.reduce((n, j) => n + j.pages.length, 0);
    let donePages = 0;
    const progress = isPageModel(model)
      ? new Progress(totalPages, MODEL_BY_ID[model].rateKey, 3)
      : new Progress(totalPages);
    showEta(progress);
    if (!$('keep-results').checked) clearResults();
    $('results-card').hidden = false;

    for (const job of jobs) {
      const doc = {name: job.entry.file.name, model, isPdf: !!job.pdf, mode, pages: []};
      state.docs.push(doc);
      runDocs.push(doc);
      const docView = renderDoc(doc);
      job.entry.status = 'در حال پردازش';
      renderFiles();

      for (const number of job.pages) {
        if (state.stopping) throw new DOMException('Stopped', 'AbortError');
        const page = {number, text: ''};
        doc.pages.push(page);
        const view = addPageView(docView, doc, page);
        view.wrap.classList.add('working');
        const where = `${job.entry.file.name}${job.pdf ? ` — صفحهٔ ${fa(number)}` : ''}`;
        status.textContent = `${where}: آماده‌سازی تصویر…`;
        setBar(bar, progress.fraction);

        if (isPageModel(model)) {
          const canvas = job.pdf ? await pdfPageToCanvas(job.pdf, number, {dpi: 200}) : await imageToCanvas(job.entry.file, Infinity, job.entry.rotation);
          view.showImage(job.pdf || job.entry.rotation ? await previewUrl(canvas) : URL.createObjectURL(job.entry.file));
          progress.addPage([{patches: 1}]);
          progress.currentPatches = 1;
          progress.current = 0.1;
          showEta(progress);
          status.textContent = `${where}: خواندن متن…`;
          const pageStart = performance.now();
          const result = await client.run(canvasPixels(canvas));
          canvas.width = canvas.height = 0;
          progress.donePatches += 1;
          progress.doneSeconds += (performance.now() - pageStart) / 1000;
          progress.current = 0;
          progress.saveRate();
          setBar(bar, progress.fraction);
          showEta(progress);
          page.text = result.text;
          view.setText(page.text);
          view.wrap.classList.remove('working');
          donePages++;
          continue;
        }

        let png;
        if (job.pdf) {
          const canvas = await pdfPageToCanvas(job.pdf, number, pdfWidth);
          view.showImage(await previewUrl(canvas));
          png = await canvasToPng(canvas);
          canvas.width = canvas.height = 0;
        } else {
          const canvas = await imageToCanvas(job.entry.file, MAX_IMAGE_WIDTH, job.entry.rotation);
          view.showImage(job.entry.rotation ? await previewUrl(canvas) : URL.createObjectURL(job.entry.file));
          png = await canvasToPng(canvas);
          canvas.width = canvas.height = 0;
        }
        const {regions} = await state.layout.partition(png);
        progress.addPage(regions);
        showEta(progress);
        const texts = [];
        const joiner = mode === 'markdown' ? '\n\n' : '\n';
        for (const region of regions) {
          if (state.stopping) throw new DOMException('Stopped', 'AbortError');
          const partLabel = regions.length > 1 ? ` (بخش ${fa(region.index + 1)} از ${fa(regions.length)})` : '';
          progress.current = 0;
          progress.currentPatches = region.patches || 0;
          const blockStart = performance.now();
          client.onProgress = (m) => {
            const stage = m.stage === 'vision' ? 'تحلیل تصویر'
              : m.stage === 'neck' || m.stage === 'prefill' ? 'آماده‌سازی خواندن'
              : `خواندن متن${m.tokens ? ` — ${fa(m.tokens)} توکن` : ''}`;
            status.textContent = `${where}${partLabel}: ${stage}…`;
            if (m.text !== undefined) view.setText([...texts, m.text].filter(Boolean).join(joiner));
            progress.current = Math.max(progress.current, blockFraction(m));
            setBar(bar, progress.fraction);
            showEta(progress);
          };
          const result = await client.transcribe(region.png, prompt);
          progress.donePatches += region.patches || 0;
          progress.doneSeconds += (performance.now() - blockStart) / 1000;
          progress.current = 0;
          progress.saveRate();
          setBar(bar, progress.fraction);
          showEta(progress);
          texts.push(result.selected.ocr_prediction);
          page.text = texts.filter(Boolean).join(joiner);
          view.setText(page.text);
        }
        view.wrap.classList.remove('working');
        donePages++;
      }
      job.entry.status = `${DONE} (${modelName(model)})`;
      if (job.pdf) closePdf(job.pdf);
      renderFiles();
    }
    setBar(bar, 1);
    $('run-eta').hidden = true;
    const seconds = (performance.now() - started) / 1000;
    const withText = runDocs.reduce((n, d) => n + d.pages.filter((p) => p.text.trim()).length, 0);
    const took = `${fa(totalPages)} صفحه در ${fa(Math.round(seconds))} ثانیه`;
    if (!withText) {
      status.classList.add('error');
      status.textContent = (totalPages > 1 ? `در هیچ‌کدام از ${fa(totalPages)} صفحه` : 'در فایل انتخاب‌شده') +
        ' متنی تشخیص داده نشد. تصویر واضح‌تری را امتحان کنید یا مدل دیگری برگزینید.';
    } else if (withText < totalPages) {
      status.textContent = `تمام شد: ${took}. فقط ${fa(withText)} صفحه از ${fa(totalPages)} صفحه متن داشت ` +
        '(صفحه‌های بدون متن در نتیجه نیامده‌اند). فایل خروجی را از پایین دانلود کنید.';
    } else {
      status.textContent = `تمام شد: ${took}. فایل خروجی را از پایین دانلود کنید.`;
    }
  } catch (error) {
    if (error.name === 'AbortError') status.textContent = 'متوقف شد. متن‌های خوانده‌شده تا این لحظه نگه داشته شده‌اند.';
    else {
      console.error(error);
      status.classList.add('error');
      status.textContent = 'خطا: ' + friendlyError(error);
    }
    for (const f of state.files) if (f.status === 'در حال پردازش') f.status = '';
  } finally {
    state.running = false;
    bar.hidden = true;
    $('run-eta').hidden = true;
    document.querySelectorAll('.page.working').forEach((el) => el.classList.remove('working'));
    pruneEmptyDocs();
    renderFiles();
  }
}

// ---------------------------------------------------------------------------
// Results view

function renderDoc(doc) {
  const el = document.createElement('div');
  el.className = 'doc';
  const head = Object.assign(document.createElement('div'), {className: 'doc-head'});
  const title = Object.assign(document.createElement('h3'), {textContent: doc.name});
  const tag = Object.assign(document.createElement('span'), {className: 'chip', textContent: modelName(doc.model)});
  const remove = Object.assign(document.createElement('button'),
    {className: 'doc-remove', textContent: '✕', title: 'حذف این نتیجه', disabled: state.running});
  remove.setAttribute('aria-label', 'حذف نتیجهٔ ' + doc.name);
  remove.onclick = () => removeDoc(doc);
  const saves = [['docx', 'Word'], ['pdf', 'PDF'], ['epub', 'EPUB']].map(([kind, label]) => {
    const b = Object.assign(document.createElement('button'),
      {className: 'btn ghost small doc-save', textContent: '⬇ ' + label, title: `دانلود همین سند به‌صورت ${label}`});
    b.onclick = () => exportAs(kind, [doc]);
    return b;
  });
  head.append(title, tag, ...saves, remove);
  el.append(head);
  $('results').append(el);
  doc.el = el;
  return el;
}

const countLabel = (text) => {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const chars = text.replace(/\s/g, '').length;
  return `${fa(words)} کلمه · ${fa(chars)} نویسه`;
};
// The original page beside its text: open by default on wide screens, folded above the text on phones.
const wideScreen = () => matchMedia('(min-width: 820px)').matches;

function addPageView(docEl, doc, page) {
  const wrap = document.createElement('div');
  wrap.className = 'page';
  const tools = Object.assign(document.createElement('div'), {className: 'page-tools'});
  if (doc.isPdf) tools.append(Object.assign(document.createElement('span'), {className: 'page-label', textContent: `صفحهٔ ${fa(page.number)}`}));
  const count = Object.assign(document.createElement('span'), {className: 'page-count'});
  const copy = Object.assign(document.createElement('button'), {className: 'btn ghost small', textContent: doc.isPdf ? 'کپی متن این صفحه' : 'کپی متن'});
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(page.text.trim()); copy.textContent = 'کپی شد ✓'; } catch { copy.textContent = 'کپی نشد'; }
    setTimeout(() => { copy.textContent = doc.isPdf ? 'کپی متن این صفحه' : 'کپی متن'; }, 2000);
  };
  tools.append(count, copy);

  const body = Object.assign(document.createElement('div'), {className: 'page-body'});
  const textarea = document.createElement('textarea');
  textarea.dir = 'auto';
  textarea.spellcheck = false;
  textarea.setAttribute('aria-label', `متن ${doc.name}${doc.isPdf ? ' صفحهٔ ' + page.number : ''}`);
  const refresh = () => { count.textContent = countLabel(page.text); };
  textarea.addEventListener('input', () => { page.text = textarea.value; refresh(); });
  body.append(textarea);
  wrap.append(tools, body);
  docEl.append(wrap);
  refresh();

  const showImage = (url) => {
    if (!url) return;
    page.previewUrl = url;
    const details = Object.assign(document.createElement('details'), {className: 'page-image', open: wideScreen()});
    const summary = Object.assign(document.createElement('summary'), {textContent: 'نمایش تصویر اصلی'});
    details.addEventListener('toggle', () => { summary.textContent = details.open ? 'پنهان کردن تصویر' : 'نمایش تصویر اصلی'; });
    const scroller = Object.assign(document.createElement('div'), {className: 'page-image-scroll'});
    const img = Object.assign(document.createElement('img'), {src: url, alt: `تصویر اصلی ${doc.name}${doc.isPdf ? ' صفحهٔ ' + fa(page.number) : ''}`, title: 'برای بزرگ‌نمایی کلیک کنید'});
    img.onclick = () => img.classList.toggle('zoomed');
    scroller.append(img);
    details.append(summary, scroller);
    body.append(details);
    summary.textContent = details.open ? 'پنهان کردن تصویر' : 'نمایش تصویر اصلی';
  };
  const setText = (text) => { page.text = text; textarea.value = text; refresh(); };
  return {wrap, textarea, showImage, setText};
}

function removeDoc(doc) {
  if (state.running) return;
  state.docs = state.docs.filter((d) => d !== doc);
  revokePreviews(doc.pages);
  doc.el?.remove();
  $('results-card').hidden = !state.docs.length;
  updateButtons();
}

function clearResults() {
  for (const d of state.docs) revokePreviews(d.pages);
  state.docs = [];
  $('results').replaceChildren();
  $('results-card').hidden = true;
  updateButtons();
}

// The same file read by two models: tell the copies apart in the exported files.
function exportDocs(docs) {
  const count = {};
  for (const d of docs) count[d.name] = (count[d.name] || 0) + 1;
  return docs.map((d) => count[d.name] > 1 ? {...d, name: `${d.name} (${modelName(d.model)})`} : d);
}

function pruneEmptyDocs() {
  state.docs = state.docs.filter((d) => {
    revokePreviews(d.pages.filter((p) => !p.text.trim()));
    d.pages = d.pages.filter((p) => p.text.trim());
    if (!d.pages.length) { d.el?.remove(); return false; }
    return true;
  });
  // remove empty page views left by a stop
  document.querySelectorAll('.page textarea').forEach((t) => { if (!t.value.trim()) t.closest('.page').remove(); });
  $('results-card').hidden = !state.docs.length;
  updateButtons();
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), {href: url, download: name});
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const FORMAT_LABEL = {docx: 'Word', pdf: 'PDF', epub: 'EPUB'};
const EXT = {docx: '.docx', pdf: '.pdf', epub: '.epub'};

// TXT and Markdown download at once; Word, PDF and EPUB first ask whether to
// format the document in the editor (see the export dialog in index.html).
async function exportAs(kind, only = null) {
  const docs = exportDocs((only || state.docs).filter((d) => d.pages.length));
  if (!docs.length) return;
  const name = baseName(docs);
  if (kind === 'txt') download(new Blob(['\uFEFF' + toText(docs)], {type: 'text/plain;charset=utf-8'}), name + '.txt');
  if (kind === 'md') download(new Blob([toMarkdown(docs)], {type: 'text/markdown;charset=utf-8'}), name + '.md');
  if (FORMAT_LABEL[kind]) openExportDialog(kind, docs);
}

// The formatted (rich) copy of the results, kept for the whole visit so that
// Word, PDF and EPUB all come from the same formatting. A copy is per set of
// documents; when their OCR text changes it is rebuilt from the new text.
const richDocs = new Map();
const richKey = (docs) => docs.map((d) => d.name).join('\u0000');
let preferredFont = (() => { try { return FONT_BY_ID[localStorage.getItem('farsi-ocr:font')] ? localStorage.getItem('farsi-ocr:font') : DEFAULT_FONT; } catch { return DEFAULT_FONT; } })();

function richFor(docs) {
  const key = richKey(docs);
  const source = plainText(docs);
  const kept = richDocs.get(key);
  if (kept && kept.source === source) return {entry: kept, resynced: false};
  const entry = {source, ast: fromDocs(docs, {...defaultSettings(), font: preferredFont}), edited: false};
  richDocs.set(key, entry);
  return {entry, resynced: !!kept?.edited};
}

let pdfLibs = null;
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = Object.assign(document.createElement('script'), {src, async: true});
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('دانلود ' + src.split('/').pop() + ' ناموفق بود')); };
    document.head.append(s);
  });
}
// pdf-lib and fontkit (about 1.3 MB together) are fetched only for the first PDF.
function loadPdfLibs() {
  pdfLibs ||= Promise.all([
    window.PDFLib ? null : loadScript('vendor/pdf-lib/pdf-lib.min.js'),
    window.fontkit ? null : loadScript('vendor/pdf-lib/fontkit.umd.min.js'),
  ]).then(() => ({PDFLib: window.PDFLib, fontkit: window.fontkit})).catch((e) => { pdfLibs = null; throw e; });
  return pdfLibs;
}

async function saveRich(kind, ast, name) {
  if (kind === 'docx') return download(await toDocx(ast), name + EXT.docx);
  if (kind === 'epub') return download(await toEpub(ast, {fontBytes}), name + EXT.epub);
  const libs = await loadPdfLibs();
  const bytes = await toPdf(ast, {...libs, fontBytes});
  download(new Blob([bytes], {type: 'application/pdf'}), name + EXT.pdf);
}

function openExportDialog(kind, docs) {
  const dlg = $('export-dialog');
  const label = FORMAT_LABEL[kind];
  $('export-format').textContent = label;
  dlg.querySelector('.export-format-name').textContent = label;
  const {entry, resynced} = richFor(docs);
  const note = $('export-rich-note');
  note.hidden = !(entry.edited || resynced);
  note.textContent = resynced ? 'متن تشخیص‌داده‌شده تغییر کرده بود؛ نسخهٔ قالب‌بندی‌شده از متن تازه دوباره ساخته شد.'
    : 'قالب‌بندی‌ای که در ویرایشگر انجام دادید حفظ شده است و «ذخیرهٔ فوری» از همان استفاده می‌کند.';
  $('export-quick').textContent = entry.edited ? '⬇ ذخیرهٔ فوری با همین قالب‌بندی' : '⬇ ذخیرهٔ فوری';
  const fontSel = $('export-font');
  if (!fontSel.options.length) {
    for (const f of FONTS) fontSel.append(Object.assign(document.createElement('option'), {value: f.id, textContent: `${f.name}${f.id === DEFAULT_FONT ? ' (پیش‌فرض)' : ''}`}));
  }
  const showFont = (id) => {
    $('export-font-sample').style.fontFamily = `${cssFamily(id)}, Vazirmatn, Tahoma, sans-serif`;
    fontSel.style.fontFamily = cssFamily(id);
    $('export-font-note').textContent = FONT_BY_ID[id].note;
    loadFontFace(id).catch(() => {});
  };
  fontSel.value = entry.ast.settings.font;
  fontSel.onchange = () => {
    preferredFont = fontSel.value;
    try { localStorage.setItem('farsi-ocr:font', preferredFont); } catch {}
    entry.ast.settings.font = preferredFont;
    showFont(preferredFont);
  };
  showFont(fontSel.value);
  // all five faces for the option previews (they are small and cached)
  for (const f of FONTS) loadFontFace(f.id).then(() => {
    const o = [...fontSel.options].find((x) => x.value === f.id); if (o) o.style.fontFamily = cssFamily(f.id);
  }).catch(() => {});
  $('export-status').textContent = '';
  dlg.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  dlg.returnValue = '';
  dlg.onclose = async () => {
    const choice = dlg.returnValue;
    const name = baseName(docs);
    if (choice === 'edit') {
      const {openEditor} = await import('./editor.js');
      openEditor(entry.ast, {
        format: kind,
        onChange: (ast) => { entry.ast = ast; entry.edited = true; },
        onSave: (format, ast) => saveRich(format, ast, name),
      });
    }
  };
  // the quick path keeps the dialog open while the file is built, to show progress and errors
  $('export-quick').onclick = async (e) => {
    e.preventDefault();
    dlg.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    $('export-status').textContent = `در حال ساخت فایل ${label}…`;
    try {
      await saveRich(kind, entry.ast, baseName(docs));
      dlg.close('saved');
    } catch (error) {
      $('export-status').textContent = `ساخت فایل ${label} ناموفق بود: ${error.message}`;
      dlg.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };
  dlg.showModal();
}

// ---------------------------------------------------------------------------
// Wiring

async function init() {
  const drop = $('drop'), input = $('file-input');
  input.onchange = () => { addFiles(input.files); input.value = ''; };
  // phones and tablets: a direct «take a photo» button next to picking a file
  const camera = $('camera-input');
  camera.onchange = () => { addFiles(camera.files); camera.value = ''; };
  $('camera-row').hidden = !matchMedia('(pointer: coarse)').matches;
  suggestDesktopDownload();
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const t of ['dragleave', 'drop']) drop.addEventListener(t, () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); if (!state.running) addFiles(e.dataTransfer.files); });
  document.addEventListener('paste', (e) => {
    if (state.running || e.target.closest?.('textarea, input')) return;
    const files = [...(e.clipboardData?.files || [])].map((f, i) =>
      f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}-${i + 1}.png`, {type: f.type}));
    if (files.length) addFiles(files);
  });

  $('load-model').onclick = () => loadModel().catch(() => {});
  $('start').onclick = run;
  $('stop').onclick = () => { state.stopping = true; if (currentModel() === 'koochik') state.client?.cancel(); $('run-status').textContent = 'در حال توقف…'; };
  $('clear-results').onclick = () => { if (!state.running) clearResults(); };
  $('clear-files').onclick = () => {
    if (state.running) return;
    dropFiles([...state.files]);
    $('run-status').textContent = '';
    $('run-status').classList.remove('error');
    renderFiles();
  };
  $('copy-all').onclick = async () => {
    try { await navigator.clipboard.writeText(toText(exportDocs(state.docs))); $('copy-all').textContent = 'کپی شد ✓'; }
    catch { $('copy-all').textContent = 'کپی نشد'; }
    setTimeout(() => { $('copy-all').textContent = 'کپی همهٔ متن'; }, 2000);
  };
  document.querySelectorAll('[data-export]').forEach((b) => { b.onclick = () => exportAs(b.dataset.export); });
  $('clear-cache').onclick = async () => {
    if (state.running || modelBusy()) return;
    const model = currentModel();
    await forgetModel(model);
    $('model-status').textContent = 'مدل از حافظهٔ مرورگر پاک شد.';
    applyModelChoice();
  };
  $('clear-all-cache').onclick = async () => {
    if (state.running || modelBusy()) return;
    for (const m of MODELS) await forgetModel(m.id);
    $('model-status').textContent = 'همهٔ مدل‌ها از حافظهٔ مرورگر پاک شدند.';
    applyModelChoice();
  };

  buildModelCards();
  const valid = (id) => id in MODEL_BY_ID;
  let chosen = DEFAULT_MODEL;
  try {
    const saved = localStorage.getItem(MODEL_KEY);
    if (valid(saved)) chosen = saved;
  } catch {}
  // ?model=<id> (from the benchmark page) only picks the model; nothing is loaded or downloaded.
  const asked = new URLSearchParams(location.search).get('model');
  if (valid(asked)) {
    chosen = asked;
    try { localStorage.setItem(MODEL_KEY, asked); } catch {}
  }
  document.querySelector(`input[name=model][value="${chosen}"]`).checked = true;
  $('model-cards').addEventListener('change', () => {
    try { localStorage.setItem(MODEL_KEY, currentModel()); } catch {}
    $('model-status').textContent = '';
    $('model-status').classList.remove('error');
    $('model-progress').hidden = true;
    applyModelChoice();
  });
  applyModelChoice();

  state.gpuOk = await checkWebGPU();
  state.gpuChecked = true;
  state.gpuBanner = !$('gpu-banner').hidden;
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  applyModelChoice();
}

// On a desktop computer, highlight the desktop-app download for its OS.
function suggestDesktopDownload() {
  const ua = navigator.userAgent, platform = navigator.userAgentData?.platform || navigator.platform || '';
  if (/Android|iPhone|iPad|Mobile/i.test(ua) || navigator.userAgentData?.mobile) return;
  const os = /Win/i.test(platform) || /Windows/.test(ua) ? 'windows'
    : /Mac/i.test(platform) && !(navigator.maxTouchPoints > 1) ? 'mac'
    : /Linux/i.test(platform) || /Linux|X11/.test(ua) ? 'linux' : null;
  const card = os && document.querySelector(`.os-btn[data-os="${os}"]`);
  if (!card) return;
  card.classList.add('suggested');
  card.append(Object.assign(document.createElement('span'), {className: 'os-tag', textContent: 'پیشنهادی برای سیستم شما'}));
}

// Closes a model's worker and removes its files from Cache Storage.
async function forgetModel(model) {
  if (isPageModel(model)) {
    state.pageClients[model]?.close();
    delete state.pageClients[model];
  } else {
    state.client?.close();
    state.client = null;
  }
  await deleteModelCache(model);
  state.cached[model] = false;
}

// One radio card per model in the catalog: name, use, download size, cache
// state, hardware and license, so nothing is hidden in a cut-off menu. Built
// once; renderModelCards() then only refreshes the cache and hardware badges
// (rebuilding would lose keyboard focus while arrowing through the radios).
function buildModelCards() {
  const badge = (text, cls = '') => `<span class="badge ${cls}">${text}</span>`;
  $('model-cards').innerHTML = MODELS.map((m) => `<label class="model-card">
      <input type="radio" name="model" value="${m.id}">
      <span class="mc-head"><b dir="ltr" class="nw">${m.label}</b>${m.recommended ? badge('پیشنهادی', 'rec') : ''}</span>
      <span class="mc-use">${m.use}</span>
      <span class="badges">${badge(sizeLabel(m), m.downloadMB >= 200 ? 'warn' : '')}<span class="badge" data-cache hidden></span><span class="badge" data-hw>${hardwareLabel(m)}</span>${badge(licenseLabel(m), m.license.commercial ? '' : 'warn')}</span>
    </label>`).join('');
}

function renderModelCards() {
  for (const card of document.querySelectorAll('.model-card')) {
    const id = card.querySelector('input').value, m = MODEL_BY_ID[id];
    const cache = card.querySelector('[data-cache]');
    const loaded = isLoaded(id), cached = state.cached[id];
    cache.textContent = loaded ? 'بارگذاری‌شده ✓' : cached ? 'ذخیره‌شده در مرورگر ✓' : 'دانلود نشده';
    cache.hidden = !loaded && cached === undefined;
    cache.classList.toggle('ok', loaded || !!cached);
    const noGpu = m.runtime === 'webgpu' && state.gpuChecked && !state.gpuOk;
    const hw = card.querySelector('[data-hw]');
    hw.textContent = noGpu ? 'WebGPU در این مرورگر نیست' : hardwareLabel(m);
    hw.classList.toggle('error', noGpu);
  }
}

// After a download (or a failed one) the cache controls appear only if something is now saved.
async function refreshCacheState() {
  await Promise.all(MODELS.map(async (m) => { state.cached[m.id] = await modelIsCached(m.id); }));
  renderModelCards();
  showCacheSummary();
}

function showCacheSummary() {
  const known = MODELS.filter((m) => state.cached[m.id] !== undefined);
  const saved = MODELS.filter((m) => state.cached[m.id]);
  const el = $('cache-summary');
  // nothing saved yet (or not known yet): no cache controls at all
  $('clear-cache').hidden = !state.cached[currentModel()];
  $('cache-row').hidden = known.length < MODELS.length || !saved.length;
  if (known.length < MODELS.length) { el.textContent = ''; $('clear-all-cache').hidden = true; return; }
  const total = saved.reduce((n, m) => n + m.downloadMB, 0);
  el.textContent = saved.length
    ? `${fa(saved.length)} مدل در حافظهٔ مرورگر ذخیره شده است (حدود ${fa(total)} مگابایت): ${saved.map((m) => m.short).join('، ')}.`
    : 'هیچ مدلی در حافظهٔ مرورگر ذخیره نشده است.';
  $('clear-all-cache').hidden = !saved.length;
}

// The options in «تنظیمات» that only some models use say which ones, from the catalog.
function showSettingsNotes() {
  const caps = MODEL_BY_ID[currentModel()].capabilities;
  const names = (key) => capable(key).map((m) => m.short).join('، ');
  $('mode-note').textContent = caps.markdown ? '' : `(فقط مدل ${names('markdown')}؛ این مدل متن ساده می‌دهد)`;
  $('pdf-width-note').textContent = caps.pdfWidth ? '' : `(فقط مدل ${names('pdfWidth')})`;
}

async function applyModelChoice() {
  const model = currentModel();
  const koochik = model === 'koochik';
  $('gpu-banner').hidden = !koochik || !state.gpuBanner;
  $('gpu-info').hidden = !koochik || !$('gpu-info').innerHTML;
  let note = modelNote(model);
  if (MODEL_BY_ID[model].runtime === 'webgpu' && !state.gpuOk) note += ' بدون WebGPU این مدل اجرا نمی‌شود.';
  $('model-note').textContent = note;
  $('model-note').hidden = !note;
  showModelState();
  showSettingsNotes();
  updateButtons();
  await Promise.all(MODELS.map(async (m) => { state.cached[m.id] = await modelIsCached(m.id); }));
  renderModelCards();
  showCacheSummary();
  if (currentModel() === model) updateButtons();
}

init();
