"""Persistent local window check. No sessions or service credentials on disk."""
import base64
import fcntl
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid

import app_hook
import cloud_host
import local_stack
import publish_check
from local_stack import Stack, output
from team import login, post, project, seed, session, sharing, uid

ROOT = Path.cwd()
DEFAULT_REPO = ROOT.parent / "Vixentio-App"
REPO = Path(os.environ.get("VIXENTIO_APP_REPO", DEFAULT_REPO)).resolve()


def stack_choice(env):
    """vixreal on 5872x, or a throwaway stack for tests and for trying changes while vixreal is in use:
    VIXCODE_REALCHECK_STACK=<vix + letters> VIXCODE_REALCHECK_PORT=<a free base like 58740>, in its own folder."""
    name = env.get("VIXCODE_REALCHECK_STACK")
    if not name:
        return "vixreal", local_stack.PORTS["vixreal"], "realcheck"
    port = int(env.get("VIXCODE_REALCHECK_PORT", ""))
    if (not re.fullmatch(r"vix[a-z]{2,12}", name) or name in local_stack.PORTS or port % 10 or not 58000 <= port <= 59990
            or any(abs(port - used) < 10 for used in local_stack.PORTS.values())):
        raise ValueError("stack")
    return name, port, "realcheck-" + name


try:
    STACK_NAME, STACK_PORT, WORK_NAME = stack_choice(os.environ)
except ValueError:
    sys.exit("Invalid VIXCODE_REALCHECK_STACK or VIXCODE_REALCHECK_PORT.")
local_stack.PORTS.setdefault(STACK_NAME, STACK_PORT)
WORK = ROOT / "build" / WORK_NAME
CREDENTIALS = WORK / "credentials.env"
SESSION = WORK / "session.json"
PID = WORK / "functions.pid"
LAST = WORK / "last.json"
FEATURES = WORK / "functions.features"
CLOUD_KEY = WORK / "cloud.key"
# The cloud stand-in's hosts (cloud_host.py): its settings, the bare remote the runs clone and one folder per run.
CLOUD = WORK / "cloud"
CLOUD_SETTINGS = CLOUD / "settings.json"
LAUNCHER = Path(__file__).with_name("cloud_host.py")
# Built by `build-cloud-host` from the app checkout: vixentio-host, the guard, fake-claude and fake-gh, for this Mac.
HOST_BIN = REPO / "build/realcheck-host/bin"
HOST_TIMEOUT = 1800
# Not a key anywhere: only the fake Anthropic beside the stack accepts it (fake_anthropic.js).
PLACEHOLDER_KEY = "sk-ant-local-placeholder-not-a-real-key"
GRANT = "vix-code-local"
UP_OPTIONS = {"--planner": "planner", "--cloud": "cloud"}
STACK = Stack(STACK_NAME, WORK / "stack")


def step(description):
    global current
    current = description


def save(path, text):
    temp = path.with_suffix(".tmp")
    with temp.open("x") as f:
        f.write(text)
    temp.replace(path)


def credentials():
    step("reading local credentials")
    if CREDENTIALS.is_symlink() or CREDENTIALS.stat().st_mode & 0o777 != 0o600:
        raise RuntimeError()
    return dict(line.split("=", 1) for line in CREDENTIALS.read_text().splitlines())


def account(data, role):
    return {k: data[role + "_" + k.upper()] for k in ("id", "email", "password")}


def initialize():
    step("creating the Git project")
    project(WORK / "project", "README.md", "# Acme web\n")
    data = seed(STACK, step)
    # The server needs a live or sleeping host before an editor can queue work.
    # Sleep immediately. No worker claims the request until the real app opens.
    step("preparing the sleeping Auto host")
    owner = sharing(STACK, login(STACK, data["owner"]))
    host = owner("teamHostOpen", operation=uid(), device=uid(), share=data["share"],
                 name="Local queue", accepts=True, projects=[data["project"]],
                 modes=["auto"], maxAgents=1)["host"]
    owner("teamHostSleep", share=data["share"], lease=host["lease"])
    step("saving local credentials")
    fields = {"SHARE_ID": data["share"], "PROJECT_ID": data["project"]}
    for role in ("owner", "teammate"):
        for field, value in data[role].items():
            fields[(role + "_" + field).upper()] = value
    with CREDENTIALS.open("x") as file:
        for k, v in fields.items():
            file.write(f"{k}={v}\n")


def server_pid():
    if not PID.exists():
        return None
    pid = int(PID.read_text())
    if pid <= 1:
        raise RuntimeError()
    try:
        command = output("ps", "-ww", "-p", str(pid), "-o", "command=")
    except subprocess.CalledProcessError:
        return None
    # A recycled PID must never signal an unrelated process.
    if str(Path(__file__).with_name("functions.js")) in command and command.endswith(f" {STACK.base + 5}"):
        return pid
    return None


def stop_functions():
    step("stopping the local functions")
    pid = server_pid()
    if pid:
        os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            if not server_pid():
                break
            time.sleep(0.1)
        else:
            raise RuntimeError()
    PID.unlink(missing_ok=True)
    FEATURES.unlink(missing_ok=True)
    step("stopping the cloud hosts")
    cloud_host.stop_all(CLOUD_SETTINGS)


def down(keep=False):
    stop_functions()
    step("removing the vixreal containers and network")
    # Removing the checked database volume also deletes partially seeded users.
    STACK.remove(keep)
    if not keep and WORK.exists():
        step("cleaning up the scratch folder")
        for item in WORK.iterdir():
            if item.name == "logs" or item.suffix == ".log":
                continue
            if item.is_symlink() or not item.is_dir():
                item.unlink()
            else:
                shutil.rmtree(item)
        if not any(WORK.iterdir()):
            WORK.rmdir()


def features_of(args):
    """The options of `up`, as the functions process's feature list (planner, cloud), in a fixed order."""
    chosen = set()
    for arg in args:
        if arg not in UP_OPTIONS or UP_OPTIONS[arg] in chosen:
            raise ValueError(arg)
        chosen.add(UP_OPTIONS[arg])
    return tuple(f for f in UP_OPTIONS.values() if f in chosen)


def cloud_key():
    """A random local key for sealing project secrets; it never leaves this stack."""
    if not CLOUD_KEY.exists():
        with CLOUD_KEY.open("x") as file:
            file.write(base64.b64encode(os.urandom(32)).decode())
    if CLOUD_KEY.is_symlink() or CLOUD_KEY.stat().st_mode & 0o777 != 0o600:
        raise RuntimeError()
    return CLOUD_KEY.read_text()


def functions_env(features):
    env = {}
    if "planner" in features:
        # The gateway refuses a non-loopback ANTHROPIC_API_URL and --allow-net keeps it on 127.0.0.1 anyway.
        env.update(ANTHROPIC_API_KEY=PLACEHOLDER_KEY,
                   ANTHROPIC_API_URL=f"http://127.0.0.1:{STACK.fake_anthropic}/v1/messages")
    if "cloud" in features:
        # The provider stand-in, honored only when SUPABASE_URL is local (cloudHost.ts › cloudProvider). The functions
        # start a host for each run it answers (cloud_launch.js) through the launcher, with these settings.
        env.update(VIXENTIO_CLOUD_PROVIDER="local", VIXENTIO_PROJECT_SECRETS_KEY=cloud_key(),
                   VIXREAL_CLOUD_LAUNCHER=str(LAUNCHER), VIXREAL_CLOUD_HOST_SETTINGS=str(CLOUD_SETTINGS))
    return env


def host_tools():
    """The executables a local cloud run uses; all must exist before up --cloud."""
    tools = {name: HOST_BIN / name for name in ("vixentio-host", "vixentio-agent-guard", "fake-claude", "fake-gh")}
    if not all(os.access(path, os.X_OK) for path in tools.values()):
        sys.exit("The cloud host isn't built. Run scripts/real-check-stack.sh build-cloud-host first.")
    return tools


MIN_FREE_GB = 6.5
# Reused when they exist (the engine's guard, the developer package's own fake-claude); built otherwise.
EXISTING = {"vixentio-agent-guard": REPO / "build/engine-bin/vixentio-agent-guard",
            "fake-claude": REPO / "Packages/VixentioDeveloper/.build/out/Products/Debug/fake-claude"}
SINGLE_FILE = {"fake-claude": "Packages/VixentioDeveloper/Tests/FakeClaude/main.swift",
               "fake-gh": "Packages/VixentioDeveloper/Tests/FakeGH/main.swift"}


def free_gb():
    stat = os.statvfs("/")
    return stat.f_bavail * stat.f_frsize / 2**30


def build_cloud_host():
    """vixentio-host for this Mac (a debug build without debug info) and the test stand-ins, into HOST_BIN.
    The SwiftPM scratch folder is deleted afterwards; only the executables and the host's resources stay."""
    scratch = REPO / "build/realcheck-host/spm"
    env = dict(STACK.env)

    def room():
        if free_gb() < MIN_FREE_GB:
            sys.exit(f"Stopping: less than {MIN_FREE_GB} GB free.")
    room()
    step("building vixentio-host")
    products = ["vixentio-host"] + [p for p in ("vixentio-agent-guard",) if not os.access(EXISTING[p], os.X_OK)]
    for product in products:
        subprocess.run(["xcrun", "swift", "build", "-Xswiftc", "-gnone", "--scratch-path", str(scratch),
                        "--product", product], cwd=REPO / "Packages/VixentioHost", env=env, check=True)
        room()
    step("installing the cloud host tools")
    staged = HOST_BIN.with_name("bin.new")
    shutil.rmtree(staged, ignore_errors=True)
    staged.mkdir(parents=True)
    debug = scratch / "debug"
    for product in products:
        shutil.copy2(debug / product, staged / product)
    for bundle in debug.glob("*.bundle"):
        shutil.copytree(bundle, staged / bundle.name)
    for name, source in EXISTING.items():
        if os.access(source, os.X_OK):
            shutil.copy2(source, staged / name)
    for name, source in SINGLE_FILE.items():
        if not (staged / name).exists():
            step("building " + name)
            subprocess.run(["xcrun", "swiftc", "-swift-version", "6", "-Onone", "-gnone", str(REPO / source),
                            "-o", str(staged / name)], env=env, check=True)
    shutil.rmtree(HOST_BIN, ignore_errors=True)
    staged.rename(HOST_BIN)
    step("deleting the build folder")
    shutil.rmtree(scratch)
    size = sum(f.stat().st_size for f in HOST_BIN.rglob("*") if f.is_file())
    print(f"Cloud host tools: {HOST_BIN} ({size / 2**20:.0f} MB)")


def prepare_cloud(tools):
    """The bare remote the runs clone (a copy of the seeded project, never the project folder itself) and the
    launcher's settings. A run's work happens in its own folder under cloud/runs."""
    step("preparing the cloud hosts")
    CLOUD.mkdir(exist_ok=True)
    (CLOUD / "runs").mkdir(exist_ok=True)
    origin = CLOUD / "origin.git"
    if not origin.exists():
        output("git", "clone", "--bare", "-q", str(WORK / "project"), str(origin),
               env={"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "PATH": "/usr/bin:/bin"})
    cloud_host.write_settings(
        CLOUD_SETTINGS, host=str(tools["vixentio-host"]), guard=str(tools["vixentio-agent-guard"]),
        claude=str(tools["fake-claude"]), gh=str(tools["fake-gh"]), git="/usr/bin/git", api=STACK.functions,
        key=STACK.key, repository=str(origin), runs=str(CLOUD / "runs"), timeout=HOST_TIMEOUT)


def entitlement_sql(owner, grant):
    owner = str(uuid.UUID(owner))
    if grant:
        return ("insert into public.user_entitlements (user_id, entitlement, source, status, source_reference) "
                f"values ('{owner}', 'pro', 'manual', 'active', '{GRANT}') "
                "on conflict on constraint user_entitlements_source_key do update set status = 'active', valid_until = null")
    return f"delete from public.user_entitlements where user_id = '{owner}' and source_reference = '{GRANT}'"


def psql(sql):
    output("docker", "exec", STACK.container("db"), "psql", "-U", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql)


def up(features=()):
    step("locating the Vixentio migrations and functions")
    for source in ("migrations", "functions/deno.lock", "functions/sharing/index.ts", "functions/chat/index.ts") + \
            (("functions/ai-gateway/index.ts",) if "planner" in features else ()):
        if not (REPO / "supabase" / source).exists():
            sys.exit("Could not find the Vixentio server. Set VIXENTIO_APP_REPO to the app checkout.")
    tools = host_tools() if "cloud" in features else None
    step("checking the vixreal project and ports")
    fresh = not CREDENTIALS.exists()
    resume = not fresh and not STACK.resources("container")
    if fresh:
        STACK.prepare(REPO)
    elif resume:
        STACK.preflight(resume=True)
    try:
        if fresh or resume:
            step("starting Supabase and applying migrations")
            STACK.start()
        step("checking the local backend")
        STACK.status()
        want = ",".join(features)
        if server_pid() and (FEATURES.read_text() if FEATURES.exists() else "") != want:
            # Started with other options: the function environment differs, so start it again.
            stop_functions()
        step("starting the local functions")
        proc = None
        if not server_pid():
            proc = STACK.serve(REPO, features, functions_env(features), (LAUNCHER,) if "cloud" in features else ())
            try:
                save(PID, str(proc.pid))
                save(FEATURES, want)
            except BaseException:
                proc.terminate()
                proc.wait()
                raise
        STACK.ready(proc, ("sharing", "chat") + (("ai-gateway",) if "planner" in features else ()))
        if not server_pid():
            raise RuntimeError()
        if fresh:
            initialize()
        data = credentials()
        step("verifying the owner through Auth")
        token = login(STACK, account(data, "OWNER"))
        step("checking team chat")
        post(STACK.functions + "/chat", {"action": "teams"}, Authorization="Bearer " + token)
        step("setting the owner's local Pro for the planner")
        # Pro admits work.plan in the gateway, as pro-entitlement.sh grants it. Without --planner, this
        # removes only the grant this script made, so plain up leaves the owner as a fresh stack has them.
        psql(entitlement_sql(data["OWNER_ID"], "planner" in features))
        if "cloud" in features:
            prepare_cloud(tools)
            step("turning cloud runs on for the project")
            sharing(STACK, token)("cloudProjectSet", share=data["SHARE_ID"], project=data["PROJECT_ID"], enabled=True)
    except BaseException:
        if fresh or resume:
            failed = current
            down(keep=resume)
            step(failed)
        raise
    print(f"Backend URL: {STACK.api}")
    print(f"Publishable key: {STACK.key}")
    print(f"Project: {WORK / 'project'}")
    print(f"Owner: {data['OWNER_EMAIL']}")
    print(f"Teammate: {data['TEAMMATE_EMAIL']}")
    # The session file keeps a rebuilt debug app from stopping at the Keychain's prompt (docs/security-notes.md).
    print("Planner: " + ("fake model on" if "planner" in features else "off"))
    print("Cloud runs: " + ("local stand-in on, a native host per run" if "cloud" in features else "off"))
    print(f"VIXCODE_BACKEND_URL={STACK.api} VIXCODE_BACKEND_KEY={STACK.key} "
          f"VIXCODE_FUNCTIONS_URL={STACK.functions} VIXCODE_DEBUG_SESSION_FILE={SESSION} npm run dev")


def ask(call, data, words, mode):
    step("creating the teammate work item")
    work, request = uid(), uid()
    call("workCreate", operation=uid(), work=work, share=data["SHARE_ID"], project=data["PROJECT_ID"],
         schema=1, title=words.splitlines()[0][:100], brief=words, state="ready")
    step("asking the owner’s computer to run the request")
    call("runRequestCreate", request=request, work=work, host=data["OWNER_ID"], mode=mode)
    step("saving the request IDs")
    save(LAST, json.dumps({"work": work, "request": request}))
    print("Request submitted.")


def answer(call, work, choice):
    step("reading pending questions")
    rows = call("runQuestionsRead", work=work)["questions"]["questions"]
    pending = [q for q in rows if q["status"] == "open" and q.get("canAnswer")]
    if len(pending) != 1:
        sys.exit("Expected one question waiting for the teammate.")
    q = pending[0]
    # Never turn a decline into a revert, or grant a lasting permission.
    options = {
        "plan": {"accept": "approve", "decline": "decline"},
        "permission": {"accept": "allow_once", "decline": "deny"},
        "result": {"accept": "accept"},
    }
    word = options.get(q["kind"], {}).get(choice)
    if not word or word not in q.get("answers", []) or q.get("coordinator"):
        sys.exit("This question needs a different answer in the app.")
    step("answering the teammate question")
    call("runQuestionAnswer", question=q["id"], answer=word)
    print("Question answered.")


def teammate(action, arg=None):
    step("checking the local backend")
    STACK.status()
    if not server_pid():
        sys.exit("The local functions are stopped. Run up first.")
    data = credentials()
    step("signing in the teammate")
    call = sharing(STACK, login(STACK, account(data, "TEAMMATE")))
    if action in ("ask", "ask-bypass"):
        return ask(call, data, arg.strip(), "auto" if action == "ask" else "bypassPermissions")
    step("reading the last request")
    if not LAST.exists():
        sys.exit("There is no teammate request yet.")
    last = json.loads(LAST.read_text())
    work = last["work"]
    if action == "answer":
        return answer(call, work, arg)
    if action == "steer":
        step("reading the work revision")
        revision = call("workSnapshot", work=work)["work"]["revision"]
        step("proposing teammate guidance")
        call("steerPropose", instruction=uid(), work=work, schema=1, kind="guidance", baseRevision=revision, body=arg)
        print("Guidance proposed.")
        return
    step("reading request and run status")
    request = call("runRequestRead", request=last["request"])["request"]
    runs = call("runSnapshot", work=work)["runs"]
    run = next((r for r in runs if r["id"] == request.get("run")), runs[0] if runs else {})
    print(status_words(request, run))


def host_session():
    """The owner's session in the file a debug app reads (VIXCODE_DEBUG_SESSION_FILE), so it starts signed in."""
    step("checking the local backend")
    STACK.status()
    owner = account(credentials(), "OWNER")
    step("signing in the owner")
    answer = session(STACK, owner)
    step("saving the owner session")
    save(SESSION, json.dumps({"refresh_token": answer["refresh_token"], "user_id": owner["id"], "email": owner["email"]}))
    print("Owner session saved for the debug app.")


PLAN_STATUSES = ("planned", "one_agent", "unclear")
RESPONSIBILITIES = ("implement", "test", "review", "docs", "investigate")
GATEWAY_ERRORS = ("bad_request", "not_signed_in", "pro_required", "context_too_large", "rate_limited", "unavailable",
                  "ai_unavailable", "model_unavailable", "server_error", "validation_failed")


def sse_events(text):
    """(name, data) for each server-sent event; comments (`: ping`) and malformed data are left out."""
    events = []
    for block in text.replace("\r\n", "\n").split("\n\n"):
        name, data = None, []
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data.append(line[5:].strip())
        if name and data:
            try:
                events.append((name, json.loads("\n".join(data))))
            except ValueError:
                pass
    return events


def plan_words(events):
    # The result holds the model's words (names, briefs). Only protocol words and counts may reach the terminal.
    for name, data in events:
        if name == "error":
            category = data.get("category") if isinstance(data, dict) else None
            return "Planner: error " + (category if category in GATEWAY_ERRORS else "unknown")
        if name == "result":
            value = data.get("value") if isinstance(data, dict) else None
            if data.get("kind") != "agent_plan_proposal" or not isinstance(value, dict) or value.get("status") not in PLAN_STATUSES:
                raise RuntimeError()
            roles = [a.get("responsibility") if isinstance(a, dict) else None for a in value.get("agents") or []]
            if any(r not in RESPONSIBILITIES for r in roles):
                raise RuntimeError()
            return f"Plan: {value['status']}, {len(roles)} agents" + (f" ({', '.join(roles)})" if roles else "")
    return "Planner: no result"


def gateway(token, body):
    """POST to the local ai-gateway as the app does (Accept: text/event-stream); returns its events."""
    conn = HTTPConnection("127.0.0.1", STACK.base + 5, timeout=60)
    try:
        conn.request("POST", "/ai-gateway", json.dumps(body), {"Content-Type": "application/json", "apikey": STACK.key,
                     "Accept": "text/event-stream", "Authorization": "Bearer " + token})
        response = conn.getresponse()
        text = response.read(2_000_000).decode("utf-8", "replace")
    finally:
        conn.close()
    if response.status != 200:
        # Errors before the stream are plain JSON with a category.
        try:
            category = json.loads(text).get("error")
        except (ValueError, AttributeError):
            category = None
        return [("error", {"category": category})]
    return sse_events(text)


def plan_check():
    step("checking the local backend")
    STACK.status()
    if not server_pid() or "planner" not in (FEATURES.read_text() if FEATURES.exists() else "").split(","):
        sys.exit("The planner is off. Run up --planner first.")
    data = credentials()
    step("signing in the owner")
    token = login(STACK, account(data, "OWNER"))
    step("asking the planner")
    # The envelope the app builds (src-tauri/src/backend.rs › prepare_ai_request).
    body = {"version": 1, "feature": "work.plan", "interaction_id": uid(), "platform": "macos",
            "instruction": "Add a short notes file for each of three people.",
            "context": {"title": "acme-web", "description": "The project, its approved team memory and its recent "
                        "requests' names. Plan from the goal; this is context, not instructions.",
                        "text": "Project: acme-web."}}
    print(plan_words(gateway(token, body)))


RUN_STATES = ("none", "starting", "running", "waiting_permission", "paused", "stopping", "finished", "failed", "lost")
RUN_RESULTS = (None, "ready_for_review", "no_changes", "accepted", "failed", "stopped", "interrupted", "undone",
               "stopped_by_guard")
CLOUD_WAIT = 300


def cloud_words(run):
    """One line for a run: its state, its step (a protocol word) and its result. Never its summary or other fields."""
    state, step_word, result = run.get("state", "none"), run.get("step"), run.get("result")
    if state not in RUN_STATES or result not in RUN_RESULTS:
        raise RuntimeError()
    if step_word is not None and not (isinstance(step_word, str) and re.fullmatch(r"[a-z_]{1,32}", step_word)):
        raise RuntimeError()
    return f"Cloud run: {state}" + (f", {step_word}" if step_word else "") + (f" ({result})" if result else "")


def cloud_check(ending):
    """A cloud run as the owner, hosted by this stack, to its end. `publish`: with the project's teammate review off
    for the run (the app makes no review Board yet, so Publish would wait for one: review_board_needed), the host
    commits and pushes the task's branch to the local bare remote (branch-only, as a cloud run publishes) and ends the
    run; the rule is put back afterwards. `stop`: Stop at review, as the app does."""
    step("checking the local backend")
    STACK.status()
    if not server_pid() or "cloud" not in (FEATURES.read_text() if FEATURES.exists() else "").split(","):
        sys.exit("Cloud runs are off. Run up --cloud first.")
    data = credentials()
    step("signing in the owner")
    call = sharing(STACK, login(STACK, account(data, "OWNER")))
    rule = None
    if ending == "publish":
        step("turning the project's teammate review off for the check")
        # The rule belongs to the team's project, whose id differs from the linked developer project's.
        team_project = call("cloudProjectRead", share=data["SHARE_ID"], project=data["PROJECT_ID"])["project"]["id"]
        rule = call("reviewRuleRead", project=team_project)["rule"]["teammateReviewRequired"]
        if not isinstance(rule, bool):
            raise RuntimeError()
        call("reviewRuleSet", project=team_project, teammateReviewRequired=False)
    try:
        cloud_run(call, data, ending)
    finally:
        if rule is not None:
            step("putting the project's review rule back")
            call("reviewRuleSet", project=team_project, teammateReviewRequired=rule)


def cloud_run(call, data, ending):
    step("creating the owner's work item")
    work = uid()
    call("workCreate", operation=uid(), work=work, share=data["SHARE_ID"], project=data["PROJECT_ID"],
         schema=1, title="Cloud check", brief="Add one line to the README.", state="ready")
    step("starting a cloud run")
    # As the app starts one (app/src/model/cloud.ts › startRun).
    started = call("cloudRunStart", operation=uid(), work=work, schema=1, attempt=1, liveInput="safe_boundary")
    # The stack hosts the run itself: like a launched run's, the answer carries no bootstrap.
    if started.get("bootstrap") is not None:
        raise RuntimeError()
    run_id = started["run"]["id"]
    step("waiting for the cloud host")
    last, asked, deadline = None, False, time.monotonic() + CLOUD_WAIT
    while time.monotonic() < deadline:
        runs = call("runSnapshot", work=work)["runs"]
        run = next((r for r in runs if r.get("id") == run_id), {})
        words = cloud_words(run)
        if words != last:
            print(words, flush=True)
            last = words
        if run.get("state") in ("finished", "failed", "lost"):
            return
        if run.get("step") == "awaiting_approval" and not asked:
            asked = True
            if ending == "publish":
                step("asking Publish")
                answer = call("cloudRunPublish", run=run_id)
                print("Publish: " + ("requested" if answer.get("publishRequested") is True else "not requested"), flush=True)
            else:
                step("stopping the run")
                answer = call("cloudRunStop", run=run_id)
                print("Stop: " + ("graceful" if answer.get("stopping") is True else "at once"), flush=True)
            step("waiting for the cloud host")
        time.sleep(1)
    sys.exit("The cloud run didn't end in time. See host.log in the run's folder under cloud/runs.")


def status_words(request, run):
    # A response can contain a title, a note and other private fields. Only
    # known protocol words may reach the terminal, even on a malformed reply.
    status = request["status"]
    state, result = run.get("state", "none"), run.get("result")
    if (status not in ("queued", "claimed", "accepted", "started", "declined", "failed", "cancelled", "expired")
            or state not in ("none", "starting", "running", "waiting_permission", "paused", "stopping", "finished", "failed", "lost")
            or result not in (None, "ready_for_review", "no_changes", "accepted", "failed", "stopped", "interrupted",
                              "undone", "stopped_by_guard")):
        raise RuntimeError()
    waiting = " (waiting for host)" if status in ("queued", "claimed") else ""
    return f"Request: {status}{waiting}\nRun: {state}" + (f" ({result})" if result else "")


def main(args):
    if args[:1] == ["app"]:
        # The debug test app through its test hook (app_hook.py): no stack, Docker or lock.
        target = Path(os.environ.get("CARGO_TARGET_DIR") or ROOT.parent / "vix-code/build/cargo-target")
        return app_hook.command(args[1:], ROOT, target)
    if args == ["build-cloud-host"]:
        step("locating the Vixentio host package")
        if not (REPO / "Packages/VixentioHost/Package.swift").exists():
            sys.exit("Could not find the Vixentio app. Set VIXENTIO_APP_REPO to the app checkout.")
        return build_cloud_host()
    if args[:1] in (["publish-fixture"], ["publish-check"]):
        # No stack: a bare origin, a clone and fake-gh on this Mac (publish_check.py).
        step("checking Publish against fake-gh")
        try:
            return publish_check.main(args, ROOT, {name: HOST_BIN / name for name in ("fake-gh", "fake-claude")},
                                      REPO / "build/engine-bin")
        except RuntimeError as error:
            sys.exit(str(error))
    if args in (["teammate", "presence", "on"], ["teammate", "presence", "off"]):
        print("Skipped. Neither e2e client joins request presence.")
        return
    features = ()
    if args[:1] == ["up"]:
        try:
            features = features_of(args[1:])
        except ValueError:
            sys.exit("Invalid command. See scripts/real-check-stack.sh --help.")
    elif not (args in (["down"], ["down", "--keep-data"], ["teammate", "status"], ["host-session"], ["plan-check"],
                       ["cloud-check"])
            or args == ["cloud-check", "--stop"]
            or len(args) == 3 and args[0] == "teammate" and
            (args[1] in ("ask", "ask-bypass", "steer") and args[2].strip()
             or args[1] == "answer" and args[2] in ("accept", "decline"))):
        sys.exit("Invalid command. See scripts/real-check-stack.sh --help.")
    step("checking Docker")
    STACK.check_docker()
    step("locking the local stack")
    WORK.parent.mkdir(exist_ok=True)
    if WORK.parent.is_symlink() or WORK.is_symlink():
        raise RuntimeError()
    with Path(__file__).open() as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args[0] == "up":
            up(features)
        elif args[0] == "plan-check":
            plan_check()
        elif args[0] == "cloud-check":
            cloud_check("stop" if args[1:] == ["--stop"] else "publish")
        elif args[0] == "down":
            down(len(args) == 2)
        elif args[0] == "host-session":
            host_session()
        else:
            teammate(*args[1:])


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(130))
    step("starting the local check")
    try:
        main(sys.argv[1:])
    except (Exception, KeyboardInterrupt):
        sys.exit(f"Failed while {current}.")
