//! An HTML file of a lane's copy, shown as a page in a window of its own (`docs/security-notes.md` › An HTML file of a
//! change).
//!
//! The page is whatever the agent wrote, so its window reaches nothing: no command of the app (its label is in no
//! capability), no other page, and no network. Vix Code serves the file and what it names from the lane's copy itself,
//! on 127.0.0.1, and four things keep the page there. Each stops something the others let by;
//! `scripts/check-file-preview-webkit.swift` tries them in real WebKit.
//!
//! - **The window's proxy is that same listener** (`answer`), so every connection WebKit makes for the page, also the
//!   one it opens ahead when a link is clicked, comes here with the name still unresolved. It answers one made-up name
//!   and refuses the rest, so not even a look-up leaves the computer. WebKit uses no proxy for this computer's own
//!   addresses: a pressed link to one, or a preconnect a script adds, opens a connection there and closes it with
//!   nothing sent.
//! - **The content security policy** (`file_preview_policy.txt`) refuses connections, frames, forms and workers, and
//!   scripts unless the person turned them on for this file.
//! - **WebKit's content rules** (`file_preview_rules.json`) refuse every request but to a made-up name, also the ones
//!   the policy doesn't know (a 3D model's).
//! - **WebRTC, which uses none of these**, is turned off before a page with scripts loads.
//!
//! A macOS where the rules or that switch can't be set doesn't show the page.
//!
//! A page a team shared opens in the same window (`show_held`), from its text alone and never with scripts.

use std::convert::Infallible;
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::header::{HeaderValue, CONTENT_TYPE, HOST};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use tauri::{AppHandle, Manager, State};
use tokio::net::TcpListener;
use tokio::sync::{watch, Semaphore};
use url::Url;
use uuid::Uuid;

use crate::base_diff::{allowed, checked_copy, read_bounded};
use crate::failure::Failure;
use crate::terminal::Terminals;

const POLICY: &str = include_str!("file_preview_policy.txt");
const RULES: &str = include_str!("file_preview_rules.json");
const LABEL_PREFIX: &str = "file-preview-";
/// The most of one file that's served; a video may be larger.
const FILE_BYTES: usize = 8 * 1024 * 1024;
const VIDEO_BYTES: usize = 32 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 32;

fn refused() -> Failure {
    Failure::invalid("That isn’t an HTML file of this agent’s copy.")
}

fn failed() -> Failure {
    Failure::new("filePreviewFailed", "Vix Code couldn’t open the preview window.")
}

fn is_page(path: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}

/// What a file the page names is served as. Anything else, another page included, isn't served.
fn resource_type(path: &str) -> Option<&'static str> {
    Some(match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        _ => return None,
    })
}

/// Where a page's bytes come from.
enum Source {
    /// A lane's copy: the page and the files it names, as they are now.
    Copy(PathBuf),
    /// A page a team shared (`team_page.rs`): its text, and nothing beside it.
    Held(Bytes),
}

/// One page being shown.
struct Page {
    source: Source,
    /// The file, from the copy's root; a held page's own made-up name.
    path: String,
    /// `<random>.localhost:<port>`: the only name the listener answers to. Nothing else on this computer knows it.
    authority: String,
    policy: HeaderValue,
}

impl Page {
    fn new(root: PathBuf, path: String, port: u16, scripts: bool) -> Result<Self, Failure> {
        if !allowed(&path) || !is_page(&path) {
            return Err(refused());
        }
        checked_copy(&root)?;
        // Also refuses links, folders and what's too large, before a window opens.
        read_bounded(&root, &path, FILE_BYTES)?;
        Self::of(Source::Copy(root), path, port, scripts)
    }

    fn of(source: Source, path: String, port: u16, scripts: bool) -> Result<Self, Failure> {
        let authority = format!("{}.localhost:{port}", Uuid::new_v4().simple());
        let policy = policy(&format!("http://{authority}"), scripts);
        Ok(Page {
            source,
            path,
            authority,
            policy: HeaderValue::from_str(&policy).map_err(|_| failed())?,
        })
    }

    fn address(&self) -> Result<Url, Failure> {
        let mut url = Url::parse(&format!("http://{}/", self.authority)).map_err(|_| failed())?;
        url.path_segments_mut().map_err(|()| failed())?.clear().extend(self.path.split('/'));
        Ok(url)
    }

    /// The bytes and type of `target` (a request's path), or None: the page itself, or a file of a known type in the
    /// copy, under the comparison's own rules (`allowed`, no links, bounded).
    fn file(&self, target: &str) -> Option<(Vec<u8>, &'static str)> {
        let path = decoded(target.strip_prefix('/')?)?;
        let root = match &self.source {
            Source::Copy(root) => root,
            Source::Held(html) => return (path == self.path).then(|| (html.to_vec(), "text/html; charset=utf-8")),
        };
        let (kind, limit) = if path == self.path {
            ("text/html; charset=utf-8", FILE_BYTES)
        } else {
            let kind = resource_type(&path)?;
            (kind, if kind.starts_with("video/") { VIDEO_BYTES } else { FILE_BYTES })
        };
        if !allowed(&path) || checked_copy(root).is_err() {
            return None;
        }
        let bytes = read_bounded(root, &path, limit).ok()?;
        (bytes.len() <= limit).then_some((bytes, kind))
    }
}

fn policy(origin: &str, scripts: bool) -> String {
    let (sources, allow) = if scripts {
        (format!("{origin} 'unsafe-inline' 'unsafe-eval'"), " allow-scripts")
    } else {
        ("'none'".into(), "")
    };
    POLICY
        .trim()
        .replace("{origin}", origin)
        .replace("{scripts}", &sources)
        .replace("{allow}", allow)
}

/// `%20` and the like as the bytes they stand for; None for a broken escape or bytes that aren't UTF-8.
fn decoded(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let digit = |byte: Option<u8>| (byte? as char).to_digit(16);
        out.push((digit(bytes.next())? * 16 + digit(bytes.next())?) as u8);
    }
    String::from_utf8(out).ok()
}

/// The page's own address, with any query or fragment, and the empty page the window starts on. Links to other pages,
/// here or elsewhere, open nothing.
fn may_show(page: &Url, url: &Url) -> bool {
    let bare = |url: &Url| {
        let mut url = url.clone();
        url.set_query(None);
        url.set_fragment(None);
        url
    };
    url.as_str() == "about:blank" || bare(url) == bare(page)
}

fn plain(status: StatusCode) -> Response<Full<Bytes>> {
    let mut response = Response::new(Full::default());
    *response.status_mut() = status;
    response
}

/// A request from the window: as its proxy (`CONNECT`), only for the page's own name, and then for the page's files.
async fn answer(page: Arc<Page>, mut request: Request<Incoming>) -> Response<Full<Bytes>> {
    if request.method() == Method::CONNECT {
        if request.uri().authority().map(|name| name.as_str()) != Some(page.authority.as_str()) {
            return plain(StatusCode::FORBIDDEN);
        }
        let upgrade = hyper::upgrade::on(&mut request);
        tokio::spawn(async move {
            if let Ok(tunnel) = upgrade.await {
                let service = service_fn(move |request| {
                    let page = page.clone();
                    async move { Ok::<_, Infallible>(files(page, request).await) }
                });
                let _ = hyper::server::conn::http1::Builder::new().serve_connection(tunnel, service).await;
            }
        });
        return plain(StatusCode::OK);
    }
    files(page, request).await
}

async fn files(page: Arc<Page>, request: Request<Incoming>) -> Response<Full<Bytes>> {
    let mut hosts = request.headers().get_all(HOST).iter();
    if hosts.next().map(HeaderValue::as_bytes) != Some(page.authority.as_bytes()) || hosts.next().is_some() {
        return plain(StatusCode::FORBIDDEN);
    }
    if request.method() != Method::GET {
        return plain(StatusCode::METHOD_NOT_ALLOWED);
    }
    let target = request.uri().path().to_owned();
    let policy = page.policy.clone();
    let found = tokio::task::spawn_blocking(move || page.file(&target)).await.ok().flatten();
    let mut response = match found {
        None => plain(StatusCode::NOT_FOUND),
        Some((bytes, kind)) => {
            let mut response = Response::new(Full::new(Bytes::from(bytes)));
            response.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(kind));
            response
        }
    };
    let headers = response.headers_mut();
    headers.insert("content-security-policy", policy);
    for (name, value) in [
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", "nosniff"),
        ("x-dns-prefetch-control", "off"),
        // The sandboxed page's origin is opaque ("null"); fonts and module scripts are asked for with it.
        ("access-control-allow-origin", "null"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

/// Answers until `closed` is told or dropped.
async fn serve(listener: TcpListener, page: Arc<Page>, mut closed: watch::Receiver<()>) {
    let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    loop {
        let accepted = tokio::select! {
            _ = closed.changed() => return,
            accepted = async {
                let slot = slots.clone().acquire_owned().await;
                (slot, listener.accept().await)
            } => accepted,
        };
        let (Ok(slot), Ok((stream, _))) = accepted else {
            tokio::time::sleep(Duration::from_millis(250)).await;
            continue;
        };
        let (page, mut closed) = (page.clone(), closed.clone());
        tokio::spawn(async move {
            let _slot = slot;
            let service = service_fn(|request| {
                let page = page.clone();
                async move { Ok::<_, Infallible>(answer(page, request).await) }
            });
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(30))
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::select! {
                _ = closed.changed() => (),
                _ = connection => (),
            }
        });
    }
}

/// Shows an HTML file of the lane's copy, as it is now, in a window of its own, in place of the one before.
/// `scripts` is the person's choice for this file, this time.
#[tauri::command]
pub(crate) async fn file_preview_open(
    app: AppHandle,
    terminals: State<'_, Arc<Terminals>>,
    thread: Uuid,
    path: String,
    scripts: bool,
) -> Result<(), Failure> {
    let root = terminals.lane_copy(thread).ok_or_else(refused)?;
    let title = format!("{} · preview", named(path.rsplit('/').next().unwrap_or_default()));
    show(app, title, scripts, |port| Page::new(root, path, port, scripts)).await
}

/// A page a team shared, or one about to be, in the same window: its scripts never run, and it brings no other file.
pub(crate) async fn show_held(app: AppHandle, title: &str, html: String) -> Result<(), Failure> {
    let source = Source::Held(html.into());
    show(app, format!("{} · team page", named(title)), false, |port| {
        Page::of(source, "page.html".into(), port, false)
    })
    .await
}

async fn show(app: AppHandle, title: String, scripts: bool, page: impl FnOnce(u16) -> Result<Page, Failure>) -> Result<(), Failure> {
    if !cfg!(target_os = "macos") {
        return Err(Failure::new(
            "filePreviewUnsupported",
            "Previews of HTML files are available on macOS.",
        ));
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.map_err(|_| failed())?;
    let port = listener.local_addr().map_err(|_| failed())?.port();
    let page = Arc::new(page(port)?);
    let address = page.address()?;
    close_all(&app);

    let blank = Url::parse("about:blank").map_err(|_| failed())?;
    let proxy = Url::parse(&format!("http://127.0.0.1:{port}")).map_err(|_| failed())?;
    let shown = address.clone();
    let mut window = tauri::WebviewWindowBuilder::new(
        &app,
        format!("{LABEL_PREFIX}{}", Uuid::new_v4().simple()),
        tauri::WebviewUrl::External(blank),
    )
    .title(title)
    .inner_size(1120.0, 800.0)
    .min_inner_size(360.0, 280.0)
    .proxy_url(proxy)
    .on_navigation(move |url| may_show(&shown, url))
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_download(|_, _| false)
    .incognito(true)
    .disable_drag_drop_handler()
    .devtools(cfg!(debug_assertions));
    if !scripts {
        window = window.disable_javascript();
    }
    let window = window.build().map_err(|_| failed())?;
    if !locked(&window, scripts).await {
        let _ = window.destroy();
        return Err(Failure::new(
            "filePreviewLocks",
            if scripts {
                "This macOS can’t run the page’s scripts with the network off. Preview it with scripts off."
            } else {
                "This macOS can’t show the page with the network off."
            },
        ));
    }
    let (close, closed) = watch::channel(());
    tokio::spawn(serve(listener, page, closed));
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let _ = close.send(());
        }
    });
    if window.navigate(address).is_err() {
        let _ = window.destroy();
        return Err(failed());
    }
    Ok(())
}

fn named(name: &str) -> String {
    crate::preview_window::line(Some(&serde_json::Value::String(name.into())), 80).unwrap_or_else(|| "Page".into())
}

/// Every such window: before another opens, and at quit.
pub(crate) fn close_all(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(LABEL_PREFIX) {
            let _ = window.destroy();
        }
    }
}

/// Sets the content rules on the window, and turns WebRTC off when scripts will run. True only when WebKit took both.
#[cfg(target_os = "macos")]
async fn locked(window: &tauri::WebviewWindow, scripts: bool) -> bool {
    let (send, answer) = tokio::sync::oneshot::channel();
    let asked = window.with_webview(move |webview| {
        if scripts && !macos::without_webrtc(webview.inner()) {
            return;
        }
        macos::rules(webview.controller(), RULES, move |set| {
            let _ = send.send(set);
        });
    });
    asked.is_ok() && matches!(tokio::time::timeout(Duration::from_secs(10), answer).await, Ok(Ok(true)))
}

#[cfg(not(target_os = "macos"))]
async fn locked(_window: &tauri::WebviewWindow, _scripts: bool) -> bool {
    let _ = RULES;
    false
}

/// WebKit on the main thread (Tauri's `with_webview` runs there), through `msg_send!` as in `preview_window.rs`.
#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use objc2_foundation::{NSError, NSString};

    /// WebKit has no public switch for WebRTC, so both selectors are asked for before they're sent. True when WebKit
    /// says it's off.
    pub fn without_webrtc(webview: *mut c_void) -> bool {
        // SAFETY: Tauri's live WKWebView; both selectors take or answer a BOOL. The configuration is a copy, its
        // preferences the view's own.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let configuration: Retained<AnyObject> = msg_send![webview, configuration];
            let preferences: Retained<AnyObject> = msg_send![&*configuration, preferences];
            let sets: Bool = msg_send![&*preferences, respondsToSelector: sel!(_setPeerConnectionEnabled:)];
            let tells: Bool = msg_send![&*preferences, respondsToSelector: sel!(_peerConnectionEnabled)];
            if !sets.as_bool() || !tells.as_bool() {
                return false;
            }
            let _: () = msg_send![&*preferences, _setPeerConnectionEnabled: Bool::NO];
            let on: Bool = msg_send![&*preferences, _peerConnectionEnabled];
            !on.as_bool()
        }
    }

    /// Compiles `rules` and adds them to the view's content controller; `done` hears whether they're there.
    pub fn rules(controller: *mut c_void, rules: &str, done: impl FnOnce(bool) + 'static) {
        // SAFETY: Tauri's live WKUserContentController, kept by the block until WebKit has answered; WebKit passes a
        // live rule list or nil, once, on the main thread.
        unsafe {
            let Some(controller) = Retained::retain(controller as *mut AnyObject) else {
                return done(false);
            };
            let store: Option<Retained<AnyObject>> = msg_send![class!(WKContentRuleListStore), defaultStore];
            let Some(store) = store else { return done(false) };
            let done = Mutex::new(Some(done));
            let handler = RcBlock::new(move |list: *mut AnyObject, _error: *mut NSError| {
                let Some(done) = done.lock().unwrap().take() else { return };
                if let Some(list) = list.as_ref() {
                    let _: () = msg_send![&*controller, addContentRuleList: list];
                }
                done(!list.is_null());
            });
            let (name, rules) = (NSString::from_str("file-preview"), NSString::from_str(rules));
            let _: () = msg_send![
                &*store,
                compileContentRuleListForIdentifier: &*name,
                encodedContentRuleList: &*rules,
                completionHandler: &*handler
            ];
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::base_diff::tests::Repo;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    fn page(repo: &Repo, path: &str, scripts: bool) -> Result<Page, Failure> {
        Page::new(repo.0.clone(), path.into(), 4321, scripts)
    }

    /// A page a team shared is its own text at one address: no file of this computer, and the policy of a page without
    /// scripts.
    #[test]
    fn a_held_page_answers_its_text_and_nothing_else() {
        let page = Page::of(Source::Held("<p>Hello".into()), "page.html".into(), 4321, false).unwrap();
        assert_eq!(page.file("/page.html"), Some((b"<p>Hello".to_vec(), "text/html; charset=utf-8")));
        for path in [
            "/",
            "/style.css",
            "/page.html/",
            "/../page.html",
            "//page.html",
            "/etc/hosts",
            "/PAGE.html",
        ] {
            assert_eq!(page.file(path), None, "{path}");
        }
        let policy = page.policy.to_str().unwrap();
        assert!(policy.contains("script-src 'none'") && policy.ends_with("; sandbox"), "{policy}");
    }

    #[test]
    fn only_an_html_file_of_the_copy_opens() {
        let repo = Repo::new();
        repo.write("report.html", b"<p>Hello");
        repo.write("notes.txt", b"Hello");
        repo.write(".env.html", b"KEY=1");
        repo.write("large.html", &vec![b' '; FILE_BYTES + 1]);
        assert!(page(&repo, "report.html", false).is_ok());
        for path in [
            "notes.txt",
            "missing.html",
            "../report.html",
            "/etc/a.html",
            ".git/a.html",
            ".env.html",
            "large.html",
            "",
        ] {
            assert!(page(&repo, path, false).is_err(), "{path}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", repo.0.join("link.html")).unwrap();
            assert!(page(&repo, "link.html", false).is_err());
        }
    }

    #[test]
    fn the_page_gets_the_files_it_names_and_nothing_secret_or_unknown() {
        let repo = Repo::new();
        std::fs::create_dir_all(repo.0.join("docs/a b")).unwrap();
        repo.write("docs/a b/page.html", b"<p>Hello");
        repo.write("docs/style.css", b"p{}");
        repo.write("other.html", b"<p>Other");
        repo.write("data.json", b"{}");
        repo.write("secrets.js", b"1");
        repo.write("big.png", &vec![0; FILE_BYTES + 1]);
        repo.write("big.mp4", &vec![0; FILE_BYTES + 1]);
        let page = page(&repo, "docs/a b/page.html", false).unwrap();
        assert!(page.address().unwrap().as_str().ends_with(".localhost:4321/docs/a%20b/page.html"));
        assert_eq!(
            page.file("/docs/a%20b/page.html").unwrap(),
            (b"<p>Hello".to_vec(), "text/html; charset=utf-8")
        );
        assert_eq!(page.file("/docs/style.css").unwrap().1, "text/css; charset=utf-8");
        assert_eq!(page.file("/big.mp4").unwrap().1, "video/mp4");
        for target in [
            "/other.html",
            "/data.json",
            "/secrets.js",
            "/big.png",
            "/docs",
            "/",
            "",
            "/docs/%2e%2e/docs/style.css",
            "/..%2fx.css",
            "//docs/style.css",
            "/docs/style.css%00",
            "/docs/%zz.css",
            "/.git/x.css",
            "/missing.css",
        ] {
            assert!(page.file(target).is_none(), "{target}");
        }
    }

    #[test]
    fn scripts_run_only_when_the_person_turned_them_on_and_nothing_connects_either_way() {
        let off = policy("http://a.localhost:1", false);
        let on = policy("http://a.localhost:1", true);
        assert!(off.contains("script-src 'none';") && off.ends_with("; sandbox"));
        assert!(on.contains("script-src http://a.localhost:1 'unsafe-inline' 'unsafe-eval';") && on.ends_with("; sandbox allow-scripts"));
        for policy in [off, on] {
            assert!(!policy.contains(['{', '}', '*', '\n']));
            for part in [
                "default-src",
                "connect-src",
                "frame-src",
                "worker-src",
                "object-src",
                "form-action",
                "base-uri",
                "frame-ancestors",
            ] {
                assert!(policy.contains(&format!("{part} 'none'")), "{part}");
            }
        }
    }

    #[test]
    fn the_window_stays_on_its_page() {
        let page = Url::parse("http://a.localhost:1/docs/page.html").unwrap();
        for (url, shown) in [
            ("about:blank", true),
            ("http://a.localhost:1/docs/page.html#part", true),
            ("http://a.localhost:1/docs/page.html?tab=2", true),
            ("http://a.localhost:1/other.html", false),
            ("http://a.localhost:2/docs/page.html", false),
            ("https://a.localhost:1/docs/page.html", false),
            ("https://example.test/", false),
            ("about:srcdoc", false),
            ("file:///etc/hosts", false),
            ("data:text/html,x", false),
            ("tauri://localhost/", false),
            ("mailto:a@example.test", false),
        ] {
            assert_eq!(may_show(&page, &Url::parse(url).unwrap()), shown, "{url}");
        }
    }

    #[test]
    fn the_rules_block_everything_but_a_made_up_name() {
        let rules: serde_json::Value = serde_json::from_str(RULES).unwrap();
        assert_eq!(rules.as_array().unwrap().len(), 2);
        assert_eq!(
            rules[0],
            serde_json::json!({ "trigger": { "url-filter": ".*" }, "action": { "type": "block" } })
        );
        // `Page::authority`'s own form. Such a name goes to the window's proxy, which answers one.
        assert_eq!(rules[1]["trigger"]["url-filter"], r"^http://[0-9a-f]+\.localhost:[0-9]+/");
    }

    async fn ask(port: u16, words: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.unwrap();
        stream.write_all(words.as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut answer)).await;
        String::from_utf8_lossy(&answer).into_owned()
    }

    #[tokio::test]
    async fn the_listener_answers_its_own_name_alone_directly_and_as_the_windows_proxy() {
        let repo = Repo::new();
        repo.write("report.html", b"<p>Hello");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let page = Arc::new(Page::new(repo.0.clone(), "report.html".into(), port, false).unwrap());
        let own = page.authority.clone();
        let (close, closed) = watch::channel(());
        let served = tokio::spawn(serve(listener, page, closed));

        let get = |host: &str| format!("GET /report.html HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
        let direct = ask(port, &get(&own)).await;
        assert!(direct.starts_with("HTTP/1.1 200") && direct.ends_with("<p>Hello"), "{direct}");
        assert!(direct.contains("content-security-policy: default-src 'none'"));
        let tunnelled = ask(port, &format!("CONNECT {own} HTTP/1.1\r\nHost: {own}\r\n\r\n{}", get(&own))).await;
        assert!(
            tunnelled.starts_with("HTTP/1.1 200") && tunnelled.ends_with("<p>Hello"),
            "{tunnelled}"
        );

        for host in [format!("127.0.0.1:{port}"), format!("localhost:{port}"), "example.test".into()] {
            assert!(ask(port, &get(&host)).await.starts_with("HTTP/1.1 403"), "{host}");
        }
        for name in ["example.test:443".to_string(), format!("127.0.0.1:{port}"), format!("x{own}")] {
            let answer = ask(
                port,
                &format!("CONNECT {name} HTTP/1.1\r\nHost: {name}\r\nConnection: close\r\n\r\n"),
            )
            .await;
            assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
        }
        // Asked as a plain proxy, without a tunnel.
        let plain = ask(
            port,
            "GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n",
        )
        .await;
        assert!(plain.starts_with("HTTP/1.1 403"));
        let post = ask(
            port,
            &format!("POST /report.html HTTP/1.1\r\nHost: {own}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(post.starts_with("HTTP/1.1 405"));

        close.send(()).unwrap();
        served.await.unwrap();
        // A program another test is just starting holds a copy of this process's sockets until it runs.
        let gone = async {
            while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.is_ok() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(5), gone)
            .await
            .expect("the listener is gone");
    }

    /// For `scripts/check-file-preview-webkit.swift`: serves its folder with the real listener until it goes.
    #[tokio::test]
    #[ignore = "started by scripts/check-file-preview-webkit.swift"]
    async fn serve_for_webkit() {
        let root = PathBuf::from(std::env::var("FILE_PREVIEW_ROOT").unwrap());
        let scripts = std::env::var("FILE_PREVIEW_SCRIPTS").is_ok();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let page = Arc::new(Page::new(root, "docs/page.html".into(), port, scripts).unwrap());
        println!("PAGE {}", page.address().unwrap());
        let (_close, closed) = watch::channel(());
        let _ = tokio::time::timeout(Duration::from_secs(120), serve(listener, page, closed)).await;
    }
}
