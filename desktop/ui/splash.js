// The start screen. It asks the app what is going on and shows it. The app opens the studio when it's ready.
const { invoke } = window.__TAURI__.core;
const $ = id => document.getElementById(id);

const SCREENS = {
  working: { title: "SL Multitasker" },
  needsEngine: {
    title: "One thing to set up",
    text: "SL Multitasker needs its engine, which runs the models. The right one for your PC is downloaded to C:\\Tools\\llama-cpp. That can be a few hundred MB.",
    button: "Set it up", action: "install_engine",
  },
  installing: { title: "Setting up", text: "This takes a few minutes. You can leave this window open and do something else." },
  failed: { title: "That didn't work", button: "Try again", action: "retry" },
};
let action = "", shown = "";

async function refresh() {
  try {
    const s = await invoke("status");
    const now = JSON.stringify(s);
    if (now !== shown) {
      shown = now;
      const screen = SCREENS[s.phase];
      document.body.dataset.phase = s.phase;
      $("title").textContent = screen.title;
      $("text").textContent = screen.text || s.text;
      action = screen.action || "";
      $("go").hidden = $("quit").hidden = !action;
      $("go").textContent = screen.button || "";
      const log = $("log"), atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 30;
      log.hidden = !s.log.length;
      log.textContent = s.log.join("\n");
      if (atEnd) log.scrollTop = log.scrollHeight;
    }
  } catch {}
  setTimeout(refresh, 300);
}

$("go").onclick = () => { $("go").hidden = $("quit").hidden = true; invoke(action); };
$("quit").onclick = () => invoke("quit");
refresh();
