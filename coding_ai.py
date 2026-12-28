"""Links the Coding chat to cloud AI providers. Standard library only; used by studio.py.

API keys and sign-in tokens stay in this helper: they are encrypted for the Windows user account before they are
written to studio-config.json, and the page only ever learns whether a provider is linked.
"""
import base64, ctypes, hashlib, hmac, ipaddress, json, os, queue, re, secrets, socket, threading, time, uuid, webbrowser
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

UA = "SL-Multitasker/1.0"
ANTHROPIC_VERSION = "2026-10-21"
CLAUDE_MAX_TOKENS = 64000
READ_TIMEOUT = 600        # reasoning models can stay silent for minutes
MODELS_TTL = 600
SIGNIN_TTL = 600

# api: "responses" (OpenAI Responses), "anthropic" (Claude Messages) or "chat" (OpenAI-compatible chat completions).
# Model names are never listed here: they come from the provider's own model list, so new models appear by themselves.
PROVIDERS = {
    "chatgpt": {"label": "ChatGPT plan", "api": "responses", "base": "https://api.openai.com/v1", "signIn": True, "key": False,
                "keyUrl": "", "hint": "Uses your ChatGPT plan's own limits, with no API bill."},
    "openai": {"label": "OpenAI", "api": "responses", "base": "https://api.openai.com/v1", "key": True,
               "keyUrl": "https://platform.openai.com/api-keys", "hint": "GPT models, billed per use to your OpenAI API account."},
    "anthropic": {"label": "Anthropic", "api": "anthropic", "base": "https://api.anthropic.com/v1", "key": True,
                  "keyUrl": "https://platform.claude.com/settings/keys", "hint": "Claude models, billed per use to your Claude Console account."},
    "gemini": {"label": "Google Gemini", "api": "chat", "base": "https://generativelanguage.googleapis.com/v1beta/openai", "key": True,
               "keyUrl": "https://aistudio.google.com/apikey", "hint": "Gemini models, with a key from Google AI Studio."},
    "xai": {"label": "xAI Grok", "api": "responses", "base": "https://api.grok.com/v1", "key": True,
            "keyUrl": "https://console.x.ai", "hint": "Grok models, billed per use to your xAI account."},
    "mistral": {"label": "Mistral", "api": "chat", "base": "https://api.mistral.ai/v1", "key": True,
                "keyUrl": "https://console.mistral.ai/api-keys", "hint": "Mistral, Codestral and Devstral models."},
    "deepseek": {"label": "DeepSeek", "api": "chat", "base": "https://api.deepseek.com", "key": True,
                 "keyUrl": "https://platform.deepseek.com/api_keys", "hint": "DeepSeek models."},
    "groq": {"label": "Groq", "api": "chat", "base": "https://api.groq.com/openai/v1", "key": True,
             "keyUrl": "https://console.groq.com/keys", "hint": "Open models served at high speed."},
    "openrouter": {"label": "OpenRouter", "api": "chat", "base": "https://openrouter.ai/api/v1", "signIn": True, "key": True,
                   "keyUrl": "https://openrouter.ai/settings/keys", "hint": "One sign-in for models from most AI companies, paid with OpenRouter credit."},
    "custom": {"label": "Other (OpenAI-compatible)", "api": "chat", "base": "", "key": True, "keyOptional": True, "needsUrl": True,
               "keyUrl": "", "hint": "Any other service or server with an OpenAI-compatible address."},
}
_NOT_CHAT = re.compile(r"embed|moderation|whisper|transcri|tts|audio|speech|realtime|live|image|imagen|veo|video|dall-e|sora|"
                       r"guard|aqa|ocr|instruct|robotics|computer-use|lyria", re.I)
_OPENAI_CHAT = re.compile(r"^(ft:)?(gpt-|o\d|chatgpt|codex)", re.I)


class AIError(Exception):
    """A failure whose message is safe to show to the user."""


# ---------- storage ----------
_load = _save = _lock = None
_port = 8081
_models_cache = {}  # provider -> (time, models)


def configure(load, save, lock, port):
    global _load, _save, _lock, _port
    _load, _save, _lock, _port = load, save, lock, port


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_char))]


def _dpapi(name, raw):
    """Windows data protection: only the same Windows user on the same PC can undo it."""
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    buf = ctypes.create_string_buffer(raw, len(raw))
    src, out = _Blob(len(raw), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), _Blob()
    # 1 = CRYPTPROTECT_UI_FORBIDDEN
    if not getattr(crypt, name)(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError(ctypes.get_last_error(), "Windows data protection failed")
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        kernel.LocalFree(ctypes.cast(out.data, ctypes.c_void_p))


def _protect(text):
    return base64.b64encode(_dpapi("CryptProtectData", text.encode("utf-8"))).decode("ascii")


def _unprotect(text):
    return _dpapi("CryptUnprotectData", base64.b64decode(text)).decode("utf-8")


def _account(pid, cfg=None):
    acc = ((cfg if cfg is not None else _load()).get("aiAccounts") or {}).get(pid)
    return dict(acc) if isinstance(acc, dict) else {}


def _update(pid, change):
    """Read-modify-write one provider's record. change(record) returns the new record, or None to remove it."""
    with _lock:
        cfg = _load()
        accounts = cfg.get("aiAccounts") if isinstance(cfg.get("aiAccounts"), dict) else {}
        rec = change(dict(accounts.get(pid) or {}))
        if rec:
            accounts[pid] = rec
        else:
            accounts.pop(pid, None)
        cfg["aiAccounts"] = accounts
        _save(cfg)
    _models_cache.pop(pid, None)


def _secret(pid, acc=None):
    acc = acc if acc is not None else _account(pid)
    if not acc.get("secret"):
        return ""
    try:
        return _unprotect(acc["secret"])
    except Exception:
        raise AIError(f"The saved {PROVIDERS[pid]['label']} link can't be read by this Windows account. Link it again.")


def _spec(pid):
    spec = PROVIDERS.get(str(pid or ""))
    if not spec:
        raise ValueError("Unknown AI provider")
    return spec


def _is_linked(pid, acc):
    if pid == "custom":
        return bool(acc.get("baseUrl"))
    return bool(acc.get("secret"))


# ---------- http ----------
class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None  # urllib would send the key along to the new address


_opener = build_opener(_NoRedirect)
_local_opener = build_opener(_NoRedirect, ProxyHandler({}))


def _is_loopback(host):
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return host == "localhost"


def _clean_base_url(raw):
    url = re.sub(r"/(chat/completions|models)$", "", str(raw or "").strip().rstrip("/"))
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.query or u.fragment or len(url) > 300:
        raise ValueError("Enter the service's base address, such as https://api.example.com/v1")
    if u.scheme == "http" and not _is_loopback(u.hostname):
        raise ValueError("Use an https:// address. Plain http:// is only allowed for a server on this PC.")
    return url


def _open(url, headers=None, data=None, timeout=20):
    hdrs = {"User-Agent": UA, "Accept": "application/json", **(headers or {})}
    if data is not None and not isinstance(data, bytes):
        data = json.dumps(data).encode("utf-8")
        hdrs["Content-Type"] = "application/json"
    opener = _local_opener if _is_loopback(urlsplit(url).hostname or "") else _opener
    return opener.open(Request(url, data=data, headers=hdrs, method="POST" if data is not None else "GET"), timeout=timeout)


def _get_json(url, headers):
    with _open(url, headers) as r:
        return json.loads(r.read(16 << 20).decode("utf-8", errors="replace") or "{}")


def _error_fields(raw):
    """(code, message) from the error shapes the providers use."""
    try:
        body = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except ValueError:
        return "", ""
    if isinstance(body, list):  # Gemini wraps errors in a list
        body = body[0] if body else {}
    if not isinstance(body, dict):
        return "", ""
    err = body.get("error") or body
    if isinstance(err, str):
        return err, str(body.get("error_description") or err)
    code = str(err.get("code") or err.get("type") or "")
    msg = err.get("message") or err.get("detail") or body.get("detail") or ""
    return code, msg if isinstance(msg, str) else json.dumps(msg)[:300]


def _scrub(text, secret=""):
    text = str(text or "")
    if secret and len(secret) > 5:
        text = text.replace(secret, "[key]")
    return re.sub(r"\b(sk|xai|gsk|AIza)[-_\w*]{8,}", "[key]", text)[:500]


_PLAN_ERRORS = {
    "subscription_sharing_usage_limit_exceeded": "Your ChatGPT plan's usage limit is reached. See ChatGPT > Settings > Usage, or pick another AI.",
    "subscription_sharing_user_not_eligible": "This ChatGPT account or workspace can't share its plan with other apps. Link OpenAI with an API key instead.",
    "subscription_sharing_usage_unavailable": "ChatGPT plan usage is unavailable right now. Try again in a few minutes.",
    "subscription_sharing_user_unavailable": "ChatGPT plan usage is unavailable right now. Try again in a few minutes.",
}


def _explain(label, status, code, msg, secret=""):
    if code in _PLAN_ERRORS:
        return _PLAN_ERRORS[code]
    detail = _scrub(msg, secret)
    tail = f" ({detail})" if detail else ""
    if status == 401 or code in ("invalid_api_key", "authentication_error"):
        return f"{label} didn't accept the link. Check the key, or link it again.{tail}"
    if status == 402 or code in ("insufficient_quota", "billing_error"):
        return f"Your {label} account is out of credit or has no billing set up.{tail}"
    if status == 403:
        return f"{label} refused this request for your account.{tail}"
    if status == 404:
        return f"{label} doesn't offer this model or address to your account.{tail}"
    if status == 429:
        return f"{label} is limiting your requests. Wait a little, or check your plan's limits.{tail}"
    if status in (301, 302, 303, 307, 308):
        return f"{label} answered from another address, so nothing was sent there."
    if status and status >= 500:
        return f"{label} has a problem on its side (HTTP {status}). Try again shortly.{tail}"
    return f"{label}: {detail or f'HTTP {status}'}"


def _as_ai_error(ex, label, secret=""):
    if isinstance(ex, AIError):
        return ex
    if isinstance(ex, HTTPError):
        try:
            raw = ex.read(65536)
        except Exception:
            raw = b""
        return AIError(_explain(label, ex.code, *_error_fields(raw), secret))
    if isinstance(ex, (URLError, OSError)):
        return AIError(f"Couldn't reach {label}. Check your internet connection. ({_scrub(getattr(ex, 'reason', ex), secret)})")
    return AIError(f"{label} sent an answer this app can't read.")


# ---------- credentials for a request ----------
def _auth(pid):
    """(base url, headers, secret) for a linked provider."""
    spec, acc = _spec(pid), _account(pid)
    if not _is_linked(pid, acc):
        raise AIError(f"{spec['label']} isn't linked yet. Open Link AIs first.")
    secret = _chatgpt_token() if pid == "chatgpt" else _secret(pid, acc)
    return acc.get("baseUrl") or spec["base"], _headers(pid, secret), secret


def _headers(pid, secret):
    if PROVIDERS[pid]["api"] == "anthropic":
        return {"x-api-key": secret, "anthropic-version": ANTHROPIC_VERSION}
    return {"Authorization": f"Bearer {secret}"} if secret else {}


# ---------- model lists ----------
def _newest_first(m):
    created = m.get("created")
    return -created if isinstance(created, (int, float)) else 0


def _fetch_models(pid, base, headers):
    if pid == "chatgpt":
        rows = _get_json(base + "/models", headers).get("models") or []
        return [{"id": m["slug"], "name": m.get("display_name") or m["slug"]} for m in rows
                if isinstance(m, dict) and m.get("slug") and m.get("visibility") == "list"]
    if pid == "anthropic":
        rows = _get_json(base + "/models?limit=1000", headers).get("data") or []
        return [{"id": m["id"], "name": m.get("display_name") or m["id"], "maxTokens": m.get("max_tokens") or 0} for m in rows]
    if pid == "xai":
        rows = _get_json(base + "/language-models", headers).get("models") or []
    else:
        rows = _get_json(base + "/models", headers)
        rows = (rows.get("data") if isinstance(rows, dict) else rows) or []
    out, seen = [], set()
    for m in sorted((m for m in rows if isinstance(m, dict) and m.get("id")), key=_newest_first):
        mid = str(m["id"])
        if pid == "gemini":
            mid = mid.removeprefix("models/")
        if mid in seen:
            continue
        if pid == "openai" and not _OPENAI_CHAT.match(mid):
            continue
        if pid == "mistral":
            if not (m.get("capabilities") or {}).get("completion_chat", True):
                continue
        elif pid == "openrouter":
            if "text" not in ((m.get("architecture") or {}).get("output_modalities") or ["text"]):
                continue
        elif pid != "custom" and _NOT_CHAT.search(mid):
            continue
        seen.add(mid)
        out.append({"id": mid, "name": str(m.get("name") or mid) if pid == "openrouter" else mid})
    return out


def models(pid, force=False):
    spec = _spec(pid)
    hit = _models_cache.get(pid)
    if hit and not force and time.time() - hit[0] < MODELS_TTL:
        return {"provider": pid, "models": hit[1]}
    secret = ""
    try:
        base, headers, secret = _auth(pid)
        rows = _fetch_models(pid, base, headers)
    except Exception as ex:
        raise _as_ai_error(ex, spec["label"], secret)
    _models_cache[pid] = (time.time(), rows)
    return {"provider": pid, "models": rows}


# ---------- linking ----------
def status():
    cfg = _load()
    out = []
    for pid, spec in PROVIDERS.items():
        acc = _account(pid, cfg)
        sign = _signin_state.get(pid) or {}
        out.append({
            "id": pid, "label": spec["label"], "hint": spec["hint"], "keyUrl": spec["keyUrl"],
            "signIn": bool(spec.get("signIn")), "key": bool(spec.get("key")), "keyOptional": bool(spec.get("keyOptional")),
            "needsUrl": bool(spec.get("needsUrl")), "baseUrl": acc.get("baseUrl", ""),
            "linked": _is_linked(pid, acc), "account": acc.get("email", "") if acc.get("secret") else "",
            "signInStatus": sign.get("status", ""), "signInError": sign.get("error", ""),
        })
    return {"providers": out}


def link(body):
    """Check a key with the provider itself, and save it only when it is accepted."""
    pid = str(body.get("provider") or "")
    spec = _spec(pid)
    if not spec.get("key"):
        raise ValueError(f"{spec['label']} links with a sign-in, not a key")
    key = "".join(str(body.get("key") or "").split())
    if not key and not spec.get("keyOptional"):
        raise ValueError("Paste your API key first")
    if len(key) > 1000 or not key.isascii():
        raise ValueError("That doesn't look like an API key")
    base = _clean_base_url(body.get("baseUrl")) if spec.get("needsUrl") else ""
    try:
        if pid == "openrouter":  # its model list is public, so it can't prove that a key works
            _get_json(spec["base"] + "/key", _headers(pid, key))
        rows = _fetch_models(pid, base or spec["base"], _headers(pid, key))
    except Exception as ex:
        raise _as_ai_error(ex, spec["label"], key)
    rec = {"secret": _protect(key)} if key else {}
    if base:
        rec["baseUrl"] = base
    _update(pid, lambda _old: rec)
    _models_cache[pid] = (time.time(), rows)
    return {"ok": True, **status()}


def unlink(pid):
    _spec(pid)
    warning = ""
    if pid == "chatgpt":
        with _refresh_lock:
            warning = _chatgpt_revoke()
            # The issued client ID stays, as OpenAI asks: signing in again must not register the app twice.
            _update(pid, lambda old: {k: old[k] for k in ("clientId", "sub", "email") if old.get(k)})
    else:
        _update(pid, lambda _old: None)
    _signin_state.pop(pid, None)
    return {"ok": True, "warning": warning, **status()}


# ---------- sign-in: ChatGPT plan (Sign in with ChatGPT) and OpenRouter ----------
AUTH = {
    "issuer": "https://auth.openai.com",
    "discovery": "https://auth.openai.com/.well-known/openid-configuration",
    "authorize": "https://auth.openai.com/api/accounts/authorize",
    "token": "https://auth.openai.com/api/accounts/oauth/token",
    "openrouterAuthorize": "https://openrouter.ai/auth",
}
PLAN_SCOPE = "chatgpt.tokens.use.direct"
CHATGPT_SCOPES = f"openid profile email offline_access resource.invoke {PLAN_SCOPE}"
NEW_CLIENT = "dynamic_agent_client"
_DEAD_REFRESH = {"invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
                 "refresh_token_invalidated", "refresh_token_reused"}
_signin_lock = threading.Lock()
_refresh_lock = threading.Lock()
_pending = {}       # state -> attempt
_signin_state = {}  # provider -> {status, error}


def _b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _unb64url(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _host_id():
    with _lock:
        cfg = _load()
        if not cfg.get("aiHostId"):
            cfg["aiHostId"] = f"urn:uuid:{uuid.uuid4()}"
            _save(cfg)
        return cfg["aiHostId"]


def signin_start(pid, open_browser=True):
    spec = _spec(pid)
    if not spec.get("signIn"):
        raise ValueError(f"{spec['label']} links with an API key")
    verifier, state, nonce = (_b64url(secrets.token_bytes(32)) for _ in range(3))
    challenge = _b64url(hashlib.sha256(verifier.encode("ascii")).digest())
    attempt = {"provider": pid, "verifier": verifier, "nonce": nonce, "clientId": "", "expiresAt": time.time() + SIGNIN_TTL}
    if pid == "chatgpt":
        acc = _account(pid)
        attempt["clientId"] = acc.get("clientId", "")
        # OpenAI requires 127.0.0.1 here and this exact path
        attempt["redirect"] = f"http://127.0.0.1:{_port}/auth/callback"
        params = {"client_id": attempt["clientId"] or NEW_CLIENT, "ext_agent_host_id": _host_id(), "response_type": "code",
                  "redirect_uri": attempt["redirect"], "scope": CHATGPT_SCOPES, "resource": spec["base"], "state": state,
                  "nonce": nonce, "code_challenge": challenge, "code_challenge_method": "S256"}
        if not attempt["clientId"]:
            params["agent_name_hint"] = "SL Multitasker"
        elif acc.get("email"):
            params["login_hint"] = acc["email"]
        url = AUTH["authorize"] + "?" + urlencode(params)
    else:
        attempt["redirect"] = f"http://localhost:{_port}/auth/callback/openrouter"
        url = AUTH["openrouterAuthorize"] + "?" + urlencode({
            "callback_url": attempt["redirect"], "code_challenge": challenge, "code_challenge_method": "S256",
            "key_label": "SL Multitasker", "state": state})
    with _signin_lock:
        for k in [k for k, v in _pending.items() if v["provider"] == pid or v["expiresAt"] <= time.time()]:
            _pending.pop(k)
        _pending[state] = attempt
        _signin_state[pid] = {"status": "waiting", "error": ""}
    if open_browser:
        try:
            webbrowser.open(url, new=2)
        except Exception:
            pass
    return {"ok": True, "url": url}


def signin_callback(pid, qs):
    """Finish a browser sign-in. Returns (ok, message for the browser page)."""
    get = lambda k: str((qs.get(k) or [""])[0] or "").strip()
    given = get("state")
    with _signin_lock:
        state = next((k for k in _pending if hmac.compare_digest(k.encode(), given.encode())), None)
        attempt = _pending.pop(state) if state and _pending[state]["provider"] == pid else None
    label = PROVIDERS[pid]["label"]
    if not attempt or attempt["expiresAt"] <= time.time():
        return False, "This sign-in has expired. Start it again in SL Multitasker."
    try:
        if get("error"):
            raise AIError("The sign-in was cancelled in the browser." if get("error") == "access_denied"
                          else f"{label} reported: {_scrub(get('error_description') or get('error'))}")
        if not get("code"):
            raise AIError(f"{label} sent no sign-in code. Try again.")
        try:
            (_finish_chatgpt if pid == "chatgpt" else _finish_openrouter)(attempt, get("code"), get("client_id"))
        except Exception as ex:
            raise _as_ai_error(ex, label)
    except AIError as ex:
        _signin_state[pid] = {"status": "failed", "error": str(ex)}
        return False, str(ex)
    _signin_state[pid] = {"status": "done", "error": ""}
    return True, f"{label} is linked."


def _finish_openrouter(attempt, code, _client_id):
    with _open(PROVIDERS["openrouter"]["base"] + "/auth/keys", data={
            "code": code, "code_verifier": attempt["verifier"], "code_challenge_method": "S256"}) as r:
        key = str(json.loads(r.read(65536)).get("key") or "")
    if not key:
        raise AIError("OpenRouter sent no key. Try again.")
    _update("openrouter", lambda _old: {"secret": _protect(key)})


def _token_request(form):
    data = urlencode({**form, "resource": PROVIDERS["chatgpt"]["base"]}).encode("ascii")
    with _open(AUTH["token"], {"Content-Type": "application/x-www-form-urlencoded"}, data) as r:
        tok = json.loads(r.read(262144))
    if not isinstance(tok, dict) or not tok.get("access_token"):
        raise AIError("ChatGPT sent an incomplete sign-in answer. Try again.")
    return tok


def _finish_chatgpt(attempt, code, returned_client):
    client = attempt["clientId"] or returned_client
    if not client or client == NEW_CLIENT or (returned_client and returned_client != client):
        raise AIError("ChatGPT didn't finish registering this app. Try again.")
    if not attempt["clientId"]:  # saved before the exchange, so a retry doesn't register the app twice
        _update("chatgpt", lambda old: {**old, "clientId": client})
    tok = _token_request({"grant_type": "authorization_code", "client_id": client, "code": code,
                          "code_verifier": attempt["verifier"], "redirect_uri": attempt["redirect"]})
    claims = _verify_id_token(tok.get("id_token"), client, attempt["nonce"])
    known = _account("chatgpt").get("sub")
    if known and known != claims["sub"]:
        _update("chatgpt", lambda _old: None)
        raise AIError("That is a different ChatGPT account from last time. Sign in once more to link it.")
    if PLAN_SCOPE not in str(tok.get("scope") or "").split():
        raise AIError("Plan usage wasn't allowed during the sign-in, so ChatGPT can't answer here. Try again and allow it, or link OpenAI with an API key.")
    if not tok.get("refresh_token"):
        raise AIError("ChatGPT sent an incomplete sign-in answer. Try again.")
    _store_tokens(tok, {"clientId": client, "sub": claims["sub"], "email": str(claims.get("email") or "")[:120]})


def _store_tokens(tok, extra=None):
    secret = _protect(json.dumps({"access": tok["access_token"], "refresh": tok["refresh_token"]}))
    expires = time.time() + float(tok.get("expires_in") or 3600)
    _update("chatgpt", lambda old: {**old, **(extra or {}), "secret": secret, "expiresAt": expires})


def _chatgpt_token():
    with _refresh_lock:  # refresh tokens work once, so only one refresh may run
        acc = _account("chatgpt")
        if not acc.get("secret"):
            raise AIError("ChatGPT isn't linked. Open Link AIs and sign in.")
        tok = json.loads(_secret("chatgpt", acc))
        if float(acc.get("expiresAt") or 0) > time.time() + 120:
            return tok["access"]
        try:
            new = _token_request({"grant_type": "refresh_token", "client_id": acc["clientId"], "refresh_token": tok["refresh"]})
        except HTTPError as ex:
            code, msg = _error_fields(ex.read(65536))
            if code in _DEAD_REFRESH:
                _update("chatgpt", lambda old: {k: v for k, v in old.items() if k not in ("secret", "expiresAt")})
                raise AIError("Your ChatGPT sign-in has ended. Open Link AIs and sign in again.")
            raise AIError(_explain("ChatGPT", ex.code, code, msg))
        new.setdefault("refresh_token", tok["refresh"])
        _store_tokens(new)
        return new["access_token"]


def _chatgpt_revoke():
    acc = _account("chatgpt")
    if not acc.get("secret"):
        return ""
    try:
        refresh = json.loads(_secret("chatgpt", acc))["refresh"]
        url = _discover()["revocation_endpoint"]
        data = urlencode({"token": refresh, "token_type_hint": "refresh_token", "client_id": acc["clientId"]}).encode("ascii")
        with _open(url, {"Content-Type": "application/x-www-form-urlencoded"}, data, timeout=10):
            return ""
    except Exception:
        return "Unlinked on this PC, but OpenAI didn't confirm it. You can also disconnect SL Multitasker in ChatGPT > Settings."


def _discover():
    doc = _get_json(AUTH["discovery"], {})
    for k in ("jwks_uri", "revocation_endpoint"):
        if not str(doc.get(k) or "").startswith(AUTH["issuer"] + "/"):
            raise AIError("OpenAI's sign-in service sent an unexpected answer. Try again later.")
    return doc


_SHA256_PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")


def _verify_id_token(token, client_id, nonce):
    """Check OpenAI's signature (RS256) and that the token was made for this app and this sign-in."""
    bad = AIError("The ChatGPT sign-in couldn't be verified. Try again.")
    try:
        head, payload, sig = str(token or "").split(".")
        header, claims, sig = json.loads(_unb64url(head)), json.loads(_unb64url(payload)), _unb64url(sig)
    except Exception:
        raise bad
    if header.get("alg") != "RS256":
        raise bad
    keys = _get_json(_discover()["jwks_uri"], {}).get("keys") or []
    jwk = next((k for k in keys if k.get("kty") == "RSA" and k.get("kid") == header.get("kid")), None)
    if not jwk:
        raise bad
    n, e = int.from_bytes(_unb64url(jwk["n"]), "big"), int.from_bytes(_unb64url(jwk["e"]), "big")
    size = (n.bit_length() + 7) // 8
    digest = _SHA256_PREFIX + hashlib.sha256(f"{head}.{payload}".encode("ascii")).digest()
    expected = b"\x00\x01" + b"\xff" * (size - len(digest) - 3) + b"\x00" + digest
    if n.bit_length() < 2048 or len(sig) != size or not hmac.compare_digest(
            pow(int.from_bytes(sig, "big"), e, n).to_bytes(size, "big"), expected):
        raise bad
    aud = claims.get("aud")
    if (claims.get("iss") != AUTH["issuer"] or client_id not in (aud if isinstance(aud, list) else [aud])
            or float(claims.get("exp") or 0) < time.time() - 120 or claims.get("nonce") != nonce or not claims.get("sub")):
        raise bad
    return claims


# ---------- chat ----------
def _check_messages(raw):
    msgs = [{"role": m["role"], "content": m["content"]} for m in (raw if isinstance(raw, list) else [])
            if isinstance(m, dict) and m.get("role") in ("system", "user", "assistant") and isinstance(m.get("content"), str) and m["content"].strip()]
    if not msgs or msgs[-1]["role"] != "user":
        raise ValueError("There is no question to send")
    return msgs


def _build_request(pid, model, msgs):
    """(path, body) in the provider's own format. No temperature: current reasoning models refuse it."""
    api = PROVIDERS[pid]["api"]
    system = "\n\n".join(m["content"] for m in msgs if m["role"] == "system")
    turns = [m for m in msgs if m["role"] != "system"]
    if api == "anthropic":
        cap = next((m.get("maxTokens") for m in (_models_cache.get(pid) or (0, []))[1] if m["id"] == model), 0)
        body = {"model": model, "max_tokens": min(CLAUDE_MAX_TOKENS, cap or CLAUDE_MAX_TOKENS), "messages": turns, "stream": True}
        if system:
            body["system"] = system
        return "/messages", body
    if api == "responses":
        body = {"model": model, "input": turns, "store": False, "stream": True}
        if system and pid == "xai":
            body["input"] = [{"role": "system", "content": system}, *turns]
        elif system:
            body["instructions"] = system
        return "/responses", body
    return "/chat/completions", {"model": model, "messages": msgs, "stream": True}


def _sse_events(resp):
    data = []
    for raw in resp:
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        if line.startswith("data:"):
            data.append(line[5:].removeprefix(" "))
        elif not line and data:
            yield "\n".join(data)
            data = []
    if data:
        yield "\n".join(data)


CUT_OFF = "The reply was cut off because it reached the model's length limit."
FILTERED = "The provider's safety filter stopped this reply. Rephrase the question or pick another model."


def _parse_stream(api, label, resp, secret=""):
    """Yield ("text", str) and ("note", str) from any of the three stream formats."""
    finished = False
    fail = lambda obj: AIError(_explain(label, 0, *_error_fields(obj), secret))
    for payload in _sse_events(resp):
        if payload.strip() == "[DONE]":
            finished = True
            break
        try:
            ev = json.loads(payload)
        except ValueError:
            continue
        if not isinstance(ev, dict):
            continue
        kind = ev.get("type")
        if api == "chat":
            if ev.get("error"):
                raise fail(ev)
            choice = (ev.get("choices") or [{}])[0] or {}
            content = (choice.get("delta") or {}).get("content")
            if isinstance(content, list):  # Mistral's reasoning models send typed pieces
                content = "".join(str(c.get("text") or "") for c in content if isinstance(c, dict) and c.get("type") == "text")
            if content:
                yield "text", content
            why = choice.get("finish_reason")
            if why:
                finished = True
                if why == "length":
                    yield "note", CUT_OFF
                elif why == "content_filter":
                    yield "note", FILTERED
                elif why == "error":
                    raise fail(ev)
        elif api == "anthropic":
            if kind == "error":
                raise fail(ev)
            if kind == "content_block_delta" and (ev.get("delta") or {}).get("type") == "text_delta":
                yield "text", ev["delta"].get("text") or ""
            elif kind == "message_delta":
                why = (ev.get("delta") or {}).get("stop_reason")
                if why in ("max_tokens", "model_context_window_exceeded"):
                    yield "note", CUT_OFF
                elif why == "refusal":
                    yield "note", FILTERED
            elif kind == "message_stop":
                finished = True
                break
        else:
            if kind in ("response.output_text.delta", "response.refusal.delta"):
                yield "text", str(ev.get("delta") or "")
            elif kind == "error":
                raise fail(ev)
            elif kind == "response.failed":
                raise fail((ev.get("response") or {}).get("error") or {"message": "The reply failed."})
            elif kind == "response.incomplete":
                why = ((ev.get("response") or {}).get("incomplete_details") or {}).get("reason")
                yield "note", FILTERED if why == "content_filter" else CUT_OFF
                finished = True
                break
            elif kind == "response.completed":
                finished = True
                break
    if not finished:
        raise AIError(f"The connection to {label} ended before the reply was complete.")


class _Run:
    """One reply, read on its own thread so that Stop works even while the provider is silent."""

    def __init__(self, pid, model, msgs):
        self.pid, self.model, self.msgs = pid, model, msgs
        self.out, self.resp, self.stopped = queue.Queue(), None, False
        threading.Thread(target=self._work, daemon=True).start()

    def _work(self):
        spec, secret = PROVIDERS[self.pid], ""
        try:
            if spec["api"] == "anthropic":
                try:
                    models(self.pid)  # the model's own reply limit
                except AIError:
                    pass
            base, headers, secret = _auth(self.pid)
            path, body = _build_request(self.pid, self.model, self.msgs)
            if self.stopped:
                return
            self.resp = _open(base + path, {**headers, "Accept": "text/event-stream"}, body, timeout=READ_TIMEOUT)
            if self.stopped:
                return self.stop()
            for item in _parse_stream(spec["api"], spec["label"], self.resp, secret):
                self.out.put(item)
        except Exception as ex:
            self.out.put(("error", str(_as_ai_error(ex, spec["label"], secret))))
        finally:
            self.out.put(("end", ""))
            if self.resp:
                self.resp.close()

    def stop(self):
        """Hang up, so that the provider stops writing (and billing)."""
        self.stopped = True
        sock = getattr(getattr(getattr(self.resp, "fp", None), "raw", None), "_sock", None)
        try:
            sock and sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def start_chat(body):
    pid, model = str(body.get("provider") or ""), str(body.get("model") or "").strip()
    _spec(pid)
    if not model or len(model) > 200:
        raise ValueError("Choose a model first")
    return _Run(pid, model, _check_messages(body.get("messages")))


def relay_chat(run, write):
    """Pass the reply to the page in one format, whatever the provider. write() raises when the page has gone."""
    try:
        while True:
            try:
                kind, text = run.out.get(timeout=1.5)
            except queue.Empty:
                write(b": waiting\n\n")  # also how a closed page is noticed
                continue
            if kind == "end":
                write(b"data: [DONE]\n\n")
                return
            ev = {"choices": [{"delta": {"content": text}}]} if kind == "text" else \
                 {"error": {"message": text}} if kind == "error" else {"note": text}
            write(b"data: " + json.dumps(ev).encode("utf-8") + b"\n\n")
    except OSError:
        pass
    finally:
        run.stop()
