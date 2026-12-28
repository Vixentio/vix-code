// Remove Project (the sidebar's menu and Settings): refused while something of it works, its conversations out of every
// list, and everything kept for it back with the folder. Permanently Remove Project Data: all of that deleted, and nothing
// else. Nothing is done to the folder itself (projects.rs and erase_project.rs assert that one).

import assert from "node:assert/strict";
import { test } from "node:test";

import { needsYouItems, type Request } from "../src/model/request.ts";
import type { Snapshot } from "../src/model/restore.ts";
import { leaving, toStopFirst, withRemoved } from "../src/removeProject.ts";
import { createStore, type Ports } from "../src/store.ts";
import { boardCards } from "../src/ui/board.ts";
import { requestTree } from "../src/ui/selectors.ts";

const acme = { id: "p1", name: "acme", root: "/work/acme" }, shop = { id: "p2", name: "shop", root: "/work/shop" };
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
/** A change is saved a moment after it was made. */
const saved = () => new Promise((resolve) => setTimeout(resolve, 300));
const ID = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;

/** A window over a core that keeps its projects, those it took out, the saved requests and the window's own storage, as
 *  Rust and the page do. */
function core(over: Partial<Ports> = {}) {
  const kept = { projects: [acme, shop], removed: [] as string[], saved: null as Snapshot | null, asked: [] as string[], lanes: {} as Record<string, unknown>,
    storage: new Map<string, string>(), scheduled: [] as unknown[] };
  const folder = (id: string) => [acme, shop].find((project) => project.id === id)!;
  let ids = 0, now = 1000;
  const open = () => createStore({
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => kept.projects, workList: async () => ({ work: [] }),
    removeProject: async (id: string) => {
      kept.asked.push(`remove ${id}`);
      kept.projects = kept.projects.filter((project) => project.id !== id);
      kept.removed.push(id);
    },
    eraseProject: async (id: string) => {
      kept.asked.push(`erase ${id}`);
      kept.projects = kept.projects.filter((project) => project.id !== id);
      kept.removed = kept.removed.filter((each) => each !== id);
    },
    removedProjects: async () => kept.removed.map(folder),
    preferences: { getItem: (key: string) => kept.storage.get(key) ?? null, setItem: (key: string, value: string) => void kept.storage.set(key, value), removeItem: (key: string) => void kept.storage.delete(key) },
    scheduled: { load: async () => ({ tasks: kept.scheduled, locked: false }), save: async (tasks: unknown[]) => { kept.scheduled = tasks; } },
    newProject: {
      open: async () => {
        kept.projects = [...kept.projects.filter(({ id }) => id !== acme.id), acme];
        kept.removed = kept.removed.filter((id) => id !== acme.id);
        return { kind: "added", project: acme };
      },
      onProgress: async () => () => undefined, place: async () => "/work", owners: async () => null, repositories: async () => null,
    },
    planRequest: async () => { throw { reason: "x", message: "x" }; },
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), resume: async () => ({}),
    stop: async (thread: string) => { kept.asked.push(`stop ${thread}`); return {}; },
    archive: async (thread: string) => { kept.asked.push(`archive ${thread}`); return {}; },
    saveRequests: async (snapshot: Snapshot) => { kept.saved = JSON.parse(JSON.stringify(snapshot)) as Snapshot; },
    restoreRequests: async () => ({ saved: kept.saved ?? { version: 1, requests: [] }, lanes: kept.lanes, orphans: [], engine: true, removed: kept.removed }),
    newID: () => ID(++ids), now: () => ++now, ...over,
  } as unknown as Ports);
  return { kept, open };
}
type Store = ReturnType<typeof createStore>;

/** One agent's conversation that worked and rests at its review, with changes that weren't published. */
async function rested(store: Store, project: typeof acme, words: string, files = 2) {
  const id = await store.startThread(project, words, "auto");
  store.notification("thread.task", { thread: id, task: `k-${id}`, state: "readyForReview", status: "needsReview", title: words, files, added: 4, removed: 1 });
  return id;
}
const listedIn = (store: Store) => requestTree(store.get()).folders.flatMap((folder) => folder.requests.map(({ id }) => id));
async function remove(store: Store, id: string, forever = false) {
  store.askRemoveProject(id, forever);
  return store.confirmRemoveProject();
}
async function addAcmeAgain(store: Store) {
  store.newProject.open({ way: "open" });
  await store.newProject.openFolder();
  await settled();
}
const DAILY = { id: ID(8), title: "Nightly", text: "Update the packages", project: "p1", agent: "claudeCode", mode: "auto", repeat: { kind: "daily", at: "09:00" }, enabled: false, nextAt: 9e15, runs: [] };
/** Something of everything the window keeps for a project, in `project`: the request and its lane. */
async function fill(store: Store, project: typeof acme) {
  const id = await rested(store, project, `A tracker for ${project.name}`);
  store.editDraft(id, id, "Half a sentence");
  store.todo.add(project.id, `Later in ${project.name}`);
  store.prompts.remember(project.id, "Fix the header");
  store.commented(id, [{ anchor: { path: "a.ts", side: "new", line: 1, text: "let a" } as never, words: "Why?" }]);
  return id;
}
const keptFor = (store: Store, project: string, id: string) => {
  const { todos, prompts, diffComments, drafts } = store.get();
  return [todos.some((each) => each.project === project), !!prompts[project]?.length, !!diffComments[id]?.length, drafts[id]?.[id] === "Half a sentence"];
};

test("a project at rest is removed: its conversations leave every list, and what's open is one of a project that stays", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const other = await rested(store, shop, "The till");
  const first = await rested(store, acme, "A tracker"), second = await rested(store, acme, "A glossary");
  store.setTerminalPages([{ id: "term1", project: "p1", title: "acme shell" }, { id: "term2", project: "p2", title: "shop shell" }]);
  store.show({ kind: "thread", id: first });
  assert.deepEqual(listedIn(store).sort(), [first, second, other].sort());

  assert.equal(await remove(store, "p1"), true);
  const after = store.get();
  assert.deepEqual(after.projects, [shop]);
  assert.equal(after.removingProject, null);
  assert.deepEqual(listedIn(store), [other], "the sidebar");
  const all = Object.values(after.requests);
  assert.equal(Object.values(boardCards(all, [], null, {}).columns).flat().length, 1, "the board");
  assert.deepEqual([...new Set(all.flatMap(needsYouItems).map((item) => item.requestId))], [other], "what needs you");
  assert.deepEqual([...after.order], [other]);
  assert.deepEqual(Object.keys(after.threads), [other], "nothing reads their threads");
  assert.deepEqual(after.view, { kind: "thread", id: other }, "the newest conversation of a project that stays");
  assert.deepEqual(after.terminalPages.map(({ id }) => id), ["term2"]);
  assert.deepEqual(kept.asked, ["remove p1"], "nothing was stopped, archived or deleted for the person");
});

test("what's open elsewhere stays open, and New request moves to a project that's still here", async () => {
  const store = core().open();
  await store.load();
  const other = await rested(store, shop, "The till");
  await rested(store, acme, "A tracker");
  store.show({ kind: "thread", id: other });
  store.pickProject("p1");
  await remove(store, "p1");
  assert.deepEqual(store.get().view, { kind: "thread", id: other });
  assert.equal(store.get().composerProject?.id, "p2");
});

test("the last project leaves New request, with no project picked", async () => {
  const { kept, open } = core();
  kept.projects = [acme];
  const store = open();
  await store.load();
  store.pickProject("p1");
  store.show({ kind: "thread", id: await rested(store, acme, "A tracker") });
  assert.equal(await remove(store, "p1"), true);
  assert.deepEqual(store.get().view, { kind: "new" });
  assert.equal(store.get().composerProject, null);
  assert.deepEqual(listedIn(store), []);
});

test("Cancel changes nothing, and only a project of this computer is asked about", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const id = await rested(store, acme, "A tracker");
  store.askRemoveProject("p1");
  assert.deepEqual(store.get().removingProject, { id: "p1", busy: false, error: null });
  store.cancelRemoveProject();
  assert.equal(store.get().removingProject, null);
  assert.equal(await store.confirmRemoveProject(), false);
  assert.deepEqual(listedIn(store), [id]);
  assert.deepEqual(kept.asked, []);
  store.askRemoveProject("someone-elses");
  assert.equal(store.get().removingProject, null);
});

test("while an agent of it works the removal is refused with its name, read again at the click, and nothing is stopped", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const id = await rested(store, acme, "A tracker");
  const works = (status: string) => store.notification("thread.task", { thread: id, task: `k-${id}`, state: "executing", status, title: "A tracker" });
  // Asked at rest; it went back to work while the question was open.
  store.askRemoveProject("p1");
  assert.deepEqual(toStopFirst("p1", store.get()), []);
  works("applying");
  assert.deepEqual(toStopFirst("p1", store.get()), ["Stop “A tracker”."]);
  assert.equal(await store.confirmRemoveProject(), false);
  assert.deepEqual(store.get().removingProject, { id: "p1", busy: false, error: "Stop “A tracker”." });
  assert.deepEqual(toStopFirst("p2", store.get()), [], "another project is free to go");
  store.notification("thread.question", { thread: id, question: "q1", summary: "Edit hello.txt", reason: "Always Ask asks." });
  assert.equal(toStopFirst("p1", store.get()).length, 1, "waiting for an answer is in hand too");
  assert.deepEqual(kept.asked, []);
  assert.equal(store.get().projects.length, 2);

  store.notification("thread.task", { thread: id, task: `k-${id}`, state: "readyForReview", status: "needsReview", title: "A tracker" });
  assert.equal(await store.confirmRemoveProject(), true, "the same question goes on once it rests");
});

test("a plan, a coordinator, checks, a publish, a review and work for a team each say what to end first", async () => {
  const store = core().open();
  await store.load();
  const id = await rested(store, acme, "A tracker");
  const request = store.get().requests[id]!;
  const says = (change: Partial<Request>, more: object = {}) => toStopFirst("p1", { ...store.get(), requests: { [id]: { ...request, ...change } }, ...more });
  assert.deepEqual(says({}), []);
  assert.deepEqual(says({ phase: "planning", lanes: [] }), ["Stop the plan of “A tracker”."]);
  assert.deepEqual(says({ phase: "awaitingApproval", lanes: [] }), ["Approve or cancel the plan of “A tracker”."]);
  assert.deepEqual(says({ coordinator: { id: "c1", state: "waiting" } as never }), ["Stop the coordinator of “A tracker”."]);
  assert.deepEqual(says({ finish: { phase: "checking", app: "app" } as never }), ["Stop the checks of “A tracker”."]);
  assert.deepEqual(says({ publication: { status: "publishing" } as never }), ["Wait until “A tracker” is published."]);
  assert.deepEqual(says({}, { aiReviews: { [id]: { status: "reviewing" } } }), ["Stop the review of “A tracker”."]);
  assert.deepEqual(says({}, { ships: { u: { request: id, phase: "watching" } } }), ["Turn off Keep it moving for “A tracker”."]);
  assert.deepEqual(says({}, { ships: { u: { request: id, phase: "paused" } } }), []);
  assert.deepEqual(says({ projectId: "p2", phase: "planning", lanes: [], acrossPlan: { projects: [{ id: "p1" }, { id: "p2" }] } as never }),
    ["Stop the plan of “A tracker”."], "a plan across projects reads this one too");
  assert.deepEqual(says({}, { host: { ...store.get().host, live: { ...store.get().host.live, tasks: [{ projectId: "p1", title: "The report", team: "Acme", status: { tone: "running" } }] } } }),
    ["Stop “The report”, which runs here for Acme."]);
  const two = [...request.lanes, { ...request.lanes[0]!, id: "l2", threadId: "t-2", name: "Reviewer", thread: { ...request.lanes[0]!.thread!, task: { ...request.lanes[0]!.thread!.task!, state: "executing", status: "applying" } } }];
  assert.deepEqual(says({ lanes: two as never }), ["Stop Reviewer in “A tracker”."], "only the agent that works is named");
});

test("changes that weren't published are counted for the question, and stay with their conversation", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const ids = [await rested(store, acme, "A tracker"), await rested(store, acme, "A question", 0)];
  assert.deepEqual(leaving("p1", store.get()), { conversations: 2, unpublished: 1, resumes: [], tried: null, servers: false, terminals: false, bots: [], team: null });
  const before = ids.map((id) => store.get().requests[id]!.lanes[0]!.thread!.task);
  await remove(store, "p1");
  const all = withRemoved(store.get());
  assert.deepEqual(ids.map((id) => all[id]!.lanes[0]!.thread!.task), before, "and what they used still counts");
  assert.ok(!kept.asked.some((call) => call.startsWith("archive")), "no copy was thrown away");
});

test("after a restart they're still out of the lists and still saved; adding the folder again brings them back as they were", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const other = await rested(store, shop, "The till"), mine = await rested(store, acme, "A tracker");
  const live = (thread: string, project: typeof acme) => ({ status: "live", lane: { thread, project: { id: project.id, name: project.name }, createdAt: "2026-12-18T10:00:00Z",
    state: { task: `k-${thread}`, state: "readyForReview", status: "needsReview", title: "A tracker", isDraft: false, files: 2, added: 4, removed: 1 }, stoppedByRestart: false } });
  kept.lanes = { [other]: live(other, shop), [mine]: live(mine, acme) };
  await remove(store, "p1");
  await saved();
  assert.deepEqual(kept.saved!.requests.map(({ id }) => id).sort(), [other, mine].sort(), "the file keeps every one");

  const again = open();
  await again.load();
  assert.deepEqual(listedIn(again), [other]);
  assert.deepEqual(again.get().removedRequests.map(({ id }) => id), [mine]);
  await rested(again, shop, "One more");
  await saved();
  assert.ok(kept.saved!.requests.some(({ id }) => id === mine), "saving other work never loses them");

  again.newProject.open({ way: "open" });
  await again.newProject.openFolder();
  await settled();
  assert.deepEqual(again.get().removedRequests, []);
  assert.ok(listedIn(again).includes(mine));
  const back = again.get().requests[mine]!;
  assert.equal(back.projectId, "p1");
  assert.equal(back.lanes[0]!.gone, undefined);
  assert.equal(again.get().threads[mine]?.task?.files, 2, "with the changes that wait for review");
  assert.equal(again.get().order.filter((id) => id === mine).length, 1);
});

test("a project removed before its folder was remembered keeps today's heading and conversations", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const mine = await rested(store, acme, "A tracker");
  await saved();
  kept.projects = [shop];
  const again = open();
  await again.load();
  assert.deepEqual(listedIn(again), [mine]);
});

test("a team's own requests stay when the folder that is its project leaves", async () => {
  const store = core().open();
  await store.load();
  const mine = await rested(store, acme, "A tracker"), theirs = await rested(store, acme, "The team's");
  const request = store.get().requests[theirs]!;
  const state = { ...store.get(), requests: { ...store.get().requests, [theirs]: { ...request, cloud: { share: "s1", teamTitle: "Acme", plan: false } as never } },
    teamProjects: [{ share: "s1", project: "tp1", name: "Atlas", teamTitle: "Acme", localProjectIds: ["p1"] }] as never };
  const goes = leaving("p1", state);
  assert.equal(goes.conversations, 1, "only this computer's");
  assert.deepEqual(goes.team, { name: "Atlas", title: "Acme" });
  assert.equal(withRemoved({ requests: {}, removedRequests: [store.get().requests[mine]!] })[mine]!.id, mine, "a goal's limit still counts them");
});

test("a removal the core refused keeps the project; one that failed half way still cleans up and says so", async () => {
  const refusing = core({ removeProject: async () => { throw { reason: "invalid", message: "The list couldn’t be saved." }; } });
  const kept = refusing.open();
  await kept.load();
  const id = await rested(kept, acme, "A tracker");
  assert.equal(await remove(kept, "p1"), false);
  assert.deepEqual(kept.get().removingProject, { id: "p1", busy: false, error: "The list couldn’t be saved." });
  assert.deepEqual(listedIn(kept), [id]);

  // Rust takes it off the list first; a server it can't stop fails the call after that.
  const half: ReturnType<typeof core> = core({ removeProject: async (gone: string) => {
    half.kept.projects = half.kept.projects.filter((project) => project.id !== gone);
    throw { reason: "stopFailed", message: "Its dev server didn’t stop." };
  } });
  const store = half.open();
  await store.load();
  await rested(store, acme, "A tracker");
  store.todo.add("p1", "Fix the header");
  store.prompts.remember("p1", "Fix it");
  assert.equal(await remove(store, "p1"), true);
  assert.deepEqual(listedIn(store), []);
  assert.deepEqual([store.get().todos.length, Object.keys(store.get().prompts)], [1, ["p1"]]);
  assert.equal(store.get().banner, "acme was removed, but something of it may still run: Its dev server didn’t stop.");
});

test("a bot of it that's busy doesn't hold the removal", async () => {
  const BOT = "44444444-4444-4444-8444-444444444444";
  const entry = { id: BOT, name: "CI watch", project: { id: "p1", name: "acme", root: "/work/acme" }, sources: [{ kind: "git" }], schedule: { cadence: "manual" },
    quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true, face: { seed: BOT }, state: "idle", unread: 0, runsToday: 0 };
  let ran!: () => void;
  const store = core({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available" } }) as never,
    bots: { list: async () => ({ bots: [entry] }), sources: async () => ({ sources: [] }), run: () => new Promise((resolve) => { ran = () => resolve({}); }), save: async () => ({ bot: entry }) } as never,
  }).open();
  await store.load();
  await store.localBots.load();
  assert.deepEqual(leaving("p1", store.get()).bots, ["CI watch"]);
  void store.localBots.run(BOT);
  await settled();
  assert.ok(store.get().localBots.pending[BOT], "the bot is running");
  const done = await Promise.race([remove(store, "p1"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 200))]);
  assert.equal(done, true);
  assert.deepEqual(store.get().projects, [shop]);
  ran();
});

test("an agent of a removed project that is put to work again by a teammate is stopped", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const mine = await rested(store, acme, "Fix the header");
  await remove(store, acme.id);
  kept.asked.length = 0;
  store.notification("thread.task", { thread: mine, task: `k-${mine}`, state: "readyForReview", status: "needsReview" });
  assert.deepEqual(kept.asked, []);
  store.notification("thread.task", { thread: mine, task: `k-${mine}`, state: "executing", status: "applying" });
  assert.deepEqual(kept.asked, [`stop ${mine}`]);
  store.notification("thread.question", { thread: mine, question: "q1", summary: "Run npm install" });
  assert.deepEqual(kept.asked, [`stop ${mine}`, `stop ${mine}`], "nobody could answer it");
});

test("what begins while the project is being removed is stopped, and the banner says so", async () => {
  let taken!: () => void, begun!: (value: unknown) => void;
  const { kept, open } = core({
    removeProject: async () => {
      await new Promise<void>((done) => { taken = done; });
      kept.projects = kept.projects.filter(({ id }) => id !== "p1");
    },
  });
  const store = open();
  await store.load();
  const mine = await rested(store, acme, "A tracker"), other = await rested(store, acme, "A glossary");
  store.askRemoveProject("p1");
  const removing = store.confirmRemoveProject();
  await settled();
  store.notification("thread.task", { thread: mine, task: `k-${mine}`, state: "executing", status: "applying", title: "A tracker" });
  taken();
  assert.equal(await removing, true);
  assert.deepEqual(kept.asked, [`stop ${mine}`], "and not the one that rests");
  assert.equal(store.get().banner, "acme was removed. “A tracker” had begun to work meanwhile and is being stopped.");
  assert.deepEqual(store.get().removedRequests.map(({ id }) => id).sort(), [mine, other].sort());

  // One that hadn't started yet, whose start answers after the project went, doesn't bring its conversation back.
  const late = core({
    start: (async () => new Promise((done) => { begun = done; })) as never,
    removeProject: async () => {
      await new Promise<void>((done) => { taken = done; });
      late.kept.projects = late.kept.projects.filter(({ id }) => id !== "p1");
    },
  });
  const second = late.open();
  await second.load();
  second.askRemoveProject("p1");
  const going = second.confirmRemoveProject();
  await settled();
  const starting = second.startThread(acme, "A tracker", "auto");
  await settled();
  const [id] = Object.keys(second.get().requests);
  taken();
  assert.equal(await going, true);
  assert.ok(late.kept.asked.includes(`stop ${id}`));
  begun({});
  await starting;
  await settled();
  assert.deepEqual([Object.keys(second.get().requests), second.get().removedRequests.map((request) => request.id)], [[], [id]]);
});

test("a resume at the usage limit's reset is said and cancelled with the project", async () => {
  const { kept, open } = core({ resume: (async (thread: string) => { kept.asked.push(`resume ${thread}`); return {}; }) as never });
  const store = open();
  await store.load();
  const id = await rested(store, acme, "A tracker"), other = await rested(store, shop, "The till");
  for (const thread of [id, other]) {
    store.notification("thread.task", { thread, task: `k-${thread}`, state: "failed", status: "failed", failure: { code: "usageLimit", message: "limit", resetsAt: new Date(2_000).toISOString() } });
    store.resumeAtReset(thread, 9_000_000);
  }
  assert.deepEqual(leaving("p1", store.get()).resumes, ["“A tracker”"]);
  await remove(store, "p1");
  assert.deepEqual(Object.keys(store.get().resumeAt), [other]);
  store.resumeAtReset(other, null);
});

test("a change that is being tried in the folder is named, and Take out still undoes it afterwards", async () => {
  const { kept, open } = core({ folderTry: {
    put: async (threads: string[]) => ({ project: "p1", threads, files: 2, left: [] }),
    takeOut: async (project: string) => { kept.asked.push(`take out ${project}`); return { project, threads: [], files: 0, left: [] }; }, list: async () => [],
  } as never });
  const store = open();
  await store.load();
  store.engineStatus({ state: "ready", message: null, features: { folderTry: "available" } } as never);
  const id = await rested(store, acme, "A tracker");
  assert.equal(leaving("p1", store.get()).tried, null);
  await store.tries.bring(id);
  assert.equal(leaving("p1", store.get()).tried, "“A tracker”");
  await remove(store, "p1");
  assert.ok(store.get().tries.p1?.on, "the changes are still in the folder");
  await store.tries.takeOut("p1");
  assert.ok(kept.asked.includes("take out p1"));
});

test("a question that is being looked up ends with its project and doesn't come back with it", async () => {
  const { kept, open } = core({
    herePlan: { make: async () => { kept.asked.push("look up"); return new Promise(() => undefined); }, stop: async () => { kept.asked.push("stop looking"); } } as never,
    steer: (async (thread: string) => { kept.asked.push(`steer ${thread}`); return {}; }) as never,
  });
  const store = open();
  await store.load();
  store.engineStatus({ state: "ready", message: null, features: { collab1: "available", planHere: "available" } } as never);
  const id = await store.startThread(acme, "A tracker", "auto");
  store.notification("thread.task", { thread: id, task: `k-${id}`, state: "executing", status: "applying", title: "A tracker" });
  await store.askOrTell(id, "How far is it?", [id]);
  store.notification("thread.task", { thread: id, task: `k-${id}`, state: "readyForReview", status: "needsReview", title: "A tracker", files: 1, added: 4, removed: 1 });
  await settled();
  assert.equal(store.get().requests[id]!.asides?.length, 1);
  await remove(store, "p1");
  await settled();
  assert.deepEqual(kept.asked, ["look up", "remove p1", "stop looking"], "and nobody got it as a message");
  store.newProject.open({ way: "open" });
  await store.newProject.openFolder();
  await settled();
  assert.equal(store.get().requests[id]!.asides, undefined);
});

test("removing keeps the project's drafts, notes, prompts and automations, and adding the folder again has them once, after a restart too", async () => {
  const { kept, open } = core();
  kept.scheduled = [DAILY];
  const store = open();
  await store.load();
  await settled();
  const id = await fill(store, acme);
  const all = [true, true, true, true];
  assert.deepEqual(keptFor(store, "p1", id), all);
  await remove(store, "p1");
  await settled();
  assert.deepEqual(kept.asked, ["remove p1"], "nothing was erased or archived");
  assert.deepEqual(store.get().removedProjects, [acme]);
  assert.deepEqual(keptFor(store, "p1", id), all);
  await addAcmeAgain(store);
  assert.deepEqual([listedIn(store), keptFor(store, "p1", id), store.get().removedProjects], [[id], all, []]);

  await remove(store, "p1");
  await saved();
  const again = open();
  await again.load();
  await settled();
  assert.deepEqual([listedIn(again), again.get().removedProjects], [[], [acme]]);
  await addAcmeAgain(again);
  await addAcmeAgain(again);
  // What was typed and not sent was never kept over a restart.
  assert.deepEqual([listedIn(again), keptFor(again, "p1", id)], [[id], [true, true, true, false]]);
  assert.deepEqual([again.get().projects.filter((project) => project.id === "p1").length, again.get().order], [1, [id]]);
  assert.equal(again.get().scheduled.tasks.length, 1);
});

test("a bot that read a removed folder reads it again when it's back, unless it was given another", async () => {
  const bots: Record<string, unknown>[] = [1, 2].map((n) => ({ id: ID(n + 4), name: `Bot ${n}`, purpose: "", instructions: "Look at it.", project: { ...acme }, sources: [{ kind: "git" }], schedule: { cadence: "manual" },
    quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true, face: { seed: ID(n + 4) }, state: "idle", unread: 0, runsToday: 0 }));
  const { open } = core({
    engineStatus: async () => ({ state: "ready", message: null, features: { bots: "available" } }) as never,
    bots: { list: async () => ({ bots: structuredClone(bots) }), sources: async () => ({ sources: [] }), save: async (draft: { id: string; project?: string | null }) => {
      const bot = bots.find((each) => each.id === draft.id)!;
      bot.project = draft.project ? [acme, shop].find((project) => project.id === draft.project) : null;
      return { bot: structuredClone(bot) };
    } } as never,
  });
  const reads = () => bots.map((bot) => (bot.project as { id: string } | null)?.id ?? null);
  const store = open();
  await store.load();
  await store.localBots.load();
  await remove(store, "p1");
  await settled();
  assert.deepEqual(reads(), [null, null], "neither reads a folder that's out");
  bots[1]!.project = shop;

  const again = open();
  await again.load();
  await again.localBots.load();
  await addAcmeAgain(again);
  assert.deepEqual(reads(), ["p1", "p2"]);
  await remove(again, "p1", true);
  await settled();
  await addAcmeAgain(again);
  assert.deepEqual(reads(), [null, "p2"], "its data deleted, the link is gone with it");
});

test("permanently removing deletes all of that project and nothing of the others, and it doesn't come back", async () => {
  const { kept, open } = core();
  kept.scheduled = [DAILY, { ...DAILY, id: ID(9), project: "p2" }];
  const store = open();
  await store.load();
  await settled();
  const id = await fill(store, acme), other = await fill(store, shop);
  kept.storage.set("vix.reviewPreferences.p1", "Look at the names").set("vix.reviewPreferences.p2", "Look at the tests").set(`vix.reverts.${id}`, "[]");
  store.askRemoveProject("p1", true);
  assert.deepEqual(store.get().removingProject, { id: "p1", busy: false, error: null, forever: true });
  assert.equal(await store.confirmRemoveProject(), true);
  await saved();
  assert.deepEqual(kept.asked, ["erase p1"]);
  assert.deepEqual([store.get().projects, store.get().removedProjects, store.get().removedRequests, listedIn(store)], [[shop], [], [], [other]]);
  assert.deepEqual([keptFor(store, "p1", id), keptFor(store, "p2", other)], [[false, false, false, false], [true, true, true, true]]);
  assert.deepEqual(store.get().scheduled.tasks.map(({ project }) => project), ["p2"]);
  // Nothing of it is left on disk either, in the requests, the automations or the window's storage.
  const disk = JSON.stringify([kept.saved, kept.scheduled, [...kept.storage]]);
  assert.ok(!disk.includes(id) && !disk.includes('"p1"') && !disk.includes("reviewPreferences.p1"), disk);
  assert.ok(disk.includes(other) && disk.includes("reviewPreferences.p2"));

  const again = open();
  await again.load();
  assert.deepEqual([listedIn(again), again.get().removedRequests], [[other], []]);
});

test("the data of a project that was removed before can be removed for good later, after a restart", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const id = await fill(store, acme);
  await remove(store, "p1");
  await saved();
  const again = open();
  await again.load();
  await settled();
  again.askRemoveProject("p1");
  assert.equal(again.get().removingProject, null, "it's out already");
  assert.equal(leaving("p1", again.get()).conversations, 1);
  assert.equal(await remove(again, "p1", true), true);
  await saved();
  assert.deepEqual([again.get().removedProjects, again.get().removedRequests, keptFor(again, "p1", id)], [[], [], [false, false, false, false]]);
  assert.ok(!JSON.stringify(kept.saved).includes(id));
});

test("data that couldn't all be deleted says so where it was asked, stays with the removed projects and can be tried again", async () => {
  let fails = true;
  const half: ReturnType<typeof core> = core({ eraseProject: async (id: string) => {
    half.kept.projects = half.kept.projects.filter((project) => project.id !== id);
    half.kept.removed = fails ? [id] : [];
    if (fails) throw { reason: "credentialStore", message: "Unlock it and try again." };
  } });
  const store = half.open();
  await store.load();
  const id = await fill(store, acme);
  assert.equal(await remove(store, "p1", true), false);
  await settled();
  assert.deepEqual(store.get().removingProject, { id: "p1", busy: false, error: "Unlock it and try again.", forever: true });
  assert.deepEqual([store.get().projects, store.get().removedProjects, listedIn(store)], [[shop], [acme], []]);
  assert.deepEqual(keptFor(store, "p1", id), [true, true, true, true], "nothing of it was let go before the core had");
  fails = false;
  assert.equal(await store.confirmRemoveProject(), true);
  assert.deepEqual([store.get().removingProject, store.get().removedProjects, store.get().todos], [null, [], []]);

  // Without the engine nothing is deleted at all: it's still in the list.
  const off = core({ eraseProject: async () => { throw { reason: "engineStopped", message: "The engine isn’t running." }; } }).open();
  await off.load();
  const mine = await fill(off, acme);
  assert.equal(await remove(off, "p1", true), false);
  assert.deepEqual([off.get().projects.length, listedIn(off), off.get().removingProject?.error], [2, [mine], "The engine isn’t running."]);
});

test("permanent removal is refused while an agent of it works, a teammate's run is on here, or a change is tried in its folder", async () => {
  const { kept, open } = core();
  const store = open();
  await store.load();
  const id = await store.startThread(acme, "A tracker", "auto");
  store.notification("thread.task", { thread: id, task: "k", state: "executing", status: "applying", title: "A tracker", files: 0, added: 0, removed: 0 });
  assert.equal(await remove(store, "p1", true), false);
  assert.match(store.get().removingProject!.error!, /Stop “A tracker”/);
  assert.deepEqual(kept.asked, []);

  const state = { ...store.get(), requests: {}, host: { live: { tasks: [{ projectId: "p1", title: "Their fix", team: "Acme", status: { tone: "running" } }] } } } as never;
  assert.deepEqual(toStopFirst("p1", state, true), ["Stop “Their fix”, which runs here for Acme."]);
  const quiet = { ...store.get(), requests: {}, tries: { p1: { on: { project: "p1", threads: [id], files: 2, left: [] } } } } as never;
  assert.deepEqual(toStopFirst("p1", quiet), [], "a plain removal keeps the way to take it out");
  assert.deepEqual(toStopFirst("p1", quiet, true), ["Take the change being tried out of your folder."]);
});

test("a team's requests and another project's stay when a project's data is removed for good", async () => {
  const { open } = core();
  const store = open();
  await store.load();
  const mine = await rested(store, acme, "A tracker"), theirs = await rested(store, acme, "The team's"), other = await rested(store, shop, "The till");
  store.get().requests[theirs]!.cloud = { share: "s1", teamTitle: "Acme", plan: false } as never;
  assert.equal(await remove(store, "p1", true), true);
  assert.deepEqual(Object.keys(store.get().requests).sort(), [theirs, other].sort());
  assert.ok(!store.get().order.includes(mine));
});
