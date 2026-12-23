//! The backend Vix Code talks to. Only a project URL and a publishable key ever ship: anything that looks like a
//! secret or service key is refused, and plain HTTP is allowed only on this computer (the local Supabase stack).

use url::Url;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Environment {
    /// A stack on this computer (127.0.0.1, localhost).
    Development,
    Production,
}

impl Environment {
    pub fn word(self) -> &'static str {
        match self {
            Environment::Development => "development",
            Environment::Production => "production",
        }
    }
}

/// Whether this build offers Google sign-in when Auth has Google on. A debug build does (its local stack accepts the
/// loopback addresses). A release build does only when it was built with `VIXCODE_GOOGLE_SIGN_IN=on`, which
/// `scripts/internal-build-mac.sh` sets for production by default: production Auth lists the three loopback redirect
/// addresses since 2026-12-19 (the design's § 8.1). A backend that doesn't list them sends the browser to its site
/// instead of back to the app, so a build for another backend turns it on only once that backend lists them.
pub fn google_sign_in_offered() -> bool {
    cfg!(debug_assertions) || option_env!("VIXCODE_GOOGLE_SIGN_IN") == Some("on")
}

/// Where projects and saved requests live: the app's settings folder for the hosted backend, and a folder of their
/// own for a stack on this computer or a build with no backend, so test projects never show up beside real ones.
pub fn settings_folder(base: std::path::PathBuf, environment: Option<Environment>) -> std::path::PathBuf {
    match environment {
        Some(Environment::Production) => base,
        Some(Environment::Development) => base.join(Environment::Development.word()),
        None => base.join("unconfigured"),
    }
}

#[derive(Clone, Debug)]
pub struct Backend {
    pub url: Url,
    /// Where Edge Functions answer: `<url>/functions/v1`, or in Debug builds a local functions server of its own.
    pub functions: Url,
    pub publishable_key: String,
    pub environment: Environment,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum ConfigError {
    #[error("no backend is configured for this build")]
    Missing,
    #[error("the backend address isn't a valid URL")]
    InvalidUrl,
    #[error("only HTTPS is allowed off this computer")]
    InsecureUrl,
    #[error("the key isn't a publishable key")]
    NotPublishable,
}

/// The Supabase CLI's shared local publishable key (the same for every local stack), as in the app repository's
/// `Config/Debug.xcconfig`. Not a secret.
const LOCAL_PUBLISHABLE_KEY: &str = "sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH";
const LOCAL_URL: &str = "http://127.0.0.1:54521";

impl Backend {
    /// Debug builds: the local stack, or `VIXCODE_BACKEND_URL` / `VIXCODE_BACKEND_KEY` from the environment (another
    /// local stack). Release builds: the values baked in at build time, with no default, so a build never points at a
    /// backend nobody chose.
    pub fn for_this_build() -> Result<Self, ConfigError> {
        if cfg!(debug_assertions) {
            let url = std::env::var("VIXCODE_BACKEND_URL").unwrap_or_else(|_| LOCAL_URL.to_string());
            let key = std::env::var("VIXCODE_BACKEND_KEY").unwrap_or_else(|_| LOCAL_PUBLISHABLE_KEY.to_string());
            let backend = Self::validated(&url, &key)?;
            match std::env::var("VIXCODE_FUNCTIONS_URL") {
                Ok(functions) => backend.with_local_functions(&functions),
                Err(_) => Ok(backend),
            }
        } else {
            match (option_env!("VIXCODE_BACKEND_URL"), option_env!("VIXCODE_BACKEND_KEY")) {
                (Some(url), Some(key)) => Self::validated(url, key),
                _ => Err(ConfigError::Missing),
            }
        }
    }

    pub fn validated(url: &str, key: &str) -> Result<Self, ConfigError> {
        let url = Url::parse(url.trim()).map_err(|_| ConfigError::InvalidUrl)?;
        if url.cannot_be_a_base() || !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
            return Err(ConfigError::InvalidUrl);
        }
        let local = matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1"));
        match url.scheme() {
            "https" => {}
            "http" if local => {}
            "http" => return Err(ConfigError::InsecureUrl),
            _ => return Err(ConfigError::InvalidUrl),
        }
        let key = key.trim();
        if !key.starts_with("sb_publishable_") || key.len() > 200 || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(ConfigError::NotPublishable);
        }
        let functions = Self::join(&url, "functions/v1");
        Ok(Backend {
            url,
            functions,
            publishable_key: key.to_string(),
            environment: if local { Environment::Development } else { Environment::Production },
        })
    }

    /// Development only: Edge Functions served on their own on this computer (as the app repository's e2e scripts run
    /// them with Deno), never anywhere else.
    pub fn with_local_functions(mut self, functions: &str) -> Result<Self, ConfigError> {
        let url = Url::parse(functions.trim()).map_err(|_| ConfigError::InvalidUrl)?;
        if url.scheme() != "http" || !matches!(url.host_str(), Some("127.0.0.1") | Some("localhost")) {
            return Err(ConfigError::InsecureUrl);
        }
        self.functions = url;
        Ok(self)
    }

    /// `<url>/<path>[?<query>]` for Auth, keeping any base path the project URL has.
    pub fn endpoint(&self, path: &str) -> Url {
        Self::join(&self.url, path)
    }

    /// An Edge Function's address.
    pub fn function(&self, name: &str) -> Url {
        Self::join(&self.functions, name)
    }

    fn join(base: &Url, path: &str) -> Url {
        let (path, query) = match path.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (path, None),
        };
        let mut url = base.clone();
        let base = url.path().trim_end_matches('/').to_string();
        url.set_path(&format!("{}/{}", base, path.trim_start_matches('/')));
        url.set_query(query);
        url
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_local_stack_keeps_its_projects_apart_from_the_hosted_backend() {
        let base = std::path::PathBuf::from("/settings");
        assert_eq!(settings_folder(base.clone(), Some(Environment::Production)), base);
        assert_eq!(
            settings_folder(base.clone(), Some(Environment::Development)),
            base.join("development")
        );
        assert_eq!(settings_folder(base.clone(), None), base.join("unconfigured"));
    }

    #[test]
    fn the_local_stack_is_development_and_https_is_production() {
        let local = Backend::validated(LOCAL_URL, LOCAL_PUBLISHABLE_KEY).unwrap();
        assert_eq!(local.environment, Environment::Development);
        assert_eq!(local.endpoint("auth/v1/otp").as_str(), "http://127.0.0.1:54521/auth/v1/otp");
        let hosted = Backend::validated("https://login.example.test", "sb_publishable_abc-123").unwrap();
        assert_eq!(hosted.environment, Environment::Production);
        assert_eq!(
            hosted.endpoint("/functions/v1/sharing").as_str(),
            "https://login.example.test/functions/v1/sharing"
        );
        assert_eq!(
            hosted.endpoint("auth/v1/token?grant_type=password").as_str(),
            "https://login.example.test/auth/v1/token?grant_type=password"
        );
    }

    #[test]
    fn functions_answer_under_the_project_or_on_a_local_server_in_development() {
        let local = Backend::validated(LOCAL_URL, LOCAL_PUBLISHABLE_KEY).unwrap();
        assert_eq!(local.function("sharing").as_str(), "http://127.0.0.1:54521/functions/v1/sharing");
        let served = local.clone().with_local_functions("http://127.0.0.1:58700").unwrap();
        assert_eq!(served.function("sharing").as_str(), "http://127.0.0.1:58700/sharing");
        assert_eq!(
            local.clone().with_local_functions("https://functions.example.test").unwrap_err(),
            ConfigError::InsecureUrl
        );
        assert_eq!(
            local.with_local_functions("http://10.0.0.5:8000").unwrap_err(),
            ConfigError::InsecureUrl
        );
    }

    #[test]
    fn secrets_service_keys_and_plain_http_are_refused() {
        assert_eq!(
            Backend::validated(LOCAL_URL, "sb_secret_abc").unwrap_err(),
            ConfigError::NotPublishable
        );
        assert_eq!(
            Backend::validated(LOCAL_URL, "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.x").unwrap_err(),
            ConfigError::NotPublishable
        );
        assert_eq!(
            Backend::validated("http://login.example.test", "sb_publishable_abc").unwrap_err(),
            ConfigError::InsecureUrl
        );
        assert_eq!(
            Backend::validated("https://user:pw@login.example.test", "sb_publishable_abc").unwrap_err(),
            ConfigError::InvalidUrl
        );
        assert_eq!(
            Backend::validated("ftp://login.example.test", "sb_publishable_abc").unwrap_err(),
            ConfigError::InvalidUrl
        );
        assert_eq!(
            Backend::validated("not a url", "sb_publishable_abc").unwrap_err(),
            ConfigError::InvalidUrl
        );
    }
}
