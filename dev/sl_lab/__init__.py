"""Dev only. Reloads its file on every run, so trying a change needs no restart."""
import importlib, json
from . import next as nxt


class SLNext(nxt.SLRelayTurbo):
    @classmethod
    def INPUT_TYPES(cls):
        t = nxt.SLRelayTurbo.INPUT_TYPES(); t["required"]["options"] = ("STRING", {"multiline": True, "default": "{}"}); return t
    CATEGORY = "SL Lab"

    def make(self, model, options="{}", **k):
        n = importlib.reload(nxt); n.options(json.loads(options)); return n.SLRelayTurbo().make(model, **k)


NODE_CLASS_MAPPINGS = {"SLNext": SLNext}
