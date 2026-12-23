//! Invented pictures and a server on this computer: no test asks GitHub anything.
use super::*;
use crate::testing::{http_server, Reply, Server};

// The pictures: two flat colours, one above the other, or plain white.

/// 200 by 100, with a comment in it.
const PNG: &str = "\
iVBORw0KGgoAAAANSUhEUgAAAMgAAABkCAIAAABM5OhcAAAAD3RFWHRDb21tZW50AG1hZGUgdXB8BcTBAAAA1UlEQVR42u3UQQ0AIAwEQYqaakIJElFSHbXAg4TPjITL5q\
J2DnhtmgBhISyEBcJCWAgLhIWwEBYIC2EhLBAWwkJYICyEhbBAWAgLYYGwEBbCAmEhLIQFwkJYCAuEhbAQFggLYSEsEBbCQlggLISFsEBYCAthgbAQFsKCG5HrWAGPhbAQ\
FggLYSEsEBbCQlggLISFsEBYCAthgbAQFsICYSEshAXCQlgIC4SFsBAWCAthISwQFsJCWCAshIWwQFgIC2GBsBAWwgJhISyEBcJCWAgLhMUfDT6TA5fz5ejkAAAAAElFTk\
SuQmCC";
/// With Exif words in it.
const JPEG: &str = "\
/9j/4AAQSkZJRgABAQAAAQABAAD/4QAqRXhpZgAATU0AKgAAAAgAAQEOAAIAAAAIAAAAGgAAAABtYWRlIHVwAP/bAEMADQkKCwoIDQsKCw4ODQ8TIBUTEhITJxweFyAuKT\
EwLiktLDM6Sj4zNkY3LC1AV0FGTE5SU1IyPlphWlBgSlFST//bAEMBDg4OExETJhUVJk81LTVPT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09P\
T09PT09PT//AABEIABAAEAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHIn\
EUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmq\
srO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBA\
ABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SF\
hoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/ALVFc5RT/wBX/wDp5+H/AA\
To/tn+5+P/AAD/2Q==";
/// Two frames.
const GIF: &str = "\
R0lGODlhEAAQAIEAAOZ4KChayAAAAAAAACH5BAAKAAAALAAAAAAQABAAAAgnAAEIHEiwoMGDCBMqXMiwocOHCANInEixosWLGDNq3Mixo8ePGAMCACH5BAEKAAEALAAAAA\
AQABAAgQCgPAAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAOw==";
const WEBP: &str = "UklGRioAAABXRUJQVlA4TB0AAAAvD8ADAA9wD62j+B4Mef6jBWLBJH/pzilE9D9nBAA=";
/// 1024 by 1024, one bit a pixel: the most that is decoded.
#[cfg(target_os = "macos")]
const MOST: &str = "\
iVBORw0KGgoAAAANSUhEUgAABAAAAAQAAQAAAABXZhYuAAACG0lEQVR42u3OMQEAAAgDoGn/zhpjDyRgLl0bAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ\
EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB\
AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ\
EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB\
AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ\
EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBgbIHli0I/0LJxPEA\
AAAASUVORK5CYII=";
/// One pixel more.
const OVER: &str = "\
iVBORw0KGgoAAAANSUhEUgAABAEAAAQBAQAAAABz+K61AAACIUlEQVR42u3OQQEAAAQEMDSXnBj32RKsr7J2Ks3AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM\
DAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA\
wMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM\
DAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA\
wMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM\
DAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAIOUBQgEJ\
gofFh4UAAAAASUVORK5CYII=";
/// A few bytes that say 60000 by 60000.
const BOMB: &str = "\
iVBORw0KGgoAAAANSUhEUgAA6mAAAOpgCAIAAAAPsOIVAAAAGklEQVR4nO3BAQ0AAADCoPdPbQ8HFAAAAPBuEAAAAUueozwAAAAASUVORK5CYII=";

const PAGE: &str = "https://github.com/acme/web/pull/128";
const ADA: &str = "https://avatars.githubusercontent.com/u/1001?s=96&v=4";
const DAY: Duration = Duration::from_secs(24 * 60 * 60);

fn bytes(picture: &str) -> Vec<u8> {
    STANDARD.decode(picture).unwrap()
}

fn picture(kind: &str) -> Reply {
    Reply::bytes(200, "image/png", bytes(kind))
}

/// The pictures of a page with ada and grace on it, fetched by the app's own client from `server`.
fn avatars(server: &Server, timeout: Duration) -> Avatars {
    let base = server.url.clone();
    let get = public_get(public_client(timeout).https_only(false), MOST_BYTES).unwrap();
    let fetch: Fetch = Box::new(move |address| get(address.replace("https://avatars.githubusercontent.com", &base)));
    let folder = std::env::temp_dir()
        .join(format!("vix-avatars-{}", uuid::Uuid::new_v4()))
        .join("Avatars");
    let avatars = Avatars::with(folder, Some(fetch));
    let mut page = json!({"url": PAGE, "pictures": {"ada": ADA, "grace": "https://avatars.githubusercontent.com/u/1002?s=96"}});
    avatars.take(&mut page);
    assert_eq!(
        page,
        json!({"url": PAGE, "pictures": ["ada", "grace"]}),
        "the window gets no address"
    );
    avatars
}

#[cfg(target_os = "macos")]
fn files(avatars: &Avatars) -> Vec<PathBuf> {
    let list = std::fs::read_dir(&avatars.folder).unwrap();
    list.map(|file| file.unwrap().path()).collect()
}

fn aged(file: &Path, age: Duration) {
    let file = std::fs::File::options().write(true).open(file).unwrap();
    file.set_modified(SystemTime::now() - age).unwrap();
}

#[test]
fn only_a_persons_picture_on_githubs_own_host_is_an_address() {
    assert_eq!(address(ADA).unwrap().as_str(), ADA);
    for other in [
        "http://avatars.githubusercontent.com/u/1",
        "https://avatars.githubusercontent.com:8443/u/1",
        "https://ada@avatars.githubusercontent.com/u/1",
        "https://avatars.githubusercontent.com.evil.example/u/1",
        "https://evil.example/avatars.githubusercontent.com/u/1",
        "https://raw.githubusercontent.com/u/1",
        "https://avatars.githubusercontent.com./u/1",
        "https://avatars.githubusercontent.com/u/1/../../acme/web",
        "https://avatars.githubusercontent.com/u/ada",
        "https://avatars.githubusercontent.com/u/",
        "https://avatars.githubusercontent.com/in/1",
        "https://avatars.githubusercontent.com/u/1#x",
        "https://avatars.githubusercontent.com/u/1\n",
        "https://127.0.0.1/u/1",
        "file:///u/1",
        "",
    ] {
        assert!(address(other).is_none(), "{other}");
    }
    assert!(address(&format!("{ADA}&u={}", "a".repeat(600))).is_none());
}

#[test]
fn the_people_are_githubs_own_users_once_each_and_bounded() {
    let user = |login: &str, id: u32| json!({"login": login, "__typename": "User", "avatarUrl": format!("https://avatars.githubusercontent.com/u/{id}?v=4")});
    let mut pull = json!({
        "author": user("ada", 1),
        "mergedBy": {"login": "robot", "__typename": "Bot", "avatarUrl": "https://avatars.githubusercontent.com/u/9"},
        "reviewRequests": {"nodes": [{"requestedReviewer": user("grace", 2)}, {"requestedReviewer": {}}]},
        "reviews": {"nodes": [{"author": user("ada", 3)}, {"author": null}]},
        "comments": {"nodes": [{"author": {"login": "eve", "__typename": "User", "avatarUrl": "https://evil.example/u/4"}}]},
        "reviewThreads": {"nodes": [{"comments": {"nodes": [{"author": user("linus", 5)}]}}]},
        "commits": {"nodes": [{"commit": {"authors": {"nodes": [{"name": "Tove", "user": user("tove", 6)}, {"name": "ada", "user": null}]}}}]}
    });
    let found = addresses(&pull);
    let names: Vec<&str> = found.iter().map(|(name, _)| name.as_str()).collect();
    assert_eq!(names, ["ada", "grace", "linus", "tove"]);
    assert_eq!(found[0].1, "https://avatars.githubusercontent.com/u/1?v=4");
    pull["comments"]["nodes"] = (0..100).map(|n| json!({"author": user(&format!("p{n}"), n)})).collect();
    assert_eq!(addresses(&pull).len(), PEOPLE);
}

#[test]
fn a_kind_is_what_the_bytes_say() {
    for (picture, kind) in [(PNG, Kind::Png), (JPEG, Kind::Jpeg), (GIF, Kind::Gif), (WEBP, Kind::WebP)] {
        assert_eq!(Kind::of(&bytes(picture)), Some(kind));
    }
    for other in [
        &b"<svg xmlns='http://www.w3.org/2000/svg'/>"[..],
        b"<html>",
        b"BM",
        b"RIFF1234WAVE",
        b"",
    ] {
        assert_eq!(Kind::of(other), None);
        assert_eq!(small(other), None);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn each_kind_becomes_a_small_plain_png() {
    let side = |png: &[u8], at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
    for (picture, size) in [
        (PNG, (96, 48)),
        (JPEG, (16, 16)),
        (GIF, (16, 16)),
        (WEBP, (16, 16)),
        (MOST, (96, 96)),
    ] {
        let png = small(&bytes(picture)).unwrap();
        assert_eq!(Kind::of(&png), Some(Kind::Png));
        assert_eq!((side(&png, 16), side(&png, 20)), size);
        for word in [&b"made up"[..], b"tEXt", b"eXIf", b"iCCP", b"acTL"] {
            assert!(!png.windows(word.len()).any(|part| part == word));
        }
    }
    // Too many pixels, a header that lies, a header alone, and one kind's first bytes on another's.
    assert!(small(&bytes(OVER)).is_none());
    assert!(small(&bytes(BOMB)).is_none());
    assert!(small(&bytes(PNG)[..40]).is_none());
    assert!(small(&[&b"\x89PNG\r\n\x1a\n"[..], &bytes(JPEG)].concat()).is_none());
    assert!(small(&[bytes(PNG), vec![0; MOST_BYTES]].concat()).is_none());
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn a_picture_is_fetched_once_kept_for_a_week_and_says_nothing_about_the_person() {
    let server = crate::testing::http_server_with(|_| picture(PNG)).await;
    let avatars = avatars(&server, TIMEOUT);
    let now = SystemTime::now();
    let shown = avatars.picture(PAGE, "ada", now).await.unwrap();
    assert!(shown.starts_with("data:image/png;base64,iVBORw0KGgo"));
    assert_eq!(avatars.picture(PAGE, "ada", now + 6 * DAY).await, Some(shown.clone()));
    let asked = server.requests().await;
    assert_eq!(
        (asked.len(), asked[0].method.as_str(), asked[0].path.as_str()),
        (1, "GET", "/u/1001?s=96&v=4")
    );
    let mut sent: Vec<String> = asked[0].headers.iter().map(|(name, _)| name.to_lowercase()).collect();
    sent.sort();
    assert_eq!(sent, ["accept", "host", "user-agent"]);
    assert_eq!(
        asked[0].header("user-agent").unwrap(),
        concat!("VixCode/", env!("CARGO_PKG_VERSION"))
    );
    let kept = files(&avatars);
    assert_eq!(kept, [avatars.folder.join(sha256_hex(ADA.as_bytes()))]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&avatars.folder), mode(&kept[0])), (0o700, 0o600));
    }
    // A week later it is asked for again.
    assert_eq!(avatars.picture(PAGE, "ada", now + 8 * DAY).await, Some(shown));
    assert_eq!(server.requests().await.len(), 2);
}

#[tokio::test]
async fn only_someone_on_a_page_that_was_read_has_a_picture() {
    let server = http_server(vec![]).await;
    let avatars = avatars(&server, TIMEOUT);
    let now = SystemTime::now();
    assert_eq!(avatars.picture(PAGE, "eve", now).await, None);
    assert_eq!(avatars.picture(PAGE, "https://avatars.githubusercontent.com/u/1", now).await, None);
    assert_eq!(avatars.picture("https://github.com/acme/web/pull/1", "ada", now).await, None);
    assert!(server.requests().await.is_empty());
}

#[tokio::test]
async fn a_failure_is_quiet_and_not_asked_for_again_for_a_while() {
    let large = [bytes(PNG), vec![0; MOST_BYTES]].concat();
    let refused = [
        Reply::bytes(404, "image/png", bytes(PNG)),
        // A redirect, which isn't followed (the server's replies have no other place for a header).
        Reply::bytes(302, "image/png\r\nLocation: /u/1002", bytes(PNG)),
        Reply::bytes(200, "image/png", large),
        Reply::bytes(200, "image/svg+xml", b"<svg xmlns='http://www.w3.org/2000/svg'/>".to_vec()),
        // The bytes decide, not what the answer calls them.
        Reply::bytes(200, "image/png", b"<html>not a picture</html>".to_vec()),
        picture(BOMB),
        picture(OVER),
    ];
    for reply in refused {
        let server = http_server(vec![reply]).await;
        let avatars = avatars(&server, TIMEOUT);
        let now = SystemTime::now();
        assert_eq!(avatars.picture(PAGE, "ada", now).await, None);
        assert_eq!(avatars.picture(PAGE, "ada", now + FAILED / 2).await, None);
        assert_eq!(server.requests().await.len(), 1);
        avatars.picture(PAGE, "ada", now + 2 * FAILED).await;
        assert_eq!(server.requests().await.len(), 2);
    }
}

#[tokio::test]
async fn a_slow_or_missing_server_is_a_failure_too() {
    let slow = Reply {
        body_delay: Duration::from_secs(3),
        ..picture(PNG)
    };
    let server = http_server(vec![slow]).await;
    let slow = avatars(&server, Duration::from_millis(200));
    assert_eq!(slow.picture(PAGE, "ada", SystemTime::now()).await, None);
    let gone = Server::nowhere();
    assert_eq!(avatars(&gone, TIMEOUT).picture(PAGE, "ada", SystemTime::now()).await, None);
}

#[test]
fn old_pictures_go_and_then_the_oldest_of_too_much() {
    let folder = std::env::temp_dir().join(format!("vix-avatars-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&folder).unwrap();
    let now = SystemTime::now();
    for (name, size, age) in [
        ("new", FOLDER_BYTES / 2, Duration::ZERO),
        ("older", FOLDER_BYTES / 2, DAY),
        ("too much", 10, 2 * DAY),
        ("old", 10, 8 * DAY),
    ] {
        std::fs::write(folder.join(name), vec![1; size as usize]).unwrap();
        aged(&folder.join(name), age);
    }
    sweep(&folder, now);
    let left = |name: &str| folder.join(name).exists();
    assert!(left("new") && left("older") && !left("too much") && !left("old"));
    std::fs::remove_dir_all(folder).unwrap();
}
