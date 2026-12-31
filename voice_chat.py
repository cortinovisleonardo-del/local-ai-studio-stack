"""Voice conversations for the Chat tab. Listening (Silero VAD, Parakeet) and speaking (Supertonic) run on the processor
with sherpa-onnx, so the graphics memory stays free for the chat model."""
import array, base64, hashlib, importlib, io, os, shutil, subprocess, sys, tarfile, threading, urllib.request, wave

PACKAGES = ["sherpa-onnx==2.0.4", "sherpa-onnx-core==2.0.4"]
RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
EAR, MOUTH = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", "sherpa-onnx-supertonic-3-tts-int8-2026-05-11"
FILES = [  # address, bytes, sha256
    ("asr-models/silero_vad.onnx", 643854, "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"),
    (f"tts-models/{MOUTH}.tar.bz2", 128774318, "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427"),
    (f"asr-models/{EAR}.tar.bz2", 488140948, "45894326b0394a80b928be7f80dad937e94275acd0ebbd8de356c95f4d539f9d"),
]
RATE = 16000       # of the microphone sound
PAUSE = 0.5        # seconds of silence that end a turn
KEEP = RATE // 2   # sound kept from before speech was noticed, so that the first word isn't cut
STEP = RATE * 2 // 5  # new sound between two looks at an unfinished sentence
VOICES = 10
folder = ""
_install = {"busy": False, "percent": 0, "error": ""}
_lock, _ears, _mouth_lock = threading.Lock(), threading.Lock(), threading.Lock()
_models = None


def configure(base):
    global folder
    # sherpa-onnx fits one Python version, so another Python gets its own copy. The number at the end goes up with PACKAGES or FILES.
    folder = os.path.join(base, "voice", f"py{sys.version_info[0]}{sys.version_info[1]}-1")


def status():
    return {"ready": os.path.isdir(folder), **_install}


def install():
    with _lock:
        if not os.path.isdir(folder) and not _install["busy"]:
            if sys.version_info < (3, 10):
                raise ValueError("Voice needs Python 3.10 or newer. Install it from python.org, then restart the app.")
            _install.update(busy=True, percent=0, error="")
            threading.Thread(target=_run_install, daemon=True).start()
    return status()


def _run_install():
    tmp = folder + ".part"
    try:
        shutil.rmtree(tmp, ignore_errors=True)
        os.makedirs(tmp)
        if shutil.disk_usage(tmp).free < 3 << 30:
            raise ValueError("Voice needs 3 GB of free disk space while it installs.")
        p = subprocess.run([sys.executable, "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary", ":all:", "--target", tmp, *PACKAGES],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", timeout=600,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if p.returncode:
            raise ValueError(((p.stdout or "").strip().splitlines() or ["pip failed"])[-1][:300])
        got, total = 0, sum(size for _, size, _ in FILES)
        for address, _, sha in FILES:
            path, seen = os.path.join(tmp, address.rsplit("/", 1)[1]), hashlib.sha256()
            with urllib.request.urlopen(RELEASES + address, timeout=60) as r, open(path, "wb") as f:
                while part := r.read(1 << 20):
                    f.write(part)
                    seen.update(part)
                    got += len(part)
                    _install["percent"] = got * 95 // total  # the rest is unpacking
            if seen.hexdigest() != sha:
                raise ValueError("a file arrived damaged. Try again.")
            if path.endswith(".bz2"):
                with tarfile.open(path) as t:
                    t.extractall(tmp)
                os.remove(path)
        os.replace(tmp, folder)
    except Exception as e:
        shutil.rmtree(tmp, ignore_errors=True)
        _install["error"] = f"Voice couldn't be installed: {e}"
    finally:
        _install["busy"] = False


def _load():
    global _models
    with _lock:
        if _models:
            return _models
        if not os.path.isdir(folder):
            raise ValueError("Voice isn't installed yet. Click Voice under the message box.")
        if folder not in sys.path:
            sys.path.append(folder)
            importlib.invalidate_caches()
        so = importlib.import_module("sherpa_onnx")
        ear, mouth = (lambda name: os.path.join(folder, EAR, name)), (lambda name: os.path.join(folder, MOUTH, name))
        threads = max(1, min(4, (os.cpu_count() or 2) // 2))
        asr = so.OfflineRecognizer.from_transducer(encoder=ear("encoder.int8.onnx"), decoder=ear("decoder.int8.onnx"), joiner=ear("joiner.int8.onnx"),
                                                   tokens=ear("tokens.txt"), num_threads=threads, model_type="nemo_transducer")
        tts = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(num_threads=threads, supertonic=so.OfflineTtsSupertonicModelConfig(
            duration_predictor=mouth("duration_predictor.int8.onnx"), text_encoder=mouth("text_encoder.int8.onnx"),
            vector_estimator=mouth("vector_estimator.int8.onnx"), vocoder=mouth("vocoder.int8.onnx"), tts_json=mouth("tts.json"),
            unicode_indexer=mouth("unicode_indexer.bin"), voice_style=mouth("voice.bin")))))
        vad = so.VadModelConfig()
        vad.sample_rate = RATE
        vad.silero_vad.model = os.path.join(folder, "silero_vad.onnx")
        vad.silero_vad.min_silence_duration = PAUSE
        vad.silero_vad.min_speech_duration = 0.2
        vad.silero_vad.max_speech_duration = 30
        _models = {"so": so, "asr": asr, "tts": tts, "vad": so.VoiceActivityDetector(vad, buffer_size_in_seconds=60), "sound": [], "looked": 0, "partial": ""}
        return _models


def _clear(m):
    m.update(sound=[], looked=0, partial="")


def start():
    m = _load()
    with _ears:
        m["vad"].reset()
        _clear(m)
    return {"ok": True}


def stop():
    """Gives the memory back, about 1 GB."""
    global _models
    with _lock:
        _models = None
    return {"ok": True}


def _words(m):
    s = m["asr"].create_stream()
    s.accept_waveform(RATE, m["sound"])
    m["asr"].decode_stream(s)
    return s.result.text.strip()


def hear(audio):
    """Takes the next piece of 16 kHz, 16-bit sound. `partial` is what was said so far, `final` is a finished turn."""
    try:
        raw = array.array("h", base64.b64decode(audio or "", validate=True))
    except (TypeError, ValueError):
        raise ValueError("That isn't 16-bit sound.") from None
    m = _load()
    with _ears:
        vad, final = m["vad"], ""
        for i in range(0, len(raw), 512):  # the detector looks at 512 samples at a time
            part = [x / 32768 for x in raw[i:i + 512]]
            vad.accept_waveform(part)
            m["sound"] += part
            if not vad.empty():
                while not vad.empty():
                    vad.pop()
                final = " ".join(filter(None, [final, _words(m)]))
                _clear(m)
            elif not vad.is_speech_detected():
                m["sound"] = m["sound"][-KEEP:]
        speaking = vad.is_speech_detected()
        if speaking and len(m["sound"]) - m["looked"] >= STEP:
            m["looked"], m["partial"] = len(m["sound"]), _words(m)
        return {"speaking": speaking, "partial": m["partial"], "final": final}


def say(text, voice):
    """One sentence as a WAV file."""
    text = " ".join(str(text or "").split())[:1000]
    if not text:
        raise ValueError("There is nothing to say.")
    m = _load()
    g = m["so"].GenerationConfig()
    g.sid = int(voice or 0) % VOICES
    g.num_steps = 5
    g.extra["lang"] = "na"  # finds the language in the text itself
    with _mouth_lock:
        a = m["tts"].generate(text, g)
    sound = array.array("h", (max(-32768, min(32767, int(x * 32767))) for x in a.samples))
    if not sound:
        raise ValueError("That sentence couldn't be spoken.")
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(a.sample_rate)
        w.writeframes(sound.tobytes())
    return out.getvalue()
