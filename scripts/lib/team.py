"""Seed a local team through Auth, REST and sharing, just like the two clients."""
import hashlib
from http.client import HTTPConnection
import json
import secrets
import uuid

from local_stack import output

REMOTE = "example.test/acme/web"


def uid():
    return str(uuid.uuid4())


def post(url, body, **headers):
    # Plain HTTP on explicit loopback ports, with no proxies or redirects.
    origin, path = url.removeprefix("http://127.0.0.1:").split("/", 1)
    conn = HTTPConnection("127.0.0.1", int(origin), timeout=20)
    try:
        conn.request("POST", "/" + path, json.dumps(body), {"Content-Type": "application/json", **headers})
        response = conn.getresponse()
        data = response.read()
        if not 200 <= response.status < 300:
            raise RuntimeError("Local request failed")
        return json.loads(data) if data else None
    finally:
        conn.close()


def session(stack, account):
    answer = post(stack.api + "/auth/v1/token?grant_type=password",
                  {"email": account["email"], "password": account["password"]}, apikey=stack.key)
    if answer["user"]["id"] != account["id"]:
        raise RuntimeError("Wrong local account")
    return answer


def login(stack, account):
    return session(stack, account)["access_token"]


def sharing(stack, token):
    def call(action, **params):
        return post(stack.functions + "/sharing", {"protocol": 1, "action": action, **params},
                    Authorization="Bearer " + token)
    return call


def create_user(stack, role):
    account = {"email": f"{role}-{uuid.uuid4().hex[:12]}@example.test", "password": secrets.token_urlsafe(24)}
    account["id"] = post(stack.api + "/auth/v1/admin/users", dict(account, email_confirm=True),
                         apikey=stack.secret, Authorization="Bearer " + stack.secret)["id"]
    return account


def project(folder, filename, contents):
    folder.mkdir()
    def git(*args):
        output("git", *args, cwd=folder, env={"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"})

    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", f"https://{REMOTE}.git")
    (folder / filename).write_text(contents)
    git("add", filename)
    git("-c", "user.name=Owner", "-c", "user.email=owner@example.test", "commit", "-qm", "Initial commit")


def seed(stack, step):
    step("creating the owner and teammate")
    owner = create_user(stack, "host")
    editor = create_user(stack, "teammate")
    token = login(stack, owner)
    host = sharing(stack, token)
    teammate = sharing(stack, login(stack, editor))

    step("creating the team and project")
    space, project_id = uid(), uid()
    records = []
    for kind, key, fields in [("space", space, {"title": "Acme"}),
                              ("developer_project", project_id, {"name": "acme-web"})]:
        records.append({
            "id": key, "user_id": owner["id"], "record_type": kind, "schema_version": 1,
            "content_hash": "1" * 64,
            "payload": {"type": kind, "id": key.upper(), kind: {"id": key.upper(), **fields}},
        })
    post(stack.api + "/rest/v1/workspace_records", records, apikey=stack.key,
         Authorization="Bearer " + token, Prefer="return=minimal")
    share = str(uuid.UUID(host("create", title="Acme", target={"kind": "space", "space": space})["share"]))
    step("granting local seats")
    output("docker", "exec", stack.container("db"), "psql", "-U", "postgres", "-q", "-c",
           f"insert into private.team_seat_overrides (share_id, seats, note) values ('{share}', 5, 'Vix Code local test')")
    step("adding the teammate")
    invite = host("invite", share=share, email=editor["email"], role="editor")
    teammate("accept", token=(invite.get("inviteURL") or invite["url"]).rstrip("/").split("/")[-1])
    step("linking the repository")
    host("teamLinkProject", share=share, project=project_id, name="acme-web",
         repository=hashlib.sha256(REMOTE.encode()).hexdigest())
    return {"owner": owner, "teammate": editor, "share": share, "project": project_id}
