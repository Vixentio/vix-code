//! Claude Code through a gateway that speaks Anthropic's API (`claudeGatewaysV1`): OpenRouter, or a company's own. The
//! engine keeps the address and the gateway's names for the three models; the token is here.
//!
//! - The token lives in the platform's credential store, one item per sign-in, and nowhere else: `gateways.json` has the
//!   sign-ins' ids only.
//! - The webview sends it once and is never told it again: every answer is the engine's list, which says there is one.
//! - The engine keeps it in memory, so it is handed over after each of its starts (`hand_over`) and after each change. It
//!   gives it to Claude Code alone, once a run (`ClaudeCodeGateway.swift`).
//!
//! The rules for an address and a name are the engine's own, with the same examples (`ClaudeCodeGatewayTests.swift`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::failure::Failure;
use crate::features::{self, Feature};
use crate::personal_env::Secrets;
use crate::restore::write_atomically;
use crate::rpc::Connection;

const VERSION: u64 = 1;
const MAXIMUM: usize = 64;
const MAX_FILE: u64 = 64 * 1024;
/// The engine's own bounds (`GatewayToken`).
const TOKEN: std::ops::RangeInclusive<usize> = 8..=4_000;
const QUICK: Option<Duration> = Some(Duration::from_secs(30));
/// The one name each sign-in's item has in the credential store.
const ITEM: &str = "token";

/// What the person typed, without the token. An unknown field is refused, so nothing else is ever passed on.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Gateway {
    address: String,
    small: String,
    middle: String,
    large: String,
}

/// Lowercase scheme and host, and no slash at the end.
fn plain_address(typed: &str) -> String {
    let address = typed.trim().trim_end_matches('/');
    match split(address) {
        Some((scheme, authority, path)) => format!("{}://{}{path}", scheme.to_ascii_lowercase(), authority.to_ascii_lowercase()),
        None => address.to_owned(),
    }
}

fn split(address: &str) -> Option<(&str, &str, &str)> {
    let (scheme, rest) = address.split_once("://")?;
    let (authority, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    Some((scheme, authority, path))
}

fn is_label(label: &str) -> bool {
    (1..=63).contains(&label.len())
        && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !label.starts_with('-')
        && !label.ends_with('-')
}

/// A dotted name whose last part starts with a letter: never a number, a single word or a name of this network's.
fn is_host_name(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    host.len() <= 253
        && labels.len() >= 2
        && labels.iter().all(|label| is_label(label))
        && labels.last().is_some_and(|last| last.starts_with(|c: char| c.is_ascii_lowercase()))
        && !host.ends_with(".localhost")
        && !host.ends_with(".local")
}

fn address_problem(address: &str) -> Option<&'static str> {
    const WHOLE: &str = "Enter the gateway’s address, such as https://gateway.acme.com.";
    let Some((scheme, authority, path)) = split(address).filter(|_| address.len() <= 300) else {
        return Some(WHOLE);
    };
    if address.contains(['@', '?', '#']) {
        return Some("Enter only the address: no user name, password, ? or #.");
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    let local = host == "localhost" || host == "127.0.0.1";
    if !(scheme == "https" || (scheme == "http" && local)) {
        return Some("The address has to start with https://. Only localhost and 127.0.0.1 may use http://.");
    }
    let is_port = |port: &str| port.bytes().all(|b| b.is_ascii_digit()) && !port.starts_with('0') && port.parse::<u16>().is_ok();
    if port.is_some_and(|port| !is_port(port)) {
        return Some("The address’s port has to be a number up to 65535.");
    }
    if !local && !is_host_name(host) {
        return Some("Enter the gateway’s host name, such as gateway.acme.com, not a number or a device on your network.");
    }
    if path.ends_with("/v1") || path.ends_with("/v1/messages") {
        return Some("Leave out /v1: Claude Code adds it.");
    }
    let word = |part: &str| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'-'))
    };
    (!path.is_empty() && !path[1..].split('/').all(word)).then_some(WHOLE)
}

/// One word, never an option.
fn is_model(name: &str) -> bool {
    (1..=200).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '~' | '@'))
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"~@._:/[]+-".contains(&b))
}

impl Gateway {
    fn param(&self) -> Result<Value, Failure> {
        let address = plain_address(&self.address);
        if let Some(words) = address_problem(&address) {
            return Err(Failure::invalid(words));
        }
        let models = [&self.small, &self.middle, &self.large].map(|name| name.trim());
        if !models.iter().all(|name| is_model(name)) {
            return Err(Failure::invalid(
                "Enter the name the gateway uses for each of the three models, without spaces.",
            ));
        }
        let [small, middle, large] = models;
        Ok(json!({ "kind": "gateway", "address": address, "models": { "small": small, "middle": middle, "large": large } }))
    }
}

/// One word that can be a header's value. The refusal never repeats it.
fn checked_token(typed: &str) -> Result<String, Failure> {
    let token = typed.trim();
    if TOKEN.contains(&token.len()) && token.bytes().all(|b| b.is_ascii_graphic()) {
        return Ok(token.to_owned());
    }
    Err(Failure::invalid("Enter the token on one line, without spaces."))
}

fn storage() -> Failure {
    Failure::new("storage", "Vix Code couldn't save the sign-in.")
}

fn credential_store() -> Failure {
    Failure::new(
        "credentialStore",
        "This computer's credential store didn't take the change. Unlock it and try again.",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    version: u64,
    ids: Vec<Uuid>,
}

#[derive(Default)]
struct Held {
    ids: Vec<Uuid>,
    /// A newer app's file, or one that can't be read or moved: left exactly as it is.
    locked: bool,
}

fn read(file: &Path) -> Held {
    let locked = || Held {
        locked: true,
        ..Held::default()
    };
    let Ok(metadata) = std::fs::metadata(file) else {
        return Held::default();
    };
    if metadata.len() <= MAX_FILE {
        let Ok(data) = std::fs::read(file) else { return locked() };
        let value = serde_json::from_slice::<Value>(&data).unwrap_or(Value::Null);
        if value["version"].as_u64().is_some_and(|version| version > VERSION) {
            return locked();
        }
        if let Some(saved) = serde_json::from_value::<Saved>(value)
            .ok()
            .filter(|saved| saved.version == VERSION && saved.ids.len() <= MAXIMUM)
        {
            return Held {
                ids: saved.ids,
                ..Held::default()
            };
        }
    }
    match std::fs::rename(file, file.with_file_name(format!("gateways.damaged-{}.json", Uuid::new_v4()))) {
        Ok(()) => Held::default(),
        Err(_) => locked(),
    }
}

pub struct Gateways {
    file: PathBuf,
    secrets: Box<dyn Secrets>,
    /// Held through every change, so two of them can't interleave.
    held: Mutex<Held>,
}

impl Gateways {
    pub(crate) fn new(file: PathBuf, secrets: Box<dyn Secrets>) -> Arc<Self> {
        let held = Mutex::new(read(&file));
        Arc::new(Gateways { file, secrets, held })
    }

    fn commit(&self, held: &mut Held, ids: Vec<Uuid>) -> Result<(), Failure> {
        let saved = Saved { version: VERSION, ids };
        let data = serde_json::to_vec(&saved).map_err(|_| storage())?;
        write_atomically(&self.file, &data).map_err(|_| storage())?;
        held.ids = saved.ids;
        Ok(())
    }

    /// The id is listed before the token is kept, so the store never has one that nothing knows of.
    fn set(&self, id: Uuid, token: &str) -> Result<(), Failure> {
        let mut held = self.held.lock().unwrap();
        if held.locked {
            return Err(Failure::new(
                "gatewaysReadOnly",
                "This version of Vix Code can't read the list of your gateways, so it left them as they are. Update it to change them.",
            ));
        }
        if !held.ids.contains(&id) {
            let ids: Vec<Uuid> = held.ids.iter().copied().chain([id]).collect();
            if ids.len() > MAXIMUM {
                return Err(storage());
            }
            self.commit(&mut held, ids)?;
        }
        self.secrets.set(id, ITEM, token).map_err(|_| credential_store())
    }

    /// The token goes first: an id whose token can't be removed now stays listed and can be removed again.
    fn forget(&self, id: Uuid) -> Result<(), Failure> {
        let mut held = self.held.lock().unwrap();
        if held.locked || !held.ids.contains(&id) {
            return Ok(());
        }
        self.secrets.remove(id, ITEM).map_err(|_| credential_store())?;
        let ids = held.ids.iter().copied().filter(|each| *each != id).collect();
        self.commit(&mut held, ids)
    }

    /// `agents.gatewayToken`'s parameters; without a token when the store has none, or doesn't say.
    fn params(&self, id: Uuid) -> Value {
        let mut params = json!({ "id": id });
        if let Ok(Some(token)) = self.secrets.get(id, ITEM) {
            params["token"] = Value::String(token);
        }
        params
    }

    fn ids(&self) -> Vec<Uuid> {
        self.held.lock().unwrap().ids.clone()
    }
}

/// Runs `work` off the async threads: the credential store can wait on the person.
async fn blocking<T: Send + 'static>(store: &Arc<Gateways>, work: impl FnOnce(&Gateways) -> T + Send + 'static) -> Result<T, Failure> {
    let store = store.clone();
    tauri::async_runtime::spawn_blocking(move || work(&store))
        .await
        .map_err(|_| storage())
}

/// Every gateway's token, for an engine that just started, before any lane does. A credential store that waits on the
/// person holds the start up for five seconds at most and goes on in the background.
pub(crate) async fn hand_over(store: Arc<Gateways>, connection: Arc<Connection>) {
    let work = tauri::async_runtime::spawn(async move {
        for id in store.ids() {
            let Ok(params) = blocking(&store, move |store| store.params(id)).await else {
                return;
            };
            let _ = connection.request("agents.gatewayToken", params, QUICK).await;
        }
    });
    let _ = tokio::time::timeout(Duration::from_secs(5), work).await;
}

/// A sign-in is about to be removed: its token leaves the credential store first, or the sign-in stays.
pub(crate) async fn removed(store: &Arc<Gateways>, id: &str) -> Result<(), Failure> {
    match Uuid::parse_str(id) {
        Ok(id) => blocking(store, move |store| store.forget(id)).await?,
        Err(_) => Ok(()),
    }
}

fn available(features: &features::Features) -> Result<(), Failure> {
    features::refusal(Feature::ClaudeGateways, features.get(Feature::ClaudeGateways)).map_or(Ok(()), Err)
}

/// Adds a gateway sign-in with its token. Without the token kept there's no sign-in either. The token is never answered.
#[tauri::command]
pub async fn agents_add_gateway(
    state: State<'_, AppState>,
    store: State<'_, Arc<Gateways>>,
    name: String,
    gateway: Gateway,
    token: String,
) -> Result<Value, Failure> {
    let params = json!({ "agent": "claudeCode", "name": crate::agents::profile_name(&name)?, "provider": gateway.param()? });
    let token = checked_token(&token)?;
    let session = state.engine.session().await?;
    available(&session.features)?;
    let added = session.request("agents.addProfile", params, QUICK).await?;
    let id = added["profiles"]
        .as_array()
        .and_then(|profiles| profiles.last())
        .and_then(|profile| Uuid::parse_str(profile["id"].as_str()?).ok())
        .ok_or_else(storage)?;
    let kept = blocking(store.inner(), move |store| store.set(id, &token).map(|()| store.params(id)))
        .await
        .and_then(|kept| kept);
    let told = match kept {
        Ok(params) => session.request("agents.gatewayToken", params, QUICK).await,
        Err(failure) => Err(failure),
    };
    if told.is_err() {
        let _ = session
            .request("agents.removeProfile", json!({ "agent": "claudeCode", "id": id }), QUICK)
            .await;
        let _ = blocking(store.inner(), move |store| store.forget(id)).await;
    }
    told
}

/// Replaces a gateway sign-in's token. The token is never answered.
#[tauri::command]
pub async fn agents_gateway_token(
    state: State<'_, AppState>,
    store: State<'_, Arc<Gateways>>,
    id: Uuid,
    token: String,
) -> Result<Value, Failure> {
    let token = checked_token(&token)?;
    let session = state.engine.session().await?;
    available(&session.features)?;
    // The engine says whether there's such a sign-in before anything is kept.
    session
        .request("agents.gatewayToken", json!({ "id": id, "token": token }), QUICK)
        .await?;
    let kept = blocking(store.inner(), move |store| store.set(id, &token).map(|()| store.params(id)))
        .await
        .and_then(|kept| kept);
    // What the store has is what counts from now on, also when it refused.
    let params = match &kept {
        Ok(params) => params.clone(),
        Err(_) => blocking(store.inner(), move |store| store.params(id)).await?,
    };
    let told = session.request("agents.gatewayToken", params, QUICK).await;
    kept.and(told)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    const MARKER: &str = "MARKER-GW-7f3a91";

    fn gateway(address: &str) -> Gateway {
        Gateway {
            address: address.into(),
            small: "team/small".into(),
            middle: " team/middle ".into(),
            large: "team/large[1m]".into(),
        }
    }

    /// The same examples as `ClaudeCodeGatewayTests.swift`.
    #[test]
    #[rustfmt::skip]
    fn only_a_plain_address_passes() {
        for address in [
            "https://openrouter.ai/api", " https://openrouter.ai/api/ ", "HTTPS://Gateway.Acme.COM", "https://gateway.acme.com:8443/claude/v2", "https://xn--bcher-kva.example",
            "http://localhost:4000", "https://localhost", "http://127.0.0.1:4000/proxy", "https://127.0.0.1",
        ] {
            assert!(gateway(address).param().is_ok(), "{address}");
        }
        let long = format!("https://{}.com", "a".repeat(300));
        for address in [
            "", "openrouter.ai/api", "http://openrouter.ai/api", "ftp://openrouter.ai", "file:///etc/passwd", "https://", "https:///api",
            "https://user@gateway.acme.com", "https://user:pass@gateway.acme.com", "https://gateway.acme.com?key=1", "https://gateway.acme.com/#a", "https://gateway.acme.com\\@evil.com",
            "https://10.0.0.1", "https://192.168.1.10", "https://172.16.0.1", "https://169.254.169.254", "https://127.0.0.2", "https://127.1", "https://2130706433", "https://0x7f000001",
            "https://0177.0.0.1", "https://0.0.0.0", "https://8.8.8.8", "https://[::1]", "http://[::1]:4000", "https://[fe80::1]", "https://[::ffff:10.0.0.1]", "https://0x7f.0x0.0x0.0x1",
            "https://gateway", "https://gateway.local", "https://a.localhost", "https://localhost.", "https://gateway.acme.com.", "https://-a.com", "https://a..com", "https://bücher.example",
            "https://gateway.acme.com:0", "https://gateway.acme.com:65536", "https://gateway.acme.com:", "https://gateway.acme.com:80:80",
            "https://gateway.acme.com/a b", "https://gateway.acme.com//a", "https://gateway.acme.com/../a", "https://gateway.acme.com/a/./b", "https://gateway.acme.com/%2e%2e", "https://gateway.acme.com/a\nb",
            "https://openrouter.ai/api/v1", "https://openrouter.ai/api/v1/", "https://openrouter.ai/api/v1/messages", &long,
        ] {
            assert_eq!(gateway(address).param().unwrap_err().reason, "invalidInput", "{address}");
        }
        assert_eq!(
            gateway(" HTTPS://OpenRouter.ai/api/ ").param().unwrap(),
            json!({ "kind": "gateway", "address": "https://openrouter.ai/api", "models": { "small": "team/small", "middle": "team/middle", "large": "team/large[1m]" } })
        );
    }

    #[test]
    fn all_three_models_need_a_name() {
        let named = |name: &str| {
            let mut gateway = gateway("https://gateway.acme.com");
            gateway.small = name.into();
            gateway.param()
        };
        for name in [
            "a",
            "~anthropic/claude-haiku-latest",
            "claude-haiku-5-5@20261001",
            "us.anthropic.claude-haiku-5-5-v1:0",
            "team/small[1m]",
        ] {
            assert!(named(name).is_ok(), "{name}");
        }
        for name in ["", " ", "a b", "-x", "--model", "a\nb", "a;b", "$(x)", "a'b", &"a".repeat(201)] {
            assert_eq!(named(name).unwrap_err().reason, "invalidInput", "{name:?}");
        }
    }

    #[test]
    fn a_token_goes_only_where_its_field_is_and_a_refusal_never_repeats_it() {
        for extra in ["token", "secret", "key", "headers"] {
            let raw = json!({ "address": "https://gateway.acme.com", "small": "a", "middle": "b", "large": "c", extra: MARKER });
            assert!(serde_json::from_value::<Gateway>(raw).is_err(), "{extra}");
        }
        assert_eq!(checked_token(&format!(" {MARKER}\n")).unwrap(), MARKER);
        for bad in [
            "",
            "short",
            &format!("{MARKER} x"),
            &format!("{MARKER}\nx"),
            &format!("{MARKER}é"),
            &"a".repeat(4_001),
        ] {
            let refused = checked_token(bad).unwrap_err();
            assert!(!format!("{refused:?}").contains(MARKER));
        }
    }

    #[derive(Clone, Default)]
    struct Fake {
        values: Arc<Mutex<HashMap<(Uuid, String), String>>>,
        refuses: Arc<Mutex<bool>>,
    }
    impl Secrets for Fake {
        fn get(&self, id: Uuid, name: &str) -> Result<Option<String>, ()> {
            Ok(self.values.lock().unwrap().get(&(id, name.to_owned())).cloned())
        }
        fn set(&self, id: Uuid, name: &str, value: &str) -> Result<(), ()> {
            if *self.refuses.lock().unwrap() {
                return Err(());
            }
            self.values.lock().unwrap().insert((id, name.to_owned()), value.to_owned());
            Ok(())
        }
        fn remove(&self, id: Uuid, name: &str) -> Result<(), ()> {
            if *self.refuses.lock().unwrap() {
                return Err(());
            }
            self.values.lock().unwrap().remove(&(id, name.to_owned()));
            Ok(())
        }
    }

    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("vix-gateways-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Folder(path)
        }
        fn store(&self, secrets: &Fake) -> Arc<Gateways> {
            Gateways::new(self.0.join("gateways.json"), Box::new(secrets.clone()))
        }
        fn text(&self) -> String {
            std::fs::read_dir(&self.0)
                .unwrap()
                .map(|entry| String::from_utf8_lossy(&std::fs::read(entry.unwrap().path()).unwrap()).into_owned())
                .collect()
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_token_is_only_ever_in_the_credential_store_and_goes_with_its_sign_in() {
        let (folder, secrets, id) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        store.set(id, MARKER).unwrap();
        assert!(folder.text().contains(&id.to_string()) && !folder.text().contains(MARKER));
        // The next launch has it for the engine, from the credential store.
        let next = folder.store(&secrets);
        assert_eq!(next.ids(), [id]);
        assert_eq!(next.params(id), json!({ "id": id, "token": MARKER }));
        next.set(id, "another-token").unwrap();
        assert_eq!(next.ids(), [id]);
        assert_eq!(next.params(id)["token"], "another-token");
        next.forget(Uuid::new_v4()).unwrap();
        next.forget(id).unwrap();
        assert!(secrets.values.lock().unwrap().is_empty() && next.ids().is_empty());
        assert_eq!(next.params(id), json!({ "id": id }), "and the engine is told there's none");
        assert!(!folder.text().contains(&id.to_string()));
    }

    #[test]
    fn a_store_that_refuses_says_so_and_nothing_is_lost_track_of() {
        let (folder, secrets, id) = (Folder::new(), Fake::default(), Uuid::new_v4());
        let store = folder.store(&secrets);
        *secrets.refuses.lock().unwrap() = true;
        assert_eq!(store.set(id, MARKER).unwrap_err().reason, "credentialStore");
        *secrets.refuses.lock().unwrap() = false;
        store.set(id, MARKER).unwrap();
        *secrets.refuses.lock().unwrap() = true;
        assert_eq!(store.forget(id).unwrap_err().reason, "credentialStore");
        assert_eq!(folder.store(&secrets).ids(), [id], "it can be removed again");
    }

    #[test]
    fn a_newer_list_is_left_alone_and_a_damaged_one_set_aside() {
        let (folder, secrets) = (Folder::new(), Fake::default());
        let file = folder.0.join("gateways.json");
        std::fs::write(&file, r#"{"version":2,"ids":[],"more":1}"#).unwrap();
        let newer = folder.store(&secrets);
        assert_eq!(newer.set(Uuid::new_v4(), MARKER).unwrap_err().reason, "gatewaysReadOnly");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"version":2,"ids":[],"more":1}"#);
        std::fs::write(&file, "{").unwrap();
        folder.store(&secrets).set(Uuid::new_v4(), MARKER).unwrap();
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 2);
    }

    #[test]
    fn only_an_engine_that_says_it_takes_a_gateway() {
        let new = features::Features::from_hello(&json!({ "capabilities": ["claudeProvidersV1", "claudeGatewaysV1"] }), false);
        let old = features::Features::from_hello(&json!({ "capabilities": ["claudeProvidersV1"] }), false);
        assert!(available(&new).is_ok());
        assert_eq!(available(&old).unwrap_err().reason, "protocolMismatch");
    }
}
