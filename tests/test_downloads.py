"""Checks model downloads: a dropped connection and retrying a failed Hugging Face file.

Run: python tests/test_downloads.py
"""
import http.server, os, sys, tempfile, threading, unittest

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
from test_unsaved_outputs import load_studio

studio = load_studio()
DATA = bytes(range(256)) * 4000


class Server(http.server.BaseHTTPRequestHandler):
    drop = True

    def log_message(self, *a):
        pass

    def do_GET(self):
        start = int((self.headers.get("Range") or "bytes=0-")[6:].split("-")[0])
        self.send_response(206 if start else 200)
        self.send_header("Content-Length", str(len(DATA) - start))
        self.end_headers()
        self.wfile.write(DATA[start:start + 100_000] if Server.drop else DATA[start:])


class Downloads(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Server)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        self.url = f"http://127.0.0.1:{srv.server_port}/f.gguf"
        studio._get_token = lambda name: ""

    def test_a_dropped_connection_is_not_a_finished_file(self):
        part = os.path.join(self.dir, "f.gguf.part")
        job = {"state": "downloading"}
        Server.drop = True
        with self.assertRaisesRegex(RuntimeError, "resume"):
            studio.download_urllib(job, self.url, part, 0, len(DATA))
        self.assertEqual(os.path.getsize(part), 100_000)
        Server.drop = False
        self.assertTrue(studio.download_urllib(job, self.url, part, 0, len(DATA)))
        with open(part, "rb") as f:
            self.assertEqual(f.read(), DATA)

    def test_a_failed_hugging_face_download_can_be_retried(self):
        started = []
        studio.MODELS, studio.DOWNLOAD_JOBS_PATH = self.dir, os.path.join(self.dir, "jobs.json")
        studio.A.base = self.dir
        studio.download = lambda job, repo, files: started.append(files)
        files = [{"path": "f.gguf", "size": 10, "sha": "a" * 64}]
        job = studio._start_hf_repo_download({"repo": "someone/model", "files": files})
        job["state"] = "error"
        self.assertEqual(studio._retry_download_job(job["id"])["state"], "downloading")
        for _ in range(100):
            if len(started) == 2:
                break
            threading.Event().wait(.01)
        self.assertEqual(started, [files, files])


if __name__ == "__main__":
    unittest.main()
