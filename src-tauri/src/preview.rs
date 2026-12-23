//! Browser previews. Neither a URL nor a destination address ever comes from the webview.
//! Look up the complete authority on every request, including on persistent connections.

use std::collections::HashMap;
use std::convert::Infallible;
use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http_body_util::{Either, Empty};
use hyper::body::{Bytes, Incoming};
use hyper::header::{HeaderMap, HeaderName, HeaderValue, CONNECTION, HOST, UPGRADE};
use hyper::{service::service_fn, Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use uuid::Uuid;

pub const DEFAULT_PORT: u16 = 7777;

struct Route {
    port: u16,
    // Dropping the sender closes any open streams before a lane's port is reused.
    lifetime: watch::Sender<()>,
}

type Routes = Arc<Mutex<HashMap<String, Route>>>;

pub struct Preview {
    address: SocketAddr,
    routes: Routes,
    listener: JoinHandle<()>,
}

impl Preview {
    pub fn bind() -> io::Result<Self> {
        Self::bind_from(DEFAULT_PORT)
    }

    fn bind_from(mut port: u16) -> io::Result<Self> {
        let socket = loop {
            match std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
                Ok(socket) => break socket,
                Err(e) if e.kind() == io::ErrorKind::AddrInUse && port < u16::MAX => port += 1,
                Err(e) => return Err(e),
            }
        };
        let address = socket.local_addr()?;
        socket.set_nonblocking(true)?;
        let routes = Routes::default();
        let listener = tokio::spawn(serve(TcpListener::from_std(socket)?, routes.clone()));
        Ok(Self { address, routes, listener })
    }

    fn authority(&self, thread: Uuid) -> String {
        format!("{thread}.localhost:{}", self.address.port())
    }

    pub fn url(&self, thread: Uuid) -> String {
        format!("http://{}", self.authority(thread))
    }

    pub fn register(&self, thread: Uuid, port: u16) {
        let host = self.authority(thread);
        let mut routes = self.routes.lock().unwrap();
        if routes.get(&host).is_none_or(|route| route.port != port) {
            routes.insert(
                host,
                Route {
                    port,
                    lifetime: watch::channel(()).0,
                },
            );
        }
    }

    pub fn remove(&self, thread: Uuid) {
        self.routes.lock().unwrap().remove(&self.authority(thread));
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.listener.abort();
        self.routes.lock().unwrap().clear();
    }
}

async fn serve(listener: TcpListener, routes: Routes) {
    let slots = Arc::new(Semaphore::new(128));
    while let Ok(slot) = slots.clone().acquire_owned().await {
        let Ok((stream, _)) = listener.accept().await else {
            // Back off when the process is out of file descriptors.
            sleep(Duration::from_millis(250)).await;
            continue;
        };
        let routes = routes.clone();
        let slot = Arc::new(slot);
        tokio::spawn(async move {
            let service = service_fn(move |request| {
                let routes = routes.clone();
                let slot = slot.clone();
                async move {
                    let response = match forward(request, routes, slot).await {
                        Ok(response) => response.map(Either::Left),
                        Err(status) => {
                            let mut response = Response::new(Either::Right(Empty::<Bytes>::new()));
                            *response.status_mut() = status;
                            response
                        }
                    };
                    Ok::<_, Infallible>(response)
                }
            });
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .max_buf_size(64 * 1024)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

// Reframe each message independently. Only WebSocket upgrades (live reload) can become a tunnel.
pub(crate) fn prepare_headers(headers: &mut HeaderMap) -> bool {
    let nominated: Vec<_> = headers
        .get_all(CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .filter_map(|s| s.trim().parse::<HeaderName>().ok())
        .collect();
    let websocket = nominated.contains(&UPGRADE)
        && headers
            .get(UPGRADE)
            .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"websocket"));
    for name in nominated {
        if name != HOST {
            headers.remove(name);
        }
    }
    for name in [
        "connection",
        "keep-alive",
        "proxy-connection",
        "proxy-authorization",
        "proxy-authenticate",
        "te",
        "trailer",
        "transfer-encoding",
        "upgrade",
        // A server that trusts a local proxy should see only the validated Host.
        "forwarded",
        "x-forwarded-host",
        "x-forwarded-port",
        "x-forwarded-proto",
        "x-forwarded-for",
    ] {
        headers.remove(name);
    }
    if websocket {
        headers.insert(CONNECTION, HeaderValue::from_static("upgrade"));
        headers.insert(UPGRADE, HeaderValue::from_static("websocket"));
    }
    websocket
}

async fn forward(
    mut request: Request<Incoming>,
    routes: Routes,
    slot: Arc<OwnedSemaphorePermit>,
) -> Result<Response<Incoming>, StatusCode> {
    // Origin form only. No CONNECT, absolute URL, second Host or default lane.
    if request.method() == Method::CONNECT
        || request.uri().authority().is_some()
        || !request.uri().path().starts_with('/')
        || request.headers().get_all(HOST).iter().count() != 1
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let host = request.headers()[HOST].to_str().map_err(|_| StatusCode::BAD_REQUEST)?;
    let (port, mut revoked) = {
        let routes = routes.lock().unwrap();
        let route = routes.get(&host.to_ascii_lowercase()).ok_or(StatusCode::MISDIRECTED_REQUEST)?;
        (route.port, route.lifetime.subscribe())
    };
    let upstream = TcpStream::connect((Ipv4Addr::LOCALHOST, port));
    let socket = timeout(Duration::from_secs(3), upstream)
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    let (mut client, connection) = hyper::client::conn::http1::handshake(TokioIo::new(socket))
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    let mut cancelled = revoked.clone();
    tokio::spawn(async move {
        tokio::select! {
            biased;
            _ = cancelled.changed() => (),
            _ = connection.with_upgrades() => (),
        }
    });

    let browser = prepare_headers(request.headers_mut()).then(|| hyper::upgrade::on(&mut request));
    let mut response = timeout(Duration::from_secs(90), client.send_request(request))
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
        .map_err(|_| StatusCode::BAD_GATEWAY)?;
    let websocket = prepare_headers(response.headers_mut());
    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        let browser = browser.filter(|_| websocket).ok_or(StatusCode::BAD_GATEWAY)?;
        let server = hyper::upgrade::on(&mut response);
        tokio::spawn(async move {
            let _slot = slot;
            let Ok((browser, server)) = tokio::try_join!(browser, server) else {
                return;
            };
            let (mut browser, mut server) = (TokioIo::new(browser), TokioIo::new(server));
            tokio::select! {
                _ = revoked.changed() => (),
                _ = tokio::io::copy_bidirectional(&mut browser, &mut server) => (),
            }
        });
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const DEADLINE: Duration = Duration::from_secs(3);

    async fn exchange(proxy: &Preview, request: &str) -> String {
        timeout(DEADLINE, async {
            let mut socket = TcpStream::connect(proxy.address).await.unwrap();
            socket.write_all(request.as_bytes()).await.unwrap();
            let mut reply = String::new();
            socket.read_to_string(&mut reply).await.unwrap();
            reply
        })
        .await
        .unwrap()
    }

    async fn headers(socket: &mut TcpStream) -> String {
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") {
            bytes.push(socket.read_u8().await.unwrap());
        }
        String::from_utf8(bytes).unwrap()
    }

    async fn dev_server(body: &'static str) -> (u16, JoinHandle<String>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = headers(&mut socket).await;
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            socket.write_all(reply.as_bytes()).await.unwrap();
            request
        });
        (port, task)
    }

    #[tokio::test]
    async fn binds_only_loopback_and_reports_the_fallback() {
        let first = Preview::bind().unwrap();
        assert!(first.address.port() >= DEFAULT_PORT);
        assert_eq!(first.address.ip(), Ipv4Addr::LOCALHOST);
        let second = Preview::bind_from(first.address.port()).unwrap();
        assert!(second.address.port() > first.address.port());
        assert_eq!(second.address.ip(), Ipv4Addr::LOCALHOST);
        let thread = Uuid::new_v4();
        assert_eq!(second.url(thread), format!("http://{thread}.localhost:{}", second.address.port()));
    }

    #[tokio::test]
    async fn routes_each_request_to_the_registered_lane_and_reuses_bookmarks() {
        let proxy = Preview::bind_from(0).unwrap();
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        let (port_a, first) = dev_server("first").await;
        let (port_b, second) = dev_server("second").await;
        proxy.register(a, port_a);
        proxy.register(b, port_b);
        let host = proxy.authority(a);
        let request = format!("GET /app?q=2 HTTP/1.1\r\nHost: {host}\r\nConnection: close, private\r\nPrivate: local\r\n\r\n");
        assert!(exchange(&proxy, &request).await.ends_with("first"));
        let received = first.await.unwrap().to_lowercase();
        assert!(received.starts_with("get /app?q=2 http/1.1\r\n"));
        assert!(received.contains(&format!("host: {host}\r\n")));
        assert!(!received.contains("private"));

        let pipelined = format!(
            "GET / HTTP/1.1\r\nHost: {}\r\n\r\nGET / HTTP/1.1\r\nHost: other\r\nConnection: close\r\n\r\n",
            proxy.authority(b)
        );
        let response = exchange(&proxy, &pipelined).await;
        assert!(response.contains("secondHTTP/1.1 421"));
        second.await.unwrap();

        proxy.remove(a);
        assert!(exchange(&proxy, &request).await.starts_with("HTTP/1.1 421"));
        let (port, restart) = dev_server("restarted").await;
        proxy.register(a, port);
        assert!(exchange(&proxy, &request).await.ends_with("restarted"));
        restart.await.unwrap();
        assert!(exchange(&proxy, &request).await.starts_with("HTTP/1.1 502"));
    }

    #[tokio::test]
    async fn rejects_ambiguous_or_unknown_authorities() {
        let proxy = Preview::bind_from(0).unwrap();
        let thread = Uuid::new_v4();
        let host = proxy.authority(thread);
        proxy.register(thread, proxy.address.port());
        for invalid in [
            "localhost".to_owned(),
            proxy.address.to_string(),
            format!("{thread}.localhost"),
            format!("{thread}.localhost.invalid:{}", proxy.address.port()),
            format!("other@{host}"),
            proxy.authority(Uuid::new_v4()),
        ] {
            let request = format!("GET / HTTP/1.1\r\nHost: {invalid}\r\nConnection: close\r\n\r\n");
            assert!(exchange(&proxy, &request).await.starts_with("HTTP/1.1 421"));
        }
        for invalid in [
            "GET / HTTP/1.1".to_owned(),
            format!("GET / HTTP/1.1\r\nHost: {host}\r\nHost: other"),
            format!("CONNECT {host} HTTP/1.1\r\nHost: {host}"),
            format!("GET http://other/ HTTP/1.1\r\nHost: {host}"),
        ] {
            let request = format!("{invalid}\r\nConnection: close\r\n\r\n");
            assert!(exchange(&proxy, &request).await.starts_with("HTTP/1.1 400"));
        }
    }

    #[tokio::test]
    async fn streams_uploads_and_responses_without_spoofed_forwarding_headers() {
        let proxy = Preview::bind_from(0).unwrap();
        let thread = Uuid::new_v4();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        proxy.register(thread, listener.local_addr().unwrap().port());
        timeout(DEADLINE, async {
            let mut browser = TcpStream::connect(proxy.address).await.unwrap();
            let request = format!(
                "POST / HTTP/1.1\r\nHost: {}\r\nForwarded: host=other\r\nX-Forwarded-Host: other\r\nContent-Length: 6\r\n\r\nabc",
                proxy.authority(thread)
            );
            browser.write_all(request.as_bytes()).await.unwrap();
            let (mut server, _) = listener.accept().await.unwrap();
            let upload = headers(&mut server).await;
            assert!(upload.starts_with("POST / HTTP/1.1"));
            assert!(!upload.contains("other"));
            let mut part = [0; 3];
            server.read_exact(&mut part).await.unwrap();
            assert_eq!(&part, b"abc");
            browser.write_all(b"def").await.unwrap();
            server.read_exact(&mut part).await.unwrap();
            assert_eq!(&part, b"def");
            server.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\none").await.unwrap();
            assert!(headers(&mut browser).await.starts_with("HTTP/1.1 200"));
            browser.read_exact(&mut part).await.unwrap();
            assert_eq!(&part, b"one");
            server.write_all(b"two").await.unwrap();
            browser.read_exact(&mut part).await.unwrap();
            assert_eq!(&part, b"two");
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn live_reload_stream_closes_when_the_lane_stops() {
        let proxy = Preview::bind_from(0).unwrap();
        let thread = Uuid::new_v4();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        proxy.register(thread, listener.local_addr().unwrap().port());
        timeout(DEADLINE, async {
            let mut browser = TcpStream::connect(proxy.address).await.unwrap();
            let upgrade = "Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
            let request = format!("GET /reload HTTP/1.1\r\nHost: {}\r\n{upgrade}", proxy.authority(thread));
            browser.write_all(request.as_bytes()).await.unwrap();
            let (mut server, _) = listener.accept().await.unwrap();
            assert!(headers(&mut server).await.to_lowercase().contains("upgrade: websocket"));
            let response = format!("HTTP/1.1 101 Switching Protocols\r\n{upgrade}");
            server.write_all(response.as_bytes()).await.unwrap();
            assert!(headers(&mut browser).await.starts_with("HTTP/1.1 101"));
            server.write_all(b"reload").await.unwrap();
            let mut buffer = [0; 6];
            browser.read_exact(&mut buffer).await.unwrap();
            assert_eq!(&buffer, b"reload");
            proxy.remove(thread);
            assert_eq!(browser.read(&mut buffer).await.unwrap(), 0);
        })
        .await
        .unwrap();
    }
}
