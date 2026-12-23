//! Talking with a bot (engine capability `botChatV1`; the engine's `BotChat.swift`). The person's message, a pressed
//! suggestion, a stop and an edited draft go to the engine; its messages come back through `clean`, which keeps only the
//! fields this app knows, each checked again here. What a bot wrote comes from a run that read other people's mail, so a
//! message that says more than the closed shape loses that part.
//!
//! A draft is opened in the person's own mail (Gmail's page or the mail app) by a link built here from its checked
//! fields. Nothing is sent: they press Send there.

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::bots::{has_control, text, QUICK};
use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::features::{self, Feature};
use crate::publish::encoded;

pub(crate) const SAY_CHARS: usize = 4_000;
const ADDRESS_BYTES: usize = 254;
const SUBJECT_CHARS: usize = 300;
const BODY_CHARS: usize = 10_000;
const REQUEST_CHARS: usize = 4_000;
const SAID_CHARS: usize = 240;
const MOST_ADDRESSES: usize = 100;
/// A digest carries at most three suggestions; a larger number names none.
const MOST_SUGGESTIONS: u8 = 10;
const FIELDS: &[&str] = &["id", "at", "from", "kind", "text", "suggestions", "read", "run", "useful"];
const STATES: &[&str] = &["waiting", "reading", "working", "answered", "failed", "stopped"];
const PROBLEMS: &[&str] = &[
    "agentNotInstalled",
    "agentNeedsUpdate",
    "agentUnavailable",
    "notSignedIn",
    "usageLimited",
    "noCredit",
    "modelUnavailable",
    "timedOut",
    "projectNotFound",
    "projectChanged",
    "interrupted",
    "noAnswer",
    "failed",
    "usedTool",
    "agentNotForAccounts",
    "accountUnsupported",
    "agentDidNotStart",
];
const KINDS: &[&str] = &["reply", "prepare", "look", "code"];

/// Gmail's compose page refuses an address much longer than this.
const GMAIL_BYTES: usize = 6_000;
/// Windows hands a mail app about 2,000 characters; the others take more.
const MAILTO_BYTES: usize = if cfg!(target_os = "windows") { 2_000 } else { 8_000 };

/// One mail address, letters and digits of ASCII only: nothing that could name a second one or add a field to a link.
pub(crate) fn is_address(text: &str) -> bool {
    let Some((name, domain)) = text.split_once('@') else {
        return false;
    };
    let labels: Vec<&str> = domain.split('.').collect();
    text.len() <= ADDRESS_BYTES
        && (1..=64).contains(&name.len())
        && !name.contains("..")
        && !name.starts_with(['.', '-', '+', '%', '\''])
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._%+'-".contains(&b))
        && labels.len() >= 2
        && labels.iter().all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && labels
            .last()
            .is_some_and(|last| (2..=24).contains(&last.len()) && last.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// A mail for the person to send: one address or none, a subject of one line, plain text.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Draft {
    to: String,
    subject: String,
    body: String,
}

impl Draft {
    fn checked(self) -> Result<Self, Failure> {
        let to = self.to.trim().to_string();
        if !to.is_empty() && !is_address(&to) {
            return Err(Failure::invalid("That isn't one mail address."));
        }
        let subject = self.subject.trim().to_string();
        if subject.chars().count() > SUBJECT_CHARS || has_control(&subject, false) {
            return Err(Failure::invalid("The subject is too long."));
        }
        let body = text(&self.body.replace("\r\n", "\n"), BODY_CHARS, "The mail")?;
        Ok(Draft { to, subject, body })
    }

    fn value(&self) -> Value {
        json!({ "to": self.to, "subject": self.subject, "body": self.body })
    }

    /// The link that opens this draft, or why there is none.
    fn link(&self, place: MailPlace) -> Result<String, Failure> {
        let to = encoded(&self.to).replace("%40", "@");
        let (link, most) = match place {
            MailPlace::Gmail => (
                format!(
                    "https://mail.google.com/mail/?view=cm&fs=1&to={to}&su={}&body={}",
                    encoded(&self.subject),
                    encoded(&self.body)
                ),
                GMAIL_BYTES,
            ),
            MailPlace::Mail => (
                format!(
                    "mailto:{to}?subject={}&body={}",
                    encoded(&self.subject),
                    encoded(&self.body.replace('\n', "\r\n"))
                ),
                MAILTO_BYTES,
            ),
        };
        if link.len() > most {
            return Err(Failure::new(
                "draftTooLong",
                "This draft is too long to open there. Copy it instead.",
            ));
        }
        Ok(link)
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MailPlace {
    Gmail,
    Mail,
}

fn known<'a>(value: &'a Value, words: &[&str]) -> Option<&'a str> {
    value.as_str().filter(|word| words.contains(word))
}

fn id(value: &Value) -> Option<Uuid> {
    value.as_str().and_then(|id| Uuid::parse_str(id).ok())
}

/// The engine counts characters as a person does, so an accented or joined one may be several here.
fn fits(text: &str, chars: usize) -> bool {
    text.len() <= chars * 4
}

/// A message with only the fields this app knows. The older ones are as they were; what a conversation adds is checked
/// here once more, and a part that doesn't fit is left out.
pub(crate) fn clean(message: &Value) -> Value {
    let mut kept = json!({});
    for field in FIELDS {
        if let Some(value) = message.get(*field) {
            kept[*field] = value.clone();
        }
    }
    if let Some(suggestions) = kept.get_mut("suggestions").and_then(Value::as_array_mut) {
        for suggestion in suggestions.iter_mut() {
            let mut only = json!({ "title": suggestion["title"], "text": suggestion["text"] });
            if let Some(kind) = known(&suggestion["kind"], KINDS) {
                only["kind"] = json!(kind);
            }
            if let Some(to) = suggestion["to"].as_str().filter(|to| is_address(to)) {
                only["to"] = json!(to);
            }
            *suggestion = only;
        }
    }
    // Who wrote it, or was to answer it, on which model: words the window has names for.
    if let Some(agent) = message["agent"].as_str().filter(|agent| crate::agents::is_agent_id(agent)) {
        kept["agent"] = json!(agent);
    }
    if let Some(model) = message["model"].as_str().filter(|model| crate::bots::is_model(model)) {
        kept["model"] = json!(model);
    }
    let mine = message["from"] == "person";
    // The addresses in its words that are a read item's own: the window may show them short.
    if let (false, Some(addresses)) = (mine, message["addresses"].as_array()) {
        let whole: Vec<&str> = addresses
            .iter()
            .filter_map(Value::as_str)
            .filter(|address| {
                address.starts_with("https://")
                    && address.len() <= 2_048
                    && !address.contains(|c: char| c.is_whitespace() || c.is_control())
            })
            .take(MOST_ADDRESSES)
            .collect();
        if !whole.is_empty() {
            kept["addresses"] = json!(whole);
        }
    }
    if mine {
        for (field, words) in [("state", STATES), ("problem", PROBLEMS), ("kept", &["memory", "notes"][..])] {
            if let Some(word) = known(&message[field], words) {
                kept[field] = json!(word);
            }
        }
        // With a reason: one line of the agent's own error, and when its limit resets.
        if kept.get("problem").is_some() {
            if let Some(said) = message["problemSaid"]
                .as_str()
                .filter(|said| fits(said, SAID_CHARS) && !has_control(said, false))
            {
                kept["problemSaid"] = json!(said);
            }
            if let Some(at) = message["problemResetsAt"].as_u64() {
                kept["problemResetsAt"] = json!(at);
            }
        }
        let about = &message["about"];
        if let (Some(message), Some(index)) = (
            id(&about["message"]),
            about["suggestion"].as_u64().filter(|i| *i < u64::from(MOST_SUGGESTIONS)),
        ) {
            kept["about"] = json!({ "message": message, "suggestion": index });
            if let Some(kind) = known(&about["kind"], KINDS) {
                kept["about"]["kind"] = json!(kind);
            }
        }
    } else if let (Some(reply), true) = (id(&message["reply"]), message["kind"] == "answer") {
        kept["reply"] = json!(reply);
        let draft = &message["draft"];
        if let (Some(to), Some(subject), Some(body)) = (draft["to"].as_str(), draft["subject"].as_str(), draft["body"].as_str()) {
            if fits(subject, SUBJECT_CHARS) && !has_control(subject, false) && fits(body, BODY_CHARS) && !has_control(body, true) {
                // An address that isn't one is left empty for the person to fill in.
                let to = if is_address(to) { to } else { "" };
                kept["draft"] = json!({ "to": to, "subject": subject, "body": body });
            }
        }
        let request = &message["request"];
        if let Some(text) = request["text"]
            .as_str()
            .filter(|text| fits(text, REQUEST_CHARS) && !has_control(text, true))
        {
            kept["request"] = json!({ "text": text, "asked": request["asked"] == true });
        }
    }
    kept
}

/// `bots.messages`'s answer.
pub(crate) fn page(mut answer: Value) -> Value {
    if let Some(messages) = answer.get_mut("messages").and_then(Value::as_array_mut) {
        for message in messages.iter_mut() {
            *message = clean(message);
        }
    }
    answer
}

/// The `bots.message` notification.
pub(crate) fn notice(params: Value) -> Value {
    json!({ "bot": params["bot"], "message": clean(&params["message"]) })
}

fn say_params(bot: Uuid, words: &str) -> Result<Value, Failure> {
    let words = text(words, SAY_CHARS, "The message")?;
    if words.is_empty() {
        return Err(Failure::invalid("The message is empty."));
    }
    Ok(json!({ "bot": bot, "text": words }))
}

fn do_params(bot: Uuid, message: Uuid, suggestion: u8) -> Result<Value, Failure> {
    if suggestion >= MOST_SUGGESTIONS {
        return Err(Failure::invalid("That suggestion isn't there."));
    }
    Ok(json!({ "bot": bot, "message": message, "suggestion": suggestion }))
}

impl Session {
    /// Refused here when the engine doesn't say `botChatV1`.
    async fn bot_chat(&self, method: &str, params: Value) -> Result<Value, Failure> {
        if let Some(refusal) = features::refusal(Feature::BotChat, self.features.get(Feature::BotChat)) {
            return Err(refusal);
        }
        let answer = self.bots(method, params, QUICK).await?;
        Ok(match answer.get("message") {
            Some(message) => json!({ "message": clean(message) }),
            None => json!({}),
        })
    }
}

/// The person's message; the bot answers in the thread (`bots.message`).
#[tauri::command]
pub async fn bots_say(state: State<'_, AppState>, bot: Uuid, text: String) -> Result<Value, Failure> {
    let params = say_params(bot, &text)?;
    state.engine.session().await?.bot_chat("bots.say", params).await
}

/// One of the bot's own suggestions, which it does itself.
#[tauri::command]
pub async fn bots_do(state: State<'_, AppState>, bot: Uuid, message: Uuid, suggestion: u8) -> Result<Value, Failure> {
    let params = do_params(bot, message, suggestion)?;
    state.engine.session().await?.bot_chat("bots.do", params).await
}

#[tauri::command]
pub async fn bots_again(state: State<'_, AppState>, bot: Uuid, message: Uuid) -> Result<Value, Failure> {
    let params = json!({ "bot": bot, "message": message });
    state.engine.session().await?.bot_chat("bots.again", params).await
}

#[tauri::command]
pub async fn bots_say_stop(state: State<'_, AppState>, bot: Uuid, message: Uuid) -> Result<Value, Failure> {
    let params = json!({ "bot": bot, "message": message });
    state.engine.session().await?.bot_chat("bots.sayStop", params).await
}

/// The person's edits to a draft.
#[tauri::command]
pub async fn bots_draft(state: State<'_, AppState>, bot: Uuid, message: Uuid, draft: Draft) -> Result<Value, Failure> {
    let params = json!({ "bot": bot, "message": message, "draft": draft.checked()?.value() });
    state.engine.session().await?.bot_chat("bots.draft", params).await
}

async fn open_with(draft: Draft, place: MailPlace, launch: impl AsyncFnOnce(&str) -> bool) -> Result<(), Failure> {
    if launch(&draft.checked()?.link(place)?).await {
        Ok(())
    } else {
        Err(Failure::new(
            "mailUnavailable",
            "Vix Code couldn't open your mail. Copy the draft instead.",
        ))
    }
}

/// Opens a draft as the person sees it in their own mail, filled in.
#[tauri::command]
pub async fn bots_open_draft(draft: Draft, place: MailPlace) -> Result<(), Failure> {
    open_with(draft, place, crate::publish::system_open).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use std::sync::{Arc, Mutex};
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn draft(to: &str, subject: &str, body: &str) -> Draft {
        Draft {
            to: to.into(),
            subject: subject.into(),
            body: body.into(),
        }
    }

    #[test]
    fn an_address_is_one_plain_address() {
        for fine in [
            "ada@example.test",
            "ada.example+forms@mail.example.co",
            "o'neil_1@ex-ample.test",
            "A%b@x.io",
        ] {
            assert!(is_address(fine), "{fine}");
        }
        let long = format!("{}@example.test", "a".repeat(65));
        for odd in [
            "",
            "ada",
            "ada@",
            "@example.test",
            "ada@example",
            "a@b@example.test",
            "ada@example..test",
            "a..b@example.test",
            ".a@example.test",
            "-a@example.test",
            "ada@-example.test",
            "ada@example.t",
            "ada@example.123",
            "ada@example.test,x@evil.test",
            "ada@example.test?bcc=x@evil.test",
            "ada@example.test&cc=x",
            "Ada <ada@example.test>",
            "ada@example.test\nBcc: x@evil.test",
            "ada@exampl\u{0435}.test",
            long.as_str(),
        ] {
            assert!(!is_address(odd), "{odd}");
        }
    }

    #[test]
    fn a_draft_becomes_a_link_that_only_fills_in_its_own_fields() {
        let mail = draft(
            " ada+1@example.test ",
            "Re: Q&A #2",
            "Hi Ada,\r\n\r\n50% done & more?\nbcc=x@evil.test",
        )
        .checked()
        .unwrap();
        assert_eq!(
            mail.link(MailPlace::Gmail).unwrap(),
            "https://mail.google.com/mail/?view=cm&fs=1&to=ada%2B1@example.test&su=Re%3A%20Q%26A%20%232&body=Hi%20Ada%2C%0A%0A50%25%20done%20%26%20more%3F%0Abcc%3Dx%40evil.test"
        );
        assert_eq!(
            mail.link(MailPlace::Mail).unwrap(),
            "mailto:ada%2B1@example.test?subject=Re%3A%20Q%26A%20%232&body=Hi%20Ada%2C%0D%0A%0D%0A50%25%20done%20%26%20more%3F%0D%0Abcc%3Dx%40evil.test"
        );
        // Nobody named is left empty, never guessed.
        assert!(draft("", "s", "b")
            .checked()
            .unwrap()
            .link(MailPlace::Mail)
            .unwrap()
            .starts_with("mailto:?subject=s"));
        let long = draft("a@example.test", "s", &"word ".repeat(1_900)).checked().unwrap();
        for place in [MailPlace::Gmail, MailPlace::Mail] {
            assert_eq!(long.link(place).unwrap_err().reason, "draftTooLong");
        }
        for odd in [
            draft("a@example.test, b@example.test", "s", "b"),
            draft("a@example.test", "s\nBcc: x@evil.test", "b"),
            draft("a@example.test", &"s".repeat(SUBJECT_CHARS + 1), "b"),
            draft("a@example.test", "s", &"b".repeat(BODY_CHARS + 1)),
            draft("a@example.test", "s", "b\u{0007}"),
        ] {
            assert_eq!(odd.checked().unwrap_err().reason, "invalidInput");
        }
        assert!(serde_json::from_value::<Draft>(json!({ "to": "", "subject": "", "body": "", "url": "https://evil.test" })).is_err());
    }

    #[tokio::test]
    async fn opening_a_draft_starts_only_its_own_link() {
        let mut opened = None;
        open_with(draft("a@example.test", "s", "b"), MailPlace::Mail, async |link: &str| {
            opened = Some(link.to_string());
            true
        })
        .await
        .unwrap();
        assert_eq!(opened.as_deref(), Some("mailto:a@example.test?subject=s&body=b"));
        let refused = open_with(draft("a@example.test", "s", "b"), MailPlace::Gmail, async |_: &str| false)
            .await
            .unwrap_err();
        assert_eq!(refused.reason, "mailUnavailable");
        let odd = open_with(draft("nobody", "s", "b"), MailPlace::Gmail, async |_: &str| panic!("opened")).await;
        assert!(odd.is_err());
    }

    #[test]
    fn a_message_keeps_only_what_this_app_knows() {
        let (message, reply) = (Uuid::new_v4(), Uuid::new_v4());
        let written = |agent: &str, model: &str| {
            let kept = clean(&json!({ "from": "bot", "kind": "digest", "agent": agent, "model": model }));
            (kept.get("agent").cloned(), kept.get("model").cloned())
        };
        assert_eq!(
            written("codex", "openai/gpt-6"),
            (Some(json!("codex")), Some(json!("openai/gpt-6")))
        );
        assert_eq!(written("../x", "a b"), (None, None));
        let answer = json!({
            "id": message, "at": 5, "from": "bot", "kind": "answer", "text": "Here.", "read": [], "reply": reply,
            "draft": { "to": "ada@example.test", "subject": "Re: x", "body": "Hi\n\nyes", "bcc": "x@evil.test" },
            "request": { "text": "The check waits.", "asked": true, "mode": "bypassPermissions" },
            "state": "working", "kept": "memory", "command": "rm"
        });
        assert_eq!(
            clean(&answer),
            json!({
                "id": message, "at": 5, "from": "bot", "kind": "answer", "text": "Here.", "read": [], "reply": reply,
                "draft": { "to": "ada@example.test", "subject": "Re: x", "body": "Hi\n\nyes" },
                "request": { "text": "The check waits.", "asked": true }
            })
        );
        // Each part is checked on its own; an address that isn't one leaves To empty.
        type Edit = fn(&mut Value);
        let edits: [(&str, Edit, &str, Value); 6] = [
            (
                "two addresses",
                |m| m["draft"]["to"] = json!("a@x.test,b@x.test"),
                "/draft/to",
                json!(""),
            ),
            (
                "two-line subject",
                |m| m["draft"]["subject"] = json!("a\nBcc: b"),
                "/draft",
                Value::Null,
            ),
            (
                "long body",
                |m| m["draft"]["body"] = json!("x".repeat(BODY_CHARS * 4 + 1)),
                "/draft",
                Value::Null,
            ),
            (
                "no body",
                |m| m["draft"] = json!({ "to": "", "subject": "" }),
                "/draft",
                Value::Null,
            ),
            (
                "a word for asked",
                |m| m["request"]["asked"] = json!("yes"),
                "/request/asked",
                json!(false),
            ),
            ("a number for text", |m| m["request"]["text"] = json!(1), "/request", Value::Null),
        ];
        for (why, edit, at, value) in edits {
            let mut odd = answer.clone();
            edit(&mut odd);
            assert_eq!(clean(&odd).pointer(at).cloned().unwrap_or(Value::Null), value, "{why}");
        }
        // A digest never carries a draft or a request, and an answer names what it answers.
        for edit in [|m: &mut Value| m["kind"] = json!("digest"), |m: &mut Value| m["reply"] = json!("x")] {
            let mut odd = answer.clone();
            edit(&mut odd);
            let kept = clean(&odd);
            assert!(kept.get("draft").is_none() && kept.get("request").is_none());
        }

        let mine = json!({
            "id": message, "at": 5, "from": "person", "kind": "do", "text": "Reply", "read": [], "state": "failed", "problem": "usageLimited", "kept": "notes",
            "about": { "message": reply, "suggestion": 1, "kind": "reply", "url": "x" }, "request": { "text": "x", "asked": true }
        });
        let kept = clean(&mine);
        assert_eq!(
            (&kept["state"], &kept["problem"], &kept["kept"]),
            (&json!("failed"), &json!("usageLimited"), &json!("notes"))
        );
        // Why, when the engine knows: one plain line and a time.
        let mut why = mine.clone();
        why["problem"] = json!("agentDidNotStart");
        why["problemSaid"] = json!("ERROR Unrecognized flag: --pure");
        why["problemResetsAt"] = json!(1_800_000_000_000_u64);
        why["addresses"] = json!(["https://docs.example.test/d/1"]);
        let kept_why = clean(&why);
        assert_eq!(
            (&kept_why["problem"], &kept_why["problemSaid"], &kept_why["problemResetsAt"]),
            (
                &json!("agentDidNotStart"),
                &json!("ERROR Unrecognized flag: --pure"),
                &json!(1_800_000_000_000_u64)
            )
        );
        assert!(kept_why.get("addresses").is_none());
        why["problem"] = json!("noCredit");
        assert_eq!(clean(&why)["problem"], json!("noCredit"));
        why["problemSaid"] = json!("two\nlines");
        why["problemResetsAt"] = json!("soon");
        let kept_why = clean(&why);
        assert!(kept_why.get("problemSaid").is_none() && kept_why.get("problemResetsAt").is_none());
        why["problem"] = json!("something else");
        why["problemSaid"] = json!("x");
        assert!(clean(&why).get("problemSaid").is_none());
        let digest = json!({ "id": message, "at": 5, "from": "bot", "kind": "digest", "text": "x", "read": [],
            "addresses": ["https://docs.example.test/d/1", "http://plain.example.test", "https://a b", 4] });
        assert_eq!(clean(&digest)["addresses"], json!(["https://docs.example.test/d/1"]));
        assert_eq!(kept["about"], json!({ "message": reply, "suggestion": 1, "kind": "reply" }));
        assert!(kept.get("request").is_none());
        let mut odd = mine;
        odd["state"] = json!("sent");
        odd["problem"] = json!("/Users/someone");
        odd["about"]["suggestion"] = json!(99);
        let kept = clean(&odd);
        assert!(kept.get("state").is_none() && kept.get("problem").is_none() && kept.get("about").is_none());
    }

    #[test]
    fn older_messages_are_as_they_were_and_suggestions_have_fixed_words() {
        let old = json!({ "id": "a", "at": 1, "from": "bot", "kind": "digest", "text": "x", "suggestions": [{ "title": "t", "text": "u" }], "read": [{ "kind": "git", "state": "ready" }], "run": "r", "useful": true });
        assert_eq!(
            page(json!({ "messages": [old], "more": true })),
            json!({ "messages": [old], "more": true })
        );
        let digest = json!({ "suggestions": [
            { "title": "t", "text": "u", "kind": "reply", "to": "ada@example.test", "url": "x" }, { "title": "t", "text": "u", "kind": "run", "to": "Ada" }
        ] });
        assert_eq!(
            notice(json!({ "bot": "b", "message": digest, "more": 1 })),
            json!({ "bot": "b", "message": { "suggestions": [{ "title": "t", "text": "u", "kind": "reply", "to": "ada@example.test" }, { "title": "t", "text": "u" }] } })
        );
    }

    #[test]
    fn messages_and_presses_are_bounded() {
        let (bot, message) = (Uuid::new_v4(), Uuid::new_v4());
        assert_eq!(
            say_params(bot, " Draft\nthe reply ").unwrap(),
            json!({ "bot": bot, "text": "Draft\nthe reply" })
        );
        for odd in ["", " \n ", "a\u{0007}", &"x".repeat(SAY_CHARS + 1)] {
            assert_eq!(say_params(bot, odd).unwrap_err().reason, "invalidInput");
        }
        assert_eq!(
            do_params(bot, message, 2).unwrap(),
            json!({ "bot": bot, "message": message, "suggestion": 2 })
        );
        assert!(do_params(bot, message, MOST_SUGGESTIONS).is_err());
    }

    #[tokio::test]
    async fn an_older_engine_is_asked_nothing_and_a_newer_ones_answer_is_checked() {
        for (capabilities, asked) in [
            (json!(["threadsV1", "botsV1"]), false),
            (json!(["threadsV1", "botsV1", "botChatV1"]), true),
        ] {
            let (client, server) = duplex(16384);
            let (reader, writer) = split(client);
            let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
            let (input, mut output) = split(server);
            let requests = Arc::new(Mutex::new(vec![]));
            let log = requests.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(input).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    log.lock().unwrap().push(request["method"].clone());
                    let answer = json!({ "message": { "from": "person", "kind": "say", "state": "waiting", "extra": 1 }, "path": "/x" });
                    output
                        .write_all(result_line(&request["id"], answer).unwrap().as_bytes())
                        .await
                        .unwrap();
                }
            });
            let session = Session::new(connection, &json!({ "capabilities": capabilities }), Default::default());
            let answer = session.bot_chat("bots.say", json!({})).await;
            if asked {
                assert_eq!(
                    answer.unwrap(),
                    json!({ "message": { "from": "person", "kind": "say", "state": "waiting" } })
                );
                assert_eq!(*requests.lock().unwrap(), vec![json!("bots.say")]);
            } else {
                assert_eq!(answer.unwrap_err().message, "Update the engine to talk with a bot.");
                assert!(requests.lock().unwrap().is_empty());
            }
        }
    }
}
