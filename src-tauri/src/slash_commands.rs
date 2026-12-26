//! The composer's `/`: project and personal commands and skills for the active agent.
//!
//! - **Only registered projects, lane copies, and strict agent personal folders.** The webview names a project id or
//!   thread id (never a path) and an agent id; `slash_command_read` takes an opaque id from the last list.
//! - **No symlink escapes.** Every directory step and file entry rejects symbolic links (`symlink_metadata`), canonical
//!   paths stay inside the scanned root, and opens on Unix pass `O_NOFOLLOW`.
//! - **Bounded and text-only.** Bounded depth (`MAX_DEPTH`), entry visits (`MAX_DIR_ENTRIES`), item count
//!   (`MAX_PER_SCOPE`), header read during listing (`MAX_HEADER_BYTES`) and body read when chosen (`MAX_BODY_BYTES`).
//!   Binary files (NUL bytes or invalid UTF-8) are skipped.
//! - **Personal folders read names and descriptions only until chosen.** For Claude Code, only `~/.claude/commands` and
//!   `~/.claude/skills` are ever touched; nothing else under `~/.claude` (or `~/.codex`, `~/.gemini`) is read or listed.
//! - **Never executes shell lines.** Commands containing `!` shell triggers are flagged (`has_shell`) so the UI warns
//!   the person plainly.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

use crate::{commands::AppState, failure::Failure, terminal::Terminals};

const MAX_DEPTH: usize = 6;
const MAX_DIR_ENTRIES: usize = 5_000;
const MAX_PER_SCOPE: usize = 500;
const MAX_FILE_BYTES: u64 = 1_024 * 1_024;
const MAX_HEADER_BYTES: usize = 4_096;
const MAX_BODY_BYTES: usize = 65_536;
const MAX_NAME_CHARS: usize = 120;
const MAX_DESC_CHARS: usize = 240;
const MAX_HINT_CHARS: usize = 120;
const MAX_INDEX_GROUPS: usize = 64;

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SlashTarget {
    Project { project: Uuid },
    Lane { thread: Uuid },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SlashSource {
    Project,
    User,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SlashKind {
    Command,
    Skill,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommandItem {
    pub id: String,
    pub name: String,
    pub description: String,
    pub argument_hint: Option<String>,
    pub source: SlashSource,
    pub kind: SlashKind,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommandList {
    pub items: Vec<SlashCommandItem>,
    pub truncated: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlashCommandBody {
    pub id: String,
    pub body: String,
    pub has_shell: bool,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Agent {
    ClaudeCode,
    Codex,
    Gemini,
    OpenCode,
}

impl Agent {
    fn parse(word: &str) -> Option<Self> {
        match word {
            "claudeCode" | "claude-code" => Some(Self::ClaudeCode),
            "codex" => Some(Self::Codex),
            "gemini" | "gemini-cli" => Some(Self::Gemini),
            "opencode" => Some(Self::OpenCode),
            _ => None,
        }
    }

    fn project_specs(self) -> &'static [ScanSpec] {
        match self {
            Self::ClaudeCode => &[
                ScanSpec {
                    rel: &[".claude", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".claude", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::Codex => &[
                ScanSpec {
                    rel: &[".agents", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".codex", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::Gemini => &[
                ScanSpec {
                    rel: &[".gemini", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::GeminiToml,
                },
                ScanSpec {
                    rel: &[".gemini", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::OpenCode => &[
                ScanSpec {
                    rel: &[".opencode", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".opencode", "command"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".opencode", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".opencode", "skill"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".agents", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
        }
    }

    fn user_specs(self) -> &'static [ScanSpec] {
        match self {
            Self::ClaudeCode => &[
                ScanSpec {
                    rel: &[".claude", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".claude", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::Codex => &[
                ScanSpec {
                    rel: &[".agents", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".codex", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::Gemini => &[
                ScanSpec {
                    rel: &[".gemini", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::GeminiToml,
                },
                ScanSpec {
                    rel: &[".gemini", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
            Self::OpenCode => &[
                ScanSpec {
                    rel: &[".config", "opencode", "commands"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".config", "opencode", "command"],
                    kind: SlashKind::Command,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".config", "opencode", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".config", "opencode", "skill"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
                ScanSpec {
                    rel: &[".agents", "skills"],
                    kind: SlashKind::Skill,
                    format: FileFormat::Markdown,
                },
            ],
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FileFormat {
    Markdown,
    GeminiToml,
}

#[derive(Clone, Copy, Debug)]
struct ScanSpec {
    rel: &'static [&'static str],
    kind: SlashKind,
    format: FileFormat,
}

#[derive(Clone, Debug)]
struct IndexedCommand {
    /// Canonical root of the specific commands/skills directory (never the whole home or parent).
    root: PathBuf,
    /// Relative components from `root` to the file; validated again on every read.
    rel: Vec<String>,
    format: FileFormat,
}

#[derive(Default)]
struct IndexState {
    entries: HashMap<String, IndexedCommand>,
    groups: HashMap<String, Vec<String>>,
    order: VecDeque<String>,
}

/// Maps opaque command ids returned by `slash_commands_list` back to their validated file locations for
/// `slash_command_read`. Bounded in memory; the webview never sees or supplies a filesystem path.
pub struct SlashIndex {
    state: Mutex<IndexState>,
}

impl Default for SlashIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl SlashIndex {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(IndexState::default()),
        }
    }

    fn replace_group(&self, group: String, records: Vec<(String, IndexedCommand)>) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = state.groups.remove(&group) {
            for id in old {
                state.entries.remove(&id);
            }
            state.order.retain(|k| k != &group);
        }
        while state.groups.len() >= MAX_INDEX_GROUPS {
            let Some(evict) = state.order.pop_front() else { break };
            if let Some(old) = state.groups.remove(&evict) {
                for id in old {
                    state.entries.remove(&id);
                }
            }
        }
        let mut ids = Vec::with_capacity(records.len());
        for (id, entry) in records {
            ids.push(id.clone());
            state.entries.insert(id, entry);
        }
        state.order.push_back(group.clone());
        state.groups.insert(group, ids);
    }

    fn get(&self, id: &str) -> Option<IndexedCommand> {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.entries.get(id).cloned()
    }
}

fn command_missing() -> Failure {
    Failure::new("commandMissing", "That command isn’t available any more.")
}

fn command_unreadable() -> Failure {
    Failure::new("commandUnreadable", "Couldn’t read that command file.")
}

fn copy_unavailable() -> Failure {
    Failure::new("copyUnavailable", "This agent’s copy isn’t available.")
}

fn project_missing() -> Failure {
    Failure::new("projectMissing", "That project isn’t in Vix Code any more.")
}

/// Canonicalizes `dir` and verifies it is still a real directory at the same canonical path (matching `lane_files.rs`).
fn checked_dir(dir: &Path) -> Option<PathBuf> {
    let canonical = dunce::canonicalize(dir).ok()?;
    let expected = dunce::canonicalize(dir).ok()?;
    (canonical == expected && canonical.is_dir() && dir == canonical).then_some(canonical)
}

/// Resolves the current user's home directory without touching any files inside it.
fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let raw = std::env::var_os("USERPROFILE")?;
    #[cfg(not(windows))]
    let raw = std::env::var_os("HOME")?;
    let path = PathBuf::from(raw);
    let canonical = dunce::canonicalize(&path).ok()?;
    canonical.is_dir().then_some(canonical)
}

/// Walks down `rel` from `base_canonical`, rejecting any symlink component along the way and ensuring the final
/// canonical path stays inside `base_canonical`. Never lists any parent folder.
fn safe_subdir(base_canonical: &Path, rel: &[&str]) -> Option<PathBuf> {
    let mut cur = base_canonical.to_path_buf();
    for part in rel {
        if part.is_empty() || *part == "." || *part == ".." || part.contains('/') || part.contains('\\') {
            return None;
        }
        cur.push(part);
        let meta = fs::symlink_metadata(&cur).ok()?;
        if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
            return None;
        }
    }
    let canonical = dunce::canonicalize(&cur).ok()?;
    (canonical.starts_with(base_canonical) && canonical.is_dir()).then_some(canonical)
}

/// Opens a regular file without following a symlink on the final component (Unix `O_NOFOLLOW`), and re-verifies the
/// opened handle is a regular file within `MAX_FILE_BYTES`.
fn open_regular_no_follow(path: &Path) -> Option<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    #[cfg(not(unix))]
    {
        if fs::symlink_metadata(path).ok()?.file_type().is_symlink() {
            return None;
        }
    }
    let file = opts.open(path).ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.len() <= MAX_FILE_BYTES).then_some(file)
}

/// Reads up to `limit` bytes as valid UTF-8 text (no NUL bytes). When `allow_prefix` is true and the read stops right
/// inside a multi-byte UTF-8 sequence, trims the incomplete trailing bytes so header reads never fail on boundary cuts.
fn read_text_bounded(path: &Path, limit: usize, allow_prefix: bool) -> Option<(String, bool)> {
    let file = open_regular_no_follow(path)?;
    let mut bytes = Vec::with_capacity(limit.min(8192));
    file.take(limit as u64 + 1).read_to_end(&mut bytes).ok()?;
    let truncated = bytes.len() > limit;
    if truncated {
        bytes.truncate(limit);
    }
    if bytes.contains(&0) {
        return None;
    }
    let text = match String::from_utf8(bytes) {
        Ok(s) => s,
        Err(err) if allow_prefix && truncated => {
            let valid_up_to = err.utf8_error().valid_up_to();
            let mut raw = err.into_bytes();
            // Only forgive an incomplete multi-byte character at the very end of the truncated prefix.
            if raw.len().saturating_sub(valid_up_to) > 4 {
                return None;
            }
            raw.truncate(valid_up_to);
            String::from_utf8(raw).ok()?
        }
        Err(_) => return None,
    };
    Some((text, truncated))
}

fn clean_inline(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut space = false;
    let mut count = 0usize;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !out.is_empty() {
                space = true;
            }
            continue;
        }
        if space {
            if count + 1 >= max_chars {
                break;
            }
            out.push(' ');
            count += 1;
            space = false;
        }
        if count >= max_chars {
            break;
        }
        out.push(ch);
        count += 1;
    }
    out
}

fn valid_command_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('/');
    if trimmed.is_empty() || trimmed.chars().count() > MAX_NAME_CHARS {
        return None;
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '/' || c == '\\')
    {
        return None;
    }
    Some(trimmed.to_owned())
}

#[derive(Default, Debug, PartialEq, Eq)]
struct Frontmatter {
    name: Option<String>,
    description: Option<String>,
    argument_hint: Option<String>,
    user_invocable: Option<bool>,
}

fn unquote_yaml(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        let inner = &s[1..s.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push(' '),
                    Some('t') => out.push(' '),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => out.push(other),
                    None => break,
                }
            } else {
                out.push(c);
            }
        }
        return out;
    }
    if s.len() >= 2 && s.starts_with('\'') && s.ends_with('\'') {
        return s[1..s.len() - 1].replace("''", "'");
    }
    s.to_owned()
}

/// Splits optional leading YAML frontmatter (`---` ... `---`) from Markdown content.
fn split_frontmatter(raw: &str) -> (Frontmatter, &str) {
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let Some(after_open) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else {
        return (Frontmatter::default(), text);
    };

    // Find the closing `---` or `...` on its own line.
    let mut offset = 0usize;
    let mut close: Option<(usize, usize)> = None;
    for line in after_open.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\r', '\n']);
        if bare == "---" || bare == "..." {
            close = Some((offset, offset + line.len()));
            break;
        }
        offset += line.len();
    }
    // Also handle a closing fence at EOF without a trailing newline.
    if close.is_none() {
        let tail = &after_open[offset..];
        let bare = tail.trim_end_matches(['\r', '\n']);
        if bare == "---" || bare == "..." {
            close = Some((offset, after_open.len()));
        }
    }
    let Some((yaml_end, body_start)) = close else {
        return (Frontmatter::default(), text);
    };
    let yaml = &after_open[..yaml_end];
    let body = &after_open[body_start..];
    let mut fm = Frontmatter::default();
    let lines: Vec<&str> = yaml.lines().collect();
    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || line.starts_with(' ') || line.starts_with('\t') {
            i += 1;
            continue;
        }
        let Some((key, rest)) = trimmed.split_once(':') else {
            i += 1;
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let val_raw = rest.trim();
        let val = if matches!(val_raw, "|" | ">" | "|-" | ">-" | "|+" | ">+") {
            let mut block = Vec::new();
            i += 1;
            while i < lines.len() {
                let next = lines[i];
                if next.starts_with(' ') || next.starts_with('\t') {
                    block.push(next.trim());
                    i += 1;
                } else if next.trim().is_empty() {
                    i += 1;
                } else {
                    break;
                }
            }
            block.join(" ")
        } else {
            i += 1;
            unquote_yaml(val_raw)
        };
        match key.as_str() {
            "name" => {
                if let Some(name) = valid_command_name(&val) {
                    fm.name = Some(name);
                }
            }
            "description" => {
                let desc = clean_inline(&val, MAX_DESC_CHARS);
                if !desc.is_empty() {
                    fm.description = Some(desc);
                }
            }
            "argument-hint" | "argument_hint" => {
                let hint = clean_inline(&val, MAX_HINT_CHARS);
                if !hint.is_empty() {
                    fm.argument_hint = Some(hint);
                }
            }
            "user-invocable" | "user_invocable" => match val.trim().to_ascii_lowercase().as_str() {
                "false" | "no" => fm.user_invocable = Some(false),
                "true" | "yes" => fm.user_invocable = Some(true),
                _ => {}
            },
            _ => {}
        }
    }
    (fm, body)
}

/// First meaningful one-line summary of a Markdown body when frontmatter omits `description`.
fn first_line_description(body: &str) -> String {
    let mut in_fence = false;
    for raw in body.lines() {
        let trimmed = raw.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() || trimmed == "---" {
            continue;
        }
        let stripped = trimmed.trim_start_matches('#').trim_start_matches(['>', '-', '*', ' ']).trim();
        let line = clean_inline(stripped, MAX_DESC_CHARS);
        if !line.is_empty() {
            return line;
        }
    }
    String::new()
}

/// Minimal top-level TOML string extractor for Gemini CLI `.toml` command files (`description` and `prompt`).
/// Supports basic strings `"..."`, multiline basic `"""..."""`, literal `'...'`, and multiline literal `'''...'''`.
fn parse_gemini_toml_strings(input: &str) -> (Option<String>, Option<String>) {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut pos = 0usize;
    let mut description = None;
    let mut prompt = None;

    // Strip optional UTF-8 BOM.
    if input.starts_with('\u{feff}') {
        pos = '\u{feff}'.len_utf8();
    }

    let mut in_top_level = true;
    while pos < len {
        // Skip whitespace and comments.
        while pos < len && matches!(bytes[pos], b' ' | b'\t' | b'\r' | b'\n') {
            pos += 1;
        }
        if pos >= len {
            break;
        }
        if bytes[pos] == b'#' {
            while pos < len && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        if bytes[pos] == b'[' {
            // Table header: stop capturing top-level keys.
            in_top_level = false;
            while pos < len && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        // Read bare key.
        let key_start = pos;
        while pos < len && (bytes[pos].is_ascii_alphanumeric() || matches!(bytes[pos], b'_' | b'-')) {
            pos += 1;
        }
        let key = &input[key_start..pos];
        while pos < len && matches!(bytes[pos], b' ' | b'\t') {
            pos += 1;
        }
        if key.is_empty() || pos >= len || bytes[pos] != b'=' {
            while pos < len && bytes[pos] != b'\n' {
                pos += 1;
            }
            continue;
        }
        pos += 1; // '='
        while pos < len && matches!(bytes[pos], b' ' | b'\t') {
            pos += 1;
        }
        if pos >= len {
            break;
        }
        let value = match bytes[pos] {
            b'"' => parse_toml_basic_string(input, &mut pos),
            b'\'' => parse_toml_literal_string(input, &mut pos),
            _ => {
                while pos < len && bytes[pos] != b'\n' {
                    pos += 1;
                }
                None
            }
        };
        if in_top_level {
            if let Some(val) = value {
                match key {
                    "description" if description.is_none() => description = Some(val),
                    "prompt" if prompt.is_none() => prompt = Some(val),
                    _ => {}
                }
            }
        }
    }
    (description, prompt)
}

fn parse_toml_basic_string(input: &str, pos: &mut usize) -> Option<String> {
    let rest = &input[*pos..];
    let multiline = rest.starts_with("\"\"\"");
    *pos += if multiline { 3 } else { 1 };
    if multiline {
        if input[*pos..].starts_with("\r\n") {
            *pos += 2;
        } else if input[*pos..].starts_with('\n') {
            *pos += 1;
        }
    }
    let mut out = String::new();
    let bytes = input.as_bytes();
    while *pos < bytes.len() {
        if multiline && input[*pos..].starts_with("\"\"\"") {
            *pos += 3;
            return Some(out);
        }
        let b = bytes[*pos];
        if !multiline && b == b'"' {
            *pos += 1;
            return Some(out);
        }
        if !multiline && (b == b'\n' || b == b'\r') {
            return None;
        }
        if b == b'\\' {
            *pos += 1;
            if *pos >= bytes.len() {
                return None;
            }
            match bytes[*pos] {
                b'n' => {
                    out.push('\n');
                    *pos += 1;
                }
                b'r' => {
                    out.push('\r');
                    *pos += 1;
                }
                b't' => {
                    out.push('\t');
                    *pos += 1;
                }
                b'"' => {
                    out.push('"');
                    *pos += 1;
                }
                b'\\' => {
                    out.push('\\');
                    *pos += 1;
                }
                b'b' => {
                    out.push('\u{0008}');
                    *pos += 1;
                }
                b'f' => {
                    out.push('\u{000C}');
                    *pos += 1;
                }
                b'u' | b'U' => {
                    let count = if bytes[*pos] == b'u' { 4 } else { 8 };
                    *pos += 1;
                    let hex = input.get(*pos..*pos + count)?;
                    let code = u32::from_str_radix(hex, 16).ok()?;
                    out.push(char::from_u32(code)?);
                    *pos += count;
                }
                b' ' | b'\t' | b'\r' | b'\n' if multiline => {
                    while *pos < bytes.len() && matches!(bytes[*pos], b' ' | b'\t' | b'\r' | b'\n') {
                        *pos += 1;
                    }
                }
                _ => return None,
            }
        } else {
            let ch = input[*pos..].chars().next()?;
            out.push(ch);
            *pos += ch.len_utf8();
        }
    }
    // Truncated prefix during header scan: return what we captured so far for description/prompt preview.
    if multiline {
        Some(out)
    } else {
        None
    }
}

fn parse_toml_literal_string(input: &str, pos: &mut usize) -> Option<String> {
    let rest = &input[*pos..];
    let multiline = rest.starts_with("'''");
    *pos += if multiline { 3 } else { 1 };
    if multiline {
        if input[*pos..].starts_with("\r\n") {
            *pos += 2;
        } else if input[*pos..].starts_with('\n') {
            *pos += 1;
        }
    }
    let start = *pos;
    let slice = &input[start..];
    if multiline {
        if let Some(end) = slice.find("'''") {
            *pos = start + end + 3;
            return Some(slice[..end].to_owned());
        }
        *pos = input.len();
        return Some(slice.to_owned());
    }
    if let Some(end) = slice.find('\'') {
        let val = &slice[..end];
        if val.contains('\n') || val.contains('\r') {
            return None;
        }
        *pos = start + end + 1;
        return Some(val.to_owned());
    }
    None
}

/// Detects `!` shell execution triggers without ever running anything:
/// - Markdown (Claude Code, OpenCode): inline `` !`...` `` or a line starting with `! ` / `` !` `` outside fenced code blocks.
/// - Gemini TOML: `!{...}` (`SHELL_INJECTION_TRIGGER`).
fn has_shell_lines(body: &str, format: FileFormat) -> bool {
    match format {
        FileFormat::GeminiToml => body.contains("!{"),
        FileFormat::Markdown => {
            let mut in_fence = false;
            for line in body.lines() {
                let trimmed = line.trim_start();
                if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                    in_fence = !in_fence;
                    continue;
                }
                if in_fence {
                    continue;
                }
                if trimmed.starts_with("! ") || trimmed.starts_with("!\t") || trimmed.starts_with("!`") {
                    return true;
                }
                if let Some(idx) = line.find("!`") {
                    if line[idx + 2..].contains('`') {
                        return true;
                    }
                }
            }
            false
        }
    }
}

struct WalkCtx<'a> {
    root: &'a Path,
    source: SlashSource,
    spec: ScanSpec,
    seen_files: &'a mut HashSet<PathBuf>,
    entries_visited: &'a mut usize,
    items: &'a mut Vec<(SlashCommandItem, IndexedCommand)>,
    truncated: &'a mut bool,
}

fn walk_dir(dir: &Path, rel: &mut Vec<String>, depth: usize, ctx: &mut WalkCtx<'_>) {
    if ctx.items.len() >= MAX_PER_SCOPE || *ctx.entries_visited >= MAX_DIR_ENTRIES {
        *ctx.truncated = true;
        return;
    }
    let Ok(read_dir) = fs::read_dir(dir) else { return };
    let mut entries: Vec<(String, PathBuf)> = Vec::new();
    for entry in read_dir.flatten() {
        *ctx.entries_visited += 1;
        if *ctx.entries_visited > MAX_DIR_ENTRIES {
            *ctx.truncated = true;
            break;
        }
        let Ok(name) = entry.file_name().into_string() else { continue };
        entries.push((name, entry.path()));
    }
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    for (name, path) in entries {
        if ctx.items.len() >= MAX_PER_SCOPE {
            *ctx.truncated = true;
            return;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.file_type().is_dir() {
            if name.starts_with('.') || depth >= MAX_DEPTH {
                continue;
            }
            rel.push(name);
            walk_dir(&path, rel, depth + 1, ctx);
            rel.pop();
            continue;
        }
        if !meta.file_type().is_file() || meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let default_name = match (ctx.spec.kind, ctx.spec.format) {
            (SlashKind::Command, FileFormat::Markdown) => {
                let Some(stem) = name.strip_suffix(".md") else { continue };
                if stem.is_empty() || stem.starts_with('.') {
                    continue;
                }
                let mut parts = rel.clone();
                parts.push(stem.to_owned());
                parts.join(":")
            }
            (SlashKind::Command, FileFormat::GeminiToml) => {
                let Some(stem) = name.strip_suffix(".toml") else { continue };
                if stem.is_empty() || stem.starts_with('.') {
                    continue;
                }
                let mut parts = rel.clone();
                parts.push(stem.to_owned());
                parts.join(":")
            }
            (SlashKind::Skill, FileFormat::Markdown) => {
                if name != "SKILL.md" || rel.is_empty() {
                    continue;
                }
                rel.join(":")
            }
            (SlashKind::Skill, FileFormat::GeminiToml) => continue,
        };

        let Ok(canonical) = dunce::canonicalize(&path) else { continue };
        if !canonical.starts_with(ctx.root) || !ctx.seen_files.insert(canonical) {
            continue;
        }
        let Some((header, _)) = read_text_bounded(&path, MAX_HEADER_BYTES, true) else {
            continue;
        };
        let (final_name, description, argument_hint) = match ctx.spec.format {
            FileFormat::Markdown => {
                let (fm, body) = split_frontmatter(&header);
                if fm.user_invocable == Some(false) {
                    continue;
                }
                let chosen = match ctx.spec.kind {
                    SlashKind::Skill => fm.name.or_else(|| valid_command_name(&default_name)),
                    SlashKind::Command => valid_command_name(&default_name),
                };
                let Some(chosen) = chosen else { continue };
                let desc = fm.description.unwrap_or_else(|| first_line_description(body));
                (chosen, desc, fm.argument_hint)
            }
            FileFormat::GeminiToml => {
                let (desc, prompt) = parse_gemini_toml_strings(&header);
                let Some(prompt_preview) = prompt else { continue };
                let Some(chosen) = valid_command_name(&default_name) else {
                    continue;
                };
                let description = desc
                    .map(|d| clean_inline(&d, MAX_DESC_CHARS))
                    .filter(|d| !d.is_empty())
                    .unwrap_or_else(|| first_line_description(&prompt_preview));
                let hint = prompt_preview.contains("{{args}}").then(|| "[args]".to_owned());
                (chosen, description, hint)
            }
        };

        let mut file_rel = rel.clone();
        file_rel.push(name);
        let id = Uuid::new_v4().to_string();
        let item = SlashCommandItem {
            id: id.clone(),
            name: final_name,
            description,
            argument_hint,
            source: ctx.source,
            kind: ctx.spec.kind,
        };
        let indexed = IndexedCommand {
            root: ctx.root.to_path_buf(),
            rel: file_rel,
            format: ctx.spec.format,
        };
        ctx.items.push((item, indexed));
    }
}

fn scan_scope(
    base: &Path,
    specs: &[ScanSpec],
    source: SlashSource,
    seen_files: &mut HashSet<PathBuf>,
) -> (Vec<(SlashCommandItem, IndexedCommand)>, bool) {
    let mut items = Vec::new();
    let mut truncated = false;
    let mut entries_visited = 0usize;
    for &spec in specs {
        if items.len() >= MAX_PER_SCOPE || entries_visited >= MAX_DIR_ENTRIES {
            truncated = true;
            break;
        }
        let Some(root) = safe_subdir(base, spec.rel) else { continue };
        let mut rel = Vec::new();
        let mut ctx = WalkCtx {
            root: &root,
            source,
            spec,
            seen_files,
            entries_visited: &mut entries_visited,
            items: &mut items,
            truncated: &mut truncated,
        };
        walk_dir(&root, &mut rel, 0, &mut ctx);
    }
    (items, truncated)
}

fn list_for_roots(project_root: &Path, home_root: Option<&Path>, agent: Agent, index: &SlashIndex, group_key: String) -> SlashCommandList {
    let mut seen_files = HashSet::new();
    let (mut project_items, p_trunc) = scan_scope(project_root, agent.project_specs(), SlashSource::Project, &mut seen_files);
    let (user_items, u_trunc) = match home_root {
        Some(home) => scan_scope(home, agent.user_specs(), SlashSource::User, &mut seen_files),
        None => (Vec::new(), false),
    };
    project_items.extend(user_items);

    let mut records = Vec::with_capacity(project_items.len());
    let mut items = Vec::with_capacity(project_items.len());
    for (item, indexed) in project_items {
        records.push((item.id.clone(), indexed));
        items.push(item);
    }
    index.replace_group(group_key, records);
    SlashCommandList {
        items,
        truncated: p_trunc || u_trunc,
    }
}

fn read_indexed(entry: &IndexedCommand, id: String) -> Result<SlashCommandBody, Failure> {
    // Re-verify the root directory and every relative component (TOCTOU defense: no symlinks inserted since list).
    let root = checked_dir(&entry.root).ok_or_else(command_missing)?;
    let mut path = root.clone();
    for (idx, part) in entry.rel.iter().enumerate() {
        if part.is_empty() || part == "." || part == ".." || part.contains('/') || part.contains('\\') {
            return Err(command_missing());
        }
        path.push(part);
        let meta = fs::symlink_metadata(&path).map_err(|_| command_missing())?;
        if meta.file_type().is_symlink() {
            return Err(command_missing());
        }
        let is_last = idx + 1 == entry.rel.len();
        if is_last && !meta.file_type().is_file() {
            return Err(command_missing());
        }
        if !is_last && !meta.file_type().is_dir() {
            return Err(command_missing());
        }
    }
    let canonical = dunce::canonicalize(&path).map_err(|_| command_missing())?;
    if !canonical.starts_with(&root) {
        return Err(command_missing());
    }

    let (raw, truncated) = read_text_bounded(&path, MAX_BODY_BYTES, true).ok_or_else(command_unreadable)?;
    let body = match entry.format {
        FileFormat::Markdown => {
            let (_, content) = split_frontmatter(&raw);
            content.replace("\r\n", "\n").replace('\r', "\n").trim().to_owned()
        }
        FileFormat::GeminiToml => {
            let (_, prompt) = parse_gemini_toml_strings(&raw);
            prompt
                .ok_or_else(command_unreadable)?
                .replace("\r\n", "\n")
                .replace('\r', "\n")
                .trim()
                .to_owned()
        }
    };
    let has_shell = has_shell_lines(&body, entry.format);
    Ok(SlashCommandBody {
        id,
        body,
        has_shell,
        truncated,
    })
}

/// Lists the project's (or lane copy's) and personal commands and skills for `agent`.
/// Reads headers only (name, one-line description, argument hint); bodies stay unread until `slash_command_read`.
#[tauri::command]
pub async fn slash_commands_list(
    state: State<'_, AppState>,
    terminals: State<'_, Arc<Terminals>>,
    index: State<'_, Arc<SlashIndex>>,
    target: SlashTarget,
    agent: String,
) -> Result<SlashCommandList, Failure> {
    let Some(parsed_agent) = Agent::parse(agent.trim()) else {
        return Ok(SlashCommandList {
            items: Vec::new(),
            truncated: false,
        });
    };
    let (raw_root, group_key) = match target {
        SlashTarget::Project { project } => {
            let root = state.projects.get(project).await.map(|p| p.root).ok_or_else(project_missing)?;
            (root, format!("project:{project}:{agent}"))
        }
        SlashTarget::Lane { thread } => {
            let copy = terminals.lane_copy(thread).ok_or_else(copy_unavailable)?;
            (copy, format!("lane:{thread}:{agent}"))
        }
    };
    let root = checked_dir(&raw_root).ok_or_else(copy_unavailable)?;
    let home = home_dir();
    let index = Arc::clone(index.inner());
    tokio::task::spawn_blocking(move || list_for_roots(&root, home.as_deref(), parsed_agent, &index, group_key))
        .await
        .map_err(|_| command_unreadable())
}

/// Reads the body of one command or skill previously returned by `slash_commands_list`, by its opaque id.
#[tauri::command]
pub async fn slash_command_read(index: State<'_, Arc<SlashIndex>>, id: String) -> Result<SlashCommandBody, Failure> {
    if Uuid::parse_str(id.trim()).is_err() {
        return Err(command_missing());
    }
    let entry = index.get(id.trim()).ok_or_else(command_missing)?;
    let id = id.trim().to_owned();
    tokio::task::spawn_blocking(move || read_indexed(&entry, id))
        .await
        .map_err(|_| command_unreadable())?
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn scratch(label: &str) -> Scratch {
        let path = std::env::temp_dir().join(format!("slash-{label}-{}", Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Scratch(dunce::canonicalize(&path).unwrap())
    }

    fn write_file(base: &Path, rel: &str, content: &[u8]) {
        let full = base.join(rel);
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(full, content).unwrap();
    }

    #[test]
    fn lists_claude_commands_nested_skills_and_personal_yours() {
        let project = scratch("project");
        let home = scratch("home");
        write_file(
            &project.0,
            ".claude/commands/review.md",
            b"---\ndescription: Review staged changes for edge cases\nargument-hint: \"[scope]\"\n---\nCheck $ARGUMENTS carefully.\n",
        );
        write_file(
            &project.0,
            ".claude/commands/frontend/audit.md",
            b"# Audit accessibility and tokens\n\nInspect all components in $ARGUMENTS.\n",
        );
        write_file(
            &project.0,
            ".claude/skills/design-check/SKILL.md",
            b"---\nname: design-check\ndescription: >\n  Check spacing, contrast,\n  and token usage.\nargument-hint: <component>\n---\nLook at $ARGUMENTS.\n",
        );
        write_file(
            &project.0,
            ".claude/skills/hidden/SKILL.md",
            b"---\nname: hidden\nuser-invocable: false\ndescription: Internal helper\n---\nNever listed.\n",
        );
        write_file(
            &home.0,
            ".claude/commands/daily.md",
            b"Summarize today's commits\n\nBody text that stays unread until chosen.\n",
        );
        write_file(
            &home.0,
            ".claude/skills/mine/SKILL.md",
            b"---\ndescription: My personal skill\n---\nDo the personal workflow.\n",
        );
        // Secret-looking sibling files in `~/.claude` must NEVER be listed or read.
        write_file(&home.0, ".claude/credentials.json", b"{\"token\":\"never-read\"}");
        write_file(&home.0, ".claude/settings.json", b"{\"apiKey\":\"never-read\"}");
        // Another agent's commands in the same project must NOT appear for Claude Code.
        write_file(
            &project.0,
            ".gemini/commands/deploy.toml",
            b"description = \"Deploy\"\nprompt = \"Deploy {{args}}\"\n",
        );
        write_file(
            &project.0,
            ".codex/skills/codex-only/SKILL.md",
            b"---\ndescription: Codex only\n---\nBody\n",
        );

        let index = SlashIndex::new();
        let listed = list_for_roots(&project.0, Some(&home.0), Agent::ClaudeCode, &index, "p:claude".into());
        assert!(!listed.truncated);
        let summary: Vec<(&str, &str, Option<&str>, SlashSource, SlashKind)> = listed
            .items
            .iter()
            .map(|i| {
                (
                    i.name.as_str(),
                    i.description.as_str(),
                    i.argument_hint.as_deref(),
                    i.source,
                    i.kind,
                )
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                (
                    "frontend:audit",
                    "Audit accessibility and tokens",
                    None,
                    SlashSource::Project,
                    SlashKind::Command
                ),
                (
                    "review",
                    "Review staged changes for edge cases",
                    Some("[scope]"),
                    SlashSource::Project,
                    SlashKind::Command
                ),
                (
                    "design-check",
                    "Check spacing, contrast, and token usage.",
                    Some("<component>"),
                    SlashSource::Project,
                    SlashKind::Skill
                ),
                ("daily", "Summarize today's commits", None, SlashSource::User, SlashKind::Command),
                ("mine", "My personal skill", None, SlashSource::User, SlashKind::Skill),
            ]
        );

        // Reading by opaque id returns the stripped body.
        let review_id = listed.items.iter().find(|i| i.name == "review").unwrap().id.clone();
        let body = read_indexed(&index.get(&review_id).unwrap(), review_id.clone()).unwrap();
        assert_eq!(body.body, "Check $ARGUMENTS carefully.");
        assert!(!body.has_shell);
        assert!(!body.truncated);
    }

    #[test]
    fn agent_isolation_for_codex_gemini_and_opencode() {
        let project = scratch("agents");
        let home = scratch("agents-home");
        write_file(&project.0, ".claude/commands/claude-only.md", b"Claude only\n");
        write_file(
            &project.0,
            ".agents/skills/shared-skill/SKILL.md",
            b"---\ndescription: Shared skill\n---\nRun shared.\n",
        );
        write_file(
            &project.0,
            ".codex/skills/codex-skill/SKILL.md",
            b"---\ndescription: Codex skill\n---\nRun codex.\n",
        );
        write_file(
            &project.0,
            ".gemini/commands/git/summary.toml",
            b"description = \"Summarize git log\"\nprompt = \"\"\"\nSummarize {{args}} cleanly.\n\"\"\"\n",
        );
        write_file(
            &project.0,
            ".gemini/skills/gem-skill/SKILL.md",
            b"---\ndescription: Gemini skill\n---\nRun gem.\n",
        );
        write_file(
            &project.0,
            ".opencode/commands/ship.md",
            b"---\ndescription: Ship release\n---\nShip $ARGUMENTS\n",
        );
        write_file(
            &home.0,
            ".gemini/commands/personal.toml",
            b"prompt = \"Run !{git status} for {{args}}\"\n",
        );

        let index = SlashIndex::new();
        let codex = list_for_roots(&project.0, Some(&home.0), Agent::Codex, &index, "p:codex".into());
        assert_eq!(
            codex.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(),
            vec!["shared-skill", "codex-skill"]
        );

        let gemini = list_for_roots(&project.0, Some(&home.0), Agent::Gemini, &index, "p:gemini".into());
        assert_eq!(
            gemini
                .items
                .iter()
                .map(|i| (i.name.as_str(), i.source, i.argument_hint.as_deref()))
                .collect::<Vec<_>>(),
            vec![
                ("git:summary", SlashSource::Project, Some("[args]")),
                ("gem-skill", SlashSource::Project, None),
                ("personal", SlashSource::User, Some("[args]")),
            ]
        );
        let gem_personal = gemini.items.iter().find(|i| i.name == "personal").unwrap();
        let body = read_indexed(&index.get(&gem_personal.id).unwrap(), gem_personal.id.clone()).unwrap();
        assert_eq!(body.body, "Run !{git status} for {{args}}");
        assert!(body.has_shell);

        let opencode = list_for_roots(&project.0, Some(&home.0), Agent::OpenCode, &index, "p:opencode".into());
        assert_eq!(
            opencode.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(),
            vec!["ship", "shared-skill"]
        );
    }

    #[test]
    fn refuses_symlinks_out_binary_files_and_deep_trees() {
        let project = scratch("sec");
        let outside = scratch("outside");
        write_file(&outside.0, "secret.md", b"Top secret\n");
        write_file(&project.0, ".claude/commands/ok.md", b"Safe command\n");
        write_file(&project.0, ".claude/commands/binary.md", b"hello\0world");
        // Depth 7 exceeds MAX_DEPTH (6).
        write_file(&project.0, ".claude/commands/a/b/c/d/e/f/g/too-deep.md", b"Too deep\n");
        write_file(&project.0, ".claude/commands/a/b/c/d/e/f/just-ok.md", b"Depth 6 ok\n");

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(outside.0.join("secret.md"), project.0.join(".claude/commands/escape.md")).unwrap();
            symlink(&outside.0, project.0.join(".claude/commands/escape-dir")).unwrap();
            symlink(&outside.0, project.0.join(".claude/skills")).unwrap();
        }

        let index = SlashIndex::new();
        let listed = list_for_roots(&project.0, None, Agent::ClaudeCode, &index, "p:sec".into());
        let names: Vec<&str> = listed.items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(names, vec!["a:b:c:d:e:f:just-ok", "ok"]);

        // TOCTOU: replace ok.md with a symlink after listing; read must refuse it.
        #[cfg(unix)]
        {
            let ok_id = listed.items.iter().find(|i| i.name == "ok").unwrap().id.clone();
            let entry = index.get(&ok_id).unwrap();
            fs::remove_file(project.0.join(".claude/commands/ok.md")).unwrap();
            std::os::unix::fs::symlink(outside.0.join("secret.md"), project.0.join(".claude/commands/ok.md")).unwrap();
            assert_eq!(read_indexed(&entry, ok_id).unwrap_err().reason, "commandMissing");
        }
    }

    #[test]
    fn detects_shell_lines_only_outside_fenced_code_blocks() {
        assert!(has_shell_lines("Status: !`git status`", FileFormat::Markdown));
        assert!(has_shell_lines("! git diff --staged\nExplain it.", FileFormat::Markdown));
        assert!(!has_shell_lines("![diagram](arch.png)\nExplain it.", FileFormat::Markdown));
        assert!(!has_shell_lines("```bash\n!`git status`\n! echo hi\n```", FileFormat::Markdown));
        assert!(has_shell_lines("Run !{git log -n 5}", FileFormat::GeminiToml));
        assert!(!has_shell_lines("Explain {{args}}", FileFormat::GeminiToml));
    }

    #[test]
    fn bounds_count_and_body_size_and_handles_200_commands_fast() {
        let project = scratch("many");
        for n in 0..220 {
            write_file(
                &project.0,
                &format!(".claude/commands/cmd-{n:03}.md"),
                format!("---\ndescription: Command number {n}\n---\nDo task {n} with $ARGUMENTS.\n").as_bytes(),
            );
        }
        let big = "x".repeat(MAX_BODY_BYTES + 100);
        write_file(&project.0, ".claude/commands/huge.md", big.as_bytes());

        let index = SlashIndex::new();
        let listed = list_for_roots(&project.0, None, Agent::ClaudeCode, &index, "p:many".into());
        assert_eq!(listed.items.len(), 221);
        assert!(!listed.truncated);

        let huge = listed.items.iter().find(|i| i.name == "huge").unwrap();
        let read = read_indexed(&index.get(&huge.id).unwrap(), huge.id.clone()).unwrap();
        assert!(read.truncated);
        assert_eq!(read.body.len(), MAX_BODY_BYTES);
    }

    #[test]
    fn handles_utf8_multibyte_boundary_when_truncating_header() {
        let project = scratch("utf8");
        // Fill just over MAX_HEADER_BYTES with multi-byte UTF-8 characters (`é` is 2 bytes).
        let mut content = String::from("---\ndescription: Café\n---\n");
        while content.len() < MAX_HEADER_BYTES + 20 {
            content.push('é');
        }
        write_file(&project.0, ".claude/commands/cafe.md", content.as_bytes());

        let index = SlashIndex::new();
        let listed = list_for_roots(&project.0, None, Agent::ClaudeCode, &index, "p:utf8".into());
        assert_eq!(listed.items.len(), 1);
        assert_eq!(listed.items[0].description, "Café");
    }
}
