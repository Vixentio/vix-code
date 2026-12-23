"""Disposable Supabase projects used only by Vix Code's local checks."""
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import shutil
import socket
import sys
import subprocess
import time
from urllib.parse import urlsplit

from loopback import loopback

PORTS = {"vixhost": 58680, "vixteam": 58706, "vixreal": 58720}
COMPOSE = "com.docker.compose.project"


def output(*args, **kwargs):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, **kwargs).strip()


class Stack:
    def __init__(self, name, folder):
        self.name = name
        self.base = PORTS[name]
        self.folder = folder
        self.api = f"http://127.0.0.1:{self.base + 1}"
        self.functions = f"http://127.0.0.1:{self.base + 5}"
        # The planner's stand-in for Anthropic, inside the functions process (fake_anthropic.js).
        self.fake_anthropic = self.base + 6
        # Don't inherit remote project, proxy, provider or model credentials.
        self.env = {k: os.environ[k] for k in ("HOME", "PATH", "TMPDIR") if k in os.environ}

    def check_docker(self):
        try:
            host = output("docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}", env=self.env)
            if not host.startswith("unix://"):
                sys.exit("A local Docker socket is required.")
            self.socket = host.removeprefix("unix://")
            output("docker", "info", "--format", "{{.ServerVersion}}", env=self.env)
        except (OSError, subprocess.CalledProcessError):
            print("Docker is not running.", file=sys.stderr)
            sys.exit(2)

    def cli(self, *args):
        return output("supabase", *args, "--workdir", self.folder, cwd=self.folder, env=self.env)

    def preflight(self, resume=False):
        volumes = self.resources("volume")
        if self.resources("container") or self.resources("network") or (volumes and not resume):
            raise RuntimeError("Existing stack")
        if resume:
            for volume in volumes:
                self.checked("volume", volume)
            if "supabase_db_" + self.name not in volumes:
                raise RuntimeError("Missing local database")
        for cmd in (["ps", "-a"], ["volume", "ls"], ["network", "ls"]):
            names = output("docker", *cmd, "--format", "{{.Names}}" if cmd[0] == "ps" else "{{.Name}}")
            if any(n.endswith("_" + self.name) and n not in volumes for n in names.splitlines()):
                raise RuntimeError("Existing project")
        for port in range(self.base, self.base + (3 if self.name == "vixteam" else 10)):
            with socket.socket() as sock:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                sock.bind(("127.0.0.1", port))

    def prepare(self, repo):
        self.preflight()
        # Copy only migrations. Never import linked metadata, hosted config or environment files.
        config = self.folder / "supabase"
        config.mkdir(parents=True)
        shutil.copytree(repo / "supabase/migrations", config / "migrations", ignore=shutil.ignore_patterns(".env*"))
        (config / "config.toml").write_text(self.config())

    def config(self):
        return f'''project_id = "{self.name}"
[api]
port = {self.base + 1}
[db]
shadow_port = {self.base}
port = {self.base + 2}
major_version = 17
[db.seed]
enabled = false
[auth.rate_limit]
sign_in_sign_ups = 1000
'''

    def start(self):
        if (self.folder / "supabase/config.toml").read_text() != self.config():
            raise RuntimeError("Unexpected config")
        args = ("db", "start") if self.name == "vixteam" else (
            "start", "-x", "studio,imgproxy,logflare,vector,supavisor,postgres-meta,mailpit,edge-runtime")
        with loopback(self.socket, self.name, self.base) as host:
            output("supabase", *args, "--workdir", self.folder, cwd=self.folder, env=dict(self.env, DOCKER_HOST=host))

    def status(self):
        ports = [("db", 5432, self.base + 2)]
        if self.name != "vixteam":
            ports.append(("kong", 8000, self.base + 1))
        for service, internal, external in ports:
            bound = output("docker", "port", self.container(service), f"{internal}/tcp")
            if bound != f"127.0.0.1:{external}":
                raise RuntimeError("Unexpected port binding")
        raw = self.cli("status", "-o", "json")
        info = json.loads(raw[raw.index("{"):raw.rindex("}") + 1])
        db = urlsplit(info["DB_URL"])
        if (db.scheme, db.hostname, db.port) != ("postgresql", "127.0.0.1", self.base + 2):
            raise RuntimeError("Unexpected database")
        self.db = info["DB_URL"]
        if self.name != "vixteam":
            if info["API_URL"] != self.api or not re.fullmatch(r"sb_publishable_[\w-]{1,185}", info["PUBLISHABLE_KEY"], re.ASCII):
                raise RuntimeError("Unexpected API")
            self.key = info["PUBLISHABLE_KEY"]
            self.secret = info["SECRET_KEY"]

    def resources(self, kind):
        # Supabase CLI labels all three kinds. Use immutable IDs for containers.
        args = {"container": ["ps", "-aq", "--no-trunc"], "volume": ["volume", "ls", "-q"],
                "network": ["network", "ls", "-q", "--no-trunc"]}[kind]
        return output("docker", *args, "--filter", f"label={COMPOSE}=supabase_{self.name}").splitlines()

    def checked(self, kind, resource):
        field = ".Config.Labels" if kind == "container" else ".Labels"
        labels = json.loads(output("docker", kind, "inspect", "--format", "{{json " + field + "}}", resource))
        if labels.get(COMPOSE) != "supabase_" + self.name or labels.get("com.supabase.cli.project") != self.name:
            raise RuntimeError("Unexpected project label")
        return resource

    def remove(self, keep=False):
        for kind in ("container", "network", "volume"):
            if kind == "volume" and keep:
                continue
            for resource in self.resources(kind):
                flags = ["-f", "-v"] if kind == "container" else []
                output("docker", kind, "rm", *flags, self.checked(kind, resource))

    def container(self, service):
        name = "supabase_" + service + "_" + self.name
        cid = output("docker", "container", "inspect", "--format", "{{.Id}}", name)
        return self.checked("container", cid)

    def serve(self, repo, features=(), extra_env=None, allow_run=()):
        functions = repo / "supabase/functions"
        # No model, SMTP or GitHub credentials. Even a misconfigured function
        # can only connect to this stack's API, database and function listener,
        # and with the planner on, the fake Anthropic beside it.
        port = self.base + 5
        ports = [self.base + 1, self.base + 2, port] + ([self.fake_anthropic] if "planner" in features else [])
        net = ",".join(f"127.0.0.1:{p}" for p in ports)
        here = Path(__file__).parent
        read = [str(functions)] + ([str(here / "fake_plan.json")] if "planner" in features else [])
        env = dict(self.env, **(extra_env or {}), SUPABASE_URL=self.api, SUPABASE_ANON_KEY=self.key,
                   SUPABASE_SERVICE_ROLE_KEY=self.secret, SUPABASE_DB_URL=self.db, VIXREAL_FEATURES=",".join(features))
        # With the cloud stand-in, only its host launcher may be started (cloud_host.py).
        run = ["--allow-run=" + ",".join(str(p) for p in allow_run)] if allow_run else []
        return subprocess.Popen([
            "deno", "run", "--frozen", "--cached-only", "--config", functions / "deno.json",
            "--allow-net=" + net, "--allow-env", "--allow-read=" + ",".join(read), *run,
            here / "functions.js", functions.as_uri(), str(port),
        ], cwd=self.folder, env=env, start_new_session=True, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def ready(self, process=None, names=("sharing", "chat")):
        for _ in range(150):
            if process and process.poll() is not None:
                break
            try:
                for name in names:
                    conn = HTTPConnection("127.0.0.1", self.base + 5, timeout=1)
                    try:
                        conn.request("OPTIONS", "/" + name)
                        if conn.getresponse().status != 204:
                            raise RuntimeError("Unexpected function response")
                    finally:
                        conn.close()
                return
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("Functions unavailable")
