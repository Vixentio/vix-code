import assert from "node:assert/strict";
import { test } from "node:test";

import { requestSignal } from "../src/attention.ts";
import { cloudHold, cloudThread, watchCloud, type VisibilityTarget } from "../src/model/cloudWatch.ts";
import { REVIEW_ON_WEB } from "../src/model/cloudWords.ts";
import { approvePlan, laneStateWord, needsYouItems, newRequest, summariseRequest, updateLaneThread, withPlanProposal } from "../src/model/request.ts";
import { isRunning, newThread, type Thread } from "../src/model/thread.ts";
import { inboxItems, laneClock, laneFacts } from "../src/ui/selectors.ts";

const WORK = "33333333-3333-4333-8333-333333333333";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const RUN = "55555555-5555-4555-8555-555555555555";
const QUESTION = "66666666-6666-4666-8666-666666666666";

const boardNeeded = { required: true, reason: "review_board_needed" };
function run(fields: Record<string, unknown> = {}) {
  return { id: RUN, work: WORK, hostKind: "cloud", runner: null, backend: "claude-code", state: "running", revision: 3, ...fields };
}
const held = run({ step: "awaiting_approval", publish: { started: false, requested: false, review: boardNeeded } });

function single(thread: Thread) {
  const request = newRequest(thread.id, thread.projectId, thread.projectName, thread.instruction, 0);
  const proposal = { status: "one_agent" as const, readOnly: false, title: "", summary: "" };
  return updateLaneThread(approvePlan(withPlanProposal(request, proposal, null, 1), [thread.id], 2), thread);
}

function inbox(requests: Record<string, ReturnType<typeof single>>) {
  return inboxItems({
    order: Object.keys(requests), requests, projects: [],
    environments: { lanes: {}, prompts: [] },
    host: { live: { incoming: [], tasks: [], questions: [] } },
    moves: { asks: [] },
  } as unknown as Parameters<typeof inboxItems>[0]);
}

test("a held result is told apart from other holds, from publishing and from work", () => {
  assert.equal(cloudHold(held), "reviewOnWeb");
  // Waiting for a teammate's review, or for Publish, which Vix Code doesn't send.
  assert.equal(cloudHold(run({ step: "awaiting_approval", publish: { started: false, review: { required: true, reason: null } } })), "publishOnWeb");
  assert.equal(cloudHold(run({ step: "awaiting_approval", publish: { started: false, review: { required: false, reason: "no_reviewers" } } })), "publishOnWeb");
  // An older server without the publish projection: still held, never a spinner.
  assert.equal(cloudHold(run({ step: "awaiting_approval" })), "publishOnWeb");
  // Released with no review needed: the host publishes and the run ends.
  assert.equal(cloudHold(run({ step: "awaiting_approval", publish: { started: true, review: { required: false, reason: "review_off" } } })), "publishing");
  // An integration's Publish is released at once, but its host's gate holds without a Board.
  assert.equal(cloudHold(run({ step: "awaiting_approval", publish: { started: true, review: boardNeeded } })), "reviewOnWeb");
  // Released with a review still required: the host's gate holds, so it isn't publishing yet.
  assert.equal(cloudHold(run({ step: "awaiting_approval", publish: { started: true, review: { required: true, reason: null } } })), "publishOnWeb");
  // The agent still works: no hold, whatever the review will say.
  assert.equal(cloudHold(run({ step: "editing", publish: { started: false, review: boardNeeded } })), null);
  assert.equal(cloudHold(run({ state: "finished", step: "awaiting_approval", publish: { review: boardNeeded } })), null);
  assert.equal(cloudHold(null), null);
});

test("a run held for the team's review shows no clock or spinner, says where the review is asked for, and counts once", () => {
  const working = cloudThread(newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000), run({ step: "editing", revision: 2 }), 2000);
  assert.equal(laneFacts(working).active, true);

  const thread = cloudThread(working, held, 3000);
  assert.equal(thread.task?.attention, "reviewOnWeb");
  assert.equal(thread.cloud?.ended, false, "the watch keeps reading the run so the hold is the server's answer");
  assert.equal(isRunning(thread), false);
  const facts = laneFacts(thread);
  assert.deepEqual(facts.status, { word: "Review on the web", tone: "needs-you" });
  assert.equal(facts.active, false);
  assert.equal(facts.ended, 3000);
  assert.equal(laneClock(facts), null);

  // The same snapshot read again (on focus) changes nothing and adds no second row.
  const again = cloudThread(thread, held, 4000);
  const request = single(again);
  const items = needsYouItems(request);
  assert.deepEqual(items.map((item) => item.kind), ["reviewOnWeb"]);
  const rows = inbox({ [request.id]: request });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.group, rows[0]!.action, rows[0]!.asked], ["reviews", "Open", REVIEW_ON_WEB.asked]);
  assert.deepEqual(rows[0]!.target, { kind: "request", request: request.id, thread: WORK });

  const summary = summariseRequest(request);
  assert.deepEqual(summary.state, { word: "Review on the web", tone: "needs-you" });
  assert.equal(summary.section, "needs-you");
  assert.deepEqual(laneStateWord(request.lanes[0]!, request.lanes), { word: "Review on the web", tone: "needs-you" });
  assert.equal(requestSignal(request).needsYou, true);
  assert.equal(requestSignal(request).running, false);

  // Someone asked for the review on the web and Publish went through: the row leaves, the lane publishes, then ends.
  const publishing = cloudThread(again, run({ step: "awaiting_approval", revision: 4, publish: { started: true, review: { required: false, reason: "owner_waived" } } }), 5000);
  assert.deepEqual(laneFacts(publishing).status, { word: "Publishing", tone: "running" });
  assert.deepEqual(needsYouItems(single(publishing)), []);
  const done = cloudThread(publishing, run({ state: "finished", result: "accepted", revision: 5 }), 6000);
  assert.equal(done.cloud?.ended, true);
  assert.equal(done.task?.attention, null);
});

test("other holds wait without a spinner and without a Needs you row", () => {
  const thread = cloudThread(newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000),
    run({ step: "awaiting_approval", publish: { started: false, review: { required: true, reason: null } } }), 2000);
  const facts = laneFacts(thread);
  assert.deepEqual(facts.status, { word: "Waiting on the web", tone: "waiting" });
  assert.equal(laneClock(facts), null);
  const request = single(thread);
  assert.deepEqual(needsYouItems(request), []);
  assert.deepEqual(summariseRequest(request).state, { word: "Waiting on the web", tone: "waiting" });
});

const visible: VisibilityTarget = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };

test("while the hold stands, Publish is neither offered nor sent again, and the hold is read again on focus", async () => {
  let thread: Thread = cloudThread(newThread(WORK, PROJECT, "acme-web", "Fix retries", 1000), run({ step: "editing", revision: 2 }), 1000);
  const sent: string[] = [];
  const watcher = watchCloud({
    call: async (action) => {
      sent.push(action);
      switch (action) {
        case "runSnapshot": return { runs: [held] };
        case "runEvents": return { events: [], trace: { entries: [] } };
        case "runQuestionsRead":
          return { questions: { questions: [{ id: QUESTION, run: RUN, kind: "publish", status: "open", canAnswer: true,
            answers: ["publish"], card: { summary: "Publish the change" } }] } };
        case "steerSnapshot":
          return { steering: { work: WORK, workRevision: 1, authority: { canPropose: true, canDecide: true }, instructions: [] } };
        default: throw new Error(`unexpected ${action}`);
      }
    },
    get: () => thread,
    update: (change) => { thread = change(thread); },
    now: () => 2000,
    newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
    onError: (error) => { throw error; },
    visibilityTarget: visible,
    schedule: () => 0 as unknown as ReturnType<typeof setTimeout>,
    cancel: () => {},
  });
  await watcher.refresh();
  assert.equal(thread.task?.attention, "reviewOnWeb", "a hold with the same revision still reaches the lane");
  assert.deepEqual(thread.cloud?.questions, []);
  assert.equal(thread.items.some((item) => item.kind === "question"), false);
  await assert.rejects(watcher.answer(QUESTION, "publish"), { reason: "review_board_needed" });
  assert.equal(sent.includes("runQuestionAnswer"), false);

  // Focus reads the run again: the server's answer stays the state.
  const before = sent.filter((action) => action === "runSnapshot").length;
  await watcher.refresh();
  assert.equal(sent.filter((action) => action === "runSnapshot").length, before + 1);
  assert.equal(thread.task?.attention, "reviewOnWeb");
  watcher.dispose();
});
