"""Dev only. Reloads lab.py on every run, so trying a change needs no restart."""
import importlib, json
from . import lab

class SLLab(lab.SLLab):
    def go(self, **k):
        return importlib.reload(lab).SLLab().go(**k)

NODE_CLASS_MAPPINGS = {"SLLab": SLLab}
