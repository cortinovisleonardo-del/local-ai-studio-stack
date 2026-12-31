"""Voice in Chat. Run: python tests/test_voice_chat.py [folder]
It downloads the speech models (about 650 MB) into the folder, or into a temporary one, then lets the app's voice talk to its own ears."""
import array, base64, io, os, sys, tempfile, time, unittest, wave

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import voice_chat as v

BASE = sys.argv.pop(1) if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else None


def spoken(text, voice=0):
    """What `say` made, as 16 kHz sound."""
    with wave.open(io.BytesIO(v.say(text, voice))) as w:
        a, rate = array.array("h", w.readframes(w.getnframes())), w.getframerate()
    return array.array("h", (a[int(i * rate / v.RATE)] for i in range(int(len(a) * v.RATE / rate))))


def listen(sound):
    """Sends the sound in pieces of 0.1 s, as the page does."""
    out = [v.hear(base64.b64encode(sound[i:i + 1600].tobytes()).decode()) for i in range(0, len(sound), 1600)]
    return [r["final"] for r in out if r["final"]], out


def quiet(seconds):
    return array.array("h", bytes(int(seconds * v.RATE) * 2))


class Voice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)  # Windows keeps loaded libraries locked
        v.configure(BASE or cls.tmp.name)
        v.install()
        while v.status()["busy"]:
            time.sleep(0.5)
        assert v.status()["ready"], v.status()["error"]

    def setUp(self):
        v.start()

    def test_two_turns_in_two_languages(self):
        finals, out = listen(quiet(1) + spoken("What is the weather like in Rome today?") + quiet(1.2) + spoken("Che cosa vuoi cucinare stasera?", 3) + quiet(1.2))
        self.assertEqual([f.lower().rstrip("?.") for f in finals], ["what is the weather like in rome today", "che cosa vuoi cucinare stasera"])
        first = next(i for i, r in enumerate(out) if r["partial"])
        self.assertLess(first, 20, "words are there while the person still speaks, so a reply can be interrupted")

    def test_silence_says_nothing(self):
        finals, out = listen(quiet(4))
        self.assertEqual(finals, [])
        self.assertFalse(any(r["speaking"] or r["partial"] for r in out))
        self.assertLessEqual(len(v._load()["sound"]), v.KEEP)

    def test_bad_input(self):
        for bad in ("***", "YQ==", 5):
            self.assertRaises(ValueError, v.hear, bad)
        self.assertRaises(ValueError, v.say, "  ", 0)

    def test_stop_frees_the_models(self):
        v.stop()
        self.assertIsNone(v._models)
        v.start()


if __name__ == "__main__":
    unittest.main()
