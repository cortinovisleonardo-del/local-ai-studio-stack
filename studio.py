"""SL Multitasker helper: hardware stats + Hugging Face downloads for the web UI. Standard library only (Windows).

Listens on 127.0.0.1 and only answers the SL Multitasker page (Host + Origin checks), so other sites can't start downloads.
"""
import argparse, ctypes, glob, hashlib, ipaddress, json, os, re, shutil, socket, subprocess, threading, time, uuid, winreg
from ctypes import wintypes as W
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

ap = argparse.ArgumentParser()
ap.add_argument("--base", default=os.path.dirname(os.path.abspath(__file__)))
ap.add_argument("--port", type=int, default=8081)
ap.add_argument("--ui-port", type=int, default=8080)
ap.add_argument("--slot-cap-gb", type=float, default=4.0)
ap.add_argument("--comfy-dir", default="", help="Optional pre-discovered ComfyUI directory")
ap.add_argument("--comfy-port", type=int, default=8188, help="Default local ComfyUI port")
ap.add_argument("--watchdog", action="store_true", help="Exit automatically when ui-port closes")
A = ap.parse_args()
MODELS = os.path.join(A.base, "models")
INI = os.path.join(A.base, "models.ini")
PROFILE = os.path.join(A.base, "device-profile.json")
CONFIG_PATH = os.path.join(A.base, "studio-config.json")
MODEL_META_CACHE_PATH = os.path.join(A.base, "model-meta-cache.json")
COMFY_LOG = os.path.join(A.base, "comfy.log")
SLOTS_DIR = os.path.join(A.base, "cache", "slots")
SLOTS_INDEX = os.path.join(SLOTS_DIR, "index.json")
SLOT_CAP_BYTES = max(256 * 2**20, int(A.slot_cap_gb * 2**30))
HF = os.environ.get("HF_ENDPOINT", "https://huggingface.co").rstrip("/")
NOWIN = subprocess.CREATE_NO_WINDOW
k32 = ctypes.WinDLL("kernel32", use_last_error=True)
k32.CreateFileW.restype = W.HANDLE
k32.CreateFileW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, W.LPVOID, W.DWORD, W.DWORD, W.HANDLE]
k32.DeviceIoControl.argtypes = [W.HANDLE, W.DWORD, W.LPVOID, W.DWORD, W.LPVOID, W.DWORD, W.LPVOID, W.LPVOID]


# ---------- hardware ----------
class MemStatus(ctypes.Structure):
    _fields_ = [("len", W.DWORD), ("load", W.DWORD)] + [(n, ctypes.c_uint64) for n in
                ("total", "avail", "pf_total", "pf_avail", "v_total", "v_avail", "ext")]


class DiskPerf(ctypes.Structure):
    _fields_ = [(n, ctypes.c_int64) for n in ("read", "written", "rt", "wt", "idle")] + \
               [(n, W.DWORD) for n in ("rc", "wc", "depth", "split")] + \
               [("qt", ctypes.c_int64), ("num", W.DWORD), ("name", W.WCHAR * 8)]


def memory():
    m = MemStatus(len=ctypes.sizeof(MemStatus))
    k32.GlobalMemoryStatusEx(ctypes.byref(m))
    return m.total, m.total - m.avail


def cpu_times():
    idle, kernel, user = W.FILETIME(), W.FILETIME(), W.FILETIME()
    k32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
    v = lambda f: (f.dwHighDateTime << 32) | f.dwLowDateTime
    return v(idle), v(kernel) + v(user)  # kernel time already includes idle


DISK = k32.CreateFileW(r"\\.\PhysicalDrive0", 0, 3, None, 3, 0, None)  # ponytail: first disk only


def disk_bytes():
    p, n = DiskPerf(), W.DWORD()
    ok = k32.DeviceIoControl(DISK, 0x70020, None, 0, ctypes.byref(p), ctypes.sizeof(p), ctypes.byref(n), None)
    return (p.read, p.written) if ok else (0, 0)


def gpu():
    q = "name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw"
    try:
        out = subprocess.run(["nvidia-smi", f"--query-gpu={q}", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=4, creationflags=NOWIN).stdout.splitlines()[0]
    except (OSError, IndexError, subprocess.TimeoutExpired):
        return None
    name, *nums = [x.strip() for x in out.split(",")]

    def num(x):
        try:
            return float(x)
        except ValueError:
            return None
    util, used, total, temp, power = map(num, nums)
    return {"name": name, "util": util, "used": (used or 0) * 2**20, "total": (total or 0) * 2**20, "temp": temp, "power": power}


def cpu_name():
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
        return winreg.QueryValueEx(k, "ProcessorNameString")[0].strip()


stat_lock, last, cached = threading.Lock(), (time.monotonic(), cpu_times(), disk_bytes()), None


def stats():
    global last, cached
    with stat_lock:
        now = time.monotonic()
        dt = now - last[0]
        if cached and dt < 0.5:
            return cached
        c, d = cpu_times(), disk_bytes()
        total = c[1] - last[1][1]
        cpu = 100 * (1 - (c[0] - last[1][0]) / total) if total else 0
        ram_total, ram_used = memory()
        cached = {"cpu": max(0, round(cpu, 1)), "ram": {"used": ram_used, "total": ram_total}, "gpu": gpu(),
                  "disk": {"read": (d[0] - last[2][0]) / max(dt, .001), "write": (d[1] - last[2][1]) / max(dt, .001)}}
        last = (now, c, d)
        return cached


_video_cache = None


def detect_backend():
    for name in ("cuda", "hip", "rocm", "sycl", "vulkan", "opencl"):
        if glob.glob(os.path.join(A.base, f"ggml-{name}*.dll")):
            return "rocm" if name == "hip" else name
    return "cpu"


def video_controllers():
    global _video_cache
    if _video_cache is not None:
        return _video_cache
    found = []
    try:
        cmd = [
            "powershell", "-NoProfile", "-Command",
            "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress"
        ]
        raw = subprocess.run(cmd, capture_output=True, text=True, timeout=6, creationflags=NOWIN).stdout.strip()
        if raw:
            items = json.loads(raw)
            if isinstance(items, dict):
                items = [items]
            skip = ("microsoft basic", "remote desktop", "parsec", "virtual desktop", "vmware", "virtualbox", "citrix")
            for item in items:
                nm = (item.get("Name") or "").strip()
                if nm and not any(s in nm.lower() for s in skip):
                    vram = int(item.get("AdapterRAM") or 0)
                    found.append({"name": nm, "vram": max(0, vram)})
    except Exception:
        pass
    _video_cache = found
    return found


def load_device_profile():
    try:
        if os.path.exists(PROFILE):
            with open(PROFILE, encoding="utf-8") as f:
                return json.load(f)
    except Exception:
        pass
    return {}


def info():
    g = gpu()
    backend = detect_backend()
    engine = backend != "cpu"
    installed = [os.path.basename(p) for p in glob.glob(os.path.join(MODELS, "*.gguf"))]
    prof = load_device_profile()
    gpu_name = g["name"] if g else None
    vram = g["total"] if g else 0
    if not gpu_name:
        vcs = video_controllers()
        if vcs:
            best = max(vcs, key=lambda x: x["vram"])
            gpu_name = best["name"]
            vram = best["vram"]
    arch = prof.get("arch") or ("arm64" if "arm" in os.environ.get("PROCESSOR_ARCHITECTURE", "").lower() else "x64")
    return {
        "cpu": cpu_name(),
        "threads": os.cpu_count(),
        "ram": memory()[0],
        "gpu": gpu_name,
        "vram": vram,
        "gpuEngine": engine,
        "backend": backend,
        "arch": arch,
        "recommendedBackend": prof.get("selectedBackend"),
        "recommendedReason": prof.get("reason"),
        "recommendedCtx": prof.get("recommendedCtx"),
        "diskFree": shutil.disk_usage(A.base).free,
        "installed": installed,
    }


# ---------- downloads ----------
jobs, ini_lock = {}, threading.Lock()


def register(path):
    name = re.sub(r"[^A-Za-z0-9._ -]", "-", os.path.basename(path)[:-5])
    with ini_lock:
        text = open(INI, encoding="utf-8").read() if os.path.exists(INI) else "version = 1\n"
        if f"[{name}]" not in text:
            with open(INI, "w", encoding="utf-8") as f:
                f.write(f"{text.rstrip()}\n\n[{name}]\nmodel = {path}\n")
    return name


def set_model_ctx(model, ctx):
    """Set or clear ctx-size for an existing model section in models.ini."""
    if not isinstance(model, str) or not model or len(model) > 200 or re.search(r"[\[\]\r\n\x00]", model):
        raise ValueError("Invalid model name")
    if isinstance(ctx, bool) or not isinstance(ctx, (int, float)) or int(ctx) != ctx:
        raise ValueError("Context size must be a whole number")
    ctx = int(ctx)
    if ctx != 0 and not (1024 <= ctx <= 262144):
        raise ValueError("Context size must be between 1024 and 262144 (or 0 for default)")
    with ini_lock:
        if not os.path.exists(INI):
            raise ValueError("models.ini not found")
        lines = open(INI, encoding="utf-8").read().splitlines()
        target = f"[{model}]"
        start = next((i for i, line in enumerate(lines) if line.strip() == target), -1)
        if start < 0:
            raise ValueError(f"Model {model} is not in models.ini")
        end = next((i for i in range(start + 1, len(lines)) if lines[i].strip().startswith("[")), len(lines))
        body = [line for line in lines[start + 1:end] if not re.match(r"^\s*ctx-size\s*=", line, re.IGNORECASE)]
        if ctx > 0:
            body.insert(0, f"ctx-size = {ctx}")
        updated = lines[:start + 1] + body + lines[end:]
        tmp = INI + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write("\n".join(updated).rstrip() + "\n")
        os.replace(tmp, INI)
    return {"model": model, "ctx": ctx}


def check(body):
    """Validate a download request; raises ValueError with a message for the page."""
    repo, files = body.get("repo", ""), body.get("files") or []
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not files:
        raise ValueError("Invalid repository or file list")
    for f in files:
        base = f["path"].split("/")[-1]
        if not re.fullmatch(r"[^\\:*?\"<>|\x00-\x1f]+\.gguf", base) or ".." in f["path"].split("/"):
            raise ValueError(f"Invalid file name: {f['path']}")
        if f.get("sha") and not re.fullmatch(r"[0-9a-f]{64}", f["sha"]):
            raise ValueError("Invalid checksum")
        if os.path.exists(os.path.join(MODELS, base)):
            raise ValueError(f"{base} is already installed")
        if any(j["state"] == "downloading" and base in j["names"] for j in jobs.values()):
            raise ValueError(f"{base} is already downloading")
    size = sum(int(f["size"]) for f in files)
    if size + 2 * 2**30 > shutil.disk_usage(A.base).free:
        raise ValueError("Not enough free disk space")
    if not shutil.which("aria2c", path=A.base + os.pathsep + os.environ["PATH"]):
        raise ValueError("aria2c was not found. Run install.ps1 again to get it")
    return repo, files, size


def format_eta(secs):
    s = max(0, int(secs))
    if s >= 60:
        return f"{s // 60}m{s % 60:02d}s"
    return f"{s}s"


def verify_sha256(job, path, expected, base_done, file_size):
    """Stream SHA-256 in 8 MB chunks so progress, ETA, and cancel work instantaneously."""
    h = hashlib.sha256()
    read_bytes, t0, last_ui = 0, time.monotonic(), 0.0
    job["speed"], job["eta"], job["done"] = "verifying", "", base_done
    with open(path, "rb") as fp:
        while True:
            if job["state"] != "downloading":
                return False
            chunk = fp.read(8 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            read_bytes += len(chunk)
            now = time.monotonic()
            if now - last_ui >= 0.25 or read_bytes >= file_size:
                last_ui = now
                elapsed = max(0.001, now - t0)
                rate = read_bytes / elapsed
                rem = max(0, file_size - read_bytes) / max(1.0, rate)
                job["done"] = base_done + min(file_size, read_bytes)
                job["speed"] = "verifying"
                job["eta"] = format_eta(rem) if rem >= 1 else ""
    return h.hexdigest().lower() == expected.lower()


def download_urllib(job, url, part_path, base_done, fsize):
    """Fallback streaming HTTPS downloader using Windows native socket stack & system proxy."""
    headers = {"User-Agent": "SL-Multitasker/1.0"}
    if os.environ.get("HF_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["HF_TOKEN"].strip()
    existing = os.path.getsize(part_path) if os.path.isfile(part_path) and not os.path.exists(part_path + ".aria2") else 0
    if existing > 0 and existing < fsize:
        headers["Range"] = f"bytes={existing}-"
    else:
        for stale in (part_path, part_path + ".aria2"):
            try:
                if os.path.exists(stale):
                    os.remove(stale)
            except OSError:
                pass
        existing = 0
    req = Request(url, headers=headers)
    with urlopen(req, timeout=45) as resp:
        status = getattr(resp, "status", 200)
        mode = "ab" if (existing > 0 and status == 206) else "wb"
        cur = existing if mode == "ab" else 0
        t0, last_ui = time.monotonic(), 0.0
        with open(part_path, mode) as fp:
            while True:
                if job["state"] != "downloading":
                    return False
                chunk = resp.read(2 * 1024 * 1024)
                if not chunk:
                    break
                fp.write(chunk)
                cur += len(chunk)
                now = time.monotonic()
                if now - last_ui >= 0.25 or cur >= fsize:
                    last_ui = now
                    elapsed = max(0.001, now - t0)
                    rate = max(1.0, (cur - (existing if mode == "ab" else 0)) / elapsed)
                    mb_s = rate / (1024 * 1024)
                    rem = max(0, fsize - cur) / rate
                    job["done"] = base_done + min(fsize, cur)
                    job["speed"] = f"{mb_s:.1f}MiB/s"
                    job["eta"] = format_eta(rem) if rem >= 1 else ""
    return True


def _run_aria2(job, aria, url, part, done, fsize, conns=16):
    cmd = [aria, f"-x{conns}", f"-s{conns}", "-k1M", "-c", "--file-allocation=none",
           "--disable-ipv6=true",
           "--show-console-readout=false", "--summary-interval=1", "--download-result=hide",
           "--connect-timeout=15", "--timeout=30", "--max-tries=5", "--retry-wait=3",
           "--console-log-level=error", "--allow-overwrite=true", "--auto-file-renaming=false",
           "-d", MODELS, "-o", part]
    if os.environ.get("HF_TOKEN"):
        cmd.append("--header=Authorization: Bearer " + os.environ["HF_TOKEN"].strip())
    cmd.append(url)
    p = job["proc"] = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                       encoding="utf-8", errors="replace", bufsize=1, creationflags=NOWIN)
    tail, errors = [], []
    for raw_line in p.stdout:
        for line in raw_line.split("\r"):
            s = line.strip()
            if not s:
                continue
            m = re.search(r"\((\d+)%\)(?:.*?DL:(\S+?))?(?:\s+ETA:(\S+?))?\]", s)
            if m and "Checksum" not in s:
                pct = int(m[1])
                job["done"] = done + fsize * pct // 100
                job["speed"] = m[2] or ""
                job["eta"] = m[3] or ""
            elif "Checksum" in s:
                cm = re.search(r"\((\d+)%\)", s)
                if cm:
                    job["done"] = done + fsize * int(cm[1]) // 100
                job["speed"], job["eta"] = "verifying", ""
            else:
                if re.search(r"\[ERROR\]|errorCode=|Exception:|status=\d{3}|not found|denied|unauthorized|forbidden|timeout|too many requests|unreachable|socket", s, re.IGNORECASE):
                    errors = (errors + [s])[-3:]
                if not re.match(r"^[-=]{6,}$", s) and "aria2 will resume download" not in s and "see the log file" not in s.lower() and not s.endswith(".part"):
                    tail = (tail + [s])[-4:]
    code = p.wait()
    job["proc"] = None
    return code, " | ".join(errors or tail)[-300:]


def download(job, repo, files):
    aria, done = shutil.which("aria2c", path=A.base + os.pathsep + os.environ["PATH"]), 0
    os.makedirs(MODELS, exist_ok=True)
    try:
        for f in files:
            base = f["path"].split("/")[-1]
            part = base + ".part"  # renamed only when complete, so the launcher never lists a half file
            part_path = os.path.join(MODELS, part)
            fsize = int(f["size"])
            url = f"{HF}/{repo}/resolve/main/{quote(f['path'])}"
            if job["state"] != "downloading":
                return
            code, detail = _run_aria2(job, aria, url, part, done, fsize, conns=16)
            if job["state"] != "downloading":
                return
            # Retry gently with fewer connections, then fall back to native Python HTTPS if aria2 hits network/socket issues
            net_err = code in (1, 2, 6, 19) or bool(re.search(r"unreachable|socket|reset|refused|network problem", detail, re.IGNORECASE))
            if code and net_err:
                code, detail = _run_aria2(job, aria, url, part, done, fsize, conns=4)
                if job["state"] != "downloading":
                    return
                if code:
                    job["speed"], job["eta"] = "fallback", ""
                    try:
                        ok = download_urllib(job, url, part_path, done, fsize)
                        if not ok or job["state"] != "downloading":
                            return
                        code = 0
                    except Exception as ue:
                        detail = f"{detail} | fallback failed: {ue}"[-300:]
            if code:
                http_m = re.search(r"status=(\d{3})", detail)
                http_code = int(http_m[1]) if http_m else 0
                if code == 24 or http_code in (401, 403):
                    msg = "Hugging Face denied access (login or gated model terms needed). Accept the model terms on Hugging Face, then set HF_TOKEN."
                elif code == 3 or http_code == 404:
                    msg = "File not found on Hugging Face (404). It may have been renamed or removed."
                elif http_code == 429:
                    msg = "Hugging Face rate-limited the download (429). Wait a minute and try again."
                elif re.search(r"unreachable|socket", detail, re.IGNORECASE):
                    msg = "Could not reach Hugging Face's CDN (unreachable network). If a VPN or firewall is active, try toggling it and retry."
                elif code == 2:
                    msg = "Download timed out. Check your connection and retry to resume."
                elif code == 6:
                    msg = "Network error while downloading. Check your connection and retry to resume."
                elif code == 9:
                    msg = "Not enough free disk space to finish this download."
                elif code == 16:
                    msg = "Could not open the download file (it may be locked by another download or antivirus)."
                elif code == 19:
                    msg = "Could not reach Hugging Face (DNS / name resolution failed)."
                elif code == 29 or http_code == 503:
                    msg = "Hugging Face is temporarily overloaded (503). Try again shortly."
                elif code == 32:
                    msg = "The file failed its integrity check."
                else:
                    msg = f"Download error (code {code}): {detail}" if detail else f"aria2c error {code}"
                raise RuntimeError(msg)
            if f.get("sha"):
                ok = verify_sha256(job, part_path, f["sha"], done, fsize)
                if job["state"] != "downloading":
                    return
                if not ok:
                    for stale in (part_path, part_path + ".aria2"):
                        try:
                            if os.path.exists(stale):
                                os.remove(stale)
                        except OSError:
                            pass
                    raise RuntimeError("The file failed its integrity check. Try downloading again.")
            os.replace(part_path, os.path.join(MODELS, base))
            done += fsize
            job["done"] = done
        job["model"] = register(os.path.join(MODELS, files[0]["path"].split("/")[-1]))
        job["state"] = "done"
    except Exception as e:  # shown in the page
        job["state"], job["error"] = "error", str(e)


# ---------- persistent KV-cache slots ----------
slot_lock = threading.Lock()
last_active_slot = {"model": "", "chat": "", "promptHash": ""}


def slot_key(model_id, chat_id):
    raw = f"{model_id}::{chat_id}".encode("utf-8", errors="replace")
    return "slot_" + hashlib.sha256(raw).hexdigest()[:24] + ".bin"


def _load_slot_index():
    try:
        if os.path.exists(SLOTS_INDEX):
            with open(SLOTS_INDEX, encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
    except Exception:
        pass
    return {}


def _save_slot_index(idx):
    os.makedirs(SLOTS_DIR, exist_ok=True)
    tmp = SLOTS_INDEX + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(idx, f)
    os.replace(tmp, SLOTS_INDEX)


def _prune_slots(idx):
    # Drop missing files first
    for k in list(idx.keys()):
        fp = os.path.join(SLOTS_DIR, idx[k].get("filename", ""))
        if not idx[k].get("filename") or not os.path.isfile(fp):
            idx.pop(k, None)
        else:
            idx[k]["bytes"] = os.path.getsize(fp)
    total = sum(v.get("bytes", 0) for v in idx.values())
    if total > SLOT_CAP_BYTES:
        for k, v in sorted(idx.items(), key=lambda kv: kv[1].get("lastUsed", 0)):
            if total <= SLOT_CAP_BYTES:
                break
            fp = os.path.join(SLOTS_DIR, v.get("filename", ""))
            try:
                if os.path.isfile(fp):
                    os.remove(fp)
            except OSError:
                pass
            total -= v.get("bytes", 0)
            idx.pop(k, None)
    return total


def _llama_slot_action(action, filename, timeout=20):
    url = f"http://127.0.0.1:{A.ui_port}/slots/0?action={quote(action)}"
    req = Request(url, data=json.dumps({"filename": filename}).encode("utf-8"),
                  headers={"Content-Type": "application/json"}, method="POST")
    with urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace") or "{}")


def slot_cache_info():
    with slot_lock:
        idx = _load_slot_index()
        total = _prune_slots(idx)
        _save_slot_index(idx)
        return {"count": len(idx), "totalBytes": total, "capBytes": SLOT_CAP_BYTES, "dir": SLOTS_DIR}


def slot_cache_save(model_id, chat_id, prompt_hash="", timeout=20):
    if not isinstance(model_id, str) or not model_id or not isinstance(chat_id, str) or not chat_id:
        raise ValueError("Missing model or chat id")
    os.makedirs(SLOTS_DIR, exist_ok=True)
    fname = slot_key(model_id, chat_id)
    try:
        res = _llama_slot_action("save", fname, timeout=timeout)
    except Exception as e:
        return {"ok": False, "supported": False, "error": str(e)}
    fp = os.path.join(SLOTS_DIR, fname)
    if not os.path.isfile(fp):
        return {"ok": False, "supported": False, "error": "Slot file was not created (is --slot-save-path enabled?)"}
    size_bytes = os.path.getsize(fp)
    with slot_lock:
        idx = _load_slot_index()
        idx[fname] = {
            "filename": fname,
            "model": model_id[:160],
            "chat": chat_id[:80],
            "promptHash": str(prompt_hash or "")[:64],
            "bytes": size_bytes,
            "lastUsed": time.time(),
        }
        total = _prune_slots(idx)
        _save_slot_index(idx)
        last_active_slot.update({"model": model_id, "chat": chat_id, "promptHash": str(prompt_hash or "")})
    return {"ok": True, "supported": True, "filename": fname, "bytes": size_bytes, "totalBytes": total, "capBytes": SLOT_CAP_BYTES, "timings": res.get("timings")}


def slot_cache_restore(model_id, chat_id, prompt_hash=""):
    if not isinstance(model_id, str) or not model_id or not isinstance(chat_id, str) or not chat_id:
        raise ValueError("Missing model or chat id")
    fname = slot_key(model_id, chat_id)
    fp = os.path.join(SLOTS_DIR, fname)
    if not os.path.isfile(fp):
        return {"ok": False, "found": False}
    with slot_lock:
        idx = _load_slot_index()
        meta = idx.get(fname)
        if not meta or meta.get("model") != model_id[:160]:
            return {"ok": False, "found": False}
        if prompt_hash and meta.get("promptHash") and meta.get("promptHash") != str(prompt_hash)[:64]:
            return {"ok": False, "found": False, "stale": True}
    try:
        res = _llama_slot_action("restore", fname)
    except Exception as e:
        return {"ok": False, "found": True, "error": str(e)}
    with slot_lock:
        idx = _load_slot_index()
        if fname in idx:
            idx[fname]["lastUsed"] = time.time()
            _save_slot_index(idx)
        last_active_slot.update({"model": model_id, "chat": chat_id, "promptHash": str(prompt_hash or "")})
    return {"ok": True, "found": True, "nRestored": res.get("n_restored", 0)}


def slot_cache_clear():
    removed = 0
    with slot_lock:
        os.makedirs(SLOTS_DIR, exist_ok=True)
        for name in os.listdir(SLOTS_DIR):
            if name.endswith(".bin") or name.startswith("slot_"):
                fp = os.path.join(SLOTS_DIR, name)
                try:
                    if os.path.isfile(fp):
                        os.remove(fp)
                        removed += 1
                except OSError:
                    pass
        _save_slot_index({})
    return {"ok": True, "removed": removed, "totalBytes": 0, "capBytes": SLOT_CAP_BYTES}


def public(j):
    return {k: v for k, v in j.items() if k != "proc"}


# ---------- graceful shutdown ----------
shutdown_lock = threading.Lock()
shutdown_started = False


def _kill_ui_port_pids():
    """Find and terminate processes listening on A.ui_port (Windows)."""
    pids = set()
    port_suffix = f":{int(A.ui_port)}"
    my_pid = os.getpid()
    try:
        out = subprocess.check_output(
            ["netstat.exe", "-ano", "-p", "tcp"],
            stderr=subprocess.DEVNULL, creationflags=NOWIN, timeout=5
        ).decode("utf-8", errors="replace")
        for line in out.splitlines():
            parts = line.split()
            if len(parts) < 5 or parts[0].upper() != "TCP" or parts[3].upper() != "LISTENING":
                continue
            local_addr = parts[1]
            if local_addr.endswith(port_suffix):
                try:
                    pid = int(parts[4])
                except ValueError:
                    continue
                if pid > 4 and pid != my_pid:
                    pids.add(pid)
    except Exception:
        pass
    for pid in pids:
        try:
            subprocess.run(
                ["taskkill.exe", "/f", "/t", "/pid", str(pid)],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                creationflags=NOWIN, timeout=5
            )
        except Exception:
            pass
    return sorted(pids)


def _remove_daemon_state():
    state_path = os.path.join(A.base, "daemon-state.json")
    try:
        if os.path.isfile(state_path):
            os.remove(state_path)
    except OSError:
        pass


def shutdown_all(save_cache=True):
    """Cancel downloads, best-effort save active KV slot, then asynchronously stop llama-server and studio.py."""
    global shutdown_started
    with shutdown_lock:
        if shutdown_started:
            return {"ok": True, "stopping": True, "alreadyStopping": True}
        shutdown_started = True

    cancelled = 0
    for job in list(jobs.values()):
        if job.get("state") == "downloading":
            job["state"] = "cancelled"
            cancelled += 1
            proc = job.get("proc")
            if proc:
                try:
                    proc.terminate()
                except Exception:
                    pass

    saved_slot = {"ok": False, "reason": "skipped" if not save_cache else "no active slot"}
    if save_cache and last_active_slot.get("model") and last_active_slot.get("chat"):
        try:
            saved_slot = slot_cache_save(
                last_active_slot["model"],
                last_active_slot["chat"],
                last_active_slot.get("promptHash", ""),
                timeout=5,
            )
        except Exception as e:
            saved_slot = {"ok": False, "error": str(e)}

    stopped_comfy = False
    try:
        if comfy_state.get("started_by_sl") and comfy_state.get("proc") is not None:
            res = stop_comfyui()
            stopped_comfy = bool(res.get("stopped"))
    except Exception:
        pass
    try:
        code_exec_stop()
    except Exception:
        pass

    def _teardown():
        time.sleep(0.25)
        _kill_ui_port_pids()
        _remove_daemon_state()
        srv = globals().get("server")
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
        time.sleep(0.2)
        os._exit(0)

    threading.Thread(target=_teardown, daemon=True).start()
    return {"ok": True, "stopping": True, "savedSlot": saved_slot, "cancelledDownloads": cancelled, "stoppedComfy": stopped_comfy}


# ---------- local config (never returns raw API keys) ----------
config_lock = threading.Lock()
COMFY_SUBFOLDERS = (
    "checkpoints", "loras", "vae", "controlnet",
    "upscale_models", "text_encoders", "clip",
    "embeddings", "diffusion_models", "unet",
)
MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft")
PICKLE_EXTS = (".ckpt", ".pt", ".pth", ".bin")


def _load_config():
    try:
        if os.path.isfile(CONFIG_PATH):
            with open(CONFIG_PATH, encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
    except Exception:
        pass
    return {}


def _save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, CONFIG_PATH)


def _get_token(name):
    env_map = {
        "civitaiKey": "CIVITAI_API_KEY",
        "hfToken": "HF_TOKEN",
        "githubToken": "GITHUB_TOKEN",
    }
    cfg = _load_config()
    val = str(cfg.get(name) or "").strip()
    if val:
        return val
    env_name = env_map.get(name, "")
    return str(os.environ.get(env_name) or "").strip() if env_name else ""


def _effective_comfy_port():
    cfg = _load_config()
    p = cfg.get("comfyPort") or comfy_state.get("detected_port") or A.comfy_port or 8188
    try:
        p = int(p)
        return p if 1 <= p <= 65535 else 8188
    except (TypeError, ValueError):
        return 8188


def _comfy_base_url(port=None):
    return f"http://127.0.0.1:{int(port or _effective_comfy_port())}"


# ---------- ComfyUI discovery, extra_model_paths.yaml & lifecycle ----------
comfy_lock = threading.Lock()
comfy_state = {
    "proc": None,
    "started_by_sl": False,
    "detected_port": None,
    "last_scan": None,
    "last_scan_at": 0.0,
    "tag_cache_path": "",
    "tag_cache_mtime": 0.0,
    "tag_cache": [],
}
meta_cache_lock = threading.Lock()
_VALID_FAMILIES = ("illustrious", "noobai", "pony", "sdxl", "flux", "sd3", "sd15", "other")
_MAX_ST_HEADER_BYTES = 4 * 1024 * 1024


def parse_extra_model_paths(yaml_path, base_dir=""):
    """Lightweight stdlib parser for ComfyUI's extra_model_paths.yaml."""
    out = {}
    if not yaml_path or not os.path.isfile(yaml_path):
        return out
    try:
        with open(yaml_path, encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
    except OSError:
        return out
    section = None
    sec_base = ""
    raw_entries = []
    for raw in lines:
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "#" in stripped:
            # Strip inline comments outside quotes
            q = None
            for idx, ch in enumerate(stripped):
                if ch in ("'", '"') and (idx == 0 or stripped[idx - 1] != "\\"):
                    q = None if q == ch else (ch if q is None else q)
                elif ch == "#" and q is None:
                    stripped = stripped[:idx].strip()
                    break
        if not stripped or ":" not in stripped:
            continue
        indent = len(raw) - len(raw.lstrip(" \t"))
        key, val = stripped.split(":", 1)
        key = key.strip().strip("\"'")
        val = val.strip().strip("\"'")
        if indent == 0 and not val:
            if section and raw_entries:
                for k, v in raw_entries:
                    if k in COMFY_SUBFOLDERS:
                        for part in [p.strip() for p in re.split(r"[\r\n|]+", v) if p.strip()]:
                            full = part if os.path.isabs(part) else os.path.normpath(os.path.join(sec_base or base_dir, part))
                            out.setdefault(k, [])
                            if full not in out[k]:
                                out[k].append(full)
            section = key
            sec_base = ""
            raw_entries = []
        elif section:
            if key == "base_path" and val:
                sec_base = val if os.path.isabs(val) else os.path.normpath(os.path.join(base_dir, val))
            elif val:
                raw_entries.append((key, val))
    if section and raw_entries:
        for k, v in raw_entries:
            if k in COMFY_SUBFOLDERS:
                for part in [p.strip() for p in re.split(r"[\r\n|]+", v) if p.strip()]:
                    full = part if os.path.isabs(part) else os.path.normpath(os.path.join(sec_base or base_dir, part))
                    out.setdefault(k, [])
                    if full not in out[k]:
                        out[k].append(full)
    return out


def _find_embedded_python(parent_dir):
    """Support both modern 'python_embedded' and legacy misspelled 'python_embeded'."""
    if not parent_dir:
        return ""
    for folder in ("python_embedded", "python_embeded"):
        py = os.path.join(parent_dir, folder, "python.exe")
        if os.path.isfile(py):
            return py
    return ""


def _extract_port_from_bat(bat_path):
    try:
        with open(bat_path, "r", encoding="utf-8", errors="replace") as f:
            txt = f.read(8192)
        m = re.search(r"--port(?:=|\s+)(\d{2,5})", txt)
        if m:
            p = int(m[1])
            if 1 <= p <= 65535:
                return p
    except OSError:
        pass
    return None


def _looks_like_comfy_dir(path):
    """Return True if path looks like a valid ComfyUI install root."""
    if not path or not os.path.isdir(path):
        return False
    has_main = os.path.isfile(os.path.join(path, "main.py"))
    has_nodes = os.path.isfile(os.path.join(path, "nodes.py"))
    has_models = os.path.isdir(os.path.join(path, "models"))
    if has_main and has_nodes and has_models:
        return True
    if os.path.isfile(os.path.join(path, "resources", "ComfyUI", "main.py")):
        return True
    if os.path.isfile(os.path.join(path, "ComfyUI", "main.py")):
        return False  # Parent portable wrapper; caller resolves child ComfyUI/
    return False


def _resolve_comfy_inner_dir(raw_dir):
    """Accept either inner ComfyUI/ root, Desktop app root, or outer ComfyUI_windows_portable wrapper."""
    install_dir = os.path.normpath(str(raw_dir or "").strip())
    if not install_dir or not os.path.isdir(install_dir):
        return ""
    if os.path.isfile(os.path.join(install_dir, "main.py")) and os.path.isfile(os.path.join(install_dir, "nodes.py")):
        return install_dir
    for sub in (os.path.join("resources", "ComfyUI"), "ComfyUI"):
        cand = os.path.join(install_dir, sub)
        if os.path.isfile(os.path.join(cand, "main.py")):
            return cand
    return install_dir


def _detect_comfy_variant(install_dir):
    norm = install_dir.replace("\\", "/").lower()
    parent = os.path.dirname(os.path.normpath(install_dir))
    if "stabilitymatrix" in norm:
        return "stability-matrix"
    if "pinokio" in norm:
        return "pinokio"
    if _find_embedded_python(parent) or "comfyui_windows_portable" in norm:
        return "portable"
    if "@comfyorgcomfyui-electron" in norm or os.path.isfile(os.path.join(install_dir, "ComfyUI.exe")):
        return "desktop"
    return "source"


def _detect_comfy_launchers(install_dir, variant):
    """Discover all allow-listed launchers inside install_dir (or portable parent)."""
    launchers = []
    seen_ids = set()
    parent = os.path.dirname(os.path.normpath(install_dir))
    parent_real = os.path.realpath(parent)
    install_real = os.path.realpath(install_dir)

    def add(item):
        if item["id"] in seen_ids:
            return
        seen_ids.add(item["id"])
        launchers.append(item)

    if variant == "portable":
        # Prefer run_nvidia_gpu.bat first, then fast fp16, then other run_*.bat files
        preferred = [
            "run_nvidia_gpu.bat",
            "run_nvidia_gpu_fast_fp16_accumulation.bat",
            "run_amd_gpu.bat",
            "run_cpu.bat",
        ]
        bat_names = []
        try:
            for fn in os.listdir(parent):
                low = fn.lower()
                if low.endswith(".bat") and low.startswith("run_") and len(fn) <= 120:
                    bat_names.append(fn)
        except OSError:
            pass
        ordered = [b for b in preferred if any(x.lower() == b for x in bat_names)]
        ordered += sorted([x for x in bat_names if x.lower() not in preferred], key=str.lower)
        for fn in ordered[:10]:
            bp = os.path.join(parent, fn)
            rbp = os.path.realpath(bp)
            if os.path.isfile(rbp) and rbp.startswith(parent_real + os.sep):
                pretty = fn
                if fn.lower() == "run_nvidia_gpu.bat":
                    pretty = "run_nvidia_gpu.bat (Recommended)"
                add({
                    "id": f"bat:{fn}",
                    "label": pretty,
                    "filename": fn,
                    "kind": "bat",
                    "exe": rbp,
                    "cwd": parent_real,
                    "script": "",
                    "embedded": False,
                    "portHint": _extract_port_from_bat(rbp),
                })
        emb_py = _find_embedded_python(parent)
        if emb_py and os.path.isfile(os.path.join(install_dir, "main.py")):
            emb_folder = os.path.basename(os.path.dirname(emb_py))
            add({
                "id": "py:embedded",
                "label": f"{emb_folder}\\python.exe (Direct)",
                "filename": f"{emb_folder}\\python.exe",
                "kind": "python",
                "exe": os.path.realpath(emb_py),
                "cwd": parent_real,
                "script": os.path.join(install_real, "main.py"),
                "embedded": True,
                "portHint": None,
            })

    if variant == "desktop":
        for exe in (
            os.path.join(install_dir, "ComfyUI.exe"),
            os.path.join(parent, "ComfyUI.exe"),
        ):
            if os.path.isfile(exe):
                rexe = os.path.realpath(exe)
                add({
                    "id": "exe:desktop",
                    "label": os.path.basename(rexe),
                    "filename": os.path.basename(rexe),
                    "kind": "exe",
                    "exe": rexe,
                    "cwd": os.path.dirname(rexe),
                    "script": "",
                    "embedded": False,
                    "portHint": None,
                })

    for rel in (
        os.path.join("venv", "Scripts", "python.exe"),
        os.path.join(".venv", "Scripts", "python.exe"),
        os.path.join("venv", "bin", "python"),
        os.path.join(".venv", "bin", "python"),
    ):
        vp = os.path.join(install_dir, rel)
        if os.path.isfile(vp):
            rvp = os.path.realpath(vp)
            add({
                "id": f"py:{rel.replace(os.sep, '/')}",
                "label": f"{rel} (Venv)",
                "filename": rel,
                "kind": "python",
                "exe": rvp,
                "cwd": install_real,
                "script": os.path.join(install_real, "main.py"),
                "embedded": False,
                "portHint": None,
            })

    if os.path.isfile(os.path.join(install_dir, "main.py")):
        py = shutil.which("python") or shutil.which("python3") or ""
        if py:
            add({
                "id": "py:system",
                "label": "System Python (Direct)",
                "filename": os.path.basename(py),
                "kind": "python",
                "exe": py,
                "cwd": install_real,
                "script": os.path.join(install_real, "main.py"),
                "embedded": False,
                "portHint": None,
            })
    return launchers


def _detect_comfy_launcher(install_dir, variant, launcher_id=""):
    launchers = _detect_comfy_launchers(install_dir, variant)
    if not launchers:
        return None
    if launcher_id:
        match = next((x for x in launchers if x["id"] == launcher_id), None)
        if match:
            return match
    return launchers[0]


def _find_danbooru_tag_file(install_dir):
    parent = os.path.dirname(os.path.normpath(install_dir))
    for base in (parent, install_dir):
        if not base or not os.path.isdir(base):
            continue
        for fn in ("danbooru_tags.txt", "danbooru.csv", "tags.txt"):
            cand = os.path.join(base, fn)
            if os.path.isfile(cand):
                return cand
        try:
            for fn in os.listdir(base):
                low = fn.lower()
                if "danbooru" in low and low.endswith((".txt", ".csv")):
                    cand = os.path.join(base, fn)
                    if os.path.isfile(cand):
                        return cand
        except OSError:
            pass
    return ""


def _load_tag_index(tag_path):
    """Parse local danbooru_tags.txt safely with bounded memory (max 16 MB / 120k tags)."""
    if not tag_path or not os.path.isfile(tag_path):
        return []
    try:
        st = os.stat(tag_path)
    except OSError:
        return []
    with comfy_lock:
        if comfy_state["tag_cache_path"] == tag_path and comfy_state["tag_cache_mtime"] == st.st_mtime and comfy_state["tag_cache"]:
            return comfy_state["tag_cache"]
    tags = []
    seen = set()
    bytes_read = 0
    try:
        with open(tag_path, "r", encoding="utf-8", errors="replace") as f:
            for raw in f:
                bytes_read += len(raw)
                if bytes_read > 16 * 1024 * 1024 or len(tags) >= 120000:
                    break
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                tag = line
                count = 0
                if "," in line:
                    parts = [p.strip() for p in line.split(",")]
                    tag = parts[0]
                    for p in parts[1:]:
                        if p.isdigit():
                            count = int(p)
                            break
                elif "\t" in line:
                    parts = line.split("\t")
                    tag = parts[0].strip()
                    if len(parts) > 1 and parts[1].strip().isdigit():
                        count = int(parts[1].strip())
                else:
                    m = re.match(r"^(\S+)\s+(\d+)$", line)
                    if m:
                        tag, count = m[1], int(m[2])
                tag = tag.strip().lower()
                if not tag or len(tag) > 100 or tag in seen:
                    continue
                seen.add(tag)
                tags.append((tag, count))
    except OSError:
        return []
    tags.sort(key=lambda x: (-x[1], x[0]))
    with comfy_lock:
        comfy_state["tag_cache_path"] = tag_path
        comfy_state["tag_cache_mtime"] = st.st_mtime
        comfy_state["tag_cache"] = tags
    return tags


def search_danbooru_tags(query, limit=20):
    disc = discover_comfyui(force=False)
    tag_file = disc.get("tagFile") or ""
    if not tag_file:
        return {"tagFile": "", "total": 0, "items": []}
    tags = _load_tag_index(tag_file)
    q = str(query or "").strip().lower().replace(" ", "_")
    lim = max(1, min(40, int(limit or 20)))
    if not q:
        return {"tagFile": tag_file, "total": len(tags), "items": [{"tag": t, "count": c} for t, c in tags[:lim]]}
    q_space = q.replace("_", " ")
    prefix = []
    substr = []
    for t, c in tags:
        t_space = t.replace("_", " ")
        if t.startswith(q) or t_space.startswith(q_space):
            prefix.append({"tag": t, "count": c})
            if len(prefix) >= lim:
                break
        elif len(substr) < lim and (q in t or q_space in t_space):
            substr.append({"tag": t, "count": c})
    items = (prefix + substr)[:lim]
    return {"tagFile": tag_file, "total": len(tags), "items": items}


def _count_subfolder_models(models_dir, extra_dirs):
    counts = {}
    for sub in COMFY_SUBFOLDERS:
        seen = set()
        total_bytes = 0
        roots = []
        primary = os.path.join(models_dir, sub) if models_dir else ""
        if primary and os.path.isdir(primary):
            roots.append(primary)
        for ex in extra_dirs.get(sub, []):
            if os.path.isdir(ex):
                roots.append(ex)
        for r in roots:
            try:
                for dirpath, _dirs, files in os.walk(r):
                    for fn in files:
                        if fn.lower().endswith(MODEL_EXTS):
                            fp = os.path.normpath(os.path.join(dirpath, fn))
                            if fp not in seen:
                                seen.add(fp)
                                try:
                                    total_bytes += os.path.getsize(fp)
                                except OSError:
                                    pass
            except OSError:
                pass
        if seen:
            counts[sub] = {"count": len(seen), "bytes": total_bytes}
    return counts


def _describe_comfy_install(raw_dir, port_hint=None):
    install_dir = _resolve_comfy_inner_dir(raw_dir)
    if not _looks_like_comfy_dir(install_dir):
        return None
    variant = _detect_comfy_variant(install_dir)
    parent_dir = os.path.dirname(os.path.normpath(install_dir)) if variant == "portable" else install_dir
    models_dir = os.path.join(install_dir, "models")
    if not os.path.isdir(models_dir):
        # ComfyUI Desktop commonly keeps user models in Documents/ComfyUI/models
        alt_models = os.path.join(os.path.expanduser("~"), "Documents", "ComfyUI", "models")
        models_dir = alt_models if os.path.isdir(alt_models) else models_dir
    extra_yaml = os.path.join(install_dir, "extra_model_paths.yaml")
    extra_dirs = parse_extra_model_paths(extra_yaml, install_dir) if os.path.isfile(extra_yaml) else {}
    launchers = _detect_comfy_launchers(install_dir, variant)
    default_launcher = launchers[0] if launchers else None
    effective_port_hint = port_hint or (default_launcher.get("portHint") if default_launcher else None)
    subfolders = _count_subfolder_models(models_dir, extra_dirs)
    tag_file = _find_danbooru_tag_file(install_dir)
    return {
        "installDir": install_dir,
        "wrapperDir": parent_dir,
        "variant": variant,
        "modelsDir": models_dir if os.path.isdir(models_dir) else "",
        "extraModelPathsFile": extra_yaml if os.path.isfile(extra_yaml) else "",
        "extraModelDirs": extra_dirs,
        "subfolders": subfolders,
        "totalModels": sum(v["count"] for v in subfolders.values()),
        "totalBytes": sum(v["bytes"] for v in subfolders.values()),
        "hasLauncher": bool(default_launcher),
        "launcherKind": default_launcher["kind"] if default_launcher else "",
        "launcherExe": default_launcher["exe"] if default_launcher else "",
        "launchers": [
            {"id": l["id"], "label": l["label"], "filename": l["filename"], "kind": l["kind"], "portHint": l["portHint"]}
            for l in launchers
        ],
        "tagFile": tag_file,
        "portHint": effective_port_hint,
    }


def _scan_running_comfy():
    """Inspect active processes for ComfyUI main.py / executable and any --port flag."""
    found = []
    if os.name == "nt":
        try:
            cmd = [
                "powershell", "-NoProfile", "-Command",
                "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'ComfyUI' -or $_.CommandLine -match 'main\\.py' } | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
            ]
            raw = subprocess.run(cmd, capture_output=True, text=True, timeout=6, creationflags=NOWIN).stdout.strip()
            if raw:
                items = json.loads(raw)
                if isinstance(items, dict):
                    items = [items]
                for item in items:
                    cl = str(item.get("CommandLine") or "")
                    if "comfyui" not in cl.lower() and not re.search(r"comfyui[/\\]main\.py", cl, re.IGNORECASE):
                        continue
                    port_m = re.search(r"--port(?:=|\s+)(\d{2,5})", cl)
                    port_hint = int(port_m[1]) if port_m else None
                    m = re.search(r'(["\']?)([A-Za-z]:\\[^"\']*?ComfyUI)\\main\.py\1', cl, re.IGNORECASE)
                    if m:
                        found.append((m[2], port_hint))
                    elif item.get("ExecutablePath") and "comfy" in str(item["ExecutablePath"]).lower():
                        found.append((os.path.dirname(item["ExecutablePath"]), port_hint))
        except Exception:
            pass
    return found


def _fixed_drives():
    if os.name != "nt":
        return ["/"]
    drives = []
    try:
        mask = ctypes.windll.kernel32.GetLogicalDrives()
        for i in range(26):
            if mask & (1 << i):
                letter = chr(ord("A") + i)
                root = f"{letter}:\\"
                if os.path.isdir(root):
                    drives.append(root)
    except Exception:
        for letter in ("C", "D", "E", "F"):
            root = f"{letter}:\\"
            if os.path.isdir(root):
                drives.append(root)
    return drives


def _scan_windows_shortcuts():
    paths = []
    if os.name != "nt":
        return paths
    try:
        ps = (
            "$ws=New-Object -ComObject WScript.Shell; "
            "$roots=@([Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('Programs')); "
            "$out=@(); foreach($r in $roots){ if(Test-Path $r){ "
            "Get-ChildItem $r -Recurse -Filter '*comfy*.lnk' -ErrorAction SilentlyContinue | ForEach-Object { "
            "try { $t=$ws.CreateShortcut($_.FullName).TargetPath; if($t){$out+=$t} } catch {} } } }; "
            "$out | ConvertTo-Json -Compress"
        )
        raw = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=6, creationflags=NOWIN).stdout.strip()
        if raw:
            items = json.loads(raw)
            if isinstance(items, str):
                items = [items]
            for t in items:
                if t and os.path.exists(t):
                    paths.append(os.path.dirname(t))
    except Exception:
        pass
    return paths


def _check_comfy_http(port=None, timeout=1.5):
    url = _comfy_base_url(port) + "/system_stats"
    try:
        with urlopen(Request(url), timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
    except Exception:
        pass
    return None


def _known_windows_folders():
    """Return real Desktop/Documents/Downloads paths including localized & OneDrive-redirected folders."""
    home = os.path.expanduser("~")
    folders = []
    seen = set()

    def add(p):
        if p and os.path.isdir(p):
            k = os.path.normpath(p).lower()
            if k not in seen:
                seen.add(k)
                folders.append(os.path.normpath(p))

    if os.name == "nt":
        try:
            ps = (
                "@{desktop=[Environment]::GetFolderPath('Desktop');"
                "docs=[Environment]::GetFolderPath('MyDocuments')} | ConvertTo-Json -Compress"
            )
            raw = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=4, creationflags=NOWIN).stdout.strip()
            if raw:
                data = json.loads(raw)
                add(data.get("desktop"))
                add(data.get("docs"))
        except Exception:
            pass
    for env_k in ("OneDrive", "OneDriveConsumer", "OneDriveCommercial"):
        od = os.environ.get(env_k, "")
        if od:
            for sub in ("Desktop", "Documents", "Documenti", "Downloads", "Download"):
                add(os.path.join(od, sub))
    for sub in ("Desktop", "Documents", "Documenti", "Downloads", "Download"):
        add(os.path.join(home, sub))
    return folders


def _candidate_comfy_dirs():
    seen = set()
    out = []

    def add(p, port_hint=None):
        if not p:
            return
        np = os.path.normpath(p)
        key = np.lower()
        if key not in seen:
            seen.add(key)
            out.append((np, port_hint))

    cfg = _load_config()
    if cfg.get("comfyInstallDir"):
        add(cfg["comfyInstallDir"], cfg.get("comfyPort"))
    if A.comfy_dir:
        add(A.comfy_dir, A.comfy_port)
    for rp, ph in _scan_running_comfy():
        add(rp, ph)
    home = os.path.expanduser("~")
    local_app = os.environ.get("LOCALAPPDATA", "")
    app_data = os.environ.get("APPDATA", "")
    for kf in _known_windows_folders():
        add(os.path.join(kf, "ComfyUI"))
        add(os.path.join(kf, "ComfyUI_windows_portable", "ComfyUI"))
        add(os.path.join(kf, "ComfyUI_windows_portable"))
        try:
            for entry in os.listdir(kf):
                if "comfy" in entry.lower():
                    p = os.path.join(kf, entry)
                    if os.path.isdir(p):
                        add(p)
                        add(os.path.join(p, "ComfyUI"))
        except OSError:
            pass
    direct = [
        os.path.join(home, "ComfyUI"),
        os.path.join(home, "ComfyUI_windows_portable", "ComfyUI"),
        os.path.join(home, "ComfyUI_windows_portable"),
        os.path.join(home, "pinokio", "api", "comfyui.git", "app"),
        os.path.join(local_app, "Programs", "@comfyorgcomfyui-electron") if local_app else "",
        os.path.join(local_app, "ComfyUI") if local_app else "",
        os.path.join(app_data, "ComfyUI") if app_data else "",
        os.path.join(app_data, "StabilityMatrix", "Packages", "ComfyUI") if app_data else "",
        os.path.join(app_data, "StabilityMatrix", "Data", "Packages", "ComfyUI") if app_data else "",
    ]
    for p in direct:
        add(p)
    for sp in _scan_windows_shortcuts():
        add(sp)
        add(os.path.join(sp, "ComfyUI"))
    # Bounded depth <= 2 scan across fixed drive roots & common AI folders
    skip = {"windows", "program files", "program files (x86)", "programdata", "$recycle.bin", "system volume information", "recovery", "perflogs", "node_modules", ".git"}
    common_parents = ("ai", "apps", "tools", "dev", "ml", "sd", "image", "images", "models", "stabilitymatrix", "pinokio", "users", "games", "projects")
    for drive in _fixed_drives():
        add(os.path.join(drive, "ComfyUI"))
        add(os.path.join(drive, "ComfyUI_windows_portable", "ComfyUI"))
        try:
            for name in os.listdir(drive):
                low = name.lower()
                if low in skip:
                    continue
                p1 = os.path.join(drive, name)
                if not os.path.isdir(p1):
                    continue
                if "comfy" in low:
                    add(p1)
                    add(os.path.join(p1, "ComfyUI"))
                if low in common_parents or "comfy" in low or "stability" in low:
                    try:
                        for sub in os.listdir(p1):
                            sl = sub.lower()
                            p2 = os.path.join(p1, sub)
                            if not os.path.isdir(p2):
                                continue
                            if "comfy" in sl:
                                add(p2)
                                add(os.path.join(p2, "ComfyUI"))
                            if sl == "packages" or sl == "data":
                                add(os.path.join(p2, "ComfyUI"))
                                add(os.path.join(p2, "Packages", "ComfyUI"))
                    except OSError:
                        pass
        except OSError:
            pass
    return out


def discover_comfyui(force=False):
    """Scan PC for ComfyUI installs (cached ~30s unless force=True)."""
    with comfy_lock:
        now = time.monotonic()
        if not force and comfy_state["last_scan"] and (now - comfy_state["last_scan_at"] < 30):
            cached = dict(comfy_state["last_scan"])
            cached["running"] = _check_comfy_http(cached.get("port")) is not None
            cached["startedBySL"] = bool(comfy_state["started_by_sl"])
            return cached

    installs = []
    seen_real = set()
    detected_port = None
    for cand, ph in _candidate_comfy_dirs():
        if ph and not detected_port:
            detected_port = ph
        info_obj = _describe_comfy_install(cand, ph)
        if not info_obj:
            continue
        rp = os.path.realpath(info_obj["installDir"]).lower()
        if rp in seen_real:
            continue
        seen_real.add(rp)
        installs.append(info_obj)

    if detected_port:
        comfy_state["detected_port"] = detected_port

    cfg = _load_config()
    port = int(cfg.get("comfyPort") or detected_port or A.comfy_port or 8188)
    selected = None
    wanted_raw = _resolve_comfy_inner_dir(cfg["comfyInstallDir"]) if cfg.get("comfyInstallDir") else ""
    wanted = os.path.realpath(wanted_raw).lower() if wanted_raw and os.path.isdir(wanted_raw) else ""
    if wanted:
        selected = next((x for x in installs if os.path.realpath(x["installDir"]).lower() == wanted), None)
    if not selected and installs:
        selected = installs[0]
        # Auto-persist first discovered install so future calls are instant
        with config_lock:
            cur = _load_config()
            if not cur.get("comfyInstallDir"):
                cur["comfyInstallDir"] = selected["installDir"]
            if not cur.get("comfyModelsDir") and selected.get("modelsDir"):
                cur["comfyModelsDir"] = selected["modelsDir"]
            _save_config(cur)

    launchers = selected.get("launchers", []) if selected else []
    saved_lid = str(cfg.get("comfyLauncherId") or "")
    active_lid = saved_lid if any(l["id"] == saved_lid for l in launchers) else (launchers[0]["id"] if launchers else "")
    if not cfg.get("comfyPort") and selected and selected.get("portHint"):
        port = int(selected["portHint"])

    models_dir = cfg.get("comfyModelsDir") or (selected.get("modelsDir") if selected else "") or ""
    extra_dirs = selected.get("extraModelDirs", {}) if selected else {}
    offline_by_cat = _scan_offline_by_category(models_dir, extra_dirs) if models_dir or extra_dirs else {}
    model_meta = _build_offline_model_meta(models_dir, extra_dirs, offline_by_cat) if offline_by_cat else {}
    running = _check_comfy_http(port, timeout=1.2) is not None
    result = {
        "installed": bool(selected),
        "running": running,
        "port": port,
        "url": _comfy_base_url(port),
        "selected": selected,
        "installs": installs,
        "launchers": launchers,
        "launcherId": active_lid,
        "extraArgs": str(cfg.get("comfyExtraArgs") or ""),
        "tagFile": selected.get("tagFile", "") if selected else "",
        "modelsDir": models_dir,
        "extraModelDirs": extra_dirs,
        "subfolders": selected.get("subfolders", {}) if selected else {},
        "offlineModels": offline_by_cat,
        "modelMeta": model_meta,
        "startedBySL": bool(comfy_state["started_by_sl"]),
        "autoStartComfy": bool(cfg.get("autoStartComfy", False)),
    }
    with comfy_lock:
        comfy_state["last_scan"] = result
        comfy_state["last_scan_at"] = time.monotonic()
    return result


def _allowed_comfy_model_roots():
    disc = discover_comfyui(force=False)
    roots = {}
    base_models = disc.get("modelsDir") or ""
    if base_models and os.path.isdir(base_models):
        for sub in COMFY_SUBFOLDERS:
            roots.setdefault(sub, []).append(os.path.normpath(os.path.join(base_models, sub)))
    for sub, dirs in (disc.get("extraModelDirs") or {}).items():
        if sub in COMFY_SUBFOLDERS:
            for d in dirs:
                nd = os.path.normpath(d)
                roots.setdefault(sub, [])
                if nd not in roots[sub]:
                    roots[sub].append(nd)
    return base_models, roots


def scan_comfy_models():
    base_models, roots = _allowed_comfy_model_roots()
    items = []
    seen = set()
    total = 0
    for sub, dirs in roots.items():
        for d in dirs:
            if not os.path.isdir(d):
                continue
            try:
                for dirpath, _ds, files in os.walk(d):
                    for fn in files:
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in MODEL_EXTS:
                            continue
                        fp = os.path.normpath(os.path.join(dirpath, fn))
                        rp = os.path.realpath(fp)
                        if rp in seen:
                            continue
                        seen.add(rp)
                        try:
                            sz = os.path.getsize(fp)
                        except OSError:
                            sz = 0
                        total += sz
                        items.append({
                            "name": fn,
                            "relPath": os.path.relpath(fp, d).replace("\\", "/"),
                            "path": fp,
                            "subfolder": sub,
                            "size": sz,
                            "ext": ext,
                            "pickle": ext in PICKLE_EXTS,
                            "isExtra": bool(base_models and not rp.startswith(os.path.realpath(base_models) + os.sep)),
                        })
            except OSError:
                pass
    items.sort(key=lambda x: (x["subfolder"], x["name"].lower()))
    return {"modelsDir": base_models, "items": items, "totalBytes": total, "count": len(items)}


def delete_comfy_model(target_path):
    if not isinstance(target_path, str) or not target_path.strip():
        raise ValueError("Missing model file path")
    rp = os.path.realpath(target_path)
    if not os.path.isfile(rp):
        raise ValueError("Model file does not exist")
    if os.path.splitext(rp)[1].lower() not in MODEL_EXTS:
        raise ValueError("Refusing to delete non-model file type")
    _base, roots = _allowed_comfy_model_roots()
    allowed = False
    for dirs in roots.values():
        for d in dirs:
            rd = os.path.realpath(d)
            if rp.startswith(rd + os.sep):
                allowed = True
                break
        if allowed:
            break
    if not allowed:
        raise ValueError("Target file is outside configured ComfyUI model folders")
    os.remove(rp)
    with comfy_lock:
        comfy_state["last_scan_at"] = 0.0
    return {"ok": True, "deleted": target_path}


def _scan_offline_by_category(models_dir, extra_dirs):
    """Build ComfyUI-compatible relative model name lists straight from disk (no running ComfyUI needed)."""
    by_cat = {sub: [] for sub in COMFY_SUBFOLDERS}
    for sub in COMFY_SUBFOLDERS:
        seen = set()
        roots = []
        primary = os.path.join(models_dir, sub) if models_dir else ""
        if primary and os.path.isdir(primary):
            roots.append(primary)
        for ex in (extra_dirs or {}).get(sub, []):
            if os.path.isdir(ex):
                roots.append(ex)
        for r in roots:
            try:
                for dirpath, _ds, files in os.walk(r):
                    for fn in files:
                        ext = os.path.splitext(fn)[1].lower()
                        if ext not in MODEL_EXTS:
                            continue
                        fp = os.path.normpath(os.path.join(dirpath, fn))
                        rel = os.path.relpath(fp, r).replace("\\", "/")
                        key = rel.lower()
                        if key not in seen:
                            seen.add(key)
                            by_cat[sub].append(rel)
            except OSError:
                pass
        by_cat[sub].sort(key=str.lower)
    return by_cat


def _classify_model_filename(rel_path):
    s = str(rel_path or "").replace("\\", "/").lower()
    is_vpred = bool(re.search(r"(?:^|[^a-z])(?:v[-_ ]?pred|vpred|v[-_ ]?prediction)(?:[^a-z]|$)", s))
    is_schnell = "schnell" in s
    if re.search(r"\bnoob(?:ai)?\b|noob[_-]?ai|noobxl|nai[-_]?xl|rouwei|hassaku.*noob", s):
        return {"family": "noobai", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"illustrious|ilxl|\bil[-_ ]?v?\d|\bilsdxl|wai[-_ ]?(?:nsfw[-_ ]?)?(?:illust|il)|hassaku.*xl", s):
        return {"family": "illustrious", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"\bpony\b|pdxl|autismmix|ebara[_-]?pony|ponyrealism|cyberrealistic[_-]?pony|pony[-_ ]?diff", s):
        return {"family": "pony", "prediction": "epsilon", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"\bflux\b|flux\.?1|flux1|kontext|chroma", s):
        return {"family": "flux", "prediction": "flow", "variant": "schnell" if is_schnell else "dev", "source": "filename", "confidence": "high"}
    if re.search(r"\bsd[-_ ]?3(?:\.?5)?\b|stable[-_ ]?diffusion[-_ ]?3", s):
        return {"family": "sd3", "prediction": "flow", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"\bsd[-_ ]?xl\b|juggernaut|realvisxl|animagine|dreamshaper[_-]?xl|protovision|albedo|epicrealism[_-]?xl|\bxl[_-]?(?:base|turbo|lightning|v\d)", s):
        return {"family": "sdxl", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "filename", "confidence": "medium"}
    if re.search(r"\bsd[-_ ]?1\.?5\b|v1[-_ ]?5|dreamshaper[_-]?8|realisticvision|rev[-_ ]?animated|anything[-_ ]?v[345]|counterfeit|majicmix", s):
        return {"family": "sd15", "prediction": "epsilon", "variant": "", "source": "filename", "confidence": "medium"}
    if is_vpred:
        return {"family": "noobai", "prediction": "vpred", "variant": "", "source": "filename", "confidence": "low"}
    return {"family": "other", "prediction": "", "variant": "", "source": "unknown", "confidence": "low"}


def _map_civitai_base_model(base_model, base_model_type=""):
    bm = str(base_model or "").strip().lower()
    bmt = str(base_model_type or "").strip().lower()
    is_vpred = "vpred" in bmt or "v-pred" in bmt or "vpred" in bm
    if "noobai" in bm or "noob" in bm:
        return {"family": "noobai", "prediction": "vpred" if is_vpred else "epsilon", "variant": ""}
    if "illustrious" in bm:
        return {"family": "illustrious", "prediction": "vpred" if is_vpred else "epsilon", "variant": ""}
    if "pony" in bm:
        return {"family": "pony", "prediction": "epsilon", "variant": ""}
    if "flux" in bm:
        var = "schnell" if "flux.1 s" in bm or "schnell" in bm else "dev"
        return {"family": "flux", "prediction": "flow", "variant": var}
    if "sd 3" in bm or "sd3" in bm:
        return {"family": "sd3", "prediction": "flow", "variant": ""}
    if "sdxl" in bm or "xl" in bm:
        return {"family": "sdxl", "prediction": "vpred" if is_vpred else "epsilon", "variant": ""}
    if "sd 1.5" in bm or "sd 1.4" in bm or "sd1.5" in bm:
        return {"family": "sd15", "prediction": "epsilon", "variant": ""}
    return {"family": "other", "prediction": "", "variant": ""}


def _inspect_safetensors_header(file_path):
    """Read ONLY the 8-byte length + capped JSON header from a .safetensors file."""
    if not file_path or not file_path.lower().endswith(".safetensors") or not os.path.isfile(file_path):
        return None
    try:
        with open(file_path, "rb") as f:
            raw_len = f.read(8)
            if len(raw_len) != 8:
                return None
            hlen = int.from_bytes(raw_len, "little", signed=False)
            if hlen < 2 or hlen > _MAX_ST_HEADER_BYTES:
                return None
            raw_json = f.read(hlen)
            if len(raw_json) != hlen:
                return None
        header = json.loads(raw_json.decode("utf-8", errors="replace"))
        if not isinstance(header, dict):
            return None
    except Exception:
        return None

    meta = header.get("__metadata__") if isinstance(header.get("__metadata__"), dict) else {}
    parts = [
        str(meta.get("ss_base_model_version") or ""),
        str(meta.get("modelspec.architecture") or ""),
        str(meta.get("ss_sd_model_name") or ""),
        str(meta.get("ss_output_name") or ""),
        str(meta.get("modelspec.title") or ""),
        str(meta.get("modelspec.prediction_type") or ""),
        str(meta.get("v_pred") or ""),
    ]
    joined = " ".join(parts).lower()
    is_vpred = ("v-pred" in joined or "vpred" in joined or "v_prediction" in joined or str(meta.get("ss_v2") or "").lower() == "true" and "vpred" in joined)
    if "v-pred" in str(meta.get("modelspec.prediction_type") or "").lower() or str(meta.get("modelspec.prediction_type") or "").lower() == "v":
        is_vpred = True

    if "noobai" in joined or "noob_ai" in joined or "noobxl" in joined:
        return {"family": "noobai", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "header", "confidence": "high"}
    if "illustrious" in joined or "ilxl" in joined:
        return {"family": "illustrious", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "header", "confidence": "high"}
    if "pony" in joined or "pdxl" in joined:
        return {"family": "pony", "prediction": "epsilon", "variant": "", "source": "header", "confidence": "high"}
    if "flux" in joined:
        return {"family": "flux", "prediction": "flow", "variant": "schnell" if "schnell" in joined else "dev", "source": "header", "confidence": "high"}
    if "sd3" in joined or "stable-diffusion-3" in joined:
        return {"family": "sd3", "prediction": "flow", "variant": "", "source": "header", "confidence": "high"}
    if "sdxl" in joined or "sd_xl" in joined or "xl_base" in joined:
        return {"family": "sdxl", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "header", "confidence": "high"}
    if "sd_v1" in joined or "stable-diffusion-v1" in joined or "sd15" in joined or "v1-5" in joined:
        return {"family": "sd15", "prediction": "epsilon", "variant": "", "source": "header", "confidence": "high"}

    # Fallback: structural tensor key fingerprinting (sample first 150 keys)
    keys = [k for k in header.keys() if k != "__metadata__"][:200]
    kblob = "\n".join(keys).lower()
    if "double_blocks" in kblob or "single_blocks" in kblob:
        return {"family": "flux", "prediction": "flow", "variant": "dev", "source": "header", "confidence": "medium"}
    if "joint_blocks" in kblob:
        return {"family": "sd3", "prediction": "flow", "variant": "", "source": "header", "confidence": "medium"}
    if "lora_te1_" in kblob or "lora_te2_" in kblob or "conditioner.embedders.1" in kblob or "down_blocks.2.attentions" in kblob:
        return {"family": "sdxl", "prediction": "vpred" if is_vpred else "epsilon", "variant": "", "source": "header", "confidence": "medium"}
    if "lora_unet_down_blocks_3" in kblob or ("lora_te_text_model" in kblob and "lora_te1_" not in kblob):
        return {"family": "sd15", "prediction": "epsilon", "variant": "", "source": "header", "confidence": "medium"}
    if "input_blocks.8" in kblob and "conditioner.embedders.1" not in kblob:
        return {"family": "sd15", "prediction": "epsilon", "variant": "", "source": "header", "confidence": "low"}
    return None


def _load_model_meta_cache():
    try:
        if os.path.isfile(MODEL_META_CACHE_PATH):
            with open(MODEL_META_CACHE_PATH, encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
    except Exception:
        pass
    return {}


def _save_model_meta_cache(cache):
    tmp = MODEL_META_CACHE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, indent=2)
    os.replace(tmp, MODEL_META_CACHE_PATH)


def _find_model_file(models_dir, extra_dirs, category, rel_path):
    if category not in COMFY_SUBFOLDERS:
        return ""
    rel_clean = str(rel_path or "").replace("\\", "/").lstrip("/")
    if not rel_clean or "\x00" in rel_clean or ".." in rel_clean.split("/"):
        return ""
    roots = []
    primary = os.path.join(models_dir, category) if models_dir else ""
    if primary and os.path.isdir(primary):
        roots.append(primary)
    for ex in (extra_dirs or {}).get(category, []):
        if os.path.isdir(ex):
            roots.append(ex)
    for r in roots:
        r_real = os.path.realpath(r)
        cand = os.path.realpath(os.path.join(r, rel_clean.replace("/", os.sep)))
        if (cand == r_real or cand.startswith(r_real + os.sep)) and os.path.isfile(cand):
            return cand
    return ""


def _build_offline_model_meta(models_dir, extra_dirs, offline_by_cat):
    """Classify checkpoints & LoRAs using cache, filename/folder rules, and bounded safetensors headers."""
    out = {}
    with meta_cache_lock:
        cache = _load_model_meta_cache()
    dirty = False
    for cat in ("checkpoints", "loras"):
        for rel in (offline_by_cat or {}).get(cat, []):
            key = f"{cat}:{rel}"
            fp = _find_model_file(models_dir, extra_dirs, cat, rel)
            sig = None
            if fp:
                try:
                    st = os.stat(fp)
                    sig = [int(st.st_size), int(st.st_mtime)]
                except OSError:
                    sig = None
            cached = cache.get(key)
            if isinstance(cached, dict) and cached.get("family") in _VALID_FAMILIES:
                src = cached.get("source")
                # Manual overrides always win; Civitai & header entries stay valid while file signature matches
                if src == "manual" or (sig and cached.get("sig") == sig):
                    out[key] = {k: v for k, v in cached.items() if k != "sig"}
                    continue
            fn_info = _classify_model_filename(rel)
            hdr_info = _inspect_safetensors_header(fp) if fp else None
            # Prefer specific filename sub-family (illustrious/noobai/pony) over generic header "sdxl"
            chosen = fn_info
            if hdr_info:
                if fn_info["family"] in ("other", "sdxl") and hdr_info["family"] != "other":
                    chosen = hdr_info
                elif fn_info["family"] == "noobai" and hdr_info.get("prediction") == "vpred":
                    chosen = dict(fn_info, prediction="vpred")
            entry = {
                "family": chosen.get("family", "other"),
                "prediction": chosen.get("prediction", ""),
                "variant": chosen.get("variant", ""),
                "source": chosen.get("source", "unknown"),
                "confidence": chosen.get("confidence", "low"),
            }
            out[key] = entry
            if sig:
                cache[key] = dict(entry, sig=sig)
                dirty = True
    if dirty:
        with meta_cache_lock:
            try:
                _save_model_meta_cache(cache)
            except Exception:
                pass
    return out


def set_model_meta_override(category, rel_path, family, prediction="", variant=""):
    cat = str(category or "").strip()
    rel = str(rel_path or "").replace("\\", "/").strip()
    fam = str(family or "").strip().lower()
    if cat not in ("checkpoints", "loras") or not rel:
        raise ValueError("Valid category and model name are required")
    if fam not in _VALID_FAMILIES:
        raise ValueError("Invalid base model family")
    pred = str(prediction or "").strip().lower()
    if pred not in ("", "epsilon", "vpred", "flow"):
        pred = ""
    if fam in ("flux", "sd3"):
        pred = "flow"
    disc = discover_comfyui(force=False)
    fp = _find_model_file(disc.get("modelsDir", ""), disc.get("extraModelDirs", {}), cat, rel)
    sig = None
    if fp:
        try:
            st = os.stat(fp)
            sig = [int(st.st_size), int(st.st_mtime)]
        except OSError:
            pass
    key = f"{cat}:{rel}"
    entry = {
        "family": fam,
        "prediction": pred,
        "variant": str(variant or "").strip().lower()[:20],
        "source": "manual",
        "confidence": "high",
    }
    with meta_cache_lock:
        cache = _load_model_meta_cache()
        cache[key] = dict(entry, sig=sig) if sig else entry
        _save_model_meta_cache(cache)
    with comfy_lock:
        if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
            comfy_state["last_scan"]["modelMeta"][key] = entry
    return {"ok": True, "key": key, "meta": entry}


def identify_model_via_civitai(category, rel_path):
    cat = str(category or "").strip()
    rel = str(rel_path or "").replace("\\", "/").strip()
    if cat not in ("checkpoints", "loras") or not rel:
        raise ValueError("Valid category and model name are required")
    disc = discover_comfyui(force=False)
    fp = _find_model_file(disc.get("modelsDir", ""), disc.get("extraModelDirs", {}), cat, rel)
    if not fp:
        raise ValueError("Model file not found inside configured ComfyUI folders")
    h = hashlib.sha256()
    with open(fp, "rb") as f:
        while True:
            chunk = f.read(4 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    sha = h.hexdigest().upper()
    url = f"https://civitai.com/api/v1/model-versions/by-hash/{sha}"
    headers = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json"}
    api_key = _get_secret("civitaiApiKey", "CIVITAI_API_KEY")
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        with urlopen(Request(url, headers=headers), timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except HTTPError as e:
        if e.code == 404:
            return {"ok": False, "notFound": True, "sha256": sha, "error": "No matching model found on Civitai for this file hash."}
        return {"ok": False, "error": f"Civitai lookup failed (HTTP {e.code})."}
    except Exception as e:
        return {"ok": False, "error": f"Civitai lookup failed: {e}"}
    base_model = str(data.get("baseModel") or "")
    base_type = str(data.get("baseModelType") or "")
    mapped = _map_civitai_base_model(base_model, base_type)
    model_id = data.get("modelId")
    ver_id = data.get("id")
    label = str((data.get("model") or {}).get("name") or data.get("name") or "")[:120]
    st = os.stat(fp)
    entry = {
        "family": mapped["family"],
        "prediction": mapped["prediction"],
        "variant": mapped["variant"],
        "source": "civitai",
        "confidence": "high",
        "label": label,
        "civitaiBase": base_model[:60],
        "civitaiUrl": f"https://civitai.com/models/{model_id}?modelVersionId={ver_id}" if model_id and ver_id else "",
    }
    key = f"{cat}:{rel}"
    with meta_cache_lock:
        cache = _load_model_meta_cache()
        cache[key] = dict(entry, sig=[int(st.st_size), int(st.st_mtime)])
        _save_model_meta_cache(cache)
    with comfy_lock:
        if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
            comfy_state["last_scan"]["modelMeta"][key] = entry
    return {"ok": True, "key": key, "sha256": sha, "meta": entry}


def _comfy_log_tail(max_lines=140):
    n = max(10, min(400, int(max_lines or 140)))
    if not os.path.isfile(COMFY_LOG):
        return {"lines": [], "text": "", "exists": False}
    try:
        sz = os.path.getsize(COMFY_LOG)
        with open(COMFY_LOG, "rb") as f:
            if sz > 65536:
                f.seek(-65536, os.SEEK_END)
            raw = f.read().decode("utf-8", errors="replace")
        lines = raw.splitlines()[-n:]
        return {"lines": lines, "text": "\n".join(lines), "exists": True, "size": sz}
    except OSError as e:
        return {"lines": [], "text": str(e), "exists": False}


def _comfy_upload_image(body):
    import base64
    data_url = str(body.get("dataUrl") or "").strip()
    m = re.match(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", data_url, re.IGNORECASE)
    if not m:
        raise ValueError("Upload must be a PNG, JPEG, or WebP image data URL")
    img_ext = m[1].lower()
    if img_ext == "jpg":
        img_ext = "jpeg"
    raw = base64.b64decode(re.sub(r"\s+", "", m[2]), validate=False)
    if not raw or len(raw) > 20 * 1024 * 1024:
        raise ValueError("Image must be non-empty and under 20 MB")
    raw_name = os.path.basename(str(body.get("filename") or f"slm_{uuid.uuid4().hex[:8]}.{img_ext}").strip())
    clean_name = re.sub(r"[^A-Za-z0-9._-]", "_", raw_name)[:100]
    if not clean_name.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
        clean_name += ".png"
    overwrite = "true" if body.get("overwrite", True) else "false"
    boundary = "----SLM" + uuid.uuid4().hex
    parts = [
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\n{overwrite}\r\n".encode("utf-8"),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"type\"\r\n\r\ninput\r\n".encode("utf-8"),
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{clean_name}\"\r\nContent-Type: image/{img_ext}\r\n\r\n".encode("utf-8"),
        raw,
        f"\r\n--{boundary}--\r\n".encode("utf-8"),
    ]
    payload = b"".join(parts)
    req = Request(
        _comfy_base_url() + "/upload/image",
        data=payload,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "Content-Length": str(len(payload))},
        method="POST",
    )
    with urlopen(req, timeout=20) as resp:
        res = json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
    return {"ok": True, "name": res.get("name") or clean_name, "subfolder": res.get("subfolder") or "", "type": res.get("type") or "input"}


def start_comfyui(wait_secs=25, launcher_id="", extra_args=""):
    import shlex
    disc = discover_comfyui(force=False)
    port = disc.get("port") or 8188
    if _check_comfy_http(port, timeout=1.0) is not None:
        return {"ok": True, "alreadyRunning": True, "startedByStrata": bool(comfy_state["started_by_strata"]), "url": _comfy_base_url(port)}
    sel = disc.get("selected")
    if not sel:
        raise ValueError("ComfyUI was not found on this PC. Click Rescan PC or set your ComfyUI folder.")
    cfg = _load_config()
    chosen_id = str(launcher_id or cfg.get("comfyLauncherId") or "")
    launcher = _detect_comfy_launcher(sel["installDir"], sel["variant"], chosen_id)
    if not launcher:
        raise ValueError(f"Could not find a Python or launcher executable inside {sel['installDir']}")
    if launcher.get("portHint") and not cfg.get("comfyPort"):
        port = int(launcher["portHint"])
        comfy_state["detected_port"] = port
    if launcher["kind"] == "python":
        cmd = [launcher["exe"]]
        if launcher.get("embedded"):
            cmd.append("-s")
        cmd.extend([launcher["script"], "--listen", "127.0.0.1", "--port", str(port)])
        raw_extra = str(extra_args if extra_args != "" else cfg.get("comfyExtraArgs") or "").strip()
        if raw_extra and len(raw_extra) <= 400 and "\x00" not in raw_extra:
            cmd.extend(shlex.split(raw_extra, posix=(os.name != "nt")))
    elif launcher["kind"] == "bat":
        cmd = ["cmd.exe", "/c", launcher["exe"]]
    else:
        cmd = [launcher["exe"]]
    flags = NOWIN if os.name == "nt" else 0
    env = dict(os.environ)
    env["PYTHONUNBUFFERED"] = "1"
    log_fp = open(COMFY_LOG, "a", encoding="utf-8", errors="replace")
    try:
        log_fp.write(f"\n--- SL Multitasker starting ComfyUI via {launcher['label']} ({time.strftime('%Y-%m-%d %H:%M:%S')}) ---\n")
        log_fp.flush()
        proc = subprocess.Popen(
            cmd,
            cwd=launcher["cwd"],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log_fp,
            stderr=subprocess.STDOUT,
            creationflags=flags,
        )
    finally:
        log_fp.close()
    with comfy_lock:
        comfy_state["proc"] = proc
        comfy_state["started_by_sl"] = True
        comfy_state["last_scan_at"] = 0.0
    deadline = time.monotonic() + max(1, min(60, int(wait_secs or 25)))
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"ComfyUI exited early (code {proc.returncode}). Open Startup Log for details.")
        if _check_comfy_http(port, timeout=1.0) is not None:
            return {"ok": True, "started": True, "startedBySL": True, "launcherId": launcher["id"], "url": _comfy_base_url(port), "pid": proc.pid}
        time.sleep(0.8)
    return {"ok": True, "starting": True, "startedBySL": True, "launcherId": launcher["id"], "url": _comfy_base_url(port), "pid": proc.pid}


def stop_comfyui():
    with comfy_lock:
        proc = comfy_state.get("proc")
        owned = comfy_state.get("started_by_sl")
        comfy_state["proc"] = None
        comfy_state["started_by_sl"] = False
        comfy_state["last_scan_at"] = 0.0
    if not owned or proc is None:
        return {"ok": True, "stopped": False, "reason": "ComfyUI was not started by SL Multitasker"}
    try:
        if os.name == "nt":
            subprocess.run(["taskkill.exe", "/f", "/t", "/pid", str(proc.pid)],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NOWIN, timeout=5)
        else:
            proc.terminate()
            proc.wait(timeout=5)
    except Exception:
        pass
    return {"ok": True, "stopped": True}


# ---------- ComfyUI HTTP proxy (loopback-only, allow-listed) ----------
def _valid_comfy_part(val, allow_empty=False):
    if val is None:
        return allow_empty
    s = str(val)
    if not s:
        return allow_empty
    if len(s) > 260 or "\x00" in s or ".." in s or "/" in s or "\\" in s:
        return False
    return True


def _comfy_json(method, path, payload=None, timeout=10):
    if not path.startswith("/"):
        raise ValueError("Invalid ComfyUI path")
    url = _comfy_base_url() + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(url, data=data, headers=headers, method=method)
    with urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace") or "{}")


def comfy_status():
    disc = discover_comfyui(force=False)
    off = disc.get("offlineModels") or {}
    port = _effective_comfy_port()
    base = _comfy_base_url(port)
    out = {
        "reachable": False,
        "url": base,
        "port": port,
        "queueRunning": 0,
        "queuePending": 0,
        "queueItems": {"running": [], "pending": []},
        "vramFree": 0,
        "vramTotal": 0,
        "checkpoints": list(off.get("checkpoints") or []),
        "loras": list(off.get("loras") or []),
        "vaes": list(off.get("vae") or []),
        "controlnets": list(off.get("controlnet") or []),
        "upscaleModels": list(off.get("upscale_models") or []),
        "embeddings": list(off.get("embeddings") or []),
        "clipModels": list(off.get("text_encoders") or []) + [x for x in (off.get("clip") or []) if x not in (off.get("text_encoders") or [])],
        "unetModels": list(off.get("diffusion_models") or []) + [x for x in (off.get("unet") or []) if x not in (off.get("diffusion_models") or [])],
        "samplers": [],
        "schedulers": [],
        "offline": True,
        "startedBySL": bool(comfy_state["started_by_sl"]),
    }
    try:
        st = _comfy_json("GET", "/system_stats", timeout=2)
        out["reachable"] = True
        out["offline"] = False
        devs = st.get("devices") or []
        if devs:
            out["vramFree"] = int(devs[0].get("vram_free") or 0)
            out["vramTotal"] = int(devs[0].get("vram_total") or 0)
    except Exception:
        return out
    try:
        q = _comfy_json("GET", "/queue", timeout=2)
        qr = q.get("queue_running") or []
        qp = q.get("queue_pending") or []
        out["queueRunning"] = len(qr)
        out["queuePending"] = len(qp)
        out["queueItems"] = {
            "running": [{"number": it[0], "promptId": str(it[1])} for it in qr if isinstance(it, list) and len(it) >= 2],
            "pending": [{"number": it[0], "promptId": str(it[1])} for it in qp if isinstance(it, list) and len(it) >= 2],
        }
    except Exception:
        pass
    node_map = (
        ("CheckpointLoaderSimple", "ckpt_name", "checkpoints"),
        ("LoraLoader", "lora_name", "loras"),
        ("VAELoader", "vae_name", "vaes"),
        ("ControlNetLoader", "control_net_name", "controlnets"),
        ("UpscaleModelLoader", "model_name", "upscaleModels"),
    )
    for node_cls, field, key in node_map:
        try:
            oi = _comfy_json("GET", f"/object_info/{node_cls}", timeout=2.5)
            vals = oi.get(node_cls, {}).get("input", {}).get("required", {}).get(field, [[]])[0]
            if isinstance(vals, list) and vals:
                out[key] = vals
        except Exception:
            pass
    try:
        ks = _comfy_json("GET", "/object_info/KSampler", timeout=2.5)
        req_in = ks.get("KSampler", {}).get("input", {}).get("required", {})
        samplers = req_in.get("sampler_name", [[]])[0]
        schedulers = req_in.get("scheduler", [[]])[0]
        if isinstance(samplers, list):
            out["samplers"] = samplers
        if isinstance(schedulers, list):
            out["schedulers"] = schedulers
    except Exception:
        pass
    return out


def comfy_generate(body):
    workflow = body.get("prompt")
    if not isinstance(workflow, dict) or not workflow:
        raise ValueError("Missing ComfyUI workflow graph")
    client_id = str(body.get("client_id") or ("sl-" + uuid.uuid4().hex[:10]))[:64]
    res = _comfy_json("POST", "/prompt", {"prompt": workflow, "client_id": client_id}, timeout=15)
    return {
        "ok": True,
        "promptId": res.get("prompt_id") or "",
        "queueNumber": res.get("number"),
        "nodeErrors": res.get("node_errors") or {},
    }


def comfy_history(prompt_id):
    pid = str(prompt_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,80}", pid):
        raise ValueError("Invalid prompt id")
    data = _comfy_json("GET", f"/history/{quote(pid)}", timeout=8)
    entry = data.get(pid)
    if not entry:
        return {"done": False, "images": [], "error": ""}
    status = entry.get("status") or {}
    if status.get("status_str") == "error":
        msgs = status.get("messages") or []
        return {"done": True, "images": [], "error": str(msgs[-1] if msgs else "ComfyUI generation failed")[:400]}
    images = []
    for node_out in (entry.get("outputs") or {}).values():
        for im in (node_out.get("images") or []):
            fn, sf, tp = im.get("filename", ""), im.get("subfolder", ""), im.get("type", "output")
            if tp in ("output", "temp", "input") and _valid_comfy_part(fn, False) and _valid_comfy_part(sf, True):
                images.append({"filename": fn, "subfolder": sf, "type": tp})
    return {"done": bool(images or status.get("completed")), "images": images, "error": ""}


# ---------- external source search & download (HF, civitai.red, GitHub) ----------
EXT_ALLOWED_HOSTS = (
    "huggingface.co",
    "hf.co",
    "civitai.red",
    "civitai.com",
    "api.github.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
)
EXT_CDN_SUFFIXES = (
    ".hf.co",
    ".huggingface.co",
    ".githubusercontent.com",
    ".r2.cloudflarestorage.com",
    ".amazonaws.com",
    ".civitai.com",
    ".civitai.red",
)


def _is_public_host(host):
    if not host:
        return False
    low = host.lower().strip("[]")
    if low in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
        return False
    try:
        ip = ipaddress.ip_address(low)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(low, 443, type=socket.SOCK_STREAM)
        for fam, _tp, _pr, _cn, addr in infos[:4]:
            ip = ipaddress.ip_address(addr[0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved:
                return False
    except Exception:
        return True  # Allow DNS failures to surface clearly from urlopen/aria2
    return True


def _is_allowed_ext_url(url, allow_cdn=False):
    try:
        p = urlparse(str(url or "").strip())
    except Exception:
        return False
    if p.scheme != "https" or not p.hostname:
        return False
    host = p.hostname.lower()
    if host in EXT_ALLOWED_HOSTS:
        return _is_public_host(host)
    if allow_cdn and any(host.endswith(suf) for suf in EXT_CDN_SUFFIXES):
        return _is_public_host(host)
    return False


def _auth_header_for_url(url):
    host = (urlparse(url).hostname or "").lower()
    if host in ("huggingface.co", "hf.co") or host.endswith(".huggingface.co"):
        tok = _get_token("hfToken")
        return {"Authorization": f"Bearer {tok}"} if tok else {}
    if host in ("civitai.red", "civitai.com"):
        tok = _get_token("civitaiKey")
        return {"Authorization": f"Bearer {tok}"} if tok else {}
    if host in ("api.github.com", "github.com"):
        tok = _get_token("githubToken")
        return {"Authorization": f"Bearer {tok}"} if tok else {}
    return {}


class _SafeRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _is_allowed_ext_url(newurl, allow_cdn=True):
            raise ValueError(f"Blocked redirect to untrusted host: {urlparse(newurl).hostname or 'unknown'}")
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        old_host = (urlparse(req.full_url).hostname or "").lower()
        new_host = (urlparse(newurl).hostname or "").lower()
        if old_host != new_host:
            # Never forward API credentials to a different host / signed S3 bucket
            for h in ("Authorization", "authorization"):
                new_req.headers.pop(h, None)
                new_req.unredirected_hdrs.pop(h, None)
        return new_req


_EXT_OPENER = build_opener(_SafeRedirectHandler())


def _ext_get_json(url, timeout=12):
    if not _is_allowed_ext_url(url, allow_cdn=False):
        raise ValueError("Blocked external URL host")
    headers = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json"}
    headers.update(_auth_header_for_url(url))
    with _EXT_OPENER.open(Request(url, headers=headers), timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace") or "{}"), dict(resp.headers)


def _civitai_fetch(path_and_qs, timeout=12):
    """Try civitai.red first, fall back to civitai.com API if .red returns 404/network error."""
    last_err = None
    for domain in ("civitai.red", "civitai.com"):
        url = f"https://{domain}{path_and_qs}"
        try:
            data, _hdrs = _ext_get_json(url, timeout=timeout)
            return data, domain
        except (HTTPError, URLError, ValueError, OSError) as e:
            last_err = e
            if isinstance(e, HTTPError) and e.code in (401, 403):
                raise
            continue
    raise last_err or RuntimeError("Could not reach civitai.red or civitai.com")


def _suggest_comfy_subfolder(model_type, filename=""):
    mt = str(model_type or "").lower()
    fn = str(filename or "").lower()
    if mt in ("lora", "locon", "dora", "lycoris") or "lora" in fn:
        return "loras"
    if mt in ("vae",) or "vae" in fn:
        return "vae"
    if mt in ("controlnet", "t2i-adapter") or "controlnet" in fn:
        return "controlnet"
    if mt in ("upscaler", "esrgan") or "upscale" in fn or "esrgan" in fn:
        return "upscale_models"
    if mt in ("textualinversion", "embedding") or "embed" in fn:
        return "embeddings"
    if mt in ("text_encoder", "clip") or "t5xxl" in fn or "clip_" in fn:
        return "text_encoders"
    if mt in ("diffusion_model", "unet") or "unet" in fn:
        return "diffusion_models"
    if mt in ("checkpoint", "ckpt"):
        return "checkpoints"
    return "checkpoints"


def _sources_search(qs):
    source = (qs.get("source", ["hf"])[0] or "hf").lower()
    q = (qs.get("q", [""])[0] or "").strip()[:160]
    sort = (qs.get("sort", [""])[0] or "").strip()
    limit = max(1, min(40, int(qs.get("limit", ["20"])[0] or 20)))

    if source == "civitai":
        params = {"limit": str(limit)}
        if q:
            params["query"] = q
        mtype = (qs.get("type", [""])[0] or "").strip()
        if mtype and mtype != "All":
            params["types"] = mtype
        base_m = (qs.get("baseModel", [""])[0] or "").strip()
        if base_m and base_m != "All":
            params["baseModels"] = base_m
        params["sort"] = sort if sort in ("Highest Rated", "Most Downloaded", "Newest") else "Most Downloaded"
        nsfw = (qs.get("nsfw", ["true"])[0] or "true").lower() in ("true", "1", "yes")
        params["nsfw"] = "true" if nsfw else "false"
        cursor = (qs.get("cursor", [""])[0] or "").strip()
        if cursor:
            params["cursor"] = cursor
        data, domain = _civitai_fetch("/api/v1/models?" + urlencode(params))
        items = []
        for m in data.get("items") or []:
            vers = m.get("modelVersions") or []
            v0 = vers[0] if vers else {}
            imgs = v0.get("images") or []
            thumb = imgs[0].get("url", "") if imgs else ""
            stats_obj = m.get("stats") or {}
            items.append({
                "id": str(m.get("id", "")),
                "source": "civitai",
                "title": m.get("name") or "",
                "author": (m.get("creator") or {}).get("username") or "",
                "type": m.get("type") or "",
                "baseModel": v0.get("baseModel") or "",
                "downloads": int(stats_obj.get("downloadCount") or 0),
                "likes": int(stats_obj.get("thumbsUpCount") or stats_obj.get("favoriteCount") or 0),
                "updated": str(v0.get("publishedAt") or v0.get("createdAt") or "")[:10],
                "thumbnail": thumb,
                "nsfw": bool(m.get("nsfw")),
                "url": f"https://{domain}/models/{m.get('id', '')}",
                "versionsCount": len(vers),
                "triggerWords": list(v0.get("trainedWords") or [])[:12],
                "subfolder": _suggest_comfy_subfolder(m.get("type")),
            })
        next_cursor = (data.get("metadata") or {}).get("nextCursor") or ""
        return {"source": "civitai", "apiDomain": domain, "items": items, "next": str(next_cursor)}

    if source == "github":
        # Allow pasting owner/repo or https://github.com/owner/repo directly
        gh_m = re.match(r"^(?:https?://github\.com/)?([\w.-]+/[\w.-]+?)(?:\.git|/.*)?$", q, re.IGNORECASE)
        if gh_m and "/" in q:
            repo = gh_m[1]
            data, _hdrs = _ext_get_json(f"https://api.github.com/repos/{quote(repo, safe='/')}")
            items = [{
                "id": data.get("full_name") or repo,
                "source": "github",
                "title": data.get("name") or repo,
                "author": (data.get("owner") or {}).get("login") or "",
                "type": "GitHub Repo",
                "baseModel": (data.get("license") or {}).get("spdx_id") or "",
                "downloads": 0,
                "likes": int(data.get("stargazers_count") or 0),
                "updated": str(data.get("pushed_at") or "")[:10],
                "thumbnail": "",
                "nsfw": False,
                "url": data.get("html_url") or f"https://github.com/{repo}",
                "description": str(data.get("description") or "")[:240],
                "subfolder": "checkpoints",
            }]
            return {"source": "github", "items": items, "next": ""}
        gh_q = (q + " " if q else "") + "(safetensors OR gguf OR lora OR comfyui OR checkpoint)"
        gh_sort = sort if sort in ("stars", "updated") else "stars"
        params = {"q": gh_q.strip(), "sort": gh_sort, "order": "desc", "per_page": str(limit)}
        data, _hdrs = _ext_get_json("https://api.github.com/search/repositories?" + urlencode(params))
        items = []
        for r in data.get("items") or []:
            items.append({
                "id": r.get("full_name") or "",
                "source": "github",
                "title": r.get("name") or "",
                "author": (r.get("owner") or {}).get("login") or "",
                "type": "GitHub Repo",
                "baseModel": (r.get("license") or {}).get("spdx_id") or "",
                "downloads": 0,
                "likes": int(r.get("stargazers_count") or 0),
                "updated": str(r.get("pushed_at") or "")[:10],
                "thumbnail": "",
                "nsfw": False,
                "url": r.get("html_url") or "",
                "description": str(r.get("description") or "")[:240],
                "subfolder": "checkpoints",
            })
        return {"source": "github", "items": items, "next": ""}

    # Default: Hugging Face (supports image/diffusers/safetensors models via mode=image)
    hf_filter = (qs.get("filter", ["safetensors"])[0] or "safetensors").strip()
    hf_sort = sort if sort in ("downloads", "likes", "lastModified", "trendingScore") else "downloads"
    params = [("limit", str(limit)), ("sort", hf_sort), ("filter", hf_filter)]
    if q:
        params.append(("search", q))
    for ex in ("downloads", "likes", "lastModified", "pipeline_tag", "gated"):
        params.append(("expand[]", ex))
    data, _hdrs = _ext_get_json(f"{HF}/api/models?" + urlencode(params))
    items = []
    for m in (data if isinstance(data, list) else []):
        mid = m.get("id") or ""
        parts = mid.split("/", 1)
        items.append({
            "id": mid,
            "source": "hf",
            "title": parts[1] if len(parts) > 1 else mid,
            "author": parts[0] if len(parts) > 1 else "",
            "type": m.get("pipeline_tag") or hf_filter,
            "baseModel": "",
            "downloads": int(m.get("downloads") or 0),
            "likes": int(m.get("likes") or 0),
            "updated": str(m.get("lastModified") or "")[:10],
            "thumbnail": "",
            "nsfw": False,
            "gated": bool(m.get("gated")),
            "url": f"{HF}/{mid}",
            "subfolder": _suggest_comfy_subfolder(m.get("pipeline_tag"), mid),
        })
    return {"source": "hf", "items": items, "next": ""}


def _sources_detail(qs):
    source = (qs.get("source", ["hf"])[0] or "hf").lower()
    item_id = (qs.get("id", [""])[0] or "").strip()
    if not item_id:
        raise ValueError("Missing model id")

    if source == "civitai":
        if not re.fullmatch(r"\d{1,12}", item_id):
            raise ValueError("Invalid Civitai model id")
        data, domain = _civitai_fetch(f"/api/v1/models/{item_id}")
        mtype = data.get("type") or ""
        files = []
        for v in (data.get("modelVersions") or [])[:12]:
            triggers = list(v.get("trainedWords") or [])[:20]
            base_m = v.get("baseModel") or ""
            for f in v.get("files") or []:
                fname = os.path.basename(str(f.get("name") or ""))
                ext = os.path.splitext(fname)[1].lower()
                if ext not in MODEL_EXTS:
                    continue
                dl_url = str(f.get("downloadUrl") or f"https://{domain}/api/download/models/{v.get('id', '')}")
                hashes = f.get("hashes") or {}
                sha = str(hashes.get("SHA256") or "").lower()
                files.append({
                    "name": fname,
                    "version": v.get("name") or "",
                    "baseModel": base_m,
                    "size": int(float(f.get("sizeKB") or 0) * 1024),
                    "url": dl_url,
                    "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                    "ext": ext,
                    "pickle": ext in PICKLE_EXTS,
                    "triggerWords": triggers,
                    "subfolder": _suggest_comfy_subfolder(mtype, fname),
                })
        return {"source": "civitai", "apiDomain": domain, "id": item_id, "title": data.get("name") or "", "type": mtype, "files": files}

    if source == "github":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid GitHub repository")
        rels, _hdrs = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}/releases?per_page=10")
        files = []
        for rel in (rels if isinstance(rels, list) else []):
            tag = rel.get("tag_name") or ""
            for a in rel.get("assets") or []:
                fname = os.path.basename(str(a.get("name") or ""))
                ext = os.path.splitext(fname)[1].lower()
                if ext not in MODEL_EXTS:
                    continue
                files.append({
                    "name": fname,
                    "version": tag,
                    "baseModel": "",
                    "size": int(a.get("size") or 0),
                    "url": str(a.get("browser_download_url") or ""),
                    "sha": "",
                    "ext": ext,
                    "pickle": ext in PICKLE_EXTS,
                    "triggerWords": [],
                    "subfolder": "strata" if ext == ".gguf" else _suggest_comfy_subfolder("", fname),
                })
        return {"source": "github", "id": item_id, "title": item_id, "files": files}

    # Hugging Face repo file tree
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
        raise ValueError("Invalid Hugging Face repository id")
    tree, _hdrs = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}/tree/main?recursive=true")
    files = []
    for f in (tree if isinstance(tree, list) else []):
        fp = str(f.get("path") or "")
        if not fp or ".." in fp.split("/"):
            continue
        fname = os.path.basename(fp)
        ext = os.path.splitext(fname)[1].lower()
        if ext not in MODEL_EXTS:
            continue
        sha = str((f.get("lfs") or {}).get("oid") or "").lower()
        files.append({
            "name": fname,
            "path": fp,
            "version": "main",
            "baseModel": "",
            "size": int(f.get("size") or 0),
            "url": f"{HF}/{quote(item_id, safe='/')}/resolve/main/{quote(fp, safe='/')}",
            "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
            "ext": ext,
            "pickle": ext in PICKLE_EXTS,
            "triggerWords": [],
            "subfolder": "strata" if ext == ".gguf" else _suggest_comfy_subfolder("", fp),
        })
    return {"source": "hf", "id": item_id, "title": item_id, "files": files}


def _resolve_ext_target(subfolder, filename):
    clean_name = os.path.basename(str(filename or "")).strip()
    if not clean_name or not re.fullmatch(r"[^\\/:*?\"<>|\x00-\x1f]+", clean_name):
        raise ValueError("Invalid destination filename")
    ext = os.path.splitext(clean_name)[1].lower()
    if ext not in MODEL_EXTS:
        raise ValueError(f"Unsupported model file type: {ext or 'unknown'}")
    sf = str(subfolder or "").strip()
    if sf == "strata" or (not sf and ext == ".gguf"):
        os.makedirs(MODELS, exist_ok=True)
        return MODELS, clean_name, "strata"
    if sf not in COMFY_SUBFOLDERS:
        raise ValueError(f"Invalid target subfolder: {sf}")
    disc = discover_comfyui(force=False)
    base_models = disc.get("modelsDir") or ""
    if not base_models:
        raise ValueError("ComfyUI models folder not found yet. Set it in Models → ComfyUI settings.")
    target_dir = os.path.normpath(os.path.join(base_models, sf))
    rb = os.path.realpath(base_models)
    rt = os.path.realpath(target_dir)
    if rt != rb and not rt.startswith(rb + os.sep):
        raise ValueError("Destination folder escapes ComfyUI models directory")
    os.makedirs(target_dir, exist_ok=True)
    return target_dir, clean_name, sf


def _download_ext_worker(job, url, target_dir, filename, fsize, expected_sha, source, sf):
    part_path = os.path.join(target_dir, filename + ".part")
    final_path = os.path.join(target_dir, filename)
    aria = shutil.which("aria2c", path=A.base + os.pathsep + os.environ["PATH"])
    auth_hdrs = _auth_header_for_url(url)
    try:
        if job["state"] != "downloading":
            return
        code = 1
        detail = ""
        # Use Python safe-redirect opener directly for Civitai (token + S3 redirect handling) or when aria2c is missing
        if aria and source != "civitai":
            cmd = [aria, "-x8", "-s8", "-k1M", "-c", "--file-allocation=none",
                   "--disable-ipv6=true", "--show-console-readout=false", "--summary-interval=1",
                   "--download-result=hide", "--connect-timeout=15", "--timeout=30",
                   "--max-tries=5", "--retry-wait=3", "--console-log-level=error",
                   "--allow-overwrite=true", "--auto-file-renaming=false",
                   "-d", target_dir, "-o", filename + ".part"]
            for k, v in auth_hdrs.items():
                cmd.append(f"--header={k}: {v}")
            cmd.append(url)
            p = job["proc"] = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                               encoding="utf-8", errors="replace", bufsize=1, creationflags=NOWIN)
            tail = []
            for raw_line in p.stdout:
                for line in raw_line.split("\r"):
                    s = line.strip()
                    if not s:
                        continue
                    m = re.search(r"\((\d+)%\)(?:.*?DL:(\S+?))?(?:\s+ETA:(\S+?))?\]", s)
                    if m and "Checksum" not in s:
                        pct = int(m[1])
                        job["done"] = fsize * pct // 100
                        job["speed"] = m[2] or ""
                        job["eta"] = m[3] or ""
                    else:
                        tail = (tail + [s])[-3:]
            code = p.wait()
            job["proc"] = None
            detail = " | ".join(tail)[-260:]
        if code:
            if job["state"] != "downloading":
                return
            job["speed"], job["eta"] = "downloading", ""
            headers = {"User-Agent": "SL-Multitasker/1.0"}
            headers.update(auth_hdrs)
            existing = os.path.getsize(part_path) if os.path.isfile(part_path) and not os.path.exists(part_path + ".aria2") else 0
            if fsize > 0 and 0 < existing < fsize:
                headers["Range"] = f"bytes={existing}-"
            else:
                for stale in (part_path, part_path + ".aria2"):
                    if os.path.exists(stale):
                        try:
                            os.remove(stale)
                        except OSError:
                            pass
                existing = 0
            with _EXT_OPENER.open(Request(url, headers=headers), timeout=45) as resp:
                status = getattr(resp, "status", 200)
                cl = int(resp.headers.get("Content-Length") or 0)
                if fsize <= 0 and cl > 0:
                    fsize = cl
                    job["size"] = cl
                mode = "ab" if (existing > 0 and status == 206) else "wb"
                cur = existing if mode == "ab" else 0
                t0, last_ui = time.monotonic(), 0.0
                with open(part_path, mode) as fp:
                    while True:
                        if job["state"] != "downloading":
                            return
                        chunk = resp.read(2 * 1024 * 1024)
                        if not chunk:
                            break
                        fp.write(chunk)
                        cur += len(chunk)
                        now = time.monotonic()
                        if now - last_ui >= 0.25 or (fsize and cur >= fsize):
                            last_ui = now
                            elapsed = max(0.001, now - t0)
                            rate = max(1.0, (cur - (existing if mode == "ab" else 0)) / elapsed)
                            mb_s = rate / (1024 * 1024)
                            rem = max(0, (fsize - cur)) / rate if fsize else 0
                            job["done"] = cur
                            job["speed"] = f"{mb_s:.1f}MiB/s"
                            job["eta"] = format_eta(rem) if rem >= 1 else ""
        if expected_sha:
            ok = verify_sha256(job, part_path, expected_sha, 0, max(1, os.path.getsize(part_path)))
            if job["state"] != "downloading":
                return
            if not ok:
                try:
                    os.remove(part_path)
                except OSError:
                    pass
                raise RuntimeError("SHA-256 integrity check failed. Try downloading again.")
        os.replace(part_path, final_path)
        job["done"] = os.path.getsize(final_path)
        job["size"] = max(job["size"], job["done"])
        if sf == "strata" and filename.lower().endswith(".gguf"):
            job["model"] = register(final_path)
        with comfy_lock:
            comfy_state["last_scan_at"] = 0.0
        job["state"] = "done"
    except HTTPError as he:
        if he.code in (401, 403):
            msg = f"Access denied ({he.code}). Add an API key in Models → Sources & Folders if this model requires login."
        elif he.code == 404:
            msg = "File not found (404). It may have been moved or deleted."
        else:
            msg = f"HTTP error {he.code}: {he.reason}"
        job["state"], job["error"] = "error", msg
    except Exception as e:
        job["state"], job["error"] = "error", str(e) + (f" ({detail})" if detail and str(e) not in detail else "")


# ---------- http ----------
HOSTS = {f"{h}:{A.port}" for h in ("127.0.0.1", "localhost")}
ORIGINS = {f"http://{h}:{A.ui_port}" for h in ("127.0.0.1", "localhost")}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def allowed(self):
        return self.headers.get("Host") in HOSTS and self.headers.get("Origin") in ORIGINS

    def is_local_cli(self):
        return self.headers.get("Host") in HOSTS and not self.headers.get("Origin")

    def reply(self, code, obj=None):
        body = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code)
        if self.headers.get("Origin") in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _reply_bytes(self, code, data, content_type="application/octet-stream"):
        self.send_response(code)
        if self.headers.get("Origin") in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "private, max-age=300")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_GET(self):
        parsed = urlparse(self.path)
        route = parsed.path
        qs = parse_qs(parsed.query)
        if route == "/slot-cache" and (self.allowed() or self.is_local_cli()):
            return self.reply(200, slot_cache_info())
        if route == "/comfy/view":
            # Image <img> tags don't send Origin header; validate Host strictly + path/type sanitization
            if self.headers.get("Host") not in HOSTS:
                return self.reply(403, {"error": "forbidden"})
            fn = (qs.get("filename", [""])[0] or "").strip()
            sf = (qs.get("subfolder", [""])[0] or "").strip()
            tp = (qs.get("type", ["output"])[0] or "output").strip()
            if tp not in ("output", "temp", "input") or not _valid_comfy_part(fn, False) or not _valid_comfy_part(sf, True):
                return self.reply(400, {"error": "invalid image parameters"})
            try:
                view_qs = urlencode({"filename": fn, "subfolder": sf, "type": tp})
                with urlopen(Request(_comfy_base_url() + "/view?" + view_qs), timeout=15) as resp:
                    ctype = resp.headers.get("Content-Type") or "image/png"
                    if not ctype.startswith("image/"):
                        return self.reply(400, {"error": "unexpected content type"})
                    return self._reply_bytes(200, resp.read(50 * 1024 * 1024), ctype)
            except Exception as e:
                return self.reply(404, {"error": str(e)})
        if not self.allowed():
            return self.reply(403, {"error": "forbidden"})
        try:
            if route == "/stats":
                return self.reply(200, stats())
            if route == "/info":
                return self.reply(200, info())
            if route == "/downloads":
                return self.reply(200, [public(j) for j in jobs.values()])
            if route == "/slot-cache":
                return self.reply(200, slot_cache_info())
            if route == "/comfy/discover":
                force = (qs.get("force", ["0"])[0] or "0") in ("1", "true", "yes")
                return self.reply(200, discover_comfyui(force=force))
            if route == "/comfy/status":
                return self.reply(200, comfy_status())
            if route == "/comfy/models":
                return self.reply(200, scan_comfy_models())
            if route == "/comfy/history":
                return self.reply(200, comfy_history((qs.get("id", [""])[0] or "").strip()))
            if route == "/comfy/log":
                lines = int((qs.get("lines", ["140"])[0] or "140"))
                return self.reply(200, _comfy_log_tail(lines))
            if route == "/comfy/tags":
                q = qs.get("q", [""])[0] or ""
                lim = int((qs.get("limit", ["20"])[0] or "20"))
                return self.reply(200, search_danbooru_tags(q, lim))
            if route == "/sources/config":
                cfg = _load_config()
                disc = discover_comfyui(force=False)
                return self.reply(200, {
                    "comfyInstallDir": cfg.get("comfyInstallDir") or (disc.get("selected") or {}).get("installDir", ""),
                    "comfyModelsDir": disc.get("modelsDir", ""),
                    "comfyPort": disc.get("port", 8188),
                    "comfyLauncherId": disc.get("launcherId", ""),
                    "comfyExtraArgs": disc.get("extraArgs", ""),
                    "launchers": disc.get("launchers", []),
                    "autoStartComfy": bool(cfg.get("autoStartComfy", False)),
                    "subfolders": disc.get("subfolders", {}),
                    "extraModelDirs": disc.get("extraModelDirs", {}),
                    "hasCivitaiKey": bool(_get_token("civitaiKey")),
                    "hasHfToken": bool(_get_token("hfToken")),
                    "hasGithubToken": bool(_get_token("githubToken")),
                })
            if route == "/sources/search":
                return self.reply(200, _sources_search(qs))
            if route == "/sources/detail":
                return self.reply(200, _sources_detail(qs))
            if route == "/code/workspace":
                return self.reply(200, code_workspace_info())
            if route == "/code/tree":
                return self.reply(200, code_tree())
            if route == "/code/search":
                return self.reply(200, code_search((qs.get("q", [""])[0] or "")))
            if route == "/code/file":
                return self.reply(200, code_read_file((qs.get("path", [""])[0] or "")))
            if route == "/code/git/status":
                return self.reply(200, code_git_status())
            if route == "/code/git/diff":
                return self.reply(200, code_git_diff((qs.get("path", [""])[0] or ""), (qs.get("staged", ["0"])[0] or "0") in ("1", "true")))
            if route == "/code/exec/poll":
                return self.reply(200, code_exec_poll((qs.get("id", [""])[0] or "")))
            return self.reply(404, {"error": "not found"})
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        except Exception as e:
            return self.reply(502, {"error": str(e)})

    def do_POST(self):
        if self.path == "/slot-cache/save-active" and self.is_local_cli():
            if last_active_slot["model"] and last_active_slot["chat"]:
                return self.reply(200, slot_cache_save(last_active_slot["model"], last_active_slot["chat"], last_active_slot["promptHash"]))
            return self.reply(200, {"ok": False, "reason": "no active slot"})
        if not self.allowed() or self.headers.get("Content-Type") != "application/json":
            return self.reply(403, {"error": "forbidden"})
        try:
            max_body = (30 << 20) if self.path == "/comfy/upload" else (2 << 20)
            raw_len = min(int(self.headers.get("Content-Length", 0)), max_body)
            body = json.loads(self.rfile.read(raw_len))
            if self.path == "/download":
                repo, files, size = check(body)
                names = [f["path"].split("/")[-1] for f in files]
                job = {"id": uuid.uuid4().hex, "source": "hf", "subfolder": "strata", "repo": repo, "names": names, "size": size,
                       "done": 0, "speed": "", "eta": "", "state": "downloading", "error": "", "model": ""}
                jobs[job["id"]] = job
                threading.Thread(target=download, args=(job, repo, files), daemon=True).start()
                return self.reply(200, public(job))
            if self.path == "/download/ext":
                url = str(body.get("url") or "").strip()
                if not _is_allowed_ext_url(url, allow_cdn=False):
                    raise ValueError("Download URL host is not in the allow-list")
                source = str(body.get("source") or "hf").lower()
                if source not in ("hf", "civitai", "github"):
                    raise ValueError("Invalid download source")
                fsize = max(0, int(body.get("size") or 0))
                sha = str(body.get("sha") or "").strip().lower()
                if sha and not re.fullmatch(r"[0-9a-f]{64}", sha):
                    raise ValueError("Invalid SHA-256 checksum")
                target_dir, filename, sf = _resolve_ext_target(body.get("subfolder"), body.get("filename"))
                if os.path.exists(os.path.join(target_dir, filename)):
                    raise ValueError(f"{filename} is already installed in {sf}")
                if any(j["state"] == "downloading" and filename in j["names"] for j in jobs.values()):
                    raise ValueError(f"{filename} is already downloading")
                if fsize > 0 and fsize + 512 * 2**20 > shutil.disk_usage(target_dir).free:
                    raise ValueError("Not enough free disk space in destination drive")
                job = {
                    "id": uuid.uuid4().hex,
                    "source": source,
                    "subfolder": sf,
                    "targetDir": target_dir,
                    "repo": str(body.get("repo") or ""),
                    "names": [filename],
                    "size": fsize,
                    "done": 0,
                    "speed": "",
                    "eta": "",
                    "state": "downloading",
                    "error": "",
                    "model": "",
                }
                jobs[job["id"]] = job
                threading.Thread(target=_download_ext_worker, args=(job, url, target_dir, filename, fsize, sha, source, sf), daemon=True).start()
                return self.reply(200, public(job))
            if self.path == "/cancel":
                job = jobs[body["id"]]
                if job["state"] == "downloading":
                    job["state"] = "cancelled"  # the .part file stays, so downloading again resumes
                    if job.get("proc"):
                        job["proc"].terminate()
                return self.reply(200, public(job))
            if self.path == "/context":
                return self.reply(200, set_model_ctx(body.get("model"), body.get("ctx")))
            if self.path == "/slot-cache/save":
                return self.reply(200, slot_cache_save(body.get("model"), body.get("chat"), body.get("promptHash", "")))
            if self.path == "/slot-cache/restore":
                return self.reply(200, slot_cache_restore(body.get("model"), body.get("chat"), body.get("promptHash", "")))
            if self.path == "/slot-cache/clear":
                return self.reply(200, slot_cache_clear())
            if self.path == "/comfy/start":
                return self.reply(200, start_comfyui(
                    wait_secs=body.get("waitSecs", 25),
                    launcher_id=body.get("launcherId", ""),
                    extra_args=body.get("extraArgs", ""),
                ))
            if self.path == "/comfy/stop":
                return self.reply(200, stop_comfyui())
            if self.path == "/comfy/generate":
                return self.reply(200, comfy_generate(body))
            if self.path == "/comfy/upload":
                return self.reply(200, _comfy_upload_image(body))
            if self.path == "/comfy/interrupt":
                _comfy_json("POST", "/interrupt", {}, timeout=5)
                return self.reply(200, {"ok": True})
            if self.path == "/comfy/queue/delete":
                del_ids = [str(x) for x in (body.get("delete") or []) if re.fullmatch(r"[A-Za-z0-9_-]{6,80}", str(x))]
                if body.get("clear"):
                    _comfy_json("POST", "/queue", {"clear": True}, timeout=5)
                elif del_ids:
                    _comfy_json("POST", "/queue", {"delete": del_ids}, timeout=5)
                return self.reply(200, {"ok": True})
            if self.path == "/comfy/free":
                _comfy_json("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=10)
                return self.reply(200, {"ok": True})
            if self.path == "/comfy/models/delete":
                return self.reply(200, delete_comfy_model(body.get("path")))
            if self.path == "/comfy/model-meta":
                return self.reply(200, set_model_meta_override(
                    body.get("category"),
                    body.get("name"),
                    body.get("family"),
                    body.get("prediction", ""),
                    body.get("variant", ""),
                ))
            if self.path == "/comfy/identify":
                return self.reply(200, identify_model_via_civitai(
                    body.get("category"),
                    body.get("name"),
                ))
            if self.path == "/sources/config":
                with config_lock:
                    cfg = _load_config()
                    if "comfyInstallDir" in body:
                        v = str(body.get("comfyInstallDir") or "").strip()
                        if v and not os.path.isdir(v):
                            raise ValueError("Selected ComfyUI folder does not exist")
                        cfg["comfyInstallDir"] = _resolve_comfy_inner_dir(v) if v else ""
                    if "comfyModelsDir" in body:
                        v = str(body.get("comfyModelsDir") or "").strip()
                        if v and not os.path.isdir(v):
                            raise ValueError("Selected ComfyUI models folder does not exist")
                        cfg["comfyModelsDir"] = v
                    if "comfyPort" in body:
                        p = int(body.get("comfyPort") or 8188)
                        if not (1 <= p <= 65535):
                            raise ValueError("Port must be between 1 and 65535")
                        cfg["comfyPort"] = p
                    if "comfyLauncherId" in body:
                        lid = str(body.get("comfyLauncherId") or "").strip()
                        if lid and not re.fullmatch(r"(bat|py|exe):[A-Za-z0-9._/\\ -]{1,120}", lid):
                            raise ValueError("Invalid launcher selection")
                        cfg["comfyLauncherId"] = lid
                    if "comfyExtraArgs" in body:
                        ea = str(body.get("comfyExtraArgs") or "").strip()
                        if len(ea) > 400 or "\x00" in ea:
                            raise ValueError("Invalid extra launch arguments")
                        cfg["comfyExtraArgs"] = ea
                    if "autoStartComfy" in body:
                        cfg["autoStartComfy"] = bool(body.get("autoStartComfy"))
                    for tk in ("civitaiKey", "hfToken", "githubToken"):
                        if tk in body:
                            val = str(body.get(tk) or "").strip()
                            if val:
                                cfg[tk] = val[:400]
                            else:
                                cfg.pop(tk, None)
                    _save_config(cfg)
                with comfy_lock:
                    comfy_state["last_scan_at"] = 0.0
                disc = discover_comfyui(force=True)
                return self.reply(200, {
                    "ok": True,
                    "comfyInstallDir": cfg.get("comfyInstallDir") or (disc.get("selected") or {}).get("installDir", ""),
                    "comfyModelsDir": disc.get("modelsDir", ""),
                    "comfyPort": disc.get("port", 8188),
                    "comfyLauncherId": disc.get("launcherId", ""),
                    "comfyExtraArgs": disc.get("extraArgs", ""),
                    "launchers": disc.get("launchers", []),
                    "autoStartComfy": bool(cfg.get("autoStartComfy", False)),
                    "hasCivitaiKey": bool(_get_token("civitaiKey")),
                    "hasHfToken": bool(_get_token("hfToken")),
                    "hasGithubToken": bool(_get_token("githubToken")),
                })
            if self.path == "/code/workspace":
                return self.reply(200, code_set_workspace(body.get("root", "")))
            if self.path == "/code/file":
                return self.reply(200, code_write_file(body.get("path", ""), body.get("content", "")))
            if self.path == "/code/file/delete":
                return self.reply(200, code_delete_file(body.get("path", "")))
            if self.path == "/code/mkdir":
                return self.reply(200, code_mkdir(body.get("path", "")))
            if self.path == "/code/git/action":
                return self.reply(200, code_git_action(body))
            if self.path == "/code/exec/start":
                return self.reply(200, code_exec_start(body.get("command", "")))
            if self.path == "/code/exec/stop":
                return self.reply(200, code_exec_stop(body.get("id", "")))
            if self.path == "/shutdown":
                save_cache = body.get("saveCache", True) is not False if isinstance(body, dict) else True
                return self.reply(200, shutdown_all(save_cache=save_cache))
            self.reply(404, {"error": "not found"})
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            self.reply(400, {"error": str(e)})
        except Exception as e:
            self.reply(502, {"error": str(e)})


# ---------- coding workspace (confined to selected project root) ----------
CODE_SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".next", ".cache", "target"}
CODE_MAX_FILE_BYTES = 1024 * 1024
CODE_MAX_TREE_FILES = 2000
CODE_MAX_SEARCH_HITS = 200
CODE_MAX_OUTPUT_CHARS = 200_000
code_lock = threading.Lock()
code_exec_jobs = {}


def _code_root():
    cfg = _load_config()
    root = str(cfg.get("codingWorkspace") or "").strip()
    if root and os.path.isdir(root):
        return os.path.realpath(root)
    return ""


def _code_resolve(rel_path, allow_root=False):
    root = _code_root()
    if not root:
        raise ValueError("No project folder selected. Click Open Folder first.")
    raw = str(rel_path or "").replace("\\", "/").strip()
    if "\x00" in raw:
        raise ValueError("Invalid path")
    if not raw or raw == ".":
        if allow_root:
            return root, ""
        raise ValueError("Missing file path")
    if os.path.isabs(raw) or re.match(r"^[A-Za-z]:", raw):
        raise ValueError("Use a path relative to the workspace folder")
    joined = os.path.normpath(os.path.join(root, raw))
    rp = os.path.realpath(joined)
    if rp != root and not rp.startswith(root + os.sep):
        raise ValueError("Path escapes the selected project folder")
    if rp == root and not allow_root:
        raise ValueError("Cannot operate directly on the workspace root")
    rel_clean = os.path.relpath(rp, root).replace("\\", "/")
    return rp, rel_clean


def _code_detect_scripts(root):
    scripts = {}
    if not root:
        return scripts
    pkg = os.path.join(root, "package.json")
    if os.path.isfile(pkg):
        try:
            with open(pkg, encoding="utf-8", errors="replace") as f:
                data = json.load(f)
            raw = data.get("scripts") or {}
            if isinstance(raw, dict):
                for k, v in list(raw.items())[:12]:
                    if isinstance(k, str) and isinstance(v, str) and re.fullmatch(r"[\w:-]{1,40}", k):
                        scripts[f"npm run {k}"] = v[:80]
        except Exception:
            pass
    if os.path.isfile(os.path.join(root, "pytest.ini")) or os.path.isdir(os.path.join(root, "tests")):
        scripts.setdefault("pytest", "Run Python tests")
    if os.path.isdir(os.path.join(root, ".git")):
        scripts.setdefault("git status -s", "Quick Git status")
    return scripts


def code_workspace_info():
    cfg = _load_config()
    root = _code_root()
    recent = [p for p in (cfg.get("codingRecent") or []) if isinstance(p, str) and os.path.isdir(p)][:10]
    return {
        "root": root,
        "name": os.path.basename(root) if root else "",
        "recent": recent,
        "scripts": _code_detect_scripts(root),
        "isGit": bool(root and os.path.isdir(os.path.join(root, ".git"))),
    }


def code_set_workspace(raw_root):
    p = str(raw_root or "").strip().strip('"')
    if not p:
        raise ValueError("Enter a valid folder path")
    if not os.path.isdir(p):
        raise ValueError(f"Folder not found: {p}")
    rp = os.path.realpath(p)
    with config_lock:
        cfg = _load_config()
        cfg["codingWorkspace"] = rp
        recent = [rp] + [x for x in (cfg.get("codingRecent") or []) if isinstance(x, str) and os.path.normcase(x) != os.path.normcase(rp) and os.path.isdir(x)]
        cfg["codingRecent"] = recent[:10]
        _save_config(cfg)
    return code_workspace_info()


def code_tree():
    root = _code_root()
    if not root:
        return {"root": "", "entries": [], "truncated": False}
    entries = []
    truncated = False
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = sorted([d for d in dirs if d not in CODE_SKIP_DIRS and not d.startswith(".git")], key=str.lower)
        rel_dir = os.path.relpath(dirpath, root).replace("\\", "/")
        if rel_dir != ".":
            entries.append({"path": rel_dir, "type": "dir", "size": 0})
            if len(entries) >= CODE_MAX_TREE_FILES:
                truncated = True
                break
        for fn in sorted(files, key=str.lower):
            fp = os.path.join(dirpath, fn)
            rel_fp = os.path.relpath(fp, root).replace("\\", "/")
            try:
                sz = os.path.getsize(fp)
            except OSError:
                sz = 0
            entries.append({"path": rel_fp, "type": "file", "size": sz})
            if len(entries) >= CODE_MAX_TREE_FILES:
                truncated = True
                break
        if truncated:
            break
    return {"root": root, "entries": entries, "truncated": truncated}


def code_search(query):
    root = _code_root()
    q = str(query or "").strip()
    if not root or len(q) < 2:
        return {"hits": [], "truncated": False}
    ql = q.lower()
    hits = []
    truncated = False
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in CODE_SKIP_DIRS]
        for fn in files:
            fp = os.path.join(dirpath, fn)
            try:
                if os.path.getsize(fp) > 512 * 1024:
                    continue
                with open(fp, "rb") as bf:
                    raw = bf.read(512 * 1024)
                if b"\x00" in raw[:4096]:
                    continue
                text = raw.decode("utf-8", errors="replace")
            except OSError:
                continue
            if ql not in text.lower():
                continue
            rel_fp = os.path.relpath(fp, root).replace("\\", "/")
            for ln, line in enumerate(text.splitlines(), 1):
                if ql in line.lower():
                    hits.append({"path": rel_fp, "line": ln, "text": line.strip()[:180]})
                    if len(hits) >= CODE_MAX_SEARCH_HITS:
                        truncated = True
                        break
            if truncated:
                break
        if truncated:
            break
    return {"hits": hits, "truncated": truncated}


def code_read_file(rel_path):
    fp, rel = _code_resolve(rel_path)
    if not os.path.isfile(fp):
        raise ValueError(f"File not found: {rel}")
    sz = os.path.getsize(fp)
    if sz > CODE_MAX_FILE_BYTES:
        raise ValueError(f"File is too large to open in editor ({sz // 1024} KB; limit 1024 KB)")
    with open(fp, "rb") as f:
        raw = f.read()
    if b"\x00" in raw[:4096]:
        raise ValueError("Binary files cannot be edited as text")
    return {"path": rel, "size": sz, "content": raw.decode("utf-8", errors="replace")}


def code_write_file(rel_path, content):
    fp, rel = _code_resolve(rel_path)
    if not isinstance(content, str):
        raise ValueError("File content must be text")
    if len(content.encode("utf-8")) > CODE_MAX_FILE_BYTES * 2:
        raise ValueError("File content exceeds 2 MB write limit")
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    tmp = fp + ".sltmp"
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        f.write(content)
    os.replace(tmp, fp)
    return {"ok": True, "path": rel, "bytes": len(content.encode("utf-8"))}


def code_delete_file(rel_path):
    fp, rel = _code_resolve(rel_path)
    if not os.path.exists(fp):
        raise ValueError(f"Path not found: {rel}")
    if os.path.isdir(fp):
        shutil.rmtree(fp)
    else:
        os.remove(fp)
    return {"ok": True, "deleted": rel}


def code_mkdir(rel_path):
    fp, rel = _code_resolve(rel_path)
    os.makedirs(fp, exist_ok=True)
    return {"ok": True, "path": rel}


def _git_run(root, args, timeout=15):
    flags = NOWIN if os.name == "nt" else 0
    return subprocess.run(
        ["git", *args],
        cwd=root,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        shell=False,
        creationflags=flags,
    )


def _valid_branch_name(name):
    s = str(name or "").strip()
    if not s or s.startswith(("-", "/")) or s.endswith(("/", ".", ".lock")) or ".." in s or "//" in s or "@{" in s:
        return False
    return bool(re.fullmatch(r"[A-Za-z0-9._/-]{1,120}", s))


def code_git_status():
    root = _code_root()
    if not root:
        return {"isGit": False, "branch": "", "branches": [], "files": []}
    if not os.path.isdir(os.path.join(root, ".git")):
        return {"isGit": False, "branch": "", "branches": [], "files": []}
    try:
        st = _git_run(root, ["status", "--porcelain=v1", "-uall"])
        br = _git_run(root, ["rev-parse", "--abbrev-ref", "HEAD"])
        brs = _git_run(root, ["branch", "--format=%(refname:short)"])
    except Exception as e:
        return {"isGit": True, "error": str(e), "branch": "", "branches": [], "files": []}
    files = []
    for line in (st.stdout or "").splitlines():
        if len(line) < 4:
            continue
        code = line[:2]
        path = line[3:].strip().strip('"')
        files.append({"code": code, "path": path, "staged": code[0] not in (" ", "?"), "unstaged": code[1] != " "})
    branches = [b.strip() for b in (brs.stdout or "").splitlines() if b.strip()]
    return {"isGit": True, "branch": (br.stdout or "").strip(), "branches": branches, "files": files}


def code_git_diff(rel_path="", staged=False):
    root = _code_root()
    if not root or not os.path.isdir(os.path.join(root, ".git")):
        return {"diff": ""}
    args = ["diff"]
    if staged:
        args.append("--cached")
    if rel_path:
        _fp, rel = _code_resolve(rel_path)
        args.extend(["--", rel])
    r = _git_run(root, args)
    return {"diff": (r.stdout or "")[:300_000], "error": (r.stderr or "").strip() if r.returncode != 0 else ""}


def code_git_action(body):
    root = _code_root()
    if not root or not os.path.isdir(os.path.join(root, ".git")):
        raise ValueError("Selected folder is not a Git repository")
    action = str(body.get("action") or "").strip()
    if action == "stage":
        rel = body.get("path", "")
        if rel == ".":
            r = _git_run(root, ["add", "-A"])
        else:
            _fp, clean_rel = _code_resolve(rel)
            r = _git_run(root, ["add", "--", clean_rel])
    elif action == "unstage":
        _fp, clean_rel = _code_resolve(body.get("path", ""))
        r = _git_run(root, ["reset", "HEAD", "--", clean_rel])
    elif action == "discard":
        _fp, clean_rel = _code_resolve(body.get("path", ""))
        r = _git_run(root, ["checkout", "--", clean_rel])
    elif action == "commit":
        msg = str(body.get("message") or "").strip()
        if not msg:
            raise ValueError("Enter a commit message")
        r = _git_run(root, ["commit", "-m", msg[:500]])
    elif action == "checkout":
        branch = str(body.get("branch") or "").strip()
        if not _valid_branch_name(branch):
            raise ValueError("Invalid branch name")
        create = bool(body.get("create"))
        r = _git_run(root, ["checkout", "-b", branch] if create else ["checkout", branch])
    else:
        raise ValueError(f"Unknown git action: {action}")
    if r.returncode != 0:
        raise RuntimeError(((r.stderr or "") + " " + (r.stdout or "")).strip()[:400] or "Git command failed")
    return {"ok": True, "output": (r.stdout or r.stderr or "").strip()[:1000], "status": code_git_status()}


def _code_exec_worker(job, command, root):
    flags = NOWIN if os.name == "nt" else 0
    try:
        p = subprocess.Popen(
            command,
            cwd=root,
            shell=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=flags,
        )
        with code_lock:
            job["proc"] = p
        for line in p.stdout:
            with code_lock:
                job["output"] += line
                if len(job["output"]) > CODE_MAX_OUTPUT_CHARS:
                    job["output"] = "… (earlier output truncated)\n" + job["output"][-CODE_MAX_OUTPUT_CHARS:]
        rc = p.wait()
        with code_lock:
            if job["state"] == "running":
                job["state"] = "done"
            job["exitCode"] = rc
            job["proc"] = None
            job["endedAt"] = time.time()
    except Exception as e:
        with code_lock:
            job["state"] = "error"
            job["output"] += f"\n[error] {e}\n"
            job["proc"] = None
            job["endedAt"] = time.time()


def code_exec_start(command):
    root = _code_root()
    if not root:
        raise ValueError("Open a project folder first before running commands.")
    cmd = str(command or "").strip()
    if not cmd or len(cmd) > 2000 or "\x00" in cmd:
        raise ValueError("Invalid command")
    jid = uuid.uuid4().hex[:12]
    job = {
        "id": jid,
        "command": cmd,
        "cwd": root,
        "state": "running",
        "output": "",
        "exitCode": None,
        "startedAt": time.time(),
        "endedAt": None,
        "proc": None,
    }
    with code_lock:
        # Keep only recent 10 exec jobs in memory
        if len(code_exec_jobs) > 10:
            oldest = sorted(code_exec_jobs.items(), key=lambda kv: kv[1]["startedAt"])[0][0]
            if code_exec_jobs[oldest]["state"] != "running":
                code_exec_jobs.pop(oldest, None)
        code_exec_jobs[jid] = job
    threading.Thread(target=_code_exec_worker, args=(job, cmd, root), daemon=True).start()
    return {"ok": True, "id": jid, "state": "running", "cwd": root}


def code_exec_poll(jid):
    with code_lock:
        j = code_exec_jobs.get(str(jid or ""))
        if not j:
            raise ValueError("Command job not found")
        return {
            "id": j["id"],
            "command": j["command"],
            "cwd": j["cwd"],
            "state": j["state"],
            "output": j["output"],
            "exitCode": j["exitCode"],
            "startedAt": j["startedAt"],
            "endedAt": j["endedAt"],
        }


def code_exec_stop(jid=""):
    stopped = 0
    with code_lock:
        targets = [code_exec_jobs[jid]] if jid and jid in code_exec_jobs else list(code_exec_jobs.values())
    for j in targets:
        p = j.get("proc")
        if p is not None and j.get("state") == "running":
            try:
                if os.name == "nt":
                    subprocess.run(["taskkill.exe", "/f", "/t", "/pid", str(p.pid)],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NOWIN, timeout=5)
                else:
                    p.terminate()
                stopped += 1
                with code_lock:
                    j["state"] = "stopped"
                    j["endedAt"] = time.time()
            except Exception:
                pass
    return {"ok": True, "stopped": stopped}


def watchdog():
    """Opt-in only (--watchdog): quit about a minute after the main server is gone."""
    misses = 0
    while misses < 12:
        time.sleep(5)
        with socket.socket() as s:
            s.settimeout(2)
            up = s.connect_ex(("127.0.0.1", A.ui_port)) == 0
        busy = any(j["state"] == "downloading" for j in jobs.values())
        misses = 0 if up or busy else misses + 1
    os._exit(0)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", A.port), Handler)
    if A.watchdog:
        threading.Thread(target=watchdog, daemon=True).start()
    server.serve_forever()
