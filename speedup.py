"""Finds the fastest way for each installed text model to write ahead (speculative decoding) and keeps what wins on this PC.

The full model checks every word that is written ahead, so this changes the speed and not the quality.
"""
import json, os, re, struct, subprocess, threading, time
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

TRIAL = "SL speed test"    # a section of its own, so that a test that breaks off leaves the model's real settings alone
WORTH = 1.05               # a smaller gain than this is within the noise of a test
ADDON = re.compile(r"dflash|dspark|eagle3")
PROMPTS = ["Write a Python class for a bank account with deposit, withdraw and a list of transactions. Add docstrings.",
           "Explain in a few paragraphs why the sky is blue and why sunsets are red."]
app = None                 # studio.py
folder = ""                # add-ons; the launcher lists the files next to the models, and an add-on can't chat
state = {"running": False, "model": "", "step": "", "left": 0, "error": ""}
_lock, _stop = threading.Lock(), threading.Event()


class Stopped(Exception):
    pass


def configure(studio):
    global app, folder
    app, folder = studio, os.path.join(studio.MODELS, "speed-ups")


# ---------- what a model file says about itself ----------
def facts(path):
    """The header of a GGUF up to its word list: arch, width, words, word splitter, and the names of the models it was made from."""
    sizes = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}
    out = {"arch": "", "width": 0, "words": 0, "splitter": "", "bases": []}
    with open(path, "rb") as f:
        def take(n):
            data = f.read(n) if n <= 1 << 24 else b""
            if len(data) != n:
                raise ValueError("not a readable GGUF file")
            return data

        def text():
            return take(struct.unpack("<Q", take(8))[0])

        if take(4) != b"GGUF":
            raise ValueError("not a GGUF file")
        for _ in range(struct.unpack("<IQQ", take(20))[2]):
            key, kind = text().decode("utf-8", "replace"), struct.unpack("<I", take(4))[0]
            if kind == 9:
                item, count = struct.unpack("<IQ", take(12))
                if key == "tokenizer.ggml.tokens":
                    out["words"] = count
                    break
                if item == 8:
                    for _ in range(count):
                        text()
                else:
                    take(sizes[item] * count)
                continue
            value = text().decode("utf-8", "replace") if kind == 8 else take(sizes[kind])
            if key == "general.architecture":
                out["arch"] = value
            elif key == "tokenizer.ggml.pre":
                out["splitter"] = value
            elif re.fullmatch(r"general\.base_model\.\d+\.repo_url", key):
                out["bases"].append(value.rstrip("/").split("/")[-1])
            elif key.endswith(".embedding_length") and kind == 4:
                out["width"] = struct.unpack("<I", value)[0]
    return out


# ---------- finding an add-on ----------
def plain(name):
    return re.sub(r"[^a-z0-9]", "", name.lower())


def base_name(name):
    """"Ornith-1.5-9B-Q4_K_M.gguf" and "Ornith-1.5-9B-GGUF" are both "Ornith-1.5-9B"."""
    name = re.sub(r"\.gguf$|-\d{5}-of-\d{5}", "", name, flags=re.I)
    return re.sub(r"[-_.](?:gguf|(?:ud-)?i?q\d\w*|bf16|f16|f32)$", "", re.sub(r"[-_.]gguf$", "", name, flags=re.I), flags=re.I)


def is_addon_for(repo_id, name):
    return re.match(re.escape(plain(name)) + r"(?:dflash|dspark|eagle3)", plain(repo_id.split("/")[-1])) is not None


def _json(url):
    if _stop.is_set():
        raise Stopped
    return app._ext_get_json(url, timeout=15)[0]


def names_of(path, repo):
    """The model's own name first, then the models it was made from: an add-on for the original also fits a finetune, only less well."""
    names = [base_name(os.path.basename(path)), *facts(path)["bases"]]
    ahead, seen = [repo] if re.fullmatch(r"[\w.-]+/[\w.-]+", repo or "") else [], set()
    while ahead and len(seen) < 4:
        rid = ahead.pop(0)
        if rid in seen:
            continue
        seen.add(rid)
        names.append(base_name(rid.split("/")[-1]))
        try:
            info = _json(f"{app.HF}/api/models/{quote(rid, safe='/')}")
        except OSError:
            continue
        ahead += re.findall(r"^base_model:([\w.-]+/[\w.-]+)$", "\n".join(map(str, info.get("tags") or [])), re.M)
    out = {}
    for n in names:
        if len(plain(n)) > 3:
            out.setdefault(plain(n), n)
    return list(out.values())[:5]


def find_addon(path, repo):
    """The best published add-on: {repo, path, size, sha}, or None."""
    room = os.path.getsize(path) * 0.4
    for name in names_of(path, repo):
        found = []
        for kind in ("DFlash", "DSpark", "eagle3"):
            query = [("search", f"{name}-{kind}"), ("filter", "gguf"), ("sort", "downloads"), ("limit", "20"), ("expand[]", "gguf"), ("expand[]", "downloads")]
            found += [r for r in _json(f"{app.HF}/api/models?{urlencode(query)}")
                      if is_addon_for(r["id"], name) and ADDON.search(str((r.get("gguf") or {}).get("architecture")))]
            if found:
                break
        # DFlash2 guesses better than DFlash
        for r in sorted(found, key=lambda r: ("dflash2" not in plain(r["id"]), -(r.get("downloads") or 0)))[:3]:
            tree = _json(f"{app.HF}/api/models/{quote(r['id'], safe='/')}/tree/main?recursive=true")
            files = [f for f in tree if f["path"].lower().endswith(".gguf") and "mmproj" not in f["path"].lower() and 0 < f["size"] <= room]
            if files:
                f = min(files, key=lambda f: (not re.search(r"q4_k_m\.gguf$", f["path"], re.I), not re.search(r"q4|q8", f["path"], re.I), f["size"]))
                return {"repo": r["id"], "path": f["path"], "size": f["size"], "sha": (f.get("lfs") or {}).get("oid") or ""}
    return None


def fetch(addon):
    # two add-ons can have the same file name
    path = os.path.join(folder, re.sub(r"[^\w.-]", "-", addon["repo"].replace("/", "--") + "--" + addon["path"].split("/")[-1]))
    if os.path.isfile(path):
        return path
    if addon["size"] + 2 * 2**30 > app.shutil.disk_usage(app.A.base).free:
        raise ValueError("Not enough free disk space for the add-on")
    os.makedirs(folder, exist_ok=True)
    job, part = {"state": "downloading"}, path + ".part"
    done = threading.Event()

    def watch():
        while not done.wait(0.5):
            if _stop.is_set():
                job["state"] = "cancelled"
            state["step"] = f"Downloading its add-on, {100 * job.get('done', 0) // addon['size']}% of {addon['size'] / 1e9:.1f} GB"
    threading.Thread(target=watch, daemon=True).start()
    try:
        ok = app.download_urllib(job, f"{app.HF}/{addon['repo']}/resolve/main/{quote(addon['path'])}", part, 0, addon["size"])
        if ok and addon["sha"] and not app.verify_sha256(job, part, addon["sha"], 0, addon["size"]) and not _stop.is_set():
            os.remove(part)
            raise ValueError("The add-on failed its integrity check")
    finally:
        done.set()
    if not ok or _stop.is_set():
        raise Stopped
    os.replace(part, path)
    return path


# ---------- the ways to write ahead ----------
def engine_types():
    exe = next((p for p in (os.path.join(app.A.base, n) for n in ("llama-server.exe", "llama-server")) if os.path.isfile(p)), "")
    try:
        text = subprocess.run([exe, "--help"], capture_output=True, text=True, errors="replace", timeout=30, creationflags=app.NOWIN).stdout
    except (OSError, subprocess.TimeoutExpired):
        return set()
    return set(re.findall(r"\b(?:draft|ngram)-[a-z0-9-]+\b", (re.search(r"--spec-type[^\n]*(?:\n\s+[^\n-][^\n]*)*", text) or [""])[0]))


def small_sibling(path, others):
    """The smallest installed model with the same word list, if it is much smaller. It can write ahead for the large one."""
    me, size = facts(path), os.path.getsize(path)
    fits = []
    for other in others:
        try:
            f = facts(other)
            if 0 < f["words"] == me["words"] and f["splitter"] == me["splitter"] and os.path.getsize(other) * 4 <= size:
                fits.append(other)
        except (OSError, ValueError, KeyError):
            continue
    return min(fits, key=os.path.getsize, default="")


def ways(path, types, addon, sibling):
    """[(label, lines for models.ini)], the plain one first."""
    copy = "ngram-mod" if "ngram-mod" in types else "ngram-simple" if "ngram-simple" in types else ""

    def lines(kind, ahead, draft=""):
        kinds = ",".join(x for x in (kind, copy) if x) or "none"
        return [f"spec-type = {kinds}"] + ([f"spec-draft-n-max = {ahead}"] if ahead else []) + ([f"spec-draft-model = {draft}"] if draft else [])
    out = [("", lines("", 0))]
    if "draft-mtp" in types and app.has_mtp(path):
        out += [("MTP", lines("draft-mtp", 2)), ("MTP", lines("draft-mtp", 5))]
    if addon:
        kind = "draft-eagle3" if facts(addon)["arch"] == "eagle3" else "draft-dflash"  # draft-dflash also runs DFlash2 and DSpark
        if kind in types:
            out.append(("Eagle3" if kind == "draft-eagle3" else "DFlash", lines(kind, 5, addon)))
    if sibling and "draft-simple" in types:
        out.append(("a small model", lines("draft-simple", 4, sibling)))
    return out


# ---------- models.ini ----------
def sections():
    """{name: its lines} of models.ini."""
    out, name = {}, None
    with open(app.INI, encoding="utf-8") as f:
        for line in f.read().splitlines():
            if m := re.fullmatch(r"\s*\[(.+)\]\s*", line):
                name = m[1]
                out[name] = []
            elif name and line.strip():
                out[name].append(line)
    return out


def write_section(name, lines):
    """Replace or add one section; None removes it. The rest of the file stays as it is."""
    with app.ini_lock:
        with open(app.INI, encoding="utf-8") as f:
            text = f.read()
        new = "" if lines is None else "\n".join([f"[{name}]", *lines]) + "\n\n"
        found = re.search(rf"(?ms)^\[{re.escape(name)}\][ \t]*$.*?(?=^\[|\Z)", text)
        text = text[:found.start()] + new + text[found.end():] if found else text.rstrip() + "\n\n" + new
        with open(app.INI + ".tmp", "w", encoding="utf-8") as f:
            f.write(text.rstrip() + "\n")
        os.replace(app.INI + ".tmp", app.INI)


def without_spec(lines):
    return [x for x in lines if not re.match(r"\s*spec-", x)]


def model_path(lines):
    return next((m[1].strip() for x in lines if (m := re.match(r"\s*model\s*=\s*(.+)", x))), "")


def tidy():
    """After a file is deleted: a model whose add-on is gone wouldn't load, and an add-on that no model uses only takes space."""
    if not os.path.exists(app.INI):
        return
    used = set()
    for name, lines in sections().items():
        draft = next((m[1].strip() for x in lines if (m := re.match(r"\s*spec-draft-model\s*=\s*(.+)", x))), "")
        if draft and not os.path.isfile(draft):
            write_section(name, without_spec(lines))
            _save(name, None)
        used.add(os.path.basename(draft))
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        if name not in used:
            os.remove(os.path.join(folder, name))


# ---------- the engine ----------
def _engine(path, body=None, timeout=30):
    req = Request(f"http://127.0.0.1:{app.A.ui_port}{path}", data=None if body is None else json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def _status(model):
    return next((m.get("status") or {} for m in _engine("/v1/models")["data"] if m["id"] == model), {})


def loaded():
    return [m["id"] for m in _engine("/v1/models")["data"] if (m.get("status") or {}).get("value") in ("loaded", "loading")]


def _wait(model, done, limit=300):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if done(s := _status(model)):
            return s
        time.sleep(0.4)
    raise TimeoutError("the model took too long to load")


def unload_all():
    for m in loaded():
        _engine("/models/unload", {"model": m})
        _wait(m, lambda s: s.get("value") == "unloaded", 60)


def measure(lines):
    """Tokens per second with these settings, or 0 if the model doesn't load with them."""
    if _stop.is_set():
        raise Stopped
    unload_all()
    write_section(TRIAL, lines)
    _engine("/models?reload=1")
    _engine("/models/load", {"model": TRIAL})
    if _wait(TRIAL, lambda s: s.get("failed") or s.get("value") == "loaded").get("failed"):
        return 0
    count = ms = 0
    for prompt in PROMPTS:
        if _stop.is_set():
            raise Stopped
        t = _engine("/v1/chat/completions", {"model": TRIAL, "messages": [{"role": "user", "content": prompt}], "max_tokens": 128, "temperature": 0, "cache_prompt": False}, 300)["timings"]
        count, ms = count + t["predicted_n"], ms + t["predicted_ms"]
    return 1000 * count / ms if ms else 0


# ---------- the test ----------
def results():
    try:
        with open(os.path.join(app.A.base, "speedups.json"), encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(model, result):
    data, path = results(), os.path.join(app.A.base, "speedups.json")
    data[model] = result
    data = {k: v for k, v in data.items() if v}
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(path + ".tmp", path)


def speed_up(model, types):
    lines = without_spec(sections()[model])
    path, note, addon = model_path(lines), "", ""
    if types & {"draft-dflash", "draft-eagle3"}:
        state["step"] = "Looking for an add-on"
        repo = (app._load_model_meta_cache().get(f"llm:{os.path.basename(path)}") or {}).get("repo", "")
        try:
            if found := find_addon(path, repo):
                addon = fetch(found)
        except (OSError, ValueError, RuntimeError) as e:
            note = f"No add-on this time: {e}"
    else:
        note = "This llama.cpp build is too old for add-ons"
    others = [p for name, x in sections().items() if name not in (model, TRIAL, "*") and (p := model_path(x)) and p != path]
    options = ways(path, types, addon, small_sibling(path, others))
    speeds = []
    for i, (label, spec) in enumerate(options):
        state["step"] = f"Test {i + 1} of {len(options)}: " + (f"with {label}" if label else "without a speed-up")
        speeds.append(measure(lines + spec))
    if not speeds[0]:
        raise RuntimeError("it could not be loaded. It may need more free memory")
    best = max(range(len(options)), key=speeds.__getitem__)
    if speeds[best] < speeds[0] * WORTH:
        best = 0
    write_section(model, lines + options[best][1])
    _save(model, {"way": options[best][0], "before": round(speeds[0], 1), "after": round(speeds[best], 1), "note": note, "tried": len(options) - 1})


def _run(models):
    before = []
    try:
        types, before = engine_types(), loaded()
        for i, model in enumerate(models):
            state.update(model=model, left=len(models) - i - 1)
            try:
                speed_up(model, types)
            except Stopped:
                raise
            except Exception as e:  # one model that fails doesn't end the test of the others
                _save(model, {"error": str(e)[:300]})
    except Stopped:
        pass
    except Exception as e:
        state["error"] = str(e)[:300]
    try:
        unload_all()
        write_section(TRIAL, None)
        tidy()
        _engine("/models?reload=1")
        if before and before[0] != TRIAL:
            _engine("/models/load", {"model": before[0]})
    except Exception as e:
        state["error"] = state["error"] or str(e)[:300]
    state.update(running=False, model="", step="", left=0)


def start(models):
    known = sections() if os.path.exists(app.INI) else {}
    if not isinstance(models, list) or not models or any(not isinstance(m, str) or m in ("*", TRIAL) or m not in known for m in models):
        raise ValueError("Unknown model")
    with _lock:
        if state["running"]:
            raise ValueError("A speed test is already running")
        _stop.clear()
        state.update(running=True, model=models[0], step="Starting", left=len(models) - 1, error="")
    threading.Thread(target=_run, args=(models,), daemon=True).start()
    return status()


def stop():
    _stop.set()
    if state["running"]:
        state["step"] = "Stopping"
    return status()


def status():
    return {**state, "results": results()}
