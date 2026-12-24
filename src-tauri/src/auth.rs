//! The account: email and password over Supabase Auth's REST API with the publishable key only, as the bridge and the
//! Windows app do (`windows/Sources/VixentioWindowsCore/AuthClient.swift` in the app repository), and Google through
//! the system browser with PKCE (`google.rs`), whose code is exchanged here. Email codes come with M1: they need a
//! sign-in email template on the server.
//!
//! A new account is made here too, as the website makes one (`supabase.auth.signUp`): `POST /signup` with the email,
//! the password and the website's confirmation page as `redirect_to`. It's the same Auth and the same users, so a
//! Vixentio account is a Vix Code account and the other way round. The password goes only to Auth; with
//! confirmations on, Auth answers no session and the webview only learns to say "check your email".
//!
//! - The refresh token, the user id and the email live only in the platform's credential store (the Keychain on
//!   macOS, Credential Manager on Windows, Secret Service on Linux). The access token stays in memory and never
//!   reaches the webview.
//! - One refresh at a time (a refresh token spent twice ends the session), two minutes before the access token ends;
//!   the rotated token is saved at once.
//! - Offline, the person stays signed in. Only an answer that the session ended signs out and clears the store.
//! - Answers map to fixed words; the server's text is never shown or logged, and nothing logs a token or an email.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

use tokio::sync::Mutex;

use crate::config::{Backend, Environment};
use crate::failure::Failure;

/// What the credential store keeps.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredSession {
    pub refresh_token: String,
    pub user_id: String,
    pub email: Option<String>,
}

impl std::fmt::Debug for StoredSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "StoredSession(user: {})", self.user_id)
    }
}

pub trait Vault: Send + Sync {
    fn load(&self) -> Result<Option<StoredSession>, AuthError>;
    fn save(&self, session: &StoredSession) -> Result<(), AuthError>;
    fn clear(&self) -> Result<(), AuthError>;
}

/// The platform's credential store, one item per backend environment.
pub struct KeychainVault {
    service: String,
}

impl KeychainVault {
    pub fn new(environment: Environment) -> Self {
        KeychainVault {
            service: format!("ai.vixentio.code.{}", environment.word()),
        }
    }

    fn entry(&self) -> Result<keyring::Entry, AuthError> {
        keyring::Entry::new(&self.service, "session").map_err(|_| AuthError::Storage)
    }
}

impl Vault for KeychainVault {
    fn load(&self) -> Result<Option<StoredSession>, AuthError> {
        match self.entry()?.get_password() {
            Ok(text) => Ok(serde_json::from_str(&text).ok()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AuthError::Storage),
        }
    }

    fn save(&self, session: &StoredSession) -> Result<(), AuthError> {
        let text = serde_json::to_string(session).map_err(|_| AuthError::Storage)?;
        self.entry()?.set_password(&text).map_err(|_| AuthError::Storage)
    }

    fn clear(&self) -> Result<(), AuthError> {
        match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(AuthError::Storage),
        }
    }
}

/// Where this build keeps its session. A release build has one answer: the platform's credential store.
///
/// A debug build pointed at a stack on this computer may keep it in a file instead, named by
/// `VIXCODE_DEBUG_SESSION_FILE`. macOS ties a Keychain item to the binary that saved it, and every debug rebuild is a
/// new binary, so each one stops at a prompt; a throwaway account of a local test stack doesn't need that.
pub fn vault_for(environment: Environment) -> Box<dyn Vault> {
    #[cfg(debug_assertions)]
    if let Some(vault) = FileVault::for_debug(environment, std::env::var_os("VIXCODE_DEBUG_SESSION_FILE")) {
        return Box::new(vault);
    }
    Box::new(KeychainVault::new(environment))
}

/// Debug builds only (it isn't compiled into a release): a local test stack's session in a file only its owner reads.
#[cfg(debug_assertions)]
pub struct FileVault(std::path::PathBuf);

#[cfg(debug_assertions)]
impl FileVault {
    /// Only for a stack on this computer, and only at an absolute path somebody named.
    fn for_debug(environment: Environment, path: Option<std::ffi::OsString>) -> Option<Self> {
        let path = std::path::PathBuf::from(path?);
        (environment == Environment::Development && path.is_absolute()).then_some(FileVault(path))
    }
}

#[cfg(debug_assertions)]
impl Vault for FileVault {
    fn load(&self) -> Result<Option<StoredSession>, AuthError> {
        match std::fs::read_to_string(&self.0) {
            Ok(text) => Ok(serde_json::from_str(&text).ok()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(AuthError::Storage),
        }
    }

    fn save(&self, session: &StoredSession) -> Result<(), AuthError> {
        use std::io::Write;
        let text = serde_json::to_string(session).map_err(|_| AuthError::Storage)?;
        let _ = std::fs::remove_file(&self.0);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&self.0).map_err(|_| AuthError::Storage)?;
        file.write_all(text.as_bytes()).map_err(|_| AuthError::Storage)
    }

    fn clear(&self) -> Result<(), AuthError> {
        match std::fs::remove_file(&self.0) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(AuthError::Storage),
        }
    }
}

/// A vault in memory, for tests.
#[derive(Default)]
pub struct MemoryVault(std::sync::Mutex<Option<StoredSession>>);

impl Vault for MemoryVault {
    fn load(&self) -> Result<Option<StoredSession>, AuthError> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, session: &StoredSession) -> Result<(), AuthError> {
        *self.0.lock().unwrap() = Some(session.clone());
        Ok(())
    }
    fn clear(&self) -> Result<(), AuthError> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthError {
    InvalidCredentials,
    EmailNotConfirmed,
    RateLimited,
    Offline,
    SessionEnded,
    SignedOut,
    Server,
    Storage,
    /// Auth refused a Google sign-in code: not this flow's, spent or expired.
    CodeRefused,
    /// Making an account: the email isn't one Auth takes.
    InvalidEmail,
    /// Making an account: shorter than Auth's minimum (checked here first, as the website does).
    PasswordTooShort,
    /// Making an account: longer than Auth reads (bcrypt's 72 bytes).
    PasswordTooLong,
    /// Making an account: Auth found the password too weak for another reason (a leaked-password check).
    WeakPassword,
    /// Making an account: Auth says the email has one already. Auth says so only when it confirms addresses without
    /// an email; with confirmations on it answers as for a new address, so nothing is revealed (the website shows the
    /// same sentence for the same answer).
    AccountExists,
    /// A new password that is the one in use.
    SamePassword,
    /// Auth wants a recent sign-in before it changes the password.
    SignInAgain,
    /// Making an account: Auth has sign-ups off.
    SignUpClosed,
    /// Making an account: Auth sent this address (or this server) too many emails.
    EmailRateLimited,
}

impl AuthError {
    pub fn failure(self) -> Failure {
        let (reason, message) = match self {
            AuthError::InvalidCredentials => ("invalidCredentials", "That email and password don't match an account."),
            AuthError::EmailNotConfirmed => ("emailNotConfirmed", "Confirm your email address first, then sign in."),
            AuthError::RateLimited => ("rateLimited", "Too many tries. Wait a minute, then try again."),
            AuthError::Offline => ("offline", "Vix Code can't reach Vixentio. Check the connection and try again."),
            AuthError::SessionEnded => ("sessionEnded", "You were signed out. Sign in again."),
            AuthError::SignedOut => ("signedOut", "Sign in to Vixentio first."),
            AuthError::Server => ("server", "Vixentio couldn't do that right now. Try again in a moment."),
            AuthError::Storage => ("storage", "Vix Code couldn't use this computer's credential store."),
            AuthError::CodeRefused => ("googleFailed", "Signing in with Google didn't finish. Try again."),
            AuthError::InvalidEmail => ("invalidEmail", "Enter a valid email address."),
            AuthError::PasswordTooShort => ("passwordTooShort", "Use at least 8 characters."),
            AuthError::PasswordTooLong => ("passwordTooLong", "That password is too long."),
            AuthError::WeakPassword => ("weakPassword", "Choose a stronger password."),
            AuthError::AccountExists => ("accountExists", "There's already an account with this email. Sign in instead."),
            AuthError::SamePassword => ("samePassword", "Choose a password different from the one you use now."),
            AuthError::SignInAgain => ("signInAgain", "Sign out and in again, then change your password."),
            AuthError::SignUpClosed => ("signUpClosed", "New accounts can't be made right now."),
            AuthError::EmailRateLimited => ("emailRateLimited", "Too many emails. Wait a few minutes, then try again."),
        };
        Failure::new(reason, message)
    }
}

impl From<AuthError> for Failure {
    fn from(error: AuthError) -> Self {
        error.failure()
    }
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    user: UserAnswer,
}

#[derive(Deserialize)]
struct UserAnswer {
    id: String,
    email: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Call {
    Password,
    Refresh,
    Pkce,
    SignUp,
    NewPassword,
}

/// The error word in a Supabase Auth answer (`error_code` today, `error` in older answers).
fn classify(call: Call, status: StatusCode, body: &Value) -> AuthError {
    let code = body
        .get("error_code")
        .or_else(|| body.get("error"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if code == "over_email_send_rate_limit" {
        return AuthError::EmailRateLimited;
    }
    if status == StatusCode::TOO_MANY_REQUESTS || code.starts_with("over_") {
        return AuthError::RateLimited;
    }
    if status.is_server_error() {
        return AuthError::Server;
    }
    match call {
        Call::Refresh => AuthError::SessionEnded,
        Call::Pkce => AuthError::CodeRefused,
        Call::Password if code == "email_not_confirmed" => AuthError::EmailNotConfirmed,
        Call::Password => AuthError::InvalidCredentials,
        Call::NewPassword => match code {
            "same_password" => AuthError::SamePassword,
            "weak_password" => AuthError::WeakPassword,
            "reauthentication_needed" | "reauthentication_not_valid" => AuthError::SignInAgain,
            _ if status == StatusCode::UNAUTHORIZED => AuthError::SessionEnded,
            _ => AuthError::Server,
        },
        Call::SignUp => match code {
            "weak_password" => AuthError::WeakPassword,
            "user_already_exists" | "email_exists" => AuthError::AccountExists,
            "email_address_invalid" | "validation_failed" => AuthError::InvalidEmail,
            "signup_disabled" | "email_provider_disabled" => AuthError::SignUpClosed,
            _ => AuthError::Server,
        },
    }
}

/// Where the confirmation email sends the browser once the address is confirmed: the web app's own page, the one
/// the website's sign-up names (`emailRedirectTo`). Auth's email goes through `https://vixentio.ai/auth/confirm`,
/// which hands the token on to this page; the hosted Auth already lists it among its redirect addresses.
pub const CONFIRM_PAGE: &str = "https://vixentio.ai/app/auth/confirm";

/// Auth's `minimum_password_length` (the app repository's `supabase/config.toml`), which the website asks for too.
pub const MIN_PASSWORD_CHARS: usize = 8;

/// bcrypt reads 72 bytes, and Auth refuses a longer password.
pub const MAX_PASSWORD_BYTES: usize = 72;

/// A new password as Auth will take it, checked before anything leaves the computer.
pub fn check_new_password(password: &str) -> Result<(), AuthError> {
    if password.chars().count() < MIN_PASSWORD_CHARS {
        Err(AuthError::PasswordTooShort)
    } else if password.len() > MAX_PASSWORD_BYTES {
        Err(AuthError::PasswordTooLong)
    } else {
        Ok(())
    }
}

pub struct AuthClient {
    http: reqwest::Client,
    backend: Backend,
}

impl AuthClient {
    pub fn new(http: reqwest::Client, backend: Backend) -> Self {
        AuthClient { http, backend }
    }

    async fn post(&self, call: Call, path: &str, body: Value, bearer: Option<&str>) -> Result<Value, AuthError> {
        self.send(call, Method::POST, path, body, bearer).await
    }

    async fn send(&self, call: Call, method: Method, path: &str, body: Value, bearer: Option<&str>) -> Result<Value, AuthError> {
        let mut request = self
            .http
            .request(method, self.backend.endpoint(path))
            .header("apikey", &self.backend.publishable_key)
            .timeout(Duration::from_secs(20))
            .json(&body);
        if let Some(token) = bearer {
            request = request.bearer_auth(token);
        }
        let response = request.send().await.map_err(|_| AuthError::Offline)?;
        let status = response.status();
        let answer: Value = response.json().await.unwrap_or(Value::Null);
        if status.is_success() {
            Ok(answer)
        } else {
            Err(classify(call, status, &answer))
        }
    }

    async fn tokens(&self, call: Call, path: &str, body: Value) -> Result<TokenAnswer, AuthError> {
        let answer = self.post(call, path, body, None).await?;
        serde_json::from_value(answer).map_err(|_| AuthError::Server)
    }

    async fn password(&self, email: &str, password: &str) -> Result<TokenAnswer, AuthError> {
        self.tokens(
            Call::Password,
            "auth/v1/token?grant_type=password",
            json!({ "email": email, "password": password }),
        )
        .await
    }

    async fn refresh(&self, refresh_token: &str) -> Result<TokenAnswer, AuthError> {
        self.tokens(
            Call::Refresh,
            "auth/v1/token?grant_type=refresh_token",
            json!({ "refresh_token": refresh_token }),
        )
        .await
    }

    /// Exchanges a Google sign-in's code with the verifier only this flow holds (`grant_type=pkce`, GoTrue's
    /// `PKCEGrantParams`).
    async fn pkce(&self, code: &str, verifier: &str) -> Result<TokenAnswer, AuthError> {
        self.tokens(
            Call::Pkce,
            "auth/v1/token?grant_type=pkce",
            json!({ "auth_code": code, "code_verifier": verifier }),
        )
        .await
    }

    /// Makes an account (`POST /signup`, as supabase-js's `signUp` sends it: `redirect_to` in the query). With
    /// confirmations on, Auth answers the user and no session (`None`); with them off, a session.
    async fn sign_up(&self, email: &str, password: &str) -> Result<Option<TokenAnswer>, AuthError> {
        let redirect: String = url::form_urlencoded::byte_serialize(CONFIRM_PAGE.as_bytes()).collect();
        let answer = self
            .post(
                Call::SignUp,
                &format!("auth/v1/signup?redirect_to={redirect}"),
                json!({ "email": email, "password": password }),
                None,
            )
            .await?;
        if !answer.is_object() {
            return Err(AuthError::Server);
        }
        if answer.get("access_token").is_some() {
            serde_json::from_value(answer).map(Some).map_err(|_| AuthError::Server)
        } else {
            Ok(None)
        }
    }

    /// Whether Auth has Google on (`GET /settings`, public: `external.google`).
    async fn google_enabled(&self) -> Result<bool, AuthError> {
        let response = self
            .http
            .get(self.backend.endpoint("auth/v1/settings"))
            .header("apikey", &self.backend.publishable_key)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|_| AuthError::Offline)?;
        if !response.status().is_success() {
            return Err(AuthError::Server);
        }
        let answer: Value = response.json().await.map_err(|_| AuthError::Server)?;
        Ok(answer["external"]["google"].as_bool() == Some(true))
    }

    async fn sign_out(&self, access_token: &str) {
        let _ = self
            .post(Call::Refresh, "auth/v1/logout?scope=local", json!({}), Some(access_token))
            .await;
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub signed_in: bool,
    pub user_id: Option<String>,
    pub email: Option<String>,
}

#[derive(Default)]
struct State {
    stored: Option<StoredSession>,
    /// The access token and when it ends (seconds since 1970).
    access: Option<(String, u64)>,
}

/// A session Auth answered for a Google code, not yet adopted: it's adopted only through `change_account`, after
/// hosting and presence for the current account stopped.
pub struct PendingSession(TokenAnswer);

impl std::fmt::Debug for PendingSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PendingSession")
    }
}

/// What making an account came to: an email to confirm, or (Auth confirming without one) a session to adopt.
#[derive(Debug)]
pub enum SignUp {
    ConfirmEmail,
    Session(PendingSession),
}

/// What the webview hears after Create account. Never the email, the password or a token: the email to check is
/// the one the webview already holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum AccountCreated {
    ConfirmEmail,
    SignedIn { account: AccountSummary },
}

pub struct Account {
    client: AuthClient,
    vault: Arc<dyn Vault>,
    state: Mutex<State>,
    /// Set once the stored session has been read (`restore`); every reader of the session waits for it.
    restored: tokio::sync::OnceCell<()>,
    /// Whether Auth has Google on, once it answered (a failure isn't kept, so a later ask tries again).
    google: tokio::sync::OnceCell<bool>,
    /// A rejected refresh can end a session outside the sign-out command.
    pub(crate) session_ended: tokio::sync::Notify,
}

/// Refresh this long before the access token ends.
const REFRESH_MARGIN: u64 = 120;

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn valid_email(email: &str) -> bool {
    let email = email.trim();
    (3..=254).contains(&email.len())
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split('@').count() == 2
        && email.split('@').all(|part| !part.is_empty())
}

impl Account {
    pub fn new(client: AuthClient, vault: Box<dyn Vault>) -> Self {
        Account {
            client,
            vault: Arc::from(vault),
            state: Mutex::new(State::default()),
            restored: tokio::sync::OnceCell::new(),
            google: tokio::sync::OnceCell::new(),
            session_ended: Default::default(),
        }
    }

    /// Reads the stored session, once. The credential store can wait on the person (macOS asks before a new build
    /// reads an item an earlier build saved), so the read runs on a blocking thread and never on the caller's: at
    /// launch the window draws first and everything that needs the session waits here. The access token comes with
    /// the first call that needs it.
    pub async fn restore(&self) {
        self.restored
            .get_or_init(|| async {
                let vault = self.vault.clone();
                let stored = tokio::task::spawn_blocking(move || vault.load().ok().flatten())
                    .await
                    .ok()
                    .flatten();
                self.state.lock().await.stored = stored;
            })
            .await;
    }

    /// The account's state, after the stored session has been read.
    async fn state(&self) -> tokio::sync::MutexGuard<'_, State> {
        self.restore().await;
        self.state.lock().await
    }

    pub async fn summary(&self) -> AccountSummary {
        let state = self.state().await;
        AccountSummary {
            signed_in: state.stored.is_some(),
            user_id: state.stored.as_ref().map(|s| s.user_id.clone()),
            email: state.stored.as_ref().and_then(|s| s.email.clone()),
        }
    }

    pub async fn sign_in_with_password(&self, email: &str, password: &str) -> Result<AccountSummary, Failure> {
        if !valid_email(email) || password.is_empty() || password.len() > 1024 {
            return Err(AuthError::InvalidCredentials.failure());
        }
        let answer = self.client.password(email.trim(), password).await?;
        self.adopt(answer).await
    }

    /// Makes an account with Auth. Nothing changes here: a session Auth answers is adopted only through
    /// `adopt_pending`, after hosting and presence for the current account stopped (`commands::create_account`).
    pub async fn create_account(&self, email: &str, password: &str) -> Result<SignUp, Failure> {
        let email = email.trim();
        if !valid_email(email) {
            return Err(AuthError::InvalidEmail.failure());
        }
        check_new_password(password)?;
        Ok(match self.client.sign_up(email, password).await? {
            Some(answer) => SignUp::Session(PendingSession(answer)),
            None => SignUp::ConfirmEmail,
        })
    }

    /// Whether to offer Google: Auth's own answer, kept for the app session; `false` on any failure.
    pub async fn google_enabled(&self) -> bool {
        if !crate::config::google_sign_in_offered() {
            return false;
        }
        self.google
            .get_or_try_init(|| self.client.google_enabled())
            .await
            .copied()
            .unwrap_or(false)
    }

    /// Exchanges a Google code with this flow's verifier. Nothing changes here until `adopt_pending`.
    pub async fn exchange_google_code(&self, code: &str, verifier: &str) -> Result<PendingSession, AuthError> {
        self.client.pkce(code, verifier).await.map(PendingSession)
    }

    pub async fn adopt_pending(&self, session: PendingSession) -> Result<AccountSummary, Failure> {
        self.adopt(session.0).await
    }

    async fn adopt(&self, answer: TokenAnswer) -> Result<AccountSummary, Failure> {
        let mut state = self.state().await;
        Self::store(&mut state, self.vault.as_ref(), answer)?;
        Ok(AccountSummary {
            signed_in: true,
            user_id: state.stored.as_ref().map(|s| s.user_id.clone()),
            email: state.stored.as_ref().and_then(|s| s.email.clone()),
        })
    }

    /// Saves the (rotated) refresh token first: a token that wasn't saved can't be used again after a restart.
    fn store(state: &mut State, vault: &dyn Vault, answer: TokenAnswer) -> Result<(), AuthError> {
        let stored = StoredSession {
            refresh_token: answer.refresh_token,
            user_id: answer.user.id,
            email: answer.user.email,
        };
        vault.save(&stored)?;
        state.stored = Some(stored);
        state.access = Some((answer.access_token, now() + answer.expires_in));
        Ok(())
    }

    /// A current access token, refreshed when it ends within two minutes. Callers wait for one refresh at a time.
    pub async fn access_token(&self) -> Result<String, Failure> {
        self.access_token_for(None).await
    }

    /// A queued team report belongs to the person who started it. Check while holding the same lock
    /// that supplies the bearer so a sign-out and a new account can't race the check, even on refresh.
    pub(crate) async fn access_token_for(&self, user: Option<uuid::Uuid>) -> Result<String, Failure> {
        let mut state = self.state().await;
        let matches = |id: &str| user.is_none_or(|expected| id.parse().ok() == Some(expected));
        if state.stored.as_ref().is_some_and(|session| !matches(&session.user_id)) {
            return Err(AuthError::SignedOut.failure());
        }
        if let Some((token, ends)) = &state.access {
            if *ends > now() + REFRESH_MARGIN {
                return Ok(token.clone());
            }
        }
        let Some(stored) = state.stored.clone() else {
            return Err(AuthError::SignedOut.failure());
        };
        match self.client.refresh(&stored.refresh_token).await {
            Ok(answer) => {
                let same_user = matches(&answer.user.id);
                Self::store(&mut state, self.vault.as_ref(), answer)?;
                if !same_user {
                    return Err(AuthError::SignedOut.failure());
                }
                Ok(state.access.as_ref().map(|(token, _)| token.clone()).unwrap_or_default())
            }
            Err(AuthError::SessionEnded) => {
                let _ = self.vault.clear();
                *state = State::default();
                self.session_ended.notify_one();
                Err(AuthError::SessionEnded.failure())
            }
            Err(error) => Err(error.failure()),
        }
    }

    /// Forgets the cached access token whatever it is. Tests only: callers use `forget_access_token_if`, so a
    /// refusal of an old token never throws away a fresh one.
    #[cfg(test)]
    pub(crate) async fn forget_access_token(&self) {
        self.state().await.access = None;
    }

    /// Forgets the cached access token only if it is still `rejected`, so concurrent 401s refresh once.
    pub async fn forget_access_token_if(&self, rejected: &str) {
        let mut state = self.state().await;
        if state.access.as_ref().is_some_and(|(current, _)| current == rejected) {
            state.access = None;
        }
    }

    /// Sets a new password with Auth (`PUT /user`). Nothing of it stays here. This session goes on; Auth ends the
    /// person's others.
    pub async fn change_password(&self, password: &str) -> Result<(), Failure> {
        check_new_password(password)?;
        let mut retried = false;
        loop {
            let token = self.access_token().await?;
            let body = json!({ "password": password });
            match self
                .client
                .send(Call::NewPassword, Method::PUT, "auth/v1/user", body, Some(&token))
                .await
            {
                Ok(_) => return Ok(()),
                Err(AuthError::SessionEnded) if !retried => {
                    retried = true;
                    self.forget_access_token_if(&token).await;
                }
                Err(error) => return Err(error.failure()),
            }
        }
    }

    /// Ends the session on the server, then here. With no current access token (after a restart, before any call)
    /// one refresh gets one, so the server-side session never outlives the sign-out. Offline, it's still forgotten
    /// here.
    pub async fn sign_out(&self) {
        let mut state = self.state().await;
        let current = state.access.clone().filter(|(_, ends)| *ends > now()).map(|(token, _)| token);
        let token = match (current, state.stored.clone()) {
            (Some(token), _) => Some(token),
            (None, Some(stored)) => self
                .client
                .refresh(&stored.refresh_token)
                .await
                .ok()
                .map(|answer| answer.access_token),
            (None, None) => None,
        };
        if let Some(token) = token {
            self.client.sign_out(&token).await;
        }
        let _ = self.vault.clear();
        *state = State::default();
    }
}

/// A signed-out account whose session stays in memory, for other modules' tests.
#[cfg(test)]
pub(crate) fn testing_account(url: &str) -> Account {
    let backend = Backend::validated(url, "sb_publishable_test").unwrap();
    Account::new(AuthClient::new(reqwest::Client::new(), backend), Box::new(MemoryVault::default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{http_server, Reply};

    fn session(token: &str) -> Value {
        json!({ "access_token": format!("access-{token}"), "refresh_token": format!("refresh-{token}"), "expires_in": 3600,
                "user": { "id": "user-1", "email": "ada@example.test" } })
    }

    fn make_account(url: &str) -> (Account, std::sync::Arc<MemoryVault>) {
        let vault = std::sync::Arc::new(MemoryVault::default());
        struct Shared(std::sync::Arc<MemoryVault>);
        impl Vault for Shared {
            fn load(&self) -> Result<Option<StoredSession>, AuthError> {
                self.0.load()
            }
            fn save(&self, s: &StoredSession) -> Result<(), AuthError> {
                self.0.save(s)
            }
            fn clear(&self) -> Result<(), AuthError> {
                self.0.clear()
            }
        }
        let backend = Backend::validated(url, "sb_publishable_test").unwrap();
        (
            Account::new(AuthClient::new(reqwest::Client::new(), backend), Box::new(Shared(vault.clone()))),
            vault,
        )
    }

    #[cfg(debug_assertions)]
    #[test]
    fn a_debug_session_file_is_only_for_a_local_stack_and_only_its_owner_reads_it() {
        let folder = std::env::temp_dir().join(format!("vix-session-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("session.json");
        assert!(FileVault::for_debug(Environment::Production, Some(path.clone().into())).is_none());
        assert!(FileVault::for_debug(Environment::Development, Some("session.json".into())).is_none());
        assert!(FileVault::for_debug(Environment::Development, None).is_none());
        let vault = FileVault::for_debug(Environment::Development, Some(path.clone().into())).unwrap();
        assert_eq!(vault.load(), Ok(None));
        let session = StoredSession {
            user_id: "u1".into(),
            email: None,
            refresh_token: "r1".into(),
        };
        vault.save(&session).unwrap();
        vault.save(&session).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(vault.load().unwrap().map(|s| s.user_id), Some("u1".to_string()));
        vault.clear().unwrap();
        vault.clear().unwrap();
        assert_eq!(vault.load(), Ok(None));
        let _ = std::fs::remove_dir_all(&folder);
    }

    /// A vault that answers only when told to, as the Keychain does while macOS asks the person.
    struct Waiting(std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>);

    impl Vault for Waiting {
        fn load(&self) -> Result<Option<StoredSession>, AuthError> {
            if let Some(release) = self.0.lock().unwrap().take() {
                let _ = release.recv();
            }
            Ok(Some(StoredSession {
                user_id: "u1".into(),
                email: Some("ada@example.test".into()),
                refresh_token: "r1".into(),
            }))
        }
        fn save(&self, _: &StoredSession) -> Result<(), AuthError> {
            Ok(())
        }
        fn clear(&self) -> Result<(), AuthError> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_credential_store_that_waits_on_the_person_never_holds_the_callers_thread() {
        let (release, waiting) = std::sync::mpsc::channel();
        let backend = Backend::validated("http://127.0.0.1:9", "sb_publishable_test").unwrap();
        let account = Arc::new(Account::new(
            AuthClient::new(reqwest::Client::new(), backend),
            Box::new(Waiting(std::sync::Mutex::new(Some(waiting)))),
        ));
        // The launch asks for the session and for the account's summary; neither can answer yet.
        let restoring = tokio::spawn({
            let account = account.clone();
            async move { account.restore().await }
        });
        let asking = tokio::spawn({
            let account = account.clone();
            async move { account.summary().await }
        });
        // This test runs on one thread: other work still gets its turn while the store waits.
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(!restoring.is_finished() && !asking.is_finished());
        release.send(()).unwrap();
        restoring.await.unwrap();
        let summary = asking.await.unwrap();
        assert!(summary.signed_in);
        assert_eq!(summary.user_id.as_deref(), Some("u1"));
        // Read once: a second ask doesn't go back to the store.
        assert!(account.summary().await.signed_in);
    }

    #[tokio::test]
    async fn a_new_password_goes_to_auth_with_the_persons_token_and_refusals_say_why() {
        let server = http_server(vec![
            Reply::json(200, session("one")),
            Reply::json(200, json!({ "id": "user-1" })),
            Reply::json(422, json!({ "error_code": "same_password" })),
        ])
        .await;
        let (account, _) = make_account(&server.url);
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        assert_eq!(account.change_password("short").await.unwrap_err().reason, "passwordTooShort");
        account.change_password("a new long one").await.unwrap();
        assert_eq!(account.change_password("a new long one").await.unwrap_err().reason, "samePassword");
        let sent = server.requests().await;
        assert_eq!(sent.len(), 3);
        assert_eq!((sent[1].method.as_str(), sent[1].path.as_str()), ("PUT", "/auth/v1/user"));
        assert_eq!(sent[1].header("authorization").as_deref(), Some("Bearer access-one"));
        assert_eq!(sent[1].json(), json!({ "password": "a new long one" }));
    }

    #[tokio::test]
    async fn a_password_signs_in_and_only_the_refresh_token_is_stored() {
        let server = http_server(vec![Reply::json(200, session("one"))]).await;
        let (account, vault) = make_account(&server.url);
        let summary = account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        assert!(summary.signed_in);
        assert_eq!(summary.email.as_deref(), Some("ada@example.test"));
        assert_eq!(vault.load().unwrap().unwrap().refresh_token, "refresh-one");
        assert_eq!(account.access_token().await.unwrap(), "access-one");
        let request = &server.requests().await[0];
        assert_eq!(request.path, "/auth/v1/token?grant_type=password");
        assert_eq!(request.header("apikey").as_deref(), Some("sb_publishable_test"));
        assert!(request.header("authorization").is_none());
        assert_eq!(request.json()["email"], "ada@example.test");
    }

    #[tokio::test]
    async fn refusals_map_to_fixed_words_and_store_nothing() {
        let server = http_server(vec![
            Reply::json(
                400,
                json!({ "error_code": "invalid_credentials", "msg": "Invalid login credentials" }),
            ),
            Reply::json(400, json!({ "error_code": "email_not_confirmed" })),
            Reply::json(429, json!({ "error_code": "over_request_rate_limit" })),
            Reply::json(500, json!({})),
        ])
        .await;
        let (account, vault) = make_account(&server.url);
        for expected in ["invalidCredentials", "emailNotConfirmed", "rateLimited", "server"] {
            assert_eq!(
                account.sign_in_with_password("ada@example.test", "wrong").await.unwrap_err().reason,
                expected
            );
        }
        assert!(vault.load().unwrap().is_none());
        // A malformed email or an empty password never leaves the computer.
        assert_eq!(
            account.sign_in_with_password("not an email", "x").await.unwrap_err().reason,
            "invalidCredentials"
        );
        assert_eq!(
            account.sign_in_with_password("ada@example.test", "").await.unwrap_err().reason,
            "invalidCredentials"
        );
        assert_eq!(server.requests().await.len(), 4);
    }

    #[tokio::test]
    async fn an_ending_token_is_refreshed_once_for_many_callers_and_the_rotation_is_saved() {
        let mut short = session("one");
        short["expires_in"] = json!(30);
        let server = http_server(vec![Reply::json(200, short), Reply::json(200, session("two"))]).await;
        let (account, vault) = make_account(&server.url);
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        let account = std::sync::Arc::new(account);
        let calls: Vec<_> = (0..8)
            .map(|_| {
                let a = account.clone();
                tokio::spawn(async move { a.access_token().await })
            })
            .collect();
        for call in calls {
            assert_eq!(call.await.unwrap().unwrap(), "access-two");
        }
        assert_eq!(vault.load().unwrap().unwrap().refresh_token, "refresh-two");
        let requests = server.requests().await;
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[1].json()["refresh_token"], "refresh-one");
    }

    #[tokio::test]
    async fn a_session_ended_on_the_server_signs_out_but_offline_does_not() {
        let server = http_server(vec![Reply::json(400, json!({ "error_code": "refresh_token_already_used" }))]).await;
        let (account, vault) = make_account(&server.url);
        vault
            .save(&StoredSession {
                refresh_token: "spent".into(),
                user_id: "user-1".into(),
                email: None,
            })
            .unwrap();
        account.restore().await;
        assert!(account.summary().await.signed_in);
        assert_eq!(account.access_token().await.unwrap_err().reason, "sessionEnded");
        tokio::time::timeout(std::time::Duration::from_secs(1), account.session_ended.notified())
            .await
            .unwrap();
        assert!(!account.summary().await.signed_in);
        assert!(vault.load().unwrap().is_none());

        let (offline, vault) = make_account("http://127.0.0.1:9");
        vault
            .save(&StoredSession {
                refresh_token: "kept".into(),
                user_id: "user-1".into(),
                email: None,
            })
            .unwrap();
        offline.restore().await;
        assert_eq!(offline.access_token().await.unwrap_err().reason, "offline");
        assert!(offline.summary().await.signed_in);
        assert!(vault.load().unwrap().is_some());
    }

    #[tokio::test]
    async fn signing_out_after_a_restart_refreshes_once_to_end_the_session_on_the_server() {
        let server = http_server(vec![Reply::json(200, session("two")), Reply::json(204, json!({}))]).await;
        let (account, vault) = make_account(&server.url);
        vault
            .save(&StoredSession {
                refresh_token: "kept".into(),
                user_id: "user-1".into(),
                email: None,
            })
            .unwrap();
        account.restore().await;
        account.sign_out().await;
        let requests = server.requests().await;
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0].path, "/auth/v1/token?grant_type=refresh_token");
        assert_eq!(requests[0].json()["refresh_token"], "kept");
        assert_eq!(requests[1].path, "/auth/v1/logout?scope=local");
        assert_eq!(requests[1].header("authorization").as_deref(), Some("Bearer access-two"));
        assert!(vault.load().unwrap().is_none());
        assert!(!account.summary().await.signed_in);

        // With a current token there's no refresh; offline, the session is still forgotten here.
        let server = http_server(vec![Reply::json(200, session("one")), Reply::json(204, json!({}))]).await;
        let (account, _) = make_account(&server.url);
        account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
        account.sign_out().await;
        let requests = server.requests().await;
        assert_eq!(requests[1].path, "/auth/v1/logout?scope=local");
        assert_eq!(requests[1].header("authorization").as_deref(), Some("Bearer access-one"));
        let (offline, vault) = make_account("http://127.0.0.1:9");
        vault
            .save(&StoredSession {
                refresh_token: "kept".into(),
                user_id: "user-1".into(),
                email: None,
            })
            .unwrap();
        offline.restore().await;
        offline.sign_out().await;
        assert!(vault.load().unwrap().is_none());
    }

    #[tokio::test]
    async fn making_an_account_posts_to_signup_with_the_websites_confirmation_page_and_waits_for_the_email() {
        // With confirmations on, Auth answers the user and no session (the same answer for an address it knows).
        let server = http_server(vec![Reply::json(
            200,
            json!({ "id": "user-2", "email": "new@example.test", "identities": [], "confirmation_sent_at": "2026-12-19T10:00:00Z" }),
        )])
        .await;
        let (account, vault) = make_account(&server.url);
        let outcome = account.create_account("  new@example.test ", "correct horse").await.unwrap();
        assert!(matches!(outcome, SignUp::ConfirmEmail));
        assert!(vault.load().unwrap().is_none(), "nothing is stored before the email is confirmed");
        assert!(!account.summary().await.signed_in);
        let requests = server.requests().await;
        assert_eq!(requests.len(), 1);
        let request = &requests[0];
        assert_eq!(request.method, "POST");
        assert_eq!(
            request.path,
            "/auth/v1/signup?redirect_to=https%3A%2F%2Fvixentio.ai%2Fapp%2Fauth%2Fconfirm"
        );
        assert_eq!(request.header("apikey").as_deref(), Some("sb_publishable_test"));
        assert!(request.header("authorization").is_none());
        assert_eq!(request.json(), json!({ "email": "new@example.test", "password": "correct horse" }));
        assert_eq!(CONFIRM_PAGE, "https://vixentio.ai/app/auth/confirm");
    }

    #[tokio::test]
    async fn a_sign_up_answered_with_a_session_is_adopted_only_when_asked() {
        let server = http_server(vec![Reply::json(200, session("new"))]).await;
        let (account, vault) = make_account(&server.url);
        let SignUp::Session(pending) = account.create_account("ada@example.test", "correct horse").await.unwrap() else {
            panic!("expected a session");
        };
        assert_eq!(format!("{pending:?}"), "PendingSession");
        assert!(vault.load().unwrap().is_none() && !account.summary().await.signed_in);
        let summary = account.adopt_pending(pending).await.unwrap();
        assert!(summary.signed_in);
        assert_eq!(vault.load().unwrap().unwrap().refresh_token, "refresh-new");
        assert_eq!(account.access_token().await.unwrap(), "access-new");
    }

    #[tokio::test]
    async fn sign_up_refusals_map_to_fixed_words_that_never_repeat_the_email_or_password() {
        let answers = [
            (422, "weak_password", "weakPassword"),
            (422, "user_already_exists", "accountExists"),
            (422, "email_exists", "accountExists"),
            (400, "validation_failed", "invalidEmail"),
            (400, "email_address_invalid", "invalidEmail"),
            (422, "signup_disabled", "signUpClosed"),
            (422, "email_provider_disabled", "signUpClosed"),
            (429, "over_email_send_rate_limit", "emailRateLimited"),
            (429, "over_request_rate_limit", "rateLimited"),
            (500, "unexpected_failure", "server"),
            (400, "something_new", "server"),
        ];
        let server = http_server(
            answers
                .iter()
                .map(|(status, code, _)| Reply::json(*status, json!({ "error_code": code, "msg": "new@example.test: correct horse" })))
                .collect(),
        )
        .await;
        let (account, vault) = make_account(&server.url);
        for (_, _, expected) in answers {
            let failure = account.create_account("new@example.test", "correct horse").await.unwrap_err();
            assert_eq!(failure.reason, expected);
            let shown = serde_json::to_string(&failure).unwrap();
            assert!(!shown.contains("new@example") && !shown.contains("correct horse"), "{shown}");
        }
        assert!(vault.load().unwrap().is_none());
        // Offline is its own word.
        let (offline, _) = make_account("http://127.0.0.1:9");
        assert_eq!(
            offline
                .create_account("new@example.test", "correct horse")
                .await
                .unwrap_err()
                .reason,
            "offline"
        );
    }

    #[tokio::test]
    async fn a_new_password_or_email_auth_would_refuse_never_leaves_the_computer() {
        let server = http_server(vec![]).await;
        let (account, _) = make_account(&server.url);
        let long = "x".repeat(73);
        let long_accented = "é".repeat(37);
        for (email, password, expected) in [
            ("not an email", "correct horse", "invalidEmail"),
            ("", "correct horse", "invalidEmail"),
            ("a@b@example.test", "correct horse", "invalidEmail"),
            ("new@example.test", "", "passwordTooShort"),
            ("new@example.test", "1234567", "passwordTooShort"),
            // Characters, not bytes, as the website's field counts them.
            ("new@example.test", "ééééééé", "passwordTooShort"),
            ("new@example.test", long.as_str(), "passwordTooLong"),
            ("new@example.test", long_accented.as_str(), "passwordTooLong"),
        ] {
            assert_eq!(
                account.create_account(email, password).await.unwrap_err().reason,
                expected,
                "{password}"
            );
        }
        assert!(server.requests().await.is_empty());
        assert_eq!(check_new_password("12345678"), Ok(()));
        assert_eq!(check_new_password(&"x".repeat(72)), Ok(()));
        assert_eq!(check_new_password("éééééééé"), Ok(()));
    }

    #[test]
    fn what_the_webview_hears_after_create_account_has_no_token() {
        assert_eq!(
            serde_json::to_value(AccountCreated::ConfirmEmail).unwrap(),
            json!({ "outcome": "confirmEmail" })
        );
        let signed_in = AccountCreated::SignedIn {
            account: AccountSummary {
                signed_in: true,
                user_id: Some("user-1".into()),
                email: Some("ada@example.test".into()),
            },
        };
        assert_eq!(
            serde_json::to_value(signed_in).unwrap(),
            json!({ "outcome": "signedIn", "account": { "signedIn": true, "userId": "user-1", "email": "ada@example.test" } })
        );
    }

    /// The account code writes nothing anywhere: no print, no log, no debug dump of a request or an answer.
    #[test]
    fn the_account_code_logs_nothing() {
        let source = include_str!("auth.rs");
        let code = source.split(&["#[cfg(test)]", "\nmod tests"].concat()).next().unwrap();
        assert!(code.len() < source.len());
        for word in ["println!", "eprintln!", "print!", "eprint!", "dbg!", "log::", "tracing::"] {
            assert!(!code.contains(word), "{word}");
        }
    }

    /// Against a real Auth on this computer (a throwaway stack with email confirmations on and Mailpit), never a
    /// hosted one: `VIXCODE_AUTH_TEST_URL=http://127.0.0.1:<api port> VIXCODE_AUTH_TEST_MAILPIT=http://127.0.0.1:<mailpit
    /// port> cargo test --lib -- --ignored a_new_account_confirmed_by_email_signs_in`. It makes one random
    /// `@example.test` account and leaves it on that stack.
    #[tokio::test]
    #[ignore = "needs a local Supabase stack"]
    async fn a_new_account_confirmed_by_email_signs_in_on_a_local_stack() {
        let url = std::env::var("VIXCODE_AUTH_TEST_URL").expect("VIXCODE_AUTH_TEST_URL");
        let mailpit = std::env::var("VIXCODE_AUTH_TEST_MAILPIT").expect("VIXCODE_AUTH_TEST_MAILPIT");
        for address in [&url, &mailpit] {
            assert!(address.starts_with("http://127.0.0.1:"), "only a stack on this computer");
        }
        let key = std::env::var("VIXCODE_AUTH_TEST_KEY").unwrap_or_else(|_| "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH".into());
        let backend = Backend::validated(&url, &key).unwrap();
        let account = Account::new(AuthClient::new(reqwest::Client::new(), backend), Box::new(MemoryVault::default()));
        let email = format!("vixcode-signup-{}@example.test", uuid::Uuid::new_v4().simple());
        let password = format!("pw-{}", uuid::Uuid::new_v4().simple());

        // Refusals Auth itself makes, in Rust's words. (Short passwords and bad emails never get this far.)
        assert!(matches!(
            account.create_account(&email, &password).await.unwrap(),
            SignUp::ConfirmEmail
        ));
        assert_eq!(
            account.sign_in_with_password(&email, &password).await.unwrap_err().reason,
            "emailNotConfirmed"
        );
        // Asking again at once for that address: Auth won't send another email within a minute, in Rust's words.
        assert_eq!(
            account.create_account(&email, &password).await.unwrap_err().reason,
            "emailRateLimited"
        );

        // The email's link confirms the address, as the browser would.
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let list: Value = http
            .get(format!("{mailpit}/api/v1/search?query=to:{email}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let id = list["messages"][0]["ID"].as_str().expect("a confirmation email").to_string();
        let message: Value = http
            .get(format!("{mailpit}/api/v1/message/{id}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let text = message["Text"].as_str().unwrap();
        let start = text.find(&format!("{url}/auth/v1/verify?")).expect("a verify link");
        let link: String = text[start..].chars().take_while(|c| !c.is_whitespace() && *c != ')').collect();
        assert!(link.contains("redirect_to="), "the confirmation page went with the request");
        let verified = http.get(link.replace("&amp;", "&")).send().await.unwrap();
        assert!(verified.status().is_redirection(), "{}", verified.status());

        // Now it's an ordinary account: signing in works, and making it again is refused or neutral, never a session.
        let summary = account.sign_in_with_password(&email, &password).await.unwrap();
        assert!(summary.signed_in && summary.email.as_deref() == Some(email.as_str()));
        match account.create_account(&email, &password).await {
            Ok(SignUp::ConfirmEmail) => {}
            Err(failure) => assert_eq!(failure.reason, "accountExists"),
            Ok(SignUp::Session(_)) => panic!("a second sign-up must not sign in"),
        }
    }

    #[test]
    fn the_stored_session_never_prints_its_token() {
        let stored = StoredSession {
            refresh_token: "secret-refresh".into(),
            user_id: "user-1".into(),
            email: Some("ada@example.test".into()),
        };
        let printed = format!("{stored:?}");
        assert!(!printed.contains("secret-refresh") && !printed.contains("ada@"));
    }
}
