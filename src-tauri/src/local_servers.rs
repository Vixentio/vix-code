//! The web servers running on this computer, for the browser's start page: a list of what answers with a page, so a
//! project's site opens with one click.
//!
//! Reads which of the person's own programs listen, where they were started and their name (`running.rs`), then asks each
//! port once for its front page: this computer only, no redirect followed, no sign-in, short and bounded. Only what
//! answers with a page is listed. Nothing is kept.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::failure::Failure;
use crate::running::{ports_of, processes, shown};

const PORTS: usize = 60;
const ROWS: usize = 24;
const WAIT: Duration = Duration::from_millis(900);
const PAGE_BYTES: usize = 128 * 1024;
const TITLE_CHARS: usize = 120;
/// What publishes a container's ports on this computer; it runs from its own folder, not the project's.
const CONTAINERS: [&str; 2] = ["com.docker", "OrbStack"];
/// Browsers a test drives answer on a port of their own (remote debugging): that's no site of the person's.
const BROWSERS: [&str; 5] = ["Google Chrome", "Chromium", "chrome", "Microsoft Edge", "firefox"];

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalServer {
    port: u16,
    /// The page's own title.
    title: Option<String>,
    /// The project's folder name; None for a container's port.
    folder: Option<String>,
    process: String,
}

/// The project a program was started in: the nearest folder up from it that git keeps, else its own folder. Only inside
/// the person's home, and never their Library, where apps keep their own.
fn project(cwd: &Path, home: &Path) -> Option<String> {
    let inside = cwd.strip_prefix(home).ok()?;
    let first = inside.components().next()?;
    if first.as_os_str() == "Library" {
        return None;
    }
    let root = cwd
        .ancestors()
        .take_while(|folder| *folder != home)
        .find(|folder| folder.join(".git").exists())
        .unwrap_or(cwd);
    Some(shown(&root.file_name()?.to_string_lossy()))
}

/// The words of the page's `<title>`, as text.
fn title(page: &str) -> Option<String> {
    // The same length as `page`: only ASCII letters change.
    let lower = page.to_ascii_lowercase();
    let open = lower.find("<title")?;
    let start = open + lower[open..].find('>')? + 1;
    let end = start + lower[start..].find("</title")?;
    let mut words = page[start..end].split_whitespace().collect::<Vec<_>>().join(" ");
    for (entity, letter) in [
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&middot;", "·"),
        ("&amp;", "&"),
    ] {
        words = words.replace(entity, letter);
    }
    let words: String = words.chars().filter(|c| !c.is_control()).take(TITLE_CHARS).collect();
    (!words.is_empty()).then_some(words)
}

/// Whether the port answers with a page, and its title. A front page that sends elsewhere counts; it isn't followed.
async fn page(http: &reqwest::Client, port: u16) -> Option<Option<String>> {
    let mut answer = http
        .get(format!("http://localhost:{port}/"))
        .header("Accept", "text/html")
        .send()
        .await
        .ok()?;
    if answer.status().is_redirection() {
        return Some(None);
    }
    let html = answer
        .headers()
        .get("content-type")
        .and_then(|kind| kind.to_str().ok())
        .is_some_and(|kind| kind.to_ascii_lowercase().starts_with("text/html"));
    if !html || !answer.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = answer.chunk().await {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > PAGE_BYTES {
            break;
        }
    }
    Some(title(&String::from_utf8_lossy(&bytes)))
}

/// Asks every port at once; rows by port.
async fn answering(found: BTreeMap<u16, (Option<String>, String)>) -> Vec<LocalServer> {
    let Ok(http) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(WAIT)
        .build()
    else {
        return Vec::new();
    };
    let mut asked = tokio::task::JoinSet::new();
    for (port, (folder, process)) in found.into_iter().take(PORTS) {
        let http = http.clone();
        asked.spawn(async move {
            page(&http, port).await.map(|title| LocalServer {
                port,
                title,
                folder,
                process,
            })
        });
    }
    let mut rows: Vec<LocalServer> = asked.join_all().await.into_iter().flatten().collect();
    rows.sort_by_key(|row| row.port);
    rows.truncate(ROWS);
    rows
}

#[tauri::command]
pub(crate) async fn local_servers() -> Result<Vec<LocalServer>, Failure> {
    let Some(home) = std::env::var_os("HOME")
        .map(PathBuf::from)
        .and_then(|home| dunce::canonicalize(home).ok())
    else {
        return Ok(Vec::new());
    };
    let me = std::process::id() as i32;
    let known: Vec<(i32, Option<String>, String)> = processes()
        .await
        .into_iter()
        .filter(|process| process.pid != me && !BROWSERS.iter().any(|name| process.name.starts_with(name)))
        .filter_map(|process| {
            if CONTAINERS.iter().any(|name| process.name.starts_with(name)) {
                return Some((process.pid, None, "Docker".to_string()));
            }
            let folder = project(process.cwd.as_ref()?, &home)?;
            Some((process.pid, Some(folder), shown(&process.name)))
        })
        .collect();
    let ports = ports_of(&known.iter().map(|(pid, ..)| *pid).collect::<Vec<_>>()).await;
    let mut found = BTreeMap::new();
    for (pid, folder, process) in known {
        for port in ports.get(&pid).into_iter().flatten() {
            found.entry(*port).or_insert_with(|| (folder.clone(), process.clone()));
        }
    }
    Ok(answering(found).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{http_server_with, Reply};

    #[test]
    fn a_title_is_read_as_text() {
        assert_eq!(
            title("<html><TITLE data-x>\n Acme &amp;\n Co </TITLE>").as_deref(),
            Some("Acme & Co")
        );
        assert_eq!(title("<title></title>"), None);
        assert_eq!(title("<title>never closed"), None);
        assert_eq!(title("İ<title>İstanbul</title>").as_deref(), Some("İstanbul"));
        assert_eq!(title("no title"), None);
    }

    #[test]
    fn a_project_is_named_by_its_repository_and_apps_own_folders_are_left_out() {
        let home = dunce::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("vix-servers-{}", uuid::Uuid::new_v4()));
        let app = home.join("Coding/acme/packages/web");
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(home.join("Coding/acme/.git")).unwrap();
        std::fs::create_dir_all(home.join("notes")).unwrap();
        assert_eq!(project(&app, &home).as_deref(), Some("acme"));
        assert_eq!(project(&home.join("notes"), &home).as_deref(), Some("notes"));
        for other in [home.clone(), home.join("Library/Containers/x"), PathBuf::from("/")] {
            assert_eq!(project(&other, &home), None, "{}", other.display());
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[tokio::test]
    async fn only_what_answers_with_a_page_is_listed() {
        let port = |url: &str| url.rsplit(':').next().unwrap().parse::<u16>().unwrap();
        let answers = |status: u16, kind: &'static str, body: &'static str| {
            http_server_with(move |_| Reply {
                status,
                content_type: kind,
                body: body.into(),
                ..Default::default()
            })
        };
        let site = answers(200, "text/html; charset=utf-8", "<title>Acme</title>").await;
        let api = answers(200, "application/json", "{}").await;
        let missing = answers(404, "text/html", "<title>Not found</title>").await;
        let moved = answers(307, "text/plain", "").await;
        let found = [&site, &api, &missing, &moved]
            .iter()
            .map(|server| (port(&server.url), (Some("acme".to_string()), "node".to_string())))
            .collect();
        let mut rows: Vec<(u16, Option<String>)> = answering(found).await.into_iter().map(|row| (row.port, row.title)).collect();
        rows.sort();
        let mut wanted = vec![(port(&site.url), Some("Acme".to_string())), (port(&moved.url), None)];
        wanted.sort();
        assert_eq!(rows, wanted);
    }
}
