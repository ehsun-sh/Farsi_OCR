// Ketab OCR (iw4p, Apache-2.0) in the browser: the pure-JavaScript parts.
//
// A port of the pre- and post-processing of the ketab-ocr Python package
// (https://github.com/iw4p/ketab-ocr, v1.3.0):
//   ocr.py          line reader input (trim margins, scale to the line height) and greedy CTC decoding
//   bidi.py         visual (left-to-right) model output -> logical reading order
//   text_lines.py   PP-OCRv5 line detector input and DBNet box post-processing
//   rules.py        reading order: two-page spreads, couplets, columns right to left, page numbers
// No ONNX Runtime here, so it can be tested in Node (scripts/test-ketab.mjs).
import {bidiClass} from './bidi-classes.js';

export const LINE_HEIGHT = 48;
export const MAX_WIDTH = 1600;
export const BATCH_PIXELS = 64 * 1024;
export const PAD_RIGHT = 16;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// ---------------------------------------------------------------------------
// Images: {width, height, data: Uint8Array} single-channel (gray)

// PIL's convert('L'): L = (R*299 + G*587 + B*114) / 1000, rounded.
export function rgbaToGray({width, height, data}) {
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) {
    out[i] = (data[j] * 19595 + data[j + 1] * 38470 + data[j + 2] * 7471 + 0x8000) >> 16;
  }
  return {width, height, data: out};
}

export function crop(img, x0, y0, x1, y1) {
  const w = x1 - x0, h = y1 - y0;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) out.set(img.data.subarray((y0 + y) * img.width + x0, (y0 + y) * img.width + x1), y * w);
  return {width: w, height: h, data: out};
}

// Two-tap interpolation tables for one axis, as OpenCV's resize builds them.
// linear: half-pixel centres; area: OpenCV's INTER_AREA when it enlarges.
function taps(n, N, area) {
  const inv = n / N, scale = 1 / inv; // computed as OpenCV does, so floor() agrees at exact boundaries
  const s0 = new Int32Array(n), s1 = new Int32Array(n), f = new Float32Array(n);
  for (let d = 0; d < n; d++) {
    let src, frac;
    if (area) {
      src = Math.floor(d * scale);
      frac = Math.fround((d + 1) - (src + 1) * inv);
      frac = frac <= 0 ? 0 : frac - Math.floor(frac);
    } else {
      const x = (d + 0.5) * scale - 0.5;
      src = Math.floor(x);
      frac = x - src;
    }
    if (src < 0) { src = 0; frac = 0; }
    if (src >= N - 1) { src = N - 1; frac = 0; }
    s0[d] = src; s1[d] = Math.min(N - 1, src + 1); f[d] = frac;
  }
  return [s0, s1, f];
}

function resize2tap(img, w, h, area) {
  const {width: W, height: H, data} = img;
  const out = new Float32Array(w * h);
  const [xs0, xs1, fx] = taps(w, W, area);
  const [ys0, ys1, fy] = taps(h, H, area);
  for (let y = 0; y < h; y++) {
    const r0 = ys0[y] * W, r1 = ys1[y] * W, f = fy[y];
    for (let x = 0; x < w; x++) {
      const a = data[r0 + xs0[x]] * (1 - fx[x]) + data[r0 + xs1[x]] * fx[x];
      const b = data[r1 + xs0[x]] * (1 - fx[x]) + data[r1 + xs1[x]] * fx[x];
      out[y * w + x] = a * (1 - f) + b * f;
    }
  }
  return out;
}

// OpenCV INTER_LINEAR (no anti-aliasing), float output.
export const resizeLinear = (img, w, h) => resize2tap(img, w, h, false);

// OpenCV INTER_AREA for shrinking (each output pixel averages the input area it
// covers, with fractional edge weights); when either side grows, OpenCV's two-tap area interpolation.
export function resizeArea(img, w, h) {
  const {width: W, height: H, data} = img;
  if (w > W || h > H) return resize2tap(img, w, h, true);
  const weights = (n, N) => {
    const scale = N / n, list = [];
    for (let i = 0; i < n; i++) {
      const a = i * scale, b = (i + 1) * scale, taps = [];
      for (let k = Math.floor(a); k < Math.min(N, Math.ceil(b)); k++) {
        const wgt = Math.min(b, k + 1) - Math.max(a, k);
        if (wgt > 1e-7) taps.push([k, wgt / scale]);
      }
      list.push(taps);
    }
    return list;
  };
  const wx = weights(w, W), wy = weights(h, H);
  const tmp = new Float32Array(w * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (const [k, c] of wx[x]) s += data[row + k] * c;
      tmp[y * w + x] = s;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (const [k, c] of wy[y]) s += tmp[k * w + x] * c;
      out[y * w + x] = s;
    }
  }
  return out;
}

const roundU8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
// Python's round(): halves go to the even neighbour.
export const pyRound = (x) => {
  const r = Math.round(x);
  return Math.abs(x - Math.trunc(x)) === 0.5 && r % 2 ? r - 1 : r;
};

// ---------------------------------------------------------------------------
// Line reader (ocr.py)

// Cut blank margins larger than 0.6 (vertical) / 1.5 (horizontal) times the text height.
export function trimMargins(img, vertical = 0.6, horizontal = 1.5) {
  const {width: W, height: H, data} = img;
  let lo = 255, hi = 0;
  for (const v of data) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < 40) return img;
  const mid = (lo + hi) / 2;
  let top = H, bottom = -1, left = W, right = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (data[y * W + x] < mid) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  bottom += 1; right += 1;
  const textHeight = bottom - top;
  const padV = Math.max(2, pyRound(vertical * textHeight));
  const padH = Math.max(2, pyRound(horizontal * textHeight));
  return crop(img, Math.max(0, left - padH), Math.max(0, top - padV), Math.min(W, right + padH), Math.min(H, bottom + padV));
}

// Gray line image -> {width, data: Float32Array(lineHeight * width)}, ink 1, paper 0.
export function readerInput(img, lineHeight = LINE_HEIGHT, trim = true) {
  const g = trim ? trimMargins(img) : img;
  const width = Math.max(8, Math.min(MAX_WIDTH, pyRound(g.width * lineHeight / g.height)));
  const resized = resizeArea(g, width, lineHeight);
  const data = new Float32Array(resized.length);
  for (let i = 0; i < data.length; i++) data[i] = 1 - roundU8(resized[i]) / 255;
  return {width, data};
}

// Indices grouped by similar width, each group at most BATCH_PIXELS wide in total.
export function batches(widths) {
  const order = widths.map((_, i) => i).sort((a, b) => widths[a] - widths[b] || a - b);
  const out = [];
  let start = 0;
  while (start < order.length) {
    let end = start + 1;
    while (end < order.length && (end - start + 1) * widths[order[end]] <= BATCH_PIXELS) end++;
    out.push(order.slice(start, end));
    start = end;
  }
  return out;
}

// One batch tensor: [n, 1, lineHeight, width] with zeros (paper) on the right.
export function batchTensor(inputs, lineHeight) {
  const width = Math.ceil((Math.max(...inputs.map((x) => x.width)) + PAD_RIGHT) / 4) * 4;
  const data = new Float32Array(inputs.length * lineHeight * width);
  inputs.forEach((x, n) => {
    for (let y = 0; y < lineHeight; y++) {
      data.set(x.data.subarray(y * x.width, (y + 1) * x.width), (n * lineHeight + y) * width);
    }
  });
  return {data, dims: [inputs.length, 1, lineHeight, width], widths: inputs.map((x) => x.width)};
}

// Greedy CTC (class 0 is the blank) over logprobs [steps, classes] -> visual string and confidence.
export function ctcDecode(logprobs, steps, classes, alphabet, offset = 0) {
  let previous = 0, text = '';
  const confidences = [];
  for (let t = 0; t < steps; t++) {
    let best = 0, max = -Infinity;
    const row = offset + t * classes;
    for (let c = 0; c < classes; c++) if (logprobs[row + c] > max) { max = logprobs[row + c]; best = c; }
    const p = Math.exp(max);
    if (best !== 0 && best !== previous) { text += alphabet[best - 1]; confidences.push(p); }
    else if (best !== 0) confidences[confidences.length - 1] = Math.max(confidences[confidences.length - 1], p);
    previous = best;
  }
  const confidence = confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : 0;
  return {visual: text, confidence};
}

// ---------------------------------------------------------------------------
// Reading order of one line (bidi.py)

const MIRROR = {'(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«', '‹': '›', '›': '‹'};
const BRACKETS = {'(': ')', '[': ']', '{': '}'};
const CLOSERS = new Set(Object.values(BRACKETS));
const mirror = (c) => MIRROR[c] ?? c;
// Python strings index code points; Persian text is all in the BMP but keep it exact.
const chars = (s) => Array.from(s);

function runs(items, test) {
  const out = [];
  let start = null;
  items.forEach((item, k) => {
    if (test(item)) { if (start === null) start = k; }
    else if (start !== null) { out.push([start, k]); start = null; }
  });
  if (start !== null) out.push([start, items.length]);
  return out;
}

const strong = (x) => (x === 'R' || x === 'EN' || x === 'AN') ? 'R' : x === 'L' ? 'L' : null;
const asStrong = (x) => (x === 'R' || x === 'EN' || x === 'AN') ? 'R' : x;

function bracketPairs(cs, types) {
  const stack = [], pairs = [];
  cs.forEach((ch, k) => {
    if (types[k] !== 'ON') return;
    if (ch in BRACKETS) {
      if (stack.length < 63) stack.push([BRACKETS[ch], k]);
    } else if (CLOSERS.has(ch)) {
      for (let depth = stack.length - 1; depth >= 0; depth--) {
        if (stack[depth][0] === ch) { pairs.push([stack[depth][1], k]); stack.length = depth; break; }
      }
    }
  });
  return pairs;
}

export function bidiLevels(text, base = 1) {
  const cs = chars(text);
  const n = cs.length;
  const types = cs.map(bidiClass);
  const real = [];
  for (let i = 0; i < n; i++) if (types[i] !== 'BN') real.push(i);
  let t = real.map((i) => types[i]);
  const sos = base % 2 ? 'R' : 'L';
  const embedding = sos;

  t.forEach((x, k) => { if (x === 'NSM') t[k] = k ? t[k - 1] : sos; }); // W1
  let last = sos;
  t.forEach((x, k) => { // W2
    if (x === 'R' || x === 'L' || x === 'AL') last = x;
    else if (x === 'EN' && last === 'AL') t[k] = 'AN';
  });
  t = t.map((x) => x === 'AL' ? 'R' : x); // W3
  for (let k = 1; k < t.length - 1; k++) { // W4
    if (t[k] === 'ES' && t[k - 1] === 'EN' && t[k + 1] === 'EN') t[k] = 'EN';
    else if (t[k] === 'CS' && t[k - 1] === t[k + 1] && (t[k - 1] === 'EN' || t[k - 1] === 'AN')) t[k] = t[k - 1];
  }
  for (const [start, end] of runs(t, (x) => x === 'ET')) { // W5
    if ((start > 0 && t[start - 1] === 'EN') || (end < t.length && t[end] === 'EN')) t.fill('EN', start, end);
  }
  t = t.map((x) => (x === 'ES' || x === 'ET' || x === 'CS') ? 'ON' : x); // W6
  last = sos;
  t.forEach((x, k) => { // W7
    if (x === 'R' || x === 'L') last = x;
    else if (x === 'EN' && last === 'L') t[k] = 'L';
  });

  // N0: a bracket pair takes the direction of the text inside it
  const rc = real.map((i) => cs[i]);
  const pairs = bracketPairs(rc, t).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [open, close] of pairs) {
    const inside = new Set(t.slice(open + 1, close).map(strong).filter(Boolean));
    if (!inside.size) continue;
    let direction;
    if (inside.has(embedding)) direction = embedding;
    else {
      direction = sos;
      for (let q = open - 1; q >= 0; q--) if (strong(t[q])) { direction = strong(t[q]); break; }
    }
    t[open] = t[close] = direction;
  }

  for (const [start, end] of runs(t, (x) => x === 'B' || x === 'S' || x === 'WS' || x === 'ON')) { // N1, N2
    const before = start > 0 ? asStrong(t[start - 1]) : sos;
    const after = end < t.length ? asStrong(t[end]) : sos;
    t.fill(before === after ? before : embedding, start, end);
  }

  const resolved = t.map((x) => base % 2 === 0 // I1, I2
    ? base + (x === 'R' ? 1 : (x === 'AN' || x === 'EN') ? 2 : 0)
    : base + ((x === 'L' || x === 'EN' || x === 'AN') ? 1 : 0));
  const levels = new Array(n).fill(base);
  real.forEach((i, k) => { levels[i] = resolved[k]; });
  for (let i = 0; i < n; i++) {
    if (types[i] === 'BN') levels[i] = i ? levels[i - 1] : (i + 1 < n ? levels[i + 1] : base);
  }
  for (let i = n - 1; i >= 0 && (types[i] === 'WS' || types[i] === 'BN'); i--) levels[i] = base; // L1
  return levels;
}

export function visualOrder(levels) {
  const order = levels.map((_, i) => i);
  const odd = levels.filter((l) => l % 2);
  if (!odd.length) return order;
  for (let level = Math.max(...levels); level >= Math.min(...odd); level--) {
    for (const [start, end] of runs(order, (i) => levels[i] >= level)) {
      const part = order.slice(start, end).reverse();
      order.splice(start, end - start, ...part);
    }
  }
  return order;
}

export function visualLabel(text, base = 1) {
  const cs = chars(text);
  const levels = bidiLevels(text, base);
  return visualOrder(levels).map((i) => levels[i] % 2 ? mirror(cs[i]) : cs[i]).join('');
}

const hasRtl = (s) => chars(s).some((c) => { const b = bidiClass(c); return b === 'R' || b === 'AL'; });

function reverseRuns(visual) {
  const rev = chars(visual).reverse().map(mirror);
  const levels = bidiLevels(rev.join(''), 1);
  const out = [];
  let i = 0;
  while (i < rev.length) {
    if (levels[i] % 2 === 0) {
      let j = i;
      while (j < rev.length && levels[j] % 2 === 0) j++;
      out.push(...rev.slice(i, j).reverse().map(mirror));
      i = j;
    } else out.push(rev[i++]);
  }
  return out.join('');
}

const openBrackets = (s) => [['(', ')'], ['[', ']'], ['{', '}']]
  .reduce((n, [o, c]) => n + s.split(o).length - s.split(c).length, 0);

function islands(visual, digitsJoin = true) {
  const v = chars(visual);
  const kind = (c) => {
    const b = bidiClass(c);
    if (b === 'L' || (digitsJoin && (b === 'EN' || b === 'AN'))) return 'ltr';
    if (b === 'R' || b === 'AL') return 'rtl';
    return (b === 'EN' || b === 'AN') ? 'digit' : 'neutral';
  };
  const kinds = v.map(kind);
  const tokens = [];
  let i = 0;
  while (i < v.length) {
    if (kinds[i] === 'ltr' || kinds[i] === 'digit') {
      const k = kinds[i];
      let j = i, last = i;
      while (j < v.length && kinds[j] !== 'rtl' && !((kinds[j] === 'ltr' || kinds[j] === 'digit') && kinds[j] !== k)) {
        if (kinds[j] === k) last = j;
        j++;
      }
      while (last + 1 < v.length && ')]}'.includes(v[last + 1]) && openBrackets(v.slice(i, last + 1).join('')) > 0) last++;
      tokens.push(v.slice(i, last + 1).join(''));
      i = last + 1;
    } else {
      tokens.push(mirror(v[i]));
      i++;
    }
  }
  return tokens.reverse().join('');
}

// Visual (left-to-right) string -> logical reading order.
export function logicalFromVisual(visual) {
  if (!hasRtl(visual)) return visual;
  const candidates = [islands(visual, true), reverseRuns(visual), islands(visual, false)];
  for (const base of [1, 0]) {
    for (const c of candidates) if (visualLabel(c, base) === visual) return c;
  }
  return candidates[0];
}

// Python's str.strip() (Unicode white space).
export const pyStrip = (s) => s.replace(/^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/gu, '');

// ---------------------------------------------------------------------------
// Line detector (text_lines.py): PP-OCRv5 mobile DBNet

export function detectorInput(gray, longSide = 960) {
  const {width: w, height: h} = gray;
  const ratio = Math.max(h, w) > longSide ? longSide / Math.max(h, w) : 1;
  const rh = Math.max(pyRound(Math.trunc(h * ratio) / 32) * 32, 32);
  const rw = Math.max(pyRound(Math.trunc(w * ratio) / 32) * 32, 32);
  let px;
  if (rh === h && rw === w) px = Float32Array.from(gray.data);
  else px = resizeLinear(gray, rw, rh).map(roundU8);
  const plane = rw * rh;
  const data = new Float32Array(3 * plane);
  // cv2 BGR channel order with ImageNet mean/std in that order (as PaddleX does); gray, so all channels equal.
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < plane; i++) data[c * plane + i] = (px[i] / 255 - MEAN[c]) / STD[c];
  }
  return {data, dims: [1, 3, rh, rw]};
}

// Probability map [h, w] -> axis-aligned line boxes [x0, y0, x1, y1] in page pixels.
// DBNet post-processing for (nearly) horizontal lines: connected text regions
// instead of contours, their bounding rectangle instead of the minimum-area one.
export function boxesFromMap(prob, mw, mh, width, height, {threshold = 0.3, boxThreshold = 0.6, unclipRatio = 1.5, minSize = 3, maxCandidates = 1000} = {}) {
  const labels = new Int32Array(mw * mh);
  const stack = new Int32Array(mw * mh);
  const sx = width / mw, sy = height / mh;
  const boxes = [];
  let next = 0;
  for (let start = 0; start < mw * mh && next < maxCandidates; start++) {
    if (labels[start] || !(prob[start] > threshold)) continue;
    next++;
    let top = 0, x0 = mw, y0 = mh, x1 = -1, y1 = -1;
    stack[top++] = start;
    labels[start] = next;
    while (top) {
      const p = stack[--top];
      const x = p % mw, y = (p - x) / mw;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= mh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= mw) continue;
          const q = yy * mw + xx;
          if (!labels[q] && prob[q] > threshold) { labels[q] = next; stack[top++] = q; }
        }
      }
    }
    // contour points run through pixel centres: the rectangle is (x1 - x0) by (y1 - y0)
    const w = x1 - x0, h = y1 - y0;
    if (Math.min(w, h) < minSize) continue;
    let sum = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) sum += prob[y * mw + x];
    if (sum / ((w + 1) * (h + 1)) < boxThreshold) continue;
    const d = (w * h) * unclipRatio / (2 * (w + h));
    if (Math.min(w, h) + 2 * d < minSize + 2) continue;
    const clip = (v, hi) => Math.max(0, Math.min(hi, v));
    // pyclipper offsets on integer coordinates: the grown corners land on whole map pixels
    boxes.push([
      clip(Math.round(Math.round(x0 - d) * sx), width), clip(Math.round(Math.round(y0 - d) * sy), height),
      clip(Math.round(Math.round(x1 + d) * sx), width), clip(Math.round(Math.round(y1 + d) * sy), height),
    ]);
  }
  return boxes;
}

// The line with a margin: 0.3 line heights left and right, 0.1 above and below (analyze.py line_crop).
export function lineCrop(gray, b) {
  const h = Math.max(4, b[3] - b[1]);
  const x0 = Math.trunc(Math.max(0, b[0] - 0.3 * h)), x1 = Math.trunc(Math.min(gray.width, b[2] + 0.3 * h));
  const y0 = Math.trunc(Math.max(0, b[1] - 0.1 * h)), y1 = Math.trunc(Math.min(gray.height, b[3] + 0.1 * h));
  return crop(gray, x0, y0, Math.max(x0 + 1, x1), Math.max(y0 + 1, y1));
}

// ---------------------------------------------------------------------------
// Page reading order (a subset of rules.py: no layout detector in the browser)

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function lineHeight(boxes) {
  if (!boxes.length) return 0;
  const long = boxes.filter((b) => b[2] - b[0] > 3 * (b[3] - b[1])).map((b) => b[3] - b[1]);
  return median(long.length ? long : boxes.map((b) => b[3] - b[1]));
}

const cy = (b) => (b[1] + b[3]) / 2;

export function rows(ids, boxes, hm) {
  const out = [];
  for (const i of [...ids].sort((a, b) => cy(boxes[a]) - cy(boxes[b]))) {
    if (out.length && Math.abs(cy(boxes[i]) - out[out.length - 1][0]) < 0.5 * hm) out[out.length - 1][1].push(i);
    else out.push([cy(boxes[i]), [i]]);
  }
  return out.map(([, m]) => m);
}

export function columns(ids, boxes, hm) {
  const groups = [];
  for (const i of [...ids].sort((a, b) => boxes[a][0] - boxes[b][0])) {
    const g = groups[groups.length - 1];
    if (g && boxes[i][0] <= g.x1 - 0.4 * hm) { g.ids.push(i); g.x1 = Math.max(g.x1, boxes[i][2]); }
    else groups.push({x1: boxes[i][2], ids: [i]});
  }
  return groups.sort((a, b) => b.x1 - a.x1).map((g) => g.ids);
}

function percentile(xs, p) {
  const s = [...xs].sort((a, b) => a - b);
  const k = (s.length - 1) * p / 100, f = Math.floor(k);
  return f + 1 < s.length ? s[f] + (s[f + 1] - s[f]) * (k - f) : s[f];
}

export function splitSpread(boxes, width, height) {
  if (width < 1.1 * height || boxes.length < 6) return null;
  const cover = new Int32Array(Math.trunc(width) + 1);
  const cys = boxes.map(cy);
  const lo = percentile(cys, 5), hi = percentile(cys, 95);
  boxes.forEach((b, k) => {
    if (b[2] - b[0] < 0.6 * width && cys[k] >= lo && cys[k] <= hi) {
      for (let x = Math.trunc(b[0]); x <= Math.trunc(b[2]) && x < cover.length; x++) cover[x]++;
    }
  });
  const allowed = Math.max(1, Math.trunc(0.04 * boxes.length));
  let bestRun = 0, gutter = null, run = 0;
  for (let x = Math.trunc(0.35 * width); x < Math.trunc(0.65 * width); x++) {
    run = cover[x] <= allowed ? run + 1 : 0;
    if (run > bestRun) { bestRun = run; gutter = x - (run >> 1); }
  }
  if (gutter === null || bestRun < 0.01 * width) return null;
  const mid = (b) => (b[0] + b[2]) / 2;
  return [boxes.map((_, i) => i).filter((i) => mid(boxes[i]) >= gutter), boxes.map((_, i) => i).filter((i) => mid(boxes[i]) < gutter)];
}

const FOLD = {'ي': 'ی', 'ى': 'ی', 'ك': 'ک', 'ة': 'ه', 'ۀ': 'ه', 'أ': 'ا', 'إ': 'ا', 'آ': 'ا'};
const PERSIAN_LETTER = /[ء-يپچژکگیۀ]/g;
function ending(text, n) {
  const letters = (chars(text || '').map((c) => FOLD[c] ?? c).join('').match(PERSIAN_LETTER) || []).join('');
  return letters.length >= n ? letters.slice(-n) : null;
}

export function isVerse(pairs, texts) {
  const both = pairs.map(([a, b]) => [ending(texts[a], 1), ending(texts[b], 1)]).filter(([x, y]) => x && y);
  if (both.length < 3) return null;
  if (both.filter(([x, y]) => x === y).length >= 0.5 * both.length) return true;
  const ends = pairs.map(([, b]) => ending(texts[b], 2)).filter(Boolean);
  if (ends.length < 4) return false;
  const counts = {};
  for (const e of ends) counts[e] = (counts[e] || 0) + 1;
  return Math.max(...Object.values(counts)) >= 0.6 * ends.length;
}

function coupletRows(ids, boxes, hm) {
  const candidates = [];
  for (const row of rows(ids, boxes, hm)) {
    if (row.length !== 2) continue;
    const [a, b] = [...row].sort((p, q) => boxes[q][2] - boxes[p][2]);
    if (boxes[a][0] - boxes[b][2] > 0.8 * hm) candidates.push([a, b, (boxes[a][0] + boxes[b][2]) / 2]);
  }
  if (candidates.length < 2) return [];
  const mid = median(candidates.map((c) => c[2]));
  const span = Math.max(...candidates.map(([a]) => boxes[a][2])) - Math.min(...candidates.map(([, b]) => boxes[b][0]));
  return candidates.filter(([, , g]) => Math.abs(g - mid) < 0.08 * span).map(([a, b]) => [a, b]);
}

const DIGITS_ONLY = /^[\s\-–—()[\]۰-۹٠-٩0-9.:/]+$/;

// Lines -> page text: spreads right page first, page numbers left out,
// couplet halves on one line (right half, tab, left half), columns right to left.
export function pageText(boxes, texts, width, height) {
  if (!boxes.length) return '';
  const hm = lineHeight(boxes);
  const out = [];
  for (const ids of splitSpread(boxes, width, height) || [boxes.map((_, i) => i)]) {
    if (!ids.length) continue;
    const top = Math.min(...ids.map((i) => boxes[i][1])), bottom = Math.max(...ids.map((i) => boxes[i][3]));
    const span = Math.max(1, bottom - top);
    const pageNumber = (i) => {
      const t = pyStrip(texts[i] || '');
      const atEdge = boxes[i][1] - top < 0.06 * span || bottom - boxes[i][3] < 0.06 * span;
      return atEdge && ((t && DIGITS_ONLY.test(t) && t.length <= 6) || (!t && boxes[i][2] - boxes[i][0] < 2.5 * hm));
    };
    let rest = ids.filter((i) => !pageNumber(i) && pyStrip(texts[i] || ''));
    let pairs = coupletRows(rest, boxes, hm);
    if (isVerse(pairs, texts) === false) pairs = [];
    const leftOf = new Map(pairs);
    const lefts = new Set(pairs.map(([, b]) => b));
    rest = rest.filter((i) => !lefts.has(i));
    for (const col of columns(rest, boxes, hm)) {
      for (const i of [...col].sort((a, b) => boxes[a][1] - boxes[b][1])) {
        out.push(leftOf.has(i) ? `${texts[i]}\t${texts[leftOf.get(i)]}` : texts[i]);
      }
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// ONNX model metadata (the reader keeps its alphabet there). onnxruntime-web
// does not expose custom metadata, so read ModelProto.metadata_props (field 14)
// straight from the protobuf bytes.

export function onnxMetadata(bytes) {
  const decoder = new TextDecoder();
  let pos = 0;
  const varint = () => {
    let result = 0, shift = 0, b;
    do { b = bytes[pos++]; result += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
    return result;
  };
  const skip = (wire) => {
    if (wire === 0) varint();
    else if (wire === 1) pos += 8;
    else if (wire === 2) { const n = varint(); pos += n; }
    else if (wire === 5) pos += 4;
    else throw new Error('Unsupported protobuf wire type ' + wire);
  };
  const meta = {};
  while (pos < bytes.length) {
    const tag = varint(), field = Math.floor(tag / 8), wire = tag & 7;
    if (field === 14 && wire === 2) {
      const end = varint() + pos;
      let key = '', value = '';
      while (pos < end) {
        const t = varint(), f = Math.floor(t / 8), w = t & 7;
        if ((f === 1 || f === 2) && w === 2) {
          const n = varint();
          const s = decoder.decode(bytes.subarray(pos, pos + n));
          pos += n;
          if (f === 1) key = s; else value = s;
        } else skip(w);
      }
      meta[key] = value;
    } else skip(wire);
  }
  return meta;
}
