//! Search over the sessions the person had outside Vix Code, and what an agent may find in earlier sessions of its own
//! project (docs/security-notes.md › Sessions from outside Vix Code).
//!
//! Two switches, both off until the person turns them on and says yes in a native dialog: one reads their Claude Code
//! and Codex sessions into an index on this computer (session_index.rs), the other lets their agents search that index.
//! Turning the first off removes the index and turns the second off.
//!
//! An agent asks through the engine (`history.search`, `history.get`), which only passes on what a person's own lane on
//! this computer asked. Rust doesn't take its word for it: the lane must be one this session started or put back, in a
//! project of this computer, and not a team's. What it finds is that project's alone.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::commands::AppState;
use crate::confirm::{display_name, Confirmations, Question};
use crate::failure::Failure;
use crate::lane_history::{item_words, Within};
use crate::needle::{snippet, Needle};
use crate::projects::Project;
use crate::restore::{write_atomically, Requests};
use crate::session_index::{Answer, Page, Query, SessionIndex};
use crate::terminal::{Place, Size, Terminals};
use crate::terminal_launch::Launch;
use crate::terminal_saved::redact;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Settings {
    /// Read the person's sessions from outside Vix Code into the index.
    #[serde(default)]
    outside: bool,
    /// The person's agents may search them too.
    #[serde(default)]
    agents: bool,
}

pub struct SessionSearch {
    file: PathBuf,
    settings: Mutex<Settings>,
    pub(crate) index: Arc<SessionIndex>,
    /// Held across a question and what it changes, so a second call waits and sees what the first one did.
    changing: tokio::sync::Mutex<()>,
}

impl SessionSearch {
    /// Reads the switches. A file that doesn't read counts as both off.
    pub(crate) fn new(file: PathBuf, index: Arc<SessionIndex>) -> Self {
        let read = std::fs::read(&file)
            .ok()
            .and_then(|data| serde_json::from_slice::<Settings>(&data).ok());
        let settings = read.unwrap_or_default();
        SessionSearch {
            file,
            settings: Mutex::new(Settings {
                agents: settings.agents && settings.outside,
                ..settings
            }),
            index,
            changing: tokio::sync::Mutex::new(()),
        }
    }

    fn settings(&self) -> Settings {
        *self.settings.lock().unwrap()
    }

    /// At launch: goes on with the index, or removes what is left of one (a quit right after it was turned off).
    pub(crate) fn begin(&self) {
        self.index.go_on(self.settings().outside);
    }

    /// Whether agents may read the person's outside sessions.
    fn agents_may(&self) -> bool {
        let settings = self.settings();
        settings.outside && settings.agents
    }

    async fn change(&self, confirmations: &Confirmations, outside: Option<bool>, agents: Option<bool>) -> Result<(), Failure> {
        let _one = self.changing.lock().await;
        let old = self.settings();
        let outside = outside.unwrap_or(old.outside);
        let new = Settings {
            outside,
            agents: outside && agents.unwrap_or(old.agents),
        };
        if agents == Some(true) && !outside {
            return Err(Failure::invalid("Turn on searching your sessions first."));
        }
        if new.outside && !old.outside {
            confirmations.require(Some(outside_question())).await?;
        }
        if new.agents && !old.agents {
            confirmations.require(Some(agents_question())).await?;
        }
        if new == old {
            return Ok(());
        }
        // Off holds at once, whatever happens to the file.
        if !new.outside {
            *self.settings.lock().unwrap() = new;
            self.index.set(false);
        }
        write_atomically(&self.file, &serde_json::to_vec(&new).unwrap_or_default())
            .map_err(|_| Failure::new("storage", "Vix Code couldn't save that setting."))?;
        *self.settings.lock().unwrap() = new;
        if new.outside && !old.outside {
            self.index.set(true);
        }
        Ok(())
    }

    fn state(&self) -> Value {
        let settings = self.settings();
        let mut state = json!(self.index.state());
        state["outside"] = json!(settings.outside);
        state["agents"] = json!(settings.agents);
        // Which agents keep sessions here is looked up only once the person has turned this on.
        state["found"] = json!(if settings.outside { self.index.agents() } else { vec![] });
        state
    }
}

fn outside_question() -> Question {
    Question {
        title: "Search your Claude Code and Codex sessions?".into(),
        message: "Vix Code reads the conversations these two keep on this computer (in .claude/projects and .codex/sessions) and \
                  makes its own index of what was said, without passwords and keys it recognises. It never changes those files, and \
                  nothing leaves this computer. Turning this off deletes the index."
            .into(),
        allow: "Turn On".into(),
    }
}

fn agents_question() -> Question {
    Question {
        title: "Let agents search these sessions too?".into(),
        message: "An agent in one of your own requests can then search the Claude Code and Codex sessions you had in the same project. \
                  What it finds goes to the company whose model it runs on, like the rest of its chat. Agents in team requests, on \
                  hosted runs and in bots never can."
            .into(),
        allow: "Allow".into(),
    }
}

// MARK: What the window asks

fn lost() -> Failure {
    Failure::new("storage", "Vix Code couldn't read its index of your sessions.")
}

fn agent_id(agent: &str) -> Result<&'static str, Failure> {
    crate::outside_sessions::reader(agent)
        .map(|reader| reader.agent)
        .ok_or_else(|| Failure::invalid("That agent's sessions can't be read."))
}

/// The two switches and what the index holds. `refresh` looks for new sessions soon.
#[tauri::command]
pub(crate) async fn session_search_state(search: State<'_, Arc<SessionSearch>>, refresh: bool) -> Result<Value, Failure> {
    if refresh && search.settings().outside {
        search.index.refresh();
    }
    Ok(search.state())
}

/// Turns a switch on, after a native question, or off. Turning `outside` off deletes the index.
#[tauri::command]
pub(crate) async fn session_search_set(
    search: State<'_, Arc<SessionSearch>>,
    confirmations: State<'_, Arc<Confirmations>>,
    outside: Option<bool>,
    agents: Option<bool>,
) -> Result<Value, Failure> {
    search.change(&confirmations, outside, agents).await?;
    Ok(search.state())
}

#[tauri::command]
pub(crate) async fn session_search(
    state: State<'_, AppState>,
    search: State<'_, Arc<SessionSearch>>,
    query: String,
    project: Option<Uuid>,
    agent: Option<String>,
    since: Option<u64>,
    limit: Option<u32>,
) -> Result<Answer, Failure> {
    let agent = agent.as_deref().map(agent_id).transpose()?;
    let projects = state.projects.list().await;
    let index = search.index.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let asked = Query {
            words: &query,
            project,
            agent,
            since,
            limit: limit.unwrap_or(50) as usize,
        };
        index.search(&asked, &projects)
    })
    .await
    .map_err(|_| lost())
}

/// Messages of one session, from message `from` (none: its last ones), read-only.
#[tauri::command]
pub(crate) async fn session_read(
    state: State<'_, AppState>,
    search: State<'_, Arc<SessionSearch>>,
    agent: String,
    session: Uuid,
    from: Option<u32>,
    limit: Option<u32>,
) -> Result<Page, Failure> {
    let agent = agent_id(&agent)?;
    let projects = state.projects.list().await;
    let index = search.index.clone();
    let limit = limit.unwrap_or(crate::session_index::MOST_PAGE as u32) as usize;
    tauri::async_runtime::spawn_blocking(move || index.page(agent, session, from, limit, &projects))
        .await
        .map_err(|_| lost())?
}

/// Goes on with a copy of a session in its agent's own CLI, in a new terminal page of the project whose folder it worked
/// in. The webview names the session; its agent, folder and project are Rust's own records.
#[tauri::command]
pub(crate) async fn session_continue(
    state: State<'_, AppState>,
    search: State<'_, Arc<SessionSearch>>,
    terminals: State<'_, Arc<Terminals>>,
    agent: String,
    session: Uuid,
    cols: u16,
    rows: u16,
) -> Result<Value, Failure> {
    let size = Size::checked(cols, rows)?;
    let (project, launch) = resumable(&search.index, agent_id(&agent)?, session, &state.projects.list().await)?;
    terminals.project_folder(project)?;
    let engine = state.engine.session().await.ok();
    let launch = launch.located(engine.as_ref()).await?;
    let (page, id, title) = terminals.open_place(Place::Project(project), &launch, size).await?;
    Ok(json!({ "page": page, "id": id, "title": title, "project": project }))
}

fn resumable(index: &SessionIndex, agent: &str, session: Uuid, projects: &[Project]) -> Result<(Uuid, Launch), Failure> {
    let folder = index
        .folder_of(agent, session)
        .ok_or_else(|| Failure::new("sessionNotFound", "That session's file isn't on this computer any more."))?;
    let project = crate::session_index::project_at(&folder, projects)
        .ok_or_else(|| Failure::new("projectNotFound", "The folder this session worked in isn't one of your projects."))?;
    if !folder.is_dir() {
        return Err(Failure::new(
            "folderMissing",
            "The folder this session worked in isn't there any more.",
        ));
    }
    let launch = Launch::Outside {
        agent: agent.to_owned(),
        session,
        folder,
    };
    Ok((project.id, launch))
}

// MARK: What an agent asks

/// The text around a hit, in characters, as the tool says it (the engine's `vixentio_history_get`).
const EXCERPT: usize = 1_200;
const MOST_HITS: usize = 10;
/// History items looked at for one search, before the best are chosen.
const LOOKED_AT: usize = 60;

/// `history.search` and `history.get` from the engine: a lane's agent looks for words in earlier sessions of its project.
pub(crate) async fn handle_history(app: &AppHandle, method: &str, params: Value) -> Result<Value, Failure> {
    let state = app.try_state::<AppState>().ok_or_else(not_allowed)?;
    let thread = params["thread"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(not_allowed)?;
    let session = state.engine.session().await.map_err(|_| not_allowed())?;
    let project = asking_project(&session, thread).await?;
    let projects = state.projects.list().await;
    let search = app.state::<Arc<SessionSearch>>().inner().clone();
    let requests = app.state::<Arc<Requests>>().inner().clone();
    let method = method.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let asked = Asked {
            requests: &requests,
            outside: search.agents_may().then_some(&*search.index),
            projects: &projects,
            project,
            thread,
        };
        match method.as_str() {
            "history.search" => {
                let limit = params["limit"].as_u64().unwrap_or(5).clamp(1, MOST_HITS as u64) as usize;
                Ok(asked.search(params["query"].as_str().unwrap_or_default(), limit))
            }
            _ => asked.excerpt(params["id"].as_str().unwrap_or_default()),
        }
    })
    .await
    .map_err(|_| lost())?
}

fn not_allowed() -> Failure {
    Failure::new("historyUnavailable", "Searching earlier sessions isn't available in this request.")
}

/// The project of a lane whose agent may search: one this session started or put back on this computer, and not a team's.
/// A bot's run, a hosted run and a cloud run aren't lanes this session knows.
async fn asking_project(session: &crate::engine::Session, thread: Uuid) -> Result<Uuid, Failure> {
    // A team's lane is marked as one before its project is known (engine.rs), so there is no moment in between.
    let project = session.project_of(thread).await.ok_or_else(not_allowed)?;
    if session.team_lane(thread).await {
        return Err(not_allowed());
    }
    Ok(project)
}

struct Asked<'a> {
    requests: &'a Requests,
    outside: Option<&'a SessionIndex>,
    projects: &'a [Project],
    project: Uuid,
    thread: Uuid,
}

struct Hit {
    whole: bool,
    at: Option<u64>,
    value: Value,
}

/// An item's own name in a hit's id: ids are the agents' and can be long.
fn item_key(item: &Value) -> Option<String> {
    let sum = ring::digest::digest(&ring::digest::SHA256, item["id"].as_str()?.as_bytes());
    Some(sum.as_ref()[..8].iter().map(|byte| format!("{byte:02x}")).collect())
}

/// What a person or an agent said; the tools' lines and the app's notices aren't searched for agents.
fn said(item: &Value) -> Option<(&'static str, &str)> {
    let who = match item["kind"].as_str()? {
        "you" => "person",
        "agent" => "agent",
        _ => return None,
    };
    Some((who, item_words(item)?))
}

impl Asked<'_> {
    fn search(&self, query: &str, limit: usize) -> Value {
        let Some(needle) = Needle::new(query) else {
            return json!({ "hits": [], "more": false });
        };
        let mut hits: Vec<Hit> = vec![];
        let mut seen = std::collections::HashSet::new();
        let lanes = self.requests.lanes_beside(self.project, self.thread);
        let mut take = |thread: Uuid, title: &str, item: &Value| {
            let Some((who, text)) = said(item).filter(|(_, text)| needle.find(text).is_some()) else {
                return;
            };
            // Found again in the words as they may be shown: what was taken out can't be a hit.
            let text = redact(text);
            let (Some(found), Some(key)) = (needle.find(&text), item_key(item)) else {
                return;
            };
            if !seen.insert((thread, key.clone())) {
                return;
            }
            let at = item["at"].as_u64();
            hits.push(Hit {
                whole: found.whole,
                at,
                value: json!({
                    "id": format!("lane:{thread}:{key}:{}", found.start),
                    "title": display_name(&redact(title), 120),
                    "who": who,
                    "at": at,
                    "quote": snippet(&text, found.start),
                }),
            });
        };
        for lane in &lanes {
            for item in &lane.items {
                take(lane.thread, &lane.title, item);
            }
        }
        let within = Within {
            threads: Some(lanes.iter().map(|lane| lane.thread).collect()),
            since: None,
            per_lane: MOST_HITS,
        };
        let earlier = self.requests.history.search(query, LOOKED_AT, &within);
        for found in &earlier.results {
            let title = lanes.iter().find(|lane| lane.thread == found.thread).map_or("", |lane| &lane.title);
            if let Ok(page) = self.requests.history(found.thread, found.position + 1, 1) {
                for item in page["items"].as_array().into_iter().flatten() {
                    take(found.thread, title, item);
                }
            }
        }
        let mut more = earlier.truncated;
        if let Some(index) = self.outside {
            let asked = Query {
                words: query,
                project: Some(self.project),
                limit: MOST_HITS,
                ..Query::default()
            };
            let answer = index.search(&asked, self.projects);
            more |= answer.truncated;
            for hit in answer.sessions {
                for line in &hit.lines {
                    hits.push(Hit {
                        whole: hit.whole,
                        at: line.at,
                        value: json!({
                            "id": format!("{}:{}:{}:{}", hit.session.agent, hit.session.session, line.n, line.start),
                            "title": hit.session.title,
                            "who": if line.you { "person" } else { "agent" },
                            "at": line.at,
                            "quote": line.snippet,
                        }),
                    });
                }
            }
        }
        hits.sort_by_key(|hit| (!hit.whole, std::cmp::Reverse(hit.at)));
        more |= hits.len() > limit;
        hits.truncate(limit);
        json!({ "hits": hits.into_iter().map(|hit| hit.value).collect::<Vec<_>>(), "more": more })
    }

    /// The text around a hit. Its id is checked as if it were made up: it must lead to this project's words again.
    fn excerpt(&self, id: &str) -> Result<Value, Failure> {
        let gone = || Failure::new("historyNotFound", "That hit isn't one this request may read, or it's gone.");
        let parts: Vec<&str> = id.split(':').collect();
        let [source, session, item, start] = parts[..] else {
            return Err(gone());
        };
        let session = Uuid::parse_str(session).map_err(|_| gone())?;
        let start: usize = start.parse().map_err(|_| gone())?;
        let (title, who, at, text) = if source == "lane" {
            let lane = self
                .requests
                .lanes_beside(self.project, self.thread)
                .into_iter()
                .find(|lane| lane.thread == session)
                .ok_or_else(gone)?;
            let is = |found: &Value| item_key(found).is_some_and(|key| key == item);
            let found = lane.items.iter().find(|found| is(found)).cloned();
            let found = found.or_else(|| self.requests.history.find(session, is)).ok_or_else(gone)?;
            let (who, text) = said(&found).ok_or_else(gone)?;
            (display_name(&redact(&lane.title), 120), who, found["at"].as_u64(), redact(text))
        } else {
            let index = self.outside.ok_or_else(gone)?;
            let n: u32 = item.parse().map_err(|_| gone())?;
            let page = index.page(source, session, Some(n), 1, self.projects).map_err(|_| gone())?;
            let line = page.items.into_iter().next().filter(|line| line.n == n).ok_or_else(gone)?;
            if page.session.project != Some(self.project) {
                return Err(gone());
            }
            (page.session.title, if line.you { "person" } else { "agent" }, line.at, line.text)
        };
        Ok(json!({ "title": title, "who": who, "at": at, "text": around(&text, start) }))
    }
}

/// `EXCERPT` characters of a text around a byte offset, with "…" where it's cut.
fn around(text: &str, start: usize) -> String {
    let start = (0..=start.min(text.len())).rev().find(|at| text.is_char_boundary(*at)).unwrap_or(0);
    let from = text[..start].char_indices().rev().nth(EXCERPT / 3 - 1).map_or(0, |(at, _)| at);
    let to = text[from..].char_indices().nth(EXCERPT).map_or(text.len(), |(at, _)| from + at);
    let mut out = String::new();
    if from > 0 {
        out.push('…');
    }
    out.push_str(&text[from..to]);
    if to < text.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
#[path = "session_search_tests.rs"]
mod tests;
