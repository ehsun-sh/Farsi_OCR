// Ketab OCR page reader on ONNX Runtime (onnxruntime-web in the browser; any
// object with the same InferenceSession/Tensor API works, e.g. onnxruntime-node).
//   page image -> PP-OCRv5 line boxes -> Ketab reader (v8) per line -> reading order -> text
import {batchTensor, batches, boxesFromMap, ctcDecode, detectorInput, lineCrop, logicalFromVisual,
  onnxMetadata, pageText, pyStrip, readerInput, rgbaToGray, LINE_HEIGHT} from './ketab-core.js';

export class KetabOCR {
  // load(name) -> Uint8Array of a model file (name as in the model repo, e.g. 'models/v8.onnx').
  static async create(ort, {load, reader = 'models/v8.onnx', lines = 'book/lines.onnx', executionProviders = ['wasm']}) {
    const [readerBytes, linesBytes] = await Promise.all([load(reader), load(lines)]);
    const meta = onnxMetadata(readerBytes);
    if (!meta.alphabet) throw new Error('The Ketab reader model has no alphabet');
    const options = {executionProviders, graphOptimizationLevel: 'all'};
    const [readerSession, linesSession] = await Promise.all([
      ort.InferenceSession.create(readerBytes, options),
      ort.InferenceSession.create(linesBytes, options),
    ]);
    return new KetabOCR(ort, readerSession, linesSession, JSON.parse(meta.alphabet), +meta.line_height || LINE_HEIGHT, meta.version);
  }

  constructor(ort, readerSession, linesSession, alphabet, lineHeight, version) {
    Object.assign(this, {ort, readerSession, linesSession, alphabet, lineHeight, version});
  }

  async detect(gray) {
    const input = detectorInput(gray);
    const feeds = {[this.linesSession.inputNames[0]]: new this.ort.Tensor('float32', input.data, input.dims)};
    const out = await this.linesSession.run(feeds);
    const prob = out[this.linesSession.outputNames[0]];
    const [, , mh, mw] = prob.dims;
    return boxesFromMap(prob.data, mw, mh, gray.width, gray.height);
  }

  // Gray line images -> [{text, visual, confidence}]
  async readLines(images) {
    const inputs = images.map((img) => readerInput(img, this.lineHeight));
    const results = new Array(inputs.length);
    for (const batch of batches(inputs.map((x) => x.width))) {
      const t = batchTensor(batch.map((i) => inputs[i]), this.lineHeight);
      const out = await this.readerSession.run({
        image: new this.ort.Tensor('float32', t.data, t.dims),
        widths: new this.ort.Tensor('int64', BigInt64Array.from(t.widths, BigInt), [t.widths.length]),
      });
      const logprobs = out.logprobs, lengths = out.lengths.data;
      const [, steps, classes] = logprobs.dims;
      batch.forEach((i, row) => {
        const {visual, confidence} = ctcDecode(logprobs.data, Number(lengths[row]), classes, this.alphabet, row * steps * classes);
        const v = pyStrip(visual);
        results[i] = {text: pyStrip(logicalFromVisual(v)), visual: v, confidence};
      });
    }
    return results;
  }

  // rgba: {width, height, data} (canvas ImageData). Returns {text, lines: [{box, text, confidence}]}.
  async run(rgba) {
    const gray = rgbaToGray(rgba);
    const boxes = await this.detect(gray);
    const reads = boxes.length ? await this.readLines(boxes.map((b) => lineCrop(gray, b))) : [];
    const texts = reads.map((r) => r.text);
    return {
      text: pageText(boxes, texts, gray.width, gray.height),
      lines: boxes.map((box, i) => ({box, text: texts[i], confidence: reads[i].confidence})),
    };
  }
}
