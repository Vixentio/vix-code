//! The debug test hook (`docs/security-notes.md` › The debug test hook). Compiled only into debug builds (lib.rs
//! declares and starts it under `debug_assertions`), and active only when the app is launched with
//! `VIXCODE_TEST_HOOK=<absolute folder>`: then it listens on `<folder>/hook.sock` so a local script can check the real
//! window without any screen-control tool. One JSON request per line, one answer per line:
//!
//! - `{"op":"eval","id":…,"script":…}` runs `script` as the body of an async function in the main window's page and
//!   answers its JSON value (awaited when it's a promise).
//! - `{"op":"snapshot","id":…,"path":…}` writes a PNG of the main window's web view to a path inside the folder.
//! - `{"op":"window","id":…}` answers the window's visible, minimized and focused state and its inner size.
//!
//! It adds no command for the page and can't reach native sheets or dialogs (the confirmations stay the person's).

use std::future::Future;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::UnixListener as StdUnixListener;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

const VARIABLE: &str = "VIXCODE_TEST_HOOK";
const SOCKET: &str = "hook.sock";
/// The longest socket path `bind` takes here (`sockaddr_un.sun_path` is 104 bytes on macOS, with its terminating 0).
const SOCKET_PATH_LIMIT: usize = 103;

#[derive(Clone, Copy)]
struct Limits {
    script: usize,
    answer: usize,
    wait: Duration,
}

const LIMITS: Limits = Limits {
    script: 64 * 1024,
    answer: 1024 * 1024,
    wait: Duration::from_secs(10),
};

type Answer<T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send>>;

/// What the hook asks of the window. The app's is `Window` below; the tests use a fake.
trait Page: Send + Sync + 'static {
    /// Runs the wrapped script; answers the JSON text of its value.
    fn eval(&self, script: String) -> Answer<String>;
    /// A PNG of the web view as it's drawn.
    fn snapshot(&self) -> Answer<Vec<u8>>;
    fn window(&self) -> Result<Value, String>;
}

/// Starts the hook when the launcher named a folder; does nothing otherwise.
pub fn start(app: &tauri::AppHandle) {
    let Some(folder) = std::env::var_os(VARIABLE) else { return };
    let listener = prepare(Path::new(&folder)).and_then(|folder| Ok((bind(&folder)?, folder)));
    match listener {
        Ok((listener, folder)) => {
            eprintln!("Test hook listening in {}", folder.display());
            let page: Arc<dyn Page> = Arc::new(Window(app.clone()));
            tauri::async_runtime::spawn(async move {
                if let Err(error) = serve(listener, folder, page, LIMITS).await {
                    eprintln!("Test hook stopped: {error}");
                }
            });
        }
        Err(error) => eprintln!("Test hook off: {error}"),
    }
}

/// The hook's folder: absolute, created 0700 when missing, never a symlink, owned by this user and closed to others.
/// Answers its canonical path.
fn prepare(folder: &Path) -> Result<PathBuf, String> {
    if !folder.is_absolute() {
        return Err(format!("{VARIABLE} must be an absolute path."));
    }
    match std::fs::symlink_metadata(folder) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => std::fs::DirBuilder::new()
            .mode(0o700)
            .create(folder)
            .map_err(|error| format!("Couldn't create the hook folder: {error}"))?,
        Err(error) => return Err(format!("Couldn't read the hook folder: {error}")),
        Ok(_) => {}
    }
    let metadata = std::fs::symlink_metadata(folder).map_err(|error| format!("Couldn't read the hook folder: {error}"))?;
    folder_problem(&metadata, unsafe { libc::geteuid() }).map_or(Ok(()), Err)?;
    std::fs::canonicalize(folder).map_err(|error| format!("Couldn't resolve the hook folder: {error}"))
}

fn folder_problem(metadata: &std::fs::Metadata, user: u32) -> Option<String> {
    if metadata.file_type().is_symlink() {
        Some("The hook folder is a symbolic link.".into())
    } else if !metadata.is_dir() {
        Some("The hook folder isn't a folder.".into())
    } else if metadata.uid() != user {
        Some("The hook folder belongs to another user.".into())
    } else if metadata.mode() & 0o077 != 0 {
        Some("The hook folder is open to other users; it must be 0700.".into())
    } else {
        None
    }
}

/// Binds `<folder>/hook.sock` (0600), replacing a socket an earlier run left. A path longer than `bind` takes is bound
/// in a fresh 0700 folder of this user's temporary folder and renamed into place (connecting follows the file).
fn bind(folder: &Path) -> Result<StdUnixListener, String> {
    let socket = folder.join(SOCKET);
    match std::fs::symlink_metadata(&socket) {
        Ok(metadata) if metadata.file_type().is_socket() => {
            std::fs::remove_file(&socket).map_err(|error| format!("Couldn't remove the old socket: {error}"))?
        }
        Ok(_) => return Err(format!("{} exists and isn't a socket.", socket.display())),
        Err(_) => {}
    }
    let listener = if socket.as_os_str().len() <= SOCKET_PATH_LIMIT {
        StdUnixListener::bind(&socket).map_err(|error| format!("Couldn't listen: {error}"))?
    } else {
        let short = std::env::temp_dir().join(format!("vixcode-hook-{}", &uuid::Uuid::new_v4().simple().to_string()[..12]));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&short)
            .map_err(|error| format!("Couldn't make a short socket folder: {error}"))?;
        let bound = StdUnixListener::bind(short.join("s"))
            .map_err(|error| format!("Couldn't listen: {error}"))
            .and_then(|listener| {
                std::fs::rename(short.join("s"), &socket)
                    .map(|_| listener)
                    .map_err(|error| format!("Couldn't move the socket into the hook folder: {error}"))
            });
        let _ = std::fs::remove_file(short.join("s"));
        let _ = std::fs::remove_dir(&short);
        bound?
    };
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))
        .map_err(|error| format!("Couldn't close the socket: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Couldn't listen: {error}"))?;
    Ok(listener)
}

async fn serve(listener: StdUnixListener, folder: PathBuf, page: Arc<dyn Page>, limits: Limits) -> std::io::Result<()> {
    let listener = UnixListener::from_std(listener)?;
    loop {
        let (stream, _) = listener.accept().await?;
        // The folder is 0700 already; this user's processes only, again.
        if stream.peer_cred().map(|peer| peer.uid()).ok() != Some(unsafe { libc::geteuid() }) {
            continue;
        }
        let (page, folder) = (page.clone(), folder.clone());
        tokio::spawn(async move {
            let _ = connection(stream, &folder, page.as_ref(), limits).await;
        });
    }
}

async fn connection(stream: UnixStream, folder: &Path, page: &dyn Page, limits: Limits) -> std::io::Result<()> {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    loop {
        let mut line = Vec::new();
        let read = (&mut reader).take(limits.script as u64 + 4096).read_until(b'\n', &mut line).await?;
        if read == 0 {
            return Ok(());
        }
        let too_long = line.last() != Some(&b'\n');
        let answer = if too_long {
            json!({ "id": Value::Null, "ok": false, "error": "The request is too long." })
        } else {
            answer(&line, folder, page, limits).await
        };
        let mut text = answer.to_string();
        text.push('\n');
        writer.write_all(text.as_bytes()).await?;
        if too_long {
            return Ok(());
        }
    }
}

async fn answer(line: &[u8], folder: &Path, page: &dyn Page, limits: Limits) -> Value {
    let request: Value = match serde_json::from_slice(line) {
        Ok(request @ Value::Object(_)) => request,
        _ => return json!({ "id": Value::Null, "ok": false, "error": "The request isn't a JSON object." }),
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let result = match request.get("op").and_then(Value::as_str) {
        Some("eval") => match request.get("script").and_then(Value::as_str) {
            Some(script) if script.len() > limits.script => Err("The script is longer than 64 KB.".to_string()),
            Some(script) => within(limits.wait, page.eval(wrap(script)))
                .await
                .and_then(|text| value(&text, limits.answer)),
            None => Err("An eval needs a script.".to_string()),
        },
        Some("snapshot") => match request.get("path").and_then(Value::as_str) {
            Some(path) => match snapshot_target(folder, Path::new(path)) {
                Ok(target) => within(limits.wait, page.snapshot()).await.and_then(|png| save(&target, &png)),
                Err(error) => Err(error),
            },
            None => Err("A snapshot needs a path.".to_string()),
        },
        Some("window") => page.window(),
        _ => Err("Unknown op: use eval, snapshot or window.".to_string()),
    };
    match result {
        Ok(value) => json!({ "id": id, "ok": true, "value": value }),
        Err(error) => json!({ "id": id, "ok": false, "error": error }),
    }
}

async fn within<T>(wait: Duration, answer: Answer<T>) -> Result<T, String> {
    tokio::time::timeout(wait, answer)
        .await
        .unwrap_or_else(|_| Err(format!("The window didn't answer within {} s.", wait.as_secs_f32())))
}

/// The page runs the script as an async function's body and hands back its value as JSON text.
fn wrap(script: &str) -> String {
    format!(
        "const vixcodeHookValue = await (async () => {{\n{script}\n}})();\n\
         return JSON.stringify(vixcodeHookValue === undefined ? null : vixcodeHookValue);"
    )
}

fn value(text: &str, limit: usize) -> Result<Value, String> {
    if text.len() > limit {
        return Err("The value is larger than 1 MB.".into());
    }
    serde_json::from_str(text).map_err(|_| "The value isn't JSON.".into())
}

/// Where a snapshot may go: an absolute `.png` path, without `.` or `..`, in a folder that exists inside the hook folder.
fn snapshot_target(folder: &Path, path: &Path) -> Result<PathBuf, String> {
    let outside = || "The snapshot path must be inside the hook folder.".to_string();
    if !path.is_absolute() || path.extension().and_then(|e| e.to_str()) != Some("png") {
        return Err("The snapshot path must be absolute and end in .png.".into());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err(outside());
    }
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(outside());
    };
    let parent = std::fs::canonicalize(parent).map_err(|_| "The snapshot's folder doesn't exist.".to_string())?;
    if !parent.starts_with(folder) {
        return Err(outside());
    }
    Ok(parent.join(name))
}

fn save(target: &Path, png: &[u8]) -> Result<Value, String> {
    let (width, height) = png_size(png).ok_or("The snapshot isn't a PNG.")?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(target)
        .map_err(|error| format!("Couldn't write the snapshot: {error}"))?;
    file.write_all(png)
        .map_err(|error| format!("Couldn't write the snapshot: {error}"))?;
    Ok(json!({ "path": target, "width": width, "height": height }))
}

/// A PNG's pixel size, from its IHDR chunk.
fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || &png[..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR" {
        return None;
    }
    let number = |at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
    Some((number(16), number(20)))
}

/// The app's main window.
struct Window(tauri::AppHandle);

impl Window {
    fn main(&self) -> Result<tauri::WebviewWindow, String> {
        use tauri::Manager;
        self.0
            .get_webview_window("main")
            .ok_or_else(|| "The main window isn't open.".to_string())
    }
}

impl Page for Window {
    fn eval(&self, script: String) -> Answer<String> {
        let window = self.main();
        Box::pin(async move {
            let window = window?;
            #[cfg(target_os = "macos")]
            {
                let (send, answer) = tokio::sync::oneshot::channel();
                window
                    .with_webview(move |webview| macos::evaluate(webview.inner(), &script, send))
                    .map_err(|error| format!("Couldn't reach the web view: {error}"))?;
                answer
                    .await
                    .unwrap_or_else(|_| Err("The web view went away before it answered.".into()))
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (window, script);
                Err("Not supported here.".into())
            }
        })
    }

    fn snapshot(&self) -> Answer<Vec<u8>> {
        let window = self.main();
        Box::pin(async move {
            let window = window?;
            #[cfg(target_os = "macos")]
            {
                if window.is_minimized().unwrap_or(false) {
                    return Err("The window is minimized; a snapshot needs it on screen.".into());
                }
                if !window.is_visible().unwrap_or(false) {
                    return Err("The window is hidden; a snapshot needs it shown.".into());
                }
                let (send, answer) = tokio::sync::oneshot::channel();
                window
                    .with_webview(move |webview| macos::snapshot(webview.inner(), send))
                    .map_err(|error| format!("Couldn't reach the web view: {error}"))?;
                answer
                    .await
                    .unwrap_or_else(|_| Err("The web view went away before it answered.".into()))
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = window;
                Err("Not supported here.".into())
            }
        })
    }

    fn window(&self) -> Result<Value, String> {
        let window = self.main()?;
        let failed = |error: tauri::Error| error.to_string();
        let size = window.inner_size().map_err(failed)?;
        Ok(json!({
            "visible": window.is_visible().map_err(failed)?,
            "minimized": window.is_minimized().map_err(failed)?,
            "focused": window.is_focused().map_err(failed)?,
            "width": size.width,
            "height": size.height,
            "scaleFactor": window.scale_factor().map_err(failed)?,
        }))
    }
}

/// WKWebView on the main thread (Tauri's `with_webview` runs there), through objc2's `msg_send!`, so no WebKit or AppKit
/// bindings need adding. WebKit calls each completion handler once, on the main thread.
#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::sync::Mutex;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSError, NSString};
    use tokio::sync::oneshot::Sender;

    /// `callAsyncJavaScript:arguments:inFrame:inContentWorld:completionHandler:` (macOS 11): the body is an async
    /// function's, so a returned promise is awaited by WebKit itself, and the value comes back to the handler.
    pub fn evaluate(webview: *mut c_void, body: &str, send: Sender<Result<String, String>>) {
        let send = Mutex::new(Some(send));
        let handler = RcBlock::new(move |result: *mut AnyObject, error: *mut NSError| {
            let Some(send) = send.lock().unwrap().take() else { return };
            // SAFETY: WebKit passes a live result (or nil) and a live error (or nil) for the handler's duration.
            let answer = unsafe {
                if let Some(error) = error.as_ref() {
                    Err(message(error))
                } else {
                    match result.as_ref() {
                        Some(result) if is_string(result) => Ok(text(result)),
                        _ => Err("The script's value isn't JSON-serialisable.".into()),
                    }
                }
            };
            let _ = send.send(answer);
        });
        // SAFETY: `webview` is Tauri's live WKWebView, used on the main thread; WebKit copies the handler block.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let world: Retained<AnyObject> = msg_send![class!(WKContentWorld), pageWorld];
            let body = NSString::from_str(body);
            let none: Option<&AnyObject> = None;
            let _: () = msg_send![
                webview,
                callAsyncJavaScript: &*body,
                arguments: none,
                inFrame: none,
                inContentWorld: &*world,
                completionHandler: &*handler
            ];
        }
    }

    /// `takeSnapshotWithConfiguration:completionHandler:` with no configuration (the whole visible web view), as PNG.
    pub fn snapshot(webview: *mut c_void, send: Sender<Result<Vec<u8>, String>>) {
        let send = Mutex::new(Some(send));
        let handler = RcBlock::new(move |image: *mut AnyObject, error: *mut NSError| {
            let Some(send) = send.lock().unwrap().take() else { return };
            // SAFETY: as above; the image (or nil) is live for the handler's duration.
            let answer = unsafe {
                match (image.as_ref(), error.as_ref()) {
                    (_, Some(error)) => Err(message(error)),
                    (Some(image), None) => png(image).ok_or_else(|| "Couldn't encode the snapshot as PNG.".to_string()),
                    (None, None) => Err("WebKit made no snapshot.".into()),
                }
            };
            let _ = send.send(answer);
        });
        // SAFETY: as in `evaluate`.
        unsafe {
            let webview = &*(webview as *mut AnyObject);
            let none: Option<&AnyObject> = None;
            let _: () = msg_send![webview, takeSnapshotWithConfiguration: none, completionHandler: &*handler];
        }
    }

    /// NSImage → TIFF → NSBitmapImageRep → PNG (`NSBitmapImageFileTypePNG` is 4).
    unsafe fn png(image: &AnyObject) -> Option<Vec<u8>> {
        let tiff: Option<Retained<AnyObject>> = msg_send![image, TIFFRepresentation];
        let tiff = tiff?;
        let rep: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff];
        let rep = rep?;
        let properties: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
        let data: Option<Retained<AnyObject>> = msg_send![&*rep, representationUsingType: 4usize, properties: &*properties];
        let data = data?;
        let length: usize = msg_send![&*data, length];
        let bytes: *const c_void = msg_send![&*data, bytes];
        if bytes.is_null() {
            return None;
        }
        Some(std::slice::from_raw_parts(bytes as *const u8, length).to_vec())
    }

    unsafe fn is_string(object: &AnyObject) -> bool {
        let yes: Bool = msg_send![object, isKindOfClass: class!(NSString)];
        yes.as_bool()
    }

    unsafe fn text(object: &AnyObject) -> String {
        let description: Retained<NSString> = msg_send![object, description];
        description.to_string()
    }

    /// The page's exception message when WebKit gives one, else the error's own description.
    unsafe fn message(error: &NSError) -> String {
        let info: Option<Retained<AnyObject>> = msg_send![error, userInfo];
        let key = NSString::from_str("WKJavaScriptExceptionMessage");
        let thrown: Option<Retained<AnyObject>> = match &info {
            Some(info) => msg_send![&**info, objectForKey: &*key],
            None => None,
        };
        match thrown {
            Some(thrown) if is_string(&thrown) => format!("The script threw: {}", text(&thrown)),
            _ => error.localizedDescription().to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake;

    impl Page for Fake {
        fn eval(&self, script: String) -> Answer<String> {
            Box::pin(async move {
                if script.contains("never") {
                    std::future::pending::<()>().await;
                }
                if script.contains("throw") {
                    return Err("The script threw: no".into());
                }
                if script.contains("huge") {
                    return Ok(format!("\"{}\"", "x".repeat(2048)));
                }
                Ok(json!({ "length": script.len() }).to_string())
            })
        }

        fn snapshot(&self) -> Answer<Vec<u8>> {
            Box::pin(async move { Ok(tiny_png(640, 480)) })
        }

        fn window(&self) -> Result<Value, String> {
            Ok(json!({ "visible": true }))
        }
    }

    const QUICK: Limits = Limits {
        script: 1024,
        answer: 1024,
        wait: Duration::from_millis(200),
    };

    fn folder() -> (PathBuf, impl Drop) {
        struct Gone(PathBuf);
        impl Drop for Gone {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let base = std::env::temp_dir().join(format!("vh-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
        std::fs::create_dir(&base).unwrap();
        let base = std::fs::canonicalize(base).unwrap();
        (base.clone(), Gone(base))
    }

    async fn ask(folder: &Path, request: &str) -> Value {
        answer(request.as_bytes(), folder, &Fake, QUICK).await
    }

    #[test]
    fn a_folder_is_made_private_and_a_shared_or_linked_one_is_refused() {
        let (base, _gone) = folder();
        let made = base.join("hook");
        let prepared = prepare(&made).unwrap();
        assert_eq!(std::fs::metadata(&prepared).unwrap().mode() & 0o777, 0o700);
        assert!(prepare(Path::new("relative/hook")).is_err());

        let shared = base.join("shared");
        std::fs::create_dir(&shared).unwrap();
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(prepare(&shared).unwrap_err().contains("0700"));

        let link = base.join("link");
        std::os::unix::fs::symlink(&made, &link).unwrap();
        assert!(prepare(&link).unwrap_err().contains("symbolic link"));

        let file = base.join("file");
        std::fs::write(&file, "").unwrap();
        assert!(prepare(&file).unwrap_err().contains("isn't a folder"));

        let metadata = std::fs::symlink_metadata(&made).unwrap();
        assert!(folder_problem(&metadata, metadata.uid() + 1).unwrap().contains("another user"));
    }

    #[test]
    fn the_socket_is_private_and_a_long_path_still_binds() {
        let (base, _gone) = folder();
        let short = prepare(&base.join("h")).unwrap();
        drop(bind(&short).unwrap());
        assert_eq!(std::fs::metadata(short.join(SOCKET)).unwrap().mode() & 0o777, 0o600);
        // An old socket is replaced; anything else in its place is refused.
        drop(bind(&short).unwrap());
        let other = prepare(&base.join("o")).unwrap();
        std::fs::write(other.join(SOCKET), "").unwrap();
        assert!(bind(&other).is_err());

        let long = prepare(&base.join("a-folder-name-long-enough-to-push-the-socket-past-what-bind-takes-on-this-mac")).unwrap();
        assert!(long.join(SOCKET).as_os_str().len() > SOCKET_PATH_LIMIT);
        drop(bind(&long).unwrap());
        assert!(std::fs::symlink_metadata(long.join(SOCKET)).unwrap().file_type().is_socket());
    }

    #[test]
    fn snapshots_go_only_inside_the_folder() {
        let (base, _gone) = folder();
        let hook = prepare(&base.join("hook")).unwrap();
        std::fs::create_dir(hook.join("shots")).unwrap();
        assert_eq!(snapshot_target(&hook, &hook.join("shots/a.png")).unwrap(), hook.join("shots/a.png"));
        assert!(snapshot_target(&hook, &hook.join("a.jpg")).is_err());
        assert!(snapshot_target(&hook, Path::new("shots/a.png")).is_err());
        assert!(snapshot_target(&hook, &hook.join("shots/../../a.png")).is_err());
        assert!(snapshot_target(&hook, &base.join("a.png")).is_err());
        assert!(snapshot_target(&hook, &hook.join("missing/a.png")).is_err());
        // A folder inside that links out is outside.
        std::os::unix::fs::symlink(&base, hook.join("out")).unwrap();
        assert!(snapshot_target(&hook, &hook.join("out/a.png")).is_err());
        // A file that is a link isn't followed.
        std::os::unix::fs::symlink(base.join("elsewhere.png"), hook.join("shots/l.png")).unwrap();
        assert!(save(&hook.join("shots/l.png"), &tiny_png(2, 3)).is_err());
        assert!(!base.join("elsewhere.png").exists());
    }

    fn tiny_png(width: u32, height: u32) -> Vec<u8> {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        png.extend_from_slice(&width.to_be_bytes());
        png.extend_from_slice(&height.to_be_bytes());
        png
    }

    #[test]
    fn png_sizes_come_from_the_header() {
        assert_eq!(png_size(&tiny_png(2, 3)), Some((2, 3)));
        assert_eq!(png_size(b"GIF89a"), None);
    }

    #[test]
    fn the_script_is_an_async_body_whose_value_comes_back_as_json() {
        let wrapped = wrap("return 1 + 1;");
        assert!(wrapped.contains("await (async () => {\nreturn 1 + 1;\n})()"));
        assert!(wrapped.ends_with("return JSON.stringify(vixcodeHookValue === undefined ? null : vixcodeHookValue);"));
        assert_eq!(value("[1,\"a\"]", 100).unwrap(), json!([1, "a"]));
        assert!(value("\"long\"", 3).is_err());
        assert!(value("not json", 100).is_err());
    }

    #[tokio::test]
    async fn each_op_answers_with_its_id() {
        let (base, _gone) = folder();
        let hook = prepare(&base.join("hook")).unwrap();
        let script = r#"{"op":"eval","id":"a","script":"return 1"}"#;
        assert_eq!(
            ask(&hook, script).await,
            json!({ "id": "a", "ok": true, "value": { "length": wrap("return 1").len() } })
        );
        let thrown = ask(&hook, r#"{"op":"eval","id":"b","script":"throw"}"#).await;
        assert_eq!(thrown, json!({ "id": "b", "ok": false, "error": "The script threw: no" }));
        let slow = ask(&hook, r#"{"op":"eval","id":"c","script":"never"}"#).await;
        assert!(slow["error"].as_str().unwrap().contains("didn't answer"));
        let huge = ask(&hook, r#"{"op":"eval","id":"d","script":"huge"}"#).await;
        assert!(huge["error"].as_str().unwrap().contains("1 MB"));
        let long = format!(r#"{{"op":"eval","id":"e","script":"{}"}}"#, "x".repeat(2000));
        assert!(ask(&hook, &long).await["error"].as_str().unwrap().contains("64 KB"));

        let path = hook.join("shot.png");
        let request = json!({ "op": "snapshot", "id": 7, "path": path }).to_string();
        let shot = ask(&hook, &request).await;
        assert_eq!(
            shot,
            json!({ "id": 7, "ok": true, "value": { "path": path, "width": 640, "height": 480 } })
        );
        assert_eq!(std::fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        let outside = json!({ "op": "snapshot", "id": 8, "path": base.join("x.png") }).to_string();
        assert_eq!(ask(&hook, &outside).await["ok"], json!(false));

        assert_eq!(ask(&hook, r#"{"op":"window","id":"w"}"#).await["value"], json!({ "visible": true }));
        assert_eq!(ask(&hook, r#"{"op":"answer","id":"q"}"#).await["ok"], json!(false));
        assert_eq!(ask(&hook, "[]").await["ok"], json!(false));
    }

    #[tokio::test]
    async fn the_socket_speaks_one_line_per_request_and_drops_an_overlong_one() {
        let (base, _gone) = folder();
        let hook = prepare(&base.join("hook")).unwrap();
        let listener = bind(&hook).unwrap();
        tokio::spawn(serve(listener, hook.clone(), Arc::new(Fake), QUICK));
        let stream = UnixStream::connect(hook.join(SOCKET)).await.unwrap();
        let (reader, mut writer) = stream.into_split();
        let mut lines = BufReader::new(reader).lines();
        writer
            .write_all(b"{\"op\":\"window\",\"id\":1}\n{\"op\":\"window\",\"id\":2}\n")
            .await
            .unwrap();
        for id in [1, 2] {
            let line: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(line["id"], json!(id));
        }
        writer.write_all(&vec![b'x'; QUICK.script + 4096 + 100]).await.unwrap();
        let line: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(line["error"], json!("The request is too long."));
        assert!(lines.next_line().await.unwrap().is_none());
    }
}
