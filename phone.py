"""The app from a phone: chat, pictures and progress. Nothing here can reach files, code, settings or downloads.

A second small server on 127.0.0.1, only while the person has phone access turned on. Tailscale Serve passes it on, with HTTPS, to
their own devices. Every request must come through Tailscale, and all but the page itself need a phone that was linked with a one-time code.
"""
import hashlib, hmac, json, os, re, secrets, shutil, subprocess, threading, time
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

MARK, SEED = "SLPHONEPROMPT", 1234567                # what the Images tab puts in the workflow it leaves for the phone
CODE_SECONDS, CODE_TRIES = 600, 5
LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"         # without the ones that look alike
COOKIE = "__Host-sl_phone"
PAGES = {"/": ("phone.html", "text/html; charset=utf-8"), "/phone.js": ("phone.js", "text/javascript; charset=utf-8"),
         "/studio-markdown.js": ("studio-markdown.js", "text/javascript; charset=utf-8"),
         "/fonts/gabarito.woff2": ("fonts/gabarito.woff2", "font/woff2")}
app = None                                          # studio.py
_lock = threading.Lock()
_server = None
_code = {"hash": "", "until": 0, "tries": 0}
_job = {}                                           # the picture being made, or the last one
_pictures = []                                      # (key, result) a phone may open. The key tells results from before a restart apart.


def configure(studio):
    global app
    app = studio


def port():
    return app.A.port + 1


def _hash(text):
    return hashlib.sha256(text.encode()).hexdigest()


def _saved():
    p = app._load_config().get("phone")
    p = p if isinstance(p, dict) else {}
    return {"on": bool(p.get("on")), "devices": [d for d in p.get("devices") or [] if isinstance(d, dict) and d.get("hash")]}


def _save(change):
    with app.config_lock:
        cfg, p = app._load_config(), _saved()
        change(p)
        cfg["phone"] = p
        app._save_config(cfg)


# ---------- Tailscale ----------
def _tailscale(*args, timeout=15):
    """Exit code (None if it is still waiting for something) and what it printed. Raises FileNotFoundError without Tailscale."""
    exe = shutil.which("tailscale") or os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "Tailscale", "tailscale.exe")
    try:
        r = subprocess.run([exe, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, creationflags=app.NOWIN)
        return r.returncode, r.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired as e:
        return None, (e.stdout or b"").decode("utf-8", "replace")


def _tailscale_json(*args):
    code, out = _tailscale(*args, "--json")
    try:
        return json.loads(out[out.index("{"):]) if code == 0 else {}
    except ValueError:
        return {}


def _served():
    """What Tailscale passes on at our port: "ours", "other" or ""."""
    s = _tailscale_json("serve", "status")
    if str(port()) not in (s.get("TCP") or {}):
        return ""
    targets = [h.get("Proxy") for host, web in (s.get("Web") or {}).items() if host.endswith(f":{port()}") for h in (web.get("Handlers") or {}).values()]
    return "ours" if targets == [f"http://127.0.0.1:{port()}"] else "other"


def info():
    p = _saved()
    out = {"tailscale": "missing", "on": p["on"] and _server is not None, "url": "", "serving": False,
           "devices": [{k: d.get(k, "") for k in ("id", "name", "added")} for d in p["devices"]]}
    try:
        st = _tailscale_json("status")
        out["tailscale"] = "ready" if st.get("BackendState") == "Running" else "signed-out"
        host = str((st.get("Self") or {}).get("DNSName") or "").rstrip(".")
        if host:
            out["url"] = f"https://{host}:{port()}/"
        out["serving"] = out["tailscale"] == "ready" and _served() == "ours"
    except OSError:
        pass
    return out


def turn_on():
    state = info()
    if state["tailscale"] != "ready":
        return state
    if _served() == "other":
        raise ValueError(f"Tailscale already uses port {port()} for something else on this PC.")
    start()                                         # first, so that Tailscale never passes on another program's port
    code, out = _tailscale("serve", "--bg", "--yes", f"--https={port()}", f"http://127.0.0.1:{port()}")
    if code != 0:
        link = re.search(r"https://login\.tailscale\.com/\S+", out)
        if link:
            return {**state, "approve": link[0]}
        raise ValueError("Tailscale couldn't turn this on" + (f": {out.strip()[-300:]}" if out.strip() else ". Try again."))
    _save(lambda p: p.update(on=True))
    return info()


def turn_off():
    global _server
    _save(lambda p: p.update(on=False))
    with _lock:
        server, _server = _server, None
        _code["until"] = 0
    if server:
        server.shutdown()
        server.server_close()
    try:
        if _served() == "ours":
            _tailscale("serve", f"--https={port()}", "off")
    except OSError:
        pass
    return info()


def start():
    global _server
    with _lock:
        if _server is None:
            _server = ThreadingHTTPServer(("127.0.0.1", port()), Phone)
            threading.Thread(target=_server.serve_forever, daemon=True).start()


def resume():
    """When the helper starts: phone access stays on until the person turns it off."""
    try:
        if _saved()["on"]:
            start()
    except (OSError, RuntimeError) as e:
        print(f"Phone access couldn't start: {e}", flush=True)


# ---------- linked phones ----------
def new_code():
    if _server is None:
        raise ValueError("Turn on phone access first.")
    code = "".join(secrets.choice(LETTERS) for _ in range(8))
    with _lock:
        _code.update(hash=_hash(code), until=time.monotonic() + CODE_SECONDS, tries=0)
    return {"code": code, "seconds": CODE_SECONDS}


def link(code, login, agent):
    """A new key for this phone, or None if the code is wrong, used or too old."""
    given = _hash(re.sub(r"[^A-Z0-9]", "", str(code or "").upper()))
    with _lock:
        _code["tries"] += 1
        if time.monotonic() > _code["until"] or _code["tries"] > CODE_TRIES or not hmac.compare_digest(given, _code["hash"]):
            return None
        _code["until"] = 0
    key = secrets.token_urlsafe(32)
    name = next((n for n in ("iPhone", "iPad", "Android") if n in agent), "Browser")
    _save(lambda p: p["devices"].append({"id": secrets.token_hex(6), "name": name, "login": login, "hash": _hash(key), "added": int(time.time())}))
    return key


def forget(device_id):
    _save(lambda p: p.update(devices=[d for d in p["devices"] if d.get("id") != device_id]))
    return info()


def linked(key, login):
    h = _hash(key)
    return any([hmac.compare_digest(h, d["hash"]) and d.get("login") == login for d in _saved()["devices"]])


# ---------- chat ----------
def _models():
    """(name, is it in memory). A server that only runs one model doesn't report a status."""
    data = app.speedup._engine("/v1/models", timeout=5).get("data") or []
    return [(m["id"], (m.get("status") or {"value": "loaded"}).get("value") == "loaded") for m in data if m["id"] != app.speedup.TRIAL]


def _tight():
    """Too little free graphics memory for a chat model and an image model together. The app's own check uses the same sizes."""
    g = app.stats()["gpu"]
    if not g or not g["total"]:
        return True
    return g["total"] - g["used"] < (3.5 if g["total"] <= 8.5 * 2**30 else 4.5) * 2**30


def _check_free():
    if app.speedup.state["running"]:
        raise ValueError("Your PC is running a speed test. Try again when it's done.")


def open_chat(body):
    """The reply as the engine streams it. Only the words and the model's name are passed on."""
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages or not all(
            isinstance(m, dict) and m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str) for m in messages):
        raise ValueError("Write a message first.")
    _check_free()
    models = dict(_models())
    model = body.get("model")
    if model not in models:
        raise ValueError("That model isn't on your PC any more. Choose another one.")
    if not models[model] and _tight():
        if _job.get("state") == "working":
            raise ValueError("Your PC is making a picture. Your model can answer when it's done.")
        try:
            app._comfy_json("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=10)
        except (OSError, ValueError):
            pass                                    # ComfyUI isn't running
    data = json.dumps({"model": model, "stream": True, "messages": [{"role": m["role"], "content": m["content"]} for m in messages]}).encode()
    try:
        return urlopen(Request(f"http://127.0.0.1:{app.A.ui_port}/v1/chat/completions", data=data, headers={"Content-Type": "application/json"}), timeout=600)
    except HTTPError as e:
        try:
            said = json.loads(e.read())["error"]["message"]
        except (ValueError, KeyError, TypeError):
            said = f"error {e.code}"
        if "context" in said:
            said = "This chat is too long for the model. Start a new one."
        raise ValueError(said) from None


# ---------- pictures ----------
def _template_path():
    return os.path.join(app.A.base, "cache", "phone-picture.json")


def save_template(body):
    """The workflow for a plain picture with the settings from Images. Only the app on this PC can set it."""
    graph = body.get("graph")
    if not isinstance(graph, dict) or MARK not in json.dumps(graph):
        raise ValueError("Not a picture workflow")
    path = _template_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"graph": graph, "model": str(body.get("model") or "")}, f)
    os.replace(path + ".tmp", path)
    return {"ok": True}


def _template():
    try:
        with open(_template_path(), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def fill(graph, prompt):
    seed = secrets.randbelow(2**31)

    def put(v):
        if isinstance(v, dict):
            return {k: put(x) for k, x in v.items()}
        if isinstance(v, list):
            return [put(x) for x in v]
        return v.replace(MARK, prompt) if isinstance(v, str) else seed if v == SEED else v
    return put(graph)


def start_picture(prompt):
    global _job
    prompt = str(prompt or "").strip()[:4000]
    if not prompt:
        raise ValueError("Describe the picture first.")
    _check_free()
    template = _template()
    if not template:
        raise ValueError("Make one picture in Images on your PC first. The phone uses the same settings.")
    with _lock:
        if _job.get("state") == "working":
            raise ValueError("Your PC is still making a picture.")
        _job = job = {"state": "working", "label": "Getting ready", "percent": None, "prompt": prompt, "pictures": [], "stop": False, "key": secrets.token_hex(8)}
    threading.Thread(target=_draw, args=(job, template["graph"]), daemon=True).start()


def _draw(job, graph):
    try:
        pictures = _run(job, fill(graph, job["prompt"]))
        with _lock:
            for im in pictures:
                job["pictures"].append(len(_pictures))
                _pictures.append((job["key"], im))
        job["state"] = "done" if pictures else "stopped"
    except HTTPError:
        job.update(state="error", label="ComfyUI didn't accept these settings. Make one picture in Images on your PC, then try again.")
    except Exception as e:
        job.update(state="error", label=str(e)[:300] or "The picture couldn't be made.")


def _run(job, graph):
    if app._check_comfy_http() is None:
        job["label"] = "Starting ComfyUI"
        app.start_comfyui(wait_secs=1)
        end = time.monotonic() + 360
        while app._check_comfy_http() is None:
            st = app.comfy_status()
            if st.get("exited") or st.get("lastError") or time.monotonic() > end:
                raise RuntimeError(st.get("lastError") or "ComfyUI didn't start.")
            if job["stop"]:
                return []
            time.sleep(1)
    if _tight():
        job["label"] = "Making room in graphics memory"
        try:
            app.speedup.unload_all()
        except (OSError, ValueError, TimeoutError):
            pass                                    # an engine with one fixed model can't unload it
    if job["stop"]:
        return []
    pid = app.comfy_generate({"prompt": graph})["promptId"]
    misses, end = 0, time.monotonic() + 45 * 60
    while time.monotonic() < end:
        if job["stop"]:
            app._comfy_json("POST", "/queue", {"delete": [pid]}, timeout=5)
            app._comfy_json("POST", "/interrupt", {"prompt_id": pid}, timeout=5)
            return []
        try:
            p = app.comfy_progress(pid)
            misses = 0
        except (OSError, ValueError):               # one lost answer is no reason to give up on a picture
            misses += 1
            if misses >= 8:
                raise
            time.sleep(1)
            continue
        if p["error"]:
            raise RuntimeError(p["error"])
        if p["done"]:
            if not p["images"]:
                raise RuntimeError("ComfyUI finished without a picture.")
            return p["images"]
        job["label"], job["percent"] = p["nodeLabel"], round(100 * p["step"] / p["maxSteps"]) if p["maxSteps"] else None
        time.sleep(0.5)
    raise RuntimeError("The picture took too long.")


def _picture(number, key):
    with _lock:
        if not 0 <= number < len(_pictures) or _pictures[number][0] != key:
            raise ValueError("That picture is gone.")
        return _pictures[number][1]


def open_picture(number, key):
    im = _picture(number, key)
    try:
        return urlopen(Request(app._comfy_base_url() + "/view?" + urlencode({k: im[k] for k in ("filename", "subfolder", "type")})), timeout=25)
    except OSError:
        raise ValueError("That picture is gone.") from None


def keep_picture(number, key):
    im = _picture(number, key)
    if im["type"] == "temp":
        im.update(app.comfy_save_output(im)["item"])


# ---------- what the phone shows ----------
def status():
    try:
        models = _models()
    except (OSError, ValueError, KeyError):
        models = None
    work = []
    with app.comfy_lock:
        for j in app.comfy_state["jobs"].values():
            if not j["done"] and j["startedAt"]:
                work.append({"name": "ComfyUI", "detail": j["nodeLabel"], "percent": round(100 * j["step"] / j["maxSteps"]) if j["maxSteps"] else None})
    with app.jobs_lock:
        for j in app.jobs.values():
            if j.get("state") == "downloading":
                work.append({"name": "Download", "detail": str((j.get("names") or [j.get("repo") or ""])[0]), "percent": min(100, round(100 * j["done"] / j["size"])) if j.get("size") else None})
    if app.speedup.state["running"]:
        work.append({"name": "Speed test", "detail": app.speedup.state["model"], "percent": None})
    return {"models": [{"id": i, "loaded": up} for i, up in models or []], "engine": models is not None, "work": work,
            "picture": {k: v for k, v in _job.items() if k != "stop"}, "canDraw": os.path.isfile(_template_path())}


class Phone(BaseHTTPRequestHandler):
    timeout = 60

    def log_message(self, *a):
        pass

    def send(self, code, body=b"", ctype="application/json", extra=()):
        body = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff"),
                     ("Referrer-Policy", "no-referrer"),
                     ("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"), *extra):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def login(self):
        # Tailscale Serve sets this and removes any copy a visitor sends. It is missing for visitors from the public internet (Funnel).
        return self.headers.get("Tailscale-User-Login") or ""

    def is_linked(self):
        try:
            key = SimpleCookie(self.headers.get("Cookie") or "").get(COOKIE)
        except CookieError:
            return False
        return bool(key) and linked(key.value, self.login())

    def do_GET(self):
        route = urlparse(self.path).path
        if not self.login():
            return self.send(403, {"error": "Open this through Tailscale."})
        if route in PAGES:
            name, ctype = PAGES[route]
            with open(os.path.join(app.A.base, "webui", name), "rb") as f:
                return self.send(200, f.read(), ctype)
        if not self.is_linked():
            return self.send(401, {"error": "This phone isn't linked."})
        try:
            if route == "/status":
                return self.send(200, status())
            m = re.fullmatch(r"/picture/(\d{1,9})", route)
            if m:
                with open_picture(int(m[1]), urlparse(self.path).query) as r:
                    return self.send(200, r.read(), "image/png" if r.headers.get_content_type() == "application/octet-stream" else r.headers.get_content_type())
        except ValueError as e:
            return self.send(404, {"error": str(e)})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        self.close_connection = True
        # Another site open on the phone can't send this type without asking first, and is never told yes.
        origin = urlparse(self.headers.get("Origin") or "")
        if not self.login() or self.headers.get_content_type() != "application/json" or origin.scheme != "https" \
                or origin.netloc not in (self.headers.get("Host"), self.headers.get("X-Forwarded-Host")):
            return self.send(403, {"error": "Open this through Tailscale."})
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if not 0 <= size <= 2 << 20:
                return self.send(413, {"error": "This chat is too long. Start a new one."})
            body = json.loads(self.rfile.read(size) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("bad request")
            if self.path == "/link":
                key = link(body.get("code"), self.login(), self.headers.get("User-Agent") or "")
                if not key:
                    return self.send(403, {"error": "That code is wrong or too old. Get a new one on your PC."})
                return self.send(200, {"ok": True}, extra=[("Set-Cookie", f"{COOKIE}={key}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict")])
            if not self.is_linked():
                return self.send(401, {"error": "This phone isn't linked."})
            if self.path == "/chat":
                return self.stream(open_chat(body))
            if self.path == "/picture":
                start_picture(body.get("prompt"))
            elif self.path == "/picture/stop":
                _job["stop"] = True
            elif self.path == "/picture/keep":
                keep_picture(int(body.get("number", -1)), body.get("key"))
            else:
                return self.send(404, {"error": "not found"})
            return self.send(200, {"ok": True})
        except (ValueError, TypeError) as e:
            return self.send(400, {"error": str(e)})
        except (URLError, OSError):
            return self.send(502, {"error": "The model on your PC isn't answering. Check that the app is running."})

    def stream(self, reply):
        with reply:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                for line in reply:
                    self.wfile.write(line)
                    self.wfile.flush()
            except OSError:
                pass                                # the phone has gone; closing the reply stops the model too
