//! Whether team memory is on for the signed-in person: the server's staged rollout (`public.active_features`,
//! `20261021223158_feature_rollout.sql`, a security-invoker view over the stages and the person's own cohort rows),
//! read through PostgREST with their own session. The `sharing` function refuses a person's fact or rule with
//! `feature_off` while `memory_brain` isn't on for them (`private.memory_feature_on`); the Memory page reads this first
//! so it says so up front instead of offering a form that is refused at Save. Only that one feature is asked for, and
//! the window gets a yes, a no, or "can't say".

use reqwest::Method;
use serde_json::{json, Value};
use tauri::State;

use crate::assigned::{older_server, refused, rest};
use crate::auth::Account;
use crate::commands::AppState;
use crate::config::Backend;
use crate::failure::Failure;

const FEATURE: &str = "memory_brain";

/// The person's row for the memory feature, if they have it now.
fn memory_path() -> String {
    format!("rest/v1/active_features?select=feature&feature=eq.{FEATURE}")
}

/// On when the answer lists the feature; any other answer is off.
fn listed(rows: &Value) -> bool {
    rows.as_array()
        .is_some_and(|rows| rows.iter().any(|row| row.get("feature").and_then(Value::as_str) == Some(FEATURE)))
}

/// `{on: true}` or `{on: false}`; `{on: null}` when this server has no rollout view (it can't say).
pub(crate) async fn memory(http: &reqwest::Client, backend: &Backend, account: &Account) -> Result<Value, Failure> {
    let (status, bytes) = rest(http, backend, account, Method::GET, &memory_path(), None).await?;
    if older_server(status) {
        return Ok(json!({ "on": null }));
    }
    if !status.is_success() {
        return Err(refused(status));
    }
    let rows: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::new("server", "Vixentio's answer couldn't be read."))?;
    Ok(json!({ "on": listed(&rows) }))
}

/// Whether team memory is on for the signed-in person: `{on: true | false | null}`.
#[tauri::command]
pub async fn memory_feature_read(state: State<'_, AppState>) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    memory(&state.http, backend, account).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthClient, MemoryVault};
    use crate::testing::{http_server, Reply};

    #[test]
    fn the_query_is_rusts_own_and_only_the_feature_counts() {
        assert_eq!(memory_path(), "rest/v1/active_features?select=feature&feature=eq.memory_brain");
        assert!(listed(&json!([{ "feature": "memory_brain" }])));
        assert!(!listed(&json!([])));
        assert!(!listed(&json!([{ "feature": "team_workspace" }])));
        assert!(!listed(&json!({ "feature": "memory_brain" })));
        assert!(!listed(&json!([{ "feature": 1 }])));
    }

    async fn signed_in(url: &str) -> (Backend, Account) {
        let backend = Backend::validated(url, "sb_publishable_test").unwrap();
        let account = Account::new(
            AuthClient::new(reqwest::Client::new(), backend.clone()),
            Box::new(MemoryVault::default()),
        );
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        (backend, account)
    }

    #[tokio::test]
    async fn on_off_and_an_older_server_with_the_persons_own_session() {
        let server = http_server(vec![
            Reply::json(
                200,
                json!({ "access_token": "access-one", "refresh_token": "refresh-one", "expires_in": 3600, "user": { "id": "u1" } }),
            ),
            Reply::json(200, json!([{ "feature": "memory_brain" }])),
            Reply::json(200, json!([])),
            Reply::json(404, json!({ "message": "relation does not exist" })),
            Reply::json(503, json!({})),
            Reply::json(403, json!({ "message": "permission denied" })),
        ])
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        assert_eq!(memory(&http, &backend, &account).await.unwrap(), json!({ "on": true }));
        assert_eq!(memory(&http, &backend, &account).await.unwrap(), json!({ "on": false }));
        assert_eq!(memory(&http, &backend, &account).await.unwrap(), json!({ "on": null }));
        assert_eq!(memory(&http, &backend, &account).await.unwrap_err().reason, "server");
        assert_eq!(memory(&http, &backend, &account).await.unwrap_err().reason, "refused");

        let requests = server.requests().await;
        let get = &requests[1];
        assert_eq!(get.method, "GET");
        assert_eq!(get.path, format!("/{}", memory_path()));
        assert_eq!(get.header("authorization").as_deref(), Some("Bearer access-one"));
        assert_eq!(get.header("apikey").as_deref(), Some("sb_publishable_test"));

        let offline = Backend::validated("http://127.0.0.1:9", "sb_publishable_test").unwrap();
        assert_eq!(memory(&http, &offline, &account).await.unwrap_err().reason, "offline");
    }
}
