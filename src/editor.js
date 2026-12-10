// A lightweight Word-like editor for the rich document (richdoc.js): a paper
// view (contenteditable) with a sticky toolbar for fonts, sizes, weight,
// colours, headings, lists, alignment, direction, line spacing, page setup and
// page breaks. The editor turns the rich document into HTML for editing and
// reads the formatting back from the page when the user saves, so the Word,
// PDF and EPUB exporters only ever see the rich document.
import {FONTS, FONT_BY_ID, cssFamily, fontIdFromCss, loadFontFace} from './fonts.js';
import {HEADING_SCALE, LINE_HEIGHTS, MARGINS, SIZES, faDigits, pageSize, runStyle} from './richdoc.js';

const PT = 4 / 3; // CSS px per point
const COLORS = ['#000000', '#444444', '#7f7f7f', '#c00000', '#e36c09', '#9c6500', '#00703c', '#0070c0', '#1f3864', '#7030a0'];
const HIGHLIGHTS = ['#fff59d', '#c8f7c5', '#bde0fe', '#ffd6a5', '#ffc6ff', '#e0e0e0'];
const FORMATS = {pdf: 'PDF', docx: 'Word', epub: 'EPUB'};
const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE']);

const h = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  for (const c of children.flat()) if (c != null) el.append(c);
  return el;
};

// --- rich document -> editable HTML ---------------------------------------

function runNode(block, run, settings) {
  const st = runStyle(block, run, settings);
  const css = [];
  if (run.font && run.font !== settings.font) css.push(`font-family:${cssFamily(run.font)}`);
  if (run.size) css.push(`font-size:${run.size}pt`);
  if (run.bold !== undefined && !!run.bold !== !!HEADING_SCALE[block.type]) css.push(`font-weight:${run.bold ? 700 : 400}`);
  if (st.italic) css.push('font-style:italic');
  if (st.underline) css.push('text-decoration:underline');
  if (st.color) css.push(`color:${st.color}`);
  if (st.highlight) css.push(`background-color:${st.highlight}`);
  if (!css.length) return document.createTextNode(run.text);
  const span = h('span', {}, run.text);
  span.setAttribute('style', css.join(';'));
  return span;
}

export function astToDom(ast, paper) {
  paper.replaceChildren();
  let list = null;
  for (const b of ast.blocks) {
    if (b.type === 'pagebreak') {
      list = null;
      paper.append(pageBreakEl());
      continue;
    }
    const el = h(b.type === 'li' ? 'li' : b.type);
    el.dir = b.dir === 'ltr' ? 'ltr' : 'rtl';
    const def = el.dir === 'rtl' ? 'right' : 'left';
    if (b.align && b.align !== def) el.style.textAlign = b.align;
    for (const run of b.runs || []) el.append(runNode(b, run, ast.settings));
    if (!el.childNodes.length) el.append(h('br'));
    if (b.type === 'li') {
      const tag = b.list === 'ol' ? 'OL' : 'UL';
      if (!list || list.tagName !== tag) { list = h(tag.toLowerCase()); paper.append(list); }
      list.append(el);
    } else {
      list = null;
      paper.append(el);
    }
  }
  if (!paper.childNodes.length) paper.append(h('p', {dir: 'rtl'}, h('br')));
}

function pageBreakEl() {
  const hr = h('hr', {className: 'pb', title: 'شکست صفحه؛ برای حذف، انتخاب کنید و Delete بزنید یا روی آن دوبار کلیک کنید'});
  hr.contentEditable = 'false';
  return hr;
}

// --- editable HTML -> rich document ---------------------------------------

const rgbToHex = (c) => {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(c || '');
  if (!m || (m[4] !== undefined && +m[4] === 0)) return null;
  return '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
};

function blockInfo(el) {
  const cs = getComputedStyle(el);
  const dir = cs.direction === 'ltr' ? 'ltr' : 'rtl';
  let align = cs.textAlign;
  if (align === 'start' || align === '-webkit-auto') align = dir === 'rtl' ? 'right' : 'left';
  else if (align === 'end') align = dir === 'rtl' ? 'left' : 'right';
  else if (align === '-webkit-center') align = 'center';
  if (!['right', 'left', 'center', 'justify'].includes(align)) align = dir === 'rtl' ? 'right' : 'left';
  return {dir, align};
}

function readRuns(blockEl, block, settings, paperColor) {
  const runs = [];
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.data) return;
      const el = node.parentElement;
      const cs = getComputedStyle(el);
      let underline = false, highlight = null;
      for (let a = el; a && a !== blockEl.parentElement; a = a.parentElement) {
        const s = getComputedStyle(a);
        if (!underline && (/underline/.test(s.textDecorationLine) || a.tagName === 'U')) underline = true;
        if (!highlight && a !== blockEl) highlight = rgbToHex(s.backgroundColor);
        if (a === blockEl) break;
      }
      const base = runStyle(block, {}, settings);
      const run = {text: node.data.replace(/ /g, ' ')};
      const font = fontIdFromCss(cs.fontFamily) || settings.font;
      if (font !== settings.font) run.font = font;
      const size = Math.round(parseFloat(cs.fontSize) / PT * 2) / 2;
      if (Math.abs(size - base.size) >= 0.5) run.size = size;
      const bold = parseInt(cs.fontWeight, 10) >= 600;
      if (bold !== base.bold) run.bold = bold;
      if (cs.fontStyle === 'italic' || cs.fontStyle.startsWith('oblique')) run.italic = true;
      if (underline) run.underline = true;
      const color = rgbToHex(cs.color);
      if (color && color !== paperColor) run.color = color;
      if (highlight) run.highlight = highlight;
      runs.push(run);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.tagName === 'BR') { runs.push({text: '\n'}); return; }
    for (const c of node.childNodes) walk(c);
  };
  for (const c of blockEl.childNodes) walk(c);
  // merge neighbours with the same look
  const same = (a, b) => ['font', 'size', 'bold', 'italic', 'underline', 'color', 'highlight'].every((k) => a[k] === b[k]);
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && same(last, r)) last.text += r.text; else out.push({...r});
  }
  return out;
}

export function domToAst(paper, settings, title) {
  const blocks = [];
  const paperColor = rgbToHex(getComputedStyle(paper).color);
  const addBlock = (el, type, extra = {}) => {
    const block = {type, ...blockInfo(el), ...extra};
    const runs = readRuns(el, block, settings, paperColor);
    // a <br> inside a paragraph starts a new paragraph with the same look
    let cur = {...block, runs: []};
    const flush = () => {
      while (cur.runs.length && !cur.runs[cur.runs.length - 1].text) cur.runs.pop();
      if (cur.runs.some((r) => r.text.trim()) || type === 'li') blocks.push(cur);
    };
    for (const r of runs) {
      const parts = r.text.split('\n');
      parts.forEach((t, i) => {
        if (i > 0) { flush(); cur = {...block, runs: []}; }
        if (t) cur.runs.push({...r, text: t});
      });
    }
    flush();
  };
  const visit = (el) => {
    if (el.nodeType === Node.TEXT_NODE) {
      if (el.data.trim()) { const p = h('p', {}, el.data); el.replaceWith(p); addBlock(p, 'p'); }
      return;
    }
    if (el.nodeType !== Node.ELEMENT_NODE) return;
    const tag = el.tagName;
    if (tag === 'HR') { blocks.push({type: 'pagebreak'}); return; }
    if (tag === 'UL' || tag === 'OL') {
      for (const li of el.children) if (li.tagName === 'LI') addBlock(li, 'li', {list: tag === 'OL' ? 'ol' : 'ul'});
      return;
    }
    if (/^H[1-6]$/.test(tag)) { addBlock(el, `h${Math.min(+tag[1], 3)}`); return; }
    // a wrapper div holding other blocks
    if ([...el.children].some((c) => BLOCK_TAGS.has(c.tagName) || c.tagName === 'HR' || c.tagName === 'UL' || c.tagName === 'OL')) {
      for (const c of [...el.childNodes]) visit(c);
      return;
    }
    if (BLOCK_TAGS.has(tag)) { addBlock(el, 'p'); return; }
    // stray inline element at the top level
    const p = h('p'); el.replaceWith(p); p.append(el); addBlock(p, 'p');
  };
  for (const c of [...paper.childNodes]) visit(c);
  return {title, settings: {...settings}, blocks};
}

// --- the editor dialog ----------------------------------------------------

let dialog = null;

function select(label, options, value, onChange, cls = '') {
  const s = h('select', {className: cls, title: label});
  s.setAttribute('aria-label', label);
  for (const [v, text] of options) s.append(h('option', {value: v}, text));
  s.value = String(value);
  s.onchange = () => onChange(s.value);
  return s;
}
function tool(text, label, onClick, extra = {}) {
  const b = h('button', {type: 'button', className: 'tool', title: label, ...extra}, text);
  b.setAttribute('aria-label', label);
  b.onmousedown = (e) => e.preventDefault(); // keep the text selection
  b.onclick = onClick;
  return b;
}

// Opens the editor. `onSave(format, ast)` builds and downloads the file.
export function openEditor(ast, {format = 'pdf', onSave, onChange}) {
  dialog?.remove();
  const settings = {...ast.settings};
  const paper = h('div', {className: 'paper', id: 'editor-paper'});
  paper.contentEditable = 'true';
  paper.spellcheck = false;
  paper.setAttribute('role', 'textbox');
  paper.setAttribute('aria-multiline', 'true');
  paper.setAttribute('aria-label', 'متن سند');
  let savedRange = null;
  const exec = (cmd, value = null) => {
    const sel = getSelection();
    const live = sel.rangeCount && paper.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : savedRange;
    paper.focus();
    if (live) { sel.removeAllRanges(); sel.addRange(live); }
    document.execCommand('styleWithCSS', false, true);
    document.execCommand(cmd, false, value);
    remember();
  };
  const remember = () => {
    const sel = getSelection();
    if (sel.rangeCount && paper.contains(sel.anchorNode)) savedRange = sel.getRangeAt(0).cloneRange();
  };
  document.addEventListener('selectionchange', remember);

  const currentBlocks = () => {
    const sel = getSelection();
    if (!sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const blockOf = (n) => {
      for (let e = n.nodeType === 1 ? n : n.parentElement; e && e !== paper; e = e.parentElement) {
        if (BLOCK_TAGS.has(e.tagName) && (e.parentElement === paper || e.tagName === 'LI')) return e;
      }
      return null;
    };
    const out = new Set();
    const start = blockOf(range.startContainer), end = blockOf(range.endContainer);
    if (start) out.add(start);
    if (start && end && start !== end) {
      const walker = document.createTreeWalker(paper, NodeFilter.SHOW_ELEMENT);
      let on = false;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n === start) on = true;
        if (on && BLOCK_TAGS.has(n.tagName) && (n.parentElement === paper || n.tagName === 'LI')) out.add(n);
        if (n === end) break;
      }
    }
    if (end) out.add(end);
    return [...out];
  };

  // character tools
  const fontSel = select('فونت', FONTS.map((f) => [f.id, f.name]), settings.font, async (id) => {
    fontSel.style.fontFamily = cssFamily(id);
    await loadFontFace(id).catch(() => {});
    exec('fontName', cssFamily(id));
  }, 'font-select');
  fontSel.style.fontFamily = cssFamily(settings.font);
  [...fontSel.options].forEach((o) => { o.style.fontFamily = cssFamily(o.value); });
  const sizeSel = select('اندازهٔ قلم', [['', 'اندازه'], ...SIZES.map((s) => [s, faDigits(s)])], '', (v) => {
    if (!v) return;
    exec('fontSize', '7');
    paper.querySelectorAll('font[size="7"]').forEach((f) => {
      const span = h('span'); span.style.fontSize = `${v}pt`;
      span.append(...f.childNodes); f.replaceWith(span);
    });
    paper.querySelectorAll('[style*="xxx-large"]').forEach((el) => { el.style.fontSize = `${v}pt`; });
    sizeSel.value = '';
  });
  const colorBox = (label, colors, cmd, icon) => {
    const wrap = h('div', {className: 'color-tool'});
    const btn = tool(icon, label, () => { menu.hidden = !menu.hidden; });
    btn.setAttribute('aria-haspopup', 'true');
    const custom = h('input', {type: 'color', value: colors[3] || '#c00000', title: 'رنگ دلخواه'});
    custom.setAttribute('aria-label', label + ' دلخواه');
    custom.onchange = () => { exec(cmd, custom.value); menu.hidden = true; };
    const menu = h('div', {className: 'color-menu', hidden: true},
      colors.map((c) => {
        const sw = tool('', c, () => { exec(cmd, c); menu.hidden = true; }, {className: 'swatch'});
        sw.style.background = c;
        return sw;
      }),
      h('label', {className: 'custom-color'}, 'دلخواه ', custom),
      cmd === 'hiliteColor' ? tool('بدون هایلایت', 'برداشتن هایلایت', () => { exec(cmd, 'transparent'); menu.hidden = true; }, {className: 'tool wide'}) : null);
    wrap.append(btn, menu);
    return wrap;
  };

  const setDir = (dir) => {
    for (const b of currentBlocks()) {
      b.dir = dir;
      if (b.style.textAlign === (dir === 'rtl' ? 'right' : 'left')) b.style.textAlign = '';
    }
  };
  const blockSel = select('نوع بند', [['p', 'متن عادی'], ['h1', 'عنوان ۱'], ['h2', 'عنوان ۲'], ['h3', 'عنوان ۳']], 'p',
    (v) => { exec('formatBlock', `<${v}>`); });

  const lineSel = select('فاصلهٔ سطرها', [['compact', 'فشرده'], ['normal', 'استاندارد'], ['open', 'باز']], settings.lineSpacing,
    (v) => { settings.lineSpacing = v; layout(); });
  const paperSel = select('اندازهٔ کاغذ', [['A4', 'A4'], ['A5', 'A5'], ['Letter', 'Letter']], settings.paper, (v) => { settings.paper = v; layout(); });
  const orientSel = select('جهت کاغذ', [['portrait', 'عمودی'], ['landscape', 'افقی']], settings.orientation, (v) => { settings.orientation = v; layout(); });
  const marginSel = select('حاشیه‌ها', [['narrow', 'حاشیهٔ باریک'], ['normal', 'حاشیهٔ معمولی'], ['wide', 'حاشیهٔ پهن']], settings.margins, (v) => { settings.margins = v; layout(); });
  const numbers = h('input', {type: 'checkbox', checked: settings.pageNumbers});
  numbers.onchange = () => { settings.pageNumbers = numbers.checked; layout(); };
  const baseFont = select('فونت پیش‌فرض سند', FONTS.map((f) => [f.id, `قلم سند: ${f.name}`]), settings.font, async (id) => {
    await loadFontFace(id).catch(() => {});
    settings.font = id; layout();
  });

  const toolbar = h('div', {className: 'editor-toolbar', role: 'toolbar'},
    h('div', {className: 'tool-group'}, fontSel, sizeSel,
      tool('B', 'پررنگ (Ctrl+B)', () => exec('bold'), {className: 'tool b'}),
      tool('I', 'مورب (Ctrl+I)', () => exec('italic'), {className: 'tool i'}),
      tool('U', 'زیرخط (Ctrl+U)', () => exec('underline'), {className: 'tool u'}),
      colorBox('رنگ متن', COLORS, 'foreColor', 'A'),
      colorBox('هایلایت', HIGHLIGHTS, 'hiliteColor', '🖍'),
      tool('⌫ قالب', 'پاک کردن قالب‌بندی', () => exec('removeFormat'), {className: 'tool wide'})),
    h('div', {className: 'tool-group'}, blockSel,
      tool('•', 'فهرست گلوله‌ای', () => exec('insertUnorderedList')),
      tool('۱.', 'فهرست شماره‌دار', () => exec('insertOrderedList')),
      tool('⇥', 'راست‌چین', () => exec('justifyRight'), {className: 'tool align-r'}),
      tool('≡', 'وسط‌چین', () => exec('justifyCenter')),
      tool('⇤', 'چپ‌چین', () => exec('justifyLeft'), {className: 'tool align-l'}),
      tool('☰', 'تراز دوطرفه', () => exec('justifyFull')),
      tool('RTL', 'راست به چپ', () => setDir('rtl'), {className: 'tool wide'}),
      tool('LTR', 'چپ به راست', () => setDir('ltr'), {className: 'tool wide'}),
      lineSel),
    h('div', {className: 'tool-group'},
      tool('↶', 'واگرد (Ctrl+Z)', () => exec('undo')),
      tool('↷', 'ازنو (Ctrl+Y)', () => exec('redo')),
      tool('⤓ شکست صفحه', 'افزودن شکست صفحه', () => exec('insertHTML', '<hr class="pb" contenteditable="false"><p dir="rtl"><br></p>'), {className: 'tool wide'})),
  );
  const setup = h('div', {className: 'editor-setup'},
    h('span', {className: 'muted small'}, 'صفحه‌بندی:'), paperSel, orientSel, marginSel,
    h('label', {className: 'check small'}, numbers, ' شمارهٔ صفحه'), baseFont);

  const formatSel = select('قالب فایل', Object.entries(FORMATS).map(([k, v]) => [k, v]), format, () => {
    saveBtn.textContent = `⬇ ذخیرهٔ ${FORMATS[formatSel.value]}`;
  }, 'format-select');
  const status = h('span', {className: 'editor-status small', role: 'status'});
  const saveBtn = h('button', {type: 'button', className: 'btn primary'}, `⬇ ذخیرهٔ ${FORMATS[format]}`);
  const closeBtn = h('button', {type: 'button', className: 'btn ghost', title: 'بستن ویرایشگر (Esc)'}, 'بستن');
  const current = () => domToAst(paper, settings, ast.title);
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    status.textContent = `در حال ساخت ${FORMATS[formatSel.value]}…`;
    try {
      const doc = current();
      onChange?.(doc);
      await onSave(formatSel.value, doc);
      status.textContent = `فایل ${FORMATS[formatSel.value]} ذخیره شد ✓`;
    } catch (error) {
      status.textContent = 'ساخت فایل ناموفق بود: ' + error.message;
    } finally {
      saveBtn.disabled = false;
    }
  };

  const bar = h('div', {className: 'editor-bar'},
    h('h2', {}, 'ویرایش ظاهر و صفحه‌بندی'), status,
    h('div', {className: 'editor-actions'}, formatSel, saveBtn, closeBtn));
  const footer = h('div', {className: 'paper-footer', 'aria-hidden': 'true'});
  const desk = h('div', {className: 'editor-desk'}, h('div', {className: 'paper-wrap'}, paper, footer),
    h('p', {className: 'muted small editor-hint'}, 'مرز صفحه‌های OCR به‌صورت شکست صفحه (خط‌چین) آمده است و حذف‌شدنی است. متن طولانی در فایل نهایی خودکار به صفحهٔ بعد می‌رود.'));
  dialog = h('dialog', {className: 'editor-dialog', id: 'editor-dialog'}, bar, toolbar, setup, desk);
  dialog.setAttribute('aria-label', 'ویرایشگر سند');
  document.body.append(dialog);

  function layout() {
    const [w] = pageSize(settings);
    const m = MARGINS[settings.margins] ?? MARGINS.normal;
    paper.style.setProperty('--page-w', `${w}pt`);
    paper.style.setProperty('--page-m', `${m}pt`);
    paper.style.fontFamily = `${cssFamily(settings.font)}, Vazirmatn, Tahoma, sans-serif`;
    paper.style.fontSize = `${settings.size}pt`;
    paper.style.lineHeight = LINE_HEIGHTS[settings.lineSpacing] || LINE_HEIGHTS.normal;
    for (const [tag, k] of Object.entries(HEADING_SCALE)) paper.style.setProperty(`--${tag}`, `${k}em`);
    footer.hidden = !settings.pageNumbers;
    footer.textContent = settings.pageNumbers ? `شمارهٔ صفحه (${faDigits(1)}، ${faDigits(2)}، …) پایینِ وسطِ هر صفحه` : '';
    dialog.querySelector('.paper-wrap').style.width = `calc(${w}pt * var(--zoom, 1))`;
  }

  paper.addEventListener('dblclick', (e) => {
    if (e.target.matches?.('hr.pb')) {
      const range = document.createRange(); range.selectNode(e.target);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      document.execCommand('delete');
    }
  });
  paper.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); exec('insertHTML', '<hr class="pb" contenteditable="false"><p dir="rtl"><br></p>'); }
  });
  // paste as plain text, so outside formatting doesn't sneak in
  paper.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain');
    if (text == null) return;
    e.preventDefault();
    document.execCommand('insertText', false, text);
  });
  dialog.addEventListener('close', () => {
    document.removeEventListener('selectionchange', remember);
    onChange?.(current());
    dialog.remove();
    dialog = null;
  });
  dialog.addEventListener('click', (e) => {
    if (!e.target.closest('.color-tool')) dialog.querySelectorAll('.color-menu').forEach((m) => { m.hidden = true; });
  });
  closeBtn.onclick = () => dialog.close();

  astToDom(ast, paper);
  layout();
  dialog.showModal();
  Promise.all(FONTS.map((f) => loadFontFace(f.id))).catch(() => {});
  paper.focus();
  return dialog;
}

export {FONT_BY_ID};
