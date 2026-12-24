//! The pictures of the GitHub people on a pull request's page.
//!
//! GitHub's own answer about the pull request names each person's picture (`pull_request.rs`). The address stays here:
//! it must be a person's picture on GitHub's own picture host, and the window only gets the logins that have one and
//! asks for a picture by the page and a login. Rust fetches it (https, no redirect, no sign-in, nothing about the
//! person), checks what came by its own first bytes and its size in pixels before anything is decoded, draws it again as
//! a small PNG and hands the window that. Kept on disk for a week. Whatever goes wrong is quiet: the page keeps the
//! person's initials.
//!
//! The drawing is the system's own (`avatars/macos.rs`). Elsewhere nothing here can decode a picture, so none is offered
//! and nothing is asked of GitHub.

#[cfg(target_os = "macos")]
mod macos;

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use tauri::State;
use tokio::sync::Semaphore;
use url::Url;

use crate::{
    agent_updates::{public_client, public_get, Fetch},
    failure::Failure,
    guidance_pictures::{cleaned, sha256_hex, MediaType},
    pull_request::{login, target},
    terminal_saved::write_private,
};

/// The one host asked.
const HOST: &str = "avatars.githubusercontent.com";
const ADDRESS_BYTES: usize = 512;
const MOST_BYTES: usize = 512 * 1024;
const TIMEOUT: Duration = Duration::from_secs(5);
const AT_ONCE: usize = 4;
/// People with a picture on one page, and pages whose addresses are remembered.
const PEOPLE: usize = 60;
const PAGES: usize = 40;

/// How long a picture is kept, and how long a failure is before GitHub is asked again.
const KEPT: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const FAILED: Duration = Duration::from_secs(15 * 60);
const FOLDER_BYTES: u64 = 8 * 1024 * 1024;
const FOLDER_FILES: usize = 600;

/// The type a picture's first bytes say. Nothing else is decoded: SVG and every other kind is refused.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Kind {
    Png,
    Jpeg,
    Gif,
    WebP,
}

impl Kind {
    fn of(bytes: &[u8]) -> Option<Self> {
        if MediaType::Png.matches(bytes) {
            Some(Kind::Png)
        } else if MediaType::Jpeg.matches(bytes) {
            Some(Kind::Jpeg)
        } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            Some(Kind::Gif)
        } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
            Some(Kind::WebP)
        } else {
            None
        }
    }
}

/// A person's picture as GitHub addresses it: https on its usual port, the one host, `/u/<number>`.
fn address(text: &str) -> Option<Url> {
    if text.len() > ADDRESS_BYTES || text.contains(|c: char| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let url = Url::parse(text).ok()?;
    let person = url.path().strip_prefix("/u/")?;
    let fine = url.scheme() == "https"
        && url.host_str() == Some(HOST)
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && (1..=20).contains(&person.len())
        && person.bytes().all(|b| b.is_ascii_digit());
    fine.then_some(url)
}

/// The people GitHub's answer about a pull request names, each with their picture's address, in the order the page
/// shows them. A bot or an agent's app has no picture here: the page draws their own marks.
pub(crate) fn addresses(pull: &Value) -> Vec<(String, String)> {
    let each = |list: &Value| list["nodes"].as_array().cloned().unwrap_or_default();
    let mut people = vec![pull["author"].clone(), pull["mergedBy"].clone()];
    people.extend(each(&pull["reviewRequests"]).iter().map(|r| r["requestedReviewer"].clone()));
    people.extend(each(&pull["reviews"]).iter().map(|r| r["author"].clone()));
    people.extend(each(&pull["comments"]).iter().map(|c| c["author"].clone()));
    for thread in each(&pull["reviewThreads"]) {
        people.extend(each(&thread["comments"]).iter().map(|c| c["author"].clone()));
    }
    for commit in each(&pull["commits"]) {
        people.extend(each(&commit["commit"]["authors"]).iter().map(|a| a["user"].clone()));
    }
    let mut found: Vec<(String, String)> = Vec::new();
    for person in people.iter().filter(|p| p["__typename"] == "User") {
        let (Some(name), Some(picture)) = (login(person), person["avatarUrl"].as_str()) else {
            continue;
        };
        if found.len() < PEOPLE && !found.iter().any(|(known, _)| *known == name) && address(picture).is_some() {
            found.push((name, picture.to_string()));
        }
    }
    found
}

/// What came, as a small PNG without metadata. None for anything that isn't a picture of a kind and a size taken.
fn small(bytes: &[u8]) -> Option<Vec<u8>> {
    drawn(bytes, MOST_BYTES)
}

/// The same for a picture of at most `most` bytes (the person's own, `profile.rs`).
pub(crate) fn drawn(bytes: &[u8], most: usize) -> Option<Vec<u8>> {
    if bytes.len() > most {
        return None;
    }
    let drawn = draw(Kind::of(bytes)?, bytes)?;
    cleaned(MediaType::Png, &drawn).ok()
}

#[cfg(target_os = "macos")]
use macos::draw;
#[cfg(not(target_os = "macos"))]
fn draw(_: Kind, _: &[u8]) -> Option<Vec<u8>> {
    None
}

pub struct Avatars {
    folder: PathBuf,
    fetch: Option<Fetch>,
    /// The addresses last read, by pull request and login.
    pages: Mutex<HashMap<String, HashMap<String, String>>>,
    turns: Semaphore,
}

impl Avatars {
    pub fn new(folder: PathBuf) -> Self {
        let fetch = cfg!(target_os = "macos").then(|| public_get(public_client(TIMEOUT), MOST_BYTES));
        Self::with(folder, fetch.flatten())
    }

    fn with(folder: PathBuf, fetch: Option<Fetch>) -> Self {
        Avatars {
            folder,
            fetch,
            pages: Mutex::default(),
            turns: Semaphore::new(AT_ONCE),
        }
    }

    /// Keeps the addresses a page was read with and leaves the window the logins alone (`pictures`).
    pub(crate) fn take(&self, page: &mut Value) {
        let known: HashMap<String, String> = serde_json::from_value(page["pictures"].take()).unwrap_or_default();
        let mut names: Vec<&String> = known.keys().collect();
        names.sort();
        page["pictures"] = if self.fetch.is_some() { json!(names) } else { json!([]) };
        let Some(url) = page["url"].as_str() else { return };
        let mut pages = self.pages.lock().unwrap();
        if pages.len() >= PAGES && !pages.contains_key(url) {
            pages.clear();
        }
        pages.insert(url.to_string(), known);
    }

    /// The picture of someone on a page that was read, as a `data:` address the window can draw.
    async fn picture(&self, page: &str, login: &str, now: SystemTime) -> Option<String> {
        let known = self.pages.lock().unwrap().get(page).and_then(|people| people.get(login)).cloned()?;
        let address = address(&known)?;
        let file = self.folder.join(sha256_hex(address.as_str().as_bytes()));
        let shown = |png: Vec<u8>| (!png.is_empty()).then(|| format!("data:image/png;base64,{}", STANDARD.encode(png)));
        if let Some(kept) = kept(&file, now) {
            return shown(kept);
        }
        let _turn = self.turns.acquire().await.ok()?;
        // Someone else may have asked for the same one while this waited.
        if let Some(kept) = kept(&file, now) {
            return shown(kept);
        }
        let came = self.fetch.as_ref()?(address.into()).await;
        let folder = self.folder.clone();
        let png = tokio::task::spawn_blocking(move || {
            let png = came.and_then(|bytes| small(&bytes)).unwrap_or_default();
            // A cache that can't be written only means asking again.
            let _ = write_private(&folder, &file, &png);
            sweep(&folder, now);
            png
        });
        shown(png.await.ok()?)
    }

    pub fn sweep(&self) {
        sweep(&self.folder, SystemTime::now());
    }
}

/// What is kept for an address: a picture, or nothing at all where asking failed. None when it's time to ask.
fn kept(file: &Path, now: SystemTime) -> Option<Vec<u8>> {
    let about = std::fs::symlink_metadata(file).ok().filter(|m| m.is_file())?;
    let age = now.duration_since(about.modified().ok()?).unwrap_or_default();
    if about.len() == 0 {
        return (age < FAILED).then(Vec::new);
    }
    if age >= KEPT || about.len() > MOST_BYTES as u64 {
        return None;
    }
    std::fs::read(file).ok().filter(|bytes| Kind::of(bytes) == Some(Kind::Png))
}

/// Old pictures go, and the oldest of what is left once there is too much of it.
fn sweep(folder: &Path, now: SystemTime) {
    let Ok(files) = std::fs::read_dir(folder) else { return };
    let mut files: Vec<(Duration, u64, PathBuf)> = files
        .flatten()
        .filter_map(|file| {
            let about = file.metadata().ok().filter(|m| m.is_file())?;
            let age = now.duration_since(about.modified().ok()?).unwrap_or_default();
            Some((age, about.len(), file.path()))
        })
        .collect();
    files.sort();
    let mut total = 0;
    for (index, (age, size, path)) in files.into_iter().enumerate() {
        total += size;
        if age >= KEPT || total > FOLDER_BYTES || index >= FOLDER_FILES {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Someone's picture, by the page they are on and their login there. Null, and nothing said, when there is none.
#[tauri::command]
pub async fn pull_request_picture(avatars: State<'_, Avatars>, url: String, login: String) -> Result<Option<String>, Failure> {
    Ok(avatars.picture(&target(&url)?.url, &login, SystemTime::now()).await)
}

#[cfg(test)]
mod tests;
