"""Publish (commit, push, open a pull request) against a fake GitHub on this Mac: no GitHub, no real gh sign-in.

publish-fixture makes build/realcheck/publish: a local bare repository as `origin`, a working clone with one commit,
and fake-gh (the app repository's test-only GitHub CLI) with its state file. It prints the folder to add in the app and
the Debug-only variables (VIXCODE_GH, VIXCODE_GIT_ENV) that make the engine publish through fake-gh.

publish-check proves the same path without the app, in its own fixture (build/realcheck/publish-check): it drives the
built engine over JSON-RPC with fake-claude as the agent. It prints state words and names only.

Why the person's gh can't run here: the engine's only gh is the one its publisher is made with, and an engine started
with --gh makes every publisher with that path (SidecarHostDependencies.live(for:)). An engine that doesn't know --gh
(a Release build) refuses the argument and exits before doing anything. The check can't be wrapped in sandbox-exec as
well: the engine starts the agent in a sandbox of its own, and macOS refuses a sandbox inside a sandbox.
"""
import json
import os
from pathlib import Path
import select
import shlex
import shutil
import subprocess
import sys
import time
import uuid

GIT = "/usr/bin/git"
PROJECT_NAME = "acme-publish"
FILES = {"README.md": "# Acme publish\n\nA scratch project for checking Publish against a fake GitHub.\n",
         "hello.txt": "Hello\n"}
CHANGED = "hello.txt"
IDENTITY = {"user.name": "Vix Code Check", "user.email": "publish-check@example.test", "commit.gpgsign": "false"}
TIMEOUT = 180


def git_environment():
    """git without the person's global or system configuration (signing, hooks, credential helpers)."""
    return {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "PATH": "/usr/bin:/bin"}


def fake_gh_state(remote, signed_in):
    """fake-gh's state file: the bare remote it reads branches from, and whether `gh auth status` says signed in."""
    return {"remote": str(remote), "defaultBranch": "main", "signedIn": bool(signed_in), "pulls": [], "nextNumber": 1,
            "repository": "example/acme-publish"}


def publish_environment(folder):
    """KEY=VALUE pairs for Publish's git and gh (the engine's --git-env, the app's VIXCODE_GIT_ENV)."""
    folder = Path(folder)
    pairs = {"FAKE_GH_STATE": folder / "fake-gh.json", "FAKE_GH_GIT": GIT, "FAKE_GH_LOG": folder / "gh.log",
             "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}
    for name, value in pairs.items():
        if ";" in str(value) or "\n" in str(value):
            raise ValueError(name)
    return [f"{name}={value}" for name, value in pairs.items()]


def app_environment(folder, engine_dir):
    """The extra environment a Debug build of the app needs so its engine runs fake-gh and never the person's gh."""
    folder = Path(folder)
    return {"VIXCODE_ENGINE_DIR": str(engine_dir), "VIXCODE_GH": str(folder / "bin/gh"),
            "VIXCODE_GIT_ENV": ";".join(publish_environment(folder))}


def gh_commands(log):
    """The first two words of each fake-gh call, in order, from its log (one JSON argv per line)."""
    words = []
    for line in log.splitlines():
        if line.strip():
            argv = json.loads(line)
            words.append(" ".join(argv[:2]))
    return words


def run(*args, cwd=None):
    return subprocess.run(args, cwd=cwd, env=git_environment(), check=True, capture_output=True, text=True).stdout.strip()


def make_fixture(folder, fake_gh, signed_in):
    """A fresh fixture in `folder` (removed first): origin.git, project (a clone with one commit), bin/gh, the state."""
    folder = Path(folder)
    if folder.is_symlink() or folder.parent.is_symlink():
        raise RuntimeError("symlink")
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True, mode=0o700)
    seed, origin, project = folder / "seed", folder / "origin.git", folder / "project"
    run(GIT, "init", "-q", "--bare", "-b", "main", str(origin))
    seed.mkdir()
    run(GIT, "init", "-q", "-b", "main", cwd=seed)
    for name, text in FILES.items():
        (seed / name).write_text(text)
    run(GIT, "add", "-A", cwd=seed)
    run(GIT, "-c", "user.name=" + IDENTITY["user.name"], "-c", "user.email=" + IDENTITY["user.email"],
        "-c", "commit.gpgsign=false", "commit", "-qm", "Initial commit", cwd=seed)
    run(GIT, "push", "-q", str(origin), "main", cwd=seed)
    shutil.rmtree(seed)
    run(GIT, "clone", "-q", str(origin), str(project))
    for key, value in IDENTITY.items():
        run(GIT, "config", "--local", key, value, cwd=project)
    (folder / "bin").mkdir()
    shutil.copy2(fake_gh, folder / "bin/gh")
    (folder / "fake-gh.json").write_text(json.dumps(fake_gh_state(origin, signed_in), indent=2) + "\n")
    (folder / "gh.log").write_text("")
    return project


class Engine:
    """vixentio-sidecar on stdio: requests by id, notifications collected as they arrive."""

    def __init__(self, argv, env):
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     env=env, text=True, bufsize=1)
        self.next_id = 0
        self.buffer = ""

    def send(self, method, params):
        self.next_id += 1
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        return self.next_id

    def messages(self, deadline):
        while time.monotonic() < deadline:
            ready, _, _ = select.select([self.proc.stdout], [], [], 1)
            if not ready:
                if self.proc.poll() is not None:
                    raise RuntimeError("The engine stopped.")
                continue
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError("The engine stopped.")
            message = json.loads(line)
            if "method" in message and "id" in message:
                # The engine asks the client nothing in this flow; refuse anything it asks.
                self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                                                  "error": {"code": -32601, "message": "Not here."}}) + "\n")
                self.proc.stdin.flush()
                continue
            yield message
        raise RuntimeError("Timed out.")

    def call(self, method, params, timeout=TIMEOUT):
        wanted = self.send(method, params)
        for message in self.messages(time.monotonic() + timeout):
            if message.get("id") == wanted:
                if "error" in message:
                    data = message["error"].get("data") or {}
                    raise RuntimeError(f"{method} refused: {data.get('reason', message['error'].get('code'))}")
                return message["result"]

    def stop(self):
        try:
            self.send("shutdown", {})
            self.proc.wait(timeout=20)
        except (OSError, subprocess.TimeoutExpired):
            self.proc.kill()
            self.proc.wait()


def agent_script():
    return {"runs": [{"steps": [{"tool": "Edit", "input": {"file_path": CHANGED},
                                 "effect": {"write": {CHANGED: "Hello from the publish check\n"}}}],
                      "resultText": "Changed the greeting."}]}


def publish_check(folder, tools, engine_dir, signed_in):
    project = make_fixture(folder, tools["fake-gh"], signed_in)
    folder = Path(folder)
    print(f"Fixture: {folder} (fake-gh {'signed in' if signed_in else 'signed out'})")
    script = folder / "fake-claude-script.json"
    script.write_text(json.dumps(agent_script()))
    argv = [str(engine_dir / "vixentio-sidecar"),
            "--data", str(folder / "engine"), "--guard", str(engine_dir / "vixentio-agent-guard"),
            "--claude", str(tools["fake-claude"]), "--agent-env", f"FAKE_CLAUDE_SCRIPT={script}",
            "--gh", str(folder / "bin/gh")]
    for pair in publish_environment(folder):
        argv += ["--git-env", pair]
    env = {"HOME": os.environ["HOME"], "USER": os.environ.get("USER", ""), "LOGNAME": os.environ.get("LOGNAME", ""),
           "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8", "TMPDIR": os.environ.get("TMPDIR", "/tmp/")}
    engine = Engine(argv, env)
    thread = str(uuid.uuid4())
    try:
        engine.call("hello", {"protocol": 1, "client": "publish-check"})
        started = engine.send("thread.start", {"thread": thread, "instruction": "Change the greeting in hello.txt.",
                                               "mode": "auto",
                                               "project": {"id": str(uuid.uuid4()), "name": PROJECT_NAME,
                                                           "root": str(project)}})
        state = None
        for message in engine.messages(time.monotonic() + TIMEOUT):
            if message.get("id") == started and "error" in message:
                raise RuntimeError("thread.start refused")
            method, params = message.get("method"), message.get("params") or {}
            if method == "thread.failed" and params.get("thread") == thread:
                raise RuntimeError("The lane failed: " + str(params.get("reason")))
            if method == "thread.task" and params.get("thread") == thread and params.get("state") != state:
                state = params.get("state")
                print("Lane: " + str(state))
                if state == "readyForReview":
                    break
                if state in ("failed", "stopped", "noChanges"):
                    raise RuntimeError("The lane ended without a change to publish.")
        preflight = engine.call("thread.publishPreflight", {"threads": [thread]})
        print(f"Preflight: gh {preflight.get('gitHubStatus')}, blocker {preflight.get('blocker') or 'none'}, "
              f"branch {preflight.get('branch')}, files {', '.join(f['path'] for f in preflight.get('files') or [])}")
        published = None
        if signed_in:
            if preflight.get("blocker"):
                raise RuntimeError("Signed in, but Publish is held up.")
            published = engine.call("thread.publish", {"threads": [thread], "title": "Change the greeting",
                                                       "body": "Made by publish-check.", "draft": False})
            print(f"Published: pull request #{published['number']}, branch {published['branch']}")
        elif preflight.get("blocker") != "signed_out":
            raise RuntimeError("Signed out, but Publish wasn't held up for the sign-in.")
    finally:
        engine.stop()
    calls = gh_commands((folder / "gh.log").read_text())
    print("fake-gh calls: " + (", ".join(dict.fromkeys(calls)) or "none"))
    if not calls:
        raise RuntimeError("fake-gh never ran.")
    origin = folder / "origin.git"
    branches = run(GIT, "--git-dir", str(origin), "for-each-ref", "--format=%(refname:short)", "refs/heads").split()
    print("Origin branches: " + ", ".join(branches))
    if not signed_in:
        if branches != ["main"]:
            raise RuntimeError("Something reached origin while signed out.")
        print("Held up for the GitHub sign-in; nothing was pushed.")
        return
    branch = published["branch"]
    if branch not in branches:
        raise RuntimeError("The branch didn't arrive in origin.")
    count = run(GIT, "--git-dir", str(origin), "rev-list", "--count", f"main..{branch}")
    changed = run(GIT, "--git-dir", str(origin), "diff", "--name-only", "main", branch).split()
    print(f"Branch {branch}: {count} commit(s) on main, changed {', '.join(changed)}")
    pulls = json.loads((folder / "fake-gh.json").read_text()).get("pulls", [])
    for pull in pulls:
        print(f"fake-gh pr create: #{pull['number']} {pull['state'].lower()}, head {pull['head']}, base {pull['base']}, "
              f"title \"{pull['title']}\", draft {str(pull['isDraft']).lower()}")
    if count != "1" or changed != [CHANGED] or [p["head"] for p in pulls] != [branch]:
        raise RuntimeError("The published change isn't the lane's one commit.")
    print("Publish went through the fake GitHub.")


def print_fixture(folder, engine_dir, signed_in):
    print(f"Fixture ready, fake-gh {'signed in' if signed_in else 'signed out'}.")
    print(f"Project folder to add in the app: {Path(folder) / 'project'}")
    print("Launch a Debug build of the app with:")
    for name, value in app_environment(folder, engine_dir).items():
        print(f"  {name}={shlex.quote(value)}")
    print("Optionally VIXCODE_CLAUDE and VIXCODE_AGENT_ENV for fake-claude. Origin: "
          f"{Path(folder) / 'origin.git'}; fake-gh records calls in {Path(folder) / 'gh.log'}.")


def main(args, root, tools, engine_dir):
    signed_in = "--signed-out" not in args[1:]
    if args[1:] not in ([], ["--signed-out"]):
        sys.exit("Invalid command. See scripts/real-check-stack.sh --help.")
    missing = [name for name, path in tools.items() if not os.access(path, os.X_OK)]
    if missing:
        sys.exit("Missing " + ", ".join(missing) + ". Run scripts/real-check-stack.sh build-cloud-host first.")
    for name in ("vixentio-sidecar", "vixentio-agent-guard"):
        if not os.access(engine_dir / name, os.X_OK):
            sys.exit(f"Missing {engine_dir / name}. Build the engine in the app checkout first.")
    if args[0] == "publish-fixture":
        folder = root / "build/realcheck/publish"
        make_fixture(folder, tools["fake-gh"], signed_in)
        print_fixture(folder, engine_dir, signed_in)
    else:
        publish_check(root / "build/realcheck/publish-check", tools, engine_dir, signed_in)
