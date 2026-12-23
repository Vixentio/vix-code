//! HTTP checks shared by the browser callbacks for Google sign-in and connected accounts.

use tokio::io::{AsyncRead, AsyncReadExt};

/// A request's head (request line and headers) larger than this is refused.
pub(crate) const MAX_HEAD: usize = 8 * 1024;
pub(crate) const MAX_HEADERS: usize = 32;

/// The request's head, up to the blank line, or `None` when it's larger than `MAX_HEAD` or the peer stops.
pub(crate) async fn read_head(stream: &mut (impl AsyncRead + Unpin)) -> Option<Vec<u8>> {
    let mut data = Vec::new();
    let mut buffer = [0u8; 1024];
    loop {
        let start = data.len().saturating_sub(3);
        let limit = buffer.len().min(MAX_HEAD - data.len());
        let read = stream.read(&mut buffer[..limit]).await.ok()?;
        if read == 0 {
            return None;
        }
        data.extend_from_slice(&buffer[..read]);
        if let Some(end) = data[start..].windows(4).position(|w| w == b"\r\n\r\n") {
            let end = start + end;
            if end + 4 != data.len() {
                return None;
            }
            data.truncate(end);
            return Some(data);
        }
        if data.len() >= MAX_HEAD {
            return None;
        }
    }
}

/// Both callbacks require the literal loopback Host header and a bodyless GET.
pub(crate) fn get_target(head: &[u8], port: u16) -> Option<&str> {
    let head = std::str::from_utf8(head).ok()?;
    if !head.is_ascii() {
        return None;
    }
    let mut lines = head.split("\r\n");
    let mut request_line = lines.next()?.split(' ');
    let (method, target, version) = (request_line.next()?, request_line.next()?, request_line.next()?);
    if request_line.next().is_some() || method != "GET" || !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return None;
    }
    let expected_host = format!("127.0.0.1:{port}");
    let mut hosts = 0;
    let mut count = 0;
    for line in lines {
        count += 1;
        if count > MAX_HEADERS {
            return None;
        }
        if line.bytes().any(|b| b.is_ascii_control() && b != b'\t') {
            return None;
        }
        let (name, value) = line.split_once(':')?;
        if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)) {
            return None;
        }
        let value = value.trim_matches([' ', '\t']);
        if name.eq_ignore_ascii_case("host") {
            hosts += 1;
            if value != expected_host {
                return None;
            }
        } else if name.eq_ignore_ascii_case("transfer-encoding") || (name.eq_ignore_ascii_case("content-length") && value != "0") {
            return None;
        }
    }
    if hosts != 1 {
        return None;
    }
    Some(target)
}
