//! The person's own variables for a project on this computer (Settings › Projects › Variables): names and values for the
//! lane's setup command and dev server, and for the agents' own processes only when the person switched that on.
//!
//! - A value lives in the platform's credential store (the Keychain on macOS, Credential Manager on Windows, Secret
//!   Service on Linux), one item per variable, and nowhere else: `variables.json` has the names and the switch only.
//! - The webview sends a value once and is never told one again: every answer says a name is set or not set.
//! - The engine keeps them in memory, so they are handed over after each of its starts (`hand_over`) and after each
//!   change. It gives them to processes and shows none of them (`PersonalVariables.swift`).
//! - A `.env` file the person picks is read here once. The page gets its names; the values wait in memory until the
//!   person chose which to take, and are dropped with that answer.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::references;
use crate::restore::write_atomically;
use crate::rpc::Connection;
use crate::shell_env::ShellEnv;

/// 2 only for a list with a reference: an app that doesn't know them leaves it alone rather than reading it wrong.
const VERSION: u64 = 2;
/// The engine's own bounds (`PersonalVariables.swift`).
pub(crate) const MAXIMUM: usize = 50;
const MAXIMUM_NAME: usize = 64;
const MAXIMUM_VALUE: usize = 2_000;
const MAX_PROJECTS: usize = 1_000;
const MAX_FILE: u64 = 4 * 1024 * 1024;
/// A `.env` file is a few lines; anything larger is another file.
const MAX_ENV_FILE: u64 = 256 * 1024;
const MAX_ENV_NAMES: usize = 200;
/// What a picked file held is dropped after this, chosen or not.
pub(crate) const IMPORT_LIFE: Duration = Duration::from_secs(600);
const QUICK: Option<Duration> = Some(Duration::from_secs(30));

/// Names that change how a shell, a loader, a runtime, a package manager, a compiler, git or a TLS library behaves, or
/// that Vix Code sets itself. The engine has the same lists and the same test names (`SidecarPersonalVariablesTests`).
#[rustfmt::skip]
const REFUSED: &[&str] = &[
    "PATH", "HOME", "SHELL", "USER", "LOGNAME", "PWD", "OLDPWD", "TMPDIR", "TMP", "TEMP", "IFS", "ENV", "BASHOPTS",
    "SHELLOPTS", "PROMPT_COMMAND", "PS4", "ZDOTDIR", "CDPATH", "EDITOR", "VISUAL", "PAGER", "MANPAGER", "BROWSER",
    "LESSOPEN", "LESSCLOSE", "SUDO_ASKPASS", "GCONV_PATH", "HOSTALIASES", "LOCPATH", "NLSPATH", "COMSPEC", "PATHEXT",
    "SYSTEMROOT", "WINDIR", "PORT", "HOST", "VIX_PORT_BASE", "SSLKEYLOGFILE", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "CURL_HOME", "CC", "CXX", "CPP", "LD", "AR", "MAKEFLAGS", "MFLAGS",
    "GNUMAKEFLAGS", "GOFLAGS", "GOPROXY", "GOPRIVATE", "GOTOOLCHAIN", "RUBYOPT", "RUBYLIB", "JAVA_TOOL_OPTIONS",
    "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS", "PHPRC", "PHP_INI_SCAN_DIR", "LUA_INIT",
    "ELECTRON_RUN_AS_NODE", "BUN_OPTIONS",
];
#[rustfmt::skip]
const REFUSED_PREFIXES: &[&str] = &[
    "DYLD_", "LD_", "GIT_", "GH_", "SSH_", "BASH_", "NODE_", "NPM_", "YARN_", "PNPM_", "COREPACK_", "PIP_", "UV_",
    "PYTHON", "PERL5", "RUSTC", "CARGO_", "DOTNET_", "DENO_", "TS_NODE_", "OPENSSL_", "XPC_", "XDG_", "VIXENTIO_",
    "VIXCODE_", "CLAUDE", "CODEX_", "GEMINI_CLI_", "OPENCODE", "ANTHROPIC_", "OPENAI_",
];
/// Exceptions a project's own app needs. The two keys never reach an agent.
const ALLOWED: &[&str] = &["NODE_ENV", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"];

pub(crate) fn name_shape(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAXIMUM_NAME
        && !name.starts_with(|first: char| first.is_ascii_digit())
        && name.bytes().all(|byte| byte == b'_' || byte.is_ascii_alphanumeric())
}

pub(crate) fn name_allowed(name: &str) -> bool {
    if !name_shape(name) {
        return false;
    }
    let upper = name.to_ascii_uppercase();
    ALLOWED.contains(&name)
        || !(REFUSED.contains(&upper.as_str())
            || upper.ends_with("_PROXY")
            || REFUSED_PREFIXES.iter().any(|prefix| upper.starts_with(prefix)))
}

/// One line, no control characters, within the bound.
pub(crate) fn value_allowed(value: &str) -> bool {
    value.chars().count() <= MAXIMUM_VALUE && !value.chars().any(char::is_control)
}

/// Where the values are kept. Tests use a map.
pub(crate) trait Secrets: Send + Sync {
    fn get(&self, project: Uuid, name: &str) -> Result<Option<String>, ()>;
    fn set(&self, project: Uuid, name: &str, value: &str) -> Result<(), ()>;
    fn remove(&self, project: Uuid, name: &str) -> Result<(), ()>;
}

/// The platform's credential store, one item per variable (Windows bounds an item at 2,560 bytes).
pub(crate) struct Keychain {
    service: String,
}

impl Keychain {
    pub(crate) fn new(environment: &str) -> Self {
        Keychain {
            service: format!("ai.vixentio.code.{environment}.variables"),
        }
    }

    /// The gateways' tokens (gateways.rs), apart from the variables.
    pub(crate) fn gateways(environment: &str) -> Self {
        Keychain {
            service: format!("ai.vixentio.code.{environment}.gateways"),
        }
    }

    fn entry(&self, project: Uuid, name: &str) -> Result<keyring::Entry, ()> {
        keyring::Entry::new(&self.service, &format!("{project}:{name}")).map_err(|_| ())
    }
}

impl Secrets for Keychain {
    fn get(&self, project: Uuid, name: &str) -> Result<Option<String>, ()> {
        match self.entry(project, name)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(()),
        }
    }

    fn set(&self, project: Uuid, name: &str, value: &str) -> Result<(), ()> {
        self.entry(project, name)?.set_password(value).map_err(|_| ())
    }

    fn remove(&self, project: Uuid, name: &str) -> Result<(), ()> {
        match self.entry(project, name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(()),
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Listed {
    names: Vec<String>,
    /// The agents' own processes get them too.
    agents: bool,
    /// Variables whose value stays in the person's vault, by name (references.rs). Not in `names`, and nothing of them
    /// is in the credential store.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    references: BTreeMap<String, String>,
}

impl Listed {
    fn is_empty(&self) -> bool {
        self.names.is_empty() && self.references.is_empty()
    }

    fn own(&self) -> impl Iterator<Item = &String> {
        self.names.iter().chain(self.references.keys())
    }

    /// With the shell's: a name of the person's replaces the shell's.
    fn fits(&self, shell: &[String]) -> Result<(), Failure> {
        let beside = shell.iter().filter(|name| !self.own().any(|own| own == *name)).count();
        if self.own().count() + beside > MAXIMUM {
            return Err(Failure::new(
                "tooManyVariables",
                "A project takes at most 50 variables. Remove some first.",
            ));
        }
        Ok(())
    }
}

fn name_refused() -> Failure {
    Failure::new(
        "variableName",
        "That name isn't allowed: it could change which programs run, or Vix Code sets it itself.",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    version: u64,
    projects: BTreeMap<Uuid, Listed>,
}

/// What a picked file held, until the person chose. No `Debug`: it has values.
struct Import {
    id: Uuid,
    project: Uuid,
    at: Instant,
    values: Vec<(String, String)>,
}

#[derive(Default)]
struct Held {
    projects: BTreeMap<Uuid, Listed>,
    /// A newer app's file, or one that can't be read or moved: left exactly as it is.
    locked: bool,
    import: Option<Import>,
}

/// What the page gets: never a value.
#[derive(Debug, PartialEq, Serialize)]
pub struct Variables {
    variables: Vec<Variable>,
    agents: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Variable {
    name: String,
    /// False when the credential store has no value for it any more.
    set: bool,
    /// Where its value is looked up when the dev server starts, instead of being kept here.
    #[serde(skip_serializing_if = "Option::is_none")]
    reference: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Offered {
    id: Uuid,
    /// The picked file's own name.
    file: String,
    names: Vec<OfferedName>,
    /// Names Vix Code doesn't take from it: refused ones, and values over several lines.
    refused: Vec<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct OfferedName {
    name: String,
    /// The project has one of this name: taking it replaces that.
    replaces: bool,
}

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save your variables.")
}

fn credential_store() -> Failure {
    Failure::new(
        "credentialStore",
        "This computer's credential store didn't take the change. Unlock it and try again.",
    )
}

fn unreadable() -> Failure {
    Failure::new(
        "envFile",
        "Vix Code couldn't read that file. Choose a text file with one NAME=value a line.",
    )
}

pub struct PersonalEnv {
    file: PathBuf,
    secrets: Box<dyn Secrets>,
    /// Held through every change, so two of them can't interleave.
    held: Mutex<Held>,
    /// What the person chose from their login shell (shell_env.rs), given beside these. Theirs win.
    pub(crate) shell: ShellEnv,
}

impl PersonalEnv {
    pub(crate) fn new(file: PathBuf, secrets: Box<dyn Secrets>) -> Arc<Self> {
        let held = Mutex::new(read(&file));
        let shell = ShellEnv::new(file.with_file_name("shell-variables.json"));
        Arc::new(PersonalEnv {
            file,
            secrets,
            held,
            shell,
        })
    }

    fn save(&self, projects: &BTreeMap<Uuid, Listed>) -> Result<(), Failure> {
        let saved = Saved {
            version: if projects.values().any(|listed| !listed.references.is_empty()) {
                2
            } else {
                1
            },
            projects: projects.clone(),
        };
        let data = serde_json::to_vec(&saved).map_err(|_| storage())?;
        write_atomically(&self.file, &data).map_err(|_| storage())
    }

    fn writable(held: &Held) -> Result<(), Failure> {
        if held.locked {
            return Err(Failure::new(
                "variablesReadOnly",
                "This version of Vix Code can't read the list of your variables, so it left them as they are. Update it to change them.",
            ));
        }
        Ok(())
    }

    /// Writes the changed list, and only then makes it this one.
    fn commit(&self, held: &mut Held, projects: BTreeMap<Uuid, Listed>) -> Result<(), Failure> {
        self.save(&projects)?;
        held.projects = projects;
        Ok(())
    }

    fn describe(&self, held: &Held, project: Uuid) -> Variables {
        let listed = held.projects.get(&project).cloned().unwrap_or_default();
        let kept = listed.names.into_iter().map(|name| Variable {
            set: matches!(self.secrets.get(project, &name), Ok(Some(_))),
            name,
            reference: None,
        });
        let looked_up = listed.references.into_iter().map(|(name, reference)| Variable {
            name,
            set: true,
            reference: Some(reference),
        });
        let mut variables: Vec<_> = kept.chain(looked_up).collect();
        variables.sort_by(|a, b| a.name.cmp(&b.name));
        Variables {
            variables,
            agents: listed.agents,
        }
    }

    fn state(&self, project: Uuid) -> Variables {
        self.describe(&self.held.lock().unwrap(), project)
    }

    /// The names are listed before a value is kept, so the store never has one the page doesn't show.
    pub(crate) fn set_all(&self, project: Uuid, values: Vec<(String, String)>) -> Result<Variables, Failure> {
        let mut held = self.held.lock().unwrap();
        Self::writable(&held)?;
        for (name, value) in &values {
            if !name_allowed(name) {
                return Err(name_refused());
            }
            if !value_allowed(value) {
                return Err(Failure::new("variableValue", "A value is one line of at most 2,000 characters."));
            }
        }
        let mut projects = held.projects.clone();
        let listed = projects.entry(project).or_default();
        for (name, _) in &values {
            listed.references.remove(name);
            if !listed.names.contains(name) {
                listed.names.push(name.clone());
            }
        }
        listed.names.sort();
        listed.fits(&self.shell.names(project))?;
        if projects.len() > MAX_PROJECTS {
            return Err(storage());
        }
        self.commit(&mut held, projects)?;
        for (name, value) in &values {
            // What was kept before the store refused stays; the page shows which are set.
            self.secrets.set(project, name, value).map_err(|_| credential_store())?;
        }
        Ok(self.describe(&held, project))
    }

    /// Sets or replaces a variable that's looked up. A value it had leaves the credential store first.
    pub(crate) fn set_reference(&self, project: Uuid, name: &str, reference: &str) -> Result<Variables, Failure> {
        let mut held = self.held.lock().unwrap();
        Self::writable(&held)?;
        if !name_allowed(name) {
            return Err(name_refused());
        }
        if references::parse(reference).is_none() {
            return Err(Failure::new(
                "variableReference",
                "Write op://vault/item/field for 1Password, or aws-sm://name for AWS Secrets Manager (aws-sm://name#KEY for one key of it).",
            ));
        }
        let mut projects = held.projects.clone();
        let listed = projects.entry(project).or_default();
        let kept = listed.names.iter().any(|each| each == name);
        listed.names.retain(|each| each != name);
        listed.references.insert(name.into(), reference.into());
        listed.fits(&self.shell.names(project))?;
        if projects.len() > MAX_PROJECTS {
            return Err(storage());
        }
        if kept {
            self.secrets.remove(project, name).map_err(|_| credential_store())?;
        }
        self.commit(&mut held, projects)?;
        Ok(self.describe(&held, project))
    }

    /// What a start of the dev server looks up: names and references.
    pub(crate) fn references(&self, project: Uuid) -> Vec<(String, String)> {
        let held = self.held.lock().unwrap();
        held.projects
            .get(&project)
            .map(|listed| listed.references.clone().into_iter().collect())
            .unwrap_or_default()
    }

    /// The value goes first: a name that stays listed after a failure can be removed again.
    pub(crate) fn remove(&self, project: Uuid, name: &str) -> Result<Variables, Failure> {
        let mut held = self.held.lock().unwrap();
        Self::writable(&held)?;
        let mut projects = held.projects.clone();
        if let Some(listed) = projects
            .get_mut(&project)
            .filter(|listed| listed.references.contains_key(name) || listed.names.iter().any(|each| each == name))
        {
            if listed.references.remove(name).is_none() {
                self.secrets.remove(project, name).map_err(|_| credential_store())?;
                listed.names.retain(|each| each != name);
            }
            if listed.is_empty() {
                // The switch goes back to off with the last one: the next variable starts without agents reading it.
                projects.remove(&project);
            }
            self.commit(&mut held, projects)?;
        }
        Ok(self.describe(&held, project))
    }

    pub(crate) fn set_agents(&self, project: Uuid, agents: bool) -> Result<Variables, Failure> {
        let mut held = self.held.lock().unwrap();
        Self::writable(&held)?;
        let mut projects = held.projects.clone();
        if !projects.contains_key(&project) && self.shell.names(project).is_empty() {
            return Err(Failure::invalid("Set a variable first."));
        }
        projects.entry(project).or_default().agents = agents;
        self.commit(&mut held, projects)?;
        Ok(self.describe(&held, project))
    }

    /// The project's data goes for good: its values leave the credential store. A name whose value can't be removed now
    /// stays listed, and that's a failure.
    fn forget(&self, project: Uuid) -> Result<(), Failure> {
        self.shell.turn_off(project)?;
        let mut held = self.held.lock().unwrap();
        Self::writable(&held)?;
        let mut projects = held.projects.clone();
        let Some(listed) = projects.get_mut(&project) else { return Ok(()) };
        listed.references.clear();
        listed.names.retain(|name| self.secrets.remove(project, name).is_err());
        let refused = !listed.names.is_empty();
        if listed.is_empty() {
            projects.remove(&project);
        }
        self.commit(&mut held, projects)?;
        if refused {
            return Err(credential_store());
        }
        Ok(())
    }

    /// How many of the project's own variables these names don't replace.
    pub(crate) fn own_beside(&self, project: Uuid, names: &[String]) -> usize {
        let held = self.held.lock().unwrap();
        held.projects
            .get(&project)
            .map_or(0, |listed| listed.own().filter(|name| !names.contains(name)).count())
    }

    /// Nothing of the shell for this project any more. With no variable of the person's either, the agents' switch goes
    /// back to off.
    pub(crate) fn shell_off(&self, project: Uuid) -> Result<(), Failure> {
        self.shell.turn_off(project)?;
        let mut held = self.held.lock().unwrap();
        if held.projects.get(&project).is_some_and(Listed::is_empty) {
            let mut projects = held.projects.clone();
            projects.remove(&project);
            self.commit(&mut held, projects)?;
        }
        Ok(())
    }

    /// `project.variables`' parameters: the whole of one project's. A name without a value is left out, and so is one
    /// that's looked up, the shell's value of that name too: only a start of the dev server gets those.
    pub(crate) fn params(&self, project: Uuid) -> Value {
        // Kept for a project that's out of Vix Code, and given to nothing until its folder is added again.
        if self.shell.is_out(project) {
            return json!({ "project": project, "variables": {}, "agents": false });
        }
        let held = self.held.lock().unwrap();
        let listed = held.projects.get(&project).cloned().unwrap_or_default();
        let mut variables: Map<String, Value> = self
            .shell
            .values(project)
            .into_iter()
            .filter(|(name, _)| !listed.references.contains_key(name))
            .map(|(name, value)| (name, Value::String(value)))
            .collect();
        for name in listed.names {
            if let Ok(Some(value)) = self.secrets.get(project, &name) {
                variables.insert(name, Value::String(value));
            }
        }
        json!({ "project": project, "variables": variables, "agents": listed.agents })
    }

    pub(crate) fn projects(&self) -> Vec<Uuid> {
        let mut projects: BTreeSet<Uuid> = self.held.lock().unwrap().projects.keys().copied().collect();
        projects.extend(self.shell.chosen_projects());
        projects.into_iter().collect()
    }

    fn offer(&self, project: Uuid, file: &Path) -> Result<Offered, Failure> {
        let (values, refused) = parse_env(&read_env(file)?);
        let mut held = self.held.lock().unwrap();
        let known = held
            .projects
            .get(&project)
            .map(|listed| listed.names.iter().chain(listed.references.keys()).cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        let id = Uuid::new_v4();
        let offered = Offered {
            id,
            file: crate::confirm::display_name(&file.file_name().unwrap_or_default().to_string_lossy(), 80),
            names: values
                .iter()
                .map(|(name, _)| OfferedName {
                    replaces: known.contains(name),
                    name: name.clone(),
                })
                .collect(),
            refused,
        };
        held.import = Some(Import {
            id,
            project,
            at: Instant::now(),
            values,
        });
        Ok(offered)
    }

    /// Takes the ticked names and drops the rest; no name at all is Cancel.
    fn import(&self, project: Uuid, id: Uuid, names: &[String]) -> Result<Variables, Failure> {
        let taken = self.held.lock().unwrap().import.take();
        if names.is_empty() {
            return Ok(self.state(project));
        }
        let Some(import) = taken.filter(|import| import.id == id && import.project == project && import.at.elapsed() < IMPORT_LIFE) else {
            return Err(Failure::new("importExpired", "Choose the file again."));
        };
        let ticked = import.values.into_iter().filter(|(name, _)| names.contains(name));
        self.set_all(project, ticked.collect())
    }

    fn drop_old_import(&self, id: Uuid) {
        let mut held = self.held.lock().unwrap();
        if held.import.as_ref().is_some_and(|import| import.id == id) {
            held.import = None;
        }
    }
}

fn read(file: &Path) -> Held {
    let locked = || Held {
        locked: true,
        ..Held::default()
    };
    let Ok(metadata) = std::fs::metadata(file) else {
        return Held::default();
    };
    if metadata.len() <= MAX_FILE {
        let Ok(data) = std::fs::read(file) else { return locked() };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return locked();
        }
        let valid = |saved: &Saved| {
            (1..=VERSION).contains(&saved.version)
                && saved.projects.len() <= MAX_PROJECTS
                && saved.projects.values().all(|listed| {
                    listed.fits(&[]).is_ok()
                        && listed.names.iter().chain(listed.references.keys()).all(|name| name_allowed(name))
                        && listed.references.values().all(|text| references::parse(text).is_some())
                })
        };
        if let Some(saved) = serde_json::from_value::<Saved>(value).ok().filter(valid) {
            return Held {
                projects: saved.projects,
                ..Held::default()
            };
        }
    }
    let aside = file.with_file_name(format!("variables.damaged-{}.json", Uuid::new_v4()));
    match std::fs::rename(file, aside) {
        Ok(()) => Held::default(),
        Err(_) => locked(),
    }
}

fn read_env(file: &Path) -> Result<String, Failure> {
    let metadata = std::fs::metadata(file).map_err(|_| unreadable())?;
    if !metadata.is_file() || metadata.len() > MAX_ENV_FILE {
        return Err(unreadable());
    }
    std::fs::read_to_string(file).map_err(|_| unreadable())
}

/// The file's variables (the last of a name wins, as `.env` readers have it) and the names it can't take. `$NAME` inside
/// a value stays as written: nothing is expanded.
fn parse_env(text: &str) -> (Vec<(String, String)>, Vec<String>) {
    let mut values: BTreeMap<String, String> = BTreeMap::new();
    let mut refused: Vec<String> = Vec::new();
    for line in text.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        let line = line.strip_prefix("export ").map(str::trim_start).unwrap_or(line);
        let Some((name, value)) = line.split_once('=') else { continue };
        let name = name.trim_end();
        if !name_shape(name) {
            continue;
        }
        match unquoted(value.trim()).filter(|value| name_allowed(name) && value_allowed(value)) {
            Some(value) if values.len() < MAX_ENV_NAMES || values.contains_key(name) => {
                values.insert(name.to_owned(), value);
            }
            _ if refused.len() < MAX_ENV_NAMES && !refused.iter().any(|each| each == name) => refused.push(name.to_owned()),
            _ => {}
        }
    }
    refused.retain(|name| !values.contains_key(name));
    (values.into_iter().collect(), refused)
}

/// A value without its quotes or its trailing comment; None when a quote doesn't end on the line.
fn unquoted(value: &str) -> Option<String> {
    let Some(quote) = value.chars().next().filter(|first| matches!(first, '"' | '\'' | '`')) else {
        let end = value
            .char_indices()
            .find(|(at, c)| *c == '#' && (*at == 0 || value[..*at].ends_with(char::is_whitespace)))
            .map_or(value.len(), |(at, _)| at);
        return Some(value[..end].trim_end().to_owned());
    };
    let mut out = String::new();
    let mut chars = value.chars().skip(1);
    while let Some(c) = chars.next() {
        match c {
            c if c == quote => return Some(out),
            '\\' if quote == '"' => match chars.next()? {
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                escaped @ ('"' | '\\' | '$') => out.push(escaped),
                other => out.extend(['\\', other]),
            },
            c => out.push(c),
        }
    }
    None
}

/// Every project's variables, for an engine that just started, before any lane does. A credential store that waits on
/// the person holds the start up for five seconds at most and goes on in the background. The login shell is read again
/// after that, for the projects that chose something of it.
pub(crate) async fn hand_over(store: Arc<PersonalEnv>, connection: Arc<Connection>) {
    let work = tauri::async_runtime::spawn(async move {
        let give = |projects: Vec<Uuid>| async {
            for project in projects {
                let store = store.clone();
                let Ok(params) = tauri::async_runtime::spawn_blocking(move || store.params(project)).await else {
                    return;
                };
                let _ = connection.request("project.variables", params, QUICK).await;
            }
        };
        give(store.projects()).await;
        store.shell.refresh().await;
        give(store.shell.chosen_projects()).await;
    });
    let _ = tokio::time::timeout(Duration::from_secs(5), work).await;
}

/// Tells the engine about a change now. An engine that isn't running gets it with its next start.
pub(crate) async fn tell(state: &AppState, store: &Arc<PersonalEnv>, project: Uuid) -> Result<(), Failure> {
    let Ok(session) = state.engine.session().await else {
        return Ok(());
    };
    if !session.personal_variables_v1 {
        return Err(Failure::new(
            "variablesUnavailable",
            "Your variables are saved, but this engine doesn't use them yet. Update Vix Code.",
        ));
    }
    let store = store.clone();
    let params = tauri::async_runtime::spawn_blocking(move || store.params(project))
        .await
        .map_err(|_| storage())?;
    session.request("project.variables", params, QUICK).await.map(|_| ())
}

pub(crate) async fn known(state: &AppState, project: Uuid) -> Result<(), Failure> {
    match state.projects.get(project).await {
        Some(_) => Ok(()),
        None => Err(Failure::new("projectMissing", "That project isn't in Vix Code any more.")),
    }
}

async fn change(
    state: &AppState,
    store: &Arc<PersonalEnv>,
    project: Uuid,
    work: impl FnOnce(&PersonalEnv) -> Result<Variables, Failure> + Send + 'static,
) -> Result<Variables, Failure> {
    known(state, project).await?;
    let own = store.clone();
    let result = tauri::async_runtime::spawn_blocking(move || work(&own))
        .await
        .map_err(|_| storage())?;
    // After a refusal too: some of an import may have been kept.
    let told = tell(state, store, project).await;
    let variables = result?;
    told.map(|()| variables)
}

/// A project came into Vix Code. One that was here before has its variables again: the engine gets them as at its start.
pub(crate) async fn project_added(app: &AppHandle, project: Uuid) {
    let (state, store) = (app.state::<AppState>(), app.state::<Arc<PersonalEnv>>());
    let shell = store.shell.chosen_projects().contains(&project);
    if !shell && !store.projects().contains(&project) {
        return;
    }
    let _ = tell(&state, &store, project).await;
    // What it chose of the login shell isn't read for a project that's out.
    if shell && store.shell.values(project).is_empty() {
        store.shell.refresh().await;
        let _ = tell(&state, &store, project).await;
    }
}

/// Permanently Remove Project Data: its values leave the credential store and the engine.
pub(crate) async fn project_erased(state: &AppState, store: &Arc<PersonalEnv>, project: Uuid) -> Result<(), Failure> {
    let own = store.clone();
    let forgotten = tauri::async_runtime::spawn_blocking(move || own.forget(project))
        .await
        .map_err(|_| storage())?;
    let _ = tell(state, store, project).await;
    forgotten
}

#[tauri::command]
pub async fn project_variables(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
) -> Result<Variables, Failure> {
    known(&state, project).await?;
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.state(project))
        .await
        .map_err(|_| storage())
}

/// Sets or replaces one, or removes it when there's no value. The value is never answered.
#[tauri::command]
pub async fn project_variable_set(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
    name: String,
    value: Option<String>,
) -> Result<Variables, Failure> {
    change(&state, &store, project, move |store| match value {
        Some(value) => store.set_all(project, vec![(name, value)]),
        None => store.remove(project, &name),
    })
    .await
}

/// Sets or replaces one whose value stays in the person's vault (references.rs).
#[tauri::command]
pub async fn project_variable_reference(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
    name: String,
    reference: String,
) -> Result<Variables, Failure> {
    if !state.engine.session().await?.looked_up_v1 {
        return Err(Failure::new(
            "variablesUnavailable",
            "This engine doesn't look variables up yet. Update Vix Code.",
        ));
    }
    change(&state, &store, project, move |store| {
        store.set_reference(project, &name, &reference)
    })
    .await
}

/// Whether the agents' own processes get them.
#[tauri::command]
pub async fn project_variables_agents(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
    agents: bool,
) -> Result<Variables, Failure> {
    change(&state, &store, project, move |store| store.set_agents(project, agents)).await
}

/// Opens the system's file dialog and answers the picked file's names. None when the person cancels.
#[tauri::command]
pub async fn project_variables_pick(
    app: AppHandle,
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
) -> Result<Option<Offered>, Failure> {
    known(&state, project).await?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog().file().set_title("Choose a .env file").pick_file(move |file| {
        let _ = sender.send(file);
    });
    let Some(file) = receiver.await.ok().flatten().and_then(|file| file.into_path().ok()) else {
        return Ok(None);
    };
    let reading = store.inner().clone();
    let offered = tauri::async_runtime::spawn_blocking(move || reading.offer(project, &file))
        .await
        .map_err(|_| storage())??;
    let (store, id) = (store.inner().clone(), offered.id);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(IMPORT_LIFE).await;
        store.drop_old_import(id);
    });
    Ok(Some(offered))
}

/// Takes the names the person ticked from the picked file; none is Cancel, and drops what was read.
#[tauri::command]
pub async fn project_variables_import(
    state: State<'_, AppState>,
    store: State<'_, Arc<PersonalEnv>>,
    project: Uuid,
    id: Uuid,
    names: Vec<String>,
) -> Result<Variables, Failure> {
    change(&state, &store, project, move |store| store.import(project, id, &names)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[derive(Clone, Default)]
    struct Fake {
        values: Arc<Mutex<HashMap<(Uuid, String), String>>>,
        refuses: Arc<Mutex<bool>>,
    }
    impl Secrets for Fake {
        fn get(&self, project: Uuid, name: &str) -> Result<Option<String>, ()> {
            Ok(self.values.lock().unwrap().get(&(project, name.to_owned())).cloned())
        }
        fn set(&self, project: Uuid, name: &str, value: &str) -> Result<(), ()> {
            if *self.refuses.lock().unwrap() {
                return Err(());
            }
            self.values.lock().unwrap().insert((project, name.to_owned()), value.to_owned());
            Ok(())
        }
        fn remove(&self, project: Uuid, name: &str) -> Result<(), ()> {
            if *self.refuses.lock().unwrap() {
                return Err(());
            }
            self.values.lock().unwrap().remove(&(project, name.to_owned()));
            Ok(())
        }
    }

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vix-variables-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(path)
        }
        fn file(&self) -> PathBuf {
            self.0.join("variables.json")
        }
        fn store(&self, secrets: &Fake) -> Arc<PersonalEnv> {
            PersonalEnv::new(self.file(), Box::new(secrets.clone()))
        }
        /// Everything in every file here.
        fn text(&self) -> String {
            std::fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| String::from_utf8_lossy(&std::fs::read(entry.unwrap().path()).unwrap()).into_owned())
                .collect()
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn one(name: &str, value: &str) -> Vec<(String, String)> {
        vec![(name.to_owned(), value.to_owned())]
    }

    /// The engine's test has the same names (`SidecarPersonalVariablesTests`): change both.
    #[test]
    #[rustfmt::skip]
    fn names_that_could_take_over_a_process_are_refused() {
        for name in [
            "DATABASE_URL", "STRIPE_KEY", "NODE_ENV", "NEXT_PUBLIC_API", "VITE_TOKEN", "AWS_REGION", "SENTRY_DSN", "lower_case", "_X",
            "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GOOGLE_API_KEY", "PORTS", "PATHS", "GITHUB_TOKEN", &"A".repeat(64),
        ] {
            assert!(name_allowed(name), "{name} is allowed");
        }
        for name in [
            "PATH", "path", "HOME", "SHELL", "NODE_OPTIONS", "node_options", "NODE_PATH", "NODE_TLS_REJECT_UNAUTHORIZED",
            "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "LD_LIBRARY_PATH", "GIT_SSH_COMMAND", "GIT_CONFIG_GLOBAL", "SSH_AUTH_SOCK", "BASH_ENV",
            "ENV", "PROMPT_COMMAND", "PYTHONSTARTUP", "PYTHONPATH", "PERL5OPT", "RUBYOPT", "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS",
            "NPM_CONFIG_REGISTRY", "npm_config_registry", "HTTPS_PROXY", "http_proxy", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE",
            "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR", "OPENAI_BASE_URL", "CODEX_HOME", "VIXENTIO_BACKEND_URL", "GOFLAGS", "MAKEFLAGS", "CC",
            "CXX", "LESSOPEN", "BASHOPTS", "GCONV_PATH", "HOSTALIASES", "COMSPEC", "OPENSSL_CONF", "SSLKEYLOGFILE", "COREPACK_NPM_REGISTRY",
            "PIP_INDEX_URL", "UV_INDEX_URL", "PORT", "HOST", "VIX_PORT_BASE", "TMPDIR", "IFS", "RUSTC_WRAPPER", "CARGO_HOME",
            "ELECTRON_RUN_AS_NODE", "XDG_CONFIG_HOME", "BUN_OPTIONS", "GH_HOST", "", "1ABC", "A-B", "A B", "A=B", "É", &"A".repeat(65),
        ] {
            assert!(!name_allowed(name), "{name} is refused");
        }
    }

    #[test]
    fn a_value_is_only_ever_in_the_credential_store_and_the_engines_parameters() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        let value = "postgres://app:hunter2hunter2@127.0.0.1/app";
        let shown = store.set_all(project, one("DATABASE_URL", value)).unwrap();
        assert_eq!(
            serde_json::to_value(&shown).unwrap(),
            json!({ "variables": [{ "name": "DATABASE_URL", "set": true }], "agents": false })
        );
        assert!(folder.text().contains("DATABASE_URL") && !folder.text().contains("hunter2"));
        // The next launch still has it for the engine, from the credential store.
        let next = folder.store(&secrets);
        assert_eq!(
            next.params(project),
            json!({ "project": project, "variables": { "DATABASE_URL": value }, "agents": false })
        );
        // Refusals never repeat what was typed.
        for (name, value) in [
            ("NODE_OPTIONS", "hunter2"),
            ("TOKEN", "hunter2\nhunter2"),
            ("TOKEN", &"hunter2".repeat(300)),
        ] {
            let refused = next.set_all(project, one(name, value)).unwrap_err();
            assert!(!format!("{refused:?}").contains("hunter2"));
        }
        assert_eq!(next.state(project).variables.len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(folder.file()).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn agents_get_them_only_once_the_person_said_so_and_not_after_the_last_is_removed() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        assert!(store.set_agents(project, true).is_err());
        assert!(!store.set_all(project, one("A_KEY", "one")).unwrap().agents);
        assert!(store.set_agents(project, true).unwrap().agents);
        assert_eq!(folder.store(&secrets).params(project)["agents"], true);
        let none = Variables {
            variables: vec![],
            agents: false,
        };
        assert_eq!(store.remove(project, "A_KEY").unwrap(), none);
        assert!(secrets.values.lock().unwrap().is_empty());
        assert!(!store.set_all(project, one("A_KEY", "two")).unwrap().agents, "off again");
    }

    #[test]
    fn a_missing_value_reads_as_not_set_and_a_store_that_refuses_says_so() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        store.set_all(project, one("ONE", "1")).unwrap();
        store.set_all(project, one("TWO", "2")).unwrap();
        secrets.values.lock().unwrap().remove(&(project, "ONE".into()));
        let shown = store.state(project).variables;
        assert_eq!(
            shown.iter().map(|each| (each.name.as_str(), each.set)).collect::<Vec<_>>(),
            [("ONE", false), ("TWO", true)]
        );
        assert_eq!(store.params(project)["variables"], json!({ "TWO": "2" }));
        *secrets.refuses.lock().unwrap() = true;
        assert_eq!(store.set_all(project, one("ONE", "1")).unwrap_err().reason, "credentialStore");
        assert_eq!(store.remove(project, "TWO").unwrap_err().reason, "credentialStore");
        assert_eq!(store.state(project).variables.len(), 2, "still listed, so it can be removed again");
    }

    #[test]
    fn projects_never_see_each_others_and_an_erased_project_takes_its_values_along() {
        let (folder, secrets) = (Folder::new(), Fake::default());
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());
        let store = folder.store(&secrets);
        store.set_all(first, one("KEY_A", "a")).unwrap();
        store.set_all(second, one("KEY_A", "b")).unwrap();
        assert_eq!(store.params(second)["variables"], json!({ "KEY_A": "b" }));
        // A value the credential store won't let go stays listed, so it can be tried again.
        *secrets.refuses.lock().unwrap() = true;
        assert_eq!(store.forget(first).unwrap_err().reason, "credentialStore");
        assert_eq!(store.projects().len(), 2);
        *secrets.refuses.lock().unwrap() = false;
        store.forget(first).unwrap();
        assert_eq!(store.projects(), [second]);
        assert_eq!(secrets.values.lock().unwrap().len(), 1);
        let many: Vec<_> = (0..51).map(|n| (format!("V{n}"), "x".to_owned())).collect();
        assert_eq!(store.set_all(first, many).unwrap_err().reason, "tooManyVariables");
        assert_eq!(store.projects(), [second]);
    }

    #[tokio::test]
    async fn a_removed_projects_values_stay_kept_reach_no_engine_and_are_back_with_its_folder() {
        let (folder, secrets) = (Folder::new(), Fake::default());
        let elsewhere = Folder::new();
        let root = elsewhere.0.join("acme");
        std::fs::create_dir_all(root.join(".git")).unwrap();
        let projects = Arc::new(crate::projects::Projects::load(elsewhere.0.join("settings.json")));
        let project = projects.add(&root).await.unwrap().id;
        let store = folder.store(&secrets);
        store.shell.with_projects(projects.clone());
        store.set_all(project, one("KEY_A", "a")).unwrap();
        store.set_agents(project, true).unwrap();
        let whole = store.params(project);
        assert_eq!(whole["variables"], json!({ "KEY_A": "a" }));

        projects.remove(project).await.unwrap();
        assert_eq!(
            store.params(project),
            json!({ "project": project, "variables": {}, "agents": false })
        );
        // Still there after a restart, in the credential store and not in the list's file.
        let next = folder.store(&secrets);
        next.shell.with_projects(projects.clone());
        assert_eq!(secrets.values.lock().unwrap().len(), 1);
        assert!(!folder.text().contains("\"a\""));
        assert_eq!(projects.add(&root).await.unwrap().id, project);
        assert_eq!(next.params(project), whole);
    }

    #[test]
    fn a_reference_is_kept_in_the_list_and_given_to_nothing_but_a_start() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        store.set_all(project, one("DB", "kept-value")).unwrap();
        store.set_all(project, one("OTHER", "x")).unwrap();
        assert!(folder.text().contains("\"version\":1"));
        let shown = store.set_reference(project, "DB", "op://Dev/Db/password").unwrap();
        assert_eq!(shown.variables[0].reference.as_deref(), Some("op://Dev/Db/password"));
        assert!(
            !secrets.values.lock().unwrap().contains_key(&(project, "DB".into())),
            "the old value left the store"
        );
        // The engine's whole set, which agents can be given, never has it.
        store.set_agents(project, true).unwrap();
        let next = folder.store(&secrets);
        assert_eq!(
            next.params(project),
            json!({ "project": project, "variables": { "OTHER": "x" }, "agents": true })
        );
        assert_eq!(next.references(project), one("DB", "op://Dev/Db/password"));
        assert!(folder.text().contains("\"version\":2"));
        for (name, reference, reason) in [
            ("NODE_OPTIONS", "op://a/b/c", "variableName"),
            ("DB", "hunter2", "variableReference"),
        ] {
            assert_eq!(next.set_reference(project, name, reference).unwrap_err().reason, reason);
        }
        // A value takes its place, and either can be removed.
        next.set_all(project, one("DB", "again")).unwrap();
        assert!(next.references(project).is_empty() && folder.text().contains("\"version\":1"));
        next.set_reference(project, "DB", "aws-sm://db#PASS").unwrap();
        next.remove(project, "OTHER").unwrap();
        assert!(next.state(project).agents, "one is left");
        assert!(next.remove(project, "DB").unwrap().variables.is_empty());
        assert!(next.projects().is_empty());
        next.set_reference(project, "DB", "op://a/b/c").unwrap();
        next.forget(project).unwrap();
        assert!(next.projects().is_empty());
    }

    #[test]
    fn a_newer_list_is_left_alone_and_a_damaged_one_set_aside() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        std::fs::write(folder.file(), r#"{"version":3,"projects":{}}"#).unwrap();
        let store = folder.store(&secrets);
        assert_eq!(store.set_all(project, one("A_KEY", "1")).unwrap_err().reason, "variablesReadOnly");
        assert_eq!(store.forget(project).unwrap_err().reason, "variablesReadOnly");
        assert!(folder.text().contains("\"version\":3"));
        assert!(secrets.values.lock().unwrap().is_empty());
        std::fs::write(folder.file(), "{").unwrap();
        folder.store(&secrets).set_all(project, one("A_KEY", "1")).unwrap();
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 2);
    }

    #[test]
    fn an_env_file_offers_names_and_only_the_ticked_ones_are_taken_once() {
        let (folder, secrets, project) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let source = std::env::temp_dir().join(format!("vix-env-{}", Uuid::new_v4()));
        let lines = [
            "\u{feff}# local=x",
            "export API_URL=http://127.0.0.1:3000 # dev",
            r#"SECRET="a \"b\" #c""#,
            "SINGLE='x $Y'",
            "EMPTY=",
            "HASH=a#b",
            "not a line",
            "NODE_OPTIONS=--require ./x",
            "CERT=\"-----BEGIN",
            "abc",
            "-----END\"",
            r#"LINES="a\nb""#,
            "HASH=last",
            "API-URL=x",
        ];
        std::fs::write(&source, lines.join("\n")).unwrap();
        let store = folder.store(&secrets);
        store.set_all(project, one("SECRET", "old")).unwrap();
        let offered = store.offer(project, &source).unwrap();
        let names: Vec<_> = offered.names.iter().map(|each| (each.name.as_str(), each.replaces)).collect();
        assert_eq!(
            names,
            [
                ("API_URL", false),
                ("EMPTY", false),
                ("HASH", false),
                ("SECRET", true),
                ("SINGLE", false)
            ]
        );
        assert_eq!(offered.refused, ["NODE_OPTIONS", "CERT", "LINES"]);
        assert!(!serde_json::to_string(&offered).unwrap().contains("127.0.0.1"));
        // For another project it's refused, and what was read is gone.
        let ticked = ["API_URL".to_owned(), "SECRET".to_owned(), "NODE_OPTIONS".to_owned()];
        for project in [Uuid::new_v4(), project] {
            assert_eq!(store.import(project, offered.id, &ticked).unwrap_err().reason, "importExpired");
        }
        let offered = store.offer(project, &source).unwrap();
        assert_eq!(store.import(project, offered.id, &ticked).unwrap().variables.len(), 2);
        assert_eq!(
            store.params(project)["variables"],
            json!({ "API_URL": "http://127.0.0.1:3000", "SECRET": "a \"b\" #c" })
        );
        // Cancel drops what was read.
        let offered = store.offer(project, &source).unwrap();
        store.import(project, offered.id, &[]).unwrap();
        assert!(store.held.lock().unwrap().import.is_none());
        assert!(!folder.text().contains("127.0.0.1"));
        std::fs::remove_file(&source).unwrap();
        assert_eq!(store.offer(project, &source).unwrap_err().reason, "envFile");
        assert_eq!(store.offer(project, &folder.0).unwrap_err().reason, "envFile");
    }
}
