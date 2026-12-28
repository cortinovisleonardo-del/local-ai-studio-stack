from .png import SLQuickPreview
from .relay import SLRelaySampler
from .text import SLQuickText
from .turbo import SLRelayTurbo

NODE_CLASS_MAPPINGS = {"SLRelaySampler": SLRelaySampler, "SLRelayTurbo": SLRelayTurbo, "SLQuickText": SLQuickText, "SLQuickPreview": SLQuickPreview}
NODE_DISPLAY_NAME_MAPPINGS = {
    "SLRelaySampler": "SL Relay Sampler",
    "SLRelayTurbo": "SL Relay Turbo (up to 4K)",
    "SLQuickText": "SL Quick Text",
    "SLQuickPreview": "SL Quick Preview",
}
