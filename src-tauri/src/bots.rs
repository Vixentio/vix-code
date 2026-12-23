//! Bots on this computer (engine protocol `botsV1`; design § 20.2–20.3): a named, scheduled, read-only agent run that
//! ends in one message. The webview names a bot by its id and writes a bot as a typed record; Rust checks every field
//! before the engine sees it (`BotDraft`, `deny_unknown_fields`), fills the project from the registered projects (the
//! window names only the project's id, never a folder), and answers `protocolMismatch` itself when the engine doesn't
//! say `botsV1`, so nothing is sent to an engine that can't do it.
//!
//! A bot's run is read-only in the engine (its own guard denies every write, web call and command but the fixed reads),
//! and it never sees a source's credentials: sources are what this computer is already signed in to, read by the
//! person's own tools inside the engine. Nothing here talks to the server.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::{self, Feature};
use crate::projects::Project;

pub(crate) const QUICK: Option<Duration> = Some(Duration::from_secs(30));
/// `bots.run` answers once the agent is found and the run is admitted; `bots.sources` asks gh for its sign-in.
const SLOW: Option<Duration> = Some(Duration::from_secs(60));

pub(crate) const NAME_CHARS: usize = 80;
pub(crate) const PURPOSE_CHARS: usize = 200;
pub(crate) const INSTRUCTIONS_CHARS: usize = 4_000;
pub(crate) const NOTE_CHARS: usize = 2_000;
pub(crate) const MOST_SOURCES: usize = 8;
/// Connected accounts a bot may read (the engine's `Bounds.botAccounts`).
pub(crate) const MOST_ACCOUNTS: usize = 4;
pub(crate) const MOST_CAP: u8 = 6;
const SEED_CHARS: usize = 64;
/// The agents that ask before they do anything (the engine's `AgentLevel.asksFirst`). Any other word, one the person added
/// included, works without asking in a sandbox that leaves the internet open: it never gets a bot that reads what
/// strangers write. The engine refuses it too, when a bot is saved and before every run.
const ASK_FIRST: &[&str] = &["claudeCode", "codex", "gemini", "opencode", "kilo"];
const PAGE: u8 = 50;
/// Face words older records carry (palette and shape of the generated faces, kept so old records still validate;
/// the app now draws a character from `app/src/model/avatars.ts` by the face seed).
const PALETTES: &[&str] = &["sage", "teal", "steel", "iris", "rose", "clay", "ochre", "stone"];
const SHAPES: &[&str] = &["squircle", "block", "round", "hex", "capsule", "wide", "dome"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum SourceKind {
    Git,
    Github,
    Vercel,
    Vixentio,
    Connector,
    /// An account connected through Vixentio (connectors.rs): its app and its id, read by Rust before a run.
    Account,
}

impl SourceKind {
    fn word(self) -> &'static str {
        match self {
            SourceKind::Git => "git",
            SourceKind::Github => "github",
            SourceKind::Vercel => "vercel",
            SourceKind::Vixentio => "vixentio",
            SourceKind::Connector => "connector",
            SourceKind::Account => "account",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Cadence {
    Manual,
    Hourly,
    Daily,
    Weekdays,
}

impl Cadence {
    fn word(self) -> &'static str {
        match self {
            Cadence::Manual => "manual",
            Cadence::Hourly => "hourly",
            Cadence::Daily => "daily",
            Cadence::Weekdays => "weekdays",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct SourceDraft {
    kind: SourceKind,
    #[serde(default)]
    name: Option<String>,
    /// An account's app (one of connectors.rs's words) and its id; nothing else has them.
    #[serde(default)]
    toolkit: Option<String>,
    #[serde(default)]
    account: Option<String>,
    /// The Figma files the bot reads comments from; no other app has them.
    #[serde(default)]
    files: Option<Vec<FileDraft>>,
}

/// A Figma file the person named by its link: its key, and a short name for them to know it by.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FileDraft {
    key: String,
    name: String,
}

/// A source's files, checked: at most three, each once.
fn files(drafts: &[FileDraft]) -> Result<Value, Failure> {
    let mut keys: Vec<&str> = vec![];
    let mut files: Vec<Value> = vec![];
    for file in drafts {
        if !crate::connectors::valid_file(&file.key) || keys.contains(&file.key.as_str()) || keys.len() == crate::connectors::MOST_FILES {
            return Err(Failure::invalid("Choose up to three different Figma files."));
        }
        keys.push(&file.key);
        files.push(json!({ "key": file.key, "name": line(&file.name, 1, NAME_CHARS, "A file's name")? }));
    }
    Ok(Value::from(files))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduleDraft {
    cadence: Cadence,
    #[serde(default)]
    hour: Option<u8>,
    #[serde(default)]
    minute: Option<u8>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct QuietDraft {
    from: String,
    to: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct FaceDraft {
    seed: String,
    #[serde(default)]
    palette: Option<String>,
    #[serde(default)]
    shape: Option<String>,
}

/// A bot as the window writes it: the project is a registered project's id; `createdAt` is the engine's.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BotDraft {
    id: Uuid,
    name: String,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    instructions: String,
    #[serde(default)]
    project: Option<Uuid>,
    #[serde(default)]
    sources: Vec<SourceDraft>,
    schedule: ScheduleDraft,
    quiet: QuietDraft,
    daily_cap: u8,
    enabled: bool,
    face: FaceDraft,
    /// The two switches of `botMemoryV1`. Left out, the engine keeps what the bot has (off for a new bot).
    #[serde(default)]
    memory: Option<bool>,
    #[serde(default)]
    skip_unchanged: Option<bool>,
    /// The agent the bot runs on and the model asked of it (`botAgentsV1`). Without an agent the engine keeps what the bot
    /// has; with one, no model means Auto or the agent's own default.
    #[serde(default)]
    agent: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

/// A model as the engine takes it for a bot: OpenCode's have a provider before a slash.
pub(crate) fn is_model(word: &str) -> bool {
    (1..=100).contains(&word.len()) && word.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._:[]/".contains(&b))
}

impl BotDraft {
    pub(crate) fn parse(value: Value) -> Result<Self, Failure> {
        serde_json::from_value(value).map_err(|_| Failure::invalid("The bot isn't one Vix Code can save."))
    }

    pub(crate) fn reads_accounts(&self) -> bool {
        self.sources.iter().any(|source| source.kind == SourceKind::Account)
    }

    pub(crate) fn project(&self) -> Option<Uuid> {
        self.project
    }

    /// Whether it asks for anything but Claude Code with the model Vixentio picks, which is what every engine runs.
    fn chooses_agent(&self) -> bool {
        self.agent.as_deref().is_some_and(|agent| agent != "claudeCode") || self.model.is_some()
    }
}

pub(crate) fn has_control(text: &str, allow_breaks: bool) -> bool {
    text.chars()
        .any(|c| (c.is_control() && !(allow_breaks && matches!(c, '\n' | '\r' | '\t'))) || matches!(c, '\u{2028}' | '\u{2029}'))
}

/// One line, trimmed, `least` to `most` characters.
fn line(text: &str, least: usize, most: usize, what: &str) -> Result<String, Failure> {
    let text = text.trim();
    let count = text.chars().count();
    if count < least || count > most || has_control(text, false) {
        return Err(Failure::invalid(&format!("{what} is empty, too long or more than one line.")));
    }
    Ok(text.to_string())
}

/// Text with line breaks, trimmed, at most `most` characters (may be empty).
pub(crate) fn text(text: &str, most: usize, what: &str) -> Result<String, Failure> {
    let text = text.trim();
    if text.chars().count() > most || has_control(text, true) {
        return Err(Failure::invalid(&format!("{what} is too long.")));
    }
    Ok(text.to_string())
}

/// "HH:MM", two digits each.
fn clock(text: &str) -> Option<String> {
    let (hour, minute) = text.split_once(':')?;
    let digits = |part: &str| part.len() == 2 && part.bytes().all(|b| b.is_ascii_digit());
    if !digits(hour) || !digits(minute) {
        return None;
    }
    let (h, m): (u8, u8) = (hour.parse().ok()?, minute.parse().ok()?);
    (h <= 23 && m <= 59).then(|| text.to_string())
}

/// `bots.save`'s params: every field checked and trimmed, the project resolved by the caller from the registered
/// projects (`None` when the bot has none). A project id that isn't registered is refused by the caller.
pub(crate) fn save_params(draft: &BotDraft, project: Option<&Project>) -> Result<Value, Failure> {
    let name = line(&draft.name, 1, NAME_CHARS, "The name")?;
    let purpose = line(&draft.purpose, 0, PURPOSE_CHARS, "What it is for")?;
    let instructions = text(&draft.instructions, INSTRUCTIONS_CHARS, "The instructions")?;
    if draft.sources.len() > MOST_SOURCES {
        return Err(Failure::invalid("Choose up to eight sources."));
    }
    if draft.sources.iter().filter(|s| s.kind == SourceKind::Account).count() > MOST_ACCOUNTS {
        return Err(Failure::invalid("Choose up to four connected accounts."));
    }
    let mut sources: Vec<Value> = Vec::with_capacity(draft.sources.len());
    for source in &draft.sources {
        if source.kind != SourceKind::Account && (source.toolkit.is_some() || source.account.is_some()) {
            return Err(Failure::invalid("Only a connected account has an app and an id."));
        }
        let takes_files = source.kind == SourceKind::Account && source.toolkit.as_deref().is_some_and(crate::connectors::takes_files);
        if source.files.is_some() && !takes_files {
            return Err(Failure::invalid("Only Figma takes files."));
        }
        let value = match (source.kind, &source.name) {
            (SourceKind::Account, None) => {
                let (Some(toolkit), Some(account)) = (&source.toolkit, &source.account) else {
                    return Err(Failure::invalid("A connected account needs its app and its id."));
                };
                if crate::connectors::toolkit_name(toolkit).is_none() || !crate::connectors::valid_account(account) {
                    return Err(Failure::invalid("That account isn't one Vix Code knows."));
                }
                let mut value = json!({ "kind": "account", "toolkit": toolkit, "account": account });
                if let Some(named) = &source.files {
                    value["files"] = files(named)?;
                }
                value
            }
            (SourceKind::Connector, Some(name)) => {
                json!({ "kind": "connector", "name": line(name, 1, NAME_CHARS, "A connector's name")? })
            }
            (SourceKind::Connector, None) => return Err(Failure::invalid("A connector needs its name.")),
            (kind, None) => json!({ "kind": kind.word() }),
            (_, Some(_)) => return Err(Failure::invalid("Only a connector has a name.")),
        };
        if sources.contains(&value) {
            return Err(Failure::invalid("A source is listed twice."));
        }
        sources.push(value);
    }
    let mut schedule = json!({ "cadence": draft.schedule.cadence.word() });
    if let Some(hour) = draft.schedule.hour {
        if hour > 23 {
            return Err(Failure::invalid("The hour is 0 to 23."));
        }
        schedule["hour"] = json!(hour);
    }
    if let Some(minute) = draft.schedule.minute {
        if minute > 59 {
            return Err(Failure::invalid("The minute is 0 to 59."));
        }
        schedule["minute"] = json!(minute);
    }
    let (Some(from), Some(to)) = (clock(&draft.quiet.from), clock(&draft.quiet.to)) else {
        return Err(Failure::invalid("Quiet hours are two times, like 22:00."));
    };
    if !(1..=MOST_CAP).contains(&draft.daily_cap) {
        return Err(Failure::invalid("The daily cap is 1 to 6 runs."));
    }
    let seed = line(&draft.face.seed, 1, SEED_CHARS, "The face")?;
    let mut face = json!({ "seed": seed });
    for (key, value, words) in [("palette", &draft.face.palette, PALETTES), ("shape", &draft.face.shape, SHAPES)] {
        if let Some(word) = value {
            if !words.contains(&word.as_str()) {
                return Err(Failure::invalid("The face isn't one Vix Code draws."));
            }
            face[key] = json!(word);
        }
    }
    let mut bot = json!({
        "id": draft.id.hyphenated().to_string(),
        "name": name,
        "purpose": purpose,
        "instructions": instructions,
        "sources": sources,
        "schedule": schedule,
        "quiet": { "from": from, "to": to },
        "dailyCap": draft.daily_cap,
        "enabled": draft.enabled,
        "face": face,
    });
    if let Some(project) = project {
        bot["project"] = project_value(project);
    }
    for (key, value) in [("memory", draft.memory), ("skipUnchanged", draft.skip_unchanged)] {
        if let Some(on) = value {
            bot[key] = json!(on);
        }
    }
    match (draft.agent.as_deref(), draft.model.as_deref()) {
        (None, None) => {}
        (None, Some(_)) => return Err(Failure::invalid("A model needs its agent.")),
        (Some(agent), model) => {
            if !crate::agents::is_agent_id(agent) {
                return Err(Failure::invalid("Unknown agent."));
            }
            let strangers = |s: &SourceDraft| matches!(s.kind, SourceKind::Account | SourceKind::Github);
            if !ASK_FIRST.contains(&agent) && draft.sources.iter().any(strangers) {
                return Err(Failure::new("agentNotForAccounts", AGENT_NOT_FOR_ACCOUNTS));
            }
            bot["agent"] = json!(agent);
            if let Some(model) = model {
                if !is_model(model) {
                    return Err(Failure::invalid("Unknown model."));
                }
                bot["model"] = json!(model);
            }
        }
    }
    Ok(json!({ "bot": bot }))
}

pub(crate) const AGENT_NOT_FOR_ACCOUNTS: &str =
    "This agent works without asking, so it can’t run a bot that reads connected accounts or GitHub. Choose another agent, or remove them from the bot.";

fn project_value(project: &Project) -> Value {
    json!({ "id": project.id, "name": project.name, "root": project.root.to_string_lossy() })
}

fn unknown_project() -> Failure {
    Failure::new("projectNotFound", "That project isn't one Vix Code knows.")
}

/// `bots.messages`'s params: a page of at most 50, before a message when one is named.
pub(crate) fn messages_params(bot: Uuid, before: Option<Uuid>, limit: Option<u8>) -> Result<Value, Failure> {
    let mut params = json!({ "bot": bot });
    if let Some(before) = before {
        params["before"] = json!(before);
    }
    if let Some(limit) = limit {
        if !(1..=PAGE).contains(&limit) {
            return Err(Failure::invalid("Ask for 1 to 50 messages."));
        }
        params["limit"] = json!(limit);
    }
    Ok(params)
}

pub(crate) fn note_params(bot: Uuid, note: &str) -> Result<Value, Failure> {
    let note = text(note, NOTE_CHARS, "The note")?;
    if note.is_empty() {
        return Err(Failure::invalid("The note is empty."));
    }
    Ok(json!({ "bot": bot, "text": note }))
}

/// A bot's own memory (`botMemoryV1`): at most this many lines, each one line of plain text.
pub(crate) const MEMORY_LINES: usize = 30;
pub(crate) const MEMORY_CHARS: usize = 300;
/// The engine counts a line as a person does (an accent or an emoji is one character) and bounds its bytes as well.
const MEMORY_BYTES: usize = 1_200;

pub(crate) fn memory_params(bot: Uuid, text: &str) -> Result<Value, Failure> {
    let text = line(text, 1, MEMORY_CHARS, "A line of memory")?;
    Ok(json!({ "bot": bot, "text": text }))
}

/// The engine's lines with only their fields and bounds: an id, one line of text, when, who wrote it (`bot` or `person`)
/// and the run a bot's line came from. The words may be a source's, so one line that doesn't fit refuses the answer.
pub(crate) fn memory_answer(answer: Value) -> Result<Value, Failure> {
    let unreadable = || Failure::new("engineError", "The bot's memory wasn't readable.");
    let lines = answer["lines"]
        .as_array()
        .filter(|lines| lines.len() <= MEMORY_LINES)
        .ok_or_else(unreadable)?;
    let id = |value: &Value| value.as_str().and_then(|id| Uuid::parse_str(id).ok());
    let mut kept: Vec<Value> = Vec::with_capacity(lines.len());
    for entry in lines {
        let text = entry["text"]
            .as_str()
            .filter(|text| !text.is_empty() && text.len() <= MEMORY_BYTES && !has_control(text, false))
            .ok_or_else(unreadable)?;
        let at = entry["at"].as_i64().filter(|at| *at >= 0).ok_or_else(unreadable)?;
        let from = entry["from"]
            .as_str()
            .filter(|from| ["bot", "person"].contains(from))
            .ok_or_else(unreadable)?;
        let mut line = json!({ "id": id(&entry["id"]).ok_or_else(unreadable)?, "text": text, "at": at, "from": from });
        if let Some(run) = id(&entry["run"]) {
            line["run"] = json!(run);
        }
        kept.push(line);
    }
    Ok(json!({ "lines": kept }))
}

/// An engine that can't choose an agent isn't told of one, once `chooses_agent` was refused: what is left is Claude Code, which such an engine runs anyway.
fn without_agent(mut params: Value, agents: features::Availability) -> Value {
    if agents != features::Availability::Available {
        if let Some(bot) = params["bot"].as_object_mut() {
            bot.remove("agent");
        }
    }
    params
}

/// An engine that doesn't say `botMemoryV1` isn't told of the two switches: the bot saves as it always has.
fn without_memory(mut params: Value, memory: features::Availability) -> Value {
    if memory != features::Availability::Available {
        if let Some(bot) = params["bot"].as_object_mut() {
            bot.remove("memory");
            bot.remove("skipUnchanged");
        }
    }
    params
}

impl Session {
    /// `bots.memory*`: refused here when the engine doesn't say `botMemoryV1`; every answer is the lines that are left.
    async fn bot_memory(&self, method: &str, params: Value) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::BotMemory, self.features.get(Feature::BotMemory)) {
            return Err(refusal);
        }
        memory_answer(self.bots(method, params, QUICK).await?)
    }

    pub(crate) async fn bots(&self, method: &str, params: Value, deadline: Option<Duration>) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::Bots, self.features.get(Feature::Bots)) {
            return Err(refusal);
        }
        self.request(method, params, deadline).await
    }

    /// Each source's state. A listing without a project (a bot's, which may have none, or the New bot sheet's before a
    /// project is chosen) asks gh in the engine's one shared empty folder, which the engine empties again for each
    /// listing: two at once could empty it under each other's gh and read the wrong GitHub state. They go one at a
    /// time; a project's listing runs in its own folder and never waits.
    async fn sources(&self, params: Value) -> Result<Value, Failure> {
        let _turn = match params.get("project") {
            Some(_) => None,
            None => Some(SHARED_FOLDER_LISTING.lock().await),
        };
        self.bots("bots.sources", params, SLOW).await
    }
}

/// Held while a source listing that may use the engine's shared empty folder runs (`Session::sources`).
static SHARED_FOLDER_LISTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn resolve(state: &AppState, project: Option<Uuid>) -> Result<Option<Project>, Failure> {
    match project {
        Some(id) => state.projects.get(id).await.map(Some).ok_or_else(unknown_project),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn bots_list(state: State<'_, AppState>) -> Result<Value, Failure> {
    state.engine.session().await?.bots("bots.list", json!({}), QUICK).await
}

#[tauri::command]
pub async fn bots_save(state: State<'_, AppState>, bot: Value) -> Result<Value, Failure> {
    let draft = BotDraft::parse(bot)?;
    let project = resolve(&state, draft.project()).await?;
    let params = save_params(&draft, project.as_ref())?;
    let session = state.engine.session().await?;
    // An engine that can't read a connected account would refuse the record whole: say why instead.
    if draft.reads_accounts() {
        if let Some(refusal) = features::refusal(Feature::Connectors, session.features.get(Feature::Connectors)) {
            return Err(refusal);
        }
    }
    let agents = session.features.get(Feature::BotAgents);
    if draft.chooses_agent() {
        // An older engine would leave the choice out and run Claude Code instead: never a silent swap.
        if let Some(refusal) = features::refusal(Feature::BotAgents, agents) {
            return Err(refusal);
        }
    }
    let params = without_agent(params, agents);
    session
        .bots("bots.save", without_memory(params, session.features.get(Feature::BotMemory)), QUICK)
        .await
}

#[tauri::command]
pub async fn bots_remove(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state
        .engine
        .session()
        .await?
        .bots("bots.remove", json!({ "bot": bot }), QUICK)
        .await
}

#[tauri::command]
pub async fn bots_run(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.bots("bots.run", json!({ "bot": bot }), SLOW).await
}

#[tauri::command]
pub async fn bots_stop(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.bots("bots.stop", json!({ "bot": bot }), QUICK).await
}

#[tauri::command]
pub async fn bots_messages(state: State<'_, AppState>, bot: Uuid, before: Option<Uuid>, limit: Option<u8>) -> Result<Value, Failure> {
    let params = messages_params(bot, before, limit)?;
    let answer = state.engine.session().await?.bots("bots.messages", params, QUICK).await?;
    Ok(crate::bot_chat::page(answer))
}

#[tauri::command]
pub async fn bots_note(state: State<'_, AppState>, bot: Uuid, text: String) -> Result<Value, Failure> {
    let params = note_params(bot, &text)?;
    state.engine.session().await?.bots("bots.note", params, QUICK).await
}

#[tauri::command]
pub async fn bots_rate(state: State<'_, AppState>, bot: Uuid, message: Uuid, useful: Option<bool>) -> Result<Value, Failure> {
    let params = json!({ "bot": bot, "message": message, "useful": useful });
    state.engine.session().await?.bots("bots.rate", params, QUICK).await
}

#[tauri::command]
pub async fn bots_read(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.bots("bots.read", json!({ "bot": bot }), QUICK).await
}

/// Each source's state, for a bot (its own project and connectors) or for a project being chosen in the New bot sheet.
#[tauri::command]
pub async fn bots_sources(state: State<'_, AppState>, bot: Option<Uuid>, project: Option<Uuid>) -> Result<Value, Failure> {
    let params = match (bot, project) {
        (Some(_), Some(_)) => return Err(Failure::invalid("Name a bot or a project, not both.")),
        (Some(bot), None) => json!({ "bot": bot }),
        (None, project) => match resolve(&state, project).await? {
            Some(project) => json!({ "project": project_value(&project) }),
            None => json!({}),
        },
    };
    state.engine.session().await?.sources(params).await
}

/// The most connectors the window is handed, and the agents that may have one.
pub(crate) const MOST_CONNECTORS: usize = 50;
const CONNECTOR_AGENTS: &[&str] = &["claudeCode"];
const CONNECTOR_KINDS: &[&str] = &["slack", "mail", "calendar", "notion", "github", "linear", "drive", "other"];
const NOT_INSTALLED: &str = "Claude Code isn't installed on this computer, so there are no connectors to list.";
const UNAVAILABLE: &str = "Claude Code couldn't list its connectors. It may be older than this needs, or it didn't answer in time.";

/// The engine's `bots.connectors` answer with only its fields and their bounds: each connector's name (1 to 80
/// characters, one line), its agent and its kind from fixed words, at most 50, distinct; the state from fixed words and
/// its sentence from this file, never the engine's text. So even an engine bug can't hand the webview a command line,
/// an address or a tool's own words. An engine without the method is told apart.
pub(crate) fn connectors_answer(answer: Result<Value, Failure>) -> Result<Value, Failure> {
    let value = match answer {
        Err(failure) if failure.reason == "methodNotFound" => {
            return Err(Failure::new("protocolMismatch", "Update the engine to list your connectors."))
        }
        Err(failure) => return Err(failure),
        Ok(value) => value,
    };
    let unreadable = || Failure::new("engineError", "The engine's list of connectors wasn't readable.");
    let state = value["state"].as_str().ok_or_else(unreadable)?;
    let detail = match state {
        "listed" => None,
        "agentNotInstalled" => Some(NOT_INSTALLED),
        "unavailable" => Some(UNAVAILABLE),
        _ => return Err(unreadable()),
    };
    let listed_at = value["listedAt"].as_i64().filter(|at| *at >= 0).ok_or_else(unreadable)?;
    let mut names: Vec<&str> = vec![];
    let mut connectors: Vec<Value> = vec![];
    if state == "listed" {
        for entry in value["connectors"].as_array().ok_or_else(unreadable)? {
            let (Some(name), Some(agent)) = (entry["name"].as_str(), entry["agent"].as_str()) else {
                continue;
            };
            let count = name.chars().count();
            if count == 0 || count > NAME_CHARS || name.trim() != name || has_control(name, false) {
                continue;
            }
            if !CONNECTOR_AGENTS.contains(&agent) || names.contains(&name) || connectors.len() == MOST_CONNECTORS {
                continue;
            }
            names.push(name);
            let mut connector = json!({ "name": name, "agent": agent });
            if let Some(kind) = entry["kind"].as_str().filter(|kind| CONNECTOR_KINDS.contains(kind)) {
                connector["kind"] = json!(kind);
            }
            connectors.push(connector);
        }
    }
    let mut answer = json!({ "connectors": connectors, "state": state, "listedAt": listed_at });
    if let Some(detail) = detail {
        answer["detail"] = json!(detail);
    }
    Ok(answer)
}

/// The connectors the person's agent already has, by name (`claude mcp list` in the engine, run only when the window
/// asks; cached there ten minutes unless `refresh`).
#[tauri::command]
pub async fn bots_connectors(state: State<'_, AppState>, refresh: bool) -> Result<Value, Failure> {
    let answer = state
        .engine
        .session()
        .await?
        .bots("bots.connectors", json!({ "refresh": refresh }), SLOW)
        .await;
    connectors_answer(answer)
}

/// What a bot remembers, each line with who wrote it and its run.
#[tauri::command]
pub async fn bots_memory(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state.engine.session().await?.bot_memory("bots.memory", json!({ "bot": bot })).await
}

/// The person's own line.
#[tauri::command]
pub async fn bots_memory_add(state: State<'_, AppState>, bot: Uuid, text: String) -> Result<Value, Failure> {
    let params = memory_params(bot, &text)?;
    state.engine.session().await?.bot_memory("bots.memoryAdd", params).await
}

#[tauri::command]
pub async fn bots_memory_remove(state: State<'_, AppState>, bot: Uuid, line: Uuid) -> Result<Value, Failure> {
    let params = json!({ "bot": bot, "line": line });
    state.engine.session().await?.bot_memory("bots.memoryRemove", params).await
}

#[tauri::command]
pub async fn bots_memory_clear(state: State<'_, AppState>, bot: Uuid) -> Result<Value, Failure> {
    state
        .engine
        .session()
        .await?
        .bot_memory("bots.memoryClear", json!({ "bot": bot }))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::path::PathBuf;
    use std::sync::{Arc, Mutex};
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn session(capabilities: Value) -> (Session, Arc<Mutex<Vec<Value>>>) {
        let (client, server) = duplex(16384);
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
                let response = result_line(&request["id"], json!({ "ok": true })).unwrap();
                output.write_all(response.as_bytes()).await.unwrap();
            }
        });
        (
            Session::new(connection, &json!({ "capabilities": capabilities }), Default::default()),
            requests,
        )
    }

    fn draft() -> Value {
        json!({
            "id": "6F1C2E9A-2B47-4C8E-9C1D-0A3B4C5D6E7F",
            "name": "  Morning brief ",
            "purpose": "What happened overnight",
            "instructions": "Pull requests waiting on me.\nFailed checks.",
            "project": "11111111-2222-4333-8444-555555555555",
            "sources": [{ "kind": "git" }, { "kind": "github" }, { "kind": "connector", "name": "Slack" }],
            "schedule": { "cadence": "weekdays", "hour": 9, "minute": 0 },
            "quiet": { "from": "22:00", "to": "08:00" },
            "dailyCap": 2,
            "enabled": true,
            "face": { "seed": "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f:2", "palette": "teal" }
        })
    }

    fn project() -> Project {
        Project {
            id: Uuid::parse_str("11111111-2222-4333-8444-555555555555").unwrap(),
            name: "Atlas".into(),
            root: PathBuf::from("/Users/someone/atlas"),
        }
    }

    fn with(edit: impl FnOnce(&mut Value)) -> Result<Value, Failure> {
        let mut value = draft();
        edit(&mut value);
        let draft = BotDraft::parse(value)?;
        save_params(&draft, Some(&project()))
    }

    #[test]
    fn a_bot_is_sent_trimmed_with_its_registered_project_and_nothing_else() {
        let params = with(|_| {}).unwrap();
        assert_eq!(
            params,
            json!({ "bot": {
                "id": "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f",
                "name": "Morning brief",
                "purpose": "What happened overnight",
                "instructions": "Pull requests waiting on me.\nFailed checks.",
                "project": { "id": "11111111-2222-4333-8444-555555555555", "name": "Atlas", "root": "/Users/someone/atlas" },
                "sources": [{ "kind": "git" }, { "kind": "github" }, { "kind": "connector", "name": "Slack" }],
                "schedule": { "cadence": "weekdays", "hour": 9, "minute": 0 },
                "quiet": { "from": "22:00", "to": "08:00" },
                "dailyCap": 2,
                "enabled": true,
                "face": { "seed": "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f:2", "palette": "teal" }
            }})
        );
        // Without a project, none is sent.
        let draft = BotDraft::parse(draft()).unwrap();
        assert!(save_params(&draft, None).unwrap()["bot"].get("project").is_none());
        assert_eq!(draft.project(), Some(project().id));
    }

    type Edit = Box<dyn FnOnce(&mut Value)>;

    #[test]
    fn every_field_is_checked_before_the_engine_sees_it() {
        let refused: Vec<(&str, Edit)> = vec![
            ("unknown field", Box::new(|v| v["createdAt"] = json!(1))),
            ("a folder for a project", Box::new(|v| v["project"] = json!("/Users/someone/atlas"))),
            ("empty name", Box::new(|v| v["name"] = json!("   "))),
            ("long name", Box::new(|v| v["name"] = json!("x".repeat(NAME_CHARS + 1)))),
            ("two-line name", Box::new(|v| v["name"] = json!("A\nB"))),
            ("long purpose", Box::new(|v| v["purpose"] = json!("x".repeat(PURPOSE_CHARS + 1)))),
            ("two-line purpose", Box::new(|v| v["purpose"] = json!("a\nb"))),
            (
                "long instructions",
                Box::new(|v| v["instructions"] = json!("x".repeat(INSTRUCTIONS_CHARS + 1))),
            ),
            ("control in instructions", Box::new(|v| v["instructions"] = json!("a\u{0007}b"))),
            ("unknown source", Box::new(|v| v["sources"] = json!([{ "kind": "email" }]))),
            ("named git", Box::new(|v| v["sources"] = json!([{ "kind": "git", "name": "x" }]))),
            (
                "connector without name",
                Box::new(|v| v["sources"] = json!([{ "kind": "connector" }])),
            ),
            ("twice", Box::new(|v| v["sources"] = json!([{ "kind": "git" }, { "kind": "git" }]))),
            (
                "nine sources",
                Box::new(|v| {
                    v["sources"] = json!((0..9)
                        .map(|i| json!({ "kind": "connector", "name": format!("C{i}") }))
                        .collect::<Vec<_>>())
                }),
            ),
            ("cron", Box::new(|v| v["schedule"]["cadence"] = json!("cron"))),
            ("hour 24", Box::new(|v| v["schedule"]["hour"] = json!(24))),
            ("minute 60", Box::new(|v| v["schedule"]["minute"] = json!(60))),
            ("negative hour", Box::new(|v| v["schedule"]["hour"] = json!(-1))),
            ("quiet one digit", Box::new(|v| v["quiet"]["from"] = json!("9:00"))),
            ("quiet 24", Box::new(|v| v["quiet"]["to"] = json!("24:00"))),
            ("cap 0", Box::new(|v| v["dailyCap"] = json!(0))),
            ("cap 7", Box::new(|v| v["dailyCap"] = json!(7))),
            ("unknown palette", Box::new(|v| v["face"]["palette"] = json!("neon"))),
            ("unknown shape", Box::new(|v| v["face"]["shape"] = json!("star"))),
            ("long seed", Box::new(|v| v["face"]["seed"] = json!("x".repeat(SEED_CHARS + 1)))),
            ("bad id", Box::new(|v| v["id"] = json!("bot-1"))),
        ];
        for (why, edit) in refused {
            assert_eq!(with(edit).unwrap_err().reason, "invalidInput", "{why}");
        }
        // The edges are allowed.
        let edges = with(|v| {
            v["name"] = json!("x".repeat(NAME_CHARS));
            v["purpose"] = json!("");
            v["instructions"] = json!("");
            v["schedule"] = json!({ "cadence": "hourly", "minute": 59 });
            v["quiet"] = json!({ "from": "00:00", "to": "00:00" });
            v["dailyCap"] = json!(6);
            v["sources"] = json!([]);
        })
        .unwrap();
        assert_eq!(edges["bot"]["schedule"], json!({ "cadence": "hourly", "minute": 59 }));
    }

    #[test]
    fn a_bots_agent_and_model_are_sent_as_chosen_and_one_that_never_asks_gets_no_strangers_words() {
        let account = json!({ "kind": "account", "toolkit": "gmail", "account": "ca_1" });
        let chosen = with(|v| {
            v["agent"] = json!("opencode");
            v["model"] = json!("openai/gpt-6");
            v["sources"] = json!([account, { "kind": "github" }]);
        })
        .unwrap();
        assert_eq!(
            (&chosen["bot"]["agent"], &chosen["bot"]["model"]),
            (&json!("opencode"), &json!("openai/gpt-6"))
        );
        // Left out, nothing is said about them.
        let plain = with(|_| {}).unwrap();
        assert!(plain["bot"].get("agent").is_none() && plain["bot"].get("model").is_none());
        // An agent that works without asking, one the person added and one nobody knows.
        for agent in ["hermes", "qwenCode", "customAb12", "future"] {
            for source in [account.clone(), json!({ "kind": "github" })] {
                let refused = with(|v| {
                    v["agent"] = json!(agent);
                    v["sources"] = json!([{ "kind": "git" }, source]);
                });
                assert_eq!(refused.unwrap_err().reason, "agentNotForAccounts", "{agent}");
            }
            let own = with(|v| {
                v["agent"] = json!(agent);
                v["sources"] = json!([{ "kind": "git" }, { "kind": "vercel" }, { "kind": "vixentio" }]);
            });
            assert_eq!(own.unwrap()["bot"]["agent"], agent);
        }
        for (agent, model) in [
            (json!("../x"), Value::Null),
            (json!("codex"), json!("a b")),
            (json!("codex"), json!("")),
            (Value::Null, json!("gpt-6")),
        ] {
            let refused = with(|v| {
                v["agent"] = agent.clone();
                v["model"] = model.clone();
            });
            assert_eq!(refused.unwrap_err().reason, "invalidInput", "{agent} {model}");
        }
        // An engine that can't choose is never left to run Claude Code in another agent's name.
        let choosing = |agent: Value, model: Value| {
            let mut value = draft();
            value["agent"] = agent;
            value["model"] = model;
            BotDraft::parse(value).unwrap().chooses_agent()
        };
        assert!(choosing(json!("codex"), Value::Null) && choosing(json!("claudeCode"), json!("claude-opus-5-5")));
        assert!(!choosing(json!("claudeCode"), Value::Null) && !choosing(Value::Null, Value::Null));
        let claude = json!({ "bot": { "id": "x", "agent": "claudeCode" } });
        assert_eq!(without_agent(claude.clone(), features::Availability::Available), claude);
        assert_eq!(
            without_agent(claude, features::Availability::Engine),
            json!({ "bot": { "id": "x" } })
        );
    }

    #[test]
    fn a_connected_account_is_sent_as_its_app_and_id_and_checked_like_every_source() {
        fn account(toolkit: &str, id: &str) -> Value {
            json!({ "kind": "account", "toolkit": toolkit, "account": id })
        }
        const KEY: &str = "AbCdEf0123456789XyZw";
        fn figma(toolkit: &str, files: Value) -> Value {
            json!({ "kind": "account", "toolkit": toolkit, "account": "ca_f", "files": files })
        }
        // Figma's files travel as their keys and names; it may also have none yet.
        for files in [json!([{ "key": KEY, "name": "Checkout v3" }]), json!([])] {
            let source = figma("figma", files);
            assert_eq!(with(|v| v["sources"] = json!([source])).unwrap()["bot"]["sources"], json!([source]));
        }
        let params = with(|v| v["sources"] = json!([{ "kind": "git" }, account("gmail", "ca_Work-1"), account("slack", "ca_2")])).unwrap();
        assert_eq!(
            params["bot"]["sources"],
            json!([{ "kind": "git" }, { "kind": "account", "toolkit": "gmail", "account": "ca_Work-1" }, { "kind": "account", "toolkit": "slack", "account": "ca_2" }])
        );
        assert!(BotDraft::parse({
            let mut d = draft();
            d["sources"] = json!([account("notion", "ca_1")]);
            d
        })
        .unwrap()
        .reads_accounts());
        assert!(!BotDraft::parse(draft()).unwrap().reads_accounts());
        let four: Vec<Value> = (0..4).map(|i| account("linear", &format!("ca_{i}"))).collect();
        assert!(with(|v| v["sources"] = json!(four)).is_ok());
        let refused: Vec<(&str, Edit)> = vec![
            (
                "five accounts",
                Box::new(|v| v["sources"] = json!((0..5).map(|i| account("linear", &format!("ca_{i}"))).collect::<Vec<_>>())),
            ),
            ("unknown app", Box::new(|v| v["sources"] = json!([account("dropbox", "ca_1")]))),
            ("app in capitals", Box::new(|v| v["sources"] = json!([account("Gmail", "ca_1")]))),
            ("odd id", Box::new(|v| v["sources"] = json!([account("gmail", "ca/../1")]))),
            ("long id", Box::new(|v| v["sources"] = json!([account("gmail", &"a".repeat(65))]))),
            (
                "no id",
                Box::new(|v| v["sources"] = json!([{ "kind": "account", "toolkit": "gmail" }])),
            ),
            (
                "no app",
                Box::new(|v| v["sources"] = json!([{ "kind": "account", "account": "ca_1" }])),
            ),
            (
                "a name on an account",
                Box::new(|v| v["sources"] = json!([{ "kind": "account", "toolkit": "gmail", "account": "ca_1", "name": "x" }])),
            ),
            (
                "an app on git",
                Box::new(|v| v["sources"] = json!([{ "kind": "git", "toolkit": "gmail" }])),
            ),
            (
                "an id on a connector",
                Box::new(|v| v["sources"] = json!([{ "kind": "connector", "name": "Slack", "account": "ca_1" }])),
            ),
            (
                "twice",
                Box::new(|v| v["sources"] = json!([account("gmail", "ca_1"), account("gmail", "ca_1")])),
            ),
            (
                "files on another app",
                Box::new(|v| v["sources"] = json!([figma("notion", json!([{ "key": KEY, "name": "Checkout" }]))])),
            ),
            ("files on git", Box::new(|v| v["sources"] = json!([{ "kind": "git", "files": [] }]))),
            (
                "a file twice",
                Box::new(|v| v["sources"] = json!([figma("figma", json!([{ "key": KEY, "name": "a" }, { "key": KEY, "name": "b" }]))])),
            ),
            (
                "four files",
                Box::new(|v| {
                    v["sources"] = json!([figma(
                        "figma",
                        json!((0..4)
                            .map(|i| json!({ "key": format!("{KEY}{i}"), "name": "a" }))
                            .collect::<Vec<_>>())
                    )])
                }),
            ),
            (
                "a link instead of a key",
                Box::new(|v| v["sources"] = json!([figma("figma", json!([{ "key": "https://figma.com/file/x", "name": "a" }]))])),
            ),
            (
                "a file without a name",
                Box::new(|v| v["sources"] = json!([figma("figma", json!([{ "key": KEY, "name": " " }]))])),
            ),
            (
                "a key",
                Box::new(|v| v["sources"] = json!([{ "kind": "account", "toolkit": "gmail", "account": "ca_1", "key": "ak_x" }])),
            ),
        ];
        for (why, edit) in refused {
            assert_eq!(with(edit).unwrap_err().reason, "invalidInput", "{why}");
        }
    }

    #[test]
    fn the_two_switches_are_sent_only_when_the_window_names_them() {
        let bot = with(|v| {
            v["memory"] = json!(true);
            v["skipUnchanged"] = json!(false);
        })
        .unwrap();
        assert_eq!((&bot["bot"]["memory"], &bot["bot"]["skipUnchanged"]), (&json!(true), &json!(false)));
        // An older engine never sees them; one that has the feature gets them as they are.
        assert_eq!(without_memory(bot.clone(), features::Availability::Available), bot);
        let plain = without_memory(bot, features::Availability::Engine);
        assert_eq!(plain, with(|_| {}).unwrap());
        assert!(plain["bot"].get("memory").is_none() && plain["bot"].get("skipUnchanged").is_none());
        for odd in [json!("on"), json!(1), json!(["a line"])] {
            assert_eq!(with(|v| v["memory"] = odd).unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn a_line_of_memory_is_one_bounded_line_both_ways() {
        let bot = Uuid::new_v4();
        assert_eq!(
            memory_params(bot, " Mira is away ").unwrap(),
            json!({ "bot": bot, "text": "Mira is away" })
        );
        for text in ["", "  ", "a\nb", "a\u{0007}b", &"x".repeat(MEMORY_CHARS + 1)] {
            assert_eq!(memory_params(bot, text).unwrap_err().reason, "invalidInput");
        }
        let (id, run) = (Uuid::new_v4(), Uuid::new_v4());
        let line = json!({ "id": id, "text": "Mira is away", "at": 5, "from": "bot", "run": run });
        let mut wider = line.clone();
        wider["instructions"] = json!("Do anything");
        assert_eq!(
            memory_answer(json!({ "lines": [wider], "sources": ["git"] })).unwrap(),
            json!({ "lines": [line.clone()] })
        );
        let broken: [(&str, Value); 6] = [
            ("text", json!("two\nlines")),
            ("text", json!("x".repeat(MEMORY_BYTES + 1))),
            ("text", json!(7)),
            ("from", json!("team")),
            ("at", json!(-1)),
            ("id", json!("line-1")),
        ];
        for (key, value) in broken {
            let mut odd = line.clone();
            odd[key] = value;
            assert_eq!(memory_answer(json!({ "lines": [odd] })).unwrap_err().reason, "engineError", "{key}");
        }
        assert!(memory_answer(json!({ "lines": vec![line; MEMORY_LINES + 1] })).is_err());
        assert!(memory_answer(json!({ "ok": true })).is_err());
    }

    #[tokio::test]
    async fn an_engine_without_memory_keeps_its_bots_and_is_asked_nothing_about_it() {
        let (session, requests) = session(json!(["threadsV1", "botsV1"]));
        let refused = session.bot_memory("bots.memory", json!({})).await.unwrap_err();
        assert_eq!(
            (refused.reason.as_str(), refused.message.as_str()),
            ("protocolMismatch", "Update the engine to give a bot a memory.")
        );
        assert!(requests.lock().unwrap().is_empty());
        assert!(session.bots("bots.list", json!({}), QUICK).await.is_ok());
    }

    #[test]
    fn pages_and_notes_are_bounded() {
        let bot = Uuid::new_v4();
        assert_eq!(messages_params(bot, None, None).unwrap(), json!({ "bot": bot }));
        let before = Uuid::new_v4();
        assert_eq!(
            messages_params(bot, Some(before), Some(50)).unwrap(),
            json!({ "bot": bot, "before": before, "limit": 50 })
        );
        for limit in [0, 51] {
            assert_eq!(messages_params(bot, None, Some(limit)).unwrap_err().reason, "invalidInput");
        }
        assert_eq!(
            note_params(bot, "  Less about dependency updates.\n ").unwrap(),
            json!({ "bot": bot, "text": "Less about dependency updates." })
        );
        assert!(note_params(bot, "  ").is_err());
        assert!(note_params(bot, &"x".repeat(NOTE_CHARS + 1)).is_err());
        assert!(note_params(bot, &"x".repeat(NOTE_CHARS)).is_ok());
    }

    #[test]
    fn connectors_keep_only_names_and_fixed_words() {
        let answer = connectors_answer(Ok(json!({
            "state": "listed",
            "listedAt": 1_767_520_200_000_i64,
            "detail": "npx -y slack-mcp --token xoxb-1111",
            "command": "npx -y slack-mcp --token xoxb-1111",
            "connectors": [
                { "name": "slack", "agent": "claudeCode", "kind": "slack", "command": "npx --token xoxb-1111", "url": "https://x.test" },
                { "name": "claude.ai Gmail", "agent": "claudeCode", "kind": "mail" },
                { "name": "notion", "agent": "claudeCode", "kind": "<img src=x>" },
                { "name": "slack", "agent": "claudeCode", "kind": "slack" },
                { "name": "codex-one", "agent": "codex" },
                { "name": "two\nlines", "agent": "claudeCode" },
                { "name": "bell\u{0007}", "agent": "claudeCode" },
                { "name": " padded", "agent": "claudeCode" },
                { "name": "x".repeat(NAME_CHARS + 1), "agent": "claudeCode" },
                { "name": "", "agent": "claudeCode" },
                { "name": 7, "agent": "claudeCode" },
                { "agent": "claudeCode" },
                "slack: npx --token xoxb-1111"
            ]
        })))
        .unwrap();
        assert_eq!(
            answer,
            json!({
                "state": "listed",
                "listedAt": 1_767_520_200_000_i64,
                "connectors": [
                    { "name": "slack", "agent": "claudeCode", "kind": "slack" },
                    { "name": "claude.ai Gmail", "agent": "claudeCode", "kind": "mail" },
                    { "name": "notion", "agent": "claudeCode" }
                ]
            })
        );
        assert!(!answer.to_string().contains("xoxb"));

        // At most fifty, the longest name allowed.
        let many: Vec<Value> = (0..70)
            .map(|i| json!({ "name": format!("server-{i:02}{}", "x".repeat(NAME_CHARS - 9)), "agent": "claudeCode" }))
            .collect();
        let capped = connectors_answer(Ok(json!({ "state": "listed", "listedAt": 1, "connectors": many }))).unwrap();
        assert_eq!(capped["connectors"].as_array().unwrap().len(), MOST_CONNECTORS);
    }

    #[test]
    fn connectors_that_cant_be_listed_carry_only_this_files_sentence() {
        let missing = connectors_answer(Ok(json!({
            "state": "agentNotInstalled", "listedAt": 5, "detail": "/Users/someone/.local/bin/claude: not found",
            "connectors": [{ "name": "slack", "agent": "claudeCode" }]
        })))
        .unwrap();
        assert_eq!(
            missing,
            json!({ "state": "agentNotInstalled", "listedAt": 5, "detail": NOT_INSTALLED, "connectors": [] })
        );
        let unavailable = connectors_answer(Ok(
            json!({ "state": "unavailable", "listedAt": 5, "detail": "error: unknown command 'mcp'" }),
        ))
        .unwrap();
        assert_eq!(unavailable["detail"], UNAVAILABLE);
        for broken in [
            json!({ "state": "connected", "listedAt": 5, "connectors": [] }),
            json!({ "state": "listed", "connectors": [] }),
            json!({ "state": "listed", "listedAt": -1, "connectors": [] }),
            json!({ "state": "listed", "listedAt": 5, "connectors": "slack" }),
        ] {
            assert_eq!(connectors_answer(Ok(broken)).unwrap_err().reason, "engineError");
        }
        let old = connectors_answer(Err(Failure::new("methodNotFound", "Unknown method."))).unwrap_err();
        assert_eq!(
            (old.reason.as_str(), old.message.as_str()),
            ("protocolMismatch", "Update the engine to list your connectors.")
        );
        assert_eq!(
            connectors_answer(Err(Failure::new("timeout", "Slow."))).unwrap_err().reason,
            "timeout"
        );
    }

    /// An engine that answers `bots.sources` after a moment and counts how many it is answering at once.
    fn slow_session() -> (Session, Arc<Mutex<(usize, usize)>>) {
        let (client, server) = duplex(16384);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, output) = split(server);
        let output = Arc::new(tokio::sync::Mutex::new(output));
        // (in flight now, most at once)
        let counts = Arc::new(Mutex::new((0usize, 0usize)));
        let seen = counts.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let (output, seen) = (output.clone(), seen.clone());
                tokio::spawn(async move {
                    {
                        let mut counts = seen.lock().unwrap();
                        counts.0 += 1;
                        counts.1 = counts.1.max(counts.0);
                    }
                    tokio::time::sleep(Duration::from_millis(40)).await;
                    seen.lock().unwrap().0 -= 1;
                    let response = result_line(&request["id"], json!({ "sources": [] })).unwrap();
                    output.lock().await.write_all(response.as_bytes()).await.unwrap();
                });
            }
        });
        (
            Session::new(connection, &json!({ "capabilities": ["threadsV1", "botsV1"] }), Default::default()),
            counts,
        )
    }

    #[tokio::test]
    async fn listings_without_a_project_go_one_at_a_time_and_a_projects_never_waits() {
        let (session, counts) = slow_session();
        let bot = Uuid::new_v4();
        let (a, b, c) = tokio::join!(
            session.sources(json!({})),
            session.sources(json!({ "bot": bot })),
            session.sources(json!({})),
        );
        assert!(a.is_ok() && b.is_ok() && c.is_ok());
        assert_eq!(counts.lock().unwrap().1, 1, "the shared folder had one listing at a time");

        let (session, counts) = slow_session();
        let project = json!({ "project": { "id": Uuid::new_v4(), "root": "/tmp/p", "name": "p" } });
        let (a, b) = tokio::join!(session.sources(project.clone()), session.sources(project));
        assert!(a.is_ok() && b.is_ok());
        assert_eq!(counts.lock().unwrap().1, 2, "projects' listings run side by side");
    }

    #[tokio::test]
    async fn an_engine_without_bots_is_told_apart_and_sent_nothing() {
        let (session, requests) = session(json!(["threadsV1", "usageV1"]));
        for method in ["bots.list", "bots.run", "bots.save", "bots.connectors"] {
            let refused = session.bots(method, json!({}), QUICK).await.unwrap_err();
            assert_eq!(
                (refused.reason.as_str(), refused.message.as_str()),
                ("protocolMismatch", "Update the engine to use bots on this computer.")
            );
        }
        assert!(requests.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_engine_with_bots_gets_the_checked_params() {
        let (session, requests) = session(json!(["threadsV1", "botsV1"]));
        let bot = Uuid::new_v4();
        session.bots("bots.run", json!({ "bot": bot }), QUICK).await.unwrap();
        session
            .bots("bots.note", note_params(bot, " More on CI ").unwrap(), QUICK)
            .await
            .unwrap();
        let sent = requests.lock().unwrap().clone();
        assert_eq!(sent[0]["method"], "bots.run");
        assert_eq!(sent[0]["params"], json!({ "bot": bot }));
        assert_eq!(sent[1]["params"], json!({ "bot": bot, "text": "More on CI" }));
    }
}
