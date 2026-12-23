//! Claude Code on a company's Amazon Bedrock or Google Vertex AI (`claudeProvidersV1`): a kind of sign-in that is three
//! plain names. A region, an AWS profile's name or a Google Cloud project's id: never a key, a token or a file. The
//! credentials stay where the person's own `aws` and `gcloud` keep them; Vix Code never opens, copies or shows them. The
//! engine checks the same rules with the same examples (`ClaudeCodeProvider.swift`), since the names reach a process.

use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::State;

use crate::agents::profile_id;
use crate::commands::AppState;
use crate::failure::Failure;
use crate::features::{self, Feature};

/// The check starts Claude Code twice; it waits up to a minute for AWS before it says so.
const CHECK_DEADLINE: Option<Duration> = Some(Duration::from_secs(120));

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Bedrock,
    Vertex,
}

/// What the person typed: names only. An unknown field is refused, so nothing else is ever passed on.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Provider {
    kind: Kind,
    region: String,
    name: String,
}

fn is_word(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_lowercase())
}

/// `us-east-1`, `us-gov-west-1`.
fn is_aws_region(region: &str) -> bool {
    let parts: Vec<&str> = region.split('-').collect();
    let (Some((number, words)), true) = (parts.split_last(), region.len() <= 32) else {
        return false;
    };
    words.len() >= 2 && words.iter().all(|w| is_word(w)) && (1..=2).contains(&number.len()) && number.bytes().all(|b| b.is_ascii_digit())
}

/// `global`, `us`, `eu`, or a region such as `us-east5`.
fn is_vertex_region(region: &str) -> bool {
    if matches!(region, "global" | "us" | "eu") {
        return true;
    }
    let parts: Vec<&str> = region.split('-').collect();
    let (Some((last, words)), true) = (parts.split_last(), region.len() <= 32) else {
        return false;
    };
    let letters = last.trim_end_matches(|c: char| c.is_ascii_digit());
    !words.is_empty() && words.iter().all(|w| is_word(w)) && is_word(letters) && (1..=2).contains(&(last.len() - letters.len()))
}

/// 1 to 128 characters on one line, not starting like an option.
fn is_aws_profile(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= 128 && !name.starts_with('-') && !name.chars().any(char::is_control)
}

/// `acme-dev`, or an older `example.com:acme-dev`.
fn is_google_project(id: &str) -> bool {
    let (domain, id) = match id.split_once(':') {
        Some((domain, id)) => (Some(domain), id),
        None => (None, id),
    };
    let plain = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    domain.is_none_or(|d| (1..=100).contains(&d.len()) && d.bytes().all(|b| plain(b) || b == b'.'))
        && (6..=30).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && !id.ends_with('-')
        && id.bytes().all(plain)
}

/// An AWS access key id (`AKIA…`, `ASIA…`) or a Google API key pasted where a name goes.
fn looks_like_a_key(name: &str) -> bool {
    let aws = name.len() >= 16 && ["AKIA", "ASIA"].iter().any(|p| name.starts_with(p)) && name.bytes().all(|b| b.is_ascii_alphanumeric());
    aws || name.starts_with("AIza") || name.starts_with("ya29.") || name.contains("PRIVATE KEY")
}

impl Provider {
    fn param(&self) -> Result<Value, Failure> {
        let (region, name) = (self.region.trim().to_ascii_lowercase(), self.name.trim());
        if looks_like_a_key(name) {
            return Err(Failure::invalid(
                "That looks like a key. Enter only the name: Vix Code never takes a key.",
            ));
        }
        let (kind, problem) = match self.kind {
            Kind::Bedrock if !is_aws_region(&region) => ("bedrock", Some("Enter an AWS region, such as us-east-1.")),
            Kind::Bedrock if !is_aws_profile(name) => ("bedrock", Some("Enter the name of your AWS profile, such as default.")),
            Kind::Bedrock => ("bedrock", None),
            Kind::Vertex if !is_vertex_region(&region) => ("vertex", Some("Enter a Vertex AI region, such as global or us-east5.")),
            Kind::Vertex if !is_google_project(name) => ("vertex", Some("Enter your Google Cloud project’s ID, such as acme-dev.")),
            Kind::Vertex => ("vertex", None),
        };
        match problem {
            Some(words) => Err(Failure::invalid(words)),
            None => Ok(json!({ "kind": kind, "region": region, "name": name })),
        }
    }
}

/// `agents.addProfile`'s params with a provider: Claude Code only, and only to an engine that says `claudeProvidersV1`
/// (an older one would leave the field out and add an Anthropic sign-in of that name instead).
pub(crate) fn add_provider(params: &mut Value, provider: Option<&Provider>, features: &features::Features) -> Result<(), Failure> {
    let Some(provider) = provider else { return Ok(()) };
    if params["agent"] != "claudeCode" {
        return Err(Failure::invalid("Only Claude Code takes a company’s cloud account."));
    }
    if let Some(refusal) = features::refusal(Feature::ClaudeProviders, features.get(Feature::ClaudeProviders)) {
        return Err(refusal);
    }
    params["provider"] = provider.param()?;
    Ok(())
}

/// Asks Claude Code whether a company cloud sign-in works, with the smallest request there is; the answer is the agent's
/// list with what it found.
#[tauri::command]
pub async fn agents_check_profile(state: State<'_, AppState>, id: String) -> Result<Value, Failure> {
    let session = state.engine.session().await?;
    if let Some(refusal) = features::refusal(Feature::ClaudeProviders, session.features.get(Feature::ClaudeProviders)) {
        return Err(refusal);
    }
    let params = json!({ "agent": "claudeCode", "id": profile_id(&id)? });
    session.request("agents.checkProfile", params, CHECK_DEADLINE).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(kind: Kind, region: &str, name: &str) -> Result<Value, Failure> {
        Provider {
            kind,
            region: region.into(),
            name: name.into(),
        }
        .param()
    }

    /// The same examples as `ClaudeCodeProviderTests.swift`.
    #[test]
    fn only_well_formed_names_pass() {
        for (region, name) in [("us-east-1", "default"), (" EU-West-1 ", "Acme SSO/dev@eu"), ("us-gov-west-1", "a")] {
            assert!(provider(Kind::Bedrock, region, name).is_ok(), "{region} {name}");
        }
        for (region, name) in [
            ("global", "acme-dev"),
            ("us", "acme-dev"),
            ("us-east5", "example.com:acme-dev"),
            ("northamerica-northeast1", "acme12"),
        ] {
            assert!(provider(Kind::Vertex, region, name).is_ok(), "{region} {name}");
        }
        for region in [
            "",
            "us",
            "us-east",
            "us_east_1",
            "us-east-1; rm",
            "us-east-1\nX=1",
            "us-east-123",
            "https://x",
            "global",
        ] {
            assert_eq!(
                provider(Kind::Bedrock, region, "default").unwrap_err().reason,
                "invalidInput",
                "{region}"
            );
        }
        for region in ["", "us-east", "us-east-1", "eu-west1/x", "us east5", "us-east555", "Global!"] {
            assert_eq!(
                provider(Kind::Vertex, region, "acme-dev").unwrap_err().reason,
                "invalidInput",
                "{region}"
            );
        }
        for name in ["", "  ", "a\nb", "a\u{0}b", "-x", &"n".repeat(129), "AKIAIOSFODNN7EXAMPLE"] {
            assert_eq!(
                provider(Kind::Bedrock, "us-east-1", name).unwrap_err().reason,
                "invalidInput",
                "{name:?}"
            );
        }
        for name in [
            "",
            "acme",
            "Acme-dev",
            "1acme-dev",
            "acme-dev-",
            "acme dev",
            "acme_dev",
            &"a".repeat(31),
            ":acme-dev",
        ] {
            assert_eq!(
                provider(Kind::Vertex, "global", name).unwrap_err().reason,
                "invalidInput",
                "{name:?}"
            );
        }
        assert_eq!(
            provider(Kind::Bedrock, " EU-West-1 ", " work ").unwrap(),
            json!({ "kind": "bedrock", "region": "eu-west-1", "name": "work" })
        );
    }

    #[test]
    fn a_key_is_refused_without_being_repeated() {
        let refused = provider(Kind::Bedrock, "us-east-1", "AKIAIOSFODNN7EXAMPLE").unwrap_err();
        assert!(refused.message.contains("never takes a key") && !refused.message.contains("AKIA"));
        // No field for one, by any name.
        for extra in ["secret", "accessKey", "token", "path"] {
            let raw = json!({ "kind": "bedrock", "region": "us-east-1", "name": "default", extra: "x" });
            assert!(serde_json::from_value::<Provider>(raw).is_err(), "{extra}");
        }
        assert!(serde_json::from_value::<Provider>(json!({ "kind": "openrouter", "region": "x", "name": "x" })).is_err());
    }

    #[test]
    fn only_claude_code_and_an_engine_that_says_it_take_one() {
        let provider = Provider {
            kind: Kind::Vertex,
            region: "global".into(),
            name: "acme-dev".into(),
        };
        let new = features::Features::from_hello(&json!({ "capabilities": ["claudeProvidersV1"] }), false);
        let old = features::Features::from_hello(&json!({ "capabilities": ["claudeProfilesV1"] }), false);
        let mut params = json!({ "agent": "claudeCode", "name": "Work" });
        assert_eq!(
            add_provider(&mut params, Some(&provider), &old).unwrap_err().reason,
            "protocolMismatch"
        );
        assert!(params.get("provider").is_none());
        add_provider(&mut params, None, &old).unwrap();
        assert_eq!(
            params,
            json!({ "agent": "claudeCode", "name": "Work" }),
            "an ordinary sign-in is asked for as before"
        );
        add_provider(&mut params, Some(&provider), &new).unwrap();
        assert_eq!(
            params["provider"],
            json!({ "kind": "vertex", "region": "global", "name": "acme-dev" })
        );
        let mut codex = json!({ "agent": "codex", "name": "Work" });
        assert_eq!(add_provider(&mut codex, Some(&provider), &new).unwrap_err().reason, "invalidInput");
    }
}
