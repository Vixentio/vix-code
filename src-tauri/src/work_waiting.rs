//! Why a team request's queued agents, or its coordinator, haven't started: the server's own word for each
//! (`stateReason`, `waitingFor`). Read here and narrowed, because the answers also carry briefs, notes and leases the page
//! has no use for. `executionSnapshot` and `coordinatorRead` never pass through `backend_call`.

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;

/// A request has at most this many agents a page would name.
const MAX_AGENTS: usize = 32;

/// A server's word as data: lowercase letters, digits and underscores, never a sentence.
fn word(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|w| (1..=64).contains(&w.len()) && w.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'))
}

fn waiting(agents: &Value, coordinator: &Value) -> Value {
    let agents: Vec<Value> = agents["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|agent| agent["state"] == "queued")
        .filter_map(|agent| {
            let id = agent["id"].as_str().and_then(|id| Uuid::parse_str(id).ok())?;
            Some(json!({ "agent": id, "reason": word(&agent["stateReason"])? }))
        })
        .take(MAX_AGENTS)
        .collect();
    json!({ "agents": agents, "coordinator": word(&coordinator["coordinator"]["waitingFor"]) })
}

#[tauri::command]
pub async fn work_waiting(state: State<'_, AppState>, work: Uuid) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    let read = |action: &str| crate::backend::call_from_rust(&state.http, backend, account, json!({ "action": action, "work": work }));
    let (agents, coordinator) = tokio::join!(read("executionSnapshot"), read("coordinatorRead"));
    // A server without a coordinator still answers for the agents.
    Ok(waiting(&agents?, &coordinator.unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_queued_agents_reason_and_the_coordinators_word_reach_the_page() {
        let (queued, running) = (Uuid::new_v4(), Uuid::new_v4());
        let agents = json!({ "agents": [
            { "id": queued, "state": "queued", "stateReason": "cloud_files_unavailable", "brief": "secret plan", "leaseToken": 4 },
            { "id": running, "state": "running", "stateReason": "handing_over" },
            { "id": running, "state": "queued", "stateReason": null },
            { "id": "x", "state": "queued", "stateReason": "cloud_files_unavailable" },
            { "id": running, "state": "queued", "stateReason": "A sentence." },
        ]});
        assert_eq!(
            waiting(
                &agents,
                &json!({ "coordinator": { "waitingFor": "cloud_files_unavailable", "notes": ["n"] } })
            ),
            json!({ "agents": [{ "agent": queued, "reason": "cloud_files_unavailable" }], "coordinator": "cloud_files_unavailable" })
        );
        assert_eq!(
            waiting(&json!({}), &json!({ "coordinator": null })),
            json!({ "agents": [], "coordinator": null })
        );
    }
}
