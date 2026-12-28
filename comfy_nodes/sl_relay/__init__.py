from .png import SLQuickPreview
from .relay import SLRelaySampler
from .turbo import SLRelayTurbo

NODE_CLASS_MAPPINGS = {"SLRelaySampler": SLRelaySampler, "SLRelayTurbo": SLRelayTurbo, "SLQuickPreview": SLQuickPreview}
NODE_DISPLAY_NAME_MAPPINGS = {
    "SLRelaySampler": "SL Relay Sampler",
    "SLRelayTurbo": "SL Relay Turbo (up to 4K)",
    "SLQuickPreview": "SL Quick Preview",
}
