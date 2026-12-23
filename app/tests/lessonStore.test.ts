import assert from "node:assert/strict";
import test from "node:test";

import { LESSONS_KEY } from "../src/lessonStore.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme-web", root: "/work/acme-web" };
const link = { share: "s1", project: "tp1", name: "acme-web", teamTitle: "Acme", role: "editor", localProjectIds: ["p1"] };
const settled = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const WORDS = "Use the theme’s tokens, not hex colours";
const ITEM = "33333333-3333-4333-8333-333333333333";

async function harness(options: { storage?: Map<string, string>; full?: boolean; memory?: (action: string, body: Record<string, unknown>) => unknown } = {}) {
  let id = 0, clock = 1_000;
  const storage = options.storage ?? new Map<string, string>();
  const started: string[] = [], calls: { action: string; body: Record<string, unknown> }[] = [];
  const store = createStore({
    accountState: async () => ({ signedIn: !!options.memory, userId: options.memory ? "u1" : null, email: null }), engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project],
    signOut: async () => {}, workList: async () => ({ work: [] }), planRequest: async () => ({ planner: "none" }),
    start: async (_thread: string, _project: string, instruction: string) => { started.push(instruction); return {}; },
    answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}), archive: async () => {},
    newID: () => `00000000-0000-4000-8000-${String(id += 1).padStart(12, "0")}`, now: () => (clock += 1),
    preferences: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { if (options.full && key === LESSONS_KEY) throw Error("full"); storage.set(key, value); } },
    sharing: async (action: string, body: Record<string, unknown>) => {
      if (action === "teamProjects") return { projects: [] };
      calls.push({ action, body });
      return options.memory?.(action, body) ?? {};
    },
  } as unknown as Ports);
  await store.load();
  await settled();
  const request = await store.startThread(project, "Restyle the header", "auto" as never);
  await settled();
  const lane = store.get().requests[request]!.lanes[0]!.threadId;
  store.notification("thread.task", { thread: lane, status: "needsReview", state: "readyForReview", files: 1, added: 1, removed: 0 });
  const thread = store.get().requests[request]!.lanes[0]!.thread!;
  Object.assign(thread, { items: [...thread.items, { kind: "turn", id: "n1", thread: lane, number: 1 }, { kind: "you", id: "y1", text: WORDS }] });
  const publish = () => Object.assign(store.get().requests[request]!, { publication: { status: "published", pullRequest: { number: 1, url: "https://github.com/a/b/pull/1" } } });
  return { store, request, storage, started, calls, publish };
}

test("one offer when the request ends, in the person’s words; nothing is kept until they say so", async () => {
  const { store, request, storage, publish } = await harness();
  assert.equal(store.lessons.offerFor(request), null);
  publish();
  assert.equal(store.lessons.offerFor(request)!.words, WORDS);
  assert.equal(storage.has(LESSONS_KEY), false);
  store.lessons.dismiss(request);
  assert.equal(store.lessons.offerFor(request), null);
  assert.deepEqual(store.get().lessons.kept, []);
  // Another correction later isn't a second offer, and neither is a restart.
  const again = await harness({ storage });
  again.publish();
  assert.equal(again.request, request);
  assert.equal(again.store.lessons.offerFor(request), null);
});

test("a lesson kept for me reaches the next request’s agent, is shown on it, and stops when removed", async () => {
  const { store, request, started, publish } = await harness();
  publish();
  assert.equal(store.lessons.keep(request, "  Use the theme’s tokens  "), true);
  assert.equal(store.lessons.offerFor(request), null);
  const next = await store.startThread(project, "Restyle the footer", "auto" as never);
  await settled();
  assert.match(started.at(-1)!, /^Restyle the footer\n\nLessons the person kept [^\n]+\n- Use the theme’s tokens$/u);
  const kept = store.get().requests[next]!;
  assert.equal(kept.instruction, "Restyle the footer");
  assert.ok(kept.lessons!.endsWith("- Use the theme’s tokens"));
  assert.equal(await store.lessons.remove(store.get().lessons.kept[0]!.id), true);
  await store.startThread(project, "Restyle the menu", "auto" as never);
  await settled();
  assert.equal(started.at(-1), "Restyle the menu");
});

test("a secret, an empty line and a full storage are refused in words, and the offer stays", async () => {
  const { store, request, publish } = await harness({ full: true });
  publish();
  for (const [words, reason] of [["password: hunter2hunter", /password or key/u], ["  ", /one line/u], ["Use tabs", /couldn’t save/u]] as const) {
    assert.equal(store.lessons.keep(request, words), false);
    assert.match(store.get().lessons.problem!.words, reason);
  }
  assert.ok(store.lessons.offerFor(request));
});

const row = (state: string, change = {}) => ({ id: ITEM, kind: "rule", text: WORDS, state, author: "person", ...change });
/** The team's memory, with the item in a state. */
const memory = (item: () => Record<string, unknown> | null) => (action: string) =>
  action === "memoryRead" ? { memory: { items: item() ? [item()] : [], counts: { saved: 0, asked: 1 }, full: true }, protocol: { capabilities: ["teamMemoryWriteV1"] } } : { item: item() };

test("for the team it goes through the team’s own proposal, with its id kept to take it back", async () => {
  const { store, request, calls, publish } = await harness({ memory: memory(() => row("asked", { mayWithdraw: true })) });
  Object.assign(store.get(), { teamProjects: [link] });
  publish();
  assert.equal(store.lessons.teamOf("p1"), null, "not before the team’s memory was read");
  store.lessons.ready("p1");
  await settled();
  assert.equal(store.lessons.teamOf("p1")?.teamTitle, "Acme");
  assert.equal(await store.lessons.propose(request, WORDS), true);
  const sent = calls.find((call) => call.action === "memoryPropose")!.body;
  assert.deepEqual([sent.share, sent.project, sent.kind, sent.text], ["s1", "tp1", "rule", WORDS]);
  const [kept] = store.get().lessons.kept;
  assert.deepEqual([kept!.team!.item, kept!.team!.title], [sent.item, "Acme"]);
  assert.equal(store.lessons.block("p1"), "", "its agents read the team’s from the team’s memory");
});

test("taking a proposed one back withdraws it while it waits, and says who can once it’s saved", async () => {
  let item: Record<string, unknown> | null = row("asked", { mayWithdraw: true });
  const { store, request, calls, publish } = await harness({ memory: memory(() => item) });
  Object.assign(store.get(), { teamProjects: [link] });
  publish();
  store.lessons.ready("p1");
  await settled();
  await store.lessons.propose(request, WORDS);
  const kept = store.get().lessons.kept[0]!;
  // The team's list holds the item under the id it was proposed with.
  item = { ...item, id: kept.team!.item, state: "saved", mayWithdraw: false, mayDecide: false };
  assert.equal(await store.lessons.remove(kept.id), false);
  assert.match(store.get().lessons.problem!.words, /approvers has to retire it/u);
  assert.equal(store.get().lessons.kept.length, 1);
  item = { ...item, state: "asked", mayWithdraw: true };
  assert.equal(await store.lessons.remove(kept.id), true);
  const decided = calls.find((call) => call.action === "memoryDecide")!.body;
  assert.deepEqual([decided.item, decided.decision], [kept.team!.item, "withdraw"]);
  assert.deepEqual(store.get().lessons.kept, []);
});
