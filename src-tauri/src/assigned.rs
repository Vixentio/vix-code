//! "Assigned to you": the person's unread `work_assigned` notifications (`20270600000400_work_assigned_notification.sql`),
//! read and marked seen through PostgREST with their own session (RLS: a person reads and updates only their own rows,
//! and only `read_at`). The window gets ids, the name of who assigned it, a short detail and when; it never builds a
//! query. An older server without the kind, or one that's offline, shows nothing.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::auth::Account;
use crate::backend::{bounded_line, read_bounded_bytes, uuid_text};
use crate::commands::AppState;
use crate::config::Backend;
use crate::failure::Failure;

/// The most notifications one read answers, and one `assigned_seen` marks.
const MAX_NOTIFICATIONS: usize = 20;
const MAX_ANSWER: usize = 256 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);
const KIND: &str = "work_assigned";

/// The newest unread assignments, newest first.
fn read_path() -> String {
    format!(
        "rest/v1/notifications?select=id,kind,actor_name,share_id,work_id,detail,created_at&kind=eq.{KIND}&read_at=is.null\
         &order=created_at.desc&limit={MAX_NOTIFICATIONS}"
    )
}

/// These assignments (and nothing of another kind), marked read.
fn seen_path(ids: &[Uuid]) -> String {
    let list: Vec<String> = ids.iter().map(|id| id.hyphenated().to_string()).collect();
    format!("rest/v1/notifications?id=in.({})&kind=eq.{KIND}", list.join(","))
}

/// 1 to 20 ids, without repeats.
fn seen_ids(ids: Vec<Uuid>) -> Result<Vec<Uuid>, Failure> {
    let mut kept: Vec<Uuid> = Vec::with_capacity(ids.len());
    for id in ids {
        if !kept.contains(&id) {
            kept.push(id);
        }
    }
    if kept.is_empty() || kept.len() > MAX_NOTIFICATIONS {
        return Err(Failure::invalid("Mark 1 to 20 notifications at a time."));
    }
    Ok(kept)
}

/// What the window may see of the rows: only `work_assigned` rows with real ids, each with who assigned it (one line, at
/// most 100 characters), the detail (one line, at most 200) and when. Anything else is dropped; at most 20 pass.
fn narrowed(rows: &Value) -> Value {
    let rows = rows.as_array().map(Vec::as_slice).unwrap_or_default();
    let or_null = |value: Option<String>| value.map(Value::from).unwrap_or(Value::Null);
    let kept: Vec<Value> = rows
        .iter()
        .filter(|row| row.get("kind").and_then(Value::as_str) == Some(KIND))
        .filter_map(|row| {
            Some(json!({
                "id": uuid_text(row.get("id"))?,
                "share": uuid_text(row.get("share_id"))?,
                "work": uuid_text(row.get("work_id"))?,
                "actorName": or_null(bounded_line(row.get("actor_name"), 100)),
                "detail": or_null(bounded_line(row.get("detail"), 200)),
                "createdAt": or_null(bounded_line(row.get("created_at"), 40)),
            }))
        })
        .take(MAX_NOTIFICATIONS)
        .collect();
    json!({ "notifications": kept })
}

/// An RFC 3339 time in UTC, to the second (`2026-12-20T09:30:00Z`): PostgREST stores what it's sent and evaluates no
/// `now()`.
fn rfc3339(time: SystemTime) -> String {
    let seconds = time.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rest) = ((seconds / 86_400) as i64, seconds % 86_400);
    // Howard Hinnant's days-to-civil, for the proleptic Gregorian calendar.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let day_of_era = z - era * 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3_600,
        rest % 3_600 / 60,
        rest % 60
    )
}

/// One PostgREST request with the person's token, refreshed once when the server no longer takes it. The answer's
/// status and body (bounded); no answer at all is `offline`.
pub(crate) async fn rest(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Result<(StatusCode, Vec<u8>), Failure> {
    let mut retried = false;
    loop {
        let token = account.access_token().await?;
        let mut request = http
            .request(method.clone(), backend.endpoint(path))
            .header("apikey", &backend.publishable_key)
            .header("Accept", "application/json")
            .bearer_auth(&token)
            .timeout(TIMEOUT);
        if let Some(body) = body {
            request = request.header("Prefer", "return=minimal").json(body);
        }
        let response = request
            .send()
            .await
            .map_err(|_| Failure::new("offline", "Vix Code can't reach Vixentio. Check the connection and try again."))?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED && !retried {
            retried = true;
            account.forget_access_token_if(&token).await;
            continue;
        }
        return Ok((status, read_bounded_bytes(response, MAX_ANSWER).await?));
    }
}

/// A status PostgREST answers when this server has no such column or kind yet: nothing to show, not a failure.
pub(crate) fn older_server(status: StatusCode) -> bool {
    matches!(status, StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST)
}

pub(crate) fn refused(status: StatusCode) -> Failure {
    match status {
        StatusCode::UNAUTHORIZED => Failure::new("sessionEnded", "You were signed out. Sign in again."),
        StatusCode::TOO_MANY_REQUESTS => Failure::new("rateLimited", "Too many requests. Wait a moment, then try again."),
        status if status.is_server_error() => Failure::new("server", "Vixentio couldn't answer right now. Try again in a moment."),
        _ => Failure::new("refused", "Vixentio refused the request."),
    }
}

pub(crate) async fn read(http: &reqwest::Client, backend: &Backend, account: &Account) -> Result<Value, Failure> {
    let (status, bytes) = rest(http, backend, account, Method::GET, &read_path(), None).await?;
    if older_server(status) {
        return Ok(json!({ "notifications": [] }));
    }
    if !status.is_success() {
        return Err(refused(status));
    }
    let rows: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::new("server", "Vixentio's answer couldn't be read."))?;
    Ok(narrowed(&rows))
}

pub(crate) async fn seen(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    ids: Vec<Uuid>,
    now: SystemTime,
) -> Result<(), Failure> {
    let ids = seen_ids(ids)?;
    let body = json!({ "read_at": rfc3339(now) });
    let (status, _) = rest(http, backend, account, Method::PATCH, &seen_path(&ids), Some(&body)).await?;
    if status.is_success() || older_server(status) {
        Ok(())
    } else {
        Err(refused(status))
    }
}

/// The person's unread assignments: `{notifications: [{id, share, work, actorName, detail, createdAt}]}`.
#[tauri::command]
pub async fn assigned_read(state: State<'_, AppState>) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    read(&state.http, backend, account).await
}

/// Marks these assignments read (1 to 20 ids).
#[tauri::command]
pub async fn assigned_seen(state: State<'_, AppState>, ids: Vec<Uuid>) -> Result<(), Failure> {
    let (backend, account) = state.account()?;
    seen(&state.http, backend, account, ids, SystemTime::now()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthClient, MemoryVault};
    use crate::testing::{http_server, Reply};

    const ID: &str = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c";
    const SHARE: &str = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
    const WORK: &str = "0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f";

    fn row() -> Value {
        json!({ "id": ID, "kind": KIND, "actor_name": "Jun Okafor", "share_id": SHARE, "work_id": WORK,
            "detail": "Fix the sign-in page", "created_at": "2026-12-20T09:30:00.123456+00:00", "user_id": ID, "role": "editor" })
    }

    #[test]
    fn the_queries_are_rusts_own() {
        assert_eq!(
            read_path(),
            "rest/v1/notifications?select=id,kind,actor_name,share_id,work_id,detail,created_at&kind=eq.work_assigned\
             &read_at=is.null&order=created_at.desc&limit=20"
        );
        let other = Uuid::parse_str(SHARE).unwrap();
        let id = Uuid::parse_str(&ID.to_uppercase()).unwrap();
        assert_eq!(
            seen_path(&[id, other]),
            format!("rest/v1/notifications?id=in.({ID},{SHARE})&kind=eq.work_assigned")
        );
        assert_eq!(seen_ids(vec![id, id, other]).unwrap(), vec![id, other]);
        assert!(seen_ids(vec![]).is_err());
        let many: Vec<Uuid> = (0..21).map(|_| Uuid::new_v4()).collect();
        assert!(seen_ids(many.clone()).is_err());
        assert_eq!(seen_ids(many[..20].to_vec()).unwrap().len(), 20);
    }

    #[test]
    fn times_are_rfc_3339_in_utc() {
        let at = |seconds: u64| rfc3339(UNIX_EPOCH + Duration::from_secs(seconds));
        assert_eq!(at(0), "1970-01-01T00:00:00Z");
        assert_eq!(at(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(at(1_700_000_000), "2023-11-14T22:13:20Z");
        assert_eq!(at(1_798_761_599), "2026-12-31T23:59:59Z");
        assert_eq!(
            rfc3339(UNIX_EPOCH + Duration::from_millis(1_700_000_000_999)),
            "2023-11-14T22:13:20Z"
        );
    }

    #[test]
    fn only_assignments_with_real_ids_reach_the_window_bounded() {
        let mut long = row();
        long["actor_name"] = json!(format!("{}\n{}", "A".repeat(60), "B".repeat(60)));
        long["detail"] = json!("d".repeat(300));
        let mut other_kind = row();
        other_kind["kind"] = json!("comment");
        let mut no_work = row();
        no_work["work_id"] = Value::Null;
        let mut bad_id = row();
        bad_id["id"] = json!("x");
        let mut bare = row();
        for key in ["actor_name", "detail", "created_at"] {
            bare[key] = Value::Null;
        }
        let answer = narrowed(&json!([row(), long, other_kind, no_work, bad_id, bare]));
        let list = answer["notifications"].as_array().unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(
            list[0],
            json!({ "id": ID, "share": SHARE, "work": WORK, "actorName": "Jun Okafor", "detail": "Fix the sign-in page",
                "createdAt": "2026-12-20T09:30:00.123456+00:00" })
        );
        assert_eq!(list[1]["actorName"].as_str().unwrap().chars().count(), 100);
        assert!(!list[1]["actorName"].as_str().unwrap().contains('\n'));
        assert_eq!(list[1]["detail"].as_str().unwrap().chars().count(), 200);
        assert_eq!(list[2]["actorName"], Value::Null);
        assert_eq!(list[2]["createdAt"], Value::Null);
        let many: Vec<Value> = (0..30).map(|_| row()).collect();
        assert_eq!(narrowed(&json!(many))["notifications"].as_array().unwrap().len(), 20);
        assert_eq!(narrowed(&json!({ "message": "x" })), json!({ "notifications": [] }));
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

    fn session(tag: &str) -> Reply {
        Reply::json(
            200,
            json!({ "access_token": format!("access-{tag}"), "refresh_token": format!("refresh-{tag}"), "expires_in": 3600,
                "user": { "id": "u1" } }),
        )
    }

    #[tokio::test]
    async fn assignments_are_read_and_marked_with_the_persons_own_session() {
        let server = http_server(vec![
            session("one"),
            Reply::json(401, json!({ "message": "JWT expired" })),
            session("two"),
            Reply::json(200, json!([row()])),
            Reply {
                status: 204,
                ..Default::default()
            },
            Reply::json(404, json!({ "message": "relation does not exist" })),
            Reply::json(400, json!({ "message": "column notifications.work_id does not exist" })),
            Reply::json(503, json!({})),
        ])
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        let answer = read(&http, &backend, &account).await.unwrap();
        assert_eq!(answer["notifications"][0]["work"], WORK);
        let now = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let id = Uuid::parse_str(ID).unwrap();
        seen(&http, &backend, &account, vec![id], now).await.unwrap();
        // An older server: nothing to show, nothing to mark.
        assert_eq!(read(&http, &backend, &account).await.unwrap(), json!({ "notifications": [] }));
        seen(&http, &backend, &account, vec![id], now).await.unwrap();
        assert_eq!(read(&http, &backend, &account).await.unwrap_err().reason, "server");

        let requests = server.requests().await;
        let get = &requests[3];
        assert_eq!(get.method, "GET");
        assert_eq!(get.path, format!("/{}", read_path()));
        assert_eq!(get.header("authorization").as_deref(), Some("Bearer access-two"));
        assert_eq!(get.header("apikey").as_deref(), Some("sb_publishable_test"));
        assert_eq!(requests[1].header("authorization").as_deref(), Some("Bearer access-one"));
        let patch = &requests[4];
        assert_eq!(patch.method, "PATCH");
        assert_eq!(patch.path, format!("/rest/v1/notifications?id=in.({ID})&kind=eq.work_assigned"));
        assert_eq!(patch.json(), json!({ "read_at": "2023-11-14T22:13:20Z" }));
        assert_eq!(patch.header("prefer").as_deref(), Some("return=minimal"));
        assert_eq!(patch.header("authorization").as_deref(), Some("Bearer access-two"));
    }

    #[tokio::test]
    async fn offline_and_refusals_are_failures_the_window_shows_as_nothing() {
        let server = http_server(vec![session("one"), Reply::json(403, json!({ "message": "permission denied" }))]).await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        assert_eq!(read(&http, &backend, &account).await.unwrap_err().reason, "refused");
        let backend = Backend::validated("http://127.0.0.1:9", "sb_publishable_test").unwrap();
        assert_eq!(read(&http, &backend, &account).await.unwrap_err().reason, "offline");
        assert_eq!(
            seen(&http, &backend, &account, vec![], SystemTime::now()).await.unwrap_err().reason,
            "invalidInput"
        );
    }
}
