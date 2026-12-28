//! Permanently Remove Project Data (the sidebar's and Settings' own action, beside Remove Project): everything Vix Code
//! keeps on this computer for one project goes for good: its agents' copies with the changes in them, its conversations,
//! terminals, variables and settings. Nothing in the project's own folder is read or written, no repository is reached,
//! and what a team has of it (its requests, the runs this computer did for others) stays the team's.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::commands::AppState;
use crate::engine::Session;
use crate::failure::Failure;
use crate::projects::Projects;
use crate::workspaces::Workspaces;

/// The project is taken out first, so nothing of it starts meanwhile, and forgotten last: what can't be deleted now
/// leaves it among the removed projects, where the person can try again.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn projects_erase(
    app: AppHandle,
    state: State<'_, AppState>,
    terminals: State<'_, Arc<crate::terminal::Terminals>>,
    variables: State<'_, Arc<crate::personal_env::PersonalEnv>>,
    attachments: State<'_, Arc<crate::attachments::Store>>,
    workspaces: State<'_, Arc<Workspaces>>,
    requests: State<'_, Arc<crate::restore::Requests>>,
    id: Uuid,
) -> Result<(), Failure> {
    // The agents' copies are the engine's to delete: without it nothing goes.
    let session = state.engine.session().await?;
    state.projects.remove(id).await?;
    let mut threads = erase_lanes(&session, &state.projects, &workspaces, id).await?;
    crate::commands::take_out(&state, &terminals, &variables, id).await?;
    // Conversations whose copies went before this have what was kept of them here too.
    threads.extend(requests.forget_project(id)?);
    for &thread in &threads {
        terminals.forget_lane(thread);
        attachments.forget_thread(thread);
        workspaces.forget_lane(thread);
        workspaces.forget_patch(thread);
        crate::browser_tabs::leave(&app, thread, None).await;
        crate::browser::close_unseen(&app, Some(thread));
    }
    crate::teardown::forget(workspaces.archive(), &threads);
    terminals.forget_project(id);
    crate::personal_env::project_erased(&state, &variables, id).await?;
    let environment = state.backend.as_ref().map(|b| b.environment.word()).unwrap_or("unconfigured");
    let data = app.path().app_data_dir().map_err(|_| left_over())?;
    let folder = engine_folder(&data.join("Engine").join(environment), id);
    tauri::async_runtime::spawn_blocking(move || erase_folder(&folder))
        .await
        .map_err(|_| left_over())??;
    state.projects.erase(id)
}

fn left_over() -> Failure {
    Failure::new("storage", "Some of its files couldn't be deleted. Try again.")
}

/// Every lane the engine has for the project, with its copy and task folder: the lanes that went.
async fn erase_lanes(session: &Session, registry: &Projects, workspaces: &Workspaces, project: Uuid) -> Result<Vec<Uuid>, Failure> {
    let listed = session.restoring("thread.list", json!({}), Some(Duration::from_secs(30))).await?;
    let project = project.to_string();
    let lanes: Vec<Uuid> = listed["lanes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|lane| {
            lane.pointer("/project/id")
                .and_then(|id| id.as_str())
                .is_some_and(|id| id.eq_ignore_ascii_case(&project))
        })
        .filter_map(|lane| lane["thread"].as_str().and_then(|id| Uuid::parse_str(id).ok()))
        .collect();
    for &thread in &lanes {
        match crate::workspaces::archive_when_stopped(session, registry, workspaces, thread).await {
            Err(failure) if failure.reason != "threadNotFound" => return Err(failure),
            _ => {}
        }
    }
    Ok(lanes)
}

/// The engine's own folder for a project (`SidecarOptions.data`), which names it in capitals.
fn engine_folder(engine: &Path, project: Uuid) -> PathBuf {
    engine.join("Projects").join(project.to_string().to_uppercase())
}

fn erase_folder(folder: &Path) -> Result<(), Failure> {
    match std::fs::remove_dir_all(folder) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(left_over()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rpc::{result_line, Connection};
    use serde_json::Value;
    use std::sync::Mutex;
    use tokio::io::{duplex, split, AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[tokio::test]
    async fn only_that_projects_lanes_go_and_the_one_the_engine_lost_doesnt_hold_the_rest() {
        let base = std::env::temp_dir().join(format!("vix-erase-{}", Uuid::new_v4()));
        let (project, first, second, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let lane = |thread: Uuid, project: Uuid| json!({ "thread": thread, "project": { "id": project, "name": "acme" } });
        let list = json!({ "lanes": [lane(first, project), lane(other, Uuid::new_v4()), lane(second, project)] });
        let (client, server) = duplex(65536);
        let (reader, writer) = split(client);
        let connection = Connection::new(reader, writer, Arc::new(|_, _| {}));
        let (input, mut output) = split(server);
        let sent = Arc::new(Mutex::new(vec![]));
        let log = sent.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(input).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let answer = if request["method"] == "thread.list" {
                    result_line(&request["id"], list.clone()).unwrap()
                } else if request["params"]["thread"] == json!(first) {
                    let error = json!({ "code": -32000, "message": "Gone.", "data": { "reason": "threadNotFound" } });
                    format!("{}\n", json!({ "jsonrpc": "2.0", "id": request["id"], "error": error }))
                } else {
                    result_line(&request["id"], json!({ "ok": true })).unwrap()
                };
                log.lock().unwrap().push(request);
                output.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let session = Session::new(connection, &json!({ "capabilities": ["restoreV1"] }), Default::default());
        let registry = Projects::load(base.join("settings.json"));
        let gone = erase_lanes(&session, &registry, &Workspaces::new(base.join("Archives")), project)
            .await
            .unwrap();
        assert_eq!(gone, [first, second]);
        let sent = sent.lock().unwrap();
        let archived: Vec<&Value> = sent
            .iter()
            .filter(|r| r["method"] == "thread.archive")
            .map(|r| &r["params"]["thread"])
            .collect();
        assert_eq!(archived, [&json!(first), &json!(second)]);
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn the_engines_folder_of_that_project_goes_and_nothing_a_link_in_it_leads_to() {
        let base = std::env::temp_dir().join(format!("vix-erase-{}", Uuid::new_v4()));
        let (project, other) = (Uuid::new_v4(), Uuid::new_v4());
        let own = base.join("own");
        std::fs::create_dir_all(own.join("src")).unwrap();
        std::fs::write(own.join("src/a.txt"), "mine").unwrap();
        let (folder, beside) = (engine_folder(&base, project), engine_folder(&base, other));
        for path in [&folder, &beside] {
            std::fs::create_dir_all(path.join("Agents")).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&own, folder.join("Agents/link")).unwrap();
        erase_folder(&folder).unwrap();
        erase_folder(&folder).unwrap();
        assert!(!folder.exists() && beside.join("Agents").is_dir());
        assert_eq!(std::fs::read_to_string(own.join("src/a.txt")).unwrap(), "mine");
        let _ = std::fs::remove_dir_all(base);
    }
}
