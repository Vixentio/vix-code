"""Run one test with a fresh database. Destruction of its volume removes all accounts."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys

from local_stack import Stack
import team


def run_threads(stack, repo):
    functions = repo / "supabase/functions"
    config = json.loads((functions / "deno.json").read_text())
    config["imports"]["sharing/"] = (functions / "_shared/sharing").as_uri() + "/"
    Path("deno.json").write_text(json.dumps(config))
    subprocess.run(["deno", "run", "--cached-only", "--frozen", "--lock", functions / "deno.lock",
                    "--allow-net=127.0.0.1:58708", "--allow-env", "--allow-read=" + str(Path.cwd()),
                    "--allow-write=" + str(Path.cwd()), "--allow-run=" + str(Path.cwd() / "bin/vixentio-sidecar"),
                    "test.js"], env=dict(stack.env, SUPABASE_DB_URL=stack.db), check=True)


def run_host(stack):
    data = team.seed(stack, print)
    folder = Path.cwd()
    values = {
        "URL": stack.api, "KEY": stack.key, "FUNCTIONS": stack.functions,
        "SHARE": data["share"], "PROJECT": data["project"],
        "REPO": folder / "acme-web", "WORK": folder / "data",
        "SIDECAR": folder / "bin/vixentio-sidecar", "GUARD": folder / "bin/vixentio-agent-guard",
        "FAKE_CLAUDE": folder / "bin/fake-claude",
    }
    for prefix, role in [("OWNER", "owner"), ("EDITOR", "teammate")]:
        values[prefix + "_EMAIL"] = data[role]["email"]
        values[prefix + "_PASSWORD"] = data[role]["password"]
    env = dict(os.environ, VIXCODE_HOST_E2E_THROWAWAY="1")
    env.update({"VIXCODE_E2E_" + k: str(v) for k, v in values.items()})
    subprocess.run(["cargo", "test", "--test", "host_e2e", "--", "--nocapture"],
                   cwd=Path(__file__).resolve().parents[2] / "src-tauri", env=env, check=True)


def main(name, repo):
    if name not in ("vixteam", "vixhost"):
        raise ValueError("Unknown test")
    stack = Stack(name, Path.cwd() / "stack")
    threads = name == "vixteam"
    filename, contents = ("hello.txt", "Original\n") if threads else ("index.html", "<h1>Original</h1>\n")
    team.project(Path("acme-web"), filename, contents)
    stack.check_docker()
    stack.prepare(repo)
    proc = None
    try:
        print("Applying migrations to " + name, flush=True)
        stack.start()
        stack.status()
        if threads:
            run_threads(stack, repo)
        else:
            proc = stack.serve(repo)
            stack.ready(proc)
            run_host(stack)
    finally:
        if proc:
            proc.terminate()
            proc.wait(timeout=10)
        stack.remove()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(130))
    main(sys.argv[1], Path(sys.argv[2]))
