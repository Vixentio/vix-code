import assert from "node:assert/strict";
import { test } from "node:test";

import { laneStateWord, summariseRequest, approvePlan, newRequest, startLane, updateLaneThread, withPlanProposal, type Request } from "../src/model/request.ts";
import { apply, newThread, taskInfo, type Thread } from "../src/model/thread.ts";
import { activeAgents, clockTime, toolDuration, elapsed, eventRows, laneClock, laneFacts, laneHost, laneBranch, laneRow, laneSpend, planColumns, requestRowFacts, requestSpend, requestTitle, requestTree, selfFaceName, toolOutcome, treeBranch, type Tool } from "../src/ui/selectors.ts";

const a = newThread("a", "web", "site", "Fix the header", 1000);
const b = newThread("b", "docs", "site", "Update help", 2000);
const c = newThread("c", "web", "site", "Check styles", 3000);

function single(thread: Thread) {
  const request = newRequest(thread.id, thread.projectId, thread.projectName, thread.instruction, 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [thread.id], 2), thread);
}

test("tree keeps folder identity and empty projects, skips missing threads and follows visual order", () => {
  const projects = [{ id: "empty", name: "empty", root: "/empty" }, { id: "web", name: "site", root: "/web" }];
  const tree = requestTree({ projects, order: ["c", "b", "missing", "a"], requests: { a: single(a), b: single(b), c: single(c) } });
  assert.deepEqual(tree.folders.map((group) => group.id), ["empty", "web", "docs"]);
  assert.deepEqual(tree.rows.map((row) => row.thread), ["c", "a", "b"]);
  assert.equal(tree.needsYou.length, 0);
  assert.deepEqual(requestTree({ projects: [], order: [], requests: {} }).folders, []);
});

test("grouped projects follow their group in the tree, the keys' order and the sections, and team projects stay apart", () => {
  const d = newThread("d", "api", "api", "Add rate limits", 4000);
  const projects = [{ id: "web", name: "site", root: "/web" }, { id: "docs", name: "docs", root: "/docs" }, { id: "api", name: "api", root: "/api" }];
  const requests = { a: single(a), b: single(b), c: single(c), d: single(d) };
  const projectGroups = [{ id: "g", name: "Acme", projects: ["api", "web"] }];
  const tree = requestTree({ projects, projectGroups, order: ["d", "c", "b", "a"], requests });
  // The group stands where web stood (first), with its own order: api, then web; docs after it.
  assert.deepEqual(tree.folders.map((folder) => folder.id), ["api", "web", "docs"]);
  assert.deepEqual(tree.rows.map((row) => row.thread), ["d", "c", "a", "b"], "J and K walk the rows as the tree shows them");
  assert.deepEqual(tree.sections.map((section) => section.group?.name ?? null), ["Acme", null]);
  assert.deepEqual(tree.sections[0]!.folders.map((folder) => folder.id), ["api", "web"]);
  assert.equal(tree.sections[0]!.count, 3, "a group counts its projects' requests together");
  assert.equal(tree.sections[1]!.count, 1);
  // Without groups the tree is as it was.
  const plain = requestTree({ projects, order: ["d", "c", "b", "a"], requests });
  assert.deepEqual(plain.folders.map((folder) => folder.id), ["web", "docs", "api"]);
  assert.ok(plain.sections.every((section) => section.group === null && section.folders.length === 1));
  // A request whose project was removed keeps its own heading at the end, in no group.
  const orphan = requestTree({ projects: projects.slice(0, 1), projectGroups: [{ id: "g", name: "Acme", projects: ["web"] }], order: ["d", "a"], requests });
  assert.deepEqual(orphan.sections.map((section) => [section.group?.name ?? null, section.folders.map((folder) => folder.id)]), [["Acme", ["web"]], [null, ["api"]]]);
});

test("a final empty diff wins over earlier writes and needs no review", () => {
  const thread = apply({ ...a, written: ["header.ts"] }, "thread.task", { status: "needsReview", files: 0 }, 4000);
  const request = single(thread);
  const summary = summariseRequest(request);
  assert.deepEqual(summary.state, { word: "Finished", tone: "done" });
  assert.equal(summary.counts.done, 1);
  assert.equal(summary.counts.review, 0);
  assert.deepEqual(laneStateWord(request.lanes[0]!, request.lanes), summary.state);
  assert.deepEqual(laneFacts(thread).status, summary.state);
  assert.equal(laneFacts(thread).hasDiff, false);
  assert.deepEqual(requestTree({ projects: [], order: ["a"], requests: { a: request } }).needsYou, []);
});

test("Needs you counts threads once, including early questions, plans, review and failures", () => {
  const one = apply(a, "thread.question", { question: "q" }, 4000);
  const two = apply(one, "thread.question", { question: "r" }, 5000);
  const plan = { ...b, task: taskInfo({ attention: "planApproval" }) };
  const review = { ...c, task: taskInfo({ status: "needsReview", files: 1 }) };
  const tree = requestTree({ projects: [], order: ["a", "b", "c"], requests: { a: single(two), b: single(plan), c: single(review) } });
  assert.deepEqual(tree.needsYou.map((row) => row.thread), ["a", "c", "b"]);
  assert.equal(laneFacts(apply(one, "thread.questionResolved", { question: "q" }, 6000)).status.word, "Starting");
  const failed = apply(a, "thread.failed", {}, 5000);
  assert.equal(laneFacts(failed).active, false);
  assert.deepEqual(requestTree({ projects: [], order: ["a"], requests: { a: single(failed) } }).needsYou.map((row) => row.thread), ["a"]);
});

test("lane uses the task model and clock, falling back to the request while starting", () => {
  assert.deepEqual(laneFacts(a), {
    agent: "Claude Code", agentKind: "claudeCode", host: "This Mac", title: a.instruction, model: null,
    status: { word: "Starting", tone: "running" }, active: true, hasDiff: false, started: 1000, ended: null,
  });
  const codex = laneFacts(apply(a, "thread.task", { status: "applying", agent: "codex" }, 2000));
  assert.equal(codex.agent, "Codex");
  assert.equal(codex.agentKind, "codex");
  const running = apply(a, "thread.task", { status: "applying", title: "Header", model: "sonnet" }, 3000);
  const facts = laneFacts(running);
  assert.equal(facts.title, "Header");
  assert.equal(facts.model, "sonnet");
  assert.equal(facts.status.word, "Making changes");
  assert.equal(elapsed(facts, 999), "0s");
  assert.equal(elapsed(facts, 62000), "1m 1s");
  assert.equal(elapsed(facts, 3661000), "1h 1m");
  assert.equal(laneFacts({ ...running, stopping: true }).status.word, "Stopping");
  const ended = laneFacts(apply(running, "thread.task", { status: "complete", files: 1 }, 5000));
  assert.equal(ended.hasDiff, true);
  assert.equal(elapsed(ended, 100000), "4s");
});

test("only adjacent reads group and a denial takes precedence over a failed result", () => {
  const first: Tool = { kind: "tool", id: "1", summary: "Read index.ts" };
  const second = { ...first, id: "2", summary: "Read(file.ts)" };
  const other = { ...first, id: "3", summary: "Run tests" };
  const rows = eventRows([first, second, other, first]);
  assert.deepEqual(rows.map((row) => row.kind), ["reads", "tool", "reads"]);
  assert.deepEqual(rows[0], { kind: "reads", id: "1", tools: [first, second] });
  assert.equal(toolOutcome(other, true), "Running");
  assert.equal(toolOutcome(other, false), "No result");
  assert.equal(toolOutcome({ ...other, succeeded: true }, true), "Done");
  assert.equal(toolOutcome({ ...other, succeeded: false }, true), "Failed");
  assert.equal(toolOutcome({ ...other, succeeded: false, allowed: false }, true), "Denied");
});

test("the tree includes waiting lanes and lane rows reflect tool steps and the latest words", () => {
  const initial = newRequest("r", "web", "site", "Change the header", 0);
  assert.equal(requestTitle(initial), initial.instruction);
  const agent = { responsibility: "implement" as const, writes: true, areas: [], brief: "Change the header." };
  const proposed = withPlanProposal(initial, {
    title: "New header", summary: "Change and check.", status: "planned", readOnly: false,
    agents: [
      { ...agent, slug: "header", name: "Header", dependsOn: [] },
      { ...agent, slug: "check", name: "Check", dependsOn: ["Header"] },
    ],
  }, null, 1);
  assert.equal(requestTitle(proposed), "New header");
  let request = startLane(approvePlan(proposed, ["a", "b"], 2), "a", 3);
  const tree = requestTree({ projects: [], order: ["r"], requests: { r: request } });
  assert.deepEqual(tree.rows.map((row) => row.thread), ["a", "b"]);
  assert.equal(laneRow(request, request.lanes[1]!).step, "Waits for Header");
  const tool = apply(a, "thread.activity", { kind: "tool", id: "t", text: "Read header" }, 4);
  request = updateLaneThread(request, tool);
  assert.equal(laneRow(request, request.lanes[0]!).steps, 1);
  assert.equal(laneRow(request, request.lanes[0]!).step, "Read header");
  request = updateLaneThread(request, apply(tool, "thread.activity", { kind: "narration", text: "Checked." }, 5));
  assert.equal(laneRow(request, request.lanes[0]!).step, "Checked.");
  // An agent's Markdown keeps its inline marks for the row to render, without its block marks or later lines.
  request = updateLaneThread(request, apply(tool, "thread.activity", { kind: "narration", text: "## **Nereye?**\nMore." }, 6));
  assert.equal(laneRow(request, request.lanes[0]!).step, "**Nereye?**");
});

test("the tree links to project trust before launch and to the specific lane on dev start", () => {
  const prompt = { request: "a", file: { include: [], sha256: "a".repeat(64) } };
  const base = { projects: [], order: ["a"], requests: { a: single(a) } };
  const request = requestTree({ ...base, environments: { lanes: {}, prompts: [prompt] } });
  assert.deepEqual(request.needsYou, [{ id: "a", thread: null, pending: true }]);
  const lane = requestTree({ ...base, environments: { lanes: {}, prompts: [{ ...prompt, thread: "a" }] } });
  assert.deepEqual(lane.needsYou, [{ id: "a", thread: "a", pending: true }]);
});

test("a working lane's clock counts from when its turn began; a lane that isn't working keeps its whole time", () => {
  const working = apply(a, "thread.task", { status: "applying" }, 2000);
  assert.equal(elapsed(laneFacts(working), 61_000), "1m 0s", "the first turn counts from the lane's start");
  const done = apply(working, "thread.task", { status: "needsReview" }, 120_000);
  assert.deepEqual([laneFacts(done).started, laneFacts(done).ended], [1000, 120_000]);

  // A follow-up 35 minutes later: the clock starts again with the new turn.
  const later = 1000 + 35 * 60_000;
  const followUp = apply(done, "thread.task", { status: "applying" }, later);
  assert.equal(followUp.turnStartedAt, later);
  assert.equal(elapsed(laneFacts(followUp), later + 3_000), "3s");
  // Further updates within the turn don't restart it.
  const still = apply(followUp, "thread.task", { status: "validating" }, later + 10_000);
  assert.equal(still.turnStartedAt, later);
  // Ended again: as today, the lane's whole time.
  const reviewed = apply(still, "thread.task", { status: "needsReview" }, later + 60_000);
  assert.deepEqual([laneFacts(reviewed).started, laneFacts(reviewed).ended], [1000, later + 60_000]);
});

test("the tree clock disappears between turns and counts only the new turn when work resumes", () => {
  const first = apply(a, "thread.task", { status: "applying" }, 2000);
  const waiting = apply(first, "thread.question", { question: "q" }, 3000);
  assert.equal(requestRowFacts(single(waiting)), null);
  const review = apply(first, "thread.task", { status: "needsReview", files: 1 }, 5000);
  assert.equal(requestRowFacts(single(review)), null);
  assert.deepEqual(requestRowFacts(single({ ...review, agent: "codex" })), { agent: "Codex", agentKind: "codex", clock: null });

  const later = 35 * 60_000;
  const next = apply(review, "thread.task", { status: "applying" }, later);
  assert.equal(elapsed(requestRowFacts(single(next))!.clock!, later + 3000), "3s");
  const ended = apply(next, "thread.task", { status: "needsReview", files: 2 }, later + 4000);
  assert.equal(requestRowFacts(single(ended)), null);
  assert.equal(elapsed(laneFacts(ended), later + 5000), "35m 3s");
});

test("a lane's clock shows only while it works, in the tree and in the lane's own header", () => {
  const working = apply(a, "thread.task", { status: "applying" }, 2000);
  assert.notEqual(laneClock(laneFacts(working)), null, "a working lane shows its turn's time");
  const asking = apply(working, "thread.question", { question: "q" }, 3000);
  assert.equal(laneClock(laneFacts(asking)), null, "waiting for the person isn't working");
  const review = apply(working, "thread.task", { status: "needsReview", files: 1 }, 5000);
  assert.equal(laneClock(laneFacts(review)), null, "a lane that finished hours ago shows no clock");
  const plan = apply(working, "thread.task", { status: "needsReview", attention: "planApproval" }, 5000);
  assert.equal(laneClock(laneFacts(plan)), null, "a plan waiting for approval shows no running clock");
  assert.equal(laneClock(laneFacts(working), true), null, "a lane no longer on this Mac shows no clock");
});

test("plan rows name the host and the spend from state: Local on this computer, reported Vix in the cloud", () => {
  const local = single(a);
  assert.equal(laneHost(local, local.lanes[0]!), "This Mac");
  assert.equal(laneSpend(local, local.lanes[0]!), "Local");
  assert.equal(requestSpend(local), null);

  const meta = { share: "s", teamTitle: "Team", plan: true };
  const run = (costMilli: number | null, capMilli: number | null) => ({ cloud: { costMilli, capMilli } }) as unknown as Thread;
  const lanes = [
    { ...local.lanes[0]!, id: "api", cloud: { agentId: "api", backend: "claude-code", capMilli: 120_000, model: null, integration: false }, thread: { ...a, ...run(31_000, 120_000) } },
    { ...local.lanes[0]!, id: "note", cloud: { agentId: "note", backend: "claude-code", capMilli: 60_000, model: null, integration: false }, thread: null },
  ];
  const cloud = { ...local, cloud: meta, lanes } as unknown as typeof local;
  assert.equal(laneHost(cloud, cloud.lanes[0]!), "Cloud");
  assert.equal(laneSpend(cloud, cloud.lanes[0]!), "31 Vix");
  assert.equal(laneSpend(cloud, cloud.lanes[1]!), null, "a run that hasn't reported shows no number");
  assert.equal(requestSpend(cloud), "31 of 180 Vix");
});

test("a host's active count is the agents working now", () => {
  const working = apply(a, "thread.task", { status: "running" }, 1500);
  const done = apply(b, "thread.task", { status: "needsReview", files: 0 }, 2500);
  assert.equal(activeAgents([single(working), single(done)]), 1);
  assert.equal(activeAgents([]), 0);
});

test("the plan keeps a column only when a row fills it, the same for every row", () => {
  const finished = single(apply(a, "thread.task", { status: "needsReview", files: 1 }, 5000));
  assert.deepEqual(planColumns(finished), { clock: false, spend: true }, "local lanes say Local; nothing runs, so no clock");
  const working = single(apply(a, "thread.task", { status: "applying" }, 2000));
  assert.deepEqual(planColumns(working), { clock: true, spend: true });
  const cloud = { ...working, cloud: { projectId: "p", teamId: "t", name: "web", teamTitle: "Acme" } } as never;
  assert.equal(planColumns(cloud).spend, false, "a cloud lane that reported no cost yet leaves the spend out");
});

test("a lane names its copy branch until Publish pushes its change", () => {
  const done = single(apply(a, "thread.task", { status: "needsReview", files: 1 }, 5000));
  const lane = { ...done.lanes[0]!, writes: true };
  const request = { ...done, lanes: [lane] };
  const ready = { ...request, publication: { status: "ready", title: "t", body: "", draft: false, branch: "vixentio/next" } } as never;
  assert.equal(laneBranch(ready, lane), null, "the branch Publish would make isn't the lane's yet");
  const published = { ...request, publication: { status: "published", title: "t", body: "", draft: false,
    pullRequest: { number: 7, url: "https://github.com/acme/web/pull/7", branch: "vixentio/fix-header-1a2b" } } } as never;
  const named = { ...lane, thread: { ...lane.thread!, branch: "main" } };
  assert.equal(laneBranch(ready, named), "from main", "the copy\u2019s base, never read as where the agent commits");
  assert.equal(laneBranch(published, named), "vixentio/fix-header-1a2b");
  assert.equal(laneBranch(ready, { ...named, gone: "copy" }), null);
  assert.equal(laneBranch(published, lane), "vixentio/fix-header-1a2b");
  assert.equal(laneBranch(published, { ...lane, writes: false }), null, "a reader has no change on it");
});

test("the tree names a request's branch only when it isn't the default one", () => {
  const done = single(apply(a, "thread.task", { status: "needsReview", files: 1 }, 5000));
  const lane = { ...done.lanes[0]!, writes: true };
  const on = (branch: string) => ({ ...done, lanes: [{ ...lane, thread: { ...lane.thread!, branch } }] });
  for (const base of ["main", "master", "trunk"]) assert.equal(treeBranch(on(base)), null, base);
  assert.equal(treeBranch(on("feature/partial-refunds")), "from feature/partial-refunds");
  assert.equal(treeBranch(done), null, "no branch reported, none invented");
  const published = { ...on("main"), publication: { status: "published", title: "t", body: "", draft: false,
    pullRequest: { number: 7, url: "https://github.com/acme/web/pull/7", branch: "vixentio/fix-header-1a2b" } } } as never;
  assert.equal(treeBranch(published), "vixentio/fix-header-1a2b", "the branch its change was pushed to is never the default");
});

test("the You line's avatar comes from the signed-in account only", () => {
  const account = { signedIn: true, userId: "u1", email: "ada@example.test" };
  assert.equal(selfFaceName(account), "ada", "the email's name part gives the initial");
  assert.equal(selfFaceName(account, [{ user: "u2", name: "Mira Patel" }, { user: "u1", name: "Ada Park" }]), "Ada Park");
  assert.equal(selfFaceName({ ...account, signedIn: false }), null);
  assert.equal(selfFaceName(null), null);
  assert.equal(selfFaceName({ signedIn: true, userId: null, email: null }), null);
});

test("a message's time is the clock time today and adds the day before then", () => {
  const now = new Date(2026, 11, 18, 15, 0).getTime();
  assert.equal(clockTime(new Date(2026, 11, 18, 14, 2).getTime(), now, "en-GB"), "14:02");
  assert.equal(clockTime(new Date(2026, 11, 17, 9, 5).getTime(), now, "en-GB"), "17 Dec, 09:05");
});

test("tool times show milliseconds below a second and tenths after that", () => {
  assert.deepEqual([0, 300, 999, 1000, 1100, 5999, 6000].map(toolDuration), ["0ms", "300ms", "999ms", "1.0s", "1.1s", "6.0s", "6.0s"]);
});

test("approving a plan preserves when the planner answered", () => {
  assert.equal(single(a).proposalAt, 1);
});

test("Split shows the followed worker and the next one that needs you, else the next one that works", async () => {
  const { splitPanes } = await import("../src/ui/selectors.ts");
  const working = (thread: Thread) => apply(thread, "thread.task", { status: "running" }, 1500);
  const done = (thread: Thread) => ({ ...thread, task: taskInfo({ status: "needsReview", files: 1 }) });
  const asking = (thread: Thread) => ({ ...working(thread), items: [...thread.items, { kind: "question" as const, id: "q", summary: "pnpm i", reason: "", offersAlwaysAllow: false, at: 1600, resolved: false }] }) as Thread;
  const d = newThread("d", "web", "site", "Write tests", 4000);
  const lanes = (...threads: Thread[]) => threads.map((thread, index) => ({ id: `l${index}`, threadId: thread.id, thread }));

  // Needs you comes before working, whatever the plan's order.
  assert.deepEqual(splitPanes(lanes(working(a), working(b), asking(c)), "a"), ["a", "c"]);
  // Among working lanes, the plan's order.
  assert.deepEqual(splitPanes(lanes(done(a), working(b), working(c)), "a"), ["a", "b"]);
  // Nothing else works or asks: one pane.
  assert.deepEqual(splitPanes(lanes(working(a), done(b), done(d)), "a"), ["a"]);
  // A closed second pane stays closed; the next candidate takes its place.
  assert.deepEqual(splitPanes(lanes(working(a), working(b), working(c)), "a", ["b"]), ["a", "c"]);
  // Gone, cancelled or not started lanes are never the second pane.
  const gone = [
    { id: "x", threadId: "a", thread: working(a) },
    { id: "y", threadId: "b", thread: working(b), gone: "copy" as const },
    { id: "z", threadId: "c", thread: working(c), cancelled: true },
    { id: "w", threadId: "d", thread: null },
  ];
  assert.deepEqual(splitPanes(gone, "a"), ["a"]);
  // No followed lane: no panes.
  assert.deepEqual(splitPanes(lanes(working(a)), "missing"), []);
  assert.deepEqual(splitPanes(lanes(working(a)), undefined), []);
});

test("a tab's ring turns while the agent works, not while it waits for you or a pause holds it", async () => {
  const { laneWorking } = await import("../src/ui/selectors.ts");
  const running = apply(a, "thread.task", { status: "running" }, 1500);
  assert.equal(laneWorking(laneFacts(running)), true);
  assert.equal(laneWorking(laneFacts(running), true), false);
  const asking = { ...running, items: [...running.items, { kind: "question" as const, id: "q", summary: "pnpm i", reason: "", offersAlwaysAllow: false, at: 1600, resolved: false }] } as Thread;
  assert.equal(laneFacts(asking).active, true);
  assert.equal(laneWorking(laneFacts(asking)), false);
  assert.equal(laneWorking(laneFacts({ ...a, task: taskInfo({ status: "needsReview", files: 1 }) })), false);
});

test("a project shows its live requests and its three most recent others; the rest fold behind one row", async () => {
  const { liveRequest, projectRows, RECENT_SHOWN } = await import("../src/ui/selectors.ts");
  const HOUR = 3_600_000;
  const now = 100 * 24 * HOUR;
  // A one-agent request in a state, last changed `ago` before now.
  const made = (id: string, ago: number, change: (thread: Thread) => Thread) => {
    const thread = change(newThread(id, "web", "site", `Request ${id}`, 1000));
    return { ...single(thread), id, updatedAt: now - ago };
  };
  const working = (thread: Thread) => apply(thread, "thread.task", { status: "running" }, 1500);
  const asking = (thread: Thread) => ({ ...working(thread), items: [...thread.items, { kind: "question" as const, id: "q", summary: "pnpm i", reason: "", offersAlwaysAllow: false, at: 1600, resolved: false }] }) as Thread;
  const plan = (thread: Thread) => ({ ...thread, task: taskInfo({ attention: "planApproval" }) });
  const review = (thread: Thread) => ({ ...thread, task: taskInfo({ status: "needsReview", files: 1 }) });
  const done = (thread: Thread) => ({ ...thread, task: taskInfo({ status: "complete", files: 1 }) });
  const failed = (thread: Thread) => apply(thread, "thread.failed", {}, 1500);
  const pullRequest = { number: 7, url: "https://github.com/acme/web/pull/7", branch: "vixentio/fix-1a2b" };
  const ids = (list: readonly { id: string }[]) => list.map((request) => request.id);

  assert.equal(RECENT_SHOWN, 3);
  // Working, asking (a question, a plan) and waiting for review: live, however old.
  for (const [name, change] of [["working", working], ["asking", asking], ["plan", plan], ["review", review]] as const) {
    assert.equal(liveRequest(made(name, 30 * 24 * HOUR, change)), true, name);
  }
  assert.equal(liveRequest(made("done", HOUR, done)), false);
  assert.equal(liveRequest(made("failed", HOUR, failed)), false, "a failed request is stopped, not waiting");
  // A published request whose agent works again is live, though its own word still says Published.
  const again = { ...made("again", 3 * 24 * HOUR, working), publication: { status: "published", title: "t", body: "", draft: false, pullRequest } } as Request;
  assert.equal(summariseRequest(again).state.word, "Published");
  assert.equal(liveRequest(again), true);
  // A project file to trust is a question too.
  assert.equal(liveRequest(made("done", HOUR, done), true), true);

  const base = [
    made("old-working", 5 * 24 * HOUR, working),
    made("d3", 3 * HOUR, done),
    made("asking", 2 * 24 * HOUR, asking),
    made("d1", HOUR, done),
    made("d4", 4 * HOUR, done),
    made("old-done", 2 * 24 * HOUR, done),
    made("d2", 2 * HOUR, done),
    made("old-failed", 3 * 24 * HOUR, failed),
    made("review", 9 * 24 * HOUR, review),
  ];
  const published = { ...made("pub", HOUR / 2, done), publication: { status: "published", title: "t", body: "", draft: false, pullRequest } } as Request;
  const all = [...base, published];
  const rows = projectRows(all, { now });
  // Live ones and the three most recent others, in the project's own order; the rest, in that order too, are folded.
  assert.deepEqual(ids(rows.shown), ["old-working", "d3", "asking", "d1", "d2", "review"]);
  assert.deepEqual(ids(rows.folded), ["d4", "old-done", "old-failed", "pub"], "a published request with nothing left to do folds, however recent");
  assert.equal(rows.shown.length + rows.folded.length, all.length, "every request is in one of the two");

  // Done and stopped requests older than a day never take a recent place, even when there is room.
  const few = projectRows([made("d1", HOUR, done), made("old-done", 2 * 24 * HOUR, done), made("old-failed", 26 * HOUR, failed)], { now });
  assert.deepEqual(ids(few.shown), ["d1"]);
  assert.deepEqual(ids(few.folded), ["old-done", "old-failed"]);
  // A day or less is still recent.
  assert.deepEqual(ids(projectRows([made("day", 24 * HOUR, done)], { now }).shown), ["day"]);

  // The selected request always shows, in its own place; the three recent ones stay.
  const chosen = projectRows(all, { now, selected: "old-done" });
  assert.deepEqual(ids(chosen.shown), ["old-working", "d3", "asking", "d1", "old-done", "d2", "review"]);
  assert.deepEqual(ids(chosen.folded), ["d4", "old-failed", "pub"]);
  assert.deepEqual(ids(projectRows(all, { now, selected: "pub" }).shown).at(-1), "pub");
  // A request that asks the person to trust a project file shows, as a question does.
  assert.ok(ids(projectRows(all, { now, asks: new Set(["old-done"]) }).shown).includes("old-done"));
  // Three or fewer requests: all of them, nothing folded.
  assert.deepEqual(projectRows(base.slice(1, 4), { now }).folded, []);
  assert.deepEqual(projectRows([], { now }), { shown: [], folded: [] });
});

test("the folded rows' head says how many, in words for a reader, and Show fewer once open", async () => {
  const { moreRowName, moreRowWords } = await import("../src/ui/selectors.ts");
  assert.equal(moreRowWords(4, false), "4 more");
  assert.equal(moreRowWords(4, true), "Show fewer");
  assert.equal(moreRowName(4, false), "4 more requests");
  assert.equal(moreRowName(1, false), "1 more request");
  assert.equal(moreRowName(4, true), "Show fewer requests");
});
