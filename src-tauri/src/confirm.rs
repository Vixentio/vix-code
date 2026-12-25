//! Native confirmations: the one kind of consent page script can't give, because Rust shows the dialog and only the
//! person can answer it (`docs/security-notes.md`). Everything a dialog shows is checked here first, so text from a
//! repository or the server can't hide what is being allowed.
//!
//! On screen the mode `bypassPermissions` is called Never ask (the owner's decision of 2026-12-21).
//!
//! What asks, and how often, is the owner's decision of 2026-12-18 (`docs/security-notes.md` › Native confirmations).
//! Each question here is asked once and then remembered in the settings file (`Projects::remember`): turning hosting
//! on, for each account on this computer; per team, a hosting policy that accepts requests without asking, one that
//! adds Bypass Permissions, and letting more people ask this computer; and the first local lane in Bypass Permissions
//! for each project. Run without asking (the owner's request of 2026-12-19) asks each time it is turned on, never when
//! it's turned off, and while it's on it stands in for the per-project Bypass question for the projects and agents
//! that follow it. Making Never ask a project's own default asks each time it is set. Narrowing or turning something off
//! never asks. The safe choice is the default button, and a declined dialog changes nothing and remembers nothing
//! (`declined`). Only this module remembers an answer, and only
//! after the dialog returned the allow button.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::pin::Pin;

use uuid::Uuid;

use crate::failure::Failure;
use crate::host::{Acceptance, HostPolicy, Mode};
use crate::projects::{Override, OverrideTarget, Projects, Remembered, TeamGrant};

/// Characters that draw nothing, or reorder or disguise what follows: format and bidi controls, zero-width marks,
/// variation selectors, fillers and tags.
fn invisible(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'
            | '\u{1160}'
            | '\u{17B4}'
            | '\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFB}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0000}'..='\u{E0FFF}'
    )
}

/// True when `text` is one line that a dialog shows exactly as it is: no control characters, no line breaks or other
/// whitespace than a plain space, nothing invisible, and at most `limit` characters.
pub(crate) fn shown_whole(text: &str, limit: usize) -> bool {
    text.chars().count() <= limit
        && text
            .chars()
            .all(|c| !c.is_control() && !invisible(c) && (c == ' ' || !c.is_whitespace()))
}

/// A name for a dialog: one line, invisible characters dropped, bounded. For names only (a person's, a team's, a
/// folder's), never for something the person is asked to allow.
pub(crate) fn display_name(text: &str, limit: usize) -> String {
    let flat: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|&c| !c.is_control() && !invisible(c))
        .collect();
    let flat = flat.split(' ').filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= limit {
        flat
    } else {
        let mut cut: String = flat.chars().take(limit.saturating_sub(1)).collect();
        cut.push('…');
        cut
    }
}

/// What a native dialog asks. `allow` labels the button that says yes; the other button, the default, is Cancel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Question {
    pub title: String,
    pub message: String,
    pub allow: String,
}

pub(crate) type Answer = Pin<Box<dyn Future<Output = bool> + Send>>;

/// Shows a question natively and says whether the person chose `allow`. Tests use a fake.
pub(crate) trait Confirmer: Send + Sync {
    fn ask(&self, question: Question) -> Answer;
}

/// The real dialog. The safe choice comes first, so it's the default button (Return); only a press of the `allow`
/// button says yes, and closing the dialog says no.
pub(crate) struct Native(pub tauri::AppHandle);

impl Confirmer for Native {
    fn ask(&self, question: Question) -> Answer {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
        let (tx, rx) = tokio::sync::oneshot::channel();
        let allow = question.allow.clone();
        let mut dialog = self
            .0
            .dialog()
            .message(question.message)
            .title(question.title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(CANCEL.into(), question.allow));
        // A sheet on the app's own window, so the question is where the person just acted and never behind another app.
        if let Some(window) = crate::tray::question_window(&self.0) {
            dialog = dialog.parent(&window);
        }
        dialog.show_with_result(move |result| {
            let _ = tx.send(matches!(result, MessageDialogResult::Custom(label) if label == allow));
        });
        Box::pin(async move { rx.await.unwrap_or(false) })
    }
}

const CANCEL: &str = "Cancel";

/// The answer when the person said no: nothing changed, and the app shows nothing for it.
pub(crate) fn declined() -> Failure {
    Failure::new("declined", "Nothing was changed.")
}

/// The app's confirmations: the native dialog. What the person already allowed lives in the settings file.
pub struct Confirmations {
    confirmer: Box<dyn Confirmer>,
    /// Held across the check, the dialog and the write of Run without asking and its overrides: a second call made
    /// while a dialog is open (by page script) waits, and then sees what the first one wrote.
    run_without_asking: tokio::sync::Mutex<()>,
}

impl Confirmations {
    pub(crate) fn new(confirmer: Box<dyn Confirmer>) -> Self {
        Confirmations {
            confirmer,
            run_without_asking: tokio::sync::Mutex::new(()),
        }
    }

    /// Asks `question` when there is one; nothing to ask is a yes.
    pub(crate) async fn require(&self, question: Option<Question>) -> Result<(), Failure> {
        let Some(question) = question else { return Ok(()) };
        if self.confirmer.ask(question).await {
            Ok(())
        } else {
            Err(declined())
        }
    }

    /// Asks `question` unless the person already allowed everything in `remembered`; a yes remembers each of them.
    /// With nothing to remember (no account to remember it for) it asks every time.
    pub(crate) async fn once(&self, projects: &Projects, remembered: &[Remembered], question: Option<Question>) -> Result<(), Failure> {
        let Some(question) = question else { return Ok(()) };
        if !remembered.is_empty() && remembered.iter().all(|&what| projects.remembers(what)) {
            return Ok(());
        }
        self.require(Some(question)).await?;
        for &what in remembered {
            // A project removed while the dialog was up keeps nothing; the action itself was allowed.
            let _ = projects.remember(what);
        }
        Ok(())
    }

    /// The first local lane in Bypass Permissions for a project asks; once allowed, never again for that project.
    /// While Run without asking is on, its own yes stands in for this question for the projects and agents (`agent`,
    /// the engine's id) that follow it.
    pub(crate) async fn bypass(&self, projects: &Projects, project: Uuid, name: &str, agent: &str) -> Result<(), Failure> {
        if projects.runs_without_asking(project, agent) {
            return Ok(());
        }
        self.bypass_asked(projects, project, name).await
    }

    /// The per-project question whatever Run without asking says: a team request keeps its own rules.
    pub(crate) async fn bypass_asked(&self, projects: &Projects, project: Uuid, name: &str) -> Result<(), Failure> {
        self.once(projects, &[Remembered::LocalBypass { project }], Some(bypass_question(name)))
            .await
    }

    /// A request on another machine in Never ask (`remote.rs`): asks each time. Nothing is remembered, since what is
    /// remembered here belongs to this computer's projects.
    pub(crate) async fn bypass_there(&self, project: &str, host: &str) -> Result<(), Failure> {
        self.require(Some(bypass_there_question(project, host)))
            .await
            .map_err(bypass_declined)
    }

    /// Run without asking: turning it on asks natively each time it goes from off to on (a yes is never remembered, so
    /// page script can't turn it back on after the person turned it off); turning it off never asks.
    pub(crate) async fn set_run_without_asking(&self, projects: &Projects, on: bool) -> Result<(), Failure> {
        let _held = self.run_without_asking.lock().await;
        if on && !projects.run_without_asking().on {
            self.require(Some(run_without_asking_question())).await?;
        }
        projects.set_run_without_asking(on)
    }

    /// A project's or an agent's own default. One that asks more is set without a question. Never ask, a project's only,
    /// asks natively each time it is set (never remembered as a setting, so page script can't set it again after the
    /// person took it back), and its yes also answers the project's own question for good. Letting one that asks follow
    /// the switch again widens it (now, or the next time the switch is turned on, whose question promises that projects
    /// and agents set to ask keep asking), so that asks too. `name` is what the dialog calls it (the registry's project name, or Rust's own agent name).
    pub(crate) async fn set_override(
        &self,
        projects: &Projects,
        target: &OverrideTarget,
        value: Option<Override>,
        name: &str,
    ) -> Result<(), Failure> {
        let _held = self.run_without_asking.lock().await;
        let switch = projects.run_without_asking();
        let current = match target {
            OverrideTarget::Project(id) => switch.projects.get(id),
            OverrideTarget::Agent(agent) => switch.agents.get(agent),
        }
        .copied();
        match (value, target) {
            (None, _) if current.is_some_and(|current| current != Override::BypassPermissions) => {
                self.require(Some(follow_question(target, name))).await?;
            }
            (Some(Override::BypassPermissions), OverrideTarget::Project(project)) if current != value => {
                self.require(Some(never_ask_question(name))).await?;
                projects.set_override(target, value)?;
                return projects.remember(Remembered::LocalBypass { project: *project });
            }
            _ => {}
        }
        projects.set_override(target, value)
    }
}

/// Turning hosting on for `account` (None: nobody signed in, so nothing is remembered).
pub(crate) fn hosting_remembered(account: Option<Uuid>) -> Vec<Remembered> {
    account.map(|account| Remembered::Hosting { account }).into_iter().collect()
}

/// A team's grants as remembered for `account` (None: nothing is remembered).
pub(crate) fn team_remembered(account: Option<Uuid>, team: Uuid, grants: &[TeamGrant]) -> Vec<Remembered> {
    let Some(account) = account else { return Vec::new() };
    grants.iter().map(|&grant| Remembered::Team { account, team, grant }).collect()
}

/// Which of the team's grants the person already allowed for `account`.
pub(crate) fn team_known(projects: &Projects, account: Option<Uuid>, team: Uuid) -> Vec<TeamGrant> {
    let all = [TeamGrant::AcceptWithoutAsking, TeamGrant::HostedBypass, TeamGrant::WhoMayAsk];
    all.into_iter()
        .filter(|&grant| {
            team_remembered(account, team, &[grant])
                .first()
                .is_some_and(|&what| projects.remembers(what))
        })
        .collect()
}

/// What `thread_start` and its kin answer when the person said no to Bypass Permissions.
pub(crate) fn bypass_declined(failure: Failure) -> Failure {
    if failure.reason == "declined" {
        Failure::new("declined", "Never ask wasn't confirmed, so the agent didn't start.")
    } else {
        failure
    }
}

/// More words for a lane that runs in Bypass Permissions (a follow-up, a resume, an approved plan) start its agent as
/// much as `thread_start` does, so the same once-per-project question is asked, unless the project was already
/// allowed, before the engine hears anything.
pub(crate) async fn bypass_lane(
    session: &crate::engine::Session,
    projects: &crate::projects::Projects,
    confirmations: &Confirmations,
    thread: Uuid,
) -> Result<(), Failure> {
    let Some((project, recorded)) = session.bypass_lane(thread).await? else {
        return Ok(());
    };
    let name = projects.get(project).await.map(|project| project.name).unwrap_or(recorded);
    // A team's lane asks as its start did: Run without asking never covers a team's request, after a restart too.
    if session.team_lane(thread).await {
        return confirmations.bypass_asked(projects, project, &name).await.map_err(bypass_declined);
    }
    // A lane whose agent this session doesn't know is taken for one with its own setting: it asks as before.
    let agent = session.agent_of(thread).await.unwrap_or_default();
    confirmations
        .bypass(projects, project, &name, &agent)
        .await
        .map_err(bypass_declined)
}

fn computer() -> &'static str {
    if cfg!(target_os = "macos") {
        "this Mac"
    } else {
        "this computer"
    }
}

/// Names for a dialog, at most a few, then how many more.
fn names(list: &[String]) -> String {
    const SHOWN: usize = 6;
    let shown: Vec<&str> = list.iter().take(SHOWN).map(String::as_str).collect();
    let more = list.len().saturating_sub(SHOWN);
    match (shown.as_slice(), more) {
        ([], _) => "no one".into(),
        ([one], 0) => (*one).into(),
        (_, 0) => format!("{} and {}", shown[..shown.len() - 1].join(", "), shown[shown.len() - 1]),
        (_, 1) => format!("{} and 1 more person", shown.join(", ")),
        (_, n) => format!("{} and {n} more people", shown.join(", ")),
    }
}

/// The team as a dialog names it, and its members' names by id. Both come from the server, never the webview.
#[derive(Clone, Debug, Default)]
pub(crate) struct Team {
    pub title: Option<String>,
    pub members: HashMap<Uuid, String>,
}

impl Team {
    fn title(&self) -> String {
        self.title
            .as_deref()
            .map(|title| display_name(title, 80))
            .filter(|title| !title.is_empty())
            .unwrap_or_else(|| "this team".into())
    }

    fn people(&self, ids: &[Uuid]) -> String {
        let known: Vec<String> = ids
            .iter()
            .filter_map(|id| self.members.get(id))
            .map(|name| display_name(name, 60))
            .filter(|name| !name.is_empty())
            .collect();
        let unknown = ids.len() - known.len();
        match (known.is_empty(), unknown) {
            (_, 0) => names(&known),
            (true, 1) => "1 person".into(),
            (true, n) => format!("{n} people"),
            (false, 1) => format!("{} and 1 other person", names(&known)),
            (false, n) => format!("{} and {n} other people", names(&known)),
        }
    }
}

/// Turning hosting on asks; turning it off, or changing only the lid preference while it's on, doesn't.
pub(crate) fn sharing_question(sharing_now: bool, enabled: bool) -> Option<Question> {
    (enabled && !sharing_now).then(|| Question {
        title: format!("Host your teams' work on {}?", computer()),
        message: format!(
            "Teammates your hosting rules allow can ask {} to run agents in your projects, as you, with your own sign-ins. \
             Each team's rules decide who may ask and which requests start without asking you. You can turn hosting off at any time. \
             Vix Code asks this once for your account on {}.",
            computer(),
            computer()
        ),
        allow: "Turn on hosting".into(),
    })
}

fn rank(acceptance: &Acceptance) -> u8 {
    match acceptance {
        Acceptance::Ask => 0,
        Acceptance::People => 1,
        Acceptance::Editors => 2,
    }
}

/// A hosting policy that accepts more people without asking, or adds Bypass Permissions, asks. With no saved policy
/// the comparison is with the strictest one (ask each time, no Bypass). Everything else, narrowing included, doesn't.
/// A widening the person already allowed for this team (`known`) isn't asked again: once accepting without asking was
/// allowed, later changes to who is accepted don't ask. Answers the question and the grants a yes allows.
pub(crate) fn policy_question(
    old: Option<&HostPolicy>,
    new: &HostPolicy,
    team: &Team,
    known: &[TeamGrant],
) -> Option<(Question, Vec<TeamGrant>)> {
    let (old_rank, old_people, old_bypass) = match old {
        Some(old) => (
            rank(&old.acceptance),
            if old.acceptance == Acceptance::People {
                old.people.iter().map(|p| p.id).collect()
            } else {
                BTreeSet::new()
            },
            old.modes.contains(&Mode::BypassPermissions),
        ),
        None => (0, BTreeSet::new(), false),
    };
    let title = team.title();
    let here = computer();
    let mut lines = Vec::new();
    let mut headline = None;
    let mut grants = Vec::new();
    let accept_known = known.contains(&TeamGrant::AcceptWithoutAsking);
    if accept_known {
        // Already allowed: no line about who is accepted.
    } else if new.acceptance == Acceptance::Editors && old_rank < 2 {
        headline = Some(format!("Let every editor of {title} run agents on {here} without asking?"));
        grants.push(TeamGrant::AcceptWithoutAsking);
        lines.push(format!(
            "Every editor of {title} can start agents on {here} without asking you, as you."
        ));
    } else if new.acceptance == Acceptance::People {
        // From every editor to chosen people only narrows; from chosen people, only the new ones are added.
        let added: Vec<Uuid> = match old_rank {
            0 => new.people.iter().map(|p| p.id).collect(),
            1 => new.people.iter().map(|p| p.id).filter(|id| !old_people.contains(id)).collect(),
            _ => Vec::new(),
        };
        if !added.is_empty() {
            grants.push(TeamGrant::AcceptWithoutAsking);
            let who = team.people(&added);
            headline = Some(format!("Let {who} run agents on {here} without asking?"));
            lines.push(format!("{who} of {title} can start agents on {here} without asking you, as you."));
        }
    }
    if new.modes.contains(&Mode::BypassPermissions) && !old_bypass && !known.contains(&TeamGrant::HostedBypass) {
        grants.push(TeamGrant::HostedBypass);
        headline.get_or_insert_with(|| format!("Let requests from {title} run in Never ask on {here}?"));
        lines.push(format!(
            "Requests may run in Never ask: agents edit files and run commands without asking. {STILL_REFUSED}"
        ));
    }
    let title = headline?;
    lines.push("You can change this in Settings, Hosting. Vix Code asks this once for each team.".into());
    Some((
        Question {
            title,
            message: lines.join("\n\n"),
            allow: "Allow".into(),
        },
        grants,
    ))
}

/// Who may ask this computer (`hostSharingSet`): every editor, or only the people chosen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Access {
    pub limited: bool,
    pub people: Vec<Uuid>,
}

/// Parses `sharing` `hostSharingRead` (`{ hostSharing: { limited, people: [{ user }] } }`). None when it isn't that.
pub(crate) fn parse_access(answer: &serde_json::Value) -> Option<Access> {
    let data = answer.get("hostSharing").unwrap_or(answer);
    let limited = data["limited"]
        .as_bool()
        .or_else(|| data["everyone"].as_bool().map(|everyone| !everyone))?;
    let mut people = Vec::new();
    for entry in data["people"].as_array()?.iter().take(1000) {
        let id: Uuid = entry.as_str().or_else(|| entry["user"].as_str())?.parse().ok()?;
        if !people.contains(&id) {
            people.push(id);
        }
    }
    Some(Access { limited, people })
}

/// Letting every editor ask, or adding people to the chosen ones, asks. Removing people or limiting doesn't.
pub(crate) fn access_question(old: &Access, new: &Access, team: &Team) -> Option<Question> {
    let title = team.title();
    let here = computer();
    let headline = if old.limited && !new.limited {
        format!("Let every editor of {title} ask {here} to run agents?")
    } else if new.limited {
        let added: Vec<Uuid> = new
            .people
            .iter()
            .copied()
            .filter(|id| old.limited && !old.people.contains(id))
            .collect();
        if added.is_empty() {
            return None;
        }
        format!("Let {} ask {here} to run agents?", team.people(&added))
    } else {
        return None;
    };
    Some(Question {
        title: headline,
        message: format!(
            "They can send requests for {title}'s projects to {here}. Whether a request starts without asking you depends on your rules in Settings, Hosting. Vix Code asks this once for each team."
        ),
        allow: "Allow".into(),
    })
}

/// What holds in every mode, said in each of these questions.
const STILL_REFUSED: &str = "What is never allowed, such as pushing code or deleting whole folders, is still refused.";

/// What Never ask leaves unasked that a person might not expect.
const ALSO_UNASKED: &str = "Possible secrets are taken out of your words, not out of pictures or attachments. \
    Once you trust a project’s file, starting its dev server or setup doesn’t ask either, even after an agent changed the scripts.";

fn project_name(name: &str) -> String {
    Some(display_name(name, 80))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "this project".into())
}

pub(crate) fn bypass_question(project: &str) -> Question {
    let project = project_name(project);
    Question {
        title: format!("Let agents in {project} never ask?"),
        message: format!(
            "Agents in {project} edit files and run commands in their copy of the project without asking you. {STILL_REFUSED} {ALSO_UNASKED} Vix Code asks once per project."
        ),
        allow: "Never ask".into(),
    }
}

fn bypass_there_question(project: &str, host: &str) -> Question {
    let project = project_name(project);
    Question {
        title: format!("Let this agent on {host} never ask?"),
        message: format!(
            "It edits files and runs commands in its copy of {project} on {host} without asking you. {STILL_REFUSED} Vix Code asks each time."
        ),
        allow: "Never ask".into(),
    }
}

/// Making Never ask a project's own default for new requests.
fn never_ask_question(project: &str) -> Question {
    let project = project_name(project);
    Question {
        title: format!("Never ask in {project}?"),
        message: format!(
            "New requests in {project} start in Never ask: agents edit files and run commands in their copy of the project without asking you. \
             {STILL_REFUSED} {ALSO_UNASKED} You can change this in Settings, Projects."
        ),
        allow: "Never ask".into(),
    }
}

/// Starting a lane's dev server when that would run what the project doesn't have (the engine's `startNeedsYou`): why,
/// and every command and script, one to a line. Characters that hide or reorder text are shown as "\u{FFFD}".
pub(crate) fn start_question(failure: &Failure) -> Question {
    let shown = |text: &str| -> String {
        text.chars()
            .map(|c| if c.is_control() || invisible(c) { '\u{FFFD}' } else { c })
            .collect()
    };
    let lines: Vec<String> = failure.lines.iter().map(|line| shown(line)).collect();
    Question {
        title: "Start this lane’s dev server?".into(),
        message: format!(
            "{} This lane’s agent works without asking, so it may have changed what runs.\n\n{}",
            shown(&failure.message),
            lines.join("\n")
        ),
        allow: "Start".into(),
    }
}

/// Turning Run without asking on.
pub(crate) fn run_without_asking_question() -> Question {
    let here = computer();
    Question {
        title: format!("Never ask on {here}?"),
        message: format!(
            "New requests on {here} start in Never ask: agents edit files and run commands in their copy of the project without asking you. \
             {STILL_REFUSED} {ALSO_UNASKED} \
             Projects and agents you set to ask keep asking, and requests from your teams keep their own rules. \
             You can turn this off in Settings, Agents."
        ),
        allow: "Never ask".into(),
    }
}

/// A team project's switch "Show agents' changes to reviewers", as `agentChangeSettings` answers it: the team project's
/// id, whether it's on, and whether this person may turn it (the team's owner). None for anything else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ChangesSwitch {
    pub project: Uuid,
    pub visible: bool,
    pub can_set: bool,
}

pub(crate) fn changes_switch(answer: &serde_json::Value) -> Option<ChangesSwitch> {
    let settings = answer.get("settings")?;
    Some(ChangesSwitch {
        project: settings.get("project")?.as_str()?.parse().ok()?,
        visible: settings.get("visible")?.as_bool()?,
        can_set: settings.get("canSet")?.as_bool()?,
    })
}

/// The team's owner gives a team project its repository's new address (`team_folders.rs`).
pub(crate) fn moved_question(project: &str, repository: &str) -> Question {
    Question {
        title: format!("Use {} for {}?", display_name(repository, 200), display_name(project, 80)),
        message: "Your team's requests for this project then run in folders cloned from this address, on your computer and on \
                  teammates' that host. Teammates whose folder still has the old address need to update it or clone again."
            .into(),
        allow: "Use this address".into(),
    }
}

/// Turning "Show agents' changes to reviewers" on for a team project: code leaves this computer (and the cloud's
/// sandboxes) for the team's reviewers, so it asks each time it goes from off to on, and a yes is never remembered.
/// Turning it off stays on the web (it deletes what reviewers can read).
pub(crate) fn changes_question(team: &Team) -> Question {
    let team = team.title();
    Question {
        title: format!("Show agents' changes to {team}'s reviewers?"),
        message: format!(
            "When an agent finishes in this project, on a teammate's computer or in the cloud, {team}'s owner, editors and commenters \
             who can see the request can read its change: the names of the files it changed and their diffs, and the lines each \
             edit changed. Sensitive files, files that may hold a secret, binary and very large files are shown by name only. \
             Vixentio stores it encrypted until it's published, and for 30 days at most. It isn't end-to-end encrypted. \
             The team's owner can turn this off on the web."
        ),
        allow: "Show changes".into(),
    }
}

/// The name Rust gives an agent in a dialog (the webview's names are never shown).
pub(crate) fn agent_name(agent: &str) -> &'static str {
    match agent {
        "claudeCode" => "Claude Code",
        "codex" => "Codex",
        "gemini" => "Gemini CLI",
        "opencode" => "OpenCode",
        "cursor" => "Cursor",
        _ => crate::terminal_launch::AGENT_PROGRAMS
            .iter()
            .find(|(id, ..)| *id == agent)
            .map_or("this agent", |(.., title)| *title),
    }
}

/// Letting a project or an agent that had its own setting follow Run without asking again.
/// "Agents in Shop" as it reads inside a sentence; an agent's own name stays as it is.
fn lower_first(words: &str) -> String {
    match words.strip_prefix("Agents ") {
        Some(rest) => format!("agents {rest}"),
        None => words.to_string(),
    }
}

fn follow_question(target: &OverrideTarget, name: &str) -> Question {
    let here = computer();
    let (title, who) = match target {
        OverrideTarget::Project(_) => {
            let project = project_name(name);
            (
                format!("Let agents in {project} follow the Never ask switch?"),
                format!("Agents in {project}"),
            )
        }
        OverrideTarget::Agent(_) => {
            let agent = display_name(name, 40);
            (format!("Let {agent} follow the Never ask switch on {here}?"), agent)
        }
    };
    Question {
        title,
        message: format!(
            "Whenever the switch is on, {who_lower} edit files and run commands in their copy of the project without asking you. \
             {STILL_REFUSED} {ALSO_UNASKED}",
            who_lower = lower_first(&who)
        ),
        allow: "Never ask".into(),
    }
}

/// A stand-in for the dialog, for this module's tests and the commands that ask through it.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// Records each question and answers with `yes`.
    struct Fake {
        yes: bool,
        asked: Arc<Mutex<Vec<Question>>>,
    }

    impl Confirmer for Fake {
        fn ask(&self, question: Question) -> Answer {
            self.asked.lock().unwrap().push(question);
            let yes = self.yes;
            Box::pin(async move { yes })
        }
    }

    pub(crate) fn fake(yes: bool) -> (Box<dyn Confirmer>, Arc<Mutex<Vec<Question>>>) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        (Box::new(Fake { yes, asked: asked.clone() }), asked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::PolicyPerson;
    use std::sync::{Arc, Mutex};

    fn confirmations(yes: bool) -> (Confirmations, Arc<Mutex<Vec<Question>>>) {
        let (fake, asked) = testing::fake(yes);
        (Confirmations::new(fake), asked)
    }

    fn policy(acceptance: Acceptance, people: &[Uuid], modes: &[Mode]) -> HostPolicy {
        HostPolicy {
            acceptance,
            // The webview's names are never shown: these say "Mallory" whoever the id is.
            people: people
                .iter()
                .map(|&id| PolicyPerson {
                    id,
                    name: "Mallory".into(),
                })
                .collect(),
            modes: modes.iter().cloned().collect(),
            agent_limit: None,
            hours: None,
            agent: None,
            model: None,
        }
    }

    fn acme(ada: Uuid, jun: Uuid) -> Team {
        Team {
            title: Some("Acme\n".into()),
            members: [(ada, "Ada".to_string()), (jun, "Jun".to_string())].into(),
        }
    }

    #[tokio::test]
    async fn a_question_is_asked_natively_and_a_no_changes_nothing() {
        let (yes, asked) = confirmations(true);
        yes.require(sharing_question(false, true)).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
        let (no, asked) = confirmations(false);
        assert_eq!(no.require(sharing_question(false, true)).await.unwrap_err().reason, "declined");
        assert_eq!(asked.lock().unwrap().len(), 1);
        // Nothing to ask is a yes, and nothing is shown.
        no.require(None).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn the_changes_switch_is_read_only_from_its_whole_answer() {
        let project = Uuid::new_v4();
        let answer = serde_json::json!({"settings": {"project": project, "visible": false, "canSet": true}});
        assert_eq!(
            changes_switch(&answer),
            Some(ChangesSwitch {
                project,
                visible: false,
                can_set: true
            })
        );
        for broken in [
            serde_json::json!({}),
            serde_json::json!({"settings": {"project": "acme", "visible": false, "canSet": true}}),
            serde_json::json!({"settings": {"project": project, "visible": "no", "canSet": true}}),
            serde_json::json!({"settings": {"project": project, "visible": false}}),
        ] {
            assert_eq!(changes_switch(&broken), None, "{broken}");
        }
    }

    #[tokio::test]
    async fn showing_changes_to_reviewers_names_the_team_and_what_they_read() {
        let question = changes_question(&acme(Uuid::new_v4(), Uuid::new_v4()));
        assert_eq!(question.allow, "Show changes");
        assert_eq!(question.title, "Show agents' changes to Acme's reviewers?");
        for words in [
            "owner, editors and commenters",
            "diffs",
            "encrypted",
            "30 days",
            "isn't end-to-end encrypted",
        ] {
            assert!(question.message.contains(words), "{words}");
        }
        assert!(shown_whole(&question.title, 200));
        // A no changes nothing.
        let (no, asked) = confirmations(false);
        assert_eq!(no.require(Some(question)).await.unwrap_err().reason, "declined");
        assert_eq!(asked.lock().unwrap().len(), 1);
    }

    #[test]
    fn only_turning_hosting_on_asks() {
        let question = sharing_question(false, true).unwrap();
        assert_eq!(question.allow, "Turn on hosting");
        assert!(question.title.starts_with("Host your teams' work on this"));
        assert!(
            sharing_question(true, true).is_none(),
            "already on: only the lid preference changes"
        );
        assert!(sharing_question(true, false).is_none());
        assert!(sharing_question(false, false).is_none());
    }

    #[test]
    fn a_policy_that_accepts_more_without_asking_or_adds_bypass_asks_and_narrowing_never_does() {
        let (ada, jun, stranger) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let team = acme(ada, jun);
        let ask = policy(Acceptance::Ask, &[], &[Mode::AlwaysAsk, Mode::Auto]);
        // No saved policy and a default one: nothing widens.
        assert!(policy_question(None, &ask, &team, &[]).is_none());
        let editors = policy(Acceptance::Editors, &[], &[Mode::Auto]);
        let question = policy_question(Some(&ask), &editors, &team, &[]).unwrap().0;
        assert!(
            question.title.starts_with("Let every editor of Acme run agents on this"),
            "{}",
            question.title
        );
        assert!(question.title.ends_with("without asking?"));
        assert!(policy_question(None, &editors, &team, &[]).is_some());
        // Chosen people: named from the server's members, never the webview's names.
        let chosen = policy(Acceptance::People, &[ada], &[Mode::Auto]);
        let question = policy_question(Some(&ask), &chosen, &team, &[]).unwrap().0;
        assert!(question.title.starts_with("Let Ada run agents"), "{}", question.title);
        assert!(!question.message.contains("Mallory"));
        let more = policy(Acceptance::People, &[ada, jun, stranger], &[Mode::Auto]);
        let question = policy_question(Some(&chosen), &more, &team, &[]).unwrap().0;
        assert!(
            question.title.starts_with("Let Jun and 1 other person run agents"),
            "{}",
            question.title
        );
        // Narrowing: fewer people, editors to chosen people, back to asking, Bypass removed.
        assert!(policy_question(Some(&more), &chosen, &team, &[]).is_none());
        assert!(policy_question(Some(&editors), &chosen, &team, &[]).is_none());
        assert!(policy_question(Some(&editors), &ask, &team, &[]).is_none());
        assert!(policy_question(Some(&editors), &editors, &team, &[]).is_none());
        // Adding Bypass asks, even when every request still asks; keeping or removing it doesn't.
        let bypass = policy(Acceptance::Ask, &[], &[Mode::Auto, Mode::BypassPermissions]);
        let question = policy_question(Some(&ask), &bypass, &team, &[]).unwrap().0;
        assert!(question.title.contains("Never ask"));
        assert!(question.message.contains(STILL_REFUSED));
        assert!(policy_question(Some(&bypass), &bypass, &team, &[]).is_none());
        assert!(policy_question(Some(&bypass), &ask, &team, &[]).is_none());
        // Both at once: one dialog that says both.
        let both = policy(Acceptance::Editors, &[], &[Mode::BypassPermissions]);
        let question = policy_question(Some(&ask), &both, &team, &[]).unwrap().0;
        assert!(question.title.contains("every editor of Acme"));
        assert!(question.message.contains("Never ask"));
        // Without the team's words from the server, the dialog still says what it allows.
        let question = policy_question(Some(&ask), &chosen, &Team::default(), &[]).unwrap().0;
        assert!(question.title.starts_with("Let 1 person run agents"), "{}", question.title);
    }

    #[test]
    fn letting_more_people_ask_this_computer_asks_and_limiting_never_does() {
        let (ada, jun) = (Uuid::new_v4(), Uuid::new_v4());
        let team = acme(ada, jun);
        let everyone = Access {
            limited: false,
            people: vec![],
        };
        let only_ada = Access {
            limited: true,
            people: vec![ada],
        };
        let both = Access {
            limited: true,
            people: vec![ada, jun],
        };
        let question = access_question(&only_ada, &everyone, &team).unwrap();
        assert!(
            question.title.starts_with("Let every editor of Acme ask this"),
            "{}",
            question.title
        );
        let question = access_question(&only_ada, &both, &team).unwrap();
        assert!(question.title.starts_with("Let Jun ask this"), "{}", question.title);
        assert!(access_question(&everyone, &only_ada, &team).is_none());
        assert!(access_question(&both, &only_ada, &team).is_none());
        assert!(access_question(&both, &both, &team).is_none());
        assert!(access_question(&everyone, &everyone, &team).is_none());
        assert_eq!(
            parse_access(&serde_json::json!({"hostSharing":{"limited":true,"people":[{"user":ada.to_string()},{"user":ada.to_string()}]}})),
            Some(only_ada)
        );
        assert!(parse_access(&serde_json::json!({"hostSharing":{"people":[]}})).is_none());
        assert!(parse_access(&serde_json::json!({"hostSharing":{"limited":true,"people":[{"user":"not-an-id"}]}})).is_none());
    }

    fn registry() -> (Projects, std::path::PathBuf) {
        let base = std::env::temp_dir().join(format!("vix-confirm-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        (Projects::load(base.join("settings.json")), base)
    }

    async fn project(projects: &Projects, base: &std::path::Path, name: &str) -> Uuid {
        let folder = base.join(name);
        std::fs::create_dir_all(folder.join(".git")).unwrap();
        projects.add(&folder).await.unwrap().id
    }

    #[tokio::test]
    async fn bypass_asks_once_per_project_ever_and_a_no_asks_again_and_remembers_nothing() {
        let (projects, base) = registry();
        let acme = project(&projects, &base, "acme").await;
        let (no, asked) = confirmations(false);
        assert_eq!(
            no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap_err().reason,
            "declined"
        );
        assert_eq!(
            no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap_err().reason,
            "declined"
        );
        assert_eq!(asked.lock().unwrap().len(), 2, "a no isn't remembered");
        assert!(!projects.remembers(Remembered::LocalBypass { project: acme }));
        let (yes, asked) = confirmations(true);
        yes.bypass(&projects, acme, "acme", "claudeCode").await.unwrap();
        yes.bypass(&projects, acme, "acme", "claudeCode").await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1, "once per project");
        assert!(asked.lock().unwrap()[0].title.contains("acme"));
        assert!(asked.lock().unwrap()[0].message.ends_with("Vix Code asks once per project."));
        // A later launch: a new registry from the same file and a new dialog never ask for it again.
        let relaunched = Projects::load(base.join("settings.json"));
        let (later, asked_later) = confirmations(false);
        later.bypass(&relaunched, acme, "acme", "claudeCode").await.unwrap();
        assert!(asked_later.lock().unwrap().is_empty());
        // Each project asks for itself.
        let other = project(&projects, &base, "other").await;
        yes.bypass(&projects, other, "other", "claudeCode").await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 2);
        // Removing the project forgets it; added again (a new id) it asks again.
        projects.remove(acme).await.unwrap();
        assert!(!Projects::load(base.join("settings.json")).remembers(Remembered::LocalBypass { project: acme }));
        let again = project(&projects, &base, "acme").await;
        yes.bypass(&projects, again, "acme", "claudeCode").await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 3);
        // A project that isn't in Vix Code asks every time: there's nothing to remember it under.
        let stranger = Uuid::new_v4();
        yes.bypass(&projects, stranger, "x", "claudeCode").await.unwrap();
        yes.bypass(&projects, stranger, "x", "claudeCode").await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 5);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn run_without_asking_asks_each_time_it_is_turned_on_and_never_when_turned_off() {
        let (projects, base) = registry();
        let acme = project(&projects, &base, "acme").await;
        // A no changes nothing: the webview can't turn it on without the person's yes.
        let (no, asked_no) = confirmations(false);
        assert_eq!(no.set_run_without_asking(&projects, true).await.unwrap_err().reason, "declined");
        assert!(!projects.run_without_asking().on);
        assert!(!Projects::load(base.join("settings.json")).run_without_asking().on);
        assert_eq!(asked_no.lock().unwrap()[0], run_without_asking_question());
        let (yes, asked) = confirmations(true);
        yes.set_run_without_asking(&projects, true).await.unwrap();
        assert!(projects.run_without_asking().on);
        assert_eq!(asked.lock().unwrap().len(), 1);
        // Already on: nothing to ask. Off never asks.
        no.set_run_without_asking(&projects, true).await.unwrap();
        no.set_run_without_asking(&projects, false).await.unwrap();
        assert!(!projects.run_without_asking().on);
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        // The yes isn't remembered: on again asks again.
        assert!(no.set_run_without_asking(&projects, true).await.is_err());
        assert_eq!(asked_no.lock().unwrap().len(), 2);
        assert!(!projects.remembers(Remembered::LocalBypass { project: acme }));
        let question = run_without_asking_question();
        assert!(question.message.contains(STILL_REFUSED));
        assert_eq!(question.allow, "Never ask");
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn while_the_switch_is_on_bypass_doesnt_ask_for_projects_and_agents_that_follow_it() {
        let (projects, base) = registry();
        let acme = project(&projects, &base, "acme").await;
        let other = project(&projects, &base, "other").await;
        let (yes, _) = confirmations(true);
        yes.set_run_without_asking(&projects, true).await.unwrap();
        // No question at all for a project and agent that follow it, and nothing remembered per project.
        let (no, asked_no) = confirmations(false);
        no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap();
        no.bypass(&projects, other, "other", "codex").await.unwrap();
        assert!(asked_no.lock().unwrap().is_empty());
        assert!(!projects.remembers(Remembered::LocalBypass { project: acme }));
        // A team request keeps its own rules: the per-project question, whatever the switch says.
        assert!(no.bypass_asked(&projects, acme, "acme").await.is_err());
        asked_no.lock().unwrap().clear();
        // A project or an agent with its own setting asks the per-project question, as with the switch off.
        no.set_override(&projects, &OverrideTarget::Project(acme), Some(Override::AlwaysAsk), "acme")
            .await
            .unwrap();
        no.set_override(&projects, &OverrideTarget::Agent("codex".into()), Some(Override::Auto), "Codex")
            .await
            .unwrap();
        assert!(asked_no.lock().unwrap().is_empty(), "taking something out never asks");
        assert_eq!(
            no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap_err().reason,
            "declined"
        );
        assert_eq!(no.bypass(&projects, other, "other", "codex").await.unwrap_err().reason, "declined");
        // An unknown agent (a lane this session can't name) asks too.
        assert_eq!(no.bypass(&projects, other, "other", "").await.unwrap_err().reason, "declined");
        assert_eq!(asked_no.lock().unwrap().len(), 3);
        assert_eq!(asked_no.lock().unwrap()[0], bypass_question("acme"));
        no.bypass(&projects, other, "other", "claudeCode").await.unwrap();
        // Following again while the switch is on widens, so it asks; a no keeps the project's own setting.
        assert!(no
            .set_override(&projects, &OverrideTarget::Project(acme), None, "acme")
            .await
            .is_err());
        assert!(projects.run_without_asking().projects.contains_key(&acme));
        assert!(asked_no.lock().unwrap()[3].title.contains("acme"));
        yes.set_override(&projects, &OverrideTarget::Project(acme), None, "acme")
            .await
            .unwrap();
        no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap();
        // With the switch off, following again still asks: it would widen the next time the switch is turned on, whose
        // question promises that projects and agents set to ask keep asking. A no keeps the agent's own setting.
        no.set_run_without_asking(&projects, false).await.unwrap();
        assert!(no
            .set_override(&projects, &OverrideTarget::Agent("codex".into()), None, "Codex")
            .await
            .is_err());
        assert!(projects.run_without_asking().agents.contains_key("codex"));
        assert_eq!(asked_no.lock().unwrap().len(), 5);
        assert_eq!(
            no.bypass(&projects, acme, "acme", "claudeCode").await.unwrap_err().reason,
            "declined"
        );
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn never_ask_as_a_projects_default_is_one_question_and_then_nothing_asks() {
        let (projects, base) = registry();
        let acme = project(&projects, &base, "acme").await;
        let target = OverrideTarget::Project(acme);
        let never = Some(Override::BypassPermissions);
        // A no changes nothing and remembers nothing.
        let (no, asked_no) = confirmations(false);
        assert_eq!(
            no.set_override(&projects, &target, never, "acme").await.unwrap_err().reason,
            "declined"
        );
        assert!(projects.run_without_asking().projects.is_empty());
        assert!(!projects.remembers(Remembered::LocalBypass { project: acme }));
        assert_eq!(asked_no.lock().unwrap()[0], never_ask_question("acme"));
        assert_eq!(
            (agent_name("kimiCode"), agent_name("custom0123456789ab")),
            ("Kimi Code", "this agent")
        );
        // One yes: every agent's lanes there start without another question, after a relaunch too.
        let (yes, asked) = confirmations(true);
        yes.set_override(&projects, &target, never, "acme").await.unwrap();
        yes.set_override(&projects, &target, never, "acme").await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
        let relaunched = Projects::load(base.join("settings.json"));
        assert_eq!(relaunched.run_without_asking().projects.get(&acme), never.as_ref());
        for agent in ["claudeCode", "codex", "qwenCode", "custom0123456789ab"] {
            no.bypass(&relaunched, acme, "acme", agent).await.unwrap();
        }
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        // Taking it back never asks, to the switch or to a mode that asks; setting it again does.
        no.set_override(&projects, &target, None, "acme").await.unwrap();
        assert!(projects.run_without_asking().projects.is_empty());
        no.set_override(&projects, &target, Some(Override::Auto), "acme").await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        assert!(no.set_override(&projects, &target, never, "acme").await.is_err());
        // An agent's own setting only ever asks more, whatever the webview sends.
        let agent = OverrideTarget::Agent("codex".into());
        assert_eq!(
            yes.set_override(&projects, &agent, never, "Codex").await.unwrap_err().reason,
            "invalidInput"
        );
        assert!(projects.run_without_asking().agents.is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn the_follow_question_names_the_project_or_agent_and_hides_nothing() {
        let question = follow_question(&OverrideTarget::Project(Uuid::new_v4()), "Shop\n\u{202E}");
        assert_eq!(question.title, "Let agents in Shop follow the Never ask switch?");
        assert!(
            question.message.starts_with("Whenever the switch is on, agents in Shop edit files"),
            "{}",
            question.message
        );
        let question = follow_question(&OverrideTarget::Agent("codex".into()), agent_name("codex"));
        assert!(
            question.title.starts_with("Let Codex follow the Never ask switch on this"),
            "{}",
            question.title
        );
        assert_eq!(agent_name("somethingNew"), "this agent");
    }

    #[tokio::test]
    async fn hosting_asks_once_per_account_and_never_for_another_account() {
        let (projects, base) = registry();
        let (ada, jun) = (Uuid::new_v4(), Uuid::new_v4());
        let (no, asked_no) = confirmations(false);
        let refused = no
            .once(&projects, &hosting_remembered(Some(ada)), sharing_question(false, true))
            .await;
        assert_eq!(refused.unwrap_err().reason, "declined");
        assert!(
            !projects.remembers(Remembered::Hosting { account: ada }),
            "Cancel remembers nothing"
        );
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        let (yes, asked) = confirmations(true);
        for _ in 0..2 {
            yes.once(&projects, &hosting_remembered(Some(ada)), sharing_question(false, true))
                .await
                .unwrap();
        }
        assert_eq!(asked.lock().unwrap().len(), 1, "the second turn-on doesn't ask");
        // Another account on this computer asks for itself.
        yes.once(&projects, &hosting_remembered(Some(jun)), sharing_question(false, true))
            .await
            .unwrap();
        assert_eq!(asked.lock().unwrap().len(), 2);
        // Nobody signed in: nothing to remember it for, so it asks each time.
        yes.once(&projects, &hosting_remembered(None), sharing_question(false, true))
            .await
            .unwrap();
        assert_eq!(asked.lock().unwrap().len(), 3);
        // Turning off never asks.
        no.once(&projects, &hosting_remembered(Some(jun)), sharing_question(true, false))
            .await
            .unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(base);
    }

    #[tokio::test]
    async fn a_teams_widenings_ask_once_each_and_never_for_another_team_or_account() {
        let (projects, base) = registry();
        let (account, other_account, team, other_team) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (ada, jun, stranger) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let words = acme(ada, jun);
        let ask = policy(Acceptance::Ask, &[], &[Mode::Auto]);
        let chosen = policy(Acceptance::People, &[ada], &[Mode::Auto]);
        let more = policy(Acceptance::People, &[ada, jun, stranger], &[Mode::Auto]);
        let editors = policy(Acceptance::Editors, &[], &[Mode::Auto]);
        let bypass = policy(Acceptance::Editors, &[], &[Mode::Auto, Mode::BypassPermissions]);
        let (no, asked_no) = confirmations(false);
        let (yes, asked) = confirmations(true);
        // Cancel refuses and remembers nothing.
        assert!(set(&no, &projects, &ask, &chosen, account, team).await.is_err());
        assert!(team_known(&projects, Some(account), team).is_empty());
        assert_eq!(asked_no.lock().unwrap().len(), 1);
        // The first accept-without-asking asks; later changes to who is accepted don't.
        set(&yes, &projects, &ask, &chosen, account, team).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 1);
        set(&no, &projects, &chosen, &more, account, team).await.unwrap();
        set(&no, &projects, &chosen, &editors, account, team).await.unwrap();
        assert_eq!(asked_no.lock().unwrap().len(), 1, "no second question for the list");
        // Bypass for hosted runs is its own question, asked once.
        assert!(set(&no, &projects, &editors, &bypass, account, team).await.is_err());
        let question = asked_no.lock().unwrap()[1].clone();
        assert!(question.title.contains("Never ask"), "{}", question.title);
        assert!(!question.message.contains("every editor"), "only what isn't allowed yet is asked");
        set(&yes, &projects, &editors, &bypass, account, team).await.unwrap();
        set(&no, &projects, &ask, &bypass, account, team).await.unwrap();
        assert_eq!(asked.lock().unwrap().len(), 2);
        assert_eq!(asked_no.lock().unwrap().len(), 2);
        // Narrowing never asks.
        set(&no, &projects, &bypass, &ask, account, team).await.unwrap();
        // Another team, or another account, doesn't inherit any of it.
        assert!(set(&no, &projects, &ask, &editors, account, other_team).await.is_err());
        assert!(set(&no, &projects, &ask, &editors, other_account, team).await.is_err());
        assert_eq!(asked_no.lock().unwrap().len(), 4);
        // Who may ask: its own grant, once per team.
        let limited = Access {
            limited: true,
            people: vec![],
        };
        let everyone = Access {
            limited: false,
            people: vec![],
        };
        let who = team_remembered(Some(account), team, &[TeamGrant::WhoMayAsk]);
        assert!(
            !who.iter().all(|&what| projects.remembers(what)),
            "accepting without asking isn't who may ask"
        );
        assert!(no
            .once(&projects, &who, access_question(&limited, &everyone, &words))
            .await
            .is_err());
        yes.once(&projects, &who, access_question(&limited, &everyone, &words))
            .await
            .unwrap();
        no.once(&projects, &who, access_question(&limited, &everyone, &words))
            .await
            .unwrap();
        assert_eq!(asked.lock().unwrap().len(), 3);
        let elsewhere = team_remembered(Some(account), other_team, &[TeamGrant::WhoMayAsk]);
        assert!(no
            .once(&projects, &elsewhere, access_question(&limited, &everyone, &words))
            .await
            .is_err());
        // All of it survives a relaunch.
        let relaunched = Projects::load(base.join("settings.json"));
        assert_eq!(
            team_known(&relaunched, Some(account), team),
            [TeamGrant::AcceptWithoutAsking, TeamGrant::HostedBypass, TeamGrant::WhoMayAsk]
        );
        assert!(team_known(&relaunched, None, team).is_empty());
        let _ = std::fs::remove_dir_all(base);
    }

    /// Asks the way `host_set_policy` does.
    async fn set(
        c: &Confirmations,
        projects: &Projects,
        old: &HostPolicy,
        new: &HostPolicy,
        account: Uuid,
        team: Uuid,
    ) -> Result<(), Failure> {
        let known = team_known(projects, Some(account), team);
        match policy_question(Some(old), new, &words_for_test(), &known) {
            Some((question, grants)) => {
                c.once(projects, &team_remembered(Some(account), team, &grants), Some(question))
                    .await
            }
            None => Ok(()),
        }
    }

    fn words_for_test() -> Team {
        Team {
            title: Some("Acme".into()),
            members: HashMap::new(),
        }
    }

    #[test]
    fn only_plain_single_lines_are_shown_whole() {
        assert!(shown_whole("npm run dev", 300));
        assert!(shown_whole("pnpm test -- --filter=ünïcode", 300));
        for hidden in [
            "npm ci\nrm -rf ~",
            "npm ci\r",
            "npm\tci",
            "npm\u{00A0}ci",
            "npm ci\u{202E}",
            "npm\u{200B}ci",
            "npm ci\u{E0041}",
            "npm\u{2028}ci",
            "\u{1b}[2Knpm ci",
        ] {
            assert!(!shown_whole(hidden, 300), "{hidden:?}");
        }
        assert!(!shown_whole(&"a".repeat(301), 300));
    }

    #[test]
    fn names_are_flattened_and_bounded() {
        assert_eq!(display_name("  Acme\n\u{202E}Team\t", 40), "Acme Team");
        assert_eq!(display_name(&"x".repeat(50), 10).chars().count(), 10);
        assert!(display_name(&"x".repeat(50), 10).ends_with('…'));
    }
}
