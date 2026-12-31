"""Night shift: a list of pictures, 3D models and speed tests that run one at a time, also while the window is closed.

ComfyUI and the text models would otherwise share the graphics card, so each job first clears what it doesn't need.
Standard library only; used by studio.py.
"""
import ctypes, json, os, random, threading, time, uuid
from urllib.parse import urlencode

PICTURE = "@picture"       # in a job's second graph: the picture that the first one made
SEEDS = ("seed", "noise_seed")
MAX_JOBS, MAX_COUNT = 200, 100
STEP_LIMIT = 3 * 3600      # one stuck job must not cost the whole night
app = None                 # studio.py
state = {"running": False, "stopping": False, "started": 0, "ended": 0, "step": "", "percent": 0, "jobs": []}
_lock, _stop = threading.RLock(), threading.Event()
_loaded = None             # the model files that ComfyUI was last given


class Stopped(Exception):
    pass


def _path():
    return os.path.join(app.A.base, "night-shift.json")


def configure(studio):
    global app
    app = studio
    try:
        with open(_path(), encoding="utf-8") as f:
            saved = json.load(f)
        for job in saved["jobs"]:
            if job["state"] == "running":    # the PC or the app went off in the middle
                job["state"] = "waiting"
        state.update(running=False, started=saved["started"], ended=saved["ended"], jobs=saved["jobs"])
    except (OSError, ValueError, KeyError, TypeError):
        pass


def _save():
    with _lock:
        with open(_path() + ".tmp", "w", encoding="utf-8") as f:
            json.dump({k: state[k] for k in ("started", "ended", "jobs")}, f)
        os.replace(_path() + ".tmp", _path())


def _now():
    return int(time.time() * 1000)


# ---------- the list ----------
def _plugged():
    """False on battery, where Windows can go to sleep whatever an app asks for."""
    power = (ctypes.c_ubyte * 12)()
    return not app.k32.GetSystemPowerStatus(power) or power[0] != 0


def status():
    with _lock:
        jobs = [{k: v for k, v in job.items() if k not in ("steps", "meta")} for job in state["jobs"]]
        return {**state, "jobs": jobs, "plugged": _plugged()}


def _job(body):
    return next(j for j in state["jobs"] if j["id"] == body.get("id"))


def _count(value):
    return max(1, min(MAX_COUNT, int(value or 1)))


def _add(body):
    kind, steps, meta = body.get("kind"), body.get("steps") or [], body.get("meta") or {}
    job = {"id": uuid.uuid4().hex[:12], "kind": kind, "title": str(body.get("title") or "").strip()[:160], "state": "waiting",
           "count": 1, "made": 0, "error": "", "results": []}
    if kind == "speed":
        job["title"] = body.get("model")
        if job["title"] not in app.speedup.sections() or job["title"] in ("*", app.speedup.TRIAL):
            raise ValueError("Unknown model")
        if any(j["kind"] == "speed" and j["title"] == job["title"] and j["state"] == "waiting" for j in state["jobs"]):
            raise ValueError("This speed test is already on the list.")
    elif kind in ("picture", "3d"):
        if not isinstance(steps, list) or not 1 <= len(steps) <= 3 or not all(isinstance(s, dict) and s for s in steps) or not isinstance(meta, dict):
            raise ValueError("Missing ComfyUI workflow graph")
        job.update(steps=steps, meta=meta, count=_count(body.get("count")))
    else:
        raise ValueError("Unknown kind of job")
    if len(state["jobs"]) >= MAX_JOBS:
        raise ValueError(f"The list is full ({MAX_JOBS} jobs). Clear the finished ones first.")
    state["jobs"].append(job)


def _drop(jobs):
    """Takes jobs off the list, with their unsaved pictures."""
    if any(j["state"] == "running" for j in jobs):
        raise ValueError("This job is running. Press Stop first.")
    state["jobs"] = [j for j in state["jobs"] if j not in jobs]
    for r in (r for j in jobs for r in j["results"]):
        if r.get("filename"):
            try:
                os.remove(os.path.join(app.SLM_STITCH_DIR, r["filename"]))
            except OSError:
                pass


def act(what, body):
    if what == "start":
        return start()
    if what == "stop":
        _stop.set()
        state["stopping"] = state["running"]
        return status()
    with _lock:
        try:
            if what == "add":
                _add(body)
            elif what == "count":
                job = _job(body)
                job["count"] = max(job["made"] + 1, _count(body.get("count"))) if job["state"] == "waiting" else job["count"]
            elif what == "retry":
                job = _job(body)
                if job["state"] == "failed":
                    job.update(state="waiting", error="")
            elif what == "remove":
                _drop([_job(body)])
            elif what == "clear":
                _drop([j for j in state["jobs"] if j["state"] in ("done", "failed")])
            elif what == "saved":        # one picture went to ComfyUI's output folder
                for r in (r for j in state["jobs"] for r in j["results"]):
                    if r.get("filename") and r["filename"] == body.get("filename"):
                        r["saved"] = {k: str(body["item"][k]) for k in ("filename", "subfolder", "type")}
            else:
                raise ValueError("Unknown action")
        except StopIteration:
            raise ValueError("This job is no longer on the list.") from None
        _save()
        return status()


# ---------- the shift ----------
def start():
    with _lock:
        if state["running"]:
            return status()
        if not any(j["state"] == "waiting" for j in state["jobs"]):
            raise ValueError("There is nothing on the list yet.")
        _stop.clear()
        state.update(running=True, stopping=False, started=_now(), ended=0, step="Starting", percent=0)
    threading.Thread(target=_run, daemon=True).start()
    return status()


def _run():
    global _loaded
    _loaded = None
    keep_awake = lambda on: app.k32.SetThreadExecutionState(ctypes.c_uint(0x80000000 | on))   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
    try:
        keep_awake(1)
        while not _stop.is_set():
            with _lock:
                job = next((j for j in state["jobs"] if j["state"] == "waiting"), None)
                if job is None:
                    break
                job.update(state="running", started=_now())
                state.update(step="Getting ready", percent=0)
                _save()
            try:
                _speed(job) if job["kind"] == "speed" else _draw(job)
                job["state"] = "done"
            except Stopped:
                job["state"] = "waiting"
            except Exception as e:      # one job that fails doesn't end the others
                job.update(state="failed", error=str(e)[:400] or type(e).__name__)
            job["ended"] = _now()
        _free()
    finally:
        keep_awake(0)
        with _lock:
            state.update(running=False, stopping=False, ended=_now(), step="", percent=0)
            _save()


def _pause(seconds):
    if _stop.wait(seconds):
        raise Stopped


def _comfy_up():
    return app._check_comfy_http() is not None


def _free():
    global _loaded
    _loaded = None
    if _comfy_up():
        app._comfy_json("POST", "/free", {"unload_models": True, "free_memory": True}, timeout=10)


def _queue():
    """The ids of the prompts that ComfyUI is running, and of all it has."""
    q = app._comfy_json("GET", "/queue", timeout=10)
    running, waiting = ([str(i[1]) for i in q.get(k) or []] for k in ("queue_running", "queue_pending"))
    return running, running + waiting


def _wait_for_others():
    """What someone started by hand goes first."""
    while _comfy_up() and _queue()[1]:
        state["step"] = "Waiting for ComfyUI to finish another job"
        _pause(2)
    while app.speedup.state["running"]:
        state["step"] = "Waiting for a speed test to finish"
        _pause(2)


def _speed(job):
    _wait_for_others()
    _free()
    _pause(3)        # ComfyUI empties its memory a moment after it answers
    speedup = app.speedup
    speedup.start([job["title"]])
    while speedup.state["running"]:
        state["step"] = speedup.state["step"]
        if _stop.wait(1):
            speedup.stop()
            while speedup.state["running"]:
                time.sleep(0.5)
            raise Stopped
    result = speedup.results().get(job["title"]) or {}
    error = speedup.state["error"] or result.get("error") or (speedup._stop.is_set() and "The speed test was stopped")
    if error:
        raise RuntimeError(error)
    job.update(made=1, results=[{"speed": result}])


def _comfy_ready():
    if _comfy_up():
        return
    state["step"] = "Starting ComfyUI"
    app.start_comfyui()
    end = time.monotonic() + 360
    while not _comfy_up():
        proc = app.comfy_state.get("proc")
        if proc is None or proc.poll() is not None or time.monotonic() > end:
            raise RuntimeError("ComfyUI didn't start. Its startup log in Images says why.")
        _pause(1)


def _clear_card(graph):
    """Only the models that this graph uses may stay in memory."""
    global _loaded
    try:
        app.speedup.unload_all()
    except (OSError, KeyError, ValueError):
        pass                # no text model server, or one that can't unload
    models = {v for n in graph.values() for v in n["inputs"].values() if isinstance(v, str) and v.lower().endswith((".safetensors", ".gguf", ".ckpt", ".pt", ".pth"))}
    if models != _loaded:
        _free()
    _loaded = models


def fill(graph, seed, picture):
    """The graph with the picture from the step before. A `seed` replaces the ones in the graph."""
    def value(k, v):
        if v == PICTURE:
            return picture
        return seed if seed is not None and k in SEEDS and isinstance(v, int) else v
    return {nid: {**n, "inputs": {k: value(k, v) for k, v in n["inputs"].items()}} for nid, n in graph.items()}


def _follow(pid):
    end, lost = time.monotonic() + STEP_LIMIT, 0
    while True:
        try:
            if _stop.wait(1):
                raise Stopped
            if time.monotonic() > end:
                raise RuntimeError(f"It took more than {STEP_LIMIT // 3600} hours, so it was stopped.")
        except (Stopped, RuntimeError):
            running, known = _queue() if _comfy_up() else ([], [])
            if pid in known:
                app._comfy_json("POST", "/queue", {"delete": [pid]}, timeout=5)
            if pid in running:
                app._comfy_json("POST", "/interrupt", {}, timeout=5)
            raise
        try:
            p = app.comfy_progress(pid)
            if p["error"]:
                raise RuntimeError(p["error"])
            if p["done"]:
                return p["images"]
            lost = 0 if pid in _queue()[1] else lost + 1     # it can be in neither list for a moment at the end
        except OSError:
            lost += 1
        else:
            part = p["step"] / p["maxSteps"] if p["maxSteps"] else 0
            state["step"] = p["nodeLabel"]
            state["percent"] = min(99, round(100 * (p["completedNodes"] + part) / p["totalNodes"])) if p["totalNodes"] else 0
        if lost > 15:
            raise RuntimeError("ComfyUI stopped in the middle of this job.")


def _keep(image):
    """Copies a picture next to the stitched clips, because ComfyUI deletes its own when it restarts."""
    name = f"night_{uuid.uuid4().hex[:12]}{os.path.splitext(image['filename'])[1].lower()}"
    os.makedirs(app.SLM_STITCH_DIR, exist_ok=True)
    query = urlencode({k: image[k] for k in ("filename", "subfolder", "type")})
    with app._LOCAL_OPENER.open(app._comfy_base_url() + "/view?" + query, timeout=60) as r, open(os.path.join(app.SLM_STITCH_DIR, name), "wb") as f:
        app.shutil.copyfileobj(r, f)
    return {"filename": name, "subfolder": "", "type": "slm", "mediaType": image["mediaType"]}


def _draw(job):
    while job["made"] < job["count"]:
        _comfy_ready()
        seed = random.randrange(2 ** 31) if job["made"] else None      # the first one keeps the seed it was added with
        images, found = [], []
        for i, graph in enumerate(job["steps"]):
            _wait_for_others()
            if i and not images:
                raise RuntimeError("ComfyUI finished without a picture.")
            _clear_card(graph)
            _pause(0)
            before = images and f"{images[0]['subfolder']}/{images[0]['filename']} [{images[0]['type']}]".lstrip("/")
            pid = app.comfy_generate({"prompt": fill(graph, seed, before)})["promptId"]
            images = _follow(pid)
            if job["kind"] == "3d" and i == len(job["steps"]) - 1:
                state["step"] = "Adding it to your library"
                found.append({"model": app.model3d_collect({"promptId": pid, "name": job["title"]})["name"]})
            elif job["kind"] == "3d" or i == len(job["steps"]) - 1:
                if not images:
                    raise RuntimeError("ComfyUI finished without a picture.")
                found += [{**job["meta"], **({} if seed is None else {"seed": seed}), **_keep(im), "at": _now()} for im in images]
        with _lock:
            job["results"] += found
            job["made"] += 1
            _save()
