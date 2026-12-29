//! SL Multitasker as a Windows app: a window, a tray icon, and the same background services that code-llm starts.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod chats;
mod engine;
mod update;

use engine::Line;
use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    os::windows::process::CommandExt,
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::channel,
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{
    menu::{MenuBuilder, MenuItem},
    path::BaseDirectory,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    window::Color,
    AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry,
};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

const TITLE: &str = "SL Multitasker";
// The window draws without the graphics card, like the one code-llm opens, so all of its memory is left for models.
// The first switch is what Tauri sets by itself when nothing is given here.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disable-gpu --disable-gpu-compositing --disable-gpu-shader-disk-cache";

/// Our switches, plus those from WebView2's own variable for developers, which would otherwise be ignored next to ours.
fn browser_args() -> String {
    format!("{BROWSER_ARGS} {}", std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default()).trim().to_string()
}

/// What the start screen shows.
#[derive(Clone, Default, Serialize)]
struct Status {
    phase: Phase,
    text: String,
    log: Vec<String>,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    #[default]
    Working,
    NeedsEngine,
    Installing,
    Failed,
}

#[derive(Default)]
struct Shared {
    status: Mutex<Status>,
    splash: Mutex<Option<Url>>,
    /// One start, update or stop at a time.
    busy: AtomicBool,
    update_ready: AtomicBool,
    update_item: Mutex<Option<MenuItem<Wry>>>,
}

impl Shared {
    fn show(&self, phase: Phase, text: impl Into<String>) {
        let mut s = self.status.lock().unwrap();
        if phase != s.phase {
            s.log.clear();
        }
        (s.phase, s.text) = (phase, text.into());
    }
    fn log(&self, line: String) {
        let mut s = self.status.lock().unwrap();
        s.log.push(line);
        let extra = s.log.len().saturating_sub(200);
        s.log.drain(..extra);
    }
}

fn shared(app: &AppHandle) -> State<'_, Shared> {
    app.state::<Shared>()
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn show_window(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn dialog(level: MessageLevel, title: &str, text: &str, buttons: MessageButtons) -> MessageDialogResult {
    MessageDialog::new().set_level(level).set_title(TITLE).set_description(format!("{title}\n\n{text}")).set_buttons(buttons).show()
}

fn tell(level: MessageLevel, title: &str, text: &str) {
    dialog(level, title, text, MessageButtons::Ok);
}

fn ask(title: &str, text: &str, yes: &str, no: &str) -> bool {
    dialog(MessageLevel::Info, title, text, MessageButtons::OkCancelCustom(yes.into(), no.into())) == MessageDialogResult::Custom(yes.into())
}

/// Runs a job in the background unless another one is running.
fn job(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    if shared(app).busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        work(&app);
        shared(&app).busy.store(false, Ordering::SeqCst);
    });
}

// ---------- Start, install, update, quit ----------

fn show_splash(app: &AppHandle) {
    let splash = shared(app).splash.lock().unwrap().clone();
    if let (Some(w), Some(url)) = (window(app), splash) {
        let _ = w.navigate(url);
    }
}

/// Runs the launcher and shows its steps. Returns its last error or warning, if it had one.
fn run_launcher(app: &AppHandle, args: &[&str]) -> String {
    let (mut error, mut warning) = (String::new(), String::new());
    let done = engine::run(engine::launcher(args), |line| match line {
        Line::Step(t) => shared(app).show(Phase::Working, t),
        Line::Warn(t) => warning = t,
        Line::Error(t) => error = t,
        Line::Other(_) => {}
    });
    match done {
        Err(e) => format!("Windows PowerShell could not be started. {e}"),
        Ok(_) if error.is_empty() => warning,
        Ok(_) => error,
    }
}

/// Starts the services if needed, then opens the studio in the window.
fn start(app: &AppHandle, fresh: bool, check_updates: bool) {
    let s = shared(app);
    if !engine::installed() {
        s.show(Phase::NeedsEngine, "");
        return;
    }
    s.show(Phase::Working, "Starting SL Multitasker...");
    let mut args = vec!["-app"];
    if !engine::script_knows_app() {
        run_launcher(app, &["-update"]);
        if !engine::script_knows_app() {
            s.show(Phase::Failed, "This app needs a newer build of SL Multitasker, and it could not be downloaded. Check your internet connection.");
            return;
        }
    }
    // An update restarts the helper and ComfyUI, so it only installs by itself when nothing is running yet.
    if !check_updates || engine::online() {
        args.push("-noUpdate");
    }
    if fresh {
        args.push("-restart");
    }
    let note = run_launcher(app, &args);
    // The launcher returns when the port is open. The page can need a moment longer.
    if engine::wait_online() {
        if let (Some(w), Ok(url)) = (window(app), Url::parse(&engine::page_url())) {
            let _ = w.navigate(url);
        }
    } else {
        s.show(Phase::Failed, if note.is_empty() { "The background services didn't start.".into() } else { note });
    }
}

fn install(app: &AppHandle) {
    let s = shared(app);
    s.show(Phase::Installing, "Installing...");
    let script = match app.path().resolve("install.ps1", BaseDirectory::Resource) {
        Ok(p) => p,
        Err(e) => return s.show(Phase::Failed, format!("The installer is missing from the app. {e}")),
    };
    let _ = engine::run(engine::installer(&script), |line| {
        let (Line::Step(t) | Line::Warn(t) | Line::Error(t) | Line::Other(t)) = line;
        s.log(t);
    });
    if engine::installed() {
        start(app, false, false);
    } else {
        let log = s.status.lock().unwrap().log.clone();
        s.show(Phase::Failed, "The installation didn't finish.");
        log.into_iter().for_each(|l| s.log(l));
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Busy {
    unsaved_files: u32,
    unsaved_images: u32,
    running: Vec<String>,
}

/// Asks the studio what would be lost. The page fills this in (webui/studio-app.js).
fn busy(app: &AppHandle) -> Busy {
    let Some(w) = window(app) else { return Busy::default() };
    let (tx, rx) = channel();
    let _ = w.eval_with_callback("window.SLMultitaskerApp?.busy?.() ?? {}", move |json| {
        let _ = tx.send(json);
    });
    let json = rx.recv_timeout(Duration::from_secs(2)).unwrap_or_default();
    serde_json::from_str(&json).unwrap_or_default()
}

fn losses(b: &Busy) -> Vec<String> {
    let count = |n: u32, one: &str, many: &str| if n == 1 { format!("1 {one}") } else { format!("{n} {many}") };
    let mut out = Vec::new();
    if b.unsaved_files > 0 {
        out.push(format!("{} in Coding", count(b.unsaved_files, "unsaved file", "unsaved files")));
    }
    if b.unsaved_images > 0 {
        out.push(format!("{} that you haven't saved", count(b.unsaved_images, "image or video", "images or videos")));
    }
    if !b.running.is_empty() {
        out.push(format!("Work in progress: {}", b.running.join(", ")));
    }
    out
}

/// True if nothing would be lost, or if the person is fine with it.
fn may_stop(app: &AppHandle, title: &str, yes: &str) -> bool {
    let lost = losses(&busy(app));
    lost.is_empty() || ask(title, &format!("You would lose:\n{}", lost.iter().map(|l| format!("- {l}")).collect::<Vec<_>>().join("\n")), yes, "Cancel")
}

fn restart(app: &AppHandle) {
    if may_stop(app, "Restart SL Multitasker?", "Restart") {
        show_window(app);
        shared(app).show(Phase::Working, "Restarting...");
        show_splash(app);
        start(app, true, false);
    }
}

fn set_update_ready(app: &AppHandle, ready: bool) {
    let s = shared(app);
    s.update_ready.store(ready, Ordering::SeqCst);
    if let Some(item) = s.update_item.lock().unwrap().as_ref() {
        let _ = item.set_text(if ready { "Install update" } else { "Check for updates" });
    }
    if let Some(w) = window(app) {
        let _ = w.eval(format!("window.SLMultitaskerApp?.setUpdate?.({ready})"));
    }
}

fn check_and_update(app: &AppHandle) {
    let build = update::new_build();
    if build != Some(true) && update::new_program().is_none() {
        set_update_ready(app, false);
        match build {
            Some(_) => tell(MessageLevel::Info, "You're up to date", "SL Multitasker has no newer version."),
            None => tell(MessageLevel::Warning, "No answer from GitHub", "The app couldn't check for updates. Check your internet connection and try again."),
        }
        return;
    }
    set_update_ready(app, true);
    let lost = losses(&busy(app));
    let text = if lost.is_empty() {
        "SL Multitasker will restart. Your chats, models and settings stay as they are.".to_string()
    } else {
        format!("SL Multitasker will restart, and you would lose:\n{}", lost.iter().map(|l| format!("- {l}")).collect::<Vec<_>>().join("\n"))
    };
    if !ask("An update is ready", &text, "Update now", "Later") {
        return;
    }
    show_window(app);
    shared(app).show(Phase::Working, "Updating...");
    show_splash(app);
    let mut problem = String::new();
    if build == Some(true) {
        run_launcher(app, &["-app", "-update"]);
        if update::new_build() == Some(true) {
            problem = "The new build couldn't be downloaded, so you still have the previous one.".into();
        }
    }
    if let Some(release) = update::new_program() {
        shared(app).show(Phase::Working, format!("Downloading version {}...", release.version));
        match update::download(&release, &std::env::temp_dir().join("sl-multitasker-app")) {
            Ok(setup) => {
                // Passive: a progress bar and no questions. It opens the app again when it's done.
                match Command::new(setup).raw_arg("/P /R /UPDATE").spawn() {
                    Ok(_) => return app.exit(0),
                    Err(e) => problem = format!("The installer could not be started. {e}"),
                }
            }
            Err(e) => problem = e,
        }
    }
    set_update_ready(app, !problem.is_empty());
    start(app, false, false);
    if !problem.is_empty() {
        tell(MessageLevel::Warning, "The update didn't finish", &problem);
    }
}

fn quit_all(app: &AppHandle) {
    if may_stop(app, "Quit SL Multitasker?", "Quit") {
        if let Some(w) = window(app) {
            let _ = w.hide();
        }
        engine::stop();
        app.exit(0);
    }
}

/// Looks for updates every six hours while the app stays open.
fn watch_for_updates(app: AppHandle) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(60));
        if std::env::var("SL_NO_UPDATE").as_deref() != Ok("1") && engine::installed() && (update::new_build() == Some(true) || update::new_program().is_some()) {
            set_update_ready(&app, true);
        }
        thread::sleep(Duration::from_secs(6 * 60 * 60));
    });
}

// ---------- Commands for the start screen and the studio (see capabilities/) ----------

#[tauri::command]
fn status(state: State<'_, Shared>) -> Status {
    state.status.lock().unwrap().clone()
}

#[tauri::command]
fn retry(app: AppHandle) {
    job(&app, |app| start(app, true, false));
}

#[tauri::command]
fn install_engine(app: AppHandle) {
    job(&app, install);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    update_ready: bool,
}

#[tauri::command]
fn app_info(state: State<'_, Shared>) -> AppInfo {
    AppInfo { version: env!("CARGO_PKG_VERSION"), update_ready: state.update_ready.load(Ordering::SeqCst) }
}

#[tauri::command]
fn update(app: AppHandle) {
    job(&app, check_and_update);
}

/// For the page's own Shut down button, which has already asked and stopped the services.
#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

// ---------- Window and tray ----------

/// Before the window opens for the first time: bring the chats over from the browser window of code-llm.
fn bring_chats(app: &AppHandle) {
    let (Some(old), Ok(new)) = (chats::browser_profile(), app.path().app_local_data_dir()) else { return };
    loop {
        match chats::bring_over(&old, &new) {
            Ok(chats::Copied::Yes | chats::Copied::NothingToDo) => return,
            Ok(chats::Copied::InUse) => {
                let go = ask(
                    "Your chats and settings move into the app",
                    "SL Multitasker is still open in its browser window. It has to close first, so that everything comes along.",
                    "Close it and continue",
                    "Cancel",
                );
                if !go {
                    std::process::exit(0);
                }
                chats::close_browser_window(&old);
            }
            Err(e) => {
                let again = ask(
                    "Your chats couldn't be copied",
                    &format!("They are still safe in the browser window that code-llm opens.\n\n{e}"),
                    "Try again",
                    "Start without them",
                );
                if !again {
                    return;
                }
            }
        }
    }
}

fn is_ours(url: &Url) -> bool {
    match url.scheme() {
        "http" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("localhost" | "127.0.0.1") => url.port() == Some(engine::PORT),
            _ => false,
        },
        "about" | "blob" | "data" | "tauri" => true,
        _ => false,
    }
}

fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn open_window(app: &AppHandle) -> tauri::Result<()> {
    let (nav, new) = (app.clone(), app.clone());
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(TITLE)
        .inner_size(1400.0, 900.0)
        .min_inner_size(480.0, 480.0)
        .center()
        .theme(Some(tauri::Theme::Dark))
        .background_color(Color(0x17, 0x13, 0x1c, 0xff))
        .additional_browser_args(&browser_args())
        .zoom_hotkeys_enabled(true)
        .disable_drag_drop_handler() // the page handles dropped files itself
        .on_navigation(move |url| {
            let ours = is_ours(url);
            if !ours {
                open_outside(&nav, url);
            }
            ours
        })
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "blob" | "data" | "about") {
                return NewWindowResponse::Allow;
            }
            open_outside(&new, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    // On a small screen, or a large one with big text, the standard size doesn't fit.
    if let (Ok(Some(screen)), Ok(size)) = (w.current_monitor(), w.outer_size()) {
        if size.width > screen.size().width || size.height > screen.work_area().size.height {
            let _ = w.maximize();
        }
    }
    *shared(app).splash.lock().unwrap() = Some(w.url()?);
    let handle = app.clone();
    w.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            api.prevent_close();
            close_to_tray(&handle);
        }
    });
    Ok(())
}

/// Closing the window keeps chats, downloads and images running. The first time, say so.
fn close_to_tray(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        if let Some(w) = window(&app) {
            let _ = w.hide();
        }
        let Ok(dir) = app.path().app_local_data_dir() else { return };
        let told = dir.join("tray-explained");
        if told.exists() {
            return;
        }
        let _ = fs::write(&told, "");
        let stay = ask(
            "SL Multitasker keeps running",
            "Closing the window doesn't stop your models, downloads or images. The cat next to the clock opens the window again, and a right-click on it lets you quit.",
            "Keep running",
            "Quit now",
        );
        if !stay {
            job(&app, quit_all);
        }
    });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let update_item = MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?;
    let menu = MenuBuilder::new(app)
        .text("open", "Open SL Multitasker")
        .separator()
        .text("restart", "Restart")
        .item(&update_item)
        .separator()
        .text("quit", "Quit")
        .build()?;
    *shared(app).update_item.lock().unwrap() = Some(update_item);
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().expect("the app has an icon").clone())
        .tooltip(TITLE)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "open" => show_window(app),
            "restart" => job(app, restart),
            "update" => job(app, check_and_update),
            "quit" => job(app, quit_all),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // First, so that a second start only brings up the window that is already open.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::all() - StateFlags::VISIBLE).build())
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![status, retry, install_engine, app_info, update, quit])
        .setup(|app| {
            let app = app.handle();
            bring_chats(app);
            open_window(app)?;
            build_tray(app)?;
            job(app, |app| start(app, false, true));
            watch_for_updates(app.clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("SL Multitasker could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_studio_opens_in_the_window() {
        for ours in ["http://localhost:8080/?v=1", "http://127.0.0.1:8080/", "http://tauri.localhost/index.html", "about:blank"] {
            assert!(is_ours(&Url::parse(ours).unwrap()), "{ours}");
        }
        for other in ["https://localhost.example.com:8080/", "http://localhost:8188/", "https://huggingface.co/", "file:///C:/x"] {
            assert!(!is_ours(&Url::parse(other).unwrap()), "{other}");
        }
    }

    #[test]
    fn says_what_would_be_lost() {
        assert!(losses(&Busy::default()).is_empty());
        let b: Busy = serde_json::from_str(r#"{"unsaved_files":1,"unsaved_images":3,"running":["Images"]}"#).unwrap();
        assert_eq!(losses(&b), ["1 unsaved file in Coding", "3 images or videos that you haven't saved", "Work in progress: Images"]);
        assert!(losses(&serde_json::from_str("{}").unwrap()).is_empty());
    }
}
