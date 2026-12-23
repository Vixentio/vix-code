//! Pictures sent with a piece of guidance (`20270710000100_guidance_pictures_several.sql`): the window re-encodes each one
//! (a canvas, so no metadata) and hands Rust the bytes; Rust checks them, strips any metadata a file could still carry,
//! takes their SHA-256, asks the server for a one-time upload address and puts the bytes there. The window never names a
//! size, a digest or an address, and never reaches Storage.
//!
//! The checks and the address rule here serve the host side too (`guidance_inbox.rs`), where a teammate's pictures come
//! down to this computer.

use std::time::Duration;

use reqwest::Url;
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use uuid::Uuid;

use crate::auth::Account;
use crate::backend;
use crate::commands::AppState;
use crate::config::Backend;
use crate::failure::Failure;

/// One picture, as the server takes it (`workAttachmentLimits.bytes`).
pub(crate) const MAX_BYTES: usize = 5_242_880;
/// Where an upload address may point: the attachments bucket's signed uploads.
pub(crate) const UPLOAD_PREFIX: &str = "/storage/v1/object/upload/sign/work-attachments/";
/// Where a download address may point: the attachments bucket's signed reads.
pub(crate) const DOWNLOAD_PREFIX: &str = "/storage/v1/object/sign/work-attachments/";
const MAX_ADDRESS: usize = 2_000;
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MediaType {
    Png,
    Jpeg,
}

impl MediaType {
    pub(crate) fn from_word(word: &str) -> Option<Self> {
        match word {
            "image/png" => Some(MediaType::Png),
            "image/jpeg" => Some(MediaType::Jpeg),
            _ => None,
        }
    }

    pub(crate) fn word(self) -> &'static str {
        match self {
            MediaType::Png => "image/png",
            MediaType::Jpeg => "image/jpeg",
        }
    }

    pub(crate) fn extension(self) -> &'static str {
        match self {
            MediaType::Png => "png",
            MediaType::Jpeg => "jpg",
        }
    }

    /// The file's first bytes say it is this type.
    pub(crate) fn matches(self, bytes: &[u8]) -> bool {
        match self {
            MediaType::Png => bytes.starts_with(PNG_SIGNATURE),
            MediaType::Jpeg => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        }
    }
}

fn refused() -> Failure {
    Failure::new("invalid_attachment", "That picture can't be sent.")
}

fn too_large() -> Failure {
    Failure::new("tooLarge", "That picture is larger than 5 MB.")
}

fn storage_unavailable() -> Failure {
    Failure::new(
        "storage_unavailable",
        "Vixentio couldn't take the picture right now. Try again in a moment.",
    )
}

/// The picture as it is sent: 1 byte to 5 MB, its type's own first bytes, and without metadata; refused when it
/// isn't a well-formed file of its type.
pub(crate) fn cleaned(media: MediaType, bytes: &[u8]) -> Result<Vec<u8>, Failure> {
    if bytes.is_empty() {
        return Err(refused());
    }
    if bytes.len() > MAX_BYTES {
        return Err(too_large());
    }
    if !media.matches(bytes) {
        return Err(refused());
    }
    let kept = match media {
        MediaType::Png => png_without_metadata(bytes),
        MediaType::Jpeg => jpeg_without_metadata(bytes),
    }
    .ok_or_else(refused)?;
    if kept.is_empty() || kept.len() > MAX_BYTES {
        return Err(too_large());
    }
    Ok(kept)
}

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The chunks that draw the picture. Text (`tEXt`, `zTXt`, `iTXt`), Exif, times, ICC profiles and every other
/// ancillary chunk are dropped.
const PNG_KEPT: [&[u8; 4]; 10] = [
    b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"sBIT", b"pHYs",
];

/// A PNG's signature and the chunks that draw it, in order. None when its structure is off: a chunk that runs past the
/// end, a type that isn't four letters, IHDR not first or of the wrong size, no image data, an unknown critical
/// chunk, or anything after IEND.
fn png_without_metadata(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut rest = bytes.strip_prefix(PNG_SIGNATURE)?;
    let mut kept = PNG_SIGNATURE.to_vec();
    let (mut first, mut image) = (true, false);
    loop {
        let length = u32::from_be_bytes(rest.get(0..4)?.try_into().ok()?);
        if length > 0x7FFF_FFFF {
            return None;
        }
        let end = 12usize.checked_add(length as usize)?;
        let chunk = rest.get(..end)?;
        let kind: &[u8; 4] = chunk[4..8].try_into().ok()?;
        if !kind.iter().all(u8::is_ascii_alphabetic) || first != (kind == b"IHDR") || (first && length != 13) {
            return None;
        }
        first = false;
        image |= kind == b"IDAT";
        if PNG_KEPT.contains(&kind) {
            kept.extend_from_slice(chunk);
        } else if kind[0].is_ascii_uppercase() {
            // A critical chunk this list doesn't know: the picture can't be drawn without it.
            return None;
        }
        rest = &rest[end..];
        if kind == b"IEND" {
            return (length == 0 && image && rest.is_empty()).then_some(kept);
        }
    }
}

/// A JPEG's start, its JFIF header (without a thumbnail) and Adobe colour marker, its tables, frame and scans with
/// their data, and its end. Exif, XMP and every other APPn segment and comments are dropped. None when its structure is
/// off: a segment that runs past the end, an unknown marker, a scan before its frame, no scan, or anything after the end.
fn jpeg_without_metadata(bytes: &[u8]) -> Option<Vec<u8>> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut kept = vec![0xFF, 0xD8];
    let (mut at, mut frame, mut scanned) = (2usize, false, false);
    loop {
        if *bytes.get(at)? != 0xFF {
            return None;
        }
        // Fill bytes may come before a marker.
        while *bytes.get(at)? == 0xFF {
            at += 1;
        }
        let marker = bytes[at];
        at += 1;
        if marker == 0xD9 {
            return (scanned && at == bytes.len()).then(|| {
                kept.extend_from_slice(&[0xFF, 0xD9]);
                kept
            });
        }
        let length = usize::from(u16::from_be_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]));
        let segment = bytes.get(at..at.checked_add(length)?).filter(|_| length >= 2)?;
        let data = &segment[2..];
        let keep: Option<Vec<u8>> = match marker {
            // JFIF: version, units and density, never a thumbnail.
            0xE0 if data.starts_with(b"JFIF\0") && data.len() >= 14 => {
                let mut header = vec![0x00, 0x10];
                header.extend_from_slice(&data[..12]);
                header.extend_from_slice(&[0, 0]);
                Some(header)
            }
            0xEE if data.starts_with(b"Adobe") => Some(segment.to_vec()),
            0xE0..=0xEF | 0xFE => None,
            // Quantization and Huffman tables, the restart interval and arithmetic conditioning.
            0xDB | 0xC4 | 0xDD | 0xCC => Some(segment.to_vec()),
            0xC8 => return None,
            0xC0..=0xCF => {
                frame = true;
                Some(segment.to_vec())
            }
            0xDA if frame => Some(segment.to_vec()),
            _ => return None,
        };
        if let Some(segment) = keep {
            kept.extend_from_slice(&[0xFF, marker]);
            kept.extend_from_slice(&segment);
        }
        at += length;
        if marker == 0xDA {
            scanned = true;
            // The scan's data runs to the next marker that isn't a stuffed byte (FF 00) or a restart (FF D0 to D7).
            let start = at;
            loop {
                if *bytes.get(at)? == 0xFF {
                    let next = *bytes.get(at + 1)?;
                    if next == 0x00 || (0xD0..=0xD7).contains(&next) {
                        at += 2;
                        continue;
                    }
                    break;
                }
                at += 1;
            }
            kept.extend_from_slice(&bytes[start..at]);
        }
    }
}

/// SHA-256, lowercase hex.
pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A Storage address the server answered, rebuilt onto this backend: only a relative path under `prefix` (letters,
/// digits, `/`, `.`, `-`, `_`; no `..` or `//`), at most 2,000 characters, with a `token`, which is all of the query kept.
/// Never a host from the answer.
pub(crate) fn storage_url(backend: &Backend, address: &str, prefix: &str) -> Option<Url> {
    if address.len() > MAX_ADDRESS {
        return None;
    }
    let (path, query) = address.split_once('?')?;
    let object = path.strip_prefix(prefix)?;
    let safe = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'-' | b'_');
    if object.is_empty() || object.contains("..") || object.contains("//") || !object.bytes().all(safe) {
        return None;
    }
    let token = url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == "token")
        .map(|(_, value)| value.into_owned())
        .filter(|token| !token.is_empty())?;
    let mut url = backend.endpoint(path);
    url.query_pairs_mut().clear().append_pair("token", &token);
    Some(url)
}

/// Sends one guidance picture: checked and cleaned (`cleaned`), recorded on the server with its size and SHA-256
/// (`workAttachmentAdd`), put at the one-time address the server answered, then marked uploaded. A retry of a picture
/// the server already has sends nothing more. The server's refusal word passes through (`too_many_attachments`,
/// `invalid_attachment`, `work_not_found`, `steer_not_allowed`…).
pub(crate) async fn upload(
    http: &reqwest::Client,
    backend: &Backend,
    account: &Account,
    work: Uuid,
    attachment: Uuid,
    media: MediaType,
    bytes: &[u8],
) -> Result<Value, Failure> {
    let bytes = cleaned(media, bytes)?;
    let digest = sha256_hex(&bytes);
    let size = bytes.len() as u64;
    let answer = backend::call_from_rust(
        http,
        backend,
        account,
        json!({ "action": "workAttachmentAdd", "work": work, "attachment": attachment, "kind": "guidance",
            "mediaType": media.word(), "bytes": size, "digest": digest }),
    )
    .await?;
    let added = &answer["attachment"];
    let ours = backend::uuid_text(added.get("id")) == Some(attachment.hyphenated().to_string())
        && added["bytes"].as_u64() == Some(size)
        && added["digest"].as_str() == Some(digest.as_str());
    if !ours {
        return Err(Failure::new("server", "Vixentio's answer didn't match the picture."));
    }
    // Already there (a retry after the upload went through): nothing more to send.
    if added["uploaded"].as_bool() == Some(true) {
        return Ok(json!({ "id": attachment }));
    }
    let address = answer["uploadPath"]
        .as_str()
        .and_then(|address| storage_url(backend, address, UPLOAD_PREFIX))
        .ok_or_else(|| Failure::new("server", "Vixentio's answer didn't say where the picture goes."))?;
    let response = http
        .put(address)
        .header(reqwest::header::CONTENT_TYPE, media.word())
        .timeout(UPLOAD_TIMEOUT)
        .body(bytes)
        .send()
        .await
        .map_err(|_| storage_unavailable())?;
    if !response.status().is_success() {
        return Err(storage_unavailable());
    }
    backend::call_from_rust(
        http,
        backend,
        account,
        json!({ "action": "workAttachmentUploaded", "attachment": attachment }),
    )
    .await?;
    Ok(json!({ "id": attachment }))
}

fn header<'a>(request: &'a Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|value| value.to_str().ok())
}

/// Sends a guidance picture the window re-encoded. The body is its bytes; `x-vix-work` names the request,
/// `x-vix-attachment` the picture's new id and `x-vix-type` `image/png` or `image/jpeg`. Answers `{id}`.
#[tauri::command]
pub async fn guidance_picture_upload(state: State<'_, AppState>, request: Request<'_>) -> Result<Value, Failure> {
    let id = |name: &str| {
        header(&request, name)
            .filter(|id| id.len() == 36)
            .and_then(|id| Uuid::parse_str(id).ok())
    };
    let (Some(work), Some(attachment)) = (id("x-vix-work"), id("x-vix-attachment")) else {
        return Err(refused());
    };
    let media = header(&request, "x-vix-type").and_then(MediaType::from_word).ok_or_else(refused)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(refused());
    };
    if bytes.len() > MAX_BYTES {
        return Err(too_large());
    }
    let (backend, account) = state.account()?;
    upload(&state.http, backend, account, work, attachment, media, bytes).await
}

#[cfg(test)]
pub(crate) mod tests;
