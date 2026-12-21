"""STRATA helper: hardware stats + Hugging Face downloads for the web UI. Standard library only (Windows).

Listens on 127.0.0.1 and only answers the STRATA page (Host + Origin checks), so other sites can't start downloads.
"""
import argparse, ctypes, glob, hashlib, json, os, re, shutil, socket, subprocess, threading, time, uuid, winreg
from ctypes import wintypes as W
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote
from urllib.request import Request, urlopen

ap = argparse.ArgumentParser()
ap.add_argument("--base", default=os.path.dirname(os.path.abspath(__file__)))
ap.add_argument("--port", type=int, default=8081)
ap.add_argument("--ui-port", type=int, default=8080)
ap.add_argument("--slot-cap-gb", type=float, default=4.0)
ap.add_argument("--watchdog", action="store_true", help="Exit automatically when ui-port closes")
A = ap.parse_args()
MODELS = os.path.join(A.base, "models")
INI = os.path.join(A.base, "models.ini")
PROFILE = os.path.join(A.base, "device-profile.json")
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
    headers = {"User-Agent": "STRATA/1.0"}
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
    return {"ok": True, "stopping": True, "savedSlot": saved_slot, "cancelledDownloads": cancelled}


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

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_GET(self):
        if self.path == "/slot-cache" and (self.allowed() or self.is_local_cli()):
            return self.reply(200, slot_cache_info())
        if not self.allowed():
            return self.reply(403, {"error": "forbidden"})
        fn = {
            "/stats": stats,
            "/info": info,
            "/downloads": lambda: [public(j) for j in jobs.values()],
            "/slot-cache": slot_cache_info,
        }.get(self.path)
        self.reply(200, fn()) if fn else self.reply(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/slot-cache/save-active" and self.is_local_cli():
            if last_active_slot["model"] and last_active_slot["chat"]:
                return self.reply(200, slot_cache_save(last_active_slot["model"], last_active_slot["chat"], last_active_slot["promptHash"]))
            return self.reply(200, {"ok": False, "reason": "no active slot"})
        if not self.allowed() or self.headers.get("Content-Type") != "application/json":
            return self.reply(403, {"error": "forbidden"})
        try:
            body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 1 << 20)))
            if self.path == "/download":
                repo, files, size = check(body)
                names = [f["path"].split("/")[-1] for f in files]
                job = {"id": uuid.uuid4().hex, "repo": repo, "names": names, "size": size, "done": 0, "speed": "", "eta": "",
                       "state": "downloading", "error": "", "model": ""}
                jobs[job["id"]] = job
                threading.Thread(target=download, args=(job, repo, files), daemon=True).start()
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
            if self.path == "/shutdown":
                save_cache = body.get("saveCache", True) is not False if isinstance(body, dict) else True
                return self.reply(200, shutdown_all(save_cache=save_cache))
            self.reply(404, {"error": "not found"})
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            self.reply(400, {"error": str(e)})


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
