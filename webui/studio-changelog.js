// SL Multitasker: what each update brings. The "What's new" window reads this list, newest first.
//
// For every update that people will notice:
//   1. Copy the block below to the top of the list and fill it in.
//   2. Put the same version in webui/index.html, in the sl-ui-version meta tag and in the ?v= of studio-styles.css.
//   3. Run `npm test`. It fails if the versions differ, a tab name is wrong, or an `at` element doesn't exist.
//
//   {
//     version: "2027-01-05.1",          // date of the update, then a number that goes up within that day
//     title: "What the update is about",
//     items: [
//       {
//         title: "The change, in a few words",
//         text: "What people can do now, and where. One or two sentences.",
//         view: "images",               // chat, characters, libraries, images, 3d, coding, models or usage. Leave out for the whole app.
//         at: "#cm-engine",             // optional: the element that Show me points at. Without it, Show me points at the tab. With neither, there is no Show me.
//       },
//     ],
//   },
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerChangelog = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  return [
    {
      version: "2027-01-01.5",
      title: "ComfyUI Mirror view with two-way live sync",
      items: [
        { title: "ComfyUI Mirror canvas (G)", text: "Click ComfyUI Mirror or press G in Images to switch into a full dark LiteGraph node canvas. Edit widgets, wire or bypass blocks, drag from sockets to add compatible nodes, and switch back anytime — Studio, Animate / Video, and Music stay synced live in both directions.", view: "images", at: "#cm-mirror-toggle" },
      ],
    },
    {
      version: "2027-01-01.4",
      title: "New image & music models, voice cloning, OCR, KV cache and MCP",
      items: [
        { title: "FLUX.2 Klein, Z-Image-Turbo, Qwen-Image & ACE-Step 1.5", text: "In Images, generate with modern DiT families (including Qwen-Image editing), accelerate steps with SageAttention or TeaCache/MagCache, upscale cleanly with SeedVR2, or switch Studio Mode to Music for local ACE-Step 1.5 songs.", view: "images", at: "#cm-mode" },
        { title: "Zero-shot voice cloning in Chat", text: "Inside Voice chat, switch engine to Pocket TTS or Chatterbox Turbo and upload a short .wav clip to clone a voice locally.", view: "chat", at: "#voice-btn" },
        { title: "Scanned PDF & image OCR", text: "Libraries and chat documents now extract text from scans and images automatically via Kreuzberg OCR or your loaded vision model.", view: "libraries", at: "#l-body" },
        { title: "KV cache precision & Sparse MoE picks", text: "Click Context in Chat to pick f8_e4m3 (FP8), q8_0, q4_0 or TurboQuant KV cache compression, and check Models for Qwen3-Coder-Next, Qwen3.5, Gemma 4 and DeepSeek V3.2 picks.", view: "chat", at: "#ctx-btn" },
        { title: "Local MCP tools in Coding", text: "Click MCP above the Coding chat to connect local stdio tools like docling-mcp or loopback HTTP MCP servers; Pi asks before every tool call.", view: "coding", at: "#cd-mcp-btn" },
      ],
    },
    {
      version: "2027-01-01.3",
      title: "The best models for your PC come first",
      items: [
        { title: "What suits your PC is on top", text: "In Models, every search now starts with the models that run best on your graphics card and memory. Ones that are too big go last. Restart the app once first.", view: "models", at: "#src-tabs" },
        { title: "Fit tags for images and video", text: "Image and video models now say whether they fit your PC, as chat models do. A style add-on goes by the model that it needs.", view: "models", at: "#src-tabs" },
      ],
    },
    {
      version: "2027-01-01.2",
      title: "Video models in any style",
      items: [
        { title: "Find video models by style", text: "In Models, choose civitai.red, click Animation / Video and then a style: anime, realistic, 2.5D, 3D, cartoon and more. Restart the app once first.", view: "models", at: "#src-tabs" },
        { title: "Give your videos a style", text: "In Animate / Video, Find styles shows the ones made for your video model. Download one, then choose it under Style.", view: "images", at: "#cm-anim-engine" },
      ],
    },
    {
      version: "2027-01-01.1",
      title: "Videos find their files",
      items: [
        { title: "Your downloaded video models work", text: "Animate / Video now finds the files you already downloaded, so you don't need to get them again. Restart the app once first.", view: "images", at: "#cm-anim-engine" },
      ],
    },
    {
      version: "2026-12-31.6",
      title: "Your documents, and a memory",
      items: [
        { title: "Ask about a PDF or Office file", text: "In Chat, click + and Add documents, or drop the file on the chat. The reply shows which page it used, and a click on the number opens it there. Restart the app once first.", view: "chat", at: "#chat-more" },
        { title: "Found by meaning", text: "Your files are searched by what they say, not only by their words, even if you ask in another language. It takes one download and no graphics memory.", view: "libraries", at: "#l-body" },
        { title: "Models that remember you", text: "Mention something lasting about yourself and later chats know it. You see each new memory under the reply, with Undo. Story characters keep their own.", view: "characters", at: "#c-mem" },
      ],
    },
    {
      version: "2026-12-31.5",
      title: "Videos with sound",
      items: [
        { title: "Animate a picture, with sound", text: "In Images, open Animate / Video and choose LTX-2.5. It makes the video and its sound together, from a picture or only a text. Restart the app once first.", view: "images", at: "#cm-anim-engine" },
        { title: "One click gets the files", text: "The three new video models each have one Download button, which gets everything they need.", view: "images", at: "#cm-anim-engine" },
        { title: "The right shape", text: "With the new models, the video follows the shape of your picture. After your first one, you see about how long the next will take.", view: "images", at: "#cm-anim-engine" },
      ],
    },
    {
      version: "2026-12-31.4",
      title: "Talk with your models",
      items: [
        { title: "Voice conversations", text: "Click the microphone next to Send and just talk, in English, Italian or many other languages. The answer is read aloud while your model still writes it. Restart the app once first.", view: "chat", at: "#voice-btn" },
        { title: "Interrupt at any time", text: "Speak over a reply and it stops. Your model knows how much of it you heard. A quick “yeah” or “mhm” doesn't cut it off.", view: "chat", at: "#voice-btn" },
        { title: "A voice for each character", text: "Pick from ten voices above the message box while voice is on. Each character keeps its own.", view: "chat", at: "#voice-btn" },
      ],
    },
    {
      version: "2026-12-31.3",
      title: "A calmer Chat tab",
      items: [
        { title: "One + button", text: "Templates, images, Arena and Your look are now behind + in the message box. Characters, libraries and Web stay beside it.", view: "chat", at: "#chat-more" },
        { title: "Thinking is in Reply settings", text: "Set how much the model thinks there, next to creativity and reply length.", view: "chat", at: "#reply-pop" },
        { title: "Unload moved", text: "Click ⋯ next to the model's name to unload it or connect to another server.", view: "chat", at: "#model-more" },
      ],
    },
    {
      version: "2026-12-31.2",
      title: "Choose your models in 3D",
      items: [
        { title: "Three 3D models", text: "Under Create in 3D, choose TRELLIS.2 Turbo, TRELLIS.2 or Pixal3D. Restart the app once first.", view: "3d", at: "#t3-model" },
        { title: "Pick who draws", text: "Text to model now lets you choose the image model that draws the picture.", view: "3d", at: "#t3-source" },
      ],
    },
    {
      version: "2026-12-31.1",
      title: "Speed up your models",
      items: [
        { title: "Find each model's fastest settings", text: "In Models, click Speed up on a model, or Speed up all. The app looks for a small add-on that writes ahead for it, tests it on your PC, and keeps it only if replies get faster. Restart the app once first.", view: "models", at: "#m-local" },
      ],
    },
    {
      version: "2026-12-30.4",
      title: "The agent moves into the app",
      items: [
        { title: "No more terminal window", text: "Open a folder in Coding and say what to change in the AI chat. The Pi agent finds the files itself. Restart the app once first.", view: "coding", at: "#cd-ai-input" },
        { title: "A progress map", text: "Before it changes anything, the agent lists what it will do and in which files. Then it works on one file at a time, and the editor opens the one it is on.", view: "coding", at: "#cd-ai-input" },
        { title: "It asks first", text: "You see each file change and each command in the chat, and nothing happens until you click Save or Run.", view: "coding", at: "#cd-ai-provider" },
      ],
    },
    {
      version: "2026-12-30.3",
      title: "Web search in Chat",
      items: [
        { title: "Answers from the web", text: "Click Web under the message box, and your model can search the web and read pages while it answers. The reply shows what it looked up and its sources.", view: "chat", at: "#web-btn" },
      ],
    },
    {
      version: "2026-12-30.2",
      title: "Local coding agents",
      items: [
        { title: "An agent for your project", text: "Open a folder in Coding and click Agent. Pi, a small and quick coding agent, reads and changes the files by itself, on your own model.", view: "coding", at: "#cd-ai-provider" },
        { title: "Faster replies from some models", text: "Models with a built-in speed boost (MTP), such as Ornith 1.5 9B, now use it in Chat, Coding and the agent. Restart the app once to turn it on.", view: "models" },
      ],
    },
    {
      version: "2026-12-30.1",
      title: "Instructions you can read",
      items: [
        { title: "Written characters show up right away", text: "When you use Write it for me on a character, the Instructions it writes are now visible straight away. Before, the text was there but invisible until you typed in the box.", view: "characters" },
      ],
    },
    {
      version: "2026-12-29.7",
      title: "Text to model",
      items: [
        { title: "Describe a 3D model", text: "In 3D, click Text to model and say what you want. Your image model draws it first, and that picture becomes the 3D model.", view: "3d", at: "#t3-source" },
        { title: "Image to model", text: "Making a model from a picture now has its own section next to it.", view: "3d", at: "#t3-source" },
      ],
    },
    {
      version: "2026-12-29.6",
      title: "A tab for 3D models",
      items: [
        { title: "Build and look around", text: "Add shapes, then move, turn, resize and color them. Save the scene to your library, or export it for Blender or a 3D printer.", view: "3d", at: "#t3-shapes" },
        { title: "Import and find models", text: "Drop in GLB, glTF, OBJ, STL, PLY, FBX, 3MF or zip files. Find has free models from Poly Haven.", view: "3d", at: "#t3-tabs" },
        { title: "Turn a picture into 3D", text: "Choose a picture, or click Make 3D under an image in Images. ComfyUI does the work, after a one-time download.", view: "3d", at: "#t3-pic" },
      ],
    },
    {
      version: "2026-12-29.5",
      title: "SL Multitasker as a Windows app",
      items: [
        { title: "Install it like any other program", text: "Get the installer from the project's GitHub page. You start the app from the Start menu, and it needs no terminal. The code-llm command keeps working too." },
        { title: "Your chats come along", text: "The first time the app opens, it copies your chats, characters, libraries and settings from this window. After that, code-llm opens the app, so everything stays in one place." },
        { title: "It lives next to the clock", text: "Closing the app's window keeps models, downloads and images running. Click the cat next to the clock to open it again. Right-click it to restart, update or quit." },
      ],
    },
    {
      version: "2026-12-29.4",
      title: "Meet Tabby, and a tour you can try",
      items: [
        { title: "Tabby gives you tips", text: "The cat in the sidebar notices what you're doing and gives a tip when one fits. Click it for another. You can turn it off in its bubble or in Prefs.", at: "#buddy" },
        { title: "Learn by doing", text: "The tour now lets you try things yourself: open a tab, load a model, write a message. It moves on when you've done it, and you can skip any step.", at: "#hud-guide" },
        { title: "It knows your PC", text: "The tour and the tips look at your graphics card, memory and models, and tell you which model sizes run well.", view: "models", at: "#m-hw" },
      ],
    },
    {
      version: "2026-12-29.3",
      title: "A new launcher window",
      items: [
        { title: "The launcher matches the app", text: "Run code-llm in a terminal. Each row of the menu has its own colour, and the screen it opens uses the same one." },
        { title: "It always shows what is running", text: "The top line updates by itself and names the loaded model. Long lines wrap, so nothing is cut off." },
      ],
    },
    {
      version: "2026-12-29.2",
      title: "A guide and a tour",
      items: [
        { title: "See what changed", text: "This window opens once after each update. Show me takes you to the change. To read it again, click What's new at the top of the app.", at: "#hud-guide" },
        { title: "A tour of the app", text: "Short stops through every tab. New users get it the first time they open the app, and you can take it whenever you like.", at: "#views" },
        { title: "Turn them off", text: "In Prefs, choose whether the guide and the tour open by themselves, stay off until the next update, or stay off until you turn them back on.", at: "#qol-open-prefs" },
      ],
    },
    {
      version: "2026-12-28.14",
      title: "A new look",
      items: [
        { title: "One colour per tab", text: "A tab that is working fills up in its colour, so you can follow a download or an image from anywhere. If you prefer a single colour, pick one in Prefs.", at: "#views" },
        { title: "A simpler Images tab", text: "Prompt, checkpoint, shape, size and engine come first. Steps, CFG, seed, sampler and VAE moved to Fine-tuning.", view: "images", at: "#cm-tune" },
        { title: "Easier to read", text: "Colours are now readable in all 12 styles, and narrow windows no longer cut off controls.", at: "#qol-open-prefs" },
      ],
    },
    {
      version: "2026-12-28.13",
      title: "Cloud AIs in Coding, and 66 fixes",
      items: [
        { title: "Link ChatGPT, Claude, Gemini, Grok and others", text: "The coding chat can use a cloud AI as well as your local model. Click Link AIs to add one.", view: "coding", at: "#cd-ai-head" },
        { title: "Better replies in Chat", text: "Tables, lists and headings show properly and code is coloured. Drafts and unfinished replies survive a reload.", view: "chat", at: "#dock-inner" },
        { title: "Safer files in Coding", text: "Saving keeps line endings and encodings, new files never overwrite old ones, and each command runs in its own terminal tab.", view: "coding", at: "#cd-term" },
        { title: "Downloads you can trust", text: "A dropped connection is no longer saved as a finished model, and failed Hugging Face downloads can be retried.", view: "models", at: "#hud-dl-btn" },
        { title: "Complete backups", text: "A workspace backup now includes your characters and libraries. You find it in Prefs.", at: "#qol-open-prefs" },
      ],
    },
    {
      version: "2026-12-28.12",
      title: "4K images with Turbo",
      items: [
        { title: "Turbo", text: "Draws detailed 4K images in seconds with SDXL-type models. Choose it under Engine. It needs one download of about 400 MB.", view: "images", at: "#cm-engine" },
        { title: "Make 4K", text: "Enlarges a finished image and adds fine detail. The button is under the image.", view: "images", at: "#cm-preview" },
        { title: "Fix hands", text: "Finds hands in a Turbo picture and redraws them. It's off by default and needs a hand detector in ComfyUI.", view: "images", at: "#cm-hands-row" },
      ],
    },
    {
      version: "2026-12-28.7",
      title: "Faster images, and saving when you choose",
      items: [
        { title: "Fast engine", text: "Large pictures in less time on cards with little memory. It also does image to image and inpainting.", view: "images", at: "#cm-engine" },
        { title: "Images are temporary until you save them", text: "Click Save to keep one. ComfyUI deletes the rest when it restarts.", view: "images", at: "#cm-gallery" },
        { title: "Cleaner inpainting", text: "Everything outside your mask now stays exactly as it was.", view: "images", at: "#cm-i2i-details" },
      ],
    },
  ];
});
