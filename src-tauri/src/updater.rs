//! Updates (design § 12): Tauri's updater, checked quietly, installed when the person quits or restarts.
//!
//! - **Inert unless built for it.** The feed address and the updater's public key are baked in at build time
//!   (`VIXCODE_UPDATE_FEED`, `VIXCODE_UPDATE_PUBKEY`). A debug build, a build without both, a feed that isn't https or
//!   a key that doesn't parse has no updater: the plugin isn't even registered, nothing is fetched and every command
//!   only answers "not set up in this build". Nothing at run time (the webview, a file, the environment) can name a
//!   feed, a key, a version or a file.
//! - **Quiet.** Soon after launch and then every few hours by the clock (with jitter; a Mac that slept through one asks
//!   when it wakes), one request at a time. A failed check says so in Settings and nowhere else, and is tried again
//!   within minutes. While one update waits, a newer one takes its place. The plugin downloads the update and verifies its signature against the
//!   baked key (and that the signature was made for the version the feed announced); one that fails is dropped and
//!   never offered.
//! - **Never by itself.** A restart nobody asked for would take what is on screen with it (a file being edited, pages
//!   that are open), so a ready update is only offered: "Restart to update" in the sidebar, Settings and the tray, and
//!   otherwise it's installed at the next quit the person makes. The decision is `decide`, pure. Installing always goes
//!   through Quit's own path (`tray::request_quit`: the question while agents run, the hosting drain, terminals closed)
//!   and happens at `RunEvent::Exit`.
//! - **Never a password prompt nobody asked for.** Where replacing the app would ask for an administrator's password
//!   (macOS, when the app or its folder isn't the person's to write), nothing installs at a plain quit: only "Restart to
//!   update", the person's own choice, installs there.
//! - **Bounded.** A download larger than `MAX_DOWNLOAD` is dropped while it arrives and never offered.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use base64::Engine as _;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::UpdaterExt;
use url::Url;

use crate::commands::AppState;
use crate::failure::Failure;

/// The first check, soon after launch, up to `FIRST_JITTER` later.
pub const FIRST_CHECK: Duration = Duration::from_secs(20);
pub const FIRST_JITTER: Duration = Duration::from_secs(40);
/// Then every few hours.
pub const EVERY: Duration = Duration::from_secs(4 * 60 * 60);
/// Added to every wait, so copies launched together don't ask the feed together.
pub const JITTER: Duration = Duration::from_secs(20 * 60);
/// After a check that failed: the network may only have been away. Twice as long after each one more, up to an hour (a
/// release that doesn't verify is downloaded each time).
pub const AGAIN: Duration = Duration::from_secs(5 * 60);
pub const AGAIN_AT_MOST: Duration = Duration::from_secs(60 * 60);
/// How often the clock is looked at, and a chosen restart looks for a quiet moment.
pub const POLL: Duration = Duration::from_secs(10);
/// The feed's answer, then the download (the bundle is tens of megabytes).
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
pub const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// The largest download kept. The packed app is about 60 MB (design § 12); the plugin buffers a download in memory, so
/// a feed or a mirror that sends far more is cut off.
pub const MAX_DOWNLOAD: u64 = 400 * 1024 * 1024;

const MAX_KEY: usize = 1024;
const MAX_VERSION: usize = 64;

// MARK: Configuration

/// Where updates come from and the key they must be signed with. Only ever built from values baked in at build time.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Feed {
    pub url: Url,
    /// Tauri's form: the base64 of the minisign public key file's two lines.
    pub pubkey: String,
}

/// The feed for these build values, or None ("not configured"): in a debug build, without both values, with a feed that
/// isn't a plain https address, or with a key that doesn't parse as a minisign public key.
pub fn feed(url: Option<&str>, key: Option<&str>, debug: bool) -> Option<Feed> {
    if debug {
        return None;
    }
    let url = Url::parse(url?.trim()).ok()?;
    if url.scheme() != "https"
        || url.cannot_be_a_base()
        || url.host_str().is_none_or(str::is_empty)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let key = key?.trim();
    if key.len() > MAX_KEY || !public_key_parses(key) {
        return None;
    }
    Some(Feed {
        url,
        pubkey: key.to_string(),
    })
}

/// As the plugin reads it (`verify_signature`): base64 of UTF-8 text that minisign decodes as a public key.
fn public_key_parses(key: &str) -> bool {
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(key) else {
        return false;
    };
    std::str::from_utf8(&bytes).is_ok_and(|text| minisign_verify::PublicKey::decode(text).is_ok())
}

/// This build's feed: read with `option_env!`, as `config.rs` reads the backend.
pub fn feed_for_this_build() -> Option<Feed> {
    feed(
        option_env!("VIXCODE_UPDATE_FEED"),
        option_env!("VIXCODE_UPDATE_PUBKEY"),
        cfg!(debug_assertions),
    )
}

/// `base` plus up to `jitter`, from a random `sample`.
pub fn delay(base: Duration, jitter: Duration, sample: u64) -> Duration {
    let spread = jitter.as_secs().max(1);
    base + Duration::from_secs(sample % spread)
}

// MARK: The decision

/// What Rust knows about this moment, from state Rust keeps (the tray's attention summary, the host state, the quit).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Moment {
    /// A verified update is waiting.
    pub ready: bool,
    /// Agents here or on machines reached from here: working, or waiting on the person's answer to a permission question
    /// (the counts Quit asks about). Questions, plans and reviews of requests that aren't running don't count.
    pub agents_working: bool,
    /// A file edited in the window isn't saved.
    pub unsaved: bool,
    /// Quit's own question is on screen.
    pub asking: bool,
    /// Hosting is answering a request or running one. A result that only waits for the team's answer doesn't count: it
    /// comes back with the app.
    pub hosting: bool,
    /// A quit or its drain is under way.
    pub quitting: bool,
    /// The person chose Restart to update.
    pub chose_restart: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    /// No update, or a quit already under way (it installs at exit).
    Nothing,
    /// Offer "Restart to update"; install at the next quit the person makes.
    Offer,
    /// The person chose to restart, but something here is going on: restart once it's quiet.
    Wait,
    /// The person chose it and nothing is in the way: install and relaunch now, through Quit's path.
    Install,
}

/// What a chosen restart waits for: Settings and the sidebar say it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Waiting {
    Hosting,
    Agents,
    Files,
    QuitQuestion,
}

impl Moment {
    /// Work a restart would stop or lose. An open terminal isn't: its page and text come back, and waiting for it to be closed
    /// would mean never.
    pub fn waiting(&self) -> Option<Waiting> {
        // Hosting first: a teammate's run here is one of the agents too.
        [
            (self.hosting, Waiting::Hosting),
            (self.agents_working, Waiting::Agents),
            (self.unsaved, Waiting::Files),
            (self.asking, Waiting::QuitQuestion),
        ]
        .into_iter()
        .find_map(|(so, what)| so.then_some(what))
    }
}

/// The decision table:
///
/// | ready | quitting | busy | chose restart | act     |
/// |-------|----------|------|---------------|---------|
/// | no    | any      | any  | any           | Nothing |
/// | yes   | yes      | any  | any           | Nothing |
/// | yes   | no       | any  | no            | Offer   |
/// | yes   | no       | yes  | yes           | Wait    |
/// | yes   | no       | no   | yes           | Install |
///
/// Busy is any `Waiting`: agents working, an edited file that isn't saved, Quit's question on screen, hosting at work.
pub fn decide(moment: Moment) -> Act {
    match (moment.ready && !moment.quitting, moment.chose_restart, moment.waiting().is_some()) {
        (false, _, _) => Act::Nothing,
        (true, false, _) => Act::Offer,
        (true, true, true) => Act::Wait,
        (true, true, false) => Act::Install,
    }
}

/// Whether replacing the installed app asks for no administrator's password. On macOS the plugin swaps the bundle in
/// place and falls back to a privileged script when that's refused, so the app and the folder it sits in must both be
/// the person's to write. An executable outside a bundle (a development run) has nothing to replace. Elsewhere the
/// platform's installer decides for itself.
pub fn replaces_quietly(executable: &Path, writable: impl Fn(&Path) -> bool) -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    // <folder>/<Name>.app/Contents/MacOS/<executable>
    let Some(bundle) = executable
        .ancestors()
        .nth(3)
        .filter(|path| path.extension().is_some_and(|e| e == "app"))
    else {
        return true;
    };
    bundle.parent().is_some_and(&writable) && writable(bundle)
}

#[cfg(unix)]
fn writable(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: `path` is a valid NUL-terminated string for the length of the call.
    unsafe { libc::access(path.as_ptr(), libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn writable(_: &Path) -> bool {
    true
}

/// Asked once: where the app is installed doesn't change while it runs.
fn quiet_here() -> bool {
    static QUIET: OnceLock<bool> = OnceLock::new();
    *QUIET.get_or_init(|| std::env::current_exe().is_ok_and(|executable| replaces_quietly(&executable, writable)))
}

/// Whether a download has outgrown `MAX_DOWNLOAD`, by what arrived or by the size the server announced.
pub fn too_large(received: u64, announced: Option<u64>) -> bool {
    received > MAX_DOWNLOAD || announced.is_some_and(|size| size > MAX_DOWNLOAD)
}

// MARK: Checking and holding an update

pub type Fetching<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    /// The feed or the download couldn't be reached or read.
    Unreachable,
    /// The download's signature didn't verify against the baked key, or wasn't made for the announced version.
    Unverified,
    /// Replacing the app failed.
    Install,
    /// The download was larger than `MAX_DOWNLOAD`.
    TooLarge,
}

pub struct Found<P> {
    pub version: String,
    pub package: P,
}

/// The network side, behind a trait so every path is tested with a fake.
pub trait Source: Send + Sync + 'static {
    type Package: Send + Sync + 'static;
    /// Asks the feed and, when it names a newer version than this one, and another than `have` (the one already waiting),
    /// downloads it and verifies its signature.
    fn fetch(&self, have: Option<String>) -> Fetching<'_, Result<Option<Found<Self::Package>>, Problem>>;
    /// Replaces the installed app (verifying again first). On Windows the plugin hands over to the installer and the
    /// process ends here.
    fn install(&self, package: &Self::Package) -> Result<(), Problem>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    NotConfigured,
    NotChecked,
    Checking,
    UpToDate,
    Ready,
    Failed,
}

/// What Settings shows. Versions are this build's and the verified update's, nothing else.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: String,
    pub phase: Phase,
    pub available: Option<String>,
    /// The person chose Restart to update: it restarts now, or once what it waits for is over.
    pub restart_when_idle: bool,
    pub waiting_for: Option<Waiting>,
}

struct Ready<P> {
    version: String,
    package: Arc<P>,
}

struct Inner<P> {
    phase: Phase,
    ready: Option<Ready<P>>,
    chose_restart: bool,
    waiting: Option<Waiting>,
    /// Set once the install through Quit's path started: relaunch after it.
    relaunch: bool,
}

pub struct Updates<S: Source> {
    installed: String,
    source: Option<S>,
    inner: Mutex<Inner<S::Package>>,
    /// One request to the feed at a time.
    one: tokio::sync::Mutex<()>,
}

/// A version the feed announced, as it may be shown: semver, bounded.
fn shown_version(version: &str) -> Option<String> {
    let version = version.trim().trim_start_matches('v');
    (version.len() <= MAX_VERSION && is_semver(version)).then(|| version.to_string())
}

fn is_semver(text: &str) -> bool {
    let (core, rest) = match text.find(['-', '+']) {
        Some(at) => (&text[..at], &text[at..]),
        None => (text, ""),
    };
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        && rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b'.'))
}

impl<S: Source> Updates<S> {
    pub fn new(installed: &str, source: Option<S>) -> Self {
        Updates {
            installed: installed.to_string(),
            inner: Mutex::new(Inner {
                phase: if source.is_some() {
                    Phase::NotChecked
                } else {
                    Phase::NotConfigured
                },
                ready: None,
                chose_restart: false,
                waiting: None,
                relaunch: false,
            }),
            source,
            one: tokio::sync::Mutex::new(()),
        }
    }

    pub fn configured(&self) -> bool {
        self.source.is_some()
    }

    pub fn status(&self) -> Status {
        let inner = self.inner.lock().unwrap();
        Status {
            installed: self.installed.clone(),
            phase: inner.phase,
            available: inner.ready.as_ref().map(|ready| ready.version.clone()),
            restart_when_idle: inner.chose_restart && inner.ready.is_some(),
            waiting_for: inner.waiting,
        }
    }

    pub fn ready(&self) -> bool {
        self.inner.lock().unwrap().ready.is_some()
    }

    pub fn chose_restart(&self) -> bool {
        self.inner.lock().unwrap().chose_restart
    }

    /// Asks the feed once. A check already under way or a build without a feed answers the current status without asking.
    /// An update already waiting stays, unless the feed has another by now.
    pub async fn check(&self) -> Status {
        let Some(source) = &self.source else {
            return self.status();
        };
        let Ok(_one) = self.one.try_lock() else {
            return self.status();
        };
        let have = {
            let mut inner = self.inner.lock().unwrap();
            let have = inner.ready.as_ref().map(|ready| ready.version.clone());
            if have.is_none() {
                inner.phase = Phase::Checking;
            }
            have
        };
        let result = source.fetch(have).await;
        {
            let mut inner = self.inner.lock().unwrap();
            let found = match result {
                // A version that can't be shown plainly isn't offered.
                Ok(Some(found)) => shown_version(&found.version).map(|version| Ready {
                    version,
                    package: Arc::new(found.package),
                }),
                _ if inner.ready.is_some() => None,
                Ok(None) => {
                    inner.phase = Phase::UpToDate;
                    drop(inner);
                    return self.status();
                }
                // An update that failed verification was never kept: it's dropped here with the error.
                Err(_) => None,
            };
            if found.is_some() {
                inner.ready = found;
            }
            inner.phase = if inner.ready.is_some() { Phase::Ready } else { Phase::Failed };
        }
        self.status()
    }

    /// The person chose Restart to update (the sidebar, Settings or the tray).
    pub fn choose_restart(&self) -> Result<(), Failure> {
        let mut inner = self.inner.lock().unwrap();
        if inner.ready.is_none() {
            return Err(Failure::new("noUpdate", "No update is ready to install."));
        }
        inner.chose_restart = true;
        Ok(())
    }

    /// What the chosen restart waits for now. Whether that changed.
    pub fn wait_for(&self, waiting: Option<Waiting>) -> bool {
        std::mem::replace(&mut self.inner.lock().unwrap().waiting, waiting) != waiting
    }

    /// Starts an install through Quit's path, once. False when there's nothing to install or it already started.
    pub fn begin_install(&self) -> bool {
        let mut inner = self.inner.lock().unwrap();
        if inner.ready.is_none() || inner.relaunch {
            return false;
        }
        inner.relaunch = true;
        true
    }

    /// At exit, after Quit's drain: installs a waiting update when this exit is the install's, or when
    /// `install_at_quit` (any quit the person makes; not on Windows, where the installer would reopen the app, and not
    /// where installing would ask for a password). Answers
    /// whether to relaunch: only for the install's own exit, whether or not installing worked (the person gets the
    /// app back either way).
    pub fn at_exit(&self, install_at_quit: bool) -> bool {
        let (ready, relaunch) = {
            let mut inner = self.inner.lock().unwrap();
            (inner.ready.take(), inner.relaunch)
        };
        let Some(ready) = ready else {
            return false;
        };
        if relaunch || install_at_quit {
            if let Some(Err(problem)) = self.source.as_ref().map(|source| source.install(&ready.package)) {
                eprintln!("vix-code: the update wasn't installed ({problem:?})");
            }
        }
        relaunch
    }
}

// MARK: The app

pub struct PluginSource {
    app: AppHandle,
    feed: Feed,
}

pub struct Package {
    update: tauri_plugin_updater::Update,
    bytes: Vec<u8>,
}

pub type AppUpdates = Updates<PluginSource>;

fn problem(error: tauri_plugin_updater::Error) -> Problem {
    use tauri_plugin_updater::Error;
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => Problem::Unverified,
        _ => Problem::Unreachable,
    }
}

impl Source for PluginSource {
    type Package = Package;

    fn fetch(&self, have: Option<String>) -> Fetching<'_, Result<Option<Found<Package>>, Problem>> {
        Box::pin(async move {
            let updater = self
                .app
                .updater_builder()
                .endpoints(vec![self.feed.url.clone()])
                .map_err(problem)?
                .timeout(CHECK_TIMEOUT)
                .build()
                .map_err(problem)?;
            let Some(mut update) = updater.check().await.map_err(problem)? else {
                return Ok(None);
            };
            if have.is_some() && shown_version(&update.version) == have {
                return Ok(None);
            }
            // The plugin only warns about a plaintext download; only https is fetched here.
            if update.download_url.scheme() != "https" {
                return Err(Problem::Unverified);
            }
            update.timeout = Some(DOWNLOAD_TIMEOUT);
            // `download` verifies the signature against the baked key before answering. It buffers in memory, so it's
            // dropped as soon as it outgrows the cap.
            let over = Arc::new(tokio::sync::Notify::new());
            let download = update.download(
                {
                    let over = over.clone();
                    let mut received = 0u64;
                    move |chunk, announced| {
                        received = received.saturating_add(chunk as u64);
                        if too_large(received, announced) {
                            over.notify_one();
                        }
                    }
                },
                || {},
            );
            let bytes = tokio::select! {
                biased;
                _ = over.notified() => return Err(Problem::TooLarge),
                bytes = download => bytes.map_err(problem)?,
            };
            if too_large(bytes.len() as u64, None) {
                return Err(Problem::TooLarge);
            }
            Ok(Some(Found {
                version: update.version.clone(),
                package: Package { update, bytes },
            }))
        })
    }

    fn install(&self, package: &Package) -> Result<(), Problem> {
        package.update.install(&package.bytes).map_err(|error| match problem(error) {
            Problem::Unverified => Problem::Unverified,
            _ => Problem::Install,
        })
    }
}

/// The updater for this build: one with a source only when `feed` is set (the plugin is registered then too).
pub fn for_app(app: &AppHandle, feed: Option<Feed>) -> Arc<AppUpdates> {
    let source = feed.map(|feed| PluginSource { app: app.clone(), feed });
    Arc::new(Updates::new(&app.package_info().version.to_string(), source))
}

fn publish(app: &AppHandle, updates: &AppUpdates) {
    let status = updates.status();
    crate::tray::set_update_ready(app, status.available.is_some());
    let _ = app.emit("updater://status", status);
}

fn moment(app: &AppHandle, updates: &AppUpdates) -> Option<Moment> {
    let state = app.try_state::<AppState>()?;
    let attention = app.try_state::<crate::tray::Attention>()?;
    Some(Moment {
        ready: updates.ready(),
        agents_working: attention.local_agents() > 0 || crate::tray::agents_there(app) > 0,
        unsaved: attention.unsaved(),
        asking: attention.asking_to_quit(),
        hosting: crate::health::hosting_at_work(&state.host.state()["state"]),
        quitting: state.exiting.load(Ordering::SeqCst) || attention.quit_confirmed(),
        chose_restart: updates.chose_restart(),
    })
}

/// Installs now if the person chose it and nothing here would be stopped by it.
fn consider(app: &AppHandle, updates: &AppUpdates) {
    let Some(moment) = moment(app, updates) else { return };
    let act = decide(moment);
    if updates.wait_for(moment.waiting().filter(|_| act == Act::Wait)) {
        publish(app, updates);
    }
    if act == Act::Install && updates.begin_install() {
        crate::tray::request_quit(app);
    }
}

/// When to ask the feed next, by the clock: `tokio`'s own time stands still while a Mac sleeps.
/// `failed`: how many checks in a row have failed.
fn next_check(failed: u32, now: SystemTime, sample: u64) -> SystemTime {
    now + match failed {
        0 => delay(EVERY, JITTER, sample),
        _ => delay((AGAIN * 2u32.pow((failed - 1).min(4))).min(AGAIN_AT_MOST), FIRST_JITTER, sample),
    }
}

/// The quiet checks, and the watch for a chosen restart. Call once, from setup; does nothing in a build without a feed.
pub fn start(app: &AppHandle, updates: Arc<AppUpdates>) {
    if !updates.configured() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let sample = || uuid::Uuid::new_v4().as_u128() as u64;
        let mut failed = 0;
        let mut next = SystemTime::now() + delay(FIRST_CHECK, FIRST_JITTER, sample());
        loop {
            tokio::time::sleep(POLL).await;
            let now = SystemTime::now();
            // A clock set back must not put the next check off for as long.
            if now >= next || next > now + EVERY + JITTER {
                let status = updates.check().await;
                publish(&app, &updates);
                failed = if status.phase == Phase::Failed { failed + 1 } else { 0 };
                next = next_check(failed, SystemTime::now(), sample());
            }
            if updates.ready() {
                consider(&app, &updates);
            }
        }
    });
}

/// The person chose Restart to update, in the sidebar, Settings or the tray.
pub fn restart_chosen(app: &AppHandle) -> Result<(), Failure> {
    let updates = app.state::<Arc<AppUpdates>>();
    updates.choose_restart()?;
    consider(app, &updates);
    publish(app, &updates);
    Ok(())
}

/// `RunEvent::Exit`: install a waiting update, and relaunch when this exit was the install's.
pub fn at_exit(app: &AppHandle) {
    let Some(updates) = app.try_state::<Arc<AppUpdates>>() else {
        return;
    };
    if updates.at_exit(!cfg!(windows) && quiet_here()) {
        app.cleanup_before_exit();
        tauri::process::restart(&app.env());
    }
}

/// The webview's one read: versions and a phase, never a feed address or a file.
#[tauri::command]
pub fn updater_status(updates: State<'_, Arc<AppUpdates>>) -> Status {
    updates.status()
}

/// Check now. Takes nothing from the page: the feed is the one baked in.
#[tauri::command]
pub async fn updater_check(app: AppHandle, updates: State<'_, Arc<AppUpdates>>) -> Result<Status, Failure> {
    let updates = updates.inner().clone();
    updates.check().await;
    publish(&app, &updates);
    Ok(updates.status())
}

/// Restart to update. Takes nothing from the page: only the update this core verified can be installed.
#[tauri::command]
pub fn updater_restart(app: AppHandle) -> Result<Status, Failure> {
    restart_chosen(&app)?;
    Ok(app.state::<Arc<AppUpdates>>().status())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    /// A minisign public key in Tauri's form, made of fixed bytes. Public by nature; no private key exists for it.
    fn test_key() -> String {
        let engine = base64::engine::general_purpose::STANDARD;
        let mut raw = b"Ed".to_vec();
        raw.extend([7u8; 8]);
        raw.extend([9u8; 32]);
        let file = format!("untrusted comment: minisign public key: 0707070707070707\n{}\n", engine.encode(raw));
        engine.encode(file)
    }

    const FEED: &str = "https://updates.example.test/vix-code/latest.json";

    #[test]
    fn a_feed_needs_a_release_build_https_and_a_key_that_parses() {
        let key = test_key();
        let feed = feed(Some(FEED), Some(&key), false).unwrap();
        assert_eq!(feed.url.as_str(), FEED);
        assert_eq!(feed.pubkey, key);
        // Tauri's placeholders stay usable in the path.
        assert!(super::feed(
            Some("https://updates.example.test/{{target}}/{{arch}}/{{current_version}}"),
            Some(&key),
            false
        )
        .is_some());
        // Not configured:
        assert_eq!(super::feed(None, None, false), None, "unset");
        assert_eq!(super::feed(Some(FEED), None, false), None, "no key");
        assert_eq!(super::feed(None, Some(&key), false), None, "no feed");
        assert_eq!(super::feed(Some(FEED), Some(&key), true), None, "debug build");
        for bad in [
            "http://updates.example.test/latest.json",
            "file:///tmp/latest.json",
            "https://user:pw@updates.example.test/latest.json",
            "https://updates.example.test/latest.json#x",
            "not a url",
            "",
        ] {
            assert_eq!(super::feed(Some(bad), Some(&key), false), None, "{bad}");
        }
        let engine = base64::engine::general_purpose::STANDARD;
        for bad in [
            String::new(),
            "not base64!".into(),
            engine.encode("untrusted comment: x\nnot a key\n"),
            engine.encode("just one line"),
            engine.encode([0xff, 0xfe]),
            "A".repeat(MAX_KEY + 4),
        ] {
            assert_eq!(super::feed(Some(FEED), Some(&bad), false), None, "{bad}");
        }
    }

    #[test]
    fn this_test_build_is_never_configured() {
        assert_eq!(feed_for_this_build(), None);
    }

    #[test]
    fn waits_are_the_base_plus_bounded_jitter() {
        assert_eq!(delay(EVERY, JITTER, 0), EVERY);
        assert!(delay(EVERY, JITTER, u64::MAX) < EVERY + JITTER);
        assert_eq!(delay(FIRST_CHECK, Duration::ZERO, 12345), FIRST_CHECK);
        // A check that failed is tried again within minutes, the others in a few hours.
        let now = SystemTime::now();
        assert!(next_check(1, now, u64::MAX) < now + Duration::from_secs(6 * 60));
        assert_eq!(next_check(2, now, 0), now + AGAIN * 2);
        assert_eq!(next_check(40, now, 0), now + AGAIN_AT_MOST);
        assert_eq!(next_check(0, now, 0), now + EVERY);
    }

    #[test]
    fn a_password_is_never_asked_for_unless_the_person_chose_to_restart() {
        let app = Path::new("/Applications/Vix Code.app");
        let executable = app.join("Contents/MacOS/vix-code");
        let mine = |_: &Path| true;
        let only = |allowed: &'static str| move |path: &Path| path == Path::new(allowed);
        if cfg!(target_os = "macos") {
            assert!(replaces_quietly(&executable, mine));
            assert!(!replaces_quietly(&executable, |_| false));
            assert!(
                !replaces_quietly(&executable, only("/Applications")),
                "the app itself is someone else's"
            );
            assert!(
                !replaces_quietly(&executable, only("/Applications/Vix Code.app")),
                "the folder is someone else's"
            );
            assert!(
                replaces_quietly(Path::new("/tmp/target/debug/vix-code"), |_| false),
                "nothing to replace outside a bundle"
            );
        } else {
            assert!(replaces_quietly(&executable, |_| false), "the platform's installer decides");
        }
    }

    #[test]
    fn a_download_past_the_cap_is_too_large_by_bytes_or_by_its_announced_size() {
        assert!(!too_large(0, None));
        assert!(!too_large(MAX_DOWNLOAD, Some(MAX_DOWNLOAD)));
        assert!(too_large(MAX_DOWNLOAD + 1, None));
        assert!(
            too_large(1, Some(MAX_DOWNLOAD + 1)),
            "refused at the first chunk when the server says so"
        );
        assert!(!too_large(1, None), "no announced size: counted as it arrives");
    }

    #[test]
    fn every_combination_gives_the_documented_action() {
        for bits in 0u32..128 {
            let bit = |n: u32| bits & (1 << n) != 0;
            let moment = Moment {
                ready: bit(0),
                agents_working: bit(1),
                asking: bit(2),
                hosting: bit(3),
                quitting: bit(4),
                chose_restart: bit(5),
                unsaved: bit(6),
            };
            let busy = bit(1) || bit(2) || bit(3) || bit(6);
            let expected = if !moment.ready || moment.quitting {
                Act::Nothing
            } else if !moment.chose_restart {
                // Never by itself, however quiet it is.
                Act::Offer
            } else if busy {
                Act::Wait
            } else {
                Act::Install
            };
            assert_eq!(decide(moment), expected, "{moment:?}");
            assert_eq!(moment.waiting().is_some(), busy, "{moment:?}");
        }
    }

    // MARK: Checking, with a fake feed

    #[derive(Clone, Copy)]
    enum Answer {
        UpToDate,
        Ready(&'static str),
        Unreachable,
        Unverified,
    }

    struct Fake {
        answers: Mutex<Vec<Answer>>,
        fetched: AtomicUsize,
        installed: Mutex<Vec<String>>,
        install_fails: bool,
        gate: Option<Arc<tokio::sync::Notify>>,
    }

    impl Fake {
        fn new(answers: &[Answer]) -> Self {
            Fake {
                answers: Mutex::new(answers.iter().rev().copied().collect()),
                fetched: AtomicUsize::new(0),
                installed: Mutex::new(Vec::new()),
                install_fails: false,
                gate: None,
            }
        }
    }

    impl Source for Fake {
        type Package = String;

        fn fetch(&self, have: Option<String>) -> Fetching<'_, Result<Option<Found<String>>, Problem>> {
            Box::pin(async move {
                self.fetched.fetch_add(1, Ordering::SeqCst);
                if let Some(gate) = &self.gate {
                    gate.notified().await;
                }
                match self.answers.lock().unwrap().pop().expect("an answer") {
                    Answer::UpToDate => Ok(None),
                    Answer::Ready(version) if have.as_deref() == Some(version) => Ok(None),
                    Answer::Ready(version) => Ok(Some(Found {
                        version: version.into(),
                        package: format!("package {version}"),
                    })),
                    Answer::Unreachable => Err(Problem::Unreachable),
                    Answer::Unverified => Err(Problem::Unverified),
                }
            })
        }

        fn install(&self, package: &String) -> Result<(), Problem> {
            self.installed.lock().unwrap().push(package.clone());
            if self.install_fails {
                Err(Problem::Install)
            } else {
                Ok(())
            }
        }
    }

    #[tokio::test]
    async fn without_a_feed_nothing_is_fetched_and_nothing_installs() {
        let updates: Updates<Fake> = Updates::new("0.1.0", None);
        assert_eq!(updates.status().phase, Phase::NotConfigured);
        assert_eq!(updates.check().await.phase, Phase::NotConfigured);
        assert_eq!(updates.choose_restart().unwrap_err().reason, "noUpdate");
        assert!(!updates.begin_install());
        assert!(!updates.at_exit(true));
    }

    #[tokio::test]
    async fn a_failed_check_says_so_and_the_next_one_tries_again() {
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Unreachable, Answer::UpToDate])));
        assert_eq!(updates.status().phase, Phase::NotChecked);
        let status = updates.check().await;
        assert_eq!(status.phase, Phase::Failed);
        assert_eq!(status.available, None);
        assert_eq!(updates.check().await.phase, Phase::UpToDate);
    }

    #[tokio::test]
    async fn an_update_that_fails_verification_is_never_offered() {
        let fake = Fake::new(&[Answer::Unverified]);
        let updates = Updates::new("0.1.0", Some(fake));
        let status = updates.check().await;
        assert_eq!(status.phase, Phase::Failed);
        assert_eq!(status.available, None);
        assert!(!updates.ready());
        assert!(updates.choose_restart().is_err());
        assert!(!updates.at_exit(true));
        assert!(updates.source.as_ref().unwrap().installed.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_version_that_cant_be_shown_plainly_isnt_offered() {
        for odd in ["1.2", "1.2.3 \u{202E}evil", "latest", &"9".repeat(MAX_VERSION + 1)] {
            let odd: &'static str = Box::leak(odd.to_string().into_boxed_str());
            let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready(odd)])));
            assert_eq!(updates.check().await.phase, Phase::Failed, "{odd}");
            assert!(!updates.ready());
        }
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready("v0.2.0-beta.1")])));
        assert_eq!(updates.check().await.available.as_deref(), Some("0.2.0-beta.1"));
    }

    #[tokio::test]
    async fn a_ready_update_stays_until_a_newer_one_takes_its_place() {
        let feed = [
            Answer::Ready("0.2.0"),
            Answer::Ready("0.2.0"),
            Answer::Unreachable,
            Answer::Ready("0.3.0"),
            Answer::Unverified,
        ];
        let updates = Updates::new("0.1.0", Some(Fake::new(&feed)));
        let ready = |version: &str| Status {
            installed: "0.1.0".into(),
            phase: Phase::Ready,
            available: Some(version.into()),
            restart_when_idle: false,
            waiting_for: None,
        };
        assert_eq!(updates.check().await, ready("0.2.0"));
        // The same one again, then a feed that doesn't answer.
        assert_eq!(updates.check().await, ready("0.2.0"));
        assert_eq!(updates.check().await, ready("0.2.0"));
        assert_eq!(updates.check().await, ready("0.3.0"));
        // One that doesn't verify leaves the good one.
        assert_eq!(updates.check().await, ready("0.3.0"));
        assert!(!updates.at_exit(true));
        assert_eq!(*updates.source.as_ref().unwrap().installed.lock().unwrap(), ["package 0.3.0"]);
    }

    #[tokio::test]
    async fn one_check_at_a_time() {
        let gate = Arc::new(tokio::sync::Notify::new());
        let mut fake = Fake::new(&[Answer::UpToDate]);
        fake.gate = Some(gate.clone());
        let updates = Arc::new(Updates::new("0.1.0", Some(fake)));
        let first = tokio::spawn({
            let updates = updates.clone();
            async move { updates.check().await }
        });
        while updates.source.as_ref().unwrap().fetched.load(Ordering::SeqCst) == 0 {
            tokio::task::yield_now().await;
        }
        assert_eq!(updates.status().phase, Phase::Checking);
        // A second check while the first waits answers the current status and asks nothing.
        assert_eq!(updates.check().await.phase, Phase::Checking);
        gate.notify_one();
        assert_eq!(first.await.unwrap().phase, Phase::UpToDate);
        assert_eq!(updates.source.as_ref().unwrap().fetched.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_chosen_restart_relaunches_and_installs_once() {
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready("0.2.0")])));
        updates.check().await;
        assert!(updates.begin_install());
        assert!(!updates.begin_install(), "only once");
        // Even where a quit doesn't install (Windows), the install's own exit does.
        assert!(updates.at_exit(false));
        assert_eq!(*updates.source.as_ref().unwrap().installed.lock().unwrap(), ["package 0.2.0"]);
        assert!(!updates.at_exit(false), "nothing is left to install");
    }

    #[tokio::test]
    async fn a_chosen_restart_waits_for_a_quiet_moment_and_says_so() {
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready("0.2.0")])));
        updates.check().await;
        updates.choose_restart().unwrap();
        assert!(updates.chose_restart());
        assert!(updates.status().restart_when_idle);
        assert!(updates.wait_for(Some(Waiting::Files)) && !updates.wait_for(Some(Waiting::Files)));
        assert_eq!(serde_json::to_value(updates.status()).unwrap()["waitingFor"], "files");
        assert!(updates.wait_for(None));
        assert_eq!(updates.status().waiting_for, None);
    }

    #[tokio::test]
    async fn the_persons_own_quit_installs_without_relaunching() {
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready("0.2.0")])));
        updates.check().await;
        assert!(!updates.at_exit(true));
        assert_eq!(updates.source.as_ref().unwrap().installed.lock().unwrap().len(), 1);
        // On Windows a plain quit leaves it for the next launch's check.
        let updates = Updates::new("0.1.0", Some(Fake::new(&[Answer::Ready("0.2.0")])));
        updates.check().await;
        assert!(!updates.at_exit(false));
        assert!(updates.source.as_ref().unwrap().installed.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_failed_install_still_relaunches_the_app() {
        let mut fake = Fake::new(&[Answer::Ready("0.2.0")]);
        fake.install_fails = true;
        let updates = Updates::new("0.1.0", Some(fake));
        updates.check().await;
        assert!(updates.begin_install());
        assert!(updates.at_exit(true));
    }
}
