// Tests for the benchmark scoring (src/bench-metrics.js).
import assert from 'node:assert/strict';
import {accuracyScore, alignChars, comparePage, editDistance, normalizeText, scoreResult, speedScore} from '../src/bench-metrics.js';

// Normalization: differences that are not reading errors.
assert.equal(normalizeText('علي كتاب'), 'علی کتاب');
assert.equal(normalizeText('سال ۱۴۰۳ و ٢٠٢٤'), 'سال 1403 و 2024');
assert.equal(normalizeText('می‌خواهم'), 'می خواهم');
assert.equal(normalizeText('خانۀ  من\n\tو'), 'خانه من و');
assert.equal(normalizeText('خانهٔ من'), 'خانه من');
assert.equal(normalizeText('بِسْمِ اللّهِ'), 'بسم الله');
assert.equal(normalizeText('آمد و رفت'), 'آمد و رفت'); // alef madda stays
assert.equal(normalizeText('مسئله، مؤمن؟ «بله»'), 'مسئله, مؤمن? "بله"');
assert.equal(normalizeText('سلام ، دنیا .'), 'سلام, دنیا.');
assert.equal(normalizeText('ﻻ'), 'لا'); // presentation forms
assert.equal(normalizeText('کـــتاب'), 'کتاب');
assert.equal(normalizeText('‏متن‎'), 'متن');

// Edit distance
assert.equal(editDistance([...'kitten'], [...'sitting']), 3);
assert.equal(editDistance([], [...'abc']), 3);
assert.equal(editDistance([...'abc'], [...'abc']), 0);

// One page
let c = comparePage('من به خانه رفتم', 'من به خانه رفتم');
assert.deepEqual(c, {charErrors: 0, chars: 15, wordErrors: 0, words: 4});
c = comparePage('من به خانه رفتم', 'من ب خانه رفتم');
assert.equal(c.charErrors, 1); assert.equal(c.wordErrors, 1);
c = comparePage('علي مي‌رود', 'علی می رود'); // only normalization differences
assert.equal(c.charErrors, 0); assert.equal(c.wordErrors, 0);
c = comparePage('سطر اول\nسطر دوم', 'سطر اول سطر دوم'); // line breaks do not count
assert.equal(c.charErrors, 0);

// Alignment for the diff view
const ops = alignChars('سلام', 'سام');
assert.deepEqual(ops.map((o) => o.op), ['same', 'del', 'same', 'same']);
assert.equal(alignChars('ab', 'abc').at(-1).op, 'ins');

// Scores
assert.equal(accuracyScore(0), 100);
assert.equal(accuracyScore(0.1).toFixed(6), '90.000000');
assert.equal(accuracyScore(1.5), 0);
assert.equal(speedScore(0.5), 100);
assert.equal(speedScore(1), 100);
assert.equal(Math.round(speedScore(10)), 50);
assert.equal(speedScore(100), 0);
assert.equal(speedScore(500), 0);

// A whole result
const categories = [{id: 'a', title: 'A'}, {id: 'b', title: 'B'}, {id: 'empty', title: 'E'}];
const samples = [
  {category: 'a', id: '1', truth: 'سلام دنیا'},     // 9 chars
  {category: 'a', id: '2', truth: 'کتاب خوب'},      // 8 chars
  {category: 'b', id: '1', truth: 'دست خط'},
  {category: 'b', id: 'x', truth: null},           // no ground truth: ignored
];
const result = {pages: [
  {category: 'a', sample: '1', seconds: [1, 3, 2], text: 'سلام دنیا'},
  {category: 'a', sample: '2', seconds: [4, 4, 4], text: 'کتاب خوت'},
  {category: 'b', sample: '1', seconds: [10], text: ''},
]};
const s = scoreResult(result, samples, categories, {accuracyWeight: 0.7, speedWeight: 0.3, fastSeconds: 1, slowSeconds: 100});
assert.equal(s.categories.a.cer, 1 / 17); // errors summed over pages / chars summed
assert.equal(s.categories.a.secondsPerPage, 3); // mean of per-page medians (2 and 4)
assert.equal(s.categories.b.cer, 1);
assert.equal(s.categories.b.accuracy, 0);
assert.equal(Math.round(s.categories.b.score), 15); // 0.7*0 + 0.3*50
assert.ok(!('empty' in s.categories));
assert.equal(s.complete, true);
assert.equal(s.overall, (s.categories.a.score + s.categories.b.score) / 2);
const partial = scoreResult({pages: result.pages.slice(0, 1)}, samples, categories);
assert.equal(partial.complete, false);
assert.equal(partial.categories.a.missing, 1);
assert.equal(partial.categories.b.score, undefined);

console.log('bench tests: OK');
