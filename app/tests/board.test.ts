import assert from "node:assert/strict";
import { test } from "node:test";

import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";
import type { PullStatus } from "../src/model/pullStatus.ts";
import { addTodo, editTodo, forgetTodos, parseTodos, removeTodo, TODO_KEY, TODO_LIMITS, type Todo } from "../src/model/todo.ts";
import type { WorkItem } from "../src/model/work.ts";
import { boardCards, boardTodos, DONE_SHOWN, type BoardColumn } from "../src/ui/board.ts";
import { createStore, type Ports } from "../src/store.ts";

const T = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const R = (n: number) => `${String(n).padStart(8, "0")}-2222-4222-8222-222222222222`;
const task = (status: string, more = {}) => ({ task: "k", title: null, state: status, status, attention: null, isDraft: false, failure: null, files: 2, added: 1, removed: 0, model: null, plan: null, ...more });
const lane = (n: number, status: string, more = {}) => ({
  id: "main", threadId: T(n), name: "Claude", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
  thread: { ...newThread(T(n), "p1", "acme-web", "Do it", n), task: task(status, more) },
}) as unknown as Lane;
const request = (n: number, status: string, change: Partial<Request> = {}, more = {}): Request =>
  ({ ...newRequest(R(n), "p1", "acme-web", `Request ${n}`, n), title: `Request ${n}`, phase: "active", updatedAt: n, lanes: [lane(n, status, more)], ...change });
const URL = "https://github.com/acme/web/pull/";
const published = (n: number, status = "complete") => request(n, status, { publication: { title: "", body: "", draft: false, status: "published",
  pullRequest: { number: n, url: URL + n, branch: "b" } } as Request["publication"] });
const pull = (state: PullStatus["state"], more: Partial<PullStatus> = {}): PullStatus =>
  ({ state, review: "waiting", conflicts: false, passing: 1, running: 0, skipped: 0, unknown: false, failures: [], ...more });
const item = (n: number, state: string) => ({ id: `${String(n).padStart(8, "0")}-3333-4333-8333-333333333333`, share: "s1", title: `Work ${n}`, state, projectName: "acme-web", teamTitle: "Acme", updatedAt: new Date(n).toISOString() }) as WorkItem;
const titles = (cards: ReturnType<typeof boardCards>) => Object.fromEntries(Object.entries(cards.columns).map(([id, rows]) => [id, rows.map((row) => row.title)])) as Record<BoardColumn, string[]>;

test("each request sits in the column its real state says", () => {
  const again = published(11, "applying");
  const followUp: Request = { ...again, publication: { ...again.publication!, followUp: true } };
  const cards = boardCards([
    request(1, "applying"), request(2, "applying", {}, { attention: "permission" }), request(3, "failed"), request(4, "needsReview"), request(5, "complete"),
    request(6, "stopped"), published(7), published(8), published(9), published(10), followUp,
    request(12, "running", {}, { attention: "publishOnWeb" }), request(13, "applying", { archived: { at: 1, lanes: {} } }),
    { ...newRequest(R(14), "p1", "acme-web", "Planning", 14), title: "Planning" },
  ], [], null, { [URL + 8]: pull("open", { failures: [{ name: "test", url: null }] }), [URL + 9]: pull("merged"), [URL + 10]: pull("open") });
  assert.deepEqual(titles(cards), {
    todo: [], working: ["Planning", "Request 11", "Request 1"], needs: ["Request 8", "Request 3", "Request 2"],
    review: ["Request 12", "Request 10", "Request 7", "Request 4"], done: ["Request 9", "Request 6", "Request 5"],
  });
  const card = (n: number) => Object.values(cards.columns).flat().find((row) => row.title === `Request ${n}`)!;
  assert.deepEqual([card(8).number, card(8).state.word], [8, "Checks failing (1)"]);
  assert.deepEqual([card(9).number, card(9).state.word], [9, "Merged"]);
  assert.equal(card(11).state.word, "Running", "a follow-up on a published change works again");
});

test("the team's work is in its state's column, and work not started yet is To do", () => {
  const cards = boardCards([], [item(1, "ready"), item(2, "in_progress"), item(3, "needs_review"), item(4, "changes_requested"), item(5, "delivered"), item(6, "something_new")], null, {});
  assert.deepEqual(titles(cards), { todo: ["Work 1"], working: ["Work 6", "Work 2"], needs: ["Work 4"], review: ["Work 3"], done: ["Work 5"] });
});

test("the archived copy of a shared request doesn't come back as the team's", () => {
  const shared = request(1, "complete", { archived: { at: 1, lanes: {} }, localTeam: { share: "s1", project: "x", teamTitle: "Acme", name: "acme-web", status: "shared" } } as Partial<Request>);
  const cards = boardCards([shared], [{ ...item(1, "needs_review"), id: shared.id }], null, {});
  assert.deepEqual(Object.values(cards.columns).flat(), []);
});

test("Done draws only its newest", () => {
  const cards = boardCards(Array.from({ length: DONE_SHOWN + 4 }, (_, i) => request(i + 1, "complete")), [], null, {});
  assert.equal(cards.columns.done.length, DONE_SHOWN);
  assert.equal(cards.olderDone, 4);
});

const todo = (id: string, text: string, project = "p1"): Todo => ({ id, project, text, at: 1 });

test("drafts are added, edited, deleted and found", () => {
  let list = addTodo([], todo("a", "  Fix the header "))!;
  list = addTodo(list, todo("b", "Bump React", "p2"))!;
  assert.deepEqual(list.map((t) => t.text), ["Bump React", "Fix the header"]);
  assert.equal(addTodo(list, todo("c", "   ")), list);
  assert.equal(editTodo(list, "a", " "), list, "blank words never delete one");
  assert.equal(editTodo(list, "a", "Fix the footer")[1]!.text, "Fix the footer");
  assert.deepEqual(boardTodos(list, [{ id: "p1" }, { id: "p2" }], "p1", ""), [list[1]]);
  assert.deepEqual(boardTodos(list, [{ id: "p1" }, { id: "p2" }], null, "react"), [list[0]]);
  assert.deepEqual(removeTodo(list, "a").map((t) => t.id), ["b"]);
  assert.deepEqual(forgetTodos(list, "p2").map((t) => t.id), ["a"]);
  const full = Array.from({ length: TODO_LIMITS.count }, (_, i) => todo(String(i), "x"));
  assert.equal(addTodo(full, todo("z", "one more")), null, "a full column says so instead of dropping one");
});

test("saved drafts are checked", () => {
  assert.deepEqual(parseTodos(JSON.stringify([todo("a", "Fix"), todo("a", "Twice"), { id: 3 }, null, todo("b", " ")])), [todo("a", "Fix")]);
  for (const bad of [null, "{", "{}", "3"]) assert.deepEqual(parseTodos(bad), []);
});

function ports(kept = new Map<string, string>()): Ports {
  let id = 0, projects = [{ id: "p1", name: "Shop", root: "/shop" }];
  return {
    preferences: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } },
    accountState: async () => ({ signedIn: false, userId: null, email: null }), signOut: async () => {}, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => projects, removeProject: async (gone: string) => { projects = projects.filter((project) => project.id !== gone); }, workList: async () => ({ work: [] }),
    planRequest: async () => { throw { reason: "x", message: "" }; }, start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => T(++id), now: () => ++id,
  } as unknown as Ports;
}

test("a draft is kept on this computer, opens New request with its words, and goes once it's started", async () => {
  const kept = new Map<string, string>();
  const store = createStore(ports(kept));
  await store.load();
  assert.equal(store.todo.add("p1", "Fix the header"), null);
  const { id } = store.get().todos[0]!;
  assert.equal(createStore(ports(kept)).get().todos.length, 1);

  store.todo.open(id);
  assert.equal(store.get().view.kind, "new");
  assert.deepEqual([store.get().requestPrefill?.text, store.get().requestPrefill?.project, store.get().requestPrefill?.todo], ["Fix the header", "p1", id]);
  // Leaving with other words keeps them in the draft.
  store.todo.edit(id, "Fix the header and the footer");
  assert.match(kept.get(TODO_KEY)!, /footer/);
  await store.startRequest(store.get().projects[0]!, "Fix the header and the footer", "auto");
  assert.deepEqual(store.get().todos, []);
  assert.equal(store.get().requestPrefill, null);
  assert.equal(kept.get(TODO_KEY), "[]");
});

test("a removed project's drafts stay, and aren't on the board while it's out", async () => {
  const store = createStore(ports());
  await store.load();
  store.todo.add("p1", "Fix");
  const { projects } = store.get();
  store.askRemoveProject("p1");
  assert.equal(await store.confirmRemoveProject(), true);
  assert.deepEqual(store.get().todos.map(({ text }) => text), ["Fix"]);
  assert.deepEqual(boardTodos(store.get().todos, store.get().projects, null, ""), []);
  assert.equal(boardTodos(store.get().todos, projects, null, "").length, 1);
});
