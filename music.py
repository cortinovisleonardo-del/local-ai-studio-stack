"""The library of the Music tab: MP3 files in one folder. Standard library only; used by studio.py."""
import os, threading, uuid
from models_3d import clean_name

MAX_BYTES = 100 << 20   # ten minutes are about 20 MB

folder = ""
_lock = threading.Lock()


def configure(base):
    global folder
    folder = os.path.join(base, "music")


def path_of(name):
    """The file of a piece in the library. Names come from the page, so nothing outside the folder may match."""
    name = str(name or "")
    path = os.path.join(folder, name + ".mp3")
    if name != clean_name(name) or not os.path.isfile(path):
        raise ValueError("This music is no longer in your library.")
    return path


def library():
    try:
        files = [e for e in os.scandir(folder) if e.is_file() and e.name.lower().endswith(".mp3")]
    except FileNotFoundError:
        files = []
    items = [{"name": e.name[:-4], "size": e.stat().st_size, "at": int(e.stat().st_mtime * 1000)} for e in files if clean_name(e.name[:-4]) == e.name[:-4]]
    return {"folder": folder, "items": sorted(items, key=lambda i: -i["at"])}


def save(name, data):
    """Store a new MP3. Music that is already there is never replaced."""
    if not data or len(data) > MAX_BYTES:
        raise ValueError("The music didn't arrive completely. Try again.")
    os.makedirs(folder, exist_ok=True)
    part = os.path.join(folder, f".{uuid.uuid4().hex}.part")
    try:
        with open(part, "wb") as f:
            f.write(data)
        with _lock:
            base = name = clean_name(name)
            n = 2
            while os.path.exists(os.path.join(folder, name + ".mp3")):
                name = f"{base[:74]} {n}"
                n += 1
            os.replace(part, os.path.join(folder, name + ".mp3"))
    finally:
        if os.path.exists(part):
            os.remove(part)
    return {"ok": True, "name": name}


def rename(name, new):
    src, new = path_of(name), clean_name(new)
    dst = os.path.join(folder, new + ".mp3")
    with _lock:
        if os.path.exists(dst) and new.lower() != name.lower():
            raise ValueError(f"You already have music named {new}.")
        os.rename(src, dst)
    return {"ok": True, "name": new}


def delete(name):
    os.remove(path_of(name))
    return {"ok": True}
