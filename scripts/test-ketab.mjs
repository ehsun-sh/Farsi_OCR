// Checks the JavaScript port of Ketab OCR's processing (src/ketab-core.js)
// against outputs of the ketab-ocr Python package 1.3.0 (scripts/ketab-fixtures.json):
// bidi reading order, line reader input and DBNet line boxes. Run: npm test
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as core from '../src/ketab-core.js';

const fx = JSON.parse(readFileSync(new URL('./ketab-fixtures.json', import.meta.url), 'utf8'));

for (const [visual, logical, label] of fx.bidi) {
  assert.equal(core.logicalFromVisual(visual), logical, `logicalFromVisual(${JSON.stringify(visual)})`);
  assert.equal(core.visualLabel(visual, 1), label, `visualLabel(${JSON.stringify(visual)})`);
}

for (const r of fx.reader) {
  const x = core.readerInput({width: r.w, height: r.h, data: Uint8Array.from(r.data)});
  assert.equal(x.width, r.width);
  const sum = x.data.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - r.sum) < 0.01 * x.data.length / 255 + 1e-3 * r.sum, `reader input sum ${sum} vs ${r.sum}`);
}

for (const d of fx.dbnet) {
  const got = core.boxesFromMap(Float32Array.from(d.prob), d.w, d.h, d.W, d.H);
  assert.equal(got.length, d.boxes.length);
  const key = (b) => b[1] * 1e5 + b[0];
  const a = [...got].sort((p, q) => key(p) - key(q)), b = [...d.boxes].sort((p, q) => key(p) - key(q));
  // within one map pixel (OpenCV's minAreaRect can land a hair below a whole pixel, which pyclipper truncates)
  const tol = Math.max(d.W / d.w, d.H / d.h) + 1;
  a.forEach((box, i) => box.forEach((v, j) => assert.ok(Math.abs(v - b[i][j]) <= tol, `box ${box} vs ${b[i]}`)));
}

// reading order: two columns read right column first; a couplet row on one line
// (prose rows that don't rhyme are columns; rows that rhyme are couplets)
const boxes = [[520, 100, 900, 130], [520, 160, 900, 190], [520, 220, 900, 250], [100, 100, 480, 130], [100, 160, 480, 190], [100, 220, 480, 250]];
assert.equal(core.pageText(boxes, ['کتاب', 'خانه', 'درس', 'مرد', 'سیب', 'آب'], 1000, 1400), 'کتاب\nخانه\nدرس\nمرد\nسیب\nآب');
const verse = [[560, 100, 900, 130], [100, 100, 440, 130], [560, 160, 900, 190], [100, 160, 440, 190], [560, 220, 900, 250], [100, 220, 440, 250]];
assert.equal(core.pageText(verse, ['دل', 'گل', 'سر', 'در', 'جان', 'نان'], 1000, 1400), 'دل\tگل\nسر\tدر\nجان\tنان');

// metadata straight from protobuf bytes: ModelProto.metadata_props (field 14) = {key: 'k', value: 'v'}
assert.deepEqual(core.onnxMetadata(Uint8Array.from([0x08, 0x09, 0x72, 0x06, 0x0a, 0x01, 0x6b, 0x12, 0x01, 0x76])), {k: 'v'});

console.log(`ketab-core: ${fx.bidi.length} bidi, ${fx.reader.length} reader, ${fx.dbnet.length} DBNet cases OK`);
