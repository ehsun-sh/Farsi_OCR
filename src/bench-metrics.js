// OCR benchmark scoring, shared by the benchmark page (benchmark.js) and the
// Node scripts (scripts/bench-report.mjs, scripts/test-bench.mjs).
//
// A result file (benchmark/results/*.json, or one made by the page or by the
// desktop app's --bench mode) stores only what the model read and how long it
// took. Everything here is computed from that and the ground truth, so a change
// to the normalization or the scoring re-scores every model.

// ---------------------------------------------------------------------------
// Text normalization: differences that are not reading errors are removed
// before comparing, so no model is penalised for them.

const DIGITS = {'۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'};
const LETTERS = {
  'ي': 'ی', 'ى': 'ی', 'ې': 'ی', 'ۍ': 'ی', // Arabic yeh forms -> Persian yeh
  'ك': 'ک', // Arabic kaf -> Persian keheh
  'ۀ': 'ه', 'ە': 'ه', 'ة': 'ه', // heh with hamza / teh marbuta: the hamza is a diacritic here
  'ٱ': 'ا',
};
const PUNCT = {
  '،': ',', '٬': ',', '؛': ';', '؟': '?', '٪': '%', '٫': '.', '۔': '.',
  '«': '"', '»': '"', '“': '"', '”': '"', '„': '"', '‘': "'", '’': "'",
  '–': '-', '—': '-', '−': '-', '…': '...',
};
// Harakat, tanwin, shadda, sukun, superscript alef, Quranic marks, hamza above/below, tatweel.
const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
// Bidi controls, BOM, ZWJ, soft hyphen.
const INVISIBLE = /[​‍‎‏‪-‮⁦-⁩﻿­]/g;

export const NORMALIZATION_RULES = [
  'ي/ى عربی ← ی فارسی، ك ← ک، ۀ و ة ← ه',
  'ارقام فارسی و عربی ← ارقام لاتین',
  'حذف اعراب (فتحه، کسره، تشدید، تنوین، همزهٔ روی حرف) و کشیده (ـ)',
  'نیم‌فاصله ← فاصله؛ چند فاصله، Tab و خط جدید ← یک فاصله',
  'یکسان‌سازی نشانه‌ها: ، ؛ ؟ « » ← , ; ? "',
];

export function normalizeText(text) {
  let t = String(text ?? '').normalize('NFKC');
  t = t.replace(/[۰-۹٠-٩]/g, (c) => DIGITS[c]);
  t = t.replace(/[يىېۍكۀەةٱ]/g, (c) => LETTERS[c]);
  t = t.replace(DIACRITICS, ''); // NFC keeps آ/أ/ؤ/ئ precomposed, so they survive
  t = t.replace(INVISIBLE, '');
  t = t.replace(/[،٬؛؟٪٫۔«»“”„‘’–—−…]/g, (c) => PUNCT[c]);
  t = t.replace(/[\s‌ ]+/g, ' ');
  t = t.replace(/ ([.,;:?!)\]}])/g, '$1').replace(/([(\[{]) /g, '$1');
  return t.trim();
}

// ---------------------------------------------------------------------------
// Edit distance

// Levenshtein distance between two arrays (of code points or word ids).
export function editDistance(a, b) {
  if (a.length < b.length) [a, b] = [b, a];
  if (!b.length) return a.length;
  let prev = new Uint32Array(b.length + 1), cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ai = a[i - 1];
    for (let j = 1; j <= b.length; j++) {
      const sub = prev[j - 1] + (ai === b[j - 1] ? 0 : 1);
      const del = prev[j] + 1, ins = cur[j - 1] + 1;
      cur[j] = sub < del ? (sub < ins ? sub : ins) : (del < ins ? del : ins);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

const chars = (s) => Array.from(s);
function words(ref, hyp) {
  const ids = new Map();
  const id = (w) => { if (!ids.has(w)) ids.set(w, ids.size); return ids.get(w); };
  const split = (s) => (s ? s.split(' ') : []).map(id);
  return [split(ref), split(hyp)];
}

// Errors and lengths for one page (texts are normalized here).
export function comparePage(truth, output) {
  const ref = normalizeText(truth), hyp = normalizeText(output);
  const [rw, hw] = words(ref, hyp);
  return {
    charErrors: editDistance(chars(ref), chars(hyp)), chars: chars(ref).length,
    wordErrors: editDistance(rw, hw), words: rw.length,
  };
}

// Character-level alignment for showing differences:
// [{op: 'same'|'sub'|'del'|'ins', ref, hyp}] (del = missing from output, ins = extra in output).
export function alignChars(truth, output) {
  const a = chars(normalizeText(truth)), b = chars(normalizeText(output));
  const w = b.length + 1;
  if ((a.length + 1) * w > 25e6) return null; // too long to show
  const d = new Uint32Array((a.length + 1) * w);
  for (let j = 0; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    d[i * w] = i;
    for (let j = 1; j <= b.length; j++) {
      d[i * w + j] = Math.min(d[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), d[(i - 1) * w + j] + 1, d[i * w + j - 1] + 1);
    }
  }
  const ops = [];
  let i = a.length, j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i * w + j] === d[(i - 1) * w + j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) {
      ops.push({op: a[i - 1] === b[j - 1] ? 'same' : 'sub', ref: a[i - 1], hyp: b[j - 1]}); i--; j--;
    } else if (i > 0 && d[i * w + j] === d[(i - 1) * w + j] + 1) {
      ops.push({op: 'del', ref: a[i - 1], hyp: ''}); i--;
    } else {
      ops.push({op: 'ins', ref: '', hyp: b[j - 1]}); j--;
    }
  }
  return ops.reverse();
}

// ---------------------------------------------------------------------------
// Scores

export const DEFAULT_SCORING = {
  accuracyWeight: 0.7, // final = 70% accuracy + 30% speed
  speedWeight: 0.3,
  fastSeconds: 1,      // seconds per page that earn a full speed score
  slowSeconds: 100,    // seconds per page that earn zero (log scale in between)
};

export const median = (xs) => {
  const s = [...xs].sort((x, y) => x - y), m = s.length >> 1;
  return !s.length ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const clamp = (x) => Math.max(0, Math.min(100, x));

// Accuracy score 0-100 from the character error rate (CER 0 -> 100, CER >= 1 -> 0).
export const accuracyScore = (cer) => clamp(100 * (1 - cer));

// Speed score 0-100 from seconds per page, on a log scale, so 1 s vs 2 s counts
// as much as 10 s vs 20 s.
export function speedScore(seconds, {fastSeconds, slowSeconds} = DEFAULT_SCORING) {
  if (!(seconds > 0)) return 100;
  return clamp(100 * Math.log(slowSeconds / seconds) / Math.log(slowSeconds / fastSeconds));
}

// samples: [{category, id, truth}] (truth = ground-truth text)
// result:  {pages: [{category, sample, seconds: [..], text}], ...}
// -> {categories: {id: {cer, wer, secondsPerPage, accuracy, speed, score, pages, missing}}, overall, complete, pages: [...]}
export function scoreResult(result, samples, categories, scoring = DEFAULT_SCORING) {
  scoring = {...DEFAULT_SCORING, ...scoring};
  const byKey = new Map(result.pages.map((p) => [`${p.category}/${p.sample}`, p]));
  const pages = [];
  const out = {};
  for (const cat of categories) {
    const list = samples.filter((s) => s.category === cat.id && s.truth != null);
    if (!list.length) continue;
    let ce = 0, cn = 0, we = 0, wn = 0, missing = 0;
    const times = [];
    for (const s of list) {
      const page = byKey.get(`${s.category}/${s.id}`);
      if (!page) { missing++; continue; }
      const c = comparePage(s.truth, page.text);
      ce += c.charErrors; cn += c.chars; we += c.wordErrors; wn += c.words;
      const sec = median(page.seconds || []);
      if (Number.isFinite(sec)) times.push(sec);
      pages.push({category: s.category, sample: s.id, seconds: sec, cer: c.chars ? c.charErrors / c.chars : 0,
        wer: c.words ? c.wordErrors / c.words : 0, text: page.text, truth: s.truth});
    }
    if (missing === list.length) { out[cat.id] = {missing, pages: 0}; continue; }
    const cer = cn ? ce / cn : 0, wer = wn ? we / wn : 0;
    const secondsPerPage = times.length ? times.reduce((x, y) => x + y, 0) / times.length : NaN;
    const accuracy = accuracyScore(cer), speed = speedScore(secondsPerPage, scoring);
    out[cat.id] = {cer, wer, secondsPerPage, accuracy, speed, missing, pages: list.length - missing,
      score: scoring.accuracyWeight * accuracy + scoring.speedWeight * speed};
  }
  const scored = Object.values(out).filter((c) => c.score != null);
  const expected = categories.filter((cat) => samples.some((s) => s.category === cat.id && s.truth != null)).length;
  return {
    categories: out,
    pages,
    overall: scored.length ? scored.reduce((x, c) => x + c.score, 0) / scored.length : null,
    complete: scored.length === expected && scored.every((c) => !c.missing),
  };
}
