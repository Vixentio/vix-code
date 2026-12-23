//! Conversations the person had in an agent's own CLI, outside Vix Code: where each CLI keeps its transcripts on this
//! computer, and what was said in one. Read only here, only for the session index (session_index.rs), and only while the
//! person has turned it on (docs/security-notes.md › Sessions from outside Vix Code).
//!
//! - **An allow list, not a folder.** `READERS` names each agent's one folder and the one shape of a transcript's path in
//!   it. Nothing else is opened: the settings, sign-in files, environment and history beside them don't have that shape.
//! - **No links.** Every folder on the way and the file itself are opened without following a link (`openat` with
//!   `O_NOFOLLOW`), so nothing in those folders can lead out of them. Nothing is ever written there.
//! - **The formats are the CLIs' own** and change between versions, so a line counts only when it says what is looked for,
//!   and anything else is passed over: an unknown line, a line too long to hold, a file cut short.
//! - **Only what people and agents said.** Commands, their output, files' contents, reasoning and what a CLI adds to the
//!   conversation itself are left out.
//!
//! Another agent joins by a row in `READERS`: its folder, its paths' shape and a function that reads one line.

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::Value;
use uuid::Uuid;

use crate::failure::Failure;

/// Folders looked into and transcripts listed, for each agent.
const MOST_FOLDERS: usize = 20_000;
const MOST_FILES: usize = 50_000;
/// A line longer than this is passed over without being held: a picture, a whole file, a command's output.
pub(crate) const MOST_LINE: usize = 1024 * 1024;
/// Read of one transcript in one go; the next pass goes on from there.
pub(crate) const MOST_READ: u64 = 64 * 1024 * 1024;
/// A folder a session says it worked in.
const MOST_FOLDER: usize = 4096;

/// One agent whose transcripts can be read.
pub(crate) struct Reader {
    /// The engine's id of the agent.
    pub agent: &'static str,
    /// Its transcripts' folder, from the home folder.
    root: &'static [&'static str],
    shape: Shape,
    line: fn(&Value, Uuid, &mut Talk),
}

enum Shape {
    /// `<folder>/<session>.jsonl`
    Folder,
    /// `<year>/<month>/<day>/rollout-<time>-<session>.jsonl`
    Days,
}

pub(crate) const READERS: &[Reader] = &[
    Reader {
        agent: "claudeCode",
        root: &[".claude", "projects"],
        shape: Shape::Folder,
        line: claude_line,
    },
    Reader {
        agent: "codex",
        root: &[".codex", "sessions"],
        shape: Shape::Days,
        line: codex_line,
    },
];

pub(crate) fn reader(agent: &str) -> Option<&'static Reader> {
    READERS.iter().find(|reader| reader.agent == agent)
}

/// One transcript as listed: nothing of it has been read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Source {
    pub agent: &'static str,
    pub session: Uuid,
    /// Its place under the agent's folder, as names that were checked.
    pub path: Vec<String>,
    pub size: u64,
    /// Its last change, in milliseconds.
    pub changed: u64,
}

/// Folders whose sessions are Vix Code's own runs, which it already lists: its data folder, where every lane's copy is.
#[derive(Clone, Debug, Default)]
pub(crate) struct Own(pub Vec<PathBuf>);

impl Own {
    fn holds(&self, folder: &str) -> bool {
        self.0.iter().any(|own| Path::new(folder).starts_with(own))
    }

    /// The same for the name Claude Code gives a folder's transcripts (every character that isn't a letter or digit is
    /// `-`), so those aren't opened at all.
    fn names(&self, name: &str) -> bool {
        self.0.iter().any(|own| {
            let own = claude_folder(&own.to_string_lossy());
            name.strip_prefix(&own).is_some_and(|rest| rest.is_empty() || rest.starts_with('-'))
        })
    }
}

fn claude_folder(path: &str) -> String {
    path.encode_utf16()
        .map(|unit| match u8::try_from(unit) {
            Ok(byte) if byte.is_ascii_alphanumeric() => byte as char,
            _ => '-',
        })
        .collect()
}

/// What one transcript said, as far as it has been read.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Talk {
    pub said: Vec<Said>,
    /// A name the person or the CLI gave it; the person's own wins.
    pub title: Option<String>,
    named: bool,
    /// The folder it worked in.
    pub folder: Option<String>,
    /// It isn't a conversation of the person's: a helper's, or Vix Code's own.
    pub skip: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Said {
    pub you: bool,
    pub at: Option<u64>,
    pub text: String,
}

impl Talk {
    fn say(&mut self, you: bool, at: Option<u64>, text: &str) {
        let text = text.trim();
        if !text.is_empty() && !(you && added_by_the_cli(text)) {
            self.said.push(Said {
                you,
                at,
                text: text.to_owned(),
            });
        }
    }
}

/// Words a CLI puts in the person's place: its notes to the model, a slash command's record, a command's output.
fn added_by_the_cli(text: &str) -> bool {
    const STARTS: &[&str] = &[
        "<command-",
        "<local-command-",
        "<system-reminder>",
        "<bash-",
        "<task-notification>",
        "<user-prompt-submit-hook>",
        "<environment_context>",
        "<user_instructions>",
        "<permissions",
        "<collaboration_mode>",
        "<turn_aborted>",
        "<skill>",
        "<INSTRUCTIONS>",
        "# AGENTS.md instructions",
        "Caveat: The messages below were generated by the user while running local commands",
        "[Request interrupted by user",
    ];
    STARTS.iter().any(|start| text.starts_with(start))
}

// MARK: The formats

/// Claude Code: a line is a message (`user`, `assistant`), a title or something else.
fn claude_line(line: &Value, session: Uuid, talk: &mut Talk) {
    let word = |key: &str| line.get(key).and_then(Value::as_str);
    let flag = |key: &str| line.get(key) == Some(&Value::Bool(true));
    if word("sessionId").is_some_and(|id| Uuid::parse_str(id) != Ok(session)) {
        return;
    }
    let kind = word("type").unwrap_or_default();
    match kind {
        "custom-title" => {
            if let Some(title) = word("customTitle") {
                talk.title = Some(title.to_owned());
                talk.named = true;
            }
        }
        "ai-title" | "summary" if !talk.named => {
            if let Some(title) = word("aiTitle").or(word("summary")) {
                talk.title = Some(title.to_owned());
            }
        }
        "user" | "assistant" => {
            if flag("isSidechain") || flag("isMeta") || flag("isCompactSummary") {
                return;
            }
            if talk.folder.is_none() {
                talk.folder = word("cwd").map(str::to_owned);
            }
            let at = word("timestamp").and_then(millis);
            let content = line.pointer("/message/content");
            if let Some(text) = content.and_then(Value::as_str) {
                talk.say(kind == "user", at, text);
            }
            for block in content.and_then(Value::as_array).into_iter().flatten() {
                if block["type"] == "text" {
                    talk.say(kind == "user", at, block["text"].as_str().unwrap_or_default());
                }
            }
        }
        _ => {}
    }
}

/// Codex: the first line says which session it is and where; a `response_item` of type `message` is what was said.
fn codex_line(line: &Value, session: Uuid, talk: &mut Talk) {
    let Some(payload) = line.get("payload") else { return };
    match line["type"].as_str() {
        Some("session_meta") => {
            // A forked session repeats the one it came from after its own.
            if payload["id"].as_str().and_then(|id| Uuid::parse_str(id).ok()) != Some(session) {
                return;
            }
            talk.folder = payload["cwd"].as_str().map(str::to_owned);
            // `source` is a word for a person's session and an object for one an agent started for itself.
            talk.skip |= payload["source"].get("subagent").is_some();
        }
        Some("response_item") if payload["type"] == "message" => {
            let you = match payload["role"].as_str() {
                Some("user") => true,
                Some("assistant") => false,
                _ => return,
            };
            let at = line["timestamp"].as_str().and_then(millis);
            for part in payload["content"].as_array().into_iter().flatten() {
                if matches!(part["type"].as_str(), Some("input_text" | "output_text" | "text")) {
                    talk.say(you, at, part["text"].as_str().unwrap_or_default());
                }
            }
        }
        _ => {}
    }
}

/// `2026-12-22T10:20:30.123Z` in milliseconds. Both CLIs write UTC; anything else is no time.
fn millis(text: &str) -> Option<u64> {
    let text = text.strip_suffix('Z')?;
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let (day, time) = whole.split_once('T')?;
    let numbers = |text: &str, by: char| -> Option<[u64; 3]> {
        let found: Vec<u64> = text.split(by).map(|part| part.parse().ok()).collect::<Option<_>>()?;
        found.try_into().ok()
    };
    let [year, month, day] = numbers(day, '-')?;
    let [hour, minute, second] = numbers(time, ':')?;
    if !(1970..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    // Days since 1970 by the civil calendar, with the year starting in March.
    let year = if month <= 2 { year - 1 } else { year };
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let days = year * 365 + year / 4 - year / 100 + year / 400 + day_of_year - 719_468;
    let part: u64 = format!("{:0<3}", part.get(..part.len().min(3))?).parse().ok()?;
    Some((((days * 24 + hour) * 60 + minute) * 60 + second) * 1000 + part)
}

// MARK: Finding them

/// Whether the agent keeps transcripts on this computer.
pub(crate) fn present(home: &Path, reader: &Reader) -> bool {
    folder_at(home, reader.root).is_some()
}

/// `home` and the names under it, when each of them is a folder and none a link.
fn folder_at(home: &Path, names: &[&str]) -> Option<PathBuf> {
    let mut path = home.to_path_buf();
    for name in names {
        path.push(name);
        if !std::fs::symlink_metadata(&path).ok()?.is_dir() {
            return None;
        }
    }
    Some(path)
}

/// The names in a folder that `keep` accepts and that are folders (or files), never links.
fn names(folder: &Path, files: bool, keep: impl Fn(&str) -> bool) -> Vec<(String, std::fs::Metadata)> {
    std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok().filter(|name| keep(name))?;
            // Of the entry itself: a link is neither.
            let metadata = std::fs::symlink_metadata(entry.path()).ok()?;
            (if files { metadata.is_file() } else { metadata.is_dir() }).then_some((name, metadata))
        })
        .take(if files { MOST_FILES } else { MOST_FOLDERS })
        .collect()
}

/// A session's id, spelled as the CLIs spell it.
fn session_id(text: &str) -> Option<Uuid> {
    Uuid::parse_str(text).ok().filter(|id| id.to_string() == text)
}

fn digits(text: &str, count: usize) -> bool {
    text.len() == count && text.bytes().all(|b| b.is_ascii_digit())
}

/// The session a transcript's name says, for its agent's shape.
fn session_of(shape: &Shape, name: &str) -> Option<Uuid> {
    let name = name.strip_suffix(".jsonl")?;
    match shape {
        Shape::Folder => session_id(name),
        Shape::Days => {
            let rest = name.strip_prefix("rollout-")?;
            let (time, id) = (rest.get(..rest.len().checked_sub(37)?)?, rest.get(rest.len() - 36..)?);
            (time.len() <= 40 && time.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
                .then(|| session_id(id))
                .flatten()
        }
    }
}

/// Whether `path` is one this module lists, so a kept one is checked again before it's opened.
fn allowed(reader: &Reader, path: &[String]) -> bool {
    let plain = |name: &str| {
        !name.is_empty()
            && name.len() <= 255
            && name != "."
            && name != ".."
            && !name.contains(['/', '\\', ':'])
            && !name.chars().any(char::is_control)
    };
    match (&reader.shape, path) {
        (Shape::Folder, [folder, file]) => plain(folder) && session_of(&reader.shape, file).is_some(),
        (Shape::Days, [year, month, day, file]) => {
            digits(year, 4) && digits(month, 2) && digits(day, 2) && session_of(&reader.shape, file).is_some()
        }
        _ => false,
    }
}

/// Every transcript of one agent, without opening any.
pub(crate) fn list(home: &Path, reader: &Reader, own: &Own) -> Vec<Source> {
    let Some(root) = folder_at(home, reader.root) else {
        return Vec::new();
    };
    let folders: Vec<Vec<String>> = match reader.shape {
        Shape::Folder => names(&root, false, |name| !own.names(name))
            .into_iter()
            .map(|(name, _)| vec![name])
            .collect(),
        Shape::Days => names(&root, false, |name| digits(name, 4))
            .into_iter()
            .flat_map(|(year, _)| {
                names(&root.join(&year), false, |name| digits(name, 2))
                    .into_iter()
                    .map(move |(month, _)| vec![year.clone(), month])
                    .collect::<Vec<_>>()
            })
            .flat_map(|month| {
                names(&root.join(&month[0]).join(&month[1]), false, |name| digits(name, 2))
                    .into_iter()
                    .map(move |(day, _)| [month.clone(), vec![day]].concat())
                    .collect::<Vec<_>>()
            })
            .take(MOST_FOLDERS)
            .collect(),
    };
    folders
        .into_iter()
        .flat_map(|folder| {
            let at = folder.iter().fold(root.clone(), |path, name| path.join(name));
            names(&at, true, |name| session_of(&reader.shape, name).is_some())
                .into_iter()
                .filter_map(move |(name, metadata)| {
                    let path = [folder.clone(), vec![name]].concat();
                    let changed = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
                    Some(Source {
                        agent: reader.agent,
                        session: session_of(&reader.shape, path.last()?)?,
                        size: metadata.len(),
                        changed: changed.as_millis() as u64,
                        path,
                    })
                    .filter(|source| allowed(reader, &source.path))
                })
                .collect::<Vec<_>>()
        })
        .take(MOST_FILES)
        .collect()
}

// MARK: Reading one

/// Opens a transcript for reading, following no link on the way from the home folder to it.
fn open(home: &Path, reader: &Reader, path: &[String]) -> std::io::Result<File> {
    let refused = || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    if !allowed(reader, path) {
        return Err(refused());
    }
    let mut names: Vec<&str> = reader.root.to_vec();
    names.extend(path.iter().map(String::as_str));
    #[cfg(unix)]
    let file = {
        use std::os::fd::{AsRawFd, FromRawFd};
        let mut at = File::open(home)?;
        for (index, name) in names.iter().enumerate() {
            let name = std::ffi::CString::new(*name).map_err(|_| refused())?;
            let folder = if index + 1 < names.len() {
                libc::O_DIRECTORY
            } else {
                libc::O_NONBLOCK
            };
            // SAFETY: `at` is an open descriptor for the whole call, `name` a C string, and the result is checked.
            let opened = unsafe {
                libc::openat(
                    at.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | folder,
                )
            };
            if opened < 0 {
                return Err(std::io::Error::last_os_error());
            }
            // SAFETY: a descriptor this call just opened, owned by nothing else.
            at = unsafe { File::from_raw_fd(opened) };
        }
        at
    };
    #[cfg(not(unix))]
    let file = {
        let folder = folder_at(home, &names[..names.len() - 1]).ok_or_else(refused)?;
        let path = folder.join(names[names.len() - 1]);
        if !std::fs::symlink_metadata(&path)?.is_file() {
            return Err(refused());
        }
        File::open(path)?
    };
    if file.metadata()?.is_file() {
        Ok(file)
    } else {
        Err(refused())
    }
}

/// Whether the transcript is still where it was listed.
pub(crate) fn is_there(home: &Path, agent: &str, path: &[String]) -> bool {
    reader(agent).is_some_and(|reader| open(home, reader, path).is_ok())
}

/// How far a transcript has been read, and the bytes just before that place, so one written anew is read anew.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Mark {
    pub offset: u64,
    tail: String,
}

const TAIL: u64 = 32;

fn tail(file: &mut File, offset: u64) -> std::io::Result<String> {
    let start = offset.saturating_sub(TAIL);
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = vec![0; (offset - start) as usize];
    file.read_exact(&mut bytes)?;
    let sum = ring::digest::digest(&ring::digest::SHA256, &bytes);
    Ok(sum.as_ref()[..8].iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(crate) struct Gained {
    pub talk: Talk,
    pub mark: Mark,
    /// It was read from its start: what was kept of it before is replaced.
    pub anew: bool,
}

/// Reads what a transcript gained since `from` (at most `MOST_READ`), whole lines only.
pub(crate) fn read(home: &Path, source: &Source, from: &Mark, own: &Own) -> Result<Gained, Failure> {
    let trouble = |_| Failure::new("sessionUnreadable", "That session couldn't be read.");
    let reader = reader(source.agent).ok_or_else(|| Failure::invalid("That agent's sessions can't be read."))?;
    let mut file = open(home, reader, &source.path).map_err(trouble)?;
    let size = file.metadata().map_err(trouble)?.len();
    let same = from.offset > 0 && from.offset <= size && tail(&mut file, from.offset).is_ok_and(|now| now == from.tail);
    let start = if same { from.offset } else { 0 };
    file.seek(SeekFrom::Start(start)).map_err(trouble)?;
    let mut talk = Talk::default();
    let mut offset = start;
    let mut input = BufReader::with_capacity(256 * 1024, (&mut file).take(MOST_READ));
    let mut line = Vec::new();
    let mut placed = false;
    loop {
        line.clear();
        let (read, whole) = next_line(&mut input, &mut line).map_err(trouble)?;
        if !whole {
            // A line longer than one read is passed over in pieces; one still being written waits for its end.
            if read == MOST_READ && offset == start {
                offset += read;
            }
            break;
        }
        offset += read;
        if line.len() <= MOST_LINE {
            if let Ok(value @ Value::Object(_)) = serde_json::from_slice::<Value>(&line) {
                (reader.line)(&value, source.session, &mut talk);
            }
        }
        if !placed && talk.folder.is_some() {
            talk.folder = talk
                .folder
                .filter(|folder| folder.len() <= MOST_FOLDER && Path::new(folder).is_absolute());
            placed = talk.folder.is_some();
            talk.skip |= talk.folder.as_deref().is_some_and(|folder| own.holds(folder));
        }
        if talk.skip {
            talk = Talk {
                skip: true,
                ..Talk::default()
            };
            offset = size;
            break;
        }
    }
    drop(input);
    Ok(Gained {
        mark: Mark {
            tail: tail(&mut file, offset).map_err(trouble)?,
            offset,
        },
        talk,
        anew: start == 0,
    })
}

/// The next line's bytes and whether it ended with a line break. A line longer than `MOST_LINE` is read through, and
/// kept only as far as it takes to see that.
fn next_line(input: &mut impl BufRead, line: &mut Vec<u8>) -> std::io::Result<(u64, bool)> {
    let mut read = 0;
    loop {
        let chunk = input.fill_buf()?;
        if chunk.is_empty() {
            return Ok((read, false));
        }
        let end = memchr::memchr(b'\n', chunk);
        let piece = &chunk[..end.unwrap_or(chunk.len())];
        if line.len() <= MOST_LINE {
            line.extend_from_slice(piece);
        }
        let used = piece.len() + usize::from(end.is_some());
        input.consume(used);
        read += used as u64;
        if end.is_some() {
            return Ok((read, true));
        }
    }
}

#[cfg(test)]
#[path = "outside_sessions_tests.rs"]
pub(crate) mod tests;
