//! Made-up sessions in a made-up home folder; the index is built by `look`, without its background thread.

use serde_json::json;

use super::*;
use crate::outside_sessions::tests::{at, codex_message, codex_meta, message, Home};

pub(crate) const CLAUDE: Uuid = Uuid::from_u128(0x0e6f1c1b_7f4b_4a51_9a59_0c0a9d0b1c2d);
pub(crate) const CODEX: Uuid = Uuid::from_u128(0x11111111_2222_4333_8444_555555555555);

pub(crate) fn index(home: &Home) -> Arc<SessionIndex> {
    let index = SessionIndex::new(home.0.join("App/SessionIndex"), home.0.clone(), vec![home.0.join("App")]);
    // On, without the thread: tests look themselves.
    index.work.lock().unwrap().on = true;
    index.load();
    index
}

pub(crate) fn project(name: &str, root: &str) -> Project {
    Project {
        id: Uuid::new_v4(),
        name: name.into(),
        root: at(root).into(),
    }
}

pub(crate) fn said(session: Uuid, folder: &str, you: &str, agent: &str) -> Vec<serde_json::Value> {
    let id = session.to_string();
    vec![
        message(&id, "user", folder, json!(you)),
        message(&id, "assistant", folder, json!(agent)),
    ]
}

fn words(words: &str) -> Query<'_> {
    Query {
        words,
        limit: 50,
        ..Query::default()
    }
}

fn names(answer: &Answer) -> Vec<&str> {
    answer.sessions.iter().map(|hit| hit.session.title.as_str()).collect()
}

fn stored(index: &SessionIndex) -> String {
    let mut files: Vec<PathBuf> = std::fs::read_dir(&index.folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    files.sort();
    files.iter().map(|file| std::fs::read_to_string(file).unwrap()).collect()
}

#[test]
fn a_session_is_found_by_what_was_said_in_it_and_read_back() {
    let home = Home::new();
    home.claude(
        &CLAUDE.to_string(),
        "/work/acme",
        &said(CLAUDE, "/work/acme/api", "Move the tax\ntable", "The table for tax moved."),
    );
    home.codex(
        &CODEX.to_string(),
        &[
            codex_meta(&CODEX.to_string(), "/elsewhere/shop"),
            codex_message("user", "Is there a tax table?"),
            codex_message("assistant", "Yes."),
        ],
    );
    let index = index(&home);
    index.look(false);
    let projects = [project("Acme", "/work/acme"), project("Work", "/work")];
    let answer = index.search(&words("tax table"), &projects);
    // The phrase in both; the newest first.
    assert_eq!(names(&answer), ["Is there a tax table?", "Move the tax table"]);
    let [codex, claude] = &answer.sessions[..] else { panic!() };
    assert_eq!(
        (codex.session.project, codex.session.place.as_str()),
        (None, "shop"),
        "only the folder's name"
    );
    assert_eq!(
        (claude.session.project, claude.session.place.as_str()),
        (Some(projects[0].id), "Acme"),
        "the innermost project"
    );
    assert_eq!(claude.lines.len(), 1, "with the phrase there, its words apart aren't shown");
    assert!(claude.lines[0].you && claude.lines[0].snippet == "Move the tax table");
    // Words apart are found, after the phrase.
    assert_eq!(names(&index.search(&words("moved table"), &projects)), ["Move the tax table"]);

    let only = |edit: &dyn Fn(&mut Query)| {
        let mut query = words("tax table");
        edit(&mut query);
        index.search(&query, &projects).sessions.len()
    };
    assert_eq!(only(&|query| query.agent = Some("codex")), 1);
    assert_eq!(only(&|query| query.project = Some(projects[0].id)), 1);
    assert_eq!(only(&|query| query.project = Some(projects[1].id)), 0);
    assert_eq!(only(&|query| query.since = Some(codex.session.updated + 1)), 0);
    assert_eq!(only(&|query| query.limit = 1), 1);

    let page = index.page("claudeCode", CLAUDE, None, 1, &projects).unwrap();
    assert_eq!(
        (page.items.len(), page.items[0].text.as_str(), page.first, page.last),
        (1, "The table for tax moved.", 0, 1)
    );
    assert_eq!(index.page("claudeCode", CLAUDE, Some(0), 10, &projects).unwrap().items.len(), 2);
    assert_eq!(
        index.page("codex", CLAUDE, None, 1, &projects).unwrap_err().reason,
        "sessionNotFound"
    );
    // The window never gets the folder's path.
    assert!(!json!(page).to_string().contains("/work") && !json!(answer).to_string().contains("/elsewhere"));
    assert_eq!(index.folder_of("claudeCode", CLAUDE), Some(at("/work/acme/api").into()));
}

#[test]
fn what_looks_like_a_password_or_a_key_never_reaches_the_index() {
    let home = Home::new();
    let key = format!("ghp_{}", "a1B2c3D4e5F6".repeat(3));
    let long = format!("{} {key}", "word ".repeat(MOST_TEXT / 5 - 2));
    let mut lines = said(CLAUDE, "/work", &format!("password=hunter2hunter2 and {key}"), &long);
    lines.push(json!({ "type": "custom-title", "customTitle": format!("Use {key}"), "sessionId": CLAUDE.to_string() }));
    home.claude(&CLAUDE.to_string(), "/work", &lines);
    let index = index(&home);
    index.look(false);
    let stored = stored(&index);
    assert!(stored.contains("[redacted]"));
    // Not in pieces either, where a long message is cut.
    for piece in ["ghp_", "a1B2c3", "hunter2"] {
        assert!(!stored.contains(piece), "{piece}");
    }
    assert!(index.search(&words("hunter2"), &[]).sessions.is_empty());
}

#[test]
fn it_is_the_persons_alone_and_gone_when_turned_off() {
    let home = Home::new();
    let transcript = home.claude(&CLAUDE.to_string(), "/work", &said(CLAUDE, "/work", "hello there", "hi"));
    let before = std::fs::read(&transcript).unwrap();
    let index = index(&home);
    index.look(false);
    assert_eq!((index.state().sessions, index.state().messages), (1, 2));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&index.folder), 0o700);
        for entry in std::fs::read_dir(&index.folder).unwrap() {
            assert_eq!(mode(&entry.unwrap().path()), 0o600);
        }
    }
    let era = index.era.load(Ordering::SeqCst);
    index.set(false);
    assert!(!index.folder.exists());
    assert_eq!(index.state(), State::default());
    assert!(index.search(&words("hello"), &[]).sessions.is_empty());
    assert!(index.page("claudeCode", CLAUDE, None, 1, &[]).is_err() && index.folder_of("claudeCode", CLAUDE).is_none());
    // A look that was under way writes nothing more.
    assert!(index.write(era, &index.folder.join("late"), b"late").is_err());
    assert!(!index.folder.exists());
    assert_eq!(std::fs::read(&transcript).unwrap(), before, "the CLI's own file is as it was");
}

#[test]
fn turned_on_it_reads_in_the_background_and_stops_when_turned_off() {
    let home = Home::new();
    home.claude(&CLAUDE.to_string(), "/work", &said(CLAUDE, "/work", "hello there", "hi"));
    let index = SessionIndex::new(home.0.join("App/SessionIndex"), home.0.clone(), vec![]);
    index.set(true);
    let until = |done: &dyn Fn() -> bool| {
        let end = Instant::now() + Duration::from_secs(20);
        while !done() {
            assert!(Instant::now() < end, "timed out");
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    until(&|| index.state().read_at.is_some());
    assert_eq!(index.search(&words("hello"), &[]).sessions.len(), 1);
    index.set(false);
    until(&|| !index.work.lock().unwrap().running);
    assert!(!index.folder.exists());
}

#[test]
fn a_later_look_reads_what_is_new_and_forgets_what_is_gone() {
    let home = Home::new();
    let id = CLAUDE.to_string();
    let mut lines = said(CLAUDE, "/work", "first words", "ok");
    let file = home.claude(&id, "/work", &lines);
    home.codex(
        &CODEX.to_string(),
        &[codex_meta(&CODEX.to_string(), "/work"), codex_message("user", "to be removed")],
    );
    let first = index(&home);
    first.look(false);
    assert_eq!(first.state().sessions, 2);

    // Another launch goes on from what is kept.
    let index = index(&home);
    assert_eq!(index.state().sessions, 2);
    lines.push(message(&id, "user", "/work", json!("second words")));
    home.claude(&id, "/work", &lines);
    std::fs::remove_dir_all(home.0.join(".codex")).unwrap();
    std::fs::write(index.folder.join("stray.jsonl"), "x").unwrap();
    index.look(false);
    let page = index.page("claudeCode", CLAUDE, None, 10, &[]).unwrap();
    assert_eq!(page.items.iter().map(|line| line.n).collect::<Vec<_>>(), [0, 1, 2]);
    assert_eq!(index.state().sessions, 1);
    assert!(index.search(&words("to be removed"), &[]).sessions.is_empty());

    // Written anew (an earlier point of the conversation): only what it says now.
    home.claude(&id, "/work", &said(CLAUDE, "/work", "other words", "ok"));
    index.look(false);
    assert_eq!(index.page("claudeCode", CLAUDE, None, 10, &[]).unwrap().items.len(), 2);
    assert!(index.search(&words("second words"), &[]).sessions.is_empty());
    // The person's transcript removed: nothing to go on from, and nothing kept.
    std::fs::remove_file(file).unwrap();
    assert!(index.folder_of("claudeCode", CLAUDE).is_none());
    index.look(false);
    assert_eq!(index.state().sessions, 0);
    index.load();
    assert!(!index.folder.join("stray.jsonl").exists());
}

#[test]
fn a_long_session_keeps_its_newest_messages() {
    let home = Home::new();
    let id = CLAUDE.to_string();
    let count = MOST_SESSION_BYTES / 7_000 + 200;
    let lines: Vec<_> = (0..count)
        .map(|n| message(&id, "user", "/work", json!(format!("message {n} {}", "words ".repeat(1_100)))))
        .collect();
    home.claude(&id, "/work", &lines);
    let index = index(&home);
    index.look(false);
    let state = index.state();
    assert!(
        state.bytes <= MOST_SESSION_BYTES as u64 && state.bytes > MOST_SESSION_BYTES as u64 / 2,
        "{}",
        state.bytes
    );
    let page = index.page("claudeCode", CLAUDE, None, 1, &[]).unwrap();
    assert_eq!((page.last as usize, page.first > 0), (count - 1, true));
    // Messages keep their numbers when older ones go.
    assert!(page.items[0].text.starts_with(&format!("message {}", count - 1)));
}

#[test]
fn a_damaged_catalogue_is_made_again() {
    let home = Home::new();
    home.claude(&CLAUDE.to_string(), "/work", &said(CLAUDE, "/work", "hello there", "hi"));
    let first = index(&home);
    first.look(false);
    std::fs::write(first.folder.join("catalogue.json"), "{\"version\":1,").unwrap();
    let again = index(&home);
    assert_eq!(again.state().sessions, 0);
    assert_eq!(
        std::fs::read_dir(&again.folder).unwrap().count(),
        1,
        "files it doesn't name are gone"
    );
    again.look(false);
    assert_eq!(again.search(&words("hello"), &[]).sessions.len(), 1);
}

/// 2,000 sessions and 300,000 messages: `cargo test --release --lib measures_a_large_index -- --ignored --nocapture`.
#[test]
#[ignore]
fn measures_a_large_index() {
    let home = Home::new();
    let vocabulary: Vec<String> = (0..20_000u32)
        .map(|n| format!("w{:x}", n.wrapping_mul(2_654_435_761) >> 8))
        .collect();
    let mut seed = 7u32;
    let mut random = move || {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        seed >> 8
    };
    for session in 0..2_000u128 {
        let id = Uuid::from_u128(session + 1);
        let lines: Vec<_> = (0..150)
            .map(|n| {
                let mut text: String = (0..60)
                    .map(|_| vocabulary[random() as usize % vocabulary.len()].clone() + " ")
                    .collect();
                if session % 400 == 0 && n == 75 {
                    text.push_str("the needle in the haystack");
                }
                message(&id.to_string(), if n % 2 == 0 { "user" } else { "assistant" }, "/work", json!(text))
            })
            .collect();
        home.claude(&id.to_string(), "/work", &lines);
    }
    let index = index(&home);
    let began = Instant::now();
    index.look(false);
    println!("indexed in {:?}: {:?}", began.elapsed(), index.state());
    let began = Instant::now();
    index.look(false);
    println!("nothing new: {:?}", began.elapsed());
    for query in ["needle in the haystack", "nothing says this", &vocabulary[17], "w1 w2", "the"] {
        let mut times: Vec<Duration> = (0..9)
            .map(|_| {
                let began = Instant::now();
                std::hint::black_box(index.search(&words(query), &[]));
                began.elapsed()
            })
            .collect();
        times.sort();
        println!(
            "{query:?}: {} sessions, median {:?}, slowest {:?}",
            index.search(&words(query), &[]).sessions.len(),
            times[4],
            times[8]
        );
    }
}
