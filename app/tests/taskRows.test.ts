import assert from "node:assert/strict";
import { test } from "node:test";

import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread, type Thread } from "../src/model/thread.ts";
import type { WorkItem } from "../src/model/work.ts";
import { filterTasks, pullRequestRows, requestRows, taskProjects } from "../src/ui/taskRows.ts";

const T = (n: number) => `0000000${n}-1111-4111-8111-111111111111`;
const R = (n: number) => `0000000${n}-2222-4222-8222-222222222222`;
const W = (n: number) => `0000000${n}-3333-4333-8333-333333333333`;
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const at = (hour: number) => new Date(2026, 11, 19, hour).getTime();

function task(status: string, files = 2) {
  return { task: "k", title: null, state: status, status, attention: null, isDraft: false, failure: null, files, added: 1, removed: 0, model: "claude-sonnet-5-5", plan: null };
}

function lane(n: number, name: string, extra: Partial<Lane> = {}, thread: Partial<Thread> = {}): Lane {
  return {
    id: name.toLowerCase(), threadId: T(n), name, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true, thread: { ...newThread(T(n), "p1", "acme-web", "Do it", at(9)), task: task("complete"), ...thread }, ...extra,
  };
}

function request(n: number, title: string, updated: number, lanes: Lane[], extra: Partial<Request> = {}): Request {
  return { ...newRequest(R(n), "p1", "acme-web", title, at(8)), title, phase: "active", updatedAt: updated, lanes, ...extra };
}

function work(n: number, title: string, state: string, extra: Partial<WorkItem> = {}): WorkItem {
  return { id: W(n), share: "s1", title, state, projectName: "acme-api", teamTitle: "Acme", updatedAt: new Date(at(7)).toISOString(), ...extra };
}

test("pull requests come from published requests, cloud lanes with one, and the team's published work", () => {
  const published = request(1, "Partial refunds", at(12), [lane(1, "Claude")], {
    publication: { title: "Partial refunds", body: "", draft: false, status: "published", requiredChecks: ["build", "test"],
      pullRequest: { number: 128, url: "https://github.com/acme/web/pull/128", branch: "vixentio/partial-refunds-1a2b" } },
  });
  const draft = request(2, "Date picker focus", at(10), [lane(2, "Claude")], {
    publication: { title: "Date picker focus", body: "", draft: true, status: "published", requiredChecks: [],
      pullRequest: { number: 131, url: "https://github.com/acme/web/pull/131", branch: "vixentio/date-picker-3c4d" } },
  });
  const cloud = request(3, "Billing retries", at(11), [
    lane(3, "API", {}, { cloud: { pullRequest: { number: 77, url: "https://github.com/acme/api/pull/77" } } as Thread["cloud"] }),
  ], { cloud: { share: "s1", teamTitle: "Acme", plan: false, work: W(9) } });
  const unpublished = request(4, "Not yet", at(13), [lane(4, "Claude")]);
  const delivered = work(1, "Billing emails show the plan", "delivered");
  const running = work(2, "Rotate the cookie secret", "in_progress");
  const mirrored = work(9, "Billing retries", "delivered");

  const rows = pullRequestRows([published, draft, cloud, unpublished], [delivered, running, mirrored]);
  assert.deepEqual(rows.map((r) => [r.number, r.title, r.state.word]), [
    [128, "Partial refunds", "Published"],
    [77, "Billing retries", "Published"],
    [131, "Date picker focus", "Published as draft"],
    [null, "Billing emails show the plan", "Published"],
  ]);
  assert.deepEqual(rows.map((r) => r.checks), ["2 required", null, "None required", null]);
  assert.equal(rows[0]!.checksTitle, "Required before merging: build, test");
  assert.equal(rows[0]!.branch, "vixentio/partial-refunds-1a2b");
  assert.equal(rows[0]!.project, "acme-web");
  assert.equal(rows[1]!.where, "Acme");
  // A pull request with a checked address opens its page in Vix Code, with the request it came from.
  assert.deepEqual(rows[0]!.open, { kind: "pull", url: rows[0]!.url, request: R(1) });
  assert.deepEqual(rows[3]!.open, { kind: "work", item: delivered });
  assert.equal(rows[3]!.where, "Acme");
});

test("requests list this computer's and the team's (those not here), newest first, with who asked", () => {
  const old = request(1, "Keyboard focus", at(9), [lane(1, "Claude", {}, { updatedAt: at(14) })]);
  const plan = request(2, "Partial refunds", at(12), [
    lane(2, "API", { agent: "claude" }), lane(3, "Tests", { agent: "codex" }, { agent: "codex" }), lane(4, "Dialog", { agent: "claude" }),
  ]);
  const shared = request(5, "Chart tokens", at(11), [lane(5, "Claude")], {
    localTeam: { share: "s1", project: "p9", teamTitle: "Acme", name: "acme-web", status: "shared" },
  });
  const mine = work(1, "Rate limit the export endpoint", "needs_input", { createdBy: ME, createdByName: "Ada" });
  const theirs = work(2, "Rotate the cookie secret", "in_progress", { createdBy: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", createdByName: "Jun Ortiz", updatedAt: new Date(at(8)).toISOString() });
  const here = work(5, "Chart tokens", "in_progress");
  here.id = R(5);
  here.share = "s1";

  const rows = requestRows([old, plan, shared], [mine, theirs, here], ME);
  assert.deepEqual(rows.map((r) => r.title), ["Keyboard focus", "Partial refunds", "Chart tokens", "Rotate the cookie secret", "Rate limit the export endpoint"]);
  assert.equal(rows[0]!.updatedAt, at(14), "a lane's newer change counts as the request's");
  assert.deepEqual(rows[1]!.agents, ["claude", "codex"]);
  assert.equal(rows[2]!.where, "Acme");
  assert.equal(rows[3]!.by, "Jun Ortiz");
  assert.equal(rows[4]!.by, "You");
  assert.equal(rows[4]!.state.word, "Needs you");
  assert.equal(rows[3]!.number, null);
});

test("a search matches titles, projects and branches; filters keep a state and a project", () => {
  const a = request(1, "Partial refunds for EU orders", at(12), [lane(1, "Claude")]);
  const b = request(2, "Date picker focus", at(11), [lane(2, "Claude", {}, { task: task("failed") })]);
  const c = work(1, "Rotate the cookie secret", "in_progress");
  const rows = requestRows([a, b], [c], ME);

  assert.deepEqual(filterTasks(rows, { query: "  refunds ", state: "all", project: null }).map((r) => r.title), ["Partial refunds for EU orders"]);
  assert.deepEqual(filterTasks(rows, { query: "ACME-API", state: "all", project: null }).map((r) => r.title), ["Rotate the cookie secret"]);
  assert.deepEqual(filterTasks(rows, { query: "", state: "needs-you", project: null }).map((r) => r.title), ["Date picker focus"]);
  assert.deepEqual(filterTasks(rows, { query: "", state: "running", project: null }).map((r) => r.title), ["Rotate the cookie secret"]);
  assert.deepEqual(filterTasks(rows, { query: "", state: "done", project: null }).map((r) => r.title), ["Partial refunds for EU orders"]);
  assert.deepEqual(filterTasks(rows, { query: "", state: "all", project: "acme-web" }).map((r) => r.title), ["Partial refunds for EU orders", "Date picker focus"]);
  assert.deepEqual(taskProjects(rows), ["acme-api", "acme-web"]);
});

test("live status replaces the publication snapshot, filters attention and targets only a steerable lane for that pull", () => {
  const url = "https://github.com/acme/web/pull/7";
  const pullRequest = { url, number: 7, branch: "work" };
  const published = request(1, "Web", at(10), [lane(1, "Web", {}, { task: task("needsReview") })], {
    publication: { title: "Web", body: "", status: "published", draft: false, pullRequest },
  });
  const live = { [url]: { state: "open" as const, conflicts: false, review: "waiting" as const, passing: 1, running: 0,
    skipped: 0, unknown: false, failures: [{ name: "Build", url: null }] } };
  const row = pullRequestRows([published], [], null, live)[0]!;
  assert.equal(row.url, url);
  assert.equal(row.state.word, "Open");
  assert.equal(row.steer, undefined, "the store blocks ordinary steers after Publish");
  assert.equal(filterTasks([row], { state: "needs-you", project: null, query: "" }).length, 1);
  const cloud: NonNullable<Thread["cloud"]> = {
    pullRequest, ended: false, work: W(2), run: "run", agent: null, backend: "claude_code", mode: "auto",
    capMilli: null, costMilli: null, revision: 1, after: 0, trace: 0, questions: [],
    steering: { canPropose: true, canDecide: false, driver: null, driverName: "", workRevision: 1, instructions: [] },
  };
  const other = request(2, "Cloud", at(11), [lane(2, "Other"), lane(3, "Cloud", {}, { cloud })]);
  assert.equal(pullRequestRows([other], [], null, live)[0]?.steer, T(3));
  cloud.ended = true;
  assert.equal(pullRequestRows([other], [], null, live)[0]?.steer, undefined);
  published.lanes[0]!.thread!.task = { ...task("stopped"), state: "interrupted" };
  assert.equal(pullRequestRows([published], [], null, live)[0]?.steer, T(1));
  pullRequest.url = "http://example.org/a/b/pull/7";
  assert.equal(pullRequestRows([published], [work(1, "Done", "delivered")]).some(row => row.url), false);
});

test("a stopped local lane cannot receive a cloud pull request's failure", () => {
  const url = "https://github.com/acme/api/pull/12";
  const cloud = { pullRequest: { number: 12, url }, ended: true } as Thread["cloud"];
  const local = lane(1, "Local", {}, { task: { ...task("stopped"), state: "interrupted" } });
  const mixed = request(1, "API", at(12), [local, lane(2, "Cloud", {}, { cloud })]);
  const row = pullRequestRows([mixed], [], null, {
    [url]: { state: "open", review: "waiting", conflicts: false, running: 0, passing: 0, unknown: false,
      skipped: 0, failures: [{ name: "Test", url: null }] },
  })[0]!;
  assert.equal(row.steer, undefined);
});
