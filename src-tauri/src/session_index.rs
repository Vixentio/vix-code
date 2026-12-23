//! The index over the person's Claude Code and Codex sessions from outside Vix Code (outside_sessions.rs): what was
//! said in them, in Vix Code's own folder, so a search doesn't read those CLIs' files as the person types. It is
//! derived data: made only while the switch is on, a little at a time in the background, bounded, readable only by the
//! person, and removed whole when the switch goes off (docs/security-notes.md › Sessions from outside Vix Code).
//!
//! `SessionIndex/<environment>/` holds `catalogue.json` (each session, and how far its transcript has been read) and one
//! `<agent>-<session>.jsonl` per session: a line per message, with anything that looks like a password or a key already
//! taken out. A search reads those files (needle.rs). A plain scan is enough: a word or phrase in 300,000 messages of 2,000
//! sessions takes about 0.05 seconds, two very common words apart about 0.25 (`measures_a_large_index`), so there is no
//! database to ship or to keep whole.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::confirm::display_name;
use crate::failure::Failure;
use crate::needle::{snippet, Needle};
use crate::outside_sessions::{self as outside, Mark, Own, Source, READERS};
use crate::projects::Project;
use crate::restore::write_atomically;
use crate::terminal_saved::redact;

/// Sessions kept, newest first, and the bytes of all of them together.
const MOST_SESSIONS: usize = 10_000;
const MOST_BYTES: u64 = 256 * 1024 * 1024;
/// One session's file; past it the oldest messages go.
const MOST_SESSION_BYTES: usize = 4 * 1024 * 1024;
/// One message, in characters; a longer one is cut and says so.
const MOST_TEXT: usize = 8_000;
const MOST_TITLE: usize = 120;
/// Matching lines a search answers for one session.
const LINES: usize = 3;
/// Sessions a search answers, and messages one page of a session holds.
pub(crate) const MOST_FOUND: usize = 100;
pub(crate) const MOST_PAGE: usize = 200;
const SEARCH_THREADS: usize = 4;
/// The first look of a launch waits for the app to settle, unless a search asks sooner.
const AFTER_LAUNCH: Duration = Duration::from_secs(60);
/// Between looks for new sessions while nobody searches.
const AGAIN: Duration = Duration::from_secs(15 * 60);
/// A search asks for a fresh look when the last one is older than this.
const FRESH: Duration = Duration::from_secs(20);
const VERSION: u32 = 1;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

type Key = (String, Uuid);

/// One session as the catalogue keeps it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Entry {
    path: Vec<String>,
    size: u64,
    changed: u64,
    mark: Mark,
    /// Not a conversation of the person's (Vix Code's own run, a helper's): never read again.
    #[serde(default)]
    skip: bool,
    #[serde(default)]
    folder: Option<String>,
    #[serde(default)]
    title: Option<String>,
    /// Its first words, for one without a title.
    #[serde(default)]
    opening: Option<String>,
    #[serde(default)]
    messages: u32,
    /// The next message's number: messages keep theirs when older ones go.
    #[serde(default)]
    next: u32,
    #[serde(default)]
    updated: u64,
    #[serde(default)]
    bytes: u64,
}

impl Entry {
    fn listed(&self) -> bool {
        !self.skip && self.messages > 0 && self.folder.is_some()
    }

    fn name(&self) -> String {
        self.title
            .as_deref()
            .or(self.opening.as_deref())
            .filter(|title| !title.is_empty())
            .unwrap_or("Untitled session")
            .to_owned()
    }
}

#[derive(Serialize, Deserialize)]
struct Catalogue {
    version: u32,
    read_at: Option<u64>,
    sessions: Vec<Kept>,
}

#[derive(Serialize, Deserialize)]
struct Kept {
    agent: String,
    session: Uuid,
    #[serde(flatten)]
    entry: Entry,
}

/// A message as its line holds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Line {
    pub n: u32,
    pub you: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
    pub text: String,
    /// The message was longer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct FoundLine {
    pub n: u32,
    pub you: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<u64>,
    pub snippet: String,
    /// Where in the message the words are, in bytes.
    #[serde(skip)]
    pub start: usize,
}

/// A session as the window lists it. Its folder's path stays here: the window gets a name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Session {
    pub agent: String,
    pub session: Uuid,
    pub title: String,
    /// The project in Vix Code whose folder it worked in, or in a folder of.
    pub project: Option<Uuid>,
    /// That project's name, else the folder's.
    pub place: String,
    pub messages: u32,
    pub updated: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Hit {
    #[serde(flatten)]
    pub session: Session,
    /// Some line says the words as one phrase.
    pub whole: bool,
    pub lines: Vec<FoundLine>,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct Answer {
    pub sessions: Vec<Hit>,
    pub truncated: bool,
}

#[derive(Default)]
pub(crate) struct Query<'a> {
    pub words: &'a str,
    /// Only sessions of this project (its folder, or one inside it).
    pub project: Option<Uuid>,
    pub agent: Option<&'a str>,
    /// Only messages at or after this time, in milliseconds.
    pub since: Option<u64>,
    pub limit: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    #[serde(flatten)]
    pub session: Session,
    pub items: Vec<Line>,
    /// The first and last message kept of it.
    pub first: u32,
    pub last: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct State {
    pub sessions: usize,
    pub messages: u64,
    pub bytes: u64,
    /// When the last look ended, in milliseconds.
    pub read_at: Option<u64>,
    /// While it reads: sessions looked at, of how many.
    pub reading: Option<(usize, usize)>,
    /// Transcripts the last look couldn't read.
    pub unreadable: usize,
    /// The index itself couldn't be written.
    pub failed: bool,
}

#[derive(Default)]
struct Inner {
    entries: BTreeMap<Key, Entry>,
    read_at: Option<u64>,
    reading: Option<(usize, usize)>,
    unreadable: usize,
    failed: bool,
}

#[derive(Default)]
struct Work {
    on: bool,
    wanted: bool,
    running: bool,
}

pub(crate) struct SessionIndex {
    folder: PathBuf,
    home: PathBuf,
    own: Own,
    inner: Mutex<Inner>,
    /// Counts how often the index was switched or removed. A look that began before writes nothing more.
    era: AtomicU64,
    /// Held to write or remove the folder's files, so nothing is written after they were removed.
    files: Mutex<()>,
    work: Mutex<Work>,
    bell: Condvar,
}

impl SessionIndex {
    /// `own`: folders whose sessions are Vix Code's own runs.
    pub(crate) fn new(folder: PathBuf, home: PathBuf, own: Vec<PathBuf>) -> Arc<Self> {
        let resolved = own.iter().filter_map(|path| dunce::canonicalize(path).ok()).collect::<Vec<_>>();
        Arc::new(SessionIndex {
            folder,
            home,
            own: Own([own, resolved].concat()),
            inner: Mutex::default(),
            era: AtomicU64::new(0),
            files: Mutex::default(),
            work: Mutex::default(),
            bell: Condvar::new(),
        })
    }

    fn file(&self, key: &Key) -> PathBuf {
        self.folder.join(format!("{}-{}.jsonl", key.0, key.1))
    }

    // MARK: On and off

    /// Turns the index on (and starts looking in the background) or off (and removes it).
    pub(crate) fn set(self: &Arc<Self>, on: bool) {
        self.switch(on, true);
    }

    /// The same at launch, where the first look can wait.
    pub(crate) fn go_on(self: &Arc<Self>, on: bool) {
        self.switch(on, false);
    }

    fn switch(self: &Arc<Self>, on: bool, now: bool) {
        if !on {
            self.work.lock().unwrap().on = false;
            self.bell.notify_all();
            self.remove();
            return;
        }
        if !self.work.lock().unwrap().on {
            self.load();
        }
        let mut work = self.work.lock().unwrap();
        work.on = true;
        work.wanted = now;
        if !work.running {
            work.running = true;
            let index = self.clone();
            let started = std::thread::Builder::new().name("session-index".into()).spawn(move || index.run());
            work.running = started.is_ok();
        }
        self.bell.notify_all();
    }

    fn is_on(&self) -> bool {
        self.work.lock().unwrap().on
    }

    /// Looks again soon, unless it just did.
    pub(crate) fn refresh(&self) {
        let read_at = self.inner.lock().unwrap().read_at;
        if read_at.is_none_or(|at| now().saturating_sub(at) > FRESH.as_millis() as u64) {
            self.work.lock().unwrap().wanted = true;
            self.bell.notify_all();
        }
    }

    fn remove(&self) {
        self.era.fetch_add(1, Ordering::SeqCst);
        let _files = self.files.lock().unwrap();
        *self.inner.lock().unwrap() = Inner::default();
        // Only a folder of ours: never through a link.
        if std::fs::symlink_metadata(&self.folder).is_ok_and(|found| found.is_dir()) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    pub(crate) fn state(&self) -> State {
        if !self.is_on() {
            return State::default();
        }
        let inner = self.inner.lock().unwrap();
        let listed = || inner.entries.values().filter(|entry| entry.listed());
        State {
            sessions: listed().count(),
            messages: listed().map(|entry| u64::from(entry.messages)).sum(),
            bytes: listed().map(|entry| entry.bytes).sum(),
            read_at: inner.read_at,
            reading: inner.reading,
            unreadable: inner.unreadable,
            failed: inner.failed,
        }
    }

    // MARK: In the background

    fn run(self: Arc<Self>) {
        quietly();
        let mut wait = AFTER_LAUNCH;
        loop {
            {
                let mut work = self.work.lock().unwrap();
                while work.on && !work.wanted {
                    let (next, waited) = self.bell.wait_timeout(work, wait).unwrap();
                    work = next;
                    work.wanted |= waited.timed_out();
                }
                if !work.on {
                    work.running = false;
                    return;
                }
                work.wanted = false;
            }
            wait = AGAIN;
            self.look(true);
        }
    }

    /// Rests twice as long as the last piece of work took, so reading never holds more than a third of one core.
    fn rest(&self, worked: Duration) {
        let work = self.work.lock().unwrap();
        if work.on {
            let _ = self
                .bell
                .wait_timeout_while(work, (worked * 2).clamp(Duration::from_millis(2), Duration::from_secs(2)), |work| {
                    work.on
                });
        }
    }

    /// One look: lists the transcripts, reads what is new in them (newest first) and forgets the ones that are gone.
    pub(crate) fn look(&self, gently: bool) {
        let era = self.era.load(Ordering::SeqCst);
        let mut sources: Vec<Source> = READERS
            .iter()
            .flat_map(|reader| outside::list(&self.home, reader, &self.own))
            .collect();
        sources.sort_by_key(|source| std::cmp::Reverse(source.changed));
        // The same session twice (a copy in another folder): the newest counts.
        let mut seen = HashSet::new();
        sources.retain(|source| seen.insert((source.agent.to_owned(), source.session)));
        let mut unreadable = 0;
        let mut total = 0;
        let mut kept = HashSet::new();
        let mut saved = Instant::now();
        let mut failed = false;
        for (index, source) in sources.iter().enumerate() {
            if self.era.load(Ordering::SeqCst) != era {
                return;
            }
            if index >= MOST_SESSIONS || total >= MOST_BYTES {
                break;
            }
            let key = (source.agent.to_owned(), source.session);
            let known = {
                let mut inner = self.inner.lock().unwrap();
                inner.reading = Some((index, sources.len()));
                inner.entries.get(&key).cloned()
            };
            let same = known.as_ref().is_some_and(|entry| {
                entry.path == source.path && (entry.skip || (entry.size == source.size && entry.changed == source.changed))
            });
            let began = Instant::now();
            let entry = if same {
                known.map(Ok)
            } else {
                Some(self.take(era, &key, source, known))
            };
            match entry {
                Some(Ok(entry)) => {
                    total += entry.bytes;
                    if !same {
                        let _files = self.files.lock().unwrap();
                        if self.era.load(Ordering::SeqCst) != era {
                            return;
                        }
                        self.inner.lock().unwrap().entries.insert(key.clone(), entry);
                    }
                }
                Some(Err(failure)) if failure.reason == "storage" => {
                    failed = true;
                    break;
                }
                // What was kept of it stays; the next look tries again.
                _ => unreadable += 1,
            }
            kept.insert(key);
            if !same {
                if saved.elapsed() > Duration::from_secs(5) {
                    self.save(era);
                    saved = Instant::now();
                }
                if gently {
                    self.rest(began.elapsed());
                }
            }
        }
        {
            let _files = self.files.lock().unwrap();
            if self.era.load(Ordering::SeqCst) != era {
                return;
            }
            let mut inner = self.inner.lock().unwrap();
            if !failed {
                let gone: Vec<Key> = inner.entries.keys().filter(|key| !kept.contains(*key)).cloned().collect();
                for key in gone {
                    inner.entries.remove(&key);
                    let _ = std::fs::remove_file(self.file(&key));
                }
            }
            inner.reading = None;
            inner.read_at = Some(now());
            inner.unreadable = unreadable;
            inner.failed = failed;
        }
        self.save(era);
    }

    /// Reads what one transcript gained and keeps it.
    fn take(&self, era: u64, key: &Key, source: &Source, known: Option<Entry>) -> Result<Entry, Failure> {
        let mut entry = known.filter(|known| known.path == source.path).unwrap_or_default();
        let mut lines: Vec<u8> = Vec::new();
        let mut loaded = false;
        loop {
            if self.era.load(Ordering::SeqCst) != era {
                return Err(Failure::new("cancelled", "The index was turned off."));
            }
            let from = entry.mark.clone();
            let read = outside::read(&self.home, source, &from, &self.own)?;
            if read.anew {
                entry = Entry::default();
                lines.clear();
            } else if !loaded {
                lines = std::fs::read(self.file(key)).unwrap_or_default();
            }
            loaded = true;
            entry.path = source.path.clone();
            entry.size = source.size;
            entry.changed = source.changed;
            let still = read.mark.offset == from.offset;
            entry.mark = read.mark;
            if read.talk.skip {
                let _files = self.files.lock().unwrap();
                let _ = std::fs::remove_file(self.file(key));
                return Ok(Entry {
                    path: entry.path,
                    size: entry.size,
                    changed: entry.changed,
                    skip: true,
                    ..Entry::default()
                });
            }
            if let Some(folder) = read.talk.folder {
                entry.folder.get_or_insert(folder);
            }
            if let Some(title) = read.talk.title {
                entry.title = Some(display_name(&redact(&title), MOST_TITLE));
            }
            for said in read.talk.said {
                let clean = redact(&plain(&said.text));
                if entry.opening.is_none() && said.you {
                    entry.opening = Some(display_name(&clean, MOST_TITLE));
                }
                let end = clean.char_indices().nth(MOST_TEXT).map(|(at, _)| at);
                let line = Line {
                    n: entry.next,
                    you: said.you,
                    at: said.at,
                    text: clean[..end.unwrap_or(clean.len())].to_owned(),
                    cut: end.is_some(),
                };
                entry.next += 1;
                entry.messages += 1;
                entry.updated = entry.updated.max(said.at.unwrap_or(0));
                if serde_json::to_writer(&mut lines, &line).is_ok() {
                    lines.push(b'\n');
                }
                if lines.len() > MOST_SESSION_BYTES {
                    let start = memchr::memchr(b'\n', &lines[MOST_SESSION_BYTES / 4..]).map_or(0, |at| MOST_SESSION_BYTES / 4 + at + 1);
                    lines.drain(..start);
                }
            }
            if still || entry.mark.offset >= source.size {
                break;
            }
        }
        if entry.updated == 0 {
            entry.updated = source.changed;
        }
        entry.bytes = lines.len() as u64;
        self.write(era, &self.file(key), &lines)?;
        Ok(entry)
    }

    /// Writes a file of the index, unless it was removed since `era`.
    fn write(&self, era: u64, file: &Path, data: &[u8]) -> Result<(), Failure> {
        let _files = self.files.lock().unwrap();
        if self.era.load(Ordering::SeqCst) != era {
            return Err(Failure::new("cancelled", "The index was turned off."));
        }
        let storage = || Failure::new("storage", "Vix Code couldn't write its index of your sessions.");
        if !self.folder.is_dir() {
            std::fs::create_dir_all(&self.folder).map_err(|_| storage())?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&self.folder, std::fs::Permissions::from_mode(0o700)).map_err(|_| storage())?;
            }
        }
        write_atomically(file, data).map_err(|_| storage())
    }

    fn save(&self, era: u64) {
        let catalogue = {
            let inner = self.inner.lock().unwrap();
            Catalogue {
                version: VERSION,
                read_at: inner.read_at,
                sessions: inner
                    .entries
                    .iter()
                    .map(|((agent, session), entry)| Kept {
                        agent: agent.clone(),
                        session: *session,
                        entry: entry.clone(),
                    })
                    .collect(),
            }
        };
        if let Ok(data) = serde_json::to_vec(&catalogue) {
            let _ = self.write(era, &self.folder.join("catalogue.json"), &data);
        }
    }

    /// The catalogue of an earlier launch. One that doesn't read, or files it doesn't name, count for nothing.
    fn load(&self) {
        let found = std::fs::read(self.folder.join("catalogue.json"))
            .ok()
            .and_then(|data| serde_json::from_slice::<Catalogue>(&data).ok())
            .filter(|catalogue| catalogue.version == VERSION);
        let _files = self.files.lock().unwrap();
        let mut inner = self.inner.lock().unwrap();
        *inner = Inner::default();
        if let Some(catalogue) = found {
            inner.read_at = catalogue.read_at;
            inner.entries = catalogue
                .sessions
                .into_iter()
                .filter(|kept| outside::reader(&kept.agent).is_some())
                .map(|kept| ((kept.agent, kept.session), kept.entry))
                .collect();
        }
        let names: HashSet<String> = inner
            .entries
            .keys()
            .map(|(agent, session)| format!("{agent}-{session}.jsonl"))
            .chain(["catalogue.json".to_owned()])
            .collect();
        for entry in std::fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            if entry.file_name().to_str().is_none_or(|name| !names.contains(name)) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    // MARK: Searching

    /// The sessions that say the words: those with the phrase first, newest first, then those with the words apart.
    pub(crate) fn search(&self, query: &Query, projects: &[Project]) -> Answer {
        let limit = query.limit.min(MOST_FOUND);
        let Some(needle) = Needle::new(query.words).filter(|_| limit > 0 && self.is_on()) else {
            return Answer::default();
        };
        let era = self.era.load(Ordering::SeqCst);
        let mut sessions: Vec<(Key, Session)> = {
            let inner = self.inner.lock().unwrap();
            inner
                .entries
                .iter()
                .filter(|((agent, _), entry)| {
                    entry.listed() && query.agent.is_none_or(|only| only == agent) && query.since.is_none_or(|since| entry.updated >= since)
                })
                .map(|(key, entry)| (key.clone(), session(key, entry, projects)))
                .filter(|(_, session)| query.project.is_none() || session.project == query.project)
                .collect()
        };
        sessions.sort_by_key(|(_, session)| std::cmp::Reverse(session.updated));
        let next = AtomicUsize::new(0);
        let enough = AtomicUsize::new(0);
        let found = Mutex::new(Vec::new());
        let threads = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(SEARCH_THREADS)
            .min(sessions.len().max(1));
        std::thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(|| loop {
                    // Taken newest first, so once there are enough phrases nothing older can come before them.
                    let index = next.fetch_add(1, Ordering::SeqCst);
                    let Some((key, session)) = sessions.get(index).filter(|_| enough.load(Ordering::SeqCst) <= limit) else {
                        break;
                    };
                    if let Some(hit) = self.search_one(key, session, &needle, query.since) {
                        if hit.whole {
                            enough.fetch_add(1, Ordering::SeqCst);
                        }
                        found.lock().unwrap().push((index, hit));
                    }
                });
            }
        });
        if self.era.load(Ordering::SeqCst) != era {
            return Answer::default();
        }
        let mut found = found.into_inner().unwrap();
        found.sort_by_key(|(index, hit)| (!hit.whole, *index));
        Answer {
            truncated: found.len() > limit,
            sessions: found.into_iter().take(limit).map(|(_, hit)| hit).collect(),
        }
    }

    fn search_one(&self, key: &Key, session: &Session, needle: &Needle, since: Option<u64>) -> Option<Hit> {
        let named = needle.find(&session.title);
        let data = std::fs::read(self.file(key)).ok()?;
        let mut whole = Vec::new();
        let mut apart = Vec::new();
        for (_, line) in needle.lines(&data) {
            let Ok(line) = serde_json::from_slice::<Line>(line) else { continue };
            if since.is_some_and(|since| line.at.unwrap_or(session.updated) < since) {
                continue;
            }
            let Some(found) = needle.find(&line.text) else { continue };
            let list = if found.whole { &mut whole } else { &mut apart };
            if list.len() < LINES {
                list.push(FoundLine {
                    n: line.n,
                    you: line.you,
                    at: line.at,
                    snippet: snippet(&line.text, found.start),
                    start: found.start,
                });
            }
            if whole.len() == LINES {
                break;
            }
        }
        if whole.is_empty() && apart.is_empty() && named.is_none() {
            return None;
        }
        Some(Hit {
            session: session.clone(),
            whole: !whole.is_empty() || named.is_some_and(|named| named.whole),
            lines: if whole.is_empty() { apart } else { whole },
        })
    }

    /// Messages of one session from number `from` (None: its last ones), at most `limit`.
    pub(crate) fn page(
        &self,
        agent: &str,
        session_id: Uuid,
        from: Option<u32>,
        limit: usize,
        projects: &[Project],
    ) -> Result<Page, Failure> {
        let gone = || Failure::new("sessionNotFound", "That session isn't in the index any more.");
        let key = (agent.to_owned(), session_id);
        let entry = self.entry(&key).ok_or_else(gone)?;
        let limit = limit.clamp(1, MOST_PAGE);
        let data = std::fs::read(self.file(&key)).map_err(|_| gone())?;
        let lines: Vec<Line> = data
            .split(|byte| *byte == b'\n')
            .filter_map(|line| serde_json::from_slice(line).ok())
            .collect();
        let (first, last) = (lines.first().ok_or_else(gone)?.n, lines.last().ok_or_else(gone)?.n);
        let start = match from {
            Some(from) => lines.partition_point(|line| line.n < from),
            None => lines.len().saturating_sub(limit),
        };
        Ok(Page {
            session: session(&key, &entry, projects),
            items: lines.into_iter().skip(start).take(limit).collect(),
            first,
            last,
        })
    }

    fn entry(&self, key: &Key) -> Option<Entry> {
        if !self.is_on() {
            return None;
        }
        self.inner.lock().unwrap().entries.get(key).filter(|entry| entry.listed()).cloned()
    }

    /// The folder a session worked in, while its transcript is still there to go on from.
    pub(crate) fn folder_of(&self, agent: &str, session: Uuid) -> Option<PathBuf> {
        let entry = self.entry(&(agent.to_owned(), session))?;
        outside::is_there(&self.home, agent, &entry.path)
            .then_some(entry.folder)
            .flatten()
            .map(PathBuf::from)
    }

    /// Which agents keep transcripts on this computer.
    pub(crate) fn agents(&self) -> Vec<&'static str> {
        READERS
            .iter()
            .filter(|reader| outside::present(&self.home, reader))
            .map(|reader| reader.agent)
            .collect()
    }
}

fn session(key: &Key, entry: &Entry, projects: &[Project]) -> Session {
    let folder = Path::new(entry.folder.as_deref().unwrap_or_default());
    let project = project_at(folder, projects);
    let place = match project {
        Some(project) => project.name.clone(),
        None => folder
            .file_name()
            .map(|name| display_name(&name.to_string_lossy(), 60))
            .unwrap_or_default(),
    };
    Session {
        agent: key.0.clone(),
        session: key.1,
        title: entry.name(),
        project: project.map(|project| project.id),
        place,
        messages: entry.messages,
        updated: entry.updated,
    }
}

/// The registered project whose folder holds `folder`, the innermost when one is inside another.
pub(crate) fn project_at<'a>(folder: &Path, projects: &'a [Project]) -> Option<&'a Project> {
    projects
        .iter()
        .filter(|project| folder.starts_with(&project.root))
        .max_by_key(|project| project.root.components().count())
}

/// Text without control characters (a terminal's colours among them); line breaks and tabs stay.
fn plain(text: &str) -> String {
    crate::terminal_page::plain(text)
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t'))
        .collect()
}

/// This thread gives way to everything else on the computer.
fn quietly() {
    #[cfg(target_os = "macos")]
    // SAFETY: changes only the calling thread's own class.
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_BACKGROUND, 0);
    }
}

#[cfg(test)]
#[path = "session_index_tests.rs"]
pub(crate) mod tests;
