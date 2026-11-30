"""Bina 0.4 Microscopy (Reza2kn, CC BY-NC 4.0): the default, fast model.

Two small line detectors and a CTC line reader on ONNX Runtime (CPU). The
model's own reference runtime (microscopy.py and bina_rtl.py, downloaded with
the weights at a pinned revision and checked by hash) is loaded and used as is.
"""
import argparse  # noqa: F401  (used by microscopy.py; listed so PyInstaller bundles it)
import concurrent.futures  # noqa: F401
import importlib.util
import json  # noqa: F401
import os
import pathlib
import sys
import unicodedata  # noqa: F401  (bina_rtl.py)

# microscopy.py imports these; importing them here also makes PyInstaller bundle them.
import cv2  # noqa: F401
import numpy as np
import onnxruntime  # noqa: F401
from PIL import Image
from rapidfuzz import fuzz  # noqa: F401

from . import downloads

MAX_PIXELS = 30_000_000


def _load_module(model_dir):
    model_dir = pathlib.Path(model_dir)
    name = 'bina_microscopy'
    spec = importlib.util.spec_from_file_location(name, model_dir / 'microscopy.py')
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)  # adds model_dir to sys.path for bina_rtl
    # microscopy.py reads vocab.json with Path.read_text() and no encoding, which on
    # Windows means cp1252 and fails on Persian letters: give it a UTF-8 default.
    module.ROOT = _Utf8Path(module.ROOT)
    return module


class _Utf8Path(type(pathlib.Path())):
    def read_text(self, encoding=None, *args, **kwargs):
        return super().read_text(encoding or 'utf-8', *args, **kwargs)


class MicroEngine:
    device = 'cpu'
    fallback_reason = None
    name = 'microscopy'

    def __init__(self, model_dir=None, log=print):
        module = _load_module(model_dir or downloads.micro_dir())
        threads = max(1, min(8, (os.cpu_count() or 2) // 2))
        self.ocr = module.Microscopy(device='cpu', backend='onnx', reader=downloads.MICRO_READER, threads=threads)
        self.log = log

    def page(self, rgb):
        """rgb: uint8 (h, w, 3) page image. Returns {'text', 'lines'}."""
        h, w = rgb.shape[:2]
        image = Image.fromarray(np.ascontiguousarray(rgb))
        if h * w > MAX_PIXELS:
            s = (MAX_PIXELS / (h * w)) ** .5
            image = image.resize((max(1, round(w * s)), max(1, round(h * s))), Image.Resampling.LANCZOS)
        return self.ocr(image)

    def close(self):
        self.ocr = None
