from .nodes import SLScoutEngine

NODE_CLASS_MAPPINGS = {"SLScoutEngine": SLScoutEngine}
NODE_DISPLAY_NAME_MAPPINGS = {"SLScoutEngine": "SL Scout Engine"}

from .dev_record import SLScoutRecord  # dev branch only
NODE_CLASS_MAPPINGS["SLScoutRecord"] = SLScoutRecord
