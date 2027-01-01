(() => {
  const isNode = typeof module !== "undefined" && module.exports;

  const CORE_COMFY_CATEGORIES = [
    "checkpoints",
    "loras",
    "vae",
    "controlnet",
    "upscale_models",
    "ultralytics",
    "sams",
    "embeddings",
    "diffusion_models",
    "clip_vision",
    "text_encoders",
    "animatediff_models",
  ];

  const COMFY_CATEGORY_SPECS = {
    all: {
      label: "All models",
      short: "Featured",
      source: "civitai",
      civitai: { type: "Checkpoint", sort: "Most Downloaded", period: "Month" },
      hf: { q: "sdxl safetensors", sort: "downloads" },
      tip: "Pick a category chip above for targeted VRAM-matched recommendations, or start with a checkpoint below.",
      pcRecs: [
        { title: "Juggernaut XL (Lightning / FP8)", query: "Juggernaut XL", source: "civitai", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Versatile photoreal & cinematic all-rounder; 4–6 step Lightning works cleanly on 6–8 GB GPUs." },
        { title: "Illustrious XL / NoobAI", query: "Illustrious XL", source: "civitai", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Sharp anime & stylized illustration base with strong prompt adherence and Danbooru tag support." },
        { title: "Z-Image-Turbo (6B) / FLUX.2 Klein (4B)", query: "Z-Image-Turbo", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Ultra-fast 4–8 step next-gen DiTs with crisp bilingual text and clean realism on 6–12 GB GPUs." },
        { title: "Flux.1 Dev / Klein (FP8 / GGUF)", query: "FLUX.1 dev fp8", source: "hf", minVramGB: 8, tiers: ["mid", "high"], reason: "Top typography and natural-language realism; use Q4/FP8 builds on 8–12 GB GPUs." },
      ],
    },
    checkpoints: {
      label: "Checkpoints",
      short: "Checkpoints",
      source: "civitai",
      civitai: { type: "Checkpoint", sort: "Most Downloaded", period: "Month" },
      hf: { q: "illustrious checkpoint safetensors", sort: "downloads" },
      tip: "Checkpoints define your base art style & resolution. Match LoRAs, ControlNets, and prompt style to your checkpoint family (SDXL, Illustrious, Pony, FLUX.2 Klein, Z-Image, or Qwen-Image).",
      pcRecs: [
        { title: "DreamShaper 8 (SD 1.5)", query: "DreamShaper 8", source: "civitai", minVramGB: 4, tiers: ["low"], reason: "Fast 512px/768px generations in under 4 GB VRAM; great for AnimateDiff too." },
        { title: "Z-Image-Turbo (6B FP8 / Q4)", query: "Comfy-Org z_image_turbo", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Renders sharp photography & typography in 8 steps at CFG 1.0 using Qwen-3 4B + ae.safetensors." },
        { title: "FLUX.2 Klein (4B / 9B FP8)", query: "Comfy-Org flux2-klein", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "4-step distilled FLUX.2 generation with compact VRAM footprint and clean prompt following." },
        { title: "Juggernaut XL Ragnarok / v9", query: "Juggernaut XL", source: "civitai", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Clean photoreal & semi-real 1024px standard (~6.5 GB) — sweet spot for 8 GB+ VRAM." },
        { title: "Illustrious XL / WAI-NSFW-illustrious", query: "WAI Illustrious", source: "civitai", minVramGB: 6, tiers: ["mid", "high"], reason: "Crisp anime & character detail with native Danbooru tag understanding." },
        { title: "Qwen-Image / Qwen-Image-Edit (FP8 / GGUF)", query: "Comfy-Org Qwen-Image", source: "hf", minVramGB: 10, tiers: ["mid", "high"], reason: "Flagship layout & instruction editing architecture; use FP8/Q4 GGUF on 10–16 GB GPUs." },
        { title: "ACE-Step 1.5 Turbo AIO (Music)", query: "ACE-Step 1.5 ace_step_1.5_turbo_aio", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Generates full local songs with vocals, lyrics, and BPM control inside ComfyUI (<4 GB VRAM)." },
      ],
    },
    loras: {
      label: "LoRAs",
      short: "LoRAs",
      source: "civitai",
      civitai: { type: "LORA", sort: "Most Downloaded", period: "Month" },
      hf: { q: "sdxl lora safetensors", sort: "downloads" },
      tip: "LoRAs add styles, characters, or lighting (~50–400 MB, almost zero extra VRAM). Keep weights at 0.6–0.85 and include any trigger words.",
      pcRecs: [
        { title: "DMD2 / PCM 4-Step Speed LoRA (SDXL)", query: "DMD2 SDXL 4step", source: "hf", minVramGB: 4, tiers: ["low", "mid"], reason: "Cuts SDXL generation from 25 steps down to 4–8 steps — huge speedup on 4–8 GB GPUs." },
        { title: "Add Detail / Detail Tweaker XL", query: "Detail Tweaker XL", source: "civitai", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Boosts texture, fabric & skin micro-detail at weight 0.4–0.7 without changing your checkpoint." },
        { title: "Flat Color / Lineart & Lighting Style LoRAs", query: "Lighting LoRA XL", source: "civitai", minVramGB: 4, tiers: ["mid", "high"], reason: "Dramatic rim lighting & film look with minimal VRAM overhead." },
      ],
    },
    vae: {
      label: "VAEs",
      short: "VAEs",
      source: "hybrid",
      civitai: { type: "VAE", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "sdxl vae", sort: "downloads" },
      tip: "Most checkpoints already bake in a VAE. Add an external VAE only for washed-out colors, black NaN outputs (use fp16-fix for SDXL), or separate Wan/LTX video pipelines.",
      pcRecs: [
        { title: "sdxl_vae.safetensors (madebyollin fp16-fix)", query: "sdxl-vae-fp16-fix", source: "hf", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Fixes SDXL black/NaN outputs in FP16 with lower VRAM use than BF16." },
        { title: "vae-ft-mse-840000-ema (SD 1.5)", query: "vae-ft-mse-840000", source: "hf", minVramGB: 2, tiers: ["low", "mid"], reason: "Cleanest eyes, skin & contrast for SD 1.5 checkpoints and AnimateDiff." },
        { title: "Wan 2.1 / Flux ae.safetensors VAE", query: "wan_2.1_vae", source: "hf", minVramGB: 6, tiers: ["mid", "high"], reason: "Required companion decoder for Wan 2.1/2.2 video diffusion & Flux workflows." },
      ],
    },
    controlnet: {
      label: "ControlNet",
      short: "ControlNet",
      source: "hybrid",
      civitai: { type: "Controlnet", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "controlnet sdxl", sort: "downloads" },
      tip: "ControlNet guides pose, depth, or edges from a reference image. An All-in-One ProMax Union model replaces 6 separate ControlNets (~1.5–2.5 GB VRAM).",
      pcRecs: [
        { title: "ControlNet Union SDXL ProMax (xinsir)", query: "controlnet-union-sdxl-1.0", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "One file handles OpenPose, Depth, Canny, Lineart, Tile & Inpaint — saves GBs of disk & VRAM." },
        { title: "NoobAI / Illustrious ControlNet (Canny & Depth)", query: "Illustrious ControlNet", source: "civitai", minVramGB: 6, tiers: ["mid", "high"], reason: "Trained specifically for Illustrious/NoobAI anime proportions & crisp lineart." },
        { title: "SD 1.5 ControlNet fp16 (OpenPose / Depth / Canny)", query: "control_v11p_sd15", source: "hf", minVramGB: 4, tiers: ["low"], reason: "Lightweight (~700 MB FP16) structural control for 4–6 GB GPUs." },
      ],
    },
    upscale_models: {
      label: "Upscalers",
      short: "Upscalers",
      source: "hybrid",
      civitai: { type: "Upscaler", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "esrgan upscaler", sort: "downloads" },
      tip: "Model upscalers (~60 MB) sharpen 2x–4x in seconds. On 4–8 GB GPUs, prefer 2x target scale or Pixel Upscale; with 10+ GB VRAM (or BlockSwap), SeedVR2 1-step diffusion restoration & Hires Fix add freshly reconstructed detail.",
      pcRecs: [
        { title: "4x-UltraSharp", query: "4x-UltraSharp", source: "civitai", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Fast, crisp general-purpose upscaler (~67 MB) that works smoothly on every GPU." },
        { title: "4x_NMKD-Siax_200k", query: "4x_NMKD-Siax_200k", source: "hf", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Clean natural skin & painterly textures without over-sharpening artifacts." },
        { title: "4x-AnimeSharp / RealESRGAN x4plus_anime_6B", query: "RealESRGAN_x4plus_anime_6B", source: "hf", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Tiny & ultra-fast lineart-preserving upscaler for anime & 2D illustrations." },
        { title: "SeedVR2 3B FP8 (1-Step Video & Image Upscaler)", query: "seedvr2_ema_3b_fp8", source: "hf", minVramGB: 8, tiers: ["mid", "high"], reason: "Temporally consistent 1-step diffusion restoration; enable BlockSwap on 8–12 GB GPUs." },
      ],
    },
    ultralytics: {
      label: "ADetailer / Ultralytics",
      short: "ADetailer",
      source: "hybrid",
      civitai: { q: "adetailer", type: "All", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "adetailer", sort: "downloads" },
      tip: "ADetailer detects faces, eyes, or hands and re-inpaints only those regions at full resolution (~30–100 MB each). Pair with a light SAM model for cleaner edges.",
      pcRecs: [
        { title: "face_yolov8m.pt / yolov9c (Bingsu ADetailer)", query: "Bingsu adetailer face_yolov8m", source: "hf", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Essential lightweight face fixer (~50 MB) — negligible VRAM cost." },
        { title: "Eyeful v2-Paired / Eyes Detailer", query: "Eyeful v2", source: "civitai", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Fixes pupils, catchlights & eye symmetry cleanly on both anime and photoreal portraits." },
        { title: "hand_yolov9c.pt / hand_yolov8s.pt", query: "hand adetailer yolo", source: "civitai", minVramGB: 4, tiers: ["mid", "high"], reason: "Targets distorted fingers & hands after base generation." },
      ],
    },
    adetailer: {
      label: "ADetailer / Ultralytics",
      short: "ADetailer",
      source: "hybrid",
      civitai: { q: "adetailer", type: "All", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "adetailer", sort: "downloads" },
      tip: "ADetailer detects faces, eyes, or hands and re-inpaints only those regions at full resolution (~30–100 MB each). Pair with a light SAM model for cleaner edges.",
      pcRecs: [
        { title: "face_yolov8m.pt / yolov9c (Bingsu ADetailer)", query: "Bingsu adetailer face_yolov8m", source: "hf", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Essential lightweight face fixer (~50 MB) — negligible VRAM cost." },
        { title: "Eyeful v2-Paired / Eyes Detailer", query: "Eyeful v2", source: "civitai", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Fixes pupils, catchlights & eye symmetry cleanly on both anime and photoreal portraits." },
        { title: "hand_yolov9c.pt / hand_yolov8s.pt", query: "hand adetailer yolo", source: "civitai", minVramGB: 4, tiers: ["mid", "high"], reason: "Targets distorted fingers & hands after base generation." },
      ],
    },
    sams: {
      label: "SAM segmentation",
      short: "SAM",
      source: "hf",
      hf: { q: "sam_vit", sort: "downloads" },
      civitai: { q: "segment anything sam", type: "All", sort: "Most Downloaded", period: "AllTime" },
      tip: "SAM masks exact pixel silhouettes instead of rectangles for ADetailer. Choose sam_vit_b (~375 MB) for ≤8 GB VRAM; sam_vit_h or SAM 2 Large (~2.5 GB) for 12+ GB VRAM.",
      pcRecs: [
        { title: "sam_vit_b_01ec64.pth", query: "sam_vit_b_01ec64", source: "hf", minVramGB: 4, tiers: ["low", "mid"], reason: "Smallest, fastest Segment Anything (~375 MB) — ideal on 4–8 GB GPUs." },
        { title: "sam_vit_l_0b3195.pth / sam2_hiera_base", query: "sam_vit_l_0b3195", source: "hf", minVramGB: 8, tiers: ["mid", "high"], reason: "Balanced hair/clothing edge segmentation (~1.2 GB) for 8–12 GB GPUs." },
        { title: "sam_vit_h_4b8939.pth / SAM 2.1 Large", query: "sam_vit_h_4b8939", source: "hf", minVramGB: 12, tiers: ["high"], reason: "Maximum edge accuracy (~2.5 GB) when VRAM headroom is abundant." },
      ],
    },
    embeddings: {
      label: "Embeddings",
      short: "Embeddings",
      source: "civitai",
      civitai: { type: "TextualInversion", sort: "Most Downloaded", period: "AllTime" },
      hf: { q: "textual inversion embedding", sort: "downloads" },
      tip: "Tiny files (<500 KB, zero VRAM cost). Use via embedding:name inside your positive or negative prompt (match SD 1.5 vs SDXL embeddings to your checkpoint).",
      pcRecs: [
        { title: "unaestheticXL / negativeXL_D (SDXL)", query: "negativeXL", source: "civitai", minVramGB: 4, tiers: ["low", "mid", "high"], reason: "Clean SDXL negative embedding — avoids anatomy drift with short prompts." },
        { title: "EasyNegative / badhandv4 (SD 1.5)", query: "EasyNegative", source: "civitai", minVramGB: 2, tiers: ["low", "mid"], reason: "Classic SD 1.5 negative cleanup for hands & coherence." },
        { title: "lazypos / lazyneg (Illustrious & Pony)", query: "lazypos", source: "civitai", minVramGB: 4, tiers: ["mid", "high"], reason: "Instant quality booster bundle for tag-based anime checkpoints." },
      ],
    },
    diffusion_models: {
      label: "Video & DiT models",
      short: "Video / DiT",
      source: "hf",
      hf: { q: "wan 2.2", sort: "downloads" },
      civitai: { type: "Checkpoint", baseModel: "Wan Video", sort: "Most Downloaded", period: "Month" },
      tip: "Full UNET / DiT video & Flux models require companion Text Encoders + VAEs. Pick 1.3B / LTX 2B FP8 / Q4 GGUF on ≤8 GB VRAM; 14B Wan Q4/FP8 shines on 12–24 GB VRAM.",
      pcRecs: [
        { title: "LTX-2.5 (small version)", query: "ltx-2.5 w4a8", source: "hf", minVramGB: 8, tiers: ["mid", "high"], reason: "Makes the picture and the sound together. One click in Images, Animate / Video gets all its files (26 GB)." },
        { title: "Wan 2.2 5B Turbo", query: "Wan2.2 TI2V 5B", source: "hf", minVramGB: 6, tiers: ["low", "mid"], reason: "Only 4 steps, no sound. One click in Images, Animate / Video gets all its files (17 GB)." },
        { title: "LTX-Video 2B v0.9.5 (fp8 / Q4)", query: "LTX-Video 0.9.5 fp8", source: "hf", minVramGB: 6, tiers: ["low"], reason: "Fastest local I2V & T2V (~4–6 GB VRAM) — ideal 6–8 GB starter engine." },
        { title: "Wan 2.1 T2V 1.3B (bf16 / fp8)", query: "Wan2.1-T2V-1.3B", source: "hf", minVramGB: 6, tiers: ["low"], reason: "Fits comfortably on 6–8 GB GPUs while rendering coherent 480p motion." },
        { title: "Wan 2.1 / 2.2 I2V 14B (Q4_K_M GGUF)", query: "Wan2.1 I2V 14B GGUF", source: "hf", minVramGB: 10, tiers: ["mid", "high"], reason: "Flagship cinematic motion & physics; use Q4_K_M on 10–16 GB VRAM or FP8 on 24 GB." },
      ],
    },
    clip_vision: {
      label: "CLIP Vision",
      short: "CLIP Vision",
      source: "hf",
      hf: { q: "clip_vision", sort: "downloads" },
      civitai: { q: "clip vision", type: "All", sort: "Most Downloaded", period: "AllTime" },
      tip: "Used by Wan Image-to-Video (I2V) & IP-Adapter to read composition and colors from a reference image (~1.2 GB). Wan I2V expects clip_vision_h.",
      pcRecs: [
        { title: "clip_vision_h.safetensors (Wan I2V)", query: "clip_vision_h", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Standard image encoder for Wan 2.1/2.2 Image-to-Video conditioning." },
        { title: "sigclip_vision_patch14_384.safetensors", query: "sigclip_vision_patch14_384", source: "hf", minVramGB: 6, tiers: ["mid", "high"], reason: "Needed for Flux Redux & modern SigLIP style-transfer nodes." },
      ],
    },
    text_encoders: {
      label: "Text Encoders",
      short: "Text Encoders",
      source: "hf",
      hf: { q: "umt5 t5xxl encoder", sort: "downloads" },
      civitai: { q: "t5xxl text encoder", type: "All", sort: "Most Downloaded", period: "AllTime" },
      tip: "Encodes prompts for LTX-Video, Wan, and Flux. On ≤8 GB VRAM or 16 GB RAM, always use fp8 or Q4_K_M GGUF encoders (~2.5–5 GB) instead of full BF16 (~10 GB).",
      pcRecs: [
        { title: "umt5_xxl_fp8_e4m3fn_scaled (Wan)", query: "umt5_xxl_fp8", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Half the RAM/VRAM of BF16 (~5 GB vs 10 GB) for Wan 2.1 & 2.2." },
        { title: "t5xxl_fp8_e4m3fn.safetensors (LTX / Flux)", query: "t5xxl_fp8_e4m3fn", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Standard compact encoder (~4.9 GB) for LTX-Video & Flux." },
        { title: "t5-v1_1-xxl GGUF (Q4_K_M)", query: "t5 v1_1 xxl gguf", source: "hf", minVramGB: 4, tiers: ["low"], reason: "Smallest ~2.9 GB GGUF T5 encoder when system RAM or VRAM is tight." },
      ],
    },
    animatediff_models: {
      label: "AnimateDiff Motion",
      short: "AnimateDiff",
      source: "hf",
      hf: { q: "animatediff motion", sort: "downloads" },
      civitai: { q: "animatediff motion", type: "MotionModule", sort: "Most Downloaded", period: "AllTime" },
      tip: "Lightweight motion modules (~1.6 GB) that pair with SD 1.5 checkpoints inside ComfyUI-AnimateDiff-Evolved — fastest way to do stylized AI loops on 6–8 GB GPUs.",
      pcRecs: [
        { title: "mm_sd_v15_v2 / v3_sd15_mm (AnimateDiff v3)", query: "v3_sd15_mm", source: "hf", minVramGB: 6, tiers: ["low", "mid", "high"], reason: "Cleanest general-purpose SD 1.5 motion module (~1.6 GB); runs comfortably in 6–8 GB VRAM." },
        { title: "AnimateDiff-Lightning (2-step / 4-step)", query: "AnimateDiff-Lightning", source: "hf", minVramGB: 4, tiers: ["low", "mid"], reason: "Ultra-fast 4-step generation — renders 16 frames in seconds on entry/mid GPUs." },
        { title: "mm_sdxl_v10_beta (SDXL Motion)", query: "mm_sdxl_v10_beta", source: "hf", minVramGB: 12, tiers: ["high"], reason: "Higher-res motion module for SDXL checkpoints on 12+ GB VRAM." },
      ],
    },
  };
  COMFY_CATEGORY_SPECS.animatediff = COMFY_CATEGORY_SPECS.animatediff_models;
  COMFY_CATEGORY_SPECS.unet = COMFY_CATEGORY_SPECS.diffusion_models;

  const LLM_CATEGORY_SPECS = [
    {
      id: "trending",
      label: "Trending",
      sort: "trendingScore",
      q: "",
      tip: "Fresh community GGUF releases (Qwen3.5, Gemma 4, Sparse MoE, DeepSeek V3.2). Pair with FP8/q8_0 KV cache in Context settings to save VRAM.",
    },
    {
      id: "chat",
      label: "Chat",
      sort: "downloads",
      q: "instruct",
      tip: "Instruction-tuned general assistants (Qwen3.5, Gemma 4, Llama 3.3, Mistral). Sparse MoEs keep only ~3B active params per token for blazing speed.",
    },
    {
      id: "coding",
      label: "Coding",
      sort: "downloads",
      q: "coder",
      tip: "Code-specialized GGUFs: try Qwen3-Coder-Next, DeepSeek V3.2, or Ornith-1.5-9B (Q4_K_M 5.8 GB, FULL GPU with MTP speed boost) for the Agent in Coding.",
    },
    {
      id: "roleplay",
      label: "Roleplay",
      sort: "downloads",
      q: "roleplay",
      tip: "Creative & uncensored storytelling tunes (Mythos, Wayfarer, Nemo, Midnight). Pair with 8k–16k context + q8_0/FP8 KV cache for long scenes.",
    },
    {
      id: "reasoning",
      label: "Reasoning",
      sort: "downloads",
      q: "reasoning",
      tip: "Step-by-step math, logic & analysis models (DeepSeek-R1/V3.2, QwQ, Qwen3.5, Gemma 4). Use Compact/Full thinking and higher max reply.",
    },
    {
      id: "vision",
      label: "Vision",
      sort: "downloads",
      q: "vl",
      tip: "Multimodal & OCR-ready VLMs (Qwen2.5-VL, Qwen3-VL, Gemma 4, LightOnOCR / PaddleOCR-VL). Need matching mmproj file for image & scanned PDF reading.",
    },
    {
      id: "small",
      label: "Fast / Small",
      sort: "downloads",
      q: "4b",
      maxParamsB: 6,
      tip: "Sub-6B dense models (1.5B–4B) and compact Sparse MoEs (Qwen3-30B-A3B Q4 in RAM+GPU) deliver instant responses.",
    },
  ];

  const yourPc = tier => tier.vramLabel === "this PC" ? "On this PC" : `Your ${tier.vramLabel}`;

  // Field-level suggestions mapping for Images tab inputs -> ComfyUI pick categories & tips
  const IMAGE_FIELD_GUIDES = {
    checkpoint: {
      category: "checkpoints",
      actionLabel: "Best checkpoints for PC",
      buildTip: tier => tier.tier === "low"
        ? `${yourPc(tier)}: SD 1.5 or 4-step SDXL Lightning checkpoints stay fast without VRAM spills.`
        : tier.tier === "mid"
          ? `${yourPc(tier)}: SDXL / Illustrious / Pony checkpoints are the sweet spot; Flux Q4/FP8 works too.`
          : `${yourPc(tier)}: All SDXL, Illustrious, and full Flux.1 Dev/FP8 checkpoints run smoothly.`,
    },
    vae: {
      category: "vae",
      actionLabel: "Browse VAEs",
      buildTip: () => "Leave on built-in unless colors look washed out, or pick sdxl-vae-fp16-fix to avoid NaN black images.",
    },
    loras: {
      category: "loras",
      actionLabel: "Best LoRAs for PC",
      buildTip: tier => tier.tier === "low"
        ? "LoRAs add almost 0 VRAM — try DMD2 4-step speed LoRAs to make SDXL run 4x faster on your GPU."
        : "Stack style/character LoRAs at 0.6–0.85 strength and click trigger chips above to stay on-style.",
    },
    controlnet: {
      category: "controlnet",
      actionLabel: "ControlNet picks",
      buildTip: tier => tier.tier === "low"
        ? "On ≤6 GB VRAM, match SD 1.5 ControlNets or enable only during layout passes (~1.5 GB extra)."
        : "A single ControlNet Union SDXL ProMax model covers Pose, Depth, Canny & Tile in one file.",
    },
    upscaler: {
      category: "upscale_models",
      actionLabel: "Upscaler picks",
      buildTip: tier => tier.tier === "low"
        ? "On ≤6 GB VRAM, use Pixel Upscale (4x-UltraSharp / AnimeSharp) at 1.5x–2x to upscale cleanly without OOM."
        : "Use 4x-UltraSharp for crisp detail or Hires Fix (0.35–0.45 denoise) for freshly re-painted textures.",
    },
    adetailer: {
      category: "ultralytics",
      actionLabel: "ADetailer picks",
      buildTip: () => "Detectors take <100 MB VRAM. Start with Face (yolov8m/v9c) + Eyeful eyes; pair with sam_vit_b for clean masks.",
    },
    sams: {
      category: "sams",
      actionLabel: "SAM picks",
      buildTip: tier => tier.tier === "high"
        ? "High VRAM: sam_vit_h or SAM 2 Large gives razor-sharp segmentation edges."
        : "sam_vit_b (~375 MB) gives fast pixel masks without crowding your checkpoint VRAM.",
    },
    video_model: {
      category: "diffusion_models",
      actionLabel: "Video model picks",
      buildTip: tier => tier.tier === "low"
        ? `${yourPc(tier)}: Prefer LTX-Video 2B (fp8) or Wan 2.1 1.3B (or 0-VRAM Instant Camera Motion).`
        : tier.tier === "mid"
          ? `${yourPc(tier)}: LTX-Video 2B fp8 & Wan 2.1 1.3B run fast; Wan 14B Q4 GGUF works at 512–640p with Tiled VAE.`
          : `${yourPc(tier)}: Wan 2.1/2.2 14B & LTX-Video run with longer single-pass chunks.`,
    },
    video_vae: {
      category: "vae",
      actionLabel: "Video VAE picks",
      buildTip: () => "Wan requires wan_2.1_vae; LTX-Video & SVD checkpoints include their VAE unless overridden.",
    },
    text_encoder: {
      category: "text_encoders",
      actionLabel: "Text encoder picks",
      buildTip: tier => tier.tier === "high"
        ? "Pick umt5_xxl (Wan) or t5xxl (LTX/Flux); FP8 saves 5 GB RAM with near-identical quality."
        : "Use fp8 or Q4_K_M T5/UMT5 encoders (~3–5 GB) to prevent system RAM freezes.",
    },
    clip_vision: {
      category: "clip_vision",
      actionLabel: "CLIP Vision picks",
      buildTip: () => "Wan Image-to-Video uses clip_vision_h.safetensors to preserve colors & subject pose from your start frame.",
    },
    animatediff: {
      category: "animatediff_models",
      actionLabel: "AnimateDiff picks",
      buildTip: () => "Pairs an SD 1.5 checkpoint + AnimateDiff motion module (v3 or Lightning) for lightweight 16–24f clips.",
    },
    music: {
      category: "checkpoints",
      actionLabel: "ACE-Step 1.5 picks",
      buildTip: () => "ACE-Step 1.5 generates complete 30–240s songs with lyrics & vocals in ~8 steps using under 4 GB VRAM.",
    },
    speed_cache: {
      category: "checkpoints",
      actionLabel: "Speedups",
      buildTip: () => "SageAttention (Sources -> Config) cuts attention overhead on RTX GPUs; TeaCache/MagCache/EasyCache skip redundant denoising steps when installed.",
    },
    qwen_edit: {
      category: "checkpoints",
      actionLabel: "Qwen-Image picks",
      buildTip: () => "Load a Qwen-Image-Edit checkpoint + reference image to edit lighting, outfits, or objects with natural instructions.",
    },
  };

  function getComfyCategorySpec(category) {
    const key = String(category || "all").toLowerCase().trim();
    return COMFY_CATEGORY_SPECS[key] || COMFY_CATEGORY_SPECS.all;
  }

  function getLlmCategorySpec(id) {
    const key = String(id || "trending").toLowerCase().trim();
    return LLM_CATEGORY_SPECS.find(c => c.id === key) || LLM_CATEGORY_SPECS[0];
  }

  function getGpuTierInfo(hw) {
    const vramGB = Math.round(((Number(hw?.vram) || 0) / (1024 ** 3)) * 10) / 10;
    const ramGB = Math.round(((Number(hw?.ram) || 0) / (1024 ** 3)) * 10) / 10;
    const gpuName = String(hw?.gpu || hw?.gpuName || "").trim();
    let tier = "mid";
    let label = "Balanced GPU";
    if (vramGB > 0 && vramGB < 6.5) {
      tier = "low";
      label = "Entry VRAM (≤6 GB)";
    } else if (vramGB >= 13.5) {
      tier = "high";
      label = "High VRAM (14+ GB)";
    } else if (vramGB >= 6.5) {
      tier = "mid";
      label = "Mid VRAM (8–12 GB)";
    } else if (hw && !vramGB) {
      tier = "low";
      label = ramGB >= 24 ? "CPU / Integrated (High RAM)" : "CPU / Entry Hardware";
    }
    const vramLabel = vramGB > 0 ? `${vramGB} GB VRAM` : (ramGB > 0 ? `${ramGB} GB RAM` : "this PC");
    return { gpuName, vramGB, ramGB, tier, label, vramLabel };
  }

  function scoreComfyRecForTier(rec, tierInfo) {
    const v = tierInfo.vramGB;
    const matchesTier = Array.isArray(rec.tiers) && rec.tiers.includes(tierInfo.tier);
    let fitTag = "GOOD FIT";
    if (v > 0) {
      if (rec.minVramGB > v + 1.5) fitTag = "HEAVY";
      else if (rec.minVramGB > v) fitTag = "TIGHT";
      else if (matchesTier) fitTag = "BEST FOR PC";
      else fitTag = "FITS VRAM";
    } else if (matchesTier) {
      fitTag = "BEST FOR PC";
    }
    return {
      ...rec,
      fitTag,
      isBestForPc: fitTag === "BEST FOR PC",
    };
  }

  function recommendComfyPicksForPc(category, hw, localNames = []) {
    const spec = getComfyCategorySpec(category);
    const tierInfo = getGpuTierInfo(hw);
    const recs = Array.isArray(spec.pcRecs) ? spec.pcRecs : [];
    const scored = recs.map(r => {
      const s = scoreComfyRecForTier(r, tierInfo);
      const installed = isPickInstalled({ title: r.title, id: r.query, repo: r.query }, localNames);
      return { ...s, installed };
    });
    // Sort: BEST FOR PC -> FITS VRAM -> GOOD FIT -> TIGHT -> HEAVY (uninstalled first within same tier)
    const rankOrder = { "BEST FOR PC": 0, "FITS VRAM": 1, "GOOD FIT": 2, TIGHT: 3, HEAVY: 4 };
    scored.sort((a, b) => {
      const ra = rankOrder[a.fitTag] ?? 9;
      const rb = rankOrder[b.fitTag] ?? 9;
      if (ra !== rb) return ra - rb;
      if (a.installed !== b.installed) return a.installed ? 1 : -1;
      return 0;
    });
    const hwHeadline = tierInfo.gpuName
      ? `${tierInfo.gpuName} (${tierInfo.vramLabel})`
      : (tierInfo.vramGB > 0 ? tierInfo.vramLabel : "PC hardware profile");
    return {
      category: String(category || "all").toLowerCase(),
      label: spec.label,
      tierInfo,
      hwHeadline,
      tip: spec.tip || "",
      picks: scored,
    };
  }

  function getImageFieldGuide(fieldKey, hw) {
    const entry = IMAGE_FIELD_GUIDES[String(fieldKey || "").toLowerCase()];
    if (!entry) return null;
    const tierInfo = getGpuTierInfo(hw);
    return {
      category: entry.category,
      actionLabel: entry.actionLabel,
      tip: entry.buildTip(tierInfo),
      tierInfo,
    };
  }

  function inferDetectorBadge(name) {
    const low = String(name || "").toLowerCase();
    const isSeg = /seg\b|segm|_seg|-seg/.test(low);
    let target = "Detailer";
    if (/eye|iris|eyeful/.test(low)) target = "Eyes";
    else if (/mouth|lip/.test(low)) target = "Mouth";
    else if (/hair/.test(low)) target = "Hair";
    else if (/hand/.test(low)) target = "Hands";
    else if (/foot|feet/.test(low)) target = "Feet";
    else if (/person|body|full/.test(low)) target = "Person";
    else if (/face|head/.test(low)) target = "Face";
    else if (/cloth|fashion|dress|outfit/.test(low)) target = "Fashion";
    return { target, mode: isSeg ? "Segm" : "Bbox", label: `${target} · ${isSeg ? "Segm" : "Bbox"}` };
  }

  function isNegativeEmbedding(name) {
    return /neg|badhand|easyneg|deepnegative|boring_e621|verybadimageneg|bad_prompt|lowres|worst|ugly|poor/.test(String(name || "").toLowerCase());
  }

  function classifyLocalAction(item) {
    const sub = String(item?.subfolder || "").toLowerCase();
    const name = String(item?.name || "");
    const hint = [name, item?.civitaiBase, item?.modelName, item?.versionName, item?.label].filter(Boolean).join(" ");
    const is3d = /(?:^|[\\/_\s-])(trellis_?2|pixal3d)(?:$|[\\/_\s.-])/i.test(hint);
    const isWan5b = /wan2\.2[-_ ]?ti2v[-_ ]?5b|ti2v[-_ ]?5b/i.test(hint);
    const isLtx25 = /ltx[-_. ]?2\.[5-9]|ltxv[-_ ]?2\.5/i.test(hint);
    const isLtxv = !isLtx25 && /ltx[-_ ]?v|ltx[-_ ]?video|\bltxv\b/i.test(hint);
    const isSvd = /\bsvd\b|stable[-_ ]?video/i.test(hint);
    const isWan = !isWan5b && /\bwan(?:2[._-]?\d)?\b|wan[-_ ]?video|i2v[-_ ]?(?:a?14b|1\.3b|480|720)|t2v[-_ ]?(?:a?14b|1\.3b|480|720)/i.test(hint);
    const isOtherVid = /hunyuan[-_ ]?video|cogvideo/i.test(hint);
    const isVideoModel = !is3d && (isWan5b || isLtx25 || isLtxv || isSvd || isWan || isOtherVid);

    if (sub === "checkpoints" || sub === "diffusion_models" || sub === "unet") {
      if (is3d) return { action: "", label: "", primary: false, badge: "3D Model" };
      if (isVideoModel) {
        let badge = "Video Model";
        if (isWan5b) badge = "Wan 5B";
        else if (isLtx25) badge = "LTX-2.5";
        else if (isLtxv) badge = "LTX-Video";
        else if (isSvd) badge = "SVD";
        else if (isWan) badge = /i2v|image[-_ ]?to[-_ ]?video/i.test(hint) && !/t2v|text[-_ ]?to[-_ ]?video/i.test(hint) ? "Wan I2V" : "Wan Video";
        return { action: "use-diff", label: "Use in Video", primary: true, badge };
      }
      if (sub === "diffusion_models" || sub === "unet") {
        return { action: "use-ckpt", label: "Use in Images", primary: true, badge: "Image Diffusion" };
      }
      return { action: "use-ckpt", label: "Use in Images", primary: true, badge: "" };
    }
    switch (sub) {
      case "loras":
        return { action: "use-lora", label: "Add LoRA", primary: true, badge: "" };
      case "ultralytics":
      case "adetailer": {
        const det = inferDetectorBadge(name);
        return { action: "use-ad", label: "Use in ADetailer", primary: true, badge: det.label, target: det.target.toLowerCase() };
      }
      case "sams":
        return { action: "use-sam", label: "Set SAM", primary: true, badge: "Segmentation" };
      case "upscale_models":
        return { action: "use-upscale", label: "Use Upscaler", primary: true, badge: "Upscaler" };
      case "vae":
        return { action: "use-vae", label: "Use VAE", primary: true, badge: "VAE" };
      case "controlnet":
        return { action: "use-cn", label: "Use ControlNet", primary: true, badge: "ControlNet" };
      case "embeddings":
        return {
          action: "use-emb",
          label: isNegativeEmbedding(name) ? "Add to Negative" : "Add to Prompt",
          primary: true,
          badge: isNegativeEmbedding(name) ? "Negative" : "Positive",
        };
      case "clip_vision":
        return { action: "use-clip-vision", label: "Use in Video", primary: false, badge: "CLIP Vision" };
      case "text_encoders":
        return { action: "use-text-enc", label: "Use in Video", primary: false, badge: "Text Encoder" };
      case "animatediff_models":
        return { action: "use-anim-diff", label: "Use AnimateDiff", primary: false, badge: "Motion Module" };
      default:
        return { action: "", label: "", primary: false, badge: "" };
    }
  }

  function normMatchToken(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/^[^/]+\//, "")
      .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|onnx|sft)$/i, "")
      .replace(/[-_.\s]+/g, " ")
      .trim();
  }

  const GENERIC_PACK_TOKENS = new Set([
    "adetailer", "ultralytics", "detailer", "checkpoint", "checkpoints",
    "upscaler", "upscale", "controlnet", "embeddings", "embedding",
    "safetensors", "diffusion", "instruct", "text encoder", "clip vision",
    "segment anything", "models", "model",
  ]);

  function isPickInstalled(pick, localNames = []) {
    if (!pick || !Array.isArray(localNames) || !localNames.length) return false;
    const candidates = [...new Set([
      normMatchToken(pick.title),
      normMatchToken(pick.id),
      normMatchToken(pick.repo),
      normMatchToken(String(pick.id || "").split("/").pop()),
    ].filter(t => t.length >= 4))];
    if (!candidates.length) return false;
    const locals = localNames.map(normMatchToken).filter(t => t.length >= 4);
    for (const c of candidates) {
      const allowSub = c.length >= 7 && !GENERIC_PACK_TOKENS.has(c);
      for (const l of locals) {
        if (l === c) return true;
        if (allowSub && l.length >= 7 && !GENERIC_PACK_TOKENS.has(l)) {
          const minLen = Math.min(c.length, l.length);
          const maxLen = Math.max(c.length, l.length);
          if (minLen / maxLen >= 0.65 && (l.includes(c) || c.includes(l))) return true;
        }
      }
    }
    return false;
  }

  function parseParamBillions(repo) {
    const ggufTotal = Number(repo?.gguf?.total) || 0;
    if (ggufTotal >= 1e8) return ggufTotal / 1e9;
    const raw = String(repo?.id || "");
    const m = raw.match(/(?:^|[-_./])(\d+(?:\.\d+)?)\s*b(?:$|[-_./])/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 0.2 && n <= 1000) return n;
    }
    return 0;
  }

  function estimateLlmPickFit(repo, hw) {
    const paramsB = parseParamBillions(repo);
    if (!paramsB || !hw) return { tag: "", paramsB, estGB: 0 };
    // Rough Q4_K_M memory footprint (~0.62 GB per billion params + ~0.8 GB KV overhead)
    const estGB = paramsB * 0.62 + 0.8;
    const vramGB = (Number(hw.vram) || 0) / (1024 ** 3);
    const ramGB = (Number(hw.ram) || 0) / (1024 ** 3);
    let tag = "";
    if (vramGB > 0 && estGB <= vramGB * 0.88) tag = "GPU";
    else if (ramGB > 0 && estGB <= ramGB * 0.65) tag = "RAM";
    else if (ramGB > 0 && estGB <= ramGB * 0.85) tag = "TIGHT";
    else if (ramGB > 0 || vramGB > 0) tag = "HEAVY";
    return { tag, paramsB, estGB: Math.round(estGB * 10) / 10 };
  }

  function recommendLlmForPc(hw, categoryId = "trending") {
    const spec = getLlmCategorySpec(categoryId);
    const tierInfo = getGpuTierInfo(hw);
    const v = tierInfo.vramGB;
    const r = tierInfo.ramGB;
    const usableGpuB = v > 1.2 ? Math.max(1, Math.floor(((v * 0.86 - 0.8) / 0.62) * 10) / 10) : 0;
    const usableRamB = r > 4 ? Math.max(1, Math.floor(((r * 0.62 - 0.8) / 0.62) * 10) / 10) : 0;
    let headline = "Connect helper to auto-size LLM picks to your GPU & RAM.";
    let quantTip = "Prefer Q4_K_M for speed or Q5_K_M for extra quality.";
    if (hw) {
      if (usableGpuB >= 14) {
        headline = `${tierInfo.vramLabel} · Sweet spot: 12B–${Math.min(32, Math.round(usableGpuB))}B at Q4_K_M / Q5_K_M (or Qwen3-Coder-Next / Gemma 4 MoE) full GPU.`;
        quantTip = "Use Q5_K_M + FP8/q8_0 KV cache (Context panel) for long-context speed and razor-sharp coding.";
      } else if (usableGpuB >= 6) {
        headline = `${tierInfo.vramLabel}${r ? ` + ${Math.round(r)} GB RAM` : ""} · Sweet spot: 7B–${Math.min(12, Math.max(7, Math.floor(usableGpuB)))}B Q4_K_M full GPU (or Sparse MoE like Qwen3-30B-A3B / Qwen3.5 split).`;
        quantTip = "Pick Q4_K_M / IQ4_XS + q8_0 or FP8 KV cache so the model & 8k–16k context stay fast in VRAM.";
      } else if (usableGpuB >= 2) {
        headline = `${tierInfo.vramLabel} · Sweet spot: 1.5B–4B Q4_K_M (Gemma 4 / Qwen3.5 small) full GPU (7B–9B via GPU + RAM).`;
        quantTip = "Choose 3B–4B models with q8_0 or q4_0 KV cache to stay responsive inside tight VRAM.";
      } else {
        headline = `${r ? `${Math.round(r)} GB RAM` : "CPU mode"} · Best speed: 1.5B–7B Q4_K_M or compact Sparse MoEs (up to ${Math.min(30, Math.max(4, Math.round(usableRamB)))}B active-3B).`;
        quantTip = "In CPU/integrated mode, Q4_K_M 3B–7B models or low-active Sparse MoEs deliver the highest tokens/sec.";
      }
    }
    return {
      tierInfo,
      maxGpuB: usableGpuB,
      maxRamB: usableRamB,
      headline,
      quantTip,
      catTip: spec.tip || "",
    };
  }

  function scoreLlmPickForPc(repo, hw) {
    const base = estimateLlmPickFit(repo, hw);
    if (!hw || !base.tag) return { ...base, isBestForPc: false, rank: 5 };
    const vramGB = (Number(hw.vram) || 0) / (1024 ** 3);
    const isBestForPc = base.tag === "GPU" && (
      vramGB >= 14 ? base.paramsB >= 7 :
      vramGB >= 6.5 ? (base.paramsB >= 4 && base.paramsB <= 12) :
      base.paramsB <= 5
    );
    const rankMap = { GPU: isBestForPc ? 0 : 1, RAM: 2, TIGHT: 3, HEAVY: 4 };
    return {
      ...base,
      isBestForPc,
      rank: rankMap[base.tag] ?? 5,
    };
  }

  const api = {
    CORE_COMFY_CATEGORIES,
    COMFY_CATEGORY_SPECS,
    LLM_CATEGORY_SPECS,
    IMAGE_FIELD_GUIDES,
    getComfyCategorySpec,
    getLlmCategorySpec,
    getGpuTierInfo,
    recommendComfyPicksForPc,
    getImageFieldGuide,
    inferDetectorBadge,
    isNegativeEmbedding,
    classifyLocalAction,
    normMatchToken,
    isPickInstalled,
    parseParamBillions,
    estimateLlmPickFit,
    recommendLlmForPc,
    scoreLlmPickForPc,
  };

  if (isNode) module.exports = api;
  else window.SLMultitaskerPicks = api;
})();
