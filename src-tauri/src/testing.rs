//! A scripted HTTP server on 127.0.0.1 for tests: it answers requests in order with the replies it was given (or
//! from a handler that reads each request, as a fake Auth server does) and records what it received. One request per
//! connection (it answers `Connection: close`).

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

#[derive(Default)]
pub struct Reply {
    pub status: u16,
    pub content_type: &'static str,
    pub body: String,
    pub header_delay: Duration,
    pub body_delay: Duration,
    /// Bytes to answer instead of `body`, for a reply that isn't text (a picture).
    pub raw: Option<Vec<u8>>,
}

impl Reply {
    pub fn json(status: u16, body: Value) -> Self {
        Reply {
            status,
            content_type: "application/json",
            body: body.to_string(),
            ..Default::default()
        }
    }

    pub fn bytes(status: u16, content_type: &'static str, bytes: Vec<u8>) -> Self {
        Reply {
            status,
            content_type,
            raw: Some(bytes),
            ..Default::default()
        }
    }

    pub fn sse(status: u16, body: impl Into<String>) -> Self {
        Reply {
            status,
            content_type: "text/event-stream; charset=utf-8",
            body: body.into(),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug)]
pub struct Recorded {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    /// The body as it was sent, for a request that isn't text.
    pub bytes: Vec<u8>,
}

impl Recorded {
    pub fn header(&self, name: &str) -> Option<String> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    }

    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
}

pub struct Server {
    pub url: String,
    recorded: Arc<Mutex<Vec<Recorded>>>,
}

impl Server {
    /// An address nothing answers at.
    pub fn nowhere() -> Self {
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        Server {
            url: format!("http://{free}"),
            recorded: Arc::default(),
        }
    }

    pub async fn requests(&self) -> Vec<Recorded> {
        self.recorded.lock().await.clone()
    }
}

pub async fn http_server(replies: Vec<Reply>) -> Server {
    let replies = std::sync::Mutex::new(replies.into_iter());
    http_server_with(move |_| {
        replies.lock().unwrap().next().unwrap_or(Reply {
            status: 500,
            content_type: "application/json",
            body: "{}".into(),
            ..Default::default()
        })
    })
    .await
}

/// A server whose answer to each request comes from `handler`.
pub async fn http_server_with(handler: impl Fn(&Recorded) -> Reply + Send + Sync + 'static) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let log = recorded.clone();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut data = Vec::new();
            let mut buffer = [0u8; 8192];
            let (head_end, length) = loop {
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                if read == 0 {
                    break (None, 0);
                }
                data.extend_from_slice(&buffer[..read]);
                if let Some(end) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&data[..end]).to_string();
                    let length = head
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    break (Some(end + 4), length);
                }
            };
            let Some(body_start) = head_end else { continue };
            while data.len() < body_start + length {
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                if read == 0 {
                    break;
                }
                data.extend_from_slice(&buffer[..read]);
            }
            let head = String::from_utf8_lossy(&data[..body_start - 4]).to_string();
            let mut lines = head.lines();
            let first: Vec<&str> = lines.next().unwrap_or("").split_whitespace().collect();
            let headers = lines
                .filter_map(|line| line.split_once(':').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())))
                .collect();
            let end = (body_start + length).min(data.len());
            let request = Recorded {
                method: first.first().unwrap_or(&"").to_string(),
                path: first.get(1).unwrap_or(&"").to_string(),
                headers,
                body: String::from_utf8_lossy(&data[body_start..end]).to_string(),
                bytes: data[body_start..end].to_vec(),
            };
            let reply = handler(&request);
            log.lock().await.push(request);
            let body = reply.raw.clone().unwrap_or_else(|| reply.body.clone().into_bytes());
            let headers = format!(
                "HTTP/1.1 {} X\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.status,
                reply.content_type,
                body.len()
            );
            if !reply.header_delay.is_zero() {
                tokio::time::sleep(reply.header_delay).await;
            }
            let _ = stream.write_all(headers.as_bytes()).await;
            if !reply.body_delay.is_zero() {
                tokio::time::sleep(reply.body_delay).await;
            }
            let _ = stream.write_all(&body).await;
            let _ = stream.shutdown().await;
        }
    });
    Server { url, recorded }
}
