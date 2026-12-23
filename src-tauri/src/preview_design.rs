//! Design mode's extras for an element picked in a lane's preview window (`preview_window.rs`,
//! `docs/security-notes.md` › The preview window): its computed styles, the React component that drew it with its
//! source file and line, and a picture of just that element. Everything here starts as the page's words, so it is
//! cleaned like the rest of the description: allow-listed names, bounded one-line values, and a source path shown only
//! when it is a regular file inside the lane's own copy. Pure, apart from that file check.

use std::path::{Component as PathPart, Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::preview_window::{line, Bounds};

/// The computed styles a pick carries, in this order: layout, spacing, typography, colour. Nothing else is kept.
pub(crate) const STYLE_NAMES: &[&str] = &[
    "display",
    "position",
    "width",
    "height",
    "flex-direction",
    "align-items",
    "justify-content",
    "gap",
    "margin",
    "padding",
    "font-family",
    "font-size",
    "font-weight",
    "line-height",
    "letter-spacing",
    "text-align",
    "color",
    "background-color",
    "border",
    "border-radius",
    "box-shadow",
    "opacity",
];
const STYLE_VALUE: usize = 80;

/// The most the component reader's answer may be, as text, before it is parsed.
pub(crate) const COMPONENT_LIMIT: usize = 4 * 1024;
const NAME_CHARS: usize = 60;
const OWNERS: usize = 3;
const CLAIM_CHARS: usize = 500;
const MAX_LINE: u64 = 1_000_000;

/// The picture of an element: at most this wide, in points (a Retina screen doubles it in pixels).
pub(crate) const SHOT_POINTS: f64 = 1200.0;
/// The PNG's own bounds: bytes, and pixels on either side.
pub(crate) const SHOT_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const SHOT_PIXELS: u32 = 4096;
/// An element smaller than this on either side (or off screen) gets no picture.
const SHOT_SMALLEST: f64 = 2.0;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Style {
    pub name: String,
    pub value: String,
}

/// The page's computed styles for the element: only the allow-listed names, in the list's order, each value one
/// bounded line. Anything else (another property, a nested value, a wrong type) is dropped.
pub(crate) fn clean_styles(value: Option<&Value>) -> Vec<Style> {
    let Some(map) = value.and_then(Value::as_object) else {
        return Vec::new();
    };
    STYLE_NAMES
        .iter()
        .filter_map(|name| {
            Some(Style {
                name: (*name).to_string(),
                value: line(map.get(*name), STYLE_VALUE)?,
            })
        })
        .collect()
}

/// Where the component's code is, inside the lane's copy: a path relative to the copy, `/`-separated, and its line.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Source {
    pub path: String,
    pub line: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub column: Option<u64>,
    /// Read from the dev build's stack (React 19) rather than React's own record of the JSX: the line can be off.
    pub approximate: bool,
    /// The address the dev server served the module from (its path and query), when the stack named one: Rust reads
    /// that module's inline source map to turn the stack's line in the served code into the file's own line
    /// (`original_position`). Never sent to the window.
    #[serde(skip)]
    pub served: Option<String>,
}

/// The React component that drew the element, as a dev build tells it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct Component {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The components around it, nearest first.
    pub owners: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<Source>,
}

/// A component's name as code writes it: a letter, `_` or `$`, then those, digits and dots; nothing else is a name.
fn component_name(value: Option<&Value>) -> Option<String> {
    let name = value?.as_str()?;
    let mut chars = name.chars();
    let first = chars.next()?;
    let ok = name.chars().count() <= NAME_CHARS
        && (first.is_ascii_alphabetic() || first == '_' || first == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '.'));
    ok.then(|| name.to_string())
}

/// The component reader's answer (`preview_source.js`, run in the page's own world, so the page's words): refused past
/// 4 KB or when it isn't an object; otherwise the name, up to three owners and a source that resolves inside `copy`.
/// None when nothing is left.
pub(crate) fn clean_component(raw: &str, copy: Option<&Path>) -> Option<Component> {
    if raw.len() > COMPONENT_LIMIT {
        return None;
    }
    let value: Value = serde_json::from_str(raw).ok()?;
    let object = value.as_object()?;
    let name = component_name(object.get("component"));
    let owners: Vec<String> = object
        .get("owners")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|item| component_name(Some(item))).take(OWNERS).collect())
        .unwrap_or_default();
    let source = copy.and_then(|copy| {
        let claim = object.get("source")?.as_object()?;
        let path = resolve_source(copy, claim.get("file")?.as_str()?)?;
        let line = claim.get("line")?.as_u64().filter(|n| (1..=MAX_LINE).contains(n))?;
        let column = claim.get("column").and_then(Value::as_u64).filter(|n| (1..=MAX_LINE).contains(n));
        let file = claim.get("file")?.as_str()?;
        Some(Source {
            path,
            line,
            column,
            approximate: claim.get("approximate").and_then(Value::as_bool).unwrap_or(true),
            served: served_address(file),
        })
    });
    (name.is_some() || !owners.is_empty() || source.is_some()).then_some(Component { name, owners, source })
}

/// The path and query a dev server served a module from, for an `http` or `https` address the stack named; None for
/// anything else (webpack's own schemes, files, plain paths).
fn served_address(claim: &str) -> Option<String> {
    if claim.len() > CLAIM_CHARS || !(claim.starts_with("http://") || claim.starts_with("https://")) {
        return None;
    }
    let url = url::Url::parse(claim).ok()?;
    let mut address = url.path().to_string();
    if let Some(query) = url.query() {
        address.push('?');
        address.push_str(query);
    }
    (address.starts_with('/') && !address.chars().any(|c| c.is_control() || c.is_whitespace())).then_some(address)
}

/// The most of a served module design mode reads for its source map.
pub(crate) const MODULE_LIMIT: usize = 4 * 1024 * 1024;

/// One base64 digit of a source map's VLQ, or None.
fn vlq_digit(byte: u8) -> Option<i64> {
    let value = match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return None,
    };
    Some(i64::from(value))
}

/// A segment's fields, decoded from base64 VLQ; None for a malformed one.
fn vlq_fields(segment: &str) -> Option<Vec<i64>> {
    let mut fields = Vec::new();
    let (mut value, mut shift) = (0i64, 0u32);
    for byte in segment.bytes() {
        let digit = vlq_digit(byte)?;
        if shift > 60 {
            return None;
        }
        value += (digit & 31) << shift;
        if digit & 32 != 0 {
            shift += 5;
            continue;
        }
        fields.push(if value & 1 == 1 { -(value >> 1) } else { value >> 1 });
        (value, shift) = (0, 0);
    }
    (shift == 0 && !fields.is_empty() && fields.len() <= 5).then_some(fields)
}

/// Whether a source map's source names the copy-relative `path`: the same path, or one ending with the other at a `/`
/// (Vite names the file alone, others the path from the project or the whole of it).
fn same_file(source: &str, path: &str) -> bool {
    let source = source.split(['?', '#']).next().unwrap_or_default().trim_start_matches("./");
    let ends = |long: &str, short: &str| long == short || long.strip_suffix(short).is_some_and(|head| head.ends_with('/'));
    !source.is_empty() && (ends(source, path) || ends(path, source))
}

/// Where a spot in a module a dev server served comes from in the project's own file, through the module's inline
/// source map (Vite appends one as a `data:` address): the original line and column, from 1, when the map says that
/// spot came from `path`. `line` and `column` are the stack's, from 1; without a column the line's first mapping counts.
/// None when there is no inline map, it doesn't parse, it names another file or nothing maps that spot. The module is
/// the dev server's words: bounded, and decoded only up to the line asked for.
pub(crate) fn original_position(module: &str, path: &str, line: u64, column: Option<u64>) -> Option<(u64, u64)> {
    use base64::Engine as _;
    if module.len() > MODULE_LIMIT || line == 0 {
        return None;
    }
    let (_, address) = module.rsplit_once("//# sourceMappingURL=")?;
    let address = address.split_whitespace().next()?;
    let (kind, data) = address.split_once(',')?;
    if !(kind.starts_with("data:application/json") && kind.ends_with(";base64")) {
        return None;
    }
    let map: Value = serde_json::from_slice(&base64::engine::general_purpose::STANDARD.decode(data).ok()?).ok()?;
    let sources: Vec<&str> = map
        .get("sources")?
        .as_array()?
        .iter()
        .map(|s| s.as_str().unwrap_or_default())
        .collect();
    let mappings = map.get("mappings")?.as_str()?;
    let target = usize::try_from(line - 1).ok()?;
    let wanted = column.map(|column| i64::try_from(column).unwrap_or(i64::MAX) - 1);
    // The fields that carry from one segment to the next, across lines: source, original line and column.
    let (mut source, mut original_line, mut original_column) = (0i64, 0i64, 0i64);
    for (index, text) in mappings.split(';').enumerate() {
        let mut generated = 0i64;
        let mut found: Option<(i64, i64, i64)> = None;
        for segment in text.split(',').filter(|segment| !segment.is_empty()) {
            let fields = vlq_fields(segment)?;
            generated += fields[0];
            if fields.len() >= 4 {
                source += fields[1];
                original_line += fields[2];
                original_column += fields[3];
                if index == target && wanted.map_or(found.is_none(), |wanted| generated <= wanted) {
                    found = Some((source, original_line, original_column));
                }
            }
        }
        if index == target {
            let (source, line, column) = found?;
            let name = sources.get(usize::try_from(source).ok()?)?;
            let line = u64::try_from(line).ok()? + 1;
            let column = u64::try_from(column).ok()? + 1;
            return (same_file(name, path) && line <= MAX_LINE && column <= MAX_LINE).then_some((line, column));
        }
    }
    None
}

/// Percent-decoding of a URL path; None for a malformed escape or bytes that aren't UTF-8.
fn decoded(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The file a dev build names, as a path: an absolute path (React's `_debugSource`), a dev server's URL (Vite serves
/// `/src/…` from the project's root and `/@fs/<absolute path>` from anywhere), webpack's `webpack-internal:///…/./src/…`
/// or `webpack://<name>/./src/…`, or a path relative to the copy. Query and fragment go; nothing else is guessed.
fn claimed_path(claim: &str) -> Option<PathBuf> {
    if claim.is_empty() || claim.len() > CLAIM_CHARS || claim.chars().any(|c| c.is_control()) {
        return None;
    }
    let path = if let Some(rest) = claim
        .strip_prefix("webpack-internal:///")
        .or_else(|| claim.strip_prefix("webpack://"))
    {
        // `(app-pages-browser)/./src/x.tsx` or `_N_E/./src/x.tsx`: the part after the first `./` is the project's.
        let rest = rest.split(['?', '#']).next()?;
        let (_, relative) = rest.split_once("./")?;
        decoded(relative)?
    } else if claim.starts_with("http://") || claim.starts_with("https://") || claim.starts_with("file://") {
        let url = url::Url::parse(claim).ok()?;
        let path = decoded(url.path())?;
        if url.scheme() == "file" {
            path
        } else if let Some(absolute) = path.strip_prefix("/@fs") {
            absolute.to_string()
        } else {
            path.trim_start_matches('/').to_string()
        }
    } else {
        claim.split(['?', '#']).next()?.to_string()
    };
    // A URL writes a Windows path with a slash before its drive: `/C:/code/x.tsx`.
    let path = match path.strip_prefix('/') {
        Some(rest) if cfg!(windows) && matches!(rest.as_bytes(), [drive, b':', ..] if drive.is_ascii_alphabetic()) => rest.to_string(),
        _ => path,
    };
    (!path.is_empty()).then(|| PathBuf::from(path))
}

/// A source file the page names, as a path relative to the lane's copy: only a regular file inside the copy (links
/// resolved first, so one can't point out of it), never in `node_modules` or `.git`, never through `..`. None otherwise.
pub(crate) fn resolve_source(copy: &Path, claim: &str) -> Option<String> {
    let path = claimed_path(claim)?;
    if path.components().any(|part| {
        matches!(part, PathPart::ParentDir) || matches!(part, PathPart::Normal(name) if name == "node_modules" || name == ".git")
    }) {
        return None;
    }
    let root = dunce::canonicalize(copy).ok()?;
    let joined = if path.is_absolute() { path } else { root.join(path) };
    let file = dunce::canonicalize(&joined).ok()?;
    let relative = file.strip_prefix(&root).ok()?;
    if relative.as_os_str().is_empty() || !std::fs::metadata(&file).ok()?.is_file() {
        return None;
    }
    let parts: Option<Vec<&str>> = relative
        .components()
        .map(|part| match part {
            PathPart::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect();
    let parts = parts?;
    // A path that resolved through a link inside the copy to `node_modules` or `.git` is refused too.
    if parts.iter().any(|part| *part == "node_modules" || *part == ".git") {
        return None;
    }
    Some(parts.join("/"))
}

/// The part of the window a picture covers: the element's box within the viewport, in points, and the width WebKit
/// draws it at (never wider than `SHOT_POINTS`). None for an element off screen, smaller than 2 points, or a box that
/// doesn't make sense.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ShotArea {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub draw_width: f64,
}

pub(crate) fn shot_area(bounds: &Bounds) -> Option<ShotArea> {
    let numbers = [
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        bounds.viewport_width,
        bounds.viewport_height,
    ];
    if !numbers.iter().all(|n| n.is_finite()) {
        return None;
    }
    let left = bounds.x.max(0.0);
    let top = bounds.y.max(0.0);
    let right = (bounds.x + bounds.width).min(bounds.viewport_width);
    let bottom = (bounds.y + bounds.height).min(bounds.viewport_height);
    let (width, height) = (right - left, bottom - top);
    if !(width >= SHOT_SMALLEST && height >= SHOT_SMALLEST) {
        return None;
    }
    Some(ShotArea {
        x: left.floor(),
        y: top.floor(),
        width: width.ceil(),
        height: height.ceil(),
        draw_width: width.ceil().min(SHOT_POINTS),
    })
}

/// WebKit's picture, checked before it is kept: a PNG (signature and header) of at most 8 MB and 4096 pixels a side.
pub(crate) fn shot_ok(bytes: &[u8]) -> bool {
    if bytes.len() > SHOT_BYTES || bytes.len() < 24 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || &bytes[12..16] != b"IHDR" {
        return false;
    }
    let side = |at: usize| u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]);
    let (width, height) = (side(16), side(20));
    (1..=SHOT_PIXELS).contains(&width) && (1..=SHOT_PIXELS).contains(&height)
}

/// The picture's name as the person sees it: `element-<tag>.png`.
pub(crate) fn shot_name(tag: &str) -> String {
    format!("element-{tag}.png")
}

/// The mark the picker leaves on the element for the component reader: 32 lowercase hex characters, nothing else.
pub(crate) fn mark(value: Option<&Value>) -> Option<String> {
    let mark = value?.as_str()?;
    (mark.len() == 32 && mark.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))).then(|| mark.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A scratch folder, removed when the test ends.
    struct Scratch(PathBuf);

    impl Scratch {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn copy() -> (Scratch, PathBuf) {
        let dir = Scratch(std::env::temp_dir().join(format!("vix-design-{}", uuid::Uuid::new_v4())));
        let root = dir.path().join("lane");
        std::fs::create_dir_all(root.join("src/components")).unwrap();
        std::fs::write(root.join("src/components/Card.tsx"), "export function Card() {}\n").unwrap();
        std::fs::create_dir_all(root.join("node_modules/react")).unwrap();
        std::fs::write(root.join("node_modules/react/index.js"), "").unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join(".git/config"), "").unwrap();
        std::fs::write(dir.path().join("secret.txt"), "outside").unwrap();
        (dir, root)
    }

    #[test]
    fn a_source_is_shown_only_when_it_is_a_file_inside_the_lanes_copy() {
        let (dir, root) = copy();
        // As dev servers write paths: without Windows' `\\?\`, and in a URL with slashes and a slash before the drive.
        let absolute = dunce::canonicalize(&root).unwrap().join("src/components/Card.tsx");
        let in_url = |path: &Path| {
            let path = path.to_str().unwrap().replace(std::path::MAIN_SEPARATOR, "/");
            format!("/{}", path.trim_start_matches('/'))
        };
        for (claim, expected) in [
            (absolute.to_str().unwrap().to_string(), Some("src/components/Card.tsx")),
            ("src/components/Card.tsx".into(), Some("src/components/Card.tsx")),
            ("./src/components/Card.tsx".into(), Some("src/components/Card.tsx")),
            (
                "http://127.0.0.1:5173/src/components/Card.tsx?t=1712345".into(),
                Some("src/components/Card.tsx"),
            ),
            (
                "http://localhost:5173/src/components/Card%2Etsx#x".into(),
                Some("src/components/Card.tsx"),
            ),
            (
                format!("http://127.0.0.1:5173/@fs{}", in_url(&absolute)),
                Some("src/components/Card.tsx"),
            ),
            (format!("file://{}", in_url(&absolute)), Some("src/components/Card.tsx")),
            (
                "webpack-internal:///(app-pages-browser)/./src/components/Card.tsx".into(),
                Some("src/components/Card.tsx"),
            ),
            (
                "webpack://_N_E/./src/components/Card.tsx?3f2a".into(),
                Some("src/components/Card.tsx"),
            ),
            // Outside the copy, however it is spelled.
            (dir.path().join("secret.txt").to_str().unwrap().to_string(), None),
            ("../secret.txt".into(), None),
            ("src/../../secret.txt".into(), None),
            ("http://127.0.0.1:5173/../secret.txt".into(), None),
            ("http://127.0.0.1:5173/src/%2E%2E/%2E%2E/secret.txt".into(), None),
            (format!("http://127.0.0.1:5173/@fs{}", in_url(&dir.path().join("secret.txt"))), None),
            ("/etc/passwd".into(), None),
            ("file:///etc/passwd".into(), None),
            // Not the project's own code, or not a file.
            ("node_modules/react/index.js".into(), None),
            (".git/config".into(), None),
            ("src/components".into(), None),
            ("src/components/Missing.tsx".into(), None),
            ("".into(), None),
            ("src/components/Card.tsx\u{0}".into(), None),
            ("x".repeat(600), None),
            ("webpack-internal:///no-dot-slash/src/x.tsx".into(), None),
        ] {
            assert_eq!(resolve_source(&root, &claim).as_deref(), expected, "{claim}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_the_copy_that_points_out_of_it_is_refused() {
        let (dir, root) = copy();
        std::os::unix::fs::symlink(dir.path().join("secret.txt"), root.join("src/leak.tsx")).unwrap();
        std::os::unix::fs::symlink(root.join("node_modules"), root.join("src/vendor")).unwrap();
        assert_eq!(resolve_source(&root, "src/leak.tsx"), None);
        assert_eq!(resolve_source(&root, "src/vendor/react/index.js"), None);
        // A copy reached through a link resolves the same way.
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        assert_eq!(
            resolve_source(&alias, "src/components/Card.tsx").as_deref(),
            Some("src/components/Card.tsx")
        );
    }

    #[test]
    fn the_component_keeps_a_code_name_its_owners_and_a_checked_source() {
        let (_dir, root) = copy();
        let raw = json!({
            "component": "Card",
            "owners": ["CardList", "<img onerror=x>", "App", "Layout", "Root"],
            "source": {"file": "src/components/Card.tsx", "line": 42, "column": 7, "approximate": false},
            "html": "<b>x</b>",
        })
        .to_string();
        let component = clean_component(&raw, Some(&root)).unwrap();
        assert_eq!(component.name.as_deref(), Some("Card"));
        assert_eq!(component.owners, ["CardList", "App", "Layout"]);
        assert_eq!(
            component.source,
            Some(Source {
                path: "src/components/Card.tsx".into(),
                line: 42,
                column: Some(7),
                approximate: false,
                served: None,
            })
        );
        let sent = serde_json::to_value(&component).unwrap();
        assert_eq!(
            sent,
            json!({"name":"Card","owners":["CardList","App","Layout"],"source":{"path":"src/components/Card.tsx","line":42,"column":7,"approximate":false}})
        );

        // Without the copy (or with a path outside it) the source goes; the name stays.
        let elsewhere = json!({"component": "Card", "source": {"file": "/etc/passwd", "line": 1}}).to_string();
        assert_eq!(clean_component(&elsewhere, Some(&root)).unwrap().source, None);
        assert_eq!(clean_component(&raw, None).unwrap().source, None);
        // A line out of range drops the source; an unsaid approximation counts as approximate.
        let bad_line = json!({"source": {"file": "src/components/Card.tsx", "line": 0}}).to_string();
        assert_eq!(clean_component(&bad_line, Some(&root)), None);
        let unsaid = json!({"source": {"file": "src/components/Card.tsx", "line": 3, "column": -1}}).to_string();
        let source = clean_component(&unsaid, Some(&root)).unwrap().source.unwrap();
        assert!(source.approximate);
        assert_eq!(source.column, None);

        // Names that aren't code are dropped; nothing left is nothing.
        for name in ["", "1Card", "Card Name", "Card<script>", &"C".repeat(61), "Café"] {
            assert_eq!(component_name(Some(&json!(name))), None, "{name}");
        }
        for name in ["Card", "_Card", "$x", "Styled.div", "ForwardRef"] {
            assert_eq!(component_name(Some(&json!(name))).as_deref(), Some(name));
        }
        for refused in [
            "".to_string(),
            "null".into(),
            "[]".into(),
            "{}".into(),
            json!({"component": 7, "owners": "App"}).to_string(),
            json!({"component": "Card", "pad": "x".repeat(COMPONENT_LIMIT)}).to_string(),
        ] {
            assert_eq!(clean_component(&refused, Some(&root)), None, "{refused:.60}");
        }
    }

    #[test]
    fn styles_are_the_listed_ones_in_order_each_one_bounded_line() {
        let raw = json!({
            "color": "rgb(20, 20, 20)",
            "display": "flex",
            "font-family": "Inter, \n system-ui,\u{202E} sans-serif",
            "box-shadow": "x".repeat(300),
            "behavior": "url(evil.htc)",
            "background-image": "url(https://evil.test/x.png)",
            "gap": 8,
            "margin": {"top": "1px"},
            "padding": "",
        });
        let styles = clean_styles(Some(&raw));
        let names: Vec<&str> = styles.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["display", "font-family", "color", "box-shadow"]);
        assert_eq!(styles[1].value, "Inter, system-ui, sans-serif");
        assert_eq!(styles[3].value.chars().count(), STYLE_VALUE);
        assert!(clean_styles(Some(&json!(["display"]))).is_empty());
        assert!(clean_styles(None).is_empty());
        assert!(STYLE_NAMES.len() <= 24);
    }

    fn bounds(x: f64, y: f64, width: f64, height: f64) -> Bounds {
        Bounds {
            x,
            y,
            width,
            height,
            viewport_width: 1440.0,
            viewport_height: 900.0,
        }
    }

    #[test]
    fn the_picture_covers_the_element_within_the_viewport_and_is_bounded() {
        assert_eq!(
            shot_area(&bounds(10.4, 20.6, 96.2, 32.0)),
            Some(ShotArea {
                x: 10.0,
                y: 20.0,
                width: 97.0,
                height: 32.0,
                draw_width: 97.0
            })
        );
        // Partly off screen: only what shows.
        assert_eq!(
            shot_area(&bounds(-50.0, 880.0, 200.0, 100.0)),
            Some(ShotArea {
                x: 0.0,
                y: 880.0,
                width: 150.0,
                height: 20.0,
                draw_width: 150.0
            })
        );
        // A page wider than the cap is drawn at the cap.
        let wide = Bounds {
            viewport_width: 3000.0,
            ..bounds(0.0, 0.0, 2800.0, 400.0)
        };
        assert_eq!(shot_area(&wide).unwrap().draw_width, SHOT_POINTS);
        for none in [
            bounds(2000.0, 10.0, 50.0, 50.0),
            bounds(10.0, -200.0, 50.0, 50.0),
            bounds(10.0, 10.0, 1.0, 50.0),
            bounds(10.0, 10.0, 0.0, 0.0),
            bounds(f64::NAN, 10.0, 50.0, 50.0),
        ] {
            assert_eq!(shot_area(&none), None, "{none:?}");
        }
    }

    fn png(width: u32, height: u32, extra: usize) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.resize(bytes.len() + extra, 0);
        bytes
    }

    #[test]
    fn the_picture_is_a_png_of_bounded_size() {
        assert!(shot_ok(&png(192, 64, 100)));
        assert!(shot_ok(&png(SHOT_PIXELS, SHOT_PIXELS, 0)));
        assert!(!shot_ok(&png(SHOT_PIXELS + 1, 64, 0)));
        assert!(!shot_ok(&png(64, 0, 0)));
        assert!(!shot_ok(&png(64, 64, SHOT_BYTES)));
        assert!(!shot_ok(b"\xFF\xD8\xFF\xE0 a jpeg pretending"));
        assert!(!shot_ok(&png(64, 64, 0)[..20]));
        let mut wrong_chunk = png(64, 64, 10);
        wrong_chunk[12..16].copy_from_slice(b"tEXt");
        assert!(!shot_ok(&wrong_chunk));
        assert_eq!(shot_name("button"), "element-button.png");
    }

    #[test]
    fn the_mark_is_only_hex() {
        let good = "0123456789abcdef0123456789abcdef";
        assert_eq!(mark(Some(&json!(good))).as_deref(), Some(good));
        for bad in [
            "",
            "0123456789ABCDEF0123456789ABCDEF",
            "0123456789abcdef0123456789abcde",
            "0123456789abcdef0123456789abcdeg",
            "\"],x[\"0123456789abcdef0123456789a",
        ] {
            assert_eq!(mark(Some(&json!(bad))), None, "{bad}");
        }
        assert_eq!(mark(Some(&json!(7))), None);
    }

    /// The mappings Vite wrote for a 13-line `App.jsx` whose second `<PriceCard …>` is at line 10, column 9: the served
    /// module calls it at line 19, column 36, where React 19's stack points.
    const VITE_MAPPINGS: &str = "AAAA,SAAS,iBAAiB;AAC1B,OAAO;;;AAEP,OAAO,SAAS,MAAM;CACpB,OACE,wBAAC,QAAD,aACE,wBAAC,MAAD,YAAI,eAAgB;;;;WACpB,wBAAC,WAAD;EAAS,WAAU;YAAnB,CACE,wBAAC,WAAD;GAAW,MAAK;GAAU,OAAM;EAAM;;;;YACtC,wBAAC,WAAD;GAAW,MAAK;GAAO,OAAM;EAAO;;;;UAC7B;;;;;SACL;;;;;AAEV";

    fn served(sources: &[&str], mappings: &str) -> String {
        use base64::Engine as _;
        let map = json!({"version": 3, "sources": sources, "mappings": mappings, "names": []}).to_string();
        let body = "x\n".repeat(40);
        format!(
            "{body}//# sourceMappingURL=data:application/json;base64,{}\n",
            base64::engine::general_purpose::STANDARD.encode(map)
        )
    }

    #[test]
    fn a_line_in_the_served_module_maps_to_the_files_own_line() {
        let module = served(&["App.jsx"], VITE_MAPPINGS);
        assert_eq!(original_position(&module, "src/App.jsx", 19, Some(36)), Some((10, 9)));
        // Without a column, the line's first mapping; the file's start maps to its start.
        assert_eq!(original_position(&module, "src/App.jsx", 19, None), Some((10, 9)));
        assert_eq!(original_position(&module, "src/App.jsx", 1, Some(1)), Some((1, 1)));
        // The map may name the file from the project's root, with its query, or the whole path.
        for name in ["src/App.jsx", "/src/App.jsx?t=1", "./src/App.jsx", "/Users/a/web/src/App.jsx"] {
            assert_eq!(
                original_position(&served(&[name], VITE_MAPPINGS), "src/App.jsx", 19, Some(36)),
                Some((10, 9)),
                "{name}"
            );
        }
    }

    #[test]
    fn anything_but_a_readable_inline_map_of_that_file_maps_nothing() {
        let module = served(&["App.jsx"], VITE_MAPPINGS);
        // Another file, a name that only ends the same way, a line with no mapping or past the map.
        assert_eq!(original_position(&module, "src/Other.jsx", 19, Some(36)), None);
        assert_eq!(
            original_position(&served(&["MyApp.jsx"], VITE_MAPPINGS), "src/App.jsx", 19, Some(36)),
            None
        );
        assert_eq!(original_position(&module, "src/App.jsx", 3, Some(1)), None);
        assert_eq!(original_position(&module, "src/App.jsx", 500, None), None);
        assert_eq!(original_position(&module, "src/App.jsx", 0, None), None);
        // No map, a map in its own file, a map that isn't base64 JSON, a malformed segment, a source index out of range.
        assert_eq!(original_position("export {}\n", "src/App.jsx", 1, None), None);
        assert_eq!(
            original_position("x\n//# sourceMappingURL=App.jsx.map\n", "src/App.jsx", 1, None),
            None
        );
        assert_eq!(
            original_position("x\n//# sourceMappingURL=data:application/json;base64,!!!\n", "src/App.jsx", 1, None),
            None
        );
        assert_eq!(original_position(&served(&["App.jsx"], "AA*A"), "src/App.jsx", 1, None), None);
        assert_eq!(original_position(&served(&["App.jsx"], "ACAA"), "src/App.jsx", 1, None), None);
        // A module past the bound isn't read.
        let big = format!("{}{module}", " ".repeat(MODULE_LIMIT));
        assert_eq!(original_position(&big, "src/App.jsx", 19, Some(36)), None);
    }

    #[test]
    fn the_served_address_is_kept_only_for_a_dev_servers_url() {
        let (_scratch, root) = copy();
        let source = |file: &str| {
            let raw = json!({"component": "Card", "source": {"file": file, "line": 3, "column": 5, "approximate": true}}).to_string();
            clean_component(&raw, Some(&root)).unwrap().source.unwrap()
        };
        assert_eq!(
            source("http://lane.localhost:7778/src/components/Card.tsx?t=17").served.as_deref(),
            Some("/src/components/Card.tsx?t=17")
        );
        assert_eq!(
            source("webpack-internal:///(app-pages-browser)/./src/components/Card.tsx").served,
            None
        );
        assert_eq!(source("src/components/Card.tsx").served, None);
        // Never sent to the window.
        let sent = serde_json::to_value(source("http://127.0.0.1:5173/src/components/Card.tsx")).unwrap();
        assert!(sent.get("served").is_none());
    }
}
