//! "Share this session": the text the share sheet shows, sent as messages in the team project's channel (Team Chat).
//!
//! The window hands Rust the finished messages (`app/src/model/shareSession.ts` cleaned them, and the sheet drew them);
//! Rust sends them as they are, never changed. The ids are Rust's own and are written to `shared-sessions.json` before
//! the first message goes, so a retry after a lost answer can't post twice, and Remove deletes exactly what this app
//! sent and nothing a page names. The file holds ids, never a word of the text.
//!
//! Also Save as file: the same text into a file the person picks in the native dialog.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::auth::Account;
use crate::backend;
use crate::commands::AppState;
use crate::config::Backend;
use crate::failure::Failure;
use crate::guidance_pictures::sha256_hex;
use crate::restore::write_atomically;

const VERSION: u64 = 1;
/// As `MAX_PARTS` in app/src/model/shareSession.ts, and a chat message's most UTF-16 units on the server.
const MAX_PARTS: usize = 20;
const MAX_PART: usize = 8_000;
const MAX_SHARES: usize = 2_000;
const MAX_FILE: u64 = 8 * 1024 * 1024;
/// Save as file: more than twenty messages of the longest characters.
const MAX_SAVED: usize = 1024 * 1024;

/// One shared request: where it went and the messages it became.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Share {
    request: Uuid,
    user: Uuid,
    share: Uuid,
    project: Uuid,
    /// The text's SHA-256, so only the same text goes on where an interrupted share stopped.
    digest: String,
    messages: Vec<Uuid>,
    /// How many the server confirmed.
    sent: usize,
    at: f64,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    version: u64,
    shares: Vec<Share>,
}

/// What the page gets of a share: no message ids.
#[derive(Debug, PartialEq, Serialize)]
pub struct Shared {
    request: Uuid,
    share: Uuid,
    project: Uuid,
    messages: usize,
    sent: usize,
    at: f64,
}

impl From<&Share> for Shared {
    fn from(share: &Share) -> Self {
        Shared {
            request: share.request,
            share: share.share,
            project: share.project,
            messages: share.messages.len(),
            sent: share.sent,
            at: share.at,
        }
    }
}

fn storage() -> Failure {
    Failure::new(
        "storage",
        "Vix Code couldn't save which messages it sends, so it sent nothing more.",
    )
}

/// Text a person could have read in the preview: no control characters but line ends and tabs.
fn readable(text: &str) -> bool {
    text.chars().all(|c| !c.is_control() || matches!(c, '\n' | '\t'))
}

fn valid_parts(parts: &[String]) -> bool {
    (1..=MAX_PARTS).contains(&parts.len())
        && parts
            .iter()
            .all(|part| !part.trim().is_empty() && part.encode_utf16().count() <= MAX_PART && readable(part))
}

fn digest(parts: &[String]) -> Result<String, Failure> {
    Ok(sha256_hex(&serde_json::to_vec(parts).map_err(|_| storage())?))
}

/// The shares of this computer, in `shared-sessions.json`. Everything runs under one lock: a second press waits, then
/// finds what the first one did.
pub struct Shares {
    file: PathBuf,
    /// None until read. An unreadable or newer file is never written over.
    loaded: Mutex<Option<Vec<Share>>>,
}

impl Shares {
    pub fn new(file: PathBuf) -> Arc<Self> {
        Arc::new(Shares {
            file,
            loaded: Mutex::new(None),
        })
    }

    fn read(&self) -> Result<Vec<Share>, Failure> {
        let unreadable = || {
            Failure::new(
                "sharesUnreadable",
                "This version of Vix Code can't read what was shared before, so it left it as it is. Update it to share.",
            )
        };
        let size = match std::fs::metadata(&self.file) {
            Ok(metadata) => metadata.len(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(unreadable()),
        };
        if size <= MAX_FILE {
            let data = std::fs::read(&self.file).map_err(|_| unreadable())?;
            let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
            if value["version"].as_u64().is_some_and(|version| version > VERSION) {
                return Err(unreadable());
            }
            if let Ok(saved) = serde_json::from_value::<Saved>(value) {
                return Ok(saved.shares);
            }
        }
        // Damaged: set aside, never written over.
        let aside = self.file.with_file_name(format!("shared-sessions.damaged-{}.json", Uuid::new_v4()));
        std::fs::rename(&self.file, aside).map_err(|_| unreadable())?;
        Ok(Vec::new())
    }

    fn write(&self, shares: &[Share]) -> Result<(), Failure> {
        let data = serde_json::to_vec(&Saved {
            version: VERSION,
            shares: shares.to_vec(),
        })
        .map_err(|_| storage())?;
        write_atomically(&self.file, &data).map_err(|_| storage())
    }

    fn open<'a>(&self, loaded: &'a mut Option<Vec<Share>>) -> Result<&'a mut Vec<Share>, Failure> {
        if loaded.is_none() {
            *loaded = Some(self.read()?);
        }
        Ok(loaded.as_mut().expect("just read"))
    }

    async fn list(&self, user: Uuid) -> Result<Vec<Shared>, Failure> {
        let mut loaded = self.loaded.lock().await;
        Ok(self
            .open(&mut loaded)?
            .iter()
            .filter(|share| share.user == user)
            .map(Shared::from)
            .collect())
    }

    /// Sends the messages in order, the later ones as replies to the first. The same text to the same place goes on
    /// where it stopped; anything else for a request already shared is refused until that is removed.
    async fn send(
        &self,
        server: &Server<'_>,
        request: Uuid,
        share: Uuid,
        project: Uuid,
        parts: &[String],
        at: f64,
    ) -> Result<Shared, Failure> {
        if !valid_parts(parts) {
            return Err(Failure::invalid("That text can't be shared."));
        }
        let digest = digest(parts)?;
        let user = server.user().await?;
        let mut loaded = self.loaded.lock().await;
        let shares = self.open(&mut loaded)?;
        let known = shares.iter().position(|known| known.request == request && known.user == user);
        if let Some(known) = known.map(|index| &shares[index]) {
            if (known.share, known.project, &known.digest) != (share, project, &digest) {
                return Err(Failure::new(
                    "alreadyShared",
                    "This session was shared before. Remove that first, then share it again.",
                ));
            }
            if known.sent == known.messages.len() {
                return Ok(known.into());
            }
        }
        let channel = server.channel(share, project).await?;
        let index = match known {
            Some(index) => index,
            None => {
                let mut next = shares.clone();
                if next.len() >= MAX_SHARES {
                    next.remove(0);
                }
                next.push(Share {
                    request,
                    user,
                    share,
                    project,
                    digest,
                    messages: parts.iter().map(|_| Uuid::new_v4()).collect(),
                    sent: 0,
                    at,
                });
                // Written before the first message goes, so Remove always knows it.
                self.write(&next)?;
                *shares = next;
                shares.len() - 1
            }
        };
        for next in shares[index].sent..parts.len() {
            let messages = &shares[index].messages;
            let mut body = json!({ "action": "send", "id": messages[next], "channel": channel, "body": parts[next] });
            if next > 0 {
                body["parent"] = json!(messages[0]);
            }
            server.call(body).await?;
            shares[index].sent = next + 1;
            self.write(shares)?;
        }
        Ok((&shares[index]).into())
    }

    /// Deletes the messages this app sent for the request, the replies first. A message the server doesn't have (it
    /// never arrived) is gone already, as long as the team can still be reached; else nothing is claimed.
    async fn remove(&self, server: &Server<'_>, request: Uuid) -> Result<(), Failure> {
        let user = server.user().await?;
        let mut loaded = self.loaded.lock().await;
        let shares = self.open(&mut loaded)?;
        let Some(index) = shares.iter().position(|known| known.request == request && known.user == user) else {
            return Ok(());
        };
        let known = shares[index].clone();
        let mut reached = false;
        for message in known.messages.iter().rev() {
            match server.call(json!({ "action": "delete", "message": message })).await {
                Ok(_) => reached = true,
                Err(failure) if failure.reason == "chat_not_found" => {
                    if !reached {
                        server.project_channel(known.share, known.project).await.map_err(|failure| {
                            if failure.reason == "chat_not_found" {
                                no_access()
                            } else {
                                failure
                            }
                        })?;
                        reached = true;
                    }
                }
                Err(failure) => return Err(failure),
            }
        }
        shares.remove(index);
        self.write(shares)
    }
}

fn no_access() -> Failure {
    Failure::new(
        "teamGone",
        "You're no longer in that team, so Vix Code can't remove it. Ask the team's owner to delete the messages.",
    )
}

/// The team chat as the signed-in person.
struct Server<'a> {
    http: &'a reqwest::Client,
    backend: &'a Backend,
    account: &'a Account,
}

impl Server<'_> {
    async fn user(&self) -> Result<Uuid, Failure> {
        self.account
            .summary()
            .await
            .user_id
            .and_then(|id| id.parse().ok())
            .ok_or_else(|| Failure::new("signedOut", "Sign in to share with your team."))
    }

    async fn call(&self, body: Value) -> Result<Value, Failure> {
        backend::call_chat_from_rust(self.http, self.backend, self.account, body).await
    }

    async fn project_channel(&self, share: Uuid, project: Uuid) -> Result<Value, Failure> {
        self.call(json!({ "action": "projectChannel", "share": share, "project": project }))
            .await
    }

    /// The team project's channel, when the person may write in it. The sheet says the whole team reads it, so any
    /// other kind of channel is refused.
    async fn channel(&self, share: Uuid, project: Uuid) -> Result<Uuid, Failure> {
        let answer = self.project_channel(share, project).await?;
        let channel = &answer["channel"];
        let id = backend::uuid_text(channel.get("id")).and_then(|id| Uuid::parse_str(&id).ok());
        let same = backend::uuid_text(channel.get("share")).is_none_or(|id| id == share.to_string());
        let Some(id) = id.filter(|_| same && channel["isPrivate"] != Value::Bool(true)) else {
            return Err(Failure::new("server", "Vixentio couldn't answer right now. Try again in a moment."));
        };
        if channel["canWrite"] != Value::Bool(true) {
            return Err(Failure::new(
                "viewerOnly",
                "Viewers can't write in this team's chat, so this can't be shared there.",
            ));
        }
        Ok(id)
    }
}

fn server(state: &AppState) -> Result<Server<'_>, Failure> {
    let (backend, account) = state.account()?;
    Ok(Server {
        http: &state.http,
        backend,
        account,
    })
}

fn now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |since| since.as_millis() as f64)
}

/// What the signed-in person shared from this computer.
#[tauri::command]
pub async fn session_shares(state: State<'_, AppState>, shares: State<'_, Arc<Shares>>) -> Result<Vec<Shared>, Failure> {
    let user = server(&state)?.user().await?;
    shares.list(user).await
}

/// Sends the sheet's messages to the team project's channel.
#[tauri::command]
pub async fn session_share(
    state: State<'_, AppState>,
    shares: State<'_, Arc<Shares>>,
    request: Uuid,
    share: Uuid,
    project: Uuid,
    parts: Vec<String>,
) -> Result<Shared, Failure> {
    shares.send(&server(&state)?, request, share, project, &parts, now()).await
}

/// Deletes what `session_share` sent for this request.
#[tauri::command]
pub async fn session_share_remove(state: State<'_, AppState>, shares: State<'_, Arc<Shares>>, request: Uuid) -> Result<(), Failure> {
    shares.remove(&server(&state)?, request).await
}

/// A file's name the page may suggest: lowercase letters, digits and hyphens, ending in `.md`.
fn valid_name(name: &str) -> bool {
    name.strip_suffix(".md").is_some_and(|stem| {
        (1..=60).contains(&stem.len())
            && stem
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    })
}

/// Saves the sheet's text to a file the person picks in the native Save dialog. True when saved, false when cancelled;
/// never the path.
#[tauri::command]
pub async fn session_save(app: AppHandle, name: String, text: String) -> Result<bool, Failure> {
    if !valid_name(&name) || text.len() > MAX_SAVED || !readable(&text) {
        return Err(Failure::invalid("That text can't be saved."));
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Save session")
        .set_file_name(&name)
        .add_filter("Markdown", &["md"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |file| {
        let _ = sender.send(file);
    });
    let Some(file) = receiver.await.ok().flatten() else {
        return Ok(false);
    };
    let path = file
        .into_path()
        .map_err(|_| Failure::new("storage", "That file location can't be used."))?;
    tokio::fs::write(&path, text.as_bytes())
        .await
        .map_err(|_| Failure::new("storage", "Vix Code couldn't save the file."))?;
    Ok(true)
}

#[cfg(test)]
mod tests;
