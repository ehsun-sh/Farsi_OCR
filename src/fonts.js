// Open Persian fonts (all by Saber Rastikerdar, SIL Open Font License 1.1) for
// the rich exports (Word, PDF, EPUB) and the editor. scripts/build.mjs copies the
// TTF files and the licenses into dist/fonts/<id>/. Nothing here is fetched when
// the page loads: a font is downloaded only when the export dialog or the editor
// needs it, and the browser keeps it in its HTTP cache (see _headers).

export const FONTS = [
  {id: 'vazirmatn', name: 'وزیرمتن', family: 'Vazirmatn', note: 'مدرن و همه‌منظوره',
    files: {400: 'Vazirmatn-Regular.ttf', 700: 'Vazirmatn-Bold.ttf'}},
  {id: 'sahel', name: 'ساحل', family: 'Sahel', note: 'خوانا، مناسب مقاله و چاپ',
    files: {400: 'Sahel.ttf', 700: 'Sahel-Bold.ttf'}},
  {id: 'shabnam', name: 'شبنم', family: 'Shabnam', note: 'هندسی، مناسب اسناد اداری و تیتر',
    files: {400: 'Shabnam.ttf', 700: 'Shabnam-Bold.ttf'}},
  {id: 'samim', name: 'صمیم', family: 'Samim', note: 'مناسب متن طولانی و کتابخوان',
    files: {400: 'Samim.ttf', 700: 'Samim-Bold.ttf'}},
  {id: 'parastoo', name: 'پرستو', family: 'Parastoo', note: 'کتابی و سنتی، مناسب کتاب و شعر',
    files: {400: 'Parastoo.ttf', 700: 'Parastoo-Bold.ttf'}},
];
export const DEFAULT_FONT = 'vazirmatn';
export const FONT_BY_ID = Object.fromEntries(FONTS.map((f) => [f.id, f]));

// CSS family name used inside the page (distinct from any installed font of the same name).
export const cssFamily = (id) => `FO-${id}`;
export const fontIdFromCss = (family) => {
  const m = /FO-([a-z]+)/.exec(String(family || ''));
  return m && FONT_BY_ID[m[1]] ? m[1] : null;
};
export const fontUrl = (id, weight, base = './') => `${base}fonts/${id}/${FONT_BY_ID[id].files[weight >= 600 ? 700 : 400]}`;

const faces = new Map();
// Registers the font for display (both weights) and resolves when it can be drawn.
export function loadFontFace(id) {
  if (!FONT_BY_ID[id] || typeof FontFace === 'undefined') return Promise.resolve();
  if (!faces.has(id)) {
    faces.set(id, Promise.all([400, 700].map(async (weight) => {
      const face = new FontFace(cssFamily(id), `url(${fontUrl(id, weight)})`, {weight: String(weight)});
      document.fonts.add(await face.load());
    })).catch((error) => { faces.delete(id); throw error; }));
  }
  return faces.get(id);
}

const bytes = new Map();
// The TTF file itself, for embedding in PDF and EPUB.
export function fontBytes(id, weight = 400) {
  const key = `${id}:${weight >= 600 ? 700 : 400}`;
  if (!bytes.has(key)) {
    bytes.set(key, fetch(fontUrl(id, weight)).then((r) => {
      if (!r.ok) throw new Error(`فونت ${FONT_BY_ID[id]?.name || id} دانلود نشد (HTTP ${r.status})`);
      return r.arrayBuffer();
    }).then((b) => new Uint8Array(b)).catch((error) => { bytes.delete(key); throw error; }));
  }
  return bytes.get(key);
}
