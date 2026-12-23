import assert from "node:assert/strict";
import { test } from "node:test";

import { addNote, linkRequest, newGoal, setTaskState, addTask, skipFinding, type Goal } from "../src/model/goals.ts";
import type { PullStatus } from "../src/model/pullStatus.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";
import type { WorkItem } from "../src/model/work.ts";
import { createStore, type Ports, type State } from "../src/store.ts";
import { goalFindings, goalOverlaps, goalPulls, goalRows, goalWaits } from "../src/ui/goalRows.ts";

const id = (kind: number, n: number) => `${String(n).padStart(8, "0")}-${String(kind).repeat(4)}-4111-8111-111111111111`;
const task = (status: string, more = {}) => ({ task: "k", title: null, state: status, status, attention: null, isDraft: false, failure: null, files: 2, added: 1, removed: 0, model: null, plan: null, ...more });
const lane = (n: number, status: string, written: string[] = [], items: object[] = []) => ({
  id: `l${n}`, threadId: id(1, n), name: `Agent ${n}`, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
  thread: { ...newThread(id(1, n), "p1", "billing", "Do it", n), task: task(status), written, items },
}) as unknown as Lane;
const request = (n: number, lanes: Lane[], change: Partial<Request> = {}): Request =>
  ({ ...newRequest(id(2, n), "p1", "billing", `Request ${n}`, n), title: `Request ${n}`, phase: "active", updatedAt: n, lanes, ...change });
const item = (n: number, state: string, more: Partial<WorkItem> = {}): WorkItem =>
  ({ id: id(3, n), share: "s1", title: `Work ${n}`, state, projectName: "billing", teamTitle: "Acme", updatedAt: "2026-12-20T10:00:00Z", ...more });
const URL = "https://github.com/acme/billing/pull/";
const published = (n: number) => request(n, [lane(n, "complete")], { publication: { title: "", body: "", draft: false, status: "published", pullRequest: { number: n, url: URL + n, branch: "b" } } as Request["publication"] });
const pull = (state: PullStatus["state"], more: Partial<PullStatus> = {}): PullStatus => ({ state, review: "waiting", conflicts: false, passing: 1, running: 0, skipped: 0, unknown: false, failures: [], ...more });

function setup(requests: Request[], work: WorkItem[] = [], change: Partial<State> = {}) {
  const base = createStore({} as Ports).get();
  const state: State = { ...base, projects: [{ id: "p1", name: "billing", root: "/b" }], account: { signedIn: true, userId: "me", email: "a@example.test" } as State["account"],
    requests: Object.fromEntries(requests.map((each) => [each.id, each])), order: requests.map((each) => each.id), work: { ...base.work, items: work }, ...change };
  let goal: Goal = newGoal(id(9, 1), { name: "Move billing", outcome: "", due: null, project: "p1" }, 1)!;
  let n = 0;
  for (const each of requests) goal = linkRequest(goal, [], { id: each.id, share: null, title: each.title }, id(8, ++n));
  for (const each of work) goal = linkRequest(goal, [], { id: each.id, share: each.share, title: each.title }, id(8, ++n));
  return { state, goal };
}
const read = (goal: Goal, state: State, statuses: Record<string, PullStatus> = {}) => {
  const pulls = goalPulls(goal, state, statuses), rows = goalRows(goal, state, pulls);
  return { pulls, rows, waits: goalWaits(goal, state, rows, pulls) };
};

test("a task's state is its request's: here, a teammate's, published, missing, or set by hand", () => {
  const asks = request(3, [lane(3, "applying")]);
  asks.lanes[0]!.thread!.task = task("applying", { attention: "permission" }) as never;
  let { state, goal } = setup([request(1, [lane(1, "applying")]), request(2, [lane(2, "needsReview")]), asks, published(4), request(5, [lane(5, "stopped")], { phase: "cancelled" })],
    [item(1, "ready"), item(2, "in_progress"), item(3, "needs_input")]);
  goal = addTask(linkRequest(goal, [], { id: id(2, 99), share: null, title: "Gone" }, id(8, 50)), id(8, 51), "Later");
  const { rows } = read(goal, state, { [URL + 4]: pull("merged") });
  assert.deepEqual(rows.map((row) => row.state), ["working", "review", "working", "done", "todo", "todo", "working", "working", "todo", "todo"]);
  assert.deepEqual([rows[3]!.word?.word, rows[3]!.pull?.number, rows[3]!.checks?.word], ["Merged", 4, "Checks passing (1)"]);
  assert.equal(rows[8]!.missing, true);
  assert.equal(rows[9]!.word, null);
  goal = setTaskState(goal, goal.tasks[0]!.id, "done");
  const row = read(goal, state).rows[0]!;
  assert.deepEqual([row.state, row.byHand], ["done", true]);
  assert.notEqual(row.word?.word, "Done", "the request still says what it does");
});

test("Waiting on names the person only when something names them, the person's own first", () => {
  const { state, goal } = setup([request(1, [lane(1, "needsReview")]), request(2, [lane(2, "applying")])], [
    item(1, "needs_input"), item(2, "changes_requested", { nextActionOwner: "Jun", nextActionOwnerId: "jun", nextAction: "Answer the review" }), item(3, "in_progress"), item(4, "ready"),
  ]);
  state.computers = { ...state.computers, requests: { [id(3, 4)]: { list: [{ id: "a", work: id(3, 4), label: "Lee’s Mac", person: "Lee", own: false, status: "queued" } as never], failure: null, busy: false, problem: null } } };
  const { waits } = read(goal, state);
  assert.deepEqual(waits.map((wait) => [wait.who, wait.title, wait.action, wait.asked]), [
    ["You", "Request 1", "Review", "Finished: 2 files to review"],
    [null, "Work 1", "Assign", "The agent asked something"],
    ["Jun", "Work 2", "Open", "Answer the review"],
    ["Lee", "Work 4", "Open", "Lee’s Mac hasn’t accepted it yet"],
  ]);
  assert.ok(waits.every((wait) => wait.does));
});

test("a finished change whose next step was given to a teammate waits on them", () => {
  const mine = request(1, [lane(1, "needsReview")], { localTeam: { share: "s1", project: "x", teamTitle: "Acme", name: "billing", status: "shared" } });
  const { state, goal } = setup([mine]);
  state.work = { ...state.work, items: [{ ...item(1, "needs_review"), id: mine.id, nextActionOwner: "Jun", nextActionOwnerId: "jun" }] };
  assert.deepEqual(read(goal, state).waits.map((wait) => wait.who), ["Jun"]);
});

test("a pull request waits on you when it's stuck, on a reviewer when GitHub waits for one", () => {
  const { state, goal } = setup([published(1), published(2), published(3)]);
  const { waits } = read(goal, state, { [URL + 1]: pull("open"), [URL + 2]: pull("open", { failures: [{ name: "test", url: null }] }), [URL + 3]: pull("merged") });
  assert.deepEqual(waits.map((wait) => [wait.who, wait.asked]), [["You", "Pull request #2: checks failing (1)"], ["A reviewer", "Pull request #1 waits for a review on GitHub"]]);
});

test("nothing of another goal or request shows here", () => {
  const { state, goal } = setup([request(1, [lane(1, "needsReview")])]);
  assert.deepEqual(read({ ...goal, tasks: [] }, state).waits, []);
});

test("a finished request's last words are offered once, a working one's never", () => {
  const said = [{ kind: "agent", id: "a1", text: "First" }, { kind: "agent", id: "a2", text: "The old client also signs refunds." }];
  const { state, goal } = setup([request(1, [lane(1, "complete", [], said)]), request(2, [lane(2, "applying", [], said)])]);
  const offers = goalFindings(goal, state.requests);
  assert.deepEqual(offers.map((offer) => [offer.title, offer.item, offer.text]), [["Request 1", "a2", "The old client also signs refunds."]]);
  assert.deepEqual(goalFindings(skipFinding(goal, id(2, 1), "a2"), state.requests), []);
  const kept = addNote(goal, { id: id(7, 1), title: "", text: "x", kind: "finding", include: true, from: { request: id(2, 1), item: "a2" }, at: 1 });
  assert.deepEqual(goalFindings(kept, state.requests), []);
});

test("files two of the goal's lanes change are said once per pair", () => {
  const { state, goal } = setup([request(1, [lane(1, "applying", ["src/a.ts", "src/b.ts"])]), request(2, [lane(2, "applying", ["src/a.ts"])]), request(3, [lane(3, "applying", ["src/c.ts"])])]);
  const lines = goalOverlaps(goal, state.requests);
  assert.equal(lines.length, 1);
  assert.match(lines[0]!.words, /“Request 1” and “Request 2”/);
  assert.match(lines[0]!.paths, /src\/a\.ts/);
});
