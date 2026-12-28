//! Everything the webview may ask of the Rust core. Inputs are checked here before they reach the engine or the
//! server: ids are UUIDs, words come from fixed lists, text is bounded, and a project's folder comes from the
//! registry, never from the webview.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::attachments::{self, AttachmentRef};
use crate::auth::{Account, AccountCreated, AccountSummary, SignUp};
use crate::backend;
use crate::config::Backend;
use crate::confirm::{self, Confirmations};
use crate::engine::{Engine, EngineStatus};
use crate::failure::Failure;
use crate::features::Feature;
use crate::presence::{Focus, Presence};
use crate::projects::{Override, OverrideTarget, Project, ProjectGroup, Projects, RunWithoutAsking};

pub struct AppState {
    pub http: reqwest::Client,
    pub backend: Option<Backend>,
    pub account: Option<Arc<Account>>,
    pub engine: Engine,
    pub presence: Presence,
    pub team_live: crate::team_live::TeamLive,
    pub cloud_terminals: Arc<crate::cloud_terminal::CloudTerminals>,
    pub projects: Arc<Projects>,
    pub host: Arc<crate::host::Host>,
    pub exiting: AtomicBool,
}

impl AppState {
    pub(crate) fn account(&self) -> Result<(&Backend, &Arc<Account>), Failure> {
        match (&self.backend, &self.account) {
            (Some(backend), Some(account)) => Ok((backend, account)),
            _ => Err(Failure::new(
                "notConfigured",
                "This build of Vix Code has no Vixentio server set up.",
            )),
        }
    }
}

const MODES: &[&str] = &["alwaysAsk", "auto", "bypassPermissions"];
const ANSWERS: &[&str] = &["allowOnce", "alwaysAllow", "deny"];
const QUICK: Option<Duration> = Some(Duration::from_secs(30));
/// The most turns a start may give its agent, as in the engine.
const MAX_TURNS: u32 = 120;

pub(crate) fn bounded(text: &str, limit: usize, what: &str) -> Result<String, Failure> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > limit {
        return Err(Failure::invalid(&format!("{what} is empty or too long.")));
    }
    Ok(text.to_string())
}

pub(super) fn single_line(text: &str, limit: usize, what: &str) -> Result<String, Failure> {
    if text.chars().any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}')) {
        return Err(Failure::invalid(&format!("{what} must fit on one line.")));
    }
    bounded(text, limit, what)
}

/// A permission mode, one of the engine's words.
pub(crate) fn mode_word(mode: &str) -> Result<&str, Failure> {
    if !MODES.contains(&mode) {
        return Err(Failure::invalid("Unknown permission mode."));
    }
    Ok(mode)
}

/// A model id as data (the engine decides whether the lane's agent runs it): up to 100 characters of letters, digits and
/// `-._:[]`, OpenCode's `provider/model` included. `auto` is a word like any other here; `thread.start` leaves it out,
/// `thread.fork` sends it (Auto, not the source's).
pub(crate) fn model_word(model: &str) -> Result<String, Failure> {
    let model = model.trim();
    if model.is_empty()
        || model.len() > 100
        || model.split('/').count() > 2
        || !model.chars().all(|c| c.is_ascii_alphanumeric() || "-._:[]/".contains(c))
    {
        return Err(Failure::invalid("Unknown model."));
    }
    Ok(model.to_string())
}

/// `thread.start`'s params: the project's root from the registry, the rest checked.
pub fn start_params(
    project: &Project,
    thread: Uuid,
    instruction: &str,
    mode: &str,
    model: Option<&str>,
    after: &[Uuid],
    agent_name: Option<&str>,
) -> Result<Value, Failure> {
    let instruction = bounded(instruction, 20_000, "The request")?;
    let mode = mode_word(mode)?;
    let model = match model.map(str::trim).filter(|m| !m.is_empty() && *m != "auto") {
        Some(model) => Some(model_word(model)?),
        None => None,
    };
    if after.len() >= crate::engine::REQUEST_LANES
        || after.contains(&thread)
        || after.iter().enumerate().any(|(i, id)| after[..i].contains(id))
    {
        let most = crate::engine::REQUEST_LANES - 1;
        return Err(Failure::invalid(&format!("Choose up to {most} distinct earlier threads.")));
    }
    let mut params = json!({
        "thread": thread,
        "project": { "id": project.id, "name": project.name, "root": project.root },
        "instruction": instruction,
        "mode": mode,
        "model": model,
    });
    if let Some(name) = agent_name {
        params["agentName"] = json!(single_line(name, 120, "The agent name")?);
    }
    if !after.is_empty() {
        params["after"] = json!(after);
    }
    Ok(params)
}

/// `thread.start`'s `settle` (`settlesV1`): the lane starts from what the lanes in `after` made, put together also where
/// they changed the same lines.
fn settle_param(params: &mut Value, settle: bool, engine: crate::features::Availability) -> Result<(), Failure> {
    if !settle {
        return Ok(());
    }
    if engine != crate::features::Availability::Available {
        return Err(Failure::new(
            "protocolMismatch",
            "Update the engine to settle what the agents made.",
        ));
    }
    if params.get("after").is_none() {
        return Err(Failure::invalid("Choose the agents whose work is settled."));
    }
    params["settle"] = json!(true);
    Ok(())
}

/// `thread.start`'s `planFirst` and `planApproved` (`plansV2`): whether the person asked to see a plan first, or already
/// approved the request's. Always one of them: where neither is said, the engine reads the wish from the words itself. An
/// older engine isn't told, and shows a plan as it always did.
fn plan_params(params: &mut Value, first: bool, approved: bool, engine: crate::features::Availability) {
    if engine != crate::features::Availability::Available {
        return;
    }
    if approved && !first {
        params["planApproved"] = json!(true);
    } else {
        params["planFirst"] = json!(first);
    }
}

/// `thread.start`'s `maxTurns` (`collab1`): the most turns the agent takes in one run. An older engine isn't told, and keeps
/// its usual limit.
fn turns_param(params: &mut Value, turns: Option<u32>, engine: crate::features::Availability) -> Result<(), Failure> {
    let Some(turns) = turns else { return Ok(()) };
    if !(1..=MAX_TURNS).contains(&turns) {
        return Err(Failure::invalid(&format!("Give the agent 1 to {MAX_TURNS} turns.")));
    }
    if engine == crate::features::Availability::Available {
        params["maxTurns"] = json!(turns);
    }
    Ok(())
}

/// `thread.steer`'s params. `message` is the message's own id (`collab1`): however often it is sent, the agent has it once,
/// and the answer's `delivery` says how it arrived. An older engine isn't told.
fn steer_params(thread: Uuid, text: &str, message: Option<Uuid>, engine: crate::features::Availability) -> Result<Value, Failure> {
    let mut params = json!({ "thread": thread, "text": bounded(text, 4_000, "The message")? });
    if let Some(message) = message.filter(|_| engine == crate::features::Availability::Available) {
        params["message"] = json!(message);
    }
    Ok(params)
}

/// An answer to one of a plan's own questions, approved with it.
#[derive(serde::Deserialize)]
pub struct PlanAnswer {
    question: String,
    answer: String,
}

/// `thread.approvePlan`'s params: which plan, and the answers to its questions.
fn approve_params(
    thread: Uuid,
    plan: Option<&str>,
    answers: &[PlanAnswer],
    engine: crate::features::Availability,
) -> Result<Value, Failure> {
    let mut params = json!({ "thread": thread });
    if engine != crate::features::Availability::Available {
        if answers.is_empty() {
            return Ok(params);
        }
        return Err(Failure::new("protocolMismatch", "Update the engine to answer a plan’s questions."));
    }
    if let Some(plan) = plan {
        if plan.is_empty() || plan.len() > 128 || !plan.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return Err(Failure::invalid("Unknown plan."));
        }
        params["plan"] = json!(plan);
    }
    if answers.len() > 50 {
        return Err(Failure::invalid("Too many answers."));
    }
    if !answers.is_empty() {
        let answers = answers
            .iter()
            .map(|one| {
                Ok(json!({
                    "question": bounded(&one.question, 2_000, "The question")?,
                    "answer": bounded(&one.answer, 2_000, "The answer")?,
                }))
            })
            .collect::<Result<Vec<_>, Failure>>()?;
        params["answers"] = json!(answers);
    }
    Ok(params)
}

/// A path inside the agent's change: relative, no parent steps, bounded.
pub fn change_path(path: &str) -> Result<String, Failure> {
    let path = path.trim();
    let escapes = path.starts_with('/') || path.starts_with('\\') || path.contains(':') || path.split(['/', '\\']).any(|part| part == "..");
    if path.is_empty() || path.len() > 1024 || escapes {
        return Err(Failure::invalid("That isn't a file of the change."));
    }
    Ok(path.to_string())
}

// MARK: Account

#[tauri::command]
pub async fn account_state(state: State<'_, AppState>) -> Result<AccountSummary, Failure> {
    match &state.account {
        Some(account) => Ok(account.summary().await),
        None => Ok(AccountSummary {
            signed_in: false,
            user_id: None,
            email: None,
        }),
    }
}

/// Switches the account. Hosting and presence for the account signed in now stop before any new session is
/// adopted, so no host call or presence update can go out with the new account's token for the old one. A sign-in
/// that fails leaves the old account signed in, so its hosting comes back.
pub(crate) async fn change_account<F, Fut>(host: &crate::host::Host, presence: &Presence, sign_in: F) -> Result<AccountSummary, Failure>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<AccountSummary, Failure>>,
{
    let previous = host.user();
    presence.stop().await;
    host.account_changed(None).await;
    match sign_in().await {
        Ok(summary) => {
            host.account_changed(summary.user_id.as_deref().and_then(|s| s.parse().ok())).await;
            Ok(summary)
        }
        Err(failure) => {
            if previous.is_some() {
                host.account_changed(previous).await;
            }
            Err(failure)
        }
    }
}

#[tauri::command]
pub async fn account_sign_in_with_password(state: State<'_, AppState>, email: String, password: String) -> Result<AccountSummary, Failure> {
    let account = state.account()?.1.clone();
    let summary = change_account(&state.host, &state.presence, || async move {
        account.sign_in_with_password(&email, &password).await
    })
    .await?;
    // The teams followed were the previous account's; the window follows the new one's.
    state.team_live.stop().await;
    state.cloud_terminals.close_all();
    Ok(summary)
}

/// Makes a Vixentio account (the same accounts as the website). Auth's answer comes first; a session it answers
/// (confirmations off) is adopted through `change_account`, as a sign-in is. With confirmations on nothing changes
/// here and the webview says to check the email.
#[tauri::command]
pub async fn account_create(state: State<'_, AppState>, email: String, password: String) -> Result<AccountCreated, Failure> {
    let account = state.account()?.1.clone();
    let created = create_account(&account, &state.host, &state.presence, &email, &password).await?;
    if matches!(created, AccountCreated::SignedIn { .. }) {
        state.team_live.stop().await;
        state.cloud_terminals.close_all();
    }
    Ok(created)
}

pub(crate) async fn create_account(
    account: &Account,
    host: &crate::host::Host,
    presence: &Presence,
    email: &str,
    password: &str,
) -> Result<AccountCreated, Failure> {
    match account.create_account(email, password).await? {
        SignUp::ConfirmEmail => Ok(AccountCreated::ConfirmEmail),
        SignUp::Session(pending) => change_account(host, presence, || account.adopt_pending(pending))
            .await
            .map(|account| AccountCreated::SignedIn { account }),
    }
}

#[tauri::command]
pub async fn account_sign_out(app: AppHandle, state: State<'_, AppState>) -> Result<(), Failure> {
    // Runs' live previews and terminals were this account's.
    crate::browser::close_previews(&app);
    state.cloud_terminals.close_all();
    if let Some(account) = &state.account {
        // Hosting, presence and the teams' live hints for this account stop first, while its session still holds.
        state.presence.stop().await;
        state.team_live.stop().await;
        state.host.signed_out().await;
        account.sign_out().await;
    }
    Ok(())
}

/// Follow the selected request in the main window. Closing it (or switching to a local thread) passes null.
#[tauri::command]
pub async fn work_presence(app: AppHandle, state: State<'_, AppState>, input: Option<Focus>) -> Result<(), Failure> {
    let Some(input) = input else {
        state.presence.stop().await;
        return Ok(());
    };
    let (backend, account) = state.account()?;
    state
        .presence
        .follow(input, backend, account, move |update| {
            let _ = app.emit_to("main", "work-presence", update);
        })
        .await
}

#[tauri::command]
pub async fn backend_call(state: State<'_, AppState>, function: String, body: Value) -> Result<Value, Failure> {
    let is_team_projects = function == "sharing" && body.get("action").and_then(Value::as_str) == Some("teamProjects");
    let (backend, account) = state.account()?;
    let mut answer = backend::call(&state.http, backend, account, &function, body).await?;
    if is_team_projects {
        let links = crate::host::parse_team_projects(&answer);
        state.host.set_team_projects(links).await;
        let projects = state.projects.list().await;
        let local: Vec<(Uuid, Option<String>)> = projects
            .iter()
            .map(|project| (project.id, crate::host::local_repository_hash(&project.root)))
            .collect();
        crate::team::annotate(&mut answer, &local);
        let addresses: Vec<(Uuid, String)> = projects
            .iter()
            .filter_map(|project| Some((project.id, crate::host::local_repository(&project.root)?)))
            .collect();
        crate::team_folders::offer(&mut answer, &addresses);
    }
    Ok(answer)
}

/// Calls `ai-gateway` for `work.plan` only. Only the project's name and bounded words travel to the server; never its
/// local path, code or credentials.
#[tauri::command]
pub async fn plan_request(
    state: State<'_, AppState>,
    project: Uuid,
    instruction: String,
    context: Option<backend::PlanContextInput>,
) -> Result<backend::PlanResponse, Failure> {
    let project = state
        .projects
        .get(project)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let (backend, account) = state.account()?;
    let context = context.unwrap_or_default();
    backend::call_plan(&state.http, backend, account, &instruction, &context, &project.name).await
}

// MARK: Projects

#[tauri::command]
pub async fn projects_list(state: State<'_, AppState>) -> Result<Vec<Project>, Failure> {
    Ok(state.projects.list().await)
}

/// The project of requests with no project (`projects::make_scratch`), added like a chosen folder. The webview names
/// nothing: the folder is always the one in the app's own data.
#[tauri::command]
pub async fn projects_scratch(app: AppHandle, state: State<'_, AppState>) -> Result<Project, Failure> {
    let environment = state.backend.as_ref().map(|b| b.environment.word()).unwrap_or("unconfigured");
    let folder = app
        .path()
        .app_data_dir()
        .map_err(|_| Failure::new("scratchUnavailable", "Couldn’t make the scratch folder."))?
        .join("Scratch")
        .join(environment)
        .join("Scratch");
    crate::projects::make_scratch(&folder).await?;
    let project = state.projects.add(&folder).await?;
    project_added(&app, &state, project.id).await;
    Ok(project)
}

/// After a project came into Vix Code, new or here before.
pub(crate) async fn project_added(app: &AppHandle, state: &AppState, id: Uuid) {
    crate::personal_env::project_added(app, id).await;
    state.host.projects_changed().await;
}

/// The projects taken out of Vix Code whose data is still kept (Settings › Projects).
#[tauri::command]
pub fn projects_removed(state: State<'_, AppState>) -> Vec<Project> {
    state.projects.removed()
}

/// Remove Project: it leaves the list, and what runs for it ends. Everything kept for it stays, and is back once its
/// folder is added again; erase_project.rs is what deletes it.
#[tauri::command]
pub async fn projects_remove(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    variables: State<'_, Arc<crate::personal_env::PersonalEnv>>,
    id: Uuid,
) -> Result<(), Failure> {
    take_out(&state, &terminals, &variables, id).await
}

pub(crate) async fn take_out(
    state: &AppState,
    terminals: &crate::terminal::Terminals,
    variables: &Arc<crate::personal_env::PersonalEnv>,
    id: Uuid,
) -> Result<(), Failure> {
    state.projects.remove(id).await?;
    terminals.close_project(id);
    // The engine has none of its variables while it's out.
    let _ = crate::personal_env::tell(state, variables, id).await;
    state.host.projects_changed().await;
    if let Ok(session) = state.engine.session().await {
        session.remove_environments(&state.projects, id).await?;
    }
    Ok(())
}

// MARK: Project groups

// The person's groups of projects (`projects.rs`): only how the sidebar and New request arrange the folders. Each answers
// the groups as Rust keeps them after the change; a refusal changes nothing. No folder is added or removed here.

/// The most projects one call names (far more than anyone registers).
const MAX_GROUP_MEMBERS: usize = 1000;

#[tauri::command]
pub fn project_groups_list(state: State<'_, AppState>) -> Vec<ProjectGroup> {
    state.projects.groups()
}

#[tauri::command]
pub async fn project_group_create(state: State<'_, AppState>, name: String, projects: Vec<Uuid>) -> Result<Vec<ProjectGroup>, Failure> {
    if projects.len() > MAX_GROUP_MEMBERS {
        return Err(Failure::invalid("That's more projects than Vix Code keeps."));
    }
    state.projects.create_group(&name, &projects)
}

#[tauri::command]
pub async fn project_group_rename(state: State<'_, AppState>, id: Uuid, name: String) -> Result<Vec<ProjectGroup>, Failure> {
    state.projects.rename_group(id, &name)
}

/// Into a group (`group`), or out of every group (none).
#[tauri::command]
pub async fn project_group_move(state: State<'_, AppState>, project: Uuid, group: Option<Uuid>) -> Result<Vec<ProjectGroup>, Failure> {
    state.projects.move_to_group(project, group)
}

/// Takes the group away; its projects stay in Vix Code.
#[tauri::command]
pub async fn project_group_ungroup(state: State<'_, AppState>, id: Uuid) -> Result<Vec<ProjectGroup>, Failure> {
    state.projects.ungroup(id)
}

// MARK: Hosting

#[tauri::command]
pub fn host_state(state: State<'_, AppState>) -> Value {
    state.host.state()
}

/// A team's title and its members' names, from the server (never the webview), for a confirmation. What can't be
/// read is left out and the dialog says "this team" or a count instead.
async fn team_words(state: &AppState, team: Uuid) -> confirm::Team {
    let Ok((backend, account)) = state.account() else {
        return confirm::Team::default();
    };
    let title = state.host.team_title(team);
    let projects = async {
        if title.is_some() {
            return None;
        }
        let answer = backend::call(&state.http, backend, account, "sharing", json!({"action": "teamProjects"}))
            .await
            .ok()?;
        answer["projects"].as_array()?.iter().find_map(|item| {
            (item["share"].as_str()?.parse::<Uuid>().ok()? == team)
                .then(|| item["teamTitle"].as_str().map(str::to_string))
                .flatten()
        })
    };
    let members = backend::call(
        &state.http,
        backend,
        account,
        "sharing",
        json!({"action": "teamMembers", "share": team}),
    );
    let (fetched, members) = tokio::join!(projects, members);
    let members = members
        .ok()
        .and_then(|answer| answer["members"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .take(1000)
        .filter_map(|member| Some((member["user"].as_str()?.parse().ok()?, member["name"].as_str()?.to_string())))
        .collect();
    confirm::Team {
        title: title.or(fetched),
        members,
    }
}

/// Turning hosting on asks natively first, once per account on this computer; turning it off never does.
#[tauri::command]
pub async fn host_set_sharing(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    enabled: bool,
    awake_with_lid_closed: Option<bool>,
) -> Result<(), Failure> {
    // Where hosting is withheld (Windows), say so before any native question.
    if enabled {
        state.host.refuse_withheld(Feature::Hosting)?;
    }
    confirmations
        .once(
            &state.projects,
            &confirm::hosting_remembered(state.host.user()),
            confirm::sharing_question(state.host.is_sharing(), enabled),
        )
        .await?;
    state.host.set_sharing(enabled, false, awake_with_lid_closed).await
}

#[tauri::command]
pub async fn host_takeover_bridge(state: State<'_, AppState>, confirmations: State<'_, Arc<Confirmations>>) -> Result<(), Failure> {
    state.host.refuse_withheld(Feature::Hosting)?;
    confirmations
        .once(
            &state.projects,
            &confirm::hosting_remembered(state.host.user()),
            confirm::sharing_question(state.host.is_sharing(), true),
        )
        .await?;
    state.host.set_sharing(true, true, None).await
}

/// A policy that accepts requests without asking, or adds Bypass Permissions, asks natively first, each once per team.
#[tauri::command]
pub async fn host_set_policy(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    team: Uuid,
    policy: Value,
) -> Result<(), Failure> {
    let new = crate::host::parse_policy(policy.clone())?;
    let old = state.host.stored_policy(team);
    let account = state.host.user();
    let known = confirm::team_known(&state.projects, account, team);
    if confirm::policy_question(old.as_ref(), &new, &confirm::Team::default(), &known).is_some() {
        let words = team_words(&state, team).await;
        if let Some((question, grants)) = confirm::policy_question(old.as_ref(), &new, &words, &known) {
            confirmations
                .once(&state.projects, &confirm::team_remembered(account, team, &grants), Some(question))
                .await?;
        }
    }
    state.host.set_policy(team, policy).await
}

/// Accept, decline or Always Allow a teammate's request. No native dialog (the owner's decision of 2026-12-18): the
/// card's button is the consent; `decide` still checks the request and the word.
#[tauri::command]
pub async fn host_decide_request(state: State<'_, AppState>, request: Uuid, decision: String) -> Result<(), Failure> {
    state.host.decide(request, &decision).await
}

/// Who may ask this computer to run a team's requests (`hostSharingSet`). Only Rust sends it: letting every editor
/// ask, or adding people, asks natively first, once per team; limiting or removing people goes straight through.
#[tauri::command]
pub async fn host_set_access(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    share: Uuid,
    limited: bool,
    people: Vec<Uuid>,
) -> Result<Value, Failure> {
    let people = if limited { people } else { Vec::new() };
    if people.len() > 50 || people.iter().enumerate().any(|(i, id)| id.is_nil() || people[..i].contains(id)) {
        return Err(Failure::invalid("Choose up to 50 distinct people."));
    }
    let (backend, account) = state.account()?;
    let current = backend::call(
        &state.http,
        backend,
        account,
        "sharing",
        json!({"action": "hostSharingRead", "share": share}),
    )
    .await?;
    let old = confirm::parse_access(&current)
        .ok_or_else(|| Failure::new("server", "Vixentio couldn't answer right now. Try again in a moment."))?;
    let new = confirm::Access { limited, people };
    let user = account.summary().await.user_id.and_then(|id| id.parse().ok());
    let remembered = confirm::team_remembered(user, share, &[crate::projects::TeamGrant::WhoMayAsk]);
    let known = !remembered.is_empty() && remembered.iter().all(|&what| state.projects.remembers(what));
    if !known && confirm::access_question(&old, &new, &confirm::Team::default()).is_some() {
        let words = team_words(&state, share).await;
        confirmations
            .once(&state.projects, &remembered, confirm::access_question(&old, &new, &words))
            .await?;
    }
    backend::call_confirmed(
        &state.http,
        backend,
        account,
        json!({"action": "hostSharingSet", "share": share, "limited": new.limited, "people": new.people}),
    )
    .await
}

/// Turns a team project's "Show agents' changes to reviewers" on, from a request's Review: Rust reads the switch for the
/// team and the owner's project id, and only when it's off and this person may turn it (the team's owner) asks natively,
/// then sends `agentChangeSettingsSet` for that team project. An agent's change then goes to the team's reviewers when it
/// finishes (the engine offers it; the server seals it). Turning it off never goes from here.
#[tauri::command]
pub async fn team_changes_share(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    share: Uuid,
    project: Uuid,
) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    let current = backend::call(
        &state.http,
        backend,
        account,
        "sharing",
        json!({"action": "agentChangeSettings", "share": share, "project": project}),
    )
    .await?;
    let switch = confirm::changes_switch(&current)
        .ok_or_else(|| Failure::new("server", "Vixentio couldn't answer right now. Try again in a moment."))?;
    if switch.visible {
        return Ok(current);
    }
    if !switch.can_set {
        return Err(Failure::new("teamOwnerOnly", "Only the team's owner can turn this on."));
    }
    let words = team_words(&state, share).await;
    confirmations.require(Some(confirm::changes_question(&words))).await?;
    backend::call_confirmed(
        &state.http,
        backend,
        account,
        json!({"action": "agentChangeSettingsSet", "project": switch.project, "visible": true}),
    )
    .await
}

#[tauri::command]
pub async fn host_task_action(
    state: State<'_, AppState>,
    task: Uuid,
    action: String,
    question: Option<Uuid>,
    answer: Option<String>,
) -> Result<(), Failure> {
    state.host.task_action(task, &action, question, answer.as_deref()).await
}

#[tauri::command]
pub async fn host_move(
    state: State<'_, AppState>,
    task: Uuid,
    source_run: Uuid,
    include_conversation: bool,
    cap_milli: u32,
) -> Result<Value, Failure> {
    // A move seals and activates: an engine restart never interrupts it.
    let _moving = state.engine.busy(crate::engine::Busy::Moving);
    state.host.move_to_cloud(task, source_run, include_conversation, cap_milli).await
}

#[tauri::command]
pub async fn host_publish_preflight(state: State<'_, AppState>, task: Uuid) -> Result<Value, Failure> {
    state.host.publish_preflight(task).await
}

#[tauri::command]
pub async fn host_final_message(state: State<'_, AppState>, task: Uuid, run: Uuid) -> Result<Value, Failure> {
    state.host.final_message(task, run).await
}

#[tauri::command]
pub async fn host_share_review(state: State<'_, AppState>, task: Uuid, run: Uuid) -> Result<Value, Failure> {
    state.host.result_action(crate::host::ResultAction::Share, task, run).await
}

#[tauri::command]
pub async fn host_continue_with_guidance(state: State<'_, AppState>, task: Uuid, run: Uuid) -> Result<Value, Failure> {
    state.host.result_action(crate::host::ResultAction::Continue, task, run).await
}

#[tauri::command]
pub async fn host_github_recovery(state: State<'_, AppState>, task: Uuid, action: String) -> Result<Value, Failure> {
    state.host.github_recovery(task, &action).await
}

// MARK: Engine and threads

#[tauri::command]
pub async fn engine_status(state: State<'_, AppState>) -> Result<EngineStatus, Failure> {
    Ok(state.engine.status().await)
}

/// The person's Restart engine. Agents working here stop and come back stopped, with Resume, so the window confirms
/// first (this narrows nothing and grants nothing); a Publish or a move to the cloud refuses it (health.rs).
#[tauri::command]
pub async fn engine_restart(state: State<'_, AppState>) -> Result<(), Failure> {
    state.engine.restart().await
}

/// The agent a new lane runs, as `thread.start` sends it: Claude Code when none (or an empty one) is chosen. A word
/// that isn't an agent id stays as it is, so it matches no setting and `thread_start` refuses it.
fn start_agent(agent: Option<&str>) -> String {
    match agent.map(str::trim) {
        None | Some("") => "claudeCode".into(),
        Some(agent) => agent.to_owned(),
    }
}

// MARK: Run without asking

/// The switch and the projects and agents with their own default, as Rust keeps them (`projects.rs`).
#[tauri::command]
pub async fn run_without_asking_state(state: State<'_, AppState>) -> Result<RunWithoutAsking, Failure> {
    Ok(state.projects.run_without_asking())
}

/// Turning Run without asking on asks natively first, each time; turning it off never does.
#[tauri::command]
pub async fn run_without_asking_set(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    on: bool,
) -> Result<RunWithoutAsking, Failure> {
    confirmations.set_run_without_asking(&state.projects, on).await?;
    Ok(state.projects.run_without_asking())
}

/// A project's or an agent's own default for new requests: `follow` (the switch), `alwaysAsk`, `auto`, or for a project
/// `bypassPermissions` (Never ask). Exactly one of `project` (in the registry) and `agent` (an agent id). Never ask, and
/// letting one that asks follow the switch again, ask natively.
#[tauri::command]
pub async fn run_without_asking_override(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    project: Option<Uuid>,
    agent: Option<String>,
    value: String,
) -> Result<RunWithoutAsking, Failure> {
    let value = override_value(&value)?;
    let (target, name) = match (project, agent) {
        (Some(id), None) => {
            let project = state
                .projects
                .get(id)
                .await
                .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
            (OverrideTarget::Project(project.id), project.name)
        }
        (None, Some(agent)) if crate::agents::is_agent_id(&agent) => {
            let name = confirm::agent_name(&agent).to_owned();
            (OverrideTarget::Agent(agent), name)
        }
        _ => return Err(Failure::invalid("Choose one project or one agent.")),
    };
    confirmations.set_override(&state.projects, &target, value, &name).await?;
    Ok(state.projects.run_without_asking())
}

/// Settings › Agents › Learn from finished team requests: whether the person's own agent may read a finished team
/// request once more for what the team should know. Kept here; the engine runs none it wasn't told it may.
#[tauri::command]
pub async fn memory_pass_set(state: State<'_, AppState>, on: bool) -> Result<Value, Failure> {
    state.host.set_memory_pass(on).await?;
    Ok(state.host.state())
}

/// `follow` (no setting of its own), `alwaysAsk`, `auto` or `bypassPermissions` (a project's only: `Projects::set_override`).
pub(crate) fn override_value(value: &str) -> Result<Option<Override>, Failure> {
    match value {
        "follow" => Ok(None),
        "alwaysAsk" => Ok(Some(Override::AlwaysAsk)),
        "auto" => Ok(Some(Override::Auto)),
        "bypassPermissions" => Ok(Some(Override::BypassPermissions)),
        _ => Err(Failure::invalid("Unknown setting.")),
    }
}

/// Asks natively before the first local lane in Bypass Permissions for a project, once ever; any other mode, or a
/// project already confirmed, answers at once. The composer asks before sending, so a declined dialog
/// leaves the request unsent; `thread_start` asks again itself if it wasn't asked.
/// While Run without asking is on it answers at once for the projects and agents that follow it; a team request
/// (`team`) asks as before.
#[tauri::command]
pub async fn thread_confirm_mode(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    project: Uuid,
    mode: String,
    agent: Option<String>,
    team: Option<bool>,
) -> Result<bool, Failure> {
    if mode != "bypassPermissions" {
        return Ok(true);
    }
    let project = state
        .projects
        .get(project)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let asked = if team == Some(true) {
        confirmations.bypass_asked(&state.projects, project.id, &project.name).await
    } else {
        let agent = start_agent(agent.as_deref());
        confirmations.bypass(&state.projects, project.id, &project.name, &agent).await
    };
    match asked {
        Ok(()) => Ok(true),
        Err(failure) if failure.reason == "declined" => Ok(false),
        Err(failure) => Err(failure),
    }
}

/// A request's team as the engine takes it: the webview names it; the folder, the person and the device are Rust's.
pub(crate) async fn team_block(
    state: &AppState,
    project: &Project,
    team: &crate::team::TeamStart,
    reviews: bool,
) -> Result<Value, Failure> {
    let (_, account) = state.account()?;
    let user = account.summary().await.user_id.and_then(|id| id.parse().ok());
    let hash = crate::host::local_repository_hash(&project.root);
    let links = state.host.team_projects();
    crate::team::start_block(team, hash.as_deref(), &links, user, state.projects.host().device(), reviews)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn thread_start(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    store: State<'_, Arc<attachments::Store>>,
    workspaces: State<'_, Arc<crate::workspaces::Workspaces>>,
    thread: Uuid,
    project: Uuid,
    instruction: String,
    mode: String,
    model: Option<String>,
    after: Option<Vec<Uuid>>,
    settle: Option<bool>,
    agent_name: Option<String>,
    start_point: Option<crate::start_point::StartPoint>,
    trusted_sha256: Option<String>,
    team: Option<crate::team::TeamStart>,
    agent: Option<String>,
    attachments: Option<Vec<AttachmentRef>>,
    options: Option<crate::agents::LaneOptions>,
    restore: Option<bool>,
    changes: Option<Vec<String>>,
    plan_first: Option<bool>,
    plan_approved: Option<bool>,
    max_turns: Option<u32>,
) -> Result<Value, Failure> {
    let project = state
        .projects
        .get(project)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let mut params = start_params(
        &project,
        thread,
        &instruction,
        &mode,
        model.as_deref(),
        after.as_deref().unwrap_or_default(),
        agent_name.as_deref(),
    )?;
    crate::agents::agent_param(&mut params, agent.as_deref())?;
    if let Some(options) = options {
        options.apply(&mut params)?;
    }
    // While the engine's child reaper isn't running it starts nothing; say so before a copy is made.
    state.engine.check_new_agents()?;
    let _starting = state.engine.busy(crate::engine::Busy::Starting);
    // Page script can't start a lane in Bypass Permissions on its own: the person confirms it natively, once per
    // project, remembered across launches, or once for this computer with Run without asking (never for a team's
    // request, which keeps its own rules).
    if mode == "bypassPermissions" {
        let asked = if team.is_some() {
            confirmations.bypass_asked(&state.projects, project.id, &project.name).await
        } else {
            let agent = start_agent(agent.as_deref());
            confirmations.bypass(&state.projects, project.id, &project.name, &agent).await
        };
        asked.map_err(confirm::bypass_declined)?;
    }
    let session = state.engine.session().await?;
    settle_param(&mut params, settle == Some(true), session.features.settles)?;
    plan_params(
        &mut params,
        plan_first == Some(true),
        plan_approved == Some(true),
        session.features.plans2,
    );
    turns_param(&mut params, max_turns, session.features.collab1)?;
    if let Some(team) = team {
        let reviews = session.features.mac_review == crate::features::Availability::Available;
        params["team"] = team_block(&state, &project, &team, reviews).await?;
    }
    // A cloud result's change, taken here before (cloud_change.rs): its commit and its files, which the engine takes as a
    // lane's saved changes. `taken` cleans up when this start is over, however it ends.
    let mut taken = None;
    if let Some(crate::start_point::StartPoint::Change { change }) = start_point {
        let able = crate::features::Availability::Available;
        if session.features.base_ref != able || session.features.restore_patch != able {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to continue a cloud result here.",
            ));
        }
        let files = attachments.as_ref().is_some_and(|all| !all.is_empty());
        if params.get("team").is_some() || files || after.as_ref().is_some_and(|all| !all.is_empty()) || restore == Some(true) {
            return Err(Failure::invalid(
                "A cloud result continues in a request of your own, without files or other agents.",
            ));
        }
        let starting = crate::cloud_change::ready(&workspaces, project.id, &project.root, change, thread).await?;
        params["baseRef"] = starting.base_ref();
        params["restorePatch"] = json!(starting.patch.to_string_lossy());
        taken = Some(starting);
    } else if let Some(choice) = start_point {
        if session.features.base_ref != crate::features::Availability::Available {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to choose a branch or pull request.",
            ));
        }
        params["baseRef"] = crate::start_point::resolve(&project.root, choice).await?;
    }
    // A freed lane coming back with the changes saved when its copy was freed (`restorePatchV1`): the engine takes the
    // patch only from Rust's own archive folder, named by the lane's id, and the lane waits for its first message.
    if restore == Some(true) {
        if session.features.restore_patch != crate::features::Availability::Available {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to bring an agent back with its saved changes.",
            ));
        }
        let patch = workspaces
            .saved_patch(thread)
            .ok_or_else(|| Failure::new("noPatch", "No saved changes for this agent."))?;
        params["restorePatch"] = json!(patch.to_string_lossy());
    }
    // The person's own files that a commit failed on: the copy starts with their changes, taken now as a patch of the
    // same kind. The folder is only read, and the request stays this person's own.
    if let Some(paths) = &changes {
        if session.features.restore_patch != crate::features::Availability::Available {
            return Err(Failure::new(
                "protocolMismatch",
                "Update the engine to start an agent with your changes.",
            ));
        }
        if restore == Some(true)
            || attachments.as_ref().is_some_and(|files| !files.is_empty())
            || params.get("team").is_some()
            || params.get("baseRef").is_some()
            || params.get("after").is_some()
        {
            return Err(Failure::invalid(
                "A request with your changes starts on its own, from your folder’s last commit.",
            ));
        }
        let patch = crate::git_panel::changes_for_agent(&project.root, paths).await?;
        params["restorePatch"] = json!(workspaces.keep_patch(thread, &patch)?.to_string_lossy());
    }
    let whole = restore == Some(true) || changes.is_some() || taken.is_some();
    // A lane brought back takes the whole project: what was saved may be anywhere in it.
    if !whole {
        crate::lane_folders::add(&mut params, &state.projects, &session.features, project.id)?;
    }
    // The message's attachments go into the thread's folder, where the engine takes them (attachments.rs).
    let attached = attachments.unwrap_or_default();
    if !attached.is_empty() {
        attach(&mut params, placed(&session, &store, &attached, thread)?);
    }
    // Making the agent's copy of a large repository can take a while; the person may cancel meanwhile
    // (`thread_cancel_start`), and then the lane goes as soon as the engine has made it.
    workspaces.begin_start(thread);
    let answer = session
        .start_lane(&state.projects, thread, project.id, params, trusted_sha256)
        .await;
    let cancelled = workspaces.end_start(thread);
    let answer = if changes.is_some() {
        // The engine has read it, or won't: a later restore must never find it.
        workspaces.forget_patch(thread);
        answer.map_err(|failure| {
            if failure.reason == "restoreFailed" {
                crate::git_panel::changes_moved()
            } else {
                failure
            }
        })
    } else {
        answer
    };
    let started = match answer {
        Ok(started) if cancelled => {
            if let Some(copy) = started["copy"].as_str() {
                let _ = terminals.record(thread, project.id, copy);
            }
            crate::workspaces::remove_cancelled(&session, &state.projects, &terminals, &workspaces, thread).await;
            store.forget_thread(thread);
            if let Some(taken) = taken {
                taken.used();
            }
            return Err(crate::workspaces::cancelled_failure());
        }
        Ok(started) => {
            if let Some(taken) = taken {
                taken.used();
            }
            started
        }
        Err(failure) => {
            if !attached.is_empty() {
                store.forget_thread(thread);
            }
            return Err(failure);
        }
    };
    // Take the wheel opens only in the copy the engine reports here.
    if let Some(copy) = started["copy"].as_str() {
        let _ = terminals.record(thread, project.id, copy);
    }
    Ok(started)
}

#[tauri::command]
pub async fn thread_answer(state: State<'_, AppState>, question: Uuid, answer: String) -> Result<Value, Failure> {
    if !ANSWERS.contains(&answer.as_str()) {
        return Err(Failure::invalid("Unknown answer."));
    }
    state
        .engine
        .request("thread.answer", json!({ "question": question, "answer": answer }), QUICK)
        .await
}

#[tauri::command]
pub async fn thread_approve_plan(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    thread: Uuid,
    plan: Option<String>,
    answers: Option<Vec<PlanAnswer>>,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    let params = approve_params(
        thread,
        plan.as_deref(),
        answers.as_deref().unwrap_or_default(),
        session.features.plans2,
    )?;
    confirm::bypass_lane(&session, &state.projects, &confirmations, thread).await?;
    session.request("thread.approvePlan", params, None).await
}

#[tauri::command]
pub async fn thread_steer(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    store: State<'_, Arc<attachments::Store>>,
    thread: Uuid,
    text: String,
    attachments: Option<Vec<AttachmentRef>>,
    message: Option<Uuid>,
) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    let mut params = steer_params(thread, &text, message, session.features.collab1)?;
    confirm::bypass_lane(&session, &state.projects, &confirmations, thread).await?;
    let attached = attachments.unwrap_or_default();
    if !attached.is_empty() {
        attach(&mut params, placed(&session, &store, &attached, thread)?);
    }
    // An agent takes words between two steps, which can be minutes apart. The engine answers when it has them, or its turn is
    // over; an older one is waited for as before.
    let deadline = if params.get("message").is_some() { None } else { QUICK };
    let answer = session.request("thread.steer", params, deadline).await?;
    // Sent: the composer's draft has served; the lane keeps its copies.
    store.discard(&attached);
    Ok(answer)
}

/// A message's attachments as the engine takes them: the copies' paths, and the ones the person sent anyway.
#[derive(Debug, PartialEq, Eq)]
struct Placed {
    paths: Vec<String>,
    approved: Vec<String>,
}

fn attach(params: &mut Value, placed: Placed) {
    params["attachments"] = json!(placed.paths);
    if !placed.approved.is_empty() {
        params["attachmentsApproved"] = json!(placed.approved);
    }
}

/// Text files go only to an engine that reads them for passwords and keys first (`attachmentSecretsV1`); pictures
/// and PDFs, which it doesn't read, go to any engine that takes attachments.
fn attachments_allowed(session: &crate::engine::Session, attached: &[AttachmentRef]) -> Result<(), Failure> {
    if let Some(refusal) = crate::features::refusal(Feature::Attachments, session.features.get(Feature::Attachments)) {
        return Err(refusal);
    }
    if attached.iter().any(|item| attachments::is_scanned(&item.id)) {
        let scan = session.features.get(Feature::AttachmentSecrets);
        if let Some(refusal) = crate::features::refusal(Feature::AttachmentSecrets, scan) {
            return Err(refusal);
        }
    }
    Ok(())
}

/// A message's attachments copied into the thread's folder, with an engine that takes them.
fn placed(
    session: &crate::engine::Session,
    store: &attachments::Store,
    attached: &[AttachmentRef],
    thread: Uuid,
) -> Result<Placed, Failure> {
    attachments_allowed(session, attached)?;
    let paths = store.place(attached, thread)?;
    let approved = paths
        .iter()
        .zip(attached)
        .filter(|(_, item)| item.approved)
        .map(|(path, _)| path.clone())
        .collect();
    Ok(Placed { paths, approved })
}

/// What the engine's scanner finds in a draft's text files before the message goes: the file, the kind and the line
/// of each finding, never what was found. None when nothing attached is text.
#[tauri::command]
pub async fn attachment_check(
    state: State<'_, AppState>,
    store: State<'_, Arc<attachments::Store>>,
    attachments: Vec<AttachmentRef>,
) -> Result<Vec<attachments::Secret>, Failure> {
    let scanned: Vec<AttachmentRef> = attachments.into_iter().filter(|item| attachments::is_scanned(&item.id)).collect();
    if scanned.is_empty() {
        return Ok(Vec::new());
    }
    let session = state.engine.session().await?;
    attachments_allowed(&session, &scanned)?;
    let paths = store.draft_paths(&scanned)?;
    let answer = session.request("attachments.check", json!({ "paths": paths }), QUICK).await?;
    Ok(attachments::secrets_from(answer.get("secrets")))
}

#[tauri::command]
pub async fn thread_stop(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    let answer = state.engine.request("thread.stop", json!({ "thread": thread }), QUICK).await?;
    // The dev server it started goes too, without the person waiting for it.
    if let Ok(session) = state.engine.session().await {
        tauri::async_runtime::spawn(async move { session.agent_stopped(thread).await });
    }
    Ok(answer)
}

#[tauri::command]
pub async fn thread_diff(state: State<'_, AppState>, thread: Uuid) -> Result<Value, Failure> {
    state.engine.request("thread.diff", json!({ "thread": thread }), QUICK).await
}

#[tauri::command]
pub async fn thread_file_diff(state: State<'_, AppState>, thread: Uuid, path: String) -> Result<Value, Failure> {
    let path = change_path(&path)?;
    state
        .engine
        .request("thread.fileDiff", json!({ "thread": thread, "path": path }), QUICK)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every id a model menu offers can start a request, not only be switched to later.
    #[test]
    fn a_request_starts_with_every_shape_of_model_id_the_menus_offer() {
        for id in [
            "deepseek/deepseek-flash",
            "opencode/big-pickle",
            "claude-opus-5-6[1m]",
            "gpt-6.3-astra",
        ] {
            assert_eq!(model_word(id).unwrap(), id);
            assert_eq!(
                crate::agents::configure_params(Uuid::new_v4(), Some(id), &Default::default()).unwrap()["model"],
                id
            );
        }
        for id in ["", "a/b/c", "opus; rm", "../../x", "deepseek flash"] {
            assert_eq!(model_word(id).unwrap_err().reason, "invalidInput", "{id}");
        }
    }

    /// A session whose engine says `capabilities`; nothing is ever sent to it here.
    fn session(capabilities: Value) -> crate::engine::Session {
        let (client, _server) = tokio::io::duplex(1024);
        let (reader, writer) = tokio::io::split(client);
        let connection = crate::rpc::Connection::new(reader, writer, Arc::new(|_, _| {}));
        crate::engine::Session::new(connection, &json!({ "capabilities": capabilities }), Default::default())
    }

    #[tokio::test]
    async fn attachments_are_placed_for_an_engine_that_takes_them_and_refused_before_anything_else() {
        let root = std::env::temp_dir().join(format!("vix-placed-{}", Uuid::new_v4()));
        let store = attachments::Store::new(root.join("Attachments"));
        let draft = Uuid::new_v4();
        let thread = Uuid::new_v4();
        let shot = store.add(draft, "shot.png", b"\x89PNG\r\n\x1a\n").unwrap();
        let refs = [AttachmentRef {
            draft,
            id: shot.id.clone(),
            approved: false,
        }];

        // An engine without `attachmentsV1` would drop them: refused, and nothing is copied.
        let older = session(json!(["threadsV1"]));
        assert_eq!(placed(&older, &store, &refs, thread).unwrap_err().reason, "protocolMismatch");
        assert!(!store.thread_folder(thread).exists());

        // The engine gets the copies' absolute paths in the thread's folder, never the draft's.
        let current = session(json!(["threadsV1", "attachmentsV1"]));
        let paths = placed(&current, &store, &refs, thread).unwrap().paths;
        assert_eq!(paths, [store.thread_folder(thread).join(&shot.id).to_string_lossy().into_owned()]);
        let _ = std::fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn text_files_go_only_to_an_engine_that_reads_them_and_sent_anyway_is_passed_on() {
        let root = std::env::temp_dir().join(format!("vix-scanned-{}", Uuid::new_v4()));
        let store = attachments::Store::new(root.join("Attachments"));
        let draft = Uuid::new_v4();
        let thread = Uuid::new_v4();
        let shot = store.add(draft, "shot.png", b"\x89PNG\r\n\x1a\n").unwrap();
        let paper = store.add(draft, "paper.pdf", b"%PDF-1.7").unwrap();
        let notes = store.add(draft, "notes.md", b"# Notes").unwrap();
        let item = |id: &str, approved: bool| AttachmentRef {
            draft,
            id: id.into(),
            approved,
        };

        // An engine that takes attachments but doesn't read them: pictures and PDFs go, a text file doesn't.
        let older = session(json!(["threadsV1", "attachmentsV1"]));
        assert!(placed(&older, &store, &[item(&shot.id, false), item(&paper.id, false)], thread).is_ok());
        let refused = placed(&older, &store, &[item(&notes.id, false)], Uuid::new_v4()).unwrap_err();
        assert_eq!(
            (refused.reason.as_str(), refused.message.as_str()),
            (
                "protocolMismatch",
                "Update the engine to attach text files. Pictures and PDFs can go now."
            )
        );

        // One that reads them: every file goes, and the ones sent anyway are named again as approved.
        let current = session(json!(["threadsV1", "attachmentsV1", "attachmentSecretsV1"]));
        let refs = [item(&shot.id, false), item(&notes.id, true)];
        let placed = placed(&current, &store, &refs, thread).unwrap();
        let folder = store.thread_folder(thread);
        assert_eq!(placed.approved, [folder.join(&notes.id).to_string_lossy().into_owned()]);
        let mut params = json!({ "thread": thread });
        attach(&mut params, placed);
        assert_eq!(params["attachments"].as_array().unwrap().len(), 2);
        assert_eq!(params["attachmentsApproved"].as_array().unwrap().len(), 1);
        let mut none = json!({});
        attach(
            &mut none,
            Placed {
                paths: vec!["a".into()],
                approved: vec![],
            },
        );
        assert!(none.get("attachmentsApproved").is_none());

        // The scanner's reads are the draft's copies, checked like a send's.
        let drafts = store.draft_paths(&[item(&notes.id, false)]).unwrap();
        assert!(std::path::Path::new(&drafts[0]).ends_with(format!("drafts/{draft}/{}", notes.id)));
        assert_eq!(
            store.draft_paths(&[item("gone-12345678.md", false)]).unwrap_err().reason,
            "attachmentMissing"
        );
        assert!(store.draft_paths(&[item("../x.md", false)]).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn an_override_is_one_of_four_words_and_a_start_names_its_agent() {
        assert_eq!(override_value("follow").unwrap(), None);
        assert_eq!(override_value("alwaysAsk").unwrap(), Some(Override::AlwaysAsk));
        assert_eq!(override_value("auto").unwrap(), Some(Override::Auto));
        assert_eq!(override_value("bypassPermissions").unwrap(), Some(Override::BypassPermissions));
        for refused in ["bypass", "", "Auto", "follow "] {
            assert!(override_value(refused).is_err(), "{refused}");
        }
        assert_eq!(start_agent(None), "claudeCode");
        assert_eq!(start_agent(Some(" ")), "claudeCode");
        assert_eq!(start_agent(Some("codex")), "codex");
    }

    fn project() -> Project {
        Project {
            id: Uuid::new_v4(),
            name: "acme".into(),
            root: "/work/acme".into(),
        }
    }

    #[test]
    fn a_start_takes_the_root_from_the_registry_and_checks_the_rest() {
        let project = project();
        let thread = Uuid::new_v4();
        let params = start_params(&project, thread, "  Add tests for the filters  ", "auto", Some("auto"), &[], None).unwrap();
        assert_eq!(params["project"]["root"], "/work/acme");
        assert_eq!(params["instruction"], "Add tests for the filters");
        assert_eq!(params["model"], Value::Null);
        assert_eq!(
            start_params(&project, thread, "Do it", "auto", Some("claude-sonnet-5-5"), &[], None).unwrap()["model"],
            "claude-sonnet-5-5"
        );
        assert_eq!(
            start_params(&project, thread, "   ", "auto", None, &[], None).unwrap_err().reason,
            "invalidInput"
        );
        assert_eq!(
            start_params(&project, thread, "Do it", "yolo", None, &[], None).unwrap_err().reason,
            "invalidInput"
        );
        assert_eq!(
            start_params(&project, thread, "Do it", "auto", Some("$(id)"), &[], None)
                .unwrap_err()
                .reason,
            "invalidInput"
        );
        assert_eq!(
            start_params(&project, thread, &"x".repeat(20_001), "auto", None, &[], None)
                .unwrap_err()
                .reason,
            "invalidInput"
        );
    }

    #[test]
    fn optional_agent_names_cannot_inject_commit_trailers() {
        let start = |name| start_params(&project(), Uuid::new_v4(), "Do it", "auto", None, &[], name);
        assert!(start(None).unwrap().get("agentName").is_none());
        assert_eq!(start(Some(" Dialog ")).unwrap()["agentName"], "Dialog");
        for invalid in ["  ", "Dialog\nTrailer: fake", "x\r", &"a".repeat(121)] {
            assert!(start(Some(invalid)).is_err());
        }
    }

    #[test]
    fn starts_preserve_plan_order_and_reject_invalid_upstreams() {
        let thread = Uuid::new_v4();
        let start = |after: &[Uuid]| start_params(&project(), thread, "Do it", "auto", None, after, None);
        let most = crate::engine::REQUEST_LANES - 1;
        let ids: Vec<_> = (0..=most).map(|_| Uuid::new_v4()).collect();
        assert!(start(&[]).unwrap().get("after").is_none());
        assert_eq!(start(&ids[..most]).unwrap()["after"], json!(ids[..most]));
        for invalid in [&ids[..], &[thread], &[ids[0], ids[0]]] {
            assert_eq!(start(invalid).unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn a_start_settles_only_after_other_lanes_and_with_an_engine_that_does() {
        use crate::features::Availability::{Available, Engine};
        let after = json!({"after":[Uuid::new_v4()]});
        let settled = |settle, mut params: Value, engine| settle_param(&mut params, settle, engine).map(|_| params);
        assert_eq!(settled(true, after.clone(), Available).unwrap()["settle"], true);
        for engine in [Available, Engine] {
            assert_eq!(settled(false, after.clone(), engine).unwrap(), after);
        }
        assert_eq!(settled(true, after, Engine).unwrap_err().reason, "protocolMismatch");
        assert_eq!(settled(true, json!({}), Available).unwrap_err().reason, "invalidInput");
    }

    #[test]
    fn a_start_says_a_plan_was_asked_for_or_approved_only_to_an_engine_that_hears_it() {
        use crate::features::Availability::{Available, Engine};
        let said = |first, approved, engine| {
            let mut params = json!({});
            plan_params(&mut params, first, approved, engine);
            params
        };
        assert_eq!(said(true, false, Available), json!({"planFirst": true}));
        assert_eq!(said(false, true, Available), json!({"planApproved": true}));
        assert_eq!(said(false, false, Available), json!({"planFirst": false}));
        assert_eq!(said(true, true, Engine), json!({}));
    }

    #[test]
    fn turns_and_a_messages_id_go_only_to_an_engine_that_knows_them() {
        use crate::features::Availability::{Available, Engine};
        let turns = |turns, engine| {
            let mut params = json!({});
            turns_param(&mut params, turns, engine).map(|()| params)
        };
        assert_eq!(turns(None, Available).unwrap(), json!({}));
        for most in [1, MAX_TURNS] {
            assert_eq!(turns(Some(most), Available).unwrap(), json!({ "maxTurns": most }));
            assert_eq!(turns(Some(most), Engine).unwrap(), json!({}));
        }
        for refused in [0, MAX_TURNS + 1] {
            assert_eq!(turns(Some(refused), Available).unwrap_err().reason, "invalidInput");
        }

        let (thread, message) = (Uuid::new_v4(), Uuid::new_v4());
        let plain = json!({ "thread": thread, "text": "Go on" });
        assert_eq!(steer_params(thread, " Go on ", None, Available).unwrap(), plain);
        assert_eq!(steer_params(thread, "Go on", Some(message), Engine).unwrap(), plain);
        // The engine keeps ids in lowercase, as they are written here.
        let sent = steer_params(thread, "Go on", Some(message), Available).unwrap();
        assert_eq!(sent["message"], message.to_string().to_lowercase());
        for refused in [" ", &"x".repeat(4_001)] {
            assert_eq!(steer_params(thread, refused, None, Available).unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn approving_names_the_plan_and_its_answers() {
        use crate::features::Availability::{Available, Engine};
        let thread = Uuid::new_v4();
        let answers = |answer: &str| {
            [PlanAnswer {
                question: "Which currency?".into(),
                answer: answer.into(),
            }]
        };
        assert_eq!(
            approve_params(thread, Some("a1b2"), &answers(" Euros "), Available).unwrap(),
            json!({"thread": thread, "plan": "a1b2", "answers": [{"question": "Which currency?", "answer": "Euros"}]})
        );
        // An older engine approves what it shows, as before; it can't take answers.
        assert_eq!(
            approve_params(thread, Some("a1b2"), &[], Engine).unwrap(),
            json!({"thread": thread})
        );
        assert_eq!(
            approve_params(thread, None, &answers("Euros"), Engine).unwrap_err().reason,
            "protocolMismatch"
        );
        for refused in [
            approve_params(thread, Some("../x"), &[], Available),
            approve_params(thread, None, &answers(" "), Available),
        ] {
            assert_eq!(refused.unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn diff_paths_stay_inside_the_change() {
        assert_eq!(change_path("src/charts/Chart.tsx").unwrap(), "src/charts/Chart.tsx");
        for path in [
            "/etc/passwd",
            "../outside.txt",
            "src/../../x",
            "C:\\Windows",
            "",
            "\\\\server\\share",
        ] {
            assert_eq!(change_path(path).unwrap_err().reason, "invalidInput", "{path}");
        }
    }

    #[test]
    fn plan_request_uses_project_name_and_never_sends_its_local_root() {
        let project = project();
        let envelope = backend::prepare_ai_request(
            backend::PLAN_FEATURE,
            Uuid::new_v4(),
            "Add tests for the filters",
            &backend::PlanContextInput::default(),
            &project.name,
        )
        .unwrap();
        let serialized = envelope.to_string();
        assert_eq!(envelope["context"]["title"], "acme");
        assert!(!serialized.contains("/work/acme"));
    }
}
