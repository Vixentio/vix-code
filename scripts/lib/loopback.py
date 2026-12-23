"""Pin Supabase CLI's Docker port publications to this computer.

Docker Desktop ignores the bridge's host_binding_ipv4 option. The CLI has no
bind-address flag, so give just its start process a private Unix socket and
supply HostIp on container creation. Nothing here listens on TCP.
"""
from contextlib import contextmanager
import http.client
import json
from pathlib import Path
import select
import socket
import socketserver
import tempfile
import threading


class DockerRequest(socketserver.StreamRequestHandler):
    # Keep upgrades (docker exec) and streamed bodies byte-for-byte.
    rbufsize = 0

    def handle(self):
        start = self.rfile.readline(8192)
        if not start:
            return
        method, path, _ = start.split()
        headers = http.client.parse_headers(self.rfile)
        # Use only cached images. A missing image must not silently fill the disk.
        if method == b"POST" and path.split(b"?")[0].endswith(b"/images/create"):
            self.wfile.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return
        body = b""
        if method == b"POST" and path.split(b"?")[0].endswith(b"/containers/create"):
            size = int(headers["Content-Length"])
            body = self.request.recv(size, socket.MSG_WAITALL)
            config = json.loads(body)
            ports = config.get("HostConfig", {}).get("PortBindings") or {}
            if ports:
                if config["Labels"]["com.docker.compose.project"] != self.server.project:
                    return
                for mappings in ports.values():
                    for mapping in mappings:
                        if int(mapping["HostPort"]) not in self.server.allowed:
                            return
                        mapping["HostIp"] = "127.0.0.1"
                body = json.dumps(config).encode()
                headers.replace_header("Content-Length", str(len(body)))
        # One request per connection, including when the CLI uses HTTP keep-alive.
        if "Upgrade" not in headers:
            del headers["Connection"]
            headers["Connection"] = "close"
        with socket.socket(socket.AF_UNIX) as docker:
            docker.connect(self.server.upstream)
            docker.sendall(start + bytes(headers).replace(b"\n", b"\r\n") + body)
            peers = {docker: self.request, self.request: docker}
            while peers:
                ready, _, _ = select.select(list(peers), [], [], 300)
                if not ready:
                    return
                for source in ready:
                    block = source.recv(65536)
                    if block:
                        peers[source].sendall(block)
                    elif source is docker:
                        return
                    else:
                        peers.pop(source).shutdown(socket.SHUT_WR)


class LocalSocket(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # The CLI reports the failed step. Never log Docker requests.
        pass


@contextmanager
def loopback(socket_path, name, base):
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        path = str(Path(folder) / "docker.sock")
        with LocalSocket(path, DockerRequest) as server:
            server.upstream = socket_path
            server.project = "supabase_" + name
            server.allowed = (base + 1, base + 2)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield "unix://" + path
            finally:
                server.shutdown()
                thread.join()
