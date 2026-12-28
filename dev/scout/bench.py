"""Dev bench: python bench.py jobs.json  -> times every job through ComfyUI's API."""
import json, sys, time, urllib.request, uuid
H = "http://127.0.0.1:8188"
def call(p, d=None):
    r = urllib.request.Request(H + p, data=json.dumps(d).encode() if d is not None else None, headers={"Content-Type": "application/json"})
    b = urllib.request.urlopen(r, timeout=60).read()
    return json.loads(b) if b else None
SETS = {
 "anima": dict(ckpt="MiaoMiao Anime reality Ani1.1.safetensors", te="anima_baseV10_txt.safetensors", type="stable_diffusion", vae="qwen_image_vae.safetensors"),
 "moss": dict(ckpt="MiaoMiao RealSkin MOSS SFT 1.0 INT8.safetensors", te="qwen3.5_9b_w4a8_gptq.safetensors", type="moss_image", vae="flux2-vae_small.safetensors"),
}
PROMPTS = {
 "girl": "masterpiece, best quality, 1girl, solo, silver hair, blue eyes, ornate winter coat with embroidered patterns, holding a glowing lantern, snowy village street at night, detailed background, looking at viewer",
 "city": "a rainy neon city street at night seen from above, dense shop signs, reflections on wet asphalt, crowds with umbrellas, intricate detail, cinematic lighting",
 "apple": "a green apple on a wooden table, soft daylight, photo, visible wood grain",
 "fox": "a red fox sleeping in a field of wild flowers, detailed fur, morning mist, mountains in the background, painterly illustration",
 "portrait": "close-up portrait of an old fisherman with a grey beard, knitted sweater, harbor behind him, natural light, photo",
 "sign": "a small bakery storefront with a wooden sign that reads \"FRESH BREAD\", flower boxes, bicycle leaning on the wall, sunny morning",
}
NEG = "worst quality, low quality, blurry, bad anatomy, watermark"
def graph(j):
    s = SETS[j["set"]]; w = j.get("w", 1024); h = j.get("h", 1024)
    g = {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": s["ckpt"]}},
         "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": s["te"], "type": s["type"]}},
         "3": {"class_type": "VAELoader", "inputs": {"vae_name": s["vae"]}},
         "4": {"class_type": "CLIPTextEncode", "inputs": {"text": PROMPTS[j["prompt"]], "clip": ["2", 0]}},
         "5": {"class_type": "CLIPTextEncode", "inputs": {"text": NEG, "clip": ["2", 0]}},
         "6": {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
         "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["3", 0]}},
         "10": {"class_type": "SaveImage", "inputs": {"images": ["9", 0], "filename_prefix": "sl_scout_dev/" + j["name"]}}}
    m = ["1", 0]
    if j.get("lora"):
        g["11"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": m, "lora_name": j["lora"], "strength_model": j.get("lora_w", 1.0)}}; m = ["11", 0]
    if j.get("shift"):
        g["12"] = {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": m, "shift": j["shift"]}}; m = ["12", 0]
    if j.get("scout"):
        g["13"] = {"class_type": "SLScoutEngine", "inputs": {"model": m, "quality": 0.5, **j["scout"]}}; m = ["13", 0]
    if j.get("easy"):
        g["14"] = {"class_type": "EasyCache", "inputs": {"model": m, "reuse_threshold": j["easy"], "start_percent": 0.15, "end_percent": 0.95, "verbose": False}}; m = ["14", 0]
    if j.get("record"):
        g["15"] = {"class_type": "SLScoutRecord", "inputs": {"model": m, "name": j["name"], "scales": j["record"]}}; m = ["15", 0]
    g["8"] = {"class_type": "KSampler", "inputs": {"model": m, "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0], "seed": j.get("seed", 42),
              "steps": j.get("steps", 20), "cfg": j.get("cfg", 4.0), "sampler_name": j.get("sampler", "euler"), "scheduler": j.get("sched", "simple"), "denoise": 1.0}}
    if j.get("relay"):
        r = dict(j["relay"]); lora = r.pop("lora", None); shift = r.pop("shift", None); k = g["8"]["inputs"]; k.pop("denoise")
        base = k["model"]
        if lora:
            g["16"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": base, "lora_name": lora, "strength_model": 1.0}}; k["finish_model"] = ["16", 0]
            if shift:
                g["17"] = {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["16", 0], "shift": shift}}; k["finish_model"] = ["17", 0]
        k.update(r); g["8"]["class_type"] = "SLRelaySampler"
    return g
def run(j):
    t = time.time(); r = call("/prompt", {"prompt": graph(j), "client_id": uuid.uuid4().hex}); pid = r["prompt_id"]
    while True:
        h = call("/history/" + pid)
        if h and pid in h:
            h = h[pid]; break
        time.sleep(0.2)
    st = h["status"]; msgs = {k: v.get("timestamp") for k, v in st["messages"]}
    if st["status_str"] != "success":
        return dict(name=j["name"], error=[v.get("exception_message", "") + " @" + str(v.get("node_type")) for k, v in st["messages"] if k == "execution_error"])
    f = [i["filename"] for o in h["outputs"].values() for i in o.get("images", [])]
    return dict(name=j["name"], seconds=round((msgs["execution_success"] - msgs["execution_start"]) / 1000, 2), files=f)
if __name__ == "__main__":
    for j in json.load(open(sys.argv[1], encoding="utf-8")):
        print(json.dumps(run(j)), flush=True)
