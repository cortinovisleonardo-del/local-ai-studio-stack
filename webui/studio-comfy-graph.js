// SL Multitasker: Authentic LiteGraph-style visual Node Graph & two-way ComfyUI Mirror engine.
// Zero-dependency SVG bezier wires + draggable LiteGraph node cards + pan/zoom/minimap + two-way sync.
(() => {
  const SOCKET_COLORS = {
    MODEL: "#b388ff",
    CLIP: "#ffd54f",
    VAE: "#ff6e6e",
    CONDITIONING: "#ffa726",
    LATENT: "#ff7eb6",
    IMAGE: "#64b5f6",
    MASK: "#66bb6a",
    CONTROL_NET: "#4db6ac",
    UPSCALE_MODEL: "#4dd0e1",
    BBOX_DETECTOR: "#aed581",
    SEGM_DETECTOR: "#dce775",
    SAM_MODEL: "#7986cb",
    AUDIO: "#4fc3f7",
    VIDEO: "#ba68c8",
    SEEDVR2_DIT: "#9575cd",
    SEEDVR2_VAE: "#e57373",
    CLIP_VISION: "#4dd0e1",
    CLIP_VISION_OUTPUT: "#80cbc4",
    MOTION_MODEL_ADE: "#ce93d8",
    SIGMAS: "#90a4ae",
    NOISE: "#90a4ae",
    STRING: "#a5d6a7",
    INT: "#81d4fa",
    FLOAT: "#80deea",
    BOOLEAN: "#ef9a9a",
  };

  const CATEGORY_COLORS = {
    Loaders: "#393052",
    Conditioning: "#4c3823",
    Sampling: "#21423a",
    Latent: "#452944",
    Video: "#382b52",
    Audio: "#233954",
    Image: "#213c4f",
    Upscale: "#224552",
    ADetailer: "#294331",
    Speedup: "#493a20",
    Output: "#2c2d33",
    Custom: "#333640",
  };

  // Complete node catalog covering Studio (all families), Video (LTX-2.5/LTXV/Wan/SVD/AD), Speedup, SeedVR2, ADetailer & ACE-Step 1.5
  const NODE_DEFS = {
    CheckpointLoaderSimple: {
      title: "Load Checkpoint",
      category: "Loaders",
      inputs: { ckpt_name: { type: "COMBO", modelKey: "checkpoints", default: "" } },
      outputs: [{ name: "MODEL", type: "MODEL" }, { name: "CLIP", type: "CLIP" }, { name: "VAE", type: "VAE" }],
    },
    UNETLoader: {
      title: "Load Diffusion Model",
      category: "Loaders",
      inputs: {
        unet_name: { type: "COMBO", modelKey: "unetModels", default: "" },
        weight_dtype: { type: "COMBO", options: ["default", "fp8_e4m3fn", "fp8_e4m3fn_fast", "fp8_e5m2"], default: "default" },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    UnetLoaderGGUF: {
      title: "Unet Loader (GGUF)",
      category: "Loaders",
      inputs: { unet_name: { type: "COMBO", modelKey: "unetModels", default: "" } },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    CLIPLoader: {
      title: "Load CLIP",
      category: "Loaders",
      inputs: {
        clip_name: { type: "COMBO", modelKey: "textEncoders", default: "" },
        type: { type: "COMBO", options: ["stable_diffusion", "stable_cascade", "sd3", "stable_audio", "mochi", "ltxv", "pixart", "cosmos", "lumina2", "wan", "wan21", "qwen_image", "flux2", "moss_image", "krea2", "flux"], default: "stable_diffusion" },
        device: { type: "COMBO", options: ["default", "cpu"], default: "default" },
      },
      outputs: [{ name: "CLIP", type: "CLIP" }],
    },
    DualCLIPLoader: {
      title: "DualCLIPLoader",
      category: "Loaders",
      inputs: {
        clip_name1: { type: "COMBO", modelKey: "textEncoders", default: "" },
        clip_name2: { type: "COMBO", modelKey: "textEncoders", default: "" },
        type: { type: "COMBO", options: ["flux", "sdxl", "sd3", "hunyuan_video"], default: "flux" },
      },
      outputs: [{ name: "CLIP", type: "CLIP" }],
    },
    LTXAVTextEncoderLoader: {
      title: "Load LTX Text Encoder",
      category: "Video",
      inputs: {
        text_encoder: { type: "COMBO", modelKey: "textEncoders", default: "" },
        ckpt_name: { type: "COMBO", modelKey: "checkpoints", default: "" },
        device: { type: "COMBO", options: ["default", "cpu"], default: "default" },
      },
      outputs: [{ name: "CLIP", type: "CLIP" }],
    },
    LoraLoader: {
      title: "Load LoRA",
      category: "Loaders",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        clip: { type: "CLIP", linkOnly: true },
        lora_name: { type: "COMBO", modelKey: "loras", default: "" },
        strength_model: { type: "FLOAT", default: 0.8, min: -4, max: 4, step: 0.05 },
        strength_clip: { type: "FLOAT", default: 0.8, min: -4, max: 4, step: 0.05 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }, { name: "CLIP", type: "CLIP" }],
    },
    LoraLoaderModelOnly: {
      title: "Load LoRA (Model Only)",
      category: "Loaders",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        lora_name: { type: "COMBO", modelKey: "loras", default: "" },
        strength_model: { type: "FLOAT", default: 1.0, min: -4, max: 4, step: 0.05 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    VAELoader: {
      title: "Load VAE",
      category: "Loaders",
      inputs: { vae_name: { type: "COMBO", modelKey: "vaes", default: "" } },
      outputs: [{ name: "VAE", type: "VAE" }],
    },
    CLIPVisionLoader: {
      title: "Load CLIP Vision",
      category: "Loaders",
      inputs: { clip_name: { type: "COMBO", modelKey: "clipVision", default: "" } },
      outputs: [{ name: "CLIP_VISION", type: "CLIP_VISION" }],
    },
    CLIPSetLastLayer: {
      title: "CLIP Set Last Layer",
      category: "Conditioning",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        stop_at_clip_layer: { type: "INT", default: -2, min: -24, max: -1, step: 1 },
      },
      outputs: [{ name: "CLIP", type: "CLIP" }],
    },
    CLIPTextEncode: {
      title: "CLIP Text Encode (Prompt)",
      category: "Conditioning",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        text: { type: "TEXT", default: "" },
      },
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING" }],
    },
    TextEncodeQwenImageEdit: {
      title: "Qwen Image Edit Encode",
      category: "Conditioning",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        prompt: { type: "TEXT", default: "" },
      },
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING" }],
    },
    ConditioningZeroOut: {
      title: "Conditioning Zero Out",
      category: "Conditioning",
      inputs: { conditioning: { type: "CONDITIONING", linkOnly: true } },
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING" }],
    },
    EmptyLatentImage: {
      title: "Empty Latent Image",
      category: "Latent",
      inputs: {
        width: { type: "INT", default: 1024, min: 64, max: 4096, step: 64 },
        height: { type: "INT", default: 1024, min: 64, max: 4096, step: 64 },
        batch_size: { type: "INT", default: 1, min: 1, max: 16, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    LoadImage: {
      title: "Load Image",
      category: "Image",
      inputs: { image: { type: "STRING", default: "" } },
      outputs: [{ name: "IMAGE", type: "IMAGE" }, { name: "MASK", type: "MASK" }],
    },
    VAEEncode: {
      title: "VAE Encode",
      category: "Latent",
      inputs: {
        pixels: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    VAEEncodeForInpaint: {
      title: "VAE Encode (Inpaint)",
      category: "Latent",
      inputs: {
        pixels: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        mask: { type: "MASK", linkOnly: true },
        grow_mask_by: { type: "INT", default: 6, min: 0, max: 64, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    ImageCompositeMasked: {
      title: "Composite Masked Image",
      category: "Image",
      inputs: {
        destination: { type: "IMAGE", linkOnly: true },
        source: { type: "IMAGE", linkOnly: true },
        mask: { type: "MASK", linkOnly: true },
        x: { type: "INT", default: 0, min: 0, max: 8192, step: 1 },
        y: { type: "INT", default: 0, min: 0, max: 8192, step: 1 },
        resize_source: { type: "BOOLEAN", default: false },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    ControlNetLoader: {
      title: "Load ControlNet",
      category: "Loaders",
      inputs: { control_net_name: { type: "COMBO", modelKey: "controlnets", default: "" } },
      outputs: [{ name: "CONTROL_NET", type: "CONTROL_NET" }],
    },
    ControlNetApplyAdvanced: {
      title: "Apply ControlNet",
      category: "Conditioning",
      inputs: {
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        control_net: { type: "CONTROL_NET", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        strength: { type: "FLOAT", default: 0.8, min: 0, max: 2, step: 0.05 },
        start_percent: { type: "FLOAT", default: 0, min: 0, max: 1, step: 0.05 },
        end_percent: { type: "FLOAT", default: 1, min: 0, max: 1, step: 0.05 },
      },
      outputs: [{ name: "POSITIVE", type: "CONDITIONING" }, { name: "NEGATIVE", type: "CONDITIONING" }],
    },
    TeaCache: {
      title: "TeaCache Speedup",
      category: "Speedup",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        model_type: { type: "COMBO", options: ["flux", "flux2", "sdxl", "wan", "ltxv", "anima", "moss", "zimage", "qwenimage", "krea2"], default: "flux" },
        rel_l1_thresh: { type: "FLOAT", default: 0.25, min: 0.05, max: 0.8, step: 0.05 },
        start_percent: { type: "FLOAT", default: 0.1, min: 0, max: 1, step: 0.05 },
        end_percent: { type: "FLOAT", default: 1.0, min: 0, max: 1, step: 0.05 },
        cache_device: { type: "COMBO", options: ["cuda", "cpu"], default: "cuda" },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    MagCache: {
      title: "MagCache Speedup",
      category: "Speedup",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        magcache_thresh: { type: "FLOAT", default: 0.12, min: 0.02, max: 0.6, step: 0.02 },
        start_step: { type: "INT", default: 2, min: 0, max: 20, step: 1 },
        retention_ratio: { type: "FLOAT", default: 0.2, min: 0, max: 1, step: 0.05 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    EasyCache: {
      title: "EasyCache Speedup",
      category: "Speedup",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        reuse_threshold: { type: "FLOAT", default: 0.20, min: 0.05, max: 0.6, step: 0.05 },
        start_percent: { type: "FLOAT", default: 0.15, min: 0, max: 1, step: 0.05 },
        end_percent: { type: "FLOAT", default: 0.95, min: 0, max: 1, step: 0.05 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    ForecastCache: {
      title: "ForecastCache (Low VRAM)",
      category: "Speedup",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        reuse_threshold: { type: "FLOAT", default: 0.20, min: 0.05, max: 0.6, step: 0.05 },
        start_percent: { type: "FLOAT", default: 0.15, min: 0, max: 1, step: 0.05 },
        end_percent: { type: "FLOAT", default: 0.95, min: 0, max: 1, step: 0.05 },
        max_skip: { type: "INT", default: 2, min: 1, max: 8, step: 1 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    ApplyFBCacheOnModel: {
      title: "WaveSpeed First-Block Cache",
      category: "Speedup",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        object_to_patch: { type: "STRING", default: "diffusion_model" },
        residual_diff_threshold: { type: "FLOAT", default: 0.12, min: 0.01, max: 0.4, step: 0.02 },
        start: { type: "FLOAT", default: 0.0, min: 0, max: 1, step: 0.05 },
        end: { type: "FLOAT", default: 1.0, min: 0, max: 1, step: 0.05 },
        max_consecutive_cache_hits: { type: "INT", default: -1, min: -1, max: 10, step: 1 },
      },
      outputs: [{ name: "MODEL", type: "MODEL" }],
    },
    KSampler: {
      title: "KSampler",
      category: "Sampling",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        latent_image: { type: "LATENT", linkOnly: true },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 24, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 7, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "normal" },
        denoise: { type: "FLOAT", default: 1, min: 0.01, max: 1, step: 0.05 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    SLRelaySampler: {
      title: "SL Fast Sampler",
      category: "Sampling",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        latent_image: { type: "LATENT", linkOnly: true },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 24, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 4, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "simple" },
        denoise: { type: "FLOAT", default: 1, min: 0.01, max: 1, step: 0.05 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    SLRelayTurbo: {
      title: "SL Turbo 4K Sampler",
      category: "Sampling",
      inputs: {
        model: { type: "MODEL", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        hands: { type: "BBOX_DETECTOR", linkOnly: true },
        width: { type: "INT", default: 3840, min: 512, max: 4096, step: 64 },
        height: { type: "INT", default: 2160, min: 512, max: 4096, step: 64 },
        batch_size: { type: "INT", default: 1, min: 1, max: 8, step: 1 },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        change: { type: "FLOAT", default: 0.4, min: 0.05, max: 1, step: 0.05 },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    VAEDecode: {
      title: "VAE Decode",
      category: "Latent",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    VAEDecodeTiled: {
      title: "VAE Decode (Tiled)",
      category: "Latent",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        tile_size: { type: "INT", default: 512, min: 64, max: 2048, step: 64 },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    UpscaleModelLoader: {
      title: "Load Upscale Model",
      category: "Upscale",
      inputs: { model_name: { type: "COMBO", modelKey: "upscaleModels", default: "" } },
      outputs: [{ name: "UPSCALE_MODEL", type: "UPSCALE_MODEL" }],
    },
    ImageUpscaleWithModel: {
      title: "Upscale Image (using Model)",
      category: "Upscale",
      inputs: {
        upscale_model: { type: "UPSCALE_MODEL", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    SeedVR2LoadDiTModel: {
      title: "SeedVR2 Load DiT Model",
      category: "Upscale",
      inputs: {
        model: { type: "STRING", default: "seedvr2_ema_3b_fp8_e4m3fn.safetensors" },
        device: { type: "COMBO", options: ["cuda:0", "cpu"], default: "cuda:0" },
        blocks_to_swap: { type: "INT", default: 16, min: 0, max: 36, step: 1 },
        offload_device: { type: "COMBO", options: ["cpu", "none"], default: "cpu" },
      },
      outputs: [{ name: "SEEDVR2_DIT", type: "SEEDVR2_DIT" }],
    },
    SeedVR2LoadVAEModel: {
      title: "SeedVR2 Load VAE Model",
      category: "Upscale",
      inputs: {
        model: { type: "STRING", default: "ema_vae_fp16.safetensors" },
        device: { type: "COMBO", options: ["cuda:0", "cpu"], default: "cuda:0" },
        encode_tiled: { type: "BOOLEAN", default: true },
        decode_tiled: { type: "BOOLEAN", default: true },
      },
      outputs: [{ name: "SEEDVR2_VAE", type: "SEEDVR2_VAE" }],
    },
    SeedVR2VideoUpscaler: {
      title: "SeedVR2 1-Step Upscaler",
      category: "Upscale",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        dit: { type: "SEEDVR2_DIT", linkOnly: true },
        vae: { type: "SEEDVR2_VAE", linkOnly: true },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        resolution: { type: "INT", default: 2048, min: 256, max: 4096, step: 16 },
        batch_size: { type: "INT", default: 1, min: 1, max: 17, step: 1 },
        color_correction: { type: "COMBO", options: ["lab", "wavelet", "none"], default: "lab" },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    ImageScale: {
      title: "Upscale Image",
      category: "Image",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"], default: "lanczos" },
        width: { type: "INT", default: 1024, min: 64, max: 8192, step: 8 },
        height: { type: "INT", default: 1024, min: 64, max: 8192, step: 8 },
        crop: { type: "COMBO", options: ["disabled", "center"], default: "disabled" },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    ImageScaleBy: {
      title: "Upscale Image By",
      category: "Image",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["lanczos", "bicubic", "bilinear", "area", "nearest-exact"], default: "lanczos" },
        scale_by: { type: "FLOAT", default: 0.5, min: 0.05, max: 8, step: 0.05 },
      },
      outputs: [{ name: "IMAGE", type: "IMAGE" }],
    },
    LatentUpscaleBy: {
      title: "Upscale Latent By",
      category: "Latent",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        upscale_method: { type: "COMBO", options: ["bislerp", "bicubic", "bilinear", "area", "nearest-exact"], default: "bislerp" },
        scale_by: { type: "FLOAT", default: 1.5, min: 1.05, max: 4, step: 0.05 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    UltralyticsDetectorProvider: {
      title: "Ultralytics Detector Provider",
      category: "ADetailer",
      inputs: { model_name: { type: "COMBO", modelKey: "adetailerAll", default: "" } },
      outputs: [
        { name: "BBOX_DETECTOR", type: "BBOX_DETECTOR" },
        { name: "SEGM_DETECTOR", type: "SEGM_DETECTOR" },
      ],
    },
    SAMLoader: {
      title: "SAMLoader",
      category: "ADetailer",
      inputs: {
        model_name: { type: "COMBO", modelKey: "samModels", default: "" },
        device_mode: { type: "COMBO", options: ["AUTO", "Prefer GPU", "CPU"], default: "AUTO" },
      },
      outputs: [{ name: "SAM_MODEL", type: "SAM_MODEL" }],
    },
    FaceDetailer: {
      title: "FaceDetailer (ADetailer)",
      category: "ADetailer",
      inputs: {
        image: { type: "IMAGE", linkOnly: true },
        model: { type: "MODEL", linkOnly: true },
        clip: { type: "CLIP", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        bbox_detector: { type: "BBOX_DETECTOR", linkOnly: true },
        segm_detector_opt: { type: "SEGM_DETECTOR", linkOnly: true },
        sam_model_opt: { type: "SAM_MODEL", linkOnly: true },
        guide_size: { type: "FLOAT", default: 512, min: 64, max: 4096, step: 16 },
        guide_size_for: { type: "BOOLEAN", default: true },
        max_size: { type: "FLOAT", default: 1024, min: 256, max: 4096, step: 16 },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        steps: { type: "INT", default: 20, min: 1, max: 150, step: 1 },
        cfg: { type: "FLOAT", default: 7, min: 0.1, max: 30, step: 0.5 },
        sampler_name: { type: "COMBO", modelKey: "samplers", default: "euler" },
        scheduler: { type: "COMBO", modelKey: "schedulers", default: "normal" },
        denoise: { type: "FLOAT", default: 0.4, min: 0.01, max: 1, step: 0.05 },
        feather: { type: "INT", default: 5, min: 0, max: 100, step: 1 },
        noise_mask: { type: "BOOLEAN", default: true },
        force_inpaint: { type: "BOOLEAN", default: true },
        bbox_threshold: { type: "FLOAT", default: 0.5, min: 0.05, max: 1, step: 0.05 },
        bbox_dilation: { type: "INT", default: 10, min: -512, max: 512, step: 1 },
        bbox_crop_factor: { type: "FLOAT", default: 3.0, min: 1, max: 10, step: 0.1 },
        sam_detection_hint: { type: "COMBO", options: ["center-1", "horizontal-2", "vertical-2", "rect-4", "diamond-4", "mask-area", "mask-points", "mask-point-bbox", "none"], default: "center-1" },
        sam_dilation: { type: "INT", default: 0, min: -512, max: 512, step: 1 },
        sam_threshold: { type: "FLOAT", default: 0.93, min: 0, max: 1, step: 0.01 },
        sam_bbox_expansion: { type: "INT", default: 0, min: 0, max: 1000, step: 1 },
        sam_mask_hint_threshold: { type: "FLOAT", default: 0.7, min: 0, max: 1, step: 0.05 },
        sam_mask_hint_use_negative: { type: "COMBO", options: ["False", "Small", "Outter"], default: "False" },
        drop_size: { type: "INT", default: 10, min: 1, max: 8192, step: 1 },
        wildcard: { type: "STRING", default: "" },
        cycle: { type: "INT", default: 1, min: 1, max: 10, step: 1 },
      },
      outputs: [
        { name: "IMAGE", type: "IMAGE" },
        { name: "CROPPED_REFINED", type: "IMAGE" },
        { name: "CROPPED_ENHANCED", type: "IMAGE" },
        { name: "MASK", type: "MASK" },
        { name: "DETAILER_PIPE", type: "DETAILER_PIPE" },
        { name: "CNET_IMAGES", type: "IMAGE" },
      ],
    },
    // Video generation nodes
    EmptyLTXVLatentVideo: {
      title: "Empty LTXV Latent Video",
      category: "Video",
      inputs: {
        width: { type: "INT", default: 640, min: 256, max: 1920, step: 32 },
        height: { type: "INT", default: 384, min: 256, max: 1920, step: 32 },
        length: { type: "INT", default: 41, min: 9, max: 257, step: 8 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    LTXVImgToVideo: {
      title: "LTXV Img To Video",
      category: "Video",
      inputs: {
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        width: { type: "INT", default: 640, min: 256, max: 1920, step: 32 },
        height: { type: "INT", default: 384, min: 256, max: 1920, step: 32 },
        length: { type: "INT", default: 41, min: 9, max: 257, step: 8 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
        strength: { type: "FLOAT", default: 0.85, min: 0.05, max: 1, step: 0.05 },
      },
      outputs: [{ name: "positive", type: "CONDITIONING" }, { name: "negative", type: "CONDITIONING" }, { name: "latent", type: "LATENT" }],
    },
    LTXVConditioning: {
      title: "LTXV Conditioning",
      category: "Video",
      inputs: {
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        frame_rate: { type: "FLOAT", default: 24, min: 6, max: 60, step: 1 },
      },
      outputs: [{ name: "positive", type: "CONDITIONING" }, { name: "negative", type: "CONDITIONING" }],
    },
    EmptyHunyuanLatentVideo: {
      title: "Empty Wan Latent Video",
      category: "Video",
      inputs: {
        width: { type: "INT", default: 640, min: 256, max: 1920, step: 16 },
        height: { type: "INT", default: 384, min: 256, max: 1920, step: 16 },
        length: { type: "INT", default: 41, min: 5, max: 241, step: 4 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    WanImageToVideo: {
      title: "Wan Image To Video",
      category: "Video",
      inputs: {
        positive: { type: "CONDITIONING", linkOnly: true },
        negative: { type: "CONDITIONING", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        clip_vision_output: { type: "CLIP_VISION_OUTPUT", linkOnly: true },
        start_image: { type: "IMAGE", linkOnly: true },
        width: { type: "INT", default: 640, min: 256, max: 1920, step: 16 },
        height: { type: "INT", default: 384, min: 256, max: 1920, step: 16 },
        length: { type: "INT", default: 41, min: 5, max: 241, step: 4 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
      },
      outputs: [{ name: "positive", type: "CONDITIONING" }, { name: "negative", type: "CONDITIONING" }, { name: "latent", type: "LATENT" }],
    },
    Wan22ImageToVideoLatent: {
      title: "Wan 2.2 I2V Latent",
      category: "Video",
      inputs: {
        vae: { type: "VAE", linkOnly: true },
        start_image: { type: "IMAGE", linkOnly: true },
        width: { type: "INT", default: 640, min: 256, max: 1920, step: 32 },
        height: { type: "INT", default: 384, min: 256, max: 1920, step: 32 },
        length: { type: "INT", default: 41, min: 5, max: 241, step: 4 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    CLIPVisionEncode: {
      title: "CLIP Vision Encode",
      category: "Video",
      inputs: {
        clip_vision: { type: "CLIP_VISION", linkOnly: true },
        image: { type: "IMAGE", linkOnly: true },
        crop: { type: "COMBO", options: ["center", "none"], default: "center" },
      },
      outputs: [{ name: "CLIP_VISION_OUTPUT", type: "CLIP_VISION_OUTPUT" }],
    },
    ImageOnlyCheckpointLoader: {
      title: "Load Image-Only Checkpoint",
      category: "Video",
      inputs: { ckpt_name: { type: "COMBO", modelKey: "checkpoints", default: "" } },
      outputs: [{ name: "MODEL", type: "MODEL" }, { name: "CLIP_VISION", type: "CLIP_VISION" }, { name: "VAE", type: "VAE" }],
    },
    SVD_img2vid_Conditioning: {
      title: "SVD Img2Vid Conditioning",
      category: "Video",
      inputs: {
        clip_vision: { type: "CLIP_VISION", linkOnly: true },
        init_image: { type: "IMAGE", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
        width: { type: "INT", default: 512, min: 256, max: 1280, step: 64 },
        height: { type: "INT", default: 512, min: 256, max: 1280, step: 64 },
        video_frames: { type: "INT", default: 14, min: 6, max: 32, step: 1 },
        motion_bucket_id: { type: "INT", default: 127, min: 1, max: 255, step: 1 },
        fps: { type: "INT", default: 8, min: 1, max: 30, step: 1 },
        augmentation_level: { type: "FLOAT", default: 0.0, min: 0, max: 1, step: 0.05 },
      },
      outputs: [{ name: "positive", type: "CONDITIONING" }, { name: "negative", type: "CONDITIONING" }, { name: "latent", type: "LATENT" }],
    },
    CreateVideo: {
      title: "Create Video",
      category: "Video",
      inputs: {
        images: { type: "IMAGE", linkOnly: true },
        audio: { type: "AUDIO", linkOnly: true },
        fps: { type: "FLOAT", default: 16, min: 1, max: 60, step: 1 },
      },
      outputs: [{ name: "VIDEO", type: "VIDEO" }],
    },
    SaveVideo: {
      title: "Save Video",
      category: "Output",
      inputs: {
        video: { type: "VIDEO", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLM_Anim" },
        format: { type: "COMBO", options: ["auto", "mp4", "webm"], default: "mp4" },
        codec: { type: "COMBO", options: ["auto", "h264", "vp9"], default: "auto" },
      },
      outputs: [],
    },
    SaveAnimatedWEBP: {
      title: "Save Animated WEBP",
      category: "Output",
      inputs: {
        images: { type: "IMAGE", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLM_Anim" },
        fps: { type: "FLOAT", default: 16, min: 1, max: 60, step: 1 },
        lossless: { type: "BOOLEAN", default: false },
        quality: { type: "INT", default: 85, min: 10, max: 100, step: 5 },
        method: { type: "COMBO", options: ["default", "fastest", "slowest"], default: "default" },
      },
      outputs: [],
    },
    VHS_VideoCombine: {
      title: "Video Combine (VHS)",
      category: "Output",
      inputs: {
        images: { type: "IMAGE", linkOnly: true },
        audio: { type: "AUDIO", linkOnly: true },
        frame_rate: { type: "FLOAT", default: 16, min: 1, max: 60, step: 1 },
        format: { type: "COMBO", options: ["video/h264-mp4", "video/webm", "image/webp"], default: "video/h264-mp4" },
        filename_prefix: { type: "STRING", default: "SLM_Anim" },
      },
      outputs: [],
    },
    // Audio / Music generation nodes (ACE-Step 1.5)
    "TextEncodeAceStepAudio1.5": {
      title: "ACE-Step 1.5 Text & Lyrics",
      category: "Audio",
      inputs: {
        clip: { type: "CLIP", linkOnly: true },
        tags: { type: "TEXT", default: "" },
        lyrics: { type: "TEXT", default: "[instrumental]" },
        seed: { type: "INT", default: 42, min: 0, max: 2147483647, step: 1 },
        bpm: { type: "INT", default: 120, min: 40, max: 220, step: 1 },
        duration: { type: "FLOAT", default: 30, min: 10, max: 240, step: 5 },
        timesignature: { type: "STRING", default: "4" },
        language: { type: "STRING", default: "en" },
        cfg_scale: { type: "FLOAT", default: 2.0, min: 0.5, max: 8, step: 0.5 },
      },
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING" }],
    },
    EmptyAceStepLatentAudio: {
      title: "Empty ACE-Step Latent Audio",
      category: "Audio",
      inputs: {
        seconds: { type: "FLOAT", default: 30, min: 10, max: 240, step: 5 },
        batch_size: { type: "INT", default: 1, min: 1, max: 4, step: 1 },
      },
      outputs: [{ name: "LATENT", type: "LATENT" }],
    },
    VAEDecodeAudio: {
      title: "VAE Decode Audio",
      category: "Audio",
      inputs: {
        samples: { type: "LATENT", linkOnly: true },
        vae: { type: "VAE", linkOnly: true },
      },
      outputs: [{ name: "AUDIO", type: "AUDIO" }],
    },
    SaveAudioMP3: {
      title: "Save Audio MP3",
      category: "Output",
      inputs: {
        audio: { type: "AUDIO", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLM_Music" },
        quality: { type: "COMBO", options: ["V0", "128k", "320k"], default: "V0" },
      },
      outputs: [],
    },
    SaveAudio: {
      title: "Save Audio (FLAC / WAV)",
      category: "Output",
      inputs: {
        audio: { type: "AUDIO", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLM_Music" },
      },
      outputs: [],
    },
    SaveImage: {
      title: "Save Image",
      category: "Output",
      inputs: {
        images: { type: "IMAGE", linkOnly: true },
        filename_prefix: { type: "STRING", default: "SLMultitasker" },
      },
      outputs: [],
    },
    PreviewImage: {
      title: "Preview Image",
      category: "Output",
      inputs: { images: { type: "IMAGE", linkOnly: true } },
      outputs: [],
    },
  };

  function isLink(val) {
    return Array.isArray(val) && val.length === 2 && (typeof val[0] === "string" || typeof val[0] === "number") && Number.isInteger(val[1]);
  }

  function validateLink(outType, inType) {
    if (!outType || !inType) return true;
    if (outType === "*" || inType === "*") return true;
    return outType === inType;
  }

  // LiteGraph modes: 0 = Active, 2 = Mute (Never), 4 = Bypass
  const isMuted = node => Number(node?.mode) === 2;
  const isBypassed = node => Number(node?.mode) === 4;

  function guessNodeHeight(node) {
    if (node?.collapsed) return 32;
    const def = NODE_DEFS[node?.class_type];
    const inCount = Object.keys(node?.inputs || def?.inputs || {}).length;
    const outCount = (def?.outputs || []).length;
    let textExtra = 0;
    for (const k of Object.keys(node?.inputs || {})) {
      if (k === "text" || k === "prompt" || k === "tags" || k === "lyrics") textExtra += 42;
    }
    return 48 + Math.max(2, inCount + outCount) * 24 + textExtra;
  }

  function autoLayoutGraph(nodesMap) {
    const ids = Object.keys(nodesMap);
    const depth = {};
    const getDepth = (id, seen = new Set()) => {
      if (depth[id] != null) return depth[id];
      if (seen.has(id)) return 0;
      seen.add(id);
      const node = nodesMap[id];
      let d = 0;
      for (const v of Object.values(node?.inputs || {})) {
        if (isLink(v) && nodesMap[String(v[0])]) {
          d = Math.max(d, getDepth(String(v[0]), seen) + 1);
        }
      }
      depth[id] = d;
      return d;
    };
    ids.forEach(id => getDepth(id));
    const cols = {};
    for (const id of ids) {
      const c = depth[id] || 0;
      (cols[c] = cols[c] || []).push(id);
    }
    for (const [cStr, list] of Object.entries(cols)) {
      const c = Number(cStr);
      let curY = 48;
      for (const id of list) {
        nodesMap[id].x = 48 + c * 310;
        nodesMap[id].y = curY;
        curY += guessNodeHeight(nodesMap[id]) + 28;
      }
    }
    return nodesMap;
  }

  function workflowToGraph(apiJson = {}) {
    const nodes = {};
    for (const [id, raw] of Object.entries(apiJson || {})) {
      if (!raw || typeof raw !== "object" || !raw.class_type) continue;
      const def = NODE_DEFS[raw.class_type];
      nodes[String(id)] = {
        id: String(id),
        class_type: raw.class_type,
        title: raw._meta?.title || def?.title || raw.class_type,
        inputs: JSON.parse(JSON.stringify(raw.inputs || {})),
        mode: Number(raw.mode || 0),
        collapsed: Boolean(raw.collapsed),
        x: 0,
        y: 0,
      };
    }
    autoLayoutGraph(nodes);
    return { nodes, panX: 0, panY: 0, zoom: 1 };
  }

  // Merge newly compiled workflow from Form while preserving custom block positions, collapse & bypass/mute flags
  function reconcileGraphPreservingPositions(prevState, nextWorkflowJson = {}) {
    const nextState = workflowToGraph(nextWorkflowJson);
    const oldNodes = prevState?.nodes || {};

    // Index old nodes by id and also by "class_type|title" ordered list
    const bySignature = new Map();
    for (const oldN of Object.values(oldNodes)) {
      const sig = `${oldN.class_type}|${oldN.title || ""}`;
      if (!bySignature.has(sig)) bySignature.set(sig, []);
      bySignature.get(sig).push(oldN);
    }
    const sigCursor = new Map();

    for (const [id, nextN] of Object.entries(nextState.nodes)) {
      let matched = null;
      if (oldNodes[id] && oldNodes[id].class_type === nextN.class_type) {
        matched = oldNodes[id];
      } else {
        const sig = `${nextN.class_type}|${nextN.title || ""}`;
        const bucket = bySignature.get(sig);
        if (bucket?.length) {
          const cur = sigCursor.get(sig) || 0;
          if (cur < bucket.length) {
            matched = bucket[cur];
            sigCursor.set(sig, cur + 1);
          }
        }
      }
      if (matched && Number.isFinite(matched.x) && Number.isFinite(matched.y)) {
        nextN.x = matched.x;
        nextN.y = matched.y;
        nextN.collapsed = Boolean(matched.collapsed);
        nextN.mode = Number(matched.mode || 0);
      }
    }
    if (prevState) {
      nextState.panX = Number.isFinite(prevState.panX) ? prevState.panX : 0;
      nextState.panY = Number.isFinite(prevState.panY) ? prevState.panY : 0;
      nextState.zoom = Number.isFinite(prevState.zoom) ? prevState.zoom : 0.9;
    }
    return nextState;
  }

  // Strip muted nodes and wire around bypassed nodes before submitting to ComfyUI API
  function filterActiveWorkflow(graphState) {
    const src = graphState?.nodes || graphState || {};
    const resolveLink = (link, seen = new Set()) => {
      if (!isLink(link)) return link;
      const fromId = String(link[0]);
      const fromIdx = Number(link[1]);
      if (seen.has(fromId)) return undefined;
      const target = src[fromId];
      if (!target) return undefined;
      if (isMuted(target)) return undefined;
      if (!isBypassed(target)) return [fromId, fromIdx];

      seen.add(fromId);
      const def = NODE_DEFS[target.class_type];
      const outType = def?.outputs?.[fromIdx]?.type || "";
      // Try finding an input on the bypassed node whose type matches the requested output type, else first linked input
      let passThrough = null;
      for (const [ik, iv] of Object.entries(target.inputs || {})) {
        if (!isLink(iv)) continue;
        const inType = def?.inputs?.[ik]?.type || "";
        if (outType && inType === outType) {
          passThrough = iv;
          break;
        }
        if (!passThrough) passThrough = iv;
      }
      return passThrough ? resolveLink(passThrough, seen) : undefined;
    };

    const out = {};
    for (const [id, n] of Object.entries(src)) {
      if (!n || !n.class_type || isMuted(n) || isBypassed(n)) continue;
      const nextInputs = {};
      for (const [k, v] of Object.entries(n.inputs || {})) {
        if (isLink(v)) {
          const resolved = resolveLink(v);
          if (resolved !== undefined) nextInputs[k] = resolved;
        } else if (v !== undefined) {
          nextInputs[k] = JSON.parse(JSON.stringify(v));
        }
      }
      out[String(id)] = {
        class_type: n.class_type,
        inputs: nextInputs,
        ...(n.title ? { _meta: { title: n.title } } : {}),
      };
    }
    return out;
  }

  function graphToWorkflow(graphState) {
    const out = {};
    for (const [id, n] of Object.entries(graphState?.nodes || {})) {
      out[String(id)] = {
        class_type: n.class_type,
        inputs: JSON.parse(JSON.stringify(n.inputs || {})),
      };
      if (n.title) out[String(id)]._meta = { title: n.title };
      if (n.mode) out[String(id)].mode = Number(n.mode);
      if (n.collapsed) out[String(id)].collapsed = true;
    }
    return out;
  }

  // Two-way reverse sync: extract matching Studio / Animate / Music setting overrides from an edited graph
  function graphToStudioPatch(workflowJson = {}, mode = "simple") {
    const nodes = Object.entries(workflowJson || {}).map(([id, n]) => ({ id, ...(n || {}) })).filter(n => n.class_type);
    const active = nodes.filter(n => !isMuted(n) && !isBypassed(n));
    const patch = {};

    if (mode === "music") {
      const enc = active.find(n => n.class_type === "TextEncodeAceStepAudio1.5");
      if (enc?.inputs) {
        if (typeof enc.inputs.tags === "string") patch.prompt = enc.inputs.tags;
        if (typeof enc.inputs.lyrics === "string") patch.musicLyrics = enc.inputs.lyrics;
        if (Number.isFinite(Number(enc.inputs.bpm))) patch.musicBpm = Number(enc.inputs.bpm);
        if (Number.isFinite(Number(enc.inputs.duration))) patch.musicDuration = Number(enc.inputs.duration);
      }
      const ck = active.find(n => n.class_type === "CheckpointLoaderSimple");
      if (ck?.inputs?.ckpt_name) patch.musicModel = String(ck.inputs.ckpt_name);
      const ks = active.find(n => n.class_type === "KSampler");
      if (ks?.inputs) {
        if (Number.isFinite(Number(ks.inputs.steps))) patch.musicSteps = Number(ks.inputs.steps);
        if (Number.isFinite(Number(ks.inputs.cfg))) patch.musicCfg = Number(ks.inputs.cfg);
        if (ks.inputs.seed != null) patch.musicSeed = String(ks.inputs.seed);
      }
      return patch;
    }

    if (mode === "animate") {
      const pos = active.find(n => n.class_type === "CLIPTextEncode" && /positive/i.test(n._meta?.title || "")) || active.find(n => n.class_type === "CLIPTextEncode");
      const neg = active.find(n => n.class_type === "CLIPTextEncode" && /negative/i.test(n._meta?.title || ""));
      if (pos?.inputs?.text != null) patch.prompt = String(pos.inputs.text);
      if (neg?.inputs?.text != null) patch.negative = String(neg.inputs.text);
      const ks = active.find(n => n.class_type === "KSampler");
      if (ks?.inputs) {
        if (Number.isFinite(Number(ks.inputs.steps))) patch.animSteps = Number(ks.inputs.steps);
        if (Number.isFinite(Number(ks.inputs.cfg))) patch.animCfg = Number(ks.inputs.cfg);
        if (ks.inputs.seed != null) patch.animSeed = String(ks.inputs.seed);
      }
      const ltxI2v = active.find(n => n.class_type === "LTXVImgToVideo");
      if (ltxI2v?.inputs) {
        if (Number.isFinite(Number(ltxI2v.inputs.strength))) patch.animStrength = Number(ltxI2v.inputs.strength);
        if (Number.isFinite(Number(ltxI2v.inputs.width))) patch.animWidth = Number(ltxI2v.inputs.width);
        if (Number.isFinite(Number(ltxI2v.inputs.height))) patch.animHeight = Number(ltxI2v.inputs.height);
      }
      const wanI2v = active.find(n => n.class_type === "WanImageToVideo" || n.class_type === "EmptyHunyuanLatentVideo" || n.class_type === "EmptyLTXVLatentVideo");
      if (wanI2v?.inputs) {
        if (Number.isFinite(Number(wanI2v.inputs.width))) patch.animWidth = Number(wanI2v.inputs.width);
        if (Number.isFinite(Number(wanI2v.inputs.height))) patch.animHeight = Number(wanI2v.inputs.height);
      }
      if (active.some(n => n.class_type === "ForecastCache")) {
        patch.animCacheMode = "forecast";
      } else if (active.some(n => n.class_type === "ApplyFBCacheOnModel")) {
        patch.animCacheMode = "wavespeed";
      } else if (active.some(n => n.class_type === "TeaCache")) {
        patch.animCacheMode = "teacache";
      } else if (active.some(n => n.class_type === "MagCache")) {
        patch.animCacheMode = "magcache";
      } else if (active.some(n => n.class_type === "EasyCache")) {
        patch.animCacheMode = "easycache";
      } else if (nodes.some(n => ["ForecastCache", "ApplyFBCacheOnModel", "TeaCache", "MagCache", "EasyCache"].includes(n.class_type))) {
        patch.animCacheMode = "none";
      }
      return patch;
    }

    // Default: Studio image workflow reverse mapping
    const qwenPos = active.find(n => n.class_type === "TextEncodeQwenImageEdit");
    const posNode = qwenPos || active.find(n => n.class_type === "CLIPTextEncode" && /positive/i.test(n._meta?.title || "")) || active.find(n => n.class_type === "CLIPTextEncode");
    if (posNode?.inputs) {
      const pTxt = qwenPos ? posNode.inputs.prompt : posNode.inputs.text;
      if (typeof pTxt === "string") patch.prompt = pTxt;
    }
    const negNode = active.find(n => n.class_type === "CLIPTextEncode" && /negative/i.test(n._meta?.title || ""));
    if (negNode?.inputs && typeof negNode.inputs.text === "string") {
      patch.negative = negNode.inputs.text;
    }

    const ckptNode = active.find(n => n.class_type === "CheckpointLoaderSimple");
    if (ckptNode?.inputs?.ckpt_name) patch.checkpoint = String(ckptNode.inputs.ckpt_name);
    const unetNode = active.find(n => n.class_type === "UNETLoader" || n.class_type === "UnetLoaderGGUF");
    if (unetNode?.inputs?.unet_name) patch.checkpoint = String(unetNode.inputs.unet_name);
    const vaeNode = active.find(n => n.class_type === "VAELoader");
    if (vaeNode?.inputs?.vae_name) patch.vae = String(vaeNode.inputs.vae_name);
    const clipNode = active.find(n => n.class_type === "CLIPLoader" || n.class_type === "CLIPLoaderGGUF");
    if (clipNode?.inputs?.clip_name) patch.textEncoder = String(clipNode.inputs.clip_name);
    const clipSkipNode = active.find(n => n.class_type === "CLIPSetLastLayer");
    if (clipSkipNode?.inputs?.stop_at_clip_layer != null) {
      patch.clipSkip = Math.max(1, Math.min(12, Math.abs(Number(clipSkipNode.inputs.stop_at_clip_layer) || 1)));
    }

    const samplerNodes = active.filter(n => n.class_type === "KSampler" || n.class_type === "SLRelaySampler");
    const mainSampler = samplerNodes[0];
    if (mainSampler?.inputs) {
      if (Number.isFinite(Number(mainSampler.inputs.steps))) patch.steps = Number(mainSampler.inputs.steps);
      if (Number.isFinite(Number(mainSampler.inputs.cfg))) patch.cfg = Number(mainSampler.inputs.cfg);
      if (mainSampler.inputs.sampler_name) patch.sampler = String(mainSampler.inputs.sampler_name);
      if (mainSampler.inputs.scheduler) patch.scheduler = String(mainSampler.inputs.scheduler);
      if (mainSampler.inputs.seed != null) patch.seed = String(mainSampler.inputs.seed);
      if (Number.isFinite(Number(mainSampler.inputs.denoise)) && Number(mainSampler.inputs.denoise) < 1) {
        patch.denoise = Number(mainSampler.inputs.denoise);
      }
    }
    const turboNode = active.find(n => n.class_type === "SLRelayTurbo");
    if (turboNode?.inputs) {
      if (turboNode.inputs.seed != null) patch.seed = String(turboNode.inputs.seed);
      if (Number.isFinite(Number(turboNode.inputs.batch_size))) patch.batchSize = Number(turboNode.inputs.batch_size);
    }

    const latNode = active.find(n => n.class_type === "EmptyLatentImage");
    if (latNode?.inputs) {
      if (Number.isFinite(Number(latNode.inputs.width))) patch.width = Number(latNode.inputs.width);
      if (Number.isFinite(Number(latNode.inputs.height))) patch.height = Number(latNode.inputs.height);
      if (Number.isFinite(Number(latNode.inputs.batch_size))) patch.batchSize = Number(latNode.inputs.batch_size);
    }

    const loraNodes = nodes.filter(n => n.class_type === "LoraLoader" && n.inputs?.lora_name);
    if (loraNodes.length) {
      patch.loras = loraNodes.map(n => ({
        name: String(n.inputs.lora_name),
        strengthModel: Number.isFinite(Number(n.inputs.strength_model)) ? Number(n.inputs.strength_model) : 0.8,
        strengthClip: Number.isFinite(Number(n.inputs.strength_clip)) ? Number(n.inputs.strength_clip) : 0.8,
        enabled: !isMuted(n) && !isBypassed(n),
      }));
    }

    const cnApply = active.find(n => n.class_type === "ControlNetApplyAdvanced");
    if (cnApply?.inputs) {
      if (Number.isFinite(Number(cnApply.inputs.strength))) patch.controlNetStrength = Number(cnApply.inputs.strength);
      if (Number.isFinite(Number(cnApply.inputs.start_percent))) patch.controlNetStart = Number(cnApply.inputs.start_percent);
      if (Number.isFinite(Number(cnApply.inputs.end_percent))) patch.controlNetEnd = Number(cnApply.inputs.end_percent);
    }
    const cnLoad = active.find(n => n.class_type === "ControlNetLoader");
    if (cnLoad?.inputs?.control_net_name) patch.controlNetModel = String(cnLoad.inputs.control_net_name);

    const svDit = active.find(n => n.class_type === "SeedVR2LoadDiTModel");
    if (svDit?.inputs) {
      patch.upscaleBlockSwap = Number(svDit.inputs.blocks_to_swap || 0) > 0;
    }

    if (active.some(n => n.class_type === "ForecastCache")) {
      patch.cacheMode = "forecast";
    } else if (active.some(n => n.class_type === "ApplyFBCacheOnModel")) {
      patch.cacheMode = "wavespeed";
    } else if (active.some(n => n.class_type === "TeaCache")) {
      patch.cacheMode = "teacache";
    } else if (active.some(n => n.class_type === "MagCache")) {
      patch.cacheMode = "magcache";
    } else if (active.some(n => n.class_type === "EasyCache")) {
      patch.cacheMode = "easycache";
    } else if (nodes.some(n => ["ForecastCache", "ApplyFBCacheOnModel", "TeaCache", "MagCache", "EasyCache"].includes(n.class_type))) {
      patch.cacheMode = "none";
    }

    return patch;
  }

  function findCompatibleAddNodes(outType) {
    if (!outType) return Object.entries(NODE_DEFS).map(([cls, d]) => ({ class_type: cls, ...d }));
    const res = [];
    for (const [cls, def] of Object.entries(NODE_DEFS)) {
      const matchKey = Object.keys(def.inputs || {}).find(k => validateLink(outType, def.inputs[k]?.type));
      if (matchKey) res.push({ class_type: cls, matchKey, ...def });
    }
    return res;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      NODE_DEFS,
      CATEGORY_COLORS,
      SOCKET_COLORS,
      isLink,
      validateLink,
      isMuted,
      isBypassed,
      autoLayoutGraph,
      workflowToGraph,
      reconcileGraphPreservingPositions,
      filterActiveWorkflow,
      graphToWorkflow,
      graphToStudioPatch,
      findCompatibleAddNodes,
    };
  }
  if (typeof document === "undefined") return;

  // ---------- Authentic LiteGraph interactive canvas ----------
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

  function createGraphEditor({ stageEl, onChange, getModelLists, onZoomChange }) {
    if (!stageEl) return null;
    stageEl.innerHTML = `
      <div class="ng-viewport">
        <div class="ng-world">
          <svg class="ng-wires" width="6000" height="4000"></svg>
          <div class="ng-nodes"></div>
        </div>
        <div class="ng-box-sel" hidden></div>
        <canvas class="ng-minimap" width="168" height="108" title="Workflow minimap (click or drag to pan)"></canvas>
        <div class="ng-palette" hidden>
          <input type="text" class="ng-pal-q" placeholder="Search ComfyUI node (e.g. KSampler, SeedVR2, TeaCache)…" aria-label="Search ComfyUI node">
          <div class="ng-pal-list"></div>
        </div>
        <div class="ng-ctx" hidden></div>
      </div>`;
    const viewport = stageEl.querySelector(".ng-viewport");
    const world = stageEl.querySelector(".ng-world");
    const wiresSvg = stageEl.querySelector(".ng-wires");
    const nodesEl = stageEl.querySelector(".ng-nodes");
    const boxSelEl = stageEl.querySelector(".ng-box-sel");
    const minimapEl = stageEl.querySelector(".ng-minimap");
    const palEl = stageEl.querySelector(".ng-palette");
    const palQuery = stageEl.querySelector(".ng-pal-q");
    const palList = stageEl.querySelector(".ng-pal-list");
    const ctxMenuEl = stageEl.querySelector(".ng-ctx");

    let state = { nodes: {}, panX: 24, panY: 24, zoom: 0.9 };
    let selectedIds = new Set();
    let pendingLink = null; // { fromId, fromIdx, type, dragging, x, y }
    let dragState = null;
    let execInfo = { currentNode: "", executed: new Set(), pct: 0, step: 0, maxSteps: 0 };
    let paletteContext = null; // { worldX, worldY, fromLink? }

    const screenToWorld = (clientX, clientY) => {
      const vr = viewport.getBoundingClientRect();
      return {
        x: (clientX - vr.left - state.panX) / state.zoom,
        y: (clientY - vr.top - state.panY) / state.zoom,
      };
    };

    const drawMinimap = () => {
      if (!minimapEl) return;
      const ctx = minimapEl.getContext("2d");
      if (!ctx) return;
      const W = minimapEl.width, H = minimapEl.height;
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "rgba(18, 19, 24, 0.88)";
      ctx.fillRect(0, 0, W, H);
      const list = Object.values(state.nodes);
      if (!list.length) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of list) {
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + 250);
        maxY = Math.max(maxY, n.y + guessNodeHeight(n));
      }
      const pad = 120;
      minX -= pad; minY -= pad; maxX += pad; maxY += pad;
      const spanX = Math.max(400, maxX - minX);
      const spanY = Math.max(300, maxY - minY);
      const scale = Math.min((W - 12) / spanX, (H - 12) / spanY);
      const offX = (W - spanX * scale) / 2 - minX * scale;
      const offY = (H - spanY * scale) / 2 - minY * scale;

      for (const n of list) {
        const def = NODE_DEFS[n.class_type];
        const col = n.id === execInfo.currentNode ? "#22c55e" : (CATEGORY_COLORS[def?.category || "Custom"] || "#3f4250");
        ctx.fillStyle = col;
        ctx.globalAlpha = isMuted(n) ? 0.35 : 0.92;
        ctx.fillRect(n.x * scale + offX, n.y * scale + offY, Math.max(8, 240 * scale), Math.max(5, guessNodeHeight(n) * scale));
      }
      ctx.globalAlpha = 1;
      const vr = viewport.getBoundingClientRect();
      if (vr.width > 0 && vr.height > 0) {
        const vx = (-state.panX / state.zoom) * scale + offX;
        const vy = (-state.panY / state.zoom) * scale + offY;
        const vw = (vr.width / state.zoom) * scale;
        const vh = (vr.height / state.zoom) * scale;
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 1;
        ctx.strokeRect(vx, vy, vw, vh);
      }
      minimapEl._xform = { scale, offX, offY, vr };
    };

    const applyTransform = () => {
      world.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
      const step = Math.max(12, Math.round(24 * state.zoom));
      viewport.style.backgroundSize = `${step}px ${step}px`;
      viewport.style.backgroundPosition = `${Math.round(state.panX)}px ${Math.round(state.panY)}px`;
      onZoomChange?.(Math.round(state.zoom * 100));
      drawMinimap();
    };

    const socketPos = (el) => {
      const wr = world.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      return {
        x: (er.left + er.width / 2 - wr.left) / state.zoom,
        y: (er.top + er.height / 2 - wr.top) / state.zoom,
      };
    };

    const drawWires = () => {
      const paths = [];
      for (const [id, node] of Object.entries(state.nodes)) {
        const def = NODE_DEFS[node.class_type];
        for (const [k, v] of Object.entries(node.inputs || {})) {
          if (!isLink(v)) continue;
          const fromId = String(v[0]);
          const fromIdx = Number(v[1]);
          const fromNode = state.nodes[fromId];
          const outEl = nodesEl.querySelector(`[data-out="${CSS.escape(fromId)}:${fromIdx}"]`);
          const inEl = nodesEl.querySelector(`[data-in="${CSS.escape(id)}:${CSS.escape(k)}"]`);
          if (!outEl || !inEl) continue;
          const a = socketPos(outEl);
          const b = socketPos(inEl);
          const dx = Math.max(48, Math.abs(b.x - a.x) * 0.45);
          const sockType = NODE_DEFS[fromNode?.class_type]?.outputs?.[fromIdx]?.type || def?.inputs?.[k]?.type || "IMAGE";
          const col = SOCKET_COLORS[sockType] || "#94a3b8";
          const bypassed = isBypassed(node) || isBypassed(fromNode);
          const muted = isMuted(node) || isMuted(fromNode);
          const active = execInfo.currentNode && (execInfo.currentNode === id || execInfo.currentNode === fromId);
          paths.push(
            `<path class="ng-wire${bypassed ? " is-bypass" : ""}${muted ? " is-mute" : ""}${active ? " is-active" : ""}" ` +
            `data-unlink-node="${esc(id)}" data-unlink-key="${esc(k)}" ` +
            `d="M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}" stroke="${col}" />`
          );
        }
      }
      if (pendingLink?.dragging && pendingLink.fromEl) {
        const a = socketPos(pendingLink.fromEl);
        const b = { x: pendingLink.x, y: pendingLink.y };
        const dx = Math.max(40, Math.abs(b.x - a.x) * 0.45);
        const col = SOCKET_COLORS[pendingLink.type] || "#94a3b8";
        paths.push(`<path class="ng-wire-draft" d="M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}" stroke="${col}" />`);
      }
      wiresSvg.innerHTML = paths.join("");
    };

    const inferDynamicInputs = (node, def) => {
      const keys = [...new Set([...Object.keys(def?.inputs || {}), ...Object.keys(node.inputs || {})])];
      return keys.map(k => {
        const spec = def?.inputs?.[k];
        if (spec) return [k, spec];
        const v = node.inputs?.[k];
        if (isLink(v)) return [k, { type: "*", linkOnly: true }];
        if (typeof v === "boolean") return [k, { type: "BOOLEAN", default: v }];
        if (typeof v === "number") return [k, { type: Number.isInteger(v) ? "INT" : "FLOAT", default: v }];
        return [k, { type: typeof v === "string" && v.length > 50 ? "TEXT" : "STRING", default: v ?? "" }];
      });
    };

    const inferDynamicOutputs = (node, def) => {
      if (def?.outputs) return def.outputs;
      const found = [];
      for (const other of Object.values(state.nodes)) {
        for (const [k, v] of Object.entries(other.inputs || {})) {
          if (isLink(v) && String(v[0]) === String(node.id)) {
            const idx = Number(v[1]);
            const targetDef = NODE_DEFS[other.class_type];
            const t = targetDef?.inputs?.[k]?.type || "*";
            while (found.length <= idx) found.push({ name: t, type: t });
          }
        }
      }
      return found;
    };

    const renderNodes = () => {
      const lists = getModelLists?.() || {};
      nodesEl.innerHTML = Object.values(state.nodes).map(node => {
        const def = NODE_DEFS[node.class_type];
        const cat = def?.category || "Custom";
        const headBg = CATEGORY_COLORS[cat] || CATEGORY_COLORS.Custom;
        const outputs = inferDynamicOutputs(node, def);
        const inputs = inferDynamicInputs(node, def);
        const collapsed = Boolean(node.collapsed);
        const bypassed = isBypassed(node);
        const muted = isMuted(node);
        const isSel = selectedIds.has(node.id);
        const isExec = execInfo.currentNode === String(node.id);
        const isDone = execInfo.executed.has(String(node.id));

        const outs = collapsed ? "" : outputs.map((o, idx) => `
          <div class="ng-out-row">
            <span class="ng-lbl">${esc(o.name)}</span>
            <button type="button" class="ng-sock" data-out="${esc(node.id)}:${idx}" data-type="${esc(o.type)}" style="--sc:${SOCKET_COLORS[o.type] || "#94a3b8"}" title="Drag to connect ${esc(o.type)}"></button>
          </div>`).join("");

        const ins = collapsed ? "" : inputs.map(([k, spec]) => {
          const val = node.inputs[k];
          const linked = isLink(val);
          const isSock = Boolean(spec.linkOnly || linked);
          const sockCol = SOCKET_COLORS[spec.type] || "#94a3b8";
          const compat = Boolean(pendingLink && validateLink(pendingLink.type, spec.type) && pendingLink.fromId !== node.id);
          const incompat = Boolean(pendingLink && !compat);
          let widget = "";
          if (!linked && !spec.linkOnly) {
            if (spec.type === "COMBO") {
              const opts = spec.options || lists[spec.modelKey] || [];
              const cur = String(val ?? spec.default ?? "");
              const merged = cur && !opts.includes(cur) ? [cur, ...opts] : opts;
              widget = `<select class="ng-w" data-node="${esc(node.id)}" data-key="${esc(k)}">${merged.map(o => `<option value="${esc(o)}" ${o === cur ? "selected" : ""}>${esc(o)}</option>`).join("") || `<option value="">(none)</option>`}</select>`;
            } else if (spec.type === "TEXT") {
              widget = `<textarea class="ng-w" rows="2" data-node="${esc(node.id)}" data-key="${esc(k)}">${esc(val ?? "")}</textarea>`;
            } else if (spec.type === "BOOLEAN") {
              const checked = val === true || val === "true" || (val === undefined && spec.default === true);
              widget = `<input class="ng-w ng-chk" type="checkbox" data-chk="1" data-node="${esc(node.id)}" data-key="${esc(k)}" ${checked ? "checked" : ""}>`;
            } else if (spec.type === "INT" || spec.type === "FLOAT") {
              widget = `<input class="ng-w" type="number" data-num="1" data-node="${esc(node.id)}" data-key="${esc(k)}" value="${esc(val ?? spec.default ?? 0)}" step="${spec.step ?? (spec.type === "FLOAT" ? 0.1 : 1)}">`;
            } else {
              widget = `<input class="ng-w" type="text" data-node="${esc(node.id)}" data-key="${esc(k)}" value="${esc(val ?? "")}">`;
            }
          }
          return `
            <div class="ng-in-row">
              ${isSock ? `<button type="button" class="ng-sock${compat ? " compat" : ""}${incompat ? " incompat" : ""}" data-in="${esc(node.id)}:${esc(k)}" data-type="${esc(spec.type || "")}" style="--sc:${sockCol}" title="${esc(k)} (${esc(spec.type || "link")})"></button>` : ""}
              <label class="ng-lbl">${esc(k)}</label>
              ${widget}
            </div>`;
        }).join("");

        const showExecProg = isExec && execInfo.maxSteps > 0;
        const pct = showExecProg ? Math.min(100, Math.round((execInfo.step / execInfo.maxSteps) * 100)) : 0;

        return `
          <div class="ng-node${collapsed ? " is-collapsed" : ""}${bypassed ? " is-bypass" : ""}${muted ? " is-mute" : ""}${isSel ? " is-sel" : ""}${isExec ? " is-executing" : ""}${isDone && !isExec ? " is-done" : ""}" data-id="${esc(node.id)}" style="left:${node.x}px;top:${node.y}px">
            <div class="ng-head" data-drag="${esc(node.id)}" style="--ng-cat:${headBg}">
              <button type="button" class="ng-act ng-col" data-collapse="${esc(node.id)}" title="${collapsed ? "Expand node" : "Collapse node"}">${collapsed ? "▸" : "▾"}</button>
              <span class="ng-title" title="${esc(node.class_type)}">${esc(node.title || def?.title || node.class_type)}</span>
              <span class="ng-id">#${esc(node.id)}</span>
              <button type="button" class="ng-act${bypassed ? " on" : ""}" data-bypass="${esc(node.id)}" title="Bypass node (Ctrl+B)">B</button>
              <button type="button" class="ng-act${muted ? " on" : ""}" data-mute="${esc(node.id)}" title="Mute node (Ctrl+M)">M</button>
              <button type="button" class="ng-del" data-del="${esc(node.id)}" title="Delete node">×</button>
            </div>
            ${showExecProg ? `<div class="ng-exec-bar"><i style="width:${pct}%"></i><span>step ${execInfo.step}/${execInfo.maxSteps}</span></div>` : ""}
            ${collapsed ? "" : `
            <div class="ng-body">
              ${outs ? `<div class="ng-outs">${outs}</div>` : ""}
              ${ins ? `<div class="ng-ins">${ins}</div>` : ""}
            </div>`}
          </div>`;
      }).join("");
      applyTransform();
      requestAnimationFrame(drawWires);
    };

    const emitChange = () => onChange?.(graphToWorkflow(state));

    const closePopups = () => {
      if (palEl) palEl.hidden = true;
      if (ctxMenuEl) ctxMenuEl.hidden = true;
      paletteContext = null;
    };

    const openPalette = (clientX, clientY, fromLink = null) => {
      if (!palEl || !palQuery || !palList) return;
      closePopups();
      const vr = viewport.getBoundingClientRect();
      const wPt = screenToWorld(clientX, clientY);
      paletteContext = { worldX: Math.round(wPt.x), worldY: Math.round(wPt.y), fromLink };
      palEl.style.left = `${Math.max(8, Math.min(vr.width - 280, clientX - vr.left))}px`;
      palEl.style.top = `${Math.max(8, Math.min(vr.height - 260, clientY - vr.top))}px`;
      palEl.hidden = false;
      palQuery.value = "";
      renderPaletteList("");
      requestAnimationFrame(() => palQuery.focus());
    };

    const renderPaletteList = (q) => {
      if (!palList) return;
      const needle = String(q || "").trim().toLowerCase();
      const base = paletteContext?.fromLink
        ? findCompatibleAddNodes(paletteContext.fromLink.type)
        : Object.entries(NODE_DEFS).map(([class_type, d]) => ({ class_type, ...d }));
      const items = base.filter(d => !needle || d.title.toLowerCase().includes(needle) || d.class_type.toLowerCase().includes(needle) || d.category.toLowerCase().includes(needle)).slice(0, 32);
      palList.innerHTML = items.length
        ? items.map(it => `
          <button type="button" class="ng-pal-item" data-add-cls="${esc(it.class_type)}"${it.matchKey ? ` data-wire-key="${esc(it.matchKey)}"` : ""}>
            <span>${esc(it.title)}</span>
            <small>${esc(it.category)}</small>
          </button>`).join("")
        : `<div class="dim" style="padding:8px">No matching nodes</div>`;
    };

    palQuery?.addEventListener("input", () => renderPaletteList(palQuery.value));
    palQuery?.addEventListener("keydown", e => {
      if (e.key === "Escape") { e.preventDefault(); closePopups(); }
      if (e.key === "Enter") {
        e.preventDefault();
        const first = palList?.querySelector(".ng-pal-item");
        if (first) first.click();
      }
    });
    palList?.addEventListener("click", e => {
      const btn = e.target.closest("[data-add-cls]");
      if (!btn) return;
      const cls = btn.dataset.addCls;
      const ctx = paletteContext;
      const newId = addNodeInternal(cls, ctx?.worldX, ctx?.worldY);
      if (newId && ctx?.fromLink && btn.dataset.wireKey && state.nodes[newId]) {
        state.nodes[newId].inputs[btn.dataset.wireKey] = [ctx.fromLink.fromId, ctx.fromLink.fromIdx];
        renderNodes();
        emitChange();
      }
      closePopups();
    });

    const addNodeInternal = (classType, x, y) => {
      const def = NODE_DEFS[classType];
      if (!def) return "";
      const maxId = Math.max(0, ...Object.keys(state.nodes).map(v => Number(v) || 0));
      const id = String(maxId + 1);
      const lists = getModelLists?.() || {};
      const inputs = {};
      for (const [k, s] of Object.entries(def.inputs || {})) {
        if (s.linkOnly) continue;
        if (s.type === "COMBO") {
          const opts = s.options || lists[s.modelKey] || [];
          inputs[k] = opts.length ? opts[0] : (s.default ?? "");
        } else {
          inputs[k] = s.default ?? "";
        }
      }
      state.nodes[id] = {
        id,
        class_type: classType,
        title: def.title,
        inputs,
        mode: 0,
        collapsed: false,
        x: Number.isFinite(x) ? x : Math.round((-state.panX + 160) / state.zoom),
        y: Number.isFinite(y) ? y : Math.round((-state.panY + 120) / state.zoom),
      };
      renderNodes();
      emitChange();
      return id;
    };

    const deleteIds = (ids) => {
      const set = new Set(ids);
      for (const id of set) {
        delete state.nodes[id];
        selectedIds.delete(id);
      }
      for (const n of Object.values(state.nodes)) {
        for (const [k, v] of Object.entries(n.inputs || {})) {
          if (isLink(v) && set.has(String(v[0]))) delete n.inputs[k];
        }
      }
      renderNodes();
      emitChange();
    };

    const toggleModeFlag = (ids, targetMode) => {
      let changed = false;
      for (const id of ids) {
        const n = state.nodes[id];
        if (!n) continue;
        n.mode = n.mode === targetMode ? 0 : targetMode;
        changed = true;
      }
      if (changed) { renderNodes(); emitChange(); }
    };

    nodesEl.addEventListener("input", e => {
      const w = e.target.closest(".ng-w"); if (!w) return;
      const n = state.nodes[w.dataset.node]; if (!n) return;
      n.inputs[w.dataset.key] = w.dataset.chk ? w.checked : (w.dataset.num ? Number(w.value) : w.value);
      emitChange();
    });
    nodesEl.addEventListener("change", e => {
      const w = e.target.closest(".ng-w"); if (!w) return;
      const n = state.nodes[w.dataset.node]; if (!n) return;
      n.inputs[w.dataset.key] = w.dataset.chk ? w.checked : (w.dataset.num ? Number(w.value) : w.value);
      emitChange();
    });

    nodesEl.addEventListener("click", e => {
      const del = e.target.closest("[data-del]");
      if (del) { deleteIds([del.dataset.del]); return; }
      const col = e.target.closest("[data-collapse]");
      if (col) {
        const n = state.nodes[col.dataset.collapse];
        if (n) { n.collapsed = !n.collapsed; renderNodes(); }
        return;
      }
      const byp = e.target.closest("[data-bypass]");
      if (byp) { toggleModeFlag([byp.dataset.bypass], 4); return; }
      const mut = e.target.closest("[data-mute]");
      if (mut) { toggleModeFlag([mut.dataset.mute], 2); return; }

      const outSock = e.target.closest("[data-out]");
      if (outSock) {
        const [fromId, fromIdx] = outSock.dataset.out.split(":");
        pendingLink = { fromId, fromIdx: Number(fromIdx), type: outSock.dataset.type || "", fromEl: outSock, dragging: false };
        renderNodes();
        return;
      }
      const inSock = e.target.closest("[data-in]");
      if (inSock && pendingLink) {
        const [toId, toKey] = inSock.dataset.in.split(":");
        if (toId !== pendingLink.fromId && validateLink(pendingLink.type, inSock.dataset.type)) {
          state.nodes[toId].inputs[toKey] = [pendingLink.fromId, pendingLink.fromIdx];
          emitChange();
        }
        pendingLink = null;
        renderNodes();
      }
    });

    wiresSvg.addEventListener("click", e => {
      const wire = e.target.closest("[data-unlink-node]");
      if (!wire) return;
      const id = wire.dataset.unlinkNode, key = wire.dataset.unlinkKey;
      if (state.nodes[id] && isLink(state.nodes[id].inputs[key])) {
        delete state.nodes[id].inputs[key];
        renderNodes(); emitChange();
      }
    });

    nodesEl.addEventListener("pointerdown", e => {
      closePopups();
      const outSock = e.target.closest("[data-out]");
      if (outSock && e.button === 0) {
        e.stopPropagation();
        const [fromId, fromIdx] = outSock.dataset.out.split(":");
        const pt = screenToWorld(e.clientX, e.clientY);
        pendingLink = { fromId, fromIdx: Number(fromIdx), type: outSock.dataset.type || "", fromEl: outSock, dragging: true, x: pt.x, y: pt.y };
        dragState = { kind: "wire" };
        renderNodes();
        return;
      }
      const nodeCard = e.target.closest(".ng-node");
      if (nodeCard) {
        const nid = nodeCard.dataset.id;
        if (e.shiftKey) {
          if (selectedIds.has(nid)) selectedIds.delete(nid); else selectedIds.add(nid);
        } else if (!selectedIds.has(nid)) {
          selectedIds = new Set([nid]);
        }
        nodesEl.querySelectorAll(".ng-node").forEach(el => el.classList.toggle("is-sel", selectedIds.has(el.dataset.id)));
      }
      const head = e.target.closest("[data-drag]");
      if (!head || e.target.closest("button") || e.button !== 0) return;
      const id = head.dataset.drag;
      if (!selectedIds.has(id)) selectedIds = new Set([id]);
      const startMap = {};
      for (const sid of selectedIds) {
        const sn = state.nodes[sid];
        if (sn) startMap[sid] = { ox: sn.x, oy: sn.y };
      }
      dragState = { kind: "nodes", sx: e.clientX, sy: e.clientY, startMap };
      head.setPointerCapture?.(e.pointerId);
    });

    viewport.addEventListener("pointerdown", e => {
      if (e.target.closest(".ng-node") || e.target.closest(".ng-wire") || e.target.closest(".ng-minimap") || e.target.closest(".ng-palette") || e.target.closest(".ng-ctx")) return;
      closePopups();
      pendingLink = null;
      if (e.ctrlKey || e.shiftKey) {
        const vr = viewport.getBoundingClientRect();
        dragState = { kind: "box", sx: e.clientX - vr.left, sy: e.clientY - vr.top, vr };
      } else {
        selectedIds.clear();
        nodesEl.querySelectorAll(".ng-node.is-sel").forEach(el => el.classList.remove("is-sel"));
        dragState = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: state.panX, oy: state.panY };
      }
      viewport.setPointerCapture?.(e.pointerId);
    });

    viewport.addEventListener("dblclick", e => {
      if (e.target.closest(".ng-node") || e.target.closest(".ng-minimap") || e.target.closest(".ng-palette")) return;
      openPalette(e.clientX, e.clientY, null);
    });

    viewport.addEventListener("contextmenu", e => {
      const nodeEl = e.target.closest(".ng-node");
      if (!ctxMenuEl) return;
      e.preventDefault();
      const vr = viewport.getBoundingClientRect();
      if (nodeEl) {
        const id = nodeEl.dataset.id;
        if (!selectedIds.has(id)) selectedIds = new Set([id]);
        const n = state.nodes[id];
        ctxMenuEl.innerHTML = `
          <button type="button" data-ctx-act="bypass" data-id="${esc(id)}">${isBypassed(n) ? "Un-bypass" : "Bypass"} node (Ctrl+B)</button>
          <button type="button" data-ctx-act="mute" data-id="${esc(id)}">${isMuted(n) ? "Un-mute" : "Mute"} node (Ctrl+M)</button>
          <button type="button" data-ctx-act="collapse" data-id="${esc(id)}">${n?.collapsed ? "Expand" : "Collapse"} node</button>
          <button type="button" data-ctx-act="del" data-id="${esc(id)}" class="danger">Delete node</button>`;
      } else {
        ctxMenuEl.innerHTML = `
          <button type="button" data-ctx-act="add">+ Add node here…</button>
          <button type="button" data-ctx-act="fit">Fit workflow to view</button>
          <button type="button" data-ctx-act="layout">Auto-arrange blocks</button>`;
      }
      ctxMenuEl._clientX = e.clientX;
      ctxMenuEl._clientY = e.clientY;
      ctxMenuEl.style.left = `${Math.max(8, Math.min(vr.width - 190, e.clientX - vr.left))}px`;
      ctxMenuEl.style.top = `${Math.max(8, Math.min(vr.height - 160, e.clientY - vr.top))}px`;
      ctxMenuEl.hidden = false;
    });

    ctxMenuEl?.addEventListener("click", e => {
      const b = e.target.closest("[data-ctx-act]");
      if (!b) return;
      const act = b.dataset.ctxAct, id = b.dataset.id;
      const cx = ctxMenuEl._clientX, cy = ctxMenuEl._clientY;
      closePopups();
      if (act === "bypass") toggleModeFlag(selectedIds.size ? [...selectedIds] : [id], 4);
      else if (act === "mute") toggleModeFlag(selectedIds.size ? [...selectedIds] : [id], 2);
      else if (act === "collapse" && state.nodes[id]) { state.nodes[id].collapsed = !state.nodes[id].collapsed; renderNodes(); }
      else if (act === "del") deleteIds(selectedIds.size ? [...selectedIds] : [id]);
      else if (act === "add") openPalette(cx, cy, null);
      else if (act === "fit") fitView();
      else if (act === "layout") { autoLayoutGraph(state.nodes); renderNodes(); }
    });

    minimapEl?.addEventListener("pointerdown", e => {
      const m = minimapEl._xform;
      if (!m) return;
      const mr = minimapEl.getBoundingClientRect();
      const movePan = ev => {
        const mx = ev.clientX - mr.left, my = ev.clientY - mr.top;
        const wx = (mx - m.offX) / m.scale;
        const wy = (my - m.offY) / m.scale;
        state.panX = Math.round(m.vr.width / 2 - wx * state.zoom);
        state.panY = Math.round(m.vr.height / 2 - wy * state.zoom);
        applyTransform();
      };
      movePan(e);
      dragState = { kind: "minimap", movePan };
    });

    window.addEventListener("pointermove", e => {
      if (!dragState) return;
      if (dragState.kind === "minimap") {
        dragState.movePan(e);
      } else if (dragState.kind === "wire" && pendingLink) {
        const pt = screenToWorld(e.clientX, e.clientY);
        pendingLink.x = pt.x;
        pendingLink.y = pt.y;
        drawWires();
      } else if (dragState.kind === "nodes") {
        const dx = (e.clientX - dragState.sx) / state.zoom;
        const dy = (e.clientY - dragState.sy) / state.zoom;
        for (const [sid, orig] of Object.entries(dragState.startMap)) {
          const n = state.nodes[sid];
          if (!n) continue;
          n.x = Math.round(orig.ox + dx);
          n.y = Math.round(orig.oy + dy);
          const el = nodesEl.querySelector(`.ng-node[data-id="${CSS.escape(sid)}"]`);
          if (el) { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
        }
        drawWires();
        drawMinimap();
      } else if (dragState.kind === "pan") {
        state.panX = dragState.ox + (e.clientX - dragState.sx);
        state.panY = dragState.oy + (e.clientY - dragState.sy);
        applyTransform();
      } else if (dragState.kind === "box" && boxSelEl) {
        const cx = e.clientX - dragState.vr.left;
        const cy = e.clientY - dragState.vr.top;
        const left = Math.min(dragState.sx, cx), top = Math.min(dragState.sy, cy);
        const width = Math.abs(cx - dragState.sx), height = Math.abs(cy - dragState.sy);
        boxSelEl.hidden = false;
        boxSelEl.style.left = `${left}px`; boxSelEl.style.top = `${top}px`;
        boxSelEl.style.width = `${width}px`; boxSelEl.style.height = `${height}px`;
        dragState.box = { left, top, right: left + width, bottom: top + height };
      }
    });

    window.addEventListener("pointerup", e => {
      if (!dragState) return;
      if (dragState.kind === "wire" && pendingLink?.dragging) {
        const targetEl = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-in]");
        if (targetEl) {
          const [toId, toKey] = targetEl.dataset.in.split(":");
          if (toId !== pendingLink.fromId && validateLink(pendingLink.type, targetEl.dataset.type)) {
            state.nodes[toId].inputs[toKey] = [pendingLink.fromId, pendingLink.fromIdx];
            emitChange();
          }
          pendingLink = null;
          renderNodes();
        } else {
          const droppedLink = { fromId: pendingLink.fromId, fromIdx: pendingLink.fromIdx, type: pendingLink.type };
          pendingLink = null;
          renderNodes();
          if (Math.hypot(e.clientX, e.clientY) > 0 && !e.target.closest?.("[data-out]")) {
            openPalette(e.clientX, e.clientY, droppedLink);
          }
        }
      } else if (dragState.kind === "box") {
        if (boxSelEl) boxSelEl.hidden = true;
        if (dragState.box && dragState.box.right - dragState.box.left > 6) {
          const b = dragState.box;
          const nextSel = new Set();
          for (const n of Object.values(state.nodes)) {
            const sx = n.x * state.zoom + state.panX;
            const sy = n.y * state.zoom + state.panY;
            const sw = 240 * state.zoom;
            const sh = guessNodeHeight(n) * state.zoom;
            if (sx + sw >= b.left && sx <= b.right && sy + sh >= b.top && sy <= b.bottom) nextSel.add(n.id);
          }
          selectedIds = nextSel;
          nodesEl.querySelectorAll(".ng-node").forEach(el => el.classList.toggle("is-sel", selectedIds.has(el.dataset.id)));
        }
      }
      dragState = null;
    });

    viewport.addEventListener("wheel", e => {
      if (e.target.closest(".ng-pal-list") || e.target.closest("textarea.ng-w")) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.09 : 0.91;
      const nextZoom = Math.max(0.28, Math.min(1.65, state.zoom * factor));
      const vr = viewport.getBoundingClientRect();
      const cx = e.clientX - vr.left;
      const cy = e.clientY - vr.top;
      state.panX = cx - ((cx - state.panX) / state.zoom) * nextZoom;
      state.panY = cy - ((cy - state.panY) / state.zoom) * nextZoom;
      state.zoom = nextZoom;
      applyTransform();
    }, { passive: false });

    const fitView = () => {
      const list = Object.values(state.nodes);
      const vr = viewport.getBoundingClientRect();
      if (!list.length || !vr.width || !vr.height) {
        state.panX = 24; state.panY = 24; state.zoom = 0.9;
        applyTransform(); drawWires();
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of list) {
        minX = Math.min(minX, n.x);
        minY = Math.min(minY, n.y);
        maxX = Math.max(maxX, n.x + 265);
        maxY = Math.max(maxY, n.y + guessNodeHeight(n));
      }
      const pad = 48;
      const spanX = Math.max(300, maxX - minX);
      const spanY = Math.max(220, maxY - minY);
      const z = Math.max(0.32, Math.min(1.05, Math.min((vr.width - pad * 2) / spanX, (vr.height - pad * 2) / spanY)));
      state.zoom = z;
      state.panX = Math.round((vr.width - spanX * z) / 2 - minX * z);
      state.panY = Math.round((vr.height - spanY * z) / 2 - minY * z);
      applyTransform();
      drawWires();
    };

    const handleKey = (e) => {
      if (e.target.closest("input, textarea, select")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedIds.size) {
        e.preventDefault();
        deleteIds([...selectedIds]);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && selectedIds.size) {
        e.preventDefault();
        toggleModeFlag([...selectedIds], 4);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m" && selectedIds.size) {
        e.preventDefault();
        toggleModeFlag([...selectedIds], 2);
      } else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        fitView();
      }
    };

    return {
      loadWorkflow(apiJson, opts = {}) {
        const hadNodes = Object.keys(state.nodes).length > 0;
        state = opts.preservePositions && hadNodes
          ? reconcileGraphPreservingPositions(state, apiJson)
          : workflowToGraph(apiJson);
        if (!hadNodes || !opts.preservePositions) state.zoom = 0.88;
        renderNodes();
        if (opts.fit) requestAnimationFrame(fitView);
      },
      getWorkflow: () => graphToWorkflow(state),
      getActiveWorkflow: () => filterActiveWorkflow(state),
      addNode: (classType) => addNodeInternal(classType),
      refreshDropdowns: renderNodes,
      resetView() { fitView(); },
      fitView,
      zoomBy(mult) {
        const vr = viewport.getBoundingClientRect();
        const cx = vr.width / 2, cy = vr.height / 2;
        const nextZoom = Math.max(0.28, Math.min(1.65, state.zoom * mult));
        state.panX = cx - ((cx - state.panX) / state.zoom) * nextZoom;
        state.panY = cy - ((cy - state.panY) / state.zoom) * nextZoom;
        state.zoom = nextZoom;
        applyTransform();
        drawWires();
      },
      autoLayout() { autoLayoutGraph(state.nodes); renderNodes(); requestAnimationFrame(fitView); },
      setExecutionState(info = {}) {
        const nextCur = String(info.currentNode || "");
        const nextStep = Number(info.step || 0);
        const nextMax = Number(info.maxSteps || 0);
        const nextExec = new Set((info.executedNodes || []).map(String));
        const changed = nextCur !== execInfo.currentNode || nextStep !== execInfo.step || nextMax !== execInfo.maxSteps;
        execInfo = { currentNode: nextCur, executed: nextExec, pct: Number(info.pct || 0), step: nextStep, maxSteps: nextMax };
        if (!changed) return;
        nodesEl.querySelectorAll(".ng-node").forEach(el => {
          const nid = el.dataset.id;
          const isExec = nid === nextCur;
          const isDone = nextExec.has(nid) && !isExec;
          el.classList.toggle("is-executing", isExec);
          el.classList.toggle("is-done", isDone);
          let bar = el.querySelector(".ng-exec-bar");
          if (isExec && nextMax > 0) {
            const pct = Math.min(100, Math.round((nextStep / nextMax) * 100));
            if (!bar) {
              bar = document.createElement("div");
              bar.className = "ng-exec-bar";
              el.querySelector(".ng-head")?.after(bar);
            }
            bar.innerHTML = `<i style="width:${pct}%"></i><span>step ${nextStep}/${nextMax}</span>`;
          } else if (bar) {
            bar.remove();
          }
        });
        drawWires();
        drawMinimap();
      },
      clearExecutionState() {
        this.setExecutionState({ currentNode: "", executedNodes: [], step: 0, maxSteps: 0 });
      },
      handleKey,
      getLayoutSnapshot() {
        const nodes = {};
        for (const [id, n] of Object.entries(state.nodes)) {
          nodes[id] = { x: n.x, y: n.y, collapsed: Boolean(n.collapsed), mode: Number(n.mode || 0) };
        }
        return { nodes, panX: state.panX, panY: state.panY, zoom: state.zoom };
      },
      applyLayoutSnapshot(snap) {
        if (!snap || typeof snap !== "object") return;
        if (snap.nodes) {
          for (const [id, pos] of Object.entries(snap.nodes)) {
            if (state.nodes[id] && pos) {
              if (Number.isFinite(pos.x)) state.nodes[id].x = pos.x;
              if (Number.isFinite(pos.y)) state.nodes[id].y = pos.y;
              if (typeof pos.collapsed === "boolean") state.nodes[id].collapsed = pos.collapsed;
              if (Number.isFinite(pos.mode)) state.nodes[id].mode = pos.mode;
            }
          }
        }
        if (Number.isFinite(snap.panX)) state.panX = snap.panX;
        if (Number.isFinite(snap.panY)) state.panY = snap.panY;
        if (Number.isFinite(snap.zoom)) state.zoom = snap.zoom;
        renderNodes();
      },
    };
  }

  window.SLMultitaskerComfyGraph = {
    NODE_DEFS,
    CATEGORY_COLORS,
    SOCKET_COLORS,
    workflowToGraph,
    reconcileGraphPreservingPositions,
    filterActiveWorkflow,
    graphToWorkflow,
    graphToStudioPatch,
    autoLayoutGraph,
    validateLink,
    createGraphEditor,
  };
})();
