//! A lane's earlier chat items on disk, so a long run keeps its whole conversation across restarts without making
//! `requests.json` (read whole at launch) or the window's memory grow with it. `requests.json` keeps a lane's
//! request (its first item) and its newest items; the items in between go here, oldest first, one JSON object per
//! line, in `LaneHistory/<thread>.jsonl` beside it (owner-only). The window reads them back a page at a time when the
//! person scrolls up (`requests_history`).
//!
//! - **Appended once.** An item goes in once, by its kind and id; a later save that still holds it adds nothing.
//! - **Bounded.** A lane keeps at most `MOST_ITEMS` items and `MOST_LANE_BYTES` here, and all lanes together
//!   `MOST_BYTES`. Past that its oldest items aren't kept in the window any more, as before this file existed (the
//!   agent's own session still has them). A page is at most `MOST_PAGE` items and `MOST_PAGE_BYTES`.
//! - **Damage stays local.** A line that isn't one object is skipped when read; a half-written last line (a crash
//!   mid-append) is cut off; a file over its bound is set aside and the lane starts a new one.
//! - **Gone with its lane.** When a saved snapshot no longer names a lane, its file is removed.
//! - **Searched within bounds.** `search` reads the lanes' files newest first, at most `MOST_SEARCH_BYTES` in all,
//!   and answers at most `MOST_FOUND` short snippets (`requests_search`).

use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::failure::Failure;
use crate::needle::{snippet, Needle};

/// Items kept per lane here.
pub(crate) const MOST_ITEMS: usize = 50_000;
/// One lane's file.
pub(crate) const MOST_LANE_BYTES: u64 = 64 * 1024 * 1024;
/// Every lane's files together.
pub(crate) const MOST_BYTES: u64 = 1024 * 1024 * 1024;
/// One page the window reads.
pub(crate) const MOST_PAGE: usize = 200;
pub(crate) const MOST_PAGE_BYTES: usize = 4 * 1024 * 1024;
/// One search reads at most this much of the lanes' files, and answers at most `MOST_FOUND` results.
pub(crate) const MOST_SEARCH_BYTES: u64 = 64 * 1024 * 1024;
pub(crate) const MOST_FOUND: usize = 200;

fn unreadable() -> Failure {
    Failure::new("historyUnavailable", "Vix Code couldn't read this agent's earlier messages.")
}

#[derive(Deserialize)]
struct Key<'a> {
    kind: &'a str,
    id: &'a str,
}

/// An item's identity: its kind and id (two items of different kinds may share an id).
pub(crate) fn key(item: &Value) -> Option<String> {
    Some(format!("{}\u{0}{}", item.get("kind")?.as_str()?, item.get("id")?.as_str()?))
}

fn key_of_line(line: &[u8]) -> Option<String> {
    serde_json::from_slice::<Key>(line)
        .ok()
        .map(|key| format!("{}\u{0}{}", key.kind, key.id))
}

/// One lane's file as read: where each line starts, and the items it holds.
struct Archive {
    offsets: Vec<u64>,
    keys: HashSet<String>,
    bytes: u64,
}

pub(crate) struct History {
    folder: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    lanes: HashMap<Uuid, Archive>,
    /// Every lane's files together, once first needed.
    total: Option<u64>,
}

impl History {
    pub(crate) fn new(folder: PathBuf) -> Self {
        History {
            folder,
            inner: Mutex::default(),
        }
    }

    fn file(&self, thread: Uuid) -> PathBuf {
        self.folder.join(format!("{thread}.jsonl"))
    }

    fn total(&self, inner: &mut Inner) -> u64 {
        *inner.total.get_or_insert_with(|| {
            std::fs::read_dir(&self.folder)
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| entry.metadata().ok())
                .filter(|metadata| metadata.is_file())
                .map(|metadata| metadata.len())
                .sum()
        })
    }

    /// The lane's file, read once: a file over its bound, or one that isn't a plain file of ours, is set aside.
    fn archive<'a>(&self, inner: &'a mut Inner, thread: Uuid) -> &'a mut Archive {
        inner.lanes.entry(thread).or_insert_with(|| self.read(thread))
    }

    fn read(&self, thread: Uuid) -> Archive {
        let empty = Archive {
            offsets: vec![],
            keys: HashSet::new(),
            bytes: 0,
        };
        let path = self.file(thread);
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            return empty;
        };
        if !metadata.is_file() || metadata.len() > MOST_LANE_BYTES {
            self.set_aside(&path);
            return empty;
        }
        let Ok(data) = std::fs::read(&path) else { return empty };
        let mut archive = empty;
        let mut start = 0usize;
        for (at, byte) in data.iter().enumerate() {
            if *byte != b'\n' {
                continue;
            }
            let line = &data[start..at];
            archive.offsets.push(start as u64);
            if let Some(key) = key_of_line(line) {
                archive.keys.insert(key);
            }
            start = at + 1;
        }
        archive.bytes = start as u64;
        // A last line without its newline was cut short by a crash: it's dropped, so appends start on a fresh line.
        if start < data.len()
            && OpenOptions::new()
                .write(true)
                .open(&path)
                .and_then(|f| f.set_len(start as u64))
                .is_err()
        {
            self.set_aside(&path);
            return Archive {
                offsets: vec![],
                keys: HashSet::new(),
                bytes: 0,
            };
        }
        archive
    }

    fn set_aside(&self, path: &Path) {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let aside = path.with_extension(format!("damaged-{stamp}"));
        if std::fs::rename(path, aside).is_err() {
            let _ = std::fs::remove_file(path);
        }
    }

    /// Appends the items it doesn't hold yet, oldest first, within the bounds; answers how many it holds now. Items
    /// past a bound are left out (the window keeps only the newest ones of such a lane, as before).
    pub(crate) fn append(&self, thread: Uuid, items: &[Value]) -> usize {
        let mut inner = self.inner.lock().unwrap();
        let mut total = self.total(&mut inner);
        let path = self.file(thread);
        let archive = self.archive(&mut inner, thread);
        let mut lines = Vec::new();
        let mut added = Vec::new();
        let mut seen = HashSet::new();
        for item in items {
            let Some(key) = key(item) else { continue };
            if archive.keys.contains(&key) || !seen.insert(key.clone()) {
                continue;
            }
            let Ok(mut line) = serde_json::to_vec(item) else { continue };
            line.push(b'\n');
            let size = line.len() as u64;
            if archive.offsets.len() + added.len() >= MOST_ITEMS
                || archive.bytes + lines.len() as u64 + size > MOST_LANE_BYTES
                || total + lines.len() as u64 + size > MOST_BYTES
            {
                break;
            }
            added.push((archive.bytes + lines.len() as u64, key));
            lines.extend_from_slice(&line);
        }
        if lines.is_empty() {
            return archive.offsets.len();
        }
        if write_lines(&self.folder, &path, &lines).is_err() {
            return archive.offsets.len();
        }
        archive.bytes += lines.len() as u64;
        total += lines.len() as u64;
        for (offset, key) in added {
            archive.offsets.push(offset);
            archive.keys.insert(key);
        }
        let count = archive.offsets.len();
        inner.total = Some(total);
        count
    }

    /// How many of `items` it holds.
    pub(crate) fn holds(&self, thread: Uuid, items: &[Value]) -> usize {
        let mut inner = self.inner.lock().unwrap();
        let archive = self.archive(&mut inner, thread);
        items
            .iter()
            .filter(|item| key(item).is_some_and(|key| archive.keys.contains(&key)))
            .count()
    }

    #[cfg(test)]
    pub(crate) fn count(&self, thread: Uuid) -> usize {
        let mut inner = self.inner.lock().unwrap();
        self.archive(&mut inner, thread).offsets.len()
    }

    /// The items just before position `before` (at most `limit`, and `MOST_PAGE_BYTES`), oldest first, and the
    /// position of the first one. Lines that don't read as an object are skipped.
    pub(crate) fn page(&self, thread: Uuid, before: usize, limit: usize) -> Result<(Vec<Value>, usize), Failure> {
        let mut inner = self.inner.lock().unwrap();
        let path = self.file(thread);
        let archive = self.archive(&mut inner, thread);
        let end = before.min(archive.offsets.len());
        let start = end.saturating_sub(limit.clamp(1, MOST_PAGE));
        if start == end {
            return Ok((vec![], end));
        }
        let from = archive.offsets[start];
        let to = archive.offsets.get(end).copied().unwrap_or(archive.bytes);
        let mut file = File::open(&path).map_err(|_| unreadable())?;
        file.seek(SeekFrom::Start(from)).map_err(|_| unreadable())?;
        let mut data = vec![0; (to - from) as usize];
        file.read_exact(&mut data).map_err(|_| unreadable())?;
        // Newest first, so a page over its byte bound keeps the items nearest the reader.
        let mut items = Vec::new();
        let mut bytes = 0usize;
        let mut first = end;
        for (index, line) in (start..end).zip(data.split(|b| *b == b'\n')).collect::<Vec<_>>().into_iter().rev() {
            bytes += line.len();
            if bytes > MOST_PAGE_BYTES && !items.is_empty() {
                break;
            }
            first = index;
            if let Ok(item @ Value::Object(_)) = serde_json::from_slice::<Value>(line) {
                items.push(item);
            }
        }
        items.reverse();
        Ok((items, first))
    }

    /// Removes the files of lanes `keep` doesn't name (their requests were removed), damaged ones included.
    pub(crate) fn keep_only(&self, keep: &HashSet<Uuid>) {
        let mut inner = self.inner.lock().unwrap();
        let Ok(entries) = std::fs::read_dir(&self.folder) else { return };
        let mut freed = 0;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(thread) = name.to_str().and_then(|n| n.get(..36)).and_then(|n| Uuid::parse_str(n).ok()) else {
                continue;
            };
            if keep.contains(&thread) {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if std::fs::remove_file(entry.path()).is_ok() {
                freed += size;
                inner.lanes.remove(&thread);
            }
        }
        if let Some(total) = inner.total.as_mut() {
            *total = total.saturating_sub(freed);
        }
    }
}

/// One item a search found: its lane, its position in the lane's history (as `page` counts), and a snippet of its
/// words around the first match.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Found {
    pub thread: Uuid,
    pub position: usize,
    pub kind: String,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<serde_json::Number>,
    pub snippet: String,
    /// It says the words as one phrase, not only each of them somewhere.
    pub whole: bool,
}

/// Which lanes a search reads, and how much of each it answers.
#[derive(Clone, Debug)]
pub(crate) struct Within {
    /// Only these lanes; None: every lane.
    pub threads: Option<HashSet<Uuid>>,
    /// Only items at or after this time, in milliseconds; one without a time counts by its lane's file.
    pub since: Option<u64>,
    /// Results of one lane, so a long one doesn't fill the list.
    pub per_lane: usize,
}

impl Default for Within {
    fn default() -> Self {
        Within {
            threads: None,
            since: None,
            per_lane: usize::MAX,
        }
    }
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub(crate) struct SearchAnswer {
    pub results: Vec<Found>,
    /// A bound stopped the search before it read everything.
    pub truncated: bool,
}

impl History {
    /// The items that say the words of `query` (needle.rs): newest lane first (by its file's last change), newest item
    /// first within a lane, at most `limit` (and `MOST_FOUND`). Files that aren't a lane's plain file within its bound
    /// are skipped, as are lines that aren't one item.
    pub(crate) fn search(&self, query: &str, limit: usize, within: &Within) -> SearchAnswer {
        let limit = limit.min(MOST_FOUND);
        let Some(needle) = Needle::new(query).filter(|_| limit > 0) else {
            return SearchAnswer::default();
        };
        let mut files: Vec<(std::time::SystemTime, Uuid, PathBuf, u64)> = std::fs::read_dir(&self.folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name();
                let thread = Uuid::parse_str(name.to_str()?.strip_suffix(".jsonl")?).ok()?;
                // Only the names this file writes: a set-aside `damaged-*` file or any other spelling isn't a lane's.
                if name.to_str()? != format!("{thread}.jsonl") {
                    return None;
                }
                if within.threads.as_ref().is_some_and(|threads| !threads.contains(&thread)) {
                    return None;
                }
                let metadata = std::fs::symlink_metadata(entry.path()).ok()?;
                if !metadata.is_file() || metadata.len() > MOST_LANE_BYTES {
                    return None;
                }
                Some((metadata.modified().ok()?, thread, entry.path(), metadata.len()))
            })
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let mut answer = SearchAnswer::default();
        let mut read = 0u64;
        for (changed, thread, path, size) in files {
            let changed = changed.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
            // Nothing in a file is newer than its last change.
            if within.since.is_some_and(|since| changed < since) {
                break;
            }
            if read + size > MOST_SEARCH_BYTES {
                answer.truncated = true;
                break;
            }
            let Ok(data) = std::fs::read(&path) else { continue };
            read += data.len() as u64;
            // The best of the lane: the phrase before the words apart, and what was said before a tool's line or a
            // notice; newest first among equals. Read on until there are enough of the best kind.
            let mut best: [Vec<Found>; 4] = Default::default();
            for (start, line) in needle.lines(&data) {
                if best[0].len() == within.per_lane {
                    break;
                }
                let Some(mut found) = found_in(line, &needle, thread) else {
                    continue;
                };
                let at = found.at.as_ref().and_then(serde_json::Number::as_u64).unwrap_or(changed);
                if within.since.is_some_and(|since| at < since) {
                    continue;
                }
                let kind = 2 * usize::from(!found.whole) + usize::from(!matches!(found.kind.as_str(), "you" | "agent" | "question"));
                if best[kind].len() < within.per_lane {
                    // Counted from the start only for the ones that match: `page` counts the same way.
                    found.position = memchr::memchr_iter(b'\n', &data[..start]).count();
                    best[kind].push(found);
                }
            }
            for found in best.into_iter().flatten().take(within.per_lane) {
                if answer.results.len() == limit {
                    answer.truncated = true;
                    return answer;
                }
                answer.results.push(found);
            }
        }
        answer
    }
}

impl History {
    /// The first of a lane's items that `is` accepts.
    pub(crate) fn find(&self, thread: Uuid, is: impl Fn(&Value) -> bool) -> Option<Value> {
        let path = self.file(thread);
        let metadata = std::fs::symlink_metadata(&path).ok()?;
        if !metadata.is_file() || metadata.len() > MOST_LANE_BYTES {
            return None;
        }
        std::fs::read(&path)
            .ok()?
            .split(|byte| *byte == b'\n')
            .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
            .find(|item| is(item))
    }
}

/// The line's item, if its words say the needle's (its position is the caller's to fill in).
fn found_in(line: &[u8], needle: &Needle, thread: Uuid) -> Option<Found> {
    let item = serde_json::from_slice::<Value>(line).ok()?;
    let words = item_words(&item)?;
    let found = needle.find(words)?;
    Some(Found {
        thread,
        position: 0,
        kind: item.get("kind")?.as_str()?.to_owned(),
        id: item.get("id")?.as_str()?.to_owned(),
        at: item.get("at").and_then(|at| at.as_number()).cloned(),
        snippet: snippet(words, found.start),
        whole: found.whole,
    })
}

/// The words a chat item shows its reader; None for one without any.
pub(crate) fn item_words(item: &Value) -> Option<&str> {
    let field = match item.get("kind")?.as_str()? {
        "you" | "agent" | "notice" => "text",
        "tool" | "question" => "summary",
        _ => return None,
    };
    item.get(field)?.as_str()
}

/// Appends whole lines to the lane's file, made owner-only in an owner-only folder.
fn write_lines(folder: &Path, path: &Path, lines: &[u8]) -> std::io::Result<()> {
    if !folder.is_dir() {
        std::fs::create_dir_all(folder)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(path)?;
    file.write_all(lines)?;
    file.sync_data()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn folder() -> PathBuf {
        std::env::temp_dir()
            .join(format!("vix-history-{}", Uuid::new_v4()))
            .join("LaneHistory")
    }

    fn item(n: usize) -> Value {
        json!({ "kind": "agent", "id": format!("i{n}"), "text": format!("step {n}") })
    }

    fn ids(items: &[Value]) -> Vec<String> {
        items.iter().map(|i| i["id"].as_str().unwrap().to_owned()).collect()
    }

    #[test]
    fn items_go_in_once_and_come_back_a_page_at_a_time_oldest_first() {
        let folder = folder();
        let history = History::new(folder.clone());
        let thread = Uuid::new_v4();
        assert_eq!(history.count(thread), 0);
        assert!(!folder.exists(), "nothing is written until there is something to keep");
        let first: Vec<Value> = (0..250).map(item).collect();
        assert_eq!(history.append(thread, &first), 250);
        // A later save that still holds some of them adds only the new ones.
        let more: Vec<Value> = (200..300).map(item).collect();
        assert_eq!(history.append(thread, &more), 300);
        let (page, from) = history.page(thread, 300, 200).unwrap();
        assert_eq!((page.len(), from), (200, 100));
        assert_eq!(page[0]["id"], "i100");
        assert_eq!(page[199]["id"], "i299");
        let (page, from) = history.page(thread, from, 200).unwrap();
        assert_eq!((ids(&page)[..2].to_vec(), from), (vec!["i0".to_owned(), "i1".to_owned()], 0));
        assert_eq!(page.len(), 100);
        assert_eq!(history.page(thread, 0, 200).unwrap(), (vec![], 0));
        // A position past the end reads from the end.
        assert_eq!(history.page(thread, 10_000, 1).unwrap().0[0]["id"], "i299");
        assert_eq!(history.holds(thread, &[item(5), item(999)]), 1);
        // A new launch reads the same file the same way.
        let again = History::new(folder.clone());
        assert_eq!(again.count(thread), 300);
        assert_eq!(again.append(thread, &first), 300);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&folder), 0o700);
            assert_eq!(mode(&folder.join(format!("{thread}.jsonl"))), 0o600);
        }
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn a_cut_short_last_line_and_a_damaged_line_lose_only_themselves() {
        let folder = folder();
        let thread = Uuid::new_v4();
        let history = History::new(folder.clone());
        history.append(thread, &(0..3).map(item).collect::<Vec<_>>());
        let path = folder.join(format!("{thread}.jsonl"));
        let mut data = std::fs::read(&path).unwrap();
        data.extend_from_slice(b"not json\n{\"kind\":\"agent\",\"id\":\"half");
        std::fs::write(&path, &data).unwrap();
        let reopened = History::new(folder.clone());
        assert_eq!(
            reopened.count(thread),
            4,
            "three items and the damaged line; the half line is cut off"
        );
        let (page, from) = reopened.page(thread, 4, 10).unwrap();
        assert_eq!((ids(&page), from), (vec!["i0".into(), "i1".into(), "i2".into()], 0));
        assert_eq!(reopened.append(thread, &[item(3)]), 5);
        assert_eq!(reopened.page(thread, 5, 1).unwrap().0[0]["id"], "i3");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn a_file_over_its_bound_is_set_aside_and_a_lane_stops_growing_at_its_bound() {
        let folder = folder();
        std::fs::create_dir_all(&folder).unwrap();
        let thread = Uuid::new_v4();
        let path = folder.join(format!("{thread}.jsonl"));
        File::create(&path).unwrap().set_len(MOST_LANE_BYTES + 1).unwrap();
        let history = History::new(folder.clone());
        assert_eq!(history.count(thread), 0);
        assert!(!path.exists());
        assert!(std::fs::read_dir(&folder)
            .unwrap()
            .any(|e| e.unwrap().file_name().to_string_lossy().contains(".damaged-")));
        // At most `MOST_ITEMS` per lane: the newest past it aren't kept here.
        let many: Vec<Value> = (0..MOST_ITEMS + 10)
            .map(|n| json!({ "kind": "tool", "id": format!("t{n}") }))
            .collect();
        assert_eq!(history.append(thread, &many), MOST_ITEMS);
        assert_eq!(history.append(thread, &[item(1)]), MOST_ITEMS);
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn a_page_stays_within_its_bytes_keeping_the_items_nearest_the_reader() {
        let folder = folder();
        let history = History::new(folder.clone());
        let thread = Uuid::new_v4();
        let big = |n: usize| json!({ "kind": "agent", "id": format!("b{n}"), "text": "x".repeat(60 * 1024) });
        history.append(thread, &(0..100).map(big).collect::<Vec<_>>());
        let (page, from) = history.page(thread, 100, 200).unwrap();
        assert!(page.len() < 100 && !page.is_empty());
        assert_eq!(page.last().unwrap()["id"], "b99");
        assert_eq!(from, 100 - page.len());
        assert!(serde_json::to_vec(&page).unwrap().len() <= MOST_PAGE_BYTES + 64 * 1024);
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    fn found(answer: &SearchAnswer) -> Vec<(Uuid, usize, &str, &str)> {
        answer
            .results
            .iter()
            .map(|f| (f.thread, f.position, f.kind.as_str(), f.snippet.as_str()))
            .collect()
    }

    #[test]
    fn search_finds_words_in_text_and_summaries_in_any_case() {
        let folder = folder();
        let history = History::new(folder.clone());
        let thread = Uuid::new_v4();
        history.append(
            thread,
            &[
                json!({ "kind": "you", "id": "y0", "text": "Fix the Login\n\n  page", "at": 1_766_000_000_000u64 }),
                json!({ "kind": "agent", "id": "a0", "text": "Looking at the login form." }),
                json!({ "kind": "tool", "id": "t0", "summary": "Ran npm test in LOGIN/" }),
                json!({ "kind": "question", "id": "q0", "summary": "Allow editing login.ts?", "reason": "Not in the summary" }),
                json!({ "kind": "notice", "id": "n0", "tone": "info", "text": "Stopped" }),
                json!({ "kind": "turn", "id": "x0", "text": "login in a kind that isn't searched" }),
                json!({ "kind": "tool", "id": "t1", "text": "login, but a tool's words are its summary" }),
            ],
        );
        let answer = history.search("  lOgIn ", 50, &Within::default());
        assert!(!answer.truncated);
        assert_eq!(
            found(&answer),
            vec![
                (thread, 3, "question", "Allow editing login.ts?"),
                (thread, 1, "agent", "Looking at the login form."),
                (thread, 0, "you", "Fix the Login page"),
                // What was said comes before a tool's line.
                (thread, 2, "tool", "Ran npm test in LOGIN/"),
            ]
        );
        assert_eq!(answer.results[2].id, "y0");
        let json = serde_json::to_value(&answer).unwrap();
        assert_eq!(json["results"][2]["at"], json!(1_766_000_000_000u64));
        assert!(json["results"][1].get("at").is_none(), "no time, no field");
        assert_eq!(json["results"][2]["thread"], json!(thread.to_string()));
        assert_eq!(json["truncated"], json!(false));
        // Words that appear nowhere, and words only in a field that isn't searched.
        assert_eq!(history.search("logout", 50, &Within::default()), SearchAnswer::default());
        assert_eq!(history.search("not in the", 50, &Within::default()), SearchAnswer::default());
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn search_needs_two_to_two_hundred_characters_and_holds_to_its_limit() {
        let folder = folder();
        let history = History::new(folder.clone());
        let thread = Uuid::new_v4();
        history.append(thread, &(0..10).map(item).collect::<Vec<_>>());
        for short in ["", "s", "  s  ", "é"] {
            assert_eq!(history.search(short, 50, &Within::default()), SearchAnswer::default(), "{short:?}");
        }
        assert_eq!(history.search(&"s".repeat(201), 50, &Within::default()), SearchAnswer::default());
        assert_eq!(history.search("st", 50, &Within::default()).results.len(), 10);
        let limited = history.search("step", 3, &Within::default());
        assert_eq!(
            limited.results.iter().map(|f| f.position).collect::<Vec<_>>(),
            vec![9, 8, 7],
            "newest first"
        );
        assert!(limited.truncated);
        // Exactly as many as the limit: nothing was left out.
        assert!(!history.search("step", 10, &Within::default()).truncated);
        assert_eq!(history.search("step", 0, &Within::default()), SearchAnswer::default());
        assert_eq!(
            history.search("step", 10_000, &Within::default()).results.len(),
            10,
            "held to MOST_FOUND"
        );
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn a_snippet_is_cut_on_character_boundaries_around_the_match() {
        let words = format!("{}Needle{}", "é ".repeat(150), "ü".repeat(300));
        let start = Needle::new("needle").unwrap().find(&words).unwrap().start;
        assert_eq!(&words[start..start + 6], "Needle");
        let cut = snippet(&words, start);
        assert!(cut.starts_with('…') && cut.ends_with('…'), "{cut}");
        assert!(cut.contains("Needle"));
        assert!(cut.chars().count() <= 160 + 2);
        // Near the end, the snippet reaches back for its full length.
        let tail = format!("{}end", "ğ".repeat(400));
        let cut = snippet(&tail, Needle::new("end").unwrap().find(&tail).unwrap().start);
        assert!(cut.starts_with('…') && cut.ends_with("end"), "{cut}");
        assert_eq!(cut.chars().count(), 160 + 1);
        // Whole words when they fit, whitespace runs as one space.
        assert_eq!(snippet("a  \t b\n\nc", 0), "a b c");
        // A character whose lowercase is longer maps back to itself.
        let odd = "İİİ istanbul";
        assert_eq!(&odd[Needle::new("istanbul").unwrap().find(odd).unwrap().start..], "istanbul");
        // The search itself finds it through a multibyte line.
        let folder = folder();
        let history = History::new(folder.clone());
        let thread = Uuid::new_v4();
        history.append(thread, &[json!({ "kind": "agent", "id": "a", "text": words })]);
        let answer = history.search("NEEDLE", 5, &Within::default());
        assert_eq!(answer.results.len(), 1);
        assert!(answer.results[0].snippet.contains("Needle"));
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn search_skips_damaged_lines_and_files_that_arent_a_lanes() {
        let folder = folder();
        let history = History::new(folder.clone());
        let (older, newer) = (Uuid::new_v4(), Uuid::new_v4());
        history.append(older, &[item(0)]);
        history.append(newer, &[item(1)]);
        // A damaged line keeps its position; a half line still being appended isn't one yet.
        let path = folder.join(format!("{newer}.jsonl"));
        let mut data = b"step not json\n[\"step\"]\n".to_vec();
        data.extend_from_slice(&std::fs::read(&path).unwrap());
        data.extend_from_slice(b"{\"kind\":\"agent\",\"id\":\"half\",\"text\":\"step");
        std::fs::write(&path, &data).unwrap();
        let at = |seconds| std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(seconds);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(at(2_000_000_000))
            .unwrap();
        let old = folder.join(format!("{older}.jsonl"));
        File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(at(1_000_000_000))
            .unwrap();
        // Set-aside, misnamed and oversized files are never read.
        let line = b"{\"kind\":\"agent\",\"id\":\"x\",\"text\":\"step\"}\n";
        std::fs::write(folder.join(format!("{older}.damaged-1")), line).unwrap();
        std::fs::write(folder.join(format!("{}.jsonl", Uuid::new_v4().simple())), line).unwrap();
        std::fs::write(folder.join("notes.jsonl"), line).unwrap();
        let big = Uuid::new_v4();
        File::create(folder.join(format!("{big}.jsonl")))
            .unwrap()
            .set_len(MOST_LANE_BYTES + 1)
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&old, folder.join(format!("{}.jsonl", Uuid::new_v4()))).unwrap();
        let answer = history.search("STEP", 50, &Within::default());
        assert_eq!(found(&answer), vec![(newer, 2, "agent", "step 1"), (older, 0, "agent", "step 0")]);
        assert!(!answer.truncated);
        assert_eq!(history.page(newer, 3, 10).unwrap().1, 0, "the same positions `page` counts");
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn search_stops_after_reading_its_bytes() {
        let folder = folder();
        let history = History::new(folder.clone());
        let (full, small) = (Uuid::new_v4(), Uuid::new_v4());
        history.append(small, &[item(0)]);
        let at = |seconds| std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(seconds);
        let path = folder.join(format!("{small}.jsonl"));
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(at(1_000_000_000))
            .unwrap();
        // A lane at its bound, changed last: read first, and nothing is left for the other.
        let big = File::create(folder.join(format!("{full}.jsonl"))).unwrap();
        big.set_len(MOST_SEARCH_BYTES).unwrap();
        big.set_modified(at(2_000_000_000)).unwrap();
        let answer = history.search("step", 50, &Within::default());
        assert_eq!((answer.results.len(), answer.truncated), (0, true));
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }

    #[test]
    fn files_of_lanes_no_longer_saved_are_removed() {
        let folder = folder();
        let history = History::new(folder.clone());
        let (kept, gone) = (Uuid::new_v4(), Uuid::new_v4());
        history.append(kept, &[item(0)]);
        history.append(gone, &[item(0)]);
        std::fs::write(folder.join(format!("{gone}.damaged-1")), b"x").unwrap();
        std::fs::write(folder.join("notes.txt"), b"not ours").unwrap();
        history.keep_only(&HashSet::from([kept]));
        let mut names: Vec<String> = std::fs::read_dir(&folder)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, vec![format!("{kept}.jsonl"), "notes.txt".to_owned()]);
        assert_eq!(history.count(gone), 0);
        let _ = std::fs::remove_dir_all(folder.parent().unwrap());
    }
}
