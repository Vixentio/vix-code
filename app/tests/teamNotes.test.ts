import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

import { inTimeOrder, noteRefusal, parseNotes, requestNotes, type TeamNotes, type UnsentNote } from "../src/model/teamNotes.ts";
import { steering } from "../src/model/cloudWatch.ts";
import { createStore, type Ports } from "../src/store.ts";

const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const work = id(1), ada = id(2), jun = id(3);
const row = (n: number, body: string, at: string, author = jun) => ({ id: id(n), body, author, authorName: "Jun", createdAt: at, canRemove: author === ada });
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve)); };

function setup(first: ReturnType<typeof row>[] = [], canWrite = true) {
  const server = { rows: first, refuse: {} as Record<string, unknown>, hold: null as Promise<unknown> | null };
  const calls: [string, Record<string, unknown>][] = [];
  const answer = () => ({ work, canWrite, notes: server.rows.map((each) => ({ ...each })) });
  let shown: TeamNotes | null = null, now = 1_000_000, unsent: readonly UnsentNote[] = [], ids = 100;
  const notes = requestNotes({
    work, now: () => now, newID: () => id(ids++), update: (next) => { shown = next; },
    kept: { get: () => unsent, set: (next) => { unsent = next; } },
    call: async (action, body) => {
      calls.push([action, body]);
      const before = answer();
      if (action === "teamNoteList" && server.hold) { await server.hold; return before; }
      if (server.refuse[action]) throw { reason: server.refuse[action] };
      if (action === "teamNoteAdd" && !server.rows.some((each) => each.id === body.note)) {
        server.rows = [...server.rows, row(Number(String(body.note).slice(-12)), String(body.body), "2026-12-22T12:00:00Z", ada)];
      }
      if (action === "teamNoteRemove") server.rows = server.rows.filter((each) => each.id !== body.note);
      return answer();
    },
  });
  return { notes, calls, server, shown: () => shown, wait: (ms: number) => { now += ms; } };
}

test("an answer about another request, or a broken note, isn't shown", () => {
  assert.equal(parseNotes({ work: ada, canWrite: true, notes: [] }, work), null);
  assert.equal(parseNotes({ handoffs: {} }, work), null);
  const read = parseNotes({ work, canWrite: "yes", notes: [row(4, "Hi", "2026-12-22T10:00:00Z"), row(5, " ", "2026-12-22T10:00:00Z"), row(6, "x", "never"), null] }, work)!;
  assert.deepEqual([read.list.map((note) => note.body), read.canWrite], [["Hi"], false]);
});

test("they're read at once, then rarely, and right after a hint", async () => {
  const f = setup([row(4, "Hi", "2026-12-22T10:00:00Z")]);
  await f.notes.tick();
  assert.equal(f.shown()?.list[0]?.body, "Hi");
  f.wait(5_000);
  await f.notes.tick();
  assert.equal(f.calls.length, 1);
  f.notes.hint();
  await f.notes.tick();
  assert.equal(f.calls.length, 2);
  f.wait(30_000);
  await f.notes.tick();
  assert.equal(f.calls.length, 3);
});

test("a server without notes is asked once and nothing is offered", async () => {
  for (const reason of ["notes_unavailable", "invalid_action", "notAllowed"]) {
    const f = setup();
    f.server.refuse.teamNoteList = reason;
    await f.notes.tick();
    f.notes.hint();
    f.wait(60_000);
    await f.notes.tick();
    assert.equal(f.calls.length, 1, reason);
    assert.equal(f.shown(), null);
    assert.match(f.notes.add("Hello")!, /Nothing was sent/);
    assert.equal(f.calls.length, 1, "and nothing goes");
  }
});

test("a note is in the thread at once, goes out by its own action, and one that fails goes again by the same id", async () => {
  const f = setup();
  await f.notes.tick();
  f.server.refuse.teamNoteAdd = "offline";
  assert.equal(f.notes.add("  I’m out on Thursday "), null);
  assert.deepEqual(f.shown()?.unsent, [{ id: id(100), body: "I’m out on Thursday", problem: null }]);
  await flush();
  assert.match(f.shown()!.unsent[0]!.problem!, /can’t be reached/);
  delete f.server.refuse.teamNoteAdd;
  f.notes.retry(id(100));
  f.notes.retry(id(100));
  await flush();
  const sent = f.calls.filter(([action]) => action === "teamNoteAdd").map(([, body]) => body);
  assert.deepEqual(sent, [1, 2].map(() => ({ work, note: id(100), body: "I’m out on Thursday" })));
  assert.deepEqual([f.shown()?.unsent, f.shown()?.list.map((note) => note.body)], [[], ["I’m out on Thursday"]]);
});

test("a note with a key in it, an empty one and one too long stay in the box", async () => {
  const f = setup();
  await f.notes.tick();
  assert.match(f.notes.add(`Use sk_live_${"a1B2c3D4".repeat(4)}`)!, /password or key/);
  assert.match(f.notes.add("x".repeat(4_001))!, /4,000/);
  assert.ok(f.notes.add("  "));
  assert.equal(f.shown()?.unsent.length, 0);
  assert.ok(!f.calls.some(([action]) => action === "teamNoteAdd"));
});

test("someone who can only read can't send one", async () => {
  const f = setup([row(4, "Hi", "2026-12-22T10:00:00Z")], false);
  await f.notes.tick();
  assert.equal(f.shown()?.canWrite, false);
  assert.ok(f.notes.add("Hello"));
  assert.equal(f.calls.length, 1);
});

test("deleting: one's own goes, a refusal says why, one already gone leaves, and an older read brings nothing back", async () => {
  const f = setup([row(4, "Mine", "2026-12-22T10:00:00Z", ada), row(5, "Theirs", "2026-12-22T10:01:00Z")]);
  await f.notes.tick();
  await f.notes.remove(id(5));
  assert.equal(f.calls.length, 1, "not offered, not asked");
  f.server.refuse.teamNoteRemove = "offline";
  await f.notes.remove(id(4));
  assert.equal(f.shown()?.problem?.note, id(4));
  delete f.server.refuse.teamNoteRemove;
  let release = () => {};
  f.server.hold = new Promise<void>((resolve) => { release = resolve; });
  f.notes.hint();
  const stale = f.notes.tick();
  await f.notes.remove(id(4));
  release();
  await stale;
  assert.deepEqual(f.shown()?.list.map((note) => note.body), ["Theirs"]);
  assert.equal(f.shown()?.problem, null);
  const g = setup([row(4, "Mine", "2026-12-22T10:00:00Z", ada)]);
  await g.notes.tick();
  g.server.refuse.teamNoteRemove = "note_not_found";
  await g.notes.remove(id(4));
  assert.deepEqual([g.shown()?.list, g.shown()?.problem], [[], null]);
});

test("notes stand between guidance by time, and guidance keeps its order", () => {
  const notes = parseNotes({ work, notes: [row(4, "a", "2026-12-22T10:00:00Z"), row(5, "b", "2026-12-22T10:10:00Z"), row(6, "c", "2026-12-22T10:30:00Z")] }, work)!.list;
  const at = (minute: string) => Date.parse(`2026-12-22T10:${minute}:00Z`);
  const words = (rows: ReturnType<typeof inTimeOrder<{ id: string; at?: number }>>) => rows.map((each) => ("note" in each ? each.note.body : each.guidance.id));
  assert.deepEqual(words(inTimeOrder([{ id: "1", at: at("05") }, { id: "2" }, { id: "3", at: at("20") }], notes)), ["a", "1", "2", "b", "3", "c"]);
  assert.deepEqual(words(inTimeOrder([], notes)), ["a", "b", "c"]);
  assert.match(noteRefusal({ reason: "too_many_notes" }), /200/);
});

test("on a request, guidance and a note go by different actions, and an unsent note waits while the person looks elsewhere", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  let failing = true;
  const store = createStore({
    accountState: async () => ({ signedIn: true, userId: ada, email: null }), listProjects: async () => [],
    engineStatus: async () => ({ state: "ready", message: null }), workList: async () => ({}), signOut: async () => {},
    newID: () => id(50), now: Date.now, track: async () => {}, watchTimers: { schedule: () => 1, cancel: () => {} },
    async sharing(action: string, body: Record<string, unknown>) {
      calls.push([action, body]);
      if (action === "teamNoteAdd" && failing) throw { reason: "offline" };
      if (action.startsWith("teamNote")) return { work, canWrite: true, notes: failing ? [] : [row(50, "Lunch?", "2026-12-22T10:00:00Z", ada)] };
      if (action === "runSnapshot") return { runs: [{ id: id(7), work, host: jun, agent: id(8), hostKind: "mac", state: "running" }] };
      if (action.startsWith("steer")) return { steering: { work, workRevision: 5, authority: { driver: jun, canPropose: true }, instructions: [] } };
      return action === "teamMembers" ? { members: [] } : { handoffs: { work, run: id(7), driver: jun, handoffs: [], transfers: [] } };
    },
  } as unknown as Ports);
  const item = { id: work, share: id(9), title: "Tests", projectName: "", teamTitle: "", state: "running", updatedAt: "" };
  await store.load();
  store.openWork(item);
  await flush();
  assert.equal(store.get().team?.notes?.canWrite, true);
  assert.equal(store.teamNotes.add("Lunch?"), null);
  await flush();
  assert.ok(!calls.some(([action]) => action === "steerPropose"), "a note is never guidance");
  store.show({ kind: "work" });
  store.openWork(item);
  await flush();
  assert.equal(store.get().team?.notes?.unsent[0]?.body, "Lunch?");
  failing = false;
  store.teamNotes.retry(id(50));
  await flush();
  assert.deepEqual([store.get().team?.notes?.unsent.length, store.get().team?.notes?.list.length], [0, 1]);
  await store.suggest("Check headers");
  assert.ok(calls.some(([action]) => action === "steerPropose"));
  assert.equal(calls.filter(([action]) => action === "teamNoteAdd").length, 2, "guidance is never a note");
  store.dispose();
});

test("nothing that writes for an agent knows about notes", () => {
  const root = new URL("../src/", import.meta.url);
  const knows = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !path.startsWith("preview/"))
    .filter((path) => /teamNote|TeamNote|requestNotes/.test(readFileSync(new URL(path, root), "utf8")));
  // The page that shows them, and the watch and store it reads. Continue here, guidance, briefs and hand-overs aren't here.
  assert.deepEqual(knows.sort(), ["model/team.ts", "model/teamNotes.ts", "store.ts", "ui/RequestComposer.tsx", "ui/Team.tsx", "ui/TeamNotes.tsx", "ui/TeamRequest.tsx", "ui/ThreadView.tsx"]);
  const read = steering({ steering: { work, workRevision: 1, authority: {}, notes: [row(4, "Hi", "2026-12-22T10:00:00Z")], instructions: [] } }, work);
  assert.ok(!JSON.stringify(read).includes("Hi"));
});
