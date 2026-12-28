"""Dev only. Reloads its files on every run, so trying a change needs no restart."""
import importlib, json
from . import lab, sight

class SLLab(lab.SLLab):
    def go(self, **k):
        return importlib.reload(lab).SLLab().go(**k)

class SLSight(sight.SLSight):
    def make(self, **k):
        return importlib.reload(sight).SLSight().make(**k)

class SLText:
    @classmethod
    def INPUT_TYPES(cls): return {"required": {"clip": ("CLIP",), "text": ("STRING", {"multiline": True}), "options": ("STRING", {"default": "{}"})}}
    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "go"
    CATEGORY = "SL Lab"
    def go(self, **k): return (importlib.reload(sight).bench(**k),)

NODE_CLASS_MAPPINGS = {"SLLab": SLLab, "SLSight": SLSight, "SLText": SLText}
