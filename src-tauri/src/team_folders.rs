//! A team project's folder on this computer: finding its repository to clone, and telling the team where it moved.
//!
//! The team keeps only a fingerprint of the repository's address (`host/repo.rs`), never the address. So a member's copy is
//! found by comparing it with the repositories the person's own gh can reach, here; nothing about them is sent. A
//! repository that was renamed or given to another account on GitHub has another fingerprint: the team's owner says so once,
//! after a native question, and every member's folder is matched by the new address from then on.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::State;
use uuid::Uuid;

use crate::commands::AppState;
use crate::confirm::{self, Confirmations};
use crate::failure::Failure;
use crate::host::{self, TeamProjectLink};
use crate::{backend, new_project};

/// The team's owner has a folder here with the project's name at another address: said beside the project
/// (`moved: {id, repository}`), for `team_project_moved`. Only when exactly one folder fits and no team project has it.
pub(crate) fn offer(answer: &mut Value, local: &[(Uuid, String)]) {
    let Some(items) = answer.get_mut("projects").and_then(Value::as_array_mut) else {
        return;
    };
    let ids = |item: &Value| item["localProjectIds"].as_array().cloned().unwrap_or_default();
    let taken: Vec<Value> = items.iter().flat_map(ids).collect();
    for item in items.iter_mut() {
        if item["role"] != "owner" || !ids(item).is_empty() {
            continue;
        }
        let Some(name) = item["name"].as_str().map(|name| name.trim().to_lowercase()) else {
            continue;
        };
        let mut fits = local
            .iter()
            .filter(|(id, key)| key.rsplit('/').next() == Some(&name) && !taken.contains(&json!(id)));
        if let (Some((id, key)), None) = (fits.next(), fits.next()) {
            item["moved"] = json!({ "id": id, "repository": key });
        }
    }
}

fn find(links: &[TeamProjectLink], share: Uuid, project: Uuid) -> Result<&TeamProjectLink, Failure> {
    links
        .iter()
        .find(|link| link.share == share && link.project == project)
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't your team's any more."))
}

/// The one of the person's GitHub repositories (`owner/name`) whose fingerprint is the team's.
fn matching(repositories: &Value, hash: &str) -> Option<String> {
    repositories["repositories"].as_array()?.iter().find_map(|each| {
        let name = each["name"].as_str()?;
        (host::repository_fingerprint(&format!("https://github.com/{name}")).as_deref() == Some(hash)).then(|| name.to_owned())
    })
}

/// The team project's repository as the person's own GitHub sign-in sees it; null when it can't see it.
#[tauri::command]
pub async fn team_project_repository(state: State<'_, AppState>, share: Uuid, project: Uuid) -> Result<Option<String>, Failure> {
    let links = state.host.team_projects();
    let hash = find(&links, share, project)?.repository_hash.to_ascii_lowercase();
    Ok(matching(&new_project::github_repositories().await?, &hash))
}

/// The team's owner says the project's repository is the one of this folder now. It asks natively each time: from then on
/// the team's requests can run in this folder, and teammates' folders are matched by its address.
#[tauri::command]
pub async fn team_project_moved(
    state: State<'_, AppState>,
    confirmations: State<'_, Arc<Confirmations>>,
    share: Uuid,
    project: Uuid,
    folder: Uuid,
) -> Result<(), Failure> {
    let links = state.host.team_projects();
    let link = find(&links, share, project)?;
    if link.role != "owner" {
        return Err(Failure::new("teamOwnerOnly", "Only the team's owner can change its repository."));
    }
    let local = state
        .projects
        .get(folder)
        .await
        .ok_or_else(|| Failure::new("projectMissing", "That project isn't in Vix Code any more."))?;
    let missing = || Failure::new("noGitHub", "This folder has no remote repository.");
    let key = host::local_repository(&local.root).ok_or_else(missing)?;
    let hash = host::repository_fingerprint(&key).ok_or_else(missing)?;
    let (backend, account) = state.account()?;
    confirmations.require(Some(confirm::moved_question(&link.name, &key))).await?;
    let relink = json!({"action": "teamLinkProject", "share": share, "project": project, "name": link.name, "repository": hash});
    let answer = match backend::call_confirmed(&state.http, backend, account, relink).await {
        // Only a project linked from a computer that still has its saved record can be linked again. One added from
        // GitHub never had one: the server takes its new address when its repository is chosen again.
        Err(failure) if failure.reason == "project_not_found" => match github_name(&key) {
            Some(name) => {
                let choose = json!({"action": "cloudProjectConfigure", "share": share, "project": project, "repository": name});
                backend::call_confirmed(&state.http, backend, account, choose).await
            }
            None => Err(failure),
        },
        answer => answer,
    };
    answer.map(|_| ()).map_err(said)
}

/// `owner/name` of a repository on github.com.
fn github_name(key: &str) -> Option<&str> {
    key.strip_prefix("github.com/").filter(|name| name.split('/').count() == 2)
}

/// The server's refusals here, in words that say what to do.
fn said(failure: Failure) -> Failure {
    let words = match failure.reason.as_str() {
        "cloud_repository_not_connected" => "This team isn't connected to the GitHub account that has this repository. A GitHub account is connected to one team at a time, so it may be connected to another of yours.",
        "project_not_found" | "cloud_not_enabled" | "cloud_repository_mismatch" => {
            "The team's project can't be moved to this address. Remove it from the team on vixentio.ai and add it again."
        }
        _ => return failure,
    };
    Failure::new(&failure.reason, words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_github_address_names_a_repository_to_choose_again() {
        assert_eq!(github_name("github.com/acme/web"), Some("acme/web"));
        for key in [
            "gitlab.com/acme/web",
            "github.com/acme",
            "github.com/acme/web/more",
            "github.company.com/acme/web",
        ] {
            assert_eq!(github_name(key), None, "{key}");
        }
    }

    #[test]
    fn a_refusal_says_what_to_do_and_keeps_its_reason() {
        for reason in [
            "project_not_found",
            "cloud_not_enabled",
            "cloud_repository_mismatch",
            "cloud_repository_not_connected",
        ] {
            let failure = said(Failure::new(reason, "Vixentio refused the request."));
            assert_eq!(failure.reason, reason);
            assert_ne!(failure.message, "Vixentio refused the request.");
        }
        assert_eq!(said(Failure::new("offline", "No connection.")).message, "No connection.");
    }

    #[test]
    fn a_moved_repository_is_offered_to_the_owner_by_name_alone() {
        let (web, other, twin) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let project = |name: &str, role: &str, ids: Value| json!({"name": name, "role": role, "localProjectIds": ids});
        let mut answer = json!({"projects": [
            project("Web", "owner", json!([])),
            project("web", "editor", json!([])),
            project("api", "owner", json!([other])),
            project("site", "owner", json!([])),
        ]});
        let local = [(web, "github.com/acme/web".to_owned()), (other, "github.com/acme/site".to_owned())];
        offer(&mut answer, &local);
        assert_eq!(
            answer["projects"][0]["moved"],
            json!({"id": web, "repository": "github.com/acme/web"})
        );
        assert_eq!(answer["projects"][1]["moved"], Value::Null, "only the owner may say so");
        assert_eq!(answer["projects"][2]["moved"], Value::Null, "it has its folder");
        assert_eq!(answer["projects"][3]["moved"], Value::Null, "that folder is another team project's");
        // Two that fit: nothing is guessed.
        let mut answer = json!({"projects": [project("web", "owner", json!([]))]});
        offer(
            &mut answer,
            &[(web, "github.com/acme/web".into()), (twin, "gitlab.com/acme/web".into())],
        );
        assert_eq!(answer["projects"][0]["moved"], Value::Null);
    }

    #[test]
    fn a_repository_is_found_by_its_fingerprint_whatever_its_case() {
        let hash = host::repository_fingerprint("git@github.com:acme/web.git").unwrap();
        let list = json!({"repositories": [{"name": "acme/api"}, {"name": "Acme/Web"}]});
        assert_eq!(matching(&list, &hash).as_deref(), Some("Acme/Web"));
        assert_eq!(matching(&json!({"repositories": [{"name": "acme/api"}]}), &hash), None);
        assert_eq!(matching(&json!({}), &hash), None);
    }

    #[test]
    fn only_the_teams_own_projects_are_known() {
        let (share, project) = (Uuid::new_v4(), Uuid::new_v4());
        let links = [TeamProjectLink {
            share,
            project,
            name: "web".into(),
            repository_hash: "a".into(),
            role: "owner".into(),
        }];
        assert!(find(&links, share, project).is_ok());
        assert_eq!(find(&links, project, share).unwrap_err().reason, "projectMissing");
    }
}
