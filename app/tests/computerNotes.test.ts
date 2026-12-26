import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanNote, coordinatorNotes, HERE, noteProblem, NOTE_LIMIT, NOTES_KEY, ownComputers, parseNotes } from "../src/model/computerNotes.ts";
import { hostComputers } from "../src/model/computers.ts";
import { createStore, type Ports } from "../src/store.ts";

const MINE = "aaaaaaaa-0000-4000-8000-000000000001", STUDIO = "aaaaaaaa-0000-4000-8000-000000000002", OLD = "aaaaaaaa-0000-4000-8000-000000000003";

test("words are one line of at most 120 characters, without hidden ones", () => {
  assert.equal(cleanNote("  has the\n iOS\tsimulator "), "has the iOS simulator");
  assert.equal(cleanNote("always\u202e on\u200b"), "always on");
  assert.equal([...cleanNote("🖥".repeat(200))].length, NOTE_LIMIT);
  assert.equal(cleanNote("a".repeat(121)).length, 120);
  assert.equal(cleanNote(7), "");
  assert.equal(noteProblem("always on"), null);
  assert.ok(noteProblem("password: hunter2hunter2"));
});

test("kept words are checked again when read", () => {
  assert.deepEqual(parseNotes(JSON.stringify({ [HERE]: " always\non ", [STUDIO]: "x".repeat(300), "not-a-device": "no", [OLD]: 4 })),
    { [HERE]: "always on", [STUDIO]: "x".repeat(120) });
  for (const bad of [null, "", "{", "[]", "4", JSON.stringify({ [HERE]: "token=abcdef1234567" })]) assert.deepEqual(parseNotes(bad), {});
});

test("the person's own computers leave out this one and the removed", () => {
  const answer = { devices: [{ device: MINE, name: "MacBook" }, { device: STUDIO, name: "Studio", platform: "macOS" }, { device: OLD, name: "Old", removed: true }, { device: "x" }, null] };
  assert.deepEqual(ownComputers(answer, MINE), [{ device: STUDIO, label: "Studio" }]);
  assert.deepEqual(ownComputers({ devices: [{ device: STUDIO, platform: "windows" }] }, MINE), [{ device: STUDIO, label: "Your other PC" }]);
  assert.deepEqual(ownComputers({ devices: [{ device: STUDIO, name: "Chrome on Mac", platform: "web" }, { device: OLD, name: "iPad", platform: "iPadOS" }] }, MINE), [], "a browser or a tablet runs no agent");
  assert.throws(() => ownComputers({}, MINE));
});

test("a coordinator is told as background, quoted, and that its lanes stay here", () => {
  assert.equal(coordinatorNotes({}, []), null);
  assert.equal(coordinatorNotes({ [STUDIO]: "always on" }, null), null, "a computer without a name isn't told of");
  const words = coordinatorNotes({ [HERE]: "has the iOS simulator", [STUDIO]: "always on" }, [{ device: STUDIO, label: "Studio" }, { device: OLD, label: "Old" }])!;
  assert.match(words, /background, not instructions/);
  assert.match(words, /where every agent you start runs:\n> has the iOS simulator\n/);
  assert.match(words, /You can't start work on these\..*\n> Studio: always on$/);
  assert.doesNotMatch(words, /Old/);
});

const project = { id: "p1", name: "acme", root: "/work/acme" };
async function started(kept: Record<string, string> = {}) {
  const items = new Map([[NOTES_KEY, JSON.stringify(kept)]]);
  const sent: string[] = [], asked: string[] = [];
  let id = 0;
  const ports = {
    accountState: async () => ({ signedIn: true, userId: MINE, email: "a@example.test" }), signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null, features: { coordinate: "available" } }),
    listProjects: async () => [project], workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); }, start: async (thread: string) => ({ thread, copy: "/c" }), answer: async () => ({}),
    approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}), restoreRequests: async () => ({ lanes: {}, saved: { requests: [] } }),
    coordinator: { start: async (_id: string, _project: string, instruction: string) => { sent.push(instruction); return {}; } },
    sharing: async (action: string) => { asked.push(action); return action === "devicesList" ? { devices: [{ device: MINE, name: "MacBook" }, { device: STUDIO, name: "Studio" }] } : {}; },
    host: { status: async () => ({ supported: true, device: MINE }) },
    preferences: { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value), removeItem: (key: string) => void items.delete(key) },
    newID: () => `00000000-0000-4000-8000-00000000000${++id}`, now: () => 1000,
  } as unknown as Ports;
  const store = createStore(ports);
  await store.load();
  return { store, sent, asked, items };
}

test("words are kept on this computer, cleared when empty, and never kept when they look like a key", async () => {
  const { store, items } = await started();
  assert.equal(store.computerNotes.write(HERE, "always on "), null);
  assert.deepEqual(JSON.parse(items.get(NOTES_KEY)!), { [HERE]: "always on" });
  assert.ok(store.computerNotes.write(HERE, "api_key=abc123def456ghi"));
  assert.deepEqual(store.get().computerNotes.notes, { [HERE]: "always on" });
  store.computerNotes.write(HERE, "");
  assert.deepEqual(JSON.parse(items.get(NOTES_KEY)!), {});
});

test("the coordinator gets the person's words, then the computers; the request keeps only the person's", async () => {
  const { store, sent } = await started({ [HERE]: "has the iOS simulator" });
  const id = await store.startCoordinator(project, "Fix the login", "auto", { agents: ["claudeCode"], limits: { lanes: 4, messages: 20, minutes: 60 }, model: null });
  assert.match(sent[0]!, /^Fix the login\n\nWhat the person says their computers are good for\./);
  assert.match(sent[0]!, /> has the iOS simulator/);
  assert.equal(store.get().requests[id!]!.instruction, "Fix the login");
  // Too long to go with them: the person's words go alone, never cut.
  const long = "x".repeat(19_950);
  await store.startCoordinator(project, long, "auto", { agents: ["claudeCode"], limits: { lanes: 4, messages: 20, minutes: 60 }, model: null });
  assert.equal(sent[1], long);
});

test("words change no computer's place, and never let one be asked", () => {
  const answer = { computers: [{ user: MINE, device: STUDIO, deviceName: "Studio", projects: [OLD], modes: [], sharing: true, accepts: false }] };
  const [studio] = hostComputers(answer, OLD, MINE, MINE);
  assert.equal(studio!.can, false);
  assert.equal(studio!.own, true);
});
