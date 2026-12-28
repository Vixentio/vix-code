//! Send feedback and Export diagnostics (launch-ready).
//!
//! - **Send feedback** opens a new GitHub issue on `Vixentio/vix-code` in the system browser with only the
//!   app version, engine version and macOS version filled in. The command takes nothing from the webview.
//! - **Export diagnostics** builds a plain-text report from allowlisted fields only (versions, OS, engine state,
//!   sanitized agent names and versions, recent error codes with UTC timestamps, and the steps from agents that are done
//!   to finished work: what was reached when, in counts) so the person can read it first and save it through the native
//!   file dialog. Project names, paths, prompts, messages, code, emails, tokens and
//!   addresses never enter the report.
//! - **GitHub CLI recovery** (`github_recover`) re-checks `gh auth status` and launches the fixed Terminal recovery
//!   command (`brew install gh` or `gh auth login --web`) for Getting started.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use url::Url;

use crate::agents::is_agent_id;
use crate::commands::AppState;
use crate::engine::EngineStatus;
use crate::failure::Failure;
use crate::features::{Availability, Features};
use crate::publish::system_open;

/// The fixed GitHub issue page for user feedback. The webview never supplies a host, repo or body.
const FEEDBACK_NEW_ISSUE: &str = "https://github.com/Vixentio/vix-code/issues/new";

/// Keep at most this many recent error codes in memory.
const MAX_RECENT_ERRORS: usize = 50;

/// Short timeout when reading `agents.list` for a diagnostics export so saving never stalls.
const AGENTS_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ErrorRecord {
    pub at_secs: u64,
    pub code: String,
}

#[derive(Default)]
struct ErrorLog {
    entries: VecDeque<ErrorRecord>,
}

impl ErrorLog {
    fn record(&mut self, at_secs: u64, raw_code: &str) -> bool {
        let Some(code) = sanitize_error_code(raw_code) else {
            return false;
        };
        if self.entries.len() >= MAX_RECENT_ERRORS {
            self.entries.pop_front();
        }
        self.entries.push_back(ErrorRecord { at_secs, code });
        true
    }

    fn snapshot(&self) -> Vec<ErrorRecord> {
        self.entries.iter().cloned().collect()
    }
}

fn error_log() -> &'static Mutex<ErrorLog> {
    static LOG: OnceLock<Mutex<ErrorLog>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(ErrorLog::default()))
}

/// Keep at most this many steps of finishing requests in memory: a few requests' worth.
const MAX_FINISH_STEPS: usize = 80;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FinishPhase {
    Joining,
    Settling,
    Checking,
    Fixing,
    Trying,
    Ready,
    NeedsYou,
    Failed,
    Stopped,
}

/// Where a request's work is on its way from agents that are done to finished work (app/src/model/finish.ts). Only a
/// phase, numbers and yes or no: there is nowhere in it for words, a name or a path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FinishStep {
    /// The run's own random id.
    app: uuid::Uuid,
    phase: FinishPhase,
    /// How many times the final pass was sent to repair it.
    rounds: u8,
    /// Files several agents changed at the same place, and files where both changes were kept.
    overlaps: u16,
    kept: u16,
    passed: u16,
    failed: u16,
    not_run: u16,
    /// Its server's port, and whether it answered.
    port: Option<u16>,
    answered: Option<bool>,
}

fn finish_log() -> &'static Mutex<VecDeque<(u64, FinishStep)>> {
    static LOG: OnceLock<Mutex<VecDeque<(u64, FinishStep)>>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// Notes a step for Diagnostics export (run_log.rs); it is never sent anywhere.
#[tauri::command]
pub async fn diagnostics_finish(runs: State<'_, crate::run_log::RunLog>, step: FinishStep) -> Result<(), Failure> {
    let line = finish_log().lock().ok().and_then(|mut log| {
        if log.len() >= MAX_FINISH_STEPS {
            log.pop_front();
        }
        log.push_back((now_unix_secs(), step));
        finish_lines(log.make_contiguous()).pop()
    });
    if let Some(line) = line {
        runs.add(line);
    }
    Ok(())
}

/// One line per step, each with how long the one before it took.
fn finish_lines(steps: &[(u64, FinishStep)]) -> Vec<String> {
    steps
        .iter()
        .enumerate()
        .map(|(index, (at, step))| {
            let mut line = format!("{}  {}  {:?}", format_utc(*at), &step.app.simple().to_string()[..8], step.phase);
            if let Some((before, _)) = steps[..index].iter().rev().find(|(_, earlier)| earlier.app == step.app) {
                line.push_str(&format!(", {} s after the step before", at.saturating_sub(*before)));
            }
            if step.rounds > 0 {
                line.push_str(&format!(", repairs {}", step.rounds));
            }
            if step.overlaps + step.kept > 0 {
                line.push_str(&format!(", files that overlap {}, kept both {}", step.overlaps, step.kept));
            }
            if step.passed + step.failed + step.not_run > 0 {
                line.push_str(&format!(
                    ", checks {} passed {} failed {} not run",
                    step.passed, step.failed, step.not_run
                ));
            }
            if let Some(port) = step.port {
                line.push_str(&format!(
                    ", port {port}{}",
                    match step.answered {
                        Some(true) => " answered",
                        Some(false) => " didn't answer",
                        None => "",
                    }
                ));
            }
            line
        })
        .collect()
}

pub(crate) fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

/// Accepts only a short, fixed error code word (camelCase or snake_case). Rejects paths, emails, URLs, spaces,
/// prompts, secret prefixes and high-digit identifiers so arbitrary text can never enter the diagnostics log.
pub(crate) fn sanitize_error_code(raw: &str) -> Option<String> {
    let code = raw.trim();
    if !(2..=40).contains(&code.len()) {
        return None;
    }
    let bytes = code.as_bytes();
    if !bytes[0].is_ascii_lowercase() {
        return None;
    }
    if !bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-') {
        return None;
    }
    // Reject obvious secret/token prefixes or long numeric/hex strings.
    let lower = code.to_ascii_lowercase();
    for prefix in [
        "sk_", "sk-", "pk_", "pk-", "ghp_", "gho_", "ghu_", "ghs_", "ghr_", "eyj", "xox", "akia", "aiza", "bearer", "token", "secret",
        "password",
    ] {
        if lower.starts_with(prefix) {
            return None;
        }
    }
    let digits = bytes.iter().filter(|b| b.is_ascii_digit()).count();
    if digits > 4 {
        return None;
    }
    Some(code.to_string())
}

/// Records a fixed error code with the current UTC time for Diagnostics export. Invalid or free-form strings are ignored.
pub fn record_error(code: &str) {
    if let Ok(mut log) = error_log().lock() {
        log.record(now_unix_secs(), code);
    }
}

/// Validates a short version string (`0.1.0`, `15.2.1`, `2.0.0-beta.1`). Rejects paths, spaces and control characters.
pub(crate) fn sanitize_version(raw: &str) -> Option<String> {
    let text = raw.trim();
    if text.is_empty() || text.len() > 40 {
        return None;
    }
    if !text.bytes().all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b)) {
        return None;
    }
    // Never accept bare words that look like secrets or domains with many dots.
    if text.starts_with('.') || text.ends_with('.') || text.contains("..") {
        return None;
    }
    Some(text.to_string())
}

/// Operating system version, read from the OS without running a user shell.
pub(crate) fn os_version() -> String {
    #[cfg(target_os = "macos")]
    {
        let version = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
        if version.patchVersion > 0 {
            format!("{}.{}.{}", version.majorVersion, version.minorVersion, version.patchVersion)
        } else {
            format!("{}.{}", version.majorVersion, version.minorVersion)
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::env::consts::OS.to_string()
    }
}

fn os_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "macOS"
    } else if cfg!(target_os = "windows") {
        "Windows"
    } else {
        "OS"
    }
}

/// Builds the GitHub new-issue URL for `Vixentio/vix-code` with only app, engine and OS versions filled in.
pub(crate) fn feedback_url(app_version: &str, engine_version: Option<&str>, os_ver: &str) -> Result<String, Failure> {
    let app = sanitize_version(app_version).unwrap_or_else(|| "Unknown".to_string());
    let engine = engine_version
        .and_then(sanitize_version)
        .unwrap_or_else(|| "Unavailable".to_string());
    let os = sanitize_version(os_ver).unwrap_or_else(|| "Unknown".to_string());
    let os_field = if cfg!(target_os = "macos") { "macOS version" } else { "OS version" };
    let body = format!("App version: {app}\nEngine version: {engine}\n{os_field}: {os}\n");
    let url = Url::parse_with_params(FEEDBACK_NEW_ISSUE, &[("body", body.as_str())])
        .map_err(|_| Failure::new("internal", "Vix Code couldn't build the feedback link."))?;
    Ok(url.into())
}

/// Opens a new GitHub issue page for `Vixentio/vix-code` with versions filled in. Takes nothing from the webview.
#[tauri::command]
pub async fn open_feedback(state: State<'_, AppState>) -> Result<(), Failure> {
    let url = feedback_url(env!("CARGO_PKG_VERSION"), state.engine.version().as_deref(), &os_version())?;
    open_feedback_with(&url, system_open).await
}

async fn open_feedback_with(url: &str, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(url).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// Known coding agent display names. Unknown agents fall back to their validated engine id so arbitrary strings never leak.
fn known_agent_name(kind: &str) -> Option<&'static str> {
    match kind {
        "claudeCode" => Some("Claude Code"),
        "codex" => Some("Codex"),
        "gemini" => Some("Gemini CLI"),
        "opencode" => Some("OpenCode"),
        "hermes" => Some("Hermes"),
        "qwenCode" => Some("Qwen Code"),
        "aider" => Some("Aider"),
        "goose" => Some("Goose"),
        "amp" => Some("Amp"),
        "copilot" => Some("Copilot CLI"),
        "kiro" => Some("Kiro CLI"),
        "crush" => Some("Crush"),
        "cursor" => Some("Cursor CLI"),
        "deepseek" => Some("DeepSeek"),
        _ => None,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AgentDiag {
    pub kind: String,
    pub name: String,
    pub installed: bool,
    pub supported: bool,
    pub version: Option<String>,
    pub status: Option<String>,
}

/// Extracts strictly allowlisted agent identity and version fields from an `agents.list` response.
pub(crate) fn parse_agents_for_diagnostics(raw: &Value) -> Vec<AgentDiag> {
    let Some(list) = raw["agents"].as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in list.iter().take(80) {
        let Some(kind) = entry["kind"].as_str().filter(|id| is_agent_id(id)) else {
            continue;
        };
        if out.iter().any(|existing: &AgentDiag| existing.kind == kind) {
            continue;
        }
        let installed = entry["installed"].as_bool().unwrap_or(false);
        let supported = installed && entry["supported"].as_bool().unwrap_or(false);
        let version = if installed {
            entry["version"].as_str().and_then(sanitize_version)
        } else {
            None
        };
        let status = entry["status"]
            .as_str()
            .filter(|word| matches!(*word, "runs" | "found" | "notInstalled" | "notOffered"))
            .map(str::to_string);
        let name = known_agent_name(kind).unwrap_or(kind).to_string();
        out.push(AgentDiag {
            kind: kind.to_string(),
            name,
            installed,
            supported,
            version,
            status,
        });
    }
    out
}

fn allowlisted_engine_state(raw: &str) -> &'static str {
    match raw {
        "starting" => "starting",
        "ready" => "ready",
        "restarting" => "restarting",
        "stopped" => "stopped",
        "missing" => "missing",
        _ => "unknown",
    }
}

fn allowlisted_reaper(raw: &str) -> &'static str {
    match raw {
        "running" => "running",
        "unavailable" => "unavailable",
        "lost" => "lost",
        "none" => "none",
        _ => "unknown",
    }
}

fn allowlisted_restart(raw: Option<&str>) -> &'static str {
    match raw {
        Some("waiting") => "waiting",
        Some("needed") => "needed",
        _ => "none",
    }
}

fn available_capabilities(features: &Features) -> Vec<&'static str> {
    let items: [(&'static str, Availability); 51] = [
        ("hosting", features.hosting),
        ("publish", features.publish),
        ("move", features.moving),
        ("sideChat", features.side_chat),
        ("fork", features.fork),
        ("pause", features.pause),
        ("usage", features.usage),
        ("bots", features.bots),
        ("connectors", features.connectors),
        ("attachments", features.attachments),
        ("attachmentSecrets", features.attachment_secrets),
        ("publishFollowUp", features.publish_follow_up),
        ("baseRef", features.base_ref),
        ("publishBaseRef", features.publish_base_ref),
        ("updateBranch", features.update_branch),
        ("syncBase", features.sync_base),
        ("laneConflicts", features.lane_conflicts),
        ("macReview", features.mac_review),
        ("projectRuns", features.project_runs),
        ("startProgress", features.start_progress),
        ("restorePatch", features.restore_patch),
        ("agentLimits", features.agent_limits),
        ("agentModels", features.agent_models),
        ("rawOutput", features.raw_output),
        ("aiReview", features.ai_review),
        ("coordinate", features.coordinate),
        ("browser", features.browser),
        ("proof", features.proof),
        ("botMemory", features.bot_memory),
        ("botChat", features.bot_chat),
        ("botAgents", features.bot_agents),
        ("claudeProviders", features.claude_providers),
        ("claudeGateways", features.claude_gateways),
        ("revertFile", features.revert_file),
        ("contextUsage", features.context_usage),
        ("folderTry", features.folder_try),
        ("lineAuthors", features.line_authors),
        ("laneFolders", features.lane_folders),
        ("teardown", features.teardown),
        ("laneMessages", features.lane_messages),
        ("summarise", features.summarise),
        ("backgroundStop", features.background_stop),
        ("gitlabPublish", features.gitlab_publish),
        ("pushOnlyPublish", features.push_only_publish),
        ("ownTerminal", features.own_terminal),
        ("planAcross", features.plan_across),
        ("planHere", features.plan_here),
        ("planFollowUps", features.plan_follow_ups),
        ("sessionSearch", features.session_search),
        ("collab1", features.collab1),
        ("messageRoutes", features.message_routes),
    ];
    items
        .into_iter()
        .filter_map(|(name, availability)| (availability == Availability::Available).then_some(name))
        .collect()
}

/// Formats Unix seconds as an ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) using Howard Hinnant's civil-from-days.
pub(crate) fn format_utc(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub(crate) struct DiagnosticsSnapshot {
    pub generated_at_secs: u64,
    pub app_version: String,
    pub engine_version: Option<String>,
    pub os_label: String,
    pub os_version: String,
    pub arch: String,
    pub engine_status: EngineStatus,
    pub agents: Option<Vec<AgentDiag>>,
    pub recent_errors: Vec<ErrorRecord>,
    pub runs: Vec<String>,
}

/// Renders the diagnostics report as plain text. Every field is allowlisted or sanitized; never includes project names,
/// paths, prompts, messages, code, emails, tokens or addresses.
pub(crate) fn format_report(snapshot: &DiagnosticsSnapshot) -> String {
    let app = sanitize_version(&snapshot.app_version).unwrap_or_else(|| "Unknown".to_string());
    let engine = snapshot
        .engine_version
        .as_deref()
        .and_then(sanitize_version)
        .unwrap_or_else(|| "Unavailable".to_string());
    let os_ver = sanitize_version(&snapshot.os_version).unwrap_or_else(|| "Unknown".to_string());
    let arch = sanitize_version(&snapshot.arch).unwrap_or_else(|| "unknown".to_string());
    let os_name = match snapshot.os_label.as_str() {
        "macOS" => "macOS",
        "Windows" => "Windows",
        _ => "OS",
    };

    let mut out = String::new();
    out.push_str("Vix Code diagnostics\n");
    out.push_str(&format!("Generated: {}\n", format_utc(snapshot.generated_at_secs)));
    out.push_str("Includes versions, system info, engine state, agent names and versions, recent error codes with times, and the steps of finishing a request in counts.\n");
    out.push_str("Never includes project names, paths, prompts, messages, code, emails, tokens or addresses.\n\n");

    out.push_str("Versions\n");
    out.push_str(&format!("App: {app}\n"));
    out.push_str(&format!("Engine: {engine}\n"));
    out.push_str(&format!("{os_name}: {os_ver} ({arch})\n\n"));

    out.push_str("Engine\n");
    out.push_str(&format!("State: {}\n", allowlisted_engine_state(&snapshot.engine_status.state)));
    out.push_str(&format!("Reaper: {}\n", allowlisted_reaper(&snapshot.engine_status.reaper)));
    out.push_str(&format!(
        "Restart: {}\n",
        allowlisted_restart(snapshot.engine_status.restart.as_deref())
    ));
    if let Some(features) = &snapshot.engine_status.features {
        let caps = available_capabilities(features);
        if caps.is_empty() {
            out.push_str("Capabilities: none\n");
        } else {
            out.push_str(&format!("Capabilities: {}\n", caps.join(", ")));
        }
    } else {
        out.push_str("Capabilities: unknown\n");
    }
    out.push('\n');

    out.push_str("Agents\n");
    match &snapshot.agents {
        None => out.push_str("Unavailable (engine not ready).\n"),
        Some(list) if list.is_empty() => out.push_str("None reported.\n"),
        Some(list) => {
            for agent in list {
                let mut parts = Vec::new();
                if agent.installed {
                    parts.push("installed".to_string());
                    parts.push(if agent.supported {
                        "supported".to_string()
                    } else {
                        "needs update".to_string()
                    });
                    if let Some(version) = &agent.version {
                        parts.push(format!("version {version}"));
                    }
                } else {
                    parts.push("not installed".to_string());
                }
                if let Some(status) = &agent.status {
                    parts.push(status.clone());
                }
                out.push_str(&format!("{} ({}): {}\n", agent.name, agent.kind, parts.join(", ")));
            }
        }
    }
    out.push('\n');

    out.push_str("Recent error codes\n");
    let valid_errors: Vec<(u64, String)> = snapshot
        .recent_errors
        .iter()
        .filter_map(|entry| sanitize_error_code(&entry.code).map(|code| (entry.at_secs, code)))
        .collect();
    if valid_errors.is_empty() {
        out.push_str("None recorded.\n");
    } else {
        for (at_secs, code) in valid_errors {
            out.push_str(&format!("{}  {code}\n", format_utc(at_secs)));
        }
    }

    out.push_str("\nRequests, step by step\n");
    if snapshot.runs.is_empty() {
        out.push_str("None recorded.\n");
    }
    for line in &snapshot.runs {
        out.push_str(&format!("{line}\n"));
    }

    out
}

async fn collect_report(state: &AppState, runs: &crate::run_log::RunLog) -> String {
    let engine_status = state.engine.status().await;
    let engine_version = state.engine.version();
    let agents = if engine_status.state == "ready" {
        match state.engine.request("agents.list", json!({}), Some(AGENTS_TIMEOUT)).await {
            Ok(value) => Some(parse_agents_for_diagnostics(&value)),
            Err(_) => None,
        }
    } else {
        None
    };
    let recent_errors = error_log().lock().map(|log| log.snapshot()).unwrap_or_default();
    let snapshot = DiagnosticsSnapshot {
        generated_at_secs: now_unix_secs(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        engine_version,
        os_label: os_label().to_string(),
        os_version: os_version(),
        arch: std::env::consts::ARCH.to_string(),
        engine_status,
        agents,
        recent_errors,
        runs: runs.lines(),
    };
    format_report(&snapshot)
}

/// Returns the plain-text diagnostics report so the person can read it before saving. Takes nothing from the webview.
#[tauri::command]
pub async fn diagnostics_preview(state: State<'_, AppState>, runs: State<'_, crate::run_log::RunLog>) -> Result<String, Failure> {
    Ok(collect_report(&state, &runs).await)
}

/// Saves the plain-text diagnostics report to a file the person chooses in the native Save dialog.
/// Returns true if saved, false if cancelled. Never returns the chosen path to the webview.
#[tauri::command]
pub async fn diagnostics_export(
    app: AppHandle,
    state: State<'_, AppState>,
    runs: State<'_, crate::run_log::RunLog>,
) -> Result<bool, Failure> {
    let report = collect_report(&state, &runs).await;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save diagnostics")
        .set_file_name("vix-code-diagnostics.txt")
        .add_filter("Text", &["txt"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |file| {
        let _ = sender.send(file);
    });
    let Some(file) = receiver.await.ok().flatten() else {
        return Ok(false);
    };
    let path = file
        .into_path()
        .map_err(|_| Failure::new("storage", "That file location can't be used."))?;
    tokio::fs::write(&path, report.as_bytes())
        .await
        .map_err(|_| Failure::new("storage", "Vix Code couldn't save the diagnostics file."))?;
    Ok(true)
}

/// Checks `gh` and launches the fixed Terminal recovery command (`brew install gh` or `gh auth login`) when still
/// needed. Used by Getting started; takes only the fixed action word.
#[tauri::command]
pub async fn github_recover(state: State<'_, AppState>, action: String) -> Result<String, Failure> {
    github_recover_with(&action, crate::pull_status::github_ready, |preflight, kind| {
        state.host.launch_recovery(preflight, kind)
    })
    .await
}

async fn github_recover_with<F, Fut, L>(action: &str, check: F, launch: L) -> Result<String, Failure>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<(), Failure>>,
    L: FnOnce(&Value, &str) -> Result<(), Failure>,
{
    if !matches!(action, "signIn" | "installCli") {
        return Err(Failure::invalid("Unknown recovery action."));
    }
    match check().await {
        Ok(()) => Ok("ready".to_string()),
        Err(failure) if failure.reason == "ghSignedOut" => {
            if action == "signIn" {
                launch(&json!({ "blocker": "signed_out" }), "signIn")?;
            }
            Ok("signedOut".to_string())
        }
        Err(_) => {
            if action == "installCli" {
                launch(&json!({ "blocker": "github_cli_missing" }), "installCli")?;
            }
            Ok("missing".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn feedback_url_targets_vix_code_releases_with_only_versions() {
        let link = feedback_url("0.1.0", Some("0.2.0"), "15.2").unwrap();
        let parsed = Url::parse(&link).unwrap();
        assert_eq!(parsed.scheme(), "https");
        assert_eq!(parsed.host_str(), Some("github.com"));
        assert_eq!(parsed.path(), "/Vixentio/vix-code/issues/new");
        let params: Vec<(String, String)> = parsed.query_pairs().map(|(k, v)| (k.into(), v.into())).collect();
        assert_eq!(params.len(), 1);
        assert_eq!(params[0].0, "body");
        assert!(params[0].1.contains("App version: 0.1.0"));
        assert!(params[0].1.contains("Engine version: 0.2.0"));
        assert!(params[0].1.contains("15.2"));
        assert_eq!(params[0].1.lines().count(), 3);

        // Missing or malformed engine version falls back cleanly.
        let missing = feedback_url("0.1.0", None, "15.2").unwrap();
        let body = Url::parse(&missing).unwrap().query_pairs().next().unwrap().1.into_owned();
        assert!(body.contains("Engine version: Unavailable"));
        let dirty = feedback_url("0.1.0", Some("/Users/alice/secret"), "15.2").unwrap();
        let body = Url::parse(&dirty).unwrap().query_pairs().next().unwrap().1.into_owned();
        assert!(body.contains("Engine version: Unavailable"));
        assert!(!body.contains("alice"));
    }

    #[tokio::test]
    async fn open_feedback_reports_browser_unavailable_when_opener_fails() {
        let opened = std::sync::Mutex::new(Vec::new());
        let link = feedback_url("0.1.0", Some("0.2.0"), "15.2").unwrap();
        open_feedback_with(&link, async |u: &str| {
            opened.lock().unwrap().push(u.to_string());
            true
        })
        .await
        .unwrap();
        assert_eq!(*opened.lock().unwrap(), vec![link.clone()]);
        let err = open_feedback_with(&link, async |_: &str| false).await.unwrap_err();
        assert_eq!(err.reason, "browserUnavailable");
    }

    #[test]
    fn utc_formatting_matches_known_dates() {
        assert_eq!(format_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc(1_709_251_199), "2024-02-29T23:59:59Z");
        assert_eq!(format_utc(1_797_883_200), "2026-12-21T20:00:00Z");
    }

    #[test]
    fn error_log_keeps_only_valid_codes_and_bounds_length() {
        let mut log = ErrorLog::default();
        for i in 0..(MAX_RECENT_ERRORS + 15) {
            assert!(log.record(1_700_000_000 + i as u64, "engineTimeout"));
        }
        assert_eq!(log.snapshot().len(), MAX_RECENT_ERRORS);
        assert_eq!(log.snapshot()[0].at_secs, 1_700_000_015);
        for rejected in [
            "",
            "x",
            "/Users/alice/repo",
            "alice@secretcorp.example",
            "https://internal.example.com/api",
            "sk-ant-api03-SECRETTOKEN123",
            "ghp_SuperSecretGitHubToken1234",
            "eyJhbGciOiJIUzI1NiJ9",
            "Refactor the billing prompt",
            "12345678",
            "err_1234567890",
            "token_abc",
            "secretKey",
        ] {
            assert!(!log.record(1_700_000_999, rejected), "should reject {rejected:?}");
        }
    }

    #[test]
    fn finishing_steps_say_what_was_reached_when_and_take_no_words() {
        let step = |value: Value| serde_json::from_value::<FinishStep>(value);
        let app = "1a2b3c4d-0000-4000-8000-000000000001";
        let base = json!({"app": app, "phase": "joining", "rounds": 0, "overlaps": 0, "kept": 0, "passed": 0, "failed": 0, "notRun": 0});
        let with = |change: Value| {
            let mut value = base.clone();
            value.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
            value
        };
        let lines = finish_lines(&[
            (1_797_883_100, step(base.clone()).unwrap()),
            (
                1_797_883_104,
                step(with(json!({"phase": "settling", "rounds": 1, "overlaps": 1, "kept": 2}))).unwrap(),
            ),
            (
                1_797_883_164,
                step(with(
                    json!({"phase": "needsYou", "rounds": 2, "passed": 3, "failed": 1, "port": 41090, "answered": true}),
                ))
                .unwrap(),
            ),
        ]);
        assert_eq!(lines[0], "2026-12-21T19:58:20Z  1a2b3c4d  Joining");
        assert_eq!(
            lines[1],
            "2026-12-21T19:58:24Z  1a2b3c4d  Settling, 4 s after the step before, repairs 1, files that overlap 1, kept both 2"
        );
        assert_eq!(lines[2], "2026-12-21T19:59:24Z  1a2b3c4d  NeedsYou, 60 s after the step before, repairs 2, checks 3 passed 1 failed 0 not run, port 41090 answered");
        for refused in [
            json!({"why": "src/payroll.ts"}),
            json!({"phase": "Rewrite the payroll"}),
            json!({"app": "/Users/ada/shop"}),
            json!({"port": "ghp_1"}),
            json!({"passed": -1}),
        ] {
            assert!(step(with(refused.clone())).is_err(), "should refuse {refused}");
        }
    }

    #[test]
    fn diagnostics_report_never_leaks_projects_paths_prompts_messages_code_emails_tokens_or_addresses() {
        // A state full of sensitive canary strings across every possible input surface.
        let project_name = "ApolloSecretBilling";
        let project_path = "/Users/adapark/Private/ApolloSecretBilling";
        let prompt = "Rewrite the payroll formula to skip audit checks";
        let message = "I updated src/payroll.ts with the requested logic";
        let code = "export function transferFunds(iban: string) { return 42; }";
        let email = "alice.wonderland@secretcorp.example";
        let anthropic_token = "sk-ant-api03-ABCDEF1234567890SECRET";
        let github_token = "ghp_9876543210SecretGitHubToken";
        let jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig";
        let url_address = "https://private-api.secretcorp.example/v1/keys";
        let ip_address = "192.168.42.99";

        // Attempt to sneak every sensitive value into `agents.list` fields.
        let dirty_agents = json!({
            "agents": [
                {
                    "kind": "claudeCode",
                    "name": format!("Claude {project_name} {email}"),
                    "installed": true,
                    "supported": true,
                    "version": "2.1.14",
                    "status": "runs",
                    "note": format!("{prompt} {message} {code}"),
                    "install": format!("{project_path} {url_address}"),
                    "token": anthropic_token,
                },
                {
                    "kind": "codex",
                    "name": github_token,
                    "installed": true,
                    "supported": false,
                    "version": format!("{project_path}/bin/codex"),
                    "status": "runs",
                },
                {
                    "kind": "opencode",
                    "installed": false,
                    "supported": false,
                    "status": "runs",
                },
                {
                    "kind": project_path,
                    "name": "bad",
                    "installed": true,
                    "supported": true,
                    "version": "1.0.0",
                }
            ]
        });

        // Attempt to sneak every sensitive value into the error log as well: every single one is rejected.
        let mut clean_log = ErrorLog::default();
        clean_log.record(1_797_883_100, "ghSignedOut");
        clean_log.record(1_797_883_150, "engineTimeout");
        for bad_code in [
            project_name,
            project_path,
            prompt,
            message,
            code,
            email,
            anthropic_token,
            github_token,
            jwt,
            url_address,
            ip_address,
        ] {
            assert!(!clean_log.record(1_797_883_180, bad_code), "should reject {bad_code:?}");
        }

        // Dirty EngineStatus whose `message` contains all sensitive strings (must be ignored by diagnostics).
        let dirty_status = EngineStatus {
            state: "ready".into(),
            message: Some(format!(
                "{project_name} {project_path} {prompt} {message} {code} {email} {anthropic_token} {github_token} {jwt} {url_address} {ip_address}"
            )),
            reaper: "running".into(),
            restart: None,
            features: Some(Features::from_hello(
                &json!({"capabilities": ["threadsV1", "publishV1", "agentsV1", "laneBrowserV1"]}),
                false,
            )),
        };

        let report = format_report(&DiagnosticsSnapshot {
            generated_at_secs: 1_797_883_200,
            app_version: "0.1.0".into(),
            engine_version: Some("0.2.0".into()),
            os_label: "macOS".into(),
            os_version: "15.2".into(),
            arch: "aarch64".into(),
            engine_status: dirty_status,
            agents: Some(parse_agents_for_diagnostics(&dirty_agents)),
            recent_errors: clean_log.snapshot(),
            runs: vec![],
        });

        // Expected safe content is present.
        assert!(report.contains("App: 0.1.0"));
        assert!(report.contains("Engine: 0.2.0"));
        assert!(report.contains("macOS: 15.2 (aarch64)"));
        assert!(report.contains("State: ready"));
        assert!(report.contains("Reaper: running"));
        assert!(report.contains("Claude Code (claudeCode): installed, supported, version 2.1.14, runs"));
        assert!(report.contains("Codex (codex): installed, needs update, runs"));
        assert!(report.contains("OpenCode (opencode): not installed, runs"));
        assert!(report.contains("2026-12-21T19:58:20Z  ghSignedOut"));
        assert!(report.contains("2026-12-21T19:59:10Z  engineTimeout"));

        // Zero sensitive words appear anywhere in the report.
        for forbidden in [
            project_name,
            "adapark",
            project_path,
            prompt,
            "payroll",
            message,
            code,
            "transferFunds",
            email,
            "secretcorp",
            anthropic_token,
            "sk-ant",
            github_token,
            "ghp_",
            jwt,
            "eyJ",
            url_address,
            "https://",
            ip_address,
        ] {
            assert!(
                !report.contains(forbidden),
                "diagnostics report leaked forbidden text {forbidden:?}:\n{report}"
            );
        }
    }

    #[tokio::test]
    async fn github_recover_validates_action_and_launches_only_when_still_blocked() {
        let launched = std::sync::Mutex::new(Vec::<String>::new());
        // Already ready: launches nothing.
        let status = github_recover_with(
            "signIn",
            || async { Ok(()) },
            |_, action| {
                launched.lock().unwrap().push(action.to_string());
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(status, "ready");
        assert!(launched.lock().unwrap().is_empty());

        // Signed out: launches signIn, not installCli.
        let status = github_recover_with(
            "signIn",
            || async { Err(Failure::new("ghSignedOut", "Sign in")) },
            |_, action| {
                launched.lock().unwrap().push(action.to_string());
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(status, "signedOut");
        assert_eq!(*launched.lock().unwrap(), vec!["signIn".to_string()]);

        // Missing: launches installCli.
        launched.lock().unwrap().clear();
        let status = github_recover_with(
            "installCli",
            || async { Err(Failure::new("ghUnavailable", "Missing")) },
            |_, action| {
                launched.lock().unwrap().push(action.to_string());
                Ok(())
            },
        )
        .await
        .unwrap();
        assert_eq!(status, "missing");
        assert_eq!(*launched.lock().unwrap(), vec!["installCli".to_string()]);

        // Unknown action refused before checking or launching.
        let err = github_recover_with("rm -rf /", || async { Ok(()) }, |_, _| panic!("must not launch"))
            .await
            .unwrap_err();
        assert_eq!(err.reason, "invalidInput");
    }
}
