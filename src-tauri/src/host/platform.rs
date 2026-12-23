//! Machine-wide exclusion. Never unlink a live lock file: another opener could then lock a different inode.
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::Duration;

use serde_json::json;
use uuid::Uuid;

use crate::failure::Failure;

pub(super) fn acquire(path: &Path, device: Uuid) -> Result<File, Failure> {
    let storage = |_| Failure::new("storage", "Vix Code couldn't open the hosting lock.");
    let busy = || Failure::new("hostBusy", "Another app is hosting on this computer.");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(storage)?;
    }
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(0);
    }
    let mut file = options.open(path).map_err(|err| {
        #[cfg(windows)]
        if err.raw_os_error() == Some(32) {
            return busy();
        }
        storage(err)
    })?;
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata().map_err(storage)?;
        if !metadata.is_file() || metadata.nlink() != 1 {
            return Err(Failure::new("storage", "Invalid hosting lock."));
        }
        // A lock this process just released can still be held for a moment by a child it forked meanwhile (a
        // terminal's shell, say): the child shares the old descriptor until its exec closes it. So "held" is believed
        // only after a few tries; another app that really holds the lock still holds it then.
        let mut tries = 0;
        // SAFETY: file owns this descriptor until after flock returns. Closing it releases the lock.
        while unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::WouldBlock && tries < 5 {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(20));
                continue;
            }
            return Err(if err.kind() == std::io::ErrorKind::WouldBlock {
                busy()
            } else {
                storage(err)
            });
        }
    }
    file.set_len(0).map_err(storage)?;
    let info = json!({"app":"ai.vixentio.code","pid":std::process::id(),"device":device});
    file.write_all(info.to_string().as_bytes()).map_err(storage)?;
    Ok(file)
}

pub(super) trait Bridge: Send + Sync {
    fn running(&self) -> bool;
    fn terminate(&self);
}

pub(super) struct SystemBridge;

#[cfg(target_os = "macos")]
impl Bridge for SystemBridge {
    fn running(&self) -> bool {
        !bridge_apps().is_empty()
    }

    fn terminate(&self) {
        for app in bridge_apps().iter() {
            app.terminate();
        }
    }
}

#[cfg(target_os = "macos")]
fn bridge_apps() -> objc2::rc::Retained<objc2_foundation::NSArray<objc2_app_kit::NSRunningApplication>> {
    objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(&objc2_foundation::NSString::from_str(
        "com.saygindoruksaman.Vixentio",
    ))
}

#[cfg(not(target_os = "macos"))]
impl Bridge for SystemBridge {
    fn running(&self) -> bool {
        false
    }
    fn terminate(&self) {}
}

pub(super) async fn quit_bridge(bridge: &dyn Bridge, limit: Duration) -> Result<(), Failure> {
    if bridge.running() {
        bridge.terminate();
        tokio::time::timeout(limit, async {
            while bridge.running() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .map_err(|_| Failure::new("bridgeRunning", "Vixentio Bridge is still running."))?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn device_name() -> Option<String> {
    Some(objc2_foundation::NSProcessInfo::processInfo().hostName().to_string())
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty() && name.chars().count() <= 200 && !name.chars().any(char::is_control))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn device_name() -> Option<String> {
    None
}

// NSWorkspace's notification center retains both observers for the app's lifetime.
// Keep only a weak reference to the manager and never block wake or the async runtime.
#[cfg(target_os = "macos")]
pub(super) fn observe_power(host: &std::sync::Arc<super::Host>) {
    use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification};
    let center = NSWorkspace::sharedWorkspace().notificationCenter();
    // SAFETY: these AppKit notification names are process-lifetime constants on supported macOS versions.
    let names = unsafe { [(NSWorkspaceWillSleepNotification, true), (NSWorkspaceDidWakeNotification, false)] };
    for (name, sleeping) in names {
        let host = std::sync::Arc::downgrade(host);
        let callback = block2::RcBlock::new(move |_: std::ptr::NonNull<objc2_foundation::NSNotification>| {
            let Some(host) = host.upgrade() else { return };
            let (done, wait) = std::sync::mpsc::channel();
            tauri::async_runtime::spawn(async move {
                host.power(sleeping).await;
                let _ = done.send(());
            });
            if sleeping {
                // Returning immediately can suspend the runtime before the lease reaches the server.
                let _ = wait.recv_timeout(super::SLEEP_LIMIT);
            }
        });
        // SAFETY: the center copies the block. Its captures are Send + Sync and it never dereferences the notification.
        unsafe {
            let _ = center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &callback);
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum GitHubRecovery {
    SignIn { host: String, uses_ssh: bool },
    InstallCli,
}

/// Validates a DNS hostname from `host.publishPreflight`, falling back to `github.com`.
pub(super) fn validate_remote_host(raw: Option<&str>) -> String {
    let Some(candidate) = raw.map(str::trim).filter(|s| !s.is_empty() && s.len() <= 253) else {
        return "github.com".to_string();
    };
    let valid = !candidate.starts_with('-')
        && !candidate.ends_with('-')
        && !candidate.starts_with('.')
        && !candidate.ends_with('.')
        && !candidate.contains("..")
        && candidate.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    if valid {
        candidate.to_ascii_lowercase()
    } else {
        "github.com".to_string()
    }
}

/// Builds a fixed shell script for the person's own interactive GitHub CLI recovery in Terminal.
/// Never interpolates arbitrary text: only fixed commands, a validated DNS hostname and a fixed protocol word.
/// Only macOS opens Terminal with it; elsewhere the launcher asks the person to open a terminal themselves.
#[cfg(any(target_os = "macos", test))]
pub(super) fn recovery_script(action: &GitHubRecovery) -> String {
    match action {
        GitHubRecovery::SignIn { host, uses_ssh } => {
            let safe_host = validate_remote_host(Some(host));
            let protocol = if *uses_ssh { "ssh" } else { "https" };
            format!(
                "#!/bin/sh\n# Vix Code: sign in to GitHub with your own GitHub CLI\nexec gh auth login --web --hostname '{safe_host}' --git-protocol '{protocol}'\n"
            )
        }
        GitHubRecovery::InstallCli => "#!/bin/sh\n# Vix Code: install the GitHub CLI with Homebrew\nexec brew install gh\n".to_string(),
    }
}

pub(super) trait RecoveryLauncher: Send + Sync {
    fn launch(&self, action: &GitHubRecovery) -> Result<(), Failure>;
}

pub(super) struct SystemRecoveryLauncher;

#[cfg(target_os = "macos")]
impl RecoveryLauncher for SystemRecoveryLauncher {
    fn launch(&self, action: &GitHubRecovery) -> Result<(), Failure> {
        use std::os::unix::fs::OpenOptionsExt;
        let script = recovery_script(action);
        let dir = std::env::temp_dir().join("vix-code-recovery");
        std::fs::create_dir_all(&dir).map_err(|_| Failure::new("storage", "Vix Code couldn't prepare Terminal."))?;
        let path = dir.join(format!("github-recovery-{}.command", Uuid::new_v4()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o700)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)
            .map_err(|_| Failure::new("storage", "Vix Code couldn't prepare Terminal."))?;
        file.write_all(script.as_bytes())
            .map_err(|_| Failure::new("storage", "Vix Code couldn't prepare Terminal."))?;
        drop(file);
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-a", "Terminal"])
            .arg(&path)
            .status()
            .map_err(|_| Failure::new("terminalUnavailable", "Vix Code couldn't open Terminal."))?;
        if !status.success() {
            return Err(Failure::new("terminalUnavailable", "Vix Code couldn't open Terminal."));
        }
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
impl RecoveryLauncher for SystemRecoveryLauncher {
    fn launch(&self, _action: &GitHubRecovery) -> Result<(), Failure> {
        Err(Failure::new(
            "terminalUnavailable",
            "Open a terminal on this computer to finish GitHub CLI setup.",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    #[test]
    fn contention_never_overwrites_the_owner_and_close_releases_the_lock() {
        let path = std::env::temp_dir().join(Uuid::new_v4().to_string()).join("host.lock");
        let first = Uuid::new_v4();
        let held = acquire(&path, first).unwrap();
        assert_eq!(acquire(&path, Uuid::new_v4()).unwrap_err().reason, "hostBusy");
        drop(held);
        let info: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(info, json!({"app":"ai.vixentio.code","pid":std::process::id(),"device":first}));
        drop(acquire(&path, Uuid::new_v4()).unwrap());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    struct FakeBridge {
        running: AtomicBool,
        asked: AtomicBool,
        quits: bool,
    }

    impl Bridge for FakeBridge {
        fn running(&self) -> bool {
            self.running.load(Ordering::SeqCst)
        }

        fn terminate(&self) {
            assert!(!self.asked.swap(true, Ordering::SeqCst));
            self.running.store(!self.quits, Ordering::SeqCst);
        }
    }

    #[tokio::test]
    async fn only_ask_a_running_bridge_once_and_never_force_it() {
        for (running, quits) in [(true, true), (true, false), (false, false)] {
            let bridge = FakeBridge {
                running: running.into(),
                asked: false.into(),
                quits,
            };
            let result = quit_bridge(&bridge, Duration::from_millis(10)).await;
            assert_eq!(bridge.asked.load(Ordering::SeqCst), running);
            assert_eq!(result.is_ok(), !running || quits);
            if let Err(error) = result {
                assert_eq!(error.reason, "bridgeRunning");
                assert!(bridge.running());
            }
        }
    }

    #[test]
    fn github_recovery_scripts_use_fixed_commands_and_validated_hostnames() {
        assert_eq!(validate_remote_host(Some("GitHub.Example.Com")), "github.example.com");
        for unsafe_host in [
            "",
            "github.com; rm -rf /",
            "github.com' --foo",
            "-oProxyCommand=bad",
            "a..b.com",
            "user@github.com",
        ] {
            assert_eq!(validate_remote_host(Some(unsafe_host)), "github.com", "{unsafe_host}");
        }
        let sign_in = recovery_script(&GitHubRecovery::SignIn {
            host: "git.acme.test".into(),
            uses_ssh: true,
        });
        assert!(sign_in.contains("exec gh auth login --web --hostname 'git.acme.test' --git-protocol 'ssh'"));
        let unsafe_sign_in = recovery_script(&GitHubRecovery::SignIn {
            host: "evil.test; touch /tmp/pwn".into(),
            uses_ssh: false,
        });
        assert!(unsafe_sign_in.contains("exec gh auth login --web --hostname 'github.com' --git-protocol 'https'"));
        let install = recovery_script(&GitHubRecovery::InstallCli);
        assert!(install.contains("exec brew install gh"));
    }
}
