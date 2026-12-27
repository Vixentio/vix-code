//! A thread in a team project is the team's request (design § 7, `teamThreadsV1`). A registered folder belongs to a team
//! project when its repository fingerprint (the SHA-256 the hosts compare, never the remote's address) equals the one
//! the team linked. Rust marks those matches on the webview's `teamProjects` answer, and checks a request's team again
//! before the engine reports anything: the webview names a team, Rust confirms the folder is that team's project and
//! adds the person and this computer's device. The server checks the role again on every call.

use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::failure::Failure;
use crate::host::TeamProjectLink;

/// A plan agent's jobs as the server takes them (`execution.ts`, never `integrate` or `coordinate`).
const RESPONSIBILITIES: &[&str] = &["implement", "test", "review", "docs", "investigate"];
/// A request's title, as the engine checks it.
const MAX_TITLE: usize = 4_000;
const MAX_LOCAL_MATCHES: usize = 20;
/// The most agents the server takes for one request (`execution.ts`): a plan's, and the one that settles what they made.
/// A conversation has more here (`REQUEST_LANES`); the window sends this many at most.
const TEAM_LANES: usize = 9;

/// The webview's half of a team request: which team project and work, and this lane's place in the request.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamStart {
    pub share: Uuid,
    pub project: Uuid,
    pub work: Uuid,
    pub title: String,
    pub lanes: u8,
    pub responsibility: Option<String>,
    pub writes: Option<bool>,
    /// Whether this lane's result is one the request keeps, so it may teach the team (engine `teamContextV1`): never a
    /// race's lane or one another lane takes in. An older engine ignores it.
    pub teaches: Option<bool>,
}

/// Adds `localProjectIds` to each project of a `teamProjects` answer: the registered folders whose fingerprint is the
/// team project's. Only ids travel to the webview; folders and fingerprints of local projects stay here.
pub fn annotate(answer: &mut Value, local: &[(Uuid, Option<String>)]) {
    let Some(items) = answer.get_mut("projects").and_then(Value::as_array_mut) else {
        return;
    };
    for item in items.iter_mut() {
        let hash = item
            .get("repository")
            .or_else(|| item.get("repositoryHash"))
            .and_then(Value::as_str)
            .map(|hash| hash.trim().to_ascii_lowercase());
        let ids: Vec<String> = match hash {
            Some(hash) if !hash.is_empty() => local
                .iter()
                .filter(|(_, local)| local.as_deref() == Some(hash.as_str()))
                .take(MAX_LOCAL_MATCHES)
                .map(|(id, _)| id.to_string())
                .collect(),
            _ => Vec::new(),
        };
        if let Some(object) = item.as_object_mut() {
            object.insert("localProjectIds".into(), json!(ids));
        }
    }
}

/// The engine's `team` block for one lane, or why there is none. The folder must be exactly one linked team project's
/// (as the composer showed it), the person an owner or editor there, the work and title plain.
pub fn start_block(
    input: &TeamStart,
    local_hash: Option<&str>,
    links: &[TeamProjectLink],
    user: Option<Uuid>,
    device: Uuid,
    reviews: bool,
) -> Result<Value, Failure> {
    let user = user.ok_or_else(|| Failure::new("signedOut", "Sign in to share this request with your team."))?;
    if input.share.is_nil() || input.project.is_nil() || input.work.is_nil() || device.is_nil() {
        return Err(Failure::invalid("Invalid team request."));
    }
    let not_team = || {
        Failure::new(
            "notTeamProject",
            "This folder isn't that team's project, so the request stays local.",
        )
    };
    let hash = local_hash.ok_or_else(not_team)?;
    let matching: Vec<&TeamProjectLink> = links.iter().filter(|link| link.repository_hash == hash).collect();
    let link = match matching.as_slice() {
        [link] if link.share == input.share && link.project == input.project => link,
        _ => return Err(not_team()),
    };
    if !matches!(link.role.as_str(), "owner" | "editor") {
        return Err(Failure::new(
            "notAllowed",
            "Only owners and editors can share requests with the team.",
        ));
    }
    let title = input
        .title
        .split(['\n', '\r', '\u{85}', '\u{2028}', '\u{2029}'])
        .next()
        .unwrap_or_default()
        .trim();
    if title.is_empty() || title.chars().count() > MAX_TITLE || title.chars().any(char::is_control) {
        return Err(Failure::invalid("The request's title is empty or too long."));
    }
    if !(1..=TEAM_LANES).contains(&usize::from(input.lanes)) {
        return Err(Failure::invalid("A request has one to nine agents."));
    }
    if let Some(job) = &input.responsibility {
        if !RESPONSIBILITIES.contains(&job.as_str()) {
            return Err(Failure::invalid("Unknown lane job."));
        }
    }
    let mut block = json!({
        "share": input.share,
        "project": input.project,
        "work": input.work,
        "title": title,
        "userId": user,
        "device": device,
        "lanes": input.lanes,
    });
    if let Some(job) = &input.responsibility {
        block["responsibility"] = json!(job);
    }
    if let Some(writes) = input.writes {
        block["writes"] = json!(writes);
    }
    if let Some(teaches) = input.teaches {
        block["teaches"] = json!(teaches);
    }
    // This app shows the team's review and follows it (local_review.rs), so the engine may promise the server that.
    if reviews {
        block["reviews"] = json!(true);
    }
    Ok(block)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(share: Uuid, project: Uuid, hash: &str, role: &str) -> TeamProjectLink {
        TeamProjectLink {
            share,
            project,
            name: "acme-web".into(),
            repository_hash: hash.into(),
            role: role.into(),
        }
    }

    fn input(share: Uuid, project: Uuid) -> TeamStart {
        TeamStart {
            share,
            project,
            work: Uuid::new_v4(),
            title: "Fix the header\nmore words".into(),
            lanes: 1,
            responsibility: None,
            writes: None,
            teaches: None,
        }
    }

    #[test]
    fn team_projects_get_the_ids_of_matching_folders_only() {
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let mut answer = json!({ "projects": [
            { "share": "s", "project": "p1", "repository": "ABC" },
            { "share": "s", "project": "p2", "repositoryHash": "def" },
            { "share": "s", "project": "p3" },
        ]});
        annotate(&mut answer, &[(a, Some("abc".into())), (b, Some("abc".into())), (c, None)]);
        assert_eq!(answer["projects"][0]["localProjectIds"], json!([a.to_string(), b.to_string()]));
        assert_eq!(answer["projects"][1]["localProjectIds"], json!([]));
        assert_eq!(answer["projects"][2]["localProjectIds"], json!([]));
        let mut odd = json!({ "projects": "none" });
        annotate(&mut odd, &[(a, Some("abc".into()))]);
        assert_eq!(odd, json!({ "projects": "none" }));
    }

    #[test]
    fn a_start_block_names_the_person_and_device_for_the_matched_team_project() {
        let (share, project, user, device) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let links = [link(share, project, "abc", "editor")];
        let mut start = input(share, project);
        start.lanes = 2;
        start.responsibility = Some("review".into());
        start.writes = Some(false);
        start.teaches = Some(true);
        let block = start_block(&start, Some("abc"), &links, Some(user), device, false).unwrap();
        assert_eq!(block["title"], "Fix the header");
        assert_eq!(block["userId"], json!(user));
        assert_eq!(block["device"], json!(device));
        assert_eq!(block["lanes"], 2);
        assert_eq!(block["responsibility"], "review");
        assert_eq!(block["writes"], false);
        assert_eq!(block["teaches"], true);
        let plain = start_block(&input(share, project), Some("abc"), &links, Some(user), device, false).unwrap();
        assert!(plain.get("teaches").is_none());
        assert!(block.get("root").is_none() && block.get("reviews").is_none());
        let reviewed = start_block(&input(share, project), Some("abc"), &links, Some(user), device, true).unwrap();
        assert_eq!(reviewed["reviews"], true);
    }

    #[test]
    fn a_start_block_is_refused_unless_the_folder_is_exactly_that_team_project() {
        let (share, project, user, device) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let good = [link(share, project, "abc", "owner")];
        let start = input(share, project);
        let reason = |result: Result<Value, Failure>| result.unwrap_err().reason;
        assert_eq!(reason(start_block(&start, Some("abc"), &good, None, device, false)), "signedOut");
        assert_eq!(
            reason(start_block(&start, None, &good, Some(user), device, false)),
            "notTeamProject"
        );
        assert_eq!(
            reason(start_block(&start, Some("other"), &good, Some(user), device, false)),
            "notTeamProject"
        );
        let elsewhere = [link(Uuid::new_v4(), project, "abc", "owner")];
        assert_eq!(
            reason(start_block(&start, Some("abc"), &elsewhere, Some(user), device, false)),
            "notTeamProject"
        );
        let twice = [
            link(share, project, "abc", "owner"),
            link(Uuid::new_v4(), Uuid::new_v4(), "abc", "owner"),
        ];
        assert_eq!(
            reason(start_block(&start, Some("abc"), &twice, Some(user), device, false)),
            "notTeamProject"
        );
        let viewer = [link(share, project, "abc", "commenter")];
        assert_eq!(
            reason(start_block(&start, Some("abc"), &viewer, Some(user), device, false)),
            "notAllowed"
        );
        // Eight agents and the one that settles what they made.
        let settling = TeamStart { lanes: 9, ..start.clone() };
        assert_eq!(
            start_block(&settling, Some("abc"), &good, Some(user), device, false).unwrap()["lanes"],
            9
        );
        for bad in [
            TeamStart {
                title: " \n".into(),
                ..start.clone()
            },
            TeamStart { lanes: 0, ..start.clone() },
            TeamStart {
                lanes: 10,
                ..start.clone()
            },
            TeamStart {
                responsibility: Some("integrate".into()),
                ..start.clone()
            },
            TeamStart {
                work: Uuid::nil(),
                ..start.clone()
            },
        ] {
            assert_eq!(
                reason(start_block(&bad, Some("abc"), &good, Some(user), device, false)),
                "invalidInput"
            );
        }
    }

    #[test]
    fn unknown_fields_are_refused() {
        let value =
            json!({ "share": Uuid::new_v4(), "project": Uuid::new_v4(), "work": Uuid::new_v4(), "title": "t", "lanes": 1, "root": "/x" });
        assert!(serde_json::from_value::<TeamStart>(value).is_err());
    }
}
