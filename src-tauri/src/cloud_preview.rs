//! A cloud run's live preview in the built-in browser (`browser.rs`; the Vixentio repository's
//! docs/platform/cloud-environments.md § 5). The server decides who may open one and answers a ticket for the run's gate:
//! used once, within a minute, for a session of at most 15 minutes that ends with the run. Rust asks for it and posts it as
//! a form body from the tab itself, never in an address. The ticket and the preview's address stay here: the window gets
//! only a state word and the id of a lane made for this preview, which no agent and no other lane has. Waking a sleeping
//! run spends the team's Vix and isn't asked for from here.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::{AppHandle, State};
use url::{Host, Url};
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::{backend, browser};

const ENTER: &str = "/__vixentio/enter";
/// The gate's own longest session (`gateSessionMs`).
const SESSION: Duration = Duration::from_secs(15 * 60);

/// What the server answered. No `Debug`: it holds the ticket.
enum Preview {
    Open {
        enter: Url,
        ticket: String,
    },
    /// Why there's nothing to open, in one word the window has words for.
    Not(&'static str),
}

/// A run's gate as the server names it: https and a name, and nothing else in it.
pub(crate) fn plain_origin(value: Option<&Value>) -> Option<Url> {
    let origin = Url::parse(value?.as_str()?).ok()?;
    let plain = origin.scheme() == "https"
        && matches!(origin.host(), Some(Host::Domain(name)) if name.contains('.') && !name.ends_with(".localhost"))
        && origin.username().is_empty()
        && origin.password().is_none()
        && origin.path() == "/"
        && origin.query().is_none()
        && origin.fragment().is_none();
    plain.then_some(origin)
}

/// The server's answer for `run`, checked as the web app does: a plain https origin with a name (no path, query, user or
/// port tricks) and a ticket in the gate's form. The address to enter is made here, never read from the answer.
fn read(answer: &Value, run: Uuid) -> Option<Preview> {
    let preview = answer.get("preview")?;
    if backend::uuid_text(preview.get("run"))? != run.hyphenated().to_string() {
        return None;
    }
    let reason = preview.get("reason").and_then(Value::as_str);
    Some(match preview.get("state")?.as_str()? {
        "awake" => {
            let origin = plain_origin(preview.get("origin"))?;
            let ticket = preview.get("ticket")?.as_str()?;
            let rest = ticket.strip_prefix("vxg1.")?;
            let formed = (40..=400).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
            if !formed {
                return None;
            }
            Preview::Open {
                enter: origin.join(ENTER).ok()?,
                ticket: ticket.to_string(),
            }
        }
        "asleep" => Preview::Not("asleep"),
        "sleeping" => Preview::Not("sleeping"),
        "waking" => Preview::Not("waking"),
        "ended" => Preview::Not("ended"),
        "unavailable" => Preview::Not(match reason {
            Some("starting") => "starting",
            Some("server") => "server",
            _ => "host",
        }),
        _ => return None,
    })
}

/// Opens the team's live preview of a cloud run. Answers `{state: "open", lane, endsAt}` (the lane to show or close it by),
/// or `{state}` with why not. Never an address or a ticket.
#[tauri::command]
pub(crate) async fn cloud_preview_open(app: AppHandle, state: State<'_, AppState>, run: Uuid) -> Result<Value, Failure> {
    browser::available()?;
    let (backend, account) = state.account()?;
    let answer = backend::call_from_rust(&state.http, backend, account, json!({ "action": "cloudPreviewOpen", "run": run })).await?;
    let (enter, ticket) = match read(&answer, run) {
        Some(Preview::Open { enter, ticket }) => (enter, ticket),
        Some(Preview::Not(word)) => return Ok(json!({ "state": word })),
        None => return Err(Failure::new("server", "Vixentio's answer about the preview wasn't readable.")),
    };
    let lane = browser::open_preview(&app, run, enter, format!("ticket={ticket}"))?;
    let ends = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default() + SESSION;
    Ok(json!({ "state": "open", "lane": lane, "endsAt": ends.as_millis() as u64 }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN: &str = "70000000-0000-4000-a000-00000000000a";

    fn answer(change: Value) -> Value {
        let mut preview = json!({ "run": RUN, "state": "awake", "origin": "https://sb-1.preview.example", "enter": "https://elsewhere.example/x",
            "ticket": format!("vxg1.{}", "a".repeat(80)) });
        for (key, value) in change.as_object().unwrap() {
            preview[key] = value.clone();
        }
        json!({ "preview": preview })
    }

    #[test]
    fn a_ticket_is_taken_only_for_this_run_and_a_plain_https_origin() {
        let run: Uuid = RUN.parse().unwrap();
        let Some(Preview::Open { enter, ticket }) = read(&answer(json!({})), run) else {
            panic!("not opened")
        };
        // The address is made here; the answer's own `enter` is never used, and the ticket is in no address.
        assert_eq!(enter.as_str(), "https://sb-1.preview.example/__vixentio/enter");
        assert!(ticket.starts_with("vxg1.") && !enter.as_str().contains(&ticket));
        for bad in [
            json!({ "run": "70000000-0000-4000-a000-00000000000b" }),
            json!({ "origin": "http://sb-1.preview.example" }),
            json!({ "origin": "https://sb-1.preview.example/path" }),
            json!({ "origin": "https://sb-1.preview.example/?a=1" }),
            json!({ "origin": "https://user@sb-1.preview.example" }),
            json!({ "origin": "https://127.0.0.1" }),
            json!({ "origin": "https://localhost" }),
            json!({ "origin": "https://ipc.localhost" }),
            json!({ "origin": null }),
            json!({ "ticket": "vxg1.short" }),
            json!({ "ticket": format!("vxg1.{}&x=1", "a".repeat(80)) }),
            json!({ "ticket": format!("vxg2.{}", "a".repeat(80)) }),
            json!({ "ticket": format!("vxg1.{}", "a".repeat(401)) }),
            json!({ "state": "somethingElse" }),
        ] {
            assert!(read(&answer(bad.clone()), run).is_none(), "{bad}");
        }
    }

    #[test]
    fn anything_but_a_ticket_is_one_known_word() {
        let run: Uuid = RUN.parse().unwrap();
        for (state, reason, word) in [
            ("asleep", Value::Null, "asleep"),
            ("sleeping", Value::Null, "sleeping"),
            ("waking", Value::Null, "waking"),
            ("ended", Value::Null, "ended"),
            ("unavailable", json!("starting"), "starting"),
            ("unavailable", json!("server"), "server"),
            ("unavailable", json!("<b>"), "host"),
        ] {
            let Some(Preview::Not(said)) = read(&answer(json!({ "state": state, "reason": reason })), run) else {
                panic!("{state}")
            };
            assert_eq!(said, word);
        }
    }
}
