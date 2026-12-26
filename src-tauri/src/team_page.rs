//! Team pages (`docs/team-pages.md`): one HTML file of a lane's copy read to be shared with the person's team, and a page
//! a team shared, or one about to be, shown.
//!
//! The page is whatever an agent or a teammate wrote, so it's shown in the window an HTML file of a change has
//! (`file_preview.rs`), with every lock it has there, from its text alone and never with its scripts. It never enters
//! Vix Code's own window.

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, State, Webview};
use uuid::Uuid;

use crate::base_diff::{allowed, checked_copy, read_bounded};
use crate::failure::Failure;
use crate::terminal::Terminals;

/// The most of a file that's read to be shared. What's sent is smaller (`TEAM_PAGE_BYTES`), once its scripts are out.
const FILE_BYTES: usize = 4 * 1024 * 1024;
/// The most a shared page holds (the server's limit).
const TEAM_PAGE_BYTES: usize = 400_000;

/// The text of an HTML file, as it is now in the copy, under the comparison's own rules (`allowed`, no links, bounded).
fn text(root: &Path, path: &str) -> Result<String, Failure> {
    let page = path
        .rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"));
    if !allowed(path) || !page {
        return Err(Failure::invalid("That isn’t an HTML file of this agent’s copy."));
    }
    checked_copy(root)?;
    let bytes = read_bounded(root, path, FILE_BYTES)?;
    String::from_utf8(bytes).map_err(|_| Failure::invalid("This file’s text can’t be read (it isn’t UTF-8)."))
}

#[tauri::command]
pub(crate) async fn team_page_file(terminals: State<'_, Arc<Terminals>>, thread: Uuid, path: String) -> Result<String, Failure> {
    let root = terminals
        .lane_copy(thread)
        .ok_or_else(|| Failure::invalid("This agent’s copy isn’t here."))?;
    text(&root, &path)
}

fn shown(html: String) -> Result<String, Failure> {
    if html.trim().is_empty() || html.len() > TEAM_PAGE_BYTES {
        return Err(Failure::invalid("That page can’t be shown."));
    }
    Ok(html)
}

/// Shows a page in a window of its own. The title is a teammate's words: one short line, in the window's title alone.
#[tauri::command]
pub(crate) async fn team_page_open(app: AppHandle, webview: Webview, title: String, html: String) -> Result<(), Failure> {
    if webview.label() != "main" {
        return Err(Failure::invalid("That page can’t be shown."));
    }
    crate::file_preview::show_held(app, &title, shown(html)?).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::base_diff::tests::Repo;

    #[test]
    fn only_a_page_within_the_limit_is_shown() {
        assert!(shown("x".repeat(TEAM_PAGE_BYTES)).is_ok());
        for html in ["x".repeat(TEAM_PAGE_BYTES + 1), " \n".into(), String::new()] {
            assert!(shown(html).is_err());
        }
    }

    #[test]
    fn only_an_html_file_of_the_copy_is_read() {
        let repo = Repo::new();
        repo.write("report.html", "<p>Olá".as_bytes());
        repo.write("notes.txt", b"Hello");
        repo.write(".env.html", b"KEY=1");
        repo.write("latin.html", b"<p>Ol\xe1");
        repo.write("large.html", &vec![b' '; FILE_BYTES + 1]);
        assert_eq!(text(&repo.0, "report.html").unwrap(), "<p>Olá");
        for path in [
            "notes.txt",
            "missing.html",
            "../report.html",
            "/etc/a.html",
            ".git/a.html",
            ".env.html",
            "latin.html",
            "large.html",
            "",
        ] {
            assert!(text(&repo.0, path).is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", repo.0.join("link.html")).unwrap();
            assert!(text(&repo.0, "link.html").is_err());
        }
    }
}
