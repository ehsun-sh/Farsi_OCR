// Prints the benchmark table from benchmark/ (samples, ground truth, saved results)
// and lists problems with the sample files.
//   npm run bench:report [-- extra-result.json ...]
import {readFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DEFAULT_SCORING, scoreResult} from '../src/bench-metrics.js';
import {loadBenchmark} from './bench-data.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const bench = await loadBenchmark(root);
for (const file of process.argv.slice(2)) bench.results.push({...JSON.parse(await readFile(file, 'utf8')), file: basename(file)});

for (const p of bench.problems) console.log('! ' + p);
const cats = bench.categories.filter((c) => bench.samples.some((s) => s.category === c.id && s.truth != null));
console.log(`${bench.samples.length} sample pages: ` + bench.categories.map((c) => `${c.id} ${bench.samples.filter((s) => s.category === c.id).length}`).join(', '));
if (!cats.length) { console.log('No sample pages with ground truth yet.'); process.exit(0); }

const scoring = {...DEFAULT_SCORING, ...bench.scoring};
const rows = bench.results.map((r) => ({r, s: scoreResult(r, bench.samples, cats, scoring)}))
  .sort((a, b) => (b.s.overall ?? -1) - (a.s.overall ?? -1));
const pad = (x, n) => String(x).padEnd(n);
console.log('\n' + pad('model', 34) + cats.map((c) => pad(c.id, 26)).join('') + 'overall');
for (const {r, s} of rows) {
  const name = `${r.label || r.model} (${r.runtime}${r.machine?.name ? ', ' + r.machine.name : ''})`;
  console.log(pad(name.slice(0, 33), 34) + cats.map((c) => {
    const x = s.categories[c.id];
    return pad(x?.score == null ? '-' : `${x.score.toFixed(0)} cer ${(x.cer * 100).toFixed(1)}% ${x.secondsPerPage.toFixed(1)}s`, 26);
  }).join('') + (s.overall == null ? '-' : s.overall.toFixed(1)) + (s.complete ? '' : ' (incomplete)'));
}
