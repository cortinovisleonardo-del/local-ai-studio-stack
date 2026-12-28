"""Dev bench: python bench.py jobs.json  -> times every job through ComfyUI's API."""
import json, sys, time, urllib.request, uuid
H = "http://127.0.0.1:8188"
def call(p, d=None):
    r = urllib.request.Request(H + p, data=json.dumps(d).encode() if d is not None else None, headers={"Content-Type": "application/json"})
    b = urllib.request.urlopen(r, timeout=60).read()
    return json.loads(b) if b else None
SETS = {
 "anima": dict(ckpt="MiaoMiao Anime reality Ani1.1.safetensors", te="anima_baseV10_txt.safetensors", type="stable_diffusion", vae="qwen_image_vae.safetensors", cfg=4.5, sched="normal", steps=28),
 "wai": dict(ckpt="WAI-SemiRealAnime-IL-v1.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "real": dict(ckpt="miaomiaoRealskin_epsV14.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "pixelv": dict(ckpt="MiaoMiao Pixel_V-Pred_1.1_FP16.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "pall": dict(ckpt="palladium_v4.safetensors", te="anima_baseV10_txt.safetensors", type="stable_diffusion", vae="qwen_image_vae.safetensors", cfg=4.5, sched="normal", steps=28),
 "delu": dict(ckpt="delustious_v40.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "dream": dict(ckpt="3D Dreams V1.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "color": dict(ckpt="MiaoMiao Harem _Anime_Coloring_2.0.safetensors", te="anima_baseV10_txt.safetensors", type="stable_diffusion", vae="qwen_image_vae.safetensors", cfg=4.5, sched="normal", steps=28),
 "t25": dict(ckpt="25th Test.safetensors_00001_.safetensors", te="anima_baseV10_txt.safetensors", type="stable_diffusion", vae="qwen_image_vae.safetensors", cfg=4.5, sched="normal", steps=28),
 "anim8": dict(ckpt="anim8Draw_v70f.fp16.safetensors", builtin=True, cfg=5.5, steps=28, sampler="euler_ancestral", sched="karras", skip=2),
 "krea": dict(unet="krea2_turbo_nvfp4.safetensors", te="qwen3vl_4b_fp8_scaled.safetensors", type="krea2", vae="qwen_image_vae.safetensors", cfg=1.0, steps=8),
 "moss": dict(ckpt="MiaoMiao RealSkin MOSS SFT 1.0 INT8.safetensors", te="qwen3.5_9b_w4a8_gptq.safetensors", type="moss_image", vae="flux2-vae_small.safetensors"),
}
Q = "masterpiece, best quality, "
PROMPTS = {
 "dance": Q + "1girl, solo, full body, ballet dancer mid leap on a stage, white tutu, long legs, arms spread, spotlight, dust in the light",
 "sit": Q + "1girl, solo, full body, sitting on a windowsill reading a book, knees up, barefoot, both hands on the book, oversized sweater, long brown hair, morning light, potted plants",
 "duo": Q + "1boy, 1girl, couple walking hand in hand on a beach at sunset, full body, wind in hair, summer clothes, footprints in the sand",
 "knight": Q + "1boy, solo, full body, knight in ornate silver armor holding a longsword with both hands, castle courtyard, banners, overcast sky",
 "hands": Q + "1girl, solo, upper body, playing the violin, fingers on the strings, elegant black dress, concert hall, warm light",
 "wave": Q + "1girl, solo, smiling, waving at viewer with open palm, short black hair, denim jacket, busy city street, daytime",
 "tiger": Q + "a tiger walking through shallow water toward the viewer, jungle, reflections, detailed fur, splashes",
 "castle": Q + "scenery, no humans, a huge gothic castle on a cliff above the sea, waterfalls, birds, dramatic clouds, sunset, intricate architecture",
 "autumn": "masterpiece, best quality, 1girl, solo, red hair, green eyes, ornate autumn coat with embroidered patterns, holding a glowing lantern, forest path at sunset, falling orange leaves, detailed background, looking at viewer",
 "roses": "masterpiece, best quality, 1girl, solo, silver hair, blue eyes, ornate winter coat with embroidered patterns, holding a bouquet of red roses, snowy village street at night, detailed background, looking at viewer",
 "girl": "masterpiece, best quality, 1girl, solo, silver hair, blue eyes, ornate winter coat with embroidered patterns, holding a glowing lantern, snowy village street at night, detailed background, looking at viewer",
 "city": "a rainy neon city street at night seen from above, dense shop signs, reflections on wet asphalt, crowds with umbrellas, intricate detail, cinematic lighting",
 "apple": "a green apple on a wooden table, soft daylight, photo, visible wood grain",
 "fox": "a red fox sleeping in a field of wild flowers, detailed fur, morning mist, mountains in the background, painterly illustration",
 "portrait": "close-up portrait of an old fisherman with a grey beard, knitted sweater, harbor behind him, natural light, photo",
 "sign": "a small bakery storefront with a wooden sign that reads \"FRESH BREAD\", flower boxes, bicycle leaning on the wall, sunny morning",
}
NEG = "worst quality, low quality, blurry, bad anatomy, watermark"
def graph(j):
    s = SETS[j["set"]]
    g = {"1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": s.get("ckpt")}}}
    if s.get("unet"):
        g["1"] = {"class_type": "UNETLoader", "inputs": {"unet_name": s["unet"], "weight_dtype": "default"}}
    clip, vae, net = ["1", 1], ["1", 2], ["1", 0]
    for i, (name, strength) in enumerate(j.get("lora", [])):
        g["4%d" % i] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": net, "lora_name": name, "strength_model": strength}}; net = ["4%d" % i, 0]
    if not s.get("builtin"):
        g["2"] = {"class_type": "CLIPLoader", "inputs": {"clip_name": s["te"], "type": s["type"]}}; clip = ["2", 0]
        g["3"] = {"class_type": "VAELoader", "inputs": {"vae_name": s["vae"]}}; vae = ["3", 0]
    if s.get("skip"):
        g["11"] = {"class_type": "CLIPSetLastLayer", "inputs": {"clip": clip, "stop_at_clip_layer": -s["skip"]}}; clip = ["11", 0]
    g["4"] = {"class_type": "CLIPTextEncode", "inputs": {"text": PROMPTS[j["prompt"]], "clip": clip}}
    g["5"] = {"class_type": "CLIPTextEncode", "inputs": {"text": NEG, "clip": clip}}
    g["6"] = {"class_type": "EmptyLatentImage", "inputs": {"width": j.get("w", 1024), "height": j.get("h", 1024), "batch_size": j.get("batch", 1)}}
    if j.get("src"):
        g["20"] = {"class_type": "LoadImage", "inputs": {"image": "sl_scout_dev/%s_00001_.png [output]" % j["src"]}}; px = ["20", 0]
        if j.get("up"):
            g["21"] = {"class_type": "ImageScale", "inputs": {"image": px, "upscale_method": "lanczos", "width": j["w"], "height": j["h"], "crop": "disabled"}}; px = ["21", 0]
        g["6"] = {"class_type": "VAEEncode", "inputs": {"pixels": px, "vae": vae}}
        if j.get("mask"):
            x, y, mw, mh = j["mask"]
            solid = lambda val, w, h: {"class_type": "SolidMask", "inputs": {"value": val, "width": w, "height": h}}
            g["22"], g["23"] = solid(0.0, j.get("w", 1024), j.get("h", 1024)), solid(1.0, mw, mh)
            g["24"] = {"class_type": "MaskComposite", "inputs": {"destination": ["22", 0], "source": ["23", 0], "x": x, "y": y, "operation": "add"}}
            g["6"] = {"class_type": "VAEEncodeForInpaint", "inputs": {"pixels": px, "vae": vae, "mask": ["24", 0], "grow_mask_by": 6}}
            if j.get("keep"):     # keep the old picture under the mask instead of grey
                g["25"] = {"class_type": "VAEEncode", "inputs": {"pixels": px, "vae": vae}}
                g["6"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["25", 0], "mask": ["24", 0]}}
    v = lambda k, d: j.get(k, s.get(k, d))
    k = {"model": net, "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0], "seed": j.get("seed", 42),
         "steps": v("steps", 28), "cfg": v("cfg", 4.0), "sampler_name": v("sampler", "euler"), "scheduler": v("sched", "simple")}
    k["denoise"] = j.get("denoise", 1.0)
    if j.get("fast"):
        g["8"] = {"class_type": "SLRelaySampler", "inputs": k}
    else:
        g["8"] = {"class_type": "KSampler", "inputs": k}
    if j.get("vae"):
        g["3"] = {"class_type": "VAELoader", "inputs": {"vae_name": j["vae"]}}; vae = ["3", 0]
    g["9"] = {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": vae}}
    if j.get("plan"):
        plan = {"name": j["name"], "w": j.get("w", 3840), "h": j.get("h", 2160), "seed": j.get("seed", 42), "cfg": v("cfg", 4.0), "sched": v("sched", "simple"), **j["plan"]}
        g["9"] = {"class_type": "SLLab", "inputs": {"model": net, "positive": ["4", 0], "negative": ["5", 0], "vae": vae, "plan": json.dumps(plan)}}
        del g["8"], g["6"]
    img = ["9", 0]
    if j.get("gan"):
        g["30"] = {"class_type": "UpscaleModelLoader", "inputs": {"model_name": j["gan"]}}
        g["31"] = {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["30", 0], "image": img}}
        g["32"] = {"class_type": "ImageScale", "inputs": {"image": ["31", 0], "upscale_method": "lanczos", "width": j["to"][0], "height": j["to"][1], "crop": "disabled"}}; img = ["32", 0]
    g["10"] = {"class_type": "SaveImage", "inputs": {"images": img, "filename_prefix": ("sl_scout_dev/small/" if j.get("plan", {}).get("png") else "sl_scout_dev/") + j["name"]}}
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
