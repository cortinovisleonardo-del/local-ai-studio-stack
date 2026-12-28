from .nodes import SLScoutEngine
from .relay import SLRelaySampler

NODE_CLASS_MAPPINGS = {"SLScoutEngine": SLScoutEngine, "SLRelaySampler": SLRelaySampler}
NODE_DISPLAY_NAME_MAPPINGS = {"SLScoutEngine": "SL Scout Engine", "SLRelaySampler": "SL Relay Sampler"}

from .dev_record import SLScoutRecord  # dev branch only
NODE_CLASS_MAPPINGS["SLScoutRecord"] = SLScoutRecord
