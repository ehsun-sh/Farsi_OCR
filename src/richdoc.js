// The rich document model shared by the editor (editor.js) and the Word, PDF
// and EPUB exporters (exporters.js, export-pdf.js). One model, three outputs,
// so a document formatted once looks the same in every format.
//
//   {
//     title,
//     settings: {font, size (pt), lineSpacing: 'compact'|'normal'|'open',
//                paper: 'A4'|'A5'|'Letter', orientation: 'portrait'|'landscape',
//                margins: 'narrow'|'normal'|'wide', pageNumbers: bool},
//     blocks: [
//       {type: 'p'|'h1'|'h2'|'h3'|'li', list?: 'ul'|'ol', align: 'right'|'center'|'left'|'justify',
//        dir: 'rtl'|'ltr', runs: [{text, font?, size?, bold?, italic?, underline?, color?, highlight?}]},
//       {type: 'pagebreak'},
//     ],
//   }
//
// A run without font/size uses the document's settings; headings are bold and larger.
import {bidiClass} from './bidi-classes.js';
import {DEFAULT_FONT} from './fonts.js';

export const PAPERS = {A4: [595.28, 841.89], A5: [419.53, 595.28], Letter: [612, 792]};
export const MARGINS = {narrow: 36, normal: 64, wide: 96};           // points
export const LINE_HEIGHTS = {compact: 1.45, normal: 1.85, open: 2.3}; // × font size
export const HEADING_SCALE = {h1: 1.75, h2: 1.4, h3: 1.18};
export const SIZES = [10, 11, 12, 14, 16, 18, 22, 28];

export const defaultSettings = () => ({
  font: DEFAULT_FONT, size: 12, lineSpacing: 'normal',
  paper: 'A4', orientation: 'portrait', margins: 'normal', pageNumbers: true,
});

export function pageSize(settings) {
  const [w, h] = PAPERS[settings.paper] || PAPERS.A4;
  return settings.orientation === 'landscape' ? [h, w] : [w, h];
}

// Direction of a piece of text from its first strong character (default: rtl).
export function textDir(text) {
  for (const ch of text) {
    const c = bidiClass(ch);
    if (c === 'R' || c === 'AL') return 'rtl';
    if (c === 'L') return 'ltr';
  }
  return 'rtl';
}

export const faDigits = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

// The effective look of a run inside a block.
export function runStyle(block, run, settings) {
  const heading = HEADING_SCALE[block.type];
  return {
    font: run.font || settings.font,
    size: run.size || (heading ? Math.round(settings.size * heading) : settings.size),
    bold: run.bold ?? !!heading,
    italic: !!run.italic,
    underline: !!run.underline,
    color: run.color || null,
    highlight: run.highlight || null,
  };
}

// **bold** and *italic* inside Markdown lines from the OCR.
function markdownRuns(text) {
  const runs = [];
  const re = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) runs.push({text: text.slice(last, m.index)});
    const bold = m[0].startsWith('**');
    runs.push({text: bold ? m[0].slice(2, -2) : m[0].slice(1, -1), ...(bold ? {bold: true} : {italic: true})});
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({text: text.slice(last)});
  return runs;
}

const para = (type, text, extra = {}) => {
  const dir = textDir(text);
  return {type, align: dir === 'rtl' ? 'right' : 'left', dir, runs: [{text}], ...extra};
};

// OCR results (see exporters.js) -> rich document with standard formatting.
// Every OCR page after the first starts on a new page.
export function fromDocs(docs, settings = defaultSettings(), title = '') {
  const blocks = [];
  const multi = docs.length > 1;
  docs.forEach((doc, d) => {
    if (d > 0) blocks.push({type: 'pagebreak'});
    if (multi) blocks.push({...para('h1', doc.name), align: 'center'});
    doc.pages.forEach((page, i) => {
      if (i > 0) blocks.push({type: 'pagebreak'});
      for (const raw of page.text.split('\n')) {
        const line = raw.replace(/\s+$/, '');
        if (!line.trim()) continue;
        if (doc.mode === 'markdown') {
          if (/^\s*\|?\s*:?-{3,}/.test(line)) continue; // table separator rows
          const h = /^(#{1,6})\s+(.*)$/.exec(line);
          if (h) { const b = para(`h${Math.min(h[1].length, 3)}`, h[2]); b.runs = markdownRuns(h[2]); blocks.push(b); continue; }
          const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
          if (li) { const b = para('li', li[2], {list: /\d/.test(li[1]) ? 'ol' : 'ul'}); b.runs = markdownRuns(li[2]); blocks.push(b); continue; }
          const b = para('p', line); b.runs = markdownRuns(line); blocks.push(b); continue;
        }
        blocks.push(para('p', line));
      }
    });
  });
  return {title: title || (docs.length === 1 ? docs[0].name.replace(/\.[^.]+$/, '') : 'Farsi OCR'), settings: {...settings}, blocks};
}

// Plain text of a rich document (used to notice when the OCR text changed under a formatted copy).
export function plainText(docs) {
  return docs.map((d) => d.pages.map((p) => p.text.trim()).join('\n\f\n')).join('\n\f\f\n');
}
