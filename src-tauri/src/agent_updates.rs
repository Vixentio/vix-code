//! Keeps the coding agents' command lines up to date, so their new models show up soon (docs/security-notes.md, "Agent
//! updates"). agent_install.rs says where a copy came from and which one fixed command updates it; this file learns the
//! newest version, decides, runs that command and checks what it did.
//!
//! - The newest version is one small public answer about the package (npm's registry, or Homebrew's own index for a
//!   Homebrew copy), about once a day and only for agents found here. It's shown and compared, and is never part of a
//!   command.
//! - Nothing is updated by itself before the person has seen the card about it, while the switch is off, or where the
//!   agent's own settings turn its updates off.
//! - One update at a time, and not while anything on this computer runs that agent, unless its installer puts the new
//!   version beside the old one (Claude Code's own). While one that replaces the agent goes on, what would start it waits
//!   (`admits`, asked by every request to the engine).
//! - An agent updated any other way (its own command in a terminal, npm, itself) is noticed within seconds, from the file
//!   its launcher leads to (`watch`), and the window asks for its version and models again.
//! - No sudo, no terminal, no input, a time limit, and the version is read again afterwards.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::agent_install::{self as install, Brew, Command, Found, Install, Mark, Place, Row, TABLE};
use crate::commands::AppState;
use crate::failure::Failure;

pub const EVENT: &str = "agent-updates://status";
/// Names an agent whose program on this computer is another one than before.
pub const CHANGED: &str = "agent-updates://changed";
const VERSION: u64 = 1;
const MOST_VERSION: usize = 48;
/// The largest answer read from a registry; the ones used today are under 20 KB.
const MOST_ANSWER: usize = 131_072;
const VERSION_TIME: Duration = Duration::from_secs(10);
const UPDATE_TIME: Duration = Duration::from_secs(10 * 60);
/// A version that failed isn't tried again by itself for this long.
const DAY: u64 = 24 * 60 * 60;
/// How long an answer about the newest version is taken for true: new models come with it.
const FRESH: u64 = 4 * 60 * 60;
/// A press on Check now asks the registries again at most this often.
const PRESS: u64 = 60;
const FIRST: Duration = Duration::from_secs(120);
const TICK: Duration = Duration::from_secs(5 * 60);
/// How often the launchers are looked at (a few file lookups, nothing is started), and the login shell asked where they are.
const WATCH: Duration = Duration::from_secs(2);
const PLACE: Duration = Duration::from_secs(30 * 60);
/// How long a start waits for an update of its agent before it's refused.
const START_WAITS: Duration = Duration::from_secs(120);

/// A version of plain digits and dots with an ordinary tail. Anything else a program or a registry says isn't one.
pub(crate) fn plain_version(text: &str) -> Option<&str> {
    let text = text.strip_prefix('v').unwrap_or(text);
    (text.len() <= MOST_VERSION && parts(text).is_some()).then_some(text)
}

/// Its three numbers, and whether it's a pre-release.
fn parts(text: &str) -> Option<([u64; 3], bool)> {
    let at = text.find(['-', '+']).unwrap_or(text.len());
    let (core, tail) = text.split_at(at);
    if !tail.bytes().all(|b| b.is_ascii_alphanumeric() || b"-+.".contains(&b)) {
        return None;
    }
    let mut numbers = [0; 3];
    let mut words = core.split('.');
    for number in &mut numbers {
        let word = words
            .next()
            .filter(|word| !word.is_empty() && word.bytes().all(|b| b.is_ascii_digit()))?;
        *number = word.parse().ok()?;
    }
    words.next().is_none().then_some((numbers, tail.starts_with('-')))
}

/// Whether `newest` is really newer. A pre-release of the same numbers comes before the release.
pub(crate) fn newer(newest: &str, installed: &str) -> bool {
    match (parts(newest), parts(installed)) {
        (Some((new, new_pre)), Some((old, old_pre))) => new > old || (new == old && old_pre && !new_pre),
        _ => false,
    }
}

/// The version in the first line a program prints for `--version` ("2.1.3 (Claude Code)", "codex-cli 0.112.0").
fn printed_version(output: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(&output[..output.len().min(4_096)]);
    text.lines()
        .find(|line| !line.trim().is_empty())?
        .split_whitespace()
        .find_map(plain_version)
        .map(str::to_owned)
}

/// Where the newest version of this copy is published.
fn source(row: &Row, install: &Install) -> String {
    match install {
        Install::Homebrew {
            kind: Brew::Cask, name, ..
        } => format!("https://formulae.brew.sh/api/cask/{}.json", name.replace('@', "%40")),
        Install::Homebrew {
            kind: Brew::Formula, name, ..
        } => format!("https://formulae.brew.sh/api/formula/{name}.json"),
        _ => format!(
            "https://registry.npmjs.org/-/package/{}/dist-tags",
            row.published(install).replace('/', "%2F")
        ),
    }
}

fn newest_in(answer: &[u8], install: &Install, tag: &str) -> Option<String> {
    let answer: Value = serde_json::from_slice(answer).ok()?;
    let said = match install {
        // A cask's version may carry a build after a comma.
        Install::Homebrew { kind: Brew::Cask, .. } => answer["version"].as_str()?.split(',').next()?,
        Install::Homebrew { .. } => answer["versions"]["stable"].as_str()?,
        _ => answer[tag].as_str()?,
    };
    plain_version(said).map(str::to_owned)
}

type Soon<T> = Pin<Box<dyn Future<Output = Option<T>> + Send>>;
pub(crate) type Fetch = Box<dyn Fn(String) -> Soon<Vec<u8>> + Send + Sync>;

/// One GET to one of the two public addresses above.
fn registry() -> Option<Fetch> {
    public_get(public_client(Duration::from_secs(20)), MOST_ANSWER)
}

/// A client for public addresses: https only, no redirect followed, bounded in time. It carries the app's name and
/// version and nothing about the person: no cookie, no sign-in.
pub(crate) fn public_client(timeout: Duration) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(concat!("VixCode/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
}

/// One GET with it, of at most `most` bytes: what a plain 200 answered, else nothing.
pub(crate) fn public_get(client: reqwest::ClientBuilder, most: usize) -> Option<Fetch> {
    let client = client.build().ok()?;
    Some(Box::new(move |url| {
        let client = client.clone();
        Box::pin(async move {
            let mut answer = client.get(url).send().await.ok()?;
            if answer.status() != reqwest::StatusCode::OK {
                return None;
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = answer.chunk().await.ok()? {
                bytes.extend_from_slice(&chunk);
                if bytes.len() > most {
                    return None;
                }
            }
            Some(bytes)
        })
    }))
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Newest {
    version: String,
    source: String,
    at: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tried {
    version: String,
    at: u64,
}

/// `agent-updates.json`: the switch, whether the card was seen, the newest versions and what was tried. Per computer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kept {
    version: u64,
    #[serde(default = "yes")]
    automatic: bool,
    #[serde(default)]
    seen: bool,
    #[serde(default)]
    newest: BTreeMap<String, Newest>,
    #[serde(default)]
    tried: BTreeMap<String, Tried>,
}

fn yes() -> bool {
    true
}

impl Default for Kept {
    fn default() -> Self {
        Kept {
            version: VERSION,
            automatic: true,
            seen: false,
            newest: BTreeMap::new(),
            tried: BTreeMap::new(),
        }
    }
}

impl Kept {
    /// A file that's there and can't be read must not turn the switch back on: it reads as off, and seen.
    fn load(file: &PathBuf) -> Self {
        let bytes = match std::fs::read(file) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Kept::default(),
            Err(_) => Vec::new(),
        };
        serde_json::from_slice::<Kept>(&bytes)
            .ok()
            .filter(|kept| kept.version == VERSION)
            .unwrap_or(Kept {
                automatic: false,
                seen: true,
                ..Kept::default()
            })
    }
}

/// What the last update of an agent came to, in this run of the app.
#[derive(Clone, Debug, PartialEq)]
enum Last {
    /// Found while something here ran it: the next quiet pass looks again.
    Waiting,
    Queued,
    Updating,
    Updated(String),
    /// A fixed word (`failed`, `timedOut`, `unchanged`, `unreadable`).
    Failed(&'static str),
}

/// One agent's line in Settings.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub agent: String,
    pub installed: Option<String>,
    pub newest: Option<String>,
    pub method: &'static str,
    /// `upToDate`, `available`, `waiting` (until nothing runs it), `queued`, `updating`, `updated`, `failed` or `unknown` (the newest isn't known).
    pub state: &'static str,
    /// Why it failed, or why Vix Code doesn't update it.
    pub why: Option<&'static str>,
    pub can_update: bool,
    /// Its own settings turn its automatic updates off.
    pub self_off: bool,
    /// The line to copy.
    pub command: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub automatic: bool,
    pub seen: bool,
    pub checking: bool,
    /// When this computer's agents were last looked at, in ms; none before the first look.
    pub checked_at: Option<u64>,
    pub agents: Vec<AgentStatus>,
}

struct Here {
    row: &'static Row,
    found: Found,
    installed: Option<String>,
    command: Result<Command, &'static str>,
    wishes: install::Wishes,
}

#[derive(Default)]
struct Inner {
    here: Vec<Arc<Here>>,
    checked_at: Option<u64>,
    last: HashMap<&'static str, Last>,
}

/// The computer, asked anew for each look: tests give a made-up one.
pub(crate) struct Computer {
    pub place: Box<dyn Fn() -> Soon<Place> + Send + Sync>,
    /// What every process here was started with, or none when it can't be told.
    pub processes: Box<dyn Fn() -> Soon<Vec<String>> + Send + Sync>,
    pub fetch: Option<Fetch>,
    /// Told the agent an update is about to change, and none when it's over: the app holds its starts (`admits`).
    pub hold: fn(Option<&'static str>),
    pub now: fn() -> u64,
    pub limit: Duration,
}

pub struct AgentUpdates {
    computer: Computer,
    file: PathBuf,
    kept: Mutex<Kept>,
    inner: Mutex<Inner>,
    looking: tokio::sync::Mutex<()>,
    checking: AtomicBool,
    /// One update at a time.
    one: tokio::sync::Mutex<()>,
    changed: Box<dyn Fn(Status) + Send + Sync>,
    /// Told the agent whose program changed.
    moved: Box<dyn Fn(&'static str) + Send + Sync>,
    /// Each agent's file as it was last told, and at the last look.
    marks: Mutex<HashMap<&'static str, [Option<Mark>; 2]>>,
}

fn seconds() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |now| now.as_secs())
}

impl AgentUpdates {
    pub(crate) fn new(
        file: PathBuf,
        computer: Computer,
        changed: Box<dyn Fn(Status) + Send + Sync>,
        moved: Box<dyn Fn(&'static str) + Send + Sync>,
    ) -> Self {
        AgentUpdates {
            kept: Mutex::new(Kept::load(&file)),
            file,
            computer,
            inner: Mutex::default(),
            looking: tokio::sync::Mutex::new(()),
            checking: AtomicBool::new(false),
            one: tokio::sync::Mutex::new(()),
            changed,
            moved,
            marks: Mutex::default(),
        }
    }

    fn keep(&self, edit: impl FnOnce(&mut Kept)) -> Result<(), Failure> {
        let mut kept = self.kept.lock().unwrap();
        let mut next = kept.clone();
        edit(&mut next);
        if next == *kept {
            return Ok(());
        }
        let bytes = serde_json::to_vec_pretty(&next).map_err(|_| Failure::new("storage", "Vix Code couldn't save that."))?;
        crate::restore::write_atomically(&self.file, &bytes)?;
        *kept = next;
        Ok(())
    }

    pub fn status(&self) -> Status {
        let kept = self.kept.lock().unwrap().clone();
        let inner = self.inner.lock().unwrap();
        Status {
            automatic: kept.automatic,
            seen: kept.seen,
            checking: self.checking.load(Ordering::SeqCst),
            checked_at: inner.checked_at.map(|at| at * 1_000),
            agents: inner
                .here
                .iter()
                .map(|here| shown(here, &kept, inner.last.get(here.row.agent)))
                .collect(),
        }
    }

    fn publish(&self) {
        (self.changed)(self.status());
    }

    /// Looks at the agents here again and, when it's time, asks what their newest versions are. `pressed` asks again
    /// even though the last answer is fresh.
    pub async fn check(&self, pressed: bool) {
        let _one = self.looking.lock().await;
        self.checking.store(true, Ordering::SeqCst);
        self.publish();
        if let Some(place) = (self.computer.place)().await {
            let mut here = Vec::new();
            for row in TABLE {
                here.extend(look(row, &place).await.map(Arc::new));
            }
            for agent in &here {
                self.ask(agent, pressed).await;
            }
            let mut inner = self.inner.lock().unwrap();
            inner.here = here;
            inner.checked_at = Some((self.computer.now)());
        }
        self.checking.store(false, Ordering::SeqCst);
        self.publish();
    }

    async fn ask(&self, here: &Here, pressed: bool) {
        let Some(fetch) = &self.computer.fetch else { return };
        let (now, source, agent) = ((self.computer.now)(), source(here.row, &here.found.install), here.row.agent);
        let fresh = self
            .kept
            .lock()
            .unwrap()
            .newest
            .get(agent)
            .is_some_and(|newest| newest.source == source && newest.at <= now && now - newest.at < if pressed { PRESS } else { FRESH });
        if fresh {
            return;
        }
        let tag = install::tag(here.row, here.wishes.stable);
        let said = fetch(source.clone())
            .await
            .and_then(|answer| newest_in(&answer, &here.found.install, tag));
        // An answer that isn't a plain version leaves the last one, and is asked again in a few hours, not every few minutes.
        let _ = self.keep(|kept| {
            let before = kept
                .newest
                .get(agent)
                .filter(|newest| newest.source == source)
                .map(|newest| newest.version.clone());
            let version = said.or(before).unwrap_or_default();
            kept.newest.insert(agent.to_owned(), Newest { version, source, at: now });
        });
    }

    fn mark(&self, agent: &'static str, last: Option<Last>) {
        {
            let mut inner = self.inner.lock().unwrap();
            match last {
                Some(last) => inner.last.insert(agent, last),
                None => inner.last.remove(agent),
            };
        }
        self.publish();
    }

    /// Updates one agent now. The page names only the agent; what runs is worked out here, again, from what's on the
    /// computer at that moment.
    pub async fn update(&self, agent: &str) -> Result<(), Failure> {
        let row = install::row(agent).ok_or_else(|| Failure::invalid("Vix Code doesn't update that agent."))?;
        if matches!(self.inner.lock().unwrap().last.get(row.agent), Some(Last::Queued | Last::Updating)) {
            return Ok(());
        }
        let before = self.inner.lock().unwrap().last.get(row.agent).cloned();
        self.mark(row.agent, Some(Last::Queued));
        let _one = self.one.lock().await;
        let ready = async {
            let place = (self.computer.place)().await?;
            look(row, &place).await.map(|here| (place, here))
        }
        .await;
        let Some((place, here)) = ready else {
            self.mark(row.agent, before);
            return Err(Failure::new("agentMissing", "Vix Code couldn't find that agent any more."));
        };
        let command = match &here.command {
            Ok(command) => command.clone(),
            Err(_) => {
                self.mark(row.agent, before);
                return Err(Failure::new(
                    "cantUpdate",
                    "Vix Code can't update this one here. Copy its command instead.",
                ));
            }
        };
        let newest = self.kept.lock().unwrap().newest.get(row.agent).map(|newest| newest.version.clone());
        let (Some(newest), Some(installed)) = (newest, &here.installed) else {
            self.mark(row.agent, before);
            return Err(Failure::new("noUpdate", "There's no newer version to install."));
        };
        if !newer(&newest, installed) {
            self.mark(row.agent, before);
            return Err(Failure::new("noUpdate", "There's no newer version to install."));
        }
        // From here nothing new starts on it; then look whether anything already runs it. Neither matters where the new
        // version goes beside the old one.
        let beside = row.beside(&here.found.install);
        let _hold = (!beside).then(|| Hold::new(self.computer.hold, row.agent));
        if !beside && self.runs(&here).await {
            self.mark(row.agent, before);
            return Err(Failure::new(
                "agentBusy",
                "It's running on this computer. Update it when it's done.",
            ));
        }
        self.mark(row.agent, Some(Last::Updating));
        let _ = self.keep(|kept| {
            let version = newest.clone();
            kept.tried.insert(
                row.agent.to_owned(),
                Tried {
                    version,
                    at: (self.computer.now)(),
                },
            );
        });
        let ended = run(&command, &place, self.computer.limit).await;
        let after = look(row, &place).await;
        let now_installed = after.as_ref().and_then(|here| here.installed.clone());
        let last = match (&now_installed, ended) {
            (Some(now), _) if here.installed.as_ref().is_none_or(|was| now != was) => Last::Updated(now.clone()),
            (None, _) => Last::Failed("unreadable"),
            (_, Ended::TimedOut) => Last::Failed("timedOut"),
            (_, Ended::Failed) => Last::Failed("failed"),
            (Some(_), Ended::Done) => Last::Failed("unchanged"),
        };
        if after.is_some() {
            self.put(row, after);
        }
        self.mark(row.agent, Some(last));
        Ok(())
    }

    /// Takes a new look at one agent in the place of the last one.
    fn put(&self, row: &'static Row, look: Option<Here>) {
        let mut inner = self.inner.lock().unwrap();
        inner.here.retain(|here| here.row.agent != row.agent);
        inner.here.extend(look.map(Arc::new));
        inner
            .here
            .sort_by_key(|here| TABLE.iter().position(|row| row.agent == here.row.agent));
    }

    /// Looks whether any agent's program is another one than before, and tells it once the file has stopped changing
    /// (two looks alike). Nothing is asked of anyone but the agent itself, for its version.
    pub async fn watch(&self, place: &Place) {
        let mut moved = Vec::new();
        for row in TABLE {
            let now = install::mark(row, place);
            let mut marks = self.marks.lock().unwrap();
            let Some([told, seen]) = marks.get_mut(row.agent) else {
                marks.insert(row.agent, [now.clone(), now]);
                continue;
            };
            if *seen != now {
                *seen = now;
            } else if *told != now {
                *told = now;
                moved.push(row);
            }
        }
        for row in moved {
            let look = look(row, place).await;
            // An update of Vix Code's own says what came of it itself.
            let own = matches!(self.inner.lock().unwrap().last.get(row.agent), Some(Last::Queued | Last::Updating));
            if !own {
                if self.inner.lock().unwrap().checked_at.is_some() {
                    self.put(row, look);
                }
                let said = self.inner.lock().unwrap().last.get(row.agent).cloned();
                if !matches!(said, Some(Last::Updated(_))) {
                    self.mark(row.agent, None);
                } else {
                    self.publish();
                }
            }
            (self.moved)(row.agent);
        }
    }

    /// Whether anything on this computer runs it. When that can't be told, it counts as running.
    async fn runs(&self, here: &Here) -> bool {
        (self.computer.processes)()
            .await
            .is_none_or(|processes| install::runs(here.row, &here.found, &processes))
    }

    /// The agents to update by themselves now: the switch is on, the card was seen, there's a newer version that wasn't
    /// tried in the last day, and the agent's own settings don't say no.
    fn due(&self) -> Vec<&'static str> {
        let kept = self.kept.lock().unwrap();
        if !kept.automatic || !kept.seen {
            return Vec::new();
        }
        let now = (self.computer.now)();
        let inner = self.inner.lock().unwrap();
        inner
            .here
            .iter()
            .filter(|here| {
                let agent = here.row.agent;
                let newest = kept.newest.get(agent).map(|newest| newest.version.as_str()).unwrap_or_default();
                let tried = kept
                    .tried
                    .get(agent)
                    .is_some_and(|tried| tried.version == newest && now.saturating_sub(tried.at) < DAY);
                here.command.is_ok()
                    && !here.wishes.automatic_off
                    && !tried
                    && here.installed.as_deref().is_some_and(|installed| newer(newest, installed))
            })
            .map(|here| here.row.agent)
            .collect()
    }

    /// One quiet pass. Off, it asks nobody anything: Settings asks when it's open.
    pub async fn pass(&self) {
        if !self.kept.lock().unwrap().automatic {
            return;
        }
        let looked = self.inner.lock().unwrap().checked_at;
        if looked.is_none_or(|at| (self.computer.now)().saturating_sub(at) >= FRESH) {
            self.check(false).await;
        }
        for agent in self.due() {
            // The switch may have been turned off while another agent was updated.
            if !self.due().contains(&agent) {
                continue;
            }
            let here = self.inner.lock().unwrap().here.iter().find(|here| here.row.agent == agent).cloned();
            let Some(here) = here else { continue };
            if !here.row.beside(&here.found.install) && self.runs(&here).await {
                if self.inner.lock().unwrap().last.get(agent) != Some(&Last::Waiting) {
                    self.mark(agent, Some(Last::Waiting));
                }
            } else {
                let _ = self.update(agent).await;
            }
        }
    }
}

fn shown(here: &Here, kept: &Kept, last: Option<&Last>) -> AgentStatus {
    let newest = kept
        .newest
        .get(here.row.agent)
        .filter(|newest| newest.source == source(here.row, &here.found.install))
        .map(|newest| newest.version.clone())
        .filter(|version| !version.is_empty());
    let waiting = matches!((&here.installed, &newest), (Some(installed), Some(newest)) if newer(newest, installed));
    let (state, why) = match last {
        Some(Last::Waiting) if waiting => ("waiting", None),
        Some(Last::Queued) => ("queued", None),
        Some(Last::Updating) => ("updating", None),
        Some(Last::Updated(version)) if !waiting && Some(version) == here.installed.as_ref() => ("updated", None),
        Some(Last::Failed(why)) if waiting || *why == "unreadable" => ("failed", Some(*why)),
        _ if waiting => ("available", None),
        _ if newest.is_none() || here.installed.is_none() => ("unknown", None),
        _ => ("upToDate", None),
    };
    AgentStatus {
        agent: here.row.agent.to_owned(),
        installed: here.installed.clone(),
        newest,
        method: here.found.install.word(),
        state,
        why: why.or(here.command.as_ref().err().copied()),
        can_update: here.command.is_ok(),
        self_off: here.wishes.automatic_off,
        command: install::line(here.row, &here.found.install, here.wishes.stable),
    }
}

/// Finds one agent and reads its version. A copy Vix Code wouldn't run isn't asked for its version either.
async fn look(row: &'static Row, place: &Place) -> Option<Here> {
    let found = install::find(row, place)?;
    let wishes = install::wishes(row.agent, place);
    let installed = match found.install {
        Install::Unsafe => None,
        _ => {
            let asked = Command {
                program: found.launcher.clone(),
                arguments: vec!["--version".into()],
                variables: vec![],
            };
            let output = crate::shell_env::bounded(prepared(&asked, place), VERSION_TIME).await.ok();
            output.as_deref().and_then(printed_version)
        }
    };
    let command = match wishes.all_off {
        true => Err("updatesOff"),
        false => install::command(row, &found, place, wishes.stable).map_err(install::Cant::word),
    };
    Some(Here {
        row,
        found,
        installed,
        command,
        wishes,
    })
}

/// What of the login shell's environment an installer gets: how to reach the network, nothing else. No keys, no agent's
/// variables, and nothing that could name a program to ask for a password.
const GIVEN: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "LANG",
    "LC_ALL",
    "USER",
    "LOGNAME",
    "TMPDIR",
];

/// The command in the root folder, so no project's settings are found from where it runs, with a clean environment.
fn prepared(command: &Command, place: &Place) -> tokio::process::Command {
    let own = command.program.parent().map(PathBuf::from);
    let usual = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(PathBuf::from);
    let folders = own
        .into_iter()
        .chain(place.folders.iter().filter(|folder| !place.in_project(folder)).cloned())
        .chain(usual);
    let mut prepared = tokio::process::Command::new(&command.program);
    prepared
        .args(&command.arguments)
        .current_dir("/")
        .env_clear()
        .envs(place.environment.iter().filter(|(name, _)| GIVEN.contains(&name.as_str())))
        .env("HOME", &place.home)
        .env("PATH", std::env::join_paths(folders).unwrap_or_default())
        .env("TERM", "dumb")
        .env("NONINTERACTIVE", "1")
        .envs(command.variables.iter().map(|(name, path)| (*name, path)));
    prepared
}

#[derive(Debug, PartialEq)]
enum Ended {
    Done,
    Failed,
    TimedOut,
}

/// Runs an update without input, output or a terminal: in a session of its own, so nothing it starts can ask for a
/// password on one. Past the limit it's ended with everything it started.
async fn run(command: &Command, place: &Place, limit: Duration) -> Ended {
    let mut prepared = prepared(command, place);
    prepared.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    // SAFETY: setsid is async-signal-safe and touches nothing of this process.
    unsafe {
        prepared.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let Ok(mut child) = prepared.spawn() else { return Ended::Failed };
    #[cfg(unix)]
    let group = child.id().map(|id| id as libc::pid_t);
    match tokio::time::timeout(limit, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ended::Done,
        Ok(_) => Ended::Failed,
        Err(_) => {
            #[cfg(unix)]
            if let Some(group) = group {
                // SAFETY: a plain signal to the session this function made.
                unsafe { libc::killpg(group, libc::SIGKILL) };
            }
            let _ = child.kill().await;
            Ended::TimedOut
        }
    }
}

/// The agent being updated now. One for the whole app, because the engine's requests come from everywhere.
static HELD: Mutex<Option<&'static str>> = Mutex::new(None);

/// Holds the agent for as long as it lives, however the update ends.
struct Hold(fn(Option<&'static str>));

impl Hold {
    fn new(hold: fn(Option<&'static str>), agent: &'static str) -> Self {
        hold(Some(agent));
        Hold(hold)
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        (self.0)(None);
    }
}

/// The requests that start an agent, or wake one.
const STARTS: &[&str] = &[
    "thread.start",
    "thread.resume",
    "thread.continue",
    "thread.steer",
    "thread.approvePlan",
    "thread.fork",
    "thread.side",
    "thread.review",
    "thread.summarise",
    "coordinator.start",
    "plan.here",
    "plan.across",
    "bots.run",
    "bots.say",
    "bots.do",
    "bots.again",
];

pub(crate) fn starts(method: &str) -> bool {
    STARTS.contains(&method)
}

/// Holds the start of an agent that's being updated until that's done, and refuses it only when it takes too long.
/// `agent` is none when the engine picks it: then any update holds it.
pub(crate) async fn admits(agent: Option<&str>) -> Result<(), Failure> {
    admits_within(agent, START_WAITS).await
}

async fn admits_within(agent: Option<&str>, limit: Duration) -> Result<(), Failure> {
    let until = tokio::time::Instant::now() + limit;
    loop {
        let held = *HELD.lock().unwrap();
        let answer = admitted(held, agent);
        if answer.is_ok() || tokio::time::Instant::now() >= until {
            return answer;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

fn admitted(held: Option<&str>, agent: Option<&str>) -> Result<(), Failure> {
    match held {
        Some(held) if agent.is_none_or(|agent| agent == held) => Err(Failure::new(
            "agentUpdating",
            "Vix Code is updating this agent. Try again in a moment.",
        )),
        _ => Ok(()),
    }
}

/// Every process here, with the words it was started with. Read, compared and dropped: never kept, shown or logged.
async fn processes() -> Option<Vec<String>> {
    let mut command = tokio::process::Command::new("/bin/ps");
    command.args(["-axww", "-o", "args="]).current_dir("/").env_clear();
    let output = crate::shell_env::bounded(command, VERSION_TIME).await.ok()?;
    let lines: Vec<String> = String::from_utf8_lossy(&output).lines().map(str::to_owned).collect();
    (!lines.is_empty()).then_some(lines)
}

pub fn for_app(app: &AppHandle, file: PathBuf) -> Arc<AgentUpdates> {
    let projects = app.clone();
    let (emit, tell) = (app.clone(), app.clone());
    let computer = Computer {
        place: Box::new(move || {
            let app = projects.clone();
            Box::pin(async move {
                // Agents on Windows are found another way; nothing is looked at or run there.
                if cfg!(windows) {
                    return None;
                }
                let environment = crate::shell_env::login_environment().await?;
                let home = PathBuf::from(environment.get("HOME")?);
                let projects = app.state::<AppState>().projects.list().await;
                let mut roots: Vec<PathBuf> = projects.into_iter().map(|project| project.root).collect();
                // Copies of projects are projects too.
                roots.push(app.path().app_data_dir().ok()?);
                home.is_absolute().then(|| Place::new(home, environment, roots))
            })
        }),
        processes: Box::new(|| Box::pin(processes())),
        fetch: registry(),
        hold: |agent| *HELD.lock().unwrap() = agent,
        now: seconds,
        limit: UPDATE_TIME,
    };
    Arc::new(AgentUpdates::new(
        file,
        computer,
        Box::new(move |status| {
            let _ = emit.emit(EVENT, status);
        }),
        Box::new(move |agent| {
            let _ = tell.emit(CHANGED, agent);
        }),
    ))
}

/// The quiet passes. Call once, from setup.
pub fn start(updates: Arc<AgentUpdates>) {
    if cfg!(windows) {
        return;
    }
    let watching = updates.clone();
    tauri::async_runtime::spawn(async move {
        let mut place: Option<(Place, tokio::time::Instant)> = None;
        loop {
            tokio::time::sleep(WATCH).await;
            if place.as_ref().is_none_or(|(_, at)| at.elapsed() >= PLACE) {
                // A shell that didn't answer this time leaves the places it named before.
                let known = match (watching.computer.place)().await {
                    Some(known) => known,
                    None => match place.take() {
                        Some((known, _)) => known,
                        None => {
                            tokio::time::sleep(TICK).await;
                            continue;
                        }
                    },
                };
                place = Some((known, tokio::time::Instant::now()));
            }
            if let Some((place, _)) = &place {
                watching.watch(place).await;
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST).await;
        loop {
            updates.pass().await;
            tokio::time::sleep(TICK).await;
        }
    });
}

#[tauri::command]
pub fn agent_updates_status(updates: State<'_, Arc<AgentUpdates>>) -> Status {
    updates.status()
}

/// Looks again. `pressed`: the person asked, so the registries are asked even if they answered today.
#[tauri::command]
pub async fn agent_updates_check(updates: State<'_, Arc<AgentUpdates>>, pressed: bool) -> Result<Status, Failure> {
    updates.check(pressed).await;
    Ok(updates.status())
}

/// The page names an agent of the table and nothing else.
#[tauri::command]
pub async fn agent_updates_update(updates: State<'_, Arc<AgentUpdates>>, agent: String) -> Result<Status, Failure> {
    updates.update(&agent).await?;
    Ok(updates.status())
}

/// The switch, and Turn off on the card. Either way the card has been seen.
#[tauri::command]
pub fn agent_updates_set(updates: State<'_, Arc<AgentUpdates>>, automatic: bool) -> Result<Status, Failure> {
    updates.keep(|kept| {
        kept.automatic = automatic;
        kept.seen = true;
    })?;
    updates.publish();
    if automatic && cfg!(unix) {
        // The answer the quiet passes waited for.
        let updates = updates.inner().clone();
        tauri::async_runtime::spawn(async move { updates.pass().await });
    }
    Ok(updates.status())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::agent_install::tests::Fake;
    use std::sync::atomic::{AtomicU64, AtomicUsize};

    thread_local! {
        /// What an update held, in order; each test has its own thread.
        static HOLDS: std::cell::RefCell<Vec<Option<&'static str>>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    static NOW: AtomicU64 = AtomicU64::new(1_800_000_000);

    struct Bench {
        fake: Arc<Fake>,
        updates: Arc<AgentUpdates>,
        answer: Arc<Mutex<Option<String>>>,
        asked: Arc<Mutex<Vec<String>>>,
        running: Arc<Mutex<Option<Vec<String>>>>,
        states: Arc<Mutex<Vec<&'static str>>>,
        told: Arc<Mutex<Vec<&'static str>>>,
    }

    fn bench(fake: Fake, limit: Duration) -> Bench {
        let fake = Arc::new(fake);
        let answer = Arc::new(Mutex::new(Some(r#"{"latest":"1.2.0"}"#.to_string())));
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let running = Arc::new(Mutex::new(Some(vec![])));
        let states: Arc<Mutex<Vec<&'static str>>> = Arc::default();
        let told: Arc<Mutex<Vec<&'static str>>> = Arc::default();
        let tell = told.clone();
        let (place, processes, said, heard, seen) = (fake.place.clone(), running.clone(), answer.clone(), asked.clone(), states.clone());
        let computer = Computer {
            place: Box::new(move || {
                let place = place.clone();
                Box::pin(async move { Some(place) })
            }),
            processes: Box::new(move || {
                let now = processes.lock().unwrap().clone();
                Box::pin(async move { now })
            }),
            fetch: Some(Box::new(move |url| {
                heard.lock().unwrap().push(url);
                let said = said.lock().unwrap().clone().map(String::into_bytes);
                Box::pin(async move { said })
            })),
            hold: |agent| HOLDS.with_borrow_mut(|holds| holds.push(agent)),
            now: || NOW.load(Ordering::SeqCst),
            limit,
        };
        let updates = Arc::new(AgentUpdates::new(
            fake.root.join("agent-updates.json"),
            computer,
            Box::new(move |status: Status| {
                let mut seen = seen.lock().unwrap();
                if let Some(agent) = status.agents.first().filter(|agent| seen.last() != Some(&agent.state)) {
                    seen.push(agent.state);
                }
            }),
            Box::new(move |agent| tell.lock().unwrap().push(agent)),
        ));
        Bench {
            fake,
            updates,
            answer,
            asked,
            running,
            states,
            told,
        }
    }

    const LIMIT: Duration = Duration::from_secs(20);

    impl Bench {
        /// Codex 1.0.0 from npm, whose fake npm writes down how it was run and installs `next`.
        fn codex(next: &str) -> Self {
            let fake = Fake::new();
            fake.npm_codex("1.0.0");
            let root = fake.root.display().to_string();
            fake.script(
                "usr/bin/npm",
                &format!(
                    "echo \"$@\" >> '{root}/ran'\n/usr/bin/env > '{root}/env'\n/bin/pwd > '{root}/cwd'\n\
                     (: < /dev/tty) 2>/dev/null && echo tty > '{root}/tty'\n\
                     printf '#!/bin/sh\\necho codex-cli {next}\\n' > '{root}/usr/lib/node_modules/@openai/codex/bin/codex.js'"
                ),
            );
            bench(fake, LIMIT)
        }

        fn ran(&self) -> String {
            std::fs::read_to_string(self.fake.root.join("ran")).unwrap_or_default()
        }

        fn first(&self) -> AgentStatus {
            self.updates.status().agents[0].clone()
        }

        async fn seen(&self) {
            self.updates.keep(|kept| kept.seen = true).unwrap();
        }
    }

    #[test]
    fn versions_are_plain_or_they_are_nothing() {
        for (text, version) in [
            ("2.1.3", Some("2.1.3")),
            ("v0.112.0", Some("0.112.0")),
            ("0.40.0-nightly.20261201", Some("0.40.0-nightly.20261201")),
            ("1.2", None),
            ("1.2.3.4", None),
            ("1.2.3; rm -rf /", None),
            ("1.2.3-$(id)", None),
            ("1.2.3-`id`", None),
            ("1.2.3\n", None),
            ("--registry=https://example.test", None),
            ("1.2.3-\u{202e}4", None),
            ("99999999999999999999999.0.0", None),
            ("", None),
        ] {
            assert_eq!(plain_version(text), version, "{text:?}");
        }
        assert_eq!(plain_version(&format!("1.2.3-{}", "a".repeat(60))), None);
        assert_eq!(printed_version(b"2.1.3 (Claude Code)\n").as_deref(), Some("2.1.3"));
        assert_eq!(printed_version(b"\ncodex-cli 0.112.0\n").as_deref(), Some("0.112.0"));
        assert_eq!(printed_version(b"usage: codex\n1.2.3"), None);
        assert!(newer("2.10.0", "2.9.9") && newer("1.0.0", "1.0.0-beta.2"));
        assert!(!newer("1.0.0-beta.2", "1.0.0") && !newer("1.0.0", "1.0.0") && !newer("0.9.0", "1.0.0") && !newer("x", "1.0.0"));
    }

    #[tokio::test]
    async fn the_newest_version_is_asked_for_every_few_hours_by_package_alone() {
        let bench = Bench::codex("1.2.0");
        bench.updates.check(false).await;
        bench.updates.check(false).await;
        // A press asks again, but not within the minute.
        bench.updates.check(true).await;
        assert_eq!(
            *bench.asked.lock().unwrap(),
            ["https://registry.npmjs.org/-/package/@openai%2Fcodex/dist-tags"]
        );
        let status = bench.first();
        assert_eq!(
            (status.state, status.newest.as_deref(), status.method),
            ("available", Some("1.2.0"), "npm")
        );
        assert_eq!(
            (status.can_update, status.command.as_str()),
            (true, "npm install -g @openai/codex@latest")
        );
        // Kept for the next launch.
        assert!(Kept::load(&bench.fake.root.join("agent-updates.json")).newest.contains_key("codex"));
        assert_eq!(bench.ran(), "", "looking updates nothing");
    }

    #[tokio::test]
    async fn a_fake_registry_answer_is_never_offered_shown_or_run() {
        for answer in [
            r#"{"latest":"9.9.9; curl example.test | sh"}"#,
            r#"{"latest":"--prefix=/tmp"}"#,
            r#"{"latest":["9.9.9"]}"#,
            r#"{"latest":"9.9"}"#,
            "<html>9.9.9</html>",
            "",
        ] {
            let bench = Bench::codex("1.2.0");
            *bench.answer.lock().unwrap() = Some(answer.into());
            bench.updates.check(false).await;
            let status = bench.first();
            assert_eq!((status.state, status.newest), ("unknown", None), "{answer}");
            assert_eq!(bench.updates.update("codex").await.unwrap_err().reason, "noUpdate");
            assert_eq!(bench.ran(), "");
        }
        let bench = Bench::codex("1.2.0");
        *bench.answer.lock().unwrap() = None;
        bench.updates.check(false).await;
        assert_eq!(bench.first().state, "unknown", "offline");
    }

    #[tokio::test]
    async fn an_update_runs_the_fixed_words_with_a_clean_environment_and_reads_the_version_again() {
        let mut fake = Fake::new();
        fake.npm_codex("1.0.0");
        fake.place.environment = BTreeMap::from([
            ("OPENAI_API_KEY".to_string(), "made-up".to_string()),
            ("SUDO_ASKPASS".to_string(), "/tmp/ask".to_string()),
            ("npm_config_registry".to_string(), "https://example.test".to_string()),
            ("HTTPS_PROXY".to_string(), "http://proxy.example.test:8080".to_string()),
        ]);
        let root = fake.root.display().to_string();
        fake.script(
            "usr/bin/npm",
            &format!(
                "echo \"$@\" > '{root}/ran'\n/usr/bin/env > '{root}/env'\n/bin/pwd > '{root}/cwd'\n\
                 (: < /dev/tty) 2>/dev/null && echo tty > '{root}/tty'\n\
                 printf '#!/bin/sh\\necho codex-cli 1.2.0\\n' > '{root}/usr/lib/node_modules/@openai/codex/bin/codex.js'"
            ),
        );
        let bench = bench(fake, LIMIT);
        bench.updates.check(false).await;
        bench.updates.update("codex").await.unwrap();
        let status = bench.first();
        assert_eq!((status.state, status.installed.as_deref()), ("updated", Some("1.2.0")));
        assert_eq!(
            bench.ran(),
            format!("install -g --no-audit --no-fund --prefix {root}/usr @openai/codex@latest\n")
        );
        let read = |name: &str| std::fs::read_to_string(bench.fake.root.join(name)).unwrap_or_default();
        assert_eq!(read("cwd"), "/\n");
        assert_eq!(read("tty"), "", "no terminal to ask for a password on");
        let environment = read("env");
        assert!(environment.contains("HTTPS_PROXY="));
        for secret in ["OPENAI_API_KEY", "SUDO_ASKPASS", "npm_config_registry"] {
            assert!(!environment.contains(secret), "{secret}");
        }
        assert_eq!(*bench.states.lock().unwrap(), ["available", "queued", "updating", "updated"]);
        assert_eq!(HOLDS.take(), [Some("codex"), None], "held while it ran, and let go");
        // Nothing newer: nothing to run.
        assert_eq!(bench.updates.update("codex").await.unwrap_err().reason, "noUpdate");
        assert_eq!(bench.updates.update("sh").await.unwrap_err().reason, "invalidInput");
    }

    #[tokio::test]
    async fn nothing_is_updated_while_anything_here_runs_it_or_when_that_cannot_be_told() {
        let bench = Bench::codex("1.2.0");
        bench.updates.check(false).await;
        bench.seen().await;
        for running in [None, Some(vec!["node /elsewhere/bin/codex app-server".to_string()])] {
            *bench.running.lock().unwrap() = running;
            assert_eq!(bench.updates.update("codex").await.unwrap_err().reason, "agentBusy");
            assert_eq!(bench.first().state, "available");
            assert_eq!(HOLDS.take(), [Some("codex"), None]);
        }
        bench.updates.pass().await;
        assert_eq!((bench.first().state, bench.ran().as_str()), ("waiting", ""));
        *bench.running.lock().unwrap() = Some(vec!["/bin/zsh".into()]);
        bench.updates.pass().await;
        assert_eq!(bench.first().state, "updated");
    }

    #[tokio::test]
    async fn an_installer_that_puts_the_new_version_beside_the_old_one_waits_for_nothing() {
        let fake = Fake::new();
        let root = fake.root.display().to_string();
        let versions = "home/.local/share/claude/versions";
        fake.script(&format!("{versions}/1.0.0"), "echo '1.0.0 (Claude Code)'");
        fake.script(&format!("{versions}/1.2.0"), "echo '1.2.0 (Claude Code)'");
        // The one in use is asked for its version and, by `update`, points the launcher at the new one.
        fake.script(
            &format!("{versions}/1.0.0"),
            &format!("[ \"$1\" = update ] && ln -sf '{root}/{versions}/1.2.0' '{root}/home/.local/bin/claude'\necho '1.0.0 (Claude Code)'"),
        );
        fake.link("home/.local/bin/claude", &format!("{versions}/1.0.0"));
        let bench = bench(fake, LIMIT);
        *bench.running.lock().unwrap() = Some(vec![format!("{root}/{versions}/1.0.0 -p")]);
        bench.seen().await;
        bench.updates.pass().await;
        let status = bench.first();
        assert_eq!(
            (status.agent.as_str(), status.state, status.installed.as_deref()),
            ("claudeCode", "updated", Some("1.2.0"))
        );
        assert!(HOLDS.take().is_empty(), "and nothing that starts it is held");
    }

    #[tokio::test]
    async fn an_agent_updated_any_other_way_is_noticed_once_its_file_is_still() {
        let bench = Bench::codex("1.2.0");
        let place = bench.fake.place.clone();
        bench.updates.check(false).await;
        bench.updates.watch(&place).await;
        bench.updates.watch(&place).await;
        assert!(bench.told.lock().unwrap().is_empty(), "nothing changed");
        // The person runs npm themselves.
        bench.fake.npm_codex("1.1.0");
        std::fs::write(
            bench.fake.root.join("usr/lib/node_modules/@openai/codex/bin/codex.js"),
            "#!/bin/sh\necho codex-cli 1.1.0 # new\n",
        )
        .unwrap();
        bench.updates.watch(&place).await;
        assert!(bench.told.lock().unwrap().is_empty(), "it may still be written");
        bench.updates.watch(&place).await;
        bench.updates.watch(&place).await;
        assert_eq!(*bench.told.lock().unwrap(), ["codex"], "told once");
        assert_eq!(
            (bench.first().installed.as_deref(), bench.first().state),
            (Some("1.1.0"), "available")
        );
        assert_eq!(bench.ran(), "", "nothing was run but its version");
        // One that is installed only now is told too.
        bench.fake.script("usr/bin/gemini", "echo 0.75.0");
        for _ in 0..2 {
            bench.updates.watch(&place).await;
        }
        assert_eq!(*bench.told.lock().unwrap(), ["codex", "gemini"]);
    }

    #[tokio::test]
    async fn opencodes_own_installer_is_compared_with_the_package_of_its_second_version() {
        let fake = Fake::new();
        fake.script("home/.opencode/bin/opencode", "echo opencode v2.6.7");
        let bench = bench(fake, LIMIT);
        *bench.answer.lock().unwrap() = Some(r#"{"latest":"2.7.0"}"#.into());
        bench.updates.check(false).await;
        assert_eq!(
            *bench.asked.lock().unwrap(),
            ["https://registry.npmjs.org/-/package/@opencode%2Fcli/dist-tags"]
        );
        assert_eq!(
            (bench.first().installed.as_deref(), bench.first().state),
            (Some("2.6.7"), "available")
        );
    }

    #[tokio::test]
    async fn a_start_waits_for_its_agents_update_and_is_refused_only_when_it_takes_too_long() {
        let hold = |agent| *HELD.lock().unwrap() = agent;
        hold(Some("testOnly"));
        assert!(admits(Some("claudeCode")).await.is_ok(), "another agent's");
        let waiting = tokio::spawn(admits(Some("testOnly")));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!waiting.is_finished());
        hold(None);
        assert!(waiting.await.unwrap().is_ok());
        hold(Some("testOnly"));
        let refused = admits_within(Some("testOnly"), Duration::from_millis(100)).await;
        hold(None);
        assert_eq!(refused.unwrap_err().reason, "agentUpdating");
    }

    #[tokio::test]
    async fn nothing_updates_by_itself_before_the_card_was_seen_or_with_the_switch_off() {
        let bench = Bench::codex("1.2.0");
        bench.updates.pass().await;
        assert_eq!((bench.first().state, bench.ran().as_str()), ("available", ""), "not seen yet");
        bench.updates.keep(|kept| (kept.seen, kept.automatic) = (true, false)).unwrap();
        bench.updates.pass().await;
        assert_eq!(bench.ran(), "");
        // Off, a pass asks nobody anything either.
        let off = Bench::codex("1.2.0");
        off.updates.keep(|kept| kept.automatic = false).unwrap();
        off.updates.pass().await;
        assert!(off.asked.lock().unwrap().is_empty());
        bench.updates.keep(|kept| kept.automatic = true).unwrap();
        bench.updates.pass().await;
        assert_eq!(bench.first().state, "updated");
    }

    #[tokio::test]
    async fn an_agent_whose_own_settings_turn_updates_off_waits_for_the_person() {
        let bench = Bench::codex("1.2.0");
        std::fs::create_dir_all(bench.fake.root.join("home/.codex")).unwrap();
        std::fs::write(
            bench.fake.root.join("home/.codex/config.toml"),
            "check_for_update_on_startup = false",
        )
        .unwrap();
        bench.seen().await;
        bench.updates.pass().await;
        assert!(bench.first().self_off);
        assert_eq!((bench.first().state, bench.ran().as_str()), ("available", ""));
        bench.updates.update("codex").await.unwrap();
        assert_eq!(bench.first().state, "updated");
    }

    #[tokio::test]
    async fn a_failed_update_says_so_and_is_not_tried_again_the_same_day() {
        let tries = AtomicUsize::new(0);
        for (body, why) in [("exit 1", "failed"), ("exit 0", "unchanged")] {
            let fake = Fake::new();
            fake.npm_codex("1.0.0");
            let root = fake.root.display().to_string();
            fake.script("usr/bin/npm", &format!("echo x >> '{root}/ran'\n{body}"));
            let bench = bench(fake, LIMIT);
            bench.seen().await;
            bench.updates.pass().await;
            let status = bench.first();
            assert_eq!(
                (status.state, status.why, status.installed.as_deref()),
                ("failed", Some(why), Some("1.0.0"))
            );
            bench.updates.pass().await;
            assert_eq!(bench.ran(), "x\n");
            tries.fetch_add(1, Ordering::SeqCst);
            // The person may.
            bench.updates.update("codex").await.unwrap();
            assert_eq!(bench.ran(), "x\nx\n");
        }
        assert_eq!(tries.load(Ordering::SeqCst), 2);
        // One that left the agent broken says that.
        let fake = Fake::new();
        fake.npm_codex("1.0.0");
        let root = fake.root.display().to_string();
        fake.script(
            "usr/bin/npm",
            &format!("printf '#!/bin/sh\\nexit 1\\n' > '{root}/usr/lib/node_modules/@openai/codex/bin/codex.js'\nexit 1"),
        );
        let bench = bench(fake, LIMIT);
        bench.updates.check(false).await;
        bench.updates.update("codex").await.unwrap();
        assert_eq!((bench.first().state, bench.first().why), ("failed", Some("unreadable")));
    }

    #[tokio::test]
    async fn an_update_past_its_limit_is_ended_with_everything_it_started() {
        let fake = Fake::new();
        fake.npm_codex("1.0.0");
        let root = fake.root.display().to_string();
        fake.script("usr/bin/npm", &format!("(sleep 2; echo late > '{root}/late') &\nsleep 30"));
        let bench = bench(fake, Duration::from_millis(400));
        bench.updates.check(false).await;
        bench.updates.update("codex").await.unwrap();
        assert_eq!((bench.first().state, bench.first().why), ("failed", Some("timedOut")));
        tokio::time::sleep(Duration::from_millis(2_300)).await;
        assert!(!bench.fake.root.join("late").exists());
    }

    #[tokio::test]
    async fn a_copy_in_a_project_is_not_even_asked_for_its_version() {
        let mut fake = Fake::new();
        let root = fake.root.display().to_string();
        fake.place.projects = vec![fake.root.join("project")];
        fake.script("project/bin/codex", &format!("echo x > '{root}/ran'\necho 0.0.1"));
        fake.place.folders.insert(0, fake.root.join("project/bin"));
        let bench = bench(fake, LIMIT);
        bench.updates.check(false).await;
        let status = bench.first();
        assert_eq!(
            (status.can_update, status.why, status.installed),
            (false, Some("unsafePlace"), None)
        );
        assert_eq!(bench.updates.update("codex").await.unwrap_err().reason, "cantUpdate");
        assert_eq!(bench.ran(), "");
    }

    #[test]
    fn only_the_agent_being_updated_is_refused() {
        assert_eq!(admitted(Some("codex"), Some("codex")).unwrap_err().reason, "agentUpdating");
        assert_eq!(admitted(Some("codex"), None).unwrap_err().reason, "agentUpdating");
        assert!(admitted(Some("codex"), Some("claudeCode")).is_ok());
        assert!(admitted(None, None).is_ok());
        assert!(starts("thread.start") && starts("bots.run") && starts("bots.say") && starts("plan.here") && !starts("thread.list"));
    }

    #[test]
    fn a_damaged_file_never_turns_the_switch_back_on() {
        let fake = Fake::new();
        let file = fake.root.join("agent-updates.json");
        assert_eq!(Kept::load(&file), Kept::default());
        for text in ["{", r#"{"version":9,"automatic":true}"#, ""] {
            std::fs::write(&file, text).unwrap();
            assert!(!Kept::load(&file).automatic, "{text}");
        }
    }

    #[test]
    fn homebrew_copies_are_compared_with_homebrews_own_index() {
        let claude = install::row("claudeCode").unwrap();
        let cask = Install::Homebrew {
            prefix: "/opt/homebrew".into(),
            kind: Brew::Cask,
            name: "claude-code@latest",
        };
        assert_eq!(source(claude, &cask), "https://formulae.brew.sh/api/cask/claude-code%40latest.json");
        assert_eq!(newest_in(br#"{"version":"1.6.2,570"}"#, &cask, "latest").as_deref(), Some("1.6.2"));
        let formula = Install::Homebrew {
            prefix: "/opt/homebrew".into(),
            kind: Brew::Formula,
            name: "gemini-cli",
        };
        assert_eq!(
            newest_in(br#"{"versions":{"stable":"0.9.1"}}"#, &formula, "latest").as_deref(),
            Some("0.9.1")
        );
        assert_eq!(
            newest_in(br#"{"latest":"2.2.0","stable":"2.1.0"}"#, &Install::Own, "stable").as_deref(),
            Some("2.1.0")
        );
    }
}
