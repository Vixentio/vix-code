//! What Vix Code did with each request, step by step: how it was planned, when each agent started, waited, ended or
//! failed, and how the finished work came together. Kept on this computer (`runs.log`, bounded) so a request that got stuck
//! can still be explained after a restart, and shown in Export diagnostics.
//!
//! A line holds a time, eight characters of a random id, fixed words and numbers. There is nowhere in it for a request's
//! words, a name or a path.

use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::State;
use uuid::Uuid;

use crate::diagnostics::{format_utc, now_unix_secs, sanitize_error_code};
use crate::failure::Failure;

/// A few dozen requests' worth. The file is written again once it holds twice this.
const LINES: usize = 400;
const LINE_CHARS: usize = 240;

/// One step of a request. `stage`, `outcome` and `code` are words of the window's own fixed lists.
#[derive(Debug, Deserialize)]
#[serde(tag = "step", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RunNote {
    /// The planner's answer, or that there was none.
    Plan {
        /// The request's own random id.
        request: Uuid,
        /// `here`, `server` or `none`.
        source: String,
        /// `one`, `several`, `unclear`, `refused` or `failed`.
        outcome: String,
        code: Option<String>,
        agents: Option<u8>,
        /// How many of them wait for another.
        waits: Option<u8>,
        seconds: Option<u32>,
        plan_first: Option<bool>,
    },
    /// Where one agent of the request stands.
    Lane {
        request: Uuid,
        /// Which of the request's agents, from 0.
        lane: u8,
        stage: String,
        code: Option<String>,
        /// The agent it waits for.
        waits_for: Option<u8>,
    },
}

impl RunNote {
    /// The line it makes, or nothing when a word isn't a plain code word.
    fn line(&self) -> Option<String> {
        let word = |text: &str| sanitize_error_code(text);
        let (request, mut line, code) = match self {
            RunNote::Plan {
                request,
                source,
                outcome,
                code,
                agents,
                waits,
                seconds,
                plan_first,
            } => {
                let mut line = format!("plan {} {}", word(source)?, word(outcome)?);
                if let Some(agents) = agents {
                    line.push_str(&format!(", agents {agents}, waiting {}", waits.unwrap_or(0)));
                }
                if let Some(seconds) = seconds {
                    line.push_str(&format!(", {seconds} s"));
                }
                if *plan_first == Some(true) {
                    line.push_str(", plan asked for");
                }
                (request, line, code)
            }
            RunNote::Lane {
                request,
                lane,
                stage,
                code,
                waits_for,
            } => {
                let mut line = format!("agent {} {}", u16::from(*lane) + 1, word(stage)?);
                if let Some(other) = waits_for {
                    line.push_str(&format!(", waits for agent {}", u16::from(*other) + 1));
                }
                (request, line, code)
            }
        };
        if let Some(code) = code {
            line.push_str(&format!(", {}", word(code)?));
        }
        Some(stamped(now_unix_secs(), *request, &line))
    }
}

pub(crate) fn stamped(at: u64, id: Uuid, text: &str) -> String {
    format!("{}  {}  {text}", format_utc(at), &id.simple().to_string()[..8])
}

pub struct RunLog {
    path: PathBuf,
    kept: Mutex<Kept>,
}

struct Kept {
    lines: VecDeque<String>,
    /// Lines in the file, some of them older than what is kept.
    written: usize,
}

impl RunLog {
    pub fn new(path: PathBuf) -> Self {
        let text = std::fs::read(&path).unwrap_or_default();
        let text = String::from_utf8_lossy(&text);
        let lines: Vec<&str> = text.lines().filter(|line| own(line)).collect();
        let written = text.lines().count();
        let lines = lines[lines.len().saturating_sub(LINES)..]
            .iter()
            .map(|line| line.to_string())
            .collect();
        RunLog {
            path,
            kept: Mutex::new(Kept { lines, written }),
        }
    }

    /// Adds a line; a file that can't be written keeps it in memory only.
    pub(crate) fn add(&self, line: String) {
        let Ok(mut kept) = self.kept.lock() else { return };
        if !own(&line) {
            return;
        }
        if kept.lines.len() >= LINES {
            kept.lines.pop_front();
        }
        kept.lines.push_back(line);
        if kept.written >= 2 * LINES {
            let whole: String = kept.lines.iter().map(|line| format!("{line}\n")).collect();
            if crate::restore::write_atomically(&self.path, whole.as_bytes()).is_ok() {
                kept.written = kept.lines.len();
            }
            return;
        }
        let mut options = std::fs::OpenOptions::new();
        options.append(true).create(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let line = format!("{}\n", kept.lines.back().map(String::as_str).unwrap_or_default());
        if options
            .open(&self.path)
            .and_then(|mut file| file.write_all(line.as_bytes()))
            .is_ok()
        {
            kept.written += 1;
        }
    }

    pub(crate) fn lines(&self) -> Vec<String> {
        self.kept
            .lock()
            .map(|kept| kept.lines.iter().cloned().collect())
            .unwrap_or_default()
    }
}

/// A line this file writes: plain characters, and short. Anything else in the file is left out.
fn own(line: &str) -> bool {
    !line.is_empty() && line.len() <= LINE_CHARS && line.bytes().all(|b| (b' '..=b'~').contains(&b)) && !line.contains(['/', '@'])
}

/// Notes a step of a request; it is never sent anywhere.
#[tauri::command]
pub async fn request_note(log: State<'_, RunLog>, note: RunNote) -> Result<(), Failure> {
    if let Some(line) = note.line() {
        log.add(line);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const REQUEST: &str = "1a2b3c4d-0000-4000-8000-000000000001";

    fn line(value: Value) -> Option<String> {
        let line = serde_json::from_value::<RunNote>(value).ok()?.line()?;
        // What follows the time, which isn't this test's.
        Some(line[22..].to_string())
    }

    #[test]
    fn a_step_is_fixed_words_and_numbers() {
        assert_eq!(
            line(json!({"step": "plan", "request": REQUEST, "source": "here", "outcome": "several", "agents": 6, "waits": 5, "seconds": 7, "planFirst": true})).unwrap(),
            "1a2b3c4d  plan here several, agents 6, waiting 5, 7 s, plan asked for"
        );
        assert_eq!(
            line(json!({"step": "plan", "request": REQUEST, "source": "here", "outcome": "refused", "code": "tooManyAgents"})).unwrap(),
            "1a2b3c4d  plan here refused, tooManyAgents"
        );
        assert_eq!(
            line(json!({"step": "lane", "request": REQUEST, "lane": 1, "stage": "waiting", "waitsFor": 0})).unwrap(),
            "1a2b3c4d  agent 2 waiting, waits for agent 1"
        );
        for words in [
            json!({"stage": "Rewrite the payroll"}),
            json!({"code": "/Users/ada/shop"}),
            json!({"code": "ghp_123456"}),
            json!({"request": "shop"}),
            json!({"lane": "Guests"}),
        ] {
            let mut note = json!({"step": "lane", "request": REQUEST, "lane": 0, "stage": "failed"});
            note.as_object_mut().unwrap().extend(words.as_object().unwrap().clone());
            assert_eq!(line(note), None, "should refuse {words}");
        }
    }

    #[test]
    fn the_steps_are_there_after_a_restart_bounded_and_nothing_else_in_the_file_is_shown() {
        let folder = std::env::temp_dir().join(format!("vix-run-log-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("runs.log");
        std::fs::write(
            &path,
            "2026-12-25T10:00:00Z  1a2b3c4d  agent 1 done\n/Users/ada/shop\nmail ada@example.test\n",
        )
        .unwrap();
        let log = RunLog::new(path.clone());
        assert_eq!(log.lines(), ["2026-12-25T10:00:00Z  1a2b3c4d  agent 1 done"]);
        for index in 0..(3 * LINES) {
            log.add(format!("line {index}"));
        }
        let expected: Vec<String> = (2 * LINES..3 * LINES).map(|index| format!("line {index}")).collect();
        assert_eq!(log.lines(), expected);
        assert_eq!(RunLog::new(path.clone()).lines(), expected);
        assert!(std::fs::read_to_string(&path).unwrap().lines().count() <= 2 * LINES);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
