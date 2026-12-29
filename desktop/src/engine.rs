//! Runs the launcher (start-llama.ps1) and the installer in the background, and reads what they report.

use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc::{channel, RecvTimeoutError},
    thread,
    time::Duration,
};

pub const BASE: &str = r"C:\Tools\llama-cpp";
pub const PORT: u16 = 8080;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn script() -> PathBuf {
    Path::new(BASE).join("start-llama.ps1")
}

pub fn installed() -> bool {
    script().is_file() && Path::new(BASE).join("llama-server.exe").is_file()
}

/// Launchers from before the app don't know -app and would open their menu instead.
pub fn script_knows_app() -> bool {
    fs::read_to_string(script()).is_ok_and(|text| text.contains("[switch]$app"))
}

pub fn page_url() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    format!("http://localhost:{PORT}/?v={now}")
}

/// True when SL Multitasker answers on its port, not just any program.
pub fn online() -> bool {
    let ask = || -> std::io::Result<String> {
        let mut s = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(500))?;
        s.set_read_timeout(Some(Duration::from_secs(3)))?;
        s.write_all(format!("GET /index.html HTTP/1.1\r\nHost: localhost:{PORT}\r\nConnection: close\r\n\r\n").as_bytes())?;
        let mut head = Vec::new();
        s.take(4096).read_to_end(&mut head)?;
        Ok(String::from_utf8_lossy(&head).into_owned())
    };
    ask().is_ok_and(|r| r.starts_with("HTTP/1.1 200") && r.contains("sl-ui-version"))
}

pub fn wait_online() -> bool {
    for _ in 0..20 {
        if online() {
            return true;
        }
        thread::sleep(Duration::from_millis(500));
    }
    false
}

/// A line that a script printed. The launcher marks the ones meant for the app with "@@KIND text".
#[derive(Debug, PartialEq)]
pub enum Line {
    Step(String),
    Warn(String),
    Error(String),
    Other(String),
}

pub fn parse_line(raw: &str) -> Line {
    let text = raw.trim();
    let Some((kind, msg)) = text.strip_prefix("@@").and_then(|t| t.split_once(' ')) else {
        return Line::Other(text.to_string());
    };
    let msg = msg.trim().to_string();
    match kind {
        "WARN" => Line::Warn(msg),
        "ERR" => Line::Error(msg),
        _ => Line::Step(msg),
    }
}

pub fn powershell() -> Command {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let mut c = Command::new(Path::new(&root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"])
        .creation_flags(CREATE_NO_WINDOW)
        .env_remove("PSModulePath") // PowerShell 7 leaves its own modules here, and they don't work in this one
        .stdin(Stdio::null());
    c
}

/// Runs a command without a window and hands over each line as it comes. Returns whether it succeeded.
pub fn run(mut cmd: Command, mut on_line: impl FnMut(Line)) -> std::io::Result<bool> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let (tx, rx) = channel();
    let streams: [Box<dyn Read + Send>; 2] = [Box::new(child.stdout.take().expect("piped")), Box::new(child.stderr.take().expect("piped"))];
    for stream in streams {
        let tx = tx.clone();
        thread::spawn(move || {
            let (mut out, mut buf) = (BufReader::new(stream), Vec::new());
            while out.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
                if tx.send(String::from_utf8_lossy(&buf).into_owned()).is_err() {
                    break;
                }
                buf.clear();
            }
        });
    }
    drop(tx);
    // The services the script starts can keep its output open, so the end of the script counts, not the end of the output.
    let mut exit = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(l) if l.trim().is_empty() => {}
            Ok(l) => on_line(parse_line(&l)),
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) if exit.is_some() => break,
            Err(RecvTimeoutError::Timeout) => exit = child.try_wait()?,
        }
    }
    let status = match exit {
        Some(s) => s,
        None => child.wait()?,
    };
    Ok(status.success())
}

pub fn launcher(args: &[&str]) -> Command {
    let mut c = powershell();
    c.arg("-File").arg(script()).args(args);
    c
}

pub fn installer(script: &Path) -> Command {
    // Windows PowerShell downloads many times slower while it draws its progress bar.
    let path = script.to_string_lossy().trim_start_matches(r"\\?\").replace('\'', "''");
    let mut c = powershell();
    c.arg("-Command").arg(format!(
        "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); & '{path}'"
    ));
    c
}

pub fn stop() {
    if script().is_file() {
        let _ = run(launcher(&["-stop"]), |_| {});
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_marked_lines() {
        assert_eq!(parse_line("@@STEP Starting...\r\n"), Line::Step("Starting...".into()));
        assert_eq!(parse_line("@@OK Up to date\n"), Line::Step("Up to date".into()));
        assert_eq!(parse_line("@@ERR It failed"), Line::Error("It failed".into()));
        assert_eq!(parse_line("  plain  "), Line::Other("plain".into()));
        assert_eq!(parse_line("@@"), Line::Other("@@".into()));
    }

    #[test]
    fn run_reports_lines_and_result() {
        let mut lines = Vec::new();
        let mut c = powershell();
        c.args(["-Command", "Write-Output '@@STEP one'; Write-Output 'two'; [Console]::Error.WriteLine('three'); exit 3"]);
        assert!(!run(c, |l| lines.push(l)).unwrap());
        for line in [Line::Step("one".into()), Line::Other("two".into()), Line::Other("three".into())] {
            assert!(lines.contains(&line), "{lines:?}");
        }
    }

    #[test]
    fn run_does_not_wait_for_services_left_behind() {
        let t = std::time::Instant::now();
        let mut c = powershell();
        c.args(["-Command", "Start-Process ping -ArgumentList '-n 40 127.0.0.1' -NoNewWindow; '@@OK done'"]);
        assert!(run(c, |_| {}).unwrap());
        assert!(t.elapsed().as_secs() < 25);
    }
}
