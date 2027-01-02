"""SL Multitasker helper: hardware stats + Hugging Face downloads for the web UI. Standard library only (Windows).

Listens on 127.0.0.1 and only answers the SL Multitasker page (Host + Origin checks), so other sites can't start downloads.
"""
import argparse, base64, csv, ctypes, glob, hashlib, hmac, html as html_mod, io, ipaddress, json, os, re, secrets, shutil, socket, struct, subprocess, sys, tempfile, threading, time, types, uuid, webbrowser, winreg, zipfile, zlib
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes as W
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, parse_qsl, quote, urlencode, urlparse, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener, urlopen
_LOCAL_OPENER = build_opener(ProxyHandler({}))
if os.path.dirname(os.path.abspath(__file__)) not in sys.path:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import coding_ai, documents, models_3d, speedup, voice_chat, web_search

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
DOWNLOAD_JOBS_PATH = os.path.join(A.base, "download-jobs.json")
MODEL_META_CACHE_PATH = os.path.join(A.base, "model-meta-cache.json")
TAGS_DIR = os.path.join(A.base, "presets", "tags")
TAGS_FALLBACK_FILE = os.path.join(TAGS_DIR, "danbooru_tags.csv")
TAGS_MANIFEST_FILE = os.path.join(TAGS_DIR, "datasets.json")
TAG_MAX_DATASETS = 32
COMFY_LOG = os.path.join(A.base, "comfy.log")
SLOTS_DIR = os.path.join(A.base, "cache", "slots")
SLOTS_INDEX = os.path.join(SLOTS_DIR, "index.json")
SLM_STITCH_DIR = os.path.join(A.base, "cache", "stitched")
SLOT_CAP_BYTES = max(256 * 2**20, int(A.slot_cap_gb * 2**30))
HF = os.environ.get("HF_ENDPOINT", "https://huggingface.co").rstrip("/")
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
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
                             capture_output=True, text=True, encoding="utf-8", errors="replace",
                             timeout=4, creationflags=NOWIN).stdout.splitlines()[0]
    except (OSError, IndexError, subprocess.TimeoutExpired):
        return None
    parts = [x.strip() for x in out.split(",")]
    if len(parts) < 6:
        return None
    name, *nums = parts[:6]

    def num(x):
        try:
            return float(x)
        except ValueError:
            return None
    util, used, total, temp, power = map(num, nums)
    return {"name": name, "util": util, "used": (used or 0) * 2**20, "total": (total or 0) * 2**20, "temp": temp, "power": power}


def cpu_name():
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
            return str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).strip() or "Unknown CPU"
    except OSError:
        return "Unknown CPU"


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
        raw = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=6, creationflags=NOWIN).stdout.strip()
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
    llm_meta = _collect_installed_gguf_meta(installed)
    du = shutil.disk_usage(A.base)
    llm_sizes = {}
    llm_bytes = 0
    for _fn in installed:
        _sz = int((llm_meta.get(_fn) or {}).get("size") or 0)
        if not _sz:
            try:
                _sz = int(os.path.getsize(os.path.join(MODELS, _fn)))
            except OSError:
                _sz = 0
        llm_sizes[_fn] = _sz
        llm_bytes += _sz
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
        "diskTotal": int(du.total),
        "diskUsed": int(du.used),
        "diskFree": int(du.free),
        "llmBytes": llm_bytes,
        "installedSizes": llm_sizes,
        "installed": installed,
        "installedMeta": llm_meta,
    }


# ---------- downloads ----------
jobs, jobs_lock, ini_lock = {}, threading.Lock(), threading.Lock()
_MAX_SAVED_DONE_JOBS = 20


def _serialize_job_disk(j):
    keep_keys = (
        "id", "source", "subfolder", "targetDir", "repo", "names", "size", "done",
        "state", "error", "model", "replaced", "replaceName", "sideBySide",
        "metaSaved", "authRequired", "authSource", "authAlreadySignedIn",
        "autoVaeFamily", "createdAt", "_retry",
    )
    out = {k: j[k] for k in keep_keys if k in j}
    if out.get("state") == "downloading":
        out["state"] = "error"
        out["error"] = "Download interrupted when the app closed. Click Retry to resume."
    out["speed"] = ""
    out["eta"] = ""
    return out


def _save_download_jobs():
    with jobs_lock:
        all_jobs = list(jobs.values())
    active_or_failed = [j for j in all_jobs if j.get("state") != "done"]
    done_jobs = [j for j in all_jobs if j.get("state") == "done"][-_MAX_SAVED_DONE_JOBS:]
    payload = [_serialize_job_disk(j) for j in (active_or_failed + done_jobs)]
    try:
        os.makedirs(os.path.dirname(DOWNLOAD_JOBS_PATH) or ".", exist_ok=True)
        tmp = DOWNLOAD_JOBS_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f)
        os.replace(tmp, DOWNLOAD_JOBS_PATH)
    except OSError:
        pass


def _load_download_jobs():
    try:
        if not os.path.isfile(DOWNLOAD_JOBS_PATH):
            return
        with open(DOWNLOAD_JOBS_PATH, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, list):
            return
        with jobs_lock:
            for item in data:
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                if item.get("state") == "downloading":
                    item["state"] = "error"
                    item["error"] = "Download interrupted when the app closed. Click Retry to resume."
                item.setdefault("speed", "")
                item.setdefault("eta", "")
                jobs[str(item["id"])] = item
    except Exception:
        pass


_load_download_jobs()


def has_mtp(path):
    """Whether a GGUF has an MTP head, with which a model guesses its own next words. Others fail to load with it on."""
    with open(path, "rb") as f:  # the key, its type (4 = uint32), then the number of MTP layers
        return re.search(rb"\.nextn_predict_layers\x04\0\0\0[^\0]", f.read(65536)) is not None


def register(path):
    name = re.sub(r"[^A-Za-z0-9._ -]", "-", os.path.basename(path)[:-5])
    with ini_lock:
        text = "version = 1\n"
        if os.path.exists(INI):
            with open(INI, encoding="utf-8") as f:
                text = f.read()
        if f"[{name}]" not in text:
            # start-llama.ps1 writes spec-draft-n-max only when the engine can do MTP
            spec = "spec-type = draft-mtp,ngram-mod\n" if "spec-draft-n-max" in text and has_mtp(path) else ""
            with open(INI, "w", encoding="utf-8") as f:
                f.write(f"{text.rstrip()}\n\n[{name}]\nmodel = {path}\n{spec}")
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


VALID_KV_TYPES = ("auto", "f16", "f8_e4m3", "q8_0", "q4_0", "turbo4", "turbo3")
_llama_caps_cache = {"at": 0.0, "caps": None}


def _probe_llama_caps():
    now = time.time()
    if _llama_caps_cache["caps"] and now - _llama_caps_cache["at"] < 60:
        return dict(_llama_caps_cache["caps"])
    caps = {"fp8": False, "turboQuant": False, "jinja": False, "supported": ["auto", "f16", "q8_0", "q4_0"]}
    exe = next((p for p in (os.path.join(A.base, n) for n in ("llama-server.exe", "llama-server")) if os.path.isfile(p)), "")
    if exe:
        try:
            r = subprocess.run([exe, "--help"], capture_output=True, text=True, timeout=6, creationflags=NOWIN)
            help_txt = (r.stdout or "") + "\n" + (r.stderr or "")
            caps["jinja"] = "--jinja" in help_txt
            caps["fp8"] = "f8_e4m3" in help_txt
            caps["turboQuant"] = bool(re.search(r"turbo[34]|turboquant", help_txt, re.I))
            sup = ["auto", "f16"]
            if caps["fp8"]:
                sup.append("f8_e4m3")
            sup.extend(["q8_0", "q4_0"])
            for tk in ("turbo4", "turbo3"):
                if tk in help_txt.lower():
                    sup.append(tk)
            caps["supported"] = sup
        except Exception:
            pass
    _llama_caps_cache["at"] = now
    _llama_caps_cache["caps"] = caps
    return dict(caps)


def get_llm_kv_cache():
    with config_lock:
        cfg = _load_config()
    kv_type = str(cfg.get("llmKvCache") or "auto").strip().lower()
    if kv_type not in VALID_KV_TYPES:
        kv_type = "auto"
    caps = _probe_llama_caps()
    return {"kvType": kv_type, "supported": caps["supported"], "caps": caps}


def set_llm_kv_cache(kv_type):
    clean = str(kv_type or "auto").strip().lower()
    if clean not in VALID_KV_TYPES:
        raise ValueError(f"Unsupported KV cache precision: {clean}")
    with config_lock:
        cfg = _load_config()
        cfg["llmKvCache"] = clean
        _save_config(cfg)
    caps = _probe_llama_caps()
    note = ""
    if clean in ("f8_e4m3", "turbo4", "turbo3") and clean not in caps["supported"]:
        note = f"Saved {clean}, though the installed llama-server build did not advertise it (restart or update engine to enable)."
    else:
        note = "Saved KV cache setting. Restart SL Multitasker (`code-llm -restart`) for the llama-server startup flag to take effect."
    return {"ok": True, "kvType": clean, "supported": caps["supported"], "caps": caps, "note": note}


def delete_llm_models(names):
    """Safely delete one or more local GGUF LLM files inside MODELS and prune models.ini."""
    if isinstance(names, str):
        names = [names]
    if not isinstance(names, list) or not names:
        raise ValueError("Missing model file names")
    if len(names) > 200:
        raise ValueError("Too many models in one delete request")
    models_root = os.path.realpath(MODELS)
    deleted = []
    failed = []
    freed = 0
    removed_sections = set()
    for raw in names:
        name = str(raw or "").strip()
        if not name or "/" in name or "\\" in name or ".." in name or "\x00" in name:
            failed.append({"name": name, "error": "Invalid model filename"})
            continue
        candidate = name if name.lower().endswith(".gguf") else name + ".gguf"
        rp = os.path.realpath(os.path.join(MODELS, candidate))
        if not os.path.isfile(rp) and name != candidate:
            rp_alt = os.path.realpath(os.path.join(MODELS, name))
            if os.path.isfile(rp_alt):
                rp = rp_alt
                candidate = name
        if not rp.startswith(models_root + os.sep):
            failed.append({"name": name, "error": "Target file is outside the models folder"})
            continue
        if os.path.splitext(rp)[1].lower() != ".gguf":
            failed.append({"name": name, "error": "Refusing to delete non-GGUF file type"})
            continue
        if not os.path.isfile(rp):
            failed.append({"name": name, "error": "Model file does not exist"})
            continue
        try:
            sz = int(os.path.getsize(rp))
            os.remove(rp)
            freed += sz
            base_no_ext = os.path.basename(rp)[:-5]
            san = re.sub(r"[^A-Za-z0-9._ -]", "-", base_no_ext)
            removed_sections.add(san)
            removed_sections.add(base_no_ext)
            removed_sections.add(os.path.basename(rp))
            deleted.append({"name": os.path.basename(rp), "bytes": sz})
        except OSError as e:
            failed.append({"name": os.path.basename(rp), "error": str(e)})
    if removed_sections and os.path.exists(INI):
        with ini_lock:
            try:
                lines = open(INI, encoding="utf-8").read().splitlines()
                out_lines = []
                i = 0
                deleted_names = {d["name"].lower() for d in deleted}
                while i < len(lines):
                    s = lines[i].strip()
                    if s.startswith("[") and s.endswith("]"):
                        sec = s[1:-1].strip()
                        j = i + 1
                        block = [lines[i]]
                        points_deleted = False
                        while j < len(lines) and not (lines[j].strip().startswith("[") and lines[j].strip().endswith("]")):
                            block.append(lines[j])
                            m = re.match(r"^\s*model\s*=\s*(.+)$", lines[j], re.IGNORECASE)
                            if m and os.path.basename(m.group(1).strip().strip('"')).lower() in deleted_names:
                                points_deleted = True
                            j += 1
                        if sec in removed_sections or points_deleted:
                            i = j
                            continue
                        out_lines.extend(block)
                        i = j
                    else:
                        out_lines.append(lines[i])
                        i += 1
                tmp = INI + ".tmp"
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write("\n".join(out_lines).rstrip() + "\n")
                os.replace(tmp, INI)
            except OSError:
                pass
    return {"ok": len(deleted) > 0 or len(failed) == 0, "deleted": deleted, "failed": failed, "freedBytes": freed}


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
        with jobs_lock:
            if any(j["state"] == "downloading" and base in j["names"] for j in jobs.values()):
                raise ValueError(f"{base} is already downloading")
    size = sum(int(f["size"]) for f in files)
    if size + 2 * 2**30 > shutil.disk_usage(A.base).free:
        raise ValueError("Not enough free disk space")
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


def _check_complete(resp, received):
    """A connection that drops ends the stream like a finished file does, so compare the byte count."""
    promised = int(resp.headers.get("Content-Length") or 0)
    if promised and received < promised:
        raise RuntimeError("The connection dropped before the file was complete. Click Retry to resume.")


def download_urllib(job, url, part_path, base_done, fsize):
    """Fallback streaming HTTPS downloader using Windows native socket stack & system proxy."""
    headers = {"User-Agent": "SL-Multitasker/1.0"}
    hf_tok = _get_token("hfToken")
    if hf_tok:
        headers["Authorization"] = "Bearer " + hf_tok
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
        _check_complete(resp, cur - (existing if mode == "ab" else 0))
    return True


def _run_aria2(job, aria, url, part, done, fsize, conns=16):
    cmd = [aria, f"-x{conns}", f"-s{conns}", "-k1M", "-c", "--file-allocation=none",
           "--disable-ipv6=true",
           "--show-console-readout=false", "--summary-interval=1", "--download-result=hide",
           "--connect-timeout=15", "--timeout=30", "--max-tries=5", "--retry-wait=3",
           "--console-log-level=error", "--allow-overwrite=true", "--auto-file-renaming=false",
           "-d", MODELS, "-o", part]
    hf_tok = _get_token("hfToken")
    if hf_tok:
        cmd.append("--header=Authorization: Bearer " + hf_tok)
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
            code, detail = (1, "aria2c unavailable")
            if aria:
                code, detail = _run_aria2(job, aria, url, part, done, fsize, conns=16)
                if job["state"] != "downloading":
                    return
            # Retry gently with fewer connections, then fall back to native Python HTTPS if aria2 is missing or hits network issues
            net_err = (not aria) or code in (1, 2, 6, 19) or bool(re.search(r"unreachable|socket|reset|refused|network problem", detail, re.IGNORECASE))
            if code and net_err:
                if aria:
                    code, detail = _run_aria2(job, aria, url, part, done, fsize, conns=4)
                    if job["state"] != "downloading":
                        return
                if code:
                    job["speed"], job["eta"] = ("downloading" if not aria else "fallback"), ""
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
                    job["authRequired"] = True
                    job["authSource"] = "hf"
                    job["authAlreadySignedIn"] = bool(_get_provider_tokens("hfToken"))
                    msg = "Hugging Face denied access (login or gated model terms needed). Accept the model terms on Hugging Face, then sign in or set HF_TOKEN."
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
            try:
                if repo:
                    with meta_cache_lock:
                        cache = _load_model_meta_cache()
                        k = f"llm:{base}"
                        cur = cache.get(k) if isinstance(cache.get(k), dict) else {}
                        if cur.get("repo") != repo:
                            cache[k] = dict(cur, repo=repo)
                            _save_model_meta_cache(cache)
            except Exception:
                pass
            done += fsize
            job["done"] = done
        job["model"] = register(os.path.join(MODELS, files[0]["path"].split("/")[-1]))
        job["state"] = "done"
        _save_download_jobs()
    except Exception as e:  # shown in the page
        job["state"], job["error"] = "error", str(e)
        _save_download_jobs()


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
    out = {k: v for k, v in j.items() if k not in ("proc", "_retry")}
    out["canRetry"] = bool(j.get("_retry"))
    return out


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


def shutdown_status():
    """Return a fast snapshot of active SL-managed processes and resources before shutdown."""
    with jobs_lock:
        dl_names = [
            (j.get("names") or [j.get("repo") or "download"])[0]
            for j in jobs.values()
            if j.get("state") == "downloading"
        ]
    comfy_port = _effective_comfy_port()
    with comfy_lock:
        comfy_owned = bool(comfy_state.get("started_by_sl"))
        comfy_proc = comfy_state.get("proc")
    comfy_running = False
    comfy_starting = False
    comfy_queue = 0
    try:
        with socket.create_connection(("127.0.0.1", comfy_port), timeout=0.25):
            pass
        comfy_running = _check_comfy_http(comfy_port, timeout=0.6) is not None
        if comfy_running:
            try:
                q = _comfy_json("GET", "/queue", timeout=0.8)
                comfy_queue = len(q.get("queue_running") or []) + len(q.get("queue_pending") or [])
            except Exception:
                comfy_queue = 0
    except Exception:
        comfy_running = False
    if not comfy_running and comfy_proc is not None and comfy_proc.poll() is None:
        comfy_starting = True
    with code_lock:
        coding_running = sum(1 for j in code_exec_jobs.values() if j.get("state") == "running")
    return {
        "supported": True,
        "uiPort": int(A.ui_port),
        "helperPort": int(A.port),
        "activeSlot": {
            "active": bool(last_active_slot.get("model") and last_active_slot.get("chat")),
            "model": last_active_slot.get("model") or "",
            "chat": last_active_slot.get("chat") or "",
        },
        "downloads": {
            "active": len(dl_names),
            "names": dl_names[:3],
        },
        "comfy": {
            "running": comfy_running,
            "starting": comfy_starting,
            "startedBySL": comfy_owned,
            "port": comfy_port,
            "queueActive": comfy_queue,
        },
        "coding": {
            "runningJobs": coding_running,
        },
    }


def shutdown_all(save_cache=True):
    """Cancel downloads, best-effort save active KV slot, then asynchronously stop llama-server, ComfyUI, coding jobs, and studio.py."""
    global shutdown_started
    with shutdown_lock:
        if shutdown_started:
            return {"ok": True, "stopping": True, "alreadyStopping": True}
        shutdown_started = True

    cancelled = 0
    with jobs_lock:
        active_jobs = list(jobs.values())
    for job in active_jobs:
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
        with comfy_lock:
            comfy_owned = bool(comfy_state.get("started_by_sl"))
            comfy_proc = comfy_state.get("proc")
        if comfy_owned and comfy_proc is not None:
            try:
                _comfy_json("POST", "/interrupt", {}, timeout=1.2)
            except Exception:
                pass
            res = stop_comfyui()
            stopped_comfy = bool(res.get("stopped"))
    except Exception:
        pass

    stopped_code = 0
    try:
        code_pi_stop()
        cres = code_exec_stop()
        stopped_code = int((cres or {}).get("stopped") or 0)
    except Exception:
        pass

    def _teardown():
        time.sleep(0.25)
        documents.stop()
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
    return {
        "ok": True,
        "stopping": True,
        "savedSlot": saved_slot,
        "cancelledDownloads": cancelled,
        "stoppedComfy": stopped_comfy,
        "stoppedCodeJobs": stopped_code,
    }


# ---------- local config (never returns raw API keys) ----------
config_lock = threading.Lock()
COMFY_SUBFOLDERS = (
    "checkpoints", "loras", "vae", "controlnet",
    "upscale_models", "text_encoders", "clip",
    "embeddings", "diffusion_models", "unet",
    "clip_vision", "animatediff_models", "animatediff_motion_lora",
    "hypernetworks", "style_models", "ipadapter",
    "poses", "wildcards", "workflows",
    "ultralytics", "sams", "adetailer",
)
_EXTRA_ADETAILER_KEYS = (
    "ultralytics", "ultralytics_bbox", "ultralytics_segm",
    "sams", "adetailer", "bbox", "segm", "mmdets",
    "mmdets_bbox", "mmdets_segm", "yolo", "mediapipe", "onnx",
)
EXTRA_ASSET_EXTS = {
    "workflows": (".json", ".zip"),
    "wildcards": (".txt", ".yaml", ".yml", ".zip"),
    "poses": (".png", ".jpg", ".jpeg", ".webp", ".json", ".zip"),
}
MODEL_EXTS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".onnx", ".sft")
ARCHIVE_EXTS = (".zip",)
DOWNLOADABLE_EXTS = MODEL_EXTS + ARCHIVE_EXTS
PICKLE_EXTS = (".ckpt", ".pt", ".pth", ".bin")


def _load_config():
    for attempt in range(5):
        try:
            with open(CONFIG_PATH, encoding="utf-8-sig") as f:  # Notepad may add a byte order mark
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except FileNotFoundError:
            return {}
        except OSError:  # locked for a moment, for example by an antivirus scan
            time.sleep(0.05 * (attempt + 1))
        except ValueError:
            # The next save would replace this file and the keys in it, so keep a copy to repair.
            try:
                shutil.copyfile(CONFIG_PATH, CONFIG_PATH + ".unreadable")
            except OSError:
                pass
            return {}
    raise RuntimeError("studio-config.json can't be read. Close the program that has it open, then try again.")


def _save_config(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, CONFIG_PATH)


coding_ai.configure(lambda: _load_config(), lambda cfg: _save_config(cfg), config_lock, A.port)
models_3d.configure(A.base)
web_search.configure(A.base)
voice_chat.configure(A.base)


# ---------- OAuth 2.0 login (Civitai PKCE, Hugging Face PKCE, GitHub Device Flow) ----------
oauth_lock = threading.Lock()
oauth_refresh_lock = threading.Lock()
_oauth_pending = {}  # state -> {provider, verifier, redirectUri, expiresAt}
_oauth_device = {}   # provider -> {active, status, userCode, verificationUri, interval, expiresAt, error, cancel}
_OAUTH_STATE_TTL = 600
_OAUTH_MAX_STATES = 64

OAUTH_PROVIDERS = {
    "civitai": {
        "label": "Civitai",
        "tokenKey": "civitaiKey",
        "flow": "pkce",
        "authorizeUrl": "https://auth.civitai.com/api/auth/oauth/authorize",
        "tokenUrl": "https://auth.civitai.com/api/auth/oauth/token",
        "userinfoUrl": "https://auth.civitai.com/api/auth/oauth/userinfo",
        "revokeUrl": "https://auth.civitai.com/api/auth/oauth/revoke",
        "scope": "5",  # UserRead (1) | ModelsRead (4)
        "setupUrl": "https://civitai.com/user/account",
        "envClientId": "CIVITAI_CLIENT_ID",
        "envClientSecret": "CIVITAI_CLIENT_SECRET",
    },
    "hf": {
        "label": "Hugging Face",
        "tokenKey": "hfToken",
        "flow": "pkce",
        "authorizeUrl": "https://huggingface.co/oauth/authorize",
        "tokenUrl": "https://huggingface.co/oauth/token",
        "userinfoUrl": "https://huggingface.co/api/whoami-v2",
        "revokeUrl": "",
        "scope": "openid profile read-repos gated-repos",
        "setupUrl": "https://huggingface.co/settings/connected-applications",
        "envClientId": "HF_CLIENT_ID",
        "envClientSecret": "HF_CLIENT_SECRET",
    },
    "github": {
        "label": "GitHub",
        "tokenKey": "githubToken",
        "flow": "device",
        "deviceUrl": "https://github.com/login/device/code",
        "tokenUrl": "https://github.com/login/oauth/access_token",
        "userinfoUrl": "https://api.github.com/user",
        "revokeUrl": "",
        "scope": "read:user",
        "setupUrl": "https://github.com/settings/developers",
        "envClientId": "GITHUB_CLIENT_ID",
        "envClientSecret": "GITHUB_CLIENT_SECRET",
    },
}


def _oauth_callback_url(provider):
    return f"http://127.0.0.1:{A.port}/auth/callback/{provider}"


def _oauth_client_creds(provider, cfg=None):
    spec = OAUTH_PROVIDERS.get(provider)
    if not spec:
        return "", ""
    c = cfg if isinstance(cfg, dict) else _load_config()
    oc = (c.get("oauthClients") or {}).get(provider) or {}
    cid = str(oc.get("clientId") or os.environ.get(spec["envClientId"], "") or "").strip()
    csec = str(oc.get("clientSecret") or os.environ.get(spec["envClientSecret"], "") or "").strip()
    return cid, csec


def _oauth_make_pkce():
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _oauth_prune_states():
    now = time.time()
    expired = [k for k, v in _oauth_pending.items() if v.get("expiresAt", 0) <= now]
    for k in expired:
        _oauth_pending.pop(k, None)
    while len(_oauth_pending) >= _OAUTH_MAX_STATES:
        oldest = next(iter(_oauth_pending))
        _oauth_pending.pop(oldest, None)


def _oauth_http_post_form(url, data, headers=None, timeout=15):
    hdrs = {
        "User-Agent": "SL-Multitasker/1.0",
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
    }
    if headers:
        hdrs.update(headers)
    req = Request(url, data=urlencode(data).encode("utf-8"), headers=hdrs, method="POST")
    try:
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read(262144).decode("utf-8", errors="replace")
            return resp.status, json.loads(raw or "{}")
    except HTTPError as he:
        raw = he.read(262144).decode("utf-8", errors="replace") if getattr(he, "fp", None) else ""
        try:
            body = json.loads(raw or "{}")
        except Exception:
            body = {"error": f"HTTP {he.code}: {he.reason}"}
        return he.code, body


def _oauth_fetch_user(provider, access_token):
    spec = OAUTH_PROVIDERS.get(provider)
    if not spec or not access_token:
        return ""
    try:
        hdrs = {
            "User-Agent": "SL-Multitasker/1.0",
            "Accept": "application/json",
            "Authorization": f"Bearer {access_token}",
        }
        with urlopen(Request(spec["userinfoUrl"], headers=hdrs), timeout=10) as resp:
            info = json.loads(resp.read(131072).decode("utf-8", errors="replace") or "{}")
        if not isinstance(info, dict):
            return ""
        for k in ("username", "preferred_username", "login", "name", "email"):
            v = str(info.get(k) or "").strip()
            if v:
                return v[:80]
    except Exception:
        pass
    return ""


def _oauth_save_session(provider, token_data):
    access = str(token_data.get("access_token") or "").strip()
    if not access:
        raise ValueError("Provider did not return an access token")
    refresh = str(token_data.get("refresh_token") or "").strip()
    try:
        expires_in = int(token_data.get("expires_in") or 0)
    except Exception:
        expires_in = 0
    expires_at = (time.time() + max(60, expires_in)) if expires_in > 0 else 0
    user = _oauth_fetch_user(provider, access)
    with config_lock:
        cfg = _load_config()
        oa = cfg.get("oauth")
        if not isinstance(oa, dict):
            oa = {}
        prev = oa.get(provider) if isinstance(oa.get(provider), dict) else {}
        oa[provider] = {
            "accessToken": access[:2048],
            "refreshToken": (refresh or str(prev.get("refreshToken") or ""))[:2048],
            "expiresAt": expires_at,
            "user": user or str(prev.get("user") or ""),
            "connectedAt": int(time.time()),
        }
        cfg["oauth"] = oa
        # Clear any old manual key when user explicitly signs in via OAuth
        _save_config(cfg)
    return oa[provider]["user"]


def _oauth_refresh_if_needed(provider):
    spec = OAUTH_PROVIDERS.get(provider)
    if not spec:
        return ""
    with oauth_refresh_lock:
        cfg = _load_config()
        entry = (cfg.get("oauth") or {}).get(provider)
        if not isinstance(entry, dict):
            return ""
        access = str(entry.get("accessToken") or "").strip()
        refresh = str(entry.get("refreshToken") or "").strip()
        expires_at = float(entry.get("expiresAt") or 0)
        if access and (not expires_at or expires_at > time.time() + 60):
            return access
        if not refresh:
            return access if (access and (not expires_at or expires_at > time.time())) else ""
        cid, csec = _oauth_client_creds(provider, cfg)
        if not cid:
            return access
        form = {
            "grant_type": "refresh_token",
            "refresh_token": refresh,
            "client_id": cid,
        }
        hdrs = {}
        if csec:
            form["client_secret"] = csec
            if provider == "hf":
                b64 = base64.b64encode(f"{cid}:{csec}".encode("utf-8")).decode("ascii")
                hdrs["Authorization"] = f"Basic {b64}"
        try:
            code, data = _oauth_http_post_form(spec["tokenUrl"], form, headers=hdrs, timeout=12)
            if 200 <= code < 300 and data.get("access_token"):
                _oauth_save_session(provider, data)
                return str(data["access_token"]).strip()
        except Exception:
            pass
        return access if (access and (not expires_at or expires_at > time.time())) else ""


def _normalize_api_token(raw):
    s = str(raw or "").strip()
    if len(s) >= 2 and ((s[0] == '"' and s[-1] == '"') or (s[0] == "'" and s[-1] == "'")):
        s = s[1:-1].strip()
    if len(s) > 7 and s[:7].lower() == "bearer ":
        s = s[7:].strip()
    if any(ch in s for ch in ("\r", "\n", "\x00")):
        return ""
    return s[:400]


def _verify_and_save_provider_key(provider, raw_key, save=True):
    pid = str(provider or "").strip().lower()
    if pid == "huggingface":
        pid = "hf"
    spec = OAUTH_PROVIDERS.get(pid)
    if not spec:
        raise ValueError("Unsupported provider")
    tok = _normalize_api_token(raw_key)
    if not tok or len(tok) < 8:
        raise ValueError(f"Paste a valid {spec['label']} API key or token first.")

    verified = False
    user = ""
    domain_used = ""
    warning = ""

    if pid == "civitai":
        last_status = 0
        last_net_err = None
        for dom in ("civitai.com", "civitai.red"):
            for mode in ("bearer", "query"):
                try:
                    url = f"https://{dom}/api/v1/models?favorites=true&limit=1"
                    hdrs = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json"}
                    if mode == "bearer":
                        hdrs["Authorization"] = f"Bearer {tok}"
                    else:
                        url = _append_query_token(url, tok)
                    with _EXT_OPENER.open(Request(url, headers=hdrs), timeout=10) as resp:
                        raw = resp.read(32768).decode("utf-8", errors="replace")
                        json.loads(raw or "{}")
                    verified = True
                    domain_used = dom
                    break
                except HTTPError as he:
                    last_status = int(he.code or 0)
                    continue
                except (URLError, ValueError, OSError) as ex:
                    last_net_err = ex
                    continue
            if verified:
                break
        if not verified:
            if last_status in (401, 403):
                raise ValueError(
                    f"Civitai rejected that API key (HTTP {last_status}). Make sure you copied a personal API key from Civitai Account Settings → API Keys."
                )
            warning = f"Saved locally (could not verify online right now{f': {last_net_err}' if last_net_err else ''})."
    elif pid == "hf":
        try:
            hdrs = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json", "Authorization": f"Bearer {tok}"}
            with _EXT_OPENER.open(Request("https://huggingface.co/api/whoami-v2", headers=hdrs), timeout=10) as resp:
                info = json.loads(resp.read(65536).decode("utf-8", errors="replace") or "{}")
            verified = True
            user = str(info.get("name") or info.get("fullname") or info.get("email") or "").strip()[:80]
        except HTTPError as he:
            if he.code in (401, 403):
                raise ValueError(f"Hugging Face rejected that token (HTTP {he.code}). Check that you copied a valid Read token.")
            warning = f"Saved locally (Hugging Face returned HTTP {he.code})."
        except (URLError, ValueError, OSError):
            warning = "Saved locally (could not reach Hugging Face to verify online right now)."
    elif pid == "github":
        try:
            hdrs = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json", "Authorization": f"Bearer {tok}"}
            with _EXT_OPENER.open(Request("https://api.github.com/user", headers=hdrs), timeout=10) as resp:
                info = json.loads(resp.read(65536).decode("utf-8", errors="replace") or "{}")
            verified = True
            user = str(info.get("login") or info.get("name") or "").strip()[:80]
        except HTTPError as he:
            if he.code in (401, 403):
                raise ValueError(f"GitHub rejected that token (HTTP {he.code}).")
            warning = f"Saved locally (GitHub returned HTTP {he.code})."
        except (URLError, ValueError, OSError):
            warning = "Saved locally (could not reach GitHub to verify online right now)."

    if save:
        with config_lock:
            cfg = _load_config()
            cfg[spec["tokenKey"]] = tok
            meta_map = cfg.get("apiKeyMeta") if isinstance(cfg.get("apiKeyMeta"), dict) else {}
            meta_map[pid] = {
                "verified": verified,
                "user": user,
                "domain": domain_used,
                "checkedAt": int(time.time()),
            }
            cfg["apiKeyMeta"] = meta_map
            _save_config(cfg)

    status = _oauth_status_payload()
    return {
        "ok": True,
        "provider": pid,
        "verified": verified,
        "user": user,
        "domain": domain_used,
        "warning": warning,
        "providers": status.get("providers", {}),
    }


def _oauth_status_payload():
    cfg = _load_config()
    oa = cfg.get("oauth") if isinstance(cfg.get("oauth"), dict) else {}
    km = cfg.get("apiKeyMeta") if isinstance(cfg.get("apiKeyMeta"), dict) else {}
    out = {}
    with oauth_lock:
        dev_snap = {k: dict(v) for k, v in _oauth_device.items()}
    for pid, spec in OAUTH_PROVIDERS.items():
        cid, csec = _oauth_client_creds(pid, cfg)
        entry = oa.get(pid) if isinstance(oa.get(pid), dict) else {}
        key_meta = km.get(pid) if isinstance(km.get(pid), dict) else {}
        manual_key = _normalize_api_token(cfg.get(spec["tokenKey"]))
        env_key = _normalize_api_token(os.environ.get({
            "civitaiKey": "CIVITAI_API_KEY",
            "hfToken": "HF_TOKEN",
            "githubToken": "GITHUB_TOKEN",
        }.get(spec["tokenKey"], ""), ""))
        access_tok = str(entry.get("accessToken") or "").strip()
        refresh_tok = str(entry.get("refreshToken") or "").strip()
        expires_at = float(entry.get("expiresAt") or 0)
        oauth_expired = bool(access_tok and expires_at > 0 and expires_at <= time.time() and not refresh_tok)
        has_oauth = bool(access_tok) and not oauth_expired
        has_key = bool(manual_key or env_key)
        # Prefer explicit personal API key on Civitai since keys work on all gated downloads
        mode = ("key" if (pid == "civitai" and has_key) else ("oauth" if has_oauth else ("key" if has_key else "none")))
        user_label = str(entry.get("user") or "") if mode == "oauth" else str(key_meta.get("user") or "")
        dev = dev_snap.get(pid) or {}
        if dev.get("expiresAt") and dev["expiresAt"] <= time.time() and dev.get("status") == "pending":
            dev["status"] = "expired"
            dev["active"] = False
            dev["error"] = "Device code expired. Try again."
        out[pid] = {
            "provider": pid,
            "label": spec["label"],
            "flow": spec["flow"],
            "connected": mode != "none",
            "mode": mode,
            "expired": oauth_expired,
            "user": user_label,
            "keyVerified": bool(key_meta.get("verified")) if mode == "key" else False,
            "hasApiKey": has_key,
            "clientConfigured": bool(cid),
            "hasClientSecret": bool(csec),
            "callbackUrl": _oauth_callback_url(pid),
            "setupUrl": spec["setupUrl"],
            "envClientId": spec["envClientId"],
            "device": {
                "active": bool(dev.get("active")),
                "status": str(dev.get("status") or ""),
                "userCode": str(dev.get("userCode") or ""),
                "verificationUri": str(dev.get("verificationUri") or ""),
                "error": str(dev.get("error") or ""),
            } if dev else None,
        }
    return {"runtime": "local", "providers": out}


def _oauth_start(provider, open_browser=False):
    pid = str(provider or "").strip().lower()
    if pid == "huggingface":
        pid = "hf"
    spec = OAUTH_PROVIDERS.get(pid)
    if not spec:
        raise ValueError("Unsupported provider")
    cid, csec = _oauth_client_creds(pid)
    if not cid:
        err_msg = (
            "Civitai OAuth requires an app Client ID. Paste your personal Civitai API key above (quickest), or add an OAuth Client ID below."
            if pid == "civitai"
            else f"Add your {spec['label']} OAuth Client ID first (one-time setup)."
        )
        return {
            "ok": False,
            "configured": False,
            "provider": pid,
            "callbackUrl": _oauth_callback_url(pid),
            "setupUrl": spec["setupUrl"],
            "error": err_msg,
        }
    if spec["flow"] == "device":
        code, data = _oauth_http_post_form(spec["deviceUrl"], {"client_id": cid, "scope": spec["scope"]}, timeout=15)
        if not (200 <= code < 300) or not data.get("device_code") or not data.get("user_code"):
            err = str(data.get("error_description") or data.get("error") or f"Failed to start {spec['label']} device login")
            raise RuntimeError(err)
        device_code = str(data["device_code"])
        user_code = str(data["user_code"])
        verify_uri = str(data.get("verification_uri") or "https://github.com/login/device")
        interval = max(5, min(30, int(data.get("interval") or 5)))
        expires_in = max(60, min(900, int(data.get("expires_in") or 900)))
        cancel_ev = threading.Event()
        with oauth_lock:
            prev = _oauth_device.get(pid)
            if prev and prev.get("_cancel"):
                prev["_cancel"].set()
            _oauth_device[pid] = {
                "active": True,
                "status": "pending",
                "userCode": user_code,
                "verificationUri": verify_uri,
                "interval": interval,
                "expiresAt": time.time() + expires_in,
                "error": "",
                "_cancel": cancel_ev,
            }

        def _poll_device():
            nonlocal interval
            deadline = time.time() + expires_in
            while not cancel_ev.is_set() and time.time() < deadline:
                if cancel_ev.wait(interval):
                    return
                try:
                    tcode, tdata = _oauth_http_post_form(spec["tokenUrl"], {
                        "client_id": cid,
                        "device_code": device_code,
                        "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                    }, timeout=15)
                    if 200 <= tcode < 300 and tdata.get("access_token"):
                        _oauth_save_session(pid, tdata)
                        with oauth_lock:
                            _oauth_device[pid] = {"active": False, "status": "done", "userCode": "", "verificationUri": "", "error": ""}
                        return
                    err = str(tdata.get("error") or "")
                    if err == "authorization_pending":
                        continue
                    if err == "slow_down":
                        interval = min(30, interval + 5)
                        continue
                    msg = str(tdata.get("error_description") or err or "Sign-in cancelled or denied")
                    with oauth_lock:
                        _oauth_device[pid] = {"active": False, "status": "error", "userCode": "", "verificationUri": "", "error": msg}
                    return
                except Exception as ex:
                    with oauth_lock:
                        _oauth_device[pid] = {"active": False, "status": "error", "userCode": "", "verificationUri": "", "error": str(ex)}
                    return
            if not cancel_ev.is_set():
                with oauth_lock:
                    _oauth_device[pid] = {"active": False, "status": "expired", "userCode": "", "verificationUri": "", "error": "Device code expired. Try again."}

        threading.Thread(target=_poll_device, daemon=True).start()
        if open_browser and verify_uri.startswith("https://"):
            try:
                webbrowser.open(verify_uri, new=2)
            except Exception:
                pass
        return {
            "ok": True,
            "mode": "device",
            "provider": pid,
            "userCode": user_code,
            "verificationUri": verify_uri,
            "interval": interval,
            "expiresIn": expires_in,
        }

    # PKCE Authorization Code flow (Civitai, Hugging Face)
    verifier, challenge = _oauth_make_pkce()
    state = secrets.token_urlsafe(32)
    redir = _oauth_callback_url(pid)
    with oauth_lock:
        _oauth_prune_states()
        _oauth_pending[state] = {
            "provider": pid,
            "verifier": verifier,
            "redirectUri": redir,
            "expiresAt": time.time() + _OAUTH_STATE_TTL,
        }
    params = {
        "client_id": cid,
        "redirect_uri": redir,
        "response_type": "code",
        "scope": spec["scope"],
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    auth_url = spec["authorizeUrl"] + "?" + urlencode(params)
    if open_browser:
        try:
            webbrowser.open(auth_url, new=2)
        except Exception:
            pass
    return {"ok": True, "mode": "pkce", "provider": pid, "url": auth_url, "callbackUrl": redir}


def _oauth_callback_html(ok, label, message):
    title = f"{html_mod.escape(label)} Sign-In"
    msg = html_mod.escape(str(message or ""))
    color = "#2ee59d" if ok else "#fb7185"
    heading = "Signed in!" if ok else "Sign-in failed"
    return (
        f"<!doctype html><html><head><meta charset='utf-8'><title>{title}</title>"
        f"<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0e14;color:#e6edf3;font:14px/1.5 system-ui,-apple-system,sans-serif}}"
        f".card{{max-width:420px;padding:28px;border:1px solid #263042;border-radius:14px;background:#111622;text-align:center}}"
        f"h1{{margin:0 0 8px;font-size:20px;color:{color}}}p{{margin:0 0 14px;color:#b8c2d0}}</style></head>"
        f"<body><div class='card'><h1>{heading}</h1><p>{msg}</p><p style='font-size:12px;color:#7f8ea3'>You can close this window and return to SL Multitasker.</p></div>"
        f"<script>setTimeout(function(){{try{{window.close()}}catch(e){{}}}},1800);</script></body></html>"
    ).encode("utf-8")


def _oauth_handle_callback(provider, qs):
    pid = str(provider or "").strip().lower()
    spec = OAUTH_PROVIDERS.get(pid)
    if not spec:
        return 400, _oauth_callback_html(False, "OAuth", "Unknown provider.")
    err = str((qs.get("error", [""])[0] or "")).strip()
    if err:
        err_desc = str((qs.get("error_description", [""])[0] or err)).strip()
        return 400, _oauth_callback_html(False, spec["label"], err_desc)
    code = str((qs.get("code", [""])[0] or "")).strip()
    incoming_state = str((qs.get("state", [""])[0] or "")).strip()
    if not code or not incoming_state:
        return 400, _oauth_callback_html(False, spec["label"], "Missing authorization code or state.")
    entry = None
    with oauth_lock:
        _oauth_prune_states()
        matched_key = None
        for k in list(_oauth_pending.keys()):
            if hmac.compare_digest(k, incoming_state):
                matched_key = k
                break
        if matched_key is not None:
            entry = _oauth_pending.pop(matched_key, None)
    if not entry or entry.get("provider") != pid or entry.get("expiresAt", 0) <= time.time():
        return 400, _oauth_callback_html(False, spec["label"], "Invalid or expired sign-in state. Please try again.")
    cid, csec = _oauth_client_creds(pid)
    if not cid:
        return 400, _oauth_callback_html(False, spec["label"], "OAuth Client ID is not configured.")
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": entry["redirectUri"],
        "client_id": cid,
        "code_verifier": entry["verifier"],
    }
    hdrs = {}
    if csec:
        form["client_secret"] = csec
        if pid == "hf":
            b64 = base64.b64encode(f"{cid}:{csec}".encode("utf-8")).decode("ascii")
            hdrs["Authorization"] = f"Basic {b64}"
    try:
        tcode, tdata = _oauth_http_post_form(spec["tokenUrl"], form, headers=hdrs, timeout=15)
        if not (200 <= tcode < 300) or not tdata.get("access_token"):
            msg = str(tdata.get("error_description") or tdata.get("error") or f"Token exchange failed (HTTP {tcode})")
            return 400, _oauth_callback_html(False, spec["label"], msg)
        user = _oauth_save_session(pid, tdata)
        who = f" as {user}" if user else ""
        return 200, _oauth_callback_html(True, spec["label"], f"Connected to {spec['label']}{who}.")
    except Exception as ex:
        return 500, _oauth_callback_html(False, spec["label"], f"Sign-in failed: {ex}")


def _oauth_logout(provider):
    pid = str(provider or "").strip().lower()
    if pid == "huggingface":
        pid = "hf"
    spec = OAUTH_PROVIDERS.get(pid)
    if not spec:
        raise ValueError("Unsupported provider")
    with oauth_lock:
        dev = _oauth_device.pop(pid, None)
        if dev and dev.get("_cancel"):
            dev["_cancel"].set()
    with config_lock:
        cfg = _load_config()
        oa = cfg.get("oauth") if isinstance(cfg.get("oauth"), dict) else {}
        entry = oa.pop(pid, None)
        cfg["oauth"] = oa
        cfg.pop(spec["tokenKey"], None)
        km = cfg.get("apiKeyMeta") if isinstance(cfg.get("apiKeyMeta"), dict) else {}
        if pid in km:
            km.pop(pid, None)
            cfg["apiKeyMeta"] = km
        _save_config(cfg)
    if spec.get("revokeUrl") and isinstance(entry, dict) and entry.get("accessToken"):
        try:
            cid, csec = _oauth_client_creds(pid)
            data = {"token": entry["accessToken"]}
            if cid:
                data["client_id"] = cid
            if csec:
                data["client_secret"] = csec
            _oauth_http_post_form(spec["revokeUrl"], data, timeout=6)
        except Exception:
            pass
    return _oauth_status_payload()


def _get_provider_tokens(name):
    """Return ordered distinct candidate tokens (OAuth session, config API key, env var)."""
    env_map = {
        "civitaiKey": "CIVITAI_API_KEY",
        "hfToken": "HF_TOKEN",
        "githubToken": "GITHUB_TOKEN",
    }
    provider_map = {
        "civitaiKey": "civitai",
        "hfToken": "hf",
        "githubToken": "github",
    }
    out = []
    seen = set()

    def _push(v):
        s = _normalize_api_token(v)
        if s and s not in seen:
            seen.add(s)
            out.append(s)

    pid = provider_map.get(name, "")
    cfg = _load_config()
    env_name = env_map.get(name, "")
    if name == "civitaiKey":
        # Prefer explicit personal API key on Civitai first since API keys work on all gated downloads
        _push(cfg.get(name))
        if env_name:
            _push(os.environ.get(env_name))
        if pid:
            _push(_oauth_refresh_if_needed(pid))
    else:
        if pid:
            _push(_oauth_refresh_if_needed(pid))
        _push(cfg.get(name))
        if env_name:
            _push(os.environ.get(env_name))
    return out


def _get_token(name):
    toks = _get_provider_tokens(name)
    return toks[0] if toks else ""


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
    "last_error": "",
    "detected_port": None,
    "last_scan": None,
    "last_scan_at": 0.0,
    "rescanning": False,
    "tag_cache_path": "",
    "tag_cache_mtime": 0.0,
    "tag_cache_sig": "",
    "tag_cache": [],
    "tag_file_cache": {},
    "tag_prefix2": {},
    "tag_query_cache": {},
    "tag_warming": False,
    "ws_client_id": "sl-" + uuid.uuid4().hex[:10],
    "ws_thread": None,
    "ws_connected": False,
    "ws_port": None,
    "jobs": {},
    "accel_cache": None,
    "accel_cache_at": 0.0,
    "accel_cache_key": "",
    "modules_need_restart": False,
    "module_install_job": None,
}
comfy_module_lock = threading.Lock()
meta_cache_lock = threading.Lock()
_VALID_FAMILIES = ("illustrious", "noobai", "pony", "sdxl", "flux", "krea2", "moss", "anima", "sd3", "sd15", "other")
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
                    if k in COMFY_SUBFOLDERS or k in _EXTRA_ADETAILER_KEYS:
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
            if k in COMFY_SUBFOLDERS or k in _EXTRA_ADETAILER_KEYS:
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


def _extract_bat_launch_args(bat_path):
    """Extract CLI flags passed after main.py in a portable ComfyUI .bat launcher."""
    import shlex
    try:
        with open(bat_path, "r", encoding="utf-8", errors="replace") as f:
            lines = f.read(8192).splitlines()
    except OSError:
        return []
    args_out = []
    for raw in lines:
        line = raw.strip()
        if not line or line.lower().startswith(("rem ", "@rem ", "::")):
            continue
        m = re.search(r"main\.py[\"']?\s+(.*)$", line, re.IGNORECASE)
        if not m:
            continue
        tail = m.group(1)
        tail = re.sub(r"\s+%[\*0-9].*$", "", tail).strip()
        try:
            tokens = shlex.split(tail, posix=False)
        except ValueError:
            tokens = tail.split()
        skip_next = False
        for tok in tokens:
            t = tok.strip().strip('"').strip("'")
            if skip_next:
                skip_next = False
                continue
            low = t.lower()
            if not t or low in ("pause", ">", ">>", "2>&1") or low.startswith((">", "2>")):
                if low.startswith((">", "2>")):
                    break
                continue
            if low in ("--port", "--listen"):
                skip_next = True
                continue
            if low.startswith(("--port=", "--listen=")) or low == "--auto-launch":
                continue
            args_out.append(t)
        if args_out:
            break
    return args_out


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


VALID_TAG_CATS = (0, 1, 3, 4, 5)
TAG_CAT_LABELS = {
    "0": 0, "general": 0, "tag": 0,
    "1": 1, "artist": 1, "creator": 1,
    "3": 3, "copyright": 3, "series": 3, "parody": 3,
    "4": 4, "character": 4, "char": 4,
    "5": 5, "meta": 5, "quality": 5, "7": 5, "8": 5,
}
TAG_MAX_BYTES = 16 * 1024 * 1024
TAG_MAX_ENTRIES = 120000
TAG_ALLOWED_HOSTS = (
    "huggingface.co",
    "hf.co",
    "raw.githubusercontent.com",
    "gist.githubusercontent.com",
    "github.com",
    "danbooru.donmai.us",
    "cdn.donmai.us",
    "gelbooru.com",
    "e621.net",
    "safebooru.org",
    "konachan.com",
    "yande.re",
)
TAG_CDN_SUFFIXES = (
    ".hf.co",
    ".huggingface.co",
    ".githubusercontent.com",
    ".donmai.us",
    ".gelbooru.com",
    ".e621.net",
)

TAG_REMOTE_PRESETS = [
    {
        "id": "a1111_danbooru_csv",
        "label": "Danbooru Selected Tags CSV (~120k tags)",
        "url": "https://raw.githubusercontent.com/DominikDoom/a1111-sd-webui-tagcomplete/main/tags/danbooru.csv",
        "note": "Standard DominikDoom tagcomplete CSV with categories and post counts",
    },
    {
        "id": "a1111_e621_csv",
        "label": "e621 Tags CSV (a1111-tagcomplete)",
        "url": "https://raw.githubusercontent.com/DominikDoom/a1111-sd-webui-tagcomplete/main/tags/e621.csv",
        "note": "Standard e621 CSV tag list from a1111-sd-webui-tagcomplete",
    },
]


def _build_starter_pack_tags(spec):
    out = []
    for item in spec:
        t, cat, cnt = item
        out.append({"tag": t, "cat": int(cat), "count": int(cnt)})
    return out


TAG_STARTER_PACKS = [
    {
        "id": "danbooru_essentials",
        "name": "Danbooru Essentials",
        "description": "High-frequency characters, composition, lighting, outfits, backgrounds, and meta quality tags (~160 tags, zero network).",
        "tags": _build_starter_pack_tags([
            ("1girl", 0, 6268955), ("solo", 0, 5120000), ("long_hair", 0, 4180000), ("breasts", 0, 3910000),
            ("looking_at_viewer", 0, 3620000), ("blush", 0, 3190000), ("smile", 0, 3100000), ("open_mouth", 0, 2750000),
            ("short_hair", 0, 2540000), ("blue_eyes", 0, 2320000), ("blonde_hair", 0, 2190000), ("brown_hair", 0, 2150000),
            ("black_hair", 0, 2080000), ("1boy", 0, 1980000), ("red_eyes", 0, 1790000), ("simple_background", 0, 1760000),
            ("shirt", 0, 1730000), ("thighhighs", 0, 1680000), ("dress", 0, 1640000), ("white_background", 0, 1590000),
            ("skirt", 0, 1540000), ("hair_ornament", 0, 1510000), ("glove", 0, 1490000), ("hat", 0, 1420000),
            ("ribbon", 0, 1390000), ("brown_eyes", 0, 1340000), ("bow", 0, 1310000), ("school_uniform", 0, 1290000),
            ("animal_ears", 0, 1260000), ("bangs", 0, 1240000), ("upper_body", 0, 1210000), ("sitting", 0, 1180000),
            ("twintails", 0, 1140000), ("green_eyes", 0, 1110000), ("silver_hair", 0, 1080000), ("lying", 0, 1040000),
            ("standing", 0, 1020000), ("outdoors", 0, 990000), ("sky", 0, 970000), ("cloud", 0, 940000),
            ("purple_eyes", 0, 910000), ("hair_between_eyes", 0, 890000), ("closed_eyes", 0, 875000), ("sweat", 0, 860000),
            ("tail", 0, 850000), ("jacket", 0, 840000), ("collarbone", 0, 825000), ("ponytail", 0, 810000),
            ("white_hair", 0, 795000), ("choker", 0, 780000), ("flower", 0, 760000), ("red_hair", 0, 745000),
            ("blue_hair", 0, 730000), ("yellow_eyes", 0, 715000), ("pink_hair", 0, 700000), ("glasses", 0, 685000),
            ("night", 0, 670000), ("hoodie", 0, 655000), ("boots", 0, 640000), ("wings", 0, 625000),
            ("cowboy_shot", 0, 610000), ("portrait", 0, 595000), ("full_body", 0, 580000), ("backlighting", 0, 565000),
            ("depth_of_field", 0, 550000), ("cinematic_lighting", 0, 535000), ("dramatic_shadows", 0, 520000), ("moonlight", 0, 505000),
            ("rain", 0, 490000), ("water", 0, 475000), ("forest", 0, 460000), ("city", 0, 445000),
            ("window", 0, 430000), ("reflection", 0, 415000), ("sparkles", 0, 400000), ("floating_hair", 0, 390000),
            ("wind", 0, 380000), ("sunset", 0, 370000), ("lantern", 0, 360000), ("sword", 0, 350000),
            ("witch_hat", 0, 340000), ("cape", 0, 330000), ("armor", 0, 320000), ("katana", 0, 310000),
            ("scarf", 0, 300000), ("earrings", 0, 290000), ("necklace", 0, 280000), ("halo", 0, 270000),
            ("horns", 0, 260000), ("fang", 0, 250000), ("freckles", 0, 240000), ("tears", 0, 230000),
            ("sleeping", 0, 220000), ("running", 0, 210000), ("jumping", 0, 200000), ("dutch_angle", 0, 195000),
            ("from_above", 0, 190000), ("from_below", 0, 185000), ("from_behind", 0, 180000), ("close-up", 0, 175000),
            ("masterpiece", 5, 2950000), ("best_quality", 5, 2650000), ("highres", 5, 4800000), ("absurdres", 5, 2400000),
            ("amazing_quality", 5, 1100000), ("very_aesthetic", 5, 950000), ("newest", 5, 820000), ("lowres", 5, 1500000),
            ("worst_quality", 5, 1400000), ("bad_anatomy", 5, 920000), ("bad_hands", 5, 880000), ("watermark", 5, 760000),
            ("signature", 5, 680000), ("text", 5, 640000), ("blurry", 5, 590000), ("chromatic_aberration", 5, 310000),
            ("touhou", 3, 980000), ("original", 3, 1850000), ("genshin_impact", 3, 620000), ("blue_archive", 3, 540000),
            ("fate/grand_order", 3, 490000), ("honkai:_star_rail", 3, 410000), ("hololive", 3, 510000), ("pokemon", 3, 460000),
            ("hatsune_miku", 4, 385000), ("hakurei_reimu", 4, 245000), ("kirisame_marisa", 4, 215000), ("artoria_pendragon", 4, 175000),
            ("raiden_shogun", 4, 145000), ("furina_(genshin_impact)", 4, 130000), ("remilia_scarlet", 4, 128000), ("izayoi_sakuya", 4, 125000),
            ("wlop", 1, 92000), ("ilya_kuvshinov", 1, 68000), ("kantoku", 1, 62000), ("mika_pikazo", 1, 58000),
            ("ask_(askzy)", 1, 54000), ("loundraw", 1, 48000), ("cutesexyrobutts", 1, 74000), ("chihuri", 1, 42000),
        ]),
    },
    {
        "id": "pony_illustrious",
        "name": "Pony / Illustrious Quality & Composition",
        "description": "Curated Pony XL, Illustrious XL, and NoobAI quality triggers, camera angles, lighting, and negative tags (~120 tags).",
        "tags": _build_starter_pack_tags([
            ("score_9", 5, 3200000), ("score_8_up", 5, 3100000), ("score_7_up", 5, 3050000), ("score_6_up", 5, 2100000),
            ("score_5_up", 5, 1600000), ("score_4_up", 5, 1200000), ("source_anime", 5, 1900000), ("source_cartoon", 5, 520000),
            ("source_pony", 5, 480000), ("source_furry", 5, 410000), ("rating_safe", 5, 1450000), ("rating_questionable", 5, 620000),
            ("masterpiece", 5, 3400000), ("best_quality", 5, 3100000), ("amazing_quality", 5, 2400000), ("very_aesthetic", 5, 2200000),
            ("absurdres", 5, 2600000), ("highres", 5, 2900000), ("newest", 5, 1700000), ("recent", 5, 1300000),
            ("worst_quality", 5, 2800000), ("low_quality", 5, 2500000), ("lowres", 5, 2400000), ("bad_anatomy", 5, 1900000),
            ("bad_hands", 5, 1850000), ("missing_fingers", 5, 1350000), ("extra_digits", 5, 1250000), ("fewer_digits", 5, 1150000),
            ("jpeg_artifacts", 5, 980000), ("signature", 5, 940000), ("watermark", 5, 930000), ("username", 5, 860000),
            ("1girl", 0, 5800000), ("1boy", 0, 2100000), ("solo", 0, 4900000), ("2girls", 0, 1200000),
            ("dynamic_angle", 0, 680000), ("dynamic_pose", 0, 640000), ("cinematic_composition", 0, 590000), ("dramatic_lighting", 0, 720000),
            ("rim_lighting", 0, 610000), ("volumetric_lighting", 0, 540000), ("soft_lighting", 0, 520000), ("depth_of_field", 0, 780000),
            ("bokeh", 0, 490000), ("lens_flare", 0, 340000), ("motion_blur", 0, 310000), ("foreshortening", 0, 360000),
            ("looking_at_viewer", 0, 3400000), ("looking_away", 0, 640000), ("looking_back", 0, 620000), ("eye_contact", 0, 420000),
            ("painterly", 0, 450000), ("anime_coloring", 0, 510000), ("cel_shading", 0, 440000), ("impasto", 0, 260000),
            ("lineart", 0, 480000), ("sketch", 0, 410000), ("monochrome", 0, 530000), ("greyscale", 0, 490000),
            ("vibrant_colors", 0, 430000), ("warm_lighting", 0, 390000), ("cool_lighting", 0, 370000), ("neon_lights", 0, 340000),
            ("cyberpunk", 0, 320000), ("fantasy", 0, 470000), ("sci-fi", 0, 310000), ("steampunk", 0, 210000),
            ("cherry_blossoms", 0, 390000), ("snow", 0, 350000), ("starry_sky", 0, 410000), ("golden_hour", 0, 380000),
        ]),
    },
    {
        "id": "e621_essentials",
        "name": "e621 Essentials",
        "description": "Popular e621 species, shading, environment, and style tags for furry/anthro models (~100 tags).",
        "tags": _build_starter_pack_tags([
            ("anthro", 0, 2650000), ("solo", 0, 2100000), ("female", 0, 1950000), ("male", 0, 1850000),
            ("fur", 0, 1740000), ("clothed", 0, 1420000), ("clothing", 0, 1380000), ("hair", 0, 1310000),
            ("looking_at_viewer", 0, 1290000), ("smile", 0, 1210000), ("mammal", 0, 2400000), ("canid", 0, 980000),
            ("canine", 0, 960000), ("felid", 0, 740000), ("feline", 0, 720000), ("fox", 0, 690000),
            ("wolf", 0, 650000), ("dragon", 0, 580000), ("scalie", 0, 540000), ("avian", 0, 320000),
            ("feral", 0, 510000), ("tuft", 0, 490000), ("snout", 0, 470000), ("tail", 0, 1620000),
            ("paws", 0, 620000), ("claws", 0, 590000), ("wings", 0, 480000), ("horns", 0, 460000),
            ("fangs", 0, 440000), ("big_tail", 0, 390000), ("fluffy", 0, 380000), ("fluffy_tail", 0, 370000),
            ("digital_media_(artwork)", 5, 1950000), ("hi_res", 5, 1820000), ("absurd_res", 5, 1120000), ("detailed_background", 0, 610000),
            ("simple_background", 0, 890000), ("outside", 0, 670000), ("inside", 0, 580000), ("night", 0, 420000),
            ("forest", 0, 360000), ("portrait", 0, 440000), ("half-length_portrait", 0, 350000), ("full-length_portrait", 0, 340000),
            ("shaded", 0, 720000), ("soft_shading", 0, 410000), ("cel_shading", 0, 390000), ("eyeshine", 0, 280000),
            ("ears_back", 0, 270000), ("inner_ear_fluff", 0, 330000), ("whiskers", 0, 310000), ("countershading", 0, 450000),
            ("two_tone_fur", 0, 360000), ("markings", 0, 420000), ("stripes", 0, 340000), ("spots", 0, 310000),
            ("pokemon_(species)", 3, 680000), ("digimon_(species)", 3, 190000), ("zootopia", 3, 145000), ("beastars", 3, 125000),
            ("nick_wilde", 4, 98000), ("judy_hopps", 4, 94000), ("krystal", 4, 86000), ("lucario", 4, 142000),
        ]),
    },
    {
        "id": "flux_photography",
        "name": "Photography, Realism & Flux Lighting",
        "description": "Camera optics, film stocks, studio lighting, materials, skin/fabric detail, and realism terms for Flux, SDXL, and Qwen (~80 tags).",
        "tags": _build_starter_pack_tags([
            ("photorealistic", 5, 2200000), ("raw_photo", 5, 1950000), ("editorial_photography", 5, 1450000), ("film_photography", 5, 1320000),
            ("35mm_film", 0, 1480000), ("medium_format", 0, 920000), ("kodak_portra_400", 0, 840000), ("fujifilm_pro_400h", 0, 620000),
            ("cinestill_800t", 0, 710000), ("ilford_hp5", 0, 410000), ("85mm_f/1.4", 0, 1180000), ("50mm_f/1.2", 0, 1120000),
            ("24mm_wide_angle", 0, 780000), ("anamorphic_lens", 0, 690000), ("shallow_depth_of_field", 0, 1650000), ("creamy_bokeh", 0, 940000),
            ("film_grain", 0, 1380000), ("natural_skin_texture", 0, 1250000), ("skin_pores", 0, 890000), ("subsurface_scattering", 0, 760000),
            ("chiaroscuro", 0, 820000), ("rembrandt_lighting", 0, 790000), ("split_lighting", 0, 560000), ("butterfly_lighting", 0, 480000),
            ("softbox_lighting", 0, 720000), ("ring_light", 0, 440000), ("golden_hour", 0, 1520000), ("blue_hour", 0, 980000),
            ("overcast_daylight", 0, 830000), ("window_light", 0, 910000), ("practical_lighting", 0, 640000), ("volumetric_haze", 0, 860000),
            ("neon_reflections", 0, 770000), ("wet_asphalt", 0, 690000), ("rainy_street", 0, 740000), ("candid_portrait", 0, 1190000),
            ("environmental_portrait", 0, 850000), ("fashion_editorial", 0, 1080000), ("architectural_photography", 0, 760000), ("street_photography", 0, 1140000),
            ("macro_photography", 0, 880000), ("long_exposure", 0, 670000), ("motion_blur", 0, 790000), ("tilt_shift", 0, 420000),
            ("color_grading", 0, 950000), ("teal_and_orange", 0, 530000), ("muted_tones", 0, 680000), ("high_contrast", 0, 970000),
            ("matte_finish", 0, 490000), ("brushed_metal", 0, 580000), ("linen_texture", 0, 430000), ("weathered_concrete", 0, 470000),
            ("condensation_droplets", 0, 460000), ("caustics", 0, 510000), ("dust_motes", 0, 620000), ("lens_flare", 0, 730000),
            ("catchlight", 0, 810000), ("flyaway_hairs", 0, 640000), ("faint_freckles", 0, 590000), ("specular_highlights", 0, 660000),
        ]),
    },
    {
        "id": "anime_styles_effects",
        "name": "Anime Styles, Effects & Framing",
        "description": "Traditional & digital art mediums, expressive camera angles, atmospheric effects, and stylized rendering tags (~70 tags).",
        "tags": _build_starter_pack_tags([
            ("watercolor_(medium)", 0, 890000), ("oil_painting_(medium)", 0, 760000), ("ink_(medium)", 0, 640000), ("gouache_(medium)", 0, 410000),
            ("colored_pencil_(medium)", 0, 380000), ("pastel_(medium)", 0, 340000), ("cel_shading", 0, 920000), ("painterly", 0, 980000),
            ("thick_outline", 0, 520000), ("lineless", 0, 460000), ("sketch", 0, 1120000), ("pixel_art", 0, 740000),
            ("ukiyo-e", 0, 360000), ("stained_glass", 0, 440000), ("retro_artstyle", 0, 680000), ("1990s_(style)", 0, 610000),
            ("1980s_(style)", 0, 430000), ("anime_screencap", 0, 870000), ("key_visual", 0, 590000), ("official_art", 5, 1480000),
            ("fisheye", 0, 620000), ("vanishing_point", 0, 540000), ("extreme_perspective", 0, 490000), ("dutch_angle", 0, 690000),
            ("low-angle_view", 0, 810000), ("high-angle_view", 0, 770000), ("bird's-eye_view", 0, 530000), ("worm's-eye_view", 0, 450000),
            ("over-the-shoulder_shot", 0, 510000), ("wide_shot", 0, 720000), ("panoramic", 0, 390000), ("split_screen", 0, 420000),
            ("motion_lines", 0, 680000), ("speed_lines", 0, 590000), ("impact_frame", 0, 350000), ("chromatic_aberration", 0, 740000),
            ("bloom", 0, 660000), ("light_particles", 0, 840000), ("floating_petals", 0, 790000), ("sakura_petals", 0, 710000),
            ("falling_leaves", 0, 560000), ("snowflakes", 0, 670000), ("embers", 0, 640000), ("bioluminescence", 0, 580000),
            ("magic_circle", 0, 610000), ("aurora", 0, 470000), ("crescent_moon", 0, 630000), ("torii", 0, 520000),
            ("floating_island", 0, 410000), ("ruins", 0, 550000), ("library", 0, 480000), ("cathedral", 0, 440000),
            ("train_interior", 0, 460000), ("classroom_window", 0, 530000), ("starry_night", 0, 650000), ("sunbeam", 0, 720000),
        ]),
    },
]


def _normalize_tag_cat(raw_cat):
    if raw_cat is None or raw_cat == "":
        return 0
    s = str(raw_cat).strip().lower()
    if s in TAG_CAT_LABELS:
        return TAG_CAT_LABELS[s]
    try:
        n = int(float(s))
        if n in VALID_TAG_CATS:
            return n
        if n in (7, 8):
            return 5
    except (TypeError, ValueError):
        pass
    return 0


def _normalize_tag_name(raw_tag):
    t = str(raw_tag or "").strip().lower().replace(" ", "_")
    t = re.sub(r"_{2,}", "_", t).strip(",")
    if not t or len(t) > 100 or re.search(r"[\r\n\x00]", t):
        return ""
    return t


def _find_danbooru_tag_file(install_dir=""):
    candidates = []
    if install_dir:
        parent = os.path.dirname(os.path.normpath(install_dir))
        for base in (parent, install_dir):
            if not base or not os.path.isdir(base):
                continue
            for fn in ("danbooru_tags.csv", "danbooru_tags.txt", "danbooru.csv", "tags.csv", "tags.txt"):
                candidates.append(os.path.join(base, fn))
            try:
                for fn in os.listdir(base):
                    low = fn.lower()
                    if "danbooru" in low and low.endswith((".csv", ".txt")):
                        candidates.append(os.path.join(base, fn))
            except OSError:
                pass
    candidates.extend([
        TAGS_FALLBACK_FILE,
        os.path.join(A.base, "presets", "tags", "danbooru_tags.txt"),
        os.path.join(A.base, "danbooru_tags.csv"),
        os.path.join(A.base, "danbooru_tags.txt"),
    ])
    for cand in candidates:
        if cand and os.path.isfile(cand):
            return cand
    return ""


def _parse_tag_lines_iter(lines):
    """Parse A1111 CSV (tag,cat,count[,aliases]), 2-col CSV, TSV, 'tag count', or plain tag lines."""
    entries = {}
    reader = csv.reader(lines)
    for row_idx, row in enumerate(reader):
        if len(entries) >= TAG_MAX_ENTRIES:
            break
        if not row:
            continue
        first = str(row[0] or "").strip()
        if not first or first.startswith("#"):
            continue
        # Detect CSV header row
        if row_idx == 0 and first.lower() in ("tag", "name", "tag_name") and (len(row) == 1 or not str(row[1]).strip().isdigit()):
            continue
        cat = 0
        count = 0
        tag_raw = first
        if len(row) >= 3:
            c2 = str(row[1]).strip()
            c3 = str(row[2]).strip()
            if c3.isdigit():
                cat = _normalize_tag_cat(c2)
                count = int(c3)
            elif c2.isdigit():
                count = int(c2)
                cat = _normalize_tag_cat(c3)
        elif len(row) == 2:
            c2 = str(row[1]).strip()
            if c2.isdigit():
                count = int(c2)
            else:
                cat = _normalize_tag_cat(c2)
        elif "\t" in first:
            parts = first.split("\t")
            tag_raw = parts[0].strip()
            if len(parts) >= 3 and parts[2].strip().isdigit():
                cat = _normalize_tag_cat(parts[1])
                count = int(parts[2].strip())
            elif len(parts) >= 2 and parts[1].strip().isdigit():
                count = int(parts[1].strip())
        else:
            m = re.match(r"^(\S+)\s+(\d+)$", first)
            if m:
                tag_raw, count = m[1], int(m[2])
        tag = _normalize_tag_name(tag_raw)
        if not tag:
            continue
        prev = entries.get(tag)
        if prev is None or count > prev[2] or (count == prev[2] and prev[3] == 0 and cat != 0):
            entries[tag] = (tag, tag.replace("_", " "), max(0, count), cat)
    tags = list(entries.values())
    tags.sort(key=lambda x: (-x[2], x[0]))
    return tags


def _build_prefix2(tags):
    prefix2 = {}
    for entry in tags:
        t = entry[0]
        t_sp = entry[1]
        if len(t) >= 2:
            k1 = t[:2]
            prefix2.setdefault(k1, []).append(entry)
            k2 = t_sp[:2]
            if k2 != k1:
                prefix2.setdefault(k2, []).append(entry)
    return prefix2


def _slugify_dataset_id(raw_name, used_ids=None):
    used = {str(x or "").lower() for x in (used_ids or [])}
    base = re.sub(r"[^a-z0-9]+", "_", str(raw_name or "").strip().lower()).strip("_")[:36]
    if not base or not re.match(r"^[a-z0-9]", base):
        base = "dataset"
    if base not in used:
        return base
    for n in range(2, 1000):
        cand = f"{base[:30]}_{n}"
        if cand not in used:
            return cand
    return f"dataset_{int(time.time())}"


def _title_from_tag_filename(file_path):
    stem = os.path.splitext(os.path.basename(file_path))[0]
    if stem.lower() == "danbooru_tags":
        return "Danbooru Tags"
    return re.sub(r"[_-]+", " ", stem).strip().title() or stem


def _safe_dataset_path_in_dir(ds_id):
    clean_id = str(ds_id or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,48}", clean_id):
        raise ValueError("Invalid dataset identifier")
    dir_resolved = os.path.realpath(TAGS_DIR)
    fname = "danbooru_tags.csv" if clean_id == "danbooru_tags" else f"{clean_id}.csv"
    target = os.path.realpath(os.path.join(dir_resolved, fname))
    if not target.startswith(dir_resolved + os.sep):
        raise ValueError("Dataset path outside presets/tags directory")
    return target


def _read_tag_file_cached(tag_path):
    if not tag_path or not os.path.isfile(tag_path):
        return 0.0, []
    try:
        st = os.stat(tag_path)
    except OSError:
        return 0.0, []
    with comfy_lock:
        rec = comfy_state["tag_file_cache"].get(tag_path)
        if rec and rec[0] == st.st_mtime:
            return rec[0], rec[1]
    try:
        with open(tag_path, "r", encoding="utf-8", errors="replace") as f:
            raw_text = f.read(TAG_MAX_BYTES)
    except OSError:
        return 0.0, []
    tags = _parse_tag_lines_iter(io.StringIO(raw_text))
    with comfy_lock:
        fcache = comfy_state["tag_file_cache"]
        if len(fcache) > 64:
            fcache.clear()
        fcache[tag_path] = (st.st_mtime, tags)
    return st.st_mtime, tags


def _load_tag_index(tag_path):
    """Parse single local tag CSV/TXT safely with bounded memory and 2-char prefix index."""
    mtime, tags = _read_tag_file_cached(tag_path)
    prefix2 = _build_prefix2(tags)
    return tags, prefix2


def _save_dataset_registry(entries):
    try:
        os.makedirs(TAGS_DIR, exist_ok=True)
        clean = [
            {
                "id": d["id"],
                "name": d["name"],
                "file": d["file"],
                "enabled": bool(d.get("enabled", True)),
                "source": d.get("source") or "local",
                "count": int(d.get("count") or 0),
            }
            for d in entries[:TAG_MAX_DATASETS]
        ]
        tmp = TAGS_MANIFEST_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"datasets": clean}, f, indent=2)
        os.replace(tmp, TAGS_MANIFEST_FILE)
    except OSError:
        pass


def _load_dataset_registry():
    entries = []
    seen_files = set()
    seen_ids = set()
    manifest_loaded = False
    try:
        if os.path.isfile(TAGS_MANIFEST_FILE):
            with open(TAGS_MANIFEST_FILE, "r", encoding="utf-8", errors="replace") as f:
                raw = json.load(f) or {}
            if isinstance(raw.get("datasets"), list):
                manifest_loaded = True
                for row in raw["datasets"]:
                    if not isinstance(row, dict):
                        continue
                    fp = str(row.get("file") or "").strip()
                    ds_id = str(row.get("id") or "").strip().lower()
                    if not fp or not os.path.isfile(fp) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,48}", ds_id) or ds_id in seen_ids:
                        continue
                    norm_fp = os.path.normcase(os.path.realpath(fp))
                    seen_ids.add(ds_id)
                    seen_files.add(norm_fp)
                    _mt, parsed = _read_tag_file_cached(fp)
                    entries.append({
                        "id": ds_id,
                        "name": str(row.get("name") or _title_from_tag_filename(fp)).strip()[:60],
                        "file": fp,
                        "enabled": bool(row.get("enabled", True)),
                        "source": str(row.get("source") or "local"),
                        "count": len(parsed) or int(row.get("count") or 0),
                        "removable": True,
                    })
    except Exception:
        pass

    # Register configured/discovered primary tag file if not already listed
    cfg = _load_config()
    cfg_tag = str(cfg.get("tagDatasetFile") or "").strip()
    primary_cands = [cfg_tag] if cfg_tag else []
    cfg_dir = str(cfg.get("comfyInstallDir") or A.comfy_dir or "").strip()
    if cfg_dir and os.path.isdir(cfg_dir):
        tf = _find_danbooru_tag_file(cfg_dir)
        if tf:
            primary_cands.append(tf)
    for cand in primary_cands:
        if cand and os.path.isfile(cand):
            norm_fp = os.path.normcase(os.path.realpath(cand))
            if norm_fp not in seen_files and len(entries) < TAG_MAX_DATASETS:
                ds_id = "danbooru_tags" if "danbooru_tags" not in seen_ids else _slugify_dataset_id(os.path.splitext(os.path.basename(cand))[0], seen_ids)
                _mt, parsed = _read_tag_file_cached(cand)
                seen_ids.add(ds_id)
                seen_files.add(norm_fp)
                entries.append({
                    "id": ds_id,
                    "name": _title_from_tag_filename(cand),
                    "file": cand,
                    "enabled": True,
                    "source": "local",
                    "count": len(parsed),
                    "removable": True,
                })

    # Auto-discover any extra .csv/.txt/.tsv datasets placed in presets/tags/
    if os.path.isdir(TAGS_DIR):
        dir_resolved = os.path.realpath(TAGS_DIR)
        try:
            dir_files = sorted(
                [fn for fn in os.listdir(TAGS_DIR) if fn.lower().endswith((".csv", ".txt", ".tsv"))],
                key=lambda fn: (0 if fn.lower() == "danbooru_tags.csv" else 1, fn.lower()),
            )
        except OSError:
            dir_files = []
        for fn in dir_files:
            if len(entries) >= TAG_MAX_DATASETS:
                break
            full = os.path.realpath(os.path.join(dir_resolved, fn))
            if not full.startswith(dir_resolved + os.sep) or not os.path.isfile(full):
                continue
            norm_fp = os.path.normcase(full)
            if norm_fp in seen_files:
                continue
            ds_id = "danbooru_tags" if (fn.lower() == "danbooru_tags.csv" and "danbooru_tags" not in seen_ids) else _slugify_dataset_id(os.path.splitext(fn)[0], seen_ids)
            _mt, parsed = _read_tag_file_cached(full)
            seen_ids.add(ds_id)
            seen_files.add(norm_fp)
            entries.append({
                "id": ds_id,
                "name": _title_from_tag_filename(full),
                "file": full,
                "enabled": True,
                "source": "local",
                "count": len(parsed),
                "removable": True,
            })

    if entries and not manifest_loaded:
        _save_dataset_registry(entries)
    return entries


def _load_combined_tag_index(force_rebuild=False):
    datasets = _load_dataset_registry()
    active = [d for d in datasets if d.get("enabled")]
    sig_parts = []
    loaded_parts = []
    for ds in active:
        mt, parsed = _read_tag_file_cached(ds["file"])
        ds["count"] = len(parsed)
        sig_parts.append(f"{ds['id']}:{ds['file']}:{mt}:{len(parsed)}")
        loaded_parts.append((ds, parsed))
    sig = "|".join(sig_parts)

    with comfy_lock:
        if not force_rebuild and sig == comfy_state.get("tag_cache_sig") and (comfy_state.get("tag_cache") or not active):
            return comfy_state["tag_cache"], comfy_state["tag_prefix2"], datasets

    merged = {}
    for ds, parsed in loaded_parts:
        ds_id = ds["id"]
        ds_name = ds["name"]
        for t, t_sp, c, k in parsed:
            prev = merged.get(t)
            if prev is None:
                merged[t] = (t, t_sp, c, k, ds_id, ds_name)
            else:
                take_new = c > prev[2]
                best_k = k if (k != 0 and (prev[3] == 0 or take_new)) else prev[3]
                merged[t] = (
                    t,
                    t_sp,
                    max(prev[2], c),
                    best_k,
                    ds_id if take_new else prev[4],
                    ds_name if take_new else prev[5],
                )

    combined = sorted(merged.values(), key=lambda x: (-x[2], x[0]))[:TAG_MAX_ENTRIES]
    prefix2 = _build_prefix2(combined)
    primary_file = active[0]["file"] if active else ""
    with comfy_lock:
        comfy_state["tag_cache_sig"] = sig
        comfy_state["tag_cache_path"] = primary_file
        comfy_state["tag_cache"] = combined
        comfy_state["tag_prefix2"] = prefix2
        comfy_state["tag_query_cache"] = {}
        comfy_state["tag_warming"] = False
    return combined, prefix2, datasets


def _ensure_tag_cache_warm(tag_path):
    """Pre-parse and index active tag datasets in the background so first keypress is instant."""
    with comfy_lock:
        if comfy_state.get("tag_warming"):
            return
        if comfy_state.get("tag_cache") and comfy_state.get("tag_cache_sig"):
            return
        comfy_state["tag_warming"] = True

    def _warm():
        try:
            _load_combined_tag_index()
        finally:
            with comfy_lock:
                comfy_state["tag_warming"] = False

    threading.Thread(target=_warm, daemon=True).start()


def _resolve_tag_file_fast():
    """Return primary active tag dataset file path without blocking on slow disk scans."""
    datasets = _load_dataset_registry()
    active = [d for d in datasets if d.get("enabled")]
    if active:
        return active[0]["file"]
    if datasets:
        return datasets[0]["file"]
    return discover_comfyui(force=False).get("tagFile") or ""


def search_danbooru_tags(query, limit=20, cat=None):
    tags, prefix2, datasets = _load_combined_tag_index()
    active = [d for d in datasets if d.get("enabled")]
    tag_file = active[0]["file"] if active else ""
    if not tags:
        return {"tagFile": "", "activeDatasets": len(active), "total": 0, "items": []}
    q = str(query or "").strip().lower().replace(" ", "_")
    lim = max(1, min(40, int(limit or 20)))
    cat_filter = None
    if cat is not None and str(cat).strip() != "":
        cat_filter = _normalize_tag_cat(cat)

    def _ok_cat(c_val):
        return cat_filter is None or c_val == cat_filter

    def _item(entry):
        return {"tag": entry[0], "count": entry[2], "cat": entry[3], "dataset": entry[5]}

    if not q:
        out = []
        for entry in tags:
            if _ok_cat(entry[3]):
                out.append(_item(entry))
                if len(out) >= lim:
                    break
        return {"tagFile": tag_file, "activeDatasets": len(active), "total": len(tags), "items": out}

    cache_key = (q, lim, cat_filter)
    with comfy_lock:
        cached_res = comfy_state["tag_query_cache"].get(cache_key)
    if cached_res is not None:
        return {"tagFile": tag_file, "activeDatasets": len(active), "total": len(tags), "items": cached_res}

    q_space = q.replace("_", " ")
    prefix = []
    prefix_seen = set()

    if len(q) >= 2 and prefix2:
        buckets = [prefix2.get(q[:2], ())]
        if q_space[:2] != q[:2]:
            buckets.append(prefix2.get(q_space[:2], ()))
        for bucket in buckets:
            for entry in bucket:
                t, t_sp, _c, k = entry[0], entry[1], entry[2], entry[3]
                if t in prefix_seen or not _ok_cat(k):
                    continue
                if t.startswith(q) or t_sp.startswith(q_space):
                    prefix.append(_item(entry))
                    prefix_seen.add(t)
                    if len(prefix) >= lim:
                        break
            if len(prefix) >= lim:
                break
    else:
        for entry in tags:
            t, t_sp, _c, k = entry[0], entry[1], entry[2], entry[3]
            if not _ok_cat(k):
                continue
            if t.startswith(q) or t_sp.startswith(q_space):
                prefix.append(_item(entry))
                prefix_seen.add(t)
                if len(prefix) >= lim:
                    break

    if len(prefix) < lim:
        need = lim - len(prefix)
        substr = []
        for entry in tags:
            t, t_sp, _c, k = entry[0], entry[1], entry[2], entry[3]
            if not _ok_cat(k):
                continue
            if q in t or q_space in t_sp:
                if t in prefix_seen:
                    continue
                substr.append(_item(entry))
                if len(substr) >= need:
                    break
        items = prefix + substr
    else:
        items = prefix

    with comfy_lock:
        qcache = comfy_state["tag_query_cache"]
        if len(qcache) >= 512:
            qcache.clear()
        qcache[cache_key] = items
    return {"tagFile": tag_file, "activeDatasets": len(active), "total": len(tags), "items": items}


def _clean_booru_dtext(body, max_len=280):
    """Strip Danbooru / e621 / Moebooru DText wiki markup into a concise plain-English summary."""
    raw = str(body or "").replace("\r\n", "\n").strip()
    if not raw:
        return ""
    lines = []
    for ln in raw.split("\n"):
        s = ln.strip()
        if not s:
            if lines:
                break
            continue
        if re.match(r"^(?:h[1-6]\.|!\[)", s, re.I):
            low_h = s.lower()
            if lines and ("see also" in low_h or "external link" in low_h or "related" in low_h):
                break
            continue
        low = s.lower()
        if low.startswith(("see also", "external link")):
            break
        lines.append(s)
        if sum(len(x) for x in lines) >= max_len + 120:
            break
    text = " ".join(lines) if lines else raw
    text = re.sub(r"\[\[tag_group:[^\]]+\]\]", "", text, flags=re.I)
    text = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", text)
    text = re.sub(r"\[\[([^\]]+)\]\]", r"\1", text)
    text = re.sub(r'"([^"]+)"\s*:\s*\[[^\]]+\]', r"\1", text)
    text = re.sub(r'"([^"]+)"\s*:\s*/wiki_pages/[^\s]+', r"\1", text)
    text = re.sub(r"\[(?:b|i|u|s|tn|nodtext|spoiler|quote)\b[^\]]*\]", "", text, flags=re.I)
    text = re.sub(r"\[/(?:b|i|u|s|tn|nodtext|spoiler|quote|expand)\]", "", text, flags=re.I)
    text = re.sub(r"\[expand[^\]]*\]", "", text, flags=re.I)
    text = html_mod.unescape(text)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > max_len:
        cut = text[:max_len]
        dot = max(cut.rfind(". "), cut.rfind("! "), cut.rfind("? "))
        if dot >= 80:
            text = cut[:dot + 1]
        else:
            sp = cut.rfind(" ")
            text = (cut[:sp] if sp >= 60 else cut).rstrip(" ,;:-") + "…"
    return text


def _tag_http_json(url, timeout=2.2):
    req = Request(url, headers={"User-Agent": "SL-Multitasker/1.0 (tag-explain)", "Accept": "application/json"})
    with urlopen(req, timeout=timeout) as resp:
        raw = resp.read(262144).decode("utf-8", errors="replace")
        return json.loads(raw or "null")


def _lookup_danbooru_tag(norm, timeout=2.2):
    out = {"source": "Danbooru", "found": False, "cat": None, "count": 0, "summary": "", "wikiUrl": ""}
    enc = quote(norm, safe="_()")
    try:
        wdata = _tag_http_json(f"https://danbooru.donmai.us/wiki_pages.json?search[title]={enc}", timeout=timeout)
        if isinstance(wdata, list) and wdata:
            page = wdata[0] if isinstance(wdata[0], dict) else {}
            if not page.get("is_deleted"):
                body = _clean_booru_dtext(page.get("body") or "")
                if body:
                    out["summary"] = body
                    out["found"] = True
                    out["wikiUrl"] = f"https://danbooru.donmai.us/wiki_pages/{enc}"
    except Exception:
        pass
    try:
        tdata = _tag_http_json(f"https://danbooru.donmai.us/tags.json?search[name]={enc}", timeout=timeout)
        if isinstance(tdata, list):
            for it in tdata:
                if isinstance(it, dict) and str(it.get("name") or "").lower() == norm:
                    out["found"] = True
                    out["cat"] = _normalize_tag_cat(it.get("category"))
                    out["count"] = max(0, int(it.get("post_count") or 0))
                    break
    except Exception:
        pass
    return out


def _lookup_gelbooru_tag(norm, timeout=2.2):
    out = {"source": "Gelbooru", "found": False, "cat": None, "count": 0, "summary": "", "wikiUrl": ""}
    try:
        qs = urlencode({"page": "dapi", "s": "tag", "q": "index", "json": "1", "name": norm})
        gdata = _tag_http_json(f"https://gelbooru.com/index.php?{qs}", timeout=timeout)
        rows = gdata.get("tag") if isinstance(gdata, dict) else (gdata if isinstance(gdata, list) else [])
        if isinstance(rows, list):
            for it in rows:
                if not isinstance(it, dict):
                    continue
                if str(it.get("name") or "").lower() == norm:
                    out["found"] = True
                    out["cat"] = _normalize_tag_cat(it.get("type"))
                    out["count"] = max(0, int(it.get("count") or 0))
                    out["wikiUrl"] = f"https://gelbooru.com/index.php?page=post&s=list&tags={quote(norm)}"
                    break
    except Exception:
        pass
    return out


def _lookup_e621_tag(norm, timeout=2.2):
    out = {"source": "e621", "found": False, "cat": None, "count": 0, "summary": "", "wikiUrl": ""}
    enc = quote(norm, safe="_()")
    try:
        wdata = _tag_http_json(f"https://e621.net/wiki_pages.json?search[title]={enc}", timeout=timeout)
        if isinstance(wdata, list) and wdata:
            page = wdata[0] if isinstance(wdata[0], dict) else {}
            if not page.get("is_deleted"):
                body = _clean_booru_dtext(page.get("body") or "")
                if body:
                    out["summary"] = body
                    out["found"] = True
                    out["wikiUrl"] = f"https://e621.net/wiki_pages/{enc}"
    except Exception:
        pass
    try:
        tdata = _tag_http_json(f"https://e621.net/tags.json?search[name]={enc}", timeout=timeout)
        if isinstance(tdata, list):
            for it in tdata:
                if isinstance(it, dict) and str(it.get("name") or "").lower() == norm:
                    out["found"] = True
                    raw_c = int(it.get("category") or 0)
                    out["cat"] = 0 if raw_c == 5 else (5 if raw_c in (6, 7, 8) else _normalize_tag_cat(raw_c))
                    out["count"] = max(0, int(it.get("post_count") or 0))
                    break
    except Exception:
        pass
    return out


def _lookup_other_booru_tag(norm, timeout=2.2):
    """Fallback checks across Konachan, Safebooru, and Civitai tags."""
    out = {"source": "", "found": False, "cat": None, "count": 0, "summary": "", "wikiUrl": "", "civitaiFound": False, "civitaiName": ""}
    try:
        qs = urlencode({"query": norm})
        kwiki = _tag_http_json(f"https://konachan.com/wiki.json?{qs}", timeout=timeout)
        if isinstance(kwiki, list):
            for pg in kwiki:
                if isinstance(pg, dict) and str(pg.get("title") or "").lower() == norm:
                    body = _clean_booru_dtext(pg.get("body") or "")
                    if body:
                        out["source"] = "Konachan"
                        out["summary"] = body
                        out["found"] = True
                        out["wikiUrl"] = f"https://konachan.com/wiki/show?title={quote(norm)}"
                        break
    except Exception:
        pass
    if not out["found"]:
        try:
            qs = urlencode({"page": "dapi", "s": "tag", "q": "index", "json": "1", "name": norm})
            sdata = _tag_http_json(f"https://safebooru.org/index.php?{qs}", timeout=timeout)
            rows = sdata if isinstance(sdata, list) else (sdata.get("tag") if isinstance(sdata, dict) else [])
            if isinstance(rows, list):
                for it in rows:
                    if isinstance(it, dict) and str(it.get("name") or "").lower() == norm:
                        out["source"] = out["source"] or "Safebooru"
                        out["found"] = True
                        out["cat"] = _normalize_tag_cat(it.get("type"))
                        out["count"] = max(0, int(it.get("count") or 0))
                        break
        except Exception:
            pass
    try:
        q_space = norm.replace("_", " ")
        data, _domain = _civitai_fetch(f"/api/v1/tags?{urlencode({'limit': 8, 'query': q_space})}", timeout=timeout)
        items = data.get("items") if isinstance(data, dict) else None
        if isinstance(items, list):
            for it in items:
                if not isinstance(it, dict):
                    continue
                cand = str(it.get("name") or "").strip()
                if cand and (_normalize_tag_name(cand) == norm or cand.lower() == q_space):
                    out["civitaiFound"] = True
                    out["civitaiName"] = cand
                    if not out["found"]:
                        out["source"] = "Civitai"
                        out["found"] = True
                    break
    except Exception:
        pass
    return out


def explain_prompt_tag(raw_tag, allow_remote=True):
    """Look up a tag across Danbooru, Gelbooru, e621, Konachan/Safebooru, Civitai, and active local datasets."""
    raw = str(raw_tag or "").strip()
    cleaned = re.sub(r"^[\(\[\{]+", "", raw)
    cleaned = re.sub(r":[-+]?\d+(?:\.\d+)?[\)\]\}]*$", "", cleaned)
    cleaned = re.sub(r"[\)\]\}]+$", "", cleaned)
    cleaned = cleaned.replace("\\(", "(").replace("\\)", ")").strip()
    norm = _normalize_tag_name(cleaned)
    if not norm:
        return {"ok": False, "tag": "", "found": False}

    # 1. Active local datasets (instant in-memory)
    entry_hit = None
    try:
        tags, prefix2, _ = _load_combined_tag_index()
        if prefix2 and len(norm) >= 2:
            for item in prefix2.get(norm[:2], ()):
                if item[0] == norm:
                    entry_hit = item
                    break
        if entry_hit is None and tags:
            for item in tags:
                if item[0] == norm:
                    entry_hit = item
                    break
    except Exception:
        entry_hit = None

    cat = int(entry_hit[3]) if entry_hit else None
    count = int(entry_hit[2]) if entry_hit else 0
    dataset = str(entry_hit[5]) if entry_hit else ""

    skip_remote = (
        not allow_remote
        or norm.startswith(("<lora:", "<lyco:", "embedding:", "ti:"))
        or norm in ("break",)
        or len(norm) < 2
    )
    remote = None
    if not skip_remote:
        with comfy_lock:
            wcache = comfy_state.setdefault("tag_explain_cache", {})
            remote = wcache.get(norm)
        if remote is None:
            # Query Danbooru, Gelbooru, and e621 concurrently first
            with ThreadPoolExecutor(max_workers=3) as pool:
                f_dan = pool.submit(_lookup_danbooru_tag, norm, 2.2)
                f_gel = pool.submit(_lookup_gelbooru_tag, norm, 2.2)
                f_e6 = pool.submit(_lookup_e621_tag, norm, 2.2)
                r_dan, r_gel, r_e6 = f_dan.result(), f_gel.result(), f_e6.result()

            r_other = {}
            if not (r_dan.get("summary") or r_e6.get("summary")):
                r_other = _lookup_other_booru_tag(norm, 2.2)

            sources_found = []
            for r in (r_dan, r_gel, r_e6):
                if r.get("found"):
                    sources_found.append(r["source"])
            if r_other.get("source") and r_other.get("found") and r_other["source"] not in sources_found:
                sources_found.append(r_other["source"])
            if r_other.get("civitaiFound") and "Civitai" not in sources_found:
                sources_found.append("Civitai")

            # Choose best wiki summary by authoritative order: Danbooru > e621 > Konachan
            summary = ""
            summary_src = ""
            wiki_url = ""
            for cand in (r_dan, r_e6, r_other):
                if cand.get("summary"):
                    summary = cand["summary"]
                    summary_src = cand["source"]
                    wiki_url = cand.get("wikiUrl") or ""
                    break

            best_meta = next((r for r in (r_dan, r_gel, r_e6, r_other) if r.get("found")), {})
            if not wiki_url:
                wiki_url = best_meta.get("wikiUrl") or ""

            remote = {
                "summary": summary,
                "source": summary_src or (sources_found[0] if sources_found else ""),
                "sourcesFound": sources_found,
                "wikiUrl": wiki_url,
                "wikiFound": bool(summary),
                "cat": best_meta.get("cat"),
                "count": int(best_meta.get("count") or 0),
                "civitaiFound": bool(r_other.get("civitaiFound")),
                "civitaiName": str(r_other.get("civitaiName") or ""),
            }
            with comfy_lock:
                wcache = comfy_state.setdefault("tag_explain_cache", {})
                if len(wcache) >= 600:
                    wcache.clear()
                wcache[norm] = remote

    if remote:
        if cat is None and remote.get("cat") is not None:
            cat = int(remote["cat"])
        if count <= 0 and remote.get("count"):
            count = int(remote["count"])

    sources_found = list((remote or {}).get("sourcesFound") or [])
    if entry_hit and not sources_found:
        sources_found.append("Local Dataset")
    primary_source = str((remote or {}).get("source") or (sources_found[0] if sources_found else ("Local Dataset" if entry_hit else "")))
    summary = str((remote or {}).get("summary") or "")
    civitai_found = bool((remote or {}).get("civitaiFound"))
    civitai_name = str((remote or {}).get("civitaiName") or "")

    return {
        "ok": True,
        "tag": norm,
        "display": civitai_name or norm.replace("_", " "),
        "found": bool(entry_hit or summary or sources_found),
        "cat": 0 if cat is None else cat,
        "knownCat": cat is not None,
        "count": count,
        "dataset": dataset,
        "summary": summary,
        "wikiFound": bool(summary),
        "wikiUrl": str((remote or {}).get("wikiUrl") or ""),
        "source": primary_source,
        "sourcesFound": sources_found,
        "civitaiFound": civitai_found,
        "civitaiName": civitai_name,
    }


def explain_danbooru_tag(raw_tag, allow_wiki=True):
    return explain_prompt_tag(raw_tag, allow_remote=allow_wiki)


def _category_counts(tags):
    counts = {str(k): 0 for k in VALID_TAG_CATS}
    for entry in tags:
        k = entry[3]
        sk = str(k if k in VALID_TAG_CATS else 0)
        counts[sk] = counts.get(sk, 0) + 1
    return counts


def get_tag_datasets():
    combined, _, datasets = _load_combined_tag_index()
    active = [d for d in datasets if d.get("enabled")]
    return {
        "datasets": datasets,
        "total": len(combined),
        "tagFile": active[0]["file"] if active else "",
    }


def get_tag_dataset_summary(query="", cat=None, min_count=0, limit=200, offset=0, dataset=""):
    combined, _, datasets = _load_combined_tag_index()
    req_ds = str(dataset or "").strip().lower()
    target_ds = None
    source_tags = combined
    if req_ds and req_ds != "all":
        target_ds = next((d for d in datasets if d["id"] == req_ds), None)
        if target_ds:
            _, parsed = _read_tag_file_cached(target_ds["file"])
            source_tags = [(e[0], e[1], e[2], e[3], target_ds["id"], target_ds["name"]) for e in parsed]
        else:
            source_tags = []
    elif not req_ds and datasets:
        target_ds = next((d for d in datasets if d.get("enabled")), datasets[0])
        _, parsed = _read_tag_file_cached(target_ds["file"])
        source_tags = [(e[0], e[1], e[2], e[3], target_ds["id"], target_ds["name"]) for e in parsed]

    cat_counts = _category_counts(source_tags)
    q = str(query or "").strip().lower().replace(" ", "_")
    q_sp = q.replace("_", " ")
    mc = max(0, int(min_count or 0))
    lim = max(1, min(1000, int(limit or 200)))
    off = max(0, int(offset or 0))
    cat_set = None
    if cat is not None and str(cat).strip() != "":
        cat_set = {_normalize_tag_cat(x) for x in str(cat).split(",") if x.strip() != ""}

    matched = []
    for entry in source_tags:
        t, t_sp, c, k = entry[0], entry[1], entry[2], entry[3]
        if c < mc:
            continue
        if cat_set is not None and k not in cat_set:
            continue
        if q and (q not in t and q_sp not in t_sp):
            continue
        matched.append({"tag": t, "count": c, "cat": k})
    active = [d for d in datasets if d.get("enabled")]
    return {
        "datasetId": "all" if req_ds == "all" else (target_ds["id"] if target_ds else ""),
        "datasetName": "All enabled datasets" if req_ds == "all" else (target_ds["name"] if target_ds else ""),
        "tagFile": target_ds["file"] if target_ds else (active[0]["file"] if active else ""),
        "datasets": datasets,
        "combinedTotal": len(combined),
        "total": len(source_tags),
        "filteredTotal": len(matched),
        "categoryCounts": cat_counts,
        "items": matched[off:off + lim],
    }


def _is_allowed_tag_url(url, allow_cdn=False):
    try:
        p = urlparse(str(url or "").strip())
    except Exception:
        return False
    if p.scheme != "https" or not p.hostname:
        return False
    host = p.hostname.lower()
    if host in TAG_ALLOWED_HOSTS:
        return _is_public_host(host)
    if allow_cdn and any(host.endswith(suf) for suf in TAG_CDN_SUFFIXES):
        return _is_public_host(host)
    return False


class _TagRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _is_allowed_tag_url(newurl, allow_cdn=True):
            raise ValueError(f"Blocked redirect to untrusted host: {urlparse(newurl).hostname or 'unknown'}")
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        old_host = (urlparse(req.full_url).hostname or "").lower()
        new_host = (urlparse(newurl).hostname or "").lower()
        if old_host != new_host:
            for h in ("Authorization", "authorization"):
                new_req.headers.pop(h, None)
                new_req.unredirected_hdrs.pop(h, None)
        return new_req


_TAG_OPENER = build_opener(_TagRedirectHandler())


def _normalize_remote_tag_url(raw_url):
    u = str(raw_url or "").strip()
    m_gh = re.match(r"^https://github\.com/([^/]+/[^/]+)/blob/(.+)$", u, re.IGNORECASE)
    if m_gh:
        u = f"https://raw.githubusercontent.com/{m_gh[1]}/{m_gh[2]}"
    m_hf = re.match(r"^https://(huggingface\.co|hf\.co)/([^/]+/[^/]+)/blob/(.+)$", u, re.IGNORECASE)
    if m_hf:
        u = f"https://{m_hf[1]}/{m_hf[2]}/resolve/{m_hf[3]}"
    return u


def sync_danbooru_tags_api(body):
    raw_cats = body.get("categories")
    if isinstance(raw_cats, list) and raw_cats:
        cats = sorted({_normalize_tag_cat(c) for c in raw_cats})
    else:
        cats = [0, 1, 3, 4, 5]
    min_count = max(0, int(body.get("minCount") or 100))
    limit = max(20, min(2000, int(body.get("limit") or 500)))
    search = str(body.get("search") or "").strip()[:80]
    if not _is_allowed_tag_url("https://danbooru.donmai.us/tags.json"):
        raise ValueError("Danbooru host failed network safety validation")
    headers = {"User-Agent": "SL-Multitasker/1.0 (+local-desktop)", "Accept": "application/json"}
    collected = {}
    per_cat_limit = max(50, min(1000, limit))
    for cat in cats:
        pages = max(1, min(6, (per_cat_limit + 199) // 200))
        cat_count = 0
        for page in range(1, pages + 1):
            params = [
                ("search[order]", "count"),
                ("search[category]", str(cat)),
                ("search[hide_empty]", "true"),
                ("limit", "200"),
                ("page", str(page)),
            ]
            if search:
                pat = search if "*" in search else f"*{search}*"
                params.append(("search[name_matches]", pat))
            url = "https://danbooru.donmai.us/tags.json?" + urlencode(params)
            req = Request(url, headers=headers)
            with _TAG_OPENER.open(req, timeout=15) as resp:
                rows = json.loads(resp.read(4 * 1024 * 1024).decode("utf-8", errors="replace") or "[]")
            if not isinstance(rows, list) or not rows:
                break
            hit_below = False
            for r in rows:
                if not isinstance(r, dict):
                    continue
                cnt = int(r.get("post_count") or 0)
                if cnt < min_count:
                    hit_below = True
                    continue
                t = _normalize_tag_name(r.get("name"))
                if not t:
                    continue
                c_val = _normalize_tag_cat(r.get("category", cat))
                prev = collected.get(t)
                if prev is None or cnt > prev["count"]:
                    collected[t] = {"tag": t, "cat": c_val, "count": cnt}
                    cat_count += 1
            if hit_below or len(rows) < 200 or cat_count >= per_cat_limit:
                break
    items = sorted(collected.values(), key=lambda x: (-x["count"], x["tag"]))[:limit]
    return {"ok": True, "fetched": len(items), "items": items}


def fetch_remote_tag_dataset(body):
    norm_url = _normalize_remote_tag_url(body.get("url"))
    if not _is_allowed_tag_url(norm_url, allow_cdn=False):
        raise ValueError("URL must be HTTPS on Hugging Face, GitHub, or Danbooru")
    max_tags = max(50, min(TAG_MAX_ENTRIES, int(body.get("maxTags") or 50000)))
    min_count = max(0, int(body.get("minCount") or 0))
    headers = {"User-Agent": "SL-Multitasker/1.0", "Accept": "text/csv, text/plain, application/json"}
    headers.update(_auth_header_for_url(norm_url))
    with _TAG_OPENER.open(Request(norm_url, headers=headers), timeout=25) as resp:
        raw = resp.read(TAG_MAX_BYTES).decode("utf-8", errors="replace")
    stripped = raw.lstrip()
    items = []
    if stripped.startswith("["):
        data = json.loads(stripped)
        if isinstance(data, list):
            for row in data:
                if len(items) >= max_tags:
                    break
                if isinstance(row, dict):
                    t = _normalize_tag_name(row.get("tag") or row.get("name"))
                    cnt = int(row.get("count") or row.get("post_count") or 0)
                    cat = _normalize_tag_cat(row.get("cat") if "cat" in row else row.get("category"))
                    if t and cnt >= min_count:
                        items.append({"tag": t, "cat": cat, "count": cnt})
                elif isinstance(row, str):
                    t = _normalize_tag_name(row)
                    if t and min_count <= 0:
                        items.append({"tag": t, "cat": 0, "count": 0})
    else:
        parsed = _parse_tag_lines_iter(io.StringIO(raw))
        for t, _sp, cnt, cat in parsed:
            if cnt < min_count:
                continue
            items.append({"tag": t, "cat": cat, "count": cnt})
            if len(items) >= max_tags:
                break
    return {"ok": True, "url": norm_url, "fetched": len(items), "items": items}


def _choose_tag_write_path():
    cfg = _load_config()
    cfg_tag = str(cfg.get("tagDatasetFile") or "").strip()
    if cfg_tag and os.path.isdir(os.path.dirname(cfg_tag)):
        return cfg_tag
    existing = _resolve_tag_file_fast()
    if existing and os.path.isfile(existing):
        # Preserve writable active path
        try:
            if os.access(existing, os.W_OK):
                return existing
        except OSError:
            pass
    install_dir = str(cfg.get("comfyInstallDir") or A.comfy_dir or "").strip()
    if install_dir and os.path.isdir(install_dir):
        return os.path.join(_resolve_comfy_inner_dir(install_dir) or install_dir, "danbooru_tags.csv")
    return TAGS_FALLBACK_FILE


def save_tag_dataset(body):
    mode = str(body.get("mode") or "replace").strip().lower()
    if mode not in ("replace", "merge"):
        mode = "replace"
    create_new = bool(body.get("createNew"))
    raw_tags = body.get("tags")
    if not isinstance(raw_tags, list):
        raise ValueError("tags list is required")

    existing_list = _load_dataset_registry()
    existing_ids = [d["id"] for d in existing_list]
    req_id = str(body.get("datasetId") or "").strip().lower()
    target = None if create_new else next((d for d in existing_list if d["id"] == req_id), None)
    if not create_new and not req_id and existing_list and not str(body.get("datasetName") or "").strip():
        target = next((d for d in existing_list if d["id"] == "danbooru_tags"), existing_list[0])

    ds_id = target["id"] if target else ""
    ds_name = str(body.get("datasetName") or "").strip()[:60]
    if not ds_id:
        if len(existing_list) >= TAG_MAX_DATASETS:
            raise ValueError(f"Maximum of {TAG_MAX_DATASETS} tag datasets reached")
        if not ds_name:
            ds_name = f"Custom Dataset {len(existing_list) + 1}" if existing_list else "Danbooru Tags"
        ds_id = "danbooru_tags" if (len(existing_list) == 0 and ds_name == "Danbooru Tags") else _slugify_dataset_id(ds_name, existing_ids)
    elif not ds_name:
        ds_name = target["name"]

    merged = {}
    if mode == "merge" and target and os.path.isfile(target["file"]):
        _, cur_tags = _read_tag_file_cached(target["file"])
        for t, _sp, cnt, cat in cur_tags:
            merged[t] = (t, t.replace("_", " "), cnt, cat)
    for row in raw_tags:
        if len(merged) >= TAG_MAX_ENTRIES:
            break
        if isinstance(row, str):
            t = _normalize_tag_name(row)
            cnt, cat = 0, 0
        elif isinstance(row, dict):
            t = _normalize_tag_name(row.get("tag") or row.get("name"))
            cnt = max(0, int(row.get("count") or 0))
            cat = _normalize_tag_cat(row.get("cat") if "cat" in row else row.get("category"))
        else:
            continue
        if not t:
            continue
        prev = merged.get(t)
        if prev is None:
            merged[t] = (t, t.replace("_", " "), cnt, cat)
        else:
            best_cnt = max(prev[2], cnt)
            best_cat = cat if (cat != 0 and (prev[3] == 0 or mode == "replace")) else prev[3]
            merged[t] = (t, t.replace("_", " "), best_cnt, best_cat)

    tags = sorted(merged.values(), key=lambda x: (-x[2], x[0]))[:TAG_MAX_ENTRIES]
    target_path = target["file"] if (target and target.get("file")) else _safe_dataset_path_in_dir(ds_id)
    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    tmp_path = target_path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        for t, _sp, cnt, cat in tags:
            w.writerow([t, cat, cnt])
    os.replace(tmp_path, target_path)

    try:
        mtime = os.stat(target_path).st_mtime
    except OSError:
        mtime = time.time()
    with comfy_lock:
        comfy_state["tag_file_cache"][target_path] = (mtime, tags)

    enabled_val = bool(body.get("enabled")) if "enabled" in body else (bool(target.get("enabled", True)) if target else True)
    saved_entry = {
        "id": ds_id,
        "name": ds_name,
        "file": target_path,
        "enabled": enabled_val,
        "source": str(body.get("source") or (target.get("source") if target else "") or "local"),
        "count": len(tags),
        "removable": True,
    }
    next_registry = [saved_entry if d["id"] == ds_id else d for d in existing_list] if target else [*existing_list, saved_entry]
    _save_dataset_registry(next_registry)
    combined, _, datasets = _load_combined_tag_index(force_rebuild=True)
    active = [d for d in datasets if d.get("enabled")]
    primary_file = active[0]["file"] if active else ""

    with config_lock:
        cfg = _load_config()
        cfg["tagDatasetFile"] = primary_file or target_path
        _save_config(cfg)
    with comfy_lock:
        if isinstance(comfy_state.get("last_scan"), dict):
            comfy_state["last_scan"]["tagFile"] = primary_file
            comfy_state["last_scan"]["tagDatasets"] = datasets
            comfy_state["last_scan"]["tagCount"] = len(combined)

    src_tuples = [(e[0], e[1], e[2], e[3], ds_id, ds_name) for e in tags]
    return {
        "ok": True,
        "dataset": saved_entry,
        "datasets": datasets,
        "tagFile": primary_file,
        "combinedTotal": len(combined),
        "total": len(tags),
        "categoryCounts": _category_counts(src_tuples),
    }


def toggle_tag_dataset(body):
    ds_id = str((body or {}).get("id") or "").strip().lower()
    if not ds_id:
        raise ValueError("Dataset id is required")
    datasets = _load_dataset_registry()
    idx = next((i for i, d in enumerate(datasets) if d["id"] == ds_id), -1)
    if idx < 0:
        raise ValueError("Dataset not found")
    next_enabled = bool(body.get("enabled")) if "enabled" in body else (not datasets[idx].get("enabled", True))
    datasets[idx]["enabled"] = next_enabled
    _save_dataset_registry(datasets)
    combined, _, datasets = _load_combined_tag_index(force_rebuild=True)
    active = [d for d in datasets if d.get("enabled")]
    primary_file = active[0]["file"] if active else ""
    with config_lock:
        cfg = _load_config()
        cfg["tagDatasetFile"] = primary_file
        _save_config(cfg)
    with comfy_lock:
        if isinstance(comfy_state.get("last_scan"), dict):
            comfy_state["last_scan"]["tagFile"] = primary_file
            comfy_state["last_scan"]["tagDatasets"] = datasets
            comfy_state["last_scan"]["tagCount"] = len(combined)
    return {"ok": True, "datasets": datasets, "total": len(combined), "tagFile": primary_file}


def delete_tag_dataset(body):
    ds_id = str((body or {}).get("id") or "").strip().lower()
    if not ds_id:
        raise ValueError("Dataset id is required")
    datasets = _load_dataset_registry()
    target = next((d for d in datasets if d["id"] == ds_id), None)
    if not target:
        raise ValueError("Dataset not found")
    dir_resolved = os.path.realpath(TAGS_DIR)
    fp = target.get("file") or ""
    if fp:
        fp_resolved = os.path.realpath(fp)
        if fp_resolved.startswith(dir_resolved + os.sep) and os.path.isfile(fp_resolved):
            try:
                os.unlink(fp_resolved)
            except OSError:
                pass
        with comfy_lock:
            comfy_state["tag_file_cache"].pop(fp, None)
    next_list = [d for d in datasets if d["id"] != ds_id]
    _save_dataset_registry(next_list)
    combined, _, datasets = _load_combined_tag_index(force_rebuild=True)
    active = [d for d in datasets if d.get("enabled")]
    primary_file = active[0]["file"] if active else ""
    with config_lock:
        cfg = _load_config()
        cfg["tagDatasetFile"] = primary_file
        _save_config(cfg)
    with comfy_lock:
        if isinstance(comfy_state.get("last_scan"), dict):
            comfy_state["last_scan"]["tagFile"] = primary_file
            comfy_state["last_scan"]["tagDatasets"] = datasets
            comfy_state["last_scan"]["tagCount"] = len(combined)
    return {"ok": True, "datasets": datasets, "total": len(combined), "tagFile": primary_file}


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
            raw = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=6, creationflags=NOWIN).stdout.strip()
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
        raw = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=6, creationflags=NOWIN).stdout.strip()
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
    p = int(port or _effective_comfy_port())
    try:
        # Fast TCP probe avoids multi-second Windows Winsock loopback retries on closed ports
        with socket.create_connection(("127.0.0.1", p), timeout=min(0.15, float(timeout or 1.5))):
            pass
    except OSError:
        return None
    url = _comfy_base_url(p) + "/system_stats"
    try:
        with _LOCAL_OPENER.open(Request(url), timeout=max(timeout, 2.5)) as resp:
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
            raw = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=4, creationflags=NOWIN).stdout.strip()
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


def _rescan_comfyui():
    try:
        discover_comfyui(force=True)
    except Exception as e:
        print(f"Looking for ComfyUI failed: {e}", flush=True)
    finally:
        comfy_state["rescanning"] = False


def discover_comfyui(force=False, check_running=True):
    """Scan PC for ComfyUI installs. A scan takes seconds, so results older than 30s are
    returned as they are while a new scan runs in the background, unless force=True or a
    change to the settings or files reset last_scan_at."""
    with comfy_lock:
        now = time.monotonic()
        if not force and comfy_state["last_scan"] and comfy_state["last_scan_at"]:
            if now - comfy_state["last_scan_at"] >= 30 and not comfy_state["rescanning"]:
                comfy_state["rescanning"] = True
                threading.Thread(target=_rescan_comfyui, daemon=True).start()
            cached = dict(comfy_state["last_scan"])
            cfg_live = _load_config()
            cached["running"] = _check_comfy_http(cached.get("port")) is not None if check_running else False
            proc = comfy_state.get("proc")
            cached["starting"] = bool(proc is not None and proc.poll() is None and not cached["running"])
            cached["startedBySL"] = bool(comfy_state["started_by_sl"])
            cached["autoStartComfy"] = bool(cfg_live.get("autoStartComfy", False))
            cached["comfySageAttention"] = bool(cfg_live.get("comfySageAttention", False))
            cached["comfyTritonAttention"] = bool(cfg_live.get("comfyTritonAttention", False))
            cached["comfyFlashAttention"] = bool(cfg_live.get("comfyFlashAttention", False))
            cached["comfyKitchenAttention"] = bool(cfg_live.get("comfyKitchenAttention", False))
            cached["comfyAutoAttention"] = bool(cfg_live.get("comfyAutoAttention", False))
            cached["comfyFastMode"] = bool(cfg_live.get("comfyFastMode", False))
            cached["comfyAutoFixErrors"] = bool(cfg_live.get("comfyAutoFixErrors", True))
            cached["extraArgs"] = str(cfg_live.get("comfyExtraArgs") or "")
            return cached
        previous_scan_at = comfy_state["last_scan_at"]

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
        with comfy_lock:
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
    if models_dir and os.path.isdir(models_dir):
        _ensure_comfy_subfolders(models_dir)
    extra_dirs = selected.get("extraModelDirs", {}) if selected else {}
    install_dir = selected.get("dir", "") if selected else ""
    offline_by_cat = _scan_offline_by_category(models_dir, extra_dirs) if models_dir or extra_dirs else {}
    adetailer_scan = _scan_adetailer_models(models_dir, extra_dirs, install_dir=install_dir)
    model_meta = _build_offline_model_meta(models_dir, extra_dirs, offline_by_cat) if offline_by_cat else {}
    running = _check_comfy_http(port, timeout=1.2) is not None if check_running else False
    datasets = _load_dataset_registry()
    active_ds = [d for d in datasets if d.get("enabled")]
    tag_file = active_ds[0]["file"] if active_ds else ""
    if tag_file or active_ds:
        _ensure_tag_cache_warm(tag_file)
    proc_cur = comfy_state.get("proc")
    is_starting = bool(proc_cur is not None and proc_cur.poll() is None and not running)
    result = {
        "installed": bool(selected),
        "running": running,
        "starting": is_starting,
        "port": port,
        "url": _comfy_base_url(port),
        "selected": selected,
        "installs": installs,
        "launchers": launchers,
        "launcherId": active_lid,
        "extraArgs": str(cfg.get("comfyExtraArgs") or ""),
        "tagFile": tag_file,
        "tagDatasets": datasets,
        "tagCount": sum(int(d.get("count") or 0) for d in active_ds),
        "modelsDir": models_dir,
        "extraModelDirs": extra_dirs,
        "subfolders": selected.get("subfolders", {}) if selected else {},
        "offlineModels": offline_by_cat,
        "adetailerModels": adetailer_scan,
        "detailerNodes": {
            "installedPacks": adetailer_scan.get("installedPacks", []),
        },
        "modelMeta": model_meta,
        "startedBySL": bool(comfy_state["started_by_sl"]),
        "autoStartComfy": bool(cfg.get("autoStartComfy", False)),
        "comfySageAttention": bool(cfg.get("comfySageAttention", False)),
        "comfyTritonAttention": bool(cfg.get("comfyTritonAttention", False)),
        "comfyFlashAttention": bool(cfg.get("comfyFlashAttention", False)),
        "comfyKitchenAttention": bool(cfg.get("comfyKitchenAttention", False)),
        "comfyAutoAttention": bool(cfg.get("comfyAutoAttention", False)),
        "comfyFastMode": bool(cfg.get("comfyFastMode", False)),
        "comfyAutoFixErrors": bool(cfg.get("comfyAutoFixErrors", True)),
    }
    with comfy_lock:
        reset_meanwhile = previous_scan_at and not comfy_state["last_scan_at"]
        comfy_state["last_scan"] = result
        comfy_state["last_scan_at"] = 0.0 if reset_meanwhile else time.monotonic()
    return result


def _ensure_comfy_subfolders(models_dir):
    """Create any missing standard ComfyUI category folders inside models_dir (non-fatal)."""
    created = []
    if not models_dir:
        return created
    try:
        if not os.path.isdir(models_dir):
            return created
        rb = os.path.realpath(models_dir)
        for sub in COMFY_SUBFOLDERS:
            target = os.path.normpath(os.path.join(models_dir, sub))
            rt = os.path.realpath(target)
            if rt != rb and not rt.startswith(rb + os.sep):
                continue
            if not os.path.isdir(target):
                os.makedirs(target, exist_ok=True)
                created.append(sub)
    except OSError:
        pass
    return created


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
    meta_map = comfy_state.get("last_scan", {}).get("modelMeta") if isinstance(comfy_state.get("last_scan"), dict) else None
    if not isinstance(meta_map, dict):
        meta_cache = _load_model_meta_cache()
        meta_map = {k: v for k, v in meta_cache.items() if isinstance(v, dict)}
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
                            st = os.stat(fp)
                            sz = st.st_size
                            mtime = int(st.st_mtime)
                        except OSError:
                            sz = 0
                            mtime = 0
                        total += sz
                        rel_p = os.path.relpath(fp, d).replace("\\", "/")
                        m_info = meta_map.get(f"{sub}:{rel_p}") or {}
                        items.append({
                            "name": fn,
                            "relPath": rel_p,
                            "path": fp,
                            "subfolder": sub,
                            "size": sz,
                            "mtime": mtime,
                            "ext": ext,
                            "pickle": ext in PICKLE_EXTS,
                            "isExtra": bool(base_models and not rp.startswith(os.path.realpath(base_models) + os.sep)),
                            "family": str(m_info.get("family") or ""),
                            "civitaiBase": str(m_info.get("civitaiBase") or ""),
                            "modelName": str(m_info.get("modelName") or ""),
                            "versionName": str(m_info.get("versionName") or ""),
                            "modelType": str(m_info.get("modelType") or ""),
                            "author": str(m_info.get("author") or ""),
                            "downloads": int(m_info.get("downloads") or 0),
                            "likes": int(m_info.get("likes") or 0),
                            "publishedAt": str(m_info.get("publishedAt") or ""),
                            "thumbnail": str(m_info.get("thumbnail") or ""),
                            "description": str(m_info.get("description") or ""),
                            "triggerWords": list(m_info.get("triggerWords") or [])[:16],
                            "civitaiModelId": str(m_info.get("civitaiModelId") or ""),
                            "civitaiVersionId": str(m_info.get("civitaiVersionId") or ""),
                            "civitaiUrl": str(m_info.get("civitaiUrl") or ""),
                            "matchType": str(m_info.get("matchType") or ""),
                            "searchedAt": int(m_info.get("searchedAt") or 0),
                            "notFound": bool(m_info.get("notFound")),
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


def move_comfy_gguf_model(name, kind="unet"):
    """Move a .gguf model or text encoder into ComfyUI's unet/ or clip/ folder so ComfyUI-GGUF lists it."""
    clean_name = str(name or "").strip()
    if not clean_name or not clean_name.lower().endswith(".gguf"):
        raise ValueError("Only .gguf model files can be moved with this action.")
    if "\x00" in clean_name or ".." in clean_name.replace("\\", "/").split("/"):
        raise ValueError("Invalid model filename.")
    kind = "clip" if str(kind or "").lower() == "clip" else "unet"
    search_cats = ("text_encoders", "clip") if kind == "clip" else ("checkpoints", "diffusion_models", "unet")
    target_sub = "clip" if kind == "clip" else "unet"
    loader_cls = "CLIPLoaderGGUF" if kind == "clip" else "UnetLoaderGGUF"
    loader_field = "clip_name" if kind == "clip" else "unet_name"

    disc = discover_comfyui(force=False)
    base_models = disc.get("modelsDir") or ""
    extra_dirs = disc.get("extraModelDirs") or {}
    if not base_models or not os.path.isdir(base_models):
        raise ValueError("ComfyUI models folder was not found.")

    src = ""
    src_cat = ""
    for cat in search_cats:
        cand = _find_model_file(base_models, extra_dirs, cat, clean_name)
        if cand:
            src = cand
            src_cat = cat
            break
    if not src:
        raise ValueError(f"Could not find {clean_name} in ComfyUI's {', '.join(search_cats)} folders.")

    target_dir = os.path.realpath(os.path.join(base_models, target_sub))
    os.makedirs(target_dir, exist_ok=True)
    dst = os.path.realpath(os.path.join(target_dir, os.path.basename(clean_name.replace("\\", "/"))))
    if not dst.startswith(target_dir + os.sep):
        raise ValueError("Target destination is outside ComfyUI's model folder.")

    already_in_place = os.path.realpath(src) == dst
    if not already_in_place:
        if os.path.exists(dst):
            raise ValueError(f"A file named {os.path.basename(dst)} already exists in models/{target_sub}/.")
        shutil.move(src, dst)
        with comfy_lock:
            comfy_state["last_scan_at"] = 0.0

    visible = False
    try:
        oi = _comfy_json("GET", f"/object_info/{loader_cls}", timeout=3)
        vals = ((oi.get(loader_cls) or {}).get("input") or {}).get("required", {}).get(loader_field, [[]])
        if isinstance(vals, list) and vals and isinstance(vals[0], list):
            target_norm = os.path.basename(dst).lower()
            visible = any(os.path.basename(str(v).replace("\\", "/")).lower() == target_norm for v in vals[0])
    except Exception:
        visible = False

    return {
        "ok": True,
        "name": os.path.basename(dst),
        "from": src_cat,
        "to": target_sub,
        "alreadyInPlace": already_in_place,
        "visibleInComfy": visible,
    }


def delete_comfy_models_bulk(paths):
    """Safely delete multiple ComfyUI model files with per-file validation and freed-byte totals."""
    if not isinstance(paths, list) or not paths:
        raise ValueError("Missing model file paths")
    if len(paths) > 500:
        raise ValueError("Too many files in one bulk delete request")
    deleted = []
    failed = []
    freed = 0
    seen = set()
    for p in paths:
        sp = str(p or "").strip()
        if not sp or sp in seen:
            continue
        seen.add(sp)
        try:
            rp = os.path.realpath(sp)
            sz = int(os.path.getsize(rp)) if os.path.isfile(rp) else 0
            delete_comfy_model(sp)
            freed += sz
            deleted.append({"path": sp, "name": os.path.basename(sp), "bytes": sz})
        except (ValueError, OSError) as e:
            failed.append({"path": sp, "name": os.path.basename(sp), "error": str(e)})
    return {"ok": len(deleted) > 0 or len(failed) == 0, "deleted": deleted, "failed": failed, "freedBytes": freed}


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


def _scan_adetailer_models(models_dir, extra_dirs=None, install_dir=""):
    """Scan all standard ADetailer/Ultralytics/SAM/MMDet/MediaPipe/ONNX folders plus custom_nodes packs."""
    exts = (".pt", ".pth", ".onnx", ".safetensors", ".ckpt", ".bin", ".task")
    bbox = []
    segm = []
    sams = []
    other = []
    seen_files = set()
    seen_names = {"bbox": set(), "segm": set(), "sams": set(), "other": set()}

    def _add(bucket, label):
        norm = str(label or "").replace("\\", "/").strip()
        if not norm:
            return
        k = norm.lower()
        if k in seen_names[bucket]:
            return
        seen_names[bucket].add(k)
        if bucket == "bbox":
            bbox.append(norm)
        elif bucket == "segm":
            segm.append(norm)
        elif bucket == "sams":
            sams.append(norm)
        else:
            other.append(norm)

    def _walk_dir(root_dir, default_bucket, prefix=""):
        if not root_dir or not os.path.isdir(root_dir):
            return
        try:
            for dirpath, _ds, files in os.walk(root_dir):
                for fn in files:
                    ext = os.path.splitext(fn)[1].lower()
                    if ext not in exts:
                        continue
                    fp = os.path.normpath(os.path.join(dirpath, fn))
                    rp = os.path.realpath(fp)
                    if rp in seen_files:
                        continue
                    seen_files.add(rp)
                    rel = os.path.relpath(fp, root_dir).replace("\\", "/")
                    low = f"{prefix}{rel}".lower()
                    if default_bucket == "sams" or re.search(r"(^|/)sams?(/|$)|^sam[_-]|sam2|sam_vit|sam_hq|mobile_sam|fastsam|esam", low):
                        _add("sams", rel)
                    elif default_bucket == "segm" or re.search(r"segm|[-_]seg\b|yoloseg|yolov\d+[a-z]*-seg", low):
                        _add("segm", f"{prefix}{rel}" if prefix and not rel.lower().startswith(prefix.lower()) else rel)
                    elif default_bucket == "bbox" or ext == ".pt" or re.search(r"yolo|adetailer|eyeful|deepfashion|mediapipe|face|hand|person|foot|feet|mouth|lip|hair|nsfw", low):
                        _add("bbox", f"{prefix}{rel}" if prefix and not rel.lower().startswith(prefix.lower()) else rel)
                    else:
                        _add("other", f"{prefix}{rel}" if prefix and not rel.lower().startswith(prefix.lower()) else rel)
        except OSError:
            pass

    if models_dir and os.path.isdir(models_dir):
        _walk_dir(os.path.join(models_dir, "ultralytics", "bbox"), "bbox", "bbox/")
        _walk_dir(os.path.join(models_dir, "ultralytics", "segm"), "segm", "segm/")
        _walk_dir(os.path.join(models_dir, "ultralytics"), "bbox", "")
        _walk_dir(os.path.join(models_dir, "sams"), "sams", "")
        _walk_dir(os.path.join(models_dir, "adetailer"), "bbox", "")
        _walk_dir(os.path.join(models_dir, "bbox"), "bbox", "bbox/")
        _walk_dir(os.path.join(models_dir, "segm"), "segm", "segm/")
        _walk_dir(os.path.join(models_dir, "mmdets", "bbox"), "bbox", "bbox/")
        _walk_dir(os.path.join(models_dir, "mmdets", "segm"), "segm", "segm/")
        _walk_dir(os.path.join(models_dir, "yolo"), "bbox", "")
        _walk_dir(os.path.join(models_dir, "mediapipe"), "other", "")
        _walk_dir(os.path.join(models_dir, "onnx"), "other", "")

    ex = extra_dirs if isinstance(extra_dirs, dict) else {}
    key_map = (
        ("ultralytics_bbox", "bbox", "bbox/"),
        ("ultralytics_segm", "segm", "segm/"),
        ("ultralytics", "bbox", ""),
        ("sams", "sams", ""),
        ("adetailer", "bbox", ""),
        ("bbox", "bbox", "bbox/"),
        ("segm", "segm", "segm/"),
        ("mmdets_bbox", "bbox", "bbox/"),
        ("mmdets_segm", "segm", "segm/"),
        ("mmdets", "bbox", ""),
        ("yolo", "bbox", ""),
        ("mediapipe", "other", ""),
        ("onnx", "other", ""),
    )
    for k, bucket, pref in key_map:
        for d in ex.get(k, []) or []:
            _walk_dir(d, bucket, pref)

    installed_packs = []
    cn_candidates = []
    if install_dir:
        cn_candidates.append(os.path.join(install_dir, "custom_nodes"))
    if models_dir:
        cn_candidates.append(os.path.join(os.path.dirname(os.path.normpath(models_dir)), "custom_nodes"))
    pack_targets = ("ComfyUI-Impact-Pack", "ComfyUI-Impact-Subpack", "ComfyUI-ADetailer", "comfyui-impact-pack", "comfyui-impact-subpack")
    seen_packs = set()
    for cn_dir in cn_candidates:
        if not os.path.isdir(cn_dir):
            continue
        try:
            for entry in os.listdir(cn_dir):
                low_e = entry.lower()
                if any(t.lower() in low_e for t in pack_targets) and low_e not in seen_packs:
                    seen_packs.add(low_e)
                    installed_packs.append(entry)
        except OSError:
            pass

    bbox.sort(key=str.lower)
    segm.sort(key=str.lower)
    sams.sort(key=str.lower)
    other.sort(key=str.lower)
    all_det = []
    seen_all = set()
    for x in bbox + segm + other:
        lx = x.lower()
        if lx not in seen_all:
            seen_all.add(lx)
            all_det.append(x)
    return {
        "bbox": bbox,
        "segm": segm,
        "sams": sams,
        "other": other,
        "all": all_det,
        "installedPacks": sorted(installed_packs),
        "scannedDirs": [d for d in (models_dir, install_dir) if d],
    }


def scan_comfy_adetailer():
    """Force fresh ADetailer model scan across disk and live ComfyUI nodes."""
    disc = discover_comfyui(force=True)
    scan = disc.get("adetailerModels") or _scan_adetailer_models(
        disc.get("modelsDir") or "",
        disc.get("extraModelDirs") or {},
        install_dir=(disc.get("selected") or {}).get("dir") or "",
    )
    st = comfy_status()
    merged_all = list(scan.get("all") or [])
    seen_all = {x.lower() for x in merged_all}
    for x in (st.get("ultralyticsDetectors") or []):
        if str(x).lower() not in seen_all:
            seen_all.add(str(x).lower())
            merged_all.append(x)
    merged_sams = list(scan.get("sams") or [])
    seen_sams = {x.lower() for x in merged_sams}
    for x in (st.get("samModels") or []):
        if str(x).lower() not in seen_sams:
            seen_sams.add(str(x).lower())
            merged_sams.append(x)
    merged_all.sort(key=str.lower)
    merged_sams.sort(key=str.lower)
    return {
        "ok": True,
        "bbox": list(st.get("ultralyticsBbox") or scan.get("bbox") or []),
        "segm": list(st.get("ultralyticsSegm") or scan.get("segm") or []),
        "sams": merged_sams,
        "other": list(scan.get("other") or []),
        "all": merged_all,
        "installedPacks": list(scan.get("installedPacks") or []),
        "detailerNodes": dict(st.get("detailerNodes") or {}),
        "reachable": bool(st.get("reachable")),
    }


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
    if re.search(r"flux[-_ .]?2[-_ ]?klein|\bklein\b", s):
        return {"family": "flux2klein", "prediction": "flow", "variant": "4b" if "4b" in s else ("9b" if "9b" in s else ""), "source": "filename", "confidence": "high"}
    if re.search(r"\bz[-_ ]?image\b|zimage|z[-_ ]?img", s):
        return {"family": "zimage", "prediction": "flow", "variant": "turbo" if "turbo" in s else "", "source": "filename", "confidence": "high"}
    if re.search(r"qwen[-_ ]?image", s):
        return {"family": "qwenimage", "prediction": "flow", "variant": "edit" if "edit" in s else "", "source": "filename", "confidence": "high"}
    if re.search(r"\bmoss\b|moss[-_ ]?image|flux[-_ ]?2", s):
        return {"family": "moss", "prediction": "flow", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"\banima\b|circlestone.*anima", s) and "animagine" not in s:
        return {"family": "anima", "prediction": "flow", "variant": "", "source": "filename", "confidence": "high"}
    if re.search(r"krea[-_ ]?2(?!\d)", s) and "flux" not in s:
        raw = re.search(r"krea[-_ ]?2[-_ ]?(?:raw|base)", s)
        return {"family": "krea2", "prediction": "flow", "variant": "raw" if raw else "turbo", "source": "filename", "confidence": "high"}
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
    if "flux.2" in bm or "flux 2" in bm or "klein" in bm:
        return {"family": "flux2klein", "prediction": "flow", "variant": "4b" if "4b" in bm else ("9b" if "9b" in bm else "")}
    if "z-image" in bm or "z image" in bm or "zimage" in bm:
        return {"family": "zimage", "prediction": "flow", "variant": "turbo" if "turbo" in bm else ""}
    if "qwen" in bm and "image" in bm:
        return {"family": "qwenimage", "prediction": "flow", "variant": "edit" if "edit" in bm else ""}
    if "moss" in bm:
        return {"family": "moss", "prediction": "flow", "variant": ""}
    if "anima" in bm and "animagine" not in bm:
        return {"family": "anima", "prediction": "flow", "variant": ""}
    if "krea 2" in bm or "krea2" in bm:
        return {"family": "krea2", "prediction": "flow", "variant": "raw" if "raw" in bm or "base" in bm else "turbo"}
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


_GENERIC_ST_TAGS = {
    "1girl", "1boy", "solo", "2girls", "3girls", "multiple girls", "multiple boys",
    "highres", "absurdres", "incredibly absurdres", "masterpiece", "best quality",
    "good quality", "normal quality", "low quality", "worst quality", "newest",
    "latest", "very aesthetic", "aesthetic", "score_9", "score_8_up", "score_7_up",
    "score_6_up", "score_5_up", "score_4_up", "source_anime", "source_cartoon",
    "rating_explicit", "rating_questionable", "rating_safe", "general", "sensitive",
    "questionable", "explicit", "nsfw", "sfw", "simple background", "white background",
    "transparent background", "black background", "grey background", "looking at viewer",
    "open mouth", "closed mouth", "smile", "blush", "breasts", "large breasts",
    "medium breasts", "small breasts", "long hair", "short hair", "very long hair",
    "blue eyes", "brown eyes", "green eyes", "red eyes", "blonde hair", "black hair",
    "brown hair", "white hair", "upper body", "full body", "cowboy shot", "portrait",
    "solo focus", "female focus", "male focus", "monochrome", "greyscale", "comic",
}


def _extract_triggers_from_st_meta(meta):
    """Extract clean, deduplicated trigger phrases from safetensors __metadata__."""
    if not isinstance(meta, dict) or not meta:
        return []
    out = []
    seen = set()

    def _add(tok):
        clean = re.sub(r"\s+", " ", str(tok or "").strip(" \t\r\n,;"))
        if not clean or len(clean) < 2 or len(clean) > 80:
            return
        low = clean.lower()
        if low in seen or low in ("none", "n/a", "null", "undefined"):
            return
        seen.add(low)
        out.append(clean)

    for key in (
        "modelspec.trigger_phrase",
        "trigger_phrase",
        "trigger_word",
        "trigger_words",
        "activation_text",
        "ss_trigger_word",
        "ss_activation_text",
    ):
        val = meta.get(key)
        if not val:
            continue
        if isinstance(val, list):
            for item in val:
                _add(item)
        else:
            for part in re.split(r"[,|\n]+", str(val)):
                _add(part)

    raw_tf = meta.get("ss_tag_frequency")
    if raw_tf:
        tf_obj = None
        if isinstance(raw_tf, str):
            try:
                tf_obj = json.loads(raw_tf)
            except Exception:
                tf_obj = None
        elif isinstance(raw_tf, dict):
            tf_obj = raw_tf
        if isinstance(tf_obj, dict):
            agg = {}
            for _subset, counts in tf_obj.items():
                if not isinstance(counts, dict):
                    continue
                for tag, cnt in counts.items():
                    try:
                        c = int(cnt)
                    except (TypeError, ValueError):
                        c = 0
                    if c <= 0:
                        continue
                    t = re.sub(r"\s+", " ", str(tag or "").strip())
                    if not t or len(t) < 2 or t.isdigit():
                        continue
                    low_t = t.lower().replace("_", " ")
                    if low_t in _GENERIC_ST_TAGS or t.lower() in _GENERIC_ST_TAGS:
                        continue
                    agg[t] = agg.get(t, 0) + c
            if agg:
                top_c = max(agg.values())
                ranked = sorted(agg.items(), key=lambda kv: (-kv[1], kv[0].lower()))
                for tag, cnt in ranked:
                    if len(out) >= 10:
                        break
                    if cnt >= 2 and (len(out) < 4 or cnt >= max(2, int(top_c * 0.25))):
                        _add(tag)
    return out[:12]


def _clean_model_description(raw, max_len=900):
    """Strip HTML/Markdown/YAML frontmatter noise and collapse into readable author prose."""
    if raw is None:
        return ""
    s = str(raw).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not s:
        return ""
    # Strip YAML frontmatter commonly at top of Hugging Face README.md
    if s.startswith("---\n"):
        end_fm = s.find("\n---", 4)
        if 0 < end_fm < 8000:
            s = s[end_fm + 4:].lstrip()
    # Strip HTML comments, <style>, <script>
    s = re.sub(r"<!--.*?-->", " ", s, flags=re.DOTALL)
    s = re.sub(r"<(style|script)\b[^>]*>.*?</\1>", " ", s, flags=re.IGNORECASE | re.DOTALL)
    # Strip Markdown images & linked badges before converting links
    s = re.sub(r"\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)", " ", s)
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", s)
    # Convert block HTML tags to newlines/spaces before stripping tags
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"</(?:p|div|li|tr|h[1-6]|blockquote|section|article)>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"<li\b[^>]*>", "• ", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", " ", s)
    s = html_mod.unescape(s)
    # Strip fenced code blocks and clean inline markdown formatting
    s = re.sub(r"```[\s\S]*?```", " ", s)
    s = re.sub(r"\[([^\]]+)\]\((?:https?://|mailto:|#|/)[^)]*\)", r"\1", s)
    s = re.sub(r"`([^`]+)`", r"\1", s)
    cleaned_lines = []
    for line in s.splitlines():
        ln = line.strip()
        if not ln:
            continue
        if re.fullmatch(r"[-=*_|:\s]{3,}", ln):
            continue
        # Strip inline ASCII table dividers like "参数 ------------------ 值"
        ln = re.sub(r"[-=_]{3,}", " ", ln)
        ln = re.sub(r"^#{1,6}\s+", "", ln)
        ln = re.sub(r"^>\s*", "", ln)
        ln = re.sub(r"[*_]{2,3}([^*_]+)[*_]{2,3}", r"\1", ln)
        ln = re.sub(r"\s+", " ", ln).strip()
        if not ln or ln.lower() in ("null", "none", "n/a", "readme", "model card"):
            continue
        cleaned_lines.append(ln)
    joined = " · ".join(cleaned_lines) if len(" ".join(cleaned_lines)) < 260 else "\n".join(cleaned_lines)
    joined = re.sub(r"\n{2,}", "\n", joined).strip()
    if len(joined) > max_len:
        cut = joined[:max_len].rsplit(" ", 1)[0].rstrip(" ,;·:-")
        return (cut or joined[:max_len]) + "…"
    return joined


def _inspect_gguf_meta(file_path):
    """Read bounded GGUF binary header (~64KB) for author/description KV metadata."""
    if not file_path or not file_path.lower().endswith(".gguf") or not os.path.isfile(file_path):
        return {}
    try:
        with open(file_path, "rb") as f:
            buf = f.read(65536)
        if len(buf) < 24 or buf[:4] != b"GGUF":
            return {}
        ver = struct.unpack_from("<I", buf, 4)[0]
        if ver not in (2, 3):
            return {}
        kv_count = struct.unpack_from("<Q", buf, 16)[0]
        pos = 24
        scalar_sizes = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}

        def read_str(p):
            if p + 8 > len(buf):
                raise EOFError
            ln = struct.unpack_from("<Q", buf, p)[0]
            p += 8
            if ln > 32768 or p + ln > len(buf):
                raise EOFError
            return buf[p:p + ln].decode("utf-8", errors="replace"), p + ln

        def skip_val(vtype, p):
            if vtype in scalar_sizes:
                sz = scalar_sizes[vtype]
                if p + sz > len(buf):
                    raise EOFError
                return None, p + sz
            if vtype == 8:
                return read_str(p)
            if vtype == 9:
                if p + 12 > len(buf):
                    raise EOFError
                elem_t = struct.unpack_from("<I", buf, p)[0]
                cnt = struct.unpack_from("<Q", buf, p + 4)[0]
                p += 12
                if elem_t in scalar_sizes:
                    total = cnt * scalar_sizes[elem_t]
                    if total > len(buf) - p:
                        raise EOFError
                    return None, p + total
                if cnt > 256:
                    raise EOFError
                for _ in range(cnt):
                    _, p = skip_val(elem_t, p)
                return None, p
            raise EOFError

        found = {}
        wanted = {"general.description", "general.author", "general.name", "general.url", "general.repo_url"}
        try:
            for _ in range(min(kv_count, 512)):
                key, pos = read_str(pos)
                if pos + 4 > len(buf):
                    break
                vtype = struct.unpack_from("<I", buf, pos)[0]
                pos += 4
                val, pos = skip_val(vtype, pos)
                if key in wanted and isinstance(val, str) and val.strip():
                    found[key] = val.strip()
        except EOFError:
            pass
        out = {}
        if found.get("general.description"):
            out["description"] = _clean_model_description(found["general.description"], 700)
        if found.get("general.author"):
            out["author"] = found["general.author"][:100]
        if found.get("general.repo_url") or found.get("general.url"):
            out["url"] = (found.get("general.repo_url") or found.get("general.url"))[:240]
        return out
    except Exception:
        return {}


def _collect_installed_gguf_meta(installed_names):
    """Gather cached repo links and GGUF header descriptions for installed local LLMs."""
    out = {}
    if not installed_names:
        return out
    with meta_cache_lock:
        cache = _load_model_meta_cache()
    dirty = False
    for name in installed_names:
        fp = os.path.join(MODELS, name)
        key = f"llm:{name}"
        sig = None
        try:
            st = os.stat(fp)
            sig = [int(st.st_size), int(st.st_mtime)]
        except OSError:
            pass
        cached = cache.get(key) if isinstance(cache.get(key), dict) else {}
        if sig and cached.get("sig") == sig and "description" in cached:
            entry_hit = {k: v for k, v in cached.items() if k != "sig"}
            entry_hit["size"] = sig[0]
            out[name] = entry_hit
            continue
        entry = {k: v for k, v in cached.items() if k != "sig"}
        if sig:
            entry["size"] = sig[0]
        gmeta = _inspect_gguf_meta(fp)
        for k, v in gmeta.items():
            if v and not entry.get(k):
                entry[k] = v
        # Check optional adjacent .txt sidecar
        stem = os.path.splitext(fp)[0]
        if not entry.get("description"):
            for ext in (".txt", ".md"):
                sp = stem + ext
                if os.path.isfile(sp):
                    try:
                        with open(sp, encoding="utf-8", errors="replace") as sf:
                            txt = _clean_model_description(sf.read(16384), 700)
                        if txt:
                            entry["description"] = txt
                            break
                    except OSError:
                        pass
        entry.setdefault("description", "")
        out[name] = entry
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


def _read_local_sidecar_meta(fp):
    """Inspect optional .civitai.info / .json / .txt sidecar files next to a ComfyUI model."""
    if not fp:
        return {}
    stem = os.path.splitext(fp)[0]
    info = {}
    for cand in (stem + ".civitai.info", fp + ".civitai.info", stem + ".json"):
        if os.path.isfile(cand):
            try:
                with open(cand, encoding="utf-8", errors="replace") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    desc = _clean_model_description((data.get("model") or {}).get("description") or data.get("description") or "", 900)
                    if desc:
                        info["description"] = desc
                    tw = [str(w).strip() for w in (data.get("trainedWords") or []) if str(w).strip()][:12]
                    if tw:
                        info["triggerWords"] = tw
                    mid = data.get("modelId") or (data.get("model") or {}).get("id")
                    vid = data.get("id")
                    if mid:
                        info["civitaiModelId"] = str(mid)
                    if vid:
                        info["civitaiVersionId"] = str(vid)
                    break
            except Exception:
                pass
    if not info.get("description"):
        txt_path = stem + ".txt"
        if os.path.isfile(txt_path):
            try:
                with open(txt_path, encoding="utf-8", errors="replace") as f:
                    desc = _clean_model_description(f.read(16384), 900)
                if desc:
                    info["description"] = desc
            except OSError:
                pass
    return info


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
    triggers = _extract_triggers_from_st_meta(meta)
    raw_desc = (
        meta.get("modelspec.description")
        or meta.get("description")
        or meta.get("ss_comment")
        or meta.get("comment")
        or meta.get("modelspec.usage_hint")
        or ""
    )
    desc = _clean_model_description(raw_desc, 700)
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

    def _ret(fam, pred, var="", conf="high"):
        return {"family": fam, "prediction": pred, "variant": var, "source": "header", "confidence": conf, "triggerWords": triggers, "description": desc}

    if "noobai" in joined or "noob_ai" in joined or "noobxl" in joined:
        return _ret("noobai", "vpred" if is_vpred else "epsilon")
    if "illustrious" in joined or "ilxl" in joined:
        return _ret("illustrious", "vpred" if is_vpred else "epsilon")
    if "pony" in joined or "pdxl" in joined:
        return _ret("pony", "epsilon")
    if "flux" in joined:
        return _ret("flux", "flow", "schnell" if "schnell" in joined else "dev")
    if "sd3" in joined or "stable-diffusion-3" in joined:
        return _ret("sd3", "flow")
    if "sdxl" in joined or "sd_xl" in joined or "xl_base" in joined:
        return _ret("sdxl", "vpred" if is_vpred else "epsilon")
    if "sd_v1" in joined or "stable-diffusion-v1" in joined or "sd15" in joined or "v1-5" in joined:
        return _ret("sd15", "epsilon")

    # Fallback: structural tensor key fingerprinting (sample first 150 keys)
    keys = [k for k in header.keys() if k != "__metadata__"][:200]
    kblob = "\n".join(keys).lower()
    if "double_blocks" in kblob or "single_blocks" in kblob:
        return _ret("flux", "flow", "dev", "medium")
    if "joint_blocks" in kblob:
        return _ret("sd3", "flow", "", "medium")
    if "lora_te1_" in kblob or "lora_te2_" in kblob or "conditioner.embedders.1" in kblob or "down_blocks.2.attentions" in kblob:
        return _ret("sdxl", "vpred" if is_vpred else "epsilon", "", "medium")
    if "lora_unet_down_blocks_3" in kblob or ("lora_te_text_model" in kblob and "lora_te1_" not in kblob):
        return _ret("sd15", "epsilon", "", "medium")
    if "input_blocks.8" in kblob and "conditioner.embedders.1" not in kblob:
        return _ret("sd15", "epsilon", "", "low")
    if triggers or desc:
        return _ret("other", "", "", "low")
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
    """Classify checkpoints, LoRAs & diffusion models using cache, filename/folder rules, and bounded safetensors headers."""
    out = {}
    with meta_cache_lock:
        cache = _load_model_meta_cache()
    dirty = False
    for cat in ("checkpoints", "loras", "diffusion_models"):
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
                # Manual overrides always win; Civitai & header entries stay valid unless stale 'other' could now match a newer family
                if src == "manual":
                    out[key] = {k: v for k, v in cached.items() if k != "sig"}
                    continue
                if cached.get("family") != "other" and sig and cached.get("sig") == sig and "triggerWords" in cached and "description" in cached:
                    out[key] = {k: v for k, v in cached.items() if k != "sig"}
                    continue
            fn_info = _classify_model_filename(rel)
            hdr_info = _inspect_safetensors_header(fp) if fp else None
            side_info = _read_local_sidecar_meta(fp) if fp else {}
            cb_raw = (cached.get("civitaiBase") if isinstance(cached, dict) else "") or side_info.get("civitaiBase") or ""
            cb_info = _map_civitai_base_model(cb_raw) if cb_raw else None
            # Prefer specific filename sub-family (illustrious/noobai/pony) over generic header "sdxl"
            chosen = fn_info
            if cb_info and cb_info.get("family") not in (None, "other") and fn_info["family"] in ("other", "sdxl"):
                chosen = {"family": cb_info["family"], "prediction": cb_info.get("prediction", ""), "variant": cb_info.get("variant", ""), "source": (cached.get("source") if isinstance(cached, dict) else "") or "civitai", "confidence": "high"}
            elif hdr_info:
                if fn_info["family"] in ("other", "sdxl") and hdr_info["family"] != "other":
                    chosen = hdr_info
                elif fn_info["family"] == "noobai" and hdr_info.get("prediction") == "vpred":
                    chosen = dict(fn_info, prediction="vpred")
            if chosen.get("family") == "other" and isinstance(cached, dict) and cached.get("sig") == sig and sig and "triggerWords" in cached and "description" in cached:
                out[key] = {k: v for k, v in cached.items() if k != "sig"}
                continue
            triggers = list((hdr_info or {}).get("triggerWords") or side_info.get("triggerWords") or [])
            if isinstance(cached, dict) and cached.get("triggerWords") and not triggers:
                triggers = list(cached.get("triggerWords") or [])[:12]
            desc = str(side_info.get("description") or (hdr_info or {}).get("description") or (cached.get("description") if isinstance(cached, dict) else "") or "")
            entry = {
                "family": chosen.get("family", "other"),
                "prediction": chosen.get("prediction", ""),
                "variant": chosen.get("variant", ""),
                "source": chosen.get("source", "unknown"),
                "confidence": chosen.get("confidence", "low"),
                "triggerWords": triggers,
                "description": desc,
            }
            for ck in (
                "civitaiModelId", "civitaiVersionId", "civitaiUrl", "label", "civitaiBase",
                "modelName", "versionName", "modelType", "thumbnail", "author",
                "downloads", "likes", "publishedAt", "matchType", "sha256", "searchedAt", "notFound",
            ):
                if isinstance(cached, dict) and cached.get(ck) not in (None, "", False):
                    entry[ck] = cached[ck]
                elif side_info.get(ck) not in (None, "", False):
                    entry[ck] = side_info[ck]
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
    if fam in ("flux", "sd3", "krea2"):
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


_MODEL_NOISE_RE = re.compile(
    r"\b(?:safetensors|ckpt|pt|pth|bin|gguf|onnx|sft|fp16|fp32|fp8|bf16|e4m3fn|e5m2|int8|q\d(?:_[a-z0-9]+)*|"
    r"rank\d+|alpha\d+(?:\.\d+)?|dim\d+|\d+steps?|\d+epochs?|\d+e|pruned|emaonly|ema|vae|baked|no[-_]?vae|"
    r"full|lite|sd\d+|sdxl|xl|pony|pdxl|illustrious|ilxl|il|noobai|noob|nai|flux|anima|chroma|vpred|eps|"
    r"1024|768|512|x\d+|v\d+(?:\.\d+)*[a-z]?|000\d+|\d{5,})\b",
    re.I,
)


def _strip_model_noise_stem(filename):
    """Strip extension, separators, and common training/precision noise tokens from a filename."""
    stem = os.path.splitext(os.path.basename(str(filename or "")))[0]
    raw = re.sub(r"[_.\-]+", " ", stem)
    raw = re.sub(r"\s+", " ", raw).strip()
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", raw)
    spaced = re.sub(r"\s+", " ", spaced).strip()
    stripped = _MODEL_NOISE_RE.sub(" ", spaced)
    return re.sub(r"\s+", " ", stripped).strip(" -_")


def _clean_model_search_queries(filename, custom_query=""):
    """Build progressively cleaner search queries from a local model filename."""
    cq = str(custom_query or "").strip()
    if cq:
        return [cq[:120]]
    stem = os.path.splitext(os.path.basename(str(filename or "")))[0]
    raw = re.sub(r"[_.\-]+", " ", stem)
    raw = re.sub(r"\s+", " ", raw).strip()
    # Remove trailing training checkpoint numbers like -000017 or _1180steps
    no_trail = re.sub(r"(?:\s+(?:000\d+|\d+steps?|rank\d+|alpha\d+(?:\.\d+)?|full|sd\d+))+$", "", raw, flags=re.I).strip()
    # Remove architecture/precision/training noise tokens
    stripped = _strip_model_noise_stem(filename)
    # Also strip trailing bare small numbers (e.g. "Gachiakuta 2" -> try both)
    stripped_no_num = re.sub(r"\s+\d{1,3}$", "", stripped).strip()
    words = stripped.split()
    out = []
    for cand in (
        no_trail if len(no_trail) >= 3 else "",
        stripped if len(stripped) >= 3 else "",
        stripped_no_num if len(stripped_no_num) >= 3 else "",
        " ".join(words[:3]) if len(words) > 3 else "",
        " ".join(words[:2]) if len(words) > 2 else "",
        raw if len(raw) >= 3 else "",
    ):
        c = cand.strip()[:100]
        if c and c.lower() not in [x.lower() for x in out]:
            out.append(c)
    return out[:5]


def _tokenize_name(text):
    s = re.sub(r"([a-z])([A-Z])", r"\1 \2", str(text or ""))
    s = re.sub(r"[^a-z0-9]+", " ", s.lower())
    return [t for t in s.split() if len(t) >= 2 and t not in ("the", "and", "for", "with", "lora", "ckpt", "model", "version")]


def _civitai_type_for_cat(cat):
    if cat == "loras":
        return "LORA"
    if cat == "checkpoints":
        return "Checkpoint"
    if cat == "embeddings":
        return "TextualInversion"
    return ""


def _score_civitai_match(filename, model_item, target_cat):
    title = str(model_item.get("name") or "")
    mtype = str(model_item.get("type") or "").lower()
    expected_types = {
        "loras": ("lora", "locon", "dora", "lycoris"),
        "checkpoints": ("checkpoint",),
        "diffusion_models": ("checkpoint", "diffusion_model", "unet"),
        "embeddings": ("textualinversion", "embedding"),
    }.get(target_cat, ())
    type_bonus = 0.25 if (expected_types and mtype in expected_types) else (-0.25 if expected_types and mtype else 0.0)

    fn_stem = os.path.splitext(os.path.basename(str(filename or "")))[0].lower()
    fn_compact = re.sub(r"[^a-z0-9]+", "", fn_stem)
    t_compact = re.sub(r"[^a-z0-9]+", "", title.lower())
    # Check exact filename match inside any version's files first!
    for v in (model_item.get("modelVersions") or []):
        for f in (v.get("files") or []):
            vf = os.path.splitext(os.path.basename(str(f.get("name") or "")))[0].lower()
            if vf and vf == fn_stem:
                return 2.0 + type_bonus, v
            if vf and len(vf) >= 6 and re.sub(r"[^a-z0-9]+", "", vf) == fn_compact:
                return 1.85 + type_bonus, v

    clean_stem = _strip_model_noise_stem(filename)
    q_toks = _tokenize_name(clean_stem or fn_stem)
    all_fn_toks = _tokenize_name(fn_stem)
    t_toks = set(_tokenize_name(title))
    if not q_toks:
        q_toks = all_fn_toks
    if not q_toks or not t_toks:
        return 0.0, None
    hits = sum(1 for t in set(q_toks) if t in t_toks or (len(t) >= 4 and any(t in tt or tt in t for tt in t_toks if len(tt) >= 4)))
    all_hits = sum(1 for t in set(all_fn_toks) if t in t_toks)
    recall = hits / max(1, len(set(q_toks)))
    prec = hits / max(1, len(t_toks))
    score = 0.65 * recall + 0.35 * prec + (0.08 * min(all_hits, 4)) + type_bonus
    if len(t_compact) >= 4 and len(fn_compact) >= 4 and (t_compact in fn_compact or fn_compact in t_compact):
        score += 0.30
    # Pick best version strictly matching filename / base hint
    best_ver = None
    best_vscore = -1.0
    fn_tok_set = set(all_fn_toks)
    for idx, v in enumerate(model_item.get("modelVersions") or []):
        vname = str(v.get("name") or "")
        vbase = str(v.get("baseModel") or "")
        vtoks = set(_tokenize_name(f"{vname} {vbase}"))
        overlap = len(fn_tok_set & vtoks)
        vs = overlap + (0.1 if idx == 0 else 0.0)
        if any(k in fn_stem for k in ("illustrious", "ilxl")) and "illustrious" in vbase.lower():
            vs += 1.5
        elif "noob" in fn_stem and "noob" in vbase.lower():
            vs += 1.5
        elif "pony" in fn_stem and "pony" in vbase.lower():
            vs += 1.5
        elif "flux" in fn_stem and "flux" in vbase.lower():
            vs += 1.5
        elif "sdxl" in fn_stem and "sdxl" in vbase.lower():
            vs += 0.8
        if vs > best_vscore:
            best_vscore = vs
            best_ver = v
    return score, best_ver


def _build_civitai_cache_entry(ver_data, domain, sha="", match_type="hash", model_data=None, prev=None):
    """Build a strictly per-version isolated metadata record plus non-version model stats/author."""
    prev = prev if isinstance(prev, dict) else {}
    m_obj = model_data if isinstance(model_data, dict) else (ver_data.get("model") if isinstance(ver_data.get("model"), dict) else {})
    base_model = str(ver_data.get("baseModel") or "")
    base_type = str(ver_data.get("baseModelType") or "")
    mapped = _map_civitai_base_model(base_model, base_type)
    model_id = ver_data.get("modelId") or m_obj.get("id")
    ver_id = ver_data.get("id")
    model_name = str(m_obj.get("name") or (ver_data.get("model") or {}).get("name") or "").strip()
    ver_name = str(ver_data.get("name") or "").strip()
    label = (model_name or ver_name)[:120]
    trained_words = [str(w).strip() for w in (ver_data.get("trainedWords") or []) if str(w).strip()][:16]
    # Strict per-version description and thumbnail ONLY (never pull model-level merged text)
    desc = _clean_model_description(ver_data.get("description") or "", 1200)
    thumb_url = _pick_civitai_version_thumb(ver_data)
    stats_obj = m_obj.get("stats") if isinstance(m_obj.get("stats"), dict) else {}
    creator_obj = m_obj.get("creator") if isinstance(m_obj.get("creator"), dict) else {}
    same_model_prev = match_type == "hash" or (
        bool(model_id) and str(model_id) == str(prev.get("civitaiModelId") or "")
    )
    safe_prev = prev if same_model_prev else {}
    author = str(creator_obj.get("username") or safe_prev.get("author") or "").strip()
    mtype = str(m_obj.get("type") or (ver_data.get("model") or {}).get("type") or safe_prev.get("modelType") or "").strip()
    downloads = int(stats_obj.get("downloadCount") or safe_prev.get("downloads") or 0)
    likes = int(stats_obj.get("thumbsUpCount") or stats_obj.get("favoriteCount") or safe_prev.get("likes") or 0)
    pub = str(ver_data.get("publishedAt") or ver_data.get("createdAt") or safe_prev.get("publishedAt") or "")[:10]
    if not trained_words and safe_prev.get("triggerWords"):
        trained_words = list(safe_prev.get("triggerWords") or [])[:16]
    if not desc and safe_prev.get("description"):
        desc = str(safe_prev.get("description") or "")
    if not thumb_url and safe_prev.get("thumbnail"):
        thumb_url = str(safe_prev.get("thumbnail") or "")
    return {
        "family": mapped["family"],
        "prediction": mapped["prediction"],
        "variant": mapped["variant"],
        "source": "civitai",
        "confidence": "high" if match_type == "hash" else "medium",
        "matchType": match_type,
        "label": label,
        "modelName": model_name or str(safe_prev.get("modelName") or ""),
        "versionName": ver_name or str(safe_prev.get("versionName") or ""),
        "modelType": mtype,
        "author": author,
        "downloads": downloads,
        "likes": likes,
        "publishedAt": pub,
        "thumbnail": thumb_url,
        "civitaiBase": base_model[:60],
        "civitaiModelId": str(model_id or ""),
        "civitaiVersionId": str(ver_id or ""),
        "civitaiUrl": f"https://{domain}/models/{model_id}?modelVersionId={ver_id}" if model_id and ver_id else (f"https://{domain}/models/{model_id}" if model_id else ""),
        "triggerWords": trained_words,
        "description": desc,
        "sha256": sha or str(prev.get("sha256") or ""),
        "searchedAt": int(time.time()),
        "notFound": False,
    }


def identify_model_via_civitai(category, rel_path, allow_search=True, custom_query="", force=False):
    cat = str(category or "").strip()
    rel = str(rel_path or "").replace("\\", "/").strip()
    if cat not in ("checkpoints", "loras", "diffusion_models", "unet", "embeddings") or not rel:
        raise ValueError("Valid category and model name are required")
    disc = discover_comfyui(force=False)
    fp = _find_model_file(disc.get("modelsDir", ""), disc.get("extraModelDirs", {}), cat, rel)
    if not fp:
        raise ValueError("Model file not found inside configured ComfyUI folders")
    key = f"{cat}:{rel}"
    st = os.stat(fp)
    sig = [int(st.st_size), int(st.st_mtime)]
    with meta_cache_lock:
        cache = _load_model_meta_cache()
        prev = cache.get(key) if isinstance(cache.get(key), dict) else {}

    cq = str(custom_query or "").strip()
    sha = str(prev.get("sha256") or "") if prev.get("sig") == sig else ""
    ver_data = None
    model_data = None
    domain = "civitai.red"
    match_type = ""
    last_err = ""

    # 1. Exact SHA-256 hash lookup (unless user explicitly passed a custom search query)
    if not cq:
        if not sha:
            h = hashlib.sha256()
            with open(fp, "rb") as f:
                while True:
                    chunk = f.read(4 * 1024 * 1024)
                    if not chunk:
                        break
                    h.update(chunk)
            sha = h.hexdigest().upper()
        try:
            ver_data, domain = _civitai_fetch(f"/api/v1/model-versions/by-hash/{sha}", timeout=15)
            if isinstance(ver_data, dict) and ver_data.get("id"):
                match_type = "hash"
                mid = ver_data.get("modelId")
                if mid and re.fullmatch(r"\d{1,12}", str(mid)):
                    try:
                        md, _dm = _civitai_fetch(f"/api/v1/models/{mid}", timeout=10)
                        if isinstance(md, dict) and md.get("id"):
                            model_data = md
                    except Exception:
                        pass
            else:
                ver_data = None
        except HTTPError as e:
            if e.code != 404:
                last_err = f"Civitai lookup failed (HTTP {e.code})."
        except Exception as e:
            last_err = f"Civitai lookup failed: {e}"

    # 1b. If hash lookup missed (or file is modified/re-saved) and we already know a Civitai versionId, refresh it directly
    if not ver_data and not cq:
        prev_vid = str(prev.get("civitaiVersionId") or "").strip()
        if re.fullmatch(r"\d{1,12}", prev_vid):
            try:
                vd, vdom = _civitai_fetch(f"/api/v1/model-versions/{prev_vid}", timeout=12)
                if isinstance(vd, dict) and vd.get("id"):
                    ver_data = vd
                    domain = vdom
                    v_shas = {
                        str((f.get("hashes") or {}).get("SHA256") or "").upper()
                        for f in (vd.get("files") or [])
                        if isinstance(f, dict)
                    }
                    match_type = "hash" if (sha and sha in v_shas) else str(prev.get("matchType") or "search")
                    mid = vd.get("modelId") or prev.get("civitaiModelId")
                    if mid and re.fullmatch(r"\d{1,12}", str(mid)):
                        try:
                            md, _dm = _civitai_fetch(f"/api/v1/models/{mid}", timeout=10)
                            if isinstance(md, dict) and md.get("id"):
                                model_data = md
                        except Exception:
                            pass
            except Exception as e:
                if not last_err:
                    last_err = f"Civitai version lookup failed: {e}"

    # 2. Fallback: filename/title search on Civitai (just like the Search tab)
    if not ver_data and (allow_search or cq):
        queries = _clean_model_search_queries(os.path.basename(rel), cq)
        mtype_filter = _civitai_type_for_cat(cat)
        best_score = 0.0
        best_pair = None
        min_score = 0.35 if cq else 0.62
        for q_str in queries:
            try:
                params = {"query": q_str, "limit": "8", "nsfw": "true", "sort": "Most Downloaded"}
                if mtype_filter and not cq:
                    params["types"] = mtype_filter
                sdata, sdom = _civitai_fetch("/api/v1/models?" + urlencode(params), timeout=12)
                for m_item in (sdata.get("items") or []):
                    sc, bv = _score_civitai_match(rel, m_item, cat)
                    if cq:
                        sc += 0.25  # Trust explicit user query slightly more
                    if bv and sc > best_score:
                        best_score = sc
                        best_pair = (m_item, bv, sdom)
                if best_score >= 1.25:
                    break
            except Exception as e:
                if not last_err:
                    last_err = f"Civitai search failed: {e}"
                continue
        if best_pair and best_score >= min_score:
            model_data, ver_data, domain = best_pair
            match_type = "search"

    if not ver_data:
        if not cq:
            miss_entry = dict(prev) if prev.get("sig") == sig else {"family": str(prev.get("family") or "other")}
            miss_entry["sig"] = sig
            miss_entry["sha256"] = sha or str(miss_entry.get("sha256") or "")
            miss_entry["searchedAt"] = int(time.time())
            miss_entry["notFound"] = True
            with meta_cache_lock:
                cache = _load_model_meta_cache()
                cache[key] = miss_entry
                _save_model_meta_cache(cache)
            with comfy_lock:
                if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
                    comfy_state["last_scan"]["modelMeta"][key] = {k: v for k, v in miss_entry.items() if k != "sig"}
        return {
            "ok": False,
            "notFound": True,
            "sha256": sha,
            "error": last_err or "No matching model found on Civitai by hash or filename.",
        }

    entry = _build_civitai_cache_entry(ver_data, domain, sha=sha, match_type=match_type, model_data=model_data, prev=prev)
    with meta_cache_lock:
        cache = _load_model_meta_cache()
        cache[key] = dict(entry, sig=sig)
        _save_model_meta_cache(cache)
    with comfy_lock:
        if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
            comfy_state["last_scan"]["modelMeta"][key] = entry
    return {"ok": True, "key": key, "sha256": sha, "matchType": match_type, "meta": entry}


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


def _last_comfy_log_line():
    tail = _comfy_log_tail(24)
    for ln in reversed(tail.get("lines") or []):
        clean = str(ln or "").strip()
        if clean and not clean.startswith("---"):
            return clean
    return ""


def _install_comfy_nodes(install_dir):
    """Copy the app's own ComfyUI nodes in. ComfyUI loads them the next time it starts."""
    src_root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "comfy_nodes")
    dst_root = os.path.join(install_dir, "custom_nodes")
    if not os.path.isdir(src_root) or not os.path.isdir(dst_root):
        return
    for pack in os.listdir(src_root):
        src, dst = os.path.join(src_root, pack), os.path.join(dst_root, pack)
        if not os.path.isdir(src) or os.path.islink(dst):
            continue
        os.makedirs(dst, exist_ok=True)
        for name in os.listdir(src):
            if not name.endswith(".py"):
                continue
            with open(os.path.join(src, name), "rb") as f:
                data = f.read()
            path = os.path.join(dst, name)
            if os.path.isfile(path):
                with open(path, "rb") as f:
                    if f.read() == data:
                        continue
            with open(path, "wb") as f:
                f.write(data)


# Strict server-side allowlist for one-click ComfyUI module installation.
_COMFY_MODULE_CATALOG = {
    "forecast": {
        "name": "ForecastCache",
        "category": "cache",
        "kind": "update_comfy",
        "nodeClass": "ForecastCache",
        "summary": "Built into ComfyUI v0.50+ (low-VRAM step cache).",
        "speedNote": "Updates ComfyUI core via git pull --ff-only.",
        "repoUrl": "https://github.com/comfyanonymous/ComfyUI",
        "requires": "any",
    },
    "wavespeed": {
        "name": "WaveSpeed First-Block Cache",
        "category": "cache",
        "kind": "git",
        "folder": "Comfy-WaveSpeed",
        "repoUrl": "https://github.com/chengzeyi/Comfy-WaveSpeed.git",
        "nodeClass": "ApplyFBCacheOnModel",
        "summary": "Skips transformer blocks when block-1 residuals barely change.",
        "speedNote": "Author claims up to ~2x on compatible DiT/Flux/Wan models.",
        "requires": "any",
    },
    "teacache": {
        "name": "TeaCache",
        "category": "cache",
        "kind": "git",
        "folder": "ComfyUI-TeaCache",
        "repoUrl": "https://github.com/welltop-cn/ComfyUI-TeaCache.git",
        "nodeClass": "TeaCache",
        "summary": "Caches matching DiT timesteps to cut sampling steps.",
        "speedNote": "Author claims up to ~2x on Flux/Wan/SD3-style models.",
        "requires": "any",
    },
    "magcache": {
        "name": "MagCache",
        "category": "cache",
        "kind": "git",
        "folder": "ComfyUI-MagCache",
        "repoUrl": "https://github.com/Zehong-Ma/ComfyUI-MagCache.git",
        "nodeClass": "MagCache",
        "summary": "Adaptive magnitude-aware step skipping for image & video DiTs.",
        "speedNote": "Works across Flux, Wan, HunyuanVideo & more.",
        "requires": "any",
    },
    "easycache": {
        "name": "EasyCache",
        "category": "cache",
        "kind": "update_comfy",
        "nodeClass": "EasyCache",
        "summary": "Built into recent ComfyUI core (runtime step reuse).",
        "speedNote": "Updates ComfyUI core via git pull --ff-only.",
        "repoUrl": "https://github.com/comfyanonymous/ComfyUI",
        "requires": "any",
    },
    "comfy_kitchen": {
        "name": "Comfy Kitchen (CK)",
        "category": "accel",
        "kind": "pip",
        "packageKey": "comfy_kitchen",
        "pipArgs": ["comfy-kitchen"],
        "summary": "Comfy-Org fast attention & quantized kernel library (--use-ck-attention).",
        "speedNote": "Supports NVIDIA CUDA and AMD ROCm.",
        "repoUrl": "https://pypi.org/project/comfy-kitchen/",
        "requires": "cuda_or_rocm",
    },
    "sageattention": {
        "name": "SageAttention",
        "category": "accel",
        "kind": "pip",
        "packageKey": "sageattention",
        "pipArgs": ["sageattention"],
        "summary": "Fast quantized attention (--use-sage-attention) for RTX GPUs.",
        "speedNote": "NVIDIA CUDA only. Prebuilt wheels may be needed on Windows if build tools are absent.",
        "repoUrl": "https://github.com/thu-ml/SageAttention",
        "requires": "cuda",
    },
    "triton": {
        "name": "Triton",
        "category": "accel",
        "kind": "pip",
        "packageKey": "triton",
        "pipArgs": ["--upgrade", "triton-windows"] if os.name == "nt" else ["triton"],
        "summary": "GPU kernel compiler used by SageAttention and --enable-triton-backend.",
        "speedNote": "Installs/updates triton-windows (+ Python headers on Portable) or triton on Linux.",
        "repoUrl": "https://github.com/woct0rdho/triton-windows" if os.name == "nt" else "https://github.com/triton-lang/triton",
        "requires": "cuda_or_rocm",
    },
    "triton_py_dev": {
        "name": "Triton / SageAttention Python Headers",
        "category": "accel",
        "kind": "py_dev_headers",
        "summary": "Installs missing Include/ (Python.h) & libs/ (python3XX.lib) into Windows ComfyUI Portable and links it for tcc.exe.",
        "speedNote": "Fixes 'Error running sage attention: tcc.exe returned non-zero exit status 1'.",
        "repoUrl": "https://github.com/woct0rdho/triton-windows",
        "requires": "cuda_or_rocm",
    },
    "flash_attn": {
        "name": "FlashAttention",
        "category": "accel",
        "kind": "pip",
        "packageKey": "flash_attn",
        "pipArgs": ["--no-build-isolation", "flash-attn"],
        "summary": "Memory-efficient fused attention (--use-flash-attention).",
        "speedNote": "NVIDIA CUDA only. May take several minutes to build if no wheel matches.",
        "repoUrl": "https://github.com/Dao-AILab/flash-attention",
        "requires": "cuda",
    },
    "impact_pack": {
        "name": "ComfyUI-Impact-Pack",
        "category": "nodes",
        "kind": "git",
        "folder": "ComfyUI-Impact-Pack",
        "repoUrl": "https://github.com/ltdrdata/ComfyUI-Impact-Pack.git",
        "nodeClass": "FaceDetailer",
        "summary": "FaceDetailer, detailer passes, regional helpers & detectors.",
        "speedNote": "Required for ADetailer face/hand cleanup.",
        "requires": "any",
    },
    "impact_subpack": {
        "name": "ComfyUI-Impact-Subpack",
        "category": "nodes",
        "kind": "git",
        "folder": "ComfyUI-Impact-Subpack",
        "repoUrl": "https://github.com/ltdrdata/ComfyUI-Impact-Subpack.git",
        "nodeClass": "UltralyticsDetectorProvider",
        "summary": "Ultralytics YOLO detector loader used by Impact Pack.",
        "speedNote": "Pair with ComfyUI-Impact-Pack for ADetailer.",
        "requires": "any",
    },
}


def _comfy_module_py_exe(install_dir, variant="", launcher_id=""):
    if not install_dir or not os.path.isdir(install_dir):
        return ""
    launcher = _detect_comfy_launcher(install_dir, variant, launcher_id)
    if not launcher:
        return _find_embedded_python(install_dir) or ""
    if launcher.get("kind") == "python":
        exe = launcher.get("exe") or ""
        return exe if os.path.isfile(exe) else ""
    if launcher.get("kind") == "bat":
        exe = _find_embedded_python(launcher.get("cwd") or install_dir) or ""
        return exe if os.path.isfile(exe) else ""
    return _find_embedded_python(install_dir) or ""


def _comfy_modules_status():
    disc = discover_comfyui(force=False, check_running=False)
    sel = disc.get("selected") or {}
    install_dir = sel.get("installDir") or ""
    variant = sel.get("variant") or ""
    launcher_id = disc.get("launcherId") or ""
    custom_nodes_dir = os.path.join(install_dir, "custom_nodes") if install_dir else ""
    py_exe = _comfy_module_py_exe(install_dir, variant, launcher_id) if install_dir else ""
    can_git = shutil.which("git") is not None
    is_git_comfy = bool(install_dir and os.path.isdir(os.path.join(install_dir, ".git")))
    accel = _probe_comfy_accel(sel if install_dir else None, launcher_id, force=False)
    inst_pkgs = accel.get("installedBackends") or {}
    cuda_ok = bool(accel.get("cudaOnlySupported", True))
    ck_ok = cuda_ok or bool(accel.get("isRoCM"))
    with comfy_lock:
        oi_cache = comfy_state.get("object_info_cache") or {}
        needs_restart = bool(comfy_state.get("modules_need_restart"))
        job = dict(comfy_state["module_install_job"]) if isinstance(comfy_state.get("module_install_job"), dict) else None
    items = []
    for mod_id, spec in _COMFY_MODULE_CATALOG.items():
        node_cls = spec.get("nodeClass") or ""
        node_live = isinstance((oi_cache.get(node_cls) or {}).get(node_cls), dict) if node_cls and isinstance(oi_cache, dict) else False
        folder_ok = False
        if spec["kind"] == "git" and custom_nodes_dir:
            folder_ok = os.path.isdir(os.path.join(custom_nodes_dir, spec["folder"]))
        pkg_ok = bool(inst_pkgs.get(spec.get("packageKey", ""))) if spec["kind"] == "pip" else False
        py_dev = _comfy_py_dev_status(py_exe) if spec["kind"] == "py_dev_headers" else None
        if spec["kind"] == "py_dev_headers":
            installed = bool(py_dev and py_dev.get("needed") and py_dev.get("ready"))
        else:
            installed = bool(node_live or folder_ok or pkg_ok)
        supported = True
        reason = ""
        if not install_dir:
            supported = False
            reason = "ComfyUI folder not detected yet."
        elif spec["requires"] == "cuda" and not cuda_ok:
            supported = False
            reason = "NVIDIA CUDA only (skipped on this GPU)."
        elif spec["requires"] == "cuda_or_rocm" and not ck_ok:
            supported = False
            reason = "Requires NVIDIA CUDA or AMD ROCm."
        elif spec["kind"] == "git" and not can_git:
            supported = False
            reason = "Git is not installed or not on PATH."
        elif spec["kind"] == "pip" and not py_exe:
            supported = False
            reason = "Could not locate ComfyUI's Python executable."
        elif spec["kind"] == "py_dev_headers" and not (py_dev and py_dev.get("needed")):
            supported = False
            reason = "Only needed for Windows ComfyUI Portable (embedded Python)."
        elif spec["kind"] == "update_comfy" and (not can_git or not is_git_comfy):
            supported = False
            reason = "ComfyUI is not a git clone here — update it with your ComfyUI updater."
        items.append({
            "id": mod_id,
            "name": spec["name"],
            "category": spec["category"],
            "kind": spec["kind"],
            "nodeClass": node_cls,
            "summary": spec["summary"],
            "speedNote": spec["speedNote"],
            "repoUrl": spec["repoUrl"],
            "installed": installed,
            "supported": supported,
            "unsupportedReason": reason,
        })
    return {
        "ok": True,
        "comfyInstalled": bool(install_dir),
        "canGit": can_git,
        "isGitComfy": is_git_comfy,
        "hasPython": bool(py_exe),
        "vendor": accel.get("vendor") or "unknown",
        "cudaOnlySupported": cuda_ok,
        "isRoCM": bool(accel.get("isRoCM")),
        "needsRestart": needs_restart,
        "modules": items,
        "job": job,
    }


def _strip_win_long_prefix(path):
    s = str(path or "")
    if s.startswith("\\\\?\\UNC\\"):
        return "\\\\" + s[8:]
    if s.startswith("\\\\?\\"):
        return s[4:]
    return s


def _detect_embedded_py_ver(py_dir):
    try:
        names = os.listdir(py_dir)
    except OSError:
        return None
    for n in names:
        m = re.fullmatch(r"python(3)(\d+)\.(?:dll|_pth)", n, re.I)
        if m:
            return int(m.group(1)), int(m.group(2))
    return None


def _comfy_py_dev_status(py_exe):
    """Inspect Windows embedded Python for Include/Python.h and libs/python3XX.lib needed by Triton's tcc.exe."""
    if not py_exe or os.name != "nt":
        return {"needed": False, "ready": True, "hasInclude": True, "hasLib": True, "hasTritonLib": True}
    py_dir = _strip_win_long_prefix(os.path.dirname(os.path.realpath(py_exe)))
    folder_name = os.path.basename(py_dir).lower()
    is_embedded = folder_name in ("python_embedded", "python_embeded") or bool(glob.glob(os.path.join(py_dir, "python3*._pth")))
    if not is_embedded:
        return {"needed": False, "ready": True, "hasInclude": True, "hasLib": True, "hasTritonLib": True, "pyDir": py_dir}
    ver = _detect_embedded_py_ver(py_dir)
    if not ver:
        return {"needed": False, "ready": True, "hasInclude": True, "hasLib": True, "hasTritonLib": True, "pyDir": py_dir}
    major, minor = ver
    lib_name = f"python{major}{minor}.lib"
    inc_dir = ""
    has_inc = False
    for cand in (os.path.join(py_dir, "Include"), os.path.join(py_dir, "include")):
        if os.path.isfile(os.path.join(cand, "Python.h")):
            has_inc = True
            inc_dir = cand
            break
    if not inc_dir:
        inc_dir = os.path.join(py_dir, "Include")
    libs_dir = os.path.join(py_dir, "libs")
    has_lib = os.path.isfile(os.path.join(libs_dir, lib_name))
    triton_lib_dir = os.path.join(py_dir, "Lib", "site-packages", "triton", "backends", "nvidia", "lib")
    has_triton_lib = True if not os.path.isdir(triton_lib_dir) else os.path.isfile(os.path.join(triton_lib_dir, lib_name))
    ready = bool(has_inc and has_lib and has_triton_lib)
    return {
        "needed": True,
        "ready": ready,
        "hasInclude": has_inc,
        "hasLib": has_lib,
        "hasTritonLib": has_triton_lib,
        "major": major,
        "minor": minor,
        "libName": lib_name,
        "pyDir": py_dir,
        "includeDir": inc_dir,
        "libsDir": libs_dir,
        "tritonLibDir": triton_lib_dir if os.path.isdir(triton_lib_dir) else "",
    }


def _sync_triton_python_lib(py_exe):
    """Ensure python3XX.lib is also visible inside triton/backends/nvidia/lib since tcc.exe omits python_embedded/libs."""
    info = _comfy_py_dev_status(py_exe)
    if not info.get("needed") or not info.get("hasLib"):
        return False
    triton_lib_dir = info.get("tritonLibDir") or ""
    if not triton_lib_dir or not os.path.isdir(triton_lib_dir):
        return False
    lib_name = info["libName"]
    src = os.path.join(info["libsDir"], lib_name)
    dst = os.path.join(triton_lib_dir, lib_name)
    if os.path.isfile(src) and not os.path.isfile(dst):
        try:
            shutil.copyfile(src, dst)
            return True
        except OSError:
            return False
    return False


def _triton_probe_env(py_exe, base_env=None):
    env = dict(base_env if base_env is not None else os.environ)
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    if os.name == "nt":
        for tv in ("TMP", "TEMP"):
            if env.get(tv):
                env[tv] = _strip_win_long_prefix(env[tv])
        if not env.get("TRITON_CACHE_DIR"):
            base_tmp = _strip_win_long_prefix(env.get("TEMP") or tempfile.gettempdir())
            env["TRITON_CACHE_DIR"] = os.path.join(base_tmp, "triton_cache")
        if py_exe and os.path.isfile(py_exe):
            py_dev = _comfy_py_dev_status(py_exe)
            if py_dev.get("needed"):
                inc_dir = py_dev.get("includeDir") or ""
                libs_dir = py_dev.get("libsDir") or ""
                if py_dev.get("hasLib") and os.path.isdir(libs_dir):
                    for ek in ("LIBRARY_PATH", "LIB"):
                        cur = env.get(ek, "")
                        env[ek] = f"{libs_dir};{cur}" if cur else libs_dir
                if py_dev.get("hasInclude") and os.path.isdir(inc_dir):
                    for ek in ("C_INCLUDE_PATH", "INCLUDE"):
                        cur = env.get(ek, "")
                        env[ek] = f"{inc_dir};{cur}" if cur else inc_dir
    return env


def _probe_triton_cuda_utils(py_exe, env=None, force=False):
    """Verify Triton's tcc.exe can compile CudaUtils (pre-warming the cache and catching \\\\?\\\\ / missing-lib failures)."""
    if os.name != "nt" or not py_exe or not os.path.isfile(py_exe):
        return {"checked": False, "ok": True, "reason": "", "detail": ""}
    _sync_triton_python_lib(py_exe)
    py_dev = _comfy_py_dev_status(py_exe)
    if py_dev.get("needed") and not py_dev.get("ready"):
        return {
            "checked": True,
            "ok": False,
            "reason": "missing_headers",
            "detail": f"Missing Include/Python.h or {py_dev.get('libName') or 'python3XX.lib'}",
        }
    py_dir = _strip_win_long_prefix(os.path.dirname(os.path.realpath(py_exe)))
    driver_py = os.path.join(py_dir, "Lib", "site-packages", "triton", "backends", "nvidia", "driver.py")
    if not os.path.isfile(driver_py):
        return {"checked": False, "ok": True, "reason": "", "detail": ""}
    try:
        drv_mtime = os.stat(driver_py).st_mtime_ns
    except OSError:
        drv_mtime = 0
    cache_key = (os.path.realpath(py_exe).lower(), bool(py_dev.get("ready")), drv_mtime)
    if not force:
        with comfy_lock:
            cached = (comfy_state.get("triton_probe_cache") or {}).get(cache_key)
        if isinstance(cached, dict):
            return dict(cached)
    run_env = _triton_probe_env(py_exe, env)
    try:
        rp = subprocess.run(
            [py_exe, "-c", "import triton.backends.nvidia.driver as d; d.CudaUtils()"],
            capture_output=True,
            text=True,
            errors="replace",
            env=run_env,
            timeout=15,
            creationflags=NOWIN,
        )
        out_txt = f"{rp.stdout or ''}\n{rp.stderr or ''}".strip()
        if rp.returncode == 0:
            res = {"checked": True, "ok": True, "reason": "", "detail": ""}
        else:
            low = out_txt.lower()
            if "\\\\?\\" in out_txt or "\\\\?\\" in low:
                reason = "long_path"
            elif "python.h" in low or "lpython" in low:
                reason = "missing_headers"
            elif "cuda.h" in low or "lcuda" in low:
                reason = "cuda_lib"
            else:
                reason = "tcc_failed"
            snippet = re.sub(r"\s+", " ", out_txt)[-260:]
            res = {"checked": True, "ok": False, "reason": reason, "detail": snippet}
    except Exception as e:
        res = {"checked": True, "ok": False, "reason": "tcc_failed", "detail": str(e)[:200]}
    with comfy_lock:
        cache = comfy_state.setdefault("triton_probe_cache", {})
        if len(cache) > 16:
            cache.clear()
        cache[cache_key] = dict(res)
    return res


def _install_windows_py_dev_headers(py_exe):
    """Download Python include/ & libs/ from woct0rdho/triton-windows releases into Windows embedded Python."""
    info = _comfy_py_dev_status(py_exe)
    if not info.get("needed"):
        _append_module_log("Not a Windows embedded Python folder; no header fix needed.")
        return
    if info["hasInclude"] and info["hasLib"]:
        copied = _sync_triton_python_lib(py_exe)
        _append_module_log(
            f"Python {info['major']}.{info['minor']} headers and {info['libName']} are already installed"
            + (" (linked into Triton nvidia/lib)." if copied else ".")
        )
        return
    major, minor = info["major"], info["minor"]
    py_dir = os.path.realpath(info["pyDir"])
    _append_module_log(f"Looking up Python {major}.{minor} include/libs package from triton-windows releases…")
    req = Request(
        "https://api.github.com/repos/woct0rdho/triton-windows/releases?per_page=15",
        headers={"User-Agent": "SLMultitasker", "Accept": "application/vnd.github+json"},
    )
    try:
        with urlopen(req, timeout=20) as resp:
            releases = json.loads(resp.read().decode("utf-8", errors="replace") or "[]")
    except Exception as e:
        raise RuntimeError(f"Could not query triton-windows releases on GitHub: {e}")
    pat = re.compile(rf"^python_{major}\.{minor}(?:\.(\d+))?_include_libs\.zip$", re.I)
    best = None
    for rel in releases if isinstance(releases, list) else []:
        for asset in (rel.get("assets") or []) if isinstance(rel, dict) else []:
            name = str(asset.get("name") or "")
            url = str(asset.get("browser_download_url") or "")
            m = pat.match(name)
            if not m or not url.startswith("https://github.com/woct0rdho/triton-windows/releases/download/"):
                continue
            patch_num = int(m.group(1) or 0)
            size = int(asset.get("size") or 0)
            if size > 30 * 1024 * 1024:
                continue
            cand = (patch_num, name, url)
            if best is None or cand[0] > best[0]:
                best = cand
    if not best:
        raise RuntimeError(
            f"No python_{major}.{minor}.*_include_libs.zip found in triton-windows releases. "
            "Check https://github.com/woct0rdho/triton-windows/releases."
        )
    _, asset_name, dl_url = best
    _append_module_log(f"Downloading {asset_name}…")
    dl_req = Request(dl_url, headers={"User-Agent": "SLMultitasker"})
    with urlopen(dl_req, timeout=60) as resp:
        blob = resp.read(30 * 1024 * 1024 + 1)
    if len(blob) > 30 * 1024 * 1024:
        raise RuntimeError("Downloaded header archive exceeded 30 MB limit.")
    extracted = 0
    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
        for zinfo in zf.infolist():
            if zinfo.is_dir():
                continue
            norm = zinfo.filename.replace("\\", "/").lstrip("/")
            parts = [p for p in norm.split("/") if p and p != "."]
            if not parts or ".." in parts:
                continue
            # Handle optional wrapper directory (e.g. python_3.13.2_include_libs/include/...)
            idx = -1
            target_root = ""
            for i, p in enumerate(parts):
                low_p = p.lower()
                if low_p == "include":
                    idx = i
                    target_root = os.path.join(py_dir, "Include")
                    break
                if low_p == "libs":
                    idx = i
                    target_root = os.path.join(py_dir, "libs")
                    break
            if idx < 0 or idx + 1 >= len(parts):
                continue
            rel_sub = os.path.join(*parts[idx + 1:])
            dst = os.path.realpath(os.path.join(target_root, rel_sub))
            root_real = os.path.realpath(target_root)
            if not dst.startswith(root_real + os.sep):
                continue
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with zf.open(zinfo, "r") as src_f, open(dst, "wb") as out_f:
                shutil.copyfileobj(src_f, out_f)
            extracted += 1
    if extracted == 0:
        raise RuntimeError("Archive contained no include/ or libs/ files.")
    copied = _sync_triton_python_lib(py_exe)
    _append_module_log(
        f"Extracted {extracted} header/lib files into {py_dir}"
        + (" and copied " + info["libName"] + " into triton/backends/nvidia/lib." if copied else ".")
    )


def _append_module_log(line):
    clean = str(line or "").rstrip()
    if not clean:
        return
    with comfy_lock:
        job = comfy_state.get("module_install_job")
        if isinstance(job, dict):
            tail = list(job.get("logTail") or [])
            tail.append(clean[:300])
            job["logTail"] = tail[-60:]


def _git_capture(argv, cwd, timeout=30):
    try:
        rp = subprocess.run(
            argv,
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=timeout,
            creationflags=NOWIN if os.name == "nt" else 0,
        )
        return rp.returncode, (rp.stdout or "").strip()
    except Exception:
        return 1, ""


def _git_default_remote_branch(repo_dir):
    rc, ref = _git_capture(["git", "-C", repo_dir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], repo_dir)
    if rc == 0 and ref.startswith("origin/"):
        return ref.split("/", 1)[1].strip()
    for cand in ("master", "main"):
        rc, _ = _git_capture(["git", "-C", repo_dir, "show-ref", "--verify", "--quiet", f"refs/remotes/origin/{cand}"], repo_dir)
        if rc == 0:
            return cand
    return ""


def _git_update_repo(repo_dir, label, timeout=240):
    """Safely update a git repo, including detached HEAD checkouts used by ComfyUI Portable."""
    rc_br, branch = _git_capture(["git", "-C", repo_dir, "symbolic-ref", "--quiet", "--short", "HEAD"], repo_dir)
    if rc_br == 0 and branch:
        _append_module_log(f"Updating {label} on branch '{branch}' (git pull --ff-only)…")
        rc = _run_module_cmd(["git", "-C", repo_dir, "pull", "--ff-only"], cwd=repo_dir, timeout=timeout)
        if rc == 0:
            return
        rc_up, _ = _git_capture(["git", "-C", repo_dir, "rev-parse", "--abbrev-ref", "@{u}"], repo_dir)
        if rc_up != 0:
            _append_module_log(f"No upstream set for '{branch}' — fetching origin…")
            if _run_module_cmd(["git", "-C", repo_dir, "fetch", "origin", "--prune"], cwd=repo_dir, timeout=timeout) == 0:
                rc_rb, _ = _git_capture(["git", "-C", repo_dir, "show-ref", "--verify", "--quiet", f"refs/remotes/origin/{branch}"], repo_dir)
                target = branch if rc_rb == 0 else _git_default_remote_branch(repo_dir)
                if target and _run_module_cmd(["git", "-C", repo_dir, "merge", "--ff-only", f"origin/{target}"], cwd=repo_dir, timeout=timeout) == 0:
                    return
        raise RuntimeError(f"git pull failed for {label} (exit code {rc}). Check the log output above.")

    # Detached HEAD (standard on ComfyUI Portable & tagged releases).
    rc_st, dirty = _git_capture(["git", "-C", repo_dir, "status", "--porcelain", "--untracked-files=no"], repo_dir)
    if rc_st != 0:
        raise RuntimeError(f"Could not inspect git status for {label}.")
    if dirty:
        raise RuntimeError(
            f"{label} is on a detached commit with local edits to tracked files. "
            "Stash/revert those edits or run ComfyUI's built-in updater first."
        )
    _append_module_log(f"{label} is on a detached HEAD — fetching latest origin…")
    rc = _run_module_cmd(["git", "-C", repo_dir, "fetch", "origin", "--prune"], cwd=repo_dir, timeout=timeout)
    if rc != 0:
        raise RuntimeError(f"git fetch failed for {label} (exit code {rc}). Check your network connection.")
    target = _git_default_remote_branch(repo_dir)
    if not target:
        raise RuntimeError(f"Could not detect origin's default branch (master/main) for {label}.")
    _append_module_log(f"Updating {label} to origin/{target}…")
    rc_ff = _run_module_cmd(["git", "-C", repo_dir, "merge", "--ff-only", f"origin/{target}"], cwd=repo_dir, timeout=timeout)
    if rc_ff != 0:
        _append_module_log(f"Release commit is not a direct ancestor of origin/{target}; switching detached HEAD to origin/{target}…")
        rc_co = _run_module_cmd(["git", "-C", repo_dir, "checkout", "--detach", f"origin/{target}"], cwd=repo_dir, timeout=timeout)
        if rc_co != 0:
            raise RuntimeError(f"Could not switch {label} to origin/{target} (exit code {rc_co}).")
    rc_log, head_line = _git_capture(["git", "-C", repo_dir, "log", "-1", "--oneline"], repo_dir)
    if rc_log == 0 and head_line:
        _append_module_log(f"Now at {head_line}")


def _run_module_cmd(argv, cwd, timeout=420):
    proc = subprocess.Popen(
        argv,
        cwd=cwd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        creationflags=NOWIN if os.name == "nt" else 0,
    )
    deadline = time.monotonic() + timeout
    if proc.stdout is not None:
        for line in proc.stdout:
            _append_module_log(line)
            if time.monotonic() > deadline:
                proc.kill()
                raise RuntimeError("Installer timed out.")
    rc = proc.wait(timeout=max(1, int(deadline - time.monotonic())))
    return rc


def install_comfy_module(module_id):
    mod_id = str(module_id or "").strip()
    spec = _COMFY_MODULE_CATALOG.get(mod_id)
    if not spec:
        raise ValueError("Unknown ComfyUI module.")
    if not comfy_module_lock.acquire(blocking=False):
        raise ValueError("Another ComfyUI module install is already running. Wait for it to finish.")
    try:
        disc = discover_comfyui(force=False, check_running=False)
        sel = disc.get("selected") or {}
        install_dir = sel.get("installDir") or ""
        if not install_dir or not os.path.isdir(install_dir):
            raise ValueError("ComfyUI folder was not found on this PC.")
        variant = sel.get("variant") or ""
        launcher_id = disc.get("launcherId") or ""
        py_exe = _comfy_module_py_exe(install_dir, variant, launcher_id)
        accel = _probe_comfy_accel(sel, launcher_id, force=False)
        cuda_ok = bool(accel.get("cudaOnlySupported", True))
        ck_ok = cuda_ok or bool(accel.get("isRoCM"))
        if spec["requires"] == "cuda" and not cuda_ok:
            raise ValueError(f"{spec['name']} requires an NVIDIA CUDA GPU.")
        if spec["requires"] == "cuda_or_rocm" and not ck_ok:
            raise ValueError(f"{spec['name']} requires an NVIDIA CUDA or AMD ROCm GPU.")
        kind = spec["kind"]
        if kind in ("git", "update_comfy") and shutil.which("git") is None:
            raise ValueError("Git is not installed or not on PATH.")
        if kind in ("pip", "py_dev_headers") and not py_exe:
            raise ValueError("Could not locate ComfyUI's Python executable.")
        if kind == "py_dev_headers" and not _comfy_py_dev_status(py_exe).get("needed"):
            raise ValueError("This fix is only needed for Windows ComfyUI Portable (embedded Python).")
        if kind == "update_comfy" and not os.path.isdir(os.path.join(install_dir, ".git")):
            raise ValueError("This ComfyUI folder is not a git clone. Update it with your ComfyUI updater.")

        job = {
            "running": True,
            "moduleId": mod_id,
            "name": spec["name"],
            "state": "installing",
            "error": "",
            "logTail": [f"Starting install: {spec['name']}…"],
            "startedAt": time.time(),
            "finishedAt": 0.0,
        }
        with comfy_lock:
            comfy_state["module_install_job"] = job
    except Exception:
        comfy_module_lock.release()
        raise

    def worker():
        err_msg = ""
        try:
            if kind == "git":
                custom_root = os.path.realpath(os.path.join(install_dir, "custom_nodes"))
                os.makedirs(custom_root, exist_ok=True)
                dst_raw = os.path.join(custom_root, spec["folder"])
                if os.path.islink(dst_raw):
                    raise RuntimeError("Destination custom_nodes path is a symlink; refusing to modify.")
                dst_real = os.path.realpath(dst_raw)
                if not dst_real.startswith(custom_root + os.sep):
                    raise RuntimeError("Destination path escaped custom_nodes.")
                if os.path.isdir(os.path.join(dst_real, ".git")):
                    _git_update_repo(dst_real, spec["folder"], timeout=180)
                else:
                    if os.path.exists(dst_real):
                        raise RuntimeError(f"{spec['folder']} already exists without .git — remove or update it manually.")
                    _append_module_log(f"Cloning {spec['repoUrl']}…")
                    rc = _run_module_cmd(["git", "clone", "--depth", "1", spec["repoUrl"], dst_real], cwd=custom_root, timeout=240)
                    if rc != 0:
                        raise RuntimeError(f"git clone failed (exit code {rc}).")
                req_path = os.path.join(dst_real, "requirements.txt")
                if py_exe and os.path.isfile(req_path):
                    _append_module_log("Installing Python requirements…")
                    rc = _run_module_cmd([py_exe, "-m", "pip", "install", "--no-warn-script-location", "-r", req_path], cwd=dst_real, timeout=420)
                    if rc != 0:
                        raise RuntimeError(f"pip requirements install failed (exit code {rc}).")
            elif kind == "pip":
                argv = [py_exe, "-m", "pip", "install", "--no-warn-script-location", *spec["pipArgs"]]
                _append_module_log(f"Installing {' '.join(spec['pipArgs'])}…")
                rc = _run_module_cmd(argv, cwd=install_dir, timeout=600)
                if rc != 0:
                    raise RuntimeError(f"pip install failed (exit code {rc}). Check the log output above.")
                if mod_id in ("triton", "sageattention") and os.name == "nt":
                    py_dev = _comfy_py_dev_status(py_exe)
                    if py_dev.get("needed") and not py_dev.get("ready"):
                        _append_module_log("Checking Windows embedded Python headers/libs for Triton tcc.exe…")
                        try:
                            _install_windows_py_dev_headers(py_exe)
                        except Exception as he:
                            _append_module_log(f"Warning: could not auto-install Python headers ({he}). Run 'Triton / SageAttention Python Headers' later.")
                    _sync_triton_python_lib(py_exe)
                    tp = _probe_triton_cuda_utils(py_exe, force=True)
                    if tp.get("checked"):
                        if tp.get("ok"):
                            _append_module_log("Verified: Triton CudaUtils compiled cleanly for SageAttention.")
                        else:
                            _append_module_log(f"Triton preflight warning ({tp.get('reason')}): {tp.get('detail')}")
            elif kind == "py_dev_headers":
                _install_windows_py_dev_headers(py_exe)
                tp = _probe_triton_cuda_utils(py_exe, force=True)
                if tp.get("checked"):
                    if tp.get("ok"):
                        _append_module_log("Verified: Triton CudaUtils compiled cleanly for SageAttention.")
                    else:
                        _append_module_log(f"Triton check still failed ({tp.get('reason')}): {tp.get('detail')}. Try updating Triton in ComfyUI Modules.")
            elif kind == "update_comfy":
                _git_update_repo(install_dir, "ComfyUI core", timeout=240)
                req_path = os.path.join(install_dir, "requirements.txt")
                if py_exe and os.path.isfile(req_path):
                    _append_module_log("Syncing ComfyUI requirements…")
                    rc = _run_module_cmd([py_exe, "-m", "pip", "install", "--no-warn-script-location", "-r", req_path], cwd=install_dir, timeout=420)
                    if rc != 0:
                        raise RuntimeError(f"pip requirements sync failed (exit code {rc}).")
            _append_module_log(f"Done! Restart ComfyUI to load {spec['name']}.")
            with comfy_lock:
                comfy_state["accel_cache"] = None
                comfy_state["object_info_cache"] = None
                comfy_state["node_schema_cache"] = {}
                comfy_state["triton_probe_cache"] = {}
                comfy_state["modules_need_restart"] = True
        except Exception as e:
            err_msg = str(e)
            _append_module_log(f"Error: {err_msg}")
        finally:
            with comfy_lock:
                j = comfy_state.get("module_install_job")
                if isinstance(j, dict):
                    j["running"] = False
                    j["state"] = "error" if err_msg else "done"
                    j["error"] = err_msg
                    j["finishedAt"] = time.time()
            comfy_module_lock.release()

    threading.Thread(target=worker, daemon=True).start()
    return {"ok": True, "started": True, "job": dict(job)}



def _probe_comfy_packages_fast(py_exe, mods):
    """Check site-packages directly on disk (<1ms) to avoid spawning a Python subprocess during startup."""
    py_dir = os.path.dirname(os.path.realpath(py_exe))
    roots = [py_dir, os.path.dirname(py_dir)]
    sp_dirs = []
    seen_sp = set()
    for r in roots:
        for rel in (("Lib", "site-packages"), ("lib", "site-packages")):
            cand = os.path.join(r, *rel)
            if os.path.isdir(cand):
                rp = os.path.realpath(cand).lower()
                if rp not in seen_sp:
                    seen_sp.add(rp)
                    sp_dirs.append(cand)
        for lib_name in ("lib", "lib64"):
            lib_dir = os.path.join(r, lib_name)
            if not os.path.isdir(lib_dir):
                continue
            try:
                for entry in os.scandir(lib_dir):
                    if entry.is_dir() and entry.name.startswith("python"):
                        for sub in ("site-packages", "dist-packages"):
                            cand = os.path.join(entry.path, sub)
                            if os.path.isdir(cand):
                                rp = os.path.realpath(cand).lower()
                                if rp not in seen_sp:
                                    seen_sp.add(rp)
                                    sp_dirs.append(cand)
            except OSError:
                pass
    if not sp_dirs:
        return None
    found = {m: False for m in mods}
    prefixes = {m: (m.lower(), m.lower().replace("_", "-")) for m in mods}
    for sp in sp_dirs:
        try:
            with os.scandir(sp) as it:
                for entry in it:
                    name = entry.name.lower()
                    for m, (p_us, p_hy) in prefixes.items():
                        if found[m]:
                            continue
                        if (
                            name == p_us
                            or name == f"{p_us}.py"
                            or name.startswith(f"{p_us}.cp")
                            or name.startswith(f"{p_us}.") and name.endswith((".pyd", ".so"))
                            or (name.endswith(".dist-info") and (name.startswith(f"{p_us}-") or name.startswith(f"{p_hy}-")))
                        ):
                            found[m] = True
        except OSError:
            pass
    return found


def _probe_comfy_accel(sel=None, launcher_id="", system_stats=None, force=False):
    """Lightweight cached probe of ComfyUI's Python attention packages, CLI flags, and Blackwell/cu130 readiness."""
    if sel is None:
        disc = discover_comfyui(force=False, check_running=False)
        sel = disc.get("selected")
        launcher_id = launcher_id or disc.get("launcherId") or ""
    install_dir = (sel or {}).get("installDir") or ""
    variant = (sel or {}).get("variant") or ""
    key = f"{os.path.realpath(install_dir).lower() if install_dir else ''}|{launcher_id}"
    now = time.monotonic()
    base = None
    with comfy_lock:
        if not force and comfy_state.get("accel_cache") and comfy_state.get("accel_cache_key") == key and (now - float(comfy_state.get("accel_cache_at") or 0.0)) < 300.0:
            base = dict(comfy_state["accel_cache"])
    if base is None:
        installed = {
            "sageattention": False,
            "flash_attn": False,
            "comfy_kitchen": False,
            "triton": False,
            "nunchaku": False,
            "xformers": False,
        }
        flags = {
            "sage": False,
            "flash": False,
            "ck": False,
            "triton_backend": False,
        }
        if install_dir and os.path.isdir(install_dir):
            launcher = _detect_comfy_launcher(install_dir, variant, launcher_id)
            py_exe = ""
            if launcher:
                if launcher.get("kind") == "python":
                    py_exe = launcher.get("exe") or ""
                elif launcher.get("kind") == "bat":
                    py_exe = _find_embedded_python(launcher.get("cwd") or install_dir) or ""
            if py_exe and os.path.isfile(py_exe):
                mods = list(installed.keys())
                fast_found = None if force else _probe_comfy_packages_fast(py_exe, mods)
                if fast_found is not None:
                    installed.update(fast_found)
                else:
                    probe_code = (
                        "import importlib.util, json; "
                        "mods = ['sageattention','flash_attn','comfy_kitchen','triton','nunchaku','xformers']; "
                        "out = {'mods': {m: importlib.util.find_spec(m) is not None for m in mods}}; "
                        "print(json.dumps(out))"
                    )
                    try:
                        rp = subprocess.run([py_exe, "-c", probe_code], capture_output=True, text=True, errors="replace", timeout=8, creationflags=NOWIN)
                        if rp.returncode == 0 and rp.stdout.strip():
                            parsed = json.loads(rp.stdout.strip().splitlines()[-1])
                            for k, v in (parsed.get("mods") or {}).items():
                                if k in installed:
                                    installed[k] = bool(v)
                    except Exception:
                        pass
            try:
                cli_args_py = os.path.join(os.path.realpath(install_dir), "comfy", "cli_args.py")
                if os.path.isfile(cli_args_py):
                    with open(cli_args_py, "r", encoding="utf-8", errors="replace") as f:
                        txt = f.read()
                    flags["sage"] = "--use-sage-attention" in txt
                    flags["flash"] = "--use-flash-attention" in txt
                    flags["ck"] = "--use-ck-attention" in txt
                    flags["triton_backend"] = "--enable-triton-backend" in txt
                    flags["fast"] = '"--fast"' in txt or "'--fast'" in txt or "--fast " in txt
                    flags["disable_auto_launch"] = "--disable-auto-launch" in txt
            except Exception:
                pass
        py_dev_info = {"needed": False, "ready": True}
        triton_probe = {"checked": False, "ok": True, "reason": "", "detail": ""}
        if install_dir and os.path.isdir(install_dir):
            launcher_probe = _detect_comfy_launcher(install_dir, variant, launcher_id)
            py_probe = launcher_probe["exe"] if (launcher_probe and launcher_probe.get("kind") == "python") else _find_embedded_python(install_dir)
            if py_probe and os.path.isfile(py_probe):
                py_dev_info = _comfy_py_dev_status(py_probe)
                if os.name == "nt" and (installed.get("sageattention") or installed.get("triton")):
                    triton_probe = _probe_triton_cuda_utils(py_probe, force=force)
        base = {
            "installedBackends": installed,
            "supportedFlags": flags,
            "pyDev": {
                "needed": bool(py_dev_info.get("needed")),
                "ready": bool(py_dev_info.get("ready", True)),
                "hasInclude": bool(py_dev_info.get("hasInclude", True)),
                "hasLib": bool(py_dev_info.get("hasLib", True)),
                "hasTritonLib": bool(py_dev_info.get("hasTritonLib", True)),
                "libName": py_dev_info.get("libName", ""),
                "version": f"{py_dev_info['major']}.{py_dev_info['minor']}" if py_dev_info.get("major") else "",
            },
            "tritonProbe": triton_probe,
        }
        with comfy_lock:
            comfy_state["accel_cache"] = dict(base)
            comfy_state["accel_cache_key"] = key
            comfy_state["accel_cache_at"] = now

    out = dict(base)
    out["installedBackends"] = dict(base["installedBackends"])
    out["supportedFlags"] = dict(base["supportedFlags"])
    st = system_stats if isinstance(system_stats, dict) else {}
    sys_info = st.get("system") or {}
    devs = st.get("devices") or []
    pt_live = str(sys_info.get("pytorch_version") or "")
    dev0 = devs[0] if devs else {}
    gpu_name = str(dev0.get("name") or "")
    dev_type = str(dev0.get("type") or "").lower()
    vram_total = int(dev0.get("vram_total") or 0)
    cuda_match = re.search(r"\+cu(\d+)", pt_live, re.I)
    cuda_tag = f"cu{cuda_match.group(1)}" if cuda_match else ""
    is_cu130 = bool(cuda_match and int(cuda_match.group(1)) >= 130)
    is_rocm = bool(re.search(r"\+rocm|hip", pt_live, re.I))
    is_xpu = bool(dev_type == "xpu" or re.search(r"\+xpu|\bintel\b|\barc\b", f"{pt_live} {gpu_name}", re.I))
    is_mps = bool(dev_type == "mps" or re.search(r"\bmps\b|apple\s*m\d", gpu_name, re.I) or (not devs and sys.platform == "darwin"))
    is_dml = bool(dev_type in ("privateuseone", "directml") or "directml" in gpu_name.lower())
    is_amd = bool(is_rocm or is_dml or re.search(r"\bamd\b|\bradeon\b|\brx\s*\d", gpu_name, re.I))
    is_cpu = bool(dev_type == "cpu" or re.search(r"\+cpu\b", pt_live, re.I) or (bool(devs) and "cpu" in gpu_name.lower() and not (is_amd or is_xpu or is_mps)))
    is_blackwell = bool(re.search(r"rtx\s*50\d\d|blackwell|gb20\d|b100|b200|rtx\s*pro\s*6000", gpu_name, re.I))
    is_ada = bool(re.search(r"rtx\s*40\d\d|\bl40s?\b|\bl4\b", gpu_name, re.I))
    is_ampere_turing = bool(re.search(r"rtx\s*[23]\d\d\d|gtx\s*16\d\d|a100|a10|a40|t4", gpu_name, re.I))
    is_nvidia = bool((dev_type == "cuda" and not is_rocm) or is_blackwell or is_ada or is_ampere_turing or re.search(r"nvidia|geforce|quadro|tesla|rtx|gtx", gpu_name, re.I) or cuda_match)
    if is_nvidia:
        vendor = "nvidia"
    elif is_amd:
        vendor = "amd"
    elif is_xpu:
        vendor = "intel"
    elif is_mps:
        vendor = "apple"
    elif is_cpu:
        vendor = "cpu"
    else:
        vendor = "unknown"
    nvfp4_ready = bool(is_blackwell and is_cu130)
    inst = out["installedBackends"]
    flg = out["supportedFlags"]
    py_dev = out.get("pyDev") or {}
    tp = out.get("tritonProbe") or {}
    sage_blocked = bool((py_dev.get("needed") and not py_dev.get("ready", True)) or (tp.get("checked") and not tp.get("ok", True)))
    # Pick the safest, fastest attention backend for this hardware
    if vendor == "nvidia":
        if inst.get("sageattention") and flg.get("sage") and not sage_blocked:
            rec = "sage"
        elif inst.get("comfy_kitchen") and flg.get("ck"):
            rec = "ck"
        elif inst.get("flash_attn") and flg.get("flash"):
            rec = "flash"
        else:
            rec = "default"
    elif vendor == "amd" and is_rocm:
        # Comfy Kitchen has a native HIP/ROCm backend; avoid CUDA-only Sage/Flash by default
        rec = "ck" if (inst.get("comfy_kitchen") and flg.get("ck")) else "default"
    elif vendor in ("amd", "intel", "apple", "cpu"):
        rec = "default"
    else:
        # Before ComfyUI connects and reports device info, only auto-pick if installed
        if inst.get("sageattention") and flg.get("sage") and not sage_blocked:
            rec = "sage"
        elif inst.get("comfy_kitchen") and flg.get("ck"):
            rec = "ck"
        elif inst.get("flash_attn") and flg.get("flash"):
            rec = "flash"
        else:
            rec = "default"
    warnings = []
    tips = []
    if py_dev.get("needed") and not py_dev.get("ready", True) and (inst.get("sageattention") or inst.get("triton")):
        ver_lbl = f"Python {py_dev.get('version')}" if py_dev.get("version") else "embedded Python"
        lib_lbl = py_dev.get("libName") or "python3XX.lib"
        warnings.append(
            f"ComfyUI Portable ({ver_lbl}) is missing Include/Python.h or {lib_lbl} — SageAttention skipped so generation stays fast. "
            "Open ComfyUI Modules and click Fix on 'Triton / SageAttention Python Headers'."
        )
    elif tp.get("checked") and not tp.get("ok", True) and (inst.get("sageattention") or inst.get("triton")):
        if tp.get("reason") == "long_path":
            warnings.append(
                "Triton tcc.exe failed on a Windows \\\\?\\ path — SageAttention skipped so generation stays fast. "
                "Open ComfyUI Modules and click Update on 'Triton' (or use Default/CK attention)."
            )
        else:
            warnings.append(
                "Triton / SageAttention failed its compiler check — SageAttention skipped so ComfyUI won't stall retrying tcc.exe. "
                "Open ComfyUI Modules and Update Triton + SageAttention."
            )
    if is_blackwell and cuda_tag and not is_cu130:
        warnings.append(f"RTX 50-series GPU detected on PyTorch {cuda_tag}. Upgrade ComfyUI to PyTorch cu130 for native NVFP4 (~2x faster than FP8).")
    if is_blackwell and inst.get("xformers"):
        warnings.append("xFormers is installed — avoid updating it on RTX 50-series so it doesn't downgrade PyTorch away from cu130.")
    if is_ada:
        tips.append("RTX 40-series: best speed uses FP8/INT8 models + SageAttention + ForecastCache.")
    elif is_ampere_turing:
        tips.append("RTX 20/30-series: best speed uses INT8/FP16 models + SageAttention + ForecastCache (no native NVFP4).")
    elif vendor == "amd" and is_rocm:
        tips.append("AMD ROCm: Comfy Kitchen (CK) or SDPA + ForecastCache gives the best speedup.")
    elif vendor == "amd" and is_dml:
        tips.append("AMD DirectML: use SDPA + ForecastCache + Fast Tiny VAE (CUDA/Triton flags skipped).")
    elif vendor == "intel":
        tips.append("Intel Arc/XPU: use SDPA + ForecastCache + Fast Tiny VAE (CUDA/Triton flags skipped).")
    elif vendor == "apple":
        tips.append("Apple Silicon (MPS): use SDPA + ForecastCache + Fast Tiny VAE (CUDA/Triton flags skipped).")
    elif vendor == "cpu":
        tips.append("CPU mode: enable ForecastCache + Fast Tiny VAE and use small/distilled models.")
    if 0 < vram_total <= 6.5 * (1024 ** 3):
        tips.append("Low VRAM (≤6 GB): turn on Fast Tiny VAE + ForecastCache to avoid slow offloading.")
    out.update({
        "vendor": vendor,
        "isRoCM": is_rocm,
        "isDirectML": is_dml,
        "isXPU": is_xpu,
        "isMPS": is_mps,
        "isCPU": is_cpu,
        "cudaOnlySupported": vendor in ("nvidia", "unknown"),
        "pytorchVersion": pt_live,
        "cudaTag": cuda_tag,
        "isCu130": is_cu130,
        "isBlackwell": is_blackwell,
        "isAda": is_ada,
        "isAmpereTuring": is_ampere_turing,
        "nvfp4Ready": nvfp4_ready,
        "gpuName": gpu_name,
        "recommendedBackend": rec,
        "warning": " ".join(warnings),
        "tip": " ".join(tips),
    })
    return out


def start_comfyui(wait_secs=2, launcher_id="", extra_args=""):
    import shlex
    disc = discover_comfyui(force=False, check_running=False)
    port = disc.get("port") or 8188
    if disc.get("selected"):
        try:
            _install_comfy_nodes(disc["selected"]["installDir"])
        except OSError as e:
            print(f"Could not add the fast image engine to ComfyUI: {e}", flush=True)
    if _check_comfy_http(port, timeout=1.0) is not None:
        return {"ok": True, "alreadyRunning": True, "startedBySL": bool(comfy_state["started_by_sl"]), "url": _comfy_base_url(port)}
    with comfy_lock:
        existing_proc = comfy_state.get("proc")
    if existing_proc is not None and existing_proc.poll() is None:
        wait_limit = max(0, min(60, int(wait_secs if wait_secs is not None else 2)))
        deadline = time.monotonic() + wait_limit
        while time.monotonic() < deadline:
            if existing_proc.poll() is not None:
                break
            if _check_comfy_http(port, timeout=0.6) is not None:
                return {"ok": True, "started": True, "startedBySL": True, "url": _comfy_base_url(port), "pid": existing_proc.pid}
            time.sleep(0.15)
        if existing_proc.poll() is None:
            return {"ok": True, "starting": True, "alreadyStarting": True, "startedBySL": True, "url": _comfy_base_url(port), "pid": existing_proc.pid}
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
        with comfy_lock:
            comfy_state["detected_port"] = port
    raw_extra = str(extra_args if extra_args != "" else cfg.get("comfyExtraArgs") or "").strip()
    extra_tokens = shlex.split(raw_extra, posix=(os.name != "nt")) if (raw_extra and len(raw_extra) <= 400 and "\x00" not in raw_extra) else []
    launch_desc = launcher["label"]
    accel = _probe_comfy_accel(sel, chosen_id)
    flg = accel.get("supportedFlags") or {}
    inst = accel.get("installedBackends") or {}
    use_auto = bool(cfg.get("comfyAutoAttention"))
    use_sage = bool(cfg.get("comfySageAttention"))
    use_ck = bool(cfg.get("comfyKitchenAttention"))
    use_triton = bool(cfg.get("comfyTritonAttention"))
    use_flash = bool(cfg.get("comfyFlashAttention"))
    use_fast = bool(cfg.get("comfyFastMode"))
    cuda_ok = bool(accel.get("cudaOnlySupported", True))
    allow_ck = cuda_ok or bool(accel.get("isRoCM"))
    if use_auto:
        chosen_backend = accel.get("recommendedBackend") or "default"
    elif use_sage and cuda_ok and (flg.get("sage") or not any(flg.values())):
        chosen_backend = "sage"
    elif use_ck and allow_ck and flg.get("ck") and (inst.get("comfy_kitchen") or not any(inst.values())):
        chosen_backend = "ck"
    elif use_flash and cuda_ok and (flg.get("flash") or not any(flg.values())):
        chosen_backend = "flash"
    else:
        chosen_backend = "default"

    py_for_env = (
        _find_embedded_python(launcher["cwd"])
        if launcher["kind"] == "bat"
        else (launcher.get("exe") if launcher["kind"] == "python" else "")
    )
    py_dev_warn = ""
    if os.name == "nt" and py_for_env and os.path.isfile(py_for_env):
        _sync_triton_python_lib(py_for_env)
        if chosen_backend == "sage" or use_triton or (use_auto and inst.get("sageattention")):
            py_dev = _comfy_py_dev_status(py_for_env)
            if py_dev.get("needed") and (not py_dev.get("hasInclude") or not py_dev.get("hasLib")):
                try:
                    _install_windows_py_dev_headers(py_for_env)
                    with comfy_lock:
                        comfy_state["accel_cache"] = None
                        comfy_state["triton_probe_cache"] = {}
                except Exception as he:
                    py_dev_warn = f"[SL Multitasker] Auto-fix for embedded Python headers failed: {he}\n"
            tp = _probe_triton_cuda_utils(py_for_env)
            if tp.get("checked") and not tp.get("ok", True):
                if chosen_backend == "sage" or (use_auto and inst.get("sageattention")):
                    fallback_backend = (
                        "ck" if (allow_ck and flg.get("ck") and inst.get("comfy_kitchen"))
                        else "flash" if (cuda_ok and flg.get("flash") and inst.get("flash_attn"))
                        else "default"
                    )
                    py_dev_warn += (
                        f"[SL Multitasker] Triton tcc.exe preflight failed ({tp.get('reason')}: {tp.get('detail')}); "
                        f"switching from SageAttention to {fallback_backend} so generation won't stall.\n"
                    )
                    chosen_backend = fallback_backend
                if use_triton:
                    use_triton = False
                    py_dev_warn += "[SL Multitasker] Disabled --enable-triton-backend because Triton compiler check failed.\n"
            elif tp.get("checked") and tp.get("ok") and use_auto and inst.get("sageattention") and cuda_ok and flg.get("sage"):
                chosen_backend = "sage"

    attn_flags = []
    if chosen_backend == "sage":
        attn_flags.append("--use-sage-attention")
    elif chosen_backend == "ck":
        attn_flags.append("--use-ck-attention")
    elif chosen_backend == "flash":
        attn_flags.append("--use-flash-attention")
    if use_triton and (cuda_ok or bool(accel.get("isRoCM"))) and flg.get("triton_backend"):
        attn_flags.append("--enable-triton-backend")
    if flg.get("disable_auto_launch", True):
        attn_flags.append("--disable-auto-launch")
    if use_fast and cuda_ok and flg.get("fast"):
        attn_flags.append("--fast")
    if launcher["kind"] == "bat":
        emb_py = _find_embedded_python(launcher["cwd"])
        main_py = os.path.join(os.path.realpath(sel["installDir"]), "main.py")
        if emb_py and os.path.isfile(main_py):
            bat_flags = _extract_bat_launch_args(launcher["exe"])
            cmd = [os.path.realpath(emb_py), "-s", main_py, "--listen", "127.0.0.1", "--port", str(port)]
            cmd.extend(bat_flags)
            lower_existing = {x.lower() for x in cmd + extra_tokens}
            for af in attn_flags:
                if af not in lower_existing:
                    cmd.append(af)
            cmd.extend(extra_tokens)
            launch_desc = f"{launcher['label']} via embedded Python"
        else:
            cmd = ["cmd.exe", "/d", "/c", launcher["exe"]]
    elif launcher["kind"] == "python":
        cmd = [launcher["exe"]]
        if launcher.get("embedded"):
            cmd.append("-s")
        cmd.extend([launcher["script"], "--listen", "127.0.0.1", "--port", str(port)])
        if launcher.get("embedded") and "--windows-standalone-build" not in [x.lower() for x in extra_tokens]:
            cmd.append("--windows-standalone-build")
        lower_existing = {x.lower() for x in cmd + extra_tokens}
        for af in attn_flags:
            if af not in lower_existing:
                cmd.append(af)
        cmd.extend(extra_tokens)
    else:
        cmd = [launcher["exe"]]
    flags = NOWIN if os.name == "nt" else 0
    env = _triton_probe_env(py_for_env)
    if use_triton:
        env["TORCH_COMPILE_DISABLE"] = "0"
    log_fp = open(COMFY_LOG, "a", encoding="utf-8", errors="replace")
    try:
        log_fp.write(f"\n--- SL Multitasker starting ComfyUI via {launch_desc} on port {port} ({time.strftime('%Y-%m-%d %H:%M:%S')}) ---\n")
        if py_dev_warn:
            log_fp.write(py_dev_warn)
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
        comfy_state["last_error"] = ""
        comfy_state["last_scan_at"] = 0.0
        comfy_state["object_info_cache"] = None
        comfy_state["quick_preview_cache"] = None
        comfy_state["modules_need_restart"] = False
    wait_limit = max(0, min(60, int(wait_secs if wait_secs is not None else 2)))
    deadline = time.monotonic() + max(0.35, float(wait_limit))
    while time.monotonic() < deadline:
        rc = proc.poll()
        if rc is not None:
            tail = _last_comfy_log_line()
            msg = f"ComfyUI exited early (code {rc})." + (f" {tail}" if tail else " Open Startup Log for details.")
            with comfy_lock:
                comfy_state["proc"] = None
                comfy_state["started_by_sl"] = False
                comfy_state["last_error"] = msg
            raise RuntimeError(msg)
        if _check_comfy_http(port, timeout=0.6) is not None:
            return {"ok": True, "started": True, "startedBySL": True, "launcherId": launcher["id"], "url": _comfy_base_url(port), "pid": proc.pid, "attentionBackend": chosen_backend}
        time.sleep(0.15)
    return {"ok": True, "starting": True, "startedBySL": True, "launcherId": launcher["id"], "url": _comfy_base_url(port), "pid": proc.pid, "attentionBackend": chosen_backend}


def stop_comfyui():
    with comfy_lock:
        proc = comfy_state.get("proc")
        owned = comfy_state.get("started_by_sl")
        comfy_state["proc"] = None
        comfy_state["started_by_sl"] = False
        comfy_state["last_scan_at"] = 0.0
        comfy_state["object_info_cache"] = None
        comfy_state["quick_preview_cache"] = None
        comfy_state["accel_cache"] = None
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


def _format_comfy_http_error(err):
    """Extract ComfyUI's human-readable validation error details from an HTTPError response."""
    raw = ""
    try:
        raw = err.read(16384).decode("utf-8", errors="replace")
    except Exception:
        raw = ""
    if not raw.strip():
        return str(err)
    try:
        data = json.loads(raw)
    except Exception:
        snippet = re.sub(r"\s+", " ", raw).strip()[:280]
        return f"ComfyUI HTTP {err.code}: {snippet}" if snippet else str(err)
    parts = []
    top_err = data.get("error") if isinstance(data, dict) else None
    if isinstance(top_err, dict):
        msg = str(top_err.get("message") or "").strip()
        det = str(top_err.get("details") or "").strip()
        if msg and det and det not in msg:
            parts.append(f"{msg} ({det})")
        elif msg or det:
            parts.append(msg or det)
    elif isinstance(top_err, str) and top_err.strip():
        parts.append(top_err.strip())
    node_errors = data.get("node_errors") if isinstance(data, dict) else None
    if isinstance(node_errors, dict):
        for nid, ninfo in list(node_errors.items())[:4]:
            if not isinstance(ninfo, dict):
                continue
            cls = str(ninfo.get("class_type") or f"Node {nid}").strip()
            for e in (ninfo.get("errors") or [])[:2]:
                if not isinstance(e, dict):
                    continue
                em = str(e.get("message") or "").strip()
                ed = str(e.get("details") or "").strip()
                if em and ed and ed not in em:
                    parts.append(f"{cls}: {em} — {ed}")
                elif em or ed:
                    parts.append(f"{cls}: {em or ed}")
    if parts:
        return "ComfyUI rejected workflow: " + " | ".join(parts)[:600]
    return str(err)


class _ComfyValidationError(ValueError):
    def __init__(self, message, status_code=400, data=None):
        super().__init__(message)
        self.status_code = int(status_code or 400)
        self.data = data if isinstance(data, dict) else None


def _comfy_json(method, path, payload=None, timeout=10):
    if not path.startswith("/"):
        raise ValueError("Invalid ComfyUI path")
    url = _comfy_base_url() + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(url, data=data, headers=headers, method=method)
    try:
        with _LOCAL_OPENER.open(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace") or "{}")
    except HTTPError as err:
        raw = ""
        try:
            raw = err.read(32768).decode("utf-8", errors="replace")
        except Exception:
            raw = ""
        parsed = None
        if raw.strip():
            try:
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    parsed = obj
            except Exception:
                parsed = None
        replay = HTTPError(err.url, err.code, err.msg, err.hdrs, io.BytesIO(raw.encode("utf-8", errors="replace")))
        detail = _format_comfy_http_error(replay)
        code = int(getattr(err, "code", 0) or 0)
        if 400 <= code < 500:
            raise _ComfyValidationError(detail, code, parsed) from err
        raise RuntimeError(detail) from err


def comfy_status(lite=False):
    disc = discover_comfyui(force=False, check_running=False)
    off = disc.get("offlineModels") or {}
    ad_scan = disc.get("adetailerModels") or {}
    port = _effective_comfy_port()
    base = _comfy_base_url(port)
    detailer_nodes = {
        "FaceDetailer": False,
        "UltralyticsDetectorProvider": False,
        "SAMLoader": False,
        "DetailerForEach": False,
        "ImageScale": False,
        "ImageScaleBy": False,
        "LatentUpscaleBy": False,
        "TeaCache": False,
        "MagCache": False,
        "EasyCache": False,
        "ForecastCache": False,
        "ApplyFBCacheOnModel": False,
        "SeedVR2VideoUpscaler": False,
        "SeedVR2LoadDiTModel": False,
        "TextEncodeAceStepAudio1.5": False,
        "SaveAudioMP3": False,
        "SaveAudio": False,
        "TextEncodeQwenImageEdit": False,
        "installedPacks": list(ad_scan.get("installedPacks") or []),
    }
    installed_nodes = {}
    out = {
        "reachable": False,
        "starting": False,
        "lastError": "",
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
        "clipVisions": list(off.get("clip_vision") or []),
        "animateDiffModels": list(off.get("animatediff_models") or []),
        "ultralyticsDetectors": list(ad_scan.get("all") or []),
        "ultralyticsBbox": list(ad_scan.get("bbox") or []),
        "ultralyticsSegm": list(ad_scan.get("segm") or []),
        "samModels": list(ad_scan.get("sams") or []),
        "adetailerOther": list(ad_scan.get("other") or []),
        "detailerNodes": detailer_nodes,
        "installedNodes": installed_nodes,
        "fastEngine": False,
        "turbo": False,
        "samplers": [],
        "schedulers": [],
        "offline": True,
        "startedBySL": bool(comfy_state["started_by_sl"]),
    }
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.15):
            pass
        st = _comfy_json("GET", "/system_stats", timeout=2.5 if lite else 4)
        out["reachable"] = True
        out["offline"] = False
        with comfy_lock:
            comfy_state["last_error"] = ""
        devs = st.get("devices") or []
        if devs:
            out["vramFree"] = int(devs[0].get("vram_free") or 0)
            out["vramTotal"] = int(devs[0].get("vram_total") or 0)
        if lite:
            return out
    except Exception:
        with comfy_lock:
            proc = comfy_state.get("proc")
            last_err = str(comfy_state.get("last_error") or "")
        if proc is not None:
            rc = proc.poll()
            if rc is None:
                out["starting"] = True
                out["bootPid"] = proc.pid
                if lite:
                    out["logCue"] = _last_comfy_log_line()
            else:
                tail = _last_comfy_log_line()
                err = last_err or (f"ComfyUI exited early (code {rc})." + (f" {tail}" if tail else ""))
                with comfy_lock:
                    comfy_state["proc"] = None
                    comfy_state["started_by_sl"] = False
                    comfy_state["last_error"] = err
                out["exited"] = True
                out["exitCode"] = rc
                out["lastError"] = err
        elif last_err:
            out["lastError"] = last_err
        return out
    node_map = (
        ("CheckpointLoaderSimple", "ckpt_name", "checkpoints"),
        ("UNETLoader", "unet_name", "unetModels"),
        ("CLIPLoader", "clip_name", "clipModels"),
        ("LoraLoader", "lora_name", "loras"),
        ("VAELoader", "vae_name", "vaes"),
        ("ControlNetLoader", "control_net_name", "controlnets"),
        ("UpscaleModelLoader", "model_name", "upscaleModels"),
        ("UltralyticsDetectorProvider", "model_name", "ultralyticsDetectors"),
        ("SAMLoader", "model_name", "samModels"),
    )
    probes = (
        "FaceDetailer", "DetailerForEach", "ImageScale", "ImageScaleBy", "LatentUpscaleBy",
        "TeaCache", "MagCache", "EasyCache", "ForecastCache", "ApplyFBCacheOnModel",
        "SeedVR2VideoUpscaler", "SeedVR2LoadDiTModel", "SeedVR2LoadVAEModel",
        "TextEncodeAceStepAudio1.5", "SaveAudioMP3", "SaveAudio", "TextEncodeQwenImageEdit",
    )

    wanted = [n[0] for n in node_map] + [*probes, "SLRelaySampler", "SLRelayTurbo", "SLQuickPreview", "KSampler"]
    with comfy_lock:
        oi_cache = comfy_state.get("object_info_cache")
        oi_port = comfy_state.get("object_info_port")
        oi_at = float(comfy_state.get("object_info_at") or 0.0)
    use_cached_oi = isinstance(oi_cache, dict) and oi_port == port and (time.monotonic() - oi_at) < 60.0

    def _fetch_queue():
        try:
            return _comfy_json("GET", "/queue", timeout=2)
        except Exception:
            return {}

    if use_cached_oi:
        q = _fetch_queue()
        info = oi_cache
    else:
        tls = threading.local()
        conns = []
        conns_lock = threading.Lock()

        def object_info(node_cls):
            path = f"/object_info/{quote(node_cls, safe='')}"
            for attempt in range(2):
                conn = getattr(tls, "conn", None)
                try:
                    if conn is None:
                        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2.5)
                        tls.conn = conn
                        with conns_lock:
                            conns.append(conn)
                    conn.request("GET", path, headers={"Connection": "keep-alive"})
                    resp = conn.getresponse()
                    raw = resp.read()
                    if resp.status == 200:
                        return json.loads(raw.decode("utf-8", errors="replace") or "{}")
                    return {}
                except Exception:
                    try:
                        if conn is not None:
                            conn.close()
                    except Exception:
                        pass
                    tls.conn = None
                    if attempt == 1:
                        return {}
            return {}

        # Fetch /queue concurrently with all /object_info/* probes to cut handshake time.
        try:
            with ThreadPoolExecutor(9) as pool:
                q_fut = pool.submit(_fetch_queue)
                info = dict(zip(wanted, pool.map(object_info, wanted)))
                q = q_fut.result()
        finally:
            for c in conns:
                try:
                    c.close()
                except Exception:
                    pass
        with comfy_lock:
            comfy_state["object_info_cache"] = info
            comfy_state["object_info_port"] = port
            comfy_state["object_info_at"] = time.monotonic()
            comfy_state["quick_preview_cache"] = (port, "SLQuickPreview" in info.get("SLQuickPreview", {}), time.monotonic())
    qr = q.get("queue_running") or []
    qp = q.get("queue_pending") or []
    out["queueRunning"] = len(qr)
    out["queuePending"] = len(qp)
    out["queueItems"] = {
        "running": [{"number": it[0], "promptId": str(it[1])} for it in qr if isinstance(it, list) and len(it) >= 2],
        "pending": [{"number": it[0], "promptId": str(it[1])} for it in qp if isinstance(it, list) and len(it) >= 2],
    }
    for node_cls, field, key in node_map:
        try:
            oi = info[node_cls]
            node_info = oi.get(node_cls)
            if node_cls in detailer_nodes and isinstance(node_info, dict):
                detailer_nodes[node_cls] = True
            if isinstance(node_info, dict):
                installed_nodes[node_cls] = True
            req_in = (node_info or {}).get("input", {}).get("required", {})
            if node_cls == "CLIPLoader":
                ctypes = req_in.get("type", [[]])[0]
                if isinstance(ctypes, list) and ctypes:
                    out["clipTypes"] = [str(x) for x in ctypes if x]
            vals = req_in.get(field, [[]])[0]
            if isinstance(vals, list) and vals:
                if key in ("ultralyticsDetectors", "clipModels", "unetModels"):
                    # Merge disk-scanned + live provider lists cleanly
                    merged = list(vals)
                    seen_m = {str(v).lower() for v in merged}
                    extra = (ad_scan.get("all") or []) if key == "ultralyticsDetectors" else out.get(key, [])
                    for dv in extra:
                        if str(dv).lower() not in seen_m:
                            seen_m.add(str(dv).lower())
                            merged.append(dv)
                    out[key] = merged
                    if key == "ultralyticsDetectors":
                        out["ultralyticsBbox"] = [v for v in vals if str(v).lower().startswith("bbox/") or ("segm/" not in str(v).lower() and "-seg" not in str(v).lower())]
                        out["ultralyticsSegm"] = [v for v in vals if str(v).lower().startswith("segm/") or "-seg" in str(v).lower()]
                else:
                    out[key] = vals
        except Exception:
            pass
    for probe_cls in probes:
        has_it = isinstance(info[probe_cls].get(probe_cls), dict)
        installed_nodes[probe_cls] = has_it
        if probe_cls in detailer_nodes:
            detailer_nodes[probe_cls] = has_it
    out["fastEngine"] = "SLRelaySampler" in info["SLRelaySampler"]
    out["turbo"] = "SLRelayTurbo" in info["SLRelayTurbo"]
    try:
        ks = info["KSampler"]
        req_in = ks.get("KSampler", {}).get("input", {}).get("required", {})
        samplers = req_in.get("sampler_name", [[]])[0]
        schedulers = req_in.get("scheduler", [[]])[0]
        if isinstance(samplers, list):
            out["samplers"] = samplers
        if isinstance(schedulers, list):
            out["schedulers"] = schedulers
    except Exception:
        pass
    try:
        out["accel"] = _probe_comfy_accel(disc.get("selected"), disc.get("launcherId") or "", system_stats=st)
    except Exception:
        pass
    return out


_COMFY_NODE_LABELS = {
    "CheckpointLoaderSimple": "Loading checkpoint",
    "CheckpointLoader": "Loading checkpoint",
    "UNETLoader": "Loading diffusion model",
    "DiffusionModelLoader": "Loading diffusion model",
    "VAELoader": "Loading VAE",
    "LoraLoader": "Loading LoRA",
    "LoraLoaderModelOnly": "Loading LoRA",
    "CLIPLoader": "Loading text encoder",
    "DualCLIPLoader": "Loading text encoders",
    "CLIPSetLastLayer": "Applying CLIP skip",
    "CLIPTextEncode": "Encoding prompt",
    "CLIPTextEncodeSDXL": "Encoding SDXL prompt",
    "EmptyLatentImage": "Creating latent canvas",
    "EmptySD3LatentImage": "Creating SD3 latent canvas",
    "LoadImage": "Loading image",
    "VAEEncode": "Encoding image to latent",
    "VAEEncodeForInpaint": "Encoding mask for inpaint",
    "ControlNetLoader": "Loading ControlNet",
    "ControlNetApply": "Applying ControlNet",
    "ControlNetApplyAdvanced": "Applying ControlNet",
    "KSampler": "Sampling",
    "KSamplerAdvanced": "Sampling",
    "SLRelaySampler": "Sampling (fast)",
    "SLRelayTurbo": "Drawing (Turbo)",
    "SLQuickPreview": "Preparing preview",
    "SamplerCustom": "Sampling",
    "SamplerCustomAdvanced": "Sampling",
    "VAEDecode": "Decoding latent image (VAE)",
    "VAEDecodeTiled": "Decoding tiled latent (VAE)",
    "UpscaleModelLoader": "Loading upscale model",
    "ImageUpscaleWithModel": "Upscaling image",
    "ImageScale": "Resizing image",
    "ImageScaleBy": "Resizing image",
    "LatentUpscaleBy": "Upscaling latent",
    "UltralyticsDetectorProvider": "Loading ADetailer detector",
    "SAMLoader": "Loading SAM model",
    "FaceDetailer": "Running ADetailer pass",
    "FaceDetailerPipe": "Running ADetailer pass",
    "DetailerForEach": "Running detailer pass",
    "BboxDetectorSEGS": "Detecting regions (BBox)",
    "SegmDetectorSEGS": "Detecting regions (Segm)",
    "SaveImage": "Saving output image",
    "PreviewImage": "Preparing preview",
    "CLIPVisionLoader": "Loading CLIP Vision encoder",
    "CLIPVisionEncode": "Encoding start frame features",
    "WanImageToVideo": "Preparing Wan Image-to-Video latent",
    "EmptyHunyuanLatentVideo": "Creating Wan video latent canvas",
    "LTXVImgToVideo": "Preparing LTX-Video start frame",
    "LTXVConditioning": "Setting LTX frame timing",
    "LTXVScheduler": "Scheduling LTX-Video sigma curve",
    "EmptyLTXVLatentVideo": "Creating LTX latent canvas",
    "LTXVLatentUpsampler": "Making the video larger",
    "LTXVAudioVAEDecode": "Making the sound",
    "Wan22ImageToVideoLatent": "Preparing the first frame",
    "ImageOnlyCheckpointLoader": "Loading SVD checkpoint",
    "SVD_img2vid_Conditioning": "Conditioning SVD video motion",
    "LoadBackgroundRemovalModel": "Loading background remover",
    "RemoveBackground": "Cutting out the subject",
    "Pixal3DConditioning": "Looking at the picture",
    "Trellis2Conditioning": "Looking at the picture",
    "VaeDecodeStructureTrellis2": "Building the rough shape",
    "Trellis2UpsampleStage": "Adding detail",
    "VaeDecodeShapeTrellis": "Building the surface",
    "VaeDecodeTextureTrellis": "Building the colours",
    "RemeshMesh": "Cleaning up the surface",
    "DecimateMesh": "Reducing the number of faces",
    "UnwrapMesh": "Unfolding the surface for textures",
    "BakeTextureFromVoxel": "Painting the textures",
    "BakeNormalMapFromMesh": "Keeping the fine detail",
    "SaveGLB": "Saving the 3D model",
    "VideoLinearCFGGuidance": "Applying video CFG guidance",
    "ADE_LoadAnimateDiffModel": "Loading AnimateDiff motion module",
    "ADE_AnimateDiffLoaderGen1": "Applying AnimateDiff motion",
    "UnetLoaderGGUF": "Loading quantized GGUF diffusion model",
    "CLIPLoaderGGUF": "Loading GGUF text encoder",
    "CreateVideo": "Assembling video frames",
    "SaveVideo": "Encoding & saving video",
    "SaveAnimatedWEBP": "Encoding animated WebP",
    "SaveAnimatedPNG": "Encoding animated PNG",
    "VHS_VideoCombine": "Combining frames to video",
    "TeaCache": "Applying TeaCache speedup",
    "MagCache": "Applying MagCache speedup",
    "EasyCache": "Applying EasyCache speedup",
    "ForecastCache": "Applying ForecastCache speedup",
    "ApplyFBCacheOnModel": "Applying WaveSpeed first-block cache",
    "SeedVR2LoadDiTModel": "Loading SeedVR2 DiT upscaler",
    "SeedVR2LoadVAEModel": "Loading SeedVR2 VAE",
    "SeedVR2VideoUpscaler": "Upscaling detail with SeedVR2",
    "TextEncodeAceStepAudio1.5": "Encoding music lyrics & tags",
    "EmptyAceStepLatentAudio": "Creating music audio latent",
    "VAEDecodeAudio": "Decoding audio waveform",
    "SaveAudioMP3": "Encoding & saving MP3 music",
    "SaveAudio": "Saving lossless WAV music",
    "TextEncodeQwenImageEdit": "Encoding Qwen reference edit",
}
_COMFY_SAMPLER_NODES = ("KSampler", "KSamplerAdvanced", "SLRelaySampler", "SLRelayTurbo", "SamplerCustom", "SamplerCustomAdvanced")


def _describe_workflow_nodes(workflow):
    out = {}
    if not isinstance(workflow, dict):
        return out
    for nid, node in workflow.items():
        if not isinstance(node, dict):
            continue
        cls = str(node.get("class_type") or "").strip()
        inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
        label = _COMFY_NODE_LABELS.get(cls) or (re.sub(r"([a-z])([A-Z])", r"\1 \2", cls) if cls else "Running step")
        detail = ""
        for k in ("ckpt_name", "lora_name", "vae_name", "control_net_name", "model_name", "unet_name", "clip_name", "clip_name1", "sampler_name"):
            val = inputs.get(k)
            if isinstance(val, str) and val.strip():
                detail = os.path.basename(val.strip().replace("\\", "/"))[:60]
                break
        if not detail and isinstance(inputs.get("steps"), (int, float)):
            detail = f"{int(inputs['steps'])} steps"
        out[str(nid)] = {"classType": cls, "label": label, "detail": detail}
    return out


def _ws_read_exact(sock, buf, n):
    while len(buf) < n:
        chunk = sock.recv(max(4096, n - len(buf)))
        if not chunk:
            raise EOFError("WebSocket closed")
        buf.extend(chunk)
    out = bytes(buf[:n])
    del buf[:n]
    return out


def _ws_send_frame(sock, opcode, payload=b""):
    mask = os.urandom(4)
    plen = len(payload)
    hdr = bytearray([0x80 | (opcode & 0x0F)])
    if plen < 126:
        hdr.append(0x80 | plen)
    elif plen < 65536:
        hdr.append(0x80 | 126)
        hdr.extend(struct.pack("!H", plen))
    else:
        hdr.append(0x80 | 127)
        hdr.extend(struct.pack("!Q", plen))
    hdr.extend(mask)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    sock.sendall(bytes(hdr) + masked)


def _handle_comfy_ws_event(ev):
    if not isinstance(ev, dict):
        return
    etype = ev.get("type")
    data = ev.get("data") if isinstance(ev.get("data"), dict) else {}
    pid = str(data.get("prompt_id") or "").strip()
    now = time.monotonic()

    with comfy_lock:
        jobs_map = comfy_state["jobs"]
        if not pid and etype in ("progress", "executing"):
            node_hint = str(data.get("node") or "")
            candidates = [j for j in jobs_map.values() if not j.get("done")]
            if node_hint:
                for j in reversed(candidates):
                    if node_hint in j.get("nodes", {}):
                        pid = j["promptId"]
                        break
            if not pid and candidates:
                pid = candidates[-1]["promptId"]
        job = jobs_map.get(pid)
        if not job:
            return
        if etype == "execution_start":
            job["phase"] = "executing"
            job["startedAt"] = now
            job["executedNodes"] = []
            job["step"] = 0
            job["maxSteps"] = 0
            job["etaSec"] = None
            job["secPerStep"] = None
            job["nodeLabel"] = "Starting workflow"
        elif etype == "execution_cached":
            cached = [str(x) for x in (data.get("nodes") or [])]
            job["cachedNodes"] = cached
            if cached and not job.get("currentNode"):
                job["nodeLabel"] = f"Reusing {len(cached)} cached node{'s' if len(cached) != 1 else ''}"
        elif etype == "executing":
            raw_node = data.get("node")
            if raw_node is None:
                if job.get("currentNode") and job["currentNode"] not in job["executedNodes"]:
                    job["executedNodes"].append(job["currentNode"])
                job["phase"] = "finishing"
                job["currentNode"] = ""
                job["nodeLabel"] = "Finalizing outputs"
                job["nodeDetail"] = ""
                job["etaSec"] = 0
                job["done"] = True
                if job.get("holdsFiles"):
                    threading.Thread(target=_collect_held_outputs, args=(pid,), daemon=True).start()
            else:
                nid = str(raw_node)
                prev = job.get("currentNode")
                if prev and prev != nid and prev not in job["executedNodes"]:
                    job["executedNodes"].append(prev)
                if prev != nid:
                    job["step"] = 0
                    job["maxSteps"] = 0
                    job["firstStepAt"] = 0.0
                    job["firstStepVal"] = 0
                    job["etaSec"] = None
                    job["secPerStep"] = None
                job["currentNode"] = nid
                info = job.get("nodes", {}).get(nid) or {}
                cls = info.get("classType", "")
                job["currentNodeType"] = cls
                job["nodeLabel"] = info.get("label") or (cls or "Running node")
                job["nodeDetail"] = info.get("detail") or ""
                job["phase"] = "sampling" if cls in _COMFY_SAMPLER_NODES else "executing"
        elif etype == "progress":
            val = int(data.get("value") or 0)
            mx = int(data.get("max") or 0)
            job["step"] = val
            job["maxSteps"] = mx
            if data.get("node"):
                nid = str(data["node"])
                job["currentNode"] = nid
                info = job.get("nodes", {}).get(nid) or {}
                if info:
                    job["currentNodeType"] = info.get("classType", "")
                    job["nodeLabel"] = info.get("label") or "Sampling"
                    job["nodeDetail"] = info.get("detail") or ""
            job["phase"] = "sampling"
            if val >= 1 and mx > 0:
                if not job.get("firstStepAt") or val <= int(job.get("firstStepVal") or 0):
                    job["firstStepAt"] = now
                    job["firstStepVal"] = val
                elif val > int(job.get("firstStepVal") or 0):
                    sec_per_step = (now - job["firstStepAt"]) / max(1, val - job["firstStepVal"])
                    job["secPerStep"] = round(sec_per_step, 2)
                    job["etaSec"] = max(0, int(round((mx - val) * sec_per_step)))
        elif etype == "executed":
            if isinstance(data.get("output"), dict):
                job["outputs"][str(data.get("node"))] = data["output"]
        elif etype == "execution_error":
            job["phase"] = "error"
            job["done"] = True
            err, emeta = _parse_comfy_exec_error(data)
            job["error"] = err
            job["errorNodeId"] = emeta.get("errorNodeId", "")
            job["errorNodeType"] = emeta.get("errorNodeType", "")
            job["errorType"] = emeta.get("errorType", "")
            job["errorCategory"] = emeta.get("errorCategory", "unknown")
            job["autoFixable"] = bool(emeta.get("autoFixable"))
            if emeta.get("errorNodeType"):
                job["nodeLabel"] = f"Error in {emeta['errorNodeType']}"


def _comfy_ws_loop(sock, port, initial_buf):
    buf = bytearray(initial_buf)
    frag_buf = bytearray()
    frag_opcode = 0
    try:
        sock.settimeout(20.0)
        while True:
            try:
                b1, b2 = _ws_read_exact(sock, buf, 2)
            except (TimeoutError, socket.timeout):
                with comfy_lock:
                    if comfy_state.get("ws_port") != port:
                        break
                continue
            fin = (b1 & 0x80) != 0
            opcode = b1 & 0x0F
            masked = (b2 & 0x80) != 0
            length = b2 & 0x7F
            if length == 126:
                length = struct.unpack("!H", _ws_read_exact(sock, buf, 2))[0]
            elif length == 127:
                length = struct.unpack("!Q", _ws_read_exact(sock, buf, 8))[0]
            if length > (4 * 1024 * 1024):
                break
            mask_key = _ws_read_exact(sock, buf, 4) if masked else None
            payload = _ws_read_exact(sock, buf, length) if length else b""
            if mask_key:
                payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))

            if opcode == 0x8:  # Close
                break
            if opcode == 0x9:  # Ping
                try:
                    _ws_send_frame(sock, 0xA, payload[:125])
                except Exception:
                    break
                continue
            if opcode == 0xA:  # Pong
                continue
            if opcode in (0x1, 0x2):
                frag_buf = bytearray(payload)
                frag_opcode = opcode
                if not fin:
                    continue
            elif opcode == 0x0:
                if len(frag_buf) + len(payload) > (4 * 1024 * 1024):
                    break
                frag_buf.extend(payload)
                if not fin:
                    continue
            else:
                continue

            if frag_opcode == 0x1:
                try:
                    text = bytes(frag_buf).decode("utf-8", errors="replace")
                    _handle_comfy_ws_event(json.loads(text))
                except Exception:
                    pass
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass
        with comfy_lock:
            if comfy_state.get("ws_port") == port:
                comfy_state["ws_connected"] = False


def _ensure_comfy_ws(port=None):
    port = int(port or _effective_comfy_port())
    with comfy_lock:
        if comfy_state.get("ws_connected") and comfy_state.get("ws_port") == port:
            return comfy_state["ws_client_id"]
        client_id = comfy_state["ws_client_id"]
    sock = None
    try:
        sock = socket.create_connection(("127.0.0.1", port), timeout=1.5)
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        req_bytes = (
            f"GET /ws?clientId={quote(client_id)} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{port}\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {ws_key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii")
        sock.sendall(req_bytes)
        raw = bytearray()
        while b"\r\n\r\n" not in raw:
            chunk = sock.recv(4096)
            if not chunk or len(raw) > 16384:
                raise EOFError("Invalid WebSocket handshake")
            raw.extend(chunk)
        sep = raw.index(b"\r\n\r\n") + 4
        head = bytes(raw[:sep]).decode("latin-1", errors="replace")
        rest = bytes(raw[sep:])
        status_line = head.splitlines()[0] if head.splitlines() else ""
        if "101" not in status_line:
            raise ValueError(f"WebSocket upgrade failed: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((ws_key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        m_acc = re.search(r"(?im)^Sec-WebSocket-Accept:\s*(\S+)", head)
        if not m_acc or m_acc.group(1).strip() != expected:
            raise ValueError("Invalid Sec-WebSocket-Accept")
        with comfy_lock:
            comfy_state["ws_connected"] = True
            comfy_state["ws_port"] = port
            t = threading.Thread(target=_comfy_ws_loop, args=(sock, port, rest), daemon=True)
            comfy_state["ws_thread"] = t
            t.start()
        return client_id
    except Exception:
        if sock:
            try:
                sock.close()
            except Exception:
                pass
        return client_id


# ---------- unsaved results: nothing lands in ComfyUI's output folder until the user clicks Save ----------
# These nodes can only write to output/. Their files get a unique name, then move to temp/ once the job ends.
_COMFY_HOLD_NODES = {
    "SaveImageAdvanced", "SaveAnimatedWEBP", "SaveAnimatedPNG", "SaveVideo", "SaveWEBM",
}
_HELD_NAME_RE = re.compile(r"slm_unsaved_[0-9a-f]{12}_[^/\\]*")
_comfy_file_lock = threading.Lock()


def _make_outputs_temporary(workflow, preview="PreviewImage"):
    """Return (graph, has_held_files) where media nodes no longer keep files in ComfyUI's output folder."""
    linked = {
        str(v[0]) for node in workflow.values() if isinstance(node, dict) and isinstance(node.get("inputs"), dict)
        for v in node["inputs"].values() if isinstance(v, list) and len(v) == 2
    }
    out, held = {}, False
    for nid, node in workflow.items():
        out[nid] = node
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        cls, inputs = str(node.get("class_type") or ""), node["inputs"]
        if cls in _COMFY_HOLD_NODES:
            out[nid] = {**node, "inputs": {**inputs, "filename_prefix": f"slm_unsaved_{uuid.uuid4().hex[:12]}"}}
            held = True
        elif cls == "VHS_VideoCombine":
            out[nid] = {**node, "inputs": {**inputs, "save_output": False}}
        elif isinstance(inputs.get("images"), list) and (
            cls == "SaveImage"
            # Custom-node image savers, e.g. "Image Saver", "Image Save", "LayerUtility: SaveImagePlus"
            or (re.search(r"image\s*save|save\s*image", cls, re.IGNORECASE) and "websocket" not in cls.lower() and str(nid) not in linked)
        ):
            out[nid] = {**node, "class_type": preview, "inputs": {"images": inputs["images"]}}
    return out, held


def _preview_ends(workflow):
    """Our preview nodes, if the graph ends in nothing else. Prompts that nothing uses don't count, ComfyUI skips them."""
    used = {
        str(v[0]) for n in workflow.values() if isinstance(n, dict) and isinstance(n.get("inputs"), dict)
        for v in n["inputs"].values() if isinstance(v, list) and len(v) == 2
    }
    ends = {str(nid): str(n.get("class_type") or "") for nid, n in workflow.items() if isinstance(n, dict) and str(nid) not in used}
    ends = {nid: cls for nid, cls in ends.items() if cls != "CLIPTextEncode"}
    return list(ends) if all(cls == "SLQuickPreview" for cls in ends.values()) else []


def _comfy_media_dirs():
    """Return ComfyUI's (output, temp) folders, honouring its --*-directory flags, or ("", "") if unknown."""
    stats = _check_comfy_http() or {}
    argv = [str(a) for a in ((stats.get("system") or {}).get("argv") or [])]

    def flag(name):
        for i, a in enumerate(argv):
            if a == name and i + 1 < len(argv):
                return argv[i + 1]
            if a.startswith(name + "="):
                return a.split("=", 1)[1]
        return ""

    base = flag("--base-directory")
    if not base and argv and os.path.isabs(argv[0]):
        base = os.path.dirname(argv[0])
    if not base:
        base = _resolve_comfy_inner_dir(_load_config().get("comfyInstallDir"))
    if not base:
        base = (discover_comfyui(force=False).get("selected") or {}).get("installDir") or ""
    temp_parent = flag("--temp-directory") or base
    out_dir = flag("--output-directory") or (os.path.join(base, "output") if base else "")
    if not (os.path.isabs(out_dir) and os.path.isabs(temp_parent)):
        return "", ""
    return out_dir, os.path.join(temp_parent, "temp")


def _hold_unsaved_file(filename):
    """Move one of our uniquely named files from output/ to temp/. Returns the ComfyUI type it now has."""
    out_dir, temp_dir = _comfy_media_dirs()
    if not out_dir:
        return "output"
    src, dst = os.path.join(out_dir, filename), os.path.join(temp_dir, filename)
    with _comfy_file_lock:
        if os.path.isfile(src):
            try:
                os.makedirs(temp_dir, exist_ok=True)
                try:
                    os.replace(src, dst)
                except OSError:
                    # Other drive, or Windows still has the file open: copy now, a later sweep removes the original
                    part = dst + ".part"
                    shutil.copy2(src, part)
                    os.replace(part, dst)
                    try:
                        os.remove(src)
                    except OSError:
                        pass
            except OSError:
                pass
        return "temp" if os.path.isfile(dst) else "output"


def _sweep_held_files(min_age=600):
    """Clear our held files that a cancelled or interrupted job left in output/."""
    out_dir, _ = _comfy_media_dirs()
    try:
        names = os.listdir(out_dir) if out_dir else []
    except OSError:
        return
    for fn in names:
        if not _HELD_NAME_RE.fullmatch(fn):
            continue
        try:
            stale = time.time() - os.path.getmtime(os.path.join(out_dir, fn)) >= min_age
        except OSError:
            continue
        if stale:
            _hold_unsaved_file(fn)


def _collect_held_outputs(pid):
    """Move a finished job's files even when no browser tab is polling for them."""
    try:
        comfy_history(pid)
    except Exception:
        pass


def comfy_save_output(body):
    """Copy one unsaved result into ComfyUI's output folder. Runs only when the user clicks Save."""
    fn = str(body.get("filename") or "").strip()
    sf = str(body.get("subfolder") or "").strip()
    tp = str(body.get("type") or "temp").strip()
    if tp not in ("temp", "slm") or not _valid_comfy_part(fn, False) or not _valid_comfy_part(sf, True):
        raise ValueError("Invalid media parameters")
    ext = os.path.splitext(fn)[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".avif", ".exr", ".gif", ".apng", ".mp4", ".webm", ".mov", ".mkv"):
        raise ValueError("Unsupported media type")
    out_dir, temp_dir = _comfy_media_dirs()
    if not out_dir:
        raise ValueError("Could not find ComfyUI's output folder. Use Download instead.")
    root = os.path.realpath(SLM_STITCH_DIR if tp == "slm" else temp_dir)
    src = os.path.realpath(os.path.join(root, "" if tp == "slm" else sf, fn))
    if not src.startswith(root + os.sep) or not os.path.isfile(src):
        raise ValueError("This result is gone. ComfyUI clears unsaved results when it restarts.")
    is_video = ext in (".mp4", ".webm", ".mov", ".mkv")
    prefix = "SLM_Video" if is_video else "SLMultitasker"
    with _comfy_file_lock:
        os.makedirs(out_dir, exist_ok=True)
        used = [int(m[1]) for m in (re.match(re.escape(prefix) + r"_(\d+)_", n, re.IGNORECASE) for n in os.listdir(out_dir)) if m]
        name = f"{prefix}_{max(used, default=0) + 1:05}_{ext}"
        dst = os.path.join(out_dir, name)
        part = os.path.join(out_dir, f"slm_unsaved_{uuid.uuid4().hex[:12]}_part{ext}")
        try:
            shutil.copyfile(src, part)
            os.replace(part, dst)
        except OSError as e:
            try:
                os.remove(part)
            except OSError:
                pass
            raise ValueError(f"Could not save to {out_dir}: {e.strerror or e}")
    return {"ok": True, "item": {"filename": name, "subfolder": "", "type": "output"}, "path": dst}


_SPEED_CACHE_NODES = frozenset({
    "ForecastCache",
    "EasyCache",
    "TeaCache",
    "MagCache",
    "ApplyFBCacheOnModel",
})

_PASSTHROUGH_MODIFIER_NODES = _SPEED_CACHE_NODES | frozenset({
    "FreeU",
    "FreeU_V2",
    "PerturbedAttentionGuidance",
    "RescaleCFG",
    "DifferentialDiffusion",
    "ModelSamplingDiscrete",
    "ModelSamplingSD3",
    "ModelSamplingAuraFlow",
    "ModelSamplingFlux",
    "ModelSamplingContinuousEDM",
    "ModelSamplingContinuousV",
    "PatchModelAddDownscale",
    "LoraLoaderModelOnly",
    "LoraLoader",
    "Tomesd",
    "VideoLinearCFGGuidance",
    "ImageSharpen",
    "ImageBlur",
    "CLIPSetLastLayer",
})

_PRIMARY_PASSTHROUGH_INPUTS = (
    "model", "samples", "latent_image", "latent", "images", "image",
    "conditioning", "positive", "clip", "vae", "audio", "video",
)

_LINK_TYPE_NAMES = frozenset({
    "MODEL", "CLIP", "VAE", "CONDITIONING", "LATENT", "IMAGE", "MASK",
    "CONTROL_NET", "STYLE_MODEL", "CLIP_VISION", "CLIP_VISION_OUTPUT",
    "UPSCALE_MODEL", "GLIGEN", "SIGMAS", "NOISE", "SAMPLER", "GUIDER",
    "AUDIO", "VIDEO", "BBOX_DETECTOR", "SEGM_DETECTOR", "SAM_MODEL",
    "SEGS", "DETAILER_PIPE", "BASIC_PIPE", "WAN_VID_EMBEDS", "IPADAPTER",
})

_MISSING_LINK_SENTINEL = object()


def _is_link_ref(val):
    return (
        isinstance(val, list)
        and len(val) == 2
        and isinstance(val[0], str)
        and isinstance(val[1], int)
        and not isinstance(val[1], bool)
    )


def _comfy_get_node_schema(cls_name, port=None):
    name = str(cls_name or "").strip()
    if not name or not re.fullmatch(r"[A-Za-z0-9_.\-]{1,120}", name):
        return None
    eff_port = port if port is not None else _effective_comfy_port()
    now = time.monotonic()
    with comfy_lock:
        cache = comfy_state.setdefault("node_schema_cache", {})
        hit = cache.get((eff_port, name))
        if isinstance(hit, tuple) and len(hit) == 2 and (now - hit[1]) < 120.0:
            return hit[0]
    try:
        data = _comfy_json("GET", f"/object_info/{quote(name)}", timeout=3.0)
        schema = data.get(name) if isinstance(data, dict) else None
        if not isinstance(schema, dict):
            schema = None
    except Exception:
        return None
    with comfy_lock:
        cache = comfy_state.setdefault("node_schema_cache", {})
        if len(cache) > 256:
            cache.clear()
        cache[(eff_port, name)] = (schema, now)
    return schema


def _comfy_prompt_post(payload, timeout=15):
    try:
        res = _comfy_json("POST", "/prompt", payload, timeout=timeout)
        return True, res if isinstance(res, dict) else {}, 200, ""
    except _ComfyValidationError as err:
        return False, err.data, err.status_code, str(err)
    except ValueError as err:
        return False, None, 400, str(err)


def _comfy_input_choices(spec):
    if not isinstance(spec, (list, tuple)) or not spec:
        return None
    first = spec[0]
    opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
    if isinstance(first, list):
        return first
    if first == "COMBO" and isinstance(opts.get("options"), list):
        return opts["options"]
    return None


def _is_passthrough_node(cls_name, node):
    if cls_name in _PASSTHROUGH_MODIFIER_NODES:
        return True
    if cls_name.startswith(("IPAdapter", "LoraLoader", "FreeU", "ModelSampling", "TeaCache", "MagCache", "EasyCache", "ForecastCache", "ApplyFBCache")):
        return True
    return False


def _bypass_comfy_node(workflow, nid, node_errors_only=False):
    node = workflow.get(nid)
    if not isinstance(node, dict):
        return False
    inputs = node.get("inputs") if isinstance(node.get("inputs"), dict) else {}
    cls_name = str(node.get("class_type") or "")
    slot_map = {}
    if cls_name == "LoraLoader":
        if _is_link_ref(inputs.get("model")) and inputs["model"][0] in workflow:
            slot_map[0] = list(inputs["model"])
        if _is_link_ref(inputs.get("clip")) and inputs["clip"][0] in workflow:
            slot_map[1] = list(inputs["clip"])
    else:
        primary = None
        for key in _PRIMARY_PASSTHROUGH_INPUTS:
            val = inputs.get(key)
            if _is_link_ref(val) and val[0] in workflow:
                primary = list(val)
                break
        if primary is None:
            link_vals = [list(v) for v in inputs.values() if _is_link_ref(v) and v[0] in workflow]
            if len(link_vals) == 1:
                primary = link_vals[0]
        if primary is not None:
            slot_map[0] = primary
    if not slot_map:
        return False
    # Ensure every consumer referencing nid maps to a valid replacement slot.
    refs = []
    for oid, onode in workflow.items():
        if oid == nid or not isinstance(onode, dict):
            continue
        oins = onode.get("inputs")
        if not isinstance(oins, dict):
            continue
        for k, v in oins.items():
            if _is_link_ref(v) and v[0] == nid:
                if v[1] not in slot_map:
                    if not node_errors_only:
                        return False
                    refs.append((oins, k, None))
                else:
                    refs.append((oins, k, list(slot_map[v[1]])))
    for oins, k, repl in refs:
        if repl is None:
            oins.pop(k, None)
        else:
            oins[k] = repl
    workflow.pop(nid, None)
    return True


def _snap_numeric(num, opts, is_int):
    mn = opts.get("min")
    mx = opts.get("max")
    step = opts.get("step")
    val = float(num)
    if isinstance(mn, (int, float)):
        val = max(float(mn), val)
    if isinstance(mx, (int, float)):
        val = min(float(mx), val)
    if isinstance(step, (int, float)) and step > 0 and isinstance(mn, (int, float)):
        val = float(mn) + round((val - float(mn)) / float(step)) * float(step)
        if isinstance(mx, (int, float)):
            val = min(float(mx), val)
        val = max(float(mn), val)
    if is_int:
        return int(round(val))
    return round(val, 6)


_SMART_INPUT_DEFAULTS = {
    "max_skip": 2,
    "reuse_threshold": 0.20,
    "start_percent": 0.15,
    "end_percent": 0.95,
    "start": 0.0,
    "end": 1.0,
    "max_consecutive_cache_hits": -1,
    "rel_l1_thresh": 0.25,
    "magcache_thresh": 0.12,
    "retention_ratio": 0.2,
    "start_step": 2,
    "batch_size": 1,
    "steps": 20,
    "cfg": 7.0,
    "denoise": 1.0,
    "seed": 0,
    "tile_size": 512,
    "overlap": 64,
    "temporal_size": 32,
    "temporal_overlap": 8,
    "clip_skip": -2,
    "stop_at_clip_layer": -2,
    "strength_model": 1.0,
    "strength_clip": 1.0,
    "strength": 1.0,
    "fps": 16,
    "crf": 19,
    "quality": 85,
}


def _default_for_comfy_input(spec, input_name):
    if not isinstance(spec, (list, tuple)) or not spec:
        return _SMART_INPUT_DEFAULTS.get(input_name, _MISSING_LINK_SENTINEL)
    first = spec[0]
    opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
    choices = _comfy_input_choices(spec)
    if choices is not None:
        if "default" in opts and opts["default"] in choices:
            return opts["default"]
        return choices[0] if choices else ""
    if "default" in opts and opts["default"] is not None:
        val = opts["default"]
        if first == "INT" and isinstance(val, (int, float)) and not isinstance(val, bool):
            return _snap_numeric(val, opts, True)
        if first == "FLOAT" and isinstance(val, (int, float)) and not isinstance(val, bool):
            return _snap_numeric(val, opts, False)
        return val
    if first == "INT":
        seed_val = _SMART_INPUT_DEFAULTS.get(input_name, 0)
        return _snap_numeric(seed_val, opts, True)
    if first == "FLOAT":
        seed_val = _SMART_INPUT_DEFAULTS.get(input_name, 0.0)
        return _snap_numeric(seed_val, opts, False)
    if first == "BOOLEAN":
        return False
    if first == "STRING":
        return ""
    if isinstance(first, str) and (first.upper() in _LINK_TYPE_NAMES or first.isupper()):
        return _MISSING_LINK_SENTINEL
    if input_name in _SMART_INPUT_DEFAULTS:
        return _SMART_INPUT_DEFAULTS[input_name]
    return _MISSING_LINK_SENTINEL


def _pick_combo_choice(val, choices, opts):
    if not choices:
        return None
    if val in choices:
        return val
    s = str(val or "").strip()
    s_norm = s.replace("\\", "/").lower()
    base_norm = os.path.basename(s_norm)
    for c in choices:
        if str(c).replace("\\", "/").lower() == s_norm:
            return c
    if base_norm:
        for c in choices:
            if os.path.basename(str(c).replace("\\", "/").lower()) == base_norm:
                return c
    alias_map = {
        "cuda": ("cpu", "mps", "auto", "offload_device", "main_device"),
        "euler_a": ("euler_ancestral", "euler"),
        "euler_ancestral": ("euler",),
        "dpmpp_2m_karras": ("dpmpp_2m", "euler"),
        "dpmpp_2m_sde_karras": ("dpmpp_2m_sde", "dpmpp_2m", "euler"),
        "karras": ("normal", "simple"),
        "beta": ("normal", "simple"),
        "sgm_uniform": ("normal", "simple"),
        "fp8_e4m3fn": ("default", "fp8_e4m3fn_fast", "fp16"),
        "fp8_e4m3fn_fast": ("fp8_e4m3fn", "default"),
        "fp8_e5m2": ("default", "fp8_e4m3fn"),
        "webm": ("mp4", "auto"),
        "mp4": ("auto", "webm"),
        "mp3": ("wav", "flac", "auto"),
        "auto": choices[:1],
    }
    for cand in alias_map.get(s_norm, ()):
        for c in choices:
            if str(c).lower() == str(cand).lower():
                return c
    if "default" in opts and opts["default"] in choices:
        return opts["default"]
    return choices[0]


def _coerce_comfy_input_value(val, spec, input_name):
    if _is_link_ref(val):
        return val
    if not isinstance(spec, (list, tuple)) or not spec:
        return val
    first = spec[0]
    opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
    choices = _comfy_input_choices(spec)
    if choices is not None:
        picked = _pick_combo_choice(val, choices, opts)
        return val if picked is None else picked
    if first == "INT":
        try:
            n = float(str(val).strip()) if isinstance(val, str) else float(val)
        except Exception:
            return _default_for_comfy_input(spec, input_name)
        return _snap_numeric(n, opts, True)
    if first == "FLOAT":
        try:
            n = float(str(val).strip()) if isinstance(val, str) else float(val)
        except Exception:
            return _default_for_comfy_input(spec, input_name)
        return _snap_numeric(n, opts, False)
    if first == "BOOLEAN":
        if isinstance(val, bool):
            return val
        if isinstance(val, (int, float)):
            return bool(val)
        return str(val or "").strip().lower() in ("1", "true", "yes", "on")
    if first == "STRING":
        return str("" if val is None else val)
    return val


def _autofix_workflow_from_error(workflow, err_data, port, fixes_out, attempt=0):
    """Repair ComfyUI /prompt validation errors using live /object_info schemas and safe node bypasses."""
    if not isinstance(workflow, dict) or not isinstance(err_data, dict):
        return False
    changed = False

    def note(msg):
        if msg not in fixes_out and len(fixes_out) < 12:
            fixes_out.append(msg)

    # First check top-level error (e.g. missing_node_type on a node not listed in node_errors)
    top_err = err_data.get("error") if isinstance(err_data.get("error"), dict) else {}
    top_type = str(top_err.get("type") or "").strip()
    top_msg = str(top_err.get("message") or "").strip()
    top_extra = top_err.get("extra_info") if isinstance(top_err.get("extra_info"), dict) else {}

    if top_type == "missing_node_type" or "does not exist" in top_msg.lower():
        bad_cls = str(top_extra.get("class_type") or "").strip()
        bad_nid = str(top_extra.get("node_id") or "").strip()
        targets = []
        if bad_nid and bad_nid in workflow:
            targets.append(bad_nid)
        elif bad_cls:
            targets = [nid for nid, n in list(workflow.items()) if isinstance(n, dict) and n.get("class_type") == bad_cls]
        for nid in targets:
            node = workflow.get(nid)
            if not isinstance(node, dict):
                continue
            cls = str(node.get("class_type") or "")
            if cls == "SLQuickPreview":
                node["class_type"] = "PreviewImage"
                note("Replaced SLQuickPreview with PreviewImage")
                changed = True
            elif cls == "PreviewImage":
                node["class_type"] = "SaveImage"
                node.setdefault("inputs", {})["filename_prefix"] = "SLMultitasker"
                note("Replaced PreviewImage with SaveImage")
                changed = True
            elif cls == "VAEDecodeTiled":
                node["class_type"] = "VAEDecode"
                ins = node.get("inputs")
                if isinstance(ins, dict):
                    for k in ("tile_size", "overlap", "temporal_size", "temporal_overlap"):
                        ins.pop(k, None)
                note("Replaced VAEDecodeTiled with VAEDecode")
                changed = True
            elif _is_passthrough_node(cls, node) and _bypass_comfy_node(workflow, nid):
                note(f"Bypassed missing node {cls}")
                changed = True

    # Repair per-node validation errors using live /object_info schema
    node_errors = err_data.get("node_errors") if isinstance(err_data.get("node_errors"), dict) else {}
    for nid, ninfo in list(node_errors.items()):
        nid = str(nid)
        node = workflow.get(nid)
        if not isinstance(node, dict) or not isinstance(ninfo, dict):
            continue
        cls = str(ninfo.get("class_type") or node.get("class_type") or "").strip()
        inputs = node.setdefault("inputs", {})
        if not isinstance(inputs, dict):
            node["inputs"] = {}
            inputs = node["inputs"]
        errors = ninfo.get("errors") if isinstance(ninfo.get("errors"), list) else []

        # On later attempts, if a speed-cache or optional modifier still won't validate, bypass it cleanly.
        if attempt >= 1 and _is_passthrough_node(cls, node) and errors:
            if _bypass_comfy_node(workflow, nid):
                note(f"Bypassed {cls} (incompatible with installed ComfyUI)")
                changed = True
                continue

        schema = _comfy_get_node_schema(cls, port)
        req_map = {}
        opt_map = {}
        if isinstance(schema, dict):
            inp_sec = schema.get("input") if isinstance(schema.get("input"), dict) else {}
            if isinstance(inp_sec.get("required"), dict):
                req_map = inp_sec["required"]
            if isinstance(inp_sec.get("optional"), dict):
                opt_map = inp_sec["optional"]
        all_specs = {**opt_map, **req_map}

        # Sync all known inputs against the node's live schema if available
        if all_specs:
            # 1) Add any missing required inputs (e.g. ForecastCache.max_skip)
            for k, spec in req_map.items():
                if k not in inputs:
                    def_val = _default_for_comfy_input(spec, k)
                    if def_val is not _MISSING_LINK_SENTINEL:
                        inputs[k] = def_val
                        note(f"{cls}: added missing {k}={def_val}")
                        changed = True
            # 2) Strip unknown extra keys that ComfyUI no longer accepts
            for k in list(inputs.keys()):
                if k not in all_specs:
                    inputs.pop(k, None)
                    note(f"{cls}: removed unsupported {k}")
                    changed = True
            # 3) Remove dangling optional links pointing at missing nodes
            for k, val in list(inputs.items()):
                if _is_link_ref(val) and val[0] not in workflow:
                    if k in opt_map:
                        inputs.pop(k, None)
                        note(f"{cls}: removed broken optional link {k}")
                        changed = True
            # 4) Coerce & clamp values matching errors (and proactively all scalar inputs on this node)
            for k, val in list(inputs.items()):
                if _is_link_ref(val) or k not in all_specs:
                    continue
                new_val = _coerce_comfy_input_value(val, all_specs[k], k)
                if new_val != val:
                    inputs[k] = new_val
                    note(f"{cls}: adjusted {k} ({val} → {new_val})")
                    changed = True

        # Handle specific error entries when schema wasn't fetched or couldn't fix alone
        for e in errors:
            if not isinstance(e, dict):
                continue
            etype = str(e.get("type") or "").strip()
            extra = e.get("extra_info") if isinstance(e.get("extra_info"), dict) else {}
            iname = str(extra.get("input_name") or "").strip()
            if etype == "required_input_missing" and iname and iname not in inputs:
                if iname in all_specs:
                    dv = _default_for_comfy_input(all_specs[iname], iname)
                    if dv is not _MISSING_LINK_SENTINEL:
                        inputs[iname] = dv
                        note(f"{cls}: added missing {iname}={dv}")
                        changed = True
                        continue
                elif iname in _SMART_INPUT_DEFAULTS:
                    inputs[iname] = _SMART_INPUT_DEFAULTS[iname]
                    note(f"{cls}: added default {iname}={inputs[iname]}")
                    changed = True
                    continue
                if _is_passthrough_node(cls, node) and _bypass_comfy_node(workflow, nid):
                    note(f"Bypassed {cls} (missing {iname})")
                    changed = True
                    break
            elif etype in ("return_type_mismatch", "invalid_output_slot", "bad_linked_input", "exception_during_inner_validation"):
                if _is_passthrough_node(cls, node) and _bypass_comfy_node(workflow, nid):
                    note(f"Bypassed {cls} ({etype.replace('_', ' ')})")
                    changed = True
                    break
            elif etype == "value_not_in_list" and iname and iname in inputs:
                choices = extra.get("received_value")
                allowed = extra.get("input_config")
                if isinstance(allowed, (list, tuple)):
                    c_list = _comfy_input_choices(allowed)
                    if c_list:
                        opts = allowed[1] if len(allowed) > 1 and isinstance(allowed[1], dict) else {}
                        picked = _pick_combo_choice(inputs[iname], c_list, opts)
                        if picked is not None and picked != inputs[iname]:
                            note(f"{cls}: switched {iname} to {picked}")
                            inputs[iname] = picked
                            changed = True

        # If a speed cache node still has unresolved errors with no schema fix applied, bypass it right away.
        if not changed and cls in _SPEED_CACHE_NODES and _bypass_comfy_node(workflow, nid):
            note(f"Bypassed {cls} (validation failed)")
            changed = True

    # Clean up dangling optional links anywhere in the graph after bypasses
    for nid, node in list(workflow.items()):
        if not isinstance(node, dict) or not isinstance(node.get("inputs"), dict):
            continue
        for k, v in list(node["inputs"].items()):
            if _is_link_ref(v) and v[0] not in workflow:
                schema = _comfy_get_node_schema(node.get("class_type"), port)
                opt = (schema or {}).get("input", {}).get("optional") if isinstance(schema, dict) else None
                if isinstance(opt, dict) and k in opt:
                    node["inputs"].pop(k, None)
                    changed = True

    return changed


def _classify_comfy_error(text, node_type=""):
    low = (text or "").lower()
    nt = str(node_type or "")
    if "interrupt" in low or "cancelled" in low or "canceled" in low:
        return "interrupted", False
    if any(w in low for w in ("out of memory", "oom", "allocation on device", "cuda error: memory", "not enough memory", "could not allocate")):
        return "oom", True
    if nt in _SPEED_CACHE_NODES or any(w in low for w in ("forecastcache", "easycache", "teacache", "magcache", "fbcache", "applyfbcache", "max_skip")):
        return "cache", True
    if any(w in low for w in ("sageattention", "sage_attn", "flash_attn", "flashattention", "xformers", "triton", "sdpa", "torch.compile", "inductor", "dynamo")):
        return "attention", True
    if any(w in low for w in ("expected scalar type", "same dtype", "float8", "fp8", "bfloat16", "half", "cublas", "cudnn", "not implemented for")):
        return "dtype", True
    if any(w in low for w in ("sizes of tensors must match", "expected size", "shape", "dimension", "mismatch", "channel", "mat1 and mat2")):
        return "shape", True
    if any(w in low for w in ("nan", "inf", "probability tensor", "contains either inf")):
        return "nan", True
    if any(w in low for w in ("filenotfounderror", "no such file", "safetensors", "could not load checkpoint", "missing file")):
        return "missing_file", False
    if any(w in low for w in ("does not exist", "missing_node_type", "unknown node")):
        return "missing_node", True
    if _is_passthrough_node(nt, {}) or nt in ("SLRelaySampler", "SLRelayTurbo", "VAEDecode", "VAEDecodeTiled", "SLQuickPreview"):
        return "node_crash", True
    return "unknown", bool(nt)


def _parse_comfy_exec_error(messages_or_data):
    """Extract structured error info from ComfyUI's /history status.messages or WS execution_error payload."""
    info = {}
    if isinstance(messages_or_data, dict):
        info = messages_or_data
    elif isinstance(messages_or_data, list):
        for item in reversed(messages_or_data):
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                ev, payload = str(item[0] or ""), item[1]
                if ev == "execution_error" and isinstance(payload, dict):
                    info = payload
                    break
                if ev == "execution_interrupted" and not info:
                    info = {"exception_message": "Generation interrupted.", "exception_type": "Interrupted"}
        if not info and messages_or_data:
            return str(messages_or_data[-1])[:500], {
                "errorNodeId": "",
                "errorNodeType": "",
                "errorType": "",
                "errorCategory": "unknown",
                "autoFixable": False,
            }
    node_id = str(info.get("node_id") or "").strip()
    node_type = str(info.get("node_type") or "").strip()
    exc_type = str(info.get("exception_type") or "").strip()
    exc_msg = re.sub(r"\s+", " ", str(info.get("exception_message") or "")).strip()
    if not exc_msg:
        exc_msg = exc_type or "ComfyUI generation failed"
    cat, fixable = _classify_comfy_error(f"{exc_type} {exc_msg}", node_type)
    label = f"{node_type}: {exc_msg}" if node_type and node_type.lower() not in exc_msg.lower() else exc_msg
    return label[:500], {
        "errorNodeId": node_id,
        "errorNodeType": node_type,
        "errorType": exc_type,
        "errorCategory": cat,
        "autoFixable": fixable,
    }


def comfy_generate(body):
    workflow = body.get("prompt")
    if not isinstance(workflow, dict) or not workflow:
        raise ValueError("Missing ComfyUI workflow graph")
    workflow = json.loads(json.dumps(workflow))
    port = _effective_comfy_port()
    with comfy_lock:
        qp = comfy_state.get("quick_preview_cache")
    if isinstance(qp, tuple) and len(qp) == 3 and qp[0] == port and (time.monotonic() - qp[2]) < 120.0:
        quick = bool(qp[1])
    else:
        try:
            # Our own preview node writes large PNGs much faster.
            quick = "SLQuickPreview" in _comfy_json("GET", "/object_info/SLQuickPreview", timeout=1.5)
        except Exception:
            quick = False
        with comfy_lock:
            comfy_state["quick_preview_cache"] = (port, quick, time.monotonic())
    workflow, holds_files = _make_outputs_temporary(workflow, "SLQuickPreview" if quick else "PreviewImage")
    if holds_files:
        _sweep_held_files()
    client_id = _ensure_comfy_ws(port)
    auto_fix = bool(_load_config().get("comfyAutoFixErrors", True))
    fixes_log = []
    seen_sigs = set()
    res = None
    last_err = ""
    for attempt in range(7):
        sig = json.dumps(workflow, sort_keys=True)
        seen_sigs.add(sig)
        ok, data, status_code, err_msg = _comfy_prompt_post({"prompt": workflow, "client_id": client_id}, timeout=15)
        if ok:
            res = data if isinstance(data, dict) else {}
            break
        last_err = err_msg or "ComfyUI rejected workflow"
        if not auto_fix or not (400 <= status_code < 500) or attempt >= 6:
            if 400 <= status_code < 500:
                raise ValueError(last_err)
            raise RuntimeError(last_err)
        fixed = _autofix_workflow_from_error(workflow, data or {}, port, fixes_log, attempt=attempt)
        if not fixed:
            raise ValueError(last_err)
        if json.dumps(workflow, sort_keys=True) in seen_sigs:
            raise ValueError(last_err)
    if res is None:
        raise ValueError(last_err or "ComfyUI rejected workflow")
    pid = str(res.get("prompt_id") or "")
    nodes_meta = _describe_workflow_nodes(workflow)
    if pid:
        with comfy_lock:
            jobs_map = comfy_state["jobs"]
            if len(jobs_map) >= 24:
                oldest = list(jobs_map.keys())[:-23]
                for k in oldest:
                    jobs_map.pop(k, None)
            jobs_map[pid] = {
                "promptId": pid,
                "nodes": nodes_meta,
                "holdsFiles": holds_files,
                "lastNodes": [] if holds_files else _preview_ends(workflow),
                "outputs": {},
                "historyAt": 0.0,
                "totalNodes": len(nodes_meta),
                "executedNodes": [],
                "cachedNodes": [],
                "currentNode": "",
                "currentNodeType": "",
                "nodeLabel": "Queued in ComfyUI",
                "nodeDetail": "",
                "phase": "queued",
                "step": 0,
                "maxSteps": 0,
                "firstStepAt": 0.0,
                "firstStepVal": 0,
                "secPerStep": None,
                "etaSec": None,
                "queueNumber": res.get("number"),
                "queuedAt": time.monotonic(),
                "startedAt": 0.0,
                "done": False,
                "error": "",
                "autoFixes": list(fixes_log),
            }
    return {
        "ok": True,
        "promptId": pid,
        "queueNumber": res.get("number"),
        "nodeErrors": res.get("node_errors") or {},
        "wsConnected": bool(comfy_state.get("ws_connected")),
        "autoFixes": fixes_log,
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
        err_msg, emeta = _parse_comfy_exec_error(msgs)
        cfg = _load_config()
        if cfg.get("comfyAutoFixErrors", True) and emeta.get("errorCategory") in ("oom", "cache", "attention", "dtype", "shape", "nan", "node_crash"):
            try:
                _comfy_json("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=5)
            except Exception:
                pass
        return {
            "done": True,
            "images": [],
            "error": err_msg,
            "errorNodeId": emeta.get("errorNodeId", ""),
            "errorNodeType": emeta.get("errorNodeType", ""),
            "errorType": emeta.get("errorType", ""),
            "errorCategory": emeta.get("errorCategory", "unknown"),
            "autoFixable": bool(emeta.get("autoFixable")),
        }
    images = _output_images(entry.get("outputs") or {})
    return {"done": bool(images or status.get("completed")), "images": images, "error": ""}


def _output_images(outputs):
    """The files in ComfyUI's outputs per node, as the page wants them."""
    images = []
    seen_out = set()
    for node_out in outputs.values():
        if not isinstance(node_out, dict):
            continue
        for out_key in ("videos", "gifs", "images", "audio"):
            for im in (node_out.get(out_key) or []):
                if not isinstance(im, dict):
                    continue
                fn, sf, tp = im.get("filename", ""), im.get("subfolder", ""), im.get("type", "output")
                if tp in ("output", "temp", "input") and _valid_comfy_part(fn, False) and _valid_comfy_part(sf, True):
                    dedupe = (tp, sf, fn)
                    if dedupe in seen_out:
                        continue
                    seen_out.add(dedupe)
                    if tp == "output" and not sf and _HELD_NAME_RE.fullmatch(fn):
                        tp = _hold_unsaved_file(fn)
                    ext = os.path.splitext(fn)[1].lower()
                    if ext in (".mp3", ".wav", ".flac", ".ogg") or out_key == "audio":
                        mtype = "audio"
                    elif ext in (".mp4", ".webm", ".mov", ".mkv", ".avi"):
                        mtype = "video"
                    elif out_key == "gifs" or ext in (".gif", ".apng"):
                        mtype = "animated"
                    elif ext == ".webp" and out_key in ("gifs", "videos"):
                        mtype = "animated"
                    else:
                        mtype = "image"
                    images.append({"filename": fn, "subfolder": sf, "type": tp, "mediaType": mtype})
    return images


_VIDEO_NODE_PROBE = (
    "WanImageToVideo",
    "EmptyHunyuanLatentVideo",
    "LTXVImgToVideo",
    "LTXVConditioning",
    "LTXVScheduler",
    "EmptyLTXVLatentVideo",
    "EmptyLatentImage",
    "ImageOnlyCheckpointLoader",
    "SVD_img2vid_Conditioning",
    "VideoLinearCFGGuidance",
    "ADE_LoadAnimateDiffModel",
    "ADE_AnimateDiffLoaderGen1",
    "UNETLoader",
    "UnetLoaderGGUF",
    "CLIPLoader",
    "CLIPLoaderGGUF",
    "DualCLIPLoader",
    "CLIPVisionLoader",
    "CLIPVisionEncode",
    "VAELoader",
    "VAEDecodeTiled",
    "SaveAnimatedWEBP",
    "SaveAnimatedPNG",
    "CreateVideo",
    "SaveVideo",
    "VHS_VideoCombine",
    "LTXVDualCFGGuider",
    "LTXVImgToVideoInplace",
    "LTXVLatentUpsampler",
    "LTXVAudioVAEDecode",
    "Wan22ImageToVideoLatent",
    "TeaCache",
    "MagCache",
    "EasyCache",
    "ForecastCache",
    "ApplyFBCacheOnModel",
    "SeedVR2VideoUpscaler",
    "SeedVR2LoadDiTModel",
    "SeedVR2LoadVAEModel",
    "TextEncodeAceStepAudio1.5",
    "SaveAudioMP3",
    "SaveAudio",
)

# The files of the ready-made video models. The keys are also in VIDEO_DOWNLOADS in studio-comfy-animate.js.
_VIDEO_FILES = {
    "ltxModel": (("diffusion_models", "unet"), r"ltx-2\.5-22b-distilled-transformer"),
    "ltxText": (("text_encoders", "clip"), r"gemma4-12b-with-proj-ltx-2\.5"),
    "ltxVae": (("vae",), r"ltx-2\.5-video-vae"),
    "ltxSound": (("vae",), r"ltx-2\.5-audio-vae"),
    "ltxUpscale": (("latent_upscale_models",), r"ltx-2\.5-latent-spatial-upscaler-x2"),
    "wanModel": (("diffusion_models", "unet"), r"wan2\.2_ti2v_5b_(fp|bf|int8)"),
    "wanTurbo": (("loras",), r"wan22_ti2v_5b_turbo_lora"),
    "wanText": (("text_encoders", "clip"), r"umt5_xxl_(int8|fp|bf)"),
    "wanVae": (("vae",), r"wan2\.2_vae"),
}


def _classify_video_model(rel_path, meta=None):
    """Identify whether a checkpoint/UNet file belongs to a ComfyUI video engine and which tasks it supports."""
    m = meta if isinstance(meta, dict) else {}
    parts = [
        str(rel_path or ""),
        str(m.get("civitaiBase") or ""),
        str(m.get("modelName") or ""),
        str(m.get("versionName") or ""),
        str(m.get("label") or ""),
    ]
    hint = " ".join(p for p in parts if p).replace("\\", "/")
    if not hint.strip():
        return None
    if re.search(r"(?:^|[\\/_\s-])(trellis_?2|pixal3d)(?:$|[\\/_\s.-])", hint, re.I):
        return None
    if re.search(r"wan2\.2[-_ ]?ti2v[-_ ]?5b|ti2v[-_ ]?5b", hint, re.I):
        return {"engine": "wan5b", "tasks": ["t2v", "i2v"]}
    if re.search(r"ltx[-_. ]?(?:2\.[5-9]|v|video|2)|\bltxv\b|\bltx\b|redgraft", hint, re.I):
        return {"engine": "ltxv", "tasks": ["t2v", "i2v"]}
    if re.search(r"\bsvd\b|stable[-_ ]?video", hint, re.I):
        return {"engine": "svd", "tasks": ["i2v"]}
    if re.search(
        r"(?:^|[\\/_\s.-])wan(?:2[._-]?\d)?(?:$|[\\/_\s.-])|wan[-_ ]?video|i2v[-_ ]?(?:a?14b|1\.3b|480|720)|t2v[-_ ]?(?:a?14b|1\.3b|480|720)",
        hint,
        re.I,
    ):
        is_i2v = bool(re.search(r"i2v|img2vid|image[-_ ]?to[-_ ]?video", hint, re.I))
        is_t2v = bool(re.search(r"t2v|txt2vid|text[-_ ]?to[-_ ]?video", hint, re.I))
        if is_i2v and not is_t2v:
            tasks = ["i2v"]
        elif is_t2v and not is_i2v:
            tasks = ["t2v"]
        else:
            tasks = ["t2v", "i2v"]
        return {"engine": "wan", "tasks": tasks}
    if re.search(r"hunyuan[-_ ]?video|cogvideo", hint, re.I):
        return {"engine": "other_video", "tasks": ["t2v", "i2v"]}
    return None


def comfy_video_capabilities():
    """Inspect detected GPU VRAM, local ComfyUI video assets, and installed video nodes."""
    disc = discover_comfyui(force=False)
    off = disc.get("offlineModels") or {}
    g = gpu()
    gpu_name = g["name"] if g else ""
    vram_total = int(g["total"]) if g else 0
    vram_free = int(g["total"] - g["used"]) if g else 0
    if not gpu_name:
        vcs = video_controllers()
        if vcs:
            best = max(vcs, key=lambda x: x["vram"])
            gpu_name = best["name"]
            vram_total = int(best["vram"] or 0)
    ram_total = int(memory()[0] or 0)

    comfy_reachable = False
    installed_nodes = {}
    node_lists = {}
    save_video_formats = []
    try:
        st = _comfy_json("GET", "/system_stats", timeout=2)
        comfy_reachable = True
        devs = st.get("devices") or []
        if devs:
            vram_free = int(devs[0].get("vram_free") or vram_free or 0)
            vram_total = int(devs[0].get("vram_total") or vram_total or 0)
            if not gpu_name:
                gpu_name = str(devs[0].get("name") or "").split(":")[0].strip()
    except Exception:
        pass

    if comfy_reachable:
        try:
            all_oi = _comfy_json("GET", "/object_info", timeout=4)
            if isinstance(all_oi, dict):
                for cls in _VIDEO_NODE_PROBE:
                    installed_nodes[cls] = cls in all_oi
                for cls, field in (
                    ("UNETLoader", "unet_name"),
                    ("UnetLoaderGGUF", "unet_name"),
                    ("CheckpointLoaderSimple", "ckpt_name"),
                    ("CLIPVisionLoader", "clip_name"),
                    ("CLIPLoader", "clip_name"),
                    ("CLIPLoaderGGUF", "clip_name"),
                    ("VAELoader", "vae_name"),
                    ("ADE_LoadAnimateDiffModel", "model_name"),
                ):
                    if cls in all_oi:
                        vals = ((all_oi[cls] or {}).get("input") or {}).get("required", {}).get(field, [[]])
                        if isinstance(vals, list) and vals and isinstance(vals[0], list):
                            node_lists[cls] = list(vals[0])
                sv_fmt = ((all_oi.get("SaveVideo") or {}).get("input") or {}).get("required", {}).get("format", [[]])
                if isinstance(sv_fmt, list) and sv_fmt and isinstance(sv_fmt[0], list):
                    save_video_formats = [str(x).lower() for x in sv_fmt[0] if x]
        except Exception:
            for cls in _VIDEO_NODE_PROBE:
                try:
                    oi = _comfy_json("GET", f"/object_info/{cls}", timeout=1.5)
                    installed_nodes[cls] = cls in oi
                except Exception:
                    installed_nodes[cls] = False

    vram_gb = round(vram_total / (1024 ** 3), 1) if vram_total else 0.0
    if vram_gb >= 15.0:
        tier = "high"
        tier_label = "High VRAM (16+ GB) — Full I2V"
        safe_preset = {"width": 768, "height": 512, "frames": 49, "fps": 16, "steps": 24}
    elif vram_gb >= 10.5:
        tier = "mid"
        tier_label = "Mid VRAM (10–14 GB) — Efficient I2V"
        safe_preset = {"width": 640, "height": 384, "frames": 41, "fps": 16, "steps": 20}
    elif vram_gb >= 5.5:
        tier = "entry"
        tier_label = "Entry VRAM (6–8 GB) — Lightweight I2V"
        safe_preset = {"width": 512, "height": 320, "frames": 25, "fps": 12, "steps": 18}
    else:
        tier = "low"
        tier_label = "Low / CPU VRAM — Instant Motion Recommended"
        safe_preset = {"width": 512, "height": 512, "frames": 16, "fps": 12, "steps": 16}

    def merge_unique(*seqs):
        seen = set()
        out = []
        for s in seqs:
            for it in (s or []):
                k = str(it).strip()
                if k and k.lower() not in seen:
                    seen.add(k.lower())
                    out.append(k)
        return out

    unets = merge_unique(node_lists.get("UNETLoader"), node_lists.get("UnetLoaderGGUF"), off.get("diffusion_models"), off.get("unet"))
    checkpoints = merge_unique(node_lists.get("CheckpointLoaderSimple"), off.get("checkpoints"))
    clip_visions = merge_unique(node_lists.get("CLIPVisionLoader"), off.get("clip_vision"))
    text_encoders = merge_unique(node_lists.get("CLIPLoader"), node_lists.get("CLIPLoaderGGUF"), off.get("text_encoders"), off.get("clip"))
    vaes = merge_unique(node_lists.get("VAELoader"), off.get("vae"))
    ad_models = merge_unique(node_lists.get("ADE_LoadAnimateDiffModel"), off.get("animatediff_models"))

    meta_map = disc.get("modelMeta") or {}
    wan_models = []
    wan_t2v_models = []
    wan_i2v_models = []
    ltxv_models = []
    svd_models = []
    seen_video = set()
    for src_cat, name in [("unet", x) for x in unets] + [("checkpoints", x) for x in checkpoints]:
        low_key = name.lower()
        if low_key in seen_video:
            continue
        meta = (
            meta_map.get(f"{src_cat}:{name}")
            or meta_map.get(f"diffusion_models:{name}")
            or meta_map.get(f"checkpoints:{name}")
            or meta_map.get(f"unet:{name}")
            or {}
        )
        vinfo = _classify_video_model(name, meta)
        if not vinfo:
            continue
        seen_video.add(low_key)
        eng = vinfo["engine"]
        tasks = vinfo["tasks"]
        if eng == "wan":
            wan_models.append(name)
            if "t2v" in tasks:
                wan_t2v_models.append(name)
            if "i2v" in tasks:
                wan_i2v_models.append(name)
        elif eng == "ltxv":
            ltxv_models.append(name)
        elif eng == "svd" and src_cat == "checkpoints":
            svd_models.append(name)
    sd15_ckpts = []
    for ck in checkpoints:
        meta = (meta_map.get(f"checkpoints:{ck}") or {})
        fam = str(meta.get("family") or "").lower()
        if fam == "sd15" or re.search(r"sd[-_ ]?1\.?5|realisticvision|dreamshaper|anything[-_ ]?v|rev[-_ ]?animated", ck, re.I):
            sd15_ckpts.append(ck)

    has_video_saver = bool(installed_nodes.get("SaveAnimatedWEBP") or (installed_nodes.get("CreateVideo") and installed_nodes.get("SaveVideo")) or installed_nodes.get("VHS_VideoCombine"))
    has_ltx_vae = any("ltx" in v.lower() for v in vaes) or any("ltx" in c.lower() for c in checkpoints)
    has_wan_vae = any("wan" in v.lower() for v in vaes)
    has_tiled_vae = bool(installed_nodes.get("VAEDecodeTiled")) if comfy_reachable else True
    has_ffmpeg = bool(shutil.which("ffmpeg"))

    def _in_loader_list(name, lst):
        norm = str(name or "").replace("\\", "/").lower()
        return any(str(x or "").replace("\\", "/").lower() == norm for x in (lst or []))

    gguf_locations = {}
    for cat in ("checkpoints", "diffusion_models", "unet", "text_encoders", "clip"):
        for item in (off.get(cat) or []):
            s = str(item or "").strip()
            if s.lower().endswith(".gguf") and s not in gguf_locations:
                gguf_locations[s] = cat

    loader_lists = {
        "UNETLoader": node_lists.get("UNETLoader") or [],
        "UnetLoaderGGUF": node_lists.get("UnetLoaderGGUF") or [],
        "CheckpointLoaderSimple": node_lists.get("CheckpointLoaderSimple") or [],
        "CLIPLoader": node_lists.get("CLIPLoader") or [],
        "CLIPLoaderGGUF": node_lists.get("CLIPLoaderGGUF") or [],
    }

    has_gguf_node = (not comfy_reachable) or bool(installed_nodes.get("UnetLoaderGGUF"))
    gguf_unet_list = node_lists.get("UnetLoaderGGUF") or []
    def _wan_model_runnable(name):
        if not name.lower().endswith(".gguf"):
            return True
        if not has_gguf_node:
            return False
        if comfy_reachable and not _in_loader_list(name, gguf_unet_list):
            return False
        return True

    wan_i2v_runnable = any(_wan_model_runnable(x) for x in wan_i2v_models)
    wan_t2v_runnable = any(_wan_model_runnable(x) for x in wan_t2v_models)
    unlisted_wan_ggufs = [
        x for x in wan_models
        if comfy_reachable and has_gguf_node and x.lower().endswith(".gguf") and not _in_loader_list(x, gguf_unet_list)
    ]
    unlisted_wan_msg = ""
    if unlisted_wan_ggufs:
        bad = unlisted_wan_ggufs[0]
        loc = gguf_locations.get(bad) or "another folder"
        if loc == "unet":
            unlisted_wan_msg = f"Restart or refresh ComfyUI so UnetLoaderGGUF lists {bad}"
        else:
            unlisted_wan_msg = f"Move {bad} from models/{loc}/ to models/unet/ so UnetLoaderGGUF lists it"
    has_any_model_loader = bool(installed_nodes.get("UNETLoader") or installed_nodes.get("UnetLoaderGGUF") or installed_nodes.get("CheckpointLoaderSimple"))
    wan_i2v_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("WanImageToVideo")) and has_any_model_loader and has_video_saver)
    wan_t2v_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("EmptyHunyuanLatentVideo")) and has_any_model_loader and has_video_saver)
    ltxv_i2v_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("LTXVImgToVideo")) and has_video_saver)
    ltxv_t2v_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("EmptyLTXVLatentVideo")) and has_video_saver)
    svd_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("ImageOnlyCheckpointLoader")) and bool(installed_nodes.get("SVD_img2vid_Conditioning")) and has_video_saver)
    ad_nodes_ok = (not comfy_reachable) or (bool(installed_nodes.get("ADE_LoadAnimateDiffModel") or installed_nodes.get("ADE_AnimateDiffLoaderGen1")) and has_video_saver)

    engines = [
        {
            "id": "ltxv",
            "label": "LTX-Video (Fastest on PC)",
            "modes": ["t2v", "i2v"],
            "minVramGB": 6.0,
            "nodesReady": ltxv_i2v_nodes_ok or ltxv_t2v_nodes_ok,
            "i2vNodesReady": ltxv_i2v_nodes_ok,
            "t2vNodesReady": ltxv_t2v_nodes_ok,
            "modelsReady": bool(ltxv_models and text_encoders and has_ltx_vae),
            "ready": bool((ltxv_i2v_nodes_ok or ltxv_t2v_nodes_ok) and ltxv_models and text_encoders),
            "i2vReady": bool(ltxv_i2v_nodes_ok and ltxv_models and text_encoders),
            "t2vReady": bool(ltxv_t2v_nodes_ok and ltxv_models and text_encoders),
            "models": ltxv_models,
            "i2vModels": ltxv_models,
            "t2vModels": ltxv_models,
            "missing": [
                m for m, cond in (
                    ("LTX-Video checkpoint/UNet (diffusion_models or checkpoints)", bool(ltxv_models)),
                    ("T5-XXL text encoder (text_encoders folder)", bool(text_encoders)),
                    ("ComfyUI LTX-Video nodes (update ComfyUI)", ltxv_i2v_nodes_ok or ltxv_t2v_nodes_ok),
                ) if not cond
            ],
            "searchSource": "hf",
            "searchQuery": "LTX-Video fp8",
            "t2vSearchQuery": "LTX-Video fp8",
            "notes": "Runs fast at 6–12 GB VRAM for both Text-to-Video and Image-to-Video clips.",
        },
        {
            "id": "wan",
            "label": "Wan 2.1 / 2.2 Video (1.3B & 14B)",
            "modes": ["t2v", "i2v"],
            "minVramGB": 6.5,
            "nodesReady": wan_i2v_nodes_ok or wan_t2v_nodes_ok,
            "i2vNodesReady": wan_i2v_nodes_ok,
            "t2vNodesReady": wan_t2v_nodes_ok,
            "modelsReady": bool(wan_models and text_encoders and has_wan_vae),
            "ready": bool(((wan_i2v_nodes_ok and wan_i2v_runnable) or (wan_t2v_nodes_ok and wan_t2v_runnable)) and text_encoders and has_wan_vae),
            "i2vReady": bool(wan_i2v_nodes_ok and wan_i2v_runnable and text_encoders and has_wan_vae),
            "t2vReady": bool(wan_t2v_nodes_ok and wan_t2v_runnable and text_encoders and has_wan_vae),
            "models": wan_models,
            "i2vModels": wan_i2v_models,
            "t2vModels": wan_t2v_models,
            "missing": [
                m for m, cond in (
                    ("Wan video model in diffusion_models or checkpoints (e.g., Wan 2.1/2.2 1.3B or 14B)", bool(wan_models)),
                    ("ComfyUI-GGUF custom node (needed for .gguf Wan models)", has_gguf_node or not any(x.lower().endswith(".gguf") for x in wan_models)),
                    (unlisted_wan_msg, not unlisted_wan_msg or wan_i2v_runnable or wan_t2v_runnable),
                    ("Wan VAE (wan_2.1_vae.safetensors)", has_wan_vae),
                    ("UMT5 text encoder in text_encoders", bool(text_encoders)),
                    ("ComfyUI Wan video nodes (update ComfyUI)", wan_i2v_nodes_ok or wan_t2v_nodes_ok),
                ) if not cond
            ],
            "searchSource": "hf",
            "searchQuery": "Wan2.1 T2V 1.3B",
            "t2vSearchQuery": "Wan2.1 T2V 1.3B",
            "notes": "Wan 2.1 1.3B runs Text-to-Video on ~6–8 GB VRAM; 14B Q4/FP8 gives flagship 12–16+ GB quality.",
        },
        {
            "id": "svd",
            "label": "Stable Video Diffusion (SVD XT · Image-only)",
            "modes": ["i2v"],
            "minVramGB": 8.0,
            "nodesReady": svd_nodes_ok,
            "i2vNodesReady": svd_nodes_ok,
            "t2vNodesReady": False,
            "modelsReady": bool(svd_models),
            "ready": bool(svd_nodes_ok and svd_models),
            "i2vReady": bool(svd_nodes_ok and svd_models),
            "t2vReady": False,
            "models": svd_models,
            "i2vModels": svd_models,
            "t2vModels": [],
            "missing": [
                m for m, cond in (
                    ("svd_xt.safetensors in checkpoints", bool(svd_models)),
                    ("SVD nodes (built into ComfyUI)", svd_nodes_ok),
                ) if not cond
            ],
            "searchSource": "hf",
            "searchQuery": "svd_xt safetensors",
            "t2vSearchQuery": "Wan2.1 T2V 1.3B",
            "notes": "Image-to-Video only—animates directly from your start image (14–25 frames).",
        },
        {
            "id": "animatediff",
            "label": "AnimateDiff (SD 1.5)",
            "modes": ["t2v", "i2v"],
            "minVramGB": 6.0,
            "nodesReady": ad_nodes_ok,
            "i2vNodesReady": ad_nodes_ok,
            "t2vNodesReady": ad_nodes_ok,
            "modelsReady": bool(ad_models and (sd15_ckpts or checkpoints)),
            "ready": bool(ad_nodes_ok and ad_models and (sd15_ckpts or checkpoints)),
            "i2vReady": bool(ad_nodes_ok and ad_models and (sd15_ckpts or checkpoints)),
            "t2vReady": bool(ad_nodes_ok and ad_models and (sd15_ckpts or checkpoints)),
            "models": ad_models,
            "i2vModels": ad_models,
            "t2vModels": ad_models,
            "missing": [
                m for m, cond in (
                    ("AnimateDiff motion module in animatediff_models", bool(ad_models)),
                    ("SD 1.5 checkpoint in checkpoints", bool(sd15_ckpts or checkpoints)),
                    ("ComfyUI-AnimateDiff-Evolved custom node", ad_nodes_ok),
                ) if not cond
            ],
            "searchSource": "github" if not ad_nodes_ok else "hf",
            "searchQuery": "Kosinkadink/ComfyUI-AnimateDiff-Evolved" if not ad_nodes_ok else "mm_sd_v15_v2",
            "t2vSearchQuery": "Kosinkadink/ComfyUI-AnimateDiff-Evolved" if not ad_nodes_ok else "mm_sd_v15_v2",
            "notes": "Lightweight 6–8 GB T2V & I2V using SD 1.5 checkpoints and a ~1.8 GB motion module.",
        },
    ]

    recommended_source = {"source": "hf", "query": "Wan2.1 T2V 1.3B" if tier in ("entry", "mid", "low") else "LTX-Video fp8"}
    recommended_i2v_source = {"source": "hf", "query": "LTX-Video 0.9.5 fp8" if tier in ("entry", "mid", "low") else "Wan2.1 I2V fp8"}
    if not wan_i2v_nodes_ok and not wan_t2v_nodes_ok and not ltxv_i2v_nodes_ok and comfy_reachable:
        recommended_source = {"source": "github", "query": "Comfy-Org/ComfyUI"}
        recommended_i2v_source = recommended_source

    return {
        "ok": True,
        "gpuName": gpu_name or "Unknown GPU",
        "vramTotal": vram_total,
        "vramFree": vram_free,
        "vramGB": vram_gb,
        "ramTotal": ram_total,
        "tier": tier,
        "tierLabel": tier_label,
        "safePreset": safe_preset,
        "comfyReachable": comfy_reachable,
        "hasTiledVae": has_tiled_vae,
        "hasFfmpeg": has_ffmpeg,
        "installedNodes": installed_nodes,
        "loaderLists": loader_lists,
        "ggufLocations": gguf_locations,
        "saveVideoFormats": save_video_formats,
        "videoFiles": _find_model_files(disc, _VIDEO_FILES),
        "localAssets": {
            "wanModels": wan_models,
            "wanT2vModels": wan_t2v_models,
            "wanI2vModels": wan_i2v_models,
            "ltxvModels": ltxv_models,
            "svdModels": svd_models,
            "animateDiffModels": ad_models,
            "allDiffusion": unets,
            "checkpoints": checkpoints,
            "clipVisions": clip_visions,
            "textEncoders": text_encoders,
            "vaes": vaes,
        },
        "engines": engines,
        "recommendedSource": recommended_source,
        "recommendedI2vSource": recommended_i2v_source,
    }


def comfy_stitch_videos(body):
    """Concatenate ordered ComfyUI video segments into one MP4/WebM via FFmpeg when available."""
    import tempfile
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return {"ok": False, "ffmpegAvailable": False, "fallback": "browser"}
    segs = body.get("segments") if isinstance(body, dict) else None
    if not isinstance(segs, list) or len(segs) < 2 or len(segs) > 20:
        raise ValueError("Provide 2 to 20 video segments to stitch")
    fmt = "webm" if str((body or {}).get("format") or "mp4").lower() == "webm" else "mp4"
    fps = max(6, min(60, int((body or {}).get("fps") or 16)))

    os.makedirs(SLM_STITCH_DIR, exist_ok=True)
    # Trim old stitched files over 25 to keep disk lean
    try:
        cached = sorted(
            [os.path.join(SLM_STITCH_DIR, f) for f in os.listdir(SLM_STITCH_DIR)],
            key=lambda p: os.path.getmtime(p),
        )
        for stale in cached[:-25]:
            try:
                os.remove(stale)
            except OSError:
                pass
    except OSError:
        pass

    with tempfile.TemporaryDirectory(prefix="slm_stitch_") as tmp:
        seg_paths = []
        for idx, s in enumerate(segs):
            if not isinstance(s, dict):
                raise ValueError("Invalid segment descriptor")
            fn = str(s.get("filename") or "").strip()
            sf = str(s.get("subfolder") or "").strip()
            tp = str(s.get("type") or "output").strip()
            if tp not in ("output", "temp", "input") or not _valid_comfy_part(fn, False) or not _valid_comfy_part(sf, True):
                raise ValueError("Invalid segment media parameters")
            ext = os.path.splitext(fn)[1].lower()
            if ext not in (".mp4", ".webm", ".mov", ".mkv", ".webp", ".gif", ".apng"):
                raise ValueError("Unsupported segment extension")
            qs = urlencode({"filename": fn, "subfolder": sf, "type": tp})
            dst = os.path.join(tmp, f"seg_{idx:02d}{ext}")
            with _LOCAL_OPENER.open(Request(_comfy_base_url() + "/view?" + qs), timeout=25) as resp:
                with open(dst, "wb") as f:
                    shutil.copyfileobj(resp, f)
            seg_paths.append(dst)

        # Normalize every clip to matching even WxH before concat so mixed aspect ratios/odd sizes never fail
        target_w, target_h = 0, 0
        ffprobe_bin = shutil.which("ffprobe")
        if ffprobe_bin:
            try:
                pr = subprocess.run(
                    [
                        ffprobe_bin, "-v", "error", "-select_streams", "v:0",
                        "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", seg_paths[0],
                    ],
                    capture_output=True, text=True, timeout=10, creationflags=NOWIN,
                )
                pm = re.match(r"(\d+)x(\d+)", (pr.stdout or "").strip())
                if pm:
                    target_w = max(2, (int(pm.group(1)) // 2) * 2)
                    target_h = max(2, (int(pm.group(2)) // 2) * 2)
            except Exception:
                target_w, target_h = 0, 0

        out_name = f"slm_clip_{uuid.uuid4().hex[:10]}.{fmt}"
        out_path = os.path.join(SLM_STITCH_DIR, out_name)
        cmd = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error"]
        for p in seg_paths:
            cmd.extend(["-i", p])
        n = len(seg_paths)
        if target_w and target_h:
            scale_flt = (
                f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,"
                f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps}"
            )
        else:
            scale_flt = f"scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,fps={fps}"
        inputs_filter = "".join(f"[{i}:v]{scale_flt}[v{i}];" for i in range(n))
        sound = bool(body.get("sound"))
        concat_inputs = "".join(f"[v{i}][{i}:a]" if sound else f"[v{i}]" for i in range(n))
        cmd.extend(["-filter_complex", f"{inputs_filter}{concat_inputs}concat=n={n}:v=1:a={int(sound)}[vout]" + ("[aout]" if sound else ""), "-map", "[vout]"])
        if sound:
            cmd.extend(["-map", "[aout]"])
        if fmt == "webm":
            cmd.extend(["-c:v", "libvpx", "-b:v", "3500k", "-deadline", "good", out_path])
        else:
            cmd.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out_path])
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=180, creationflags=NOWIN)
        if res.returncode != 0 or not os.path.exists(out_path):
            return {"ok": False, "ffmpegAvailable": True, "fallback": "browser", "error": (res.stderr or "FFmpeg stitch failed")[:300]}
        return {
            "ok": True,
            "ffmpegAvailable": True,
            "item": {
                "filename": out_name,
                "subfolder": "",
                "type": "slm",
                "mediaType": "video",
            },
        }


def comfy_progress(prompt_id):
    pid = str(prompt_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,80}", pid):
        raise ValueError("Invalid prompt id")
    with comfy_lock:
        ws_up = bool(comfy_state.get("ws_connected"))
        raw = comfy_state["jobs"].get(pid)
        snap = dict(raw) if raw else None
    if snap and snap["lastNodes"] and all(n in snap["outputs"] for n in snap["lastNodes"]):
        # Every picture is written. ComfyUI lists the job as finished up to a second later.
        hist = {"done": True, "images": _output_images(snap["outputs"]), "error": ""}
    elif ws_up and snap and snap["lastNodes"] and snap["startedAt"] and not snap["done"] and time.monotonic() - snap["historyAt"] < 2.0:
        hist = {}       # ComfyUI reports the end by itself, so asking it now and then is enough
    else:
        if snap:
            with comfy_lock:
                raw["historyAt"] = time.monotonic()
        hist = comfy_history(pid)
    if hist.get("done") or hist.get("error"):
        with comfy_lock:
            if pid in comfy_state["jobs"]:
                comfy_state["jobs"][pid]["done"] = True
                if hist.get("error"):
                    comfy_state["jobs"][pid]["error"] = hist["error"]
                    comfy_state["jobs"][pid]["phase"] = "error"
        return {
            "promptId": pid,
            "done": bool(hist.get("done")),
            "images": hist.get("images") or [],
            "error": hist.get("error") or "",
            "errorNodeId": hist.get("errorNodeId") or "",
            "errorNodeType": hist.get("errorNodeType") or "",
            "errorType": hist.get("errorType") or "",
            "errorCategory": hist.get("errorCategory") or "",
            "autoFixable": bool(hist.get("autoFixable")),
            "phase": "error" if hist.get("error") else "done",
            "nodeLabel": "Error" if hist.get("error") else "Finished",
            "nodeDetail": "",
            "step": snap.get("maxSteps", 0) if snap else 0,
            "maxSteps": snap.get("maxSteps", 0) if snap else 0,
            "etaSec": 0,
            "secPerStep": snap.get("secPerStep") if snap else None,
            "completedNodes": snap.get("totalNodes", 0) if snap else 0,
            "totalNodes": snap.get("totalNodes", 0) if snap else 0,
            "queuePosition": 0,
            "wsConnected": ws_up,
        }

    queue_pos = 0
    if not snap or snap.get("phase") == "queued" or not ws_up:
        try:
            q = _comfy_json("GET", "/queue", timeout=1.5)
            qr = q.get("queue_running") or []
            qp = q.get("queue_pending") or []
            is_running = any(isinstance(it, list) and len(it) >= 2 and str(it[1]) == pid for it in qr)
            if not is_running:
                for idx, it in enumerate(qp):
                    if isinstance(it, list) and len(it) >= 2 and str(it[1]) == pid:
                        queue_pos = idx + 1
                        break
        except Exception:
            pass

    if not snap:
        return {
            "promptId": pid,
            "done": False,
            "images": [],
            "error": "",
            "phase": "queued" if queue_pos > 0 else "executing",
            "nodeLabel": f"Queued (#{queue_pos} in ComfyUI queue)" if queue_pos > 0 else "Executing workflow",
            "nodeDetail": "",
            "step": 0,
            "maxSteps": 0,
            "etaSec": None,
            "secPerStep": None,
            "completedNodes": 0,
            "totalNodes": 0,
            "queuePosition": queue_pos,
            "wsConnected": ws_up,
        }

    phase = snap.get("phase") or "queued"
    if queue_pos > 0 and phase == "queued":
        label = f"Waiting in queue (#{queue_pos} pending)"
    else:
        label = snap.get("nodeLabel") or "Executing workflow"

    return {
        "promptId": pid,
        "done": False,
        "images": [],
        "error": snap.get("error") or "",
        "phase": phase,
        "currentNode": snap.get("currentNode") or "",
        "currentNodeType": snap.get("currentNodeType") or "",
        "nodeLabel": label,
        "nodeDetail": snap.get("nodeDetail") or "",
        "step": int(snap.get("step") or 0),
        "maxSteps": int(snap.get("maxSteps") or 0),
        "secPerStep": snap.get("secPerStep"),
        "etaSec": snap.get("etaSec"),
        "completedNodes": len(snap.get("executedNodes") or []),
        "cachedNodes": len(snap.get("cachedNodes") or []),
        "totalNodes": int(snap.get("totalNodes") or 0),
        "queuePosition": queue_pos,
        "wsConnected": ws_up,
    }


# ---------- 3D models from a picture (TRELLIS.2 in ComfyUI) ----------
# What the 3D tab needs in ComfyUI's models folder. The file name patterns also accept the other sizes of the same model.
_3D_FILES = {
    "turbo": (("diffusion_models", "unet"), r"trellis_?2_turbo_(int8|bf16|fp)"),
    "trellis": (("diffusion_models", "unet"), r"trellis_?2_(int8|bf16|fp)"),
    "pixal": (("diffusion_models", "unet"), r"pixal3d_(int8|bf16|fp)"),
    "vision": (("clip_vision",), r"dino_?v3_(vit_)?l"),
    "pixalVision": (("clip_vision",), r"dino_?v3_(vit_)?l_naf"),
    "shapeVae": (("vae",), r"trellis_?2_shape"),
    "colourVae": (("vae",), r"trellis_?2_texture"),
    "background": (("background_removal",), r"birefnet"),
}


def _find_model_files(disc, wanted):
    files = {}
    for key, (folders, pattern) in wanted.items():
        found = []
        for sub in folders:
            for root in [os.path.join(disc.get("modelsDir") or "", sub) if disc.get("modelsDir") else "", *(disc.get("extraModelDirs") or {}).get(sub, [])]:
                for d, _, names in os.walk(root) if root else ():
                    found += [os.path.relpath(os.path.join(d, n), root) for n in names if n.lower().endswith(".safetensors") and re.match(pattern, n, re.I)]
        files[key] = min(found, key=lambda n: (not re.search("int8|w4a8", n, re.I), len(n)), default="")  # these need half the memory or less
    return files


def model3d_status():
    disc = discover_comfyui(force=False)
    files = _find_model_files(disc, _3D_FILES)
    reachable, supported = _check_comfy_http() is not None, None
    if reachable:
        try:
            # The newest node the workflow uses, with the option it needs.
            supported = "Trellis2ShapeStage" in _comfy_json("GET", "/object_info/Trellis2ShapeStage", timeout=5) \
                and '"solid"' in json.dumps(_comfy_json("GET", "/object_info/RemeshMesh", timeout=5))
        except Exception:
            supported = None
    return {"installed": bool(disc.get("installed")), "reachable": reachable, "supported": supported, "files": files}


def model3d_collect(body):
    """Move the model that a finished job made from ComfyUI's output folder to the library."""
    pid = str(body.get("promptId") or "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{6,80}", pid):
        raise ValueError("Invalid prompt id")
    outputs = (_comfy_json("GET", f"/history/{pid}").get(pid) or {}).get("outputs") or {}
    made = next((f for o in outputs.values() if isinstance(o, dict) for f in o.get("3d") or [] if isinstance(f, dict)
                 and re.fullmatch(r"slm3d_[0-9a-f]{12}_\d+_\.glb", str(f.get("filename") or ""))), None)
    if not made:
        raise ValueError("ComfyUI finished without a 3D model. Try a picture with one clear subject.")
    qs = urlencode({"filename": made["filename"], "subfolder": "", "type": "output"})
    with _LOCAL_OPENER.open(_comfy_base_url() + "/view?" + qs, timeout=60) as resp:
        saved = models_3d.save(body.get("name"), resp.read, int(resp.headers["Content-Length"]))
    out_dir, _ = _comfy_media_dirs()
    try:
        os.remove(os.path.join(out_dir, made["filename"]))
    except OSError:
        pass  # a copy stays in ComfyUI's output folder
    return saved


# ---------- external source search & download (11 global model hubs) ----------
EXT_ALLOWED_HOSTS = (
    "huggingface.co",
    "hf.co",
    "civitai.red",
    "civitai.com",
    "api.github.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "www.modelscope.cn",
    "modelscope.cn",
    "hub.opencsg.com",
    "opencsg.com",
    "www.seaart.ai",
    "seaart.ai",
    "civarchive.com",
    "www.kaggle.com",
    "kaggle.com",
    "data.jsdelivr.com",
    "cdn.jsdelivr.net",
    "gitlab.com",
    "archive.org",
)
EXT_CDN_SUFFIXES = (
    ".hf.co",
    ".huggingface.co",
    ".githubusercontent.com",
    ".r2.cloudflarestorage.com",
    ".amazonaws.com",
    ".civitai.com",
    ".civitai.red",
    ".modelscope.cn",
    ".aliyuncs.com",
    ".opencsg.com",
    ".seaart.me",
    ".tensorartassets.com",
    ".civarchive.com",
    ".kaggle.com",
    ".jsdelivr.net",
    ".gitlab.com",
    ".archive.org",
)


def _is_public_host(host):
    if not host:
        return False
    low = host.lower().strip("[]")
    if low in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
        return False
    try:
        ip = ipaddress.ip_address(low)
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(low, 443, type=socket.SOCK_STREAM)
        for _fam, _tp, _pr, _cn, addr in infos:
            ip = ipaddress.ip_address(addr[0].split("%")[0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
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
        same_civitai = old_host in ("civitai.red", "civitai.com") and new_host in ("civitai.red", "civitai.com")
        if old_host != new_host and not same_civitai:
            # Never forward API credentials to a different host / signed S3 or R2 bucket
            for h in ("Authorization", "authorization"):
                new_req.headers.pop(h, None)
                new_req.unredirected_hdrs.pop(h, None)
        return new_req


_EXT_OPENER = build_opener(_SafeRedirectHandler())


def _ext_get_json(url, timeout=12, send_auth=True, auth_headers=None):
    if not _is_allowed_ext_url(url, allow_cdn=False):
        raise ValueError("Blocked external URL host")
    headers = {"User-Agent": "SL-Multitasker/1.0", "Accept": "application/json"}
    if auth_headers is not None:
        headers.update(auth_headers)
    elif send_auth:
        headers.update(_auth_header_for_url(url))
    with _EXT_OPENER.open(Request(url, headers=headers), timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace") or "{}"), dict(resp.headers)


def _ext_send_json(url, method="POST", body=None, timeout=10):
    if not _is_allowed_ext_url(url, allow_cdn=False):
        raise ValueError("Blocked external URL host")
    payload = json.dumps(body if body is not None else {}).encode("utf-8")
    headers = {
        "User-Agent": "Mozilla/5.0 SL-Multitasker/1.0",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    headers.update(_auth_header_for_url(url))
    with _EXT_OPENER.open(Request(url, data=payload, headers=headers, method=method), timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace") or "{}"), dict(resp.headers)


def _ext_get_text(url, timeout=10, max_bytes=131072):
    if not _is_allowed_ext_url(url, allow_cdn=False):
        raise ValueError("Blocked external URL host")
    headers = {"User-Agent": "SL-Multitasker/1.0", "Accept": "text/plain, text/markdown, */*"}
    headers.update(_auth_header_for_url(url))
    with _EXT_OPENER.open(Request(url, headers=headers), timeout=timeout) as resp:
        return resp.read(max_bytes).decode("utf-8", errors="replace")


_desc_cache = {}
_desc_cache_lock = threading.Lock()


def _civitai_fetch(path_and_qs, timeout=12):
    """Try civitai.red and civitai.com across auth/token/public modes so stale keys never break browsing."""
    last_err = None
    tokens = _get_provider_tokens("civitaiKey")
    domains = ("civitai.red", "civitai.com")
    attempts = []
    for tok in tokens:
        for dom in domains:
            attempts.append((dom, f"https://{dom}{path_and_qs}", {"Authorization": f"Bearer {tok}"}))
        for dom in ("civitai.com", "civitai.red"):
            attempts.append((dom, _append_query_token(f"https://{dom}{path_and_qs}", tok), {}))
    # Always allow unauthenticated fallback for public model metadata if stored key was revoked/expired
    for dom in domains:
        attempts.append((dom, f"https://{dom}{path_and_qs}", {}))

    seen_attempts = set()
    for dom, url, hdrs in attempts:
        key = (dom, url, hdrs.get("Authorization", ""))
        if key in seen_attempts:
            continue
        seen_attempts.add(key)
        try:
            data, _hdrs = _ext_get_json(url, timeout=timeout, send_auth=False, auth_headers=hdrs)
            return data, dom
        except (HTTPError, URLError, ValueError, OSError) as e:
            last_err = e
            continue
    raise last_err or RuntimeError("Could not reach civitai.red or civitai.com")


_KNOWN_PATH_SUBFOLDERS = {
    "checkpoints": "checkpoints",
    "loras": "loras",
    "lora": "loras",
    "vae": "vae",
    "controlnet": "controlnet",
    "upscale_models": "upscale_models",
    "upscalers": "upscale_models",
    "esrgan": "upscale_models",
    "text_encoders": "text_encoders",
    "text_encoder": "text_encoders",
    "clip": "clip",
    "embeddings": "embeddings",
    "diffusion_models": "diffusion_models",
    "unet": "unet",
    "clip_vision": "clip_vision",
    "animatediff_models": "animatediff_models",
    "animatediff_motion_lora": "animatediff_motion_lora",
    "hypernetworks": "hypernetworks",
    "style_models": "style_models",
    "ipadapter": "ipadapter",
    "poses": "poses",
    "wildcards": "wildcards",
    "workflows": "workflows",
    "ultralytics": "ultralytics",
    "sams": "sams",
    "adetailer": "adetailer",
    "latent_upscale_models": "latent_upscale_models",
    "background_removal": "background_removal",
    "vae_approx": "vae_approx",
}

_DIFFUSION_HINT_RE = re.compile(
    r"(?:^|[\s_/|.,(\[-])("
    r"wan(?:2[._-]?\d)?|wan[-_\s]?video|ltx[-_\s]?[12v]?|ltxv|flux(?:[._-]?1|dev|schnell|kontext)?|"
    r"sdxl|sd[-_\s]?3(?:[._-]?5)?|sd[-_\s]?1[._-]?5|pony|illustrious|noobai|chroma|hidream|"
    r"hunyuan[-_\s]?video|cogvideo|mochi[-_\s]?1?|minimax[-_\s]?h\d|hailuo|lumina|auraflow|"
    r"kolors|krea|qwen[-_\s]?image|z[-_\s]?image|anima|svd|stable[-_\s]?video|"
    r"i2v|t2v|ti2v|fl2va?|v2v|text[-_\s]?to[-_\s]?video|image[-_\s]?to[-_\s]?video|"
    r"diffusion[-_\s]?model|unet|transformer"
    r")(?:$|[\s_/|.,)\]-])",
    re.I,
)
_STANDALONE_DIFFUSION_RE = re.compile(
    r"(?:^|[\s_/|.,(\[-])("
    r"wan(?:2[._-]?\d)?|wan[-_\s]?video|ltx[-_\s]?[12v]?|ltxv|flux(?:[._-]?1|dev|schnell|kontext)?|"
    r"sd[-_\s]?3(?:[._-]?5)?|chroma|hidream|hunyuan[-_\s]?video|cogvideo|mochi[-_\s]?1?|"
    r"minimax[-_\s]?h\d|hailuo|lumina|auraflow|qwen[-_\s]?image|z[-_\s]?image|"
    r"trellis|pixal3d|hunyuan3d|tripo(?:sr)?|"
    r"i2v|t2v|ti2v|fl2va?|v2v"
    r")(?:$|[\s_/|.,)\]-])",
    re.I,
)


def _classify_comfy_subfolder(model_type="", filename="", *, title="", version_name="", base_model="", tags=None, description="", source="", path=""):
    """Pick the most appropriate ComfyUI (or 'strata' LLM) folder from file path, extension, type, title, baseModel, and tags."""
    mt = str(model_type or "").lower().strip()
    fp = str(path or filename or "").replace("\\", "/")
    fn = os.path.basename(fp).lower()
    is_gguf = fn.endswith(".gguf")
    tag_str = " ".join(str(t or "") for t in (tags or [])) if isinstance(tags, (list, tuple, set)) else str(tags or "")
    primary_meta = " ".join(x for x in (title, version_name, base_model, tag_str, mt) if x).lower()
    all_meta = (primary_meta + " " + str(description or "")[:400]).lower()
    combined = (fn + " " + primary_meta).strip()

    # 1. Explicit subfolder inside repository path (e.g. split_files/text_encoders/..., loras/...)
    dir_parts = [p.lower() for p in fp.split("/")[:-1] if p]
    for part in reversed(dir_parts):
        if part in _KNOWN_PATH_SUBFOLDERS:
            mapped = _KNOWN_PATH_SUBFOLDERS[part]
            if is_gguf and mapped in ("diffusion_models", "unet"):
                return "unet", "GGUF diffusion model path → unet/"
            if is_gguf and mapped in ("text_encoders", "clip"):
                return "clip", "GGUF text encoder path → clip/"
            return mapped, f"Matched repo folder {part}/"

    # 2. Explicit add-on / helper model types & filename markers (checked before base model family names)
    if mt in ("motion_lora",) or "motion_lora" in fn or "motion-lora" in fn or re.search(r"v\d+_lora_", fn):
        return "animatediff_motion_lora", "AnimateDiff motion LoRA"
    if mt in ("lora", "locon", "dora", "lycoris") or re.search(r"(?:^|[_\-/.\s])lora(?:s)?(?:$|[_\-/.\s])", fn):
        return "loras", "LoRA adapter"
    if mt in ("motionmodule", "animatediff", "motion_module") or "mm_sd" in fn or "animatediff" in fn or re.search(r"v\d+_sd\d+_mm", fn):
        return "animatediff_models", "AnimateDiff motion module"
    if mt in ("hypernetwork",):
        return "hypernetworks", "Hypernetwork"
    if mt in ("aestheticgradient", "style_model", "stylemodel"):
        return "style_models", "Style model"
    if mt in ("ipadapter",) or "ipadapter" in fn or "ip-adapter" in fn or "ip_adapter" in fn:
        return "ipadapter", "IP-Adapter"
    if mt in ("poses", "pose"):
        return "poses", "Pose reference"
    if mt in ("wildcards", "wildcard"):
        return "wildcards", "Wildcards"
    if mt in ("workflows", "workflow"):
        return "workflows", "Workflow"
    if re.search(r"birefnet|rmbg|ben2|inspyrenet|isnet", fn) or re.search(r"background[_ -]?remov", primary_meta):
        return "background_removal", "Background removal model"
    if re.search(r"latent[-_\s]?upscal|latent[-_\s]?spatial[-_\s]?upscal", fn + " " + primary_meta):
        return "latent_upscale_models", "Latent upscaler"
    if re.search(r"taesd|taef1|taehv|vae[_-]approx", fn):
        return "vae_approx", "Tiny preview VAE"
    if mt in ("clip_vision",) or re.search(r"clip[_-]vision|sigclip|dino[-_]?v[23]|image[_-]?encoder", fn):
        return "clip_vision", "CLIP Vision encoder"
    if mt in ("sam", "sams", "segment_anything") or re.search(r"(^|[_\-/])sam(?:2|_vit|_hq|_b|_l|_h)|mobile_sam|fastsam", fn):
        return "sams", "SAM segmentation model"
    if mt in ("adetailer", "ultralytics", "yolo", "bbox", "segm", "detection") or re.search(r"yolov\d|yoloseg|adetailer|eyeful|deepfashion|mediapipe|(?:face|hand|person)_yolo", fn):
        return "ultralytics", "ADetailer / YOLO detector"
    if mt in ("controlnet", "t2i-adapter") or re.search(r"controlnet|control[_-]v11|control[_-]lora|t2i[-_]adapter", fn):
        return "controlnet", "ControlNet / T2I-Adapter"
    if mt in ("upscaler", "esrgan") or re.search(r"upscal|esrgan|ultrasharp|animesharp|realesrgan|swinir|remacri|nomos\d|seedvr|\b[248]x[-_]", fn):
        return "upscale_models", "Upscaler model"
    if mt in ("textualinversion", "embedding") or re.search(r"embed|easynegative|badhand|ng_deepnegative|verybadimagenegative", fn):
        return "embeddings", "Textual inversion embedding"

    # 3. Text encoders / CLIP (including GGUF T5/UMT5/CLIP encoders)
    is_txt_enc = (
        mt in ("text_encoder", "clip")
        or bool(re.search(r"t5xxl|umt5|t5[-_]v1|byt5|clip[-_][lgh]|text[-_]?enc|gemma.*with[-_]proj|llava[-_]llama3|[_-]txt[_.-]", fn))
        or (not is_gguf and bool(re.search(r"qwen[_-]?(?:2[._]5|3(?:[._]5)?)[_-]?(?:vl|\d+(?:\.\d+)?b)", fn)))
    )
    if is_txt_enc and not re.search(r"mmproj", fn):
        return ("clip", "GGUF text encoder → clip/") if is_gguf else ("text_encoders", "Text encoder → text_encoders/")

    # 4. VAE (avoid matching checkpoints that merely say "baked_vae" / "in_vae" / "no_vae")
    if mt in ("vae",) or (
        re.search(r"(?:^|[_\-/.\s])vae(?:$|[_\-/.\s])|audio[-_]vae", fn)
        and not re.search(r"(?:baked|with|no|in)[_-]?vae|vae[_-]?(?:baked|fix)", fn)
    ):
        return "vae", "VAE"

    # 5. 3D generation models (TRELLIS, Pixal3D, Hunyuan3D, Tripo)
    if re.search(r"(?:^|[_\-/.\s])(trellis|pixal3d|hunyuan3d|tripo(?:sr)?)(?:$|[_\-/.\s])", combined) or mt in ("text-to-3d", "image-to-3d"):
        return "diffusion_models", "3D generation model"

    # 6. GGUF routing: distinguish diffusion/video GGUFs (→ unet/) from LLM GGUFs (→ strata/)
    if is_gguf:
        if re.search(r"mmproj", fn):
            return "strata", "LLM vision projector (mmproj)"
        if (
            _DIFFUSION_HINT_RE.search(combined)
            or _DIFFUSION_HINT_RE.search(fp)
            or (source == "civitai" and mt in ("checkpoint", "diffusion_model", "unet"))
            or mt in ("diffusion_model", "unet", "text-to-image", "image-to-image", "text-to-video", "image-to-video", "video-to-video")
        ):
            return "unet", "GGUF image/video model → unet/ (UnetLoaderGGUF)"
        return "strata", "LLM GGUF → SL Multitasker models/"

    # 7. Standalone diffusion/video models (Wan, LTX, Flux, MiniMax H3, Hunyuan, etc.) vs classic checkpoints
    if mt in ("diffusion_model", "unet") or re.search(r"(?:^|[_\-/.\s])(unet|transformer)(?:$|[_\-/.\s])", fn):
        return "diffusion_models", "Diffusion / UNet model"
    if _STANDALONE_DIFFUSION_RE.search(combined) or mt in ("text-to-video", "image-to-video", "video-to-video"):
        if re.search(r"all[-_]?in[-_]?one|\baio\b|baked[-_]?vae|with[-_]?vae", fn + " " + primary_meta):
            return "checkpoints", "All-in-one checkpoint (includes VAE/CLIP)"
        return "diffusion_models", "Standalone video/diffusion model → diffusion_models/"

    # 8. Classic all-in-one checkpoints (SD 1.5, SDXL, Pony, Illustrious, SVD)
    if mt in ("checkpoint", "ckpt"):
        return "checkpoints", "Checkpoint"
    if re.search(r"lora", primary_meta) and not re.search(r"checkpoint", mt):
        return "loras", "LoRA (from metadata)"
    if _STANDALONE_DIFFUSION_RE.search(all_meta) and not re.search(r"sdxl|sd\s*1\.5|pony|illustrious|noobai|svd", primary_meta):
        return "diffusion_models", "Video/diffusion model (from description)"
    return "checkpoints", "Default checkpoint folder"


def _suggest_comfy_subfolder(model_type, filename="", **kwargs):
    folder, _reason = _classify_comfy_subfolder(model_type, filename, **kwargs)
    return folder


def _is_safe_media_url(url):
    try:
        p = urlparse(str(url or "").strip())
    except Exception:
        return False
    if p.scheme != "https" or not p.hostname:
        return False
    host = p.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0"):
        return False
    try:
        ip = ipaddress.ip_address(host.strip("[]"))
        return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)
    except ValueError:
        pass
    return host in EXT_ALLOWED_HOSTS or any(host.endswith(suf) for suf in EXT_CDN_SUFFIXES)


def _pick_civitai_version_thumb(v):
    for im in (v.get("images") or []):
        u = str(im.get("url") or "").strip()
        tp = str(im.get("type") or "").lower()
        if not u or not _is_safe_media_url(u):
            continue
        if tp == "video" or u.lower().split("?")[0].endswith((".mp4", ".webm", ".mov")):
            continue
        return u
    return ""


def _pick_civitai_thumb(vers):
    for v in (vers or [])[:4]:
        u = _pick_civitai_version_thumb(v)
        if u:
            return u
    return ""


def _normalize_civitai_version(v, model_type="", include_files=False, domain="civitai.red", model_title="", model_tags=None):
    """Build a strictly isolated per-version metadata record (never merges across versions)."""
    vid = str(v.get("id") or "")
    v_trigs = []
    seen = set()
    for w in (v.get("trainedWords") or []):
        s = str(w or "").strip()
        if not s:
            continue
        low = s.lower()
        if low in seen:
            continue
        seen.add(low)
        v_trigs.append(s)
        if len(v_trigs) >= 20:
            break
    ver_files = v.get("files") or []
    sizes_list = [int(float(f.get("sizeKB") or 0) * 1024) for f in ver_files
                  if f.get("sizeKB") and f.get("type") in ("Model", "Pruned Model", "Archive") and os.path.splitext(str(f.get("name") or ""))[1].lower() in DOWNLOADABLE_EXTS]
    if not sizes_list:
        sizes_list = [int(float(f.get("sizeKB") or 0) * 1024) for f in ver_files
                      if f.get("sizeKB") and os.path.splitext(str(f.get("name") or ""))[1].lower() in DOWNLOADABLE_EXTS]
    rec = {
        "id": vid,
        "name": str(v.get("name") or "").strip() or (f"Version {vid}" if vid else "Default"),
        "baseModel": str(v.get("baseModel") or "").strip(),
        "publishedAt": str(v.get("publishedAt") or v.get("createdAt") or "")[:10],
        "description": _clean_model_description(v.get("description") or "", 1000),
        "triggerWords": v_trigs,
        "thumbnail": _pick_civitai_version_thumb(v),
        "sizes": sizes_list,
    }
    if include_files:
        files = []
        for f in ver_files:
            fname = os.path.basename(str(f.get("name") or ""))
            ext = os.path.splitext(fname)[1].lower()
            if ext not in DOWNLOADABLE_EXTS:
                continue
            dl_url = str(f.get("downloadUrl") or f"https://{domain}/api/download/models/{vid}")
            hashes = f.get("hashes") or {}
            sha = str(hashes.get("SHA256") or "").lower()
            ftype = str(f.get("type") or "").strip()
            sf, sf_reason = _classify_comfy_subfolder(
                model_type,
                fname,
                title=model_title,
                version_name=rec["name"],
                base_model=rec["baseModel"],
                tags=model_tags,
                description=rec["description"],
                source="civitai",
            )
            files.append({
                "name": fname,
                "version": rec["name"],
                "versionId": vid,
                "baseModel": rec["baseModel"],
                "size": int(float(f.get("sizeKB") or 0) * 1024),
                "url": dl_url,
                "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                "ext": ext,
                "fileType": ftype,
                "archive": ext in ARCHIVE_EXTS,
                "pickle": ext in PICKLE_EXTS,
                "triggerWords": list(rec["triggerWords"]),
                "description": rec["description"][:500],
                "subfolder": sf,
                "subfolderReason": sf_reason,
            })
        files.sort(key=lambda item: (1 if item.get("fileType") == "Training Data" else 0, 1 if item.get("archive") else 0))
        rec["files"] = files
    return rec


_image_meta_cache = {}
_image_meta_cache_lock = threading.Lock()
_model_versions_cache = {}
_model_versions_cache_lock = threading.Lock()


def _get_civitai_model_versions(model_id, max_versions=20):
    """Fetch and briefly cache strictly isolated version metadata for a Civitai model."""
    mid = str(model_id or "").strip()
    if not re.fullmatch(r"\d{1,12}", mid):
        return [], "civitai.red", {}
    now = time.monotonic()
    with _model_versions_cache_lock:
        cached = _model_versions_cache.get(mid)
        if cached and now - cached[0] < 600:
            return cached[1], cached[2], cached[3]
    try:
        mdata, domain = _civitai_fetch(f"/api/v1/models/{mid}", timeout=12)
        mtype = mdata.get("type") or ""
        vers = [
            _normalize_civitai_version(v, model_type=mtype, include_files=False, domain=domain)
            for v in (mdata.get("modelVersions") or [])[:max_versions]
        ]
        info = {
            "id": mid,
            "title": str(mdata.get("name") or ""),
            "type": mtype,
            "author": str((mdata.get("creator") or {}).get("username") or ""),
            "url": f"https://{domain}/models/{mid}",
        }
        with _model_versions_cache_lock:
            if len(_model_versions_cache) > 120:
                _model_versions_cache.clear()
            _model_versions_cache[mid] = (now, vers, domain, info)
        return vers, domain, info
    except Exception:
        return [], "civitai.red", {}


_model_updates_cache = {}
_model_updates_cache_lock = threading.Lock()


def _validate_comfy_replace_path(target_path):
    """Validate that a model path targeted for replacement is a real model file inside allowed ComfyUI dirs."""
    if not isinstance(target_path, str) or not target_path.strip():
        raise ValueError("Missing replace target path")
    rp = os.path.realpath(target_path)
    if not os.path.isfile(rp):
        raise ValueError("Original model file no longer exists")
    if os.path.splitext(rp)[1].lower() not in MODEL_EXTS:
        raise ValueError("Refusing to replace non-model file type")
    _base, roots = _allowed_comfy_model_roots()
    for dirs in roots.values():
        for d in dirs:
            rd = os.path.realpath(d)
            if rp.startswith(rd + os.sep):
                return rp
    raise ValueError("Original file is outside configured ComfyUI model folders")


def _unique_side_by_side_name(target_dir, filename, version_tag=""):
    """Pick a collision-free filename inside target_dir when installing side-by-side."""
    clean = os.path.basename(filename)
    if not os.path.exists(os.path.join(target_dir, clean)):
        return clean
    stem, ext = os.path.splitext(clean)
    tag = re.sub(r"[^A-Za-z0-9._-]+", "_", str(version_tag or "").strip()).strip("_.")[:24]
    candidates = ([f"{stem}_{tag}{ext}"] if tag else []) + [f"{stem}_{i}{ext}" for i in range(2, 100)]
    for cand in candidates:
        if not os.path.exists(os.path.join(target_dir, cand)):
            return cand
    return f"{stem}_{uuid.uuid4().hex[:6]}{ext}"


def _pick_newer_versions(versions, installed_ver_id="", installed_pub=""):
    """Return strictly newer downloadable versions relative to an installed version (never merges metadata)."""
    if not versions:
        return [], None
    inst_id = str(installed_ver_id or "").strip()
    inst_idx = next((i for i, v in enumerate(versions) if inst_id and str(v.get("id") or "") == inst_id), -1)
    inst_ver = versions[inst_idx] if inst_idx >= 0 else None
    inst_date = str((inst_ver or {}).get("publishedAt") or installed_pub or "").strip()[:10]
    newer = []
    for i, v in enumerate(versions):
        vid = str(v.get("id") or "")
        if inst_id and vid == inst_id:
            continue
        if not (v.get("files") or []):
            continue
        v_date = str(v.get("publishedAt") or "").strip()[:10]
        is_newer = False
        if inst_date and v_date and re.fullmatch(r"\d{4}-\d{2}-\d{2}", inst_date) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v_date):
            if v_date > inst_date:
                is_newer = True
            elif v_date == inst_date and inst_idx >= 0 and i < inst_idx:
                is_newer = True
        elif inst_idx >= 0:
            is_newer = i < inst_idx
        if is_newer:
            newer.append(v)
    return newer, inst_ver


def check_comfy_model_updates(qs):
    """Check if a matched local ComfyUI model has newer Civitai versions available."""
    cat = (qs.get("category", [""])[0] or "").strip()
    rel = (qs.get("relPath", [""])[0] or "").replace("\\", "/").strip()
    req_mid = (qs.get("modelId", [""])[0] or "").strip()
    req_vid = (qs.get("versionId", [""])[0] or "").strip()
    refresh = (qs.get("refresh", ["0"])[0] or "0").lower() in ("1", "true", "yes")

    cur_key = f"{cat}:{rel}" if cat and rel else ""
    meta = {}
    all_cache = {}
    with meta_cache_lock:
        all_cache = dict(_load_model_meta_cache())
    if cur_key:
        meta = all_cache.get(cur_key) if isinstance(all_cache.get(cur_key), dict) else {}
    mid = req_mid or str(meta.get("civitaiModelId") or "").strip()
    vid = req_vid or str(meta.get("civitaiVersionId") or "").strip()
    if not re.fullmatch(r"\d{1,12}", mid):
        return {"ok": True, "matched": False, "hasUpdate": False, "newerVersions": [], "latestVersion": None}

    now = time.monotonic()
    entry = None
    if not refresh:
        with _model_updates_cache_lock:
            cached = _model_updates_cache.get(mid)
            if cached and now - cached[0] < 900:
                entry = cached[1]
    if entry is None:
        mdata, domain = _civitai_fetch(f"/api/v1/models/{mid}", timeout=12)
        mtype = str(mdata.get("type") or "")
        vers = [
            _normalize_civitai_version(v, model_type=mtype, include_files=True, domain=domain)
            for v in (mdata.get("modelVersions") or [])[:20]
        ]
        entry = {
            "domain": domain,
            "modelType": mtype,
            "title": str(mdata.get("name") or ""),
            "versions": vers,
        }
        with _model_updates_cache_lock:
            if len(_model_updates_cache) > 150:
                _model_updates_cache.clear()
            _model_updates_cache[mid] = (now, entry)

    newer, inst_ver = _pick_newer_versions(
        entry["versions"],
        installed_ver_id=vid,
        installed_pub=str(meta.get("publishedAt") or ""),
    )

    # Suppress candidate updates that are already installed on disk as another file for the same model
    disc = discover_comfyui(force=False)
    models_dir = disc.get("modelsDir", "")
    extra_dirs = disc.get("extraModelDirs", {})
    sib_ids = set()
    sib_names = set()
    sib_shas = set()
    sib_dates = set()
    for sk, sv in all_cache.items():
        if sk == cur_key or not isinstance(sv, dict):
            continue
        if str(sv.get("civitaiModelId") or "").strip() != mid:
            continue
        if ":" in sk:
            s_cat, s_rel = sk.split(":", 1)
            if not _find_model_file(models_dir, extra_dirs, s_cat, s_rel):
                continue
        sv_id = str(sv.get("civitaiVersionId") or "").strip()
        sv_name = str(sv.get("versionName") or "").strip().lower()
        sv_sha = str(sv.get("sha256") or "").strip().upper()
        sv_pub = str(sv.get("publishedAt") or "").strip()[:10]
        if sv_id:
            sib_ids.add(sv_id)
        if sv_name:
            sib_names.add(sv_name)
        if sv_sha:
            sib_shas.add(sv_sha)
        if sv_pub and re.fullmatch(r"\d{4}-\d{2}-\d{2}", sv_pub):
            sib_dates.add(sv_pub)

    newest_sib_idx = None
    for i, v in enumerate(entry["versions"]):
        v_id = str(v.get("id") or "").strip()
        v_name = str(v.get("name") or "").strip().lower()
        v_shas = {str(f.get("sha") or "").strip().upper() for f in (v.get("files") or []) if f.get("sha")}
        if (v_id and v_id in sib_ids) or (v_name and v_name in sib_names) or (v_shas & sib_shas):
            newest_sib_idx = i
            break

    filtered_newer = []
    for v in newer:
        v_id = str(v.get("id") or "").strip()
        v_name = str(v.get("name") or "").strip().lower()
        v_shas = {str(f.get("sha") or "").strip().upper() for f in (v.get("files") or []) if f.get("sha")}
        v_pub = str(v.get("publishedAt") or "").strip()[:10]
        if v_id and v_id in sib_ids:
            continue
        if v_name and v_name in sib_names:
            continue
        if v_shas & sib_shas:
            continue
        if newest_sib_idx is not None:
            v_idx = next((idx for idx, ev in enumerate(entry["versions"]) if str(ev.get("id") or "") == v_id), -1)
            if v_idx >= 0 and v_idx >= newest_sib_idx:
                continue
        if v_pub and re.fullmatch(r"\d{4}-\d{2}-\d{2}", v_pub) and any(sd > v_pub for sd in sib_dates):
            continue
        filtered_newer.append(v)

    latest = filtered_newer[0] if filtered_newer else None
    return {
        "ok": True,
        "matched": True,
        "modelId": mid,
        "apiDomain": entry["domain"],
        "installedVersionId": vid,
        "installedVersionName": str((inst_ver or {}).get("name") or meta.get("versionName") or ""),
        "installedPublishedAt": str((inst_ver or {}).get("publishedAt") or meta.get("publishedAt") or ""),
        "hasUpdate": bool(latest),
        "alreadyInstalledLatest": bool(newer and not filtered_newer),
        "latestVersion": latest,
        "newerVersions": filtered_newer[:10],
        "checkedAt": int(time.time()),
    }


_video_bases = []


def _civitai_video_bases():
    """Civitai's own names for the video models, so a search finds new families without an update of this app."""
    if not _video_bases:
        data, _domain = _civitai_fetch("/api/v1/enums")
        names = {*(data.get("ActiveBaseModel") or []), *(data.get("BaseModel") or [])}
        _video_bases[:] = sorted(x for x in names if re.search(r"video|^ltxv|mochi|^svd|^minimax h3$|^happy", x, re.I))
    return _video_bases


_omdb_index_lock = threading.Lock()
_omdb_index_cache = {"at": 0.0, "files": []}


def _omdb_file_list(timeout=8):
    now = time.time()
    with _omdb_index_lock:
        if _omdb_index_cache["files"] and (now - _omdb_index_cache["at"]) < 3600:
            return list(_omdb_index_cache["files"])
    tree, _ = _ext_get_json("https://data.jsdelivr.com/v1/package/gh/OpenModelDB/open-model-database@main", timeout=timeout)
    data_dir = next((f for f in (tree.get("files") or []) if f.get("name") == "data"), {})
    models_dir = next((f for f in (data_dir.get("files") or []) if f.get("name") == "models"), {})
    files = [str(f.get("name") or "") for f in (models_dir.get("files") or []) if str(f.get("name") or "").endswith(".json")]
    with _omdb_index_lock:
        _omdb_index_cache["at"] = now
        _omdb_index_cache["files"] = files
    return files


def _search_modelscope(q, limit=12, animation=False, timeout=8, sort_by="Default"):
    ms_sort = "Downloads" if sort_by == "Most Downloaded" else ("Stars" if sort_by in ("Most Liked", "Highest Rated") else ("GmtModified" if sort_by == "Newest" else "Default"))
    body = {"PageSize": max(1, min(30, limit)), "PageNumber": 1, "SortBy": ms_sort}
    kw = (q or ("video" if animation else "")).strip()
    if kw:
        body["Name"] = kw
    data, _ = _ext_send_json("https://www.modelscope.cn/api/v1/dolphin/models", method="PUT", body=body, timeout=timeout)
    raw = ((data.get("Data") or {}).get("Model") or {}).get("Models") or []
    items = []
    for m in raw[:limit]:
        path = str(m.get("Path") or "").strip()
        name = str(m.get("Name") or "").strip()
        if not path or not name:
            continue
        mid = f"{path}/{name}"
        tasks = m.get("Tasks") or []
        mtype = str((tasks[0] or {}).get("Name") or (tasks[0] or {}).get("ChineseName") or "") if tasks and isinstance(tasks[0], dict) else ""
        tags = [str(t) for t in (m.get("Tags") or [])[:10] if str(t).strip()]
        base_m = m.get("BaseModel")
        bm_str = str(base_m[0]) if isinstance(base_m, list) and base_m else (str(base_m) if isinstance(base_m, str) else "")
        desc = _clean_model_description(m.get("ChineseName") or m.get("Description") or "", 240)
        ts = m.get("LastUpdatedTime") or m.get("GmtModified") or 0
        updated = ""
        try:
            if isinstance(ts, (int, float)) and ts > 0:
                updated = time.strftime("%Y-%m-%d", time.gmtime(ts))
            elif isinstance(ts, str):
                updated = ts[:10]
        except Exception:
            updated = ""
        items.append({
            "id": mid,
            "source": "modelscope",
            "title": str(m.get("ChineseName") or name),
            "author": path,
            "type": mtype or "ModelScope",
            "baseModel": bm_str[:60],
            "downloads": int(m.get("Downloads") or 0),
            "likes": int(m.get("Stars") or 0),
            "updated": updated,
            "thumbnail": str(m.get("Avatar") or "") if _is_safe_media_url(m.get("Avatar") or "") else "",
            "nsfw": False,
            "url": f"https://www.modelscope.cn/models/{mid}",
            "description": desc,
            "tags": tags,
            "subfolder": _suggest_comfy_subfolder(mtype, mid, title=name, base_model=bm_str, tags=tags, description=desc, source="modelscope"),
        })
    return items


def _search_opencsg(q, limit=12, animation=False, timeout=8, sort_by=""):
    kw = (q or ("video" if animation else "wan")).strip()
    csg_sort = "downloads" if sort_by == "Most Downloaded" else ("likes" if sort_by in ("Most Liked", "Highest Rated") else ("updated_at" if sort_by == "Newest" else ""))
    qs_dict = {"search": kw, "per": str(max(1, min(30, limit)))}
    if csg_sort:
        qs_dict["sort"] = csg_sort
    qs = urlencode(qs_dict)
    data, _ = _ext_get_json(f"https://hub.opencsg.com/api/v1/models?{qs}", timeout=timeout)
    items = []
    for m in (data.get("data") or [])[:limit]:
        mid = str(m.get("path") or "").strip()
        if not mid:
            continue
        parts = mid.split("/", 1)
        tags = [str(t.get("name") or "") for t in (m.get("tags") or [])[:12] if isinstance(t, dict) and t.get("name")]
        desc = _clean_model_description(m.get("description") or "", 240)
        items.append({
            "id": mid,
            "source": "opencsg",
            "title": str(m.get("nickname") or m.get("name") or mid),
            "author": parts[0] if len(parts) > 1 else "",
            "type": "OpenCSG",
            "baseModel": "",
            "downloads": int(m.get("downloads") or 0),
            "likes": int(m.get("likes") or 0),
            "updated": str(m.get("updated_at") or "")[:10],
            "thumbnail": "",
            "nsfw": False,
            "url": f"https://hub.opencsg.com/models/{mid}",
            "description": desc,
            "tags": tags,
            "subfolder": _suggest_comfy_subfolder("", mid, title=m.get("name") or mid, tags=tags, description=desc, source="opencsg"),
        })
    return items


def _search_seaart(q, limit=12, animation=False, timeout=8):
    kw = (q or ("video" if animation else "")).strip()
    body = {"page": 1, "page_size": max(1, min(24, limit))}
    if kw:
        body["keyword"] = kw
    data, _ = _ext_send_json("https://www.seaart.ai/api/v1/model/list", method="POST", body=body, timeout=timeout)
    raw = ((data.get("data") or {}).get("items") or [])
    items = []
    for m in raw[:limit]:
        mid = str(m.get("id") or "").strip()
        if not mid:
            continue
        author_obj = m.get("author") or {}
        banner = m.get("banner") or {}
        thumb = str(banner.get("url") or "")
        tags = [str(t) for t in (m.get("tags") or [])[:10] if isinstance(t, str) and t.strip()]
        mtype = str(m.get("model_type") or m.get("type") or "SeaArt")
        bm = str(m.get("base_model") or "")
        stats = m.get("stat") or {}
        items.append({
            "id": mid,
            "source": "seaart",
            "title": str(m.get("name") or mid),
            "author": str(author_obj.get("name") or ""),
            "type": mtype,
            "baseModel": bm,
            "downloads": int(stats.get("num_of_downloads") or m.get("download_count") or 0),
            "likes": int(stats.get("num_of_like") or stats.get("num_of_collection") or 0),
            "updated": str(m.get("version_name") or ""),
            "thumbnail": thumb if _is_safe_media_url(thumb) else "",
            "nsfw": bool(m.get("nsfw") or banner.get("nsfw_level", 0) >= 2),
            "url": f"https://www.seaart.ai/models/detail/{mid}",
            "description": _clean_model_description(m.get("desc") or "", 200),
            "tags": tags,
            "subfolder": _suggest_comfy_subfolder(mtype, m.get("name") or "", title=m.get("name") or "", base_model=bm, tags=tags, source="seaart"),
        })
    return items


def _search_civarchive(q, limit=12, animation=False, timeout=8):
    kw = (q or ("video" if animation else "flux")).strip()
    data, _ = _ext_get_json(f"https://civarchive.com/api/search?{urlencode({'q': kw})}", timeout=timeout)
    raw = data.get("results") or []
    items = []
    for r in raw[:limit]:
        rid = str(r.get("id") or "").strip()
        if not rid:
            continue
        rel_url = str(r.get("url") or "")
        full_url = f"https://civarchive.com{rel_url}" if rel_url.startswith("/") else rel_url
        plat = str(r.get("platform") or "archive").strip()
        thumb = str(r.get("image_url") or "")
        ts = r.get("created_at") or 0
        updated = ""
        try:
            if isinstance(ts, (int, float)) and ts > 0:
                updated = time.strftime("%Y-%m-%d", time.gmtime(ts))
        except Exception:
            updated = ""
        mtype = str(r.get("type") or plat)
        bm = str(r.get("base_model") or "")
        tags = [str(t) for t in (r.get("tags") or [])[:10] if str(t).strip()]
        if plat and plat not in tags:
            tags.insert(0, plat)
        items.append({
            "id": rid,
            "source": "civarchive",
            "platform": plat,
            "title": str(r.get("name") or rid),
            "author": str(r.get("username") or ""),
            "type": mtype,
            "baseModel": bm,
            "downloads": int(r.get("download_count") or 0),
            "likes": 0,
            "updated": updated,
            "thumbnail": thumb if _is_safe_media_url(thumb) else "",
            "nsfw": bool(r.get("is_nsfw")),
            "url": full_url if _is_safe_media_url(full_url) else f"https://civarchive.com/search?q={quote(kw)}",
            "description": f"Archived via CivArchive ({plat})" + (" · deleted on original site" if r.get("is_deleted") else ""),
            "tags": tags,
            "subfolder": _suggest_comfy_subfolder(mtype, r.get("name") or "", title=r.get("name") or "", base_model=bm, tags=tags, source="civarchive"),
        })
    return items


def _search_kaggle(q, limit=12, animation=False, timeout=8):
    kw = (q or ("video" if animation else "qwen")).strip()
    qs = urlencode({"search": kw, "pageSize": str(max(1, min(20, limit)))})
    data, _ = _ext_get_json(f"https://www.kaggle.com/api/v1/models/list?{qs}", timeout=timeout)
    items = []
    for m in (data.get("models") or [])[:limit]:
        ref = str(m.get("ref") or "").strip()
        if not ref:
            continue
        thumb = str(m.get("authorImageUrlNullable") or "")
        desc = _clean_model_description(m.get("subtitle") or m.get("description") or "", 240)
        items.append({
            "id": ref,
            "source": "kaggle",
            "title": str(m.get("title") or ref),
            "author": str(m.get("author") or ref.split("/", 1)[0]),
            "type": "Kaggle Model",
            "baseModel": "",
            "downloads": 0,
            "likes": int(m.get("voteCountNullable") or 0),
            "updated": str(m.get("updateTime") or "")[:10],
            "thumbnail": thumb if _is_safe_media_url(thumb) else "",
            "nsfw": False,
            "gated": True,
            "url": f"https://www.kaggle.com/models/{ref}",
            "description": desc,
            "tags": [],
            "subfolder": _suggest_comfy_subfolder("", ref, title=m.get("title") or ref, description=desc, source="kaggle"),
        })
    return items


def _search_openmodeldb(q, limit=12, animation=False, timeout=8):
    files = _omdb_file_list(timeout=timeout)
    tokens = [t for t in re.split(r"[\s_\-/]+", (q or "").lower()) if len(t) >= 2]
    if tokens:
        matched = [f for f in files if all(tok in f.lower() for tok in tokens)]
        if not matched:
            matched = [f for f in files if any(tok in f.lower() for tok in tokens)]
    else:
        preferred = [f for f in files if re.search(r"ultrasharp|animesharp|realesrgan|remacri|nomos|swinir|span", f, re.I)]
        matched = preferred or files
    selected = matched[:min(limit, 10)]

    def _fetch_one(fname):
        try:
            d, _ = _ext_get_json(f"https://cdn.jsdelivr.net/gh/OpenModelDB/open-model-database@main/data/models/{quote(fname)}", timeout=6)
            mid = fname[:-5]
            return {
                "id": mid,
                "source": "openmodeldb",
                "title": str(d.get("name") or mid),
                "author": str(d.get("author") or ""),
                "type": "Upscaler",
                "baseModel": str(d.get("architecture") or ""),
                "downloads": 0,
                "likes": 0,
                "updated": str(d.get("date") or "")[:10],
                "thumbnail": "",
                "nsfw": False,
                "url": f"https://openmodeldb.info/models/{mid}",
                "description": _clean_model_description(d.get("description") or "", 240),
                "tags": [str(t) for t in (d.get("tags") or [])[:10] if str(t).strip()],
                "subfolder": "upscale_models",
            }
        except Exception:
            return None

    with ThreadPoolExecutor(max_workers=min(6, max(1, len(selected)))) as pool:
        return [x for x in pool.map(_fetch_one, selected) if x]


def _search_gitlab(q, limit=12, animation=False, timeout=8, sort_by=""):
    kw = (q or ("video model" if animation else "safetensors")).strip()
    gl_order = "last_activity_at" if sort_by == "Newest" else "star_count"
    qs = urlencode({
        "search": kw,
        "visibility": "public",
        "per_page": str(max(1, min(20, limit))),
        "order_by": gl_order,
        "sort": "desc",
    })
    data, _ = _ext_get_json(f"https://gitlab.com/api/v4/projects?{qs}", timeout=timeout)
    items = []
    for r in (data if isinstance(data, list) else [])[:limit]:
        pid = str(r.get("id") or "")
        path = str(r.get("path_with_namespace") or "").strip()
        if not pid or not path:
            continue
        desc = _clean_model_description(r.get("description") or "", 240)
        items.append({
            "id": pid,
            "source": "gitlab",
            "title": str(r.get("name") or path),
            "author": path.split("/", 1)[0],
            "type": "GitLab Repo",
            "baseModel": "",
            "downloads": 0,
            "likes": int(r.get("star_count") or 0),
            "updated": str(r.get("last_activity_at") or "")[:10],
            "thumbnail": "",
            "nsfw": False,
            "url": str(r.get("web_url") or f"https://gitlab.com/{path}"),
            "description": desc,
            "tags": [str(t) for t in (r.get("topics") or r.get("tag_list") or [])[:10]],
            "subfolder": _suggest_comfy_subfolder("", path, title=r.get("name") or path, description=desc, source="gitlab"),
        })
    return items


def _search_archive(q, limit=12, animation=False, timeout=8, sort_by=""):
    kw = (q or "").strip()
    ia_q = f"(safetensors OR gguf OR zip) AND ({kw})" if kw else "(safetensors OR gguf)"
    ia_sort = "publicdate desc" if sort_by == "Newest" else "downloads desc"
    qs = urlencode([
        ("q", ia_q),
        ("fl[]", "identifier"),
        ("fl[]", "title"),
        ("fl[]", "description"),
        ("fl[]", "downloads"),
        ("fl[]", "date"),
        ("fl[]", "creator"),
        ("rows", str(max(1, min(20, limit)))),
        ("sort[]", ia_sort),
        ("output", "json"),
    ])
    data, _ = _ext_get_json(f"https://archive.org/advancedsearch.php?{qs}", timeout=timeout)
    items = []
    for d in ((data.get("response") or {}).get("docs") or [])[:limit]:
        ident = str(d.get("identifier") or "").strip()
        if not ident:
            continue
        title = str(d.get("title") or ident)
        creator = d.get("creator")
        author = ", ".join(str(x) for x in creator[:2]) if isinstance(creator, list) else str(creator or "")
        desc = _clean_model_description(" ".join(d.get("description")) if isinstance(d.get("description"), list) else str(d.get("description") or ""), 240)
        items.append({
            "id": ident,
            "source": "archive",
            "title": title,
            "author": author[:60],
            "type": "Archive.org",
            "baseModel": "",
            "downloads": int(d.get("downloads") or 0),
            "likes": 0,
            "updated": str(d.get("date") or "")[:10],
            "thumbnail": "",
            "nsfw": False,
            "url": f"https://archive.org/details/{ident}",
            "description": desc,
            "tags": [],
            "subfolder": _suggest_comfy_subfolder("", title, title=title, description=desc, source="archive"),
        })
    return items


_BASE_MODEL_QUERY_MAP = {
    "Flux.1 D": ("flux", r"flux[._ -]?1?[._ -]?(?:d|dev)?\b|flux\b"),
    "Flux.1 S": ("flux schnell", r"flux.*schnell"),
    "Flux.1 Kontext": ("flux kontext", r"kontext"),
    "Flux.1 Krea": ("flux krea", r"krea"),
    "Flux.2 D": ("flux.2", r"flux[._ -]?2"),
    "Chroma": ("chroma", r"\bchroma\b"),
    "SDXL 1.0": ("sdxl", r"\bsdxl\b|stable[-_ ]?diffusion[-_ ]?xl"),
    "SDXL Lightning": ("sdxl lightning", r"sdxl.*lightning|lightning.*sdxl"),
    "SDXL Turbo": ("sdxl turbo", r"sdxl.*turbo|turbo.*sdxl"),
    "SDXL Hyper": ("sdxl hyper", r"sdxl.*hyper|hyper[-_ ]?sdxl"),
    "SD 1.5": ("sd1.5", r"\bsd[-_ ]?1[._]?5\b|stable[-_ ]?diffusion[-_ ]?v?1[._-]?5"),
    "SD 1.5 LCM": ("sd1.5 lcm", r"\blcm\b"),
    "SD 2.1": ("sd2.1", r"\bsd[-_ ]?2[._]?1\b"),
    "SD 3": ("sd3", r"\bsd[-_ ]?3(?:\.0)?\b"),
    "SD 3.5": ("sd3.5", r"\bsd[-_ ]?3[._]?5\b"),
    "SD 3.5 Large": ("sd3.5 large", r"\bsd[-_ ]?3[._]?5.*large"),
    "SD 3.5 Medium": ("sd3.5 medium", r"\bsd[-_ ]?3[._]?5.*medium"),
    "Stable Cascade": ("stable cascade", r"cascade"),
    "Pony": ("pony", r"\bpony\b|pony[-_ ]?diffusion"),
    "Pony V7": ("pony v7", r"pony.*v?7"),
    "Illustrious": ("illustrious", r"illustrious"),
    "NoobAI": ("noobai", r"noob[-_ ]?ai"),
    "Anima": ("anima", r"\banima\b"),
    "PixArt a": ("pixart", r"pixart"),
    "PixArt E": ("pixart sigma", r"pixart"),
    "ZImageTurbo": ("z-image turbo", r"z[-_ ]?image"),
    "ZImageBase": ("z-image", r"z[-_ ]?image"),
    "Qwen": ("qwen image", r"qwen[-_ ]?image|\bqwen\b"),
    "HiDream": ("hidream", r"hidream"),
    "Hunyuan 1": ("hunyuan", r"hunyuan"),
    "Hunyuan Video": ("hunyuan video", r"hunyuan[-_ ]?video"),
    "Kolors": ("kolors", r"\bkolors\b"),
    "Lumina": ("lumina", r"\blumina\b"),
    "AuraFlow": ("auraflow", r"aura[-_ ]?flow"),
    "OmniGen": ("omnigen", r"omnigen"),
    "CogVideoX": ("cogvideox", r"cogvideo"),
    "Mochi": ("mochi", r"\bmochi\b"),
    "SVD": ("svd", r"\bsvd\b|stable[-_ ]?video[-_ ]?diffusion"),
    "MiniMax H3": ("minimax", r"minimax|hailuo"),
}

_TYPE_QUERY_HINTS = {
    "Checkpoint": "checkpoint",
    "LORA": "lora",
    "DoRA": "dora",
    "LoCon": "locon",
    "TextualInversion": "embedding",
    "Hypernetwork": "hypernetwork",
    "MotionModule": "animatediff",
    "Controlnet": "controlnet",
    "VAE": "vae",
    "Upscaler": "upscaler",
    "Poses": "pose",
    "AestheticGradient": "aesthetic",
    "Workflows": "comfyui workflow",
    "Wildcards": "wildcards",
}


def _base_model_hint(base_m):
    bm = str(base_m or "").strip()
    if not bm or bm == "All":
        return "", ""
    if bm in _BASE_MODEL_QUERY_MAP:
        return _BASE_MODEL_QUERY_MAP[bm]
    low = bm.lower()
    if low.startswith("wan video"):
        return "wan video", r"\bwan(?:2[._-]?\d)?\b|wan[-_ ]?video"
    if low.startswith("ltxv"):
        return "ltx", r"\bltx(?:v|[-_ ]?[12])?\b"
    tok = re.sub(r"[^\w.\s-]+", " ", low).strip()
    return tok, re.escape(tok) if tok else ""


def _build_cross_site_query(base_q, mtype="", base_m="", custom_tag="", hf_filter=""):
    parts = [str(base_q or "").strip()] if str(base_q or "").strip() else []
    low_joined = " ".join(parts).lower()
    bm_kw, _ = _base_model_hint(base_m)
    if bm_kw and bm_kw.lower() not in low_joined:
        parts.append(bm_kw)
        low_joined = " ".join(parts).lower()
    mt = str(mtype or "").strip()
    mt_kw = _TYPE_QUERY_HINTS.get(mt, "")
    if mt_kw and mt_kw.lower() not in low_joined:
        parts.append(mt_kw)
        low_joined = " ".join(parts).lower()
    ct = str(custom_tag or "").strip()
    if ct and ct.lower() not in low_joined:
        parts.append(ct)
        low_joined = " ".join(parts).lower()
    hf_flt = str(hf_filter or "").strip().lower()
    if hf_flt and hf_flt not in ("safetensors", "diffusers") and hf_flt.replace("-", " ") not in low_joined:
        if hf_flt in ("text-to-video", "image-to-video"):
            if "video" not in low_joined:
                parts.append("video")
        elif hf_flt == "depth-estimation":
            parts.append("depth")
        elif hf_flt == "image-segmentation":
            parts.append("segmentation")
    return " ".join(p for p in parts if p).strip()


def _matches_global_filters(item, flt):
    """Apply unified deep filters across heterogeneous site records."""
    src = str(item.get("source") or "").lower()
    nsfw_ok = flt.get("nsfw", True)
    if not nsfw_ok and item.get("nsfw"):
        return False

    username = str(flt.get("username") or "").strip().lower()
    if username:
        author = str(item.get("author") or "").lower()
        mid = str(item.get("id") or "").lower()
        if username not in author and not mid.startswith(username + "/"):
            return False

    period = str(flt.get("period") or "AllTime")
    period_days = {"Day": 1, "Week": 7, "Month": 30, "Year": 365}.get(period, 0)
    if period_days and src != "civitai":
        upd = str(item.get("updated") or "").strip()[:10]
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", upd):
            try:
                upd_t = time.mktime(time.strptime(upd, "%Y-%m-%d"))
                if (time.time() - upd_t) > period_days * 86400:
                    return False
            except Exception:
                pass

    hay = " ".join([
        str(item.get("id") or ""),
        str(item.get("title") or ""),
        str(item.get("type") or ""),
        str(item.get("baseModel") or ""),
        str(item.get("subfolder") or ""),
        str(item.get("description") or ""),
        " ".join(str(t) for t in (item.get("tags") or [])),
    ]).lower()

    mtype = str(flt.get("type") or "All").strip()
    if mtype and mtype != "All" and src != "civitai":
        sf = str(item.get("subfolder") or "").lower()
        if mtype in ("LORA", "LoCon", "DoRA"):
            if sf != "loras" and not re.search(r"\b(lora|locon|dora|lycoris)\b", hay):
                return False
        elif mtype == "Checkpoint":
            if sf not in ("checkpoints", "diffusion_models", "unet") and not re.search(r"\b(checkpoint|diffusers|text-to-image|safetensors)\b", hay):
                return False
        elif mtype == "Upscaler":
            if src != "openmodeldb" and sf != "upscale_models" and not re.search(r"upscal|esrgan|remacri|ultrasharp|animesharp", hay):
                return False
        elif mtype == "Controlnet":
            if sf != "controlnet" and not re.search(r"controlnet|t2i[-_ ]?adapter", hay):
                return False
        elif mtype == "VAE":
            if sf != "vae" and not re.search(r"\bvae\b", hay):
                return False
        elif mtype == "TextualInversion":
            if sf != "embeddings" and not re.search(r"embed|textual[-_ ]?inversion", hay):
                return False
        elif mtype == "Hypernetwork":
            if sf != "hypernetworks" and "hypernetwork" not in hay:
                return False
        elif mtype == "MotionModule":
            if sf not in ("animatediff_models", "animatediff_motion_lora") and not re.search(r"animatediff|motion[-_ ]?module", hay):
                return False
        elif mtype == "Poses":
            if sf != "poses" and not re.search(r"\bposes?\b", hay):
                return False
        elif mtype == "Workflows":
            if sf != "workflows" and not re.search(r"workflow", hay):
                return False
        elif mtype == "Wildcards":
            if sf != "wildcards" and not re.search(r"wildcard", hay):
                return False
        elif mtype == "AestheticGradient":
            if sf != "style_models" and "aesthetic" not in hay:
                return False

    base_m = str(flt.get("baseModel") or "All").strip()
    if base_m and base_m != "All" and src != "civitai":
        _, bm_re = _base_model_hint(base_m)
        if bm_re and not re.search(bm_re, hay, re.I):
            return False

    custom_tag = str(flt.get("tag") or "").strip().lower()
    if custom_tag and src != "civitai":
        toks = [t for t in re.split(r"[\s,]+", custom_tag) if len(t) >= 2]
        if toks and not all(tok in hay for tok in toks):
            return False

    hf_flt = str(flt.get("hfFilter") or "safetensors").strip().lower()
    if hf_flt and hf_flt != "safetensors":
        if hf_flt in ("text-to-video", "image-to-video"):
            if not re.search(r"video|i2v|t2v|wan|ltx|cogvideo|mochi|hunyuan[-_ ]?video|animatediff|motion", hay):
                return False
        elif hf_flt == "image-to-image":
            if not re.search(r"image-to-image|img2img|inpaint|edit|kontext|controlnet", hay):
                return False
        elif hf_flt == "depth-estimation":
            if not re.search(r"depth|midas|zoe", hay):
                return False
        elif hf_flt == "image-segmentation":
            if not re.search(r"segment|sam2?|mask|birefnet|rmbg|yolo|adetailer", hay):
                return False
        elif hf_flt == "diffusers":
            if src == "hf" and "diffusers" not in hay and item.get("type") == "safetensors":
                return False

    allow_comm = str(flt.get("allowCommercialUse") or "").strip()
    if allow_comm and src != "civitai":
        if re.search(r"\b(?:nc|non-?commercial|cc-by-nc)\b", hay):
            return False

    return True


def _sort_global_results(buckets, site_order, sort_mode):
    if not sort_mode or sort_mode == "Balanced":
        merged = []
        max_len = max((len(v) for v in buckets.values()), default=0)
        for i in range(max_len):
            for sid in site_order:
                if i < len(buckets[sid]):
                    merged.append(buckets[sid][i])
        return merged

    all_items = []
    for sid in site_order:
        all_items.extend(buckets.get(sid) or [])

    if sort_mode == "Most Liked":
        all_items.sort(key=lambda it: (int(it.get("likes") or 0), int(it.get("downloads") or 0)), reverse=True)
    elif sort_mode == "Highest Rated":
        all_items.sort(key=lambda it: (float(it.get("rating") or 0), int(it.get("likes") or 0), int(it.get("downloads") or 0)), reverse=True)
    elif sort_mode == "Newest":
        all_items.sort(key=lambda it: (str(it.get("updated") or ""), int(it.get("downloads") or 0), int(it.get("likes") or 0)), reverse=True)
    elif sort_mode == "Most Discussed":
        all_items.sort(key=lambda it: (int(it.get("comments") or 0), int(it.get("likes") or 0), int(it.get("downloads") or 0)), reverse=True)
    elif sort_mode == "Most Collected":
        all_items.sort(key=lambda it: (int(it.get("favorites") or 0), int(it.get("likes") or 0), int(it.get("downloads") or 0)), reverse=True)
    else:
        all_items.sort(key=lambda it: (int(it.get("downloads") or 0), int(it.get("likes") or 0)), reverse=True)
    return all_items


def _sources_search(qs):
    source = (qs.get("source", ["hf"])[0] or "hf").lower()
    q = (qs.get("q", [""])[0] or "").strip()[:160]
    sort = (qs.get("sort", [""])[0] or "").strip()
    limit = max(1, min(40, int(qs.get("limit", ["20"])[0] or 20)))
    animation = (qs.get("animation", ["false"])[0] or "false").lower() in ("true", "1", "yes")
    custom_tag = re.sub(r"[^\w\s.-]+", "", (qs.get("tag", [""])[0] or "")).strip()[:40]
    mtype = (qs.get("type", ["All"])[0] or "All").strip()
    base_m = (qs.get("baseModel", ["All"])[0] or "All").strip()
    period = (qs.get("period", ["AllTime"])[0] or "AllTime").strip()
    username = re.sub(r"[^\w.-]+", "", (qs.get("username", [""])[0] or "")).strip()[:60]
    allow_comm = (qs.get("allowCommercialUse", [""])[0] or "").strip()
    primary_only = (qs.get("primaryFileOnly", ["false"])[0] or "false").lower() in ("true", "1", "yes")
    nsfw = (qs.get("nsfw", ["true"])[0] or "true").lower() in ("true", "1", "yes")
    hf_filter = (qs.get("filter", ["safetensors"])[0] or "safetensors").strip()

    filters = {
        "q": q,
        "type": mtype,
        "baseModel": base_m,
        "period": period,
        "username": username,
        "tag": custom_tag,
        "allowCommercialUse": allow_comm,
        "primaryFileOnly": primary_only,
        "nsfw": nsfw,
        "hfFilter": hf_filter,
        "animation": animation,
    }
    ext_q = _build_cross_site_query(q, mtype=mtype, base_m=base_m, custom_tag=custom_tag, hf_filter=hf_filter)

    # Global parallel search across all 11 repositories
    if source == "all":
        per_site = max(6, min(14, limit // 3 if limit >= 18 else 8))
        single_qs_base = {k: list(v) for k, v in qs.items()}
        single_qs_base["limit"] = [str(per_site)]

        def _run_site(sid):
            try:
                if sid == "modelscope":
                    raw = _search_modelscope(ext_q, per_site, animation=animation, sort_by=sort)
                elif sid == "opencsg":
                    raw = _search_opencsg(ext_q, per_site, animation=animation, sort_by=sort)
                elif sid == "seaart":
                    raw = _search_seaart(ext_q, per_site, animation=animation)
                elif sid == "civarchive":
                    raw = _search_civarchive(ext_q, per_site, animation=animation)
                elif sid == "kaggle":
                    raw = _search_kaggle(ext_q, per_site, animation=animation)
                elif sid == "openmodeldb":
                    if mtype not in ("All", "", "Upscaler"):
                        return sid, [], None
                    raw = _search_openmodeldb(ext_q, per_site, animation=animation)
                elif sid == "gitlab":
                    raw = _search_gitlab(ext_q, per_site, animation=animation, sort_by=sort)
                elif sid == "archive":
                    raw = _search_archive(ext_q, per_site, animation=animation, sort_by=sort)
                else:
                    sub_qs = dict(single_qs_base)
                    sub_qs["source"] = [sid]
                    if sid == "civitai" and (not sort or sort == "Balanced"):
                        sub_qs["sort"] = ["Most Downloaded"]
                    elif sid == "hf":
                        hf_s = "likes" if sort in ("Most Liked", "Highest Rated") else ("lastModified" if sort == "Newest" else "downloads")
                        sub_qs["sort"] = [hf_s]
                        if hf_filter == "safetensors" and mtype in ("MotionModule",):
                            sub_qs["filter"] = ["text-to-video"]
                    elif sid == "github":
                        sub_qs["sort"] = ["updated" if sort == "Newest" else "stars"]
                    res = _sources_search(sub_qs)
                    raw = list(res.get("items") or [])
                filtered = [it for it in raw if _matches_global_filters(it, filters)]
                return sid, filtered, None
            except Exception as ex:
                return sid, [], str(ex)[:120]

        site_order = ["civitai", "hf", "modelscope", "opencsg", "seaart", "civarchive", "github", "openmodeldb", "kaggle", "gitlab", "archive"]
        buckets = {}
        stats = {}
        with ThreadPoolExecutor(max_workers=len(site_order)) as pool:
            for sid, sitems, err in pool.map(_run_site, site_order):
                buckets[sid] = sitems
                stats[sid] = {"count": len(sitems), "ok": err is None, "error": err or ""}

        merged = _sort_global_results(buckets, site_order, sort)
        return {"source": "all", "items": merged, "sources": stats, "sort": sort or "Balanced", "next": ""}

    if source == "modelscope":
        return {"source": "modelscope", "items": _search_modelscope(q, limit, animation=animation), "next": ""}
    if source == "opencsg":
        return {"source": "opencsg", "items": _search_opencsg(q, limit, animation=animation), "next": ""}
    if source == "seaart":
        return {"source": "seaart", "items": _search_seaart(q, limit, animation=animation), "next": ""}
    if source == "civarchive":
        return {"source": "civarchive", "items": _search_civarchive(q, limit, animation=animation), "next": ""}
    if source == "kaggle":
        return {"source": "kaggle", "items": _search_kaggle(q, limit, animation=animation), "next": ""}
    if source == "openmodeldb":
        return {"source": "openmodeldb", "items": _search_openmodeldb(q, limit, animation=animation), "next": ""}
    if source == "gitlab":
        return {"source": "gitlab", "items": _search_gitlab(q, limit, animation=animation), "next": ""}
    if source == "archive":
        return {"source": "archive", "items": _search_archive(q, limit, animation=animation), "next": ""}

    if source == "civitai":
        # Allow pasting a direct Civitai model URL or id:<num>
        civ_m = re.match(r"^(?:https?://(?:www\.)?civitai\.(?:com|red)/models/|id:)(\d{1,12})(?:[/?#].*)?$", q, re.IGNORECASE)
        if civ_m:
            mid_direct = civ_m[1]
            m_data, domain = _civitai_fetch(f"/api/v1/models/{mid_direct}", timeout=12)
            raw_vers = m_data.get("modelVersions") or []
            mtype_item = m_data.get("type") or ""
            vers = [
                _normalize_civitai_version(v, model_type=mtype_item, include_files=False, domain=domain)
                for v in raw_vers[:16]
            ]
            v0 = vers[0] if vers else {}
            stats_obj = m_data.get("stats") or {}
            direct_items = [{
                "id": str(m_data.get("id", mid_direct)),
                "versionId": v0.get("id", ""),
                "versionName": v0.get("name", ""),
                "source": "civitai",
                "title": m_data.get("name") or "",
                "author": (m_data.get("creator") or {}).get("username") or "",
                "type": mtype_item,
                "baseModel": v0.get("baseModel", ""),
                "downloads": int(stats_obj.get("downloadCount") or 0),
                "likes": int(stats_obj.get("thumbsUpCount") or stats_obj.get("favoriteCount") or 0),
                "thumbsDown": int(stats_obj.get("thumbsDownCount") or 0),
                "comments": int(stats_obj.get("commentCount") or 0),
                "favorites": int(stats_obj.get("favoriteCount") or stats_obj.get("collectedCount") or 0),
                "rating": round(float(stats_obj.get("rating") or 0), 2),
                "ratingCount": int(stats_obj.get("ratingCount") or 0),
                "allowCommercialUse": m_data.get("allowCommercialUse") or [],
                "updated": v0.get("publishedAt", ""),
                "thumbnail": v0.get("thumbnail", ""),
                "nsfw": bool(m_data.get("nsfw")),
                "url": f"https://{domain}/models/{m_data.get('id', mid_direct)}",
                "description": v0.get("description", ""),
                "tags": [str(t) for t in (m_data.get("tags") or [])[:12] if str(t).strip()],
                "versionsCount": len(raw_vers),
                "versions": vers,
                "triggerWords": list(v0.get("triggerWords") or []),
                "subfolder": _suggest_comfy_subfolder(
                    mtype_item,
                    title=m_data.get("name") or "",
                    version_name=v0.get("name", ""),
                    base_model=v0.get("baseModel", ""),
                    tags=m_data.get("tags") or [],
                    description=v0.get("description", ""),
                    source="civitai",
                ),
            }]
            return {"source": "civitai", "apiDomain": domain, "items": direct_items, "next": ""}

        params = {"limit": str(limit)}
        if q:
            params["query"] = q
        mtype = (qs.get("type", [""])[0] or "").strip()
        if mtype and mtype != "All":
            params["types"] = mtype
        base_m = (qs.get("baseModel", [""])[0] or "").strip()
        if base_m and base_m != "All":
            params["baseModels"] = base_m
        elif animation and mtype != "MotionModule":   # those belong to SD 1.5
            params["baseModels"] = _civitai_video_bases()
        if custom_tag:
            params["tag"] = custom_tag
        allowed_sorts = (
            "Highest Rated",
            "Most Downloaded",
            "Most Liked",
            "Most Discussed",
            "Most Collected",
            "Most Images",
            "Newest",
        )
        params["sort"] = sort if sort in allowed_sorts else "Most Downloaded"
        period = (qs.get("period", [""])[0] or "").strip()
        if period in ("AllTime", "Year", "Month", "Week", "Day"):
            params["period"] = period
        username = re.sub(r"[^\w.-]+", "", (qs.get("username", [""])[0] or "")).strip()[:60]
        if username:
            params["username"] = username
        primary_only = (qs.get("primaryFileOnly", ["false"])[0] or "false").lower() in ("true", "1", "yes")
        if primary_only:
            params["primaryFileOnly"] = "true"
        allow_comm = (qs.get("allowCommercialUse", [""])[0] or "").strip()
        if allow_comm in ("None", "Image", "RentCivit", "Rent", "Sell"):
            params["allowCommercialUse"] = allow_comm
        nsfw = (qs.get("nsfw", ["true"])[0] or "true").lower() in ("true", "1", "yes")
        params["nsfw"] = "true" if nsfw else "false"
        cursor = (qs.get("cursor", [""])[0] or "").strip()
        if cursor:
            params["cursor"] = cursor
        data, domain = _civitai_fetch("/api/v1/models?" + urlencode(params, doseq=True))
        raw_models = data.get("items") or []
        items = []
        for m in raw_models:
            raw_vers = m.get("modelVersions") or []
            mtype_item = m.get("type") or ""
            vers = [
                _normalize_civitai_version(v, model_type=mtype_item, include_files=False, domain=domain)
                for v in raw_vers[:16]
            ]
            v0 = vers[0] if vers else {}
            stats_obj = m.get("stats") or {}
            items.append({
                "id": str(m.get("id", "")),
                "versionId": v0.get("id", ""),
                "versionName": v0.get("name", ""),
                "source": "civitai",
                "title": m.get("name") or "",
                "author": (m.get("creator") or {}).get("username") or "",
                "type": mtype_item,
                "baseModel": v0.get("baseModel", ""),
                "downloads": int(stats_obj.get("downloadCount") or 0),
                "likes": int(stats_obj.get("thumbsUpCount") or stats_obj.get("favoriteCount") or 0),
                "thumbsDown": int(stats_obj.get("thumbsDownCount") or 0),
                "comments": int(stats_obj.get("commentCount") or 0),
                "favorites": int(stats_obj.get("favoriteCount") or stats_obj.get("collectedCount") or 0),
                "rating": round(float(stats_obj.get("rating") or 0), 2),
                "ratingCount": int(stats_obj.get("ratingCount") or 0),
                "allowCommercialUse": m.get("allowCommercialUse") or [],
                "updated": v0.get("publishedAt", ""),
                "thumbnail": v0.get("thumbnail", ""),
                "nsfw": bool(m.get("nsfw")),
                "url": f"https://{domain}/models/{m.get('id', '')}",
                "description": v0.get("description", ""),
                "tags": [str(t) for t in (m.get("tags") or [])[:12] if str(t).strip()],
                "versionsCount": len(raw_vers),
                "versions": vers,
                "triggerWords": list(v0.get("triggerWords") or []),
                "subfolder": _suggest_comfy_subfolder(
                    mtype_item,
                    title=m.get("name") or "",
                    version_name=v0.get("name", ""),
                    base_model=v0.get("baseModel", ""),
                    tags=m.get("tags") or [],
                    description=v0.get("description", ""),
                    source="civitai",
                ),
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
        anim_clause = " (animation OR animatediff OR video OR i2v OR t2v)" if animation else ""
        user_clause = f" user:{username}" if username else ""
        gh_kw = _build_cross_site_query(q, mtype=mtype, base_m=base_m, custom_tag=custom_tag, hf_filter=hf_filter)
        gh_q = (gh_kw + " " if gh_kw else "") + "(safetensors OR gguf OR lora OR comfyui OR checkpoint OR adetailer)" + anim_clause + user_clause
        gh_sort = sort if sort in ("stars", "updated") else "stars"
        params = {"q": gh_q.strip(), "sort": gh_sort, "order": "desc", "per_page": str(limit)}
        data, _hdrs = _ext_get_json("https://api.github.com/search/repositories?" + urlencode(params))
        items = []
        for r in data.get("items") or []:
            rname = r.get("name") or ""
            rfull = r.get("full_name") or ""
            rdesc = str(r.get("description") or "")[:240]
            rtopics = [str(t) for t in (r.get("topics") or [])[:10] if str(t).strip()]
            items.append({
                "id": rfull,
                "source": "github",
                "title": rname,
                "author": (r.get("owner") or {}).get("login") or "",
                "type": "GitHub Repo",
                "baseModel": (r.get("license") or {}).get("spdx_id") or "",
                "downloads": 0,
                "likes": int(r.get("stargazers_count") or 0),
                "updated": str(r.get("pushed_at") or "")[:10],
                "thumbnail": "",
                "nsfw": False,
                "tags": rtopics,
                "url": r.get("html_url") or "",
                "description": rdesc,
                "subfolder": _suggest_comfy_subfolder("", rfull or rname, title=rname, tags=rtopics, description=rdesc, source="github"),
            })
        return {"source": "github", "items": items, "next": ""}

    # Default: Hugging Face (supports image/diffusers/safetensors models & animation/video pipeline tags)
    hf_sort = sort if sort in ("downloads", "likes", "lastModified", "trendingScore") else "downloads"
    hf_queries = [("image-to-video", limit), ("text-to-video", limit)] if animation else [(hf_filter, limit)]
    raw_hf = []
    seen_hf = set()
    bm_kw, _ = _base_model_hint(base_m)
    mt_kw = _TYPE_QUERY_HINTS.get(mtype, "") if mtype and mtype != "All" else ""
    hf_parts = []
    for part in (q, bm_kw, mt_kw, custom_tag):
        p = str(part or "").strip()
        if p and p.lower() not in " ".join(hf_parts).lower():
            hf_parts.append(p)
    hf_search_q = " ".join(hf_parts).strip()
    for flt, lim in hf_queries:
        params = [("limit", str(lim)), ("sort", hf_sort), ("filter", flt)]
        if hf_search_q:
            params.append(("search", hf_search_q))
        if username:
            params.append(("author", username))
        for ex in ("downloads", "likes", "lastModified", "pipeline_tag", "gated", "tags"):
            params.append(("expand[]", ex))
        try:
            data, _hdrs = _ext_get_json(f"{HF}/api/models?" + urlencode(params))
            for m in (data if isinstance(data, list) else []):
                mid = m.get("id") or ""
                if mid and mid not in seen_hf:
                    seen_hf.add(mid)
                    raw_hf.append(m)
        except Exception:
            if not animation:
                raise
            continue
    if animation:
        raw_hf.sort(key=lambda m: int(m.get("downloads") or 0), reverse=True)
        raw_hf = raw_hf[:limit]
    items = []
    for m in raw_hf:
        mid = m.get("id") or ""
        parts = mid.split("/", 1)
        mtags = [str(t) for t in m.get("tags") or [] if str(t).strip()]
        bm_tag = next((t.split(":", 1)[1].split("/")[-1] for t in mtags if t.startswith("base_model:") and ":" in t and not t.startswith("base_model:finetune:") and not t.startswith("base_model:adapter:")), "")
        items.append({
            "id": mid,
            "source": "hf",
            "title": parts[1] if len(parts) > 1 else mid,
            "author": parts[0] if len(parts) > 1 else "",
            "type": m.get("pipeline_tag") or ("video" if animation else hf_filter),
            "baseModel": bm_tag[:60],
            "downloads": int(m.get("downloads") or 0),
            "likes": int(m.get("likes") or 0),
            "updated": str(m.get("lastModified") or "")[:10],
            "thumbnail": "",
            "nsfw": False,
            "gated": bool(m.get("gated")),
            "tags": [t for t in mtags if t.lower() in ("lora", "controlnet", "diffusers") or t.startswith("base_model:") or t.startswith("license:")][:14],
            "url": f"{HF}/{mid}",
            "subfolder": _suggest_comfy_subfolder(
                m.get("pipeline_tag"),
                mid,
                title=parts[1] if len(parts) > 1 else mid,
                base_model=bm_tag,
                tags=mtags,
                source="hf",
            ),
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
        req_vid = (qs.get("versionId", [""])[0] or "").strip()
        data, domain = _civitai_fetch(f"/api/v1/models/{item_id}")
        mtype = data.get("type") or ""
        mtitle = data.get("name") or ""
        mtags = data.get("tags") or []
        versions = [
            _normalize_civitai_version(v, model_type=mtype, include_files=True, domain=domain, model_title=mtitle, model_tags=mtags)
            for v in (data.get("modelVersions") or [])[:20]
        ]
        files = []
        for ver in versions:
            files.extend(ver.get("files") or [])
        active_ver = next((ver for ver in versions if req_vid and ver["id"] == req_vid), versions[0] if versions else None)
        return {
            "source": "civitai",
            "apiDomain": domain,
            "id": item_id,
            "title": mtitle,
            "type": mtype,
            "versionId": active_ver["id"] if active_ver else "",
            "baseModel": active_ver["baseModel"] if active_ver else "",
            "description": active_ver["description"] if active_ver else "",
            "triggerWords": list(active_ver["triggerWords"]) if active_ver else [],
            "versions": versions,
            "files": files,
        }

    if source == "github":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid GitHub repository")
        rels, _hdrs = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}/releases?per_page=10")
        files = []
        for rel in (rels if isinstance(rels, list) else []):
            tag = rel.get("tag_name") or ""
            rdesc = _clean_model_description(rel.get("body") or "", 400)
            for a in rel.get("assets") or []:
                fname = os.path.basename(str(a.get("name") or ""))
                ext = os.path.splitext(fname)[1].lower()
                if ext not in DOWNLOADABLE_EXTS:
                    continue
                sf, sf_reason = _classify_comfy_subfolder(
                    "",
                    fname,
                    title=item_id,
                    version_name=tag,
                    description=rdesc,
                    source="github",
                )
                files.append({
                    "name": fname,
                    "version": tag,
                    "baseModel": "",
                    "size": int(a.get("size") or 0),
                    "url": str(a.get("browser_download_url") or ""),
                    "sha": "",
                    "ext": ext,
                    "archive": ext in ARCHIVE_EXTS,
                    "pickle": ext in PICKLE_EXTS,
                    "triggerWords": [],
                    "description": rdesc,
                    "subfolder": sf,
                    "subfolderReason": sf_reason,
                })
        return {"source": "github", "id": item_id, "title": item_id, "files": files}

    if source == "modelscope":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid ModelScope model id")
        mf, _ = _ext_get_json(f"https://www.modelscope.cn/api/v1/models/{quote(item_id, safe='/')}/repo/files?Revision=master&Recursive=true", timeout=12)
        files = []
        for f in ((mf.get("Data") or {}).get("Files") or []):
            if f.get("Type") != "blob":
                continue
            fp = str(f.get("Path") or "")
            if not fp or ".." in fp.split("/"):
                continue
            fname = os.path.basename(fp)
            ext = os.path.splitext(fname)[1].lower()
            if ext not in DOWNLOADABLE_EXTS:
                continue
            sha = str(f.get("Sha256") or "").lower()
            sf, sf_reason = _classify_comfy_subfolder("", fname, title=item_id, source="modelscope", path=fp)
            files.append({
                "name": fname,
                "path": fp,
                "version": "master",
                "baseModel": "",
                "size": int(f.get("Size") or 0),
                "url": f"https://www.modelscope.cn/models/{quote(item_id, safe='/')}/resolve/master/{quote(fp, safe='/')}",
                "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                "ext": ext,
                "archive": ext in ARCHIVE_EXTS,
                "pickle": ext in PICKLE_EXTS,
                "triggerWords": [],
                "subfolder": sf,
                "subfolderReason": sf_reason,
            })
        return {"source": "modelscope", "id": item_id, "title": item_id, "files": files}

    if source == "opencsg":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid OpenCSG model id")
        of, _ = _ext_get_json(f"https://hub.opencsg.com/api/v1/models/{quote(item_id, safe='/')}/all_files", timeout=12)
        files = []
        for f in (of.get("data") or []):
            if f.get("type") not in ("file", "blob", None):
                continue
            fp = str(f.get("path") or "")
            if not fp or ".." in fp.split("/"):
                continue
            fname = os.path.basename(fp)
            ext = os.path.splitext(fname)[1].lower()
            if ext not in DOWNLOADABLE_EXTS:
                continue
            sha = str(f.get("lfs_sha256") or "").lower()
            sf, sf_reason = _classify_comfy_subfolder("", fname, title=item_id, source="opencsg", path=fp)
            files.append({
                "name": fname,
                "path": fp,
                "version": "main",
                "baseModel": "",
                "size": int(f.get("size") or 0),
                "url": f"https://hub.opencsg.com/api/v1/models/{quote(item_id, safe='/')}/resolve/{quote(fp, safe='/')}",
                "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                "ext": ext,
                "archive": ext in ARCHIVE_EXTS,
                "pickle": ext in PICKLE_EXTS,
                "triggerWords": [],
                "subfolder": sf,
                "subfolderReason": sf_reason,
            })
        return {"source": "opencsg", "id": item_id, "title": item_id, "files": files}

    if source == "archive":
        if not re.fullmatch(r"[\w.-]{1,120}", item_id):
            raise ValueError("Invalid Internet Archive identifier")
        meta, _ = _ext_get_json(f"https://archive.org/metadata/{quote(item_id)}", timeout=12)
        files = []
        for f in (meta.get("files") or []):
            fname = str(f.get("name") or "")
            if not fname or ".." in fname.split("/"):
                continue
            ext = os.path.splitext(fname)[1].lower()
            if ext not in DOWNLOADABLE_EXTS:
                continue
            sha = str(f.get("sha256") or "").lower()
            sf, sf_reason = _classify_comfy_subfolder("", os.path.basename(fname), title=item_id, source="archive", path=fname)
            files.append({
                "name": os.path.basename(fname),
                "path": fname,
                "version": "archive",
                "baseModel": "",
                "size": int(f.get("size") or 0),
                "url": f"https://archive.org/download/{quote(item_id)}/{quote(fname, safe='/')}",
                "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                "ext": ext,
                "archive": ext in ARCHIVE_EXTS,
                "pickle": ext in PICKLE_EXTS,
                "triggerWords": [],
                "subfolder": sf,
                "subfolderReason": sf_reason,
            })
        return {"source": "archive", "id": item_id, "title": item_id, "files": files}

    if source == "gitlab":
        if not re.fullmatch(r"\d{1,12}", item_id):
            raise ValueError("Invalid GitLab project id")
        rels, _ = _ext_get_json(f"https://gitlab.com/api/v4/projects/{item_id}/releases", timeout=12)
        files = []
        for rel in (rels if isinstance(rels, list) else []):
            tag = str(rel.get("tag_name") or "")
            for link in ((rel.get("assets") or {}).get("links") or []):
                u = str(link.get("direct_asset_url") or link.get("url") or "")
                fname = os.path.basename(urlparse(u).path) or str(link.get("name") or "")
                ext = os.path.splitext(fname)[1].lower()
                if ext not in DOWNLOADABLE_EXTS or not _is_allowed_ext_url(u, allow_cdn=True):
                    continue
                sf, sf_reason = _classify_comfy_subfolder("", fname, version_name=tag, source="gitlab")
                files.append({
                    "name": fname,
                    "version": tag,
                    "baseModel": "",
                    "size": 0,
                    "url": u,
                    "sha": "",
                    "ext": ext,
                    "archive": ext in ARCHIVE_EXTS,
                    "pickle": ext in PICKLE_EXTS,
                    "triggerWords": [],
                    "subfolder": sf,
                    "subfolderReason": sf_reason,
                })
        return {"source": "gitlab", "id": item_id, "title": item_id, "files": files, "note": "" if files else "No direct release weights found — click Source to browse the GitLab repo."}

    if source == "openmodeldb":
        if not re.fullmatch(r"[\w.-]{1,120}", item_id):
            raise ValueError("Invalid OpenModelDB model id")
        d, _ = _ext_get_json(f"https://cdn.jsdelivr.net/gh/OpenModelDB/open-model-database@main/data/models/{quote(item_id)}.json", timeout=10)
        files = []
        ext_links = []
        for res in (d.get("resources") or []):
            sha = str(res.get("sha256") or "").lower()
            size = int(res.get("size") or 0)
            ext = "." + str(res.get("type") or "pth").lstrip(".").lower()
            for u in (res.get("urls") or []):
                u_str = str(u or "").strip()
                if not u_str.startswith("https://"):
                    continue
                if _is_allowed_ext_url(u_str, allow_cdn=False):
                    fname = os.path.basename(urlparse(u_str).path) or f"{item_id}{ext}"
                    files.append({
                        "name": fname,
                        "version": str(res.get("platform") or "pytorch"),
                        "baseModel": str(d.get("architecture") or ""),
                        "size": size,
                        "url": u_str,
                        "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
                        "ext": ext,
                        "pickle": ext in PICKLE_EXTS,
                        "triggerWords": [],
                        "subfolder": "upscale_models",
                        "subfolderReason": "OpenModelDB upscaler → upscale_models/",
                    })
                else:
                    ext_links.append(u_str)
        note = "" if files else f"External host download on OpenModelDB ({len(ext_links)} link{'s' if len(ext_links) != 1 else ''}). Click Source to download."
        return {"source": "openmodeldb", "id": item_id, "title": str(d.get("name") or item_id), "files": files, "note": note, "pageUrl": f"https://openmodeldb.info/models/{item_id}"}

    if source in ("seaart", "civarchive", "kaggle"):
        page_url = (
            f"https://www.seaart.ai/models/detail/{item_id}" if source == "seaart"
            else f"https://www.kaggle.com/models/{item_id}" if source == "kaggle"
            else f"https://civarchive.com/search?q={quote(item_id)}"
        )
        note = (
            "Direct downloads on SeaArt require opening the model page." if source == "seaart"
            else "Kaggle model weights require signing in on Kaggle. Click Source to download." if source == "kaggle"
            else "CivArchive indexes mirrors across Tensor.Art, Shakker, PixAI & more. Click Source to open mirror links."
        )
        return {"source": source, "id": item_id, "title": item_id, "files": [], "note": note, "pageUrl": page_url}

    # Hugging Face repo file tree + lightweight repo metadata for smart folder detection
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
        raise ValueError("Invalid Hugging Face repository id")
    hf_pipe = ""
    hf_tags = []
    hf_base = ""
    try:
        hf_info, _ = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}", timeout=8)
        if isinstance(hf_info, dict):
            hf_pipe = str(hf_info.get("pipeline_tag") or "")
            hf_tags = [str(t) for t in (hf_info.get("tags") or [])[:24] if str(t).strip()]
            bm = (hf_info.get("cardData") or {}).get("base_model") if isinstance(hf_info.get("cardData"), dict) else ""
            hf_base = ", ".join(str(x) for x in bm[:3]) if isinstance(bm, list) else str(bm or "")
    except Exception:
        pass
    tree, _hdrs = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}/tree/main?recursive=true")
    files = []
    for f in (tree if isinstance(tree, list) else []):
        fp = str(f.get("path") or "")
        if not fp or ".." in fp.split("/"):
            continue
        fname = os.path.basename(fp)
        ext = os.path.splitext(fname)[1].lower()
        if ext not in DOWNLOADABLE_EXTS:
            continue
        sha = str((f.get("lfs") or {}).get("oid") or "").lower()
        sf, sf_reason = _classify_comfy_subfolder(
            hf_pipe,
            fname,
            title=item_id,
            base_model=hf_base,
            tags=hf_tags,
            source="hf",
            path=fp,
        )
        files.append({
            "name": fname,
            "path": fp,
            "version": "main",
            "baseModel": hf_base,
            "size": int(f.get("size") or 0),
            "url": f"{HF}/{quote(item_id, safe='/')}/resolve/main/{quote(fp, safe='/')}",
            "sha": sha if re.fullmatch(r"[0-9a-f]{64}", sha) else "",
            "ext": ext,
            "archive": ext in ARCHIVE_EXTS,
            "pickle": ext in PICKLE_EXTS,
            "triggerWords": [],
            "subfolder": sf,
            "subfolderReason": sf_reason,
        })
    return {"source": "hf", "id": item_id, "title": item_id, "files": files}


def _parse_a1111_parameters(text):
    """Best-effort parser for Automatic1111-style `parameters` metadata strings."""
    out = {}
    s = str(text or "").strip()
    if not s:
        return out
    neg_idx = s.find("\nNegative prompt:")
    steps_match = re.search(r"(?:^|\n)(Steps:\s*\d[^\n]*)", s)
    if neg_idx >= 0:
        out["prompt"] = s[:neg_idx].strip()
        rest = s[neg_idx + len("\nNegative prompt:"):]
        if steps_match and steps_match.start() > neg_idx:
            out["negativePrompt"] = s[neg_idx + len("\nNegative prompt:"):steps_match.start()].strip()
        else:
            out["negativePrompt"] = rest.strip()
    elif steps_match:
        out["prompt"] = s[:steps_match.start()].strip()
    else:
        out["prompt"] = s
    if steps_match:
        kv_line = steps_match.group(1)
        for m in re.finditer(r"([A-Za-z][A-Za-z0-9 _/-]{1,28}):\s*(\"[^\"]*\"|[^,]+)", kv_line):
            k = m.group(1).strip().lower()
            v = m.group(2).strip().strip('"')
            if k == "steps":
                out.setdefault("steps", v)
            elif k == "sampler":
                out.setdefault("sampler", v)
            elif k in ("cfg scale", "cfg"):
                out.setdefault("cfgScale", v)
            elif k == "seed":
                out.setdefault("seed", v)
            elif k == "size":
                out.setdefault("size", v)
            elif k == "model":
                out.setdefault("model", v)
            elif k == "clip skip":
                out.setdefault("clipSkip", v)
            elif k in ("schedule type", "scheduler"):
                out.setdefault("scheduler", v)
    return out


def _extract_comfy_prompt_texts(comfy_raw):
    """Best-effort extraction of positive/negative prompts from embedded ComfyUI JSON."""
    if not comfy_raw:
        return "", ""
    data = comfy_raw
    if isinstance(comfy_raw, str):
        try:
            data = json.loads(comfy_raw)
        except Exception:
            return "", ""
    if not isinstance(data, dict):
        return "", ""
    graph = data.get("prompt") if isinstance(data.get("prompt"), dict) else data
    if isinstance(graph, str):
        try:
            graph = json.loads(graph)
        except Exception:
            return "", ""
    if not isinstance(graph, dict):
        return "", ""
    pos_texts, neg_texts = [], []
    # Map sampler node inputs to identify positive vs negative node ids when available
    pos_ids, neg_ids = set(), set()
    for node in graph.values():
        if not isinstance(node, dict):
            continue
        inps = node.get("inputs")
        if not isinstance(inps, dict):
            continue
        if isinstance(inps.get("positive"), list) and inps["positive"]:
            pos_ids.add(str(inps["positive"][0]))
        if isinstance(inps.get("negative"), list) and inps["negative"]:
            neg_ids.add(str(inps["negative"][0]))
    for nid, node in graph.items():
        if not isinstance(node, dict):
            continue
        ctype = str(node.get("class_type") or "").lower()
        if not any(k in ctype for k in ("cliptextencode", "textencode", "prompt", "string")):
            continue
        inps = node.get("inputs")
        if not isinstance(inps, dict):
            continue
        txt = ""
        for key in ("text", "prompt", "text_g", "text_l", "value"):
            val = inps.get(key)
            if isinstance(val, str) and val.strip():
                txt = val.strip()
                break
        if not txt or len(txt) < 3:
            continue
        title = str((node.get("_meta") or {}).get("title") or "").lower()
        sid = str(nid)
        if sid in neg_ids or "negative" in title or "neg" == title.strip():
            neg_texts.append(txt)
        elif sid in pos_ids or "positive" in title or "cliptextencode" in ctype:
            pos_texts.append(txt)
    # Deduplicate while preserving order
    pos = next((t for t in pos_texts if t not in neg_texts), "")
    neg = neg_texts[0] if neg_texts else ""
    return pos, neg


def _as_meta_dict(val):
    if isinstance(val, dict):
        return val
    if isinstance(val, str) and val.strip().startswith("{"):
        try:
            parsed = json.loads(val)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            return {}
    return {}


def _extract_civitai_generation_meta(img):
    """Extract author prompt and generation settings across Civitai v1, v2 nested, JSON-string, A1111, and ComfyUI meta shapes."""
    img_d = img if isinstance(img, dict) else {}
    raw_meta = _as_meta_dict(img_d.get("meta"))
    nested = _as_meta_dict(raw_meta.get("meta"))
    gen_sub = _as_meta_dict(img_d.get("generation")) or _as_meta_dict(raw_meta.get("generation"))
    sources = (raw_meta, nested, gen_sub, img_d)

    def pick_str(*keys):
        for src in sources:
            for k in keys:
                val = src.get(k)
                if isinstance(val, str) and val.strip():
                    return val.strip()
        return ""

    def pick_val(*keys):
        for src in sources:
            for k in keys:
                val = src.get(k)
                if val is not None and val != "":
                    return val
        return None

    prompt = pick_str("prompt", "Prompt", "positivePrompt", "positive_prompt", "Positive prompt", "positive")
    if not prompt:
        for src in sources:
            plist = src.get("prompts")
            if isinstance(plist, list):
                joined = next((str(x).strip() for x in plist if isinstance(x, str) and x.strip()), "")
                if joined:
                    prompt = joined
                    break
    neg = pick_str("negativePrompt", "Negative prompt", "negative_prompt", "negative")
    sampler = pick_str("sampler", "Sampler")
    scheduler = pick_str("scheduler", "Scheduler", "schedule type", "Schedule type")
    steps = pick_val("steps", "Steps")
    cfg = pick_val("cfgScale", "CFG scale", "cfg", "cfg_scale")
    seed = pick_val("seed", "Seed")
    model = pick_str("Model", "model", "Model hash")
    size_str = pick_str("Size", "size")
    clip_skip = pick_val("Clip skip", "clipSkip", "clip_skip")

    if not prompt:
        params_txt = pick_str("parameters", "Parameters")
        if params_txt:
            parsed = _parse_a1111_parameters(params_txt)
            prompt = prompt or parsed.get("prompt", "")
            neg = neg or parsed.get("negativePrompt", "")
            sampler = sampler or parsed.get("sampler", "")
            scheduler = scheduler or parsed.get("scheduler", "")
            if steps is None:
                steps = parsed.get("steps")
            if cfg is None:
                cfg = parsed.get("cfgScale")
            if seed is None:
                seed = parsed.get("seed")
            model = model or parsed.get("model", "")
            size_str = size_str or parsed.get("size", "")
            if clip_skip is None:
                clip_skip = parsed.get("clipSkip")

    if not prompt:
        comfy_raw = pick_val("comfy", "workflow")
        if comfy_raw:
            c_pos, c_neg = _extract_comfy_prompt_texts(comfy_raw)
            prompt = prompt or c_pos
            neg = neg or c_neg

    return {
        "prompt": str(prompt or ""),
        "negativePrompt": str(neg or ""),
        "sampler": str(sampler or ""),
        "scheduler": str(scheduler or ""),
        "steps": steps,
        "cfgScale": cfg,
        "seed": seed,
        "model": str(model or ""),
        "size": str(size_str or ""),
        "clipSkip": clip_skip,
    }


def _merge_gen_meta(base, extra):
    """Merge extracted generation metadata field-by-field without clobbering existing values."""
    out = dict(base or {})
    for k, v in (extra or {}).items():
        if v is None or v == "":
            continue
        if out.get(k) in (None, ""):
            out[k] = v
    return out


def _extract_embedded_prompt_from_bytes(raw_bytes):
    """Parse A1111/ComfyUI generation metadata from PNG tEXt/iTXt/zTXt, JPEG EXIF/COM, or WebP EXIF/XMP chunks."""
    if not raw_bytes or len(raw_bytes) < 16:
        return {}
    texts = []
    # PNG chunks
    if raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        pos = 8
        total = len(raw_bytes)
        while pos + 8 <= total:
            clen = struct.unpack(">I", raw_bytes[pos:pos + 4])[0]
            ctype = raw_bytes[pos + 4:pos + 8]
            cdata = raw_bytes[pos + 8:pos + 8 + clen]
            pos += 12 + clen
            if ctype == b"IEND":
                break
            if ctype == b"tEXt" and b"\x00" in cdata:
                k, v = cdata.split(b"\x00", 1)
                ks = k.decode("latin1", errors="ignore").lower()
                if ks in ("parameters", "prompt", "workflow", "comment", "description"):
                    texts.append((ks, v.decode("utf-8", errors="replace")))
            elif ctype == b"zTXt" and b"\x00" in cdata:
                k, rest = cdata.split(b"\x00", 1)
                if len(rest) > 1:
                    ks = k.decode("latin1", errors="ignore").lower()
                    if ks in ("parameters", "prompt", "workflow"):
                        try:
                            dec = zlib.decompress(rest[1:])
                            texts.append((ks, dec.decode("utf-8", errors="replace")))
                        except Exception:
                            pass
            elif ctype == b"iTXt" and b"\x00" in cdata:
                k, rest = cdata.split(b"\x00", 1)
                ks = k.decode("latin1", errors="ignore").lower()
                if ks in ("parameters", "prompt", "workflow", "comment", "description") and len(rest) >= 2:
                    comp_flag = rest[0]
                    parts = rest[2:].split(b"\x00", 2)
                    if len(parts) == 3:
                        val_b = parts[2]
                        if comp_flag == 1:
                            try:
                                val_b = zlib.decompress(val_b)
                            except Exception:
                                continue
                        texts.append((ks, val_b.decode("utf-8", errors="replace")))
    else:
        # JPEG / WebP best-effort scan for UNICODE\0 or ASCII\0 EXIF UserComment with A1111 parameters
        for marker in (b"UNICODE\x00", b"ASCII\x00\x00\x00"):
            idx = raw_bytes.find(marker)
            if idx >= 0:
                tail = raw_bytes[idx + len(marker):idx + len(marker) + 32768]
                if marker.startswith(b"UNICODE"):
                    try:
                        decoded = tail.decode("utf-16be", errors="ignore").split("\x00", 1)[0]
                        if "Negative prompt:" not in decoded and "Steps:" not in decoded:
                            decoded = tail.decode("utf-16le", errors="ignore").split("\x00", 1)[0]
                    except Exception:
                        decoded = ""
                else:
                    decoded = tail.decode("utf-8", errors="ignore").split("\x00", 1)[0]
                if decoded and ("Steps:" in decoded or "Negative prompt:" in decoded or decoded.strip().startswith("{")):
                    texts.append(("parameters", decoded))
                    break

    merged = {}
    for k, v in texts:
        if k == "parameters":
            parsed = _parse_a1111_parameters(v)
            if parsed.get("prompt") or parsed.get("steps"):
                merged = _merge_gen_meta(merged, parsed)
            else:
                cp, cn = _extract_comfy_prompt_texts(v)
                if cp or cn:
                    merged = _merge_gen_meta(merged, {"prompt": cp, "negativePrompt": cn})
        elif k in ("prompt", "workflow"):
            cp, cn = _extract_comfy_prompt_texts(v)
            if cp or cn:
                merged = _merge_gen_meta(merged, {"prompt": cp, "negativePrompt": cn})
    return merged


def _extract_embedded_prompt_from_url(img_url, timeout=8):
    """Fetch embedded generation metadata directly from a safe Civitai CDN image URL."""
    u = str(img_url or "").strip()
    if not u or not _is_safe_media_url(u):
        return {}
    # Civitai resized URLs (/width=NNN/ or /anim=false,width=NNN/) strip EXIF/PNG info; prefer /original=true/
    candidates = []
    if re.search(r"/[^/]*width=\d+[^/]*/", u):
        candidates.append(re.sub(r"/[^/]*width=\d+[^/]*/", "/original=true/", u))
    candidates.append(u)
    headers = {"User-Agent": "SL-Multitasker/1.0"}
    for cand in candidates:
        if not _is_safe_media_url(cand):
            continue
        try:
            with _EXT_OPENER.open(Request(cand, headers=headers), timeout=timeout) as resp:
                # Cap read at 3 MB — PNG metadata chunks sit near start; large files stop quickly
                raw = resp.read(3 * 1024 * 1024)
            meta = _extract_embedded_prompt_from_bytes(raw)
            if meta.get("prompt") or meta.get("negativePrompt"):
                return meta
        except Exception:
            continue
    return {}


def _normalize_civitai_gallery_item(img, domain):
    u = str(img.get("url") or "").strip()
    if not u or not _is_safe_media_url(u):
        return None
    tp = str(img.get("type") or "").lower()
    is_video = tp == "video" or u.lower().split("?")[0].endswith((".mp4", ".webm", ".mov"))
    nsfw_lvl = img.get("nsfwLevel")
    is_nsfw = bool(img.get("nsfw")) or (
        isinstance(nsfw_lvl, int) and nsfw_lvl >= 4
    ) or (
        isinstance(nsfw_lvl, str) and nsfw_lvl.strip().lower() in ("mature", "x", "xxx", "r")
    )
    stats_obj = img.get("stats") if isinstance(img.get("stats"), dict) else {}
    reactions = (
        int(stats_obj.get("likeCount") or 0)
        + int(stats_obj.get("heartCount") or 0)
        + int(stats_obj.get("laughCount") or 0)
        + int(stats_obj.get("cryCount") or 0)
    )
    img_id = str(img.get("id") or "")
    return {
        "id": img_id,
        "url": u,
        "mediaType": "video" if is_video else "image",
        "width": int(img.get("width") or 0),
        "height": int(img.get("height") or 0),
        "nsfw": is_nsfw,
        "nsfwLevel": str(nsfw_lvl or ""),
        "username": str(img.get("username") or ""),
        "postId": str(img.get("postId") or ""),
        "postUrl": f"https://{domain}/images/{img_id}" if img_id else "",
        "createdAt": str(img.get("createdAt") or "")[:10],
        "stats": {
            "reactions": reactions,
            "likes": int(stats_obj.get("likeCount") or 0),
            "hearts": int(stats_obj.get("heartCount") or 0),
            "comments": int(stats_obj.get("commentCount") or 0),
        },
        "meta": _extract_civitai_generation_meta(img),
    }


def _parse_civitai_resources(payload):
    """Normalize resource list from Civitai generation data payload."""
    out = []
    seen = set()
    candidates = []
    if isinstance(payload.get("resources"), list):
        candidates.extend(payload["resources"])
    meta_obj = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}
    if isinstance(meta_obj.get("civitaiResources"), list):
        candidates.extend(meta_obj["civitaiResources"])
    for r in candidates:
        if not isinstance(r, dict):
            continue
        name = str(r.get("modelName") or r.get("name") or "").strip()
        ver_name = str(r.get("modelVersionName") or r.get("versionName") or r.get("version") or "").strip()
        rtype = str(r.get("modelType") or r.get("type") or "").strip()
        if not name and not ver_name:
            continue
        key = (name.lower(), ver_name.lower(), rtype.lower())
        if key in seen:
            continue
        seen.add(key)
        out.append({
            "name": name or rtype or "Resource",
            "versionName": ver_name,
            "type": rtype,
            "weight": r.get("weight"),
        })
        if len(out) >= 12:
            break
    return out


def _extract_trpc_generation_payload(raw):
    """Unwrap Civitai tRPC image.getGenerationData response into normalized meta, base size, and resources."""
    if not isinstance(raw, dict):
        return {}, 0, 0, []
    result = raw.get("result") if isinstance(raw.get("result"), dict) else {}
    data = result.get("data") if isinstance(result.get("data"), dict) else raw
    node = data.get("json") if isinstance(data.get("json"), dict) else data
    if not isinstance(node, dict):
        return {}, 0, 0, []
    gen_meta = _extract_civitai_generation_meta(node)
    base_w = 0
    base_h = 0
    meta_obj = node.get("meta") if isinstance(node.get("meta"), dict) else {}
    try:
        base_w = int(meta_obj.get("width") or node.get("width") or 0)
    except (TypeError, ValueError):
        base_w = 0
    try:
        base_h = int(meta_obj.get("height") or node.get("height") or 0)
    except (TypeError, ValueError):
        base_h = 0
    if (not base_w or not base_h) and gen_meta.get("size"):
        sm = re.match(r"^(\d{2,4})\s*[x×]\s*(\d{2,4})$", str(gen_meta["size"]).strip(), re.I)
        if sm:
            base_w = base_w or int(sm.group(1))
            base_h = base_h or int(sm.group(2))
    resources = _parse_civitai_resources(node)
    return gen_meta, base_w, base_h, resources


def _sources_image_meta(qs):
    image_id = (qs.get("id", [""])[0] or "").strip()
    img_url = (qs.get("url", [""])[0] or "").strip()
    refresh = (qs.get("refresh", ["0"])[0] or "0").lower() in ("1", "true", "yes")
    if not re.fullmatch(r"\d{1,12}", image_id):
        raise ValueError("Valid Civitai image id required")
    now = time.monotonic()
    if not refresh:
        with _image_meta_cache_lock:
            cached = _image_meta_cache.get(image_id)
            if cached:
                ttl = 900 if cached[1].get("found") else 45
                if now - cached[0] < ttl:
                    return cached[1]

    meta = _extract_civitai_generation_meta({})
    base_w = 0
    base_h = 0
    resources = []
    source_used = ""
    checked = []
    errors = []

    def absorb(new_meta, bw=0, bh=0, res=None, src_label=""):
        nonlocal meta, base_w, base_h, resources, source_used
        before_prompt = bool(meta.get("prompt"))
        meta = _merge_gen_meta(meta, new_meta)
        if not base_w and bw:
            base_w = int(bw)
        if not base_h and bh:
            base_h = int(bh)
        if (not base_w or not base_h) and meta.get("size"):
            sm = re.match(r"^(\d{2,4})\s*[x×]\s*(\d{2,4})$", str(meta["size"]).strip(), re.I)
            if sm:
                base_w = base_w or int(sm.group(1))
                base_h = base_h or int(sm.group(2))
        if not resources and res:
            resources = res
        if src_label and (meta.get("prompt") and not before_prompt or not source_used):
            source_used = src_label

    # 1. Official REST API with withMeta=true & browsingLevel=31
    had_ok_payload = False
    try:
        rdata, domain = _civitai_fetch(f"/api/v1/images?imageId={image_id}&withMeta=true&nsfw=true&browsingLevel=31", timeout=10)
        checked.append(f"{domain}:rest")
        for im in (rdata.get("items") or []):
            if str(im.get("id") or "") == image_id or len(rdata.get("items") or []) == 1:
                had_ok_payload = True
                m1 = _extract_civitai_generation_meta(im)
                raw_meta = im.get("meta") if isinstance(im.get("meta"), dict) else {}
                try:
                    meta_bw = int(raw_meta.get("width") or 0)
                except (TypeError, ValueError):
                    meta_bw = 0
                try:
                    meta_bh = int(raw_meta.get("height") or 0)
                except (TypeError, ValueError):
                    meta_bh = 0
                absorb(m1, meta_bw, meta_bh, _parse_civitai_resources(im), f"{domain}:rest")
                if not img_url and im.get("url"):
                    img_url = str(im.get("url") or "")
                break
    except Exception as e:
        errors.append(str(e)[:120])

    # 2. Civitai tRPC image.getGenerationData across both .red and .com when first omits prompt
    if not meta.get("prompt"):
        for payload_obj in ({"json": {"id": int(image_id), "authed": True}}, {"json": {"id": int(image_id)}}):
            trpc_input = quote(json.dumps(payload_obj, separators=(",", ":")), safe="")
            for trpc_domain in ("civitai.red", "civitai.com"):
                try:
                    trpc_data, _hdrs = _ext_get_json(f"https://{trpc_domain}/api/trpc/image.getGenerationData?input={trpc_input}", timeout=10)
                    checked.append(f"{trpc_domain}:trpc")
                    if isinstance(trpc_data, dict) and trpc_data.get("error"):
                        errors.append(f"{trpc_domain} tRPC returned error")
                        continue
                    had_ok_payload = True
                    m2, bw, bh, res = _extract_trpc_generation_payload(trpc_data)
                    if m2.get("prompt") or m2.get("negativePrompt") or res or m2.get("steps"):
                        absorb(m2, bw, bh, res, f"{trpc_domain}:trpc")
                    if meta.get("prompt"):
                        break
                except Exception as e:
                    errors.append(str(e)[:120])
            if meta.get("prompt"):
                break

    # 3. Civitai tRPC image.get fallback
    if not meta.get("prompt"):
        try:
            trpc_input = quote(json.dumps({"json": {"id": int(image_id)}}, separators=(",", ":")), safe="")
            trpc_data, domain = _civitai_fetch(f"/api/trpc/image.get?input={trpc_input}", timeout=10)
            checked.append(f"{domain}:trpc-get")
            if isinstance(trpc_data, dict) and not trpc_data.get("error"):
                had_ok_payload = True
                m3, bw, bh, res = _extract_trpc_generation_payload(trpc_data)
                if m3.get("prompt") or m3.get("negativePrompt") or res or m3.get("steps"):
                    absorb(m3, bw, bh, res, f"{domain}:trpc-get")
            elif isinstance(trpc_data, dict) and trpc_data.get("error"):
                errors.append(f"{domain} tRPC image.get returned error")
        except Exception as e:
            errors.append(str(e)[:120])

    # 4. Direct embedded PNG/JPEG/WebP metadata extraction from original CDN image (skip videos)
    clean_img_path = img_url.lower().split("?", 1)[0]
    if not meta.get("prompt") and img_url and not clean_img_path.endswith((".mp4", ".webm", ".mov", ".mkv")):
        try:
            emb = _extract_embedded_prompt_from_url(img_url, timeout=8)
            checked.append("cdn:embedded")
            had_ok_payload = True
            if emb.get("prompt") or emb.get("negativePrompt"):
                absorb(emb, 0, 0, None, "cdn:embedded")
        except Exception as e:
            errors.append(str(e)[:120])

    found = bool(meta.get("prompt"))
    all_failed = bool(errors) and not had_ok_payload
    note = ""
    if not found:
        if all_failed:
            note = f"Could not reach Civitai ({errors[0]})."
        elif errors and not source_used:
            note = f"No prompt found (some endpoints failed: {errors[0]})."
        else:
            note = "Checked Civitai API and image file — no prompt metadata was shared for this image."

    payload = {
        "ok": True,
        "id": image_id,
        "found": found,
        "lookupError": all_failed,
        "note": note,
        "checked": checked,
        "source": source_used,
        "baseWidth": int(base_w or 0),
        "baseHeight": int(base_h or 0),
        "resources": resources,
        "meta": meta,
    }
    if not all_failed:
        with _image_meta_cache_lock:
            if len(_image_meta_cache) > 300:
                _image_meta_cache.clear()
            _image_meta_cache[image_id] = (now, payload)
    return payload


def _fetch_civitai_gallery(model_id, version_id="", sort="Most Reactions", period="AllTime", nsfw=True, cursor="", limit=24):
    versions = []
    model_info = {}
    eff_vid = str(version_id or "").strip()
    if model_id and re.fullmatch(r"\d{1,12}", str(model_id)) and not cursor:
        versions, _d, model_info = _get_civitai_model_versions(model_id)
        if not eff_vid and versions:
            eff_vid = versions[0]["id"]
    elif model_id and re.fullmatch(r"\d{1,12}", str(model_id)):
        with _model_versions_cache_lock:
            cached = _model_versions_cache.get(str(model_id))
            if cached:
                versions = cached[1]
                model_info = cached[3]

    params = {
        "limit": str(max(1, min(40, int(limit or 24)))),
        "sort": sort if sort in ("Most Reactions", "Most Comments", "Newest") else "Most Reactions",
        "period": period if period in ("AllTime", "Year", "Month", "Week", "Day") else "AllTime",
        "withMeta": "true",
        "browsingLevel": "31" if nsfw else "1",
    }
    if eff_vid and re.fullmatch(r"\d{1,12}", eff_vid):
        params["modelVersionId"] = eff_vid
    elif model_id and re.fullmatch(r"\d{1,12}", str(model_id)):
        params["modelId"] = str(model_id)
    else:
        raise ValueError("Valid Civitai modelId or modelVersionId required")
    params["nsfw"] = "true" if nsfw else "false"
    if cursor:
        params["cursor"] = str(cursor)

    data, domain = _civitai_fetch("/api/v1/images?" + urlencode(params), timeout=14)
    raw_items = data.get("items") or []
    items = []
    for im in raw_items:
        norm = _normalize_civitai_gallery_item(im, domain)
        if norm:
            items.append(norm)
    next_cursor = str((data.get("metadata") or {}).get("nextCursor") or "")
    # Fallback strictly within the requested version (never mixing sibling versions!)
    if not items and not cursor and model_id and re.fullmatch(r"\d{1,12}", str(model_id)):
        try:
            mdata, domain = _civitai_fetch(f"/api/v1/models/{model_id}", timeout=12)
            for v in (mdata.get("modelVersions") or []):
                if eff_vid and str(v.get("id") or "") != eff_vid:
                    continue
                for im in (v.get("images") or []):
                    norm = _normalize_civitai_gallery_item(im, domain)
                    if norm and (nsfw or not norm["nsfw"]):
                        items.append(norm)
                break
        except Exception:
            pass
    active_ver = next((ver for ver in versions if eff_vid and ver["id"] == eff_vid), versions[0] if versions else None)
    return {
        "apiDomain": domain,
        "versionId": active_ver["id"] if active_ver else eff_vid,
        "activeVersion": active_ver,
        "versions": versions,
        "modelInfo": model_info,
        "items": items,
        "next": next_cursor,
    }


def _sources_gallery(qs):
    source = (qs.get("source", ["civitai"])[0] or "civitai").lower()
    item_id = (qs.get("id", [""])[0] or "").strip()
    version_id = (qs.get("versionId", [""])[0] or "").strip()
    sort = (qs.get("sort", ["Most Reactions"])[0] or "Most Reactions").strip()
    period = (qs.get("period", ["AllTime"])[0] or "AllTime").strip()
    nsfw = (qs.get("nsfw", ["true"])[0] or "true").lower() in ("true", "1", "yes")
    cursor = (qs.get("cursor", [""])[0] or "").strip()
    limit = max(1, min(40, int(qs.get("limit", ["24"])[0] or 24)))

    if source == "civitai":
        res = _fetch_civitai_gallery(item_id, version_id=version_id, sort=sort, period=period, nsfw=nsfw, cursor=cursor, limit=limit)
        active_ver = res.get("activeVersion") or {}
        return {
            "source": "civitai",
            "id": item_id,
            "matched": True,
            "triggerWords": list(active_ver.get("triggerWords") or []),
            **res,
        }

    if source == "local":
        cat = (qs.get("category", ["checkpoints"])[0] or "checkpoints").strip()
        rel_path = (qs.get("relPath", [""])[0] or "").replace("\\", "/").strip()
        if not rel_path:
            raise ValueError("Missing local model relPath")
        disc = discover_comfyui(force=False)
        key = f"{cat}:{rel_path}"
        meta = (disc.get("modelMeta") or {}).get(key) or {}
        mid = str(meta.get("civitaiModelId") or "")
        vid = version_id or str(meta.get("civitaiVersionId") or "")
        note = ""
        if not mid and cat in ("checkpoints", "loras", "diffusion_models", "embeddings"):
            ident = identify_model_via_civitai(cat, rel_path)
            if ident.get("ok"):
                meta = ident.get("meta") or meta
                mid = str(meta.get("civitaiModelId") or "")
                vid = version_id or str(meta.get("civitaiVersionId") or "")
            else:
                note = ident.get("error") or "No Civitai hash match found for this file."
        if mid:
            res = _fetch_civitai_gallery(mid, version_id=vid, sort=sort, period=period, nsfw=nsfw, cursor=cursor, limit=limit)
            active_ver = res.get("activeVersion") or {}
            ver_trigs = list(active_ver.get("triggerWords") or []) if active_ver else list(meta.get("triggerWords") or [])[:16]
            return {
                "source": "local",
                "matched": True,
                "civitaiModelId": mid,
                "civitaiVersionId": str(meta.get("civitaiVersionId") or ""),
                "modelMeta": meta,
                "triggerWords": ver_trigs,
                "note": note,
                **res,
            }
        return {
            "source": "local",
            "matched": False,
            "items": [],
            "versions": [],
            "next": "",
            "modelMeta": meta,
            "triggerWords": list(meta.get("triggerWords") or [])[:16],
            "note": note or "This custom file was not matched by hash or filename on Civitai.",
        }

    if source == "hf":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid Hugging Face repository id")
        tree, _hdrs = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}/tree/main?recursive=true")
        img_exts = (".png", ".jpg", ".jpeg", ".webp")
        imgs = []
        for f in (tree if isinstance(tree, list) else []):
            fp = str(f.get("path") or "")
            if not fp or ".." in fp.split("/"):
                continue
            low = fp.lower()
            if not low.endswith(img_exts):
                continue
            rank = 0 if any(k in low for k in ("sample", "preview", "example", "showcase", "grid", "output")) else 1
            imgs.append((rank, fp))
        imgs.sort(key=lambda x: (x[0], x[1].lower()))
        items = []
        for idx, (_r, fp) in enumerate(imgs[:limit]):
            u = f"{HF}/{quote(item_id, safe='/')}/resolve/main/{quote(fp, safe='/')}"
            items.append({
                "id": f"hf-{idx}-{os.path.basename(fp)}",
                "url": u,
                "mediaType": "image",
                "width": 0,
                "height": 0,
                "nsfw": False,
                "nsfwLevel": "None",
                "username": item_id.split("/")[0],
                "postId": "",
                "postUrl": f"{HF}/{item_id}",
                "createdAt": "",
                "stats": {"reactions": 0, "likes": 0, "hearts": 0, "comments": 0},
                "meta": {"prompt": "", "negativePrompt": "", "sampler": "", "steps": None, "cfgScale": None, "seed": None, "model": item_id, "size": fp, "clipSkip": None},
            })
        return {"source": "hf", "id": item_id, "matched": bool(items), "items": items, "next": "", "note": "" if items else "No preview images stored in this Hugging Face repository."}

    if source == "github":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid GitHub repository")
        data, _hdrs = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}/contents")
        img_exts = (".png", ".jpg", ".jpeg", ".webp", ".gif")
        items = []
        for idx, f in enumerate(data if isinstance(data, list) else []):
            name = str(f.get("name") or "")
            dl = str(f.get("download_url") or "")
            if name.lower().endswith(img_exts) and _is_safe_media_url(dl):
                items.append({
                    "id": f"gh-{idx}-{name}",
                    "url": dl,
                    "mediaType": "image",
                    "width": 0,
                    "height": 0,
                    "nsfw": False,
                    "nsfwLevel": "None",
                    "username": item_id.split("/")[0],
                    "postId": "",
                    "postUrl": f"https://github.com/{item_id}",
                    "createdAt": "",
                    "stats": {"reactions": 0, "likes": 0, "hearts": 0, "comments": 0},
                    "meta": {"prompt": "", "negativePrompt": "", "sampler": "", "steps": None, "cfgScale": None, "seed": None, "model": item_id, "size": name, "clipSkip": None},
                })
        return {"source": "github", "id": item_id, "matched": bool(items), "items": items, "next": "", "note": "" if items else "No preview images found in the root of this GitHub repository."}

    raise ValueError("Unsupported gallery source")


_model_tips_cache = {}
_model_tips_cache_lock = threading.Lock()


def _normalize_sampler_scheduler(raw_sampler, raw_scheduler=""):
    """Map Civitai/A1111 sampler & scheduler labels into ComfyUI names cleanly."""
    s_raw = str(raw_sampler or "").strip()
    sc_raw = str(raw_scheduler or "").strip()
    low = re.sub(r"\s+", " ", s_raw.lower()).strip()
    sc_low = re.sub(r"\s+", " ", sc_raw.lower()).strip()

    sched = ""
    if "karras" in sc_low:
        sched = "karras"
    elif "exponential" in sc_low:
        sched = "exponential"
    elif "sgm" in sc_low:
        sched = "sgm_uniform"
    elif "ddim" in sc_low:
        sched = "ddim_uniform"
    elif "simple" in sc_low:
        sched = "simple"
    elif "beta" in sc_low:
        sched = "beta"
    elif "normal" in sc_low or "automatic" in sc_low or "align" in sc_low:
        sched = "normal"

    if not sched:
        if "karras" in low:
            sched = "karras"
        elif "exponential" in low:
            sched = "exponential"
        elif "sgm" in low:
            sched = "sgm_uniform"
        elif "simple" in low:
            sched = "simple"
        elif "beta" in low:
            sched = "beta"

    cleaned = re.sub(r"\b(karras|exponential|sgm[_ ]?uniform|simple|normal|beta)\b", "", low).strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    sampler_map = {
        "euler": "euler",
        "euler a": "euler_ancestral",
        "euler ancestral": "euler_ancestral",
        "euler_ancestral": "euler_ancestral",
        "euler_a": "euler_ancestral",
        "heun": "heun",
        "dpm2": "dpm_2",
        "dpm2 a": "dpm_2_ancestral",
        "dpm2 ancestral": "dpm_2_ancestral",
        "dpm++ 2s a": "dpmpp_2s_ancestral",
        "dpm++ 2s ancestral": "dpmpp_2s_ancestral",
        "dpm++ 2m": "dpmpp_2m",
        "dpmpp_2m": "dpmpp_2m",
        "dpm++ 2m sde": "dpmpp_2m_sde",
        "dpmpp_2m_sde": "dpmpp_2m_sde",
        "dpm++ 2m sde gpu": "dpmpp_2m_sde_gpu",
        "dpm++ sde": "dpmpp_sde",
        "dpmpp_sde": "dpmpp_sde",
        "dpm++ sde gpu": "dpmpp_sde_gpu",
        "dpm++ 3m sde": "dpmpp_3m_sde",
        "ddim": "ddim",
        "unipc": "uni_pc",
        "uni_pc": "uni_pc",
        "lcm": "lcm",
        "res_multistep": "res_multistep",
        "ipndm": "ipndm",
    }
    sampler = sampler_map.get(cleaned) or sampler_map.get(low) or s_raw.lower().replace(" ", "_")
    return sampler, sched


def _median_num(vals):
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    mid = n // 2
    return s[mid] if n % 2 else (s[mid - 1] + s[mid]) / 2.0


def _split_prompt_tokens(txt):
    return [p.strip() for p in re.split(r"[\r\n,]+", str(txt or "")) if p.strip()]


def _clean_tag_for_count(tok):
    t = re.sub(r"^\(+|\)+$", "", tok).strip()
    t = re.sub(r":\s*-?\d+(?:\.\d+)?$", "", t).strip()
    return re.sub(r"\s+", " ", t.lower())


def _parse_example_dims(item, meta):
    w = int(item.get("width") or 0)
    h = int(item.get("height") or 0)
    sz = str(meta.get("size") or "").strip()
    m = re.match(r"^(\d{2,4})\s*[x×]\s*(\d{2,4})$", sz, re.I)
    if m:
        mw, mh = int(m.group(1)), int(m.group(2))
        if mw >= 256 and mh >= 256:
            return mw, mh
    if w >= 256 and h >= 256:
        return w, h
    return 0, 0


def _analyze_model_gallery(items, model_author="", trigger_words=None, version_desc=""):
    from collections import Counter

    author_low = str(model_author or "").strip().lower()
    sampler_counts = Counter()
    sched_counts = Counter()
    clip_counts = Counter()
    size_counts = Counter()
    qual_counts = Counter()
    neg_counts = Counter()
    steps_vals = []
    cfg_vals = []
    tag_counts = []
    natural_count = 0
    tag_prompt_count = 0
    neg_prompt_total = 0
    analyzed_count = 0
    examples = []

    KNOWN_QUALITY_RE = re.compile(
        r"^(?:masterpiece|best quality|amazing quality|very aesthetic|absurdres|highres|"
        r"newest|recent|latest|ultra[- ]detailed|intricate details?|photorealistic|realistic|"
        r"score_\d+(?:_up)?|year \d{4}|general|sensitive|safe|cinematic lighting|8k|4k|uhd)$",
        re.I,
    )

    for it in items:
        meta = it.get("meta") if isinstance(it.get("meta"), dict) else {}
        prompt = str(meta.get("prompt") or "").strip()
        neg = str(meta.get("negativePrompt") or "").strip()
        raw_samp = str(meta.get("sampler") or "").strip()
        raw_sched = str(meta.get("scheduler") or "").strip()
        samp, sched = _normalize_sampler_scheduler(raw_samp, raw_sched)
        steps_val = None
        cfg_val = None
        clip_val = None
        seed_val = meta.get("seed")
        try:
            if meta.get("steps") is not None:
                sv = int(float(meta["steps"]))
                if 1 <= sv <= 150:
                    steps_val = sv
        except (TypeError, ValueError):
            pass
        try:
            if meta.get("cfgScale") is not None:
                cv = round(float(meta["cfgScale"]), 2)
                if 0.1 <= cv <= 30.0:
                    cfg_val = cv
        except (TypeError, ValueError):
            pass
        try:
            if meta.get("clipSkip") is not None:
                cl = int(float(meta["clipSkip"]))
                if 1 <= cl <= 12:
                    clip_val = cl
        except (TypeError, ValueError):
            pass
        w, h = _parse_example_dims(it, meta)

        is_author = bool(it.get("isAuthor")) or (author_low and str(it.get("username") or "").strip().lower() == author_low)
        has_useful_meta = bool(prompt or steps_val or cfg_val or samp)
        if has_useful_meta:
            analyzed_count += 1
        if samp:
            sampler_counts[samp] += 1
        if sched:
            sched_counts[sched] += 1
        elif raw_samp:
            sched_counts["normal"] += 1
        if steps_val is not None:
            steps_vals.append(steps_val)
        if cfg_val is not None:
            cfg_vals.append(cfg_val)
        if clip_val is not None:
            clip_counts[clip_val] += 1
        if w and h:
            size_counts[(w, h)] += 1

        if prompt:
            toks = _split_prompt_tokens(prompt)
            if len(toks) >= 5:
                tag_prompt_count += 1
                tag_counts.append(len(toks))
            else:
                natural_count += 1
            seen_q = set()
            for tok in toks[:10]:
                ct = _clean_tag_for_count(tok)
                if not ct or len(ct) > 48 or ct in seen_q:
                    continue
                if KNOWN_QUALITY_RE.match(ct) or len(toks) >= 6:
                    seen_q.add(ct)
                    qual_counts[ct] += 1

        if neg:
            neg_prompt_total += 1
            seen_n = set()
            for tok in _split_prompt_tokens(neg)[:18]:
                ct = _clean_tag_for_count(tok)
                if not ct or len(ct) > 48 or ct in seen_n:
                    continue
                seen_n.add(ct)
                neg_counts[ct] += 1

        if prompt or (steps_val and cfg_val):
            reactions = int((it.get("stats") or {}).get("reactions") or 0)
            examples.append({
                "id": str(it.get("id") or ""),
                "url": str(it.get("url") or ""),
                "postUrl": str(it.get("postUrl") or ""),
                "username": str(it.get("username") or (model_author if is_author else "") or "Creator"),
                "isAuthor": is_author,
                "reactions": reactions,
                "prompt": prompt,
                "negativePrompt": neg,
                "steps": steps_val,
                "cfgScale": cfg_val,
                "sampler": samp or raw_samp,
                "scheduler": sched or raw_sched,
                "rawSampler": raw_samp,
                "clipSkip": clip_val,
                "width": w,
                "height": h,
                "seed": seed_val,
            })

    # Prioritize author examples (especially ones with prompts), then highest-reaction community examples
    examples.sort(key=lambda x: (0 if x["isAuthor"] else 1, 0 if x["prompt"] else 1, -x["reactions"]))

    top_sampler = sampler_counts.most_common(1)[0] if sampler_counts else None
    top_sched = sched_counts.most_common(1)[0] if sched_counts else None
    top_clip = clip_counts.most_common(1)[0] if clip_counts else None
    top_sizes = [{"width": wh[0], "height": wh[1], "count": cnt} for wh, cnt in size_counts.most_common(2)]

    steps_med = round(_median_num(steps_vals)) if steps_vals else None
    cfg_med = round(_median_num(cfg_vals), 1) if cfg_vals else None
    if cfg_med is not None and abs(cfg_med - round(cfg_med)) < 0.05:
        cfg_med = float(round(cfg_med))

    prompt_total = tag_prompt_count + natural_count
    prompt_style = "natural" if natural_count > tag_prompt_count else ("tags" if tag_prompt_count else "unknown")
    avg_tags = round(sum(tag_counts) / len(tag_counts)) if tag_counts else 0

    min_q_hits = 2 if prompt_total >= 4 else 1
    common_quality = [
        tag for tag, cnt in qual_counts.most_common(24)
        if cnt >= min_q_hits and (KNOWN_QUALITY_RE.match(tag) or cnt >= max(2, prompt_total // 2))
    ][:8]
    min_n_hits = 2 if neg_prompt_total >= 4 else 1
    common_negative = [
        tag for tag, cnt in neg_counts.most_common(24)
        if cnt >= min_n_hits
    ][:8]

    tips = []
    if analyzed_count > 0:
        parts = []
        if top_sampler:
            s_lbl = top_sampler[0] + (f" / {top_sched[0]}" if top_sched else "")
            parts.append(s_lbl)
        if steps_med is not None:
            s_rng = f" ({min(steps_vals)}–{max(steps_vals)})" if min(steps_vals) != max(steps_vals) else ""
            parts.append(f"{steps_med} steps{s_rng}")
        if cfg_med is not None:
            c_rng = f" ({min(cfg_vals):g}–{max(cfg_vals):g})" if min(cfg_vals) != max(cfg_vals) else ""
            parts.append(f"CFG {cfg_med:g}{c_rng}")
        if top_clip and len(clip_counts) >= 1:
            parts.append(f"CLIP skip {top_clip[0]}")
        if parts:
            tips.append(f"Gallery sweet spot ({analyzed_count} imgs): " + " · ".join(parts) + ".")

    if top_sizes:
        sz = top_sizes[0]
        tips.append(f"Most common output size in gallery: {sz['width']}×{sz['height']} ({sz['count']}/{len(items)} images).")

    if prompt_total > 0:
        if prompt_style == "tags":
            lead = f", frequently opening with: {', '.join(common_quality[:4])}" if common_quality else ""
            tips.append(f"Gallery prompts average ~{avg_tags} comma tags{lead}.")
        else:
            tips.append("Gallery creators mainly use natural-language scene descriptions rather than tag lists.")

    if common_negative:
        tips.append(f"Frequent negative prompt terms: {', '.join(common_negative[:5])}.")

    author_with_prompt = [ex for ex in examples if ex["isAuthor"] and ex["prompt"]]
    if author_with_prompt:
        ax = author_with_prompt[0]
        a_bits = []
        if ax.get("cfgScale") is not None:
            a_bits.append(f"CFG {ax['cfgScale']:g}")
        if ax.get("steps"):
            a_bits.append(f"{ax['steps']} steps")
        if ax.get("sampler"):
            a_bits.append(ax["sampler"] + (f" / {ax['scheduler']}" if ax.get("scheduler") else ""))
        who = f"@{ax['username']}" if ax.get("username") else "the author"
        if a_bits:
            tips.append(f"Author {who}'s showcase uses " + " · ".join(a_bits) + ".")

    if version_desc and len(tips) < 5:
        for sent in re.split(r"(?<=[.!?])\s+", version_desc):
            low_s = sent.lower()
            if 20 <= len(sent) <= 180 and any(k in low_s for k in ("cfg", "step", "sampler", "clip", "vae", "hires", "adetailer", "recommend")):
                tips.append(f"Author note: {sent.strip()}")
                break

    consensus = {
        "sampler": {"value": top_sampler[0], "count": top_sampler[1], "total": sum(sampler_counts.values())} if top_sampler else None,
        "scheduler": {"value": top_sched[0], "count": top_sched[1], "total": sum(sched_counts.values())} if top_sched else None,
        "steps": {"median": steps_med, "min": min(steps_vals), "max": max(steps_vals), "count": len(steps_vals)} if steps_vals else None,
        "cfg": {"median": cfg_med, "min": min(cfg_vals), "max": max(cfg_vals), "count": len(cfg_vals)} if cfg_vals else None,
        "clipSkip": {"value": top_clip[0], "count": top_clip[1], "total": sum(clip_counts.values())} if top_clip else None,
        "sizes": top_sizes,
    }
    return {
        "totalImages": len(items),
        "analyzedCount": analyzed_count,
        "authorCount": sum(1 for ex in examples if ex["isAuthor"]),
        "authorWithPromptCount": len(author_with_prompt),
        "consensus": consensus,
        "promptPatterns": {
            "style": prompt_style,
            "avgTagCount": avg_tags,
            "commonQualityTags": common_quality,
            "commonNegativeTags": common_negative,
            "triggerWords": list(trigger_words or [])[:16],
        },
        "tips": tips,
        "examples": examples[:12],
    }


def _comfy_model_tips(qs):
    """Build generation tips and author showcase prompts from a local model's Civitai gallery."""
    cat = (qs.get("category", ["checkpoints"])[0] or "checkpoints").strip()
    rel_path = (qs.get("relPath", [""])[0] or "").replace("\\", "/").strip()
    do_identify = (qs.get("identify", ["0"])[0] or "0").lower() in ("1", "true", "yes")
    refresh = (qs.get("refresh", ["0"])[0] or "0").lower() in ("1", "true", "yes")
    nsfw = (qs.get("nsfw", ["true"])[0] or "true").lower() in ("1", "true", "yes")
    if not rel_path:
        raise ValueError("Missing model relPath")

    disc = discover_comfyui(force=False)
    key = f"{cat}:{rel_path}"
    meta = dict((disc.get("modelMeta") or {}).get(key) or {})
    mid = str(meta.get("civitaiModelId") or "").strip()
    vid = str(meta.get("civitaiVersionId") or "").strip()

    if not mid and do_identify and cat in ("checkpoints", "loras", "diffusion_models", "unet", "embeddings"):
        ident = identify_model_via_civitai(cat, rel_path)
        if ident.get("ok"):
            meta = dict(ident.get("meta") or meta)
            mid = str(meta.get("civitaiModelId") or "").strip()
            vid = str(meta.get("civitaiVersionId") or "").strip()

    if not mid or not re.fullmatch(r"\d{1,12}", mid):
        return {
            "ok": True,
            "matched": False,
            "needsIdentify": True,
            "category": cat,
            "relPath": rel_path,
            "hfRepo": str(meta.get("hfRepo") or ""),
            "note": "No Civitai ID cached for this model yet. Click Analyze gallery to look it up by hash or name.",
        }

    cache_key = f"{mid}:{vid or 'latest'}:{'1' if nsfw else '0'}"
    now = time.monotonic()
    if not refresh:
        with _model_tips_cache_lock:
            cached = _model_tips_cache.get(cache_key)
            if cached and now - cached[0] < 900:
                return {**cached[1], "category": cat, "relPath": rel_path, "modelMeta": meta}

    mdata, domain = _civitai_fetch(f"/api/v1/models/{mid}", timeout=12)
    author = str((mdata.get("creator") or {}).get("username") or "").strip()
    model_title = str(mdata.get("name") or "").strip()
    model_url = str(meta.get("civitaiUrl") or f"https://{domain}/models/{mid}")
    vers = mdata.get("modelVersions") or []
    active_ver = None
    if vid:
        active_ver = next((v for v in vers if str(v.get("id") or "") == vid), None)
    if active_ver is None and vers:
        active_ver = vers[0]
        vid = str(active_ver.get("id") or vid)

    ver_name = str((active_ver or {}).get("name") or meta.get("versionName") or "").strip()
    ver_desc = _clean_model_description((active_ver or {}).get("description") or "", 900)
    trigger_words = [str(w).strip() for w in ((active_ver or {}).get("trainedWords") or meta.get("triggerWords") or []) if str(w).strip()][:16]

    merged_items = []
    by_id = {}
    by_url = {}

    # 1. Author showcase images directly from the model version page
    for raw_im in ((active_ver or {}).get("images") or [])[:12]:
        norm = _normalize_civitai_gallery_item(raw_im, domain)
        if not norm or (not nsfw and norm.get("nsfw")):
            continue
        norm["isAuthor"] = True
        if author and not norm.get("username"):
            norm["username"] = author
        idx = len(merged_items)
        merged_items.append(norm)
        if norm.get("id"):
            by_id[norm["id"]] = idx
        by_url[norm["url"]] = idx

    # 2. Top-reacted community & author images from /api/v1/images for this version
    try:
        g_res = _fetch_civitai_gallery(mid, version_id=vid, sort="Most Reactions", period="AllTime", nsfw=nsfw, limit=24)
        for it in (g_res.get("items") or []):
            existing_idx = None
            if it.get("id") and it["id"] in by_id:
                existing_idx = by_id[it["id"]]
            elif it.get("url") in by_url:
                existing_idx = by_url[it["url"]]
            if existing_idx is not None:
                ex_it = merged_items[existing_idx]
                if it.get("meta"):
                    ex_it["meta"] = _merge_gen_meta(ex_it.get("meta") or {}, it["meta"])
                if it.get("id") and not ex_it.get("id"):
                    ex_it["id"] = it["id"]
                    by_id[it["id"]] = existing_idx
                if it.get("postUrl") and not ex_it.get("postUrl"):
                    ex_it["postUrl"] = it["postUrl"]
                if (it.get("stats") or {}).get("reactions", 0) > (ex_it.get("stats") or {}).get("reactions", 0):
                    ex_it["stats"] = it["stats"]
                continue
            if author and str(it.get("username") or "").strip().lower() == author.lower():
                it["isAuthor"] = True
            idx = len(merged_items)
            merged_items.append(it)
            if it.get("id"):
                by_id[it["id"]] = idx
            by_url[it["url"]] = idx
    except Exception:
        pass

    # 3. Enrich author showcase items still missing prompt text (tRPC or embedded PNG info)
    enriched_author = 0
    for norm in merged_items:
        if not norm.get("isAuthor") or norm.get("mediaType") == "video":
            continue
        if (norm.get("meta") or {}).get("prompt"):
            continue
        if enriched_author >= 3:
            break
        enriched_author += 1
        try:
            if re.fullmatch(r"\d{1,12}", norm.get("id") or ""):
                im_res = _sources_image_meta({"id": [norm["id"]], "url": [norm["url"]]})
                if im_res.get("meta"):
                    norm["meta"] = _merge_gen_meta(norm.get("meta") or {}, im_res["meta"])
                    if im_res.get("baseWidth") and not norm.get("width"):
                        norm["width"] = im_res["baseWidth"]
                    if im_res.get("baseHeight") and not norm.get("height"):
                        norm["height"] = im_res["baseHeight"]
            elif norm.get("url"):
                emb = _extract_embedded_prompt_from_url(norm["url"], timeout=6)
                if emb:
                    norm["meta"] = _merge_gen_meta(norm.get("meta") or {}, emb)
        except Exception:
            pass

    analysis = _analyze_model_gallery(merged_items, model_author=author, trigger_words=trigger_words, version_desc=ver_desc)
    payload = {
        "ok": True,
        "matched": True,
        "category": cat,
        "relPath": rel_path,
        "civitaiModelId": mid,
        "civitaiVersionId": vid,
        "civitaiUrl": model_url,
        "modelTitle": model_title,
        "versionName": ver_name,
        "author": author,
        "modelMeta": meta,
        **analysis,
    }
    with _model_tips_cache_lock:
        if len(_model_tips_cache) > 120:
            _model_tips_cache.clear()
        _model_tips_cache[cache_key] = (now, payload)
    return payload


def _sources_llm_info(qs):
    """Look up an installed GGUF LLM on Hugging Face by repo id or cleaned filename stem."""
    name = (qs.get("name", [""])[0] or "").strip()
    repo = (qs.get("repo", [""])[0] or "").strip()
    custom_q = (qs.get("q", [""])[0] or "").strip()
    if not name and not repo and not custom_q:
        raise ValueError("Missing model name or repo")
    cache_key = f"llm_info:{repo or custom_q or name}"
    now = time.monotonic()
    with _desc_cache_lock:
        cached = _desc_cache.get(cache_key)
        if cached and now - cached[0] < 900:
            return cached[1]

    best = None
    if repo and re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
        try:
            data, _ = _ext_get_json(f"{HF}/api/models/{quote(repo, safe='/')}", timeout=10)
            if isinstance(data, dict) and data.get("id"):
                best = data
        except Exception:
            best = None

    if not best:
        queries = _clean_model_search_queries(name, custom_q)
        for q_str in queries[:3]:
            try:
                params = urlencode({"filter": "gguf", "sort": "downloads", "limit": "6", "search": q_str})
                items, _ = _ext_get_json(f"{HF}/api/models?{params}", timeout=10)
                if not isinstance(items, list) or not items:
                    continue
                q_toks = set(_tokenize_name(q_str))
                top_sc = -1.0
                for it in items:
                    rid = str(it.get("id") or "")
                    r_toks = set(_tokenize_name(rid.split("/")[-1]))
                    overlap = len(q_toks & r_toks) / max(1, len(q_toks))
                    sc = overlap + (0.05 if "gguf" in rid.lower() else 0.0)
                    if sc > top_sc:
                        top_sc = sc
                        best = it
                if best and top_sc >= (0.35 if custom_q else 0.55):
                    break
                best = None
            except Exception:
                continue

    if not best:
        payload = {"ok": False, "notFound": True, "error": "No matching Hugging Face GGUF repo found."}
        with _desc_cache_lock:
            _desc_cache[cache_key] = (now, payload)
        return payload

    rid = str(best.get("id") or "")
    author = rid.split("/")[0] if "/" in rid else str(best.get("author") or "")
    desc = ""
    if rid and re.fullmatch(r"[\w.-]+/[\w.-]+", rid):
        try:
            raw = _ext_get_text(f"{HF}/{quote(rid, safe='/')}/raw/main/README.md", timeout=8)
            desc = _clean_model_description(raw, 900)
        except Exception:
            desc = ""
    payload = {
        "ok": True,
        "repo": rid,
        "author": author,
        "url": f"{HF}/{rid}" if rid else "",
        "downloads": int(best.get("downloads") or 0),
        "likes": int(best.get("likes") or 0),
        "updated": str(best.get("lastModified") or "")[:10],
        "description": desc,
    }
    with _desc_cache_lock:
        if len(_desc_cache) > 200:
            _desc_cache.clear()
        _desc_cache[cache_key] = (now, payload)
    return payload


def _sources_description(qs):
    source = (qs.get("source", ["hf"])[0] or "hf").lower()
    item_id = (qs.get("id", [""])[0] or "").strip()
    cache_key = f"{source}:{item_id}"
    if source == "local":
        cat = (qs.get("category", ["checkpoints"])[0] or "checkpoints").strip()
        rel_path = (qs.get("relPath", [""])[0] or "").replace("\\", "/").strip()
        cache_key = f"local:{cat}:{rel_path}"
    elif source == "llm":
        name = (qs.get("name", [""])[0] or item_id).strip()
        cache_key = f"llm:{name}"

    now = time.monotonic()
    with _desc_cache_lock:
        cached = _desc_cache.get(cache_key)
        if cached and now - cached[0] < 900:
            return cached[1]

    desc = ""
    source_url = ""
    if source == "hf":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid Hugging Face repository id")
        source_url = f"{HF}/{item_id}"
        try:
            raw = _ext_get_text(f"{HF}/{quote(item_id, safe='/')}/raw/main/README.md", timeout=10)
            desc = _clean_model_description(raw, 900)
        except HTTPError as e:
            if e.code != 404:
                raise
        except Exception:
            desc = ""
    elif source == "civitai":
        if not re.fullmatch(r"\d{1,12}", item_id):
            raise ValueError("Invalid Civitai model id")
        data, domain = _civitai_fetch(f"/api/v1/models/{item_id}", timeout=12)
        desc = _clean_model_description(data.get("description") or "", 1400)
        source_url = f"https://{domain}/models/{item_id}"
    elif source == "github":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid GitHub repository")
        source_url = f"https://github.com/{item_id}"
        try:
            rinfo, _ = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}", timeout=10)
            desc = _clean_model_description(rinfo.get("description") or "", 700)
        except Exception:
            desc = ""
        if not desc:
            try:
                readme_meta, _ = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}/readme", timeout=10)
                if readme_meta.get("content"):
                    raw_md = base64.b64decode(readme_meta["content"]).decode("utf-8", errors="replace")
                    desc = _clean_model_description(raw_md, 900)
            except Exception:
                pass
    elif source == "local":
        cat = (qs.get("category", ["checkpoints"])[0] or "checkpoints").strip()
        rel_path = (qs.get("relPath", [""])[0] or "").replace("\\", "/").strip()
        if not rel_path:
            raise ValueError("Missing local model relPath")
        disc = discover_comfyui(force=False)
        meta = (disc.get("modelMeta") or {}).get(f"{cat}:{rel_path}") or {}
        desc = str(meta.get("description") or "")
        source_url = str(meta.get("civitaiUrl") or "")
        if not desc and cat in ("checkpoints", "loras", "diffusion_models", "embeddings"):
            ident = identify_model_via_civitai(cat, rel_path)
            if ident.get("ok"):
                m = ident.get("meta") or {}
                desc = str(m.get("description") or "")
                source_url = str(m.get("civitaiUrl") or source_url)
    elif source == "llm":
        name = os.path.basename((qs.get("name", [""])[0] or item_id).strip())
        if not name:
            raise ValueError("Missing LLM filename")
        with meta_cache_lock:
            cache = _load_model_meta_cache()
        entry = cache.get(f"llm:{name}") if isinstance(cache.get(f"llm:{name}"), dict) else {}
        desc = str(entry.get("description") or "")
        repo = str(entry.get("repo") or "")
        if not desc and repo and re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
            try:
                raw = _ext_get_text(f"{HF}/{quote(repo, safe='/')}/raw/main/README.md", timeout=10)
                desc = _clean_model_description(raw, 900)
                if desc:
                    with meta_cache_lock:
                        c2 = _load_model_meta_cache()
                        cur = c2.get(f"llm:{name}") if isinstance(c2.get(f"llm:{name}"), dict) else {}
                        c2[f"llm:{name}"] = dict(cur, repo=repo, description=desc)
                        _save_model_meta_cache(c2)
            except Exception:
                pass
        if repo:
            source_url = f"{HF}/{repo}"
    else:
        raise ValueError("Unsupported description source")

    payload = {"source": source, "id": item_id, "description": desc, "sourceUrl": source_url}
    with _desc_cache_lock:
        if len(_desc_cache) > 500:
            _desc_cache.clear()
        _desc_cache[cache_key] = (now, payload)
    return payload


_insights_cache = {}
_insights_cache_lock = threading.Lock()


def _extract_hf_benchmarks(card_data, readme_text=""):
    """Extract real benchmark/evaluation metrics from HF model-index metadata or README tables."""
    benchmarks = []
    seen = set()

    def _add(name, value, dataset="", source="model-index"):
        n = str(name or "").strip()[:60]
        v = str(value or "").strip()[:40]
        d = str(dataset or "").strip()[:60]
        if not n or not v:
            return
        k = (n.lower(), v.lower(), d.lower())
        if k in seen:
            return
        seen.add(k)
        benchmarks.append({"metric": n, "value": v, "dataset": d, "source": source})

    # 1. Official Hugging Face cardData model-index
    if isinstance(card_data, dict):
        mi = card_data.get("model-index")
        if isinstance(mi, list):
            for entry in mi[:4]:
                if not isinstance(entry, dict):
                    continue
                for res in (entry.get("results") or [])[:8]:
                    if not isinstance(res, dict):
                        continue
                    ds = (res.get("dataset") or {}).get("name") or (res.get("dataset") or {}).get("type") or ""
                    for met in (res.get("metrics") or [])[:8]:
                        if not isinstance(met, dict):
                            continue
                        val = met.get("value")
                        if val is None or val == "":
                            continue
                        _add(met.get("name") or met.get("type"), val, ds, "model-index")
                        if len(benchmarks) >= 16:
                            return benchmarks

    # 2. Markdown tables in README.md that look like benchmark/speed/VRAM tables
    if readme_text:
        lines = str(readme_text).splitlines()
        i = 0
        bench_kw = re.compile(r"\b(score|vbench|fid|clip|psnr|ssim|lpips|mmlu|gsm8k|humaneval|eval|bench|speed|fps|vram|sec|seconds|steps|latency|tok/s|quality|aesthetic|dynamic|motion)\b", re.I)
        while i < len(lines) - 2 and len(benchmarks) < 16:
            header = lines[i].strip()
            sep = lines[i + 1].strip()
            if "|" in header and re.match(r"^\|?[\s:|\-]{5,}\|?$", sep) and "-" in sep:
                cols = [re.sub(r"[*_`]+", "", c).strip() for c in header.strip("|").split("|")]
                if len(cols) >= 2 and any(bench_kw.search(c) for c in cols):
                    j = i + 2
                    while j < len(lines) and "|" in lines[j] and len(benchmarks) < 16:
                        cells = [re.sub(r"[*_`]+", "", c).strip() for c in lines[j].strip().strip("|").split("|")]
                        if len(cells) >= 2 and cells[0]:
                            row_label = cells[0][:40]
                            for c_idx in range(1, min(len(cols), len(cells), 5)):
                                cv = cells[c_idx].strip()
                                if cv and len(cv) <= 32 and re.search(r"\d", cv):
                                    _add(cols[c_idx] or "Metric", cv, row_label, "README table")
                        j += 1
                    i = j
                    continue
            i += 1
    return benchmarks


def _safe_approval_pct(up, down):
    total = int(up or 0) + int(down or 0)
    if total <= 0:
        return None
    return round(100.0 * int(up or 0) / total, 1)


def _sources_insights(qs):
    """Fetch real stats, version comparisons, extracted benchmarks, and public reviews/discussions."""
    source = (qs.get("source", [""])[0] or "").lower().strip()
    item_id = (qs.get("id", [""])[0] or "").strip()
    req_vid = (qs.get("versionId", [""])[0] or "").strip()
    if not source or not item_id:
        raise ValueError("Missing source or model id")
    cache_key = f"{source}:{item_id}:{req_vid}"
    now = time.monotonic()
    with _insights_cache_lock:
        cached = _insights_cache.get(cache_key)
        if cached and now - cached[0] < 600:
            return cached[1]

    if source == "civitai":
        if not re.fullmatch(r"\d{1,12}", item_id):
            raise ValueError("Invalid Civitai model id")
        data, domain = _civitai_fetch(f"/api/v1/models/{item_id}", timeout=12)
        st = data.get("stats") or {}
        up = int(st.get("thumbsUpCount") or st.get("favoriteCount") or 0)
        down = int(st.get("thumbsDownCount") or 0)
        versions_summary = []
        for v in (data.get("modelVersions") or [])[:10]:
            vst = v.get("stats") or {}
            v_sizes = []
            v_exts = set()
            has_pickle = False
            for f in (v.get("files") or []):
                fname = str(f.get("name") or "")
                ext = os.path.splitext(fname)[1].lower()
                if ext not in DOWNLOADABLE_EXTS:
                    continue
                v_exts.add(ext.lstrip(".").upper())
                if ext in PICKLE_EXTS:
                    has_pickle = True
                if f.get("sizeKB"):
                    v_sizes.append(int(float(f.get("sizeKB") or 0) * 1024))
            versions_summary.append({
                "id": str(v.get("id") or ""),
                "name": str(v.get("name") or "").strip() or "Version",
                "baseModel": str(v.get("baseModel") or "").strip(),
                "publishedAt": str(v.get("publishedAt") or v.get("createdAt") or "")[:10],
                "downloads": int(vst.get("downloadCount") or 0),
                "likes": int(vst.get("thumbsUpCount") or 0),
                "thumbsDown": int(vst.get("thumbsDownCount") or 0),
                "rating": round(float(vst.get("rating") or 0), 2),
                "ratingCount": int(vst.get("ratingCount") or 0),
                "minBytes": min(v_sizes) if v_sizes else 0,
                "maxBytes": max(v_sizes) if v_sizes else 0,
                "fileCount": len(v_sizes),
                "formats": sorted(v_exts),
                "pickle": has_pickle,
            })

        reviews = []
        reviews_note = ""
        # Try Civitai public resource reviews/comments; handle cleanly if auth-gated or unavailable.
        try:
            q_params = {"modelId": item_id, "limit": "8"}
            if req_vid and re.fullmatch(r"\d{1,12}", req_vid):
                q_params["modelVersionId"] = req_vid
            rdata, _ = _civitai_fetch("/api/v1/resource-reviews?" + urlencode(q_params), timeout=6)
            raw_revs = rdata.get("items") if isinstance(rdata, dict) else (rdata if isinstance(rdata, list) else [])
            for rv in (raw_revs or [])[:8]:
                if not isinstance(rv, dict):
                    continue
                txt = _clean_model_description(rv.get("details") or rv.get("content") or rv.get("comment") or "", 420)
                reviews.append({
                    "kind": "review",
                    "author": str((rv.get("user") or {}).get("username") or rv.get("username") or "User"),
                    "rating": int(rv.get("rating") or 0),
                    "recommended": rv.get("recommended"),
                    "date": str(rv.get("createdAt") or rv.get("updatedAt") or "")[:10],
                    "text": txt,
                    "title": "",
                    "url": f"https://{domain}/models/{item_id}",
                })
        except Exception:
            reviews = []
        if not reviews:
            try:
                cdata, _ = _civitai_fetch("/api/v1/comments?" + urlencode({"modelId": item_id, "limit": "8"}), timeout=6)
                raw_comments = cdata.get("items") if isinstance(cdata, dict) else (cdata if isinstance(cdata, list) else [])
                for cm in (raw_comments or [])[:8]:
                    if not isinstance(cm, dict):
                        continue
                    txt = _clean_model_description(cm.get("content") or cm.get("text") or "", 420)
                    if not txt:
                        continue
                    reviews.append({
                        "kind": "comment",
                        "author": str((cm.get("user") or {}).get("username") or "User"),
                        "rating": 0,
                        "recommended": None,
                        "date": str(cm.get("createdAt") or "")[:10],
                        "text": txt,
                        "title": "",
                        "url": f"https://{domain}/models/{item_id}#comments",
                    })
            except Exception:
                reviews = []
        if not reviews:
            reviews_note = (
                f"Civitai reported {int(st.get('commentCount') or 0)} comment(s) / "
                f"{int(st.get('ratingCount') or 0)} rating(s), but the public API did not return review text. "
                f"Open the source page to read them."
            )

        comm = data.get("allowCommercialUse")
        comm_list = comm if isinstance(comm, list) else ([str(comm)] if comm else [])
        active_ver = next((v for v in versions_summary if req_vid and v["id"] == req_vid), versions_summary[0] if versions_summary else None)
        payload = {
            "source": "civitai",
            "id": item_id,
            "title": str(data.get("name") or ""),
            "author": str((data.get("creator") or {}).get("username") or ""),
            "type": str(data.get("type") or ""),
            "baseModel": active_ver["baseModel"] if active_ver else "",
            "url": f"https://{domain}/models/{item_id}",
            "reviewsUrl": f"https://{domain}/models/{item_id}#reviews",
            "stats": {
                "downloads": int(st.get("downloadCount") or 0),
                "likes": up,
                "thumbsDown": down,
                "approvalPct": _safe_approval_pct(up, down),
                "comments": int(st.get("commentCount") or 0),
                "favorites": int(st.get("favoriteCount") or st.get("collectedCount") or 0),
                "rating": round(float(st.get("rating") or 0), 2),
                "ratingCount": int(st.get("ratingCount") or 0),
                "tipped": int(st.get("tippedAmountCount") or 0),
            },
            "license": {
                "allowCommercialUse": [str(x) for x in comm_list],
                "allowNoCredit": bool(data.get("allowNoCredit")),
                "allowDerivatives": bool(data.get("allowDerivatives")),
                "allowDifferentLicense": bool(data.get("allowDifferentLicense")),
            },
            "versions": versions_summary,
            "benchmarks": [],
            "benchmarksNote": "Civitai does not publish standardized benchmark tables. Compare community rating, approval ratio, version sizes, and the PC estimate below.",
            "reviews": reviews,
            "reviewsNote": reviews_note,
            "description": _clean_model_description(data.get("description") or "", 1200),
            "tags": [str(t) for t in (data.get("tags") or [])[:16] if str(t).strip()],
        }
    elif source == "hf":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid Hugging Face repository id")
        data, _ = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}", timeout=12)
        card = data.get("cardData") if isinstance(data.get("cardData"), dict) else {}
        readme = ""
        try:
            readme = _ext_get_text(f"{HF}/{quote(item_id, safe='/')}/raw/main/README.md", timeout=8)
        except Exception:
            readme = ""
        benchmarks = _extract_hf_benchmarks(card, readme)
        reviews = []
        reviews_note = ""
        try:
            disc, _ = _ext_get_json(f"{HF}/api/models/{quote(item_id, safe='/')}/discussions?limit=10", timeout=8)
            raw_disc = disc.get("discussions") if isinstance(disc, dict) else (disc if isinstance(disc, list) else [])
            for d in (raw_disc or [])[:10]:
                if not isinstance(d, dict):
                    continue
                num = d.get("num")
                reviews.append({
                    "kind": "discussion",
                    "author": str((d.get("author") or {}).get("name") or "User"),
                    "title": str(d.get("title") or "").strip()[:160],
                    "text": "",
                    "status": str(d.get("status") or ""),
                    "comments": int(d.get("numComments") or 0),
                    "date": str(d.get("createdAt") or "")[:10],
                    "url": f"{HF}/{item_id}/discussions/{num}" if num else f"{HF}/{item_id}/discussions",
                })
        except Exception:
            reviews = []
        if not reviews:
            reviews_note = "No public community discussions found for this Hugging Face repo."
        st_params = (data.get("safetensors") or {}).get("total") if isinstance(data.get("safetensors"), dict) else None
        lic = card.get("license")
        lic_str = ", ".join(str(x) for x in lic) if isinstance(lic, list) else str(lic or "")
        payload = {
            "source": "hf",
            "id": item_id,
            "title": item_id.split("/")[-1],
            "author": item_id.split("/")[0] if "/" in item_id else str(data.get("author") or ""),
            "type": str(data.get("pipeline_tag") or ""),
            "baseModel": str(card.get("base_model") or "") if not isinstance(card.get("base_model"), list) else ", ".join(str(x) for x in card.get("base_model")[:3]),
            "url": f"{HF}/{item_id}",
            "reviewsUrl": f"{HF}/{item_id}/discussions",
            "stats": {
                "downloads": int(data.get("downloads") or 0),
                "downloadsAllTime": int(data.get("downloadsAllTime") or 0),
                "likes": int(data.get("likes") or 0),
                "updated": str(data.get("lastModified") or "")[:10],
                "gated": bool(data.get("gated")),
                "totalParams": int(st_params) if st_params else 0,
                "library": str(data.get("library_name") or ""),
            },
            "license": {"name": lic_str},
            "versions": [],
            "benchmarks": benchmarks,
            "benchmarksNote": "" if benchmarks else "No structured model-index or benchmark table was found in this repo's README.",
            "reviews": reviews,
            "reviewsNote": reviews_note,
            "description": _clean_model_description(readme, 1200),
            "tags": [str(t) for t in (data.get("tags") or [])[:16] if str(t).strip()],
        }
    elif source == "github":
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", item_id):
            raise ValueError("Invalid GitHub repository")
        repo, _ = _ext_get_json(f"https://api.github.com/repos/{quote(item_id, safe='/')}", timeout=10)
        lic_obj = repo.get("license") if isinstance(repo.get("license"), dict) else {}
        payload = {
            "source": "github",
            "id": item_id,
            "title": str(repo.get("full_name") or item_id),
            "author": str((repo.get("owner") or {}).get("login") or ""),
            "type": "GitHub Repo",
            "baseModel": "",
            "url": str(repo.get("html_url") or f"https://github.com/{item_id}"),
            "reviewsUrl": f"https://github.com/{item_id}/issues",
            "stats": {
                "likes": int(repo.get("stargazers_count") or 0),
                "forks": int(repo.get("forks_count") or 0),
                "comments": int(repo.get("open_issues_count") or 0),
                "updated": str(repo.get("pushed_at") or repo.get("updated_at") or "")[:10],
            },
            "license": {"name": str(lic_obj.get("spdx_id") or lic_obj.get("name") or "")},
            "versions": [],
            "benchmarks": [],
            "benchmarksNote": "GitHub repositories do not expose standardized model benchmarks. Check the README or issues on GitHub.",
            "reviews": [],
            "reviewsNote": f"Open issues & discussions on GitHub ({int(repo.get('open_issues_count') or 0)} open issues).",
            "description": _clean_model_description(repo.get("description") or "", 1000),
            "tags": [str(t) for t in (repo.get("topics") or [])[:14] if str(t).strip()],
        }
    else:
        raise ValueError("Unsupported insights source")

    with _insights_cache_lock:
        if len(_insights_cache) > 200:
            _insights_cache.clear()
        _insights_cache[cache_key] = (now, payload)
    return payload


def _resolve_ext_target(subfolder, filename):
    clean_name = os.path.basename(str(filename or "")).strip()
    if not clean_name or not re.fullmatch(r"[^\\/:*?\"<>|\x00-\x1f]+", clean_name):
        raise ValueError("Invalid destination filename")
    ext = os.path.splitext(clean_name)[1].lower()
    sf = str(subfolder or "").strip()
    allowed_exts = (set(DOWNLOADABLE_EXTS) | set(EXTRA_ASSET_EXTS.get(sf, ()))) if sf != "strata" else {".gguf", ".zip"}
    if ext not in allowed_exts:
        raise ValueError(f"Unsupported file type for {sf or 'models'}: {ext or 'unknown'}")
    if sf == "strata" or (not sf and ext == ".gguf"):
        os.makedirs(MODELS, exist_ok=True)
        return MODELS, clean_name, "strata"
    if sf not in COMFY_SUBFOLDERS and sf not in ("vae_approx", "background_removal", "latent_upscale_models"):   # for Turbo, the 3D tab and LTX-2.5; not shown under Models
        raise ValueError(f"Invalid target subfolder: {sf}")
    disc = discover_comfyui(force=False)
    base_models = disc.get("modelsDir") or ""
    if not base_models:
        raise ValueError("ComfyUI models folder not found yet. Set it in Models → ComfyUI settings.")
    os.makedirs(base_models, exist_ok=True)
    target_dir = os.path.normpath(os.path.join(base_models, sf))
    rb = os.path.realpath(base_models)
    rt = os.path.realpath(target_dir)
    if rt != rb and not rt.startswith(rb + os.sep):
        raise ValueError("Destination folder escapes ComfyUI models directory")
    os.makedirs(target_dir, exist_ok=True)
    return target_dir, clean_name, sf


def _civitai_download_url_candidates(url):
    """Return ordered Civitai download URL candidates (.com first, then .red) for auth compatibility."""
    parts = urlsplit(str(url or "").strip())
    host = (parts.hostname or "").lower()
    if host not in ("civitai.com", "civitai.red"):
        return [url]
    port_suffix = f":{parts.port}" if parts.port else ""
    com_url = urlunsplit((parts.scheme, "civitai.com" + port_suffix, parts.path, parts.query, parts.fragment))
    red_url = urlunsplit((parts.scheme, "civitai.red" + port_suffix, parts.path, parts.query, parts.fragment))
    if not _is_allowed_ext_url(com_url, allow_cdn=False):
        return [url]
    out = [com_url]
    if red_url != com_url and _is_allowed_ext_url(red_url, allow_cdn=False):
        out.append(red_url)
    return out


def _append_query_token(url, token):
    parts = urlsplit(str(url or "").strip())
    q = [(k, v) for (k, v) in parse_qsl(parts.query, keep_blank_values=True) if k.lower() != "token"]
    q.append(("token", str(token or "")))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(q), parts.fragment))


def _scrub_secret(text, secrets_list):
    s = str(text or "")
    for tok in (secrets_list or []):
        t = str(tok or "").strip()
        if len(t) >= 4 and t in s:
            s = s.replace(t, "[redacted]")
    s = re.sub(r"([?&]token=)[^&\s\"']+", r"\1[redacted]", s, flags=re.I)
    return s


def _read_http_err_detail(he):
    try:
        raw = he.read(512).decode("utf-8", errors="replace").strip()
    except Exception:
        return ""
    if not raw:
        return ""
    try:
        obj = json.loads(raw)
        if isinstance(obj, dict):
            msg = str(obj.get("message") or obj.get("error") or obj.get("reason") or "").strip()
            if msg and msg.lower() not in ("unauthorized", "forbidden"):
                return msg[:180]
    except Exception:
        pass
    return ""


def _open_ext_download(url, base_headers, source, timeout=45):
    """Open download stream; for Civitai, try .com/.red domains, all credentials, and Bearer -> ?token= fallback."""
    token_name = {"hf": "hfToken", "github": "githubToken", "civitai": "civitaiKey"}.get(source, "")
    tokens = _get_provider_tokens(token_name) if token_name else []
    if source != "civitai":
        hdrs = dict(base_headers)
        if tokens:
            hdrs["Authorization"] = f"Bearer {tokens[0]}"
        return _EXT_OPENER.open(Request(url, headers=hdrs), timeout=timeout), tokens

    cand_urls = _civitai_download_url_candidates(url)
    last_err = None
    attempts = []
    if tokens:
        for tok in tokens:
            for u in cand_urls:
                attempts.append((u, tok, "bearer"))
        for tok in tokens:
            for u in cand_urls:
                attempts.append((u, tok, "query"))
    else:
        for u in cand_urls:
            attempts.append((u, "", "none"))

    for cand_url, tok, mode in attempts:
        hdrs = dict(base_headers)
        req_url = cand_url
        if mode == "bearer" and tok:
            hdrs["Authorization"] = f"Bearer {tok}"
        elif mode == "query" and tok:
            req_url = _append_query_token(cand_url, tok)
        try:
            return _EXT_OPENER.open(Request(req_url, headers=hdrs), timeout=timeout), tokens
        except HTTPError as he:
            last_err = he
            if he.code in (401, 403, 404):
                # Keep trying other credentials/domains/modes; don't retry query-token on plain 404
                if he.code == 404 and mode == "query":
                    continue
                continue
            raise
    if last_err is not None:
        raise last_err
    return _EXT_OPENER.open(Request(url, headers=dict(base_headers)), timeout=timeout), tokens


AUTO_VAE_CATALOG = {
    "moss": {
        "group": "moss",
        "filename": "flux2-vae_small.safetensors",
        "repo": "Comfy-Org/MOSS-Image",
        "match_re": r"flux[-_ ]?2|\bmoss\b",
        "urls": [
            "https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/vae/flux2-vae_small.safetensors",
            "https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/vae/flux2-vae.safetensors",
            "https://huggingface.co/t8star/Moss-Image-Comfy/resolve/main/vae/flux2-vae.safetensors",
        ],
    },
    "anima": {
        "group": "anima",
        "filename": "qwen_image_vae.safetensors",
        "repo": "Comfy-Org/Qwen-Image",
        "match_re": r"qwen[-_ ]?image|\banima\b",
        "urls": [
            "https://huggingface.co/Comfy-Org/Qwen-Image/resolve/main/split_files/vae/qwen_image_vae.safetensors",
            "https://huggingface.co/circlestone-labs/Anima/resolve/main/split_files/vae/qwen_image_vae.safetensors",
        ],
    },
    "flux": {
        "group": "flux",
        "filename": "ae.safetensors",
        "repo": "Comfy-Org/Z-Image-Turbo",
        "match_re": r"(?:^|[\\/])ae(?:\.|[-_])|flux[-_ ]?1|\bflux\b|z[-_ ]?image|chroma",
        "urls": [
            "https://huggingface.co/Comfy-Org/Z-Image-Turbo/resolve/main/split_files/vae/ae.safetensors",
            "https://huggingface.co/black-forest-labs/FLUX.1-dev/resolve/main/ae.safetensors",
        ],
    },
    "sdxl": {
        "group": "sdxl",
        "filename": "sdxl_vae.safetensors",
        "repo": "stabilityai/sdxl-vae",
        "match_re": r"sdxl|fp16[-_ ]?fix|illustrious|noob|pony|\bxl\b",
        "urls": [
            "https://huggingface.co/stabilityai/sdxl-vae/resolve/main/sdxl_vae.safetensors",
        ],
    },
    "sd15": {
        "group": "sd15",
        "filename": "vae-ft-mse-840000-ema-pruned.safetensors",
        "repo": "stabilityai/sd-vae-ft-mse-original",
        "match_re": r"ft[-_ ]?mse|ft[-_ ]?ema|sd[-_ ]?1\.?5|kl[-_ ]?f8|orangemix|vae[-_ ]?ft",
        "urls": [
            "https://huggingface.co/stabilityai/sd-vae-ft-mse-original/resolve/main/vae-ft-mse-840000-ema-pruned.safetensors",
        ],
    },
    "taef1": {
        "group": "taef1",
        "subfolder": "vae_approx",
        "filename": "taef1.safetensors",
        "repo": "madebyollin/taef1",
        "match_re": r"\btaef1\b",
        "urls": [
            "https://huggingface.co/madebyollin/taef1/resolve/main/taef1.safetensors",
        ],
    },
    "taef2": {
        "group": "taef2",
        "subfolder": "vae_approx",
        "filename": "taef2.safetensors",
        "repo": "madebyollin/taef2",
        "match_re": r"\btaef2\b",
        "urls": [
            "https://huggingface.co/madebyollin/taef2/resolve/main/taef2.safetensors",
        ],
    },
    "taeqi2_1": {
        "group": "taeqi2_1",
        "subfolder": "vae_approx",
        "filename": "taeqi2_1.safetensors",
        "repo": "madebyollin/taeqi2_1",
        "match_re": r"\btaeqi2_1\b|\btaeq\b",
        "urls": [
            "https://huggingface.co/madebyollin/taeqi2_1/resolve/main/taeqi2_1.safetensors",
        ],
    },
}


def _ensure_vae_worker(job, urls, target_dir, filename):
    """Try each official Hugging Face URL in order until the VAE downloads cleanly."""
    chosen = ""
    last_err = ""
    for cand in urls:
        if not _is_allowed_ext_url(cand, allow_cdn=False):
            continue
        hdrs = {"User-Agent": "SL-Multitasker/1.0"}
        hdrs.update(_auth_header_for_url(cand))
        try:
            with _EXT_OPENER.open(Request(cand, headers=hdrs, method="HEAD"), timeout=12) as resp:
                if 200 <= getattr(resp, "status", 200) < 400:
                    chosen = cand
                    break
        except HTTPError as he:
            if he.code in (401, 403, 404):
                last_err = f"HTTP {he.code}"
                continue
            chosen = cand
            break
        except Exception as ex:
            last_err = str(ex)
            continue
    if not chosen:
        chosen = urls[0] if urls else ""
    if not chosen:
        job["state"], job["error"] = "error", f"No reachable VAE URL ({last_err or 'missing'})."
        _save_download_jobs()
        return
    _download_ext_worker(job, chosen, target_dir, filename, 0, "", "hf", "vae")


def ensure_vae_for_family(body):
    fam = str(body.get("family") or "").strip().lower()
    ckpt = str(body.get("checkpoint") or "").strip()
    if (not fam or fam == "other") and ckpt:
        fam = _classify_model_filename(ckpt).get("family") or "other"
    if fam in ("illustrious", "noobai", "pony"):
        group = "sdxl"
    elif fam == "flux2klein":
        group = "moss"
    elif fam == "zimage":
        group = "flux"
    elif fam == "qwenimage":
        group = "anima"
    else:
        group = fam
    spec = AUTO_VAE_CATALOG.get(group)
    if not spec:
        return {"ok": True, "status": "none", "family": fam, "message": "No auto-VAE configured for this family."}

    disc = discover_comfyui(force=False)
    base_models = disc.get("modelsDir") or ""
    if not base_models:
        return {"ok": False, "status": "no_comfy", "family": fam, "error": "ComfyUI models folder not configured yet."}
    off = disc.get("offlineModels") or {}
    vaes = list(off.get("vae") or [])
    pat = re.compile(spec["match_re"], re.I)
    existing = next((v for v in vaes if pat.search(v)), "")
    if existing:
        return {"ok": True, "status": "present", "family": fam, "group": group, "vae": existing}

    target_sf = spec.get("subfolder") or "vae"
    target_dir, filename, _sf = _resolve_ext_target(target_sf, spec["filename"])
    final_dest = os.path.join(target_dir, filename)
    if os.path.isfile(final_dest):
        with comfy_lock:
            comfy_state["last_scan_at"] = 0.0
        return {"ok": True, "status": "present", "family": fam, "group": group, "vae": filename}

    with jobs_lock:
        active = next((j for j in jobs.values() if j["state"] == "downloading" and filename in j["names"]), None)
        if active:
            return {"ok": True, "status": "downloading", "family": fam, "group": group, "filename": filename, "job": public(active)}
        job = {
            "id": uuid.uuid4().hex,
            "source": "hf",
            "subfolder": target_sf,
            "targetDir": target_dir,
            "repo": spec["repo"],
            "names": [filename],
            "size": 0,
            "done": 0,
            "speed": "",
            "eta": "",
            "state": "downloading",
            "error": "",
            "model": "",
            "autoVaeFamily": group,
            "createdAt": time.time(),
            "_retry": {"kind": "ext", "body": {"url": list(spec["urls"])[0], "source": "hf", "subfolder": target_sf, "filename": filename, "size": 0, "repo": spec["repo"]}},
        }
        jobs[job["id"]] = job
    _save_download_jobs()
    threading.Thread(target=_ensure_vae_worker, args=(job, list(spec["urls"]), target_dir, filename), daemon=True).start()
    return {"ok": True, "status": "downloading", "family": fam, "group": group, "filename": filename, "job": public(job)}


_ZIP_MAX_FILES = 512
_ZIP_MAX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024 * 1024
_ZIP_ASSET_EXTS = (".yaml", ".yml", ".json", ".txt", ".png", ".jpg", ".jpeg", ".webp", ".csv")
_ZIP_BLOCKED_EXTS = (".exe", ".dll", ".bat", ".cmd", ".ps1", ".sh", ".vbs", ".js", ".msi", ".scr", ".com", ".pif", ".jar", ".py")


def _extract_safe_model_zip(zip_path, target_dir, sf=""):
    """Safely extract model weights and asset files from a downloaded .zip archive."""
    if not zipfile.is_zipfile(zip_path):
        raise RuntimeError("Downloaded .zip file is invalid or corrupted (provider may have returned an HTML login page).")
    real_target = os.path.realpath(target_dir)
    os.makedirs(real_target, exist_ok=True)
    sf_low = str(sf or "").lower()
    total_declared = 0
    candidates = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > _ZIP_MAX_FILES:
            raise RuntimeError(f"Zip archive contains too many entries ({len(infos)} > {_ZIP_MAX_FILES}).")
        for info in infos:
            if info.is_dir():
                continue
            # Reject symlinks inside archive
            if ((info.external_attr >> 16) & 0o170000) == 0o120000:
                continue
            raw_name = str(info.filename or "").replace("\\", "/").lstrip("/")
            if not raw_name or "\x00" in raw_name or ":" in raw_name.split("/")[0]:
                continue
            parts = [p for p in raw_name.split("/") if p and p != "."]
            if not parts or any(p == ".." for p in parts):
                continue
            if any(p == "__MACOSX" or p.startswith(".") for p in parts):
                continue
            fname = parts[-1]
            ext = os.path.splitext(fname)[1].lower()
            if ext in _ZIP_BLOCKED_EXTS:
                continue
            is_weight = ext in MODEL_EXTS
            is_asset = ext in _ZIP_ASSET_EXTS
            if sf_low == "strata":
                if ext != ".gguf":
                    continue
            elif sf_low in ("workflows", "wildcards", "poses"):
                if not (is_weight or is_asset):
                    continue
            else:
                if not (is_weight or ext in (".yaml", ".yml", ".json", ".txt")):
                    continue
            total_declared += max(0, int(info.file_size or 0))
            if total_declared > _ZIP_MAX_UNCOMPRESSED_BYTES:
                raise RuntimeError("Zip archive exceeds maximum allowed extracted size.")
            candidates.append((info, parts, is_weight))

        # Only extract sidecar config/docs when weights exist, or when extracting non-weight asset packs
        has_weights = any(w for _, _, w in candidates)
        if sf_low in ("workflows", "wildcards", "poses"):
            candidates_final = [(info, parts) for info, parts, _ in candidates]
        elif has_weights:
            filtered = []
            for info, parts, is_weight in candidates:
                ext = os.path.splitext(parts[-1])[1].lower()
                if is_weight or ext in (".yaml", ".yml", ".json"):
                    filtered.append((info, parts))
            candidates_final = filtered
        else:
            candidates_final = []

        if not candidates_final:
            return []

        # Strip redundant single wrapper directory (e.g. ArchiveName/Eyeful.pt -> Eyeful.pt)
        if len({parts[0] for _, parts in candidates_final if len(parts) > 1}) == 1 and all(len(parts) > 1 for _, parts in candidates_final):
            candidates_final = [(info, parts[1:]) for info, parts in candidates_final]

        extracted = []
        written_bytes = 0
        for info, rel_parts in candidates_final:
            safe_parts = [re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", p) for p in rel_parts if p]
            if not safe_parts:
                continue
            dest = os.path.normpath(os.path.join(real_target, *safe_parts))
            dest_real = os.path.realpath(dest)
            if not dest_real.startswith(real_target + os.sep):
                raise RuntimeError("Zip entry escapes destination directory.")
            os.makedirs(os.path.dirname(dest_real), exist_ok=True)
            tmp_out = dest_real + ".part"
            try:
                with zf.open(info, "r") as src, open(tmp_out, "wb") as dst:
                    while True:
                        buf = src.read(256 * 1024)
                        if not buf:
                            break
                        written_bytes += len(buf)
                        if written_bytes > _ZIP_MAX_UNCOMPRESSED_BYTES:
                            raise RuntimeError("Zip archive exceeds maximum allowed extracted size.")
                        dst.write(buf)
                os.replace(tmp_out, dest_real)
                extracted.append(dest_real)
            except Exception:
                if os.path.exists(tmp_out):
                    try:
                        os.remove(tmp_out)
                    except OSError:
                        pass
                raise
        return extracted


def _download_ext_worker(job, url, target_dir, filename, fsize, expected_sha, source, sf, replace_real="", old_meta_key="", civitai_model_id="", civitai_ver_id=""):
    part_path = os.path.join(target_dir, filename + ".part")
    final_path = os.path.join(target_dir, filename)
    aria = shutil.which("aria2c", path=A.base + os.pathsep + os.environ["PATH"])
    auth_hdrs = _auth_header_for_url(url)
    used_tokens = []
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
            resp, used_tokens = _open_ext_download(url, headers, source, timeout=45)
            with resp:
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
                _check_complete(resp, cur - (existing if mode == "ab" else 0))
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
        meta_target_path = final_path
        meta_target_name = filename
        if final_path.lower().endswith(".zip"):
            job["speed"] = "extracting"
            extracted_files = _extract_safe_model_zip(final_path, target_dir, sf=sf)
            try:
                os.remove(final_path)
            except OSError:
                pass
            if not extracted_files:
                raise RuntimeError("Zip archive did not contain any supported model weights or assets.")
            job["extractedFiles"] = [os.path.relpath(p, target_dir).replace("\\", "/") for p in extracted_files]
            job["names"] = [os.path.basename(p) for p in extracted_files]
            job["done"] = sum(os.path.getsize(p) for p in extracted_files if os.path.isfile(p))
            job["size"] = max(job["size"], job["done"])
            weight_pick = next((p for p in extracted_files if os.path.splitext(p)[1].lower() in MODEL_EXTS), extracted_files[0])
            meta_target_path = weight_pick
            meta_target_name = os.path.basename(weight_pick)
        # Remove the replaced older file only after the new file is safely downloaded, verified, and moved into place
        if replace_real:
            try:
                if os.path.isfile(replace_real) and os.path.realpath(meta_target_path) != replace_real:
                    os.remove(replace_real)
                job["replaced"] = True
                job["replaceName"] = os.path.basename(replace_real)
            except OSError as rm_err:
                job["replaceWarning"] = f"Downloaded new version, could not remove old file: {rm_err}"
        if old_meta_key:
            with meta_cache_lock:
                cache = _load_model_meta_cache()
                if old_meta_key in cache:
                    cache.pop(old_meta_key, None)
                    _save_model_meta_cache(cache)
            with comfy_lock:
                if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
                    comfy_state["last_scan"]["modelMeta"].pop(old_meta_key, None)
        # Immediately save exact Civitai metadata for newly installed / updated models
        if source == "civitai" and sf in ("checkpoints", "loras", "diffusion_models", "embeddings", "ultralytics", "adetailer") and os.path.isfile(meta_target_path):
            try:
                vid_clean = str(civitai_ver_id or "").strip()
                if not re.fullmatch(r"\d{1,12}", vid_clean):
                    m_vid = re.search(r"/api/download/models/(\d{1,12})", url or "")
                    vid_clean = m_vid.group(1) if m_vid else ""
                mid_clean = str(civitai_model_id or "").strip()
                if not re.fullmatch(r"\d{1,12}", mid_clean):
                    mid_clean = ""
                sha_up = (expected_sha or "").upper()
                ver_data = None
                domain = "civitai.red"
                if vid_clean:
                    vd, vdom = _civitai_fetch(f"/api/v1/model-versions/{vid_clean}", timeout=12)
                    if isinstance(vd, dict) and vd.get("id"):
                        ver_data = vd
                        domain = vdom
                if not ver_data and sha_up:
                    vd, vdom = _civitai_fetch(f"/api/v1/model-versions/by-hash/{sha_up}", timeout=12)
                    if isinstance(vd, dict) and vd.get("id"):
                        ver_data = vd
                        domain = vdom
                if ver_data:
                    model_data = None
                    mid_lookup = str(ver_data.get("modelId") or mid_clean or "").strip()
                    if re.fullmatch(r"\d{1,12}", mid_lookup):
                        try:
                            md, _dm = _civitai_fetch(f"/api/v1/models/{mid_lookup}", timeout=10)
                            if isinstance(md, dict) and md.get("id"):
                                model_data = md
                        except Exception:
                            pass
                    meta_entry = _build_civitai_cache_entry(
                        ver_data, domain, sha=sha_up, match_type="hash", model_data=model_data
                    )
                    st_new = os.stat(meta_target_path)
                    new_key = f"{sf}:{meta_target_name}"
                    with meta_cache_lock:
                        cache = _load_model_meta_cache()
                        cache[new_key] = dict(meta_entry, sig=[int(st_new.st_size), int(st_new.st_mtime)])
                        _save_model_meta_cache(cache)
                    with comfy_lock:
                        if comfy_state.get("last_scan") and isinstance(comfy_state["last_scan"].get("modelMeta"), dict):
                            comfy_state["last_scan"]["modelMeta"][new_key] = meta_entry
                    job["metaSaved"] = True
                    job["metaKey"] = new_key
            except Exception:
                pass
        if sf == "strata" and meta_target_name.lower().endswith(".gguf") and os.path.isfile(meta_target_path):
            job["model"] = register(meta_target_path)
        with comfy_lock:
            comfy_state["last_scan_at"] = 0.0
        job["state"] = "done"
        job["speed"] = ""
        _save_download_jobs()
    except HTTPError as he:
        token_name = {"hf": "hfToken", "github": "githubToken", "civitai": "civitaiKey"}.get(source, "")
        toks_present = used_tokens or (_get_provider_tokens(token_name) if token_name else [])
        api_detail = _scrub_secret(_read_http_err_detail(he), toks_present)
        if he.code in (401, 403):
            label = {"hf": "Hugging Face", "github": "GitHub", "civitai": "Civitai"}.get(source, "the provider")
            job["authRequired"] = True
            job["authSource"] = source
            job["authAlreadySignedIn"] = bool(toks_present)
            if source == "civitai" and toks_present:
                suffix = f" ({api_detail})" if api_detail else ""
                msg = f"Access denied ({he.code}){suffix}. Civitai rejected your current sign-in for this file — add a personal Civitai API key in Accounts → Advanced (or check early access)."
            else:
                suffix = f" ({api_detail})" if api_detail else ""
                msg = f"Access denied ({he.code}){suffix}. Sign in to {label} to download this model."
        elif he.code == 404:
            msg = "File not found (404). It may have been moved or deleted."
        else:
            msg = f"HTTP error {he.code}: {_scrub_secret(he.reason, toks_present)}"
        job["state"], job["error"] = "error", msg
        _save_download_jobs()
    except Exception as e:
        token_name = {"hf": "hfToken", "github": "githubToken", "civitai": "civitaiKey"}.get(source, "")
        scrub_list = used_tokens or (_get_provider_tokens(token_name) if token_name else [])
        msg = _scrub_secret(str(e), scrub_list)
        if detail and str(e) not in detail:
            msg += f" ({_scrub_secret(detail, scrub_list)})"
        job["state"], job["error"] = "error", msg
        _save_download_jobs()


def _start_hf_repo_download(body, existing_job=None):
    repo, files, size = check(body)
    names = [f["path"].split("/")[-1] for f in files]
    retry_spec = {
        "kind": "hf-repo",
        "body": {
            "repo": repo,
            "files": [{"path": f["path"], "size": int(f["size"]), "sha": f.get("sha") or ""} for f in files],
        },
    }
    with jobs_lock:
        if existing_job is not None:
            if existing_job.get("state") == "downloading":
                return existing_job
            existing_job.update({
                "source": "hf",
                "subfolder": "strata",
                "repo": repo,
                "names": names,
                "size": size,
                "done": 0,
                "speed": "",
                "eta": "",
                "state": "downloading",
                "error": "",
                "model": "",
                "authRequired": False,
                "authSource": "",
                "authAlreadySignedIn": False,
                "_retry": retry_spec,
            })
            job = existing_job
        else:
            job = {
                "id": uuid.uuid4().hex,
                "source": "hf",
                "subfolder": "strata",
                "repo": repo,
                "names": names,
                "size": size,
                "done": 0,
                "speed": "",
                "eta": "",
                "state": "downloading",
                "error": "",
                "model": "",
                "createdAt": time.time(),
                "_retry": retry_spec,
            }
            jobs[job["id"]] = job
    _save_download_jobs()
    threading.Thread(target=download, args=(job, repo, files), daemon=True).start()
    return job


def _start_ext_download(body, existing_job=None):
    url = str(body.get("url") or "").strip()
    if not _is_allowed_ext_url(url, allow_cdn=False):
        raise ValueError("Download URL host is not in the allow-list")
    source = str(body.get("source") or "hf").lower()
    if source not in ("hf", "civitai", "github", "modelscope", "opencsg", "gitlab", "archive", "openmodeldb"):
        raise ValueError("Invalid download source")
    fsize = max(0, int(body.get("size") or 0))
    sha = str(body.get("sha") or "").strip().lower()
    if sha and not re.fullmatch(r"[0-9a-f]{64}", sha):
        raise ValueError("Invalid SHA-256 checksum")
    target_dir, filename, sf = _resolve_ext_target(body.get("subfolder"), body.get("filename"))
    replace_raw = str(body.get("replacePath") or "").strip()
    side_by_side = bool(body.get("sideBySide"))
    old_meta_key = str(body.get("oldMetaKey") or "").strip()
    civitai_model_id = str(body.get("civitaiModelId") or "").strip()
    if civitai_model_id and not re.fullmatch(r"\d{1,12}", civitai_model_id):
        civitai_model_id = ""
    civitai_ver_id = str(body.get("civitaiVersionId") or "").strip()
    if civitai_ver_id and not re.fullmatch(r"\d{1,12}", civitai_ver_id):
        civitai_ver_id = ""
    replace_real = ""
    if replace_raw:
        try:
            replace_real = _validate_comfy_replace_path(replace_raw)
        except ValueError:
            if existing_job is None:
                raise
            replace_raw = ""
    elif side_by_side and os.path.exists(os.path.join(target_dir, filename)):
        filename = _unique_side_by_side_name(target_dir, filename, str(body.get("versionTag") or ""))
    final_dest = os.path.realpath(os.path.join(target_dir, filename))
    if os.path.exists(final_dest) and (not replace_real or final_dest != replace_real):
        if existing_job is not None:
            with jobs_lock:
                existing_job["state"] = "done"
                existing_job["error"] = ""
                existing_job["speed"] = ""
                existing_job["eta"] = ""
                existing_job["authRequired"] = False
                existing_job["done"] = os.path.getsize(final_dest)
                existing_job["size"] = max(int(existing_job.get("size") or 0), existing_job["done"])
            _save_download_jobs()
            return existing_job
        raise ValueError(f"{filename} is already installed in {sf}")
    with jobs_lock:
        if any(j["state"] == "downloading" and filename in j["names"] and (existing_job is None or j["id"] != existing_job["id"]) for j in jobs.values()):
            raise ValueError(f"{filename} is already downloading")
    if fsize > 0 and fsize + 512 * 2**20 > shutil.disk_usage(target_dir).free:
        raise ValueError("Not enough free disk space in destination drive")
    retry_spec = {
        "kind": "ext",
        "body": {
            "url": url,
            "source": source,
            "subfolder": sf,
            "filename": filename,
            "size": fsize,
            "sha": sha,
            "repo": str(body.get("repo") or ""),
            "replacePath": replace_raw,
            "sideBySide": side_by_side,
            "versionTag": str(body.get("versionTag") or ""),
            "oldMetaKey": old_meta_key,
            "civitaiModelId": civitai_model_id,
            "civitaiVersionId": civitai_ver_id,
        },
    }
    with jobs_lock:
        if existing_job is not None:
            if existing_job.get("state") == "downloading":
                return existing_job
            existing_job.update({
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
                "replaced": False,
                "replaceName": os.path.basename(replace_real) if replace_real else "",
                "sideBySide": side_by_side,
                "metaSaved": False,
                "authRequired": False,
                "authSource": "",
                "authAlreadySignedIn": False,
                "_retry": retry_spec,
            })
            job = existing_job
        else:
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
                "replaced": False,
                "replaceName": os.path.basename(replace_real) if replace_real else "",
                "sideBySide": side_by_side,
                "metaSaved": False,
                "createdAt": time.time(),
                "_retry": retry_spec,
            }
            jobs[job["id"]] = job
    _save_download_jobs()
    threading.Thread(
        target=_download_ext_worker,
        args=(
            job, url, target_dir, filename, fsize, sha, source, sf,
            replace_real, old_meta_key if replace_real else "",
            civitai_model_id, civitai_ver_id,
        ),
        daemon=True,
    ).start()
    return job


def _retry_download_job(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
        retry_spec = dict(job.get("_retry") or {}) if job else None
        state = job.get("state") if job else ""
    if not job:
        raise ValueError("Download job not found")
    if state == "downloading":
        return job
    if state not in ("error", "cancelled"):
        return job
    if not retry_spec or not retry_spec.get("kind"):
        raise ValueError("This job has no saved retry details — start the download again from Models.")
    kind = retry_spec.get("kind")
    payload = dict(retry_spec.get("body") or {})
    if kind == "hf-repo":
        if any(isinstance(f, str) for f in payload.get("files") or []):  # saved by an older version, without sizes
            raise ValueError("Retry is unsupported for this older entry. Start the download again from Models.")
        return _start_hf_repo_download(payload, existing_job=job)
    return _start_ext_download(payload, existing_job=job)


def _retry_failed_downloads(ids=None, source="", include_cancelled=True):
    wanted = {str(x) for x in ids} if ids else None
    states = ("error", "cancelled") if include_cancelled else ("error",)
    with jobs_lock:
        candidates = [
            j["id"] for j in jobs.values()
            if j.get("state") in states
            and j.get("_retry")
            and (wanted is None or j["id"] in wanted)
            and (not source or str(j.get("source") or "").lower() == source)
        ]
    retried = []
    failed = []
    for jid in candidates:
        try:
            job = _retry_download_job(jid)
            retried.append(job["id"])
        except Exception as ex:
            failed.append({"id": jid, "error": str(ex)})
    with jobs_lock:
        snap = [public(j) for j in jobs.values()]
    return {"ok": True, "retried": retried, "failed": failed, "jobs": snap}


def _remove_download_job(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            return 0
        if job.get("state") == "downloading":
            raise ValueError("Cancel the active download before removing it.")
        jobs.pop(job_id, None)
    _save_download_jobs()
    return 1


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

    def _reply_bytes(self, code, data, content_type="application/octet-stream", extra_headers=None):
        self.send_response(code)
        if self.headers.get("Origin") in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        # Always: otherwise a cached plain <img> copy blocks the later canvas (inpaint) load of the same URL
        self.send_header("Vary", "Origin")
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", "private, max-age=300")
        if extra_headers:
            for hk, hv in extra_headers.items():
                self.send_header(hk, str(hv))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_model3d(self, path):
        with open(path, "rb") as f:
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Vary", "Origin")
            self.send_header("Content-Type", "model/gltf-binary")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(os.fstat(f.fileno()).st_size))
            self.end_headers()
            shutil.copyfileobj(f, self.wfile, 1 << 20)

    def _receive_model3d(self):
        """A model arrives as it is, not inside JSON, because it can be hundreds of megabytes."""
        qs = parse_qs(urlparse(self.path).query)
        self.close_connection = True  # what is left of a refused file must not be read as the next request
        try:
            size = int(self.headers.get("Content-Length") or 0)
            return self.reply(200, models_3d.save(qs.get("name", [""])[0], self.rfile.read, size, replace=qs.get("replace", [""])[0] == "1"))
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        except OSError as e:
            return self.reply(502, {"error": f"The model couldn't be saved: {e.strerror or e}"})

    def _receive_document(self):
        self.close_connection = True
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if not 0 < size <= documents.MAX_FILE:
                raise ValueError(f"That file is empty or larger than {documents.MAX_FILE >> 20} MB.")
            qs = parse_qs(urlparse(self.path).query)
            name = qs.get("name", [""])[0]
            ocr = (qs.get("ocr", ["1"])[0] or "1").lower() not in ("0", "false", "no")
            return self.reply(200, documents.read(name, self.rfile.read(size), use_ocr=ocr))
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        except Exception as e:
            return self.reply(502, {"error": str(e)})

    def _stream_chat(self, run):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Vary", "Origin")
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        coding_ai.relay_chat(run, self.wfile.write)

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_GET(self):
        parsed = urlparse(self.path)
        route = parsed.path
        qs = parse_qs(parsed.query)
        if route == "/slot-cache" and (self.allowed() or self.is_local_cli()):
            return self.reply(200, slot_cache_info())
        if route == "/3d/thumb":
            # Pictures don't send an Origin header, so only the Host is checked, like for /comfy/view.
            if self.headers.get("Host") not in HOSTS:
                return self.reply(403, {"error": "forbidden"})
            try:
                with open(models_3d.thumb_of(qs.get("name", [""])[0]), "rb") as f:
                    return self._reply_bytes(200, f.read(), "image/jpeg")
            except OSError:
                return self.reply(404, {"error": "not found"})
        if route == "/comfy/view":
            # Media elements don't send Origin header; validate Host strictly + path/type sanitization
            if self.headers.get("Host") not in HOSTS:
                return self.reply(403, {"error": "forbidden"})
            fn = (qs.get("filename", [""])[0] or "").strip()
            sf = (qs.get("subfolder", [""])[0] or "").strip()
            tp = (qs.get("type", ["output"])[0] or "output").strip()
            if tp not in ("output", "temp", "input", "slm") or not _valid_comfy_part(fn, False) or not _valid_comfy_part(sf, True):
                return self.reply(400, {"error": "invalid media parameters"})
            ext_mime = {
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".webp": "image/webp",
                ".gif": "image/gif",
                ".apng": "image/apng",
                ".mp4": "video/mp4",
                ".webm": "video/webm",
                ".mov": "video/quicktime",
                ".mkv": "video/x-matroska",
                ".mp3": "audio/mpeg",
                ".wav": "audio/wav",
                ".flac": "audio/flac",
                ".ogg": "audio/ogg",
            }
            try:
                if tp == "slm":
                    local_path = os.path.realpath(os.path.join(SLM_STITCH_DIR, fn))
                    stitch_root = os.path.realpath(SLM_STITCH_DIR)
                    if not (local_path.startswith(stitch_root + os.sep) and os.path.isfile(local_path)):
                        return self.reply(404, {"error": "stitched clip not found"})
                    ctype = ext_mime.get(os.path.splitext(fn)[1].lower(), "video/mp4")
                    with open(local_path, "rb") as f:
                        raw_bytes = f.read(160 * 1024 * 1024)
                else:
                    view_qs = urlencode({"filename": fn, "subfolder": sf, "type": tp})
                    with _LOCAL_OPENER.open(Request(_comfy_base_url() + "/view?" + view_qs), timeout=25) as resp:
                        ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                        if not ctype or ctype == "application/octet-stream":
                            ctype = ext_mime.get(os.path.splitext(fn)[1].lower(), "image/png")
                        if not (ctype.startswith("image/") or ctype.startswith("video/") or ctype.startswith("audio/")):
                            return self.reply(400, {"error": "unexpected content type"})
                        raw_bytes = resp.read(120 * 1024 * 1024)
                rng = self.headers.get("Range")
                if rng and (ctype.startswith("video/") or ctype.startswith("audio/")):
                    m_rng = re.match(r"bytes=(\d*)-(\d*)", rng.strip())
                    if m_rng and (m_rng.group(1) or m_rng.group(2)):
                        total = len(raw_bytes)
                        if not m_rng.group(1) and m_rng.group(2):
                            suffix = int(m_rng.group(2))
                            s_b = max(0, total - suffix)
                            e_b = total - 1
                        else:
                            s_b = int(m_rng.group(1))
                            e_b = int(m_rng.group(2)) if m_rng.group(2) else total - 1
                            e_b = min(e_b, total - 1)
                        if total <= 0 or s_b >= total or s_b > e_b or s_b < 0:
                            self.send_response(416)
                            if self.headers.get("Origin") in ORIGINS:
                                self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
                                self.send_header("Access-Control-Allow-Private-Network", "true")
                                self.send_header("Vary", "Origin")
                            self.send_header("Accept-Ranges", "bytes")
                            self.send_header("Content-Range", f"bytes */{total}")
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return None
                        chunk = raw_bytes[s_b:e_b + 1]
                        self.send_response(206)
                        if self.headers.get("Origin") in ORIGINS:
                            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
                            self.send_header("Access-Control-Allow-Private-Network", "true")
                            self.send_header("Vary", "Origin")
                        self.send_header("Content-Type", ctype)
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header("Content-Range", f"bytes {s_b}-{e_b}/{total}")
                        self.send_header("Content-Length", str(len(chunk)))
                        self.end_headers()
                        return self.wfile.write(chunk)
                return self._reply_bytes(200, raw_bytes, ctype, {"Accept-Ranges": "bytes"} if ctype.startswith("video/") else None)
            except Exception as e:
                return self.reply(404, {"error": str(e)})
        m_cb = re.fullmatch(r"/auth/callback/(civitai|hf|github)/?", route)
        if m_cb:
            if self.headers.get("Host") not in HOSTS:
                return self.reply(403, {"error": "forbidden"})
            status_code, html_bytes = _oauth_handle_callback(m_cb.group(1), qs)
            self.send_response(status_code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(html_bytes)))
            self.end_headers()
            return self.wfile.write(html_bytes)
        m_ai = re.fullmatch(r"/auth/callback(/openrouter)?/?", route)
        if m_ai:
            if self.headers.get("Host") not in HOSTS:
                return self.reply(403, {"error": "forbidden"})
            pid = "openrouter" if m_ai.group(1) else "chatgpt"
            ok, msg = coding_ai.signin_callback(pid, qs)
            html_bytes = _oauth_callback_html(ok, coding_ai.PROVIDERS[pid]["label"], msg)
            self.send_response(200 if ok else 400)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Length", str(len(html_bytes)))
            self.end_headers()
            return self.wfile.write(html_bytes)
        if not self.allowed():
            return self.reply(403, {"error": "forbidden"})
        try:
            if route == "/stats":
                return self.reply(200, stats())
            if route == "/info":
                return self.reply(200, info())
            if route == "/speedup":
                return self.reply(200, speedup.status())
            if route == "/downloads":
                with jobs_lock:
                    snap = [public(j) for j in jobs.values()]
                return self.reply(200, snap)
            if route == "/slot-cache":
                return self.reply(200, slot_cache_info())
            if route == "/shutdown/status":
                return self.reply(200, shutdown_status())
            if route == "/voice/status":
                return self.reply(200, voice_chat.status())
            if route == "/voice/clones":
                return self.reply(200, {"clones": voice_chat.list_clones()})
            if route == "/web/status":
                return self.reply(200, {"ready": web_search.ready()})
            if route == "/docs/status":
                return self.reply(200, documents.status())
            if route == "/3d/library":
                return self.reply(200, models_3d.library())
            if route == "/3d/file":
                return self._send_model3d(models_3d.path_of(qs.get("name", [""])[0]))
            if route == "/3d/status":
                return self.reply(200, model3d_status())
            if route == "/3d/find":
                return self.reply(200, models_3d.find(qs.get("q", [""])[0], int(qs.get("page", ["0"])[0])))
            if route == "/comfy/discover":
                force = (qs.get("force", ["0"])[0] or "0") in ("1", "true", "yes")
                fast = (qs.get("fast", ["0"])[0] or "0") in ("1", "true", "yes")
                return self.reply(200, discover_comfyui(force=force, check_running=not fast))
            if route == "/comfy/status":
                lite = (qs.get("lite", ["0"])[0] or "0") in ("1", "true", "yes")
                return self.reply(200, comfy_status(lite=lite))
            if route == "/comfy/accel":
                force = (qs.get("force", ["0"])[0] or "0") in ("1", "true", "yes")
                return self.reply(200, _probe_comfy_accel(force=force))
            if route == "/comfy/modules":
                return self.reply(200, _comfy_modules_status())
            if route == "/comfy/adetailer/scan":
                return self.reply(200, scan_comfy_adetailer())
            if route == "/comfy/video-capabilities":
                return self.reply(200, comfy_video_capabilities())
            if route == "/comfy/models":
                return self.reply(200, scan_comfy_models())
            if route == "/comfy/history":
                return self.reply(200, comfy_history((qs.get("id", [""])[0] or "").strip()))
            if route == "/comfy/progress":
                return self.reply(200, comfy_progress((qs.get("id", [""])[0] or "").strip()))
            if route == "/comfy/log":
                lines = int((qs.get("lines", ["140"])[0] or "140"))
                return self.reply(200, _comfy_log_tail(lines))
            if route == "/comfy/tags":
                q = qs.get("q", [""])[0] or ""
                lim = int((qs.get("limit", ["20"])[0] or "20"))
                cat = qs.get("cat", [""])[0]
                return self.reply(200, search_danbooru_tags(q, lim, cat=cat if cat != "" else None))
            if route == "/comfy/tags/explain":
                tag = qs.get("tag", [""])[0] or ""
                online = (qs.get("online", ["1"])[0] or "1") != "0"
                return self.reply(200, explain_danbooru_tag(tag, allow_wiki=online))
            if route == "/comfy/tags/datasets":
                return self.reply(200, get_tag_datasets())
            if route == "/comfy/tags/summary":
                q = qs.get("q", [""])[0] or ""
                cat = qs.get("cat", [""])[0]
                mc = int((qs.get("minCount", ["0"])[0] or "0"))
                lim = int((qs.get("limit", ["200"])[0] or "200"))
                off = int((qs.get("offset", ["0"])[0] or "0"))
                ds = (qs.get("dataset", [""])[0] or "").strip()
                return self.reply(200, get_tag_dataset_summary(q, cat=cat if cat != "" else None, min_count=mc, limit=lim, offset=off, dataset=ds))
            if route == "/comfy/tags/packs":
                return self.reply(200, {"packs": TAG_STARTER_PACKS, "remotePresets": TAG_REMOTE_PRESETS, "datasets": _load_dataset_registry()})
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
                    "comfySageAttention": bool(cfg.get("comfySageAttention", False)),
                    "comfyTritonAttention": bool(cfg.get("comfyTritonAttention", False)),
                    "comfyFlashAttention": bool(cfg.get("comfyFlashAttention", False)),
                    "comfyKitchenAttention": bool(cfg.get("comfyKitchenAttention", False)),
                    "comfyAutoAttention": bool(cfg.get("comfyAutoAttention", False)),
                    "comfyFastMode": bool(cfg.get("comfyFastMode", False)),
                    "comfyAutoFixErrors": bool(cfg.get("comfyAutoFixErrors", True)),
                    "subfolders": disc.get("subfolders", {}),
                    "extraModelDirs": disc.get("extraModelDirs", {}),
                    "hasCivitaiKey": bool(_get_token("civitaiKey")),
                    "hasHfToken": bool(_get_token("hfToken")),
                    "hasGithubToken": bool(_get_token("githubToken")),
                    "authStatus": _oauth_status_payload()["providers"],
                })
            if route == "/api/auth/status":
                return self.reply(200, _oauth_status_payload())
            if route == "/sources/search":
                return self.reply(200, _sources_search(qs))
            if route == "/sources/detail":
                return self.reply(200, _sources_detail(qs))
            if route == "/sources/description":
                return self.reply(200, _sources_description(qs))
            if route == "/sources/gallery":
                return self.reply(200, _sources_gallery(qs))
            if route == "/sources/image-meta":
                return self.reply(200, _sources_image_meta(qs))
            if route == "/sources/llm-info":
                return self.reply(200, _sources_llm_info(qs))
            if route == "/sources/insights":
                return self.reply(200, _sources_insights(qs))
            if route == "/comfy/model-updates":
                return self.reply(200, check_comfy_model_updates(qs))
            if route == "/comfy/model-tips":
                return self.reply(200, _comfy_model_tips(qs))
            if route == "/llm/kv-cache":
                return self.reply(200, get_llm_kv_cache())
            if route == "/code/workspace":
                return self.reply(200, code_workspace_info())
            if route == "/code/mcp":
                return self.reply(200, code_mcp_list())
            if route == "/code/ai/status":
                return self.reply(200, coding_ai.status())
            if route == "/code/ai/models":
                return self.reply(200, coding_ai.models(qs.get("provider", [""])[0], qs.get("force", ["0"])[0] == "1"))
            if route == "/code/pi":
                return self.reply(200, code_pi_status())
            if route == "/code/pi/events":
                return self.reply(200, code_pi_events(qs.get("id", [""])[0], int(qs.get("after", ["0"])[0])))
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
        route = urlparse(self.path).path
        if route == "/slot-cache/save-active" and self.is_local_cli():
            if last_active_slot["model"] and last_active_slot["chat"]:
                return self.reply(200, slot_cache_save(last_active_slot["model"], last_active_slot["chat"], last_active_slot["promptHash"]))
            return self.reply(200, {"ok": False, "reason": "no active slot"})
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if route == "/3d/save" and self.allowed() and ctype == "model/gltf-binary":
            return self._receive_model3d()
        if route == "/docs/read" and self.allowed() and ctype == "application/octet-stream":
            return self._receive_document()
        if not self.allowed() or ctype != "application/json":
            return self.reply(403, {"error": "forbidden"})
        try:
            big = ("/comfy/upload", "/comfy/tags/save", "/comfy/generate", "/code/file", "/code/ai/chat")
            max_body = (30 << 20) if route in big else (2 << 20)
            try:
                clen = max(0, int(self.headers.get("Content-Length") or 0))
            except ValueError:
                clen = 0
            if clen > max_body:
                self.close_connection = True
                return self.reply(413, {"error": f"That is too large to send (limit {max_body >> 20} MB)."})
            body = json.loads((self.rfile.read(clen) if clen else b"{}") or b"{}")
            if route == "/3d/thumb":
                return self.reply(200, models_3d.save_thumb(body.get("name"), body.get("dataUrl")))
            if route == "/3d/rename":
                return self.reply(200, models_3d.rename(body.get("name"), body.get("to")))
            if route == "/3d/delete":
                return self.reply(200, models_3d.delete(body.get("name")))
            if route == "/3d/get":
                return self.reply(200, models_3d.get(body.get("id")))
            if route == "/3d/collect":
                return self.reply(200, model3d_collect(body))
            if route == "/3d/folder":
                os.makedirs(models_3d.folder, exist_ok=True)
                os.startfile(models_3d.folder)
                return self.reply(200, {"ok": True})
            if route == "/speedup":
                return self.reply(200, speedup.start(body.get("models")))
            if route == "/speedup/stop":
                return self.reply(200, speedup.stop())
            if route == "/download":
                job = _start_hf_repo_download(body)
                return self.reply(200, public(job))
            if route == "/download/ext":
                job = _start_ext_download(body)
                return self.reply(200, public(job))
            if route == "/download/retry":
                job_id = str(body.get("id") or "").strip()
                job = _retry_download_job(job_id)
                return self.reply(200, public(job))
            if route == "/downloads/retry-failed":
                ids = body.get("ids") if isinstance(body.get("ids"), list) else None
                src = str(body.get("source") or "").strip().lower()
                include_cancelled = bool(body.get("includeCancelled", True))
                res = _retry_failed_downloads(ids=ids, source=src, include_cancelled=include_cancelled)
                return self.reply(200, res)
            if route == "/downloads/remove":
                job_id = str(body.get("id") or "").strip()
                removed = _remove_download_job(job_id)
                return self.reply(200, {"ok": True, "removed": removed})
            if route == "/cancel":
                with jobs_lock:
                    job = jobs[body["id"]]
                    if job["state"] == "downloading":
                        job["state"] = "cancelled"  # the .part file stays, so downloading again resumes
                        if job.get("proc"):
                            job["proc"].terminate()
                    snap = public(job)
                _save_download_jobs()
                return self.reply(200, snap)
            if route == "/downloads/clear":
                only_failed = bool(body.get("onlyFailed", False))
                include_failed = bool(body.get("includeFailed", True))
                with jobs_lock:
                    if only_failed:
                        keep = {k: v for k, v in jobs.items() if v.get("state") not in ("error", "cancelled")}
                    elif include_failed:
                        keep = {k: v for k, v in jobs.items() if v.get("state") == "downloading"}
                    else:
                        keep = {k: v for k, v in jobs.items() if v.get("state") in ("downloading", "error")}
                    removed = len(jobs) - len(keep)
                    jobs.clear()
                    jobs.update(keep)
                _save_download_jobs()
                return self.reply(200, {"ok": True, "removed": removed})
            if route == "/context":
                return self.reply(200, set_model_ctx(body.get("model"), body.get("ctx")))
            if route == "/llm/kv-cache":
                return self.reply(200, set_llm_kv_cache(body.get("kvType")))
            if route == "/code/mcp":
                return self.reply(200, code_mcp_save(body.get("servers")))
            if route == "/code/mcp/test":
                return self.reply(200, code_mcp_test(body.get("server")))
            if route == "/slot-cache/save":
                return self.reply(200, slot_cache_save(body.get("model"), body.get("chat"), body.get("promptHash", "")))
            if route == "/slot-cache/restore":
                return self.reply(200, slot_cache_restore(body.get("model"), body.get("chat"), body.get("promptHash", "")))
            if route == "/voice/hear":
                return self.reply(200, voice_chat.hear(body.get("audio")))
            if route == "/voice/say":
                return self._reply_bytes(
                    200,
                    voice_chat.say(
                        body.get("text"),
                        body.get("voice"),
                        engine=body.get("engine") or "supertonic",
                        clone_id=body.get("clone") or "",
                    ),
                    "audio/wav",
                )
            if route == "/voice/clones":
                return self.reply(200, voice_chat.save_clone(body.get("name"), body.get("audio")))
            if route == "/voice/clones/delete":
                return self.reply(200, voice_chat.delete_clone(body.get("id")))
            if route == "/voice/start":
                return self.reply(200, voice_chat.start())
            if route == "/voice/stop":
                return self.reply(200, voice_chat.stop())
            if route == "/voice/install":
                return self.reply(200, voice_chat.install())
            if route == "/docs/install":
                return self.reply(200, documents.install())
            if route == "/docs/embed":
                return self.reply(200, documents.embed(body.get("texts")))
            if route == "/web/install":
                return self.reply(200, web_search.install())
            if route == "/web/search":
                return self.reply(200, web_search.search(body.get("query")))
            if route == "/web/read":
                return self.reply(200, web_search.read(body.get("url")))
            if route == "/slot-cache/clear":
                return self.reply(200, slot_cache_clear())
            if route == "/comfy/start":
                return self.reply(200, start_comfyui(
                    wait_secs=body.get("waitSecs", 2),
                    launcher_id=body.get("launcherId", ""),
                    extra_args=body.get("extraArgs", ""),
                ))
            if route == "/comfy/stop":
                return self.reply(200, stop_comfyui())
            if route == "/comfy/modules/install":
                return self.reply(200, install_comfy_module(body.get("moduleId", "")))
            if route == "/comfy/generate":
                return self.reply(200, comfy_generate(body))
            if route == "/comfy/ensure-vae":
                return self.reply(200, ensure_vae_for_family(body))
            if route == "/comfy/save":
                return self.reply(200, comfy_save_output(body))
            if route == "/comfy/stitch":
                return self.reply(200, comfy_stitch_videos(body))
            if route == "/comfy/upload":
                return self.reply(200, _comfy_upload_image(body))
            if route == "/comfy/interrupt":
                _comfy_json("POST", "/interrupt", {}, timeout=5)
                return self.reply(200, {"ok": True})
            if route == "/comfy/queue/delete":
                del_ids = [str(x) for x in (body.get("delete") or []) if re.fullmatch(r"[A-Za-z0-9_-]{6,80}", str(x))]
                if body.get("clear"):
                    _comfy_json("POST", "/queue", {"clear": True}, timeout=5)
                elif del_ids:
                    _comfy_json("POST", "/queue", {"delete": del_ids}, timeout=5)
                return self.reply(200, {"ok": True})
            if route == "/comfy/free":
                _comfy_json("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=10)
                return self.reply(200, {"ok": True})
            if route == "/comfy/models/delete":
                return self.reply(200, delete_comfy_model(body.get("path")))
            if route == "/comfy/models/delete-bulk":
                return self.reply(200, delete_comfy_models_bulk(body.get("paths") or []))
            if route == "/comfy/models/move-gguf":
                return self.reply(200, move_comfy_gguf_model(body.get("name"), body.get("kind") or "unet"))
            if route == "/models/delete":
                names = body.get("names")
                if not names and body.get("name"):
                    names = [body.get("name")]
                gone = delete_llm_models(names or [])
                if not speedup.state["running"]:  # a running test tidies up when it ends
                    speedup.tidy()
                return self.reply(200, gone)
            if route == "/comfy/model-meta":
                return self.reply(200, set_model_meta_override(
                    body.get("category"),
                    body.get("name"),
                    body.get("family"),
                    body.get("prediction", ""),
                    body.get("variant", ""),
                ))
            if route == "/comfy/identify":
                return self.reply(200, identify_model_via_civitai(
                    body.get("category"),
                    body.get("name"),
                    allow_search=bool(body.get("allowSearch", True)),
                    custom_query=str(body.get("customQuery") or ""),
                    force=bool(body.get("force", False)),
                ))
            if route == "/comfy/tags/sync-danbooru":
                return self.reply(200, sync_danbooru_tags_api(body if isinstance(body, dict) else {}))
            if route == "/comfy/tags/fetch-url":
                return self.reply(200, fetch_remote_tag_dataset(body if isinstance(body, dict) else {}))
            if route == "/comfy/tags/save":
                return self.reply(200, save_tag_dataset(body if isinstance(body, dict) else {}))
            if route == "/comfy/tags/datasets/toggle":
                return self.reply(200, toggle_tag_dataset(body if isinstance(body, dict) else {}))
            if route == "/comfy/tags/datasets/delete":
                return self.reply(200, delete_tag_dataset(body if isinstance(body, dict) else {}))
            if route == "/api/auth/client-config":
                pid = str(body.get("provider") or "").strip().lower()
                if pid == "huggingface":
                    pid = "hf"
                if pid not in OAUTH_PROVIDERS:
                    raise ValueError("Unsupported provider")
                with config_lock:
                    cfg = _load_config()
                    oc = cfg.get("oauthClients")
                    if not isinstance(oc, dict):
                        oc = {}
                    cur = dict(oc.get(pid) or {})
                    if "clientId" in body:
                        cid = str(body.get("clientId") or "").strip()[:240]
                        if cid:
                            cur["clientId"] = cid
                        else:
                            cur.pop("clientId", None)
                    if "clientSecret" in body:
                        csec = str(body.get("clientSecret") or "").strip()[:400]
                        if csec:
                            cur["clientSecret"] = csec
                        else:
                            cur.pop("clientSecret", None)
                    if cur:
                        oc[pid] = cur
                    else:
                        oc.pop(pid, None)
                    cfg["oauthClients"] = oc
                    _save_config(cfg)
                return self.reply(200, _oauth_status_payload())
            if route == "/api/auth/start":
                return self.reply(200, _oauth_start(body.get("provider"), open_browser=bool(body.get("openBrowser", False))))
            if route == "/api/auth/device/cancel":
                pid = str(body.get("provider") or "github").strip().lower()
                with oauth_lock:
                    dev = _oauth_device.pop(pid, None)
                    if dev and dev.get("_cancel"):
                        dev["_cancel"].set()
                return self.reply(200, _oauth_status_payload())
            if route == "/api/auth/logout":
                return self.reply(200, _oauth_logout(body.get("provider")))
            if route == "/api/auth/verify-key":
                return self.reply(200, _verify_and_save_provider_key(body.get("provider"), body.get("key"), save=bool(body.get("save", True))))
            if route == "/api/auth/open-url":
                raw_url = str(body.get("url") or "").strip()
                parsed = urlsplit(raw_url)
                host = (parsed.hostname or "").lower().rstrip(".")
                allowed_domains = (
                    "github.com", "huggingface.co", "hf.co",
                    "civitai.com", "civitai.red", "polyhaven.com",
                    "modelscope.cn", "opencsg.com", "seaart.ai",
                    "civarchive.com", "kaggle.com", "openmodeldb.info",
                    "gitlab.com", "archive.org",
                    "comfy.org", "arxiv.org", "reddit.com",
                    "youtube.com", "youtu.be", "openrouter.ai",
                    "ollama.com", "google.com", "openai.com",
                    "anthropic.com", "groq.com", "deepseek.com",
                    "x.ai", "mistral.ai", "together.ai",
                    "fireworks.ai", "cohere.com", "perplexity.ai",
                )
                host_ok = any(host == d or host.endswith("." + d) for d in allowed_domains)
                if (
                    len(raw_url) > 2048
                    or parsed.scheme != "https"
                    or parsed.username
                    or parsed.password
                    or any(ch in raw_url for ch in ("\r", "\n", "\x00"))
                    or not host_ok
                ):
                    raise ValueError("URL not allowed")
                try:
                    opened = bool(webbrowser.open(raw_url, new=2))
                except Exception as ex:
                    return self.reply(200, {"ok": False, "error": str(ex)})
                return self.reply(200, {"ok": opened})
            if route == "/sources/config":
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
                    if "comfySageAttention" in body:
                        cfg["comfySageAttention"] = bool(body.get("comfySageAttention"))
                    if "comfyTritonAttention" in body:
                        cfg["comfyTritonAttention"] = bool(body.get("comfyTritonAttention"))
                    if "comfyFlashAttention" in body:
                        cfg["comfyFlashAttention"] = bool(body.get("comfyFlashAttention"))
                    if "comfyKitchenAttention" in body:
                        cfg["comfyKitchenAttention"] = bool(body.get("comfyKitchenAttention"))
                    if "comfyAutoAttention" in body:
                        cfg["comfyAutoAttention"] = bool(body.get("comfyAutoAttention"))
                    if "comfyFastMode" in body:
                        cfg["comfyFastMode"] = bool(body.get("comfyFastMode"))
                    if "comfyAutoFixErrors" in body:
                        cfg["comfyAutoFixErrors"] = bool(body.get("comfyAutoFixErrors"))
                    key_pid = {"civitaiKey": "civitai", "hfToken": "hf", "githubToken": "github"}
                    for tk in ("civitaiKey", "hfToken", "githubToken"):
                        if tk in body:
                            val = _normalize_api_token(body.get(tk))
                            km = cfg.get("apiKeyMeta") if isinstance(cfg.get("apiKeyMeta"), dict) else {}
                            km.pop(key_pid[tk], None)
                            if km:
                                cfg["apiKeyMeta"] = km
                            else:
                                cfg.pop("apiKeyMeta", None)
                            if val:
                                cfg[tk] = val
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
                    "comfySageAttention": bool(cfg.get("comfySageAttention", False)),
                    "comfyTritonAttention": bool(cfg.get("comfyTritonAttention", False)),
                    "comfyFlashAttention": bool(cfg.get("comfyFlashAttention", False)),
                    "comfyKitchenAttention": bool(cfg.get("comfyKitchenAttention", False)),
                    "comfyAutoAttention": bool(cfg.get("comfyAutoAttention", False)),
                    "comfyFastMode": bool(cfg.get("comfyFastMode", False)),
                    "comfyAutoFixErrors": bool(cfg.get("comfyAutoFixErrors", True)),
                    "hasCivitaiKey": bool(_get_token("civitaiKey")),
                    "hasHfToken": bool(_get_token("hfToken")),
                    "hasGithubToken": bool(_get_token("githubToken")),
                })
            if route == "/code/workspace":
                return self.reply(200, code_set_workspace(body.get("root", "")))
            if route == "/code/file":
                return self.reply(200, code_write_file(body.get("path", ""), body.get("content", ""), create=body.get("create") is True))
            if route == "/code/file/delete":
                return self.reply(200, code_delete_file(body.get("path", "")))
            if route == "/code/mkdir":
                return self.reply(200, code_mkdir(body.get("path", "")))
            if route == "/code/git/action":
                return self.reply(200, code_git_action(body))
            if route == "/code/exec/start":
                return self.reply(200, code_exec_start(body.get("command", "")))
            if route == "/code/pi/start":
                return self.reply(200, code_pi_start(body.get("model")))
            if route == "/code/pi/send":
                return self.reply(200, code_pi_send(body.get("id"), body.get("record")))
            if route == "/code/pi/stop":
                return self.reply(200, code_pi_stop())
            if route == "/code/exec/stop":
                return self.reply(200, code_exec_stop(body.get("id", "")))
            if route == "/code/ai/link":
                return self.reply(200, coding_ai.link(body))
            if route == "/code/ai/unlink":
                return self.reply(200, coding_ai.unlink(body.get("provider", "")))
            if route == "/code/ai/signin":
                return self.reply(200, coding_ai.signin_start(body.get("provider", "")))
            if route == "/code/ai/chat":
                return self._stream_chat(coding_ai.start_chat(body))
            if route == "/shutdown":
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
    if rp != root and not rp.startswith(root.rstrip(os.sep) + os.sep):  # a drive root already ends in a separator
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
    if os.path.exists(os.path.join(root, ".git")):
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
        "isGit": bool(root and os.path.exists(os.path.join(root, ".git"))),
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
        dirs[:] = sorted((d for d in dirs if d not in CODE_SKIP_DIRS), key=str.lower)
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


_CODE_BIN_EXTS = frozenset({
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".avif", ".mp4", ".webm", ".mov", ".avi",
    ".mp3", ".wav", ".ogg", ".flac", ".m4a", ".zip", ".tar", ".gz", ".7z", ".rar", ".pdf", ".woff", ".woff2",
    ".ttf", ".otf", ".eot", ".wasm", ".pyc", ".pyo", ".pyd", ".so", ".dll", ".exe", ".bin", ".safetensors",
    ".gguf", ".ckpt", ".pt", ".pth", ".onnx", ".glb", ".gltf", ".fbx", ".obj", ".sqlite", ".db",
})


def code_search(query):
    root = _code_root()
    q = str(query or "").strip()
    if not root or len(q) < 2:
        return {"hits": [], "truncated": False}
    ql = q.lower()
    ql_b = ql.encode("utf-8", errors="ignore")
    is_ascii = ql.isascii()
    hits = []
    truncated = False
    for dirpath, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in CODE_SKIP_DIRS]
        for fn in files:
            if os.path.splitext(fn)[1].lower() in _CODE_BIN_EXTS:
                continue
            fp = os.path.join(dirpath, fn)
            try:
                if os.path.getsize(fp) > 512 * 1024:
                    continue
                with open(fp, "rb") as bf:
                    raw = bf.read(512 * 1024)
                if b"\x00" in raw[:4096]:
                    continue
                # Fast byte pre-check skips decoding non-matching files for ASCII queries.
                if is_ascii and ql_b not in raw.lower():
                    continue
                text = raw.decode("utf-8", errors="replace")
            except OSError:
                continue
            if not is_ascii and ql not in text.lower():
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


def _code_decode(raw):
    """Returns the text and how it was stored, so a save writes it back the same way."""
    try:
        return raw.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        try:
            return raw.decode("cp1252"), "cp1252"
        except UnicodeDecodeError:
            return raw.decode("latin-1"), "latin-1"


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
    text, encoding = _code_decode(raw)
    # The editor works with plain line breaks. Saving puts the file's own kind back.
    return {"path": rel, "size": sz, "encoding": encoding, "eol": "crlf" if "\r\n" in text else "lf", "content": text.replace("\r\n", "\n")}


def code_write_file(rel_path, content, create=False):
    fp, rel = _code_resolve(rel_path)
    if not isinstance(content, str):
        raise ValueError("File content must be text")
    if os.path.isdir(fp):
        raise ValueError(f"{rel} is a folder")
    exists = os.path.isfile(fp)
    if create and exists:
        raise ValueError(f"{rel} already exists")
    encoding = "utf-8"
    if exists and os.path.getsize(fp) <= CODE_MAX_FILE_BYTES * 2:
        with open(fp, "rb") as f:
            old = f.read()
        old_text, encoding = _code_decode(old)
        if old_text.count("\r\n") * 2 > old_text.count("\n"):
            content = content.replace("\r\n", "\n").replace("\n", "\r\n")
    try:
        data = content.encode(encoding)
    except UnicodeEncodeError:
        data = content.encode("utf-8")
    if len(data) > CODE_MAX_FILE_BYTES * 2:
        raise ValueError("File content exceeds 2 MB write limit")
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    tmp = fp + ".sltmp"
    with open(tmp, "wb") as f:
        f.write(data)
    if exists:
        shutil.copymode(fp, tmp)
    os.replace(tmp, fp)
    return {"ok": True, "path": rel, "bytes": len(data)}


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
    if not os.path.exists(os.path.join(root, ".git")):  # a file in worktrees and submodules
        return {"isGit": False, "branch": "", "branches": [], "files": []}
    try:
        st = _git_run(root, ["status", "--porcelain=v1", "-z", "-uall"])
        br = _git_run(root, ["branch", "--show-current"])
        brs = _git_run(root, ["branch", "--format=%(refname:short)"])
    except Exception as e:
        return {"isGit": True, "error": str(e), "branch": "", "branches": [], "files": []}
    files = []
    # With -z the names come unquoted, and a rename is followed by its old name.
    parts = iter((st.stdout or "").split("\0"))
    for line in parts:
        if len(line) < 4:
            continue
        code = line[:2]
        files.append({"code": code, "path": line[3:], "staged": code[0] not in (" ", "?"), "unstaged": code[1] != " "})
        if code[0] in "RC":
            files[-1]["from"] = next(parts, "")
    branches = [b.strip() for b in (brs.stdout or "").splitlines() if b.strip()]
    branches = [b for b in branches if not b.startswith("(")]
    return {"isGit": True, "branch": (br.stdout or "").strip(), "branches": branches, "files": files}


def code_git_diff(rel_path="", staged=False):
    root = _code_root()
    if not root or not os.path.exists(os.path.join(root, ".git")):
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
    if not root or not os.path.exists(os.path.join(root, ".git")):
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
        has_head = _git_run(root, ["rev-parse", "--verify", "HEAD"]).returncode == 0
        if has_head:
            r = _git_run(root, ["reset", "HEAD", "--", clean_rel])
        else:
            r = _git_run(root, ["rm", "--cached", "-f", "--", clean_rel])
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
            stdin=subprocess.DEVNULL,  # there is nowhere to type an answer, so a prompt must not wait for one
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env={**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8"},
            creationflags=flags,
        )
        with code_lock:
            job["proc"] = p
        for line in p.stdout:
            with code_lock:
                job["output"] += line
                if len(job["output"]) > CODE_MAX_OUTPUT_CHARS:
                    job["output"] = "… (earlier output truncated)\n" + job["output"][-CODE_MAX_OUTPUT_CHARS:]
        p.stdout.close()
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
        # Keep only the 10 most recent finished jobs in memory
        finished = sorted((j["startedAt"], k) for k, j in code_exec_jobs.items() if j["state"] != "running")
        for _at, old in finished[:-10]:
            code_exec_jobs.pop(old, None)
        code_exec_jobs[jid] = job
    threading.Thread(target=_code_exec_worker, args=(job, cmd, root), daemon=True).start()
    return {"ok": True, "id": jid, "state": "running", "cwd": root}


def _kill_tree(p):
    if os.name == "nt":
        subprocess.run(["taskkill.exe", "/f", "/t", "/pid", str(p.pid)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NOWIN, timeout=5)
    else:
        p.terminate()


# ---------- the coding agent Pi, shown in the AI Coding Chat ----------
# Pi runs hidden in its RPC mode (one JSON record per line). pi-agent.js makes it ask before it changes or runs anything.
PI_COMMANDS = {"prompt", "abort", "set_thinking_level", "extension_ui_response"}
pi_ready = threading.Condition()
pi_start_lock = threading.Lock()
pi_run = None


def _pi_env():
    """Adds folders that an installer put on the PATH after this program started."""
    path = os.environ.get("PATH", "")
    for hive, key in ((winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"), (winreg.HKEY_CURRENT_USER, "Environment")):
        try:
            with winreg.OpenKey(hive, key) as k:
                path += os.pathsep + os.path.expandvars(str(winreg.QueryValueEx(k, "Path")[0]))
        except OSError:
            pass
    return {**os.environ, "PATH": path}


def code_pi_status():
    path = _pi_env()["PATH"]
    return {"installed": bool(shutil.which("pi", path=path)), "npm": bool(shutil.which("npm", path=path))}


def _pi_slim(r):
    """What the chat needs from one of Pi's records, or None."""
    kind = r.get("type")
    if kind == "message_update":
        e = r.get("assistantMessageEvent") or {}
        return {"type": e["type"], "delta": e.get("delta", "")} if e.get("type") in ("text_delta", "thinking_delta") else None
    if kind == "message_end":
        m = r.get("message") or {}
        return {"type": kind, "error": m.get("errorMessage") or "request failed"} if m.get("stopReason") == "error" else None
    if kind == "tool_execution_end":
        parts = (r.get("result") or {}).get("content") or []
        text = "".join(str(c.get("text") or "") for c in parts if isinstance(c, dict))
        return {"type": kind, "toolCallId": r.get("toolCallId"), "isError": bool(r.get("isError")), "text": text[-4000:]}
    if kind == "response" and r.get("success") and r.get("command") != "set_model":
        return None
    return r if kind in ("tool_execution_start", "extension_ui_request", "agent_settled", "compaction_start", "response") else None


def _pi_add(run, event):
    with pi_ready:
        run["events"].append(event)
        pi_ready.notify_all()


def _pi_read(run):
    p = run["proc"]
    with p:  # closes its pipes at the end
        for line in p.stdout:
            try:
                event = _pi_slim(json.loads(line))
            except (ValueError, AttributeError):
                continue
            if event:
                _pi_add(run, event)
    with run["err"] as f:
        f.seek(0)
        tail = f.read().decode("utf-8", "replace").strip()[-600:]
    _pi_add(run, {"type": "exit", "error": tail or "Pi stopped."})


def _pi_write(run, record):
    with run["lock"]:
        run["proc"].stdin.write(json.dumps(record).encode() + b"\n")
        run["proc"].stdin.flush()


def code_pi_stop():
    global pi_run
    run, pi_run = pi_run, None
    if run is None or run["proc"].poll() is not None:
        return {"ok": True, "stopped": 0}
    _kill_tree(run["proc"])
    try:
        run["proc"].wait(5)  # until then it holds on to the project folder
    except subprocess.TimeoutExpired:
        pass
    return {"ok": True, "stopped": 1}


_MCP_BLOCKED_CMDS = {
    "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe",
    "bash", "bash.exe", "sh", "wscript", "wscript.exe", "cscript", "cscript.exe",
    "mshta", "mshta.exe", "rundll32", "rundll32.exe",
}
_MCP_PRESETS = [
    {
        "id": "docling-mcp",
        "name": "Docling Reader (docling-mcp)",
        "description": "Structured PDF, table & document parser over local stdio MCP (via uvx docling-mcp).",
        "transport": "stdio",
        "command": "uvx",
        "args": ["docling-mcp"],
        "enabled": True,
    },
    {
        "id": "context7",
        "name": "Context7 Docs (@upstash/context7-mcp)",
        "description": "Up-to-date framework & library documentation lookup via Node npx.",
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@upstash/context7-mcp"],
        "enabled": True,
    },
]


def _is_loopback_http_url(url_str):
    try:
        u = urlparse(str(url_str or "").strip())
        if u.scheme != "http" or not u.hostname:
            return False
        host = u.hostname.lower().strip("[]")
        if host == "localhost":
            return True
        ip = ipaddress.ip_address(host)
        return ip.is_loopback
    except Exception:
        return False


def _sanitize_mcp_servers(servers):
    if not isinstance(servers, list):
        raise ValueError("MCP servers list must be a JSON array.")
    if len(servers) > 20:
        raise ValueError("Limit MCP configuration to 20 servers.")
    out = []
    seen = set()
    for raw in servers:
        if not isinstance(raw, dict):
            continue
        sid = re.sub(r"[^a-z0-9_-]+", "-", str(raw.get("id") or raw.get("name") or "").strip().lower()).strip("-")[:40]
        if not sid or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,39}", sid):
            raise ValueError("Each MCP server needs an ID with letters or digits.")
        if sid in seen:
            raise ValueError(f"Duplicate MCP server ID: {sid}")
        seen.add(sid)
        name = " ".join(str(raw.get("name") or sid).split())[:80]
        transport = "http" if str(raw.get("transport") or "stdio").lower() == "http" else "stdio"
        enabled = bool(raw.get("enabled", True))
        if transport == "http":
            url_str = str(raw.get("url") or "").strip()
            if not _is_loopback_http_url(url_str):
                raise ValueError(f"MCP HTTP server '{sid}' must use a local loopback URL (http://127.0.0.1 or http://localhost).")
            out.append({"id": sid, "name": name, "transport": "http", "url": url_str, "enabled": enabled})
        else:
            cmd = str(raw.get("command") or "").strip()
            base = os.path.basename(cmd).lower()
            if not cmd or len(cmd) > 260 or re.search(r'[;&|`$><\r\n\x00"]', cmd) or base in _MCP_BLOCKED_CMDS:
                raise ValueError(f"Invalid or blocked executable command for MCP server '{sid}'.")
            raw_args = raw.get("args") or []
            if isinstance(raw_args, str):
                raw_args = [a for a in raw_args.split() if a]
            if not isinstance(raw_args, list) or len(raw_args) > 24:
                raise ValueError(f"Invalid argument list for MCP server '{sid}'.")
            args = []
            for a in raw_args:
                s = str(a or "")
                if len(s) > 256 or re.search(r"[\r\n\x00]", s):
                    raise ValueError(f"Unsafe argument in MCP server '{sid}'.")
                if s:
                    args.append(s)
            out.append({"id": sid, "name": name, "transport": "stdio", "command": cmd, "args": args, "enabled": enabled})
    return out


def code_mcp_list():
    with config_lock:
        cfg = _load_config()
    raw = cfg.get("mcpServers") or []
    try:
        clean = _sanitize_mcp_servers(raw if isinstance(raw, list) else [])
    except Exception:
        clean = []
    return {"servers": clean, "presets": _MCP_PRESETS}


def code_mcp_save(servers):
    clean = _sanitize_mcp_servers(servers)
    with config_lock:
        cfg = _load_config()
        cfg["mcpServers"] = clean
        _save_config(cfg)
    code_pi_stop()
    return {"ok": True, "servers": clean, "presets": _MCP_PRESETS}


def code_mcp_test(server):
    clean_list = _sanitize_mcp_servers([server])
    if not clean_list:
        raise ValueError("Missing MCP server config.")
    srv = clean_list[0]
    if srv["transport"] == "http":
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for method, params in (("initialize", {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "sl-test", "version": "1.0"}}), ("tools/list", {})):
            req = urllib.request.Request(
                srv["url"],
                data=json.dumps({"jsonrpc": "2.0", "id": 1 if method == "initialize" else 2, "method": method, "params": params}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with opener.open(req, timeout=8) as r:
                res = json.loads(r.read() or "{}")
            if method == "tools/list":
                tools = [{"name": t.get("name", ""), "description": str(t.get("description") or "")[:160]} for t in (res.get("result") or {}).get("tools") or []]
                return {"ok": True, "tools": tools}
        return {"ok": True, "tools": []}
    env = _pi_env()
    exe = shutil.which(srv["command"], path=env["PATH"]) or (srv["command"] if os.path.isfile(srv["command"]) else "")
    if not exe:
        raise ValueError(f"Executable '{srv['command']}' was not found on PATH.")
    p = subprocess.Popen(
        [exe, *srv.get("args", [])],
        cwd=_code_root() or A.base,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=NOWIN,
    )
    try:
        msgs = (
            json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "sl-test", "version": "1.0"}}}) + "\n"
            + json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n"
            + json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}) + "\n"
        ).encode("utf-8")
        out, err = p.communicate(msgs, timeout=10)
        tools = []
        for line in out.decode("utf-8", "replace").splitlines():
            try:
                obj = json.loads(line)
                if obj.get("id") == 2:
                    tools = [{"name": t.get("name", ""), "description": str(t.get("description") or "")[:160]} for t in (obj.get("result") or {}).get("tools") or []]
            except Exception:
                pass
        if not tools and p.returncode not in (0, None):
            err_tail = err.decode("utf-8", "replace").strip().splitlines()
            raise ValueError(f"MCP server exited with code {p.returncode}: {(err_tail[-1] if err_tail else 'unknown error')[:220]}")
        return {"ok": True, "tools": tools}
    finally:
        if p.poll() is None:
            _kill_tree(p)


def code_pi_start(model):
    global pi_run
    root = _code_root()
    if not root:
        raise ValueError("Open a project folder first.")
    env = _pi_env()
    try:
        mcp_cfg = [s for s in code_mcp_list()["servers"] if s.get("enabled", True)]
        if mcp_cfg:
            env["SL_MCP_CONFIG"] = json.dumps(mcp_cfg)
    except Exception:
        pass
    exe = shutil.which("pi", path=env["PATH"])
    if not exe:
        raise ValueError("Pi isn't installed yet.")
    with pi_start_lock:
        code_pi_stop()
        shell = "bash" if shutil.which("git", path=env["PATH"]) else "powershell"  # Pi's normal shell is Git Bash
        err = tempfile.TemporaryFile()
        p = subprocess.Popen(
            [exe, "--mode", "rpc", "--no-session", "--no-extensions", "-e", os.path.join(A.base, "pi-agent.js"), "--tools", f"read,grep,find,ls,edit,write,plan,step_done,{shell}"],
            cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, creationflags=NOWIN)
        run = pi_run = {"id": uuid.uuid4().hex[:12], "proc": p, "err": err, "lock": threading.Lock(), "events": [], "dropped": 0}
        threading.Thread(target=_pi_read, args=(run,), daemon=True).start()
        # Pi may have a cloud model as its default, so nothing is asked before the local one is set.
        _pi_write(run, {"type": "set_model", "provider": "sl-multitasker", "modelId": str(model or "")})
        with pi_ready:
            pi_ready.wait_for(lambda: any(e["type"] in ("response", "exit") for e in run["events"]), 60)
            answer = next((e for e in run["events"] if e["type"] in ("response", "exit")), {"error": "Pi didn't answer."})
        if not answer.get("success"):
            code_pi_stop()
            raise RuntimeError(f"Pi couldn't start: {answer.get('error')}")
        return {"id": run["id"], "next": len(run["events"])}


def _pi_get(run_id):
    run = pi_run
    if run is None or run["id"] != run_id:
        raise ValueError("The agent was restarted. Send your message again.")
    return run


def code_pi_send(run_id, record):
    if not isinstance(record, dict) or record.get("type") not in PI_COMMANDS:
        raise ValueError("Unknown agent command")
    _pi_write(_pi_get(run_id), record)
    return {"ok": True}


def code_pi_events(run_id, after, wait=20):
    """Waits for events past `after`. The page is the only reader, so what it has seen is dropped."""
    run = _pi_get(run_id)
    with pi_ready:
        gone = max(0, min(after - run["dropped"], len(run["events"])))
        del run["events"][:gone]
        run["dropped"] += gone
        pi_ready.wait_for(lambda: run["events"], wait)
        return {"events": list(run["events"]), "next": run["dropped"] + len(run["events"])}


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
                _kill_tree(p)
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
        with jobs_lock:
            busy = any(j["state"] == "downloading" for j in jobs.values())
        misses = 0 if up or busy else misses + 1
    os._exit(0)


speedup.configure(types.SimpleNamespace(**globals()))
documents.configure(types.SimpleNamespace(**globals()))


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", A.port), Handler)
    if A.watchdog:
        threading.Thread(target=watchdog, daemon=True).start()
    server.serve_forever()
