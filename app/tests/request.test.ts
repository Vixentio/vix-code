import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePlanProposal } from "../src/model/plan.ts";
import {
  applyLaneNotification,
  approvePlan,
  instructionTitle,
  laneStage,
  laneStateWord,
  lanesFromPlan,
  matchedTeam,
  needsYouItems,
  newRequest,
  orderLanes,
  startLane,
  summariseRequest,
  teamRefusal,
  coordinatorTeam,
  teamStart,
  teamVisibility,
  updateLaneThread,
  upstreamThreads,
  withPlanError,
  withPlanProposal,
  TITLE_LENGTH,
  type Lane,
  type Request,
} from "../src/model/request.ts";
import { generateDraft } from "../src/model/publication.ts";
import { requestTitle } from "../src/ui/selectors.ts";
import type { TeamProject } from "../src/model/cloud.ts";
import { apply, newThread } from "../src/model/thread.ts";

const diamondProposal = parsePlanProposal({
  status: "planned",
  title: "Saved carts",
  summary: "Schema first, then API and Page in parallel, then Tests.",
  question: "",
  choices: [],
  read_only: false,
  agents: [
    // Intentionally put Tests before API/Page to verify topological ordering restores dependency order.
    {
      name: "Tests",
      responsibility: "test",
      brief: "Test cart endpoints and page reload behavior.",
      depends_on: ["API", "Page"],
      areas: ["tests"],
    },
    {
      name: "Schema",
      responsibility: "implement",
      brief: "Add saved carts table and migration.",
      depends_on: [],
      areas: ["database schema"],
    },
    {
      name: "API",
      responsibility: "implement",
      brief: "Add cart read and write endpoints.",
      depends_on: ["Schema"],
      areas: ["cart API"],
    },
    {
      name: "Page",
      responsibility: "implement",
      brief: "Render saved carts on the storefront page.",
      depends_on: ["Schema"],
      areas: ["cart page"],
    },
  ],
});

test("request lifecycle before lanes: planning, unclear, failed, awaiting approval and one_agent", () => {
  const initial = newRequest("REQ-1", "proj-1", "Storefront", "Add saved carts", 1000);
  assert.equal(initial.id, "req-1");
  assert.deepEqual(summariseRequest(initial).state, { word: "Plan", tone: "running" });
  assert.equal(summariseRequest(initial).section, "running");
  assert.deepEqual(needsYouItems(initial), []);

  // Unclear answer asks a clarifying question with choices.
  const unclearProposal = parsePlanProposal({
    status: "unclear",
    title: "Saved carts",
    summary: "",
    question: "Should guest carts merge after sign-in?",
    choices: [
      { label: "Merge guest cart", recommended: true },
      { label: "Replace with saved cart", recommended: false },
    ],
    read_only: false,
    agents: [],
  });
  const unclear = withPlanProposal(initial, unclearProposal, "INT-1", 1010);
  assert.equal(unclear.phase, "unclear");
  assert.equal(unclear.interactionId, "int-1");
  assert.deepEqual(summariseRequest(unclear).state, { word: "Needs you", tone: "needs-you" });
  assert.equal(summariseRequest(unclear).section, "needs-you");
  assert.deepEqual(needsYouItems(unclear), [
    {
      kind: "clarification",
      id: "req-1:clarification",
      requestId: "req-1",
      laneId: null,
      laneName: null,
      threadId: null,
      summary: "Should guest carts merge after sign-in?",
      choices: [
        { label: "Merge guest cart", recommended: true },
        { label: "Replace with saved cart", recommended: false },
      ],
      createdAt: 1010,
    },
  ]);
  assert.throws(() => approvePlan(unclear, ["t1"], 1020), /approvable/);

  // Planner error marks the request failed.
  const failed = withPlanError(initial, { reason: "refused", message: "The planner can't help with this request." }, 1015);
  assert.equal(failed.phase, "failed");
  assert.deepEqual(summariseRequest(failed).state, { word: "Failed", tone: "failed" });
  assert.equal(summariseRequest(failed).section, "needs-you");

  // Single-agent proposal approves into one lane.
  const oneProposal = parsePlanProposal({
    status: "one_agent",
    title: "Slow dashboard",
    summary: "Investigate why dashboard queries are slow.",
    question: "",
    choices: [],
    read_only: true,
    agents: [],
  });
  const onePending = withPlanProposal(initial, oneProposal, "INT-2", 1020);
  const oneApproved = approvePlan(onePending, ["THREAD-MAIN"], 1030);
  assert.equal(oneApproved.phase, "active");
  assert.equal(oneApproved.lanes.length, 1);
  assert.equal(oneApproved.lanes[0]?.threadId, "thread-main");
  assert.equal(oneApproved.lanes[0]?.responsibility, "investigate");
  assert.equal(oneApproved.lanes[0]?.writes, false);
});

test("approving a multi-agent plan builds lanes and rejects missing or duplicate thread ids", () => {
  const pending = withPlanProposal(
    newRequest("r1", "p1", "Storefront", "Add saved carts", 1000),
    diamondProposal,
    "i1",
    1100,
  );
  assert.equal(pending.phase, "awaitingApproval");
  assert.deepEqual(summariseRequest(pending).state, { word: "Approve the plan", tone: "needs-you" });
  assert.equal(needsYouItems(pending)[0]?.kind, "requestPlanApproval");

  assert.throws(() => approvePlan(pending, ["t1", "t2"], 1200), /Missing thread id/);
  assert.throws(() => approvePlan(pending, ["t1", "T1", "t3", "t4"], 1200), /Duplicate thread id/);

  const approved = approvePlan(pending, (name) => `T-${name.toUpperCase()}`, 1200);
  assert.equal(approved.phase, "active");
  assert.equal(approved.lanes.length, 4);
  assert.deepEqual(
    approved.lanes.map((l) => [l.id, l.threadId, l.dependsOnLaneIds]),
    [
      ["tests", "t-tests", ["api", "page"]],
      ["schema", "t-schema", []],
      ["api", "t-api", ["schema"]],
      ["page", "t-page", ["schema"]],
    ],
  );
  assert.throws(() => approvePlan(approved, ["a", "b", "c", "d"], 1300), /already been approved/);
  assert.throws(
    () =>
      lanesFromPlan(
        parsePlanProposal({ status: "unclear", summary: "", question: "Which?", agents: [] }),
        "x",
        ["t1"],
      ),
    /unclear/,
  );
});

test("upstream patches include shared ancestors once and stop at committed starts", () => {
  const request = approvePlan(
    withPlanProposal(newRequest("r1", "p1", "Storefront", "Add saved carts", 1000), diamondProposal, "i1", 1010),
    ["t-tests", "t-schema", "t-api", "t-page"],
    1020,
  );
  const tests = request.lanes[0]!;
  const api = request.lanes[2]!;
  assert.deepEqual(upstreamThreads(request, tests), ["t-schema", "t-api", "t-page"]);
  assert.deepEqual(upstreamThreads(request, api), ["t-schema"]);
  assert.deepEqual(upstreamThreads(request, { ...api, committedOnly: true }), []);
  const mixed = request.lanes.map((lane) => lane.id === "page" ? { ...lane, dependsOnLaneIds: [] } : lane);
  assert.deepEqual(upstreamThreads({ ...request, lanes: mixed }, tests), ["t-schema", "t-api", "t-page"]);
  assert.throws(() => upstreamThreads(request, { ...api, dependsOnLaneIds: ["missing"] }), /Invalid lane dependencies/);
  const lanes = request.lanes.map((lane) => ({ ...lane, committedOnly: lane === api || lane.id === "page" }));
  assert.deepEqual(upstreamThreads({ ...request, lanes }, tests), ["t-api", "t-page"]);
});

test("orderLanes sorts topologically, tracks ready/waiting waves and propagates upstream failures to blocked", () => {
  let req = approvePlan(
    withPlanProposal(newRequest("r1", "p1", "Storefront", "Add saved carts", 1000), diamondProposal, "i1", 1010),
    ["t-tests", "t-schema", "t-api", "t-page"],
    1020,
  );

  // Wave 0: Schema only; API, Page and Tests wait.
  const initialOrder = orderLanes(req.lanes);
  assert.deepEqual(
    initialOrder.ordered.map((l) => l.name),
    ["Schema", "API", "Page", "Tests"],
  );
  assert.deepEqual(
    initialOrder.waves.map((wave) => wave.map((l) => l.name)),
    [["Schema"], ["API", "Page"], ["Tests"]],
  );
  assert.deepEqual(initialOrder.readyToStart.map((l) => l.name), ["Schema"]);
  assert.deepEqual(
    initialOrder.waiting.map((w) => [w.lane.name, w.waitingOn]),
    [
      ["API", ["Schema"]],
      ["Page", ["Schema"]],
      ["Tests", ["API", "Page"]],
    ],
  );
  assert.deepEqual(initialOrder.blocked, []);
  assert.deepEqual(summariseRequest(req).state, { word: "Queued", tone: "waiting" });

  // Start Schema and finish it -> API and Page become readyToStart.
  req = startLane(req, "schema", 1030);
  assert.deepEqual(summariseRequest(req).state, { word: "Running", tone: "running" });
  req = applyLaneNotification(
    req,
    "T-SCHEMA",
    "thread.task",
    { task: "k1", status: "needsReview", state: "readyForReview", files: 2, added: 40, removed: 0 },
    1040,
  );
  const afterSchema = orderLanes(req.lanes);
  assert.deepEqual(afterSchema.readyToStart.map((l) => l.name), ["API", "Page"]);
  assert.deepEqual(
    afterSchema.waiting.map((w) => [w.lane.name, w.waitingOn]),
    [["Tests", ["API", "Page"]]],
  );

  // Start API and complete it -> Tests now waits only on Page.
  req = startLane(req, "api", 1050);
  req = applyLaneNotification(
    req,
    "t-api",
    "thread.task",
    { task: "k2", status: "complete", state: "complete", files: 3, added: 80, removed: 5 },
    1060,
  );
  const afterApi = orderLanes(req.lanes);
  assert.deepEqual(afterApi.readyToStart.map((l) => l.name), ["Page"]);
  assert.deepEqual(afterApi.waiting.map((w) => [w.lane.name, w.waitingOn]), [["Tests", ["Page"]]]);

  // If Page fails, Tests becomes blocked rather than ready or waiting.
  req = startLane(req, "page", 1070);
  req = applyLaneNotification(
    req,
    "t-page",
    "thread.task",
    { task: "k3", status: "failed", state: "failed", failure: { code: "nonzero", message: "Build failed." } },
    1080,
  );
  const afterPageFailed = orderLanes(req.lanes);
  assert.deepEqual(afterPageFailed.readyToStart, []);
  assert.deepEqual(afterPageFailed.waiting, []);
  assert.deepEqual(
    afterPageFailed.blocked.map((b) => [b.lane.name, b.blockedBy]),
    [["Tests", ["Page"]]],
  );
  const testsLane = req.lanes.find((l) => l.id === "tests")!;
  assert.equal(laneStage(testsLane, req.lanes), "blocked");
  assert.deepEqual(laneStateWord(testsLane, req.lanes), { word: "Blocked", tone: "waiting" });

  // Transitive blocking: if Schema fails at the root, API, Page and Tests are all blocked.
  let rootFail = approvePlan(
    withPlanProposal(newRequest("r2", "p1", "Storefront", "Add saved carts", 2000), diamondProposal, "i2", 2010),
    ["t-tests", "t-schema", "t-api", "t-page"],
    2020,
  );
  rootFail = applyLaneNotification(
    rootFail,
    "t-schema",
    "thread.failed",
    { message: "Claude Code isn't installed on this computer." },
    2030,
  );
  const blockedAll = orderLanes(rootFail.lanes);
  assert.deepEqual(
    blockedAll.blocked.map((b) => [b.lane.name, b.blockedBy]),
    [
      ["API", ["Schema"]],
      ["Page", ["Schema"]],
      ["Tests", ["Schema"]],
    ],
  );
  assert.equal(summariseRequest(rootFail).state.word, "Failed");
});

test("folding notifications and thread updates keeps referential stability and aggregates Needs-you items", () => {
  let req = approvePlan(
    withPlanProposal(newRequest("r1", "p1", "Storefront", "Add saved carts", 1000), diamondProposal, "i1", 1010),
    ["t-tests", "t-schema", "t-api", "t-page"],
    1020,
  );

  // Unknown thread id returns identical reference.
  assert.equal(applyLaneNotification(req, "unknown", "thread.task", { status: "applying" }, 1030), req);
  assert.equal(updateLaneThread(req, newThread("unknown", "p1", "Storefront", "x", 1030)), req);

  // Start Schema and finish it, then run API and Page in parallel.
  req = applyLaneNotification(
    req,
    "t-schema",
    "thread.task",
    { task: "k1", status: "needsReview", state: "readyForReview", files: 1, added: 20, removed: 0 },
    1040,
  );
  req = startLane(req, "api", 1050);
  req = startLane(req, "page", 1050);

  // API hits a permission prompt; Page hits a per-lane plan approval.
  req = applyLaneNotification(
    req,
    "t-api",
    "thread.question",
    { question: "Q-1", summary: "Run migration check", reason: "Auto asks for network commands", offersAlwaysAllow: true },
    1060,
  );
  const pageThread = apply(
    req.lanes.find((l) => l.id === "page")!.thread!,
    "thread.task",
    { task: "k3", status: "draft", attention: "planApproval", title: "Cart page layout" },
    1065,
  );
  req = updateLaneThread(req, pageThread);

  const summary = summariseRequest(req);
  assert.deepEqual(summary.state, { word: "Needs you", tone: "needs-you" });
  assert.equal(summary.section, "needs-you");
  assert.equal(summary.counts.needsYou, 2);
  assert.equal(summary.counts.review, 1);
  assert.equal(summary.counts.waiting, 1);
  assert.equal(summary.detail, "0 of 4 done · 1 needs review · 2 need you · 1 waiting");

  // Needs-you items are ordered: urgent (permission, lanePlanApproval) before review.
  const items = needsYouItems(req);
  assert.deepEqual(
    items.map((item) => [item.kind, item.laneName]),
    [
      ["permission", "API"],
      ["lanePlanApproval", "Page"],
      ["review", "Schema"],
    ],
  );

  // Resolving API's permission question clears it; failing API hides any stale prompts and moves it to failed.
  req = applyLaneNotification(req, "t-api", "thread.questionResolved", { question: "q-1" }, 1070);
  assert.equal(needsYouItems(req).some((item) => item.kind === "permission"), false);

  // Finish every lane: mix of complete and needsReview -> request summarises as Needs review; all complete -> Done.
  req = applyLaneNotification(req, "t-api", "thread.task", { task: "k2", status: "complete" }, 1080);
  req = applyLaneNotification(req, "t-page", "thread.task", { task: "k3", status: "complete" }, 1085);
  req = applyLaneNotification(req, "t-tests", "thread.task", { task: "k4", status: "complete" }, 1090);
  assert.deepEqual(summariseRequest(req).state, { word: "Needs review", tone: "review" });
  assert.equal(summariseRequest(req).section, "needs-you");

  req = applyLaneNotification(req, "t-schema", "thread.task", { task: "k1", status: "complete" }, 1100);
  const doneSummary = summariseRequest(req);
  assert.deepEqual(doneSummary.state, { word: "Done", tone: "done" });
  assert.equal(doneSummary.section, "done");
  assert.equal(doneSummary.detail, "4 of 4 done");
  assert.deepEqual(needsYouItems(req), []);
});

test("a folder is a team project only when Rust matched it to exactly one where the person may start work", () => {
  const link = (role: string, ids: string[] = ["p1"]) => ({ share: "s", project: "tp", name: "acme-web", teamTitle: "Acme", role, localProjectIds: ids }) as TeamProject;
  assert.equal(matchedTeam("p1", [link("editor")])?.teamTitle, "Acme");
  assert.equal(matchedTeam("p1", [link("owner")])?.name, "acme-web");
  assert.equal(matchedTeam("p1", [link("commenter")]), undefined);
  assert.equal(matchedTeam("p2", [link("editor")]), undefined);
  assert.equal(matchedTeam("p1", [link("editor"), { ...link("editor"), share: "t" }]), undefined);
  assert.equal(matchedTeam("p1", [{ ...link("editor"), localProjectIds: undefined }]), undefined);
});

test("each lane of a shared plan names its job; refusal words are fixed", () => {
  const request = { ...newRequest("r1", "p1", "acme", "Ship it\r\nsecond", 0, "auto"), localTeam: { share: "s", project: "tp", teamTitle: "Acme", name: "acme-web", status: "pending" as const } };
  const lanes = [
    { id: "a", threadId: "a", name: "Schema", responsibility: "implement", writes: true },
    { id: "b", threadId: "b", name: "Check", responsibility: "review", writes: false },
  ] as Lane[];
  const plan = { ...request, lanes };
  assert.deepEqual(teamStart(plan, lanes[1]!), { share: "s", project: "tp", work: "r1", title: "Ship it", lanes: 2, responsibility: "review", writes: false, teaches: true });
  assert.deepEqual(teamStart({ ...plan, instruction: "\u0007" }, lanes[0]!)?.title, "Request");
  assert.equal(teamStart({ ...plan, localTeam: undefined }, lanes[0]!), undefined);
  assert.equal(teamRefusal("paused"), "paused");
  assert.equal(teamRefusal("<b>"), "refused");
  assert.equal(teamVisibility({ ...plan, localTeam: { ...plan.localTeam, status: "refused", reason: "notMember" } })?.text,
    "You’re not an editor in Acme now, so this request stays local.");
  assert.match(teamVisibility({ ...plan, localTeam: { ...plan.localTeam, status: "refused", reason: teamRefusal("files") } })!.text, /can’t open a team request’s files yet, so it stays local/);
});

test("only a result the request keeps may teach the team: not a race's lane, nor one another lane takes in", () => {
  const request = { ...newRequest("r1", "p1", "acme", "Ship it", 0, "auto"), localTeam: { share: "s", project: "tp", teamTitle: "Acme", name: "acme-web", status: "shared" as const } };
  const lane = (id: string, over = {}) => ({ id, threadId: id, name: id, responsibility: "implement", writes: true, dependsOnLaneIds: [], ...over }) as unknown as Lane;
  const plan = { ...request, lanes: [lane("a"), lane("b", { dependsOnLaneIds: ["a"] }), lane("c")] };
  assert.deepEqual(plan.lanes.map((each) => teamStart(plan, each)?.teaches), [false, true, true]);
  assert.deepEqual(plan.lanes.map((each) => teamStart({ ...plan, race: { lanes: 3 } }, each)?.teaches), [false, false, false]);
  // One lane is the request itself: the engine says it, and an engine without teamContextV1 is sent what it always was.
  assert.equal("teaches" in teamStart({ ...plan, lanes: [lane("a")] }, lane("a"))!, false);
  assert.deepEqual(coordinatorTeam(request, 4), { share: "s", project: "tp", work: "r1", title: "Ship it", lanes: 4 });
  assert.equal(coordinatorTeam({ ...request, localTeam: undefined }, 4), undefined);
});

test("a request's title keeps the person's own casing, capitalises only the first letter and is cut at 60", () => {
  assert.equal(instructionTitle("Add a farewell(name) function to greet.js that returns a goodbye"),
    "Add a farewell(name) function to greet.js that returns a…");
  assert.equal(instructionTitle("  fix the CTA on /pricing. Then run the tests"), "Fix the CTA on /pricing");
  assert.equal(instructionTitle("Why does the PricingCard overflow? It used to fit"), "Why does the PricingCard overflow?");
  assert.equal(instructionTitle("\n\n  rename bg-primary\nmore lines"), "Rename bg-primary");
  assert.equal(instructionTitle("  "), "");
  const long = instructionTitle("x".repeat(80));
  assert.equal(Array.from(long).length, TITLE_LENGTH);
  assert.ok(long.endsWith("…"));
  for (const title of [instructionTitle("word ".repeat(40)), long]) assert.ok(Array.from(title).length <= TITLE_LENGTH);
});

test("the shown title and the pull request's title come from the words, not the engine's title-cased task title", () => {
  const typed = "Add a farewell(name) function to greet.js that returns a goodbye";
  const request = { ...newRequest("t1", "p1", "acme", typed, 1000), lanes: [{ thread: { items: [], task: { title: "Add a Farewell(name) Function to greet.js that Returns…" } } }] } as unknown as Request;
  assert.equal(requestTitle(request), "Add a farewell(name) function to greet.js that returns a…");
  assert.equal(generateDraft(request).title, "Add a farewell(name) function to greet.js that returns a…");
  // A lane whose words weren't saved still shows the engine's title.
  const bare = { ...request, instruction: "" } as Request;
  assert.equal(requestTitle(bare), "Add a Farewell(name) Function to greet.js that Returns…");
});
