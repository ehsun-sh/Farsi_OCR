// Reads benchmark/ (categories, sample pages with ground truth, saved results).
// Used by scripts/build.mjs (writes dist/benchmark/manifest.json for the site)
// and scripts/bench-report.mjs.
import {readdir, readFile} from 'node:fs/promises';
import {extname, join} from 'node:path';

export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];

const exists = (p) => readdir(p).then(() => true, () => false);

export async function loadBenchmark(root) {
  const dir = join(root, 'benchmark');
  const config = JSON.parse(await readFile(join(dir, 'benchmark.json'), 'utf8'));
  const categories = [...config.categories];
  const problems = [];
  const samples = [];
  const samplesDir = join(dir, 'samples');
  const folders = (await exists(samplesDir)) ? (await readdir(samplesDir, {withFileTypes: true})).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
  for (const folder of folders) {
    if (!categories.some((c) => c.id === folder)) categories.push({id: folder, title: folder});
    const files = (await readdir(join(samplesDir, folder))).sort();
    const texts = new Set(files.filter((f) => extname(f).toLowerCase() === '.txt').map((f) => f.slice(0, -4)));
    for (const file of files) {
      const ext = extname(file).toLowerCase();
      if (file.startsWith('.') || ext === '.txt' || ext === '.md') continue;
      if (!IMAGE_EXTS.includes(ext)) { problems.push(`${folder}/${file}: فرمت پشتیبانی نمی‌شود (فقط ${IMAGE_EXTS.join(' ')})`); continue; }
      const id = file.slice(0, -ext.length);
      let truth = null;
      if (texts.has(id)) truth = (await readFile(join(samplesDir, folder, id + '.txt'), 'utf8')).replace(/^﻿/, '');
      else problems.push(`${folder}/${file}: فایل متن درست (${id}.txt) پیدا نشد`);
      samples.push({category: folder, id, image: `benchmark/samples/${encodeURIComponent(folder)}/${encodeURIComponent(file)}`, truth});
      texts.delete(id);
    }
    for (const id of texts) problems.push(`${folder}/${id}.txt: تصویری با همین نام پیدا نشد`);
  }
  const results = [];
  const resultsDir = join(dir, 'results');
  if (await exists(resultsDir)) {
    for (const file of (await readdir(resultsDir)).sort()) {
      if (!file.endsWith('.json')) continue;
      try {
        const r = JSON.parse(await readFile(join(resultsDir, file), 'utf8'));
        if (!Array.isArray(r.pages)) throw new Error('pages is missing');
        results.push({...r, file});
      } catch (error) {
        problems.push(`results/${file}: ${error.message}`);
      }
    }
  }
  return {categories, scoring: config.scoring, runs: config.runs, samples, results, problems};
}
