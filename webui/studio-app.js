// SL Multitasker: what the page does differently inside the Windows app (desktop/).
// In a browser window none of it applies. The app may only call the commands listed in desktop/capabilities/studio.json.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerApp = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const invoke = root.__TAURI__?.core?.invoke || null;
  const NAMES = { chat: "Chat", images: "Images", "3d": "3D", coding: "Coding", models: "Models", night: "Night shift" };

  // What would be lost if the app stopped now. The app (desktop/src/main.rs) asks for this before it quits, restarts or updates.
  // Older images don't count: ComfyUI may have cleared them long ago.
  function whatIsBusy({ files = 0, gallery = [], isUnsaved = () => false, since = 0, tasks = {}, scene = false } = {}) {
    return {
      unsaved_files: files,
      unsaved_images: gallery.filter(im => isUnsaved(im) && im.at >= since).length,
      running: Object.keys(tasks).filter(k => tasks[k]?.active).map(k => NAMES[k] || k).concat(scene ? ["a 3D scene that isn't saved"] : []),
    };
  }

  if (!invoke || typeof document === "undefined") return { inApp: false, whatIsBusy };

  let since = Date.now();
  try {
    since = Number(sessionStorage.getItem("sl_multitasker_app_since")) || since;
    sessionStorage.setItem("sl_multitasker_app_since", String(since));
  } catch {}

  const $ = id => document.getElementById(id);
  function setUpdate(ready) {
    $("hud-update").hidden = !ready;
    $("app-update").textContent = ready ? "Install update" : "Check for updates";
  }

  document.documentElement.dataset.app = "windows";
  $("app-row").hidden = false;
  $("hud-update").onclick = $("app-update").onclick = () => invoke("update");
  $("offline-help").textContent = "Right-click the cat next to the clock and choose Restart if this doesn't go away.";
  invoke("app_info").then(info => {
    $("app-version").textContent = `Windows app, version ${info.version}`;
    setUpdate(info.updateReady);
  }).catch(() => {});

  return {
    inApp: true, whatIsBusy, setUpdate,
    quit: () => invoke("quit"),
    busy: () => whatIsBusy({
      files: root.SLMultitaskerCoding?.getUnsavedCount?.(),
      gallery: root.SLMultitaskerComfy?.getGallery?.(),
      isUnsaved: root.SLMultitaskerComfy?.isUnsaved,
      since,
      tasks: root.SLMultitaskerTasks?.snapshot?.(),
      scene: root.SLMultitasker3D?.isDirty?.(),
    }),
  };
});
