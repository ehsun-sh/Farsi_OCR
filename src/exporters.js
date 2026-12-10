import {FONT_BY_ID, DEFAULT_FONT} from './fonts.js';
import {HEADING_SCALE, LINE_HEIGHTS, MARGINS, PAPERS, pageSize, runStyle} from './richdoc.js';
import {zipStore} from './zip.js';
export {toPdf} from './export-pdf.js';

// Turns OCR results into .txt, .md and .docx files.
//
// A result looks like:
//   [{name: 'scan.pdf', mode: 'text' | 'markdown', pages: [{number: 1, text: '...'}]}]

const RTL_CHARS = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const isRTL = (s) => RTL_CHARS.test(s);
const faDigits = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

function pageLabel(doc, page) {
  return doc.pages.length > 1 || doc.isPdf ? `صفحهٔ ${faDigits(page.number)}` : null;
}

export function baseName(docs) {
  if (docs.length === 1) return docs[0].name.replace(/\.[^.]+$/, '') + '-ocr';
  return 'farsi-ocr';
}

export function toText(docs) {
  const multi = docs.length > 1;
  const parts = [];
  for (const doc of docs) {
    const out = [];
    if (multi) out.push(`===== ${doc.name} =====`);
    for (const page of doc.pages) {
      const label = pageLabel(doc, page);
      if (label) out.push(`--- ${label} ---`);
      out.push(page.text.trim());
      out.push('');
    }
    parts.push(out.join('\n').trim());
  }
  return parts.join('\n\n') + '\n';
}

export function toMarkdown(docs) {
  const multi = docs.length > 1;
  const parts = [];
  for (const doc of docs) {
    const out = [];
    if (multi) out.push(`# ${doc.name}`, '');
    for (const page of doc.pages) {
      const label = pageLabel(doc, page);
      if (label) out.push(`${multi ? '##' : '#'} ${label}`, '');
      const text = page.text.trim();
      if (doc.mode === 'markdown') out.push(text);
      // Plain OCR text: keep every line break as a Markdown hard break.
      else out.push(text.split('\n').map((l) => l.trimEnd()).join('  \n').replace(/  \n(\s*  \n)+/g, '\n\n'));
      out.push('');
    }
    parts.push(out.join('\n').trim());
  }
  return parts.join('\n\n') + '\n';
}

// --- Rich exports (Word, PDF, EPUB) ---------------------------------------
// All three are built from the same rich document (richdoc.js), so the
// formatting chosen in the editor (or the standard look) is the same in each.
// Libraries are passed in so the Node tests can use the same code.

const family = (id) => (FONT_BY_ID[id] || FONT_BY_ID[DEFAULT_FONT]).family;
const hex6 = (c) => (/^#?([0-9a-f]{6})$/i.exec(c || '') || [])[1]?.toUpperCase();
const TWIP = 20; // twentieths of a point

export async function toDocx(ast, docx = globalThis.docx) {
  if (!docx) throw new Error('docx library not loaded');
  const s = ast.settings;
  const lh = LINE_HEIGHTS[s.lineSpacing] || LINE_HEIGHTS.normal;
  const A = docx.AlignmentType;
  const align = {right: A.RIGHT, left: A.LEFT, center: A.CENTER, justify: A.JUSTIFIED};
  const font = (id) => { const f = family(id); return {ascii: f, hAnsi: f, cs: f, eastAsia: f}; };
  const children = [];
  let breakNext = false;
  for (const block of ast.blocks) {
    if (block.type === 'pagebreak') { breakNext = true; continue; }
    const rtl = block.dir !== 'ltr';
    const runs = (block.runs || []).map((run) => {
      const st = runStyle(block, run, s);
      const color = hex6(st.color), hl = hex6(st.highlight);
      return new docx.TextRun({
        text: run.text, font: font(st.font), size: st.size * 2, sizeComplexScript: st.size * 2,
        bold: st.bold, boldComplexScript: st.bold, italics: st.italic, italicsComplexScript: st.italic,
        ...(st.underline ? {underline: {type: docx.UnderlineType.SINGLE}} : {}),
        ...(color ? {color} : {}),
        ...(hl ? {shading: {type: docx.ShadingType.CLEAR, fill: hl, color: 'auto'}} : {}),
        rightToLeft: rtl,
      });
    });
    const heading = HEADING_SCALE[block.type];
    const p = {
      children: runs, bidirectional: rtl,
      alignment: align[block.align] ?? (rtl ? A.RIGHT : A.LEFT),
      spacing: {line: Math.round(240 * lh / 1.2), lineRule: docx.LineRuleType.AUTO,
        before: heading ? Math.round(s.size * 0.5 * TWIP) : 0, after: Math.round(s.size * (heading ? 0.35 : 0.45) * TWIP)},
      pageBreakBefore: breakNext,
    };
    if (heading) p.heading = {h1: docx.HeadingLevel.HEADING_1, h2: docx.HeadingLevel.HEADING_2, h3: docx.HeadingLevel.HEADING_3}[block.type];
    if (block.type === 'li') {
      if (block.list === 'ol') p.numbering = {reference: rtl ? 'fa-numbers' : 'en-numbers', level: 0};
      else p.bullet = {level: 0};
    }
    children.push(new docx.Paragraph(p));
    breakNext = false;
  }
  if (breakNext) children.push(new docx.Paragraph({pageBreakBefore: true, children: []}));
  const [w, h] = pageSize(s);
  const margin = Math.round((MARGINS[s.margins] ?? MARGINS.normal) * TWIP);
  const footers = s.pageNumbers ? {default: new docx.Footer({children: [new docx.Paragraph({
    alignment: A.CENTER, bidirectional: true,
    children: [new docx.TextRun({children: [docx.PageNumber.CURRENT], font: font(s.font), size: (s.size - 2) * 2, sizeComplexScript: (s.size - 2) * 2, rightToLeft: true})],
  })]})} : undefined;
  const numLevel = (format, text) => ({levels: [{level: 0, format, text, alignment: A.START,
    style: {paragraph: {indent: {start: 720, hanging: 360}}}}]});
  const document = new docx.Document({
    creator: 'Farsi OCR', title: ast.title || 'Farsi OCR',
    description: 'Text recognised and formatted with Farsi OCR',
    styles: {
      default: {
        document: {run: {font: font(s.font), size: s.size * 2, sizeComplexScript: s.size * 2, rightToLeft: true}},
        ...Object.fromEntries(Object.entries(HEADING_SCALE).map(([tag, k], i) => [`heading${i + 1}`, {
          run: {font: font(s.font), size: Math.round(s.size * k) * 2, sizeComplexScript: Math.round(s.size * k) * 2,
            bold: true, boldComplexScript: true, color: '000000'},
        }])),
      },
    },
    numbering: {config: [
      {reference: 'fa-numbers', ...numLevel(docx.LevelFormat.HINDI_NUMBERS ?? docx.LevelFormat.DECIMAL, '%1.')},
      {reference: 'en-numbers', ...numLevel(docx.LevelFormat.DECIMAL, '%1.')},
    ]},
    sections: [{
      properties: {page: {
        size: {width: Math.round(w * TWIP), height: Math.round(h * TWIP),
          orientation: s.orientation === 'landscape' ? docx.PageOrientation.LANDSCAPE : docx.PageOrientation.PORTRAIT},
        margin: {top: margin, bottom: margin, left: margin, right: margin, footer: Math.round(margin / 2)},
        ...(s.pageNumbers ? {pageNumbers: {start: 1, formatType: docx.NumberFormat.HINDI_NUMBERS ?? docx.NumberFormat.DECIMAL}} : {}),
      }},
      ...(footers ? {footers} : {}),
      children,
    }],
  });
  return typeof Blob !== 'undefined' && docx.Packer.toBlob ? docx.Packer.toBlob(document) : docx.Packer.toBuffer(document);
}

// --- EPUB 3 ---------------------------------------------------------------

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function blockXhtml(block, s) {
  const runs = (block.runs || []).map((run) => {
    const st = runStyle(block, run, s);
    const css = [];
    if (run.font) css.push(`font-family:'${family(run.font)}'`);
    if (run.size) css.push(`font-size:${run.size}pt`);
    if (run.bold !== undefined && !!run.bold !== !!HEADING_SCALE[block.type]) css.push(`font-weight:${run.bold ? 700 : 400}`);
    if (st.italic) css.push('font-style:italic');
    if (st.underline) css.push('text-decoration:underline');
    if (st.color) css.push(`color:${st.color}`);
    if (st.highlight) css.push(`background-color:${st.highlight}`);
    return css.length ? `<span style="${css.join(';')}">${esc(run.text)}</span>` : esc(run.text);
  }).join('');
  const tag = block.type === 'li' ? 'li' : block.type;
  const dir = block.dir === 'ltr' ? 'ltr' : 'rtl';
  const def = dir === 'rtl' ? 'right' : 'left';
  const style = block.align && block.align !== def ? ` style="text-align:${block.align}"` : '';
  return `<${tag} dir="${dir}"${style}>${runs || '<br/>'}</${tag}>`;
}

// Chapters end at page breaks; each chapter is its own XHTML file (so readers
// start it on a new page) and consecutive list items share one <ul>/<ol>.
function chapters(ast) {
  const out = [[]];
  for (const b of ast.blocks) {
    if (b.type === 'pagebreak') { if (out[out.length - 1].length) out.push([]); continue; }
    out[out.length - 1].push(b);
  }
  return out.filter((c) => c.length).length ? out.filter((c) => c.length) : [[{type: 'p', runs: [{text: ''}]}]];
}

const plain = (b) => (b.runs || []).map((r) => r.text).join('');

export async function toEpub(ast, {fontBytes}) {
  const s = ast.settings;
  const title = ast.title || 'Farsi OCR';
  const used = new Set([s.font]);
  for (const b of ast.blocks) for (const r of b.runs || []) if (r.font) used.add(r.font);
  const fonts = [];
  for (const id of used) {
    if (!FONT_BY_ID[id]) continue;
    for (const weight of [400, 700]) fonts.push({id, weight, name: `fonts/${id}-${weight}.ttf`, data: await fontBytes(id, weight)});
  }
  const lh = LINE_HEIGHTS[s.lineSpacing] || LINE_HEIGHTS.normal;
  const css = [
    ...fonts.map((f) => `@font-face{font-family:'${family(f.id)}';font-weight:${f.weight};font-style:normal;src:url(${f.name}) format('truetype')}`),
    `html,body{direction:rtl}`,
    `body{font-family:'${family(s.font)}',serif;font-size:${s.size}pt;line-height:${lh};margin:0 4%;text-align:right}`,
    `p,li{margin:0 0 .45em}`, `p[dir=ltr],li[dir=ltr]{text-align:left}`,
    ...Object.entries(HEADING_SCALE).map(([t, k]) => `${t}{font-size:${k}em;font-weight:700;margin:.6em 0 .35em;line-height:1.4}`),
    `ul,ol{margin:0 0 .45em;padding-inline-start:1.8em}`, `ol.fa{list-style-type:persian}`,
    `.page{page-break-before:always;break-before:page}`,
  ].join('\n');
  const chs = chapters(ast);
  const xhtml = (bodyTitle, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="fa" lang="fa" dir="rtl">
<head><meta charset="UTF-8"/><title>${esc(bodyTitle)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body dir="rtl">
${body}
</body>
</html>
`;
  const files = chs.map((blocks, i) => {
    const html = [];
    let list = null;
    for (const b of blocks) {
      const kind = b.type === 'li' ? (b.list || 'ul') : null;
      if (list && kind !== list) { html.push(`</${list}>`); list = null; }
      if (kind && !list) { html.push(kind === 'ol' ? '<ol class="fa">' : '<ul>'); list = kind; }
      html.push(blockXhtml(b, s));
    }
    if (list) html.push(`</${list}>`);
    const heading = blocks.find((b) => /^h\d$/.test(b.type));
    const label = heading ? plain(heading) : `بخش ${String(i + 1).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])}`;
    return {name: `chapter-${i + 1}.xhtml`, label, data: xhtml(label, `<section${i ? ' class="page"' : ''} epub:type="chapter">\n${html.join('\n')}\n</section>`)};
  });
  const id = `urn:uuid:${(globalThis.crypto?.randomUUID?.() || '00000000-0000-4000-8000-000000000000')}`;
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="fa" dir="rtl">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${esc(title)}</dc:title>
    <dc:language>fa</dc:language>
    <dc:creator>Farsi OCR</dc:creator>
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
${files.map((f, i) => `    <item id="c${i + 1}" href="${f.name}" media-type="application/xhtml+xml"/>`).join('\n')}
${fonts.map((f, i) => `    <item id="font${i + 1}" href="${f.name}" media-type="font/ttf"/>`).join('\n')}
  </manifest>
  <spine page-progression-direction="rtl">
${files.map((f, i) => `    <itemref idref="c${i + 1}"/>`).join('\n')}
  </spine>
</package>
`;
  const nav = xhtml(title, `<nav epub:type="toc" id="toc"><h1>فهرست</h1><ol>
${files.map((f) => `<li><a href="${f.name}">${esc(f.label)}</a></li>`).join('\n')}
</ol></nav>`);
  const zip = zipStore([
    {name: 'mimetype', data: 'application/epub+zip'},
    {name: 'META-INF/container.xml', data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`},
    {name: 'OEBPS/content.opf', data: opf},
    {name: 'OEBPS/nav.xhtml', data: nav},
    {name: 'OEBPS/style.css', data: css},
    ...files.map((f) => ({name: `OEBPS/${f.name}`, data: f.data})),
    ...fonts.map((f) => ({name: `OEBPS/${f.name}`, data: f.data})),
  ]);
  return typeof Blob !== 'undefined' ? new Blob([zip], {type: 'application/epub+zip'}) : zip;
}

export {PAPERS};
