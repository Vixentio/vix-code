//! The person's own Vixentio account in Settings › Account: their name, their picture and a new password, as the
//! website's settings page has them.
//!
//! The name is the account's own `profiles` row (the server lets a person read and write only theirs). The picture is
//! the one their teams see: the window draws the chosen file again as a small copy, Rust checks it by its own bytes and
//! cleans it, puts it in the person's own folder and names it to the `chat` function. A picture read back comes only from
//! this backend's signed address or GitHub's picture host, and the window gets a small PNG drawn again here. The password
//! goes to Auth (`auth.rs`) and is never kept, logged or answered.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use reqwest::{header::CONTENT_TYPE, Method, StatusCode};
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{
    ipc::{InvokeBody, Request},
    State,
};
use url::Url;
use uuid::Uuid;

use crate::{
    agent_updates::{public_client, public_get},
    auth::Account,
    avatars,
    backend::{self, call_chat_from_rust},
    commands::AppState,
    config::Backend,
    failure::Failure,
    guidance_pictures::{cleaned, sha256_hex, storage_url, MediaType},
};

const NAME_CHARS: usize = 100;
/// The `avatars` bucket's own limit.
const PICTURE_BYTES: usize = 2_097_152;
const DOWNLOAD_PREFIX: &str = "/storage/v1/object/sign/avatars/";
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Picture {
    /// `initials`, `upload` or `github`.
    source: String,
    /// A small PNG as a `data:` address; None for initials, or when it couldn't be read.
    image: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Profile {
    name: Option<String>,
    picture: Picture,
}

/// The name to keep: one line, trimmed, at most 100 characters; None clears it.
fn name_from(text: &str) -> Option<String> {
    let line: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let name: String = line.trim().chars().take(NAME_CHARS).collect();
    (!name.trim().is_empty()).then(|| name.trim_end().to_string())
}

async fn user(account: &Account) -> Result<Uuid, Failure> {
    account
        .summary()
        .await
        .user_id
        .and_then(|id| id.parse().ok())
        .ok_or_else(|| Failure::new("signedOut", "Sign in to Vixentio first."))
}

/// One request with the person's token, tried once more with a fresh one when the server no longer takes it.
async fn signed(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    user: Uuid,
    build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, Failure> {
    let mut retried = false;
    loop {
        let token = account.access_token_for(Some(user)).await?;
        let response = build(http)
            .header("apikey", &backend.publishable_key)
            .bearer_auth(&token)
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|_| Failure::new("offline", "Vix Code can't reach Vixentio. Check the connection and try again."))?;
        if response.status() == StatusCode::UNAUTHORIZED && !retried {
            retried = true;
            account.forget_access_token_if(&token).await;
            continue;
        }
        return Ok(response);
    }
}

/// Reads the person's row, or writes its name first (`change`: the name, or None inside to clear it).
async fn row(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    user: Uuid,
    change: Option<Option<String>>,
) -> Result<Option<String>, Failure> {
    let address = backend.endpoint(&format!("rest/v1/profiles?id=eq.{user}&select=display_name"));
    let response = signed(http, backend, account, user, |http| match &change {
        None => http.request(Method::GET, address.clone()),
        Some(name) => http
            .request(Method::PATCH, address.clone())
            .header("Prefer", "return=representation")
            .json(&json!({ "display_name": name })),
    })
    .await?;
    let ok = response.status().is_success();
    let bytes = backend::read_bounded_bytes(response, 16 * 1024).await.unwrap_or_default();
    let rows: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    match rows.get(0) {
        Some(row) if ok => Ok(row["display_name"].as_str().and_then(name_from)),
        _ if change.is_some() => Err(Failure::new("server", "Your name wasn't saved. Try again in a moment.")),
        _ => Err(Failure::new("server", "Your account couldn't be read. Try again in a moment.")),
    }
}

/// GitHub's picture host over https, and nothing else about the address taken on trust.
fn github_address(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok().filter(|_| text.len() <= 300)?;
    let fine = url.scheme() == "https"
        && url.host_str() == Some("avatars.githubusercontent.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    fine.then_some(url)
}

/// The picture the `chat` function describes, fetched without the person's token and drawn again small.
async fn picture(backend: &Backend, avatar: &Value) -> Picture {
    let (source, address) = match avatar["source"].as_str() {
        Some("upload") => (
            "upload",
            avatar["uploadURL"].as_str().and_then(|signed| {
                // The function may see Storage at an internal address: only the path and its token are read.
                let url = Url::parse(signed).ok()?;
                storage_url(backend, &format!("{}?{}", url.path(), url.query()?), DOWNLOAD_PREFIX)
            }),
        ),
        Some("github") => ("github", avatar["githubAvatarURL"].as_str().and_then(github_address)),
        _ => ("initials", None),
    };
    let image = match (address, public_get(public_client(Duration::from_secs(6)), PICTURE_BYTES)) {
        (Some(address), Some(fetch)) => match fetch(address.into()).await {
            Some(bytes) => tokio::task::spawn_blocking(move || avatars::drawn(&bytes, PICTURE_BYTES))
                .await
                .ok()
                .flatten(),
            None => None,
        },
        _ => None,
    };
    Picture {
        source: source.into(),
        image: image.map(|png| format!("data:image/png;base64,{}", STANDARD.encode(png))),
    }
}

async fn read(http: &reqwest::Client, backend: &Backend, account: &Account) -> Result<Profile, Failure> {
    let user = user(account).await?;
    let own = async {
        // The name still shows when the picture can't be read.
        match call_chat_from_rust(http, backend, account, json!({ "action": "profile" })).await {
            Ok(answer) => picture(backend, &answer["avatar"]).await,
            Err(_) => Picture {
                source: "initials".into(),
                image: None,
            },
        }
    };
    let (name, picture) = tokio::join!(row(http, backend, account, user, None), own);
    Ok(Profile { name: name?, picture })
}

/// Puts the picture in the person's own folder, named by its SHA-256: one already there is this same picture.
async fn upload(http: &reqwest::Client, backend: &Backend, account: &Account, media: MediaType, bytes: &[u8]) -> Result<Picture, Failure> {
    let refused = || Failure::new("picture", "That picture can't be used. Choose a PNG or JPEG image.");
    if bytes.len() > PICTURE_BYTES {
        return Err(refused());
    }
    let bytes = cleaned(media, bytes).map_err(|_| refused())?;
    let user = user(account).await?;
    let path = format!("{user}/avatar-{}.{}", sha256_hex(&bytes), media.extension());
    let address = backend.endpoint(&format!("storage/v1/object/avatars/{path}"));
    let response = signed(http, backend, account, user, |http| {
        http.post(address.clone())
            .header(CONTENT_TYPE, media.word())
            .header("x-upsert", "false")
            .body(bytes.clone())
    })
    .await?;
    let status = response.status();
    if !status.is_success() {
        let said = backend::read_bounded_bytes(response, 16 * 1024).await.unwrap_or_default();
        let said: Value = serde_json::from_slice(&said).unwrap_or_default();
        // Storage says 409 in the body of a 400.
        let there =
            status == StatusCode::CONFLICT || said["statusCode"].as_str() == Some("409") || said["error"].as_str() == Some("Duplicate");
        if !there {
            return Err(Failure::new("server", "Your picture wasn't changed. Try again in a moment."));
        }
    }
    set(
        http,
        backend,
        account,
        json!({ "action": "setAvatar", "source": "upload", "uploadPath": path }),
    )
    .await
}

async fn set(http: &reqwest::Client, backend: &Backend, account: &Account, body: Value) -> Result<Picture, Failure> {
    let answer = call_chat_from_rust(http, backend, account, body).await?;
    Ok(picture(backend, &answer["avatar"]).await)
}

/// The person's name and picture.
#[tauri::command]
pub(crate) async fn account_profile(state: State<'_, AppState>) -> Result<Profile, Failure> {
    let (backend, account) = state.account()?;
    read(&state.http, backend, account).await
}

/// Saves the name others see; an empty one clears it. Answers the name kept.
#[tauri::command]
pub(crate) async fn account_set_name(state: State<'_, AppState>, name: String) -> Result<Option<String>, Failure> {
    let (backend, account) = state.account()?;
    let user = user(account).await?;
    row(&state.http, backend, account, user, Some(name_from(&name))).await
}

/// Sets the picture. The body is the bytes the window drew; `x-vix-type` is `image/png` or `image/jpeg`.
#[tauri::command]
pub(crate) async fn account_set_picture(state: State<'_, AppState>, request: Request<'_>) -> Result<Picture, Failure> {
    let media = request
        .headers()
        .get("x-vix-type")
        .and_then(|value| value.to_str().ok())
        .and_then(MediaType::from_word);
    let (Some(media), InvokeBody::Raw(bytes)) = (media, request.body()) else {
        return Err(Failure::invalid("That isn't a picture."));
    };
    let (backend, account) = state.account()?;
    upload(&state.http, backend, account, media, bytes).await
}

/// Back to the person's initials.
#[tauri::command]
pub(crate) async fn account_clear_picture(state: State<'_, AppState>) -> Result<Picture, Failure> {
    let (backend, account) = state.account()?;
    set(
        &state.http,
        backend,
        account,
        json!({ "action": "setAvatar", "source": "initials" }),
    )
    .await
}

/// Sets a new password. Only Auth gets it.
#[tauri::command]
pub(crate) async fn account_set_password(state: State<'_, AppState>, password: String) -> Result<(), Failure> {
    state.account()?.1.change_password(&password).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{http_server, http_server_with, Reply};

    const USER: &str = "c0000000-0000-4000-8000-00000000000a";

    /// A picture both ends take: one white pixel.
    fn png() -> Vec<u8> {
        STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==")
            .unwrap()
    }

    async fn signed_in(url: &str) -> (reqwest::Client, Backend, Account) {
        let auth = http_server(vec![Reply::json(
            200,
            json!({ "access_token": "access", "refresh_token": "refresh", "expires_in": 3600, "user": { "id": USER, "email": "ada@example.test" } }),
        )])
        .await;
        let account = crate::auth::testing_account(&auth.url);
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        (
            reqwest::Client::new(),
            Backend::validated(url, "sb_publishable_test").unwrap(),
            account,
        )
    }

    #[test]
    fn a_name_is_one_trimmed_line_of_at_most_a_hundred_characters() {
        assert_eq!(name_from("  Ada\nLovelace "), Some("Ada Lovelace".into()));
        assert_eq!(name_from(" \t\n "), None);
        assert_eq!(name_from(&"é".repeat(140)).unwrap().chars().count(), 100);
    }

    #[test]
    fn only_githubs_picture_host_is_asked() {
        assert!(github_address("https://avatars.githubusercontent.com/ada?s=512").is_some());
        for other in [
            "http://avatars.githubusercontent.com/ada",
            "https://avatars.githubusercontent.com.evil.test/ada",
            "https://x@avatars.githubusercontent.com/ada",
            "https://avatars.githubusercontent.com:8443/ada",
            "file:///etc/passwd",
        ] {
            assert!(github_address(other).is_none(), "{other}");
        }
    }

    #[tokio::test]
    async fn a_name_is_saved_in_the_persons_own_row() {
        let server = http_server(vec![Reply::json(200, json!([{ "display_name": "Ada" }]))]).await;
        let (http, backend, account) = signed_in(&server.url).await;
        let me = user(&account).await.unwrap();
        assert_eq!(
            row(&http, &backend, &account, me, Some(name_from(" Ada ")))
                .await
                .unwrap()
                .as_deref(),
            Some("Ada")
        );
        let sent = &server.requests().await[0];
        assert_eq!(sent.method, "PATCH");
        assert_eq!(sent.path, format!("/rest/v1/profiles?id=eq.{USER}&select=display_name"));
        assert_eq!(sent.json(), json!({ "display_name": "Ada" }));
        assert_eq!(sent.header("authorization").as_deref(), Some("Bearer access"));
    }

    #[tokio::test]
    async fn a_name_that_changed_no_row_is_not_called_saved() {
        let server = http_server(vec![Reply::json(200, json!([]))]).await;
        let (http, backend, account) = signed_in(&server.url).await;
        let me = user(&account).await.unwrap();
        assert_eq!(row(&http, &backend, &account, me, Some(None)).await.unwrap_err().reason, "server");
    }

    #[tokio::test]
    async fn a_picture_goes_in_the_persons_own_folder_and_one_already_there_is_fine() {
        let server = http_server_with(|request| {
            if request.path.starts_with("/storage/") {
                Reply::json(400, json!({ "statusCode": "409", "error": "Duplicate" }))
            } else {
                Reply::json(
                    200,
                    json!({ "avatar": { "source": "upload", "uploadURL": "https://elsewhere.test/pixel.png?token=x" } }),
                )
            }
        })
        .await;
        let (http, backend, account) = signed_in(&server.url).await;
        let set = upload(&http, &backend, &account, MediaType::Png, &png()).await.unwrap();
        // An address outside the pictures' folder is never fetched.
        assert_eq!(
            set,
            Picture {
                source: "upload".into(),
                image: None
            }
        );
        let sent = server.requests().await;
        assert!(sent[0].path.starts_with(&format!("/storage/v1/object/avatars/{USER}/avatar-")) && sent[0].path.ends_with(".png"));
        assert_eq!(sent[0].header("x-upsert").as_deref(), Some("false"));
        let named = sent[1].json();
        assert_eq!(named["action"], "setAvatar");
        assert_eq!(
            format!("/storage/v1/object/avatars/{}", named["uploadPath"].as_str().unwrap()),
            sent[0].path
        );
        assert_eq!(sent.len(), 2);
    }

    #[tokio::test]
    async fn what_isnt_a_picture_never_leaves() {
        let server = http_server(vec![]).await;
        let (http, backend, account) = signed_in(&server.url).await;
        for bytes in [b"<svg onload=x>".to_vec(), vec![0; PICTURE_BYTES + 1]] {
            assert_eq!(
                upload(&http, &backend, &account, MediaType::Png, &bytes).await.unwrap_err().reason,
                "picture"
            );
        }
        assert!(server.requests().await.is_empty());
    }

    #[tokio::test]
    async fn the_name_shows_even_when_the_picture_cant_be_read() {
        let server = http_server_with(|request| {
            if request.path.starts_with("/rest/") {
                Reply::json(200, json!([{ "display_name": null }]))
            } else {
                Reply::json(500, json!({}))
            }
        })
        .await;
        let (http, backend, account) = signed_in(&server.url).await;
        let profile = read(&http, &backend, &account).await.unwrap();
        assert_eq!((profile.name, profile.picture.source.as_str()), (None, "initials"));
    }
}
