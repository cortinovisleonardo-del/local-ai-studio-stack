"""STRATA helper: hardware stats + Hugging Face downloads for the web UI. Standard library only (Windows).

Listens on 127.0.0.1 and only answers the STRATA page (Host + Origin checks), so other sites can't start downloads.
"""
import argparse, ctypes, glob, json, os, re, shutil, socket, subprocess, threading, time, uuid, winreg
from ctypes import wintypes as W
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

ap = argparse.ArgumentParser()
ap.add_argument("--base", default=os.path.dirname(os.path.abspath(__file__)))
ap.add_argument("--port", type=int, default=8081)
ap.add_argument("--ui-port", type=int, default=8080)
A = ap.parse_args()
MODELS = os.path.join(A.base, "models")
INI = os.path.join(A.base, "models.ini")
PROFILE = os.path.join(A.base, "device-profile.json")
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


def download(job, repo, files):
    aria, done = shutil.which("aria2c", path=A.base + os.pathsep + os.environ["PATH"]), 0
    os.makedirs(MODELS, exist_ok=True)
    try:
        for f in files:
            base = f["path"].split("/")[-1]
            part = base + ".part"  # renamed only when complete, so the launcher never lists a half file
            cmd = [aria, "-x16", "-s16", "-k1M", "-c", "--file-allocation=none", "--summary-interval=1", "--download-result=hide",
                   "--console-log-level=error", "--allow-overwrite=true", "--auto-file-renaming=false", "-d", MODELS, "-o", part]
            if f.get("sha"):
                cmd.append("--checksum=sha-256=" + f["sha"])
            if os.environ.get("HF_TOKEN"):
                cmd.append("--header=Authorization: Bearer " + os.environ["HF_TOKEN"].strip())
            cmd.append(f"{HF}/{repo}/resolve/main/{quote(f['path'])}")
            if job["state"] != "downloading":
                return
            p = job["proc"] = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                               encoding="utf-8", errors="replace", creationflags=NOWIN)
            tail = []
            for line in p.stdout:
                m = re.search(r"\((\d+)%\).*?DL:(\S+?)(?:\s+ETA:(\S+?))?\]", line)
                if m:
                    job["done"] = done + int(f["size"]) * int(m[1]) // 100
                    job["speed"], job["eta"] = m[2], m[3] or ""
                elif "Checksum" in line:
                    job["speed"], job["eta"] = "verifying", ""
                elif line.strip():
                    tail = (tail + [line.strip()])[-4:]
            code = p.wait()
            if job["state"] != "downloading":
                return
            if code:
                msg = {24: "Hugging Face needs a login for this model: accept its terms, then set HF_TOKEN",
                       32: "The file failed its integrity check"}.get(code, " ".join(tail)[-300:] or f"aria2c error {code}")
                raise RuntimeError(msg)
            os.replace(os.path.join(MODELS, part), os.path.join(MODELS, base))
            done += int(f["size"])
            job["done"] = done
        job["model"] = register(os.path.join(MODELS, files[0]["path"].split("/")[-1]))
        job["state"] = "done"
    except Exception as e:  # shown in the page
        job["state"], job["error"] = "error", str(e)


def public(j):
    return {k: v for k, v in j.items() if k != "proc"}


# ---------- http ----------
HOSTS = {f"{h}:{A.port}" for h in ("127.0.0.1", "localhost")}
ORIGINS = {f"http://{h}:{A.ui_port}" for h in ("127.0.0.1", "localhost")}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def allowed(self):
        return self.headers.get("Host") in HOSTS and self.headers.get("Origin") in ORIGINS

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
        if not self.allowed():
            return self.reply(403, {"error": "forbidden"})
        fn = {"/stats": stats, "/info": info, "/downloads": lambda: [public(j) for j in jobs.values()]}.get(self.path)
        self.reply(200, fn()) if fn else self.reply(404, {"error": "not found"})

    def do_POST(self):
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
            self.reply(404, {"error": "not found"})
        except (ValueError, KeyError, TypeError, AttributeError) as e:
            self.reply(400, {"error": str(e)})


def watchdog():
    """Quit about a minute after the main server is gone, unless something is still downloading."""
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
    threading.Thread(target=watchdog, daemon=True).start()
    server.serve_forever()
