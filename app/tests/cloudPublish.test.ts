import assert from "node:assert/strict";
import { test } from "node:test";

import { cloudHold, cloudThread, watchCloud, type VisibilityTarget } from "../src/model/cloudWatch.ts";
import {
  cloudReviewState, deliveredPullRequest, heldGuidance, isPullRequestLink, listedChange, readChange,
} from "../src/model/cloudReview.ts";
import { cloudReviewLanes } from "../src/model/publication.ts";
import { approvePlan, needsYouItems, newRequest, summariseRequest, updateLaneThread, withPlanProposal } from "../src/model/request.ts";
import { isRunning, newThread, type Thread } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";
import { inboxItems, laneFacts, stopControl } from "../src/ui/selectors.ts";

const SHARE = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const WORK = "33333333-3333-4333-8333-333333333333";
const RUN = "55555555-5555-4555-8555-555555555555";
const AGENT = "99999999-9999-4999-8999-999999999999";

const none = { required: false, reason: "no_review" };
const pending = { required: true, reason: null };
const board = { required: true, reason: "review_board_needed" };
function run(fields: Record<string, unknown> = {}) {
  return { id: RUN, work: WORK, hostKind: "cloud", runner: null, backend: "claude-code", state: "running", revision: 3, ...fields };
}
const held = (publish: Record<string, unknown>, fields: Record<string, unknown> = {}) =>
  run({ step: "awaiting_approval", counts: { filesChanged: 2 }, publish, ...fields });
const ready = held({ requested: false, started: false, canRequest: true, canWithdraw: false, review: none });

function lane(raw: unknown, at = 2000): Thread {
  return cloudThread(newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000), raw, at);
}

function single(thread: Thread) {
  const request = newRequest(thread.id, thread.projectId, thread.projectName, thread.instruction, 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [thread.id], 2), thread);
}

test("every publish shape the server answers has one hold and one Review state", () => {
  const cases: [Record<string, unknown>, string, string][] = [
    // The starter, nothing to wait for: Publish is theirs.
    [{ requested: false, started: false, canRequest: true, review: none }, "readyToPublish", "ready"],
    // Someone else's run, or an older server that says nothing: held, not publishable here.
    [{ requested: false, started: false, canRequest: false, review: none }, "publishOnWeb", "notYours"],
    [{}, "publishOnWeb", "notYours"],
    // The team reviews it first, asked to publish once approved or not.
    [{ requested: false, started: false, canRequest: true, review: pending }, "publishOnWeb", "teamReview"],
    [{ requested: true, started: false, canWithdraw: true, review: { required: true, reason: "changes_requested" } }, "publishOnWeb", "teamReview"],
    [{ requested: true, started: true, review: { required: true, reason: "review_not_shared" } }, "publishOnWeb", "teamReview"],
    // No review Board: asked for on the web.
    [{ requested: false, started: false, canRequest: true, review: board }, "reviewOnWeb", "teamReview"],
    // Asked and nothing holds it, or released: the host publishes.
    [{ requested: true, started: false, canWithdraw: true, review: none }, "publishing", "publishing"],
    [{ requested: true, started: true, review: { required: false, reason: "approved" } }, "publishing", "publishing"],
  ];
  for (const [publish, hold, state] of cases) {
    const raw = held(publish);
    assert.equal(cloudHold(raw), hold, JSON.stringify(publish));
    assert.equal(cloudReviewState(lane(raw)).kind, state, JSON.stringify(publish));
  }
  const boardState = cloudReviewState(lane(held({ requested: true, canWithdraw: true, review: board })));
  assert.deepEqual(boardState, { kind: "teamReview", board: true, requested: true, canWithdraw: true });
  // While the agent works there is nothing to review; a stopped run has nothing to publish.
  assert.equal(cloudReviewState(lane(run({ step: "editing", publish: { canRequest: true, review: none } }))).kind, "working");
  assert.equal(cloudReviewState(lane(run({ state: "failed", result: "stopped" }))).kind, "ended");
});

test("a published run stays published after it ends, even from an ended event without a publish projection", () => {
  const publishing = lane(held({ requested: true, started: true, review: none }));
  const ended = cloudThread(publishing, { id: RUN, work: WORK, hostKind: "cloud", state: "finished", result: "accepted", revision: 4 }, 3000);
  assert.equal(ended.cloud?.ended, true);
  assert.equal(cloudReviewState(ended).kind, "published");
  assert.equal(cloudReviewLanes(single(ended)).length, 1);
  // Stopped while held: ended, not published, and not offered in Review.
  const stopped = cloudThread(lane(ready), run({ state: "finished", result: "stopped", revision: 4 }), 3000);
  assert.equal(cloudReviewState(stopped).kind, "ended");
  assert.equal(cloudReviewLanes(single(stopped)).length, 0);
});

test("a held result shows Stop that says it doesn't publish; a working agent shows Stop", () => {
  const working = lane(run({ step: "editing" }));
  assert.equal(stopControl(working), "Stop");
  for (const raw of [ready, held({ review: board }), held({ review: pending })]) {
    const thread = lane(raw);
    assert.equal(laneFacts(thread).active, false, "no clock or spinner while held");
    assert.equal(isRunning(thread), false);
    assert.equal(stopControl(thread), "Stop without publishing");
  }
  // While it publishes the run still works: Stop is the ordinary one. Once it ended there is nothing to stop.
  assert.equal(stopControl(lane(held({ requested: true, started: true, review: none }))), "Stop");
  assert.equal(stopControl(lane(run({ state: "finished", result: "accepted" }))), null);
});

test("guidance while held refines the result; while publishing it says it can't change it", () => {
  assert.match(heldGuidance(lane(ready)) ?? "", /works on it again/);
  assert.match(heldGuidance(lane(held({ review: board }))) ?? "", /works on it again/);
  assert.match(heldGuidance(lane(held({ requested: true, started: true, review: none }))) ?? "", /can’t change/);
  assert.equal(heldGuidance(lane(run({ step: "editing" }))), null);
});

test("a result ready to publish counts once under Needs you, in Reviews, with Review", () => {
  const request = single(lane(ready));
  const items = needsYouItems(request);
  assert.deepEqual(items.map((item) => item.kind), ["review"]);
  assert.equal(summariseRequest(request).section, "needs-you");
  const rows = inboxItems({
    order: [request.id], requests: { [request.id]: request }, projects: [],
    environments: { lanes: {}, prompts: [] }, host: { live: { incoming: [], tasks: [], questions: [] } }, moves: { asks: [] },
  } as unknown as Parameters<typeof inboxItems>[0]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.group, rows[0]!.action], ["reviews", "Review"]);
  assert.deepEqual(rows[0]!.target, { kind: "request", request: request.id, thread: WORK, review: true });
  // Held for the team's review keeps its own row, once; waiting for its review asks nothing of this person.
  assert.deepEqual(needsYouItems(single(lane(held({ canRequest: true, review: board })))).map((item) => item.kind), ["reviewOnWeb"]);
  assert.deepEqual(needsYouItems(single(lane(held({ canRequest: true, review: pending })))), []);
  // Publishing or someone else's: nothing.
  assert.deepEqual(needsYouItems(single(lane(held({ requested: true, review: none })))), []);
  assert.deepEqual(needsYouItems(single(lane(held({ canRequest: false, review: none })))), []);
});

const visible: VisibilityTarget = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };

function watcher(answers: Record<string, (body: Record<string, unknown>) => unknown>, start: unknown = ready) {
  let thread = lane(start);
  const sent: [string, Record<string, unknown>][] = [];
  const control = watchCloud({
    call: async (action, body) => {
      sent.push([action, body]);
      const answer = answers[action];
      if (!answer) throw new Error(`unexpected ${action}`);
      return answer(body);
    },
    get: () => thread,
    update: (change) => { thread = change(thread); },
    now: () => 5000,
    newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
    onError: () => {},
    visibilityTarget: visible,
    schedule: () => 0 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => {},
  });
  return { control, sent, thread: () => thread };
}

const quiet = {
  runSnapshot: () => ({ runs: [ready] }),
  runEvents: () => ({ events: [], trace: { entries: [] } }),
  runQuestionsRead: () => ({ questions: { questions: [] } }),
  steerSnapshot: () => ({ steering: { work: WORK, workRevision: 1, authority: { canPropose: true, canDecide: true }, instructions: [] } }),
};

test("one press publishes once: a second press joins it, and the body is the run alone", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { control, sent, thread } = watcher({
    ...quiet,
    cloudRunPublish: async () => {
      await gate;
      return { run: held({ requested: true, started: false, canWithdraw: true, review: none }, { revision: 4 }), publishRequested: true };
    },
  });
  await control.refresh();
  const first = control.publish(), second = control.publish();
  release();
  await Promise.all([first, second]);
  const publishes = sent.filter(([action]) => action === "cloudRunPublish");
  assert.equal(publishes.length, 1);
  assert.deepEqual(publishes[0]![1], { run: RUN });
  assert.equal(thread().task?.attention, "publishing");
  assert.deepEqual(cloudReviewState(thread()), { kind: "publishing", canWithdraw: true });
  // Pressed again now: nothing is ready to publish, so nothing is sent.
  await assert.rejects(control.publish(), { reason: "control_unavailable" });
  assert.equal(sent.filter(([action]) => action === "cloudRunPublish").length, 1);
  control.dispose();
});

test("Publish is never sent for a result that isn't the person's to publish, and withdraw only while it can be", async () => {
  const notMine = held({ canRequest: false, review: none });
  const { control, sent } = watcher({ ...quiet, runSnapshot: () => ({ runs: [notMine] }) }, notMine);
  await control.refresh();
  await assert.rejects(control.publish(), { reason: "control_unavailable" });
  await assert.rejects(control.withdraw(), { reason: "control_unavailable" });
  assert.equal(sent.some(([action]) => action.startsWith("cloudRunPublish")), false);
  control.dispose();

  const asked = held({ requested: true, canWithdraw: true, review: pending });
  const back = watcher({
    ...quiet,
    runSnapshot: () => ({ runs: [asked] }),
    cloudRunPublishWithdraw: () => ({ run: held({ requested: false, canRequest: true, review: pending }, { revision: 4 }), publishRequested: false }),
  }, asked);
  await back.control.refresh();
  await back.control.withdraw();
  assert.deepEqual(back.sent.find(([action]) => action === "cloudRunPublishWithdraw")?.[1], { run: RUN });
  assert.deepEqual(cloudReviewState(back.thread()), { kind: "teamReview", board: false, requested: false, canWithdraw: false });
  back.control.dispose();
});

test("the change reads from the list, then the diff only when the server has one to show", () => {
  const cloud = { run: RUN, agent: null };
  assert.deepEqual(listedChange({ shown: false, changes: [] }, cloud), { change: { kind: "unavailable", reason: "notReader" }, read: false });
  assert.deepEqual(listedChange({ shown: true, settings: { visible: false }, changes: [] }, cloud).change, { kind: "unavailable", reason: "switchedOff" });
  assert.deepEqual(listedChange({ shown: true, settings: { visible: true }, changes: [] }, cloud).change, { kind: "unavailable", reason: "none" });
  // Another agent's slot, or an older run's, isn't this lane's change.
  const slot = { agent: null, run: RUN, state: "available", files: 2, additions: 9, deletions: 3 };
  assert.deepEqual(listedChange({ shown: true, changes: [{ ...slot, agent: AGENT }] }, cloud).change, { kind: "unavailable", reason: "none" });
  assert.deepEqual(listedChange({ shown: true, changes: [{ ...slot, run: WORK }] }, cloud).change, { kind: "unavailable", reason: "none" });
  assert.deepEqual(listedChange({ shown: true, changes: [slot] }, cloud), { change: { kind: "loading" }, read: true });
  assert.deepEqual(listedChange({ shown: true, changes: [{ ...slot, agent: AGENT }] }, { run: RUN, agent: AGENT }).read, true);
  for (const [fields, reason] of [
    [{ state: "updating", reason: null }, "updating"], [{ state: "unavailable", reason: "expired" }, "expired"],
    [{ state: "unavailable", reason: "not_sent" }, "notSent"], [{ state: "unavailable", reason: "too_large" }, "tooLarge"],
    [{ state: "unavailable", reason: "failed" }, "other"],
  ] as const) {
    assert.deepEqual(listedChange({ shown: true, changes: [{ ...slot, ...fields }] }, cloud).change,
      { kind: "unavailable", reason, counts: { files: 2, added: 9, removed: 3 } });
  }

  const diff = "--- a/src/retry.ts\n+++ b/src/retry.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const read = readChange({ shown: true, visible: true, change: { run: RUN, state: "available", hidden: 1, content: [
    { path: "src/retry.ts", change: "modified", additions: 1, deletions: 1, diff },
    { path: "config/.env", change: "modified", additions: 1, deletions: 0, omitted: "sensitive" },
    { path: "../escape.ts", change: "modified", additions: 1, deletions: 0, diff },
    { path: "/abs.ts", change: "created", additions: 1, deletions: 0, diff },
    { path: "odd.ts", change: "copied", additions: 1, deletions: 0, diff },
  ] } }, cloud);
  assert.deepEqual(read, { kind: "shown", hidden: 1, files: [
    { path: "src/retry.ts", change: "modified", from: null, added: 1, removed: 1, diff },
    { path: "config/.env", change: "modified", from: null, added: 1, removed: 0, omitted: "sensitive" },
  ] });
  assert.deepEqual(readChange({ shown: true, visible: false, change: null }, cloud), { kind: "unavailable", reason: "switchedOff" });
  assert.deepEqual(readChange({ shown: true, visible: true, change: null }, cloud), { kind: "unavailable", reason: "none" });
});

test("the pull request comes from the delivery, and only a canonical GitHub link is offered as one", () => {
  assert.deepEqual(deliveredPullRequest({ review: { delivery: { prNumber: 42, prURL: "https://github.com/acme/web/pull/42" } } }),
    { number: 42, url: "https://github.com/acme/web/pull/42" });
  assert.equal(deliveredPullRequest({ review: { delivery: { pushed: true, prNumber: null } } }), "pending");
  assert.equal(deliveredPullRequest({ review: { delivery: null } }), "pending");
  assert.equal(deliveredPullRequest({ review: { delivery: { pullRequestFailure: "github_unavailable" } } }), "failed");
  assert.equal(isPullRequestLink("https://github.com/acme-org/desktop.v1_ui/pull/42"), true);
  for (const bad of ["http://github.com/a/b/pull/1", "https://github.com.example.test/a/b/pull/1", "https://github.com/a/b/pull/1?x=1",
    "https://github.com/a/b/pull/0", "https://github.com/a/../pull/1", "https://github.com/a/b/issues/1", "https://ghe.acme.test/a/b/pull/3"]) {
    assert.equal(isPullRequestLink(bad), false, bad);
  }
});

// Timers run only when the test fires them, except once `now` is set: then at once (the pull request's waits).
function timers() {
  const queue: (() => void)[] = [];
  const control = { now: false, queue };
  const schedule = (fn: () => void) => {
    if (control.now) queueMicrotask(fn);
    else queue.push(fn);
    return 0 as unknown as ReturnType<typeof setTimeout>;
  };
  return { control, watchTimers: { visibilityTarget: visible, schedule, cancel: () => {} } };
}

function ports(sharing: Ports["sharing"], watchTimers: Ports["watchTimers"]): Ports {
  let seq = 1;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [],
    workList: async () => ({ work: [] }),
    sharing,
    watchTimers,
    planRequest: async () => { throw new Error("not used"); },
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `aaaaaaaa-aaaa-4aaa-8aaa-${String(seq++).padStart(12, "0")}`,
    now: () => 10_000,
  };
}

test("the store reads a held lane's change once, publishes it, and looks for its pull request a bounded number of times", async () => {
  let current: Record<string, unknown> = ready;
  let reviewReads = 0;
  const sent: [string, Record<string, unknown>][] = [];
  const sharing: Ports["sharing"] = async (action, body) => {
    sent.push([action, body]);
    switch (action) {
      case "teamProjects": return { projects: [{ share: SHARE, project: PROJECT, name: "acme-web", teamTitle: "Acme", role: "editor" }] };
      case "cloudProjectRead": return { project: { id: PROJECT, share: SHARE, projectID: PROJECT, name: "acme-web", enabled: true, available: true } };
      case "workCreate": return { work: { id: body.work, share: SHARE, project: PROJECT, state: "ready", schema: 1, revision: 1 } };
      case "cloudRunStart": return { run: { ...run({ step: "editing", revision: 1 }), work: body.work } };
      case "runSnapshot": return { runs: [{ ...current, work: body.work }] };
      case "runEvents": return { events: [], trace: { entries: [] } };
      case "runQuestionsRead": return { questions: { questions: [] } };
      case "steerSnapshot": return { steering: { work: body.work, workRevision: 1, authority: { canPropose: true, canDecide: true }, instructions: [] } };
      case "agentChangeList": return { shown: true, settings: { visible: true }, changes: [{ agent: null, run: RUN, state: "available", files: 1, additions: 1, deletions: 1 }] };
      case "agentChangeRead": return { shown: true, visible: true, change: { run: RUN, state: "available", hidden: 0,
        content: [{ path: "src/retry.ts", change: "modified", additions: 1, deletions: 1, diff: "@@ -1 +1 @@\n-a\n+b\n" }] } };
      case "cloudRunPublish":
        current = held({ requested: true, started: true, review: none }, { revision: 4 });
        return { run: { ...current, work: sent.find(([name]) => name === "workCreate")?.[1].work }, publishRequested: true };
      case "reviewRead": reviewReads++; return { review: { delivery: { pushed: true, prNumber: null } } };
      default: throw new Error(`unexpected ${action}`);
    }
  };
  const clock = timers();
  const store = createStore(ports(sharing, clock.watchTimers));
  await store.load();
  const link = store.get().teamProjects[0]!;
  assert.equal(await store.startCloud(link, "Fix retries", { model: "claude-sonnet-5-5", cap: "200", plan: false }), null);
  const id = store.get().order[0]!;
  const thread = store.get().requests[id]!.followed!;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(store.get().threads[thread]?.task?.attention, "readyToPublish");

  await store.review(id);
  assert.deepEqual(store.get().view, { kind: "thread", id, review: true });
  await store.loadCloudChange(thread);
  assert.deepEqual(sent.filter(([action]) => action.startsWith("agentChange")).map(([action, body]) => [action, body]),
    [["agentChangeList", { work: thread }], ["agentChangeRead", { work: thread }]]);
  const change = store.get().cloudChanges[thread]!.change;
  assert.equal(change.kind === "shown" && change.files[0]?.path, "src/retry.ts");

  assert.equal(await store.publishCloud(thread), true);
  assert.equal(sent.filter(([action]) => action === "cloudRunPublish").length, 1);
  assert.equal(store.get().threads[thread]?.task?.attention, "publishing");

  // The host publishes and the run ends: the watcher's next read sees it.
  current = { ...run({ state: "finished", result: "accepted", revision: 5 }), publish: { requested: true, started: true, review: none } };
  for (const fire of clock.control.queue.splice(0)) fire();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cloudReviewState(store.get().threads[thread]!).kind, "published");
  // The pull request is looked for a bounded number of times, then Review says it isn't open yet.
  clock.control.now = true;
  await store.followPullRequest(thread, 3);
  assert.equal(reviewReads, 3);
  assert.equal(store.get().cloudDeliveries[thread], "pending");
  assert.deepEqual(sent.find(([action]) => action === "reviewRead")?.[1], { work: thread });
});
