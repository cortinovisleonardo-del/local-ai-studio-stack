"""Preview node that packs a PNG on all processor cores. A 4K picture takes seconds with the usual one-core way."""

import json
import os
import random
import struct
import zlib
from concurrent.futures import ThreadPoolExecutor

import numpy as np

import folder_paths
from comfy.cli_args import args


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(data, zlib.crc32(kind)))


def write_png(path, image, text=None, level=1):
    """image: height x width x 3 numbers from 0 to 1. Each strip becomes its own piece of one zlib stream."""
    height, width, _ = image.shape
    strips = max(1, min(16, height // 64))
    cut = [height * i // strips for i in range(strips + 1)]
    rows = np.empty((height, width * 3), np.uint8)

    def to_bytes(i):
        part = image[cut[i]:cut[i + 1]].reshape(-1, width * 3) * 255
        rows[cut[i]:cut[i + 1]] = np.rint(np.clip(part, 0, 255, out=part), out=part)

    def pack(i):
        top, bottom = cut[i], cut[i + 1]
        raw = np.empty((bottom - top, width * 3 + 1), np.uint8)
        raw[:, 0] = 2       # every row stores the difference to the row above
        raw[1:, 1:] = rows[top + 1:bottom] - rows[top:bottom - 1]
        raw[0, 1:] = rows[top] - rows[top - 1] if top else rows[0]
        raw = raw.tobytes()
        # Looking only for runs of equal bytes is faster here, and packs detailed pictures just as well.
        z = zlib.compressobj(level, zlib.DEFLATED, -15, 9, zlib.Z_RLE)
        return z.compress(raw) + z.flush(zlib.Z_FINISH if i == strips - 1 else zlib.Z_SYNC_FLUSH), raw

    if height * width <= 1_500_000:
        part = image.reshape(height, width * 3) * 255
        rows[:] = np.rint(np.clip(part, 0, 255, out=part), out=part)
        raw = np.empty((height, width * 3 + 1), np.uint8)
        raw[:, 0] = 2
        raw[1:, 1:] = rows[1:] - rows[:-1]
        raw[0, 1:] = rows[0]
        raw_bytes = raw.tobytes()
        z = zlib.compressobj(level, zlib.DEFLATED, -15, 9, zlib.Z_RLE)
        packed = [(z.compress(raw_bytes) + z.flush(zlib.Z_FINISH), raw_bytes)]
    else:
        with ThreadPoolExecutor(strips) as pool:
            list(pool.map(to_bytes, range(strips)))
            packed = list(pool.map(pack, range(strips)))
    check = 1
    for _, raw in packed:
        check = zlib.adler32(raw, check)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)))
        for key, value in (text or {}).items():
            f.write(_chunk(b"tEXt", key.encode("latin-1", "replace") + b"\0" + value.encode("latin-1", "replace")))
        f.write(_chunk(b"IDAT", b"\x78\x01" + b"".join(z for z, _ in packed) + struct.pack(">I", check)) + _chunk(b"IEND", b""))


class SLQuickPreview:
    """Like PreviewImage: the picture goes to ComfyUI's temp folder."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",)}, "hidden": {"prompt": "PROMPT", "extra_pnginfo": "EXTRA_PNGINFO"}}

    RETURN_TYPES = ()
    FUNCTION = "show"
    OUTPUT_NODE = True
    CATEGORY = "SL Multitasker"
    DESCRIPTION = "Shows images without keeping them, like Preview Image, but writes large ones much faster."

    def show(self, images, prompt=None, extra_pnginfo=None):
        text = {}
        if not args.disable_metadata:
            if prompt is not None:
                text["prompt"] = json.dumps(prompt)
            text.update({k: json.dumps(v) for k, v in (extra_pnginfo or {}).items()})
        prefix = "SLMultitasker_temp_" + "".join(random.choices("abcdefghijklmnopqrstuvwxyz", k=8))
        folder, name, counter, subfolder, _ = folder_paths.get_save_image_path(
            prefix, folder_paths.get_temp_directory(), images[0].shape[1], images[0].shape[0])
        shown = []
        for i, image in enumerate(images):
            file = f"{name}_{counter + i:05}_.png"
            write_png(os.path.join(folder, file), image[..., :3].float().cpu().contiguous().numpy(), text)
            shown.append({"filename": file, "subfolder": subfolder, "type": "temp"})
        return {"ui": {"images": shown}}
