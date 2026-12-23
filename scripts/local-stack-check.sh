#!/bin/bash
# The core against a real, throwaway Supabase stack: its own project id and ports (5864x), the app repository's
# migrations, the `sharing` function run with Deno, two @example.test accounts with generated passwords (never
# printed), a team and two requests. The team's goals are checked too when that checkout has them. Runs
# src-tauri/tests/local_stack.rs, then stops the stack and deletes its data.
# Never touches another stack or production.
# Usage: scripts/local-stack-check.sh <Vixentio app repository checkout>
set -euo pipefail
repo="$(cd "${1:?usage: scripts/local-stack-check.sh <app repository checkout>}" && pwd)"
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
stack="$work/stack"
server=""
cleanup() {
  [[ -n "$server" ]] && kill "$server" 2>/dev/null || true
  [[ -d "$stack/supabase" ]] && (cd "$stack" && supabase stop --no-backup >/dev/null 2>&1 || true)
  rm -rf "$work"
}
trap cleanup EXIT

for port in 58640 58641 58642 58643 58644 58645 58646 58647 58648 58649; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null 2>&1; then echo "port $port is busy: refusing" >&2; exit 1; fi
done

mkdir -p "$stack"
cp -R "$repo/supabase" "$stack/supabase"
rm -rf "$stack/supabase/functions" "$stack/supabase/.temp" "$stack/supabase/.branches"
python3 - "$stack/supabase/config.toml" <<'PY'
import re, sys
p = sys.argv[1]; s = open(p).read()
s = s[:s.index("[remotes.production]")] if "[remotes.production]" in s else s
s = re.sub(r'^project_id = ".*"$', 'project_id = "vixcode"', s, count=1, flags=re.M)
s = re.sub(r'\b5452(\d)\b', r'5864\1', s)
s = s.replace("inspector_port = 8083", "inspector_port = 58649")
if re.search(r"\b5452\d\b", s):
    sys.exit("refusing: a shared-stack port is left in the throwaway config")
open(p, "w").write(s)
PY
echo "Starting a throwaway stack (vixcode, 5864x)…"
(cd "$stack" && supabase start -x studio,imgproxy,logflare,vector,supavisor,postgres-meta,mailpit,edge-runtime >/dev/null)
status="$(cd "$stack" && supabase status -o json 2>/dev/null)"
value() { python3 -c "import json,sys; r=sys.stdin.read(); print(json.loads(r[r.index('{'):r.rindex('}')+1])['$1'])" <<<"$status"; }
api="$(value API_URL)"; publishable="$(value PUBLISHABLE_KEY)"; secret="$(value SECRET_KEY)"; db="$(value DB_URL)"
[[ "$api" =~ ^http://127\.0\.0\.1:5864[0-9]$ ]] || { echo "refusing: not the throwaway stack ($api)" >&2; exit 1; }

port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
DENO_SERVE_ADDRESS="tcp:127.0.0.1:$port" SUPABASE_URL="$api" SUPABASE_ANON_KEY="$publishable" \
  SUPABASE_SERVICE_ROLE_KEY="$secret" SUPABASE_DB_URL="$db" \
  deno run --config "$repo/supabase/functions/deno.json" --allow-net --allow-env --allow-read "$repo/supabase/functions/sharing/index.ts" >"$work/sharing.log" 2>&1 &
server=$!
for _ in $(seq 1 300); do curl -s -o /dev/null "http://127.0.0.1:$port/" && break; sleep 0.1; done

echo "Making two test accounts, a team and two requests…"
export VIXCODE_STACK_URL="$api" VIXCODE_STACK_KEY="$publishable" VIXCODE_STACK_FUNCTIONS="http://127.0.0.1:$port"
setup="$(STACK_SECRET="$secret" STACK_DB_CONTAINER="supabase_db_vixcode" python3 - <<'PY'
import json, os, secrets, subprocess, urllib.request, uuid
api, key, functions, secret = os.environ["VIXCODE_STACK_URL"], os.environ["VIXCODE_STACK_KEY"], os.environ["VIXCODE_STACK_FUNCTIONS"], os.environ["STACK_SECRET"]
def post(url, body, headers):
    request = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"content-type": "application/json", **headers}, method="POST")
    with urllib.request.urlopen(request) as response:
        text = response.read().decode()
        return json.loads(text) if text else None
def sql(text):
    done = subprocess.run(["docker", "exec", os.environ["STACK_DB_CONTAINER"], "psql", "-U", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1", "-c", text],
                          check=True, capture_output=True, text=True)
    return done.stdout.strip()
admin = {"apikey": secret, "Authorization": f"Bearer {secret}"}
def person(name):
    email, password = f"vixcode-{uuid.uuid4().hex[:10]}@example.test", secrets.token_urlsafe(24)
    user = post(f"{api}/auth/v1/admin/users", {"email": email, "password": password, "email_confirm": True}, admin)["id"]
    sql(f"update public.profiles set display_name = '{name}' where id = '{user}'::uuid")
    return email, password, user
email, password, user = person("Ada")
mate_email, mate_password, mate = person("Bea")
token = post(f"{api}/auth/v1/token?grant_type=password", {"email": email, "password": password}, {"apikey": key})["access_token"]
me = {"apikey": key, "Authorization": f"Bearer {token}"}
space, project = str(uuid.uuid4()), str(uuid.uuid4())
post(f"{api}/rest/v1/workspace_records", [
    {"id": space, "user_id": user, "record_type": "space", "schema_version": 1, "content_hash": "1" * 64, "payload": {"type": "space", "id": space.upper(), "space": {"id": space.upper(), "title": "Acme"}}},
    {"id": project, "user_id": user, "record_type": "developer_project", "schema_version": 1, "content_hash": "2" * 64,
     "payload": {"type": "developer_project", "id": project.upper(), "developer_project": {"id": project.upper(), "name": "acme-web"}}},
], {**me, "Prefer": "return=minimal"})
call = lambda body: post(functions, {"protocol": 1, **body}, {"Authorization": f"Bearer {token}"})
share = call({"action": "create", "title": "Acme", "target": {"kind": "space", "space": space}})["share"]
sql(f"insert into private.team_seat_overrides (share_id, seats, note) values ('{share}'::uuid, 5, 'vix-code check') on conflict do nothing")
sql(f"insert into private.share_members (share_id, user_id, role) values ('{share}'::uuid, '{mate}'::uuid, 'editor')")
call({"action": "teamLinkProject", "share": share, "project": project, "name": "acme-web", "repository": "a" * 64})
titles = ["Revenue chart polish", "Filter tests"]
works = [str(uuid.uuid4()) for _ in titles]
for work, title in zip(works, titles):
    call({"action": "workCreate", "operation": str(uuid.uuid4()), "work": work, "share": share, "project": project, "schema": 1, "title": title, "state": "ready"})
goals = ""
if sql("select count(*) from public.feature_rollouts where feature = 'team_goals'") == "1":
    # On for this team alone, as a first release would be.
    sql(f"insert into public.feature_cohort (feature, user_id) values ('team_goals', '{user}'::uuid); update public.feature_rollouts set stage = 'cohort' where feature = 'team_goals'")
    goals = json.dumps({"share": share, "project": project, "work": works[0], "mate": mate, "mateEmail": mate_email, "matePassword": mate_password,
                        "ownerName": "Ada", "mateName": "Bea", "database": os.environ["STACK_DB_CONTAINER"]})
print(json.dumps({"email": email, "password": password, "users": f"{user} {mate}", "work": "|".join(titles), "goals": goals}))
PY
)"
field() { python3 -c "import json,sys; print(json.load(sys.stdin)['$1'])" <<<"$setup"; }
export VIXCODE_STACK_EMAIL="$(field email)" VIXCODE_STACK_PASSWORD="$(field password)" VIXCODE_STACK_WORK="$(field work)"
users="$(field users)"
goals="$(field goals)"
if [[ -n "$goals" ]]; then export VIXCODE_STACK_GOALS="$goals"; else echo "This checkout has no team goals: that part is skipped."; fi

echo "Running the core's local-stack test…"
code=0
(cd "$here/src-tauri" && cargo test --test local_stack -- --nocapture) || code=$?
for user in $users; do
  curl -s -o /dev/null -X DELETE "$api/auth/v1/admin/users/$user" -H "apikey: $secret" -H "Authorization: Bearer $secret" || true
done
if [[ $code -ne 0 ]]; then echo "--- sharing function log (last 30 lines) ---"; tail -30 "$work/sharing.log"; fi
exit $code
