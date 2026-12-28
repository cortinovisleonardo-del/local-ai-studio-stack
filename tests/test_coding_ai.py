"""Checks the links between the Coding chat and cloud AI providers.

Run: python tests/test_coding_ai.py
Uses a small stand-in for the providers, so it needs no accounts, keys or internet.
"""
import base64, hashlib, json, os, sys, tempfile, threading, time, unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
from urllib.parse import parse_qs, urlparse

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
import coding_ai as ai
from test_unsaved_outputs import load_studio

KEY = "sk-test-0123456789abcdef"


def is_prime(n):
    d, r = n - 1, 0
    while d % 2 == 0:
        d, r = d // 2, r + 1
    for a in (2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37):
        x = pow(a, d, n)
        if x in (1, n - 1):
            continue
        for _ in range(r - 1):
            x = x * x % n
            if x == n - 1:
                break
        else:
            return False
    return True


def make_rsa(bits=1024):
    import random
    rng = random.Random(7)
    def prime():
        while True:
            p = rng.getrandbits(bits) | (3 << (bits - 2)) | 1
            if p % 65537 != 1 and all(p % q for q in (3, 5, 7, 11, 13)) and is_prime(p):
                return p
    p, q = prime(), prime()
    return p * q, pow(65537, -1, (p - 1) * (q - 1))


N, D = make_rsa()


def sign_token(claims, alg="RS256"):
    head = ai._b64url(json.dumps({"alg": alg, "kid": "k1"}).encode())
    body = ai._b64url(json.dumps(claims).encode())
    digest = ai._SHA256_PREFIX + hashlib.sha256(f"{head}.{body}".encode()).digest()
    size = (N.bit_length() + 7) // 8
    em = b"\x00\x01" + b"\xff" * (size - len(digest) - 3) + b"\x00" + digest
    return f"{head}.{body}.{ai._b64url(pow(int.from_bytes(em, 'big'), D, N).to_bytes(size, 'big'))}"


class Fake(BaseHTTPRequestHandler):
    """Every provider, on one local port: /<provider>/<path>."""
    def log_message(self, *a):
        pass

    def send(self, code, obj, headers=None):
        raw = json.dumps(obj).encode() if not isinstance(obj, bytes) else obj
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def handle_any(self, raw):
        s = self.server
        path = urlparse(self.path).path
        s.requests.append((self.command, path, dict(self.headers), raw))
        for prefix, reply in s.replies.items():
            if path == prefix:
                return reply(self, raw)
        self.send(404, {"error": {"message": "no such route"}})

    def do_GET(self):
        self.handle_any(b"")

    def do_POST(self):
        self.handle_any(self.rfile.read(int(self.headers["Content-Length"])))


def sse(*events):
    return lambda h, _raw: h.send(200, b"".join(b"data: " + (e if isinstance(e, bytes) else json.dumps(e).encode()) + b"\n\n" for e in events))


class Base(unittest.TestCase):
    def setUp(self):
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        self.srv.daemon_threads = True
        self.srv.requests, self.srv.replies = [], {}
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.root = f"http://127.0.0.1:{self.srv.server_port}"
        self.cfg = {"other": "kept"}
        def save(c):
            self.cfg = json.loads(json.dumps(c))
        ai.configure(lambda: json.loads(json.dumps(self.cfg)), save, threading.Lock(), 8081)
        ai._models_cache.clear(), ai._signin_state.clear(), ai._pending.clear()
        self.patches = [mock.patch.dict(p, {"base": f"{self.root}/{pid}"}) for pid, p in ai.PROVIDERS.items() if pid != "custom"]
        self.patches.append(mock.patch.dict(ai.AUTH, {"issuer": self.root, "discovery": self.root + "/discovery", "token": self.root + "/token"}))
        if os.name != "nt":
            self.patches += [mock.patch.object(ai, "_protect", lambda t: base64.b64encode(t.encode()[::-1]).decode()),
                             mock.patch.object(ai, "_unprotect", lambda t: base64.b64decode(t)[::-1].decode())]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.srv.shutdown(), self.srv.server_close()

    def on(self, path, reply):
        self.srv.replies[path] = reply if callable(reply) else lambda h, _raw: h.send(200, reply)

    def link(self, pid, rows=None):
        self.on(f"/{pid}/language-models" if pid == "xai" else f"/{pid}/models", rows or {"data": [{"id": "gpt-x"}], "models": [{"id": "grok-x"}]})
        self.on(f"/{pid}/key", {"data": {}})
        return ai.link({"provider": pid, "key": KEY})

    def chat(self, pid, model="m1", messages=None):
        """Returns the events the page receives."""
        out = []
        run = ai.start_chat({"provider": pid, "model": model, "messages": messages or [
            {"role": "system", "content": "SYS"}, {"role": "user", "content": "one"}, {"role": "assistant", "content": "two"}, {"role": "user", "content": "three"}]})
        ai.relay_chat(run, out.append)
        self.assertEqual(out[-1], b"data: [DONE]\n\n")
        evs = [json.loads(x[6:]) for x in out[:-1] if x.startswith(b"data: ")]
        text = "".join(e["choices"][0]["delta"]["content"] for e in evs if "choices" in e)
        return text, [e["note"] for e in evs if "note" in e], [e["error"]["message"] for e in evs if "error" in e]

    def last(self):
        cmd, path, headers, raw = self.srv.requests[-1]
        return path, headers, json.loads(raw)


class Linking(Base):
    def test_key_is_saved_encrypted_and_never_returned(self):
        res = self.link("mistral")
        self.assertTrue(next(p for p in res["providers"] if p["id"] == "mistral")["linked"])
        self.assertNotIn(KEY, json.dumps(res) + json.dumps(self.cfg))
        self.assertEqual(ai._secret("mistral"), KEY)
        self.assertEqual(self.cfg["other"], "kept")
        ai.unlink("mistral")
        self.assertEqual(self.cfg["aiAccounts"], {})

    def test_refused_key_is_not_saved_and_not_echoed(self):
        for pid, path in (("openai", "/openai/models"), ("openrouter", "/openrouter/key")):
            self.on(path, lambda h, _r: h.send(401, {"error": {"code": "invalid_api_key", "message": f"Incorrect API key provided: {KEY}"}}))
            with self.assertRaises(ai.AIError) as e:
                ai.link({"provider": pid, "key": KEY})
            self.assertIn("didn't accept", str(e.exception))
            self.assertNotIn(KEY, str(e.exception))
        self.assertNotIn("aiAccounts", self.cfg)

    def test_key_is_not_sent_on_to_another_address(self):
        self.on("/groq/models", lambda h, _r: h.send(302, {}, {"Location": self.root + "/elsewhere"}))
        self.on("/elsewhere", {"data": []})
        with self.assertRaises(ai.AIError):
            ai.link({"provider": "groq", "key": KEY})
        self.assertEqual([r[1] for r in self.srv.requests], ["/groq/models"])

    def test_custom_address(self):
        for bad in ("", "ftp://x/v1", "http://example.com/v1", "https://u:p@example.com/v1", "api.example.com"):
            with self.assertRaises(ValueError):
                ai.link({"provider": "custom", "baseUrl": bad})
        self.on("/v1/models", {"data": [{"id": "whisper-chat", "created": "2026"}]})
        ai.link({"provider": "custom", "baseUrl": self.root + "/v1/chat/completions"})
        self.assertEqual(ai.models("custom")["models"], [{"id": "whisper-chat", "name": "whisper-chat"}])
        self.on("/v1/chat/completions", sse({"choices": [{"delta": {"content": "hi"}, "finish_reason": "stop"}]}))
        self.assertEqual(self.chat("custom"), ("hi", [], []))
        self.assertNotIn("Authorization", self.last()[1])

    def test_model_lists_keep_only_chat_models(self):
        cases = {
            "openai": ({"data": [{"id": "gpt-5", "created": 1}, {"id": "gpt-6", "created": 2}, {"id": "text-embedding-3", "created": 3}, {"id": "gpt-audio", "created": 4}]}, ["gpt-6", "gpt-5"]),
            "gemini": ({"data": [{"id": "models/gemini-3.8-flash"}, {"id": "models/gemini-embedding-2"}]}, ["gemini-3.8-flash"]),
            "mistral": ({"data": [{"id": "codestral", "capabilities": {"completion_chat": True}}, {"id": "mistral-embed", "capabilities": {"completion_chat": False}}]}, ["codestral"]),
            "xai": ({"models": [{"id": "grok-4.7"}]}, ["grok-4.7"]),
            "openrouter": ({"data": [{"id": "a/b", "name": "A: B", "architecture": {"output_modalities": ["text"]}}, {"id": "a/pic", "architecture": {"output_modalities": ["image"]}}]}, ["a/b"]),
            "anthropic": ({"data": [{"id": "claude-x", "display_name": "Claude X", "max_tokens": 32000}]}, ["claude-x"]),
        }
        for pid, (rows, want) in cases.items():
            self.link(pid, rows)
            self.assertEqual([m["id"] for m in ai.models(pid)["models"]], want, pid)


class Chatting(Base):
    def test_openai_responses(self):
        self.link("openai")
        self.on("/openai/responses", sse({"type": "response.created"}, {"type": "response.output_text.delta", "delta": "Hé"},
                                         {"type": "response.output_text.delta", "delta": "llo"}, {"type": "response.completed"}))
        self.assertEqual(self.chat("openai"), ("Héllo", [], []))
        path, headers, body = self.last()
        self.assertEqual(headers["Authorization"], "Bearer " + KEY)
        self.assertEqual(body["instructions"], "SYS")
        self.assertEqual([m["role"] for m in body["input"]], ["user", "assistant", "user"])
        self.assertIs(body["store"], False)
        self.assertFalse({"temperature", "max_output_tokens"} & set(body))

    def test_grok_gets_the_system_text_in_its_input(self):
        self.link("xai")
        self.on("/xai/responses", sse({"type": "response.output_text.delta", "delta": "ok"}, {"type": "response.completed"}))
        self.assertEqual(self.chat("xai"), ("ok", [], []))
        self.assertEqual(self.last()[2]["input"][0], {"role": "system", "content": "SYS"})

    def test_claude(self):
        self.link("anthropic", {"data": [{"id": "small", "max_tokens": 32000}, {"id": "big", "max_tokens": 128000}]})
        self.on("/anthropic/messages", sse({"type": "message_start"}, {"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": "hmm"}},
                                           {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Hi"}},
                                           {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}}, {"type": "message_stop"}))
        self.assertEqual(self.chat("anthropic", "small"), ("Hi", [ai.CUT_OFF], []))
        _, headers, body = self.last()
        headers = {k.lower(): v for k, v in headers.items()}
        self.assertEqual((headers["x-api-key"], headers["anthropic-version"]), (KEY, "2026-10-21"))
        self.assertEqual((body["system"], body["max_tokens"], len(body["messages"])), ("SYS", 32000, 3))
        self.assertNotIn("temperature", body)
        self.chat("anthropic", "big")
        self.assertEqual(self.last()[2]["max_tokens"], 64000)

    def test_chat_completions_with_typed_pieces(self):
        self.link("mistral")
        self.on("/mistral/chat/completions", sse(
            {"choices": [{"delta": {"content": [{"type": "thinking", "thinking": []}, {"type": "text", "text": "A"}]}}]},
            {"choices": [{"delta": {"content": "B"}, "finish_reason": "stop"}]}, {"choices": []}, b"[DONE]"))
        self.assertEqual(self.chat("mistral"), ("AB", [], []))
        self.assertEqual(self.last()[2]["messages"][0]["role"], "system")

    def test_failures_are_reported(self):
        self.link("deepseek")
        self.on("/deepseek/chat/completions", lambda h, _r: h.send(402, {"error": {"message": "Insufficient Balance"}}))
        text, _, errors = self.chat("deepseek")
        self.assertEqual(text, "")
        self.assertIn("out of credit", errors[0])
        self.on("/deepseek/chat/completions", sse({"choices": [{"delta": {"content": "half"}}]}))
        text, _, errors = self.chat("deepseek")
        self.assertEqual(text, "half")
        self.assertIn("ended before the reply was complete", errors[0])
        self.link("openai")
        self.on("/openai/responses", sse({"type": "response.failed", "response": {"error": {"code": "server_error", "message": "boom"}}}))
        self.assertIn("boom", self.chat("openai")[2][0])
        self.assertIn("isn't linked", self.chat("groq")[2][0])

    def test_stop_hangs_up_on_a_silent_provider(self):
        self.link("groq")
        gone = threading.Event()
        def silent(h, _raw):
            h.send_response(200)
            h.end_headers()
            h.wfile.write(b'data: {"choices":[{"delta":{"content":"a"}}]}\n\n')
            h.connection.settimeout(20)
            if h.connection.recv(1) == b"":
                gone.set()
        self.on("/groq/chat/completions", silent)
        def write(chunk):
            if b"waiting" in chunk:
                raise ConnectionAbortedError
        ai.relay_chat(ai.start_chat({"provider": "groq", "model": "m", "messages": [{"role": "user", "content": "x"}]}), write)
        self.assertTrue(gone.wait(5))


class SignIn(Base):
    def begin(self, pid):
        url = urlparse(ai.signin_start(pid, open_browser=False)["url"])
        return {k: v[0] for k, v in parse_qs(url.query).items()}

    def token_server(self, nonce=None, scope=ai.CHATGPT_SCOPES, sub="user-1", **claims):
        self.on("/discovery", {"jwks_uri": self.root + "/jwks", "revocation_endpoint": self.root + "/revoke"})
        self.on("/jwks", {"keys": [{"kty": "RSA", "kid": "k1", "n": ai._b64url(N.to_bytes(256, "big")), "e": "AQAB"}]})
        token = sign_token({"iss": self.root, "aud": "oaiapp_1", "exp": time.time() + 600, "nonce": nonce, "sub": sub, "email": "a@example.com", **claims})
        self.on("/token", {"access_token": "acc1", "refresh_token": "ref1", "id_token": token, "expires_in": 3600, "scope": scope})

    def finish(self, q, pid="chatgpt", **extra):
        return ai.signin_callback(pid, {k: [v] for k, v in {"state": q["state"], "code": "c1", "client_id": "oaiapp_1", **extra}.items()})

    def test_chatgpt_sign_in_use_refresh_and_unlink(self):
        q = self.begin("chatgpt")
        self.assertEqual((q["client_id"], q["redirect_uri"], q["agent_name_hint"]), ("dynamic_agent_client", "http://127.0.0.1:8081/auth/callback", "SL Multitasker"))
        self.token_server(q["nonce"])
        self.assertEqual(self.finish(q), (True, "ChatGPT plan is linked."))
        form = {k: v[0] for k, v in parse_qs([r for r in self.srv.requests if r[1] == "/token"][0][3].decode()).items()}
        self.assertEqual(ai._b64url(hashlib.sha256(form["code_verifier"].encode()).digest()), q["code_challenge"])
        self.assertEqual((form["client_id"], form["redirect_uri"]), ("oaiapp_1", q["redirect_uri"]))
        self.assertNotIn("acc1", json.dumps(self.cfg))
        row = next(p for p in ai.status()["providers"] if p["id"] == "chatgpt")
        self.assertEqual((row["linked"], row["account"], row["signInStatus"]), (True, "a@example.com", "done"))

        self.on("/chatgpt/models", {"models": [{"slug": "gpt-6.2-sol", "display_name": "GPT", "visibility": "list"}, {"slug": "h", "visibility": "hide"}]})
        self.assertEqual(ai.models("chatgpt")["models"], [{"id": "gpt-6.2-sol", "name": "GPT"}])
        self.cfg["aiAccounts"]["chatgpt"]["expiresAt"] = 0
        self.on("/token", {"access_token": "acc2", "refresh_token": "ref2", "expires_in": 3600})
        self.on("/chatgpt/responses", sse({"type": "response.output_text.delta", "delta": "ok"}, {"type": "response.completed"}))
        self.assertEqual(self.chat("chatgpt"), ("ok", [], []))
        self.assertEqual(self.last()[1]["Authorization"], "Bearer acc2")
        self.assertEqual(json.loads(ai._secret("chatgpt"))["refresh"], "ref2")

        self.on("/revoke", {})
        self.assertEqual(ai.unlink("chatgpt")["warning"], "")
        self.assertIn(b"token=ref2", self.srv.requests[-1][3])
        self.assertEqual(self.cfg["aiAccounts"]["chatgpt"], {"clientId": "oaiapp_1", "sub": "user-1", "email": "a@example.com"})
        q = self.begin("chatgpt")
        self.assertEqual(q["client_id"], "oaiapp_1")
        self.assertNotIn("agent_name_hint", q)

    def test_ended_sign_in_asks_to_sign_in_again(self):
        q = self.begin("chatgpt")
        self.token_server(q["nonce"])
        self.finish(q)
        self.cfg["aiAccounts"]["chatgpt"]["expiresAt"] = 0
        self.on("/token", lambda h, _r: h.send(500, {"error": "server_error"}))
        self.assertTrue(self.chat("chatgpt")[2])
        self.assertIn("secret", self.cfg["aiAccounts"]["chatgpt"])  # a passing fault must not sign the user out
        self.on("/token", lambda h, _r: h.send(400, {"error": "refresh_token_expired"}))
        self.assertIn("sign in again", self.chat("chatgpt")[2][0])
        self.assertNotIn("secret", self.cfg["aiAccounts"]["chatgpt"])

    def test_bad_sign_ins_are_refused(self):
        self.assertFalse(ai.signin_callback("chatgpt", {"state": ["é"], "code": ["c"]})[0])
        cases = [dict(nonce="other"), dict(aud="someone-else"), dict(iss="https://evil.example"), dict(exp=1), dict(scope="openid")]
        for case in cases:
            q = self.begin("chatgpt")
            self.token_server(**{"nonce": q["nonce"], **case})
            self.assertFalse(self.finish(q)[0], case)
        q = self.begin("chatgpt")
        self.token_server(q["nonce"])
        good = self.srv.replies["/token"]
        forged = sign_token({"iss": self.root, "aud": "oaiapp_1", "exp": time.time() + 600, "nonce": q["nonce"], "sub": "x"})
        head, body, sig = forged.split(".")
        self.on("/token", {"access_token": "a", "refresh_token": "r", "scope": ai.CHATGPT_SCOPES,
                           "id_token": f"{head}.{ai._b64url(json.dumps({'sub': 'y'}).encode())}.{sig}"})
        self.assertFalse(self.finish(q)[0])
        self.assertFalse(self.finish(q)[0])  # a code can't be replayed
        self.assertNotIn("secret", self.cfg["aiAccounts"]["chatgpt"])
        self.assertTrue(callable(good))

    def test_openrouter_sign_in(self):
        q = self.begin("openrouter")
        self.assertEqual(q["callback_url"], "http://localhost:8081/auth/callback/openrouter")
        self.on("/openrouter/auth/keys", {"key": KEY})
        self.assertTrue(self.finish(q, "openrouter")[0])
        self.assertEqual(ai._secret("openrouter"), KEY)
        q = self.begin("openrouter")
        self.assertEqual(self.finish(q, "openrouter", error="access_denied"), (False, "The sign-in was cancelled in the browser."))


class ThroughTheHelper(Base):
    def test_only_the_app_page_can_use_it(self):
        studio = load_studio("--base", tempfile.mkdtemp(), "--port", "18081", "--ui-port", "18080")
        helper = ThreadingHTTPServer(("127.0.0.1", 18081), studio.Handler)
        helper.daemon_threads = True
        threading.Thread(target=helper.serve_forever, daemon=True).start()
        self.addCleanup(helper.server_close)
        self.addCleanup(helper.shutdown)

        def call(path, body=None, origin="http://127.0.0.1:18080"):
            c = HTTPConnection("127.0.0.1", 18081, timeout=20)
            c.request("POST" if body is not None else "GET", path, json.dumps(body) if body is not None else None,
                      {"Content-Type": "application/json", **({"Origin": origin} if origin else {})})
            r = c.getresponse()
            return r.status, r.read().decode()

        self.on("/groq/models", {"data": [{"id": "llama"}]})
        self.on("/groq/chat/completions", sse({"choices": [{"delta": {"content": "hey"}, "finish_reason": "stop"}]}))
        self.assertEqual(call("/code/ai/link", {"provider": "groq", "key": KEY})[0], 200)
        with open(studio.CONFIG_PATH) as f:
            self.assertNotIn(KEY, f.read())
        self.assertIn("llama", call("/code/ai/models?provider=groq")[1])
        chat = {"provider": "groq", "model": "llama", "messages": [{"role": "user", "content": "x"}]}
        self.assertIn('"hey"', call("/code/ai/chat", chat)[1])
        for origin in (None, "https://evil.example"):
            self.assertEqual(call("/code/ai/status", origin=origin)[0], 403)
            self.assertEqual(call("/code/ai/chat", chat, origin)[0], 403)
        self.assertEqual(call("/code/ai/chat", {"provider": "nope", "model": "x"})[0], 400)
        self.assertEqual(call("/auth/callback?state=x&code=y", origin=None)[0], 400)


@unittest.skipUnless(os.name == "nt", "Windows data protection")
class WindowsEncryption(unittest.TestCase):
    def test_round_trip(self):
        saved = ai._protect("clé-" + KEY)
        self.assertNotIn(KEY.encode(), base64.b64decode(saved))
        self.assertEqual(ai._unprotect(saved), "clé-" + KEY)


if __name__ == "__main__":
    unittest.main()
