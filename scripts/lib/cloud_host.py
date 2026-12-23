#!/usr/bin/env -S python3 -B
"""The local cloud stand-in's host launcher: one native vixentio-host per cloud run, on this Mac.

`up --cloud` writes the launch settings (`write_settings`). The served functions start this file with
`launch <run>` and the run's bootstrap on stdin each time `cloudRunStart` answers one (functions.js), the way a
provider's launch starts a VM in production. The host gets only local values: the functions origin on 127.0.0.1,
the publishable key, the bootstrap, a scratch clone of the seeded project, fake-claude and fake-gh. The bootstrap
is never written to disk or a log. `stop_all` ends every host it started (`down`, or functions stopping).
"""
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import uuid

SETTINGS_KEYS = ("host", "guard", "claude", "gh", "git", "api", "key", "repository", "runs", "timeout")
BOOTSTRAP = re.compile(r"vxb_[A-Za-z0-9_-]{1,96}")
# A Publish the person asks for: commit and push the task's branch through Vixentio's MCP tools; a cloud run publishes
# branch-only, and fake-gh answers the host's GitHub checks. The first invocation is the task itself; it edits only README.md.
README = "# Acme web\n\nA line from the local cloud stand-in.\n"
PUBLISH_STEPS = [{"tool": "mcp__vixentio__vixentio_git_commit", "input": {"message": "Add a line to the README"}},
                 {"tool": "mcp__vixentio__vixentio_git_push", "input": {}}]


def agent_script(workspace):
    """fake-claude's runs: the task's edit, then the Publish step's commit and push."""
    return {"runs": [
        {"steps": [{"tool": "Edit", "input": {"file_path": f"{workspace}/project/README.md"},
                    "effect": {"write": {"README.md": README}}}],
         "resultText": "Added a line to the README."},
        {"steps": PUBLISH_STEPS, "resultText": "Committed and pushed the task's branch."},
    ]}


def run_folder(settings, run):
    """The run's own scratch folder; the run id must be a UUID, so it can't name another place."""
    return Path(settings["runs"]) / str(uuid.UUID(run))


def host_environment(settings, folder, bootstrap):
    """Everything vixentio-host reads (HostConfiguration), all local. Nothing is inherited from the caller."""
    if not BOOTSTRAP.fullmatch(bootstrap):
        raise ValueError("bootstrap")
    folder = Path(folder)
    home, tmp = folder / "home", folder / "tmp"
    # The person's own git configuration (signing, credential helpers) must never reach the run.
    git_isolation = {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}
    env = {
        "HOME": str(home), "TMPDIR": str(tmp) + "/", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8",
        **git_isolation,
        "VIXENTIO_HOST_API_URL": settings["api"], "VIXENTIO_HOST_PUBLISHABLE_KEY": settings["key"],
        "VIXENTIO_HOST_BOOTSTRAP": bootstrap,
        "VIXENTIO_HOST_REPOSITORY": settings["repository"], "VIXENTIO_HOST_WORKSPACE": str(folder / "workspace"),
        "VIXENTIO_HOST_CLAUDE": settings["claude"], "VIXENTIO_HOST_GUARD": settings["guard"],
        "VIXENTIO_HOST_GIT": settings["git"], "VIXENTIO_HOST_GH": settings["gh"],
        # Bubblewrap is Linux only: on macOS the agent runs under the guard alone.
        "VIXENTIO_HOST_SANDBOX": "0",
        "VIXENTIO_HOST_AGENT_ENV_FAKE_CLAUDE_SCRIPT": str(folder / "agent/script.json"),
        "VIXENTIO_HOST_AGENT_ENV_FAKE_CLAUDE_RECORD": str(folder / "agent/record.json"),
        "VIXENTIO_HOST_GIT_ENV_FAKE_GH_STATE": str(folder / "fake-gh.json"),
        "VIXENTIO_HOST_GIT_ENV_FAKE_GH_GIT": settings["git"],
        "VIXENTIO_HOST_GIT_ENV_FAKE_GH_LOG": str(folder / "gh.log"),
        # Not a token anywhere: fake-gh never contacts GitHub.
        "VIXENTIO_HOST_GIT_ENV_GH_TOKEN": "local-placeholder",
    }
    env.update({"VIXENTIO_HOST_GIT_ENV_" + k: v for k, v in git_isolation.items()})
    return env


def prepare(settings, folder):
    """The run's scratch files: a home, the agent's script and fake GitHub's state over the bare remote."""
    folder.mkdir(mode=0o700)
    for name in ("home", "tmp", "agent"):
        (folder / name).mkdir(mode=0o700)
    (folder / "agent/script.json").write_text(json.dumps(agent_script(folder / "workspace")))
    (folder / "fake-gh.json").write_text(json.dumps({
        "remote": settings["repository"], "defaultBranch": "main", "signedIn": True, "pulls": [], "nextNumber": 1,
        "repository": "example/acme-web"}))


def pid_of(folder, host):
    """The running host of this run folder, or None. A recycled PID must never be signalled."""
    path = Path(folder) / "host.pid"
    try:
        pid = int(path.read_text())
    except (OSError, ValueError):
        return None
    if pid <= 1:
        return None
    try:
        command = subprocess.check_output(["ps", "-ww", "-p", str(pid), "-o", "command="], text=True,
                                          stderr=subprocess.DEVNULL).strip()
    except subprocess.CalledProcessError:
        return None
    return pid if command == host else None


def stop(pid, wait=5.0):
    """Ends the host's whole process group (the agent and git it started), politely and then for sure."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(pid, sig)
        except (ProcessLookupError, PermissionError):
            return
        deadline = time.monotonic() + wait
        while time.monotonic() < deadline:
            try:
                os.killpg(pid, 0)
            except (ProcessLookupError, PermissionError):
                # PermissionError: only an exited leader is left, waiting for its parent to collect it.
                return
            time.sleep(0.1)


def stop_all(settings_path):
    """Stops every host the launcher started for this stack. Returns how many were running."""
    try:
        settings = load_settings(settings_path)
    except (OSError, ValueError):
        return 0
    runs, stopped = Path(settings["runs"]), 0
    for folder in sorted(runs.iterdir()) if runs.is_dir() else ():
        pid = pid_of(folder, settings["host"])
        if pid:
            stop(pid)
            stopped += 1
    return stopped


def write_settings(path, **settings):
    if set(settings) != set(SETTINGS_KEYS):
        raise ValueError("settings")
    temp = Path(path).with_suffix(".tmp")
    temp.unlink(missing_ok=True)
    with temp.open("x") as f:
        json.dump(settings, f)
    temp.replace(path)


def load_settings(path):
    settings = json.loads(Path(path).read_text())
    if set(settings) != set(SETTINGS_KEYS):
        raise ValueError("settings")
    return settings


def launch(settings, run, bootstrap):
    folder = run_folder(settings, run)
    env = host_environment(settings, folder, bootstrap)
    prepare(settings, folder)
    with (folder / "host.log").open("x") as log:
        process = subprocess.Popen([settings["host"]], env=env, cwd=folder, stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    (folder / "host.pid").write_text(str(process.pid))

    def end(*_):
        stop(process.pid)
        sys.exit(1)
    previous = signal.signal(signal.SIGTERM, end)
    try:
        # The provider's hard timeout: a host that outlives it is stopped, as a VM would be.
        code = process.wait(timeout=settings["timeout"])
    except subprocess.TimeoutExpired:
        stop(process.pid)
        code = "timeout"
    finally:
        signal.signal(signal.SIGTERM, previous)
    (folder / "host.exit").write_text(str(code))


def main(args):
    # Started by the functions process only: `launch <run id>`, the bootstrap on stdin.
    if len(args) != 2 or args[0] != "launch":
        sys.exit(2)
    settings = load_settings(os.environ["VIXREAL_CLOUD_HOST_SETTINGS"])
    bootstrap = sys.stdin.read(200).strip()
    launch(settings, args[1], bootstrap)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception:
        # Never echo a value: the host's log in the run folder says what it did.
        sys.exit(1)
