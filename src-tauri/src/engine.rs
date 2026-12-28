//! Runs the engine (`vixentio-sidecar`) and keeps it running: a clean environment, `hello` first, notifications to
//! the UI, a restart with backoff when it stops, and `shutdown` when the app quits so no agent outlives Vix Code.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tokio::process::Command;
use tokio::sync::{watch, Mutex, Notify};
use uuid::Uuid;

use crate::environments::Environments;
use crate::failure::Failure;
use crate::features::{self, Feature, Features};
use crate::health::{self, Activity, Budget, Plan, Reaper};
use crate::host::Host;
use crate::rpc::{engine_stopped, Connection, NotificationSink, RequestHandler};

pub const PROTOCOL: u64 = 1;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// starting, ready, restarting, stopped or missing.
    pub state: String,
    pub message: Option<String>,
    /// The engine's child reaper while it's ready: running, unavailable, lost, or none (an engine without one, which
    /// isn't an error). Always none while it isn't ready.
    pub reaper: String,
    /// While the reaper isn't running: `waiting` (Vix Code restarts the engine when the agents working here finish)
    /// or `needed` (the person restarts it). None otherwise.
    pub restart: Option<String>,
    /// What this engine can't do (hosting, publish, move), from its last `hello`: available, or not because of the
    /// platform or an older engine (features.rs). None until the first `hello`; kept across restarts, since the same
    /// engine answers the same.
    pub features: Option<Features>,
}

impl EngineStatus {
    fn new(state: &str, message: Option<&str>) -> Self {
        EngineStatus {
            state: state.into(),
            message: message.map(Into::into),
            reaper: Reaper::None.word().into(),
            restart: None,
            features: None,
        }
    }
}

#[derive(Clone, Debug)]
pub struct EngineConfig {
    pub executable: PathBuf,
    pub guard: PathBuf,
    /// The engine's own folder: copies, tasks.
    pub data: PathBuf,
    pub claude: Option<PathBuf>,
    /// Development only: `KEY=VALUE` pairs for the agent's environment (the engine accepts them only in its own Debug
    /// builds), so a scripted fake agent can stand in for Claude Code.
    pub agent_environment: Vec<String>,
    /// Development only: the GitHub CLI Publish uses instead of the person's (the test-only fake-gh).
    pub gh: Option<PathBuf>,
    /// Development only: `KEY=VALUE` pairs for Publish's git and gh, such as fake-gh's state file.
    pub git_environment: Vec<String>,
}

impl EngineConfig {
    /// The engine and the guard beside this app's executable (Tauri puts sidecars there, in a bundle and in
    /// `tauri dev`); in Debug builds `VIXCODE_ENGINE_DIR` may point at a local engine build instead.
    pub fn beside_app(data: PathBuf) -> Option<Self> {
        let directory = match std::env::var_os("VIXCODE_ENGINE_DIR").filter(|_| cfg!(debug_assertions)) {
            Some(directory) => PathBuf::from(directory),
            None => std::env::current_exe().ok()?.parent()?.to_path_buf(),
        };
        let name = |base: &str| if cfg!(windows) { format!("{base}.exe") } else { base.to_string() };
        // Debug builds may name the agent (`VIXCODE_CLAUDE`) and its environment (`VIXCODE_AGENT_ENV`, `;`-separated),
        // and Publish's GitHub CLI (`VIXCODE_GH`) and its environment (`VIXCODE_GIT_ENV`, `;`-separated).
        let development = |key: &str| std::env::var(key).ok().filter(|_| cfg!(debug_assertions));
        let pairs = |key: &str| {
            development(key)
                .map(|pairs| pairs.split(';').filter(|pair| pair.contains('=')).map(str::to_string).collect())
                .unwrap_or_default()
        };
        Some(EngineConfig {
            executable: directory.join(name("vixentio-sidecar")),
            guard: directory.join(name("vixentio-agent-guard")),
            data,
            claude: development("VIXCODE_CLAUDE").map(PathBuf::from),
            agent_environment: pairs("VIXCODE_AGENT_ENV"),
            gh: development("VIXCODE_GH").map(PathBuf::from),
            git_environment: pairs("VIXCODE_GIT_ENV"),
        })
    }

    /// The development settings this build passes that only a Debug engine takes (`SidecarOptions`): its own words
    /// for them, by environment variable.
    fn debug_only(&self) -> Vec<&'static str> {
        [
            ("VIXCODE_AGENT_ENV", !self.agent_environment.is_empty()),
            ("VIXCODE_GH", self.gh.is_some()),
            ("VIXCODE_GIT_ENV", !self.git_environment.is_empty()),
        ]
        .into_iter()
        .filter_map(|(name, set)| set.then_some(name))
        .collect()
    }

    /// Why the engine stopped when it refused its arguments: a Release engine refuses the development settings a Debug
    /// build of Vix Code passes, and that is the one way it happens.
    pub(crate) fn refused_arguments(&self) -> String {
        let set = self.debug_only();
        if set.is_empty() {
            return "The engine refused how Vix Code started it. Reinstall Vix Code.".to_owned();
        }
        format!(
            "The engine didn't start: {} {} set, and only a Debug engine takes {}. Unset {}, or set VIXCODE_ENGINE_DIR to a Debug engine.",
            set.join(" and "),
            if set.len() == 1 { "is" } else { "are" },
            if set.len() == 1 { "it" } else { "them" },
            if set.len() == 1 { "it" } else { "them" },
        )
    }

    fn arguments(&self) -> Vec<String> {
        let mut arguments = vec![
            "--data".into(),
            self.data.to_string_lossy().into_owned(),
            "--guard".into(),
            self.guard.to_string_lossy().into_owned(),
        ];
        if let Some(claude) = &self.claude {
            arguments.extend(["--claude".into(), claude.to_string_lossy().into_owned()]);
        }
        for pair in &self.agent_environment {
            arguments.extend(["--agent-env".into(), pair.clone()]);
        }
        if let Some(gh) = &self.gh {
            arguments.extend(["--gh".into(), gh.to_string_lossy().into_owned()]);
        }
        for pair in &self.git_environment {
            arguments.extend(["--git-env".into(), pair.clone()]);
        }
        arguments
    }
}

/// The engine's exit status when it refuses its arguments (vixentio-sidecar's `main.swift`, EX_USAGE).
const BAD_ARGUMENTS: i32 = 64;

/// The variables the engine gets; nothing else of the app's environment is passed on. The engine reads the person's
/// login-shell PATH itself.
const PASSED: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "LC_ALL",
    "TMPDIR",
    "PATH",
    "SHELL",
    "SystemRoot",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
    "ProgramData",
    "ComSpec",
];

/// A lane's project (id and name) when it runs in Bypass Permissions.
type BypassProject = Option<(Uuid, String)>;

/// The project (id and name) of `thread.start` params or a `thread.list` lane, when its mode is Bypass Permissions.
fn bypass_project(lane: &Value) -> BypassProject {
    if lane["mode"].as_str() != Some("bypassPermissions") {
        return None;
    }
    let project = lane
        .pointer("/project/id")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())?;
    let name = lane.pointer("/project/name").and_then(Value::as_str).unwrap_or_default();
    Some((project, name.to_owned()))
}

/// The agent of `thread.start` params or a `thread.list` lane, as the engine names it: Claude Code when none is named
/// (the engine's default, and the only agent of engines older than agent choice), nothing when it isn't a plain id.
fn lane_agent(lane: &Value) -> Option<String> {
    match lane["agent"].as_str() {
        None => Some("claudeCode".to_owned()),
        Some(agent) => crate::agents::is_agent_id(agent).then(|| agent.to_owned()),
    }
}

pub type StatusSink = Arc<dyn Fn(EngineStatus) + Send + Sync>;
/// Hears each lane a coordinator started once it has a copy (its id, its project, the copy's path): lib.rs records it for
/// the terminal layer, as `thread_start` does with a started lane's.
pub type LaneCopySink = Arc<dyn Fn(Uuid, Uuid, &str) + Send + Sync>;

/// The most lanes a request has over all of its conversation: each message can add a plan's agents, and the one that
/// settles what they made (`settlesV1`). As in the engine.
pub(crate) const REQUEST_LANES: usize = 32;

#[derive(Clone)]
pub(crate) struct Session {
    connection: Arc<Connection>,
    /// Tells the supervisor to kill this session's engine (a restart whose `shutdown` wasn't honoured). Per session,
    /// so it can never reach the engine started after it.
    kill: Arc<Notify>,
    lane_base: bool,
    host_v1: bool,
    publish: features::Availability,
    /// Side chats, fork, pause and usage (protocol 1.10, lanes.rs).
    pub(crate) features: Features,
    pub(crate) environments_v1: bool,
    /// The engine takes a team project's variables for a lane's dev server (`environment.start`'s `teamEnvironment`).
    pub(crate) team_environment_v1: bool,
    /// The engine takes the person's own variables for a project (`project.variables`, personal_env.rs).
    pub(crate) personal_variables_v1: bool,
    /// One start of the dev server takes variables looked up for it (`environment.start`'s `lookedUp`, references.rs).
    pub(crate) looked_up_v1: bool,
    /// A project whose file names no dev command starts the lane copy's own (`environment.start` without a digest).
    pub(crate) found_server_v1: bool,
    /// Per-turn checkpoints and rewind (protocol 1.6).
    pub(crate) checkpoints_v1: bool,
    /// The engine keeps its lanes across restarts (protocol 1.8, restore.rs).
    pub(crate) restore_v1: bool,
    /// A coordinator's lanes start with the project's environment, and `thread.list` names each lane's port block
    /// (protocol 1.16, `coordinatorEnvironmentsV1`).
    pub(crate) coordinator_environments_v1: bool,
    pub(crate) environments: Arc<Environments>,
    // A restarted engine has none of the old session's lanes. Only successful local starts are eligible.
    projects: Arc<Mutex<HashMap<Uuid, Uuid>>>,
    /// Each known lane: its project and name when it runs in Bypass Permissions, `None` otherwise (`bypass_lane`).
    bypass: Arc<Mutex<HashMap<Uuid, BypassProject>>>,
    /// Each known lane's agent, for Run without asking's per-agent settings (`confirm::bypass_lane`).
    agents: Arc<Mutex<HashMap<Uuid, String>>>,
    /// The known lanes that run a team's request (started with a team block, or listed with one after a restart):
    /// Run without asking never covers them (`confirm::bypass_lane`).
    teams: Arc<Mutex<std::collections::HashSet<Uuid>>>,
    /// The coordinators this session started, while they may start lanes (coordinator.rs).
    pub(crate) coordinators: Arc<Mutex<HashMap<Uuid, crate::coordinator::Coordinated>>>,
}

impl Session {
    pub(crate) fn new(connection: Arc<Connection>, hello: &Value, environments: Arc<Environments>) -> Self {
        Self {
            connection,
            kill: Arc::new(Notify::new()),
            lane_base: supports_lane_base(hello),
            host_v1: supports_host_v1(hello),
            environments,
            environments_v1: has_capability(hello, "environmentsV1"),
            team_environment_v1: has_capability(hello, "teamEnvironmentV1"),
            personal_variables_v1: has_capability(hello, "personalVariablesV1"),
            looked_up_v1: has_capability(hello, "lookedUpVariablesV1"),
            found_server_v1: has_capability(hello, "foundServerV1"),
            checkpoints_v1: has_capability(hello, "checkpointsV1"),
            restore_v1: has_capability(hello, "restoreV1"),
            coordinator_environments_v1: has_capability(hello, "coordinatorEnvironmentsV1"),
            publish: Features::from_hello(hello, cfg!(windows)).publish,
            features: Features::from_hello(hello, cfg!(windows)),
            projects: Default::default(),
            bypass: Default::default(),
            agents: Default::default(),
            teams: Default::default(),
            coordinators: Default::default(),
        }
    }

    pub(crate) async fn request(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        check_request(method, &params, self.lane_base)?;
        // The agent whose command line is being updated starts nothing until that's done: this waits for it (agent_updates.rs).
        if crate::agent_updates::starts(method) {
            let agent = match (params["agent"].as_str(), params["thread"].as_str().and_then(|id| id.parse().ok())) {
                (Some(agent), _) => Some(agent.to_owned()),
                (None, _) if method == "thread.start" => lane_agent(&params),
                (None, Some(thread)) => self.agent_of(thread).await,
                _ => None,
            };
            crate::agent_updates::admits(agent.as_deref()).await?;
        }
        self.connection.request(method, params, deadline).await.map_err(health::normalize)
    }

    pub(crate) async fn start_thread(&self, thread: Uuid, project: Uuid, params: Value) -> Result<Value, Failure> {
        // Allow the existing ten-minute copy deadline plus five minutes for approved setup.
        let bypass = bypass_project(&params);
        let agent = lane_agent(&params);
        let team = params["team"].is_object();
        let started = self.request("thread.start", params, Some(Duration::from_secs(900))).await?;
        // A team's lane is known as one before it is known at all (session_search.rs).
        self.note_team(thread, team).await;
        self.projects.lock().await.insert(thread, project);
        self.bypass.lock().await.insert(thread, bypass);
        self.note_agent(thread, agent).await;
        Ok(started)
    }

    /// Notes each listed lane's mode, as the engine recorded it when the lane started.
    pub(crate) async fn remember_modes(&self, lanes: &[Value]) {
        let mut known = self.bypass.lock().await;
        let mut agents = self.agents.lock().await;
        let mut teams = self.teams.lock().await;
        for lane in lanes {
            if let Some(thread) = lane["thread"].as_str().and_then(|s| Uuid::parse_str(s).ok()) {
                known.insert(thread, bypass_project(lane));
                if lane["team"].is_object() {
                    teams.insert(thread);
                } else {
                    teams.remove(&thread);
                }
                match lane_agent(lane) {
                    Some(agent) => agents.insert(thread, agent),
                    None => agents.remove(&thread),
                };
            }
        }
    }

    async fn note_team(&self, thread: Uuid, team: bool) {
        let mut teams = self.teams.lock().await;
        if team {
            teams.insert(thread);
        } else {
            teams.remove(&thread);
        }
    }

    /// Whether a known lane runs a team's request. Ask after `bypass_lane`, which lists a lane this session hasn't seen.
    pub(crate) async fn team_lane(&self, thread: Uuid) -> bool {
        self.teams.lock().await.contains(&thread)
    }

    async fn note_agent(&self, thread: Uuid, agent: Option<String>) {
        let mut agents = self.agents.lock().await;
        match agent {
            Some(agent) => agents.insert(thread, agent),
            None => agents.remove(&thread),
        };
    }

    /// The agent a lane this session knows runs (the engine's id), if it knows it.
    pub(crate) async fn agent_of(&self, thread: Uuid) -> Option<String> {
        self.agents.lock().await.get(&thread).cloned()
    }

    /// The project of a lane that runs in Bypass Permissions, and `None` for any other lane. The answer is the
    /// engine's own record, never what the page says: a lane this session hasn't seen is looked up in `thread.list`
    /// first, so a lane the engine put back after a restart can't take more words unconfirmed.
    pub(crate) async fn bypass_lane(&self, thread: Uuid) -> Result<BypassProject, Failure> {
        if let Some(known) = self.bypass.lock().await.get(&thread) {
            return Ok(known.clone());
        }
        if !self.restore_v1 {
            // An engine that keeps no lanes has only the ones this session started; it refuses any other.
            return Ok(None);
        }
        let listed = self.request("thread.list", json!({}), Some(Duration::from_secs(30))).await?;
        self.remember_modes(listed["lanes"].as_array().map(Vec::as_slice).unwrap_or_default())
            .await;
        Ok(self.bypass.lock().await.get(&thread).cloned().flatten())
    }

    /// The project a lane this session knows runs in (started, forked or put back after a restart).
    pub(crate) async fn project_of(&self, thread: Uuid) -> Option<Uuid> {
        self.projects.lock().await.get(&thread).copied()
    }

    /// A fork is known as a started lane is: in its source's project, for review and Publish, and with its mode. A
    /// fork in the source's mode takes the source's record; a fork in another mode than Bypass Permissions is known not
    /// to bypass; one in Bypass Permissions is left to `bypass_lane`, which reads the engine's own record.
    /// A fork runs the agent it was given, else its source's.
    pub(crate) async fn remember_fork(&self, source: Uuid, fork: Uuid, mode: Option<&str>, agent: Option<&str>) {
        // A fork of a team's lane is taken for a team's too, whatever the engine says: Run without asking never covers it.
        if self.team_lane(source).await {
            self.note_team(fork, true).await;
        }
        if let Some(project) = self.project_of(source).await {
            self.projects.lock().await.insert(fork, project);
        }
        let agent = match agent {
            Some(agent) => crate::agents::is_agent_id(agent).then(|| agent.to_owned()),
            None => self.agent_of(source).await,
        };
        self.note_agent(fork, agent).await;
        let mut known = self.bypass.lock().await;
        match mode {
            None => {
                if let Some(record) = known.get(&source).cloned() {
                    known.insert(fork, record);
                }
            }
            Some("bypassPermissions") => {}
            Some(_) => {
                known.insert(fork, None);
            }
        }
    }

    /// A lane a coordinator started (coordinator.rs), known as a started lane is: its coordinator's project and mode
    /// (Rust's own record), the agent it runs, and never a team's.
    pub(crate) async fn remember_coordinated(&self, thread: Uuid, project: Uuid, bypass: BypassProject, agent: Option<String>) {
        self.projects.lock().await.insert(thread, project);
        self.bypass.lock().await.insert(thread, bypass);
        self.note_team(thread, false).await;
        self.note_agent(thread, agent).await;
    }

    /// A lane the engine put back after a restart, in a registered project: it can be reviewed and published again.
    pub(crate) async fn remember_project(&self, thread: Uuid, project: Uuid) {
        self.projects.lock().await.insert(thread, project);
    }

    pub(crate) async fn review(
        &self,
        method: &str,
        threads: &[Uuid],
        mut params: Value,
        registry: &crate::projects::Projects,
    ) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::Publish, self.publish) {
            return Err(refusal);
        }
        if !(1..=REQUEST_LANES).contains(&threads.len()) || threads.iter().enumerate().any(|(i, id)| threads[..i].contains(id)) {
            return Err(Failure::invalid(&format!("Choose up to {REQUEST_LANES} distinct threads.")));
        }
        let project = {
            let known = self.projects.lock().await;
            let project = known
                .get(&threads[0])
                .copied()
                .ok_or_else(|| Failure::new("threadNotFound", "That thread isn't available."))?;
            if !threads.iter().all(|id| known.get(id) == Some(&project)) {
                return Err(Failure::invalid("Choose threads in the same project."));
            }
            project
        };
        if registry.get(project).await.is_none() {
            return Err(Failure::new("projectMissing", "That project isn't in Vix Code any more."));
        }
        params["threads"] = json!(threads);
        let deadline = match method {
            // Publishing can pause for the person's permission at each step.
            "thread.publish" => None,
            // Fetches the base and merges it into each lane's copy, or one lane's change into another's.
            "thread.updateBranch" | "thread.syncBase" | "thread.undoSync" | "thread.joinLanes" | "thread.undoJoin" => {
                Some(Duration::from_secs(600))
            }
            _ => Some(Duration::from_secs(120)),
        };
        self.connection
            .request(method, params, deadline)
            .await
            .map_err(|failure| features::normalize(health::normalize(failure), Feature::Publish))
    }
}

fn has_capability(hello: &Value, name: &str) -> bool {
    hello["capabilities"]
        .as_array()
        .is_some_and(|words| words.iter().any(|word| word == name))
}

fn supports_lane_base(hello: &Value) -> bool {
    has_capability(hello, "laneBaseV1")
}

fn supports_host_v1(hello: &Value) -> bool {
    has_capability(hello, "hostV1")
}

fn check_request(method: &str, params: &Value, lane_base: bool) -> Result<(), Failure> {
    if method == "thread.start" && params.get("after").is_some() && !lane_base {
        return Err(Failure::new(
            "protocolMismatch",
            "Update the engine to start an agent with earlier changes.",
        ));
    }
    Ok(())
}

/// What the supervisor knows about the engine's health (health.rs).
#[derive(Default)]
struct HealthState {
    reaper: Option<Reaper>,
    /// Agents working on this computer, as the window last reported them (`Engine::lanes_changed`).
    local_agents: u32,
    budget: Budget,
    /// The status's `restart` word.
    restart: Option<&'static str>,
}

/// What may not be interrupted, or would be, counted while it's in flight (`Engine::busy`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Busy {
    Starting,
    Publishing,
    Moving,
}

struct Shared {
    config: EngineConfig,
    host: Option<Arc<Host>>,
    notifications: NotificationSink,
    status_sink: StatusSink,
    requests: Option<RequestHandler>,
    connection: Mutex<Option<Session>>,
    status: std::sync::Mutex<EngineStatus>,
    /// From the last `hello` (features.rs).
    features: std::sync::Mutex<Option<Features>>,
    /// The engine's version from its last `hello` (`diagnostics.rs`).
    version: std::sync::Mutex<Option<String>>,
    stopping: watch::Sender<bool>,
    health: std::sync::Mutex<HealthState>,
    starting: AtomicU32,
    publishing: AtomicU32,
    moving: AtomicU32,
    /// Wakes the health watcher: the reaper, the window's agents, hosting or a busy count changed.
    changed: Arc<Notify>,
    /// The next end of the engine is a restart Vix Code asked for, not a crash.
    restart_requested: AtomicBool,
    /// One restart at a time.
    restarting: Mutex<()>,
    /// Restarts done (the person's, Vix Code's own, and a stopped engine started again): a press that waited for
    /// another restart to finish sees it changed and doesn't restart the new engine again.
    restarts: AtomicU64,
    /// Where a coordinator's lanes' copies go (`Engine::on_lane_copy`).
    lane_copies: std::sync::Mutex<Option<LaneCopySink>>,
    /// The person's own variables, handed to each engine as it starts (`Engine::with_variables`).
    variables: std::sync::Mutex<Option<Arc<crate::personal_env::PersonalEnv>>>,
    /// The gateway sign-ins' tokens, handed over the same way (`Engine::with_gateways`).
    gateways: std::sync::Mutex<Option<Arc<crate::gateways::Gateways>>>,
}

impl Shared {
    fn counter(&self, busy: Busy) -> &AtomicU32 {
        match busy {
            Busy::Starting => &self.starting,
            Busy::Publishing => &self.publishing,
            Busy::Moving => &self.moving,
        }
    }

    fn activity(&self) -> Activity {
        Activity {
            local_agents: self.health.lock().unwrap().local_agents,
            starting: self.starting.load(Ordering::SeqCst),
            publishing: self.publishing.load(Ordering::SeqCst),
            moving: self.moving.load(Ordering::SeqCst),
            hosted_runs: self.host.as_ref().is_some_and(|host| host.has_run_in_progress()),
        }
    }

    /// Sets the reaper (None while no engine is connected) and says so.
    fn set_reaper(&self, reaper: Option<Reaper>) {
        {
            let mut health = self.health.lock().unwrap();
            health.reaper = reaper;
            health.restart = None;
        }
        self.publish();
        self.changed.notify_one();
    }

    fn set_restart(&self, restart: Option<&'static str>) {
        let changed = {
            let mut health = self.health.lock().unwrap();
            std::mem::replace(&mut health.restart, restart) != restart
        };
        if changed {
            self.publish();
        }
    }

    /// The current status with the reaper's words, to the window.
    fn publish(&self) {
        let status = {
            let mut status = self.status.lock().unwrap();
            let health = self.health.lock().unwrap();
            let ready = status.state == "ready";
            status.reaper = health.reaper.filter(|_| ready).unwrap_or(Reaper::None).word().into();
            status.restart = health.restart.filter(|_| ready).map(Into::into);
            status.features = *self.features.lock().unwrap();
            status.clone()
        };
        (self.status_sink)(status);
    }
}

/// Counts something in flight for as long as it lives (`Engine::busy`).
pub struct BusyGuard {
    shared: Arc<Shared>,
    busy: Busy,
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.shared.counter(self.busy).fetch_sub(1, Ordering::SeqCst);
        self.shared.changed.notify_one();
    }
}

#[derive(Clone)]
pub struct Engine {
    shared: Arc<Shared>,
    supervisor: Arc<Mutex<Option<tauri::async_runtime::JoinHandle<()>>>>,
}

/// Waits between restarts; after five stops in two minutes it stays stopped.
const BACKOFF: [u64; 5] = [1, 2, 5, 10, 30];
const RESTARTS_WINDOW: Duration = Duration::from_secs(120);

impl Engine {
    pub fn start(
        config: EngineConfig,
        notifications: NotificationSink,
        status_sink: StatusSink,
        requests: Option<RequestHandler>,
        host: Option<Arc<Host>>,
    ) -> Self {
        let (stopping, _) = watch::channel(false);
        let shared = Arc::new(Shared {
            config,
            host,
            notifications,
            status_sink,
            requests,
            connection: Mutex::new(None),
            status: std::sync::Mutex::new(EngineStatus::new("starting", None)),
            features: Default::default(),
            version: Default::default(),
            stopping,
            health: Default::default(),
            starting: AtomicU32::new(0),
            publishing: AtomicU32::new(0),
            moving: AtomicU32::new(0),
            changed: Arc::new(Notify::new()),
            restart_requested: AtomicBool::new(false),
            restarting: Mutex::new(()),
            restarts: AtomicU64::new(0),
            lane_copies: Default::default(),
            variables: Default::default(),
            gateways: Default::default(),
        });
        tauri::async_runtime::spawn(watch_health(
            Arc::downgrade(&shared),
            shared.changed.clone(),
            shared.stopping.subscribe(),
        ));
        let task = tauri::async_runtime::spawn(supervise(shared.clone()));
        Engine {
            shared,
            supervisor: Arc::new(Mutex::new(Some(task))),
        }
    }

    /// Where the copies of lanes a coordinator starts are told (coordinator.rs), from now on.
    pub fn on_lane_copy(&self, sink: LaneCopySink) {
        *self.shared.lane_copies.lock().unwrap() = Some(sink);
    }

    /// The person's own variables (personal_env.rs), for each engine from now on.
    pub fn with_variables(&self, variables: Arc<crate::personal_env::PersonalEnv>) {
        *self.shared.variables.lock().unwrap() = Some(variables);
    }

    /// The gateway sign-ins' tokens (gateways.rs), for each engine from now on.
    pub fn with_gateways(&self, gateways: Arc<crate::gateways::Gateways>) {
        *self.shared.gateways.lock().unwrap() = Some(gateways);
    }

    pub async fn supports_host_v1(&self) -> bool {
        self.shared.connection.lock().await.as_ref().is_some_and(|session| session.host_v1)
    }

    pub async fn status(&self) -> EngineStatus {
        self.shared.status.lock().unwrap().clone()
    }

    /// The engine's version from its last `hello`, or None before it first answers.
    pub fn version(&self) -> Option<String> {
        self.shared.version.lock().unwrap().clone()
    }

    /// The window's count of agents working on this computer changed (its attention report, tray.rs): the event an
    /// automatic restart that waits for agents to finish listens to. Hosting's own notifications and the end of
    /// anything `busy` counts wake it too; there is no timer.
    pub fn lanes_changed(&self, local_agents: u32) {
        let changed = std::mem::replace(&mut self.shared.health.lock().unwrap().local_agents, local_agents) != local_agents;
        if changed {
            self.shared.changed.notify_one();
        }
    }

    /// Counts `busy` until the guard is dropped.
    pub fn busy(&self, busy: Busy) -> BusyGuard {
        self.shared.counter(busy).fetch_add(1, Ordering::SeqCst);
        BusyGuard {
            shared: self.shared.clone(),
            busy,
        }
    }

    /// Refuses new agents while the reaper isn't running, with the fixed sentence (the engine would refuse them too).
    pub fn check_new_agents(&self) -> Result<(), Failure> {
        match self.shared.health.lock().unwrap().reaper {
            Some(reaper) if reaper.refuses_new_work() => Err(health::refusal()),
            _ => Ok(()),
        }
    }

    /// The person's Restart engine. Agents that work stop (they come back stopped, with Resume; the window asked
    /// first); a Publish or a move to the cloud is never interrupted. Hosting is drained first and comes back with the
    /// new engine. Answers once the old engine has gone. An engine that stopped for good (it kept stopping, couldn't
    /// start or didn't match) is started again. A press that waited for another restart to finish (a double press,
    /// or Vix Code's own restart) restarts nothing more: the engine it asked for is already starting.
    pub async fn restart(&self) -> Result<(), Failure> {
        let before = self.shared.restarts.load(Ordering::SeqCst);
        let result = {
            let _one = self.shared.restarting.lock().await;
            if self.shared.restarts.load(Ordering::SeqCst) != before {
                Ok(())
            } else if let Some(refusal) = health::person_refusal(self.shared.activity()) {
                Err(refusal)
            } else if self.start_again().await {
                Ok(())
            } else {
                restart(&self.shared).await
            }
        };
        // The new engine's hello may have come while this held `restarting`: look at its health now.
        self.shared.changed.notify_one();
        result
    }

    /// Starts a new supervisor when the last one ended for good (`supervise` returned: the engine kept stopping,
    /// couldn't be started, didn't match this version or wasn't there). Not while quitting. The caller holds
    /// `restarting`.
    async fn start_again(&self) -> bool {
        let mut supervisor = self.supervisor.lock().await;
        // The window reads "stopped" (or "missing") just before the supervisor returns: a press in between waits for
        // it. The handle isn't awaited here, because `shutdown` may still await it and it can be awaited only once.
        let finished = |task: &tauri::async_runtime::JoinHandle<()>| task.inner().is_finished();
        if matches!(self.shared.status.lock().unwrap().state.as_str(), "stopped" | "missing") {
            for _ in 0..200 {
                if supervisor.as_ref().is_none_or(finished) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        }
        let ended = supervisor.as_ref().is_some_and(finished);
        if !ended || *self.shared.stopping.borrow() {
            return false;
        }
        set_status(&self.shared, EngineStatus::new("starting", None)).await;
        *supervisor = Some(tauri::async_runtime::spawn(supervise(self.shared.clone())));
        self.shared.restarts.fetch_add(1, Ordering::SeqCst);
        true
    }

    pub(crate) async fn session(&self) -> Result<Session, Failure> {
        self.shared
            .connection
            .lock()
            .await
            .clone()
            .ok_or_else(|| Failure::new("engineNotReady", "The engine isn't running yet. Try again in a moment."))
    }

    /// A request to the engine. `deadline` None waits for the answer however long it takes (a plan's approval
    /// answers at the agent's next stop).
    pub async fn request(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        self.session().await?.request(method, params, deadline).await
    }

    /// Bound the whole exit, including an engine stuck in hello or a stalled host drain.
    pub async fn shutdown(&self) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(4);
        self.shared.stopping.send_replace(true);
        let session = self.shared.connection.lock().await.clone();
        if let Some(Session { connection, .. }) = session {
            shutdown_connection(&connection, self.shared.host.as_deref(), Duration::from_millis(3800)).await;
        }
        if let Some(mut task) = self.supervisor.lock().await.take() {
            if tokio::time::timeout_at(deadline - Duration::from_millis(100), &mut task)
                .await
                .is_err()
            {
                // Dropping the supervisor drops its sidecar, which kills the sidecar's own process group.
                task.abort();
                let _ = tokio::time::timeout_at(deadline, task).await;
            }
        }
    }
}

/// Drains hosting and asks the engine to stop its agents, together and within `cap`. `shutdown` goes out at once,
/// not after the drain's answer: the engine closes its host leases itself while stopping, so a stalled network can
/// only cost the drain its own short bound (a quarter of `cap`), never the agents' time to stop.
pub(crate) async fn shutdown_connection(connection: &Connection, host: Option<&Host>, cap: Duration) {
    let _ = tokio::time::timeout(cap, async {
        let drain = async {
            if let Some(host) = host {
                host.drain(cap / 4).await;
            }
        };
        let stop = async {
            let _ = connection.request("shutdown", json!({}), Some(cap)).await;
            connection.closed().await;
        };
        tokio::join!(drain, stop);
    })
    .await;
}

/// The running sidecar. On Unix it leads its own process group, and whenever it's killed, or dropped before it was
/// reaped (the supervisor aborted at quit), the whole group is killed by the sidecar's own id, never by name. The
/// engine starts agents and dev servers in process groups of their own and stops them itself on `shutdown` or when
/// its input ends, and its child reaper stops them if it dies (docs/security-notes.md); this is the backstop for
/// everything still in its group. On Windows, where the engine has no reaper, the guard holds a job object the engine
/// joined before it was asked anything: everything the engine starts joins it too, and all of it ends when the guard
/// drops or Vix Code itself dies (job.rs).
struct Sidecar {
    child: tokio::process::Child,
    #[cfg(windows)]
    job: crate::job::Job,
}

impl Sidecar {
    /// Takes charge of an engine that was just spawned. On Windows it joins its job first; if it can't, this fails
    /// and the dropped child is killed (`kill_on_drop`): an engine whose agents could outlive it doesn't run.
    #[cfg(windows)]
    fn adopt(child: tokio::process::Child) -> std::io::Result<Self> {
        let job = crate::job::Job::new()?;
        let handle = child
            .raw_handle()
            .ok_or_else(|| std::io::Error::other("the engine has already ended"))?;
        // SAFETY: `child` owns the handle and is alive for the call.
        unsafe { job.assign(handle) }?;
        Ok(Sidecar { child, job })
    }

    #[cfg(not(windows))]
    fn adopt(child: tokio::process::Child) -> std::io::Result<Self> {
        Ok(Sidecar { child })
    }

    fn kill_group(&mut self) {
        // `id` is None once the child was reaped, so a reused id is never signalled.
        #[cfg(unix)]
        if let Some(group) = self.child.id().and_then(|id| libc::pid_t::try_from(id).ok()).filter(|&id| id > 1) {
            unsafe {
                libc::killpg(group, libc::SIGKILL);
            }
        }
        // Windows: everything in the engine's job, the engine included.
        #[cfg(windows)]
        self.job.terminate();
        let _ = self.child.start_kill();
    }

    async fn kill(&mut self) {
        self.kill_group();
        let _ = self.child.wait().await;
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        self.kill_group();
    }
}

async fn set_status(shared: &Shared, status: EngineStatus) {
    *shared.status.lock().unwrap() = status;
    shared.publish();
}

/// Waits for the health to change and acts on it, until the engine stops for good.
async fn watch_health(shared: Weak<Shared>, changed: Arc<Notify>, mut stopping: watch::Receiver<bool>) {
    loop {
        tokio::select! {
            _ = changed.notified() => {}
            result = stopping.changed() => {
                if result.is_err() || *stopping.borrow() {
                    return;
                }
            }
        }
        let Some(shared) = shared.upgrade() else { return };
        consider(&shared).await;
    }
}

/// Restarts the engine by itself when its reaper isn't running and nothing would stop, or says why it waits.
async fn consider(shared: &Shared) {
    // A restart in progress (the person's, or this one's) brings a new hello, which looks again.
    let Ok(_one) = shared.restarting.try_lock() else { return };
    if *shared.stopping.borrow() || shared.connection.lock().await.is_none() {
        return;
    }
    let activity = shared.activity();
    let now = Instant::now();
    let plan = {
        let mut health = shared.health.lock().unwrap();
        let Some(reaper) = health.reaper else { return };
        let plan = health::plan(reaper, activity, health.budget.available(now));
        if plan == Plan::Restart {
            health.budget.record(now);
        }
        plan
    };
    shared.set_restart(plan.word());
    if plan == Plan::Restart {
        let _ = restart(shared).await;
    }
}

/// How long the old engine gets to drain hosting and stop its agents before it's killed.
const RESTART_CAP: Duration = Duration::from_millis(3800);

/// Ends the engine the way quit does (hosting drained, `shutdown`, bounded) and lets the supervisor start a new one
/// at once. The caller holds `restarting`.
async fn restart(shared: &Shared) -> Result<(), Failure> {
    let session = shared
        .connection
        .lock()
        .await
        .clone()
        .ok_or_else(|| Failure::new("engineNotReady", "The engine isn't running yet. Try again in a moment."))?;
    shared.restart_requested.store(true, Ordering::SeqCst);
    shutdown_connection(&session.connection, shared.host.as_deref(), RESTART_CAP).await;
    if !session.connection.is_closed() {
        session.kill.notify_one();
    }
    // Until the supervisor let go of it, so a second restart can't act on the same engine.
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        let current = shared.connection.lock().await.as_ref().map(|s| s.connection.clone());
        if !current.is_some_and(|current| Arc::ptr_eq(&current, &session.connection)) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    shared.restarts.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

fn environment() -> Vec<(String, String)> {
    PASSED
        .iter()
        .filter_map(|name| std::env::var(name).ok().map(|value| (name.to_string(), value)))
        .collect()
}

/// Hands each `coordinator.activity` of one engine to the session's record of its coordinators, in order, and a lane's
/// new copy to `Engine::on_lane_copy`'s sink. Ends with the engine's output.
async fn follow_coordinators(shared: Weak<Shared>, mut activities: tokio::sync::mpsc::UnboundedReceiver<Value>) {
    while let Some(params) = activities.recv().await {
        let Some(shared) = shared.upgrade() else { return };
        let session = shared.connection.lock().await.clone();
        let Some(session) = session else { continue };
        if let Some(copy) = session.coordinator_activity(&params).await {
            let sink = shared.lane_copies.lock().unwrap().clone();
            if let Some(sink) = sink {
                sink(copy.lane, copy.project, &copy.copy);
            }
        }
    }
}

async fn supervise(shared: Arc<Shared>) {
    // Keep the listener (and bookmarks) across sidecar restarts, never its old routes.
    let preview = crate::preview::Preview::bind().ok().map(Arc::new);
    let mut stops: VecDeque<Instant> = VecDeque::new();
    let mut stopping = shared.stopping.subscribe();
    loop {
        if *stopping.borrow() {
            return;
        }
        if !Path::new(&shared.config.executable).is_file() {
            crate::diagnostics::record_error("engineMissing");
            set_status(
                &shared,
                EngineStatus::new("missing", Some("This build of Vix Code has no engine. Agents can't run here.")),
            )
            .await;
            return;
        }
        let _ = std::fs::create_dir_all(&shared.config.data);
        let mut command = Command::new(&shared.config.executable);
        command
            .args(shared.config.arguments())
            .env_clear()
            .envs(environment())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        #[cfg(unix)]
        command.process_group(0);
        let mut child = match command.spawn().and_then(Sidecar::adopt) {
            Ok(child) => child,
            Err(_) => {
                set_status(&shared, EngineStatus::new("stopped", Some("Vix Code couldn't start its engine."))).await;
                return;
            }
        };
        let (Some(stdin), Some(stdout)) = (child.child.stdin.take(), child.child.stdout.take()) else {
            return;
        };
        crate::across_plan::forget();
        let notifications = shared.notifications.clone();
        let host = shared.host.clone();
        let environments = Arc::new(Environments::new(preview.clone()));
        let routes = environments.clone();
        let health = Arc::downgrade(&shared);
        // A coordinator's activity reaches Rust's record one at a time in the engine's order (coordinator.rs), as the
        // window hears it, which stays in the engine's order with the lanes' own notifications. A lane the window acts
        // on before Rust's record has it is looked up in the engine's list, as one put back after a restart is.
        let (coordination, activities) = tokio::sync::mpsc::unbounded_channel::<Value>();
        tauri::async_runtime::spawn(follow_coordinators(Arc::downgrade(&shared), activities));
        let sink: NotificationSink = Arc::new(move |method, params| {
            if method.starts_with("host.") {
                if let Some(host) = &host {
                    host.notification(method, params);
                }
                // A hosted run may have ended: an automatic restart may be waiting for it.
                if let Some(shared) = health.upgrade() {
                    shared.changed.notify_one();
                }
            } else if method == "engine.reaper" {
                // Only `lost` exists; the engine refuses new work from now until it restarts.
                if params["state"] == "lost" {
                    crate::diagnostics::record_error("reaperLost");
                    if let Some(shared) = health.upgrade() {
                        shared.set_reaper(Some(Reaper::Lost));
                    }
                }
            } else if method == "environment.state" {
                if let Some(params) = routes.notification(params) {
                    notifications(method, params);
                }
            } else if method == "coordinator.activity" {
                // Before the lane's own `environment.state` can arrive: its block is routed from here on.
                routes.coordinator_activity(&params);
                let _ = coordination.send(params.clone());
                notifications(method, params);
            } else if method == "plan.acrossActivity" {
                // The window hears only what across_plan.rs checked.
                if let Some(params) = crate::across_plan::heard(&params) {
                    notifications(method, params);
                }
            } else {
                notifications(method, params);
            }
        });
        let connection = Connection::with_handler(stdout, stdin, sink, shared.requests.clone());
        let hello = connection
            .request(
                "hello",
                json!({ "protocol": PROTOCOL, "client": concat!("vix-code/", env!("CARGO_PKG_VERSION")) }),
                Some(Duration::from_secs(15)),
            )
            .await;
        let mut kill = None;
        match hello {
            Ok(hello) => {
                *shared.features.lock().unwrap() = Some(Features::from_hello(&hello, cfg!(windows)));
                *shared.version.lock().unwrap() = hello["engine"].as_str().and_then(crate::diagnostics::sanitize_version);
                let session = Session::new(connection.clone(), &hello, environments.clone());
                kill = Some(session.kill.clone());
                let takes_variables = session.personal_variables_v1;
                let takes_gateways = session.features.claude_gateways == crate::features::Availability::Available;
                *shared.connection.lock().await = Some(session);
                let variables = shared.variables.lock().unwrap().clone().filter(|_| takes_variables);
                if let Some(variables) = variables {
                    crate::personal_env::hand_over(variables, connection.clone()).await;
                }
                let gateways = shared.gateways.lock().unwrap().clone().filter(|_| takes_gateways);
                if let Some(gateways) = gateways {
                    crate::gateways::hand_over(gateways, connection.clone()).await;
                }
                if let Some(host) = &shared.host {
                    host.connected(connection.clone(), &hello).await;
                }
                *shared.status.lock().unwrap() = EngineStatus::new("ready", None);
                // `engine.reaper` may have come in before this answer was read; a loss is never undone.
                let lost = shared.health.lock().unwrap().reaper == Some(Reaper::Lost);
                shared.set_reaper(Some(if lost { Reaper::Lost } else { Reaper::from_hello(&hello) }));
            }
            Err(failure) if failure.reason == "protocolMismatch" => {
                child.kill().await;
                set_status(
                    &shared,
                    EngineStatus::new(
                        "stopped",
                        Some("This engine doesn't match this version of Vix Code. Reinstall Vix Code."),
                    ),
                )
                .await;
                return;
            }
            // No answer: end this process; its output closes and it's restarted below like any stop.
            Err(_) => {
                child.kill().await;
            }
        }
        let killed = async {
            match &kill {
                Some(kill) => kill.notified().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = connection.closed() => {}
            _ = stopping.changed() => {
                let _ = tokio::time::timeout(Duration::from_secs(10), connection.closed()).await;
            }
            _ = killed => child.kill().await,
        }
        *shared.connection.lock().await = None;
        {
            let mut health = shared.health.lock().unwrap();
            health.reaper = None;
            health.restart = None;
        }
        environments.disconnect();
        let exit = match tokio::time::timeout(Duration::from_secs(6), child.child.wait()).await {
            Ok(Ok(status)) => status.code(),
            _ => {
                child.kill().await;
                None
            }
        };
        // EOF can precede process exit. Keep the hosting lock until the old sidecar is gone.
        if let Some(host) = &shared.host {
            host.disconnected();
        }
        if *stopping.borrow() {
            set_status(&shared, EngineStatus::new("stopped", None)).await;
            return;
        }
        // The engine refused how it was started and never answered: starting it again the same way can't help, so say
        // why instead of "The engine stopped".
        if kill.is_none() && exit == Some(BAD_ARGUMENTS) {
            set_status(&shared, EngineStatus::new("stopped", Some(&shared.config.refused_arguments()))).await;
            return;
        }
        // A restart Vix Code asked for: the window hears it as any restart (its lanes come back stopped, with
        // Resume), but it isn't a crash and starts again at once.
        if shared.restart_requested.swap(false, Ordering::SeqCst) {
            set_status(
                &shared,
                EngineStatus::new(
                    "restarting",
                    Some("The engine is restarting. Its agents stopped; their changes so far are kept."),
                ),
            )
            .await;
            continue;
        }
        let now = Instant::now();
        stops.push_back(now);
        while stops.front().is_some_and(|t| now.duration_since(*t) > RESTARTS_WINDOW) {
            stops.pop_front();
        }
        if stops.len() >= BACKOFF.len() {
            set_status(
                &shared,
                EngineStatus::new("stopped", Some("The engine keeps stopping. Quit and reopen Vix Code.")),
            )
            .await;
            return;
        }
        set_status(&shared, EngineStatus::new("restarting", Some(&engine_stopped().message))).await;
        let wait = Duration::from_secs(BACKOFF[stops.len() - 1]);
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = stopping.changed() => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn older_engines_cannot_silently_ignore_after() {
        let old = supports_lane_base(&json!({"protocol":1}));
        let current = supports_lane_base(&json!({"capabilities":["threadsV1","laneBaseV1"]}));
        let dependent = json!({"after":["one"]});
        assert_eq!(
            check_request("thread.start", &dependent, old).unwrap_err().reason,
            "protocolMismatch"
        );
        assert!(check_request("thread.start", &dependent, current).is_ok());
        assert!(check_request("thread.start", &json!({}), old).is_ok());
        assert!(check_request("thread.stop", &json!({}), old).is_ok());
    }

    #[tokio::test]
    async fn review_only_for_local_lanes_of_one_registered_project_in_the_current_session() {
        use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

        let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
        std::fs::create_dir_all(root.join(".git")).unwrap();
        let registry = crate::projects::Projects::load(root.join("settings.json"));
        let project = registry.add(&root).await.unwrap();
        let (client, server) = duplex(8192);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let response = json!({"jsonrpc":"2.0","id":request["id"],"result":request["params"]});
                output.write_all(format!("{response}\n").as_bytes()).await.unwrap();
            }
        });
        let hello = json!({"capabilities":["publishV1"]});
        let old = Session::new(connection.clone(), &json!({}), Default::default());
        let session = Session::new(connection.clone(), &hello, Default::default());
        let [a, b, c] = std::array::from_fn(|_| Uuid::new_v4());
        let method = "thread.publishPreflight";
        assert_eq!(
            old.review(method, &[a], json!({}), &registry).await.unwrap_err().reason,
            if cfg!(windows) { "notOnWindows" } else { "protocolMismatch" }
        );
        for (thread, id) in [(a, project.id), (b, project.id), (c, Uuid::new_v4())] {
            session.start_thread(thread, id, json!({"thread":thread})).await.unwrap();
        }
        for invalid in [
            vec![],
            vec![a, a],
            vec![a, c],
            vec![a, Uuid::new_v4()],
            (0..=REQUEST_LANES).map(|_| Uuid::new_v4()).collect(),
        ] {
            assert_eq!(
                session.review(method, &invalid, json!({}), &registry).await.unwrap_err().reason,
                "invalidInput"
            );
        }
        for (name, params) in [
            (method, json!({})),
            ("thread.requestDiff", json!({"path":"index.ts"})),
            ("thread.publish", json!({"title":"Edit","body":"","draft":true})),
            ("thread.updateBranch", json!({"base":"main"})),
            ("thread.syncBase", json!({})),
        ] {
            let answer = session.review(name, &[b, a], params.clone(), &registry).await.unwrap();
            let mut expected = params;
            expected["threads"] = json!([b, a]);
            assert_eq!(answer, expected);
        }
        let most: Vec<_> = (0..REQUEST_LANES).map(|_| Uuid::new_v4()).collect();
        for &thread in &most {
            session.start_thread(thread, project.id, json!({"thread":thread})).await.unwrap();
        }
        assert_eq!(
            session.review(method, &most, json!({}), &registry).await.unwrap()["threads"],
            json!(most)
        );
        let restarted = Session::new(connection, &hello, Default::default());
        assert_eq!(
            restarted.review(method, &[a], json!({}), &registry).await.unwrap_err().reason,
            "threadNotFound"
        );
        registry.remove(project.id).await.unwrap();
        assert_eq!(
            session.review(method, &[a], json!({}), &registry).await.unwrap_err().reason,
            "projectMissing"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_engine_gets_its_folders_and_the_guard_as_arguments() {
        let config = EngineConfig {
            executable: "/app/vixentio-sidecar".into(),
            guard: "/app/vixentio-agent-guard".into(),
            data: "/data/Engine".into(),
            claude: Some("/usr/local/bin/claude".into()),
            agent_environment: vec!["FAKE_CLAUDE_SCRIPT=/tmp/script.json".into()],
            gh: None,
            git_environment: Vec::new(),
        };
        assert_eq!(
            config.arguments(),
            [
                "--data",
                "/data/Engine",
                "--guard",
                "/app/vixentio-agent-guard",
                "--claude",
                "/usr/local/bin/claude",
                "--agent-env",
                "FAKE_CLAUDE_SCRIPT=/tmp/script.json"
            ]
        );
    }

    #[test]
    fn a_stand_in_github_cli_goes_to_the_engine_after_the_agent() {
        let config = EngineConfig {
            executable: "/app/vixentio-sidecar".into(),
            guard: "/app/vixentio-agent-guard".into(),
            data: "/data/Engine".into(),
            claude: None,
            agent_environment: Vec::new(),
            gh: Some("/tmp/publish/bin/fake-gh".into()),
            git_environment: vec!["FAKE_GH_STATE=/tmp/publish/fake-gh.json".into(), "FAKE_GH_GIT=/usr/bin/git".into()],
        };
        assert_eq!(
            config.arguments(),
            [
                "--data",
                "/data/Engine",
                "--guard",
                "/app/vixentio-agent-guard",
                "--gh",
                "/tmp/publish/bin/fake-gh",
                "--git-env",
                "FAKE_GH_STATE=/tmp/publish/fake-gh.json",
                "--git-env",
                "FAKE_GH_GIT=/usr/bin/git"
            ]
        );
    }

    #[test]
    fn a_refused_start_names_the_debug_only_settings() {
        let mut config = EngineConfig {
            executable: "/app/vixentio-sidecar".into(),
            guard: "/app/vixentio-agent-guard".into(),
            data: "/data/Engine".into(),
            claude: Some("/usr/local/bin/claude".into()),
            agent_environment: Vec::new(),
            gh: None,
            git_environment: Vec::new(),
        };
        // `--claude` is taken by a Release engine too.
        assert_eq!(
            config.refused_arguments(),
            "The engine refused how Vix Code started it. Reinstall Vix Code."
        );
        config.gh = Some("/tmp/fake-gh".into());
        assert_eq!(
            config.refused_arguments(),
            "The engine didn't start: VIXCODE_GH is set, and only a Debug engine takes it. Unset it, or set VIXCODE_ENGINE_DIR to a Debug engine."
        );
        config.git_environment = vec!["A=b".into()];
        assert_eq!(
            config.refused_arguments(),
            "The engine didn't start: VIXCODE_GH and VIXCODE_GIT_ENV are set, and only a Debug engine takes them. Unset them, or set VIXCODE_ENGINE_DIR to a Debug engine."
        );
    }

    /// A Release engine exits at once when a Debug build passes it development settings: the window says why, once,
    /// rather than "The engine stopped" and a restart loop.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_engine_that_refuses_its_arguments_says_why_and_isnt_restarted() {
        use std::os::unix::fs::PermissionsExt;
        let data = std::env::temp_dir().join(format!("vix-engine-refused-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        let script = data.join("release-engine");
        let starts = data.join("starts");
        std::fs::write(&script, format!("#!/bin/sh\necho x >> '{}'\nexit 64\n", starts.display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let config = EngineConfig {
            executable: script,
            guard: "/nonexistent".into(),
            data: data.join("engine"),
            claude: None,
            agent_environment: Vec::new(),
            gh: Some("/tmp/fake-gh".into()),
            git_environment: Vec::new(),
        };
        let engine = Engine::start(config, Arc::new(|_, _| {}), Arc::new(|_| {}), None, None);
        for _ in 0..400 {
            if engine.status().await.state == "stopped" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let status = engine.status().await;
        assert_eq!(status.state, "stopped");
        assert!(
            status.message.as_deref().unwrap_or_default().contains("VIXCODE_GH is set"),
            "{:?}",
            status.message
        );
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(std::fs::read_to_string(&starts).unwrap().lines().count(), 1);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn only_listed_variables_reach_the_engine() {
        std::env::set_var("VIXCODE_TEST_SECRET", "x");
        let passed = environment();
        assert!(passed.iter().all(|(name, _)| PASSED.contains(&name.as_str())));
        assert!(!passed.iter().any(|(name, _)| name == "VIXCODE_TEST_SECRET"));
    }

    /// An engine that ignores `shutdown`: quitting still ends within its budget, and everything in the sidecar's
    /// process group (here a child it started) is killed with it, by the group's own id.
    #[cfg(unix)]
    #[tokio::test]
    async fn an_engine_that_ignores_shutdown_is_killed_with_its_process_group() {
        use std::os::unix::fs::PermissionsExt;
        let data = std::env::temp_dir().join(format!("vix-engine-group-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        let script = data.join("stubborn-engine");
        let child_file = data.join("child.pid");
        std::fs::write(
            &script,
            format!(
                r#"#!/bin/sh
sleep 300 &
echo $! > '{}'
read line
id=$(echo "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocol":1,"capabilities":[]}}}}\n' "$id"
trap '' TERM HUP
while read line; do :; done
sleep 300
"#,
                child_file.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let config = EngineConfig {
            executable: script,
            guard: "/nonexistent".into(),
            data: data.join("engine"),
            claude: None,
            agent_environment: Vec::new(),
            gh: None,
            git_environment: Vec::new(),
        };
        let engine = Engine::start(config, Arc::new(|_, _| {}), Arc::new(|_| {}), None, None);
        for _ in 0..200 {
            if engine.status().await.state == "ready" && child_file.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert_eq!(engine.status().await.state, "ready");
        let child: libc::pid_t = std::fs::read_to_string(&child_file).unwrap().trim().parse().unwrap();
        let alive = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } == 0;
        assert!(alive(child));
        let started = Instant::now();
        engine.shutdown().await;
        assert!(started.elapsed() < Duration::from_millis(4_500), "the quit budget holds");
        for _ in 0..100 {
            if !alive(child) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(!alive(child), "the engine's child didn't outlive it");
        let _ = std::fs::remove_dir_all(data);
    }

    #[cfg(unix)]
    use super::fake::{self, FakeEngine};

    #[cfg(unix)]
    fn recorder() -> (StatusSink, Arc<std::sync::Mutex<Vec<EngineStatus>>>) {
        let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = statuses.clone();
        (Arc::new(move |status| log.lock().unwrap().push(status)), statuses)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hello_names_the_reaper_in_the_status_and_an_engine_without_one_is_none() {
        for (word, reaper, restart) in [
            ("running", "running", None),
            ("none", "none", None),
            ("unavailable", "unavailable", Some("waiting")),
            ("lost", "lost", Some("waiting")),
        ] {
            let fake = FakeEngine::new(&[word], "[]");
            let (sink, _) = recorder();
            let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
            // An agent works here, so a reaper that isn't running waits instead of restarting.
            engine.lanes_changed(1);
            let status = fake::wait_for(&engine, |s| s.state == "ready" && s.restart.as_deref() == restart).await;
            assert_eq!((status.reaper.as_str(), status.restart.as_deref()), (reaper, restart), "{word}");
            let refused = engine.check_new_agents();
            assert_eq!(refused.is_err(), restart.is_some(), "{word}");
            if let Err(failure) = refused {
                assert_eq!(failure.reason, "childReaperUnavailable");
            }
            engine.shutdown().await;
            assert_eq!(fake.starts(), 1, "{word}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_lost_reaper_waits_for_the_last_agent_then_restarts_once_by_itself() {
        let fake = FakeEngine::new(&["running-then-lost", "running"], "[]");
        let (sink, statuses) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        engine.lanes_changed(2);
        let status = fake::wait_for(&engine, |s| s.reaper == "lost").await;
        assert_eq!(status.restart.as_deref(), Some("waiting"));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(fake.starts(), 1, "it waits while agents work");
        engine.lanes_changed(1);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fake.starts(), 1);
        // A publish in flight holds it too, after the last agent stopped.
        let publishing = engine.busy(Busy::Publishing);
        engine.lanes_changed(0);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fake.starts(), 1);
        drop(publishing);
        let status = fake::wait_for(&engine, |s| s.state == "ready" && s.reaper == "running").await;
        assert_eq!(status.restart, None);
        assert_eq!(fake.starts(), 2);
        assert!(fake.log().contains(&"1 shutdown -".to_string()), "the old engine was asked to stop");
        let states: Vec<String> = statuses.lock().unwrap().iter().map(|s| s.state.clone()).collect();
        assert!(states.iter().any(|s| s == "restarting"), "{states:?}");
        engine.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn automatic_restarts_stop_after_two_in_ten_minutes() {
        let fake = FakeEngine::new(&["unavailable"], "[]");
        let (sink, _) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        let status = fake::wait_for(&engine, |s| s.restart.as_deref() == Some("needed")).await;
        assert_eq!(status.reaper, "unavailable");
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(fake.starts(), 3, "the first start and two automatic restarts");
        // The person may still restart it.
        engine.restart().await.unwrap();
        fake::wait_until(|| fake.starts() == 4).await;
        fake::wait_for(&engine, |s| s.state == "ready" && s.restart.as_deref() == Some("needed")).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(fake.starts(), 4, "the person's restart doesn't renew the automatic ones");
        engine.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_persons_restart_stops_agents_but_never_a_publish_or_a_move() {
        let fake = FakeEngine::new(&["running"], "[]");
        let (sink, _) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        fake::wait_for(&engine, |s| s.state == "ready").await;
        engine.lanes_changed(3);
        for (busy, reason) in [(Busy::Publishing, "publishInProgress"), (Busy::Moving, "moveInProgress")] {
            let guard = engine.busy(busy);
            assert_eq!(engine.restart().await.unwrap_err().reason, reason);
            drop(guard);
        }
        assert_eq!(fake.starts(), 1);
        engine.restart().await.unwrap();
        fake::wait_until(|| fake.starts() == 2).await;
        fake::wait_for(&engine, |s| s.state == "ready").await;
        engine.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_double_press_restarts_the_engine_once() {
        let fake = FakeEngine::new(&["running"], "[]");
        let (sink, _) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        fake::wait_for(&engine, |s| s.state == "ready").await;
        engine.lanes_changed(1);
        let (first, second) = tokio::join!(engine.restart(), engine.restart());
        assert!(first.is_ok() && second.is_ok(), "{first:?} {second:?}");
        // The new one first: until it's there, "ready" may still be the old one's.
        fake::wait_until(|| fake.starts() == 2).await;
        fake::wait_for(&engine, |s| s.state == "ready").await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(fake.starts(), 2, "one new engine, not two");
        // A later press restarts again.
        engine.restart().await.unwrap();
        fake::wait_until(|| fake.starts() == 3).await;
        fake::wait_for(&engine, |s| s.state == "ready").await;
        engine.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_engine_that_stopped_for_good_starts_again_when_the_person_restarts_it() {
        let fake = FakeEngine::new(&["mismatch", "running"], "[]");
        let (sink, statuses) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        let stopped = fake::wait_for(&engine, |s| s.state == "stopped").await;
        assert!(stopped.message.as_deref().is_some_and(|m| m.contains("doesn't match")));
        engine.restart().await.unwrap();
        fake::wait_for(&engine, |s| s.state == "ready").await;
        assert_eq!(fake.starts(), 2);
        let states: Vec<String> = statuses.lock().unwrap().iter().map(|s| s.state.clone()).collect();
        assert!(states.ends_with(&["starting".into(), "ready".into()]), "{states:?}");
        engine.shutdown().await;
        // Once quitting, a press starts nothing.
        assert_eq!(engine.restart().await.unwrap_err().reason, "engineNotReady");
        assert_eq!(fake.starts(), 2);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_engine_that_was_missing_starts_once_it_is_there() {
        let fake = FakeEngine::new(&["running"], "[]");
        let mut config = fake.config();
        let real = config.executable.clone();
        config.executable = fake.dir.join("not-yet");
        let engine = Engine::start(config, Arc::new(|_, _| {}), Arc::new(|_| {}), None, None);
        fake::wait_for(&engine, |s| s.state == "missing").await;
        // Still missing: the press says so again, and nothing runs.
        engine.restart().await.unwrap();
        fake::wait_for(&engine, |s| s.state == "missing").await;
        std::fs::copy(&real, fake.dir.join("not-yet")).unwrap();
        std::fs::set_permissions(fake.dir.join("not-yet"), std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        engine.restart().await.unwrap();
        fake::wait_for(&engine, |s| s.state == "ready").await;
        assert_eq!(fake.starts(), 1);
        engine.shutdown().await;
    }

    #[test]
    fn a_status_carries_the_reaper_only_while_ready() {
        let status = EngineStatus::new("restarting", Some("x"));
        assert_eq!(status.reaper, "none");
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            json!({"state":"restarting","message":"x","reaper":"none","restart":null,"features":null})
        );
    }

    /// What the engine can't do reaches the window with its status (features.rs decides the words), and stays known
    /// while it restarts. This build's own platform decides why a missing capability is missing.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_status_says_what_this_engine_cant_do_from_its_hello() {
        let fake = FakeEngine::new(&["running"], r#"["threadsV1","hostV1","publishV1","sideChatV1","pauseV1"]"#);
        let (sink, statuses) = recorder();
        let engine = Engine::start(fake.config(), Arc::new(|_, _| {}), sink, None, None);
        let status = fake::wait_for(&engine, |s| s.state == "ready").await;
        let missing = if cfg!(windows) { "platform" } else { "engine" };
        assert_eq!(
            serde_json::to_value(status.features).unwrap(),
            json!({
                "hosting":"available","publish":"available","move":missing,
                // Lane controls are never withheld by platform: missing is an older engine everywhere.
                "sideChat":"available","fork":"engine","pause":"available","usage":"engine","bots":"engine","connectors":"engine",
                "attachments":"engine","attachmentSecrets":"engine","publishFollowUp":missing,"baseRef":"engine","publishBaseRef":missing,"updateBranch":missing,"syncBase":missing,"laneConflicts":missing,"macReview":missing,"projectRuns":"engine","startProgress":"engine","restorePatch":"engine",
                "agentLimits":"engine","agentModels":"engine","rawOutput":"engine","aiReview":"engine","coordinate":"engine","teamContext":"engine","browser":"engine","proof":"engine","botMemory":"engine","botChat":"engine","botAgents":"engine","claudeProviders":"engine","claudeGateways":"engine","revertFile":"engine","contextUsage":"engine","folderTry":"engine","finishedApp":"engine","finishedChecks":"engine","settles":"engine","plans2":"engine","stopTask":"engine","retryFailed":"engine","lineAuthors":"engine","laneFolders":"engine","teardown":"engine","laneMessages":"engine","summarise":"engine","backgroundStop":"engine","gitlabPublish":missing,"pushOnlyPublish":missing,"ownTerminal":"engine","planAcross":"engine","planHere":"engine","planFollowUps":"engine","sessionSearch":"engine","collab1":"engine","messageRoutes":"engine"
            })
        );
        engine.restart().await.unwrap();
        fake::wait_until(|| fake.starts() == 2).await;
        fake::wait_for(&engine, |s| s.state == "ready").await;
        engine.shutdown().await;
        let statuses = statuses.lock().unwrap();
        let first = statuses.iter().position(|s| s.features.is_some()).unwrap();
        assert!(statuses[..first].iter().all(|s| s.state != "ready"));
        assert!(statuses[first..].iter().all(|s| s.features == status.features), "{statuses:?}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_coordinators_lanes_reach_rusts_record_in_order_and_their_copies_reach_the_sink() {
        let fake = FakeEngine::new(&["running"], r#"["threadsV1","restoreV1","coordinateV1"]"#);
        let heard = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let log = heard.clone();
        let engine = Engine::start(
            fake.config(),
            Arc::new(move |method, params| {
                log.lock()
                    .unwrap()
                    .push(format!("{method} {}", params["kind"].as_str().unwrap_or_default()))
            }),
            Arc::new(|_| {}),
            None,
            None,
        );
        let copies = Arc::new(std::sync::Mutex::new(Vec::<(Uuid, Uuid, String)>::new()));
        let sink = copies.clone();
        engine.on_lane_copy(Arc::new(move |lane, project, copy| {
            sink.lock().unwrap().push((lane, project, copy.to_owned()))
        }));
        fake::wait_for(&engine, |s| s.state == "ready").await;
        let session = engine.session().await.unwrap();
        let (project, coordinator) = (Uuid::new_v4(), Uuid::new_v4());
        let record = crate::coordinator::Coordinated {
            project,
            name: "Shop".into(),
            mode: "auto".into(),
            agents: vec!["claudeCode".into()],
            lanes: Default::default(),
        };
        let params = json!({ "coordinator": coordinator, "project": { "id": project, "name": "Shop", "root": "/r" }, "mode": "auto" });
        let registry = crate::projects::Projects::load(std::env::temp_dir().join(format!("vix-no-projects-{}.json", Uuid::new_v4())));
        session.coordinate(&registry, coordinator, record, params, None).await.unwrap();
        fake::wait_until(|| copies.lock().unwrap().len() == 1).await;
        let lane: Uuid = "6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d".parse().unwrap();
        assert_eq!(copies.lock().unwrap()[0], (lane, project, "/data/thread-6f1c".to_owned()));
        assert_eq!(session.project_of(lane).await, Some(project));
        assert_eq!(session.agent_of(lane).await.as_deref(), Some("claudeCode"));
        assert_eq!(session.bypass_lane(lane).await.unwrap(), None);
        assert_eq!(
            heard.lock().unwrap().as_slice(),
            ["coordinator.activity lane", "coordinator.activity laneStarted"],
            "the window hears each one, in order"
        );
        engine.shutdown().await;
    }

    /// Windows: dropping the guard ends the engine's job, the engine and what it started (here `cmd.exe` and its own
    /// child, `ping`), within a few seconds; a process outside the job lives on. Every process is found by its id
    /// or handle, never by name.
    #[cfg(windows)]
    #[tokio::test]
    async fn dropping_the_sidecar_ends_the_engine_and_everything_it_started() {
        use crate::job::testing::Watched;

        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let ping = format!(r"{system}\System32\PING.EXE");
        let mut bystander = std::process::Command::new(&ping)
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        // cmd.exe stays alive while its own child, ping, runs.
        let child = Command::new(format!(r"{system}\System32\cmd.exe"))
            .args(["/d", "/c", &ping, "-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let engine_id = child.id().unwrap();
        let sidecar = Sidecar::adopt(child).unwrap();
        let mut ids = Vec::new();
        for _ in 0..100 {
            ids = sidecar.job.process_ids();
            if ids.len() >= 2 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(ids.len() >= 2, "the grandchild joined the job: {ids:?}");
        assert!(ids.contains(&engine_id));
        assert!(!ids.contains(&bystander.id()));
        let watched: Vec<Watched> = ids.iter().filter_map(|&id| Watched::open(id)).collect();
        assert_eq!(watched.len(), ids.len());
        drop(sidecar);
        for process in &watched {
            assert!(process.ended_within(Duration::from_secs(5)), "everything in the job ended");
        }
        assert!(bystander.try_wait().unwrap().is_none(), "a process outside the job lives on");
        bystander.kill().unwrap();
        bystander.wait().unwrap();
    }

    /// The real engine, when a local build is named (`VIXCODE_ENGINE_DIR`): it starts, says hello and stops cleanly.
    #[tokio::test]
    async fn the_real_engine_starts_and_stops_when_one_is_built() {
        let Some(directory) = std::env::var_os("VIXCODE_ENGINE_DIR") else {
            return;
        };
        let data = std::env::temp_dir().join(format!("vix-engine-test-{}", uuid::Uuid::new_v4()));
        let config = EngineConfig {
            executable: PathBuf::from(&directory).join("vixentio-sidecar"),
            guard: PathBuf::from(&directory).join("vixentio-agent-guard"),
            data: data.clone(),
            claude: None,
            agent_environment: Vec::new(),
            gh: None,
            git_environment: Vec::new(),
        };
        let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = statuses.clone();
        let engine = Engine::start(
            config,
            Arc::new(|_, _| {}),
            Arc::new(move |status| log.lock().unwrap().push(status.state)),
            None,
            None,
        );
        for _ in 0..200 {
            if engine.status().await.state == "ready" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(engine.status().await.state, "ready");
        let answer = engine
            .request(
                "thread.diff",
                json!({ "thread": uuid::Uuid::new_v4() }),
                Some(Duration::from_secs(5)),
            )
            .await;
        assert_eq!(answer.unwrap_err().reason, "threadNotFound");
        engine.shutdown().await;
        for _ in 0..100 {
            if engine.status().await.state == "stopped" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(engine.status().await.state, "stopped");
        let _ = std::fs::remove_dir_all(data);
    }
}

/// A shell-script engine for tests: it answers `hello` with the reaper word for each start (one per line of
/// `reapers`; the last one repeats), `shutdown` by exiting, and everything else with `{"ok":true}`, and logs
/// `<start> <method> <on|off|->` (a `host.configure`'s `enabled`) for every request.
#[cfg(all(test, unix))]
pub(crate) mod fake {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    pub(crate) struct FakeEngine {
        pub(crate) dir: PathBuf,
    }

    impl FakeEngine {
        /// `reapers`, one per start: `running`, `unavailable`, `lost`, `none` (no field), `running-then-lost` (`hello`
        /// says running, then `engine.reaper` says lost) or `mismatch` (`hello` is refused as another protocol).
        /// `capabilities` is a JSON array.
        pub(crate) fn new(reapers: &[&str], capabilities: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("vix-fake-engine-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("reapers"), reapers.join("\n") + "\n").unwrap();
            let script = dir.join("engine");
            std::fs::write(
                &script,
                format!(
                    r#"#!/bin/sh
d='{dir}'
n=$(( $(cat "$d/starts" 2>/dev/null || echo 0) + 1 ))
echo $n > "$d/starts"
word=$(sed -n "${{n}}p" "$d/reapers")
[ -n "$word" ] || word=$(tail -n 1 "$d/reapers")
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9][0-9]*\).*/\1/p')
  method=$(printf '%s' "$line" | sed -n 's/.*"method":"\([^"]*\)".*/\1/p')
  case "$line" in *'"enabled":true'*) on=on ;; *'"enabled":false'*) on=off ;; *) on=- ;; esac
  echo "$n $method $on" >> "$d/log"
  case "$method" in
    hello)
      if [ "$word" = mismatch ]; then
        printf '{{"jsonrpc":"2.0","id":%s,"error":{{"code":-32000,"message":"No.","data":{{"reason":"protocolMismatch"}}}}}}\n' "$id"
        continue
      fi
      case "$word" in
        none) reaper='' ;;
        running-then-lost) reaper=',"reaper":"running"' ;;
        *) reaper=",\"reaper\":\"$word\"" ;;
      esac
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"protocol":1,"capabilities":{capabilities}%s}}}}\n' "$id" "$reaper"
      if [ "$word" = running-then-lost ]; then
        printf '{{"jsonrpc":"2.0","method":"engine.reaper","params":{{"state":"lost"}}}}\n'
      fi
      ;;
    shutdown)
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{}}}}\n' "$id"
      exit 0
      ;;
    coordinator.start)
      c=$(printf '%s' "$line" | sed -n 's/.*"coordinator":"\([^"]*\)".*/\1/p')
      p=$(printf '%s' "$line" | sed -n 's/.*"project":{{"id":"\([^"]*\)".*/\1/p')
      printf '{{"jsonrpc":"2.0","method":"coordinator.activity","params":{{"coordinator":"%s","kind":"lane","lane":"6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d","agent":"claudeCode","mode":"auto","project":{{"id":"%s"}}}}}}\n' "$c" "$p"
      printf '{{"jsonrpc":"2.0","method":"coordinator.activity","params":{{"coordinator":"%s","kind":"laneStarted","lane":"6f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d","copy":"/data/thread-6f1c"}}}}\n' "$c"
      printf '{{"jsonrpc":"2.0","id":%s,"result":{{"coordinator":"%s"}}}}\n' "$id" "$c"
      ;;
    *) printf '{{"jsonrpc":"2.0","id":%s,"result":{{"ok":true}}}}\n' "$id" ;;
  esac
done
"#,
                    dir = dir.display()
                ),
            )
            .unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
            FakeEngine { dir }
        }

        pub(crate) fn config(&self) -> EngineConfig {
            EngineConfig {
                executable: self.dir.join("engine"),
                guard: "/nonexistent".into(),
                data: self.dir.join("data"),
                claude: None,
                agent_environment: Vec::new(),
                gh: None,
                git_environment: Vec::new(),
            }
        }

        pub(crate) fn starts(&self) -> usize {
            std::fs::read_to_string(self.dir.join("starts"))
                .ok()
                .and_then(|text| text.trim().parse().ok())
                .unwrap_or(0)
        }

        pub(crate) fn log(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("log"))
                .unwrap_or_default()
                .lines()
                .map(str::to_string)
                .collect()
        }
    }

    impl Drop for FakeEngine {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Returns once `check` holds (within ten seconds), or fails the test.
    pub(crate) async fn wait_until(check: impl Fn() -> bool) {
        for _ in 0..400 {
            if check() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("it never happened");
    }

    /// The engine's status once `check` holds (within ten seconds), or a failed test.
    pub(crate) async fn wait_for(engine: &Engine, check: impl Fn(&EngineStatus) -> bool) -> EngineStatus {
        for _ in 0..400 {
            let status = engine.status().await;
            if check(&status) {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("the engine never got there: {:?}", engine.status().await);
    }
}
