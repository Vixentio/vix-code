import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSaved, reconcileLane } from "../src/model/restore.ts";
import { laneStateWord, withPlanProposal, type Request } from "../src/model/request.ts";
import type { PlanProposal } from "../src/model/plan.ts";
import { isRunning, newThread, notice, type Thread } from "../src/model/thread.ts";
import { reviewable } from "../src/model/publication.ts";
import {
  archivedOf, archivedRequests, archiveRecord, archiveSummary, creationWords, DAY_MS, dependenciesOf, dependencyWords, dueCopies,
  elapsedText, laneUnread, reorderKey, moveBefore, moveRequest, pinnedFirst, removalPhrase, requestUnread, restorableLanes, runsOf, startFailed,
  startStepOf, workingLanes,
} from "../src/model/workspaces.ts";
import { laneFacts, projectRows, requestTree } from "../src/ui/selectors.ts";
import { createStore, type Ports } from "../src/store.ts";
import type { Project } from "../src/ipc.ts";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";

function thread(id: string, change: Partial<Thread> = {}): Thread {
  return { ...newThread(id, "p1", "Shop", "Fix it", 1000), ...change };
}

function request(id: string, change: Partial<Request> = {}, threads: Thread[] = [thread(T1)]): Request {
  return {
    id, projectId: "p1", projectName: "Shop", instruction: "Fix it", title: id, createdAt: 1000, updatedAt: 1000, phase: "active", mode: "auto",
    followed: null, handoffs: [], interactionId: null, proposal: null, planError: null,
    lanes: threads.map((t, i) => ({
      id: `l${i}`, threadId: t.id, name: `Agent ${i + 1}`, responsibility: "implement", writes: true, brief: "Fix it", dependsOn: [], dependsOnLaneIds: [],
      areas: [], started: true, thread: t,
    })) as Request["lanes"],
    ...change,
  } as Request;
}

const done = (at: number) => thread(T1, { updatedAt: at, task: { task: "x", title: null, state: "readyForReview", status: "needsReview", attention: null, isDraft: false, failure: null, files: 1, added: 1, removed: 0, model: null, plan: null } });

test("run actions are read only as Rust sends them", () => {
  const sha = "a".repeat(64);
  assert.deepEqual(runsOf({ sha256: sha, actions: [{ name: "Tests", command: "npm test" }, { name: "Storybook", command: "npm run storybook", mode: "concurrent" }] }), {
    sha256: sha, actions: [{ name: "Tests", command: "npm test", mode: "exclusive" }, { name: "Storybook", command: "npm run storybook", mode: "concurrent" }],
  });
  for (const bad of [null, "x", { sha256: "short", actions: [] }, { sha256: sha }, { sha256: sha, actions: [{ name: 1, command: "x" }] }]) {
    assert.equal(runsOf(bad), undefined);
  }
  // Where they came from (`projectRunsV1`); an unknown word is left out.
  assert.equal(runsOf({ sha256: sha, actions: [], source: "projectFile" })?.source, "projectFile");
  assert.equal(runsOf({ sha256: sha, actions: [], source: "runsFile" })?.source, "runsFile");
  assert.equal("source" in runsOf({ sha256: sha, actions: [], source: "elsewhere" })!, false);
});

test("a start says where it is, and a cancel the engine stops at once says so", () => {
  assert.equal(startStepOf("copying"), "copying");
  assert.equal(startStepOf("setup"), "setup");
  assert.equal(startStepOf("other"), null);
  assert.equal(startStepOf(undefined), null);
  assert.deepEqual(creationWords({ since: 0, setup: true, step: "copying" }, 0).word, "Making the copy");
  assert.deepEqual(creationWords({ since: 0, setup: true, step: "setup" }, 3_000),
    { word: "Running setup", detail: "Setting up the copy with the project’s setup command.", elapsed: "0:03" });
  assert.equal(creationWords({ since: 0, setup: true, step: "setup", cancelling: true, stopping: true }, 0).detail, "Stopping and removing the copy.");
  assert.equal(creationWords({ since: 0, setup: false, cancelling: true }, 0).detail, "The copy is removed as soon as it’s made.");
  assert.equal(creationWords({ since: 0, setup: false, restoring: true }, 0).word, "Bringing it back");
});

test("a lane whose copy is being made says so, with the time and what cancelling does", () => {
  assert.equal(elapsedText(65_400), "1:05");
  assert.equal(elapsedText(-5), "0:00");
  assert.deepEqual(creationWords({ since: 0, setup: true }, 12_000), { word: "Making the copy", detail: "Copying the project, then running its setup.", elapsed: "0:12" });
  assert.equal(creationWords({ since: 0, setup: false }, 0).detail, "Copying the project for this agent.");
  assert.equal(creationWords({ since: 0, setup: true, cancelling: true }, 0).word, "Cancelling");
});

test("only a lane that failed before its agent began can be started again", () => {
  const failed = thread(T1, { items: [{ kind: "you", id: "a", text: "Fix it" }, { kind: "notice", id: "b", tone: "failed", text: "Setup failed in the copy." }] });
  const lane = request("r1", {}, [failed]).lanes[0]!;
  assert.equal(startFailed(lane), true);
  assert.equal(startFailed({ ...lane, thread: { ...failed, creating: { since: 0, setup: true } } }), false);
  assert.equal(startFailed({ ...lane, thread: done(2000) }), false, "its agent began");
  assert.equal(startFailed({ ...lane, gone: "copy" }), false);
  assert.equal(startFailed({ ...lane, thread: thread(T1) }), false, "nothing failed");
});

test("pins lead, and moving stays among the same project's requests with the same pin", () => {
  assert.deepEqual(pinnedFirst([{ id: "a" }, { id: "b", pinned: true }, { id: "c" }, { id: "d", pinned: true }]).map((x) => x.id), ["b", "d", "a", "c"]);
  const requests: Record<string, Request> = {
    a: request("a"), b: request("b"), other: request("other", { projectId: "p2" }), c: request("c"), pinned: request("pinned", { pinned: true }),
    gone: request("gone", { archived: { at: 0, lanes: {} } }),
  };
  const order = ["a", "b", "other", "gone", "c", "pinned"];
  assert.deepEqual(moveRequest(order, requests, "c", -1), ["a", "c", "other", "gone", "b", "pinned"]);
  assert.deepEqual(moveRequest(order, requests, "a", -1), order, "already first");
  assert.equal(moveRequest(order, requests, "pinned", -1), order, "the only pinned one");
  assert.equal(moveRequest(order, requests, "missing", 1), order);
  assert.deepEqual(moveBefore(order, requests, "c", "a"), ["c", "a", "b", "other", "gone", "pinned"]);
  assert.equal(moveBefore(order, requests, "c", "other"), order, "another project");
  assert.equal(moveBefore(order, requests, "c", "pinned"), order, "another pin state");
});

test("only ⌥⇧↑ and ⌥⇧↓ move a request", () => {
  const key = (key: string, mods: Partial<Record<"altKey" | "shiftKey" | "metaKey" | "ctrlKey", boolean>> = {}) =>
    reorderKey({ key, altKey: false, shiftKey: false, metaKey: false, ctrlKey: false, ...mods });
  assert.equal(key("ArrowUp", { altKey: true, shiftKey: true }), -1);
  assert.equal(key("ArrowDown", { altKey: true, shiftKey: true }), 1);
  assert.equal(key("ArrowUp"), null);
  assert.equal(key("ArrowUp", { altKey: true }), null);
  assert.equal(key("ArrowUp", { altKey: true, shiftKey: true, metaKey: true }), null);
  assert.equal(key("j", { altKey: true, shiftKey: true }), null);
});

test("the tree leaves archived requests out, keeps pinned ones first and never folds them", () => {
  const now = 10 * DAY_MS;
  const requests: Record<string, Request> = {};
  const order: string[] = [];
  for (let i = 0; i < 6; i++) {
    const id = `r${i}`;
    requests[id] = request(id, { updatedAt: 0 }, [done(0)]);
    order.push(id);
  }
  requests.r5 = { ...requests.r5!, pinned: true };
  requests.r0 = { ...requests.r0!, archived: { at: 0, lanes: {} } };
  const projects: Project[] = [{ id: "p1", name: "Shop", root: "/shop" }];
  const { folders } = requestTree({ order, requests, projects });
  assert.deepEqual(folders[0]!.requests.map((r) => r.id), ["r5", "r1", "r2", "r3", "r4"]);
  const { shown } = projectRows(folders[0]!.requests, { now });
  assert.ok(shown.some((r) => r.id === "r5"), "an old pinned request still shows");
});

test("a lane is unread once its agent stops after the person last looked, never while it works or is looked at", () => {
  const seen = request("r", { seenAt: 5000 }, [done(6000)]);
  assert.equal(laneUnread(seen, seen.lanes[0]!), true);
  assert.equal(requestUnread(seen), true);
  assert.equal(requestUnread({ ...seen, seenAt: 7000 }), false);
  assert.equal(requestUnread(request("r", { seenAt: 5000 }, [thread(T1, { updatedAt: 6000 })])), false, "still working");
  assert.equal(requestUnread({ ...seen, archived: { at: 0, lanes: {} } }), false);
});

test("archiving keeps local copies, frees them after the set days and says what it kept", () => {
  const cloud = { ...request("r").lanes[0]!, threadId: T2, cloud: { backend: "claudeCode" } as never };
  const local = request("r", {}, [done(1000)]);
  const both: Request = { ...local, lanes: [...local.lanes, cloud] };
  const record = archiveRecord(both, 100);
  assert.deepEqual(record, { at: 100, lanes: { [T1]: "kept", [T2]: "none" } });
  assert.deepEqual(archiveRecord(both, 100, true).merged, true);
  const archived = { ...both, archived: record };
  assert.deepEqual(dueCopies({ r: archived }, 100 + 6 * DAY_MS, 7), []);
  assert.deepEqual(dueCopies({ r: archived }, 100 + 7 * DAY_MS, 7), [["r", T1]]);
  assert.equal(removalPhrase(record, 100, 7), "Copies are removed in 7 days");
  assert.equal(removalPhrase(record, 100 + 6 * DAY_MS, 7), "Copies are removed tomorrow");
  assert.equal(removalPhrase(record, 100 + 9 * DAY_MS, 7), "Copies are removed today");
  assert.equal(removalPhrase({ at: 0, lanes: { [T1]: "patch" } }, 0, 7), null);
  assert.equal(archiveSummary(record), "Copy kept");
  assert.equal(archiveSummary({ at: 0, lanes: { [T1]: "patch", [T2]: "clean" } }), "Changes saved as a patch · Copy removed, nothing to save");
  assert.equal(archiveSummary({ at: 0, lanes: {} }), "No copies on this computer");
  assert.deepEqual(archivedRequests({ a: { ...local, id: "a", archived: { at: 1, lanes: {} } }, b: { ...local, id: "b", archived: { at: 2, lanes: {} } }, c: local }).map((r) => r.id), ["b", "a"]);
  assert.deepEqual(workingLanes(request("r", {}, [thread(T1)])), ["Agent 1"]);
  assert.deepEqual(workingLanes(local), []);
});

test("saved archive records, pins and seen times come back checked", () => {
  assert.equal(archivedOf({ at: "x", lanes: {} }), undefined);
  assert.deepEqual(archivedOf({ at: 5, lanes: { [T1]: "kept", [T2]: "lost", "not-an-id": "kept" }, merged: "yes" }), { at: 5, lanes: { [T1]: "kept" } });
  const saved = JSON.parse(JSON.stringify(request(T2, { pinned: true, seenAt: 7, archived: { at: 5, lanes: { [T1]: "patch" } } }, [thread(T1, { creating: { since: 1, setup: true } })])));
  saved.lanes[0].pinned = true;
  const back = parseSaved(saved, 9)!;
  assert.equal(back.pinned, true);
  assert.equal(back.seenAt, 7);
  assert.deepEqual(back.archived, { at: 5, lanes: { [T1]: "patch" } });
  assert.equal(back.lanes[0]!.pinned, true);
  assert.equal(back.lanes[0]!.thread!.creating, undefined, "a start in flight never survives a restart");
  saved.pinned = "yes";
  saved.archived = { at: -1, lanes: {} };
  const odd = parseSaved(saved, 9)!;
  assert.equal(odd.pinned, undefined);
  assert.equal(odd.archived, undefined);
});

test("dependencies read as words from state, and nothing for a project without packages", () => {
  assert.equal(dependenciesOf({ state: "cloned" }), undefined, "a lockfile is named");
  const shared = dependenciesOf({ state: "shared", lockfile: "package-lock.json" })!;
  assert.equal(dependencyWords(shared)!.status.word, "Shared");
  assert.match(dependencyWords({ state: "differs", lockfile: "pnpm-lock.yaml" })!.line, /pnpm-lock\.yaml differs/);
  assert.equal(dependencyWords({ state: "none" }), null);
  assert.equal(dependencyWords({ state: "off" })!.status.word, "Not shared");
});

// MARK: The store

const project: Project = { id: "p1", name: "Shop", root: "/shop" };

function ports(overrides: Partial<Ports> = {}): Ports & { calls: string[] } {
  const calls: string[] = [];
  let id = 0;
  let now = 1000;
  return {
    calls,
    accountState: async () => ({ signedIn: false, userId: null, email: null }) as never,
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); },
    start: async (thread) => { calls.push(`start ${thread}`); return { thread, copy: "/copy" }; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => [T1, T2, "33333333-3333-4333-8333-333333333333"][id++] ?? `id${id}`,
    now: () => (now += 10),
    ...overrides,
  };
}

function workspacePorts(calls: string[], answers: Partial<Record<"free", (thread: string) => Promise<{ patch: boolean; bytes: number }>>> = {}) {
  return {
    run: async (thread: string, name: string) => { calls.push(`run ${thread} ${name}`); return { id: "tab", title: name }; },
    setup: async (thread: string) => { calls.push(`setup ${thread}`); return { id: "tab", title: "Setup" }; },
    cancelStart: async (thread: string) => { calls.push(`cancel ${thread}`); return { cancelled: true }; },
    dependencies: async (thread: string) => { calls.push(`dependencies ${thread}`); return { state: "shared", lockfile: "package-lock.json" }; },
    settings: async () => ({ archiveDays: 7, archiveOnMerge: true, dependenciesOff: [] }),
    setSettings: async (days: number, merge: boolean) => { calls.push(`settings ${days} ${merge}`); },
    setDependencies: async (project: string, on: boolean) => { calls.push(`dependencies ${project} ${on}`); },
    free: answers.free ?? (async (thread: string) => { calls.push(`free ${thread}`); return { patch: true, bytes: 120 }; }),
    patch: async () => ({ patch: false }),
    reveal: async (thread: string) => { calls.push(`reveal ${thread}`); },
    teardowns: async () => { calls.push("teardowns"); return []; },
    disk: async () => ({ bytes: 0, more: false, holds: "nothing", open: false, free: null }),
    clean: async (thread: string) => { calls.push(`clean ${thread}`); },
  } as NonNullable<Ports["workspaces"]>;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a new lane shows at once while its copy is made, and Cancel removes it once the engine answers", async () => {
  let answer!: (value: unknown) => void;
  const calls: string[] = [];
  const store = createStore(ports({
    workspaces: workspacePorts(calls),
    start: () => new Promise((_, reject) => { answer = reject; }),
  }));
  const starting = store.startThread(project, "Fix the header", "auto");
  await tick();
  const lane = Object.values(store.get().requests)[0]!.lanes[0]!;
  assert.ok(lane.thread?.creating, "the lane is there before the copy");
  assert.equal(lane.thread!.creating!.setup, false);
  await store.cancelCreation(lane.threadId);
  assert.deepEqual(calls, [`cancel ${lane.threadId}`]);
  assert.equal(store.get().threads[lane.threadId]!.creating!.cancelling, true);
  answer({ reason: "startCancelled", message: "The new lane was cancelled and its copy removed." });
  await starting;
  const after = Object.values(store.get().requests)[0]!.lanes[0]!;
  assert.equal(after.cancelled, true);
  assert.equal(after.thread!.creating, undefined);
  assert.match((after.thread!.items.at(-1) as { text: string }).text, /Cancelled before the agent began/);
  // Nothing runs in it any more: the tree, the pane and the grid say Stopped, never Starting with a spinner.
  const request = Object.values(store.get().requests)[0]!;
  assert.equal(isRunning(after.thread!), false);
  assert.equal(laneStateWord(after, request.lanes).word, "Stopped");
  assert.equal(laneFacts(store.get().threads[lane.threadId]!).status.word, "Stopped");
  assert.equal(laneFacts(store.get().threads[lane.threadId]!).active, false);
  // And it stays so after a restart.
  // And after a restart, when the engine (which never made the lane) lists it as gone.
  const saved = parseSaved(JSON.parse(JSON.stringify(request)), 1000)!;
  const back = reconcileLane(saved.lanes[0]!, { status: "gone", missing: "lane" });
  assert.equal(back.gone, undefined);
  assert.equal(isRunning(back.thread!), false);
  assert.equal(laneStateWord(back, saved.lanes).word, "Stopped");
});

test("a start that answers ends its progress row and reads the lane's dependencies; a failed one can be started again", async () => {
  const calls: string[] = [];
  let fail = true;
  const store = createStore(ports({
    workspaces: workspacePorts(calls),
    start: async (thread) => {
      calls.push(`start ${thread}`);
      if (fail) throw { reason: "setupFailed", message: "Setup failed in the copy." };
      return { thread, copy: "/copy" };
    },
  }));
  await store.startThread(project, "Fix the header", "auto");
  const id = Object.keys(store.get().requests)[0]!;
  const threadId = store.get().requests[id]!.lanes[0]!.threadId;
  const failed = store.get().threads[threadId]!;
  assert.equal(failed.creating, undefined);
  assert.ok(startFailed(store.get().requests[id]!.lanes[0]!));
  fail = false;
  await store.retryLane(threadId);
  await tick();
  assert.deepEqual(calls, [`start ${threadId}`, `start ${threadId}`, `dependencies ${threadId}`]);
  assert.equal(store.get().workspaces.dependencies[threadId]?.state, "shared");
  assert.equal(startFailed(store.get().requests[id]!.lanes[0]!), false);
});

function seeded(extra: Partial<Ports> = {}) {
  const calls: string[] = [];
  const store = createStore(ports({ workspaces: workspacePorts(calls), ...extra }));
  return { store, calls };
}

async function withRequest(store: ReturnType<typeof createStore>) {
  await store.startThread(project, "Fix the header", "auto");
  const id = Object.keys(store.get().requests)[0]!;
  const threadId = store.get().requests[id]!.lanes[0]!.threadId;
  // The agent finished: nothing works, so it can be archived.
  store.notification("thread.task", { thread: threadId, task: "x", state: "readyForReview", status: "needsReview", files: 1 });
  return { id, threadId };
}

test("a new name stays whatever a plan says, and an empty one gives the title back", async () => {
  const { store } = seeded();
  const { id } = await withRequest(store);
  const before = store.get().requests[id]!;
  store.askRename(id);
  assert.equal(store.get().renaming, id);
  store.rename(id, "  Header,\n second try ");
  const renamed = store.get().requests[id]!;
  assert.equal(store.get().renaming, null);
  assert.equal(renamed.title, "Header, second try");
  assert.equal(renamed.instruction, before.instruction);
  assert.equal(renamed.updatedAt, before.updatedAt);
  const plan = { status: "ready", title: "The plan's title", lanes: [] } as unknown as PlanProposal;
  assert.equal(withPlanProposal(renamed, plan, null, 1).title, "Header, second try");
  store.rename(id, "   ");
  assert.equal(store.get().requests[id]!.title, before.title);
  assert.equal(store.get().requests[id]!.renamed, undefined);
});

test("notes are kept with the request, bounded, and don't reach the agent", async () => {
  const { store } = seeded();
  const { id, threadId } = await withRequest(store);
  const items = store.get().threads[threadId]!.items.length;
  store.keepNotes(id, "Ask Mia about the **retry**.");
  const saved = parseSaved(JSON.parse(JSON.stringify(store.get().requests[id]!)), 9)!;
  assert.equal(saved.notes, "Ask Mia about the **retry**.");
  assert.equal(saved.instruction, "Fix the header");
  assert.equal(store.get().threads[threadId]!.items.length, items);
  const odd = parseSaved({ ...saved, notes: 7, renamed: { a: 1 } }, 9)!;
  assert.equal("notes" in odd || "renamed" in odd, false);
  store.keepNotes(id, "x".repeat(30_000));
  assert.equal(store.get().requests[id]!.notes!.length, 20_000);
  store.keepNotes(id, "  ");
  assert.equal(store.get().requests[id]!.notes, undefined);
});

test("pins, order and seen marks are kept on the request and its order", async () => {
  const { store } = seeded();
  const first = await withRequest(store);
  await store.startThread(project, "Second", "auto");
  const second = Object.keys(store.get().requests).find((id) => id !== first.id)!;
  const before = store.get().order;
  store.moveRequest(first.id, -1);
  assert.notDeepEqual(store.get().order, before);
  store.pin(first.id);
  assert.equal(store.get().requests[first.id]!.pinned, true);
  store.pin(first.id);
  assert.equal(store.get().requests[first.id]!.pinned, undefined);
  store.pinLane(first.threadId);
  assert.equal(store.get().requests[first.id]!.lanes[0]!.pinned, true);
  store.dropRequest(second, first.id);
  assert.equal(store.get().order.indexOf(second) < store.get().order.indexOf(first.id), true);
  // Seen: opening the request marks its news seen.
  store.show({ kind: "new" });
  const unseen = store.get().requests[first.id]!;
  assert.equal(requestUnread(unseen), true);
  store.show({ kind: "thread", id: first.id });
  assert.equal(requestUnread(store.get().requests[first.id]!), false);
});

test("archive keeps the copy and leaves the sidebar; freeing saves a patch; restore brings it back with its copy gone", async () => {
  const { store, calls } = seeded();
  await store.workspaces.loadSettings();
  const { id, threadId } = await withRequest(store);
  store.workspaces.ask(id);
  await store.workspaces.confirm("keep");
  const archived = store.get().requests[id]!;
  assert.deepEqual(archived.archived?.lanes, { [threadId]: "kept" });
  assert.equal(store.get().workspaces.archiving, null);
  assert.equal(requestTree(store.get()).folders.flatMap((f) => f.requests).length, 0);
  const view = store.get().view;
  assert.ok(!(view.kind === "thread" && view.id === id), "its view closed");
  // Not yet due: the sweep frees nothing.
  await store.workspaces.sweep();
  assert.ok(!calls.some((call) => call.startsWith("free")));
  await store.workspaces.free(id);
  assert.deepEqual(calls.filter((call) => call.startsWith("free")), [`free ${threadId}`]);
  assert.deepEqual(store.get().requests[id]!.archived?.lanes, { [threadId]: "patch" });
  store.workspaces.restore(id);
  const back = store.get().requests[id]!;
  assert.equal(back.archived, undefined);
  assert.equal(back.lanes[0]!.gone, "copy");
});

test("restore brings a lane freed with its saved changes back as a new copy waiting for a message, with an engine that takes them", async () => {
  const starts: { thread: string; restore?: boolean }[] = [];
  let restoreAnswer: () => Promise<unknown> = async () => ({ thread: T1, copy: "/copy", waiting: true, branch: "main" });
  const { store, calls } = seeded({
    start: async (thread, _project, _instruction, _mode, _after, _name, _sha, _team, _choice, _attachments, _point, restore) => {
      starts.push({ thread, ...(restore ? { restore } : {}) });
      return restore ? restoreAnswer() : { thread, copy: "/copy" };
    },
  });
  store.engineStatus({ state: "ready", message: null, features: { restorePatch: "available" } } as never);
  await store.workspaces.loadSettings();
  const { id, threadId } = await withRequest(store);
  store.workspaces.ask(id);
  await store.workspaces.confirm("free");
  assert.deepEqual(store.get().requests[id]!.archived?.lanes, { [threadId]: "patch" });
  assert.deepEqual(restorableLanes(store.get().requests[id]!), [threadId]);
  store.workspaces.restore(id);
  assert.equal(store.get().threads[threadId]!.creating?.restoring, true, "it says it's coming back");
  assert.equal(store.get().requests[id]!.lanes[0]!.gone, undefined, "not 'no longer on this Mac' while it comes back");
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(starts.at(-1), { thread: threadId, restore: true });
  const lane = store.get().requests[id]!.lanes[0]!;
  assert.equal(lane.gone, undefined);
  assert.equal(lane.thread!.forkWaiting, true);
  assert.equal(lane.thread!.task, null);
  assert.equal(lane.thread!.creating, undefined);
  assert.match((lane.thread!.items.at(-1) as { text: string }).text, /Back with the changes saved when it was archived/);
  assert.ok(calls.includes(`dependencies ${threadId}`));

  // A patch that no longer applies: the lane stays without a copy and says why.
  restoreAnswer = async () => { throw { reason: "restoreFailed", message: "Vix Code couldn't put this lane's saved changes in a new copy. The saved patch is kept." }; };
  const second = seeded({ start: async (thread, _p, _i, _m, _a, _n, _s, _t, _c, _at, _pt, restore) => restore ? restoreAnswer() : { thread, copy: "/copy" } });
  second.store.engineStatus({ state: "ready", message: null, features: { restorePatch: "available" } } as never);
  const other = await withRequest(second.store);
  second.store.workspaces.ask(other.id);
  await second.store.workspaces.confirm("free");
  second.store.workspaces.restore(other.id);
  for (let i = 0; i < 5; i++) await tick();
  const failed = second.store.get().requests[other.id]!.lanes[0]!;
  assert.equal(failed.gone, "copy");
  assert.equal(failed.thread!.creating, undefined);
  assert.match((failed.thread!.items.at(-1) as { text: string }).text, /saved patch is kept/);
});

test("an older engine's Restore starts nothing: the freed lane's copy stays gone", async () => {
  const { store, calls } = seeded();
  await store.workspaces.loadSettings();
  const { id, threadId } = await withRequest(store);
  store.workspaces.ask(id);
  await store.workspaces.confirm("free");
  const before = calls.filter((call) => call.startsWith("start")).length;
  store.workspaces.restore(id);
  await tick();
  assert.equal(calls.filter((call) => call.startsWith("start")).length, before);
  assert.equal(store.get().requests[id]!.lanes[0]!.gone, "copy");
  assert.equal(store.get().threads[threadId]!.forkWaiting, undefined);
});

test("progress moves the creating row to setup, Cancel says the engine stops it, and a failed setup keeps its last lines", async () => {
  let answer!: (value: unknown) => void;
  const calls: string[] = [];
  const store = createStore(ports({
    workspaces: { ...workspacePorts(calls), cancelStart: async (thread: string) => { calls.push(`cancel ${thread}`); return { cancelled: true, stopping: true }; } },
    start: () => new Promise((_, reject) => { answer = reject; }),
  }));
  const starting = store.startThread(project, "Fix the header", "auto");
  await tick();
  const threadId = Object.values(store.get().requests)[0]!.lanes[0]!.threadId;
  store.notification("thread.startProgress", { thread: threadId, step: "copying", at: 1 });
  assert.equal(store.get().threads[threadId]!.creating!.step, "copying");
  store.notification("thread.startProgress", { thread: threadId, step: "setup", at: 2 });
  assert.equal(store.get().threads[threadId]!.creating!.step, "setup");
  store.notification("thread.startProgress", { thread: threadId, step: "unknown", at: 3 });
  assert.equal(store.get().threads[threadId]!.creating!.step, "setup");
  await store.cancelCreation(threadId);
  assert.equal(store.get().threads[threadId]!.creating!.stopping, true);
  answer({ reason: "setupFailed", message: "Setup failed in the copy. Check the setup command and its dependencies.", lines: ["npm ERR! code ERESOLVE", "npm ERR! peer react@19"] });
  await starting;
  const failed = store.get().threads[threadId]!;
  assert.deepEqual(failed.setupLog, ["npm ERR! code ERESOLVE", "npm ERR! peer react@19"]);
  // Progress for a lane that isn't being made changes nothing.
  store.notification("thread.startProgress", { thread: threadId, step: "copying", at: 4 });
  assert.equal(store.get().threads[threadId]!.creating, undefined);
  // Never kept past a restart.
  const saved = parseSaved(JSON.parse(JSON.stringify(Object.values(store.get().requests)[0]!)), 5_000);
  assert.equal(saved!.lanes[0]!.thread!.setupLog, undefined);
});

test("a copy that can't be saved as a patch stays kept, with the reason; a working agent refuses archiving", async () => {
  const calls: string[] = [];
  const store = createStore(ports({ workspaces: workspacePorts(calls, { free: async () => { throw { reason: "patchUnavailable", message: "Vix Code couldn't save this lane's changes as a patch, so it kept the copy." }; } }) }));
  await store.workspaces.loadSettings();
  await store.startThread(project, "Working", "auto");
  const id = Object.keys(store.get().requests)[0]!;
  store.workspaces.ask(id);
  await store.workspaces.confirm("free");
  assert.match(store.get().workspaces.archiving!.error!, /Stop Agent|still working/);
  const threadId = store.get().requests[id]!.lanes[0]!.threadId;
  store.notification("thread.task", { thread: threadId, task: "x", state: "readyForReview", status: "needsReview", files: 1 });
  await store.workspaces.confirm("free");
  assert.deepEqual(store.get().requests[id]!.archived?.lanes, { [threadId]: "kept" });
  assert.match(store.get().workspaces.notes[id]!, /kept the copy/);
});

test("archive on merge archives a request once, when Ship it saw its pull request merge", async () => {
  const { store } = seeded();
  await store.workspaces.loadSettings();
  const { id } = await withRequest(store);
  store.workspaces.merged(id);
  await tick();
  assert.equal(store.get().requests[id]!.archived?.merged, true);
  store.workspaces.restore(id);
  store.workspaces.merged(id);
  await tick();
  assert.equal(store.get().requests[id]!.archived, undefined, "restored stays restored");
});

test("run actions and setup ask the core by name; a changed file is read again", async () => {
  const calls: string[] = [];
  const environments = {
    inspect: async () => { calls.push("inspect"); return { trusted: true, runs: { sha256: "b".repeat(64), actions: [{ name: "Tests", command: "npm test", mode: "exclusive" }] }, runsTrusted: false }; },
    trust: async (project: string, sha: string | null | undefined, runs: string | null | undefined) => { calls.push(`trust ${project} ${sha} ${runs}`); },
  } as unknown as NonNullable<Ports["environments"]>;
  const store = createStore(ports({ environments, workspaces: { ...workspacePorts(calls), run: async () => { throw { reason: "runsChanged", message: "Review the project's run actions before running them." }; } } }));
  await store.workspaces.loadRuns("p1");
  assert.equal(store.get().workspaces.runs.p1?.file?.actions[0]?.name, "Tests");
  assert.equal(store.get().workspaces.runs.p1?.trusted, false);
  await store.workspaces.trustRuns("p1");
  assert.ok(calls.includes(`trust p1 null ${"b".repeat(64)}`));
  assert.equal(store.get().workspaces.runs.p1?.trusted, true);
  assert.deepEqual(await store.workspaces.run(T1, "p1", null, 80, 24), { id: "tab", title: "Setup" });
  assert.deepEqual(await store.workspaces.run(T1, "p1", "Tests", 80, 24), { error: "Review the project's run actions before running them." });
  assert.equal(calls.filter((call) => call === "inspect").length, 2, "read again after the refusal");
});

test("workspace settings change through the core", async () => {
  const { store, calls } = seeded();
  await store.workspaces.loadSettings();
  assert.equal(await store.workspaces.setArchiveDays(14), null);
  assert.equal(store.get().workspaces.settings?.archiveDays, 14);
  assert.equal(await store.workspaces.setDependencies("p1", false), null);
  assert.deepEqual(store.get().workspaces.settings?.dependenciesOff, ["p1"]);
  assert.deepEqual(calls, ["settings 14 true", "dependencies p1 false"]);
});

test("a plan whose other lanes finished can be reviewed when one lane's start was cancelled", () => {
  const task = { task: "t", title: null, state: "readyForReview", status: "needsReview", attention: null, isDraft: false,
    failure: null, files: 1, added: 1, removed: 0, model: null, plan: null };
  const lane = (id: string, thread: Thread | null, extra: Record<string, unknown> = {}) => ({
    id, threadId: id, name: id, responsibility: "implementation", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true, thread, ...extra,
  });
  const finished = { ...newThread("a", project.id, project.name, "Alpha", 1), task };
  const cancelled = notice({ ...newThread("b", project.id, project.name, "Beta", 1), startCancelled: true }, "info", "Cancelled before the agent began.", 2);
  const running = { ...newThread("c", project.id, project.name, "Gamma", 1), task: { ...task, state: "running", status: "running" } };
  const request = (lanes: unknown[]) => ({ id: "r", projectId: project.id, phase: "active", lanes } as unknown as Request);
  assert.equal(reviewable(request([lane("a", finished), lane("b", cancelled, { cancelled: true })])), true);
  // A lane Stop all cancelled before it began has no thread at all.
  assert.equal(reviewable(request([lane("a", finished), lane("b", null, { started: false, cancelled: true })])), true);
  // Still not while another lane works, and not with nothing but cancelled lanes.
  assert.equal(reviewable(request([lane("a", finished), lane("b", cancelled, { cancelled: true }), lane("c", running)])), false);
  assert.equal(reviewable(request([lane("b", cancelled, { cancelled: true })])), false);
});
