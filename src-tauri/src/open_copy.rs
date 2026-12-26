//! Open an engine-recorded local copy. The renderer supplies a lane id and a closed choice of action.
use crate::{
    failure::Failure,
    terminal::{Shell, Terminals},
};
use serde::Deserialize;
use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Target {
    Editor,
    Terminal,
    Finder,
}

fn check_folder(path: &Path) -> Result<(), Failure> {
    if path.is_dir() && dunce::canonicalize(path).as_deref().ok() == Some(path) {
        Ok(())
    } else {
        Err(Failure::new("copyUnavailable", "This agent’s copy isn’t available."))
    }
}

fn find_editor(path: &OsStr) -> Option<PathBuf> {
    ["code", "cursor", "zed"].into_iter().find_map(|name| {
        std::env::split_paths(path)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|p| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                }
                #[cfg(not(unix))]
                {
                    p.is_file()
                }
            })
    })
}

async fn editor() -> Option<PathBuf> {
    // This fixed probe runs away from the project. Neither a path nor an editor name enters the shell.
    let mut probe = Command::new(Shell::login().program);
    probe
        .current_dir("/")
        .env_clear()
        .env("TERM", "dumb")
        .args(["-l", "-c", "/usr/bin/printenv PATH"]);
    for key in ["HOME", "USER", "LOGNAME", "PATH", "SHELL"] {
        if let Some(value) = std::env::var_os(key) {
            probe.env(key, value);
        }
    }
    let result = crate::base_diff::run(probe, &[], 65536).await.ok()?;
    find_editor(OsStr::new(std::str::from_utf8(&result).ok()?.lines().last()?))
}

fn launch(target: Target, folder: &Path, editor: Option<PathBuf>, iterm: bool) -> Command {
    let mut cmd = Command::new("/usr/bin/open");
    match target {
        Target::Editor => {
            if let Some(path) = editor {
                cmd = Command::new(path);
            }
        }
        Target::Finder => {
            cmd.arg("-R");
        }
        Target::Terminal => {
            cmd.args(["-a", if iterm { "iTerm" } else { "Terminal" }]);
        }
    }
    cmd.arg(folder);
    cmd
}

#[tauri::command]
pub(crate) async fn open_copy(terminals: State<'_, Arc<Terminals>>, thread: Uuid, target: Target) -> Result<Option<&'static str>, Failure> {
    if !cfg!(target_os = "macos") {
        return Err(Failure::new("openUnavailable", "Opening a copy in another app needs macOS."));
    }
    let folder = terminals
        .lane_copy(thread)
        .ok_or_else(|| Failure::new("laneNotFound", "This agent has no copy here."))?;
    let editor = if matches!(target, Target::Editor) { editor().await } else { None };
    let fallback = matches!(target, Target::Editor) && editor.is_none();
    check_folder(&folder)?;
    let command = launch(target, &folder, editor, Path::new("/Applications/iTerm.app").is_dir());
    let status = tokio::time::timeout(
        Duration::from_secs(15),
        tokio::process::Command::from(command)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .status(),
    )
    .await;
    if !matches!(status, Ok(Ok(exit)) if exit.success()) {
        return Err(Failure::new("openFailed", "Couldn’t open this agent’s copy."));
    }
    Ok(fallback.then_some("No editor found on your PATH. Opened the folder with the system default."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_keep_the_whole_directory_as_one_argument() {
        let folder = Path::new("/a project/$(example)");
        for (target, editor, iterm, expected) in [
            (Target::Editor, Some("/bin/code"), false, vec!["/bin/code"]),
            (Target::Editor, None, false, vec!["/usr/bin/open"]),
            (Target::Terminal, None, false, vec!["/usr/bin/open", "-a", "Terminal"]),
            (Target::Terminal, None, true, vec!["/usr/bin/open", "-a", "iTerm"]),
            (Target::Finder, None, false, vec!["/usr/bin/open", "-R"]),
        ] {
            let cmd = launch(target, folder, editor.map(PathBuf::from), iterm);
            let args: Vec<_> = std::iter::once(cmd.get_program()).chain(cmd.get_args()).collect();
            assert_eq!(&args[..args.len() - 1], expected);
            assert_eq!(*args.last().unwrap(), folder);
        }
    }

    #[cfg(unix)]
    #[test]
    fn searches_absolute_directories_for_executable_editors_and_refuses_replaced_copies() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let root = dunce::canonicalize(&root).unwrap();
        for name in ["code", "cursor", "zed"] {
            std::fs::write(root.join(name), "").unwrap();
        }
        assert_eq!(find_editor(root.as_os_str()), None);
        for name in ["zed", "cursor", "code"] {
            std::fs::set_permissions(root.join(name), std::fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(find_editor(root.as_os_str()), Some(root.join(name)));
        }
        assert!(check_folder(&root).is_ok());
        symlink(&root, root.join("link")).unwrap();
        assert!(check_folder(&root.join("link")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
