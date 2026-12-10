// Rich document (richdoc.js) -> PDF, entirely in the browser.
//
// The text is real, selectable vector text in the chosen embedded font: no
// bitmaps, no html2canvas. pdf-lib writes the file; fontkit (through pdf-lib)
// shapes the Persian letters. pdf-lib's own drawText ignores the shaper's glyph
// positions (so diacritics land in the wrong place and a ZWNJ turns into a full
// space), and fontkit does no bidi (numbers and English inside Persian come out
// backwards). So this module does its own bidi, line breaking and justification,
// and writes every run as a TJ operator with the shaper's exact advances.
//
// The libraries are passed in ({PDFLib, fontkit}) so the same code runs in the
// browser (lazy vendor modules) and in the Node tests.
import {bidiClass} from './bidi-classes.js';
import {LINE_HEIGHTS, MARGINS, faDigits, pageSize, runStyle} from './richdoc.js';

const ZWNJ = 0x200C, ZWJ = 0x200D;
const MIRROR = {'(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«', '‹': '›', '›': '‹'};

// --- bidi ----------------------------------------------------------------
// A compact version of the Unicode bidi algorithm (UAX #9) without explicit
// embeddings: weak types (W1-W7), neutrals (N1-N2) and implicit levels (I1-I2).
// Returns one embedding level per UTF-16 code unit of `text`.
export function bidiLevels(text, rtl) {
  const base = rtl ? 1 : 0;
  const sos = rtl ? 'R' : 'L';
  const chars = Array.from(text);
  let t = chars.map((ch) => {
    const c = bidiClass(ch);
    if (c === 'AL') return 'AL';
    if (c === 'B' || c === 'S' || c === 'WS' || c === 'ON' || c === 'LRI' || c === 'RLI' || c === 'FSI' || c === 'PDI') return 'N';
    if (c === 'LRE' || c === 'RLE' || c === 'LRO' || c === 'RLO' || c === 'PDF') return 'BN';
    return c;
  });
  // W1: NSM (and ignorable BN) take the type of the previous character.
  for (let i = 0; i < t.length; i++) if (t[i] === 'NSM' || t[i] === 'BN') t[i] = i ? t[i - 1] : sos;
  // W2: EN after Arabic letters is AN; W3: AL -> R.
  let strong = sos;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'R' || t[i] === 'L' || t[i] === 'AL') strong = t[i];
    else if (t[i] === 'EN' && strong === 'AL') t[i] = 'AN';
  }
  t = t.map((x) => (x === 'AL' ? 'R' : x));
  // W4: a single separator between two numbers of the same kind joins them.
  for (let i = 1; i < t.length - 1; i++) {
    if (t[i] === 'ES' && t[i - 1] === 'EN' && t[i + 1] === 'EN') t[i] = 'EN';
    else if (t[i] === 'CS' && (t[i - 1] === 'EN' || t[i - 1] === 'AN') && t[i + 1] === t[i - 1]) t[i] = t[i - 1];
  }
  // W5: terminators (%, $, ...) next to European numbers become numbers.
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== 'ET') continue;
    let j = i; while (j < t.length && t[j] === 'ET') j++;
    if ((i > 0 && t[i - 1] === 'EN') || (j < t.length && t[j] === 'EN')) for (let k = i; k < j; k++) t[k] = 'EN';
    i = j - 1;
  }
  // W6: remaining separators and terminators are neutral.
  t = t.map((x) => (x === 'ES' || x === 'ET' || x === 'CS' ? 'N' : x));
  // W7: European numbers after a Latin letter are Latin.
  strong = sos;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === 'R' || t[i] === 'L') strong = t[i];
    else if (t[i] === 'EN' && strong === 'L') t[i] = 'L';
  }
  // N1/N2: neutrals between two strong types of the same direction take it,
  // others take the paragraph direction (numbers count as R).
  const dirOf = (x) => (x === 'L' ? 'L' : x === 'R' || x === 'EN' || x === 'AN' ? 'R' : null);
  for (let i = 0; i < t.length; i++) {
    if (t[i] !== 'N') continue;
    let j = i; while (j < t.length && t[j] === 'N') j++;
    const before = i > 0 ? dirOf(t[i - 1]) : sos;
    const after = j < t.length ? dirOf(t[j]) : sos;
    const d = before === after ? before : sos;
    for (let k = i; k < j; k++) t[k] = d;
    i = j - 1;
  }
  // I1/I2: implicit levels.
  const levels = [];
  chars.forEach((ch, i) => {
    let lv = base;
    if (base === 0) lv = t[i] === 'R' ? 1 : t[i] === 'AN' || t[i] === 'EN' ? 2 : 0;
    else lv = t[i] === 'L' || t[i] === 'EN' || t[i] === 'AN' ? 2 : 1;
    for (let k = 0; k < ch.length; k++) levels.push(lv);
  });
  return levels;
}

// Rule L2: visual order of items that each carry a level.
export function reorder(items, levelOf) {
  const out = items.slice();
  if (!out.length) return out;
  const levels = out.map(levelOf);
  const max = Math.max(...levels);
  const minOdd = Math.min(...levels.filter((l) => l % 2), Infinity);
  for (let lv = max; lv >= minOdd && lv > 0; lv--) {
    for (let i = 0; i < out.length; i++) {
      if (levels[i] < lv) continue;
      let j = i; while (j < out.length && levels[j] >= lv) j++;
      const a = out.slice(i, j).reverse(), b = levels.slice(i, j).reverse();
      out.splice(i, j - i, ...a); levels.splice(i, j - i, ...b);
      i = j;
    }
  }
  return out;
}

// --- fonts ---------------------------------------------------------------

class FontSet {
  constructor(pdf, fontBytes) { this.pdf = pdf; this.fontBytes = fontBytes; this.map = new Map(); }
  async get(id, bold) {
    const key = `${id}:${bold ? 700 : 400}`;
    if (!this.map.has(key)) {
      this.map.set(key, (async () => {
        const bytes = await this.fontBytes(id, bold ? 700 : 400);
        return this.pdf.embedFont(bytes, {subset: true});
      })());
    }
    return this.map.get(key);
  }
}

// Adds a glyph to the font subset (same steps as pdf-lib's own encodeText) and
// returns its 4-digit hex code in the subset.
function glyphCode(pdfFont, glyph) {
  const e = pdfFont.embedder;
  const sid = e.subset.includeGlyph(glyph);
  e.glyphs[sid - 1] = glyph;
  e.glyphIdMap.set(glyph.id, sid);
  e.glyphCache.invalidate();
  return sid.toString(16).padStart(4, '0');
}

function shape(pdfFont, text, rtl, isSpace) {
  const fk = pdfFont.embedder.font;
  let src = text;
  if (rtl) src = Array.from(text, (c) => MIRROR[c] || c).join('');
  const script = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(src) ? 'arab' : undefined;
  const run = fk.layout(src, [], script, null, rtl ? 'rtl' : 'ltr');
  const zw = fk.glyphForCodePoint(ZWNJ);
  const glyphs = [];
  run.glyphs.forEach((g, i) => {
    const p = run.positions[i];
    let glyph = g;
    const cps = g.codePoints || [];
    // fontkit swaps ZWNJ/ZWJ for a zero-advance space; use the font's own
    // zero-width glyph instead (so copy-paste gives back a real ZWNJ), or drop it.
    if (!isSpace && (cps.includes(ZWNJ) || cps.includes(ZWJ) || (cps.length === 1 && cps[0] === 32 && p.xAdvance === 0))) {
      if (zw && zw.id) glyph = zw; else return;
    }
    glyphs.push({glyph, xAdvance: p.xAdvance, xOffset: p.xOffset, yOffset: p.yOffset});
  });
  const width = glyphs.reduce((s, g) => s + g.xAdvance, 0);
  return {glyphs, width, upm: fk.unitsPerEm};
}

// --- layout --------------------------------------------------------------

const hexColor = (PDFLib, hex, fallback = [0, 0, 0]) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return PDFLib.rgb(...fallback);
  const n = parseInt(m[1], 16);
  return PDFLib.rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255);
};

// Splits a block into pieces: maximal stretches with one style and one bidi
// level that are either all spaces or contain no space.
async function blockPieces(block, settings, fonts, extraRuns = null) {
  const runs = extraRuns || block.runs || [];
  let text = '';
  const styleAt = [];
  for (const run of runs) {
    const st = runStyle(block, run, settings);
    for (let i = 0; i < run.text.length; i++) styleAt.push(st);
    text += run.text;
  }
  text = text.replace(/[\t\n\r]/g, ' ');
  const levels = bidiLevels(text, block.dir !== 'ltr');
  const pieces = [];
  let i = 0;
  while (i < text.length) {
    const sp = text[i] === ' ';
    let j = i + 1;
    while (j < text.length && (text[j] === ' ') === sp && styleAt[j] === styleAt[i] && levels[j] === levels[i]) j++;
    // keep surrogate pairs together
    if (j < text.length && /[\uDC00-\uDFFF]/.test(text[j])) j++;
    pieces.push({text: text.slice(i, j), style: styleAt[i], level: levels[i], space: sp});
    i = j;
  }
  for (const p of pieces) {
    p.font = await fonts.get(p.style.font, p.style.bold);
    const s = shape(p.font, p.text, p.level % 2 === 1, p.space);
    p.glyphs = s.glyphs;
    p.width = (s.width / s.upm) * p.style.size;
    p.upm = s.upm;
  }
  return pieces;
}

// Greedy line breaking at spaces. A word is the run of non-space pieces between spaces.
function breakLines(pieces, maxWidth) {
  const lines = [];
  let line = [], width = 0;
  let k = 0;
  while (k < pieces.length) {
    // collect one word (non-space pieces) plus the following spaces
    const word = [];
    let ww = 0;
    while (k < pieces.length && !pieces[k].space) { word.push(pieces[k]); ww += pieces[k].width; k++; }
    const spaces = [];
    while (k < pieces.length && pieces[k].space) { spaces.push(pieces[k]); k++; }
    if (line.length && width + ww > maxWidth) {
      lines.push(line); line = []; width = 0;
    }
    line.push(...word); width += ww;
    for (const s of spaces) { line.push(s); width += s.width; }
  }
  if (line.length) lines.push(line);
  // trailing spaces don't count (rule L1)
  return lines.map((l) => { while (l.length > 1 && l[l.length - 1].space) l.pop(); return l; });
}

export async function toPdf(ast, {PDFLib, fontkit, fontBytes}) {
  const {PDFDocument, PDFOperator, PDFOperatorNames: Op, PDFHexString, PDFNumber, PDFArray} = PDFLib;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(ast.title || 'Farsi OCR');
  pdf.setCreator('Farsi OCR');
  pdf.setProducer('Farsi OCR (pdf-lib)');
  pdf.setLanguage('fa-IR');
  const settings = ast.settings;
  const fonts = new FontSet(pdf, fontBytes);
  const [pw, ph] = pageSize(settings);
  const margin = MARGINS[settings.margins] ?? MARGINS.normal;
  const footer = settings.pageNumbers ? settings.size * 1.6 : 0;
  const bottom = margin + footer;
  const lh = LINE_HEIGHTS[settings.lineSpacing] || LINE_HEIGHTS.normal;
  const pages = [];
  let page = null, y = 0, fresh = true;
  const fontKeys = new Map(); // page -> Map(font -> key)

  const newPage = () => {
    page = pdf.addPage([pw, ph]);
    pages.push(page);
    fontKeys.set(page, new Map());
    y = ph - margin;
    fresh = true;
  };
  const keyFor = (font) => {
    const keys = fontKeys.get(page);
    if (!keys.has(font)) keys.set(font, page.node.newFontDictionary(font.name, font.ref));
    return keys.get(font);
  };

  const drawPiece = (p, x, base) => {
    const st = p.style;
    const ops = [];
    if (st.highlight) {
      ops.push(PDFLib.pushGraphicsState(), PDFLib.setFillingColor(hexColor(PDFLib, st.highlight, [1, 1, 0])),
        PDFLib.rectangle(x, base - st.size * 0.32, p.width, st.size * 1.3), PDFLib.fill(), PDFLib.popGraphicsState());
    }
    if (!p.space && p.glyphs.length) {
      const k = 1000 / p.upm;
      // split into TJ segments whenever the vertical offset (text rise) changes
      const segs = [];
      let cur = null;
      for (const g of p.glyphs) {
        if (!cur || cur.rise !== g.yOffset) { cur = {rise: g.yOffset, items: []}; segs.push(cur); }
        if (g.xOffset) cur.items.push(PDFNumber.of(-g.xOffset * k));
        cur.items.push(PDFHexString.of(glyphCode(p.font, g.glyph)));
        const adj = (g.glyph.advanceWidth - g.xAdvance + g.xOffset) * k;
        if (Math.abs(adj) > 0.01) cur.items.push(PDFNumber.of(adj));
      }
      ops.push(PDFLib.pushGraphicsState(), PDFLib.beginText(), PDFLib.setFillingColor(hexColor(PDFLib, st.color)),
        PDFLib.setFontAndSize(keyFor(p.font), st.size),
        PDFLib.setTextMatrix(1, 0, st.italic ? 0.21 : 0, 1, x, base));
      for (const s of segs) {
        ops.push(PDFLib.setTextRise((s.rise / p.upm) * st.size));
        const a = PDFArray.withContext(pdf.context);
        s.items.forEach((it) => a.push(it));
        ops.push(PDFOperator.of(Op.ShowTextAdjusted, [a]));
      }
      ops.push(PDFLib.endText(), PDFLib.popGraphicsState());
    }
    if (st.underline) {
      ops.push(PDFLib.pushGraphicsState(), PDFLib.setStrokingColor(hexColor(PDFLib, st.color)),
        PDFLib.setLineWidth(Math.max(0.5, st.size * 0.055)),
        PDFLib.moveTo(x, base - st.size * 0.16), PDFLib.lineTo(x + p.width, base - st.size * 0.16),
        PDFLib.stroke(), PDFLib.popGraphicsState());
    }
    page.pushOperators(...ops);
  };

  newPage();
  const counters = [];
  let prevList = null;
  for (let bi = 0; bi < ast.blocks.length; bi++) {
    const block = ast.blocks[bi];
    if (block.type === 'pagebreak') {
      if (!fresh || bi === 0) newPage();
      prevList = null;
      continue;
    }
    const rtl = block.dir !== 'ltr';
    const isList = block.type === 'li';
    if (!isList) prevList = null;
    const pieces = await blockPieces(block, settings, fonts);
    const size = Math.max(settings.size, ...pieces.map((p) => p.style.size));
    const heading = /^h\d$/.test(block.type);
    const indent = isList ? settings.size * 1.8 : 0;
    const left = margin + (rtl ? 0 : indent);
    const width = pw - 2 * margin - indent;
    const lines = pieces.length ? breakLines(pieces, width) : [[]];
    if (heading && !fresh) y -= size * 0.5;

    let marker = null;
    if (isList) {
      const kind = block.list || 'ul';
      if (prevList !== kind) counters.length = 0;
      prevList = kind;
      counters[0] = (counters[0] || 0) + 1;
      const label = kind === 'ol' ? (rtl ? `${faDigits(counters[0])}.` : `${counters[0]}.`) : '•';
      const first = block.runs?.[0] || {text: ''};
      marker = await blockPieces({...block, type: 'p'}, settings, fonts, [{...first, text: label, underline: false, highlight: null}]);
    }

    lines.forEach((line, li) => {
      const lineSize = Math.max(...line.map((p) => p.style.size), size * (line.length ? 0 : 1), settings.size);
      const height = lineSize * lh;
      if (y - height < bottom && !fresh) newPage();
      const base = y - (height - lineSize) / 2 - lineSize * 0.8;
      fresh = false;
      const visual = reorder(line, (p) => p.level);
      const natural = line.reduce((s, p) => s + p.width, 0);
      let extra = 0, x = left;
      const last = li === lines.length - 1;
      const spaces = visual.filter((p) => p.space);
      const align = block.align || (rtl ? 'right' : 'left');
      if (align === 'justify' && !last && spaces.length) extra = Math.max(0, width - natural) / spaces.length;
      else if (align === 'center') x = left + (width - natural) / 2;
      else if (align === 'right' || (align === 'justify' && rtl)) x = left + width - natural;
      if (align === 'justify' && !last && spaces.length) x = left;
      for (const p of visual) {
        if (p.space && extra) p.width += extra;
        drawPiece(p, x, base);
        x += p.width;
      }
      if (marker && li === 0) {
        const mw = marker.reduce((s, p) => s + p.width, 0);
        let mx = rtl ? pw - margin - indent + settings.size * 0.5 : margin + indent - settings.size * 0.5 - mw;
        for (const p of reorder(marker, (q) => q.level)) { drawPiece(p, mx, base); mx += p.width; }
      }
      y -= height;
    });
    y -= heading ? size * 0.35 : settings.size * 0.45;
  }

  if (settings.pageNumbers) {
    for (let i = 0; i < pages.length; i++) {
      page = pages[i];
      const pieces = await blockPieces({type: 'p', dir: 'rtl', runs: [{text: faDigits(i + 1)}]},
        {...settings, size: Math.max(9, settings.size - 2)}, fonts);
      const w = pieces.reduce((s, p) => s + p.width, 0);
      let x = (pw - w) / 2;
      for (const p of pieces) { p.style = {...p.style, color: '#555555'}; drawPiece(p, x, margin * 0.55); x += p.width; }
    }
  }
  return pdf.save();
}
