"""Reading web pages for Chat. Run: python tests/test_web_search.py [--online]
It installs ddgs into a temporary folder first. --online also asks the real search engines."""
import http.server, os, sys, tempfile, threading, unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import web_search as w

ONLINE = "--online" in sys.argv
if ONLINE:
    sys.argv.remove("--online")
PAGE = """<html><head><title>T</title><style>x{}</style></head><body><nav>Menu</nav><main><ul>%s</ul><h1>Caffè</h1><script>bad()</script>
<p>First <a href="/q">line</a>.</p><table><tr><td>a</td><td>b</td></tr></table><p>%s</p></main><footer>Legal</footer></body></html>""" % ('<li><a href="/x">Deutsch</a></li>' * 9, "word " * 60)


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        to = {"/moved": "/page", "/inside": "http://10.0.0.1/secret", "/file": "file:///etc/passwd", "/loop": "/loop"}.get(self.path)
        if to:
            self.send_response(302)
            self.send_header("Location", to)
            self.send_header("Content-Length", "0")
            return self.end_headers()
        body = PAGE.encode()
        self.send_response(404 if self.path == "/gone" else 200)
        self.send_header("Content-Type", "application/zip" if self.path == "/zip" else "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Reading(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["NO_PROXY"] = "127.0.0.1"
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)  # Windows keeps loaded libraries locked
        w.configure(cls.tmp.name)
        assert not w.ready()
        w.install()
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.tmp.cleanup()

    def read(self, path):
        with mock.patch.object(w, "_public", lambda host: host == "127.0.0.1"):  # only the test site counts as public
            return w.read(f"http://127.0.0.1:{self.server.server_port}{path}")

    def test_stays_off_this_pc_and_its_network(self):
        for host in ("localhost", "127.0.0.1", "2130706433", "0x7f.1", "::1", "::ffff:127.0.0.1", "192.168.1.1", "169.254.169.254", "no-such-name.invalid", "", None):
            with self.subTest(host):
                self.assertFalse(w._public(host))
        self.assertTrue(w._public("8.8.8.8"))

    def test_keeps_the_text_and_drops_the_rest(self):
        page = self.read("/moved")
        self.assertTrue(page["url"].endswith("/page"))
        self.assertTrue(page["text"].startswith("Caffè\nFirst line.\na | b"), page["text"][:80])
        for word in ("Menu", "Deutsch", "bad()", "Legal"):
            self.assertNotIn(word, page["text"])

    def test_refuses(self):
        for path in ("/inside", "/file", "/loop", "/gone", "/zip"):
            with self.subTest(path), self.assertRaises(ValueError):
                self.read(path)

    @unittest.skipUnless(ONLINE, "needs the internet")
    def test_real_search(self):
        found = w.search("Eiffel Tower height")["results"]
        print([r["url"] for r in found])
        self.assertTrue(found)


if __name__ == "__main__":
    unittest.main()
