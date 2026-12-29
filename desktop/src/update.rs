//! Two things can be out of date: the build in C:\Tools\llama-cpp, which follows `main` on GitHub, and this program.
//! desktop/release.json in the build names the newest program and its checksum, so a new program arrives with a build.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::{Path, PathBuf}, time::Duration};

use crate::engine::BASE;

const REPO: &str = "https://github.com/cortinovisleonardo-del/local-ai-studio-stack";
const MAX_INSTALLER: u64 = 200 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub sha256: String,
}

fn agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_global(Some(Duration::from_secs(600)))
        .user_agent("SL-Multitasker")
        .build()
        .into()
}

fn numbers(v: &str) -> Option<Vec<u32>> {
    let n: Vec<u32> = v.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
    (n.len() == 3).then_some(n)
}

fn parse_release(text: &str, current: &str) -> Option<Release> {
    let r: Release = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let newer = numbers(&r.version)? > numbers(current)?;
    (newer && r.url.starts_with(&format!("{REPO}/releases/download/")) && r.sha256.len() == 64).then_some(r)
}

/// A newer program than this one, if the installed build names one.
pub fn new_program() -> Option<Release> {
    parse_release(&fs::read_to_string(Path::new(BASE).join(r"desktop\release.json")).ok()?, env!("CARGO_PKG_VERSION"))
}

fn parse_head(refs: &str) -> Option<String> {
    let end = refs.find(" HEAD")?;
    let sha = refs.get(end.checked_sub(40)?..end)?;
    sha.bytes().all(|b| b.is_ascii_hexdigit()).then(|| sha.to_ascii_lowercase())
}

/// Whether GitHub has a newer build. None when it can't be reached.
pub fn new_build() -> Option<bool> {
    // The address git itself asks. Unlike GitHub's API, it has no hourly limit and is never an old copy.
    let refs = agent().get(format!("{REPO}.git/info/refs?service=git-upload-pack")).call().ok()?.body_mut().read_to_string().ok()?;
    let latest = parse_head(&refs)?;
    let local = fs::read_to_string(Path::new(BASE).join(".sl-build-sha")).unwrap_or_default();
    Some(!local.trim().eq_ignore_ascii_case(&latest))
}

/// Downloads the installer and returns it only if it is exactly the file that the build names.
pub fn download(release: &Release, dir: &Path) -> Result<PathBuf, String> {
    let problem = |e: &dyn std::fmt::Display| format!("The new version could not be downloaded. {e}");
    let mut body = Vec::new();
    agent().get(&release.url).call().map_err(|e| problem(&e))?
        .body_mut().as_reader().take(MAX_INSTALLER).read_to_end(&mut body).map_err(|e| problem(&e))?;
    save_checked(&body, release, dir)
}

fn save_checked(body: &[u8], release: &Release, dir: &Path) -> Result<PathBuf, String> {
    let sum: String = Sha256::digest(body).iter().map(|b| format!("{b:02x}")).collect();
    if !sum.eq_ignore_ascii_case(&release.sha256) {
        return Err("The downloaded installer isn't the published one, so it was not used. Try again later.".into());
    }
    let path = dir.join(format!("SL-Multitasker-{}-setup.exe", release.version));
    fs::create_dir_all(dir).and_then(|_| fs::write(&path, body)).map_err(|e| format!("The installer could not be saved. {e}"))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(version: &str, url: &str) -> String {
        format!(r#"{{"version":"{version}","url":"{url}","sha256":"{}"}}"#, "a".repeat(64))
    }

    #[test]
    fn offers_only_newer_programs_from_this_project() {
        let url = format!("{REPO}/releases/download/app-v1.10.0/x.exe");
        assert!(parse_release(&json("1.10.0", &url), "1.9.0").is_some());
        assert!(parse_release(&json("1.10.0", &url), "1.10.0").is_none());
        assert!(parse_release(&json("1.0.0", &url), "1.0.1").is_none());
        assert!(parse_release(&json("2.0.0", "https://example.com/x.exe"), "1.0.0").is_none());
        assert!(parse_release(&json("2.0", &url), "1.0.0").is_none());
        assert!(parse_release("{}", "1.0.0").is_none());
    }

    #[test]
    fn reads_the_newest_commit() {
        let sha = "e9b6bdabadde39cdc95f997eaccbeeec94c28c0b";
        assert_eq!(parse_head(&format!("001e# service=git-upload-pack\n00000159{sha} HEAD\0multi_ack")).unwrap(), sha);
        assert!(parse_head("not found").is_none());
        assert!(parse_head("short HEAD").is_none());
    }

    #[test]
    fn refuses_a_changed_installer() {
        let dir = std::env::temp_dir().join(format!("sl-update-{}", std::process::id()));
        let mut r = Release { version: "1.0.1".into(), url: String::new(), sha256: "0".repeat(64) };
        assert!(save_checked(b"abc", &r, &dir).is_err());
        assert!(!dir.exists());
        r.sha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into();
        assert_eq!(fs::read(save_checked(b"abc", &r, &dir).unwrap()).unwrap(), b"abc");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn github_answers() {
        assert!(new_build().is_some());
    }
}
