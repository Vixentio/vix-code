//! What a terminal leaves behind when Vix Code quits (gap 8.3): its tabs' titles and the end of their scrollback, so
//! they come back on the next launch with a fresh shell in the same folder. A process can't outlive the app, so only
//! text is kept, and only so much of it:
//! - At most `MAX_LINES` lines and `MAX_BYTES` bytes per tab, `MAX_TABS` tabs per lane, the oldest dropped first.
//! - Every title and scrollback goes through `redact` before it's written, so what looks like a key, a token, a
//!   password or a private key never reaches the disk.
//! - One file per lane, `<lane>.json`, written whole to an owner-only temporary file and renamed over the old one, in an
//!   owner-only folder. A lane without tabs has no file. Nothing outside the folder is read or written.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::terminal::Place;

/// Lines of scrollback kept per tab, in memory and on disk.
pub(crate) const MAX_LINES: usize = 5000;
/// Bytes of scrollback kept per tab, whatever the lines: a program that never prints a line break is bounded too.
pub(crate) const MAX_BYTES: usize = 1024 * 1024;
/// Tabs a lane keeps, open or not.
pub(crate) const MAX_TABS: usize = 6;
/// A tab's name, in characters.
pub(crate) const MAX_TITLE: usize = 40;
/// A lane's file is refused past this size (escaped JSON of `MAX_TABS` full scrollbacks fits well within it).
const MAX_FILE: u64 = 24 * 1024 * 1024;
/// The format of a lane's file.
const VERSION: u32 = 1;

/// The words a secret is replaced with.
pub(crate) const REDACTED: &str = "[redacted]";
const REDACTED_KEY: &str = "[redacted private key]";

/// A tab's scrollback: the end of its output, bounded by lines and by bytes. Cut at a line break where one is near,
/// so an escape sequence is rarely split.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Scrollback {
    text: String,
    lines: usize,
    pictures: Pictures,
}

/// Takes the pictures programs print (iTerm2's inline picture sequence, OSC 1337) out of the kept output, whatever
/// pieces they come in, and leaves "[picture]": one picture's data would push out everything else, and be written to
/// disk. The window draws them from its own memory (`terminal/pictures.ts`). The sequence's other uses draw nothing and
/// go too.
#[derive(Clone, Debug, Default, PartialEq)]
struct Pictures {
    /// The first letters of the sequence under way, which say what it is.
    open: Option<String>,
    /// The end of the last piece, when it may be the start of a sequence.
    tail: String,
}

impl Pictures {
    const START: &'static str = "\x1b]1337;";
    /// Letters kept of a sequence: enough for `MultipartFile=`.
    const NAME: usize = 16;

    fn strip(&mut self, data: &str) -> String {
        if self.open.is_none() && self.tail.is_empty() && !data.contains('\x1b') {
            return data.to_string();
        }
        let whole = std::mem::take(&mut self.tail) + data;
        let mut text = whole.as_str();
        let mut out = String::with_capacity(text.len());
        loop {
            let Some(name) = &mut self.open else {
                if let Some(start) = text.find(Self::START) {
                    out.push_str(&text[..start]);
                    text = &text[start + Self::START.len()..];
                    self.open = Some(String::new());
                    continue;
                }
                let cut = (1..Self::START.len())
                    .rev()
                    .find(|&n| text.ends_with(&Self::START[..n]))
                    .unwrap_or(0);
                out.push_str(&text[..text.len() - cut]);
                self.tail = text[text.len() - cut..].to_string();
                return out;
            };
            let end = text.find(['\x07', '\x18', '\x1a', '\x1b']);
            let piece = &text[..end.unwrap_or(text.len())];
            name.extend(piece.chars().take(Self::NAME.saturating_sub(name.chars().count())));
            let Some(end) = end else { return out };
            let rest = &text[end..];
            if rest == "\x1b" {
                // `ESC \` ends it, and its second letter hasn't come.
                self.tail = rest.to_string();
                return out;
            }
            let ended = rest.starts_with('\x07') || rest.starts_with("\x1b\\");
            if ended && (name.starts_with("File=") || name.starts_with("MultipartFile=")) {
                out.push_str("[picture]");
            }
            self.open = None;
            text = match rest.strip_prefix("\x1b\\") {
                Some(after) => after,
                // Another escape breaks the sequence off and starts its own.
                None if rest.starts_with('\x1b') => rest,
                None => &rest[1..],
            };
        }
    }
}

impl Scrollback {
    pub(crate) fn from_text(text: &str) -> Self {
        let mut scrollback = Scrollback::default();
        scrollback.push(text);
        scrollback
    }

    pub(crate) fn as_str(&self) -> &str {
        &self.text
    }

    pub(crate) fn push(&mut self, data: &str) {
        let data = &self.pictures.strip(data);
        self.text.push_str(data);
        self.lines += data.bytes().filter(|&b| b == b'\n').count();
        if self.lines > MAX_LINES {
            // Drop whole lines from the start: the first (lines - MAX_LINES) line breaks and what's before them.
            let mut extra = self.lines - MAX_LINES;
            let mut cut = 0;
            for (index, byte) in self.text.bytes().enumerate() {
                if byte == b'\n' {
                    extra -= 1;
                    if extra == 0 {
                        cut = index + 1;
                        break;
                    }
                }
            }
            self.text.drain(..cut);
            self.lines = MAX_LINES;
        }
        if self.text.len() > MAX_BYTES {
            let mut cut = self.text.len() - MAX_BYTES;
            while !self.text.is_char_boundary(cut) {
                cut += 1;
            }
            // Prefer the next line break, if it's close.
            if let Some(offset) = self.text[cut..].find('\n').filter(|&offset| offset < 4096) {
                cut += offset + 1;
            }
            let dropped = self.text[..cut].bytes().filter(|&b| b == b'\n').count();
            self.text.drain(..cut);
            self.lines -= dropped;
        }
    }
}

/// A title as it's kept: one line of plain text, no control characters, at most `MAX_TITLE` characters, never empty.
pub(crate) fn clean_title(title: &str) -> Option<String> {
    let flat: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let words = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let clipped: String = words.chars().take(MAX_TITLE).collect();
    let clipped = clipped.trim().to_string();
    (!clipped.is_empty()).then_some(clipped)
}

// MARK: Redaction

/// A byte that belongs to a token: letters, digits, `_` and `-`.
fn token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

/// The length of the run of bytes from `start` that `keep` accepts.
fn run(bytes: &[u8], start: usize, keep: impl Fn(u8) -> bool) -> usize {
    bytes[start.min(bytes.len())..].iter().take_while(|&&b| keep(b)).count()
}

/// Whether a token may start at `index`: not in the middle of a word.
fn at_boundary(bytes: &[u8], index: usize) -> bool {
    index == 0 || !token_byte(bytes[index - 1])
}

/// Prefixes that name a credential, and how many token bytes must follow for it to count.
const PREFIXES: &[(&str, usize)] = &[
    ("sk-ant-", 20),
    ("sk-proj-", 20),
    ("sk-", 20),
    ("ghp_", 30),
    ("gho_", 30),
    ("ghu_", 30),
    ("ghs_", 30),
    ("ghr_", 30),
    ("github_pat_", 30),
    ("glpat-", 20),
    ("xoxb-", 10),
    ("xoxp-", 10),
    ("xoxa-", 10),
    ("xoxr-", 10),
    ("xoxs-", 10),
    ("xapp-", 10),
    ("AKIA", 16),
    ("ASIA", 16),
    ("AIza", 30),
    ("sk_live_", 16),
    ("sk_test_", 16),
    ("rk_live_", 16),
    ("rk_test_", 16),
    ("whsec_", 16),
    ("sb_secret_", 16),
    ("npm_", 30),
    ("pypi-", 30),
    ("hf_", 30),
    ("SG.", 16),
    ("dop_v1_", 30),
    ("shpat_", 20),
    ("lin_api_", 20),
];

/// Words that make the value after `=` or `:` a secret (`API_KEY=…`, `"password": "…"`), compared in lower case.
const SECRET_NAMES: &[&str] = &[
    "password",
    "passwd",
    "passphrase",
    "secret",
    "token",
    "apikey",
    "api_key",
    "api-key",
    "accesskey",
    "access_key",
    "privatekey",
    "private_key",
    "credential",
    "accountkey",
];

type Range = (usize, usize, &'static str);

fn private_keys(text: &str, out: &mut Vec<Range>) {
    let mut from = 0;
    while let Some(found) = text[from..].find("-----BEGIN ") {
        let start = from + found;
        let header_end = text[start..].find('\n').map_or(text.len(), |n| start + n);
        if !text[start..header_end].contains("PRIVATE KEY-----") {
            from = start + 1;
            continue;
        }
        let end = text[header_end..]
            .find("-----END ")
            .and_then(|n| {
                let at = header_end + n;
                text[at..].find("KEY-----").map(|k| at + k + "KEY-----".len())
            })
            .unwrap_or(text.len());
        out.push((start, end, REDACTED_KEY));
        from = end;
    }
}

fn prefixed_tokens(bytes: &[u8], out: &mut Vec<Range>) {
    let mut index = 0;
    while index < bytes.len() {
        if !at_boundary(bytes, index) {
            index += 1;
            continue;
        }
        let mut matched = None;
        for &(prefix, minimum) in PREFIXES {
            if bytes[index..].starts_with(prefix.as_bytes()) {
                let tail = run(bytes, index + prefix.len(), token_byte);
                if tail >= minimum {
                    matched = Some(index + prefix.len() + tail);
                    break;
                }
            }
        }
        match matched {
            Some(end) => {
                out.push((index, end, REDACTED));
                index = end;
            }
            None => index += 1,
        }
    }
}

/// `eyJ…`: a JSON Web Token's three base64url parts.
fn jwts(bytes: &[u8], out: &mut Vec<Range>) {
    let mut index = 0;
    while let Some(found) = find(bytes, index, b"eyJ") {
        let mut end = found;
        let mut parts = 0;
        if at_boundary(bytes, found) {
            loop {
                let length = run(bytes, end, token_byte);
                if length < 10 {
                    break;
                }
                end += length;
                parts += 1;
                if parts == 3 || bytes.get(end) != Some(&b'.') {
                    break;
                }
                end += 1;
            }
        }
        if parts == 3 {
            out.push((found, end, REDACTED));
            index = end;
        } else {
            index = found + 3;
        }
    }
}

fn find(bytes: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if from >= bytes.len() {
        return None;
    }
    bytes[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|n| from + n)
}

/// `scheme://user:password@host`: the password.
fn url_passwords(bytes: &[u8], out: &mut Vec<Range>) {
    let mut index = 0;
    while let Some(found) = find(bytes, index, b"://") {
        let start = found + 3;
        let authority = run(bytes, start, |b| !b.is_ascii_whitespace() && !b"/?#\"'<>".contains(&b));
        let end = start + authority;
        if let Some(at) = bytes[start..end].iter().rposition(|&b| b == b'@').map(|n| start + n) {
            if let Some(colon) = bytes[start..at].iter().position(|&b| b == b':').map(|n| start + n) {
                if at > colon + 1 {
                    out.push((colon + 1, at, REDACTED));
                }
            }
        }
        index = end.max(found + 3);
    }
}

/// `NAME=value`, `name: value`, `"name": "value"`, where the name says it's a secret.
fn assignments(bytes: &[u8], out: &mut Vec<Range>) {
    let name_byte = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.';
    let mut index = 0;
    while index < bytes.len() {
        if !name_byte(bytes[index]) || (index > 0 && name_byte(bytes[index - 1])) {
            index += 1;
            continue;
        }
        let length = run(bytes, index, name_byte);
        let name = String::from_utf8_lossy(&bytes[index..index + length]).to_ascii_lowercase();
        let mut at = index + length;
        index = at;
        if !SECRET_NAMES.iter().any(|word| name.contains(word)) {
            continue;
        }
        if matches!(bytes.get(at), Some(b'"' | b'\'')) {
            at += 1;
        }
        at += run(bytes, at, |b| b == b' ' || b == b'\t');
        match bytes.get(at) {
            Some(b'=') if bytes.get(at + 1) != Some(&b'=') => at += 1,
            Some(b':') if !matches!(bytes.get(at + 1), Some(b':' | b'/')) => at += 1,
            _ => continue,
        }
        at += run(bytes, at, |b| b == b' ' || b == b'\t');
        let (start, end) = match bytes.get(at) {
            Some(&quote @ (b'"' | b'\'')) => {
                let length = run(bytes, at + 1, |b| b != quote && b != b'\n' && b != b'\r');
                (at + 1, at + 1 + length)
            }
            _ => {
                let length = run(bytes, at, |b| !b.is_ascii_whitespace() && !b"\"',;".contains(&b));
                (at, at + length)
            }
        };
        let value = &bytes[start..end];
        let reference = matches!(value.first(), Some(b'$' | b'<' | b'{' | b'%' | b'\x1b'));
        let masked = value.iter().all(|&b| b == b'*' || b == b'x' || b == b'X' || b == b'.');
        if value.len() >= 6 && !reference && !masked && value != REDACTED.as_bytes() {
            out.push((start, end, REDACTED));
        }
        index = end.max(index);
    }
}

/// `Bearer <token>`, as in an Authorization header.
fn bearer_tokens(bytes: &[u8], out: &mut Vec<Range>) {
    let lower = bytes.to_ascii_lowercase();
    let mut index = 0;
    while let Some(found) = find(&lower, index, b"bearer ") {
        let start = found + 7;
        let length = run(bytes, start, |b| token_byte(b) || b"._~+/=".contains(&b));
        if length >= 16 && at_boundary(bytes, found) {
            out.push((start, start + length, REDACTED));
        }
        index = start;
    }
}

/// The text with anything that looks like a secret replaced by `[redacted]`.
pub(crate) fn redact(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    private_keys(text, &mut ranges);
    prefixed_tokens(bytes, &mut ranges);
    jwts(bytes, &mut ranges);
    url_passwords(bytes, &mut ranges);
    assignments(bytes, &mut ranges);
    bearer_tokens(bytes, &mut ranges);
    if ranges.is_empty() {
        return text.to_string();
    }
    ranges.sort_by_key(|&(start, end, _)| (start, std::cmp::Reverse(end)));
    let mut out = String::with_capacity(text.len());
    let mut kept = 0;
    for (start, end, words) in ranges {
        if end <= kept {
            continue;
        }
        if start < kept {
            // Overlaps the last replacement: extend it over this one.
            kept = end;
            continue;
        }
        // Every pattern is ASCII, so its edges are character boundaries.
        out.push_str(&text[kept..start]);
        out.push_str(words);
        kept = end;
    }
    out.push_str(&text[kept..]);
    out
}

// MARK: On disk

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct SavedTab {
    pub id: Uuid,
    pub title: String,
    /// Its program had ended before the app quit: it comes back ended, without starting anything.
    #[serde(default)]
    pub ended: bool,
    pub scrollback: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct LaneFile {
    version: u32,
    /// The lane, or the page of a project's terminal.
    lane: Uuid,
    /// A project's terminal (terminal_page.rs): the project whose folder it opens in, and its place in the strip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project: Option<Uuid>,
    /// Or the saved machine it's on (machine.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    machine: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    order: Option<u64>,
    tabs: Vec<SavedTab>,
}

/// What one file held: a lane's tabs, or those of a project's terminal.
#[derive(Debug)]
pub(crate) struct Saved {
    pub lane: Uuid,
    /// The project or machine and its place in the strip, for a page.
    pub page: Option<(Place, u64)>,
    pub tabs: Vec<SavedTab>,
}

/// The folder the tabs are kept in.
pub(crate) struct Folder {
    path: PathBuf,
}

impl Folder {
    pub(crate) fn new(path: PathBuf) -> Self {
        Folder { path }
    }

    fn file(&self, lane: Uuid) -> PathBuf {
        self.path.join(format!("{lane}.json"))
    }

    /// Writes a lane's tabs, redacted and bounded; no tabs removes its file.
    pub(crate) fn save(&self, lane: Uuid, page: Option<(Place, u64)>, tabs: &[SavedTab]) -> std::io::Result<()> {
        if tabs.is_empty() {
            return self.remove(lane);
        }
        let tabs: Vec<SavedTab> = tabs
            .iter()
            .take(MAX_TABS)
            .map(|tab| SavedTab {
                id: tab.id,
                title: clean_title(&redact(&tab.title)).unwrap_or_else(|| "Shell".into()),
                ended: tab.ended,
                scrollback: redact(Scrollback::from_text(&tab.scrollback).as_str()),
            })
            .collect();
        let data = serde_json::to_vec(&LaneFile {
            version: VERSION,
            lane,
            project: page.and_then(|(place, _)| match place {
                Place::Project(id) => Some(id),
                Place::Machine(_) | Place::SignIn => None,
            }),
            machine: page.and_then(|(place, _)| match place {
                Place::Machine(id) => Some(id),
                Place::Project(_) | Place::SignIn => None,
            }),
            order: page.map(|(_, order)| order),
            tabs,
        })
        .map_err(std::io::Error::other)?;
        write_private(&self.path, &self.file(lane), &data)
    }

    pub(crate) fn remove(&self, lane: Uuid) -> std::io::Result<()> {
        match std::fs::remove_file(self.file(lane)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }

    /// Every lane's tabs, as saved. A file that isn't a regular file, is too large, doesn't parse or names another
    /// lane is removed and left out; each lane's tabs are bounded again, as if a person had edited the file. Project
    /// terminals come in the strip's order.
    pub(crate) fn load(&self) -> Vec<Saved> {
        let Ok(entries) = std::fs::read_dir(&self.path) else {
            return Vec::new();
        };
        let mut lanes = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(lane) = path
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_suffix(".json"))
                .and_then(|stem| Uuid::parse_str(stem).ok())
            else {
                continue;
            };
            match read_lane(&path, lane) {
                Some(saved) if !saved.tabs.is_empty() => lanes.push(saved),
                _ => {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
        lanes.sort_by_key(|saved| saved.page.map(|(_, order)| order));
        lanes
    }
}

fn read_lane(path: &Path, lane: Uuid) -> Option<Saved> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_FILE {
        return None;
    }
    let file: LaneFile = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if file.version != VERSION || file.lane != lane {
        return None;
    }
    let mut seen = std::collections::HashSet::new();
    Some(Saved {
        lane,
        page: file
            .project
            .map(Place::Project)
            .or(file.machine.map(Place::Machine))
            .map(|place| (place, file.order.unwrap_or(u64::MAX))),
        tabs: file
            .tabs
            .into_iter()
            .filter(|tab| seen.insert(tab.id))
            .take(MAX_TABS)
            .map(|tab| SavedTab {
                id: tab.id,
                title: clean_title(&tab.title).unwrap_or_else(|| "Shell".into()),
                ended: tab.ended,
                scrollback: Scrollback::from_text(&tab.scrollback).as_str().to_string(),
            })
            .collect(),
    })
}

/// Written whole to an owner-only temporary file beside it and renamed over it, in an owner-only folder.
pub(crate) fn write_private(folder: &Path, file: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if !folder.is_dir() {
        std::fs::create_dir_all(folder)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
    }
    let temporary = folder.join(format!(".tabs-{}.tmp", Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let written = options.open(&temporary).and_then(|mut out| {
        out.write_all(data)?;
        out.sync_all()
    });
    if let Err(error) = written.and_then(|_| std::fs::rename(&temporary, file)) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> PathBuf {
        std::env::temp_dir().join(format!("vix-tabs-{}", Uuid::new_v4())).join("Terminals")
    }

    #[test]
    fn a_picture_leaves_a_word_whatever_pieces_it_comes_in() {
        let picture = format!("\x1b]1337;File=name=YQ==;inline=1:{}\x07", "QUJD".repeat(200_000));
        let parts = "\x1b]1337;MultipartFile=inline=1\x1b\\\x1b]1337;FilePart=QUJD\x1b\\\x1b]1337;FileEnd\x1b\\";
        let printed = format!("before é\r\n{picture}\r\n{parts}\x1b[31mafter\x1b[0m\r\n");
        let kept = "before é\r\n[picture]\r\n[picture]\x1b[31mafter\x1b[0m\r\n";
        assert_eq!(Scrollback::from_text(&printed).as_str(), kept);
        let letters: Vec<char> = printed.chars().collect();
        for size in [1, 7, 4096, 16 * 1024] {
            let mut scrollback = Scrollback::default();
            for piece in letters.chunks(size) {
                scrollback.push(&piece.iter().collect::<String>());
            }
            assert_eq!(scrollback.as_str(), kept, "in pieces of {size}");
        }
        // One broken off by another escape or a cancel hides nothing after it.
        assert_eq!(
            Scrollback::from_text("\x1b]1337;File=inline=1:QUJD\x1b[1mbold").as_str(),
            "\x1b[1mbold"
        );
        assert_eq!(Scrollback::from_text("\x1b]1337;File=inline=1:QUJD\x18plain").as_str(), "plain");
        // Other sequences pass, also when one is cut where a picture's could start.
        let mut title = Scrollback::from_text("\x1b]1");
        title.push("0;name\x07 done \x1b");
        title.push("[0m");
        assert_eq!(title.as_str(), "\x1b]10;name\x07 done \x1b[0m");
    }

    #[test]
    fn scrollback_keeps_the_last_lines_and_bytes() {
        let mut scrollback = Scrollback::default();
        for n in 0..(MAX_LINES + 250) {
            scrollback.push(&format!("line {n}\r\n"));
        }
        let text = scrollback.as_str();
        assert_eq!(text.matches('\n').count(), MAX_LINES);
        assert!(text.starts_with("line 250\r\n"), "the oldest lines go first");
        assert!(text.ends_with(&format!("line {}\r\n", MAX_LINES + 249)));
        // A program that never prints a line break is bounded by bytes, and the cut lands on a character.
        let mut flood = Scrollback::from_text("start\n");
        for _ in 0..40 {
            flood.push(&"é".repeat(20_000));
        }
        assert!(flood.as_str().len() <= MAX_BYTES);
        assert!(!flood.as_str().starts_with("start"));
        // Many lines pushed at once are cut too, and the line count stays right for what follows.
        let mut many = Scrollback::from_text(&"x\n".repeat(MAX_LINES * 2));
        assert_eq!(many.as_str().matches('\n').count(), MAX_LINES);
        many.push("y\n");
        assert_eq!(many.as_str().matches('\n').count(), MAX_LINES);
        assert!(many.as_str().ends_with("x\ny\n"));
    }

    #[test]
    fn secrets_are_redacted_and_ordinary_output_is_left_alone() {
        let cases = [
            (
                "export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123",
                "export ANTHROPIC_API_KEY=[redacted]",
            ),
            ("token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB in use", "token [redacted] in use"),
            ("AKIAIOSFODNN7EXAMPLE", "[redacted]"),
            ("key: AIzaSyA-abcdefghijklmnopqrstuvwxyz12345", "key: [redacted]"),
            ("stripe sk_live_51HabcdefghijklmnopQRS", "stripe [redacted]"),
            ("\"password\": \"hunter2hunter2\",", "\"password\": \"[redacted]\","),
            ("DB_PASSWORD='correct horse battery'", "DB_PASSWORD='[redacted]'"),
            (
                "git clone https://ada:s3cretpass@github.com/acme/web",
                "git clone https://ada:[redacted]@github.com/acme/web",
            ),
            (
                "Authorization: Bearer abcdefghijklmnop.qrstuvwx",
                "Authorization: Bearer [redacted]",
            ),
            (
                "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c ok",
                "jwt [redacted] ok",
            ),
            (
                "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA\n-----END OPENSSH PRIVATE KEY-----\nafter",
                "[redacted private key]\nafter",
            ),
            (
                "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA (cut off",
                "[redacted private key]",
            ),
            (
                "\x1b[32mSLACK_TOKEN\x1b[0m=xoxb-1234567890-abcdefghij",
                "\x1b[32mSLACK_TOKEN\x1b[0m=[redacted]",
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(redact(input), expected, "{input}");
        }
        for plain in [
            "$ npm test\r\n  ✓ 14 tests passed (38ms)\r\n",
            "PWD=/Users/ada/acme",
            "TOKEN=$GITHUB_TOKEN",
            "password: ******",
            "tokens: 12",
            "https://github.com/acme/web/pull/12",
            "a == b",
            "std::token::Token",
            "risk-assessment-and-planning-document",
            "naïve → ok",
        ] {
            assert_eq!(redact(plain), plain, "{plain}");
        }
    }

    #[test]
    fn titles_are_one_bounded_line() {
        assert_eq!(clean_title("  dev\nserver\t "), Some("dev server".into()));
        assert_eq!(clean_title("\x1b]0;x\x07"), Some("]0;x".into()));
        assert_eq!(clean_title("   "), None);
        assert_eq!(clean_title(&"é".repeat(100)).unwrap().chars().count(), MAX_TITLE);
    }

    #[test]
    fn tabs_are_saved_owner_only_redacted_and_bounded_and_read_back() {
        let path = folder();
        let saved = Folder::new(path.clone());
        let lane = Uuid::new_v4();
        let long = "old\n".repeat(MAX_LINES) + "export GH_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789AB\n";
        let tabs: Vec<SavedTab> = (0..MAX_TABS + 2)
            .map(|n| SavedTab {
                id: Uuid::new_v4(),
                title: if n == 0 {
                    "deploy sk-ant-api03-abcdefghijklmnopqrstuv".into()
                } else {
                    format!("Shell {n}")
                },
                ended: n == 1,
                scrollback: if n == 0 { long.clone() } else { format!("tab {n}\r\n") },
            })
            .collect();
        saved.save(lane, None, &tabs).unwrap();
        let file = path.join(format!("{lane}.json"));
        let raw = std::fs::read_to_string(&file).unwrap();
        assert!(!raw.contains("ghp_") && !raw.contains("sk-ant-"), "no secret reaches the disk");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o700);
            assert_eq!(mode(&file), 0o600);
        }
        let loaded = saved.load();
        assert_eq!(loaded.len(), 1);
        assert!(
            !raw.contains("\"project\"") && loaded[0].page.is_none(),
            "a lane's file is what it was"
        );
        let (id, back) = (loaded[0].lane, &loaded[0].tabs);
        assert_eq!(id, lane);
        assert_eq!(back.len(), MAX_TABS);
        assert_eq!(back[0].title, "deploy [redacted]");
        assert_eq!(back[0].scrollback.matches('\n').count(), MAX_LINES);
        assert!(back[0].scrollback.ends_with("GH_TOKEN=[redacted]\n"));
        assert!(back[1].ended && !back[2].ended);
        assert_eq!(back[2].scrollback, "tab 2\r\n");
        // No tabs: no file.
        saved.save(lane, None, &[]).unwrap();
        assert!(!file.exists());
        assert!(saved.load().is_empty());
    }

    #[test]
    fn a_damaged_or_foreign_file_is_removed_not_read() {
        let path = folder();
        std::fs::create_dir_all(&path).unwrap();
        let saved = Folder::new(path.clone());
        let lane = Uuid::new_v4();
        let other = Uuid::new_v4();
        std::fs::write(path.join(format!("{lane}.json")), b"{not json").unwrap();
        let foreign =
            serde_json::json!({ "version": 1, "lane": other, "tabs": [{ "id": Uuid::new_v4(), "title": "x", "scrollback": "" }] });
        std::fs::write(path.join(format!("{}.json", Uuid::new_v4())), foreign.to_string()).unwrap();
        std::fs::write(path.join("notes.txt"), b"left alone").unwrap();
        assert!(saved.load().is_empty());
        assert_eq!(std::fs::read_dir(&path).unwrap().count(), 1, "only the unrelated file is left");
        #[cfg(unix)]
        {
            let target = path.join("notes.txt");
            std::os::unix::fs::symlink(&target, path.join(format!("{lane}.json"))).unwrap();
            assert!(saved.load().is_empty(), "a link is never followed");
            assert!(target.exists(), "and what it points at is untouched");
        }
    }
}
