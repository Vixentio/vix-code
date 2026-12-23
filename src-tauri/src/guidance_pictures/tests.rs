use super::*;
use crate::auth::{AuthClient, MemoryVault};
use crate::testing::{http_server_with, Recorded, Reply, Server};

/// A PNG chunk. The CRC isn't read by Rust, so a fixed one does.
pub(crate) fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF]);
    out
}

/// A 1×1 PNG with `middle` between its header and its image data.
pub(crate) fn png_with(middle: &[Vec<u8>]) -> Vec<u8> {
    let mut out = PNG_SIGNATURE.to_vec();
    out.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
    for part in middle {
        out.extend_from_slice(part);
    }
    out.extend(chunk(b"IDAT", &[0x78, 0x9C, 0x63, 0x60, 0x00, 0x00]));
    out.extend(chunk(b"IEND", &[]));
    out
}

pub(crate) fn png() -> Vec<u8> {
    png_with(&[chunk(b"sRGB", &[0]), chunk(b"pHYs", &[0, 0, 0x0B, 0x13, 0, 0, 0x0B, 0x13, 1])])
}

/// A JPEG segment.
pub(crate) fn segment(marker: u8, data: &[u8]) -> Vec<u8> {
    let mut out = vec![0xFF, marker];
    out.extend_from_slice(&((data.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(data);
    out
}

fn jfif(thumbnail: bool) -> Vec<u8> {
    let mut data = b"JFIF\0".to_vec();
    data.extend_from_slice(&[1, 1, 0, 0, 1, 0, 1]);
    if thumbnail {
        data.extend_from_slice(&[1, 1, 0xAA, 0xBB, 0xCC]);
    } else {
        data.extend_from_slice(&[0, 0]);
    }
    segment(0xE0, &data)
}

/// A JPEG's tables, frame and one scan (with a stuffed byte and a restart in its data), between `before` and the end.
pub(crate) fn jpeg_with(before: &[Vec<u8>], scans: usize) -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8];
    for part in before {
        out.extend_from_slice(part);
    }
    out.extend(segment(0xDB, &[0; 65]));
    out.extend(segment(0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
    out.extend(segment(0xC4, &[0; 17]));
    for _ in 0..scans {
        out.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        out.extend_from_slice(&[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD0, 0x56]);
    }
    out.extend_from_slice(&[0xFF, 0xD9]);
    out
}

pub(crate) fn jpeg() -> Vec<u8> {
    jpeg_with(&[jfif(false)], 1)
}

#[test]
fn a_clean_png_passes_unchanged_and_metadata_chunks_go() {
    assert_eq!(cleaned(MediaType::Png, &png()).unwrap(), png());
    let tagged = png_with(&[
        chunk(b"tEXt", b"Author\0Ada"),
        chunk(b"sRGB", &[0]),
        chunk(b"zTXt", b"Comment\0\0x"),
        chunk(b"iTXt", b"Where\0\0\0\0\0home"),
        chunk(b"eXIf", b"MM\0*GPS"),
        chunk(b"tIME", &[7, 234, 12, 20, 9, 30, 0]),
        chunk(b"iCCP", b"profile\0\0x"),
        chunk(b"pHYs", &[0, 0, 0x0B, 0x13, 0, 0, 0x0B, 0x13, 1]),
        chunk(b"prVt", b"anything"),
    ]);
    let kept = cleaned(MediaType::Png, &tagged).unwrap();
    assert_eq!(kept, png());
    for text in [&b"Ada"[..], b"GPS", b"profile", b"home", b"prVt"] {
        assert!(!kept.windows(text.len()).any(|w| w == text));
    }
    // Palette and transparency stay.
    let paletted = png_with(&[chunk(b"PLTE", &[0, 0, 0]), chunk(b"tRNS", &[0])]);
    assert_eq!(cleaned(MediaType::Png, &paletted).unwrap(), paletted);
}

#[test]
fn a_malformed_png_is_refused() {
    let good = png();
    let mut after_end = good.clone();
    after_end.extend_from_slice(b"hidden");
    let mut long = good.clone();
    long[8..12].copy_from_slice(&1000u32.to_be_bytes());
    let mut bad_type = good.clone();
    bad_type[12] = b'1';
    let header_second = {
        let mut out = PNG_SIGNATURE.to_vec();
        out.extend(chunk(b"sRGB", &[0]));
        out.extend_from_slice(&good[8..]);
        out
    };
    let no_image = {
        let mut out = PNG_SIGNATURE.to_vec();
        out.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
        out.extend(chunk(b"IEND", &[]));
        out
    };
    let short_header = {
        let mut out = PNG_SIGNATURE.to_vec();
        out.extend(chunk(b"IHDR", &[0, 0, 0, 1]));
        out.extend(chunk(b"IDAT", &[0]));
        out.extend(chunk(b"IEND", &[]));
        out
    };
    let unknown_critical = png_with(&[chunk(b"ZZZZ", &[1])]);
    let two_headers = png_with(&[chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])]);
    let truncated = good[..good.len() - 3].to_vec();
    let no_end = good[..good.len() - 12].to_vec();
    for (name, bytes) in [
        ("after the end", after_end),
        ("a chunk past the end", long),
        ("a type that isn't letters", bad_type),
        ("header not first", header_second),
        ("no image data", no_image),
        ("a short header", short_header),
        ("an unknown critical chunk", unknown_critical),
        ("two headers", two_headers),
        ("truncated", truncated),
        ("no end", no_end),
    ] {
        assert_eq!(cleaned(MediaType::Png, &bytes).unwrap_err().reason, "invalid_attachment", "{name}");
    }
}

#[test]
fn a_jpeg_keeps_its_picture_and_loses_exif_comments_and_thumbnails() {
    assert_eq!(cleaned(MediaType::Jpeg, &jpeg()).unwrap(), jpeg());
    let tagged = jpeg_with(
        &[
            jfif(true),
            segment(0xE1, b"Exif\0\0MM GPS 51.5N"),
            segment(0xE2, b"ICC_PROFILE\0x"),
            segment(0xED, b"Photoshop 3.0\0IPTC"),
            segment(0xEE, b"Adobe\0d\0\0\0\0\x01"),
            segment(0xEF, b"vendor"),
            segment(0xFE, b"made by Ada"),
            segment(0xDD, &[0, 4]),
        ],
        2,
    );
    let kept = cleaned(MediaType::Jpeg, &tagged).unwrap();
    let expected = jpeg_with(&[jfif(false), segment(0xEE, b"Adobe\0d\0\0\0\0\x01"), segment(0xDD, &[0, 4])], 2);
    assert_eq!(kept, expected);
    for text in [&b"Exif"[..], b"GPS", b"ICC", b"IPTC", b"vendor", b"Ada", &[0xAA, 0xBB, 0xCC]] {
        assert!(!kept.windows(text.len()).any(|w| w == text));
    }
    // An APP0 that isn't JFIF (a JFXX thumbnail) and an APP14 that isn't Adobe go too.
    let other = jpeg_with(&[jfif(false), segment(0xE0, b"JFXX\0\x10thumb"), segment(0xEE, b"Other")], 1);
    assert_eq!(cleaned(MediaType::Jpeg, &other).unwrap(), jpeg());
    // Fill bytes before a marker are tolerated and not kept.
    let mut filled = jpeg();
    filled.splice(2..2, [0xFF, 0xFF]);
    assert_eq!(cleaned(MediaType::Jpeg, &filled).unwrap(), jpeg());
}

#[test]
fn a_malformed_jpeg_is_refused() {
    let good = jpeg();
    let mut after_end = good.clone();
    after_end.extend_from_slice(b"hidden");
    let no_scan = {
        let mut out = vec![0xFF, 0xD8];
        out.extend(segment(0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
        out.extend_from_slice(&[0xFF, 0xD9]);
        out
    };
    let scan_before_frame = {
        let mut out = vec![0xFF, 0xD8];
        out.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        out.extend_from_slice(&[0x12, 0xFF, 0xD9]);
        out
    };
    let unknown = jpeg_with(&[segment(0xC8, &[0])], 1);
    let short = jpeg_with(&[vec![0xFF, 0xE1, 0x00, 0x01]], 1);
    let past_end = jpeg_with(&[vec![0xFF, 0xE1, 0xFF, 0xF0, 0x00]], 1);
    let not_a_marker = jpeg_with(&[vec![0x00, 0x11]], 1);
    let restart_outside = jpeg_with(&[vec![0xFF, 0xD0]], 1);
    let truncated = good[..good.len() - 2].to_vec();
    for (name, bytes) in [
        ("after the end", after_end),
        ("no scan", no_scan),
        ("a scan before its frame", scan_before_frame),
        ("a reserved marker", unknown),
        ("a segment shorter than its length", short),
        ("a segment past the end", past_end),
        ("not a marker", not_a_marker),
        ("a restart outside a scan", restart_outside),
        ("truncated", truncated),
    ] {
        assert_eq!(cleaned(MediaType::Jpeg, &bytes).unwrap_err().reason, "invalid_attachment", "{name}");
    }
}

#[test]
fn size_and_type_are_checked_before_anything_else() {
    assert_eq!(cleaned(MediaType::Png, &[]).unwrap_err().reason, "invalid_attachment");
    assert_eq!(cleaned(MediaType::Png, &jpeg()).unwrap_err().reason, "invalid_attachment");
    assert_eq!(cleaned(MediaType::Jpeg, &png()).unwrap_err().reason, "invalid_attachment");
    let mut huge = png();
    huge.resize(MAX_BYTES + 1, 0);
    assert_eq!(cleaned(MediaType::Png, &huge).unwrap_err().reason, "tooLarge");
    // At the limit, a well-formed picture passes.
    let filler = MAX_BYTES - png_with(&[]).len() - 12;
    let largest = png_with(&[chunk(b"IDAT", &vec![0; filler])]);
    assert_eq!(largest.len(), MAX_BYTES);
    assert_eq!(cleaned(MediaType::Png, &largest).unwrap().len(), MAX_BYTES);
    assert_eq!(MediaType::from_word("image/png"), Some(MediaType::Png));
    assert_eq!(MediaType::from_word("image/jpeg"), Some(MediaType::Jpeg));
    for word in ["image/gif", "image/webp", "IMAGE/PNG", ""] {
        assert_eq!(MediaType::from_word(word), None);
    }
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
fn storage_addresses_are_rebuilt_onto_the_backend_with_only_their_token() {
    let backend = Backend::validated("https://project.example.test", "sb_publishable_test").unwrap();
    let object = "5b1c0a9e-3f4d-4e2a-9c1b-7d8e6f5a4b3c/0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f/7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d.png";
    let upload = format!("{UPLOAD_PREFIX}{object}?token=abc.def-ghi_jkl&other=1");
    assert_eq!(
        storage_url(&backend, &upload, UPLOAD_PREFIX).unwrap().as_str(),
        format!("https://project.example.test{UPLOAD_PREFIX}{object}?token=abc.def-ghi_jkl")
    );
    let download = format!("{DOWNLOAD_PREFIX}{object}?token=t");
    assert!(storage_url(&backend, &download, DOWNLOAD_PREFIX).is_some());
    for address in [
        format!("https://elsewhere.example.test{UPLOAD_PREFIX}{object}?token=t"),
        format!("//elsewhere.example.test{UPLOAD_PREFIX}{object}?token=t"),
        format!("{DOWNLOAD_PREFIX}{object}?token=t"),
        format!("{UPLOAD_PREFIX}../other-bucket/{object}?token=t"),
        format!("{UPLOAD_PREFIX}a/%2e%2e/b.png?token=t"),
        format!("{UPLOAD_PREFIX}a//b.png?token=t"),
        format!("{UPLOAD_PREFIX}a\\b.png?token=t"),
        format!("{UPLOAD_PREFIX}?token=t"),
        format!("{UPLOAD_PREFIX}{object}"),
        format!("{UPLOAD_PREFIX}{object}?token="),
        format!("{UPLOAD_PREFIX}{object}?tok=t"),
        format!("/storage/v1/object/upload/sign/other-bucket/{object}?token=t"),
        format!("{UPLOAD_PREFIX}{}?token=t", "a".repeat(2_000)),
    ] {
        assert!(storage_url(&backend, &address, UPLOAD_PREFIX).is_none(), "{address}");
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Mode {
    Fresh,
    AlreadyUploaded,
    WrongDigest,
    Elsewhere,
    StorageDown,
    TooMany,
}

/// A fake backend for one upload: sign-in, `workAttachmentAdd` answering as `mode` says, the PUT and
/// `workAttachmentUploaded`.
async fn fake(mode: Mode) -> Server {
    http_server_with(move |request: &Recorded| {
        if request.path.starts_with("/auth/v1/token") {
            return Reply::json(
                200,
                json!({ "access_token": "access-one", "refresh_token": "refresh-one", "expires_in": 3600, "user": { "id": "u1" } }),
            );
        }
        if request.method == "PUT" {
            return Reply::json(if mode == Mode::StorageDown { 500 } else { 200 }, json!({ "Key": "x" }));
        }
        let body = request.json();
        match body["action"].as_str() {
            Some("workAttachmentAdd") if mode == Mode::TooMany => Reply::json(409, json!({ "error": "too_many_attachments" })),
            Some("workAttachmentAdd") => {
                let digest = if mode == Mode::WrongDigest {
                    "0".repeat(64)
                } else {
                    body["digest"].as_str().unwrap().to_string()
                };
                let path = if mode == Mode::Elsewhere {
                    format!("https://elsewhere.example.test{UPLOAD_PREFIX}u/w/a.png?token=t")
                } else {
                    format!("{UPLOAD_PREFIX}u/w/a.png?token=t")
                };
                let attachment = json!({ "id": body["attachment"].as_str().unwrap().to_uppercase(), "kind": "guidance",
                    "mediaType": body["mediaType"], "bytes": body["bytes"], "digest": digest,
                    "uploaded": mode == Mode::AlreadyUploaded });
                Reply::json(200, json!({ "attachment": attachment, "uploadPath": path }))
            }
            Some("workAttachmentUploaded") => Reply::json(200, json!({ "attachment": { "id": body["attachment"], "uploaded": true } })),
            _ => Reply::json(400, json!({ "error": "invalid_action" })),
        }
    })
    .await
}

async fn send(mode: Mode, bytes: &[u8]) -> (Result<Value, Failure>, Vec<Recorded>, Uuid) {
    let server = fake(mode).await;
    let backend = Backend::validated(&server.url, "sb_publishable_test").unwrap();
    let account = Account::new(
        AuthClient::new(reqwest::Client::new(), backend.clone()),
        Box::new(MemoryVault::default()),
    );
    account.sign_in_with_password("ada@example.test", "correct horse").await.unwrap();
    let (work, attachment) = (Uuid::new_v4(), Uuid::new_v4());
    let result = upload(&reqwest::Client::new(), &backend, &account, work, attachment, MediaType::Png, bytes).await;
    let requests = server.requests().await.into_iter().skip(1).collect();
    (result, requests, attachment)
}

#[tokio::test]
async fn a_picture_is_recorded_put_at_its_address_and_marked_uploaded() {
    let tagged = png_with(&[chunk(b"tEXt", b"Author\0Ada")]);
    let (result, requests, attachment) = send(Mode::Fresh, &tagged).await;
    assert_eq!(result.unwrap(), json!({ "id": attachment }));
    assert_eq!(requests.len(), 3);
    let add = requests[0].json();
    let clean = png_with(&[]);
    assert_eq!(
        add,
        json!({ "action": "workAttachmentAdd", "work": add["work"], "attachment": attachment, "kind": "guidance",
            "mediaType": "image/png", "bytes": clean.len(), "digest": sha256_hex(&clean), "protocol": 1 })
    );
    assert_eq!(requests[0].header("authorization").as_deref(), Some("Bearer access-one"));
    let put = &requests[1];
    assert_eq!(
        (put.method.as_str(), put.path.as_str()),
        ("PUT", format!("{UPLOAD_PREFIX}u/w/a.png?token=t").as_str())
    );
    assert_eq!(put.bytes, clean);
    assert_eq!(put.header("content-type").as_deref(), Some("image/png"));
    assert_eq!(put.header("authorization"), None);
    assert_eq!(put.header("apikey"), None);
    assert_eq!(
        requests[2].json(),
        json!({ "action": "workAttachmentUploaded", "attachment": attachment, "protocol": 1 })
    );
}

#[tokio::test]
async fn a_retry_the_server_already_has_sends_nothing_more() {
    let (result, requests, attachment) = send(Mode::AlreadyUploaded, &png()).await;
    assert_eq!(result.unwrap(), json!({ "id": attachment }));
    assert_eq!(requests.len(), 1);
}

#[tokio::test]
async fn refusals_and_answers_that_dont_match_stop_the_upload() {
    let (result, requests, _) = send(Mode::TooMany, &png()).await;
    assert_eq!(result.unwrap_err().reason, "too_many_attachments");
    assert_eq!(requests.len(), 1);
    for mode in [Mode::WrongDigest, Mode::Elsewhere] {
        let (result, requests, _) = send(mode, &png()).await;
        assert_eq!(result.unwrap_err().reason, "server");
        assert_eq!(requests.len(), 1, "nothing is put anywhere");
    }
    let (result, requests, _) = send(Mode::StorageDown, &png()).await;
    assert_eq!(result.unwrap_err().reason, "storage_unavailable");
    assert_eq!(requests.len(), 2, "never marked uploaded");
    // A malformed picture never reaches the server.
    let (result, requests, _) = send(Mode::Fresh, &png()[..20]).await;
    assert_eq!(result.unwrap_err().reason, "invalid_attachment");
    assert!(requests.is_empty());
}
