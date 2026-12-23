//! Accounts connected through Vixentio (`TOOLKITS`: 34 apps, from Gmail to QuickBooks; the server says which it offers):
//! the server's `connectors` function does every Composio call with Vixentio's own Composio account, and derives the person's
//! Composio user from their Vixentio account. Vix Code holds no Composio key and never calls Composio.
//!
//! - The window lists the person's accounts, starts a connection for one app, and disconnects one.
//!   It names only an app word or an account id; Rust builds the body, adds the person's token (backend.rs) and narrows
//!   the answer again to fixed words and closed shapes. Rust checks the start link against this build's functions
//!   address or, for older servers, Composio's hosts. The link goes straight to the system opener.
//! - A bot run reads an account before it starts: the engine asks `host.connectorRead` with the account, its app and
//!   this computer's day window; Rust makes the app's fixed reads (`READS`, the server's allowlist checks them again)
//!   and hands the items back, bounded field by field. The engine quotes them in the run's brief as outside text. The
//!   agent never gets a connector tool, a token or a Composio address.
//! - Failures are fixed words and sentences; never the server's or Composio's text.

use std::future::Future;
use std::time::Duration;

use reqwest::StatusCode;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, MutexGuard};
use tokio::time::{timeout, timeout_at, Instant};

use crate::auth::Account;
use crate::backend::{self, Refusal};
use crate::commands::AppState;
use crate::config::{Backend, Environment};
use crate::failure::Failure;

/// The apps an account can be connected for, as Composio names their toolkits, and how people call them.
pub(crate) const TOOLKITS: &[(&str, &str)] = &[
    ("gmail", "Gmail"),
    ("googlecalendar", "Google Calendar"),
    ("outlook", "Outlook"),
    ("slack", "Slack"),
    ("notion", "Notion"),
    ("linear", "Linear"),
    ("sentry", "Sentry"),
    ("github", "GitHub"),
    ("googledrive", "Google Drive"),
    ("googledocs", "Google Docs"),
    ("googlesheets", "Google Sheets"),
    ("googletasks", "Google Tasks"),
    ("supabase", "Supabase"),
    ("stripe", "Stripe"),
    ("todoist", "Todoist"),
    ("asana", "Asana"),
    ("trello", "Trello"),
    ("clickup", "ClickUp"),
    ("monday", "monday.com"),
    ("hubspot", "HubSpot"),
    ("salesforce", "Salesforce"),
    ("intercom", "Intercom"),
    ("zendesk", "Zendesk"),
    ("google_analytics", "Google Analytics"),
    ("google_search_console", "Google Search Console"),
    ("microsoft_teams", "Microsoft Teams"),
    ("one_drive", "OneDrive"),
    ("confluence", "Confluence"),
    ("airtable", "Airtable"),
    ("calendly", "Calendly"),
    ("gitlab", "GitLab"),
    ("pagerduty", "PagerDuty"),
    ("quickbooks", "QuickBooks"),
    ("figma", "Figma"),
];

/// The most accounts the window is handed: every app, with the sign-ins that were left unfinished.
pub(crate) const MOST_ACCOUNTS: usize = 100;
const LABEL_CHARS: usize = 80;
const TITLE_CHARS: usize = 300;
const PLACE_CHARS: usize = 200;
const TIME_CHARS: usize = 40;
const TEXT_CHARS: usize = 2_000;
const ADDRESS_CHARS: usize = 500;
const FLAGS: &[&str] = &["unread", "allDay", "draft"];
/// A day window may span three days and start within two days of now (the server checks both again).
const MOST_SPAN: i64 = 3 * 86_400;
const MOST_DRIFT: i64 = 2 * 86_400;

const QUICK: Duration = Duration::from_secs(30);
/// A read may be several calls to Composio: the server gives it up to 45 seconds. The engine waits longer than two of
/// these (`BotAccountReads.timeout`), as Outlook has two reads.
const READ: Duration = Duration::from_secs(60);

/// The name people call an app by; None for a word that isn't one of them.
pub(crate) fn toolkit_name(toolkit: &str) -> Option<&'static str> {
    TOOLKITS.iter().find(|(word, _)| *word == toolkit).map(|(_, name)| *name)
}

/// A Composio connected account id as the server hands it: 1 to 64 letters, digits, `_` or `-`.
pub(crate) fn valid_account(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The files a bot may name for the one app that reads only named files (the engine's `Bounds.botFiles`).
pub(crate) const MOST_FILES: usize = 3;

/// Whether `toolkit` reads only the files the person named, by their keys.
pub(crate) fn takes_files(toolkit: &str) -> bool {
    READS
        .iter()
        .any(|(word, _, arguments, _)| *word == toolkit && *arguments == Arguments::Files)
}

/// A Figma file's key: 15 to 40 letters and digits (the server checks the same).
pub(crate) fn valid_file(key: &str) -> bool {
    (15..=40).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// What a bot reads from an app, before each run: the server's slug and the arguments Rust sends. The server holds the
/// same allowlist and builds Composio's own arguments itself. `Window` reads get the engine's day window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Arguments {
    /// The last two days.
    Days,
    /// The engine's day window: today and tomorrow, in this computer's zone.
    Window,
    /// The last two days of the files the person named.
    Files,
    None,
}

/// Each slug with the most items a read keeps (the server's own bound, checked again here).
const READS: &[(&str, &str, Arguments, usize)] = &[
    ("gmail", "GMAIL_FETCH_EMAILS", Arguments::Days, 50),
    ("googlecalendar", "GOOGLECALENDAR_EVENTS_LIST", Arguments::Window, 20),
    ("outlook", "OUTLOOK_LIST_MESSAGES", Arguments::Days, 50),
    ("outlook", "OUTLOOK_GET_CALENDAR_VIEW", Arguments::Window, 20),
    ("slack", "SLACK_SEARCH_MESSAGES", Arguments::Days, 100),
    ("notion", "NOTION_SEARCH_NOTION_PAGE", Arguments::None, 50),
    ("linear", "LINEAR_LIST_LINEAR_ISSUES", Arguments::None, 50),
    ("sentry", "SENTRY_LIST_AN_ORGANIZATIONS_ISSUES", Arguments::None, 50),
    ("github", "GITHUB_SEARCH_ISSUES_AND_PULL_REQUESTS", Arguments::Days, 50),
    ("googledrive", "GOOGLEDRIVE_FIND_FILE", Arguments::Days, 50),
    ("googledocs", "GOOGLEDOCS_GET_DOCUMENT_PLAINTEXT", Arguments::None, 5),
    ("googlesheets", "GOOGLESHEETS_BATCH_GET", Arguments::None, 3),
    ("googletasks", "GOOGLETASKS_LIST_ALL_TASKS", Arguments::None, 50),
    ("supabase", "SUPABASE_GET_SECURITY_ADVISORS", Arguments::None, 50),
    ("stripe", "STRIPE_LIST_DISPUTES", Arguments::Days, 50),
    ("todoist", "TODOIST_FILTER_TASKS", Arguments::None, 50),
    ("asana", "ASANA_SEARCH_TASKS_IN_WORKSPACE", Arguments::None, 50),
    ("trello", "TRELLO_GET_MEMBERS_CARDS_BY_ID_MEMBER", Arguments::None, 50),
    ("clickup", "CLICKUP_GET_FILTERED_TEAM_TASKS", Arguments::None, 50),
    ("monday", "MONDAY_LIST_BOARD_ITEMS", Arguments::None, 50),
    ("hubspot", "HUBSPOT_SEARCH_DEALS", Arguments::Days, 50),
    ("salesforce", "SALESFORCE_RUN_SOQL_QUERY", Arguments::Days, 50),
    ("intercom", "INTERCOM_SEARCH_CONVERSATIONS", Arguments::Days, 50),
    ("zendesk", "ZENDESK_GET_RECENT_TICKETS", Arguments::None, 50),
    ("google_analytics", "GOOGLE_ANALYTICS_RUN_REPORT", Arguments::None, 3),
    (
        "google_search_console",
        "GOOGLE_SEARCH_CONSOLE_SEARCH_ANALYTICS_QUERY",
        Arguments::None,
        3,
    ),
    ("microsoft_teams", "MICROSOFT_TEAMS_SEARCH_MESSAGES", Arguments::Days, 50),
    ("one_drive", "ONE_DRIVE_GET_RECENT_ITEMS", Arguments::None, 50),
    ("confluence", "CONFLUENCE_GET_PAGES", Arguments::Days, 50),
    ("airtable", "AIRTABLE_LIST_RECORDS", Arguments::None, 30),
    ("calendly", "CALENDLY_LIST_SCHEDULED_EVENTS", Arguments::Window, 20),
    ("gitlab", "GITLAB_LIST_TODOS", Arguments::None, 50),
    ("pagerduty", "PAGERDUTY_FETCH_INCIDENT_LIST", Arguments::None, 50),
    ("quickbooks", "QUICKBOOKS_QUERY_INVOICES", Arguments::None, 50),
    ("figma", "FIGMA_GET_COMMENTS_IN_A_FILE", Arguments::Files, 50),
];

/// The `read` bodies for one account of `toolkit`, in order.
fn read_bodies(account: &str, toolkit: &str, from: &str, to: &str, files: &[&str]) -> Vec<(&'static str, usize, Value)> {
    READS
        .iter()
        .filter(|(word, ..)| *word == toolkit)
        .map(|(_, slug, arguments, most)| {
            let arguments = match arguments {
                Arguments::Days => json!({ "days": 2 }),
                Arguments::Window => json!({ "from": from, "to": to }),
                Arguments::Files => json!({ "days": 2, "files": files }),
                Arguments::None => json!({}),
            };
            (
                *slug,
                *most,
                json!({ "action": "read", "account": account, "slug": slug, "arguments": arguments }),
            )
        })
        .collect()
}

// ---- Times --------------------------------------------------------------------------------------------------------

/// Days since 1970-01-01 of a civil date (Howard Hinnant's `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let month_index = (month + 9) % 12;
    let day_of_year = (153 * month_index + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Unix seconds of an RFC 3339 time with its zone (`Z` or `±HH:MM`), fractions allowed; None for anything else.
fn instant(text: &str) -> Option<i64> {
    if !(20..=TIME_CHARS).contains(&text.len()) || !text.is_ascii() {
        return None;
    }
    let bytes = text.as_bytes();
    let number = |from: usize, to: usize| -> Option<i64> {
        let part = &text[from..to];
        part.bytes().all(|b| b.is_ascii_digit()).then(|| part.parse().ok()).flatten()
    };
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let mut zone = &text[19..];
    if let Some(fraction) = zone.strip_prefix('.') {
        let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if !(1..=9).contains(&digits) {
            return None;
        }
        zone = &fraction[digits..];
    }
    let offset = match zone {
        "Z" => 0,
        _ if zone.len() == 6 && zone.as_bytes()[3] == b':' => {
            let sign = match zone.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let digits = |part: &str| part.bytes().all(|b| b.is_ascii_digit()).then(|| part.parse::<i64>().ok()).flatten();
            let (hours, minutes) = (digits(&zone[1..3])?, digits(&zone[4..6])?);
            if hours > 23 || minutes > 59 {
                return None;
            }
            sign * (hours * 3_600 + minutes * 60)
        }
        _ => return None,
    };
    Some(days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second - offset)
}

/// The engine's day window, checked: two RFC 3339 times with their zone, `to` after `from`, at most three days apart,
/// `from` within two days of `now`.
fn window(from: &str, to: &str, now: i64) -> Option<(String, String)> {
    let (start, end) = (instant(from)?, instant(to)?);
    (end > start && end - start <= MOST_SPAN && (start - now).abs() <= MOST_DRIFT).then(|| (from.to_string(), to.to_string()))
}

fn now_seconds() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

// ---- Narrowing the server's answers -------------------------------------------------------------------------------

/// The first `most` characters.
fn clip(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

/// One line: control characters out, whitespace collapsed, trimmed, at most `most` characters; None when empty.
fn one_line(value: &Value, most: usize) -> Option<String> {
    let text = value.as_str()?;
    let words: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect();
    let line = clip(&words.join(" "), most);
    (!line.is_empty()).then_some(line)
}

/// Text: line breaks and tabs kept, every other control character out, trimmed, at most `most` characters.
fn text_block(value: &Value, most: usize) -> Option<String> {
    let text: String = value
        .as_str()?
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect();
    let text = clip(text.trim(), most);
    (!text.is_empty()).then_some(text)
}

/// A time as the server writes it (ISO 8601): digits, `-`, `:`, `T`, `Z`, `+` and `.`, at most 40 characters.
fn time_text(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    (!text.is_empty() && text.len() <= TIME_CHARS && text.bytes().all(|b| b.is_ascii_digit() || b"-:TZ+.".contains(&b)))
        .then(|| text.to_string())
}

/// An https address with nothing odd in it: no space, quote or angle bracket, at most 500 characters.
fn address(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    (text.starts_with("https://")
        && text.len() <= ADDRESS_CHARS
        && text
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'<' | b'>' | b'\\' | b'`')))
    .then(|| text.to_string())
}

/// One item of a read in its closed shape, or None (no title, not an object).
fn narrowed_item(value: &Value) -> Option<Value> {
    let fields = value.as_object()?;
    let mut item = Map::new();
    item.insert("title".into(), Value::from(one_line(fields.get("title")?, TITLE_CHARS)?));
    for (key, most) in [("from", PLACE_CHARS), ("where", PLACE_CHARS)] {
        if let Some(line) = fields.get(key).and_then(|v| one_line(v, most)) {
            item.insert(key.into(), Value::from(line));
        }
    }
    for key in ["at", "end"] {
        if let Some(time) = fields.get(key).and_then(time_text) {
            item.insert(key.into(), Value::from(time));
        }
    }
    if let Some(text) = fields.get("text").and_then(|v| text_block(v, TEXT_CHARS)) {
        item.insert("text".into(), Value::from(text));
    }
    if let Some(url) = fields.get("url").and_then(address) {
        item.insert("url".into(), Value::from(url));
    }
    let mut flags: Vec<&str> = vec![];
    for flag in fields
        .get("flags")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Some(known) = FLAGS.iter().find(|word| **word == flag) {
            if !flags.contains(known) {
                flags.push(known);
            }
        }
    }
    if !flags.is_empty() {
        item.insert("flags".into(), json!(flags));
    }
    Some(Value::Object(item))
}

/// A read's answer: at most `most` items in their closed shape; `truncated` when the server said so or some were dropped
/// here. None when it isn't a read's answer.
fn narrowed_read(slug: &str, most: usize, answer: &Value) -> Option<Value> {
    let entries = answer.get("items")?.as_array()?;
    let items: Vec<Value> = entries.iter().filter_map(narrowed_item).collect();
    let truncated = answer.get("truncated").and_then(Value::as_bool) == Some(true) || items.len() > most;
    let items: Vec<Value> = items.into_iter().take(most).collect();
    Some(json!({ "slug": slug, "items": items, "truncated": truncated }))
}

/// `list`'s answer: each account's id, app, label (or null) and state word; at most `MOST_ACCOUNTS`, each once. A newer server
/// also says which apps it offers (`toolkits`); the ones this build knows pass, and an older server's answer has none.
pub(crate) fn narrowed_accounts(answer: &Value) -> Option<Value> {
    let entries = answer.get("accounts")?.as_array()?;
    let mut accounts: Vec<Value> = vec![];
    for entry in entries {
        let (Some(id), Some(toolkit), Some(state)) = (
            entry["id"].as_str().filter(|id| valid_account(id)),
            entry["toolkit"].as_str().filter(|t| toolkit_name(t).is_some()),
            entry["state"].as_str().filter(|s| matches!(*s, "active" | "needsAttention")),
        ) else {
            continue;
        };
        if accounts.iter().any(|kept| kept["id"] == id) || accounts.len() == MOST_ACCOUNTS {
            continue;
        }
        let label = one_line(&entry["label"], LABEL_CHARS);
        accounts.push(json!({ "id": id, "toolkit": toolkit, "label": label, "state": state }));
    }
    let mut listed = json!({ "accounts": accounts });
    if let Some(words) = answer.get("toolkits").and_then(Value::as_array) {
        let offered: Vec<&str> = TOOLKITS
            .iter()
            .map(|(word, _)| *word)
            .filter(|word| words.iter().any(|w| w == word))
            .collect();
        listed["toolkits"] = json!(offered);
    }
    if let Some(limits) = narrowed_limits(answer) {
        listed["limits"] = limits;
    }
    Some(listed)
}

/// What the person's plan allows, from `list`: connected apps and bots, each a number or null (no limit). None when the server
/// didn't say (an older one, or a plan it couldn't read) or said something else: the window keeps what it knew.
fn narrowed_limits(answer: &Value) -> Option<Value> {
    let limits = answer.get("limits")?.as_object()?;
    let one = |key: &str| match limits.get(key)? {
        Value::Null => Some(Value::Null),
        value => value.as_u64().filter(|n| *n <= 1_000).map(Value::from),
    };
    Some(json!({ "apps": one("apps")?, "bots": one("bots")? }))
}

/// Match the raw link before URL parsing can normalize a different path or strip whitespace from a ticket.
pub(crate) fn checked_link(backend: &Backend, link: &str) -> Option<String> {
    let start = backend.function("connectors/start?t=");
    if let Some(ticket) = link.strip_prefix(start.as_str()) {
        let local_http = start.scheme() == "http"
            && backend.environment == Environment::Development
            && matches!(start.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        return ((start.scheme() == "https" || local_http)
            && start.username().is_empty()
            && start.password().is_none()
            && start.fragment().is_none()
            && ticket.len() == 64
            && ticket.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .then(|| link.to_owned());
    }

    // Older servers return a Composio page directly.
    let parsed = url::Url::parse(link).ok()?;
    let host = parsed.host_str()?;
    (parsed.scheme() == "https"
        && (host == "connect.composio.dev" || host.ends_with(".composio.dev"))
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.port().is_none())
    .then(|| parsed.to_string())
}

// ---- Failures -----------------------------------------------------------------------------------------------------

/// The fixed word for the server's refusal (its error word, never its message) or for a failure before it answered.
fn refusal_word(refusal: &Refusal) -> &'static str {
    let (status, answer) = refusal;
    let word = answer.get("error").and_then(Value::as_str).unwrap_or("");
    match (*status, word) {
        (StatusCode::UNAUTHORIZED, _) | (_, "not_signed_in") => "notSignedIn",
        (StatusCode::UPGRADE_REQUIRED, _) => "updateRequired",
        (_, "daily_cap") => "dailyCap",
        (StatusCode::TOO_MANY_REQUESTS, _) | (_, "rate_limited") => "rateLimited",
        (_, "account_not_found") | (StatusCode::NOT_FOUND, _) => "accountNotFound",
        (_, "account_needs_attention") => "accountNeedsAttention",
        (_, "connectors_unavailable") => "connectorsUnavailable",
        (_, "toolkit_unavailable") => "toolkitUnavailable",
        (_, "plan_limit") => "planLimit",
        (_, "composio_refused") => "composioRefused",
        _ => "server",
    }
}

fn failure_word(failure: &Failure) -> &'static str {
    match failure.reason.as_str() {
        "signedOut" | "sessionEnded" => "notSignedIn",
        "offline" => "offline",
        "notConfigured" => "connectorsUnavailable",
        _ => "server",
    }
}

/// What a bot's run hears when an account couldn't be read (the engine says its own fixed sentence for each word).
fn read_failure(word: &str, name: &str) -> Failure {
    let message = match word {
        "notSignedIn" => format!("Sign in to Vixentio to read {name}."),
        "connectorsUnavailable" => "Connected accounts aren't available right now.".into(),
        "accountNotFound" => format!("This {name} account isn't connected any more."),
        "accountNeedsAttention" => format!("Reconnect {name} in Vix Code."),
        "rateLimited" => "Vixentio's reading limit for this hour was reached.".into(),
        "dailyCap" => "Today's reading limit was reached.".into(),
        "composioRefused" => "Composio refused the read.".into(),
        _ => format!("Vixentio couldn't read {name} right now."),
    };
    let word = match word {
        "notSignedIn"
        | "connectorsUnavailable"
        | "accountNotFound"
        | "accountNeedsAttention"
        | "rateLimited"
        | "dailyCap"
        | "composioRefused"
        | "offline" => word,
        _ => "server",
    };
    Failure::new(word, &message)
}

/// What the window shows when a list, connect or disconnect didn't happen.
fn window_failure(word: &str, name: Option<&str>) -> Failure {
    let message = match word {
        "notSignedIn" => "Sign in to Vixentio to connect your accounts.".to_string(),
        "updateRequired" => "Vixentio needs a newer Vix Code. Update it to continue.".into(),
        "connectorsUnavailable" => "Connected accounts aren't available right now.".into(),
        "planLimit" => "Your plan’s connected apps are all in use.".into(),
        "toolkitUnavailable" => format!("Vixentio can't connect {} yet.", name.unwrap_or("this app")),
        "accountNotFound" => "That account isn't connected any more.".into(),
        "accountNeedsAttention" => "That account needs to be connected again.".into(),
        "rateLimited" => "Too many requests. Wait a moment, then try again.".into(),
        "dailyCap" => "Today's reading limit was reached.".into(),
        "composioRefused" => "Composio refused the request.".into(),
        "offline" => "Vix Code can't reach Vixentio. Check the connection and try again.".into(),
        _ => "Vixentio couldn't answer right now. Try again in a moment.".into(),
    };
    Failure::new(word, &message)
}

// ---- Calls --------------------------------------------------------------------------------------------------------

/// One call for the window: the answer, or its fixed failure. A read gets the time a read takes, every other call less.
async fn window_call(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    body: Value,
    name: Option<&str>,
) -> Result<Value, Failure> {
    if !account.summary().await.signed_in {
        return Err(window_failure("notSignedIn", name));
    }
    let wait = call_wait(&body);
    match backend::call_connectors(http, backend, account, body, wait).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(refusal)) => {
            let mut failure = window_failure(refusal_word(&refusal), name);
            // The plan's number, when the server gives one.
            if let ("planLimit", Some(limit)) = (failure.reason.as_str(), refusal.1["limit"].as_u64().filter(|n| *n <= 1_000)) {
                failure.message = format!("Your plan connects up to {limit} apps.");
            }
            Err(failure)
        }
        Err(failure) if failure.reason == "notAllowed" || failure.reason == "invalidInput" => Err(failure),
        Err(failure) => Err(window_failure(failure_word(&failure), name)),
    }
}

fn call_wait(body: &Value) -> Duration {
    if body["action"] == "read" {
        READ
    } else {
        QUICK
    }
}

fn unreadable() -> Failure {
    Failure::new("server", "Vixentio's answer wasn't readable.")
}

pub(crate) async fn list(http: &reqwest::Client, backend: &Backend, account: &Account) -> Result<Value, Failure> {
    let answer = window_call(http, backend, account, json!({ "action": "list" }), None).await?;
    narrowed_accounts(&answer).ok_or_else(unreadable)
}

/// Returns the checked browser link for `toolkit` without passing it to the window.
pub(crate) async fn connect_link(http: &reqwest::Client, backend: &Backend, account: &Account, toolkit: &str) -> Result<String, Failure> {
    let name = toolkit_name(toolkit).ok_or_else(|| Failure::invalid("That app isn't one Vix Code connects."))?;
    let answer = window_call(
        http,
        backend,
        account,
        json!({ "action": "connect", "toolkit": toolkit }),
        Some(name),
    )
    .await?;
    answer["url"]
        .as_str()
        .and_then(|link| checked_link(backend, link))
        .ok_or_else(|| Failure::new("server", "Vixentio's connect link wasn't one Vix Code opens."))
}

pub(crate) async fn disconnect(http: &reqwest::Client, backend: &Backend, account: &Account, id: &str) -> Result<Value, Failure> {
    if !valid_account(id) {
        return Err(Failure::invalid("That account isn't one Vix Code knows."));
    }
    window_call(http, backend, account, json!({ "action": "disconnect", "account": id }), None).await?;
    Ok(json!({ "ok": true }))
}

/// A connected Linear account's issues for New request's "From an issue" (gap 1.5): the same fixed read bots make
/// (`LINEAR_LIST_LINEAR_ISSUES`, nothing written), in the same closed item shape.
pub(crate) async fn linear_issues(http: &reqwest::Client, backend: &Backend, account: &Account, id: &str) -> Result<Value, Failure> {
    if !valid_account(id) {
        return Err(Failure::invalid("That account isn't one Vix Code knows."));
    }
    let (slug, most, body) = read_bodies(id, "linear", "", "", &[]).into_iter().next().ok_or_else(unreadable)?;
    let answer = window_call(http, backend, account, body, toolkit_name("linear")).await?;
    narrowed_read(slug, most, &answer).ok_or_else(unreadable)
}

/// The engine's reverse `host.connectorRead`: the app's fixed reads of one account for a bot's run, with the person's
/// own session. Signed out, nothing is sent. A read that answered is kept even when another of the same app didn't (the
/// engine says which wasn't read); when none answered, the first one's fixed failure.
pub async fn handle_read(
    http: &reqwest::Client,
    backend: Option<&Backend>,
    account: Option<&Account>,
    params: Value,
) -> Result<Value, Failure> {
    let id = params["account"]
        .as_str()
        .filter(|id| valid_account(id))
        .ok_or_else(|| Failure::invalid("Invalid account."))?;
    let toolkit = params["toolkit"]
        .as_str()
        .filter(|t| toolkit_name(t).is_some())
        .ok_or_else(|| Failure::invalid("Invalid app."))?;
    let name = toolkit_name(toolkit).unwrap_or("the account");
    let (from, to) = match (params["from"].as_str(), params["to"].as_str()) {
        (Some(from), Some(to)) => window(from, to, now_seconds()).ok_or_else(|| Failure::invalid("Invalid day window."))?,
        _ => return Err(Failure::invalid("Invalid day window.")),
    };
    // Only Figma is asked about files, and never without one: the engine's own check, made again.
    let files: Vec<&str> = match (takes_files(toolkit), &params["files"]) {
        (false, Value::Null) => vec![],
        (true, Value::Array(keys)) if (1..=MOST_FILES).contains(&keys.len()) => keys
            .iter()
            .map(|key| key.as_str().filter(|key| valid_file(key)))
            .collect::<Option<_>>()
            .ok_or_else(|| Failure::invalid("Invalid file."))?,
        _ => return Err(Failure::invalid("Invalid files.")),
    };
    let (Some(backend), Some(account)) = (backend, account) else {
        return Err(read_failure("connectorsUnavailable", name));
    };
    if !account.summary().await.signed_in {
        return Err(read_failure("notSignedIn", name));
    }
    let mut reads: Vec<Value> = vec![];
    let mut first_failure: Option<&'static str> = None;
    for (slug, most, body) in read_bodies(id, toolkit, &from, &to, &files) {
        let word = match backend::call_connectors(http, backend, account, body, READ).await {
            Ok(Ok(answer)) => match narrowed_read(slug, most, &answer) {
                Some(read) => {
                    reads.push(read);
                    continue;
                }
                None => "server",
            },
            Ok(Err(refusal)) => refusal_word(&refusal),
            Err(failure) => failure_word(&failure),
        };
        first_failure.get_or_insert(word);
        // Signed out or a limit reached: the app's other reads won't answer either.
        if matches!(
            word,
            "notSignedIn" | "rateLimited" | "dailyCap" | "connectorsUnavailable" | "accountNotFound"
        ) {
            break;
        }
    }
    match (reads.is_empty(), first_failure) {
        (true, Some(word)) => Err(read_failure(word, name)),
        _ => Ok(json!({ "reads": reads })),
    }
}

// ---- Browser callback ---------------------------------------------------------------------------------------------

const CONNECT_CALLBACK_PORT: u16 = 28479;
const CALLBACK_WAIT: Duration = Duration::from_secs(600);
const REQUEST_WAIT: Duration = Duration::from_secs(10);
static WAITING: Mutex<()> = Mutex::const_new(());

/// Match the server's literal redirect before decoding once. Neither URL normalization nor lossy
/// percent decoding should turn a different request into a callback.
fn callback_session(head: &[u8], port: u16) -> Option<String> {
    let target = crate::loopback::get_target(head, port)?;
    let encoded = target.strip_prefix("/connectors/complete?session_uri=")?;
    let mut bytes = encoded.bytes();
    let mut session = String::new();
    while let Some(byte) = bytes.next() {
        let byte = match byte {
            b'%' => {
                let high = (bytes.next()? as char).to_digit(16)?;
                let low = (bytes.next()? as char).to_digit(16)?;
                (high * 16 + low) as u8
            }
            b'&' | b'#' | b'+' => return None,
            other => other,
        };
        if session.len() == 2048 || !byte.is_ascii_graphic() || b"\"'<>\\`".contains(&byte) {
            return None;
        }
        session.push(byte as char);
    }
    (!session.is_empty()).then_some(session)
}

/// The browser never learns whether the connection succeeded.
async fn answer_browser(mut stream: TcpStream, valid: bool) {
    let (status, body) = if valid {
        ("200 OK", "Finishing in Vix Code. You can close this tab.")
    } else {
        ("404 Not Found", "Not found.")
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = timeout(REQUEST_WAIT, stream.write_all(response.as_bytes())).await;
    let _ = stream.shutdown().await;
    if !valid {
        // Discard queued excess bytes after the 404 so closing the socket won't reset the reply on macOS.
        let _ = stream.try_read(&mut [0; 8192]);
    }
}

struct CallbackListener<'a> {
    socket: TcpListener,
    _slot: MutexGuard<'a, ()>,
    deadline: Instant,
}

impl<'a> CallbackListener<'a> {
    /// A second connect shares the existing wait without extending its deadline.
    fn bind(slot: &'a Mutex<()>, port: u16) -> std::io::Result<Option<Self>> {
        let Ok(guard) = slot.try_lock() else { return Ok(None) };
        let socket = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))?;
        socket.set_nonblocking(true)?;
        Ok(Some(Self {
            socket: TcpListener::from_std(socket)?,
            _slot: guard,
            deadline: Instant::now() + CALLBACK_WAIT,
        }))
    }

    async fn wait(self) -> Option<String> {
        let port = self.socket.local_addr().ok()?.port();
        // Idle browser preconnections must not block the redirect. Dropping the set cancels
        // all other readers before the winning request receives its answer.
        let mut readers = tokio::task::JoinSet::new();
        let (stream, session) = timeout_at(self.deadline, async {
            loop {
                tokio::select! {
                    result = readers.join_next(), if !readers.is_empty() => {
                        if let Some(Ok(Some(callback))) = result {
                            return Some(callback);
                        }
                    }
                    accepted = self.socket.accept(), if readers.len() < 16 => {
                        let (mut stream, _) = accepted.ok()?;
                        readers.spawn(async move {
                            let head = timeout(REQUEST_WAIT, crate::loopback::read_head(&mut stream)).await.ok().flatten();
                            if let Some(session) = head.and_then(|head| callback_session(&head, port)) {
                                return Some((stream, session));
                            }
                            answer_browser(stream, false).await;
                            None
                        });
                    }
                }
            }
        })
        .await
        .ok()??;
        drop(readers);
        drop(self);
        answer_browser(stream, true).await;
        Some(session)
    }
}

/// Only fixed words and a recognized toolkit can leave Rust, even if the server echoes its input.
fn completion_outcome(result: Result<Result<Value, Refusal>, Failure>) -> Value {
    let state = match result {
        Ok(Ok(answer)) => {
            if let Some(toolkit) = answer["toolkit"].as_str().filter(|t| toolkit_name(t).is_some()) {
                if answer["state"] == "connected" {
                    return json!({"state":"connected", "toolkit":toolkit});
                }
            }
            "connectors_unavailable"
        }
        Ok(Err((status, answer))) => match (status, answer["error"].as_str()) {
            (StatusCode::UNAUTHORIZED, _) | (_, Some("unauthorized" | "not_signed_in")) => "unauthorized",
            (StatusCode::TOO_MANY_REQUESTS, _) | (_, Some("rate_limited")) => "rate_limited",
            (_, Some("someone_elses_connection")) => "someone_elses_connection",
            (_, Some("expired")) => "expired",
            (_, Some("composio_refused")) => "composio_refused",
            (_, Some("plan_limit")) => "plan_limit",
            (_, Some("busy")) => "busy",
            _ => "connectors_unavailable",
        },
        Err(error) if failure_word(&error) == "notSignedIn" => "unauthorized",
        Err(_) => "connectors_unavailable",
    };
    json!({ "state": state })
}

async fn complete(http: &reqwest::Client, backend: &Backend, account: &Account, session: &str) -> Value {
    let body = json!({ "action":"complete", "session_uri":session });
    completion_outcome(backend::call_connectors(http, backend, account, body, QUICK).await)
}

/// Some browser launchers wait for the tab to close. Start serving immediately so the browser
/// can finish and the ten-minute deadline holds even when the launcher is still running.
async fn open_connection<F: Future<Output = ()> + Send + 'static>(
    listener: std::io::Result<Option<CallbackListener<'static>>>,
    open: impl Future<Output = bool>,
    finish: impl FnOnce(String) -> F + Send + 'static,
) -> Result<Option<&'static str>, Failure> {
    let warning = listener.is_err().then_some("port_busy");
    let task = listener.ok().flatten().map(|listener| {
        tokio::spawn(async move {
            if let Some(session) = listener.wait().await {
                finish(session).await;
            }
        })
    });
    if open.await {
        return Ok(warning);
    }
    // A failed launch must never cancel a listener shared from an earlier connect.
    if let Some(task) = task {
        task.abort();
        let _ = task.await;
    }
    Err(Failure::new("openFailed", "Vix Code couldn't open your browser."))
}

// ---- Commands -----------------------------------------------------------------------------------------------------

/// The person's connected accounts: id, app, label and state only.
#[tauri::command]
pub async fn connectors_list(state: State<'_, AppState>) -> Result<Value, Failure> {
    let (backend, account) = state.account()?;
    list(&state.http, backend, account).await
}

/// Opens the connect page for one app in the person's browser. The window names only the app.
#[tauri::command]
pub async fn connectors_connect(app: AppHandle, state: State<'_, AppState>, toolkit: String) -> Result<Option<&'static str>, Failure> {
    let (backend, account) = state.account()?;
    let link = connect_link(&state.http, backend, account, &toolkit).await?;
    open_page(app, &state, &link, Page::Account).await
}

/// Where Stripe keeps its API keys: the person makes the restricted one there that they paste on Composio's page.
const STRIPE_KEYS_PAGE: &str = "https://dashboard.stripe.com/apikeys";

/// Opens that page. Nothing comes from the window, and no key ever does.
#[tauri::command]
pub async fn connectors_open_stripe_keys() -> Result<(), Failure> {
    if crate::publish::system_open(STRIPE_KEYS_PAGE).await {
        Ok(())
    } else {
        Err(Failure::new("browserUnavailable", "Vix Code couldn't open your browser."))
    }
}

/// What a connect page is for: an account bots read, or the connection a person comments on Linear through
/// (`linear_reply.rs`), which the server keeps apart and finishes itself.
#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Page {
    Account,
    LinearComments,
}

/// The page opened last. The browser's answer doesn't say which page it's for, and there is one wait at a time.
static OPENED: std::sync::Mutex<Page> = std::sync::Mutex::new(Page::Account);

/// Opens a checked connect page and finishes it, as the signed-in person, when the browser comes back.
pub(crate) async fn open_page(app: AppHandle, state: &AppState, link: &str, page: Page) -> Result<Option<&'static str>, Failure> {
    let (backend, account) = state.account()?;
    let link = checked_link(backend, link).ok_or_else(|| Failure::new("server", "Vixentio's connect link wasn't one Vix Code opens."))?;
    let listener = CallbackListener::bind(&WAITING, CONNECT_CALLBACK_PORT);
    *OPENED.lock().unwrap() = page;
    let (http, backend, account) = (state.http.clone(), backend.clone(), account.clone());
    open_connection(listener, crate::publish::system_open(&link), move |session| async move {
        let opened = *OPENED.lock().unwrap();
        let (event, outcome) = match opened {
            Page::Account => ("connectors://complete", complete(&http, &backend, &account, &session).await),
            Page::LinearComments => (
                "linear-reply://complete",
                crate::linear_reply::complete(&http, &backend, &account, &session).await,
            ),
        };
        let _ = app.emit_to("main", event, outcome);
    })
    .await
}

/// One connected Linear account's open issues, read through Vixentio's connectors (read-only).
#[tauri::command]
pub async fn connectors_linear_issues(state: State<'_, AppState>, account: String) -> Result<Value, Failure> {
    let (backend, signed_in) = state.account()?;
    linear_issues(&state.http, backend, signed_in, &account).await
}

/// Removes one of the person's connected accounts (for every bot); the server checks it is theirs.
#[tauri::command]
pub async fn connectors_disconnect(state: State<'_, AppState>, account: String) -> Result<Value, Failure> {
    let (backend, signed_in) = state.account()?;
    disconnect(&state.http, backend, signed_in, &account).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::{AuthClient, MemoryVault};
    use crate::testing::{http_server_with, Recorded, Reply};

    fn callback_head(value: &str) -> String {
        format!("GET /connectors/complete?session_uri={value} HTTP/1.1\r\nHost: 127.0.0.1:28479")
    }

    #[test]
    fn callback_accepts_one_exact_target_and_one_bounded_decoded_session() {
        let parse = |head: &str| callback_session(head.as_bytes(), CONNECT_CALLBACK_PORT);
        let good = callback_head("a%3A%2F%2Fb%3Fx%3D1%26y%3D%2B%23%25");
        assert_eq!(parse(&good).as_deref(), Some("a://b?x=1&y=+#%"));
        assert_eq!(parse(&callback_head(&"a".repeat(2048))).unwrap().len(), 2048);
        for bad in [
            good.replace("GET", "POST"),
            good.replace("/connectors/", "/x/../connectors/"),
            good.replace("complete?", "complete/?"),
            good.replace("session_uri", "other"),
            good.replace("127.0.0.1", "localhost"),
            good.replace("28479", "1234"),
            format!("{good}\r\nContent-Length: 1"),
            format!("{good}\r\nHost: 127.0.0.1:28479"),
            format!("{good}\r\nTransfer-Encoding: chunked"),
        ] {
            assert!(parse(&bad).is_none());
        }
        for bad in [
            "",
            "x&extra=y",
            "x&session_uri=y",
            "x&",
            "x#fragment",
            "a+b",
            "%",
            "%2",
            "%xy",
            "%00",
            "%20",
            "%22",
            "%27",
            "%3c",
            "%3E",
            "%5C",
            "%60",
            "%7f",
            "%C3%A9",
            &"x".repeat(2049),
        ] {
            assert!(parse(&callback_head(bad)).is_none());
        }
    }

    #[tokio::test]
    async fn the_request_limit_includes_the_blank_line_and_rejects_pipelining() {
        use crate::loopback::{read_head, MAX_HEAD};
        let prefix = format!("{}\r\nX-Test: ", callback_head("x"));
        for (size, valid) in [(MAX_HEAD - 1, true), (MAX_HEAD, true), (MAX_HEAD + 1, false)] {
            let padding = "a".repeat(size - prefix.len() - 4);
            let request = format!("{prefix}{padding}\r\n\r\n");
            let head = read_head(&mut request.as_bytes()).await;
            assert_eq!(head.and_then(|h| callback_session(&h, CONNECT_CALLBACK_PORT)).is_some(), valid);
        }
        let request = format!("{}\r\n\r\n{}\r\n\r\n", callback_head("x"), callback_head("y"));
        assert!(read_head(&mut request.as_bytes()).await.is_none());
    }

    #[tokio::test]
    async fn callback_is_loopback_only_reused_and_consumed_once() {
        use tokio::io::AsyncReadExt;
        let slot = tokio::sync::Mutex::new(());
        let listener = CallbackListener::bind(&slot, 0).unwrap().unwrap();
        let addr = listener.socket.local_addr().unwrap();
        assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
        assert!(CallbackListener::bind(&slot, addr.port()).unwrap().is_none());
        assert!(CallbackListener::bind(&tokio::sync::Mutex::new(()), addr.port()).is_err());
        let serve = async {
            let session = listener.wait().await;
            assert!(session.as_deref() == Some("example"));
        };
        let send = |head: String| async move {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let request = format!("{}\r\n\r\n", head.replace(":28479", &format!(":{}", addr.port())));
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut reply = String::new();
            let _ = stream.read_to_string(&mut reply).await;
            reply
        };
        let browser = async {
            let _idle = TcpStream::connect(addr).await.unwrap();
            assert!(send(callback_head("bad&extra=1")).await.starts_with("HTTP/1.1 404"));
            let large = format!("{}\r\nX-Test: {}", callback_head("example"), "a".repeat(8192));
            assert!(send(large).await.starts_with("HTTP/1.1 404"));
            let reply = send(callback_head("example")).await;
            assert!(reply.starts_with("HTTP/1.1 200"));
            assert!(reply.contains("Content-Type: text/plain"));
            assert!(!reply.contains("example"));
            assert_eq!(
                reply.split_once("\r\n\r\n").unwrap().1,
                "Finishing in Vix Code. You can close this tab."
            );
        };
        tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(serve, browser);
        })
        .await
        .unwrap();
        // The wait is over and the socket dropped. Connecting to the old address isn't checked: in a parallel run another
        // test can bind the same ephemeral port at once, so the released slot (below) is the proof instead.
        let mut next = CallbackListener::bind(&slot, 0).unwrap().unwrap();
        next.deadline = tokio::time::Instant::now();
        assert!(next.wait().await.is_none());
        assert!(slot.try_lock().is_ok());
    }

    #[tokio::test]
    async fn a_slow_opener_does_not_delay_the_callback_or_extend_the_wait() {
        use tokio::io::AsyncReadExt;
        static SLOT: Mutex<()> = Mutex::const_new(());
        let listener = CallbackListener::bind(&SLOT, 0).unwrap().unwrap();
        let addr = listener.socket.local_addr().unwrap();
        let (done, received) = tokio::sync::oneshot::channel::<bool>();
        let open = async {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let head = callback_head("example").replace(":28479", &format!(":{}", addr.port()));
            stream.write_all(format!("{head}\r\n\r\n").as_bytes()).await.unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).await.unwrap();
            assert!(response.starts_with("HTTP/1.1 200"));
            assert!(received.await.unwrap());
            assert!(SLOT.try_lock().is_ok());
            true
        };
        let start = open_connection(Ok(Some(listener)), open, |session| async move {
            let _ = done.send(session == "example");
        });
        assert_eq!(timeout(Duration::from_secs(3), start).await.unwrap().unwrap(), None);
    }

    #[tokio::test]
    async fn a_busy_port_still_opens_the_browser() {
        let listener = Err(std::io::ErrorKind::AddrInUse.into());
        let mut opened = false;
        let open = async {
            opened = true;
            true
        };
        let result = open_connection(listener, open, |_| async { panic!() }).await;
        assert!(opened);
        assert_eq!(result.unwrap(), Some("port_busy"));
    }

    #[tokio::test]
    async fn a_failed_open_releases_its_own_port_but_not_a_shared_one() {
        static SLOT: Mutex<()> = Mutex::const_new(());
        let listener = CallbackListener::bind(&SLOT, 0).unwrap().unwrap();
        let shared = CallbackListener::bind(&SLOT, 0);
        let result = open_connection(shared, async { false }, |_| async { panic!() }).await;
        assert_eq!(result.unwrap_err().reason, "openFailed");
        assert!(SLOT.try_lock().is_err());
        let result = open_connection(Ok(Some(listener)), async { false }, |_| async { panic!() }).await;
        assert_eq!(result.unwrap_err().reason, "openFailed");
        assert!(SLOT.try_lock().is_ok());
    }

    #[tokio::test]
    async fn completion_posts_with_the_session_and_returns_closed_outcomes() {
        let server = stand_in(|body| {
            assert!(body == &json!({"action":"complete", "session_uri":"example"}));
            Reply::json(200, json!({"state":"connected","toolkit":"gmail","detail":"example"}))
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let reply = complete(&reqwest::Client::new(), &backend, &account, "example").await;
        assert_eq!(reply, json!({"state":"connected","toolkit":"gmail"}));
        let calls = server.requests().await;
        assert_eq!(calls[1].method, "POST");
        assert_eq!(calls[1].path, "/functions/v1/connectors");
        assert!(calls[1].header("authorization").is_some());
    }

    #[test]
    fn completion_never_echoes_a_session_or_server_text() {
        for (toolkit, _) in TOOLKITS {
            let answer = json!({ "state": "connected", "toolkit": toolkit, "session_uri": "example" });
            assert_eq!(
                completion_outcome(Ok(Ok(answer))),
                json!({ "state": "connected", "toolkit": toolkit })
            );
        }
        for (status, word, expected) in [
            (503, "connectors_unavailable", "connectors_unavailable"),
            (400, "someone_elses_connection", "someone_elses_connection"),
            (404, "expired", "expired"),
            (502, "composio_refused", "composio_refused"),
            (429, "rate_limited", "rate_limited"),
            (401, "not_signed_in", "unauthorized"),
            (401, "unauthorized", "unauthorized"),
            (500, "example", "connectors_unavailable"),
        ] {
            let refusal = (
                StatusCode::from_u16(status).unwrap(),
                json!({"error":word, "session_uri":"example","message":"example"}),
            );
            assert_eq!(completion_outcome(Ok(Err(refusal))), json!({"state":expected}));
        }
        for bad in [
            json!({"state":"connected","toolkit":"example"}),
            json!({"state":"example","toolkit":"gmail"}),
        ] {
            assert_eq!(completion_outcome(Ok(Ok(bad))), json!({"state":"connectors_unavailable"}));
        }
        for (reason, expected) in [
            ("signedOut", "unauthorized"),
            ("sessionEnded", "unauthorized"),
            ("offline", "connectors_unavailable"),
        ] {
            assert_eq!(completion_outcome(Err(Failure::new(reason, "example"))), json!({"state":expected}));
        }
    }

    #[test]
    fn apps_and_account_ids_are_checked() {
        assert_eq!(TOOLKITS.len(), 34);
        let words: std::collections::HashSet<_> = TOOLKITS.iter().map(|(word, _)| word).collect();
        let names: std::collections::HashSet<_> = TOOLKITS.iter().map(|(_, name)| name).collect();
        assert_eq!((words.len(), names.len()), (34, 34));
        // Every app has a read, and every read an app.
        assert!(TOOLKITS.iter().all(|(word, _)| READS.iter().any(|(toolkit, ..)| toolkit == word)));
        assert!(READS.iter().all(|(toolkit, ..)| toolkit_name(toolkit).is_some()));
        assert_eq!(toolkit_name("googlecalendar"), Some("Google Calendar"));
        for word in ["", "Gmail", "gmail ", "dropbox", "notion_mcp", "google_drive"] {
            assert_eq!(toolkit_name(word), None, "{word}");
        }
        assert!(valid_account("ca_AbC-12_x"));
        assert!(valid_account(&"a".repeat(64)));
        for id in ["", "ca abc", "ca/abc", "ca.abc", "çá", &"a".repeat(65)] {
            assert!(!valid_account(id), "{id}");
        }
    }

    #[test]
    fn each_app_reads_its_fixed_slugs_with_only_its_fixed_arguments() {
        let (from, to) = ("2026-12-19T00:00:00+01:00", "2026-12-21T00:00:00+01:00");
        let of = |toolkit| read_bodies("ca_1", toolkit, from, to, &[]);
        assert_eq!(
            of("gmail")[0].2,
            json!({ "action": "read", "account": "ca_1", "slug": "GMAIL_FETCH_EMAILS", "arguments": { "days": 2 } })
        );
        assert_eq!(of("googlecalendar")[0].2["arguments"], json!({ "from": from, "to": to }));
        let outlook: Vec<_> = of("outlook").iter().map(|(slug, most, _)| (*slug, *most)).collect();
        assert_eq!(outlook, [("OUTLOOK_LIST_MESSAGES", 50), ("OUTLOOK_GET_CALENDAR_VIEW", 20)]);
        assert_eq!(of("slack")[0].1, 100);
        assert_eq!(of("notion")[0].2["arguments"], json!({}));
        assert_eq!(of("linear")[0].0, "LINEAR_LIST_LINEAR_ISSUES");
        assert_eq!(of("sentry")[0].0, "SENTRY_LIST_AN_ORGANIZATIONS_ISSUES");
        assert_eq!(of("sentry")[0].2["arguments"], json!({}));
        assert_eq!(of("github")[0].2["arguments"], json!({ "days": 2 }));
        // The server gives a read 45 seconds: every read is waited for past that, Linear's for the window too.
        for (toolkit, _) in TOOLKITS {
            assert!(
                of(toolkit).iter().all(|(_, _, body)| call_wait(body) >= Duration::from_secs(50)),
                "{toolkit}"
            );
        }
        assert_eq!(call_wait(&json!({ "action": "list" })), QUICK);
        assert_eq!(of("calendly")[0].2["arguments"], json!({ "from": from, "to": to }));
        assert_eq!(of("supabase")[0].2["arguments"], json!({}));
        assert_eq!((of("googlesheets")[0].1, of("airtable")[0].1), (3, 30));
        // Outlook alone has two reads; no other word reads anything.
        assert!(TOOLKITS
            .iter()
            .all(|(word, _)| of(word).len() == if *word == "outlook" { 2 } else { 1 }));
        assert!(of("dropbox").is_empty());
        // Only reads: no slug that sends, posts, creates, archives or deletes is ever named.
        for (_, slug, ..) in READS {
            assert!(
                !["SEND", "POST", "CREATE", "DELETE", "ARCHIVE", "UPDATE", "REPLY", "MOVE", "TRASH"]
                    .iter()
                    .any(|w| slug.contains(w)),
                "{slug}"
            );
        }
    }

    #[test]
    fn times_are_read_with_their_zone_and_the_window_is_bounded() {
        assert_eq!(instant("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(instant("1970-01-01T01:00:00+01:00"), Some(0));
        assert_eq!(instant("2026-12-19T00:00:00-05:00"), Some(1_797_656_400));
        assert_eq!(instant("2026-12-19T05:00:00.250Z"), Some(1_797_656_400));
        for bad in [
            "2026-12-19T00:00:00",
            "2026-12-19 00:00:00Z",
            "2026-13-19T00:00:00Z",
            "2026-12-19T00:00:00+0100",
            "today",
        ] {
            assert_eq!(instant(bad), None, "{bad}");
        }
        let now = instant("2026-12-19T12:00:00Z").unwrap();
        assert!(window("2026-12-19T00:00:00+00:00", "2026-12-21T00:00:00+00:00", now).is_some());
        assert!(window("2026-12-19T00:00:00Z", "2026-12-21T00:00:00Z", now).is_some());
        // Backwards, longer than three days, or far from now.
        assert!(window("2026-12-21T00:00:00Z", "2026-12-19T00:00:00Z", now).is_none());
        assert!(window("2026-12-19T00:00:00Z", "2026-12-23T00:00:00Z", now).is_none());
        assert!(window("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", now).is_none());
    }

    #[test]
    fn items_keep_only_their_closed_shape_and_bounds() {
        let answer = json!({
            "truncated": false,
            "items": [
                {
                    "title": "  Quarterly\nplan \u{7} ", "from": "Ada <ada@example.test>", "at": "2026-12-19T09:12:00Z",
                    "text": format!("line one\nline two\u{1b}[31m{}", "x".repeat(3_000)), "url": "https://mail.example.test/1",
                    "flags": ["unread", "unread", "starred"], "attachments": [{ "name": "secret.pdf" }], "body_html": "<b>x</b>",
                },
                { "title": "No link", "url": "http://plain.example.test", "at": "<script>", "where": "#general" },
                { "from": "no title" },
                "not an item",
            ]
        });
        let read = narrowed_read("GMAIL_FETCH_EMAILS", 50, &answer).unwrap();
        let items = read["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["title"], "Quarterly plan");
        assert_eq!(items[0]["flags"], json!(["unread"]));
        assert_eq!(items[0]["text"].as_str().unwrap().chars().count(), TEXT_CHARS);
        assert!(items[0]["text"].as_str().unwrap().starts_with("line one\nline two[31m"));
        assert!(items[0].get("attachments").is_none() && items[0].get("body_html").is_none());
        assert!(items[1].get("url").is_none() && items[1].get("at").is_none());
        assert_eq!(items[1]["where"], "#general");
        assert_eq!(read["truncated"], false);
        // More than a read keeps: cut, and said.
        let many = json!({ "items": (0..30).map(|i| json!({ "title": format!("Event {i}") })).collect::<Vec<_>>() });
        let cut = narrowed_read("GOOGLECALENDAR_EVENTS_LIST", 20, &many).unwrap();
        assert_eq!(
            (cut["items"].as_array().unwrap().len(), cut["truncated"].clone()),
            (20, json!(true))
        );
        assert!(narrowed_read("X", 5, &json!({ "items": "none" })).is_none());
    }

    #[test]
    fn the_account_list_keeps_ids_apps_labels_and_states_only() {
        let answer = json!({ "accounts": [
            { "id": "ca_1", "toolkit": "gmail", "label": "work\nmail", "state": "active", "token": "secret", "user_id": "vx-1" },
            { "id": "ca_2", "toolkit": "slack", "label": null, "state": "needsAttention" },
            { "id": "ca_1", "toolkit": "gmail", "label": "again", "state": "active" },
            { "id": "ca 3", "toolkit": "gmail", "state": "active" },
            { "id": "ca_4", "toolkit": "dropbox", "state": "active" },
            { "id": "ca_5", "toolkit": "notion", "state": "INITIATED" },
        ]});
        assert_eq!(
            narrowed_accounts(&answer).unwrap(),
            json!({ "accounts": [
                { "id": "ca_1", "toolkit": "gmail", "label": "work mail", "state": "active" },
                { "id": "ca_2", "toolkit": "slack", "label": null, "state": "needsAttention" },
            ]})
        );
        let many = json!({ "accounts": (0..120).map(|i| json!({ "id": format!("ca_{i}"), "toolkit": "linear", "state": "active" })).collect::<Vec<_>>() });
        assert_eq!(
            narrowed_accounts(&many).unwrap()["accounts"].as_array().unwrap().len(),
            MOST_ACCOUNTS
        );
        assert!(narrowed_accounts(&json!({})).is_none());
        // The apps a newer server offers, in this build's order; ones it doesn't know are dropped.
        assert_eq!(
            narrowed_accounts(&json!({ "accounts": [], "toolkits": ["stripe", "sentry", "gmail", "dropbox", 4] })).unwrap(),
            json!({ "accounts": [], "toolkits": ["gmail", "sentry", "stripe"] })
        );
    }

    #[test]
    fn the_plans_limits_pass_only_as_two_numbers_or_nulls() {
        let limits = |limits: Value| {
            narrowed_accounts(&json!({ "accounts": [], "limits": limits }))
                .unwrap()
                .get("limits")
                .cloned()
        };
        assert_eq!(
            limits(json!({ "apps": 3, "bots": 3, "plan": "free" })),
            Some(json!({ "apps": 3, "bots": 3 }))
        );
        assert_eq!(
            limits(json!({ "apps": null, "bots": null })),
            Some(json!({ "apps": null, "bots": null }))
        );
        for odd in [
            json!(null),
            json!(3),
            json!({ "apps": 3 }),
            json!({ "apps": -1, "bots": 3 }),
            json!({ "apps": "3", "bots": 3 }),
            json!({ "apps": 3, "bots": 1e9 }),
        ] {
            assert_eq!(limits(odd.clone()), None, "{odd}");
        }
    }

    #[test]
    fn start_links_use_the_configured_functions_base() {
        let hosted = Backend::validated("https://login.example.test", "sb_publishable_test").unwrap();
        let local = Backend::validated("http://127.0.0.1:54521", "sb_publishable_test").unwrap();
        let separate = local.clone().with_local_functions("http://localhost:58700/custom/").unwrap();
        let ticket = "0123456789abcdef".repeat(4);
        let links = [
            (&hosted, "https://login.example.test/functions/v1"),
            (&local, "http://127.0.0.1:54521/functions/v1"),
            (&separate, "http://localhost:58700/custom"),
        ];
        for (backend, base) in links {
            let link = format!("{base}/connectors/start?t={ticket}");
            assert!(checked_link(backend, &link).as_deref() == Some(link.as_str()));
            for (other, other_base) in links {
                if base != other_base {
                    assert!(checked_link(other, &link).is_none());
                }
            }
        }
        for base in ["http://127.0.0.1:54522", "http://localhost:54521", "https://127.0.0.1:54521"] {
            assert!(checked_link(&local, &format!("{base}/functions/v1/connectors/start?t={ticket}")).is_none());
        }
        let mixed = hosted.with_local_functions("http://localhost:58700").unwrap();
        assert!(checked_link(&mixed, &format!("http://localhost:58700/connectors/start?t={ticket}")).is_none());
        for base in ["http://user:pass@localhost:58700", "http://localhost:58700/#fragment"] {
            let unsafe_base = local.clone().with_local_functions(base).unwrap();
            let prefix = unsafe_base.function("connectors/start?t=");
            assert!(checked_link(&unsafe_base, &format!("{prefix}{ticket}")).is_none());
        }
    }

    #[test]
    fn start_links_require_the_exact_address_and_one_lowercase_hex_ticket() {
        let backend = Backend::validated("https://login.example.test", "sb_publishable_test").unwrap();
        let ticket = "0123456789abcdef".repeat(4);
        for address in [
            "http://login.example.test/functions/v1/connectors/start",
            "https://login.example.test.evil.test/functions/v1/connectors/start",
            "https://user:pass@login.example.test/functions/v1/connectors/start",
            "https://@login.example.test/functions/v1/connectors/start",
            "https://login.example.test:8443/functions/v1/connectors/start",
            "https://login.example.test/connectors/start",
            "https://login.example.test/functions/v1/connectors/other",
            "https://login.example.test/functions/v1/connectors/start/",
            "https://login.example.test/functions/v1/other/../connectors/start",
        ] {
            assert!(checked_link(&backend, &format!("{address}?t={ticket}")).is_none(), "{address}");
        }
        let start = backend.function("connectors/start");
        for suffix in [
            String::new(),
            "?t=".into(),
            format!("?x={ticket}"),
            format!("?%74={ticket}"),
            format!("?t={}", &ticket[..63]),
            format!("?t={ticket}0"),
            format!("?t={}", ticket.to_uppercase()),
            format!("?t=g{}", &ticket[1..]),
            format!("?t=%30{}", &ticket[1..]),
            format!("?t={ticket}&t={ticket}"),
            format!("?t={ticket}&x=1"),
            format!("?t={ticket}&"),
            format!("?t={ticket}#"),
            format!("?t={ticket}#fragment"),
            format!("?t={ticket}\n"),
        ] {
            assert!(checked_link(&backend, &format!("{start}{suffix}")).is_none());
        }
    }

    #[test]
    fn older_servers_can_still_open_composio_connect_pages() {
        let backend = Backend::validated("https://login.example.test", "sb_publishable_test").unwrap();
        assert_eq!(
            checked_link(&backend, "https://connect.composio.dev/link/ln_abc123").as_deref(),
            Some("https://connect.composio.dev/link/ln_abc123")
        );
        assert!(checked_link(&backend, "https://app.composio.dev/connect?x=1").is_some());
        for bad in [
            "http://connect.composio.dev/link/ln_1",
            "https://connect.composio.dev.example.test/link",
            "https://evilcomposio.dev/link",
            "https://user:pass@connect.composio.dev/link",
            "https://connect.composio.dev:8443/link",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "not a link",
        ] {
            assert_eq!(checked_link(&backend, bad), None, "{bad}");
        }
    }

    #[test]
    fn the_webview_proxy_never_reaches_connectors() {
        for action in backend::CONNECTORS_ACTIONS {
            assert_eq!(
                backend::prepare("connectors", json!({ "action": action })).unwrap_err().reason,
                "notAllowed",
                "{action}"
            );
        }
    }

    #[test]
    fn refusals_become_fixed_words_never_the_servers_text() {
        let word = |status: u16, error: &str| {
            refusal_word(&(
                StatusCode::from_u16(status).unwrap(),
                json!({ "error": error, "message": "Composio said: token xyz" }),
            ))
        };
        assert_eq!(word(401, "not_signed_in"), "notSignedIn");
        assert_eq!(word(429, "daily_cap"), "dailyCap");
        assert_eq!(word(429, "rate_limited"), "rateLimited");
        assert_eq!(word(404, "account_not_found"), "accountNotFound");
        assert_eq!(word(409, "account_needs_attention"), "accountNeedsAttention");
        assert_eq!(word(503, "connectors_unavailable"), "connectorsUnavailable");
        assert_eq!(word(503, "toolkit_unavailable"), "toolkitUnavailable");
        assert_eq!(word(502, "composio_refused"), "composioRefused");
        assert_eq!(word(502, "composio_unavailable"), "server");
        // A plan that has no room says so; one the server couldn't read is only "try again", never an upgrade.
        assert_eq!(word(403, "plan_limit"), "planLimit");
        assert_eq!(word(503, "busy"), "server");
        assert_eq!(
            window_failure("server", None).message,
            "Vixentio couldn't answer right now. Try again in a moment."
        );
        assert_eq!(word(400, "slug_not_allowed"), "server");
        let failure = read_failure("composioRefused", "Gmail");
        assert_eq!(
            (failure.reason.as_str(), failure.message.as_str()),
            ("composioRefused", "Composio refused the read.")
        );
        assert_eq!(
            read_failure("accountNotFound", "Slack").message,
            "This Slack account isn't connected any more."
        );
        assert_eq!(read_failure("whatever", "Notion").reason, "server");
        assert_eq!(
            window_failure("toolkitUnavailable", Some("Outlook")).message,
            "Vixentio can't connect Outlook yet."
        );
        assert!(!format!("{:?}", read_failure("composioRefused", "Gmail")).contains("xyz"));
    }

    // ---- Against a stand-in server ----------------------------------------------------------------------------------

    fn session() -> Reply {
        Reply::json(
            200,
            json!({ "access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600, "user": { "id": "u1" } }),
        )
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

    /// A stand-in Vixentio: Auth's token, then `connectors` answered by `reply` from each request's body.
    async fn stand_in(reply: impl Fn(&Value) -> Reply + Send + Sync + 'static) -> crate::testing::Server {
        http_server_with(move |request: &Recorded| {
            if request.path.contains("/auth/v1/token") {
                session()
            } else {
                reply(&request.json())
            }
        })
        .await
    }

    fn today() -> (String, String) {
        let now = now_seconds();
        let start = now - now.rem_euclid(86_400);
        let iso = |seconds: i64| {
            let days = seconds.div_euclid(86_400);
            // civil_from_days, for the test only.
            let z = days + 719_468;
            let era = z.div_euclid(146_097);
            let doe = z - era * 146_097;
            let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
            let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
            let mp = (5 * doy + 2) / 153;
            let day = doy - (153 * mp + 2) / 5 + 1;
            let month = if mp < 10 { mp + 3 } else { mp - 9 };
            let year = yoe + era * 400 + i64::from(month <= 2);
            format!("{year:04}-{month:02}-{day:02}T00:00:00+00:00")
        };
        (iso(start), iso(start + 2 * 86_400))
    }

    #[tokio::test]
    async fn a_read_sends_the_session_and_the_fixed_bodies_and_hands_back_narrowed_items() {
        let server = stand_in(|body| match body["slug"].as_str() {
            Some("OUTLOOK_LIST_MESSAGES") => Reply::json(
                200,
                json!({ "items": [{ "title": "Invoice", "from": "Billing", "token": "x" }], "truncated": false }),
            ),
            Some("OUTLOOK_GET_CALENDAR_VIEW") => Reply::json(
                200,
                json!({ "items": [{ "title": "Standup", "at": "2026-12-19T09:00:00Z" }], "truncated": false }),
            ),
            _ => Reply::json(400, json!({ "error": "bad_request" })),
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let (from, to) = today();
        let answer = handle_read(
            &reqwest::Client::new(),
            Some(&backend),
            Some(&account),
            json!({ "account": "ca_out", "toolkit": "outlook", "from": from, "to": to }),
        )
        .await
        .unwrap();
        assert_eq!(
            answer,
            json!({ "reads": [
                { "slug": "OUTLOOK_LIST_MESSAGES", "items": [{ "title": "Invoice", "from": "Billing" }], "truncated": false },
                { "slug": "OUTLOOK_GET_CALENDAR_VIEW", "items": [{ "title": "Standup", "at": "2026-12-19T09:00:00Z" }], "truncated": false },
            ]})
        );
        let calls: Vec<Recorded> = server
            .requests()
            .await
            .into_iter()
            .filter(|r| r.path.ends_with("/functions/v1/connectors"))
            .collect();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].header("authorization").as_deref(), Some("Bearer access-1"));
        assert_eq!(calls[0].header("apikey").as_deref(), Some("sb_publishable_test"));
        assert_eq!(
            calls[0].json(),
            json!({ "action": "read", "account": "ca_out", "slug": "OUTLOOK_LIST_MESSAGES", "arguments": { "days": 2 } })
        );
        assert_eq!(calls[1].json()["arguments"], json!({ "from": from, "to": to }));
    }

    #[tokio::test]
    async fn figma_is_asked_only_about_the_files_named_and_nothing_else_is() {
        let server = stand_in(|_| {
            Reply::json(
                200,
                json!({ "items": [{ "title": "Checkout", "text": "Final?" }], "truncated": false }),
            )
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let (from, to) = today();
        let http = reqwest::Client::new();
        let key = "AbCdEf0123456789XyZw";
        let read = |toolkit: &str, files: Value| {
            let mut params = json!({ "account": "ca_f", "toolkit": toolkit, "from": from, "to": to });
            if !files.is_null() {
                params["files"] = files;
            }
            handle_read(&http, Some(&backend), Some(&account), params)
        };
        let answer = read("figma", json!([key])).await.unwrap();
        assert_eq!(answer["reads"][0]["slug"], "FIGMA_GET_COMMENTS_IN_A_FILE");
        for (toolkit, files) in [
            ("figma", Value::Null),
            ("figma", json!([])),
            ("figma", json!(key)),
            ("figma", json!([key, key, key, key])),
            ("figma", json!([key, 4])),
            ("figma", json!(["../v1/me"])),
            ("figma", json!(["a".repeat(41)])),
            ("notion", json!([key])),
        ] {
            assert_eq!(
                read(toolkit, files.clone()).await.unwrap_err().reason,
                "invalidInput",
                "{toolkit} {files}"
            );
        }
        let calls: Vec<Recorded> = server
            .requests()
            .await
            .into_iter()
            .filter(|r| r.path.ends_with("/functions/v1/connectors"))
            .collect();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].json()["arguments"], json!({ "days": 2, "files": [key] }));
    }

    #[tokio::test]
    async fn a_full_plan_is_refused_with_its_number_and_never_the_servers_words() {
        for (answer, message) in [
            (
                json!({ "error": "plan_limit", "limit": 3, "message": "Buy now" }),
                "Your plan connects up to 3 apps.",
            ),
            (json!({ "error": "plan_limit" }), "Your plan’s connected apps are all in use."),
        ] {
            let server = stand_in(move |_| Reply::json(403, answer.clone())).await;
            let (backend, account) = signed_in(&server.url).await;
            let refused = connect_link(&reqwest::Client::new(), &backend, &account, "figma")
                .await
                .unwrap_err();
            assert_eq!((refused.reason.as_str(), refused.message.as_str()), ("planLimit", message));
            assert_eq!(
                complete(&reqwest::Client::new(), &backend, &account, "s").await,
                json!({ "state": "plan_limit" })
            );
        }
    }

    #[tokio::test]
    async fn a_read_that_fails_says_a_fixed_word_and_one_that_half_answers_keeps_what_it_read() {
        let server = stand_in(|body| match body["slug"].as_str() {
            Some("GMAIL_FETCH_EMAILS") => Reply::json(429, json!({ "error": "daily_cap", "message": "300 reads" })),
            Some("OUTLOOK_LIST_MESSAGES") => Reply::json(200, json!({ "items": [], "truncated": false })),
            _ => Reply::json(
                502,
                json!({ "error": "composio_refused", "message": "Composio: invalid token ak_live" }),
            ),
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let (from, to) = today();
        let read = |toolkit: &str| json!({ "account": "ca_1", "toolkit": toolkit, "from": from, "to": to });
        let http = reqwest::Client::new();
        let capped = handle_read(&http, Some(&backend), Some(&account), read("gmail")).await.unwrap_err();
        assert_eq!(
            (capped.reason.as_str(), capped.message.as_str()),
            ("dailyCap", "Today's reading limit was reached.")
        );
        let refused = handle_read(&http, Some(&backend), Some(&account), read("slack")).await.unwrap_err();
        assert_eq!(refused.reason, "composioRefused");
        assert!(!refused.message.contains("ak_live"));
        let half = handle_read(&http, Some(&backend), Some(&account), read("outlook")).await.unwrap();
        assert_eq!(half["reads"].as_array().unwrap().len(), 1);
        assert_eq!(half["reads"][0]["slug"], "OUTLOOK_LIST_MESSAGES");
    }

    #[tokio::test]
    async fn signed_out_or_odd_params_never_reach_the_server() {
        let server = stand_in(|_| Reply::json(200, json!({ "items": [] }))).await;
        let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
        let signed_out = Account::new(
            AuthClient::new(reqwest::Client::new(), backend.clone()),
            Box::new(MemoryVault::default()),
        );
        let http = reqwest::Client::new();
        let (from, to) = today();
        let failure = handle_read(
            &http,
            Some(&backend),
            Some(&signed_out),
            json!({ "account": "ca_1", "toolkit": "notion", "from": from, "to": to }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            (failure.reason.as_str(), failure.message.as_str()),
            ("notSignedIn", "Sign in to Vixentio to read Notion.")
        );
        for params in [
            json!({ "account": "ca 1", "toolkit": "notion", "from": from, "to": to }),
            json!({ "account": "ca_1", "toolkit": "dropbox", "from": from, "to": to }),
            json!({ "account": "ca_1", "toolkit": "notion", "from": "today", "to": to }),
            json!({ "account": "ca_1", "toolkit": "notion" }),
        ] {
            assert_eq!(
                handle_read(&http, Some(&backend), Some(&signed_out), params)
                    .await
                    .unwrap_err()
                    .reason,
                "invalidInput"
            );
        }
        let unset = handle_read(
            &http,
            None,
            None,
            json!({ "account": "ca_1", "toolkit": "notion", "from": from, "to": to }),
        )
        .await
        .unwrap_err();
        assert_eq!(unset.reason, "connectorsUnavailable");
        assert!(server.requests().await.is_empty());
        assert_eq!(list(&http, &backend, &signed_out).await.unwrap_err().reason, "notSignedIn");
        assert!(server.requests().await.is_empty());
    }

    #[tokio::test]
    async fn connect_accepts_the_servers_start_link_and_never_echoes_a_rejected_ticket() {
        let server = http_server_with(|request| {
            if request.path.contains("/auth/v1/token") {
                return session();
            }
            let host = request.header("host").unwrap();
            let extra = if request.json()["toolkit"] == "slack" { "" } else { "&extra=1" };
            let link = format!("http://{host}{}/start?t={}{extra}", request.path, "a".repeat(64));
            Reply::json(200, json!({ "url": link }))
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        let expected = format!("{}/functions/v1/connectors/start?t={}", server.url, "a".repeat(64));
        assert!(connect_link(&http, &backend, &account, "slack").await.unwrap() == expected);
        let refused = connect_link(&http, &backend, &account, "notion").await.err();
        assert!(refused == Some(Failure::new("server", "Vixentio's connect link wasn't one Vix Code opens.")));
    }

    #[tokio::test]
    async fn linear_issues_are_one_fixed_read_in_the_closed_shape() {
        let server = stand_in(|body| match (body["action"].as_str(), body["slug"].as_str(), body["account"].as_str()) {
            (Some("read"), Some("LINEAR_LIST_LINEAR_ISSUES"), Some("ca_7")) if body["arguments"] == json!({}) => Reply::json(
                200,
                json!({ "items": [
                    { "title": "ENG-12 Fix the login redirect", "text": "It loops.", "url": "https://linear.app/acme/issue/ENG-12", "secret": "x" },
                    { "text": "no title" },
                ], "truncated": false }),
            ),
            _ => Reply::json(404, json!({ "error": "account_not_found" })),
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        let read = linear_issues(&http, &backend, &account, "ca_7").await.unwrap();
        assert_eq!(read["slug"], "LINEAR_LIST_LINEAR_ISSUES");
        assert_eq!(read["items"].as_array().unwrap().len(), 1);
        assert_eq!(read["items"][0]["title"], "ENG-12 Fix the login redirect");
        assert!(read["items"][0].get("secret").is_none());
        assert_eq!(
            linear_issues(&http, &backend, &account, "ca_9").await.unwrap_err().reason,
            "accountNotFound"
        );
        assert_eq!(
            linear_issues(&http, &backend, &account, "ca 9").await.unwrap_err().reason,
            "invalidInput"
        );
    }

    #[tokio::test]
    async fn the_window_lists_connects_and_disconnects_through_rust_only() {
        let server = stand_in(|body| match body["action"].as_str() {
            Some("list") => Reply::json(
                200,
                json!({ "accounts": [{ "id": "ca_1", "toolkit": "gmail", "label": "Work", "state": "active", "status": "ACTIVE" }] }),
            ),
            Some("connect") if body["toolkit"] == "slack" => Reply::json(200, json!({ "url": "https://connect.composio.dev/link/ln_1" })),
            Some("connect") if body["toolkit"] == "notion" => Reply::json(200, json!({ "url": "https://attacker.example.test/phish" })),
            Some("connect") => Reply::json(503, json!({ "error": "toolkit_unavailable" })),
            Some("disconnect") if body["account"] == "ca_1" => Reply::json(200, json!({ "ok": true })),
            _ => Reply::json(404, json!({ "error": "account_not_found" })),
        })
        .await;
        let (backend, account) = signed_in(&server.url).await;
        let http = reqwest::Client::new();
        assert_eq!(
            list(&http, &backend, &account).await.unwrap(),
            json!({ "accounts": [{ "id": "ca_1", "toolkit": "gmail", "label": "Work", "state": "active" }] })
        );
        assert_eq!(
            connect_link(&http, &backend, &account, "slack").await.unwrap(),
            "https://connect.composio.dev/link/ln_1"
        );
        assert_eq!(
            connect_link(&http, &backend, &account, "notion").await.unwrap_err().reason,
            "server"
        );
        let unset = connect_link(&http, &backend, &account, "linear").await.unwrap_err();
        assert_eq!(
            (unset.reason.as_str(), unset.message.as_str()),
            ("toolkitUnavailable", "Vixentio can't connect Linear yet.")
        );
        assert_eq!(
            connect_link(&http, &backend, &account, "dropbox").await.unwrap_err().reason,
            "invalidInput"
        );
        assert_eq!(disconnect(&http, &backend, &account, "ca_1").await.unwrap(), json!({ "ok": true }));
        assert_eq!(
            disconnect(&http, &backend, &account, "ca_9").await.unwrap_err().reason,
            "accountNotFound"
        );
        assert_eq!(
            disconnect(&http, &backend, &account, "../x").await.unwrap_err().reason,
            "invalidInput"
        );
        let bodies: Vec<Value> = server
            .requests()
            .await
            .into_iter()
            .filter(|r| r.path.ends_with("/functions/v1/connectors"))
            .map(|r| r.json())
            .collect();
        assert_eq!(bodies[0], json!({ "action": "list" }));
        assert_eq!(bodies[1], json!({ "action": "connect", "toolkit": "slack" }));
        assert_eq!(bodies.last().unwrap(), &json!({ "action": "disconnect", "account": "ca_9" }));
    }
}
