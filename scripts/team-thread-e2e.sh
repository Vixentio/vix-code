#!/bin/bash
# Usage: scripts/team-thread-e2e.sh <Vixentio checkout> [Swift binaries directory with vixentio-sidecar, fake-claude, guard]
# A throwaway stack `vixteam` on ports 58706-58708, stopped and removed on exit; never another stack.
# Exercise the real sidecar, sharing handlers and SQL on an isolated Supabase database. Seed
# identities like team_memory.test.sql and supply them at the handlers' authenticated boundary.
# No login, access tokens, HTTP server, host lease or connection to an existing stack.
source "$(dirname "$0")/lib/e2e.sh"
cat > test.js <<'JS'
import postgres from "postgres";
import { postgresStore } from "sharing/store.ts";
import { manageTeam } from "sharing/team.ts";
import { isWorkAction, manageWork } from "sharing/work.ts";
import { isRunAction, manageRun } from "sharing/run.ts";
import { isSteerAction, manageSteering } from "sharing/steer.ts";
import { isAgentChangeAction, manageAgentChanges } from "sharing/agentChanges.ts";
import { isReviewAction, manageReview } from "sharing/review.ts";
import { isAgentMessageAction, manageAgentMessages } from "sharing/agentMessages.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL"), { max: 1, prepare: false });
const store = postgresStore(sql);
const owner = crypto.randomUUID(), editor = crypto.randomUUID(), space = crypto.randomUUID();
const project = crypto.randomUUID(), work = crypto.randomUUID(), thread = crypto.randomUUID();
const title = "Change the greeting in hello.txt";
const repositoryHash = new Uint8Array(await crypto.subtle.digest("SHA-256",
  new TextEncoder().encode("example.test/acme/web"))).toHex();

async function seed() {
  await sql`insert into auth.users (id, email, email_confirmed_at) values
    (${owner}, 'owner@example.test', now()), (${editor}, 'editor@example.test', now())`;
  for (const [id, type, fields] of [[space, "space", { title: "Acme" }], [project, "developer_project", { name: "acme-web" }]]) {
    const payload = { type, id: id.toUpperCase(), [type]: { id: id.toUpperCase(), ...fields } };
    await sql`insert into public.workspace_records (id, user_id, record_type, schema_version, content_hash, payload)
      values (${id}, ${owner}, ${type}, 1, repeat('1', 64), ${sql.json(payload)})`;
  }
  const [{ share }] = await sql`select private.create_share(${owner}, 'space', null, null, ${space}, null, null, 'Acme', false, false) as share`;
  await sql`insert into private.team_seat_overrides (share_id, seats, note) values (${share}, 5, 'Vix Code local test')`;
  await sql`insert into private.share_members (share_id, user_id, role) values (${share}, ${editor}, 'editor')`;
  await manageTeam({ protocol: 1, action: "teamLinkProject", share, project, name: "acme-web", repository: repositoryHash }, owner, store);
  return share;
}

async function hostCall(body) {
  if (isWorkAction(body)) return await manageWork(body, owner, store);
  if (isRunAction(body)) return await manageRun(body, owner, store);
  if (isSteerAction(body)) return await manageSteering(body, owner, store);
  if (isReviewAction(body)) return await manageReview(body, owner, store);
  if (isAgentMessageAction(body)) return await manageAgentMessages(body, owner, store);
  // Without a configured cipher the offer is declined. No change may leave the copy.
  if (isAgentChangeAction(body)) return await manageAgentChanges(body, owner, store, null);
  throw new Error("Unexpected reverse call");
}

async function run(share) {
  const dir = Deno.cwd();
  await Deno.writeTextFile("script.json", JSON.stringify({ runs: [{
    steps: [{ tool: "Edit", input: { file_path: "hello.txt" }, effect: { write: { "hello.txt": "Private edit\n" } } }],
    resultText: "Private agent output",
  }] }));
  const proc = new Deno.Command(dir + "/bin/vixentio-sidecar", {
    args: ["--data", dir + "/data", "--guard", dir + "/bin/vixentio-agent-guard",
      "--claude", dir + "/bin/fake-claude", "--agent-env", "FAKE_CLAUDE_SCRIPT=" + dir + "/script.json"],
    clearEnv: true, env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: dir, TMPDIR: dir },
    stdin: "piped", stdout: "piped", stderr: "null",
  }).spawn();
  const writer = proc.stdin.getWriter();
  const send = body => writer.write(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n"));
  let ready = false, shared = false, stopping = false;
  const actions = new Set();
  const timer = setTimeout(() => proc.kill("SIGKILL"), 60000);
  try {
    await send({ id: 1, method: "hello", params: { protocol: 1, client: "vix-code/test" } });
    let buffer = "";
    for await (const chunk of proc.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const { id, method, params, result, error } = JSON.parse(line);
        if (error) throw new Error("Sidecar request failed: " + id);
        if (method === "host.backendCall") {
          if (params.function !== "sharing" || params.userId?.toLowerCase() !== owner) throw new Error("Wrong authority");
          if (/Private edit|Private agent output|github\.com|Local detail/.test(line)) throw new Error("Private content escaped");
          const body = await hostCall(params.body);
          actions.add(params.body.action);
          await send({ id, result: { status: 200, body } });
        } else if (id === 1) {
          if (!result.capabilities.includes("teamThreadsV1")) throw new Error("Engine is missing teamThreadsV1");
          await send({ id: 2, method: "thread.start", params: {
            thread, project: { id: crypto.randomUUID(), name: "acme-web", root: dir + "/acme-web" },
            instruction: title + "\nLocal detail", mode: "auto",
            team: { share, project, work, title, lanes: 1, userId: owner, device: crypto.randomUUID() },
          } });
        } else if (method === "thread.team") {
          if (params.kind === "refused") throw new Error("Team request refused");
          shared ||= params.kind === "shared";
        } else if (method === "thread.task") {
          ready ||= params.state === "readyForReview" && params.files === 1;
        }
        if (shared && ready && actions.has("runEnd") && !stopping) {
          stopping = true;
          await send({ id: 3, method: "shutdown" });
        }
      }
    }
    if (!stopping || !(await proc.status).success) throw new Error("Sidecar failed or timed out");
    if (await Deno.readTextFile("acme-web/hello.txt") !== "Original\n") throw new Error("Original folder changed");
    for (const action of ["workCreate", "workLinkTask", "runStart", "runEvent", "runEnd"]) {
      if (!actions.has(action)) throw new Error("Missing " + action);
    }
  } finally {
    clearTimeout(timer);
    try { proc.kill("SIGKILL"); } catch { /* already exited */ }
    await proc.status;
  }
}

try {
  const share = await seed();
  console.log("Starting the owner's local thread");
  await run(share);
  const list = await manageWork({ protocol: 1, action: "workList", archived: false, limit: 50 }, editor, store);
  const item = list.work.find(row => row.id === work);
  if (item?.share !== share || item.project !== project || item.title !== title) throw new Error("Editor cannot see the request");
  const { runs } = await manageRun({ protocol: 1, action: "runSnapshot", work }, editor, store);
  if (runs.length !== 1 || runs[0].isHost !== false || runs[0].leaseToken != null ||
      runs[0].state !== "finished" || runs[0].result !== "ready_for_review") throw new Error("Unexpected editor snapshot");
  console.log("Passed. The editor sees the owner's request in workList and its completed run in runSnapshot.");
} finally {
  await sql.end();
}
JS
python3 -B "$lib/e2e.py" vixteam "$repo"
