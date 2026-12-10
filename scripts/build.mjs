// Build the static site into dist/.
//
// 1. Copies our own app (src/) into dist/.
// 2. Copies pdf.js and docx from node_modules into dist/vendor/.
// 3. Downloads Bina 0.4 Microscopy and Ketab OCR (small ONNX models, pinned revisions, hash-checked)
//    into dist/microscopy/ and dist/ketab/.
// 4. Downloads the small browser runtime files of the Bina model from Hugging Face
//    (pinned to one revision, checked by SHA-256), patches the worker so that it
//    can be hosted on Cloudflare Pages, and writes them into dist/bina/.
//
// The model weights (~770 MB) are NOT copied: the visitor's browser downloads
// them straight from Hugging Face the first time and keeps them in Cache Storage.

import {execSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadBenchmark} from './bench-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const nm = join(root, 'node_modules');

// Keep in sync with src/config.js
const BINA_REPO = 'Reza2kn/Bina-0.4-Koochik-ONNX-WebGPU-INT4';
const BINA_REVISION = 'a4f59f1c659435721a65aa0d881c9a5cd7bfe7ee';
const BINA_RESOLVE = `https://huggingface.co/${BINA_REPO}/resolve/${BINA_REVISION}/`;

// Files served from our own origin (module scripts must be same-origin and
// Hugging Face serves .js/.mjs as text/plain). Hashes pin the exact bytes.
const BINA_FILES = {
  'resident/inference-worker.js': 'd08507dbbe693b55f36ccc11ec227a8d5a6a1a35f78365bc9dafc7d50a356534',
  'custom-runtime/ort.jsep-bina.mjs': '6513d64ef40a4ddf3a27717895e5a11a01e71e444ac77f7a2f20d83db5c15ddc',
  'ort/ort-wasm-simd-threaded.jsep.mjs': '7838b4b2e77d6f1a739cd0de800e7f18a089328b365e6af4d416a88a94fd7fd3',
  'layout.mjs': '8527434a335f407573ba91a24cdf7ad6b1d524fff1f5e3517f97794ca3a056f3',
  // License and notices that must travel with any redistribution (OpenMDW-1.1).
  'LICENSE': '3375384ee1050a54d69c98c74d6499841166cd7db823ed90358f430df8c39856',
  'licenses/@huggingface-tokenizers-LICENSE': 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4',
  'licenses/fast-png-LICENSE': '47ec9747cf2c470a505fcb20f3ec2ff2e60ea4febaf2e1e7041a24fc369fac3c',
  'custom-runtime/ONNXRUNTIME-LICENSE': '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
  'custom-runtime/build-receipt.json': '1346f45327810a22cda6d7232f2a3a39a5c007875262a33bc032237b3e9d4c8c',
};

// The ONNX Runtime .wasm is 29.5 MB, above Cloudflare's 25 MiB per-file asset
// limit, so the worker loads it from Hugging Face (directly or through the /hf/
// proxy; worker-prelude.js sets self.__BINA_RESOLVE) instead of from /ort/.
const WORKER_PATCHES = [
  [
    'ort = await import("/custom-runtime/ort.jsep-bina.mjs");\n  ort.env.wasm.wasmPaths = "/ort/";\n  ort.env.wasm.numThreads = 2;',
    'ort = await import("/bina/custom-runtime/ort.jsep-bina.mjs");\n' +
      '  ort.env.wasm.wasmPaths = { mjs: new URL("/bina/ort/ort-wasm-simd-threaded.jsep.mjs", self.location.href).href, wasm: self.__BINA_RESOLVE + "ort/ort-wasm-simd-threaded.jsep.wasm" };\n' +
      '  ort.env.wasm.numThreads = self.crossOriginIsolated ? 2 : 1;',
  ],
];

// Bina 0.4 Microscopy (Reza2kn, CC BY-NC 4.0): browser runtime and weights,
// copied unmodified into dist/microscopy/<revision>/ (all files are small).
// Keep in sync with src/config.js. Hashes: sha256 for weights, git blob sha1 for text files.
const MICRO_REPO = 'Reza2kn/Bina-0.4-Microscopy-ONNX';
const MICRO_REVISION = 'df8b1d9cee88e0d735016de2db732b62bee11889';
const MICRO_RESOLVE = `https://huggingface.co/${MICRO_REPO}/resolve/${MICRO_REVISION}/`;
const MICRO_FILES = {
  'microscopy.js': 'git:44d854cfa565d4099fab0a63ca7aa94c38b9cc50',
  'vocab.json': 'git:a7b47cb32bc04ac4a868582886e93f619555f723',
  'vocab_bidi.json': 'git:0e85e32b6d7b48634b193dfbe21cf9f1ee1610b1',
  'README.md': 'git:113eff5abb50b697f8669f0e5885d7511056e086',
  'det_main.onnx': '7e7c165543674861b21d38fe69705ad4ca651cdc068cf28ca1fbf8a93cade48b',
  'det_print.onnx': '1dc6aea3a33db941c0cb991d9820dc81cdbd3e8807aa9ef5a4b9b60d207bd8ff',
  'reader.int8.onnx': '6f63a4f371541961c46afe32a7887ff73d173458187eca2971bfd80a06c308e2',
};
const MICRO_NOTICE = `Bina 0.4 Microscopy by Reza2kn
https://huggingface.co/Reza2kn/Bina-0.4-Microscopy
Browser runtime and weights: https://huggingface.co/${MICRO_REPO} (revision ${MICRO_REVISION})

Licensed under the Creative Commons Attribution-NonCommercial 4.0 International
license (CC BY-NC 4.0): https://creativecommons.org/licenses/by-nc/4.0/
Non-commercial use only. The files in this folder are redistributed unmodified.
Farsi OCR is a free, non-commercial site.
`;

// Ketab OCR (iw4p, Apache-2.0): line detector and reader, copied unmodified into
// dist/ketab/<revision>/ (Ketab's LICENSE and NOTICE live in src/ketab/).
// Keep in sync with src/config.js.
const KETAB_REPO = 'iw4p/ketab-ocr';
const KETAB_REVISION = '56b6316847cb2594c9be07677fb039246844dbb7';
const KETAB_RESOLVE = `https://huggingface.co/${KETAB_REPO}/resolve/${KETAB_REVISION}/`;
const KETAB_FILES = {
  'README.md': 'git:4e5833892985ef7fbac4132d4d85a1f258de0d1e',
  'book/lines.onnx': '6e58ad7b36ebe196f8dfabc26bb5a47e2dde247d8aba0c084149a00ef67af85e',
  'models/v8.onnx': '7ed63e8285d0fb311de0803cbcb6275e6320f659362fcd9e37d34ccc599ad3c1',
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const gitBlobSha1 = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');

async function download(path, hash, resolve = BINA_RESOLVE) {
  const git = hash.startsWith('git:');
  const expected = git ? hash.slice(4) : hash;
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(resolve + path);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buf = Buffer.from(await response.arrayBuffer());
      const got = git ? gitBlobSha1(buf) : sha256(buf);
      if (got !== expected) throw new Error(`Hash mismatch for ${path}: ${got}`);
      return buf;
    } catch (error) {
      if (attempt >= 4) throw new Error(`Could not download ${path} from Hugging Face: ${error.message}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

async function put(rel, data) {
  const file = join(dist, rel);
  await mkdir(dirname(file), {recursive: true});
  await writeFile(file, data);
}

await rm(dist, {recursive: true, force: true});
await cp(join(root, 'src'), dist, {recursive: true});

// --- version stamp ----------------------------------------------------------
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
let commit = [process.env.WORKERS_CI_COMMIT_SHA, process.env.CF_PAGES_COMMIT_SHA].find((v) => /^[0-9a-f]{7,40}$/i.test(v || '')) || '';
if (!commit) {
  try { commit = execSync('git rev-parse HEAD', {cwd: root}).toString().trim(); } catch { commit = 'local'; }
}
const shortCommit = commit.slice(0, 7);
const buildDate = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const version = {version: pkg.version, commit, buildDate};
await writeFile(join(dist, 'version.json'), JSON.stringify(version, null, 2) + '\n');
for (const page of ['index.html', 'benchmark.html', 'licenses.html']) {
const indexFile = join(dist, page);
await writeFile(indexFile, (await readFile(indexFile, 'utf8'))
  .replaceAll('__APP_VERSION__', pkg.version)
  .replaceAll('__APP_COMMIT__', shortCommit)
  .replaceAll('__APP_BUILD_DATE__', buildDate)
  .replaceAll('__APP_BUILD_TITLE__', `commit ${shortCommit}, built ${buildDate}`));
}
console.log(`Farsi OCR v${pkg.version} (${shortCommit})`);

// --- vendor libraries -------------------------------------------------------
const pdfjs = join(nm, 'pdfjs-dist');
await cp(join(pdfjs, 'build/pdf.min.mjs'), join(dist, 'vendor/pdfjs/pdf.min.mjs'));
await cp(join(pdfjs, 'build/pdf.worker.min.mjs'), join(dist, 'vendor/pdfjs/pdf.worker.min.mjs'));
await cp(join(pdfjs, 'cmaps'), join(dist, 'vendor/pdfjs/cmaps'), {recursive: true});
await cp(join(pdfjs, 'standard_fonts'), join(dist, 'vendor/pdfjs/standard_fonts'), {recursive: true});
await cp(join(pdfjs, 'wasm'), join(dist, 'vendor/pdfjs/wasm'), {recursive: true});
await cp(join(pdfjs, 'LICENSE'), join(dist, 'vendor/pdfjs/LICENSE'));
await cp(join(nm, 'docx/dist/index.iife.js'), join(dist, 'vendor/docx/docx.iife.js'));
await cp(join(nm, 'docx/LICENSE'), join(dist, 'vendor/docx/LICENSE'));
// pdf-lib + fontkit for the PDF export (loaded only when a PDF is saved).
await cp(join(nm, 'pdf-lib/dist/pdf-lib.min.js'), join(dist, 'vendor/pdf-lib/pdf-lib.min.js'));
await cp(join(nm, 'pdf-lib/LICENSE.md'), join(dist, 'vendor/pdf-lib/LICENSE.md'));
await cp(join(nm, '@pdf-lib/fontkit/dist/fontkit.umd.min.js'), join(dist, 'vendor/pdf-lib/fontkit.umd.min.js'));
await put('vendor/pdf-lib/FONTKIT-LICENSE.txt', `@pdf-lib/fontkit ${JSON.parse(await readFile(join(nm, '@pdf-lib/fontkit/package.json'), 'utf8')).version}
https://github.com/Hopding/fontkit (a fork of https://github.com/foliojs/fontkit by Devon Govett)
License: MIT
`);
// Open Persian fonts (SIL OFL 1.1) for the editor and the rich exports; each
// lives in fonts/<id>/ with its license. Loaded only on demand (src/fonts.js).
const FONT_FILES = {
  vazirmatn: ['vazirmatn/fonts/ttf/Vazirmatn-Regular.ttf', 'vazirmatn/fonts/ttf/Vazirmatn-Bold.ttf', 'vazirmatn/OFL.txt'],
  sahel: ['sahel-font/dist/Sahel.ttf', 'sahel-font/dist/Sahel-Bold.ttf', 'sahel-font/LICENSE'],
  shabnam: ['shabnam-font/dist/Shabnam.ttf', 'shabnam-font/dist/Shabnam-Bold.ttf', 'shabnam-font/LICENSE'],
  samim: ['samim-font/dist/Samim.ttf', 'samim-font/dist/Samim-Bold.ttf', 'samim-font/LICENSE'],
  parastoo: ['parastoo-font/dist/Parastoo.ttf', 'parastoo-font/dist/Parastoo-Bold.ttf', 'parastoo-font/LICENSE'],
};
for (const [id, [regular, bold, license]] of Object.entries(FONT_FILES)) {
  for (const f of [regular, bold]) await cp(join(nm, f), join(dist, 'fonts', id, basename(f)));
  await cp(join(nm, license), join(dist, 'fonts', id, 'OFL.txt'));
}
// ONNX Runtime Web (CPU/WASM build) for Bina 0.4 Microscopy.
const ortDist = join(nm, 'onnxruntime-web/dist');
for (const f of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  await cp(join(ortDist, f), join(dist, 'vendor/ort', f));
}
await put('microscopy/NOTICE.txt', MICRO_NOTICE);

// --- benchmark --------------------------------------------------------------
// Sample pages are copied as they are; ground truth and saved results go into
// one manifest that benchmark.html reads.
const bench = await loadBenchmark(root);
await cp(join(root, 'benchmark/samples'), join(dist, 'benchmark/samples'), {recursive: true, filter: (p) => !/\.(txt|md)$|[\\/]\.[^\\/]*$/.test(p)});
await put('benchmark/manifest.json', JSON.stringify({...bench, problems: undefined}) + '\n');
for (const p of bench.problems) console.warn('benchmark: ' + p);
console.log(`benchmark: ${bench.samples.length} sample pages, ${bench.results.length} saved results`);

// --- Bina runtime -----------------------------------------------------------
if (process.env.BINA_SKIP_DOWNLOAD) {
  console.warn('BINA_SKIP_DOWNLOAD is set: dist/bina/ was not created (UI-only build, OCR will not work).');
  process.exit(0);
}
for (const [path, hash] of Object.entries(MICRO_FILES)) {
  const buf = await download(path, hash, MICRO_RESOLVE);
  await put(`microscopy/${MICRO_REVISION.slice(0, 8)}/${path}`, buf);
  console.log('microscopy/' + path);
}
await put(`microscopy/${MICRO_REVISION.slice(0, 8)}/NOTICE.txt`, MICRO_NOTICE);

for (const [path, hash] of Object.entries(KETAB_FILES)) {
  await put(`ketab/${KETAB_REVISION.slice(0, 8)}/${path}`, await download(path, hash, KETAB_RESOLVE));
  console.log('ketab/' + path);
}

for (const [path, hash] of Object.entries(BINA_FILES)) {
  let buf = await download(path, hash);
  if (path === 'resident/inference-worker.js') {
    let text = buf.toString('utf8');
    for (const [from, to] of WORKER_PATCHES) {
      const count = text.split(from).length - 1;
      if (count !== 1) throw new Error(`Worker patch target found ${count} times (expected 1)`);
      text = text.replace(from, () => to);
    }
    // Prepend a fetch wrapper: caches model files in Cache Storage and reports
    // download progress to the page.
    const prelude = await readFile(join(root, 'scripts/worker-prelude.js'), 'utf8');
    buf = Buffer.from(prelude + '\n' + text, 'utf8');
  }
  await put('bina/' + path, buf);
  // onnxruntime-web's npm package has no LICENSE file; it is the same MIT license.
  if (path === 'custom-runtime/ONNXRUNTIME-LICENSE') await put('vendor/ort/LICENSE', buf);
  console.log('bina/' + path);
}

console.log('Built into dist/');
