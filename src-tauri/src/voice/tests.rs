use std::sync::mpsc::{channel, Receiver};

use super::*;

/// Every helper the stand-in started, and what was asked of each.
#[derive(Default)]
struct Log {
    asked: Vec<String>,
    lines: Vec<Arc<Mutex<Lines>>>,
}

#[derive(Clone, Default)]
struct StandIn {
    log: Arc<Mutex<Log>>,
    missing: bool,
}

struct StandInHelper {
    number: usize,
    log: Arc<Mutex<Log>>,
}

impl Running for StandInHelper {
    fn stop(&mut self) {
        self.log.lock().unwrap().asked.push(format!("stop {}", self.number));
    }
    fn end(&mut self) {
        self.log.lock().unwrap().asked.push(format!("end {}", self.number));
    }
}

impl Helpers for StandIn {
    fn listen(&self, language: &str, lines: Lines) -> Option<Box<dyn Running>> {
        if self.missing {
            return None;
        }
        let mut log = self.log.lock().unwrap();
        let number = log.lines.len() + 1;
        log.asked.push(format!("listen {number} {language}"));
        log.lines.push(Arc::new(Mutex::new(lines)));
        let log = self.log.clone();
        Some(Box::new(StandInHelper { number, log }))
    }
    fn languages(&self) -> Option<String> {
        None
    }
}

struct Scene {
    voices: Arc<Voices>,
    helpers: StandIn,
    told: Receiver<Value>,
    start: SystemTime,
}

impl Scene {
    fn new() -> Self {
        Self::with(StandIn::default())
    }
    fn with(helpers: StandIn) -> Self {
        let (sender, told) = channel();
        let sender = Mutex::new(sender);
        let voices = Voices::new(
            Box::new(helpers.clone()),
            Box::new(move |message| sender.lock().unwrap().send(message).unwrap()),
        );
        Scene {
            voices,
            helpers,
            told,
            start: SystemTime::now(),
        }
    }
    fn at(&self, seconds: u64) -> SystemTime {
        self.start + Duration::from_secs(seconds)
    }
    fn says(&self, helper: usize, line: Option<&str>) {
        let lines = self.helpers.log.lock().unwrap().lines[helper - 1].clone();
        lines.lock().unwrap()(line);
    }
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut self.helpers.log.lock().unwrap().asked)
    }
    fn told(&self) -> Vec<Value> {
        self.told.try_iter().collect()
    }
}

#[test]
fn a_recording_goes_from_the_press_to_one_end() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    scene.says(1, Some(r#"{"event":"asking"}"#));
    scene.says(1, Some(r#"{"event":"listening"}"#));
    scene.says(1, Some(r#"{"event":"heard","text":"fix the"}"#));
    scene.voices.stop(id, true, scene.at(1));
    scene.voices.stop(id, true, scene.at(1));
    scene.says(1, Some(r#"{"event":"words","text":"Fix the login page."}"#));
    scene.says(1, Some(r#"{"event":"ended","why":"stopped"}"#));
    scene.says(1, None);
    assert_eq!(
        scene.told(),
        [
            json!({"session": id, "event": "asking"}),
            json!({"session": id, "event": "listening"}),
            json!({"session": id, "event": "heard", "text": "fix the"}),
            json!({"session": id, "event": "words", "text": "Fix the login page."}),
            json!({"session": id, "event": "ended", "why": "stopped"}),
        ]
    );
    assert_eq!(scene.asked(), ["listen 1 en-US", "stop 1", "end 1"]);
    assert!(!scene.voices.here(id, scene.at(2)));
}

#[test]
fn one_recording_at_a_time_and_the_old_ones_words_go_nowhere() {
    let scene = Scene::new();
    let first = scene.voices.start("en-US", scene.at(0)).unwrap();
    let second = scene.voices.start("tr-TR", scene.at(1)).unwrap();
    assert_ne!(first, second);
    // The first is over before the second opens.
    assert_eq!(scene.asked(), ["listen 1 en-US", "end 1", "listen 2 tr-TR"]);
    scene.says(1, Some(r#"{"event":"words","text":"late"}"#));
    scene.says(1, None);
    scene.voices.stop(first, false, scene.at(2));
    assert!(!scene.voices.here(first, scene.at(2)));
    assert!(scene.voices.here(second, scene.at(2)));
    assert_eq!(scene.told(), [json!({"session": first, "event": "ended", "why": "stopped"})]);
}

#[test]
fn sending_or_leaving_ends_it_without_waiting_for_words() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    scene.voices.stop(id, false, scene.at(1));
    assert_eq!(scene.asked(), ["listen 1 en-US", "end 1"]);
    scene.says(1, Some(r#"{"event":"words","text":"late"}"#));
    assert_eq!(scene.told(), [json!({"session": id, "event": "ended", "why": "stopped"})]);
}

#[test]
fn a_page_that_stops_answering_closes_the_microphone() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    for second in 1..=60 {
        assert!(scene.voices.here(id, scene.at(second)));
        assert!(scene.voices.look(id, scene.at(second)));
    }
    let gone = (61..).find(|&second| !scene.voices.look(id, scene.at(second))).unwrap();
    assert_eq!(gone, 71);
    assert_eq!(scene.asked().last().unwrap(), "end 1");
    assert_eq!(scene.told().last().unwrap()["why"], "stopped");
}

#[test]
fn it_ends_after_the_longest_time_even_if_the_helper_doesnt() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    let over = (1..).find(|&second| {
        scene.voices.here(id, scene.at(second));
        !scene.voices.look(id, scene.at(second))
    });
    assert_eq!(over, Some(311));
    assert_eq!(scene.told().last().unwrap()["why"], "time");
}

#[test]
fn a_mac_that_slept_ends_it() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    assert!(scene.voices.look(id, scene.at(1)));
    scene.voices.here(id, scene.at(3600));
    assert!(!scene.voices.look(id, scene.at(3600)));
    assert_eq!(scene.told().last().unwrap()["why"], "sleep");
    let id = scene.voices.start("en-US", scene.at(4000)).unwrap();
    scene.voices.end(End::Sleep);
    assert!(!scene.voices.look(id, scene.at(4001)));
    assert_eq!(
        scene.told().last().unwrap(),
        &json!({"session": id, "event": "ended", "why": "sleep"})
    );
}

#[test]
fn last_words_that_never_settle_dont_keep_the_helper() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    scene.voices.stop(id, true, scene.at(1));
    for second in 1..=7 {
        assert!(scene.voices.look(id, scene.at(second)), "{second}");
    }
    assert!(!scene.voices.look(id, scene.at(8)));
    assert_eq!(scene.asked().last().unwrap(), "end 1");
}

#[test]
fn a_helper_that_crashes_or_isnt_there_says_so() {
    let scene = Scene::new();
    let id = scene.voices.start("en-US", scene.at(0)).unwrap();
    scene.says(1, None);
    assert_eq!(scene.told(), [json!({"session": id, "event": "ended", "why": "failed"})]);
    let scene = Scene::with(StandIn {
        missing: true,
        ..StandIn::default()
    });
    assert_eq!(scene.voices.start("en-US", scene.at(0)).unwrap_err().reason, "voiceFailed");
    assert!(scene.told().is_empty());
}

#[test]
fn a_language_is_the_only_thing_the_page_gives_the_helper() {
    let scene = Scene::new();
    for id in ["en-US", "tr-TR", "zh-Hant-TW", "yue-HK", "es-419"] {
        assert!(scene.voices.start(id, scene.at(0)).is_ok(), "{id}");
    }
    scene.asked();
    scene.voices.end(End::Stopped);
    scene.asked();
    for id in [
        "",
        "e",
        "en US",
        "--help",
        "en-",
        "../en",
        "en-US\n",
        "english",
        "en-US-x-a",
        "en;ls",
    ] {
        assert!(scene.voices.start(id, scene.at(0)).is_err(), "{id:?}");
    }
    assert!(scene.asked().is_empty());
}

#[test]
fn only_what_the_helper_may_say_is_read() {
    assert_eq!(
        read(r#"{"event":"heard","text":"a\nb\u0007c"}"#),
        Some(Said::Heard { text: "a b c".into() })
    );
    assert_eq!(
        read(r#"{"event":"ended","why":"noMicrophone"}"#),
        Some(Said::Ended { why: End::NoMicrophone })
    );
    let long = format!(r#"{{"event":"words","text":"{}"}}"#, "a".repeat(WORDS + 5));
    assert!(matches!(read(&long), Some(Said::Words { text }) if text.len() == WORDS));
    for line in [
        "",
        "listening",
        r#"{"event":"refused"}"#,
        r#"{"event":"ended","why":"other"}"#,
        r#"{"event":"heard"}"#,
        "[]",
    ] {
        assert_eq!(read(line), None, "{line}");
    }
}

#[test]
fn languages_are_bounded_and_checked() {
    let line = r#"{"languages":[{"id":"en-US","name":"English (United States)","state":"ready"},{"id":"../x","name":"No","state":"ready"},{"id":"tr-TR","name":"Turkish (Türkiye)","state":"missing"}]}"#;
    let list = languages_in(line).unwrap();
    assert_eq!(list.iter().map(|one| one.id.as_str()).collect::<Vec<_>>(), ["en-US", "tr-TR"]);
    assert_eq!(list[1].state, LanguageState::Missing);
    assert!(languages_in(r#"{"event":"refused"}"#).is_none());
    let many: Vec<Value> = (0..40).map(|_| json!({"id":"en-US","name":"English","state":"ready"})).collect();
    assert_eq!(languages_in(&json!({ "languages": many }).to_string()).unwrap().len(), 12);
}

#[test]
fn it_is_offered_only_on_macos_26_with_the_helper() {
    assert_eq!(support(Some(27), true), "ready");
    assert_eq!(support(Some(26), true), "ready");
    assert_eq!(support(Some(26), false), "none", "a build without the helper");
    assert_eq!(support(Some(15), true), "system");
    assert_eq!(support(Some(14), false), "system");
    assert_eq!(support(None, false), "none", "Windows and Linux");
}

#[test]
fn only_vix_codes_own_windows_count() {
    assert!(own("main"));
    assert!(own("extra-3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b"));
    for label in [
        "extra-",
        "extra-1",
        "browser-1",
        "preview-3f2b8c1e-5a4d-4e6f-8a9b-0c1d2e3f4a5b",
        "Main",
    ] {
        assert!(!own(label), "{label}");
    }
}
