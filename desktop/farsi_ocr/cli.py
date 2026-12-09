"""Command-line mode (also used for testing the Windows build).

  FarsiOCR.exe --check report.txt
  FarsiOCR.exe --ocr scan.pdf photo.jpg --out result.docx [--model microscopy|ketab|koochik]
               [--device cpu|cuda|auto] [--mode text|markdown] [--pages 1-3] [--download] [--log run.log]
  FarsiOCR.exe --bench benchmark --model ketab [--runs 3] [--machine "my laptop"] [--out result.json] [--log run.log]
  (--device and --mode apply to the Koochik model only.)

--bench reads every sample page in <folder>/<category>/<page>.png|.jpg (or <folder>/samples/...), one warm-up
read first, then each page --runs times, and writes a result file (JSON) to add on the site's benchmark page
or to commit in benchmark/results/. Model loading is timed separately from the pages.
"""
import argparse
import datetime
import json
import os
import pathlib
import platform
import sys
import time

from . import __version__, downloads, exporters


def _writer(path):
    stream = open(path, 'a', encoding='utf-8') if path else (sys.stderr or open('farsi-ocr.log', 'a', encoding='utf-8'))

    def log(*parts):
        stream.write(' '.join(str(p) for p in parts) + '\n')
        stream.flush()
    return log


def check(report):
    lines = [f'FarsiOCR {__version__}', f'python {sys.version}', f'platform {platform.platform()}']
    try:
        import onnxruntime as ort
        lines.append(f'onnxruntime {ort.__version__} providers={ort.get_available_providers()}')
        import numpy, tokenizers, PIL, pypdfium2, docx, cv2, rapidfuzz  # noqa: F401
        lines.append(f'opencv {cv2.__version__} rapidfuzz {rapidfuzz.__version__}')
        from . import micro  # noqa: F401
        import ketab_ocr
        from ketab_ocr.book import analyze, convert  # noqa: F401
        from . import ketab
        lines.append(f'ketab-ocr {ketab_ocr.__version__}')
        from ketab_ocr.book.page import Line, Page
        from ketab_ocr.book.roles import Role
        sample = Page('p', 100, 100, [Line((0, 0, 1, 1), 'سر', 'سر', Role.HEADER), Line((0, 0, 1, 1), 'الف', 'فلا'),
                                      Line((0, 0, 1, 1), 'ب', 'ب', Role.POETRY, True), Line((0, 0, 1, 1), 'پ', 'پ', Role.POETRY)],
                      [0, 1, 2, 3], [(2, 3)], [])
        assert ketab.page_text(sample) == 'الف\n\nب\tپ', ketab.page_text(sample)
        from PySide6 import __version__ as qt
        lines.append(f'numpy {numpy.__version__} tokenizers {tokenizers.__version__} pillow {PIL.__version__} pyside6 {qt}')
        from . import engine, layout, preprocess  # noqa: F401
        import numpy as np
        rgb = np.full((300, 900, 3), 255, np.uint8)
        rgb[100:120, 50:850] = 0
        lines.append(f'layout blocks {layout.blocks(rgb)}')
        pre = preprocess.process_pixels(rgb, {'image_mean': [.5] * 3, 'image_std': [.5] * 3})
        lines.append(f"preprocess grid {pre['rows']}x{pre['cols']}")
        lines.append(f'nvidia driver {downloads.has_nvidia_gpu()} model_ready {downloads.model_ready()} '
                     f'micro_ready {downloads.micro_ready()} ketab_ready {downloads.ketab_ready()} cuda_ready {downloads.cuda_ready()}')
        lines.append('OK')
        code = 0
    except Exception as error:
        import traceback
        lines.append('FAILED ' + repr(error))
        lines.append(traceback.format_exc())
        code = 1
    pathlib.Path(report).write_text('\n'.join(lines) + '\n', encoding='utf-8')
    return code


def main(argv):
    p = argparse.ArgumentParser(prog='FarsiOCR')
    p.add_argument('--check')
    p.add_argument('--ocr', nargs='+')
    p.add_argument('--model', default='microscopy', choices=['microscopy', 'ketab', 'koochik'])
    p.add_argument('--out')
    p.add_argument('--device', default='cpu', choices=['auto', 'cpu', 'cuda'])
    p.add_argument('--mode', default='text', choices=['text', 'markdown'])
    p.add_argument('--pages', default='')
    p.add_argument('--pdf-width', type=int, default=1240)
    p.add_argument('--download', action='store_true', help='download the model (and CUDA libraries if --device cuda)')
    p.add_argument('--log')
    p.add_argument('--bench', help='folder of benchmark sample pages')
    p.add_argument('--runs', type=int, default=3)
    p.add_argument('--machine', default='', help='hardware name shown in the benchmark table')
    a = p.parse_args(argv)
    if a.check:
        return check(a.check)
    log = _writer(a.log)
    if a.bench:
        try:
            return bench(a, log)
        except Exception:
            import traceback
            log('FAILED\n' + traceback.format_exc())
            return 1
    if a.model in ('microscopy', 'ketab'):
        try:
            return run_page_model(a, log)
        except Exception:
            import traceback
            log('FAILED\n' + traceback.format_exc())
            return 1
    if a.download or not downloads.model_ready():
        log('checking/downloading the model')
        last = [0]

        def progress(done, total):
            if done - last[0] > 50e6 or done == total:
                last[0] = done
                log(f'download/verify {done / 1e6:.0f}/{total / 1e6:.0f} MB')
        downloads.download_model(progress)
        if a.device == 'cuda' and not downloads.cuda_ready():
            downloads.download_cuda(progress)
    from . import layout
    from .documents import Document
    from .engine import Engine
    tick = time.monotonic()
    cuda = str(downloads.cuda_dir()) if downloads.cuda_ready() else None
    engine = Engine(downloads.model_dir(), device=a.device, cuda_dir=cuda, log=log)
    log(f'engine ready on {engine.device} in {time.monotonic() - tick:.1f}s' + (f' (fallback: {engine.fallback_reason})' if engine.fallback_reason else ''))
    docs = []
    for path in a.ocr:
        doc = Document(path)
        pages = []
        for number in doc.page_numbers(a.pages):
            t = time.monotonic()
            rgb = doc.render(number, a.pdf_width)
            texts = []
            blocks = layout.blocks(rgb)
            for block in blocks:
                x0, y0, x1, y1 = block['bbox']
                bt = time.monotonic()
                result = engine.transcribe(rgb[y0:y1, x0:x1], a.mode)
                log(f'  block {block["bbox"]} patches={block["patches"]} tokens={result["tokens"]} {time.monotonic() - bt:.1f}s')
                if result['text']:
                    texts.append(result['text'])
            pages.append({'number': number, 'text': '\n\n'.join(texts)})
            log(f'{doc.name} page {number}: {len(blocks)} blocks, {time.monotonic() - t:.1f}s')
        docs.append({'name': doc.name, 'is_pdf': doc.is_pdf, 'mode': a.mode, 'pages': pages})
    return write_output(a, docs, log, tick, engine.device)


def run_page_model(a, log):
    """Bina 0.4 Microscopy or Ketab OCR: whole pages on the CPU."""
    ready, download = {'microscopy': (downloads.micro_ready, downloads.download_micro),
                       'ketab': (downloads.ketab_ready, downloads.download_ketab)}[a.model]
    if a.download or not ready():
        log(f'checking/downloading the {a.model} model')
        download(lambda done, total: done == total and log(f'download/verify {done / 1e6:.1f} MB'))
    from .documents import Document
    tick = time.monotonic()
    if a.model == 'ketab':
        from .ketab import KetabEngine
        engine = KetabEngine(log=log)
    else:
        from .micro import MicroEngine
        engine = MicroEngine(log=log)
    log(f'{a.model} ready in {time.monotonic() - tick:.1f}s')
    docs = []
    for path in a.ocr or []:
        doc = Document(path)
        pages = []
        for number in doc.page_numbers(a.pages):
            t = time.monotonic()
            result = engine.page(doc.render(number, dpi=200, max_width=None))
            pages.append({'number': number, 'text': result['text']})
            log(f'{doc.name} page {number}: {len(result["lines"])} lines, {time.monotonic() - t:.2f}s')
        docs.append({'name': doc.name, 'is_pdf': doc.is_pdf, 'mode': 'text', 'pages': pages})
    if not docs:
        return 0
    return write_output(a, docs, log, tick, 'cpu')


def write_output(a, docs, log, tick, device):
    out = pathlib.Path(a.out or (exporters.base_name(docs) + '.txt'))
    if out.suffix.lower() == '.docx':
        exporters.to_docx(docs, out)
    elif out.suffix.lower() == '.md':
        out.write_text(exporters.to_markdown(docs), encoding='utf-8')
    else:
        out.write_text(exporters.to_text(docs), encoding='utf-8')
    log(f'done in {time.monotonic() - tick:.1f}s on {device} -> {out}')
    return 0


# ---------------------------------------------------------------------------
# Benchmark

def _ensure_model(a, log):
    if a.model in ('microscopy', 'ketab'):
        ready, download = {'microscopy': (downloads.micro_ready, downloads.download_micro),
                           'ketab': (downloads.ketab_ready, downloads.download_ketab)}[a.model]
        if a.download or not ready():
            log(f'checking/downloading the {a.model} model')
            download(lambda done, total: done == total and log(f'download/verify {done / 1e6:.1f} MB'))
        return
    if a.download or not downloads.model_ready():
        log('checking/downloading the model')
        downloads.download_model(lambda done, total: done == total and log(f'download/verify {done / 1e6:.0f} MB'))
    if a.device == 'cuda' and not downloads.cuda_ready():
        downloads.download_cuda(lambda done, total: done == total and log(f'download/verify {done / 1e6:.0f} MB'))


def _open_reader(a, log):
    """Loads the model. Returns (read(path) -> text, device), reading pages as the app does."""
    from .documents import Document
    if a.model in ('microscopy', 'ketab'):
        if a.model == 'ketab':
            from .ketab import KetabEngine
            engine = KetabEngine(log=log)
        else:
            from .micro import MicroEngine
            engine = MicroEngine(log=log)
        return (lambda path: engine.page(Document(path).render(1, dpi=200, max_width=None))['text']), 'CPU'
    from . import layout
    from .engine import Engine
    cuda = str(downloads.cuda_dir()) if downloads.cuda_ready() else None
    engine = Engine(downloads.model_dir(), device=a.device, cuda_dir=cuda, log=log)

    def read(path):
        rgb = Document(path).render(1, a.pdf_width)
        texts = []
        for block in layout.blocks(rgb):
            x0, y0, x1, y1 = block['bbox']
            text = engine.transcribe(rgb[y0:y1, x0:x1], 'text')['text']
            if text:
                texts.append(text)
        return '\n'.join(texts)
    return read, engine.device.upper()


def _cpu_name():
    try:
        if sys.platform == 'win32':
            import winreg
            key = winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r'HARDWARE\DESCRIPTION\System\CentralProcessor\0')
            return winreg.QueryValueEx(key, 'ProcessorNameString')[0].strip()
        if sys.platform == 'darwin':
            import subprocess
            return subprocess.run(['sysctl', '-n', 'machdep.cpu.brand_string'], capture_output=True, text=True).stdout.strip()
        for line in open('/proc/cpuinfo', encoding='utf-8'):
            if line.startswith('model name'):
                return line.split(':', 1)[1].strip()
    except Exception:
        pass
    return platform.processor()


def bench_samples(folder):
    """[(category, sample id, path)] for every image in <folder>/<category>/ (or <folder>/samples/<category>/)."""
    from .documents import IMAGE_EXTS
    root = pathlib.Path(folder)
    if (root / 'samples').is_dir():
        root = root / 'samples'
    out = []
    for cat in sorted(p for p in root.iterdir() if p.is_dir()):
        for f in sorted(cat.iterdir()):
            if f.is_file() and not f.name.startswith('.') and f.suffix.lower() in IMAGE_EXTS:
                out.append((cat.name, f.stem, f))
    return out


def bench(a, log):
    from . import __version__ as version
    samples = bench_samples(a.bench)
    if not samples:
        log(f'no sample pages found in {a.bench}')
        return 1
    _ensure_model(a, log)
    tick = time.monotonic()
    read, device = _open_reader(a, log)
    load_seconds = time.monotonic() - tick
    log(f'{a.model} ready on {device} in {load_seconds:.1f}s; {len(samples)} sample pages, {a.runs} runs each')
    t = time.monotonic()
    read(samples[0][2])
    log(f'warm-up {time.monotonic() - t:.2f}s')
    pages = []
    for category, sample, path in samples:
        seconds, text = [], ''
        for _ in range(max(1, a.runs)):
            t = time.monotonic()
            text = read(path)
            seconds.append(round(time.monotonic() - t, 3))
        pages.append({'category': category, 'sample': sample, 'seconds': seconds, 'text': text})
        log(f'{category}/{sample}: ' + ' '.join(f'{x:.2f}s' for x in seconds))
    labels = {'microscopy': 'Bina 0.4 Microscopy', 'ketab': 'Ketab OCR', 'koochik': 'Bina 0.4 Koochik'}
    summary = f'{platform.system()} {platform.release()} · {_cpu_name()} · {os.cpu_count()} CPU threads'
    result = {
        'schema': 1, 'model': a.model, 'label': labels.get(a.model, a.model), 'runtime': 'desktop', 'device': device,
        'appVersion': version, 'machine': {'name': a.machine or None, 'summary': summary},
        'date': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'runs': max(1, a.runs), 'warmup': 1, 'loadSeconds': round(load_seconds, 2), 'pages': pages,
    }
    if not result['machine']['name']:
        del result['machine']['name']
    out = pathlib.Path(a.out or f'desktop-{a.model}.json')
    out.write_text(json.dumps(result, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    log(f'benchmark written to {out}')
    return 0
