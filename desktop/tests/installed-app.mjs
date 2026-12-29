// Installs the built app on a clean Windows machine and uses it the way a person would. Run by .github/workflows/windows-app.yml.
// It changes C:\Tools\llama-cpp and this user's app data, so don't run it on your own PC.
//   node installed-app.mjs <setup.exe> <repository folder> <folder for screenshots>
import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

if (!process.env.CI) throw new Error("Only for the build machine.");
const [setup, repo, shots] = process.argv.slice(2).map(p => path.resolve(p));
const BASE = "C:\\Tools\\llama-cpp", LOCAL = process.env.LOCALAPPDATA;
const EXE = path.join(LOCAL, "SL Multitasker", "sl-multitasker.exe");
const DATA = path.join(LOCAL, "io.github.slmultitasker"), OLD_PROFILE = path.join(LOCAL, "SLMultitasker", "AppProfile");
const PAGE = "http://localhost:8080/";
let p;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ps = (...args) => execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], { encoding: "utf8" });
const launcher = (...args) => ps("-File", path.join(BASE, "start-llama.ps1"), ...args);
const running = () => ps("-Command", "@(Get-Process sl-multitasker -ErrorAction SilentlyContinue).Count").trim() !== "0";
const listening = port => ps("-Command", `[bool](Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue)`).trim() === "True";
const say = t => console.log(`${new Date().toISOString().slice(11, 19)} ${t}`);

async function until(what, test, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let error;
  while (Date.now() < end) {
    try { const v = await test(); if (v) return v; } catch (e) { error = e; }
    await sleep(500);
  }
  shot("failed");
  if (p) console.log(await p.evaluate(() => document.getElementById("log")?.textContent || location.href).catch(String));
  if (fs.existsSync(BASE)) console.log(fs.readdirSync(BASE).join(" "));
  console.log(ps("-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'multitasker|webview2|msedge|llama|python|setup' } | ForEach-Object { $c = [string]$_.CommandLine; $_.Name + ' ' + $c.Substring(0, [Math]::Min(400, $c.Length)) }"));
  throw new Error(`Timed out: ${what}. ${error || ""}`);
}
function shot(name) {
  fs.mkdirSync(shots, { recursive: true });
  ps("-Command", `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.join(shots, name + ".png")}')`);
}
const press = key => ps("-Command", `(New-Object -ComObject WScript.Shell).AppActivate('SL Multitasker') | Out-Null; Start-Sleep -Milliseconds 400; Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.SendKeys]::SendWait('${key}')`);
const visible = () => ps("-Command", "$u = Add-Type -PassThru -Name U -Namespace W -MemberDefinition '[DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(IntPtr h);'; $u::IsWindowVisible($u::FindWindow([NullString]::Value, 'SL Multitasker'))").trim() === "True";

// The windows run without the graphics card, so the 3D tab needs the browser's own software drawing.
const webgl = () => {
  const gl = document.createElement("canvas").getContext("webgl2");
  return gl ? gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : "";
};

const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222" };
const open = () => spawn(EXE, { env, detached: true, stdio: "ignore" }).unref();
async function page(match, seconds) {
  const browser = await until("the app's window", () => chromium.connectOverCDP("http://127.0.0.1:9222"), seconds);
  return until(`a page at ${match}`, () => browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith(match)), seconds);
}
const kill = async () => { ps("-Command", "Stop-Process -Name sl-multitasker -Force -ErrorAction SilentlyContinue"); await until("the app to close", () => !running()); await sleep(2000); };

say("Install the app");
execFileSync(setup, ["/S"]);
await until("the program", () => fs.existsSync(EXE));
assert.ok(fs.existsSync(path.join(process.env.APPDATA, "Microsoft\\Windows\\Start Menu\\Programs\\SL Multitasker.lnk")), "no Start menu entry");

say("A PC without the engine: set it up from the app");
assert.ok(!fs.existsSync(path.join(BASE, "start-llama.ps1")));
open();
p = await page("http://tauri.localhost", 60);
await p.waitForSelector("#go:not([hidden])");
assert.strictEqual(await p.textContent("#title"), "One thing to set up");
shot("1-setup");
await p.click("#go");
await p.waitForFunction(() => document.body.dataset.phase === "installing");
await until("the engine", () => fs.existsSync(path.join(BASE, "llama-server.exe")) && fs.existsSync(path.join(BASE, "hf-get.cmd")), 150);
await until("the end of the setup", async () => {
  return p.url().startsWith(PAGE) || (await p.evaluate(() => document.body.dataset.phase)) === "failed";
}, 120);
await kill();

say("From here on, use the files of this commit");
ps("-Command", `Get-ChildItem '${repo}' -Exclude .git,desktop,node_modules | Copy-Item -Destination '${BASE}' -Recurse -Force`);
fs.rmSync(DATA, { recursive: true, force: true });
launcher("-app", "-restart", "-noUpdate");
assert.ok(listening(8080), "the server didn't start");

say("Chats made in the browser window move into the app");
const edge = ["C:\\Program Files (x86)", "C:\\Program Files"].map(d => path.join(d, "Microsoft\\Edge\\Application\\msedge.exe")).find(fs.existsSync);
spawn(edge, [`--app=${PAGE}`, `--user-data-dir=${OLD_PROFILE}`, "--no-first-run", "--disable-gpu", "--remote-debugging-port=9333"], { detached: true, stdio: "ignore" }).unref();
const old = await until("Edge", () => chromium.connectOverCDP("http://127.0.0.1:9333"));
const before = await until("the studio in Edge", () => old.contexts()[0].pages().find(x => x.url().startsWith(PAGE)));
await before.waitForLoadState();
const drawnInEdge = await before.evaluate(webgl);
await before.evaluate(async () => {
  localStorage.setItem("sl_test_chat", "Ciao, 你好 " + "x".repeat(200000));
  await new Promise((ok, no) => {
    const r = indexedDB.open("sl_test_db", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("s");
    r.onsuccess = () => { const t = r.result.transaction("s", "readwrite"); t.objectStore("s").put(new Blob(["library ".repeat(50000)]), "b"); t.oncomplete = ok; t.onerror = no; };
  });
});
await sleep(3000);
open();
await sleep(6000);
shot("2-chats-move");
assert.ok(!fs.existsSync(path.join(DATA, "EBWebView")), "the app must wait for the old window to close");
press("{ENTER}");
await until("its window", visible);
await sleep(5000);
shot("5-updated");
await kill(); // the installer opened it without the switch that lets this test look inside
open();
p = await page(PAGE, 90);
await p.waitForLoadState();
const moved = await p.evaluate(async () => {
  const db = await new Promise(ok => { const r = indexedDB.open("sl_test_db"); r.onsuccess = () => ok(r.result); });
  const blob = await new Promise(ok => { const q = db.transaction("s").objectStore("s").get("b"); q.onsuccess = () => ok(q.result); });
  return { chat: localStorage.getItem("sl_test_chat"), blob: blob && (await blob.text()).length };
});
assert.strictEqual(moved.chat, "Ciao, 你好 " + "x".repeat(200000));
assert.strictEqual(moved.blob, 400000);
assert.ok(fs.existsSync(path.join(OLD_PROFILE, "Default", "Local Storage")), "the original must stay");

say("The studio inside the app");
await until("the app row in Prefs", () => p.evaluate(() => !document.getElementById("app-row").hidden && /version \d/.test(document.getElementById("app-version").textContent)));
assert.match(await p.evaluate(() => window.__TAURI__.core.invoke("install_engine").then(() => "allowed", e => String(e))), /not allowed/i);
assert.strictEqual(await p.evaluate(() => JSON.stringify(window.SLMultitaskerApp.busy())), '{"unsaved_files":0,"unsaved_images":0,"running":[]}');
await until("the helper", () => p.evaluate(() => fetch("http://localhost:8081/shutdown/status").then(r => r.ok)));
const drawnBy = { app: await p.evaluate(webgl), edge: drawnInEdge };
console.log(JSON.stringify(drawnBy));
assert.ok(drawnBy.app && drawnBy.edge, "the 3D tab can't draw");
await p.evaluate(() => { location.href = "http://localhost:8188/"; });
await sleep(1500);
assert.ok(p.url().startsWith(PAGE), "other sites must not open in the app's window");
ps("-Command", "Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue");
await sleep(1000);
shot("3-studio");

say("Closing the window keeps the app running, and code-llm opens it again");
ps("-Command", "Get-Process sl-multitasker | ForEach-Object { [void]$_.CloseMainWindow() }");
await sleep(3000);
shot("4-closed");
press("{ENTER}");
await until("the window to hide", () => !visible());
assert.ok(running() && listening(8080));
const out = launcher("-chat", "-noUpdate");
assert.match(out, /Opened in the SL Multitasker app/);
await until("the window to come back", visible);
assert.strictEqual(ps("-Command", "@(Get-Process sl-multitasker).Count").trim(), "1");

say("Installing an update over the running app");
const pid = ps("-Command", "(Get-Process sl-multitasker).Id").trim();
execFileSync(setup, ["/P", "/R", "/UPDATE"]);
await until("the app to reopen", () => running() && ps("-Command", "(Get-Process sl-multitasker).Id").trim() !== pid);
await until("its window", visible);
await sleep(5000);
shot("5-updated");
await kill(); // the installer opened it without the switch that lets this test look inside
open();
p = await page(PAGE, 90);
await until("the chats after the update", () => p.evaluate(() => localStorage.getItem("sl_test_chat")?.startsWith("Ciao")));
assert.ok(listening(8080));

say("Shut down in the page quits the app");
await p.evaluate(() => document.getElementById("stop-btn").click());
await p.click("#stop-confirm");
await until("everything to stop", () => !running() && !listening(8080) && !listening(8081));

say("Uninstall");
open();
await page(PAGE, 90);
await kill();
execFileSync(path.join(path.dirname(EXE), "uninstall.exe"), ["/S"]);
await until("the program to go", () => !fs.existsSync(EXE));
await until("the services to stop", () => !listening(8080) && !listening(8081));
assert.ok(fs.existsSync(path.join(BASE, "start-llama.ps1")), "code-llm must keep working");
say("All good");
process.exit(0);
