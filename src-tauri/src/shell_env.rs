//! What the person's login shell sets, and what direnv adds in the project, given to a project's setup and dev server.
//! Off until the person chooses names for that project (Settings › Projects › Your variables), because a shell's
//! environment can carry secrets.
//!
//! - Choosing runs the login shell once in the home folder with one fixed line, bounded in time and size, and answers
//!   names only. Names that look like a credential are marked, and the page leaves them unticked.
//! - `shell-variables.json` has the chosen names. A value is never written, answered or logged: it's read anew for each
//!   start of the engine and stays in memory. A name the shell adds later is never taken by itself.
//! - The rules of `personal_env.rs` hold (no `PATH`, `DYLD_*`, `GIT_*`, `VIXCODE_*`…), and an agent's own keys and
//!   direnv's bookkeeping are refused too.
//! - direnv runs only when it says itself that the person allowed the `.envrc`. Vix Code never allows one.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use tokio::io::AsyncReadExt;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::personal_env::{name_allowed, name_shape, value_allowed, PersonalEnv, IMPORT_LIFE, MAXIMUM};
use crate::projects::Projects;
use crate::restore::write_atomically;
use crate::terminal::Shell;

const VERSION: u64 = 1;
const MAX_FILE: u64 = 1_048_576;
const MAX_PROJECTS: usize = 500;
/// How many names one answer lists.
const MAX_NAMES: usize = 200;
const MAX_OUTPUT: usize = 1_048_576;
const SHELL_TIME: Duration = Duration::from_secs(10);
const DIRENV_TIME: Duration = Duration::from_secs(20);

const MARKER: &[u8] = b"\0VIX-CODE-ENVIRONMENT\0";
/// Fixed: nothing of the person's or the project's is ever put in it. `exec`, so a logout file can't print after it.
const LINE: &str = "/usr/bin/printf '\\000VIX-CODE-ENVIRONMENT\\000'; exec /usr/bin/env -0";
/// What the shell is started with. What it hands back unchanged isn't something the person's files set.
const PASSED: &[&str] = &["HOME", "USER", "LOGNAME", "PATH", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR"];
/// The shell's own bookkeeping, which nobody chooses.
const NOISE: &[&str] = &["_", "SHLVL", "TERM", "PWD", "OLDPWD"];
/// The keys and accounts of the agents, whatever the project's own variables may have.
#[rustfmt::skip]
const AGENTS: &[&str] = &[
    "ANTHROPIC", "OPENAI", "GEMINI", "GOOGLE_API_KEY", "GOOGLE_GENAI", "GOOGLE_APPLICATION_CREDENTIALS",
    "AWS_BEARER_TOKEN_BEDROCK", "CURSOR_", "DIRENV_", "VIX_",
];

fn taken(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    name_allowed(name) && !AGENTS.iter().any(|prefix| upper.starts_with(prefix))
}

/// Whether a name, or the shape of its value, says it could be a credential. The page starts with these unticked.
fn credential(name: &str, value: &str) -> bool {
    #[rustfmt::skip]
    const PARTS: &[&str] = &[
        "KEY", "KEYS", "PASS", "PWD", "AUTH", "CREDS", "PRIVATE", "COOKIE", "SESSION", "DSN", "PAT", "JWT", "LICENSE", "CERT", "SALT",
        "BEARER", "WEBHOOK", "SIGNING", "PIN", "OTP",
    ];
    const WITHIN: &[&str] = &[
        "TOKEN",
        "SECRET",
        "PASSW",
        "PASSPHRASE",
        "CREDENTIAL",
        "APIKEY",
        "ACCESSKEY",
        "PRIVATEKEY",
    ];
    #[rustfmt::skip]
    const STARTS: &[&str] = &[
        "sk-", "sk_", "rk_", "pk_", "ghp_", "gho_", "ghs_", "github_pat_", "glpat-", "xox", "AKIA", "ASIA", "AIza",
        "eyJ", "npm_", "-----BEGIN",
    ];
    let upper = name.to_ascii_uppercase();
    if upper.split('_').any(|part| PARTS.contains(&part)) || WITHIN.iter().any(|word| upper.contains(word)) {
        return true;
    }
    if STARTS.iter().any(|start| value.starts_with(start)) {
        return true;
    }
    // An address with a sign-in in it.
    if value
        .split("://")
        .skip(1)
        .any(|rest| rest.split(['/', '?', '#']).next().is_some_and(|host| host.contains('@')))
    {
        return true;
    }
    // One long word of letters and digits.
    value.len() >= 20
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_+=".contains(&byte))
        && value.bytes().any(|byte| byte.is_ascii_digit())
        && value.bytes().any(|byte| byte.is_ascii_alphabetic())
}

/// The environment after the marker, as `env -0` prints it. None when the shell never got there.
fn parse_environment(output: &[u8]) -> Option<BTreeMap<String, String>> {
    let at = output.windows(MARKER.len()).rposition(|window| window == MARKER)?;
    let values: BTreeMap<String, String> = output[at + MARKER.len()..]
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let (name, value) = std::str::from_utf8(entry).ok()?.split_once('=')?;
            name_shape(name).then(|| (name.to_owned(), value.to_owned()))
        })
        .collect();
    (!values.is_empty()).then_some(values)
}

/// `direnv status --json`: true only for a file direnv found and says is allowed. None when it found no file.
fn parse_allowed(status: &[u8]) -> Result<Option<bool>, ()> {
    let status: Value = serde_json::from_slice(status).map_err(|_| ())?;
    let found = status.get("state").and_then(|state| state.get("foundRC")).ok_or(())?;
    if found.is_null() {
        return Ok(None);
    }
    // 0 is allowed; older versions say true.
    match found.get("allowed") {
        Some(Value::Bool(allowed)) => Ok(Some(*allowed)),
        Some(Value::Number(allowed)) => Ok(Some(allowed.as_u64() == Some(0))),
        _ => Err(()),
    }
}

/// `direnv export json`: what it sets, and None for what it takes away.
fn parse_export(output: &[u8]) -> Result<BTreeMap<String, Option<String>>, ()> {
    if output.iter().all(u8::is_ascii_whitespace) {
        return Ok(BTreeMap::new());
    }
    serde_json::from_slice(output).map_err(|_| ())
}

fn failed() -> Failure {
    Failure::new(
        "shellEnvironment",
        "Vix Code couldn't read what your login shell sets. Open a terminal and check that a new shell starts without a question or an error.",
    )
}

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save your choice.")
}

/// Runs one program without input, its error output dropped, and answers what it printed. Past the time or the size it's
/// ended with everything it started. What a start file leaves running in the background after a good end is the person's.
pub(crate) async fn bounded(mut command: tokio::process::Command, time: Duration) -> Result<Vec<u8>, ()> {
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| ())?;
    #[cfg(unix)]
    let group = child.id().map(|id| id as libc::pid_t);
    let mut out = child.stdout.take().ok_or(())?;
    let mut bytes = Vec::new();
    let result = tokio::time::timeout(time, async {
        let mut chunk = [0_u8; 8_192];
        let mut ended = None;
        loop {
            tokio::select! {
                biased;
                read = out.read(&mut chunk) => match read {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        bytes.extend_from_slice(&chunk[..count]);
                        if bytes.len() > MAX_OUTPUT {
                            return Err(());
                        }
                    }
                },
                status = child.wait(), if ended.is_none() => ended = Some(status),
                // Something it left running still holds its output: what the program itself printed has come.
                _ = tokio::time::sleep(Duration::from_millis(200)), if ended.is_some() => break,
            }
        }
        let status = match ended {
            Some(status) => status,
            None => child.wait().await,
        };
        status.ok().filter(|status| status.success()).map(|_| ()).ok_or(())
    })
    .await;
    match result {
        Ok(Ok(())) => Ok(bytes),
        _ => {
            #[cfg(unix)]
            if let Some(group) = group {
                // SAFETY: a plain signal to the group this function made.
                unsafe { libc::killpg(group, libc::SIGKILL) };
            }
            Err(())
        }
    }
}

/// How the shell is started. Tests give it a stand-in.
struct Start {
    program: PathBuf,
    home: PathBuf,
    given: BTreeMap<String, String>,
}

impl Start {
    fn login() -> Option<Self> {
        let given: BTreeMap<String, String> = PASSED
            .iter()
            .filter_map(|key| std::env::var(key).ok().map(|value| (key.to_string(), value)))
            .collect();
        Some(Start {
            program: Shell::login().program,
            home: PathBuf::from(given.get("HOME")?),
            given,
        })
    }

    async fn environment(&self) -> Result<BTreeMap<String, String>, ()> {
        let mut command = tokio::process::Command::new(&self.program);
        command
            .args(["-l", "-c", LINE])
            .current_dir(&self.home)
            .env_clear()
            .envs(&self.given)
            .env("TERM", "dumb");
        parse_environment(&bounded(command, SHELL_TIME).await?).ok_or(())
    }
}

/// What the login shell sets now, for finding the person's own programs (agent_updates.rs). Kept nowhere.
pub(crate) async fn login_environment() -> Option<BTreeMap<String, String>> {
    Start::login()?.environment().await.ok()
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direnv {
    /// The person has no direnv.
    Missing,
    /// No `.envrc` for the project.
    NoFile,
    /// The person hasn't allowed the `.envrc`: it wasn't run.
    NotAllowed,
    Read,
    Failed,
}

/// The person's direnv: the one their shell finds, never one from the project's own folder.
fn direnv_program(environment: &BTreeMap<String, String>, root: &Path) -> Option<PathBuf> {
    std::env::split_paths(environment.get("PATH")?)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join("direnv"))
        .filter(|program| program.is_file())
        .find(|program| {
            let real = program.canonicalize().unwrap_or_else(|_| program.clone());
            !program.starts_with(root) && !real.starts_with(root)
        })
}

async fn direnv(environment: &BTreeMap<String, String>, root: &Path) -> (Direnv, BTreeMap<String, Option<String>>) {
    let none = BTreeMap::new;
    let Ok(root) = root.canonicalize() else {
        return (Direnv::Failed, none());
    };
    let Some(program) = direnv_program(environment, &root) else {
        return (Direnv::Missing, none());
    };
    let command = |args: [&str; 2]| {
        let mut command = tokio::process::Command::new(&program);
        command
            .args(args)
            .current_dir(&root)
            .env_clear()
            // A clean start, so it answers with everything the file sets.
            .envs(environment.iter().filter(|(name, _)| !name.starts_with("DIRENV_")));
        command
    };
    let Ok(status) = bounded(command(["status", "--json"]), DIRENV_TIME).await else {
        return (Direnv::Failed, none());
    };
    match parse_allowed(&status) {
        Ok(Some(true)) => {}
        Ok(Some(false)) => return (Direnv::NotAllowed, none()),
        Ok(None) => return (Direnv::NoFile, none()),
        Err(()) => return (Direnv::Failed, none()),
    }
    // direnv checks again itself: a file changed since then is refused, not run.
    match bounded(command(["export", "json"]), DIRENV_TIME)
        .await
        .and_then(|output| parse_export(&output))
    {
        Ok(values) => (Direnv::Read, values),
        Err(()) => (Direnv::Failed, none()),
    }
}

/// One variable the project could have. No `Debug`: it has its value.
struct Candidate {
    value: String,
    direnv: bool,
}

/// What the person can choose from, and the names that can't be taken.
fn candidates(
    given: &BTreeMap<String, String>,
    shell: &BTreeMap<String, String>,
    direnv: &BTreeMap<String, Option<String>>,
) -> (BTreeMap<String, Candidate>, Vec<String>) {
    let mut found = BTreeMap::new();
    let mut refused = BTreeSet::new();
    let ours = |name: &str| PASSED.contains(&name) || NOISE.contains(&name) || name.starts_with("__") || name.starts_with("DIRENV_");
    let mut offer = |name: &String, value: &String, direnv: bool| {
        if ours(name) || !name_shape(name) {
            return;
        }
        if taken(name) && value_allowed(value) {
            refused.remove(name);
            found.insert(
                name.clone(),
                Candidate {
                    value: value.clone(),
                    direnv,
                },
            );
        } else {
            found.remove(name);
            refused.insert(name.clone());
        }
    };
    for (name, value) in shell.iter().filter(|(name, value)| given.get(*name) != Some(value)) {
        offer(name, value, false);
    }
    for (name, value) in direnv {
        if let Some(value) = value {
            offer(name, value, true);
        }
    }
    for (name, _) in direnv.iter().filter(|(_, value)| value.is_none()) {
        found.remove(name);
    }
    (found, refused.into_iter().take(MAX_NAMES).collect())
}

#[derive(Clone, Default, PartialEq, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chosen {
    shell: Vec<String>,
    /// Names whose value direnv gave: never taken from the shell instead.
    direnv: Vec<String>,
}

impl Chosen {
    fn names(&self) -> impl Iterator<Item = &String> {
        self.shell.iter().chain(&self.direnv)
    }

    fn values(&self, found: &BTreeMap<String, Candidate>) -> BTreeMap<String, String> {
        let mut values = BTreeMap::new();
        for (names, direnv) in [(&self.shell, false), (&self.direnv, true)] {
            for name in names {
                if let Some(each) = found.get(name).filter(|each| each.direnv == direnv) {
                    values.insert(name.clone(), each.value.clone());
                }
            }
        }
        values
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    version: u64,
    projects: BTreeMap<Uuid, Chosen>,
}

/// What was read for a choice, until the person makes it. No `Debug`: it has values.
struct Reading {
    id: Uuid,
    project: Uuid,
    at: Instant,
    found: BTreeMap<String, Candidate>,
}

#[derive(Default)]
struct Held {
    projects: BTreeMap<Uuid, Chosen>,
    /// A newer app's file, or one that can't be read or moved: left exactly as it is, and nothing is taken.
    locked: bool,
    reading: Option<Reading>,
    /// The chosen names' values, as last read.
    values: HashMap<Uuid, BTreeMap<String, String>>,
}

/// What the page gets: never a value.
#[derive(Debug, PartialEq, Serialize)]
pub struct ShellVariables {
    /// False where a computer has no login shell to read (Windows).
    available: bool,
    names: Vec<ShellVariable>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ShellVariable {
    name: String,
    direnv: bool,
    /// False while its value hasn't been read, or the shell doesn't set it any more.
    set: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ShellOffered {
    id: Uuid,
    names: Vec<ShellOffer>,
    refused: Vec<String>,
    direnv: Direnv,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct ShellOffer {
    name: String,
    direnv: bool,
    credential: bool,
    chosen: bool,
}

pub(crate) struct ShellEnv {
    file: PathBuf,
    projects: OnceLock<Arc<Projects>>,
    held: Mutex<Held>,
}

impl ShellEnv {
    pub(crate) fn new(file: PathBuf) -> Self {
        let held = Mutex::new(load(&file));
        ShellEnv {
            file,
            projects: OnceLock::new(),
            held,
        }
    }

    /// Where the projects' folders are, for direnv.
    pub(crate) fn with_projects(&self, projects: Arc<Projects>) {
        let _ = self.projects.set(projects);
    }

    fn root(&self, project: Uuid) -> Option<PathBuf> {
        Some(self.projects.get()?.registered(project)?.root)
    }

    /// Whether the project was taken out of Vix Code, its data kept.
    pub(crate) fn is_out(&self, project: Uuid) -> bool {
        self.projects.get().is_some_and(|projects| projects.registered(project).is_none())
    }

    /// The projects that have a choice.
    pub(crate) fn chosen_projects(&self) -> Vec<Uuid> {
        self.held.lock().unwrap().projects.keys().copied().collect()
    }

    pub(crate) fn names(&self, project: Uuid) -> Vec<String> {
        let held = self.held.lock().unwrap();
        held.projects
            .get(&project)
            .map(|chosen| chosen.names().cloned().collect())
            .unwrap_or_default()
    }

    /// The chosen names' values, for the engine's parameters alone.
    pub(crate) fn values(&self, project: Uuid) -> BTreeMap<String, String> {
        self.held.lock().unwrap().values.get(&project).cloned().unwrap_or_default()
    }

    fn commit(&self, held: &mut Held, projects: BTreeMap<Uuid, Chosen>) -> Result<(), Failure> {
        if held.locked {
            return Err(Failure::new(
                "variablesReadOnly",
                "This version of Vix Code can't read what you chose from your shell, so it left it as it is. Update it to change it.",
            ));
        }
        let saved = Saved {
            version: VERSION,
            projects,
        };
        let data = serde_json::to_vec(&saved).map_err(|_| storage())?;
        write_atomically(&self.file, &data).map_err(|_| storage())?;
        held.projects = saved.projects;
        Ok(())
    }

    fn state(&self, project: Uuid) -> ShellVariables {
        let held = self.held.lock().unwrap();
        let chosen = held.projects.get(&project).cloned().unwrap_or_default();
        let values = held.values.get(&project);
        let row = |name: &String, direnv| ShellVariable {
            name: name.clone(),
            direnv,
            set: values.is_some_and(|values| values.contains_key(name)),
        };
        let mut names: Vec<ShellVariable> = chosen.shell.iter().map(|name| row(name, false)).collect();
        names.extend(chosen.direnv.iter().map(|name| row(name, true)));
        names.sort_by(|a, b| a.name.cmp(&b.name));
        ShellVariables {
            available: cfg!(unix),
            names,
        }
    }

    async fn offer(&self, start: &Start, project: Uuid, root: Option<PathBuf>) -> Result<ShellOffered, Failure> {
        let shell = start.environment().await.map_err(|_| failed())?;
        let (state, exported) = match root {
            Some(root) => direnv(&shell, &root).await,
            None => (Direnv::NoFile, BTreeMap::new()),
        };
        let (mut found, refused) = candidates(&start.given, &shell, &exported);
        while found.len() > MAX_NAMES {
            found.pop_last();
        }
        let mut held = self.held.lock().unwrap();
        let chosen = held.projects.get(&project).cloned().unwrap_or_default();
        let offered = ShellOffered {
            id: Uuid::new_v4(),
            names: found
                .iter()
                .map(|(name, each)| ShellOffer {
                    name: name.clone(),
                    direnv: each.direnv,
                    credential: credential(name, &each.value),
                    chosen: if each.direnv { &chosen.direnv } else { &chosen.shell }.contains(name),
                })
                .collect(),
            refused,
            direnv: state,
        };
        held.reading = Some(Reading {
            id: offered.id,
            project,
            at: Instant::now(),
            found,
        });
        Ok(offered)
    }

    /// Takes the ticked names in place of the earlier choice. Only names that were offered; `own` is how many of the
    /// project's variables are the person's, which count toward the same limit.
    fn take(&self, project: Uuid, id: Uuid, names: &[String], own: usize) -> Result<(), Failure> {
        let mut held = self.held.lock().unwrap();
        let fresh = |reading: &&Reading| reading.id == id && reading.project == project && reading.at.elapsed() < IMPORT_LIFE;
        let Some(reading) = held.reading.as_ref().filter(fresh) else {
            return Err(Failure::new("importExpired", "Read your shell again."));
        };
        let of = |direnv: bool| {
            let mut names: Vec<String> = reading
                .found
                .iter()
                .filter(|(name, each)| each.direnv == direnv && names.contains(name))
                .map(|(name, _)| name.clone())
                .collect();
            names.sort();
            names
        };
        let chosen = Chosen {
            shell: of(false),
            direnv: of(true),
        };
        if chosen.names().next().is_none() {
            return Err(Failure::invalid("Choose a variable first."));
        }
        if chosen.names().count() + own > MAXIMUM {
            return Err(Failure::new(
                "tooManyVariables",
                "A project takes at most 50 variables, yours and your shell's together. Choose fewer.",
            ));
        }
        let values = chosen.values(&reading.found);
        let mut projects = held.projects.clone();
        projects.insert(project, chosen);
        if projects.len() > MAX_PROJECTS {
            return Err(storage());
        }
        self.commit(&mut held, projects)?;
        held.values.insert(project, values);
        held.reading = None;
        Ok(())
    }

    /// Nothing of the shell for this project any more.
    pub(crate) fn turn_off(&self, project: Uuid) -> Result<(), Failure> {
        let mut held = self.held.lock().unwrap();
        held.values.remove(&project);
        if held.reading.as_ref().is_some_and(|reading| reading.project == project) {
            held.reading = None;
        }
        let mut projects = held.projects.clone();
        if projects.remove(&project).is_some() {
            self.commit(&mut held, projects)?;
        }
        Ok(())
    }

    fn drop_reading(&self, id: Uuid) {
        let mut held = self.held.lock().unwrap();
        if held.reading.as_ref().is_some_and(|reading| reading.id == id) {
            held.reading = None;
        }
    }

    /// Reads the shell again for an engine that starts: once, and direnv for each project that chose something of it.
    /// What can't be read now keeps its last value.
    pub(crate) async fn refresh(&self) {
        if let Some(start) = Start::login().filter(|_| cfg!(unix)) {
            self.refresh_with(&start, &|project| self.root(project)).await;
        }
    }

    async fn refresh_with(&self, start: &Start, root: &(dyn Fn(Uuid) -> Option<PathBuf> + Sync)) {
        let projects = self.chosen_projects();
        if projects.is_empty() {
            return;
        }
        let Ok(shell) = start.environment().await else { return };
        for project in projects {
            let wants = self
                .held
                .lock()
                .unwrap()
                .projects
                .get(&project)
                .is_some_and(|chosen| !chosen.direnv.is_empty());
            let exported = match root(project).filter(|_| wants) {
                Some(root) => direnv(&shell, &root).await.1,
                None => BTreeMap::new(),
            };
            let (found, _) = candidates(&start.given, &shell, &exported);
            let mut held = self.held.lock().unwrap();
            // The choice as it is now: the person may have changed it meanwhile.
            if let Some(chosen) = held.projects.get(&project) {
                let values = chosen.values(&found);
                held.values.insert(project, values);
            }
        }
    }
}

fn load(file: &Path) -> Held {
    let Ok(metadata) = std::fs::metadata(file) else {
        return Held::default();
    };
    let locked = || Held {
        locked: true,
        ..Held::default()
    };
    if metadata.len() <= MAX_FILE {
        let Ok(data) = std::fs::read(file) else { return locked() };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return locked();
        }
        let valid = |saved: &Saved| {
            saved.version == VERSION
                && saved.projects.len() <= MAX_PROJECTS
                && saved
                    .projects
                    .values()
                    .all(|chosen| chosen.names().count() <= MAXIMUM && chosen.names().all(|name| taken(name)))
        };
        if let Some(saved) = serde_json::from_value::<Saved>(value).ok().filter(valid) {
            return Held {
                projects: saved.projects,
                ..Held::default()
            };
        }
    }
    let aside = file.with_file_name(format!("shell-variables.damaged-{}.json", Uuid::new_v4()));
    match std::fs::rename(file, aside) {
        Ok(()) => Held::default(),
        Err(_) => locked(),
    }
}

/// What the person chose from their login shell for this project.
#[tauri::command]
pub async fn project_shell_variables(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
) -> Result<ShellVariables, Failure> {
    crate::personal_env::known(&state, project).await?;
    Ok(store.shell.state(project))
}

/// Reads the login shell, and direnv when the person allowed the project's file, and answers names to choose from.
#[tauri::command]
pub async fn project_shell_read(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
) -> Result<ShellOffered, Failure> {
    crate::personal_env::known(&state, project).await?;
    let start = Start::login().filter(|_| cfg!(unix)).ok_or_else(failed)?;
    let store = store.inner().clone();
    let offered = store.shell.offer(&start, project, store.shell.root(project)).await?;
    let id = offered.id;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(IMPORT_LIFE).await;
        store.shell.drop_reading(id);
    });
    Ok(offered)
}

/// Gives the project the ticked names from now on; none is Cancel, and drops what was read.
#[tauri::command]
pub async fn project_shell_take(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
    id: Uuid,
    names: Vec<String>,
) -> Result<ShellVariables, Failure> {
    crate::personal_env::known(&state, project).await?;
    if names.is_empty() {
        store.shell.drop_reading(id);
        return Ok(store.shell.state(project));
    }
    store.shell.take(project, id, &names, store.own_beside(project, &names))?;
    crate::personal_env::tell(&state, store.inner(), project).await?;
    Ok(store.shell.state(project))
}

/// Stops giving the project anything of the shell.
#[tauri::command]
pub async fn project_shell_off(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
) -> Result<ShellVariables, Failure> {
    crate::personal_env::known(&state, project).await?;
    store.shell_off(project)?;
    crate::personal_env::tell(&state, store.inner(), project).await?;
    Ok(store.shell.state(project))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(rows: &[(&str, &str)]) -> BTreeMap<String, String> {
        rows.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect()
    }

    #[test]
    #[rustfmt::skip]
    fn names_that_change_what_runs_or_are_an_agents_own_are_never_taken() {
        for name in [
            "JAVA_HOME", "GOPATH", "AWS_REGION", "DATABASE_URL", "GITHUB_TOKEN", "NODE_ENV", "ANDROID_HOME",
        ] {
            assert!(taken(name), "{name}");
        }
        for name in [
            "PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH", "LD_PRELOAD", "NODE_OPTIONS", "GIT_SSH_COMMAND",
            "SSH_AUTH_SOCK", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN",
            "CODEX_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "OPENCODE_CONFIG",
            "AWS_BEARER_TOKEN_BEDROCK", "CURSOR_API_KEY", "VIXENTIO_BACKEND_URL", "VIXCODE_X", "VIX_PORT_BASE",
            "DIRENV_DIFF", "HTTPS_PROXY", "PORT",
        ] {
            assert!(!taken(name), "{name}");
        }
    }

    #[test]
    fn a_name_or_a_value_that_looks_like_a_credential_is_marked() {
        for (name, value) in [
            ("GITHUB_TOKEN", "x"),
            ("AWS_SECRET_ACCESS_KEY", "x"),
            ("DB_PASS", "x"),
            ("PGPASSWORD", "x"),
            ("STRIPE_KEY", "x"),
            ("MYAPIKEY", "x"),
            ("SENTRY_DSN", "x"),
            ("DATABASE_URL", "postgres://app:made-up@127.0.0.1/app"),
            ("THING", "sk_test_made_up"),
            ("THING", "a1b2c3d4e5f6a7b8c9d0e1"),
        ] {
            assert!(credential(name, value), "{name}={value}");
        }
        for (name, value) in [
            ("JAVA_HOME", "/Library/Java/JavaVirtualMachines/jdk-21/Contents/Home"),
            ("GOPATH", "/Users/sample/go"),
            ("DATABASE_URL", "postgres://127.0.0.1/app"),
            ("AWS_REGION", "eu-central-1"),
            ("HOMEBREW_PREFIX", "/opt/homebrew"),
            ("API_URL", "http://127.0.0.1:3000/a@b"),
            ("KEYBOARD", "ansi"),
        ] {
            assert!(!credential(name, value), "{name}={value}");
        }
    }

    #[test]
    fn what_a_start_file_prints_is_not_read_as_a_variable() {
        let output = b"Welcome back\nFAKE=1\0VIX-CODE-ENVIRONMENT\0A_B=1\0MULTI=a\nb\0bad name=2\0EMPTY=\0EQ=a=b\0";
        assert_eq!(
            parse_environment(output).unwrap(),
            map(&[("A_B", "1"), ("MULTI", "a\nb"), ("EMPTY", ""), ("EQ", "a=b")])
        );
        assert!(parse_environment(b"A=1\0B=2\0").is_none());
        assert!(parse_environment(b"\0VIX-CODE-ENVIRONMENT\0").is_none());
    }

    #[test]
    fn direnv_is_allowed_only_when_it_says_so() {
        let status = |found: &str| parse_allowed(format!(r#"{{"config":{{}},"state":{{"foundRC":{found},"loadedRC":null}}}}"#).as_bytes());
        assert_eq!(status(r#"{"allowed":0,"path":"/p/.envrc"}"#), Ok(Some(true)));
        assert_eq!(status(r#"{"allowed":true,"path":"/p/.envrc"}"#), Ok(Some(true)));
        for no in ["1", "2", "false", "-1", "0.5"] {
            assert_eq!(status(&format!(r#"{{"allowed":{no}}}"#)), Ok(Some(false)), "{no}");
        }
        assert_eq!(status("null"), Ok(None));
        // Anything else isn't a yes.
        assert_eq!(status(r#"{"allowed":"yes"}"#), Err(()));
        assert_eq!(status("{}"), Err(()));
        assert_eq!(parse_allowed(b"Found RC allowed true"), Err(()));
        assert_eq!(parse_allowed(b"{}"), Err(()));
        assert!(parse_export(b"\n").unwrap().is_empty());
        assert!(parse_export(b"[]").is_err());
    }

    #[test]
    fn a_newer_choice_is_left_alone_and_a_damaged_one_set_aside() {
        let folder = std::env::temp_dir().join(format!("vix-shell-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("shell-variables.json");
        std::fs::write(&file, r#"{"version":2,"projects":{}}"#).unwrap();
        assert!(ShellEnv::new(file.clone()).held.lock().unwrap().locked);
        assert!(std::fs::read_to_string(&file).unwrap().contains(":2"));
        // A name that can't be taken makes the file a damaged one: nothing of it is used.
        let project = Uuid::new_v4();
        std::fs::write(
            &file,
            format!(r#"{{"version":1,"projects":{{"{project}":{{"shell":["DYLD_INSERT_LIBRARIES"],"direnv":[]}}}}}}"#),
        )
        .unwrap();
        let store = ShellEnv::new(file.clone());
        assert!(store.chosen_projects().is_empty() && !store.held.lock().unwrap().locked);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        assert!(!file.exists());
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// Stand-ins for a login shell and direnv: made-up values only, never this computer's own.
    #[cfg(unix)]
    mod stand_ins {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        struct Place(PathBuf);
        impl Drop for Place {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        impl Place {
            fn new() -> Self {
                let folder = std::env::temp_dir().join(format!("vix-shell-{}", Uuid::new_v4()));
                for name in ["home", "project", "tools"] {
                    std::fs::create_dir_all(folder.join(name)).unwrap();
                }
                Place(folder.canonicalize().unwrap())
            }
            fn script(&self, name: &str, body: &str) -> PathBuf {
                let file = self.0.join(name);
                std::fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
                file
            }
            /// A shell whose start files do `setup`, then run the line they were given.
            fn shell(&self, setup: &str) -> Start {
                let program = self.script(
                    "shell",
                    &format!("[ \"$1\" = -l ] && [ \"$2\" = -c ] && [ $# = 3 ] || exit 9\n{setup}\nexec /bin/sh -c \"$3\""),
                );
                Start {
                    program,
                    home: self.0.join("home"),
                    given: map(&[
                        ("HOME", self.0.join("home").to_str().unwrap()),
                        ("PATH", "/usr/bin:/bin"),
                        ("LANG", "en_US.UTF-8"),
                    ]),
                }
            }
            fn direnv(&self, allowed: &str, export: &str) {
                self.script(
                    "tools/direnv",
                    &format!(
                        "echo \"$*\" >> '{log}'\ncase \"$*\" in\n'status --json') echo '{{\"state\":{{\"foundRC\":{allowed}}}}}';;\n'export json') [ \"$(pwd -P)\" = '{project}' ] && [ -z \"$DIRENV_DIFF\" ] || exit 1\n{export};;\n*) exit 3;;\nesac",
                        log = self.0.join("asked").display(),
                        project = self.0.join("project").display(),
                    ),
                );
            }
            fn asked(&self) -> String {
                std::fs::read_to_string(self.0.join("asked")).unwrap_or_default()
            }
            fn path(&self) -> String {
                format!("export PATH='{}':/usr/bin:/bin", self.0.join("tools").display())
            }
            fn store(&self) -> Arc<PersonalEnv> {
                PersonalEnv::new(self.0.join("home/variables.json"), Box::new(NoSecrets))
            }
            fn root(&self) -> Option<PathBuf> {
                Some(self.0.join("project"))
            }
        }

        struct NoSecrets;
        impl crate::personal_env::Secrets for NoSecrets {
            fn get(&self, _: Uuid, name: &str) -> Result<Option<String>, ()> {
                Ok(Some(format!("own-{name}")))
            }
            fn set(&self, _: Uuid, _: &str, _: &str) -> Result<(), ()> {
                Ok(())
            }
            fn remove(&self, _: Uuid, _: &str) -> Result<(), ()> {
                Ok(())
            }
        }

        fn names(offered: &ShellOffered) -> Vec<(&str, bool, bool)> {
            offered
                .names
                .iter()
                .map(|each| (each.name.as_str(), each.direnv, each.credential))
                .collect()
        }

        fn some(names: &[&str]) -> Vec<String> {
            names.iter().map(|name| name.to_string()).collect()
        }

        #[tokio::test]
        async fn nothing_is_given_until_names_are_chosen_and_only_names_leave() {
            let place = Place::new();
            let start = place.shell(
                "echo hello; export JAVA_HOME=/made/up/jdk SAMPLE_TOKEN=hunter2hunter2 LD_PRELOAD=/x ANTHROPIC_API_KEY=hunter2 LINES2='a\nb'",
            );
            let (store, project) = (place.store(), Uuid::new_v4());
            let offered = store.shell.offer(&start, project, None).await.unwrap();
            assert_eq!(names(&offered), [("JAVA_HOME", false, false), ("SAMPLE_TOKEN", false, true)]);
            assert_eq!(offered.refused, ["ANTHROPIC_API_KEY", "LD_PRELOAD", "LINES2"]);
            assert_eq!(offered.direnv, Direnv::NoFile);
            assert!(!serde_json::to_string(&offered).unwrap().contains("hunter2"));
            assert!(store.projects().is_empty() && store.shell.values(project).is_empty());

            // Only what was offered, for this project and with this reading.
            assert!(store.shell.take(Uuid::new_v4(), offered.id, &some(&["JAVA_HOME"]), 0).is_err());
            assert!(store.shell.take(project, Uuid::new_v4(), &some(&["JAVA_HOME"]), 0).is_err());
            assert!(store.shell.take(project, offered.id, &some(&["LD_PRELOAD", "NOPE"]), 0).is_err());
            store
                .shell
                .take(project, offered.id, &some(&["JAVA_HOME", "LD_PRELOAD"]), 0)
                .unwrap();
            assert_eq!(store.shell.values(project), map(&[("JAVA_HOME", "/made/up/jdk")]));
            assert_eq!(store.projects(), [project]);
            assert_eq!(
                store.params(project)["variables"],
                serde_json::json!({ "JAVA_HOME": "/made/up/jdk" })
            );
            assert_eq!(store.params(project)["agents"], false);
            let saved = std::fs::read_to_string(place.0.join("home/shell-variables.json")).unwrap();
            assert!(saved.contains("JAVA_HOME") && !saved.contains("jdk"));
            // The same reading isn't taken twice.
            assert!(store.shell.take(project, offered.id, &some(&["SAMPLE_TOKEN"]), 0).is_err());
        }

        /// The shells themselves, with a made-up home folder.
        #[tokio::test]
        async fn a_real_shell_reads_the_files_a_login_reads() {
            let place = Place::new();
            for (program, file) in [("/bin/zsh", ".zprofile"), ("/bin/bash", ".bash_profile")] {
                if !Path::new(program).exists() {
                    continue;
                }
                std::fs::write(
                    place.0.join("home").join(file),
                    "echo hi\nexport FROM_PROFILE='a b' PATH=\"/made/up:$PATH\"\n",
                )
                .unwrap();
                let mut start = place.shell("");
                start.program = program.into();
                let environment = start.environment().await.unwrap();
                assert_eq!(environment.get("FROM_PROFILE").map(String::as_str), Some("a b"), "{program}");
                assert!(environment["PATH"].starts_with("/made/up:"), "{program}");
            }
        }

        #[tokio::test]
        async fn a_new_start_reads_the_values_again_and_never_a_name_that_was_not_chosen() {
            let place = Place::new();
            let project = Uuid::new_v4();
            let first = place.store();
            let offered = first.shell.offer(&place.shell("export ONE=1 GONE=2"), project, None).await.unwrap();
            first.shell.take(project, offered.id, &some(&["ONE", "GONE"]), 0).unwrap();
            let next = place.store();
            assert!(next.shell.values(project).is_empty());
            assert!(next.shell.state(project).names.iter().all(|name| !name.set));
            next.shell.refresh_with(&place.shell("export ONE=new LATER=3"), &|_| None).await;
            assert_eq!(next.shell.values(project), map(&[("ONE", "new")]));
            assert_eq!(
                next.shell.state(project).names.iter().map(|name| name.set).collect::<Vec<_>>(),
                [false, true]
            );
            // A shell that fails keeps what was read.
            next.shell.refresh_with(&place.shell("exit 1"), &|_| None).await;
            assert_eq!(next.shell.values(project), map(&[("ONE", "new")]));
        }

        #[tokio::test]
        async fn the_persons_own_variable_wins_and_turning_off_takes_all_of_it_away() {
            let place = Place::new();
            let (store, project) = (place.store(), Uuid::new_v4());
            let offered = store
                .shell
                .offer(&place.shell("export SHARED=shell EXTRA=1"), project, None)
                .await
                .unwrap();
            assert!(store.set_agents(project, true).is_err());
            store.shell.take(project, offered.id, &some(&["SHARED", "EXTRA"]), 0).unwrap();
            assert!(store.set_agents(project, true).is_ok());
            store.set_all(project, vec![("SHARED".into(), "own".into())]).unwrap();
            assert_eq!(
                store.params(project)["variables"],
                serde_json::json!({ "SHARED": "own-SHARED", "EXTRA": "1" })
            );
            assert_eq!(
                (
                    store.own_beside(project, &some(&["EXTRA"])),
                    store.own_beside(project, &some(&["SHARED"]))
                ),
                (1, 0)
            );
            // Both count toward one limit.
            let many = (0..49).map(|n| (format!("V{n}"), "x".to_owned())).collect();
            assert_eq!(store.set_all(project, many).unwrap_err().reason, "tooManyVariables");
            store.remove(project, "SHARED").unwrap();
            store.set_agents(project, true).unwrap();
            store.shell_off(project).unwrap();
            assert!(store.projects().is_empty());
            assert_eq!(store.params(project)["variables"], serde_json::json!({}));
            assert_eq!(store.params(project)["agents"], false);
            assert!(place.store().shell.names(project).is_empty());
        }

        #[tokio::test]
        async fn a_variable_thats_looked_up_wins_over_the_shells_and_outlives_it() {
            let place = Place::new();
            let (store, project) = (place.store(), Uuid::new_v4());
            let offered = store
                .shell
                .offer(&place.shell("export DB=shell EXTRA=1"), project, None)
                .await
                .unwrap();
            store.shell.take(project, offered.id, &some(&["DB", "EXTRA"]), 0).unwrap();
            store.set_reference(project, "DB", "op://Dev/Db/password").unwrap();
            // The shell's value of that name goes to nothing.
            assert_eq!(store.params(project)["variables"], serde_json::json!({ "EXTRA": "1" }));
            assert_eq!(store.own_beside(project, &some(&["EXTRA"])), 1);
            store.shell_off(project).unwrap();
            assert_eq!(store.references(project).len(), 1);
        }

        #[tokio::test]
        async fn direnv_runs_only_for_a_file_the_person_allowed() {
            let place = Place::new();
            let start = place.shell(&format!("{}; export JAVA_HOME=/jdk DIRENV_DIFF=old", place.path()));
            let (store, project) = (place.store(), Uuid::new_v4());
            for (allowed, state) in [
                ("null", Direnv::NoFile),
                ("{\"allowed\":1}", Direnv::NotAllowed),
                ("{\"allowed\":2}", Direnv::NotAllowed),
                ("{\"allowed\":\"?\"}", Direnv::Failed),
            ] {
                place.direnv(allowed, "echo '{\"FROM_FILE\":\"1\"}'");
                let offered = store.shell.offer(&start, project, place.root()).await.unwrap();
                assert_eq!((offered.direnv, names(&offered)), (state, vec![("JAVA_HOME", false, false)]));
            }
            assert!(!place.asked().contains("export"), "{}", place.asked());

            place.direnv(
                "{\"allowed\":0}",
                "echo '{\"FROM_FILE\":\"1\",\"JAVA_HOME\":\"/other\",\"PATH\":\"/evil\",\"DIRENV_DIFF\":\"x\",\"GIT_DIR\":\"/x\"}'",
            );
            let offered = store.shell.offer(&start, project, place.root()).await.unwrap();
            assert_eq!(offered.direnv, Direnv::Read);
            assert_eq!(names(&offered), [("FROM_FILE", true, false), ("JAVA_HOME", true, false)]);
            assert_eq!(offered.refused, ["GIT_DIR"]);
            store
                .shell
                .take(project, offered.id, &some(&["JAVA_HOME", "FROM_FILE"]), 0)
                .unwrap();
            assert_eq!(store.shell.values(project), map(&[("FROM_FILE", "1"), ("JAVA_HOME", "/other")]));

            // No longer allowed: neither its values nor the shell's own of the same name.
            place.direnv("{\"allowed\":1}", "exit 1");
            store.shell.refresh_with(&start, &|_| place.root()).await;
            assert!(store.shell.values(project).is_empty());
            let asked = place.asked();
            assert!(
                asked.lines().all(|line| line == "status --json" || line == "export json"),
                "{asked}"
            );
        }

        #[tokio::test]
        async fn a_direnv_inside_the_project_is_never_run() {
            let place = Place::new();
            place.direnv("{\"allowed\":0}", "echo '{\"A\":\"1\"}'");
            let own = place.root().unwrap().join("bin");
            std::fs::create_dir_all(&own).unwrap();
            std::fs::copy(place.0.join("tools/direnv"), own.join("direnv")).unwrap();
            // Named directly, and through a link from outside.
            std::fs::create_dir_all(place.0.join("links")).unwrap();
            std::os::unix::fs::symlink(own.join("direnv"), place.0.join("links/direnv")).unwrap();
            let environment = map(&[("PATH", &format!("bin:{}:{}", own.display(), place.0.join("links").display()))]);
            assert_eq!(direnv(&environment, &place.root().unwrap()).await.0, Direnv::Missing);
            assert_eq!(place.asked(), "");
        }

        #[tokio::test]
        async fn a_shell_that_waits_or_never_stops_printing_is_ended_with_what_it_started() {
            let place = Place::new();
            let pid = place.0.join("pid");
            let script = place.script("slow", &format!("sleep 60 & echo $! > '{}'\nwait", pid.display()));
            let started = Instant::now();
            assert!(bounded(tokio::process::Command::new(&script), Duration::from_millis(1_500))
                .await
                .is_err());
            assert!(started.elapsed() < Duration::from_secs(10));
            let child: libc::pid_t = std::fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
            let mut gone = false;
            for _ in 0..50 {
                gone = unsafe { libc::kill(child, 0) } != 0;
                if gone {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            assert!(gone);
            let loud = place.script("loud", "while :; do echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa; done");
            assert!(bounded(tokio::process::Command::new(&loud), Duration::from_secs(30)).await.is_err());
            // One that leaves something running with its output open still answers.
            let quiet = place.script("quiet", "sleep 3 &\necho done");
            let started = Instant::now();
            assert_eq!(
                bounded(tokio::process::Command::new(&quiet), Duration::from_secs(30))
                    .await
                    .unwrap(),
                b"done\n"
            );
            assert!(started.elapsed() < Duration::from_millis(2_500));
        }
    }
}
