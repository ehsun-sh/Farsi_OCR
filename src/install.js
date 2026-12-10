// "Install the app" on phones and tablets.
// - Chrome/Edge/Samsung (Android, also desktop): the browser fires `beforeinstallprompt`;
//   we keep it and show our own install button (header on wide screens, a small
//   banner at the bottom on phones). One tap opens the browser's install dialog.
// - iPhone/iPad Safari: no install API exists, so a small banner explains
//   Share → «Add to Home Screen».
// Nothing shows when the site already runs as an installed app. Closing the banner
// is remembered in localStorage (the header button on wide screens stays).
const KEY = 'farsi-ocr:install-hint-closed';
const QUIET_DAYS = 60;

const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const ua = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// Only real Safari has «Add to Home Screen» in a predictable place; other iOS
// browsers and in-app browsers (Instagram, Telegram, …) are left alone.
const isIOSSafari = isIOS && /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|Instagram|FBAN|FBAV|Telegram|Line\//.test(ua);
const isPhone = () => matchMedia('(max-width: 819px)').matches || matchMedia('(pointer: coarse)').matches;

function closedRecently() {
  try {
    const t = Number(localStorage.getItem(KEY));
    return t > 0 && Date.now() - t < QUIET_DAYS * 864e5;
  } catch { return false; }
}
function rememberClosed() { try { localStorage.setItem(KEY, String(Date.now())); } catch {} }

const SHARE_ICON = '<svg class="ios-share" viewBox="0 0 20 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M10 15V2M6 5.5 10 1.5l4 4M6.5 9H4a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 4 22h12a1.5 1.5 0 0 0 1.5-1.5v-10A1.5 1.5 0 0 0 16 9h-2.5"/></svg>';
const ADD_ICON = '<svg class="ios-share" viewBox="0 0 22 22" aria-hidden="true"><rect x="2" y="2" width="18" height="18" rx="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M11 7v8M7 11h8"/></svg>';

let deferred = null;   // the saved beforeinstallprompt event
let banner = null;
let headerBtn = null;

function removeBanner() {
  if (!banner) return;
  banner.classList.remove('show');
  const b = banner;
  banner = null;
  setTimeout(() => b.remove(), 250);
}

function showBanner(html) {
  if (banner || closedRecently()) return;
  banner = document.createElement('aside');
  banner.className = 'install-banner';
  banner.setAttribute('role', 'dialog');
  banner.setAttribute('aria-label', 'نصب برنامه روی گوشی');
  banner.innerHTML = `
    <img class="install-icon" src="icon-192.png" alt="" width="44" height="44">
    <div class="install-body">${html}</div>
    <button type="button" class="install-close" aria-label="بستن">✕</button>`;
  banner.querySelector('.install-close').onclick = () => { rememberClosed(); removeBanner(); };
  banner.querySelector('[data-install]')?.addEventListener('click', promptInstall);
  document.body.append(banner);
  requestAnimationFrame(() => requestAnimationFrame(() => banner?.classList.add('show')));
}

async function promptInstall() {
  if (!deferred) return;
  const e = deferred;
  deferred = null;
  e.prompt();
  try {
    const {outcome} = await e.userChoice;
    if (outcome === 'accepted') hideAll();
    else if (banner) { rememberClosed(); removeBanner(); }
  } catch {}
  // The same event can't be used twice; Chrome fires a new one later if it can.
  if (headerBtn) headerBtn.hidden = true;
  document.documentElement.classList.remove('can-install');
}

function hideAll() {
  removeBanner();
  document.documentElement.classList.remove('can-install');
  if (headerBtn) headerBtn.hidden = true;
}

function addHeaderButton() {
  const nav = document.querySelector('.site-header .nav');
  if (!nav || headerBtn) return;
  headerBtn = document.createElement('button');
  headerBtn.type = 'button';
  headerBtn.className = 'btn install-btn';
  headerBtn.title = 'نصب Farsi OCR به‌صورت برنامه روی همین دستگاه';
  headerBtn.innerHTML = '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M8 2v8M5 7l3 3 3-3M3 12.5h10"/></svg><span class="nav-text">نصب</span>';
  headerBtn.hidden = true;
  headerBtn.onclick = promptInstall;
  nav.insertBefore(headerBtn, document.getElementById('theme-btn'));
}

if (!standalone()) {
  addHeaderButton();

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();          // keep Chrome's own mini-bar away; we show ours
    deferred = e;
    if (headerBtn) headerBtn.hidden = false;
    document.documentElement.classList.add('can-install');
    if (isPhone()) {
      showBanner(`<strong>Farsi OCR را روی گوشی نصب کنید</strong>
        <span>مثل یک برنامه از صفحهٔ اصلی باز می‌شود.</span>
        <button type="button" class="btn primary small" data-install>نصب</button>`);
    }
  });

  if (isIOSSafari) {
    setTimeout(() => showBanner(`<strong>Farsi OCR را به صفحهٔ اصلی اضافه کنید</strong>
      <span>دکمهٔ اشتراک‌گذاری ${SHARE_ICON} را بزنید، بعد گزینهٔ ${ADD_ICON} <bdi dir="ltr">Add to Home Screen</bdi> را انتخاب کنید.</span>`), 2500);
  }

  window.addEventListener('appinstalled', () => { deferred = null; hideAll(); });
}
