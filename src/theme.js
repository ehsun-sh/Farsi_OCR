// Theme switch in the header of both pages: system → light → dark.
// The choice is stored in localStorage; a tiny inline script in <head> applies it
// before the first paint (no flash), this module only wires the button.
const KEY = 'farsi-ocr:theme';
const MODES = ['system', 'light', 'dark'];
const ICONS = {system: '◐', light: '☀', dark: '☾'};
const NAMES = {system: 'هماهنگ با سیستم', light: 'روشن', dark: 'تاریک'};

function current() {
  try { const t = localStorage.getItem(KEY); return MODES.includes(t) ? t : 'system'; } catch { return 'system'; }
}

function apply(mode) {
  const root = document.documentElement;
  if (mode === 'system') delete root.dataset.theme; else root.dataset.theme = mode;
  try { mode === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, mode); } catch {}
  const btn = document.getElementById('theme-btn');
  if (btn) {
    btn.querySelector('.theme-icon').textContent = ICONS[mode];
    const label = `تم: ${NAMES[mode]} (برای تغییر بزنید)`;
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#18181b' : '#ffffff');
}

const btn = document.getElementById('theme-btn');
if (btn) btn.onclick = () => apply(MODES[(MODES.indexOf(current()) + 1) % MODES.length]);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => apply(current()));
apply(current());
