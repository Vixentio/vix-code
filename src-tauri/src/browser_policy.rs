//! The lane browser's rules (`browser.rs`, `docs/security-notes.md` › The lane browser), kept pure so each is tested
//! on its own: what a typed address becomes, where a tab may go (with and without an agent driving it), what an agent's
//! call may ask for, and how the page's answers are cleaned before anything else sees them. No window, no I/O.

use std::collections::BTreeSet;
use std::net::{Ipv4Addr, Ipv6Addr};

use serde::Serialize;
use serde_json::{json, Map, Value};
use url::{Host, Url};
use uuid::Uuid;

use crate::failure::Failure;
use crate::preview_window::line;

/// Tabs a lane's browser may have open at once.
pub(crate) const MAX_TABS: usize = 8;
/// The longest address taken from the window or an agent.
pub(crate) const ADDRESS_LIMIT: usize = 2048;
/// The longest label or value an agent chooses an option by.
pub(crate) const OPTION_LIMIT: usize = 200;
/// The most an agent may type in one call.
pub(crate) const TYPE_LIMIT: usize = 2000;
/// Origins the engine may list as allowed for one call.
pub(crate) const ORIGINS_LIMIT: usize = 50;
/// A snapshot's tree, as text the agent reads: lines and characters.
pub(crate) const SNAPSHOT_LINES: usize = 600;
pub(crate) const SNAPSHOT_CHARS: usize = 24_000;
/// The snapshot script's answer, before it is read at all.
pub(crate) const SNAPSHOT_RAW: usize = 256 * 1024;
/// Console entries: one answer's count, one line's characters, and the reader's raw answer.
pub(crate) const CONSOLE_ENTRIES: usize = 200;
pub(crate) const CONSOLE_TEXT: usize = 500;
pub(crate) const CONSOLE_RAW: usize = 512 * 1024;
/// A page title, one line.
pub(crate) const TITLE_LIMIT: usize = 200;
/// The screenshot an agent gets: JPEG bytes and its width.
#[cfg(target_os = "macos")]
pub(crate) const SCREENSHOT_BYTES: usize = 600 * 1024;
#[cfg(target_os = "macos")]
pub(crate) const SCREENSHOT_WIDTH: f64 = 1024.0;

/// Host names that are the app's own on some platform (Windows serves the app from `http://tauri.localhost`; `ipc.`
/// and `asset.` are its IPC and asset protocols). A tab never goes there.
const APP_HOSTS: [&str; 3] = ["tauri.localhost", "ipc.localhost", "asset.localhost"];
/// Vixentio's own sign-in pages, which an agent never opens: the backend's host whole, and these paths on the site.
const SIGN_IN_HOST: &str = "login.vixentio.ai";
const SITE_HOSTS: [&str; 3] = ["vixentio.ai", "www.vixentio.ai", "app.vixentio.ai"];
const SIGN_IN_PATHS: [&str; 5] = ["/auth", "/sign-in", "/signin", "/login", "/account"];

fn refused(message: &str) -> Failure {
    Failure::new("browserAddressRefused", message)
}

fn agent_refused(message: &str) -> Failure {
    Failure::new("browserRefused", message)
}

/// `http` or `https`, a host, no user or password, and never one of the app's own origins (`own`: a debug build's
/// development server; the app's `tauri:`, `ipc:` and `asset:` pages are other schemes, and their `*.localhost` forms
/// are refused by name).
pub(crate) fn web_address(url: &Url, own: &[Url]) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && !url.host_str().is_some_and(|host| APP_HOSTS.contains(&host))
        && !own.iter().any(|origin| same_server(origin, url))
}

/// The same server as `origin`, also under the other loopback name (`localhost` and `127.0.0.1` reach one server).
fn same_server(origin: &Url, url: &Url) -> bool {
    if origin.origin() == url.origin() {
        return true;
    }
    let loopback = |u: &Url| matches!(u.host_str(), Some("localhost" | "127.0.0.1"));
    loopback(origin) && loopback(url) && origin.port_or_known_default() == url.port_or_known_default()
}

/// What a person typed in the address bar: trimmed; without a scheme, a loopback name gets `http://` and anything
/// else `https://`. Only web addresses (`web_address`); never longer than `ADDRESS_LIMIT`, never with spaces or
/// control characters.
pub(crate) fn typed_address(text: &str, own: &[Url]) -> Result<Url, Failure> {
    let text = text.trim();
    let sentence = "Vix Code's browser opens web addresses (http or https) only.";
    if text.is_empty() || text.len() > ADDRESS_LIMIT || text.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(refused(sentence));
    }
    let full = if text.contains("://") {
        text.to_string()
    } else {
        let host = text.split(['/', '?', '#']).next().unwrap_or_default();
        let name = host.rsplit_once(':').map_or(
            host,
            |(name, port)| if port.bytes().all(|b| b.is_ascii_digit()) { name } else { host },
        );
        let local = name.eq_ignore_ascii_case("localhost") || name.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_loopback()) || name == "[::1]";
        format!("{}://{text}", if local { "http" } else { "https" })
    };
    let url = Url::parse(&full).map_err(|_| refused(sentence))?;
    if !web_address(&url, own) {
        return Err(refused(sentence));
    }
    Ok(url)
}

/// This computer: `localhost`, `127.0.0.0/8` and `::1`.
pub(crate) fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip == Ipv6Addr::LOCALHOST,
        None => false,
    }
}

/// An address's origin as the guard names it: lowercase `scheme://host[:port]`, the default port left out.
pub(crate) fn origin_of(url: &Url) -> String {
    url.origin().ascii_serialization()
}

/// Vixentio's own sign-in pages (`login.vixentio.ai`, and `/auth`, `/sign-in`, `/signin`, `/login`, `/account` on the
/// site): an agent never opens them, in any mode.
pub(crate) fn vixentio_sign_in(url: &Url) -> bool {
    let Some(host) = url.host_str() else { return false };
    if host == SIGN_IN_HOST {
        return true;
    }
    let path = url.path().to_ascii_lowercase();
    SITE_HOSTS.contains(&host)
        && SIGN_IN_PATHS
            .iter()
            .any(|prefix| path == *prefix || path.starts_with(&format!("{prefix}/")))
}

/// Where the guard lets an agent's pages go, beyond this computer (always allowed): everywhere (Bypass Permissions),
/// or the origins the person allowed for this task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Origins {
    Any,
    Listed(BTreeSet<String>),
}

impl Origins {
    /// The engine's `origins`: `"any"`, or at most `ORIGINS_LIMIT` origins, each a plain `http(s)` origin (no path,
    /// query, user or password). Anything else refuses the whole call: it isn't what the engine sends.
    pub(crate) fn parse(value: Option<&Value>) -> Result<Origins, Failure> {
        let bad = || Failure::invalid("The browser call's allowed origins aren't readable.");
        match value {
            Some(Value::String(word)) if word == "any" => Ok(Origins::Any),
            Some(Value::Array(items)) if items.len() <= ORIGINS_LIMIT => {
                let mut listed = BTreeSet::new();
                for item in items {
                    let text = item.as_str().ok_or_else(bad)?;
                    let url = Url::parse(text).map_err(|_| bad())?;
                    let plain = matches!(url.scheme(), "http" | "https")
                        && url.host().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.path() == "/"
                        && url.query().is_none()
                        && url.fragment().is_none();
                    if !plain {
                        return Err(bad());
                    }
                    listed.insert(origin_of(&url));
                }
                Ok(Origins::Listed(listed))
            }
            _ => Err(bad()),
        }
    }

    pub(crate) fn allows(&self, url: &Url) -> bool {
        is_loopback(url)
            || match self {
                Origins::Any => true,
                Origins::Listed(listed) => listed.contains(&origin_of(url)),
            }
    }
}

/// The navigation rule for every frame of a lane's tab: an empty frame (`about:blank`, `about:srcdoc`), a `blob:` the
/// page made (judged by its own origin), or a web address (`web_address`). While an agent drives the lane's browser
/// (`agent`), only origins the guard allowed (and this computer) load, in every frame; the person's own browsing goes
/// anywhere on the web. `file:`, `data:`, `javascript:`, the app's own pages and custom schemes never load.
pub(crate) fn navigation_allowed(url: &Url, own: &[Url], agent: Option<&Origins>) -> bool {
    if matches!(url.as_str(), "about:blank" | "about:srcdoc") {
        return true;
    }
    let target = if url.scheme() == "blob" {
        match Url::parse(url.path()) {
            Ok(inner) if url.origin() == inner.origin() => inner,
            _ => return false,
        }
    } else {
        url.clone()
    };
    web_address(&target, own) && agent.is_none_or(|origins| origins.allows(&target))
}

/// An address an agent asked to open: a web address (`web_address`, no scheme guessing), never Vixentio's sign-in
/// pages, and on an origin the guard allowed (or this computer).
pub(crate) fn agent_address(text: &str, own: &[Url], origins: &Origins) -> Result<Url, Failure> {
    let only = "Vix Code's browser opens web addresses (http or https) only, without a user name or password.";
    if text.len() > ADDRESS_LIMIT {
        return Err(agent_refused(only));
    }
    let url = Url::parse(text.trim()).map_err(|_| agent_refused(only))?;
    if !web_address(&url, own) {
        return Err(agent_refused(only));
    }
    if vixentio_sign_in(&url) {
        return Err(agent_refused("Vixentio's own sign-in pages are never opened for an agent."));
    }
    if !origins.allows(&url) {
        return Err(not_allowed(&origin_of(&url)));
    }
    Ok(url)
}

/// The page a tab shows, for an agent about to read it or act on it: a blank one, or one whose address the agent may open
/// itself (a `blob:` goes by its own origin). Answers the page's origin as its scripts name it (`null` for a blank one).
/// Any other page is the person's own business: refused in words that name neither its address nor its title.
pub(crate) fn agent_page(url: &Url, own: &[Url], origins: &Origins) -> Result<String, Failure> {
    if url.as_str() == "about:blank" {
        return Ok("null".into());
    }
    let page = match url.scheme() {
        "blob" => Url::parse(url.path()).ok().filter(|inner| inner.origin() == url.origin()),
        _ => Some(url.clone()),
    };
    page.filter(|page| web_address(page, own) && !vixentio_sign_in(page) && origins.allows(page))
        .map(|page| origin_of(&page))
        .ok_or_else(|| {
            Failure::new(
                "browserNotAllowed",
                "That tab is on a page the person hasn't let you use, so nothing was read or done there. Open your own page with \
                 vixentio_web_open.",
            )
        })
}

/// What an agent hears of a server the person stopped, with a navigation or when it asks for a start.
pub(crate) const SERVER_STOPPED: &str =
    "The person stopped your dev server, and only they can start it. Go on without it: don't start one \
     from the shell, and say in your answer what you couldn't check.";

/// The lane's own dev server, as the agent reads it with each navigation: the address its preview loads and whether
/// Vix Code runs it. When it isn't running, the agent is told to have Vix Code start it, never its shell: a server
/// started there outlives the run, holds the lane's port, and Vix Code can't see or stop it. One the person stopped
/// (`stoppedByPerson`) stays stopped: the agent hears that, and nothing that invites a start.
pub(crate) fn dev_server(port: u16, state: &str) -> Value {
    let address = format!("http://127.0.0.1:{port}/");
    let Some(note) = server_note(state) else {
        return json!({ "address": address, "state": "running" });
    };
    json!({ "address": address, "state": if state == "starting" { "starting" } else { "stopped" }, "note": note })
}

/// What an agent does about a dev server that doesn't answer now; None while it runs.
pub(crate) fn server_note(state: &str) -> Option<&'static str> {
    Some(match state {
        "running" => return None,
        "starting" => "Vix Code is still starting your dev server. Call vixentio_web_start_server to go on waiting for it.",
        "stoppedByPerson" => SERVER_STOPPED,
        _ => {
            "Your dev server is stopped. vixentio_web_start_server starts it, and vixentio_web_open without an address starts \
             it and opens it. Don't start one from the shell: it would outlive your run and hold your port."
        }
    })
}

/// The same after the agent asked for it to start: a server that stopped again shows the last lines it wrote.
pub(crate) fn started_server(port: u16, state: &str, output: &[String]) -> Value {
    let mut server = dev_server(port, state);
    if state == "stopped" {
        server["note"] = json!(
            "The dev server stopped before it answered. output has the last lines it wrote: fix what they say in this copy, then start \
             it again. Don't start one from the shell."
        );
        server["output"] = json!(output);
    }
    server
}

/// The window size an agent gets for a page width (phone, tablet, desktop), in points.
pub(crate) fn page_size(size: &str) -> Option<(f64, f64)> {
    match size {
        "phone" => Some((390.0, 780.0)),
        "tablet" => Some((820.0, 900.0)),
        "desktop" => Some((1280.0, 820.0)),
        _ => None,
    }
}

/// `size` as an agent names it: one of those, or `person`, the size the person last had a page at (`seen`), kept to what a
/// window may be. A desktop's before they had one.
pub(crate) fn agent_size(size: &str, seen: Option<(f64, f64)>) -> Option<(f64, f64)> {
    if size != "person" {
        return page_size(size);
    }
    let (least, most) = (f64::from(*PAGE_WIDTHS.start()), f64::from(*PAGE_WIDTHS.end()));
    let seen = seen.map(|(width, height)| (width.round().clamp(least, most), height.round().clamp(least, most)));
    seen.or_else(|| page_size("desktop"))
}

/// The page widths a person may type, in points: from the window's least to a wide screen.
pub(crate) const PAGE_WIDTHS: std::ops::RangeInclusive<u32> = 360..=2560;

/// The window size for a page width the person chose: the agents' own phone, tablet and desktop sizes at their widths,
/// else that width at the height the window has.
pub(crate) fn width_size(width: u32, height: f64) -> Option<(f64, f64)> {
    let named = ["phone", "tablet", "desktop"].into_iter().filter_map(page_size);
    PAGE_WIDTHS.contains(&width).then(|| {
        named
            .into_iter()
            .find(|size| size.0 == f64::from(width))
            .unwrap_or((f64::from(width), height))
    })
}

/// A page of the lane's own app: its dev server on this computer, at the lane's port. Proof is of nothing else.
pub(crate) fn is_lanes_app(url: &Url, port: Option<u16>) -> bool {
    url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        && port.is_some()
        && url.port_or_known_default() == port
}

pub(crate) fn not_allowed(origin: &str) -> Failure {
    Failure::new(
        "browserNotAllowed",
        &format!("The person hasn't allowed browsing {origin}. To ask them, call vixentio_web_navigate with that address."),
    )
}

/// The keys an agent may press.
pub(crate) const KEYS: [&str; 14] = [
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
    "Delete",
    "Space",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
];
pub(crate) const LEVELS: [&str; 6] = ["log", "info", "warn", "error", "debug", "dialog"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Wait {
    Text(String),
    Url(String),
    Time(u64),
}

/// One agent call, as Rust takes it: every argument checked against the tool's closed list, whatever the engine sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Tool {
    StartServer,
    /// None: the lane's own dev server, started when it's stopped.
    Open(Option<String>),
    Navigate(String),
    Back,
    Forward,
    Reload,
    Tabs,
    SwitchTab(u64),
    CloseTab(u64),
    PageSize(String),
    Snapshot,
    Click(String),
    Hover(String),
    Select {
        target: String,
        option: String,
    },
    Drag {
        target: String,
        onto: String,
    },
    Type {
        target: String,
        text: String,
        submit: bool,
    },
    Press(String),
    Scroll {
        direction: Option<String>,
        amount: u8,
        target: Option<String>,
    },
    Screenshot,
    /// A picture for the review (`proofV1`), at a size of its own when it names one. The engine keeps it; what it shows
    /// is the agent's line, which the engine keeps too and never sends here.
    Proof(Option<String>),
    Console {
        after: u64,
        levels: Vec<String>,
    },
    Wait(Wait),
}

impl Tool {
    /// The words the person sees for what the agent did, from Rust's own words and the element's ref only (never
    /// the page's text).
    pub(crate) fn action(&self) -> String {
        match self {
            Tool::StartServer => "Started the dev server".into(),
            Tool::Open(_) => "Opened a page".into(),
            Tool::Navigate(_) => "Went to a page".into(),
            Tool::Back => "Went back".into(),
            Tool::Forward => "Went forward".into(),
            Tool::Reload => "Reloaded".into(),
            Tool::Tabs => "Read the tabs".into(),
            Tool::SwitchTab(_) => "Switched tabs".into(),
            Tool::CloseTab(_) => "Closed a tab".into(),
            Tool::PageSize(size) if size == "person" => "Set the page to your width".into(),
            Tool::PageSize(size) => format!("Set the page to {size} width"),
            Tool::Snapshot => "Read the page".into(),
            Tool::Click(target) => format!("Clicked {target}"),
            Tool::Hover(target) => format!("Pointed at {target}"),
            Tool::Select { target, .. } => format!("Chose an option in {target}"),
            Tool::Drag { target, onto } => format!("Dragged {target} onto {onto}"),
            Tool::Type { target, .. } => format!("Typed into {target}"),
            Tool::Press(key) => format!("Pressed {key}"),
            Tool::Scroll { .. } => "Scrolled".into(),
            Tool::Screenshot => "Took a picture".into(),
            Tool::Proof(_) => "Took proof".into(),
            Tool::Console { .. } => "Read the console".into(),
            Tool::Wait(_) => "Waited".into(),
        }
    }

    /// It may start the lane's dev server, which takes longer than any page.
    pub(crate) fn starts_server(&self) -> bool {
        matches!(self, Tool::StartServer | Tool::Open(None))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Call {
    pub(crate) thread: Uuid,
    pub(crate) tool: Tool,
    pub(crate) origins: Origins,
}

fn invalid(sentence: &str) -> Failure {
    Failure::new("invalidParams", sentence)
}

/// A ref from the latest snapshot: `e` and one to five digits.
pub(crate) fn is_ref(text: &str) -> bool {
    text.strip_prefix('e')
        .is_some_and(|digits| (1..=5).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// Reads `browser.call`'s params: the lane, the tool and its arguments (only the listed ones, each bounded), and the
/// allowed origins. Extra or wrong arguments refuse the call.
pub(crate) fn parse_call(params: &Value) -> Result<Call, Failure> {
    let object = params.as_object().ok_or_else(|| invalid("The browser call isn't readable."))?;
    let thread = object
        .get("thread")
        .and_then(Value::as_str)
        .and_then(|text| Uuid::parse_str(text).ok())
        .ok_or_else(|| invalid("The browser call names no lane."))?;
    let empty = Map::new();
    let arguments = match object.get("arguments") {
        None | Some(Value::Null) => &empty,
        Some(Value::Object(map)) => map,
        Some(_) => return Err(invalid("The browser call's arguments aren't readable.")),
    };
    let name = object.get("tool").and_then(Value::as_str).unwrap_or_default();
    let allowed: &[&str] = match name {
        "open" | "navigate" => &["url"],
        "click" | "hover" => &["ref"],
        "select" => &["ref", "option"],
        "drag" => &["ref", "to"],
        "switch_tab" | "close_tab" => &["tab"],
        "page_size" | "proof" => &["size"],
        "type" => &["ref", "text", "submit"],
        "press" => &["key"],
        "scroll" => &["direction", "amount", "ref"],
        "console" => &["after", "levels"],
        "wait" => &["for", "value", "ms"],
        "start_server" | "back" | "forward" | "reload" | "tabs" | "snapshot" | "screenshot" => &[],
        _ => return Err(invalid("That browser tool doesn't exist.")),
    };
    if let Some(extra) = arguments.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid(&format!(
            "The browser tool doesn't take “{}”.",
            line(Some(&Value::String(extra.clone())), 40).unwrap_or_default()
        )));
    }
    let text = |key: &str| arguments.get(key).and_then(Value::as_str);
    let reference = |key: &str| -> Result<String, Failure> {
        text(key)
            .filter(|value| is_ref(value))
            .map(str::to_owned)
            .ok_or_else(|| invalid("Give an element's ref from the latest snapshot, like e12."))
    };
    let optional_ref = |key: &str| -> Result<Option<String>, Failure> {
        match arguments.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(_) => reference(key).map(Some),
        }
    };
    let integer = |key: &str, range: std::ops::RangeInclusive<u64>| -> Result<Option<u64>, Failure> {
        match arguments.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value
                .as_u64()
                .filter(|n| range.contains(n))
                .map(Some)
                .ok_or_else(|| invalid(&format!("“{key}” is a whole number from {} to {}.", range.start(), range.end()))),
        }
    };
    let tool = match name {
        "open" if matches!(arguments.get("url"), None | Some(Value::Null)) => Tool::Open(None),
        "open" | "navigate" => {
            let url = text("url")
                .filter(|url| !url.is_empty() && url.len() <= ADDRESS_LIMIT)
                .ok_or_else(|| invalid("Give the address to open."))?
                .to_string();
            if name == "open" {
                Tool::Open(Some(url))
            } else {
                Tool::Navigate(url)
            }
        }
        "start_server" => Tool::StartServer,
        "back" => Tool::Back,
        "forward" => Tool::Forward,
        "tabs" => Tool::Tabs,
        "switch_tab" | "close_tab" => {
            let tab = integer("tab", 1..=u64::from(u32::MAX))?.ok_or_else(|| invalid("Give the tab's number from vixentio_web_tabs."))?;
            if name == "switch_tab" {
                Tool::SwitchTab(tab)
            } else {
                Tool::CloseTab(tab)
            }
        }
        "page_size" => Tool::PageSize(
            text("size")
                .filter(|size| agent_size(size, None).is_some())
                .ok_or_else(|| invalid("“size” is phone, tablet, desktop or person."))?
                .to_string(),
        ),
        "reload" => Tool::Reload,
        "snapshot" => Tool::Snapshot,
        "screenshot" => Tool::Screenshot,
        "proof" => Tool::Proof(match arguments.get("size") {
            None | Some(Value::Null) => None,
            Some(size) => Some(
                size.as_str()
                    .filter(|size| agent_size(size, None).is_some())
                    .ok_or_else(|| invalid("“size” is phone, tablet, desktop or person."))?
                    .to_string(),
            ),
        }),
        "click" => Tool::Click(reference("ref")?),
        "hover" => Tool::Hover(reference("ref")?),
        "select" => {
            let option = text("option")
                .filter(|option| option.chars().count() <= OPTION_LIMIT && !option.contains('\0'))
                .ok_or_else(|| invalid("Give the option's label or value, at most 200 characters."))?;
            Tool::Select {
                target: reference("ref")?,
                option: option.to_string(),
            }
        }
        "drag" => {
            let (target, onto) = (reference("ref")?, reference("to")?);
            if target == onto {
                return Err(invalid("Give two refs: the element to drag, and where to drop it."));
            }
            Tool::Drag { target, onto }
        }
        "type" => {
            let words = text("text")
                .filter(|words| words.chars().count() <= TYPE_LIMIT && !words.contains('\0'))
                .ok_or_else(|| invalid("Give the text to type, at most 2,000 characters."))?;
            if looks_like_a_card(words) {
                return Err(Failure::new(
                    "browserSecretField",
                    "Vix Code never types what looks like a payment card number.",
                ));
            }
            let submit = match arguments.get("submit") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(submit)) => *submit,
                Some(_) => return Err(invalid("“submit” is true or false.")),
            };
            Tool::Type {
                target: reference("ref")?,
                text: words.to_string(),
                submit,
            }
        }
        "press" => Tool::Press(
            text("key")
                .filter(|key| KEYS.contains(key))
                .ok_or_else(|| {
                    invalid("Press one of: Enter, Tab, Escape, Backspace, Delete, Space, the arrows, Home, End, PageUp, PageDown.")
                })?
                .to_string(),
        ),
        "scroll" => {
            let direction = match arguments.get("direction") {
                None | Some(Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_str()
                        .filter(|d| ["up", "down", "left", "right"].contains(d))
                        .ok_or_else(|| invalid("“direction” is up, down, left or right."))?
                        .to_string(),
                ),
            };
            let target = optional_ref("ref")?;
            if direction.is_none() && target.is_none() {
                return Err(invalid("Give a direction, or an element's ref to scroll to."));
            }
            Tool::Scroll {
                direction,
                amount: integer("amount", 1..=10)?.unwrap_or(1) as u8,
                target,
            }
        }
        "console" => {
            let levels = match arguments.get("levels") {
                None | Some(Value::Null) => Vec::new(),
                Some(Value::Array(items)) if items.len() <= LEVELS.len() => items
                    .iter()
                    .map(|item| item.as_str().filter(|level| LEVELS.contains(level)).map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(|| invalid("“levels” lists log, info, warn, error, debug or dialog."))?,
                Some(_) => return Err(invalid("“levels” lists log, info, warn, error, debug or dialog.")),
            };
            Tool::Console {
                after: integer("after", 0..=u64::from(u32::MAX))?.unwrap_or(0),
                levels,
            }
        }
        "wait" => {
            let value = || {
                text("value")
                    .filter(|value| !value.is_empty() && value.chars().count() <= 200)
                    .map(str::to_owned)
                    .ok_or_else(|| invalid("Give what to wait for, at most 200 characters."))
            };
            match text("for") {
                Some("text") => Tool::Wait(Wait::Text(value()?)),
                Some("url") => Tool::Wait(Wait::Url(value()?)),
                Some("time") => Tool::Wait(Wait::Time(
                    integer("ms", 100..=10_000)?.ok_or_else(|| invalid("Give “ms”, from 100 to 10000."))?,
                )),
                _ => return Err(invalid("“for” is text, url or time.")),
            }
        }
        _ => unreachable!(),
    };
    Ok(Call {
        thread,
        tool,
        origins: Origins::parse(object.get("origins"))?,
    })
}

/// Thirteen to nineteen digits (spaces and dashes between) that pass the Luhn check: a payment card number, which an
/// agent never types, into any field.
pub(crate) fn looks_like_a_card(text: &str) -> bool {
    let mut run: Vec<u32> = Vec::new();
    let check = |digits: &[u32]| {
        (13..=19).contains(&digits.len())
            && digits
                .iter()
                .rev()
                .enumerate()
                .map(|(i, &d)| {
                    if i % 2 == 1 {
                        let d = d * 2;
                        if d > 9 {
                            d - 9
                        } else {
                            d
                        }
                    } else {
                        d
                    }
                })
                .sum::<u32>()
                % 10
                == 0
    };
    for c in text.chars() {
        if let Some(d) = c.to_digit(10) {
            run.push(d);
        } else if c != ' ' && c != '-' {
            if check(&run) {
                return true;
            }
            run.clear();
        }
    }
    check(&run)
}

/// The page's words in a snapshot's tree: each line cleaned of control and invisible characters (its indentation
/// kept), at most `SNAPSHOT_LINES` lines and `SNAPSHOT_CHARS` characters. True when anything was left out.
pub(crate) fn clean_tree(text: &str) -> (String, bool) {
    let mut out = String::new();
    let mut truncated = false;
    for (index, raw) in text.lines().enumerate() {
        if index >= SNAPSHOT_LINES {
            truncated = true;
            break;
        }
        let indent = raw.len() - raw.trim_start_matches(' ').len();
        let Some(words) = line(Some(&Value::String(raw.to_string())), 400) else {
            continue;
        };
        let next = format!("{}{words}\n", " ".repeat(indent.min(40)));
        if out.len() + next.len() > SNAPSHOT_CHARS {
            truncated = true;
            break;
        }
        out.push_str(&next);
    }
    (out, truncated)
}

/// The snapshot script's answer (Vix Code's own script, but every string in it is the page's): refused past
/// `SNAPSHOT_RAW`; the tree cleaned and bounded, the ref count kept as a number.
pub(crate) fn clean_snapshot(raw: &str) -> Option<(String, u64, bool)> {
    if raw.len() > SNAPSHOT_RAW {
        return None;
    }
    let value: Value = serde_json::from_str(raw).ok()?;
    let (text, cut) = clean_tree(value.get("text")?.as_str()?);
    let refs = value.get("refs").and_then(Value::as_u64).unwrap_or(0).min(100_000);
    let truncated = cut || value.get("truncated").and_then(Value::as_bool).unwrap_or(false);
    Some((text, refs, truncated))
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct ConsoleEntry {
    pub(crate) seq: u64,
    pub(crate) level: String,
    pub(crate) text: String,
    pub(crate) at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct ConsoleRead {
    pub(crate) entries: Vec<ConsoleEntry>,
    pub(crate) next: u64,
    pub(crate) dropped: u64,
}

/// The console recorder's answer. It runs in the page's own world, so the page can write anything here: refused past
/// `CONSOLE_RAW`, entries kept only with a number, a listed level and words (one line, `CONSOLE_TEXT` characters),
/// only those after `after` and of `levels` (all when empty), the newest `limit`.
pub(crate) fn clean_console(raw: &str, after: u64, levels: &[String], limit: usize) -> Option<ConsoleRead> {
    if raw.len() > CONSOLE_RAW {
        return None;
    }
    let value: Value = serde_json::from_str(raw).ok()?;
    let mut entries: Vec<ConsoleEntry> = value
        .get("entries")?
        .as_array()?
        .iter()
        .filter_map(|entry| {
            let level = entry.get("level")?.as_str().filter(|level| LEVELS.contains(level))?;
            Some(ConsoleEntry {
                seq: entry.get("seq")?.as_u64()?,
                level: level.to_string(),
                text: line(entry.get("text"), CONSOLE_TEXT)?,
                at: entry
                    .get("at")
                    .and_then(Value::as_f64)
                    .filter(|n| n.is_finite() && *n >= 0.0)
                    .unwrap_or(0.0) as u64,
            })
        })
        .filter(|entry| entry.seq > after && (levels.is_empty() || levels.contains(&entry.level)))
        .collect();
    entries.sort_by_key(|entry| entry.seq);
    entries.dedup_by_key(|entry| entry.seq);
    let skip = entries.len().saturating_sub(limit.min(CONSOLE_ENTRIES));
    let entries = entries.split_off(skip);
    let next = value
        .get("next")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .max(entries.last().map_or(0, |e| e.seq));
    Some(ConsoleRead {
        entries,
        next,
        dropped: value.get("dropped").and_then(Value::as_u64).unwrap_or(0),
    })
}

/// What Vix Code's own look at a finished app's page found (`browser.rs` › `browser_check_page`).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct PageCheck {
    /// The page loaded. Without it, nothing is known of the rest.
    pub(crate) opened: bool,
    /// Nothing is on it: no words, nothing drawn.
    pub(crate) blank: bool,
    /// The first errors it had, each once: its console's, and what it asked its own server for and didn't get.
    pub(crate) errors: Vec<String>,
    /// How its pages fit a phone; None when that wasn't measured.
    pub(crate) phone: Option<PhoneCheck>,
}

/// The app's pages measured at a phone's width, and those that scroll sideways there.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(crate) struct PhoneCheck {
    pub(crate) pages: usize,
    pub(crate) wide: Vec<WidePage>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct WidePage {
    /// Its address in the app: `/budget`.
    pub(crate) page: String,
    /// How many points too wide.
    pub(crate) by: u64,
    /// The element that reaches out furthest: `table.budget`; empty when none was found.
    pub(crate) widest: String,
}

impl PhoneCheck {
    /// What a page at a phone's width answered (`browser_page.js` › `viewport`). False when it isn't that wide: a window
    /// that couldn't be made so small says nothing about a phone.
    pub(crate) fn measured(&mut self, url: &Url, seen: &Value) -> bool {
        if seen["width"].as_f64().is_none_or(|width| width < 1.0 || width > 480.0) {
            return false;
        }
        self.pages += 1;
        if let Some(by) = seen["sideways"].as_u64().filter(|by| *by > 0) {
            let widest = line(seen.get("widest"), 60).unwrap_or_default();
            let mut page = url.path().to_string();
            if let Some(place) = url.fragment().filter(|place| place.starts_with('/')) {
                page.push('#');
                page.push_str(place);
            }
            self.wide.push(WidePage {
                page: line(Some(&Value::String(page)), 120).unwrap_or_default(),
                by,
                widest,
            });
        }
        true
    }
}

/// The app's pages among a page's links that weren't seen yet. One of many alike (`/guests/12`) stands for the others, and
/// neither a file nor an address that signs out, deletes, cancels or resets is opened.
pub(crate) fn new_pages(links: &Value, origin: &str, seen: &mut std::collections::HashSet<String>) -> Vec<Url> {
    let alike = |part: &str| {
        let id = part.len() >= 8 && part.contains(|c: char| c.is_ascii_digit()) && part.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
        if id || (!part.is_empty() && part.chars().all(|c| c.is_ascii_digit())) {
            "*".to_string()
        } else {
            part.to_lowercase()
        }
    };
    let acts = [
        "logout",
        "log-out",
        "signout",
        "sign-out",
        "delete",
        "remove",
        "unsubscribe",
        "cancel",
        "reset",
    ];
    let links = links.as_array().into_iter().flatten().filter_map(Value::as_str);
    links
        .filter_map(|link| Url::parse(link).ok())
        .filter(|url| origin_of(url) == origin)
        .filter(|url| {
            let place = format!("{}/{}", url.path(), url.fragment().unwrap_or_default());
            let key = place
                .split('/')
                .filter(|part| !part.is_empty())
                .map(alike)
                .collect::<Vec<_>>()
                .join("/");
            let file = url
                .path()
                .rsplit('/')
                .next()
                .and_then(|name| name.rsplit_once('.'))
                .is_some_and(|(_, kind)| !kind.starts_with("htm"));
            !file && !acts.iter().any(|word| key.contains(word)) && seen.insert(key)
        })
        .collect()
}

/// The most errors a look at a page tells of, and how much of each.
const PAGE_ERRORS: usize = 5;
const PAGE_ERROR_TEXT: usize = 300;

/// The first errors among the console's lines (cleaned already), each once: what broke first is most often why. React
/// writes its development hints there as errors too (a missing `key`, an attribute's name): the page works all the same,
/// and what breaks it is thrown, which is another line.
pub(crate) fn page_errors(entries: &[ConsoleEntry]) -> Vec<String> {
    let hint = |text: &str| text.starts_with("Warning: ") || text.contains("https://react.dev/link/");
    let mut errors: Vec<String> = Vec::new();
    for entry in entries.iter().filter(|entry| entry.level == "error" && !hint(&entry.text)) {
        let text: String = entry.text.chars().take(PAGE_ERROR_TEXT).collect();
        if errors.len() < PAGE_ERRORS && !errors.contains(&text) {
            errors.push(text);
        }
    }
    errors
}

/// A page title, one bounded line.
pub(crate) fn title(text: &str) -> String {
    line(Some(&Value::String(text.to_string())), TITLE_LIMIT).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_too_wide_for_a_phone_is_named_with_by_how_much() {
        let mut phone = PhoneCheck::default();
        let url = |text: &str| Url::parse(text).unwrap();
        assert!(phone.measured(
            &url("http://127.0.0.1:41000/"),
            &json!({ "width": 390, "sideways": 0, "widest": "" })
        ));
        assert!(phone.measured(
            &url("http://127.0.0.1:41000/budget?month=1#top"),
            &json!({ "width": 390, "sideways": 193, "widest": "table.budget\u{202e}" })
        ));
        assert!(phone.measured(&url("http://127.0.0.1:41000/#/guests"), &json!({ "width": 390, "sideways": 12 })));
        // The window stayed wide, or nothing answered: that is no measure of a phone.
        assert!(!phone.measured(&url("http://127.0.0.1:41000/a"), &json!({ "width": 1200, "sideways": 0 })));
        assert!(!phone.measured(&url("http://127.0.0.1:41000/a"), &json!({})));
        let wide = |page: &str, by, widest: &str| WidePage {
            page: page.into(),
            by,
            widest: widest.into(),
        };
        assert_eq!(
            phone,
            PhoneCheck {
                pages: 3,
                wide: vec![wide("/budget", 193, "table.budget"), wide("/#/guests", 12, "")]
            }
        );
    }

    #[test]
    fn an_apps_own_pages_are_each_looked_at_once() {
        let origin = "http://127.0.0.1:41000";
        let mut seen = std::collections::HashSet::from([String::new()]);
        let links = |paths: &[&str]| Value::from(paths.iter().map(|path| format!("{origin}{path}")).collect::<Vec<_>>());
        let found = |links: &Value, seen: &mut _| {
            new_pages(links, origin, seen)
                .iter()
                .map(|url| url.as_str().replace(origin, ""))
                .collect::<Vec<_>>()
        };
        let first = links(&[
            "/",
            "/guests",
            "/guests/",
            "/Guests",
            "/guests/12",
            "/guests/13",
            "/tasks/3f2a9c1d-77",
            "/tasks/9b1c2d3e-01",
            "/#/budget",
            "/list.csv",
            "/logout",
            "/guests/12/delete",
            "/orders/12/cancel",
            "/demo/reset",
            "/index.html",
        ]);
        assert_eq!(
            found(&first, &mut seen),
            ["/guests", "/guests/12", "/tasks/3f2a9c1d-77", "/#/budget", "/index.html"]
        );
        assert!(found(&first, &mut seen).is_empty());
        assert!(found(
            &json!(["https://example.com/", "http://127.0.0.1:41001/x", "javascript:alert(1)", 7]),
            &mut seen
        )
        .is_empty());
    }

    /// What a look at a finished app's page answers: the first five errors, each once, cleaned and cut.
    #[test]
    fn a_pages_errors_are_few_short_and_clean() {
        let entry = |seq: u64, level: &str, text: &str| json!({ "seq": seq, "level": level, "text": text, "at": 1 });
        let long = "x".repeat(900);
        let raw = json!({ "next": 9, "dropped": 0, "entries": [
            entry(1, "log", "ready"),
            entry(1, "error", "Warning: Each child in a list should have a unique \"key\" prop."),
            entry(1, "error", "Each child in a list should have a unique \"key\" prop. See https://react.dev/link/warning-keys for more information."),
            entry(2, "error", "Boom\u{1b}[31m \u{202e}now"),
            entry(3, "error", "Boom\u{1b}[31m \u{202e}now"),
            entry(4, "warn", "careful"),
            entry(5, "error", &long),
            entry(6, "error", "/api was answered with 500"),
            entry(7, "error", "four"),
            entry(8, "error", "five"),
            entry(9, "error", "six"),
        ]});
        let read = clean_console(&raw.to_string(), 0, &["error".into()], CONSOLE_ENTRIES).unwrap();
        let errors = page_errors(&read.entries);
        assert_eq!(errors.len(), 5);
        assert!(
            errors[0].starts_with("Boom") && !errors[0].contains(['\u{1b}', '\u{202e}']),
            "{errors:?}"
        );
        assert_eq!(errors[1].chars().count(), 300);
        assert_eq!(errors[2..], ["/api was answered with 500", "four", "five"]);
        let sent = serde_json::to_value(PageCheck {
            opened: true,
            blank: false,
            errors: vec!["a".into()],
            phone: Some(PhoneCheck {
                pages: 2,
                wide: vec![WidePage {
                    page: "/a".into(),
                    by: 9,
                    widest: "p".into(),
                }],
            }),
        })
        .unwrap();
        let phone = json!({ "pages": 2, "wide": [{ "page": "/a", "by": 9, "widest": "p" }] });
        assert_eq!(sent, json!({ "opened": true, "blank": false, "errors": ["a"], "phone": phone }));
    }
    use serde_json::json;

    fn own() -> Vec<Url> {
        vec![Url::parse("http://localhost:1420").unwrap()]
    }

    #[test]
    fn an_agent_uses_only_pages_it_could_open_itself() {
        let own = [Url::parse("http://localhost:1420/").unwrap()];
        let listed = Origins::Listed(["https://example.com".to_string()].into());
        let page = |address: &str, origins: &Origins| agent_page(&Url::parse(address).unwrap(), &own, origins);
        assert_eq!(page("http://127.0.0.1:41000/a?b#c", &listed).unwrap(), "http://127.0.0.1:41000");
        assert_eq!(page("https://example.com/x", &listed).unwrap(), "https://example.com");
        assert_eq!(page("blob:https://example.com/1", &listed).unwrap(), "https://example.com");
        assert_eq!(page("about:blank", &listed).unwrap(), "null");
        assert!(page("https://mail.example.org/inbox", &Origins::Any).is_ok());
        for (address, origins) in [
            ("https://mail.example.org/inbox/secret", &listed),
            ("blob:https://mail.example.org/1", &listed),
            ("https://login.vixentio.ai/", &Origins::Any),
            ("https://app.vixentio.ai/login", &Origins::Any),
            ("http://localhost:1420/", &Origins::Any),
            ("file:///etc/hosts", &Origins::Any),
        ] {
            let refusal = page(address, origins).unwrap_err();
            assert_eq!(refusal.reason, "browserNotAllowed", "{address}");
            assert!(
                !refusal.message.contains("mail") && !refusal.message.contains("inbox"),
                "{}",
                refusal.message
            );
        }
    }

    #[test]
    fn typed_addresses_become_web_addresses_or_are_refused() {
        for (typed, expected) in [
            ("localhost:5173", "http://localhost:5173/"),
            ("127.0.0.1:3000/app?x=1", "http://127.0.0.1:3000/app?x=1"),
            ("example.com", "https://example.com/"),
            ("  staging.example.test/sign-in  ", "https://staging.example.test/sign-in"),
            ("http://example.com/a#b", "http://example.com/a#b"),
            ("https://LOCALHOST:8443/", "https://localhost:8443/"),
        ] {
            assert_eq!(typed_address(typed, &own()).unwrap().as_str(), expected, "{typed}");
        }
        for typed in [
            "",
            "   ",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<b>x</b>",
            "tauri://localhost/",
            "ipc://localhost/terminal_open",
            "http://tauri.localhost/",
            "http://ipc.localhost/x",
            "asset://localhost/x",
            "http://localhost:1420/",
            "localhost:1420",
            "http://127.0.0.1:1420/",
            "vixentio://auth",
            "ftp://example.com/",
            "http://user:secret@example.com/",
            "https://user@example.com/",
            "two words.com",
            "example.com/\u{0}",
            &format!("example.com/{}", "a".repeat(ADDRESS_LIMIT)),
        ] {
            assert_eq!(
                typed_address(typed, &own()).unwrap_err().reason,
                "browserAddressRefused",
                "{typed:.60}"
            );
        }
    }

    #[test]
    fn a_person_browses_the_web_but_never_the_apps_own_pages_or_files() {
        let allowed = |url: &str| navigation_allowed(&Url::parse(url).unwrap(), &own(), None);
        for ok in [
            "https://example.com/",
            "http://127.0.0.1:41000/",
            "about:blank",
            "about:srcdoc",
            "blob:https://example.com/6f1c8a2e-0000-4000-8000-000000000000",
            "https://login.vixentio.ai/",
        ] {
            assert!(allowed(ok), "{ok}");
        }
        for refused in [
            "file:///Users/someone/.ssh/id_ed25519",
            "data:text/html,<script>1</script>",
            "javascript:alert(1)",
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "https://tauri.localhost/",
            "http://ipc.localhost/terminal_open",
            "asset://localhost/etc/passwd",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/",
            "blob:tauri://localhost/6f1c8a2e-0000-4000-8000-000000000000",
            "about:config",
            "vixentio://auth",
            "x-apple.systempreferences:com.apple.preference.security",
            "http://user:pw@example.com/",
        ] {
            assert!(!allowed(refused), "{refused}");
        }
    }

    #[test]
    fn while_an_agent_drives_only_allowed_origins_and_this_computer_load() {
        let listed = Origins::Listed(["https://example.com".to_string()].into());
        let allowed = |url: &str, origins: &Origins| navigation_allowed(&Url::parse(url).unwrap(), &own(), Some(origins));
        for ok in [
            "http://localhost:5173/",
            "http://127.0.0.1:41000/x",
            "http://127.9.9.9:80/",
            "http://[::1]:3000/",
            "https://example.com/a",
            "about:blank",
        ] {
            assert!(allowed(ok, &listed), "{ok}");
        }
        for refused in [
            "https://other.example/",
            "http://example.com/",
            "https://example.com:8443/",
            "https://sub.example.com/",
            "file:///etc/hosts",
            "http://localhost:1420/",
        ] {
            assert!(!allowed(refused, &listed), "{refused}");
        }
        assert!(allowed("https://anything.example/", &Origins::Any));
        assert!(!allowed("file:///etc/hosts", &Origins::Any));
        assert!(!allowed("http://tauri.localhost/", &Origins::Any));
    }

    #[test]
    fn an_agent_never_opens_vixentios_sign_in_pages_or_other_schemes() {
        for url in [
            "https://login.vixentio.ai/",
            "https://login.vixentio.ai/auth/v1/authorize?provider=google",
            "https://vixentio.ai/auth/confirm?token_hash=x",
            "https://www.vixentio.ai/sign-in",
            "https://app.vixentio.ai/login",
            "https://app.vixentio.ai/Account/settings",
        ] {
            let failure = agent_address(url, &own(), &Origins::Any).unwrap_err();
            assert_eq!(failure.reason, "browserRefused", "{url}");
            assert!(failure.message.contains("sign-in"), "{url}");
        }
        assert!(agent_address("https://vixentio.ai/pricing", &own(), &Origins::Any).is_ok());
        assert!(agent_address("https://vixentio.ai/authors", &own(), &Origins::Any).is_ok());
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "about:blank",
            "localhost:3000",
            "http://u:p@localhost:3000/",
            "http://localhost:1420/",
        ] {
            assert_eq!(
                agent_address(url, &own(), &Origins::Any).unwrap_err().reason,
                "browserRefused",
                "{url}"
            );
        }
        let failure = agent_address("https://example.com/", &own(), &Origins::Listed(BTreeSet::new())).unwrap_err();
        assert_eq!(failure.reason, "browserNotAllowed");
        assert!(failure.message.contains("https://example.com"));
        assert!(agent_address("http://localhost:5173/", &own(), &Origins::Listed(BTreeSet::new())).is_ok());
    }

    #[test]
    fn the_engines_origins_are_any_or_plain_origins() {
        assert_eq!(Origins::parse(Some(&json!("any"))).unwrap(), Origins::Any);
        assert_eq!(
            Origins::parse(Some(&json!([
                "https://Example.com",
                "http://staging.example.test:8080/",
                "https://a.test:443"
            ])))
            .unwrap(),
            Origins::Listed(
                ["https://example.com", "http://staging.example.test:8080", "https://a.test"]
                    .map(String::from)
                    .into()
            )
        );
        for bad in [
            json!(null),
            json!("all"),
            json!(["https://example.com/path"]),
            json!(["https://example.com/?q"]),
            json!(["file:///"]),
            json!(["https://u@example.com"]),
            json!([7]),
            json!((0..=ORIGINS_LIMIT).map(|i| format!("https://h{i}.test")).collect::<Vec<_>>()),
        ] {
            assert!(Origins::parse(Some(&bad)).is_err(), "{bad}");
        }
        assert!(Origins::parse(None).is_err());
    }

    fn call(tool: &str, arguments: Value) -> Result<Call, Failure> {
        parse_call(&json!({"thread": "6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f", "tool": tool, "arguments": arguments, "origins": "any"}))
    }

    #[test]
    fn agent_calls_take_only_their_listed_bounded_arguments() {
        assert_eq!(call("click", json!({"ref": "e12"})).unwrap().tool, Tool::Click("e12".into()));
        assert_eq!(
            call("type", json!({"ref": "e3", "text": "hello", "submit": true})).unwrap().tool,
            Tool::Type {
                target: "e3".into(),
                text: "hello".into(),
                submit: true
            }
        );
        assert_eq!(call("press", json!({"key": "Enter"})).unwrap().tool, Tool::Press("Enter".into()));
        assert_eq!(
            call("scroll", json!({"direction": "down"})).unwrap().tool,
            Tool::Scroll {
                direction: Some("down".into()),
                amount: 1,
                target: None
            }
        );
        assert_eq!(
            call("wait", json!({"for": "time", "ms": 500})).unwrap().tool,
            Tool::Wait(Wait::Time(500))
        );
        assert_eq!(
            call("wait", json!({"for": "text", "value": "Saved"})).unwrap().tool,
            Tool::Wait(Wait::Text("Saved".into()))
        );
        assert_eq!(
            call("console", json!({"after": 4, "levels": ["error", "dialog"]})).unwrap().tool,
            Tool::Console {
                after: 4,
                levels: vec!["error".into(), "dialog".into()]
            }
        );
        assert_eq!(call("snapshot", json!({})).unwrap().tool, Tool::Snapshot);
        assert_eq!(call("start_server", json!({})).unwrap().tool, Tool::StartServer);
        assert_eq!(call("open", json!({})).unwrap().tool, Tool::Open(None));
        assert_eq!(
            call("open", json!({"url": "http://localhost:3000"})).unwrap().tool,
            Tool::Open(Some("http://localhost:3000".into()))
        );
        assert_eq!(call("forward", Value::Null).unwrap().tool, Tool::Forward);
        assert_eq!(call("tabs", json!({})).unwrap().tool, Tool::Tabs);
        assert_eq!(call("switch_tab", json!({"tab": 7})).unwrap().tool, Tool::SwitchTab(7));
        assert_eq!(call("close_tab", json!({"tab": 7})).unwrap().tool, Tool::CloseTab(7));
        assert_eq!(
            call("page_size", json!({"size": "phone"})).unwrap().tool,
            Tool::PageSize("phone".into())
        );
        assert_eq!(call("hover", json!({"ref": "e2"})).unwrap().tool, Tool::Hover("e2".into()));
        assert_eq!(
            call("select", json!({"ref": "e2", "option": "Türkiye"})).unwrap().tool,
            Tool::Select {
                target: "e2".into(),
                option: "Türkiye".into()
            }
        );
        assert_eq!(
            call("drag", json!({"ref": "e2", "to": "e5"})).unwrap().tool,
            Tool::Drag {
                target: "e2".into(),
                onto: "e5".into()
            }
        );
        for tool in [Tool::StartServer, Tool::Open(None)] {
            assert!(tool.starts_server());
        }
        assert!(!Tool::Open(Some("http://localhost/".into())).starts_server());
        assert_eq!(call("screenshot", Value::Null).unwrap().tool, Tool::Screenshot);
        assert_eq!(call("proof", json!({})).unwrap().tool, Tool::Proof(None));
        assert_eq!(
            call("proof", json!({"size": "tablet"})).unwrap().tool,
            Tool::Proof(Some("tablet".into()))
        );
        for (tool, arguments) in [
            ("evaluate", json!({"expression": "document.cookie"})),
            ("eval", json!({})),
            ("", json!({})),
            ("click", json!({"ref": "e12", "x": 1})),
            ("click", json!({"ref": "12"})),
            ("click", json!({"ref": "e123456"})),
            ("click", json!({"ref": "#save"})),
            ("snapshot", json!({"selector": "body"})),
            ("type", json!({"ref": "e1", "text": "x".repeat(TYPE_LIMIT + 1)})),
            ("type", json!({"ref": "e1", "text": "a\u{0}b"})),
            ("type", json!({"ref": "e1", "text": "x", "submit": "yes"})),
            ("press", json!({"key": "Meta"})),
            ("press", json!({"key": "Control+A"})),
            ("scroll", json!({})),
            ("scroll", json!({"direction": "sideways"})),
            ("scroll", json!({"direction": "down", "amount": 11})),
            ("wait", json!({"for": "time", "ms": 60_000})),
            ("wait", json!({"for": "text"})),
            ("wait", json!({"for": "forever"})),
            ("console", json!({"levels": ["secret"]})),
            ("navigate", json!({})),
            ("open", json!({"url": ""})),
            ("start_server", json!({"command": "npm run dev"})),
            ("select", json!({"ref": "e1"})),
            ("select", json!({"ref": "e1", "option": "x".repeat(OPTION_LIMIT + 1)})),
            ("drag", json!({"ref": "e1", "to": "e1"})),
            ("drag", json!({"ref": "e1"})),
            ("switch_tab", json!({})),
            ("close_tab", json!({"tab": "2"})),
            ("page_size", json!({"size": "390"})),
            ("proof", json!({"size": "390"})),
            ("proof", json!({"size": 390})),
            // What it shows stays in the engine, and it's always the page the agent is on.
            ("proof", json!({"shows": "The form"})),
            ("proof", json!({"url": "http://localhost:3000"})),
            ("proof", json!({"tab": 2})),
            ("upload", json!({"ref": "e1"})),
            ("open", json!({"url": "x".repeat(ADDRESS_LIMIT + 1)})),
        ] {
            assert!(call(tool, arguments.clone()).is_err(), "{tool} {arguments}");
        }
        assert!(parse_call(&json!({"tool": "snapshot", "origins": "any"})).is_err());
        assert!(parse_call(&json!({"thread": "x", "tool": "snapshot", "origins": "any"})).is_err());
        assert!(parse_call(&json!({"thread": "6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0f", "tool": "snapshot"})).is_err());
    }

    #[test]
    fn proof_is_of_the_lanes_own_app_only() {
        let own = |url: &str, port| is_lanes_app(&Url::parse(url).unwrap(), port);
        for url in ["http://127.0.0.1:41000/", "http://localhost:41000/pricing?x=1#/a"] {
            assert!(own(url, Some(41000)), "{url}");
            assert!(!own(url, None) && !own(url, Some(41010)), "{url}");
        }
        for url in [
            "https://localhost:41000/",
            "http://localhost/",
            "http://localhost.example.com:41000/",
            "http://192.168.1.4:41000/",
            "https://example.com/",
            "about:blank",
        ] {
            assert!(!own(url, Some(41000)), "{url}");
        }
    }

    #[test]
    fn card_numbers_are_never_typed() {
        for card in [
            "4242 4242 4242 4242",
            "4111-1111-1111-1111",
            "my card is 5555555555554444 thanks",
            "378282246310005",
        ] {
            assert!(looks_like_a_card(card), "{card}");
            assert_eq!(
                call("type", json!({"ref": "e1", "text": card})).unwrap_err().reason,
                "browserSecretField"
            );
        }
        for fine in ["4242 4242 4242 4241", "order 12345", "2026-12-20", "call 555 123 4567", ""] {
            assert!(!looks_like_a_card(fine), "{fine}");
        }
    }

    #[test]
    fn snapshots_are_cleaned_and_bounded() {
        let raw = json!({"text": "- heading \"Hi\u{202E}\" [level=1]\n  - button \"Save\u{0}\" [ref=e1]\n", "refs": 1, "truncated": false})
            .to_string();
        let (text, refs, truncated) = clean_snapshot(&raw).unwrap();
        assert_eq!(text, "- heading \"Hi\" [level=1]\n  - button \"Save\" [ref=e1]\n");
        assert_eq!((refs, truncated), (1, false));
        let many = (0..SNAPSHOT_LINES + 5)
            .map(|i| format!("- text \"{i}\""))
            .collect::<Vec<_>>()
            .join("\n");
        let (text, _, truncated) = clean_snapshot(&json!({"text": many, "refs": 0}).to_string()).unwrap();
        assert!(truncated && text.lines().count() == SNAPSHOT_LINES);
        let long = (0..200)
            .map(|_| format!("- text \"{}\"", "w".repeat(300)))
            .collect::<Vec<_>>()
            .join("\n");
        let (text, _, truncated) = clean_snapshot(&json!({"text": long, "refs": 0}).to_string()).unwrap();
        assert!(truncated && text.len() <= SNAPSHOT_CHARS);
        assert!(clean_snapshot(&"x".repeat(SNAPSHOT_RAW + 1)).is_none());
        assert!(clean_snapshot("[]").is_none());
        assert!(clean_snapshot(r#"{"text": 7}"#).is_none());
    }

    #[test]
    fn console_lines_are_the_pages_words_kept_bounded() {
        let raw = json!({
            "entries": [
                {"seq": 1, "level": "log", "text": "booted", "at": 1766250000000u64},
                {"seq": 2, "level": "error", "text": format!("TypeError: x\n at y {}", "z".repeat(900)), "at": 1766250000001u64},
                {"seq": 3, "level": "evil", "text": "nope", "at": 1},
                {"seq": "4", "level": "log", "text": "nope", "at": 1},
                {"seq": 5, "level": "dialog", "text": "alert: hi\u{202E}", "at": -3},
                {"seq": 6, "level": "warn", "text": "", "at": 1},
            ],
            "next": 6, "dropped": 2,
        })
        .to_string();
        let read = clean_console(&raw, 0, &[], 200).unwrap();
        assert_eq!(read.entries.iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 2, 5]);
        assert_eq!(read.entries[1].text.chars().count(), CONSOLE_TEXT);
        assert!(!read.entries[1].text.contains('\n'));
        assert_eq!(read.entries[2].text, "alert: hi");
        assert_eq!((read.next, read.dropped), (6, 2));
        let errors = clean_console(&raw, 1, &["error".into()], 200).unwrap();
        assert_eq!(errors.entries.iter().map(|e| e.seq).collect::<Vec<_>>(), [2]);
        let newest = clean_console(&raw, 0, &[], 1).unwrap();
        assert_eq!(newest.entries.iter().map(|e| e.seq).collect::<Vec<_>>(), [5]);
        assert!(clean_console(&"x".repeat(CONSOLE_RAW + 1), 0, &[], 10).is_none());
        assert!(clean_console("null", 0, &[], 10).is_none());
    }

    #[test]
    fn actions_are_rusts_words_never_the_pages() {
        assert_eq!(Tool::Click("e4".into()).action(), "Clicked e4");
        assert_eq!(
            Tool::Type {
                target: "e2".into(),
                text: "secret words".into(),
                submit: false
            }
            .action(),
            "Typed into e2"
        );
        assert!(!Tool::Navigate("https://evil.test/".into()).action().contains("evil"));
        assert_eq!(title(" A\n title\u{200B} "), "A title");
    }
    #[test]
    fn the_agent_reads_its_lanes_dev_server_and_how_vix_code_starts_it() {
        assert_eq!(
            dev_server(41010, "running"),
            json!({ "address": "http://127.0.0.1:41010/", "state": "running" })
        );
        let starting = dev_server(41010, "starting");
        assert_eq!(starting["state"], "starting");
        assert!(starting["note"].as_str().unwrap().contains("vixentio_web_start_server"));
        for word in ["stopped", "anything"] {
            let stopped = dev_server(41010, word);
            assert_eq!(stopped["address"], "http://127.0.0.1:41010/");
            assert_eq!(stopped["state"], "stopped");
            let note = stopped["note"].as_str().unwrap();
            assert!(note.contains("Don't start one from the shell"), "{note}");
            assert!(note.contains("vixentio_web_start_server"), "{note}");
            // The engine passes notes of up to 300 characters on to the model.
            assert!(note.chars().count() <= 300, "{}", note.chars().count());
        }
        // One the person stopped: who did, and no invitation to start it.
        let theirs = dev_server(41010, "stoppedByPerson");
        assert_eq!(theirs["state"], "stopped");
        let note = theirs["note"].as_str().unwrap();
        assert!(
            note.starts_with("The person stopped") && !note.contains("vixentio_web") && !note.contains("again"),
            "{note}"
        );
        assert!(note.chars().count() <= 300);
        let failed = started_server(41010, "stopped", &["error: no such module".into()]);
        assert_eq!(failed["output"], json!(["error: no such module"]));
        assert!(failed["note"].as_str().unwrap().contains("last lines") && failed["note"].as_str().unwrap().len() <= 300);
        assert_eq!(started_server(41010, "running", &["old".into()]), dev_server(41010, "running"));
        assert_eq!(server_note("running"), None);
        assert_eq!(server_note("stopped"), dev_server(41010, "stopped")["note"].as_str());
        assert_eq!(server_note("stoppedByPerson"), Some(SERVER_STOPPED));
    }

    #[test]
    fn a_typed_width_is_bounded_and_the_agents_sizes_keep_their_heights() {
        assert_eq!(width_size(390, 500.0), page_size("phone"));
        assert_eq!(width_size(820, 500.0), page_size("tablet"));
        assert_eq!(width_size(1280, 500.0), page_size("desktop"));
        // The person's own size, in whole points and never past a window's; a desktop's before they had a page.
        assert_eq!(agent_size("person", Some((1043.6, 733.2))), Some((1044.0, 733.0)));
        assert_eq!(agent_size("person", Some((200.0, 9000.0))), Some((360.0, 2560.0)));
        assert_eq!(agent_size("person", None), page_size("desktop"));
        assert_eq!(agent_size("phone", Some((1043.6, 733.2))), page_size("phone"));
        assert_eq!(agent_size("wide", Some((1043.6, 733.2))), None);
        assert_eq!(width_size(600, 500.0), Some((600.0, 500.0)));
        assert_eq!(
            (width_size(360, 1.0), width_size(2560, 1.0)),
            (Some((360.0, 1.0)), Some((2560.0, 1.0)))
        );
        for wrong in [0, 359, 2561, u32::MAX] {
            assert_eq!(width_size(wrong, 500.0), None);
        }
    }
}
