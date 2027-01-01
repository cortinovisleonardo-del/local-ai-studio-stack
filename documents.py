"""Reads PDF and Office files for Libraries, and finds passages by meaning.

Kreuzberg (MIT) does the reading. Bekko (MIT), a small multilingual model, turns text into vectors. It runs in the
llama.cpp engine that is already installed, on the processor only, so the graphics card stays free for the chat model.
"""
import base64, importlib, json, os, socket, subprocess, sys, tempfile, threading, time
from urllib.request import ProxyHandler, Request, build_opener

import web_search

PACKAGES = ["kreuzberg==4.10.4"]
MODEL = "https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m-GGUF/resolve/main/bekko-embedding-v1-a25m-Q8_0.gguf"
MODEL_SIZE, MODEL_SHA = 137000384, "f905325002c0ac60729f0abefaf5ea515a8e233f74fe07445ec2a613b5694795"
MAX_FILE = 200 << 20
OCR_IMAGES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}
IDLE = 600  # seconds without a question before the small model leaves memory
app = None  # studio.py
reader = model = ""
step = ""
_install_lock, _engine_lock = threading.Lock(), threading.RLock()
_engine = {"proc": None, "port": 0, "timer": None}
_local = build_opener(ProxyHandler({}))


def configure(studio):
    global app, reader, model
    app = studio
    base = os.path.join(studio.A.base, "documents")
    # The number at the end goes up with PACKAGES.
    reader = os.path.join(base, f"py{sys.version_info[0]}{sys.version_info[1]}-1")
    model = os.path.join(base, MODEL.rsplit("/", 1)[-1])


def status():
    return {
        "ready": os.path.isdir(reader) and os.path.isfile(model),
        "step": step,
        "ocr": {
            "kreuzberg": os.path.isdir(reader),
            "visionFallback": True,
            "extensions": sorted([".pdf", *OCR_IMAGES.keys()]),
        },
    }


def install():
    global step
    with _install_lock:
        try:
            os.makedirs(os.path.dirname(model), exist_ok=True)
            if not os.path.isdir(reader):
                step = "Downloading the file reader"
                web_search.pip_install(reader, PACKAGES, "The file reader")
            if not os.path.isfile(model):
                step = "Downloading the search model"
                job, part = {"state": "downloading"}, model + ".part"
                ok = app.download_urllib(job, MODEL, part, 0, MODEL_SIZE)
                if ok and not app.verify_sha256(job, part, MODEL_SHA, 0, MODEL_SIZE):
                    os.remove(part)
                    ok = False
                if not ok:
                    raise ValueError("The search model didn't download correctly. Try again.")
                os.replace(part, model)
        finally:
            step = ""
        return status()


def _ocr_via_vision(name, data, ext):
    mime = OCR_IMAGES.get(ext)
    if not mime or not data or len(data) > (24 << 20):
        return ""
    llama_port = int(getattr(getattr(app, "A", None), "llama_port", 8080) or 8080)
    url = f"http://127.0.0.1:{llama_port}/v1/chat/completions"
    try:
        with _local.open(f"http://127.0.0.1:{llama_port}/v1/models", timeout=2) as mr:
            models = json.loads(mr.read() or "{}").get("data") or []
    except Exception:
        return ""
    if not models:
        return ""
    model_id = str(models[0].get("id") or "")
    b64 = base64.b64encode(data).decode("ascii")
    payload = json.dumps({
        "model": model_id,
        "temperature": 0,
        "max_tokens": 2048,
        "messages": [
            {
                "role": "system",
                "content": "Extract all visible text from this image verbatim as clean plain text or Markdown. Preserve headings, tables, and numbers accurately. If no text is visible, output only NO_TEXT.",
            },
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": f"Transcribe all text in {name}."},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                ],
            },
        ],
    }).encode("utf-8")
    try:
        req = Request(url, payload, {"Content-Type": "application/json"})
        with _local.open(req, timeout=60) as resp:
            out = json.loads(resp.read() or "{}")
        txt = str((out.get("choices") or [{}])[0].get("message", {}).get("content") or "").strip()
        if not txt or txt == "NO_TEXT":
            return ""
        return txt
    except Exception:
        return ""


def _extract_with_kreuzberg(path, ext, use_ocr=False):
    if reader and reader not in sys.path:
        sys.path.append(reader)
        importlib.invalidate_caches()
    k = importlib.import_module("kreuzberg")
    cfg = k.ExtractionConfig(output_format="markdown", disable_ocr=not use_ocr, use_cache=False, pages=k.PageConfig(extract_pages=True))
    r = k.extract_file_sync(path, config=cfg)
    pages = [p["content"].replace("\f", "\n") for p in r.pages or []] if ext == ".pdf" else []
    return ("\f".join(pages) if pages else (r.content or "")).replace("\r\n", "\n")


def read(name, data, use_ocr=True):
    """The text of a document or OCR-readable image. A PDF keeps its pages apart with form feeds."""
    ext = os.path.splitext(name or "")[1].lower()
    is_img = ext in OCR_IMAGES
    if not is_img and not status()["ready"]:
        raise ValueError("Reading documents isn't set up yet.")
    if is_img:
        if use_ocr and os.path.isdir(reader):
            fd, path = tempfile.mkstemp(suffix=ext)
            try:
                with os.fdopen(fd, "wb") as f:
                    f.write(data)
                text = _extract_with_kreuzberg(path, ext, use_ocr=True)
                if text.strip():
                    return {"text": text, "ocr": True, "engine": "kreuzberg"}
            except Exception:
                pass
            finally:
                if os.path.exists(path):
                    os.remove(path)
        if use_ocr:
            vtext = _ocr_via_vision(name, data, ext)
            if vtext.strip():
                return {"text": vtext, "ocr": True, "engine": "vision"}
        raise ValueError(f"{name} couldn't be read as text. Load a vision chat model or install an OCR backend.")
    fd, path = tempfile.mkstemp(suffix=ext)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        try:
            text = _extract_with_kreuzberg(path, ext, use_ocr=False)
        except Exception as e:
            raise ValueError(f"{name} couldn't be read. It may be damaged or have a password.") from e
        used_ocr = False
        if use_ocr and not text.strip() and ext == ".pdf":
            try:
                ocr_text = _extract_with_kreuzberg(path, ext, use_ocr=True)
                if ocr_text.strip():
                    text = ocr_text
                    used_ocr = True
            except Exception:
                pass
    finally:
        if os.path.exists(path):
            os.remove(path)
    if not text.strip():
        raise ValueError(f"{name} has no text to read. It may be a scan, which is a picture of text.")
    return {"text": text, **({"ocr": True, "engine": "kreuzberg"} if used_ocr else {})}


def _start():
    if _engine["proc"] and _engine["proc"].poll() is None:
        return
    exe = next((p for p in (os.path.join(app.A.base, n) for n in ("llama-server.exe", "llama-server")) if os.path.isfile(p)), "")
    if not exe:
        raise ValueError("The llama.cpp engine wasn't found.")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    _engine["port"] = port
    _engine["proc"] = subprocess.Popen(
        [exe, "-m", model, "--embedding", "--pooling", "mean", "--device", "none", "-c", "8192", "-b", "2048", "-ub", "2048", "-np", "4", "--host", "127.0.0.1", "--port", str(port)],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=app.NOWIN,
        env={**os.environ, "CUDA_VISIBLE_DEVICES": "-1"})  # else it takes some graphics memory just by starting
    end = time.monotonic() + 60
    while time.monotonic() < end and _engine["proc"].poll() is None:
        try:
            with _local.open(f"http://127.0.0.1:{port}/health", timeout=2):
                return
        except OSError:
            time.sleep(0.2)
    stop()
    raise ValueError("The search model didn't start.")


def embed(texts):
    if not isinstance(texts, list) or not 0 < len(texts) <= 64 or not all(isinstance(t, str) and t.strip() for t in texts):
        raise ValueError("Send 1 to 64 texts.")
    if not status()["ready"]:
        raise ValueError("Search by meaning isn't set up yet.")
    with _engine_lock:
        if _engine["timer"]:
            _engine["timer"].cancel()
        _start()
        body = json.dumps({"input": [t[:2000] for t in texts]}).encode()
        try:
            with _local.open(Request(f"http://127.0.0.1:{_engine['port']}/v1/embeddings", body, {"Content-Type": "application/json"}), timeout=120) as r:
                rows = json.loads(r.read())["data"]
        finally:
            _engine["timer"] = threading.Timer(IDLE, stop)
            _engine["timer"].daemon = True
            _engine["timer"].start()
    return {"vectors": [[round(x, 5) for x in row["embedding"]] for row in sorted(rows, key=lambda r: r["index"])]}


def stop():
    with _engine_lock:
        if _engine["proc"]:
            _engine["proc"].kill()
            _engine["proc"].wait()
            _engine["proc"] = None
