// Tests for the rich exports (src/exporters.js, src/export-pdf.js): Word, EPUB
// and PDF built from one multi-page Persian sample with ZWNJ, English and
// numbers inside sentences, colours, bold, a heading, a non-default free font,
// lists and a page break.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {inflateRawSync, inflateSync} from 'node:zlib';
import * as PDFLib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import * as docx from 'docx';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {toDocx, toEpub, toPdf} from '../src/exporters.js';
import {FONTS, FONT_BY_ID} from '../src/fonts.js';
import {defaultSettings, fromDocs, plainText} from '../src/richdoc.js';
import {bidiLevels, reorder} from '../src/export-pdf.js';
import {zipEntries} from '../src/zip.js';

const nm = fileURLToPath(new URL('../node_modules/', import.meta.url));
export const FONT_SOURCES = {
  vazirmatn: ['vazirmatn/fonts/ttf/Vazirmatn-Regular.ttf', 'vazirmatn/fonts/ttf/Vazirmatn-Bold.ttf'],
  sahel: ['sahel-font/dist/Sahel.ttf', 'sahel-font/dist/Sahel-Bold.ttf'],
  shabnam: ['shabnam-font/dist/Shabnam.ttf', 'shabnam-font/dist/Shabnam-Bold.ttf'],
  samim: ['samim-font/dist/Samim.ttf', 'samim-font/dist/Samim-Bold.ttf'],
  parastoo: ['parastoo-font/dist/Parastoo.ttf', 'parastoo-font/dist/Parastoo-Bold.ttf'],
};
const fontBytes = async (id, weight) => new Uint8Array(await readFile(nm + FONT_SOURCES[id][weight >= 600 ? 1 : 0]));
const dec = new TextDecoder();

// Every catalogued font has files on disk with the names fonts.js expects.
for (const f of FONTS) {
  assert.ok(FONT_SOURCES[f.id], f.id);
  for (const w of [0, 1]) assert.equal(FONT_SOURCES[f.id][w].split('/').pop(), f.files[w ? 700 : 400]);
}

// --- bidi ---
const vis = (text, rtl) => {
  const lv = bidiLevels(text, rtl);
  return reorder([...text].map((c, i) => ({c, l: lv[i]})), (x) => x.l).map((x) => x.c).join('');
};
assert.equal(vis('سال ۱۴۰۳ است', true), 'تسا ۱۴۰۳ لاس');
assert.equal(vis('نسخهٔ Bina 0.4 آمد', true), 'دمآ Bina 0.4 ٔهخسن');
assert.equal(vis('دقت 98.5% بود', true), 'دوب %98.5 تقد'); // as browsers show it (UAX #9)
assert.equal(vis('A فارسی B', false), 'A یسراف B');

// --- sample ---
const sample = [
  {name: 'نمونه.pdf', mode: 'markdown', isPdf: true, pages: [
    {number: 1, text: '# فصل اول: کتاب‌ها\nمی‌خواهم کتاب‌ها را بخوانم؛ نسخهٔ Bina 0.4 در سال ۱۴۰۳ با دقت 98.5% منتشر شد.\n- مورد نخست\n- مورد دوم\n1. یک\n2. دو'},
    {number: 2, text: 'صفحهٔ دوم با **متن پررنگ** و بِسمِ اللهِ الرَّحمٰنِ الرَّحیم.'},
  ]},
];
const ast = fromDocs(sample, {...defaultSettings(), font: 'samim'});
assert.equal(ast.title, 'نمونه');
assert.equal(ast.blocks.filter((b) => b.type === 'pagebreak').length, 1);
assert.equal(ast.blocks[0].type, 'h1');
assert.equal(ast.blocks.filter((b) => b.type === 'li' && b.list === 'ol').length, 2);
assert.ok(plainText(sample).includes('کتاب‌ها'));
// formatting as the editor would add it
const para = ast.blocks[1];
para.runs = [{text: 'می‌خواهم کتاب‌ها را بخوانم؛ '}, {text: 'نسخهٔ Bina 0.4', color: '#C00000', bold: true},
  {text: ' در سال ۱۴۰۳ با دقت 98.5% منتشر شد.', highlight: '#FFF59D', underline: true}];
ast.blocks.push({type: 'p', dir: 'rtl', align: 'justify', runs: [{text: 'سطر با فونت پرستو و اندازهٔ ۱۶.', font: 'parastoo', size: 16, italic: true}]});
// a long paragraph to force a third page
ast.blocks.push({type: 'pagebreak'});
for (let i = 0; i < 40; i++) ast.blocks.push({type: 'p', dir: 'rtl', align: 'justify', runs: [{text: `بند ${i} — متنی نسبتاً بلند برای پر کردن صفحه و آزمودن شکستن خودکار سطرها و صفحه‌ها در خروجی PDF.`}]});

// --- Word ---
const docxBlob = await toDocx(ast, docx);
const docxBytes = new Uint8Array(docxBlob.arrayBuffer ? await docxBlob.arrayBuffer() : docxBlob);
// .docx entries are deflated: inflate them with Node's zlib.
const docxFiles = Object.fromEntries(zipEntries(docxBytes).map((e) => [e.name, dec.decode(e.method === 8 ? inflateRawSync(e.data) : e.data)]));
const xml = docxFiles['word/document.xml'];
assert.match(xml, /w:ascii="Samim" w:hAnsi="Samim" w:eastAsia="Samim" w:cs="Samim"|w:ascii="Samim"[^>]*w:cs="Samim"/);
assert.match(xml, /w:ascii="Parastoo"/);
assert.match(xml, /<w:color w:val="C00000"\/>/);
assert.match(xml, /w:fill="FFF59D"/);
assert.match(xml, /<w:bidi\/>/);
assert.match(xml, /<w:pageBreakBefore\/>/);
assert.match(xml, /<w:jc w:val="both"\/>/);
assert.match(xml, /<w:pgSz w:w="11906" w:h="16838"/);
assert.match(xml, /<w:szCs w:val="32"\/>/);
assert.ok(xml.includes('کتاب‌ها'), 'ZWNJ kept in Word');
const footer = docxFiles[Object.keys(docxFiles).find((f) => /word\/footer\d*\.xml/.test(f))];
assert.ok(footer, 'page-number footer');
assert.match(footer, /PAGE/);
console.log('docx ok', docxBytes.length, 'bytes');

// --- EPUB ---
const epubOut = await toEpub(ast, {fontBytes});
const epub = new Uint8Array(epubOut.arrayBuffer ? await epubOut.arrayBuffer() : epubOut);
const entries = zipEntries(epub);
assert.equal(entries[0].name, 'mimetype');
assert.equal(entries[0].method, 0);
assert.equal(dec.decode(entries[0].data), 'application/epub+zip');
assert.equal(dec.decode(epub.slice(30, 38)), 'mimetype');
const get = (n) => dec.decode(entries.find((e) => e.name === n).data);
assert.match(get('META-INF/container.xml'), /full-path="OEBPS\/content.opf"/);
const opf = get('OEBPS/content.opf');
assert.match(opf, /<dc:language>fa<\/dc:language>/);
assert.match(opf, /<spine page-progression-direction="rtl">/);
assert.match(opf, /properties="nav"/);
assert.ok(entries.some((e) => e.name === 'OEBPS/fonts/samim-400.ttf'));
assert.ok(entries.some((e) => e.name === 'OEBPS/fonts/parastoo-700.ttf'));
const css = get('OEBPS/style.css');
assert.match(css, /@font-face\{font-family:'Samim'/);
assert.match(css, /break-before:page/);
const chapters = entries.filter((e) => /chapter-\d+\.xhtml$/.test(e.name));
assert.equal(chapters.length, 3);
const ch1 = get('OEBPS/chapter-1.xhtml');
assert.match(ch1, /dir="rtl"/);
assert.match(ch1, /color:#C00000/);
assert.match(ch1, /background-color:#FFF59D/);
assert.match(ch1, /<h1 dir="rtl">/);
assert.match(ch1, /<ol class="fa">/);
assert.ok(ch1.includes('کتاب‌ها'));
assert.match(get('OEBPS/nav.xhtml'), /epub:type="toc"/);
console.log('epub ok', epub.length, 'bytes,', entries.length, 'entries');

// --- PDF ---
const pdfBytes = await toPdf(ast, {PDFLib, fontkit, fontBytes});
assert.equal(dec.decode(pdfBytes.slice(0, 5)), '%PDF-');
const loaded = await PDFLib.PDFDocument.load(pdfBytes);
const fonts = new Set();
let embedded = 0;
for (const [, obj] of loaded.context.enumerateIndirectObjects()) {
  if (!(obj instanceof PDFLib.PDFDict)) continue;
  if (obj.get(PDFLib.PDFName.of('FontFile2'))) embedded++;
  if (obj.get(PDFLib.PDFName.of('Type'))?.toString() === '/FontDescriptor') fonts.add(obj.get(PDFLib.PDFName.of('FontName')).toString());
}
const toUnicode = [];
for (const [, obj] of loaded.context.enumerateIndirectObjects()) {
  if (obj instanceof PDFLib.PDFRawStream && true) {
    const data = obj.dict.get(PDFLib.PDFName.of('Filter')) ? inflateSync(obj.contents) : obj.contents;
    const text = dec.decode(data);
    if (text.includes('beginbfchar')) toUnicode.push(text);
  }
}
assert.ok(toUnicode.some((t) => /<200c>|<200C>/.test(t)), 'ZWNJ glyph maps back to U+200C');
assert.ok(embedded >= 3, `embedded TrueType fonts: ${embedded}`);
const pdf = await getDocument({data: pdfBytes.slice(), useSystemFonts: false, disableFontFace: true, verbosity: 0}).promise;
assert.ok(pdf.numPages >= 3, `pages: ${pdf.numPages}`);
const pageText = async (n) => (await (await pdf.getPage(n)).getTextContent()).items.map((i) => i.str).join(' ');
const t1 = await pageText(1);
// pdf.js drops zero-width characters when extracting, so look for the joined words here
// and for the ZWNJ itself in the fonts' ToUnicode maps below.
for (const word of ['کتابها', 'میخواهم', 'Bina', '0.4', '۱۴۰۳', '98.5', 'فصل اول']) assert.ok(t1.includes(word), `page 1 has ${word}: ${t1}`);
assert.ok(!/کتاب ها|می خواهم/.test(t1), 'ZWNJ is not a space');
assert.ok(/[؀-ۿ]/.test(t1) && !/[ﭐ-﻿]/.test(t1), 'text maps back to normal Persian letters');
const t2 = await pageText(2);
assert.ok(t2.includes('پررنگ') && t2.includes('پرستو'), t2);
assert.ok([...fonts].some((f) => /Samim/.test(f)) && [...fonts].some((f) => /Parastoo/.test(f)), [...fonts].join());
console.log('pdf ok', pdfBytes.length, 'bytes,', pdf.numPages, 'pages, fonts:', [...fonts].join(', '));
console.log('exporters ok', Object.keys(FONT_BY_ID).length, 'fonts');
