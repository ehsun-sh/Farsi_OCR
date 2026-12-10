# OCR فارسی (تحت وب، با مدل بینا)

برنامهٔ وب برای تبدیل **عکس** و **PDF** فارسی به متن، با خروجی **TXT**، **Word (.docx)**، **PDF**، **EPUB** و **Markdown (.md)**.

مدل پیش‌فرض **[Bina 0.4 Microscopy](https://huggingface.co/Reza2kn/Bina-0.4-Microscopy)** ساختهٔ [Reza2kn](https://huggingface.co/Reza2kn) است
(تشخیص خط + خوانندهٔ CTC، حدود ۱۵ مگابایت، روی CPU با ONNX Runtime Web و بدون نیاز به WebGPU)،
با نسخهٔ مرورگری [`Reza2kn/Bina-0.4-Microscopy-ONNX`](https://huggingface.co/Reza2kn/Bina-0.4-Microscopy-ONNX) (مجوز CC BY-NC 4.0، فقط غیرتجاری).
مدل بزرگ‌تر **[Bina 0.4 Koochik](https://huggingface.co/Reza2kn/Bina-0.4-Koochik)** هم در صفحه قابل انتخاب است،
با نسخهٔ مرورگری آن: [`Reza2kn/Bina-0.4-Koochik-ONNX-WebGPU-INT4`](https://huggingface.co/Reza2kn/Bina-0.4-Koochik-ONNX-WebGPU-INT4) (WebGPU).
مدل سوم **[Ketab OCR](https://github.com/iw4p/ketab-ocr)** ساختهٔ [iw4p](https://github.com/iw4p) است، مخصوص کتاب‌های چاپی
(تشخیص خط PaddleOCR PP-OCRv5 + خوانندهٔ CTC با ۵٫۶ میلیون پارامتر، حدود ۲۸ مگابایت، روی CPU؛ وزن‌ها: [`iw4p/ketab-ocr`](https://huggingface.co/iw4p/ketab-ocr)، مجوز Apache-2.0).

### Ketab OCR در سایت و برنامه

- **سایت:** دو فایل مدل (`book/lines.onnx` و `models/v8.onnx`) هنگام build از revision ثابت `56b63168` با بررسی SHA-256 در `dist/ketab/` کپی می‌شوند و با ONNX Runtime Web (WASM) روی CPU اجرا می‌شوند.
  کتابخانهٔ Ketab پایتونی است؛ پیش‌پردازش و پس‌پردازش آن (برش و مقیاس خط، رمزگشایی CTC، ترتیب راست‌به‌چپ bidi، جعبه‌های DBNet و قواعد ترتیب خواندن) در `src/ketab-core.js` به JavaScript برگردانده شده
  و با خروجی خود بستهٔ پایتونی آزموده می‌شود (`npm test`). مدل‌های چیدمان، بیت و انگلیسی Ketab در سایت استفاده نمی‌شوند (مدل چیدمان ۱۷۲ مگابایت است)، پس ترتیب خواندن سایت نسخهٔ ساده‌تری از قواعد Ketab است:
  دو صفحهٔ کنار هم، ستون‌ها از راست، دو مصراع هر بیت در یک خط (با Tab)، و حذف شمارهٔ صفحه.
- **برنامهٔ کامپیوتر:** خود بستهٔ `ketab-ocr` (نسخهٔ 1.3.0) با همهٔ مدل‌هایش اجرا می‌شود (حدود ۲۱۵ مگابایت، با مدل چیدمان)، پس سرصفحه، شمارهٔ صفحه، پانویس، شعر و ترتیب خواندن مثل خود Ketab است.

## بنچمارک مدل‌ها

صفحهٔ [benchmark.html](https://farsiocr.pages.dev/benchmark.html) دقت (CER/WER) و سرعت هر مدل را روی صفحه‌های نمونهٔ ثابت با متن درستِ تایپ‌شده می‌سنجد و امتیاز می‌دهد
(۷۰٪ دقت + ۳۰٪ سرعت، جدا برای هر دسته). بنچمارک هم در مرورگر و هم در برنامهٔ کامپیوتر (`FarsiOCR --bench`) اجرا می‌شود. راهنمای افزودن نمونه، اجرا و افزودن مدل تازه: [benchmark/README.md](benchmark/README.md).

## چطور کار می‌کند؟

- **سرور لازم نیست.** مدل با WebGPU روی کارت گرافیک خود کاربر و داخل مرورگر اجرا می‌شود. فایل‌ها هیچ‌وقت از کامپیوتر کاربر بیرون نمی‌روند.
  به همین دلیل سایت استاتیک است و روی Cloudflare (رایگان) میزبانی می‌شود؛ فقط یک Worker کوچک فایل‌های مدل را از Hugging Face رد می‌کند.
- بار اول حدود **۷۷۰ مگابایت** فایل مدل مستقیماً از Hugging Face دانلود و در Cache Storage مرورگر ذخیره می‌شود؛ دفعه‌های بعد از همان‌جا خوانده می‌شود.
- PDF با [pdf.js](https://mozilla.github.io/pdf.js/) صفحه‌به‌صفحه به تصویر تبدیل می‌شود، هر صفحه با کد چیدمان خود بینا به ستون‌ها و بلوک‌ها تقسیم می‌شود و بلوک‌ها یکی‌یکی به مدل داده می‌شوند (با نمایش پیشرفت و امکان توقف).
- خروجی Word، PDF و EPUB راست‌به‌چپ است و هر صفحهٔ PDF ورودی از صفحهٔ تازه شروع می‌شود. پیش از ذخیرهٔ این سه قالب، کاربر می‌تواند فونت را انتخاب کند
  و در یک ویرایشگر سبک شبیه Word ظاهر متن (فونت، اندازه، پررنگی، رنگ، هایلایت، عنوان، فهرست، تراز) و صفحه‌بندی (A4/A5/Letter، حاشیه، شمارهٔ صفحه، شکست صفحه) را تنظیم کند.
  PDF کاملاً در مرورگر با [pdf-lib](https://pdf-lib.js.org/) ساخته می‌شود: متن برداری و قابل انتخاب با فونت جاسازی‌شده، شکل‌دهی درست حروف، نیم‌فاصله و اعراب، و bidi برای عدد و انگلیسی وسط جملهٔ فارسی.
- دو حالت خروجی مدل: «متن ساده» (پیشنهادی، همان حالتی که مدل با آن ارزیابی شده) و «Markdown» آزمایشی برای عنوان‌ها و جدول‌ها.

### پیش‌نیاز کاربر

نسخهٔ جدید **Chrome** یا **Edge** روی کامپیوتر (ویندوز/مک/لینوکس) با WebGPU فعال. اگر WebGPU در دسترس نباشد، برنامه پیام روشنی نشان می‌دهد.
اجرای بدون کارت گرافیک (WASM) پشتیبانی نمی‌شود، چون نسخهٔ مرورگری بینا فقط برای WebGPU ساخته و آزموده شده (کرنل سفارشی ONNX Runtime برای دقت BF16).
روی موبایل به‌خاطر حافظهٔ گرافیکی ممکن است کار نکند.

## اجرای محلی

```bash
npm install
npm run dev          # build + سرور محلی روی http://127.0.0.1:8788
```

`npm run build` خروجی را در `dist/` می‌سازد. این دستور چند فایل کوچک اجرای بینا (worker، ONNX Runtime سفارشی، کد چیدمان و مجوزها) را از Hugging Face،
از یک revision ثابت، دانلود و با SHA-256 بررسی می‌کند. فایل‌های بزرگ مدل در build نیستند و مرورگر کاربر مستقیماً از Hugging Face می‌گیرد.

## برنامهٔ کامپیوتر (Windows، macOS، Linux)

برنامهٔ کامپیوتر هر سه مدل را مستقیم با **ONNX Runtime** اجرا می‌کند. مدل پیش‌فرض **Bina 0.4 Microscopy** است (حدود ۱۵ مگابایت، روی CPU، هر صفحه معمولاً یکی دو ثانیه؛ مجوز CC BY-NC 4.0، فقط غیرتجاری). مدل **Ketab OCR** (برای کتاب‌های چاپی، روی CPU؛ مجوز Apache-2.0) و مدل **Bina 0.4 Koochik** هم از منوی «مدل» قابل انتخاب‌اند (روی CPU و به‌صورت آزمایشی روی کارت گرافیک NVIDIA با CUDA؛ روی یک لپ‌تاپ با RTX 5070، سه خط متن با CPU در حدود ۷ ثانیه خوانده شد).

- دانلود از [Releases](https://github.com/ehsun-sh/Farsi_OCR/releases/latest)؛ نصب لازم ندارد:
  - Windows 10/11: `FarsiOCR-Windows.zip` را باز کنید و `FarsiOCR.exe` را اجرا کنید.
  - macOS 14+ (Apple Silicon): `FarsiOCR-macOS.zip` را باز کنید و `FarsiOCR.app` را بار اول با راست‌کلیک ← Open باز کنید (برنامه امضای اپل ندارد).
  - Linux x86-64: `tar -xzf FarsiOCR-Linux.tar.gz && ./FarsiOCR/FarsiOCR`
- بار اول، مدل انتخاب‌شده دانلود می‌شود: [Bina-0.4-Microscopy](https://huggingface.co/Reza2kn/Bina-0.4-Microscopy) (وزن‌ها و کد اجرای خود مدل، `microscopy.py`، بدون تغییر) یا [Ketab OCR](https://huggingface.co/iw4p/ketab-ocr) (حدود ۲۱۵ مگابایت) یا [Bina-0.4-Koochik-ONNX-INT4](https://huggingface.co/Reza2kn/Bina-0.4-Koochik-ONNX-INT4) (حدود ۷۴۰ مگابایت)، همه با نسخهٔ ثابت و بررسی هش، از Hugging Face در `%LOCALAPPDATA%\FarsiOCR` (ویندوز)، `~/Library/Application Support/FarsiOCR` (مک) یا `~/.local/share/FarsiOCR` (لینوکس) دانلود می‌شود.
- (فقط ویندوز) اجرا روی کارت NVIDIA فعلاً آزمایشی است و در تست ما از CPU کندتر بود. دکمهٔ «دانلود CUDA» کتابخانه‌های CUDA 13 و cuDNN 9 (حدود ۱٫۱ گیگابایت) را یک بار از بسته‌های رسمی NVIDIA در PyPI می‌گیرد. درایور NVIDIA باید به‌روز باشد (سری ۵۸۰ یا جدیدتر). اگر کارت گرافیک راه نیفتد، برنامه خودکار با CPU کار می‌کند.
- ورودی: عکس (PNG، JPG، WebP، TIFF…) و PDF. خروجی: Word، TXT و Markdown؛ مثل نسخهٔ وب.
- حالت خط فرمان هم دارد: `FarsiOCR.exe --ocr scan.pdf --out scan.docx --log run.log` (با `--model ketab` برای Ketab OCR، یا `--model koochik --device cpu` برای مدل بزرگ)

کد در پوشهٔ `desktop/` است (Python + PySide6). پیش‌پردازش تصویر (`preprocess.py`) پورت دقیق `preprocess.js` مدل است و خروجی‌اش با نسخهٔ وب بیت‌به‌بیت یکی است. هر سه نسخه را GitHub Actions (`.github/workflows/desktop.yml`) با PyInstaller می‌سازد و در Releases می‌گذارد. اجرای از روی کد:

```bash
cd desktop
pip install -r requirements.txt
python main.py
```

## استقرار روی Cloudflare

> **چرا یک Worker کوچک هم لازم است؟** Hugging Face به بعضی دامنه‌های میزبانی (مثل `*.workers.dev`) اجازهٔ دانلود مستقیم از مرورگر (CORS) نمی‌دهد.
> برای همین `worker/hf-proxy.js` فایل‌های مدل را سمت Cloudflare از Hugging Face می‌گیرد و از همان دامنهٔ سایت زیر مسیر `/hf/` تحویل می‌دهد
> (فقط همان نسخهٔ ثابت مدل؛ پراکسی باز نیست). Cloudflare این فایل‌ها را کش می‌کند. اگر پراکسی در دسترس نباشد، برنامه مستقیماً از Hugging Face دانلود می‌کند.

### روش ۱: Cloudflare Workers (پیشنهادی)

1. در داشبورد Cloudflare به **Workers & Pages → Create → Import a repository** بروید و این مخزن را انتخاب کنید.
2. تنظیمات:
   - **Project name:** `farsi-ocr` (باید با `name` در `wrangler.jsonc` یکی باشد)
   - **Build command:** `npm run build`
   - **Deploy command:** `npx wrangler deploy`
3. **Deploy**. سایت روی `https://farsi-ocr.<حساب-شما>.workers.dev` بالا می‌آید و با هر push به `main` به‌روز می‌شود.
   دامنهٔ شخصی را از **Settings → Domains & Routes** اضافه کنید.

از خط فرمان: `npm install && npm run build && npx wrangler deploy`

### روش ۲: Cloudflare Pages

**Workers & Pages → Create → Pages → Connect to Git**، با Build command `npm run build`، Build output directory `dist` و متغیر `NODE_VERSION=20`.
پوشهٔ `functions/` همان پراکسی `/hf/` را به‌صورت Pages Function فعال می‌کند.

### نکته‌ها

- Cloudflare حداکثر ۲۵ مگابایت برای هر فایل استاتیک اجازه می‌دهد؛ برای همین فایل `.wasm` اجرای ONNX (۲۹٫۵ مگابایت) و وزن‌های مدل از طریق `/hf/` (یا مستقیم از Hugging Face) بارگذاری می‌شوند.
- سایت باید روی **HTTPS** باشد. WebGPU روی HTTP کار نمی‌کند.
- فایل `src/_headers` هدرهای کش فایل‌های استاتیک را تنظیم می‌کند.

## ساختار

```
src/                 کد برنامه (HTML/CSS/JS بدون فریم‌ورک)
  app.js             رابط کاربری، خواندن PDF/عکس، صف پردازش
  bina-client.js     ارتباط با worker مدل و worker چیدمان
  exporters.js       ساخت TXT / Markdown و Word / EPUB از سند غنی
  richdoc.js         مدل سند غنی (بندها، عنوان‌ها، فهرست‌ها، شکست صفحه، قالب‌بندی متن، تنظیمات صفحه)
  export-pdf.js      ساخت PDF: bidi، شکستن سطرها، تراز و نوشتن گلیف‌های شکل‌داده‌شده
  editor.js          ویرایشگر سبک شبیه Word
  fonts.js           فهرست فونت‌های آزاد فارسی و بارگذاری تنبل آن‌ها
  zip.js             نوشتن ZIP بدون فشرده‌سازی برای EPUB
  config.js          revision ثابت مدل‌ها
  ketab-core.js      پورت JavaScript پیش‌پردازش و پس‌پردازش Ketab OCR (بدون ONNX Runtime، قابل تست در Node)
  ketab-runner.js    اجرای Ketab OCR روی یک صفحه (تشخیص خط ← خواندن ← ترتیب خواندن)
  ketab-worker.js    worker مرورگر برای Ketab OCR
scripts/test-ketab.mjs  تست ketab-core.js با خروجی‌های بستهٔ پایتونی ketab-ocr (npm test)
scripts/test-exporters.mjs  تست خروجی‌های Word، PDF و EPUB (npm test)
scripts/build.mjs    ساخت dist/ (کپی pdf.js و docx، دانلود و وصلهٔ فایل‌های اجرای بینا)
scripts/worker-prelude.js  کش‌کردن فایل‌های مدل و گزارش پیشرفت دانلود داخل worker
worker/              Cloudflare Worker: سرو dist/ و پراکسی /hf/ برای فایل‌های مدل
functions/hf/        همان پراکسی برای Cloudflare Pages
wrangler.jsonc       تنظیمات Worker
```

## مجوز و اعتبار (Credits & License)

- **مدل پیش‌فرض:** [Bina 0.4 Microscopy](https://huggingface.co/Reza2kn/Bina-0.4-Microscopy) از Reza2kn، مجوز
  [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) (فقط استفادهٔ غیرتجاری). فایل‌های
  [Bina-0.4-Microscopy-ONNX](https://huggingface.co/Reza2kn/Bina-0.4-Microscopy-ONNX) (revision `df8b1d9c`) هنگام build بدون تغییر در `dist/microscopy/` کپی می‌شوند.
- **مدل:** [Bina 0.4 Koochik](https://huggingface.co/Reza2kn/Bina-0.4-Koochik) از Reza2kn، بر پایهٔ NVIDIA Nemotron-3.5-Parse؛
  نسخهٔ مرورگری [Bina-0.4-Koochik-ONNX-WebGPU-INT4](https://huggingface.co/Reza2kn/Bina-0.4-Koochik-ONNX-WebGPU-INT4) (checkpoint 18,404).
  وزن‌ها و کد اجرای مدل تحت **OpenMDW-1.1** منتشر شده‌اند — Copyright (c) 2026 NVIDIA CORPORATION & AFFILIATES.
  OpenMDW-1.1 استفاده، تغییر و توزیع (حتی تجاری) را آزاد می‌گذارد، به این شرط که در هر توزیع متن مجوز و اطلاعیه‌های حق نشر حفظ شوند؛
  هیچ محدودیتی روی خروجی‌های مدل (متن‌های OCR شده) نمی‌گذارد. این پروژه متن مجوز را در `dist/bina/LICENSE` منتشر می‌کند و در پانویس سایت به آن لینک می‌دهد.
- **مدل Ketab OCR:** [ketab-ocr](https://github.com/iw4p/ketab-ocr) از iw4p، کد و وزن‌ها تحت مجوز **Apache-2.0** (متن مجوز در `dist/ketab/LICENSE.txt` و اطلاعیه در `dist/ketab/NOTICE.txt`).
  تشخیص خط با PaddleOCR PP-OCRv5 mobile (Apache-2.0). فایل‌های [iw4p/ketab-ocr](https://huggingface.co/iw4p/ketab-ocr) (revision `56b63168`) بدون تغییر استفاده می‌شوند؛
  پیش‌پردازش و پس‌پردازش کتابخانهٔ آن برای سایت به JavaScript برگردانده شده و برنامهٔ کامپیوتر خود کتابخانه را بدون تغییر اجرا می‌کند.
- **ONNX Runtime Web** (سفارشی‌شدهٔ بینا، MIT)، **@huggingface/tokenizers** (Apache-2.0)، **fast-png** (MIT): مجوزها همراه فایل‌های اجرا در `dist/bina/` منتشر می‌شوند.
- **pdf.js** (Apache-2.0)، **docx** (MIT)، **pdf-lib** (MIT) و **fontkit** (MIT): مجوزها در `dist/vendor/`.
- **فونت‌های خروجی:** وزیرمتن، ساحل، شبنم، صمیم و پرستو از صابر راستی‌کردار، با مجوز **SIL Open Font License 1.1**؛ فایل‌ها و متن مجوز هر کدام در `dist/fonts/<نام>/`.
- دقت گزارش‌شدهٔ مدل مربوط به مجموعهٔ ارزیابی خود سازنده است و برای هر ورودی تضمین نمی‌شود؛ متن خروجی را پیش از استفاده بازبینی کنید.
