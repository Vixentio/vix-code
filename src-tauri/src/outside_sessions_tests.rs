//! Every transcript here is made up; nothing reads the folders of whoever runs the tests.

use serde_json::json;

use super::*;

const SESSION: &str = "0e6f1c1b-7f4b-4a51-9a59-0c0a9d0b1c2d";
const OTHER: &str = "11111111-2222-4333-8444-555555555555";

/// A made-up home folder, removed at the end.
pub(crate) struct Home(pub PathBuf);

impl Home {
    pub(crate) fn new() -> Self {
        let path = std::env::temp_dir().join(format!("vix-outside-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        Home(dunce::canonicalize(path).unwrap())
    }

    pub(crate) fn write(&self, path: &str, text: &str) -> PathBuf {
        let file = self.0.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        file
    }

    pub(crate) fn claude(&self, session: &str, folder: &str, lines: &[Value]) -> PathBuf {
        self.write(
            &format!(".claude/projects/{}/{session}.jsonl", claude_folder(&at(folder))),
            &jsonl(lines),
        )
    }

    pub(crate) fn codex(&self, session: &str, lines: &[Value]) -> PathBuf {
        self.write(
            &format!(".codex/sessions/2026/12/20/rollout-2026-12-20T10-20-30-{session}.jsonl"),
            &jsonl(lines),
        )
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(crate) fn jsonl(lines: &[Value]) -> String {
    lines.iter().map(|line| format!("{line}\n")).collect()
}

/// A made-up folder as this system writes a whole path: one without a drive isn't whole on Windows.
pub(crate) fn at(folder: &str) -> String {
    if cfg!(windows) && folder.starts_with('/') {
        format!("C:{folder}")
    } else {
        folder.to_owned()
    }
}

pub(crate) fn message(session: &str, kind: &str, folder: &str, content: Value) -> Value {
    json!({ "type": kind, "sessionId": session, "cwd": at(folder), "timestamp": "2026-12-20T10:20:30.500Z",
            "message": { "role": kind, "content": content } })
}

pub(crate) fn codex_meta(session: &str, folder: &str) -> Value {
    json!({ "timestamp": "2026-12-20T10:20:30Z", "type": "session_meta",
            "payload": { "id": session, "cwd": at(folder), "originator": "codex_cli_rs", "source": "cli" } })
}

pub(crate) fn codex_message(role: &str, text: &str) -> Value {
    let part = if role == "assistant" { "output_text" } else { "input_text" };
    json!({ "timestamp": "2026-12-20T10:21:00Z", "type": "response_item",
            "payload": { "type": "message", "role": role, "content": [{ "type": part, "text": text }] } })
}

fn listed(home: &Home) -> Vec<Source> {
    READERS.iter().flat_map(|reader| list(&home.0, reader, &Own::default())).collect()
}

fn whole(home: &Home, source: &Source) -> Talk {
    read(&home.0, source, &Mark::default(), &Own::default()).ok().unwrap().talk
}

fn texts(talk: &Talk) -> Vec<(bool, &str)> {
    talk.said.iter().map(|said| (said.you, said.text.as_str())).collect()
}

#[test]
fn only_files_with_a_transcripts_name_in_its_place_are_listed() {
    let home = Home::new();
    home.claude(SESSION, "/work/acme", &[]);
    home.codex(OTHER, &[]);
    for beside in [
        ".claude/settings.json",
        ".claude/.credentials.json",
        ".claude/history.jsonl",
        ".claude/projects/notes.jsonl",
        ".claude/projects/-work-acme/memory.md",
        ".claude/projects/-work-acme/agent-1234.jsonl",
        ".claude/projects/-work-acme/0E6F1C1B-7F4B-4A51-9A59-0C0A9D0B1C2D.jsonl.bak",
        ".claude/projects/-work-acme/deeper/22222222-2222-4333-8444-555555555555.jsonl",
        ".codex/auth.json",
        ".codex/config.toml",
        ".codex/history.jsonl",
        ".codex/sessions/rollout-2026-12-20T10-20-30-22222222-2222-4333-8444-555555555555.jsonl",
        ".codex/sessions/2026/12/20/auth.json",
        ".codex/sessions/2026/12/20/rollout-..-22222222-2222-4333-8444-555555555555.jsonl",
        ".codex/sessions/2026/12/extra/rollout-2026-12-20T10-20-30-22222222-2222-4333-8444-555555555555.jsonl",
        ".codex/archived_sessions/2026/12/20/rollout-2026-12-20T10-20-30-22222222-2222-4333-8444-555555555555.jsonl",
    ] {
        home.write(beside, "{}\n");
    }
    let found = listed(&home);
    assert_eq!(
        found
            .iter()
            .map(|source| (source.agent, source.session.to_string()))
            .collect::<Vec<_>>(),
        [("claudeCode", SESSION.to_owned()), ("codex", OTHER.to_owned())]
    );
    // A path that wasn't listed isn't opened either, whoever asks.
    for path in [
        vec!["..", "settings.json"],
        vec!["..", "0e6f1c1b-7f4b-4a51-9a59-0c0a9d0b1c2d.jsonl"],
        vec!["-work-acme/..", "0e6f1c1b-7f4b-4a51-9a59-0c0a9d0b1c2d.jsonl"],
        vec!["0e6f1c1b-7f4b-4a51-9a59-0c0a9d0b1c2d.jsonl"],
    ] {
        let path: Vec<String> = path.into_iter().map(str::to_owned).collect();
        assert!(!is_there(&home.0, "claudeCode", &path), "{path:?}");
    }
    assert!(is_there(&home.0, "claudeCode", &found[0].path));
    assert!(!is_there(&home.0, "gemini", &found[0].path));
}

#[cfg(unix)]
#[test]
fn a_link_is_never_followed_at_any_step() {
    use std::os::unix::fs::symlink;
    let elsewhere = Home::new();
    let secret = elsewhere.write("secret.jsonl", "{}\n");
    let folder = elsewhere.0.join("folder");
    elsewhere.write(&format!("folder/{SESSION}.jsonl"), "{}\n");

    // The file, the project's folder, and the agent's own folder.
    let home = Home::new();
    std::fs::create_dir_all(home.0.join(".claude/projects/-work")).unwrap();
    symlink(&secret, home.0.join(format!(".claude/projects/-work/{SESSION}.jsonl"))).unwrap();
    symlink(&folder, home.0.join(".claude/projects/-linked")).unwrap();
    assert!(listed(&home).is_empty());
    for name in ["-work", "-linked"] {
        assert!(
            !is_there(&home.0, "claudeCode", &[name.to_owned(), format!("{SESSION}.jsonl")]),
            "{name}"
        );
    }
    let linked = Home::new();
    std::fs::create_dir_all(linked.0.join(".claude")).unwrap();
    symlink(&elsewhere.0, linked.0.join(".claude/projects")).unwrap();
    assert!(listed(&linked).is_empty() && !present(&linked.0, &READERS[0]));
    assert!(!is_there(
        &linked.0,
        "claudeCode",
        &["folder".to_owned(), format!("{SESSION}.jsonl")]
    ));

    // Swapped for a link after it was listed.
    let swapped = Home::new();
    let file = swapped.claude(SESSION, "/work", &[message(SESSION, "user", "/work", json!("hello"))]);
    let source = listed(&swapped).remove(0);
    std::fs::remove_file(&file).unwrap();
    symlink(&secret, &file).unwrap();
    assert!(read(&swapped.0, &source, &Mark::default(), &Own::default()).is_err());
}

#[test]
fn claude_codes_words_are_what_the_person_and_the_agent_said() {
    let home = Home::new();
    let line = |kind: &str, content: Value| message(SESSION, kind, "/work/acme", content);
    let flagged = |key: &str| {
        let mut line = line("user", json!("left out"));
        line[key] = json!(true);
        line
    };
    home.claude(
        SESSION,
        "/work/acme",
        &[
            json!({ "type": "file-history-snapshot", "snapshot": {} }),
            line("user", json!("Move the tax table")),
            line("user", json!([{ "type": "tool_result", "content": "left out" }])),
            line("user", json!("<command-name>/clear</command-name>")),
            line("user", json!("<system-reminder>left out</system-reminder>")),
            line("user", json!([{ "type": "text", "text": "[Request interrupted by user]" }])),
            line(
                "assistant",
                json!([{ "type": "thinking", "thinking": "left out" }, { "type": "text", "text": "It lives in rates.ts." },
                                     { "type": "tool_use", "name": "Bash", "input": { "command": "left out" } }]),
            ),
            flagged("isSidechain"),
            flagged("isMeta"),
            flagged("isCompactSummary"),
            message(OTHER, "user", "/elsewhere", json!("another session's line")),
            json!({ "type": "summary", "summary": "Tax table", "leafUuid": "x" }),
            json!({ "type": "custom-title", "customTitle": "Taxes", "sessionId": SESSION }),
            json!({ "type": "ai-title", "aiTitle": "A later name", "sessionId": SESSION }),
        ],
    );
    let talk = whole(&home, &listed(&home)[0]);
    assert_eq!(texts(&talk), [(true, "Move the tax table"), (false, "It lives in rates.ts.")]);
    assert_eq!(talk.folder, Some(at("/work/acme")));
    assert_eq!(talk.title.as_deref(), Some("Taxes"), "the person's own name wins");
    assert_eq!(talk.said[0].at, Some(1_797_762_030_500));
}

#[test]
fn codexs_words_are_what_the_person_and_the_agent_said() {
    let home = Home::new();
    home.codex(
        SESSION,
        &[
            codex_meta(SESSION, "/work/acme"),
            codex_meta(OTHER, "/elsewhere"),
            codex_message("developer", "left out"),
            codex_message("user", "<environment_context>left out</environment_context>"),
            codex_message("user", "# AGENTS.md instructions for /work/acme"),
            codex_message("user", "Fix the login page"),
            json!({ "type": "response_item", "payload": { "type": "reasoning", "summary": ["left out"] } }),
            json!({ "type": "response_item", "payload": { "type": "function_call", "arguments": "left out" } }),
            json!({ "type": "event_msg", "payload": { "type": "agent_message", "message": "said twice" } }),
            codex_message("assistant", "Fixed."),
        ],
    );
    let talk = whole(&home, &listed(&home)[0]);
    assert_eq!(texts(&talk), [(true, "Fix the login page"), (false, "Fixed.")]);
    assert_eq!(talk.folder, Some(at("/work/acme")));

    // One an agent started for itself isn't the person's.
    let mut meta = codex_meta(OTHER, "/work/acme");
    meta["payload"]["source"] = json!({ "subagent": { "other": "review" } });
    let home = Home::new();
    home.codex(OTHER, &[meta, codex_message("user", "Review this")]);
    assert_eq!(
        whole(&home, &listed(&home)[0]),
        Talk {
            skip: true,
            ..Talk::default()
        }
    );
}

#[test]
fn vix_codes_own_runs_are_left_out() {
    let home = Home::new();
    let own = Own(vec![home.0.join("Library/Application Support/ai.example")]);
    let lane = home
        .0
        .join("Library/Application Support/ai.example/Engine/production/Threads/agent/copy");
    let lane = lane.to_str().unwrap();
    home.claude(SESSION, lane, &[message(SESSION, "user", lane, json!("Twice"))]);
    home.codex(OTHER, &[codex_meta(OTHER, lane), codex_message("user", "Twice")]);
    // Not even opened: its folder's name says it.
    assert!(list(&home.0, &READERS[0], &own).is_empty());
    let source = list(&home.0, &READERS[1], &own).remove(0);
    assert!(read(&home.0, &source, &Mark::default(), &own).ok().unwrap().talk.skip);
    // A project whose name only starts the same isn't one.
    let near = home.0.join("Library/Application Support/ai.examples");
    assert!(!own.holds(near.to_str().unwrap()) && !own.names(&claude_folder(near.to_str().unwrap())));
}

#[test]
fn a_broken_file_loses_only_its_broken_lines() {
    let home = Home::new();
    let good = |text: &str| message(SESSION, "user", "/work", json!(text)).to_string();
    let file = home.claude(SESSION, "/work", &[]);
    let long = message(SESSION, "user", "/work", json!("x".repeat(MOST_LINE + 10))).to_string();
    let text = [
        "not json".to_owned(),
        good("one"),
        "[1,2]".into(),
        "{\"type\":\"user\",\"message\":7}".into(),
        long,
        String::new(),
        good("two"),
        "{\"type\":\"user\",\"mess".into(),
    ]
    .join("\n");
    let mut bytes = text.into_bytes();
    bytes.splice(0..0, [0xff, 0xfe, b'\n']);
    std::fs::write(&file, &bytes).unwrap();
    let source = listed(&home).remove(0);
    let first = read(&home.0, &source, &Mark::default(), &Own::default()).ok().unwrap();
    assert_eq!(texts(&first.talk), [(true, "one"), (true, "two")]);
    // A session's id that isn't its own, a relative folder, a time that isn't one.
    let mut line = message(SESSION, "user", "relative", json!("three"));
    line["timestamp"] = json!("yesterday");
    home.claude(SESSION, "/work", &[line]);
    let talk = whole(&home, &listed(&home)[0]);
    assert_eq!((talk.folder, talk.said[0].at), (None, None));
}

#[test]
fn only_what_is_new_is_read_again() {
    let home = Home::new();
    let line = |text: &str| message(SESSION, "user", "/work", json!(text)).to_string();
    let file = home.claude(SESSION, "/work", &[]);
    std::fs::write(&file, format!("{}\n{}", line("one"), &line("two")[..40])).unwrap();
    let source = listed(&home).remove(0);
    let first = read(&home.0, &source, &Mark::default(), &Own::default()).ok().unwrap();
    assert_eq!((texts(&first.talk), first.anew), (vec![(true, "one")], true));
    // The line that was being written is whole now.
    std::fs::write(&file, format!("{}\n{}\n", line("one"), line("two"))).unwrap();
    let second = read(&home.0, &source, &first.mark, &Own::default()).ok().unwrap();
    assert_eq!((texts(&second.talk), second.anew), (vec![(true, "two")], false));
    // Written anew, longer than before: read from the start.
    std::fs::write(&file, format!("{}\n{}\n{}\n", line("another one"), line("two"), line("three"))).unwrap();
    let third = read(&home.0, &source, &second.mark, &Own::default()).ok().unwrap();
    assert_eq!((third.talk.said.len(), third.anew), (3, true));
}

#[test]
fn times_are_read_as_utc() {
    assert_eq!(millis("1970-01-01T00:00:00Z"), Some(0));
    assert_eq!(millis("2024-02-29T23:59:59.9Z"), Some(1_709_251_199_900));
    assert_eq!(millis("2026-12-20T10:20:30.123456Z"), Some(1_797_762_030_123));
    for not in [
        "",
        "2026-12-20",
        "2026-13-20T10:20:30Z",
        "2026-12-20T10:20:30+02:00",
        "2026-12-20T10:20:30.éZ",
        "0000-00-00T00:00:00Z",
    ] {
        assert_eq!(millis(not), None, "{not}");
    }
}
