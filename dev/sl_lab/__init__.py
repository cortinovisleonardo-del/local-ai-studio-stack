"""Dev only. Reloads its files on every run, so trying a change needs no restart."""
import importlib, json
from . import lab, sight

class SLLab(lab.SLLab):
    def go(self, **k):
        return importlib.reload(lab).SLLab().go(**k)

class SLSight(sight.SLSight):
    def make(self, **k):
        return importlib.reload(sight).SLSight().make(**k)

NODE_CLASS_MAPPINGS = {"SLLab": SLLab, "SLSight": SLSight}
