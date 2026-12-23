//! What a command answers when it can't do what was asked: a fixed word the UI maps to its own sentence, and a
//! plain sentence it may show. Never a server's or an engine's raw text, a token, an absolute path or an email.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Failure {
    pub reason: String,
    pub message: String,
    /// Only base and integration conflicts include redacted, project-relative names.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
    /// Only `attachmentSecrets`: what the engine's scanner found in attached text files (the file, the kind and the
    /// line), checked by `attachments::secrets_from`. Never what was found.
    #[serde(skip_serializing_if = "<[_]>::is_empty")]
    pub secrets: Box<[crate::attachments::Secret]>,
    /// `setupFailed`: the last lines setup wrote; `startNeedsYou`: the commands and scripts a start would run. As the
    /// engine redacted them, bounded here (`rpc::setup_lines`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<String>,
    /// Only `startNeedsYou`: what a yes sends back, so it counts for exactly what was shown. Never for the page.
    #[serde(skip)]
    pub accept: Option<Box<String>>,
}

impl Failure {
    pub fn new(reason: &str, message: &str) -> Self {
        crate::diagnostics::record_error(reason);
        Failure {
            reason: reason.to_string(),
            message: message.to_string(),
            files: Vec::new(),
            secrets: Box::default(),
            lines: Vec::new(),
            accept: None,
        }
    }

    pub fn invalid(message: &str) -> Self {
        Failure::new("invalidInput", message)
    }
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.reason)
    }
}

impl std::error::Error for Failure {}
