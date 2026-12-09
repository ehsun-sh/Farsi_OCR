"""Ketab OCR (iw4p, Apache-2.0): a Persian OCR model for printed books.

The ketab-ocr package (pinned in requirements.txt) does the work on ONNX Runtime (CPU): PP-OCRv5 finds the text
lines, Ketab's reader reads them, and its layout model and rules give each line a role (body, heading, footnote,
poetry, running header, page number, ...) and the reading order. The model files come from downloads.KETAB_FILES
(pinned revision, hash-checked), laid out as in the model repo, so nothing is fetched by the package itself.
"""
import os

import numpy as np
from PIL import Image

from . import downloads

MAX_SIDE = 2200  # as ketab-ocr renders PDF pages: enough for small print, keeps big pages fast

# Lines left out of the text: running headers, page numbers, text inside pictures, ornaments and watermarks.
SKIPPED_ROLES = {'header', 'pagenum', 'figure_text', 'other'}


class KetabEngine:
    device = 'cpu'
    fallback_reason = None
    name = 'ketab'

    def __init__(self, model_dir=None, log=print):
        from ketab_ocr.book.convert import load_models
        threads = max(1, min(8, (os.cpu_count() or 2) // 2))
        self.models = load_models(version=downloads.KETAB_VERSION, model_dir=str(model_dir or downloads.ketab_dir()),
                                  threads=threads)
        self.log = log
        self.count = 0

    def page(self, rgb):
        """rgb: uint8 (h, w, 3) page image. Returns {'text', 'lines'}."""
        from ketab_ocr.book.analyze import analyze_page
        h, w = rgb.shape[:2]
        image = Image.fromarray(np.ascontiguousarray(rgb))
        if max(h, w) > MAX_SIDE:
            s = MAX_SIDE / max(h, w)
            image = image.resize((max(1, round(w * s)), max(1, round(h * s))), Image.Resampling.LANCZOS)
        self.count += 1
        page = analyze_page(self.models, f'page{self.count:04d}', image).page
        return {'text': page_text(page), 'lines': page.lines}

    def close(self):
        self.models = None


def page_text(page):
    """A page's lines in reading order: one printed line per line, a blank line before each new paragraph (and
    before the footnotes), the two halves of a couplet on one line separated by a tab."""
    partner = dict(page.pairs)
    lefts = set(partner.values())
    out = []
    previous_role = None
    for i in page.order:
        line = page.lines[i]
        role = str(line.role)
        if role in SKIPPED_ROLES or i in lefts or not line.text.strip():
            continue
        text = line.text
        if i in partner:
            text += '\t' + page.lines[partner[i]].text
        if out and (line.start or (role != previous_role and 'footnote' in (role, previous_role))):
            out.append('')
        out.append(text)
        previous_role = role
    return '\n'.join(out)
