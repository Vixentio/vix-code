import assert from "node:assert/strict";
import { test } from "node:test";

import { filesWords, laneOverlaps, requestOverlaps, runOverlaps, teamLines, unseen } from "../src/model/overlaps.ts";
import type { Request } from "../src/model/request.ts";
import { newThread, type Thread } from "../src/model/thread.ts";
import { cloudThread } from "../src/model/cloudWatch.ts";
import { createStore, type Ports } from "../src/store.ts";

const T = (n: number) => `1111111${n}-1111-4111-8111-111111111111`;
const W = (n: number) => `2222222${n}-2222-4222-8222-222222222222`;
const task = (status: string, files = 1) => ({ task: "k", title: null, state: "executing", status, attention: null, isDraft: false, failure: null, files, added: 1, removed: 0, model: null, plan: null });
const lane = (n: number, written: string[], change: Partial<Thread> = {}, more: object = {}) => ({
  id: `l${n}`, threadId: T(n), name: `Agent ${n}`, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [] as string[], areas: [], started: true,
  thread: { ...newThread(T(n), "p1", "Shop", "Fix it", 1), written, task: task("applying"), ...change } as Thread, ...more,
});
const request = (id: string, lanes: ReturnType<typeof lane>[], change: Partial<Request> = {}) => ({
  id, projectId: "p1", projectName: "Shop", instruction: id, title: id, createdAt: 1, updatedAt: 1, phase: "active", mode: "auto", followed: null,
  handoffs: [], interactionId: null, proposal: null, planError: null, lanes, ...change,
}) as unknown as Request;
const of = (...requests: Request[]) => Object.fromEntries(requests.map((r) => [r.id, r]));
const title = (r: Request) => r.title;

test("two lanes writing one file say so on both, naming the file and the other", () => {
  const all = of(request("Charts", [lane(1, ["src/a.ts", "src/b.ts"])]), request("Login", [lane(2, ["src/b.ts", "src/c.ts"])]));
  const [first] = laneOverlaps(all, T(1), title);
  assert.deepEqual({ who: first!.who, verb: first!.verb, paths: first!.paths, open: first!.open },
    { who: "“Login”", verb: "is also changing", paths: ["src/b.ts"], open: { kind: "lane", request: "Login", thread: T(2) } });
  const [second] = laneOverlaps(all, T(2), title);
  assert.equal(second!.who, "“Charts”");
  assert.deepEqual(second!.keys, first!.keys, "closed on one, it's closed on the other");
});

test("a finished lane still counts while its change waits, and only while the other works", () => {
  const waits = request("Charts", [lane(1, ["src/a.ts"], { task: task("needsReview") })]);
  const works = request("Login", [lane(2, ["src/a.ts"])]);
  assert.equal(laneOverlaps(of(waits, works), T(2), title)[0]!.verb, "already changed");
  const quiet = request("Login", [lane(2, ["src/a.ts"], { task: task("needsReview") })]);
  assert.deepEqual(laneOverlaps(of(waits, quiet), T(1), title), []);
  for (const done of [
    request("Charts", [lane(1, ["src/a.ts"], { task: task("complete") })]),
    request("Charts", [lane(1, ["src/a.ts"], { task: task("needsReview", 0) })]),
    request("Charts", [lane(1, ["src/a.ts"], {}, { gone: "copy" })]),
    request("Charts", [lane(1, ["src/a.ts"])], { archived: { at: 1, lanes: {} } } as unknown as Partial<Request>),
    request("Charts", [lane(1, ["src/a.ts"], { task: task("needsReview") })], { publication: { pullRequest: { number: 4, url: "" } } } as unknown as Partial<Request>),
    request("Charts", [lane(1, ["src/a.ts"])], { projectId: "p2" }),
  ]) assert.deepEqual(laneOverlaps(of(done, works), T(2), title), []);
});

test("lanes that share files by design stay quiet: a race, a lane after another, a fork", () => {
  const both = [lane(1, ["src/a.ts"]), lane(2, ["src/a.ts"])];
  assert.equal(laneOverlaps(of(request("Plan", both)), T(1), title)[0]!.who, "Agent 2", "a plan's own agents are named");
  assert.deepEqual(laneOverlaps(of(request("Race", both, { race: { lanes: 2 } })), T(1), title), []);
  const chain = [lane(1, ["src/a.ts"]), lane(2, [], {}, { dependsOnLaneIds: ["l1"] }), lane(3, ["src/a.ts"], {}, { dependsOnLaneIds: ["l2"] })];
  assert.deepEqual(laneOverlaps(of(request("Plan", chain)), T(3), title), []);
  const fork = request("Fork", [lane(2, ["src/a.ts"])], { forkedFrom: { thread: T(1) } } as unknown as Partial<Request>);
  assert.deepEqual(laneOverlaps(of(request("Charts", [lane(1, ["src/a.ts"])]), fork), T(1), title), []);
});

const other = { run: W(8), work: W(1), workTitle: "Tooltip on the chart", person: W(5), personName: "Jun Ortiz", hostKind: "mac", kinds: ["files"], files: 2, paths: ["src/a.ts"] };

test("the server's overlaps are read as it sends them, files only", () => {
  assert.deepEqual(runOverlaps({ overlaps: [other] }), [{ work: W(1), title: "Tooltip on the chart", person: "Jun Ortiz", personId: W(5), files: 2, paths: ["src/a.ts"], pull: null }]);
  assert.deepEqual(runOverlaps({ overlaps: [{ ...other, kinds: ["branch"] }, { ...other, work: "x" }, { ...other, files: 0 }, null] }), []);
  assert.deepEqual(runOverlaps({ overlaps: [{ ...other, paths: ["/etc/passwd", 3], pullRequest: { number: 41 } }] })[0], { ...runOverlaps({ overlaps: [other] })[0], paths: [], pull: 41 });
  assert.deepEqual(runOverlaps({}), []);
  assert.deepEqual(requestOverlaps({ runs: [{ overlaps: [{ ...other, files: 1 }] }, { overlaps: [other] }] }).map((o) => o.files), [2], "each other request once");
});

test("a teammate's run is named, with the file only where the person may read it", () => {
  const [found] = runOverlaps({ overlaps: [other] });
  const [line] = teamLines([found!], T(1), null, null);
  assert.equal(line!.who, "Jun’s agent");
  assert.deepEqual(filesWords(line!), { path: "src/a.ts", rest: " and 1 other file" });
  assert.equal(teamLines([{ ...found!, pull: 41 }], T(1), null, null)[0]!.who, "Jun’s pull request #41");
  assert.equal(teamLines([found!], T(1), W(5), null)[0]!.who, "Your other request’s agent");
  assert.deepEqual(filesWords(teamLines([{ ...found!, paths: [], person: "" }], T(1), null, null)[0]!), { path: null, rest: "2 of the files this agent changed" });
  assert.deepEqual(teamLines([found!], T(1), null, ["src/z.ts"]), [], "another agent of the request changed it");
  assert.equal(teamLines([found!], T(1), null, ["src/a.ts"]).length, 1);
});

test("a closed line stays closed until the lanes share another file", () => {
  const all = of(request("Charts", [lane(1, ["src/a.ts"])]), request("Login", [lane(2, ["src/a.ts"])]));
  const lines = laneOverlaps(all, T(1), title);
  const seen = Object.fromEntries(lines[0]!.keys.map((key) => [key, true as const]));
  assert.deepEqual(unseen(lines, seen), []);
  all.Charts!.lanes[0]!.thread!.written = ["src/a.ts", "src/b.ts"];
  all.Login!.lanes[0]!.thread!.written = ["src/a.ts", "src/b.ts"];
  assert.equal(unseen(laneOverlaps(all, T(1), title), seen).length, 1);
});

test("a cloud lane keeps its run's overlaps while it runs", () => {
  const run = { id: W(9), work: W(2), revision: 1, state: "running", hostKind: "cloud", counts: {}, overlaps: [other] };
  const live = cloudThread(newThread(W(9), "p", "Shop", "x", 1), run, 2);
  assert.equal(live.cloud!.overlaps!.length, 1);
  assert.equal(cloudThread(live, { ...run, revision: 2, overlaps: [] }, 3).cloud!.overlaps, undefined);
  assert.equal(cloudThread(live, { ...run, revision: 2, state: "finished", result: "accepted" }, 3).cloud!.overlaps, undefined);
});

test("the store reads the team's overlaps of its own working shared requests with the work list", async () => {
  const asked: string[] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: W(6), email: null }), signOut: async () => {}, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "Shop", root: "/shop" }], workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "i", model: null, promptVersion: null, redactedSecrets: 0, proposal: { status: "one_agent", summary: "One.", agents: [] } }),
    sharing: async (action: string, body: Record<string, unknown>) => {
      if (action === "teamProjects") return { projects: [{ share: W(3), project: W(4), name: "Shop", teamTitle: "Acme", role: "editor", owner: "u0", ownerName: "Ada", localProjectIds: ["p1"] }] };
      if (action === "runSnapshot") { asked.push(String(body.work)); return { runs: [{ overlaps: [other] }] }; }
      return {};
    },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => crypto.randomUUID(), now: () => Date.now(),
  } as unknown as Ports);
  await store.load();
  const id = await store.startRequest({ id: "p1", name: "Shop", root: "/shop" }, "Fix it", "auto");
  const thread = store.get().requests[id]!.lanes[0]!.threadId;
  store.notification("thread.team", { thread, kind: "shared" });
  store.notification("thread.task", { thread, task: "k", state: "executing", status: "applying", files: 1 });
  asked.length = 0;
  await store.loadWork();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual([...new Set(asked)], [id]);
  assert.equal(store.get().overlaps.team[id]!.length, 1);
  store.closeOverlap(["a", "b"]);
  assert.deepEqual(store.get().overlaps.seen, { a: true, b: true });
  // It ended: nothing more is read, and nothing is said.
  store.notification("thread.task", { thread, task: "k", state: "done", status: "needsReview", files: 1 });
  asked.length = 0;
  await store.loadWork();
  await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(asked, []);
  assert.equal(store.get().overlaps.team[id], undefined);
  store.dispose();
});
