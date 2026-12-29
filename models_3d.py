"""The library of the 3D tab: GLB files in one folder, and free models from Poly Haven. Standard library only; used by studio.py."""
import base64, hashlib, json, os, re, struct, threading, time, uuid
from urllib.parse import quote, unquote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

# Poly Haven asks every app to name itself: https://github.com/Poly-Haven/Public-API/blob/master/ToS.md
UA = "SL-Multitasker/1.0 (https://github.com/cortinovisleonardo-del/local-ai-studio-stack)"
API = "https://api.polyhaven.com"
HOSTS = ("api.polyhaven.com", "dl.polyhaven.org", "dl.polyhaven.com", "cdn.polyhaven.com")
MAX_BYTES = 500 << 20
MAX_THUMB = 400 << 10
LIST_TTL = 3600
PAGE = 24
_WINDOWS_NAMES = re.compile(r"(con|prn|aux|nul|com\d|lpt\d)(\.|$)", re.I)

folder = ""
_lock = threading.Lock()
_catalog = (0.0, [])


def configure(base):
    global folder
    folder = os.path.join(base, "3d-models")


# ---------- library ----------
def clean_name(raw):
    """A file name without its ending that is safe on Windows."""
    name = re.sub(r"\.glb$", "", str(raw or ""), flags=re.I)
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", name)
    name = re.sub(r"\s+", " ", name)[:80].strip(" .")
    return f"_{name}" if _WINDOWS_NAMES.match(name) else name or "Model"


def path_of(name):
    """The file of a model in the library. Names come from the page, so nothing outside the folder may match."""
    name = str(name or "")
    if name != clean_name(name):
        raise ValueError("Invalid model name")
    path = os.path.join(folder, name + ".glb")
    if not os.path.isfile(path):
        raise ValueError("This model is no longer in your library.")
    return path


def thumb_of(name):
    return os.path.join(folder, ".thumbs", clean_name(name) + ".jpg")


def library():
    try:
        files = [e for e in os.scandir(folder) if e.is_file() and e.name.lower().endswith(".glb")]
    except FileNotFoundError:
        files = []
    items = []
    for e in files:
        name = e.name[:-4]
        if name != clean_name(name):
            continue  # put there by hand under a name the page can't ask for
        st, thumb = e.stat(), thumb_of(name)
        items.append({"name": name, "size": st.st_size, "at": int(st.st_mtime * 1000),
                      "thumb": int(os.path.getmtime(thumb) * 1000) if os.path.isfile(thumb) else 0})
    return {"folder": folder, "items": sorted(items, key=lambda i: -i["at"])}


def _check_glb(head, size):
    if len(head) < 12 or head[:4] != b"glTF" or struct.unpack("<I", head[4:8])[0] != 2 or struct.unpack("<I", head[8:12])[0] != size:
        raise ValueError("This isn't a complete GLB file.")


def save(name, read, size, replace=False):
    """Store a GLB that `read(n)` delivers. An existing model is only replaced when asked."""
    if not 12 <= size <= MAX_BYTES:
        raise ValueError(f"A model can be up to {MAX_BYTES >> 20} MB.")
    os.makedirs(folder, exist_ok=True)
    part = os.path.join(folder, f".{uuid.uuid4().hex}.part")
    try:
        with open(part, "wb") as f:
            head, left = b"", size
            while left:
                chunk = read(min(left, 1 << 20))
                if not chunk:
                    raise ValueError("The file didn't arrive completely. Try again.")
                if len(head) < 12:
                    head += chunk[:12]
                f.write(chunk)
                left -= len(chunk)
        _check_glb(head, size)
        with _lock:
            base = name = clean_name(name)
            n = 2
            while not replace and os.path.exists(os.path.join(folder, name + ".glb")):
                name = f"{base[:74]} {n}"
                n += 1
            os.replace(part, os.path.join(folder, name + ".glb"))
    finally:
        if os.path.exists(part):
            os.remove(part)
    return {"ok": True, "name": name}


def save_bytes(name, data):
    at = memoryview(data)
    def read(n):
        nonlocal at
        chunk, at = at[:n], at[n:]
        return bytes(chunk)
    return save(name, read, len(data))


def save_thumb(name, data_url):
    path_of(name)
    m = re.match(r"^data:image/jpeg;base64,([A-Za-z0-9+/=]+)$", str(data_url or ""))
    raw = base64.b64decode(m[1]) if m else b""
    if not raw.startswith(b"\xff\xd8") or len(raw) > MAX_THUMB:
        raise ValueError("Invalid preview picture")
    os.makedirs(os.path.join(folder, ".thumbs"), exist_ok=True)
    with open(thumb_of(name), "wb") as f:
        f.write(raw)
    return {"ok": True}


def rename(name, new):
    src, new = path_of(name), clean_name(new)
    dst = os.path.join(folder, new + ".glb")
    with _lock:
        if os.path.exists(dst) and new.lower() != name.lower():
            raise ValueError(f"You already have a model named {new}.")
        os.rename(src, dst)
    if os.path.isfile(thumb_of(name)):
        os.replace(thumb_of(name), thumb_of(new))
    return {"ok": True, "name": new}


def delete(name):
    os.remove(path_of(name))
    if os.path.isfile(thumb_of(name)):
        os.remove(thumb_of(name))
    return {"ok": True}


# ---------- Poly Haven ----------
def _allowed(url):
    p = urlsplit(url)
    return p.scheme == "https" and p.hostname in HOSTS


class _Redirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _allowed(newurl):
            raise ValueError("Poly Haven sent this download somewhere unexpected, so it was stopped.")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = build_opener(_Redirects())


def fetch(url, limit=MAX_BYTES):
    if not _allowed(url):
        raise ValueError("This file isn't on Poly Haven.")
    with _OPENER.open(Request(url, headers={"User-Agent": UA}), timeout=30) as resp:
        data = resp.read(limit + 1)
    if len(data) > limit:
        raise ValueError("This model is too large.")
    return data


def _models():
    global _catalog
    at, items = _catalog
    if items and time.monotonic() - at < LIST_TTL:
        return items
    raw = json.loads(fetch(f"{API}/assets?type=models", 50 << 20))
    items = []
    for slug, a in raw.items():
        if not isinstance(a, dict):
            continue
        thumb = f"https://cdn.polyhaven.com/asset_img/thumbs/{quote(slug)}.png?width=256&height=256&format=webp"
        words = [slug, a.get("name"), a.get("category"), *(a.get("categories") or []), *(a.get("tags") or [])]
        items.append({"id": slug, "name": str(a.get("name") or slug), "thumb": thumb, "by": ", ".join(a.get("authors") or {}),
                      "words": " ".join(str(w) for w in words if w).lower().replace("_", " "), "used": int(a.get("download_count") or 0)})
    items.sort(key=lambda i: -i["used"])
    _catalog = (time.monotonic(), items)
    return items


def find(query="", page=0):
    wanted = str(query or "").lower().split()
    hits = [i for i in _models() if all(w in i["words"] for w in wanted)]
    at = max(0, page) * PAGE
    return {"total": len(hits), "more": len(hits) > at + PAGE,
            "items": [{k: i[k] for k in ("id", "name", "thumb", "by")} for i in hits[at:at + PAGE]]}


def pack_glb(gltf, files):
    """One GLB from a .gltf (as a dict) and the files it names (a dict of path to bytes)."""
    blob = bytearray()

    def data_of(uri):
        if uri.startswith("data:"):
            return base64.b64decode(uri.split(",", 1)[1])
        if unquote(uri) not in files:
            raise ValueError(f"The model is missing {unquote(uri)}.")
        return files[unquote(uri)]

    def put(data):
        blob.extend(b"\0" * (-len(blob) % 4))
        at = len(blob)
        blob.extend(data)
        return at

    starts = [put(data_of(b["uri"])) for b in gltf.get("buffers", [])]
    views = gltf.setdefault("bufferViews", [])
    for v in views:
        v["byteOffset"] = v.get("byteOffset", 0) + starts[v["buffer"]]
        v["buffer"] = 0
    for im in gltf.get("images", []):
        if "uri" not in im:
            continue
        data = data_of(im.pop("uri"))
        im["mimeType"] = "image/png" if data.startswith(b"\x89PNG") else "image/jpeg"
        views.append({"buffer": 0, "byteOffset": put(data), "byteLength": len(data)})
        im["bufferView"] = len(views) - 1
    blob.extend(b"\0" * (-len(blob) % 4))
    gltf["buffers"] = [{"byteLength": len(blob)}]
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    return (struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(text) + 8 + len(blob)) + struct.pack("<I4s", len(text), b"JSON") + text
            + struct.pack("<I4s", len(blob), b"BIN\0") + bytes(blob))


def get(asset_id):
    """Download a Poly Haven model with 1K textures into the library."""
    item = next((i for i in _models() if i["id"] == asset_id), None)
    if not item:
        raise ValueError("Poly Haven doesn't have this model any more.")
    sizes = json.loads(fetch(f"{API}/files/{quote(asset_id)}", 10 << 20)).get("gltf") or {}
    main = ((sizes.get("1k") or next(iter(sizes.values()), None)) or {}).get("gltf")
    if not main:
        raise ValueError("Poly Haven has no glTF file for this model.")
    wanted = {"": main, **(main.get("include") or {})}
    if sum(int(f.get("size") or 0) for f in wanted.values()) > MAX_BYTES:
        raise ValueError("This model is too large.")
    files = {}
    for path, f in wanted.items():
        files[path] = fetch(f["url"])
        if f.get("md5") and hashlib.md5(files[path]).hexdigest() != f["md5"]:
            raise ValueError("A file arrived damaged. Try again.")
    return save_bytes(item["name"], pack_glb(json.loads(files.pop("")), files))
