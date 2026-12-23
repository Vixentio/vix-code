//! One plan across two to four of the person's projects (engine `planAcrossV1`, docs/architecture.md › One plan across
//! repositories): a Claude Code run on this computer reads the chosen projects, changes nothing and answers with a plan
//! whose parts each name one of them. Nothing starts by itself: the person approves, and each part is then an ordinary
//! `thread_start` in its own project.
//!
//! The window names projects by id only. Their names and folders come from Rust's own registry, and each folder must
//! still be the one that was added: a repository there, and not a link to another. The plan the engine sends is checked
//! again before the window hears it: only fields known here, a part only of a project chosen for that very plan, each
//! project once, and files only as plain paths inside it. A plan that fails is heard as refused, never in part.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::{bounded, model_word, AppState};
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::{self, Feature};
use crate::projects::{validate_folder, Project, Projects};

const PROJECTS: std::ops::RangeInclusive<usize> = 2..=4;
const INSTRUCTION_CHARS: usize = 20_000;
/// The engine counts characters as people do; these leave room for ones made of several scalars.
const TITLE_CHARS: usize = 320;
const WORDS_CHARS: usize = 18_000;
const SUMMARY_CHARS: usize = 4_000;
const FILES: usize = 20;
pub(crate) const REASONS: [&str; 11] = [
    "stopped",
    "timedOut",
    "notSignedIn",
    "usageLimited",
    "modelUnavailable",
    "guardViolation",
    "agentUnavailable",
    "failed",
    "noAnswer",
    "refusedPlan",
    "nothingToDo",
];
/// The engine answers once Claude Code is there to start, and to a stop once the run has ended.
const DEADLINE: Option<Duration> = Some(Duration::from_secs(120));

/// The projects chosen for each plan being made. Only these may come back in its parts.
static OPEN: LazyLock<Mutex<HashMap<Uuid, HashSet<Uuid>>>> = LazyLock::new(Default::default);

/// The engine stopped, and its plans with it.
pub(crate) fn forget() {
    OPEN.lock().unwrap().clear();
}

/// The chosen projects from the registry, each folder still the one that was added.
pub(crate) async fn chosen(registry: &Projects, projects: &[Uuid]) -> Result<Vec<Project>, Failure> {
    if projects.iter().collect::<HashSet<_>>().len() != projects.len() {
        return Err(Failure::invalid("Choose different projects."));
    }
    let mut found = Vec::new();
    for id in projects {
        let project = registry
            .get(*id)
            .await
            .ok_or_else(|| Failure::new("projectMissing", "One of these projects isn't in Vix Code any more."))?;
        still_there(&project)?;
        found.push(project);
    }
    Ok(found)
}

fn still_there(project: &Project) -> Result<(), Failure> {
    let there: Result<PathBuf, Failure> = validate_folder(&project.root);
    if there.is_ok_and(|root| root == project.root) {
        return Ok(());
    }
    Err(Failure::new(
        "projectMissing",
        &format!(
            "{}'s folder isn't where it was. Open the project again, then try again.",
            project.name
        ),
    ))
}

async fn start(
    session: &Session,
    registry: &Projects,
    plan: Uuid,
    projects: &[Uuid],
    instruction: &str,
    model: Option<&str>,
) -> Result<Value, Failure> {
    if !PROJECTS.contains(&projects.len()) {
        return Err(Failure::invalid("Choose two to four projects."));
    }
    let instruction = bounded(instruction, INSTRUCTION_CHARS, "The request")?;
    let model = match model.map(str::trim).filter(|m| !m.is_empty() && *m != "auto") {
        Some(model) => Some(model_word(model)?),
        None => None,
    };
    if let Some(refusal) = features::refusal(Feature::PlanAcross, session.features.plan_across) {
        return Err(refusal);
    }
    let mut listed = vec![];
    for project in chosen(registry, projects).await? {
        let mut entry = json!({ "id": project.id, "name": project.name, "root": project.root });
        crate::lane_folders::add(&mut entry, registry, &session.features, project.id)?;
        listed.push(entry);
    }
    let mut params = json!({ "plan": plan, "projects": listed, "instruction": instruction });
    if let Some(model) = model {
        params["model"] = json!(model);
    }
    {
        let mut open = OPEN.lock().unwrap();
        if open.contains_key(&plan) {
            return Err(Failure::new("planExists", "That plan is already being made."));
        }
        open.insert(plan, projects.iter().copied().collect());
    }
    let answer = session.request("plan.across", params, DEADLINE).await;
    if answer.as_ref().is_err_and(|failure| failure.reason != "engineTimeout") {
        OPEN.lock().unwrap().remove(&plan);
    }
    answer
}

/// One `plan.acrossActivity` as the window may hear it, or nothing for a plan that wasn't started here.
pub(crate) fn heard(params: &Value) -> Option<Value> {
    let plan = Uuid::parse_str(params["plan"].as_str()?).ok()?;
    match params["kind"].as_str()? {
        "progress" => {
            OPEN.lock().unwrap().get(&plan)?;
            Some(json!({ "plan": plan, "kind": "progress", "reads": params["reads"].as_u64()? }))
        }
        "end" => {
            let projects = OPEN.lock().unwrap().remove(&plan)?;
            Some(ended(plan, &projects, params))
        }
        _ => None,
    }
}

fn ended(plan: Uuid, projects: &HashSet<Uuid>, params: &Value) -> Value {
    let mut end = json!({ "plan": plan, "kind": "end", "succeeded": false });
    if let Some(cost) = params["usage"]["costUSD"].as_f64().filter(|cost| cost.is_finite() && *cost >= 0.0) {
        end["costUSD"] = json!(cost);
    }
    let summary = params["summary"].as_str().filter(|text| readable(text, SUMMARY_CHARS));
    if params["succeeded"] == true {
        match parts(projects, &params["parts"]) {
            Some(parts) => {
                end["succeeded"] = json!(true);
                end["parts"] = parts;
                end["summary"] = json!(summary.unwrap_or_default());
            }
            None => end["reason"] = json!("refusedPlan"),
        }
        return end;
    }
    let reason = params["reason"].as_str().filter(|word| REASONS.contains(word)).unwrap_or("failed");
    end["reason"] = json!(reason);
    if reason == "nothingToDo" {
        end["summary"] = json!(summary.unwrap_or_default());
    }
    end
}

/// Text the person reads and approves: bounded, and without characters that would show other than they are.
pub(crate) fn readable(text: &str, limit: usize) -> bool {
    text.chars().count() <= limit
        && !text.chars().any(|c| {
            (c.is_control() && c != '\n' && c != '\t')
                || matches!(c, '\u{200b}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
}

fn parts(projects: &HashSet<Uuid>, parts: &Value) -> Option<Value> {
    let parts = parts
        .as_array()
        .filter(|parts| !parts.is_empty() && parts.len() <= projects.len())?;
    let mut seen = HashSet::new();
    let mut checked = vec![];
    for part in parts {
        let project = Uuid::parse_str(part["project"].as_str()?).ok()?;
        if !projects.contains(&project) || !seen.insert(project) {
            return None;
        }
        let title = part["title"].as_str()?.trim();
        let words = part["words"].as_str()?.trim();
        if title.is_empty()
            || words.is_empty()
            || title.contains(['\n', '\t'])
            || !readable(title, TITLE_CHARS)
            || !readable(words, WORDS_CHARS)
        {
            return None;
        }
        let files = part["files"].as_array().filter(|files| files.len() <= FILES)?;
        let files: Vec<&str> = files
            .iter()
            .map(|file| file.as_str().filter(|path| crate::files::valid(path)))
            .collect::<Option<_>>()?;
        checked.push(json!({ "project": project, "title": title, "words": words, "files": files }));
    }
    Some(json!(checked))
}

/// Starts the planner over two to four projects; its plan follows as `plan.acrossActivity`.
#[tauri::command]
pub async fn across_plan_start(
    state: State<'_, AppState>,
    plan: Uuid,
    projects: Vec<Uuid>,
    instruction: String,
    model: Option<String>,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    state.engine.check_new_agents()?;
    let _starting = state.engine.busy(crate::engine::Busy::Starting);
    start(&session, &state.projects, plan, &projects, &instruction, model.as_deref()).await
}

#[tauri::command]
pub async fn across_plan_stop(state: State<'_, AppState>, plan: Uuid) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    session.request("plan.acrossStop", json!({ "plan": plan }), DEADLINE).await
}

/// Before an approved plan's parts start: every project it names is still here, in the folder that was added. Refused as a
/// whole, so one part never starts while another can't.
#[tauri::command]
pub async fn across_plan_check(state: State<'_, AppState>, projects: Vec<Uuid>) -> Result<(), Failure> {
    if !(1..=*PROJECTS.end()).contains(&projects.len()) {
        return Err(Failure::invalid("Choose up to four projects."));
    }
    chosen(&state.projects, &projects).await.map(|_| ())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::sync::Arc;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn engine(capabilities: Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        engine_with(capabilities, |params| json!({ "plan": params["plan"], "model": "m" }))
    }

    pub(crate) fn engine_answering(capabilities: Value, answer: Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        engine_with(capabilities, move |_| answer.clone())
    }

    fn engine_with(capabilities: Value, answers: impl Fn(&Value) -> Value + Send + 'static) -> (Session, Arc<Mutex<Vec<Value>>>) {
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
                let answer = result_line(&request["id"], answers(&request["params"])).unwrap();
                output.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        (
            Session::new(connection, &json!({ "capabilities": capabilities }), Default::default()),
            requests,
        )
    }

    pub(crate) async fn registered(names: &[&str]) -> (PathBuf, Projects, Vec<Uuid>) {
        let base = std::env::temp_dir().join(format!("vix-across-plan-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let registry = Projects::load(base.join("settings.json"));
        let mut ids = vec![];
        for name in names {
            std::fs::create_dir_all(base.join(name).join(".git")).unwrap();
            std::fs::create_dir_all(base.join(name).join("src")).unwrap();
            ids.push(registry.add(&base.join(name)).await.unwrap().id);
        }
        (base, registry, ids)
    }

    const WITH: [&str; 3] = ["threadsV1", "planAcrossV1", "laneFoldersV1"];

    #[tokio::test]
    async fn projects_go_by_the_registrys_names_and_folders() {
        let (base, registry, ids) = registered(&["api", "web"]).await;
        registry.set_lane_folders(ids[0], vec!["src".into()]).unwrap();
        let (session, requests) = engine(json!(WITH));
        let plan = Uuid::new_v4();
        start(&session, &registry, plan, &ids, "  Rename total.  ", Some("auto"))
            .await
            .unwrap();
        let sent = requests.lock().unwrap()[0].clone();
        let root = |name: &str| dunce::canonicalize(base.join(name)).unwrap();
        assert_eq!(sent["method"], "plan.across");
        assert_eq!(
            sent["params"],
            json!({ "plan": plan, "instruction": "Rename total.", "projects": [
                { "id": ids[0], "name": "api", "root": root("api"), "folders": ["src"] },
                { "id": ids[1], "name": "web", "root": root("web") },
            ] })
        );
        let again = start(&session, &registry, plan, &ids, "Go", None).await.unwrap_err();
        assert_eq!(again.reason, "planExists");
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn what_isnt_two_to_four_projects_that_are_still_there_is_never_sent() {
        let (base, registry, ids) = registered(&["api", "web", "other"]).await;
        let (session, requests) = engine(json!(WITH));
        let go = |projects: Vec<Uuid>, words: &'static str, model: Option<&'static str>| {
            let (session, registry) = (&session, &registry);
            async move {
                start(session, registry, Uuid::new_v4(), &projects, words, model)
                    .await
                    .unwrap_err()
                    .reason
            }
        };
        assert_eq!(go(vec![ids[0]], "Go", None).await, "invalidInput");
        assert_eq!(go(vec![ids[0], ids[0]], "Go", None).await, "invalidInput");
        assert_eq!(go((0..5).map(|_| Uuid::new_v4()).collect(), "Go", None).await, "invalidInput");
        assert_eq!(go(vec![ids[0], Uuid::new_v4()], "Go", None).await, "projectMissing");
        assert_eq!(go(vec![ids[0], ids[1]], "  ", None).await, "invalidInput");
        assert_eq!(go(vec![ids[0], ids[1]], "Go", Some("opus; rm")).await, "invalidInput");
        // Removed; there again, but no repository; then a link to another project in its place.
        let web = base.join("web");
        std::fs::remove_dir_all(&web).unwrap();
        assert_eq!(go(vec![ids[0], ids[1]], "Go", None).await, "projectMissing");
        std::fs::create_dir_all(&web).unwrap();
        assert_eq!(go(vec![ids[0], ids[1]], "Go", None).await, "projectMissing");
        #[cfg(unix)]
        {
            std::fs::remove_dir_all(&web).unwrap();
            std::os::unix::fs::symlink(base.join("other"), &web).unwrap();
            assert_eq!(go(vec![ids[0], ids[1]], "Go", None).await, "projectMissing");
            assert_eq!(chosen(&registry, &ids[..2]).await.unwrap_err().reason, "projectMissing");
        }
        assert!(chosen(&registry, &ids[..1]).await.is_ok());
        assert!(requests.lock().unwrap().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    #[tokio::test]
    async fn an_older_engine_is_told_apart_and_sent_nothing() {
        let (base, registry, ids) = registered(&["api", "web"]).await;
        let (session, requests) = engine(json!(["threadsV1", "coordinateV1"]));
        let refused = start(&session, &registry, Uuid::new_v4(), &ids, "Go", None).await.unwrap_err();
        assert_eq!(
            refused,
            Failure::new("protocolMismatch", "Update the engine to make one plan for several projects.")
        );
        assert!(requests.lock().unwrap().is_empty());
        std::fs::remove_dir_all(base).unwrap();
    }

    fn open(projects: &[Uuid]) -> Uuid {
        let plan = Uuid::new_v4();
        OPEN.lock().unwrap().insert(plan, projects.iter().copied().collect());
        plan
    }

    #[test]
    fn a_plan_reaches_the_window_with_known_fields_only() {
        let (api, web) = (Uuid::new_v4(), Uuid::new_v4());
        let plan = open(&[api, web]);
        assert_eq!(
            heard(&json!({ "plan": plan, "kind": "progress", "reads": 3, "path": "/Users/me/api" })),
            Some(json!({ "plan": plan, "kind": "progress", "reads": 3 }))
        );
        let part =
            json!({ "project": api, "title": " Rename ", "words": "Rename\n\ttotal.", "files": ["src/a.ts"], "mode": "bypassPermissions" });
        let end = json!({ "plan": plan, "kind": "end", "succeeded": true, "summary": "Fits.", "parts": [part], "usage": { "costUSD": 0.5 }, "extra": 1 });
        assert_eq!(
            heard(&end),
            Some(
                json!({ "plan": plan, "kind": "end", "succeeded": true, "summary": "Fits.", "costUSD": 0.5, "parts": [
                { "project": api, "title": "Rename", "words": "Rename\n\ttotal.", "files": ["src/a.ts"] },
            ] })
            )
        );
        assert_eq!(heard(&end), None, "an ended plan has no second end");
        assert_eq!(heard(&json!({ "plan": Uuid::new_v4(), "kind": "progress", "reads": 1 })), None);
        assert_eq!(heard(&json!({ "plan": "x", "kind": "end" })), None);
    }

    #[test]
    fn a_hostile_plan_is_heard_as_refused_and_nothing_of_it() {
        let (api, web, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let part = |project: Uuid, title: &str, words: &str, files: Value| json!({ "project": project, "title": title, "words": words, "files": files });
        let fine = part(api, "t", "w", json!([]));
        for parts in [
            json!([part(other, "t", "w", json!([]))]),
            json!([fine, fine]),
            json!([fine, part(web, "t", "w", json!([])), part(other, "t", "w", json!([]))]),
            json!([part(api, "t", "w", json!(["../web/a"]))]),
            json!([part(api, "t", "w", json!(["/etc/hosts"]))]),
            json!([part(api, "t", "w", json!([".git/config"]))]),
            json!([part(api, "t", "w", json!([1]))]),
            json!([part(api, "t", "w", json!(vec!["a"; 21]))]),
            json!([part(api, "a\nb", "w", json!([]))]),
            json!([part(api, " ", "w", json!([]))]),
            json!([part(api, "t", "", json!([]))]),
            json!([part(api, "t", "a\u{202e}b", json!([]))]),
            json!([part(api, "t", &"w".repeat(WORDS_CHARS + 1), json!([]))]),
            json!([{ "project": api }]),
            json!([]),
            json!("x"),
            Value::Null,
        ] {
            let plan = open(&[api, web]);
            assert_eq!(
                heard(&json!({ "plan": plan, "kind": "end", "succeeded": true, "summary": "s", "parts": parts })),
                Some(json!({ "plan": plan, "kind": "end", "succeeded": false, "reason": "refusedPlan" })),
                "{parts}"
            );
        }
        let plan = open(&[api, web]);
        let unknown = json!({ "plan": plan, "kind": "end", "succeeded": false, "reason": "<b>", "summary": "s", "parts": [fine] });
        assert_eq!(
            heard(&unknown),
            Some(json!({ "plan": plan, "kind": "end", "succeeded": false, "reason": "failed" }))
        );
        let plan = open(&[api, web]);
        let nothing = json!({ "plan": plan, "kind": "end", "succeeded": false, "reason": "nothingToDo", "summary": "Done already." });
        assert_eq!(heard(&nothing).unwrap()["summary"], "Done already.");
    }
}
