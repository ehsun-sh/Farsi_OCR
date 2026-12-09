// Benchmark page: shows the saved results (benchmark/results/*.json, bundled
// into benchmark/manifest.json at build time), runs a model on the sample pages
// in this browser, and adds result files made elsewhere (e.g. the desktop app).
import {DEFAULT_SCORING, NORMALIZATION_RULES, alignChars, median, scoreResult} from './bench-metrics.js';
import {MODEL_LABELS, WEB_MODELS, hasWebGPU, isModelCached} from './ocr-models.js';

const $ = (id) => document.getElementById(id);
const fa = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);
const pct = (x) => fa((100 * x).toFixed(1)) + '٪';
const num = (x, digits = 1) => Number.isFinite(x) ? fa(x.toFixed(digits)) : '—';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);
const MACHINE_KEY = 'farsi-ocr:bench-machine';

const state = {manifest: null, results: [], selected: null, running: false, stopping: false, gpu: null, cached: {}};
const README_URL = 'https://github.com/ehsun-sh/Farsi_OCR/blob/main/benchmark/README.md';
const truthSamples = () => state.manifest?.samples.filter((s) => s.truth != null) || [];

const scoring = () => ({...DEFAULT_SCORING, ...state.manifest.scoring});
const categories = () => state.manifest.categories.filter((c) => state.manifest.samples.some((s) => s.category === c.id && s.truth != null));
const modelLabel = (r) => r.label || MODEL_LABELS[r.model] || r.model;
const runtimeLabel = (r) => r.runtime === 'desktop' ? 'برنامهٔ کامپیوتر' : 'مرورگر';
const machineLabel = (r) => r.machine?.name || r.machine?.summary || '—';

async function init() {
  try {
    const response = await fetch('benchmark/manifest.json', {cache: 'no-cache'});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.manifest = await response.json();
  } catch (error) {
    $('empty-note').hidden = false;
    $('empty-note').textContent = 'فایل بنچمارک خوانده نشد: ' + error.message;
    return;
  }
  state.results = state.manifest.results.map((r) => ({...r, saved: true}));

  const s = scoring();
  $('weights').textContent = `${fa(Math.round(s.accuracyWeight * 100))}٪ امتیاز دقت + ${fa(Math.round(s.speedWeight * 100))}٪ امتیاز سرعت`;
  $('speed-rule').textContent = `امتیاز سرعت روی مقیاس لگاریتمی است: ${fa(s.fastSeconds)} ثانیه یا کمتر برای هر صفحه = ۱۰۰، ${fa(s.slowSeconds)} ثانیه یا بیشتر = ۰ (پس ۱ در برابر ۲ ثانیه همان‌قدر فرق دارد که ۱۰ در برابر ۲۰ ثانیه).`;
  $('norm-rules').innerHTML = NORMALIZATION_RULES.map((r) => `<li>${esc(r)}</li>`).join('');

  const select = $('bench-model');
  select.innerHTML = Object.entries(WEB_MODELS).map(([id, m]) =>
    `<option value="${id}">${esc(m.label)} — ${esc(m.device)} — حدود ${fa(m.downloadMB)} مگابایت</option>`).join('');
  select.onchange = () => updateRunControls();
  $('bench-runs').value = String(state.manifest.runs || 3);
  try { $('bench-machine').value = localStorage.getItem(MACHINE_KEY) || ''; } catch {}
  $('bench-machine').onchange = () => { try { localStorage.setItem(MACHINE_KEY, $('bench-machine').value.trim()); } catch {} };
  $('bench-run').onclick = () => runBenchmark().catch(() => {});
  $('bench-stop').onclick = () => { state.stopping = true; $('bench-status').textContent = 'بعد از این صفحه متوقف می‌شود…'; };
  $('bench-file').onchange = (e) => addFiles(e.target.files);

  renderSamples();
  renderTable();
  updateRunControls();
  state.gpu = await hasWebGPU();
  await refreshCacheState();
}

async function refreshCacheState() {
  await Promise.all(Object.keys(WEB_MODELS).map(async (id) => { state.cached[id] = await isModelCached(id); }));
  updateRunControls();
}

// Download size, cache state and WebGPU support of the chosen model; the run
// button stays off when there is nothing to measure or the model can't run here.
function updateRunControls() {
  const id = $('bench-model').value, m = WEB_MODELS[id];
  const note = $('bench-model-note'), run = $('bench-run');
  const noSamples = !truthSamples().length;
  const noGpu = m.needsWebGPU && state.gpu === false;
  const cached = state.cached[id];
  let text;
  if (noGpu) text = 'این مرورگر یا دستگاه WebGPU ندارد؛ این مدل این‌جا اجرا نمی‌شود. Chrome یا Edge جدید روی کامپیوتر را امتحان کنید.';
  else if (cached) text = 'ذخیره‌شده در مرورگر ✓ — بدون دانلود دوباره بارگذاری می‌شود.';
  else if (cached === false) text = `دانلود نشده — با زدن «شروع بنچمارک» حدود ${fa(m.downloadMB)} مگابایت دانلود می‌شود.`;
  else text = `حجم دانلود: حدود ${fa(m.downloadMB)} مگابایت.`;
  if (m.needsWebGPU && !noGpu) text += ' به WebGPU (کارت گرافیک) نیاز دارد.';
  note.textContent = text;
  note.classList.toggle('error', noGpu);
  note.classList.toggle('ok', !!cached && !noGpu);
  run.disabled = state.running || noSamples || noGpu;
  run.textContent = !noSamples && !noGpu && cached === false ? `شروع بنچمارک (دانلود حدود ${fa(m.downloadMB)} مگابایت)` : 'شروع بنچمارک';
  $('bench-run-hint').hidden = !noSamples;
}

// ---------------------------------------------------------------------------
// Results table

function renderTable() {
  const cats = categories();
  const table = $('results'), note = $('empty-note');
  const total = state.manifest.samples.length;
  $('sample-count').textContent = `${fa(total)} صفحهٔ نمونه`;
  if (!cats.length) {
    note.hidden = false;
    note.innerHTML = 'هنوز صفحهٔ نمونه‌ای برای سنجش اضافه نشده است، پس جدول خالی است. برای مقایسه، چند تصویر صفحه همراه با متن درست هر صفحه لازم است؛ ' +
      `<a href="${README_URL}" target="_blank" rel="noopener">راهنمای افزودن صفحه‌های نمونه</a> را ببینید.`;
    table.hidden = true;
    $('row-hint').hidden = true;
    return;
  }
  const rows = state.results.map((r, index) => ({r, index, s: scoreResult(r, state.manifest.samples, cats, scoring())}));
  rows.sort((a, b) => (b.s.overall ?? -1) - (a.s.overall ?? -1));
  note.hidden = rows.length > 0;
  note.textContent = 'هنوز نتیجه‌ای ثبت نشده است. بنچمارک را در همین صفحه اجرا کنید یا فایل نتیجه اضافه کنید.';
  table.hidden = !rows.length;
  $('row-hint').hidden = !rows.length;
  table.innerHTML = `<thead><tr><th>مدل</th><th>اجرا</th><th>سخت‌افزار</th>${cats.map((c) => `<th>${esc(c.title)}</th>`).join('')}<th>امتیاز کل</th></tr></thead>
    <tbody>${rows.map(({r, index, s}) => `<tr data-index="${index}" tabindex="0" aria-selected="${state.selected === index}" class="${state.selected === index ? 'selected' : ''}">
      <td><span class="row-arrow" aria-hidden="true">${state.selected === index ? '▾' : '◂'}</span> <b dir="ltr">${esc(modelLabel(r))}</b>${r.saved ? '' : ' <span class="tag">ذخیره نشده</span>'}</td>
      <td>${runtimeLabel(r)}<div class="sub">${esc(r.device || '')}</div></td>
      <td>${esc(machineLabel(r))}<div class="sub">${esc((r.date || '').slice(0, 10))}</div></td>
      ${cats.map((c) => cell(s.categories[c.id])).join('')}
      <td class="score total">${s.overall == null ? '—' : fa(Math.round(s.overall))}${s.complete ? '' : '<div class="sub">ناقص</div>'}</td>
    </tr>`).join('')}</tbody>`;
  for (const tr of table.querySelectorAll('tbody tr')) {
    const pick = () => {
      const index = +tr.dataset.index;
      state.selected = state.selected === index ? null : index; // a second click closes the details
      renderTable(); renderDetails();
      table.querySelector(`tbody tr[data-index="${index}"]`)?.focus();
    };
    tr.onclick = pick;
    tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  }
}

function cell(c) {
  if (!c || c.score == null) return '<td class="score">—</td>';
  return `<td class="score" title="CER ${(c.cer * 100).toFixed(1)}% · WER ${(c.wer * 100).toFixed(1)}% · ${c.secondsPerPage.toFixed(2)} s/page">
    ${fa(Math.round(c.score))}<div class="sub">خطا ${pct(c.cer)} · ${num(c.secondsPerPage)} ث</div></td>`;
}

function renderDetails() {
  const box = $('details');
  const r = state.results[state.selected];
  if (!r) { box.innerHTML = ''; return; }
  const cats = categories();
  const s = scoreResult(r, state.manifest.samples, cats, scoring());
  const titles = Object.fromEntries(state.manifest.categories.map((c) => [c.id, c.title]));
  const machine = r.machine || {};
  box.innerHTML = `<div class="bench-details">
    <h3><span dir="ltr">${esc(modelLabel(r))}</span> · ${runtimeLabel(r)} · ${esc(machineLabel(r))}</h3>
    <p class="small muted">بارگذاری مدل: ${num(r.loadSeconds)} ثانیه · ${fa(r.runs || 1)} اجرا برای هر صفحه · ${esc(r.device || '')}
      ${machine.summary && machine.name ? ' · ' + esc(machine.summary) : ''} · نسخهٔ برنامه ${esc(r.appVersion || '?')} · ${esc((r.date || '').replace('T', ' ').slice(0, 16))}</p>
    <div class="row">
      ${WEB_MODELS[r.model] ? `<a class="btn small" href="./?model=${encodeURIComponent(r.model)}" target="_blank" rel="noopener">انتخاب این مدل در صفحهٔ OCR</a>` : ''}
      ${r.saved ? '' : '<button class="btn small" id="save-result">دانلود فایل نتیجه (JSON)</button>'}
      ${r.saved ? '' : '<button class="btn small ghost" id="drop-result">حذف از جدول</button>'}
    </div>
    <div class="table-wrap"><table class="bench-table small-table"><thead><tr><th>دسته</th><th>CER</th><th>WER</th><th>ثانیه برای هر صفحه</th><th>امتیاز دقت</th><th>امتیاز سرعت</th><th>امتیاز</th></tr></thead><tbody>
      ${cats.map((c) => { const x = s.categories[c.id]; return x?.score == null ? `<tr><td>${esc(c.title)}</td><td colspan="6">اجرا نشده</td></tr>`
        : `<tr><td>${esc(c.title)}${x.missing ? ` <span class="tag">${fa(x.missing)} صفحه کم</span>` : ''}</td><td>${pct(x.cer)}</td><td>${pct(x.wer)}</td><td>${num(x.secondsPerPage, 2)}</td><td>${fa(Math.round(x.accuracy))}</td><td>${fa(Math.round(x.speed))}</td><td><b>${fa(Math.round(x.score))}</b></td></tr>`; }).join('')}
    </tbody></table></div>
    <h4>صفحه‌ها</h4>
    ${s.pages.map((p, i) => `<details class="bench-page" data-page="${i}">
      <summary><span dir="ltr">${esc(titles[p.category] || p.category)} / ${esc(p.sample)}</span> — خطای حرفی ${pct(p.cer)} · کلمه‌ای ${pct(p.wer)} · ${num(p.seconds, 2)} ثانیه</summary>
      <div class="diff-legend small muted"><span class="d-del">حرف جاافتاده</span> <span class="d-ins">حرف اضافه</span> <span class="d-sub">حرف اشتباه</span> (متن یکسان‌سازی‌شده)</div>
      <div class="diff"></div>
    </details>`).join('')}
  </div>`;
  box.querySelectorAll('.bench-page').forEach((el) => {
    el.addEventListener('toggle', () => {
      const diff = el.querySelector('.diff');
      if (!el.open || diff.childElementCount || diff.textContent) return;
      const p = s.pages[+el.dataset.page];
      diff.innerHTML = renderDiff(p.truth, p.text);
    });
  });
  $('save-result')?.addEventListener('click', () => downloadResult(r));
  $('drop-result')?.addEventListener('click', () => {
    state.results.splice(state.selected, 1);
    state.selected = null;
    renderTable(); renderDetails();
  });
}

function renderDiff(truth, text) {
  const ops = alignChars(truth, text);
  if (!ops) return '<p class="muted">متن برای نمایش تفاوت خیلی طولانی است.</p>';
  let html = '';
  for (const o of ops) {
    if (o.op === 'same') html += esc(o.ref);
    else if (o.op === 'del') html += `<del class="d-del" title="جاافتاده">${o.ref === ' ' ? '␣' : esc(o.ref)}</del>`;
    else if (o.op === 'ins') html += `<ins class="d-ins" title="اضافه">${o.hyp === ' ' ? '␣' : esc(o.hyp)}</ins>`;
    else html += `<span class="d-sub" title="درست: ${esc(o.ref)}">${esc(o.hyp)}</span>`;
  }
  return html;
}

function renderSamples() {
  const {samples, categories: cats} = state.manifest;
  $('samples').innerHTML = cats.map((c) => {
    const list = samples.filter((s) => s.category === c.id);
    return `<div class="sample-cat"><b>${esc(c.title)}</b> <span class="muted small" dir="ltr">(${esc(c.id)})</span>:
      ${list.length ? list.map((s) => `<a href="${esc(s.image)}" target="_blank" dir="ltr">${esc(s.id)}</a>${s.truth == null ? ' <span class="tag">بدون متن درست</span>' : ''}`).join('، ')
        : '<span class="muted">هنوز صفحه‌ای نیست</span>'}</div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Running a model in this browser

async function runBenchmark() {
  if (state.running) return;
  const id = $('bench-model').value, spec = WEB_MODELS[id];
  const runs = +$('bench-runs').value;
  const samples = state.manifest.samples.filter((s) => s.truth != null);
  const status = $('bench-status'), bar = $('bench-progress');
  status.classList.remove('error');
  if (!samples.length || $('bench-run').disabled) return;
  state.running = true; state.stopping = false;
  $('bench-run').disabled = true; $('bench-stop').hidden = false;
  bar.hidden = false; setBar(0);
  const model = spec.create();
  try {
    status.textContent = `بارگذاری ${spec.label}…`;
    const t0 = performance.now();
    const info = await model.load((text) => { status.textContent = text; });
    const loadSeconds = (performance.now() - t0) / 1000;

    const images = new Map();
    const image = async (s) => {
      if (!images.has(s.image)) {
        const response = await fetch(s.image);
        if (!response.ok) throw new Error(`${s.image}: HTTP ${response.status}`);
        images.set(s.image, await response.blob());
      }
      return images.get(s.image);
    };

    status.textContent = 'گرم‌کردن مدل (این اجرا حساب نمی‌شود)…';
    await model.read(await image(samples[0]));

    const pages = [];
    const steps = samples.length * runs;
    let done = 0;
    for (const s of samples) {
      const seconds = [];
      let text = '';
      for (let run = 0; run < runs; run++) {
        if (state.stopping) throw new DOMException('Stopped', 'AbortError');
        status.textContent = `${s.category}/${s.id} — اجرای ${fa(run + 1)} از ${fa(runs)}`;
        const blob = await image(s);
        const t = performance.now();
        text = await model.read(blob);
        seconds.push(+((performance.now() - t) / 1000).toFixed(3));
        setBar(++done / steps);
      }
      pages.push({category: s.category, sample: s.id, seconds, text});
    }
    const result = {
      schema: 1, model: id, label: spec.label, runtime: 'web', device: spec.device + (info?.threads > 1 ? `, ${info.threads} threads` : ''),
      appVersion: document.querySelector('.version-chip')?.textContent.replace(/^v/, '') || '',
      machine: {name: $('bench-machine').value.trim() || undefined, summary: machineSummary(info)},
      date: new Date().toISOString(), runs, warmup: 1, loadSeconds: +loadSeconds.toFixed(2), pages,
    };
    state.results.push(result);
    state.selected = state.results.length - 1;
    renderTable(); renderDetails();
    const sec = median(pages.map((p) => median(p.seconds)));
    status.textContent = `تمام شد: ${fa(pages.length)} صفحه، میانهٔ ${num(sec, 2)} ثانیه برای هر صفحه. نتیجه به جدول اضافه شد؛ برای ثبت دائمی، فایل JSON را دانلود کنید.`;
  } catch (error) {
    if (error.name === 'AbortError') status.textContent = 'متوقف شد.';
    else { console.error(error); status.classList.add('error'); status.textContent = 'خطا: ' + (error.message || error); }
    throw error;
  } finally {
    model.close();
    state.running = false;
    $('bench-stop').hidden = true;
    bar.hidden = true;
    refreshCacheState();
  }
}

function machineSummary(info) {
  const ua = navigator.userAgentData;
  const browser = ua?.brands?.find((b) => /Chrome|Edge|Opera/.test(b.brand)) || null;
  const os = ua?.platform || (/Windows/.test(navigator.userAgent) ? 'Windows' : /Mac/.test(navigator.userAgent) ? 'macOS' : /Linux/.test(navigator.userAgent) ? 'Linux' : '');
  const name = browser ? `${browser.brand} ${browser.version}` : (navigator.userAgent.match(/(Firefox|Safari)\/[\d.]+/)?.[0] || 'Browser');
  return [name, os, `${navigator.hardwareConcurrency || '?'} CPU threads`, info?.gpu].filter(Boolean).join(' · ');
}

function setBar(fraction) { $('bench-progress').querySelector('.bar').style.width = `${Math.round(fraction * 100)}%`; }

function downloadResult(r) {
  const {saved, file, ...data} = r;
  const name = `${r.runtime}-${r.model}-${(r.machine?.name || 'machine').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'machine'}-${(r.date || '').slice(0, 10)}.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1) + '\n'], {type: 'application/json'}));
  const a = Object.assign(document.createElement('a'), {href: url, download: name});
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function addFiles(files) {
  const status = $('bench-status');
  for (const f of files) {
    try {
      const r = JSON.parse(await f.text());
      if (!Array.isArray(r.pages) || !r.model) throw new Error('فایل نتیجهٔ بنچمارک نیست');
      state.results.push(r);
      state.selected = state.results.length - 1;
      status.classList.remove('error');
      status.textContent = `${f.name} اضافه شد.`;
    } catch (error) {
      status.classList.add('error');
      status.textContent = `${f.name}: ${error.message}`;
    }
  }
  $('bench-file').value = '';
  renderTable(); renderDetails();
}

init();
