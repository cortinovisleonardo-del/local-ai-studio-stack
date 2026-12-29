fn main() {
    // Listing the commands makes Tauri refuse any that a window wasn't given in capabilities/.
    let commands = &["status", "retry", "install_engine", "quit", "app_info", "update"];
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands)))
        .expect("could not prepare the Tauri build");
}
