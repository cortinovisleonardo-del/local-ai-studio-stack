"""Checks the Coding tab's files, Git and commands on a real folder.

Run: python tests/test_coding_files.py
"""
import json, os, subprocess, sys, tempfile, time, unittest

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
from test_unsaved_outputs import load_studio

studio = load_studio()


class CodingFiles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = os.path.join(os.path.realpath(self.tmp.name), "project")
        os.makedirs(self.root)
        studio.CONFIG_PATH = os.path.join(self.tmp.name, "studio-config.json")
        studio.code_set_workspace(self.root)

    def raw(self, name, data=None):
        path = os.path.join(self.root, name)
        if data is None:
            with open(path, "rb") as f:
                return f.read()
        with open(path, "wb") as f:
            f.write(data)

    def git(self, *args):
        subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args], cwd=self.root, check=True, capture_output=True)

    def test_saving_keeps_windows_line_breaks(self):
        self.raw("a.txt", b"one\r\ntwo\r\n")
        self.assertEqual(studio.code_read_file("a.txt")["content"], "one\ntwo\n")
        studio.code_write_file("a.txt", "one\n2\n")
        self.assertEqual(self.raw("a.txt"), b"one\r\n2\r\n")
        self.raw("b.txt", b"one\ntwo\n")
        studio.code_write_file("b.txt", "one\n2\n")
        self.assertEqual(self.raw("b.txt"), b"one\n2\n")

    def test_the_agent_starts_on_the_local_model_and_passes_events_on_once(self):
        self.raw("fake_pi.py", b"""import json, sys
say = lambda **r: print(json.dumps(r), flush=True)
for line in sys.stdin:
    r = json.loads(line)
    if r["type"] == "set_model":
        say(type="response", command="set_model", success=r["modelId"] == "mine", error="Model not found")
    if r["type"] == "prompt":
        say(type="turn_start")
        say(type="message_update", assistantMessageEvent={"type": "text_delta", "delta": r["message"]})
        say(type="agent_settled")
""")
        popen, which = subprocess.Popen, studio.shutil.which
        self.addCleanup(setattr, subprocess, "Popen", popen)
        self.addCleanup(setattr, studio.shutil, "which", which)
        self.addCleanup(studio.code_pi_stop)
        studio.shutil.which = lambda name, path=None: name
        subprocess.Popen = lambda args, **kw: popen([sys.executable, os.path.join(self.root, "fake_pi.py")] if args[0] == "pi" else args, **kw)

        with self.assertRaisesRegex(RuntimeError, "Model not found"):
            studio.code_pi_start("other")
        run = studio.code_pi_start("mine")
        with self.assertRaisesRegex(ValueError, "Unknown agent command"):
            studio.code_pi_send(run["id"], {"type": "bash", "command": "dir"})
        studio.code_pi_send(run["id"], {"type": "prompt", "message": "hi"})
        seen, after = [], run["next"]
        while not seen or seen[-1]["type"] != "agent_settled":
            got = studio.code_pi_events(run["id"], after)
            seen, after = seen + got["events"], got["next"]
        self.assertEqual(seen, [{"type": "text_delta", "delta": "hi"}, {"type": "agent_settled"}])
        self.assertEqual(studio.code_pi_events(run["id"], after, 0)["events"], [])
        studio.code_pi_stop()
        with self.assertRaisesRegex(ValueError, "restarted"):
            studio.code_pi_events(run["id"], after)

    def test_rewind_takes_back_the_agents_changes_and_keeps_changes_by_hand(self):
        old = "".join(f"line {i}\n" for i in range(20))
        one = old.replace("line 5\n", "agent 5\nagent extra\n")
        two = one.replace("line 12", "agent 12")
        edits = [{"path": "a.txt", "before": old, "after": one}, {"path": "a.txt", "before": one, "after": two}]
        rewind = lambda e: studio.code_rewind(self.root, e)
        crlf = lambda s: s.replace("\n", "\r\n").encode()

        self.raw("a.txt", crlf("mine\n" + two.replace("line 18", "my 18").replace("line 9\n", "")))
        mine = "mine\n" + old.replace("line 18", "my 18").replace("line 9\n", "")
        result = rewind(edits)
        self.assertEqual((self.raw("a.txt"), result["kept"]), (crlf(mine), []))
        # Undo is the same call with the result
        rewind(result["changed"])
        self.assertIn(b"agent 12", self.raw("a.txt"))
        rewind(edits[1:])
        self.assertEqual(self.raw("a.txt").count(b"agent"), 2)
        self.assertIn(b"my 18", self.raw("a.txt"))

        # The same lines, or lines right next to them: the whole file stays, even though the other change could go back
        for by_hand in ("agent 12 and me", "agent 12\nmy new line"):
            self.raw("a.txt", two.replace("agent 12", by_hand).encode())
            result = rewind(edits)
            self.assertEqual((result["changed"], result["kept"][0]["path"]), ([], "a.txt"))
            self.assertEqual(self.raw("a.txt"), two.replace("agent 12", by_hand).encode())

        # Already back, not recorded, deleted by hand, another project
        self.raw("a.txt", old.encode())
        self.assertEqual(rewind(edits), {"changed": [], "kept": []})
        self.assertEqual(len(rewind([{"path": "a.txt", "before": "x", "lost": True}])["kept"]), 1)
        os.remove(os.path.join(self.root, "a.txt"))
        self.assertEqual(len(rewind(edits)["kept"]), 1)
        self.assertFalse(os.path.exists(os.path.join(self.root, "a.txt")))
        with self.assertRaisesRegex(ValueError, "another project"):
            studio.code_rewind(os.path.dirname(self.root), edits)
        with self.assertRaisesRegex(ValueError, "escapes"):
            rewind([{"path": "../x", "before": None, "after": "x"}])

    def test_rewind_removes_a_new_file_only_while_it_is_the_agents(self):
        edit = [{"path": "new.txt", "before": None, "after": "agent\n"}]
        self.raw("new.txt", b"agent\nme\n")
        self.assertEqual(len(studio.code_rewind(self.root, edit)["kept"]), 1)
        self.assertEqual(self.raw("new.txt"), b"agent\nme\n")
        self.raw("new.txt", b"agent\n")
        result = studio.code_rewind(self.root, edit)
        self.assertFalse(os.path.exists(os.path.join(self.root, "new.txt")))
        studio.code_rewind(self.root, result["changed"])
        self.assertEqual(self.raw("new.txt"), b"agent\n")

    def test_saving_keeps_an_older_encoding(self):
        self.raw("a.txt", "café".encode("cp1252"))
        self.assertEqual(studio.code_read_file("a.txt")["content"], "café")
        studio.code_write_file("a.txt", "café!")
        self.assertEqual(self.raw("a.txt"), "café!".encode("cp1252"))
        studio.code_write_file("a.txt", "日本")  # doesn't fit the old encoding
        self.assertEqual(self.raw("a.txt"), "日本".encode())

    def test_new_file_never_replaces_one(self):
        self.raw("a.txt", b"keep")
        with self.assertRaises(ValueError):
            studio.code_write_file("a.txt", "", create=True)
        self.assertEqual(self.raw("a.txt"), b"keep")
        studio.code_write_file("sub/new.txt", "x", create=True)
        self.assertEqual(self.raw("sub/new.txt"), b"x")

    def test_paths_stay_in_the_project(self):
        for bad in ("../x", "/etc/passwd", "C:\\x", "a/../../x", ""):
            with self.assertRaises(ValueError):
                studio.code_write_file(bad, "x")

    def test_git_names_renames_and_partly_staged_files(self):
        self.git("init", "-b", "main")
        self.raw("old name.txt", b"same text here\n" * 5)
        self.raw("both.txt", b"1\n")
        self.git("add", "-A")
        self.git("commit", "-m", "first")
        self.git("mv", "old name.txt", "né w.txt")
        self.raw("both.txt", b"2\n")
        self.git("add", "both.txt")
        self.raw("both.txt", b"3\n")
        self.raw("ñ.txt", b"x")
        st = studio.code_git_status()
        files = {f["path"]: f for f in st["files"]}
        self.assertEqual(st["branch"], "main")
        self.assertEqual(files["né w.txt"]["from"], "old name.txt")
        self.assertEqual((files["both.txt"]["staged"], files["both.txt"]["unstaged"]), (True, True))
        self.assertFalse(files["ñ.txt"]["staged"])
        self.assertEqual(len(files), 3)

    def test_commands_do_not_wait_for_typing_and_old_ones_are_dropped(self):
        def run(cmd):
            jid = studio.code_exec_start(cmd)["id"]
            for _ in range(200):
                job = studio.code_exec_poll(jid)
                if job["state"] != "running":
                    return job
                time.sleep(0.02)
            self.fail(f"{cmd} is still running")
        self.assertEqual(run(f'"{sys.executable}" -c "import sys; print(repr(sys.stdin.read()))"')["output"].strip(), "''")
        for _ in range(14):
            run("echo hi")
        self.assertLessEqual(len(studio.code_exec_jobs), 11)

    def test_a_damaged_settings_file_is_kept(self):
        with open(studio.CONFIG_PATH, "w") as f:
            f.write('{"hfToken": "hf_x",')
        self.assertEqual(studio._load_config(), {})
        with open(studio.CONFIG_PATH + ".unreadable") as f:
            self.assertIn("hf_x", f.read())
        with open(studio.CONFIG_PATH, "w", encoding="utf-8-sig") as f:
            json.dump({"hfToken": "hf_x"}, f)
        self.assertEqual(studio._load_config()["hfToken"], "hf_x")


if __name__ == "__main__":
    unittest.main()
