//! Voice input (docs/architecture.md › Voice input, docs/security-notes.md › The microphone): speech into words for a
//! message box. The microphone and macOS's recogniser are in a helper of their own, `Vix Code Voice.app` (voice/ in the
//! repository), which holds the one microphone permission; this process never opens a microphone and has no entitlement
//! for it. One helper runs for one recording, and one recording at a time in all of Vix Code.
//!
//! A recording starts only from the main window's page (the extra windows are drawn by it) while one of Vix Code's own
//! windows is in front. It ends when the page says so, when any of those windows closes or the page reloads, when the
//! page stops answering (`voice_here`), when the Mac sleeps, after the longest time, and with Vix Code itself: the
//! helper ends when its input closes. Words go to the main window's page and nowhere else; none is kept or logged.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, Window, WindowEvent};

use crate::failure::Failure;

#[cfg(target_os = "macos")]
mod copy;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(test)]
mod tests;

/// The helper closes the microphone after five minutes (voice/Sources/Session.swift); this is if it didn't.
const LONGEST: Duration = Duration::from_secs(310);
/// How long the page may be silent. It says it's there every two seconds (voiceStore.ts).
const SILENT: Duration = Duration::from_secs(10);
/// How long the last words may take after a stop.
const SETTLING: Duration = Duration::from_secs(6);
/// Between two looks a second apart, more than this means the Mac slept.
const SLEPT: Duration = Duration::from_secs(5);
const TICK: Duration = Duration::from_secs(1);
/// The most words one message from the helper carries: a message box's own limit.
const WORDS: usize = 20_000;

/// Why a recording ended. The page has the sentence for each (model/voice.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum End {
    Stopped,
    Time,
    Sleep,
    Denied,
    Restricted,
    NoMicrophone,
    Device,
    Language,
    Failed,
}

/// One line from the helper.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Said {
    Asking,
    Listening,
    Heard { text: String },
    Words { text: String },
    Ended { why: End },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Language {
    id: String,
    name: String,
    state: LanguageState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum LanguageState {
    Ready,
    Missing,
    Unsupported,
}

/// A line the helper may say, with its words made plain (one line, no control characters) and bounded.
fn read(line: &str) -> Option<Said> {
    let plain = |text: String| -> String { text.chars().map(|c| if c.is_control() { ' ' } else { c }).take(WORDS).collect() };
    Some(match serde_json::from_str(line).ok()? {
        Said::Heard { text } => Said::Heard { text: plain(text) },
        Said::Words { text } => Said::Words { text: plain(text) },
        other => other,
    })
}

fn languages_in(line: &str) -> Option<Vec<Language>> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct List {
        languages: Vec<Language>,
    }
    let mut list = serde_json::from_str::<List>(line).ok()?.languages;
    list.retain(|one| language_id(&one.id) && one.name.chars().count() <= 80 && !one.name.chars().any(char::is_control));
    list.truncate(12);
    Some(list)
}

/// "en-US", "zh-Hant-TW": the one thing the page gives the helper.
fn language_id(id: &str) -> bool {
    let mut parts = id.split('-');
    let first = parts.next().unwrap_or_default();
    (2..=3).contains(&first.len())
        && first.bytes().all(|b| b.is_ascii_alphabetic())
        && id.len() <= 35
        && parts.all(|part| (2..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// The helper of one recording. Dropping it closes its input, which ends it too.
pub(crate) trait Running: Send {
    /// Closes the microphone and lets the last words settle.
    fn stop(&mut self);
    /// Ends it now, whatever it's doing.
    fn end(&mut self);
}

type Lines = Box<dyn Fn(Option<&str>) + Send>;

pub(crate) trait Helpers: Send + Sync {
    /// Starts one recording. `lines` gets each line it says, then `None` once it's gone.
    fn listen(&self, language: &str, lines: Lines) -> Option<Box<dyn Running>>;
    /// What the helper answers about the person's languages; opens no microphone.
    fn languages(&self) -> Option<String>;
}

struct Recording {
    id: u64,
    helper: Box<dyn Running>,
    started: SystemTime,
    /// The page's last sign of life, and this module's last look.
    page: SystemTime,
    looked: SystemTime,
    stopping: Option<SystemTime>,
}

type Tell = Box<dyn Fn(Value) + Send + Sync>;

struct Voice {
    tell: Tell,
    now: Option<Recording>,
}

/// `Voice` behind its lock, with the ids it gives out.
pub(crate) struct Voices {
    helpers: Box<dyn Helpers>,
    voice: Mutex<Voice>,
    next: AtomicU64,
}

impl Voices {
    pub(crate) fn new(helpers: Box<dyn Helpers>, tell: Tell) -> Arc<Self> {
        Arc::new(Voices {
            helpers,
            voice: Mutex::new(Voice { tell, now: None }),
            next: AtomicU64::new(1),
        })
    }

    fn start(self: &Arc<Self>, language: &str, now: SystemTime) -> Result<u64, Failure> {
        if !language_id(language) {
            return Err(Failure::invalid("That isn't a language."));
        }
        let mut voice = self.voice.lock().unwrap();
        // One at a time: the one before is over before this one opens anything.
        voice.end(End::Stopped);
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mine = Arc::downgrade(self);
        let lines = move |line: Option<&str>| {
            let Some(voices) = mine.upgrade() else { return };
            let mut voice = voices.voice.lock().unwrap();
            match line {
                Some(line) => read(line).into_iter().for_each(|said| voice.heard(id, said)),
                None => voice.heard(id, Said::Ended { why: End::Failed }),
            }
        };
        let Some(helper) = self.helpers.listen(language, Box::new(lines)) else {
            return Err(Failure::new("voiceFailed", "Voice input couldn't start. Try again."));
        };
        voice.now = Some(Recording {
            id,
            helper,
            started: now,
            page: now,
            looked: now,
            stopping: None,
        });
        Ok(id)
    }

    /// The person stopped (`settle`: their last words may still come), or the message went.
    fn stop(&self, id: u64, settle: bool, now: SystemTime) {
        let mut voice = self.voice.lock().unwrap();
        match &mut voice.now {
            Some(recording) if recording.id == id && settle => {
                if recording.stopping.is_none() {
                    recording.stopping = Some(now);
                    recording.helper.stop();
                }
            }
            Some(recording) if recording.id == id => voice.end(End::Stopped),
            _ => {}
        }
    }

    /// The page is still there and still shows it. False: that recording is over.
    fn here(&self, id: u64, now: SystemTime) -> bool {
        match &mut self.voice.lock().unwrap().now {
            Some(recording) if recording.id == id => {
                recording.page = now;
                true
            }
            _ => false,
        }
    }

    pub(crate) fn end(&self, why: End) {
        self.voice.lock().unwrap().end(why);
    }

    /// Ends a recording that outlived its page, its time or the Mac being awake. False once `id` is over.
    fn look(&self, id: u64, now: SystemTime) -> bool {
        let mut voice = self.voice.lock().unwrap();
        let Some(recording) = voice.now.as_mut().filter(|recording| recording.id == id) else {
            return false;
        };
        // A clock set back counts as no time at all; the helper keeps its own.
        let since = |then: SystemTime| now.duration_since(then).unwrap_or_default();
        let why = if since(recording.looked) > SLEPT {
            Some(End::Sleep)
        } else if since(recording.started) > LONGEST {
            Some(End::Time)
        } else if since(recording.page) > SILENT || recording.stopping.is_some_and(|then| since(then) > SETTLING) {
            Some(End::Stopped)
        } else {
            None
        };
        recording.looked = now;
        if let Some(why) = why {
            voice.end(why);
        }
        voice.now.is_some()
    }
}

impl Voice {
    fn heard(&mut self, id: u64, said: Said) {
        // Words from one that's over (another started, the message went) belong nowhere.
        if self.now.as_ref().is_none_or(|recording| recording.id != id) {
            return;
        }
        if let Said::Ended { why } = said {
            return self.end(why);
        }
        self.say(id, &said);
    }

    fn end(&mut self, why: End) {
        if let Some(mut recording) = self.now.take() {
            recording.helper.end();
            self.say(recording.id, &Said::Ended { why });
        }
    }

    fn say(&self, id: u64, said: &Said) {
        let mut message = json!(said);
        message["session"] = json!(id);
        (self.tell)(message);
    }
}

/// Whether this Mac can do it: `ready`, `system` (macOS before 26), or `none` (another system, or a build without the
/// helper, as `tauri dev` is).
fn support(system: Option<isize>, helper: bool) -> &'static str {
    match system {
        Some(major) if helper && major >= 26 => "ready",
        Some(major) if major < 26 => "system",
        _ => "none",
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Settings {
    Microphone,
    Dictation,
}

impl Settings {
    /// System Settings › Privacy & Security › Microphone, and › Keyboard, where Dictation and its languages are.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn link(self) -> &'static str {
        match self {
            Settings::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
            Settings::Dictation => "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation",
        }
    }
}

/// The main window and the extra ones it draws; never a lane's browser or a preview window.
fn own(label: &str) -> bool {
    label == "main" || crate::extra_windows::is_extra(label)
}

/// `folder`: where the Mac's helper is run from (voice/macos.rs).
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub(crate) fn install(app: &AppHandle, folder: std::path::PathBuf) {
    let page = app.clone();
    let tell: Tell = Box::new(move |message| {
        let _ = page.emit_to("main", "voice://said", message);
    });
    #[cfg(target_os = "macos")]
    let helpers: Box<dyn Helpers> = Box::new(macos::Bundled { folder });
    #[cfg(not(target_os = "macos"))]
    let helpers: Box<dyn Helpers> = Box::new(Nowhere);
    let voices = Voices::new(helpers, tell);
    #[cfg(target_os = "macos")]
    macos::on_sleep(&voices);
    app.manage(voices);
}

#[cfg(not(target_os = "macos"))]
struct Nowhere;

#[cfg(not(target_os = "macos"))]
impl Helpers for Nowhere {
    fn listen(&self, _: &str, _: Lines) -> Option<Box<dyn Running>> {
        None
    }
    fn languages(&self) -> Option<String> {
        None
    }
}

/// A window closed, the page reloaded, or Vix Code is quitting: nothing listens after it.
pub(crate) fn close(app: &AppHandle) {
    if let Some(voices) = app.try_state::<Arc<Voices>>() {
        voices.end(End::Stopped);
    }
}

pub(crate) fn on_event(window: &Window, event: &WindowEvent) {
    if own(window.label()) && matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
        close(window.app_handle());
    }
}

#[tauri::command]
pub(crate) fn voice_support() -> &'static str {
    #[cfg(target_os = "macos")]
    return support(Some(macos::system()), macos::helper().is_some());
    #[cfg(not(target_os = "macos"))]
    support(None, false)
}

/// The person's languages and whether each is on this Mac. Opens no microphone and asks nobody.
#[tauri::command]
pub(crate) async fn voice_languages(voices: State<'_, Arc<Voices>>) -> Result<Vec<Language>, Failure> {
    let voices = voices.inner().clone();
    let line = tauri::async_runtime::spawn_blocking(move || voices.helpers.languages())
        .await
        .ok()
        .flatten();
    line.as_deref()
        .and_then(languages_in)
        .ok_or_else(|| Failure::new("voiceFailed", "Voice input couldn't start. Try again."))
}

/// Opens the microphone, after macOS's own question the first time. Only for the main window's page, and only while
/// the person has one of Vix Code's own windows in front.
#[tauri::command]
pub(crate) async fn voice_start(window: WebviewWindow, voices: State<'_, Arc<Voices>>, language: String) -> Result<u64, Failure> {
    let windows = window.app_handle().webview_windows();
    let front = windows.iter().any(|(label, one)| own(label) && one.is_focused().unwrap_or(false));
    if window.label() != "main" || !front {
        return Err(Failure::new(
            "voiceNotInFront",
            "Voice input starts from a Vix Code window in front.",
        ));
    }
    let id = voices.start(&language, SystemTime::now())?;
    let voices = voices.inner().clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TICK).await;
            if !voices.look(id, SystemTime::now()) {
                break;
            }
        }
    });
    Ok(id)
}

#[tauri::command]
pub(crate) fn voice_stop(voices: State<'_, Arc<Voices>>, session: u64, settle: bool) {
    voices.stop(session, settle, SystemTime::now());
}

#[tauri::command]
pub(crate) fn voice_here(voices: State<'_, Arc<Voices>>, session: u64) -> bool {
    voices.here(session, SystemTime::now())
}

#[tauri::command]
pub(crate) fn voice_open_settings(place: Settings) {
    #[cfg(target_os = "macos")]
    macos::open(place.link());
    #[cfg(not(target_os = "macos"))]
    let _ = place;
}
