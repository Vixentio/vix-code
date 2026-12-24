//! Links that open a place in Vix Code (docs/links.md): `vixentio-code://open/…`.
//!
//! Any web page, message or program can hand the app one, so a link only ever navigates. This file turns it into one
//! of six typed places or refuses it whole; the webview gets the place, never the link. Nothing here reaches the
//! engine, the account, the projects or the network, and the page still checks that the place is on this computer.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use uuid::Uuid;

use crate::publish::pull_request_url;

/// The longest link read at all: every character of a full text as a four-byte escape.
const MAX_LINK: usize = 64 * 1024;
/// Characters of a new request's text, as the page counts them (UTF-16).
const MAX_TEXT: usize = 4_000;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Link {
    Request {
        id: Uuid,
    },
    Goal {
        id: Uuid,
    },
    Project {
        id: Uuid,
    },
    Pull {
        url: String,
    },
    /// The team invitations addressed to whoever is signed in. The link says nothing about them.
    Invitations,
    New {
        text: String,
    },
}

/// The place a link names, or None: exact scheme, host and path, with no credentials, port, fragment or anything the
/// form doesn't have. Ids are the lowercase form Vix Code writes.
pub fn parse(scheme: &str, link: &str) -> Option<Link> {
    if link.len() > MAX_LINK || !link.bytes().all(|byte| byte.is_ascii_graphic()) {
        return None;
    }
    let place = link.strip_prefix(scheme)?.strip_prefix("://open/")?;
    if place == "invitations" {
        return Some(Link::Invitations);
    }
    if place == "new" {
        return Some(Link::New { text: String::new() });
    }
    if let Some(text) = place.strip_prefix("new?text=") {
        return Some(Link::New { text: words(text)? });
    }
    let (kind, rest) = place.split_once('/')?;
    if kind == "pull" {
        let (repository, number) = rest.rsplit_once('/')?;
        let url = format!("https://github.com/{repository}/pull/{number}");
        return pull_request_url(&url).is_ok().then_some(Link::Pull { url });
    }
    let id = Uuid::parse_str(rest).ok().filter(|id| id.to_string() == rest)?;
    match kind {
        "request" => Some(Link::Request { id }),
        "goal" => Some(Link::Goal { id }),
        "project" => Some(Link::Project { id }),
        _ => None,
    }
}

/// A percent-escaped text, without what a person couldn't see: control characters (line breaks and tabs stay) and the
/// invisible characters that reorder or hide words. Too long, or not UTF-8, is refused rather than cut.
fn words(escaped: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(escaped.len());
    let mut rest = escaped.bytes();
    while let Some(byte) = rest.next() {
        bytes.push(match byte {
            b'%' => {
                let digit = |byte: Option<u8>| (byte? as char).to_digit(16);
                (digit(rest.next())? * 16 + digit(rest.next())?) as u8
            }
            b'&' | b'#' => return None,
            plain => plain,
        });
    }
    let text: String = String::from_utf8(bytes)
        .ok()?
        .replace("\r\n", "\n")
        .chars()
        .filter(|&c| matches!(c, '\n' | '\t') || !(c.is_control() || hidden(c)))
        .collect();
    (text.encode_utf16().count() <= MAX_TEXT).then_some(text)
}

fn hidden(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{e0000}'..='\u{e0fff}')
}

/// What the page takes: this build's own scheme, for the links it copies, and the link waiting for it.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Taken {
    scheme: String,
    link: Option<Link>,
    /// A link came that Vix Code doesn't open.
    refused: bool,
}

/// The newest link, until the page takes it. One at most: links never queue up.
pub struct Links {
    scheme: String,
    waiting: Mutex<Option<Option<Link>>>,
}

impl Links {
    pub fn new(scheme: String) -> Self {
        Links {
            scheme,
            waiting: Mutex::new(None),
        }
    }

    fn receive(&self, links: &[String]) {
        let link = match links {
            [link] => parse(&self.scheme, link),
            _ => None,
        };
        *self.waiting.lock().unwrap() = Some(link);
    }

    /// The link among a launch's arguments, on the systems that pass it there: the only argument, in this scheme.
    fn argument(&self, arguments: &[String]) -> Option<String> {
        match arguments {
            [_, link] if link.starts_with(&format!("{}:", self.scheme)) => Some(link.clone()),
            _ => None,
        }
    }

    fn take(&self) -> Taken {
        let waiting = self.waiting.lock().unwrap().take();
        Taken {
            scheme: self.scheme.clone(),
            refused: waiting == Some(None),
            link: waiting.flatten(),
        }
    }
}

/// The scheme this build registers with the system: the one in its own configuration (`plugins.deep-link`, which the
/// bundler writes into the app), so what is registered and what is accepted can't differ.
pub fn scheme(config: &tauri::Config) -> String {
    config
        .plugins
        .0
        .get("deep-link")
        .and_then(|link| link["desktop"]["schemes"][0].as_str())
        .unwrap_or_default()
        .to_owned()
}

/// The system handed the app links: the window comes forward and the page is told to take what waits (never what it is).
pub fn opened(app: &AppHandle, links: &[String]) {
    let Some(store) = app.try_state::<Links>() else { return };
    store.receive(links);
    crate::tray::show_main(app);
    let _ = app.emit_to("main", "link://opened", ());
}

/// A launch, or a second one while the app runs: Windows and Linux pass the link as an argument.
pub fn launched(app: &AppHandle, arguments: &[String]) {
    if let Some(link) = app.try_state::<Links>().and_then(|links| links.argument(arguments)) {
        opened(app, &[link]);
    }
}

#[tauri::command]
pub fn link_take(links: State<'_, Links>) -> Taken {
    links.take()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const SCHEMES: [&str; 2] = ["vixentio-code", "vixentio-code-dev"];

    fn vectors() -> Value {
        serde_json::from_str(include_str!("../tests/links.json")).unwrap()
    }

    #[test]
    fn a_link_names_one_of_five_places() {
        for scheme in SCHEMES {
            for case in vectors()["opens"].as_array().unwrap() {
                let url = case["url"].as_str().unwrap().replace("SCHEME", scheme);
                assert_eq!(serde_json::to_value(parse(scheme, &url)).unwrap(), case["link"], "{url}");
            }
        }
    }

    #[test]
    fn anything_else_is_refused_whole() {
        for scheme in SCHEMES {
            for case in vectors()["refused"].as_array().unwrap() {
                let url = case.as_str().unwrap().replace("SCHEME", scheme);
                assert_eq!(parse(scheme, &url), None, "{url:?}");
            }
        }
        // Each build answers its own scheme only, and a build without one answers none.
        assert_eq!(parse("vixentio-code", "vixentio-code-dev://open/new"), None);
        assert_eq!(parse("vixentio-code-dev", "vixentio-code://open/new"), None);
        assert_eq!(parse("", "vixentio-code://open/new"), None);
    }

    #[test]
    fn a_text_is_bounded_and_never_cut() {
        let link = |text: &str| parse("vixentio-code", &format!("vixentio-code://open/new?text={text}"));
        assert_eq!(link(&"a".repeat(4_000)), Some(Link::New { text: "a".repeat(4_000) }));
        assert_eq!(link(&"a".repeat(4_001)), None);
        // An emoji is two of the page's characters.
        assert!(link(&"%F0%9F%99%82".repeat(2_000)).is_some());
        assert_eq!(link(&"%F0%9F%99%82".repeat(2_001)), None);
        assert_eq!(link(&"%00".repeat(MAX_LINK)), None);
    }

    #[test]
    fn a_link_waits_for_the_page_once_and_the_newest_wins() {
        let links = Links::new("vixentio-code".into());
        let nothing = Taken {
            scheme: "vixentio-code".into(),
            ..Taken::default()
        };
        assert_eq!(links.take(), nothing);
        links.receive(&["vixentio-code://open/new?text=first".into()]);
        links.receive(&["vixentio-code://open/new?text=second".into()]);
        assert_eq!(links.take().link, Some(Link::New { text: "second".into() }));
        assert_eq!(links.take(), nothing);
        // A refused one is said as refused, with nothing of it, and takes the place of one that waited.
        links.receive(&["vixentio-code://open/new?text=waits".into()]);
        links.receive(&["vixentio-code://open/new?text=a&mode=bypassPermissions".into()]);
        assert_eq!(
            serde_json::to_value(links.take()).unwrap(),
            json!({ "scheme": "vixentio-code", "link": null, "refused": true })
        );
        links.receive(&["vixentio-code://open/new".into(), "vixentio-code://open/new".into()]);
        assert!(links.take().refused);
    }

    #[test]
    fn a_launch_carries_a_link_only_as_its_one_argument() {
        let links = Links::new("vixentio-code".into());
        let launch = |arguments: &[&str]| links.argument(&arguments.iter().map(|a| a.to_string()).collect::<Vec<_>>());
        assert_eq!(
            launch(&["vix-code", "vixentio-code://open/new"]).as_deref(),
            Some("vixentio-code://open/new")
        );
        for other in [
            &["vix-code"][..],
            &["vix-code", "--flag"],
            &["vix-code", "/etc/passwd"],
            &["vix-code", "vixentio-code://open/new", "--remote-debugging-port=1"],
        ] {
            assert_eq!(launch(other), None);
        }
    }

    #[test]
    fn each_build_registers_its_own_scheme() {
        let read = |text: &str| serde_json::from_str::<Value>(text).unwrap()["plugins"]["deep-link"]["desktop"]["schemes"].clone();
        assert_eq!(read(include_str!("../tauri.conf.json")), json!(["vixentio-code"]));
        assert_eq!(read(include_str!("../tauri.dev-instance.conf.json")), json!(["vixentio-code-dev"]));
    }
}
