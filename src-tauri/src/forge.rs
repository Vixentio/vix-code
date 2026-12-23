//! Which code host a project's origin is on, and which hosts Vix Code may ask the person's `gh` about.
//!
//! A host comes only from a registered project's own `remote.origin.url` (`start_point::origin`), never from the window:
//! a pull request link on any other host is refused (`publish::pull_request_url`). A name must be a plain public-style
//! host name: no user, no port (gh takes none), no IP address and no name of this computer. github.com needs nothing
//! more; any other host counts as GitHub Enterprise only while `gh auth status --hostname <host>` says it's signed in.
//! A project on a host that is known not to be GitHub (Bitbucket, Azure DevOps, GitLab) is told plainly what works.
use crate::{
    commands::AppState,
    failure::Failure,
    issues::valid_repo,
    pull_status::{run_with, Output, Run},
    start_point::{origin, origin_text},
};
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::process::Command;

pub(crate) const GITHUB: &str = "github.com";

/// How long a sign-in that was just checked counts: gh asks the host each time, and one page is several runs.
const SIGNED_IN: Duration = Duration::from_secs(5 * 60);

/// Hosts registered projects' origins name, as far as they were read in this run of the app.
static HOSTS: LazyLock<Mutex<BTreeSet<String>>> = LazyLock::new(Mutex::default);
static READY: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// A repository on a host: `owner/name` on GitHub, and whatever path another host uses.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Repository {
    pub host: String,
    pub path: String,
}

impl Repository {
    /// gh's `--repo`: the host is named unless it's github.com.
    pub(crate) fn argument(&self) -> String {
        if self.host == GITHUB {
            self.path.clone()
        } else {
            format!("{}/{}", self.host, self.path)
        }
    }

    pub(crate) fn pull(&self, number: impl std::fmt::Display) -> String {
        format!("https://{}/{}/pull/{number}", self.host, self.path)
    }

    pub(crate) fn issue(&self, number: impl std::fmt::Display) -> String {
        format!("https://{}/{}/issues/{number}", self.host, self.path)
    }
}

/// A host name to talk to: at least two plain labels, never an address, a port or a name of this computer.
pub(crate) fn is_host(host: &str) -> bool {
    let label = |part: &str| {
        (1..=63).contains(&part.len())
            && !part.starts_with('-')
            && !part.ends_with('-')
            && part.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let here = ["localhost", "local", "localdomain", "docker.internal"]
        .iter()
        .any(|name| host == *name || host.ends_with(&format!(".{name}")));
    host.len() <= 253
        && host.contains('.')
        && host.split('.').all(label)
        // An IP address ends in digits (or a hexadecimal number) in every form a resolver takes.
        && host.rsplit('.').next().is_some_and(|last| last.starts_with(|c: char| c.is_ascii_lowercase()))
        && !here
}

/// The host and path of an origin `start_point::origin` already checked. An https port is refused, since gh and glab
/// would go to another one; an SSH port says nothing about the website, so it's dropped as they drop it.
pub(crate) fn repository_of(remote: &str) -> Option<Repository> {
    let (host, path) = if let Some(rest) = remote.strip_prefix("https://") {
        rest.split_once('/')?
    } else if let Some(rest) = remote.strip_prefix("ssh://") {
        let (place, path) = rest.split_once('/')?;
        let place = place.strip_prefix("git@").unwrap_or(place);
        let host = match place.split_once(':') {
            Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => host,
            Some(_) => return None,
            None => place,
        };
        (host, path)
    } else {
        remote.strip_prefix("git@")?.split_once(':')?
    };
    let host = host.to_ascii_lowercase();
    // GitHub's SSH over port 443 has a host name of its own.
    let host = if host == "ssh.github.com" { GITHUB.to_string() } else { host };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    (is_host(&host) && !path.is_empty()).then(|| Repository {
        host,
        path: path.to_string(),
    })
}

/// The repository of a project's one origin, or None when it isn't on a host Vix Code would talk to.
pub(crate) async fn repository(root: &Path) -> Result<Option<Repository>, Failure> {
    let found = repository_of(&origin(root).await?);
    if let Some(found) = &found {
        remember(&found.host);
    }
    Ok(found)
}

pub(crate) fn remember(host: &str) {
    if is_host(host) {
        HOSTS.lock().unwrap().insert(host.to_string());
    }
}

/// A host the window may name: github.com, or one a registered project's origin is on.
pub(crate) fn known(host: &str) -> bool {
    host == GITHUB || HOSTS.lock().unwrap().contains(host)
}

/// Before a link the window gave is checked: when its host isn't known yet, the registered projects' origins are read,
/// and only they can make it known.
pub(crate) async fn admit(state: &AppState, url: &str) {
    let host = url
        .strip_prefix("https://")
        .and_then(|rest| rest.split('/').next())
        .unwrap_or_default();
    if known(host) || !is_host(host) {
        return;
    }
    for project in state.projects.list().await {
        if matches!(repository(&project.root).await, Ok(Some(found)) if found.host == host) {
            return;
        }
    }
}

/// Another host is asked only while gh says it's signed in there: gh would otherwise ask it without a sign-in.
pub(crate) async fn signed_in(program: &impl Fn() -> Result<Command, Failure>, host: &str) -> Result<(), Failure> {
    if host == GITHUB {
        return Ok(());
    }
    if READY.lock().unwrap().get(host).is_some_and(|at| at.elapsed() < SIGNED_IN) {
        return Ok(());
    }
    let mut command = program()?;
    command
        .current_dir(std::env::temp_dir())
        .args(["auth", "status", "--active", "--hostname", host]);
    let how = Run {
        output: Output::Status,
        seconds: 15,
        failed: crate::pull_status::unavailable,
    };
    run_with(command, host, how).await?;
    READY.lock().unwrap().insert(host.to_string(), Instant::now());
    Ok(())
}

/// The code host a remote is on, when its name says it's one that isn't GitHub. Only that name comes out: these hosts'
/// own clone addresses often name a person (`https://ada@bitbucket.org/…`), and nothing of the address is kept.
fn elsewhere(remote: &str) -> Option<&'static str> {
    let rest = ["https://", "http://", "ssh://"]
        .iter()
        .find_map(|scheme| remote.strip_prefix(scheme))
        .unwrap_or(remote);
    let place = rest.split('/').next()?;
    let place = place.rsplit('@').next()?;
    let host = place.split(':').next()?.to_ascii_lowercase();
    let on = |name: &str| host == name || host.ends_with(&format!(".{name}"));
    if on("bitbucket.org") {
        Some("Bitbucket")
    } else if on("dev.azure.com") || on("visualstudio.com") {
        Some("Azure DevOps")
    } else if on("gitlab.com") || host.starts_with("gitlab.") {
        Some("GitLab")
    } else {
        None
    }
}

/// `elsewhere` of a project's origin; None without one.
pub(crate) async fn named(root: &Path) -> Option<&'static str> {
    origin_text(root).await.ok().as_deref().and_then(elsewhere)
}

/// What Publish says on a host it doesn't work with, and what does work there.
pub(crate) fn no_publish(name: &str) -> Failure {
    let words = if name == "GitLab" {
        "This project is on GitLab. Update the engine to publish it as a merge request. Merge requests show in Tasks and everything else works; you can push these changes yourself.".to_string()
    } else {
        format!("This project is on {name}. Vix Code publishes to GitHub, so Publish and the pull request page don’t work here. Everything else does, and you can push these changes yourself.")
    };
    Failure::new("unsupportedHost", &words)
}

/// The project's repository when `gh` can work with it: on github.com, or on a host gh is signed in to. `none` says what
/// a project without one can't do.
pub(crate) async fn github(
    program: &impl Fn() -> Result<Command, Failure>,
    root: &Path,
    none: fn() -> Failure,
) -> Result<Repository, Failure> {
    if let Some(name) = elsewhere(&origin_text(root).await?) {
        let words = if name == "GitLab" {
            "This project is on GitLab. Starting from an issue or a pull request works with GitHub; its merge requests are in Tasks."
                .to_string()
        } else {
            format!("This project is on {name}. Vix Code can’t read pull requests or issues there. Open them in your browser.")
        };
        return Err(Failure::new("noGitHub", &words));
    }
    let found = repository(root).await?.filter(|found| valid_repo(&found.path)).ok_or_else(none)?;
    match signed_in(program, &found.host).await {
        Ok(()) => Ok(found),
        Err(failure) if failure.reason == "ghSignedOut" => Err(Failure::new(
            "ghSignedOut",
            &format!(
                "This project’s origin is on {host}. If that’s GitHub Enterprise, run gh auth login --hostname {host} in Terminal, then try again. If it’s GitLab, run glab auth login --hostname {host}.",
                host = found.host
            ),
        )),
        Err(failure) => Err(failure),
    }
}

#[cfg(test)]
mod tests;
