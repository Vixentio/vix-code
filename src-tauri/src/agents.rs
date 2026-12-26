//! Agent choice (engine protocol 1.9, `agentsV1`): which agents this computer has, and the agent a new lane runs on.
//! The engine decides which agents exist and finds and checks each one; Rust passes the chosen id through only as data,
//! only when it is a well-formed id, and answers `protocolMismatch` when the engine is older than agent choice.

use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::State;

use crate::commands::AppState;
use crate::failure::Failure;

/// The engine runs `<agent> --version` for each agent, up to ten seconds each, in parallel.
const LIST_DEADLINE: Option<Duration> = Some(Duration::from_secs(30));

/// An agent id as the engine names them (`claudeCode`, `codex`, …): `^[a-z][a-zA-Z0-9]{1,31}$`. The engine refuses an
/// id it doesn't run; this only keeps anything that isn't a plain word from reaching it.
pub(crate) fn is_agent_id(word: &str) -> bool {
    let mut chars = word.chars();
    matches!(chars.next(), Some('a'..='z')) && (2..=32).contains(&word.len()) && chars.all(|c| c.is_ascii_alphanumeric())
}

/// Adds the chosen agent to `thread.start`'s params; none (or Claude Code) leaves the engine's default.
pub fn agent_param(params: &mut Value, agent: Option<&str>) -> Result<(), Failure> {
    match agent.map(str::trim) {
        None | Some("") | Some("claudeCode") => Ok(()),
        Some(word) if is_agent_id(word) => {
            params["agent"] = json!(word);
            Ok(())
        }
        Some(_) => Err(Failure::invalid("Unknown agent.")),
    }
}

/// `thread.fork`'s agent: always sent when chosen, Claude Code included, since a fork's default is its source's agent
/// (a Codex lane forked to Claude Code is a reassignment). None leaves the source's.
pub fn fork_agent_param(params: &mut Value, agent: Option<&str>) -> Result<(), Failure> {
    match agent.map(str::trim) {
        None | Some("") => Ok(()),
        Some(word) if is_agent_id(word) => {
            params["agent"] = json!(word);
            Ok(())
        }
        Some(_) => Err(Failure::invalid("Unknown agent.")),
    }
}

/// An engine without `agents.list` says so in words the app can show.
pub fn list_answer(answer: Result<Value, Failure>) -> Result<Value, Failure> {
    match answer {
        Err(failure) if failure.reason == "methodNotFound" => {
            Err(Failure::new("protocolMismatch", "Update the engine to choose an agent."))
        }
        Ok(value) if !value["agents"].is_array() => Err(Failure::new("engineError", "The engine's list of agents wasn't readable.")),
        other => other,
    }
}

/// A lane's effort, thinking and fast mode (`laneOptionsV1`): plain words and switches the engine checks against the
/// lane's agent. Rust only bounds their shape.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaneOptions {
    pub effort: Option<String>,
    pub thinking: Option<bool>,
    pub fast: Option<bool>,
}

impl LaneOptions {
    pub fn apply(&self, params: &mut Value) -> Result<(), Failure> {
        match self.effort.as_deref().map(str::trim) {
            None | Some("") => {}
            Some(word) if (1..=16).contains(&word.len()) && word.chars().all(|c| c.is_ascii_lowercase()) => params["effort"] = json!(word),
            Some(_) => return Err(Failure::invalid("Unknown effort.")),
        }
        if let Some(thinking) = self.thinking {
            params["thinking"] = json!(thinking);
        }
        if let Some(fast) = self.fast {
            params["fast"] = json!(fast);
        }
        Ok(())
    }
}

/// `thread.configure`'s params: the lane's whole set of choices (absent: the default).
pub fn configure_params(thread: uuid::Uuid, model: Option<&str>, options: &LaneOptions) -> Result<Value, Failure> {
    let mut params = json!({ "thread": thread });
    if let Some(model) = model.map(str::trim).filter(|model| !model.is_empty()) {
        params["model"] = json!(crate::commands::model_word(model)?);
    }
    options.apply(&mut params)?;
    Ok(params)
}

/// An engine before lane options or profiles says so in words the app can show.
fn feature_answer(answer: Result<Value, Failure>, words: &str) -> Result<Value, Failure> {
    match answer {
        Err(failure) if failure.reason == "methodNotFound" => Err(Failure::new("protocolMismatch", words)),
        other => other,
    }
}

#[tauri::command]
pub async fn thread_configure(
    state: State<'_, AppState>,
    thread: uuid::Uuid,
    model: Option<String>,
    options: Option<LaneOptions>,
) -> Result<Value, Failure> {
    let params = configure_params(thread, model.as_deref(), &options.unwrap_or_default())?;
    feature_answer(
        state.engine.request("thread.configure", params, QUICK).await,
        "Update the engine to change an agent's model.",
    )
}

/// A profile's name: one short line.
pub(crate) fn profile_name(name: &str) -> Result<String, Failure> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(Failure::invalid("Give the sign-in a short name."));
    }
    Ok(name.to_string())
}

/// A profile id: "default" or a UUID.
pub(crate) fn profile_id(id: &str) -> Result<String, Failure> {
    if id == "default" || uuid::Uuid::parse_str(id).is_ok() {
        Ok(id.to_ascii_lowercase())
    } else {
        Err(Failure::invalid("Unknown sign-in."))
    }
}

fn checked_agent(agent: &str) -> Result<&str, Failure> {
    if is_agent_id(agent) {
        Ok(agent)
    } else {
        Err(Failure::invalid("Unknown agent."))
    }
}

const PROFILES_WORDS: &str = "Update the engine to add sign-ins.";

#[tauri::command]
pub async fn agents_profiles(state: State<'_, AppState>) -> Result<Value, Failure> {
    feature_answer(state.engine.request("agents.profiles", json!({}), QUICK).await, PROFILES_WORDS)
}

#[tauri::command]
pub async fn agents_add_profile(
    state: State<'_, AppState>,
    agent: String,
    name: String,
    provider: Option<crate::claude_providers::Provider>,
) -> Result<Value, Failure> {
    let mut params = json!({ "agent": checked_agent(&agent)?, "name": profile_name(&name)? });
    let session = state.engine.session().await?;
    crate::claude_providers::add_provider(&mut params, provider.as_ref(), &session.features)?;
    feature_answer(session.request("agents.addProfile", params, QUICK).await, PROFILES_WORDS)
}

#[tauri::command]
pub async fn agents_remove_profile(
    state: State<'_, AppState>,
    gateways: State<'_, Arc<crate::gateways::Gateways>>,
    agent: String,
    id: String,
) -> Result<Value, Failure> {
    let id = profile_id(&id)?;
    let params = json!({ "agent": checked_agent(&agent)?, "id": id });
    crate::gateways::removed(&gateways, &id).await?;
    feature_answer(state.engine.request("agents.removeProfile", params, QUICK).await, PROFILES_WORDS)
}

#[tauri::command]
pub async fn agents_order_profiles(state: State<'_, AppState>, agent: String, order: Vec<String>) -> Result<Value, Failure> {
    if order.is_empty() || order.len() > 8 {
        return Err(Failure::invalid("Give every sign-in once."));
    }
    let order = order.iter().map(|id| profile_id(id)).collect::<Result<Vec<_>, _>>()?;
    let params = json!({ "agent": checked_agent(&agent)?, "order": order });
    feature_answer(state.engine.request("agents.orderProfiles", params, QUICK).await, PROFILES_WORDS)
}

/// "Add an agent" (`agentLevelsV1`): a name and the words of the command that starts it. The engine checks both, keeps them
/// in its own folder and only ever runs the command in its sandbox; nothing starts here.
fn add_params(name: &str, argv: &[String]) -> Result<Value, Failure> {
    let bounded = !argv.is_empty() && argv.len() <= 32 && argv.iter().all(|word| word.len() <= 1024 && !word.chars().any(char::is_control));
    if !bounded {
        return Err(Failure::invalid("Type the command that starts the agent, such as my-agent acp."));
    }
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 40 || name.chars().any(char::is_control) {
        return Err(Failure::invalid("Give the agent a short name."));
    }
    Ok(json!({ "name": name, "argv": argv }))
}

const ADD_WORDS: &str = "Update the engine to add an agent of your own.";

#[tauri::command]
pub async fn agents_add(state: State<'_, AppState>, name: String, argv: Vec<String>) -> Result<Value, Failure> {
    let params = add_params(&name, &argv)?;
    feature_answer(state.engine.request("agents.add", params, QUICK).await, ADD_WORDS)
}

#[tauri::command]
pub async fn agents_remove(state: State<'_, AppState>, agent: String) -> Result<Value, Failure> {
    let params = json!({ "agent": checked_agent(&agent)? });
    feature_answer(state.engine.request("agents.remove", params, QUICK).await, ADD_WORDS)
}

const QUICK: Option<Duration> = Some(Duration::from_secs(30));

#[tauri::command]
pub async fn agents_list(state: State<'_, AppState>) -> Result<Value, Failure> {
    list_answer(state.engine.request("agents.list", json!({}), LIST_DEADLINE).await)
}

/// An engine before `agentLimitsV1` says so in words the app can show; an answer without a list is unreadable.
pub fn limits_answer(answer: Result<Value, Failure>) -> Result<Value, Failure> {
    match feature_answer(answer, "Update the engine to show usage limits.") {
        Ok(value) if !value["agents"].is_array() => Err(Failure::new("engineError", "The engine's usage limits weren't readable.")),
        other => other,
    }
}

/// Each agent's own usage-limit windows (engine `agentLimitsV1`): only what the agents reported, passed through as data.
/// Reading Codex's starts its `app-server` once for a few seconds (the engine caches it), hence the longer deadline.
#[tauri::command]
pub async fn agents_limits(state: State<'_, AppState>) -> Result<Value, Failure> {
    limits_answer(state.engine.request("agents.limits", json!({}), QUICK).await)
}

/// An engine before `agentModelsV1` says so in words the app can show; an answer without a list is unreadable.
pub fn models_answer(answer: Result<Value, Failure>) -> Result<Value, Failure> {
    match feature_answer(answer, "Update the engine to list an agent's models.") {
        Ok(value) if !value["models"].is_array() => Err(Failure::new("engineError", "The agent's models weren't readable.")),
        other => other,
    }
}

/// The models one agent's own CLI offers (engine `agentModelsV1`): for the sign-in a new lane starts on, or `thread`'s own.
/// The engine asks the CLI without a prompt or a model call and keeps the answer for some minutes.
#[tauri::command]
pub async fn agents_models(state: State<'_, AppState>, agent: String, thread: Option<uuid::Uuid>) -> Result<Value, Failure> {
    let mut params = json!({ "agent": checked_agent(&agent)? });
    if let Some(thread) = thread {
        params["thread"] = json!(thread);
    }
    models_answer(state.engine.request("agents.models", params, QUICK).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_well_formed_agent_ids_reach_the_engine() {
        let mut params = json!({ "thread": "t" });
        agent_param(&mut params, None).unwrap();
        agent_param(&mut params, Some("claudeCode")).unwrap();
        assert!(params.get("agent").is_none());
        agent_param(&mut params, Some("codex")).unwrap();
        assert_eq!(params["agent"], "codex");
        agent_param(&mut params, Some(" gemini ")).unwrap();
        assert_eq!(params["agent"], "gemini");
        // An agent the app doesn't know yet goes through as data; the engine decides whether it exists.
        agent_param(&mut params, Some("cursor")).unwrap();
        assert_eq!(params["agent"], "cursor");
        agent_param(&mut params, Some("deepSeek2")).unwrap();
        assert_eq!(params["agent"], "deepSeek2");
        let longest = format!("a{}", "b".repeat(31));
        agent_param(&mut params, Some(&longest)).unwrap();
        let too_long = format!("a{}", "b".repeat(32));
        for bad in [
            "claude-code",
            "codex; rm -rf /",
            "GEMINI",
            "x",
            "9agent",
            "agent_x",
            "agënt",
            "a b",
            too_long.as_str(),
        ] {
            assert_eq!(agent_param(&mut params, Some(bad)).unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn a_models_answer_needs_its_list_and_an_older_engine_says_so() {
        let answer = json!({ "agent": "claudeCode", "profile": "default", "state": "signedOut", "models": [] });
        assert_eq!(models_answer(Ok(answer.clone())).unwrap(), answer);
        assert_eq!(models_answer(Ok(json!({ "state": "reported" }))).unwrap_err().reason, "engineError");
        let older = models_answer(Err(Failure::new("methodNotFound", "x"))).unwrap_err();
        assert_eq!(
            (older.reason.as_str(), older.message.as_str()),
            ("protocolMismatch", "Update the engine to list an agent's models.")
        );
    }

    #[test]
    fn an_added_agent_reaches_the_engine_as_a_short_name_and_bounded_words() {
        let words = |words: &[&str]| words.iter().map(|word| word.to_string()).collect::<Vec<_>>();
        assert_eq!(
            add_params(" Mine ", &words(&["my-agent", "acp"])).unwrap(),
            json!({ "name": "Mine", "argv": ["my-agent", "acp"] })
        );
        for (name, argv) in [
            ("", words(&["x"])),
            ("Mi\nne", words(&["x"])),
            (&*"n".repeat(41), words(&["x"])),
            ("Mine", vec![]),
            ("Mine", words(&["x", "a\u{0}b"])),
            ("Mine", words(&[&"y".repeat(1025)])),
            ("Mine", vec!["x".to_string(); 33]),
        ] {
            assert_eq!(add_params(name, &argv).unwrap_err().reason, "invalidInput");
        }
    }

    #[test]
    fn a_forks_agent_is_always_named_when_chosen() {
        let mut params = json!({ "thread": "t" });
        fork_agent_param(&mut params, None).unwrap();
        fork_agent_param(&mut params, Some(" ")).unwrap();
        assert!(params.get("agent").is_none());
        // Claude Code is sent too: a fork's default is the source's agent, not Claude Code.
        fork_agent_param(&mut params, Some("claudeCode")).unwrap();
        assert_eq!(params["agent"], "claudeCode");
        fork_agent_param(&mut params, Some("codex")).unwrap();
        assert_eq!(params["agent"], "codex");
        for bad in ["claude-code", "codex; rm -rf /", "GEMINI", "x", "a b"] {
            assert_eq!(fork_agent_param(&mut params, Some(bad)).unwrap_err().reason, "invalidInput");
        }
        assert_eq!(params["agent"], "codex");
    }

    #[test]
    fn lane_options_and_models_reach_the_engine_only_as_plain_words() {
        let thread = uuid::Uuid::nil();
        let plain = configure_params(thread, None, &LaneOptions::default()).unwrap();
        assert_eq!(plain, json!({ "thread": thread }));
        let options = LaneOptions {
            effort: Some(" xhigh ".into()),
            thinking: Some(true),
            fast: Some(false),
        };
        let chosen = configure_params(thread, Some("claude-opus-5-5"), &options).unwrap();
        assert_eq!(
            chosen,
            json!({ "thread": thread, "model": "claude-opus-5-5", "effort": "xhigh", "thinking": true, "fast": false })
        );
        assert_eq!(
            configure_params(thread, Some("openai/gpt-6"), &LaneOptions::default()).unwrap()["model"],
            "openai/gpt-6"
        );
        for bad in ["a/b/c", "gpt 6", "x;rm", &"m".repeat(101)] {
            assert_eq!(
                configure_params(thread, Some(bad), &LaneOptions::default()).unwrap_err().reason,
                "invalidInput",
                "{bad}"
            );
        }
        for bad in ["HIGH", "very-high", "x1", "abcdefghijklmnopq"] {
            let options = LaneOptions {
                effort: Some(bad.into()),
                ..Default::default()
            };
            assert_eq!(
                configure_params(thread, None, &options).unwrap_err().reason,
                "invalidInput",
                "{bad}"
            );
        }
    }

    #[test]
    fn profile_names_and_ids_are_checked_before_the_engine() {
        assert_eq!(profile_name("  Work  ").unwrap(), "Work");
        for bad in ["", "   ", "a\nb", &"n".repeat(41)] {
            assert_eq!(profile_name(bad).unwrap_err().reason, "invalidInput");
        }
        assert_eq!(profile_id("default").unwrap(), "default");
        assert_eq!(
            profile_id("8A4F7E2C-1D3B-4C5A-9E8F-0A1B2C3D4E5F").unwrap(),
            "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f"
        );
        for bad in ["Default", "../x", "work", ""] {
            assert_eq!(profile_id(bad).unwrap_err().reason, "invalidInput");
        }
        assert!(checked_agent("codex").is_ok() && checked_agent("co dex").is_err());
        let old = feature_answer(Err(Failure::new("methodNotFound", "Unknown method.")), PROFILES_WORDS).unwrap_err();
        assert_eq!((old.reason.as_str(), old.message.as_str()), ("protocolMismatch", PROFILES_WORDS));
    }

    #[test]
    fn an_older_engine_asks_for_an_update() {
        let old = list_answer(Err(Failure::new("methodNotFound", "Unknown method.")));
        assert_eq!(old.unwrap_err().reason, "protocolMismatch");
        let stopped = list_answer(Err(Failure::new("engineNotReady", "x")));
        assert_eq!(stopped.unwrap_err().reason, "engineNotReady");
        assert_eq!(list_answer(Ok(json!({}))).unwrap_err().reason, "engineError");
        let listed = json!({ "agents": [{ "kind": "claudeCode", "installed": true }] });
        assert_eq!(list_answer(Ok(listed.clone())).unwrap(), listed);
    }

    #[test]
    fn limits_from_an_older_engine_say_to_update_it() {
        let older = limits_answer(Err(Failure::new("methodNotFound", "agents.limits"))).unwrap_err();
        assert_eq!(older, Failure::new("protocolMismatch", "Update the engine to show usage limits."));
        let odd = limits_answer(Ok(json!({ "agents": "none" }))).unwrap_err();
        assert_eq!(odd.reason, "engineError");
        let answer = json!({ "agents": [{ "agent": "claudeCode", "state": "notReported", "windows": [] }] });
        assert_eq!(limits_answer(Ok(answer.clone())).unwrap(), answer);
        let other = limits_answer(Err(Failure::new("engineUnavailable", "x"))).unwrap_err();
        assert_eq!(other.reason, "engineUnavailable");
    }
}
