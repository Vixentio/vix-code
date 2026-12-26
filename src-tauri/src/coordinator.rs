//! The coordinator (engine protocol 1.15, `coordinateV1`; gap rows 4.2 and 4.3; design § 20.5): a Claude Code run on
//! this computer whose only tools are five the engine registers and answers (start, message, read and stop a lane, and
//! wait). Its workers are ordinary lanes, each with its own copy, task, guard and mode.
//!
//! Rust checks every word of `coordinator.start` before the engine sees it: the project and its root come from Rust's
//! own registry, never from the webview; the request, the mode, the model, the agents it may start lanes on and its
//! limits are bounded here. Every lane a coordinator starts runs in its mode, so a coordinator in Bypass Permissions
//! asks the same native question a lane started in Bypass Permissions asks, for each agent it may use, before the
//! engine hears anything.
//!
//! The engine starts a coordinator's lanes itself, so Rust learns about them from `coordinator.activity`, in the order
//! the engine sent it (engine.rs hands each one here as the window hears it): `lane` makes the lane known as a lane
//! Rust started is (its project for review and Publish, its mode for the Bypass Permissions question, its agent for Run
//! without asking), from Rust's own record of its coordinator; `laneStarted` names its copy for Take the wheel, Open,
//! the diff against the base branch and freeing it. A lane whose words don't match the coordinator's record is left to
//! the engine's own list (`thread.list`), as a lane put back after a restart is.

use std::collections::HashSet;
use std::ops::RangeInclusive;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{bounded, mode_word, model_word, team_block, AppState};
use crate::confirm::{self, Confirmations};
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::{self, Availability, Feature};
use crate::projects::{Project, Projects};

/// The agents a coordinator may start lanes on, as the engine names them.
pub(crate) const AGENTS: [&str; 4] = ["claudeCode", "codex", "gemini", "opencode"];
/// The engine's bounds for the person's request.
const INSTRUCTION_CHARS: usize = 20_000;
/// Each limit's range and default (protocol 1.15): lanes it may start, messages it may send its lanes, wall minutes.
const LIMITS: [(&str, RangeInclusive<u64>, u64); 3] = [("lanes", 1..=8, 4), ("messages", 0..=50, 20), ("minutes", 5..=240, 60)];
/// The engine answers once Claude Code has started (a cold start can take a while).
const START_DEADLINE: Option<Duration> = Some(Duration::from_secs(120));
/// The engine answers once the run has ended, and with `lanes: "stop"` once each of its lanes was told to stop.
const STOP_DEADLINE: Option<Duration> = Some(Duration::from_secs(60));

/// What Rust knows about a coordinator it started: where its lanes run, in which mode, on which agents, and which lanes
/// it has started so far.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Coordinated {
    pub project: Uuid,
    pub name: String,
    pub mode: String,
    pub agents: Vec<String>,
    pub lanes: HashSet<Uuid>,
}

/// A lane a coordinator started, now with a copy on disk (`laneStarted`): for the terminal layer's record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LaneCopy {
    pub lane: Uuid,
    pub project: Uuid,
    pub copy: String,
}

/// The agents a coordinator may use: absent is Claude Code alone; else one to four distinct words of `AGENTS`.
pub(crate) fn agent_words(agents: Option<&[String]>) -> Result<Vec<String>, Failure> {
    let Some(agents) = agents else {
        return Ok(vec!["claudeCode".to_owned()]);
    };
    let distinct: HashSet<&str> = agents.iter().map(String::as_str).collect();
    if !(1..=4).contains(&agents.len()) || distinct.len() != agents.len() || !agents.iter().all(|a| AGENTS.contains(&a.as_str())) {
        return Err(Failure::invalid("Choose one to four agents the coordinator may use."));
    }
    Ok(agents.to_vec())
}

/// The limits as the engine takes them, every one said: absent ones are the defaults, present ones whole numbers within
/// their range. Anything else (another key, a fraction, a word) is refused.
pub(crate) fn limit_words(limits: Option<&Value>) -> Result<Value, Failure> {
    let refused = || Failure::invalid("Choose up to 8 agents, up to 50 messages and 5 to 240 minutes.");
    let given = match limits {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(given)) => given.clone(),
        Some(_) => return Err(refused()),
    };
    if given.keys().any(|key| !LIMITS.iter().any(|(name, _, _)| name == key)) {
        return Err(refused());
    }
    let mut words = Map::new();
    for (name, range, default) in LIMITS {
        let value = match given.get(name) {
            None | Some(Value::Null) => default,
            Some(value) => value.as_u64().filter(|n| range.contains(n)).ok_or_else(refused)?,
        };
        words.insert(name.to_owned(), json!(value));
    }
    Ok(Value::Object(words))
}

/// `coordinator.start`'s params: the project from the registry, the rest checked. The model is the coordinator's own
/// (Claude Code's); absent or Auto lets the engine choose.
pub(crate) fn start_params(
    project: &Project,
    coordinator: Uuid,
    instruction: &str,
    mode: &str,
    model: Option<&str>,
    agents: &[String],
    limits: &Value,
) -> Result<Value, Failure> {
    let instruction = bounded(instruction, INSTRUCTION_CHARS, "The request")?;
    let mode = mode_word(mode)?;
    let mut params = json!({
        "coordinator": coordinator,
        "project": { "id": project.id, "name": project.name, "root": project.root },
        "instruction": instruction,
        "mode": mode,
        "agents": agents,
        "limits": limits,
    });
    if let Some(model) = model.map(str::trim).filter(|m| !m.is_empty() && *m != "auto") {
        params["model"] = json!(model_word(model)?);
    }
    Ok(params)
}

/// `coordinator.stop`'s params: keep its lanes (the default) or stop them too.
pub(crate) fn stop_params(coordinator: Uuid, lanes: Option<&str>) -> Result<Value, Failure> {
    let lanes = match lanes {
        None => "keep",
        Some(word @ ("keep" | "stop")) => word,
        Some(_) => return Err(Failure::invalid("Choose whether its agents keep working.")),
    };
    Ok(json!({ "coordinator": coordinator, "lanes": lanes }))
}

fn id_at(params: &Value, pointer: &str) -> Option<Uuid> {
    params
        .pointer(pointer)
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
}

impl Session {
    /// Starts a coordinator. Rust's record of it goes in before the engine hears the request, so a lane it starts at
    /// once is already known; a refusal takes the record back (a timeout doesn't: the run may have started).
    ///
    /// With an engine that gives a coordinator's lanes the project's environment (`coordinatorEnvironmentsV1`), a port
    /// block is reserved for each lane it may start, and the project file goes with them when the person trusted it:
    /// `digest` must be the file Rust approved, as `thread.start`'s is (start_lane in environments.rs).
    pub(crate) async fn coordinate(
        &self,
        registry: &Projects,
        coordinator: Uuid,
        record: Coordinated,
        mut params: Value,
        digest: Option<String>,
    ) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::Coordinate, self.features.coordinate) {
            return Err(refusal);
        }
        let environments = self.environments_v1 && self.coordinator_environments_v1;
        if let Some(digest) = &digest {
            if registry.approved_file(record.project).as_deref() != Some(digest.as_str()) {
                return Err(Failure::new(
                    "projectFileChanged",
                    "Review the current project file before running it.",
                ));
            }
        }
        {
            let mut known = self.coordinators.lock().await;
            if known.contains_key(&coordinator) {
                return Err(Failure::new("coordinatorExists", "That coordinator is already running."));
            }
            known.insert(coordinator, record.clone());
        }
        if environments {
            let lanes = params["limits"]["lanes"].as_u64().unwrap_or(1) as usize;
            // No block free: its lanes run without an environment, as they would on an older engine.
            if let Ok(ports) = self.environments.reserve_pool(coordinator, record.project, lanes) {
                params["portBases"] = json!(ports);
                if let Some(digest) = digest {
                    params["trustedSha256"] = json!(digest);
                }
            }
        }
        let answer = self.request("coordinator.start", params, START_DEADLINE).await;
        if answer.as_ref().is_err_and(|failure| failure.reason != "engineTimeout") {
            self.coordinators.lock().await.remove(&coordinator);
            self.environments.release_pool(coordinator);
        }
        answer
    }

    pub(crate) async fn coordinator_stop(&self, params: Value) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::Coordinate, self.features.coordinate) {
            return Err(refusal);
        }
        self.request("coordinator.stop", params, STOP_DEADLINE).await
    }

    /// One `coordinator.activity`, in the engine's order. A lane being started is known from now on as a started lane
    /// is, from the coordinator's own record; a lane started answers its copy for the terminal layer. Activity of a
    /// coordinator this session didn't start, and a lane whose project or mode isn't its coordinator's, change nothing.
    pub(crate) async fn coordinator_activity(&self, params: &Value) -> Option<LaneCopy> {
        let coordinator = id_at(params, "/coordinator")?;
        match params["kind"].as_str()? {
            "lane" => {
                let lane = id_at(params, "/lane")?;
                let record = {
                    let mut known = self.coordinators.lock().await;
                    let record = known.get_mut(&coordinator)?;
                    if id_at(params, "/project/id") != Some(record.project) || params["mode"].as_str() != Some(record.mode.as_str()) {
                        return None;
                    }
                    record.lanes.insert(lane);
                    record.clone()
                };
                // An agent outside its list isn't taken at its word: Run without asking treats the lane as one with its
                // own setting, so it asks.
                let agent = params["agent"]
                    .as_str()
                    .filter(|agent| record.agents.iter().any(|allowed| allowed == agent))
                    .map(str::to_owned);
                let bypass = (record.mode == "bypassPermissions").then(|| (record.project, record.name.clone()));
                self.remember_coordinated(lane, record.project, bypass, agent).await;
                None
            }
            "laneStarted" => {
                let lane = id_at(params, "/lane")?;
                let copy = params["copy"].as_str().filter(|copy| !copy.is_empty())?;
                let known = self.coordinators.lock().await;
                let record = known.get(&coordinator).filter(|record| record.lanes.contains(&lane))?;
                Some(LaneCopy {
                    lane,
                    project: record.project,
                    copy: copy.to_owned(),
                })
            }
            // It starts no more lanes; the ones it started stay known.
            "end" => {
                self.coordinators.lock().await.remove(&coordinator);
                None
            }
            _ => None,
        }
    }
}

/// Everything `coordinator_start` does once the engine may take new agents: the words checked, the project from the
/// registry, an older engine told apart, Bypass Permissions confirmed for each agent the coordinator may use (as a lane
/// started in that mode on that agent asks), then the engine.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn start(
    session: &Session,
    projects: &Projects,
    confirmations: &Confirmations,
    coordinator: Uuid,
    project: Uuid,
    instruction: &str,
    mode: &str,
    model: Option<&str>,
    agents: Option<&[String]>,
    limits: Option<&Value>,
    digest: Option<String>,
    team: Option<Value>,
) -> Result<Value, Failure> {
    let agents = agent_words(agents)?;
    let limits = limit_words(limits)?;
    let project = projects
        .get(project)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let mut params = start_params(&project, coordinator, instruction, mode, model, &agents, &limits)?;
    if let Some(refusal) = features::refusal(Feature::Coordinate, session.features.coordinate) {
        return Err(refusal);
    }
    crate::lane_folders::add(&mut params, projects, &session.features, project.id)?;
    let shared = team.is_some();
    if let Some(team) = team {
        // An older engine would leave the team out without a word, and the request would stay local.
        if session.features.team_context != Availability::Available {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to share a coordinated request with your team.",
            ));
        }
        params["team"] = team;
    }
    if mode == "bypassPermissions" {
        // A team's request keeps its own rules: Run without asking never answers for it.
        if shared {
            confirmations
                .bypass_asked(projects, project.id, &project.name)
                .await
                .map_err(confirm::bypass_declined)?;
        } else {
            for agent in &agents {
                confirmations
                    .bypass(projects, project.id, &project.name, agent)
                    .await
                    .map_err(confirm::bypass_declined)?;
            }
        }
    }
    let record = Coordinated {
        project: project.id,
        name: project.name.clone(),
        mode: mode.to_owned(),
        agents,
        lanes: HashSet::new(),
    };
    session.coordinate(projects, coordinator, record, params, digest).await
}

/// Starts a coordinator (`coordinateV1`); its words and lanes follow as `coordinator.activity`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn coordinator_start(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    coordinator: Uuid,
    project: Uuid,
    instruction: String,
    mode: String,
    model: Option<String>,
    agents: Option<Vec<String>>,
    limits: Option<Value>,
    trusted_sha256: Option<String>,
    team: Option<crate::team::TeamStart>,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    // While the engine's child reaper isn't running it starts nothing; say so before anything is asked.
    state.engine.check_new_agents()?;
    let _starting = state.engine.busy(crate::engine::Busy::Starting);
    let team = match team {
        Some(team) => {
            let folder = state
                .projects
                .get(project)
                .await
                .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
            Some(team_block(&state, &folder, &team, false).await?)
        }
        None => None,
    };
    start(
        &session,
        &state.projects,
        &confirmations,
        coordinator,
        project,
        &instruction,
        &mode,
        model.as_deref(),
        agents.as_deref(),
        limits.as_ref(),
        trusted_sha256,
        team,
    )
    .await
}

/// Stops a coordinator; with `lanes: "stop"` its running lanes stop too (their copies and changes stay).
#[tauri::command]
pub async fn coordinator_stop(state: State<'_, AppState>, coordinator: Uuid, lanes: Option<String>) -> Result<Value, Failure> {
    let params = stop_params(coordinator, lanes.as_deref())?;
    state.engine.session().await?.coordinator_stop(params).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// A fake engine that answers each request with `answer(method, params)` and records what it was sent.
    fn engine(capabilities: Value, answer: fn(&str, &Value) -> Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        let (client, server) = duplex(65536);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        let requests = Arc::new(Mutex::new(vec![]));
        let log = requests.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                log.lock().unwrap().push(request.clone());
                let method = request["method"].as_str().unwrap_or_default().to_owned();
                let response = result_line(&request["id"], answer(&method, &request["params"])).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let hello = json!({ "capabilities": capabilities });
        (Session::new(connection, &hello, Default::default()), requests)
    }

    fn started(method: &str, params: &Value) -> Value {
        match method {
            "coordinator.start" => json!({
                "coordinator": params["coordinator"], "model": "claude-opus-5-5", "limits": params["limits"], "agents": params["agents"]
            }),
            "thread.list" => json!({ "lanes": [] }),
            _ => json!({ "ok": true }),
        }
    }

    fn methods(requests: &Arc<Mutex<Vec<Value>>>) -> Vec<String> {
        requests
            .lock()
            .unwrap()
            .iter()
            .map(|r| r["method"].as_str().unwrap_or_default().to_owned())
            .collect()
    }

    const WITH: [&str; 3] = ["threadsV1", "restoreV1", "coordinateV1"];

    fn shop() -> Project {
        Project {
            id: Uuid::new_v4(),
            name: "Shop".into(),
            root: PathBuf::from("/Users/me/shop"),
        }
    }

    #[test]
    fn agents_are_one_to_four_distinct_known_words_and_claude_code_when_absent() {
        assert_eq!(agent_words(None).unwrap(), ["claudeCode"]);
        let words = |list: &[&str]| list.iter().map(|w| w.to_string()).collect::<Vec<_>>();
        assert_eq!(
            agent_words(Some(&words(&["codex", "claudeCode"]))).unwrap(),
            ["codex", "claudeCode"]
        );
        assert_eq!(agent_words(Some(&words(&AGENTS))).unwrap(), AGENTS);
        for refused in [
            words(&[]),
            words(&["claudeCode", "claudeCode"]),
            words(&["cursor"]),
            words(&["ClaudeCode"]),
            words(&["claudeCode", "codex", "gemini", "opencode", "codex"]),
        ] {
            assert_eq!(agent_words(Some(&refused)).unwrap_err().reason, "invalidInput", "{refused:?}");
        }
    }

    #[test]
    fn limits_are_said_in_full_within_their_ranges() {
        assert_eq!(limit_words(None).unwrap(), json!({ "lanes": 4, "messages": 20, "minutes": 60 }));
        assert_eq!(
            limit_words(Some(&json!({}))).unwrap(),
            json!({ "lanes": 4, "messages": 20, "minutes": 60 })
        );
        assert_eq!(
            limit_words(Some(&json!({ "lanes": 1, "messages": 0, "minutes": 240 }))).unwrap(),
            json!({ "lanes": 1, "messages": 0, "minutes": 240 })
        );
        assert_eq!(
            limit_words(Some(&json!({ "lanes": 8, "minutes": 5 }))).unwrap(),
            json!({ "lanes": 8, "messages": 20, "minutes": 5 })
        );
        for refused in [
            json!({ "lanes": 0 }),
            json!({ "lanes": 9 }),
            json!({ "messages": 51 }),
            json!({ "minutes": 4 }),
            json!({ "minutes": 241 }),
            json!({ "lanes": 2.5 }),
            json!({ "lanes": -1 }),
            json!({ "lanes": "4" }),
            json!({ "hours": 1 }),
            json!([4, 20, 60]),
        ] {
            assert_eq!(limit_words(Some(&refused)).unwrap_err().reason, "invalidInput", "{refused}");
        }
    }

    #[test]
    fn start_params_carry_the_registrys_project_and_checked_words() {
        let project = shop();
        let coordinator = Uuid::new_v4();
        let limits = limit_words(None).unwrap();
        let agents = vec!["claudeCode".to_owned(), "codex".to_owned()];
        let params = start_params(
            &project,
            coordinator,
            "  Split the checkout page.  ",
            "auto",
            Some("auto"),
            &agents,
            &limits,
        )
        .unwrap();
        assert_eq!(
            params,
            json!({
                "coordinator": coordinator,
                "project": { "id": project.id, "name": "Shop", "root": "/Users/me/shop" },
                "instruction": "Split the checkout page.", "mode": "auto",
                "agents": ["claudeCode", "codex"], "limits": { "lanes": 4, "messages": 20, "minutes": 60 },
            })
        );
        let modelled = start_params(
            &project,
            coordinator,
            "Go",
            "bypassPermissions",
            Some("claude-opus-5-5"),
            &agents,
            &limits,
        )
        .unwrap();
        assert_eq!(modelled["model"], "claude-opus-5-5");
        assert_eq!(modelled["mode"], "bypassPermissions");
        for (instruction, mode, model) in [("   ", "auto", None), ("Go", "yolo", None), ("Go", "auto", Some("opus; rm"))] {
            let refused = start_params(&project, coordinator, instruction, mode, model, &agents, &limits).unwrap_err();
            assert_eq!(refused.reason, "invalidInput", "{instruction} {mode} {model:?}");
        }
        let long = "x".repeat(INSTRUCTION_CHARS + 1);
        assert!(start_params(&project, coordinator, &long, "auto", None, &agents, &limits).is_err());
        let longest = "x".repeat(INSTRUCTION_CHARS);
        assert!(start_params(&project, coordinator, &longest, "auto", None, &agents, &limits).is_ok());
    }

    #[test]
    fn stop_keeps_the_lanes_unless_asked_to_stop_them() {
        let coordinator = Uuid::new_v4();
        assert_eq!(
            stop_params(coordinator, None).unwrap(),
            json!({ "coordinator": coordinator, "lanes": "keep" })
        );
        assert_eq!(stop_params(coordinator, Some("stop")).unwrap()["lanes"], "stop");
        assert_eq!(stop_params(coordinator, Some("all")).unwrap_err().reason, "invalidInput");
    }

    #[tokio::test]
    async fn an_older_engine_is_told_apart_and_sent_nothing() {
        let (session, requests) = engine(json!(["threadsV1", "restoreV1"]), started);
        let coordinator = Uuid::new_v4();
        let record = Coordinated {
            project: Uuid::new_v4(),
            name: "Shop".into(),
            mode: "auto".into(),
            agents: vec!["claudeCode".into()],
            lanes: HashSet::new(),
        };
        let refused = session
            .coordinate(&nowhere(), coordinator, record, json!({}), None)
            .await
            .unwrap_err();
        assert_eq!(refused, Failure::new("protocolMismatch", "Update the engine to coordinate agents."));
        let refused = session.coordinator_stop(stop_params(coordinator, None).unwrap()).await.unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert!(requests.lock().unwrap().is_empty());
    }

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("vix-coordinator-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct Answers {
        yes: bool,
        asked: Arc<Mutex<Vec<String>>>,
    }

    impl crate::confirm::Confirmer for Answers {
        fn ask(&self, question: crate::confirm::Question) -> crate::confirm::Answer {
            self.asked.lock().unwrap().push(question.title);
            let yes = self.yes;
            Box::pin(async move { yes })
        }
    }

    fn confirmer(yes: bool) -> (Confirmations, Arc<Mutex<Vec<String>>>) {
        let asked = Arc::new(Mutex::new(vec![]));
        (Confirmations::new(Box::new(Answers { yes, asked: asked.clone() })), asked)
    }

    async fn registered() -> (PathBuf, Projects, Uuid) {
        let base = folder();
        let registry = Projects::load(base.join("settings.json"));
        std::fs::create_dir_all(base.join("shop/.git")).unwrap();
        let project = registry.add(&base.join("shop")).await.unwrap().id;
        (base, registry, project)
    }

    #[tokio::test]
    async fn a_teams_request_goes_to_an_engine_that_takes_it_and_always_asks_for_bypass() {
        let (base, registry, project) = registered().await;
        let block = json!({ "share": Uuid::new_v4(), "lanes": 4 });
        let go = |session: Session, asker: Confirmations, mode: &'static str| {
            let (registry, block) = (&registry, block.clone());
            async move {
                start(
                    &session,
                    registry,
                    &asker,
                    Uuid::new_v4(),
                    project,
                    "Split it",
                    mode,
                    None,
                    None,
                    None,
                    None,
                    Some(block),
                )
                .await
            }
        };
        let (older, requests) = engine(json!(WITH), started);
        let refused = go(older, confirmer(true).0, "auto").await.unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert!(requests.lock().unwrap().is_empty(), "never sent without its team");

        let with = json!(["threadsV1", "restoreV1", "coordinateV1", "teamContextV1"]);
        let (session, requests) = engine(with.clone(), started);
        go(session, confirmer(false).0, "auto").await.unwrap();
        assert_eq!(requests.lock().unwrap()[0]["params"]["team"], block);

        // Run without asking doesn't answer for a team's request.
        registry.set_run_without_asking(true).unwrap();
        let (no, asked) = confirmer(false);
        let (session, requests) = engine(with, started);
        assert_eq!(go(session, no, "bypassPermissions").await.unwrap_err().reason, "declined");
        assert_eq!(asked.lock().unwrap().len(), 1);
        assert!(requests.lock().unwrap().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn start_checks_its_words_then_the_registry_then_the_engine() {
        let (base, registry, project) = registered().await;
        let (no, asked) = confirmer(false);
        let (session, requests) = engine(json!(WITH), started);
        let coordinator = Uuid::new_v4();
        let codex = ["codex".to_owned()];
        // Words first: nothing is asked or sent.
        let bad = json!({ "lanes": 12 });
        let refused = start(
            &session,
            &registry,
            &no,
            coordinator,
            project,
            "Go",
            "auto",
            None,
            None,
            Some(&bad),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(refused.reason, "invalidInput");
        let refused = start(
            &session,
            &registry,
            &no,
            coordinator,
            Uuid::new_v4(),
            "Go",
            "auto",
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(refused.reason, "projectMissing");
        assert!(requests.lock().unwrap().is_empty());

        // The root is the registry's, whatever the webview thinks it is.
        let answer = start(
            &session,
            &registry,
            &no,
            coordinator,
            project,
            "Split it",
            "auto",
            None,
            Some(&codex),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(answer["model"], "claude-opus-5-5");
        let sent = requests.lock().unwrap()[0]["params"].clone();
        assert_eq!(sent["project"]["root"], json!(registry.get(project).await.unwrap().root));
        assert!(std::path::Path::new(sent["project"]["root"].as_str().unwrap()).ends_with("shop"));
        assert_eq!(sent["agents"], json!(["codex"]));
        assert!(asked.lock().unwrap().is_empty(), "Auto never asks");

        // The same id twice is refused here, without the engine.
        let refused = start(
            &session,
            &registry,
            &no,
            coordinator,
            project,
            "Again",
            "auto",
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(refused.reason, "coordinatorExists");
        assert_eq!(methods(&requests), ["coordinator.start"]);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn bypass_permissions_asks_as_a_bypass_lanes_start_does_before_the_engine_hears_anything() {
        let (base, registry, project) = registered().await;
        let agents = ["claudeCode".to_owned(), "codex".to_owned()];

        // Declined: the person's no is the lane start's refusal, and the engine heard nothing.
        let (no, asked_no) = confirmer(false);
        let (session, requests) = engine(json!(WITH), started);
        let refused = start(
            &session,
            &registry,
            &no,
            Uuid::new_v4(),
            project,
            "Go",
            "bypassPermissions",
            None,
            Some(&agents),
            None,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(
            refused,
            Failure::new("declined", "Never ask wasn't confirmed, so the agent didn't start.")
        );
        assert_eq!(asked_no.lock().unwrap().as_slice(), ["Let agents in shop never ask?"]);
        assert!(requests.lock().unwrap().is_empty());

        // An older engine is told apart before the question.
        let (older, _) = engine(json!(["threadsV1"]), started);
        let refused = start(
            &older,
            &registry,
            &no,
            Uuid::new_v4(),
            project,
            "Go",
            "bypassPermissions",
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(refused.reason, "protocolMismatch");
        assert_eq!(asked_no.lock().unwrap().len(), 1);

        // Confirmed once for the project (remembered, as a lane's start remembers it), for every agent it may use.
        let (yes, asked) = confirmer(true);
        start(
            &session,
            &registry,
            &yes,
            Uuid::new_v4(),
            project,
            "Go",
            "bypassPermissions",
            None,
            Some(&agents),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
        start(
            &session,
            &registry,
            &no,
            Uuid::new_v4(),
            project,
            "Go",
            "bypassPermissions",
            None,
            Some(&agents),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1, "allowed for the project: not asked again");
        assert_eq!(methods(&requests), ["coordinator.start", "coordinator.start"]);
        let _ = std::fs::remove_dir_all(base);
    }

    fn record(project: Uuid, mode: &str) -> Coordinated {
        Coordinated {
            project,
            name: "Shop".into(),
            mode: mode.into(),
            agents: vec!["claudeCode".into(), "codex".into()],
            lanes: HashSet::new(),
        }
    }

    fn lane(coordinator: Uuid, lane: Uuid, project: Uuid, mode: &str, agent: &str) -> Value {
        json!({ "coordinator": coordinator, "at": 1, "kind": "lane", "lane": lane, "name": "Schema", "agent": agent,
            "instruction": "Add the column.", "mode": mode, "project": { "id": project, "name": "Shop", "root": "/r" },
            "used": { "lanes": 1, "messages": 0 } })
    }

    #[tokio::test]
    async fn a_coordinators_lanes_are_known_as_started_lanes_from_rusts_own_record() {
        let (session, requests) = engine(json!(WITH), started);
        let project = Uuid::new_v4();
        let coordinator = Uuid::new_v4();
        session
            .coordinate(&nowhere(), coordinator, record(project, "bypassPermissions"), json!({}), None)
            .await
            .unwrap();

        let schema = Uuid::new_v4();
        assert_eq!(
            session
                .coordinator_activity(&lane(coordinator, schema, project, "bypassPermissions", "codex"))
                .await,
            None
        );
        assert_eq!(session.project_of(schema).await, Some(project));
        assert_eq!(session.agent_of(schema).await.as_deref(), Some("codex"));
        assert_eq!(session.bypass_lane(schema).await.unwrap(), Some((project, "Shop".to_owned())));
        assert!(!session.team_lane(schema).await);

        // Its copy, once the lane exists, for the terminal layer.
        let started = json!({ "coordinator": coordinator, "at": 2, "kind": "laneStarted", "lane": schema, "task": Uuid::new_v4(),
            "copy": "/data/thread-schema", "branch": "vixentio/schema", "agent": "codex" });
        assert_eq!(
            session.coordinator_activity(&started).await,
            Some(LaneCopy {
                lane: schema,
                project,
                copy: "/data/thread-schema".into()
            })
        );

        // An agent it wasn't given isn't taken at its word.
        let other = Uuid::new_v4();
        session
            .coordinator_activity(&lane(coordinator, other, project, "bypassPermissions", "gemini"))
            .await;
        assert_eq!(session.project_of(other).await, Some(project));
        assert_eq!(session.agent_of(other).await, None);

        // Another project, or another mode, isn't its coordinator's lane: left to the engine's own list.
        for (stray, mode, place) in [
            (Uuid::new_v4(), "bypassPermissions", Uuid::new_v4()),
            (Uuid::new_v4(), "auto", project),
        ] {
            session.coordinator_activity(&lane(coordinator, stray, place, mode, "codex")).await;
            assert_eq!(session.project_of(stray).await, None);
            let copy = json!({ "coordinator": coordinator, "kind": "laneStarted", "lane": stray, "copy": "/data/x" });
            assert_eq!(session.coordinator_activity(&copy).await, None);
        }

        // A coordinator this session didn't start changes nothing.
        let unknown = Uuid::new_v4();
        session
            .coordinator_activity(&lane(unknown, unknown, project, "bypassPermissions", "codex"))
            .await;
        assert_eq!(session.project_of(unknown).await, None);

        // After its end it starts no more lanes, and the ones it started stay known.
        session
            .coordinator_activity(&json!({ "coordinator": coordinator, "kind": "end", "succeeded": true }))
            .await;
        let late = Uuid::new_v4();
        session
            .coordinator_activity(&lane(coordinator, late, project, "bypassPermissions", "codex"))
            .await;
        assert_eq!(session.project_of(late).await, None);
        assert_eq!(session.project_of(schema).await, Some(project));
        assert_eq!(methods(&requests), ["coordinator.start"]);
    }

    #[tokio::test]
    async fn a_lane_in_a_plain_mode_is_known_not_to_bypass_without_listing() {
        let (session, requests) = engine(json!(WITH), started);
        let project = Uuid::new_v4();
        let coordinator = Uuid::new_v4();
        session
            .coordinate(&nowhere(), coordinator, record(project, "auto"), json!({}), None)
            .await
            .unwrap();
        let docs = Uuid::new_v4();
        session
            .coordinator_activity(&lane(coordinator, docs, project, "auto", "claudeCode"))
            .await;
        assert_eq!(session.bypass_lane(docs).await.unwrap(), None);
        assert_eq!(methods(&requests), ["coordinator.start"], "known: no thread.list");
    }

    fn nowhere() -> Projects {
        Projects::load(std::env::temp_dir().join(format!("vix-no-projects-{}.json", Uuid::new_v4())))
    }

    const ENVIRONMENTS: [&str; 5] = [
        "threadsV1",
        "restoreV1",
        "coordinateV1",
        "environmentsV1",
        "coordinatorEnvironmentsV1",
    ];

    #[tokio::test]
    async fn a_coordinators_lanes_get_port_blocks_and_the_project_file_the_person_trusted() {
        let (base, registry, project) = registered().await;
        let digest = "a".repeat(64);
        registry.approve_file(project, &digest).unwrap();
        let (session, requests) = engine(json!(ENVIRONMENTS), started);
        let params = || json!({ "limits": { "lanes": 2 } });

        // A file other than the approved one is refused before the engine hears anything.
        let refused = session
            .coordinate(&registry, Uuid::new_v4(), record(project, "auto"), params(), Some("b".repeat(64)))
            .await
            .unwrap_err();
        assert_eq!(refused.reason, "projectFileChanged");
        assert!(requests.lock().unwrap().is_empty());

        // The approved one goes with a block for each lane it may start.
        let coordinator = Uuid::new_v4();
        session
            .coordinate(&registry, coordinator, record(project, "auto"), params(), Some(digest.clone()))
            .await
            .unwrap();
        let sent = requests.lock().unwrap()[0]["params"].clone();
        assert_eq!(sent["trustedSha256"], json!(digest));
        let ports: Vec<u64> = sent["portBases"].as_array().unwrap().iter().map(|p| p.as_u64().unwrap()).collect();
        assert_eq!(ports.len(), 2);
        assert!(ports.iter().all(|p| *p >= 41000 && p % 10 == 0));

        // Untrusted: blocks without the file. An engine that doesn't take them gets neither.
        session
            .coordinate(&registry, Uuid::new_v4(), record(project, "auto"), params(), None)
            .await
            .unwrap();
        let sent = requests.lock().unwrap()[1]["params"].clone();
        assert!(sent.get("trustedSha256").is_none() && sent["portBases"].as_array().unwrap().len() == 2);
        assert!(
            sent["portBases"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| !ports.contains(&p.as_u64().unwrap())),
            "reservations never overlap"
        );
        let (older, older_requests) = engine(json!(["threadsV1", "restoreV1", "coordinateV1", "environmentsV1"]), started);
        older
            .coordinate(&registry, Uuid::new_v4(), record(project, "auto"), params(), Some(digest))
            .await
            .unwrap();
        let sent = older_requests.lock().unwrap()[0]["params"].clone();
        assert!(sent.get("trustedSha256").is_none() && sent.get("portBases").is_none());
        let _ = std::fs::remove_dir_all(base);
    }

    fn refusing(method: &str, _: &Value) -> Value {
        json!({ "method": method })
    }

    #[tokio::test]
    async fn stop_sends_only_the_checked_words() {
        let (session, requests) = engine(json!(WITH), refusing);
        let coordinator = Uuid::new_v4();
        session
            .coordinator_stop(stop_params(coordinator, Some("stop")).unwrap())
            .await
            .unwrap();
        let sent = requests.lock().unwrap()[0].clone();
        assert_eq!(sent["method"], "coordinator.stop");
        assert_eq!(sent["params"], json!({ "coordinator": coordinator, "lanes": "stop" }));
    }
}
