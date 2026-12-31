"""Checks what a phone can reach, and what everyone else can't. Run: python tests/test_phone.py
Stands in for Tailscale, the chat engine and ComfyUI, so it needs none of them."""
import http.client, json, os, sys, tempfile, threading, time, unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from test_unsaved_outputs import ROOT, load_studio

sys.path.insert(0, ROOT)
ME = {"Tailscale-User-Login": "me@example.com", "Host": "pc.tail.ts.net:18082", "Origin": "https://pc.tail.ts.net:18082"}
GRAPH = {"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "SLPHONEPROMPT, sharp"}}, "2": {"class_type": "KSampler", "inputs": {"seed": 1234567, "steps": 4}}}


class Engine(BaseHTTPRequestHandler):
    asked = []

    def log_message(self, *a):
        pass

    def answer(self, raw):
        self.send_response(200)
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.answer(json.dumps({"data": [{"id": "small", "status": {"value": "loaded"}}, {"id": "big", "status": {"value": "unloaded"}}]}).encode())

    def do_POST(self):
        Engine.asked.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.answer(b'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n')


class PhoneAccess(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = ThreadingHTTPServer(("127.0.0.1", 0), Engine)
        threading.Thread(target=cls.engine.serve_forever, daemon=True).start()
        cls.studio = load_studio("--port", "18081", "--ui-port", str(cls.engine.server_port))
        cls.phone = cls.studio.phone

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        os.symlink(os.path.join(ROOT, "webui"), os.path.join(self.tmp.name, "webui"), target_is_directory=True)
        app = self.phone.app
        config = os.path.join(self.tmp.name, "studio-config.json")
        self.studio.CONFIG_PATH = config
        self.serve, self.cli = {}, []
        self.allowed = True
        for p in (mock.patch.object(app.A, "base", self.tmp.name), mock.patch.object(app, "stats", lambda: {"gpu": None}),
                  mock.patch.object(self.phone, "_tailscale", self.tailscale), mock.patch.object(self.phone, "_job", {}), mock.patch.object(self.phone, "_pictures", [])):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self.phone.turn_off)
        Engine.asked.clear()

    def tailscale(self, *args, timeout=15):
        self.cli.append(args)
        if args[0] == "status":
            return 0, json.dumps({"BackendState": "Running", "Self": {"DNSName": "pc.tail.ts.net."}})
        if args == ("serve", "status", "--json"):
            return 0, json.dumps(self.serve)
        if args[-1] == "off":
            self.serve = {}
        elif not self.allowed:
            return None, "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n  https://login.tailscale.com/f/serve?node=abc\n"
        else:
            self.serve = {"TCP": {"18082": {"HTTPS": True}}, "Web": {"pc.tail.ts.net:18082": {"Handlers": {"/": {"Proxy": args[-1]}}}}}
        return 0, ""

    def ask(self, method, path, body=None, cookie="", headers=ME):
        c = http.client.HTTPConnection("127.0.0.1", 18082, timeout=10)
        self.addCleanup(c.close)
        c.request(method, path, None if body is None else json.dumps(body), {**headers, "Content-Type": "application/json", **({"Cookie": cookie} if cookie else {})})
        r = c.getresponse()
        return r.status, r.read(), r.headers

    def link(self):
        self.phone.turn_on()
        status, _, headers = self.ask("POST", "/link", {"code": self.phone.new_code()["code"]})
        self.assertEqual(status, 200)
        for word in ("Secure", "HttpOnly", "SameSite=Strict"):
            self.assertIn(word, headers["Set-Cookie"])
        return headers["Set-Cookie"].split(";")[0]

    def test_strangers_get_nothing(self):
        cookie = self.link()
        outside = {k: v for k, v in ME.items() if k != "Tailscale-User-Login"}      # the public internet, or a program on this PC
        for route in ("/", "/status", "/picture/0"):
            self.assertEqual(self.ask("GET", route, cookie=cookie, headers=outside)[0], 403, route)
        self.assertEqual(self.ask("POST", "/chat", {}, cookie, outside)[0], 403)
        self.assertEqual(self.ask("GET", "/")[0], 200)                               # the page itself, to type the code
        for bad in ("", "__Host-sl_phone=wrong", "__Host-sl_phone="):
            self.assertEqual(self.ask("GET", "/status", cookie=bad)[0], 401)
            for route in ("/chat", "/picture", "/picture/stop", "/picture/keep"):
                self.assertEqual(self.ask("POST", route, {"prompt": "x"}, bad)[0], 401, route)
        self.assertEqual(self.ask("GET", "/status", cookie=cookie, headers={**ME, "Tailscale-User-Login": "other@example.com"})[0], 401)
        self.assertEqual(self.ask("POST", "/chat", {}, cookie, {**ME, "Origin": "https://evil.example:18082"})[0], 403)
        self.assertEqual(self.ask("GET", "/status", cookie=cookie)[0], 200)

    def test_a_linked_phone_cannot_reach_the_rest(self):
        cookie = self.link()
        for route in ("/code/tree", "/code/file?path=a", "/sources/config", "/phone", "/../studio.py", "/studio-config.json", "/index.html", "/comfy/view?filename=a.png", "/picture/0"):
            self.assertEqual(self.ask("GET", route, cookie=cookie)[0], 404, route)
        for route in ("/code/exec", "/code/file", "/download", "/phone", "/phone/template", "/comfy/generate"):
            self.assertEqual(self.ask("POST", route, {}, cookie)[0], 404, route)

    def test_codes(self):
        self.phone.turn_on()
        self.assertEqual(self.ask("POST", "/link", {"code": ""})[0], 403)            # no code was asked for yet
        code = self.phone.new_code()["code"]
        typed = f"{code[:4].lower()} {code[4:]}"
        self.assertEqual(self.ask("POST", "/link", {"code": typed})[0], 200)
        self.assertEqual(self.ask("POST", "/link", {"code": code})[0], 403, "works once")
        code = self.phone.new_code()["code"]
        for _ in range(5):
            self.assertEqual(self.ask("POST", "/link", {"code": "AAAA"})[0], 403)
        self.assertEqual(self.ask("POST", "/link", {"code": code})[0], 403, "too many tries")
        code = self.phone.new_code()["code"]
        with mock.patch.object(self.phone.time, "monotonic", lambda t=time.monotonic(): t + 601):
            self.assertIsNone(self.phone.link(code, "me@example.com", ""), "too old")

    def test_remove_and_turn_off(self):
        self.studio._save_config({"hfToken": "keep me"})
        cookie = self.link()
        with open(self.studio.CONFIG_PATH) as f:
            saved = f.read()
        self.assertNotIn(cookie.split("=")[1], saved)
        self.assertIn("keep me", saved)
        self.assertNotIn("hash", json.dumps(self.phone.info()))
        self.phone.forget(self.phone.info()["devices"][0]["id"])
        self.assertEqual(self.ask("GET", "/status", cookie=cookie)[0], 401)
        self.assertFalse(self.phone.turn_off()["on"])
        self.assertEqual(self.serve, {})
        with self.assertRaises(OSError):
            self.ask("GET", "/")

    def test_tailscale(self):
        self.allowed = False
        self.assertEqual(self.phone.turn_on()["approve"], "https://login.tailscale.com/f/serve?node=abc")
        self.assertFalse(self.phone.info()["on"])
        self.allowed = True
        self.serve = {"TCP": {"18082": {}}, "Web": {"pc.tail.ts.net:18082": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3000"}}}}}
        with self.assertRaises(ValueError):
            self.phone.turn_on()
        self.phone.turn_off()
        self.assertTrue(self.serve, "someone else's setting stays")

    def test_chat(self):
        cookie = self.link()
        hello = [{"role": "user", "content": "Hello", "extra": 1}]
        status, said, _ = self.ask("POST", "/chat", {"model": "small", "messages": hello, "tools": ["x"]}, cookie)
        self.assertEqual((status, said.count(b"data:")), (200, 2))
        self.assertEqual(Engine.asked[-1], {"model": "small", "stream": True, "messages": [{"role": "user", "content": "Hello"}]})
        for body in ({"model": "gone", "messages": hello}, {"model": "small", "messages": []}, {"model": "small", "messages": [{"role": "system", "content": "x"}]}, {"model": ["x"], "messages": hello}):
            self.assertEqual(self.ask("POST", "/chat", body, cookie)[0], 400)

    def test_picture(self):
        cookie, app, sent = self.link(), self.phone.app, []
        self.assertEqual(self.ask("POST", "/picture", {"prompt": "a fox"}, cookie)[0], 400, "no settings yet")
        self.phone.save_template({"graph": GRAPH, "model": "m"})
        done = threading.Event()

        def progress(pid):
            return {"error": "", "done": done.is_set(), "nodeLabel": "Sampling", "step": 1, "maxSteps": 4, "images": [{"filename": "a.png", "subfolder": "", "type": "temp"}] if done.is_set() else []}
        with mock.patch.multiple(app, _check_comfy_http=lambda *a, **k: {}, comfy_generate=lambda b: sent.append(b["prompt"]) or {"promptId": "job-123456"},
                                 comfy_progress=progress), mock.patch.object(app.speedup, "unload_all") as unload:
            self.assertEqual(self.ask("POST", "/picture", {"prompt": 'a "fox"'}, cookie)[0], 200)
            self.assertEqual(self.ask("POST", "/picture", {"prompt": "again"}, cookie)[0], 400, "one at a time")
            job = self.until(cookie, lambda p: p["percent"] == 25)
            done.set()
            job = self.until(cookie, lambda p: p["state"] == "done")
        unload.assert_called_once()
        self.assertEqual(sent[0]["1"]["inputs"]["text"], 'a "fox", sharp')
        self.assertNotEqual(sent[0]["2"]["inputs"]["seed"], 1234567)
        with mock.patch.object(app, "comfy_save_output", return_value={"item": {"filename": "b.png", "subfolder": "", "type": "output"}}) as save:
            self.assertEqual(self.ask("POST", "/picture/keep", {"number": 0, "key": "old"}, cookie)[0], 400)
            for _ in range(2):
                self.assertEqual(self.ask("POST", "/picture/keep", {"number": 0, "key": job["key"]}, cookie)[0], 200)
            save.assert_called_once()

    def until(self, cookie, ready):
        for _ in range(100):
            p = json.loads(self.ask("GET", "/status", cookie=cookie)[1])["picture"]
            if ready(p):
                return p
            time.sleep(0.05)
        self.fail(f"still {p}")


if __name__ == "__main__":
    unittest.main()
