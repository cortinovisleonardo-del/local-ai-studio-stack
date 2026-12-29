//! Moves chats and settings from the window that code-llm opens (Edge, Chrome or Brave with a profile of its own)
//! into the app's window. Both keep them in the same Chromium folders, so this is a copy. The originals stay.

use std::{
    fs, io,
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

use crate::engine;

// Local Storage goes last: when it is there, the copy is complete.
const FOLDERS: [&str; 4] = ["IndexedDB", "WebStorage", "File System", "Local Storage"];

#[derive(Debug, PartialEq)]
pub enum Copied {
    Yes,
    NothingToDo,
    InUse,
}

pub fn browser_profile() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| Path::new(&d).join(r"SLMultitasker\AppProfile"))
}

/// Chromium holds "lockfile" open for as long as the profile is in use.
fn in_use(profile: &Path) -> bool {
    match fs::OpenOptions::new().read(true).write(true).share_mode(0).open(profile.join("lockfile")) {
        Ok(_) => false,
        Err(e) => e.kind() != io::ErrorKind::NotFound,
    }
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if entry.file_name() != "LOCK" {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Copies once. After that the app has its own Local Storage and is never overwritten.
pub fn bring_over(old: &Path, webview: &Path) -> io::Result<Copied> {
    let (from, to) = (old.join("Default"), webview.join(r"EBWebView\Default"));
    if !from.join("Local Storage").is_dir() || to.join("Local Storage").exists() {
        return Ok(Copied::NothingToDo);
    }
    if in_use(old) {
        return Ok(Copied::InUse);
    }
    let staging = webview.join(r"EBWebView\moving");
    if staging.exists() {
        fs::remove_dir_all(&staging)?;
    }
    for name in FOLDERS {
        if from.join(name).is_dir() {
            copy_dir(&from.join(name), &staging.join(name))?;
        }
    }
    fs::create_dir_all(&to)?;
    for name in FOLDERS {
        if staging.join(name).is_dir() {
            if to.join(name).exists() {
                fs::remove_dir_all(to.join(name))?; // left by an earlier copy that didn't finish
            }
            fs::rename(staging.join(name), to.join(name))?;
        }
    }
    let _ = fs::remove_dir_all(&staging);
    Ok(Copied::Yes)
}

/// Closes only the window that code-llm opened, the way its X button does, and waits for it.
pub fn close_browser_window(profile: &Path) {
    let mut c = engine::powershell();
    c.env("SL_PROFILE", profile).arg("-Command").arg(
        "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe' OR Name='brave.exe'\" | \
         Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:SL_PROFILE) -and -not $_.CommandLine.Contains('--type=') } | \
         ForEach-Object { $p = Get-Process -Id $_.ProcessId; if ($p.MainWindowHandle -ne 0) { [void]$p.CloseMainWindow() } else { Stop-Process -Id $p.Id -Force } }",
    );
    let _ = engine::run(c, |_| {});
    let end = Instant::now() + Duration::from_secs(8);
    while in_use(profile) && Instant::now() < end {
        thread::sleep(Duration::from_millis(200));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("sl-chats-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (old, new) = (root.join("old"), root.join("new"));
        fs::create_dir_all(old.join(r"Default\Local Storage\leveldb")).unwrap();
        fs::create_dir_all(old.join(r"Default\IndexedDB\db.blob\1")).unwrap();
        fs::write(old.join(r"Default\Local Storage\leveldb\000003.log"), "chats").unwrap();
        fs::write(old.join(r"Default\Local Storage\leveldb\LOCK"), "").unwrap();
        fs::write(old.join(r"Default\IndexedDB\db.blob\1\a"), "blob").unwrap();
        (old, new)
    }

    #[test]
    fn copies_once_and_keeps_the_original() {
        let (old, new) = fresh("once");
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::Yes);
        let ls = new.join(r"EBWebView\Default\Local Storage\leveldb");
        assert_eq!(fs::read_to_string(ls.join("000003.log")).unwrap(), "chats");
        assert!(!ls.join("LOCK").exists());
        assert!(new.join(r"EBWebView\Default\IndexedDB\db.blob\1\a").exists());
        assert!(!new.join(r"EBWebView\moving").exists());
        assert!(old.join(r"Default\Local Storage\leveldb\000003.log").exists());

        fs::write(ls.join("000003.log"), "newer").unwrap();
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::NothingToDo);
        assert_eq!(fs::read_to_string(ls.join("000003.log")).unwrap(), "newer");
    }

    #[test]
    fn waits_while_the_browser_is_open() {
        let (old, new) = fresh("open");
        let lock = fs::OpenOptions::new().create(true).truncate(true).write(true).share_mode(0).open(old.join("lockfile")).unwrap();
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::InUse);
        assert!(!new.exists());
        drop(lock);
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::Yes);
    }

    #[test]
    fn finishes_a_copy_that_was_cut_off() {
        let (old, new) = fresh("cut");
        fs::create_dir_all(new.join(r"EBWebView\Default\IndexedDB\half")).unwrap();
        fs::create_dir_all(new.join(r"EBWebView\moving\junk")).unwrap();
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::Yes);
        assert!(!new.join(r"EBWebView\Default\IndexedDB\half").exists());
    }

    #[test]
    fn new_users_have_nothing_to_copy() {
        let (old, new) = fresh("none");
        fs::remove_dir_all(&old).unwrap();
        assert_eq!(bring_over(&old, &new).unwrap(), Copied::NothingToDo);
    }
}
