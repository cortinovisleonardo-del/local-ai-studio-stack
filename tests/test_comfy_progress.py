"""Checks that a picture counts as finished once it is written, and that Turbo jobs use our prompt node.

Run: python tests/test_comfy_progress.py
"""
import time, unittest

from test_unsaved_outputs import load_studio

PICTURE = {"filename": "a.png", "subfolder": "", "type": "temp"}


def turbo_graph():
    return {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "x.safetensors"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "a fox", "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry", "clip": ["1", 1]}},     # nothing uses it
        "4": {"class_type": "SLRelayTurbo", "inputs": {"model": ["1", 0], "positive": ["2", 0], "width": 3840}},
        "5": {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "x"}},
    }


class ComfyProgress(unittest.TestCase):
    def setUp(self):
        self.studio = load_studio()
        self.nodes = {"SLQuickPreview", "SLQuickText"}
        self.sent, self.asked = None, []

        def comfy(method, path, body=None, timeout=None):
            self.asked.append(path)
            if path.startswith("/object_info/"):
                name = path.rsplit("/", 1)[1]
                return {name: {}} if name in self.nodes else {}
            if path == "/prompt":
                self.sent = body["prompt"]
                return {"prompt_id": "job-123456", "number": 1}
            return {}       # nothing in /history yet
        self.studio._comfy_json = comfy
        self.studio._ensure_comfy_ws = lambda port: "client"
        self.studio._effective_comfy_port = lambda *a, **k: 8188
        self.studio.comfy_state["ws_connected"] = True

    def event(self, kind, **data):
        self.studio._handle_comfy_ws_event({"type": kind, "data": {"prompt_id": "job-123456", **data}})

    def start(self, graph):
        self.studio.comfy_generate({"prompt": graph})
        self.event("execution_start")

    def progress(self):
        return self.studio.comfy_progress("job-123456")

    def test_done_as_soon_as_the_picture_is_written(self):
        self.start(turbo_graph())
        self.event("executing", node="4")
        self.assertFalse(self.progress()["done"])
        self.event("executed", node="5", output={"images": [PICTURE]})
        answer = self.progress()
        self.assertTrue(answer["done"])
        self.assertEqual(answer["images"][0]["filename"], "a.png")

    def test_waits_for_every_picture(self):
        graph = turbo_graph()
        graph["6"] = {"class_type": "SaveImage", "inputs": {"images": ["4", 0], "filename_prefix": "y"}}
        self.start(graph)
        self.event("executed", node="5", output={"images": [PICTURE]})
        self.assertFalse(self.progress()["done"])

    def test_other_outputs_wait_for_comfyui(self):
        graph = turbo_graph()
        graph["6"] = {"class_type": "SaveText", "inputs": {"text": "x"}}
        self.start(graph)
        self.event("executed", node="5", output={"images": [PICTURE]})
        self.assertFalse(self.progress()["done"])

    def test_comfyui_is_only_asked_now_and_then(self):
        self.start(turbo_graph())
        self.asked.clear()
        for _ in range(5):
            self.progress()
        self.assertEqual(len(self.asked), 1)
        self.studio.comfy_state["jobs"]["job-123456"]["historyAt"] = time.monotonic() - 10
        self.progress()
        self.assertEqual(len(self.asked), 2)

    def test_prompt_node(self):
        self.start(turbo_graph())
        self.assertEqual(self.sent["2"], {"class_type": "SLQuickText", "inputs": {"text": "a fox", "clip": ["1", 1]}})
        graph = turbo_graph()
        graph["4"]["class_type"] = "KSampler"
        self.start(graph)
        self.assertEqual(self.sent["2"]["class_type"], "CLIPTextEncode")
        self.nodes = {"SLQuickPreview"}     # an older ComfyUI that hasn't loaded the node yet
        self.start(turbo_graph())
        self.assertEqual(self.sent["2"]["class_type"], "CLIPTextEncode")


if __name__ == "__main__":
    unittest.main()
